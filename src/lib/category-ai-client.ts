import {categoryAiRequest,categoryAiResult} from './category-ai';
import {aiCategoryLabel,categorySuggestionKey,type CategorySuggestion} from './category-matching';
import {budgetDirection} from './engine';
import {state} from './vault-workspace';
import type {ClientVault} from './vault-client';
import type {z} from 'zod';

export async function requestLedgerAi(vault:ClientVault,path:'categories/ai'|'reviews/ai',input:unknown,key?:string) {
 const response=await fetch('/api/'+path,{
  method:'POST',headers:{'Content-Type':'application/json','X-Ledger-Account':vault.accountId(),...(key?{Authorization:'Bearer '+key}:{})},
  body:JSON.stringify(input),signal:AbortSignal.timeout(20000)
 });
 if(!response.ok){
  if(response.status===503)throw Error('Add an OpenAI API key in Categories and rules to use cloud AI.');
  if(response.status===422)throw Error('OpenAI rejected your API key. Replace it in Categories and rules.');
  if(response.status===429)throw Error('The daily AI matching limit has been reached.');
  throw Error('Cloud AI is unavailable. You can continue reviewing manually.');
 }
 return response.json() as Promise<unknown>;
}

async function ask(vault:ClientVault,input:z.infer<typeof categoryAiRequest>,key?:string) {
 return categoryAiResult.parse(await requestLedgerAi(vault,'categories/ai',input,key));
}

export async function analyzeCategories(vault:ClientVault,year:number,onProgress?:(done:number,total:number)=>void) {
 const {data,key}=await vault.read(workspace=>({data:state(workspace,year),key:workspace.categoryOpenAiKey}));
 if(!data.categoryAiEnabled)return 0;
 const categories={
  spending:data.spendingCategories.filter(name=>aiCategoryLabel.test(name)&&name!=='Other').slice(0,40),
  income:data.incomeCategories.filter(name=>aiCategoryLabel.test(name)&&name!=='Other').slice(0,40)
 };
 const entries=data.categoryCandidates.filter(entry=>categories[entry.direction].length>0);
 const staged=new Map<string,CategorySuggestion>();
 onProgress?.(0,entries.length);
 try {
  for(let offset=0;offset<entries.length;offset+=16){
   const batch=entries.slice(offset,offset+16);
   const results=await ask(vault,{purpose:'classify',entries:batch,categories},key);
   const matches=new Map(results.map(item=>[categorySuggestionKey(item.direction,item.merchant),item]));
   for(const entry of batch){
    const id=categorySuggestionKey(entry.direction,entry.merchant);
    staged.set(id,matches.get(id)??{...entry,category:null,confidence:'low',alias:null});
   }
   onProgress?.(staged.size,entries.length);
  }
 } finally {
  if(staged.size)await vault.update(workspace=>{
   if(!workspace.categoryAiEnabled||workspace.categoryOpenAiKey!==key)throw Error('AI settings changed. Run the review again.');
   workspace.categorySuggestions??={};
   for(const [id,suggestion] of staged)workspace.categorySuggestions[id]??=suggestion;
  });
 }
 return staged.size;
}

export async function generateCategoryAlias(vault:ClientVault,data:ReturnType<typeof state>,eventId:string,name:string) {
 const merchant=data.categoryHints[eventId];
 const event=data.events.find(item=>item.id===eventId);
 const direction=event&&budgetDirection(event);
 if(!data.categoryAiEnabled||!direction||!merchant||!aiCategoryLabel.test(name))return null;
 const {allowed,key,suggestion}=await vault.read(workspace=>({allowed:workspace.categoryAiEnabled===true,
  key:workspace.categoryOpenAiKey,suggestion:workspace.categorySuggestions?.[categorySuggestionKey(direction,merchant)]}));
 if(!allowed)return null;
 if(suggestion)return suggestion.alias;
 const results=await ask(vault,{purpose:'learn',entries:[{direction,merchant}],
  categories:{spending:direction==='spending'?[name]:[],income:direction==='income'?[name]:[]}},key);
 return results.find(item=>item.direction===direction&&item.merchant===merchant)?.alias??null;
}
