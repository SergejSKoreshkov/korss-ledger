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

export function TransferReview({data,busy,labelAccount,save,openEvent}:{data:Data;busy:boolean;labelAccount:(id:string)=>string;
 save:(path:string,body:unknown)=>Promise<boolean>;openEvent:(id:string)=>void}){
 const [limit,setLimit]=useState(10);
 const issues=data.transferReview.filter(issue=>issue.date.startsWith(String(data.year)));
 const elsewhere=data.transferReview.length-issues.length;
 const accounts=data.accounts.map(account=>account.account);
 const incomplete=issues.filter(issue=>issue.status==='incomplete').length;
 return <section className="panel transfer-review" aria-labelledby="transfer-review-title">
  <div className="panel-title"><div><h2 id="transfer-review-title">Transfers to complete</h2>
   <p role="status">{incomplete} {incomplete===1?'transfer is':'transfers are'} missing a side · {issues.length-incomplete} possible {issues.length-incomplete===1?'pair':'pairs'} counted as spending and income
    {elsewhere>0&&<> · {elsewhere} in other years</>}</p></div></div>
  {issues.length===0?<p>Every transfer in {data.year} has a source and a destination.</p>:<ul className="transfer-review-list">
   {issues.slice(0,limit).map(issue=><TransferRow key={issue.eventId} issue={issue} accounts={accounts} labelAccount={labelAccount} busy={busy} save={save} openEvent={openEvent} year={data.year}/>)}
  </ul>}
  {issues.length>limit&&<button type="button" onClick={()=>setLimit(limit+10)}>Show more</button>}
 </section>;
}

function TransferRow({issue,accounts,labelAccount,busy,save,openEvent,year}:{issue:TransferIssue;accounts:string[];labelAccount:(id:string)=>string;busy:boolean;
 save:(path:string,body:unknown)=>Promise<boolean>;openEvent:(id:string)=>void;year:number}){
 const [value,setValue]=useState(issue.candidates[0]?'peer:'+issue.candidates[0].eventId:'');
 const choice=transferChoice(value);
 return <li className="transfer-review-item">
  <div className="transfer-review-summary">
   <button type="button" className="text-button" onClick={()=>openEvent(issue.eventId)}>{issue.description}</button>
   <span>{issue.date} · {labelAccount(issue.account)} · <strong>{amountText(issue.amount,issue.currency)}</strong></span>
   <span className={'badge '+(issue.status==='incomplete'?'amber':'')}>{issue.status==='incomplete'?'Missing '+issue.missing:'Possible transfer'}</span>
  </div>
  <form className="transfer-review-editor" onSubmit={async event=>{
   event.preventDefault();
   if(!choice)return;
   await save('peerId' in choice?'transfers/link?year='+year:'transfers/target?year='+year,{eventId:issue.eventId,...choice});
  }}>
   <TransferSide issue={issue} accounts={accounts} labelAccount={labelAccount} value={value} onChange={setValue} busy={busy}/>
   <div className="category-review-actions">
    <button type="button" disabled={busy} onClick={()=>void save('transfers/dismiss?year='+year,{eventId:issue.eventId})}>Not a transfer</button>
    <button className="primary" disabled={busy||!choice}>Confirm transfer</button>
   </div>
  </form>
 </li>;
}
