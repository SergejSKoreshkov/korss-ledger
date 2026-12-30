import {categoryAiRequest,categoryAiResult} from './category-ai';
import {aiCategoryLabel,categoryBasis,categoryNameKey,categorySuggestionKey,type CategorySuggestion} from './category-matching';
import {budgetDirection} from './engine';
import {state} from './vault-workspace';
import type {ClientVault} from './vault-client';
import type {z} from 'zod';

export async function requestLedgerAi(vault:ClientVault,path:'statements/ai'|'categories/ai'|'reviews/ai'|'transfers/ai'|'views/ai',input:unknown,key?:string) {
 const allowed=await vault.read(w=>w.categoryAiEnabled===true&&w.categoryOpenAiKey===key);
 if(!allowed)throw Error('Enable cloud AI in Settings and retry with your current key.');
 const response=await fetch('/api/'+path,{
  method:'POST',headers:{'Content-Type':'application/json','X-Ledger-Account':vault.accountId(),...(key?{Authorization:'Bearer '+key}:{})},
  body:JSON.stringify(input),signal:AbortSignal.any([AbortSignal.timeout(20000),...(vault.signal?[vault.signal]:[])])
 });
 if(!response.ok){
  if(response.status===400)throw Error('The review data could not be validated. Check the selected fields.');
  if(response.status===503)throw Error('Add an OpenAI API key in Categories and rules to use cloud AI.');
  if(response.status===422)throw Error('OpenAI rejected your API key. Replace it in Categories and rules.');
  if(response.status===429)throw Error('AI request limit reached. Completed batches are saved. Retry later to continue with the remaining groups.');
  throw Error('Cloud AI is unavailable. You can continue reviewing manually.');
 }
 return response.json() as Promise<unknown>;
}

async function ask(vault:ClientVault,input:z.infer<typeof categoryAiRequest>,key?:string) {
 return categoryAiResult.parse(await requestLedgerAi(vault,'categories/ai',input,key));
}

export async function analyzeCategories(vault:ClientVault,year:number,onProgress?:(done:number,total:number)=>void,retry=false) {
 const {data,key}=await vault.read(workspace=>({data:state(workspace,year),key:workspace.categoryOpenAiKey}));
 if(!data.categoryAiEnabled)return 0;
 const categories={
  spending:data.spendingCategories.filter(name=>aiCategoryLabel.test(name)&&name!=='Other').slice(0,40),
  income:data.incomeCategories.filter(name=>aiCategoryLabel.test(name)&&name!=='Other').slice(0,40)
 };
 const listed={spending:data.spendingCategories,income:data.incomeCategories};
 // Model proposals can be offered as context, but they are not saved categories yet.
 for(const row of data.aiReviewedCategories){
  const names=categories[row.direction];
  if(row.proposed&&names.length<40&&aiCategoryLabel.test(row.category)&&!names.includes(row.category))names.push(row.category);
 }
 const pending=retry?data.categoryRetryCandidates:data.categoryCandidates;
 const entries=pending.filter(entry=>!entry.localCategory);
 const staged=new Map<string,CategorySuggestion>();
 for(const {direction,merchant,localCategory} of pending){
  if(localCategory)staged.set(categorySuggestionKey(direction,merchant),{
   direction,merchant,category:localCategory,proposed:true,confidence:'low',alias:null
  });
 }
 onProgress?.(staged.size,pending.length);
 let saved=0;
 const checkpoint=async()=> {
  if(staged.size===saved)return;
  if(staged.size)await vault.update(workspace=>{
   if(!workspace.categoryAiEnabled||workspace.categoryOpenAiKey!==key)throw Error('AI settings changed. Run the review again.');
   workspace.categorySuggestions??={};
   for(const [id,suggestion] of staged){
    const previous=workspace.categorySuggestions[id];
    if(!previous||!previous.category&&!previous.rejected)workspace.categorySuggestions[id]=suggestion;
   }
  });
  saved=staged.size;
 };
 await checkpoint();
  for(let offset=0;offset<entries.length;offset+=16){
   const batch=entries.slice(offset,offset+16);
   const basis={spending:categoryBasis(listed.spending),income:categoryBasis(listed.income)};
   const results=await ask(vault,{purpose:'classify',entries:batch.map(({direction,merchant})=>({direction,merchant})),categories},key);
   const matches=new Map(results.map(item=>[categorySuggestionKey(item.direction,item.merchant),item]));
   for(const entry of batch){
    const id=categorySuggestionKey(entry.direction,entry.merchant);
    const match=matches.get(id);
    if(match?.category&&!listed[entry.direction].includes(match.category)){
     match.proposed=true;
     // Reuse one spelling for near-identical proposals and offer it to the following batches.
     const known=[...listed[entry.direction],...categories[entry.direction]].find(name=>categoryNameKey(name)===categoryNameKey(match.category!));
     if(known)match.category=known;
     else if(categories[entry.direction].length<40)categories[entry.direction]=[...categories[entry.direction],match.category];
    }
    staged.set(id,{...(match??{...entry,category:null,confidence:'low' as const,alias:null}),basis:basis[entry.direction]});
   }
   await checkpoint();
   onProgress?.(staged.size,pending.length);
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
 if(suggestion&&!suggestion.rejected&&suggestion.category===name&&suggestion.alias)return suggestion.alias;
 const results=await ask(vault,{purpose:'learn',entries:[{direction,merchant}],
  categories:{spending:direction==='spending'?[name]:[],income:direction==='income'?[name]:[]}},key);
 return results.find(item=>item.direction===direction&&item.merchant===merchant)?.alias??null;
}
