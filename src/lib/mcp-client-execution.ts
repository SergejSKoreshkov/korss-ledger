import {runTool,writesTool} from './mcp-tools';
import type {ClientVault} from './vault-client';

export type RequestMcpApproval = (message:string, signal:AbortSignal, expires:number)=>Promise<boolean>;

class ApprovalRequired extends Error {}

export async function executeMcpTool(vault:ClientVault,name:string,args:unknown,signal:AbortSignal,expires:number,requestApproval:RequestMcpApproval){
  function checkRequest(){
    signal.throwIfAborted();
    if(Date.now()>=expires)throw Error('Request expired');
  }
  if(!writesTool(name))return vault.read(workspace=>{
    checkRequest();
    return runTool(workspace,name,args,()=>false);
  });

  let message:string;
  let revision:number|undefined;
  try{
    // Every write asks for approval before changing state. Release the read queue
    // while the user decides, so permissions can still be changed.
    return await vault.read(workspace=>{
      checkRequest();
      revision=vault.revision?.();
      return runTool(workspace,name,args,prompt=>{throw new ApprovalRequired(prompt);});
    });
  }catch(error){
    if(!(error instanceof ApprovalRequired))throw error;
    message=error.message;
  }
  checkRequest();
  if(!await requestApproval(message,signal,expires))throw Error('Approval declined or expired');
  checkRequest();
  return vault.update(workspace=>{
    checkRequest();
    if(revision!==vault.revision?.())throw Error('Ledger changed while waiting for approval. Review the current data again.');
    return runTool(workspace,name,args,prompt=>{
      checkRequest();
      if(prompt!==message)throw Error('The operation changed. Request approval again.');
      return true;
    });
  });
}
