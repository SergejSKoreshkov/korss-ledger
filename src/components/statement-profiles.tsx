'use client';
import {useMemo,useRef,useState} from 'react';
import {FileSpreadsheet,FolderOpen,Plus} from 'lucide-react';
import {parseStatement} from '@/lib/parser';
import {baseProfile,builtinStatementProfiles,fieldsFor,readStatementTable,statementInputFor,type ProfileConfig,type StatementProfile} from '@/lib/statement-profiles';
import {safeStatementColumns} from '@/lib/statement-profile-ai';
import {prepareStatementProfile,previewImport,stageStatementProfile} from '@/lib/vault-workspace';
import type {ClientVault} from '@/lib/vault-client';

export type MappingFile={filename:string;bytes:Uint8Array;scope:string;reason?:string};
type Preview=ReturnType<typeof previewImport>;
type Props={vault:ClientVault;profiles:StatementProfile[];file:MappingFile|null;scope:string;busy:boolean;close:()=>void;
 stage:(preview:Preview,filename:string)=>void;reload:()=>Promise<void>};
const names={ 'bank-csv':'Bank transactions','bank-swedbank':'Swedbank','bank-revolut':'Revolut Personal','ledger-wallet':'Ledger Wallet',
 'cdc-crypto':'Crypto.com Wallet','cdc-cash':'Crypto.com Cash','cdc-card':'Crypto.com Card'};
const bankAliases:Record<string,string[]>={Date:['date','booking date','transaction date','posting date','datums'],
 Description:['description','details','description of payment','memo','narrative','merchant','purpose'],
 Amount:['amount','signed amount','net amount','summa'],Currency:['currency','ccy','valūta'],
 Debit:['debit','money out','withdrawal'],Credit:['credit','money in','deposit'],Direction:['direction','debit credit','debit/credit']};
const normalize=(value:string)=>value.trim().toLowerCase();

export function StatementProfiles({vault,profiles,file,scope,busy,close,stage,reload}:Props){
 const [template,setTemplate]=useState<StatementProfile|null>(null);
 const [sample,setSample]=useState<MappingFile|null>(null);
 const [picking,setPicking]=useState(false);
 const [working,setWorking]=useState(false);
 const [error,setError]=useState('');
 const input=useRef<HTMLInputElement>(null);
 const selectedFile=file??sample;
 function pick(profile:StatementProfile|null){
  setTemplate(profile);setSample(null);setPicking(true);setError('');input.current?.click();
 }
 function reset(){setSample(null);setTemplate(null);setPicking(false);setError('');}
 async function remove(profile:StatementProfile){
  if(!window.confirm('Remove '+profile.name+' from automatic statement matching?'))return;
  setWorking(true);setError('');
  try{
   await vault.update(workspace=>{workspace.statementProfiles=(workspace.statementProfiles??[]).filter(item=>item.id!==profile.id);});
   if(template?.id===profile.id)reset();
   await reload();
  }catch(error){setError((error as Error).message);}
  finally{setWorking(false);}
 }
 function list(items:StatementProfile[],builtIn:boolean){
  return <ul className="statement-profile-list">{items.map(profile=><li key={profile.id}>
   <div className="statement-profile-row">
    <FileSpreadsheet size={19} aria-hidden="true"/>
    <div><strong>{profile.name}</strong><small>{profile.input.toUpperCase()} · {builtIn?'Built-in':'Version '+profile.version}</small></div>
    <div className="statement-profile-actions">
     <button type="button" disabled={busy||working||!!selectedFile} aria-label={(builtIn?'Customize ':'Edit ')+profile.name} onClick={()=>pick(profile)}>{builtIn?'Customize':'Edit'}</button>
     {!builtIn&&<button type="button" disabled={busy||working||!!selectedFile} aria-label={'Remove '+profile.name} onClick={()=>void remove(profile)}>Remove</button>}
    </div>
   </div>
   <details className="statement-profile-rules"><summary>Matching rules</summary>
    {profile.filenamePrefix&&<p>Filename starts with <code>{profile.filenamePrefix}</code></p>}
    <ul className="statement-profile-columns" aria-label="Recognized columns">{profile.headers.map((header,index)=><li key={index}>{header}</li>)}</ul>
   </details>
  </li>)}</ul>;
 }
 return <section className="panel statement-profiles" aria-labelledby="statement-profiles-title">
  <div className="panel-title statement-profiles-heading">
   <div><h2 id="statement-profiles-title">Statement profiles</h2><p>Approved profiles detect matching files. Every import still gets a preview.</p></div>
   <button type="button" className="primary" disabled={busy||working||!!selectedFile} onClick={()=>pick(null)}><Plus size={17} aria-hidden="true"/>New profile</button>
  </div>
  <input hidden ref={input} type="file" accept=".csv,.xls,.xlsx,.json" aria-label="Example statement"
   onChange={async event=>{
    const value=event.currentTarget.files?.[0];
    event.currentTarget.value='';
    if(!value)return;
    setWorking(true);setError('');
    try{
     if(value.size>15*1024*1024)throw Error('Maximum upload size is 15 MB.');
     setSample({filename:value.name,bytes:new Uint8Array(await value.arrayBuffer()),scope});
    }catch(error){setError((error as Error).message);}
    finally{setWorking(false);}
   }}/>
  {error&&<p role="alert" className="notice error">{error}</p>}
  {picking&&!selectedFile&&<div className="statement-profile-picker">
   <div><strong>{template?'Example for '+template.name:'Add a statement example'}</strong><small>CSV, XLS, XLSX or JSON · up to 15 MB</small></div>
   <div className="statement-profile-actions">
    <button type="button" disabled={busy||working} onClick={()=>input.current?.click()}><FolderOpen size={16} aria-hidden="true"/>Choose file</button>
    <button type="button" disabled={working} onClick={reset}>Cancel</button>
   </div>
  </div>}
  {selectedFile&&<MappingEditor key={selectedFile.filename+'|'+(template?.id??'')} file={selectedFile} profiles={profiles} template={template}
   vault={vault} close={()=>{reset();close();}} stage={async(preview,filename)=>{
    stage(preview,filename);reset();close();await reload();
   }}/>}
  <div className="statement-profile-groups">
   <section aria-label="Your profiles"><h3>Your profiles <span className="badge">{profiles.length}</span></h3>
    {profiles.length?list(profiles,false):<p>Profiles you approve will appear here.</p>}
   </section>
   <section aria-label="Built-in profiles"><h3>Built-in profiles <span className="badge">{builtinStatementProfiles.length}</span></h3>
    {list(builtinStatementProfiles,true)}
   </section>
  </div>
 </section>;
}

function startConfig(file:MappingFile,template:StatementProfile|null):ProfileConfig {
 const kind=statementInputFor(file.filename,file.bytes)??'csv';
 const {id:_,version:__,...config}=template??{...baseProfile,id:'',version:0};
 const initial:ProfileConfig={...config,input:kind,name:template?template.name+(builtinStatementProfiles.some(item=>item.id===template.id)?' (custom)':''):''};
 try{
  const table=readStatementTable(file.filename,file.bytes,initial);
  const fields=fieldsFor(initial.target).flatMap(field=>{
   const preferred=initial.mapping.fields.find(item=>item.field===field)?.column??field;
   const source=table.headers.find(header=>normalize(header)===normalize(preferred)||
    (!template&&bankAliases[field]?.includes(normalize(header))));
   return source?[{field,column:source}]:[];
  });
  const has=(field:string)=>fields.some(item=>item.field===field);
  const amountStyle=template?initial.mapping.amountStyle:has('Debit')&&has('Credit')?'split':has('Direction')?'direction':'signed';
  return {...initial,delimiter:table.delimiter,recordPath:table.recordPath,mapping:{...initial.mapping,fields,amountStyle}};
 }catch{return initial;}
}

function MappingEditor({file,profiles,template,vault,close,stage}:{file:MappingFile;profiles:StatementProfile[];template:StatementProfile|null;
 vault:ClientVault;close:()=>void;stage:(preview:Preview,filename:string)=>Promise<void>}){
 const [selected,setSelected]=useState(template?.id??'');
 const [config,setConfig]=useState(()=>startConfig(file,template));
 const [preview,setPreview]=useState<{summary:Preview['preview'];source:string[][];headers:string[]}|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const layout=useMemo(()=>{
  try{return {table:readStatementTable(file.filename,file.bytes,config),error:''};}
  catch(error){return {table:null,error:(error as Error).message};}
 },[file,config.delimiter,config.headerRow,config.sheet,config.recordPath]); // Column mappings do not change the source table.
 const bank=config.target==='bank-csv';
 const update=(patch:Partial<ProfileConfig>)=>{setConfig(current=>({...current,...patch}));setPreview(null);setError('');};
 const mapping=(patch:Partial<ProfileConfig['mapping']>)=>update({mapping:{...config.mapping,...patch}});
 async function run(work:()=>Promise<void>){
  setBusy(true);setError('');
  try{await work();}catch(error){setError((error as Error).message);}finally{setBusy(false);}
 }
 async function ai(){
  if(!layout.table)return;
  const key=await vault.read(workspace=>{
   if(!workspace.categoryAiEnabled)throw Error('Enable cloud AI in Settings before requesting a mapping.');
   return workspace.categoryOpenAiKey;
  });
  const response=await fetch('/api/statements/ai',{method:'POST',signal:AbortSignal.timeout(20000),headers:{
   'Content-Type':'application/json','X-Ledger-Account':vault.accountId(),...(key?{Authorization:'Bearer '+key}:{})},
   body:JSON.stringify({columns:safeStatementColumns(layout.table.headers,layout.table.rows),preferred:selected?config.target:null})});
  const body=await response.json();
  if(!response.ok)throw Error(body.error??'AI mapping is unavailable.');
  if(!body.target)throw Error('The model could not identify a supported statement. Choose a format and map its columns.');
  const fields=(body.fields as {field:string;id:number}[]).flatMap(entry=>{
   const header=layout.table!.headers[entry.id];
   return header&&fieldsFor(body.target).includes(entry.field)?[{field:entry.field,column:header}]:[];
  });
  update({target:body.target,mapping:{...config.mapping,fields,dateStyle:body.dateStyle,amountStyle:body.amountStyle,decimal:body.decimal}});
 }
 async function review(){
  if(!layout.table)return;
  const value=await vault.read(workspace=>{
   const copy=structuredClone(workspace);
   const id=profiles.some(item=>item.id===selected)?selected:undefined;
   const profile=prepareStatementProfile(copy,file.filename,file.bytes,config,id);
   const result=previewImport(copy,file.filename,file.bytes,file.scope,[],profile);
   const rows=parseStatement(file.filename,file.bytes,file.scope,profile).rows.slice(0,5);
   const source=rows.map(row=>layout.table!.rows[layout.table!.lines.indexOf(row.line)]??[]);
   return {summary:result.preview,headers:layout.table!.headers,source};
  });
  setPreview(value);
 }
 return <section className="statement-mapper" aria-label="Statement mapping">
  <div className="panel-title"><div><h3>Map statement</h3><span className="statement-mapper-file">{file.filename}</span></div>
   <button type="button" disabled={busy} onClick={close}>Close mapping</button></div>
  {file.reason&&<p>{file.reason}</p>}
  <fieldset disabled={busy}>
   <legend>File setup</legend>
   <div className="statement-mapper-grid">
    <label>Start from<select value={selected} onChange={event=>{
     const id=event.target.value;setSelected(id);
     setConfig(startConfig(file,[...builtinStatementProfiles,...profiles].find(item=>item.id===id)??null));setPreview(null);
    }}><option value="">New profile</option>{[...builtinStatementProfiles,...profiles].map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label>Profile name<input value={config.name} maxLength={80} onChange={event=>update({name:event.target.value})}/></label>
    <label>Statement format<select value={config.target} onChange={event=>update({target:event.target.value as ProfileConfig['target'],mapping:{...config.mapping,fields:[]}})}>
     {Object.entries(names).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    <label>Filename starts with (optional)<input value={config.filenamePrefix} maxLength={48} onChange={event=>update({filenamePrefix:event.target.value})}/></label>
    {config.input==='csv'&&<label>Delimiter<select value={config.delimiter??''} onChange={event=>update({delimiter:(event.target.value||null) as ProfileConfig['delimiter']})}>
     <option value="">Detect</option><option value=",">Comma</option><option value=";">Semicolon</option><option value={'\t'}>Tab</option><option value="|">Pipe</option>
    </select></label>}
    {(config.input==='xls'||config.input==='xlsx')&&<label>Worksheet number<input type="number" min={1} max={32} value={config.sheet+1} onChange={event=>update({sheet:Math.max(0,Number(event.target.value)-1)})}/></label>}
    {config.input==='json'?<label>JSON record path (optional)<input value={config.recordPath.join('.')} placeholder="data.transactions" onChange={event=>update({recordPath:event.target.value?event.target.value.split('.'):[]})}/></label>:
     <label>Header row<input type="number" min={1} max={51} value={config.headerRow+1} onChange={event=>update({headerRow:Math.max(0,Number(event.target.value)-1)})}/></label>}
   </div>
  </fieldset>
  {layout.error&&<p role="alert" className="notice error">{layout.error}</p>}
  {layout.table&&<fieldset disabled={busy}>
   <legend>Column mapping</legend>
    {bank&&<div className="statement-mapper-grid">
     <label>Dates<select value={config.mapping.dateStyle} onChange={event=>mapping({dateStyle:event.target.value as ProfileConfig['mapping']['dateStyle']})}>
      <option value="iso">Year–month–day</option><option value="dmy">Day–month–year</option><option value="mdy">Month–day–year</option></select></label>
     <label>Amount layout<select value={config.mapping.amountStyle} onChange={event=>mapping({amountStyle:event.target.value as ProfileConfig['mapping']['amountStyle']})}>
      <option value="signed">Signed amount</option><option value="direction">Amount and direction</option><option value="split">Separate debit and credit</option></select></label>
     <label>Decimal separator<select value={config.mapping.decimal} onChange={event=>mapping({decimal:event.target.value as '.'|','})}><option value=".">Period</option><option value=",">Comma</option></select></label>
     <label>Fixed currency (optional)<input value={config.mapping.currency??''} maxLength={3} onChange={event=>mapping({currency:event.target.value.toUpperCase()||null})}/></label>
     {config.mapping.amountStyle==='direction'&&<>
      <label>Debit codes (comma-separated)<input defaultValue={config.mapping.debitCodes?.join(', ')??'D, debit, DBIT, out'}
       key={selected+'-debit'} onChange={event=>mapping({debitCodes:event.target.value.split(',').map(value=>value.trim()).filter(Boolean)})}/></label>
      <label>Credit codes (comma-separated)<input defaultValue={config.mapping.creditCodes?.join(', ')??'C, K, credit, CRDT, in'}
       key={selected+'-credit'} onChange={event=>mapping({creditCodes:event.target.value.split(',').map(value=>value.trim()).filter(Boolean)})}/></label>
     </>}
     {config.mapping.fields.some(item=>item.field==='Kind')&&<label>Transaction type aliases<textarea key={selected+'-kinds'}
      defaultValue={config.mapping.kinds?.map(item=>item.value+'='+item.kind).join('\n')??''}
      placeholder={'Own account=transfer\nReturned payment=refund'}
      onChange={event=>mapping({kinds:event.target.value.split(/\r?\n/).filter(line=>line.trim()).map(line=>{
       const [value,kind]=line.split('=').map(part=>part.trim());
       return {value,kind:(kind??'') as 'transfer'|'expense'|'income'|'refund'};
      })})}/><small>One per line. Use transfer, expense, income or refund.</small></label>}
    </div>}
    <div className="statement-mapper-grid statement-map-fields">{fieldsFor(config.target).filter(field=>!bank||
     (field==='Debit'||field==='Credit'?config.mapping.amountStyle==='split':field==='Amount'?config.mapping.amountStyle!=='split':field==='Direction'?config.mapping.amountStyle==='direction':true)).map(field=>
     <label key={field}>{field}<select value={config.mapping.fields.find(item=>item.field===field)?.column??''} onChange={event=>{
      const column=event.target.value;mapping({fields:[...config.mapping.fields.filter(item=>item.field!==field),...(column?[{field,column}]:[])]});
     }}><option value="">Choose source column</option>{layout.table!.headers.filter(Boolean).map((header,index)=><option key={index}>{header}</option>)}</select></label>)}</div>
    <div className="statement-profile-actions">
     <button type="button" onClick={()=>void run(ai)}>Suggest mapping with AI</button>
     <button type="button" className="primary" onClick={()=>void run(review)}>Preview mapping</button>
    </div>
    <p className="statement-ai-note">AI suggestions send selected column names and inferred types to OpenAI.</p>
  </fieldset>}
  {error&&<p role="alert" className="notice error">{error}</p>}
  {preview&&<section className="statement-map-preview" aria-label="Mapping preview">
   <h4>Review converted rows</h4>
   <p>{String(preview.summary.added??0)} new rows · {String(preview.summary.duplicates??0)} duplicates</p>
   {Array.isArray(preview.summary.warnings)&&(preview.summary.warnings as string[]).map((warning,index)=><p key={index}>{warning}</p>)}
   <div className="table-wrap"><table><thead><tr><th>Source values</th><th>Ledger fields</th></tr></thead><tbody>
    {(preview.summary.sample as Record<string,string>[]).map((row,index)=><tr key={index}>
     <td>{(preview.source[index]??[]).filter(Boolean).join(' · ')}</td>
     <td>{Object.entries(row).filter(([,value])=>value).map(([field,value])=><div key={field}>{field}: {value}</div>)}</td>
    </tr>)}
   </tbody></table></div>
   <button type="button" className="primary" disabled={busy} onClick={()=>void run(async()=>{
    const result=await vault.update(workspace=>stageStatementProfile(workspace,file.filename,file.bytes,file.scope,config,
     profiles.some(item=>item.id===selected)?selected:undefined));
    await stage(result,file.filename);
   })}>Approve profile</button>
  </section>}
 </section>;
}
