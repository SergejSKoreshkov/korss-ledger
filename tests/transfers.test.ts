import test from 'node:test';
import assert from 'node:assert/strict';
import {commitImport, emptyWorkspace, previewImport, state} from '../src/lib/vault-workspace';
import {workspaceActions} from '../src/lib/vault-operations';
import type {ClientVault} from '../src/lib/vault-client';
import {D, taxDate} from '../src/lib/money';

function fixture(){
  const workspace=emptyWorkspace();
  const api=workspaceActions({read:async operation=>operation(workspace),update:async operation=>operation(workspace)} as ClientVault);
  const add=(filename:string,lines:string[],header='Date,Account,Description,Amount,Currency,Kind,Reference\n')=>{
    const preview=previewImport(workspace,filename,new TextEncoder().encode(header+lines.join('\n')),'main',[]);
    commitImport(workspace,[preview.id]);
  };
  return {workspace,api,add};
}
const byAmount=(data:ReturnType<typeof state>,amount:string)=>data.events.find(event=>event.legs[0]?.quantity===amount)!;

// Every confirmed transfer must name both accounts and must never count as spending or income.
function assertTransferInvariant(data:ReturnType<typeof state>){
  const budget=new Set([...data.expenses.rows,...data.income.rows].map(row=>row.eventId));
  const byId=new Map(data.events.map(event=>[event.id,event]));
  for(const event of data.events){
    if(!event.transfer?.peerId)continue;
    const peer=byId.get(event.transfer.peerId)!;
    assert.equal(peer.transfer?.peerId,event.id,'pairs are symmetric');
    assert.notEqual(peer.account,event.account,'pairs join two accounts');
    assert.ok(!budget.has(event.id)&&!budget.has(peer.id),'paired transfers stay out of spending and income');
    if(event.legs[0].asset===peer.legs[0].asset)assert.ok(D(event.legs[0].quantity).plus(peer.legs[0].quantity).isZero(),'same-currency pairs sum to zero');
  }
}

test('flags an unmarked own-account top-up as a possible transfer and pairs it on confirmation',async()=>{
  const {workspace,api,add}=fixture();
  add('a.csv',['2026-03-01,Checking,To savings,-100,EUR,,REF-1001','2026-03-01,Savings,From checking,100,EUR,,REF-1002']);
  const before=state(workspace,2026);
  const out=byAmount(before,'-100'),into=byAmount(before,'100');
  const issue=before.transferReview.find(item=>item.eventId===out.id)!;
  assert.equal(issue.status,'possible');
  assert.equal(issue.candidates[0].eventId,into.id);
  await api('transfers/link?year=2026',{eventId:out.id,peerId:into.id});
  const after=state(workspace,2026);
  assert.equal(after.expenses.total,'0.00');
  assert.equal(after.income.total,'0.00');
  assert.deepEqual(after.transfers[out.id],{from:out.account,to:into.account});
  assert.equal(after.transferReview.length,0);
  assertTransferInvariant(after);
});

test('pairs identical repeated transfers between the same two accounts in date order',()=>{
  const {workspace,add}=fixture();
  add('b.csv',['2026-03-01,Checking,Own transfer,-50,EUR,transfer,AAA1','2026-03-01,Savings,Own transfer,50,EUR,transfer,BBB1',
    '2026-03-01,Checking,Own transfer,-50,EUR,transfer,CCC1','2026-03-01,Savings,Own transfer,50,EUR,transfer,DDD1']);
  const data=state(workspace,2026);
  assert.ok(data.events.every(event=>event.transfer?.peerId));
  assert.equal(data.transferReview.length,0);
  assertTransferInvariant(data);
});

test('a shared reference pairs a marked transfer with a plain incoming entry and across currencies',()=>{
  const {workspace,add}=fixture();
  add('c.csv',['2026-03-01,Checking,Own transfer,-70,EUR,transfer,REF-7001','2026-03-01,Savings,Incoming payment,70,EUR,,REF-7001',
    '2026-03-02,Checking,Own transfer,-100,EUR,transfer,REF-8001','2026-03-02,Dollar,Own transfer,108,USD,transfer,REF-8001']);
  const data=state(workspace,2026);
  assert.equal(data.income.total,'0.00');
  assert.ok(data.events.every(event=>event.transfer?.peerId));
  assertTransferInvariant(data);
});

test('references and identical amounts cannot override conflicting bank counterparties',()=>{
  const {workspace,add}=fixture();
  add('conflicts.csv',[
    '2026-03-01,Checking,To savings,-100,EUR,transfer,REF-1111,Savings',
    '2026-03-01,Dollar,From other account,7,USD,transfer,REF-1111,Other',
    '2026-03-02,Checking,To savings,-50,EUR,transfer,OUT-1111,Savings',
    '2026-03-02,Checking,To savings,-50,EUR,transfer,OUT-2222,Savings',
    '2026-03-02,Dollar,From other account,50,EUR,transfer,IN-1111,Other',
    '2026-03-02,Dollar,From other account,50,EUR,transfer,IN-2222,Other'
  ],'Date,Account,Description,Amount,Currency,Kind,Reference,Counterparty Account\n');
  const data=state(workspace,2026);
  assert.equal(data.transferReview.length,6);
  assert.ok(data.events.every(event=>!event.transfer?.peerId));
});

test('half-transfers are queued, and a chosen destination or "not a transfer" resolves them',async()=>{
  const {workspace,api,add}=fixture();
  add('d.csv',['2026-04-01,Checking,Top-up wallet,-40,EUR,transfer,REF-9001','2026-04-02,Checking,Card refund,25,EUR,transfer,REF-9002']);
  const before=state(workspace,2026);
  const out=byAmount(before,'-40'),into=byAmount(before,'25');
  assert.deepEqual(before.transferReview.map(item=>[item.eventId,item.status,item.missing]).sort(),
    [[out.id,'incomplete','destination'],[into.id,'incomplete','source']].sort());
  await api('transfers/target?year=2026',{eventId:out.id,account:'Cash wallet'});
  await api('transfers/dismiss?year=2026',{eventId:into.id});
  const after=state(workspace,2026);
  assert.deepEqual(after.transfers[out.id],{from:out.account,to:'Cash wallet'});
  assert.equal(after.income.total,'25.00');
  assert.equal(after.transferReview.length,0);
});

test('"Mark as transfer" can pair the other side directly',async()=>{
  const {workspace,api,add}=fixture();
  add('e.csv',['2026-05-01,Checking,Revolut top-up,-30,EUR,,REF-5001','2026-05-03,Savings,Deposit,30,EUR,,REF-5002']);
  const before=state(workspace,2026);
  const out=byAmount(before,'-30'),into=byAmount(before,'30');
  await api('category/transfer?year=2026',{eventId:out.id,peerId:into.id});
  const after=state(workspace,2026);
  assert.equal(after.expenses.total,'0.00');
  assert.equal(after.income.total,'0.00');
  assert.equal(taxDate(after.events.find(event=>event.id===into.id)!.date),'2026-05-03');
  assertTransferInvariant(after);
});
