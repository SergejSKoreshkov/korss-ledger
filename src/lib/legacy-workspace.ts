import {Prisma} from '@prisma/client';
import {db} from './db';
import {identifyRows} from './duplicates';
import type {Event, Format, SourceRow} from './types';
import {emptyWorkspace, encodeStatement, type VaultWorkspace} from './vault-workspace';

// This reader is invoked only by the offline migration command.
export async function readLegacyWorkspace(): Promise<VaultWorkspace> {
  return db.$transaction(async tx => {
    const [imports, identities, rows, reviews, rates, accounts, categories, rules, assets, settings, manual, history, prices, quotes] = await Promise.all([
      tx.importBatch.findMany(), tx.rowIdentity.findMany(), tx.rawRow.findMany({orderBy: {line: 'asc'}}),
      tx.review.findMany(), tx.fxRate.findMany(), tx.accountSetting.findMany(), tx.expenseCategory.findMany(),
      tx.categoryRule.findMany(), tx.assetSetting.findMany(), tx.appSetting.findUnique({where: {id: 'main'}}),
      tx.manualEntry.findMany(), tx.auditLog.findMany({orderBy: {createdAt: 'asc'}}), tx.priceObservation.findMany(), tx.quote.findMany()
    ]);
    const result = emptyWorkspace();
    result.imports = imports.map(item => ({
      id: item.id, filename: item.filename, sha256: item.sha256, scope: item.scope,
      format: item.format as Format, status: item.status === 'committed' ? 'committed' : 'preview',
      rowCount: item.rowCount, raw: encodeStatement(item.raw),
      preview: item.preview as Record<string, unknown>, createdAt: item.createdAt.toISOString()
    }));
    result.rows = rows.map(item => ({
      fingerprint: item.fingerprint, batchId: item.batchId, scope: item.scope,
      format: item.format as Format, line: item.line, data: item.data as SourceRow['data']
    }));
    const keys = new Map(identities.map(({key, fingerprint}) => [key, fingerprint]));
    const fingerprints = new Set(identities.map(item => item.fingerprint));
    // Preserve review references when migrating a database created before overlap keys existed.
    const unmapped = Map.groupBy(result.rows.filter(row => !fingerprints.has(row.fingerprint)), row => row.batchId);
    for (const batch of unmapped.values()) {
      for (const {key, row} of identifyRows(batch)) {
        if (!keys.has(key)) keys.set(key, row.fingerprint);
      }
    }
    result.identities = [...keys].map(([key, fingerprint]) => ({key, fingerprint}));
    result.reviews = reviews.map(item => ({...item, updatedAt: item.updatedAt.toISOString(), basisEur: item.basisEur?.toString() ?? null}));
    result.rates = rates.map(item => ({...item, unitsPerEur: item.unitsPerEur.toString()}));
    result.accounts = accounts.map(item => ({...item, openingContributionEur: item.openingContributionEur?.toString() ?? null}));
    result.categories = categories;
    result.rules = rules;
    result.assets = assets.map(item => ({...item, manualPrice: item.manualPrice?.toString() ?? null}));
    if (settings) result.settings = settings;
    result.manual = manual.map(item => ({...(item.event as Omit<Event, 'id'> & {group?: string}), id: item.id}));
    result.history = history.map(({action, detail, createdAt}) => ({action, detail, createdAt: createdAt.toISOString()}));
    result.prices = prices.map(item => ({...item, price: item.priceEur.toString()}));
    result.quotes = quotes.map(item => ({...item, priceEur: item.priceEur.toString(), asOf: item.asOf.toISOString(), fetchedAt: item.fetchedAt.toISOString()}));
    return result;
  }, {isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 120_000});
}
