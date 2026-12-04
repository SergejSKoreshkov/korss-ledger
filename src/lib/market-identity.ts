export type MarketIdentity={name:string;image?:string};
export type AssetLabel=MarketIdentity&{ticker:string};
export type AssetLookup=(key:string)=>AssetLabel;

const currencyNames=new Intl.DisplayNames('en',{type:'currency',fallback:'none'});

export function assetName(key:string,importedName?:string|null,identity?:MarketIdentity):AssetLabel {
  const ticker=(key.split(':')[1]||key).toUpperCase();
  const saved=importedName?.trim();
  return {ticker,name:saved&&saved.toUpperCase()!==ticker?saved:identity?.name||(key.startsWith('cash:')&&/^[A-Z]{3}$/.test(ticker)?currencyNames.of(ticker):undefined)||ticker,image:identity?.image};
}
