import {z} from 'zod';
import {positions} from './engine';
import {taxDate,D,isFiat} from './money';
import {state,type VaultWorkspace} from './vault-workspace';
import {check,id,operations,small,write,year} from './mcp-action';
import type {Event} from './types';

const event=z.strictObject({year,eventId:id});
const entry=(e:Event)=>taxDate(e.date)+' · '+e.account+' · '+e.legs[0]?.quantity+' '+e.legs[0]?.asset+' · '+small(e.description);
function findEntry(w:VaultWorkspace,v:z.output<typeof event>){
 const data=state(w,v.year);
 const item=data.events.find(e=>e.id===v.eventId&&taxDate(e.date).startsWith(String(v.year)));
 check(item&&item.legs.length===1&&item.snapshotQuantity===undefined,'Choose a single movement in this year.');
 return {data,item};
}
const today=()=>taxDate(new Date().toISOString());
const decimal=z.string().regex(/^\d{1,15}(?:\.\d{1,30})?$/);
const date=z.iso.date();
const color=z.string().regex(/^#[0-9a-f]{6}$/i);

const instrument=z.strictObject({account:id,assetClass:z.enum(['stock','fund','bond','crypto','metal']),
 symbol:z.string().regex(/^[A-Z0-9._-]{1,30}$/),description:z.string().trim().min(1).max(200)});
const activity=instrument.extend({
 kind:z.enum(['BUY','SELL','DIVIDEND']),at:z.iso.datetime().describe('Actual transaction timestamp in UTC'),
 grossEur:decimal.describe('Total EUR amount before fees or withholding'),country:z.string().regex(/^[A-Z]{2}$/),
 quantity:decimal.optional(),feeEur:decimal.optional(),withholdingEur:decimal.optional()
});

export const transactionTools=[
 write('record_investment_activity','Record a completed EUR purchase, sale or dividend. Trades need quantity. Dividends need withholdingEur. No order is placed.',
  activity,async(w,v)=>{
   const at=new Date(v.at).toISOString();
   const data=state(w,Number(taxDate(at).slice(0,4)));
   const {account,kind,assetClass,symbol,country,description}=v;
   const asset=assetClass+':'+symbol;
   const dividend=kind==='DIVIDEND';
   const gross=D(v.grossEur),fee=D(v.feeEur??0),withheld=D(v.withholdingEur??0),quantity=D(v.quantity??0);
   check(Date.parse(at)<=Date.now()&&data.accounts.some(a=>a.account===account&&!account.includes(':holdings-'))&&gross.gt(0)&&!isFiat(symbol),
    'Choose a completed activity, positive gross amount, investment symbol and existing account.');
   check(dividend?v.quantity===undefined&&v.feeEur===undefined&&v.withholdingEur!==undefined&&withheld.lte(gross):
    quantity.gt(0)&&v.withholdingEur===undefined&&(kind!=='SELL'||fee.lt(gross)),
    'Supply a positive trade quantity and optional fee, or the actual dividend withholding including zero.');
   check(!data.events.some(e=>e.account===account&&e.kind===kind&&e.symbol===symbol&&e.assetClass===assetClass&&
    taxDate(e.date)===taxDate(at)&&D(e.quantity).eq(quantity)&&e.currency==='EUR'&&D(e.gross).eq(gross)),
    'This activity appears to be recorded already. Check the transaction list.');
   if(kind==='SELL'){
    const held=positions(data.events.filter(e=>e.account===account&&e.date<at)).find(p=>p.key===asset);
    check(held&&D(held.quantity).gte(quantity),'Check the acquisition history before recording this sale.');
   }
   const cash=kind==='BUY'?gross.plus(fee).neg():gross.minus(fee).minus(withheld);
   const item:Event={id:crypto.randomUUID(),date:at,account,kind,assetClass,symbol,country,description,rawKind:'manual',
    currency:'EUR',gross:gross.toFixed(),quantity:quantity.toFixed(),fee:fee.toFixed(),valueEur:gross.toFixed(),
    ...(dividend?{withholding:withheld.toFixed()}:{}),sourceIds:[],
    legs:[...dividend?[]:[{asset,quantity:(kind==='BUY'?quantity:quantity.neg()).toFixed()}],{asset:'cash:EUR',quantity:cash.toFixed()}],
    warnings:dividend?['Confirm foreign-dividend exemption and supporting evidence.']:kind==='SELL'?
     ['Verify the date sale proceeds became available; trade date may differ from receipt date.']:[]};
   w.manual.push(item);
   return {message:'Record completed '+kind+' · '+account+' · '+at+'? No order or payment will be sent.\n'+
    (dividend?'':quantity.toFixed()+' × ')+asset+' · '+country+' · EUR '+gross.toFixed()+
    (dividend?' · withheld EUR '+withheld.toFixed():' · fee EUR '+fee.toFixed())+' · cash change EUR '+cash.toFixed()+'\n'+description,
    result:{eventId:item.id,cashChangeEur:cash.toFixed(),needsReview:!!item.warnings.length}};
  }),
 write('remove_manual_entry','Remove one manual record, including both manual legs of an internal transfer. Imported rows are excluded.',
  event,async(w,v)=>{
   const item=w.manual.find(e=>e.id===v.eventId&&taxDate(e.date).startsWith(String(v.year)));
   check(item,'Choose a manual entry in this year.');
   const rows=w.manual.filter(e=>e.id===item.id||item.group&&e.group===item.group);
   const lines=rows.map(e=>e.kind+' · '+entry(e)+' · EUR '+e.gross);
   await operations(w)('manual/'+item.id,undefined,'DELETE');
   return {message:'Remove '+rows.length+' manual entries and their saved decisions and recalculate balances?\n'+lines.join('\n'),result:{removed:rows.length}};
  }),
 write('link_transfer','Pair existing outgoing and incoming entries on different accounts. Changes Ledger only, never sends money.',
  event.extend({peerId:id}),async(w,v)=>{
   const {data,item}=findEntry(w,v);
   const other=data.events.find(e=>e.id===v.peerId);
   check(other&&other.legs.length===1&&other.snapshotQuantity===undefined&&!item.transfer?.peerId&&!other.transfer?.peerId,
    'Choose two unpaired movements.');
   check(!item.transfer?.account||item.transfer.account===other.account,'Clear the previous destination first.');
   check(!other.transfer?.account||other.transfer.account===item.account,'Clear the previous destination first.');
   const candidate=data.transferReview.some(i=>i.eventId===item.id&&i.candidates.some(c=>c.eventId===other.id)||
    i.eventId===other.id&&i.candidates.some(c=>c.eventId===item.id));
   const documented=w.rows.some(r=>(r.fingerprint===item.id||r.fingerprint===other.id)&&r.format.startsWith('bank-')&&
    (r.data.CounterpartyAccount||r.data.EndToEndId||r.data.ConflictingEvidence));
   check(candidate||!documented&&item.legs[0].asset===other.legs[0].asset,
    'Check the currency and statement counterparties. Use a matching pair from the transfer queue.');
   const [debit,credit]=D(item.legs[0].quantity).isNegative()?[item,other]:[other,item];
   await operations(w)('transfers/link?year='+v.year,{eventId:v.eventId,peerId:v.peerId});
   const saved=state(w,v.year).events;
   check(saved.find(e=>e.id===item.id)?.transfer?.peerId===other.id&&saved.find(e=>e.id===other.id)?.transfer?.peerId===item.id);
   return {message:'Link these existing entries as an internal transfer? No payment will be sent.\nFrom '+entry(debit)+'\nTo '+entry(credit),
    result:{linked:true,from:debit.id,to:credit.id}};
  }),
 write('set_transfer_target','Assign the other tracked account to one unmatched movement without creating a second entry.',
  event.extend({account:id}),async(w,v)=>{
   const {item,data}=findEntry(w,v);
   check(!item.transfer&&item.account!==v.account&&data.accounts.some(a=>a.account===v.account&&!a.account.includes(':holdings-')),
    'Choose an unmatched movement and a different tracked account.');
   const row=w.rows.find(r=>r.fingerprint===item.id&&r.format.startsWith('bank-'));
   check(!row?.data.CounterpartyAccount&&!row?.data.ConflictingEvidence,'Check the counterparty in Ledger before assigning a destination.');
   await operations(w)('transfers/target?year='+v.year,{eventId:v.eventId,account:v.account});
   const saved=state(w,v.year).events.find(e=>e.id===item.id);
   check(saved?.transfer?.account===v.account);
   return {message:'Mark '+entry(item)+' as an internal transfer '+(D(item.legs[0].quantity).lt(0)?'to ':'from ')+v.account+
    (saved.transfer.peerId?' and link the matching entry':' without creating a matching entry')+'?',result:{saved:true,paired:!!saved.transfer.peerId}};
  }),
 write('dismiss_transfer','Mark an open candidate as not a transfer. Imported cash transfers return to spending or income.',event,async(w,v)=>{
  const {item,data}=findEntry(w,v);
  check(data.transferReview.some(i=>i.eventId===v.eventId)&&!item.transfer?.peerId);
  await operations(w)('transfers/dismiss?year='+v.year,{eventId:v.eventId});
  const kind=state(w,v.year).events.find(e=>e.id===item.id)?.kind;
  return {message:'Dismiss transfer review and use '+kind+' for '+entry(item)+'?',result:{dismissed:true,kind}};
 }),
 write('clear_transfer_decision','Remove an explicit pair, target or dismissal and recalculate automatic matches.',event,async(w,v)=>{
  const {item}=findEntry(w,v);
  const d=w.transferDecisions;
  check(d?.links?.some(link=>[link.from,link.to].includes(item.id))||d?.targets?.[item.id]||d?.dismissed?.includes(item.id),
   'No explicit transfer decision to clear.');
  await operations(w)('transfers/clear?year='+v.year,{eventId:v.eventId});
  return {message:'Remove the saved transfer decision for '+entry(item)+' and recalculate matches?',result:{cleared:true}};
 }),
 write('classify_bank_transaction','Confirm an unpaired imported bank transaction as spending, income, refund or an internal movement.',
  event.extend({kind:z.enum(['EXPENSE','INCOME','REFUND','INTERNAL'])}),async(w,v)=>{
   const {item}=findEntry(w,v);
   check(item.rawKind.startsWith('bank-')&&!item.transfer&&item.legs[0].asset.startsWith('cash:'),
    'Choose a bank entry without a linked transfer.');
   await operations(w)('bank/classify?year='+v.year,{eventId:item.id,kind:v.kind});
   check(state(w,v.year).events.find(e=>e.id===item.id)?.kind===v.kind);
   return {message:'Classify '+entry(item)+' as '+v.kind+' (was '+item.kind+')?',result:{saved:true}};
  }),
 write('record_opening_holding','Add an existing asset holding as a dated transfer in. Optional basisEur is the total documented acquisition cost.',
  instrument.extend({date,quantity:decimal,basisEur:decimal.optional()}),async(w,v)=>{
   check(v.date<=today()&&!isFiat(v.symbol)&&D(v.quantity).gt(0)&&state(w,Number(v.date.slice(0,4))).accounts.some(a=>a.account===v.account&&!v.account.includes(':holdings-')),
    'Choose an existing transaction account, a positive quantity and a date through today.');
   const asset=v.assetClass+':'+v.symbol;
   check(!w.manual.some(e=>e.kind==='TRANSFER_IN'&&e.account===v.account&&taxDate(e.date)===v.date&&e.legs[0]?.asset===asset&&D(e.quantity).eq(v.quantity)),
    'An identical manual holding already exists.');
   await operations(w)('manual',{...v,kind:'TRANSFER_IN',gross:'0'});
   return {message:'Add '+v.quantity+' '+asset+' to '+v.account+' on '+v.date+'? This adds to existing holdings. '+(v.basisEur?'Cost basis EUR '+v.basisEur:'Cost basis pending')+'. '+v.description,
    result:{eventId:w.manual.at(-1)!.id,asset}};
  }),
 write('set_asset_price','Save a dated manual EUR unit price for a known asset. Retains the market mapping.',
  z.strictObject({key:id,date,priceEur:decimal}),async(w,v)=>{
   check(v.date<=today()&&D(v.priceEur).gt(0)&&!v.key.startsWith('cash:')&&state(w,Number(v.date.slice(0,4))).assets.some(a=>a.key===v.key),
    'Choose a known asset and a positive EUR price through today.');
   await operations(w)('asset',{key:v.key,provider:'manual',manualPrice:v.priceEur,priceDate:v.date});
   return {message:'Set the manual price of '+v.key+' to EUR '+v.priceEur+' per unit on '+v.date+'? This replaces any manual quote for that day.',result:{saved:true}};
  }),
 write('set_fx_rate','Record a documented currency rate for one day in units per EUR. Requires confirmation of source.',
  z.strictObject({date,currency:z.string().regex(/^[A-Z]{3}$/),unitsPerEur:decimal,source:z.string().trim().min(5).max(200)}),async(w,v)=>{
   check(v.currency!=='EUR'&&D(v.unitsPerEur).gt(0)&&v.date<=today(),'Choose a positive foreign exchange rate through today.');
   await operations(w)('fx',{...v,verified:true});
   return {message:'Confirm you verified the rate on '+v.date+' and replace the saved rate? 1 EUR = '+v.unitsPerEur+' '+v.currency+' · '+v.source,result:{saved:true}};
  }),
 write('set_account_display','Rename a tracked account and set its display color without changing its identifier.',
  z.strictObject({account:id,displayName:z.string().trim().min(1).max(80),color}),async(w,v)=>{
   const accounts=state(w,new Date().getFullYear()).accounts;
   check(accounts.some(a=>a.account===v.account)&&!accounts.some(a=>a.account!==v.account&&(a.displayName??a.account).toLowerCase()===v.displayName.toLowerCase()),
    'Choose a tracked account and a distinct name.');
   await operations(w)('account/display',v);
   return {message:'Display '+v.account+' as '+v.displayName+' with color '+v.color+'?',result:{saved:true}};
  })
];
