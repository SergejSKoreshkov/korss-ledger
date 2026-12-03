import {db} from './db';
import {D,taxDate,isFiat} from './money';
import {instrumentId,shiftDay} from './price-history';

async function read(url:string,headers?:Record<string,string>){
  const res=await fetch(url,{headers,signal:AbortSignal.timeout(20000)});
  if(!res.ok)throw Error('Provider HTTP '+res.status);
  return res.json();
}
export async function collectPrices(){
  const today=taxDate(new Date().toISOString());
  const yesterday=shiftDay(today,-1);
  const mappings=await db.assetSetting.findMany({orderBy:{key:'asc'}});
  const candidates=mappings.filter(m=>m.providerId&&['coingecko','alphavantage'].includes(m.provider));
  const jobs=new Map((await db.priceJob.findMany()).map(j=>[j.instrument,j]));
  const due=candidates.map(m=>({...m,instrument:instrumentId(m.key,m.provider,m.providerId)}))
    .filter(m=>Date.now()-(jobs.get(m.instrument)?.attemptedAt.getTime()||0)>86400000)
    .sort((a,b)=>(jobs.get(a.instrument)?.attemptedAt.getTime()||0)-(jobs.get(b.instrument)?.attemptedAt.getTime()||0));
  const stockKey=process.env.ALPHA_VANTAGE_API_KEY;
  const selected=[...due.filter(m=>m.provider==='coingecko').slice(0,4),...due.filter(m=>m.provider==='alphavantage'&&stockKey).slice(0,2)];
  let fx:Record<string,{USD:number}>|undefined;
  const persist=(instrument:string,day:string,price:string,source:string)=>db.priceObservation.upsert({
    where:{instrument_day:{instrument,day}},create:{instrument,day,priceEur:price,source},update:{priceEur:price,source}
  });
  for(const m of mappings.filter(m=>m.provider==='manual'&&m.manualPrice&&m.priceDate&&/^\d{4}-\d{2}-\d{2}$/.test(m.priceDate))){
    await persist(instrumentId(m.key,m.provider,null),m.priceDate!,m.manualPrice!.toString(),'Manual');
  }
  const currencyKeys=mappings.filter(m=>m.key.startsWith('cash:')&&m.key!=='cash:EUR'&&m.provider==='manual'&&!m.manualPrice&&isFiat(m.key.slice(5)));
  const fxJob='cash-reference-rates';
  if(currencyKeys.length&&Date.now()-(jobs.get(fxJob)?.attemptedAt.getTime()||0)>86400000){
    let error:string|null=null;
    try{
      const body=await read('https://api.frankfurter.dev/v1/'+shiftDay(today,-370)+'..'+yesterday+'?base=EUR&symbols='+currencyKeys.map(m=>m.key.slice(5)).join(','));
      for(const m of currencyKeys){
        const instrument=instrumentId(m.key,'manual',null);
        const series=Object.entries(body.rates||{}).flatMap(([day,rates])=>{
          const value=(rates as Record<string,number>)[m.key.slice(5)];
          return value>0?[persist(instrument,day,D(1).div(value).toFixed(),'ECB reference')]:[];
        });
        if(series.length)await db.$transaction(series);
      }
    }catch{error='Cash reference rates unavailable.';}
    const status={attemptedAt:new Date(),error};
    await db.priceJob.upsert({where:{instrument:fxJob},create:{instrument:fxJob,...status},update:status});
  }
  for(const m of selected){
    let error:string|null=null;
    try{
      const history=new Map<string,string>();
      if(m.provider==='coingecko'){
        const demo=process.env.COINGECKO_API_KEY;
        const body=await read('https://api.coingecko.com/api/v3/coins/'+encodeURIComponent(m.providerId!)+'/market_chart?vs_currency=eur&days=365',demo?{'x-cg-demo-api-key':demo}:undefined);
        for(const [timestamp,value] of body.prices||[]){
          const day=new Date(timestamp).toISOString().slice(0,10);
          if(day<=yesterday&&Number.isFinite(value)&&value>0)history.set(day,String(value));
        }
      }else{
        const query=new URLSearchParams({function:'TIME_SERIES_DAILY',symbol:m.providerId!,outputsize:'compact',apikey:stockKey!});
        const body=await read('https://www.alphavantage.co/query?'+query);
        const daily=body['Time Series (Daily)'];
        if(!daily)throw Error('Daily series unavailable or quota reached.');
        fx??=(await read('https://api.frankfurter.dev/v1/'+shiftDay(today,-180)+'..'+today+'?base=EUR&symbols=USD')).rates;
        for(const [day,row] of Object.entries(daily)){
          const value=Number((row as Record<string,string>)['4. close']);
          for(let offset=0;offset<=5&&day<=yesterday&&value>0;offset++){
            const rate=fx?.[shiftDay(day,-offset)]?.USD;
            if(rate&&rate>0){history.set(day,D(value).div(rate).toFixed());break;}
          }
        }
      }
      if(!history.size)throw Error('No usable price observations returned.');
      const source=m.provider==='coingecko'?'CoinGecko':'Alpha Vantage / ECB';
      await db.$transaction([...history].map(([day,price])=>persist(m.instrument,day,price,source)));
      const [day,price]=[...history].sort(([a],[b])=>b.localeCompare(a))[0];
      const data={assetKey:m.key,priceEur:price,asOf:new Date(day+'T12:00:00Z'),provider:source,fetchedAt:new Date()};
      await db.quote.upsert({where:{assetKey:m.key},create:data,update:data});
    }catch(e){error=e instanceof Error?e.message:'Collection failed';console.warn(m.key,error);}
    const status={attemptedAt:new Date(),error};
    await db.priceJob.upsert({where:{instrument:m.instrument},create:{instrument:m.instrument,...status},update:status});
  }
}
