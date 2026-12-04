'use client';

import {useState} from 'react';
import {ArrowDownLeft, ArrowLeftRight, Plus, ReceiptText} from 'lucide-react';
import {accountName} from '@/lib/catalog';
import {taxDate} from '@/lib/money';
import {investmentAccounts} from '@/lib/evolution';
import type {state} from '@/lib/vault-workspace';
import {CategoryIcon} from './category-icon';

type Data = ReturnType<typeof state>;
const eur = new Intl.NumberFormat('en-IE', {style:'currency', currency:'EUR'});
const dateLabel = new Intl.DateTimeFormat('en-IE', {dateStyle:'medium', timeZone:'UTC'});
const displayAccount = (data:Data, id:string) => data.accounts.find(a=>a.account===id)?.displayName || accountName(id);

export function OverviewHome({data, today, navigate}:{data:Data; today:string; navigate:(view:string)=>void}) {
  const investment = investmentAccounts(data.events,data.accounts);
  const portfolio = data.accountValues.filter(account=>investment.has(account.account));
  const cash = data.accountValues.filter(account=>!investment.has(account.account));
  const missingPrices = data.holdings.filter(holding=>holding.value===null&&!portfolio.some(account=>account.account===holding.account&&account.report)).length;
  const month = today.slice(0,7);
  const expenses = data.expenses.rows.filter(row=>row.date.startsWith(month));
  const income = data.income.rows.filter(row=>row.date.startsWith(month));
  const net = income.reduce((sum,row)=>sum+(row.missingFx?0:Number(row.amount)),0)-expenses.reduce((sum,row)=>sum+(row.missingFx?0:Number(row.amount)),0);
  const waitingImports = data.imports.filter(item=>item.status==='preview').length;
  const reviewCount = data.groups.reduce((sum,group)=>sum+group.items.length,0);
  function total(accounts:Data['accountValues']) {
    return accounts.some(account=>account.amountEur!==null)
      ? eur.format(accounts.reduce((sum,account)=>sum+Number(account.amountEur??0),0))
      : 'Unavailable';
  }
  return <>
    <div className="home-metrics">
      <section><h2>Cash balances</h2><strong>{total(cash)}</strong><button onClick={()=>navigate('accounts')}>View accounts</button></section>
      <section><h2>Portfolio value</h2><strong>{total(portfolio)}</strong><button onClick={()=>navigate('assets')}>View portfolio</button></section>
      <section><h2>This month’s net cash flow</h2><strong>{data.year===Number(today.slice(0,4))?eur.format(net):'—'}</strong><button onClick={()=>navigate('expenses')}>View spending</button></section>
    </div>
    <section className="panel attention-panel">
      <h2>Needs attention</h2>
      <div className="attention-actions">
        <button onClick={()=>navigate('review')}>{reviewCount} records to review</button>
        <button onClick={()=>navigate('imports')}>{waitingImports} imports awaiting confirmation</button>
        <button onClick={()=>navigate('assets')}>{missingPrices} positions without a price</button>
      </div>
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
  for (const row of rows) if (!row.missingFx) categories.set(row.category,(categories.get(row.category)??0)+Number(row.amount));
  const activity = [...rows.map(row=>({...row,kind:'Expense'})),...income.map(row=>({...row,kind:'Income'}))]
    .sort((a,b)=>b.date.localeCompare(a.date)||String(events.get(b.eventId)?.date).localeCompare(String(events.get(a.eventId)?.date)));
  const today = taxDate(new Date().toISOString());
  return <>
    <section className="panel spending-summary">
      <div className="section-controls">
        <label>Month<input type="month" value={period} onChange={event=>{if(event.target.value){setPeriod(event.target.value);setLimit(20);}}}/></label>
        <label>Account<select value={account} onChange={event=>{setAccount(event.target.value);setLimit(20);}}><option value="">All accounts</option>{data.accounts.map(item=><option key={item.account} value={item.account}>{displayAccount(data,item.account)}</option>)}</select></label>
      </div>
      <h2>Spent this month</h2><strong className="spending-total">{eur.format(spending)}</strong>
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
              <span className="activity-icon"><CategoryIcon category={row.category}/></span>
              <span><strong>{row.description}</strong><small>{row.date===today?'Today':dateLabel.format(new Date(row.date+'T00:00:00Z'))}{event?' · '+displayAccount(data,event.account):''}</small></span>
              <strong>{row.missingFx?'FX needed':eur.format(Number(row.amount)*(row.kind==='Expense'?-1:1))}</strong>
            </button>
            <label className="activity-category"><span className="sr-only">Category for {row.description}</span>
              <select value={row.category} onChange={event=>changeCategory(row.eventId,event.target.value)}>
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
        <ul className="category-summary">{[...categories].sort((a,b)=>b[1]-a[1]).map(([category,value])=><li key={category}><span><CategoryIcon category={category}/>{category}</span><strong>{eur.format(value)}</strong></li>)}</ul>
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
