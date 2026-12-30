import {budgetCategory,budgetDirection} from './engine';
import {evolution,investmentAccounts} from './evolution';
import {D,taxDate} from './money';
import {hash} from './parser';
import {workspaceActions} from './vault-operations';
import {state,trackedBankAccount,type VaultWorkspace} from './vault-workspace';
import type {ClientVault} from './vault-client';

type Data=ReturnType<typeof state>;
const overrides=(workspace:VaultWorkspace)=>Object.fromEntries(workspace.categories.map(item=>[item.eventId,item.category]));

export function importOutcome(workspace:VaultWorkspace,ids:string[],year:number){
 const data=state(workspace,year);
 const batches=workspace.imports.filter(item=>item.status==='committed'&&ids.includes(item.id));
 const batchIds=new Set(batches.map(item=>item.id));
 const sourceRows=workspace.rows.filter(row=>batchIds.has(row.batchId));
 const rows=new Set(sourceRows.map(row=>row.fingerprint));
 const events=data.events.filter(event=>event.sourceIds.some(id=>rows.has(id)));
 const eventIds=new Set(events.map(event=>event.id));
 const detectedAccounts=new Set(events.map(event=>event.account));
 const relatedAccounts=new Set(events.flatMap(event=>event.transfer?.account?[event.transfer.account]:[]));
 for(const batch of batches){
  const found=batch.preview.detected as {accounts?:string[]}|undefined;
  for(const name of found?.accounts??[])detectedAccounts.add(name);
  if(Array.isArray(batch.preview.bankBalances))for(const balance of batch.preview.bankBalances){
   if(typeof balance?.account==='string')detectedAccounts.add(trackedBankAccount(workspace,batch.scope,balance.account));
  }
 }
 const categories=overrides(workspace);
 const years=[...new Set(events.map(event=>Number(taxDate(event.date).slice(0,4))))].sort((a,b)=>b-a);
 const calculatedTax=new Set(data.tax.warnings.map(item=>item.eventId));
 const taxEvents=events.filter(event=>event.warnings.length||calculatedTax.has(event.id));
 const instruments=new Set(events.flatMap(event=>event.legs.filter(leg=>!leg.asset.startsWith('cash:')).map(leg=>leg.asset)));
 return {
  files:batches.map(batch=>batch.filename),transactions:events.length,instruments:instruments.size,
  sourceRows:sourceRows.length,overlapRows:batches.reduce((count,batch)=>count+batch.rowCount,0)-sourceRows.length,
  priceObservations:sourceRows.filter(row=>row.format==='market-prices').length,
  balances:batches.reduce((count,batch)=>count+(Array.isArray(batch.preview.bankBalances)?batch.preview.bankBalances.length:0),0),
  vidRecords:batches.reduce((count,batch)=>count+(batch.format==='eds-accounts'&&Array.isArray(batch.preview.accounts)?batch.preview.accounts.length:0),0),
  accounts:data.accountValues.filter(item=>detectedAccounts.has(item.account)||relatedAccounts.has(item.account))
   .map(item=>({id:item.account,name:data.accounts.find(account=>account.account===item.account)?.displayName,value:item.amountEur})),
  categoryCount:events.filter(event=>budgetDirection(event)&&!budgetCategory(event,categories,workspace.rules)).length,
  transferCount:data.transferReview.filter(item=>eventIds.has(item.eventId)).length,taxCount:taxEvents.length,years
 };
}

export const rulePreviewPaths=new Set(['categories/rule','category/confirm','category/apply-ai','category/transfer',
 'transfers/remember','transfers/apply-ai','transfers/remove-rule']);

function ruleAssignments(workspace:VaultWorkspace,data:Data){
 const categories=overrides(workspace);
 return new Map(data.events.map(event=>{
  const route=data.transfers[event.id];
  const category=budgetCategory(event,categories,workspace.rules);
  return [event.id,{account:event.account,day:taxDate(event.date),description:event.description,
   label:route?[(route.from??'Unknown source'),(route.to??'Unknown destination')].join(' → '):category??'Uncategorized',
   key:JSON.stringify([event.kind,category,route,event.transfer?.peerId])}] as const;
 }));
}

export async function simulateRule(workspace:VaultWorkspace,route:string,input:unknown,year:number){
 if(!rulePreviewPaths.has(route.split('?')[0]))throw Error('This change does not support a rule preview.');
 const next=structuredClone(workspace);
 const api=workspaceActions({read:async operation=>operation(next),update:async operation=>operation(next)});
 const before=ruleAssignments(workspace,state(workspace,year));
 const result=await api(route,input);
 const after=ruleAssignments(next,state(next,year));
 const differences=[...after].flatMap(([id,entry])=>{
  const prior=before.get(id);
  return prior&&prior.key!==entry.key?[{id,...entry,before:prior.label,after:entry.label}]:[];
 }).sort((a,b)=>b.day.localeCompare(a.day)||a.id.localeCompare(b.id));
 return {next,result,preview:{
  count:differences.length,years:[...new Set(differences.map(item=>item.day.slice(0,4)))],
  examples:differences.slice(0,8),
  signature:hash(JSON.stringify(differences))
 }};
}

export type RuleImpact=Awaited<ReturnType<typeof simulateRule>>['preview'];
export async function previewRule(vault:ClientVault,route:string,input:unknown,year:number){
 return vault.read(async workspace=>(await simulateRule(workspace,route,input,year)).preview);
}
export async function savePreviewedRule(vault:ClientVault,route:string,input:unknown,year:number,signature:string){
 return vault.update(async workspace=>{
  const {next,result,preview}=await simulateRule(workspace,route,input,year);
  if(preview.signature!==signature)throw Error('The affected records changed. Preview the rule again before saving.');
  Object.assign(workspace,next);
  return result;
 });
}

export function reconcileAccountValues(workspace:VaultWorkspace,year:number){
 const data=state(workspace,year);
 const investing=investmentAccounts(data.events,data.accounts);
 return data.accountValues.map(item=>{
  const account=data.accounts.find(entry=>entry.account===item.account);
  const positions=data.holdings.filter(holding=>holding.account===item.account);
  const total=(cash:boolean)=>positions.filter(holding=>holding.key.startsWith('cash:')===cash&&holding.value!==null)
   .reduce((sum,holding)=>sum.plus(holding.value!),D(0)).toFixed(2);
  const missing=positions.filter(position=>position.value===null);
  const saved=item.savedReport;
  const anchoredCash=!!item.manualBalance||data.statementAccounts.some(statement=>statement.account===item.account);
  const sameDay=saved&&(investing.has(item.account)||anchoredCash)?
   evolution(data.valuationEvents,data.referencePrices,saved.recordedOn,1,item.account)[0]:null;
  const reportIsCurrent=!!saved&&saved.recordedOn===taxDate(new Date().toISOString());
  const comparison=reportIsCurrent?item.reconstructed:sameDay?.value??null;
  const comparisonMissing=reportIsCurrent?missing.length:sameDay?.missing??0;
  const unsettled=data.transferReview.filter(issue=>issue.account===item.account);
  const unpaired=data.events.filter(event=>event.account===item.account&&event.transfer&&!event.transfer.peerId);
  return {id:item.account,name:account?.displayName??null,cash:total(true),investments:total(false),reconstructed:item.reconstructed,
   missing,positions,report:saved,reportActive:!!item.report,comparison,comparisonMissing,reportIsCurrent,
   comparisonCarried:sameDay?.carried??0,unsettled:unsettled.length,unpaired:unpaired.length,anchoredCash,
   difference:saved&&comparison!==null&&!comparisonMissing?
    D(saved.amountEur).minus(comparison).toFixed(2):null};
 });
}

const taxFields=new Set(['date','date sold','date acquired','settlement date','date settled','timestamp (utc)','operation date',
 'transaction kind','type','withholding tax','gross amount','gross proceeds','cost basis','country','currency','native currency','native amount']);
export function taxEvidence(workspace:VaultWorkspace,eventId:string,year:number){
 const data=state(workspace,year);
 const event=data.events.find(item=>item.id===eventId);
 if(!event)return null;
 const ids=new Set(event.sourceIds);
 const sources=workspace.rows.filter(row=>ids.has(row.fingerprint)).map(row=>({
  filename:workspace.imports.find(batch=>batch.id===row.batchId)?.filename??'Statement',
  line:row.line,fields:Object.entries(row.data).filter(([label,value])=>value&&taxFields.has(label.toLowerCase()))
 }));
 const line=data.tax.lines.find(row=>row.eventId===eventId);
 const warnings=[...new Set([...event.warnings,...line?.warnings??[],...data.tax.warnings.filter(item=>item.eventId===eventId).map(item=>item.message)])];
 const needed=new Set<string>();
 for(const warning of warnings){
  if(/dividend|withholding/i.test(warning))needed.add('Use the dividend statement to check the issuer, gross payment and withholding. Record the evidence that supports the treatment.');
  else if(/settlement|proceeds became|receipt date/i.test(warning))needed.add('Find the cash or settlement record that shows when proceeds became available. Enter its verified receipt date below.');
  else if(/basis|acquisition|original cost|insufficient lots/i.test(warning))needed.add('Find the original acquisition record or the sending wallet history. Verify the acquisition cost before entering it.');
  else if(/collectible|rips|buyback/i.test(warning))needed.add('Find the purchase receipt and buyback record with the same card or order identifier.');
  else if(/exchange rate|historical fx/i.test(warning))needed.add('Find the published historical exchange rate for the recorded date and currency.');
  else if(/reward|cashback/i.test(warning))needed.add('Find the purchase reference or reward-program record showing what triggered the credit.');
  else needed.add(warning);
 }
 const review=workspace.reviews.find(item=>item.eventId===eventId);
 return {sources,needed:[...needed],review};
}
