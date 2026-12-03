import {D, assetKey} from './money';
import type {Event} from './types';

type Position = {key:string; account:string; value:string|null};
export type Grouping = 'instrument'|'account'|'class';

export function exposure(positions:Position[], grouping:Grouping) {
  const groups=new Map<string, ReturnType<typeof D>>();
  let total=D(0);
  for(const p of positions){
    if(p.value===null || D(p.value).lte(0)) continue;
    const group=grouping==='account'?p.account:grouping==='class'?p.key.split(':')[0]:p.key;
    groups.set(group,(groups.get(group)??D(0)).plus(p.value));
    total=total.plus(p.value);
  }
  return [...groups].map(([key,value])=>({
    key, value:value.toFixed(2), percent:value.mul(100).div(total).toNumber()
  })).sort((a,b)=>D(b.value).cmp(a.value)||a.key.localeCompare(b.key));
}
export function involves(event:Event,key:string){
  return event.legs.some(leg=>leg.asset===key) ||
    (Boolean(event.symbol)&&assetKey(event.assetClass,event.symbol)===key);
}
