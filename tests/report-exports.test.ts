import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {runTool} from '../src/lib/mcp-tools';
import {createExport} from '../src/lib/vault-operations';
import {defaultAccount,emptyWorkspace} from '../src/lib/vault-workspace';

test('cash flow exports monthly income and spending without counting transfers', async () => {
  const workspace = emptyWorkspace();
  workspace.mcpPermissions = ['record_daily_activity'];
  workspace.accounts = ['Inbox','Savings'].map(defaultAccount);
  const date = '2026-03-05';
  await runTool(workspace, 'record_daily_activity', {kind:'INCOME',account:'Inbox',date,description:'Synthetic income',amount:'42.10'}, () => true);
  await runTool(workspace, 'record_daily_activity', {kind:'EXPENSE',account:'Inbox',date,description:'Synthetic spending',amount:'7.25'}, () => true);
  await runTool(workspace, 'record_daily_activity', {kind:'INTERNAL',account:'Inbox',destination:'Savings',date,description:'Synthetic transfer',amount:'20'}, () => true);

  const report = createExport(workspace,'export/cash-flow',2026,null);
  assert.equal(report.name, 'cash-flow-2026.csv');
  assert.match(report.text, /"2026-03","42\.10","7\.25","34\.85","0"/);
  assert.match(report.text, /"2026-04","0\.00","0\.00","0\.00","0"/);
});
