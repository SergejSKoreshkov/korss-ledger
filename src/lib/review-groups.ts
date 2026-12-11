import {taxDate} from './money';
import {hash} from './parser';
import type {Event} from './types';

export type ReviewIssue = Pick<Event, 'date' | 'description' | 'kind' | 'symbol' | 'warnings' | 'account' | 'rawKind'> & {eventId: string};
export const isExplicitCardCashback=(description:string)=>/^card cashback$/i.test(description.trim());
const classification = (event: Event) => event.warnings.length === 1 && (
  event.kind === 'REWARD' && event.warnings[0].startsWith('Reward treatment pending') ||
  event.kind === 'CASHBACK' && event.warnings[0].startsWith('Cashback treatment pending') ||
  event.kind === 'DIVIDEND' && event.warnings[0].startsWith('Confirm foreign-dividend exemption')
);

export const groupTreatments=['income','exempt','rebate','reviewed'] as const;
export type GroupTreatment=typeof groupTreatments[number];
const incomeTreatments:readonly GroupTreatment[]=['income','exempt'];
const cashbackTreatments:readonly GroupTreatment[]=['income','exempt','rebate'];
const reviewedTreatment:readonly GroupTreatment[]=['reviewed'];
type ReviewGroup={key:string;reason:string;account:string;source:string;kind:Event['kind'];bulk:boolean;items:ReviewIssue[]};

export function allowedGroupTreatments(group:ReviewGroup):readonly GroupTreatment[]{
  if(!group.bulk)return [];
  if(group.kind==='CASHBACK')return cashbackTreatments;
  if(group.kind==='EXPENSE')return reviewedTreatment;
  return incomeTreatments;
}

export function reviewGroupVersion(group:ReviewGroup){
  return hash(JSON.stringify(group.items.map(item=>[item.eventId,item.date,item.warnings])));
}

export function reviewGroups(events: Event[], year: number) {
  const groups = new Map<string,ReviewGroup>();
  for (const event of events) {
    if (!event.warnings.length || !(event.receiptDay??taxDate(event.date)).startsWith(String(year))) continue;
    const {id:eventId, date, description, kind, symbol, warnings, account, rawKind} = event;
    const sharedClassification = classification(event);
    const reason = warnings[0];
    const bulk=sharedClassification||warnings.length===1&&(
      kind==='OTHER'&&rawKind.includes('buyback')&&reason.startsWith('Collectible-card sale:')||
      kind==='EXPENSE'&&account.endsWith(':cdc-card')&&reason.startsWith('Possible Rips purchase:'));
    const key = JSON.stringify([account,rawKind,kind,reason,sharedClassification,kind==='DIVIDEND'?event.country:null,
      ...(rawKind==='referral_card_cashback'&&isExplicitCardCashback(description)?['card-purchase-label']:[])]);
    const group = groups.get(key) ?? {key,reason,account,source:rawKind,kind,bulk,items:[]};
    group.bulk&&=bulk;
    group.items.push({eventId,date,description,kind,symbol,warnings,account,rawKind});
    groups.set(key,group);
  }
  return [...groups.values()].sort((a,b)=>b.items.length-a.items.length);
}
