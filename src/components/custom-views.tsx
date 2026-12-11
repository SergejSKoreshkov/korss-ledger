'use client';
import {useEffect,useMemo,useState,type FormEvent} from 'react';
import {ArrowDown,ChartNoAxesCombined,Plus,Sparkles} from 'lucide-react';
import {accountName} from '@/lib/catalog';
import {D} from '@/lib/money';
import {state,type VaultWorkspace} from '@/lib/vault-workspace';
import type {ClientVault} from '@/lib/vault-client';
import {assignCustomView,createCustomView,customViewReport,getCustomView,linkCustomRefund,previewViewRule,
 refundPurchases,removeViewRule,reviewViewSuggestions,ruleFields,saveViewRule,undoCustomView,viewTransactions,
 type CustomView,type ViewTransaction} from '@/lib/custom-views';
import {analyzeCustomView,draftCustomView} from '@/lib/custom-views-client';

type Data=ReturnType<typeof state>;
type Edit=Pick<CustomView,'name'|'direction'|'categories'|'groups'|'autoAi'>;
type Props={data:Data;vault:ClientVault;openEvent:(id:string)=>void;reload:()=>Promise<void>};
type Rule=ReturnType<typeof previewViewRule>['rule'];
const newGroup=(name='')=>({id:crypto.randomUUID(),name});
const money=(value:string|number|null)=>value===null?'FX needed':new Intl.NumberFormat('en-IE',{style:'currency',currency:'EUR'}).format(Number(value));
const monthName=(month:number,style:'short'|'long'='short')=>new Intl.DateTimeFormat('en',{month:style,timeZone:'UTC'}).format(new Date(Date.UTC(2020,month-1,1)));
const displayAccount=(id:string,data:Data)=>data.accounts.find(item=>item.account===id)?.displayName||accountName(id);
const palette=['var(--data-teal)','var(--data-violet)','var(--data-blue)','var(--data-plum)',
 'var(--data-ocean)','var(--data-berry)','var(--data-denim)'];

export function CustomViews({data,vault,openEvent,reload}:Props){
 const [active,setActive]=useState('');
 const [editing,setEditing]=useState(false);
 const [editId,setEditId]=useState('');
 const [task,setTask]=useState(false);
 const [status,setStatus]=useState('');
 const [error,setError]=useState('');
 const [rows,setRows]=useState<{year:number;current:ViewTransaction[];history:ViewTransaction[]}|null>(null);
 const view=data.customViews.find(item=>item.id===active)??data.customViews[0];
 useEffect(()=>{
  if(!view)return;
  let live=true;
  vault.read(workspace=>({year:data.year,current:viewTransactions(workspace,data),history:viewTransactions(workspace,data,true)}))
   .then(next=>{if(live)setRows(next);}).catch(cause=>{if(live)setError((cause as Error).message);});
  return ()=>{live=false;};
 },[vault,data,view]);
 async function run<T>(work:()=>Promise<T>,message:string|((value:T)=>string),refresh=true){
  setTask(true);setError('');setStatus('');
  try{
   const result=await work();
   if(refresh)await reload();
   setStatus(typeof message==='string'?message:message(result));
   return result;
  }catch(cause){setError((cause as Error).message);return undefined;}
  finally{setTask(false);}
 }
 function save(settings:Edit){
  void run(()=>vault.update(workspace=>{
   const previous=editId?getCustomView(workspace,editId):undefined;
   const saved=createCustomView(settings,previous);
   if(previous&&JSON.stringify([previous.name,previous.groups,previous.direction,previous.categories])!==JSON.stringify([saved.name,saved.groups,saved.direction,saved.categories])){
    saved.suggestions=[];saved.reviewed=[];
   }
   workspace.customViews=[...(workspace.customViews??[]).filter(item=>item.id!==saved.id),saved];
   return saved.id;
  }),'Custom view saved').then(id=>{if(id){setActive(id);setEditing(false);}});
 }
 function change(operation:(view:CustomView,history:ViewTransaction[])=>void,message:string){
  if(!view)return Promise.resolve(undefined);
  return run(()=>vault.update(workspace=>{
   operation(getCustomView(workspace,view.id),viewTransactions(workspace,state(workspace,data.year),true));
   return true;
  }),message);
 }
 const draftView=editId?data.customViews.find(item=>item.id===editId):undefined;
 return <section className="panel custom-views" aria-labelledby="custom-views-heading">
  <header className="cv-header"><div><h2 id="custom-views-heading"><ChartNoAxesCombined size={21} aria-hidden="true"/>Custom Views</h2>
   <p>Group transactions across your ledger and compare what they cost or earn.</p></div>
   <button type="button" className="primary" disabled={task} onClick={()=>{setEditId('');setEditing(true);setError('');}}><Plus size={16}/>New view</button>
  </header>
  {status&&<p role="status" className="cv-feedback">{status}</p>}{error&&<p role="alert" className="cv-feedback negative">{error}</p>}
  {editing?<ViewEditor key={editId||'new'} initial={draftView} data={data} busy={task} save={save} cancel={()=>setEditing(false)}
   draft={prompt=>run(()=>draftCustomView(vault,data.year,prompt),'Draft ready to review',false)}
   remove={draftView?()=>void run(()=>vault.update(workspace=>{
    workspace.customViews=workspace.customViews?.filter(item=>item.id!==draftView.id);
    return true;
   }),'Custom view deleted').then(ok=>{if(ok)setEditing(false);}):undefined}/>
   :view?<><div className="cv-controls"><label>Saved view<select value={view.id} onChange={event=>setActive(event.target.value)}>
    {data.customViews.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <button type="button" disabled={task} onClick={()=>{setEditId(view.id);setEditing(true);}}>Edit view</button></div>
    {rows?.year===data.year?<ViewReport key={view.id+':'+data.year} view={view} data={data} rows={rows.current} history={rows.history}
     busy={task} change={change} openEvent={openEvent} analyze={()=>void run(()=>analyzeCustomView(vault,view.id,data.year),
      result=>result.suggested+' suggestions ready · '+(result.reviewed-result.suggested)+' reviewed without a suggestion')}/>:<p role="status">Loading transactions…</p>}</>
   :<p className="cv-empty">Create a view to compare cars, projects, rental properties or any other group you track.</p>}
 </section>;
}

function ViewEditor({initial,data,busy,save,cancel,draft,remove}:{initial?:CustomView;data:Data;busy:boolean;save:(value:Edit)=>void;cancel:()=>void;
 draft:(prompt:string)=>Promise<Awaited<ReturnType<typeof draftCustomView>>|undefined>;remove?:()=>void}){
 const [value,setValue]=useState<Edit>(()=>initial??{name:'',direction:'spending',categories:[],groups:[newGroup()],autoAi:false});
 const [prompt,setPrompt]=useState('');
 const [deleting,setDeleting]=useState(false);
 const scope=[...new Set(value.direction==='both'?[...data.spendingCategories,...data.incomeCategories]:value.direction==='income'?data.incomeCategories:data.spendingCategories)].sort();
 return <form className="cv-editor" onSubmit={event=>{event.preventDefault();save({...value,categories:value.categories.filter(item=>scope.includes(item))});}}>
  <h3>{initial?'Edit view':'New view'}</h3>
  {!initial&&data.categoryAiEnabled&&<details><summary>Draft with AI</summary><div className="cv-draft">
   <label>What do you want to compare?<textarea value={prompt} maxLength={600} rows={2} placeholder="Compare the running costs of my Volvo and BMW" onChange={event=>setPrompt(event.target.value)}/></label>
   <small>Your prompt and category names are sent to OpenAI.</small>
   <button type="button" disabled={busy||prompt.trim().length<5} onClick={()=>void draft(prompt).then(result=>{
    if(result)setValue({...result,groups:result.groups.map(newGroup),autoAi:false});
   })}><Sparkles size={16}/>Generate draft</button>
  </div></details>}
  <div className="cv-controls">
   <label>View name<input required value={value.name} maxLength={80} onChange={e=>setValue({...value,name:e.target.value})}/></label>
   <label>Include<select value={value.direction} onChange={event=>setValue({...value,direction:event.target.value as Edit['direction']})}>
    <option value="spending">Spending</option><option value="income">Income</option><option value="both">Spending and income</option></select></label>
  </div>
  <details><summary>Default categories · {value.categories.filter(item=>scope.includes(item)).length||'All'}</summary>
   <div className="cv-category-options">{scope.map(category=><label className="cv-check" key={category}><input type="checkbox" checked={value.categories.includes(category)}
    onChange={event=>setValue({...value,categories:event.target.checked?[...value.categories,category]:value.categories.filter(item=>item!==category)})}/>{category}</label>)}</div>
  </details>
  <fieldset className="cv-groups"><legend>Groups</legend>{value.groups.map((group,index)=><div className="cv-controls" key={group.id}>
   <label className="cv-grow">Group {index+1}<input required maxLength={80} value={group.name} placeholder="e.g. Volvo"
    onChange={event=>setValue({...value,groups:value.groups.map(item=>item.id===group.id?{...item,name:event.target.value}:item)})}/></label>
   {!initial?.groups.some(item=>item.id===group.id)&&value.groups.length>1&&<button type="button" aria-label={'Remove group '+(index+1)}
    onClick={()=>setValue({...value,groups:value.groups.filter(item=>item.id!==group.id)})}>Remove</button>}</div>)}
   <button type="button" disabled={value.groups.length>=24} onClick={()=>setValue({...value,groups:[...value.groups,newGroup()]})}><Plus size={16}/>Add group</button>
  </fieldset>
  {data.categoryAiEnabled&&<div><label className="cv-check"><input type="checkbox" checked={value.autoAi}
   onChange={event=>setValue({...value,autoAi:event.target.checked})}/>Suggest groups after statement imports</label>
   <small>Sends this view’s group names, normalized merchant labels and default categories to OpenAI. Suggestions wait for review.</small></div>}
  <div className="cv-controls"><button className="primary" disabled={busy}>Save view</button>
   <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
   {remove&&<button type="button" disabled={busy} onClick={()=>setDeleting(true)}>Delete view</button>}</div>
  {deleting&&<div className="cv-controls"><span>Delete this view and all its groups, assignments and rules?</span>
   <button type="button" className="negative" disabled={busy} onClick={remove}>Delete permanently</button>
   <button type="button" onClick={()=>setDeleting(false)}>Keep view</button></div>}
 </form>;
}

type Change=(operation:(view:CustomView,history:ViewTransaction[])=>void,message:string)=>Promise<boolean|undefined>;
type Item=ReturnType<typeof customViewReport>['items'][number];

function ViewReport({view,data,rows,history,busy,change,openEvent,analyze}:{view:CustomView;data:Data;rows:ViewTransaction[];history:ViewTransaction[];
 busy:boolean;change:Change;openEvent:(id:string)=>void;analyze:()=>void}){
 const [account,setAccount]=useState(''),[month,setMonth]=useState('');
 const [filter,setFilter]=useState('*'),[search,setSearch]=useState('');
 const [measure,setMeasure]=useState<'spending'|'income'>(view.direction==='income'?'income':'spending');
 const [sort,setSort]=useState('date'),[page,setPage]=useState(0);
 const [selected,setSelected]=useState<string[]>([]),[group,setGroup]=useState('');
 const [rule,setRule]=useState<Rule|null>(null),[impact,setImpact]=useState<ReturnType<typeof previewViewRule>|null>(null);
 const [ruleError,setRuleError]=useState('');
 const [review,setReview]=useState(false);
 const report=useMemo(()=>customViewReport(view,rows,{account,month},history),[view,rows,history,account,month]);
 const metric=view.direction==='both'?measure:view.direction;
 const pending=report.items.filter(row=>row.suggestion);
 const visible=report.items.filter(row=>(filter==='*'||row.shares.some(share=>share.id===filter))&&
  (!search||[row.event.description,row.category,displayAccount(row.event.account,data)].join(' ').toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())));
 if(sort==='amount')visible.sort((a,b)=>Math.abs(Number(b.amount))-Math.abs(Number(a.amount)));
 const currentPage=Math.min(page,Math.max(0,Math.ceil(visible.length/30)-1));
 const listed=visible.slice(currentPage*30,(currentPage+1)*30);
 const checked=listed.filter(row=>selected.includes(row.event.id)).map(row=>row.event.id);
 const max=Math.max(1,...report.months.flatMap(item=>Object.values(item.groups).map(group=>Math.abs(Number(group[metric])))));
 const clearPage=()=>{setPage(0);setSelected([]);};
 function editRule(value:Rule){
  setRule(value);setImpact(null);setRuleError('');
 }
 function preview(event:FormEvent){
  event.preventDefault();
  try{setImpact(previewViewRule(view,history,rule));setRuleError('');}
  catch(cause){setRuleError((cause as Error).message);setImpact(null);}
 }
 function scrollToTransactions(){
  document.getElementById('cv-transactions')?.scrollIntoView({block:'start'});
 }
 return <>
  <div className="cv-summary"><div className="cv-controls">
   <label>Account<select value={account} onChange={event=>{setAccount(event.target.value);clearPage();}}><option value="">All accounts</option>
    {data.accounts.map(item=><option key={item.account} value={item.account}>{displayAccount(item.account,data)}</option>)}</select></label>
   <label>Month<select value={month} onChange={event=>{setMonth(event.target.value);clearPage();}}><option value="">All months</option>
    {report.months.map(item=><option value={data.year+'-'+String(item.month).padStart(2,'0')} key={item.month}>{monthName(item.month,'long')}</option>)}</select></label>
  </div><small>{view.categories.length?view.categories.join(', '):'All default categories'} · {report.items.length} transactions</small></div>
  <div className="cv-metrics">
   {view.direction!=='income'&&<div><span>Net spending</span><strong>{money(report.spending)}</strong></div>}
   {view.direction!=='spending'&&<div><span>Income</span><strong>{money(report.income)}</strong></div>}
   {view.direction==='both'&&<div><span>Net cash flow</span><strong>{money(D(report.income).minus(report.spending).toFixed(2))}</strong></div>}
   <div><span>Unassigned</span><strong>{report.groups.at(-1)?.count??0}</strong></div>
  </div>
  {report.missing>0&&<p className="cv-feedback">{report.missing} {report.missing===1?'transaction needs':'transactions need'} an exchange rate. Totals include amounts with known EUR values.</p>}
  <section className="cv-section">
   <h3>Group breakdown</h3>
   <div className="cv-table"><table><thead><tr><th>Group</th>{view.direction!=='income'&&<th>Net spending</th>}{view.direction!=='spending'&&<th>Income</th>}<th>Transactions</th></tr></thead>
    <tbody>{report.groups.map((item,index)=><tr key={item.id}><th scope="row"><button type="button" className="table-link" onClick={()=>{setFilter(item.id);clearPage();scrollToTransactions();}}>
     <i className="cv-dot" style={{background:item.id?palette[index%palette.length]:'var(--muted)'}}/>{item.name}</button></th>
     {view.direction!=='income'&&<td>{money(item.spending)}</td>}{view.direction!=='spending'&&<td>{money(item.income)}</td>}<td>{item.count}</td></tr>)}</tbody>
   </table></div>
  </section>
  {!month&&report.items.length>0&&<details className="cv-section" open><summary>Monthly comparison</summary>
   {view.direction==='both'&&<label>Measure<select value={measure} onChange={event=>setMeasure(event.target.value as typeof measure)}><option value="spending">Net spending</option><option value="income">Income</option></select></label>}
   <div className="cv-months">{report.months.map(item=>{
    const groups=report.groups.map((group,index)=>({group,index,amount:item.groups[group.id]?.[metric]??'0'})).filter(item=>Number(item.amount)!==0);
    return <details key={item.month}><summary>
     <span>{monthName(item.month)}</span><span className="cv-bars" aria-hidden="true">{groups.map(({group,index,amount})=><i key={group.id}
      style={{width:Math.abs(Number(amount))/max*100+'%',background:group.id?palette[index%palette.length]:'var(--muted)',opacity:Number(amount)<0?.46:1}}/>)}</span>
     <strong>{money(groups.reduce((sum,item)=>sum.plus(item.amount),D(0)).toFixed(2))}</strong></summary>
     <ul>{groups.length?groups.map(({group,amount})=><li key={group.id}>{group.name} <strong>{money(amount)}</strong></li>):<li>No activity</li>}</ul>
    </details>;
   })}</div>
  </details>}
  <section className="cv-section" id="cv-transactions" aria-labelledby="cv-transactions-heading">
   <div className="cv-header"><h3 id="cv-transactions-heading">Transactions</h3>
    {view.undo&&<button type="button" disabled={busy} onClick={()=>void change(saved=>undoCustomView(saved),'Last assignment or rule change undone')}>Undo last change</button>}</div>
   <div className="cv-controls"><label className="cv-grow">Search transactions<input type="search" value={search} onChange={event=>{setSearch(event.target.value);clearPage();}} placeholder="Merchant, category or account"/></label>
    <label>Group<select value={filter} onChange={event=>{setFilter(event.target.value);clearPage();}}><option value="*">All groups</option><option value="">Unassigned</option>
     {view.groups.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label>Sort<select value={sort} onChange={event=>{setSort(event.target.value);clearPage();}}><option value="date">Newest first</option><option value="amount">Largest amount</option></select></label></div>
   {listed.length>0&&<div className="cv-controls cv-bulk"><label className="cv-check"><input type="checkbox" checked={checked.length===listed.length}
    onChange={event=>setSelected(event.target.checked?listed.map(item=>item.event.id):[])}/>Select this page</label>
    {checked.length>0&&<><label>Assign {checked.length} selected<select value={group} onChange={event=>setGroup(event.target.value)}><option value="">Choose group</option>
     {view.groups.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
     <button type="button" disabled={busy||!group} onClick={()=>void change((saved,all)=>assignCustomView(saved,checked,[{groupId:group,basisPoints:10000}],all),'Transactions assigned').then(ok=>{if(ok)setSelected([]);})}>Assign</button></>}
   </div>}
   <div className="cv-rows">{listed.map(row=><TransactionRow key={row.event.id} row={row} view={view} data={data} history={history} busy={busy}
    checked={checked.includes(row.event.id)} check={on=>setSelected(on?[...selected,row.event.id]:selected.filter(id=>id!==row.event.id))}
    change={change} openEvent={openEvent} draftRule={groupId=>{
     editRule({groupId,field:'merchant',value:row.merchant});
     document.getElementById('cv-rules')?.scrollIntoView({block:'start'});
    }}/>)}</div>
   {listed.length===0&&<p className="cv-empty">No transactions match these filters.</p>}
   {visible.length>30&&<div className="cv-controls"><button type="button" disabled={!currentPage} onClick={()=>{setPage(currentPage-1);setSelected([]);}}>Previous</button>
    <span>{currentPage*30+1}–{Math.min((currentPage+1)*30,visible.length)} of {visible.length}</span>
    <button type="button" disabled={(currentPage+1)*30>=visible.length} onClick={()=>{setPage(currentPage+1);setSelected([]);}}>Next</button></div>}
  </section>
  <section className="cv-section" id="cv-rules"><div className="cv-header"><h3>Assignment rules</h3><button type="button" disabled={busy}
   onClick={()=>editRule({groupId:view.groups[0].id,field:'merchant',value:''})}><Plus size={16}/>New rule</button></div>
   <p>Rules apply to matching history and future imports. Manual assignments take priority. Conflicting rules leave a transaction unassigned.</p>
   <ul className="cv-list">{view.rules.map(item=><li key={item.id}><span>{ruleFields[item.field]} <strong>{item.field==='account'?displayAccount(item.value,data):item.value}</strong>
    {' → '}{view.groups.find(group=>group.id===item.groupId)?.name}</span><button type="button" disabled={busy}
    onClick={()=>void change(saved=>removeViewRule(saved,item.id),'Rule removed')}>Remove</button></li>)}</ul>
   {rule&&<form className="cv-editor" onSubmit={preview}><div className="cv-controls">
    <label>Match on<select value={rule.field} onChange={event=>editRule({...rule,field:event.target.value as Rule['field'],value:''})}>
     {Object.entries(ruleFields).map(([field,label])=><option key={field} value={field}>{label}</option>)}</select></label>
    <RuleValue data={data} rule={rule} edit={editRule}/>
    <label>Assign group<select value={rule.groupId} onChange={event=>editRule({...rule,groupId:event.target.value})}>
     {view.groups.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <button disabled={busy||!rule.value.trim()}>Preview rule</button><button type="button" onClick={()=>setRule(null)}>Cancel</button>
   </div>
   {ruleError&&<p role="alert" className="negative">{ruleError}</p>}
   {impact&&<div className="cv-editor"><strong>{impact.count} historical matches · {impact.changes} assignment changes · {impact.conflicts} conflicts</strong>
    {impact.examples.length>0&&<ul>{impact.examples.map((item,i)=><li key={i}>{item.day} · {item.description}</li>)}</ul>}
    <button type="button" className="primary" disabled={busy} onClick={()=>void change((saved,all)=>saveViewRule(saved,all,impact.rule,impact.token),'Rule saved').then(ok=>{if(ok)setRule(null);})}>Apply rule</button>
   </div>}</form>}
  </section>
  {(data.categoryAiEnabled||pending.length>0)&&<section className="cv-section">
   <div className="cv-header"><h3><Sparkles size={17} aria-hidden="true"/>AI suggestions {pending.length>0&&'· '+pending.length}</h3>
    {data.categoryAiEnabled&&<button type="button" disabled={busy} onClick={analyze}>Analyze {data.year} transactions</button>}</div>
   <p>AI uses normalized merchant names and categories. A suggestion becomes an assignment when you approve it.</p>
   {pending.length>0&&<><button type="button" onClick={()=>setReview(!review)} aria-expanded={review}>{review?'Hide suggestions':'Review suggestions'}</button>
    {review&&<><div className="cv-controls">
     <button type="button" className="primary" disabled={busy} onClick={()=>void change((saved,all)=>reviewViewSuggestions(saved,pending.slice(0,30).map(row=>row.event.id),true,all),'Suggestions applied')}>
      Approve {Math.min(30,pending.length)} shown</button></div><ul className="cv-list">{pending.slice(0,30).map(row=><li key={row.event.id}>
     <span><strong>{row.suggestion?.merchant} → {view.groups.find(group=>group.id===row.suggestion?.groupId)?.name}</strong>
      <small>{row.day} · {row.suggestion?.reason}</small></span><div className="cv-controls">
      <button type="button" disabled={busy} onClick={()=>void change((saved,all)=>reviewViewSuggestions(saved,[row.event.id],true,all),'Suggestion applied')}>Approve</button>
      <button type="button" disabled={busy} onClick={()=>void change((saved,all)=>reviewViewSuggestions(saved,[row.event.id],false,all),'Suggestion dismissed')}>Dismiss</button></div></li>)}</ul></>}</>}
  </section>}
 </>;
}

function RuleValue({data,rule,edit}:{data:Data;rule:Rule;edit:(rule:Rule)=>void}){
 const options=rule.field==='account'?data.accounts.map(item=>[item.account,displayAccount(item.account,data)]):
  rule.field==='category'?[...new Set([...data.spendingCategories,...data.incomeCategories])].sort().map(item=>[item,item]):
  rule.field==='type'?[['EXPENSE','Purchase'],['REFUND','Refund'],['INCOME','Income'],['DIVIDEND','Dividend'],['CASHBACK','Cashback']]:null;
 return <label>Match value{options?<select value={rule.value} onChange={event=>edit({...rule,value:event.target.value})}>
  <option value="">Choose a value</option>{options.map(([value,label])=><option value={value} key={value}>{label}</option>)}</select>
  :<input value={rule.value} maxLength={160} placeholder={rule.field==='merchant'?'Merchant name':'Reference text'} onChange={event=>edit({...rule,value:event.target.value})}/>}</label>;
}

function TransactionRow({row,view,data,history,busy,checked,check,change,openEvent,draftRule}:{row:Item;view:CustomView;data:Data;history:ViewTransaction[];
 busy:boolean;checked:boolean;check:(on:boolean)=>void;change:Change;openEvent:(id:string)=>void;draftRule:(groupId:string)=>void}){
 const [editing,setEditing]=useState(false);
 const [chosen,setChosen]=useState('');
 const [split,setSplit]=useState(false);
 const [splitMode,setSplitMode]=useState<'percent'|'amount'>('percent');
 const [percent,setPercent]=useState<Record<string,string>>({});
 const [purchase,setPurchase]=useState('');
 const [refundSearch,setRefundSearch]=useState('');
 const id=row.event.id;
 const matches=row.event.kind==='REFUND'&&editing?refundPurchases(view,row,history):[];
 const linked=view.refunds.find(item=>item.refundId===id)?.purchaseId;
 const displayed=matches.filter(item=>item.event.description.toLowerCase().includes(refundSearch.toLowerCase())).slice(0,50);
 const values=view.groups.flatMap(group=>{
  const value=percent[group.id]?.trim()??'';
  if(!/^\d+(?:\.\d{1,2})?$/u.test(value)||!D(value).gt(0))return [];
  const units=D(value).mul(100).toFixed(0);
  return [splitMode==='amount'?{groupId:group.id,basisPoints:0,amountCents:units}:{groupId:group.id,basisPoints:Number(units)}];
 });
 const sum=values.reduce((total,item)=>total.plus(item.amountCents??item.basisPoints),D(0));
 const validFields=view.groups.every(group=>!percent[group.id]||/^\d+(?:\.\d{1,2})?$/u.test(percent[group.id]));
 const splitValid=values.length>=2&&validFields&&(splitMode==='amount'?row.amount!==null&&sum.eq(D(row.amount).mul(100).abs().round()):sum.eq(10000));
 const save=(parts:Parameters<typeof assignCustomView>[2])=>void change((saved,all)=>assignCustomView(saved,[id],parts,all),'Assignment updated').then(ok=>{if(ok)setEditing(false);});
 return <article className="cv-row">
  <div className="cv-row-main">
   <input type="checkbox" checked={checked} aria-label={'Select '+row.event.description} onChange={event=>check(event.target.checked)}/>
   <div className="cv-transaction"><button type="button" className="table-link" onClick={()=>openEvent(id)}>{row.event.description}</button>
    <small>{row.day} · {displayAccount(row.event.account,data)} · {row.category}</small></div>
   <div className="cv-shares">{row.shares.map(item=><small key={item.id}>{item.name}{row.shares.length>1?' · '+money(item.amount):''}</small>)}<small>{row.reason==='Unassigned'?'':row.reason}</small></div>
   <strong className="cv-amount">{money(row.amount)}</strong>
   <button type="button" aria-expanded={editing} onClick={()=>{
    setEditing(!editing);setChosen(row.shares[0]?.id??'');setPurchase(linked??'');
    setSplit(row.shares.length>1);
    const parts=view.assignments.find(item=>item.eventId===id)?.parts??[];
    setSplitMode(parts.some(item=>item.amountCents)?'amount':'percent');
    setPercent(Object.fromEntries(parts.map(item=>[item.groupId,item.amountCents?D(item.amountCents).div(100).toFixed(2):String(item.basisPoints/100)])));
   }}>{editing?'Close':'Group'}<ArrowDown size={14} aria-hidden="true"/></button>
  </div>
  {editing&&<div className="cv-row-editor"><div className="cv-controls"><label>Assign to<select value={chosen} onChange={event=>setChosen(event.target.value)}>
   <option value="">Choose a group</option>{view.groups.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
   <button type="button" disabled={busy||!chosen} onClick={()=>save([{groupId:chosen,basisPoints:10000}])}>Assign</button>
   {view.groups.length>1&&<button type="button" onClick={()=>setSplit(!split)} aria-expanded={split}>Split cost</button>}
   {row.reason==='Manual'&&<button type="button" disabled={busy} onClick={()=>save(null)}>Clear assignment</button>}
   {chosen&&row.merchant.length>=2&&<button type="button" disabled={busy} onClick={()=>draftRule(chosen)}>Draft merchant rule</button>}</div>
   {split&&<div><div className="cv-controls"><label>Split by<select value={splitMode} onChange={event=>{
    setSplitMode(event.target.value as typeof splitMode);setPercent({});
   }}><option value="percent">Percentage</option><option value="amount" disabled={row.amount===null}>EUR amount</option></select></label>
    {view.groups.map(item=><label key={item.id}>{item.name} {splitMode==='percent'?'%':'EUR'}<input type="number" min="0"
     max={splitMode==='percent'?'100':undefined} step="0.01" value={percent[item.id]??''}
     onChange={event=>setPercent({...percent,[item.id]:event.target.value})}/></label>)}</div>
    <button type="button" disabled={busy||!splitValid} onClick={()=>save(values)}>Save split</button>
    <small>{splitMode==='percent'?'Split percentages must add up to 100%.':'Split amounts must add up to '+money(D(row.amount??0).abs().toFixed(2))+'.'}</small></div>}
   {row.event.kind==='REFUND'&&<div className="cv-controls"><label>Search earlier purchases<input type="search" value={refundSearch} onChange={event=>setRefundSearch(event.target.value)}/></label>
    <label>Original purchase<select value={purchase} onChange={event=>setPurchase(event.target.value)}>
     <option value="">No linked purchase</option>
     {purchase&&!displayed.some(item=>item.event.id===purchase)&&<option value={purchase}>{matches.find(item=>item.event.id===purchase)?.event.description??'Previously linked purchase'}</option>}
     {displayed.map(item=><option key={item.event.id} value={item.event.id}>{item.day} · {item.event.description}</option>)}</select></label>
    <button type="button" disabled={busy||purchase===(linked??'')} onClick={()=>void change((saved,all)=>linkCustomRefund(saved,id,purchase,all),'Refund link updated')}>Save refund link</button></div>}
  </div>}
 </article>;
}
