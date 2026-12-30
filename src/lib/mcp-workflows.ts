import {simulateRule} from './workspace-insights';
import {statementBytes,statementFile} from './mcp-statements';
import {priceCoverage} from './coverage';
import {resolveMarket} from './market-feeds';
import {builtinStatementProfiles} from './statement-profiles';
import {customViewReport,viewTransactions,getCustomView} from './custom-views';
import {z} from 'zod';
import {categoryMatchText} from './engine';
import {taxDate,D} from './money';
import {hash} from './parser';
import {allowedGroupTreatments,groupTreatments,reviewGroupVersion} from './review-groups';
import {previewImport,state,record,type VaultWorkspace} from './vault-workspace';
import {portfolioHistory,workspaceActions} from './vault-operations';
import type {ClientVault} from './vault-client';

const year=z.number().int().min(2000).max(2100);
const identifier=z.string().min(1).max(240);
const offset=z.number().int().min(0).default(0);
const pageArgs={offset};
const note=z.string().trim().min(5).max(500);
const money=z.string().regex(/^\d{1,15}(\.\d{1,12})?$/);
const groupDecision=z.strictObject({year,groupId:z.string().length(64),treatment:z.enum(groupTreatments),note});
const itemDecision=z.strictObject({year,eventId:identifier,treatment:z.enum(['income','exempt','rebate','reviewed','zero-basis']).optional(),basisEur:money.optional(),receivedAt:z.iso.date().optional(),note});
const merchantDecision=z.strictObject({year,eventId:identifier,category:z.string().trim().min(1).max(60)});
const importDecision=statementFile;
const token=z.string().length(64);
const accountName=identifier.max(100);
const daily=z.strictObject({kind:z.enum(['EXPENSE','INCOME','INTERNAL']),account:accountName,destination:accountName.optional(),date:z.iso.date(),
 amount:z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),description:z.string().trim().min(1).max(200),category:z.string().max(60).optional()});
const categoryName=z.strictObject({name:z.string().trim().min(1).max(60)});
const vidLink=z.strictObject({id:z.string().regex(/^[a-f0-9]{64}$/),account:accountName});
const signedEur=z.string().regex(/^-?\d{1,15}(?:[.]\d{1,2})?$/);
const cashBalance=z.strictObject({amountEur:signedEur,recordedOn:z.iso.date()});
const createCashAccount=cashBalance.extend({displayName:z.string().trim().min(1).max(120)});
const updateCashBalance=cashBalance.extend({account:accountName});
const accountArgs=z.strictObject({account:accountName});
const snapshotLink=z.strictObject({account:identifier,target:identifier.nullable()});
const reportedBalance=updateCashBalance.extend({source:z.string().trim().min(2).max(100)});
const incomeCategory=merchantDecision;
const directions=z.enum(['spending','income']);
const categoryRule=z.strictObject({direction:directions,category:z.string().trim().min(1).max(60),contains:z.string().trim().min(2).max(100),
 matchMode:z.enum(['merchant','phrase','identity']).default('merchant')});
const ruleId=z.strictObject({id:z.string().regex(/^[A-Za-z0-9_-]{1,120}$/)});
const datedAccount=z.strictObject({...pageArgs,date:z.iso.date(),account:identifier.optional()});
const today=()=>taxDate(new Date().toISOString());
const todayYear=()=>Number(taxDate(new Date().toISOString()).slice(0,4));

const transferRule=z.strictObject({year,groupId:token,account:accountName});
const mapping=z.strictObject({key:identifier,symbol:z.string().regex(/^[A-Za-z0-9.^=-]{1,48}$/),currency:z.string().regex(/^[A-Z]{3}$/)});
const yearPage=z.strictObject({year,offset});
export const workflowDefinitions=[
 {name:'list_transfer_groups',description:'Read unresolved transfer groups, labels, candidate accounts and counts for a year',schema:yearPage},
 {name:'list_transfer_rules',description:'Read remembered transfer patterns and account routes',schema:z.strictObject(pageArgs)},
 {name:'remember_transfer_group',description:'Request approval to save a recurring transfer route across years and future imports',schema:transferRule,write:true},
 {name:'remove_transfer_rule',description:'Request approval to remove a saved transfer pattern',schema:ruleId,write:true},
 {name:'list_price_coverage',description:'Read feed mappings, observation dates and possible gaps by instrument',schema:z.strictObject(pageArgs)},
 {name:'set_market_mapping',description:'Request approval to replace a market symbol and currency and invalidate cached feed prices',schema:mapping,write:true},
 {name:'list_statement_profiles',description:'Read statement profile names, version and supported formats',schema:z.strictObject(pageArgs)},
 {name:'list_custom_views',description:'Read custom report names and group definitions',schema:z.strictObject(pageArgs)},
 {name:'custom_view_summary',description:'Read spending and income totals by custom report group',schema:z.strictObject({year,id:identifier})},
 {name:'review_progress',description:'Read pending and AI-reviewed group counts for tax, transfers and categories',schema:z.strictObject({year})},
 {name:'create_manual_account',description:'Request Ledger approval to create a manual EUR cash account with a dated opening balance',schema:createCashAccount,write:true},
 {name:'set_manual_cash_balance',description:'Request Ledger approval to reconcile a tracked account to a dated actual EUR cash balance',schema:updateCashBalance,write:true},
 {name:'remove_manual_cash_balance',description:'Request Ledger approval to remove the manual cash balance from a tracked account',schema:accountArgs,write:true},
 {name:'set_reported_account_balance',description:'Request Ledger approval to save a dated provider-reported EUR account total',schema:reportedBalance,write:true},
 {name:'remove_reported_account_balance',description:'Request Ledger approval to remove a provider-reported account total',schema:accountArgs,write:true},
 {name:'income_summary',description:'Read income totals, categories and transactions for a year',schema:z.strictObject({...pageArgs,year,account:identifier.optional()})},
 {name:'create_income_category',description:'Request Ledger approval for a new income category',schema:categoryName,write:true},
 {name:'set_income_category',description:'Request Ledger approval to change the category of one income transaction',schema:incomeCategory,write:true},
 {name:'list_category_rules',description:'Read spending or income category aliases and their matching modes',schema:z.strictObject({...pageArgs,direction:directions})},
 {name:'set_category_rule',description:'Request Ledger approval for a spending or income category matching rule',schema:categoryRule,write:true},
 {name:'remove_category_rule',description:'Request Ledger approval to remove a category matching rule',schema:ruleId,write:true},
 {name:'investment_funding',description:'Read investment funding totals and transfers for a year, including known originating accounts',schema:z.strictObject({...pageArgs,year})},
 {name:'portfolio_account_breakdown',description:'Read each account’s portfolio value and net contributions on a specific date',schema:datedAccount},
 {name:'daily_cash_flow',description:'Read dashboard income, spending, net cash flow and spending categories for a specific date',schema:datedAccount.omit({offset:true})},
 {name:'list_audit_actions',description:'Read the type and timestamp of recent Ledger changes',schema:z.strictObject(pageArgs)},
 {name:'create_spending_category',description:'Request Ledger approval for a new spending category',schema:categoryName,write:true},
 {name:'record_daily_activity',description:'Request Ledger approval to record an expense, income or internal transfer in EUR',schema:daily,write:true},
 {name:'link_vid_account',description:'Request Ledger approval to link a masked VID register record to a tracked account',schema:vidLink,write:true},
 {name:'workspace_coverage',description:'Read available years and counts for imports, accounts, transactions and VID linkage',schema:z.strictObject({})},
 {name:'list_accounts',description:'Read tracked account identifiers, valuation coverage and masked VID account links',schema:z.strictObject(pageArgs)},
 {name:'link_holdings_snapshot',description:'Request Ledger approval to reconcile a holdings snapshot with its transaction account or remove the link',schema:snapshotLink,write:true},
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
 {name:'preview_statement_import',description:'Parse a small CSV, JSON, spreadsheet or XML statement and preview its impact without saving',schema:importDecision},
 {name:'apply_statement_import',description:'Request Ledger approval to import a previewed small CSV, JSON, spreadsheet or XML statement',schema:importDecision.extend({token}),write:true}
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
 const fields=args as {year?:number;date?:string;offset?:number;account?:string;groupId?:string;eventId?:string;search?:string;days?:number|'all'};
 const y=fields.year??(fields.date?Number(fields.date.slice(0,4)):todayYear());
 const from=fields.offset??0;
 const data=state(w,y);
 const api=workspaceActions({update:async operation=>operation(w)} as ClientVault);

 switch(name){
 case 'list_transfer_groups':
   return page(data.transferGroups.map(g=>({id:g.id,label:g.label,account:g.items[0].account,missing:g.items[0].missing,
     count:g.items.length,expectedAccount:g.items[0].expectedAccount,candidate:g.target,evidence:g.evidence,canRemember:g.canRemember,
     aiStatus:!g.target||!g.evidence?'manual':w.transferAiAccepted?.[g.id]===undefined?'pending':w.transferAiAccepted[g.id]?'staged':'dismissed'})),from);
 case 'list_transfer_rules':
   return page(Object.entries(data.transferRules).map(([id,rule])=>({id,...rule})),from);
 case 'remember_transfer_group':{
   const {year,groupId,account}=transferRule.parse(args);
   const group=data.transferGroups.find(g=>g.id===groupId);
   if(!group?.canRemember||account===group.items[0].account||!data.accounts.some(a=>a.account===account))throw Error('Check the transfer group and other account.');
   const item=group.items[0];
   const route=item.missing==='source'?[account,item.account]:[item.account,account];
   const {next,preview,result}=await simulateRule(w,'transfers/remember?year='+year,{id:groupId,account},year);
   if(!approve('Remember “'+group.label+'” from '+route[0]+' to '+route[1]+'? Changes '+preview.count+' entries across all years and applies to future matches.'))throw Error('User declined');
   Object.assign(w,next);
   return result;
 }
 case 'remove_transfer_rule':{
   const {id}=ruleId.parse(args);
   const rule=data.transferRules[id];
   if(!rule)throw Error('Unknown rule');
   if(!approve('Remove “'+rule.label+'” between '+rule.account+' and '+rule.target+' across all years?'))throw Error('User declined');
   return api('transfers/remove-rule',{id});
 }
 case 'list_price_coverage':{
   const first=new Map<string,string>();
   for(const event of data.events)for(const leg of event.legs)if(!first.has(leg.asset))first.set(leg.asset,taxDate(event.date));
   const result=page([...first].filter(([key])=>key!=='cash:EUR'),from);
   return {...result,items:result.items.map(([key,start])=>{
     const series=w.marketSeries?.[key];
     const {gaps,...dates}=priceCoverage(series?.points??[],start,today(),key.startsWith('crypto:'));
     return {key,start,...dates,feed:series?.request??null,gapCount:gaps.length,gaps:gaps.slice(0,5)};
   })};
 }
 case 'set_market_mapping':{
   const {key,symbol,currency}=mapping.parse(args);
   const config=data.assets.find(item=>item.key===key);
   if(!config||key.startsWith('cash:')||key.startsWith('crypto:')&&currency!=='EUR'||!resolveMarket(key,[currency],symbol))throw Error('Invalid instrument mapping');
   if(!approve('Map '+key+' to '+symbol+' ('+currency+') and discard its cached provider prices? Ledger will request new prices from the provider.'))throw Error('User declined');
   const prior=w.assets.find(a=>a.key===key);
   if(prior)Object.assign(prior,{marketSymbol:symbol,marketCurrency:currency});
   else w.assets.push({...config,marketSymbol:symbol,marketCurrency:currency});
   if(w.marketSeries)delete w.marketSeries[key];
   record(w,'market.mapping',{key,symbol,currency});
   return {ok:true};
 }
 case 'list_statement_profiles':
   return page([...builtinStatementProfiles,...data.statementProfiles].map(({id,name,version,target,input})=>({id,name,version,target,input})),from);
 case 'list_custom_views':
   return page(data.customViews.map(({id,name,direction,groups})=>({id,name,direction,groups})),from);
 case 'custom_view_summary':{
   const {id}=z.object({id:identifier}).parse(args);
   const {groups,income,spending,missing}=customViewReport(getCustomView(w,id),viewTransactions(w,data),{account:'',month:''},viewTransactions(w,data,true));
   return {year:y,groups,income,spending,missing};
 }
 case 'review_progress':
   return {year:y,taxGroups:data.groups.length,taxSuggestions:data.taxAiReviewed.length,taxEvidence:data.taxAiEvidence.length,
     transferGroups:data.transferGroups.length,transferSuggestions:data.transferAiReviewed.length,manualCategoryGroups:data.pendingCategories.length,
     categorySuggestionsAllYears:data.aiReviewedCategories.length,categoryCoverage:data.categoryReviewCoverage,
     taxPending:data.taxAiPending.length,transferPending:data.transferAiPending.length};

 case 'create_manual_account':{
   const input=createCashAccount.parse(args);
   if(input.recordedOn>today())throw Error('Choose today or an earlier date');
   if(data.accounts.some(a=>(a.displayName??a.account).toLowerCase()===input.displayName.toLowerCase()))throw Error('This account name is already in use');
   if(!approve('Create manual account “'+input.displayName+'” with opening cash balance EUR '+input.amountEur+' on '+input.recordedOn+'?'))throw Error('User declined');
   return api('account/cash-balance',input);
 }
 case 'set_manual_cash_balance':
 case 'set_reported_account_balance':{
   const isManual=name==='set_manual_cash_balance';
   const input=isManual?updateCashBalance.parse(args):reportedBalance.parse(args);
   const account=data.accounts.find(a=>a.account===input.account);
   if(!account||input.recordedOn>today())throw Error('Choose a tracked account and a date today or earlier');
   const label=account.displayName??account.account;
   const source='source' in input?input.source:null;
   if(!approve('Set '+(isManual?'the cash balance':'the reported total')+' for “'+label+'” to EUR '+input.amountEur+' on '+input.recordedOn+'?'+(source?' Source: '+source:'')))throw Error('User declined');
   return api(isManual?'account/cash-balance':'account/valuation',input);
 }
 case 'remove_manual_cash_balance':
 case 'remove_reported_account_balance':{
   const input=accountArgs.parse(args);
   const isManual=name==='remove_manual_cash_balance';
   const prior=isManual?w.cashBalances?.find(a=>a.account===input.account):data.accountValues.find(a=>a.account===input.account)?.savedReport;
   if(!prior)return {unchanged:true};
   if(!approve('Remove the '+(isManual?'manual cash balance':'provider-reported total')+' of EUR '+prior.amountEur+' for '+input.account+' recorded on '+prior.recordedOn+'?'))throw Error('User declined');
   return api(isManual?'account/cash-balance/remove':'account/valuation/remove',input);
 }
 case 'income_summary':{
   const rows=data.income.rows.filter(r=>!fields.account||r.account===fields.account);
   const byCategory=new Map<string,ReturnType<typeof D>>();
   for(const row of rows)if(row.amount!==null)byCategory.set(row.category,(byCategory.get(row.category)??D(0)).plus(row.amount));
   return {year:y,total:rows.reduce((sum,row)=>sum.plus(row.amount??0),D(0)).toFixed(2),missingFx:rows.filter(r=>r.missingFx).length,
     categories:[...byCategory].map(([category,total])=>({category,total:total.toFixed(2)})),rows:page(rows.map(r=>({...r,description:shortened(r.description)})),from)};
 }
 case 'create_income_category':{
   const input=categoryName.parse(args);
   if(data.incomeCategories.some(category=>category.toLowerCase()===input.name.toLowerCase()))throw Error('Category already exists');
   if(!approve('Create income category “'+input.name+'”?'))throw Error('User declined');
   return api('categories/create?year='+y,{...input,direction:'income'});
 }
 case 'set_income_category':{
   const input=incomeCategory.parse(args);
   const row=data.income.rows.find(r=>r.eventId===input.eventId);
   if(!row||!data.incomeCategories.includes(input.category))throw Error('Select an income transaction and an existing category');
   if(!approve('Change income category for “'+shortened(row.description)+'” from '+row.category+' to '+input.category+'?'))throw Error('User declined');
   return api('category',{eventId:input.eventId,category:input.category});
 }
 case 'list_category_rules':{
   const {direction}=z.object({direction:directions}).parse(args);
   return page(w.rules.filter(rule=>(rule.direction??'spending')===direction),from);
 }
 case 'set_category_rule':{
   const input=categoryRule.parse(args);
   const categories=input.direction==='income'?data.incomeCategories:data.spendingCategories;
   if(!categories.includes(input.category)||categoryMatchText(input.contains).length<2||/[\r\n]/.test(input.contains))throw Error('Choose an existing category and one matching phrase');
   const previous=w.rules.find(rule=>(rule.direction??'spending')===input.direction
     &&categoryMatchText(rule.contains)===categoryMatchText(input.contains));
   const {next,preview,result}=await simulateRule(w,'categories/rule',input,y);
   if(!approve('Match '+input.direction+' by '+input.matchMode+' using “'+input.contains+'” → “'+input.category+'”? '+
      'Changes '+preview.count+' current transactions and applies to future imports.'+
      (previous?' This replaces the existing rule for '+previous.category+'.':'')))throw Error('User declined');
   Object.assign(w,next);
   return result;
 }
 case 'remove_category_rule':{
   const {id}=ruleId.parse(args);
   const rule=w.rules.find(item=>item.id===id);
   if(!rule)return {unchanged:true};
   if(!approve('Remove the '+(rule.direction??'spending')+' rule “'+rule.contains+'” → “'+rule.category+'”?'))throw Error('User declined');
   return api('categories/rule/'+id,undefined,'DELETE');
 }
 case 'investment_funding':{
   const {rows,...totals}=data.investmentFunding;
   return {year:y,...totals,transfers:page(rows,from)};
 }
 case 'portfolio_account_breakdown':{
   const {date,account}=datedAccount.parse(args);
   if(date>today())throw Error('Choose today or an earlier date');
   if(account&&!data.accounts.some(a=>a.account===account))throw Error('Account does not exist');
   const {accounts,actions:_,...totals}=portfolioHistory(w,account??'',1,date).history[0];
   return {...totals,accounts:page(accounts,from)};
 }
 case 'daily_cash_flow':{
   const {date,account}=datedAccount.omit({offset:true}).parse(args);
   if(account&&!data.accounts.some(a=>a.account===account))throw Error('Account does not exist');
   const ids=new Map(data.events.filter(event=>taxDate(event.date)===date&&(!account||event.account===account)).map(event=>[event.id,event]));
   const expenses=data.expenses.rows.filter(row=>ids.has(row.eventId));
   const income=[...ids.values()].filter(event=>event.kind==='INCOME');
   const byCategory=new Map<string,ReturnType<typeof D>>();
   for(const row of expenses)if(row.amount!==null)byCategory.set(row.category,(byCategory.get(row.category)??D(0)).plus(row.amount));
   const earned=income.reduce((sum,event)=>sum.plus(event.valueEur??0),D(0));
   const spent=[...byCategory.values()].reduce((sum,total)=>sum.plus(total),D(0));
   return {date,income:earned.toFixed(2),spending:spent.toFixed(2),net:earned.minus(spent).toFixed(2),
     missingFx:expenses.filter(row=>row.missingFx).length+income.filter(event=>event.valueEur===null).length,
     categories:[...byCategory].map(([category,total])=>({category,total:total.toFixed(2)}))};
 }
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
   if(entry.kind==='INTERNAL'?entry.category!==undefined:entry.destination!==undefined)throw Error('Use a destination for transfers and a category for income or spending.');
   if(Number(entry.amount)<=0||entry.kind==='INTERNAL'&&(!entry.destination||entry.destination===entry.account))throw Error('Invalid amount or destination');
   if(!approve('Record '+entry.kind.toLowerCase()+' of EUR '+entry.amount+' on '+entry.date+' in '+entry.account+
       (entry.destination?' to '+entry.destination+' (record only, no payment sent)':entry.category?' · '+entry.category:'')+'? '+entry.description))throw Error('User declined');
   const before=w.manual.length;
   await api('daily',entry);
   record(w,'mcp.daily.create',{kind:entry.kind,date:entry.date});
   return {ok:true,eventIds:w.manual.slice(before).map(e=>e.id)};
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
   return {snapshots:page(data.snapshotAccounts,from),tracked:page(data.accountValues.map(a=>({account:a.account,displayName:data.accounts.find(item=>item.account===a.account)?.displayName??null,amountEur:a.amountEur,reconstructed:a.reconstructed,reportedOn:a.report?.recordedOn,
     manualCashBalance:a.manualBalance?{amountEur:a.manualBalance.amountEur,recordedOn:a.manualBalance.recordedOn,inUse:a.usesManualBalance}:null,
     statement:data.statementAccounts.filter(s=>s.account===a.account)})),from),vid:page(data.vidAccounts,from)};
 case 'link_holdings_snapshot':{
   const input=snapshotLink.parse(args);
   const snapshot=data.snapshotAccounts.find(item=>item.account===input.account);
   if(!snapshot)throw Error('Choose a holdings snapshot account');
   const target=data.accounts.find(item=>item.account===input.target&&!item.account.includes(':holdings-'));
   if(input.target&&!target)throw Error('Choose an existing transaction account');
   const message=target?`Link “${snapshot.name}” to “${target.displayName??target.account}”?`:`Remove the account link for “${snapshot.name}”?`;
   if(!approve(message))throw Error('User declined');
   return api('holdings/link',input);
 }
 case 'list_imports':
   return page(data.imports.map(({id,filename,format,status,rowCount,createdAt,scope})=>({id,filename:shortened(filename),format,status,rowCount,createdAt,scope})),from);
 case 'list_holdings':
   return page(data.holdings.filter(h=>!fields.account||h.account===fields.account)
     .map(({account,key,quantity,value,price,provider,asOf,warning,estimated,stale})=>({account,key,quantity,value,price,provider,asOf,warning,estimated,stale})),from);
 case 'portfolio_history':
   return page(portfolioHistory(w,fields.account??'',fields.days??90).history.map(({accounts:_,actions:_actions,...point})=>point),from);
 case 'list_transactions':{
   const budget=new Map([...data.expenses.rows,...data.income.rows].map(row=>[row.eventId,row]));
   return page(data.events.filter(e=>taxDate(e.date).startsWith(String(y))&&(!fields.account||e.account===fields.account||!e.transfer?.peerId&&e.transfer?.account===fields.account)
     &&(!fields.search||[e.description,e.symbol,e.rawKind].some(f=>f.toLowerCase().includes(fields.search!.toLowerCase()))))
     .map(e=>({eventId:e.id,account:e.account,date:e.date,kind:e.kind,symbol:e.symbol,description:shortened(e.description),quantity:e.quantity,
       currency:e.currency,gross:e.gross,valueEur:e.valueEur,transfer:e.transfer,route:data.transfers[e.id],source:e.rawKind,
       signedQuantity:e.legs.length===1?e.legs[0].quantity:null,category:budget.get(e.id)?.category,pendingCategory:budget.get(e.id)?.pendingCategory,
       warnings:e.warnings.map(shortened)})),from);
 }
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
   return page(data.groups.map(g=>({groupId:hash(g.key),account:g.account,source:g.source,reason:g.reason,kind:g.kind,count:g.items.length,bulk:g.bulk,allowedTreatments:allowedGroupTreatments(g)})),from);
 case 'list_review_items':
   return page(requireGroup(data,fields.groupId!).items.map(i=>({...i,description:shortened(i.description),warnings:i.warnings.map(shortened)})),from);
 case 'transaction_evidence': {
   const event=data.events.find(e=>e.id===fields.eventId&&[e.receiptDay,taxDate(e.date)].some(d=>d?.startsWith(String(y))));
   if(!event)throw Error('Transaction does not exist in this year');
   const ids=new Set(event.sourceIds);
   return {eventId:event.id,kind:event.kind,symbol:event.symbol,date:event.date,treatment:event.treatment,nativeAmount:event.gross,
     currency:event.currency,valueEur:event.valueEur,withholding:event.withholding,country:event.country,transfer:event.transfer,warnings:event.warnings.map(shortened),
     rows:page(w.rows.filter(row=>ids.has(row.fingerprint)).map(row=>({format:row.format,line:row.line,
       fields:Object.fromEntries(Object.entries(row.data).filter(([field])=>evidenceFields.has(field)).map(([key,v])=>[key,shortened(v)]))})),from)};
 }
 case 'preview_review_group':
 case 'apply_review_group': {
   const parsed=toolDecision(args,groupDecision);
   const v=parsed.values as z.infer<typeof groupDecision>;
   const group=requireGroup(data,v.groupId);
   if(!allowedGroupTreatments(group).includes(v.treatment))throw Error('This treatment cannot be applied to this group');
   const ids=new Set(group.items.map(i=>i.eventId));
   const records=data.events.filter(e=>ids.has(e.id));
   const confirmation=previewHash(v,reviewGroupVersion(group),records.map(e=>[e.id,e.valueEur,e.treatment,e.warnings]),w.reviews.filter(r=>ids.has(r.eventId)));
   const result={token:confirmation,count:records.length,knownValueEur:records.reduce((n,e)=>n.plus(value(e)),D(0)).toFixed(2),missingValuations:records.filter(e=>e.valueEur===null).length};
   if(name==='preview_review_group')return result;
   requireApproval(parsed.token,confirmation,approve,'Save draft treatment “'+v.treatment+'” for '+result.count+' '+y+' records? Known EUR receipts: '+result.knownValueEur+'. Evidence: '+v.note);
   await api('review/group?year='+y,{key:group.key,count:result.count,version:reviewGroupVersion(group),treatment:v.treatment,note:v.note});
   return {saved:result.count};
 }
 case 'preview_review_item':
 case 'apply_review_item': {
   const parsed=toolDecision(args,itemDecision);
   const v=parsed.values as z.infer<typeof itemDecision>;
   const e=data.events.find(e=>e.id===v.eventId&&(e.receiptDay??taxDate(e.date)).startsWith(String(y))&&e.warnings.length>0);
   if(!e||!v.treatment&&v.basisEur===undefined&&!v.receivedAt)throw Error('Select a pending event and a decision');
   if(e.kind==='DIVIDEND'&&(!v.treatment||!['income','exempt'].includes(v.treatment)||v.basisEur!==undefined))throw Error('Choose a dividend treatment with evidence.');
   if(e.kind==='SELL'&&v.receivedAt&&(v.receivedAt<taxDate(e.date)||v.receivedAt>today()))throw Error('Check the receipt date.');
   if(e.rawKind==='manual'&&e.kind==='TRANSFER_IN'&&(v.basisEur===undefined||v.treatment)||v.treatment==='rebate'&&e.kind!=='CASHBACK'||v.receivedAt&&e.kind!=='SELL')throw Error('Decision does not match the transaction type');
   const previous=w.reviews.find(r=>r.eventId===e.id);
   const confirmation=previewHash(v,e.id,e.warnings,previous);
   const result={token:confirmation,eventId:e.id,date:e.date,symbol:e.symbol,warnings:e.warnings,proposed:v};
   if(name==='preview_review_item')return result;
   const proposal=[v.treatment,v.basisEur===undefined?null:'EUR basis '+v.basisEur,v.receivedAt?'receipt '+v.receivedAt:null].filter(Boolean).join(', ');
   requireApproval(parsed.token,confirmation,approve,'Save draft review for '+e.symbol+' on '+taxDate(e.date)+'? '+proposal+'. Evidence: '+v.note);
   const {year:_year,...review}=v;
   await api('review?year='+y,review);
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
   const bytes=statementBytes(v);
   const preview=previewImport(copy,v.filename,bytes,v.scope,[]);
   const {scope:effectiveScope,profile}=copy.imports.find(item=>item.id===preview.id)!;
   const confirmation=previewHash(v,effectiveScope,profile,preview.preview.added,preview.preview.duplicates,
     w.imports.filter(i=>i.status==='committed').map(i=>i.id).sort());
   if(name==='preview_statement_import')return {token:confirmation,format:preview.preview.format,profile:profile?.name,scope:effectiveScope,added:preview.preview.added,
     duplicates:preview.preview.duplicates,duplicate:preview.duplicate};
   if(preview.duplicate)return {added:0,duplicate:true};
   requireApproval(parsed.token,confirmation,approve,'Import “'+v.filename+'” into account label “'+effectiveScope+'”? '+preview.preview.added+' new rows; '+preview.preview.duplicates+' duplicates.');
   const staged=previewImport(w,v.filename,bytes,v.scope,[]);
   return api('imports/commit',{ids:[staged.id]});
 }
 default: throw Error('Unknown MCP workflow');
 }
}
