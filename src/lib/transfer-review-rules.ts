import {categoryMatchText,maskedRevolutTopUp} from './category-matching';
import {D,taxDate} from './money';
import {hash} from './parser';
import {linkTransfer,type TransferIssue} from './transfers';
import type {Event,ReviewValue,SourceRow} from './types';

export type TransferRule={account:string;target:string;label:string};
const savingsWithdrawal=/^izmaksa no krajrika$/u;
const savingsContribution=/^(?:iemaksa krajrika|parskaitijums uz krajriku)$/u;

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
  if(direction>0&&savingsWithdrawal.test(purpose)||direction<0&&savingsContribution.test(purpose)){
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
  const pattern=transferPattern(byId.get(issue.eventId)!);
  const key=pattern?.key??issue.eventId;
  const prior=grouped.get(key);
  if(prior)prior.items.push(issue);
  else grouped.set(key,{key,items:[issue],hint:pattern?.hint??null});
 }
 return [...grouped.values()].map(group=>{
  const [first]=group.items;
  const peers=group.items.map(item=>item.candidates.filter(candidate=>candidate.date===item.date&&candidate.currency===item.currency&&
    candidate.score>=6&&D(candidate.amount).plus(item.amount).isZero()));
  const unique=peers.every(list=>list.length===1)&&(group.items.length>1||peers[0][0].score>=8)&&new Set(peers.map(([item])=>item.eventId)).size===peers.length&&
    new Set(peers.map(([item])=>item.account)).size===1;
  let target=unique?peers[0][0].account:null;
  let evidence: 'matching_entries'|'savings_label'|'top_up_label'|null=unique?'matching_entries':null;
  if(group.hint){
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
  return {...group,id:hash(JSON.stringify([group.key,target,group.items.map(item=>[item.eventId,item.candidates])])),
    target,evidence,canRemember:!!transferPattern(byId.get(first.eventId)!),
    label:group.hint==='savings'?'Krājrīks transfers':group.hint==='topup'?'Revolut card top-ups':first.description};
 });
}

export function applyTransferRules(events:Event[],rows:Map<string,SourceRow>,rules:Record<string,TransferRule>,reviews:Record<string,ReviewValue>,exempt:Set<string>){
 const routeKey=(account:string,day:string,asset:string,quantity:string)=>JSON.stringify([account,day,asset,D(quantity).toFixed()]);
 const positions=new Map<string,Event[]>();
 for(const event of events){
  if(exempt.has(event.id)||!transferPattern(event))continue;
  const leg=event.legs[0];
  const key=routeKey(event.account,taxDate(event.date),leg.asset,leg.quantity);
  const group=positions.get(key)??[];
  group.push(event);
  positions.set(key,group);
 }
 for(const event of events){
  if(event.transfer||exempt.has(event.id)||reviews[event.id]?.kind&&reviews[event.id]?.kind!=='INTERNAL')continue;
  const pattern=transferPattern(event);
  const rule=pattern&&rules[pattern.key];
  if(!rule||rule.account!==event.account||rule.target===event.account)continue;
  const leg=event.legs[0];
  const row=rows.get(event.id);
  const date=taxDate(event.date);
  const potential=(positions.get(routeKey(rule.target,date,leg.asset,D(leg.quantity).neg().toFixed()))??[]).filter(peer=>{
   if(peer.transfer||reviews[peer.id]?.kind&&reviews[peer.id]?.kind!=='INTERNAL')return false;
   const other=rows.get(peer.id);
   const reference=(row?.data.Reference??'').trim();
   return (peer.kind==='INTERNAL'||peer.kind==='DEPOSIT'&&pattern?.hint==='topup'||
     reference.length>=4&&reference===other?.data.Reference?.trim()||!!other?.data.CounterpartyAccount&&other.data.CounterpartyAccount===row?.data.Account)&&
    (!row?.data.CounterpartyAccount||!other?.data.Account||row.data.CounterpartyAccount===other.data.Account)&&
    (!other?.data.CounterpartyAccount||!row?.data.Account||other.data.CounterpartyAccount===row.data.Account);
  });
  const peer=potential.length===1?potential[0]:undefined;
  if(peer){
   const matching=(positions.get(routeKey(event.account,date,leg.asset,leg.quantity))??[]).filter(other=>
    !other.transfer?.peerId&&transferPattern(other)?.key===pattern?.key);
   if(matching.length===1){linkTransfer(event,peer);event.kind='INTERNAL';peer.kind='INTERNAL';continue;}
  }
  event.transfer={account:rule.target,peerId:''};event.kind='INTERNAL';
 }
}
