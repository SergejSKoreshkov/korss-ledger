import {discover} from './catalog';
import {canConfirmCashTransfer,transactionTransferRoutes} from './transfer-routes';
import {identifyRows} from './duplicates';
import {budgetCategory,budgetDirection,calculateYear, categoryMatchText, defaultCategories, defaultIncomeCategories, expenseSummary, incomeSummary, isBudgetIncome, positions, type CategoryRule} from './engine';
import {bankPersonalCategoryHint,bankStatementCategory,categoryBasis,categorySuggestionKey,maskedRevolutTopUp,reusableMerchant,safeMerchantHint,swedbankCardMerchantHint,type CategoryDirection,type CategorySuggestion} from './category-matching';
import {D, taxDate} from './money';
import {monthlySpending} from './health';
import {cashPrices, importedPrices} from './market-import';
import {holdingsAccount} from './holdings-import';
import {applyTransferDecisions,linkTransfer,reconcileTransfers,transferIssues,type TransferDecisions} from './transfers';
import {reviewGroups} from './review-groups';
import {taxAiCase,type TaxAiSuggestion} from './tax-review-ai';
import {applyTransferRules,groupTransferIssues,type TransferRule} from './transfer-review-rules';
import {instrumentId, priceLookup, type PricePoint} from './price-history';
import type {MarketRequest} from './market-feeds';
import {bankAccountKey, normalize} from './normalize';
import type {BankBalance} from './bank-import';
import {hash, parseStatement} from './parser';
import {matchingProfiles,profileSchema,readStatementTable,statementInputFor,StatementMappingRequired,type ProfileConfig,type StatementProfile} from './statement-profiles';
import {decodeKey, encodeKey} from './vault-crypto';
import type {AccountPolicy, Event, Format, FxValue, ReviewValue, SourceRow} from './types';

type ImportBatch = {
  id: string;
  filename: string;
  sha256: string;
  scope: string;
  format: Format;
  status: 'preview' | 'committed';
  profile?:StatementProfile;
  rowCount: number;
  raw: string;
  preview: Record<string, unknown>;
  createdAt: string;
};
type Account = AccountPolicy & {displayName: string | null; color: string | null};
type Asset = {key: string; name: string | null; provider: string; providerId: string | null; manualPrice: string | null; priceDate: string | null; marketSymbol?:string|null; marketCurrency?:string|null};

export const defaultAccount = (account: string): Account => ({
  account, displayName: null, color: null, regime: 'ordinary', effectiveOn: null, evidence: null, openingContributionEur: null
});
export const defaultAsset = (key: string): Asset => ({key, name: null, provider: 'manual', providerId: null, manualPrice: null, priceDate: null});
export const defaultSettings = {
  id: 'main', personalCode: '', name: '', email: '', phone: '', costMethod: 'FIFO', costMethodSince: 2020
};

type AccountValuation = {account:string;amountEur:string;recordedOn:string;source:string};
type CashBalance = {account:string;amountEur:string;recordedOn:string;includedManualEntries:string[]};

export type VaultWorkspace = {
  version: 1;
  theme?: 'light' | 'dark';
  mcpPermissions?: string[];
  spendingCategories?: string[];
  incomeCategories?: string[];
  categoryAiEnabled?:boolean;
  categoryOpenAiKey?:string;
  statementProfiles?:StatementProfile[];
  categorySuggestions?:Record<string,CategorySuggestion>;
  transferDecisions?:TransferDecisions;
  transferRules?:Record<string,TransferRule>;
  transferAiAccepted?:Record<string,boolean>;
  taxAiSuggestions?:Record<string,TaxAiSuggestion>;
  vidLinks?: Record<string, string>;
  accountValuations?: AccountValuation[];
  cashBalances?: CashBalance[];
  imports: ImportBatch[];
  identities: {key: string; fingerprint: string}[];
  rows: (SourceRow & {batchId: string})[];
  reviews: (ReviewValue & {eventId: string; updatedAt: string})[];
  rates: FxValue[];
  accounts: Account[];
  categories: {eventId: string; category: string}[];
  rules: (CategoryRule & {id:string})[];
  assets: Asset[];
  settings: typeof defaultSettings;
  manual: (Event & {group?: string})[];
  history: {action: string; detail: unknown; createdAt: string}[];
  prices: {instrument: string; day: string; price: string; source: string}[];
  marketSeries?: Record<string,{request:MarketRequest; fetchedAt:string; historyFetchedAt?:string; points:Omit<PricePoint,'key'>[]}>;
  quotes: {assetKey: string; priceEur: string; provider: string; asOf: string; fetchedAt: string}[];
};

export function emptyWorkspace(): VaultWorkspace {
  return {
    version: 1, imports: [], identities: [], rows: [], reviews: [], rates: [], accounts: [], categories: [],
    rules: [], assets: [], settings: {...defaultSettings}, manual: [], history: [], prices: [], quotes: []
  };
}

export function record(workspace: VaultWorkspace, action: string, detail: unknown) {
  workspace.history.push({action, detail, createdAt: new Date().toISOString()});
}

export function replaceRecord<T>(records: T[], same: (item: T) => boolean, value: T) {
  const index = records.findIndex(same);
  if (index >= 0) records[index] = value;
  else records.push(value);
}

export function encodeStatement(bytes: Uint8Array) {
  const blocks: string[] = [];
  const blockSize = 24 * 1024;
  for (let offset = 0; offset < bytes.length; offset += blockSize) {
    blocks.push(encodeKey(bytes.subarray(offset, offset + blockSize)));
  }
  return blocks.join('');
}

function balancesIn(value:unknown):BankBalance[] {
  return Array.isArray(value)?value.filter((item):item is BankBalance=>
    item && typeof item.account==='string' && typeof item.currency==='string' &&
    typeof item.date==='string' && typeof item.amount==='string' &&
    (item.position==='opening'||item.position==='closing')):[];
}

function bankReference(row:SourceRow) {
  const item=row.data;
  if (!row.format.startsWith('bank-')||!item.Account||!item.Reference) return null;
  return JSON.stringify([row.scope,item.Account,item.Reference,item.Date,item.Amount,item.Currency]);
}

export function trackedBankAccount(workspace:VaultWorkspace,scope:string,number:string) {
  const match=number?workspace.vidLinks?.[hash(number)]:undefined;
  const exists = match && (workspace.accounts.some(account=>account.account===match) || workspace.manual.some(event=>event.account===match));
  return exists ? match : bankAccountKey(scope,number);
}

function bankSnapshots(workspace:VaultWorkspace) {
  const snapshots=new Map<string,BankBalance & {ledgerAccount:string}>();
  for (const batch of workspace.imports) {
    if(batch.status!=='committed')continue;
    for(const entry of balancesIn(batch.preview.bankBalances)){
      const ledgerAccount=trackedBankAccount(workspace,batch.scope,entry.account);
      const key=ledgerAccount+'|'+entry.currency;
      const previous=snapshots.get(key);
      if(!previous||entry.date>previous.date||entry.date===previous.date&&entry.position==='closing'){
        snapshots.set(key,{...entry,ledgerAccount});
      }
    }
  }
  return [...snapshots.values()];
}

function reconcileBrokerFunding(events:Event[], reviews:Record<string,ReviewValue>) {
  const funding=new Map<string,Event[]>();
  for(const event of events){
    const provider=event.account.endsWith(':revolut')?'revolut':event.account.endsWith(':cdc')?'cdc':null;
    if(!provider||event.transfer||reviews[event.id]?.kind||!['DEPOSIT','WITHDRAWAL'].includes(event.kind))continue;
    const leg=event.legs.find(item=>item.asset==='cash:'+event.currency);
    if(!leg)continue;
    const key=[provider,event.currency,D(leg.quantity).neg().toFixed()].join('|');
    const group=funding.get(key)??[];
    group.push(event);
    funding.set(key,group);
  }
  const matches=new Map<string,Event[]>();
  for(const event of events){
    if(!event.rawKind.startsWith('bank-')||event.transfer||!['EXPENSE','INCOME','INTERNAL'].includes(event.kind)||reviews[event.id]?.kind)continue;
    const provider=/\brevolut\b/i.test(event.description)?'revolut':/\bcrypto\.com\b/i.test(event.description)?'cdc':null;
    if(!provider)continue;
    const key=[provider,event.currency,event.legs[0]?.quantity].join('|');
    const day=Date.parse(taxDate(event.date));
    const candidates=(funding.get(key)??[]).filter(item=>item.account!==event.account&&Math.abs(Date.parse(taxDate(item.date))-day)<=2*86_400_000);
    if(candidates.length!==1)continue;
    const linked=matches.get(candidates[0].id)??[];
    linked.push(event);
    matches.set(candidates[0].id,linked);
  }
  const sourceAccounts=new Map<string,string>();
  const byId=new Map(events.map(event=>[event.id,event]));
  for(const [brokerId,bankEvents] of matches){
    if(bankEvents.length!==1)continue;
    bankEvents[0].kind='INTERNAL';
    linkTransfer(bankEvents[0],byId.get(brokerId)!);
    sourceAccounts.set(brokerId,bankEvents[0].account);
  }
  return sourceAccounts;
}

function reconcileBankInvestments(events:Event[],reviews:Record<string,ReviewValue>){
  const purchases:{event:Event;from:string;to:string}[]=[];
  const routing=new Map<string,{outgoing:Event[];incoming:Event[];purchases:Event[]}>();
  for(const event of events){
    if(event.rawKind!=='bank-swedbank'||reviews[event.id]?.kind)continue;
    const leg=event.legs.length===1?event.legs[0]:undefined;
    if(!leg?.asset.startsWith('cash:')||D(leg.quantity).isZero())continue;
    const description=categoryMatchText(event.description);
    const outgoing=D(leg.quantity).lt(0);
    if(outgoing&&description.startsWith('regularais ieguldijums fonda ')){
      event.kind='INTERNAL';
      purchases.push({event,from:event.account,to:description.includes('pensiju plans')?'Swedbank pension fund':'Swedbank investment fund'});
      continue;
    }
    const route=description.includes('parskaitijums mikroieguldijuma izpildei');
    const order=outgoing&&description.startsWith('mikroieguldijums ');
    if(!route&&!order)continue;
    const key=[taxDate(event.date),leg.asset,D(leg.quantity).abs().toFixed()].join('|');
    const group=routing.get(key)??{outgoing:[],incoming:[],purchases:[]};
    group[order?'purchases':outgoing?'outgoing':'incoming'].push(event);
    routing.set(key,group);
  }
  for(const group of routing.values()){
    const [debit]=group.outgoing,[credit]=group.incoming,[order]=group.purchases;
    const linked=group.outgoing.length===1&&group.incoming.length===1&&debit.account!==credit.account&&
      (!debit.transfer||debit.transfer.peerId===credit.id)&&(!credit.transfer||credit.transfer.peerId===debit.id);
    if(linked){debit.kind='INTERNAL';credit.kind='INTERNAL';linkTransfer(debit,credit);}
    for(const event of group.purchases){
      event.kind='INTERNAL';
      const from=linked&&group.purchases.length===1&&event===order&&credit.account===order.account?debit.account:event.account;
      purchases.push({event,from,to:'Swedbank micro-investments'});
    }
  }
  return purchases;
}
function investmentFunding(events:Event[], accounts:Account[], sourceAccounts:Map<string,string>, rates:Map<string,string>, year:number,bankPurchases:ReturnType<typeof reconcileBankInvestments>){
  const tracked=new Set(accounts.filter(a=>a.regime==='investment'||/:(revolut|cdc)$/.test(a.account)).map(a=>a.account));
  const rows:{eventId:string;day:string;from:string|null;to:string;amountEur:string|null}[]=[];
  const confirmed=events.filter(e=>tracked.has(e.account)&&e.kind==='DEPOSIT');
  const manualGroups=new Map<string,Event[]>();
  for(const event of events){
    const group=(event as Event&{group?:string}).group;
    if(event.rawKind!=='manual'||event.kind!=='INTERNAL'||!group)continue;
    const items=manualGroups.get(group)??[];
    items.push(event);manualGroups.set(group,items);
  }
  // An explicit transfer can identify the source of a unique deposit in the same currency.
  const possible=new Map<string,string[]>();
  const explicit:{out:Event;into:Event;counterparts:Event[]}[]=[];
  for(const group of manualGroups.values()){
    const out=group.find(e=>e.legs.length===1&&D(e.legs[0].quantity).lt(0));
    const into=group.find(e=>e.legs.length===1&&D(e.legs[0].quantity).gt(0));
    if(!out||!into||!tracked.has(into.account))continue;
    const leg=into.legs[0];
    const day=taxDate(into.date);
    const counterparts=confirmed.filter(e=>e.account===into.account&&taxDate(e.date)===day
      &&e.legs.some(item=>item.asset===leg.asset&&D(item.quantity).eq(leg.quantity)));
    explicit.push({out,into,counterparts});
    for(const item of counterparts)possible.set(item.id,[...possible.get(item.id)??[],out.account]);
  }
  function include(event:Event,from:string|null,amount:string,currency:string,to=event.account){
    const day=taxDate(event.date);
    if(!day.startsWith(String(year)))return;
    const rate=currency==='EUR'?'1':rates.get(day+'|'+currency);
    rows.push({eventId:event.id,day,from,to,amountEur:rate&&D(rate).gt(0)?D(amount).div(rate).toFixed(2):null});
  }
  for(const e of confirmed){
    const cash=e.legs.find(leg=>leg.asset.startsWith('cash:')&&D(leg.quantity).gt(0));
    if(!cash)continue;
    const sources=possible.get(e.id);
    const manual=explicit.find(item=>item.counterparts.length===1&&item.counterparts[0].id===e.id);
    const from=sourceAccounts.get(e.id)??(sources?.length===1&&manual?sources[0]:null);
    if(from&&tracked.has(from))continue;
    include(e,from,cash.quantity,cash.asset.slice(5));
  }
  for(const {out,into,counterparts} of explicit){
    if(!counterparts.length&&!tracked.has(out.account))include(into,out.account,into.legs[0].quantity,into.legs[0].asset.slice(5));
  }
  for(const {event,from,to} of bankPurchases){
    const leg=event.legs[0];
    include(event,from,D(leg.quantity).abs().toFixed(),leg.asset.slice(5),to);
  }
  const sources=new Map<string|null,{total:ReturnType<typeof D>;count:number}>();
  for(const row of rows){
    const summary=sources.get(row.from)??{total:D(0),count:0};
    summary.count++;summary.total=summary.total.plus(row.amountEur??0);sources.set(row.from,summary);
  }
  return {rows,missingFx:rows.filter(r=>r.amountEur===null).length,unknownSource:rows.filter(r=>r.from===null).length,
    total:rows.reduce((sum,row)=>sum.plus(row.amountEur??0),D(0)).toFixed(2),
    sources:[...sources].map(([account,info])=>({account,count:info.count,total:info.total.toFixed(2)}))};
}

function readImport(batch: ImportBatch) {
  return identifyRows(parseStatement(batch.filename, decodeKey(batch.raw), batch.scope,batch.profile).rows);
}

export function prepareStatementProfile(workspace:VaultWorkspace,filename:string,bytes:Uint8Array,input:ProfileConfig,id?:string):StatementProfile {
  const config=profileSchema.parse(input);
  const table=readStatementTable(filename,bytes,config);
  const existing=id?workspace.statementProfiles?.find(item=>item.id===id):null;
  if(id&&!existing)throw Error('The saved profile no longer exists.');
  if(!filename.toLowerCase().startsWith(config.filenamePrefix.toLowerCase()))throw Error('The example filename must match the prefix.');
  const layout=profileSchema.parse({...config,input:table.input,headerRow:table.headerRow,delimiter:table.delimiter,recordPath:table.recordPath,headers:table.headers});
  return {...layout,id:existing?.id??crypto.randomUUID(),version:(existing?.version??0)+1};
}

export function stageStatementProfile(workspace:VaultWorkspace,filename:string,bytes:Uint8Array,scope:string,input:ProfileConfig,id?:string){
  const profile=prepareStatementProfile(workspace,filename,bytes,input,id);
  const staged=previewImport(workspace,filename,bytes,scope,[],profile);
  workspace.statementProfiles=(workspace.statementProfiles??[]).filter(item=>item.id!==profile.id);
  workspace.statementProfiles.push(profile);
  return staged;
}

const transferEvidenceCache=new WeakMap<VaultWorkspace['rows'],Map<string,SourceRow>>();
function transferSourceRows(workspace:VaultWorkspace){
  const cached=transferEvidenceCache.get(workspace.rows);
  if(cached)return cached;
  const rows=new Map(workspace.rows.map(row=>[row.fingerprint,row] as [string,SourceRow]));
  const legacyBatches=new Set(workspace.rows.filter(row=>row.format.startsWith('bank-')&&
    (row.data.CounterpartyAccount===undefined||row.data.CategoryMerchant===undefined)).map(row=>row.batchId));
  if(legacyBatches.size){
    const identities=new Map(workspace.identities.map(item=>[item.key,item.fingerprint]));
    for(const batch of workspace.imports){
      if(batch.status!=='committed'||!legacyBatches.has(batch.id))continue;
      try{
        for(const {key,row} of readImport(batch)){
          if(!row.data.CounterpartyAccount&&!row.data.CategoryMerchant)continue;
          const fingerprint=identities.get(key)??row.fingerprint;
          const saved=rows.get(fingerprint);
          if(saved)rows.set(fingerprint,{...saved,data:{...saved.data,
            CounterpartyAccount:saved.data.CounterpartyAccount??row.data.CounterpartyAccount,CategoryMerchant:saved.data.CategoryMerchant??row.data.CategoryMerchant}});
        }
      }catch{ /* Keep existing transactions readable if an older source cannot be reparsed. */ }
    }
  }
  transferEvidenceCache.set(workspace.rows,rows);
  return rows;
}

export function previewImport(workspace: VaultWorkspace, filename: string, bytes: Uint8Array, scope: string, selection: string[], explicitProfile?:StatementProfile) {
  if(!/^[a-zA-Z0-9_-]{1,40}$/.test(scope))throw Error('Use up to 40 letters, numbers, underscores or hyphens in the account label.');
  const sha256 = hash(bytes);
  const profiles=workspace.statementProfiles??[];
  const matches=explicitProfile?[]:matchingProfiles(profiles,filename,bytes);
  if(matches.length>1)throw new StatementMappingRequired('Several profiles match. Choose the correct one.');
  if(!explicitProfile&&!matches.length&&profiles.some(profile=>profile.input===statementInputFor(filename,bytes)&&
    profile.filenamePrefix&&filename.toLowerCase().startsWith(profile.filenamePrefix.toLowerCase())))throw new StatementMappingRequired('This file matches a saved filename prefix, but its columns have changed.');
  const profile=explicitProfile??matches[0];
  let parsed:ReturnType<typeof parseStatement>;
  try{parsed=parseStatement(filename,bytes,scope,profile);}
  catch(error){
    if(profile&&!explicitProfile)throw new StatementMappingRequired(profile.name+': '+(error as Error).message);
    throw error;
  }
  if(parsed.format==='market-prices'&&scope!=='market'){
    scope='market';
    parsed=parseStatement(filename,bytes,scope);
  }
  if (parsed.format.startsWith('bank-')) {
    const accounts = new Set([...parsed.rows.map(row=>row.data.Account),...balancesIn(parsed.summary.bankBalances).map(balance=>balance.account)].filter(Boolean));
    if(accounts.size===1){
      const id=[...accounts][0];
      const scopes=new Set([
        ...workspace.rows.filter(row=>row.format.startsWith('bank-')&&row.data.Account===id).map(row=>row.scope),
        ...workspace.imports.filter(batch=>batch.status==='committed'||selection.includes(batch.id))
          .filter(batch=>balancesIn(batch.preview.bankBalances).some(balance=>balance.account===id)||
            batch.format.startsWith('bank-')&&Array.isArray(batch.preview.sample)&&batch.preview.sample.some(row=>row?.Account===id)).map(batch=>batch.scope)
      ]);
      if(scopes.size===1&&!scopes.has(scope)){
        scope=[...scopes][0];
        parsed=parseStatement(filename,bytes,scope,profile);
      }
    }
  }
  const {format} = parsed;
  const rows = identifyRows(parsed.rows);
  const summary = {...parsed.summary, detected: discover(normalize(parsed.rows)), warnings: parsed.warnings, sample: parsed.rows.slice(0, 5).map(r => r.data), format,
    profileName:parsed.profile?.name,profileVersion:parsed.profile?.version};
  let batch = workspace.imports.find(item => item.sha256 === sha256 && item.scope === scope && (item.format === format||item.status==='committed')&&
    (item.status==='committed'||item.profile?.id===parsed.profile?.id&&item.profile?.version===parsed.profile?.version));
  if (!batch) {
    batch = {id: crypto.randomUUID(), filename, sha256, scope, format, rowCount: rows.length, raw: encodeStatement(bytes), preview: summary, status: 'preview',
      createdAt: new Date().toISOString(),...(parsed.profile?{profile:structuredClone(parsed.profile)}:{})};
    workspace.imports.push(batch);
  }
  const fingerprints = new Set(workspace.rows.filter(row => row.scope === scope && row.format === format).map(row => row.fingerprint));
  const known = new Set(workspace.identities.filter(identity => fingerprints.has(identity.fingerprint)).map(identity => identity.key));
  for (const candidate of workspace.imports) {
    if (selection.includes(candidate.id) && candidate.scope === scope && candidate.format === format && candidate.status === 'preview') {
      for (const {key} of readImport(candidate)) known.add(key);
    }
  }
  const references = new Map<string,Set<Format>>();
  const track = (row:SourceRow)=>{
    const reference=bankReference(row);
    if(!reference)return;
    const formats=references.get(reference)??new Set<Format>();
    formats.add(row.format);
    references.set(reference,formats);
  };
  if(format.startsWith('bank-')){
    workspace.rows.forEach(track);
    for(const candidate of workspace.imports)if(candidate.status==='preview'&&selection.includes(candidate.id)&&candidate.format.startsWith('bank-')){
      for(const {row} of readImport(candidate))track(row);
    }
  }
  const duplicates = rows.filter(({key,row}) => {
    if (format==='ledger-wallet') {
      if (known.has(key)) return true;
      known.add(key);
      return false;
    }
    const reference=bankReference(row);
    const alternatives=reference?references.get(reference):undefined;
    return known.has(key)||!!alternatives&&[...alternatives].some(other=>other!==format&&(other==='bank-swedbank'||format==='bank-swedbank'));
  }).length;
  return {id: batch.id, status: batch.status, duplicate: batch.status === 'committed' || selection.includes(batch.id), preview: {...summary, added: rows.length - duplicates, duplicates}};
}

export function rebuildRows(workspace: VaultWorkspace) {
  const batches = workspace.imports.filter(item => item.status === 'committed')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const identities = new Map(workspace.identities.map(row => [row.key, row.fingerprint]));
  const reserved = new Set(identities.values());
  const unique = new Set<string>();
  const seenBankReferences=new Map<string,Format>();
  workspace.rows = [];
  for (const batch of batches) {
    for (const {key, row} of readImport(batch)) {
      if (unique.has(key)) continue;
      const reference=bankReference(row);
      const prior=reference?seenBankReferences.get(reference):undefined;
      if(prior&&prior!==row.format&&(prior==='bank-swedbank'||row.format==='bank-swedbank'))continue;
      if(reference&&!prior)seenBankReferences.set(reference,row.format);
      unique.add(key);
      const fingerprint = identities.get(key) ?? (reserved.has(row.fingerprint) ? hash('overlap|' + key) : row.fingerprint);
      if (!identities.has(key)) {
        workspace.identities.push({key, fingerprint});
        reserved.add(fingerprint);
      }
      workspace.rows.push({...row, fingerprint, batchId: batch.id});
    }
  }
  const catalog = discover(normalize(workspace.rows));
  const snapshots=workspace.rows.filter(row=>row.format==='holdings-snapshot');
  const accountNames=new Map(snapshots.map(row=>[holdingsAccount(row,hash),row.data.Account]));
  const assetNames=new Map(snapshots.map(row=>[row.data['Asset Class']+':'+row.data.Instrument,row.data.Name]));
  for (const account of new Set([...catalog.accounts,...bankSnapshots(workspace).map(item=>item.ledgerAccount)])) {
    if (!workspace.accounts.some(item => item.account === account)) workspace.accounts.push({...defaultAccount(account),displayName:accountNames.get(account)??null});
  }
  for (const key of catalog.assets) {
    if (!workspace.assets.some(item => item.key === key)) workspace.assets.push({...defaultAsset(key),name:assetNames.get(key)??null});
  }
  return workspace.rows.length;
}

export function commitImport(workspace: VaultWorkspace, ids: string[]) {
  const wanted = new Set(ids);
  const found = workspace.imports.filter(item => wanted.has(item.id));
  if (found.length !== wanted.size) throw Error('An import was not found.');
  const before = workspace.rows.length;
  const seen=new Set(workspace.imports.filter(item=>item.status==='committed').map(item=>JSON.stringify([item.scope,item.sha256])));
  for(const item of found){
    if(item.status==='committed')continue;
    const key=JSON.stringify([item.scope,item.sha256]);
    if(seen.has(key))throw Error('This statement already has a committed import in the selected account.');
    seen.add(key);
    item.status='committed';
  }
  const count = rebuildRows(workspace);
  const added = count - before;
  const duplicates = found.reduce((sum, item) => sum + item.rowCount, 0) - added;
  const result = {uniqueRows: count, added, duplicates};
  record(workspace, 'import.commit', {ids: [...wanted], ...result});
  return result;
}

export function deleteImport(workspace: VaultWorkspace, id: string) {
  if (!workspace.imports.some(item => item.id === id)) throw Error('Import was not found.');
  workspace.imports = workspace.imports.filter(item => item.id !== id);
  const uniqueRows = rebuildRows(workspace);
  record(workspace, 'import.delete', {id});
  return {uniqueRows};
}

export function registryAccounts(workspace: VaultWorkspace, events: Event[]) {
  const registry = new Map<string,{id:string;institution:string;lastFour:string;opened:string;type:string;account:string|null}>();
  const byRow = new Map(events.filter(event=>event.rawKind.startsWith('bank-')).map(event=>[event.id,event.account]));
  const matches = new Map<string,Set<string>>();
  for (const row of workspace.rows) {
    const ledgerAccount = byRow.get(row.fingerprint);
    if (!ledgerAccount || !row.data.Account) continue;
    const set = matches.get(row.data.Account) ?? new Set<string>();
    set.add(ledgerAccount);
    matches.set(row.data.Account,set);
  }
  for (const bank of bankSnapshots(workspace)) {
    const candidates=matches.get(bank.account)??new Set<string>();
    candidates.add(bank.ledgerAccount);
    matches.set(bank.account,candidates);
  }
  for (const batch of workspace.imports) {
    if (batch.format!=='eds-accounts'||batch.status!=='committed'||!Array.isArray(batch.preview.accounts)) continue;
    for (const item of batch.preview.accounts) {
      if (!item || typeof item.account!=='string') continue;
      const number = item.account.replace(/\s/g,'').toUpperCase();
      if (!number) continue;
      const id = hash(number);
      const candidates = matches.get(number);
      const account = workspace.vidLinks?.[id] ?? (candidates?.size===1 ? [...candidates][0] : null);
      registry.set(id,{id,institution:String(item.institution||'Bank account'),lastFour:number.slice(-4),opened:String(item.opened||''),type:String(item.type||''),account});
    }
  }
  return [...registry.values()];
}

export function statementPrices(events: Event[], rates: FxValue[], marketPoints: PricePoint[] = []): PricePoint[] {
  const fx = new Map(rates.filter(rate=>rate.verified).map(rate=>[rate.date+'|'+rate.currency,rate.unitsPerEur]));
  const marketFx = priceLookup(marketPoints.filter(point=>point.source==='Frankfurter / ECB market FX'));
  const prices = new Map<string,PricePoint>();
  const observedAt=(event:Event)=>event.execution?.at??event.statementValuation?.at??event.date;
  for (const event of [...events].sort((a,b)=>observedAt(a).localeCompare(observedAt(b)))) {
    if (event.assetClass==='cash'||!event.symbol) continue;
    const day = taxDate(observedAt(event)), key = event.assetClass+':'+event.symbol, id=key+'|'+day;
    const observation=event.execution??event.statementValuation;
    const currency=observation?.currency??event.currency;
    const rate = currency==='EUR' ? '1' : fx.get(day+'|'+currency);
    if(observation){
      const source=event.execution?'Statement execution':'Statement valuation';
      const eurPerUnit=rate&&D(rate).gt(0)?D(1).div(rate):marketFx('cash:'+currency,day);
      if(eurPerUnit&&(event.execution||prices.get(id)?.source!=='Statement execution')){
        prices.set(id,{key,day,price:D(observation.price).mul(eurPerUnit).toFixed(),source});
      }
      continue;
    }
    if(!['BUY','SELL'].includes(event.kind)||D(event.quantity).lte(0)||!event.legs.some(leg=>leg.asset===key))continue;
    const value = rate && D(rate).gt(0) ? D(event.gross).div(rate) : event.valueEur ? D(event.valueEur) : null;
    if (!value || value.lte(0)) continue;
    prices.set(id,{key,day,price:value.div(event.quantity).toFixed(),source:'Statement execution'});
  }
  return [...prices.values()];
}

export function state(workspace: VaultWorkspace, year: number) {
  const {rows, reviews, rates, settings, rules} = workspace;
  const reviewMap = Object.fromEntries(reviews.map(item => [item.eventId, item]));
  const verifiedFx = new Map(rates.filter(rate=>rate.verified).map(rate=>[rate.date+'|'+rate.currency,rate.unitsPerEur]));
  const events = [...normalize(rows, reviewMap), ...workspace.manual.map(event=>({...event}))].sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const bankTargets=new Map(rows.filter(row=>row.format.startsWith('bank-')).map(row=>[row.fingerprint,
    trackedBankAccount(workspace,row.scope,row.data.Account??'')]));
  for(const event of events){const target=bankTargets.get(event.id);if(target)event.account=target;}
  const ownedAccounts=new Set([
    ...rows.filter(row=>row.format.startsWith('bank-')).map(row=>row.data.Account),
    ...workspace.imports.filter(batch=>batch.status==='committed').flatMap(batch=>[
      ...balancesIn(batch.preview.bankBalances).map(balance=>balance.account),
      ...(batch.format==='eds-accounts'&&Array.isArray(batch.preview.accounts)?
        batch.preview.accounts.flatMap(record=>typeof record?.account==='string'?[record.account.replace(/\s/g,'').toUpperCase()]:[]):[])
    ])
  ].filter(Boolean));
  const sourceRows=transferSourceRows(workspace);
  for(const event of events){
    if(event.rawKind==='bank-swedbank'&&!reviewMap[event.id]?.kind&&event.legs.length===1&&D(event.legs[0].quantity).lt(0)&&bankStatementCategory(event.description)){
      event.kind='EXPENSE';
      reviewMap[event.id]={eventId:event.id,kind:'EXPENSE',note:'Provider fee or loan payment label',updatedAt:event.date};
    }
  }
  applyTransferDecisions(events,workspace.transferDecisions??{});
  reconcileTransfers(events,sourceRows,ownedAccounts,reviewMap);
  const fundingSources=reconcileBrokerFunding(events,reviewMap);
  const bankInvestments=reconcileBankInvestments(events,reviewMap);
  const excludedTransfers=new Set([...bankInvestments.map(item=>item.event.id),
    ...events.filter(event=>event.rawKind==='bank-swedbank'&&!!bankStatementCategory(event.description)).map(event=>event.id)]);
  if(workspace.transferRules){
    const tracked=new Set([...workspace.accounts.map(item=>item.account),...events.map(event=>event.account)]);
    const availableRules=Object.fromEntries(Object.entries(workspace.transferRules).filter(([,rule])=>tracked.has(rule.target)));
    applyTransferRules(events,sourceRows,availableRules,reviewMap,new Set([
      ...excludedTransfers,...workspace.categories.map(item=>item.eventId),...workspace.transferDecisions?.dismissed??[]
    ]));
  }
  const transfers=transactionTransferRoutes(events);
  const transferReview=transferIssues(events,sourceRows,workspace.transferDecisions??{},excludedTransfers);
  const transferReviewIds=new Set(transferReview.map(item=>item.eventId));
  for (const event of events) {
    if (event.valueEur!==null || !['EXPENSE','REFUND','INCOME'].includes(event.kind)) continue;
    const rate = verifiedFx.get(taxDate(event.date)+'|'+event.currency);
    if (rate && D(rate).gt(0)) event.valueEur = D(event.gross).div(rate).toFixed();
  }
  const catalog = discover(events);
  const activeAccounts=new Set(catalog.accounts);
  const absorbed=new Set<string>();
  for(const row of rows){
    if(!row.format.startsWith('bank-')||!row.data.Account)continue;
    const original=bankAccountKey(row.scope,row.data.Account);
    if(bankTargets.get(row.fingerprint)!==original&&!activeAccounts.has(original))absorbed.add(original);
  }
  // An empty manual wallet created before Ledger Wallet imports should not show as another account.
  if(activeAccounts.has('main:ledger-wallet')){
    for(const entry of workspace.accounts){
      const {account,displayName}=entry;
      if(!account.startsWith('manual-')||!/^ledger(?: wallet)?$/i.test(displayName??'')||
        activeAccounts.has(account)||entry.regime!=='ordinary'||entry.evidence)continue;
      if(workspace.accountValuations?.some(item=>item.account===account)||Object.values(workspace.vidLinks??{}).includes(account))continue;
      const cash=workspace.cashBalances?.find(item=>item.account===account);
      if(!cash||D(cash.amountEur).isZero())absorbed.add(account);
    }
  }
  const accounts = [...workspace.accounts.filter(item=>!absorbed.has(item.account)), ...catalog.accounts.filter(key => !workspace.accounts.some(item => item.account === key)).map(defaultAccount)];
  const transferGroups=groupTransferIssues(events,transferReview,year,accounts);
  const transferAiReviewed=transferGroups.filter(group=>group.target&&group.evidence&&workspace.transferAiAccepted?.[group.id]===true);
  const transferAiPending=transferGroups.filter(group=>group.target&&group.evidence&&workspace.transferAiAccepted?.[group.id]===undefined);
  const assets = [...workspace.assets, ...catalog.assets.filter(key => !workspace.assets.some(item => item.key === key)).map(defaultAsset)];
  const today=taxDate(new Date().toISOString());
  const marketPoints=Object.entries(workspace.marketSeries??{}).flatMap(([key,series])=>series.points.filter(point=>point.day<=today).map(point=>({...point,key})));
  const marketFx=priceLookup(marketPoints.filter(point=>point.source==='Frankfurter / ECB market FX'));
  const priceKeys=new Map(assets.flatMap(asset=>[
    [instrumentId(asset.key,'manual',null),asset.key], [instrumentId(asset.key,asset.provider,asset.providerId),asset.key]
  ]));
  const savedPrices=workspace.prices.flatMap(point=>{
    const key=priceKeys.get(point.instrument);
    return key?[{key, day:point.day, price:point.price, source:point.source}]:[];
  });
  const manualPrices=assets.flatMap(asset=>asset.manualPrice&&asset.priceDate?
    [{key:asset.key,day:asset.priceDate,price:asset.manualPrice,source:'Manual'}]:[]);
  const cachedQuotes=workspace.quotes.map(quote=>({key:quote.assetKey,day:quote.asOf.slice(0,10),price:quote.priceEur,source:quote.provider}));
  // Later sources override observations for the same instrument and date only.
  const observations=[...cachedQuotes,...marketPoints,...cashPrices(rates),...statementPrices(events,rates,marketPoints),
    ...importedPrices(rows,rates,marketFx),...savedPrices,...manualPrices];
  const referencePrices=[...new Map(observations.filter(point=>point.day<=today&&D(point.price).gt(0)).map(point=>[point.key+'|'+point.day,point])).values()];
  const latestReferences = new Map<string,PricePoint>();
  for (const point of referencePrices) {
    const prior = latestReferences.get(point.key);
    if(!prior||point.day>=prior.day)latestReferences.set(point.key,point);
  }
  const bankBalances=bankSnapshots(workspace);
  const positionMap=new Map(positions(events).map(position=>[position.account+'|'+position.key,position]));
  for(const balance of bankBalances){
    const account=balance.ledgerAccount,key='cash:'+balance.currency;
    let quantity=D(balance.amount);
    for(const event of events){
      if(event.account!==account)continue;
      const day=taxDate(event.date);
      if(day<balance.date||day===balance.date&&balance.position==='closing')continue;
      for(const leg of event.legs)if(leg.asset===key)quantity=quantity.plus(leg.quantity);
    }
    positionMap.set(account+'|'+key,{account,key,quantity:quantity.toFixed(),warning:null});
  }
  const manualBalances=new Map((workspace.cashBalances??[]).map(balance=>[balance.account,balance]));
  const activeManualBalances=new Map<string,CashBalance>();
  for(const [account,balance] of manualBalances){
    if(absorbed.has(account))continue;
    if(bankBalances.some(bank=>bank.ledgerAccount===account&&bank.currency==='EUR'&&bank.date>balance.recordedOn))continue;
    const included=new Set(balance.includedManualEntries);
    let quantity=D(balance.amountEur);
    for(const event of events){
      if(event.account!==account)continue;
      const day=taxDate(event.date);
      const newSameDay=day===balance.recordedOn&&event.rawKind==='manual'&&!included.has(event.id);
      if(day<=today&&(day>balance.recordedOn||newSameDay)){
        for(const leg of event.legs)if(leg.asset==='cash:EUR')quantity=quantity.plus(leg.quantity);
      }
    }
    activeManualBalances.set(account,balance);
    positionMap.set(account+'|cash:EUR',{account,key:'cash:EUR',quantity:quantity.toFixed(),warning:null});
  }
  const holdings = [...positionMap.values()].map(position => {
    const setting = assets.find(item => item.key === position.key);
    const quote = workspace.quotes.find(item => item.assetKey === position.key);
    const eurCash = position.key === 'cash:EUR';
    const undatedManual = setting?.provider==='manual'&&!setting.priceDate ? setting.manualPrice : null;
    const reference = latestReferences.get(position.key);
    const datedQuote=setting?.provider!=='manual'&&quote&&quote.asOf.slice(0,10)<=today?quote:undefined;
    const fallback = !eurCash&&!undatedManual&&reference&&(!datedQuote||reference.day>=datedQuote.asOf.slice(0,10))?reference:undefined;
    const chosen = eurCash ? '1' : undatedManual ?? fallback?.price ?? datedQuote?.priceEur;
    return {
      ...position, name: setting?.name || position.key.split(':')[1], price: chosen ?? null,
      value: chosen && !position.warning ? D(position.quantity).mul(chosen).toFixed(2) : null,
      provider: eurCash ? 'EUR' : fallback?.source ?? setting?.provider ?? 'unmapped', providerId: setting?.providerId || '',
      asOf: fallback?.day ?? datedQuote?.asOf,
      estimated: fallback?.source.startsWith('Statement ')??false,
      stale: !fallback && !!quote && Date.now() - Date.parse(quote.fetchedAt) > 48 * 60 * 60 * 1000
    };
  });
  const recorded = new Map((workspace.accountValuations??[]).map(item=>[item.account,item]));
  const holdingsValue = new Map<string,ReturnType<typeof D>>();
  for (const holding of holdings) {
    if (holding.value===null) continue;
    holdingsValue.set(holding.account,(holdingsValue.get(holding.account)??D(0)).plus(holding.value));
  }
  const currentMarkets=new Map<string,string>();
  for(const holding of holdings){
    if(holding.key.startsWith('cash:')||holding.value===null||!holding.asOf||!/^(Yahoo Finance|CoinGecko|Kraken|Frankfurter \/ ECB market FX)/.test(holding.provider))continue;
    const day=holding.asOf.slice(0,10);
    if(day>(currentMarkets.get(holding.account)??''))currentMarkets.set(holding.account,day);
  }
  const trackedAccounts=new Set([...bankBalances.map(balance=>balance.ledgerAccount),...events.filter(event=>event.sourceIds.length>0).map(event=>event.account)]);
  const accountValues=accounts.map(({account})=>{
    const saved=recorded.get(account);
    const manualBalance=activeManualBalances.get(account);
    const report=saved&&(currentMarkets.get(account)??'')<=saved.recordedOn&&
      (!manualBalance||saved.recordedOn>manualBalance.recordedOn)?saved:null;
    const reconstructed=holdingsValue.get(account)?.toFixed(2)??null;
    return {account,tracked:trackedAccounts.has(account),amountEur:report?.amountEur??reconstructed,reconstructed,report,savedReport:saved??null,manualBalance:manualBalances.get(account)??null,usesManualBalance:!!manualBalance&&!report};
  });
  const tax = calculateYear(events, year, rates, accounts, settings.costMethod);
  const groups = reviewGroups(events, year);
  const eventsById=new Map(events.map(event=>[event.id,event]));
  const taxAiCases=groups.map(group=>{
    const candidate=taxAiCase(group,events,eventsById);
    return {...candidate,group,decision:workspace.taxAiSuggestions?.[candidate.id]};
  });
  const taxAiReviewed=taxAiCases.flatMap(item=>item.treatment&&item.decision===item.treatment?[{...item,treatment:item.treatment}]:[]);
  const taxAiEvidence=taxAiCases.flatMap(item=>{
    const decision=item.decision;
    return decision&&typeof decision==='object'&&item.steps.includes(decision.focus)?[{...item,focus:decision.focus}]:[];
  });
  const taxAiPending=taxAiCases.filter(item=>item.decision===undefined);
  const incomeIds=new Set(events.filter(isBudgetIncome).map(event=>event.id));
  const names=(direction:'spending'|'income')=>[
    ...workspace.rules.filter(rule=>(rule.direction??'spending')===direction).map(rule=>rule.category),
    ...workspace.categories.filter(item=>incomeIds.has(item.eventId)===(direction==='income')).map(item=>item.category)
  ];
  const spendingCategories=[...new Set([...defaultCategories,...(workspace.spendingCategories??[]),...names('spending')])];
  const incomeCategories=[...new Set([...defaultIncomeCategories,...(workspace.incomeCategories??[]),...names('income')])];
  const overrides=Object.fromEntries(workspace.categories.map(item=>[item.eventId,item.category]));
  const categoryChoices={spending:spendingCategories,income:incomeCategories};
  const categoryCandidates:{merchant:string;direction:CategoryDirection;localCategory?:string}[]=[];
  const categoryRetryCandidates:typeof categoryCandidates=[];
  const categoryBases={spending:categoryBasis(spendingCategories),income:categoryBasis(incomeCategories)};
  const candidatesSeen=new Set<string>();
  const categoryHints:Record<string,string>={};
  const pendingYears=new Map<number,number>();
  const categoryReviewCoverage={eligible:0,noSuggestion:0,missingLabel:0};
  const pending=new Map<string,{eventId:string;direction:CategoryDirection;description:string;count:number;learnable:boolean;transferable:boolean}>();
  const aiReviewed=new Map<string,{direction:CategoryDirection;description:string;category:string;eventIds:string[];learnable:boolean;transferable:boolean;
    confidence:'high'|'low';proposed:boolean;suggestionKeys:string[]}>();
  for(const event of [...events].reverse()){
    const direction=budgetDirection(event);
    if(!direction)continue;
    const source=sourceRows.get(event.sourceIds[0]);
    const party=source?.data.CategoryMerchant||source?.data.Counterparty;
    const local=direction==='income'&&source?.format.startsWith('bank-')?bankPersonalCategoryHint(source.data.Description):null;
    const merchant=local?.merchant||safeMerchantHint(party||(source?.format==='cdc-card'?source.data['Transaction Description']:undefined))||
      (source?.format==='bank-swedbank'?swedbankCardMerchantHint(party,source.data.Description):null);
    const key=merchant?categorySuggestionKey(direction,merchant):null;
    const saved=key?workspace.categorySuggestions?.[key]:undefined;
    if(merchant&&!local)categoryHints[event.id]=merchant;
    if(budgetCategory(event,overrides,rules))continue;
    if(source?.format==='bank-swedbank'&&maskedRevolutTopUp.test(event.description)&&transferReviewIds.has(event.id))continue;
    const suggestion=saved?.category&&!saved.rejected&&(saved.proposed||categoryChoices[direction].includes(saved.category))?saved.category:null;
    const categoryYear=Number(taxDate(event.date).slice(0,4));
    // An unmatched merchant is asked again once the category list it was matched against has changed.
    const stale=!!saved&&!saved.category&&!saved.rejected&&saved.basis!==categoryBases[direction];
    if(merchant&&key&&!candidatesSeen.has(key)){
      candidatesSeen.add(key);
      const entry={direction,merchant,...(local?{localCategory:local.category}:{})};
      if(!saved||stale)categoryCandidates.push(entry);
      else if(!saved.category&&!saved.rejected)categoryRetryCandidates.push(entry);
    }
    pendingYears.set(categoryYear,(pendingYears.get(categoryYear)??0)+1);
    const identity=reusableMerchant(event.description);
    const group=direction+'|'+(identity||event.id);
    if(suggestion){
      const suggestedGroup=JSON.stringify([group,suggestion]);
      const prior=aiReviewed.get(suggestedGroup);
      if(prior){
        prior.eventIds.push(event.id);
        if(saved?.confidence!=='high')prior.confidence='low';
        if(key&&!prior.suggestionKeys.includes(key))prior.suggestionKeys.push(key);
      }else aiReviewed.set(suggestedGroup,{direction,description:event.description,category:suggestion,eventIds:[event.id],
        learnable:!!identity,transferable:canConfirmCashTransfer(event),confidence:saved?.confidence==='high'?'high':'low',
        proposed:!!saved?.proposed&&!categoryChoices[direction].includes(suggestion),suggestionKeys:key?[key]:[]});
      continue;
    }
    if(categoryYear!==year)continue;
    categoryReviewCoverage[merchant?(!saved||stale?'eligible':'noSuggestion'):'missingLabel']++;
    const prior=pending.get(group);
    if(prior)prior.count++;
    else pending.set(group,{eventId:event.id,description:event.description,direction,count:1,
      learnable:!!identity,transferable:canConfirmCashTransfer(event)});
  }
  const expenses=expenseSummary(events,year,overrides,rules);
  const income=incomeSummary(events,year,overrides,rules,verifiedFx);
  const imports = [...workspace.imports].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(({id, filename, format, status, rowCount, preview, scope, createdAt}) => ({id, filename, format, status, rowCount, preview, scope, createdAt}));
  const statementAccounts=bankBalances.map(({ledgerAccount,currency,date,position})=>({account:ledgerAccount,currency,date,position}));
  // Low-confidence and new-category suggestions come first so they get a look before Apply all.
  const aiReviewedCategories=[...aiReviewed.values()].sort((a,b)=>Number(a.confidence==='high')-Number(b.confidence==='high')||Number(b.proposed)-Number(a.proposed));
  return {
    year, years: [...new Set(events.map(e => Number(e.date.slice(0,4))).concat(year))].sort((a,b) => b-a),
    events, transfers, holdings, tax, expenses, income, investmentFunding:investmentFunding(events,accounts,fundingSources,verifiedFx,year,bankInvestments), groups, imports, settings, rules, accounts, rates, assets, referencePrices, spendingCategories, incomeCategories, statementAccounts, accountValues, vidAccounts: registryAccounts(workspace, events), theme: workspace.theme ?? 'light',
    categoryCandidates,categoryRetryCandidates,categoryHints,categoryReviewCoverage,categoryAiEnabled:workspace.categoryAiEnabled===true,categoryOpenAiKeySaved:!!workspace.categoryOpenAiKey,
    statementProfiles:workspace.statementProfiles??[],
    taxAiReviewed,taxAiEvidence,taxAiPending,taxAiVersion:hash(JSON.stringify([
      taxAiReviewed.map(item=>item.id),taxAiEvidence.map(item=>[item.id,item.focus])
    ])),
    valuationCurrencies:[...new Set([
      ...rows.filter(row=>row.format==='market-prices').map(row=>row.data.Currency),
      ...events.map(event=>(event.execution??event.statementValuation)?.currency)
    ].filter((currency):currency is string=>!!currency&&currency!=='EUR'))],
    transferReview,transferGroups,transferAiReviewed,transferAiPending,transferRules:workspace.transferRules??{},
    monthlySpending:monthlySpending(events,taxDate),
    pendingCategories:[...pending.values()],
    aiReviewedCategories,
    aiReviewVersion:hash(JSON.stringify(aiReviewedCategories)),
    pendingCategoryYears:[...pendingYears].sort(([a],[b])=>b-a).map(([year,count])=>({year,count})),
    statistics: {events: events.length, rawRows: rows.length, valuedAssets: holdings.filter(h => h.value !== null).length,
      unpricedAssets: holdings.filter(h => h.value === null).length, portfolioValue: accountValues.reduce((sum, item) => sum.plus(item.amountEur || 0), D(0)).toFixed(2)}
  };
}
