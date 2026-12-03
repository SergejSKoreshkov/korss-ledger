import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyWorkspace} from '../src/lib/vault-workspace';
import {runTool,listTools} from '../src/lib/mcp-tools';
import {channelKey,encryptMessage,decryptMessage} from '../src/lib/mcp-channel.mjs';

test('MCP checks current grants for discovery and every operation',()=>{
 const w=emptyWorkspace();
 assert.deepEqual(listTools(w),[]);
 w.mcpPermissions=['review_summary'];
 assert.deepEqual(listTools(w).map(t=>t.name),['review_summary']);
 assert.deepEqual(runTool(w,'review_summary',{year:2026},()=>false),[]);
 assert.throws(()=>runTool(w,'review_summary',{year:2026,includeVault:true},()=>false));
 assert.throws(()=>runTool(w,'portfolio_summary',{},()=>true));
 w.mcpPermissions=['add_merchant_rule'];
 const args={merchant:'synthetic merchant',category:'Other'};
 assert.throws(()=>runTool(w,'add_merchant_rule',args,()=>false),/declined/);
 assert.equal(w.rules.length,0);
 runTool(w,'add_merchant_rule',args,()=>true);
 assert.equal(w.rules.length,1);
 assert.throws(()=>runTool(w,'add_merchant_rule',args,()=>true));
 w.mcpPermissions=[];
 assert.throws(()=>runTool(w,'add_merchant_rule',args,()=>true),/denied/);
});
test('bridge binds messages to the pairing key, direction and challenge',async()=>{
 const key=await channelKey('ab'.repeat(32));
 const packet=await encryptMessage(key,'job:one',{value:5});
 assert.deepEqual(await decryptMessage(key,'job:one',packet),{value:5});
 await assert.rejects(decryptMessage(key,'result:one',packet));
 await assert.rejects(decryptMessage(key,'job:two',packet));
 await assert.rejects(decryptMessage(await channelKey('cd'.repeat(32)),'job:one',packet));
});
