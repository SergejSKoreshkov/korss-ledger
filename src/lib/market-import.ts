import {D} from './money';
import type {FxValue, Row, SourceRow} from './types';
import type {PricePoint} from './price-history';

const marketInstrument = /^(stock|fund|bond|metal|crypto):[A-Z0-9][A-Z0-9._=-]{0,29}$/;
const decimal = /^(?:\d+(?:\.\d+)?|\.\d+)$/;
const observationHeaders = ['instrument','date','close','currency'];

export function marketCsv(columns:string[][], filename:string):Row[]|null {
  const [header,...entries] = columns;
  const keys=header.map(field=>field.trim().toLowerCase());
  // A single-instrument CSV needs an explicit currency and instrument in its filename.
  const ticker=/^(stock|fund|bond|metal|crypto)-([A-Z0-9][A-Z0-9._=-]{0,29})-([A-Z]{3})\.csv$/i.exec(filename);
  const explicit=observationHeaders.every(key=>keys.includes(key));
  const history=keys.includes('date')&&keys.includes('close')&&keys.includes('open')&&keys.includes('high')&&keys.includes('low');
  if(!explicit&&!history)return null;
  if(history&&!explicit&&!ticker)throw Error('Name a single-instrument OHLC file like stock-TEST-USD.csv, or supply Instrument, Date, Close and Currency columns.');
  if(new Set(keys).size!==keys.length)throw Error('Price CSV headers must be unique.');
  if(!entries.length)throw Error('The price CSV has no observations.');
  const observations=new Map<string,Row>();
  for(const [index,entry] of entries.entries()){
    const get=(key:string)=>entry[keys.indexOf(key)]?.trim()??'';
    const instrument=explicit?get('instrument'):ticker![1]+':'+ticker![2];
    const separator=instrument.indexOf(':');
    const key=instrument.slice(0,separator).toLowerCase()+':'+instrument.slice(separator+1).toUpperCase();
    const day=get('date'), rawPrice=get('close').replace(',','.'), currency=(explicit?get('currency'):ticker![3]).toUpperCase();
    const timestamp=Date.parse(day+'T00:00:00Z');
    if(entry.length!==keys.length||!marketInstrument.test(key)||!/^[A-Z]{3}$/.test(currency)||
       !/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(timestamp)||new Date(timestamp).toISOString().slice(0,10)!==day||
       !decimal.test(rawPrice)||!D(rawPrice).gt(0)) {
      throw Error('Invalid price observation on CSV line '+(index+2)+'. Use Instrument (for example stock:TEST), Date, Close and Currency.');
    }
    const close=D(rawPrice).toFixed();
    const id=key+'|'+day;
    const existing=observations.get(id);
    if(existing&&(existing.Close!==close||existing.Currency!==currency))throw Error('Conflicting closing prices for '+key+' on '+day+'.');
    observations.set(id,{Instrument:key,Date:day,Close:close,Currency:currency});
  }
  return [...observations.values()];
}

export function importedPrices(rows:SourceRow[], rates:FxValue[], marketFx?:(key:string,day:string)=>ReturnType<typeof D>|null):PricePoint[] {
  const fx=new Map(rates.filter(rate=>rate.verified&&D(rate.unitsPerEur).gt(0)).map(rate=>[rate.date+'|'+rate.currency,rate.unitsPerEur]));
  const points=new Map<string,PricePoint>();
  for(const row of rows){
    if(row.format!=='market-prices')continue;
    const {Instrument:key,Date:day,Close:close,Currency:currency}=row.data;
    const rate=currency==='EUR'?'1':fx.get(day+'|'+currency);
    const eurPerUnit=rate?D(1).div(rate):marketFx?.('cash:'+currency,day);
    if(!eurPerUnit)continue;
    const point={key,day,price:D(close).mul(eurPerUnit).toFixed(),source:'Imported close'};
    points.set(key+'|'+day,point);
  }
  return [...points.values()];
}

export function cashPrices(rates:FxValue[]):PricePoint[] {
  return rates.filter(rate=>rate.verified&&rate.currency!=='EUR'&&D(rate.unitsPerEur).gt(0)).map(rate=>({
    key:'cash:'+rate.currency,day:rate.date,price:D(1).div(rate.unitsPerEur).toFixed(),source:'Verified FX'
  }));
}
