import {D,taxDate} from './money';
import {maskedRevolutTopUp} from './category-matching';
import type {Event,ReviewValue,SourceRow} from './types';

export function linkTransfer(out:Event, into:Event){
 out.transfer={peerId:into.id,account:into.account};
 into.transfer={peerId:out.id,account:out.account};
}

type Movement={event:Event; amount:ReturnType<typeof D>; row?:SourceRow; peer?:string; accountNumber?:string; reference?:string};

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

export function reconcileTransfers(events:Event[], rows:Map<string,SourceRow>, ownedAccounts:Set<string>, reviews:Record<string,ReviewValue>){
 const blockchain=new Map<string,Movement[]>();
 const cash=new Map<string,Movement[]>();
 const manual=new Map<string,Movement[]>();
 const collect=(map:Map<string,Movement[]>,key:string,item:Movement)=>{
  const group=map.get(key)??[];group.push(item);map.set(key,group);
 };
 for(const event of events){
  const reviewed=reviews[event.id]?.kind;
  if(event.transfer||reviewed&&!['INTERNAL','TRANSFER_IN','TRANSFER_OUT'].includes(reviewed)||event.legs.length!==1)continue;
  const leg=event.legs[0];
  const amount=D(leg.quantity);
  if(amount.isZero())continue;
  const row=rows.get(event.id);
  if(!leg.asset.startsWith('cash:')){
   const possibleWithdrawal=amount.lt(0)&&event.kind==='SELL'&&row?.format==='cdc-crypto'&&
    ['crypto_payment','card_top_up'].includes(event.rawKind);
   if(!row||!possibleWithdrawal&&event.kind!==(amount.lt(0)?'TRANSFER_OUT':'TRANSFER_IN'))continue;
   const reference=(row.data.Transaction||row.data['Transaction Hash']||'').trim();
   if(!reference||/^(?:-|n\/a|none|null|not provided)$/i.test(reference))continue;
   collect(blockchain,leg.asset+'|'+(/^(?:0x)?[a-f\d]{32,}$/i.test(reference)?reference.replace(/^0x/i,'').toLowerCase():reference),{event,amount,row});
   continue;
  }
  if(!['EXPENSE','INCOME','INTERNAL','DEPOSIT','WITHDRAWAL'].includes(event.kind))continue;
  const key=leg.asset+'|'+amount.abs().toFixed();
  const group=event.rawKind==='manual'?(event as Event&{group?:string}).group:undefined;
  if(group){
   collect(manual,group+'|'+key,{event,amount});
  }else if(row?.format.startsWith('bank-')){
   const {Account,Reference,DocumentNumber,CounterpartyAccount}=row.data;
   const possibleAccounts=[...new Set((event.description.match(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/gi)??[]).map(value=>value.toUpperCase()))]
    .filter(value=>value!==Account&&ownedAccounts.has(value));
   const peer=CounterpartyAccount||(possibleAccounts.length===1?possibleAccounts[0]:undefined);
   if(peer&&peer!==Account&&ownedAccounts.has(peer))event.kind='INTERNAL';
   collect(cash,key,{event,amount,row,peer,accountNumber:Account,reference:DocumentNumber||Reference});
  }else if(event.kind==='INTERNAL'&&(row?.format==='cdc-cash'&&event.rawKind==='viban_card_top_up'||
    row?.format==='cdc-crypto'&&event.rawKind==='card_top_up'||row?.format==='cdc-card')){
   collect(cash,key,{event,amount,row});
  }
 }
 pairUnique(blockchain,(out,into)=>{
  if(Math.abs(Date.parse(out.event.date)-Date.parse(into.event.date))>7*86_400_000)return false;
  if(out.amount.abs().eq(into.amount))return true;
  const fee=out.row?.format==='ledger-wallet'?D(out.row.data.Fee):D(0);
  return fee.gt(0)&&out.amount.abs().minus(fee).eq(into.amount);
 },(out,into)=>{
  linkTransfer(out,into);
  out.kind='TRANSFER_OUT';
  into.warnings=[];
  out.warnings=[];
 });
 const closeInTime=(out:Movement,into:Movement)=>
  Math.abs(Date.parse(taxDate(out.event.date))-Date.parse(taxDate(into.event.date)))<=2*86_400_000;
 const classifyCash=(out:Event,into:Event)=>{
  linkTransfer(out,into);
  out.kind='INTERNAL';
  into.kind='INTERNAL';
 };
 // Match reciprocal account evidence first so unrelated payments of the same size cannot compete.
 pairUnique(cash,(out,into)=>closeInTime(out,into)&&!!out.accountNumber&&!!into.accountNumber&&
  out.accountNumber!==into.accountNumber&&out.peer===into.accountNumber&&into.peer===out.accountNumber,classifyCash,true);
 // The bank's masked Revolut card charge and Revolut's funding entry
 // are complementary evidence. Unique matching leaves ambiguous repeats open.
 pairUnique(cash,(out,into)=>closeInTime(out,into)&&out.row?.format==='bank-swedbank'&&
  maskedRevolutTopUp.test(out.event.description)&&into.row?.format==='bank-revolut'&&
  into.row.data.ProviderType==='topup',classifyCash,true);
 pairUnique(cash,(out,into)=>{
  if(!closeInTime(out,into))return false;
  if((out.row?.format==='cdc-cash'||out.row?.format==='cdc-crypto')&&into.row?.format==='cdc-card')return out.row.scope===into.row.scope;
  if(out.row?.format.startsWith('bank-')&&into.row?.format==='cdc-card')return /\bcrypto[ .]com\b/i.test(out.event.description);
  if(!out.accountNumber||!into.accountNumber||out.accountNumber===into.accountNumber)return false;
  if(out.peer&&out.peer!==into.accountNumber||into.peer&&into.peer!==out.accountNumber)return false;
  const knownPeer=out.peer===into.accountNumber||into.peer===out.accountNumber;
  const internal=out.event.kind==='INTERNAL'&&into.event.kind==='INTERNAL';
  const sharedReference=!!out.reference&&out.reference===into.reference;
  return internal&&(knownPeer||sharedReference)||knownPeer&&sharedReference;
 },classifyCash,true);
 pairUnique(manual,()=>true,linkTransfer);
 pairByReference(events,rows,reviews);
 // Indistinguishable repeats between the same two accounts would otherwise stay as half-transfers.
 pairInterchangeable(cash,(out,into)=>closeInTime(out,into)&&!!out.accountNumber&&!!into.accountNumber&&out.accountNumber!==into.accountNumber&&
  counterpartiesAgree(out,into)&&out.event.kind==='INTERNAL'&&into.event.kind==='INTERNAL'&&
  (out.row?.format!=='bank-revolut'&&into.row?.format!=='bank-revolut'||!!out.reference&&out.reference===into.reference),classifyCash,true);
 pairInterchangeable(manual,()=>true,linkTransfer);
}

export type TransferLink={from:string;to:string};
export type TransferTarget={account:string};
export type TransferDecisions={links?:TransferLink[];targets?:Record<string,TransferTarget>;dismissed?:string[]};

const cashLeg=(event:Event)=>event.legs.length===1&&event.legs[0].asset.startsWith('cash:')?event.legs[0]:undefined;
const signed=(event:Event)=>event.legs.length===1?D(event.legs[0].quantity):D(0);

// User decisions run before automatic matching, so a confirmed pair or destination always wins.
export function applyTransferDecisions(events:Event[],decisions:TransferDecisions){
 const byId=new Map(events.map(event=>[event.id,event]));
 for(const link of decisions.links??[]){
  const out=byId.get(link.from),into=byId.get(link.to);
  if(!out||!into||out.transfer||into.transfer||out.account===into.account)continue;
  if(!signed(out).lt(0)||!signed(into).gt(0))continue;
  if(out.legs[0].asset!==into.legs[0].asset&&!(cashLeg(out)&&cashLeg(into)))continue;
  linkTransfer(out,into);
  if(cashLeg(out)&&cashLeg(into)){
   for(const event of [out,into])if(!['DEPOSIT','WITHDRAWAL'].includes(event.kind))event.kind='INTERNAL';
  }
  else{out.kind='TRANSFER_OUT';into.kind='TRANSFER_IN';out.warnings=[];into.warnings=[];}
 }
 for(const [eventId,target] of Object.entries(decisions.targets??{})){
  const event=byId.get(eventId);
  if(!event||event.transfer||!target.account||target.account===event.account||signed(event).isZero())continue;
  event.transfer={peerId:'',account:target.account};
  if(cashLeg(event)){if(!['DEPOSIT','WITHDRAWAL'].includes(event.kind))event.kind='INTERNAL';}
  else event.kind=signed(event).lt(0)?'TRANSFER_OUT':'TRANSFER_IN';
 }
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
   .filter(other => dayDistance(event,other)<=3);
}

export function reconcileTargetedTransfers(events: Event[], rows:Map<string,SourceRow>, reviews: Record<string,ReviewValue>, excluded: Set<string>) {
 const byMovement = cashMovements(events);
 const candidates = new Map<string, Event[]>();
 const claims = new Map<string, number>();
 const eligible = (event: Event) => !excluded.has(event.id) &&
  (!reviews[event.id]?.kind || reviews[event.id].kind==='INTERNAL');
 for (const event of events) {
  if (!event.transfer || event.transfer.peerId || !cashLeg(event) || !eligible(event)) continue;
  const matches = byMovement(event.transfer.account,event,signed(event).neg()).filter(peer =>
   eligible(peer) && !peer.transfer?.peerId && (!peer.transfer || peer.transfer.account===event.account) &&
   counterpartiesAgree(
    {event,amount:signed(event),accountNumber:rows.get(event.id)?.data.Account,peer:rows.get(event.id)?.data.CounterpartyAccount},
    {event:peer,amount:signed(peer),accountNumber:rows.get(peer.id)?.data.Account,peer:rows.get(peer.id)?.data.CounterpartyAccount}
   ));
  candidates.set(event.id,matches);
  for (const peer of matches) claims.set(peer.id,(claims.get(peer.id)??0)+1);
 }
 for (const event of events) {
  const matches = candidates.get(event.id);
  if (matches?.length!==1) continue;
  const [peer] = matches;
  if (claims.get(peer.id)!==1 || event.transfer?.peerId || peer.transfer?.peerId) continue;
  if (candidates.has(peer.id) && candidates.get(peer.id)?.length!==1) continue;
  linkTransfer(event,peer);
  for (const leg of [event,peer]) if (!['DEPOSIT','WITHDRAWAL'].includes(leg.kind)) leg.kind='INTERNAL';
 }
}

// A manual transfer is provisional on each side until an imported movement supports it.
export function reconcileManualTransfers(events: (Event & {group?:string})[], reviews: Record<string,ReviewValue>) {
 const byMovement = cashMovements(events.filter(event => event.sourceIds.length>0));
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
    (!event.transfer || event.transfer.account===legs.find(other=>other!==leg)?.account));
   matches.set(leg.id,candidates);
   for (const event of candidates) claims.set(event.id,(claims.get(event.id)??0)+1);
  }
 }
 const replaced = new Set<string>();
 for (const legs of groups.values()) {
  if (legs.length!==2 || !legs.some(leg=>matches.get(leg.id)?.length)) continue;
  const groupIds=new Set(legs.map(leg=>leg.id));
  for(const leg of legs)if(leg.transfer&&groupIds.has(leg.transfer.peerId))delete leg.transfer;
  const resolved = legs.map(leg=>{
   const candidates=matches.get(leg.id)??[];
   if (!candidates.length) return leg;
   replaced.add(leg.id);
   return candidates.length===1 && claims.get(candidates[0].id)===1 ? candidates[0] : undefined;
  });
  const [first,second]=resolved;
  if (!first || !second || first.transfer?.peerId && first.transfer.peerId!==second.id ||
      second.transfer?.peerId && second.transfer.peerId!==first.id) continue;
  linkTransfer(first,second);
 }
 return events.filter(event=>!replaced.has(event.id));
}

const referenceOf=(row:SourceRow|undefined)=>{
 const value=(row?.data.Reference||row?.data.DocumentNumber||row?.data.Transaction||'').trim();
 return value.length>=4&&!/^(?:-|n\/a|none|null|not provided|notprovided|sepa|transfer)$/i.test(value)?value:'';
};
const counterpartiesAgree=(out:Movement,into:Movement)=>
 (!out.peer||!into.accountNumber||out.peer===into.accountNumber)&&(!into.peer||!out.accountNumber||into.peer===out.accountNumber);

// A shared bank reference links both sides even across currencies or when only one side was marked as a transfer.
export function pairByReference(events:Event[],rows:Map<string,SourceRow>,reviews:Record<string,ReviewValue>){
 const groups=new Map<string,Movement[]>();
 for(const event of events){
  const leg=cashLeg(event);
  const reviewed=reviews[event.id]?.kind;
  if(!leg||event.transfer||reviewed&&reviewed!=='INTERNAL'||!['INTERNAL','EXPENSE','INCOME','DEPOSIT','WITHDRAWAL'].includes(event.kind))continue;
  const row=rows.get(event.id);
  if(!row?.format.startsWith('bank-'))continue;
  const reference=referenceOf(row);
  if(!reference)continue;
  const group=groups.get(reference)??[];
  group.push({event,amount:D(leg.quantity),accountNumber:row.data.Account,peer:row.data.CounterpartyAccount});
  groups.set(reference,group);
 }
 pairUnique(groups,(out,into)=>{
  if(!counterpartiesAgree(out,into)||Math.abs(Date.parse(taxDate(out.event.date))-Date.parse(taxDate(into.event.date)))>2*86_400_000)return false;
  if(out.event.legs[0].asset===into.event.legs[0].asset){
   return out.amount.abs().eq(into.amount)&&(out.event.kind==='INTERNAL'||into.event.kind==='INTERNAL');
  }
  return out.event.kind==='INTERNAL'&&into.event.kind==='INTERNAL';
 },(out,into)=>{linkTransfer(out,into);out.kind='INTERNAL';into.kind='INTERNAL';});
}

// Identical transfers between the same two accounts are interchangeable, so pair them in date order.
function pairInterchangeable(groups:Map<string,Movement[]>,match:(out:Movement,into:Movement)=>boolean,link:(out:Event,into:Event)=>void,bounded=false){
 for(const group of groups.values()){
  const outgoing=group.filter(item=>item.amount.lt(0)&&!item.event.transfer);
  const incoming=group.filter(item=>item.amount.gt(0)&&!item.event.transfer);
  const candidatesFor=nearby(incoming,bounded);
  const routes=new Map<string,{outs:Movement[];ins:Movement[]}>();
  for(const out of outgoing){
   const candidates=candidatesFor(out).filter(into=>out.event.account!==into.event.account&&match(out,into));
   const accounts=new Set(candidates.map(into=>into.event.account));
   if(candidates.length<2||accounts.size!==1)continue;
   const key=out.event.account+'>'+[...accounts][0];
   const route=routes.get(key)??{outs:[],ins:[]};route.outs.push(out);routes.set(key,route);
  }
  const reverse=nearby(outgoing,bounded);
  for(const [key,route] of routes){
   const [from,to]=key.split('>');
   route.ins=incoming.filter(into=>into.event.account===to&&reverse(into).filter(out=>out.event.account!==into.event.account&&match(out,into))
    .every(out=>out.event.account===from));
   if(route.outs.length!==route.ins.length)continue;
   const byDate=(a:Movement,b:Movement)=>a.event.date.localeCompare(b.event.date)||a.event.id.localeCompare(b.event.id);
   route.outs.sort(byDate);route.ins.sort(byDate);
   if(route.outs.every((out,index)=>match(out,route.ins[index])))route.outs.forEach((out,index)=>link(out.event,route.ins[index].event));
  }
 }
}

export type TransferCandidate={eventId:string;account:string;date:string;amount:string;currency:string;description:string;score:number};
export type TransferIssue={eventId:string;account:string;date:string;amount:string;currency:string;description:string;
 status:'incomplete'|'possible';missing:'source'|'destination';candidates:TransferCandidate[]};

const transferKinds=['INTERNAL','EXPENSE','INCOME','REFUND','DEPOSIT','WITHDRAWAL','TRANSFER_IN','TRANSFER_OUT'];

// Lists transfers that lack a side and budget entries that look like the two sides of one transfer.
export function transferIssues(events:Event[],rows:Map<string,SourceRow>,decisions:TransferDecisions,exempt:Set<string>=new Set()):TransferIssue[]{
 const dismissed=new Set(decisions.dismissed??[]);
 const open=events.filter(event=>!event.transfer?.peerId&&event.legs.length===1&&!signed(event).isZero()&&transferKinds.includes(event.kind));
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
 const candidatesFor=(event:Event,window:number)=>{
  const amount=signed(event);
  const reference=referenceOf(rows.get(event.id));
  const exact:Event[]=[],opposite:Event[]=[];
  const date=day(event);
  for(let offset=-window;offset<=window;offset++){
    const when=date+offset*86400000;
    for(const peer of index.get([event.legs[0].asset,amount.neg().toFixed(),when].join('|'))??[])if(peer.account!==event.account)exact.push(peer);
    if(event.kind==='INTERNAL'&&event.valueEur)for(const peer of internal.get([!amount.isNegative(),when].join('|'))??[])if(peer.account!==event.account)opposite.push(peer);
  }
  const crossCurrency=opposite.filter(other=>other.legs[0].asset!==event.legs[0].asset&&
   D(other.valueEur!).abs().minus(D(event.valueEur!).abs()).abs().lte(D(event.valueEur!).abs().mul(0.03)));
  return [...exact,...crossCurrency].filter(other=>other.account!==event.account&&Math.abs(day(other)-day(event))<=window*86_400_000)
   .map(other=>({...describe(other),score:(exact.includes(other)?3:1)+(day(other)===day(event)?2:0)+
    (reference&&referenceOf(rows.get(other.id))===reference?3:0)+(other.kind==='INTERNAL'?1:0)}))
   .sort((a,b)=>b.score-a.score||a.date.localeCompare(b.date)).slice(0,6);
 };
 const byId=new Map(events.map(event=>[event.id,event]));
 const importedAccounts=new Set(events.filter(event=>event.sourceIds.length).map(event=>event.account));
 const targetMatches=cashMovements(open);
 const targetedPeers=new Set(open.flatMap(event=>event.transfer&&cashLeg(event)?targetMatches(event.transfer.account,event,signed(event).neg()).map(peer=>peer.id):[]));
 const issues:TransferIssue[]=[];
 for(const event of open){
  if(exempt.has(event.id)||dismissed.has(event.id)||event.description.startsWith('Cash-side evidence'))continue;
  const outgoing=signed(event).isNegative();
  const missing=outgoing?'destination' as const:'source' as const;
  if(event.transfer&&!importedAccounts.has(event.transfer.account))continue;
  const candidates=candidatesFor(event, event.transfer?3:5).filter(item=>!event.transfer||item.account===event.transfer.account);
  if(event.transfer||['INTERNAL','DEPOSIT','WITHDRAWAL'].includes(event.kind)&&cashLeg(event)||event.kind==='TRANSFER_IN'||event.kind==='TRANSFER_OUT'){
   issues.push({...describe(event),status:'incomplete',missing,candidates});
  }else if(targetedPeers.has(event.id)){
   issues.push({...describe(event),status:'possible',missing,candidates});
  }else if(outgoing&&event.sourceIds.length&&!dismissed.has(event.id)&&['EXPENSE','WITHDRAWAL'].includes(event.kind)){
   const candidates=candidatesFor(event,3).filter(candidate=>{
    const other=byId.get(candidate.eventId)!;
    return other.sourceIds.length>0&&['INCOME','DEPOSIT','REFUND'].includes(other.kind);
   });
   if(candidates.length||event.rawKind==='bank-swedbank'&&maskedRevolutTopUp.test(event.description)){
    issues.push({...describe(event),status:'possible',missing,candidates});
   }
  }
 }
 return issues.sort((a,b)=>b.date.localeCompare(a.date));
}
