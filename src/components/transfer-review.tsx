'use client';
import {useState} from 'react';
import type {state} from '@/lib/vault-workspace';
import type {TransferIssue} from '@/lib/transfers';

type Data=ReturnType<typeof state>;
const amountText=(amount:string,currency:string)=>{
 try{return new Intl.NumberFormat('en-IE',{style:'currency',currency}).format(Number(amount));}
 catch{return amount+' '+currency;}
};

// The other side of a transfer is either a matching entry, another account, or nothing because it was not a transfer.
export function TransferSide({issue,accounts,labelAccount,value,onChange,busy}:{issue:Pick<TransferIssue,'account'|'missing'|'candidates'>;
 accounts:string[];labelAccount:(id:string)=>string;value:string;onChange:(value:string)=>void;busy:boolean}){
 const [custom,setCustom]=useState(false);
 const others=accounts.filter(account=>account!==issue.account);
 const label=issue.missing==='destination'?'Money went to':'Money came from';
 return custom?<label>{label}<input autoFocus required maxLength={100} placeholder="Account name" value={value.startsWith('account:')?value.slice(8):''}
   disabled={busy} onChange={event=>onChange('account:'+event.target.value)} onBlur={event=>{if(!event.target.value)setCustom(false);}}/></label>:
  <label>{label}<select required disabled={busy} value={value} onChange={event=>{
   if(event.target.value==='custom'){setCustom(true);onChange('account:');}else onChange(event.target.value);
  }}>
   <option value="" disabled>Choose the other side</option>
   {issue.candidates.length>0&&<optgroup label="Matching entries">{issue.candidates.map(candidate=><option key={candidate.eventId} value={'peer:'+candidate.eventId}>
    {candidate.date} · {labelAccount(candidate.account)} · {amountText(candidate.amount,candidate.currency)} · {candidate.description.slice(0,40)}
   </option>)}</optgroup>}
   <optgroup label="Account without a matching entry">{others.map(account=><option key={account} value={'account:'+account}>{labelAccount(account)}</option>)}
    <option value="custom">Another account…</option></optgroup>
  </select></label>;
}

export function transferChoice(value:string){
 if(value.startsWith('peer:'))return {peerId:value.slice(5)};
 const account=value.startsWith('account:')?value.slice(8).trim():'';
 return account?{account}:null;
}

export function TransferReview({data,busy,labelAccount,save,openEvent,analyze,progress}:{data:Data;busy:boolean;labelAccount:(id:string)=>string;
 save:(path:string,body:unknown)=>Promise<boolean>;openEvent:(id:string)=>void;analyze:()=>void;progress:{done:number;total:number}|null}){
 const [limit,setLimit]=useState(10);
 const issues=data.transferReview.filter(issue=>issue.date.startsWith(String(data.year)));
 const elsewhere=data.transferReview.length-issues.length;
 const accounts=data.accounts.map(account=>account.account);
 const incomplete=issues.filter(issue=>issue.status==='incomplete').length;
 const drafts=data.transferAiReviewed;
 const [excluded,setExcluded]=useState<string[]>([]);
 const selected=drafts.filter(group=>!excluded.includes(group.id)).map(group=>group.id);
 const draftIds=new Set(drafts.map(group=>group.id));
 const groups=data.transferGroups.filter(group=>!draftIds.has(group.id));
 const apply=(ids:string[])=>save('transfers/apply-ai?year='+data.year,{ids});
 return <section className="panel transfer-review" aria-labelledby="transfer-review-title">
  <div className="panel-title"><div><h2 id="transfer-review-title">Transfers to complete</h2>
   <p role="status">{data.transferGroups.length} groups · {incomplete} {incomplete===1?'transfer is':'transfers are'} awaiting a matching entry · {issues.length-incomplete} possible {issues.length-incomplete===1?'transfer':'transfers'}
    {elsewhere>0&&<> · {elsewhere} in other years</>}</p></div>
   {data.categoryAiEnabled&&(!!data.transferAiPending.length||progress)&&<button type="button" disabled={busy} onClick={analyze}>Analyze transfers with AI</button>}
  </div>
  {groups.some(g=>!g.target&&!g.items[0].expectedAccount)&&<p>{groups.filter(g=>!g.target&&!g.items[0].expectedAccount).length} groups need account evidence. Match individual entries or import the other statement. Save a recurring pattern when available. AI skips groups without a reliable match.</p>}
  {progress&&<p role="status">Analyzing transfer groups · {progress.done} of {progress.total}</p>}
  {!!drafts.length&&<section aria-label="AI-reviewed transfers">
   <div className="panel-title"><h3>AI-reviewed transfers</h3>
    <button type="button" disabled={busy} onClick={()=>setExcluded(selected.length===drafts.length?drafts.map(g=>g.id):[])}>{selected.length===drafts.length?'Deselect all':'Select all'}</button>
    <button className="primary" type="button" disabled={busy||!selected.length} onClick={()=>void apply(selected)}>Approve selected and remember ({selected.length})</button></div>
   <p>Approval saves the account pattern. Ledger links unique matching statement entries and records the account name when the other entry is missing.</p>
   <ul className="transfer-review-list">{drafts.map(group=><li key={group.id} className="transfer-review-item">
    <label><input type="checkbox" disabled={busy} checked={selected.includes(group.id)} onChange={()=>setExcluded(old=>old.includes(group.id)?old.filter(key=>key!==group.id):[...old,group.id])}/> Include this group</label>
    <p><strong>{group.label}</strong> · {group.items.length} entries · {labelAccount(group.items[0].account)} {group.items[0].missing==='source'?'from':'to'} {labelAccount(group.target!)}</p>
    <button type="button" disabled={busy} onClick={()=>void apply([group.id])}>Approve group and remember</button>
    <button type="button" disabled={busy} onClick={()=>void save('transfers/reject-ai?year='+data.year,{id:group.id})}>Review manually</button>
   </li>)}</ul>
  </section>}
  {!issues.length&&<p>No transfers to review in {data.year}.</p>}
  <ul className="transfer-review-list">
   {groups.slice(0,limit).map(group=>group.items.length===1?<TransferRow key={group.id} issue={group.items[0]}
    accounts={accounts} labelAccount={labelAccount} busy={busy} save={save} openEvent={openEvent} year={data.year} group={group}/>:
    <li key={group.id}><details className="review-group">
     <summary><strong>{group.label}</strong> · {group.items.length} entries <small>{labelAccount(group.items[0].account)}
      {group.items[0].expectedAccount&&<> {group.items[0].missing==='source'?'from':'to'} {labelAccount(group.items[0].expectedAccount)}</>}</small></summary>
     {group.canRemember&&<GroupRule group={group} accounts={accounts} labelAccount={labelAccount} busy={busy} year={data.year} save={save}/>}
     <ul className="transfer-review-list"><TransferExamples group={group} accounts={accounts} labelAccount={labelAccount} busy={busy} save={save} openEvent={openEvent} year={data.year}/></ul>
    </details></li>)}
  </ul>
  {groups.length>limit&&<button type="button" onClick={()=>setLimit(limit+10)}>Show more transfer groups</button>}
  {!!Object.keys(data.transferRules).length&&<details className="review-group"><summary>Saved transfer rules</summary>
   {Object.entries(data.transferRules).map(([id,rule])=><div key={id} className="toolbar">
    <span>{rule.label} · {labelAccount(rule.account)} ↔ {labelAccount(rule.target)}</span>
    <button type="button" disabled={busy} onClick={()=>void save('transfers/remove-rule?year='+data.year,{id})}>Remove rule</button>
   </div>)}
  </details>}
 </section>;
}

type Group=Data['transferGroups'][number];
type RowProps={accounts:string[];labelAccount:(id:string)=>string;busy:boolean;save:(path:string,body:unknown)=>Promise<boolean>;openEvent:(id:string)=>void;year:number};

function GroupRule({group,accounts,labelAccount,busy,year,save}:Omit<RowProps,'openEvent'>&{group:Group}){
 const [account,setAccount]=useState(group.target??'');
 const [first]=group.items;
 return <form className="transfer-review-editor" onSubmit={event=>{
  event.preventDefault();
  if(account)void save('transfers/remember?year='+year,{id:group.id,account});
 }}>
  <label>{first.missing==='source'?'Money came from':'Money went to'}<select required value={account} onChange={event=>setAccount(event.target.value)} disabled={busy}>
   <option value="">Choose account</option>
   {accounts.filter(id=>id!==first.account).map(id=><option key={id} value={id}>{labelAccount(id)}</option>)}
  </select></label>
  <button className="primary" disabled={busy||!account}>Confirm group and remember</button>
 </form>;
}

function TransferExamples({group,...props}:RowProps&{group:Group}){
 const [limit,setLimit]=useState(3);
 return <>{group.items.slice(0,limit).map(issue=><TransferRow key={issue.eventId} issue={issue} {...props}/>)}
  {group.items.length>limit&&<li><button type="button" onClick={()=>setLimit(limit+10)}>Show more entries</button></li>}</>;
}

function TransferRow({issue,accounts,labelAccount,busy,save,openEvent,year,group}:RowProps&{issue:TransferIssue;group?:Group}){
 const [value,setValue]=useState('');
 const [remember,setRemember]=useState(false);
 const choice=transferChoice(value);
 return <li className="transfer-review-item">
  <div className="transfer-review-summary">
   <button type="button" className="text-button" onClick={()=>openEvent(issue.eventId)}>{issue.description}</button>
   <span>{issue.date} · {labelAccount(issue.account)} · <strong>{amountText(issue.amount,issue.currency)}</strong></span>
   <span className={'badge '+(issue.status==='incomplete'?'amber':'')}>{issue.expectedAccount?'Unpaired · '+(issue.missing==='source'?'from ':'to ')+labelAccount(issue.expectedAccount):issue.status==='incomplete'?'Missing '+issue.missing:'Possible transfer'}</span>
  </div>
  {issue.expectedAccount&&<small>{issue.candidates.length?'Check the matching entries before choosing one.':'No matching entry yet. Ledger will check again on import.'}</small>}
  <form className="transfer-review-editor" onSubmit={async event=>{
   event.preventDefault();
   if(!choice)return;
   if(group&&remember&&'account' in choice){
    await save('transfers/remember?year='+year,{id:group.id,account:choice.account});
   }else await save('peerId' in choice?'transfers/link?year='+year:'transfers/target?year='+year,{eventId:issue.eventId,...choice});
  }}>
   <TransferSide issue={issue} accounts={accounts} labelAccount={labelAccount} value={value} onChange={setValue} busy={busy}/>
   {group?.canRemember&&choice?.account&&accounts.includes(choice.account)&&<label>
    <input type="checkbox" checked={remember} onChange={event=>setRemember(event.target.checked)} disabled={busy}/> Remember this pattern
   </label>}
   <div className="category-review-actions">
    <button type="button" disabled={busy} onClick={()=>void save('transfers/dismiss?year='+year,{eventId:issue.eventId})}>Not a transfer</button>
    <button className="primary" disabled={busy||!choice}>Confirm transfer</button>
   </div>
  </form>
 </li>;
}
