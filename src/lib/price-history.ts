import { D } from './money';

export const instrumentId=(key:string,provider:string,id:string|null)=>JSON.stringify([key,provider,id||'']);
export function shiftDay(day:string,delta:number){
  return new Date(Date.parse(day+'T00:00:00Z')+delta*86400000).toISOString().slice(0,10);
}
export type PricePoint={key:string;day:string;price:string;source:string};
export function priceLookup(points:PricePoint[]){
  const byKey=new Map<string,Map<string,PricePoint>>();
  for(const p of points){
    const series=byKey.get(p.key)||new Map<string,PricePoint>();
    series.set(p.day,p);byKey.set(p.key,series);
  }
  return (key:string,day:string)=>{
    if(key==='cash:EUR')return D(1);
    const series=byKey.get(key);
    if(!series)return null;
    for(let age=0;age<=4;age++){
      const point=series.get(shiftDay(day,-age));
      if(point&&(point.source==='CoinGecko'?age<=1:true))return D(point.price);
    }
    return null;
  };
}
