'use client';

import {useState,type ReactNode} from 'react';
import {accountName} from '@/lib/catalog';
import {taxReviewSteps} from '@/lib/tax-review-ai';
import {allowedGroupTreatments,reviewGroupVersion,type GroupTreatment} from '@/lib/review-groups';
import type {state} from '@/lib/vault-workspace';

type Data=ReturnType<typeof state>;
type Group = Data['groups'][number];
const treatmentLabels:Record<GroupTreatment,string>={
 income:'Taxable income at receipt',exempt:'Exempt with supporting evidence',rebate:'Purchase rebate',reviewed:'Reviewed classification'
};
type Props = {
  data: Data;
  busy: boolean;
  openEvent: (id: string) => void;
  save: (path: string, input: Record<string,unknown>) => Promise<boolean>;
  start: () => void;
  progress:{done:number;total:number}|null;
};

export function ReviewQueue({data,busy,openEvent,save,start,progress}: Props) {
  const {year,taxAiReviewed,taxAiEvidence,taxAiPending,taxAiVersion}=data;
  const [excluded,setExcluded]=useState<string[]>([]);
  const selected=taxAiReviewed.filter(item=>!excluded.includes(item.id)).map(item=>item.id);
  const staged=new Set([...taxAiReviewed,...taxAiEvidence].map(item=>item.group.key));
  const groups=data.groups.filter(group=>!staged.has(group.key));
  const count = groups.reduce((sum,group)=>sum+group.items.length,0);
  const stagedCount=taxAiReviewed.reduce((sum,item)=>sum+item.group.items.length,0);
  const eventsById=new Map(data.events.map(event=>[event.id,event]));
  const decision=(path:string,id?:string)=>save(path+'?year='+year,{version:taxAiVersion,...(id?{id}:{})});
  return <>
  {!!staged.size&&<section className="panel" aria-labelledby="ai-tax-reviewed">
    <div className="panel-title"><div><h2 id="ai-tax-reviewed">AI-reviewed tax records</h2>
      <p>{stagedCount} {stagedCount===1?'record':'records'} awaiting approval · {taxAiEvidence.length} {taxAiEvidence.length===1?'group needs':'groups need'} evidence or a decision</p></div>
      {!!stagedCount&&<div className="toolbar">
        <button disabled={busy} onClick={()=>setExcluded(selected.length===taxAiReviewed.length?taxAiReviewed.map(item=>item.id):[])}>{selected.length===taxAiReviewed.length?'Deselect all':'Select all'}</button>
        <button className="primary" type="button" disabled={busy||!selected.length} onClick={()=>void save('review/ai-approve?year='+year,{version:taxAiVersion,ids:selected})}>Approve selected ({selected.length})</button>
      </div>}
    </div>
    {taxAiReviewed.map(({group,id,note,treatment})=><ReviewGroup key={id} group={group} year={year} busy={busy} openEvent={openEvent} save={save}
      draftLabel={treatment==='income'?'Taxable income at receipt':'Purchase rebate'}
      draft={<div><label><input type="checkbox" checked={selected.includes(id)} disabled={busy} onChange={()=>setExcluded(old=>old.includes(id)?old.filter(key=>key!==id):[...old,id])}/> Include this group</label><p>{note}</p>
        <div className="toolbar">
          <button type="button" disabled={busy} onClick={()=>void decision('review/ai-approve',id)}>Approve group</button>
          <button type="button" disabled={busy} onClick={()=>void decision('review/ai-dismiss',id)}>Review manually</button>
        </div></div>}/>)}
    {taxAiEvidence.map(({group,id,note,focus,relatedIds})=><ReviewGroup key={id} group={group} year={year} busy={busy} openEvent={openEvent} save={save}
      evidence={<div>
        <p><strong>Evidence needs review</strong> · {note}</p>
        <p>{taxReviewSteps[focus]}</p>
        {group.kind==='DIVIDEND'&&<details><summary>Imported dividend evidence</summary>
          <ul>{group.items.map(({eventId})=>{
            const event=eventsById.get(eventId);
            return event&&<li key={eventId}><button className="text-button" type="button" onClick={()=>openEvent(eventId)}>
              {event.symbol} · {event.date.slice(0,10)} · {event.country||'Issuer country unavailable'} ·
              {event.withholding===undefined?' Withholding unavailable':` Withheld ${event.withholding} ${event.currency}`}
            </button></li>;
          })}</ul>
        </details>}
        {!!relatedIds?.length&&<details><summary>Possible matching statement entries</summary>
          <ul>{relatedIds.map(eventId=>{
            const event=eventsById.get(eventId);
            return event&&<li key={eventId}><button className="text-button" type="button" onClick={()=>openEvent(eventId)}>
              {event.date.slice(0,10)} · {event.description} · {event.gross} {event.currency}
            </button></li>;
          })}</ul>
        </details>}
        <button type="button" disabled={busy} onClick={()=>void decision('review/ai-dismiss',id)}>Move to manual review</button>
      </div>}/>)}
  </section>}
  <section className="panel" aria-labelledby="tax-review-queue">
    <div className="panel-title"><div><h2 id="tax-review-queue">Review for {year}</h2><span>{groups.length} groups · {count} records</span></div>
      {data.categoryAiEnabled&&!!taxAiPending.length&&<button type="button" disabled={busy} onClick={start}>Analyze tax reviews with AI</button>}
    </div>
    {progress&&<p role="status">Analyzing tax review groups · {progress.done} of {progress.total}</p>}
    {!data.categoryAiEnabled&&!!taxAiPending.length&&<p>Enable cloud AI in Settings to analyze eligible groups.</p>}
    {data.categoryAiEnabled&&!!taxAiPending.length&&<p>AI receives evidence types from provider records. It suggests tax decisions where the records support them and identifies what to verify in the other groups.</p>}
    {!!count&&!taxAiPending.length&&<p>Records requiring evidence or a manual tax decision remain here.</p>}
    {!count && <p>{staged.size?'All remaining reviews for this year are in AI-reviewed tax records.':'No transaction reviews for this year.'}</p>}
    {!!count && <p>Apply a shared tax decision to matching records when the same evidence covers all of them. Other records can be opened individually.</p>}
    {groups.map(group=><ReviewGroup key={group.key} group={group} year={year} busy={busy} openEvent={openEvent} save={save}/>)}
  </section></>;
}

function ReviewGroup({group,year,busy,openEvent,save,draft,draftLabel,evidence}: Pick<Props,'busy'|'openEvent'|'save'> & {group:Group;year:number;draft?:ReactNode;draftLabel?:string;evidence?:ReactNode}) {
  const [limit,setLimit] = useState(10);
  const treatments=allowedGroupTreatments(group);
  return <details className="review-group">
    <summary><strong>{draftLabel??group.reason}</strong> · {group.items.length} {group.items.length===1?'record':'records'} <small>{accountName(group.account)} · {group.source.replace(/[_.]/g,' ')}</small></summary>
    {draft}
    {evidence}
    {!draft && treatments.length>0 && group.items.length>1 && <form className="form-grid" onSubmit={async event=>{
      event.preventDefault();
      const form = event.currentTarget;
      const fields = Object.fromEntries(new FormData(form));
      await save('review/group?year='+year,{...fields,key:group.key,count:group.items.length,version:reviewGroupVersion(group)});
    }}>
      <label>Treatment for this group<select name="treatment" defaultValue="" required>
        <option value="" disabled>Choose treatment</option>
        {treatments.map(treatment=><option key={treatment} value={treatment}>{treatmentLabels[treatment]}</option>)}
      </select></label>
      <label>Evidence for all {group.items.length} records<input name="note" minLength={5} maxLength={2000} required/></label>
      <div><button className="primary" disabled={busy}>Apply to all {group.items.length} records</button></div>
    </form>}
    {!draft&&treatments.length===0&&group.items.length>1&&<p>Open each record to verify its own date, cost, or supporting evidence.</p>}
    <div className="compact-list">
      {group.items.slice(0,limit).map(item=><button type="button" key={item.eventId} onClick={()=>openEvent(item.eventId)}>
        <span><strong>{item.symbol} · {item.description}</strong><small>{item.date.slice(0,10)}</small></span>
      </button>)}
    </div>
    {group.items.length>limit&&<button type="button" onClick={()=>setLimit(limit+25)}>Show more records</button>}
  </details>;
}
