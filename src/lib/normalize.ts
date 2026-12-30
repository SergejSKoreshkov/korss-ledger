import {savingsPurpose} from './transfer-evidence';
import { D, numberText as num, dateText, assetKey, isFiat } from './money';
import { hash } from './parser';
import {ledgerWalletEvent} from './ledger-wallet';
import {holdingsEvents} from './holdings-import';
import type { SourceRow, Event, Kind, ReviewValue} from './types';
const alias = (symbol: string) => ({ NTCOY:'NTCO', AVP:'NTCO', 'UNIT.OLD':'UNIT' }[symbol] || symbol);
function base(row: SourceRow): Event {
 const r=row.data; const stock=row.format.startsWith('revolut');
 return {id:row.fingerprint,account:`${row.scope}:${stock?'revolut':row.format==='cdc-card'?'cdc-card':'cdc'}`,date:dateText(r['Timestamp (UTC)']||r.Date||r['Date sold']),kind:'OTHER',description:r['Transaction Description']||r.Type||r['Security name']||'',symbol:alias(r.Ticker||r.Symbol||r.Currency||''),assetClass:stock?'stock':'crypto',quantity:'0',currency:r.Currency||'EUR',gross:'0',fee:'0',valueEur:null,legs:[],sourceIds:[row.fingerprint],warnings:[],rawKind:r['Transaction Kind']||r.Type||''};
}
export function bankAccountKey(scope:string, account:string) {
 return account ? scope+':bank-'+account.slice(-4)+'-'+hash(account).slice(0,8) : scope+':bank';
}

function bankEvent(row: SourceRow): Event {
 const item=row.data;
 const amount=D(item.Amount);
 const account=bankAccountKey(row.scope,item.Account);
 const memo=item.Description.normalize('NFC').trim().split(/\s*·\s*/u).at(-1)?.toLocaleLowerCase('lv');
 const savingsWithdrawal=amount.gt(0)&&memo==='izmaksa no krājrīka'&&item.Kind!=='refund';
 const savingsMovement=row.format==='bank-swedbank'&&!item.Kind&&savingsPurpose(item.Description);
 const kind = item.Kind==='transfer'||savingsWithdrawal||savingsMovement ? 'INTERNAL' : item.Kind==='refund' ? 'REFUND' : amount.lt(0) ? 'EXPENSE' : 'INCOME';
 return {id:row.fingerprint,account,date:item.EffectiveBooking||item.BookedAt||dateText(item.Date),kind,description:item.Description,symbol:item.Currency,
  assetClass:'cash',currency:item.Currency,gross:amount.abs().toFixed(),quantity:amount.abs().toFixed(),fee:'0',
  valueEur:item.Currency==='EUR'?amount.abs().toFixed():null,legs:[{asset:'cash:'+item.Currency,quantity:amount.toFixed()}],
  sourceIds:[row.fingerprint],warnings:[],rawKind:row.format};
}
function currencyValue(value: string) { return /^[€]/.test(value)?'EUR':/^[$]/.test(value)?'USD':/^£/.test(value)?'GBP':null; }
function cryptoEvent(row: SourceRow): Event {
 const e=base(row),r=row.data,k=e.rawKind,amount=D(num(r.Amount)),qty=amount.abs();
 const native=r['Native Currency']; e.quantity=qty.toFixed();e.currency=native||'EUR';e.gross=D(num(r['Native Amount'])).abs().toFixed();
 e.valueEur=native==='EUR'?e.gross:null;
 const ownAsset=assetKey('crypto',r.Currency), toAsset=assetKey('crypto',r['To Currency']||'EUR');
 if(row.format==='cdc-cash') {
  e.assetClass='cash';e.symbol=r.Currency;e.currency=r.Currency;e.gross=qty.toFixed();e.valueEur=r.Currency==='EUR'?e.gross:null;
  if(k==='viban_deposit') {e.kind='DEPOSIT';e.legs=[{asset:ownAsset,quantity:qty.toFixed()}];}
  else if(k==='viban_withdrawal') {e.kind='WITHDRAWAL';e.legs=[{asset:ownAsset,quantity:qty.neg().toFixed()}];}
  else if(k==='viban_card_top_up') {e.kind='INTERNAL';e.legs=[{asset:ownAsset,quantity:qty.neg().toFixed()}];}
  else if(k.includes('buyback')) {e.kind='OTHER';e.description='Rips card buyback';e.legs=[{asset:ownAsset,quantity:qty.toFixed()}];e.warnings=['Collectible-card sale: review purchase cost and tax classification.'];}
  else {e.kind='INTERNAL';e.description=`Cash-side evidence · ${e.description}`;}
  return e;
 }
 if(row.format==='cdc-card') {
  e.assetClass='cash';e.symbol=r.Currency;e.currency=r.Currency;e.gross=qty.toFixed();e.valueEur=r.Currency==='EUR'?qty.toFixed():e.valueEur;
  const topup=/top.?up|->|\btransfer\b/i.test(e.description) && amount.isPositive();
  e.kind=topup?'INTERNAL':amount.isNegative()?'EXPENSE':'REFUND';
  // Card rows can identify both a purchase currency and its wallet settlement.
  const settlementCurrency=r['To Currency'];
  const settlement=D(num(r['To Amount']));
  const settled=settlementCurrency&&settlementCurrency!==r.Currency&&settlementCurrency===native&&
   r['To Amount']&&!settlement.isZero()&&settlement.isNegative()===amount.isNegative()&&
   settlement.abs().eq(D(num(r['Native Amount'])).abs());
  e.legs=[{asset:'cash:'+(settled?settlementCurrency:r.Currency),quantity:(settled?settlement:amount).toFixed()}];
  if(settled&&settlementCurrency==='EUR')e.valueEur=settlement.abs().toFixed();
  if(/crypto\.com/i.test(e.description)) e.warnings.push('Possible Rips purchase: match to a buyback before setting tax treatment.');
  return e;
 }
 if(['viban_purchase','recurring_buy_order','crypto_purchase'].includes(k)) {
  e.kind='BUY';e.symbol=r['To Currency'];e.quantity=D(num(r['To Amount'])).abs().toFixed();e.currency=r.Currency;e.gross=qty.toFixed();e.valueEur=e.currency==='EUR'?e.gross:e.valueEur;
  e.legs=[{asset:ownAsset,quantity:qty.neg().toFixed()},{asset:toAsset,quantity:e.quantity}];
 } else if(k==='crypto_viban_exchange'&&isFiat(r.Currency)&&isFiat(r['To Currency'])) {
  e.kind='INTERNAL';e.assetClass='cash';
  e.legs=[{asset:ownAsset,quantity:qty.neg().toFixed()},{asset:toAsset,quantity:D(num(r['To Amount'])).abs().toFixed()}];
 } else if(k==='card_top_up'&&isFiat(r.Currency)&&(!r['To Currency']||r['To Currency']===r.Currency)) {
  e.kind='INTERNAL';e.assetClass='cash';e.symbol=r.Currency;e.currency=r.Currency;e.gross=qty.toFixed();e.valueEur=r.Currency==='EUR'?e.gross:null;
  e.legs=[{asset:ownAsset,quantity:qty.neg().toFixed()}];
 } else if(k==='crypto_viban_exchange'||k==='card_top_up'||k==='crypto_payment') {
  e.kind='SELL';e.currency=r['To Currency']&&isFiat(r['To Currency'])?r['To Currency']:native;
  e.gross=r['To Amount']?D(num(r['To Amount'])).abs().toFixed():e.gross;e.valueEur=e.currency==='EUR'?e.gross:null;
  e.legs=[{asset:ownAsset,quantity:qty.neg().toFixed()}];
  if(k==='crypto_viban_exchange')e.legs.push({asset:assetKey('cash',e.currency),quantity:e.gross});
  if(k==='crypto_payment')e.warnings.push('Crypto payment: verify the EUR value of goods or services received.');
 } else if((k==='crypto_exchange'||k==='crypto_transfer')&&r['To Currency']&&r['To Currency']!==r.Currency&&!D(num(r['To Amount'])).isZero()) {
  e.kind='SWAP';e.legs=[{asset:ownAsset,quantity:qty.neg().toFixed()}];
  e.legs.push({asset:toAsset,quantity:D(num(r['To Amount'])).abs().toFixed()});
 } else if(k==='crypto_transfer'||k==='crypto_exchange'&&r['To Currency']===r.Currency) {
  e.kind=amount.lt(0)?'TRANSFER_OUT':'TRANSFER_IN';e.legs=[{asset:ownAsset,quantity:amount.toFixed()}];
  e.warnings.push('Crypto movement: verify the receiving or sending account.');
 } else if(k==='crypto_exchange') {
  e.legs=[{asset:ownAsset,quantity:amount.toFixed()}];
  e.warnings.push('Exchange is missing the other asset or amount.');
 } else if(k.includes('swap_')||k.includes('dust_conversion_')) {
  e.kind='SWAP';e.legs=[{asset:ownAsset,quantity:amount.toFixed()}];
 } else if(k==='finance.crypto_basket.purchase.cash_account.credit') {
  e.kind='BUY';e.currency=r['To Currency'];e.gross=D(num(r['To Amount'])).abs().toFixed();e.valueEur=e.currency==='EUR'?e.gross:null;
  e.legs=[{asset:ownAsset,quantity:qty.toFixed()},{asset:toAsset,quantity:D(e.gross).neg().toFixed()}];
 } else if(k.startsWith('finance.crypto_basket.rebalance.')&&/credit$|debit$/.test(k)) {
  e.kind='CORPORATE';e.legs=[{asset:ownAsset,quantity:amount.toFixed()}];e.warnings=['Basket rebalance: identify fiat settlement versus a crypto swap and allocate historic basis.'];
 } else if(/interest|reward|referral_bonus|reimbursement|cashback/.test(k)) {
  e.kind=/cashback|reimbursement|rebate/.test(k)?'CASHBACK':'REWARD';e.legs=[{asset:ownAsset,quantity:amount.toFixed()}];
  e.warnings=[e.kind==='REWARD'?'Reward treatment pending: staking, lending, promotion or other income.':'Cashback treatment pending: purchase rebate or taxable reward.'];
 } else if(['crypto_deposit','exchange_to_crypto_transfer'].includes(k)) {
  e.kind='TRANSFER_IN';e.legs=[{asset:ownAsset,quantity:qty.toFixed()}];e.warnings=['External crypto receipt: link the original acquisition cost. Arrival market value is not acquisition cost.'];
 } else if(['crypto_withdrawal','crypto_to_exchange_transfer'].includes(k)) {
  e.kind='TRANSFER_OUT';e.legs=[{asset:ownAsset,quantity:qty.neg().toFixed()}];e.warnings=['External transfer: confirm own wallet and include its history for complete holdings.'];
 } else if(/supercharger_(deposit|withdrawal)|crypto_earn_program|staking|unstaking|lockup|dpos_lock|crypto_basket\.(withdraw|purchase|rebalance)/.test(k)) {
  e.kind='INTERNAL'; // Staked and basket assets remain part of owned holdings.
 } else {
  e.legs=[{asset:ownAsset,quantity:amount.toFixed()}];e.warnings=['Unclassified transaction: review before using this year for filing.'];
 }
 const nativeValue=D(num(r['Native Amount'])).abs();
 const hasStatementValue=['REWARD','CASHBACK','TRANSFER_IN','TRANSFER_OUT'].includes(e.kind)||
  k==='finance.crypto_basket.rebalance.credit'||k==='finance.crypto_basket.rebalance.debit';
 if(hasStatementValue&&isFiat(native)&&qty.gt(0)&&nativeValue.gt(0)){
  e.statementValuation={at:e.date,currency:native,price:nativeValue.div(qty).toFixed()};
 }
 return e;
}
function stockEvent(row: SourceRow): Event {
 const e=base(row),r=row.data;const total=D(num(r['Total Amount'])),quantity=D(num(r.Quantity));
 e.quantity=quantity.abs().toFixed();e.gross=total.abs().toFixed();e.currency=r.Currency;e.assetClass='stock';
 const key=assetKey('stock',e.symbol),cash='cash:'+e.currency;
 if(r.Type.startsWith('BUY')) {
  e.kind='BUY'; const price=num(r['Price per share']);const gross=quantity.mul(price);e.gross=gross.toFixed();e.fee=DecimalMax(total.abs().minus(gross),D(0));
  e.legs=[{asset:key,quantity:quantity.toFixed()},{asset:cash,quantity:total.abs().neg().toFixed()}];
 } else if(r.Type.startsWith('SELL')) {
  e.kind='SELL';e.warnings.push('Verify the date sale proceeds became available; trade date may differ from receipt date.');const gross=quantity.mul(num(r['Price per share']));e.gross=gross.toFixed();e.fee=DecimalMax(gross.minus(total.abs()),D(0));
  e.legs=[{asset:key,quantity:quantity.abs().neg().toFixed()},{asset:cash,quantity:total.abs().toFixed()}];
 } else if(r.Type==='CASH TOP-UP'||r.Type==='CASH WITHDRAWAL') {
  e.kind=r.Type==='CASH TOP-UP'?'DEPOSIT':'WITHDRAWAL';e.assetClass='cash';e.symbol=r.Currency;e.legs=[{asset:cash,quantity:total.toFixed()}];
 } else if(r.Type==='DIVIDEND'||r.Type==='DIVIDEND TAX (CORRECTION)') {
  e.kind=r.Type==='DIVIDEND'?'DIVIDEND':'FEE';e.legs=[{asset:cash,quantity:total.toFixed()}];if(e.kind==='DIVIDEND')e.warnings=['Dividend gross amount and withholding require the P&L statement.'];
 } else if(r.Type==='CUSTODY FEE') {e.kind='FEE';e.legs=[{asset:cash,quantity:total.toFixed()}];}
 else if(/^TRANSFER\b/i.test(r.Type)) {
  const direction=/^TRANSFER (?:FROM|IN)\b/i.test(r.Type)?'TRANSFER_IN':/^TRANSFER (?:TO|OUT)\b/i.test(r.Type)?'TRANSFER_OUT':null;
  e.kind=direction??'INTERNAL';
  if(direction&&e.symbol&&quantity.abs().gt(0)){
   e.legs=[{asset:key,quantity:direction==='TRANSFER_IN'?e.quantity:D(e.quantity).neg().toFixed()}];
   e.warnings.push('Securities transfer: verify the other account and original acquisition cost.');
  }
 }
 else if(r.Type==='RETURN OF CAPITAL') {e.kind='CORPORATE';e.legs=[{asset:cash,quantity:total.toFixed()}];e.warnings=['Return of capital: verify tax treatment and adjust remaining basis if applicable.'];}
 else {e.kind='CORPORATE';e.legs=[{asset:key,quantity:quantity.toFixed()}];e.warnings=['Corporate action: verify lot quantities and basis allocation.'];}
 if((e.kind==='BUY'||e.kind==='SELL')&&e.symbol&&quantity.abs().gt(0)){
  const price=D(num(r['Price per share'])).abs();
  if(price.gt(0))e.execution={at:e.date,currency:e.currency,price:price.toFixed()};
 }
 if(e.currency==='EUR')e.valueEur=e.gross;
 return e;
}
function DecimalMax(a: ReturnType<typeof D>,b: ReturnType<typeof D>) {return a.gt(b)?a.toFixed():b.toFixed();}
export function normalize(rows: SourceRow[], reviews: Record<string,ReviewValue> = {}): Event[] {
 const main=rows.filter(r=>!['revolut-pnl','market-prices','holdings-snapshot'].includes(r.format));
 const mainById=new Map(main.filter(row=>row.format==='bank-revolut').map(row=>[row.fingerprint,row]));
 const events=main.map(r=>{
  if(r.format==='ledger-wallet')return ledgerWalletEvent(r);
  if(r.format==='revolut-account')return stockEvent(r);
  if(r.format.startsWith('bank-'))return bankEvent(r);
  return cryptoEvent(r);
 });
 for(const event of [...events]){
  const row=mainById.get(event.id);
  if(row?.format!=='bank-revolut'||row.data.Kind!=='transfer')continue;
  const fee=D(row.data.ProviderFee);
  if(fee.gt(0))events.push({...event,id:hash(event.id+'|fee'),kind:'EXPENSE',description:'Revolut transaction fee',
   gross:fee.toFixed(),quantity:fee.toFixed(),valueEur:event.currency==='EUR'?fee.toFixed():null,
   legs:[{asset:'cash:'+event.currency,quantity:fee.neg().toFixed()}],rawKind:'revolut-personal-fee'});
 }
 events.push(...holdingsEvents(rows.filter(row=>row.format==='holdings-snapshot'),hash));
 const pnl=rows.filter(r=>r.format==='revolut-pnl');const groups=new Map<string,SourceRow[]>();
 for(const row of pnl) {
  const r=row.data;const date=r['Date sold']||r.Date;const key=`${row.scope}|${date}|${alias(r.Symbol)}|${r._section}`;
  groups.set(key,[...(groups.get(key)||[]),row]);
 }
 for(const group of groups.values()) {
  const first=group[0],r=first.data,sym=alias(r.Symbol),sale=r._section==='sales';
  const matches=events.filter(e=>e.account===`${first.scope}:revolut` && e.symbol===sym && e.date.slice(0,10)===(r['Date sold']||r.Date) && e.kind===(sale?'SELL':'DIVIDEND'));
  let e=matches.length===1?matches[0]:undefined;
  if(sale&&matches.length>1){
   const quantity=group.reduce((sum,g)=>sum.plus(num(g.data.Quantity)),D(0));
   const exact=matches.filter(match=>D(match.quantity).eq(quantity));
   if(exact.length===1)e=exact[0];
  }
  if(!e&&matches.length){
   // Keep ambiguous P&L as evidence on the provider entries without counting another sale.
   for(const match of matches){
    match.warnings.push('P&L record matches multiple account transactions. Verify the execution before reconciling lots.');
    match.sourceIds.push(...group.map(g=>g.fingerprint));
   }
   continue;
  }
  if(!e) {e=base(first);e.kind=sale?'SELL':'DIVIDEND';e.warnings=['P&L record has no matching account transaction. Import the full account history.'];events.push(e);}
  e.sourceIds.push(...group.map(g=>g.fingerprint));e.country=r.Country;e.currency=r.Currency;
  if(sale) {
   e.lots=group.map(g=>({acquired:g.data['Date acquired'],quantity:num(g.data.Quantity),cost:num(g.data['Cost basis']),currency:g.data.Currency,country:g.data.Country}));
   e.gross=group.reduce((v,g)=>v.plus(num(g.data['Gross proceeds'])),D(0)).toFixed();
   e.quantity=group.reduce((v,g)=>v.plus(num(g.data.Quantity)),D(0)).toFixed();
  } else {
   e.gross=group.reduce((v,g)=>v.plus(num(g.data['Gross amount'])),D(0)).toFixed();
   e.withholding=group.reduce((v,g)=>v.plus(num(g.data['Withholding tax'])),D(0)).toFixed();
   const mixed=group.some(g=>currencyValue(g.data['Withholding tax']) && currencyValue(g.data['Withholding tax'])!==g.data.Currency && !D(num(g.data['Withholding tax'])).isZero());
   e.valueEur=e.currency==='EUR'?e.gross:null;e.warnings=e.warnings.filter(w=>!w.startsWith('Dividend gross'));
   if(mixed)e.warnings.push('Withholding currency differs from gross currency. Confirm the conversion.');
   if(/return of capital/i.test(r['Security name'])){e.kind='CORPORATE';e.warnings.push('Return of capital: confirm classification.');}
   else e.warnings.push('Confirm foreign-dividend exemption and supporting evidence.');
  }
 }
 // Pair crypto conversions only when the export identifies the same timestamp and family.
 const swapGroups=new Map<string,Event[]>();
 for(const e of events.filter(e=>e.kind==='SWAP'&&e.legs.length===1)) {
  const family=e.rawKind.startsWith('dust')?'dust':'swap';const key=`${e.account}|${e.date}|${family}`;
  swapGroups.set(key,[...(swapGroups.get(key)||[]),e]);
 }
 const removed=new Set<string>();
 for(const group of swapGroups.values()) {
  if(group.some(e=>D(e.legs[0].quantity).gt(0))&&group.some(e=>D(e.legs[0].quantity).lt(0))) {
   const first=group[0];
   const legacyId=hash(group.map(e=>e.id).sort().join('|'));
   first.id=reviews[legacyId]?legacyId:hash('conversion|'+first.account+'|'+first.date+'|'+(first.rawKind.startsWith('dust')?'dust':'swap'));
   first.legs=group.flatMap(e=>e.legs);first.sourceIds=group.flatMap(e=>e.sourceIds);first.description='Crypto conversion';
   group.slice(1).forEach(e=>removed.add(e.id));
  }else group.forEach(e=>e.warnings.push('Conversion counterpart missing. Historic cost cannot yet be transferred.'));
 }
 return events.filter(e=>!removed.has(e.id)).map(e=>applyEventReview(e,reviews[e.id]))
  .sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
}

// Always review a fresh event so recalculating a draft never edits the stored source.
export function applyEventReview(e:Event,review?:ReviewValue):Event{
 e.sourceKind=e.kind;
 if(!review)return e;
 if(review.kind)e.kind=review.kind as Kind;
 if(review.receivedAt){e.receiptDay=review.receivedAt;e.warnings=e.warnings.filter(w=>!w.startsWith('Verify the date'));}
 if(review.basisEur!=null){
  e.basisEur=review.basisEur;
  if(e.kind==='TRANSFER_IN')e.warnings=e.warnings.filter(w=>!w.startsWith('Manual holding needs documented')&&!w.startsWith('External crypto receipt'));
 }
 if(review.treatment)e.treatment=review.treatment;
 if(review.treatment&&review.treatment!=='unresolved')e.warnings=e.warnings.filter(w=>w.startsWith('Verify the date')&&!review.receivedAt);
 return e;
}
