'use client';
import {matchReasons} from '@/lib/transfer-evidence';
import {GhostfolioComparison} from './ghostfolio';
import {useEffect,useState,useMemo,useRef, type MouseEvent, type ReactNode} from 'react';
import {LayoutDashboard,Wallet,ArrowLeftRight,ReceiptText,Landmark,Upload,Settings,Search,Plus,Download,RefreshCw,Check,AlertCircle,X,ChevronRight,LogOut,FileText,Coins,MoreHorizontal,ChartNoAxesCombined} from 'lucide-react';
import Balance from './balance';
import {CustomViews} from './custom-views';
import {analyzeCustomView} from '@/lib/custom-views-client';
import {OverviewHome,ReportsHome,SpendingHome} from './workspace-home';
import {taxDate} from '@/lib/money';
import {accountName} from '@/lib/catalog';
import {TransferReview} from './transfer-review';
import {CategoryIcon,categoryColor} from './category-icon';
import {TransactionAccount} from './transaction-account';
import {AssetLabel,useAssetLookup} from './asset-label';
import {Holdings} from './holdings';
import McpSettings from './mcp-settings';
import {useMarketSync} from '@/lib/market-sync';
import {Evolution} from './evolution';
import {Portfolio} from './portfolio';
import {Accounts,CashBalanceForm,CategorySettings,DailyEntry} from './management';
import {ReviewQueue} from './review';
import {CategoryReview,type CategoryConfirmation} from './category-review';
import {analyzeCategories,generateCategoryAlias} from '@/lib/category-ai-client';
import {analyzeTaxReviews} from '@/lib/tax-review-ai-client';
import {analyzeTransferGroups} from '@/lib/transfer-review-ai-client';
import {dashboardState} from '@/lib/dashboard-state';
import {previewImport, state} from '@/lib/vault-workspace';
import {statementInputFor,StatementMappingRequired} from '@/lib/statement-profiles';
import {StatementProfiles,type MappingFile} from './statement-profiles';
import {createExport, workspaceActions} from '@/lib/vault-operations';
import {importOutcome,previewRule,reconcileAccountValues,rulePreviewPaths,savePreviewedRule,taxEvidence,type RuleImpact} from '@/lib/workspace-insights';
import {AccountReconciliation,ImportReceipt,RuleImpactPreview,TaxEvidencePanel} from './workspace-insights';
import type {ClientVault} from '@/lib/vault-client';

type Data=Awaited<ReturnType<typeof state>>;
const money=(value:string|number|null|undefined)=>value===null||value===undefined?'—':new Intl.NumberFormat('en-IE',{style:'currency',currency:'EUR'}).format(Number(value));
const quantity=(value:string)=>new Intl.NumberFormat('en',{maximumFractionDigits:8}).format(Number(value));
const nice=(s:string)=>s.toLowerCase().replace(/_/g,' ').replace(/^./,s=>s.toUpperCase());
const navigation = [
 {id:'overview',label:'Overview',icon:LayoutDashboard},
 {id:'expenses',label:'Spending',icon:ReceiptText},
 {id:'accounts',label:'Accounts',icon:Wallet},
 {id:'transactions',label:'Transactions',icon:ArrowLeftRight},
 {id:'assets',label:'Portfolio',icon:Coins},
 {id:'reports',label:'Reports',icon:ChartNoAxesCombined},
 {id:'taxes',label:'Latvian taxes',icon:Landmark},
 {id:'imports',label:'Imports',icon:Upload},
 {id:'review',label:'Needs review',icon:AlertCircle},
 {id:'settings',label:'Settings',icon:Settings}
];
const mobileIds = ['expenses','accounts','assets'];
const yearViews = ['transactions','reports','taxes','review'];
const descriptions:Record<string,string> = {
 accounts:'Balances, statements and account settings.',
 assets:'Market value, contributions and holding activity.',
 transactions:'Search transactions and inspect their source records.',
 reports:'Compare spending and income or download ledger reports.',
 taxes:'Review your figures and prepare Latvian tax exports.',
 imports:'Upload statements, review what was found and confirm.',
 review:'Resolve incomplete records and document your decisions.'
};
function workspaceView() {
 const view=location.hash.slice(1);
 if(navigation.some(item=>item.id===view))return view;
 const preferred=localStorage.getItem('korss-start');
 if(preferred==='expenses'||preferred==='overview')return preferred;
 return matchMedia('(max-width: 850px)').matches?'expenses':'overview';
}
function WorkspaceDialog({label,children,close,kind}:{label:string;children:ReactNode;close:()=>void;kind:string}) {
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{
  const dialog=ref.current;
  const trigger=document.activeElement instanceof HTMLElement?document.activeElement:null;
  dialog?.showModal();
  return ()=>{dialog?.close();if(trigger?.isConnected)trigger.focus();};
 },[]);
 return <dialog ref={ref} className={'workspace-dialog '+kind} aria-label={label}
  onCancel={event=>{event.preventDefault();close();}} onClick={event=>{if(event.target===event.currentTarget)close();}}>
  <section className="dialog-content">
   <button type="button" className="close" aria-label="Close" onClick={close}><X size={20}/></button>
   {children}
  </section>
 </dialog>;
}
function Stat({label,value,detail,accent=false}:{label:string;value:string;detail:string;accent?:boolean}){return <div className={'stat '+(accent?'accent':'')}><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>;}
function Empty({children}:{children:ReactNode}){return <div className="empty"><FileText size={28}/><p>{children}</p></div>;}
export default function Workspace({vault}:{vault:ClientVault}){
 const api=workspaceActions(vault);
 const today=taxDate(new Date().toISOString());
 const [period,setPeriod]=useState(today.slice(0,7));
 const [spendingAccount,setSpendingAccount]=useState('');
 const [startPage,setStartPage]=useState(()=>localStorage.getItem('korss-start')??'');
 const [tab,setTab]=useState(workspaceView),[year,setYear]=useState(Number(today.slice(0,4))),[data,setData]=useState<Data|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(''),[search,setSearch]=useState(''),[page,setPage]=useState(0),[menu,setMenu]=useState(false);
 const dark=data?.theme==='dark';
 const dataYear=tab==='expenses'?Number(period.slice(0,4)):yearViews.includes(tab)?year:Number(today.slice(0,4));
 const activeDataYear=useRef(dataYear);
 const [transactionAccount,setTransactionAccount]=useState('');
 const [transactionSort,setTransactionSort]=useState<'newest'|'oldest'|'amount'>('newest');
 const [taxSection,setTaxSection]=useState('readiness');
 const [importAccount,setImportAccount]=useState('');
 const [uploadErrors,setUploadErrors]=useState<string[]>([]);
 const [importReceipt,setImportReceipt]=useState<ReturnType<typeof importOutcome>|null>(null);
 const [ruleChange,setRuleChange]=useState<{route:string;input:unknown;year:number;impact:RuleImpact}|null>(null);
 const [comparison,setComparison]=useState<ReturnType<typeof reconcileAccountValues>|null>(null);
 const [eventEvidence,setEventEvidence]=useState<{id:string;value:ReturnType<typeof taxEvidence>}|null>(null);
 const [categoryProgress,setCategoryProgress]=useState<{done:number;total:number}|null>(null);
 const [taxAiProgress,setTaxAiProgress]=useState<{done:number;total:number}|null>(null);
 const [transferAiProgress,setTransferAiProgress]=useState<{done:number;total:number}|null>(null);
 const [mappingFiles,setMappingFiles]=useState<MappingFile[]>([]);
 const [portfolioAccount,setPortfolioAccount]=useState('');
 const [portfolioRange,setPortfolioRange]=useState<number|'all'>(90);
 const visibleHoldings=data?.holdings.filter(h=>!portfolioAccount||h.account===portfolioAccount)||[];
 const [entryCategory,setEntryCategory]=useState('');
 const [entryAccount,setEntryAccount]=useState('');
 const [modal,setModal]=useState<{type:string;id:string}|null>(null),[preview,setPreview]=useState<{id:string;filename:string;preview:Record<string,unknown>;status:string}[]>([]),[scope,setScope]=useState('main'),[quarter,setQuarter]=useState('');
 const load=async()=>{
  const requestedYear=activeDataYear.current;
  const next=await vault.read(workspace=>dashboardState(workspace,requestedYear,vault.signal));
  if(activeDataYear.current===requestedYear)setData(next);
 };
 const lookup=useAssetLookup(vault,data,tab==='assets'||tab==='transactions'||tab==='taxes');
 const marketStatus=useMarketSync(vault,data,tab==='assets'||tab==='overview'||data?.backgroundMarketPrices===true,load,tab==='assets'&&portfolioRange==='all');
 useEffect(()=>{
  const restore=()=>{setTab(workspaceView());setMenu(false);setModal(null);};
  window.addEventListener('popstate',restore);
  window.addEventListener('hashchange',restore);
  return ()=>{window.removeEventListener('popstate',restore);window.removeEventListener('hashchange',restore);};
 },[]);
 useEffect(()=>{
  let active=true;
  activeDataYear.current=dataYear;
  vault.read(workspace=>dashboardState(workspace,dataYear,vault.signal)).then(async next=>{const loaded=await next;if(active)setData(loaded);})
   .catch(error=>{if(active)setError(error.message);});
  return ()=>{active=false;};
 },[vault,dataYear]);
 const pageKey=JSON.stringify([year,transactionAccount,transactionSort]);
 const [lastPageKey,setLastPageKey]=useState(pageKey);
 if(lastPageKey!==pageKey){setLastPageKey(pageKey);setPage(0);}
 useEffect(()=>{if(!message)return;const timer=setTimeout(()=>setMessage(''),5000);return()=>clearTimeout(timer);},[message]);
 async function action(work:()=>Promise<unknown>,success='Saved'){
  setBusy(true);setError('');setMessage('');
  try{
   const result=await work();
   await load();
   if(result&&typeof result==='object'&&'added' in result&&'duplicates' in result){
    setMessage(`Imported ${result.added} source rows · ${result.duplicates} duplicates skipped`+('fxUnavailable' in result&&result.fxUnavailable?' · Historical FX unavailable. Retry from Portfolio.':''));
   }else if(result&&typeof result==='object'&&'saved' in result&&'remaining' in result){
    setMessage(`${result.saved} exchange rates added · ${result.remaining} still unavailable`);
   }else setMessage(success);
   return true;
  }catch(error){setError((error as Error).message);return false;}
  finally{setBusy(false);}
 }
 async function confirmImports(ids:string[]){
  const result=await api('imports/commit',{ids});
  setPreview(previous=>previous.filter(item=>!ids.includes(item.id)));
  const [fx]=await Promise.allSettled([api('fx/sync?all=1&year='+year,{})]);
  const receipt=await vault.read(async workspace=>{
    await dashboardState(workspace,dataYear,vault.signal);
    return importOutcome(workspace,ids,dataYear);
  });
  setImportReceipt(receipt);
  const automatic=await vault.read(workspace=>workspace.categoryAiEnabled?(workspace.customViews??[]).filter(view=>view.autoAi).map(view=>view.id):[]);
  if(automatic.length)void (async()=>{
   let failed=false,suggested=0,reviewed=0;
   for(const id of automatic){
    try{const result=await analyzeCustomView(vault,id,dataYear,ids);suggested+=result.suggested;reviewed+=result.reviewed;}catch{failed=true;}
   }
   await load();
   if(failed)setError('Custom view analysis paused. Completed batches were saved. Resume in Reports.');
   else setMessage('Custom views · '+suggested+' suggested · '+(reviewed-suggested)+' reviewed without a suggestion');
  })().catch(()=>setError('Custom view suggestions could not be refreshed.'));
  return {...result,fxUnavailable:fx.status==='rejected'};
 }
 async function showRulePreview(route:string,input:unknown){
  setBusy(true);setError('');setMessage('');
  try{
   const year=dataYear;
   const impact=await previewRule(vault,route,input,year);
   setRuleChange({route,input,year,impact});
  }catch(error){setError((error as Error).message);}
  finally{setBusy(false);}
  return false;
 }
 function saveWithPreview(route:string,input:unknown,success='Saved'){
  return rulePreviewPaths.has(route.split('?')[0])?showRulePreview(route,input):action(()=>api(route,input),success);
 }
 async function showComparison(initial=''){
  setBusy(true);setError('');
  try {
   setComparison(await vault.read(workspace=>reconcileAccountValues(workspace,dataYear)));
   setModal({type:'reconciliation',id:initial});
  }catch(error){setError((error as Error).message);}
  finally{setBusy(false);}
 }
 async function runCategoryAnalysis(retry=false){
  try{
   await action(async()=>{
    try { await analyzeCategories(vault,dataYear,(done,total)=>setCategoryProgress({done,total}),retry); }
    catch(error){await load();throw error;}
   },'AI analysis complete. Any unmatched entries remain in Category confirmations.');
  }finally{setCategoryProgress(null);}
 }
 async function runTransferAnalysis(){
  try{
   await action(async()=>{
    try { await analyzeTransferGroups(vault,year,(done,total)=>setTransferAiProgress({done,total})); }
    catch(error){await load();throw error;}
   },'Transfer analysis complete');
  }finally{setTransferAiProgress(null);}
 }
 async function runTaxAnalysis(){
  try{
   await action(async()=>{
    try { await analyzeTaxReviews(vault,year,(done,total)=>setTaxAiProgress({done,total})); }
    catch(error){await load();throw error;}
   },'Tax AI analysis complete');
  }finally{setTaxAiProgress(null);}
 }
 function confirmCategory(input:CategoryConfirmation){
  if(input.transfer){
   const event=data?.events.find(item=>item.id===input.eventId);
   const transferYear=event?taxDate(event.date).slice(0,4):dataYear;
   const route='category/transfer?year='+transferYear;
   const choice={eventId:input.eventId,matching:input.learn,...(input.peerId?{peerId:input.peerId}:input.account?{account:input.account}:{})};
   return input.learn?showRulePreview(route,choice):action(()=>api(route,choice),'Marked as transfer');
  }
  if(input.learn&&data){
   return generateCategoryAlias(vault,data,input.eventId,input.category??input.newCategory??'').catch(()=>null)
    .then(alias=>showRulePreview('category/confirm?year='+dataYear,{...input,alias}));
  }
  return action(async()=>{
   const name=input.category??input.newCategory??'';
   const alias=input.learn&&data?await generateCategoryAlias(vault,data,input.eventId,name).catch(()=>null):null;
   return api('category/confirm?year='+dataYear,{...input,alias});
  },'Category confirmed');
 }
 const accountLabels=useMemo(()=>new Map(data?.accounts.map(account=>[account.account,account.displayName||accountName(account.account)])),[data]);
 const labelAccount=(id:string)=>accountLabels.get(id)||accountName(id);
 const categories=useMemo(()=>new Map([...data?.expenses.rows??[],...data?.income.rows??[]].map(row=>[row.eventId,row.category])),[data]);
 const events=useMemo(()=>data?.events.filter(event=>{
  const route=data.transfers[event.id];
  if(!taxDate(event.date).startsWith(String(year))||transactionAccount&&event.account!==transactionAccount&&route?.from!==transactionAccount&&route?.to!==transactionAccount)return false;
  const accounts=[event.account,route?.from,route?.to].filter((id):id is string=>!!id).flatMap(id=>[id,accountLabels.get(id)??accountName(id)]);
  const category=route?'Transfer':categories.get(event.id)??nice(event.kind);
  return [event.description,event.symbol,event.kind,category,...accounts].join(' ').toLowerCase().includes(search.trim().toLowerCase());
 }).sort((a,b)=>transactionSort==='amount'?Math.abs(Number(b.valueEur??0))-Math.abs(Number(a.valueEur??0)):
  transactionSort==='oldest'?a.date.localeCompare(b.date):b.date.localeCompare(a.date))||[],[data,year,search,transactionAccount,transactionSort,accountLabels,categories]);
 const navTo=(id:string)=>{
  if(tab!==id||location.hash!=='#'+id)history.pushState(null,'','#'+id);
  setTab(id);setMenu(false);setModal(null);
 };
 const navigateLink=(event:MouseEvent<HTMLAnchorElement>,id:string)=>{
  if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  event.preventDefault();navTo(id);
 };
 const entry=(kind:string,account='',category='')=>{
  setEntryAccount(account);setEntryCategory(category);setModal({type:'daily',id:kind});
 };
 const openEvent=(id:string)=>setModal({type:'event',id});
 const activeNav=navigation.find(item=>item.id===tab);
 const navItem=(item:typeof navigation[number])=><a key={item.id} href={'#'+item.id} onClick={event=>navigateLink(event,item.id)}
  aria-current={tab===item.id?'page':undefined}><item.icon size={19} aria-hidden="true"/><span>{item.label}</span>
  {item.id==='review'&&data&&!!(data.groups.length+data.pendingCategories.length+data.aiReviewedCategories.length+data.transferGroups.length)&&<b aria-hidden="true">{data.groups.length+data.pendingCategories.length+data.aiReviewedCategories.length+data.transferGroups.length}</b>}</a>;
 async function upload(files:File[]){
  if(!files.length)return;
  setUploadErrors([]);
  if(files.length>30){setError('Choose up to 30 statements at a time.');return;}
  const accountScope=importAccount||scope.trim();
  if(!/^[a-zA-Z0-9_-]{1,40}$/.test(accountScope)){setError('Use up to 40 letters, numbers, underscores or hyphens in the account label.');return;}
  setBusy(true);setError('');setMessage('');
  const errors:string[]=[];
  const toMap:MappingFile[]=[];
  try {
   const results=await vault.update(async workspace=>{
    const found:typeof preview=[];
    for(const file of Array.from(files)){
     let bytes:Uint8Array|undefined;
     try{
      if(file.size>15*1024*1024)throw Error('Maximum upload size is 15 MB.');
      bytes=new Uint8Array(await file.arrayBuffer());
      const value=previewImport(workspace,file.name,bytes,accountScope,found.map(item=>item.id));
      if(!found.some(item=>item.id===value.id))found.push({...value,filename:file.name});
     }catch(error){
      if(bytes&&(error instanceof StatementMappingRequired||statementInputFor(file.name,bytes)))toMap.push({filename:file.name,bytes,scope:accountScope,reason:(error as Error).message});
      else errors.push(file.name+': '+(error as Error).message);
     }
    }
    return found;
   });
   setPreview(previous=>[...previous.filter(item=>!results.some(result=>result.id===item.id)),...results]);
   setMappingFiles(previous=>[...previous,...toMap]);
   const count=results.filter(item=>item.status==='preview').length;
   if(count)setMessage(count===1?'1 statement ready to confirm':`${count} statements ready to confirm`);
   await load();
   setUploadErrors(errors);
  }catch(error){setError((error as Error).message);}
  finally{setBusy(false);}
 }
 async function download(path:string){
  setError('');
  try{
   const {text,name,type}=await vault.read(workspace=>createExport(workspace,path,year,quarter?Number(quarter):null));
   if(path==='export/evidence'){
     const evidence=JSON.parse(text);
     if(!window.confirm('Download evidence for '+year+'? Includes '+evidence.events.length+' events, '+evidence.files.length+' source file references and '+evidence.decisions.length+' review decisions, including relevant earlier instrument history.'))return;
   }
   const url=URL.createObjectURL(new Blob([text],{type:type+'; charset=utf-8'}));
   const link=document.createElement('a');
   link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(error){setError((error as Error).message);}
 }
 const modalEvent=modal&&data?.events.find(e=>e.id===modal.id);
 const evidenceEventId=modal?.type==='event'?modal.id:null;
 useEffect(()=>{
  if(!evidenceEventId)return;
  let active=true;
  vault.read(workspace=>taxEvidence(workspace,evidenceEventId,dataYear)).then(value=>{
   if(active)setEventEvidence({id:evidenceEventId,value});
  }).catch(()=>{if(active)setEventEvidence({id:evidenceEventId,value:null});});
  return ()=>{active=false;};
 },[vault,evidenceEventId,dataYear]);
 const transferPeer=modalEvent?.transfer;
 return <div className="app-shell" data-theme={dark?'dark':'light'}>
  <a className="skip-link" href="#workspace-main" onClick={event=>{event.preventDefault();document.getElementById('workspace-main')?.focus();}}>Skip to content</a>
  <aside className="workspace-sidebar"><a className="brand" href="#overview" onClick={event=>navigateLink(event,'overview')}><span className="brand-mark" aria-hidden="true"/>Korss Ledger</a>
   <nav aria-label="Workspace">{navigation.slice(0,5).map(navItem)}<hr/>{navigation.slice(5,7).map(navItem)}<hr/>{navigation.slice(7).map(navItem)}</nav>
   <div className="sidebar-bottom"><span className="country">LV</span><div>Latvia<small>EUR · Europe/Riga</small></div></div>
   <button className="signout" onClick={()=>void vault.signOut().catch(()=>undefined)}><LogOut size={15}/>Sign out</button>
  </aside>
  <div className="main">
   <header className="workspace-header"><a className="mobile-brand" href="#overview" onClick={event=>navigateLink(event,'overview')}><span className="brand-mark" aria-hidden="true"/>Korss Ledger</a>
    <div className="breadcrumb">Workspace <ChevronRight size={14}/><strong>{activeNav?.label}</strong></div>
    <div className="header-actions"><a className="header-settings" href="#settings" onClick={event=>navigateLink(event,'settings')} aria-label="Settings"><Settings size={19}/></a></div>
   </header>
   <main id="workspace-main" tabIndex={-1}>
   {error&&!modal&&<div role="alert" className="notice error"><AlertCircle size={18}/>{error}<button onClick={()=>setError('')} aria-label="Dismiss"><X size={15}/></button></div>}
   {message&&<div role="status" className="notice success toast"><Check size={18}/>{message}<button onClick={()=>setMessage('')} aria-label="Dismiss"><X size={15}/></button></div>}
   <div className="page-heading workspace-heading">
    <div><h1>{activeNav?.label}</h1>{descriptions[tab]&&<p>{descriptions[tab]}</p>}</div>
    {tab!=='transactions'&&yearViews.includes(tab)&&<label className="period-control">{tab==='taxes'?'Tax year':'Year'}<select value={year} onChange={event=>setYear(Number(event.target.value))}>
     {[...new Set([...(data?.years||[]),year,Number(today.slice(0,4))])].sort((a,b)=>b-a).map(value=><option key={value}>{value}</option>)}
    </select></label>}
    {tab==='overview'&&<div className="heading-actions"><button onClick={()=>entry('Expense')} disabled={!data}>Add expense</button><button className="primary" onClick={()=>navTo('imports')}>Import statements</button></div>}
    {tab==='assets'&&<button className="primary" onClick={()=>setModal({type:'manual',id:''})}>Add holding</button>}
    {tab==='transactions'&&<button className="primary" onClick={()=>entry('Expense')} disabled={!data}>Add entry</button>}
   </div>
 {tab==='transactions'&&
 <section className="panel transaction-filters" aria-label="Transaction filters">
  <div className="transaction-filter-grid">
   <label>Search<span className="transaction-search-field"><Search size={17} aria-hidden="true"/><input type="search" aria-label="Search transactions"
    placeholder="Asset, merchant or transaction" value={search} onChange={event=>{setSearch(event.target.value);setPage(0);}}/></span></label>
   <label>Year<select value={year} onChange={event=>setYear(Number(event.target.value))}>
    {[...new Set([...(data?.years??[]),year,Number(today.slice(0,4))])].sort((a,b)=>b-a).map(value=><option key={value}>{value}</option>)}
   </select></label>
   <label>Account<select aria-label="Transaction account" value={transactionAccount} onChange={event=>setTransactionAccount(event.target.value)}>
    <option value="">All accounts</option>{(data?.accounts??[]).map(account=><option key={account.account} value={account.account}>{account.displayName||accountName(account.account)}</option>)}
   </select></label>
   <label>Sort by<select aria-label="Sort transactions" value={transactionSort} onChange={event=>setTransactionSort(event.target.value as typeof transactionSort)}>
    <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="amount">Largest amount</option>
   </select></label>
  </div>
  <p className="transaction-result-count" role="status">{data?events.length.toLocaleString('en-IE')+' '+(events.length===1?'transaction':'transactions'):'Loading transactions…'}</p>
 </section>}
   {!data||data.year!==dataYear?<Empty>{!error?'Loading your workspace…':'Your workspace could not be loaded. Reload to try again.'}</Empty>:<>
   {tab==='overview'&&<>
    <OverviewHome inspect={selected=>{setPeriod(selected);setSpendingAccount('');navTo('expenses');}} data={data} today={today} navigate={navTo} addCash={()=>setModal({type:'cash-balance',id:''})}/>
    <details className="panel overview-details"><summary>Account balances and cash-flow detail</summary>
     <Balance detailOnly key={data.year} editBalance={account=>setModal({type:'cash-balance',id:account})} entry={entry}
      data={data} navigate={navTo} openEvent={openEvent}/>
    </details>
   </>}
   {tab==='expenses'&&<SpendingHome data={data} period={period} setPeriod={setPeriod} account={spendingAccount} setAccount={setSpendingAccount} openEvent={openEvent} entry={entry}
    changeCategory={(eventId,category)=>void confirmCategory({eventId,category,learn:true})}/>}
   {tab==='reports'&&<><GhostfolioComparison data={data}/><CustomViews data={data} vault={vault} openEvent={openEvent} reload={load}/><ReportsHome data={data} download={path=>void download(path)} navigate={navTo}/></>}
 {tab==='accounts'&&<Accounts data={data} busy={busy} openImports={()=>navTo('imports')} compare={()=>void showComparison()} save={(path,body)=>action(()=>api(path,body))}/>}
 {tab==='assets'&&<><div className="toolbar"><button type="button" disabled={busy} onClick={()=>void showComparison(portfolioAccount)}>Compare account values</button></div>{marketStatus&&<p role="status">{marketStatus}</p>}<Evolution vault={vault} data={data} account={portfolioAccount} setAccount={setPortfolioAccount} range={portfolioRange} setRange={setPortfolioRange} lookup={lookup} openEvent={id=>setModal({type:'event',id})} edit={id=>setModal({type:'asset',id})}/><Portfolio data={data} lookup={lookup} account={portfolioAccount} setAccount={setPortfolioAccount} openEvent={id=>setModal({type:'event',id})} edit={id=>setModal({type:'asset',id})}/><section className="panel"><div className="panel-title"><h2>Holdings</h2></div><p>Statement execution prices are dated estimates. Add newer holding prices here or save a dated provider balance under Accounts.</p><button disabled={busy} onClick={()=>action(()=>api('fx/sync?all=1&year='+year,{}),'Historical FX updated')}>Load historical FX for statement prices</button> {data.snapshotDifferences.filter(item=>!portfolioAccount||portfolioAccount===item.account).map(item=><p className="notice" key={[item.account,item.asset,item.day].join('|')}>{item.day} · {item.asset} · Statement quantity {item.reported}, reconstructed {item.computed}. Using statement balance.</p>)}<Holdings rows={visibleHoldings} lookup={lookup} accounts={data.accounts} onEdit={id=>setModal({type:'asset',id})}/></section></>}
 {tab==='transactions'&&<>
 <section className="panel table-wrap"><table className="responsive-records">
 <thead><tr><th>Date</th><th>Transaction</th><th>Account</th><th>Category</th><th>Asset</th><th>Quantity</th><th>Amount</th><th>Status</th></tr></thead>
 <tbody>{events.slice(page*50,page*50+50).map(event=>{
   const route=data.transfers[event.id];
   const category=route?'Transfer':categories.get(event.id)??nice(event.kind);
   return <tr key={event.id}><td data-label="Date">{taxDate(event.date)}</td>
    <td data-label="Transaction"><button className="table-link" onClick={()=>openEvent(event.id)}>{event.description}</button></td>
    <td data-label="Account"><TransactionAccount account={event.account} route={route} label={labelAccount}/></td>
    <td data-label="Category"><span className="category-label">{route?<ArrowLeftRight size={16} aria-hidden="true"/>:<CategoryIcon category={category}/>} {category}</span></td>
    <td data-label="Asset">{event.symbol?<AssetLabel assetKey={event.assetClass+':'+event.symbol} lookup={lookup}/>:<span>—</span>}</td><td data-label="Quantity">{quantity(event.quantity)}</td>
    <td data-label="Amount">{event.valueEur!==null?money(event.valueEur):event.currency+' '+quantity(event.gross)}</td>
    <td data-label="Status">{event.warnings.length?<span className="badge amber">Review</span>:<span className="badge success">Recorded</span>}</td>
   </tr>;
 })}</tbody></table>
 {!events.length&&<Empty>No matching transactions. Import a statement or choose another year.</Empty>}
 <div className="pagination"><button disabled={!page} onClick={()=>setPage(page-1)}>Previous</button>
  <span>Page {page+1} of {Math.max(1,Math.ceil(events.length/50))}</span>
  <button disabled={(page+1)*50>=events.length} onClick={()=>setPage(page+1)}>Next</button></div></section></>}
 {tab==='reports'&&<section className="panel"><div className="panel-title"><h2 className="category-label"><CategoryIcon category="Investments"/>Investment funding</h2><strong>{money(data.investmentFunding.total)}</strong></div>
 <p>Cash sent to investment accounts during {year}, grouped by the account it came from. Matched deposits and transfers count once.</p>
 {data.investmentFunding.sources.length>0?<table><thead><tr><th>Source account</th><th>Transfers</th><th>Amount sent</th></tr></thead>
 <tbody>{data.investmentFunding.sources.map(s=><tr key={s.account??'unknown-source'}><td>{s.account?(data.accounts.find(a=>a.account===s.account)?.displayName||s.account):'Source not identified'}</td><td>{s.count}</td><td>{money(s.total)}</td></tr>)}</tbody></table>:<p>No investment funding recorded for this year.</p>}
 {data.investmentFunding.missingFx>0&&<p>{data.investmentFunding.missingFx} deposits or transfers still need exchange rates.</p>}</section>}
 {tab==='reports'&&<details className="panel table-wrap"><summary>Annual spending detail</summary><div className="stats"><Stat label="Net spending" value={money(data.expenses.total)} detail={data.expenses.missingFx?`Partial total · ${data.expenses.missingFx} missing exchange rates`:"Purchases less refunds"} accent/><Stat label="Transactions" value={String(data.expenses.rows.length)} detail="Transfers and investments are excluded"/><Stat label="Monthly average" value={money(Number(data.expenses.total)/12)} detail="Across the selected calendar year"/></div><div className="category-cards">{data.expenses.categories.filter(c=>Number(c.total)!==0).map(c=><div key={c.name} data-category-color={categoryColor(c.name)}><span className="category-label"><CategoryIcon category={c.name}/>{c.name}</span><strong>{money(c.total)}</strong><div><i style={{width:Math.min(100,Number(c.total)/Math.max(1,Number(data.expenses.total))*100)+'%'}}/></div></div>)}</div><div className="toolbar"><span>Choose a category to correct a transaction. Add merchant rules in Settings.</span><button onClick={()=>download('export/expenses')}><Download size={16}/>Export CSV</button></div><section className="panel table-wrap"><table><thead><tr><th>Date</th><th>Merchant</th><th>Category</th><th>Amount</th></tr></thead><tbody>{data.expenses.rows.map(r=><tr key={r.eventId}><td>{r.date}</td><td>{r.description}</td><td><span className="category-label"><CategoryIcon category={r.category}/><select aria-label={'Category for '+r.description} value={r.category} onChange={e=>action(()=>api('category',{eventId:r.eventId,category:e.target.value}))}>{data.spendingCategories.map(c=><option key={c}>{c}</option>)}</select></span></td><td>{r.missingFx?'FX needed':money(r.amount)}</td></tr>)}</tbody></table>{!data.expenses.rows.length&&<Empty>Add an expense or import a statement to track spending.</Empty>}</section></details>}
 {tab==='reports'&&<section className="panel table-wrap"><div className="panel-title"><h2>Income by category</h2><strong>{money(data.income.total)}</strong></div>
 <div className="category-cards">{data.income.categories.map(c=><div key={c.name} data-category-color={categoryColor(c.name)}><span className="category-label"><CategoryIcon category={c.name}/>{c.name}</span><strong>{money(c.total)}</strong></div>)}</div>
 <details><summary>Income transactions</summary><table><thead><tr><th>Date</th><th>Description</th><th>Category</th><th>Amount</th></tr></thead><tbody>
 {data.income.rows.map(r=><tr key={r.eventId}><td>{r.date}</td><td>{r.description}</td><td><span className="category-label"><CategoryIcon category={r.category}/><select aria-label={'Income category for '+r.description} value={r.pendingCategory?'':r.category} onChange={e=>void confirmCategory({eventId:r.eventId,category:e.target.value,learn:true})}>{r.pendingCategory&&<option value="" disabled>Needs category</option>}{data.incomeCategories.map(c=><option key={c}>{c}</option>)}</select></span></td><td>{r.missingFx?'FX needed':money(r.amount)}</td></tr>)}</tbody></table></details></section>}
 {tab==='taxes'&&<>
 <nav className="tax-navigation" aria-label="Tax sections">{[['readiness','Readiness'],['capital','Capital gains'],['income','Income'],['exports','Exports']].map(([id,label])=>
  <button key={id} aria-pressed={taxSection===id} onClick={()=>setTaxSection(id)}>{label}</button>)}</nav>
 {taxSection==='readiness'&&<><section className="panel"><h2>Filing checks for {year}</h2>
  <p>{data.groups.length} review groups · {data.taxAiReviewed.length} suggested decisions · {data.taxAiEvidence.length} evidence requests · {data.tax.warnings.length} calculation warnings</p>
  <p>{data.tax.exportReady?'Disposal calculations available. Verify the filing period, taxpayer details and outstanding reviews before export.':'No complete disposal calculation yet. Check transactions, costs, settlement dates and exchange rates.'}</p>
  <button onClick={()=>navTo('review')}>Open review queue</button></section><div className="stats"><Stat label="Share gains / losses" value={money(data.tax.stockGain)} detail="Gross sales less attributable acquisition cost"/><Stat label="Crypto gains / losses" value={money(data.tax.cryptoGain)} detail="Fiat disposals and reviewed payments"/><Stat label="Estimated capital-gains tax" value={data.tax.lines.some(l=>l.warnings.length)?'Pending review':money(data.tax.capitalTax)} detail={`${Number(data.tax.rate)*100}% rate · ${data.tax.method} method`} accent/></div><div className="notice"><AlertCircle size={18}/><span>Estimates reflect resolved records and currently available FX. {new Set(data.tax.warnings.map(item=>item.eventId)).size} records have tax warnings. The high-income 3% surcharge and progressive tax on other income require your complete annual income. Income marked “income” uses the displayed rate as a planning estimate.</span></div><div className="toolbar"><div><button onClick={()=>navTo('review')}>Open review groups</button> <button disabled={busy} onClick={()=>action(()=>api('fx/sync?year='+year,{}),'Historical FX updated')}><RefreshCw size={16}/>Fetch historical FX</button> <button onClick={()=>setModal({type:'fx',id:''})}>Add verified rate</button></div></div></>}
 {taxSection==='exports'&&<section className="panel"><h2>Tax exports</h2><p>Drafts and supporting evidence for {year}.</p><div className="toolbar"><div><select aria-label="Export period" value={quarter} onChange={e=>setQuarter(e.target.value)}><option value="">Annual DK</option>{[1,2,3,4].map(q=><option value={q} key={q}>Quarter {q}</option>)}</select> <button onClick={()=>download('export/dk')}><Download size={16}/>DK XML draft</button> <button onClick={()=>download('export/tax')}>Workings CSV</button> <button onClick={()=>download('export/evidence')}>Evidence snapshot</button> <button onClick={()=>download('export/income')}>Income worksheet</button></div></div>
 <p>Validate the DK XML draft in VID EDS before submitting. Retain the source statements with the evidence snapshot.</p></section>}
 {taxSection==='capital'&&<><section className="panel table-wrap"><div className="panel-title"><h2>Capital gains</h2><span className="badge">DK · {year}</span></div><table><thead><tr><th>Receipt date</th><th>Asset</th><th>Proceeds</th><th>Acquisition cost</th><th>Gain / loss</th><th>Status</th></tr></thead><tbody>{data.tax.lines.map(l=><tr key={l.eventId}><td>{l.date}</td><td><button className="table-link" onClick={()=>openEvent(l.eventId)}>{l.symbol}</button><small>{nice(l.type)}</small></td><td>{money(l.proceeds)}</td><td>{money(l.cost)}</td><td className={Number(l.gain)<0?'negative':'positive'}>{money(l.gain)}</td><td><span className={'badge '+(l.warnings.length?'amber':'success')}>{l.warnings.length?'Review':'Calculated'}</span></td></tr>)}</tbody></table>{!data.tax.lines.length&&<Empty>No ordinary-account disposals in this year.</Empty>}</section><div className="quarter-grid">{data.tax.quarters.map(q=><div key={q.quarter}><strong>Q{q.quarter}</strong><span>{money(q.gain)} taxable gain</span><small>{q.quarterlyRequired?'Quarterly DK required':'Annual filing threshold applies'}</small></div>)}</div></>}
 {taxSection==='income'&&<section className="panel"><div className="panel-title"><div><h2>Dividends, rewards and other income</h2><p>Classification and exemption evidence are saved with each record.</p></div><button onClick={()=>download('export/income')}><Download size={16}/>Income worksheet</button></div><div className="income-summary"><span>{data.tax.income.length} entries</span><span>{money(data.tax.otherIncome)} marked taxable income</span><span>{money(data.tax.otherIncomeEstimate)} planning tax</span></div><div className="compact-list">{data.tax.income.slice(0,50).map(i=><button key={i.eventId} onClick={()=>setModal({type:'event',id:i.eventId})}><span><strong>{i.symbol} · {i.description}</strong><small>{i.date}</small></span><span>{money(i.gross)} <em className={'badge '+(i.state==='unresolved'?'amber':'')}>{nice(i.state)}</em></span></button>)}</div>{data.tax.income.length>50&&<p className="footnote">Showing the first 50. All entries are included in the worksheet and transaction search.</p>}</section>}
 {taxSection==='readiness'&&<>{!!data.tax.accounts.length&&<section className="panel"><h2>Registered investment accounts</h2>{data.tax.accounts.map(a=><p key={a.account}>{a.account} · taxable withdrawals {money(a.income)} · remaining contributions {money(a.remainingContribution)} · {a.valid?'Evidence recorded':'Evidence needed'}</p>)}</section>}<section className="panel"><h2>2026 crypto transition</h2><p>A separate optional declaration concerns eligible crypto held on 31 December 2026, with a 10% levy on the prescribed market value. Its filing window is 1 April–31 May 2027 and payment deadline is 23 July 2027. It is not applied in these ordinary-sale calculations. Eligibility, six-month valuation and the new crypto investment-account rules require separate assessment.</p><a href="https://www.vid.gov.lv/lv/media/36009/download" target="_blank" rel="noreferrer">Read VID transition guidance</a></section><p className="footnote">DK XML draft targets VID DokDKv6; validate it in EDS before submitting. Annual-return income is exported as a review worksheet. Check statutory deadlines and holiday adjustments in EDS. Filing remains under your control.</p></>}</>}
 {tab==='imports'&&<>
  {data.pendingCategoryYears.length>0&&<section className="panel"><div className="panel-title"><h2>Uncategorized transactions</h2>
   <button onClick={()=>{setYear(data.pendingCategoryYears[0].year);navTo('review');}}>Review categories ({data.pendingCategoryYears.reduce((sum,item)=>sum+item.count,0)})</button></div></section>}
  <section className="upload-zone">
   <div className="upload-icon"><Upload aria-hidden="true"/></div><h2>Upload statements</h2>
   <p>Upload CSV, XLS, XLSX, JSON, or a supported bank or VID XML export.</p>
   <div className="section-controls">
    <label>Statement account<select value={importAccount} onChange={event=>setImportAccount(event.target.value)}>
     <option value="">Use an account label</option>
     {[...new Set(data.imports.map(item=>item.scope))].sort().map(label=>{
      const matches=data.accounts.filter(item=>item.account.endsWith(':'+label)||item.account===label||item.account.includes(':'+label+':'));
      return <option key={label} value={label}>{matches.map(item=>item.displayName||item.account).join(', ')||label}</option>;
     })}
    </select></label>
    {!importAccount&&<label>Account label<input value={scope} onChange={event=>setScope(event.target.value)} pattern="[a-zA-Z0-9_-]+" placeholder="main"/></label>}
   </div>
   <label className="primary file-button">Choose files<input type="file" accept=".csv,.xls,.xlsx,.json,.xml,.png,.jpg,.jpeg" multiple disabled={busy} onChange={event=>{
    const files=Array.from(event.currentTarget.files??[]);event.currentTarget.value='';void upload(files);
   }}/></label>
   <small>Use the same account label for repeat exports and keep original Crypto.com filenames. Maximum 15 MB per file.</small>
   <details><summary>Supported file formats</summary><p>Upload original provider exports. Generic bank CSV requires Date, Description, Amount and Currency. Negative amounts are debits. Add Account, Reference and Kind where available.</p></details>
  </section>
  <StatementProfiles vault={vault} profiles={data.statementProfiles} file={mappingFiles[0]??null} scope={importAccount||scope.trim()} busy={busy}
   close={()=>setMappingFiles(previous=>previous.slice(1))} reload={load}
   stage={(result,filename)=>setPreview(previous=>[...previous.filter(item=>item.id!==result.id),{...result,filename}])}/>
  {uploadErrors.length>0&&<section className="panel" role="alert"><h2>Files that need attention</h2><ul>{uploadErrors.map(item=><li key={item}>{item}</li>)}</ul><p>Fix the listed files and upload them again. You can confirm the files that were recognized.</p></section>}
  {importReceipt&&<ImportReceipt result={importReceipt} navigate={(view,reviewYear)=>{
   if(reviewYear)setYear(reviewYear);
   navTo(view);
  }}/>}
  {preview.length>0&&<section className="panel">
   <div className="panel-title"><h2>Review import</h2><button className="primary" disabled={busy||preview.every(item=>item.status==='committed')}
    onClick={()=>void action(()=>confirmImports(preview.filter(item=>item.status!=='committed').map(item=>item.id)),'Statements imported')}>Confirm import</button></div>
   {preview.map(item=>{
    const detected=item.preview.detected as {accounts?:string[];assets?:string[]}|undefined;
    const warnings=Array.isArray(item.preview.warnings)?item.preview.warnings as string[]:[];
    return <article className="import-preview" key={item.id}>
     <h3>{item.filename}</h3>
     {typeof item.preview.profileName==='string'&&<small>Profile · {item.preview.profileName} · version {String(item.preview.profileVersion)}</small>}
     {item.status==='committed'?<p>Already imported</p>:item.preview.format==='eds-accounts'?
      <p>{Array.isArray(item.preview.accounts)?item.preview.accounts.length:0} VID account records found</p>:
      <dl><dt>New source rows</dt><dd>{String(item.preview.added??0)}</dd>
       <dt>Duplicates skipped</dt><dd>{String(item.preview.duplicates??0)}</dd>
       <dt>Accounts found</dt><dd>{detected?.accounts?.join(', ')||'None listed'}</dd>
       <dt>Instruments found</dt><dd>{detected?.assets?.length??0}</dd></dl>}
     {warnings.length>0&&<ul>{warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>}
     <details><summary>Technical details</summary><pre>{JSON.stringify(item.preview,null,2)}</pre></details>
    </article>;
   })}
  </section>}
  {!!data.snapshotAccounts.length&&<section className="panel"><h2>Holdings snapshots</h2>
   <p>Link a snapshot to its transaction account to use the snapshot prices without counting its positions twice.</p>
   {data.snapshotAccounts.map(item=><label key={item.account}>{item.name}
    <select value={item.target??''} disabled={busy} onChange={event=>void action(()=>api('holdings/link',{account:item.account,target:event.target.value||null}),'Holdings account updated')}>
     <option value="">Track as a separate account</option>
     {data.accounts.filter(account=>!account.account.includes(':holdings-')).map(account=><option key={account.account} value={account.account}>{account.displayName??account.account}</option>)}
    </select>
   </label>)}
  </section>}
  <section className="panel"><div className="panel-title"><h2>Statement history</h2><span>{data.statistics.rawRows} unique source rows</span></div>
   <div className="compact-list">{data.imports.map(item=><div className="import-row" key={item.id}><FileText size={22} aria-hidden="true"/>
    <div><strong>{item.filename}</strong><small>{item.format} · {item.scope} · {item.rowCount} rows · {item.status==='preview'?'Awaiting confirmation':'Imported'}</small></div>
    {item.status==='preview'&&<button disabled={busy} onClick={()=>void action(()=>confirmImports([item.id]),'Imported')}>Confirm</button>}
    {item.status==='committed'&&<button type="button" disabled={busy} onClick={()=>void action(async()=>{
     setImportReceipt(await vault.read(workspace=>importOutcome(workspace,[item.id],dataYear)));
    },'')}>View results</button>}
    <button className="danger-text" disabled={busy} onClick={()=>{if(confirm('Remove this statement and rebuild from the remaining imports?'))void action(()=>api('imports/'+item.id,undefined,'DELETE'),'Statement removed');}}>Remove</button>
   </div>)}</div>
   {!data.imports.length&&<Empty>Your imported statements will appear here.</Empty>}
  </section>
 </>}
 {tab==='review'&&<>
  {data.year===year&&<TransferReview data={data} busy={busy||!!transferAiProgress||!!taxAiProgress||!!categoryProgress}
   progress={transferAiProgress} analyze={()=>void runTransferAnalysis()} labelAccount={labelAccount} save={(path,body)=>saveWithPreview(path,body,'Transfer updated')}
   openEvent={id=>setModal({type:'event',id})}/>}
  {data.year===year&&<CategoryReview key={year} data={data} busy={busy||!!categoryProgress||!!taxAiProgress||!!transferAiProgress} confirm={confirmCategory}
   progress={categoryProgress} analyze={retry=>void runCategoryAnalysis(retry)} applyAll={exclude=>void showRulePreview(
    'category/apply-ai?year='+dataYear,{version:data.aiReviewVersion,exclude})}
   reject={eventId=>void action(()=>api('category/reject-ai?year='+dataYear,{eventId}),'Suggestion rejected')}/>}
  {data.year===year&&<ReviewQueue key={year} data={data} busy={busy||!!taxAiProgress||!!categoryProgress||!!transferAiProgress}
   progress={taxAiProgress} start={()=>void runTaxAnalysis()} openEvent={id=>setModal({type:'event',id})}
   save={(path,body)=>action(async()=>{
    try { return await api(path,body); }
    catch(error){await load();throw error;}
   },path.startsWith('review/ai-approve')?'AI-reviewed tax decisions approved':'Saved')}/>}
 </>}
 {tab==='settings'&&<>
 <section className="panel"><h2>Privacy and external access</h2>
  <p>Your private key stays in this browser. Ledger stores encrypted workspace data. While you use the dashboard, price lookups share instrument identifiers, currencies and requested dates with Ledger and market providers.</p>
  <p>Cloud AI sends selected labels, column information, evidence types or prompts through Ledger to OpenAI. Ledger receives your personal API key during these requests. MCP shares results for authorized tools with your connected assistant and asks before saving changes.</p>
  </section>
  <section className="panel"><h2>Market prices</h2>
  <label><input type="checkbox" checked={data.backgroundMarketPrices} disabled={busy}
    onChange={event=>void action(()=>api('market/background-preference',{enabled:event.target.checked}))}/> Refresh my instruments while signed out</label>
  <p>Ledger adds market identifiers and starting years to a shared price catalog. The catalog contains no account links, balances, or trades. Turning this off stops new requests from this workspace. Shared price history remains available.</p>
 </section>
 <section className="panel"><h2>Appearance</h2><div className="section-controls"><label>Theme<select value={dark?'dark':'light'} disabled={busy}
 onChange={event=>{const theme=event.target.value as 'dark'|'light';void action(()=>vault.update(workspace=>{workspace.theme=theme;}));}}><option value="light">Light</option><option value="dark">Dark</option></select></label>
 <label>Start page<select value={startPage} onChange={event=>{const value=event.target.value;setStartPage(value);if(value)localStorage.setItem('korss-start',value);else localStorage.removeItem('korss-start');}}>
 <option value="">Match this device</option><option value="expenses">Spending</option><option value="overview">Overview</option></select></label></div></section><section className="panel"><h2>Taxpayer details</h2><p>Used in XML exports and encrypted with the rest of your workspace.</p><form key={data.settings.id} className="form-grid" onSubmit={async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));await action(()=>api('settings',{...f,costMethodSince:Number(f.costMethodSince)}));}}><label>Full name<input name="name" defaultValue={data.settings.name}/></label><label>Personal code (11 digits)<input name="personalCode" pattern="[0-9]{11}" defaultValue={data.settings.personalCode}/></label><label>Email<input name="email" type="email" defaultValue={data.settings.email}/></label><label>Phone<input name="phone" defaultValue={data.settings.phone}/></label><label>Cost method<select name="costMethod" defaultValue={data.settings.costMethod}><option value="FIFO">FIFO</option><option value="AVERAGE">Weighted average</option></select></label><label>Method first used in<input name="costMethodSince" type="number" defaultValue={data.settings.costMethodSince}/></label><div><button className="primary" disabled={busy}>Save taxpayer settings</button></div></form><small>Imported Revolut sale-lot costs take precedence over reconstructed lots. Method changes require review of Latvia’s ten-year consistency rule.</small></section><section className="panel"><h2>Account tax status</h2><p>Ordinary brokerage is the default. Record a VID registration date and evidence to apply investment-account treatment.</p>{[...new Set(data.events.map(e=>e.account))].map(a=><div className="setting-row" key={a}><span>{a}<small>{data.accounts.find(p=>p.account===a)?.regime||'ordinary'}</small></span><button onClick={()=>setModal({type:'account',id:a})}>Configure</button></div>)}</section><CategorySettings data={data} save={(path,body)=>saveWithPreview(path,body)} remove={id=>action(()=>api('categories/rule/'+id,undefined,'DELETE'),'Rule removed')}/><section className="panel"><h2>Market data</h2><p>Portfolio uses dated prices from your trades when available. You can enter a newer EUR valuation. Historical FX uses a public rate table and keeps your transaction dates and currencies in the browser.</p></section><McpSettings vault={vault} onDisconnect={()=>void load().catch(e=>setError(e.message))}/></>}
 </>}
 </main></div>
 <nav className="mobile-navigation" aria-label="Main navigation">
  {mobileIds.map(id=>navItem(navigation.find(item=>item.id===id)!))}
  <button aria-expanded={menu} aria-current={mobileIds.includes(tab)?undefined:'page'} onClick={()=>setMenu(true)}><MoreHorizontal size={22} aria-hidden="true"/>More</button>
 </nav>
 {tab==='expenses'&&data&&!modal&&!menu&&<button className="primary mobile-add" onClick={()=>entry('Expense',spendingAccount)}><Plus size={19}/>Add expense</button>}
 {menu&&<WorkspaceDialog kind="more-dialog" label="More workspace views" close={()=>setMenu(false)}>
  <h2>More</h2><nav aria-label="More workspace views">{navigation.filter(item=>!mobileIds.includes(item.id)).map(navItem)}</nav>
  <button onClick={()=>void vault.signOut().catch(()=>undefined)}><LogOut size={16}/>Sign out</button>
 </WorkspaceDialog>}
 {ruleChange&&<WorkspaceDialog kind="record-dialog" label="Rule impact" close={()=>setRuleChange(null)}>
  {error&&<p className="notice error" role="alert">{error}</p>}
  <RuleImpactPreview impact={ruleChange.impact} labelAccount={labelAccount}/>
  <div className="toolbar"><button type="button" onClick={()=>setRuleChange(null)}>Cancel</button>
   <button className="primary" type="button" disabled={busy} onClick={async()=>{
    if(await action(()=>savePreviewedRule(vault,ruleChange.route,ruleChange.input,ruleChange.year,ruleChange.impact.signature),'Rule changes saved'))setRuleChange(null);
   }}>Save changes</button></div>
 </WorkspaceDialog>}
 {modal&&data&&<WorkspaceDialog kind={modal.type==='daily'?'entry-dialog':'record-dialog'} label={modal.type==='daily'?'Add transaction':modal.type==='event'?'Transaction details':modal.type==='reconciliation'?'Compare account values':'Edit record'} close={()=>setModal(null)}>
 {error&&<p className="notice error" role="alert">{error}</p>}
 {modal.type==='reconciliation'&&comparison&&<AccountReconciliation rows={comparison} initial={modal.id} openAsset={id=>setModal({type:'asset',id})}/>}
 {modal.type==='event'&&modalEvent&&<><span className="eyebrow">TRANSACTION REVIEW</span><h2>{modalEvent.description}</h2>
 {modalEvent.symbol&&<AssetLabel assetKey={modalEvent.assetClass+':'+modalEvent.symbol} lookup={lookup}/>}
 <p>{taxDate(modalEvent.date)} · <TransactionAccount account={modalEvent.account} route={data.transfers[modalEvent.id]} label={labelAccount}/></p>
 {transferPeer?.reason&&<p className="notice">{matchReasons[transferPeer.reason]}{!transferPeer.peerId&&' The matching transaction has not been linked.'}</p>}
 {transferPeer?.peerId&&<button className="text-button" onClick={()=>openEvent(transferPeer.peerId)}>Open matching transaction</button>}
 {eventEvidence?.id===modalEvent.id&&eventEvidence.value&&(modalEvent.warnings.length>0||tab==='taxes'||eventEvidence.value.needed.length>0)&&
  <TaxEvidencePanel evidence={eventEvidence.value}/>}
 {modalEvent.rawKind.startsWith('bank-')&&<form className="inline-form" onSubmit={async event=>{
 const form=event.currentTarget;
 event.preventDefault();
 const kind=new FormData(form).get('kind');
 if(await action(()=>api('bank/classify',{eventId:modalEvent.id,kind})))setModal(null);
 }}><label>Bank transaction type<select name="kind" defaultValue={modalEvent.kind}>
 {modalEvent.legs[0]?.quantity.startsWith('-')?<option value="EXPENSE">Spending</option>:<><option value="INCOME">Income</option><option value="REFUND">Refund</option></>}
 <option value="INTERNAL">Transfer</option></select></label><button disabled={busy}>Save transaction type</button></form>}{modalEvent.warnings.map(w=><p className="notice" key={w}>{w}</p>)}{!modalEvent.rawKind.startsWith('bank-')&&<form onSubmit={async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));const ok=await action(()=>api('review',{eventId:modal.id,treatment:f.treatment,basisEur:f.basisEur||null,receivedAt:f.receivedAt||null,note:f.note}));if(ok)setModal(null);}}><label>Tax treatment<select name="treatment" defaultValue={modalEvent.treatment||'unresolved'}><option value="unresolved">Needs review</option><option value="income">Taxable income at receipt (review annual rate)</option><option value="exempt">Exempt income with supporting evidence</option><option value="rebate">Purchase rebate / cashback</option><option value="zero-basis">Documented zero acquisition cost</option><option value="reviewed">Reviewed classification</option></select></label><label>Verified acquisition cost in EUR (optional)<input name="basisEur" inputMode="decimal" defaultValue={modalEvent.basisEur||''} placeholder="Leave blank to use imported lots"/></label><label>Verified receipt date (optional)<input name="receivedAt" type="date" defaultValue={eventEvidence?.id===modalEvent.id?eventEvidence.value?.review?.receivedAt??'':''}/></label><label>Reason and supporting evidence<textarea name="note" required minLength={5} placeholder="Explain the correction and identify the supporting record."/></label><button className="primary" disabled={busy}>Save review</button></form>}<button className="text-button" onClick={async()=>{const r=await api("source?id="+modalEvent.sourceIds.join(","),undefined,"GET");alert(JSON.stringify(r,null,2));}}>View original statement rows</button>{modalEvent.rawKind==="manual"&&<button onClick={async()=>{if(confirm("Delete this manual entry?")){await action(()=>api("manual/"+modalEvent.id,undefined,"DELETE"));setModal(null);}}}>Delete entry</button>}<details><summary>Source references and normalized record</summary><pre>{JSON.stringify(modalEvent,null,2)}</pre></details></>}
 {modal.type==='cash-balance'&&<><h2>Update cash balance</h2><p>Enter the actual EUR balance for the date shown. Expenses you record afterward update the balance.</p>
 <CashBalanceForm key={modal.id} account={modal.id} data={data} close={()=>setModal(null)} save={(path,body)=>action(()=>api(path,body))}/></>}
 {modal.type==='daily'&&<DailyEntry key={modal.id+entryCategory} category={entryCategory} initial={modal.id} account={entryAccount} data={data} close={()=>setModal(null)} save={(path,body)=>action(()=>api(path,body))}/>}
 {modal.type==='manual'&&<><h2>Add expense or holding</h2><p>Use a separate account for manual holdings to avoid duplicating imported transactions. Enter original acquisition cost separately from current price.</p><form onSubmit={async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));const ok=await action(()=>api('manual',{...f,basisEur:f.basisEur||undefined}));if(ok)setModal(null);}}><label>Entry type<select name="kind"><option value="EXPENSE">Expense in EUR</option><option value="REFUND">Refund in EUR</option><option value="TRANSFER_IN">Opening holding</option></select></label><label>Date<input name="date" type="date" required defaultValue={new Date().toISOString().slice(0,10)}/></label><label>Description<input name="description" required/></label><label>Account<input name="account" defaultValue="manual" required/></label><label>Asset class<select name="assetClass"><option value="cash">Cash / other manually valued asset</option><option value="stock">Stock</option><option value="bond">Bond</option><option value="metal">Metal</option><option value="crypto">Crypto</option></select></label><label>Symbol<input name="symbol" defaultValue="EUR" required/></label><label>Quantity<input name="quantity" defaultValue="1" required/></label><label>Expense / refund amount EUR (0 for opening holding)<input name="gross" defaultValue="0" required/></label><label>Original cost EUR (holdings only)<input name="basisEur"/></label><button className="primary">Save entry</button></form></>}
 {modal.type==='asset' &&<><h2>Asset pricing</h2><AssetLabel assetKey={modal.id} lookup={lookup}/><form onSubmit={async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));const ok=await action(()=>api('asset',{...f,key:modal.id,provider:'manual',marketSymbol:f.marketSymbol||null,marketCurrency:f.marketCurrency||null,manualPrice:f.manualPrice||null,priceDate:f.priceDate||null}));if(ok)setModal(null);}}><label>Display name<input name="name" defaultValue={data.assets.find(a=>a.key===modal.id)?.name||lookup(modal.id).name}/></label>{!modal.id.startsWith('cash:')&&<label>{modal.id.startsWith('crypto:')?'CoinGecko coin ID (optional)':'Yahoo Finance symbol (optional)'}<input name="marketSymbol" maxLength={48} defaultValue={data.assets.find(a=>a.key===modal.id)?.marketSymbol||''}/></label>}{/^(stock|fund|bond|metal):/.test(modal.id)&&<label>Quote currency (optional)<input name="marketCurrency" pattern="[A-Z]{3}" defaultValue={data.assets.find(a=>a.key===modal.id)?.marketCurrency||''}/></label>}<label>Manual price per unit in EUR<input name="manualPrice" defaultValue={data.assets.find(a=>a.key===modal.id)?.manualPrice||''}/></label><label>Valuation date<input name="priceDate" type="date" defaultValue={data.assets.find(a=>a.key===modal.id)?.priceDate||new Date().toISOString().slice(0,10)}/></label><button className="primary">Save asset</button></form></>}
 {modal.type==='fx'&&<><h2>Verified historical exchange rate</h2><p>Enter the ECB rate in effect at the start of the receipt date. One EUR equals this many units of the foreign currency.</p><form onSubmit={async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));const ok=await action(()=>api('fx',{...f,verified:true}));if(ok)setModal(null);}}><label>Income receipt date<input name="date" type="date" required/></label><label>Currency<input name="currency" defaultValue="USD" pattern="[A-Z]{3}" required/></label><label>Units per EUR<input name="unitsPerEur" required inputMode="decimal"/></label><label>Source and publication date<textarea name="source" required minLength={5}/></label><button className="primary">Save verified rate</button></form></>}
 {modal.type==='account'&&<><h2>Account tax status</h2><p>{modal.id}</p><form onSubmit={async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.currentTarget));const ok=await action(()=>api('account',{account:modal.id,regime:f.regime,effectiveOn:f.effectiveOn||null,evidence:f.evidence||null,openingContributionEur:f.openingContributionEur||null}));if(ok)setModal(null);}}><label>Regime<select name="regime" defaultValue={data.accounts.find(a=>a.account===modal.id)?.regime||'ordinary'}><option value="ordinary">Ordinary brokerage</option><option value="investment">Registered investment account</option></select></label><label>Effective date<input name="effectiveOn" type="date" defaultValue={data.accounts.find(a=>a.account===modal.id)?.effectiveOn||''}/></label><label>Opening contribution balance (EUR)<input name="openingContributionEur" defaultValue={data.accounts.find(a=>a.account===modal.id)?.openingContributionEur||''}/></label><label>VID confirmation / evidence<textarea name="evidence" defaultValue={data.accounts.find(a=>a.account===modal.id)?.evidence||''}/></label><button className="primary">Save account status</button></form></>}
 </WorkspaceDialog>}
 </div>;
}
