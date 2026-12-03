'use client';
import {useState} from 'react';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import type {state} from '@/lib/vault-workspace';
import {accountName} from '@/lib/catalog';
import {defaultCategories} from '@/lib/engine';
import {taxDate} from '@/lib/money';
type Data=Awaited<ReturnType<typeof state>>;
export const euro=(n:number)=>n.toLocaleString('en-IE',{style:'currency',currency:'EUR'});
const hues=['#309bd9','#cb3988','#b38b19','#8262bf','#52a77c'];
export function tint(key:string){
  const known:Record<string,string>={revolut:hues[0],cdc:hues[1],'cdc-card':hues[4]};
  return known[key.split(':').at(-1)!]||hues[[...key].reduce((n,c)=>n+c.charCodeAt(0),0)%hues.length];
}
export default function Balance({data,navigate,openEvent,entry}:{data:Data;navigate:(s:string)=>void;openEvent:(id:string)=>void;entry:(s:string,account:string,category?:string)=>void}){
  const days=data.events.map(e=>taxDate(e.date));
  const latest=days.filter(d=>d.startsWith(String(data.year))).at(-1);
  const today=taxDate(new Date().toISOString());
  const [month,setMonth]=useState(Number((today.startsWith(String(data.year))?today:latest)?.slice(5,7)||'12'));
  const [selected,select]=useState('');
  const period=data.year+'-'+String(month).padStart(2,'0');
  const profile=(a:string)=>data.accounts.find(p=>p.account===a);
  const title=(a:string)=>profile(a)?.displayName||accountName(a);
  const hue=(a:string)=>profile(a)?.color||tint(a);
  const accounts=[...new Set([...data.accounts.map(p=>p.account),...data.events.map(e=>e.account)])].sort();
  const activeHoldings=data.holdings.filter(h=>!selected||selected===h.account);
  const priced=activeHoldings.filter(h=>h.value!==null),total=priced.reduce((s,h)=>s+Number(h.value),0);
  const amount=(a:string)=>data.holdings.filter(h=>h.account===a).reduce((s,h)=>s+Number(h.value||0),0);
  const weights=accounts.map(a=>Math.max(0,amount(a)));
  const activity=data.events.map((e,i)=>({e,date:days[i]})).filter(({e,date})=>date.startsWith(period)&&(!selected||e.account===selected));
  const expenseById=new Map(data.expenses.rows.map(r=>[r.eventId,r]));
  const flows=Array.from({length:new Date(data.year,month,0).getDate()},()=>({income:0,spend:0}));
  let missing=0;const categories=new Map<string,number>();
  for(const {e,date} of activity){
    const day=flows[Number(date.slice(8))-1],exp=expenseById.get(e.id);
    if(exp){if(exp.missingFx){missing++;continue;}day.spend+=Number(exp.amount);categories.set(exp.category,(categories.get(exp.category)||0)+Number(exp.amount));}
    if(e.kind==='INCOME'){if(e.valueEur===null)missing++;else day.income+=Number(e.valueEur);}
  }
  const income=flows.reduce((s,d)=>s+d.income,0),spend=flows.reduce((s,d)=>s+d.spend,0);
  let cumulative=0;const values=[0,...flows.map(d=>cumulative+=d.income-d.spend)];
  const low=Math.min(...values),range=Math.max(...values)-low||1;
  const points=values.map((v,i)=>[4+i*392/(values.length-1),54-(v-low)/range*48].join(',')).join(' ');
  const peak=Math.max(1,...flows.flatMap(d=>[d.income,Math.abs(d.spend)]));
  return <div className="daily-sheet">
    <div className="month-switch"><button aria-label="Previous month" disabled={month===1} onClick={()=>setMonth(month-1)}><ChevronLeft size={17}/></button><strong>{new Date(data.year,month-1,15).toLocaleDateString('en',{month:'long',year:'numeric'})}</strong><button aria-label="Next month" disabled={month===12} onClick={()=>setMonth(month+1)}><ChevronRight size={17}/></button></div>
    <div className="sheet-tabs">{[['Balance','overview'],['Operations','transactions'],['Portfolio','assets'],['Taxes','taxes']].map(([label,id])=><button key={id} aria-current={id==='overview'?'page':undefined} onClick={()=>navigate(id)}>{label}</button>)}</div>
    <section className="quick-log">
      <div className="balance-title"><h2>Add an expense</h2><button onClick={()=>entry('Income',selected)}><Plus size={15}/> Income</button></div>
      <div className="quick-categories">{defaultCategories.map((category,i)=><button key={category} onClick={()=>entry('Expense',selected,category)}><i style={{background:hues[i%hues.length]}}/>{category}</button>)}</div>
    </section>
    <section className="sheet-hero"><small>{selected?title(selected):'All accounts'} · Current priced balance</small><h2>{priced.length?euro(total):'—'}</h2><small>{activeHoldings.length-priced.length} unpriced positions</small>
    <svg viewBox="0 0 400 62" className="flow-line" role="img" aria-label="Cumulative recorded net cash flow this month"><polyline points={points} fill="none" stroke="#8a6cbc" strokeWidth="2" strokeLinejoin="round"/></svg>
    <small>Cumulative net cash flow · {period}</small>
    <div className="three-totals">{[['Income',income],['Net flow',income-spend],['Spending',spend]].map(([k,v])=><div key={k}><small>{k}</small><strong>{euro(Number(v))}</strong></div>)}</div>
    {!!missing&&<small>{missing} entries need EUR values.</small>}
    <div className="spectrum" aria-label="Share of positive priced account balances">{accounts.map((a,i)=>weights[i]>0&&<i key={a} style={{flex:weights[i],background:hue(a)}} title={title(a)}/>)}</div></section>
    <div className="balance-title"><h2>Accounts</h2><button onClick={()=>navigate('accounts')}>Manage accounts</button></div>
    <div className="sheet-accounts">{accounts.map(a=>{const held=data.holdings.filter(h=>h.account===a);
      return <button key={a} aria-pressed={a===selected} onClick={()=>select(a===selected?'':a)}><span>{title(a)}</span><strong>{held.some(h=>h.value!==null)||!held.length?euro(amount(a)):'—'}</strong><i style={{background:hue(a)}}/><small>{held.length} positions · {held.filter(h=>h.value===null).length} unpriced</small></button>})}</div>
    {!accounts.length&&<button onClick={()=>navigate('imports')}>Import account history</button>}
    {selected&&<button onClick={()=>select('')}>Clear account filter</button>}
    <div className="balance-title"><h2>Operations</h2><small>Daily income and spending</small></div>
    <div className="pulse" role="img" aria-label="Daily income above the baseline and net spending below it">{flows.map((d,i)=><div key={i} title={(i+1)+' · income '+euro(d.income)+' · spending '+euro(d.spend)}><i style={{height:Math.max(0,d.income,-d.spend)/peak*38,background:'#38a0d4'}}/><b style={{height:Math.max(0,d.spend)/peak*38,background:'#c45c94'}}/></div>)}</div>
    <div className="daily-actions">{['Expense','Income','Transfer'].map(k=><button key={k} onClick={()=>entry(k,selected)}><Plus size={14}/>{k}</button>)}</div>
    <div className="sheet-bottom"><section><h2>Recent operations</h2>{activity.slice(-5).reverse().map(({e,date})=><button className="operation-line" key={e.id} onClick={()=>openEvent(e.id)}><span>{e.description}<small>{date} · {title(e.account)}</small></span><strong>{e.valueEur===null?e.symbol:euro(Number(e.valueEur))}</strong></button>)}{!activity.length&&<p>No operations in this month.</p>}</section>
    <section><h2>Spending by category</h2>{[...categories].sort((a,b)=>b[1]-a[1]).map(([k,v])=><div className="category-line" key={k}><span>{k}</span><strong>{euro(v)}</strong></div>)}{!categories.size&&<p>No recorded spending in this month.</p>}</section></div>
  </div>;
}
