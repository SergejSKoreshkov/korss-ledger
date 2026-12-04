import {sha256} from '@noble/hashes/sha256';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils';
import { parse } from 'csv-parse/sync';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import {marketCsv} from './market-import';
import {bankCsv, bankIdentityFields, bankXml, swedbankCsv, xmlObject, xmlList, xmlText} from './bank-import';
import {ledgerWalletCsv} from './ledger-wallet';
import {holdingsCsv} from './holdings-import';
import type { Format, ParsedFile, Row, SourceRow } from './types';
export const hash = (value: string | Uint8Array) => bytesToHex(sha256(typeof value === 'string' ? utf8ToBytes(value) : value));
export function parseStatement(filename: string, bytes: Uint8Array, scope = 'main'): ParsedFile {
 if (bytes.length > 15 * 1024 * 1024) throw new Error('Maximum upload size is 15 MB. Split larger exports by year.');
 if (/\.(png|jpe?g)$/i.test(filename)) {
  const valid = bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((value, index) => bytes[index] === value) || (bytes[0]===255 && bytes[1]===216);
  if (!valid) throw new Error('Invalid image.');
  return {format:'evidence-image', rows:[], summary:{purpose:'Supporting screenshot. No amounts extracted automatically.'}, warnings:[]};
 }
 const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '');
 if (text.trimStart().startsWith('<')) return parseXml(text, scope);
 const delimiter = text.split(/\r?\n/, 1)[0].includes(';') ? ';' : ',';
 const csv: string[][] = parse(text, {delimiter, bom: true, skip_empty_lines: true, relax_column_count: true});
 if (!csv.length) throw new Error('Empty CSV.');
 const wallet = ledgerWalletCsv(csv, scope, hash);
 if (wallet) return wallet;
 const holdings = holdingsCsv(csv);
 if (holdings) return statementRows(holdings,'holdings-snapshot',scope);
 let format: Format;
 if (csv[0][0] === 'Income from Sells') format = 'revolut-pnl';
 else if (csv[0].includes('Ticker') && csv[0].includes('FX Rate')) format = 'revolut-account';
 else if (csv[0].includes('Timestamp (UTC)') && csv[0].includes('Transaction Kind')) {
  if (/^card_/i.test(filename)) format = 'cdc-card';
  else if (/^cash_/i.test(filename)) format = 'cdc-cash';
  else if (/^crypto_/i.test(filename)) format = 'cdc-crypto';
  else throw new Error('Keep the original Crypto.com filename prefix: crypto_, cash_, or card_. Their headers are identical.');
 } else {
  const prices = marketCsv(csv,filename);
  if(prices)return statementRows(prices,'market-prices',scope);
  const swedbank = swedbankCsv(csv);
  if (swedbank) {
   const parsed = statementRows(swedbank.transactions.map(item=>item.data),'bank-swedbank',scope);
   parsed.rows.forEach((row,index)=>row.line=swedbank.transactions[index].line);
   return {...parsed,warnings:swedbank.warnings,summary:{...parsed.summary,bankBalances:swedbank.bankBalances}};
  }
  const bank = bankCsv(csv);
  if (bank) return statementRows(bank,'bank-csv',scope);
  throw Error('Unsupported CSV headers. Use a provider export or bank CSV with Date, Description, Amount and Currency.');
 }
 const rows: SourceRow[] = []; let header = csv[0]; let section=''; const occurrences = new Map<string, number>();
 for (let i=1;i<csv.length;i++) {
  const values=csv[i];
  if (format==='revolut-pnl') {
   if (values[0]==='Other income & fees') {section='income';continue;}
   if (values[0]==='Date acquired' || values[0]==='Date') {header=values;continue;}
  }
  if (values.length!==header.length) throw new Error(`CSV row ${i+1} has ${values.length} fields; expected ${header.length}.`);
  const data: Row = Object.fromEntries(header.map((h,j)=>[h,values[j].trim()]));
  if (format==='revolut-pnl') data._section=section || 'sales';
  const signature=JSON.stringify(Object.entries(data).sort(([a],[b])=>a.localeCompare(b)));
  const occurrence=(occurrences.get(signature)||0)+1;occurrences.set(signature,occurrence);
  rows.push({fingerprint:hash(`${scope}|${format}|${signature}|${occurrence}`),format,scope,line:i+1,data});
 }
 const dates=rows.map(r=>r.data['Timestamp (UTC)']||r.data.Date||r.data['Date sold']).filter(Boolean).sort();
 return {format,rows,summary:{rows:rows.length,from:dates[0]||null,to:dates.at(-1)||null},warnings:[]};
}
function statementRows(data: Row[], format: Format, scope: string): ParsedFile {
 const seen = new Map<string, number>();
 const rows = data.map((item, index) => {
  const content = JSON.stringify(format.startsWith('bank-')?Object.fromEntries(bankIdentityFields(item)):item);
  const occurrence = (seen.get(content) ?? 0) + 1;
  seen.set(content, occurrence);
  return {fingerprint: hash([scope,format,content,occurrence].join('|')), format, scope, line: index + (['bank-csv','market-prices','holdings-snapshot'].includes(format)?2:1), data: item};
 });
 const dates = rows.map(row=>row.data.Date).sort();
 return {format, rows, summary:{rows:rows.length,from:dates[0]??null,to:dates.at(-1)??null}, warnings:[]};
}
function parseXml(text: string, scope: string): ParsedFile {
 if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('XML document types and entity declarations are not supported.');
 if (XMLValidator.validate(text)!==true) throw new Error('Malformed XML.');
 const xml=new XMLParser({ignoreAttributes:false,parseTagValue:false,processEntities:false,removeNSPrefix:true}).parse(text);
 const bank = bankXml(xmlObject(xml.Document ?? xml));
 if (bank) return statementRows(bank,'bank-camt',scope);
 const register = xml.BankAccounts ?? xml.Document?.BankAccounts;
 if(register) {
  const accountList = xmlObject(xmlObject(register).AccountRecordResponseListStructure).AccountRecord;
  const accounts = xmlList(accountList).map(value=>{
   const row = xmlObject(value), institution = xmlObject(row.Institution);
   return {institution:xmlText(institution.Name), account:xmlText(row.AccountNumber), opened:xmlText(row.AccountOpenDate), type:xmlText(row.AccountType)};
  }).filter(account=>account.account);
  return {format:'eds-accounts',rows:[],summary:{accounts},warnings:[]};
 }
 const declaration=xml.DeclarationFile?.Declaration || xml;
 const key=Object.keys(declaration).find(k=>/^DokIINGD/.test(k));
 if(!key) throw new Error('Supported EDS XML: annual income declarations and bank-account register exports.');
 const body=declaration[key];const d2=body.PielikumsD2?.R || [];const d1p=body.PielikumsD1p?.R || [];
 return {format:'eds-annual',rows:[],summary:{year:body.TaksGads,documentId:body.Id,foreignIncomeRows:Array.isArray(d2)?d2:[d2],capitalIncomeRows:Array.isArray(d1p)?d1p:[d1p]},warnings:['Declaration evidence only. Existing EDS assessments are not trade records or account-registration proof.']};
}
