import {categoryAiRequest,categoryAiResult} from './category-ai';
import {aiCategoryLabel,categorySuggestionKey,type CategoryDirection} from './category-matching';
import {state} from './vault-workspace';
import type {ClientVault} from './vault-client';
import type {z} from 'zod';

async function ask(vault:ClientVault,input:z.infer<typeof categoryAiRequest>,key?:string) {
 const response=await fetch('/api/categories/ai',{
  method:'POST',headers:{'Content-Type':'application/json','X-Ledger-Account':vault.accountId(),...(key?{Authorization:'Bearer '+key}:{})},
  body:JSON.stringify(input),signal:AbortSignal.timeout(20000)
 });
 if(!response.ok){
  if(response.status===503)throw Error('Add an OpenAI API key in Categories and rules to use cloud AI.');
  if(response.status===422)throw Error('OpenAI rejected your API key. Replace it in Categories and rules.');
  if(response.status===429)throw Error('The daily AI matching limit has been reached.');
  throw Error('Cloud AI is unavailable. Local category matching is available.');
 }
 return categoryAiResult.parse(await response.json());
}

export async function analyzeCategories(vault:ClientVault,year:number,direction:CategoryDirection|'all'='all') {
 const {data,key}=await vault.read(workspace=>({data:state(workspace,year),key:workspace.categoryOpenAiKey}));
 if(!data.categoryAiEnabled)return 0;
 const categories={
  spending:data.spendingCategories.filter(name=>aiCategoryLabel.test(name)&&name!=='Other').slice(0,40),
  income:data.incomeCategories.filter(name=>aiCategoryLabel.test(name)&&name!=='Other').slice(0,40)
 };
 const entries=data.categoryCandidates.filter(entry=>(direction==='all'||entry.direction===direction)&&categories[entry.direction].length>0).slice(0,16);
 if(!entries.length)return 0;
 const results=await ask(vault,{purpose:'classify',entries,categories},key);
 const matches=new Map(results.map(item=>[categorySuggestionKey(item.direction,item.merchant),item]));
 return vault.update(workspace=>{
  if(!workspace.categoryAiEnabled||workspace.categoryOpenAiKey!==key)return 0;
  workspace.categorySuggestions??={};
  for(const entry of entries){
   const key=categorySuggestionKey(entry.direction,entry.merchant);
   workspace.categorySuggestions[key]??=matches.get(key)??{...entry,category:null,confidence:'low',alias:null};
  }
  return entries.length;
 });
}

export async function generateCategoryAlias(vault:ClientVault,data:ReturnType<typeof state>,eventId:string,name:string) {
 const merchant=data.categoryHints[eventId];
 const direction=data.income.rows.some(row=>row.eventId===eventId)?'income':'spending';
 if(!data.categoryAiEnabled||!merchant||!aiCategoryLabel.test(name))return null;
 const {allowed,key,suggestion}=await vault.read(workspace=>({allowed:workspace.categoryAiEnabled===true,
  key:workspace.categoryOpenAiKey,suggestion:workspace.categorySuggestions?.[categorySuggestionKey(direction,merchant)]}));
 if(!allowed)return null;
 if(suggestion)return suggestion.alias;
 const results=await ask(vault,{purpose:'learn',entries:[{direction,merchant}],
  categories:{spending:direction==='spending'?[name]:[],income:direction==='income'?[name]:[]}},key);
 return results.find(item=>item.direction===direction&&item.merchant===merchant)?.alias??null;
}
