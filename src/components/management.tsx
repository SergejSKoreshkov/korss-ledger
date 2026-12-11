'use client';
import {useState,type FormEvent} from 'react';
import {Pencil,Plus} from 'lucide-react';
import {euro} from './balance';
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
  const [selectedCategory,setCategory]=useState(category);
  const recent=data.events.findLast(event=>event.rawKind==='manual'&&['INCOME','EXPENSE'].includes(event.kind));
  const defaultAccount=account||recent?.account||'Cash';
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Riga'}).format(new Date());
  const recentCategories=[...new Set(data.expenses.rows.slice(-20).reverse().map(row=>row.category))].slice(0,4);
  const display=(id:string)=>data.accounts.find(item=>item.account===id)?.displayName||accountName(id);
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(saving)return;
    const fields=Object.fromEntries(new FormData(event.currentTarget));
    const amount=String(fields.amount).trim().replace(',','.');
    setSaving(true);
    try {
      if(await save('daily',{...fields,amount,description:String(fields.description||'').trim()||String(kind==='Expense'?fields.category:kind),
        kind:kind==='Expense'?'EXPENSE':kind==='Income'?'INCOME':'INTERNAL'}))close();
    } finally {setSaving(false);}
  }
  function changeKind(value:string){setKind(value);setCategory('');}
  return <form onSubmit={submit}>
    <h2>Add {kind.toLowerCase()}</h2>
    <div className="entry-types" role="group" aria-label="Transaction type">
      {['Expense','Income','Transfer'].map(value=><button key={value} type="button" aria-pressed={kind===value} onClick={()=>changeKind(value)}>{value}</button>)}
    </div>
    <label className="entry-amount">Amount in EUR<input name="amount" autoFocus inputMode="decimal" placeholder="0.00"
      pattern="[0-9]{1,12}([.,][0-9]{1,2})?" title="Enter a positive amount with up to two decimal places" required/></label>
    {kind!=='Transfer'&&<>
      <label>Category<select name="category" value={selectedCategory} onChange={event=>setCategory(event.target.value)} required>
        <option value="">Choose category</option>{(kind==='Income'?data.incomeCategories:data.spendingCategories).map(name=><option key={name}>{name}</option>)}
      </select></label>
      {kind==='Expense'&&recentCategories.length>0&&<div className="entry-categories" role="group" aria-label="Recent categories">
        {recentCategories.map(name=><button key={name} type="button" aria-pressed={selectedCategory===name} onClick={()=>setCategory(name)}>{name}</button>)}
      </div>}
    </>}
    <details className="entry-details" open={kind==='Transfer'||undefined}>
      <summary>{display(defaultAccount)} · {date} · Edit details</summary>
      <label>{kind==='Transfer'?'From account':'Account'}<input name="account" list="accounts-list" defaultValue={defaultAccount} required/></label>
      <datalist id="accounts-list">{data.accounts.map(item=><option key={item.account} value={item.account}>{display(item.account)}</option>)}</datalist>
      {kind==='Transfer'&&<label>To account<input name="destination" list="accounts-list" required/></label>}
      <label>Description (optional)<input name="description" maxLength={200}/></label>
      <label>Date<input type="date" name="date" defaultValue={date} required/></label>
    </details>
    <button className="primary" disabled={saving}>{saving?'Saving…':'Save '+kind.toLowerCase()}</button>
  </form>;
}
export function CashBalanceForm({data,account,save,close}:{data:Data;account?:string;save:Save;close?:()=>void}){
  const selected=account??'';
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
    {!selected&&<label>Account name<input name="displayName" placeholder="Cash or savings" maxLength={120} required/></label>}
    <label>Actual cash balance in EUR<input key={selected} name="amountEur" defaultValue={cash&&cash.value!==null?cash.value:''} inputMode="decimal" required/></label>
    <label>Balance date<input name="recordedOn" type="date" defaultValue={today} max={today} required/></label>
    {current?.manualBalance&&<small>Last manual balance recorded on {current.manualBalance.recordedOn}{current.usesManualBalance?'':'. A newer provider balance is in use'}.</small>}
    <div><button type="submit" className="primary" disabled={saving}>Save cash balance</button>
    {current?.manualBalance&&<button type="button" disabled={saving} onClick={async()=>{if(await save('account/cash-balance/remove',{account:selected}))close?.();}}>Remove manual balance</button>}</div>
  </form>;
}

function VidAccountLink({record,accounts,save,busy,onSaved}:{record:Data['vidAccounts'][number];accounts:Data['accounts'];save:Save;busy:boolean;onSaved?:()=>void}){
  return <form className="form-grid" onSubmit={async event=>{
    event.preventDefault();
    const account=String(new FormData(event.currentTarget).get('account')??'');
    if(await save('account/vid',{id:record.id,account}))onSaved?.();
  }}>
    <label>Ledger account<select key={record.account} name="account" required defaultValue={record.account??''}>
      <option value="" disabled>Choose an account</option>
      {accounts.map(account=><option key={account.account} value={account.account}>{account.displayName||accountName(account.account)}</option>)}
    </select></label>
    <div><button disabled={busy||!accounts.length}>{record.account?'Update VID link':'Link VID record'}</button></div>
  </form>;
}

export function Accounts({data,save,openImports,compare,busy}:{data:Data;save:Save;openImports:()=>void;compare:()=>void;busy:boolean}){
  const [editing,setEditing]=useState('');
  const [adding,setAdding]=useState(false);
  const known=new Set(data.accounts.map(account=>account.account));
  const unlinked=data.vidAccounts.filter(item=>!item.account||!known.has(item.account));
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Riga'}).format(new Date());
  const toggle=(id:string)=>{setAdding(false);setEditing(previous=>previous===id?'':id);};
  return <section className="panel accounts-panel">
    <div className="panel-title"><h2>Account balances</h2><div className="heading-actions">
      <button onClick={openImports}>Import statement</button>
      <button type="button" disabled={busy} onClick={compare}>Compare account values</button>
      <button className="primary" aria-expanded={adding} onClick={()=>{setEditing('');setAdding(value=>!value);}}><Plus size={16}/>Add manual account</button>
    </div></div>
    {adding&&<div className="account-inline-editor"><h3>New manual account</h3><CashBalanceForm data={data} save={save} close={()=>setAdding(false)}/></div>}
    {!data.accountValues.length&&!unlinked.length&&!adding&&<p>Import a statement or add a manual account to start.</p>}
    <ul className="account-balance-list">
    {data.accountValues.map(item=>{
      const profile=data.accounts.find(account=>account.account===item.account);
      const name=profile?.displayName||accountName(item.account);
      const missing=data.holdings.filter(holding=>holding.account===item.account&&holding.value===null).length;
      const statements=data.statementAccounts.filter(account=>account.account===item.account);
      const linked=data.vidAccounts.filter(record=>record.account===item.account);
      const statement=statements.reduce<(typeof statements)[number]|undefined>((latest,current)=>!latest||current.date>latest.date?current:latest,undefined);
      const id='account:'+item.account;
      const report=item.savedReport;
      const source=item.report?'Reported by '+item.report.source+' · '+item.report.recordedOn:
        item.usesManualBalance?'Manual cash balance from '+item.manualBalance?.recordedOn:
        statement?'Statement balance from '+statement.date+' with later activity':
        item.amountEur===null?'No balance available':'Calculated from holdings';
      return <li key={id}>
        <div className="account-summary"><span className="account-swatch" aria-hidden="true" style={{background:profile?.color||tint(item.account)}}/>
          <div className="account-summary-name"><strong>{name}</strong> <span className="badge">{item.tracked?'Tracked':'Manual'}</span>
            {!!linked.length&&<span className="badge">VID linked</span>}<small>{source}{missing>0&&!item.report?' · '+missing+' unpriced positions':''}</small>
          </div>
          <strong className="account-amount">{item.amountEur===null?'Not priced yet':euro(Number(item.amountEur))}</strong>
          <button type="button" className="account-edit-button" aria-label={'Edit '+name} title={'Edit '+name} aria-expanded={editing===id} onClick={()=>toggle(id)}><Pencil size={17} aria-hidden="true"/></button>
        </div>
        {editing===id&&<div className="account-inline-editor">
          <form className="form-grid" onSubmit={event=>{
            event.preventDefault();
            void save('account/display',{account:item.account,...Object.fromEntries(new FormData(event.currentTarget))});
          }}><label>Account name<input autoFocus name="displayName" defaultValue={name} maxLength={Math.max(80,name.length)} required/></label>
            <label>Color<input name="color" type="color" defaultValue={profile?.color||tint(item.account,true)}/></label>
            <div><button className="primary" disabled={busy}>Save account details</button></div>
          </form>
          <details><summary>Manual cash balance</summary><CashBalanceForm data={data} account={item.account} save={save}/></details>
          <details><summary>Reported balance{report&&!item.report?' · saved, superseded':''}</summary>
            <form key={report?.amountEur+'|'+report?.recordedOn+'|'+report?.source} className="form-grid" onSubmit={event=>{
              event.preventDefault();
              const fields=Object.fromEntries(new FormData(event.currentTarget));
              void save('account/valuation',{...fields,account:item.account,amountEur:String(fields.amountEur).trim().replace(',','.')});
            }}>
              <label>Reported balance in EUR<input name="amountEur" defaultValue={report?.amountEur??''} inputMode="decimal" required/></label>
              <label>Recorded date<input name="recordedOn" type="date" defaultValue={report?.recordedOn??date} required/></label>
              <label>Source<input name="source" defaultValue={report?.source??''} placeholder="Provider app or statement" minLength={2} maxLength={100} required/></label>
              <div><button disabled={busy}>Save reported balance</button> {report&&<button type="button" disabled={busy} onClick={()=>void save('account/valuation/remove',{account:item.account})}>Remove reported balance</button>}</div>
            </form>
          </details>
          {(statements.length>0||linked.length>0)&&<details><summary>Statements and VID records</summary>
            {statements.map(statement=><p key={statement.currency}>Swedbank {statement.position} balance · {statement.currency} · {statement.date}</p>)}
            {linked.map(record=><div key={record.id}><strong>{record.institution} · •••• {record.lastFour}</strong>
              {record.opened&&<p>Opened {record.opened}</p>}<VidAccountLink record={record} accounts={data.accounts} save={save} busy={busy}/>
            </div>)}
          </details>}
        </div>}
      </li>;
    })}
    {unlinked.map(record=>{
      const id='vid:'+record.id;
      const name=record.institution+' · •••• '+record.lastFour;
      return <li key={id}>
        <div className="account-summary"><span className="account-swatch" aria-hidden="true"/>
          <div className="account-summary-name"><strong>{name}</strong> <span className="badge">VID only</span><small>{[record.type,record.opened&&'Opened '+record.opened,'Awaiting a Ledger account link'].filter(Boolean).join(' · ')}</small></div>
          <strong className="account-amount">Not priced yet</strong>
          <button type="button" className="account-edit-button" aria-label={'Edit '+name} title={'Edit '+name} aria-expanded={editing===id} onClick={()=>toggle(id)}><Pencil size={17} aria-hidden="true"/></button>
        </div>
        {editing===id&&<div className="account-inline-editor"><VidAccountLink record={record} accounts={data.accounts} save={save} busy={busy} onSaved={()=>setEditing('')}/></div>}
      </li>;
    })}
    </ul>
  </section>;
}

export function CategorySettings({data,save,remove}:{data:Data;save:Save;remove:(id:string)=>Promise<boolean>}){
  const [direction,setDirection]=useState<'spending'|'income'>('spending');
  const [savingKey,setSavingKey]=useState(false);
  const categories=direction==='income'?data.incomeCategories:data.spendingCategories;
  async function saveKey(key:string|null){
    setSavingKey(true);
    try{return await save('categories/ai-key',{key});}
    finally{setSavingKey(false);}
  }
  return <section className="panel category-settings">
    <h2>Categories and rules</h2>
    <label><input type="checkbox" checked={data.categoryAiEnabled}
      onChange={event=>void save('categories/ai-preference',{enabled:event.target.checked})}/> Enable cloud AI for reviews, statement mapping and reporting</label>
    <p>Requested AI features send selected labels, column information, review evidence types, or report prompts through Korss Ledger to OpenAI. Automatic analysis after import is enabled separately for each custom view. Matching rules and confirmations are stored in your encrypted workspace.</p>
    <form className="inline-form" onSubmit={async event=>{
      event.preventDefault();
      const form=event.currentTarget;
      if(await saveKey(String(new FormData(form).get('key')??'')))form.reset();
    }}>
      <label>OpenAI API key<input name="key" type="password" autoComplete="new-password" spellCheck={false} required maxLength={503}
        placeholder={data.categoryOpenAiKeySaved?'Enter a replacement key':'sk-…'}/></label>
      <div><button disabled={savingKey}>{data.categoryOpenAiKeySaved?'Replace key':'Save key'}</button>
      {data.categoryOpenAiKeySaved&&<button type="button" disabled={savingKey} onClick={async event=>{
        const form=event.currentTarget.form;
        if(await saveKey(null))form?.reset();
      }}>Remove key</button>}</div>
    </form>
    <small>{data.categoryOpenAiKeySaved?'Personal key saved in your encrypted workspace.':'No personal key saved.'} When AI runs, the Ledger server receives your key to call OpenAI. Your key takes priority over the shared server key.</small>
    <label>Transaction direction<select value={direction} onChange={event=>setDirection(event.target.value==='income'?'income':'spending')}><option value="spending">Spending</option><option value="income">Income</option></select></label>
    <p>Rules apply to matching imported transactions, including past transactions. A category chosen on an individual transaction takes priority.</p>
    <form className="inline-form category-create-form" onSubmit={async event=>{
      event.preventDefault();
      const form=event.currentTarget;
      if(await save('categories/create',{...Object.fromEntries(new FormData(form)),direction}))form.reset();
    }}><label>New category<input name="name" required maxLength={60}/></label><button>Add category</button></form>
    <form className="inline-form category-match-form" onSubmit={async event=>{
      event.preventDefault();
      const form=event.currentTarget;
      if(await save('categories/rule',{...Object.fromEntries(new FormData(form)),direction}))form.reset();
    }}>
      <label className="category-match-names">Matching names<textarea aria-describedby="match-names-help" name="contains" required minLength={2} maxLength={3000} placeholder={'Merchant name\nAlternate statement label'}/><small id="match-names-help">One name per line</small></label>
      <label>Category<select name="category" aria-label="Category for description rule">{categories.map(category=><option key={category}>{category}</option>)}</select></label>
      <label>Match against<select name="matchMode"><option value="merchant">Merchant name</option><option value="phrase">Full statement description</option></select></label>
      <button>Save matching names</button>
    </form>
    {direction==='spending'&&<details><summary>Built-in matching names</summary><dl>{categories.map(category=><div key={category}><dt className="category-label"><CategoryIcon category={category}/>{category}</dt><dd>{defaultCategoryMatches[category]?.join(', ') || 'Add matching names for this category.'}</dd></div>)}</dl></details>}
    {data.rules.some(rule=>(rule.direction??'spending')===direction)&&<div className="category-rule-list">
      <div className="category-rule-columns" aria-hidden="true"><span>Matching name</span><span>Category</span><span/></div>
      {data.rules.filter(rule=>(rule.direction??'spending')===direction).map(rule=><form key={rule.id} className="category-rule-row" onSubmit={event=>{
        event.preventDefault();
        void save('categories/rule',{contains:rule.contains,direction,matchMode:rule.matchMode??'legacy',...Object.fromEntries(new FormData(event.currentTarget))});
      }}>
        <strong className="category-label"><CategoryIcon category={rule.category}/>{rule.contains}</strong>
        <select name="category" aria-label={'Category for '+rule.contains} defaultValue={rule.category}>{categories.map(category=><option key={category}>{category}</option>)}</select>
        <div className="category-rule-actions"><button>Update</button><button type="button" onClick={()=>void remove(rule.id)}>Remove</button></div>
      </form>)}
    </div>}
  </section>;
}
