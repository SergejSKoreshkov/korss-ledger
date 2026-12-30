'use client';
import {useEffect,useState} from 'react';
import type {ClientVault} from '../lib/vault-client';
import {channelKey,decryptMessage,encryptMessage} from '../lib/mcp-channel.mjs';
import {ToolInputError} from '../lib/mcp-action';
import {executeMcpTool,type RequestMcpApproval} from '../lib/mcp-client-execution';

export default function ChatGptMcp({vault,scopes,enabled,onEnd,onActive,onAuthorizedCount,requestApproval}:{onAuthorizedCount:(count:number|null)=>void;vault:ClientVault;scopes:string[];enabled:boolean;onEnd:()=>void;onActive:(state:"connecting"|"awaiting"|"active")=>void;requestApproval:RequestMcpApproval}){
 const [status,setStatus]=useState('');
 const scopeKey=JSON.stringify(scopes);
 useEffect(()=>{
   if(!enabled)return;
   onActive("connecting");
   const abort=new AbortController();
   let id='';
   let lastContact=Date.now();
   async function post(body:object){
     const res=await fetch('/mcp/bridge',{method:'POST',headers:{'Content-Type':'application/json','X-Ledger-Account':vault.accountId()},body:JSON.stringify(body),signal:abort.signal,cache:'no-store'});
     if(!res.ok)throw Error();
     lastContact=Date.now();
     return res.json();
   }
   async function listen(){
     const keys=await crypto.subtle.generateKey({name:'RSA-OAEP',hash:'SHA-256',modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},false,['encrypt','decrypt']);
     const pub=await crypto.subtle.exportKey('spki',keys.publicKey);
     const link=await post({action:'start',key:btoa(String.fromCharCode(...new Uint8Array(pub))),scopes:JSON.parse(scopeKey)});
     id=link.id;
     setStatus('Ready for ChatGPT. Keep this tab open while using the connection.');
     let delay=1000;
     while(!abort.signal.aborted){
       const {job,authorized,authorizedCount}=await post({action:'poll',id});
       abort.signal.throwIfAborted();
       onAuthorizedCount(authorizedCount??null);
       onActive(authorized?"active":"awaiting");
       if(!job){await new Promise(r=>setTimeout(r,delay));delay=Math.min(8000,delay*2);continue;}
       delay=1000;
       const bytes=Uint8Array.from(atob(job.envelope.wrapped),c=>c.charCodeAt(0));
       const raw=new Uint8Array(await crypto.subtle.decrypt('RSA-OAEP',keys.privateKey,bytes));
       const key=await channelKey(Array.from(raw,b=>b.toString(16).padStart(2,'0')).join(''));
       const call=await decryptMessage(key,'job:'+job.id,job.envelope.packet);
       let result;
       try{
         const data=await executeMcpTool(vault,call.name,call.args,abort.signal,call.expires,requestApproval);
         result={content:[{type:'text',text:JSON.stringify(data)}]};
         setStatus('Last ChatGPT tool: '+call.name);
       }catch(error){result={isError:true,content:[{type:'text',text:error instanceof ToolInputError?error.message:'Permission denied, request expired, or operation unavailable.'}]};}
       let packet=JSON.stringify(await encryptMessage(key,'result:'+job.id,result));
       if(packet.length>120000)packet=JSON.stringify(await encryptMessage(key,'result:'+job.id,
        {isError:true,content:[{type:'text',text:'The result is too large. Narrow the request or use the Ledger app.'}]}));
       await post({action:'result',id,job:job.id,result:packet});
     }
   }
   const heartbeat=setInterval(()=>{
     if(id&&!abort.signal.aborted&&Date.now()-lastContact>=10000)void post({action:'heartbeat',id}).catch(()=>{});
   },8000);
   listen().catch(()=>{if(!abort.signal.aborted){onEnd();setStatus('Session ended. Start a new connection to continue.');}});
   const stop=()=>{
     clearInterval(heartbeat);
     abort.abort();
     if(id)void fetch('/mcp/bridge',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json','X-Ledger-Account':vault.accountId()},body:JSON.stringify({action:'stop',id})}).catch(()=>{});
   };
   window.addEventListener('pagehide',stop);
   return ()=>{window.removeEventListener('pagehide',stop);stop();};
 },[enabled,scopeKey,vault,onEnd,onActive,onAuthorizedCount,requestApproval]);
 return <div><h3>ChatGPT</h3><p>Enable permissions above, then start a one-hour session. In ChatGPT add a custom MCP server with OAuth and this URL:</p>
 <code>{typeof window==='undefined'?'':window.location.origin}/mcp</code>
 <p>Approved tool results pass through the hosted MCP endpoint to ChatGPT. Your vault key stays in this tab. Changing permissions requires authorizing the connection again.</p>
 <p role="status">{enabled?'':status}</p></div>;
}
