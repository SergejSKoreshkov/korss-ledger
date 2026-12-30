import {requestLedgerAi} from './category-ai-client';
import {transferAiOutput} from './transfer-review-ai';
import {state} from './vault-workspace';
import type {ClientVault} from './vault-client';

export async function analyzeTransferGroups(vault:ClientVault,year:number,onProgress:(done:number,total:number)=>void){
 const {groups,key}=await vault.read(workspace=>({groups:state(workspace,year).transferAiPending,key:workspace.categoryOpenAiKey}));
 const staged=new Map<string,boolean>();
 onProgress(0,groups.length);
 const checkpoint=async()=> {
  if(staged.size)await vault.update(workspace=>{
   if(!workspace.categoryAiEnabled||workspace.categoryOpenAiKey!==key)throw Error('The OpenAI API key changed. Run transfer analysis again.');
   workspace.transferAiAccepted??={};
   for(const [id,suggest] of staged)workspace.transferAiAccepted[id]??=suggest;
  });
 };
  for(let offset=0;offset<groups.length;offset+=16){
   const batch=groups.slice(offset,offset+16);
   const entries=batch.map((group,id)=>({id,evidence:group.evidence,count:group.items.length}));
   const output=transferAiOutput.parse(await requestLedgerAi(vault,'transfers/ai',{entries},key));
   const matched=new Map(output.map(item=>[item.id,item.suggest]));
   batch.forEach((group,index)=>{if(matched.has(index))staged.set(group.id,matched.get(index)!);});
   await checkpoint();
   onProgress(staged.size,groups.length);
  }
 if(staged.size<groups.length)throw Error('Some transfer groups were omitted. Saved the returned results. Run analysis again to retry missing groups.');
}
