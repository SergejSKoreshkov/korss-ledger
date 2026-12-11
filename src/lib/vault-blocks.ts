import {hash} from './parser';
import {openVault,sealVault,type VaultKey} from './vault-crypto';

type Ref={id:string;revision:number;digest:string};
type Manifest={version:3;fields:Record<string,unknown>;blocks:Record<string,Ref[]>};
type Packed={version:2}&Record<string,unknown>;

// Only ciphertext hashes leave the client. A revision-authenticated manifest binds
// each immutable block to its field and ordinal. Small mutable fields stay inline.
const blockChars=256*1024;
export async function packBlocks(payload:Packed,key:VaultKey,revision:number,known:Map<string,Ref>,
  put:(id:string,bytes:Uint8Array<ArrayBuffer>)=>Promise<void>){
 const manifest:Manifest={version:3,fields:{},blocks:{}};
 const refs=new Map<string,Ref>();
 for(const [field,value] of Object.entries(payload)){
  if(value===undefined)continue;
  const serialized=JSON.stringify(value);
  if(serialized.length<16384){manifest.fields[field]=value;continue;}
  const parts:Ref[]=[];
  for(let offset=0;offset<serialized.length;offset+=blockChars){
   const part=serialized.slice(offset,offset+blockChars);
   const digest=hash(JSON.stringify(part));
   let ref=refs.get(digest)??known.get(digest);
   if(!ref){
    const ciphertext=await sealVault(key,revision,part);
    ref={id:hash(ciphertext),revision,digest};
    await put(ref.id,ciphertext);
   }
   refs.set(digest,ref);
   parts.push(ref);
  }
  manifest.blocks[field]=parts;
 }
 return {manifest,refs};
}

export async function unpackBlocks(value:unknown,key:VaultKey,get:(id:string)=>Promise<ArrayBuffer>){
 const refs=new Map<string,Ref>();
 if(!value||typeof value!=='object'||!('version' in value)||value.version!==3)return {payload:value,refs};
 const manifest=value as Manifest;
 const payload={...manifest.fields};
 for(const [field,parts] of Object.entries(manifest.blocks)){
  const pieces:string[]=[];
  for(const ref of parts){
   const bytes=await get(ref.id);
   if(hash(new Uint8Array(bytes))!==ref.id)throw Error('Incorrect encrypted workspace block.');
   const part=await openVault(key,ref.revision,bytes);
   if(typeof part!=='string'||hash(JSON.stringify(part))!==ref.digest)throw Error('Invalid workspace block.');
   pieces.push(part);
   refs.set(ref.digest,ref);
  }
  payload[field]=JSON.parse(pieces.join(''));
 }
 return {payload,refs};
}
