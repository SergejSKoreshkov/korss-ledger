import EmbeddedPostgres from 'embedded-postgres';
import {spawnSync} from 'node:child_process';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {NextRequest} from 'next/server';
import {generatePrivateKey, unlockKey, authPayload, encodeKey, sealVault, openVault} from '../src/lib/vault-crypto';
import {emptyWorkspace, previewImport, commitImport, deleteImport, state} from '../src/lib/vault-workspace';
import {hydrateWorkspace,persistWorkspace} from '../src/lib/vault-format';
import {workspaceActions} from '../src/lib/vault-operations';
import {packBlocks,unpackBlocks} from '../src/lib/vault-blocks';
import {vaultPartSize} from '../src/lib/vault-transfer';
import type {ClientVault} from '../src/lib/vault-client';

async function main() {
  const directory = '.integration-pg-' + Date.now();
  process.env.DATABASE_URL = 'postgresql://ledger:test-only@127.0.0.1:5434/ledger';
  const pg = new EmbeddedPostgres({databaseDir: directory, user: 'ledger', password: 'test-only', port: 5434,
    persistent: false, postgresFlags: ['-c', 'unix_socket_directories='], initdbFlags: ['--encoding=UTF8']});
  let started = false;
  try {
    await pg.initialise();
    await pg.start();
    started = true;
    const client = pg.getPgClient();
    await client.connect();
    await client.query('CREATE DATABASE ledger');
    await client.end();
    const migration = spawnSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {stdio: 'inherit', env: process.env});
    assert.equal(migration.status, 0);

    const {GET, POST, PUT} = await import('../src/app/api/[...path]/route');
    const {SESSION_COOKIE} = await import('../src/lib/auth');
    const {db} = await import('../src/lib/db');

    async function request(path: string, method: 'GET' | 'POST' | 'PUT', headers: Record<string, string> = {}, body?: BodyInit) {
      const req = new NextRequest('http://localhost/api/' + path, {method, headers: {host: 'localhost', origin: 'http://localhost', ...headers}, body});
      return {GET, POST, PUT}[method](req, {params: Promise.resolve({path: path.split('/')})});
    }
    const post = (path: string, body: unknown) => request(path, 'POST', {'Content-Type': 'application/json'}, JSON.stringify(body));
    async function proofFor(key: Awaited<ReturnType<typeof unlockKey>>, intent: 'register' | 'login') {
      const {publicKey, signingKey} = key;
      const response = await post('auth/challenge', {publicKey, intent});
      assert.equal(response.status, 200);
      const {nonce} = await response.json();
      const proof = await crypto.subtle.sign('Ed25519', signingKey, authPayload(intent, publicKey, nonce));
      return {publicKey, intent, nonce, proof: encodeKey(new Uint8Array(proof))};
    }
    function session(response: Awaited<ReturnType<typeof request>>, publicKey: string) {
      assert.equal(response.status, 200);
      const cookie = response.cookies.get(SESSION_COOKIE);
      assert.ok(cookie?.httpOnly);
      return {cookie: SESSION_COOKIE + '=' + cookie.value, 'X-Ledger-Account': publicKey};
    }
    const rawKey = await generatePrivateKey();
    const key = await unlockKey(rawKey);
    const other = await unlockKey(await generatePrivateKey());
    const registration = await proofFor(key, 'register');
    assert.equal((await post('auth/verify', {...registration, proof: 'A'.repeat(86)})).status, 401);
    const first = session(await post('auth/verify', registration), key.publicKey);
    assert.equal((await post('auth/verify', registration)).status, 401);
    assert.equal((await request('auth/challenge', 'POST', {origin: 'https://other.invalid'}, '{}')).status, 403);
    assert.equal((await request('vault', 'GET')).status, 401);
    assert.deepEqual(await (await request('vault', 'GET', first)).json(), {revision: 0, size: 0});
    assert.equal((await request('state', 'GET', first)).status, 404);
    const categoryInput=JSON.stringify({purpose:'classify',entries:[{merchant:'sample stationery',direction:'spending'}],
      categories:{spending:['Shopping'],income:[]}});
    const statementInput=JSON.stringify({preferred:'bank-csv',columns:[{id:0,label:'Booked',type:'date'},{id:1,label:'Amount',type:'number'}]});
    const taxInput=JSON.stringify({entries:[{id:0,evidence:'purchase_rebate'},{id:1,evidence:'promotion_reward'}]});
    const transferInput=JSON.stringify({entries:[{id:0,evidence:'savings_label',count:2}]});
    assert.equal((await request('categories/ai','POST',{},categoryInput)).status,401);
    assert.equal((await request('statements/ai','POST',{},statementInput)).status,401);
    assert.equal((await request('reviews/ai','POST',{},taxInput)).status,401);
    assert.equal((await request('transfers/ai','POST',{},transferInput)).status,401);
    const viewInput=JSON.stringify({purpose:'match',view:'Car costs',groups:['Volvo','BMW'],
      entries:[{merchant:'volvo service',category:'Auto',direction:'spending'}]});
    assert.equal((await request('views/ai','POST',{},viewInput)).status,401);
    const originalFetch=globalThis.fetch;
    const originalApiKey=process.env.OPENAI_API_KEY;
    try {
      process.env.OPENAI_API_KEY='fixture-only';
      const personalKey='sk-fixture_only_personal_key';
      const used:string[]=[];
      globalThis.fetch=async (url,options)=>{
        assert.equal(url,'https://api.openai.com/v1/responses');
        const body=JSON.parse(String(options?.body));
        assert.equal(body.store,false);
        const authorization=new Headers(options?.headers).get('Authorization');
        used.push(authorization??'');
        if(authorization==='Bearer sk-fixture_only_rejected_key')return new Response(null,{status:401});
        if(body.text.format.name==='custom_view_matches'){
          assert.equal(body.input,viewInput);
          return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({matches:[
            {entry:0,group:0,reason:'Merchant names Volvo.'},{entry:0,group:1,reason:'Duplicate'},{entry:12,group:0,reason:'Out of range'}
          ]})}]}]});
        }
        if(body.text.format.name==='transfer_review'){
          assert.equal(body.input,transferInput);
          return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({matches:[
            {id:0,suggest:true},{id:12,suggest:true}
          ]})}]}]});
        }
        if(body.text.format.name==='tax_review'){
          assert.deepEqual(JSON.parse(body.input).entries,JSON.parse(taxInput).entries);
          return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({reviews:[
            {id:0,treatment:'rebate'},{id:1,treatment:'rebate'},{id:15,treatment:'income'}
          ]})}]}]});
        }
        if(body.text.format.name==='statement_mapping'){
          const input=JSON.parse(body.input);
          assert.deepEqual(input.columns,JSON.parse(statementInput).columns);
          assert(!Object.hasOwn(input,'rows'));
          return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({
            target:'bank-csv',fields:[{field:'Date',id:0},{field:'Amount',id:1},{field:'Code',id:1},{field:'Description',id:99}],
            dateStyle:'iso',amountStyle:'signed',decimal:'.'
          })}]}]});
        }
        assert.equal(body.input,categoryInput);
        return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({matches:[
          {merchant:'sample stationery',direction:'spending',category:'Shopping',confidence:'high',alias:'sample stationery'}
        ]})}]}]});
      };
      assert.equal((await request('categories/ai','POST',{...first,Authorization:'Bearer malformed'},categoryInput)).status,400);
      assert.equal((await request('categories/ai','POST',{...first,Authorization:'Bearer sk-fixture_only_rejected_key'},categoryInput)).status,422);
      delete process.env.OPENAI_API_KEY;
      assert.equal((await request('categories/ai','POST',first,categoryInput)).status,503);
      const personal=await request('categories/ai','POST',{...first,Authorization:'Bearer '+personalKey},categoryInput);
      assert.equal(personal.status,200);
      assert(!JSON.stringify(await personal.json()).includes(personalKey));
      const custom=await request('views/ai','POST',{...first,Authorization:'Bearer '+personalKey},viewInput);
      assert.equal(custom.status,200);
      assert.deepEqual(await custom.json(),{matches:[{entry:0,group:0,reason:'Merchant names Volvo.'}]});
      process.env.OPENAI_API_KEY='fixture-only';
      const mapping=await request('statements/ai','POST',first,statementInput);
      assert.equal(mapping.status,200);
      assert.deepEqual((await mapping.json()).fields,[{field:'Date',id:0},{field:'Amount',id:1}]);
      for(let i=0;i<7;i++){
        const result=await request('categories/ai','POST',first,categoryInput);
        assert.equal(result.status,200);
        assert.equal((await result.json())[0].category,'Shopping');
      }
      assert.equal(used[1],'Bearer '+personalKey);
      assert.equal(used[2],'Bearer '+personalKey);
      assert(used.slice(3).every(header=>header==='Bearer fixture-only'));
      assert.equal((await request('categories/ai','POST',first,categoryInput)).status,429);
      assert.equal((await request('categories/ai','POST',{...first,Authorization:'Bearer '+personalKey},categoryInput)).status,200);
      const tax=await request('reviews/ai','POST',{...first,Authorization:'Bearer '+personalKey},taxInput);
      assert.equal(tax.status,200);
      assert.deepEqual(await tax.json(),[{id:0,treatment:'rebate'},{id:1,treatment:null}]);
      const transfer=await request('transfers/ai','POST',{...first,Authorization:'Bearer '+personalKey},transferInput);
      assert.equal(transfer.status,200);
      assert.deepEqual(await transfer.json(),[{id:0,suggest:true}]);
    } finally {
      globalThis.fetch=originalFetch;
      if(originalApiKey===undefined)delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY=originalApiKey;
    }
    // An existing narrowly scoped OAuth grant must discover newly released tools.
    const {remote} = await import('../src/lib/mcp-remote');
    const bearer = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(bearer).digest('base64url');
    const expires = new Date(Date.now() + 60_000);
    const link = await db.mcpLink.create({data:{id:randomUUID(),owner:key.publicKey,
      encryptionKey:'integration-only',scopes:['review_summary'],expires,heartbeat:new Date()}});
    await db.mcpGrant.create({data:{id:randomUUID(),linkId:link.id,challenge:'integration-only',
      scopes:['review_summary'],tokenHash,expires}});
    const rpc = (method:string,params:unknown={}) => remote(new NextRequest('https://korss-ledger.vercel.app/mcp',{
      method:'POST',headers:{Authorization:'Bearer '+bearer},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})
    }),'rpc');
    const catalog = await (await rpc('tools/list')).json();
    assert.ok(catalog.result.tools.some((tool:{name:string})=>tool.name==='list_accounts'));
    for(const name of ['suggest_categories','link_transfer','review_tax_suggestions','save_statement_profile','create_custom_view','set_asset_price']){
      const schema=catalog.result.tools.find((tool:{name:string})=>tool.name===name);
      assert.deepEqual(schema.securitySchemes,[{type:'oauth2',scopes:[name]}]);
      assert.equal(schema.annotations.readOnlyHint,false);
      assert.equal((await rpc('tools/call',{name})).status,403);
    }
    const denied = await rpc('tools/call',{name:'list_accounts'});
    assert.equal(denied.status,403);
    assert.match(denied.headers.get('WWW-Authenticate')??'',/insufficient_scope/);
    await db.mcpLink.delete({where:{id:link.id}});


    const workspace = emptyWorkspace();
    const header = 'Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n';
    const debit = '2026-01-02 12:00:00,Rimi,EUR,-10,,,EUR,-10,-11,,\n';
    const secondDebit = '2026-01-03 12:00:00,Cafe,EUR,-5,,,EUR,-5,-6,,\n';
    const csv = Buffer.from(header + debit);
    const a = previewImport(workspace, 'card_a.csv', csv, 'test', []);
    assert.equal(state(workspace, 2026).statistics.events, 0);
    commitImport(workspace, [a.id]);
    assert.equal(state(workspace, 2026).expenses.total, '10.00');
    const b = previewImport(workspace, 'card_b.csv', Buffer.from(header + debit + secondDebit), 'test', []);
    assert.equal(b.preview.duplicates, 1);
    commitImport(workspace, [b.id, b.id]);
    assert.equal(state(workspace, 2026).expenses.total, '15.00');
    const before = state(workspace, 2026).events.map(event => event.id);
    deleteImport(workspace, a.id);
    assert.deepEqual(state(workspace, 2026).events.map(event => event.id), before);
    const actions = workspaceActions({
      update: async operation => operation(workspace),
      read: async operation => operation(workspace)
    } as ClientVault);
    await actions('daily', {kind: 'INTERNAL', account: 'Wallet', destination: 'Card', amount: '23.45', description: 'Card funding', date: '2026-03-01'});
    const transfer = state(workspace, 2026).events.filter(event => event.description === 'Card funding');
    assert.equal(transfer.length, 2);
    await actions('manual/' + transfer[0].id, undefined, 'DELETE');
    assert.ok(!state(workspace, 2026).events.some(event => event.description === 'Card funding'));
    const confidential = 'Sensitive test taxpayer name';
    await actions('settings', {...workspace.settings, name: confidential});

    const bulk = randomBytes(5 * 1024 * 1024).toString('base64');
    workspace.history.push({action: 'test.synthetic', detail: bulk, createdAt: new Date().toISOString()});
    const serialized=persistWorkspace(workspace);
    assert.equal('rows' in serialized,false);
    const ciphertext = await sealVault(key, 1, serialized);
    assert.ok(ciphertext.length > 4_500_000);
    const upload = 'vault/uploads/' + randomUUID();
    const competingUpload = 'vault/uploads/' + randomUUID();
    const write = {...first, 'Content-Type': 'application/octet-stream', 'X-Ledger-Revision': '0'};
    const commit = (path: string, size: number) => request(path, 'POST', {...write, 'Content-Type': 'application/json'}, JSON.stringify({size}));
    assert.equal((await request(upload + '/0', 'PUT', {...write, 'Content-Type': 'application/json'}, ciphertext)).status, 415);
    assert.equal((await request(upload + '/0', 'PUT', write, ciphertext)).status, 413);
    assert.equal((await request(upload + '/0', 'PUT', write, ciphertext.subarray(0, vaultPartSize))).status, 200);
    assert.equal((await request(upload + '/0', 'PUT', write, ciphertext.subarray(0, vaultPartSize))).status, 200);
    assert.equal((await request(competingUpload + '/0', 'PUT', write, ciphertext.subarray(0, vaultPartSize))).status, 200);
    assert.equal((await commit(upload, ciphertext.length)).status, 409);
    assert.deepEqual(await (await request('vault', 'GET', first)).json(), {revision: 0, size: 0});
    assert.equal((await request(upload + '/1', 'PUT', write, ciphertext.subarray(vaultPartSize))).status, 200);
    assert.equal((await commit(upload, ciphertext.length + 1)).status, 409);
    assert.equal((await commit(upload, ciphertext.length)).status, 200);
    assert.equal((await commit(competingUpload, ciphertext.length)).status, 409);
    assert.equal(await db.vaultUploadPart.count(), 0);
    assert.equal((await request('vault', 'GET', {...first, 'If-None-Match': '"1"'})).status, 304);
    const stored = await db.vaultAccount.findUniqueOrThrow({where: {publicKey: key.publicKey}});
    assert.deepEqual(stored.ciphertext, ciphertext);
    const legacy = await db.$queryRaw<{table_name: string}[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('AppSetting', 'ImportBatch', 'RawRow', 'Review', 'PriceObservation')
    `;
    assert.deepEqual(legacy, []);
    assert.ok(!Buffer.from(stored.ciphertext!).includes(Buffer.from(confidential)));
    const otherSession = session(await post('auth/verify', await proofFor(other, 'register')), other.publicKey);
    assert.deepEqual(await (await request('vault', 'GET', otherSession)).json(), {revision: 0, size: 0});
    assert.equal((await request('vault/parts/1/0', 'GET', otherSession)).status, 409);
    assert.equal((await request('vault', 'GET', {...otherSession, 'X-Ledger-Account': key.publicKey})).status, 401);
    assert.equal((await request('auth/logout', 'POST', first)).status, 200);
    assert.equal((await request('vault', 'GET', first)).status, 401);
    const restoredKey = await unlockKey(rawKey);
    const restored = session(await post('auth/verify', await proofFor(restoredKey, 'login')), key.publicKey);
    const response = await request('vault', 'GET', restored);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {revision: 1, size: ciphertext.length});
    assert.equal((await request('vault/parts/0/0', 'GET', restored)).status, 409);
    const envelope = new Uint8Array(ciphertext.length);
    for (let index = 0, offset = 0; offset < envelope.length; index++, offset += vaultPartSize) {
      const part = await request('vault/parts/1/' + index, 'GET', restored);
      assert.equal(part.status, 200);
      const data = await part.arrayBuffer();
      assert.equal(data.byteLength, Math.min(vaultPartSize, envelope.length - offset));
      envelope.set(new Uint8Array(data), offset);
    }
    const restoredWorkspace=hydrateWorkspace(await openVault(restoredKey, 1, envelope.buffer));
    assert.deepEqual(restoredWorkspace.rows,workspace.rows);
    assert.equal(restoredWorkspace.settings.name,confidential);
    assert.equal(state(restoredWorkspace,2026).expenses.total,'15.00');
    await assert.rejects(openVault(other, 1, envelope.buffer));
    await assert.rejects(openVault(restoredKey, 2, envelope.buffer));
    const tampered = envelope.slice(0);
    tampered[30] ^= 1;
    await assert.rejects(openVault(restoredKey, 1, tampered.buffer));

    const blockHeaders={...write,...restored,'X-Ledger-Revision':'1'};
    const packed=await packBlocks(serialized,key,2,new Map(),async(id,body)=>{
      assert.equal((await request('vault/blocks/'+id,'PUT',blockHeaders,body)).status,200);
    });
    const blocks=[...packed.refs.values()].map(item=>item.id);
    assert.ok(blocks.length>1);
    const manifest=await sealVault(key,2,packed.manifest);
    const path='vault/uploads/'+randomUUID();
    assert.equal((await request(path+'/0','PUT',blockHeaders,manifest)).status,200);
    const publish=(ids:string[])=>request(path,'POST',{...blockHeaders,'Content-Type':'application/json'},JSON.stringify({size:manifest.length,blocks:ids}));
    assert.equal((await publish([...blocks,'0'.repeat(64)])).status,409);
    assert.equal((await publish(blocks)).status,200);
    assert.equal((await publish(blocks)).status,409);
    assert.equal((await request('vault/blocks/'+blocks[0],'GET',otherSession)).status,409);
    const decoded=await unpackBlocks(await openVault(key,2,manifest.buffer),key,async id=>{
      const response=await request('vault/blocks/'+id,'GET',restored);
      assert.equal(response.status,200);
      return response.arrayBuffer();
    });
    assert.deepEqual(decoded.payload,JSON.parse(JSON.stringify(serialized)));
    const next=await packBlocks({...serialized,theme:'dark'},key,3,decoded.refs,async()=>assert.fail('Unchanged block uploaded again'));
    assert.equal(next.refs.size,decoded.refs.size);
    await db.vaultSession.updateMany({where:{publicKey:key.publicKey},data:{lastInput:new Date(Date.now()-17*60000)}});
    assert.equal((await request('auth/activity','POST',restored)).status,401);
    assert.equal((await request('vault','GET',restored)).status,401);

    const {sharedMarket,refreshSharedMarkets}=await import('../src/lib/shared-market');
    const {marketToday}=await import('../src/lib/market-feeds');
    const day=marketToday();
    const instrument={provider:'yahoo',symbol:'SYNTHETIC',currency:'EUR',history:'all',start:'2020-06-11'} as const;
    const points=[{day:'2020-06-12',price:'12',source:'Synthetic feed'},{day,price:'15',source:'Synthetic feed'}];
    const deny=async()=>false;
    assert.equal((await sharedMarket(instrument,true,deny)).unavailable,true);
    assert.equal(await db.sharedMarketSeries.count(),0);
    const foreground=await sharedMarket(instrument,false,deny,async()=>points);
    assert.deepEqual(foreground.points,points);
    assert.equal(await db.sharedMarketSeries.count(),0);

    let release!:()=>void;
    let fetching!:()=>void;
    const startedFetch=new Promise<void>(resolve=>{fetching=resolve;});
    const hold=new Promise<void>(resolve=>{release=resolve;});
    const firstFetch=sharedMarket(instrument,true,async()=>true,async input=>{
      fetching();
      assert.equal(input.start,'2020-01-01');
      await hold;
      return points;
    });
    await startedFetch;
    const pending=await sharedMarket(instrument,true,deny,async()=>assert.fail('Duplicate provider request'));
    assert.equal(pending.pending,true);
    release();
    assert.deepEqual((await firstFetch).points,points);
    assert.equal(await db.sharedMarketSeries.count(),1);

    await db.sharedMarketSeries.updateMany({data:{nextRun:new Date(0)}});
    const failed=await refreshSharedMarkets(async input=>{
      if(input.symbol===instrument.symbol)throw Error('Temporary outage');
      return points;
    });
    assert.equal(failed.failed,1);
    assert.ok(failed.updated>0);
    const sharedKey={provider:instrument.provider,symbol:instrument.symbol,currency:instrument.currency};
    const storedPrice=await db.sharedMarketSeries.findUniqueOrThrow({where:{provider_symbol_currency:sharedKey}});
    assert.deepEqual(storedPrice.points,points);
    await db.sharedMarketSeries.updateMany({where:sharedKey,data:{nextRun:new Date(0)}});
    const recovered=await refreshSharedMarkets(async()=>[{day,price:'17',source:'Synthetic feed'}]);
    assert.equal(recovered.updated,1);
    const refreshed=await sharedMarket(instrument,false,deny,async()=>assert.fail('Fresh cache was not reused'));
    assert.deepEqual(refreshed.points,[points[0],{...points[1],price:'17'}]);

    const priorSecret=process.env.CRON_SECRET;
    process.env.CRON_SECRET='integration-market-refresh';
    try{
      assert.equal((await request('cron/market-prices','GET')).status,401);
      assert.equal((await request('cron/market-prices','GET',{authorization:'Bearer integration-market-refresh'})).status,200);
    }finally{
      if(priorSecret===undefined)delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET=priorSecret;
    }

    await db.$disconnect();
    console.log('PASS PostgreSQL migrations, private-key authentication, replay rejection, account isolation, encrypted multipart persistence, plaintext table removal and import reconciliation.');
  } finally {
    if (started) await pg.stop();
    rmSync(directory, {recursive: true, force: true});
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
