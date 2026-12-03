import {sha256} from '@noble/hashes/sha256';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils';
import { parse } from 'csv-parse/sync';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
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
 if (text.trimStart().startsWith('<')) return parseXml(text);
 const csv: string[][] = parse(text, { bom: true, skip_empty_lines: true, relax_column_count: true });
 if (!csv.length) throw new Error('Empty CSV.');
 let format: Format;
 if (csv[0][0] === 'Income from Sells') format = 'revolut-pnl';
 else if (csv[0].includes('Ticker') && csv[0].includes('FX Rate')) format = 'revolut-account';
 else if (csv[0].includes('Timestamp (UTC)') && csv[0].includes('Transaction Kind')) {
  if (/^card_/i.test(filename)) format = 'cdc-card';
  else if (/^cash_/i.test(filename)) format = 'cdc-cash';
  else if (/^crypto_/i.test(filename)) format = 'cdc-crypto';
  else throw new Error('Keep the original Crypto.com filename prefix: crypto_, cash_, or card_. Their headers are identical.');
 } else throw new Error('Unsupported CSV headers. Use original Revolut brokerage/P&L or Crypto.com exports.');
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
function parseXml(text: string): ParsedFile {
 if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('XML document types and entity declarations are not supported.');
 if (XMLValidator.validate(text)!==true) throw new Error('Malformed XML.');
 const xml=new XMLParser({ignoreAttributes:false,parseTagValue:false,processEntities:false}).parse(text);
 if(xml.BankAccounts) {
  const records=xml.BankAccounts.AccountRecordResponseListStructure?.AccountRecord || [];
  const list=Array.isArray(records)?records:[records];
  const accounts=list.map((r:Record<string,unknown>)=>({institution:(r.Institution as Record<string,string>)?.Name, account:r.AccountNumber, opened:r.AccountOpenDate, type:r.AccountType}));
  return {format:'eds-accounts',rows:[],summary:{accounts},warnings:['Account-register entries alone do not prove registered investment-account tax status.']};
 }
 const declaration=xml.DeclarationFile?.Declaration || xml;
 const key=Object.keys(declaration).find(k=>/^DokIINGD/.test(k));
 if(!key) throw new Error('Supported EDS XML: annual income declarations and bank-account register exports.');
 const body=declaration[key];const d2=body.PielikumsD2?.R || [];const d1p=body.PielikumsD1p?.R || [];
 return {format:'eds-annual',rows:[],summary:{year:body.TaksGads,documentId:body.Id,foreignIncomeRows:Array.isArray(d2)?d2:[d2],capitalIncomeRows:Array.isArray(d1p)?d1p:[d1p]},warnings:['Declaration evidence only. Existing EDS assessments are not trade records or account-registration proof.']};
}
