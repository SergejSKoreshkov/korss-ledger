import {evolution,priceGrowth} from '@/lib/evolution';
import {instrumentId,shiftDay} from '@/lib/price-history';
import {taxDate} from '@/lib/money';
import { NextRequest,NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { previewImport,commitImport,deleteImport,state } from '@/lib/store';
import { requireAuth,sameOrigin,signIn,allowLogin,SESSION_COOKIE } from '@/lib/auth';
import { refreshQuotes,syncFx } from '@/lib/market';
import { csv } from '@/lib/csv';
import { exportDk } from '@/lib/vid';
export const runtime='nodejs';
export const maxDuration=120;
const yearSchema=z.coerce.number().int().min(2018).max(2100);
const decimal=z.string().regex(/^\d+(\.\d{1,30})?$/);
function output(body:unknown,status=200){return NextResponse.json(body,{status,headers:{'Cache-Control':'no-store'}});}
function attachment(text:string,name:string,type:string){return new NextResponse(text,{headers:{'Content-Type':type,'Content-Disposition':`attachment; filename="${name}"`,'Cache-Control':'no-store'}});}
async function handle(request:NextRequest,context:{params:Promise<{path:string[]}>}) {
 try {
  const path=(await context.params).path.join('/');
  if(request.method!=='GET')sameOrigin(request);
  if(path==='login'&&request.method==='POST'){
   if(!allowLogin('single-user'))return output({error:'Too many attempts. Try again in 15 minutes.'},429);
   const body=z.object({password:z.string().max(512)}).parse(await request.json());const token=signIn(body.password);if(!token)return output({error:'Incorrect password.'},401);
   const response=output({ok:true});response.cookies.set(SESSION_COOKIE,token,{httpOnly:true,secure:request.nextUrl.protocol==='https:',sameSite:'strict',path:'/',maxAge:43200});return response;
  }
  requireAuth(request);
  const year=yearSchema.parse(request.nextUrl.searchParams.get('year')||new Date().getFullYear());
  if(path==='account/display'&&request.method==='POST'){
   const b=z.object({account:z.string().min(1).max(100),displayName:z.string().trim().min(1).max(80),color:z.string().regex(/^#[0-9a-f]{6}$/i)}).parse(await request.json());
   await db.accountSetting.upsert({where:{account:b.account},create:b,update:{displayName:b.displayName,color:b.color}});return output({ok:true});
 }
 if(path==='daily'&&request.method==='POST'){
   const b=z.object({kind:z.enum(['EXPENSE','INCOME','INTERNAL']),account:z.string().trim().min(1).max(100),destination:z.string().optional(),date:z.iso.date(),amount:z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),description:z.string().trim().min(1).max(200),category:z.string().max(60).optional()}).parse(await request.json());
   if(Number(b.amount)<=0)throw Error('Enter a positive amount.');
   if(b.kind==='INTERNAL'&&(!b.destination?.trim()||b.destination===b.account))throw Error('Choose a different destination account.');
   const group=crypto.randomUUID();
   await db.$transaction(async tx=>{
     const entries=b.kind==='INTERNAL'?[{account:b.account,sign:'-'},{account:b.destination!,sign:''}]:[{account:b.account,sign:b.kind==='EXPENSE'?'-':''}];
     for(const entry of entries){
       const event={account:entry.account,date:b.date+'T12:00:00Z',kind:b.kind,description:b.description,symbol:'EUR',assetClass:'cash',currency:'EUR',gross:b.amount,quantity:b.amount,valueEur:b.amount,fee:'0',legs:[{asset:'cash:EUR',quantity:entry.sign+b.amount}],warnings:[],sourceIds:[],rawKind:'manual',group};
       const saved=await tx.manualEntry.create({data:{event}});
       if(b.kind==='EXPENSE'&&b.category)await tx.expenseCategory.create({data:{eventId:saved.id,category:b.category}});
     }
     await tx.auditLog.create({data:{action:'daily.create',detail:{group,kind:b.kind}}});
   });return output({ok:true});
 }
 if(path==='export/evidence'&&request.method==='GET'){
   const current=await state(year);
   const [history,decisions,files]=await Promise.all([db.auditLog.findMany(),db.review.findMany(),db.importBatch.findMany({where:{status:'committed'},select:{filename:true,sha256:true,scope:true}})]);
   return attachment(JSON.stringify({generated:new Date().toISOString(),year,report:current.tax,accounts:current.accounts,rates:current.rates,decisions,history,files,events:current.events.filter(e=>Number(e.date.slice(0,4))<=year)},null,2),'tax-evidence-'+year+'.json','application/json');
 }
 if(path==='manual'&&request.method==='POST'){
 const b=z.object({date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),description:z.string().min(1).max(200),kind:z.enum(['EXPENSE','REFUND','TRANSFER_IN']),account:z.string().min(1).max(50),symbol:z.string().regex(/^[A-Z0-9._-]{1,30}$/),assetClass:z.enum(['stock','crypto','cash']),quantity:decimal,gross:decimal,basisEur:decimal.optional()}).parse(await request.json());
 const expense=b.kind!=='TRANSFER_IN';const key=(expense?'cash':b.assetClass)+':'+(expense?'EUR':b.symbol);const quantity=expense?b.gross:b.quantity;
 const event={...b,date:b.date+'T12:00:00.000Z',currency:'EUR',fee:'0',valueEur:b.gross,legs:[{asset:key,quantity:b.kind==='EXPENSE'?'-'+quantity:quantity}],sourceIds:[],warnings:!expense&&!b.basisEur?['Manual holding needs documented acquisition cost before disposal.']:[],rawKind:'manual'};
 const saved=await db.manualEntry.create({data:{event}});return output({id:saved.id});
 }
 if(path.startsWith('manual/')&&request.method==='DELETE'){await db.$transaction(async tx=>{const row=await tx.manualEntry.findUniqueOrThrow({where:{id:path.slice(7)}});const group=(row.event as {group?:string}).group;if(group)await tx.manualEntry.deleteMany({where:{event:{path:['group'],equals:group}}});else await tx.manualEntry.delete({where:{id:row.id}});await tx.auditLog.create({data:{action:'daily.delete',detail:{id:row.id,group:group||null}}});});return output({ok:true});}
 if(path==='source'&&request.method==='GET'){const id=request.nextUrl.searchParams.get('id')||'';return output(await db.rawRow.findMany({where:{fingerprint:{in:id.split(',').slice(0,100)}},select:{line:true,data:true,batch:{select:{filename:true}}}}));}
 if(path==='portfolio/history'&&request.method==='GET'){
   const account=z.string().max(100).parse(request.nextUrl.searchParams.get('account')||'');
   const days=z.coerce.number().int().min(7).max(365).parse(request.nextUrl.searchParams.get('days')||'90');
   const end=shiftDay(taxDate(new Date().toISOString()),-1), first=shiftDay(end,1-days);
   const current=await state(year);
   const mappings=await db.assetSetting.findMany();
   const ids=new Map(mappings.map(m=>[instrumentId(m.key,m.provider,m.provider==='manual'?null:m.providerId),m.key]));
   const [records,jobs]=await Promise.all([
     db.priceObservation.findMany({where:{instrument:{in:[...ids.keys()]},day:{lte:end}}}),
     db.priceJob.findMany({where:{instrument:{in:[...ids.keys()]}}})
   ]);
   const points=records.map(p=>({key:ids.get(p.instrument)!,day:p.day,price:p.priceEur.toString(),source:p.source}));
   const byKey=new Map<string,typeof points>();
   for(const p of points){const list=byKey.get(p.key)||[];list.push(p);byKey.set(p.key,list);}
   const held=new Set(current.holdings.filter(h=>account?h.account===account:/:(revolut|cdc)$/.test(h.account)).map(h=>h.key));
   const growth=[...held].sort().map(key=>({key,change:priceGrowth(byKey.get(key)||[],first,end)}));
   return output({history:evolution(current.events,points,end,days,account),growth,errors:jobs.filter(j=>j.error).map(j=>({key:ids.get(j.instrument),error:j.error})),latestCheck:jobs.reduce<string|null>((date,j)=>!date||j.attemptedAt.toISOString()>date?j.attemptedAt.toISOString():date,null)});
 }
 if(path==='state'&&request.method==='GET')return output(await state(year));
  if(path==='logout'&&request.method==='POST'){const response=output({ok:true});response.cookies.delete(SESSION_COOKIE);return response;}
  if(path==='imports/preview'&&request.method==='POST'){
   if(Number(request.headers.get('content-length')||0)>16*1024*1024)throw new Error('Upload limit is 15 MB.');
   const form=await request.formData();const file=form.get('file');const scope=z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/).parse(form.get('scope')||'main');
   if(!(file instanceof File))throw new Error('Choose a CSV, XML or screenshot.');return output(await previewImport(file.name,Buffer.from(await file.arrayBuffer()),scope,z.array(z.string().max(64)).max(30).parse(form.getAll('selected'))));
  }
  if(path==='imports/commit'&&request.method==='POST'){const body=z.object({ids:z.array(z.string()).min(1).max(30)}).parse(await request.json());return output(await commitImport(body.ids));}
  if(path.startsWith('imports/')&&request.method==='DELETE')return output(await deleteImport(path.slice(8)));
  if(path==='review'&&request.method==='POST'){
   const body=z.object({eventId:z.string(),kind:z.enum(['BUY','SELL','SWAP','REWARD','CASHBACK','DIVIDEND','FEE','DEPOSIT','WITHDRAWAL','TRANSFER_IN','TRANSFER_OUT','INTERNAL','EXPENSE','REFUND','CORPORATE','OTHER']).optional(),basisEur:decimal.nullable().optional(),receivedAt:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),treatment:z.enum(['unresolved','income','exempt','rebate','zero-basis','reviewed']).optional(),note:z.string().min(5).max(2000)}).parse(await request.json());
   await db.$transaction([db.review.upsert({where:{eventId:body.eventId},create:body,update:body}),db.auditLog.create({data:{action:'review.save',detail:body}})]);return output({ok:true});
  }
  if(path==='category'&&request.method==='POST'){
   const body=z.object({eventId:z.string(),category:z.string().min(1).max(60),contains:z.string().max(100).optional()}).parse(await request.json());
   await db.expenseCategory.upsert({where:{eventId:body.eventId},create:{eventId:body.eventId,category:body.category},update:{category:body.category}});
   if(body.contains)await db.categoryRule.upsert({where:{contains:body.contains.toLowerCase()},create:{contains:body.contains.toLowerCase(),category:body.category},update:{category:body.category}});return output({ok:true});
  }
  if(path==='asset'&&request.method==='POST'){
   const body=z.object({key:z.string(),name:z.string().max(120).optional(),provider:z.enum(['manual','coingecko','alphavantage']),providerId:z.string().max(100).nullable().optional(),manualPrice:decimal.nullable().optional(),priceDate:z.iso.date().nullable().optional()}).parse(await request.json());
   await db.$transaction(async tx=>{
     const prior=await tx.assetSetting.findUnique({where:{key:body.key}});
     await tx.assetSetting.upsert({where:{key:body.key},create:body,update:body});
     if(prior&&(prior.provider!==body.provider||(body.providerId!==undefined&&prior.providerId!==body.providerId)))await tx.quote.deleteMany({where:{assetKey:body.key}});
     if(body.provider==='manual'&&body.priceDate&&body.manualPrice){
       const instrument=instrumentId(body.key,'manual',null),day=body.priceDate;
       await tx.priceObservation.upsert({where:{instrument_day:{instrument,day}},create:{instrument,day,priceEur:body.manualPrice,source:'Manual'},update:{priceEur:body.manualPrice,source:'Manual'}});
     }
   });return output({ok:true});
  }
  if(path==='account'&&request.method==='POST'){
   const body=z.object({account:z.string(),regime:z.enum(['ordinary','investment']),effectiveOn:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),evidence:z.string().nullable(),openingContributionEur:decimal.nullable()}).parse(await request.json());
   if(body.regime==='investment'&&(!body.effectiveOn||!body.evidence||body.openingContributionEur===null))throw new Error('Registration date, evidence and opening contribution balance are required.');
   await db.$transaction([db.accountSetting.upsert({where:{account:body.account},create:body,update:body}),db.auditLog.create({data:{action:'account.regime',detail:body}})]);return output({ok:true});
  }
  if(path==='settings'&&request.method==='POST'){
   const body=z.object({personalCode:z.string().regex(/^(\d{11})?$/),name:z.string().max(120),email:z.string().max(120),phone:z.string().max(30),costMethod:z.enum(['FIFO','AVERAGE']),costMethodSince:z.number().int().min(2000).max(2100)}).parse(await request.json());
   const old=await db.appSetting.findUnique({where:{id:'main'}});if(old&&old.costMethod!==body.costMethod&&new Date().getFullYear()-old.costMethodSince<10&&await db.rawRow.count())throw new Error('The saved cost method is within its ten-year commitment. Review the historical method before changing it.');
   await db.appSetting.upsert({where:{id:'main'},create:{id:'main',...body},update:body});return output({ok:true});
  }
  if(path==='fx'&&request.method==='POST'){
   const body=z.object({date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),currency:z.string().regex(/^[A-Z]{3}$/),unitsPerEur:decimal,source:z.string().min(5).max(1000),verified:z.boolean()}).parse(await request.json());
   if(Number(body.unitsPerEur)<=0)throw new Error('Rate must be positive.');await db.fxRate.upsert({where:{date_currency:{date:body.date,currency:body.currency}},create:body,update:body});return output({ok:true});
  }
  if(path==='fx/sync'&&request.method==='POST'){const current=await state(year);return output(await syncFx(current.events,year));}
  if(path==='quotes/refresh'&&request.method==='POST')return output(await refreshQuotes());
  if(path==='export/dk'&&request.method==='GET'){
   const current=await state(year);const quarter=request.nextUrl.searchParams.get('quarter');const q=quarter?z.coerce.number().int().min(1).max(4).parse(quarter):null;
   return attachment(exportDk(current.tax,current.settings,q),`VID-DK-${year}${q?'-Q'+q:''}.xml`,'application/xml; charset=utf-8');
  }
  if(path==='export/tax'&&request.method==='GET'){const current=await state(year);return attachment(csv(current.tax.lines.map(l=>({...l,warnings:l.warnings.join(' | ')}))),`tax-workings-${year}.csv`,'text/csv; charset=utf-8');}
  if(path==='export/income'&&request.method==='GET'){const current=await state(year);return attachment(csv(current.tax.income),`D2-income-worksheet-${year}.csv`,'text/csv; charset=utf-8');}
  if(path==='export/expenses'&&request.method==='GET'){const current=await state(year);return attachment(csv(current.expenses.rows),`expenses-${year}.csv`,'text/csv; charset=utf-8');}
  return output({error:'Not found'},404);
 } catch(e) {const message=e instanceof Error?e.message:'Request failed.';return output({error:message==='UNAUTHORIZED'?'Sign in to continue.':message},message==='UNAUTHORIZED'?401:400);}
}
export const GET=handle;export const POST=handle;export const DELETE=handle;
