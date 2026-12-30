import {categoryTools,taxTools,transferQueueTools} from './mcp-review-queues';
import {transactionTools} from './mcp-transactions';
import {viewTools} from './mcp-views';
import {statementTools} from './mcp-statements';
import {investmentAccounts} from './evolution';
import {D,taxDate} from './money';
import {z} from 'zod';
import {categorize,categoryMatchText} from './engine';
import {state,record,type VaultWorkspace} from './vault-workspace';
import {runWorkflow,workflowDefinitions} from './mcp-workflows';

const assistantTools=[...categoryTools,...taxTools,...transferQueueTools,...transactionTools,...viewTools,...statementTools];
const year=z.number().int().min(2000).max(2100);
const yearArgs=z.strictObject({year});
const ruleArgs=z.strictObject({merchant:z.string().trim().min(3).max(80),category:z.string().trim().min(1).max(60)});
export const definitions:{name:string;description:string;schema:z.ZodType;write?:boolean}[]=[
  {name:'review_summary',description:'Read review reasons and counts for a year',schema:yearArgs},
  {name:'portfolio_summary',description:'Read EUR investment and non-investment totals, combined account value and investment price coverage',schema:z.strictObject({})},
  {name:'merchant_review',description:'Read uncategorized merchant descriptions for a year and available categories',schema:yearArgs.extend({offset:z.number().int().min(0).default(0)})},
  {name:'add_merchant_rule',description:'Preview and request approval in Ledger for a new merchant category rule',schema:ruleArgs,write:true},
  ...workflowDefinitions,
  ...assistantTools
];
export const writesTool=(name:string)=>definitions.some(d=>d.name===name&&d.write);
export function allowed(w:VaultWorkspace,name:string){return w.mcpPermissions?.includes(name)===true;}
export function listTools(w:VaultWorkspace){
  return definitions.filter(d=>allowed(w,d.name)).map(d=>({name:d.name,description:d.description,inputSchema:z.toJSONSchema(d.schema,{io:'input'}),annotations:{readOnlyHint:!d.write,destructiveHint:!!d.write,openWorldHint:false}}));
}
export function runTool(w:VaultWorkspace,name:string,args:unknown,approve:(s:string)=>boolean):unknown{
  if(!allowed(w,name))throw Error('Permission denied');
  const tool=assistantTools.find(tool=>tool.name===name);
  if(tool)return tool.run(w,args,approve);
  if(name==='portfolio_summary'){
    z.strictObject({}).parse(args);
    const asOf=taxDate(new Date().toISOString());
    const data=state(w,Number(asOf.slice(0,4)));
    const investing=investmentAccounts(data.events,data.accounts);
    const total=(selected:boolean)=>data.accountValues.filter(a=>investing.has(a.account)===selected).reduce((sum,a)=>sum.plus(a.amountEur??0),D(0)).toFixed(2);
    const holdings=data.holdings.filter(h=>investing.has(h.account));
    return {portfolioValue:total(true),scope:'investment accounts',asOf,totalAccountValue:data.statistics.portfolioValue,
      nonInvestmentValue:total(false),valuedAssets:holdings.filter(h=>h.value!==null).length,unpricedAssets:holdings.filter(h=>h.value===null).length,currency:'EUR'};
  }
  if(name==='review_summary'){
    const {year}=yearArgs.parse(args);
    return state(w,year).groups.map(g=>({reason:g.reason,count:g.items.length}));
  }
  if(name==='merchant_review'){
    const {year,offset}=yearArgs.extend({offset:z.number().int().min(0).default(0)}).parse(args);
    const data=state(w,year);
    const merchants=Array.from(new Set(data.expenses.rows.filter(x=>x.pendingCategory).map(x=>x.description.slice(0,160)))).sort();
    return {categories:data.spendingCategories,merchants:merchants.slice(offset,offset+25),total:merchants.length};
  }
  if(name!=='add_merchant_rule'){
    const definition=workflowDefinitions.find(d=>d.name===name);
    if(!definition)throw Error('Unknown tool');
    return runWorkflow(w,name,definition.schema.parse(args),approve);
  }
  const {merchant,category}=ruleArgs.parse(args);
  const match=categoryMatchText(merchant);
  if(match.length<3 || w.rules.some(r=>(r.direction??'spending')==='spending'&&categoryMatchText(r.contains)===match))throw Error('Merchant alias too short or already configured');
  const data=state(w,new Date().getFullYear());
  if(!data.spendingCategories.includes(category))throw Error('Unknown category');
  const rule={id:crypto.randomUUID(),contains:merchant,category,matchMode:'merchant' as const};
  const next=[...w.rules,rule];
  const overrides=new Set(w.categories.map(x=>x.eventId));
  const affected=data.events.filter(e=>['EXPENSE','REFUND'].includes(e.kind)&&!overrides.has(e.id)&&categorize(e.description,w.rules)!==categorize(e.description,next)).length;
  if(!approve('Add merchant rule “'+merchant+'” → “'+category+'”? This changes '+affected+' existing transactions and applies to future imports.'))throw Error('User declined');
  w.rules.push(rule);
  record(w,'mcp.category.rule',{ruleId:rule.id,affected});
  return {affected,ruleId:rule.id};
}
