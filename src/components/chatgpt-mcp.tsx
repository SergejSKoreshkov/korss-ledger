'use client';
import {useEffect,useState} from 'react';
import type {ClientVault} from '../lib/vault-client';
import {channelKey,decryptMessage,encryptMessage} from '../lib/mcp-channel.mjs';
import {runTool,writesTool} from '../lib/mcp-tools';

export default function ChatGptMcp({vault,scopes,enabled,onEnd,onActive}:{vault:ClientVault;scopes:string[];enabled:boolean;onEnd:()=>void;onActive:(state:"connecting"|"awaiting"|"active")=>void}){
 const [status,setStatus]=useState('');
 const scopeKey=JSON.stringify(scopes);
 useEffect(()=>{
   if(!enabled)return;
   onActive("connecting");
   const abort=new AbortController();
   let id='';
   async function post(body:object){
     const res=await fetch('/mcp/bridge',{method:'POST',headers:{'Content-Type':'application/json','X-Ledger-Account':vault.accountId()},body:JSON.stringify(body),signal:abort.signal,cache:'no-store'});
     if(!res.ok)throw Error();
     return res.json();
   }
   async function listen(){
     const keys=await crypto.subtle.generateKey({name:'RSA-OAEP',hash:'SHA-256',modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},false,['encrypt','decrypt']);
     const pub=await crypto.subtle.exportKey('spki',keys.publicKey);
     const link=await post({action:'start',key:btoa(String.fromCharCode(...new Uint8Array(pub))),scopes:JSON.parse(scopeKey)});
     id=link.id;
     setStatus('Ready for ChatGPT. Keep this tab open while using the connection.');
     while(!abort.signal.aborted){
       const {job,authorized}=await post({action:'poll',id});
       abort.signal.throwIfAborted();
       onActive(authorized?"active":"awaiting");
       if(!job){await new Promise(r=>setTimeout(r,1800));continue;}
       const bytes=Uint8Array.from(atob(job.envelope.wrapped),c=>c.charCodeAt(0));
       const raw=new Uint8Array(await crypto.subtle.decrypt('RSA-OAEP',keys.privateKey,bytes));
       const key=await channelKey(Array.from(raw,b=>b.toString(16).padStart(2,'0')).join(''));
       const call=await decryptMessage(key,'job:'+job.id,job.envelope.packet);
       let result;
       try{
         function execute(w:Parameters<typeof runTool>[0]){
           abort.signal.throwIfAborted();
           if(Date.now()>=call.expires)throw Error();
           return runTool(w,call.name,call.args,message=>window.confirm(message)&&Date.now()<call.expires&&!abort.signal.aborted);
         }
         const data=writesTool(call.name)?await vault.update(execute):await vault.read(execute);
         result={content:[{type:'text',text:JSON.stringify(data)}]};
         setStatus('Last ChatGPT tool: '+call.name);
       }catch{result={isError:true,content:[{type:'text',text:'Permission denied, request expired, or operation unavailable.'}]};}
       await post({action:'result',id,job:job.id,result:JSON.stringify(await encryptMessage(key,'result:'+job.id,result))});
     }
   }
   listen().catch(()=>{if(!abort.signal.aborted){onEnd();setStatus('Session ended. Start a new connection to continue.');}});
   const stop=()=>{
     abort.abort();
     if(id)void fetch('/mcp/bridge',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json','X-Ledger-Account':vault.accountId()},body:JSON.stringify({action:'stop',id})}).catch(()=>{});
   };
   window.addEventListener('pagehide',stop);
   return ()=>{window.removeEventListener('pagehide',stop);stop();};
 },[enabled,scopeKey,vault,onEnd,onActive]);
 return <div><h3>ChatGPT</h3><p>Enable permissions above, then start a one-hour session. In ChatGPT add a custom MCP server with OAuth and this URL:</p>
 <code>{typeof window==='undefined'?'':window.location.origin}/mcp</code>
 <p>Approved tool results pass through the hosted MCP endpoint to ChatGPT. Your vault key stays in this tab. Changing permissions requires authorizing the connection again.</p>
 <p role="status">{enabled?'':status}</p></div>;
}
