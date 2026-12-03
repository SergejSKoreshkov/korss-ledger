'use client';
import {useEffect,useState} from 'react';
import {channelKey,decryptMessage,encryptMessage} from '../lib/mcp-channel.mjs';
import {definitions,listTools,runTool} from '../lib/mcp-tools';
import type {ClientVault} from '../lib/vault-client';
import ChatGptMcp from './chatgpt-mcp';

export default function McpSettings({vault}:{vault:ClientVault}){
  const [grants,setGrants]=useState<string[]>([]);
  const [busy,setBusy]=useState(true);
  const [secret,setSecret]=useState('');
  const [connected,setConnected]=useState(false);
  const [status,setStatus]=useState('');
  useEffect(()=>{
    vault.read(w=>w.mcpPermissions??[]).then(setGrants).catch(()=>setStatus('Could not load permissions')).finally(()=>setBusy(false));
  },[vault]);
  async function toggle(name:string,enabled:boolean){
    const previous=grants;
    setGrants(enabled?[...grants,name]:grants.filter(x=>x!==name));
    setBusy(true);
    try{
      const updated=await vault.update(w=>{
        const next=(w.mcpPermissions??[]).filter(x=>x!==name);
        if(enabled)next.push(name);
        w.mcpPermissions=next;
        return next;
      });
      setGrants(updated);
    }catch{setGrants(previous);setStatus('Could not save permissions');}finally{setBusy(false);}
  }
  useEffect(()=>{
    if(!connected)return;
    const controller=new AbortController();
    async function post(path:string,body:unknown){
      const res=await fetch('http://127.0.0.1:43871/'+path,{method:'POST',credentials:'omit',redirect:'error',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      if(!res.ok)throw Error('Pairing failed');
      return res.json();
    }
    async function poll(){
      const key=await channelKey(secret);
      while(!controller.signal.aborted){
        const nonce=crypto.randomUUID();
        const proof=await encryptMessage(key,'poll:'+nonce,nonce);
        const job=await decryptMessage(key,'job:'+nonce,await post('poll',{nonce,proof}));
        controller.signal.throwIfAborted();
        if(job){
          let answer;
          if(job.method==='tools/list')answer={result:{tools:await vault.read(listTools)}};
          else if(job.method==='tools/call'){
            const name=job.params?.name;
            try{
              const operate=(w:Parameters<typeof runTool>[0])=>{
                controller.signal.throwIfAborted();
                return runTool(w,name,job.params?.arguments??{},s=>window.confirm(s));
              };
              const result=name==='add_merchant_rule'?await vault.update(operate):await vault.read(operate);
              answer={result:{content:[{type:'text',text:JSON.stringify(result)}]}};
              setStatus('Last used tool: '+name);
            }catch{answer={result:{isError:true,content:[{type:'text',text:'Tool denied, invalid arguments, or operation unavailable.'}]}};}
          }else throw Error();
          await post('result',{id:job.id,result:await encryptMessage(key,'result:'+job.id,answer)});
        }else await new Promise(resolve=>setTimeout(resolve,750));
      }
    }
    poll().catch(()=>{if(!controller.signal.aborted){setStatus('Disconnected. Check the local server, pairing key, and browser local-network permission.');setConnected(false);}});
    return ()=>controller.abort();
  },[vault,connected,secret]);
  return <section className="panel"><h2>AI assistant access (MCP)</h2>
    <p>Choose what a connected assistant may access. Merchant descriptions can contain private information. Your assistant receives the results of permitted tools.</p>
    {definitions.map(d=><label key={d.name}><input type="checkbox" disabled={busy} checked={grants.includes(d.name)} onChange={e=>void toggle(d.name,e.target.checked)}/> {d.description}</label>)}
    <ChatGptMcp vault={vault} scopes={grants}/>
    <h3>Local desktop assistant</h3><p><a href="https://github.com/SergejSKoreshkov/korss-ledger/blob/main/docs/mcp.md" target="_blank" rel="noreferrer">Set up the local MCP server</a> in your assistant, enter its pairing key below, and keep Settings open during the session. Manage saved rules under Spending categories and rules.</p>
    <label>Assistant pairing key<input type="password" autoComplete="off" value={secret} disabled={connected} onChange={e=>setSecret(e.target.value.trim())}/></label>
    <button disabled={!connected&&(busy||!grants.length||!(/^[0-9a-f]{64}$/.test(secret)))} onClick={()=>{if(connected)setSecret('');setStatus(connected?'Disconnected':'Waiting for tool calls');setConnected(!connected);}}>{connected?'Disconnect assistant':'Connect assistant'}</button>
    <p role="status">{status}</p></section>;
}
