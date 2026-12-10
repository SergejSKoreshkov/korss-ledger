import test from 'node:test';
import assert from 'node:assert/strict';
import {assignCustomView,createCustomView,customViewReport,linkCustomRefund,previewViewRule,removeViewRule,
 reviewViewSuggestions,saveViewRule,undoCustomView,viewTransactions} from '../src/lib/custom-views';
import {emptyWorkspace,state} from '../src/lib/vault-workspace';
import {hydrateWorkspace,persistWorkspace} from '../src/lib/vault-format';
import type {Event} from '../src/lib/types';

function fixture(){
 const workspace=emptyWorkspace();
 function entry(id:string,description:string,kind:Event['kind'],day:string,valueEur:string|null,category='Auto'){
  workspace.manual.push({id,account:'fixture-checking',description,kind,date:day+'T12:00:00Z',valueEur,currency:valueEur===null?'USD':'EUR',
   symbol:'EUR',assetClass:'cash',gross:valueEur??'10',quantity:valueEur??'10',fee:'0',legs:[],sourceIds:[],warnings:[],rawKind:'manual'});
  workspace.categories.push({eventId:id,category});
 }
 entry('car','Volvo Service','EXPENSE','2025-11-03','30.01');
 entry('fuel','Common Fuel Station','EXPENSE','2026-03-04','23.51');
 entry('refund','Refund','REFUND','2026-03-08','9.01');
 entry('parking','Parking','EXPENSE','2026-02-01',null);
 entry('income','Workshop income','INCOME','2026-03-10','100.005','Other');
 entry('transfer','Internal movement','INTERNAL','2026-03-03','1234');
 const view=createCustomView({name:'Car costs',direction:'both',categories:[],autoAi:false,
  groups:[{id:'volvo',name:'Volvo'},{id:'bmw',name:'BMW'}]});
 workspace.customViews=[view];
 const data=state(workspace,2026);
 const rows=viewTransactions(workspace,data);
 const history=viewTransactions(workspace,data,true);
 return {workspace,view,data,rows,history};
}

test('reconciles overlapping views, refunds, exact splits, transfers and missing FX',()=>{
 const {workspace,view,data,rows,history}=fixture();
 assignCustomView(view,['car'],[{groupId:'volvo',basisPoints:10000}],history);
 assignCustomView(view,['fuel'],[{groupId:'volvo',basisPoints:0,amountCents:'1001'},{groupId:'bmw',basisPoints:0,amountCents:'1350'}],history);
 linkCustomRefund(view,'refund','car',history);
 const filter={account:'',month:''};
 const report=customViewReport(view,rows,filter,history);
 assert.equal(report.spending,data.expenses.total);
 assert.equal(report.income,'100.01');
 assert.equal(report.missing,1);
 assert.equal(report.items.length,4);
 assert.deepEqual(report.groups.map(item=>item.spending),['1.00','13.50','0.00']);
 assert.equal(customViewReport(view,rows,{...filter,month:'2026-03'},history).missing,0);
 const second=createCustomView({...view,name:'Another view',direction:'spending',categories:['Auto']});
 assignCustomView(second,['fuel'],[{groupId:'bmw',basisPoints:10000}],history);
 assert.equal(customViewReport(second,rows,filter,history).groups[1].spending,'23.51');
 workspace.customViews!.push(second);
 const restored=hydrateWorkspace(persistWorkspace(workspace));
 assert.deepEqual(restored.customViews,[view,second]);
 assert.equal(state(restored,2026).expenses.total,data.expenses.total);
});

test('rule previews detect changes, manual assignment takes precedence, and undo restores rules',()=>{
 const {view,rows,history}=fixture();
 const rule={groupId:'volvo',field:'merchant',value:'Common Fuel Station'};
 const preview=previewViewRule(view,history,rule);
 assert.equal(preview.count,1);
 assert.equal(preview.changes,1);
 saveViewRule(view,history,rule,preview.token);
 const competing={...rule,groupId:'bmw'};
 const second=previewViewRule(view,history,competing);
 assert.equal(second.conflicts,1);
 assignCustomView(view,['fuel'],[{groupId:'volvo',basisPoints:6000},{groupId:'bmw',basisPoints:4000}],history);
 assert.throws(()=>saveViewRule(view,history,competing,second.token),/changed/);
 const read=()=>customViewReport(view,rows,{account:'',month:''},history).items.find(row=>row.event.id==='fuel')!;
 assert.deepEqual(read().shares.map(part=>part.amount),['14.11','9.40']);
 undoCustomView(view);
 saveViewRule(view,history,competing,second.token);
 assert.equal(read().reason,'Conflicting rules');
 removeViewRule(view,view.rules[0].id);
 assert.equal(read().shares[0].name,'BMW');
 undoCustomView(view);
 assert.equal(read().reason,'Conflicting rules');
});

test('AI suggestions only change the report after explicit approval and can be undone',()=>{
 const {view,rows,history}=fixture();
 view.suggestions.push({eventId:'fuel',groupId:'volvo',reason:'Fixture evidence',merchant:'common fuel station'});
 const read=()=>customViewReport(view,rows,{account:'',month:''},history).items.find(row=>row.event.id==='fuel')!;
 assert.equal(read().shares[0].name,'Unassigned');
 assert.equal(read().suggestion?.reason,'Fixture evidence');
 reviewViewSuggestions(view,['fuel'],true,history);
 assert.equal(read().shares[0].name,'Volvo');
 assert.deepEqual(view.reviewed,['fuel']);
 undoCustomView(view);
 assert.equal(read().shares[0].name,'Unassigned');
});
