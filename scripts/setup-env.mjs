import {existsSync,writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
if(existsSync('.env'))throw Error('.env already exists; edit it without overwriting existing credentials.');
const db=randomBytes(20).toString('hex');
writeFileSync('.env',`POSTGRES_PASSWORD=${db}
DATABASE_URL=postgresql://ledger:${db}@localhost:5432/ledger
`,{mode:0o600});
console.log('Created .env with a local PostgreSQL password.');
