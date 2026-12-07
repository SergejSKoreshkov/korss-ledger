import test from 'node:test';
import assert from 'node:assert/strict';
import {utils,write} from 'xlsx';
import {parseStatement} from '../src/lib/parser';
import {baseProfile,readStatementTable,StatementMappingRequired,type ProfileConfig} from '../src/lib/statement-profiles';
import {commitImport,emptyWorkspace,previewImport,rebuildRows,stageStatementProfile,state} from '../src/lib/vault-workspace';
import {safeStatementColumns} from '../src/lib/statement-profile-ai';

const bytes=(text:string)=>new TextEncoder().encode(text);
const ledgerFixture='Operation Date,Status,Currency Ticker,Operation Type,Operation Amount,Operation Fees,Operation Hash,Account Name,Account xpub\n2026-01-03T12:00:00Z,Confirmed,SOL,IN,2,0,synthetic-hash,Wallet,key\n';
const swedFixture='Klienta konts;Ieraksta tips;Datums;Saņēmējs/Maksātājs;Informācija saņēmējam;Summa;Valūta;Debets/Kredīts;Arhīva kods;Maksājuma veids;\nLV00TEST1234;10;01.01.2026;;Sākuma atlikums;100,00;EUR;K;;AS;\nLV00TEST1234;20;03.01.2026;Rimi;;12,50;EUR;D;11;CTT;\nLV00TEST1234;86;03.01.2026;;Beigu atlikums;87,50;EUR;K;;AS;\n';
const cryptoFixture='Timestamp (UTC),Transaction Description,Currency,Amount,To Currency,To Amount,Native Currency,Native Amount,Native Amount (in USD),Transaction Kind,Transaction Hash\n2026-01-02 12:00:00,Test merchant,EUR,-10,,,EUR,-10,-11,,\n';

test('all provider presets replay the original rows, IDs, warnings and balances',()=>{
  const statements=[
    ['swed.csv',swedFixture,'bank-swedbank'],['wallet.csv',ledgerFixture,'ledger-wallet'],
    ['crypto_export.csv',cryptoFixture,'cdc-crypto'],['cash_export.csv',cryptoFixture,'cdc-cash'],['card_export.csv',cryptoFixture,'cdc-card']
  ];
  for(const [name,content,format] of statements){
    const original=parseStatement(name,bytes(content));
    assert.equal(original.format,format);
    assert(original.profile);
    const replay=parseStatement(name,bytes(content),'main',original.profile);
    assert.deepEqual(replay,original);
  }
  assert.throws(()=>parseStatement('export.csv',bytes(cryptoFixture)),StatementMappingRequired);
});

const form:ProfileConfig={...baseProfile,name:'Example bank',filenamePrefix:'export-',mapping:{...baseProfile.mapping,
 fields:[{field:'Date',column:'Booked'},{field:'Description',column:'Details'},{field:'Debit',column:'Outflow'},{field:'Credit',column:'Inflow'},
  {field:'Kind',column:'Type'},{field:'Account',column:'Account'},{field:'Reference',column:'Reference'}],
 dateStyle:'dmy',amountStyle:'split',decimal:',',currency:'EUR',kinds:[{value:'Own account',kind:'transfer'}]}};
const bankHeader='Booked;Details;Outflow;Inflow;Type;Account;Reference\n';

test('approved mappings reuse exact layouts, avoid duplicates and keep old revisions on replay',()=>{
  const ledger=emptyWorkspace();
  const first=bytes(bankHeader+'03.01.2026;Rimi;12,50;;;LV00TEST1234;test-ref\n');
  assert.throws(()=>previewImport(ledger,'export-one.csv',first,'main',[]),StatementMappingRequired);
  const staged=stageStatementProfile(ledger,'export-one.csv',first,'main',form);
  assert.equal(ledger.rows.length,0);
  commitImport(ledger,[staged.id]);
  assert.equal(state(ledger,2026).expenses.total,'12.50');
  const second=bytes(bankHeader+'03.01.2026;Rimi;12,50;;;LV00TEST1234;test-ref\n04.01.2026;Savings;5;;Own account;LV00TEST1234;ref-two\n');
  const automatic=previewImport(ledger,'export-two.csv',second,'main',[]);
  assert.equal(automatic.preview.profileName,'Example bank');
  assert.equal(automatic.preview.added,1);
  assert.equal(automatic.preview.duplicates,1);
  commitImport(ledger,[automatic.id]);
  assert.equal(state(ledger,2026).expenses.total,'12.50');
  const drift=bytes(bankHeader.replace('Outflow','Debit')+'04.01.2026;Rimi;11,00;;;LV00TEST1234;test-three\n');
  assert.throws(()=>previewImport(ledger,'export-three.csv',drift,'main',[]),StatementMappingRequired);
  const id=ledger.statementProfiles![0].id;
  stageStatementProfile(ledger,'export-three.csv',drift,'main',{...form,mapping:{...form.mapping,
   fields:form.mapping.fields.map(item=>item.field==='Debit'?{...item,column:'Debit'}:item)}},id);
  assert.equal(ledger.statementProfiles![0].version,2);
  assert.equal(ledger.imports.find(item=>item.id===staged.id)?.profile?.version,1);
  ledger.statementProfiles=[];
  assert.equal(rebuildRows(ledger),2);
  assert.equal(state(ledger,2026).expenses.total,'12.50');
});

test('the same mapper reads XLS, XLSX and JSON without sending rows to AI',()=>{
  const book=utils.book_new();
  const rows=[['Booked','Merchant','Amount','Currency'],['2026-01-05','Rimi',-4.60,'EUR']];
  utils.book_append_sheet(book,utils.aoa_to_sheet(rows),'Values');
  const config={...baseProfile,name:'Workbook',mapping:{...baseProfile.mapping,fields:[
    {field:'Date',column:'Booked'},{field:'Description',column:'Merchant'},{field:'Amount',column:'Amount'},{field:'Currency',column:'Currency'}
  ]}};
  const samples=[
    {name:'file.xls',data:write(book,{bookType:'xls',type:'buffer'})},
    {name:'file.xlsx',data:write(book,{bookType:'xlsx',type:'buffer'})},
    {name:'file.json',data:bytes(JSON.stringify({transactions:[{Booked:'2026-01-05',Merchant:'Rimi',Amount:-4.6,Currency:'EUR'}]}))}
  ];
  for(const sample of samples){
    const ledger=emptyWorkspace();
    assert.throws(()=>previewImport(ledger,sample.name,sample.data,'main',[]),StatementMappingRequired);
    const result=stageStatementProfile(ledger,sample.name,sample.data,'main',config);
    commitImport(ledger,[result.id]);
    assert.equal(state(ledger,2026).expenses.total,'4.60');
  }
  const source=readStatementTable('export-test.csv',bytes('Booked;Private12345;Amount\n2026-01-06;Secret row;100\n'));
  assert.deepEqual(safeStatementColumns(source.headers,source.rows),[
   {id:0,label:'Booked',type:'date'},{id:1,label:null,type:'text'},{id:2,label:'Amount',type:'number'}
  ]);
});
