import {z} from 'zod';
import {D, dateText} from './money';
import type {AssetClass, Event, Row, SourceRow} from './types';

const fields=['Snapshot Date','Account','Asset Class','Instrument','Name','Quantity','Unit Price','Currency'];
const entry=z.object({
  'Snapshot Date':z.iso.date(), Account:z.string().min(1).max(80),
  'Asset Class':z.enum(['stock','fund','bond','metal','crypto']),
  Instrument:z.string().regex(/^[A-Z0-9][A-Z0-9._=-]{0,29}$/), Name:z.string().min(1).max(120),
  Quantity:z.string().regex(/^\d{1,15}(?:\.\d{1,30})?$/),
  'Unit Price':z.string().regex(/^\d{1,15}(?:\.\d{1,30})?$/), Currency:z.string().regex(/^[A-Z]{3}$/)
});

export function holdingsCsv(csv:string[][]):Row[]|null {
  const header=csv[0].map(value=>value.trim());
  if(!fields.every(field=>header.includes(field)))return null;
  const seen=new Set<string>();
  return csv.slice(1).map((cells,index)=>{
    const data=entry.safeParse(Object.fromEntries(header.map((label,i)=>[label,cells[i]?.trim()])));
    if(cells.length!==header.length||!data.success||D(data.data['Unit Price']).lte(0))throw Error(`Invalid holding on CSV line ${index+2}.`);
    const row=data.data;
    const key=JSON.stringify([row['Snapshot Date'],row.Account.toLowerCase(),row['Asset Class'],row.Instrument]);
    if(seen.has(key))throw Error(`Repeated holding on CSV line ${index+2}.`);
    seen.add(key);
    return {...row,Date:row['Snapshot Date'],Quantity:D(row.Quantity).toFixed(),'Unit Price':D(row['Unit Price']).toFixed()};
  });
}

export function holdingsAccount(row:SourceRow,hash:(input:string)=>string) {
  return row.scope+':holdings-'+hash(row.data.Account.toLowerCase()).slice(0,16);
}

export function holdingsEvents(rows:SourceRow[],hash:(input:string)=>string):Event[] {
  const points=new Map<string,SourceRow>();
  for(const row of rows){
    const r=row.data;
    points.set(JSON.stringify([holdingsAccount(row,hash),r['Asset Class'],r.Instrument,r.Date]),row);
  }
  const balances=new Map<string,ReturnType<typeof D>>();
  return [...points.values()].sort((a,b)=>a.data.Date.localeCompare(b.data.Date)).map(row=>{
    const r=row.data, account=holdingsAccount(row,hash), assetClass=r['Asset Class'] as AssetClass;
    const date=dateText(r.Date), asset=assetClass+':'+r.Instrument, key=account+'|'+asset;
    const quantity=D(r.Quantity), delta=quantity.minus(balances.get(key)??0);
    balances.set(key,quantity);
    return {id:row.fingerprint,account,date,kind:'INTERNAL',description:r.Name+' · position snapshot',symbol:r.Instrument,
      assetClass,quantity:delta.abs().toFixed(),currency:r.Currency,gross:'0',fee:'0',valueEur:null,
      snapshotQuantity:quantity.toFixed(),legs:delta.isZero()?[]:[{asset,quantity:delta.toFixed()}],sourceIds:[row.fingerprint],warnings:[],rawKind:'holdings-snapshot',
      statementValuation:{at:date,currency:r.Currency,price:r['Unit Price']}};
  });
}
