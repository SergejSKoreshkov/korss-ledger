import {categoryAiRequest,categoryAiResult} from './category-ai';
import {aiCategoryLabel,categorySuggestionKey} from './category-matching';
import {state} from './vault-workspace';
import type {ClientVault} from './vault-client';
import type {z} from 'zod';

async function ask(vault:ClientVault,input:z.infer<typeof categoryAiRequest>) {
 const response=await fetch('/api/categories/ai',{
  method:'POST',headers:{'Content-Type':'application/json','X-Ledger-Account':vault.accountId()},
  body:JSON.stringify(input),signal:AbortSignal.timeout(20000)
 });
 if(!response.ok){
  if(response.status===503)throw Error('Cloud AI is not configured. Local category matching is available.');
  if(response.status===429)throw Error('The daily AI matching limit has been reached.');
  throw Error('Cloud AI is unavailable. Local category matching is available.');
 }
 return categoryAiResult.parse(await response.json());
}

export async function analyzeCategories(vault:ClientVault,year:number) {
 const data=await vault.read(workspace=>state(workspace,year));
 if(!data.categoryAiEnabled)return 0;
 const categories={
  spending:data.spendingCategories.filter(name=>aiCategoryLabel.test(name)&&name!=='Other').slice(0,40),
  income:data.incomeCategories.filter(name=>aiCategoryLabel.test(name)&&name!=='Other').slice(0,40)
 };
 const entries=data.categoryCandidates.filter(entry=>categories[entry.direction].length>0).slice(0,16);
 if(!entries.length)return 0;
 const results=await ask(vault,{purpose:'classify',entries,categories});
 if(!results.length)return 0;
 return vault.update(workspace=>{
  if(!workspace.categoryAiEnabled)return 0;
  workspace.categorySuggestions??={};
  for(const item of results)workspace.categorySuggestions[categorySuggestionKey(item.direction,item.merchant)]=item;
  return results.filter(item=>item.confidence==='high'&&item.category).length;
 });
}

export async function generateCategoryAlias(vault:ClientVault,data:ReturnType<typeof state>,eventId:string,name:string) {
 const merchant=data.categoryHints[eventId];
 const direction=data.income.rows.some(row=>row.eventId===eventId)?'income':'spending';
 if(!data.categoryAiEnabled||!merchant||!aiCategoryLabel.test(name))return null;
 const allowed=await vault.read(workspace=>workspace.categoryAiEnabled===true);
 if(!allowed)return null;
 const results=await ask(vault,{purpose:'learn',entries:[{direction,merchant}],
  categories:{spending:direction==='spending'?[name]:[],income:direction==='income'?[name]:[]}});
 return results.find(item=>item.direction===direction&&item.merchant===merchant)?.alias??null;
}
