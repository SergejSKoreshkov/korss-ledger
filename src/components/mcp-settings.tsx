'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {channelKey,decryptMessage,encryptMessage} from '../lib/mcp-channel.mjs';
import {ToolInputError} from '../lib/mcp-action';
import {definitions,listTools} from '../lib/mcp-tools';
import {executeMcpTool,type RequestMcpApproval} from '../lib/mcp-client-execution';
import type {ClientVault} from '../lib/vault-client';
import ChatGptMcp from './chatgpt-mcp';

export default function McpSettings({vault,onDisconnect}:{vault:ClientVault;onDisconnect:()=>void}){
  const [search,setSearch]=useState('');
  const [authorizedCount,setAuthorizedCount]=useState<number|null>(null);
  const [grants,setGrants]=useState<string[]>([]);
  const [busy,setBusy]=useState(true);
  const [secret,setSecret]=useState('');
  const [connected,setConnected]=useState(false);
  const [chatGpt,setChatGpt]=useState(false);
  const [remoteActive,setRemoteActive]=useState<"connecting"|"awaiting"|"active">("connecting");
  const [localActive,setLocalActive]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null);
  const locked=connected||chatGpt;
  const active=chatGpt?remoteActive==="active":localActive;
  const stopChatGpt=useCallback(()=>{setChatGpt(false);setRemoteActive("connecting");},[]);
  useEffect(()=>{
    const modal=dialog.current;
    if(locked&&!modal?.open)modal?.showModal();
    if(!locked&&modal?.open){modal.close();onDisconnect();}
  },[locked,onDisconnect]);
  const [approval,setApproval]=useState<{message:string;finish:(approved:boolean)=>void}|null>(null);
  const requestApproval=useCallback<RequestMcpApproval>((message,signal,expires)=>new Promise(resolve=>{
    if(signal.aborted||Date.now()>=expires){resolve(false);return;}
    const cancel=()=>finish(false);
    const timer=setTimeout(cancel,Math.max(0,expires-Date.now()));
    function finish(approved:boolean){
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
      setApproval(current=>current?.finish===finish?null:current);
      resolve(approved&&!signal.aborted&&Date.now()<expires);
    }
    signal.addEventListener('abort',cancel,{once:true});
    setApproval({message,finish});
  }),[]);
  const [status,setStatus]=useState('');
  useEffect(()=>{
    vault.read(w=>w.mcpPermissions??[]).then(setGrants).catch(()=>setStatus('Could not load permissions')).finally(()=>setBusy(false));
  },[vault]);
  async function savePermissions(change:(current:string[])=>string[]){
    setBusy(true);
    try{
      const updated=await vault.update(w=>{
        const next=change(w.mcpPermissions??[]);
        w.mcpPermissions=next;
        return next;
      });
      setGrants(updated);
      if(!updated.length){
        stopChatGpt();
        setConnected(false);
        setLocalActive(false);
        setSecret('');
        setStatus('Disconnected because all tool permissions were removed.');
      }
    }catch{setStatus('Could not save permissions');}finally{setBusy(false);}
  }
  function toggle(name:string,enabled:boolean){
    return savePermissions(current=>enabled?[...new Set([...current,name])]:current.filter(item=>item!==name));
  }
  async function enableAll(){
    await savePermissions(current=>[...new Set([...current,...definitions.map(tool=>tool.name)])]);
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
        setLocalActive(true);
        if(job){
          let answer;
          if(job.method==='tools/list')answer={result:{tools:await vault.read(listTools)}};
          else if(job.method==='tools/call'){
            const name=job.params?.name;
            try{
              const result=await executeMcpTool(vault,name,job.params?.arguments??{},controller.signal,job.expires??Date.now()+40000,requestApproval);
              answer={result:{content:[{type:'text',text:JSON.stringify(result)}]}};
              setStatus('Last used tool: '+name);
            }catch(error){answer={result:{isError:true,content:[{type:'text',text:error instanceof ToolInputError?error.message:'Tool denied, invalid arguments, or operation unavailable.'}]}};}
          }else throw Error();
          await post('result',{id:job.id,result:await encryptMessage(key,'result:'+job.id,answer)});
        }else await new Promise(resolve=>setTimeout(resolve,750));
      }
    }
    poll().catch(()=>{if(!controller.signal.aborted){setStatus('Disconnected. Check the local server, pairing key, and browser local-network permission.');setConnected(false);setLocalActive(false);setSecret('');}});
    return ()=>controller.abort();
  },[vault,connected,secret,requestApproval]);
  const enabledCount=definitions.filter(tool=>grants.includes(tool.name)).length;
  const filtered=definitions.filter(d=>(d.name+' '+d.description).toLowerCase().includes(search.trim().toLowerCase()));
  const permissions=<>
    <div className="panel-title"><span>{enabledCount} of {definitions.length} permissions enabled</span>
      <button type="button" disabled={busy||enabledCount===definitions.length} onClick={()=>void enableAll()}>Enable all permissions</button>
    </div>
    <label className="mcp-search">Find a permission<input type="search" value={search} placeholder="Search by tool name or task" onChange={e=>setSearch(e.target.value)}/></label>
    <div className="mcp-permissions">
      {!filtered.length&&<p>No permissions match your search.</p>}
      {filtered.map(d=><label key={d.name}><input type="checkbox" disabled={busy} checked={grants.includes(d.name)} onChange={e=>void toggle(d.name,e.target.checked)}/>
        <span>{d.description}<small>{d.write?'Approval required':'Read only'} · {d.name}</small></span></label>)}
    </div>
  </>;
  function disconnect(){
    stopChatGpt();
    setConnected(false);
    setLocalActive(false);
    setSecret('');
    setStatus('Disconnected.');
  }
  return <section className="panel"><h2>AI assistant access (MCP)</h2>
    <p>Choose what a connected assistant may access. Merchant descriptions can contain private information. Your assistant receives the results of permitted tools. Approve each change in Ledger. An assistant can suggest categories, transfer routes, tax decisions, report groups and import mappings without a cloud AI key. Ledger records account movements and draft tax decisions only.</p>
    {!locked&&permissions}
    <ChatGptMcp vault={vault} scopes={grants} enabled={chatGpt} onEnd={stopChatGpt} onActive={setRemoteActive} onAuthorizedCount={setAuthorizedCount} requestApproval={requestApproval}/>
    <button disabled={locked||busy||!grants.length} onClick={()=>setChatGpt(true)}>Enable ChatGPT connection</button>
    <h3>Local desktop assistant</h3><p><a href="https://github.com/SergejSKoreshkov/korss-ledger/blob/main/docs/mcp.md" target="_blank" rel="noreferrer">Set up the local MCP server</a> in your assistant and enter its pairing key below.</p>
    <label>Assistant pairing key<input type="password" autoComplete="off" value={secret} disabled={locked} onChange={e=>setSecret(e.target.value.trim())}/></label>
    <button disabled={locked||busy||!grants.length||!(/^[0-9a-f]{64}$/.test(secret))} onClick={()=>{setStatus('');setConnected(true);}}>Connect assistant</button>
    {!locked&&<p role="status">{status}</p>}
    <dialog ref={dialog} className="panel mcp-lock" aria-labelledby="mcp-lock-title" onCancel={event=>event.preventDefault()}>
      {locked&&<>
        <h2 id="mcp-lock-title">MCP is working</h2>
        <p role="status"><strong>{active?'Active':chatGpt&&remoteActive==='awaiting'?'Awaiting ChatGPT authorization':'Connecting…'}</strong> · {chatGpt?'ChatGPT':'Local desktop assistant'}</p>
        <p>Keep this tab open. You can change tool access or disconnect to return to Ledger.</p>
        {chatGpt&&<><p>Use this endpoint in ChatGPT and approve the connection if prompted.</p><code>{typeof window==='undefined'?'':window.location.origin}/mcp</code><p>After changing access, refresh the tool list in ChatGPT and authorize the connection again.</p>
          {active&&authorizedCount!==null&&<p role="status">ChatGPT has access to {authorizedCount} of {enabledCount} enabled tools.</p>}</>}
        {approval&&<section className="notice mcp-approval" aria-labelledby="mcp-approval-title">
          <h3 id="mcp-approval-title" role="status">Approve MCP change</h3>
          <p>{approval.message}</p>
          <div className="mcp-approval-actions">
            <button type="button" onClick={()=>approval.finish(false)}>Decline</button>
            <button type="button" className="primary" onClick={()=>approval.finish(true)}>Approve</button>
          </div>
        </section>}
        {status&&<p role="status">{status}</p>}
        <button type="button" onClick={disconnect}>{chatGpt?'Disconnect ChatGPT':'Disconnect assistant'}</button>
        <fieldset><legend>Tool access</legend>{permissions}</fieldset>
      </>}
    </dialog>
  </section>;
}
