import {useEffect,useRef,useState} from 'react';
import {marketToday,resolveMarket,type MarketRequest} from './market-feeds';
import {shiftDay} from './price-history';
import {includesInvestmentAccount} from './evolution';
import type {ClientVault} from './vault-client';
import type {state,VaultWorkspace} from './vault-workspace';

type Plan={key:string;request:MarketRequest};
export function planMarkets(data:ReturnType<typeof state>,allHistory=false){
 const start=shiftDay(marketToday(),-365);
 const keys=new Set(data.holdings.filter(h=>!h.warning&&h.key!=='cash:EUR').map(h=>h.key));
 const walletFx=new Set<string>();
 const currencies=new Map<string,Set<string>>();
 for(const event of data.events){
   const currency=event.statementValuation?.currency;
   if(event.rawKind.startsWith('ledger-wallet:')&&currency&&currency!=='EUR'){
     walletFx.add('cash:'+currency);
     keys.add('cash:'+currency);
   }
   for(const leg of event.legs){
     if((allHistory||event.date.slice(0,10)>=start)&&includesInvestmentAccount(event.account)&&leg.asset!=='cash:EUR')keys.add(leg.asset);
     if(leg.asset.startsWith('cash:'))continue;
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
   if(setting?.manualPrice&&!walletFx.has(key))continue;
   const request=resolveMarket(key,setting?.marketCurrency?[setting.marketCurrency]:[...currencies.get(key)??[]],setting?.marketSymbol);
   if(request)plan.push({key,request:allHistory||walletFx.has(key)?{...request,history:'all'}:request});
   else unmapped++;
 }
 return {plan,unmapped};
}
type Series=NonNullable<VaultWorkspace['marketSeries']>[string];
const same=(a:MarketRequest,b:MarketRequest)=>a.provider===b.provider&&a.symbol===b.symbol&&a.currency===b.currency;

export function useMarketSync(vault:ClientVault,data:ReturnType<typeof state>|null,enabled:boolean,onUpdate:()=>Promise<void>,allHistory=false){
 const [report,setReport]=useState('');
 const [round,setRound]=useState(0);
 const updated=useRef(onUpdate);
 updated.current=onUpdate;
 const planned=data&&enabled?JSON.stringify(planMarkets(data,allHistory)):'';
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
     const needs=plan.flatMap<Plan>(({key,request})=>{
       const item=cached[key];
       if(!item||!same(item.request,request))return [{key,request}];
       if(request.history==='all'&&(!item.historyFetchedAt||Date.now()-Date.parse(item.historyFetchedAt)>=7*86400_000))return [{key,request}];
       if(Date.now()-Date.parse(item.fetchedAt)<30*60_000)return [];
       const {history:_,...recent}=request;
       return [{key,request:recent}];
     });
     const fetched:Record<string,Series>={};let unavailable=0;
     if(needs.length)setReport('Updating market prices…');
     for(let i=0;i<needs.length;i+=4){
       const group=needs.slice(i,i+4);
       let results:{points:Series['points']}[];
       try{
         const response=await fetch('/api/market/prices',{method:'POST',signal,headers:{'Content-Type':'application/json','X-Ledger-Account':vault.accountId()},body:JSON.stringify(group.map(x=>x.request))});
         if(!response.ok)throw Error('Market prices unavailable');
         results=await response.json();
       }catch{
         signal.throwIfAborted();
         unavailable+=group.length;
         continue;
       }
       for(const [index,{key,request}] of group.entries()){
         const points=results[index]?.points;
         if(points?.length){
           const fetchedAt=new Date().toISOString();
           fetched[key]={request,fetchedAt,points,...(request.history==='all'?{historyFetchedAt:fetchedAt}:{})};
         }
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
             item.historyFetchedAt??=prior.historyFetchedAt;
             const merged=new Map([...prior.points,...item.points].map(point=>[point.day,point]));
             item.points=[...merged.values()].sort((a,b)=>a.day.localeCompare(b.day)).slice(-3700);
           }else item.points=item.points.slice(-3700);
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
