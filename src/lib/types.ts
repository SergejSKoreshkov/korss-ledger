export type Format = 'revolut-account' | 'revolut-pnl' | 'cdc-crypto' | 'cdc-cash' | 'cdc-card' | 'ledger-wallet' | 'holdings-snapshot' | 'market-prices' | 'bank-swedbank' | 'bank-revolut' | 'bank-csv' | 'bank-camt' | 'eds-annual' | 'eds-accounts' | 'evidence-image';
export type Row = Record<string, string>;
export type SourceRow = { fingerprint: string; format: Format; scope: string; line: number; data: Row };
export type ParsedFile = { format: Format; rows: SourceRow[]; summary: Record<string, unknown>; warnings: string[]; profile?:import('./statement-profiles').StatementProfile };
export type Kind = 'INCOME'|'BUY'|'SELL'|'SWAP'|'REWARD'|'CASHBACK'|'DIVIDEND'|'FEE'|'DEPOSIT'|'WITHDRAWAL'|'TRANSFER_IN'|'TRANSFER_OUT'|'INTERNAL'|'EXPENSE'|'REFUND'|'CORPORATE'|'OTHER';
export type Leg = { asset: string; quantity: string };
export type AssetClass = 'stock'|'fund'|'bond'|'metal'|'crypto'|'cash';
export type BrokerLot = { acquired: string; quantity: string; cost: string; currency: string; country: string };
export type Event = {
 id: string; account: string; date: string; kind: Kind; sourceKind?: Kind; receiptDay?: string; snapshotQuantity?: string; description: string; symbol: string; assetClass: AssetClass;
 quantity: string; currency: string; gross: string; fee: string; valueEur: string | null; legs: Leg[];
 sourceIds: string[]; warnings: string[]; rawKind: string; execution?: {at:string; currency:string; price:string}; statementValuation?: {at:string; currency:string; price:string}; lots?: BrokerLot[]; country?: string; withholding?: string; basisEur?: string; treatment?: string;
 transfer?: {peerId:string; account:string; reason?:import("./transfer-evidence").MatchReason};
};
export type ReviewValue = { kind?: string|null; basisEur?: string|null; receivedAt?: string|null; treatment?: string|null; note: string };
export type FxValue = { date: string; currency: string; unitsPerEur: string; verified: boolean; source: string };
export type TaxLine = { eventId: string; date: string; symbol: string; type: 'stock'|'crypto'; proceeds: string|null; cost: string|null; gain: string|null; warnings: string[]; country: string };
export type AccountPolicy = { account: string; regime: string; effectiveOn: string|null; evidence: string|null; openingContributionEur: string|null };
