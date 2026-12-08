'use client';

import {useState} from 'react';
import {accountName} from '@/lib/catalog';
import type {importOutcome,reconcileAccountValues,RuleImpact,taxEvidence} from '@/lib/workspace-insights';

const money=(value:string|null)=>value===null?'Unavailable':new Intl.NumberFormat('en-IE',{style:'currency',currency:'EUR'}).format(Number(value));

export function ImportReceipt({result,navigate}:{result:ReturnType<typeof importOutcome>;navigate:(view:string,year?:number)=>void}){
 const gaps=[
  [result.categoryCount,result.categoryCount===1?'category confirmation':'category confirmations'],
  [result.transferCount,result.transferCount===1?'transfer to check':'transfers to check'],
  [result.taxCount,result.taxCount===1?'record with tax warnings':'records with tax warnings'],
 ] as const;
 return <section className="panel" aria-labelledby="last-import-title">
  <div className="panel-title"><div><h2 id="last-import-title">Import results</h2><p>{result.files.join(', ')}</p></div></div>
  <div className="portfolio-summary">
   <div><small>Unique source rows</small><strong>{result.sourceRows}</strong></div>
   {!!result.overlapRows&&<div><small>Overlapping rows</small><strong>{result.overlapRows}</strong></div>}
   <div><small>Matched transactions</small><strong>{result.transactions}</strong></div>
   <div><small>Instruments</small><strong>{result.instruments}</strong></div>
   <div><small>Statement balances</small><strong>{result.balances}</strong></div>
   {!!result.priceObservations&&<div><small>Dated price observations</small><strong>{result.priceObservations}</strong></div>}
   {!!result.vidRecords&&<div><small>VID account records</small><strong>{result.vidRecords}</strong></div>}
  </div>
  {!!result.accounts.length&&<ul className="insight-accounts">{result.accounts.map(item=><li key={item.id}>
   <span>{item.name||accountName(item.id)}</span><strong>{money(item.value)}</strong>
  </li>)}</ul>}
  {gaps.some(([count])=>count>0)?<div>
   <h3>Needs attention from this import</h3>
   <ul>{gaps.filter(([count])=>count>0).map(([count,label])=><li key={label}>{count} {label}</li>)}</ul>
   <button type="button" onClick={()=>navigate('review',result.years[0])}>Open reviews</button>
  </div>:<p>No open category, transfer, or tax checks were found on the matched transactions.</p>}
  {!!result.accounts.length&&<button type="button" onClick={()=>navigate('accounts')}>Open accounts</button>}
 </section>;
}

export function RuleImpactPreview({impact,labelAccount}:{impact:RuleImpact;labelAccount:(account:string)=>string}){
 return <>
  <h2>Review rule changes</h2>
  <p>{impact.count===1?'1 existing transaction will change':`${impact.count} existing transactions will change`}
   {impact.years.length>0&&<> · {impact.years.join(', ')}</>}</p>
  {!impact.count&&<p>You can save this rule for future transactions.</p>}
  {!!impact.examples.length&&<div className="table-wrap">
   <table><thead><tr><th>Transaction</th><th>Before</th><th>After</th></tr></thead><tbody>
    {impact.examples.map(item=><tr key={item.id}><td>{item.description}<small className="insight-meta">{item.day} · {labelAccount(item.account)}</small></td>
     <td>{item.before}</td><td>{item.after}</td></tr>)}
   </tbody></table>
  </div>}
  {impact.count>impact.examples.length&&<p>Showing {impact.examples.length} of {impact.count} affected transactions.</p>}
 </>;
}

type Evidence=NonNullable<ReturnType<typeof taxEvidence>>;
export function TaxEvidencePanel({evidence}:{evidence:Evidence}){
 return <section aria-label="Tax evidence">
  <h3>Evidence and next steps</h3>
  {!!evidence.needed.length&&<ul>{evidence.needed.map(item=><li key={item}>{item}</li>)}</ul>}
  {!evidence.sources.length&&<p>No imported source rows are available for this transaction.</p>}
  {evidence.sources.map(({filename,line,fields},index)=><details key={filename+':'+line+':'+index} open={index===0}>
   <summary>{filename} · row {line}</summary>
   {fields.length?<dl className="insight-facts">{fields.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>:
    <p>Open the original statement row to inspect the available fields.</p>}
  </details>)}
  {evidence.review?.note&&<p><strong>Saved evidence</strong> · {evidence.review.note}</p>}
 </section>;
}

export function AccountReconciliation({rows,initial,openAsset}:{rows:ReturnType<typeof reconcileAccountValues>;initial:string;openAsset:(key:string)=>void}){
 const [selected,setSelected]=useState(rows.some(row=>row.id===initial)?initial:rows[0]?.id??'');
 const row=rows.find(item=>item.id===selected);
 return <>
  <h2>Compare account values</h2>
  {!row?<p>Import an account or record a balance to start comparing.</p>:<>
   <label>Account<select value={selected} onChange={event=>setSelected(event.target.value)}>
    {rows.map(item=><option key={item.id} value={item.id}>{item.name||accountName(item.id)}</option>)}
   </select></label>
   <dl className="insight-facts">
    <div><dt>Cash valued in EUR</dt><dd>{money(row.cash)}</dd></div>
    <div><dt>Holdings valued in EUR</dt><dd>{money(row.investments)}</dd></div>
    <div><dt>Current reconstructed value</dt><dd>{money(row.reconstructed)}</dd></div>
    <div><dt>Reported balance{row.report&&<> · {row.report.recordedOn}</>}</dt><dd>{money(row.report?.amountEur??null)}</dd></div>
    {row.report&&<div><dt>Calculated value on report date</dt><dd>{money(row.comparison)}{row.comparisonMissing>0&&' · Partial'}</dd></div>}
    {row.report&&<div><dt>Reported less calculated</dt><dd>{money(row.difference)}</dd></div>}
   </dl>
   {row.report&&<p>{row.report.source} · {row.reportActive?'Used for the displayed account value':'Retained as a reference'}</p>}
   {!row.report&&<p>Save a dated provider balance under Accounts to compare it with Ledger’s calculation.</p>}
   {row.report&&row.anchoredCash&&!row.reportIsCurrent&&<p>This account uses a statement or manual cash balance. The transaction replay alone cannot provide a comparable balance for that earlier date.</p>}
   {row.comparisonCarried>0&&<p>{row.comparisonCarried} prices used on the report date came from earlier observations.</p>}
   <p>{row.unsettled} transfers to check · {row.unpaired} named transfers without a linked statement entry · {row.missing.length} unpriced positions</p>
   {!!row.positions.length&&<div className="table-wrap"><table><caption>Current positions and prices</caption><thead><tr><th>Position</th><th>Value</th><th>Price evidence</th></tr></thead>
    <tbody>{row.positions.map(item=><tr key={item.key}><td><button className="text-button" type="button" onClick={()=>openAsset(item.key)}>{item.name}</button></td>
     <td>{money(item.value)}</td><td>{item.warning??(item.asOf?`${item.provider} · ${item.asOf}`:(item.price?'Undated price':'No usable price'))}{item.stale&&' · Stale'}</td></tr>)}</tbody>
   </table></div>}
  </>}
 </>;
}
