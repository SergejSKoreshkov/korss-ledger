import {requestLedgerAi} from './category-ai-client';
import {customViewAiDraft,customViewAiInput,customViewAiMatches} from './custom-views-ai';
import {currentSuggestion,getCustomView,unassignedViewRows,viewTransactions} from './custom-views';
import {state} from './vault-workspace';
import type {ClientVault} from './vault-client';

export async function draftCustomView(vault:ClientVault,year:number,prompt:string){
 const {data,key}=await vault.read(workspace=>({data:state(workspace,year),key:workspace.categoryOpenAiKey}));
 if(!data.categoryAiEnabled)throw Error('Enable cloud AI in Settings before requesting a draft.');
 const input=customViewAiInput.parse({purpose:'setup',prompt,spending:data.spendingCategories.slice(0,45),income:data.incomeCategories.slice(0,45)});
 return customViewAiDraft.parse(await requestLedgerAi(vault,'views/ai',input,key));
}

async function analyzeBatch(vault:ClientVault,id:string,year:number,importIds?:string[]){
 const snapshot=await vault.read(workspace=>{
  if(!workspace.categoryAiEnabled)return;
  const view=getCustomView(workspace,id);
  if(importIds&&!view.autoAi)return;
  const data=state(workspace,year);
  const reviewIds=new Set(view.reviewed);
  const pending=new Map(view.suggestions.map(item=>[item.eventId,item]));
  const imported=importIds?new Set(workspace.rows.filter(item=>importIds.includes(item.batchId)).map(item=>item.fingerprint)):undefined;
  const seen=new Map<string,{merchant:string;category:string;direction:'spending'|'income';ids:string[]}>();
  for(const row of unassignedViewRows(view,viewTransactions(workspace,data,true))){
   if(reviewIds.has(row.event.id)||currentSuggestion(pending.get(row.event.id),row)||(!imported&&!row.day.startsWith(String(year)))||
    (imported&&!row.event.sourceIds.some(source=>imported.has(source))))continue;
   const merchant=data.categoryHints[row.event.id];
   if(!merchant||merchant.length>80||row.category.length>80)continue;
   const key=JSON.stringify([merchant,row.category,row.direction]);
   const known=seen.get(key);
   if(known)known.ids.push(row.event.id);
   else if(seen.size<16)seen.set(key,{merchant,category:row.category,direction:row.direction,ids:[row.event.id]});
  }
  return {view,key:workspace.categoryOpenAiKey,entries:[...seen.values()]};
 });
 if(!snapshot?.entries.length)return null;
 const {view,key,entries}=snapshot;
 const input=customViewAiInput.parse({purpose:'match',view:view.name,groups:view.groups.map(item=>item.name),
  entries:entries.map(({merchant,category,direction})=>({merchant,category,direction}))});
 const {matches}=customViewAiMatches.parse(await requestLedgerAi(vault,'views/ai',input,key));
 return vault.update(workspace=>{
  const current=getCustomView(workspace,id);
  if(!workspace.categoryAiEnabled||workspace.categoryOpenAiKey!==key||current.name!==view.name||
   JSON.stringify([current.direction,current.categories,current.groups])!==JSON.stringify([view.direction,view.categories,view.groups])||(importIds&&!current.autoAi))return null;
  const data=state(workspace,year);
  const eligible=new Map(unassignedViewRows(current,viewTransactions(workspace,data,true)).map(row=>[row.event.id,row]));
  const considered=new Set(entries.flatMap(entry=>entry.ids.filter(id=>{
   const row=eligible.get(id);
   return row&&row.category===entry.category&&row.direction===entry.direction&&data.categoryHints[id]===entry.merchant;
  })));
  current.suggestions=current.suggestions.filter(item=>!considered.has(item.eventId)||currentSuggestion(item,eligible.get(item.eventId)!));
  const reviewed=new Set([...current.reviewed,...current.suggestions.map(item=>item.eventId)]);
  let count=0;
  for(const match of matches){
   const entry=entries[match.entry],group=view.groups[match.group];
   if(!entry||!group)continue;
   for(const eventId of entry.ids){
    const row=eligible.get(eventId);
    if(!row||reviewed.has(eventId)||row.direction!==entry.direction||row.category!==entry.category||data.categoryHints[eventId]!==entry.merchant)continue;
    reviewed.add(eventId);
    current.suggestions.push({eventId,groupId:group.id,merchant:entry.merchant,category:entry.category,direction:entry.direction,reason:match.reason});
    count++;
   }
  }
  // An abstention is final for this configuration, so the next run can reach a fresh batch.
  const abstained=[...considered].filter(id=>!reviewed.has(id));
  current.reviewed=[...new Set([...current.reviewed,...abstained])];
  return {suggested:count,reviewed:count+abstained.length};
 });
}

export async function analyzeCustomView(vault:ClientVault,id:string,year:number,importIds?:string[]){
 let suggested=0,reviewed=0;
 for(;;){
   const batch=await analyzeBatch(vault,id,year,importIds);
   if(!batch?.reviewed)return {suggested,reviewed};
   suggested+=batch.suggested;
   reviewed+=batch.reviewed;
 }
}
