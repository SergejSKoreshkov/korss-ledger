import {z} from 'zod';
import {D,taxDate} from './money';
import {shiftDay,type PricePoint} from './price-history';

export const marketRequest=z.strictObject({
 provider:z.enum(['yahoo','coingecko','fx']),
 symbol:z.string().regex(/^[A-Za-z0-9.^=-]{1,48}$/),
 currency:z.string().regex(/^[A-Z]{3}$/),
 history:z.literal('all').optional(),start:z.iso.date().min(10).optional()
});
export type MarketRequest=z.infer<typeof marketRequest>;
type Observation=Omit<PricePoint,'key'>;
type FxSeries=Record<string,Record<string,number>>;

export const cryptoIds:Record<string,string>={
 BARA:'capybara-nation',CORGIAI:'corgiai',FER:'ferro',FLR:'flare-networks',GRAM:'the-open-network',
 LION:'loaded-lions',LPT:'livepeer',PAXG:'pax-gold',TONIC:'tectonic',TRUMP:'official-trump',
 ADA:'cardano',ALGO:'algorand',ARB:'arbitrum',ATOM:'cosmos',AVAX:'avalanche-2',BNB:'binancecoin',BONK:'bonk',BTC:'bitcoin',CLOUD:'sanctum-2',CRO:'crypto-com-chain',
 DOGE:'dogecoin',DOT:'polkadot',ETH:'ethereum',FLOKI:'floki',HNT:'helium',IOT:'helium-iot',JTO:'jito-governance-token',JUP:'jupiter-exchange-solana',
 LINK:'chainlink',LTC:'litecoin',MOG:'mog-coin',NEAR:'near',NOT:'notcoin',PEPE:'pepe',PNUT:'peanut-the-squirrel',POL:'polygon-ecosystem-token',
 POPCAT:'popcat',PYTH:'pyth-network',RAY:'raydium',RENDER:'render-token',RNDR:'render-token',RUNE:'thorchain',SHIB:'shiba-inu',SOL:'solana',
 TIA:'celestia',TON:'the-open-network',UNI:'uniswap',USDC:'usd-coin',USDT:'tether',VNO:'veno-finance',VVS:'vvs-finance',WIF:'dogwifcoin',XRP:'ripple'
};
const european:Record<string,string>={BMW:'BMW.DE',E3G1:'E3G1.SG',MBG:'MBG.DE',P911:'P911.DE',VOW3:'VOW3.DE'};
export const isExchangeAsset=(kind:string)=>['stock','fund','bond','metal'].includes(kind);
export function resolveMarket(key:string, currencies:string[], override?:string|null):MarketRequest|null {
 const [kind,symbol]=key.split(':');
 if(!symbol)return null;
 if(kind==='cash')return symbol==='EUR'||!/^[A-Z]{3}$/.test(symbol)?null:{provider:'fx',symbol,currency:symbol};
 if(kind==='crypto'){
   const id=override||cryptoIds[symbol];
   return id&&/^[a-z0-9-]+$/.test(id)?{provider:'coingecko',symbol:id,currency:'EUR'}:null;
 }
 if(!isExchangeAsset(kind)||currencies.length!==1)return null;
 const [currency]=currencies;
 const ticker=override||(kind==='stock'&&european[symbol])||(symbol.includes('.')||kind==='stock'&&currency==='USD'?symbol:null);
 return ticker&&marketRequest.shape.symbol.safeParse(ticker).success?{provider:'yahoo',symbol:ticker,currency}:null;
}
const isPrice=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0;
const dateOnly=(ms:number)=>new Date(ms).toISOString().slice(0,10);

export function euroRate(rates:FxSeries,currency:string,day:string){
 if(currency==='EUR')return D(1);
 for(let i=0;i<8;i++){
   const rate=rates[shiftDay(day,-i)]?.[currency];
   if(isPrice(rate))return D(rate);
 }
 return null;
}
type Chart={events?:{splits?:Record<string,{date:number;numerator:number;denominator:number}>};timestamp?:number[];meta?:{currency?:string;exchangeTimezoneName?:string;regularMarketPrice?:number;regularMarketTime?:number};indicators?:{quote?:{close?:(number|null)[]}[]}};
export function yahooPoints(chart:Chart,currency:string,fx:FxSeries,today:string):Observation[]{
 if(chart.meta?.currency!==currency||!chart.meta.exchangeTimezoneName)throw Error('Unexpected quote currency or exchange');
 const dayAt=new Intl.DateTimeFormat('sv-SE',{timeZone:chart.meta.exchangeTimezoneName});
 const closes=chart.indicators?.quote?.[0]?.close??[];
 const points=new Map<string,Observation>();
 const splits=Object.values(chart.events?.splits??{}).filter(x=>isPrice(x.date)&&isPrice(x.numerator)&&isPrice(x.denominator));
 function add(seconds:number,value:unknown,source:string){
   if(!Number.isFinite(seconds)||!isPrice(value))return;
   const day=dayAt.format(seconds*1000),rate=euroRate(fx,currency,day);
   if(day>today||!rate)return;
   // Yahoo's historical close uses post-split shares. Replay uses shares outstanding on that date.
   const scale=splits.filter(split=>day<dayAt.format(split.date*1000)).reduce((factor,split)=>factor.mul(split.numerator).div(split.denominator),D(1));
   points.set(day,{day,price:D(value).mul(scale).div(rate).toFixed(),source});
 }
 chart.timestamp?.forEach((time,i)=>add(time,closes[i],'Yahoo Finance close'));
 const quoteTime=chart.meta.regularMarketTime;
 if(quoteTime&&dayAt.format(quoteTime*1000)===today)add(quoteTime,chart.meta.regularMarketPrice,'Yahoo Finance latest');
 return [...points.values()];
}
export function cryptoPoints(prices:number[][],today:string):Observation[]{
 const daily=new Map<string,Observation>();
 for(const [ms,value] of [...prices].sort((a,b)=>a[0]-b[0])){
   if(!Number.isFinite(ms)||!isPrice(value))continue;
   const day=dateOnly(ms);
   if(day<=today)daily.set(day,{day,price:D(value).toFixed(),source:'CoinGecko daily'});
 }
 return [...daily.values()];
}
export const marketToday=()=>taxDate(new Date().toISOString());
