import {D} from './money';

export type ValuePoint={day:string;value:string|null;contributions:string;missing?:number;unknownFlows?:number};
type Decimal=ReturnType<typeof D>;

const dayMs=86_400_000;
const years=(from:string,to:string)=>(Date.parse(to)-Date.parse(from))/dayMs/365.25;
const complete=(point:ValuePoint)=>point.value!==null&&!point.missing;

/**
 * Time-weighted return chains the growth between valuation points and removes the effect of
 * deposits and withdrawals, so it compares periods fairly. Flows are assumed at the end of the day.
 */
export function timeWeightedReturn(points:ValuePoint[]){
  let growth=D(1),measured=0,skipped=0,start:string|null=null,end:string|null=null,hasGap=false;
  for(let index=1;index<points.length;index++){
    const before=points[index-1],after=points[index];
    if(!complete(before)||!complete(after)||(before.unknownFlows??0)!==(after.unknownFlows??0)||D(before.value!).lte(0)){skipped++;continue;}
    const flow=D(after.contributions).minus(before.contributions);
    const factor=D(after.value!).minus(flow).div(before.value!);
    if(factor.lt(0)){skipped++;continue;}
    if(end&&end!==before.day)hasGap=true;
    growth=growth.mul(factor);measured++;
    start??=before.day;end=after.day;
  }
  if(!measured||!start||!end)return null;
  const total=growth.minus(1);
  const span=years(start,end);
  return {percent:total.mul(100).toFixed(2),annualized:span>=1&&!hasGap?growth.pow(1/span).minus(1).mul(100).toFixed(2):null,
    start,end,measured,skipped};
}

/**
 * Money-weighted return is the internal rate of return of your own cash flows: the starting value and
 * each contribution go in, the final value comes out. It reflects when you added or withdrew money.
 */
export function moneyWeightedReturn(points:ValuePoint[]){
  const valued=points.filter(point=>point.value!==null);
  if(valued.length<2)return null;
  const first=valued[0],last=valued.at(-1)!;
  if(!complete(first)||!complete(last)||(first.unknownFlows??0)!==(last.unknownFlows??0)||years(first.day,last.day)<=0)return null;
  const flows:{t:number;amount:Decimal}[]=[{t:0,amount:D(first.value!).neg()}];
  let previous=D(first.contributions);
  for(const point of points){
    if(point.day<=first.day||point.day>last.day)continue;
    const change=D(point.contributions).minus(previous);
    previous=D(point.contributions);
    if(!change.isZero())flows.push({t:years(first.day,point.day),amount:change.neg()});
  }
  const endTime=years(first.day,last.day);
  const finalFlow=flows.at(-1);
  if(finalFlow?.t===endTime)finalFlow.amount=finalFlow.amount.plus(last.value!);
  else flows.push({t:endTime,amount:D(last.value!)});
  if(!flows.some(flow=>flow.amount.gt(0))||!flows.some(flow=>flow.amount.lt(0)))return null;
  const npv=(rate:number)=>flows.reduce((sum,flow)=>sum+flow.amount.toNumber()/Math.pow(1+rate,flow.t),0);
  // Bisection is slower than Newton's method but cannot diverge on irregular flows.
  let low=-0.9999,high=10;
  let lowValue=npv(low);
  const highValue=npv(high);
  if(!Number.isFinite(lowValue)||!Number.isFinite(highValue)||lowValue*highValue>0)return null;
  for(let step=0;step<200&&high-low>1e-10;step++){
    const middle=(low+high)/2,value=npv(middle);
    if(value*lowValue>0){low=middle;lowValue=value;}else high=middle;
  }
  const rate=(low+high)/2;
  return {annualized:(rate*100).toFixed(2),start:first.day,end:last.day};
}
