import test from 'node:test';
import assert from 'node:assert/strict';
import {commitImport,defaultAccount,emptyWorkspace,previewImport,state} from '../src/lib/vault-workspace';
import {definitions,listTools,runTool,writesTool} from '../src/lib/mcp-tools';
import {hydrateWorkspace,persistWorkspace} from '../src/lib/vault-format';
import {executeMcpTool} from '../src/lib/mcp-client-execution';
import {bankAccountKey} from '../src/lib/normalize';
import {taxDate} from '../src/lib/money';
import type {ClientVault} from '../src/lib/vault-client';

const year=2026;
const all=definitions.map(tool=>tool.name);
function fixture(){
 const w=emptyWorkspace();
 w.mcpPermissions=all;
 const add=(filename:string,text:string)=>{
  const staged=previewImport(w,filename,new TextEncoder().encode(text),'main',[]);
  commitImport(w,[staged.id]);
 };
 const invoke=async <T=unknown>(name:string,args:unknown,accept=true):Promise<T>=>{
  let prompt='';
  const result=await runTool(w,name,args,message=>{prompt=message;return accept;});
  assert.equal(!!prompt,writesTool(name),name);
  return result as T;
 };
 const list=async <T={id:string}>(name:string,args:object={})=>(await invoke<{items:T[]}>(name,{year,...args})).items;
 return {w,add,invoke,list};
}
const bank='Date,Description,Amount,Currency,Merchant\n';
const cdc='Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n';
const approve=(ids:string[])=>({ids,year,decision:'approve'});

test('each permission is independent and discoverable without any private configuration',()=>{
 const w=emptyWorkspace();
 w.categoryOpenAiKey='fixture-secret';
 assert.equal(all.length,new Set(all).size);
 for(const name of all){
  w.mcpPermissions=[];
  assert.throws(()=>runTool(w,name,{},()=>true),/denied/);
  w.mcpPermissions=[name];
  const tools=listTools(w);
  assert.deepEqual(tools.map(t=>t.name),[name]);
  assert.equal(tools[0].annotations.readOnlyHint,!writesTool(name));
  assert.equal(tools[0].inputSchema.type,'object');
 }
 w.mcpPermissions=all;
 const json=JSON.stringify(listTools(w));
 assert.ok(!json.includes(w.categoryOpenAiKey));
 assert.ok(Buffer.byteLength(json)<90000);
});

test('staging and selective approval respect merchant boundaries and persist without a cloud AI key',async()=>{
 const {w,add,invoke,list}=fixture();
 add('bank.csv',bank+'2026-01-03,Unified Pay · retail,-3,EUR,Box Shop\n2026-01-04,Unified Pay · lunch,-5,EUR,Fork Cafe\n');
 const matches=await list<{id:string;merchant:string}>('list_category_candidates');
 assert.equal(matches.length,2);
 const items=matches.map(({id,merchant})=>({id,category:merchant==='box shop'?'Cycling':'Dining',confidence:'high'}));
 await assert.rejects(invoke('suggest_categories',{year,items},false),/declined/);
 assert.equal(w.categorySuggestions,undefined);
 await invoke('suggest_categories',{year,items});
 assert.equal(w.categories.length,0);
 const drafts=await list<{id:string;category:string}>('list_category_suggestions');
 assert.equal(drafts.length,2);
 const chosen=approve([drafts.find(row=>row.category==='Cycling')!.id]);
 await assert.rejects(invoke('review_category_suggestions',chosen,false),/declined/);
 assert.equal(w.rules.length,0);
 await invoke('review_category_suggestions',chosen);
 const data=state(hydrateWorkspace(persistWorkspace(w)),year);
 assert.equal(data.aiReviewedCategories.length,1);
 assert.equal(data.aiReviewedCategories[0].category,'Dining');
 assert.ok(data.spendingCategories.includes('Cycling'));
 assert.equal(data.rules.length,0);
 assert.equal(data.expenses.rows.filter(r=>r.pendingCategory).length,1);
 await assert.rejects(invoke('review_category_suggestions',chosen),/changed/);
 await invoke('review_category_suggestions',{...approve([(await list('list_category_suggestions'))[0].id]),decision:'dismiss'});
 assert.equal((await list('list_category_reviews')).length,1);
 assert.equal((await list('list_category_candidates')).length,0);
});

test('batch overrides are direction checked and atomic, and do not create a matcher',async()=>{
 const {w,invoke,add,list}=fixture();
 add('bank.csv',bank+'2026-01-02,Loan from customer,45,EUR,\n2026-01-03,Takeaway,-15,EUR,\n');
 await invoke('create_spending_category',{name:'My meals'});
 await invoke('create_income_category',{name:'My payments'});
 const data=state(w,year);
 const items=[{eventId:data.expenses.rows[0].eventId,category:'My meals'},{eventId:data.income.rows[0].eventId,category:'My payments'}];
 await assert.rejects(invoke('assign_transaction_categories',{year,items:[items[0],{...items[1],category:'My meals'}]}),/direction/);
 assert.equal(w.categories.length,0);
 await invoke('assign_transaction_categories',{year,items});
 assert.equal(w.rules.length,0);
 const transactions=await list<{category:string}>('list_transactions');
 assert.deepEqual(transactions.map(t=>t.category),['My payments','My meals']);
 await invoke('classify_bank_transaction',{year,eventId:items[1].eventId,kind:'REFUND'});
 assert.equal(state(w,year).events[0].kind,'REFUND');
});

test('tax queue distinguishes evidence, positive rewards, and reversals. Approval cannot bypass missing evidence',async()=>{
 const {w,add,invoke,list}=fixture();
 add('crypto_sample.csv',cdc+
  '2026-01-03 12:00:00,Promotion,CRO,1,,,EUR,0.2,0.2,promotion_reward,\n'+
  '2026-01-04 12:00:00,Reversal,CRO,-1,,,EUR,-0.2,-0.2,staking_reward,\n'+
  '2026-01-05 12:00:00,Referral cashback,CRO,1,,,EUR,0.2,0.2,referral_card_cashback,\n');
 const cases=await list<{id:string;allowedTreatment:string|null;allowedFocus:string[]}>('list_tax_suggestions');
 assert.equal(cases.filter(c=>c.allowedTreatment).length,1);
 const direct=cases.find(c=>c.allowedTreatment)!;
 const evidence=cases.find(c=>c.allowedFocus.includes('purchase_link'))!;
 await assert.rejects(invoke('suggest_tax_reviews',{year,items:[{id:evidence.id,treatment:'rebate'}]}),/allowed/);
 await invoke('suggest_tax_reviews',{year,items:[{id:direct.id,treatment:'income'},{id:evidence.id,focus:'purchase_link'}]});
 await assert.rejects(invoke('review_tax_suggestions',approve([direct.id,evidence.id])),/changed/);
 assert.equal(w.reviews.length,0);
 await invoke('review_tax_suggestions',approve([direct.id]));
 assert.equal(w.reviews.length,1);
 assert.equal(w.reviews[0].treatment,'income');
 await invoke('review_tax_suggestions',{...approve([evidence.id]),decision:'dismiss'});
 assert.equal(state(w,year).taxAiEvidence.length,0);
 assert.equal(state(w,year).groups.length,2);
});

test('MCP can pair two existing entries, undo a decision, set a target and dismiss an incomplete transfer',async()=>{
 const {w,add,invoke,list}=fixture();
 add('bank.csv','Date,Account,Description,Amount,Currency,Kind,Reference\n'+
 '2026-03-01,Checking,To savings,-100,EUR,,REF-1001\n2026-03-01,Savings,From checking,100,EUR,,REF-1002\n'+
 '2026-03-03,Checking,Test payment,-25,EUR,transfer,REF-1003\n');
 const entries=await list<{eventId:string;account:string;amount:string;candidates:{eventId:string}[]}>('list_transfer_items');
 const out=entries.find(e=>e.amount==='-100')!;
 const lone=entries.find(e=>e.amount==='-25')!;
 const peerId=out.candidates[0].eventId;
 const pair={year,eventId:out.eventId,peerId};
 await assert.rejects(invoke('link_transfer',{...pair,eventId:lone.eventId}));
 await invoke('link_transfer',pair);
 const data=state(w,year);
 assert.equal(data.expenses.total,'0.00');
 assert.equal(data.income.total,'0.00');
 assert.equal(data.transfers[out.eventId]?.from,out.account);
 assert.equal(data.events.find(e=>e.id===peerId)?.transfer?.peerId,out.eventId);
 await assert.rejects(invoke('link_transfer',pair));
 await invoke('clear_transfer_decision',{year,eventId:out.eventId});
 assert.equal(state(w,year).expenses.total,'100.00');
 const input={year,eventId:lone.eventId};
 await invoke('set_transfer_target',{...input,account:data.transfers[out.eventId]?.to});
 assert.equal(state(w,year).transfers[lone.eventId]?.to,data.transfers[out.eventId]?.to);
 await invoke('clear_transfer_decision',input);
 await invoke('dismiss_transfer',input);
 assert.equal(state(w,year).expenses.total,'125.00');
});

test('proposed recurring transfers need approval before future imports inherit the route',async()=>{
 const {w,add,invoke,list}=fixture();
 const target=bankAccountKey('main','LV00HABA0000000000002');
 w.accounts.push({...defaultAccount(target),displayName:'Swedbank Savings'});
 const header='Klienta konts;Ieraksta tips;Datums;Saņēmējs/Maksātājs;Informācija saņēmējam;Summa;Valūta;Debets/Kredīts;Arhīva kods;Maksājuma veids;\n';
 const row=(day:string)=>'LV00HABA0000000000001;20;'+day+';Example Payer;Izmaksa no Krājrīka;55;EUR;K;ref'+day+';TRANSFER;\n';
 add('swedbank.csv',header+row('01.02.2026'));
 const [group]=await list<{id:string;aiStatus:string}>('list_transfer_groups');
 assert.equal(group.aiStatus,'pending');
 await invoke('suggest_transfer_groups',{year,ids:[group.id]});
 assert.equal(Object.keys(w.transferRules??{}).length,0);
 await invoke('review_transfer_suggestions',approve([group.id]));
 add('swedbank-next.csv',header+row('03.02.2026'));
 assert.ok(state(w,year).events.every(e=>e.transfer?.account===target));
});

test('manual fund, documented cost, FX and price survive vault replay and revalue the portfolio',async()=>{
 const {w,invoke}=fixture();
 const date=taxDate(new Date().toISOString());
 const account='manual-portfolio';
 w.accounts.push(defaultAccount(account));
 await invoke('set_account_display',{account,displayName:'Test investments',color:'#223344'});
 const params={date,account,assetClass:'fund',symbol:'SYN',quantity:'2.25',description:'Example fund'};
 const {eventId}=await invoke<{eventId:string}>('record_opening_holding',params);
 await assert.rejects(invoke('record_opening_holding',params),/identical/);
 const input={year:Number(date.slice(0,4)),eventId,basisEur:'30.50',note:'Synthetic original purchase receipt'};
 const {token}=await invoke<{token:string}>('preview_review_item',input);
 await invoke('apply_review_item',{...input,token});
 await invoke('set_asset_price',{key:'fund:SYN',priceEur:'24',date});
 await invoke('set_fx_rate',{date,currency:'USD',source:'Synthetic record',unitsPerEur:'1.2'});
 const restored=state(hydrateWorkspace(persistWorkspace(w)),input.year);
 assert.equal(restored.events[0].basisEur,'30.50');
 assert.equal(restored.events[0].warnings.length,0);
 assert.equal(restored.holdings[0].value,'54.00');
 assert.equal(restored.rates[0].unitsPerEur,'1.2');
});

test('report suggestions recheck current categories, and approval leaves the base budget untouched',async()=>{
 const {w,add,invoke,list}=fixture();
 add('bank.csv',bank+'2026-02-01,Synthetic shop,-12,EUR,Synthetic shop\n');
 const {id:viewId}=await invoke<{id:string}>('create_custom_view',{name:'Split',direction:'both',groups:['Work','Home']});
 const groupId=w.customViews![0].groups[0].id;
 const items=()=>list<{id:string;eventId:string;suggestion?:unknown}>('list_custom_view_items',{viewId});
 const stage=async()=>invoke('suggest_view_groups',{viewId,year,items:[{id:(await items())[0].id,groupId,reason:'Test'}]});
 await stage();
 const [item]=await items();
 await invoke('assign_transaction_categories',{year,items:[{eventId:item.eventId,category:'Shopping'}]});
 await assert.rejects(invoke('review_view_suggestions',{viewId,...approve([item.id])}),/changed/);
 assert.equal((await items())[0].suggestion,undefined);
 await stage();
 await invoke('review_view_suggestions',{viewId,...approve([(await items())[0].id])});
 assert.equal((await items()).length,0);
 const report=await invoke<{groups:{spending:string}[]}>('custom_view_summary',{id:viewId,year});
 assert.equal(report.groups[0].spending,'12.00');
 assert.equal(state(w,year).expenses.rows[0].category,'Shopping');
});

test('save a declarative mapper independently of an import and invalidate old previews after a profile edit',async()=>{
 const {w,invoke}=fixture();
 const file={filename:'sample.json',contents:JSON.stringify([{Day:'2026-01-05',Memo:'Example payment',Delta:'-3'}])};
 const {headers}=await invoke<{headers:string[]}>('inspect_statement_columns',file);
 assert.deepEqual(headers,['Day','Memo','Delta']);
 const fields=['Date','Description','Amount'].map((field,index)=>({field,column:headers[index]}));
 const input={...file,name:'Synthetic JSON',target:'bank-csv',mapping:{fields,dateStyle:'iso',amountStyle:'signed',decimal:'.',currency:'EUR'}};
 const preview=await invoke<{token:string}>('preview_statement_profile',input);
 assert.equal(w.imports.length,0);
 await assert.rejects(invoke('save_statement_profile',{...input,name:'Changed',token:preview.token}),/preview/);
 await invoke('save_statement_profile',{...input,token:preview.token});
 assert.equal(w.imports.length,0);
 const staged=await invoke<{token:string}>('preview_statement_import',file);
 w.statementProfiles![0].version++;
 await assert.rejects(invoke('apply_statement_import',{...file,token:staged.token}),/stale/);
 const next=await invoke<{token:string}>('preview_statement_import',file);
 await invoke('apply_statement_import',{...file,token:next.token});
 assert.equal(state(w,year).expenses.total,'3.00');
});

test('changing the vault revision during a visible confirmation prevents the write',async()=>{
 const {w}=fixture();
 let revision=1;
 const vault={read:async fn=>fn(w),update:async fn=>fn(w),revision:()=>revision} as ClientVault;
 await assert.rejects(executeMcpTool(vault,'create_income_category',{name:'Commission pay'},new AbortController().signal,
  Date.now()+10000,async()=>{revision++;return true;}),/changed/);
 assert.ok(!w.incomeCategories?.includes('Commission pay'));
});

test('completed trades update quantities, fees, cash, tax drafts and dividends, with no imported-row deletion',async()=>{
 const {w,invoke,add}=fixture();
 const account='manual-broker';
 w.accounts.push(defaultAccount(account));
 const buy={account,at:'2025-01-03T11:00:00Z',assetClass:'stock',kind:'BUY',symbol:'SYN',country:'LV',
  description:'Completed example trade',quantity:'4',grossEur:'40',feeEur:'2'};
 const record='record_investment_activity';
 await invoke(record,buy);
 await assert.rejects(invoke(record,buy),/already/);
 await assert.rejects(invoke(record,{...buy,kind:'SELL',quantity:'5',at:'2025-01-04T11:00:00Z'}),/history/);
 const sale=await invoke<{eventId:string}>(record,{...buy,kind:'SELL',quantity:'2',grossEur:'26',feeEur:'1',at:'2025-01-04T11:00:00Z'});
 const dividend=await invoke<{eventId:string}>(record,{account,at:'2025-01-05T11:00:00Z',kind:'DIVIDEND',assetClass:'stock',symbol:'SYN',country:'LV',
  grossEur:'3',withholdingEur:'1',description:'Original payment statement'});
 const data=state(w,2025);
 assert.equal(data.tax.lines[0].cost,'21');
 assert.equal(data.tax.lines[0].proceeds,'26');
 assert.equal(data.holdings.find(h=>h.key==='cash:EUR')?.quantity,'-15');
 assert.equal(data.holdings.find(h=>h.key==='stock:SYN')?.quantity,'2');
 for(const item of [{eventId:sale.eventId,receivedAt:'2025-01-06'},{eventId:dividend.eventId,treatment:'income'}]){
  const input={year:2025,...item,note:'Verified synthetic receipt'};
  const {token}=await invoke<{token:string}>('preview_review_item',input);
  await invoke('apply_review_item',{...input,token});
 }
 const restored=state(hydrateWorkspace(persistWorkspace(w)),2025);
 assert.equal(restored.tax.lines[0].date,'2025-01-06');
 assert.equal(restored.tax.income[0].state,'income');
 assert.equal(restored.groups.length,0);
 await invoke('remove_manual_entry',{year:2025,eventId:dividend.eventId});
 assert.equal(w.reviews.length,1);
 add('bank.csv',bank+'2025-01-03,Shop,-3,EUR,Box Shop\n');
 await assert.rejects(invoke('remove_manual_entry',{year:2025,eventId:w.rows[0].fingerprint}),/manual entry/);
 assert.equal(w.rows.length,1);
});

test('recording and removing a cash transfer covers both legs exactly once',async()=>{
 const {w,invoke}=fixture();
 const account='checking',destination='savings';
 w.accounts.push(defaultAccount(account),defaultAccount(destination));
 const input={date:'2026-03-01',account,destination,kind:'INTERNAL',amount:'25',description:'Monthly savings'};
 await assert.rejects(invoke('record_daily_activity',{...input,category:'Dining'}));
 const {eventIds}=await invoke<{eventIds:string[]}>('record_daily_activity',input);
 assert.equal(eventIds.length,2);
 assert.equal(state(w,year).expenses.rows.length,0);
 await assert.rejects(invoke('remove_manual_entry',{year,eventId:eventIds[0]},false),/declined/);
 assert.equal(w.manual.length,2);
 await invoke('remove_manual_entry',{year,eventId:eventIds[1]});
 assert.equal(w.manual.length,0);
});

test('a statement counterparty outside the tracked accounts prevents forcing an unrelated transfer',async()=>{
 const {w,invoke,add}=fixture();
 add('bank.csv','Date,Account,Description,Amount,Currency,Kind,Reference,Counterparty Account\n'+
  '2026-03-01,Checking,External invoice,-100,EUR,,REF-1001,LV00HABA0000000000003\n'+
  '2026-03-01,Savings,Other receipt,100,EUR,,REF-1002,\n');
 const [debit,credit]=state(w,year).events.sort((a,b)=>Number(a.legs[0].quantity)-Number(b.legs[0].quantity));
 await assert.rejects(invoke('link_transfer',{year,eventId:debit.id,peerId:credit.id}),/counterparties/);
 await assert.rejects(invoke('set_transfer_target',{year,eventId:debit.id,account:credit.account}),/counterparty/);
 assert.equal(state(w,year).expenses.total,'100.00');
});
