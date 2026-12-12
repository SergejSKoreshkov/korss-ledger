'use client';

import {useState} from 'react';
import {ArrowDownLeft, ArrowLeftRight, Plus, ReceiptText} from 'lucide-react';
import {accountName} from '@/lib/catalog';
import {taxDate} from '@/lib/money';
import {investmentAccounts} from '@/lib/evolution';
import type {state} from '@/lib/vault-workspace';
import {CategoryIcon,categoryColor} from './category-icon';

type Data = ReturnType<typeof state>;
const eur = new Intl.NumberFormat('en-IE', {style:'currency', currency:'EUR'});
const dateLabel = new Intl.DateTimeFormat('en-IE', {dateStyle:'medium', timeZone:'UTC'});
const displayAccount = (data:Data, id:string) => data.accounts.find(a=>a.account===id)?.displayName || accountName(id);

function CashFlowChart({data,today,inspect}:{data:Data;today:string;inspect:(period:string)=>void}){
  const [period,setPeriod]=useState<'month'|'year'>('month');
  const [point,setPoint]=useState(-1);
  const year=today.slice(0,4),month=today.slice(0,7);
  const size=period==='year'?12:new Date(Number(year),Number(month.slice(5)),0).getDate();
  const labels=new Intl.DateTimeFormat('en-IE',{month:'short',timeZone:'UTC'});
  const dates=Array.from({length:size},(_,i)=>period==='year'?year+'-'+String(i+1).padStart(2,'0'):month+'-'+String(i+1).padStart(2,'0'));
  const byDate=new Map(dates.map(date=>[date,{income:0,spent:0,missing:0}]));
  for(const [kind,rows] of [['income',data.income.rows],['spent',data.expenses.rows]] as const){
    for(const row of rows){
      const bucket=byDate.get(period==='year'?row.date.slice(0,7):row.date);
      if(bucket){if(row.missingFx)bucket.missing++;else bucket[kind]+=Number(row.amount);}
    }
  }
  const slots=[...byDate];
  const amounts=slots.flatMap(([,value])=>[value.income,value.spent]);
  const top=Math.max(1,...amounts),bottom=Math.min(0,...amounts);
  const amplitude=top-bottom;
  const bar=(value:number)=>({height:Math.abs(value)/amplitude*100+'%',bottom:(Math.min(0,value)-bottom)/amplitude*100+'%'});

  const totals=slots.reduce((total,[,value])=>({income:total.income+value.income,spent:total.spent+value.spent,missing:total.missing+value.missing}),{income:0,spent:0,missing:0});
  const label=(index:number)=>period==='year'?labels.format(new Date(dates[index]+'-01T00:00:00Z')):String(index+1);
  const display=slots[point]?.[1]??totals;
  return <section className="panel overview-cashflow">
    <div className="panel-title"><h2>Income and spending</h2><div className="chart-periods" role="group" aria-label="Income and spending period">
      {(['month','year'] as const).map(value=><button key={value} aria-pressed={period===value} onClick={()=>{setPeriod(value);setPoint(-1);}}>{value==='month'?'This month':'This year'}</button>)}
    </div></div>
    <div className="cashflow-totals">
      <span>{point<0?'Period total':period==='year'?label(point):dateLabel.format(new Date(dates[point]))}</span>
      <span><i className="cash-in"/>Income <strong>{eur.format(display.income)}</strong></span>
      <span><i className="cash-out"/>Spending <strong>{eur.format(display.spent)}</strong></span>
    </div>
    {display.missing>0&&<p role="status">Partial totals · {display.missing} entries need exchange rates.</p>}
    <div className="cashflow-bars" style={{gridTemplateColumns:'repeat('+size+',minmax(0,1fr))'}} aria-hidden="true">
     {slots.map(([date,value],index)=><button type="button" key={date} tabIndex={-1} className={index===point?'active':''} onClick={()=>setPoint(index===point?-1:index)}
      title={label(index)+' · Income '+eur.format(value.income)+' · Spending '+eur.format(value.spent)}>
       <span className="cashflow-bar-pair"><i className="cash-in" style={bar(value.income)}/><i className="cash-out" style={bar(value.spent)}/></span>
       <small>{period==='year'||index%5===0||index===size-1?label(index):''}</small>
     </button>)}
    </div>
    <div className="cashflow-footer section-controls">
      <label>{period==='year'?'Inspect month':'Inspect day'}<select value={point} onChange={event=>setPoint(Number(event.target.value))}>
        <option value={-1}>Period total</option>{dates.map((date,index)=><option key={date} value={index}>{period==='year'?label(index):dateLabel.format(new Date(date))}</option>)}
      </select></label>
      <button onClick={()=>inspect(dates[point]??(period==='year'?year:month))}>View spending</button>
    </div>
  </section>;
}

export function OverviewHome({data, today, navigate, addCash,inspect}:{inspect:(period:string)=>void;data:Data; today:string; navigate:(view:string)=>void; addCash:()=>void}) {
  const investment = investmentAccounts(data.events,data.accounts);
  const portfolio = data.accountValues.filter(account=>investment.has(account.account));
  const cash = data.accountValues.filter(account=>!investment.has(account.account));
  const missingPrices = data.holdings.filter(holding=>holding.value===null&&!portfolio.some(account=>account.account===holding.account&&account.report)).length;
  const month = today.slice(0,7);
  const expenses = data.expenses.rows.filter(row=>row.date.startsWith(month));
  const income = data.income.rows.filter(row=>row.date.startsWith(month));
  const missingFx=[...expenses,...income].filter(row=>row.missingFx).length;
  const net = income.reduce((sum,row)=>sum+(row.missingFx?0:Number(row.amount)),0)-expenses.reduce((sum,row)=>sum+(row.missingFx?0:Number(row.amount)),0);
  const waitingImports = data.imports.filter(item=>item.status==='preview').length;
  const reviewCount = data.groups.reduce((sum,group)=>sum+group.items.length,0);
  const pendingCategories=data.pendingCategoryYears.reduce((sum,item)=>sum+item.count,0);
  function total(accounts:Data['accountValues']) {
    if (!accounts.length) return '—';
    return accounts.some(account=>account.amountEur!==null)
      ? eur.format(accounts.reduce((sum,account)=>sum+Number(account.amountEur??0),0))
      : 'Not priced yet';
  }
  const stale=data.holdings.filter(item=>item.stale).length;
  const differences=data.accountValues.filter(item=>item.savedReport&&item.reconstructed!==null&&
    item.report&&Number(item.report.amountEur)!==Number(item.reconstructed)).length;
  const attention = [
    differences>0&&{label: differences+' account values differ from reconstructed holdings',view:'assets'},
    stale>0&&{label: stale+' positions with stale prices',view:'assets'},
    data.snapshotDifferences.length>0&&{label:data.snapshotDifferences.length+' holdings discrepancies',view:'assets'},
    reviewCount>0&&{label:`${data.groups.length} tax groups · ${reviewCount} records`,view:'review'},
    pendingCategories>0&&{label:`${pendingCategories} transactions to categorize across all years`,view:'review'},
    data.transferReview.length>0&&{label:`${data.transferGroups.length} transfer groups in ${data.year} · ${data.transferReview.length} entries across all years`,view:'review'},
    waitingImports>0&&{label:`${waitingImports} imports awaiting confirmation`,view:'imports'},
    missingPrices>0&&{label:`${missingPrices} positions without a price`,view:'assets'},
  ].filter((item):item is {label:string;view:string}=>Boolean(item));
  const empty = data.accountValues.length===0&&data.events.length===0;
  return <>
    {empty&&<section className="panel getting-started">
      <h2>Get started</h2>
      <p>Your vault is empty. Import a bank or broker statement, or add a cash account with its current balance so spending you record has a starting point.</p>
      <div className="attention-actions">
        <button className="primary" onClick={()=>navigate('imports')}>Import a statement</button>
        <button onClick={addCash}>Add cash account with opening balance</button>
      </div>
    </section>}
    <div className="home-metrics">
      <section><h2>Total account value</h2><strong>{total(data.accountValues)}</strong><small>{data.accountValues.filter(account=>account.amountEur!==null).length} of {data.accountValues.length} accounts valued{missingPrices>0?' · Partial: '+missingPrices+' positions unpriced':''}</small></section>
      <section><h2>Cash balances</h2><strong>{total(cash)}</strong><button onClick={()=>navigate('accounts')}>View accounts</button></section>
      <section><h2>Portfolio value</h2><strong>{total(portfolio)}</strong>{missingPrices>0&&<small>Partial valuation · check missing prices</small>}<button onClick={()=>navigate('assets')}>View portfolio</button></section>
      <section><h2>This month’s net cash flow</h2><strong>{data.year===Number(today.slice(0,4))?eur.format(net):'—'}</strong>{missingFx>0&&<small>Partial · {missingFx} missing exchange rates</small>}<button onClick={()=>navigate('expenses')}>View spending</button></section>
    </div>
    <CashFlowChart data={data} today={today} inspect={inspect}/>
    <section className="panel attention-panel">
      <h2>Financial data health</h2>
      {attention.length?<div className="attention-actions">
        {attention.map(item=><button key={item.label} onClick={()=>navigate(item.view)}>{item.label}</button>)}
      </div>:<p className="muted">Nothing needs attention right now.</p>}
    </section>
  </>;
}

export function SpendingHome({data,period,setPeriod,account,setAccount,openEvent,entry,changeCategory}:{data:Data;period:string;setPeriod:(value:string)=>void;account:string;setAccount:(value:string)=>void;openEvent:(id:string)=>void;entry:(kind:string,account:string)=>void;changeCategory:(id:string,value:string)=>void}) {
  const [limit,setLimit] = useState(20);
  const events = new Map(data.events.map(event=>[event.id,event]));
  const rows = data.expenses.rows.filter(row=>row.date.startsWith(period)&&(!account||events.get(row.eventId)?.account===account));
  const income = data.income.rows.filter(row=>row.date.startsWith(period)&&(!account||events.get(row.eventId)?.account===account));
  const spending = rows.reduce((sum,row)=>sum+(row.missingFx?0:Number(row.amount)),0);
  const received = income.reduce((sum,row)=>sum+(row.missingFx?0:Number(row.amount)),0);
  const missing = [...rows,...income].filter(row=>row.missingFx).length;
  const categories = new Map<string,number>();
  for (const row of rows) if (!row.missingFx) {
    const category=row.pendingCategory?'Uncategorized':row.category;
    categories.set(category,(categories.get(category)??0)+Number(row.amount));
  }
  const categoryTotals=[...categories].sort((a,b)=>b[1]-a[1]);
  const shares=categoryTotals.some(([,value])=>value<0)?[]:categoryTotals.filter(([,value])=>value>0);
  const activity = [...rows.map(row=>({...row,kind:'Expense'})),...income.map(row=>({...row,kind:'Income'}))]
    .sort((a,b)=>b.date.localeCompare(a.date)||String(events.get(b.eventId)?.date).localeCompare(String(events.get(a.eventId)?.date)));
  const today = taxDate(new Date().toISOString());
  return <>
    <section className="panel spending-summary">
      <div className="section-controls">
        <label>Month<input type="month" value={period.length>=7?period.slice(0,7):''} onChange={event=>{if(event.target.value){setPeriod(event.target.value);setLimit(20);}}}/></label>
        <label>Account<select value={account} onChange={event=>{setAccount(event.target.value);setLimit(20);}}><option value="">All accounts</option>{data.accounts.map(item=><option key={item.account} value={item.account}>{displayAccount(data,item.account)}</option>)}</select></label>
      </div>
      <h2>{period.length===10?'Spent on '+period:period.length===4?'Spent in '+period:'Spent this month'}</h2><strong className="spending-total">{eur.format(spending)}</strong>
      <div className="cash-flow-summary"><span>Income <strong>{eur.format(received)}</strong></span><span>Net cash flow <strong>{eur.format(received-spending)}</strong></span></div>
      {missing>0&&<p>{missing} entries need an exchange rate. Totals reflect available amounts.</p>}
      <div className="spending-actions">
        <button className="primary" onClick={()=>entry('Expense',account)}><Plus size={18}/>Add expense</button>
        <button onClick={()=>entry('Income',account)}><ArrowDownLeft size={17}/>Income</button>
        <button onClick={()=>entry('Transfer',account)}><ArrowLeftRight size={17}/>Transfer</button>
      </div>
    </section>
    <div className="spending-grid">
      <section className="panel">
        <h2>Recent activity</h2>
        {!activity.length&&<p>No spending or income for this period. Add an entry or choose another month.</p>}
        <ul className="activity-feed">{activity.slice(0,limit).map(row=>{
          const event=events.get(row.eventId);
          return <li key={row.eventId}>
            <button type="button" className="activity-details" onClick={()=>openEvent(row.eventId)}>
              <span className="activity-icon" data-category-color={categoryColor(row.pendingCategory?'Uncategorized':row.category)}><CategoryIcon category={row.pendingCategory?'Uncategorized':row.category}/></span>
              <span><strong>{row.description}</strong><small>{row.date===today?'Today':dateLabel.format(new Date(row.date+'T00:00:00Z'))}{event?' · '+displayAccount(data,event.account):''}</small></span>
              <strong>{row.missingFx?'FX needed':eur.format(Number(row.amount)*(row.kind==='Expense'?-1:1))}</strong>
            </button>
            <label className="activity-category"><span className="sr-only">Category for {row.description}</span>
              <select value={row.pendingCategory?'':row.category} onChange={event=>changeCategory(row.eventId,event.target.value)}>
                {row.pendingCategory&&<option value="" disabled>Needs category</option>}
                {(row.kind==='Expense'?data.spendingCategories:data.incomeCategories).map(name=><option key={name}>{name}</option>)}
              </select>
            </label>
          </li>;
        })}</ul>
        {activity.length>limit&&<button onClick={()=>setLimit(limit+20)}>Show more activity</button>}
      </section>
      <section className="panel">
        <h2>Spending by category</h2>
        {!categories.size&&<p>Categories appear after you record or import spending.</p>}
        {!!shares.length&&<div className="spending-category-chart" aria-hidden="true" style={{columnGap:`min(3px, ${50/shares.length}%)`}}>
          {shares.map(([category,value])=><span key={category} data-category-color={categoryColor(category)} style={{flexGrow:value}}/>)}
        </div>}
        <ul className="category-summary">{categoryTotals.map(([category,value])=><li key={category}><span><CategoryIcon category={category}/>{category}</span><strong>{eur.format(value)}</strong></li>)}</ul>
      </section>
    </div>
  </>;
}

export function ReportsHome({data,download,navigate}:{data:Data;download:(path:string)=>void;navigate:(view:string)=>void}) {
  return <div className="reports-grid">
    <section className="panel"><ReceiptText size={22}/><h2>Spending</h2><p>Purchases, refunds and categories for {data.year}.</p><button onClick={()=>download('export/expenses')}>Download spending CSV</button></section>
    <section className="panel"><h2>Cash flow</h2><p>Monthly income, spending and net cash flow for {data.year}.</p><button onClick={()=>download('export/cash-flow')}>Download cash flow CSV</button></section>
    <section className="panel"><h2>Portfolio</h2><p>Current holdings with the latest valuation, price source and date.</p><button onClick={()=>download('export/holdings')}>Download holdings CSV</button> <button onClick={()=>navigate('assets')}>Open portfolio</button></section>
    <section className="panel"><h2>Latvian taxes</h2><p>Tax workings, evidence and filing drafts for {data.year}.</p><button onClick={()=>navigate('taxes')}>Open tax exports</button></section>
  </div>;
}
