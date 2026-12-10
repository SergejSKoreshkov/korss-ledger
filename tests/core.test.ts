import test from 'node:test';
import assert from 'node:assert/strict';
import {parseStatement} from '../src/lib/parser';
import {normalize} from '../src/lib/normalize';
import {calculateYear,expenseSummary,positions} from '../src/lib/engine';
import {exportDk} from '../src/lib/vid';
import {XMLParser} from 'fast-xml-parser';
import type {Event} from '../src/lib/types';
const event=(x:Partial<Event>):Event=>({id:Math.random().toString(),account:'a',date:'2026-01-02T12:00:00Z',kind:'BUY',description:'test',symbol:'ABC',assetClass:'stock',quantity:'1',currency:'EUR',gross:'100',fee:'0',valueEur:'100',legs:[],sourceIds:[],warnings:[],rawKind:'test',...x});
const pair=(type:'stock'|'crypto',cost:string,proceeds:string,symbol=type)=>[event({symbol,assetClass:type,gross:cost}),event({symbol,assetClass:type,kind:'SELL',gross:proceeds,date:'2026-04-02T12:00:00Z'})];
test('crypto losses cannot reduce stock profits',()=>assert.equal(calculateYear([...pair('stock','100','200'),...pair('crypto','200','100')],2026,[]).capitalTax,'25.50'));
test('stock losses may reduce crypto profits',()=>assert.equal(calculateYear([...pair('stock','200','150'),...pair('crypto','100','200')],2026,[]).capitalTax,'12.75'));
test('prior-year losses are not carried forward',()=>{const old=pair('stock','200','100').map(e=>({...e,date:e.date.replace('2026','2025')}));assert.equal(calculateYear([...old,...pair('stock','100','200')],2026,[]).capitalTax,'25.50');});
test('rate changes at 2025',()=>assert.equal(calculateYear(pair('stock','100','200').map(e=>({...e,date:e.date.replace('2026','2024')})),2024,[]).capitalTax,'20.00'));
test('acquisition commissions included',()=>{const rows=pair('stock','100','200');rows[0].fee='2';assert.equal(calculateYear(rows,2026,[]).capitalTax,'24.99');});
test('missing FX blocks export instead of inventing cost',()=>{const r=calculateYear(pair('stock','100','200').map(e=>({...e,currency:'USD'})),2026,[]);assert.equal(r.exportReady,false);assert.ok(r.warnings.length);});
test('unknown external basis blocks export',()=>{const rows=pair('crypto','100','200');rows[0].kind='TRANSFER_IN';assert.equal(calculateYear(rows,2026,[]).exportReady,false);});
test('crypto swap carries original basis',()=>{const rows=[event({assetClass:'crypto',symbol:'BTC',gross:'100'}),event({kind:'SWAP',assetClass:'crypto',symbol:'BTC',legs:[{asset:'crypto:BTC',quantity:'-1'},{asset:'crypto:ETH',quantity:'2'}]}),event({kind:'SELL',assetClass:'crypto',symbol:'ETH',quantity:'1',gross:'80'})];const r=calculateYear(rows,2026,[]);assert.equal(r.lines[0].cost,'50');assert.equal(r.capitalTax,'7.65');});
test('investment account income only withdrawals exceeding contributions',()=>{const e=[event({kind:'DEPOSIT',gross:'100'}),event({kind:'WITHDRAWAL',gross:'130'})];const r=calculateYear(e,2026,[],[{account:'a',regime:'investment',effectiveOn:'2026-01-01',evidence:'confirmed',openingContributionEur:'0'}]);assert.equal(r.investmentTax,'7.65');});
test('quarter threshold is strictly over 1000',()=>{assert.equal(calculateYear(pair('stock','100','1100'),2026,[]).quarters[1].quarterlyRequired,false);assert.equal(calculateYear(pair('stock','100','1100.01'),2026,[]).quarters[1].quarterlyRequired,true);});
const csv='Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n2026-01-02 12:00:00,Rimi,EUR,-10,,,EUR,-10,-11,,\n';
test('same export produces stable IDs, different accounts remain distinct',()=>{const a=parseStatement('card_one.csv',Buffer.from(csv));const b=parseStatement('card_two.csv',Buffer.from(csv));assert.equal(a.rows[0].fingerprint,b.rows[0].fingerprint);assert.notEqual(a.rows[0].fingerprint,parseStatement('card_two.csv',Buffer.from(csv),'second').rows[0].fingerprint);});
test('identical occurrences within one statement retain multiplicity',()=>{const p=parseStatement('card_one.csv',Buffer.from(csv+csv.split('\n')[1]+'\n'));assert.equal(new Set(p.rows.map(r=>r.fingerprint)).size,2);});
test('card negative means expense, transfers are not spending',()=>{const e=normalize(parseStatement('card_x.csv',Buffer.from(csv)).rows);assert.equal(e[0].kind,'EXPENSE');assert.equal(expenseSummary(e,2026,{},[]).total,'10.00');});
test('XML external entity payload rejected',()=>assert.throws(()=>parseStatement('bad.xml',Buffer.from('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>'))));
test('tiny staking units preserved',()=>assert.equal(positions([event({legs:[{asset:'crypto:ETH',quantity:'0.000000000001'}]}),event({legs:[{asset:'crypto:ETH',quantity:'0.000000000101'}]})])[0].quantity,'0.000000000102'));
test('VID XML splits crypto, uses V, omits calculated tax and document id',()=>{const r=calculateYear([...pair('stock','100','200'),...pair('crypto','100','200')],2026,[]);const xml=exportDk(r,{personalCode:'00000000000',name:'A & B',email:'a@example.com',phone:'123'},null);const d=new XMLParser().parse(xml).DokDKv6;assert.equal(d.IenakumiTikaiVirtualasValutas.Tabula.R.IenVeids,'V');assert.equal(d.IenakumiIznemotVirtualasValutas.Tabula.R.IzdKapIegade,100);assert.equal(d.NodoklisKopa,undefined);assert.equal(d.Id,undefined);});

test('foreign card purchases and refunds reconcile in the stated wallet currency',()=>{
 const rows=parseStatement('card_fx.csv',Buffer.from(csv.split('\n')[0]+'\n'+
  '2026-01-02 12:00:00,Merchant,BYN,-40,EUR,-12,EUR,-12,-14,,\n'+
  '2026-01-03 12:00:00,Refund,BYN,20,EUR,6,EUR,6,7,,\n'+
  '2026-01-04 12:00:00,Card top-up,EUR,20,SOL,1,EUR,20,22,,\n')).rows;
 const events=normalize(rows);
 assert.deepEqual(events.map(e=>e.legs),[[{asset:'cash:EUR',quantity:'-12'}],[{asset:'cash:EUR',quantity:'6'}],[{asset:'cash:EUR',quantity:'20'}]]);
 assert.equal(expenseSummary(events,2026,{},[]).total,'6.00');
 assert.equal(positions(events)[0].warning,null);
});

test('ambiguous P&L remains linked evidence without duplicating a broker sale',()=>{
 const rows=normalize([
  ...[101,102].map((total,i)=>({format:'revolut-account' as const,scope:'main',line:i,fingerprint:'sale-'+i,data:{
   Date:'2026-03-01',Ticker:'XYZ',Type:'SELL - MARKET',Quantity:'1','Price per share':String(total),'Total Amount':String(total),Currency:'EUR'
  }})),
  {format:'revolut-pnl',scope:'main',line:9,fingerprint:'lot',data:{
   'Date sold':'2026-03-01','Date acquired':'2025-03-01',Symbol:'XYZ',_section:'sales',Currency:'EUR',Quantity:'2','Gross proceeds':'203','Cost basis':'150'
  }}
 ]);
 assert.equal(rows.length,2);
 assert.ok(rows.every(e=>e.sourceIds.includes('lot')&&e.warnings.some(w=>w.includes('multiple account transactions'))));
 assert.equal(calculateYear(rows,2026,[]).lines.length,2);
});

test('foreign stock basis uses acquisition-date FX and leaves unavailable proceeds blank',()=>{
 const [buy,sale]=pair('stock','100','100').map(event=>({...event,currency:'USD'}));
 const rates=[buy,sale].map((event,index)=>({date:event.date.slice(0,10),currency:'USD',unitsPerEur:String(index+1),source:'Verified test rate',verified:true}));
 const result=calculateYear([buy,sale],2026,rates);
 assert.equal(result.lines[0].cost,'100');
 assert.equal(result.lines[0].proceeds,'50');
 assert.equal(result.lines[0].gain,'-50');
 const missing=calculateYear([buy,sale],2026,rates.slice(0,1));
 assert.equal(missing.lines[0].gain,null);
 assert.equal(missing.exportReady,false);
});
