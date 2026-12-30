import test from 'node:test';
import assert from 'node:assert/strict';
import {commitImport,defaultAccount,emptyWorkspace,previewImport,state,deleteImport} from '../src/lib/vault-workspace';
import {workspaceActions} from '../src/lib/vault-operations';
import type {ClientVault} from '../src/lib/vault-client';
import {hydrateWorkspace,persistWorkspace} from '../src/lib/vault-format';
import {bankAccountKey} from '../src/lib/normalize';
import {D} from '../src/lib/money';

const bank='Date,Account,Description,Amount,Currency,Kind,Reference,Counterparty Account\n';
const swed='Klienta konts;Ieraksta tips;Datums;Saņēmējs/Maksātājs;Informācija saņēmējam;Summa;Valūta;Debets/Kredīts;Arhīva kods;Maksājuma veids;\n';
const personal='Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance\n';
const broker='Date,Type,Ticker,Quantity,Price per share,Total Amount,Currency,FX Rate\n';
const A='LV00DEMO0000000000011',B='LV00DEMO0000000000022';
const vid=(iban:string)=>'<BankAccounts><AccountRecordResponseListStructure><AccountRecord><AccountNumber>'+iban+'</AccountNumber></AccountRecord></AccountRecordResponseListStructure></BankAccounts>';
function setup(){
 const w=emptyWorkspace();
 const api=workspaceActions({read:async fn=>fn(w),update:async fn=>fn(w)} as ClientVault);
 function add(content:string,scope='main'){
  const preview=previewImport(w,content.startsWith('<')?'accounts.xml':'bank.csv',new TextEncoder().encode(content),scope,[]);
  commitImport(w,[preview.id]);return preview.id;
 }
 return {w,api,add,read:()=>state(w,2026)};
}

function checkPairs(data:ReturnType<typeof state>,expected:number){
 const matched=data.events.filter(e=>e.transfer?.peerId);
 assert.equal(matched.length,expected*2);
 const budget=new Set([...data.income.rows,...data.expenses.rows].map(e=>e.eventId));
 for(const event of matched){
  const peer=data.events.find(e=>e.id===event.transfer!.peerId)!;
  assert.equal(peer.transfer?.peerId,event.id);
  assert.equal(event.transfer?.account,peer.account);
  assert.notEqual(peer.account,event.account);
  assert.deepEqual(data.transfers[event.id],data.transfers[peer.id]);
  assert.ok(!budget.has(event.id));
  if(event.legs[0].asset===peer.legs[0].asset)assert.ok(D(event.legs[0].quantity).plus(peer.legs[0].quantity).isZero());
 }
}

test('one known IBAN connects a unique receipt across years, scopes, import order and replay',()=>{
 const debit=bank+'2025-12-31,'+A+',Move,-125,EUR,,BANK-001,'+B+'\n';
 const credit=bank+'2026-01-02,'+B+',Received,125,EUR,,OTHER-002,\n';
 for(const reversed of [true,false]){
  const {w,add,read}=setup();
  const inputs=[debit,credit];if(reversed)inputs.reverse();
  for(const input of inputs)add(input,input===debit?'checking':'savings');
  checkPairs(read(),1);
  assert.equal(read().income.total,'0.00');
  assert.equal(state(w,2025).expenses.total,'0.00');
  checkPairs(state(hydrateWorkspace(persistWorkspace(w)),2026),1);
 }
});

test('a VID link resolves an IBAN to a tracked product without inventing a receipt',async()=>{
 const {w,add,api,read}=setup();
 add(vid(B));
 add(bank+'2026-01-03,'+A+',Payment,-40,EUR,,OUT-01,'+B+'\n');
 w.accounts.push(defaultAccount('Savings'));
 await api('account/vid',{id:read().vidAccounts[0].id,account:'Savings'});
 const first=read(),out=first.events[0];
 assert.equal(first.transfers[out.id]?.to,'Savings');
 assert.equal(first.events.length,1);
 assert.equal(first.transferReview.length,1);
 const id=add(bank+'2026-01-04,'+B+',Payment,40,EUR,,IN-01,\n');
 checkPairs(read(),1);
 deleteImport(w,id);
 assert.equal(read().transfers[out.id]?.to,'Savings');
 assert.equal(read().events.length,1);
});

test('an explicit account survives equal competing amounts and never selects a different account',()=>{
 const {add,read}=setup();
 add(bank+'2026-02-01,'+A+',Outgoing,-10,EUR,,REFA,'+B+'\n'+
  '2026-02-02,'+B+',Incoming,10,EUR,,REFB,\n2026-02-02,'+B+',Incoming,10,EUR,,REFC,\n'+
  '2026-02-01,Other,Other,10,EUR,transfer,REFA,\n');
 const data=read();checkPairs(data,0);
 const issue=data.transferReview.find(i=>i.description==='Outgoing')!;
 assert.equal(issue.candidates.length,2);
 assert.ok(issue.candidates.every(i=>i.account===bankAccountKey('main',B)));
});

test('rejecting a possible transfer persists when a matching statement arrives',async()=>{
 const {w,api,read,add}=setup();
 add(bank+'2026-02-01,One,Purchase,-10,EUR,,REF1,\n2026-02-01,Two,Gift,10,EUR,,REF2,\n');
 const id=read().transferReview[0].eventId;
 await api('transfers/dismiss',{eventId:id});
 add(bank+'2026-02-02,Third,Transfer,10,EUR,transfer,REF1,\n');
 const data=state(hydrateWorkspace(persistWorkspace(w)),2026);
 checkPairs(data,0);
 assert.equal(data.expenses.total,'10.00');
 assert.ok(data.transferReview.every(i=>!i.candidates.some(c=>c.eventId===id)));
});

test('card funding cannot bypass personal Revolut and attach directly to the brokerage',()=>{
 const {add,read}=setup();
 add(swed+A+';20;01.03.2026;Revolut**0111* Dublin;Card payment;50;EUR;D;991;CARD;\n');
 add(broker+'2026-03-01,CASH TOP-UP,,,,50,EUR,1\n');
 checkPairs(read(),0);
 add(personal+'Topup,Current,2026-03-01 11:00:00,2026-03-01 11:00:00,Top up by card,50,0,EUR,COMPLETED,50\n'+
  'Transfer,Current,2026-03-01 14:00:00,2026-03-01 14:00:00,To investment account,-50,0,EUR,COMPLETED,0\n');
 const data=read();checkPairs(data,2);
 assert.equal(data.investmentFunding.total,'50.00');
 assert.equal(data.investmentFunding.sources[0].account,data.events.find(e=>e.rawKind==='bank-revolut')!.account);
 assert.equal(data.expenses.total,'0.00');
});

test('fees, exchanges and explicitly conflicting accounts never populate pairing choices',()=>{
 const {read,add}=setup();
 add(bank+'2026-01-01,One,Purchase,-10,EUR,,0000,Third\n2026-01-01,Two,Own,10,EUR,transfer,0000,Fourth\n');
 add(personal+'Exchange,Current,2026-01-01 11:00:00,2026-01-01 11:00:00,Exchange,10,10,EUR,COMPLETED,0\n');
 checkPairs(read(),0);
 assert.ok(read().transferReview.every(item=>!item.candidates.length));
});

test('manual pair validation rejects different EUR amounts and reclassification clears a saved link',async()=>{
 const {api,read,add}=setup();
 add(bank+'2026-01-01,A,Purchase,-30,EUR,,A1,\n2026-01-01,B,Incoming,30,EUR,,B1,\n2026-01-01,B,Unrelated,31,EUR,,B2,\n');
 const get=(amount:string)=>read().events.find(e=>e.legs[0].quantity===amount)!.id;
 const eventId=get('-30');
 await assert.rejects(api('transfers/link',{eventId,peerId:get('31')}),/amount/i);
 await api('transfers/link',{eventId,peerId:get('30')});
 checkPairs(read(),1);
 await api('bank/classify',{eventId,kind:'EXPENSE'});
 checkPairs(read(),0);
 assert.equal(read().expenses.total,'30.00');
 assert.equal(read().income.total,'61.00');
});

test('placeholder references and unverified repeated amounts cannot suppress ordinary income',()=>{
 const {read,add}=setup();
 add(bank+'2026-01-01,One,Payment,-30,EUR,transfer,0000,\n2026-01-01,Two,Reimbursement,30,EUR,,0000,\n');
 checkPairs(read(),0);
 assert.equal(read().income.total,'30.00');
});

test('CAMT matches the shared end-to-end ID even though the two banks assign different local IDs',()=>{
 const {read,add}=setup();
 function xml(account:string,reference:string,direction:string,shared:string){
  return '<Document><BkToCstmrStmt><Stmt><Acct><Id><IBAN>'+account+'</IBAN></Id></Acct><Ntry><Amt Ccy="EUR">25</Amt>'+
   '<CdtDbtInd>'+direction+'</CdtDbtInd><BookgDt><Dt>2026-03-19</Dt></BookgDt><AcctSvcrRef>'+reference+'</AcctSvcrRef>'+
   '<NtryDtls><TxDtls><Refs><EndToEndId>'+shared+'</EndToEndId></Refs></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>';
 }
 add(xml(A,'OUT001','DBIT','NOTPROVIDED'));
 add(xml(B,'IN001','CRDT','NOTPROVIDED'));
 checkPairs(read(),0);
 add(xml(A,'OUT002','DBIT','PAYMENT-2026-00017'));
 add(xml(B,'IN002','CRDT','PAYMENT-2026-00017'));
 const data=read();checkPairs(data,1);
 assert.equal(data.expenses.total,'25.00');
 assert.equal(data.income.total,'25.00');
});

test('overlapping exports can improve account evidence without duplicating or renumbering a payment',()=>{
 const {read,add,w}=setup();
 const debit='2026-02-01,'+A+',Transfer,-8,EUR,,BANK-001,';
 add(bank+debit+'\n2026-02-01,'+B+',Credit,8,EUR,,BANK-002,\n');
 const original=read().events.map(e=>e.id);
 checkPairs(read(),0);
 add(bank+debit+B+'\n');
 assert.deepEqual(read().events.map(e=>e.id),original);
 checkPairs(read(),1);
 const id=add(bank+debit+'External\n');
 checkPairs(read(),0);
 assert.ok(read().events.some(e=>e.warnings.some(w=>w.includes('Overlapping statements'))));
 deleteImport(w,id);
 checkPairs(read(),1);
});

test('independent repeated transfers reconcile even when an unmatched credit exists in another month',()=>{
 const {read,add}=setup();
 add(bank+'2026-01-01,One,Own,-10,EUR,transfer,OUT1,\n2026-01-01,One,Own,-10,EUR,transfer,OUT2,\n'+
  '2026-01-01,Two,Own,10,EUR,transfer,IN-1,\n2026-01-01,Two,Own,10,EUR,transfer,IN-2,\n'+
  '2026-02-01,Two,Own,10,EUR,transfer,IN-3,\n');
 checkPairs(read(),2);
 assert.equal(read().transferReview.length,1);
});

test('ambiguous imported legs leave a manual pair intact until both are resolved',async()=>{
 const {read,api,add}=setup();
 const from=bankAccountKey('main',A);
 await api('daily',{date:'2026-02-01',account:from,destination:'Reserve',kind:'INTERNAL',amount:'7',description:'Moved cash'});
 add(bank+'2026-02-01,'+A+',Transfer,-7,EUR,transfer,OUT1,\n2026-02-01,'+A+',Transfer,-7,EUR,transfer,OUT2,\n');
 const data=read();
 assert.equal(data.events.filter(e=>e.rawKind==='manual').length,2);
 checkPairs(data,1);
 assert.equal(data.transferReview.length,2);
});

test('bank references never overrule a chosen exclusion or let a fee stand in for a deposit',async()=>{
 const {read,api,add}=setup();
 add(bank+'2026-02-01,Source,My debit,-12,EUR,transfer,ONE1,\n');
 const eventId=read().events[0].id;
 await api('transfers/dismiss',{eventId});
 add(bank+'2026-02-01,Reserve,Receipt,12,EUR,transfer,ONE1,\n');
 checkPairs(read(),0);
 assert.equal(read().expenses.total,'12.00');
 assert.equal(read().transferReview.length,1);
 assert.equal(read().transferReview[0].candidates.length,0);
});

test('cross-provider funding uses both directions of uniqueness and respects personal account scopes',()=>{
 const {add,read}=setup();
 add(broker+'2026-01-03,CASH TOP-UP,,,,15,EUR,1\n2026-01-06,CASH TOP-UP,,,,15,EUR,1\n');
 add(bank+'2026-01-02,Other,Revolut,-15,EUR,,LEFT,\n2026-01-04,Other,Revolut,-15,EUR,,BOTH,\n');
 checkPairs(read(),0);
 add(personal+'Transfer,Current,2026-01-06 14:00:00,2026-01-06 14:00:00,To investment account,-15,0,EUR,COMPLETED,0\n','second');
 checkPairs(read(),0);
});

test('two different blockchain IDs cannot be paired even for the same asset and quantity',async()=>{
 const {read,api,add,w}=setup();
 const raw='Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n'+
  '2026-01-04 10:00:00,Withdrawal,SOL,-1,,,EUR,100,,crypto_withdrawal,hash-one\n';

 const preview=previewImport(w,'crypto_wallet.csv',new TextEncoder().encode(raw),'main',[]);
 commitImport(w,[preview.id]);
 const ledger='Operation Date,Status,Currency Ticker,Operation Type,Operation Amount,Operation Fees,Operation Hash,Account Name\n'+
  '2026-01-04T10:10:00Z,Confirmed,SOL,IN,1,0,hash-two,Wallet\n';
 add(ledger);
 const eventId=read().events[0].id;
 const peerId=read().events[1].id;
 checkPairs(read(),0);
 assert.ok(read().transferReview.every(item=>!item.candidates.length));
 await assert.rejects(api('transfers/link',{eventId,peerId}),/transaction IDs/);
});

test('Krājrīks transfers match in both directions and never turn a contribution into spending',()=>{
 const {read,add}=setup();
 add(swed+A+';20;01.03.2026;;Iemaksa Krājrīkā;9,50;EUR;D;991;INB;\n'+
  A+';20;03.03.2026;;Izmaksa no Krājrīka;6,50;EUR;K;992;INB;\n');
 assert.equal(read().expenses.total,'0.00');
 assert.equal(read().transferGroups.length,2);
 add(swed+B+';20;01.03.2026;;Iemaksa Krājrīkā;9,50;EUR;K;887;INB;\n'+
  B+';20;03.03.2026;;Izmaksa no Krājrīka;6,50;EUR;D;888;INB;\n');
 checkPairs(read(),2);
 assert.equal(read().transferReview.length,0);
});

test('the card purchase date separates identical Revolut top-ups booked after a weekend',()=>{
 const {read,add}=setup();
 add(swed+[1,2].map(day=>A+';20;05.03.2026;Revolut**0111* Dublin;PIRKUMS 123456******4321 0'+day+'.03.2026 10.00 EUR;10;EUR;D;card'+day+';CARD;').join('\n'));
 add(personal+[1,2].map(day=>'Topup,Current,2026-03-0'+day+' 11:00:00,2026-03-0'+day+' 11:00:00,Top up by card,10,0,EUR,COMPLETED,'+(10*day)).join('\n'));
 const data=read();checkPairs(data,2);
 for(const out of data.events.filter(e=>e.rawKind==='bank-swedbank')){
  const peer=data.events.find(e=>e.id===out.transfer!.peerId)!;
  assert.equal(out.date.slice(0,10),'2026-03-05');
  assert.ok(out.description.includes(peer.date.slice(8,10)+'.03.2026'));
 }
});

test('a top-up with two indistinguishable destinations stays unpaired for approval',()=>{
 const {read,add}=setup();
 add(swed+A+';20;01.03.2026;Revolut**0111* Dublin;Card payment;20;EUR;D;card1;CARD;\n');
 for(const scope of ['first','second'])add(personal+'Topup,Current,2026-03-01 11:00:00,2026-03-01 11:00:00,Top up by card,20,0,EUR,COMPLETED,'+(scope==='first'?20:30)+'\n',scope);
 checkPairs(read(),0);
 assert.equal(read().transferReview.length,3);
 assert.equal(read().transferReview.find(issue=>issue.amount==='-20')!.candidates.length,2);
});

test('a saved card route waits for its own account despite an equal top-up on another account',async()=>{
 const {w,read,add,api}=setup();
 add(swed+A+';20;01.03.2026;Revolut**0111* Dublin;Card payment;20;EUR;D;card1;CARD;\n');
 const target=bankAccountKey('personal','REVOLUT-PERSONAL:personal:CURRENT');
 w.accounts.push(defaultAccount(target));
 await api('transfers/remember?year=2026',{id:read().transferGroups[0].id,account:target});
 add(personal+'Topup,Current,2026-03-01 11:00:00,2026-03-01 11:00:00,Top up by card,20,0,EUR,COMPLETED,80\n','other');
 checkPairs(read(),0);
 add(personal+'Topup,Current,2026-03-01 11:05:00,2026-03-01 11:05:00,Top up by card,20,0,EUR,COMPLETED,20\n','personal');
 const data=read();checkPairs(data,1);
 assert.equal(data.events.find(e=>e.rawKind==='bank-swedbank')?.transfer?.account,target);
 assert.equal(data.transferReview.length,1);
});

test('incompatible CAMT payment IDs prevent a false match even between reciprocal IBANs',()=>{
 const {read,add}=setup();
 function xml(account:string,other:string,debit:boolean,shared:string){
  const party=debit?'CdtrAcct':'DbtrAcct';
  return '<Document><BkToCstmrStmt><Stmt><Acct><Id><IBAN>'+account+'</IBAN></Id></Acct><Ntry><Amt Ccy="EUR">25</Amt>'+
   '<CdtDbtInd>'+(debit?'DBIT':'CRDT')+'</CdtDbtInd><BookgDt><Dt>2026-03-19</Dt></BookgDt>'+
   '<NtryDtls><TxDtls><Refs><EndToEndId>'+shared+'</EndToEndId></Refs>'+
   '<RltdPties><'+party+'><Id><IBAN>'+other+'</IBAN></Id></'+party+'></RltdPties></TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>';
 }
 add(xml(A,B,true,'PAYMENT-1'));
 add(xml(B,A,false,'PAYMENT-2'));
 checkPairs(read(),0);
 assert.equal(read().transferReview.length,2);
 assert.ok(read().transferReview.every(issue=>issue.expectedAccount&&!issue.candidates.length));
});
