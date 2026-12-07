'use client';
import {useEffect,useId,useRef,useState} from 'react';
import {ChevronDown,CheckCircle2} from 'lucide-react';
import type {state} from '@/lib/vault-workspace';

type Data=ReturnType<typeof state>;
type ReviewItem=Data['pendingCategories'][number];
type Direction='all'|ReviewItem['direction'];
export type CategoryConfirmation={eventId:string;category?:string;newCategory?:string;transfer?:boolean;learn:boolean};

export function CategoryReview({data,busy,confirm,analyze}:{data:Data;busy:boolean;confirm:(value:CategoryConfirmation)=>Promise<boolean>;analyze:(direction:Direction)=>Promise<boolean>}) {
 const [limit,setLimit]=useState(12);
 const [direction,setDirection]=useState<Direction>('all');
 const [expanded,setExpanded]=useState<string|null>(null);
 const [running,setRunning]=useState(false);
 const [checking,setChecking]=useState(false);
 const [deferred,setDeferred]=useState<ReadonlySet<string>>(new Set());
 const inFlight=useRef(false);
 const count=data.pendingCategories.reduce((total,row)=>total+row.count,0);
 const rows=data.pendingCategories.filter(row=>direction==='all'||row.direction===direction);
 const suggested=rows.filter(row=>row.suggestion&&!deferred.has(row.eventId));
 const remaining=data.categoryCandidates.filter(entry=>direction==='all'||entry.direction===direction).length;
 const visible=(running?[...suggested,...rows.filter(row=>!suggested.includes(row))]:rows).slice(0,limit);
 const current=expanded===null||expanded&&!visible.some(row=>row.eventId===expanded)?visible[0]?.eventId:expanded;
 useEffect(()=>{
  if(!running||!data.categoryAiEnabled||busy||suggested.length||!remaining||inFlight.current)return;
  inFlight.current=true;
  setChecking(true);
  setExpanded(null);
  void analyze(direction).then(ok=>{if(!ok)setRunning(false);}).finally(()=>{
   inFlight.current=false;
   setChecking(false);
  });
 },[analyze,busy,checking,data.categoryAiEnabled,direction,remaining,running,suggested.length]);
 const aiWork=!!(suggested.length||remaining);
 const reviewing=running&&aiWork&&data.categoryAiEnabled;
 return <section className="panel category-review" aria-labelledby="category-review-title">
  <div className="panel-title">
   <div><h2 id="category-review-title">Category confirmations</h2><p role="status">{count.toLocaleString('en-IE')} {count===1?'transaction needs':'transactions need'} a category</p></div>
   {data.categoryAiEnabled&&(aiWork||rows.some(row=>row.suggestion))&&<button type="button" disabled={!reviewing&&busy} onClick={()=>{
    setRunning(!reviewing);
    if(!reviewing){setExpanded(null);setDeferred(new Set());}
   }}>{reviewing?'Pause AI review':'Start AI review'}</button>}
  </div>
  {count===0?<p className="category-review-empty"><CheckCircle2 size={18} aria-hidden="true"/>All categories confirmed for {data.year}.</p>:<>
   <div className="category-review-tabs" role="group" aria-label="Transaction direction">
    {(['all','spending','income'] as const).map(value=><button type="button" aria-pressed={direction===value} key={value}
     disabled={checking} onClick={()=>{setDirection(value);setLimit(12);setExpanded(null);}}>{value==='all'?'All':value==='income'?'Income':'Spending'}</button>)}
   </div>
   {checking?<p role="status">Analyzing the next batch…</p>:reviewing&&suggested.length>0?<p role="status">
    {suggested.length} suggested {suggested.length===1?'group':'groups'} to review · {remaining} merchant or payer names still to analyze
   </p>:running&&!aiWork?<p role="status">AI review is complete for this filter. You can categorize the remaining entries below.</p>:null}
   {rows.length===0&&<p>No {direction} transactions need a category.</p>}
   <ul className="category-review-list">{visible.map(row=><CategoryRow key={row.eventId} row={row}
    categories={row.direction==='income'?data.incomeCategories:data.spendingCategories}
    open={current===row.eventId} toggle={()=>setExpanded(current===row.eventId?'':row.eventId)} busy={busy} confirm={confirm}
    skip={reviewing&&row.suggestion&&!deferred.has(row.eventId)?()=>{
     setDeferred(previous=>new Set([...previous,row.eventId]));setExpanded(null);
    }:undefined}/>)}</ul>
   {rows.length>limit&&<button type="button" className="category-review-more" onClick={()=>setLimit(limit+12)}>Show more groups</button>}
  </>}
 </section>;
}

function CategoryRow({row,categories,open,toggle,busy,confirm,skip}:{row:ReviewItem;categories:string[];open:boolean;toggle:()=>void;busy:boolean;confirm:(value:CategoryConfirmation)=>Promise<boolean>;skip?:()=>void}){
 const [selection,setCategory]=useState<string|null>(null);
 const [creating,setCreating]=useState(false);
 const [transfer,setTransfer]=useState(false);
 const [learn,setLearn]=useState(true);
 const editor=useId();
 const category=selection??row.suggestion??'';
 return <li className="category-review-item">
  <button type="button" className="category-review-toggle" aria-expanded={open} aria-controls={editor} onClick={toggle}>
   <span className="category-review-name">{row.description}</span>
   <span className="category-review-meta"><span className="badge">{row.direction==='income'?'Income':'Spending'}</span>
    <span>{row.count.toLocaleString('en-IE')} {row.count===1?'entry':'entries'}</span></span>
   <ChevronDown size={16} aria-hidden="true"/>
  </button>
  <div id={editor} hidden={!open}>
   <form className="category-review-editor" onSubmit={async event=>{
    event.preventDefault();
    const fields=new FormData(event.currentTarget);
    if(transfer&&!creating)await confirm({eventId:row.eventId,transfer:true,learn});
    else await confirm({eventId:row.eventId,learn:row.learnable&&learn,...(creating?{newCategory:String(fields.get('name')??'')}:{category})});
   }}>
    <p className="category-review-description">{row.description}</p>
    <div className="category-review-controls">
     {creating?<label>New category<input name="name" required maxLength={60}/></label>:
      <label>{row.suggestion&&selection===null&&!transfer?'Suggested category':'Category'}<select disabled={busy} required
       value={transfer?'transfer':category?'category:'+category:''} onChange={event=>{
        const choice=event.target.value;setTransfer(choice==='transfer');
        if(choice!=='transfer')setCategory(choice.slice('category:'.length));
       }}>
       <option value="" disabled>Choose category</option>
       {row.transferable&&<option value="transfer">Transfer between accounts</option>}
       {categories.map(name=><option key={name} value={'category:'+name}>{name}</option>)}
      </select></label>}
     <div className="category-review-actions">
      {skip&&<button type="button" disabled={busy} onClick={skip}>Skip for now</button>}
      <button type="button" disabled={busy} onClick={()=>setCreating(!creating)}>{creating?'Choose existing':'New category'}</button>
      <button className="primary" disabled={busy||!creating&&!category&&!transfer}>{transfer&&!creating?'Mark as transfer':'Confirm category'}</button>
     </div>
    </div>
    {(row.learnable||transfer&&!creating)&&<label className="category-learn-toggle"><input type="checkbox" checked={learn} disabled={busy} onChange={event=>setLearn(event.target.checked)}/>
      {transfer&&!creating?'Also apply to matching entries on this account this year':'Use for matching entries'}</label>}
   </form>
  </div>
 </li>;
}
