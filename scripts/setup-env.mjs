import {existsSync,writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
if(existsSync('.env'))throw Error('.env already exists; edit it without overwriting existing credentials.');
const db=randomBytes(20).toString('hex'),password=randomBytes(20).toString('hex');
writeFileSync('.env',`POSTGRES_PASSWORD=${db}\nDATABASE_URL=postgresql://ledger:${db}@localhost:5432/ledger\nAPP_PASSWORD=${password}\nSESSION_SECRET=${randomBytes(32).toString('hex')}\nCOINGECKO_API_KEY=\nALPHA_VANTAGE_API_KEY=\n`,{mode:0o600});
console.log('Created .env. Your private sign-in password is APP_PASSWORD in that file.');
