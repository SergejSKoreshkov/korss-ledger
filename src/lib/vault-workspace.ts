import {discover} from './catalog';
import {identifyRows} from './duplicates';
import {calculateYear, defaultCategories, expenseSummary, positions} from './engine';
import {D, taxDate} from './money';
import {reviewGroups} from './review-groups';
import type {PricePoint} from './price-history';
import {normalize} from './normalize';
import {hash, parseStatement} from './parser';
import {decodeKey, encodeKey} from './vault-crypto';
import type {AccountPolicy, Event, Format, FxValue, ReviewValue, SourceRow} from './types';

type ImportBatch = {
  id: string;
  filename: string;
  sha256: string;
  scope: string;
  format: Format;
  status: 'preview' | 'committed';
  rowCount: number;
  raw: string;
  preview: Record<string, unknown>;
  createdAt: string;
};
type Account = AccountPolicy & {displayName: string | null; color: string | null};
type Asset = {key: string; name: string | null; provider: string; providerId: string | null; manualPrice: string | null; priceDate: string | null};

export const defaultAccount = (account: string): Account => ({
  account, displayName: null, color: null, regime: 'ordinary', effectiveOn: null, evidence: null, openingContributionEur: null
});
export const defaultAsset = (key: string): Asset => ({key, name: null, provider: 'manual', providerId: null, manualPrice: null, priceDate: null});
export const defaultSettings = {
  id: 'main', personalCode: '', name: '', email: '', phone: '', costMethod: 'FIFO', costMethodSince: 2020
};

export type VaultWorkspace = {
  version: 1;
  theme?: 'light' | 'dark';
  spendingCategories?: string[];
  vidLinks?: Record<string, string>;
  imports: ImportBatch[];
  identities: {key: string; fingerprint: string}[];
  rows: (SourceRow & {batchId: string})[];
  reviews: (ReviewValue & {eventId: string; updatedAt: string})[];
  rates: FxValue[];
  accounts: Account[];
  categories: {eventId: string; category: string}[];
  rules: {id: string; contains: string; category: string}[];
  assets: Asset[];
  settings: typeof defaultSettings;
  manual: (Event & {group?: string})[];
  history: {action: string; detail: unknown; createdAt: string}[];
  prices: {instrument: string; day: string; price: string; source: string}[];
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

function readImport(batch: ImportBatch) {
  return identifyRows(parseStatement(batch.filename, decodeKey(batch.raw), batch.scope).rows);
}

export function previewImport(workspace: VaultWorkspace, filename: string, bytes: Uint8Array, scope: string, selection: string[]) {
  const sha256 = hash(bytes);
  const parsed = parseStatement(filename, bytes, scope);
  const {format} = parsed;
  const rows = identifyRows(parsed.rows);
  const summary = {...parsed.summary, detected: discover(normalize(parsed.rows)), warnings: parsed.warnings, sample: parsed.rows.slice(0, 5).map(r => r.data), format};
  let batch = workspace.imports.find(item => item.sha256 === sha256 && item.scope === scope && item.format === format);
  if (!batch) {
    batch = {id: crypto.randomUUID(), filename, sha256, scope, format, rowCount: rows.length, raw: encodeStatement(bytes), preview: summary, status: 'preview', createdAt: new Date().toISOString()};
    workspace.imports.push(batch);
  }
  const fingerprints = new Set(workspace.rows.filter(row => row.scope === scope && row.format === format).map(row => row.fingerprint));
  const known = new Set(workspace.identities.filter(identity => fingerprints.has(identity.fingerprint)).map(identity => identity.key));
  for (const candidate of workspace.imports) {
    if (selection.includes(candidate.id) && candidate.scope === scope && candidate.format === format && candidate.status === 'preview') {
      for (const {key} of readImport(candidate)) known.add(key);
    }
  }
  const duplicates = rows.filter(({key}) => known.has(key)).length;
  return {id: batch.id, status: batch.status, duplicate: batch.status === 'committed' || selection.includes(batch.id), preview: {...summary, added: rows.length - duplicates, duplicates}};
}

export function rebuildRows(workspace: VaultWorkspace) {
  const batches = workspace.imports.filter(item => item.status === 'committed')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const identities = new Map(workspace.identities.map(row => [row.key, row.fingerprint]));
  const reserved = new Set(identities.values());
  const unique = new Set<string>();
  workspace.rows = [];
  for (const batch of batches) {
    for (const {key, row} of readImport(batch)) {
      if (unique.has(key)) continue;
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
  for (const account of catalog.accounts) if (!workspace.accounts.some(item => item.account === account)) workspace.accounts.push(defaultAccount(account));
  for (const key of catalog.assets) if (!workspace.assets.some(item => item.key === key)) workspace.assets.push(defaultAsset(key));
  return workspace.rows.length;
}

export function commitImport(workspace: VaultWorkspace, ids: string[]) {
  const wanted = new Set(ids);
  const found = workspace.imports.filter(item => wanted.has(item.id));
  if (found.length !== wanted.size) throw Error('An import was not found.');
  const before = workspace.rows.length;
  for (const item of found) item.status = 'committed';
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

export function statementPrices(events: Event[], rates: FxValue[]): PricePoint[] {
  const fx = new Map(rates.filter(rate=>rate.verified).map(rate=>[rate.date+'|'+rate.currency,rate.unitsPerEur]));
  const prices = new Map<string,PricePoint>();
  for (const event of events) {
    if (event.assetClass==='cash'||!['BUY','SELL'].includes(event.kind)||!event.symbol||D(event.quantity).lte(0)) continue;
    const day = taxDate(event.date), key = event.assetClass+':'+event.symbol;
    const rate = event.currency==='EUR' ? '1' : fx.get(day+'|'+event.currency);
    const value = rate && D(rate).gt(0) ? D(event.gross).div(rate) : event.valueEur ? D(event.valueEur) : null;
    if (!value || value.lte(0)) continue;
    prices.set(key+'|'+day,{key,day,price:value.div(event.quantity).toFixed(),source:'Statement execution'});
  }
  return [...prices.values()];
}

export function state(workspace: VaultWorkspace, year: number) {
  const {rows, reviews, rates, settings, rules} = workspace;
  const reviewMap = Object.fromEntries(reviews.map(item => [item.eventId, item]));
  const verifiedFx = new Map(rates.filter(rate=>rate.verified).map(rate=>[rate.date+'|'+rate.currency,rate.unitsPerEur]));
  const events = [...normalize(rows, reviewMap), ...workspace.manual].sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  for (const event of events) {
    if (event.valueEur!==null || !['EXPENSE','REFUND'].includes(event.kind)) continue;
    const rate = verifiedFx.get(taxDate(event.date)+'|'+event.currency);
    if (rate && D(rate).gt(0)) event.valueEur = D(event.gross).div(rate).toFixed();
  }
  const catalog = discover(events);
  const accounts = [...workspace.accounts, ...catalog.accounts.filter(key => !workspace.accounts.some(item => item.account === key)).map(defaultAccount)];
  const assets = [...workspace.assets, ...catalog.assets.filter(key => !workspace.assets.some(item => item.key === key)).map(defaultAsset)];
  const referencePrices = statementPrices(events, rates);
  const latestReferences = new Map<string,PricePoint>();
  for (const point of referencePrices) {
    const prior = latestReferences.get(point.key);
    if (!prior || point.day>=prior.day) latestReferences.set(point.key,point);
  }
  const holdings = positions(events).map(position => {
    const setting = assets.find(item => item.key === position.key);
    const quote = workspace.quotes.find(item => item.assetKey === position.key);
    const eurCash = position.key === 'cash:EUR';
    const configured = setting?.provider==='manual' ? setting.manualPrice : quote?.priceEur;
    const reference = latestReferences.get(position.key);
    const fallback = !configured && !eurCash ? reference : undefined;
    const chosen = eurCash ? '1' : configured ?? fallback?.price;
    return {
      ...position, name: setting?.name || position.key.split(':')[1], price: chosen ?? null,
      value: chosen ? D(position.quantity).mul(chosen).toFixed(2) : null,
      provider: eurCash ? 'EUR' : fallback?.source ?? setting?.provider ?? 'unmapped', providerId: setting?.providerId || '',
      asOf: fallback?.day ?? (setting?.provider === 'manual' ? setting.priceDate : quote?.asOf),
      estimated: !!fallback,
      stale: !!quote && Date.now() - Date.parse(quote.fetchedAt) > 48 * 60 * 60 * 1000
    };
  });
  const tax = calculateYear(events, year, rates, accounts, settings.costMethod);
  const expenses = expenseSummary(events, year, Object.fromEntries(workspace.categories.map(item => [item.eventId, item.category])), rules);
  const groups = reviewGroups(events, year);
  const spendingCategories = [...new Set([...defaultCategories,...(workspace.spendingCategories??[]),...workspace.rules.map(rule=>rule.category),...workspace.categories.map(item=>item.category)])];
  const imports = [...workspace.imports].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(({id, filename, format, status, rowCount, preview, scope, createdAt}) => ({id, filename, format, status, rowCount, preview, scope, createdAt}));
  return {
    year, years: [...new Set(events.map(e => Number(e.date.slice(0,4))).concat(year))].sort((a,b) => b-a),
    events, holdings, tax, expenses, groups, imports, settings, rules, accounts, rates, assets, referencePrices, spendingCategories, vidAccounts: registryAccounts(workspace, events), theme: workspace.theme ?? 'light',
    statistics: {events: events.length, rawRows: rows.length, valuedAssets: holdings.filter(h => h.value !== null).length,
      unpricedAssets: holdings.filter(h => h.value === null).length, portfolioValue: holdings.reduce((sum, h) => sum.plus(h.value || 0), D(0)).toFixed(2)}
  };
}
