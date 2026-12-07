import test from 'node:test';
import assert from 'node:assert/strict';
import {commitImport, emptyWorkspace, previewImport, state} from '../src/lib/vault-workspace';
import {workspaceActions} from '../src/lib/vault-operations';
import type {ClientVault} from '../src/lib/vault-client';
import {categoryAiRequest,sanitizeCategorySuggestions} from '../src/lib/category-ai';
import {analyzeCategories} from '../src/lib/category-ai-client';

function fixture(){
  const workspace=emptyWorkspace();
  workspace.categoryAiEnabled=true;
  const vault={accountId:()=>'synthetic',read:async operation=>operation(workspace),update:async operation=>operation(workspace)} as ClientVault;
  const api=workspaceActions(vault);
  const add=(lines:string[])=>{
    const preview=previewImport(workspace,'bank.csv',new TextEncoder().encode('Date,Description,Amount,Currency,Merchant\n'+lines.join('\n')),'main',[]);
    commitImport(workspace,[preview.id]);
  };
  return {workspace,api,add,vault};
}
type Reply={merchant:string;direction:'spending'|'income';category:string|null;new_category?:string|null;confidence:'high'|'low';alias:null};
function mockAi(context:{mock:{method:(...args:never[])=>unknown}},answer:(merchant:string)=>Omit<Reply,'merchant'|'direction'|'alias'>|null){
  const calls:string[][]=[];
  (context.mock.method as unknown as (target:object,name:string,impl:unknown)=>void)(globalThis,'fetch',async (_url:unknown,options?:RequestInit)=>{
    const input=categoryAiRequest.parse(JSON.parse(String(options?.body)));
    calls.push(input.entries.map(entry=>entry.merchant));
    const raw=input.entries.flatMap(entry=>{const reply=answer(entry.merchant);return reply?[{...entry,alias:null,new_category:null,...reply}]:[];});
    return Response.json(sanitizeCategorySuggestions(input,raw));
  });
  return calls;
}

test('the AI can propose a new reusable category, merged across near-duplicate spellings',async context=>{
  const {workspace,api,add,vault}=fixture();
  add(['2026-03-01,Paws Clinic,-40,EUR,Paws Clinic','2026-03-02,Pet Planet,-15,EUR,Pet Planet','2026-03-03,Paws Clinic,-35,EUR,Paws Clinic']);
  mockAi(context,merchant=>({category:null,new_category:merchant==='paws clinic'?'Pets':'pet',confidence:'high'}));
  await analyzeCategories(vault,2026);
  const review=state(workspace,2026);
  assert.deepEqual(review.aiReviewedCategories.map(row=>[row.category,row.proposed]),[['Pets',true],['Pets',true]]);
  await api('category/apply-ai?year=2026',{version:review.aiReviewVersion});
  const after=state(workspace,2026);
  assert.ok(after.spendingCategories.includes('Pets'));
  assert.deepEqual(after.expenses.categories.find(item=>item.name==='Pets'),{name:'Pets',total:'90.00'});
});

test('sanitizing drops proposals that duplicate an existing category or name a merchant badly',()=>{
  const input=categoryAiRequest.parse({purpose:'classify',entries:[{merchant:'fresh mart',direction:'spending'},{merchant:'odd shop',direction:'spending'}],
    categories:{spending:['Groceries'],income:[]}});
  const result=sanitizeCategorySuggestions(input,[
    {merchant:'fresh mart',direction:'spending',category:null,new_category:'grocery',confidence:'high',alias:null},
    {merchant:'odd shop',direction:'spending',category:null,new_category:'Other',confidence:'low',alias:null}
  ]);
  assert.deepEqual(result.map(item=>[item.category,item.proposed??false]),[['Groceries',false],[null,false]]);
});

test('low-confidence suggestions apply only to their entries, never as rules, and can be skipped or rejected',async context=>{
  const {workspace,api,add,vault}=fixture();
  add(['2026-03-01,Lumen Store,-10,EUR,Lumen Store','2026-03-02,Corvid Ltd,-5,EUR,Corvid Ltd','2026-03-03,Brass Works,-7,EUR,Brass Works']);
  mockAi(context,merchant=>merchant==='lumen store'?{category:'Shopping',confidence:'high'}:{category:'Dining',confidence:'low'});
  await analyzeCategories(vault,2026);
  const review=state(workspace,2026);
  assert.deepEqual(review.aiReviewedCategories.map(row=>row.confidence),['low','low','high']);
  const brass=review.aiReviewedCategories.find(row=>row.description.startsWith('Brass'))!;
  await api('category/reject-ai?year=2026',{eventId:brass.eventIds[0]});
  const pending=state(workspace,2026);
  const corvid=pending.aiReviewedCategories.find(row=>row.description.startsWith('Corvid'))!;
  await api('category/apply-ai?year=2026',{version:pending.aiReviewVersion,exclude:[]});
  const after=state(workspace,2026);
  assert.deepEqual(workspace.rules.map(rule=>rule.category),['Shopping']);
  assert.equal(after.expenses.rows.find(row=>row.eventId===corvid.eventIds[0])?.category,'Dining');
  assert.ok(after.pendingCategories.some(row=>row.description.startsWith('Brass')),'a rejected suggestion returns to manual review');
  assert.equal(after.aiReviewedCategories.length,0);
});

test('a merchant the AI could not match is asked again after the category list changes',async context=>{
  const {workspace,api,add,vault}=fixture();
  add(['2026-03-01,Kiln Studio,-60,EUR,Kiln Studio']);
  const calls=mockAi(context,()=>null);
  await analyzeCategories(vault,2026);
  assert.equal(await analyzeCategories(vault,2026),0);
  await api('category/confirm?year=2026',{eventId:state(workspace,2026).events.find(event=>event.description==='Kiln Studio')!.id,newCategory:'Hobbies',learn:false});
  add(['2026-03-05,Kiln Studio Two,-30,EUR,Kiln Studio']);
  assert.equal(await analyzeCategories(vault,2026),1);
  assert.deepEqual(calls,[['kiln studio'],['kiln studio']]);
});
