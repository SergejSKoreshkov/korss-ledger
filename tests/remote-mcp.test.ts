import test from 'node:test';
import assert from 'node:assert/strict';
import {NextRequest} from 'next/server';
import {remote} from '../src/lib/mcp-remote';

const endpoint='https://korss-ledger.vercel.app/mcp';
function rpc(method:string,params:unknown={},bearer?:string){
 return remote(new NextRequest(endpoint,{method:'POST',headers:bearer?{Authorization:'Bearer '+bearer}:{},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),'rpc');
}
test('public discovery and authenticated execution have distinct boundaries',async()=>{
 const metadata=await (await remote(new NextRequest(endpoint),'resource')).json();
 assert.equal(metadata.resource,endpoint);
 const list=await (await rpc('tools/list')).json();
 assert.ok(list.result.tools.length>4);
 const withBearer=await (await rpc('tools/list',{},'a'.repeat(43))).json();
 assert.deepEqual(withBearer.result.tools,list.result.tools);
 for(const tool of list.result.tools)assert.deepEqual(tool.securitySchemes,[{type:'oauth2',scopes:[tool.name]}]);
 const denied=await rpc('tools/call',{name:'portfolio_summary',arguments:{}});
 assert.equal(denied.status,401);
 assert.match(denied.headers.get('WWW-Authenticate')||'',/oauth-protected-resource\/mcp/);
});
test('OAuth rejects an unregistered redirect and the relay rejects a cross-origin browser',async()=>{
 const address=new URL(endpoint+'/authorize');
 address.search=new URLSearchParams({client_id:'https://chatgpt.com/oauth/client.json',redirect_uri:'https://example.org/callback',response_type:'code',code_challenge_method:'S256',code_challenge:'a'.repeat(43),resource:endpoint}).toString();
 assert.equal((await remote(new NextRequest(address),'authorize')).status,400);
 assert.equal((await remote(new NextRequest(endpoint+'/bridge',{method:'POST',headers:{Origin:'https://example.org'},body:'{}'}),'bridge')).status,403);
});

test('cross-site arrival provides a same-site continuation while cross-origin approval is denied',async()=>{
 const address=new URL(endpoint+'/authorize');
 address.search=new URLSearchParams({client_id:'https://chatgpt.com/oauth/client.json',redirect_uri:'https://chatgpt.com/connector_platform_oauth_redirect',response_type:'code',code_challenge_method:'S256',code_challenge:'a'.repeat(43),resource:endpoint,state:'test"><script>'}).toString();
 const get=await remote(new NextRequest(address),'authorize');
 assert.equal(get.status,200);
 assert.equal(get.headers.get('Referrer-Policy'),'same-origin');
 const html=await get.text();
 assert.match(html,/href="\?client_id=.*&amp;state=test%22%3E%3Cscript%3E">Continue/);
 assert.equal((await remote(new NextRequest(address,{method:'POST',headers:{Origin:'null'}}),'authorize')).status,403);
});
