import {useEffect,useMemo,useRef,useState} from 'react';
import {isExchangeAsset,marketToday,resolveMarket,type MarketRequest} from './market-feeds';
import {taxDate} from './money';
import {priceCoverage} from './coverage';
import {shiftDay} from './price-history';
import {investmentAccounts} from './evolution';
import type {ClientVault} from './vault-client';
import type {state,VaultWorkspace} from './vault-workspace';

type Plan={key:string;request:MarketRequest};
export function planMarkets(data:ReturnType<typeof state>,allHistory=false){
 const start=shiftDay(marketToday(),-365);
 const keys=new Set(data.holdings.filter(h=>h.key!=='cash:EUR').map(h=>h.key));
 const valuationFx=new Set(data.valuationCurrencies.map(currency=>'cash:'+currency));
 for(const key of valuationFx)keys.add(key);
 const accounts=investmentAccounts(data.events,data.accounts);
 const starts=new Map<string,string>();
 const currencies=new Map<string,Set<string>>();
 for(const event of data.events){
   for(const leg of event.legs){
     const day=taxDate(event.date);
     if(day<(starts.get(leg.asset)??'9999'))starts.set(leg.asset,day);
   }
   const currency=(event.execution??event.statementValuation)?.currency;
   if(currency&&isExchangeAsset(event.assetClass)){
     const key=event.assetClass+':'+event.symbol;
     const set=currencies.get(key)??new Set<string>();
     set.add(currency);
     currencies.set(key,set);
   }
   for(const leg of event.legs){
     if((allHistory||event.date.slice(0,10)>=start)&&accounts.has(event.account)&&leg.asset!=='cash:EUR')keys.add(leg.asset);
   }
 }
 const plan:Plan[]=[];let unmapped=0;
 for(const key of [...keys].sort()){
   const setting=data.assets.find(a=>a.key===key);
   const request=resolveMarket(key,setting?.marketCurrency?[setting.marketCurrency]:[...currencies.get(key)??[]],setting?.marketSymbol);
   if(request)plan.push({key,request:allHistory||valuationFx.has(key)?{...request,history:'all',start:starts.get(key)??data.events[0]?.date.slice(0,10)}:request});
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
 useEffect(()=>{updated.current=onUpdate;},[onUpdate]);
 const background=data?.backgroundMarketPrices===true;
 const planned=useMemo(()=>data&&enabled?JSON.stringify(planMarkets(data,allHistory||background)):'',[data,enabled,allHistory,background]);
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
       if(background||!item||!same(item.request,request))return [{key,request}];
       if(request.history==='all'&&(request.start&&(item.request.start??'9999')>request.start||!item.historyFetchedAt||Date.now()-Date.parse(item.historyFetchedAt)>=7*86400_000))return [{key,request}];
       if(Date.now()-Date.parse(item.fetchedAt)<30*60_000)return [];
       const {history:_,start:__,...recent}=request;
       return [{key,request:recent}];
     });
     const fetched:Record<string,Series>={};let unavailable=0,pending=0;
     if(needs.length)setReport('Updating market prices…');
     for(let i=0;i<needs.length;i+=4){
       const group=needs.slice(i,i+4);
       let results:{points:Series['points'];fetchedAt?:string;historyStart?:string;pending?:boolean;unavailable?:boolean}[];
       try{
         const response=await fetch('/api/market/prices',{method:'POST',signal,headers:{'Content-Type':'application/json','X-Ledger-Account':vault.accountId(),...(background?{'X-Ledger-Background-Prices':'1'}:{})},body:JSON.stringify(group.map(x=>x.request))});
         if(!response.ok)throw Error('Market prices unavailable');
         results=await response.json();
       }catch{
         signal.throwIfAborted();
         unavailable+=group.length;
         continue;
       }
       for(const [index,{key,request}] of group.entries()){
         const result=results[index];
         if(result?.pending)pending++;
         if(!result||result.unavailable||(!result.points.length&&!result.pending))unavailable++;
         if(!result?.points.length)continue;
         const fetchedAt=result.fetchedAt??new Date().toISOString();
         const previous=cached[key];
         if(previous&&same(previous.request,request)&&previous.fetchedAt>=fetchedAt)continue;
         fetched[key]={request,fetchedAt,points:result.points,
           ...(request.history==='all'&&!result.pending?{historyFetchedAt:fetchedAt,historyStart:result.historyStart}:{})};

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
             if(item.request.history!=='all'&&prior.request.history==='all')item.request=prior.request;
             const merged=new Map([...prior.points,...item.points].map(point=>[point.day,point]));
             item.points=[...merged.values()].sort((a,b)=>a.day.localeCompare(b.day));
             item.historyStart=item.points[0]?.day;
           }
           w.marketSeries[key]=item;
         }
       });
       if(!signal.aborted)await updated.current();
     }
     const incomplete=plan.filter(({request,key})=>{
       if(!request.start)return false;
       const item=fetched[key]??cached[key];
       return item&&same(item.request,request)&&priceCoverage(item.points,request.start,marketToday(),request.provider==='coingecko').gaps.length>0;
     }).length;
     if(!signal.aborted)setReport([incomplete?incomplete+' incomplete price histories':null,pending?pending+' price histories queued':null,unavailable?unavailable+' market feeds unavailable':null,unmapped?unmapped+' instruments without a feed mapping':null].filter(Boolean).join(' · '));
   }
   void sync().catch(()=>{if(!signal.aborted)setReport('Market prices could not be refreshed. Showing saved prices.');});
   return ()=>controller.abort();
 },[vault,planned,round,background]);
 return report;
}
