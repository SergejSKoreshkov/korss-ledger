import {readdirSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {parseStatement} from '../src/lib/parser';
import {identifyRows} from '../src/lib/duplicates';
import {normalize} from '../src/lib/normalize';
import type {SourceRow} from '../src/lib/types';

const input = process.argv[2];
if (!input) throw new Error('Provide a directory of statement exports.');
const dir = resolve(input);
const files = readdirSync(dir).filter(name => /\.(csv|xml|png|jpe?g)$/i.test(name));
if (!files.length) throw new Error('No supported files found.');
const rows = new Map<string, SourceRow>();
let rawRows = 0;
for (const name of files.sort()) {
  const parsed = parseStatement(name, readFileSync(resolve(dir,name)));
  rawRows += parsed.rows.length;
  for (const {key,row} of identifyRows(parsed.rows)) {
    if (!rows.has(key)) rows.set(key,row);
  }
  console.log(`${name}: ${parsed.format}, ${parsed.rows.length} rows`);
}
console.log(JSON.stringify({rawRows,uniqueRows:rows.size,events:normalize([...rows.values()]).length}));
