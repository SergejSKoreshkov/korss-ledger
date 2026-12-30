import {z} from 'zod';
import {createCustomView,currentSuggestion,getCustomView,reviewViewSuggestions,unassignedViewRows,viewSettings,viewTransactions} from './custom-views';
import {state,type VaultWorkspace} from './vault-workspace';
import {check,digest,id,page,pageYear,read,select,selected,signature,small,write,year} from './mcp-action';

function viewQueue(w:VaultWorkspace,v:{viewId:string;year:number}){
 const view=getCustomView(w,v.viewId);
 const history=viewTransactions(w,state(w,v.year),true);
 const reviewed=new Set(view.reviewed);
 const staged=new Map(view.suggestions.map(s=>[s.eventId,s]));
 const items=unassignedViewRows(view,history).flatMap(row=>{
  if(!row.day.startsWith(String(v.year))||reviewed.has(row.event.id))return [];
  const suggestion=currentSuggestion(staged.get(row.event.id),row);
  const fields={eventId:row.event.id,day:row.day,direction:row.direction,category:row.category,merchant:row.merchant,
   description:small(row.event.description),account:row.event.account,suggestion};
  return [{...fields,id:signature(view.id,view.name,view.groups,fields)}];
 });
 return {view,history,items};
}
const groupName=viewSettings.shape.name;
export const viewTools=[
 write('create_custom_view','Create a report with named groups and optional category filters. Automatic cloud analysis stays off.',
  z.strictObject({name:groupName,direction:viewSettings.shape.direction,categories:viewSettings.shape.categories.default([]),
   groups:z.array(groupName).min(1).max(24)}),async(w,v)=>{
   const data=state(w,new Date().getFullYear());
   const known=v.direction==='income'?data.incomeCategories:v.direction==='spending'?data.spendingCategories:[...data.spendingCategories,...data.incomeCategories];
   check(v.categories.every(c=>known.includes(c)),'Choose categories available in this direction.');
   check(!w.customViews?.some(view=>view.name.toLowerCase()===v.name.toLowerCase()),'Choose a distinct report name.');
   const view=createCustomView({...v,groups:v.groups.map(name=>({id:crypto.randomUUID(),name})),autoAi:false});
   (w.customViews??=[]).push(view);
   return {message:'Create report “'+v.name+'” · '+v.direction+' · '+(v.categories.join(', ')||'all categories')+'?\nGroups · '+v.groups.join(', '),result:{id:view.id}};
  }),
 read('list_custom_view_items','Read unassigned transactions and staged group suggestions in a report. Use the current item ids for edits.',
  pageYear.extend({viewId:id}),(w,v)=>page(viewQueue(w,v).items,v.offset)),
 write('suggest_view_groups','Stage group assignments for unassigned report items. Uses groupId from list_custom_views.',
  z.strictObject({viewId:id,year,items:z.array(z.strictObject({id:digest,groupId:id,reason:z.string().trim().min(1).max(160)})).min(1).max(50)}),async(w,v)=>{
   const {view,items}=viewQueue(w,v);
   const rows=select(items,v.items.map(i=>i.id),i=>i.id);
   const ids=new Set(rows.map(i=>i.eventId));
   view.suggestions=view.suggestions.filter(i=>!ids.has(i.eventId));
   const lines=rows.map(({eventId,merchant,category,direction,suggestion,description},i)=>{
    const {groupId,reason}=v.items[i];
    const group=view.groups.find(g=>g.id===groupId);
    check(group&&!suggestion);
    view.suggestions.push({eventId,groupId,merchant,category,direction,reason});
    return description+' → '+group.name+' · '+reason;
   });
   return {message:'Stage assignments in “'+view.name+'”?\n'+lines.join('\n'),result:{staged:rows.length}};
  }),
 write('review_view_suggestions','Approve or dismiss current staged report items without changing their spending or income category.',
  selected.extend({viewId:id}),async(w,v)=>{
   const {view,history,items}=viewQueue(w,v);
   const rows=select(items.filter(i=>i.suggestion),v.ids,i=>i.id);
   const lines=rows.map(row=>row.day+' · '+row.description+' → '+view.groups.find(g=>g.id===row.suggestion!.groupId)?.name);
   reviewViewSuggestions(view,rows.map(row=>row.eventId),v.decision==='approve',history);
   return {message:(v.decision==='approve'?'Apply':'Dismiss')+' assignments in “'+view.name+'”?\n'+lines.join('\n'),result:{decision:v.decision,count:rows.length}};
  })
];
