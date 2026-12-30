import {savingsPurpose,type Counterparties} from './transfer-evidence';
import {categoryMatchText,maskedRevolutTopUp} from './category-matching';
import {D} from './money';
import {hash} from './parser';
import type {TransferIssue} from './transfers';
import type {Event,ReviewValue} from './types';

export type TransferRule={account:string;target:string;label:string};
export function transferPattern(event:Event){
 const leg=event.legs.length===1?event.legs[0]:undefined;
 if(!leg?.asset.startsWith('cash:')||!event.sourceIds.length||!['INTERNAL','EXPENSE','INCOME','DEPOSIT','WITHDRAWAL'].includes(event.kind))return null;
 const direction=D(leg.quantity).cmp(0);
 if(!direction)return null;
 const [party]=event.description.split(' · ',1);
 const purpose=categoryMatchText(event.description.split(' · ').at(-1)??'');
 let label=event.description.normalize('NFC').trim().replace(/\s+/gu,' ').toLowerCase();
 let hint:'savings'|'topup'|null=null;
 if(event.rawKind==='bank-swedbank'){
  const card=party.match(maskedRevolutTopUp);
  if(direction<0&&card){label='revolut:'+card[1];hint='topup';}
  if(savingsPurpose(event.description)===(direction>0?'withdrawal':'contribution')){
   label=purpose;hint='savings';
  }
 }
 if(!label||['transfer','payment','deposit','withdrawal','bank entry'].includes(label))return null;
 return {key:hash(JSON.stringify([event.account,event.rawKind,leg.asset,direction,label])),hint};
}

export function groupTransferIssues(events:Event[],issues:TransferIssue[],year:number,accounts:{account:string;displayName:string|null}[]){
 const byId=new Map(events.map(event=>[event.id,event]));
 const grouped=new Map<string,{key:string;items:TransferIssue[];hint:'savings'|'topup'|null}>();
 for(const issue of issues){
  if(!issue.date.startsWith(String(year)))continue;
  const event=byId.get(issue.eventId)!;
  const pattern=transferPattern(event);
  const key=pattern?.key??issue.eventId;
  const route=JSON.stringify([key,issue.expectedAccount,issue.blockedRule]);
  const prior=grouped.get(route);
  if(prior)prior.items.push(issue);
  else grouped.set(route,{key,items:[issue],hint:pattern?.hint??null});
 }
 return [...grouped.values()].map(group=>{
  const [first]=group.items;
  const peers=group.items.map(item=>item.candidates.filter(candidate=>candidate.date===item.date&&candidate.currency===item.currency&&
    candidate.score>=6&&D(candidate.amount).plus(item.amount).isZero()));
  const unique=peers.every(list=>list.length===1)&&(group.items.length>1||peers[0][0].score>=8)&&new Set(peers.map(([item])=>item.eventId)).size===peers.length&&
    new Set(peers.map(([item])=>item.account)).size===1;
  const canRemember=!first.blockedRule&&!first.expectedAccount&&!!transferPattern(byId.get(first.eventId)!);
  let target=canRemember&&unique?peers[0][0].account:null;
  let evidence: 'matching_entries'|'savings_label'|'top_up_label'|null=target?'matching_entries':null;
  if(canRemember&&group.hint&&!target&&!group.items.some(item=>item.candidates.length)){
   const named=accounts.filter(({account,displayName})=>{
    if(account===first.account)return false;
    const label=categoryMatchText(displayName??account);
    return group.hint==='savings'?/\b(?:swedbank savings|krajriks)\b/u.test(label):
      /\brevolut\b/u.test(label)&&!/\b(?:savings|brokerage|investment|investments|cashback|krak|crypto)\b/u.test(label)&&!account.endsWith(':revolut');
   });
   if(named.length===1){
    target=named[0].account;
    evidence=group.hint==='savings'?'savings_label':'top_up_label';
   }
  }
  return {...group,id:hash(JSON.stringify([group.key,target,first.expectedAccount,group.items.map(item=>[item.eventId,item.candidates])])),
    target,evidence,canRemember,
    label:group.hint==='savings'?'Krājrīks transfers':group.hint==='topup'?'Revolut card top-ups':first.description};
 });
}

export function applyTransferRules(events:Event[],rules:Record<string,TransferRule>,reviews:Record<string,ReviewValue>,exempt:Set<string>,peers:Counterparties){
 for(const event of events){
  if(event.transfer||peers.accounts.has(event.id)||exempt.has(event.id)||reviews[event.id]?.kind&&reviews[event.id]?.kind!=='INTERNAL')continue;
  const pattern=transferPattern(event);
  const rule=pattern&&rules[pattern.key];
  if(!rule||rule.account!==event.account||rule.target===event.account)continue;
  event.transfer={account:rule.target,peerId:'',reason:'rule'};
  if(!['DEPOSIT','WITHDRAWAL'].includes(event.kind))event.kind='INTERNAL';
 }
}
