'use client';
import {useEffect,useState} from 'react';
import {euro} from './balance';

type Point={day:string;value:string|null;contributions:string;missing:number;unknownFlows:number};
type Response={
  history:Point[];
  growth:{key:string;change:{start:string;end:string;percent:string}|null}[];
  errors:{key:string;error:string}[];
  latestCheck:string|null;
};
export function Evolution({account,edit}:{account:string;edit:(key:string)=>void}){
  const [days,setDays]=useState(90);
  const [result,setResult]=useState<Response>();
  const [error,setError]=useState('');
  const [selected,select]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      try{
        const params=new URLSearchParams({days:String(days),account});
        const r=await fetch('/api/portfolio/history?'+params,{signal:controller.signal});
        if(!r.ok)throw Error('Price history could not be loaded.');
        const data=await r.json();if(!controller.signal.aborted){setResult(data);setError('');}
      }catch{if(!controller.signal.aborted)setError('Price history could not be loaded.');}
    }
    setResult(undefined);select('');setError('');void load();
    const timer=setInterval(load,5*60*1000);
    return ()=>{clearInterval(timer);controller.abort();};
  },[days,account]);
  const history=result?.history||[];
  const active=history.find(p=>p.day===selected)||history.at(-1);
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
    <div className="balance-title"><h2>Portfolio evolution</h2><select aria-label="Evolution period" value={days} onChange={e=>setDays(Number(e.target.value))}><option value={30}>30 days</option><option value={90}>90 days</option><option value={365}>1 year</option></select></div>
    <p>{account?'Selected account':'Revolut brokerage and Crypto.com wallet accounts'} · EUR</p>
    {error&&<p role="alert">{error}</p>}
    {!result&&!error&&<p>Loading price history…</p>}
    {result&&<><div className="evolution-key"><span>● Priced market value</span><span>● Recorded net contributions</span></div>
    <svg viewBox="0 0 600 170" role="img" aria-label="Portfolio market value and cumulative recorded deposits less withdrawals">
      {[14,50,86,122,159].map(h=><line key={h} x1="0" x2="600" y1={h} y2={h} stroke="var(--border)"/>)}
      <path d={deposits} fill="none" stroke="#9e79c2" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
      <path d={portfolio} fill="none" stroke="#198879" strokeWidth="2.5" vectorEffect="non-scaling-stroke"/>
      {active&&<line x1={x(history.indexOf(active))} x2={x(history.indexOf(active))} y1="14" y2="159" stroke="#a3a9b5" strokeDasharray="3 4"/>}
    </svg>
    {!!history.length&&<input type="range" aria-label="Inspect chart date" min="0" max={history.length-1} value={active?history.indexOf(active):0} onChange={e=>select(history[Number(e.target.value)].day)}/>}
    {active&&<p>{active.day} · Market value {active.value===null?'unavailable':euro(Number(active.value))} · Net contributions {euro(Number(active.contributions))}{active.missing?(' · '+active.missing+' unavailable positions'):''}</p>}
    <small>Values are partial when positions lack usable prices or have negative balances. Contributions count recorded cash deposits less withdrawals.{history.at(-1)?.unknownFlows?' Some transfers or amounts lack a usable value.':''}</small>
    {!portfolio&&<p>Map an instrument to a provider to begin collecting prices.</p>}
    <h3>Asset price growth</h3><div className="table-wrap"><table><thead><tr><th>Instrument</th><th>EUR price change</th><th>Observed dates</th></tr></thead><tbody>
      {result.growth.map(row=><tr key={row.key}><td><button onClick={()=>edit(row.key)}>{row.key}</button></td><td>{row.change?row.change.percent+'%':'—'}</td><td>{row.change?row.change.start+' to '+row.change.end:'Needs two dated prices'}</td></tr>)}
    </tbody></table></div>
    <small>Price change excludes dividends, trading activity and corporate action adjustments. {result.latestCheck?'Last provider check '+new Date(result.latestCheck).toLocaleString('en-IE',{timeZone:'Europe/Riga'}):'Waiting for the first provider check.'}</small>
    {!!result.errors.length&&<details><summary>Provider errors ({result.errors.length})</summary>{result.errors.map(e=><p key={e.key}>{e.key} · {e.error}</p>)}</details>}</>}
  </section>;
}
