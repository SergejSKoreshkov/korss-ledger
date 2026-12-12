'use client';
import Image from 'next/image';
import {useEffect,useMemo,useRef,useState} from 'react';
import {Banknote,ChartNoAxesCombined,Coins,Diamond,Layers3} from 'lucide-react';
import type {ClientVault} from '@/lib/vault-client';
import {resolveMarket,type MarketRequest} from '@/lib/market-feeds';
import {assetName,type AssetLookup,type MarketIdentity} from '@/lib/market-identity';
import type {state} from '@/lib/vault-workspace';

type Data=ReturnType<typeof state>;

export function useAssetLookup(vault:ClientVault,data:Data|null,enabled:boolean):AssetLookup {
  const cache=useRef(new Map<string,MarketIdentity|null>());
  const [results,setResults]=useState<Record<string,MarketIdentity>>({});
  const assets=useMemo(()=>new Map(data?.assets.map(item=>[item.key,item])),[data]);
  const signature=useMemo(()=>{
    if(!data||!enabled)return '';
    const currencies=new Map<string,Set<string>>();
    for(const event of data.events){
      const iso=(event.execution??event.statementValuation)?.currency;
      if(!iso)continue;
      const key=event.assetClass+':'+event.symbol;
      const existing=currencies.get(key)??new Set<string>();
      existing.add(iso);currencies.set(key,existing);
    }
    const keys=new Set([...data.holdings.map(item=>item.key),...assets.keys()]);
    const candidates=[...keys].flatMap(key=>{
      const asset=assets.get(key);
      const request=resolveMarket(key,asset?.marketCurrency?[asset.marketCurrency]:[...currencies.get(key)??[]],asset?.marketSymbol);
      return request&&request.provider!=='fx'?[{key,request}]:[];
    });
    return JSON.stringify(candidates);
  },[data,assets,enabled]);
  useEffect(()=>{
    if(!signature)return;
    const controller=new AbortController();
    const planned=JSON.parse(signature) as {key:string;request:MarketRequest}[];
    const identityKey=(request:MarketRequest)=>request.provider+'|'+request.symbol;
    const needs=[...new Map(planned.filter(item=>!cache.current.has(identityKey(item.request))).map(item=>[identityKey(item.request),item.request])).values()];
    function refresh(){
      const available=planned.flatMap(({key,request})=>{
        const identity=cache.current.get(identityKey(request));
        return identity?[[key,identity] as const]:[];
      });
      setResults(Object.fromEntries(available));
    }
    async function fetchIdentities(){
      refresh();
      for(let offset=0;offset<needs.length;offset+=12){
        const group=needs.slice(offset,offset+12);
        const response=await fetch('/api/market/identities',{method:'POST',signal:controller.signal,
          headers:{'Content-Type':'application/json','X-Ledger-Account':vault.accountId()},body:JSON.stringify(group)});
        if(!response.ok||controller.signal.aborted)return;
        const identities=await response.json() as (MarketIdentity|null)[];
        if(controller.signal.aborted)return;
        group.forEach((request,index)=>cache.current.set(identityKey(request),identities[index]??null));
        refresh();
      }
    }
    void fetchIdentities().catch(()=>undefined);
    return ()=>controller.abort();
  },[signature,vault]);
  return key=>assetName(key,assets.get(key)?.name,results[key]);
}

export function AssetLabel({assetKey,lookup}:{assetKey:string;lookup:AssetLookup}){
  const asset=lookup(assetKey);
  const [failed,setFailed]=useState('');
  const kind=assetKey.split(':')[0];
  const Icon=kind==='crypto'?Coins:kind==='cash'||kind==='bond'?Banknote:kind==='metal'?Diamond:kind==='fund'?Layers3:ChartNoAxesCombined;
  return <span className="asset-identity">
    <span className="asset-identity-icon" aria-hidden="true">
      {asset.image&&asset.image!==failed?<Image unoptimized src={asset.image} alt="" width={24} height={24} loading="lazy" referrerPolicy="no-referrer" onError={()=>setFailed(asset.image??'')}/>:<Icon size={16}/>}
    </span>
    <span><span>{asset.name}</span>{asset.name.toUpperCase()!==asset.ticker&&<small>{asset.ticker}</small>}</span>
  </span>;
}
