import { db } from './db';
import { D, taxDate } from './money';
import type { Event } from './types';
async function json(url:string, headers:Record<string,string>={}) {
 const response=await fetch(url,{headers,signal:AbortSignal.timeout(15000),cache:'no-store'});
 if(!response.ok)throw new Error(`Market provider returned HTTP ${response.status}.`);
 return response.json();
}
export async function fetchStartOfDayFx(date:string,currency:string) {
 if(currency==='EUR')return {date,currency,unitsPerEur:'1',verified:true,source:'EUR'};
 const previous=new Date(date+'T00:00:00Z');previous.setUTCDate(previous.getUTCDate()-1);
 const previousDay=previous.toISOString().slice(0,10);
 const body=await json(`https://api.frankfurter.dev/v1/${previousDay}?base=EUR&symbols=${encodeURIComponent(currency)}`);
 const rate=body.rates?.[currency];if(typeof rate!=='number'||rate<=0)throw new Error(`No ECB-derived rate for ${currency} on ${date}.`);
 // The API returns the most recent published rate on/before the requested day.
 return {date,currency,unitsPerEur:String(rate),verified:true,source:`Frankfurter / ECB; published ${body.date}; retrieved ${new Date().toISOString()}`};
}
export async function syncFx(events:Event[],year:number) {
 const needs=new Map<string,{date:string;currency:string}>();
 for(const e of events) {
  const day=taxDate(e.date);if(Number(day.slice(0,4))>year)continue;
  if(e.currency!=='EUR'&&['BUY','SELL','DIVIDEND','DEPOSIT','WITHDRAWAL','REWARD','CASHBACK'].includes(e.kind))needs.set(`${day}|${e.currency}`,{date:day,currency:e.currency});
 }
 const existing=await db.fxRate.findMany();const missing=[...needs.values()].filter(n=>!existing.some(e=>e.date===n.date&&e.currency===n.currency&&e.verified));
 let saved=0;const errors:string[]=[];
 for(const item of missing.slice(0,40)) {
  try {const rate=await fetchStartOfDayFx(item.date,item.currency);await db.fxRate.upsert({where:{date_currency:item},create:rate,update:rate});saved++;}
  catch(e){errors.push(`${item.date} ${item.currency}: ${(e as Error).message}`);if(errors.length>=3)break;}
 }
 return {saved,remaining:Math.max(0,missing.length-saved),errors};
}
export async function refreshQuotes() {
 const mappings=await db.assetSetting.findMany({where:{provider:{not:'manual'}}});let saved=0;const errors:string[]=[];
 const gecko=mappings.filter(m=>m.provider==='coingecko'&&m.providerId);
 const fresh=await db.quote.findMany();const due=(key:string)=>!fresh.some(q=>q.assetKey===key&&Date.now()-q.fetchedAt.getTime()<60*60*1000);
 const ids=gecko.filter(g=>due(g.key));
 if(ids.length)try {
  const headers:Record<string,string>={};if(process.env.COINGECKO_API_KEY)headers['x-cg-demo-api-key']=process.env.COINGECKO_API_KEY;
  const result=await json(`https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids.map(g=>g.providerId).join(','))}&vs_currencies=eur&include_last_updated_at=true`,headers);
  for(const item of ids){const quote=result[item.providerId!];if(!quote||typeof quote.eur!=='number'){errors.push(`No quote for ${item.key}. Check its CoinGecko ID.`);continue;}
   const data={assetKey:item.key,priceEur:String(quote.eur),provider:'CoinGecko',asOf:new Date((quote.last_updated_at||Date.now()/1000)*1000),fetchedAt:new Date()};
   await db.quote.upsert({where:{assetKey:item.key},create:data,update:data});saved++;
  }
 }catch(e){errors.push((e as Error).message);}
 const stocks=mappings.filter(m=>m.provider==='alphavantage'&&m.providerId&&due(m.key)).slice(0,5);
 if(stocks.length&&!process.env.ALPHA_VANTAGE_API_KEY)errors.push('Set ALPHA_VANTAGE_API_KEY on the server to refresh stock quotes.');
 else for(const item of stocks)try {
  const result=await json(`https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(item.providerId!)}&apikey=${encodeURIComponent(process.env.ALPHA_VANTAGE_API_KEY!)}`);
  const quote=result['Global Quote'];if(!quote?.['05. price'])throw new Error('Quote unavailable or free API quota reached.');
  // Map only confirmed USD-listed symbols to this adapter; EU listings use a manual quote until a currency-aware provider is configured.
  const asOf=quote['07. latest trading day'];const fx=await fetchStartOfDayFx(taxDate(new Date().toISOString()),'USD');
  const data={assetKey:item.key,priceEur:D(quote['05. price']).div(fx.unitsPerEur).toFixed(),provider:'Alpha Vantage (USD listing)',asOf:new Date(asOf+'T21:00:00Z'),fetchedAt:new Date()};
  await db.quote.upsert({where:{assetKey:item.key},create:data,update:data});saved++;
 }catch(e){errors.push(`${item.key}: ${(e as Error).message}`);}
 return {saved,errors};
}
