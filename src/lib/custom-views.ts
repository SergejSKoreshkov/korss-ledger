import {z} from 'zod';
import {D,taxDate} from './money';
import {budgetCategory,budgetDirection} from './engine';
import {categoryMatchText,reusableMerchant} from './category-matching';
import {hash} from './parser';
import type {VaultWorkspace,state} from './vault-workspace';
import type {Event} from './types';

const id=z.string().min(1).max(128);
const name=z.string().trim().min(1).max(80);
const group=z.object({id,name});
export const viewSettings=z.object({name,direction:z.enum(['spending','income','both']),categories:z.array(name).max(100),
 groups:z.array(group).min(1).max(24),autoAi:z.boolean()}).superRefine((value,ctx)=>{
  if(new Set(value.groups.map(group=>group.id)).size!==value.groups.length||
     new Set(value.groups.map(group=>categoryMatchText(group.name))).size!==value.groups.length||
     value.groups.some(group=>['','unassigned'].includes(categoryMatchText(group.name)))){
   ctx.addIssue({code:'custom',message:'Use distinct group names. Unassigned is reserved.'});
  }
 });
export const viewRule=z.object({groupId:id,field:z.enum(['merchant','reference','account','category','type']),value:z.string().trim().min(1).max(160)});
const split=z.array(z.object({groupId:id,basisPoints:z.number().int().min(0).max(10000),amountCents:z.string().regex(/^[1-9]\d{0,29}$/u).optional()})).min(1).max(24);
type Settings=z.infer<typeof viewSettings>;
type Rule=z.infer<typeof viewRule>;
type Allocation=z.infer<typeof split>;
export type ViewDirection='income'|'spending';
export type ViewSuggestion={eventId:string;groupId:string;reason:string;merchant:string;category?:string;direction?:ViewDirection};
type Assignment={eventId:string;parts:Allocation};
type SavedRule=Rule&{id:string};
type Undo={kind:'assign';before:Assignment[];ids:string[]}|{kind:'rule';rule:SavedRule;removed:boolean};
export type CustomView=Settings&{id:string;assignments:Assignment[];rules:SavedRule[];refunds:{refundId:string;purchaseId:string}[];suggestions:ViewSuggestion[];reviewed:string[];undo?:Undo};

type Data=ReturnType<typeof state>;
type Transaction={event:Event;category:string;day:string;direction:ViewDirection;amount:string|null;reference:string;merchant:string};
export type ViewTransaction=Transaction;
export const ruleFields={merchant:'Merchant is',reference:'Reference contains',account:'Account is',category:'Default category is',type:'Transaction type is'} as const;

export function viewTransactions(workspace:VaultWorkspace,data:Data,allYears=false):Transaction[]{
 const events=new Map(data.events.map(event=>[event.id,event]));
 const references=new Map(workspace.rows.map(row=>[row.fingerprint,
  [row.data.Reference,row.data.DocumentNumber,row.data['Transaction Hash'],row.data.Transaction].filter(Boolean).join(' ')]));
 const transaction=(event:Event,category:string,direction:ViewDirection,amount:string|null)=>({
  event,category,direction,amount,day:taxDate(event.date),merchant:data.categoryHints[event.id]||reusableMerchant(event.description),
  reference:event.sourceIds.map(id=>references.get(id)??'').filter(Boolean).join(' ')
 });
 if(allYears){
  const overrides=Object.fromEntries(workspace.categories.map(item=>[item.eventId,item.category]));
  return data.events.flatMap(event=>{
   const direction=budgetDirection(event);
   return direction?[transaction(event,budgetCategory(event,overrides,workspace.rules)??'Other',direction,event.valueEur)]:[];
  });
 }
 return [
  ...data.expenses.rows.flatMap(row=>{const event=events.get(row.eventId);return event?[transaction(event,row.category,'spending',row.amount)]:[];}),
  ...data.income.rows.flatMap(row=>{const event=events.get(row.eventId);return event?[transaction(event,row.category,'income',row.amount)]:[];})
 ].sort((a,b)=>b.day.localeCompare(a.day)||a.event.id.localeCompare(b.event.id));
}
export function inView(view:Settings,row:Transaction){
 return (view.direction==='both'||view.direction===row.direction)&&(!view.categories.length||view.categories.includes(row.category));
}
function ruleMatches(rule:Rule,row:Transaction){
 if(rule.field==='account')return rule.value===row.event.account;
 if(rule.field==='category')return rule.value===row.category;
 if(rule.field==='type')return rule.value===row.event.kind;
 if(rule.field==='merchant')return !!row.merchant&&row.merchant===categoryMatchText(rule.value);
 const reference=categoryMatchText(rule.value);
 return !!reference&&(' '+categoryMatchText(row.reference)+' ').includes(' '+reference+' ');
}
function resolver(view:CustomView,rows:Transaction[]){
 const assignments=new Map(view.assignments.map(item=>[item.eventId,item.parts]));
 const refunds=new Map(view.refunds.map(item=>[item.refundId,item.purchaseId]));
 const byId=new Map(rows.map(row=>[row.event.id,row]));
 const resolve=(row:Transaction,inherit=true):{parts:Allocation;reason:string}=>{
  const assigned=assignments.get(row.event.id);
  if(assigned)return {parts:assigned,reason:'Manual'};
  const purchase=inherit?byId.get(refunds.get(row.event.id)??''):undefined;
  if(purchase){
   const original=resolve(purchase,false);
   if(original.parts.length)return {...original,reason:'Linked refund'};
  }
  const matches=view.rules.filter(rule=>ruleMatches(rule,row));
  const groups=[...new Set(matches.map(item=>item.groupId))];
  return {parts:groups.length===1?[{groupId:groups[0],basisPoints:10000}]:[],
   reason:groups.length>1?'Conflicting rules':matches.length?ruleFields[matches[0].field]+' '+matches[0].value:'Unassigned'};
 };
 return resolve;
}
export function currentSuggestion(item:ViewSuggestion|undefined,row:ViewTransaction){
 return item&&item.merchant===row.merchant&&(!item.category||item.category===row.category)&&(!item.direction||item.direction===row.direction)?item:undefined;
}
export function customViewReport(view:CustomView,rows:Transaction[],filters:{account:string;month:string},history=rows){
 const resolve=resolver(view,history);
 const aggregates=new Map([...view.groups,{id:'',name:'Unassigned'}].map(group=>[group.id,{...group,spending:D(0),income:D(0),count:0}]));
 const months=Array.from({length:12},(_,i)=>({month:i+1,groups:new Map<string,{spending:ReturnType<typeof D>;income:ReturnType<typeof D>}>()}));
 const suggestions=new Map(view.suggestions.map(item=>[item.eventId,item]));
 const gross={spending:D(0),income:D(0)};
 const items=rows.filter(row=>inView(view,row)&&(!filters.account||filters.account===row.event.account)&&(!filters.month||row.day.slice(0,7)===filters.month)).map(row=>{
  const {parts,reason}=resolve(row);
  const allocations:Allocation=parts.length?parts:[{groupId:'',basisPoints:10000}];
  const previous=gross[row.direction];
  if(row.amount!==null)gross[row.direction]=previous.plus(row.amount);
  const cents=row.amount===null?null:gross[row.direction].mul(100).round().minus(previous.mul(100).round());
  const fixed=allocations.every(part=>part.amountCents)?allocations.reduce((sum,part)=>sum.plus(part.amountCents!),D(0)):null;
  let allocated=D(0),weight=D(0);
  const shares=allocations.map(part=>{
   weight=weight.plus(fixed?part.amountCents!:part.basisPoints);
   const cumulative=cents?.mul(weight).div(fixed??10000).round()??null;
   const amount=cumulative?.minus(allocated).div(100)??null;
   if(cumulative!==null)allocated=cumulative;
   const group=aggregates.get(part.groupId)!;
   group.count++;
   if(amount!==null){
    group[row.direction]=group[row.direction].plus(amount);
    const bucket=months[Number(row.day.slice(5,7))-1].groups;
    const monthly=bucket.get(part.groupId)??{spending:D(0),income:D(0)};
    monthly[row.direction]=monthly[row.direction].plus(amount);
    bucket.set(part.groupId,monthly);
   }
   return {id:part.groupId,name:group.name,amount:amount?.toFixed(2)??null};
  });
  return {...row,shares,reason,suggestion:reason==='Unassigned'?currentSuggestion(suggestions.get(row.event.id),row):undefined};
 });
 const groups=[...aggregates.values()];
 const total=(direction:ViewDirection)=>groups.reduce((sum,item)=>sum.plus(item[direction]),D(0)).toFixed(2);
 return {items,groups:groups.map(group=>({...group,spending:group.spending.toFixed(2),income:group.income.toFixed(2)})),
  months:months.map(month=>({month:month.month,groups:Object.fromEntries([...month.groups].map(([key,row])=>[key,{spending:row.spending.toFixed(2),income:row.income.toFixed(2)}]))})),
  spending:total('spending'),income:total('income'),missing:items.filter(row=>row.amount===null).length};
}
export function previewViewRule(view:CustomView,history:Transaction[],input:unknown){
 const rule=viewRule.parse(input);
 if(!view.groups.some(group=>group.id===rule.groupId))throw Error('Choose a group in this view.');
 if(['merchant','reference'].includes(rule.field)&&categoryMatchText(rule.value).length<2)throw Error('Enter at least two letters or digits.');
 const scoped=history.filter(row=>inView(view,row));
 const eligible=scoped.filter(row=>ruleMatches(rule,row));
 const before=resolver(view,history);
 const after=resolver({...view,rules:[...view.rules,{...rule,id:'preview'}]},history);
 const matched=new Set(eligible.map(row=>row.event.id));
 const impact=scoped.map(row=>({row,before:before(row),after:after(row)})).filter(item=>matched.has(item.row.event.id)||
  JSON.stringify(item.before)!==JSON.stringify(item.after));
 return {rule,count:eligible.length,changes:impact.filter(item=>JSON.stringify(item.before.parts)!==JSON.stringify(item.after.parts)).length,
  conflicts:impact.filter(item=>item.after.reason==='Conflicting rules').length,
  examples:eligible.slice(0,5).map(row=>({description:row.event.description,day:row.day})),
  token:hash(JSON.stringify([view.id,rule,impact.map(item=>[item.row.event.id,item.before.parts,item.after.parts])]))};
}
export function createCustomView(settings:unknown,previous?:CustomView):CustomView{
 const values=viewSettings.parse(settings);
 if(previous?.groups.some(group=>!values.groups.some(next=>next.id===group.id)))throw Error('Keep existing groups when editing this view.');
 return {...(previous??{id:crypto.randomUUID(),assignments:[],rules:[],refunds:[],suggestions:[],reviewed:[]}),...values};
}
export function assignCustomView(view:CustomView,eventIds:string[],parts:Allocation|null,history:Transaction[]){
 if(!eventIds.length||eventIds.length>500)throw Error('Select between 1 and 500 transactions.');
 const eligible=new Map(history.filter(row=>inView(view,row)).map(row=>[row.event.id,row]));
 const ids=[...new Set(eventIds)];
 if(ids.some(id=>!eligible.has(id)))throw Error('A transaction no longer matches this view.');
 if(parts){
  split.parse(parts);
  if(new Set(parts.map(item=>item.groupId)).size!==parts.length||
   parts.some(item=>!view.groups.some(group=>group.id===item.groupId)))throw Error('Choose distinct groups in this view.');
  if(parts.some(item=>item.amountCents)){
   const total=parts.reduce((sum,item)=>sum.plus(item.amountCents??0),D(0));
   const amount=ids.length===1?eligible.get(ids[0])?.amount:null;
   if(!amount||parts.some(item=>!item.amountCents)||!total.eq(D(amount).abs().mul(100).round()))throw Error('Split amounts must equal the transaction total.');
  }else if(parts.some(item=>!item.basisPoints)||parts.reduce((sum,item)=>sum+item.basisPoints,0)!==10000){
   throw Error('Split percentages must add up to 100%.');
  }
 }
 view.undo={kind:'assign',before:view.assignments.filter(item=>ids.includes(item.eventId)),ids};
 view.assignments=view.assignments.filter(item=>!ids.includes(item.eventId));
 if(parts)view.assignments.push(...ids.map(eventId=>({eventId,parts})));
}
export function undoCustomView(view:CustomView){
 const undo=view.undo;
 if(!undo)return;
 if(undo.kind==='assign')view.assignments=[...view.assignments.filter(item=>!undo.ids.includes(item.eventId)),...undo.before];
 else if(undo.removed)view.rules.push(undo.rule);
 else view.rules=view.rules.filter(rule=>rule.id!==undo.rule.id);
 delete view.undo;
}

export function getCustomView(workspace:VaultWorkspace,id:string){
 const view=workspace.customViews?.find(item=>item.id===id);
 if(!view)throw Error('This custom view was removed.');
 return view;
}
export function saveViewRule(view:CustomView,rows:Transaction[],rule:unknown,token:string){
 const preview=previewViewRule(view,rows,rule);
 if(preview.token!==token)throw Error('The affected transactions changed. Preview the rule again.');
 if(view.rules.some(item=>item.field===preview.rule.field&&item.groupId===preview.rule.groupId&&item.value===preview.rule.value)){
  throw Error('This rule already exists.');
 }
 const saved={...preview.rule,id:crypto.randomUUID()};
 view.rules.push(saved);
 view.undo={kind:'rule',rule:saved,removed:false};
}
export function removeViewRule(view:CustomView,id:string){
 const rule=view.rules.find(item=>item.id===id);
 if(!rule)throw Error('This rule was already removed.');
 view.rules=view.rules.filter(item=>item.id!==id);
 view.undo={kind:'rule',rule,removed:true};
}
export function refundPurchases(view:CustomView,refund:Transaction,history:Transaction[]){
 if(refund.event.kind!=='REFUND')return [];
 return history.filter(row=>inView(view,row)&&row.event.kind==='EXPENSE'&&row.event.account===refund.event.account&&
  row.event.currency===refund.event.currency&&row.event.date<=refund.event.date).sort((a,b)=>b.event.date.localeCompare(a.event.date));
}
export function linkCustomRefund(view:CustomView,refundId:string,purchaseId:string,history:Transaction[]){
 const refund=history.find(row=>row.event.id===refundId);
 if(!refund||!inView(view,refund)||refund.event.kind!=='REFUND'||
  (purchaseId&&!refundPurchases(view,refund,history).some(row=>row.event.id===purchaseId)))throw Error('Choose an earlier purchase in this view from the same account and currency.');
 view.refunds=view.refunds.filter(item=>item.refundId!==refundId);
 if(purchaseId)view.refunds.push({refundId,purchaseId});
}
export function unassignedViewRows(view:CustomView,history:Transaction[]){
 const resolve=resolver(view,history);
 return history.filter(row=>inView(view,row)&&resolve(row).reason==='Unassigned');
}
export function reviewViewSuggestions(view:CustomView,ids:string[],accept:boolean,history:Transaction[]){
 const pending=view.suggestions.filter(item=>ids.includes(item.eventId));
 if(!pending.length||pending.length!==ids.length)throw Error('Suggestions changed. Check the current list.');
 if(accept){
  const unresolved=new Map(unassignedViewRows(view,history).map(row=>[row.event.id,row]));
  const assignments=pending.filter(item=>{
   const row=unresolved.get(item.eventId);
   return row&&currentSuggestion(item,row)&&view.groups.some(group=>group.id===item.groupId);
  });
  if(assignments.length!==pending.length)throw Error('A suggestion no longer applies. Dismiss it or review the updated transactions.');
  view.undo={kind:'assign',before:[],ids:assignments.map(item=>item.eventId)};
  view.assignments.push(...assignments.map(item=>({eventId:item.eventId,parts:[{groupId:item.groupId,basisPoints:10000}]})));
 }
 view.reviewed=[...new Set([...view.reviewed,...pending.map(item=>item.eventId)])];
 view.suggestions=view.suggestions.filter(item=>!ids.includes(item.eventId));
}
