'use client';
import {useState} from 'react';
import {accountName} from '@/lib/catalog';
import {exposure,involves,type Grouping} from '@/lib/exposure';
import {D,taxDate} from '@/lib/money';
import type {state} from '@/lib/vault-workspace';
import {euro} from './balance';
import {AssetLabel} from './asset-label';
import type {AssetLookup} from '@/lib/market-identity';

type Data=Awaited<ReturnType<typeof state>>;
type Props={
  data:Data; lookup:AssetLookup; account:string; setAccount:(account:string)=>void;
  edit:(key:string)=>void; openEvent:(id:string)=>void;
};
export function Portfolio({data,lookup,account,setAccount,edit,openEvent}:Props){
  const [grouping,setGrouping]=useState<Grouping>('instrument');
  const [chosen,setChosen]=useState('');
  const [limit,setLimit]=useState(12);
  const [allYears,setAllYears]=useState(false);
  const positions=data.holdings.filter(p=>!account||p.account===account);
  const events=data.events.filter(e=>!account||e.account===account);
  const ranking=exposure(positions,grouping);
  const instruments=exposure(positions,'instrument');
  const largest=instruments[0];
  const missing=positions.filter(p=>p.value===null);
  const negatives=positions.filter(p=>D(p.quantity).lt(0));
  const name=(key:string)=>lookup(key).name;
  const accountLabel=(key:string)=>data.accounts.find(a=>a.account===key)?.displayName||accountName(key);
  const history=chosen?events.filter(e=>involves(e,chosen)&&(allYears||taxDate(e.date).startsWith(String(data.year)))).slice().reverse():[];
  const dividends=history.filter(e=>e.kind==='DIVIDEND'&&e.assetClass+':'+e.symbol===chosen);
  const byCurrency=new Map<string,ReturnType<typeof D>>();
  for(const e of dividends)byCurrency.set(e.currency,(byCurrency.get(e.currency)||D(0)).plus(e.gross));
  const inspectionKeys=account?data.assets.filter(a=>positions.some(p=>p.key===a.key)||events.some(e=>involves(e,a.key))):data.assets;
  function inspect(key:string){setChosen(key);setLimit(12);}
  return <section className="panel portfolio-analysis">
    <h2>Portfolio analysis</h2>
    <div className="portfolio-summary"><div><small>Largest exposure</small><strong>{largest?largest.percent.toFixed(1)+'%':'—'}</strong><small>{largest?name(largest.key):'No positive priced holdings'}</small></div>
    <div><small>Top three combined</small><strong>{largest?instruments.slice(0,3).reduce((n,p)=>n+p.percent,0).toFixed(1)+'%':'—'}</strong><small>Of positive priced holdings</small></div>
    <div><small>Price coverage</small><strong>{positions.length-missing.length} / {positions.length}</strong><small>Positions with valuations</small></div></div>
    <div className="balance-title"><h3>Current allocation</h3><select aria-label="Group allocation" value={grouping} onChange={e=>setGrouping(e.target.value as Grouping)}><option value="instrument">By instrument</option><option value="account">By account</option><option value="class">By asset class</option></select></div>
    <AllocationPie ranking={ranking} grouping={grouping} lookup={lookup} accountLabel={accountLabel} inspect={inspect}/>
    {!!(missing.length+negatives.length)&&<details><summary>Valuation checks · {missing.length} unpriced, {negatives.length} negative balances</summary>
    {missing.map(p=><button key={p.account+p.key} onClick={()=>edit(p.key)}>Set price · {name(p.key)} · {accountLabel(p.account)}</button>)}
    {negatives.map(p=><button key={p.account+p.key} onClick={()=>{setAccount(p.account);inspect(p.key);}}>Inspect negative balance · {name(p.key)} · {accountLabel(p.account)}</button>)}</details>}
    <div className="balance-title"><h3>Holding activity</h3><select aria-label="Inspect instrument" value={chosen} onChange={e=>inspect(e.target.value)}><option value="">Choose an instrument</option>{inspectionKeys.map(a=><option key={a.key} value={a.key}>{name(a.key)}</option>)}</select></div>
    {chosen&&<><div className="balance-title"><button onClick={()=>edit(chosen)}>Manage price</button><select aria-label="Activity period" value={allYears?'all':'year'} onChange={e=>{setAllYears(e.target.value==='all');setLimit(12);}}><option value="year">{data.year}</option><option value="all">All years</option></select></div>
    {!!dividends.length&&<p>Gross dividends · {[...byCurrency].map(([currency,amount])=>amount.toFixed(2)+' '+currency).join(' / ')} · {dividends.length} credits</p>}
    {history.slice(0,limit).map(e=><button key={e.id} className="operation-line" onClick={()=>openEvent(e.id)}><span>{e.description||e.kind}<small>{taxDate(e.date)} · {accountLabel(e.account)}</small></span><strong>{e.kind}</strong></button>)}
    {!history.length&&<p>No matching activity for this period.</p>}
    {history.length>limit&&<button onClick={()=>setLimit(limit+25)}>Show more activity</button>}</>}
  </section>;
}

const sliceColors=['#16877a','#426bb3','#8860a8','#bd6e40','#517d48','#b14b74','#9d8028','#8a99a3'];
const assetClasses:Record<string,string>={stock:'Stocks',fund:'Funds',bond:'Bonds',metal:'Metals',crypto:'Crypto',cash:'Cash'};

function AllocationPie({ranking,grouping,lookup,accountLabel,inspect}:{
  ranking:ReturnType<typeof exposure>;grouping:Grouping;lookup:AssetLookup;accountLabel:(key:string)=>string;inspect:(key:string)=>void;
}){
 const total=ranking.reduce((sum,row)=>sum.plus(row.value),D(0));
 if(total.isZero())return <p>Allocation appears when holdings have positive market values.</p>;
 const largest=ranking.slice(0,ranking.length>sliceColors.length?sliceColors.length-1:sliceColors.length);
 const remainder=ranking.slice(largest.length);
 const slices=largest.map((row,index)=>({...row,color:sliceColors[index],other:false}));
 if(remainder.length){
  const value=remainder.reduce((sum,row)=>sum.plus(row.value),D(0));
  slices.push({key:'',other:true,value:value.toFixed(2),percent:value.div(total).mul(100).toNumber(),color:sliceColors.at(-1)!});
 }
 let start=0;
 const segments=slices.map((slice,index)=>{
  const end=index===slices.length-1?100:Math.min(100,start+slice.percent);
  const segment=slice.color+' '+start+'% '+end+'%';
  start=end;
  return segment;
 });
 const label=(key:string)=>grouping==='account'?accountLabel(key):assetClasses[key]??key;
 return <div className="allocation-layout">
  <figure className="allocation-figure">
   <div role="img" aria-label="Allocation pie chart. The legend lists the percentage and value of each slice."
    className="allocation-pie" style={{backgroundImage:'conic-gradient('+segments.join(',')+')'}}/>
   <figcaption><strong>{euro(total.toNumber())}</strong><span>Positive priced holdings</span></figcaption>
  </figure>
  <div className="allocation-breakdown">
   <ul className="allocation-legend">{slices.map(slice=>{
    return <li key={slice.other?'other':'group:'+slice.key}>
     <span className="allocation-swatch" aria-hidden="true" style={{background:slice.color}}/>
     <span className="allocation-name">{slice.other?'Other ('+remainder.length+')':grouping==='instrument'?
      <button className="table-link" onClick={()=>inspect(slice.key)}><AssetLabel assetKey={slice.key} lookup={lookup}/></button>:label(slice.key)}</span>
     <strong>{slice.percent.toFixed(1)}%</strong><span className="allocation-value">{euro(Number(slice.value))}</span>
    </li>;
   })}</ul>
   {remainder.length>0&&<details className="allocation-other">
    <summary>Show holdings in Other</summary>
    <ul className="allocation-legend">{remainder.map(row=><li key={row.key}>
     <span className="allocation-name">{grouping==='instrument'?<button className="table-link" onClick={()=>inspect(row.key)}>{lookup(row.key).name}</button>:label(row.key)}</span>
     <strong>{row.percent.toFixed(1)}%</strong><span className="allocation-value">{euro(Number(row.value))}</span>
    </li>)}</ul>
   </details>}
  </div>
 </div>;
}
