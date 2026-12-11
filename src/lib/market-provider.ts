import {D} from './money';
import {shiftDay} from './price-history';
import {cryptoPoints,euroRate,marketToday,yahooPoints,type MarketRequest} from './market-feeds';

const krakenPairs:Record<string,string>={bitcoin:'XBTEUR',ethereum:'ETHEUR',solana:'SOLEUR',ripple:'XRPEUR',litecoin:'LTCEUR',chainlink:'LINKEUR',dogecoin:'DOGEEUR',polkadot:'DOTEUR',cardano:'ADAEUR',tether:'USDTEUR','usd-coin':'USDCEUR','the-open-network':'TONEUR',near:'NEAREUR'};

async function krakenHistory(id:string,today:string,start:string){
 const pair=krakenPairs[id];
 if(!pair)throw Error('No fallback market feed');
 const data=await publicData('https://api.kraken.com/0/public/OHLC?pair='+pair+'&interval=1440&since='+Date.parse(start+'T00:00:00Z')/1000);
 const rows=Object.values(data.result??{}).find(Array.isArray) as unknown[][]|undefined;
 const prices=cryptoPoints((rows??[]).map(row=>[Number(row[0])*1000,Number(row[4])]),today).map(p=>({...p,source:'Kraken EUR daily'}));
 if(!prices.length)throw Error('No fallback crypto prices');
 return prices;
}

async function publicData(url:string,headers?:Record<string,string>){
 const response=await fetch(url,{headers,signal:AbortSignal.timeout(8500),next:{revalidate:1800}});
 if(!response.ok)throw Error('Market provider returned '+response.status);
 return response.json();
}
const cryptoTickers:Record<string,string>={bitcoin:'BTC-EUR',ethereum:'ETH-EUR',solana:'SOL-EUR','crypto-com-chain':'CRO-EUR',ripple:'XRP-EUR',
 litecoin:'LTC-EUR',chainlink:'LINK-EUR',dogecoin:'DOGE-EUR',polkadot:'DOT-EUR',cardano:'ADA-EUR',tether:'USDT-EUR','usd-coin':'USDC-EUR',
 'shiba-inu':'SHIB-EUR',near:'NEAR-EUR',celestia:'TIA-EUR',helium:'HNT-EUR',thorchain:'RUNE-EUR',cosmos:'ATOM-EUR',binancecoin:'BNB-EUR',algorand:'ALGO-EUR'};

async function yahooChart(symbol:string,start:string,today:string){
 const epoch=(day:string)=>Date.parse(day+'T00:00:00Z')/1000;
 const query='/v8/finance/chart/'+encodeURIComponent(symbol)+'?interval=1d&period1='+epoch(start)+'&period2='+epoch(shiftDay(today,1))+'&events=splits';
 const body=await publicData('https://query1.finance.yahoo.com'+query).catch(()=>publicData('https://query2.finance.yahoo.com'+query));
 return body.chart?.result?.[0]??{};
}
export async function fetchMarket(input:MarketRequest){
 const today=marketToday(), start=input.history==='all'&&input.start&&input.start<today?input.start:shiftDay(today,input.history==='all'?-3655:-370);
 if(input.provider==='coingecko'){
   const pro=process.env.COINGECKO_PRO_API_KEY;
   const demo=process.env.COINGECKO_DEMO_API_KEY;
   const base=pro?'https://pro-api.coingecko.com':'https://api.coingecko.com';
   const headers:Record<string,string>={};
   if(pro)headers['x-cg-pro-api-key']=pro;
   else if(demo)headers['x-cg-demo-api-key']=demo;
   const days=input.history==='all'&&pro?'max':'365';
   const primary=publicData(base+'/api/v3/coins/'+encodeURIComponent(input.symbol)+'/market_chart?vs_currency=eur&days='+days,headers)
     .then(data=>{
       const points=cryptoPoints(data.prices??[],today);
       if(!points.length)throw Error('No crypto prices');
       return points;
     }).catch(()=>krakenHistory(input.symbol,today,start)).catch(()=>[]);
   const ticker=cryptoTickers[input.symbol];
   const yahoo=()=>ticker?yahooChart(ticker,start,today).then(chart=>yahooPoints(chart,'EUR',{},today)).catch(()=>[]):[];
   const [recent,history]=await Promise.all([primary,input.history==='all'?yahoo():[]]);
   const fallback=!recent.length&&input.history!=='all'?await yahoo():history;
   const points=[...new Map([...fallback,...recent].filter(p=>p.day>=start).map(p=>[p.day,p])).values()].sort((a,b)=>a.day.localeCompare(b.day));
   if(!points.length)throw Error('No crypto prices');
   return points;
 }
 const fxPromise=input.currency==='EUR'?Promise.resolve({}):publicData('https://api.frankfurter.dev/v1/'+shiftDay(start,-7)+'..'+today+'?base=EUR').then(x=>x.rates??{});
 if(input.provider==='fx'){
   const fx=await fxPromise;
   const points=[...new Set([...Object.keys(fx),today])].filter(day=>day>=start).flatMap(day=>{
     const rate=euroRate(fx,input.currency,day);
     return rate?[{day,price:D(1).div(rate).toFixed(),source:'Frankfurter / ECB market FX'}]:[];
   });
   if(!points.length)throw Error('No FX rates for currency');
   return points;
 }
 const [chart,fx]=await Promise.all([yahooChart(input.symbol,start,today),fxPromise]);
 const points=yahooPoints(chart,input.currency,fx,today);
 if(!points.length)throw Error('No convertible closing prices');
 return points;
}

export async function fetchMarketIdentities(inputs:MarketRequest[]):Promise<(import('./market-identity').MarketIdentity|null)[]> {
 const crypto=inputs.filter(input=>input.provider==='coingecko').map(input=>input.symbol);
 const headers:Record<string,string>={};
 const pro=process.env.COINGECKO_PRO_API_KEY, demo=process.env.COINGECKO_DEMO_API_KEY;
 if(pro)headers['x-cg-pro-api-key']=pro;
 else if(demo)headers['x-cg-demo-api-key']=demo;
 const base=pro?'https://pro-api.coingecko.com':'https://api.coingecko.com';
 const coins:Promise<unknown>=crypto.length?publicData(base+'/api/v3/coins/markets?vs_currency=eur&ids='+encodeURIComponent([...new Set(crypto)].join(',')),headers).catch(()=>[]):Promise.resolve([]);
 return Promise.all(inputs.map(async input=>{
  if(input.provider==='coingecko'){
   const data=await coins;
   const coin=Array.isArray(data)?data.find(row=>row?.id===input.symbol):null;
   if(typeof coin?.name!=='string')return null;
   const image=typeof coin.image==='string'&&/^https:\/\/(?:assets|coin-images)\.coingecko\.com\//.test(coin.image)?coin.image:undefined;
   return {name:coin.name,image};
  }
  if(input.provider!=='yahoo')return null;
  try{
   const ticker=input.symbol.toUpperCase();
   const query='/v8/finance/chart/'+encodeURIComponent(ticker)+'?interval=1d&range=5d';
   const response=await publicData('https://query1.finance.yahoo.com'+query).catch(()=>publicData('https://query2.finance.yahoo.com'+query));
   const meta=response.chart?.result?.[0]?.meta;
   if(meta?.symbol?.toUpperCase()!==ticker)return null;
   const name=meta.longName||meta.shortName;
   if(typeof name!=='string'||!name.trim())return null;
   const image=meta.instrumentType==='EQUITY'&&meta.currency==='USD'&&/^[A-Z][A-Z0-9-]{0,14}$/.test(ticker)
    ?'https://images.financialmodelingprep.com/symbol/'+ticker+'.png':undefined;
   return {name,image};
  }catch{return null;}
 }));
}
