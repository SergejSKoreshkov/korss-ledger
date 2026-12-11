'use client';
import {useEffect,useId,useMemo,useState} from 'react';
import {ChevronLeft,ChevronRight} from 'lucide-react';
import {euro} from './balance';
import {accountName} from '@/lib/catalog';
import {chartPosition} from './chart-interaction';
import {AssetLabel} from './asset-label';
import type {AssetLookup} from '@/lib/market-identity';
import type {ClientVault} from '@/lib/vault-client';
import {portfolioHistory} from '@/lib/vault-operations';
import {moneyWeightedReturn,timeWeightedReturn} from '@/lib/returns';
import type {state} from '@/lib/vault-workspace';

const actionKinds=['Buy','Sell','Transfer','Dividend','Swap'] as const;
type History=ReturnType<typeof portfolioHistory>['history'];
const emptyHistory:History=[];
const dayMs=86_400_000;
const dayLabel=new Intl.DateTimeFormat('en-IE',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
const compactDate=new Intl.DateTimeFormat('en-IE',{day:'numeric',month:'short',timeZone:'UTC'});
const compactEuro=new Intl.NumberFormat('en-IE',{style:'currency',currency:'EUR',notation:'compact',maximumFractionDigits:2});
const readableDay=(day:string)=>dayLabel.format(new Date(day));
const axisHelp='Market value uses available dated prices. Recorded net contributions are deposits less withdrawals.';

function axis(values:number[]){
 const minimum=Math.min(0,...values),maximum=Math.max(1,...values);
 const rough=(maximum-minimum)/4;
 const magnitude=10**Math.floor(Math.log10(rough));
 const step=([1,2,2.5,5,10].find(value=>value*magnitude>=rough)??10)*magnitude;
 const bottom=Math.floor(minimum/step)*step,top=Math.ceil(maximum/step)*step;
 const ticks=Array.from({length:Math.round((top-bottom)/step)+1},(_,i)=>Number((top-step*i).toPrecision(12)));
 return {bottom,top,ticks};
}

export function Evolution({vault,data,account,setAccount,edit,openEvent,range,setRange,lookup}:{vault:ClientVault;data:ReturnType<typeof state>;account:string;setAccount:(value:string)=>void;edit:(key:string)=>void;openEvent:(id:string)=>void;range:number|'all';setRange:(value:number|'all')=>void;lookup:AssetLookup}){
 const [load,setLoad]=useState<{key:string;result?:ReturnType<typeof portfolioHistory>;failed?:boolean}>();
 const [selected,select]=useState('');
 const [hovered,hover]=useState('');
 const [showContributions,setContributions]=useState(true);
 const [showActivity,setActivity]=useState(true);
 const [actionFilter,setActionFilter]=useState('');
 const chartId=useId();
 const key=account+'|'+range;
 const result=load?.key===key?load.result:undefined;
 const failed=load?.key===key&&load.failed;
 useEffect(()=>{
  let active=true;
  const refresh=async()=>{
   try {
    const result=await vault.read(workspace=>portfolioHistory(workspace,account,range));
    if(active)setLoad({key,result});
   }catch{if(active)setLoad({key,failed:true});}
  };
  void refresh();
  return ()=>{active=false;};
 },[range,account,data,vault,key]);
 const history=result?.history??emptyHistory;
 const returns=useMemo(()=>({twr:timeWeightedReturn(history),mwr:moneyWeightedReturn(history)}),[history]);
 const latest=history.at(-1);
 const pinned=history.find(point=>point.day===selected)??latest;
 const active=history.find(point=>point.day===hovered)??pinned;
 const activeIndex=active?history.indexOf(active):0;
 const pinnedIndex=pinned?history.indexOf(pinned):0;
 const firstMs=Date.parse(history[0]?.day??'');
 const duration=Math.max(dayMs,Date.parse(latest?.day??'')-firstMs);
 const x=(day:string)=>(Date.parse(day)-firstMs)/duration;
 function indexAt(position:number){
  const target=firstMs+position*duration;
  let low=0,high=history.length-1;
  while(low<high){
   const mid=Math.floor((high+low)/2);
   if(Date.parse(history[mid].day)<target)low=mid+1;else high=mid;
  }
  return low>0&&target-Date.parse(history[low-1].day)<Date.parse(history[low].day)-target?low-1:low;
 }
 function choose(index:number){if(history[index]){hover('');select(history[index].day);}}
 function changeScope(next:()=>void){hover('');select('');next();}
 const displayName=(id:string)=>data.accounts.find(item=>item.account===id)?.displayName||accountName(id);
 const {bottom,top,ticks}=axis(history.flatMap(point=>[...(point.value===null?[]:[Number(point.value)]),...(showContributions?[Number(point.contributions)]:[])]));
 const y=(value:number)=>10+200*(top-value)/(top-bottom);
 const paths:string[]=[];
 let funding='';
 history.forEach((point,index)=>{
  const left=x(point.day)*720;
  if(point.value!==null){
   const coords=left+' '+y(Number(point.value));
   if(history[index-1]?.value!=null)paths[paths.length-1]+=' L'+coords;
   else paths.push('M'+coords);
  }
  funding+=index?' H'+left+' V'+y(Number(point.contributions)):'M'+left+' '+y(Number(point.contributions));
 });
 const {buckets,totals}=useMemo(()=>{
  const counts=new Map<string,number>(),bucketCount=Math.min(48,history.length);
  const buckets=Array.from({length:bucketCount},()=>({count:0,index:-1}));
  history.forEach((point,index)=>{
   const bucket=buckets[Math.min(bucketCount-1,Math.floor((Date.parse(point.day)-firstMs)/duration*bucketCount))];
   point.actions.forEach(action=>{
    counts.set(action.label,(counts.get(action.label)??0)+1);
    if(!actionFilter||action.label===actionFilter){bucket.count++;bucket.index=index;}
   });
  });
  return {buckets,totals:counts};
 },[history,firstMs,duration,actionFilter]);
 const maxCount=Math.max(1,...buckets.map(bucket=>bucket.count));
 const dayActions=active?.actions.filter(action=>!actionFilter||action.label===actionFilter)??[];
 const dateTicks=history.length>1?[0,.25,.5,.75,1].map(fraction=>new Date(firstMs+duration*fraction)):history.length?[new Date(firstMs)]:[];
 const balance=active?.value===null||!active?'Unavailable':euro(Number(active.value));
 return <section className="panel portfolio-chart">
  <div className="portfolio-chart-header">
   <h2>Portfolio value over time</h2>
   <div className="section-controls">
    <label>Account<select value={account} onChange={event=>changeScope(()=>setAccount(event.target.value))}>
     <option value="">All investment accounts</option>{data.accounts.map(item=><option key={item.account} value={item.account}>{displayName(item.account)}</option>)}
    </select></label>
    <div className="chart-periods" role="group" aria-label="Portfolio period">
     {([[30,'1M'],[90,'3M'],[365,'1Y'],['all','All']] as const).map(([value,label])=><button type="button" key={value} aria-pressed={range===value} onClick={()=>changeScope(()=>setRange(value))}>{label}</button>)}
    </div>
   </div>
  </div>
  {failed&&<p role="alert">Price history could not be loaded.</p>}
  {!result&&!failed&&<p role="status">Loading price history…</p>}
  {active&&<>
   <div className="portfolio-chart-summary">
    <div><small>{hovered?'Previewing ':'Value on '}{readableDay(active.day)}</small><strong>{balance}</strong></div>
    <div><small>Net contributions</small><strong>{euro(Number(active.contributions))}</strong></div>
    <div><small>Value less contributions</small><strong>{active.value===null?'Unavailable':euro(Number(active.value)-Number(active.contributions))}</strong></div>
    <div title="Growth between valuations with deposits and withdrawals removed, so periods compare fairly."><small>Time-weighted return</small>
     <strong>{returns.twr?returns.twr.percent+'%':'—'}</strong>{returns.twr?.annualized&&<small>{returns.twr.annualized}% a year</small>}
     {returns.twr?.skipped?<small>{returns.twr.skipped} unmeasurable intervals excluded</small>:null}</div>
    <div title="The annual rate your own deposits and withdrawals actually earned, including their timing."><small>Money-weighted return</small>
     <strong>{returns.mwr?returns.mwr.annualized+'% a year':'—'}</strong></div>
   </div>
   <div className="chart-legend">
    <span><i className="chart-value-key"/>Market value</span>
    <label><input type="checkbox" checked={showContributions} onChange={event=>setContributions(event.target.checked)}/> <i className="chart-funding-key"/>Net contributions</label>
    <label><input type="checkbox" checked={showActivity} onChange={event=>setActivity(event.target.checked)}/> Show activity</label>
   </div>
   <div className="portfolio-plot-layout">
    <div className="plot-scale" aria-hidden="true">{ticks.map(value=><span key={value} style={{top:y(value)/2.2+'%'}}>{compactEuro.format(value)}</span>)}</div>
    <div className="portfolio-plot">
     <svg viewBox="0 0 720 220" preserveAspectRatio="none" role="img" aria-label="Portfolio market value over time" aria-describedby={chartId}
       onPointerMove={event=>{if(event.pointerType==='mouse')hover(history[indexAt(chartPosition(event))]?.day??'');}}
       onPointerLeave={()=>hover('')} onPointerDown={event=>choose(indexAt(chartPosition(event)))}>
      <defs><linearGradient id={chartId+'-area'} x1="0%" y1="0%" x2="0%" y2="100%"><stop stopColor="var(--plot-value)" stopOpacity=".19"/><stop offset="1" stopColor="var(--plot-value)" stopOpacity=".015"/></linearGradient></defs>
      {ticks.map(tick=><line className="plot-gridline" key={tick} x1="0" x2="720" y1={y(tick)} y2={y(tick)}/>)}
      {paths.map(path=>{
       const parts=path.slice(1).split(' L'),left=parts[0].split(' ')[0],right=parts.at(-1)!.split(' ')[0];
       return <path key={path} fill={'url(#'+chartId+'-area)'} d={path+' L'+right+' '+y(0)+' L'+left+' '+y(0)+' Z'}/>;
      })}
      {showContributions&&<path className="plot-funding" d={funding}/>}
      {paths.map(path=><path key={path} className="plot-value" d={path}/>)}
      <line className="plot-crosshair" x1={x(active.day)*720} x2={x(active.day)*720} y1="8" y2="210"/>
      {active.value!==null&&<circle className="plot-marker" cx={x(active.day)*720} cy={y(Number(active.value))} r="4"/>}
     </svg>
     <div className="plot-dates" aria-hidden="true">{dateTicks.map((date,index)=><span key={index}>{duration>365*dayMs?date.getUTCFullYear():compactDate.format(date)}</span>)}</div>
     {showActivity&&buckets.some(bucket=>bucket.count>0)&&<svg className="activity-track" viewBox="0 0 720 28" preserveAspectRatio="none" role="img"
       aria-label="Transaction density by period" onPointerDown={event=>{
        const position=chartPosition(event);
        const bucket=buckets[Math.min(buckets.length-1,Math.floor(position*buckets.length))];
        choose(bucket.index>=0?bucket.index:indexAt(position));
       }}>
      {buckets.map((bucket,i)=>{
       const height=bucket.count?4+20*Math.sqrt(bucket.count/maxCount):0;
       return <rect key={i} x={i*720/buckets.length} y={28-height} width={Math.max(1,720/buckets.length-2)} height={height} rx="2" className={bucket.index===activeIndex?'active':''}>
        {bucket.count>0&&<title>{bucket.count} transactions in this interval</title>}</rect>;
      })}
     </svg>}
     <label className="sr-only" htmlFor={chartId+'-slider'}>Inspect portfolio date</label>
     <input id={chartId+'-slider'} className="plot-slider" type="range" min="0" max={history.length-1} value={pinnedIndex}
      aria-valuetext={pinned?readableDay(pinned.day):undefined} onChange={event=>choose(Number(event.target.value))}/>
    </div>
   </div>
   {showActivity&&totals.size>0&&<div className="activity-filters" aria-label="Activity filter">
    <span>Activity</span><button aria-pressed={!actionFilter} onClick={()=>setActionFilter('')}>All</button>
    {actionKinds.filter(kind=>totals.has(kind)).map(kind=><button key={kind} aria-pressed={actionFilter===kind} onClick={()=>setActionFilter(actionFilter===kind?'':kind)}>{kind} <span>{totals.get(kind)}</span></button>)}
   </div>}
   <div className="portfolio-day">
    <div className="portfolio-day-heading"><h3>Day breakdown</h3>
     <div className="date-steppers">
      <button aria-label="Previous day" disabled={pinnedIndex===0} onClick={()=>choose(pinnedIndex-1)}><ChevronLeft size={17}/></button>
      <input aria-label="Inspect date" type="date" min={history[0]?.day} max={latest?.day} value={pinned?.day??''}
       onChange={event=>{if(event.target.value)choose(indexAt((Date.parse(event.target.value)-firstMs)/duration));}}/>
      <button aria-label="Next day" disabled={pinnedIndex===history.length-1} onClick={()=>choose(pinnedIndex+1)}><ChevronRight size={17}/></button>
     </div>
    </div>
    <div className="portfolio-day-grid">
     <section><h4>Accounts</h4>
      {!active.accounts.length&&<p>No account activity in this range.</p>}
      <ul className="portfolio-day-accounts">{active.accounts.map(item=><li key={item.account}>
       <span><strong>{displayName(item.account)}</strong><small>{item.reported?'Provider reported':[
        item.missing?item.missing+' unavailable':null,item.carried?item.carried+' carried':null
       ].filter(Boolean).join(' · ')||(item.value===null?'No open positions':'Dated prices')}</small></span>
       <span><strong>{item.value===null?'Unavailable':euro(Number(item.value))}</strong><small>{euro(Number(item.contributions))} contributed</small></span>
      </li>)}</ul>
     </section>
     <section><h4>Transactions <span className="badge">{dayActions.length}</span></h4>
      {dayActions.length===0&&<p>No {actionFilter?actionFilter.toLowerCase()+' ':''}transactions on this date.</p>}
      {dayActions.length>0&&<ul className="portfolio-day-activity">{dayActions.map(action=><li key={action.id}>
       <button className="operation-line" onClick={()=>openEvent(action.id)}><span>{action.description||action.label}<small>{displayName(action.account)}</small></span><strong>{action.label}</strong></button>
      </li>)}</ul>}
     </section>
    </div>
   </div>
   <details className="chart-method"><summary>Valuation and contribution details {active.missing>0?'· '+active.missing+' unavailable':''}{active.carried>0?' · '+active.carried+' carried prices':''}</summary>
    <p id={chartId}>{axisHelp} Missing prices may use an earlier observation. Unavailable positions make the total partial. The difference between value and contributions is an amount in euros.{active.unknownFlows?' Some transfers have no recorded contribution amount.':''}</p>
   </details>
  </>}
  {!!result?.growth.length&&<details className="chart-method"><summary>Asset price growth</summary>
   <div className="table-wrap"><table><thead><tr><th>Instrument</th><th>EUR price change</th><th>Observed dates</th></tr></thead><tbody>
    {result.growth.map(row=><tr key={row.key}><td><button className="table-link" onClick={()=>edit(row.key)}><AssetLabel assetKey={row.key} lookup={lookup}/></button></td>
     <td>{row.change?row.change.percent+'%':'—'}</td><td>{row.change?row.change.start+' to '+row.change.end:row.firstObservation?'First observation '+row.firstObservation:'No dated prices'}</td></tr>)}
   </tbody></table></div><p>Price change excludes dividends, trading activity and corporate action adjustments.</p>
  </details>}
 </section>;
}
