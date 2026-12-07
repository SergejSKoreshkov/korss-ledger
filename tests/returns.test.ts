import test from 'node:test';
import assert from 'node:assert/strict';
import {moneyWeightedReturn,timeWeightedReturn} from '../src/lib/returns';
import {concentration,emergencyFund,monthlySpending} from '../src/lib/health';
import {evolution} from '../src/lib/evolution';
import type {Event} from '../src/lib/types';

const point=(day:string,value:string|null,contributions:string)=>({day,value,contributions});

test('time-weighted return without flows is simple growth',()=>{
  const result=timeWeightedReturn([point('2025-01-01','1000','1000'),point('2025-07-01','1100','1000')]);
  assert.equal(result?.percent,'10.00');
  assert.equal(result?.annualized,null);
});

test('time-weighted return ignores the size of a deposit',()=>{
  // +10% on 1000, then a 1000 deposit, then +10% on 2100.
  const result=timeWeightedReturn([point('2024-01-01','1000','1000'),point('2024-06-30','1100','1000'),
    point('2024-07-01','2100','2000'),point('2025-01-01','2310','2000')]);
  assert.equal(result?.percent,'21.00');
});

test('time-weighted return skips unpriced gaps and a zero starting value',()=>{
  const result=timeWeightedReturn([point('2024-01-01','0','0'),point('2024-01-02','500','500'),point('2024-02-01',null,'500'),
    point('2024-03-01','550','500'),point('2024-04-01','605','500')]);
  assert.equal(result?.percent,'10.00');
  assert.equal(result?.skipped,3);
  assert.equal(timeWeightedReturn([point('2024-01-01',null,'0')]),null);
});

test('money-weighted return weights the result by when money was added',()=>{
  const flat=moneyWeightedReturn([point('2024-01-01','1000','1000'),point('2025-01-01','1100','1000')]);
  assert.ok(Math.abs(Number(flat?.annualized)-10)<0.1);
  // A loss right after a large deposit hurts the money-weighted result more than the time-weighted one.
  const series=[point('2024-01-01','1000','1000'),point('2024-07-01','1200','1000'),point('2024-07-02','11200','11000'),point('2025-01-01','10080','11000')];
  const twr=Number(timeWeightedReturn(series)?.percent),mwr=Number(moneyWeightedReturn(series)?.annualized);
  assert.ok(twr>mwr,`expected TWR ${twr} above MWR ${mwr}`);
  assert.ok(mwr<0);
});

test('return calculators ignore incomplete observations and reject a money-weighted rate without capital',()=>{
  const first=point('2026-01-01','100','100');
  const second=point('2026-01-02','200','100');
  assert.equal(timeWeightedReturn([{...first,missing:1},second]),null);
  assert.equal(moneyWeightedReturn([{...first,missing:1},second]),null);
  assert.equal(timeWeightedReturn([first,{...second,unknownFlows:1}]),null);
  assert.equal(moneyWeightedReturn([first,{...second,unknownFlows:1}]),null);
  assert.equal(moneyWeightedReturn([point(first.day,'0','0'),point(second.day,'0','0')]),null);
  assert.equal(timeWeightedReturn([first,point(second.day,'0','100')])?.percent,'-100.00');
});

test('portfolio history records a transfer across the selected account boundary as funding',()=>{
  const initial:Event={id:'open',date:'2026-01-01',account:'portfolio',kind:'DEPOSIT',description:'Opening deposit',
    symbol:'EUR',assetClass:'cash',quantity:'100',currency:'EUR',gross:'100',fee:'0',valueEur:'100',
    legs:[{asset:'cash:EUR',quantity:'100'}],sourceIds:[],warnings:[],rawKind:'manual'};
  const incoming:Event={...initial,id:'in',date:'2026-01-02',kind:'INTERNAL',transfer:{peerId:'out',account:'wallet'}};
  const outgoing:Event={...incoming,id:'out',account:'wallet',legs:[{asset:'cash:EUR',quantity:'-100'}],
    transfer:{peerId:'in',account:'portfolio'}};
  const history=evolution([initial,incoming,outgoing],[],'2026-01-02',2,'portfolio');
  assert.deepEqual(history.map(({value,contributions})=>[value,contributions]),[['100.00','100.00'],['200.00','200.00']]);
  assert.equal(timeWeightedReturn(history)?.percent,'0.00');
  const combined=evolution([initial,incoming,outgoing],[],'2026-01-02',2,'',[],new Set(['portfolio','wallet']));
  assert.equal(combined.at(-1)?.contributions,'100.00');
});

test('health checks: concentration, monthly spending and emergency-fund months',()=>{
  const positions=[{key:'stock:AAA',account:'a',value:'600'},{key:'cash:USD',account:'b',value:'400'},{key:'stock:BBB',account:'a',value:null}];
  assert.deepEqual(concentration(positions,item=>item.account),[{key:'a',percent:60},{key:'b',percent:40}]);
  const months=monthlySpending([{kind:'EXPENSE',date:'2026-01-03',valueEur:'1000'},{kind:'REFUND',date:'2026-01-09',valueEur:'200'},
    {kind:'EXPENSE',date:'2026-02-01',valueEur:'1200'},{kind:'EXPENSE',date:'2026-03-01',valueEur:'5000'},{kind:'INCOME',date:'2026-02-01',valueEur:'9'}],day=>day);
  assert.deepEqual(months,[{month:'2026-01',amount:'800.00'},{month:'2026-02',amount:'1200.00'},{month:'2026-03',amount:'5000.00'}]);
  assert.deepEqual(emergencyFund(6000,months,'2026-03-15'),{months:6,averageMonthly:'1000.00',basis:2});
  assert.equal(emergencyFund(null,months,'2026-03-15'),null);
});
