import {z} from 'zod';
import {taxDate,D} from './money';
import {hash} from './parser';
import {previewImport,state,record,type VaultWorkspace} from './vault-workspace';
import {portfolioHistory,workspaceActions} from './vault-operations';
import type {ClientVault} from './vault-client';

const year=z.number().int().min(2000).max(2100);
const identifier=z.string().min(1).max(240);
const offset=z.number().int().min(0).default(0);
const pageArgs={offset};
const note=z.string().trim().min(5).max(500);
const money=z.string().regex(/^\d{1,15}(\.\d{1,12})?$/);
const groupDecision=z.strictObject({year,groupId:z.string().length(64),treatment:z.enum(['income','exempt','rebate']),note});
const itemDecision=z.strictObject({year,eventId:identifier,treatment:z.enum(['income','exempt','rebate','reviewed','zero-basis']).optional(),basisEur:money.optional(),receivedAt:z.iso.date().optional(),note});
const merchantDecision=z.strictObject({year,eventId:identifier,category:z.string().trim().min(1).max(60)});
const importDecision=z.strictObject({filename:z.string().regex(/^[^/\\]{1,120}\.(csv|xml)$/i),contents:z.string().min(1).max(15000),scope:z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).default('main')});
const token=z.string().length(64);
const accountName=identifier.max(60);
const daily=z.strictObject({kind:z.enum(['EXPENSE','INCOME','INTERNAL']),account:accountName,destination:accountName.optional(),date:z.iso.date(),
 amount:z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),description:z.string().trim().min(1).max(200),category:z.string().max(60).optional()});
const categoryName=z.strictObject({name:z.string().trim().min(1).max(60)});
const vidLink=z.strictObject({id:z.string().regex(/^[a-f0-9]{64}$/),account:accountName});
const todayYear=()=>Number(taxDate(new Date().toISOString()).slice(0,4));

export const workflowDefinitions=[
 {name:'list_audit_actions',description:'Read the type and timestamp of recent Ledger changes',schema:z.strictObject(pageArgs)},
 {name:'create_spending_category',description:'Request Ledger approval for a new spending category',schema:categoryName,write:true},
 {name:'record_daily_activity',description:'Request Ledger approval to record an expense, income or internal transfer in EUR',schema:daily,write:true},
 {name:'link_vid_account',description:'Request Ledger approval to link a masked VID register record to a tracked account',schema:vidLink,write:true},
 {name:'workspace_coverage',description:'Read available years and counts for imports, accounts, transactions and VID linkage',schema:z.strictObject({})},
 {name:'list_accounts',description:'Read tracked account identifiers, valuation coverage and masked VID account links',schema:z.strictObject(pageArgs)},
 {name:'list_imports',description:'Read statement names, import dates, formats and row counts',schema:z.strictObject(pageArgs)},
 {name:'list_holdings',description:'Read holdings with quantities, valuations, dated price sources and missing data',schema:z.strictObject({...pageArgs,account:identifier.optional()})},
 {name:'portfolio_history',description:'Read dated portfolio valuations and contribution history in pages',schema:z.strictObject({...pageArgs,days:z.union([z.number().int().min(1).max(365),z.literal('all')]),account:identifier.optional()})},
 {name:'list_transactions',description:'Read normalized transactions for a year, optionally filtered by account or search text',schema:z.strictObject({...pageArgs,year,account:identifier.optional(),search:z.string().trim().max(80).optional()})},
 {name:'spending_summary',description:'Read annual spending totals by category and month',schema:z.strictObject({year})},
 {name:'list_tax_items',description:'Read paged draft tax disposals, income or warnings for a year',schema:z.strictObject({...pageArgs,year,section:z.enum(['disposals','income','warnings'])})},
 {name:'tax_draft_status',description:'Read draft export readiness, quarterly totals and categories of missing evidence',schema:z.strictObject({year})},
 {name:'list_review_groups',description:'Read review group identifiers, counts and source types for a year',schema:z.strictObject({...pageArgs,year})},
 {name:'list_review_items',description:'Read pending event identifiers, types and warning text in a selected review group',schema:z.strictObject({...pageArgs,year,groupId:z.string().length(64)})},
 {name:'transaction_evidence',description:'Read selected statement evidence for one transaction, including amounts, dates and provider references',schema:z.strictObject({...pageArgs,year,eventId:identifier})},
 {name:'preview_review_group',description:'Preview a shared draft tax decision and receive a confirmation token for the exact group',schema:groupDecision},
 {name:'apply_review_group',description:'Request Ledger approval for a previewed shared draft tax decision',schema:groupDecision.extend({token}),write:true},
 {name:'preview_review_item',description:'Preview a draft decision for one pending event and receive a confirmation token',schema:itemDecision},
 {name:'apply_review_item',description:'Request Ledger approval for a previewed draft decision on a single event',schema:itemDecision.extend({token}),write:true},
 {name:'preview_spending_category',description:'Preview a category correction for a single transaction',schema:merchantDecision},
 {name:'apply_spending_category',description:'Request Ledger approval for a previewed spending category correction',schema:merchantDecision.extend({token}),write:true},
 {name:'preview_statement_import',description:'Parse a small CSV or XML statement and preview its impact without saving',schema:importDecision},
 {name:'apply_statement_import',description:'Request Ledger approval to import a previewed small CSV or XML statement',schema:importDecision.extend({token}),write:true}
];
const evidenceFields=new Set(['Date','Timestamp (UTC)','Date sold','Date acquired','Settlement Date','Ticker','Symbol','ISIN','Security name','Country','Type','Transaction Kind','Transaction Description','Currency','Quantity','Amount','Gross amount','Gross proceeds','Withholding tax','Net Amount','Cost basis','Price per share','Total Amount','Fee','Native Currency','Native Amount','To Currency','To Amount','Transaction Hash','Description','Kind']);
const shortened=(value:string)=>value.slice(0,200);
const pageSize=20;
function page<T>(items:T[],start:number){
 const rows=items.slice(start,start+pageSize);
 return {items:rows,total:items.length,nextOffset:start+rows.length<items.length?start+rows.length:null};
}
function requireGroup(data:ReturnType<typeof state>,id:string){
 const group=data.groups.find(item=>hash(item.key)===id);
 if(!group)throw Error('Review group is no longer pending');
 return group;
}
function toolDecision(args:unknown,schema:z.ZodType){
 const {token,...values}=args as Record<string,unknown>;
 return {values:schema.parse(values),token};
}
function previewHash(...values:unknown[]){return hash(JSON.stringify(values));}
function requireApproval(found:unknown,expected:string,approve:(s:string)=>boolean,description:string){
 if(found!==expected)throw Error('Preview is missing or stale');
 if(!approve(description))throw Error('User declined');
}
function value(e:{valueEur:string|null}){return D(e.valueEur??0);}
export async function runWorkflow(w:VaultWorkspace,name:string,args:unknown,approve:(s:string)=>boolean){
 const fields=args as {year?:number;offset?:number;account?:string;groupId?:string;eventId?:string;search?:string;days?:number|'all'};
 const y=fields.year??todayYear();
 const from=fields.offset??0;
 const data=state(w,y);
 const api=workspaceActions({update:async operation=>operation(w)} as ClientVault);

 switch(name){
 case 'list_audit_actions':
   return page(w.history.slice().reverse().map(({action,createdAt})=>({action,createdAt})),from);
 case 'create_spending_category':{
   const {name:category}=categoryName.parse(args);
   if(data.spendingCategories.some(s=>s.toLowerCase()===category.toLowerCase()))throw Error('Category already exists');
   if(!approve('Create spending category “'+category+'”?'))throw Error('User declined');
   const result=await api('categories/create',{name:category});
   record(w,'mcp.category.create',{category});
   return result;
 }
 case 'record_daily_activity':{
   const entry=daily.parse(args);
   if(!data.accounts.some(a=>a.account===entry.account)||entry.destination&&!data.accounts.some(a=>a.account===entry.destination)
      ||entry.category&&!(entry.kind==='INCOME'?data.incomeCategories:data.spendingCategories).includes(entry.category))throw Error('Select existing accounts and category');
   if(Number(entry.amount)<=0||entry.kind==='INTERNAL'&&(!entry.destination||entry.destination===entry.account))throw Error('Invalid amount or destination');
   if(!approve('Record '+entry.kind.toLowerCase()+' of EUR '+entry.amount+' on '+entry.date+' in '+entry.account+
       (entry.destination?' to '+entry.destination:'')+'? '+entry.description))throw Error('User declined');
   const result=await api('daily',entry);
   record(w,'mcp.daily.create',{kind:entry.kind,date:entry.date});
   return result;
 }
 case 'link_vid_account':{
   const link=vidLink.parse(args);
   const item=data.vidAccounts.find(a=>a.id===link.id);
   if(!item||!data.accounts.some(a=>a.account===link.account))throw Error('VID record or tracked account does not exist');
   if(item.account===link.account)return {unchanged:true};
   if(!approve('Link VID '+item.institution+' account ending '+item.lastFour+' to '+link.account+'?'+(item.account?' This replaces the existing link.':'')))throw Error('User declined');
   const result=await api('account/vid',link);
   record(w,'mcp.account.vid',{id:link.id,account:link.account});
   return result;
 }
 case 'workspace_coverage':
   return {years:data.years,accounts:data.accounts.length,statementAccounts:data.statementAccounts.length,vidAccounts:data.vidAccounts.length,
     vidLinked:data.vidAccounts.filter(a=>a.account).length,imports:data.imports.length,transactions:data.events.length,reviews:data.groups.reduce((n,g)=>n+g.items.length,0)};
 case 'list_accounts':
   return {tracked:page(data.accountValues.map(a=>({account:a.account,amountEur:a.amountEur,reconstructed:a.reconstructed,reportedOn:a.report?.recordedOn,
     statement:data.statementAccounts.filter(s=>s.account===a.account)})),from),vid:page(data.vidAccounts,from)};
 case 'list_imports':
   return page(data.imports.map(({id,filename,format,status,rowCount,createdAt,scope})=>({id,filename:shortened(filename),format,status,rowCount,createdAt,scope})),from);
 case 'list_holdings':
   return page(data.holdings.filter(h=>!fields.account||h.account===fields.account)
     .map(({account,key,quantity,value,price,provider,asOf,warning,estimated,stale})=>({account,key,quantity,value,price,provider,asOf,warning,estimated,stale})),from);
 case 'portfolio_history':
   return page(portfolioHistory(w,fields.account??'',fields.days??90).history.map(({accounts:_,...point})=>point),from);
 case 'list_transactions':
   return page(data.events.filter(e=>taxDate(e.date).startsWith(String(y))&&(!fields.account||e.account===fields.account)
     &&(!fields.search||[e.description,e.symbol,e.rawKind].some(f=>f.toLowerCase().includes(fields.search!.toLowerCase()))))
     .map(e=>({eventId:e.id,account:e.account,date:e.date,kind:e.kind,symbol:e.symbol,description:shortened(e.description),quantity:e.quantity,
       currency:e.currency,gross:e.gross,valueEur:e.valueEur,warnings:e.warnings.map(shortened)})),from);
 case 'spending_summary':
   return {year:y,total:data.expenses.total,categories:data.expenses.categories,months:data.expenses.months,missingFx:data.expenses.rows.filter(r=>r.missingFx).length};
 case 'list_tax_items':{
   const {section}=z.object({section:z.enum(['disposals','income','warnings'])}).parse(args);
   if(section==='disposals')return page(data.tax.lines.map(line=>({...line,warnings:line.warnings.map(shortened)})),from);
   if(section==='income')return page(data.tax.income.map(({description,...line})=>({...line,description:shortened(description)})),from);
   return page(data.tax.warnings.map(warning=>({...warning,message:shortened(warning.message)})),from);
 }
 case 'tax_draft_status':
   return {year:y,capitalExportReady:data.tax.exportReady,warningCount:data.tax.warnings.length,
     missingFx:data.tax.warnings.filter(item=>/FX rate|exchange rate/i.test(item.message)).length,quarters:data.tax.quarters,
     pendingReviews:data.groups.reduce((n,g)=>n+g.items.length,0)};
 case 'list_review_groups':
   return page(data.groups.map(g=>({groupId:hash(g.key),account:g.account,source:g.source,reason:g.reason,kind:g.kind,count:g.items.length,bulk:g.bulk})),from);
 case 'list_review_items':
   return page(requireGroup(data,fields.groupId!).items.map(i=>({...i,description:shortened(i.description),warnings:i.warnings.map(shortened)})),from);
 case 'transaction_evidence': {
   const event=data.events.find(e=>e.id===fields.eventId&&taxDate(e.date).startsWith(String(y)));
   if(!event)throw Error('Transaction does not exist in this year');
   const ids=new Set(event.sourceIds);
   return {eventId:event.id,kind:event.kind,symbol:event.symbol,date:event.date,treatment:event.treatment,nativeAmount:event.gross,
     currency:event.currency,valueEur:event.valueEur,withholding:event.withholding,country:event.country,warnings:event.warnings.map(shortened),
     rows:page(w.rows.filter(row=>ids.has(row.fingerprint)).map(row=>({format:row.format,line:row.line,
       fields:Object.fromEntries(Object.entries(row.data).filter(([field])=>evidenceFields.has(field)).map(([key,v])=>[key,shortened(v)]))})),from)};
 }
 case 'preview_review_group':
 case 'apply_review_group': {
   const parsed=toolDecision(args,groupDecision);
   const v=parsed.values as z.infer<typeof groupDecision>;
   const group=requireGroup(data,v.groupId);
   if(!group.bulk||v.treatment==='rebate'&&group.kind!=='CASHBACK')throw Error('This treatment cannot be applied to this group');
   const ids=new Set(group.items.map(i=>i.eventId));
   const records=data.events.filter(e=>ids.has(e.id));
   const confirmation=previewHash(v,records.map(e=>[e.id,e.valueEur,e.treatment,e.warnings]));
   const result={token:confirmation,count:records.length,knownValueEur:records.reduce((n,e)=>n.plus(value(e)),D(0)).toFixed(2),missingValuations:records.filter(e=>e.valueEur===null).length};
   if(name==='preview_review_group')return result;
   requireApproval(parsed.token,confirmation,approve,'Save draft treatment “'+v.treatment+'” for '+result.count+' '+y+' records? Known EUR receipts: '+result.knownValueEur+'. Evidence: '+v.note);
   await api('review/group?year='+y,{key:group.key,count:result.count,treatment:v.treatment,note:v.note});
   return {saved:result.count};
 }
 case 'preview_review_item':
 case 'apply_review_item': {
   const parsed=toolDecision(args,itemDecision);
   const v=parsed.values as z.infer<typeof itemDecision>;
   const e=data.events.find(e=>e.id===v.eventId&&taxDate(e.date).startsWith(String(y))&&e.warnings.length>0);
   if(!e||!v.treatment&&v.basisEur===undefined&&!v.receivedAt)throw Error('Select a pending event and a decision');
   if(v.treatment==='rebate'&&e.kind!=='CASHBACK'||v.receivedAt&&e.kind!=='SELL')throw Error('Decision does not match the transaction type');
   const previous=w.reviews.find(r=>r.eventId===e.id);
   const confirmation=previewHash(v,e.id,e.warnings,previous);
   const result={token:confirmation,eventId:e.id,date:e.date,symbol:e.symbol,warnings:e.warnings,proposed:v};
   if(name==='preview_review_item')return result;
   const proposal=[v.treatment,v.basisEur===undefined?null:'EUR basis '+v.basisEur,v.receivedAt?'receipt '+v.receivedAt:null].filter(Boolean).join(', ');
   requireApproval(parsed.token,confirmation,approve,'Save draft review for '+e.symbol+' on '+taxDate(e.date)+'? '+proposal+'. Evidence: '+v.note);
   await api('review?year='+y,{eventId:v.eventId,treatment:v.treatment,basisEur:v.basisEur,receivedAt:v.receivedAt,note:v.note});
   return {saved:1};
 }
 case 'preview_spending_category':
 case 'apply_spending_category': {
   const parsed=toolDecision(args,merchantDecision);
   const v=parsed.values as z.infer<typeof merchantDecision>;
   const expense=data.expenses.rows.find(row=>row.eventId===v.eventId);
   if(!expense||!data.spendingCategories.includes(v.category))throw Error('Expense or category does not exist');
   const confirmation=previewHash(v,expense.category);
   if(name==='preview_spending_category')return {token:confirmation,from:expense.category,to:v.category};
   requireApproval(parsed.token,confirmation,approve,'Change category from '+expense.category+' to '+v.category+' for “'+shortened(expense.description)+'”?');
   await api('category',{eventId:v.eventId,category:v.category});
   return {saved:1};
 }
 case 'preview_statement_import':
 case 'apply_statement_import': {
   const parsed=toolDecision(args,importDecision);
   const v=parsed.values as z.infer<typeof importDecision>;
   const copy=structuredClone(w);
   const bytes=new TextEncoder().encode(v.contents);
   if(bytes.length>16000)throw Error('Statement exceeds the MCP upload limit');
   const preview=previewImport(copy,v.filename,bytes,v.scope,[]);
   // Fingerprint the current import set, not just its count, so changed workspace coverage invalidates old previews.
   const confirmation=previewHash(v,w.imports.filter(i=>i.status==='committed').map(i=>i.id).sort());
   const effectiveScope=copy.imports.find(item=>item.id===preview.id)!.scope;
   if(name==='preview_statement_import')return {token:confirmation,format:preview.preview.format,scope:effectiveScope,added:preview.preview.added,
     duplicates:preview.preview.duplicates,duplicate:preview.duplicate};
   if(preview.duplicate)return {added:0,duplicate:true};
   requireApproval(parsed.token,confirmation,approve,'Import “'+v.filename+'” into account label “'+effectiveScope+'”? '+preview.preview.added+' new rows; '+preview.preview.duplicates+' duplicates.');
   const staged=previewImport(w,v.filename,bytes,v.scope,[]);
   return api('imports/commit',{ids:[staged.id]});
 }
 default: throw Error('Unknown MCP workflow');
 }
}
