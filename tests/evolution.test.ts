import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evolution,priceGrowth} from '../src/lib/evolution';
import type {Event} from '../src/lib/types';

const event=(date:string,changes:Partial<Event>):Event=>({
  id:date,account:'main:revolut',date:date+'T12:00:00Z',kind:'BUY',description:'',
  symbol:'ABC',assetClass:'stock',quantity:'0',currency:'EUR',gross:'0',fee:'0',
  valueEur:null,legs:[],sourceIds:[],warnings:[],rawKind:'',...changes
});
test('replays deposits and positions separately, without borrowing future prices',()=>{
 const rows=[
  event('2026-01-01',{kind:'DEPOSIT',valueEur:'300',legs:[{asset:'cash:EUR',quantity:'300'}]}),
  event('2026-01-02',{legs:[{asset:'cash:EUR',quantity:'-100'},{asset:'stock:ABC',quantity:'1'}]}),
  event('2026-01-03',{account:'main:cdc-card',kind:'EXPENSE',legs:[{asset:'cash:EUR',quantity:'-20'}]})
 ];
 const prices=[{key:'stock:ABC',day:'2026-01-03',price:'120',source:'Alpha Vantage / ECB'}];
 const series=evolution(rows,prices,'2026-01-03',3,'');
 assert.deepEqual(series.map(p=>[p.value,p.missing,p.contributions]),[['300.00',0,'300.00'],['200.00',1,'300.00'],['320.00',0,'300.00']]);
});
test('growth reports the exact observed dates and requires two prices',()=>{
 const first={key:'crypto:ETH',day:'2026-01-05',price:'100',source:'CoinGecko'};
 const last={...first,day:'2026-01-07',price:'125'};
 assert.equal(priceGrowth([first,last],'2026-01-01','2026-01-06'),null);
 assert.deepEqual(priceGrowth([last,first],'2026-01-01','2026-01-08'),{start:first.day,end:last.day,percent:'25.00'});
});

test('keeps prior prices available as estimates and never backfills with a future close',()=>{
 const rows=[event('2026-01-01',{legs:[{asset:'stock:ABC',quantity:'2'}]})];
 const prices=[
  {key:'stock:ABC',day:'2026-01-02',price:'12',source:'Statement execution'},
  {key:'stock:ABC',day:'2026-01-12',price:'20',source:'Imported close'}
 ];
 const result=evolution(rows,prices,'2026-01-12',12,'');
 assert.deepEqual(result.map(p=>p.value),[null,...Array(10).fill('24.00'),'40.00']);
 assert.equal(result[9].carried,1);
 assert.equal(result[9].missing,0);
 assert.equal(result[11].carried,0);
});

test('applies provider totals only on their reporting date and retains other accounts and cash liabilities',()=>{
 const rows=[
  event('2026-01-01',{legs:[{asset:'stock:ABC',quantity:'2'},{asset:'cash:EUR',quantity:'-5'}]}),
  event('2026-01-01',{account:'main:cdc',legs:[{asset:'cash:EUR',quantity:'10'}]})
 ];
 const prices=[{key:'stock:ABC',day:'2026-01-01',price:'20',source:'Imported close'}];
 const reported=[{account:'main:revolut',day:'2026-01-02',amountEur:'100'}];
 const result=evolution(rows,prices,'2026-01-03',3,'',reported);
 assert.deepEqual(result.map(p=>p.value),['45.00','110.00','45.00']);
 assert.deepEqual(result.map(p=>p.reportedAccounts),[0,1,0]);
});
