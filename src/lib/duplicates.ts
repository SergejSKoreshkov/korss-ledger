import {hash} from './parser';
import type {SourceRow} from './types';
import {D} from './money';
import {bankIdentityFields} from './bank-import';

const amounts=new Set(['Amount','To Amount','Native Amount','Quantity','FX Rate','Price per share','Total Amount','Cost basis','Gross proceeds','Gross PnL','Gross amount','Withholding tax','Net Amount']);
// An occurrence number preserves repeated identical operations within a single original report.
export function identifyRows(rows:SourceRow[]){
  const seen=new Map<string,number>();
  return rows.map(row=>{
    if(row.format==='ledger-wallet') return {key:row.fingerprint,row};
    const fields=(row.format.startsWith('bank-')?bankIdentityFields(row.data):Object.entries(row.data))
      .filter(([name])=>!(row.format.startsWith('cdc-')&&name==='Native Amount (in USD)'&&row.data['Native Amount']&&row.data['Native Currency']))
      .sort(([a],[b])=>a<b?-1:a>b?1:0)
      .map(([name,value])=>[name,amounts.has(name)&&/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)?D(value).toFixed():value]);
    const signature=JSON.stringify([row.scope,row.format,fields]);
    const occurrence=(seen.get(signature)||0)+1;seen.set(signature,occurrence);
    const key=hash(signature+'|'+occurrence);
    return {key,row};
  });
}
