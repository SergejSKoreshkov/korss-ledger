'use client';
import {useState} from 'react';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import type {state} from '@/lib/vault-workspace';
import {accountName} from '@/lib/catalog';
import {CategoryIcon} from './category-icon';
import {chartPosition} from './chart-interaction';
import {taxDate} from '@/lib/money';
type Data=Awaited<ReturnType<typeof state>>;
export const euro=(n:number)=>n.toLocaleString('en-IE',{style:'currency',currency:'EUR'});
const accountColors=[
  ['blue','#4a73d2'],['plum','#9c5088'],['ocean','#3c738e'],['violet','#8655b4'],['teal','#277d83']
] as const;
const providerColors=new Map([['revolut',0],['cdc',1],['cdc-card',4]]);

export function tint(key:string, colorPicker=false){
  const index=providerColors.get(key.split(':').at(-1)!)??
    [...key].reduce((sum,char)=>sum+char.charCodeAt(0),0)%accountColors.length;
  const [name,hex]=accountColors[index];
  return colorPicker?hex:`var(--data-${name})`;
}
export default function Balance({data,navigate,openEvent,entry,editBalance,detailOnly=false}:{detailOnly?:boolean;data:Data;navigate:(s:string)=>void;openEvent:(id:string)=>void;entry:(s:string,account:string,category?:string)=>void;editBalance:(account:string)=>void}){
  const days=data.events.map(e=>taxDate(e.date));
  const today=taxDate(new Date().toISOString());
  const expenseById=new Map(data.expenses.rows.map(row=>[row.eventId,row]));
  const lastActivity=new Map<string,string>();
  const lastCashFlow=new Map<string,string>();
  data.events.forEach((event,index)=>{
    const day=days[index];
    lastActivity.set(event.account,day);
    if(day.startsWith(String(data.year))&&(event.kind==='INCOME'||expenseById.has(event.id))){
      lastCashFlow.set(event.account,day);
      lastCashFlow.set('',day);
    }
  });
  const currentMonthHasActivity=data.events.some((event,index)=>days[index].startsWith(today.slice(0,7))&&
    (event.kind==='INCOME'||expenseById.has(event.id)));
  const initialDay=currentMonthHasActivity?today:lastCashFlow.get('')??(today.startsWith(String(data.year))?today:days.filter(day=>day.startsWith(String(data.year))).at(-1));
  const [month,setMonth]=useState(Number(initialDay?.slice(5,7)||'12'));
  const [selected,select]=useState('');
  const [selectedDay,selectDay]=useState<number|null>(null);
  const [hoveredDay,hoverDay]=useState<number|null>(null);
  const period=data.year+'-'+String(month).padStart(2,'0');
  const [inspection,setInspection]=useState({period,selected});
  if(inspection.period!==period||inspection.selected!==selected){
    setInspection({period,selected});selectDay(null);hoverDay(null);
  }
  const profile=(a:string)=>data.accounts.find(p=>p.account===a);
  const registryByAccount=new Map(data.vidAccounts.filter(item=>item.account).map(item=>[item.account,item]));
  const statementAccounts=new Set(data.statementAccounts.map(item=>item.account));
  const title=(account:string)=>{
    const registered=registryByAccount.get(account);
    return profile(account)?.displayName||(registered?registered.institution+' •••• '+registered.lastFour:
      statementAccounts.has(account)&&account.includes(':bank-')?'Swedbank •••• '+account.split(':bank-').at(-1)?.split('-')[0]:accountName(account));
  };
  const hue=(a:string)=>profile(a)?.color||tint(a);
  const accounts=[...new Set([...data.accounts.map(p=>p.account),...data.events.map(e=>e.account)])].sort();
  const tracked=new Set(accounts);
  const needsStatement=data.vidAccounts.filter(item=>!item.account||!tracked.has(item.account)||!lastActivity.has(item.account)&&!statementAccounts.has(item.account));
  function selectAccount(account:string){
    if(selected===account){select('');return;}
    select(account);
    const latest=lastCashFlow.get(account);
    const hasCashFlow=data.events.some((event,index)=>event.account===account&&days[index].startsWith(period)&&
      (event.kind==='INCOME'||expenseById.has(event.id)));
    if(latest&&!hasCashFlow)setMonth(Number(latest.slice(5,7)));
  }
  const activeHoldings=data.holdings.filter(h=>!selected||selected===h.account);
  const valueByAccount=new Map(data.accountValues.map(item=>[item.account,item]));
  const valued=data.accountValues.filter(item=>(!selected||item.account===selected)&&item.amountEur!==null);
  const total=valued.reduce((sum,item)=>sum+Number(item.amountEur),0);
  const amount=(account:string)=>Number(valueByAccount.get(account)?.amountEur??0);
  const currentReport=selected?valueByAccount.get(selected)?.report:null;
  const manualBalance=selected?valueByAccount.get(selected):null;
  const reports=valued.filter(item=>item.report).length;
  const unpriced=activeHoldings.filter(item=>item.value===null&&!valueByAccount.get(item.account)?.report).length;
  const weights=accounts.map(a=>Math.max(0,amount(a)));
  const activity=data.events.map((e,i)=>({e,date:days[i]})).filter(({e,date})=>date.startsWith(period)&&(!selected||e.account===selected));
  const flows=Array.from({length:new Date(data.year,month,0).getDate()},()=>({income:0,spend:0}));
  let missing=0;const categories=new Map<string,number>();
  for(const {e,date} of activity){
    const day=flows[Number(date.slice(8))-1],exp=expenseById.get(e.id);
    if(exp){
      if(exp.missingFx){missing++;continue;}
      day.spend+=Number(exp.amount);
      if(selectedDay===null||Number(date.slice(8))-1===selectedDay)categories.set(exp.category,(categories.get(exp.category)||0)+Number(exp.amount));
    }
    if(e.kind==='INCOME'){if(e.valueEur===null)missing++;else day.income+=Number(e.valueEur);}
  }
  const income=flows.reduce((s,d)=>s+d.income,0),spend=flows.reduce((s,d)=>s+d.spend,0);
  let cumulative=0;const values=[0,...flows.map(d=>cumulative+=d.income-d.spend)];
  const low=Math.min(...values),range=Math.max(...values)-low||1;
  const points=values.map((v,i)=>[4+i*392/(values.length-1),54-(v-low)/range*48].join(',')).join(' ');
  const peak=Math.max(1,...flows.flatMap(d=>[d.income,Math.abs(d.spend)]));
  const previewDay=hoveredDay??selectedDay;
  const chartDay=(position:number)=>Math.max(0,Math.round(position*flows.length)-1);
  const dayLabel=(index:number)=>new Date(data.year,month-1,index+1).toLocaleDateString('en',{day:'numeric',month:'short',year:'numeric'});
  const selectedActivity=selectedDay===null?activity:activity.filter(item=>Number(item.date.slice(8))-1===selectedDay);
  function pinDay(index:number){
    hoverDay(null);
    selectDay(index);
  }
  return <div className="daily-sheet">
    <div className="month-switch"><button aria-label="Previous month" disabled={month===1} onClick={()=>setMonth(month-1)}><ChevronLeft size={17}/></button><strong>{new Date(data.year,month-1,15).toLocaleDateString('en',{month:'long',year:'numeric'})}</strong><button aria-label="Next month" disabled={month===12} onClick={()=>setMonth(month+1)}><ChevronRight size={17}/></button></div>
    {!detailOnly&&<section className="quick-log">
      <div className="balance-title"><h2>Add an expense</h2><button onClick={()=>entry('Income',selected)}><Plus size={15}/> Income</button></div>
      <div className="quick-categories">{data.spendingCategories.map(category=><button key={category} onClick={()=>entry('Expense',selected,category)}><CategoryIcon category={category}/>{category}</button>)}</div>
    </section>}
    <section className="sheet-hero"><small>{selected?title(selected):'All accounts'} · {currentReport?'Reported balance':'Latest available value'}</small><h2>{valued.length?euro(total):'—'}</h2>
    {currentReport?<small>{currentReport.source} · recorded {currentReport.recordedOn}</small>:!!reports&&<small>Includes {reports} dated provider {reports===1?'balance':'balances'}.</small>}
    {manualBalance?.usesManualBalance&&<small>Manual cash balance from {manualBalance.manualBalance?.recordedOn}, updated by later activity.</small>}
    {!!unpriced&&<small>{unpriced} unpriced positions</small>}
    <svg viewBox="0 0 400 62" preserveAspectRatio="none" className="flow-line inspect-chart" role="img" aria-label="Cumulative recorded net cash flow this month"
      onPointerMove={event=>{if(event.pointerType==='mouse')hoverDay(chartDay(chartPosition(event)));}}
      onPointerLeave={()=>hoverDay(null)} onPointerDown={event=>pinDay(chartDay(chartPosition(event)))}>
      <polyline points={points} fill="none" stroke="var(--plot-value)" strokeWidth="2" strokeLinejoin="round"/>
      {previewDay!==null&&<line x1={4+(previewDay+1)*392/flows.length} x2={4+(previewDay+1)*392/flows.length} y1="4" y2="56" stroke="var(--muted)" strokeDasharray="3 4"/>}
    </svg>
    <small>Cumulative net cash flow · {period}</small>
    <div className="three-totals">{[['Income',income],['Net flow',income-spend],['Spending',spend]].map(([k,v])=><div key={k}><small>{k}</small><strong>{euro(Number(v))}</strong></div>)}</div>
    {!!missing&&<small>{missing} entries need EUR values.</small>}
    <div className="spectrum" aria-label="Share of positive priced account balances">{accounts.map((a,i)=>weights[i]>0&&<i key={a} style={{flex:weights[i],background:hue(a)}} title={title(a)}/>)}</div></section>
    <div className="balance-title"><h2>Accounts</h2><button onClick={()=>navigate('accounts')}>Manage accounts</button></div>
    <div className="sheet-accounts">{accounts.map(account=>{
      const held=data.holdings.filter(item=>item.account===account);
      const report=valueByAccount.get(account)?.report;
      const hasBalance=valueByAccount.get(account)?.amountEur!=null;
      const registered=registryByAccount.get(account);
      return <button key={account} aria-pressed={account===selected} onClick={()=>selectAccount(account)}>
        <span>{title(account)}</span><strong>{hasBalance?euro(amount(account)):'—'}</strong>
        <i style={{background:hue(account)}}/>
        <small>{registered?'VID registered · ':''}{held.length} positions{held.some(item=>item.value===null)?' · '+held.filter(item=>item.value===null).length+' unpriced':''}</small>
        {report&&<small>{report.source} · {report.recordedOn}</small>}
        {lastActivity.has(account)&&<small>Latest activity · {lastActivity.get(account)}</small>}
      </button>;
    })}</div>
    {!accounts.length&&!needsStatement.length&&<button onClick={()=>navigate('imports')}>Import account history</button>}
    {!!needsStatement.length&&<section className="panel vid-overview">
      <div className="panel-title"><h2>VID accounts awaiting statements</h2><button onClick={()=>navigate('imports')}>Import bank statement</button></div>
      <p>These accounts are in your VID register. Import a matching statement to add their balances and spending.</p>
      <ul>{needsStatement.map(account=><li key={account.id}><strong>{account.institution} · •••• {account.lastFour}</strong><small>{account.type||'VID account'}</small></li>)}</ul>
    </section>}
    {selected&&<div className="chart-controls"><button onClick={()=>editBalance(selected)}>Update cash balance</button><button onClick={()=>select('')}>Clear account filter</button></div>}
    <div className="balance-title"><h2>Daily cash flow</h2><small>Daily income and spending</small></div>
    <div className="pulse" role="group" aria-label="Daily income and spending" onPointerLeave={()=>hoverDay(null)}>
      {flows.map((d,i)=><button type="button" key={i} tabIndex={-1} aria-pressed={selectedDay===i}
        aria-label={dayLabel(i)+' · Income '+euro(d.income)+' · Spending '+euro(d.spend)}
        className={previewDay===i?'chart-day-active':undefined}
        onPointerEnter={event=>{if(event.pointerType==='mouse')hoverDay(i);}} onClick={()=>pinDay(i)}>
        <i style={{height:Math.max(0,d.income,-d.spend)/peak*38,background:'var(--data-teal)'}}/>
        <b style={{height:Math.max(0,d.spend)/peak*38,background:'var(--data-plum)'}}/>
      </button>)}
    </div>
    <div className="chart-controls">
      <label>Inspect spending date<input type="range" min="0" max={flows.length-1} value={previewDay??flows.length-1}
        aria-valuetext={dayLabel(previewDay??flows.length-1)} onChange={event=>pinDay(Number(event.target.value))}/></label>
      {selectedDay!==null&&<button type="button" onClick={()=>{selectDay(null);hoverDay(null);}}>Show full month</button>}
    </div>
    {previewDay!==null&&flows[previewDay]&&<p className="chart-readout">
      <strong>{dayLabel(previewDay)}</strong> · Income {euro(flows[previewDay].income)} · Spending {euro(flows[previewDay].spend)} · Net {euro(flows[previewDay].income-flows[previewDay].spend)}
    </p>}
    <div className="daily-actions">{['Expense','Income','Transfer'].map(k=><button key={k} onClick={()=>entry(k,selected)}><Plus size={14}/>{k}</button>)}</div>
    <div className="sheet-bottom"><section><h2>{selectedDay===null?'Recent transactions':'Transactions on '+dayLabel(selectedDay)}</h2>{selectedActivity.slice(-5).reverse().map(({e,date})=><button className="operation-line" key={e.id} onClick={()=>openEvent(e.id)}><span>{e.description}<small>{date} · {title(e.account)}</small></span><strong>{e.valueEur===null?e.symbol:euro(Number(e.valueEur))}</strong></button>)}{!selectedActivity.length&&<p>No operations in this period.</p>}</section>
    <section><h2>{selectedDay===null?'Spending by category':'Spending by category on '+dayLabel(selectedDay)}</h2>{[...categories].sort((a,b)=>b[1]-a[1]).map(([k,v])=><div className="category-line" key={k}><span className="category-label"><CategoryIcon category={k}/>{k}</span><strong>{euro(v)}</strong></div>)}{!categories.size&&<p>No recorded spending in this period.</p>}</section></div>
  </div>;
}
