'use client';
import {useId,useState} from 'react';
import {ChevronDown,CheckCircle2} from 'lucide-react';
import type {state} from '@/lib/vault-workspace';

type Data=ReturnType<typeof state>;
type ReviewItem=Data['pendingCategories'][number];
type Direction='all'|ReviewItem['direction'];
export type CategoryConfirmation={eventId:string;category?:string;newCategory?:string;learn:boolean};

export function CategoryReview({data,busy,confirm,analyze}:{data:Data;busy:boolean;confirm:(value:CategoryConfirmation)=>Promise<boolean>;analyze:()=>void}) {
 const [limit,setLimit]=useState(12);
 const [direction,setDirection]=useState<Direction>('all');
 const [expanded,setExpanded]=useState<string|null>(null);
 const count=data.pendingCategories.reduce((total,row)=>total+row.count,0);
 const rows=data.pendingCategories.filter(row=>direction==='all'||row.direction===direction);
 const visible=rows.slice(0,limit);
 const current=expanded===null||expanded&&!visible.some(row=>row.eventId===expanded)?visible[0]?.eventId:expanded;
 return <section className="panel category-review" aria-labelledby="category-review-title">
  <div className="panel-title">
   <div><h2 id="category-review-title">Category confirmations</h2><p role="status">{count.toLocaleString('en-IE')} {count===1?'transaction needs':'transactions need'} a category</p></div>
   {data.categoryAiEnabled&&!!data.categoryCandidates.length&&<button type="button" disabled={busy} onClick={analyze}>Analyze with AI</button>}
  </div>
  {count===0?<p className="category-review-empty"><CheckCircle2 size={18} aria-hidden="true"/>All categories confirmed for {data.year}.</p>:<>
   <div className="category-review-tabs" role="group" aria-label="Transaction direction">
    {(['all','spending','income'] as const).map(value=><button type="button" aria-pressed={direction===value} key={value}
     onClick={()=>{setDirection(value);setLimit(12);setExpanded(null);}}>{value==='all'?'All':value==='income'?'Income':'Spending'}</button>)}
   </div>
   {rows.length===0&&<p>No {direction} transactions need a category.</p>}
   <ul className="category-review-list">{visible.map(row=><CategoryRow key={row.eventId} row={row}
    categories={row.direction==='income'?data.incomeCategories:data.spendingCategories}
    open={current===row.eventId} toggle={()=>setExpanded(current===row.eventId?'':row.eventId)} busy={busy} confirm={confirm}/>)}</ul>
   {rows.length>limit&&<button type="button" className="category-review-more" onClick={()=>setLimit(limit+12)}>Show more groups</button>}
  </>}
 </section>;
}

function CategoryRow({row,categories,open,toggle,busy,confirm}:{row:ReviewItem;categories:string[];open:boolean;toggle:()=>void;busy:boolean;confirm:(value:CategoryConfirmation)=>Promise<boolean>}){
 const [selection,setCategory]=useState<string|null>(null);
 const [creating,setCreating]=useState(false);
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
    await confirm({eventId:row.eventId,learn:row.learnable&&learn,...(creating?{newCategory:String(fields.get('name')??'')}:{category})});
   }}>
    <p className="category-review-description">{row.description}</p>
    <div className="category-review-controls">
     {creating?<label>New category<input name="name" required maxLength={60}/></label>:
      <label>{row.suggestion&&selection===null?'Suggested category':'Category'}<select disabled={busy} value={category} required onChange={event=>setCategory(event.target.value)}>
       <option value="" disabled>Choose category</option>{categories.map(name=><option key={name}>{name}</option>)}
      </select></label>}
     <div className="category-review-actions">
      <button type="button" disabled={busy} onClick={()=>setCreating(!creating)}>{creating?'Choose existing':'New category'}</button>
      <button className="primary" disabled={busy||!creating&&!category}>Confirm category</button>
     </div>
    </div>
    {row.learnable&&<label className="category-learn-toggle"><input type="checkbox" checked={learn} disabled={busy} onChange={event=>setLearn(event.target.checked)}/> Use for matching entries</label>}
   </form>
  </div>
 </li>;
}
