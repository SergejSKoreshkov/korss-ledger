import {taxDate} from './money';
import type {Event} from './types';

export type ReviewIssue = Pick<Event, 'date' | 'description' | 'kind' | 'symbol' | 'warnings' | 'account' | 'rawKind'> & {eventId: string};
export const isExplicitCardCashback=(description:string)=>/^card cashback$/i.test(description.trim());
const classification = (event: Event) => event.warnings.length === 1 && (
  event.kind === 'REWARD' && event.warnings[0].startsWith('Reward treatment pending') ||
  event.kind === 'CASHBACK' && event.warnings[0].startsWith('Cashback treatment pending') ||
  event.kind === 'DIVIDEND' && event.warnings[0].startsWith('Confirm foreign-dividend exemption')
);

export function reviewGroups(events: Event[], year: number) {
  const groups = new Map<string,{key:string;reason:string;account:string;source:string;kind:Event['kind'];bulk:boolean;items:ReviewIssue[]}>();
  for (const event of events) {
    if (!event.warnings.length || !taxDate(event.date).startsWith(String(year))) continue;
    const {id:eventId, date, description, kind, symbol, warnings, account, rawKind} = event;
    const bulk = classification(event);
    const reason = warnings[0];
    const key = JSON.stringify([account,rawKind,kind,reason,bulk,kind==='DIVIDEND'?event.country:null,
      ...(rawKind==='referral_card_cashback'&&isExplicitCardCashback(description)?['card-purchase-label']:[])]);
    const group = groups.get(key) ?? {key,reason,account,source:rawKind,kind,bulk,items:[]};
    group.items.push({eventId,date,description,kind,symbol,warnings,account,rawKind});
    groups.set(key,group);
  }
  return [...groups.values()].sort((a,b)=>b.items.length-a.items.length);
}
