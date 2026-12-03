import {D} from './money';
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

function bankRow(date: string, amount: string, currency: string, description: string, account: string, reference: string, kind = ''): Row {
  const value = amount.trim().replace(/\s/g, '').replace(',', '.');
  const code = currency.trim().toUpperCase();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(value) || !/^[A-Z]{3}$/.test(code)) throw Error('Bank entries require a signed amount and a three-letter currency.');
  if (kind && !['expense', 'income', 'transfer', 'refund'].includes(kind)) throw Error('Bank CSV Kind must be expense, income, transfer or refund.');
  if ((kind === 'expense' && D(value).isPositive()) || (['income', 'refund'].includes(kind) && D(value).isNegative())) {
    throw Error('Bank CSV Kind must agree with the amount sign.');
  }
  return {Date: bankDate(date), Amount: D(value).toFixed(), Currency: code, Description: description.trim() || 'Bank entry',
    Account: account.trim().replace(/\s/g, '').toUpperCase(), Reference: reference.trim(), Kind: kind};
}

export function bankCsv(columns: string[][]): Row[] | null {
  const [header, ...entries] = columns;
  const keys = header.map(field => field.trim().toLowerCase());
  if (!['date', 'description', 'amount', 'currency'].every(key => keys.includes(key))) return null;
  if (new Set(keys).size !== keys.length) throw Error('Bank CSV headers must be unique.');
  return entries.map((entry, index) => {
    if (entry.length !== keys.length) throw Error('Bank CSV row ' + (index + 2) + ' does not match the header.');
    const get = (key: string) => entry[keys.indexOf(key)]?.trim() ?? '';
    return bankRow(get('date'), get('amount'), get('currency'), get('description'), get('account'), get('reference'), get('kind').toLowerCase());
  });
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
      const describe = (detail: Record<string,unknown>) => {
        const parties = xmlObject(detail.RltdPties);
        const party = xmlObject(direction === 'DBIT' ? parties.Cdtr : parties.Dbtr);
        const name = xmlText(party.Nm) || xmlText(xmlObject(party.Pty).Nm);
        const notes = xmlList(xmlObject(detail.RmtInf).Ustrd).map(xmlText);
        return [name, ...notes].filter(Boolean).join(' · ');
      };
      const magnitude = (detail: Record<string,unknown>) => {
        const amounts = xmlObject(detail.AmtDtls);
        const matching = [detail.Amt,xmlObject(amounts.TxAmt).Amt,xmlObject(amounts.CntrValAmt).Amt]
          .find(value=>xmlText(xmlObject(value)['@_Ccy'])===currency && /^\d+(?:\.\d+)?$/.test(xmlText(value)));
        return xmlText(matching);
      };
      const reference = xmlText(row.AcctSvcrRef) || xmlText(row.NtryRef);
      const values = details.map(magnitude);
      if (details.length>1 && values.every(Boolean) && values.reduce((sum,value)=>sum.plus(value),D(0)).equals(amount)) {
        return details.map((detail,index)=>{
          const ref = xmlText(xmlObject(detail.Refs).AcctSvcrRef) || (reference?reference+'#'+(index+1):'');
          return bankRow(date,direction==='DBIT'?'-'+values[index]:values[index],currency,describe(detail),number,ref);
        });
      }
      const description = details.length>1 ? 'Combined bank entry' : describe(details[0]??{}) || xmlText(row.AddtlNtryInf);
      return [bankRow(date, direction === 'DBIT' ? '-' + amount : amount, currency, description, number, reference)];
    });
  });
}
