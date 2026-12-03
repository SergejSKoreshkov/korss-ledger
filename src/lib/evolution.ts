import {D,taxDate} from './money';
import {priceLookup,shiftDay,type PricePoint} from './price-history';
import type {Event} from './types';

export function evolution(events:Event[],prices:PricePoint[],end:string,days:number,account:string){
  const first=shiftDay(end,1-days);
  // Only investment accounts belong in this view. Card spending and everyday accounts have a separate cash-flow view.
  const ordered=events.filter(e=>(account?e.account===account:/:(revolut|cdc)$/.test(e.account)))
    .map(e=>({event:e,day:taxDate(e.date)})).sort((a,b)=>a.day.localeCompare(b.day));
  const price=priceLookup(prices), balances=new Map<string,ReturnType<typeof D>>();
  let cursor=0,net=D(0),unknownFlows=0;
  const history=[];
  for(let i=0;i<days;i++){
    const day=shiftDay(first,i);
    while(cursor<ordered.length&&ordered[cursor].day<=day){
      const {event:e,day:date}=ordered[cursor++];
      for(const leg of e.legs)balances.set(leg.asset,(balances.get(leg.asset)||D(0)).plus(leg.quantity));
      if(e.kind==='DEPOSIT'||e.kind==='WITHDRAWAL'){
        const rate=price('cash:'+e.currency,date);
        const value=e.valueEur!==null?D(e.valueEur).abs():rate?.mul(D(e.gross).abs());
        if(value)net=net.plus(e.kind==='DEPOSIT'?value:value.neg());else unknownFlows++;
      }else if(e.kind==='TRANSFER_IN'||e.kind==='TRANSFER_OUT')unknownFlows++;
    }
    let value=D(0), priced=0, missing=0;
    for(const [key,qty] of balances){
      if(qty.isZero())continue;
      const quote=price(key,day);
      if(quote===null||qty.lt(0)){missing++;continue;}
      value=value.plus(qty.mul(quote));priced++;
    }
    history.push({day,value:priced?value.toFixed(2):null,missing,contributions:net.toFixed(2),unknownFlows});
  }
  return history;
}

export function priceGrowth(points:PricePoint[],first:string,end:string){
  const range=points.filter(p=>p.day>=first&&p.day<=end).sort((a,b)=>a.day.localeCompare(b.day));
  const start=range[0],last=range.at(-1);
  if(!start||!last||start.day===last.day||D(start.price).lte(0))return null;
  return {start:start.day,end:last.day,percent:D(last.price).div(start.price).minus(1).mul(100).toFixed(2)};
}
