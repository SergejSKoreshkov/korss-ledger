import test from 'node:test';
import assert from 'node:assert/strict';
import {executeMcpTool} from '../src/lib/mcp-client-execution';
import {emptyWorkspace} from '../src/lib/vault-workspace';
import type {ClientVault} from '../src/lib/vault-client';

function fixture(){
 const workspace=emptyWorkspace();
 workspace.mcpPermissions=['create_manual_account'];
 let writes=0;
 const vault={read:async operation=>operation(workspace),update:async operation=>{writes++;return operation(workspace);}} as ClientVault;
 const input={displayName:'Synthetic cash',amountEur:'123',recordedOn:'2026-01-03'};
 return {workspace,input,vault,writes:()=>writes};
}

test('MCP writes wait for explicit in-app approval outside the vault update',async()=>{
 const {workspace,input,vault,writes}=fixture();
 const signal=new AbortController().signal;
 const result=await executeMcpTool(vault,'create_manual_account',input,signal,Date.now()+1000,async message=>{
   assert.match(message,/Synthetic cash.*123/);
   assert.equal(workspace.accounts.length,0);
   assert.equal(writes(),0);
   return true;
 }) as {account:string};
 assert.equal(writes(),1);
 assert.equal(workspace.accounts[0].account,result.account);
});

test('declining, disconnecting, or revoking permission leaves the account unchanged',async()=>{
 const {workspace,input,vault,writes}=fixture();
 const controller=new AbortController();
 const call=(signal:AbortSignal,approve:()=>Promise<boolean>)=>executeMcpTool(vault,'create_manual_account',input,signal,Date.now()+1000,approve);
 await assert.rejects(call(controller.signal,async()=>false),/declined/);
 await assert.rejects(call(controller.signal,async()=>{controller.abort();return true;}));
 assert.equal(writes(),0);
 await assert.rejects(call(new AbortController().signal,async()=>{workspace.mcpPermissions=[];return true;}),/denied/);
 assert.equal(workspace.accounts.length,0);
});
