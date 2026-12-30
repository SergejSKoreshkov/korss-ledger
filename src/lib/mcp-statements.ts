import {z} from 'zod';
import {safeStatementColumns} from './statement-profile-ai';
import {decodeKey} from './vault-crypto';
import {baseProfile,fieldsFor,matchingProfiles,profileSchema,readStatementTable} from './statement-profiles';
import {prepareStatementProfile,previewImport,type VaultWorkspace} from './vault-workspace';
import {check,digest,read,signature,write} from './mcp-action';

export const statementFile=z.strictObject({
 filename:z.string().regex(/^[^/\\\u0000-\u001f]{1,120}\.(csv|xml|json|xls|xlsx)$/i),
 contents:z.string().min(1).max(16000).describe('UTF-8 text, or base64 for XLS and XLSX. Use the app for larger files.'),
 scope:z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).default('main')
});
export function statementBytes(v:z.output<typeof statementFile>){
 const bytes=/\.xlsx?$/i.test(v.filename)?decodeKey(v.contents):new TextEncoder().encode(v.contents);
 check(bytes.length>0&&bytes.length<=16000,'Use the app for files over 16 KB.');
 return bytes;
}
const layout=profileSchema.pick({delimiter:true,headerRow:true,sheet:true,recordPath:true}).partial();
const model=statementFile.extend({...layout.shape,...profileSchema.pick({name:true,target:true,mapping:true}).shape,
 filenamePrefix:profileSchema.shape.filenamePrefix.default('')});

function draft(w:VaultWorkspace,v:z.output<typeof model>){
 const {filename,contents:_contents,scope,...fields}=v;
 const bytes=statementBytes(v);
 const config={...baseProfile,...fields};
 const profile=prepareStatementProfile(w,filename,bytes,config);
 check(!matchingProfiles(w.statementProfiles??[],filename,bytes).length,'A saved profile matches this file already.');
 check(!w.statementProfiles?.some(p=>p.name.toLowerCase()===profile.name.toLowerCase()),'Choose a distinct profile name.');
 // Parse with the same declarative mapper as the browser. The example is never committed by saving a profile.
 const copy=structuredClone(w);
 const staged=previewImport(copy,filename,bytes,scope,[],profile);
 check(!staged.duplicate,'Use a new statement or an unimported sample for this profile.');
 const account=copy.imports.find(i=>i.id===staged.id)!.scope;
 const token=signature(v,account,staged.preview.added,staged.preview.duplicates,w.statementProfiles,w.imports.map(i=>i.id).sort());
 return {profile,token,scope:account,added:staged.preview.added,duplicates:staged.preview.duplicates};
}

export const statementTools=[
 read('inspect_statement_columns','Inspect column headers and valid target fields for a small CSV, JSON, XLS or XLSX example. No data is saved.',
  statementFile.extend({...layout.shape,target:profileSchema.shape.target.default('bank-csv')}),(_w,v)=>{
   const t=readStatementTable(v.filename,statementBytes(v),{...baseProfile,...v});
   return {headers:t.headers,columnTypes:safeStatementColumns(t.headers,t.rows).map(c=>c.type),input:t.input,headerRow:t.headerRow,sheet:t.sheet,recordPath:t.recordPath,delimiter:t.delimiter,rows:t.rows.length,fields:fieldsFor(v.target)};
  }),
 read('preview_statement_profile','Validate a reusable column mapping against a small sample. Returns a token for save_statement_profile.',
  model,(w,v)=>{
   const {profile,...summary}=draft(w,v);
   return {...summary,name:profile.name,target:profile.target,headers:profile.headers};
  }),
 write('save_statement_profile','Save the exact previewed mapping for future imports. Importing the example needs a separate statement approval.',
  model.extend({token:digest}),async(w,{token,...v})=>{
   const proposal=draft(w,v);
   check(proposal.token===token,'The profile preview changed. Preview the mapping again.');
   const {profile}=proposal;
   (w.statementProfiles??=[]).push(profile);
   const lines=profile.mapping.fields.map(f=>f.column+' → '+f.field);
   const {fields:_fields,...options}=profile.mapping;
   return {message:'Save “'+profile.name+'” for matching '+profile.input+' files'+(profile.filenamePrefix?' starting with “'+profile.filenamePrefix+'”':'')+
    ' as '+profile.target+'? No rows will be imported.\n'+lines.join('\n')+'\n'+JSON.stringify(options),result:{id:profile.id,version:profile.version}};
  })
];
