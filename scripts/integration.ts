import EmbeddedPostgres from 'embedded-postgres';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdirSync,rmSync} from 'node:fs';
async function main(){
 const directory=`.integration-pg-${Date.now()}`;
 process.env.DATABASE_URL='postgresql://ledger:test-only@127.0.0.1:5434/ledger';
 const pg=new EmbeddedPostgres({databaseDir:directory,user:'ledger',password:'test-only',port:5434,persistent:false,postgresFlags:['-c','unix_socket_directories='],initdbFlags:['--encoding=UTF8']});
 let started=false;
 try {
  await pg.initialise();await pg.start();started=true;const c=pg.getPgClient();await c.connect();await c.query('CREATE DATABASE ledger');await c.end();
  const migration=spawnSync(process.execPath,['node_modules/prisma/build/index.js','migrate','deploy'],{stdio:'inherit',env:process.env});assert.equal(migration.status,0);
  const {previewImport,commitImport,deleteImport,state}=await import('../src/lib/store');const {db}=await import('../src/lib/db');
  const csv=Buffer.from('Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n2026-01-02 12:00:00,Rimi,EUR,-10,,,EUR,-10,-11,,\n');
  const a=await previewImport('card_a.csv',csv,'test');assert.equal((await state(2026)).statistics.events,0);
  assert.equal(await db.accountSetting.count(),0);
  await commitImport([a.id]);
  assert.equal(await db.accountSetting.count(),1);
  assert.equal(await db.assetSetting.count(),1);
  await db.accountSetting.update({where:{account:'test:cdc-card'},data:{displayName:'Everyday card',color:'#123456'}});
  await db.assetSetting.update({where:{key:'cash:EUR'},data:{name:'Spending money'}});
  await commitImport([a.id]);
  assert.equal((await db.accountSetting.findFirstOrThrow()).displayName,'Everyday card');
  assert.equal((await db.assetSetting.findFirstOrThrow()).name,'Spending money');
  assert.equal((await state(2026)).expenses.total,'10.00');
  const b=await previewImport('card_b.csv',Buffer.from(csv.toString()+'2026-01-03 12:00:00,Cafe,EUR,-5,,,EUR,-5,-6,,\n'),'test');await commitImport([b.id]);assert.equal((await state(2026)).expenses.total,'15.00');
  await deleteImport(a.id);assert.equal((await state(2026)).expenses.total,'15.00');
  await deleteImport(b.id);assert.equal((await state(2026)).statistics.events,0);
  // The same payout can receive a different supplementary USD conversion in later exports.
  const header=csv.toString().split('\n')[0]+'\n';
  const reward=(usd:string,amount='0.00000250')=>'2023-10-12 15:10:00,Supercharger Reward,ETH,'+amount+',,,EUR,0.00312500,'+usd+',supercharger_reward_to_app_credited,\n';
  const left=Buffer.from(header+reward('0.00350000'));
  const r1=await previewImport('crypto_a.csv',left,'payouts');
  const same=await previewImport('crypto_renamed.csv',left,'payouts',[r1.id]);
  assert.equal(same.id,r1.id);assert.equal(same.preview.added,0);
  const r2=await previewImport('crypto_b.csv',Buffer.from(header+reward('0.00349000')+reward('0.00349000')),'payouts',[r1.id]);
  assert.equal(r2.preview.added,1);assert.equal(r2.preview.duplicates,1);
  const imported=await commitImport([r1.id,r2.id,r2.id]);assert.equal(imported.added,2);assert.equal(imported.duplicates,1);
  const repeat=await previewImport('crypto_new_name.csv',left,'payouts');assert.equal(repeat.status,'committed');assert.equal(repeat.preview.duplicates,1);
  const separate=await previewImport('crypto_a.csv',left,'other-account');assert.equal(separate.preview.added,1);
  const oldIds=(await state(2023)).events.map(e=>e.id).sort();
  await deleteImport(r1.id);assert.deepEqual((await state(2023)).events.map(e=>e.id).sort(),oldIds);
  await deleteImport(r2.id);assert.equal((await state(2023)).events.length,0);
  // Invoke the authenticated HTTP handlers, including the paired-transfer deletion path.
  process.env.APP_PASSWORD='integration-only-credential';process.env.SESSION_SECRET='test-session-secret-32-characters-long';
  const {POST,DELETE}=await import('../src/app/api/[...path]/route');
  const {NextRequest}=await import('next/server');const {signIn,SESSION_COOKIE}=await import('../src/lib/auth');
  const token=signIn(process.env.APP_PASSWORD);
  async function request(path:string,body?:Record<string,string>){
    const req=new NextRequest('http://localhost/api/'+path,{method:body?'POST':'DELETE',headers:{host:'localhost',origin:'http://localhost',cookie:SESSION_COOKIE+'='+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    return (body?POST:DELETE)(req,{params:Promise.resolve({path:path.split('/')})});
  }
  const transfer={kind:'INTERNAL',account:'Wallet',destination:'Card',amount:'23.45',description:'Card funding',date:'2026-03-01'};
  assert.equal((await request('daily',transfer)).status,200);
  let snapshot=await state(2026);
  assert.equal(snapshot.statistics.portfolioValue,'0.00');assert.equal(snapshot.expenses.rows.length,0);
  assert.equal(snapshot.events.length,2);
  assert.equal((await request('manual/'+snapshot.events[0].id)).status,200);
  assert.equal((await state(2026)).events.length,0);
  assert.equal((await request('daily',{...transfer,destination:'Wallet'})).status,400);
  assert.equal((await request('daily',{...transfer,kind:'EXPENSE',category:'Dining'})).status,200);
  snapshot=await state(2026);assert.equal(snapshot.expenses.rows[0].category,'Dining');assert.equal(snapshot.expenses.total,'23.45');
  await db.$disconnect();console.log('PASS PostgreSQL migrations, preview isolation, idempotent commit, overlapping-file import and deletion reconciliation.');
 } finally {if(started)await pg.stop();rmSync(directory,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
