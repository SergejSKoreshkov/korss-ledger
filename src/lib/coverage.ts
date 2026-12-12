import {shiftDay} from './price-history';

// Calendar gaps are candidates for provider retry, never invented prices.
export function priceCoverage(points:{day:string}[],start:string,end:string,continuous=false){
 const days=[...new Set(points.map(p=>p.day).filter(day=>day<=end))].sort();
 const gaps:{from:string;to:string}[]=[];
 const tolerance=continuous?1:7;
 let previous=shiftDay(start,-1);
 for(const day of days){
   if(day<start)continue;
   if(Date.parse(day)-Date.parse(previous)>tolerance*86400000)gaps.push({from:shiftDay(previous,1),to:shiftDay(day,-1)});
   previous=day;
 }
 if(Date.parse(end)-Date.parse(previous)>=tolerance*86400000)gaps.push({from:shiftDay(previous,1),to:end});
 return {first:days.at(0),last:days.at(-1),gaps};
}
