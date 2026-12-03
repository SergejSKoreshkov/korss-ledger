import {z} from 'zod';
import {csv} from './csv';
import {evolution, priceGrowth} from './evolution';
import {taxDate} from './money';
import {instrumentId, shiftDay} from './price-history';
import {exportDk} from './vid';
import type {Event} from './types';
import type {ClientVault} from './vault-client';
import {commitImport, defaultAccount, defaultAsset, deleteImport, record, replaceRecord, state, type VaultWorkspace} from './vault-workspace';

const decimal = z.string().regex(/^\d+(\.\d{1,30})?$/);
const accountName = z.string().trim().min(1).max(100);

export function workspaceActions(vault: ClientVault) {
  return async function api(route: string, input?: unknown, method = 'POST') {
    const [path, query] = route.split('?');
    const params = new URLSearchParams(query);
    const year = z.coerce.number().int().min(2018).max(2100).parse(params.get('year') || new Date().getFullYear());
    if (path === 'source' && method === 'GET') {
      const ids = new Set((params.get('id') || '').split(',').slice(0, 100));
      return vault.read(workspace => workspace.rows.filter(row => ids.has(row.fingerprint)).map(row => ({
        line: row.line, data: row.data, batch: {filename: workspace.imports.find(item => item.id === row.batchId)?.filename}
      })));
    }

    return vault.update(async workspace => {
      if (path === 'imports/commit' && method === 'POST') {
        return commitImport(workspace, z.object({ids: z.array(z.string()).min(1).max(30)}).parse(input).ids);
      }
      if (path.startsWith('imports/') && method === 'DELETE') return deleteImport(workspace, path.slice(8));
      if (path === 'account/display') {
        const data = z.object({account: accountName, displayName: z.string().trim().min(1).max(80), color: z.string().regex(/^#[0-9a-f]{6}$/i)}).parse(input);
        const previous = workspace.accounts.find(item => item.account === data.account) ?? defaultAccount(data.account);
        replaceRecord(workspace.accounts, item => item.account === data.account, {...previous, ...data});
      } else if (path === 'account') {
        const data = z.object({account: accountName, regime: z.enum(['ordinary','investment']), effectiveOn: z.iso.date().nullable(), evidence: z.string().nullable(), openingContributionEur: decimal.nullable()}).parse(input);
        if (data.regime === 'investment' && (!data.effectiveOn || !data.evidence || data.openingContributionEur === null)) throw Error('Registration date, evidence and opening contribution balance are required.');
        const previous = workspace.accounts.find(item => item.account === data.account) ?? defaultAccount(data.account);
        replaceRecord(workspace.accounts, item => item.account === data.account, {...previous, ...data});
        record(workspace, 'account.regime', data);
      } else if (path === 'daily') {
        const data = z.object({kind: z.enum(['EXPENSE','INCOME','INTERNAL']), account: accountName, destination: accountName.optional().or(z.literal('')), date: z.iso.date(), amount: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/), description: z.string().trim().min(1).max(200), category: z.string().max(60).optional()}).parse(input);
        if (Number(data.amount) <= 0) throw Error('Enter a positive amount.');
        if (data.kind === 'INTERNAL' && (!data.destination || data.destination === data.account)) throw Error('Choose a different destination account.');
        const group = crypto.randomUUID();
        const entries = [{account: data.account, sign: data.kind === 'INCOME' ? '' : '-'}];
        if (data.kind === 'INTERNAL' && data.destination) entries.push({account: data.destination, sign: ''});
        for (const {account, sign} of entries) {
          const id = crypto.randomUUID();
          workspace.manual.push({
            id, account, date: data.date + 'T12:00:00Z', kind: data.kind, description: data.description,
            symbol: 'EUR', assetClass: 'cash', currency: 'EUR', gross: data.amount, quantity: data.amount,
            valueEur: data.amount, fee: '0', legs: [{asset: 'cash:EUR', quantity: sign + data.amount}],
            warnings: [], sourceIds: [], rawKind: 'manual', group
          });
          if (data.kind === 'EXPENSE' && data.category) workspace.categories.push({eventId: id, category: data.category});
        }
        record(workspace, 'daily.create', {group, kind: data.kind});
      } else if (path === 'manual') {
        const data = z.object({date: z.iso.date(), description: z.string().min(1).max(200), kind: z.enum(['EXPENSE','REFUND','TRANSFER_IN']), account: accountName, symbol: z.string().regex(/^[A-Z0-9._-]{1,30}$/), assetClass: z.enum(['stock','crypto','cash']), quantity: decimal, gross: decimal, basisEur: decimal.optional()}).parse(input);
        const expense = data.kind !== 'TRANSFER_IN';
        const asset = expense ? 'cash:EUR' : data.assetClass + ':' + data.symbol;
        const quantity = expense ? data.gross : data.quantity;
        const id = crypto.randomUUID();
        workspace.manual.push({
          ...data, id, date: data.date + 'T12:00:00.000Z', currency: 'EUR', fee: '0', valueEur: data.gross,
          legs: [{asset, quantity: data.kind === 'EXPENSE' ? '-' + quantity : quantity}], sourceIds: [],
          warnings: !expense && !data.basisEur ? ['Manual holding needs documented acquisition cost before disposal.'] : [], rawKind: 'manual'
        });
        return {id};
      } else if (path.startsWith('manual/') && method === 'DELETE') {
        const id = path.slice(7);
        const entry = workspace.manual.find(item => item.id === id);
        if (!entry) throw Error('Entry was not found.');
        const removed = new Set(workspace.manual.filter(item => item.id === id || entry.group && item.group === entry.group).map(item => item.id));
        workspace.manual = workspace.manual.filter(item => !removed.has(item.id));
        workspace.categories = workspace.categories.filter(item => !removed.has(item.eventId));
        record(workspace, 'daily.delete', {id, group: entry.group ?? null});
      } else if (path === 'review') {
        const data = z.object({eventId: z.string(), kind: z.enum(['BUY','SELL','SWAP','REWARD','CASHBACK','DIVIDEND','FEE','DEPOSIT','WITHDRAWAL','TRANSFER_IN','TRANSFER_OUT','INTERNAL','EXPENSE','REFUND','CORPORATE','OTHER']).optional(), basisEur: decimal.nullable().optional(), receivedAt: z.iso.date().nullable().optional(), treatment: z.enum(['unresolved','income','exempt','rebate','zero-basis','reviewed']).optional(), note: z.string().min(5).max(2000)}).parse(input);
        const previous = workspace.reviews.find(item => item.eventId === data.eventId);
        replaceRecord(workspace.reviews, item => item.eventId === data.eventId, {...previous, ...data, updatedAt: new Date().toISOString()});
        record(workspace, 'review.save', data);
      } else if (path === 'category') {
        const {eventId, category, contains} = z.object({eventId: z.string(), category: z.string().min(1).max(60), contains: z.string().max(100).optional()}).parse(input);
        replaceRecord(workspace.categories, item => item.eventId === eventId, {eventId, category});
        if (contains) {
          const match = contains.toLowerCase();
          const prior = workspace.rules.find(item => item.contains === match);
          replaceRecord(workspace.rules, item => item.contains === match, {id: prior?.id ?? crypto.randomUUID(), contains: match, category});
        }
      } else if (path === 'settings') {
        const data = z.object({personalCode: z.string().regex(/^(\d{11})?$/), name: z.string().max(120), email: z.string().max(120), phone: z.string().max(30), costMethod: z.enum(['FIFO','AVERAGE']), costMethodSince: z.number().int().min(2000).max(2100)}).parse(input);
        const previous = workspace.settings;
        if (previous.costMethod !== data.costMethod && new Date().getFullYear() - previous.costMethodSince < 10 && workspace.rows.length) throw Error('The saved cost method is within its ten-year commitment. Review the historical method before changing it.');
        workspace.settings = {...previous, ...data};
      } else if (path === 'asset') {
        const data = z.object({key: z.string(), name: z.string().max(120).optional(), provider: z.literal('manual'), manualPrice: decimal.nullable(), priceDate: z.iso.date().nullable()}).parse(input);
        const prior = workspace.assets.find(item => item.key === data.key) ?? defaultAsset(data.key);
        replaceRecord(workspace.assets, item => item.key === data.key, {...prior, ...data, providerId: null});
        if (data.priceDate && data.manualPrice) {
          const instrument = instrumentId(data.key, 'manual', null);
          replaceRecord(workspace.prices, p => p.instrument === instrument && p.day === data.priceDate, {
            instrument, day: data.priceDate, price: data.manualPrice, source: 'Manual'
          });
        }
      } else if (path === 'fx') {
        const rate = z.object({date: z.iso.date(), currency: z.string().regex(/^[A-Z]{3}$/), unitsPerEur: decimal, source: z.string().min(5).max(1000), verified: z.boolean()}).parse(input);
        if (Number(rate.unitsPerEur) <= 0) throw Error('Rate must be positive.');
        replaceRecord(workspace.rates, item => item.date === rate.date && item.currency === rate.currency, rate);
      } else if (path === 'fx/sync') {
        return syncPublicFx(workspace, state(workspace, year).events, year);
      } else {
        throw Error('Unknown workspace action.');
      }
      return {ok: true};
    });
  };
}

async function syncPublicFx(workspace: VaultWorkspace, events: Event[], year: number) {
  const needs = new Map<string, {date: string; currency: string}>();
  for (const event of events) {
    const date = taxDate(event.date);
    if (Number(date.slice(0, 4)) <= year && event.currency !== 'EUR' && ['BUY','SELL','DIVIDEND','DEPOSIT','WITHDRAWAL','REWARD','CASHBACK'].includes(event.kind)) {
      needs.set(date + '|' + event.currency, {date, currency: event.currency});
    }
  }
  const missing = [...needs.values()].filter(item => !workspace.rates.some(rate => rate.date === item.date && rate.currency === item.currency && rate.verified));
  if (!missing.length) return {saved: 0, remaining: 0, errors: []};
  const response = await fetch('https://api.frankfurter.dev/v1/2017-01-01..?base=EUR', {
    credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) throw Error('The public Frankfurter / ECB rates could not be downloaded.');
  const body: {rates: Record<string, Record<string, number>>} = await response.json();
  const errors: string[] = [];
  let saved = 0;
  const oldest = '2017-01-01';
  const latest = new Date().toISOString().slice(0, 10);
  for (const item of missing) {
    let published = shiftDay(item.date, -1);
    let value = body.rates[published]?.[item.currency];
    for (let offset = 1; !(value > 0) && offset <= 7 && published > oldest && published <= latest; offset++) {
      published = shiftDay(published, -1);
      value = body.rates[published]?.[item.currency];
    }
    if (!(value > 0)) {
      errors.push(item.date + ' ' + item.currency + ': rate unavailable');
      continue;
    }
    replaceRecord(workspace.rates, rate => rate.date === item.date && rate.currency === item.currency, {
      ...item, unitsPerEur: String(value), verified: true, source: 'Frankfurter / ECB; published ' + published + '; retrieved ' + new Date().toISOString()
    });
    saved++;
  }
  return {saved, remaining: missing.length - saved, errors: errors.slice(0, 10)};
}

export function portfolioHistory(workspace: VaultWorkspace, account: string, days: number) {
  const end = shiftDay(taxDate(new Date().toISOString()), -1);
  const first = shiftDay(end, 1 - days);
  const current = state(workspace, Number(end.slice(0, 4)));
  const ids = new Map(current.assets.map(asset => [instrumentId(asset.key, asset.provider, asset.provider === 'manual' ? null : asset.providerId), asset.key]));
  const points = workspace.prices.flatMap(item => {
    const key = ids.get(item.instrument);
    return key && item.day <= end ? [{key, day: item.day, price: item.price, source: item.source}] : [];
  });
  const held = new Set(current.holdings.filter(item => account ? item.account === account : /:(revolut|cdc)$/.test(item.account)).map(item => item.key));
  return {
    history: evolution(current.events, points, end, days, account),
    growth: [...held].sort().map(key => ({key, change: priceGrowth(points.filter(point => point.key === key), first, end)}))
  };
}

export function createExport(workspace: VaultWorkspace, path: string, year: number, quarter: number | null) {
  const current = state(workspace, year);
  if (path === 'export/dk') return {
    text: exportDk(current.tax, current.settings, quarter),
    name: 'VID-DK-' + year + (quarter ? '-Q' + quarter : '') + '.xml', type: 'application/xml'
  };
  if (path === 'export/tax') return {
    text: csv(current.tax.lines.map(line => ({...line, warnings: line.warnings.join(' | ')}))),
    name: 'tax-workings-' + year + '.csv', type: 'text/csv'
  };
  if (path === 'export/income') return {text: csv(current.tax.income), name: 'D2-income-worksheet-' + year + '.csv', type: 'text/csv'};
  if (path === 'export/expenses') return {text: csv(current.expenses.rows), name: 'expenses-' + year + '.csv', type: 'text/csv'};
  if (path === 'export/evidence') {
    const files = workspace.imports.filter(item => item.status === 'committed').map(({filename, sha256, scope}) => ({filename, sha256, scope}));
    const {tax: report, accounts, rates, events} = current;
    return {
      text: JSON.stringify({generated: new Date().toISOString(), year, report, accounts, rates, decisions: workspace.reviews,
        history: workspace.history, files, events: events.filter(event => Number(event.date.slice(0, 4)) <= year)}, null, 2),
      name: 'tax-evidence-' + year + '.json', type: 'application/json'
    };
  }
  throw Error('Unknown export.');
}
