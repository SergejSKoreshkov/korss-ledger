import {acceptsPeer,chainId,compatibleAmounts,referenceOf,revolutPurchaseDay,savingsPurpose,type Counterparties,type MatchReason} from './transfer-evidence';
import {D,taxDate} from './money';
import {maskedRevolutTopUp} from './category-matching';
import type {Event,ReviewValue,SourceRow} from './types';

export function linkTransfer(out:Event, into:Event,reason:MatchReason){
 out.transfer={peerId:into.id,account:into.account,reason};
 into.transfer={peerId:out.id,account:out.account,reason};
}

type Movement={event:Event; amount:ReturnType<typeof D>; row?:SourceRow; reference?:string; purchaseDay?:string; savings?:string|null};

// Only cash pairs use a two-day settlement window. Blockchain and manual
// matches retain their independent reference-based rules.
function nearby(items:Movement[],bounded:boolean){
 if(!bounded||items.length<12)return ()=>items;
 const buckets=new Map<number,Movement[]>();
 const day=(m:Movement)=>Date.parse(taxDate(m.event.date))/86400000;
 for(const item of items){
   const key=day(item),bucket=buckets.get(key)??[];
   bucket.push(item);buckets.set(key,bucket);
 }
 return (item:Movement)=>{
   const key=day(item);
   return [-2,-1,0,1,2].flatMap(delta=>buckets.get(key+delta)??[]);
 };
}

function pairUnique(groups:Map<string,Movement[]>,match:(out:Movement,into:Movement)=>boolean,link:(out:Event,into:Event)=>void,bounded=false) {
 for(const group of groups.values()){
  const outgoing=group.filter(item=>item.amount.lt(0)&&!item.event.transfer);
  const incoming=group.filter(item=>item.amount.gt(0)&&!item.event.transfer);
  const candidatesFor=nearby(incoming,bounded);
  const matches=new Map<Movement,Movement[]>();
  const reverse=new Map<Movement,number>();
  for(const out of outgoing){
   const candidates=candidatesFor(out).filter(into=>out.event.account!==into.event.account&&match(out,into));
   matches.set(out,candidates);
   for(const into of candidates)reverse.set(into,(reverse.get(into)??0)+1);
  }
  for(const [out,candidates] of matches){
   const [into]=candidates;
   if(candidates.length===1&&reverse.get(into)===1)link(out.event,into.event);
  }
 }
}

export function reconcileTransfers(events:Event[], rows:Map<string,SourceRow>, peers:Counterparties, reviews:Record<string,ReviewValue>,excluded:Set<string>){
 const blockchain=new Map<string,Movement[]>();
 const cash=new Map<string,Movement[]>();
 const manual=new Map<string,Movement[]>();
 const topups=new Map<string,Movement[]>();
 const collect=(map:Map<string,Movement[]>,key:string,item:Movement)=>{
  const group=map.get(key)??[];group.push(item);map.set(key,group);
 };
 for(const event of events){
  const reviewed=reviews[event.id]?.kind;
  if(excluded.has(event.id)||event.transfer||reviewed&&!['INTERNAL','TRANSFER_IN','TRANSFER_OUT'].includes(reviewed)||event.legs.length!==1)continue;
  const leg=event.legs[0];
  const amount=D(leg.quantity);
  if(amount.isZero())continue;
  const row=rows.get(event.id);
  if(!leg.asset.startsWith('cash:')){
   const possibleWithdrawal=amount.lt(0)&&event.kind==='SELL'&&row?.format==='cdc-crypto'&&
    ['crypto_payment','card_top_up'].includes(event.rawKind);
   if(!row||!possibleWithdrawal&&event.kind!==(amount.lt(0)?'TRANSFER_OUT':'TRANSFER_IN'))continue;
   const reference=chainId(row);
   if(reference)collect(blockchain,leg.asset+'|'+reference,{event,amount,row});
   continue;
  }
  if(!['EXPENSE','INCOME','INTERNAL','DEPOSIT','WITHDRAWAL'].includes(event.kind))continue;
  const key=leg.asset+'|'+amount.abs().toFixed();
  const group=event.rawKind==='manual'?(event as Event&{group?:string}).group:undefined;
  if(group){
   collect(manual,group+'|'+key,{event,amount});
  }else if(row?.format.startsWith('bank-')){
   const peer=peers.accounts.get(event.id);
   if(peer!==undefined&&peer!==event.account)event.kind='INTERNAL';
   const purchaseDay=amount.lt(0)&&row.format==='bank-swedbank'?revolutPurchaseDay(event,row.data.Date):undefined;
   const movement={event,amount,row,reference:referenceOf(row),purchaseDay,
    savings:row.format==='bank-swedbank'?savingsPurpose(event.description):null};
   collect(cash,key,movement);
   if(purchaseDay)collect(topups,key+'|'+purchaseDay,movement);
   if(amount.gt(0)&&row.format==='bank-revolut'&&row.data.ProviderType==='topup')
    collect(topups,key+'|'+taxDate(event.date),movement);
  }else if(['DEPOSIT','WITHDRAWAL'].includes(event.kind)&&row){
   collect(cash,key,{event,amount,row});
  }else if(event.kind==='INTERNAL'&&(row?.format==='cdc-cash'&&event.rawKind==='viban_card_top_up'||
    row?.format==='cdc-crypto'&&event.rawKind==='card_top_up'||row?.format==='cdc-card')){
   collect(cash,key,{event,amount,row});
  }
 }
 pairUnique(blockchain,(out,into)=>{
  if(Math.abs(Date.parse(out.event.date)-Date.parse(into.event.date))>7*86_400_000)return false;
  return compatibleAmounts(out.event,into.event,rows);
 },(out,into)=>{
  linkTransfer(out,into,'blockchain');
  out.kind='TRANSFER_OUT';
  into.warnings=[];
  out.warnings=[];
 });
 const closeInTime=(out:Movement,into:Movement)=>
  Math.abs(Date.parse(taxDate(out.event.date))-Date.parse(taxDate(into.event.date)))<=2*86_400_000;
 const classifyCash=(reason:MatchReason)=>(out:Event,into:Event)=>{
  linkTransfer(out,into,reason);
  for(const event of [out,into])if(!['DEPOSIT','WITHDRAWAL'].includes(event.kind))event.kind='INTERNAL';
 };
 const agrees=(out:Movement,into:Movement)=>closeInTime(out,into)&&acceptsPeer(out.event,into.event,peers);
 const pointsTo=(a:Movement,b:Movement)=>peers.accounts.get(a.event.id)===b.event.account;
 const shared=(a:Movement,b:Movement)=>!!a.reference&&a.reference===b.reference;
 const reciprocal=(out:Movement,into:Movement)=>agrees(out,into)&&pointsTo(out,into)&&pointsTo(into,out);
 // Resolve the most specific keys first. Every automatic link requires uniqueness in both directions.
 pairUnique(cash,(a,b)=>reciprocal(a,b)&&shared(a,b),classifyCash('reference'),true);
 pairUnique(cash,reciprocal,classifyCash('account'),true);
 pairByReference(events,rows,reviews,peers,excluded);
 pairUnique(topups,(a,b)=>acceptsPeer(a.event,b.event,peers),classifyCash('topup'));
 pairUnique(cash,(out,into)=>!out.purchaseDay&&agrees(out,into)&&out.row?.format==='bank-swedbank'&&
  maskedRevolutTopUp.test(out.event.description)&&into.row?.format==='bank-revolut'&&
  into.row.data.ProviderType==='topup',classifyCash('topup'),true);
 pairUnique(cash,(a,b)=>!!a.savings&&a.savings===b.savings&&a.row?.scope===b.row?.scope&&agrees(a,b),classifyCash('savings'),true);
 pairUnique(cash,(out,into)=>{
  if(!agrees(out,into)||into.row?.format!=='cdc-card')return false;
  if(out.row?.format==='cdc-cash'||out.row?.format==='cdc-crypto')return out.row.scope===into.row.scope;
  return !!out.row?.format.startsWith('bank-')&&/\bcrypto[ .]com\b/i.test(out.event.description);
 },classifyCash('card'),true);
 // One statement may omit the counterparty. Only use a unique, compatible bank movement.
 const plausible=(item:Movement)=>['INTERNAL','DEPOSIT','WITHDRAWAL'].includes(item.event.kind)||
  !!item.row?.format.startsWith('bank-')&&!item.row.data.Kind&&
  (!item.row.data.CategoryMerchant||item.row.format==='bank-camt')&&
  (!item.row.data.ProviderType||item.row.data.ProviderType==='transfer');
 pairUnique(cash,(a,b)=>agrees(a,b)&&(pointsTo(a,b)&&plausible(b)||pointsTo(b,a)&&plausible(a)),classifyCash('account'),true);
 const manualLink=(a:Event,b:Event)=>linkTransfer(a,b,'manual');
 pairUnique(manual,()=>true,manualLink);
 pairInterchangeable(cash,(out,into)=>agrees(out,into)&&!!out.row?.data.Account&&!!into.row?.data.Account&&
  out.event.kind==='INTERNAL'&&into.event.kind==='INTERNAL'&&
  (out.row.format!=='bank-revolut'&&into.row.format!=='bank-revolut'||shared(out,into)),classifyCash('repeated'),true);
 pairInterchangeable(manual,()=>true,manualLink);
 // A known account is useful even before its statement arrives. Never invent the other leg.
 for(const group of cash.values())for(const {event} of group){
  const account=peers.accounts.get(event.id);
  if(!event.transfer&&account&&account!==event.account)event.transfer={account,peerId:'',reason:'account'};
 }
}

export type TransferLink={from:string;to:string};
export type TransferTarget={account:string};
export type TransferDecisions={links?:TransferLink[];targets?:Record<string,TransferTarget>;dismissed?:string[]};

const cashLeg=(event:Event)=>event.legs.length===1&&event.legs[0].asset.startsWith('cash:')?event.legs[0]:undefined;
const signed=(event:Event)=>event.legs.length===1?D(event.legs[0].quantity):D(0);

// User decisions run before automatic matching, so a confirmed pair or destination always wins.
export function applyTransferDecisions(events:Event[],decisions:TransferDecisions,rows:Map<string,SourceRow>){
 const byId=new Map(events.map(event=>[event.id,event]));
 for(const link of decisions.links??[]){
  const out=byId.get(link.from),into=byId.get(link.to);
  if(!out||!into||out.transfer||into.transfer||out.account===into.account)continue;
  if(!compatibleAmounts(out,into,rows))continue;
  linkTransfer(out,into,'confirmed');
  if(cashLeg(out)&&cashLeg(into)){
   for(const event of [out,into])if(!['DEPOSIT','WITHDRAWAL'].includes(event.kind))event.kind='INTERNAL';
  }
  else{out.kind='TRANSFER_OUT';into.kind='TRANSFER_IN';out.warnings=[];into.warnings=[];}
 }
 for(const [eventId,target] of Object.entries(decisions.targets??{})){
  const event=byId.get(eventId);
  if(!event||event.transfer||!target.account||target.account===event.account||signed(event).isZero())continue;
  event.transfer={peerId:'',account:target.account,reason:'target'};
  if(cashLeg(event)){if(!['DEPOSIT','WITHDRAWAL'].includes(event.kind))event.kind='INTERNAL';}
  else event.kind=signed(event).lt(0)?'TRANSFER_OUT':'TRANSFER_IN';
 }
}

function markedTopup(event:Event){
 return event.rawKind==='bank-swedbank'&&maskedRevolutTopUp.test(event.description);
}

function fundingCompatible(event:Event,other:Event,rows:Map<string,SourceRow>){
 const [debit,credit]=signed(event).lt(0)?[event,other]:[other,event];
 if(!markedTopup(debit))return true;
 const day=revolutPurchaseDay(debit,taxDate(debit.date));
 return credit.rawKind==='bank-revolut'&&rows.get(credit.id)?.data.ProviderType==='topup'&&
   (!day||taxDate(credit.date)===day);
}

const cashTransferKinds = new Set(['INTERNAL','EXPENSE','INCOME','DEPOSIT','WITHDRAWAL']);
const dayDistance = (a: Event, b: Event) => Math.abs(Date.parse(taxDate(a.date))-Date.parse(taxDate(b.date)))/86_400_000;
const cashMovementKey = (event: Event, amount: ReturnType<typeof D>) =>
 JSON.stringify([event.account,cashLeg(event)?.asset,amount.toFixed()]);

function cashMovements(events: Event[]) {
 const index = new Map<string, Event[]>();
 for (const event of events) {
  if (!cashLeg(event) || !cashTransferKinds.has(event.kind) || signed(event).isZero()) continue;
  const key = cashMovementKey(event,signed(event));
  const group = index.get(key) ?? [];
  group.push(event);
  index.set(key,group);
 }
 return (account: string, event: Event, amount: ReturnType<typeof D>) =>
  (index.get(JSON.stringify([account,cashLeg(event)?.asset,amount.toFixed()])) ?? [])
   .filter(other => {
    const debit=amount.gt(0)?event:other;
    const credit=debit===event?other:event;
    const purchase=markedTopup(debit)&&revolutPurchaseDay(debit,taxDate(debit.date));
    return purchase?purchase===taxDate(credit.date):dayDistance(event,other)<=3;
   });
}

export function reconcileTargetedTransfers(events: Event[], rows:Map<string,SourceRow>, peers:Counterparties, reviews: Record<string,ReviewValue>, excluded: Set<string>) {
 const byMovement = cashMovements(events);
 const candidates = new Map<string, Event[]>();
 const claims = new Map<string, number>();
 const eligible = (event: Event) => !excluded.has(event.id) &&
  (!reviews[event.id]?.kind || reviews[event.id].kind==='INTERNAL');
 for (const event of events) {
  if (!event.transfer || event.transfer.peerId || event.transfer.reason==='account' || !cashLeg(event) || !eligible(event)) continue;
  const matches = byMovement(event.transfer.account,event,signed(event).neg()).filter(peer =>
   eligible(peer) && !peer.transfer?.peerId && (!peer.transfer || peer.transfer.account===event.account) &&
   acceptsPeer(event,peer,peers)&&fundingCompatible(event,peer,rows));
  candidates.set(event.id,matches);
  for (const peer of matches) claims.set(peer.id,(claims.get(peer.id)??0)+1);
 }
 for (const event of events) {
  const matches = candidates.get(event.id);
  if (matches?.length!==1) continue;
  const [peer] = matches;
  if (claims.get(peer.id)!==1 || event.transfer?.peerId || peer.transfer?.peerId) continue;
  if (candidates.has(peer.id) && candidates.get(peer.id)?.length!==1) continue;
  linkTransfer(event,peer,event.transfer?.reason??'target');
  for (const leg of [event,peer]) if (!['DEPOSIT','WITHDRAWAL'].includes(leg.kind)) leg.kind='INTERNAL';
 }
}

// A manual transfer is provisional on each side until an imported movement supports it.
export function reconcileManualTransfers(events: (Event & {group?:string})[], reviews: Record<string,ReviewValue>,excluded:Set<string>,peers:Counterparties) {
 const byMovement = cashMovements(events.filter(event => event.sourceIds.length>0&&!excluded.has(event.id)));
 const groups = new Map<string, Event[]>();
 for (const event of events) {
  if (event.rawKind!=='manual' || event.kind!=='INTERNAL' || !event.group || !cashLeg(event)) continue;
  const legs = groups.get(event.group) ?? [];
  legs.push(event);
  groups.set(event.group,legs);
 }
 const matches = new Map<string, Event[]>();
 const claims = new Map<string, number>();
 for (const legs of groups.values()) {
  if (legs.length!==2) continue;
  for (const leg of legs) {
   const candidates = byMovement(leg.account,leg,signed(leg)).filter(event =>
    (!reviews[event.id]?.kind || reviews[event.id].kind==='INTERNAL') &&
    ['INTERNAL','DEPOSIT','WITHDRAWAL'].includes(event.kind) &&
    acceptsPeer(event,legs.find(other=>other!==leg)!,peers));
   matches.set(leg.id,candidates);
   for (const event of candidates) claims.set(event.id,(claims.get(event.id)??0)+1);
  }
 }
 const replaced = new Set<string>();
 for (const legs of groups.values()) {
  if (legs.length!==2 || !legs.some(leg=>matches.get(leg.id)?.length)) continue;
  const groupIds=new Set(legs.map(leg=>leg.id));
  if(legs.some(leg=>leg.transfer&&!groupIds.has(leg.transfer.peerId)))continue;
  const resolved = legs.map(leg=>{
   const candidates=matches.get(leg.id)??[];
   if (!candidates.length) return leg;
   return candidates.length===1 && claims.get(candidates[0].id)===1 ? candidates[0] : undefined;
  });
  const [first,second]=resolved;
  if (!first || !second || first!==legs[0]&&first.transfer?.peerId && first.transfer.peerId!==second.id ||
      second!==legs[1]&&second.transfer?.peerId && second.transfer.peerId!==first.id) continue;
  if(first!==legs[0])replaced.add(legs[0].id);
  if(second!==legs[1])replaced.add(legs[1].id);
  if(first.transfer?.peerId!==second.id)linkTransfer(first,second,'manual');
 }
 return events.filter(event=>!replaced.has(event.id));
}

// A shared bank reference links both sides even across currencies or when only one side was marked as a transfer.
export function pairByReference(events:Event[],rows:Map<string,SourceRow>,reviews:Record<string,ReviewValue>,peers:Counterparties,excluded:Set<string>){
 const groups=new Map<string,Movement[]>();
 for(const event of events){
  const leg=cashLeg(event);
  const reviewed=reviews[event.id]?.kind;
  if(!leg||excluded.has(event.id)||event.transfer||reviewed&&reviewed!=='INTERNAL'||!['INTERNAL','EXPENSE','INCOME','DEPOSIT','WITHDRAWAL'].includes(event.kind))continue;
  const row=rows.get(event.id);
  if(!row?.format.startsWith('bank-'))continue;
  const reference=referenceOf(row);
  if(!reference)continue;
  const group=groups.get(reference)??[];
  group.push({event,amount:D(leg.quantity),row});
  groups.set(reference,group);
 }
 pairUnique(groups,(out,into)=>{
  if(!acceptsPeer(out.event,into.event,peers)||Math.abs(Date.parse(taxDate(out.event.date))-Date.parse(taxDate(into.event.date)))>2*86_400_000)return false;
  if(out.event.legs[0].asset===into.event.legs[0].asset){
   return out.amount.abs().eq(into.amount)&&(out.event.kind==='INTERNAL'||into.event.kind==='INTERNAL'||
    peers.paymentIds.has(out.event.id)&&peers.paymentIds.has(into.event.id));
  }
  return out.event.kind==='INTERNAL'&&into.event.kind==='INTERNAL';
 },(out,into)=>{linkTransfer(out,into,'reference');out.kind='INTERNAL';into.kind='INTERNAL';},true);
}

// Keep independent settlement windows separate. An unmatched payment months later
// cannot invalidate an otherwise complete set. Never split a competing route.
function pairInterchangeable(groups:Map<string,Movement[]>,match:(out:Movement,into:Movement)=>boolean,link:(out:Event,into:Event)=>void,bounded=false){
 const byDate=(a:Movement,b:Movement)=>a.event.date.localeCompare(b.event.date)||a.event.id.localeCompare(b.event.id);
 for(const group of groups.values()){
  const outgoing=group.filter(item=>item.amount.lt(0)&&!item.event.transfer);
  const incoming=group.filter(item=>item.amount.gt(0)&&!item.event.transfer);
  if(outgoing.length<2||incoming.length<2)continue;
  const credits=nearby(incoming,bounded),debits=nearby(outgoing,bounded);
  const seen=new Set<Movement>();
  for(const start of outgoing){
   if(seen.has(start))continue;
   const pending=[start],outs:Movement[]=[],ins:Movement[]=[];
   seen.add(start);
   while(pending.length){
    const item=pending.pop()!;
    const debit=item.amount.lt(0);
    (debit?outs:ins).push(item);
    for(const peer of (debit?credits:debits)(item)){
     if(seen.has(peer)||item.event.account===peer.event.account)continue;
     if(debit?match(item,peer):match(peer,item)){
      seen.add(peer);
      pending.push(peer);
     }
    }
   }
   if(outs.length<2||outs.length!==ins.length||
      outs.some(m=>m.event.account!==outs[0].event.account)||ins.some(m=>m.event.account!==ins[0].event.account))continue;
   outs.sort(byDate);ins.sort(byDate);
   if(outs.every((out,i)=>match(out,ins[i])))outs.forEach((out,i)=>link(out.event,ins[i].event));
  }
 }
}

export type TransferCandidate={eventId:string;account:string;date:string;amount:string;currency:string;description:string;score:number};
export type TransferIssue={eventId:string;account:string;date:string;amount:string;currency:string;description:string;
 blockedRule?:boolean;expectedAccount?:string;status:'incomplete'|'possible';missing:'source'|'destination';candidates:TransferCandidate[]};

const transferKinds=['INTERNAL','EXPENSE','INCOME','REFUND','DEPOSIT','WITHDRAWAL','TRANSFER_IN','TRANSFER_OUT'];
export const transferEntry=(event:Event)=>event.legs.length===1&&transferKinds.includes(event.kind)&&!signed(event).isZero();

// Lists transfers that lack a side and budget entries that look like the two sides of one transfer.
export function transferIssues(events:Event[],rows:Map<string,SourceRow>,decisions:TransferDecisions,exempt:Set<string>=new Set(),peers:Counterparties={accounts:new Map(),paymentIds:new Map()}):TransferIssue[]{
 const dismissed=new Set(decisions.dismissed??[]);
 const open=events.filter(event=>!exempt.has(event.id)&&!dismissed.has(event.id)&&!event.transfer?.peerId&&transferEntry(event));
 const index=new Map<string,Event[]>();
 const internal=new Map<string,Event[]>();
 const day=(event:Event)=>Date.parse(taxDate(event.date));
 function append(index:Map<string,Event[]>,key:string,event:Event){
   const bucket=index.get(key);
   if(bucket)bucket.push(event);
   else index.set(key,[event]);
 }
 for(const event of open){
   const amount=signed(event);
   const date=day(event);
   append(index,[event.legs[0].asset,amount.toFixed(),date].join('|'),event);
   if(event.kind==='INTERNAL'&&event.valueEur)append(internal,[amount.isNegative(),date].join('|'),event);
 }
 const describe=(event:Event)=>({eventId:event.id,account:event.account,date:taxDate(event.date),amount:signed(event).toFixed(),
  currency:event.legs[0].asset.replace(/^cash:/,''),description:event.description});
 const candidatesFor=(event:Event,window:number,ordinary=false)=>{
  const amount=signed(event);
  const reference=referenceOf(rows.get(event.id));
  const exact:Event[]=[],opposite:Event[]=[];
  const booked=taxDate(event.date);
  const date=Date.parse(revolutPurchaseDay(event,booked)??booked);
  for(let offset=-window;offset<=window;offset++){
    const when=date+offset*86400000;
    for(const peer of index.get([event.legs[0].asset,amount.neg().toFixed(),when].join('|'))??[])if(peer.account!==event.account)exact.push(peer);
    if(event.kind==='INTERNAL'&&event.valueEur)for(const peer of internal.get([!amount.isNegative(),when].join('|'))??[])if(peer.account!==event.account)opposite.push(peer);
  }
  const crossCurrency=opposite.filter(other=>cashLeg(event)&&cashLeg(other)&&other.legs[0].asset!==event.legs[0].asset&&
   D(other.valueEur!).abs().minus(D(event.valueEur!).abs()).abs().lte(D(event.valueEur!).abs().mul(0.03)));
  return [...exact,...crossCurrency].filter(other=>{
    if(!acceptsPeer(event,other,peers))return false;
    if(ordinary&&(!other.sourceIds.length||!['INCOME','DEPOSIT','REFUND'].includes(other.kind)&&!markedTopup(event)))return false;
    if(!cashLeg(event))return amount.lt(0)?compatibleAmounts(event,other,rows):compatibleAmounts(other,event,rows);
    return fundingCompatible(event,other,rows);
   })
   .map(other=>({...describe(other),score:(exact.includes(other)?3:1)+(day(other)===date?2:0)+
    (reference&&referenceOf(rows.get(other.id))===reference?3:0)+(other.kind==='INTERNAL'?1:0)}))
   .sort((a,b)=>b.score-a.score||a.date.localeCompare(b.date)).slice(0,6);
 };
 const importedAccounts=new Set(events.filter(event=>event.sourceIds.length).map(event=>event.account));
 const targetMatches=cashMovements(open);
 const targetedPeers=new Set(open.flatMap(event=>event.transfer&&cashLeg(event)?targetMatches(event.transfer.account,event,signed(event).neg()).filter(peer=>acceptsPeer(event,peer,peers)).map(peer=>peer.id):[]));
 const issues:TransferIssue[]=[];
 for(const event of open){
  if(exempt.has(event.id)||dismissed.has(event.id)||event.description.startsWith('Cash-side evidence'))continue;
  const outgoing=signed(event).isNegative();
  const missing=outgoing?'destination' as const:'source' as const;
  if(event.transfer&&event.transfer.reason!=='account'&&!importedAccounts.has(event.transfer.account))continue;
  const issue={...describe(event),blockedRule:peers.accounts.has(event.id),expectedAccount:event.transfer?.account,missing};
  if(event.transfer||['INTERNAL','DEPOSIT','WITHDRAWAL'].includes(event.kind)&&cashLeg(event)||event.kind==='TRANSFER_IN'||event.kind==='TRANSFER_OUT'){
   issues.push({...issue,status:'incomplete',candidates:candidatesFor(event,event.transfer?3:5)});
  }else if(targetedPeers.has(event.id)){
   issues.push({...issue,status:'possible',candidates:candidatesFor(event,3)});
  }else if(outgoing&&event.sourceIds.length&&!dismissed.has(event.id)&&['EXPENSE','WITHDRAWAL'].includes(event.kind)){
   const candidates=candidatesFor(event,3,true);
   if(candidates.length||event.rawKind==='bank-swedbank'&&maskedRevolutTopUp.test(event.description)){
    issues.push({...issue,status:'possible',candidates});
   }
  }
 }
 return issues.sort((a,b)=>b.date.localeCompare(a.date));
}
