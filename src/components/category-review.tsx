'use client';
import {useId,useState} from 'react';
import {ChevronDown,CheckCircle2} from 'lucide-react';
import type {state} from '@/lib/vault-workspace';
import {TransferSide,transferChoice} from './transfer-review';

type Data=ReturnType<typeof state>;
type ReviewItem=Data['pendingCategories'][number]&{suggestion?:string;confidence?:'high'|'low';proposed?:boolean;eventIds?:string[]};
type Direction='all'|ReviewItem['direction'];
export type CategoryConfirmation={eventId:string;category?:string;newCategory?:string;transfer?:boolean;peerId?:string;account?:string;learn:boolean};

export function CategoryReview({data,busy,confirm,analyze,applyAll,reject,progress}:{
 data:Data;busy:boolean;confirm:(value:CategoryConfirmation)=>Promise<boolean>;analyze:(retry?:boolean)=>void;applyAll:(exclude:string[])=>void;reject:(eventId:string)=>void;
 progress:{done:number;total:number}|null;
}) {
 const [direction,setDirection]=useState<Direction>('all');
 const rows=data.pendingCategories.filter(row=>direction==='all'||row.direction===direction);
 const count=data.pendingCategories.reduce((total,row)=>total+row.count,0);
 const coverage=data.categoryReviewCoverage;
 const reviewed=data.aiReviewedCategories.map(({eventIds,category,...row})=>({
  ...row,eventIds,eventId:eventIds[0],count:eventIds.length,suggestion:category
 }));
 const [selectionOverrides,setSelectionOverrides]=useState<Record<string,boolean>>({});
 const selectionKey=(row:typeof reviewed[number])=>JSON.stringify([row.suggestion,row.confidence,row.eventIds]);
 const isSelected=(row:typeof reviewed[number])=>selectionOverrides[selectionKey(row)]??row.confidence==='high';
 const selected=reviewed.filter(isSelected);
 const allSelected=selected.length===reviewed.length;
 const reviewedCount=reviewed.reduce((total,row)=>total+row.count,0);
 const selectedCount=selected.reduce((total,row)=>total+row.count,0);
 const toggleRow=(eventId:string)=>{
  const row=reviewed.find(item=>item.eventId===eventId);
  if(row)setSelectionOverrides(current=>({...current,[selectionKey(row)]:!isSelected(row)}));
 };
 return <>
  {reviewedCount>0&&<section className="panel category-review" aria-labelledby="ai-reviewed-title">
   <div className="panel-title">
    <div><h2 id="ai-reviewed-title">AI reviewed</h2><p>{reviewedCount.toLocaleString('en-IE')} {reviewedCount===1?'transaction':'transactions'} across all years · {selectedCount.toLocaleString('en-IE')} selected. Only high-confidence choices become reusable rules.</p></div>
    <div className="category-review-actions">
     <button type="button" disabled={busy} onClick={()=>setSelectionOverrides(Object.fromEntries(
      reviewed.map(row=>[selectionKey(row),!allSelected])
     ))}>{allSelected?'Deselect all':'Select all'}</button>
     <button className="primary" type="button" disabled={busy||!selected.length} onClick={()=>applyAll(reviewed.filter(row=>!isSelected(row)).flatMap(row=>row.eventIds))}>Apply selected</button>
    </div>
   </div>
   <ReviewList rows={reviewed} data={data} busy={busy} confirm={confirm} autoExpand={false}
    selection={{isSelected:eventId=>selected.some(row=>row.eventId===eventId),toggle:toggleRow,reject}}/>
  </section>}
  <section className="panel category-review" aria-labelledby="category-review-title">
   <div className="panel-title">
    <div><h2 id="category-review-title">Category confirmations</h2><p role="status">{count.toLocaleString('en-IE')} {count===1?'transaction needs':'transactions need'} manual review in {data.year}</p></div>
    {data.categoryAiEnabled&&<div className="category-review-actions">
     {(data.categoryCandidates.length>0||progress)&&<button type="button" disabled={busy||!!progress} onClick={()=>analyze()}>Analyze with AI</button>}
     {!!data.categoryRetryCandidates.length&&<button type="button" disabled={busy||!!progress} onClick={()=>analyze(true)}>Retry unmatched with AI</button>}
    </div>}
   </div>
   {progress&&<p role="status">Analyzing merchant and payer names across all years · {progress.done} of {progress.total}</p>}
   {!progress&&data.categoryAiEnabled&&count>0&&<p>
    {coverage.eligible.toLocaleString('en-IE')} ready for AI · {coverage.noSuggestion.toLocaleString('en-IE')} analyzed without a suggestion · {coverage.missingLabel.toLocaleString('en-IE')} without an eligible merchant or payer name
   </p>}
   {count===0?<p className="category-review-empty"><CheckCircle2 size={18} aria-hidden="true"/>No manual category confirmations for {data.year}.</p>:<>
    <div className="category-review-tabs" role="group" aria-label="Transaction direction">
     {(['all','spending','income'] as const).map(value=><button type="button" aria-pressed={direction===value} key={value}
      onClick={()=>setDirection(value)}>{value==='all'?'All':value==='income'?'Income':'Spending'}</button>)}
    </div>
    {rows.length===0&&<p>No {direction} transactions need manual review.</p>}
    <ReviewList key={direction} rows={rows} data={data} busy={busy} confirm={confirm} autoExpand/>
   </>}
  </section>
 </>;
}

type Selection={isSelected:(eventId:string)=>boolean;toggle:(eventId:string)=>void;reject:(eventId:string)=>void};

function ReviewList({rows,data,busy,confirm,autoExpand,selection}:{
 rows:ReviewItem[];data:Data;busy:boolean;confirm:(value:CategoryConfirmation)=>Promise<boolean>;autoExpand:boolean;selection?:Selection;
}){
 const [limit,setLimit]=useState(12);
 const [expanded,setExpanded]=useState<string|null>(autoExpand?null:'');
 const visible=rows.slice(0,limit);
 const current=expanded===null||expanded&&!visible.some(row=>row.eventId===expanded)?(autoExpand?visible[0]?.eventId:null):expanded;
 return <>
  <ul className="category-review-list">{visible.map(row=><CategoryRow key={row.eventId} row={row}
   categories={row.direction==='income'?data.incomeCategories:data.spendingCategories} data={data} selection={selection}
   open={current===row.eventId} toggle={()=>setExpanded(current===row.eventId?'':row.eventId)} busy={busy} confirm={confirm}/>)}</ul>
  {rows.length>limit&&<button type="button" className="category-review-more" onClick={()=>setLimit(limit+12)}>Show more groups</button>}
 </>;
}

function CategoryRow({row,categories,data,selection:picker,open,toggle,busy,confirm}:{row:ReviewItem;categories:string[];data:Data;selection?:Selection;open:boolean;toggle:()=>void;busy:boolean;confirm:(value:CategoryConfirmation)=>Promise<boolean>}){
 const [selection,setCategory]=useState<string|null>(null);
 const [side,setSide]=useState('');
 const event=data.events.find(item=>item.id===row.eventId);
 const possible=data.transferReview.find(issue=>issue.eventId===row.eventId);
 const outgoing=!!event&&event.legs.length===1&&event.legs[0].quantity.startsWith('-');
 const labelAccount=(id:string)=>data.accounts.find(account=>account.account===id)?.displayName||id;
 const sideChoice=transferChoice(side);
 const [creating,setCreating]=useState(false);
 const [transfer,setTransfer]=useState(false);
 const [learn,setLearn]=useState(true);
 const editor=useId();
 const category=selection??row.suggestion??'';
 const proposed=!!row.proposed&&category===row.suggestion;
 const canLearn=row.learnable&&(creating||row.confidence!=='low'||category!==row.suggestion);
 return <li className={'category-review-item'+(picker?' selectable':'')}>
  {picker&&<input type="checkbox" className="category-review-select" checked={picker.isSelected(row.eventId)} disabled={busy}
   aria-label={'Include '+row.description+' in Apply selected'} onChange={()=>picker.toggle(row.eventId)}/>}
  <button type="button" className="category-review-toggle" aria-expanded={open} aria-controls={editor} onClick={toggle}>
   <span className="category-review-name">{row.description}{row.suggestion&&<> · <strong>{row.suggestion}</strong></>}</span>
   <span className="category-review-meta">
    {row.proposed&&<span className="badge">New category</span>}
    {row.confidence&&<span className={'badge '+(row.confidence==='high'?'':'amber')}>{row.confidence==='high'?'High confidence':'Low confidence'}</span>}
    <span className="badge">{row.direction==='income'?'Income':'Spending'}</span>
    <span>{row.count.toLocaleString('en-IE')} {row.count===1?'entry':'entries'}</span></span>
   <ChevronDown size={16} aria-hidden="true"/>
  </button>
  <div id={editor} hidden={!open}>
   <form className="category-review-editor" onSubmit={async event=>{
    event.preventDefault();
    const fields=new FormData(event.currentTarget);
    if(transfer&&!creating){if(sideChoice)await confirm({eventId:row.eventId,transfer:true,learn:learn&&!('peerId' in sideChoice),...sideChoice});}
    else await confirm({eventId:row.eventId,learn:canLearn&&learn,
     ...(creating?{newCategory:String(fields.get('name')??'')}:proposed?{newCategory:category}:{category})});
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
       {row.proposed&&row.suggestion&&!categories.includes(row.suggestion)&&<option value={'category:'+row.suggestion}>{row.suggestion} (new category)</option>}
       {categories.map(name=><option key={name} value={'category:'+name}>{name}</option>)}
      </select></label>}
     <div className="category-review-actions">
      {picker&&<button type="button" disabled={busy} onClick={()=>picker.reject(row.eventId)}>Reject suggestion</button>}
      <button type="button" disabled={busy} onClick={()=>setCreating(!creating)}>{creating?'Choose existing':'New category'}</button>
      <button className="primary" disabled={busy||!creating&&!category&&!transfer||transfer&&!creating&&!sideChoice}>{transfer&&!creating?'Mark as transfer':'Confirm category'}</button>
     </div>
    </div>
    {transfer&&!creating&&event&&<TransferSide issue={{account:event.account,missing:outgoing?'destination':'source',candidates:possible?.candidates??[]}}
     accounts={data.accounts.map(account=>account.account)} labelAccount={labelAccount} value={side} onChange={setSide} busy={busy}/>}
    {(canLearn||transfer&&!creating)&&<label className="category-learn-toggle"><input type="checkbox" checked={learn} disabled={busy} onChange={event=>setLearn(event.target.checked)}/>
      {transfer&&!creating?'Also apply to matching entries on this account this year':'Use for matching entries'}</label>}
   </form>
  </div>
 </li>;
}
