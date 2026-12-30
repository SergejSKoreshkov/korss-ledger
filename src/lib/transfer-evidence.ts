import {categoryMatchText,maskedRevolutTopUp} from './category-matching';
import {D} from './money';
import type {Event,SourceRow} from './types';

export function savingsPurpose(description:string){
 const purpose=categoryMatchText(description.split(' · ').at(-1)??'');
 if(purpose==='izmaksa no krajrika')return 'withdrawal';
 if(purpose==='iemaksa krajrika'||purpose==='parskaitijums uz krajriku')return 'contribution';
 return null;
}

// Swedbank can book card charges days later. Only trust the purchase date
// inside the provider's masked card memo and keep the original booking date.
export function revolutPurchaseDay(event:Event,booking:string){
 if(event.rawKind!=='bank-swedbank'||!maskedRevolutTopUp.test(event.description))return;
 const match=event.description.match(/\bPIRKUMS\s+\d{4,6}\*+\d{4}\s+(\d\d)\.(\d\d)\.(\d{4})\b/i);
 if(!match)return;
 const day=match[3]+'-'+match[2]+'-'+match[1];
 const lag=Date.parse(booking)-Date.parse(day);
 if(lag>=0&&lag<=7*86400000&&new Date(day).toISOString().slice(0,10)===day)return day;
}

// The directory maps statement identifiers to Ledger accounts. A register-only
// number proves ownership but does not yet identify a tracked account.
export type BankDirectory=Map<string,string|null>;
export type Counterparties={
 accounts:Map<string,string|null|undefined>;
 paymentIds:Map<string,string>;
};

export function bankCounterparties(events:Event[],rows:Map<string,SourceRow>,directory:BankDirectory){
 const peers:Counterparties={accounts:new Map(),paymentIds:new Map()};
 for(const event of events){
  const row=rows.get(event.id);
  if(!row?.format.startsWith('bank-'))continue;
  const {Account,CounterpartyAccount,EndToEndId}=row.data;
  if(EndToEndId&&referenceOf(row)===EndToEndId)peers.paymentIds.set(event.id,EndToEndId);
  let number=CounterpartyAccount;
  if(!number){
   const mentioned=new Set((event.description.match(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/gi)??[])
     .map(id=>id.toUpperCase()).filter(id=>id!==Account));
   if(mentioned.size===1){
    const [id]=mentioned;
    if(directory.has(id))number=id;
   }
  }
  if(number)peers.accounts.set(event.id,directory.get(number));
 }
 return peers;
}

export function acceptsPeer(event:Event,other:Event,peers:Counterparties){
 if(event.account===other.account)return false;
 const id=peers.paymentIds.get(event.id),otherId=peers.paymentIds.get(other.id);
 if(id&&otherId&&id!==otherId)return false;
 const accepts=(a:Event,b:Event)=>
  (!a.transfer||a.transfer.account===b.account)&&(!peers.accounts.has(a.id)||peers.accounts.get(a.id)===b.account);
 return accepts(event,other)&&accepts(other,event);
}

const placeholder=/^(?:0+|-+|n\/?a|none|null|not\s*provided|sepa|transfer|unknown|payment)$/i;
export function referenceOf(row?:SourceRow){
 if(!row)return '';
 const {EndToEndId,Reference,DocumentNumber,Transaction}=row.data;
 return [EndToEndId,Reference,DocumentNumber,Transaction].map(v=>v?.trim()).find(v=>v&&v.length>=4&&!placeholder.test(v))??'';
}

export function chainId(row?:SourceRow){
 const value=(row?.data.Transaction||row?.data['Transaction Hash']||'').trim();
 if(!value||placeholder.test(value))return '';
 return /^(?:0x)?[a-f\d]{32,}$/i.test(value)?value.replace(/^0x/i,'').toLowerCase():value;
}

export function compatibleAmounts(out:Event,into:Event,rows:Map<string,SourceRow>){
 if(out.account===into.account||out.legs.length!==1||into.legs.length!==1)return false;
 const [a]=out.legs,[b]=into.legs;
 if(!D(a.quantity).isNegative()||D(a.quantity).isZero()||!D(b.quantity).gt(0))return false;
 const cash=a.asset.startsWith('cash:')&&b.asset.startsWith('cash:');
 if(a.asset!==b.asset)return cash;
 const difference=D(a.quantity).abs().minus(b.quantity);
 if(cash)return difference.isZero();
 const debit=rows.get(out.id),tx=chainId(debit),other=chainId(rows.get(into.id));
 if(tx&&other&&tx!==other)return false;
 return difference.isZero()||debit?.format==='ledger-wallet'&&difference.gt(0)&&difference.eq(debit.data.Fee);
}

export const matchReasons={
 account:'The statement identifies your other account.',
 reference:'Both statements share a payment reference.',
 savings:'Both Swedbank entries describe the same Krājrīks movement.',
 topup:'A masked Revolut card payment matches a personal top-up.',
 card:'The wallet debit matches a card top-up.',
 funding:'The bank transfer matches a brokerage or wallet movement.',
 micro:'The two statement entries describe the same micro-investment.',
 blockchain:'The asset and blockchain transaction ID match.',
 repeated:'Repeated transfers between these accounts were paired in date order.',
 manual:'This transfer was entered manually.',
 confirmed:'You confirmed the matching entry.',
 target:'You selected the other account.',
 rule:'A saved transfer rule identified the other account.'
} as const;
export type MatchReason=keyof typeof matchReasons;
