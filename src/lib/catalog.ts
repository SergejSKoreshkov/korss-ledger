import type { Event } from './types';
import {assetKey} from './money';

const platforms: Record<string,string> = {
  revolut: 'Revolut brokerage', cdc: 'Crypto.com wallet', 'cdc-card': 'Crypto.com card', 'ledger-wallet': 'Ledger Wallet'
};
export function accountName(key:string) {
  const pos=key.lastIndexOf(':');
  if(pos<0)return key;
  const scope=key.slice(0,pos), platform=key.slice(pos+1);
 if (platform==='bank'||platform.startsWith('bank-')) return [scope==='main'?'':scope,platform==='bank'?'Bank account':'Bank account •••• '+platform.split('-')[1]].filter(Boolean).join(' · ');
  return [scope==='main'?'':scope,platforms[platform]||platform].filter(Boolean).join(' · ');
}
export function discover(events: Event[]) {
  const accounts=new Set<string>(), assets=new Set<string>();
  for(const event of events) {
    accounts.add(event.account);
    for(const leg of event.legs) if(leg.asset.split(':')[1]) assets.add(leg.asset);
    if(event.symbol && ['BUY','SELL','DIVIDEND','REWARD','CASHBACK'].includes(event.kind))assets.add(assetKey(event.assetClass,event.symbol));
  }
  return {accounts:[...accounts].sort(),assets:[...assets].sort()};
}
