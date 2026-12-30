import test from 'node:test';
import assert from 'node:assert/strict';
import {commitImport, defaultAccount, deleteImport, emptyWorkspace, previewImport, state} from '../src/lib/vault-workspace';
import {portfolioHistory, workspaceActions} from '../src/lib/vault-operations';
import type {ClientVault} from '../src/lib/vault-client';
import {parseStatement} from '../src/lib/parser';
import {taxDate} from '../src/lib/money';
import {shiftDay} from '../src/lib/price-history';
import {planMarkets} from '../src/lib/market-sync';
import {categoryAiRequest,sanitizeCategorySuggestions} from '../src/lib/category-ai';
import {analyzeCategories} from '../src/lib/category-ai-client';
import {analyzeTaxReviews} from '../src/lib/tax-review-ai-client';
import {sanitizeTaxAiResult,taxAiRequest} from '../src/lib/tax-review-ai';
import {analyzeTransferGroups} from '../src/lib/transfer-review-ai-client';
import {bankAccountKey} from '../src/lib/normalize';
import {allowedGroupTreatments,reviewGroupVersion} from '../src/lib/review-groups';
import {importOutcome,previewRule,reconcileAccountValues,savePreviewedRule,taxEvidence} from '../src/lib/workspace-insights';

const bytes = (value:string) => new TextEncoder().encode(value);

function fixture() {
  const workspace=emptyWorkspace();
  const vault={
    accountId:()=> 'synthetic',
    read:async operation=>operation(workspace),
    update:async operation=>operation(workspace)
  } as ClientVault;
  const api=workspaceActions(vault);
  const add=(filename:string,text:string)=>{
    const preview=previewImport(workspace,filename,bytes(text),'main',[]);
    commitImport(workspace,[preview.id]);
    return preview;
  };
  return {workspace,api,add,vault};
}

test('stores a personal OpenAI key in its own workspace and keeps it out of derived state',async()=>{
  const {workspace,api}=fixture();
  const other=fixture();
  const key='sk-fixture_only_personal_key';
  await api('categories/ai-key',{key});
  assert.equal(workspace.categoryOpenAiKey,key);
  const derived=state(workspace,2026);
  assert.equal(derived.categoryOpenAiKeySaved,true);
  assert(!JSON.stringify(derived).includes(key));
  assert.equal(state(other.workspace,2026).categoryOpenAiKeySaved,false);
  await assert.rejects(api('categories/ai-key',{key:'invalid-key'}));
  await api('categories/ai-key',{key:'sk-fixture_only_replacement'});
  assert.equal(workspace.categoryOpenAiKey,'sk-fixture_only_replacement');
  await api('categories/ai-key',{key:null});
  assert.equal(state(workspace,2026).categoryOpenAiKeySaved,false);
});

test('confirms unmatched categories, learns across years, and preserves explicit overrides',async()=>{
  const {workspace,api,add}=fixture();
  add('bank.csv','Date,Description,Amount,Currency\n'+
    '2025-01-03,Anvil Makers 042,-30,EUR\n2026-01-03,Anvil Makers 451,-20,EUR\n2026-01-04,Anvil Makers 462,5,EUR\n2026-01-05,Anvil Makers 479,-15,EUR\n');
  const first=state(workspace,2026);
  assert.equal(first.pendingCategories.find(group=>group.direction==='spending')?.count,2);
  const pin=first.events.find(event=>event.description==='Anvil Makers 451')!;
  await api('category/confirm',{eventId:pin.id,category:'Other',learn:false});
  const next=first.events.find(event=>event.description==='Anvil Makers 479')!;
  await api('category/confirm',{eventId:next.id,newCategory:'Workshop'});
  assert.equal(state(workspace,2025).expenses.rows[0].category,'Workshop');
  assert.equal(state(workspace,2026).pendingCategories.find(group=>group.direction==='income')?.count,1);
  assert.equal(state(workspace,2026).expenses.rows.find(row=>row.eventId===pin.id)?.pendingCategory,false);
  await api('categories/rule',{contains:'anvil makers',direction:'spending',category:'Shopping',matchMode:'identity'});
  assert.equal(state(workspace,2025).expenses.rows[0].category,'Shopping');
  assert.equal(state(workspace,2026).expenses.rows.find(row=>row.eventId===next.id)?.category,'Shopping');
  assert.equal(state(workspace,2026).expenses.rows.find(row=>row.eventId===pin.id)?.category,'Other');
});

test('only accepts requested AI matches and safe aliases; unfamiliar labels stay pending',()=>{
  const {workspace,add}=fixture();
  add('bank.csv','Date,Description,Amount,Currency,Merchant\n'+
    '2026-02-01,Electra Local · private memo,-40,EUR,Electra Local\n'+
    '2026-02-02,Other Payer · confidential memo,20,EUR,Other Payer\n'+
    '2026-02-03,Personal memo with reference,-5,EUR,Private Ref 1234\n');
  const data=state(workspace,2026);
  const entries=data.categoryCandidates;
  assert.deepEqual(entries,[{direction:'income',merchant:'other payer'},{direction:'spending',merchant:'electra local'}]);
  const request=categoryAiRequest.parse({purpose:'classify',entries,categories:{spending:['Subscriptions'],income:['Salary']}});
  const result=sanitizeCategorySuggestions(request,[
    {...entries[1],category:'Subscriptions',confidence:'high',alias:'electra'},
    {...entries[0],category:'Salary',confidence:'low',alias:'other payer'},
    {merchant:'unrequested',direction:'income',category:'Salary',confidence:'high',alias:null}
  ]);
  assert.equal(result.length,2);
  assert.equal(result[0].alias,null);
  workspace.categorySuggestions=Object.fromEntries(result.map(item=>[item.direction+'|'+item.merchant,item]));
  const resolved=state(workspace,2026);
  assert.equal(resolved.expenses.rows.find(row=>row.description.startsWith('Electra'))?.pendingCategory,true);
  assert.equal(resolved.aiReviewedCategories.find(group=>group.direction==='spending'&&group.description.startsWith('Electra'))?.category,'Subscriptions');
  assert.equal(resolved.aiReviewedCategories.find(group=>group.direction==='income')?.category,'Salary');
  assert(resolved.pendingCategories.some(group=>group.description.includes('Personal memo')));
});

test('tax AI stages only evidence-backed decisions and approves the displayed snapshot',async context=>{
  const {workspace,api,add,vault}=fixture();
  const header='Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n';
  add('crypto_sample.csv',header+
    '2026-01-02 12:00:00,Private memo,ETH,0.01,,,EUR,20,22,promotion_reward,\n'+
    '2026-01-03 12:00:00,Reward two,ETH,0.01,,,EUR,21,23,promotion_reward,\n'+
    '2026-01-04 12:00:00,Purchase cashback,ETH,0.01,,,EUR,2,2,card_cashback,\n'+
    '2026-01-05 12:00:00,Referral cashback,ETH,0.01,,,EUR,2,2,referral_card_cashback,\n'+
    '2026-01-06 12:00:00,Archive deposit,ETH,0.1,,,EUR,100,105,crypto_deposit,\n'+
    '2025-01-06 12:00:00,Old campaign reward,ETH,0.1,,,EUR,100,105,campaign_reward,\n');
  context.mock.method(globalThis,'fetch',async (url:RequestInfo|URL,options?:RequestInit)=>{
    assert.equal(url,'/api/reviews/ai');
    const body=String(options?.body);
    assert(!/Private|memo|2026|ETH/.test(body));
    const input=taxAiRequest.parse(JSON.parse(body));
    assert.deepEqual(input.entries.map(entry=>entry.evidence),['promotion_reward','purchase_rebate','ambiguous_cashback','acquisition_cost']);
    return Response.json(sanitizeTaxAiResult(input,[
      {id:0,treatment:'income'},{id:1,treatment:'rebate'},{id:2,treatment:'income',focus:'purchase_link'},
      {id:3,treatment:null,focus:'acquisition_record'},{id:12,treatment:'income'}
    ]));
  });
  workspace.categoryAiEnabled=true;
  await analyzeTaxReviews(vault,2026,()=>{});
  const staged=state(workspace,2026);
  assert.equal(staged.taxAiReviewed.length,2);
  assert.deepEqual(staged.taxAiEvidence.map(item=>item.focus),['purchase_link','acquisition_record']);
  assert.equal(staged.tax.otherIncome,'0.00');
  assert.equal(workspace.reviews.length,0);
  assert.equal(state(workspace,2025).taxAiReviewed.length,0);
  await assert.rejects(api('review/ai-approve?year=2026',{version:'a'.repeat(64)}),/changed/);
  await assert.rejects(api('review/ai-approve?year=2026',{version:staged.taxAiVersion,id:staged.taxAiEvidence[0].id}),/changed/);
  assert.equal(workspace.reviews.length,0);
  await api('review/ai-approve?year=2026',{version:staged.taxAiVersion});
  const result=state(workspace,2026);
  assert.equal(result.tax.otherIncome,'41.00');
  assert.equal(result.taxAiReviewed.length,0);
  assert.equal(result.taxAiEvidence.length,2);
  assert.deepEqual(new Set(result.groups.map(group=>group.source)),new Set(['referral_card_cashback','crypto_deposit']));
  assert.equal(workspace.history.filter(item=>item.action==='review.group').length,2);
});

test('tax AI routes dividend withholding, Rips receipts, and settlement evidence for manual decisions',async context=>{
  const {workspace,api,add,vault}=fixture();
  add('broker.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n'+
    '2026-01-03,TEST,DIVIDEND,,,10,EUR,1\n2026-01-04,TEST,SELL - MARKET,1,100,100,EUR,1\n');
  add('broker-pnl.csv','Income from Sells\nOther income & fees\nDate,Symbol,Security name,Country,Currency,Gross amount,Withholding tax\n'+
    '2026-01-03,TEST,Synthetic stock,US,EUR,12,2\n');
  const header='Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n';
  add('card_sample.csv',header+'2026-01-03 12:00:00,Crypto.com synthetic pack,EUR,-10,,,EUR,-10,-11,,\n');
  add('cash_sample.csv',header+'2026-01-04 12:00:00,Synthetic buyback,EUR,7,,,EUR,7,8,trading_rips_cash_account_buyback,\n');
  context.mock.method(globalThis,'fetch',async (_url:RequestInfo|URL,options?:RequestInit)=>{
    const body=String(options?.body);
    assert(!/TEST|Synthetic|2026|EUR/.test(body));
    const input=taxAiRequest.parse(JSON.parse(body));
    assert.deepEqual(new Set(input.entries.map(item=>item.evidence)),new Set([
      'dividend_withholding_reported','settlement_date','collectible_nearby_records'
    ]));
    return Response.json(sanitizeTaxAiResult(input,input.entries.map(({id,evidence})=>({id,treatment:'income',
      focus:evidence==='settlement_date'?'settlement_record':evidence==='dividend_withholding_reported'?'exemption_evidence':'collectible_link'}))));
  });
  workspace.categoryAiEnabled=true;
  await analyzeTaxReviews(vault,2026,()=>{});
  const staged=state(workspace,2026);
  assert.equal(staged.taxAiEvidence.length,4);
  assert.equal(staged.taxAiReviewed.length,0);
  assert.equal(workspace.reviews.length,0);
  assert.match(staged.taxAiEvidence.find(item=>item.focus==='exemption_evidence')!.note,/1 of 1 records/);
  assert.match(staged.taxAiEvidence.find(item=>item.focus==='collectible_link')!.note,/1 possible/);
  await api('review/ai-dismiss?year=2026',{id:staged.taxAiEvidence[0].id,version:staged.taxAiVersion});
  assert.equal(state(workspace,2026).taxAiEvidence.length,3);
  assert.equal(state(workspace,2026).groups.length,4);
});

test('tax AI rejects decisions outside the evidence and can send a draft back to manual review',async context=>{
  const {workspace,api,add,vault}=fixture();
  add('crypto_sample.csv','Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n'+
    '2026-01-03 12:00:00,Reward,ETH,0.01,,,EUR,21,23,promotion_reward,\n'+
    '2026-01-04 12:00:00,Purchase cashback,ETH,0.01,,,EUR,2,2,card_cashback,\n');
  context.mock.method(globalThis,'fetch',async ()=>Response.json([{id:0,treatment:'rebate'},{id:1,treatment:'rebate'}]));
  workspace.categoryAiEnabled=true;
  await analyzeTaxReviews(vault,2026,()=>{});
  const staged=state(workspace,2026);
  assert.equal(staged.taxAiReviewed.length,1);
  assert.equal(staged.taxAiReviewed[0].group.source,'card_cashback');
  await api('review/ai-dismiss?year=2026',{version:staged.taxAiVersion,id:staged.taxAiReviewed[0].id});
  assert.equal(state(workspace,2026).taxAiReviewed.length,0);
  assert.equal(state(workspace,2026).groups.length,2);
  assert.equal(workspace.reviews.length,0);
});

test('AI recovers merchant names from Swedbank card labels without using transaction references or personal notes',()=>{
  const {workspace,add}=fixture();
  const header='Klienta konts;Ieraksta tips;Datums;Saņēmējs/Maksātājs;Informācija saņēmējam;Summa;Valūta;Debets/Kredīts;Arhīva kods;Maksājuma veids;\n';
  const parties=['NYA*Example Services 2164 Adazi','Example Sushi 2','Example Doner LV-1058 Riga',
    'https://www.examplecar.lv RIGA','Example Market O*27-15404-92185 2449 Luxembourg','Revolut**0052* D02 R296 Dublin'];
  const rows=parties.map((party,index)=>
    `LV00HABA0000000000000;20;26.11.2026;${party};PIRKUMS 123456******4321 26.11.2026 1.00 EUR (123456) ${party};1,00;EUR;D;card${index};CARD;`);
  rows.push('LV00HABA0000000000000;20;27.11.2026;Sample Payer;Private dinner note;2,00;EUR;K;transfer1;TRANSFER;');
  add('swedbank.csv',header+rows.join('\n')+'\n');
  const data=state(workspace,2026);
  assert.deepEqual(new Set(data.categoryCandidates.map(row=>row.merchant)),
    new Set(['nya example services','example sushi','example doner','examplecar','example market','sample payer']));
  assert.deepEqual(data.categoryReviewCoverage,{eligible:6,noSuggestion:0,missingLabel:0});
  assert.equal(data.transferGroups.find(group=>group.hint==='topup')?.items.length,1);
  assert.equal(data.income.rows[0].pendingCategory,true);
});

test('one AI transfer approval remembers the Krājrīks route and links a later statement peer',async context=>{
 const {workspace,api,add,vault}=fixture();
 const main='LV00HABA0000000000001',savings='LV00HABA0000000000002';
 const target=bankAccountKey('main',savings);
 workspace.accounts.push({...defaultAccount(target),displayName:'Swedbank Savings'});
 const header='Klienta konts;Ieraksta tips;Datums;Saņēmējs/Maksātājs;Informācija saņēmējam;Summa;Valūta;Debets/Kredīts;Arhīva kods;Maksājuma veids;\n';
 const withdrawal=(day:string,amount:number)=>`${main};20;${day};Example Payer;Izmaksa no Krājrīka;${amount};EUR;K;ref${amount};TRANSFER;\n`;
 add('swedbank.csv',header+withdrawal('01.02.2026',50)+withdrawal('02.02.2026',100)+
  `${main};20;02.02.2026;;Pamata komplekta mēneša maksa 01.2026;2,50;EUR;D;fee123;FEE;\n`);
 const before=state(workspace,2026);
 assert.equal(before.transferGroups.length,1);
 assert.equal(before.transferGroups[0].items.length,2);
 assert.equal(before.expenses.rows[0].category,'Fees');
 context.mock.method(globalThis,'fetch',async (url:RequestInfo|URL,options?:RequestInit)=>{
  assert.equal(url,'/api/transfers/ai');
  assert.deepEqual(JSON.parse(String(options?.body)),{entries:[{id:0,evidence:'savings_label',count:2}]});
  return Response.json([{id:0,suggest:true}]);
 });
 workspace.categoryAiEnabled=true;
  await analyzeTransferGroups(vault,2026,()=>{});
 const [draft]=state(workspace,2026).transferAiReviewed;
 assert.equal(draft.target,target);
 assert.equal(Object.keys(workspace.transferRules??{}).length,0);
 const route='transfers/apply-ai?year=2026',input={ids:[draft.id]};
 const impact=await previewRule(vault,route,input,2026);
 assert.equal(impact.count,2);
 assert.equal(Object.keys(workspace.transferRules??{}).length,0);
 await savePreviewedRule(vault,route,input,2026,impact.signature);
 add('next.csv','Date,Account,Description,Amount,Currency,Kind,Reference\n'+
  `2026-02-02,${savings},Savings transfer,-100,EUR,transfer,NEXT1\n`);
 add('swedbank-next.csv',header+withdrawal('03.02.2026',70));
 const after=state(workspace,2026);
 assert.equal(after.income.total,'0.00');
 assert.equal(after.events.find(event=>event.account===bankAccountKey('main',main)&&event.gross==='100')?.transfer?.peerId?.length,64);
 assert.equal(after.events.find(event=>event.gross==='70')?.transfer?.account,target);
 assert.equal(after.transferGroups.length,1);
 assert.equal(after.transferGroups[0].items[0].amount,'70');
 await api('transfers/remove-rule?year=2026',{id:draft.key});
 assert.equal(state(workspace,2026).events.find(event=>event.gross==='70')?.transfer,undefined);
});

test('statement-purpose suggestions use local labels and require confirmation',async context=>{
 const {workspace,add,vault}=fixture();
 add('bank.csv','Date,Description,Amount,Currency,Merchant\n2026-03-01,Example Payer · Sushi,12,EUR,Example Payer\n');
 workspace.categoryAiEnabled=true;
 context.mock.method(globalThis,'fetch',async ()=>assert.fail('Private payment context should stay local'));
 assert.equal(await analyzeCategories(vault,2026),1);
 const after=state(workspace,2026);
 assert.equal(after.aiReviewedCategories[0].category,'Reimbursements');
 assert.equal(after.aiReviewedCategories[0].confidence,'low');
 assert.equal(after.income.rows[0].pendingCategory,true);
});

test('tax review separates explicit card cashback from ambiguous referral labels',()=>{
 const {workspace,add}=fixture();
 add('crypto_sample.csv','Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n'+
  '2026-01-03 12:00:00,Card Cashback,CRO,1,,,EUR,0.2,0.2,referral_card_cashback,\n'+
  '2026-01-04 12:00:00,Referral cashback,CRO,1,,,EUR,0.2,0.2,referral_card_cashback,\n');
 const cases=state(workspace,2026).taxAiPending;
 assert.deepEqual(new Set(cases.map(item=>item.treatment)),new Set(['rebate',null]));
 assert.equal(workspace.reviews.length,0);
});

test('AI scans all years in one action and stages the results until Apply all',async context=>{
  const {workspace,api,add,vault}=fixture();
  workspace.categoryAiEnabled=true;
  const header='Date,Description,Amount,Currency,Merchant\n';
  const merchants=Array.from('abcdefghijklmnopq',letter=>'Tessel '+letter);
  add('bank.csv',header+merchants.map((merchant,index)=>`2026-03-${String(index+1).padStart(2,'0')},${merchant},-3,EUR,${merchant}`).join('\n')+
    '\n2025-02-01,Arden North · invoice,20,EUR,Arden North\n2026-02-01,Arden North · invoice,40,EUR,Arden North\n');
  const calls:string[][]=[];
  const progress:number[][]=[];
  context.mock.method(globalThis,'fetch',async (_url:RequestInfo|URL,options?:RequestInit)=>{
    const {entries,purpose}=categoryAiRequest.parse(JSON.parse(String(options?.body)));
    assert.equal(purpose,'classify');
    calls.push(entries.map(entry=>entry.merchant));
    return Response.json(entries.filter((entry,index)=>index===0||entry.direction==='income').map(entry=>({
      ...entry,category:entry.direction==='income'?'Sale':'Shopping',confidence:'high',alias:null
    })));
  });
  assert.equal(await analyzeCategories(vault,2026,(done,total)=>progress.push([done,total])),18);
  assert.equal(await analyzeCategories(vault,2026),0);
  assert.deepEqual(calls.map(batch=>batch.length),[16,2]);
  assert.deepEqual(progress,[[0,18],[16,18],[18,18]]);
  assert.equal(new Set(calls.flat()).size,18);
  const review=state(workspace,2026);
  assert.equal(review.pendingCategories.length,15);
  assert.equal(review.aiReviewedCategories.length,3);
  assert.equal(review.aiReviewedCategories.reduce((total,row)=>total+row.eventIds.length,0),4);
  assert.equal(workspace.rules.length,0);
  assert.equal(state(workspace,2025).income.rows[0].pendingCategory,true);
  await assert.rejects(api('category/apply-ai?year=2026',{version:'a'.repeat(64)}),/changed/);
  assert.deepEqual(await api('category/apply-ai?year=2026',{version:review.aiReviewVersion}),{applied:4});
  assert.equal(state(workspace,2026).aiReviewedCategories.length,0);
  assert.deepEqual(state(workspace,2025).income.categories,[{name:'Sale',total:'20.00'}]);
  add('new-bank.csv',header+'2026-03-19,Arden North · another invoice,60,EUR,Arden North\n');
  assert.deepEqual(state(workspace,2026).income.categories,[{name:'Sale',total:'100.00'}]);
  await api('categories/rule',{contains:'arden north',category:'Grants',direction:'income',matchMode:'identity'});
  assert.deepEqual(state(workspace,2026).income.categories,[{name:'Grants',total:'100.00'}]);
  assert.deepEqual(state(workspace,2025).income.categories,[{name:'Grants',total:'20.00'}]);
});

test('AI review keeps completed suggestions when a request fails and resumes with the unprocessed names',async context=>{
  const {workspace,add,vault}=fixture();
  workspace.categoryAiEnabled=true;
  add('bank.csv','Date,Description,Amount,Currency,Merchant\n'+Array.from('abcdefghijklmnopq',letter=>
    `2026-01-03,Tessel ${letter},-3,EUR,Tessel ${letter}`).join('\n'));
  const calls:string[][]=[];
  context.mock.method(globalThis,'fetch',async (_url:RequestInfo|URL,options?:RequestInit)=>{
    const {entries}=categoryAiRequest.parse(JSON.parse(String(options?.body)));
    calls.push(entries.map(entry=>entry.merchant));
    if(calls.length===2)return new Response(null,{status:429});
    return Response.json(entries.map(entry=>({...entry,category:'Shopping',confidence:'high',alias:null})));
  });
  await assert.rejects(analyzeCategories(vault,2026),/AI request limit reached/);
  assert.equal(state(workspace,2026).aiReviewedCategories.length,16);
  assert.equal(await analyzeCategories(vault,2026),1);
  assert.deepEqual(calls.at(-1),calls[1]);
  assert.equal(state(workspace,2026).aiReviewedCategories.length,17);
});

test('bulk application retains conflicting suggestions as individual assignments and keeps manual overrides',async()=>{
  const {workspace,api,add}=fixture();
  add('bank.csv','Date,Description,Amount,Currency,Merchant\n'+
    '2026-01-03,Unified Pay · grocery,-3,EUR,Box Shop\n2026-01-04,Unified Pay · cafe,-5,EUR,Fork Cafe\n'+
    '2026-01-05,Unified Pay · one off,-2,EUR,Box Shop\n');
  workspace.categorySuggestions={
    'spending|box shop':{direction:'spending',merchant:'box shop',category:'Groceries',confidence:'high',alias:null},
    'spending|fork cafe':{direction:'spending',merchant:'fork cafe',category:'Dining',confidence:'high',alias:null}
  };
  const initial=state(workspace,2026);
  const manual=initial.events.find(event=>event.description.endsWith('one off'))!;
  await api('category/confirm?year=2026',{eventId:manual.id,category:'Other',learn:false});
  await assert.rejects(api('category/apply-ai?year=2026',{version:initial.aiReviewVersion}),/changed/);
  await api('category/apply-ai?year=2026',{version:state(workspace,2026).aiReviewVersion});
  const result=state(workspace,2026);
  assert.equal(workspace.rules.length,0);
  assert.deepEqual(result.expenses.rows.map(row=>row.category),['Groceries','Dining','Other']);
});

test('imports named positions and dated prices without creating buys or duplicating holdings',()=>{
  const {workspace,add}=fixture();
  const header='Snapshot Date,Account,Asset Class,Instrument,Name,Quantity,Unit Price,Currency\n';
  const first='2026-01-03,Example Investments,stock,TEST.RG,Example share,2,10,EUR\n';
  add('snapshot.csv',header+first);
  assert.equal(add('same.csv',header+first).preview.duplicates,1);
  add('later-snapshot.csv',header+'2026-01-04,Example Investments,stock,TEST.RG,Example share,3,12,EUR\n');
  const data=state(workspace,2026);
  assert.equal(data.accounts[0].displayName,'Example Investments');
  assert.equal(data.holdings[0].name,'Example share');
  assert.equal(data.holdings[0].quantity,'3');
  assert.equal(data.holdings[0].value,'36.00');
  assert.deepEqual(portfolioHistory(workspace,'','all','2026-01-04').history.map(day=>day.value),['20.00','36.00']);
  assert.equal(data.tax.lines.length,0);
  assert.equal(planMarkets(data,true).plan[0].request.symbol,'TEST.RG');
});

test('links owned bank accounts from statement evidence without matching unrelated equal amounts',()=>{
  const {workspace,add}=fixture();
  const header='Date,Description,Amount,Currency,Account,Reference,Kind,Counterparty Account\n';
  const from='LV00TEST0000000000001',to='LV00TEST0000000000002';
  add('first.csv',header+
    `2026-01-03,Payment,-30,EUR,${from},a,,${to}\n2026-01-03,Merchant,-30,EUR,${from},b,,\n`);
  add('second.csv',header+
    `2026-01-04,Receipt,30,EUR,${to},c,,${from}\n2026-01-04,Reimbursement,30,EUR,${to},d,,\n`);
  // Simulate encrypted workspaces saved before the CSV parser retained counterparties.
  for(const row of workspace.rows)delete row.data.CounterpartyAccount;
  const current=state(workspace,2026);
  const payment=current.events.find(event=>event.description==='Payment')!;
  const receipt=current.events.find(event=>event.description==='Receipt')!;
  assert.equal(payment.kind,'INTERNAL');
  assert.equal(receipt.kind,'INTERNAL');
  assert.equal(payment.transfer?.peerId,receipt.id);
  assert.equal(current.expenses.total,'30.00');
  assert.equal(current.income.total,'30.00');
});

test('moves original wallet lots across matching hashes and accounts for network fees separately',()=>{
  const {workspace,add}=fixture();
  const header='Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n';
  add('crypto_test.csv',header+
    '2026-01-02 12:00:00,Purchase,EUR,-300,SOL,3,EUR,300,,viban_purchase,\n'+
    '2026-01-03 12:00:00,Wallet withdrawal,SOL,-2,SOL,2,EUR,240,,crypto_transfer,transfer-one\n'+
    '2026-01-04 10:00:00,Wallet deposit,SOL,1,,,EUR,125,,crypto_deposit,transfer-two\n'+
    '2026-01-05 12:00:00,Actual sale,SOL,-1.5,EUR,240,EUR,240,,crypto_viban_exchange,\n');
  const ledger='Operation Date,Status,Currency Ticker,Operation Type,Operation Amount,Operation Fees,Operation Hash,Account Name\n';
  add('wallet.csv',ledger+
    '2026-01-03T12:05:00Z,Confirmed,SOL,IN,2,0,transfer-one,Wallet\n'+
    '2026-01-04T10:01:00Z,Confirmed,SOL,OUT,1.01,0.01,transfer-two,Wallet\n');
  const current=state(workspace,2026);
  assert.equal(current.events.filter(e=>e.transfer).length,4);
  assert.equal(current.events.filter(e=>e.kind==='SWAP').length,0);
  assert.equal(current.groups.length,0);
  assert.equal(current.tax.lines.length,1);
  assert.equal(current.tax.lines[0].cost,'150');
  assert.equal(current.tax.lines[0].gain,'90');
  assert.equal(current.holdings.find(h=>h.account==='main:ledger-wallet')?.quantity,'0.99');
  assert.equal(portfolioHistory(workspace,'','all','2026-01-05').history.at(-1)?.unknownFlows,0);
});

test('requires a unique matching wallet receipt and retains genuine asset exchanges',()=>{
  const {workspace,add}=fixture();
  const header='Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n';
  add('crypto_test.csv',header+
    '2026-01-03 12:00:00,Wallet withdrawal,SOL,-1,,,EUR,100,,crypto_withdrawal,same-hash\n'+
    '2026-01-03 13:00:00,Conversion,SOL,-0.5,ETH,0.01,EUR,50,,crypto_transfer,another-hash\n');
  const ledger='Operation Date,Status,Currency Ticker,Operation Type,Operation Amount,Operation Fees,Operation Hash,Account Name\n';
  add('wallet.csv',ledger+
    '2026-01-03T12:05:00Z,Confirmed,SOL,IN,1,0,same-hash,First wallet\n'+
    '2026-01-03T12:06:00Z,Confirmed,SOL,IN,1,0,same-hash,Second wallet\n');
  const current=state(workspace,2026);
  assert.equal(current.events.filter(e=>e.transfer).length,0);
  assert.equal(current.events.filter(e=>e.kind==='SWAP').length,1);
  assert(current.groups.some(group=>group.kind==='TRANSFER_OUT'));
});

test('reclassifies provider-coded crypto payments only when a receipt proves movement to another tracked account',()=>{
  const {workspace,add}=fixture();
  const header='Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n';
  add('crypto_test.csv',header+
    '2026-01-02 12:00:00,Purchase,EUR,-300,SOL,3,EUR,300,,viban_purchase,\n'+
    '2026-01-03 12:00:00,Wallet withdrawal,SOL,-1,,,EUR,100,,crypto_payment,wallet-hash\n'+
    '2026-01-03 13:00:00,Merchant payment,SOL,-1,,,EUR,120,,crypto_payment,merchant-hash\n');
  add('wallet.csv','Operation Date,Status,Currency Ticker,Operation Type,Operation Amount,Operation Fees,Operation Hash,Account Name\n'+
    '2026-01-03T12:05:00Z,Confirmed,SOL,IN,1,0,wallet-hash,Wallet\n');
  const current=state(workspace,2026);
  assert.equal(current.events.find(event=>event.description==='Wallet withdrawal')?.kind,'TRANSFER_OUT');
  assert.equal(current.events.find(event=>event.description==='Merchant payment')?.kind,'SELL');
  assert.equal(current.tax.lines.length,1);
});

test('imports Ledger Wallet history, counts fees once and deduplicates refreshed exports',()=>{
  const {workspace,add}=fixture();
  const header='Operation Date,Status,Currency Ticker,Operation Type,Operation Amount,Operation Fees,Operation Hash,Account Name,Account xpub,Countervalue Ticker,Countervalue at Operation Date,Countervalue at CSV Export\n';
  const rows=[
    '2026-01-02T12:00:00Z,Confirmed,SOL,IN,10,0.01,synthetic-in,Main wallet,synthetic-key,EUR,100,120',
    '2026-01-03T12:00:00Z,Confirmed,SOL,OUT,1.01,0.01,synthetic-out,Main wallet,synthetic-key,EUR,12.12,12',
    '2026-01-04T12:00:00Z,Confirmed,SOL,STAKE,5,0.01,synthetic-stake,Main wallet,synthetic-key,EUR,50,53',
    '2026-01-05T12:00:00Z,Confirmed,GRAM,IN,2,0,synthetic-ton,TON account,synthetic-ton-key,EUR,6,9',
    '2026-01-06T12:00:00Z,Pending,SOL,IN,900,0,synthetic-pending,Main wallet,synthetic-key,EUR,0,0'
  ];
  const first=add('operations.csv',header+rows.join('\n'));
  assert.equal(first.preview.format,'ledger-wallet');
  assert.equal(first.preview.added,4);
  assert.match(String(first.preview.warnings),/1 unconfirmed/);
  assert.doesNotMatch(JSON.stringify(first.preview),/synthetic-key/);
  const fresh=add('new-export.csv',header+rows.slice(0,4).reverse().map(row=>row.replace('Main wallet','Renamed wallet').replace(/,\d+$/,',250')).join('\n'));
  assert.equal(fresh.preview.duplicates,4);
  const data=state(workspace,2026);
  assert.equal(data.statistics.rawRows,4);
  assert.equal(data.holdings.find(h=>h.key==='crypto:SOL')?.quantity,'8.98');
  assert.equal(data.holdings.find(h=>h.key==='crypto:TON')?.quantity,'2');
  assert.equal(data.events.find(e=>e.rawKind==='ledger-wallet:IN'&&e.symbol==='SOL')?.statementValuation?.price,'10');
  assert.equal(data.expenses.rows.length,0);
  const history=portfolioHistory(workspace,'','all','2026-01-05').history;
  assert.equal(history[0]?.day,'2026-01-02');
  assert.equal(history.at(-1)?.accounts[0]?.account,'main:ledger-wallet');
});

test('values an existing USD Ledger Wallet import in Overview and Evolution with dated market FX',async()=>{
  const {workspace,api,add}=fixture();
  await api('account/cash-balance',{displayName:'Ledger',amountEur:'0',recordedOn:'2024-03-06'});
  const placeholder=workspace.accounts[0].account;
  assert.equal(state(workspace,2026).accountValues[0].amountEur,'0.00');
  add('wallet.csv','Operation Date,Status,Currency Ticker,Operation Type,Operation Amount,Operation Fees,Operation Hash,Account Name,Countervalue Ticker,Countervalue at Operation Date\n'+
    '2026-01-03T12:00:00Z,Confirmed,SOL,IN,2,0,synthetic-in,Main wallet,USD,160');
  const before=state(workspace,2026);
  assert.equal(before.accounts.some(item=>item.account===placeholder),false);
  assert.equal(before.holdings[0].value,null);
  assert.deepEqual(planMarkets(before).plan.find(item=>item.key==='cash:USD')?.request,
    {provider:'fx',symbol:'USD',currency:'USD',history:'all',start:'2026-01-03'});
  workspace.marketSeries={'cash:USD':{request:{provider:'fx',symbol:'USD',currency:'USD'},fetchedAt:'2026-01-04T12:00:00Z',
    points:[{day:'2026-01-02',price:'0.875',source:'Frankfurter / ECB market FX'}]}};
  const after=state(workspace,2026);
  assert.equal(after.accountValues.find(item=>item.account==='main:ledger-wallet')?.amountEur,'140.00');
  assert.equal(portfolioHistory(workspace,'','all','2026-01-04').history.at(-1)?.accounts[0]?.value,'140.00');
  assert.equal(after.rates.length,0);
  assert.equal(workspace.cashBalances?.[0].account,placeholder);
});

test('uses exact dated prices and continues fetching API prices for active bonds and metals',async()=>{
  const {workspace,api,add}=fixture();
  for(const [assetClass,symbol] of [['bond','TESTBOND'],['metal','TESTMETAL']]){
    await api('manual',{date:'2026-01-02',description:'Opening holding',kind:'TRANSFER_IN',account:'Other investments',
      symbol,assetClass,quantity:'2',gross:'0'});
    await api('asset',{key:assetClass+':'+symbol,provider:'manual',manualPrice:'10',priceDate:'2026-01-03',
      marketSymbol:assetClass==='bond'?'BND':'TEST.MI',marketCurrency:'EUR'});
    add(symbol+'-prices.csv','Instrument,Date,Close,Currency\n'+assetClass+':'+symbol+',2026-01-02,8,EUR\n');
    workspace.marketSeries??={};
    workspace.marketSeries[assetClass+':'+symbol]={request:{provider:'yahoo',symbol:'TEST',currency:'EUR'},
      fetchedAt:'2026-01-04T12:00:00Z',points:[
        {day:'2026-01-02',price:'12',source:'Yahoo Finance close'},
        {day:'2026-01-03',price:'12',source:'Yahoo Finance close'},
        {day:'2026-01-04',price:'11',source:'Yahoo Finance close'}
      ]};
  }
  const data=state(workspace,2026);
  assert.equal(data.accountValues[0].amountEur,'44.00');
  assert.deepEqual(portfolioHistory(workspace,'','all','2026-01-04').history.map(point=>point.value),['32.00','40.00','44.00']);
  const plan=planMarkets(data,true).plan;
  assert(plan.some(item=>item.key==='bond:TESTBOND'&&item.request.symbol==='BND'&&item.request.history==='all'));
  assert(plan.some(item=>item.key==='metal:TESTMETAL'&&item.request.symbol==='TEST.MI'));
});

test('reconciles bank history, classifies spending with editable rules and links a VID account',async()=>{
  const {workspace,api,add}=fixture();
  const header='Date;Description;Amount;Currency;Account;Reference;Kind\n';
  const spending='03.01.2026;Rimi store;-12,50;EUR;LV00TEST1234;pay1;expense\n';
  const transfer='2026-01-03;Between own accounts;-30;EUR;LV00TEST1234;pay2;transfer\n';
  add('one.csv',header+spending);
  add('two.csv',header+spending+transfer);
  add('vid.xml','<BankAccounts><AccountRecordResponseListStructure><AccountRecord><Institution><Name>Test Bank</Name></Institution><AccountNumber>LV00 TEST 1234</AccountNumber><AccountOpenDate>2020-01-01</AccountOpenDate><AccountType>Current</AccountType></AccountRecord></AccountRecordResponseListStructure></BankAccounts>');
  let current=state(workspace,2026);
  assert.equal(current.statistics.rawRows,2);
  assert.equal(current.expenses.total,'12.50');
  assert.equal(current.expenses.rows[0].category,'Groceries');
  assert.equal(current.events.find(x=>x.description==='Between own accounts')?.kind,'INTERNAL');
  assert.equal(current.vidAccounts[0].lastFour,'1234');
  assert.equal(current.vidAccounts[0].account,current.accounts[0].account);
  assert.equal(current.accounts[0].regime,'ordinary');
  await api('categories/create',{name:'Household food'});
  await api('categories/rule',{contains:'rimi',category:'Household food'});
  current=state(workspace,2026);
  assert.equal(current.expenses.rows[0].category,'Household food');
  await api('category',{eventId:current.expenses.rows[0].eventId,category:'Other'});
  assert.equal(state(workspace,2026).expenses.rows[0].category,'Other');
});

test('parses posted CAMT.053 entries and excludes pending balances',()=>{
  const {add,workspace}=fixture();
  const statement='<c:Document xmlns:c="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><c:BkToCstmrStmt><c:Stmt><c:Acct><c:Id><c:IBAN>LV00TEST1234</c:IBAN></c:Id></c:Acct><c:Ntry><c:Amt Ccy="EUR">9.00</c:Amt><c:CdtDbtInd>DBIT</c:CdtDbtInd><c:Sts>BOOK</c:Sts><c:BookgDt><c:Dt>2026-01-03</c:Dt></c:BookgDt><c:AddtlNtryInf>Pizza</c:AddtlNtryInf></c:Ntry><c:Ntry><c:Sts>PDNG</c:Sts></c:Ntry></c:Stmt></c:BkToCstmrStmt></c:Document>';
  assert.equal(parseStatement('bank.xml',bytes(statement)).format,'bank-camt');
  add('bank.xml',statement);
  const current=state(workspace,2026);
  assert.equal(current.expenses.rows.length,1);
  assert.equal(current.expenses.rows[0].category,'Dining');
});

test('groups repeated reward decisions without resolving unrelated warnings',async()=>{
  const {add,workspace,api}=fixture();
  const header='Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n';
  add('crypto_test.csv',header+
    '2026-01-02 12:00:00,R1,ETH,0.01,,,EUR,20,22,promotion_reward,\n'+
    '2026-01-03 12:00:00,R2,ETH,0.01,,,EUR,21,23,promotion_reward,\n'+
    '2026-01-04 12:00:00,Deposit,ETH,0.1,,,EUR,210,230,crypto_deposit,\n');
  const current=state(workspace,2026);
  const rewards=current.groups.find(group=>group.bulk);
  assert.equal(rewards?.items.length,2);
  await api('review/group?year=2026',{key:rewards!.key,count:2,treatment:'income',note:'Verified test reward evidence'});
  const next=state(workspace,2026);
  assert.equal(next.groups.length,1);
  assert.equal(next.groups[0].kind,'TRANSFER_IN');
  assert.equal(next.tax.otherIncome,'41.00');
});

test('uses dated statement prices for shares and preserves manual precedence',()=>{
  const {add,workspace}=fixture();
  add('revolut.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n2026-01-03,TEST,BUY,2,45,91,EUR,1\n');
  const holding=()=>state(workspace,2026).holdings.find(item=>item.key==='stock:TEST')!;
  assert.equal(holding().price,'45');
  assert.equal(holding().asOf,'2026-01-03');
  assert.equal(holding().estimated,true);
  workspace.assets.find(a=>a.key==='stock:TEST')!.manualPrice='52';
  assert.equal(holding().price,'52');
  assert.equal(holding().estimated,false);
});

test('imports Swedbank movements into the matching VID account and reconciles the portfolio balance',async()=>{
  const {workspace,api,add}=fixture();
  const iban='LV00TEST1234';
  const generic='Date,Description,Amount,Currency,Account,Reference\n2026-01-03,Rimi store,-10,EUR,'+iban+',11\n';
  add('already-imported.csv',generic);
  add('vid.xml','<BankAccounts><AccountRecordResponseListStructure><AccountRecord><Institution><Name>Test Bank</Name></Institution><AccountNumber>'+iban+'</AccountNumber></AccountRecord></AccountRecordResponseListStructure></BankAccounts>');
  const swedbank=[
    'Klienta konts;Ieraksta tips;Datums;Saņēmējs/Maksātājs;Informācija saņēmējam;Summa;Valūta;Debets/Kredīts;Arhīva kods;Maksājuma veids;Refernces numurs;Dokumenta numurs;',
    iban+';10;01.01.2026;;Sākuma atlikums;100,00;EUR;K;;AS;;;',
    iban+';20;03.01.2026;RIMI;Pirkums;10,00;EUR;D;11;CTX;;;',
    iban+';20;04.01.2026;;Pārskaitījums starp saviem kontiem;20,00;EUR;D;11;INB;;;',
    iban+';20;05.01.2026;Test payer;Ienākumi;5,00;EUR;K;12;INB;;;',
    iban+';82;05.01.2026;;Debeta apgrozījums;30,00;EUR;D;;K2;;;',
    iban+';82;05.01.2026;;Kredīta apgrozījums;5,00;EUR;K;;K2;;;',
    iban+';86;05.01.2026;;Beigu atlikums;75,00;EUR;K;;LS;;;'
  ].join('\n');
  const preview=previewImport(workspace,'original.csv',bytes(swedbank),'another-label',[]);
  assert.equal(preview.preview.added,2);
  assert.equal(preview.preview.duplicates,1);
  assert.deepEqual(preview.preview.warnings,[]);
  commitImport(workspace,[preview.id]);
  let current=state(workspace,2026);
  assert.equal(current.accounts.length,1);
  assert.equal(current.vidAccounts[0].account,current.accounts[0].account);
  assert.equal(current.events.length,3);
  assert.equal(current.events.filter(item=>item.kind==='INTERNAL').length,1);
  assert.equal(current.statistics.portfolioValue,'75.00');
  assert.equal(current.expenses.total,'10.00');
  add('after-statement.csv','Date,Description,Amount,Currency,Account,Reference\n2026-01-06,Alternate Mart,-4,EUR,'+iban+',13\n');
  await api('categories/create',{name:'Food at home'});
  await api('categories/rule',{contains:'RÍMI\nAlternate-Mart',category:'Food at home'});
  current=state(workspace,2026);
  assert.equal(current.statistics.portfolioValue,'71.00');
  assert.deepEqual(current.expenses.rows.map(item=>item.category),['Food at home','Food at home']);
});

test('excludes a uniquely matched bank-to-broker payment from spending',()=>{
  const {workspace,add}=fixture();
  add('trading.csv','Date,Type,Ticker,Quantity,Price per share,Total Amount,Currency,FX Rate\n2026-01-03,CASH TOP-UP,,,,15,EUR,1\n');
  add('swed.csv',[
    'Klienta konts;Ieraksta tips;Datums;Saņēmējs/Maksātājs;Informācija saņēmējam;Summa;Valūta;Debets/Kredīts;Arhīva kods;Maksājuma veids;',
    'LV00TEST1234;20;03.01.2026;Revolut;Card payment;15,00;EUR;D;991;CTX;',
    'LV00TEST1234;20;04.01.2026;Revolut;Card payment;25,00;EUR;D;992;CTX;'
  ].join('\n'));
  const current=state(workspace,2026);
  assert.equal(current.events.filter(item=>item.kind==='DEPOSIT').length,1);
  assert.equal(current.events.filter(item=>item.kind==='INTERNAL').length,1);
  assert.equal(current.expenses.total,'25.00');
  const bank=current.events.find(e=>e.rawKind==='bank-swedbank')!.account;
  assert.deepEqual(current.investmentFunding.sources,[{account:bank,count:1,total:'15.00'}]);
});

test('moves imported transactions to a manual tracked account after an explicit VID link',async()=>{
  const {workspace,api,add}=fixture();
  const iban='LV00TEST1234';
  await api('daily',{date:'2026-01-05',account:'Checking',kind:'INCOME',description:'Manual deposit',amount:'10'});
  add('history.csv','Date,Description,Amount,Currency,Account\n2026-01-06,Rimi,-5,EUR,'+iban+'\n');
  add('vid.xml','<BankAccounts><AccountRecordResponseListStructure><AccountRecord><AccountNumber>'+iban+'</AccountNumber></AccountRecord></AccountRecordResponseListStructure></BankAccounts>');
  const record=state(workspace,2026).vidAccounts[0];
  await api('account/vid',{id:record.id,account:'Checking'});
  const next=state(workspace,2026);
  assert.deepEqual(next.accounts.map(item=>item.account),['Checking']);
  assert.ok(next.events.every(item=>item.account==='Checking'));
});

test('uses a reported account balance once without changing the reconstructed holdings or tax',async()=>{
  const {workspace,api,add}=fixture();
  add('trading.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n2026-01-03,TEST,BUY,2,45,91,EUR,1\n');
  await api('daily',{date:'2026-01-05',account:'Checking',kind:'INCOME',description:'Manual deposit',amount:'20'});
  const before=state(workspace,2026);
  assert.equal(before.statistics.portfolioValue,'19.00');
  const account=before.accounts.find(item=>item.account.endsWith(':revolut'))!.account;
  await api('account/valuation',{account,amountEur:'125.50',recordedOn:'2026-02-01',source:'Broker app'});
  const updated=state(workspace,2026);
  assert.equal(updated.statistics.portfolioValue,'145.50');
  assert.equal(updated.accountValues.find(item=>item.account===account)?.reconstructed,'-1.00');
  assert.deepEqual(updated.holdings,before.holdings);
  assert.deepEqual(updated.tax,before.tax);
  await api('account/valuation/remove',{account});
  assert.equal(state(workspace,2026).statistics.portfolioValue,'19.00');
});

test('imports market closes into held assets without creating trades or changing tax',()=>{
  const {workspace,add}=fixture();
  const today=taxDate(new Date().toISOString());
  const first=shiftDay(today,-6);
  const later=shiftDay(today,-2);
  const year=Number(later.slice(0,4));
  add('broker.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n'+first+',TEST,BUY,2,45,91,EUR,1\n');
  const before=state(workspace,year);
  const history=add('closes.csv','Instrument,Date,Close,Currency\nstock:TEST,'+first+',50,USD\nstock:TEST,'+later+',75,USD\nstock:UNHELD,'+later+',10,EUR\n');
  assert.equal(state(workspace,year).holdings.find(item=>item.key==='stock:TEST')?.price,'45');
  workspace.rates.push(...[first,later].map(date=>({date,currency:'USD',unitsPerEur:'1.25',verified:true,source:'Test FX'})));
  const after=state(workspace,year);
  assert.deepEqual(after.events,before.events);
  assert.deepEqual(after.tax,before.tax);
  assert.equal(after.holdings.find(item=>item.key==='stock:TEST')?.price,'60');
  assert.equal(after.holdings.find(item=>item.key==='stock:TEST')?.provider,'Imported close');
  assert.equal(after.holdings.some(item=>item.key==='stock:UNHELD'),false);
  assert.deepEqual(portfolioHistory(workspace,'main:revolut',30).growth.find(item=>item.key==='stock:TEST')?.change,
    {start:first,end:later,percent:'50.00'});
  deleteImport(workspace,history.id);
  assert.equal(state(workspace,year).holdings.find(item=>item.key==='stock:TEST')?.price,'45');
});

test('retains the original execution date when the Revolut tax receipt date is reviewed',async()=>{
  const {workspace,add,api}=fixture();
  add('broker.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n2026-01-03,TEST,BUY,2,45,90,EUR,1\n2026-02-01,TEST,SELL,1,55,55,EUR,1\n');
  const initial=state(workspace,2026);
  const sale=initial.events.find(item=>item.kind==='SELL')!;
  await api('review',{eventId:sale.id,treatment:'reviewed',receivedAt:'2026-02-03',note:'Broker receivable was confirmed'});
  const reviewed=state(workspace,2026);
  assert.equal(reviewed.events.find(item=>item.id===sale.id)?.date.slice(0,10),'2026-02-01');
  assert.equal(reviewed.tax.lines.find(line=>line.eventId===sale.id)?.date,'2026-02-03');
  assert.equal(reviewed.referencePrices.find(item=>item.price==='55')?.day,'2026-02-01');
});

test('applies verified FX to foreign cash holdings and does not invent an FX rate',()=>{
  const {workspace,add}=fixture();
  add('broker.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n2026-01-03,,CASH TOP-UP,,,100,USD,\n');
  const cash=()=>state(workspace,2026).holdings.find(item=>item.key==='cash:USD');
  assert.equal(cash()?.price,null);
  workspace.rates.push({date:'2026-01-03',currency:'USD',unitsPerEur:'1.25',verified:true,source:'Test FX'});
  assert.equal(cash()?.value,'80.00');
  assert.equal(cash()?.provider,'Verified FX');
});

test('requires a currency for named OHLC price files and rejects conflicting closes',()=>{
  const prices='Date,Open,High,Low,Close,Adj Close,Volume\n2026-01-03,3,7,2,5,4,10\n';
  assert.throws(()=>parseStatement('TEST.csv',bytes(prices)),/single-instrument/);
  const parsed=parseStatement('stock-TEST-USD.csv',bytes(prices));
  assert.equal(parsed.rows[0].data.Close,'5');
  assert.equal(parsed.rows[0].data.Currency,'USD');
  assert.throws(()=>parseStatement('prices.csv',bytes('Instrument,Date,Close,Currency\nstock:TEST,2026-01-03,5,EUR\nstock:TEST,2026-01-03,6,EUR\n')),/Conflicting closing prices/);
});

test('uses a wallet credit’s reported native value for portfolio pricing without treating it as acquisition cost',()=>{
  const {workspace,add}=fixture();
  const header='Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n';
  add('crypto_sample.csv',header+'2026-01-03 12:00:00,Reward,TEST,4,,,EUR,20,22,promotion_reward,\n');
  const current=state(workspace,2026);
  assert.equal(current.holdings[0].value,'20.00');
  assert.equal(current.holdings[0].provider,'Statement valuation');
  assert.equal(current.holdings[0].estimated,true);
  assert.equal(current.events[0].basisEur,undefined);
  assert.equal(current.tax.income[0].state,'unresolved');
});

test('unexplained negative investments stay visible but cannot reduce reconstructed value',()=>{
 const workspace=emptyWorkspace();
 const rows=parseStatement('account.csv',Buffer.from(
  'Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n'+
  '2026-02-01,ABC,SELL - MARKET,2,100,200,EUR,1\n')).rows;
 workspace.rows=rows.map(row=>({...row,batchId:'test'}));
 const data=state(workspace,2026);
 assert.equal(data.holdings.find(h=>h.key==='stock:ABC')?.value,null);
 assert.match(data.holdings.find(h=>h.key==='stock:ABC')?.warning??'',/Negative balance/);
 assert.equal(data.accountValues[0].reconstructed,'200.00');
});

test('basket rebalance native valuations can price assets without resolving tax treatment',()=>{
 const workspace=emptyWorkspace();
 workspace.rows=parseStatement('crypto_basket.csv',Buffer.from(
  'Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n'+
  '2026-02-01 10:00:00,Basket rebalance,LINK,2,USD,22,EUR,20,22,finance.crypto_basket.rebalance.credit,\n')).rows.map(row=>({...row,batchId:'test'}));
 const data=state(workspace,2026);
 assert.equal(data.holdings[0].value,'20.00');
 assert.equal(data.holdings[0].provider,'Statement valuation');
 assert.match(data.groups[0].reason,/Basket rebalance/);
});

test('market prices replace stale trade estimates and affect history without changing tax',()=>{
 const {workspace,add}=fixture();
 const today=taxDate(new Date().toISOString());
 const first=shiftDay(today,-10);
 add('trading.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n'+first+',UI,BUY,2,45,90,EUR,1\n');
 const before=state(workspace,Number(today.slice(0,4)));
 assert.equal(before.holdings.find(h=>h.key==='stock:UI')?.value,'90.00');
 workspace.marketSeries={'stock:UI':{request:{provider:'yahoo',symbol:'UI',currency:'EUR'},fetchedAt:new Date().toISOString(),points:[
  {day:shiftDay(today,-5),price:'55',source:'Yahoo Finance close'},
  {day:today,price:'70',source:'Yahoo Finance latest'}
 ]}};
 const current=state(workspace,Number(today.slice(0,4)));
 assert.equal(current.holdings.find(h=>h.key==='stock:UI')?.value,'140.00');
 assert.deepEqual(current.tax,before.tax);
 assert.equal(portfolioHistory(workspace,'',30).history.at(-1)?.day,today);
 assert.equal(portfolioHistory(workspace,'',30).growth.find(item=>item.key==='stock:UI')?.change?.percent,'27.27');
});

test('all-time history starts at the first event in the chosen account',()=>{
 const {workspace,add}=fixture();
 add('trading.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n2020-06-11,TEST,BUY,2,45,91,EUR,1\n');
 workspace.manual.push({id:'manual-test',account:'manual',date:'2022-05-04T12:00:00Z',kind:'TRANSFER_IN',description:'Opening holding',
  symbol:'EUR',assetClass:'cash',quantity:'1',currency:'EUR',gross:'1',fee:'0',valueEur:'1',
  legs:[{asset:'cash:EUR',quantity:'1'}],sourceIds:[],warnings:[],rawKind:'manual'});
 const today=taxDate(new Date().toISOString());
 const all=portfolioHistory(workspace,'','all').history;
 assert.equal(all[0].day,'2020-06-11');
 assert.equal(all.at(-1)?.day,today);
 assert.ok(all.length>365);
 assert.equal(portfolioHistory(workspace,'manual','all').history[0].day,'2022-05-04');
});

test('merchant rules use whole phrases and income rules cannot classify spending',async()=>{
 const {workspace,api}=fixture();
 await api('categories/create',{name:'Auto',direction:'spending'});
 await api('categories/rule',{contains:'Service Garage',category:'Auto',direction:'spending',matchMode:'merchant'});
 await api('categories/rule',{contains:'darba alga',category:'Salary',direction:'income',matchMode:'phrase'});
 await api('daily',{date:'2026-03-01',account:'Checking',kind:'EXPENSE',description:'Service Garage · Card purchase',amount:'20'});
 await api('daily',{date:'2026-03-01',account:'Checking',kind:'EXPENSE',description:'Mobile store · Past receipt from Service Garage',amount:'20'});
 await api('daily',{date:'2026-03-01',account:'Checking',kind:'EXPENSE',description:'Service Garages',amount:'20'});
 await api('daily',{date:'2026-03-01',account:'Checking',kind:'INCOME',description:'Employer · Darba alga',amount:'100'});
 const result=state(workspace,2026);
 assert.equal(result.expenses.rows.find(row=>row.description.startsWith('Service Garage ·'))?.category,'Auto');
 assert.equal(result.expenses.rows.find(row=>row.description.startsWith('Mobile store'))?.category,'Other');
 assert.equal(result.expenses.rows.find(row=>row.description==='Service Garages')?.category,'Other');
 assert.equal(result.income.rows[0].category,'Salary');
 await api('category',{eventId:result.expenses.rows.find(row=>row.description.startsWith('Service Garage ·'))!.eventId,category:'Other'});
 assert.equal(state(workspace,2026).expenses.rows.find(row=>row.description.startsWith('Service Garage ·'))?.category,'Other');
});

test('investment funding counts a manual transfer and its matching deposit once',async()=>{
 const {workspace,api,add}=fixture();
 add('broker.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n2026-03-01,,CASH TOP-UP,,,30,EUR,1\n2026-03-02,,CASH TOP-UP,,,9,EUR,1\n');
 const transfer=(date:string,amount:string)=>api('daily',{date,amount,description:'Investment contribution',kind:'INTERNAL',account:'Checking',destination:'main:revolut'});
 await transfer('2026-03-01','30');
 await transfer('2026-03-03','2');
 const {investmentFunding,expenses}=state(workspace,2026);
 assert.equal(investmentFunding.total,'41.00');
 assert.equal(investmentFunding.unknownSource,1);
 assert.equal(expenses.total,'0.00');
 assert.deepEqual(investmentFunding.sources.find(x=>x.account==='Checking'),{account:'Checking',count:2,total:'32.00'});
});

test('attributes Swedbank micro-investment routing to the source and counts direct pension contributions',()=>{
 const {workspace,add}=fixture();
 add('swed.csv',[
  'Klienta konts;Ieraksta tips;Datums;Saņēmējs/Maksātājs;Informācija saņēmējam;Summa;Valūta;Debets/Kredīts;Arhīva kods;Maksājuma veids;',
  'LV00TEST1234;20;03.01.2026;Account holder;Pārskaitījums Mikroieguldījuma izpildei;5,29;EUR;D;991;INB;',
  'LV00TEST5678;20;03.01.2026;Account holder;Pārskaitījums Mikroieguldījuma izpildei;5,29;EUR;K;992;INB;',
  'LV00TEST5678;20;03.01.2026;Mikroieguldījums Test Fund;;5,29;EUR;D;993;INB;',
  'LV00TEST1234;20;03.01.2026;Regulārais ieguldījums fondā SWEDBANK PENSIJU PLĀNS;;50,00;EUR;D;994;INB;'
 ].join('\n'));
 const data=state(workspace,2026);
 assert.equal(data.investmentFunding.total,'55.29');
 assert.equal(data.investmentFunding.sources.length,1);
 assert.equal(data.investmentFunding.sources[0].count,2);
 assert.equal(data.expenses.total,'0.00');
 assert.equal(data.income.total,'0.00');
});

test('manual EUR balances track later expenses, including new entries on the same day',async()=>{
 const {workspace,api}=fixture();
 const day=taxDate(new Date().toISOString());
 const year=Number(day.slice(0,4));
 await api('account/cash-balance',{displayName:'Cash wallet',amountEur:'100',recordedOn:day});
 const account=state(workspace,year).accounts[0].account;
 const balance=()=>state(workspace,year).accountValues[0].amountEur;
 assert.equal(balance(),'100.00');
 const expense=(amount:string)=>api('daily',{account,amount,date:day,description:'Recorded expense',kind:'EXPENSE',category:'Groceries'});
 await expense('12.50');
 assert.equal(balance(),'87.50');
 assert.equal(state(workspace,year).expenses.total,'12.50');
 await api('account/cash-balance',{account,amountEur:'200',recordedOn:day});
 assert.equal(balance(),'200.00');
 await expense('3');
 assert.equal(balance(),'197.00');
 assert.equal(state(workspace,year).expenses.total,'15.50');
 assert.deepEqual(state(workspace,year).holdings.map(h=>h.key),['cash:EUR']);
});

test('a later EUR closing statement supersedes a manual balance on the same account',async()=>{
 const {workspace,api,add}=fixture();
 const header='Klienta konts;Ieraksta tips;Datums;Saņēmējs/Maksātājs;Informācija saņēmējam;Summa;Valūta;Debets/Kredīts;Arhīva kods;Maksājuma veids;\n';
 add('opening.csv',header+'LV00TEST1234;86;01.01.2026;;Beigu atlikums;50,00;EUR;K;;LS;\n');
 const account=state(workspace,2026).accounts[0].account;
 await api('account/cash-balance',{account,amountEur:'90',recordedOn:'2026-01-02'});
 assert.equal(state(workspace,2026).accountValues[0].amountEur,'90.00');
 add('closing.csv',header+'LV00TEST1234;86;03.01.2026;;Beigu atlikums;25,00;EUR;K;;LS;\n');
 const after=state(workspace,2026).accountValues[0];
 assert.equal(after.amountEur,'25.00');
 assert.equal(after.usesManualBalance,false);
});

test('shows both sides of manual and confirmed statement transfers without guessing ambiguous accounts',async()=>{
  const {workspace,api,add}=fixture();
  const header='Date,Account,Description,Amount,Currency,Kind,Reference\n';
  add('bank.csv',header+[
    '2026-03-01,Checking,Own transfer,-25,EUR,transfer,shared-1',
    '2026-03-01,Savings,Own transfer,25,EUR,transfer,shared-1',
    '2026-03-03,Checking,Own transfer,-30,EUR,transfer,shared-2',
    '2026-03-03,Savings,Own transfer,30,EUR,transfer,shared-2',
    '2026-03-03,Reserve,Own transfer,30,EUR,transfer,shared-2'
  ].join('\n'));
  await api('daily',{kind:'INTERNAL',account:'Cash',destination:'Holiday',date:'2026-03-02',amount:'10',description:'Manual transfer'});
  const data=state(workspace,2026);
  const [debit,credit]=data.events.filter(event=>taxDate(event.date)==='2026-03-01').sort((a,b)=>Number(a.legs[0].quantity)-Number(b.legs[0].quantity));
  assert.deepEqual(data.transfers[debit.id],{from:debit.account,to:credit.account});
  assert.deepEqual(data.transfers[credit.id],data.transfers[debit.id]);
  assert.ok(data.accountValues.find(account=>account.account===debit.account)?.tracked);
  assert.equal(data.accountValues.find(account=>account.account==='Cash')?.tracked,false);
  for(const event of data.events.filter(item=>item.description==='Manual transfer')){
    assert.deepEqual(data.transfers[event.id],{from:'Cash',to:'Holiday'});
  }
  const ambiguous=data.events.find(event=>taxDate(event.date)==='2026-03-03'&&Number(event.legs[0].quantity)<0)!;
  assert.deepEqual(data.transfers[ambiguous.id],{from:ambiguous.account,to:null});
  assert.equal(data.expenses.rows.length,0);
});

test('recognizes Krājrīks withdrawals in existing bank rows without changing deposits or interest',()=>{
  const {workspace,add}=fixture();
  const header='Date,Account,Description,Amount,Currency,Kind,Reference\n';
  add('savings.csv',header+[
    '2026-03-01,Checking,Example customer · Izmaksa no Krājrīka,50,EUR,,r1',
    '2026-03-02,Checking,Interest on savings,1,EUR,,r2',
    '2026-03-03,Checking,EUR Deposit,25,EUR,,r3'
  ].join('\n'));
  const current=state(workspace,2026);
  const event=current.events.find(item=>item.description.endsWith('Izmaksa no Krājrīka'))!;
  assert.equal(event.kind,'INTERNAL');
  assert.deepEqual(current.transfers[event.id],{from:null,to:event.account});
  assert.equal(current.income.rows.some(row=>row.eventId===event.id),false);
  assert.equal(current.pendingCategories.some(row=>row.eventId===event.id),false);
  assert.equal(current.events.find(item=>item.description==='EUR Deposit')?.kind,'INCOME');
  assert.equal(current.income.total,'26.00');
});

test('category confirmation can mark imported cash deposits and debits as transfers within the selected scope',async()=>{
  const {workspace,api,add}=fixture();
  const header='Date,Account,Description,Amount,Currency,Kind,Reference\n';
  add('bank.csv',header+[
    '2026-03-01,Checking,EUR Deposit,-25,EUR,,r1',
    '2026-03-02,Checking,EUR Deposit,-15,EUR,,r2',
    '2026-03-03,Savings,EUR Deposit,-20,EUR,,r3',
    '2026-03-04,Checking,EUR Deposit,10,EUR,,r4',
    '2025-03-05,Checking,EUR Deposit,-5,EUR,,r5'
  ].join('\n'));
  const initial=state(workspace,2026);
  const debit=initial.events.find(event=>event.date.startsWith('2026-03-01'))!;
  const credit=initial.events.find(event=>event.date.startsWith('2026-03-04'))!;
  assert.ok(initial.pendingCategories.some(row=>row.transferable&&row.description==='EUR Deposit'));
  assert.deepEqual(await api('category/transfer?year=2026',{eventId:debit.id,matching:true}),{count:2});
  assert.deepEqual(await api('category/transfer?year=2026',{eventId:credit.id}),{count:1});
  const current=state(workspace,2026);
  assert.equal(current.events.find(event=>event.id===debit.id)?.kind,'INTERNAL');
  assert.deepEqual(current.transfers[debit.id],{from:debit.account,to:null});
  assert.deepEqual(current.transfers[credit.id],{from:null,to:credit.account});
  assert.equal(current.expenses.total,'20.00');
  assert.equal(current.income.total,'0.00');
  assert.equal(state(workspace,2025).expenses.total,'5.00');
  assert.deepEqual(current.accountValues,initial.accountValues);
  assert.equal(current.pendingCategories.some(row=>row.eventId===debit.id||row.eventId===credit.id),false);
});

test('import receipt counts relevant assets and separates this import from existing reviews',()=>{
 const {workspace,add}=fixture();
 add('older.csv','Date,Description,Amount,Currency\n2026-01-03,Existing unexplained entry,-15,EUR\n');
 const batch=add('broker.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n'+
  '2026-01-03,,CASH TOP-UP,,,100,EUR,1\n2026-01-04,TEST,BUY,1,30,30,EUR,1\n');
 const outcome=importOutcome(workspace,[batch.id],2026);
 assert.equal(outcome.transactions,2);
 assert.equal(outcome.instruments,1);
 assert.equal(outcome.categoryCount,0);
 assert.equal(outcome.accounts[0].value,'100.00');
});

test('rule previews count normalized card merchants across years without writing and reject stale approval',async()=>{
 const {workspace,add,vault}=fixture();
 const header='Klienta konts;Ieraksta tips;Datums;Saņēmējs/Maksātājs;Informācija saņēmējam;Summa;Valūta;Debets/Kredīts;Arhīva kods;Maksājuma veids;\n';
 const row=(date:string,label:string,id:string)=>`LV00HABA0000000000001;20;${date};${label};PIRKUMS 123456******4321 ${date} 1.00 EUR (123456) ${label};1,00;EUR;D;${id};CARD;\n`;
 add('swedbank.csv',header+row('01.02.2025','Synthetic Sushi 2','first')+row('01.02.2026','Synthetic Sushi LV-1011 Riga','next'));
 const id=state(workspace,2026).pendingCategories.find(item=>item.direction==='spending')!.eventId;
 const route='category/confirm?year=2026',input={eventId:id,category:'Dining',learn:true};
 const preview=await previewRule(vault,route,input,2026);
 assert.equal(preview.count,2);
 assert.deepEqual(preview.years,['2026','2025']);
 assert.equal(workspace.rules.length,0);
 add('later.csv',header+row('02.02.2026','Synthetic Sushi 3','third'));
 await assert.rejects(savePreviewedRule(vault,route,input,2026,preview.signature),/changed/);
 assert.equal(workspace.rules.length,0);
 const fresh=await previewRule(vault,route,input,2026);
 await savePreviewedRule(vault,route,input,2026,fresh.signature);
 assert.equal(state(workspace,2026).expenses.rows.filter(item=>item.category==='Dining').length,2);
});

test('tax evidence surfaces the settlement gap with matching original rows',()=>{
 const {workspace,add}=fixture();
 add('broker.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n'+
  '2026-01-03,TEST,SELL - MARKET,1,100,100,EUR,1\n');
 const event=state(workspace,2026).events[0];
 const evidence=taxEvidence(workspace,event.id,2026)!;
 assert.equal(evidence.sources[0].filename,'broker.csv');
 assert.deepEqual(evidence.sources[0].fields.find(([label])=>label==='Date'),['Date','2026-01-03']);
 assert(evidence.needed.some(item=>item.includes('settlement record')));
});

test('reconciliation compares provider and replay values on the same recorded day',async()=>{
 const {workspace,api,add}=fixture();
 add('broker.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n'+
  '2026-01-03,,CASH TOP-UP,,,100,EUR,1\n2026-01-04,TEST,BUY,1,30,30,EUR,1\n2026-02-01,,CASH TOP-UP,,,50,EUR,1\n');
 await api('account/valuation',{account:'main:revolut',amountEur:'105',recordedOn:'2026-01-04',source:'Synthetic broker'});
 const [comparison]=reconcileAccountValues(workspace,2026);
 assert.equal(comparison.reconstructed,'150.00');
 assert.equal(comparison.comparison,'100.00');
 assert.equal(comparison.difference,'5.00');
 assert.equal(comparison.cash,'120.00');
 assert.equal(comparison.investments,'30.00');
});

test('one manual tax decision applies to all Rips buybacks and retains record-specific evidence',async()=>{
 const {workspace,api,add}=fixture();
 const header='Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n';
 add('cash_rips.csv',header+Array.from({length:11},(_,index)=>
   `2026-03-01 10:${String(index).padStart(2,'0')}:00,Synthetic buyback,EUR,5,,,EUR,5,5,trading_rips_cash_account_buyback,\n`).join(''));
 add('crypto_sample.csv',header+'2026-03-01 12:00:00,Synthetic acquisition,ETH,0.01,,,EUR,30,31,crypto_deposit,\n');
 const before=state(workspace,2026);
 const group=before.groups.find(item=>item.reason.startsWith('Collectible-card sale'))!;
 assert.equal(group.items.length,11);
 assert.deepEqual(allowedGroupTreatments(group),['income','exempt']);
 assert.deepEqual(allowedGroupTreatments(before.groups.find(item=>item.source==='crypto_deposit')!),[]);
 const first=group.items[0].eventId;
 workspace.reviews.push({eventId:first,basisEur:'3',note:'Previously verified acquisition cost',updatedAt:'2026-03-01T12:00:00Z'});
 const decision={key:group.key,count:11,version:reviewGroupVersion(group),treatment:'income',note:'Verified shared provider evidence'};
 await assert.rejects(api('review/group?year=2026',{...decision,version:'a'.repeat(64)}),/changed/);
 await assert.rejects(api('review/group?year=2026',{...decision,treatment:'rebate'}),/does not apply/);
 assert.equal(workspace.reviews.length,1);
 await api('review/group?year=2026',decision);
 assert.equal(workspace.reviews.length,11);
 assert(workspace.reviews.every(item=>item.treatment==='income'&&item.note===decision.note));
 assert.equal(workspace.reviews.find(item=>item.eventId===first)?.basisEur,'3');
 assert.equal(state(workspace,2026).groups[0].source,'crypto_deposit');
 assert.equal(workspace.history.filter(item=>item.action==='review.group').length,1);
});

test('CSV and CAMT exports deduplicate by bank reference and keep one account across labels',()=>{
 const {workspace}=fixture();
 const iban='LV00TEST0000000000001';
 const commit=(filename:string,text:string,scope:string)=>{
  const preview=previewImport(workspace,filename,bytes(text),scope,[]);
  commitImport(workspace,[preview.id]);
  return preview;
 };
 commit('bank.csv',`Date,Account,Description,Amount,Currency,Reference\n2026-03-01,${iban},Coffee,-5,EUR,REF-4821\n`,'first');
 const camt=`<Document><BkToCstmrStmt><Stmt><Acct><Id><IBAN>${iban}</IBAN></Id></Acct><Ntry><Amt Ccy="EUR">5.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-03-01</Dt></BookgDt><AcctSvcrRef>REF-4821</AcctSvcrRef><AddtlNtryInf>CARD PAYMENT</AddtlNtryInf></Ntry></Stmt></BkToCstmrStmt></Document>`;
 assert.equal(commit('bank.xml',camt,'other').preview.duplicates,1);
 assert.equal(state(workspace,2026).expenses.total,'5.00');
});

test('rejects a second copy of the same brokerage file across upload labels',()=>{
 const {workspace,add}=fixture();
 const file='Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n2026-03-01,AAPL,BUY - MARKET,2,100,200,EUR,1\n';
 const first=add('broker.csv',file);
 const same=previewImport(workspace,'renamed.csv',bytes(file),'broker-two',[]);
 assert.equal(same.id,first.id);
 assert.equal(same.duplicate,true);
 assert.equal(state(workspace,2026).holdings.find(item=>item.key==='stock:AAPL')?.quantity,'2');
});

test('confirmed transfer targets match delayed statement receipts and replace imported manual legs',async()=>{
 const {workspace,add,api}=fixture();
 const from='LV00TEST0000000000001',to='LV00TEST0000000000002';
 const header='Date,Account,Description,Amount,Currency,Kind,Reference\n';
 add('bank.csv',header+`2026-03-01,${from},Opening income,1000,EUR,income,9001\n2026-03-02,${from},Move to savings,-100,EUR,transfer,9002\n`);
 add('savings.csv',header+`2026-03-03,${to},Received,100,EUR,income,9003\n`);
 const out=state(workspace,2026).events.find(event=>event.description==='Move to savings')!;
 const savings=bankAccountKey('main',to);
 await api('transfers/target',{eventId:out.id,account:savings});
 await api('daily',{date:'2026-03-02',account:out.account,destination:savings,kind:'INTERNAL',amount:'100',description:'Already imported transfer'});
 const data=state(workspace,2026);
 assert.equal(data.income.total,'1000.00');
 assert.equal(data.expenses.total,'0.00');
 assert.equal(data.events.find(event=>event.id===out.id)?.transfer?.account,savings);
 assert.equal(data.holdings.find(item=>item.account===out.account)?.quantity,'900');
 assert.equal(data.holdings.find(item=>item.account===savings)?.quantity,'100');
});

test('unmatched funding is visible and a holdings snapshot can reconcile against one account',async()=>{
 const {workspace,add,api}=fixture();
 add('broker.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n2026-03-01,,CASH TOP-UP,,,100,EUR,1\n2026-03-02,AAPL,BUY - MARKET,2,50,100,EUR,1\n');
 add('positions.csv','Snapshot Date,Account,Asset Class,Instrument,Name,Quantity,Unit Price,Currency\n2026-03-03,Broker,stock,AAPL,Apple,2,55,EUR\n');
 const before=state(workspace,2026);
 assert.equal(before.transferReview.filter(item=>item.missing==='source').length,1);
 await api('holdings/link',{account:before.snapshotAccounts[0].account,target:'main:revolut'});
 const after=state(workspace,2026);
 assert.deepEqual(after.holdings.filter(item=>item.key==='stock:AAPL').map(item=>[item.account,item.quantity,item.value]),[['main:revolut','2','110.00']]);
});

test('encrypted workspace format restores source rows and deduplicates category names', async()=>{
 const {persistWorkspace,hydrateWorkspace}=await import('../src/lib/vault-format');
 const {workspace,add,api}=fixture();
 add('bank.csv','Date,Description,Amount,Currency,Reference\n2026-03-01,Synthetic card shop,-5,EUR,AB001\n');
 const original=state(workspace,2026);
 workspace.spendingCategories=['Custom','custom'];
 const id=original.expenses.rows[0].eventId;
 await api('category',{eventId:id,category:'custom'});
 const payload=persistWorkspace(workspace);
 assert.equal('rows' in payload,false);
 assert.equal(payload.categoryEntities.filter(item=>item.name.toLowerCase()==='custom').length,1);
 assert.equal('category' in payload.categories[0],false);
 const restored=state(hydrateWorkspace(JSON.parse(JSON.stringify(payload))),2026);
 assert.equal(restored.expenses.rows[0].eventId,id);
 assert.equal(restored.expenses.rows[0].category,'Custom');
 assert.equal(restored.expenses.total,'5.00');
});

test('linked snapshots fill missing instruments and reconcile same-day balances',async()=>{
 const {workspace,add,api}=fixture();
 add('broker.csv','Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate\n2026-01-01,AAA,BUY,2,10,20,EUR,1');
 add('holdings.csv','Snapshot Date,Account,Asset Class,Instrument,Name,Quantity,Unit Price,Currency\n2026-01-02,Broker,stock,BBB,Second,3,7,EUR\n2026-01-02,Broker,stock,AAA,First,4,10,EUR');
 await api('holdings/link',{account:state(workspace,2026).snapshotAccounts[0].account,target:'main:revolut'});
 const data=state(workspace,2026);
 assert.equal(data.holdings.find(h=>h.key==='stock:BBB')?.value,'21.00');
 assert.equal(data.holdings.find(h=>h.key==='stock:AAA')?.quantity,'4');
 assert.equal(data.snapshotDifferences.length,1);
});

test('dated account valuations retain history, reject future reports and remove only the latest',async()=>{
 const {workspace,api}=fixture();
 const account='main:revolut';workspace.accounts.push(defaultAccount(account));
 for(const [recordedOn,amountEur] of [['2025-01-01','500'],['2026-01-01','550']])
  await api('account/valuation',{account,amountEur,recordedOn,source:'Fixture'});
 assert.equal(workspace.accountValuations?.length,2);
 await assert.rejects(api('account/valuation',{account,amountEur:'999',recordedOn:'2099-01-01',source:'Fixture'}));
 await api('account/valuation/remove',{account});
 assert.equal(state(workspace,2026).accountValues[0].amountEur,'500');
});

test('evidence download excludes other years and unrelated audit details',async()=>{
 const {workspace,add}=fixture();
 add('last-year.csv','Date,Description,Amount,Currency,Reference\n2025-04-04,Early store,-3,EUR,REF1');
 add('later.csv','Date,Description,Amount,Currency,Reference\n2026-04-04,Private later store,-3,EUR,REF2');
 workspace.history.push({action:'account.cash-balance',detail:'later private note',createdAt:'2026-06-05'});
 const {createExport}=await import('../src/lib/vault-operations');
 const exported=createExport(workspace,'export/evidence',2025,null).text;
 assert.match(exported,/Early store/);
 assert.doesNotMatch(exported,/later private note|later\.csv|Private later store/);
});

test('custom report analysis drains more than sixteen merchants including abstentions',async t=>{
 const {workspace,add,vault}=fixture();
 const {analyzeCustomView}=await import('../src/lib/custom-views-client');
 const {createCustomView}=await import('../src/lib/custom-views');
 const view=createCustomView({name:'Merchants',direction:'spending',categories:[],autoAi:true,groups:[{id:'shops',name:'Shops'}]});
 workspace.customViews=[view];
 workspace.categoryAiEnabled=true;
 const names=Array.from({length:20},(_,i)=>'Sample shop '+String.fromCharCode(97+i));
 const batch=add('purchases.csv','Date,Description,Amount,Currency,Reference\n'+names.map((name,i)=>'2026-04-04,'+name+',-10,EUR,REF'+i).join('\n'));
 for(const row of workspace.rows)row.data.CategoryMerchant=row.data.Description;
 let calls=0;
 t.mock.method(globalThis,'fetch',async()=>{
   calls++;
   return Response.json({matches:[{entry:0,group:0,reason:'Matched fixture'}]});
 });
 const result=await analyzeCustomView(vault,view.id,2026,[batch.id]);
 assert.deepEqual(result,{reviewed:20,suggested:2});
 assert.equal(calls,2);
 assert.deepEqual(await analyzeCustomView(vault,view.id,2026,[batch.id]),{reviewed:0,suggested:0});
 assert.equal(calls,2);
});

test('older vaults restore surviving valuation history without reviving removed observations',async()=>{
 const {workspace}=fixture();
 delete workspace.datedValuations;
 const first={account:'main:revolut',source:'Statement',amountEur:'123',recordedOn:'2024-01-01'};
 const second={...first,amountEur:'456',recordedOn:'2025-01-01'};
 const last={...first,amountEur:'567',recordedOn:'2026-01-01'};
 workspace.accountValuations=[last];
 workspace.history=[{action:'account.valuation',detail:first,createdAt:first.recordedOn},
  {action:'account.valuation.remove',detail:{account:first.account},createdAt:first.recordedOn},
  {action:'account.valuation',detail:second,createdAt:second.recordedOn}];
 const {hydrateWorkspace,persistWorkspace}=await import('../src/lib/vault-format');
 const restored=hydrateWorkspace(persistWorkspace(workspace));
 assert.deepEqual(restored.accountValuations,[second,last]);
});

test('imports Revolut Personal balances and pairs savings across separate overlapping exports',()=>{
 const {workspace,add}=fixture();
 const header='Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance\n';
 const transfer='Transfer,Current,2026-03-02 12:00:00,2026-03-02 12:00:00,Synthetic reserve,-25,0,EUR,COMPLETED,75\n';
 const spending='Card Payment,Current,2026-03-02 14:00:00,2026-03-02 14:00:00,Synthetic shop,-10,0.5,EUR,COMPLETED,64.5\n';
 const pending='Card Payment,Current,2026-03-02 16:00:00,,Synthetic pending,-7,0,EUR,PENDING,\n';
 const savings='Transfer,Savings,2026-03-02 12:00:00,2026-03-02 12:00:00,Synthetic reserve,25,0,EUR,COMPLETED,25\n';
 const first=add('download.csv',header+transfer+spending+pending);
 assert.equal(first.preview.profileName,'Revolut Personal');
 assert.match(first.preview.warnings!.join(' '),/1 Revolut entries skipped/);
 add('overlap.csv',header+transfer+savings);
 const result=state(workspace,2026);
 assert.equal(result.events.length,3);
 assert.equal(result.events.filter(event=>event.transfer?.peerId).length,2);
 assert.equal(result.expenses.total,'10.50');
 assert.equal(result.income.total,'0.00');
 for(const [name,value] of [['Revolut Current','64.50'],['Revolut Savings','25.00']]){
  const account=result.accounts.find(item=>item.displayName===name);
  assert.equal(result.accountValues.find(item=>item.account===account?.account)?.amountEur,value);
 }
});

test('when later AI batches reuse a proposed category it stays reviewable until approved',async context=>{
 const {workspace,add,vault}=fixture();
 workspace.categoryAiEnabled=true;
 add('bank.csv','Date,Description,Amount,Currency,Merchant\n'+Array.from('abcdefghijklmnopq',letter=>
  '2026-01-03,Tessel '+letter+',-3,EUR,Tessel '+letter).join('\n'));
 let calls=0;
 context.mock.method(globalThis,'fetch',async (_url:RequestInfo|URL,options?:RequestInit)=>{
  const input=categoryAiRequest.parse(JSON.parse(String(options?.body)));
  if(calls++)assert.ok(input.categories.spending.includes('Cycling'));
  return Response.json(input.entries.map(row=>({...row,category:'Cycling',confidence:'high',alias:null,proposed:calls===1})));
 });
 await analyzeCategories(vault,2026);
 const data=state(workspace,2026);
 assert.equal(calls,2);
 assert.equal(data.aiReviewedCategories.length,17);
 assert.ok(data.aiReviewedCategories.every(row=>row.proposed));
 assert.equal(data.pendingCategories.length,0);
 assert.ok(!data.spendingCategories.includes('Cycling'));
});

test('missing tax answers stay pending, but an explicit abstention moves to manual review',async context=>{
 const {workspace,add,vault}=fixture();
 workspace.categoryAiEnabled=true;
 add('crypto_sample.csv','Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n'+
  '2026-01-03 12:00:00,Reward,ETH,0.01,,,EUR,21,23,promotion_reward,\n'+
  '2026-01-04 12:00:00,Purchase cashback,ETH,0.01,,,EUR,2,2,card_cashback,\n');
 let calls=0;
 context.mock.method(globalThis,'fetch',async (_url:RequestInfo|URL,options?:RequestInit)=>{
  const {entries}=taxAiRequest.parse(JSON.parse(String(options?.body)));
  assert.equal(entries.length,2-calls);
  return Response.json([{id:0,treatment:calls++?null:'income'}]);
 });
 await assert.rejects(analyzeTaxReviews(vault,2026,()=>{}),/omitted/);
 assert.equal(state(workspace,2026).taxAiReviewed.length,1);
 assert.equal(state(workspace,2026).taxAiPending.length,1);
 await analyzeTaxReviews(vault,2026,()=>{});
 assert.equal(state(workspace,2026).taxAiPending.length,0);
 assert.equal(state(workspace,2026).groups.length,2);
 assert.equal(workspace.reviews.length,0);
});

test('transfer analysis retries omitted rows without persisting an invented rejection',async context=>{
 const {workspace,add,vault}=fixture();
 workspace.categoryAiEnabled=true;
 workspace.accounts.push({...defaultAccount('demo-savings'),displayName:'Swedbank Savings'});
 add('swedbank.csv','Klienta konts;Ieraksta tips;Datums;Saņēmējs/Maksātājs;Informācija saņēmējam;Summa;Valūta;Debets/Kredīts;Arhīva kods;Maksājuma veids;\n'+
  'LV00HABA0000000000001;20;01.02.2026;Example;Izmaksa no Krājrīka;55;EUR;K;ref55;TRANSFER;\n');
 let calls=0;
 context.mock.method(globalThis,'fetch',async ()=>Response.json(calls++?[{id:0,suggest:true}]:[]));
 await assert.rejects(analyzeTransferGroups(vault,2026,()=>{}),/omitted/);
 assert.equal(state(workspace,2026).transferAiPending.length,1);
 await analyzeTransferGroups(vault,2026,()=>{});
 assert.equal(state(workspace,2026).transferAiReviewed.length,1);
 assert.equal(Object.keys(workspace.transferRules??{}).length,0);
});
