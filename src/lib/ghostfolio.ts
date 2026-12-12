import {z} from 'zod';
import {D} from './money';
import {accountName} from './catalog';
import type {state} from './vault-workspace';

const text=z.string().trim().min(1).max(200);
const schema=z.object({
 accounts:z.array(z.object({id:text,name:text})).max(5000).default([]),
 activities:z.array(z.object({accountId:text.nullish(),account:text.nullish(),symbol:text.nullish(),type:text,
  quantity:z.union([z.number(),z.string().regex(/^[+-]?\d+(?:\.\d+)?$/)]).nullish()})).max(150000)
});
const canonical=(name:string)=>name.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
const aliases=new Map([['revolut investments','revolut brokerage'],['ledger','ledger wallet'],['crypto.com','crypto.com wallet']]);

// Compare quantities only. A manually maintained tracker is never a source of
// trades, exchange rates, tax lots or implicit account links.
export function compareGhostfolio(input:unknown,data:ReturnType<typeof state>){
 const parsed=schema.safeParse(input);
 if(!parsed.success)throw Error('Choose a Ghostfolio JSON export with activities.');
 const {accounts,activities}=parsed.data;
 const names=new Map(accounts.map(a=>[a.id,a.name]));
 const groups=new Map(accounts.map(a=>[a.id,{name:a.name,amounts:new Map<string,ReturnType<typeof D>>(),skipped:0}]));
 for(const row of activities){
   const key=row.accountId||row.account||'';
   const group=groups.get(key)??{name:names.get(key)??row.account??(key||'Unassigned'),amounts:new Map(),skipped:0};
   groups.set(key,group);
   if(!row.symbol||row.quantity==null||!['BUY','SELL'].includes(row.type)||D(row.quantity).lt(0)){group.skipped++;continue;}
   const symbol=row.symbol.toUpperCase();
   group.amounts.set(symbol,(group.amounts.get(symbol)??D(0)).plus(D(row.quantity).mul(row.type==='BUY'?1:-1)));
 }
 if(!groups.size)throw Error('No accounts or activities to compare.');
 return [...groups.values()].map(({name,amounts,skipped})=>{
   const label=canonical(name);
   const matches=data.accounts.filter(a=>{
     const candidate=canonical(a.displayName||accountName(a.account));
     return candidate===label||candidate===aliases.get(label);
   });
   const account=matches.length===1?matches[0].account:null;
   const holdings=data.holdings.filter(h=>h.account===account&&!h.key.startsWith('cash:'));
   const symbols=new Set([...amounts.keys(),...holdings.map(h=>h.key.split(':')[1])]);
   const differences=[...symbols].flatMap(symbol=>{
     const positions=holdings.filter(h=>h.key.split(':')[1]===symbol);
     const actual=positions.length===1?positions[0].quantity:null,expected=amounts.get(symbol);
     if(actual&&expected&&D(actual).eq(expected))return [];
     if(!positions.length&&expected?.isZero())return [];
     return [{symbol,expected:expected?.toFixed()??null,actual}];
   });
   return {name,account,skipped,differences,ambiguous:matches.length>1};
 });
}
