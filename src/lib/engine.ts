import { D, taxDate, assetKey, isFiat, roundMoney } from './money';
import type { Event, FxValue, TaxLine, AccountPolicy } from './types';
import Decimal from 'decimal.js';
import {fxLookup,type FxLookup} from './fx';
import {bankStatementCategory,categoryMatchText,merchantIdentity,reusableMerchant,type CategoryDirection} from './category-matching';
export {categoryMatchText} from './category-matching';
type DType = ReturnType<typeof D>;
type Lot = { quantity: Decimal; cost: Decimal|null; currency: string; acquired: string; warnings: string[] };
export type TaxReport = ReturnType<typeof calculateYear>;
function exchange(amount: string, currency: string, date: string, fx: FxLookup) {
 const rate=fx(date,currency);
 if(!rate)return {value:null,warnings:[`Missing ${currency}/EUR rate at the start of ${date}.`]};
 return {value:D(amount).mul(rate.eurPerUnit),warnings:rate.verified?[]:[`Unverified ${currency}/EUR rate for ${date}.`]};
}
function receiptCost(e: Event, fx: FxLookup) {
 if(e.basisEur!==undefined)return {value:D(e.basisEur),warnings:[] as string[]};
 return exchange(D(e.gross).plus(e.kind==='BUY'?e.fee:0).toFixed(),e.currency,taxDate(e.date),fx);
}
export function taxLedger(events: Event[],rates: FxValue[],method='FIFO',resolveFx=fxLookup(rates)) {
 const inventory=new Map<string,Lot[]>();const lines:TaxLine[]=[]; const issues: {eventId:string;date:string;message:string}[]=[];
 const byId=new Map(events.map(event=>[event.id,event]));
 const movedLots=new Map<string,Lot[]>();
 const inventoryKey=(e:Event,symbol:string)=>`${e.account}|${symbol}`;
 function add(e:Event,symbol:string,quantity:Decimal,cost:Decimal|null,currency:string,warnings:string[]=[]) {
  if(quantity.lte(0))return;const key=inventoryKey(e,symbol);inventory.set(key,[...(inventory.get(key)||[]),{quantity,cost,currency,acquired:taxDate(e.date),warnings}]);
 }
 function take(e:Event,symbol:string,quantity:Decimal) {
  const key=inventoryKey(e,symbol);let lots=inventory.get(key)||[];let remaining=quantity;
  const taken:Lot[]=[];
  if(method==='AVERAGE' && lots.length>1) {
   const total=lots.reduce((s,l)=>s.plus(l.quantity),D(0));
   const currency=lots[0].currency;
   const warnings=lots.flatMap(l=>l.warnings);
   const sameCurrency=lots.every(l=>l.currency===currency);
   if(!sameCurrency)warnings.push('Mixed-currency average basis requires manual review.');
   const cost=sameCurrency&&lots.every(l=>l.cost!==null)?lots.reduce((sum,l)=>sum.plus(l.cost!),D(0)):null;
   lots=[{quantity:total,cost,currency,acquired:lots[0].acquired,warnings}];
  }
  for(const lot of lots) {
   if(remaining.lte(0))break;
   const used=Decimal.min(remaining,lot.quantity),cost=lot.cost?.mul(used.div(lot.quantity))??null;
   taken.push({...lot,quantity:used,cost});
   if(cost!==null&&lot.cost!==null)lot.cost=lot.cost.minus(cost);
   lot.quantity=lot.quantity.minus(used);remaining=remaining.minus(used);
  }
  inventory.set(key,lots.filter(l=>l.quantity.gt(0)));
  return {taken,remaining};
 }
 function consume(e:Event,symbol:string,quantity:Decimal) {
  let cost=D(0),hasBasis=true;const warnings:string[]=[];
  const {taken,remaining}=take(e,symbol,quantity);
  for(const lot of taken){
   if(lot.cost===null){hasBasis=false;warnings.push('Missing acquisition basis for '+symbol+'.');}
   else {
    const fx=exchange(lot.cost.toFixed(),lot.currency,lot.acquired,resolveFx);
    if(fx.value===null)hasBasis=false;else cost=cost.plus(fx.value);warnings.push(...fx.warnings);
   }
   warnings.push(...lot.warnings);
  }
  if(remaining.gt('0.000000000001')){hasBasis=false;warnings.push('Insufficient '+symbol+' acquisition history ('+remaining.toFixed()+' units).');}
  return {cost:hasBasis?cost:null,warnings:[...new Set(warnings)]};
 }
 function moveLots(out:Event,into:Event,symbol:string){
  const existing=movedLots.get(into.id);
  if(existing)return existing;
  const received=D(into.quantity);
  const {taken,remaining}=take(out,symbol,received);
  const fee=D(out.quantity).minus(received);
  if(fee.gt(0))take(out,symbol,fee);
  if(remaining.gt(0))taken.push({quantity:remaining,cost:null,currency:'EUR',acquired:taxDate(into.date),
   warnings:['Insufficient '+symbol+' acquisition history in the sending account.']});
  movedLots.set(into.id,taken);
  return taken;
 }
 for(const e of events) {
  const day=taxDate(e.date);const key=assetKey(e.assetClass,e.symbol);
  if(e.kind==='BUY') {
   const basis=receiptCost(e,resolveFx);
   add(e,key,D(e.quantity),basis.value,'EUR',basis.warnings);
  } else if(e.kind==='TRANSFER_IN'||e.kind==='REWARD'||e.kind==='CASHBACK') {
   const sending=e.kind==='TRANSFER_IN'&&e.transfer?byId.get(e.transfer.peerId):undefined;
   if(sending?.kind==='TRANSFER_OUT'){
    const lots=moveLots(sending,e,key);
    if(e.basisEur===undefined){
     const destination=inventoryKey(e,key);
     inventory.set(destination,[...(inventory.get(destination)??[]),...lots].sort((a,b)=>a.acquired.localeCompare(b.acquired)));
     continue;
    }
   }
   let basis: Decimal|null=null;
   if(e.basisEur!==undefined)basis=D(e.basisEur);
   else if(e.treatment==='zero-basis'||e.treatment==='rebate')basis=D(0);
   else if(e.treatment==='income') {const fx=receiptCost(e,resolveFx);basis=fx.warnings.length?null:fx.value;}
   add(e,key,D(e.quantity),basis,'EUR',basis===null?e.warnings:[]);
  } else if(e.kind==='SWAP') {
   const outgoing=e.legs.filter(l=>!isFiat(l.asset.split(':')[1])&&D(l.quantity).lt(0));
   const incoming=e.legs.filter(l=>!isFiat(l.asset.split(':')[1])&&D(l.quantity).gt(0));
   let basis:DType|null=D(0);const warn=[...e.warnings];
   for(const leg of outgoing){const used=consume(e,leg.asset,D(leg.quantity).abs());basis=basis===null||used.cost===null?null:basis.plus(used.cost);warn.push(...used.warnings);}
   if(incoming.length!==1)warn.push('Multi-asset conversion requires reviewed allocation of carried cost.');
   for(const leg of incoming)add(e,leg.asset,D(leg.quantity),incoming.length===1&&!warn.length?basis:null,'EUR',warn);
   if(warn.length)issues.push({eventId:e.id,date:day,message:warn.join(' ')});
  } else if(e.kind==='SELL') {
   const used=consume(e,key,D(e.quantity));let cost=used.cost;let warnings=[...e.warnings,...used.warnings];
   if(e.lots?.length) {
    cost=D(0);warnings=[...e.warnings];
    const sells=events.filter(s=>s.account===e.account&&s.kind==='SELL'&&s.symbol===e.symbol&&s.date.slice(0,10)===e.date.slice(0,10));
    if(sells.length>1)warnings.push('Multiple sales of the same symbol on this date require broker-lot allocation review.');
    for(const lot of e.lots) {
     const buy=events.find(b=>b.account===e.account&&b.kind==='BUY'&&b.symbol===e.symbol&&b.date.slice(0,10)===lot.acquired);
     const fee=buy&&D(buy.quantity).gt(0)?D(buy.fee).mul(lot.quantity).div(buy.quantity):D(0);
     const fx=exchange(D(lot.cost).plus(fee).toFixed(),lot.currency,lot.acquired,resolveFx);
     cost=cost===null||fx.value===null?null:cost.plus(fx.value);warnings.push(...fx.warnings);
    }
   }
   if(e.basisEur!==undefined){cost=D(e.basisEur);warnings=warnings.filter(w=>!w.includes('acquisition')&&!w.includes('Insufficient'));}
   const receiptDay=e.receiptDay??day;
   const proceeds=exchange(e.gross,e.currency,receiptDay,resolveFx);warnings.push(...proceeds.warnings);
   lines.push({eventId:e.id,date:receiptDay,symbol:e.symbol,type:e.assetClass==='crypto'?'crypto':'stock',proceeds:proceeds.value?.toFixed()??null,cost:cost?.toFixed()??null,gain:proceeds.value&&cost?proceeds.value.minus(cost).toFixed():null,warnings:[...new Set(warnings)],country:e.country||'LV'});
  } else if(e.kind==='FEE'&&e.rawKind.startsWith('ledger-wallet:')) {
   consume(e,key,D(e.quantity));
  } else if(e.kind==='TRANSFER_OUT') {
   const receiving=e.transfer?byId.get(e.transfer.peerId):undefined;
   if(receiving?.kind==='TRANSFER_IN')moveLots(e,receiving,key);
   else {
    const used=consume(e,key,D(e.quantity));issues.push({eventId:e.id,date:day,message:[...e.warnings,...used.warnings].join(' ')});
   }
  } else if(e.kind==='CORPORATE'&&e.legs.some(l=>!l.asset.startsWith('cash:'))) {
   for(const leg of e.legs){if(D(leg.quantity).gt(0))add(e,leg.asset,D(leg.quantity),e.basisEur!==undefined?D(e.basisEur):null,'EUR',e.warnings);else consume(e,leg.asset,D(leg.quantity).abs());}
   issues.push({eventId:e.id,date:day,message:e.warnings.join(' ')});
  }
 }
 return {lines,issues};
}
export function calculateYear(events:Event[], year:number, rates:FxValue[], policies:AccountPolicy[]=[],method='FIFO',resolveFx=fxLookup(rates)) {
 const ledger=taxLedger(events,rates,method,resolveFx);
 const byId=new Map(events.map(event=>[event.id,event]));const rate=year>=2025?'0.255':'0.20';const activity=events.filter(e=>taxDate(e.date).startsWith(String(year)));
 const warnings: {eventId:string;date:string;message:string}[]=[];
 function registered(e: {account:string;date:string}) {
  const p=policies.find(p=>p.account===e.account);
  return p?.regime==='investment'&&p.evidence&&p.effectiveOn&&taxDate(e.date)>=p.effectiveOn;
 }
 const lines=ledger.lines.filter(l=>l.date.startsWith(String(year))&&!registered(byId.get(l.eventId)!));
 for(const line of lines)for(const message of line.warnings)warnings.push({eventId:line.eventId,date:line.date,message});
 let stock=D(0),crypto=D(0);for(const l of lines){if(l.gain===null)continue;if(l.type==='stock')stock=stock.plus(l.gain);else crypto=crypto.plus(l.gain);}
 const stockTaxable=Decimal.max(0,stock),cryptoTaxable=Decimal.max(0,crypto.plus(Decimal.min(0,stock)));
 let investmentIncome=D(0);const accountResults=[];
 for(const policy of policies.filter(p=>p.regime==='investment')) {
  let balance=D(policy.openingContributionEur||0),income=D(0);const valid=Boolean(policy.evidence&&policy.effectiveOn&&policy.openingContributionEur!==null);
  if(!valid)warnings.push({eventId:'account:'+policy.account,date:String(year),message:'Investment account needs registration evidence, effective date and verified opening contribution balance.'});
  for(const e of events.filter(e=>e.account===policy.account&&taxDate(e.date)>=(policy.effectiveOn||'9999')&&Number(taxDate(e.date).slice(0,4))<=year)) {
   if(e.kind==='INTERNAL'&&e.rawKind==='manual')warnings.push({eventId:e.id,date:taxDate(e.date),message:'Verify whether this manual transfer counts as an investment-account contribution or withdrawal.'});
   if(!['DEPOSIT','WITHDRAWAL'].includes(e.kind))continue;
   const fx=receiptCost(e,resolveFx);const sign=e.kind==='DEPOSIT'?1:-1;if(fx.value!==null)balance=balance.plus(fx.value.mul(sign));
   if(taxDate(e.date).startsWith(String(year)))for(const message of fx.warnings)warnings.push({eventId:e.id,date:taxDate(e.date),message});
   if(balance.lt(0)){if(taxDate(e.date).startsWith(String(year)))income=income.plus(balance.abs());balance=D(0);}
  }
  accountResults.push({account:policy.account,remainingContribution:balance.toFixed(2),income:income.toFixed(2),valid});investmentIncome=investmentIncome.plus(income);
 }
 const incomeRows=activity.filter(e=>['REWARD','CASHBACK','DIVIDEND','OTHER','CORPORATE'].includes(e.kind)&&!registered(e));
 let additionalIncome=D(0);const income=incomeRows.map(e=>{
  const fx=receiptCost(e,resolveFx);let state=e.treatment||'unresolved';
  if(!e.warnings.length&&!e.treatment&&e.kind==='CORPORATE')state='unresolved';
  if(state==='income'&&fx.value!==null)additionalIncome=additionalIncome.plus(fx.value);
  if(state==='unresolved')warnings.push({eventId:e.id,date:taxDate(e.date),message:e.warnings[0]||'Confirm income classification and treatment.'});
  if(state==='income')for(const message of fx.warnings)warnings.push({eventId:e.id,date:taxDate(e.date),message});
  return {eventId:e.id,date:taxDate(e.date),symbol:e.symbol,kind:e.kind,gross:fx.value?.toFixed()??null,withholding:e.withholding||'0',state,description:e.description};
 });
 const quarters=[1,2,3,4].map(q=>{
  const qLines=lines.filter(l=>Math.ceil(Number(l.date.slice(5,7))/3)===q);let s=D(0),c=D(0);
  for(const l of qLines){if(l.gain===null)continue;if(l.type==='stock')s=s.plus(l.gain);else c=c.plus(l.gain);}
  const taxable=Decimal.max(0,s).plus(Decimal.max(0,c.plus(Decimal.min(0,s))));
  return {quarter:q,gain:taxable.toFixed(2),quarterlyRequired:taxable.gt(1000),tax:taxable.mul(rate).toFixed(2)};
 });
 return {year,rate,method,lines,income,accounts:accountResults,warnings,quarters,stockGain:stock.toFixed(2),cryptoGain:crypto.toFixed(2),capitalTax:stockTaxable.plus(cryptoTaxable).mul(rate).toFixed(2),investmentIncome:investmentIncome.toFixed(2),investmentTax:investmentIncome.mul(rate).toFixed(2),otherIncome:additionalIncome.toFixed(2),otherIncomeEstimate:additionalIncome.mul(rate).toFixed(2),estimatedTotal:stockTaxable.plus(cryptoTaxable).plus(investmentIncome).plus(additionalIncome).mul(rate).toFixed(2),exportReady:lines.length>0&&lines.every(line=>line.gain!==null&&!line.warnings.length)};
}
export function positions(events:Event[]) {
 const balances=new Map<string,{key:string;account:string;quantity:Decimal}>();
 for(const e of events)for(const leg of e.legs){const id=`${e.account}|${leg.asset}`;const item=balances.get(id)||{key:leg.asset,account:e.account,quantity:D(0)};item.quantity=item.quantity.plus(leg.quantity);balances.set(id,item);}
 return [...balances.values()].filter(b=>b.quantity.abs().gt('0.0000000001')).map(b=>({...b,quantity:b.quantity.toFixed(),warning:b.quantity.lt(0)&&!b.key.startsWith('cash:')?'Negative balance: missing history or a corporate action needs review.':null}));
}
export const defaultCategories = ['Groceries','Dining','Transport','Shopping','Subscriptions','Housing','Health','Travel','Entertainment','Collectibles','Fees','Interest paid','Loan repayments','Other'];
export const defaultCategoryMatches:Record<string,string[]> = {
 Groceries:['rimi','lidl','maxima','grocery','aldi','elvi','top','mego'],
 Dining:['wolt','bolt food','kfc','restaurant','restorāns','cafe','pizza','hacapur'],
 Transport:['bolt','yandex','circle k','circlek','neste','dus','csdd','rīgas satiksme','mobilly'],
 Subscriptions:['spotify','netflix','youtube','apple com','google'],
 Health:['pharma','aptieka','drogas'],
 Collectibles:['rips card','trading rips'],
 Fees:['commission fee','bank fee','komisijas maksa','konta apkalpošanas maksa']
};

const defaultMatchers = Object.entries(defaultCategoryMatches).flatMap(([category,aliases])=>
 aliases.map(alias=>({category,match:' '+categoryMatchText(alias)+' '}))
);

export type CategoryRule = {contains:string;category:string;direction?:CategoryDirection;matchMode?:'phrase'|'merchant'|'identity'};
export const defaultIncomeCategories=['Salary','Dividends','Refunds','Sale','Grants','Awards','Other'];
export function isBudgetIncome(event:Event){
 return event.kind==='INCOME'||event.kind==='DIVIDEND';
}
export function matchCategory(description:string,rules:CategoryRule[],direction:CategoryDirection='spending') {
 const normalized=categoryMatchText(description);
 let best:{category:string;match:string}|undefined;
 const merchant=categoryMatchText(description.split(' · ',1)[0]);
 let identity:{original:string;normalized:string}|undefined;
 for(const rule of rules){
  if((rule.direction??'spending')!==direction)continue;
  const match=categoryMatchText(rule.contains);
  const target=rule.matchMode==='merchant'?merchant:normalized;
  if(rule.matchMode==='identity')identity??={original:merchantIdentity(description),normalized:reusableMerchant(description)};
  const matches=rule.matchMode==='identity'?(identity?.original===match||identity?.normalized===match):
    rule.matchMode?(' '+target+' ').includes(' '+match+' '):target.includes(match);
  if(match&&matches&&(!best||match.length>best.match.length))best={category:rule.category,match};
 }
 if(best)return best.category;
 if(direction==='income'){
  const incomeAliases=[['Salary',/\b(?:alga|darba samaksa|salary|payroll)\b/u],['Grants',/\b(?:stipendija|scholarship)\b/u]] as const;
  return incomeAliases.find(([,pattern])=>pattern.test(normalized))?.[0]??null;
 }
 const phrase=' '+normalized+' ';
 return defaultMatchers.find(item=>phrase.includes(item.match))?.category ?? null;
}
export function categorize(description:string,rules:CategoryRule[],direction:CategoryDirection='spending') {
 return matchCategory(description,rules,direction)??'Other';
}
export function budgetDirection(event:Event):CategoryDirection|null {
 return isBudgetIncome(event)?'income':['EXPENSE','REFUND'].includes(event.kind)?'spending':null;
}
export function budgetCategory(event:Event,overrides:Record<string,string>,rules:CategoryRule[]) {
 const direction=budgetDirection(event);
 if(!direction)return null;
 return overrides[event.id]||(event.kind==='DIVIDEND'?'Dividends':matchCategory(event.description,rules,direction))||
   (direction==='spending'&&event.rawKind==='revolut-personal-fee'?'Fees':null)||
   (direction==='spending'&&event.rawKind==='bank-swedbank'?bankStatementCategory(event.description):null);
}
export function expenseSummary(events:Event[],year:number,overrides:Record<string,string>,rules:CategoryRule[]) {
 const rows=events.filter(e=>['EXPENSE','REFUND'].includes(e.kind)&&taxDate(e.date).startsWith(String(year))).map(e=>{
  const category=budgetCategory(e,overrides,rules);
  return {eventId:e.id,date:taxDate(e.date),description:e.description,category:category??'Other',pendingCategory:category===null,amount:e.valueEur===null?null:D(e.valueEur).mul(e.kind==='REFUND'?-1:1).toFixed(2),missingFx:e.valueEur===null,currency:e.currency,nativeAmount:e.gross};
 });
 const totals=new Map(defaultCategories.map(name=>[name,D(0)]));
 const monthTotals=Array.from({length:12},()=>D(0));
 let net=D(0),missingFx=0;
 for(const row of rows){
  if(row.amount===null){missingFx++;continue;}
  totals.set(row.category,(totals.get(row.category)??D(0)).plus(row.amount));
  const month=Number(row.date.slice(5,7))-1;
  monthTotals[month]=monthTotals[month].plus(row.amount);
  net=net.plus(row.amount);
 }
 return {rows,missingFx,total:roundMoney(net),
  categories:[...totals].map(([name,value])=>({name,total:roundMoney(value)})),
  months:monthTotals.map((value,index)=>({month:index+1,total:roundMoney(value)}))};
}


export function incomeSummary(events:Event[],year:number,overrides:Record<string,string>,rules:CategoryRule[],verifiedFx:Map<string,string>){
 const rows=events.filter(e=>isBudgetIncome(e)&&taxDate(e.date).startsWith(String(year))).map(e=>{
  const date=taxDate(e.date),fx=verifiedFx.get(date+'|'+e.currency);
  const gross=e.valueEur??(fx&&D(fx).gt(0)?D(e.gross).div(fx).toFixed():null);
  const category=budgetCategory(e,overrides,rules);
  return {eventId:e.id,account:e.account,date,description:e.description,
   category:category??'Other',pendingCategory:category===null,
   amount:gross,missingFx:gross===null};
 });
 const amounts=new Map<string,Decimal>();
 for(const row of rows)if(row.amount!==null)amounts.set(row.category,(amounts.get(row.category)??D(0)).plus(row.amount));
 return {rows,categories:[...amounts].map(([name,total])=>({name,total:total.toFixed(2)})),
  total:[...amounts.values()].reduce((sum,total)=>sum.plus(total),D(0)).toFixed(2)};
}
