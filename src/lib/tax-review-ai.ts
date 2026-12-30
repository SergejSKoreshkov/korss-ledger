import {z} from 'zod';
import {requestStructuredOpenAi} from './category-ai';
import {hash} from './parser';
import {D} from './money';
import {isExplicitCardCashback,type reviewGroups} from './review-groups';
import type {Event} from './types';

type Group=ReturnType<typeof reviewGroups>[number];
const treatment=z.enum(['income','rebate']);
export type TaxAiTreatment=z.infer<typeof treatment>;
const treatmentEvidence={
 promotion_reward:{decision:'income',label:'Provider identifies these records as promotional or referral rewards.'},
 staking_reward:{decision:'income',label:'Provider identifies these records as staking rewards.'},
 purchase_rebate:{decision:'rebate',label:'Provider identifies these records as card cashback. Confirm they came from qualifying purchases before approving the purchase rebate.'}
} as const;
export const taxReviewSteps={
 purchase_link:'Find a purchase reference or reward-program statement that identifies what triggered the credit.',
 reward_terms:'Check the reward-program terms or provider confirmation to establish what the credit represents.',
 exemption_evidence:'Verify the issuer and obtain evidence supporting the dividend exemption before choosing a treatment.',
 dividend_statement:'Check the dividend statement for gross amounts, withholding, and the issuer.',
 collectible_link:'Match the purchase and buyback using the card, order, or receipt identifier.',
 collectible_receipt:'Find the original purchase or buyback receipt with the card identifier and amount.',
 settlement_record:'Find the brokerage cash or settlement record that shows when proceeds became available.',
 acquisition_record:'Find the originating wallet or broker record that establishes the original acquisition date and cost.',
 source_document:'Open the original statement records and verify the evidence requested by this warning.'
} as const;
const focus=z.enum(Object.keys(taxReviewSteps) as [keyof typeof taxReviewSteps,...(keyof typeof taxReviewSteps)[]]);
export type TaxAiFocus=z.infer<typeof focus>;
export type TaxAiSuggestion=TaxAiTreatment|{focus:TaxAiFocus}|null;

const reviewEvidence={
 ambiguous_cashback:['purchase_link','reward_terms'],
 dividend_withholding_reported:['exemption_evidence','dividend_statement'],
 dividend_missing_or_mixed:['dividend_statement','exemption_evidence'],
 collectible_nearby_records:['collectible_link','collectible_receipt'],
 collectible_missing_link:['collectible_receipt','collectible_link'],
 settlement_date:['settlement_record'],
 acquisition_cost:['acquisition_record'],
 other:['source_document']
} as const satisfies Record<string,readonly TaxAiFocus[]>;
type DirectEvidence=keyof typeof treatmentEvidence;
type ReviewEvidence=keyof typeof reviewEvidence;
type Evidence=DirectEvidence|ReviewEvidence;
const evidenceType=z.enum([...Object.keys(treatmentEvidence),...Object.keys(reviewEvidence)] as [Evidence,...Evidence[]]);
const isDirect=(evidence:Evidence):evidence is DirectEvidence=>Object.hasOwn(treatmentEvidence,evidence);

export const taxAiRequest=z.strictObject({
 entries:z.array(z.strictObject({id:z.number().int().min(0).max(15),evidence:evidenceType})).min(1).max(16)
});
export const taxAiResult=z.array(z.strictObject({id:z.number().int().min(0).max(15),
 treatment:treatment.nullable(),focus:focus.nullable().optional()})).max(16);

export function taxAiCase(group:Group,events:Event[],byId:Map<string,Event>):{
 id:string;evidence:Evidence;treatment:TaxAiTreatment|null;note:string;steps:readonly TaxAiFocus[];relatedIds?:string[];
}{
 const source=group.source.toLowerCase();
 let direct:DirectEvidence|undefined;
 if(group.bulk&&group.account.endsWith(':cdc')&&group.items.every(item=>
   D(byId.get(item.eventId)?.legs[0]?.quantity??0).gt(0))){
  if(group.kind==='REWARD'&&['campaign_reward','promotion_reward','referral_bonus'].includes(source))direct='promotion_reward';
  if(group.kind==='REWARD'&&source==='staking_reward')direct='staking_reward';
  if(group.kind==='CASHBACK'&&(source==='card_purchase_cashback'||
    source==='referral_card_cashback'&&group.items.every(item=>isExplicitCardCashback(item.description)&&
      D(byId.get(item.eventId)?.legs[0]?.quantity??0).gt(0))||
    source==='card_cashback'&&group.items.every(item=>/\bpurchase (?:cashback|rebate)\b/i.test(item.description)&&!/\breferral\b/i.test(item.description))))direct='purchase_rebate';
 }
 const ids=group.items.map(item=>item.eventId).sort();
 if(direct)return {id:hash(JSON.stringify([group.key,direct,ids])),evidence:direct,
  treatment:treatmentEvidence[direct].decision,note:treatmentEvidence[direct].label,steps:[]};

 let evidence:ReviewEvidence='other';
 let note=group.reason;
 let relatedIds:string[]|undefined;
 if(group.kind==='CASHBACK'){
  evidence='ambiguous_cashback';
  note='The provider labels these credits as cashback. The imported label alone does not establish whether they came from purchases or a reward program.';
 }else if(group.kind==='DIVIDEND'){
  const withTax=ids.filter(id=>D(byId.get(id)?.withholding??0).abs().gt(0)).length;
  const reported=ids.filter(id=>byId.get(id)?.withholding!==undefined).length;
  evidence=withTax===ids.length&&!group.items.some(item=>item.warnings.some(warning=>warning.startsWith('Withholding currency')))?
    'dividend_withholding_reported':'dividend_missing_or_mixed';
  note=`Imported withholding is reported on ${reported} of ${ids.length} records, including ${withTax} with a nonzero amount. Review the exemption evidence before assigning a treatment.`;
 }else if(group.reason.startsWith('Collectible-card sale')||group.reason.startsWith('Possible Rips purchase')){
  const sale=group.reason.startsWith('Collectible-card sale');
  const scope=group.account.slice(0,group.account.lastIndexOf(':'));
  const earliest=group.items.reduce((date,item)=>item.date<date?item.date:date,group.items[0].date);
  const latest=group.items.reduce((date,item)=>item.date>date?item.date:date,earliest);
  const candidates=events.filter(event=>sale?
    event.account===scope+':cdc-card'&&event.date<=latest&&event.warnings.some(warning=>warning.startsWith('Possible Rips purchase')):
    event.account===scope+':cdc'&&event.date>=earliest&&event.rawKind.includes('buyback')&&event.description==='Rips card buyback');
  evidence=candidates.length?'collectible_nearby_records':'collectible_missing_link';
  relatedIds=candidates.map(event=>event.id).slice(0,20);
  note=`${candidates.length} possible ${sale?'earlier card purchases':'later buybacks'} in this statement scope. These are candidates for checking against a receipt or order ID.`;
 }else if(group.items.some(item=>item.warnings.some(warning=>warning.startsWith('Verify the date sale proceeds')))){
  evidence='settlement_date';
  note='The imported trade date is available. The date the proceeds became available still needs evidence.';
 }else if(group.reason.startsWith('External crypto receipt')||group.reason.startsWith('Securities transfer')){
  evidence='acquisition_cost';
  note='The receiving statement records the movement. Check the original acquisition record before entering a cost basis.';
 }
 const steps=reviewEvidence[evidence];
 return {id:hash(JSON.stringify([group.key,evidence,ids,note])),evidence,treatment:null,note,steps,relatedIds};
}

export function sanitizeTaxAiResult(input:z.infer<typeof taxAiRequest>,result:unknown){
 const allowed=new Map(input.entries.map(entry=>[entry.id,entry.evidence]));
 return taxAiResult.parse(result).flatMap(item=>{
  const evidence=allowed.get(item.id);
  if(!evidence)return [];
  allowed.delete(item.id);
  if(isDirect(evidence))return [{id:item.id,treatment:item.treatment===treatmentEvidence[evidence].decision?item.treatment:null}];
  const steps:readonly TaxAiFocus[]=reviewEvidence[evidence];
  return [{id:item.id,treatment:null,focus:item.focus&&steps.includes(item.focus)?item.focus:null}];
 });
}

const schema={
 type:'object',additionalProperties:false,required:['reviews'],properties:{reviews:{type:'array',items:{
  type:'object',additionalProperties:false,required:['id','treatment','focus'],
  properties:{id:{type:'integer'},treatment:{type:['string','null'],enum:['income','rebate',null]},
    focus:{type:['string','null'],enum:[...Object.keys(taxReviewSteps),null]}}
 }}}
};

export async function suggestTaxReviews(input:z.infer<typeof taxAiRequest>,key:string,model:string){
 const result=await requestStructuredOpenAi({...input,reviewEvidence},key,model,'tax_review',schema,
  'Review standardized provider evidence for draft tax treatment in Korss Ledger. Return the supplied IDs. '+
  'Use income only for promotion_reward or staking_reward, and rebate only for purchase_rebate. Abstain with null if uncertain. '+
  'For other evidence, leave treatment null and select the most useful next evidence check from the provided list for that evidence. '+
  'The human approval is required. Do not infer exemptions or any missing facts.');
 return sanitizeTaxAiResult(input,(result as {reviews:unknown}).reviews);
}
