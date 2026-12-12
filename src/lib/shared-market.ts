import type {SharedMarketSeries} from '@prisma/client';
import {priceCoverage} from './coverage';
import {db} from './db';
import {marketRequest, marketToday, resolveMarket, type MarketRequest} from './market-feeds';
import {fetchMarket} from './market-provider';
import {shiftDay, type PricePoint} from './price-history';

type Identity = Pick<MarketRequest,'provider'|'symbol'|'currency'>;
type Observation = Omit<PricePoint,'key'>;
type MarketResult = {points:Observation[]; fetchedAt?:string; historyStart?:string; pending?:boolean; unavailable?:boolean};
const hour = 3600_000;
const day = 24 * hour;

function identity(input:MarketRequest): Identity {
  const symbol=input.provider==='fx'?input.currency:input.provider==='coingecko'?input.symbol.toLowerCase():input.symbol.toUpperCase();
  return {provider:input.provider,symbol,currency:input.provider==='coingecko'?'EUR':input.currency};
}

function requestedStart(input:MarketRequest,today:string) {
  if(input.history!=='all')return shiftDay(today,-370);
  const start=input.start && input.start<=today ? input.start : shiftDay(today,-3655);
  // A shared backfill uses a calendar year boundary instead of a trade date.
  return start.slice(0,4)+'-01-01';
}

function observations(row:SharedMarketSeries) {
  return row.points as Observation[];
}

async function refresh(row:SharedMarketSeries,now:Date,fetchPrices:typeof fetchMarket) {
  const key=identity(marketRequest.parse({provider:row.provider,symbol:row.symbol,currency:row.currency}));
  const leaseUntil=new Date(+now+3*60_000);
  const claimed=await db.sharedMarketSeries.updateMany({
    where:{...key,nextRun:{lte:now},OR:[{leaseUntil:null},{leaseUntil:{lte:now}}]},
    data:{leaseUntil}
  });
  if(!claimed.count)return null;
  try {
    const current=await db.sharedMarketSeries.findUniqueOrThrow({where:{provider_symbol_currency:key}});
    const recentStart=shiftDay(marketToday(),-370);
    const needsBackfill=!current.fetchedFrom||
      !current.historyAt||+now-+current.historyAt>=7*day;
    const start=needsBackfill?current.requestedFrom:recentStart;
    const request=start<recentStart?{...key,history:'all' as const,start}:key;
    const points=await fetchPrices(request);
    if(!points.length)throw Error('Empty market series');
    const merged=new Map(observations(current).map(point=>[point.day,point]));
    for(const point of points)merged.set(point.day,point);
    const updatedAt=new Date();
    const sorted=[...merged.values()].sort((a,b)=>a.day.localeCompare(b.day));
    const coverage=priceCoverage(sorted,current.requestedFrom,marketToday(),key.provider==='coingecko');
    const result=await db.sharedMarketSeries.updateMany({
      where:{...key,leaseUntil,requestedFrom:current.requestedFrom},
      data:{
        points:sorted,fetchedFrom:coverage.first,
        updatedAt,nextRun:new Date(+updatedAt+22*hour),failures:0,leaseUntil:null,
        ...(needsBackfill?{historyAt:updatedAt}:{})
      }
    });
    if(!result.count){
      await db.sharedMarketSeries.updateMany({where:{...key,leaseUntil},data:{leaseUntil:null}});
      return null;
    }
    return true;
  }catch{
    await db.sharedMarketSeries.updateMany({
      where:{...key,leaseUntil,requestedFrom:row.requestedFrom},
      data:{leaseUntil:null,failures:{increment:1},nextRun:new Date(+now+Math.min(7*day,hour*2**Math.min(row.failures,8)))}
    });
    await db.sharedMarketSeries.updateMany({where:{...key,leaseUntil},data:{leaseUntil:null}});
    return false;
  }
}

export async function sharedMarket(input:MarketRequest,enroll:boolean,allowEnrollment:()=>Promise<boolean>,fetchPrices=fetchMarket):Promise<MarketResult> {
  const key=identity(input);
  const where={provider_symbol_currency:key};
  const today=marketToday();
  const start=requestedStart(input,today);
  const now=new Date();
  let row=await db.sharedMarketSeries.findUnique({where});
  if(enroll&&(!row||row.requestedFrom>start)){
    if(!await allowEnrollment())return {points:[],unavailable:true};
    await db.sharedMarketSeries.createMany({data:[{...key,requestedFrom:start,nextRun:now}],skipDuplicates:true});
    await db.sharedMarketSeries.updateMany({where:{...key,requestedFrom:{gt:start}},data:{requestedFrom:start,nextRun:now,historyAt:null}});
    row=await db.sharedMarketSeries.findUniqueOrThrow({where});
  }
  if(enroll&&row&&row.nextRun<=now){
    await refresh(row,now,fetchPrices);
    row=await db.sharedMarketSeries.findUniqueOrThrow({where});
  }
  const pending=enroll&&!!row&&(!row.historyAt||!row.fetchedFrom||!!row.leaseUntil);
  const fresh=row?.updatedAt&&+now-+row.updatedAt<30*60_000;
  const from=input.start??start;
  const direct=!enroll&&(!row||!fresh||row.requestedFrom>start);
  const points=direct?await fetchPrices(input):row?observations(row).filter(point=>point.day>=start):[];
  const coverage=priceCoverage(points,from,today,input.provider==='coingecko');
  return {
    points,fetchedAt:direct?new Date().toISOString():row?.updatedAt?.toISOString(),
    historyStart:coverage.first,pending,unavailable:!direct&&!!row?.failures
  };
}

const catalog=[
  ...['USD','GBP','CHF','JPY','CAD','AUD','SEK','NOK','DKK','PLN'].map(currency=>resolveMarket('cash:'+currency,[])!),
  ...['BTC','ETH','SOL','XRP','CRO'].map(symbol=>resolveMarket('crypto:'+symbol,[])!),
  ...['AAPL','MSFT','NVDA','TSLA','SPY'].map(symbol=>resolveMarket('stock:'+symbol,['USD'])!),
  ...['GLD','SLV','BND'].map(symbol=>resolveMarket('fund:'+symbol,['USD'],symbol)!)
];

export async function refreshSharedMarkets(fetchPrices=fetchMarket){
  const now=new Date();
  await db.sharedMarketSeries.createMany({
    data:catalog.map(input=>({...identity(input),requestedFrom:shiftDay(marketToday(),-370),nextRun:now})),
    skipDuplicates:true
  });
  const due=await db.sharedMarketSeries.findMany({
    where:{nextRun:{lte:now},OR:[{leaseUntil:null},{leaseUntil:{lte:now}}]},
    orderBy:[{nextRun:'asc'},{symbol:'asc'}],take:500,select:{provider:true,symbol:true,currency:true}
  });
  let updated=0,failed=0;
  const deadline=+now+30_000;
  for(let offset=0;offset<due.length&&Date.now()<deadline;offset+=12){
    await Promise.all(due.slice(offset,offset+12).map(async key=>{
      const row=await db.sharedMarketSeries.findUnique({where:{provider_symbol_currency:key}});
      if(!row)return;
      const result=await refresh(row,new Date(),fetchPrices);
      if(result===true)updated++;
      if(result===false)failed++;
    }));
  }
  const remaining=await db.sharedMarketSeries.count({where:{nextRun:{lte:new Date()}}});
  if(remaining||failed)console.warn('Market refresh backlog',{remaining,updated,failed});
  return {updated,failed,due:due.length,remaining};
}
