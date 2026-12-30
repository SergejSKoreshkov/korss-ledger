import {requestLedgerAi} from './category-ai-client';
import {taxAiResult,type TaxAiSuggestion} from './tax-review-ai';
import {state} from './vault-workspace';
import type {ClientVault} from './vault-client';

export async function analyzeTaxReviews(vault:ClientVault,year:number,onProgress:(done:number,total:number)=>void){
 const {pending,key}=await vault.read(workspace=>({pending:state(workspace,year).taxAiPending,key:workspace.categoryOpenAiKey}));
 const staged=new Map<string,TaxAiSuggestion>();
 onProgress(0,pending.length);
 const checkpoint=async()=> {
  if(staged.size)await vault.update(workspace=>{
   if(!workspace.categoryAiEnabled||workspace.categoryOpenAiKey!==key)throw Error('The OpenAI API key changed. Run tax review again.');
   workspace.taxAiSuggestions??={};
   for(const [id,decision] of staged){
    if(!Object.hasOwn(workspace.taxAiSuggestions,id))workspace.taxAiSuggestions[id]=decision;
   }
  });
 };
  for(let offset=0;offset<pending.length;offset+=16){
   const batch=pending.slice(offset,offset+16);
   const entries=batch.map(({evidence},id)=>({evidence,id}));
   const result=taxAiResult.parse(await requestLedgerAi(vault,'reviews/ai',{entries},key));
   const matches=new Map(result.map(item=>[item.id,item]));
   for(const [index,candidate] of batch.entries()){
    const decision=matches.get(index);
    if(!decision)continue;
    const focus=decision?.focus;
    staged.set(candidate.id,candidate.treatment&&decision?.treatment===candidate.treatment?candidate.treatment:
      focus&&candidate.steps.includes(focus)?{focus}:null);
   }
   await checkpoint();
   onProgress(staged.size,pending.length);
  }
 if(staged.size<pending.length)throw Error('Some tax groups were omitted. Saved the returned results. Run analysis again to retry missing groups.');
}
