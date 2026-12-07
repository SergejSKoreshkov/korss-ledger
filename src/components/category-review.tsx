'use client';
import {useState} from 'react';
import type {state} from '@/lib/vault-workspace';

type Data=ReturnType<typeof state>;
export type CategoryConfirmation={eventId:string;category?:string;newCategory?:string;learn:boolean};

export function CategoryReview({data,busy,confirm,analyze}:{data:Data;busy:boolean;confirm:(value:CategoryConfirmation)=>Promise<boolean>;analyze:()=>void}) {
 const [limit,setLimit]=useState(12);
 const count=data.pendingCategories.reduce((total,row)=>total+row.count,0);
 return <section className="panel" aria-labelledby="category-review-title">
  <div className="panel-title"><h2 id="category-review-title">Category confirmations</h2><span>{count} pending</span></div>
  {data.categoryAiEnabled&&!!data.categoryCandidates.length&&<button type="button" disabled={busy} onClick={analyze}>Analyze with AI</button>}
  {count===0&&<p>No categories to confirm for {data.year}.</p>}
  {data.pendingCategories.slice(0,limit).map(row=><CategoryRow key={row.eventId} row={row}
    categories={row.direction==='income'?data.incomeCategories:data.spendingCategories} busy={busy} confirm={confirm}/>)}
  {data.pendingCategories.length>limit&&<button type="button" onClick={()=>setLimit(limit+12)}>Show more</button>}
 </section>;
}

function CategoryRow({row,categories,busy,confirm}:{row:Data['pendingCategories'][number];categories:string[];busy:boolean;confirm:(value:CategoryConfirmation)=>Promise<boolean>}){
 const [selection,setCategory]=useState<string|null>(null);
 const category=selection??row.suggestion??'';
 const [creating,setCreating]=useState(false);
 return <form className="account-editor" onSubmit={async event=>{
  event.preventDefault();
  const fields=new FormData(event.currentTarget);
  const learn=row.learnable&&fields.get('learn')==='on';
  await confirm({eventId:row.eventId,learn,...(creating?{newCategory:String(fields.get('name')??'')}:{category})});
 }}>
  <div><strong>{row.description}</strong><small> · {row.direction==='income'?'Income':'Spending'}{row.count>1?' · '+row.count+' matching entries':''}</small></div>
  {creating?<label>New category<input name="name" required maxLength={60}/></label>:
   <label>Category<select value={category} required onChange={event=>setCategory(event.target.value)}>
    <option value="" disabled>Choose category</option>
    {categories.map(name=><option key={name}>{name}</option>)}
   </select></label>}
  {row.learnable&&<label><input type="checkbox" name="learn" defaultChecked/> Use for matching entries</label>}
  <div><button className="primary" disabled={busy}>Confirm category</button> <button type="button" disabled={busy} onClick={()=>setCreating(!creating)}>{creating?'Choose existing':'New category'}</button></div>
 </form>;
}
