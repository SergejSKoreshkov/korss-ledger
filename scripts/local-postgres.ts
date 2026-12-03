import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
async function main(){
 const pg=new EmbeddedPostgres({databaseDir:'.local-pg',user:'ledger',password:'ledger-local-only',port:5433,persistent:true,postgresFlags:['-c', "unix_socket_directories="],initdbFlags:['--encoding=UTF8']});
 if(!existsSync('.local-pg/PG_VERSION'))await pg.initialise();
 await pg.start();const client=pg.getPgClient();await client.connect();
 const result=await client.query("SELECT 1 FROM pg_database WHERE datname='ledger'");
 if(!result.rowCount)await client.query('CREATE DATABASE ledger');await client.end();
 console.log('Local PostgreSQL ready on port 5433. Use DATABASE_URL from README.');
 const stop=async()=>{await pg.stop();process.exit(0);};process.on('SIGINT',stop);process.on('SIGTERM',stop);
 setInterval(()=>{},60000);
}
main().catch(e=>{console.error(e);process.exit(1);});
