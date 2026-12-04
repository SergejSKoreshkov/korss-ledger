import {D,taxDate} from './money';
import type {Event,ReviewValue,SourceRow} from './types';

export function linkTransfer(out:Event, into:Event){
 out.transfer={peerId:into.id,account:into.account};
 into.transfer={peerId:out.id,account:out.account};
}

type Movement={event:Event; amount:ReturnType<typeof D>; row?:SourceRow; peer?:string; accountNumber?:string; reference?:string};

function pairUnique(groups:Map<string,Movement[]>,match:(out:Movement,into:Movement)=>boolean,link:(out:Event,into:Event)=>void) {
 for(const group of groups.values()){
  const outgoing=group.filter(item=>item.amount.lt(0)&&!item.event.transfer);
  const incoming=group.filter(item=>item.amount.gt(0)&&!item.event.transfer);
  const matches=new Map<Movement,Movement[]>();
  const reverse=new Map<Movement,number>();
  for(const out of outgoing){
   const candidates=incoming.filter(into=>out.event.account!==into.event.account&&match(out,into));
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
  out.accountNumber!==into.accountNumber&&out.peer===into.accountNumber&&into.peer===out.accountNumber,classifyCash);
 pairUnique(cash,(out,into)=>{
  if(!closeInTime(out,into))return false;
  if((out.row?.format==='cdc-cash'||out.row?.format==='cdc-crypto')&&into.row?.format==='cdc-card')return out.row.scope===into.row.scope;
  if(!out.accountNumber||!into.accountNumber||out.accountNumber===into.accountNumber)return false;
  if(out.peer&&out.peer!==into.accountNumber||into.peer&&into.peer!==out.accountNumber)return false;
  const knownPeer=out.peer===into.accountNumber||into.peer===out.accountNumber;
  const internal=out.event.kind==='INTERNAL'&&into.event.kind==='INTERNAL';
  const sharedReference=!!out.reference&&out.reference===into.reference;
  return internal&&(knownPeer||sharedReference)||knownPeer&&sharedReference;
 },classifyCash);
 pairUnique(manual,()=>true,linkTransfer);
}
