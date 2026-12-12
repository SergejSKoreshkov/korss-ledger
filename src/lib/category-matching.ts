export type CategoryDirection='spending'|'income';
export type CategorySuggestion={direction:CategoryDirection; merchant:string; category:string|null; confidence:'high'|'low'; alias:string|null;
 /** The AI proposed a category that does not exist yet. */ proposed?:boolean;
 /** The user rejected this suggestion, so it is never asked again automatically. */ rejected?:boolean;
 /** Fingerprint of the category list the AI chose from; an unmatched merchant is asked again when it changes. */ basis?:string};

/** Case- and plural-insensitive key used to merge near-duplicate category names. */
export function categoryNameKey(name:string){
 return categoryMatchText(name).replace(/(?:ies)\b/gu,'y').replace(/(?<=\p{L}{3})s\b/gu,'').replace(/\s+/gu,' ');
}

export function categoryMatchText(value:string) {
 return value.normalize('NFKD').replace(/\p{M}+/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}

export function bankStatementCategory(description:string) {
 const purpose=categoryMatchText(description.split(' · ').at(-1)??'');
 if(/^(?:pamata komplekta menesa maksa|kreditkartes ikmenesa maksa)\b/u.test(purpose))return 'Fees';
 if(/^uzkratie procenti \d/u.test(purpose))return 'Interest paid';
 if(/^aizdevuma pamatsumma \d/u.test(purpose))return 'Loan repayments';
 return null;
}

export function bankPersonalCategoryHint(description:string) {
 const parts=description.split(' · ');
 if(parts.length!==2)return null;
 const purpose=categoryMatchText(parts[1]);
 if(/^(?:sushi|susi|alus|par edienu|par pusdienam)$/u.test(purpose))return {merchant:'shared meal payment',category:'Reimbursements'};
 if(/^(?:parads|parada atmaksa|aizdevuma atmaksa)$/u.test(purpose))return {merchant:'personal debt repayment',category:'Debt repayments'};
 return null;
}
export const maskedRevolutTopUp=/^revolut\*+(\d{4})\*/iu;

export function merchantIdentity(description:string) {
 const party=description.split(' · ',1)[0].split(/\s+\d{2,}[\s\d]*$/u,1)[0];
 return categoryMatchText(party).slice(0,100).trimEnd();
}
export function reusableMerchant(description:string) {
 const identity=swedbankCardMerchantHint(description.split(' · ',1)[0],description)??merchantIdentity(description);
 return identity.length>=2&&!/^(?:bank entry|combined bank entry|transfer|payment|refund|deposit|withdrawal|card payment|pirkums|maksajums|alga|salary|income|other)$/u.test(identity)
  &&/\p{L}/u.test(identity)?identity:'';
}

export function revolutMerchantHint(label:string){
 // Never send card numbers, payment references, full URLs or personal transfer memos.
 if(/@|https?:|www\.|[<>]|\d{5,}/iu.test(label))return null;
 const cleaned=label.replace(/(?:\s+|[#*])\d{1,4}\s*$/u,'').trim();
 return cleaned.length>=4?safeMerchantHint(cleaned):null;
}

export function safeMerchantHint(party:string|undefined) {
 if(!party||party.length>90||/\d|@|https?:|www\.|[<>]|\r|\n/i.test(party))return null;
 const hint=categoryMatchText(party);
 if(!merchantLabel.test(hint))return null;
 const tokens=hint.split(' ');
 return tokens.length<=7?hint:null;
}

export function swedbankCardMerchantHint(party:string|undefined,description:string|undefined) {
 const cardPayment=description?.match(/(?:^| · )PIRKUMS\s+\d{4,}\*+\d{2,}\s+[^\r\n]*/iu)?.[0];
 if(!cardPayment)return null;
 const label=(party||cardPayment.match(/\(\d{4,}\)\s+(.+)$/u)?.[1])?.trim();
 if(!label||/[<>@\r\n]/u.test(label))return null;
 // A masked Revolut destination is evidence for transfer review, not a merchant name.
 if(/^revolut\*+\d/iu.test(label))return null;
 const site=label.match(/^(?:https?:\/\/|www\.)(?:www\.)?([a-z][a-z-]+)\.[a-z]{2,}(?:\s+\p{L}+)?$/iu);
 if(site)return safeMerchantHint(site[1]);
 const cleaned=label
  .replace(/\s+O\*\d+(?:-\d+)+(?=\s|$)/iu,'')
  .replace(/\s+(?:[A-Z]{2}-)?\d{4,}\s+\p{L}+(?:\s+\p{L}+)*$/iu,'')
  .replace(/\s+\d{1,3}$/u,'');
 return safeMerchantHint(cleaned);
}

export const merchantLabel=/^\p{L}[\p{L} ]{1,79}$/u;
export const aiCategoryLabel=/^[\p{L}][\p{L} &/'-]{0,59}$/u;

export function validLearnedAlias(merchant:string,alias:string|null) {
 if(!alias||!merchantLabel.test(alias))return false;
 return alias===merchant||alias.split(' ').length>=2&&(' '+merchant+' ').includes(' '+alias+' ');
}

export const categorySuggestionKey=(direction:CategoryDirection,merchant:string)=>direction+'|'+merchant;

/** Short fingerprint of a category list, stored with AI answers so a changed list triggers a fresh look. */
export function categoryBasis(categories:string[]){
 let hash=2166136261;
 for(const char of [...categories].map(categoryNameKey).sort().join('|')){hash^=char.codePointAt(0)!;hash=Math.imul(hash,16777619)>>>0;}
 return hash.toString(36);
}
