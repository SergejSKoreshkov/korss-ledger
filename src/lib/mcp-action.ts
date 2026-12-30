import {z} from 'zod';
import {hash} from './parser';
import {cloneWorkspace} from './vault-format';
import {record,type VaultWorkspace} from './vault-workspace';
import {workspaceActions} from './vault-operations';

export const year=z.number().int().min(2018).max(2100);
export const offset=z.number().int().min(0).default(0);
export const id=z.string().min(1).max(128);
export const digest=z.string().regex(/^[a-f0-9]{64}$/);
export const pageYear=z.strictObject({year,offset});
export const decision=z.enum(['approve','dismiss']);
export const selected=z.strictObject({year,decision,ids:z.array(digest).min(1).max(50)});
export const signature=(...fields:unknown[])=>hash(JSON.stringify(fields));
export const small=(label:string)=>label.slice(0,160);
export function page<T>(items:T[],start:number,size=20){
 const rows=items.slice(start,start+size);
 return {items:rows,total:items.length,nextOffset:start+rows.length<items.length?start+rows.length:null};
}

// Only these fixed, non-private errors may be relayed to an assistant.
export class ToolInputError extends Error {}
export function check(value:unknown,message='Selection changed. Read the current items and retry.'):asserts value{
 if(!value)throw new ToolInputError(message);
}
export function select<T>(items:T[],ids:string[],key:(item:T)=>string){
 const map=new Map(items.map(item=>[key(item),item]));
 check(new Set(ids).size===ids.length,'Choose distinct items.');
 return ids.map(id=>{const item=map.get(id);check(item);return item;});
}

type Approval=(message:string)=>boolean;
type Schema=z.ZodObject;
type Action={name:string;description:string;schema:Schema;write:boolean;
 run:(w:VaultWorkspace,args:unknown,approve:Approval)=>unknown};
export function read<S extends Schema>(name:string,description:string,schema:S,
 handler:(w:VaultWorkspace,args:z.output<S>)=>unknown):Action{
 return {name,description,schema,write:false,run:(w,input)=>handler(w,schema.parse(input))};
}
export function operations(w:VaultWorkspace){
 return workspaceActions({read:async fn=>fn(w),update:async fn=>fn(w)});
}

// Simulate against a private copy on BOTH passes. Never mutate the saved snapshot in
// the pre-approval pass, even when a batch fails midway. Only the result leaves Ledger.
export function write<S extends Schema>(name:string,description:string,schema:S,
 handler:(draft:VaultWorkspace,args:z.output<S>)=>Promise<{message:string;result:object}>):Action{
 return {name,description,schema,write:true,run:async(w,input,approve)=>{
  const draft=cloneWorkspace(w);
  const {message,result}=await handler(draft,schema.parse(input));
  if(!approve(message))throw Error('User declined');
  record(draft,'mcp.'+name,{});
  Object.assign(w,draft);
  return result;
 }};
}
