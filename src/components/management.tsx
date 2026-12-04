'use client';
import {useState,type FormEvent} from 'react';
import {accountName} from '@/lib/catalog';
import {defaultCategoryMatches} from '@/lib/engine';
import type {state} from '@/lib/vault-workspace';
import {tint} from './balance';
import {CategoryIcon} from './category-icon';
type Data=Awaited<ReturnType<typeof state>>;
type Save=(path:string,body:Record<string,unknown>)=>Promise<boolean>;
export function DailyEntry({data,initial,account,category,save,close}:{data:Data;initial:string;account:string;category:string;save:Save;close:()=>void}){
  const [kind,setKind]=useState(initial||'Expense');
  const [saving,setSaving]=useState(false);
  const recent=data.events.findLast(e=>e.rawKind==='manual'&&['INCOME','EXPENSE'].includes(e.kind));
  const defaultAccount=account||recent?.account||'Cash';
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Riga'}).format(new Date());
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(saving)return;
    const fields=Object.fromEntries(new FormData(e.currentTarget));
    const amount=String(fields.amount).trim().replace(',','.');
    setSaving(true);
    try{
      if(await save('daily',{...fields,amount,description:String(fields.description||'').trim()||String(kind==='Expense'?fields.category:kind),kind:kind==='Expense'?'EXPENSE':kind==='Income'?'INCOME':'INTERNAL'}))close();
    }finally{setSaving(false);}
  }
  return <form onSubmit={submit}><h2>{kind==='Expense'&&category?<span className="category-label"><CategoryIcon category={category}/>{category}</span>:'Add '+kind.toLowerCase()}</h2>
    {!category&&<label>Operation<select value={kind} onChange={e=>setKind(e.target.value)}>{['Expense','Income','Transfer'].map(k=><option key={k}>{k}</option>)}</select></label>}
    <label>Amount in EUR<input name="amount" autoFocus inputMode="decimal" placeholder="0.00" required/></label>
    {kind!=='Transfer'&&(kind==='Expense'&&category?<input name="category" type="hidden" value={category}/>:<label>Category<select key={kind} name="category" defaultValue="Other">{(kind==='Income'?data.incomeCategories:data.spendingCategories).map(c=><option key={c}>{c}</option>)}</select></label>)}
    <details open={kind==='Transfer'}><summary>{defaultAccount} · {date} · Edit details</summary>
      <label>{kind==='Transfer'?'From account':'Account'}<input name="account" list="accounts-list" defaultValue={defaultAccount} required/></label>
      <datalist id="accounts-list">{data.accounts.map(a=><option key={a.account} value={a.account}>{a.displayName||accountName(a.account)}</option>)}</datalist>
      {kind==='Transfer'&&<label>To account<input name="destination" list="accounts-list" required/></label>}
      <label>Description (optional)<input name="description"/></label>
      <label>Date<input type="date" name="date" defaultValue={date} required/></label>
    </details>
    <button className="primary" disabled={saving}>{saving?'Saving…':'Save '+kind.toLowerCase()}</button></form>
}
export function CashBalanceForm({data,account,save,close}:{data:Data;account?:string;save:Save;close?:()=>void}){
  const [selected,select]=useState(account??'');
  const [saving,setSaving]=useState(false);
  const current=data.accountValues.find(item=>item.account===selected);
  const cash=data.holdings.find(item=>item.account===selected&&item.key==='cash:EUR');
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Riga'}).format(new Date());
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=event.currentTarget;
    const fields=Object.fromEntries(new FormData(form));
    setSaving(true);
    try{
      if(await save('account/cash-balance',{...fields,account:selected||undefined,amountEur:String(fields.amountEur).trim().replace(',','.')})){
        if(!selected)form.reset();
        close?.();
      }
    }finally{setSaving(false);}
  }
  return <form className="form-grid" onSubmit={submit}>
    {account?<strong>{data.accounts.find(item=>item.account===account)?.displayName||accountName(account)}</strong>:<label>Account<select value={selected} onChange={event=>select(event.target.value)}><option value="">New manual account</option>{data.accounts.map(item=><option key={item.account} value={item.account}>{item.displayName||accountName(item.account)}</option>)}</select></label>}
    {!selected&&<label>Account name<input name="displayName" placeholder="Cash or savings" maxLength={120} required/></label>}
    <label>Actual cash balance in EUR<input key={selected} name="amountEur" defaultValue={cash&&cash.value!==null?cash.value:''} inputMode="decimal" required/></label>
    <label>Balance date<input name="recordedOn" type="date" defaultValue={today} max={today} required/></label>
    {current?.manualBalance&&<small>Last manual balance recorded on {current.manualBalance.recordedOn}{current.usesManualBalance?'':'. A newer provider balance is in use'}.</small>}
    <div><button type="submit" className="primary" disabled={saving}>Save cash balance</button>
    {current?.manualBalance&&<button type="button" disabled={saving} onClick={async()=>{if(await save('account/cash-balance/remove',{account:selected}))close?.();}}>Remove manual balance</button>}</div>
  </form>;
}

export function Accounts({data,save,openImports}:{data:Data;save:Save;openImports:()=>void}){
  return <><section className="panel"><h2>Manual cash balances</h2>
    <p>Set a dated EUR balance for an account you manage manually. Later expenses, income and transfers update it. Saving a balance does not create an expense.</p>
    <CashBalanceForm data={data} save={save}/></section><section className="panel"><h2>Tracked accounts</h2><p>Imports recognize accounts by platform and account label. Change the name or color here. A matching bank account number reuses its tracked account. Swedbank balances use the latest statement balance and any later transactions.</p>
    {data.accounts.map(a=><form className="account-editor" key={a.account} onSubmit={e=>{e.preventDefault();void save('account/display',{account:a.account,...Object.fromEntries(new FormData(e.currentTarget))});}}>
      <label>{accountName(a.account)}<input type="text" name="displayName" defaultValue={a.displayName||accountName(a.account)} required/>{data.statementAccounts.filter(item=>item.account===a.account).map(item=><small key={item.currency}>Swedbank {item.position} balance · {item.currency} · {item.date}</small>)}</label><label>Color<input name="color" type="color" defaultValue={a.color||tint(a.account)}/></label><button>Save</button></form>)}
    {!!data.accounts.length&&<details className="account-valuations">
      <summary>Reported account balances</summary>
      <p>Enter the total shown by your provider in EUR. Overview uses this dated total for the account. Individual holdings keep their own prices.</p>
      {data.accounts.map(account=>{
        const current=data.accountValues.find(item=>item.account===account.account)?.report;
        return <form className="form-grid" key={account.account+':'+(current?.recordedOn??'')} onSubmit={async event=>{
          event.preventDefault();
          const fields=Object.fromEntries(new FormData(event.currentTarget));
          await save('account/valuation',{...fields,account:account.account,amountEur:String(fields.amountEur).trim().replace(',','.')});
        }}>
          <div><strong>{account.displayName||accountName(account.account)}</strong></div>
          <label>Reported balance in EUR<input name="amountEur" defaultValue={current?.amountEur??''} inputMode="decimal" required/></label>
          <label>Recorded date<input name="recordedOn" type="date" defaultValue={current?.recordedOn??new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Riga'}).format(new Date())} required/></label>
          <label>Source<input name="source" defaultValue={current?.source??''} placeholder="Provider app or statement" minLength={2} maxLength={100} required/></label>
          <div><button>Save reported balance</button> {current&&<button type="button" onClick={()=>void save('account/valuation/remove',{account:account.account})}>Remove reported balance</button>}</div>
        </form>;
      })}
    </details>}
    {!data.accounts.length&&<p>Set a manual balance, import a statement, or record your first entry to create an account.</p>}</section>
    <section className="panel">
      <div className="panel-title"><h2>VID account register</h2><button onClick={openImports}>Import VID account list</button></div>
      <p>Upload the account-register XML exported from VID EDS. An account record can be linked to bank activity. Investment-account status requires separate registration evidence.</p>
      {!data.vidAccounts.length && <p>No VID account records imported.</p>}
      {data.vidAccounts.map(item=><form className="account-editor" key={item.id} onSubmit={event=>{
        event.preventDefault();
        const account=String(new FormData(event.currentTarget).get('account')||'');
        void save('account/vid',{id:item.id,account});
      }}>
        <div><strong>{item.institution} · •••• {item.lastFour}</strong><small>{[item.type,item.opened && 'Opened '+item.opened].filter(Boolean).join(' · ')}</small></div>
        <label>Tracked account<select key={item.account} name="account" required defaultValue={item.account??''}>
          <option value="" disabled>Choose an account</option>
          {data.accounts.map(account=><option key={account.account} value={account.account}>{account.displayName||accountName(account.account)}</option>)}
        </select></label>
        <button disabled={!data.accounts.length}>Link account</button>
      </form>)}
    </section></>;

}

export function CategorySettings({data,save,remove}:{data:Data;save:Save;remove:(id:string)=>Promise<boolean>}){
  const [direction,setDirection]=useState<'spending'|'income'>('spending');
  const categories=direction==='income'?data.incomeCategories:data.spendingCategories;
  return <section className="panel">
    <h2>Categories and rules</h2>
    <label>Transaction direction<select value={direction} onChange={event=>setDirection(event.target.value==='income'?'income':'spending')}><option value="spending">Spending</option><option value="income">Income</option></select></label>
    <p>Rules apply to matching imported transactions, including past transactions. A category chosen on an individual transaction takes priority.</p>
    <form className="inline-form" onSubmit={async event=>{
      event.preventDefault();
      const form=event.currentTarget;
      if(await save('categories/create',{...Object.fromEntries(new FormData(form)),direction}))form.reset();
    }}><label>New category<input name="name" required maxLength={60}/></label><button>Add category</button></form>
    <form className="inline-form" onSubmit={async event=>{
      event.preventDefault();
      const form=event.currentTarget;
      if(await save('categories/rule',{...Object.fromEntries(new FormData(form)),direction}))form.reset();
    }}>
      <label>Matching names, one per line<textarea name="contains" required minLength={2} maxLength={3000} placeholder={'Merchant name\nAlternate statement label'}/></label>
      <label>Category<select name="category" aria-label="Category for description rule">{categories.map(category=><option key={category}>{category}</option>)}</select></label>
      <label>Match against<select name="matchMode"><option value="merchant">Merchant name</option><option value="phrase">Full statement description</option></select></label>
      <button>Save matching names</button>
    </form>
    {direction==='spending'&&<details><summary>Built-in matching names</summary><dl>{categories.map(category=><div key={category}><dt className="category-label"><CategoryIcon category={category}/>{category}</dt><dd>{defaultCategoryMatches[category]?.join(', ') || 'Add matching names for this category.'}</dd></div>)}</dl></details>}
    {data.rules.filter(rule=>(rule.direction??'spending')===direction).map(rule=><form key={rule.id} className="account-editor" onSubmit={event=>{
      event.preventDefault();
      void save('categories/rule',{contains:rule.contains,direction,matchMode:rule.matchMode??'legacy',...Object.fromEntries(new FormData(event.currentTarget))});
    }}>
      <strong className="category-label"><CategoryIcon category={rule.category}/>{rule.contains}</strong>
      <label>Category<select name="category" defaultValue={rule.category}>{categories.map(category=><option key={category}>{category}</option>)}</select></label>
      <div><button>Update</button> <button type="button" onClick={()=>void remove(rule.id)}>Remove</button></div>
    </form>)}
  </section>;
}
