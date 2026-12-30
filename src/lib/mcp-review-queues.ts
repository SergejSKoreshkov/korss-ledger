import {z} from 'zod';
import {aiCategoryLabel,categoryNameKey,categorySuggestionKey} from './category-matching';
import {hash} from './parser';
import {taxReviewSteps} from './tax-review-ai';
import {state,type VaultWorkspace} from './vault-workspace';
import {rejectSuggestions} from './vault-operations';
import {simulateRule} from './workspace-insights';
import {check,digest,id,offset,operations,page,pageYear,read,select,selected,signature,small,write,year} from './mcp-action';

type Data=ReturnType<typeof state>;
const direction=z.enum(['spending','income']);
const label=z.string().trim().min(1).max(60);
const batch=<T extends z.ZodType>(item:T)=>z.strictObject({year,items:z.array(item).min(1).max(50)});
const categories=(data:Data,side:'income'|'spending')=>side==='income'?data.incomeCategories:data.spendingCategories;
const categoryId=(row:Data['aiReviewedCategories'][number])=>signature(row);
function candidates(data:Data){
 return [...data.categoryCandidates,...data.categoryRetryCandidates].map(row=>({...row,id:signature(row)}));
}
function categoryLine(row:Data['aiReviewedCategories'][number]){
 return row.direction+' · '+small(row.description)+' → '+row.category+(row.proposed?' (new)':'')+' · '+row.eventIds.length+' · '+row.confidence+' confidence';
}

async function applyRules(w:VaultWorkspace,path:string,input:unknown,y:number){
 const {next,preview}=await simulateRule(w,path+'?year='+y,input,y);
 Object.assign(w,next);
 return {count:preview.count,years:preview.years};
}

export const categoryTools=[
 read('list_categories','List available category names for spending or income.',z.strictObject({direction,offset}),
  (w,v)=>page(categories(state(w,new Date().getFullYear()),v.direction),v.offset,50)),
 read('list_category_reviews','List unclassified groups for a year, including manual cases. Use eventId for assignments.',pageYear,
  (w,v)=>page(state(w,v.year).pendingCategories.map(row=>({...row,description:small(row.description)})),v.offset)),
 read('list_category_candidates','List eligible merchant labels across all years for suggest_categories, including prior unanswered cases.',pageYear,
  (w,v)=>page(candidates(state(w,v.year)),v.offset)),
 write('suggest_categories','Stage merchant suggestions across years. Use candidate ids, existing categories or short new names. No assignments yet.',
  batch(z.strictObject({id:digest,category:label,confidence:z.enum(['high','low'])})),async(w,v)=>{
   const data=state(w,v.year);
   const rows=select(candidates(data),v.items.map(item=>item.id),row=>row.id);
   const lines=rows.map(({direction,merchant},i)=>{
    const {category,confidence}=v.items[i];
    const existing=categories(data,direction).find(name=>categoryNameKey(name)===categoryNameKey(category));
    check(categoryNameKey(category)!=='other'&&(existing||aiCategoryLabel.test(category)),'Choose a specific category name.');
    const key=categorySuggestionKey(direction,merchant);
    (w.categorySuggestions??={})[key]={direction,merchant,category:existing??category,proposed:!existing,confidence,alias:null};
    return direction+' · '+merchant+' → '+(existing??category+' (new)')+' · '+confidence;
   });
   return {message:'Stage category suggestions for review across all years?\n'+lines.join('\n'),result:{staged:lines.length}};
  }),
 read('list_category_suggestions','List staged AI category groups across all years with current ids for approval or dismissal.',pageYear,
  (w,v)=>page(state(w,v.year).aiReviewedCategories.map(row=>({id:categoryId(row),eventId:row.eventIds[0],count:row.eventIds.length,
   direction:row.direction,description:small(row.description),category:row.category,confidence:row.confidence,proposed:row.proposed})),v.offset)),
 write('review_category_suggestions','Approve selected groups across years and learn safe high confidence rules, or dismiss selected suggestions.',selected,async(w,v)=>{
  const data=state(w,v.year);
  const rows=select(data.aiReviewedCategories,v.ids,categoryId);
  let impact;
  if(v.decision==='approve'){
   impact=await applyRules(w,'category/apply-ai',{version:data.aiReviewVersion,include:rows.map(row=>row.eventIds[0])},v.year);
  }else{
   const keys=new Set(rows.flatMap(row=>row.suggestionKeys));
   check(!data.aiReviewedCategories.some(row=>!rows.includes(row)&&row.suggestionKeys.some(key=>keys.has(key))),
    'This merchant has other suggestions. Select all groups for the same merchant to dismiss together.');
   rejectSuggestions(w,[...keys]);
  }
  const action=impact?'Apply to '+impact.count+' entries across all years and reuse safe high confidence rules on future imports':'Dismiss suggestions across all years';
  return {message:action+'?\n'+rows.map(categoryLine).join('\n'),result:{decision:v.decision,groups:rows.length,impact}};
 }),
 write('assign_transaction_categories','Set exact spending or income categories on selected transactions in one year. No recurring rule.',
  batch(z.strictObject({eventId:id,category:label})),async(w,v)=>{
   const data=state(w,v.year);
   const rows=select([...data.expenses.rows.map(row=>({...row,side:'spending' as const})),...data.income.rows.map(row=>({...row,side:'income' as const}))],
    v.items.map(item=>item.eventId),row=>row.eventId);
   const api=operations(w);
   const lines=[];
   for(const [i,row] of rows.entries()){
    const item=v.items[i];
    check(categories(data,row.side).includes(item.category),'Choose an existing category for this direction.');
    await api('category',item);
    lines.push(row.side+' · '+small(row.description)+' · '+(row.amount===null?'Unpriced':row.amount+' EUR')+' · '+row.category+' → '+item.category);
   }
   return {message:'Change '+rows.length+' transactions in '+v.year+'?\n'+lines.join('\n'),result:{assigned:rows.length}};
  })
];

const taxFocus=z.enum(Object.keys(taxReviewSteps) as [keyof typeof taxReviewSteps,...(keyof typeof taxReviewSteps)[]]);
const taxLine=(row:Data['taxAiPending'][number],action:string)=>
 row.group.account+' · '+row.group.source+' · '+row.group.items.length+' → '+action+'\n'+row.note;
export const taxTools=[
 read('list_tax_suggestions','List pending, staged and evidence-only tax cases with permitted choices. Group ids link to list_review_items.',pageYear, (w,v)=>{
  const data=state(w,v.year);
  return page([...data.taxAiReviewed,...data.taxAiEvidence,...data.taxAiPending].map(row=>({
   id:row.id,groupId:hash(row.group.key),account:row.group.account,count:row.group.items.length,reason:row.group.reason,
   status:row.decision===undefined?'pending':row.treatment?'staged':'evidence',decision:row.decision,evidence:row.evidence,note:row.note,
   allowedTreatment:row.treatment,allowedFocus:row.steps,relatedIds:row.relatedIds
  })),v.offset);
 }),
 write('suggest_tax_reviews','Stage an allowed tax treatment or one evidence focus per pending case. Never infer missing evidence.',
  batch(z.strictObject({id:digest,treatment:z.enum(['income','rebate']).optional(),focus:taxFocus.optional()})),async(w,v)=>{
   const rows=select(state(w,v.year).taxAiPending,v.items.map(item=>item.id),row=>row.id);
   const lines=rows.map((row,i)=>{
    const {treatment,focus}=v.items[i];
    check(treatment?!focus&&row.treatment===treatment:focus&&row.steps.includes(focus),'Choose only the allowed treatment or one allowed evidence focus.');
    (w.taxAiSuggestions??={})[row.id]=treatment??{focus:focus!};
    return taxLine(row,treatment??taxReviewSteps[focus!]);
   });
   return {message:'Stage tax suggestions for '+v.year+'?\n'+lines.join('\n'),result:{staged:rows.length}};
  }),
 write('review_tax_suggestions','Confirm selected staged decisions in the tax draft or dismiss suggestions. Evidence-only cases require manual review.',selected,async(w,v)=>{
  const data=state(w,v.year);
  const approve=v.decision==='approve';
  const rows=select(approve?data.taxAiReviewed:[...data.taxAiReviewed,...data.taxAiEvidence],v.ids,row=>row.id);
  if(approve)await operations(w)('review/ai-approve?year='+v.year,{version:data.taxAiVersion,ids:v.ids});
  else for(const row of rows)w.taxAiSuggestions![row.id]=null;
  const records=rows.reduce((n,row)=>n+row.group.items.length,0);
  return {message:(approve?'Confirm draft tax decisions':'Dismiss tax suggestions')+' for '+records+' records in '+v.year+'?\n'+
   rows.map(row=>taxLine(row,row.treatment??'evidence check')).join('\n'),result:{decision:v.decision,records,groups:rows.length}};
 })
];

function routeLine(g:Data['transferGroups'][number]){
 const item=g.items[0];
 return small(g.label)+' · '+(item.missing==='source'?g.target+' → '+item.account:item.account+' → '+g.target)+' · '+g.items.length+' · '+g.evidence;
}
export const transferQueueTools=[
 read('list_transfer_items','Inspect open transfer entries and possible matching transactions with signed amounts and ids.',
  pageYear.extend({groupId:digest.optional()}),(w,v)=>{
   const groups=state(w,v.year).transferGroups.filter(g=>!v.groupId||g.id===v.groupId);
   const entries=groups.flatMap(g=>g.items.map(item=>({groupId:g.id,...item})));
   return page(entries.map(row=>({...row,description:small(row.description),candidates:row.candidates.map(c=>({...c,description:small(c.description)}))})),v.offset,10);
  }),
 write('suggest_transfer_groups','Stage locally supported routes from list_transfer_groups using pending group ids. No transfers are sent.',
  selected.omit({decision:true}),async(w,v)=>{
   const groups=select(state(w,v.year).transferAiPending,v.ids,g=>g.id);
   for(const g of groups)(w.transferAiAccepted??={})[g.id]=true;
   return {message:'Stage transfer routes for '+v.year+'?\n'+groups.map(routeLine).join('\n'),result:{staged:groups.length}};
  }),
 write('review_transfer_suggestions','Approve staged group ids as reusable transfer rules across years and future imports, or dismiss them.',selected,async(w,v)=>{
  const groups=select(state(w,v.year).transferAiReviewed,v.ids,g=>g.id);
  let impact;
  if(v.decision==='approve')impact=await applyRules(w,'transfers/apply-ai',{ids:v.ids},v.year);
  else for(const g of groups)w.transferAiAccepted![g.id]=false;
  const action=impact?'Apply routes to '+impact.count+' entries across all years and future matches':'Dismiss transfer suggestions for '+v.year;
  return {message:action+'?\n'+groups.map(routeLine).join('\n'),result:{decision:v.decision,groups:groups.length,impact}};
 })
];
