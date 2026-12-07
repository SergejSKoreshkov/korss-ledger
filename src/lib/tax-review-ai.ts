import {z} from 'zod';
import {requestStructuredOpenAi} from './category-ai';
import {hash} from './parser';
import type {reviewGroups} from './review-groups';

type Group=ReturnType<typeof reviewGroups>[number];
const evidenceType=z.enum(['promotion_reward','staking_reward','purchase_rebate']);
const treatment=z.enum(['income','rebate']);
export type TaxAiTreatment=z.infer<typeof treatment>;
const evidenceDescriptions={
 promotion_reward:{decision:'income',label:'Provider identifies these records as promotional or referral rewards.'},
 staking_reward:{decision:'income',label:'Provider identifies these records as staking rewards.'},
 purchase_rebate:{decision:'rebate',label:'Provider identifies these records as card purchase rebates.'}
} as const;

export const taxAiRequest=z.strictObject({
 entries:z.array(z.strictObject({id:z.number().int().min(0).max(15),evidence:evidenceType})).min(1).max(16)
});
export const taxAiResult=z.array(z.strictObject({id:z.number().int().min(0).max(15),treatment:treatment.nullable()})).max(16);

export function taxAiCase(group:Group){
 if(!group.bulk||!group.account.endsWith(':cdc')&&!group.account.endsWith(':cdc-card'))return null;
 const source=group.source.toLowerCase();
 let evidence:z.infer<typeof evidenceType>|undefined;
 if(group.kind==='REWARD'&&['campaign_reward','promotion_reward','referral_bonus'].includes(source))evidence='promotion_reward';
 if(group.kind==='REWARD'&&source==='staking_reward')evidence='staking_reward';
 if(group.kind==='CASHBACK'&&(source==='card_purchase_cashback'||
    source==='card_cashback'&&group.items.every(item=>/\bpurchase (?:cashback|rebate)\b/i.test(item.description)&&!/\breferral\b/i.test(item.description)))){
  evidence='purchase_rebate';
 }
 if(!evidence)return null;
 return {id:hash(JSON.stringify([group.key,evidence,group.items.map(item=>item.eventId).sort()])),evidence,
  treatment:evidenceDescriptions[evidence].decision,note:evidenceDescriptions[evidence].label};
}

export function sanitizeTaxAiResult(input:z.infer<typeof taxAiRequest>,result:unknown){
 const allowed=new Map(input.entries.map(entry=>[entry.id,evidenceDescriptions[entry.evidence].decision]));
 return taxAiResult.parse(result).flatMap(item=>{
  const decision=allowed.get(item.id);
  if(!decision)return [];
  allowed.delete(item.id);
  return [{id:item.id,treatment:item.treatment===decision?item.treatment:null}];
 });
}

const schema={
 type:'object',additionalProperties:false,required:['reviews'],properties:{reviews:{type:'array',items:{
  type:'object',additionalProperties:false,required:['id','treatment'],
  properties:{id:{type:'integer'},treatment:{type:['string','null'],enum:['income','rebate',null]}}
 }}}
};

export async function suggestTaxReviews(input:z.infer<typeof taxAiRequest>,key:string,model:string){
 const result=await requestStructuredOpenAi(input,key,model,'tax_review',schema,
  'Review standardized provider evidence for draft tax treatment in Korss Ledger. Return the supplied IDs. '+
  'Use income only for promotion_reward or staking_reward, and rebate only for purchase_rebate. Abstain with null if uncertain. '+
  'The human approval is required. Do not infer exemptions or any missing facts.');
 return sanitizeTaxAiResult(input,(result as {reviews:unknown}).reviews);
}
