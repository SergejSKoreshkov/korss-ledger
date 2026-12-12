'use client';
import {useState} from 'react';
import {accountName} from '@/lib/catalog';
import {exposure,involves,type Grouping} from '@/lib/exposure';
import {concentration,emergencyFund} from '@/lib/health';
import {investmentAccounts} from '@/lib/evolution';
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
  const currencyOf=(key:string)=>key.startsWith('cash:')?key.slice(5):data.assets.find(asset=>asset.key===key)?.marketCurrency||(key.startsWith('crypto:')?'Crypto':'Other');
  const byAccount=concentration(positions,position=>accountLabel(position.account));
  const currencyShare=concentration(positions,position=>currencyOf(position.key));
  const investing=investmentAccounts(data.events,data.accounts);
  const cashAccounts=data.accountValues.filter(item=>!investing.has(item.account)&&item.amountEur!==null);
  const fund=emergencyFund(cashAccounts.length?cashAccounts.reduce((sum,item)=>sum+Number(item.amountEur),0):null,data.monthlySpending,new Date().toISOString().slice(0,10));
  return <section className="panel portfolio-analysis">
    <h2>Portfolio analysis</h2>
    <div className="portfolio-summary"><div><small>Largest exposure</small><strong>{largest?largest.percent.toFixed(1)+'%':'—'}</strong><small>{largest?name(largest.key):'No positive priced holdings'}</small></div>
    <div><small>Top three combined</small><strong>{largest?instruments.slice(0,3).reduce((n,p)=>n+p.percent,0).toFixed(1)+'%':'—'}</strong><small>Of positive priced holdings</small></div>
    <div><small>Price coverage</small><strong>{positions.length-missing.length} / {positions.length}</strong><small>Positions with valuations</small></div></div>
    <div className="portfolio-summary health-checks" aria-label="Portfolio health checks">
      <div><small>Largest account</small><strong>{byAccount[0]?byAccount[0].percent.toFixed(1)+'%':'—'}</strong><small>{byAccount[0]?.key??'No priced holdings'}</small></div>
      <div><small>Largest currency</small><strong>{currencyShare[0]?currencyShare[0].percent.toFixed(1)+'%':'—'}</strong><small>{currencyShare[0]?.key??'No priced holdings'}</small></div>
      <div title="Cash in everyday accounts divided by average monthly spending over the last full months."><small>Emergency fund</small>
        <strong>{fund?fund.months.toFixed(1)+' months':'—'}</strong>
        <small>{fund?'Cash at '+euro(Number(fund.averageMonthly))+' spending a month':'Needs cash balances and spending history'}</small></div>
    </div>
    <div className="balance-title"><h3>Current allocation</h3><select aria-label="Group allocation" value={grouping} onChange={e=>setGrouping(e.target.value as Grouping)}><option value="instrument">By instrument</option><option value="account">By account</option><option value="class">By asset class</option></select></div>
    <AllocationPie key={grouping+'|'+account} ranking={ranking} grouping={grouping} lookup={lookup} accountLabel={accountLabel} inspect={inspect}/>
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

const sliceColors=['var(--data-teal)','var(--data-blue)','var(--data-plum)','var(--data-violet)',
 'var(--data-ocean)','var(--data-berry)','var(--data-denim)','var(--muted)'];
const assetClasses:Record<string,string>={stock:'Stocks',fund:'Funds',bond:'Bonds',metal:'Metals',crypto:'Crypto',cash:'Cash'};

function piePoint(percent:number){
 const angle=percent/100*2*Math.PI-Math.PI/2;
 return [120+115*Math.cos(angle),120+115*Math.sin(angle)].join(' ');
}

function AllocationPie({ranking,grouping,lookup,accountLabel,inspect}:{
  ranking:ReturnType<typeof exposure>;grouping:Grouping;lookup:AssetLookup;accountLabel:(key:string)=>string;inspect:(key:string)=>void;
}){
 const [selected,setSelected]=useState<string|null>(null);
 const [hovered,setHovered]=useState<string|null>(null);
 const total=ranking.reduce((sum,row)=>sum.plus(row.value),D(0));
 if(total.isZero())return <p>Allocation appears when holdings have positive market values.</p>;
 const largest=ranking.slice(0,ranking.length>sliceColors.length?sliceColors.length-1:sliceColors.length);
 const remainder=ranking.slice(largest.length);
 const slices=largest.map((row,index)=>({...row,color:sliceColors[index],other:false,id:'group:'+row.key}));
 if(remainder.length){
  const value=remainder.reduce((sum,row)=>sum.plus(row.value),D(0));
  slices.push({key:'',id:'other',other:true,value:value.toFixed(2),percent:value.div(total).mul(100).toNumber(),color:sliceColors.at(-1)!});
 }
 const active=slices.find(slice=>slice.id===hovered)??slices.find(slice=>slice.id===selected);
 const label=(key:string)=>grouping==='instrument'?lookup(key).name:grouping==='account'?accountLabel(key):assetClasses[key]??key;
 const name=(slice:typeof slices[number])=>slice.other?'Other ('+remainder.length+')':label(slice.key);
 function select(slice:typeof slices[number]){
  setSelected(selected===slice.id?null:slice.id);
  if(grouping==='instrument'&&!slice.other&&selected!==slice.id)inspect(slice.key);
 }
 const boundaries=slices.reduce<number[]>((points,slice)=>[...points,Math.min(100,points[points.length-1]+slice.percent)],[0]);
 return <div className="allocation-layout">
  <figure className="allocation-figure">
   <svg viewBox="0 0 240 240" className="allocation-pie" aria-hidden="true" focusable="false" onPointerLeave={()=>setHovered(null)}>
    {slices.map((slice,index)=>{
     const start=boundaries[index],end=index===slices.length-1?100:boundaries[index+1];
     const path='M120 120 L'+piePoint(start)+' A115 115 0 '+(end-start>50?1:0)+' 1 '+piePoint(end)+' Z';

     const props={className:'allocation-slice',fill:slice.color,'data-dimmed':!!active&&active.id!==slice.id,
      onPointerEnter:(event:React.PointerEvent)=>{if(event.pointerType==='mouse')setHovered(slice.id);},onClick:()=>select(slice)};
     const title=<title>{name(slice)} · {slice.percent.toFixed(1)}% · {euro(Number(slice.value))}</title>;
     return slices.length===1?<circle key={slice.id} cx="120" cy="120" r="115" {...props}>{title}</circle>
      :<path key={slice.id} d={path} {...props}>{title}</path>;
    })}
   </svg>
   <figcaption className="allocation-readout">
    <strong>{euro(active?Number(active.value):total.toNumber())}</strong>
    <span>{active?name(active)+' · '+active.percent.toFixed(1)+'%':'Positive priced holdings'}</span>
   </figcaption>
  </figure>
  <div className="allocation-breakdown">
   <ul className="allocation-legend" aria-label="Allocation slices">{slices.map(slice=><li key={slice.id}>
    <button type="button" className="allocation-legend-button" aria-pressed={selected===slice.id}
     onPointerEnter={event=>{if(event.pointerType==='mouse')setHovered(slice.id);}} onPointerLeave={()=>setHovered(null)}
     onFocus={()=>setHovered(slice.id)} onBlur={()=>setHovered(null)} onClick={()=>select(slice)}>
     <span className="allocation-swatch" aria-hidden="true" style={{background:slice.color}}/>
     <span className="allocation-name">{grouping==='instrument'&&!slice.other?<AssetLabel assetKey={slice.key} lookup={lookup}/>:name(slice)}</span>
     <strong>{slice.percent.toFixed(1)}%</strong><span className="allocation-value">{euro(Number(slice.value))}</span>
    </button>
   </li>)}</ul>
   {remainder.length>0&&<details className="allocation-other" open={selected==='other'||undefined}>
    <summary>Show holdings in Other</summary>
    <ul className="allocation-legend">{remainder.map(row=><li key={row.key}>
     <span className="allocation-name">{grouping==='instrument'?<button className="table-link" onClick={()=>inspect(row.key)}>{label(row.key)}</button>:label(row.key)}</span>
     <strong>{row.percent.toFixed(1)}%</strong><span className="allocation-value">{euro(Number(row.value))}</span>
    </li>)}</ul>
   </details>}
  </div>
 </div>;
}
