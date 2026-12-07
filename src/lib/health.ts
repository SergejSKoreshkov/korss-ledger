import {D} from './money';

type Position={key:string;account:string;value:string|null};
export type Concentration={key:string;percent:number};

/** Shares of positive priced value, largest first, grouped by a key such as account or currency. */
export function concentration(positions:Position[],groupOf:(position:Position)=>string):Concentration[]{
  const groups=new Map<string,ReturnType<typeof D>>();
  let total=D(0);
  for(const position of positions){
    if(position.value===null||D(position.value).lte(0))continue;
    const key=groupOf(position);
    groups.set(key,(groups.get(key)??D(0)).plus(position.value));
    total=total.plus(position.value);
  }
  if(total.isZero())return [];
  return [...groups].map(([key,value])=>({key,percent:value.mul(100).div(total).toNumber()})).sort((a,b)=>b.percent-a.percent||a.key.localeCompare(b.key));
}

/** Months the cash balance would cover at the average spending of the last full months that have data. */
export function emergencyFund(cashEur:number|null,monthlySpending:{month:string;amount:string}[],today:string,months=12){
  const current=today.slice(0,7);
  const recent=monthlySpending.filter(item=>item.month<current).sort((a,b)=>b.month.localeCompare(a.month)).slice(0,months);
  if(cashEur===null||!recent.length)return null;
  const average=recent.reduce((sum,item)=>sum.plus(item.amount),D(0)).div(recent.length);
  if(average.lte(0))return null;
  return {months:D(cashEur).div(average).toDecimalPlaces(1).toNumber(),averageMonthly:average.toFixed(2),basis:recent.length};
}

/** Spending per calendar month across all years: purchases less refunds, valued in EUR. */
export function monthlySpending(events:{kind:string;date:string;valueEur:string|null}[],dateOf:(date:string)=>string){
  const months=new Map<string,ReturnType<typeof D>>();
  for(const event of events){
    if((event.kind!=='EXPENSE'&&event.kind!=='REFUND')||event.valueEur===null)continue;
    const month=dateOf(event.date).slice(0,7);
    const amount=D(event.valueEur).abs().mul(event.kind==='REFUND'?-1:1);
    months.set(month,(months.get(month)??D(0)).plus(amount));
  }
  return [...months].map(([month,amount])=>({month,amount:amount.toFixed(2)})).sort((a,b)=>a.month.localeCompare(b.month));
}
