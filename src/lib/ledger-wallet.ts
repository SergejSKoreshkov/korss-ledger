import {D, dateText, isFiat, numberText} from './money';
import type {Event, ParsedFile, Row, SourceRow} from './types';

const required = ['Operation Date', 'Status', 'Currency Ticker', 'Operation Type', 'Operation Amount', 'Operation Fees', 'Operation Hash', 'Account Name'];
const staking = new Set(['STAKE', 'UNSTAKE', 'DELEGATE', 'UNDELEGATE', 'WITHDRAW_UNBONDED', 'REDELEGATE']);

export function ledgerWalletCsv(csv: string[][], scope: string, hash: (input: string) => string): ParsedFile | null {
 const header = csv[0].map(value=>value.trim());
 if (!required.every(field=>header.includes(field))) return null;
 const format = 'ledger-wallet';
 const rows: SourceRow[] = [];
 const warnings = new Set<string>();
 let excluded = 0;
 for (let index=1; index<csv.length; index++) {
  const values = csv[index];
  if (values.every(value=>!value.trim())) continue;
  const line = index+1;
  if (values.length!==header.length) throw Error(`Ledger Wallet CSV row ${line} has an unexpected number of fields.`);
  const entry: Row = Object.fromEntries(header.map((label,i)=>[label,values[i].trim()]));
  if (entry.Status.toLowerCase()!=='confirmed') { excluded++; continue; }
  const ticker = entry['Currency Ticker'].toUpperCase();
  const operation = entry['Operation Type'].toUpperCase();
  const transaction = entry['Operation Hash'];
  const wallet = entry['Account xpub'] || entry['Account Name'];
  if (!/^[A-Z0-9._-]{1,30}$/.test(ticker) || isFiat(ticker) || !operation || !transaction || !wallet || !entry['Operation Amount'] || !entry['Operation Date']) {
   throw Error(`Ledger Wallet CSV row ${line} is missing operation details or has an invalid ticker.`);
  }
  const date = dateText(entry['Operation Date']);
  const amount = D(numberText(entry['Operation Amount'])).abs().toFixed();
  const fee = D(numberText(entry['Operation Fees'])).abs().toFixed();
  const currency = (entry['Countervalue Ticker'] ?? '').toUpperCase();
  const value = entry['Countervalue at Operation Date'] ? D(numberText(entry['Countervalue at Operation Date'])).abs().toFixed() : '';
  const data = {Date:date, Ticker:ticker, Operation:operation, Amount:amount, Fee:fee, Currency:currency, Countervalue:value, Transaction:transaction};
  // Keep the account key and export-time market value out of previews and duplicate detection.
  const fingerprint = hash(JSON.stringify([scope,format,hash(wallet),transaction,ticker,operation,amount]));
  rows.push({fingerprint,format,scope,line,data});
  if (!['IN','OUT','REWARD','FEES','FEE'].includes(operation) && !staking.has(operation)) warnings.add(`Unrecognized Ledger Wallet operation: ${operation}. Review before using it as a balance movement.`);
 }
 if (excluded) warnings.add(`${excluded} unconfirmed Ledger Wallet operations skipped.`);
 const dates = rows.map(row=>row.data.Date).sort();
 return {format,rows,summary:{rows:rows.length,from:dates[0]??null,to:dates.at(-1)??null},warnings:[...warnings]};
}

export function ledgerWalletEvent(row: SourceRow): Event {
 const {Date:date,Ticker:ticker,Operation:operation,Amount:amount,Fee:fee,Currency:currency,Countervalue:value} = row.data;
 const symbol = ticker==='GRAM' ? 'TON' : ticker;
 const asset = 'crypto:'+symbol;
 const e: Event = {
  id:row.fingerprint, account:row.scope+':ledger-wallet', date, kind:'OTHER', description:'Ledger Wallet · '+operation,
  symbol, assetClass:'crypto', quantity:amount, currency:currency||'EUR', gross:value||'0', fee:'0',
  valueEur:currency==='EUR'&&value ? value : null, legs:[], sourceIds:[row.fingerprint], warnings:[], rawKind:'ledger-wallet:'+operation
 };
 if (operation==='IN'||operation==='REWARD') {
  e.kind=operation==='IN'?'TRANSFER_IN':'REWARD';
  e.legs=[{asset,quantity:amount}];
 } else if (operation==='OUT') {
  e.kind='TRANSFER_OUT';
  // Ledger Wallet exports the total wallet debit for outgoing operations.
  e.legs=[{asset,quantity:D(amount).neg().toFixed()}];
  e.warnings.push('Confirm whether this wallet withdrawal was a transfer or a disposal.');
 } else if (staking.has(operation)||operation==='FEE'||operation==='FEES') {
  const debit = staking.has(operation) ? fee : D(amount).gt(0) ? amount : fee;
  e.kind=D(debit).gt(0)?'FEE':'INTERNAL';
  e.quantity=debit;
  if (!D(debit).eq(amount)) {
   e.gross='0';
   e.valueEur=null;
  }
  if (D(debit).gt(0)) e.legs=[{asset,quantity:D(debit).neg().toFixed()}];
 } else {
  e.warnings.push('Review the effect of this Ledger Wallet operation on holdings.');
 }
 if (['IN','OUT','REWARD'].includes(operation)&&isFiat(currency)&&D(value).gt(0)&&D(amount).gt(0)) {
  e.statementValuation={at:date,currency,price:D(value).div(amount).toFixed()};
 }
 return e;
}
