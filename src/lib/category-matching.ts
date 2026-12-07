export type CategoryDirection='spending'|'income';
export type CategorySuggestion={direction:CategoryDirection; merchant:string; category:string|null; confidence:'high'|'low'; alias:string|null};

export function categoryMatchText(value:string) {
 return value.normalize('NFKD').replace(/\p{M}+/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}

export function merchantIdentity(description:string) {
 const party=description.split(' · ',1)[0].split(/\s+\d{2,}[\s\d]*$/u,1)[0];
 return categoryMatchText(party).slice(0,100).trimEnd();
}
export function reusableMerchant(description:string) {
 const identity=merchantIdentity(description);
 return identity.length>=2&&!/^(?:bank entry|combined bank entry|transfer|payment|refund|deposit|withdrawal|card payment|pirkums|maksajums|alga|salary|income|other)$/u.test(identity)
  &&/\p{L}/u.test(identity)?identity:'';
}

export function safeMerchantHint(party:string|undefined) {
 if(!party||party.length>90||/\d|@|https?:|www\.|[<>]|\r|\n/i.test(party))return null;
 const hint=categoryMatchText(party);
 if(!merchantLabel.test(hint))return null;
 const tokens=hint.split(' ');
 return tokens.length<=7?hint:null;
}

export const merchantLabel=/^\p{L}[\p{L} ]{1,79}$/u;
export const aiCategoryLabel=/^[\p{L}][\p{L} &/'-]{0,59}$/u;

export function validLearnedAlias(merchant:string,alias:string|null) {
 if(!alias||!merchantLabel.test(alias))return false;
 return alias===merchant||alias.split(' ').length>=2&&(' '+merchant+' ').includes(' '+alias+' ');
}

export const categorySuggestionKey=(direction:CategoryDirection,merchant:string)=>direction+'|'+merchant;
