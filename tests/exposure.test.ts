import test from 'node:test';
import assert from 'node:assert/strict';
import {exposure,involves} from '../src/lib/exposure';
import type {Event} from '../src/lib/types';
test('concentration consolidates an instrument across accounts and excludes unknown and negative values',()=>{
 const rows=[['A','stock:X','60'],['B','stock:X','20'],['A','cash:EUR','20'],['A','cash:USD','-5'],['B','crypto:B',null]].map(([account,key,value])=>({account:account!,key:key!,value}));
 assert.deepEqual(exposure(rows,'instrument').map(r=>[r.key,r.percent]),[['stock:X',80],['cash:EUR',20]]);
 assert.equal(exposure(rows,'account')[0].value,'80.00');
 assert.deepEqual(exposure([], 'class'),[]);
});
test('holding activity finds both swap legs and dividend records without a security leg',()=>{
 const swap={assetClass:'crypto',symbol:'ETH',legs:[{asset:'crypto:BTC',quantity:'-1'},{asset:'crypto:ETH',quantity:'4'}]} as Event;
 assert.ok(involves(swap,'crypto:BTC'));assert.ok(involves(swap,'crypto:ETH'));
 assert.ok(involves({assetClass:'stock',symbol:'ABC',legs:[]} as unknown as Event,'stock:ABC'));
 assert.equal(involves(swap,'stock:ETH'),false);
});
