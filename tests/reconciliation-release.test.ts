import {test} from 'node:test';
import assert from 'node:assert/strict';
import {commitImport,defaultAccount,emptyWorkspace,previewImport,state} from '../src/lib/vault-workspace';
import {persistWorkspace,hydrateWorkspace} from '../src/lib/vault-format';
import {portfolioHistory,workspaceActions} from '../src/lib/vault-operations';
import {priceCoverage} from '../src/lib/coverage';
import {compareGhostfolio} from '../src/lib/ghostfolio';
import {requestLedgerAi} from '../src/lib/category-ai-client';
import {taxDate} from '../src/lib/money';
import {runTool} from '../src/lib/mcp-tools';
import type {ClientVault} from '../src/lib/vault-client';

const header='Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance\n';
const line=(date:string,name:string,balance:number)=>'Card Payment,Current,'+date+','+date+','+name+',-10,0,EUR,COMPLETED,'+balance+'\n';
function fixture(){
 const w=emptyWorkspace();
 const vault={accountId:()=> 'synthetic',read:async op=>op(w),update:async op=>op(w)} as ClientVault;
 const add=(csv:string)=>{
  const batch=previewImport(w,'fixture.csv',new TextEncoder().encode(csv),'main',[]);
  commitImport(w,[batch.id]);
  return batch;
 };
 return {w,vault,add,api:workspaceActions(vault)};
}

test('replays dated EUR balances across ties, overlaps, late bookings and reloads without creating income',()=>{
 const first=line('2025-12-31 23:42:00','First',90);
 const second=line('2025-12-31 23:42:00','Second',80);
 for(const rows of [first+second,second+first]){
  const {w,add}=fixture();
  add(header+rows);
  add(header+rows+line('2026-01-03 14:31:00','Later',70)+line('2099-12-12 17:00:00','Future',60));
  for(const workspace of [w,hydrateWorkspace(JSON.parse(JSON.stringify(persistWorkspace(w))))]){
   const data=state(workspace,2025);
   const item=data.accountValues[0];
   assert.equal(item.amountEur,'70.00');
   assert.equal(taxDate(data.events[0].date),'2025-12-31');
   assert.equal(data.income.total,'0.00');
   assert.equal(data.expenses.total,'20.00');
   assert.deepEqual(portfolioHistory(workspace,item.account,4,'2026-01-03').history.map(p=>p.value),['80.00','80.00','80.00','70.00']);
   assert.equal(portfolioHistory(workspace,item.account,1).history[0].value,item.amountEur);
  }
 }
});

test('flags ambiguous simultaneous bookings and preserves offset-aware booking dates',()=>{
 const {w,add}=fixture();
 const t='2025-03-01 23:50:00Z';
 const batch=add(header+line(t,'One',90)+line(t,'Two',50));
 assert.match(String(batch.preview.warnings),/ambiguous/);
 assert.equal(taxDate(state(w,2025).events[0].date),'2025-03-02');
});

test('later cash statements supersede stale reports and zero remains a real balance in history',async()=>{
 const {w,add,api}=fixture();
 add(header+line('2025-03-02 12:00:00','One',0));
 const account=state(w,2025).accounts[0].account;
 await api('account/valuation',{account,recordedOn:'2025-01-01',amountEur:'123',source:'Reported'});
 assert.equal(state(w,2025).accountValues[0].amountEur,'0.00');
 assert.equal(portfolioHistory(w,account,1).history[0].value,'0.00');
});

test('new manual balances preserve previous observations and MCP distinguishes investments',async()=>{
 const {w,api}=fixture();
 for(const [recordedOn,amountEur] of [['2025-01-01','50'],['2025-01-03','60']]){
  await api('account/cash-balance',{account:w.accounts[0]?.account,displayName:'Cash',recordedOn,amountEur});
 }
 const account=w.accounts[0].account;
 assert.deepEqual(portfolioHistory(w,account,3,'2025-01-03').history.map(p=>p.value),['50.00','50.00','60.00']);
 w.accounts.push(defaultAccount('main:revolut'));
 w.accountValuations=[{account:'main:revolut',recordedOn:'2025-01-01',amountEur:'120',source:'Example'}];
 w.mcpPermissions=['portfolio_summary'];
 const summary=runTool(w,'portfolio_summary',{},()=>false) as Record<string,string>;
 assert.equal(summary.portfolioValue,'120.00');
 assert.equal(summary.totalAccountValue,'180.00');
 assert.equal(portfolioHistory(w,'',1).history[0].value,summary.portfolioValue);
});

test('disabled cloud AI and a replaced personal key block every outbound AI request',async t=>{
 const {w,vault}=fixture();
 const spy=t.mock.method(globalThis,'fetch',async()=>Response.json([]));
 for(const path of ['categories/ai','reviews/ai','transfers/ai','statements/ai','views/ai'] as const){
  w.categoryAiEnabled=false;
  await assert.rejects(requestLedgerAi(vault,path,{}),/Enable cloud AI/);
  w.categoryAiEnabled=true;
  await assert.rejects(requestLedgerAi(vault,path,{},'obsolete'),/current key/);
 }
 assert.equal(spy.mock.callCount(),0);
});

test('market coverage distinguishes observed dates from requests and detects internal holes',()=>{
 const result=priceCoverage([{day:'2025-02-01'},{day:'2025-02-03'}],'2025-01-01','2025-02-05',true);
 assert.equal(result.first,'2025-02-01');
 assert.equal(result.gaps.length,3);
 assert.deepEqual(result.gaps[1],{from:'2025-02-02',to:'2025-02-02'});
});

test('Ghostfolio differences are read-only and missing accounts remain separate',()=>{
 const {w,add}=fixture();
 add('Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n2025-01-01,ABC,BUY,2,20,40,EUR,1\n');
 const before=JSON.stringify(w);
 const comparison=compareGhostfolio({accounts:[{id:'a',name:'Revolut Investments'},{id:'b',name:'Other'}],
  activities:[{accountId:'a',symbol:'ABC',quantity:3,type:'BUY'}]},state(w,2025));
 assert.equal(comparison[0].differences[0].actual,'2');
 assert.equal(comparison[1].account,null);
 assert.equal(JSON.stringify(w),before);
});

test('transfer rule MCP writes require permission and approval and can be reversed',async()=>{
 const {w,add}=fixture();
 add(header+line('2025-03-02 12:00:00','Top up',35).replace('Card Payment','Topup').replace(',-10,',',10,'));
 w.accounts.push(defaultAccount('Checking'));
 const group=state(w,2025).transferGroups[0];
 const input={year:2025,groupId:group.id,account:'Checking'};
 assert.throws(()=>runTool(w,'remember_transfer_group',input,()=>true),/Permission/);
 w.mcpPermissions=['remember_transfer_group','remove_transfer_rule'];
 await assert.rejects(Promise.resolve(runTool(w,'remember_transfer_group',input,()=>false)),/declined/);
 assert.equal(w.transferRules,undefined);
 await runTool(w,'remember_transfer_group',input,()=>true);
 assert.equal(state(w,2025).transferReview.length,0);
 await runTool(w,'remove_transfer_rule',{id:group.key},()=>true);
 assert.equal(state(w,2025).transferReview.length,1);
});

test('built-in profiles reject oversized CSVs before staging an unreplayable import',()=>{
 const workspace=emptyWorkspace();
 const bytes=new TextEncoder().encode(header+line('2026-03-02 12:00:00','Demo',100).repeat(25000));
 assert.throws(()=>previewImport(workspace,'demo.csv',bytes,'main',[]),/Split the export/);
 assert.equal(workspace.imports.length,0);
});
