import {D,taxDate} from './money';
import {lastKnownPrice,priceLookup,shiftDay,type PricePoint} from './price-history';
import type {Event} from './types';

export type ReportedAccountValue={account:string;day:string;amountEur:string};
export function includesInvestmentAccount(account:string,selected=''){
  return selected ? account===selected : /:(revolut|cdc|ledger-wallet)$/.test(account);
}

export function evolution(events:Event[],prices:PricePoint[],end:string,days:number,account:string,reported:ReportedAccountValue[]=[]){
  const first=shiftDay(end,1-days);
  const ordered=events.filter(event=>includesInvestmentAccount(event.account,account))
    .map(event=>({event,day:taxDate(event.date)})).sort((a,b)=>a.day.localeCompare(b.day));
  const price=lastKnownPrice(prices), transactionPrice=priceLookup(prices);
  const providerTotals=new Map<string,Map<string,string>>();
  for(const report of reported){
    if(!includesInvestmentAccount(report.account,account))continue;
    const values=providerTotals.get(report.day)??new Map<string,string>();
    values.set(report.account,report.amountEur);
    providerTotals.set(report.day,values);
  }
  const balances=new Map<string,Map<string,ReturnType<typeof D>>>();
  const contributions=new Map<string,ReturnType<typeof D>>();
  let cursor=0,unknownFlows=0;
  const history=[];
  const interval=Math.max(1,Math.ceil(days/3000));
  for(let i=0;i<days;i=i===days-1?days:Math.min(i+interval,days-1)){
    const day=shiftDay(first,i);
    while(cursor<ordered.length&&ordered[cursor].day<=day){
      const {event:e,day:date}=ordered[cursor++];
      const positions=balances.get(e.account)??new Map<string,ReturnType<typeof D>>();
      for(const leg of e.legs)positions.set(leg.asset,(positions.get(leg.asset)||D(0)).plus(leg.quantity));
      balances.set(e.account,positions);
      if(e.kind==='DEPOSIT'||e.kind==='WITHDRAWAL'){
        const rate=transactionPrice('cash:'+e.currency,date);
        const value=e.valueEur!==null?D(e.valueEur).abs():rate?.mul(D(e.gross).abs());
        if(value)contributions.set(e.account,(contributions.get(e.account)??D(0)).plus(e.kind==='DEPOSIT'?value:value.neg()));
        else unknownFlows++;
      }else if(e.kind==='TRANSFER_IN'||e.kind==='TRANSFER_OUT')unknownFlows++;
    }
    const reportedToday=providerTotals.get(day);
    const accountValues=[...new Set([...balances.keys(),...reportedToday?.keys()??[]])].map(name=>{
      const reported=reportedToday?.get(name);
      let value=D(0),priced=0,missing=0,carried=0;
      if(reported===undefined){
        for(const [key,qty] of balances.get(name)??[]){
          if(qty.abs().lte('0.0000000001'))continue;
          const quote=price(key,day);
          if(quote===null||qty.lt(0)&&!key.startsWith('cash:')){missing++;continue;}
          value=value.plus(qty.mul(quote.price));priced++;
          if(quote.observedOn!==day)carried++;
        }
      }
      return {account:name,value:reported!==undefined?D(reported).toFixed(2):priced?value.toFixed(2):null,
        contributions:(contributions.get(name)??D(0)).toFixed(2),missing,carried,reported:reported!==undefined};
    });
    const valued=accountValues.filter(item=>item.value!==null);
    const total=valued.reduce((sum,item)=>sum.plus(item.value!),D(0));
    const net=accountValues.reduce((sum,item)=>sum.plus(item.contributions),D(0));
    history.push({day,value:valued.length?total.toFixed(2):null,
      missing:accountValues.reduce((sum,item)=>sum+item.missing,0),
      carried:accountValues.reduce((sum,item)=>sum+item.carried,0),
      reportedAccounts:reportedToday?.size??0,contributions:net.toFixed(2),unknownFlows,accounts:accountValues});
  }
  return history;
}

export function priceGrowth(points:PricePoint[],first:string,end:string){
  const range=points.filter(p=>p.day>=first&&p.day<=end).sort((a,b)=>a.day.localeCompare(b.day));
  const start=range[0],last=range.at(-1);
  if(!start||!last||start.day===last.day||D(start.price).lte(0))return null;
  return {start:start.day,end:last.day,percent:D(last.price).div(start.price).minus(1).mul(100).toFixed(2)};
}
