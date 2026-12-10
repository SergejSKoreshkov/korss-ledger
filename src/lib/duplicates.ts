import {hash} from './parser';
import type {SourceRow} from './types';
import {D,dateText} from './money';
import {bankIdentityFields} from './bank-import';

const amounts=new Set(['Amount','To Amount','Native Amount','Quantity','FX Rate','Price per share','Total Amount','Cost basis','Gross proceeds','Gross PnL','Gross amount','Withholding tax','Net Amount']);
const providerFields: Record<string,string[]> = {
 'revolut-account':['Date','Ticker','Type','Quantity','Currency','Total Amount','Price per share'],
 'revolut-pnl':['_section','Symbol','Date acquired','Date sold','Date','Ticker','Type','Quantity','Currency','Cost basis','Gross proceeds','Gross amount','Withholding tax','Net Amount','Currency of Security','Country'],
 'cdc-crypto':['Timestamp (UTC)','Transaction Kind','Currency','Amount','To Currency','To Amount','Transaction Description','Transaction Hash','Transaction'],
 'cdc-cash':['Timestamp (UTC)','Transaction Kind','Currency','Amount','To Currency','To Amount','Transaction Description','Transaction Hash','Transaction'],
 'cdc-card':['Timestamp (UTC)','Transaction Kind','Currency','Amount','To Currency','To Amount','Transaction Description','Transaction Hash','Transaction'],
};

function normalise(name:string,value:string){
 if(amounts.has(name)&&/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value))return D(value).toFixed();
 if(value&&['Date','Timestamp (UTC)'].includes(name)){
  try{return dateText(value);}catch{return value;}
 }
 return value;
}

function signature(row:SourceRow) {
 const data=row.data;
 const reference=data.Reference?.trim();
 if(row.format.startsWith('bank-')&&data.Account&&reference&&
   !/^(?:0+|-|n\/a|none|null|not provided|notprovided|sepa|transfer)$/i.test(reference)){
  return JSON.stringify(['bank',data.Account,data.Date,D(data.Amount).toFixed(),data.Currency,reference]);
 }
 if(providerFields[row.format]){
  const fields=providerFields[row.format].map(name=>[name,normalise(name,data[name]??'')]);
  return JSON.stringify([row.scope,row.format,fields]);
 }
 return legacySignature(row);
}

function legacySignature(row:SourceRow){
 const fields=(row.format.startsWith('bank-')?bankIdentityFields(row.data):Object.entries(row.data))
  .filter(([name])=>!(row.format.startsWith('cdc-')&&name==='Native Amount (in USD)'&&row.data['Native Amount']&&row.data['Native Currency']))
  .sort(([a],[b])=>a<b?-1:a>b?1:0)
  .map(([name,value])=>[name,amounts.has(name)&&/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)?D(value).toFixed():value]);
 return JSON.stringify([row.scope,row.format,fields]);
}

// Occurrences preserve legitimate repeats within a single export while overlapping exports deduplicate.
export function identifyRows(rows:SourceRow[]){
 const seen=new Map<string,number>(), legacy=new Map<string,number>();
 const next=(counts:Map<string,number>,value:string)=>{
  const occurrence=(counts.get(value)??0)+1;
  counts.set(value,occurrence);
  return value+'|'+occurrence;
 };
 return rows.map(row=>{
  if(row.format==='ledger-wallet')return {key:row.fingerprint,legacyKey:row.fingerprint,row};
  const identity=signature(row), previous=legacySignature(row);
  const legacyKey=hash(next(legacy,previous));
  const key=identity===previous?legacyKey:hash('v2|'+next(seen,identity));
  return {key,legacyKey,row};
 });
}
