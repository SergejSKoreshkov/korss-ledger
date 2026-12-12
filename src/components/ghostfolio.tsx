'use client';
import {useState} from 'react';
import {compareGhostfolio} from '@/lib/ghostfolio';

export function GhostfolioComparison({data}:{data:Parameters<typeof compareGhostfolio>[1]}){
 const [report,setReport]=useState<ReturnType<typeof compareGhostfolio>>();
 const [error,setError]=useState('');
 return <details className="panel"><summary>Compare with Ghostfolio</summary>
  <p>Compare BUY and SELL quantities by account name and ticker. Cash, splits, transfers and other activities need separate verification. This local comparison leaves your statements unchanged.</p>
  <label>Ghostfolio export<input type="file" accept=".json" onChange={async event=>{
    const file=event.target.files?.[0];event.target.value='';
    setReport(undefined);setError('');
    if(!file)return;
    try{
      if(file.size>15*1024*1024)throw Error('Choose a JSON file smaller than 15 MB.');
      setReport(compareGhostfolio(JSON.parse(await file.text()),data));
    }catch(e){setError(e instanceof SyntaxError?'Invalid JSON file.':(e as Error).message);}
  }}/></label>
  {error&&<p role="alert">{error}</p>}
  {report?.map((row,index)=><details key={index}><summary>{row.name} · {row.ambiguous?'Multiple possible accounts':!row.account?'No matching account':row.differences.length+' quantity differences'} · {row.skipped} excluded activities</summary>
    {row.differences.map(item=><p key={item.symbol}>{item.symbol} · Ghostfolio {item.expected??'—'} · Ledger {item.actual??'—'}</p>)}
  </details>)}
 </details>;
}
