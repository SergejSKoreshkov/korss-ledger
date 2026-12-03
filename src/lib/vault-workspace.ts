import {discover} from './catalog';
import {identifyRows} from './duplicates';
import {calculateYear, expenseSummary, positions} from './engine';
import {D} from './money';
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

export function state(workspace: VaultWorkspace, year: number) {
  const {rows, reviews, rates, settings, rules} = workspace;
  const reviewMap = Object.fromEntries(reviews.map(item => [item.eventId, item]));
  const events = [...normalize(rows, reviewMap), ...workspace.manual].sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const catalog = discover(events);
  const accounts = [...workspace.accounts, ...catalog.accounts.filter(key => !workspace.accounts.some(item => item.account === key)).map(defaultAccount)];
  const assets = [...workspace.assets, ...catalog.assets.filter(key => !workspace.assets.some(item => item.key === key)).map(defaultAsset)];
  const holdings = positions(events).map(position => {
    const setting = assets.find(item => item.key === position.key);
    const quote = workspace.quotes.find(item => item.assetKey === position.key);
    const eurCash = position.key === 'cash:EUR';
    const chosen = eurCash ? '1' : setting?.provider === 'manual' ? setting.manualPrice : quote?.priceEur;
    return {
      ...position, name: setting?.name || position.key.split(':')[1], price: chosen ?? null,
      value: chosen ? D(position.quantity).mul(chosen).toFixed(2) : null,
      provider: eurCash ? 'EUR' : setting?.provider || 'unmapped', providerId: setting?.providerId || '',
      asOf: setting?.provider === 'manual' ? setting.priceDate : quote?.asOf,
      stale: !!quote && Date.now() - Date.parse(quote.fetchedAt) > 48 * 60 * 60 * 1000
    };
  });
  const tax = calculateYear(events, year, rates, accounts, settings.costMethod);
  const expenses = expenseSummary(events, year, Object.fromEntries(workspace.categories.map(item => [item.eventId, item.category])), rules);
  const issues = events.filter(e => e.warnings.length).map(e => ({
    eventId: e.id, date: e.date, description: e.description, kind: e.kind, symbol: e.symbol,
    warnings: e.warnings, treatment: e.treatment, basisEur: e.basisEur
  }));
  const imports = [...workspace.imports].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(({id, filename, format, status, rowCount, preview, scope, createdAt}) => ({id, filename, format, status, rowCount, preview, scope, createdAt}));
  return {
    year, years: [...new Set(events.map(e => Number(e.date.slice(0,4))).concat(year))].sort((a,b) => b-a),
    events, holdings, tax, expenses, issues, imports, settings, rules, accounts, rates, assets, theme: workspace.theme ?? 'light',
    statistics: {events: events.length, rawRows: rows.length, valuedAssets: holdings.filter(h => h.value !== null).length,
      unpricedAssets: holdings.filter(h => h.value === null).length, portfolioValue: holdings.reduce((sum, h) => sum.plus(h.value || 0), D(0)).toFixed(2)}
  };
}
