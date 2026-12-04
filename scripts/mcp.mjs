// Local stdio MCP server. Only an unlocked, paired browser can execute a tool.
import http from 'node:http';
import readline from 'node:readline';
import {channelKey, decryptMessage, encryptMessage} from '../src/lib/mcp-channel.mjs';

const key = await channelKey(process.env.KORSS_MCP_KEY || '');
const origin = process.env.KORSS_ORIGIN || 'https://korss-ledger.vercel.app';
const pending = new Map();
const queue = [];
function browser(method, params) {
  if (pending.size >= 12) throw Error('Bridge busy');
  const id = crypto.randomUUID();
  return new Promise((resolve,reject)=>{
    const timer = setTimeout(()=>{
      pending.delete(id);
      const index = queue.indexOf(id);
      if (index >= 0) queue.splice(index,1);
      reject(Error('Open Settings and connect the unlocked vault. Request timed out.'));
    },45000);
    pending.set(id,{method,params,expires:Date.now()+45000,finish(value){clearTimeout(timer);pending.delete(id);resolve(value);}});
    queue.push(id);
  });
}
const server = http.createServer(async (req,res)=>{
  if(req.headers.host !== '127.0.0.1:43871' || req.headers.origin !== origin) {res.writeHead(403).end();return;}
  res.setHeader('Access-Control-Allow-Origin',origin);
  res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers','Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network','true');
  res.setHeader('Cache-Control','no-store');
  if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
  if(req.method!=='POST' || req.headers['content-type']!=='application/json'){res.writeHead(400).end();return;}
  try {
    let body='';
    for await(const chunk of req){body+=chunk;if(body.length>131072)throw Error();}
    const msg=JSON.parse(body);
    if(req.url==='/poll' && typeof msg.nonce==='string' && /^[\da-f-]{36}$/.test(msg.nonce)){
      const proof=await decryptMessage(key,'poll:'+msg.nonce,msg.proof);
      if(proof!==msg.nonce)throw Error();
      const id=queue.shift(), job=pending.get(id);
      res.end(JSON.stringify(await encryptMessage(key,'job:'+msg.nonce,job?{id,method:job.method,params:job.params,expires:job.expires}:null)));
    }else if(req.url==='/result' && pending.has(msg.id)){
      const value=await decryptMessage(key,'result:'+msg.id,msg.result);
      pending.get(msg.id)?.finish(value);
      res.end('{}');
    }else throw Error();
  }catch{res.writeHead(400).end();}
});
server.listen(43871,'127.0.0.1');
const send = value=>process.stdout.write(JSON.stringify(value)+'\n');
let initialized=false;
async function handle(line){
  let m;
  try{m=JSON.parse(line);}catch{send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});return;}
  if(!m || m.jsonrpc!=='2.0' || typeof m.method!=='string'){send({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}});return;}
  if(m.id===undefined)return;
  const reply=(body)=>send({jsonrpc:'2.0',id:m.id,...body});
  try{
    if(m.method==='initialize'){
      initialized=true;
      reply({result:{protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'korss-ledger',version:'1.0.0'}}});
    }else if(m.method==='ping')reply({result:{}});
    else if(!initialized)reply({error:{code:-32002,message:'Initialize first'}});
    else if(['tools/list','tools/call'].includes(m.method)){
      const answer=await browser(m.method,m.params??{});
      reply(answer);
    }else reply({error:{code:-32601,message:'Method not found'}});
  }catch(e){reply({error:{code:-32000,message:e.message}});}
}
const input=readline.createInterface({input:process.stdin});
input.on('line',line=>void handle(line));
input.on('close',()=>process.exit(0));
