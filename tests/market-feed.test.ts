import test from 'node:test';
import assert from 'node:assert/strict';
import {cryptoPoints,resolveMarket,yahooPoints} from '../src/lib/market-feeds';

test('resolve exchange-qualified stocks and coin IDs without treating ambiguous stock currency as USD',()=>{
 assert.deepEqual(resolveMarket('stock:P911',['EUR']),{provider:'yahoo',symbol:'P911.DE',currency:'EUR'});
 assert.deepEqual(resolveMarket('crypto:CRO',[]),{provider:'coingecko',symbol:'crypto-com-chain',currency:'EUR'});
 assert.equal(resolveMarket('stock:ABC',['USD','EUR']),null);
 assert.equal(resolveMarket('crypto:UNMAPPED',[]),null);
});
test('daily stock marks use original closes, exchange dates and FX with no future rate',()=>{
 const timestamp=[Date.parse('2026-03-06T15:00:00Z')/1000,Date.parse('2026-03-09T15:00:00Z')/1000];
 const chart={timestamp,meta:{currency:'USD',exchangeTimezoneName:'America/New_York',regularMarketPrice:120,regularMarketTime:timestamp[1]},indicators:{quote:[{close:[110,118]}]}};
 assert.deepEqual(yahooPoints(chart,'USD',{'2026-03-06':{USD:1.1},'2026-03-10':{USD:10}},'2026-03-09').map(p=>[p.day,Number(Number(p.price).toFixed(4)),p.source]),[
  ['2026-03-06',100,'Yahoo Finance close'],['2026-03-09',109.0909,'Yahoo Finance latest']
 ]);
 assert.throws(()=>yahooPoints(chart,'EUR',{},'2026-03-09'),/currency/);
});
test('crypto daily history retains the latest observation per UTC date',()=>{
 const at=(value:string)=>Date.parse(value+'Z');
 assert.deepEqual(cryptoPoints([[at('2026-03-01T10:00:00'),4],[at('2026-03-01T08:00:00'),3],[at('2026-03-02T10:00:00'),5]],'2026-03-01'),[
  {day:'2026-03-01',price:'4',source:'CoinGecko daily'}
 ]);
});

test('historical positions are valued in shares outstanding before a split',()=>{
 const old=Date.parse('2026-03-06T15:00:00Z')/1000;
 const split=Date.parse('2026-03-09T15:00:00Z')/1000;
 const points=yahooPoints({timestamp:[old,split],meta:{currency:'EUR',exchangeTimezoneName:'Europe/Berlin'},
  events:{splits:{[split]:{date:split,numerator:4,denominator:1}}},indicators:{quote:[{close:[25,26]}]}},'EUR',{},'2026-03-09');
 assert.deepEqual(points.map(p=>p.price),['100','26']);
});
