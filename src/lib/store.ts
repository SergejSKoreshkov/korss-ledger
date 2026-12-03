import {identifyRows} from './duplicates';
import {discover} from './catalog';
import { Prisma } from '@prisma/client';
import { db } from './db';
import { parseStatement,hash } from './parser';
import { normalize } from './normalize';
import { calculateYear,positions,expenseSummary } from './engine';
import type { SourceRow,Format,ReviewValue } from './types';
import { D } from './money';
async function upgradeOverlapIndex(){
 if(!await db.rawRow.findFirst({where:{overlapKey:null},select:{id:true}}))return;
 await db.$transaction(async tx=>{
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(810422)`;
  if(await tx.rawRow.findFirst({where:{overlapKey:null},select:{id:true}}))await rebuildRows(tx);
 },{timeout:120000});
}
export async function previewImport(filename:string,bytes:Buffer,scope:string,selection:string[]=[]) {
 await upgradeOverlapIndex();
 const sha256=hash(bytes), parsed=parseStatement(filename,bytes,scope), format=parsed.format;
 const detected=discover(normalize(parsed.rows));
 const summary={...parsed.summary,detected,warnings:parsed.warnings,sample:parsed.rows.slice(0,5).map(r=>r.data),format};
 const record={filename,sha256,scope,format,rowCount:parsed.rows.length,raw:new Uint8Array(bytes),preview:summary as Prisma.InputJsonValue};
 // No-op conflict update lets concurrent uploads resolve to the same database record.
 const batch=await db.importBatch.upsert({where:{sha256_scope_format:{sha256,scope,format}},create:record,update:{sha256},select:{id:true,status:true}});
 const known=new Set((await db.rawRow.findMany({where:{scope,format},select:{overlapKey:true}})).map(r=>r.overlapKey));
 const selected=await db.importBatch.findMany({where:{id:{in:selection},scope,format,status:'preview'},select:{filename:true,raw:true}});
 for(const item of selected)for(const {key} of identifyRows(parseStatement(item.filename,Buffer.from(item.raw),scope).rows))known.add(key);
 const matches=identifyRows(parsed.rows).filter(({key})=>known.has(key)).length;
 const duplicate=batch.status==='committed'||selection.includes(batch.id);
 return {id:batch.id,status:batch.status,duplicate,preview:{...summary,added:parsed.rows.length-matches,duplicates:matches}};
}
async function rebuildRows(tx:Prisma.TransactionClient) {
 const batches=await tx.importBatch.findMany({where:{status:'committed'},orderBy:[{createdAt:'asc'},{id:'asc'}]});
 const identities=new Map((await tx.rowIdentity.findMany()).map(r=>[r.key,r.fingerprint]));
 const reserved=new Set(identities.values());
 const newIds:{key:string;fingerprint:string}[]=[];
 const unique=new Set<string>();const data:Prisma.RawRowCreateManyInput[]=[];
 for(const batch of batches){
  for(const {key,row} of identifyRows(parseStatement(batch.filename,Buffer.from(batch.raw),batch.scope).rows)){
   if(unique.has(key))continue;unique.add(key);
   const fingerprint=identities.get(key)||(reserved.has(row.fingerprint)?hash('overlap|'+key):row.fingerprint);
   if(!identities.has(key)){newIds.push({key,fingerprint});reserved.add(fingerprint);}
   data.push({...row,fingerprint,overlapKey:key,batchId:batch.id,data:row.data as Prisma.InputJsonValue});
  }
 }
 // Reserve existing event references across source deletion and later re-import.
 for(let i=0;i<newIds.length;i+=500)await tx.rowIdentity.createMany({data:newIds.slice(i,i+500)});
 await tx.rawRow.deleteMany();
 for(let offset=0;offset<data.length;offset+=500)await tx.rawRow.createMany({data:data.slice(offset,offset+500)});
 const catalog=discover(normalize(data.map(r=>({...r,format:r.format as Format,data:r.data as SourceRow['data']}))));
 await tx.accountSetting.createMany({data:catalog.accounts.map(account=>({account})),skipDuplicates:true});
 await tx.assetSetting.createMany({data:catalog.assets.map(key=>({key})),skipDuplicates:true});
 return data.length;
}
export async function commitImport(ids:string[]) {
 return db.$transaction(async tx=>{
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(810422)`;
  ids=[...new Set(ids)];
  const before=await tx.rawRow.count();
  const found=await tx.importBatch.findMany({where:{id:{in:ids}}});if(found.length!==ids.length)throw new Error('An import was not found.');
  await tx.importBatch.updateMany({where:{id:{in:ids}},data:{status:'committed',committedAt:new Date()}});
  const count=await rebuildRows(tx);const added=count-before,duplicates=found.reduce((n,f)=>n+f.rowCount,0)-added;await tx.auditLog.create({data:{action:'import.commit',detail:{ids,uniqueRows:count,added,duplicates}}});return {uniqueRows:count,added,duplicates};
 },{timeout:120000});
}
export async function deleteImport(id:string) {
 return db.$transaction(async tx=>{await tx.$executeRaw`SELECT pg_advisory_xact_lock(810422)`;await tx.importBatch.delete({where:{id}});const count=await rebuildRows(tx);await tx.auditLog.create({data:{action:'import.delete',detail:{id}}});return {uniqueRows:count};},{timeout:120000});
}
export async function state(year:number) {
 await upgradeOverlapIndex();
 const [raw,reviews,fx,policies,categories,rules,imports,quotes,assets,settings,manual]=await Promise.all([
  db.rawRow.findMany(),db.review.findMany(),db.fxRate.findMany(),db.accountSetting.findMany(),db.expenseCategory.findMany(),db.categoryRule.findMany(),
  db.importBatch.findMany({select:{id:true,filename:true,format:true,status:true,rowCount:true,preview:true,scope:true,createdAt:true},orderBy:{createdAt:'desc'}}),
  db.quote.findMany(),db.assetSetting.findMany(),db.appSetting.upsert({where:{id:'main'},create:{id:'main'},update:{}}),db.manualEntry.findMany()
 ]);
 const reviewMap=Object.fromEntries(reviews.map(r=>[r.eventId,{...r,basisEur:r.basisEur?.toString()}])) as Record<string,ReviewValue>;
 const rows=raw.map(r=>({...r,format:r.format as Format,data:r.data as SourceRow['data']}));const events=[...normalize(rows,reviewMap),...manual.map(m=>({...m.event as import('./types').Event,id:m.id}))].sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
 const catalog=discover(events);
 // Backfill older databases on first read, preserving all user-edited tracking metadata.
 const missingAccounts=catalog.accounts.filter(key=>!policies.some(p=>p.account===key));
 const missingAssets=catalog.assets.filter(key=>!assets.some(a=>a.key===key));
 if(missingAccounts.length||missingAssets.length){
   await db.$transaction([db.accountSetting.createMany({data:missingAccounts.map(account=>({account})),skipDuplicates:true}),db.assetSetting.createMany({data:missingAssets.map(key=>({key})),skipDuplicates:true})]);
   policies.splice(0,policies.length,...await db.accountSetting.findMany());
   assets.splice(0,assets.length,...await db.assetSetting.findMany());
 }
 const rates=fx.map(r=>({...r,unitsPerEur:r.unitsPerEur.toString()}));const accounts=policies.map(p=>({...p,openingContributionEur:p.openingContributionEur?.toString()??null}));
 const holdings=positions(events).map(p=>{
  const setting=assets.find(a=>a.key===p.key);const quote=quotes.find(q=>q.assetKey===p.key);const eurCash=p.key==='cash:EUR';
  const price=setting?.provider==='manual'?setting.manualPrice?.toString():quote?.priceEur.toString();const chosen=eurCash?'1':price;
  return {...p,name:setting?.name||p.key.split(':')[1],price:chosen??null,value:chosen?D(p.quantity).mul(chosen).toFixed(2):null,provider:eurCash?'EUR':setting?.provider||'unmapped',providerId:setting?.providerId||'',asOf:setting?.provider==='manual'?setting.priceDate:quote?.asOf.toISOString(),stale:quote?Date.now()-quote.asOf.getTime()>48*60*60*1000:false};
 });
 const tax=calculateYear(events,year,rates,accounts,settings.costMethod);const expenses=expenseSummary(events,year,Object.fromEntries(categories.map(c=>[c.eventId,c.category])),rules);
 const issues=events.filter(e=>e.warnings.length).map(e=>({eventId:e.id,date:e.date,description:e.description,kind:e.kind,symbol:e.symbol,warnings:e.warnings,treatment:e.treatment,basisEur:e.basisEur}));
 return {year,years:[...new Set(events.map(e=>Number(e.date.slice(0,4))).concat(year))].sort((a,b)=>b-a),events,holdings,tax,expenses,issues,imports,settings,rules,accounts,rates,assets:assets.map(a=>({...a,manualPrice:a.manualPrice?.toString()})),statistics:{events:events.length,rawRows:raw.length,valuedAssets:holdings.filter(h=>h.value!==null).length,unpricedAssets:holdings.filter(h=>h.value===null).length,portfolioValue:holdings.reduce((s,h)=>s.plus(h.value||0),D(0)).toFixed(2)}};
}
