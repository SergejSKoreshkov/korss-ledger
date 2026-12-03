import {useEffect,useRef,useState} from 'react';
import {marketToday,resolveMarket,type MarketRequest} from './market-feeds';
import {shiftDay} from './price-history';
import type {ClientVault} from './vault-client';
import type {state,VaultWorkspace} from './vault-workspace';

type Plan={key:string;request:MarketRequest};
export function planMarkets(data:ReturnType<typeof state>){
 const start=shiftDay(marketToday(),-365);
 const keys=new Set(data.holdings.filter(h=>!h.warning&&h.key!=='cash:EUR').map(h=>h.key));
 const currencies=new Map<string,Set<string>>();
 for(const event of data.events){
   for(const leg of event.legs){
     if(leg.asset.startsWith('cash:'))continue;
     if(event.date.slice(0,10)>=start&&/:(revolut|cdc)$/.test(event.account))keys.add(leg.asset);
     const currency=event.execution?.currency;
     if(currency&&leg.asset.startsWith('stock:')){
       const set=currencies.get(leg.asset)??new Set<string>();
       set.add(currency);currencies.set(leg.asset,set);
     }
   }
 }
 const plan:Plan[]=[];let unmapped=0;
 for(const key of [...keys].sort()){
   const setting=data.assets.find(a=>a.key===key);
   if(setting?.manualPrice)continue;
   const request=resolveMarket(key,setting?.marketCurrency?[setting.marketCurrency]:[...currencies.get(key)??[]],setting?.marketSymbol);
   if(request)plan.push({key,request});
   else unmapped++;
 }
 return {plan,unmapped};
}
type Series=NonNullable<VaultWorkspace['marketSeries']>[string];
const same=(a:MarketRequest,b:MarketRequest)=>a.provider===b.provider&&a.symbol===b.symbol&&a.currency===b.currency;

export function useMarketSync(vault:ClientVault,data:ReturnType<typeof state>|null,enabled:boolean,onUpdate:()=>Promise<void>){
 const [report,setReport]=useState('');
 const [round,setRound]=useState(0);
 const updated=useRef(onUpdate);
 updated.current=onUpdate;
 const planned=data&&enabled?JSON.stringify(planMarkets(data)):'';
 useEffect(()=>{
   if(!enabled)return;
   const timer=setInterval(()=>setRound(n=>n+1),30*60_000);
   return ()=>clearInterval(timer);
 },[enabled]);
 useEffect(()=>{
   if(!planned)return;
   const {plan,unmapped}=JSON.parse(planned) as {plan:Plan[];unmapped:number};
   const controller=new AbortController();
   const signal=controller.signal;
   async function sync(){
     const cached=await vault.read(w=>w.marketSeries??{});
     signal.throwIfAborted();
     const needs=plan.filter(({key,request})=>{
       const item=cached[key];
       return !item||!same(item.request,request)||Date.now()-Date.parse(item.fetchedAt)>=30*60_000;
     });
     const fetched:Record<string,Series>={};let unavailable=0;
     if(needs.length)setReport('Updating market prices…');
     for(let i=0;i<needs.length;i+=4){
       const group=needs.slice(i,i+4);
       const response=await fetch('/api/market/prices',{method:'POST',signal,headers:{'Content-Type':'application/json','X-Ledger-Account':vault.accountId()},body:JSON.stringify(group.map(x=>x.request))});
       if(!response.ok)throw Error();
       const results=await response.json() as {points:Series['points']}[];
       for(const [index,{key,request}] of group.entries()){
         const points=results[index]?.points;
         if(points?.length)fetched[key]={request,fetchedAt:new Date().toISOString(),points};
         else unavailable++;
       }
     }
     signal.throwIfAborted();
     if(Object.keys(fetched).length){
       await vault.update(w=>{
         signal.throwIfAborted();
         w.marketSeries??={};
         for(const [key,item] of Object.entries(fetched)){
           const prior=w.marketSeries[key];
           if(prior&&same(prior.request,item.request)){
             if(prior.fetchedAt>item.fetchedAt)continue;
             // Keep the last good observations when a provider returns a shorter series.
             const merged=new Map([...prior.points,...item.points].map(point=>[point.day,point]));
             item.points=[...merged.values()].sort((a,b)=>a.day.localeCompare(b.day)).slice(-400);
           }else item.points=item.points.slice(-400);
           w.marketSeries[key]=item;
         }
       });
       if(!signal.aborted)await updated.current();
     }
     if(!signal.aborted)setReport([unavailable?unavailable+' market feeds unavailable':null,unmapped?unmapped+' instruments without a feed mapping':null].filter(Boolean).join(' · '));
   }
   void sync().catch(()=>{if(!signal.aborted)setReport('Market prices could not be refreshed. Showing saved prices.');});
   return ()=>controller.abort();
 },[vault,planned,round]);
 return report;
}
