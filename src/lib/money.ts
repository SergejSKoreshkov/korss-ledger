import Decimal from 'decimal.js';
Decimal.set({ precision: 48, rounding: Decimal.ROUND_HALF_UP });
export const D = (value: Decimal.Value = 0) => new Decimal(value || 0);
export function numberText(value: string = ''): string {
 const clean = value.trim().replace(/[$€£\s]/g, '').replace(/^(USD|EUR|GBP)\s*/i, '').replace(/,/g, '');
 if (!clean) return '0';
 if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(clean)) throw new Error(`Invalid numeric amount: ${value.slice(0, 60)}`);
 return D(clean).toFixed();
}
export function dateText(value: string): string {
 const text = value.includes('T') ? value : value.includes(' ') ? value.replace(' ', 'T') + 'Z' : value + 'T12:00:00Z';
 const date = new Date(text);
 if (!Number.isFinite(date.getTime())) throw new Error(`Invalid date: ${value}`);
 return date.toISOString();
}
const rigaDate = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Riga'});
export function taxDate(date:string){ return rigaDate.format(new Date(date)); }
export const roundMoney = (value: Decimal.Value) => D(value).toFixed(2);
export const isFiat = (symbol: string) => ['EUR','USD','GBP','CHF','JPY','CAD','AUD','SEK','NOK','DKK','PLN'].includes(symbol);
export const assetKey = (type: string, symbol: string) => `${isFiat(symbol) ? 'cash' : type}:${symbol}`;
