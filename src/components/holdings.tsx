'use client';
import {useMemo,useState} from 'react';
import {Search} from 'lucide-react';
import {accountName} from '@/lib/catalog';
import type {AssetLookup} from '@/lib/market-identity';
import type {state} from '@/lib/vault-workspace';
import {AssetLabel} from './asset-label';

type Data=ReturnType<typeof state>;
type Holding=Data['holdings'][number];
type Sort='value'|'name'|'price'|'quantity'|'account';
const money=new Intl.NumberFormat('en-IE',{style:'currency',currency:'EUR'});
const number=new Intl.NumberFormat('en-IE',{maximumFractionDigits:8});
const title=(value:number|null)=>value===null?'Unavailable':money.format(value);
const sorts:Record<Sort,string>={value:'Market value',name:'Asset name',price:'Price',quantity:'Quantity',account:'Account'};

export function Holdings({rows,onEdit,lookup,accounts}:{rows:Holding[];onEdit:(id:string)=>void;lookup:AssetLookup;accounts:Data['accounts']}){
 const [query,setQuery]=useState('');
 const [sort,setSort]=useState<Sort>('value');
 const [ascending,setAscending]=useState(false);
 const names=useMemo(()=>new Map(accounts.map(account=>[account.account,account.displayName||accountName(account.account)])),[accounts]);
 const filtered=rows.map(row=>({row,asset:lookup(row.key),account:names.get(row.account)||accountName(row.account)}))
  .filter(({row,asset,account})=>[asset.name,asset.ticker,account,row.provider,row.key.split(':')[0]].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  .sort((a,b)=>{
    if(sort==='name'||sort==='account')return (sort==='name'?a.asset.name.localeCompare(b.asset.name):a.account.localeCompare(b.account))*(ascending?1:-1);
    const left=a.row[sort],right=b.row[sort];
    if(left===null||right===null)return left===right?0:left===null?1:-1;
    return (Number(left)-Number(right))*(ascending?1:-1);
  });
 return <>
  <div className="holdings-controls section-controls">
   <label className="holding-search">Search holdings<span><Search size={16} aria-hidden="true"/><input type="search" value={query} onChange={event=>setQuery(event.target.value)} placeholder="Asset, ticker or account"/></span></label>
   <label>Sort by<select value={sort} onChange={event=>{
    const value=event.target.value as Sort;setSort(value);setAscending(value==='name'||value==='account');
   }}>{Object.entries(sorts).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
   <label>Order<select value={ascending?'ascending':'descending'} onChange={event=>setAscending(event.target.value==='ascending')}>
    <option value="ascending">{sort==='name'||sort==='account'?'A to Z':'Low to high'}</option>
    <option value="descending">{sort==='name'||sort==='account'?'Z to A':'High to low'}</option>
   </select></label>
   <small role="status">{filtered.length} of {rows.length} holdings</small>
  </div>
  <div className="table-wrap"><table className="responsive-records">
   <thead><tr><th>Asset</th><th>Account</th><th>Quantity</th><th>Price</th><th>Value</th><th>Source</th></tr></thead>
   <tbody>{filtered.map(({row,account})=><tr key={row.account+':'+row.key}>
    <td data-label="Asset"><button className="table-link" onClick={()=>onEdit(row.key)}><AssetLabel assetKey={row.key} lookup={lookup}/></button></td>
    <td data-label="Account">{account}</td><td data-label="Quantity">{number.format(Number(row.quantity))}{row.warning&&<small className="negative">Review balance</small>}</td>
    <td data-label="Price">{title(row.price===null?null:Number(row.price))}</td><td data-label="Value"><strong>{title(row.value===null?null:Number(row.value))}</strong></td>
    <td data-label="Source"><span className={'badge '+(row.price===null?'amber':'')}>{row.price===null?'Price unavailable':row.provider}</span>
      {row.asOf&&<small>{row.asOf.slice(0,10)}{row.stale?' · stale':''}</small>}</td>
   </tr>)}</tbody>
  </table></div>
  {!filtered.length&&<p>{rows.length?'No holdings match your search.':'Import a statement or add a holding to see it here.'}</p>}
 </>;
}
