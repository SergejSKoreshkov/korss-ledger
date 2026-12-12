import {D,taxDate} from './money';
import {lastKnownPrice,priceLookup,shiftDay,type PricePoint} from './price-history';
import type {AccountPolicy, Event} from './types';

export type ReportedAccountValue={account:string;day:string;amountEur:string};
export function includesInvestmentAccount(account:string,selected=''){
  return selected ? account===selected : /:(revolut|cdc|ledger-wallet)$/.test(account);
}

export function investmentAccounts(events:Event[], policies:AccountPolicy[]) {
  const accounts=new Set(policies.filter(item=>item.regime==='investment'||includesInvestmentAccount(item.account)).map(item=>item.account));
  for(const event of events){
    if(includesInvestmentAccount(event.account)||event.legs.some(leg=>!leg.asset.startsWith('cash:'))||
      event.assetClass!=='cash'&&['BUY','SELL','DIVIDEND','TRANSFER_IN','TRANSFER_OUT'].includes(event.kind))accounts.add(event.account);
  }
  return accounts;
}

export function portfolioAction(event:Event) {
  if(event.kind==='BUY')return 'Buy';
  if(event.kind==='SELL')return 'Sell';
  if(event.kind==='DIVIDEND')return 'Dividend';
  if(event.kind==='SWAP')return 'Swap';
  if(['TRANSFER_IN','TRANSFER_OUT','DEPOSIT','WITHDRAWAL'].includes(event.kind)||
    event.kind==='INTERNAL'&&(event.transfer||/transfer/i.test(event.rawKind)||event.legs.length>0&&/top.?up|manual/i.test(event.rawKind)))return 'Transfer';
  return null;
}

export function evolution(events:Event[],prices:PricePoint[],end:string,days:number,account:string,reported:ReportedAccountValue[]=[],included=investmentAccounts(events,[]),carryReports=false){
  const first=shiftDay(end,1-days);
  const inPortfolio=(name:string)=>account?name===account:included.has(name)||includesInvestmentAccount(name);
  const ordered=events.filter(event=>inPortfolio(event.account)&&taxDate(event.date)<=end)
    .map(event=>({event,day:taxDate(event.date)})).sort((a,b)=>a.day.localeCompare(b.day));
  const price=lastKnownPrice(prices), transactionPrice=priceLookup(prices);
  const providerTotals=new Map<string,Map<string,string>>();
  const activity=new Map<string,string[]>();
  const assetsByAccount=new Map<string,Set<string>>();
  for(const {event,day} of ordered){
    if(!event.legs.length)continue;
    const list=activity.get(event.account)??[];
    list.push(day);activity.set(event.account,list);
    const keys=assetsByAccount.get(event.account)??new Set<string>();
    for(const leg of event.legs)if(!leg.asset.startsWith('cash:'))keys.add(leg.asset);
    assetsByAccount.set(event.account,keys);
  }
  const intervals=new Map<string,{day:string;until:string;amount:string}[]>();
  for(const report of reported){
    if(carryReports&&inPortfolio(report.account)&&report.day<=end){
      const dates=activity.get(report.account)??[];
      const keys=assetsByAccount.get(report.account);
      let until=dates.find(day=>day>report.day)??'9999-12-31';
      for(const point of prices)if(point.day>report.day&&point.day<until&&keys?.has(point.key))until=point.day;
      const spans=intervals.get(report.account)??[];
      spans.push({day:report.day,until,amount:report.amountEur});
      intervals.set(report.account,spans);
    }
    if(!inPortfolio(report.account)||report.day<first||report.day>end)continue;
    const values=providerTotals.get(report.day)??new Map<string,string>();
    values.set(report.account,report.amountEur);
    providerTotals.set(report.day,values);
  }
  const balances=new Map<string,Map<string,ReturnType<typeof D>>>();
  const contributions=new Map<string,ReturnType<typeof D>>();
  const actions=new Map<string,{id:string;account:string;label:NonNullable<ReturnType<typeof portfolioAction>>;symbol:string;description:string}[]>();
  const periodAccounts=new Set([...providerTotals.values()].flatMap(values=>[...values.keys()]));
  for(const [name,spans] of intervals){
    spans.sort((a,b)=>b.day.localeCompare(a.day));
    if(spans.some(span=>span.until>first))periodAccounts.add(name);
  }
  const opening=new Map<string,Map<string,ReturnType<typeof D>>>();
  for(const {event,day} of ordered){
    if(day<first){
      if(event.rawKind==='balance-anchor'||account===event.account)periodAccounts.add(event.account);
      const position=opening.get(event.account)??new Map<string,ReturnType<typeof D>>();
      for(const leg of event.legs)position.set(leg.asset,(position.get(leg.asset)??D(0)).plus(leg.quantity));
      opening.set(event.account,position);
      continue;
    }
    periodAccounts.add(event.account);
    const label=portfolioAction(event);
    if(label){
      const entries=actions.get(day)??[];
      entries.push({id:event.id,account:event.account,label,symbol:event.symbol,description:event.description});
      actions.set(day,entries);
    }
  }
  for(const [name,positions] of opening){
    if([...positions.values()].some(quantity=>quantity.abs().gt('0.0000000001')))periodAccounts.add(name);
  }
  let cursor=0,unknownFlows=0;
  const history=[];
  const interval=Math.max(1,Math.ceil(days/3000));
  const chartDays=new Set([...actions.keys(),...providerTotals.keys(),end]);
  for(let i=0;i<days;i+=interval)chartDays.add(shiftDay(first,i));
  for(const point of prices)if(point.day>=first&&point.day<=end&&/^(Manual|Imported close|Statement )/.test(point.source))chartDays.add(point.day);
  for(const day of [...chartDays].sort()){
    while(cursor<ordered.length&&ordered[cursor].day<=day){
      const {event:e,day:date}=ordered[cursor++];
      const positions=balances.get(e.account)??new Map<string,ReturnType<typeof D>>();
      for(const leg of e.legs)positions.set(leg.asset,(positions.get(leg.asset)||D(0)).plus(leg.quantity));
      balances.set(e.account,positions);
      if(e.rawKind==='holdings-snapshot'&&e.legs.length){unknownFlows++;continue;}
      if(e.transfer){
        if(inPortfolio(e.transfer.account))continue;
        const leg=e.legs.length===1?e.legs[0]:undefined;
        const rate=leg&&transactionPrice(leg.asset,date);
        const value=leg&&(rate?D(leg.quantity).mul(rate):e.valueEur!==null?
          D(e.valueEur).abs().mul(D(leg.quantity).isNegative()?-1:1):null);
        if(value)contributions.set(e.account,(contributions.get(e.account)??D(0)).plus(value));
        else unknownFlows++;
        continue;
      }
      if(e.kind==='DEPOSIT'||e.kind==='WITHDRAWAL'){
        const rate=transactionPrice('cash:'+e.currency,date);
        const value=e.valueEur!==null?D(e.valueEur).abs():rate?.mul(D(e.gross).abs());
        if(value)contributions.set(e.account,(contributions.get(e.account)??D(0)).plus(e.kind==='DEPOSIT'?value:value.neg()));
        else unknownFlows++;
      }else if(!e.transfer&&(e.kind==='TRANSFER_IN'||e.kind==='TRANSFER_OUT'))unknownFlows++;
    }
    const reportedToday=providerTotals.get(day);
    const accountValues=[...new Set([...balances.keys(),...periodAccounts])].filter(name=>periodAccounts.has(name)).map(name=>{
      const reported=reportedToday?.get(name)??intervals.get(name)?.find(span=>span.day<=day&&day<span.until)?.amount;
      const positions=balances.get(name);
      let value=D(0),priced=0,missing=0,carried=0;
      if(reported===undefined){
        for(const [key,qty] of positions??[]){
          if(qty.abs().lte('0.0000000001'))continue;
          const quote=price(key,day);
          if(quote===null||qty.lt(0)&&!key.startsWith('cash:')){missing++;continue;}
          value=value.plus(qty.mul(quote.price).toDecimalPlaces(2));priced++;
          if(quote.observedOn!==day)carried++;
        }
      }
      return {account:name,value:reported!==undefined?D(reported).toFixed(2):priced||positions?.size&&!missing?value.toFixed(2):null,
        contributions:(contributions.get(name)??D(0)).toFixed(2),missing,carried,reported:reported!==undefined};
    });
    const valued=accountValues.filter(item=>item.value!==null);
    const total=valued.reduce((sum,item)=>sum.plus(item.value!),D(0));
    const net=accountValues.reduce((sum,item)=>sum.plus(item.contributions),D(0));
    history.push({day,value:valued.length?total.toFixed(2):null,
      missing:accountValues.reduce((sum,item)=>sum+item.missing,0),
      carried:accountValues.reduce((sum,item)=>sum+item.carried,0),
      reportedAccounts:accountValues.filter(a=>a.reported).length,contributions:net.toFixed(2),unknownFlows,accounts:accountValues,actions:actions.get(day)??[]});
  }
  return history;
}

export function priceGrowth(points:PricePoint[],first:string,end:string){
  const range=points.filter(p=>p.day>=first&&p.day<=end).sort((a,b)=>a.day.localeCompare(b.day));
  const start=range[0],last=range.at(-1);
  if(!start||!last||start.day===last.day||D(start.price).lte(0))return null;
  return {start:start.day,end:last.day,percent:D(last.price).div(start.price).minus(1).mul(100).toFixed(2)};
}
