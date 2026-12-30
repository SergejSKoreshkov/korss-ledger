import {D,dateText,taxDate} from './money';
import type {Row} from './types';

export function xmlObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function xmlList(value: unknown) {
  return value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
}

export function xmlText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : xmlTextNode(value);
}

function xmlTextNode(value: unknown) {
  const text = xmlObject(value)['#text'];
  return typeof text === 'string' ? text.trim() : '';
}

function bankDate(value: string) {
  const local = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
  const day = local ? local[3] + '-' + local[2] + '-' + local[1] : value.slice(0, 10);
  const time = Date.parse(day + 'T12:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== day) {
    throw Error('A bank entry has an invalid booking date.');
  }
  return day;
}

export const bankIdentityFields=(row:Row)=>Object.entries(row).filter(([name])=>name!=='CounterpartyAccount'&&name!=='CategoryMerchant'&&name!=='EffectiveBooking'&&name!=='EndToEndId'&&name!=='ConflictingEvidence');
const bankAccountNumber=(value:string)=>value.replace(/\s/g,'').toUpperCase();

function bankRow(date: string, amount: string, currency: string, description: string, account: string, reference: string, kind = '', counterparty = '', merchant = ''): Row {
  const value = amount.trim().replace(/\s/g, '').replace(',', '.');
  const code = currency.trim().toUpperCase();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(value) || !/^[A-Z]{3}$/.test(code)) throw Error('Bank entries require a signed amount and a three-letter currency.');
  if (kind && !['expense', 'income', 'transfer', 'refund'].includes(kind)) throw Error('Bank CSV Kind must be expense, income, transfer or refund.');
  if ((kind === 'expense' && D(value).isPositive()) || (['income', 'refund'].includes(kind) && D(value).isNegative())) {
    throw Error('Bank CSV Kind must agree with the amount sign.');
  }
  return {Date: bankDate(date), Amount: D(value).toFixed(), Currency: code, Description: description.trim() || 'Bank entry',
    Account: bankAccountNumber(account), Reference: reference.trim(), Kind: kind, CounterpartyAccount:bankAccountNumber(counterparty), CategoryMerchant:merchant};
}

export function bankCsv(columns: string[][]): Row[] | null {
  const [header, ...entries] = columns;
  const keys = header.map(field => field.trim().toLowerCase());
  if (!['date', 'description', 'amount', 'currency'].every(key => keys.includes(key))) return null;
  if (new Set(keys).size !== keys.length) throw Error('Bank CSV headers must be unique.');
  return entries.map((entry, index) => {
    if (entry.length !== keys.length) throw Error('Bank CSV row ' + (index + 2) + ' does not match the header.');
    const get = (key: string) => entry[keys.indexOf(key)]?.trim() ?? '';
    return bankRow(get('date'), get('amount'), get('currency'), get('description'), get('account'), get('reference'), get('kind').toLowerCase(),get('counterparty account'),get('merchant')||get('counterparty name'));
  });
}

export const revolutPersonalFields=['Type','Product','Started Date','Completed Date','Description','Amount','Fee','Currency','State','Balance'];

// Offset-free personal exports use the workspace calendar. Preserve the legacy
// timestamp in the fingerprint so saved classifications survive the upgrade.
const localTime=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Riga',dateStyle:'short',timeStyle:'medium',hourCycle:'h23'});
function localBooking(utc:string){
  const wall=Date.parse(utc);
  let instant=wall;
  for(let n=0;n<3;n++){
    const local=Date.parse(localTime.format(new Date(instant)).replace(' ','T')+'Z');
    const delta=Math.floor(wall/1000)*1000-local;
    if(!delta)break;
    instant+=delta;
    if(n===2)throw Error('Check the local booking time during the daylight saving change.');
  }
  const result=new Date(instant).toISOString();
  return result;
}

export function revolutPersonalCsv([header,...entries]:string[][],scope:string,hash:(input:string)=>string) {
  if(revolutPersonalFields.some(column=>!header.includes(column)))throw Error('Map all required Revolut Personal columns.');
  const transactions:{data:Row;line:number}[]=[];
  const snapshots=new Map<string,BankBalance>();
  const closes=new Map<string,{balance:BankBalance;prior:string}[]>();
  const ownTransfers=new Map<string,Row[]>();
  let skipped=0;
  let unknownTypes=0;
  const accountForProduct=(product:string)=>'REVOLUT-PERSONAL:'+scope+':'+product.toUpperCase();
  for(const [index,entry] of entries.entries()){
    if(entry.length!==header.length)throw Error('Revolut Personal row '+(index+2)+' does not match the header.');
    const get=(column:string)=>entry[header.indexOf(column)].trim();
    if(get('State').toUpperCase()!=='COMPLETED'){skipped++;continue;}
    const product=get('Product');
    const type=get('Type').toLowerCase();
    const started=get('Started Date');
    const completed=get('Completed Date');
    const description=get('Description');
    const currency=get('Currency').toUpperCase();
    const amountText=get('Amount'),feeText=get('Fee'),balanceText=get('Balance');
    const number=/^[+-]?\d+(?:\.\d+)?$/;
    if(!product||!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(completed)||
      !number.test(amountText)||!number.test(feeText)||!number.test(balanceText)||D(feeText).lt(0)){
      throw Error('Invalid completed Revolut Personal row '+(index+2)+'. Check booking time, amount, fee and balance.');
    }
    const bookedAt=dateText(completed.replace(' ','T')+(/[Zz]|[+-]\d{2}:\d{2}$/.test(completed)?'':'Z'));
    const amount=D(amountText),fee=D(feeText);
    const savingsTransfer=type==='transfer'&&(product.toLowerCase()==='savings'||/^(?:to|from) (?:pocket|savings)\b/i.test(description));
    const internal=savingsTransfer||['topup','exchange'].includes(type);
    const kind=internal?'transfer':type==='refund'||type==='card refund'||type==='card payment'&&amount.gt(0)?'refund':'';
    if(!['transfer','topup','exchange','fee','charge','card payment','refund','card refund','atm','cash withdrawal','interest'].includes(type))unknownTypes++;
    const account=accountForProduct(product);
    const merchant=type==='card payment'||kind==='refund'?description:'';
    const net=internal?amount:amount.minus(fee);
    const transferKey=JSON.stringify([scope,started,description,currency,amount.abs().toFixed()]);
    const reference=type==='transfer'?'revolut-'+hash(transferKey):'';
    const row=bankRow(completed,net.toFixed(),currency,description,account,reference,kind,'',merchant);
    const effective=/Z$|[+-]\d{2}:\d{2}$/.test(completed)?bookedAt:localBooking(bookedAt);
    Object.assign(row,{Account:account,BookedAt:bookedAt,EffectiveBooking:effective,StartedAt:started,Product:product,ProviderType:type,ProviderFee:fee.toFixed()});
    transactions.push({data:row,line:index+2});
    if(type==='transfer'){
      const group=ownTransfers.get(transferKey)??[];
      group.push(row);
      ownTransfers.set(transferKey,group);
    }
    const date=taxDate(effective);
    const key=JSON.stringify([account,currency,date]);
    const balance:BankBalance={account,currency,date,bookedAt:effective,amount:D(balanceText).toFixed(),position:'closing'};
    const prev=closes.get(key);
    const item={balance,prior:D(balanceText).minus(amount).plus(fee).toFixed()};
    if(!prev||prev[0].balance.bookedAt!<effective)closes.set(key,[item]);
    else if(prev[0].balance.bookedAt===effective)prev.push(item);
  }
  let ambiguous=0;
  for(const [key,items] of closes){
    // A chain of simultaneous bookings ends at the unmatched resulting balance.
    const delta=new Map<string,number>();
    for(const {prior,balance} of items){
      delta.set(prior,(delta.get(prior)??0)-1);
      delta.set(balance.amount,(delta.get(balance.amount)??0)+1);
    }
    const ends=[...delta].filter(([,n])=>n>0);
    const terminal=ends.length===1&&ends[0][1]===1?items.find(i=>i.balance.amount===ends[0][0]):undefined;
    if(items.length===1||terminal)snapshots.set(key,(terminal??items[0]).balance);
    else ambiguous++;
  }
  for(const group of ownTransfers.values()){
    const out=group.find(row=>D(row.Amount).lt(0));
    const incoming=group.find(row=>D(row.Amount).gt(0));
    if(group.length!==2||!out||!incoming||out.Account===incoming.Account||
      out.Product.toLowerCase()!=='savings'&&incoming.Product.toLowerCase()!=='savings')continue;
    out.Kind=incoming.Kind='transfer';
    out.CounterpartyAccount=incoming.Account;
    incoming.CounterpartyAccount=out.Account;
  }
  const warnings=[];
  if(ambiguous)warnings.push(ambiguous+' daily balances skipped because simultaneous bookings have ambiguous closing balances. Check account reconciliation.');
  if(skipped)warnings.push(skipped+' Revolut entries skipped because they were pending, reverted, or otherwise incomplete.');
  if(unknownTypes)warnings.push(unknownTypes+' completed Revolut entries used an unfamiliar transaction type. Review their spending or income classification.');
  const dailyBalances=[...snapshots.values()].sort((a,b)=>a.bookedAt!.localeCompare(b.bookedAt!));
  const bankBalances=[...new Map(dailyBalances.map(b=>[JSON.stringify([b.account,b.currency]),b])).values()];
  return {transactions,bankBalances,dailyBalances,warnings};
}

export function bankXml(document: Record<string, unknown>): Row[] | null {
  if (!document.BkToCstmrStmt) return null;
  return xmlList(xmlObject(document.BkToCstmrStmt).Stmt).flatMap(value => {
    const statement = xmlObject(value);
    const account = xmlObject(statement.Acct);
    const id = xmlObject(account.Id);
    const number = xmlText(id.IBAN) || xmlText(xmlObject(id.Othr).Id);
    if (!number) throw Error('The bank statement is missing an account identifier.');
    return xmlList(statement.Ntry).flatMap(entry => {
      const row = xmlObject(entry);
      const status = xmlText(row.Sts) || xmlText(xmlObject(row.Sts).Cd);
      if (status && status !== 'BOOK') return [];
      const direction = xmlText(row.CdtDbtInd);
      if (!['CRDT','DBIT'].includes(direction)) throw Error('The bank statement has an unknown debit or credit indicator.');
      const date = xmlText(xmlObject(row.BookgDt).Dt) || xmlText(xmlObject(row.BookgDt).DtTm);
      const amount = xmlText(row.Amt);
      if (!/^\d+(?:\.\d+)?$/.test(amount)) throw Error('The bank statement has an invalid entry amount.');
      const currency = xmlText(xmlObject(row.Amt)['@_Ccy']) || xmlText(account.Ccy);
      const details = xmlList(row.NtryDtls).flatMap(group => xmlList(xmlObject(group).TxDtls)).map(xmlObject);
      const partyName = (detail: Record<string,unknown>) => {
        const parties = xmlObject(detail.RltdPties);
        const party = xmlObject(direction === 'DBIT' ? parties.Cdtr : parties.Dbtr);
        return xmlText(party.Nm) || xmlText(xmlObject(party.Pty).Nm);
      };
      const describe = (detail: Record<string,unknown>) => {
        const notes = xmlList(xmlObject(detail.RmtInf).Ustrd).map(xmlText);
        return [partyName(detail), ...notes].filter(Boolean).join(' · ');
      };
      const counterparty = (detail:Record<string,unknown>)=>{
        const parties=xmlObject(detail.RltdPties);
        const id=xmlObject(xmlObject(direction==='DBIT'?parties.CdtrAcct:parties.DbtrAcct).Id);
        return xmlText(id.IBAN);
      };
      const magnitude = (detail: Record<string,unknown>) => {
        const amounts = xmlObject(detail.AmtDtls);
        const matching = [detail.Amt,xmlObject(amounts.TxAmt).Amt,xmlObject(amounts.CntrValAmt).Amt]
          .find(value=>xmlText(xmlObject(value)['@_Ccy'])===currency && /^\d+(?:\.\d+)?$/.test(xmlText(value)));
        return xmlText(matching);
      };
      const detailReference=(detail:Record<string,unknown>)=>{
        const refs=xmlObject(detail.Refs);
        return xmlText(refs.AcctSvcrRef)||xmlText(refs.EndToEndId)||xmlText(refs.TxId);
      };
      // Keep local statement IDs for de-duplication, and the shared payment ID for reconciliation.
      const endToEnd=(detail:Record<string,unknown>)=>xmlText(xmlObject(detail.Refs).EndToEndId);
      const reference = xmlText(row.AcctSvcrRef) || xmlText(row.NtryRef) || (details.length===1?detailReference(details[0]):'');
      const values = details.map(magnitude);
      if (details.length>1 && values.every(Boolean) && values.reduce((sum,value)=>sum.plus(value),D(0)).equals(amount)) {
        return details.map((detail,index)=>{
          const ref = detailReference(detail) || (reference?reference+'#'+(index+1):'');
          return {...bankRow(date,direction==='DBIT'?'-'+values[index]:values[index],currency,describe(detail),number,ref,'',counterparty(detail),partyName(detail)),EndToEndId:endToEnd(detail)};
        });
      }
      const description = details.length>1 ? 'Combined bank entry' : describe(details[0]??{}) || xmlText(row.AddtlNtryInf);
      return [{...bankRow(date, direction === 'DBIT' ? '-' + amount : amount, currency, description, number, reference,'',
        details.length===1?counterparty(details[0]):'',details.length===1?partyName(details[0]):''),EndToEndId:details.length===1?endToEnd(details[0]):''}];
    });
  });
}

export type BankBalance = {account:string;currency:string;date:string;bookedAt?:string;amount:string;position:'opening'|'closing'};

export function swedbankCsv(columns:string[][]) {
  const [header,...entries] = columns;
  const keys = header.map(field=>field.trim().toLowerCase());
  const required = ['klienta konts','ieraksta tips','datums','saņēmējs/maksātājs','informācija saņēmējam','summa','valūta','debets/kredīts','arhīva kods','maksājuma veids'];
  if (!required.every(key=>keys.includes(key))) return null;
  const transactions:{data:Row;line:number}[] = [];
  const bankBalances:BankBalance[] = [];
  const totals = new Map<string,{debit:string;credit:string;opening?:string;closing?:string}>();
  const turnover:{key:string;amount:string;direction:string}[] = [];
  const ignored = new Set<string>();
  for (const [index,entry] of entries.entries()) {
    if (entry.length!==keys.length && !(keys.at(-1)==='' && entry.length===keys.length-1)) {
      throw Error('Swedbank CSV row '+(index+2)+' does not match the header.');
    }
    const get = (key:string)=>entry[keys.indexOf(key)]?.trim()??'';
    const type = get('ieraksta tips');
    if (!['10','20','82','86'].includes(type)) {
      ignored.add(type || 'blank');
      continue;
    }
    const direction = get('debets/kredīts').toUpperCase();
    if (direction!=='D' && direction!=='K') throw Error('Swedbank CSV row '+(index+2)+' has an unknown debit or credit indicator.');
    const amount = get('summa');
    if (!/^\d+(?:[,.]\d+)?$/.test(amount.replace(/\s/g,''))) throw Error('Swedbank CSV row '+(index+2)+' has an invalid amount.');
    const party = get('saņēmējs/maksātājs');
    const memo = get('informācija saņēmējam');
    const code = get('maksājuma veids');
    const kind = /\bstarp saviem kontiem\b|\bbetween my own accounts\b/i.test(memo) ? 'transfer'
      : direction==='K' && /(?:pirkuma|kartes maksājuma) atmaksa|\b(?:card|purchase) refund\b/i.test(memo) ? 'refund' : '';
    const data = bankRow(get('datums'), (direction==='D'?'-':'')+amount, get('valūta'),
      [...new Set([party,memo].filter(Boolean))].join(' · '), get('klienta konts'),
      get('arhīva kods') || get('references numurs') || get('refernces numurs'), kind,
      get('saņēmēja/maksātāja konts')||get('saņēmēja/maksātāja iban')||get('darījuma partnera konts'),party);
    if (!data.Account) throw Error('Swedbank CSV row '+(index+2)+' has no account identifier.');
    const key = data.Account+'|'+data.Currency;
    const total = totals.get(key)??{debit:'0',credit:'0'};
    totals.set(key,total);
    if (type==='20') {
      const field = direction==='D'?'debit':'credit';
      total[field] = D(total[field]).plus(data.Amount).toFixed();
      transactions.push({line:index+2,data:{...data,Counterparty:party,PaymentType:code,DocumentNumber:get('dokumenta numurs')}});
    } else if (type==='82') {
      turnover.push({key,amount:data.Amount,direction});
    } else {
      const position = type==='10'?'opening':'closing';
      total[position] = data.Amount;
      bankBalances.push({account:data.Account,currency:data.Currency,date:data.Date,amount:data.Amount,position});
    }
  }
  const warnings:string[] = [];
  if (ignored.size) warnings.push('Skipped unsupported Swedbank record types: '+[...ignored].join(', ')+'.');
  if (turnover.some(row=>!D(totals.get(row.key)?.[row.direction==='D'?'debit':'credit']??0).equals(row.amount)) ||
      [...totals.values()].some(total=>total.opening!==undefined&&total.closing!==undefined&&!D(total.opening).plus(total.debit).plus(total.credit).equals(total.closing))) {
    warnings.push('Swedbank statement totals do not reconcile. Check the original file before relying on its balance.');
  }
  return {transactions,bankBalances,warnings};
}
