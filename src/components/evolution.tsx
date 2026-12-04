'use client';
import {useEffect,useState} from 'react';
import {euro} from './balance';
import {accountName} from '@/lib/catalog';
import {chartPosition} from './chart-interaction';

import type {ClientVault} from '@/lib/vault-client';
import {portfolioHistory} from '@/lib/vault-operations';
import type {state} from '@/lib/vault-workspace';

export function Evolution({vault,data,account,edit,range,setRange}:{vault:ClientVault;data:ReturnType<typeof state>;account:string;edit:(key:string)=>void;range:number|'all';setRange:(value:number|'all')=>void}){
  const [result,setResult]=useState<ReturnType<typeof portfolioHistory>>();
  const [error,setError]=useState('');
  const [selected,select]=useState('');
  const [hovered,hover]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      try{
        const result=await vault.read(workspace=>portfolioHistory(workspace,account,range));
        if(!controller.signal.aborted){setResult(result);setError('');}
      }catch{if(!controller.signal.aborted)setError('Price history could not be loaded.');}
    }
    setError('');void load();
    const timer=setInterval(load,5*60*1000);
    return ()=>{clearInterval(timer);controller.abort();};
  },[range,account,data,vault]);
  useEffect(()=>{setResult(undefined);select('');hover('');},[account,range]);
  const history=result?.history||[];
  const active=history.find(p=>p.day===(hovered||selected))||history.at(-1);
  const dayAt=(position:number)=>history[Math.round(position*(history.length-1))]?.day??'';
  const displayName=(account:string)=>data.accounts.find(item=>item.account===account)?.displayName||accountName(account);
  const values=history.flatMap(p=>p.value===null?[Number(p.contributions)]:[Number(p.value),Number(p.contributions)]);
  const min=Math.min(0,...values),max=Math.max(1,...values);
  const x=(i:number)=>600*i/Math.max(1,history.length-1);
  const y=(v:string)=>159-145*(Number(v)-min)/(max-min);
  let portfolio='',deposits='';
  history.forEach((p,i)=>{
    if(p.value!==null)portfolio+=(history[i-1]?.value!=null?' L':' M')+x(i)+' '+y(p.value);
    deposits+=i?' H'+x(i)+' V'+y(p.contributions):'M0 '+y(p.contributions);
  });
  return <section className="panel evolution-panel">
    <div className="balance-title"><h2>Portfolio evolution</h2><select aria-label="Evolution period" value={range} onChange={e=>setRange(e.target.value==='all'?'all':Number(e.target.value))}><option value={30}>30 days</option><option value={90}>90 days</option><option value={365}>1 year</option><option value="all">All time</option></select></div>
    <p>{account?'Selected account':'Revolut brokerage, Crypto.com and Ledger Wallet accounts'} · EUR</p>
    {error&&<p role="alert">{error}</p>}
    {!result&&!error&&<p>Loading price history…</p>}
    {result&&<><div className="evolution-key"><span>● Value at available dated prices</span><span>● Recorded net contributions</span></div>
    <svg viewBox="0 0 600 170" preserveAspectRatio="none" className="inspect-chart" role="img"
      onPointerMove={event=>{if(event.pointerType==='mouse')hover(dayAt(chartPosition(event)));}}
      onPointerLeave={()=>hover('')}
      onPointerDown={event=>{select(dayAt(chartPosition(event)));hover('');}} aria-label="Portfolio market value and cumulative recorded deposits less withdrawals">
      {[14,50,86,122,159].map(h=><line key={h} x1="0" x2="600" y1={h} y2={h} stroke="var(--border)"/>)}
      <path d={deposits} fill="none" stroke="#9e79c2" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
      <path d={portfolio} fill="none" stroke="#198879" strokeWidth="2.5" vectorEffect="non-scaling-stroke"/>
      {active&&<line x1={x(history.indexOf(active))} x2={x(history.indexOf(active))} y1="14" y2="159" stroke="#a3a9b5" strokeDasharray="3 4"/>}
    </svg>
    {!!history.length&&<input type="range" aria-label="Inspect chart date" min="0" max={history.length-1} value={active?history.indexOf(active):0} aria-valuetext={active?.day} onChange={e=>{hover('');select(history[Number(e.target.value)].day);}}/>}
    {!!history.length&&<p><small>{history[0].day} to {history.at(-1)?.day}</small></p>}
    {active&&<p>{active.day} · Estimated value {active.value===null?'unavailable':euro(Number(active.value))} · Net contributions {euro(Number(active.contributions))}{active.missing?(' · '+active.missing+' unavailable positions'):''}{active.carried?' · '+active.carried+' carried prices':''}</p>}
    {!!active?.accounts.length&&<div className="table-wrap">
      <table className="chart-breakdown"><caption>Account breakdown for {active.day}</caption>
        <thead><tr><th>Account</th><th>Value</th><th>Net contributions</th><th>Valuation</th></tr></thead>
        <tbody>{active.accounts.map(item=><tr key={item.account}><td>{displayName(item.account)}</td>
          <td>{item.value===null?'Unavailable':euro(Number(item.value))}</td><td>{euro(Number(item.contributions))}</td>
          <td>{item.reported?'Provider reported':[item.missing?item.missing+' unavailable':null,item.carried?item.carried+' carried':null].filter(Boolean).join(' · ')||(item.value===null?'No priced positions':'Dated prices')}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    <small>Dated trade prices can be used as estimates. Values are partial when positions lack usable prices or have negative balances. Contributions count recorded cash deposits less withdrawals for the accounts shown.{history.at(-1)?.unknownFlows?' Some transfers or amounts lack a usable value.':''}</small>
    {!portfolio&&<p>Add dated asset prices to chart market value.</p>}
    <h3>Asset price growth</h3><div className="table-wrap"><table><thead><tr><th>Instrument</th><th>EUR price change</th><th>Observed dates</th></tr></thead><tbody>
      {result.growth.map(row=><tr key={row.key}><td><button onClick={()=>edit(row.key)}>{row.key}</button></td><td>{row.change?row.change.percent+'%':'—'}</td><td>{row.change?row.change.start+' to '+row.change.end:'Needs two dated prices'}</td></tr>)}
    </tbody></table></div>
    <small>Price change excludes dividends, trading activity and corporate action adjustments.</small>
    </>}
  </section>;
}
