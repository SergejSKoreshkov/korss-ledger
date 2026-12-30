import {createHash,randomBytes} from 'node:crypto';
import {NextRequest} from 'next/server';
import {z} from 'zod';
import {db} from './db';
import {accountFor} from './auth';
import {definitions,listTools,writesTool} from './mcp-tools';
import {emptyWorkspace} from './vault-workspace';
import {channelKey,encryptMessage,decryptMessage} from './mcp-channel.mjs';

const origin=process.env.MCP_PUBLIC_ORIGIN || 'https://korss-ledger.vercel.app';
const resource=origin+'/mcp';
const client='https://chatgpt.com/oauth/client.json';
const redirect='https://chatgpt.com/connector_platform_oauth_redirect';
const names=definitions.map(x=>x.name);
const hash=(s:string)=>createHash('sha256').update(s).digest('base64url');
const secret=()=>randomBytes(32).toString('base64url');
const after=(ms:number)=>new Date(Date.now()+ms);
const json=(v:unknown,status=200,headers:Record<string,string>={})=>Response.json(v,{status,headers:{'Cache-Control':'no-store',...headers}});
const forbidden=()=>json({error:'access_denied'},403);
const invalid=()=>json({error:'invalid_request'},400);
const active=(link:{expires:Date;heartbeat:Date})=>link.expires>new Date()&&link.heartbeat>after(-20000);

async function body(req:Request,limit=32768){
 const reader=req.body?.getReader();if(!reader)throw Error();
 const parts:Uint8Array[]=[];let size=0;
 while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>limit){await reader.cancel();throw Error();}parts.push(value);}
 return Buffer.concat(parts).toString();
}

function parameters(p:URLSearchParams){
 const scopes=[...new Set((p.get('scope')||names.join(' ')).split(' '))];
 if(p.get('client_id')!==client || p.get('redirect_uri')!==redirect || p.get('response_type')!=='code' || p.get('code_challenge_method')!=='S256' || p.get('resource')!==resource || !/^[\w-]{43}$/.test(p.get('code_challenge')||'') || scopes.some(s=>!names.includes(s)))throw Error();
 return scopes;
}
function consentPage(title:string, content:string, status=200){
 return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><title>'+title+'</title><main><h1>'+title+'</h1>'+content+'</main></html>',{status,headers:{
   'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'same-origin',
   'Content-Security-Policy':"default-src 'none'; form-action 'self' https://chatgpt.com; frame-ancestors 'none'"
 }});
}
async function consent(req:NextRequest){
 const p=req.nextUrl.searchParams;
 const requested=parameters(p);
 if(req.method!=='GET'&&(req.method!=='POST'||req.headers.get('origin')!==origin))return forbidden();
 const owner=await accountFor(req);
 const link=owner?await db.mcpLink.findUnique({where:{owner}}):null;
 if(!link||!active(link)){
   return consentPage('Continue connecting ChatGPT',
     '<p>If Korss Ledger is already unlocked with ChatGPT enabled, select Continue to load your session.</p>'+
     '<p>Otherwise, <a href="/" target="_blank" rel="noopener">open Korss Ledger</a> in this browser, unlock it, enable the ChatGPT connection in Settings, and keep Settings open. Then return here and select Continue.</p>'+
     '<p><a href="?'+p.toString().replaceAll('&','&amp;')+'">Continue</a></p>',req.method==='POST'?403:200);
 }
 const scopes=requested.filter(s=>link.scopes.includes(s));
 if(!scopes.length)return consentPage('No requested tools are enabled','<p>Enable at least one of the requested tools in Ledger Settings, then reload this page.</p>',403);
 if(req.method==='GET'){
   return consentPage('Connect ChatGPT to Korss Ledger?',
     '<p>Allow this ChatGPT connection to use the following tools for this session:</p><ul>'+
     scopes.map(s=>'<li>'+definitions.find(d=>d.name===s)!.description+'</li>').join('')+
     '</ul><p>Tool results will be shared with ChatGPT. You can disconnect in Ledger Settings.</p><form method="post"><button>Authorize ChatGPT</button></form>');
 }
 const code=secret();
 await db.mcpGrant.create({data:{id:hash(code),linkId:link.id,challenge:p.get('code_challenge')!,scopes,expires:after(90000)}});
 const url=new URL(redirect);url.searchParams.set('code',code);url.searchParams.set('iss',origin);if(p.has('state'))url.searchParams.set('state',p.get('state')!);
 return new Response(null,{status:303,headers:{Location:url.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
}
async function token(req:NextRequest){
 const p=new URLSearchParams(await body(req));
 if(p.get('grant_type')!=='authorization_code'||p.get('client_id')!==client||p.get('redirect_uri')!==redirect||p.get('resource')!==resource)return invalid();
 const verifier=p.get('code_verifier')||'';
 if(!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))return invalid();
 const bearer=secret(), id=hash(p.get('code')||'');
 const grant=await db.mcpGrant.findUnique({where:{id},include:{link:true}});
 if(!grant||!active(grant.link))return json({error:'invalid_grant'},400);
 const saved=await db.mcpGrant.updateMany({where:{id,challenge:hash(verifier),tokenHash:null,expires:{gt:new Date()}},data:{tokenHash:hash(bearer),expires:grant.link.expires}});
 return saved.count?json({access_token:bearer,token_type:'Bearer',scope:grant.scopes.join(' '),expires_in:Math.floor((+grant.link.expires-Date.now())/1000)}):json({error:'invalid_grant'},400);
}
async function bridge(req:NextRequest){
 if(req.headers.get('origin')!==origin)return forbidden();
 const owner=await accountFor(req);if(!owner||req.headers.get('X-Ledger-Account')!==owner)return forbidden();
 const p=JSON.parse(await body(req,131072));
 if(p.action==='start'){
   const data=z.object({key:z.string().max(600),scopes:z.array(z.enum(names as [string,...string[]])).max(names.length).min(1)}).parse(p);
   const pub=await crypto.subtle.importKey('spki',Buffer.from(data.key,'base64'),{name:'RSA-OAEP',hash:'SHA-256'},true,['encrypt']);
   if((pub.algorithm as RsaKeyAlgorithm).modulusLength!==2048)return invalid();
   const link=await db.$transaction(async tx=>{
     await tx.mcpLink.deleteMany({where:{OR:[{owner},{expires:{lt:new Date()}}]}});
     return tx.mcpLink.create({data:{id:crypto.randomUUID(),owner,encryptionKey:data.key,scopes:data.scopes,heartbeat:new Date(),expires:after(3600000)}});
   });
   return json({id:link.id});
 }
 const id=z.uuid().parse(p.id);
 if(p.action==='stop'){await db.mcpLink.deleteMany({where:{id,owner}});return json({});}
 const alive=await db.mcpLink.updateMany({where:{owner,id,expires:{gt:new Date()}},data:{heartbeat:new Date()}});
 if(!alive.count)return forbidden();
 if(p.action==='heartbeat')return json({});
 if(p.action==='result'){
   const result=z.string().max(120000).parse(p.result);
   await db.mcpJob.updateMany({where:{id:z.uuid().parse(p.job),linkId:id,claimed:true,result:null,expires:{gt:new Date()}},data:{result}});
   return json({});
 }
 if(p.action!=='poll')return invalid();
 const job=await db.mcpJob.findFirst({where:{linkId:id,claimed:false,expires:{gt:new Date()}},orderBy:{expires:'asc'}});
 const grants=await db.mcpGrant.findMany({where:{linkId:id,tokenHash:{not:null},expires:{gt:new Date()}},select:{scopes:true}});
 const authorized=grants.length>0;
 const authorizedCount=new Set(grants.flatMap(g=>g.scopes)).size;
 if(!job)return json({authorized,authorizedCount,job:null});
 const claimed=await db.mcpJob.updateMany({where:{id:job.id,claimed:false},data:{claimed:true}});
 return json({authorized,authorizedCount,job:claimed.count?{id:job.id,envelope:JSON.parse(job.envelope)}:null});
}
export async function remote(req:NextRequest,op:string){
 try{
 if(op==='resource'&&req.method==='GET')return json({resource,authorization_servers:[origin],scopes_supported:names,bearer_methods_supported:['header']});
 if(op==='metadata'&&req.method==='GET')return json({issuer:origin,authorization_endpoint:resource+'/authorize',token_endpoint:resource+'/token',client_id_metadata_document_supported:true,authorization_response_iss_parameter_supported:true,response_types_supported:['code'],grant_types_supported:['authorization_code'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none'],scopes_supported:names});
 if(op==='authorize')return consent(req).catch(invalid);
 if(op==='token'&&req.method==='POST')return await token(req);
 if(op==='bridge'&&req.method==='POST')return await bridge(req);
 if(op!=='rpc')return json({},404);
 if(req.method!=='POST')return new Response(null,{status:405,headers:{Allow:'POST'}});
 const incoming=req.headers.get('origin');if(incoming&&incoming!==origin&&incoming!=='https://chatgpt.com')return forbidden();
 const m=JSON.parse(await body(req));
 if(m?.jsonrpc!=='2.0'||typeof m.method!=='string')return invalid();
 const reply=(result:unknown)=>json({jsonrpc:'2.0',id:m.id,result});
 if(m.method==='initialize')return reply({protocolVersion:['2025-03-26','2025-06-18','2025-11-25'].includes(m.params?.protocolVersion)?m.params.protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'korss-ledger',version:'1.0.0'}});
 if(m.id===undefined)return new Response(null,{status:202});
 if(m.method==='ping')return reply({});
 // The catalog contains schemas only. A connection used for discovery may hold
 // an older grant, so filter execution by scope independently of discovery.
 if(m.method==='tools/list')return reply({tools:listTools({...emptyWorkspace(),mcpPermissions:names}).map(t=>({...t,
   securitySchemes:[{type:'oauth2',scopes:[t.name]}],_meta:{securitySchemes:[{type:'oauth2',scopes:[t.name]}]}
 }))});
 if(m.method!=='tools/call')return json({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Unknown method'}});
 const bearer=req.headers.get('authorization')?.match(/^Bearer ([\w-]{43})$/i)?.[1];
 const grant=bearer?await db.mcpGrant.findUnique({where:{tokenHash:hash(bearer)},include:{link:true}}):null;
 const permitted=grant&&grant.expires>new Date()?grant.scopes.filter(s=>grant.link.scopes.includes(s)):undefined;
 if(!grant||!permitted)return json({error:'invalid_token'},401,{'WWW-Authenticate':'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp"'});
 const name=m.params?.name;
 if(!permitted.includes(name))return json({error:'insufficient_scope'},403,{'WWW-Authenticate':'Bearer error="insufficient_scope", resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp"'+(names.includes(name)?', scope="'+name+'"':'')});
 const tool=definitions.find(d=>d.name===name)!;
 const fail=(text:string)=>reply({isError:true,content:[{type:'text',text}]});
 const parsed=tool.schema.safeParse(m.params?.arguments??{});
 if(!parsed.success)return fail('Invalid tool arguments. Check the current input schema.');
 const args=parsed.data;
 if(!active(grant.link))return fail('Open Ledger Settings and reconnect ChatGPT.');
 const id=crypto.randomUUID(),raw=randomBytes(32),key=await channelKey(raw.toString('hex'));
 const pub=await crypto.subtle.importKey('spki',Buffer.from(grant.link.encryptionKey,'base64'),{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
 const wrapped=Buffer.from(await crypto.subtle.encrypt('RSA-OAEP',pub,raw)).toString('base64');
 const expires=after(writesTool(name)?50000:24000);
 const packet=await encryptMessage(key,'job:'+id,{name,args,expires:+expires});
 const queued=await db.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM "McpLink" WHERE id = ${grant.linkId} FOR UPDATE`;
   await tx.mcpJob.deleteMany({where:{linkId:grant.linkId,expires:{lt:new Date()}}});
   if(await tx.mcpJob.count({where:{linkId:grant.linkId}})>=4)return false;
   await tx.mcpJob.create({data:{id,linkId:grant.linkId,envelope:JSON.stringify({wrapped,packet}),expires}});
   return true;
 });
 if(!queued)return fail('Ledger is processing other requests. Retry shortly.');
 try{
 while(Date.now()<+expires){
   await new Promise(resolve=>setTimeout(resolve,650));
   const job=await db.mcpJob.findUnique({where:{id},select:{result:true}});
   if(!job)break;
   if(job.result)return reply(await decryptMessage(key,'result:'+id,JSON.parse(job.result)));
 }
 return fail('No response from the unlocked Ledger tab. Check Ledger before retrying a change.');
 }finally{await db.mcpJob.deleteMany({where:{id}});}
 }catch{return invalid();}
}
