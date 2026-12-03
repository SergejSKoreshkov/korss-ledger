import {D} from './money';
import {shiftDay} from './price-history';
import {cryptoPoints,euroRate,marketToday,yahooPoints,type MarketRequest} from './market-feeds';

const krakenPairs:Record<string,string>={bitcoin:'XBTEUR',ethereum:'ETHEUR',solana:'SOLEUR',ripple:'XRPEUR',litecoin:'LTCEUR',chainlink:'LINKEUR',dogecoin:'DOGEEUR',polkadot:'DOTEUR',cardano:'ADAEUR',tether:'USDTEUR','usd-coin':'USDCEUR'};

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
export async function fetchMarket(input:MarketRequest){
 const today=marketToday(), start=shiftDay(today,-370);
 if(input.provider==='coingecko'){
   const pro=process.env.COINGECKO_PRO_API_KEY;
   const demo=process.env.COINGECKO_DEMO_API_KEY;
   const base=pro?'https://pro-api.coingecko.com':'https://api.coingecko.com';
   const headers:Record<string,string>={};
   if(pro)headers['x-cg-pro-api-key']=pro;
   else if(demo)headers['x-cg-demo-api-key']=demo;
   try{
     const data=await publicData(base+'/api/v3/coins/'+encodeURIComponent(input.symbol)+'/market_chart?vs_currency=eur&days=365&interval=daily',headers);
     const points=cryptoPoints(data.prices??[],today);
     if(!points.length)throw Error('No crypto prices');
     return points;
   }catch{return krakenHistory(input.symbol,today,start);}
 }
 const fxPromise=input.currency==='EUR'?Promise.resolve({}):publicData('https://api.frankfurter.dev/v1/'+start+'..'+today+'?base=EUR').then(x=>x.rates??{});
 if(input.provider==='fx'){
   const fx=await fxPromise;
   const points=Object.keys(fx).concat(today).flatMap(day=>{
     const rate=euroRate(fx,input.currency,day);
     return rate?[{day,price:D(1).div(rate).toFixed(),source:'Frankfurter / ECB market FX'}]:[];
   });
   if(!points.length)throw Error('No FX rates for currency');
   return points;
 }
 const epoch=(day:string)=>Date.parse(day+'T00:00:00Z')/1000;
 const query='/v8/finance/chart/'+encodeURIComponent(input.symbol)+'?interval=1d&period1='+epoch(start)+'&period2='+epoch(shiftDay(today,1))+'&events=splits';
 const chart=publicData('https://query1.finance.yahoo.com'+query).catch(()=>publicData('https://query2.finance.yahoo.com'+query));
 const [body,fx]=await Promise.all([chart,fxPromise]);
 const points=yahooPoints(body.chart?.result?.[0]??{},input.currency,fx,today);
 if(!points.length)throw Error('No convertible closing prices');
 return points;
}
