import {parse} from 'csv-parse/sync';
import {read,utils} from 'xlsx';
import {z} from 'zod';
import {D} from './money';
import {revolutPersonalFields} from './bank-import';

export const statementInput=z.enum(['csv','xls','xlsx','json']);
const target=z.enum(['bank-csv','bank-swedbank','bank-revolut','ledger-wallet','cdc-crypto','cdc-cash','cdc-card']);
const delimiter=z.enum([',',';','\t','|']);
export const bankFields=['Date','Description','Amount','Debit','Credit','Direction','Currency','Account','Reference','Kind','Merchant','Counterparty Account'];
const swedbankFields=['Klienta konts','Ieraksta tips','Datums','Saņēmējs/Maksātājs','Informācija saņēmējam','Summa','Valūta','Debets/Kredīts','Arhīva kods','Maksājuma veids','References numurs','Refernces numurs','Dokumenta numurs','Saņēmēja/Maksātāja konts'];

const walletFields=['Operation Date','Status','Currency Ticker','Operation Type','Operation Amount','Operation Fees','Operation Hash','Account Name','Account xpub','Countervalue Ticker','Countervalue at Operation Date','Countervalue at CSV Export'];
const cryptoFields=['Timestamp (UTC)','Transaction Description','Currency','Amount','To Currency','To Amount','Native Currency','Native Amount','Native Amount (in USD)','Transaction Kind','Transaction Hash'];
export const fieldsFor=(format:z.infer<typeof target>)=>format==='bank-csv'?bankFields:format==='bank-swedbank'?swedbankFields:format==='bank-revolut'?revolutPersonalFields:format==='ledger-wallet'?walletFields:cryptoFields;
export const dateStyle=z.enum(['iso','dmy','mdy']);
export const amountStyle=z.enum(['signed','direction','split']);
export const importMapping=z.strictObject({
 fields:z.array(z.strictObject({field:z.string().min(1).max(100),column:z.string().min(1).max(200)})).max(30),
 dateStyle,amountStyle,decimal:z.enum(['.',',']),currency:z.string().regex(/^[A-Z]{3}$/).nullable(),
 debitCodes:z.array(z.string().trim().min(1).max(40)).max(12).optional(),
 creditCodes:z.array(z.string().trim().min(1).max(40)).max(12).optional(),
 kinds:z.array(z.strictObject({value:z.string().trim().min(1).max(80),kind:z.enum(['expense','income','transfer','refund'])})).max(20).optional()
});
export const profileSchema=z.strictObject({
 name:z.string().trim().min(1).max(80),target,input:statementInput,
 delimiter:delimiter.nullable(),headerRow:z.number().int().min(0).max(50),sheet:z.number().int().min(0).max(31),
 recordPath:z.array(z.string().regex(/^(?!__proto__$|constructor$|prototype$)[\p{L}\p{N}_ -]{1,60}$/u)).max(6),
 filenamePrefix:z.string().trim().max(48).regex(/^[\p{L}\p{N}_. -]*$/u),
 headers:z.array(z.string().max(200)).max(120),mapping:importMapping
});
export type ProfileConfig=z.infer<typeof profileSchema>;
export type StatementProfile=ProfileConfig&{id:string;version:number};
export type StatementTable={headers:string[];rows:string[][];input:ProfileConfig['input'];delimiter:ProfileConfig['delimiter'];headerRow:number;sheet:number;recordPath:string[];lines:number[]};
const defaults={fields:[],dateStyle:'iso',amountStyle:'signed',decimal:'.',currency:null} satisfies ProfileConfig['mapping'];
export const baseProfile={name:'',target:'bank-csv',input:'csv',delimiter:null,headerRow:0,sheet:0,recordPath:[],filenamePrefix:'',headers:[],mapping:defaults} satisfies ProfileConfig;
const builtin=(id:string,name:string,target:ProfileConfig['target'],headers:string[],filenamePrefix=''):StatementProfile=>
 ({...baseProfile,id,version:1,name,target,headers,filenamePrefix,mapping:{...defaults,fields:fieldsFor(target).map(field=>({field,column:field}))}});
export const builtinStatementProfiles=[
 builtin('revolut-personal','Revolut Personal','bank-revolut',revolutPersonalFields),
 builtin('swedbank','Swedbank','bank-swedbank',swedbankFields.slice(0,10)),
 builtin('ledger-wallet','Ledger Wallet','ledger-wallet',walletFields.slice(0,8)),
 builtin('crypto-wallet','Crypto.com Wallet','cdc-crypto',['Timestamp (UTC)','Transaction Kind'],'crypto_'),
 builtin('crypto-cash','Crypto.com Cash','cdc-cash',['Timestamp (UTC)','Transaction Kind'],'cash_'),
 builtin('crypto-card','Crypto.com Card','cdc-card',['Timestamp (UTC)','Transaction Kind'],'card_')
];
const normalized=(value:string)=>value.normalize('NFKC').trim().toLowerCase();
const signature=(headers:string[])=>JSON.stringify(headers.map(normalized).sort());
export const detectsBuiltin=(filename:string,headers:string[])=>builtinStatementProfiles.find(profile=>
 filename.toLowerCase().startsWith(profile.filenamePrefix)&&profile.headers.every(header=>headers.some(value=>normalized(value)===normalized(header))));
export class StatementMappingRequired extends Error {}

const MAX_ROWS=25000,MAX_COLS=120,MAX_CELLS=750000;
function textCell(value:unknown){
 if(value instanceof Date&&Number.isFinite(value.getTime()))return value.toISOString().slice(0,10);
 return typeof value==='string'||typeof value==='number'||typeof value==='boolean'?String(value).trim():'';
}
function limitTable(rows:string[][]){
 if(rows.length>MAX_ROWS||rows.some(row=>row.length>MAX_COLS)||rows.reduce((sum,row)=>sum+row.length,0)>MAX_CELLS)throw Error('Statement has too many rows or columns. Split the export and try again.');
}
function csvTable(text:string,choice:ProfileConfig['delimiter']){
 if(choice)return {delimiter:choice,rows:parse(text,{delimiter:choice,bom:true,skip_empty_lines:false,relax_column_count:true,max_record_size:200000}) as string[][]};
 const counts=[',',';','\t','|'] as const;
 const samples=text.split(/\r?\n/,65).filter(line=>line.trim());
 const candidate=counts.map(value=>{
  const histogram=new Map<number,number>();
  for(const sample of samples){
   const outside=sample.replace(/"(?:[^"]|"")*"/g,'');
   const count=outside.split(value).length-1;
   if(count)histogram.set(count,(histogram.get(count)??0)+1);
  }
  return {value,score:Math.max(0,...histogram.values())};
 }).sort((a,b)=>b.score-a.score)[0];
 return csvTable(text,candidate.value);
}

// Check the central directory before handing a compressed workbook to the reader.
function limitWorkbook(bytes:Uint8Array){
 const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 let footer=bytes.length-22;
 for(;footer>=Math.max(0,bytes.length-65557);footer--){
  if(data.getUint32(footer,true)===0x06054b50&&footer+22+data.getUint16(footer+20,true)===bytes.length)break;
 }
 if(footer<Math.max(0,bytes.length-65557))throw Error('Invalid XLSX workbook.');
 const files=data.getUint16(footer+10,true);let offset=data.getUint32(footer+16,true),size=0;
 if(files>600||data.getUint16(footer+4,true)!==0||data.getUint16(footer+6,true)!==0)throw Error('Workbook contains too many entries or spans multiple files.');
 for(let i=0;i<files;i++){
  if(offset+46>footer||data.getUint32(offset,true)!==0x02014b50)throw Error('Invalid workbook directory.');
  size+=data.getUint32(offset+24,true);
  if(size>45*1024*1024)throw Error('Workbook expands beyond the import limit.');
  offset+=46+data.getUint16(offset+28,true)+data.getUint16(offset+30,true)+data.getUint16(offset+32,true);
 }
 if(offset>footer)throw Error('Invalid workbook directory.');
}

export function statementInputFor(filename:string,bytes:Uint8Array):ProfileConfig['input']|null {
 if(bytes[0]===0x50&&bytes[1]===0x4b)return /\.xlsx$/i.test(filename)?'xlsx':null;
 if(bytes[0]===0xd0&&bytes[1]===0xcf&&bytes[2]===0x11&&bytes[3]===0xe0)return /\.xls$/i.test(filename)?'xls':null;
 if(/\.json$/i.test(filename))return 'json';
 if(/\.csv$/i.test(filename))return 'csv';
 return null;
}

export function readStatementTable(filename:string,bytes:Uint8Array,options:Pick<ProfileConfig,'delimiter'|'headerRow'|'sheet'|'recordPath'>=baseProfile):StatementTable {
 if(bytes.length>15*1024*1024)throw Error('Maximum upload size is 15 MB.');
 const input=statementInputFor(filename,bytes);
 if(!input)throw Error('Choose a CSV, XLS, XLSX or JSON statement.');
 let rows:string[][];
 let separator:ProfileConfig['delimiter']=null;
 let path=options.recordPath;
 let headerRow=options.headerRow;
 if(input==='xls'||input==='xlsx'){
  if(input==='xlsx')limitWorkbook(bytes);
  const workbook=read(bytes,{type:'array',sheets:options.sheet,sheetRows:MAX_ROWS+1,cellFormula:false,cellHTML:false,cellDates:true});
  const sheet=workbook.Sheets[workbook.SheetNames[options.sheet]];
  if(!sheet)throw Error('Choose a worksheet that exists.');
  const range=sheet['!fullref']??sheet['!ref'];
  if(range){
   const {s,e}=utils.decode_range(range);
   if(e.r-s.r+1>MAX_ROWS||e.c-s.c+1>MAX_COLS||(e.r-s.r+1)*(e.c-s.c+1)>MAX_CELLS)throw Error('Worksheet has too many rows or columns.');
  }
  rows=utils.sheet_to_json<unknown[]>(sheet,{header:1,defval:'',blankrows:true}).map(row=>row.map(textCell));
 }else{
  const encoding=bytes[0]===255&&bytes[1]===254?'utf-16le':bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8';
  const text=new TextDecoder(encoding,{fatal:true}).decode(bytes);
  if(input==='csv'){
   const csv=csvTable(text,options.delimiter);
   separator=csv.delimiter;rows=csv.rows;
  }else{
   const root:unknown=JSON.parse(text);
   if(!path.length&&root&&typeof root==='object'&&!Array.isArray(root)){
    const arrays=Object.entries(root).filter(([name,value])=>Array.isArray(value)&&profileSchema.shape.recordPath.safeParse([name]).success);
    if(arrays.length===1)path=[arrays[0][0]];
   }
   const objects=path.reduce<unknown>((value,key)=>value&&typeof value==='object'&&Object.hasOwn(value,key)?(value as Record<string,unknown>)[key]:null,root);
   if(!Array.isArray(objects)||!objects.length||objects.length>=MAX_ROWS||objects.some(row=>!row||typeof row!=='object'||Array.isArray(row)))throw Error('Select a JSON array containing transaction objects.');
   const keys=new Set<string>();
   for(const row of objects)for(const key of Object.keys(row)){
    keys.add(key);
    if(keys.size>MAX_COLS||keys.size*objects.length>MAX_CELLS)throw Error('JSON statement has too many fields.');
   }
   const headers=[...keys];
   rows=[headers,...objects.map(row=>headers.map(key=>Object.hasOwn(row,key)?textCell(row[key]):''))];
   headerRow=0;
  }
 }
 limitTable(rows);
 const headers=rows[headerRow]?.map(value=>value.trim());
 if(!headers?.some(Boolean))throw Error('Choose the row that contains column names.');
 const items=rows.slice(headerRow+1).flatMap((cells,i)=>cells.some(value=>value.trim())?[{cells,line:headerRow+i+2}]:[]);
 return {headers,rows:items.map(item=>item.cells),input,delimiter:separator,headerRow,sheet:options.sheet,recordPath:path,lines:items.map(item=>item.line)};
}

export function matchingProfiles(profiles:StatementProfile[],filename:string,bytes:Uint8Array){
 const input=statementInputFor(filename,bytes);
 const layouts=new Map<string,StatementTable|null>();
 const matches:StatementProfile[]=[];
 for(const profile of profiles){
  if(profile.input!==input||!filename.toLowerCase().startsWith(profile.filenamePrefix.toLowerCase()))continue;
  const key=JSON.stringify([profile.delimiter,profile.headerRow,profile.sheet,profile.recordPath]);
  if(!layouts.has(key)){
   try{layouts.set(key,readStatementTable(filename,bytes,profile));}catch{layouts.set(key,null);}
  }
  const table=layouts.get(key);
  if(table&&signature(table.headers)===signature(profile.headers))matches.push(profile);
 }
 return matches;
}

function bankAmount(value:string,decimal:'.'|','){
 const clean=value.replace(/[\s\u00a0\u202f]/g,'');
 if(!clean)return '';
 const grouped=decimal===','?/^[+-]?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/:/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
 const ungrouped=decimal===','?/^[+-]?\d+(?:,\d+)?$/:/^[+-]?\d+(?:\.\d+)?$/;
 if(!grouped.test(clean)&&!ungrouped.test(clean))throw Error('Amount uses a different number format.');
 return D(decimal===','?clean.replace(/\./g,'').replace(',','.'):clean.replace(/,/g,'')).toFixed();
}
function bankDate(value:string,style:ProfileConfig['mapping']['dateStyle']){
 if(/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value))return value.slice(0,10);
 const parts=/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(value);
 if(style==='iso'||!parts)throw Error('Date uses a different format.');
 const [,first,second,year]=parts;
 return year+'-'+(style==='dmy'?second:first).padStart(2,'0')+'-'+(style==='dmy'?first:second).padStart(2,'0');
}

export function mapStatementTable(table:StatementTable,profile:ProfileConfig){
 const columns=new Map<string,number>();
 for(const [index,name] of table.headers.entries()){
  const key=normalized(name);
  if(key&&columns.has(key))throw Error('Column names must be unique.');
  if(key)columns.set(key,index);
 }
 const used=new Map<string,number>();
 for(const {field,column} of profile.mapping.fields){
  if(!fieldsFor(profile.target).includes(field)||used.has(field))throw Error('Mapping contains an unsupported or repeated field.');
  const index=columns.get(normalized(column));
  if(index===undefined)throw Error('Missing mapped column: '+column);
  used.set(field,index);
 }
 if(new Set(used.values()).size!==used.size)throw Error('Map each source column to only one field.');
 if(profile.target!=='bank-csv'){
  const targets=new Set([...used.keys()].map(normalized));
  const columns=table.headers.map((value,i)=>({name:[...used].find(([,index])=>index===i)?.[0],original:value,index:i}))
   .filter(column=>column.name||!targets.has(normalized(column.original)));
  if(columns.length===table.headers.length)return [columns.map(column=>column.name??column.original),...table.rows];
  return [columns.map(column=>column.name??column.original),...table.rows.map(row=>columns.map(column=>row[column.index]??''))];
 }
 const {amountStyle,decimal,dateStyle,currency}=profile.mapping;
 if(!used.has('Date')||!used.has('Description')||!currency&&!used.has('Currency')||
  amountStyle==='split'&&(!used.has('Debit')||!used.has('Credit'))||amountStyle!=='split'&&!used.has('Amount')||amountStyle==='direction'&&!used.has('Direction'))throw Error('Map the date, description, amount and currency before previewing.');
 const header=['Date','Description','Amount','Currency',...bankFields.slice(7)];
 const debitCodes=(profile.mapping.debitCodes??['d','debit','dbit','out']).map(normalized);
 const creditCodes=(profile.mapping.creditCodes??['c','k','credit','crdt','in']).map(normalized);
 if(debitCodes.some(code=>creditCodes.includes(code)))throw Error('Debit and credit codes must differ.');
 const kinds=new Map((profile.mapping.kinds??[]).map(item=>[normalized(item.value),item.kind]));
 const rows=table.rows.map((row,index)=>{
  try{
   const value=(field:string)=>row[used.get(field)??-1]?.trim()??'';
   const date=bankDate(value('Date'),dateStyle);
   if(!value('Description'))throw Error('Description is blank.');
   let amount=bankAmount(value('Amount'),decimal);
   if(amountStyle==='split'){
    const debit=bankAmount(value('Debit'),decimal),credit=bankAmount(value('Credit'),decimal);
    if((!debit&&!credit)||D(debit).lt(0)||D(credit).lt(0)||D(debit).gt(0)&&D(credit).gt(0))throw Error('Choose one debit or credit amount per row.');
    amount=D(credit).minus(debit||0).toFixed();
   }else if(amountStyle==='direction'){
    const direction=normalized(value('Direction'));
    if(!debitCodes.includes(direction)&&!creditCodes.includes(direction))throw Error('Direction is unknown.');
    if(amount)amount=D(amount).abs().mul(debitCodes.includes(direction)?-1:1).toFixed();
   }
   if(!amount)throw Error('Amount is blank.');
   const rawKind=normalized(value('Kind'));
   const kind=kinds.get(rawKind)??(['expense','income','transfer','refund'].includes(rawKind)?rawKind:'');
   if(rawKind&&!kind)throw Error('Map the unrecognized transaction type before importing.');
   return [date,value('Description'),amount,currency??value('Currency'),...header.slice(4).map(field=>field==='Kind'?kind:value(field))];
  }catch(error){throw Error('Row '+table.lines[index]+': '+(error as Error).message);}
 });
 if(!rows.length)throw Error('The statement contains no transactions.');
 return [header,...rows];
}
