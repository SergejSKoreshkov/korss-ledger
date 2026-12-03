'use client';

import {useState} from 'react';
import {accountName} from '@/lib/catalog';
import type {state} from '@/lib/vault-workspace';

type Group = ReturnType<typeof state>['groups'][number];
type Props = {
  groups: Group[];
  year: number;
  busy: boolean;
  openEvent: (id: string) => void;
  save: (path: string, input: Record<string,unknown>) => Promise<boolean>;
};

export function ReviewQueue({groups,year,busy,openEvent,save}: Props) {
  const count = groups.reduce((sum,group)=>sum+group.items.length,0);
  return <section className="panel">
    <div className="panel-title"><h2>Review for {year}</h2><span>{groups.length} groups · {count} records</span></div>
    {!count && <p>No transaction reviews for this year.</p>}
    {!!count && <p>Apply a shared tax decision to matching records when the same evidence covers all of them. Other records can be opened individually.</p>}
    {groups.map(group=><ReviewGroup key={group.key} group={group} year={year} busy={busy} openEvent={openEvent} save={save}/>)}
  </section>;
}

function ReviewGroup({group,year,busy,openEvent,save}: Omit<Props,'groups'> & {group:Group}) {
  const [limit,setLimit] = useState(10);
  return <details className="review-group">
    <summary><strong>{group.reason}</strong> · {group.items.length} records <small>{accountName(group.account)} · {group.source.replace(/[_.]/g,' ')}</small></summary>
    {group.bulk && group.items.length>1 && <form className="form-grid" onSubmit={async event=>{
      event.preventDefault();
      const form = event.currentTarget;
      const fields = Object.fromEntries(new FormData(form));
      await save('review/group?year='+year,{...fields,key:group.key,count:group.items.length});
    }}>
      <label>Treatment for this group<select name="treatment" defaultValue="" required>
        <option value="" disabled>Choose treatment</option>
        <option value="income">Taxable income at receipt</option>
        <option value="exempt">Exempt with supporting evidence</option>
        {group.kind==='CASHBACK'&&<option value="rebate">Purchase rebate</option>}
      </select></label>
      <label>Evidence for all {group.items.length} records<input name="note" minLength={5} maxLength={2000} required/></label>
      <div><button className="primary" disabled={busy}>Apply to {group.items.length} records</button></div>
    </form>}
    <div className="compact-list">
      {group.items.slice(0,limit).map(item=><button type="button" key={item.eventId} onClick={()=>openEvent(item.eventId)}>
        <span><strong>{item.symbol} · {item.description}</strong><small>{item.date.slice(0,10)}</small></span>
      </button>)}
    </div>
    {group.items.length>limit&&<button type="button" onClick={()=>setLimit(limit+25)}>Show more records</button>}
  </details>;
}
