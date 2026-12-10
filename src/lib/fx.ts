import {D} from './money';
import {priceLookup,type PricePoint} from './price-history';
import type {FxValue} from './types';

export function fxLookup(rates: FxValue[], marketPoints: PricePoint[] = []) {
 const saved = new Map(rates.filter(rate=>D(rate.unitsPerEur).gt(0)).map(rate=>[rate.date+'|'+rate.currency,rate]));
 const market = priceLookup(marketPoints.filter(point=>point.source==='Frankfurter / ECB market FX'));
 return (day: string,currency: string) => {
  if(currency==='EUR')return {eurPerUnit:D(1),verified:true,source:'EUR'};
  const rate=saved.get(day+'|'+currency);
  if(rate?.verified)return {eurPerUnit:D(1).div(rate.unitsPerEur),verified:true,source:rate.source};
  const estimated=market('cash:'+currency,day);
  if(estimated?.gt(0))return {eurPerUnit:estimated,verified:false,source:'Frankfurter / ECB market FX'};
  return rate?{eurPerUnit:D(1).div(rate.unitsPerEur),verified:false,source:rate.source}:null;
 };
}
export type FxLookup = ReturnType<typeof fxLookup>;
