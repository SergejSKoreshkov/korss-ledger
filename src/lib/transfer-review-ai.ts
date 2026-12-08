import {z} from 'zod';
import {requestStructuredOpenAi} from './category-ai';

const evidence=z.enum(['matching_entries','savings_label','top_up_label']);
const ordinal=z.number().int().min(0).max(15);
export const transferAiInput=z.strictObject({entries:z.array(z.strictObject({id:ordinal,evidence,
 count:z.number().int().positive()})).min(1).max(16)});
export const transferAiOutput=z.array(z.strictObject({id:ordinal,suggest:z.boolean()})).max(16);
const schema={
 type:'object',additionalProperties:false,required:['matches'],properties:{matches:{type:'array',items:{
  type:'object',additionalProperties:false,required:['id','suggest'],properties:{id:{type:'integer'},suggest:{type:'boolean'}}
 }}}
};
export async function suggestTransferGroups(input:z.infer<typeof transferAiInput>,key:string,model:string){
 const output=await requestStructuredOpenAi(input,key,model,'transfer_review',schema,
  'Review tentative account-transfer matches based on structured local evidence. matching_entries means the same-day entries balance and point to one account. '+
  'savings_label and top_up_label mean a statement label and one distinct tracked account agree. Consider suggesting these for the user to confirm. '+
  'Never invent an account or treat a suggestion as an approved transfer. Abstain by returning false if unsure.');
 const ids=new Set(input.entries.map(entry=>entry.id));
 return transferAiOutput.parse((output as {matches:unknown}).matches).filter(item=>ids.delete(item.id));
}
