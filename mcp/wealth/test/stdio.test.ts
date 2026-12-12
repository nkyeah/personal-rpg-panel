import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import type { MutationReceipt, RecordsResult, SummaryResult, WealthContext } from '../src/types.js';
import { connectMcp } from './fixtures/client.js';
import { fixture, lunch, preservedSections } from './fixtures/vault.js';

test('actual SDK initialization, discovery, and all five tools round-trip over stdio without stdout logs', { timeout: 60_000 }, async t => {
  const vault = await fixture(t);
  await vault.writeDay('2026-11-15', [], preservedSections);
  const connection = await connectMcp(vault.vaultPath, ['--timezone', 'Asia/Shanghai']);
  try {
    assert(connection.client.getServerVersion()?.name);
    const list = await connection.client.listTools();
    assert.deepEqual(list.tools.map(tool => tool.name).sort(), ['wealth_get_context', 'wealth_get_records', 'wealth_get_summary', 'wealth_record_transactions', 'wealth_update_transaction'].sort());
    for (const tool of list.tools) {
      assert.equal(tool.inputSchema.type, 'object');
      assert.equal(tool.annotations?.readOnlyHint, ['wealth_get_context', 'wealth_get_records', 'wealth_get_summary'].includes(tool.name));
      assert(tool.description && tool.description.length > 20);
    }
    const context = await connection.call<WealthContext>('wealth_get_context');
    assert.equal(context.records_folder, 'Ledger/wealth');
    assert.equal(context.currency, 'CNY');
    const payload = { date: '2026-11-15', request_id: 'stdio-record-0001', transactions: [lunch] };
    const inserted = await connection.call<MutationReceipt>('wealth_record_transactions', payload);
    assert.equal(inserted.records[0]!.amount_minor, 1820);
    const retry = await connection.call<MutationReceipt>('wealth_record_transactions', payload);
    assert.equal(retry.replayed, true);
    assert.equal(retry.records[0]!.id, inserted.records[0]!.id);
    const record = inserted.records[0]!;
    const updated = await connection.call<MutationReceipt>('wealth_update_transaction', {
      date: record.date, request_id: 'stdio-update-0001', transaction_id: record.id,
      expected_revision: record.revision, changes: { amount: '19.30', detail: 'Corrected lunch' },
    });
    assert.equal(updated.records[0]!.revision, record.revision + 1);
    const queried = await connection.call<RecordsResult>('wealth_get_records', { date: record.date });
    assert.equal(queried.total, 1);
    assert.equal(queried.records[0]!.amount_minor, 1930);
    const summary = await connection.call<SummaryResult>('wealth_get_summary', { start_date: record.date, end_date: record.date });
    assert.equal(summary.expense_minor, 1930);
    assert.equal(summary.net_minor, -1930);
    const stored = await vault.readDay(record.date);
    assert.deepEqual(stored.food, preservedSections.food);
    assert.deepEqual(stored.custom_extension, preservedSections.custom_extension);
  } finally { await connection.close(); }
});

test('MCP schema rejects missing evidence, unknown arguments, impossible dates and fractional cents without writing', { timeout: 60_000 }, async t => {
  const vault = await fixture(t);
  await vault.writeDay('2026-11-15', [], preservedSections);
  const before = await readFile(vault.path('2026-11-15'), 'utf8');
  const connection = await connectMcp(vault.vaultPath);
  try {
    const { raw_data: _rawData, ...missingEvidence } = lunch;
    const cases = [
      { date: '2026-11-15', request_id: 'schema-check-0001', transactions: [missingEvidence] },
      { date: '2026-11-15', request_id: 'schema-check-0002', transactions: [{ ...lunch, amount: '1.234' }] },
      { date: '2026-02-30', request_id: 'schema-check-0003', transactions: [lunch] },
      { date: '2026-11-15', request_id: 'schema-check-0004', transactions: [lunch], unexpected: 'must reject' },
      { date: '2026-11-15', request_id: 'short', transactions: [lunch] },
      { date: '2026-11-15', request_id: 'schema-check-0006', transactions: [{ ...lunch, category: 'Food' }] },
      { date: '2026-11-15', request_id: 'schema-check-0007', transactions: [{ ...lunch, type: 'income', source: '' }] },
    ];
    for (const args of cases) {
      let refused = false;
      try { refused = (await connection.client.callTool({ name: 'wealth_record_transactions', arguments: args })).isError === true; }
      catch (error) { assert(error instanceof Error); refused = true; }
      assert(refused, JSON.stringify(args));
      assert.equal(await readFile(vault.path('2026-11-15'), 'utf8'), before);
    }
  } finally { await connection.close(); }
});

test('24 simultaneous requests across four independent MCP processes never lose or duplicate transactions', { timeout: 120_000 }, async t => {
  const vault = await fixture(t);
  const connections = await Promise.all(Array.from({ length: 4 }, () => connectMcp(vault.vaultPath)));
  try {
    assert.equal(new Set(connections.map(connection => connection.transport.pid)).size, 4);
    const inputs = Array.from({ length: 24 }, (_, index) => ({
      date: '2026-11-15', request_id: `concurrent-record-${String(index).padStart(4, '0')}`,
      transactions: [{ ...lunch, amount: ((101 + index) / 100).toFixed(2), detail: `Independent purchase ${index}` }],
    }));
    const receipts = await Promise.all(inputs.map((input, index) => connections[index % 4]!.call<MutationReceipt>('wealth_record_transactions', input)));
    const records = await connections[0]!.call<RecordsResult>('wealth_get_records', { date: '2026-11-15', limit: 100 });
    assert.equal(records.total, 24);
    assert.equal(new Set(records.records.map(record => record.id)).size, 24);
    assert.equal(records.records.reduce((sum, record) => sum + record.amount_minor, 0), 2700);
    assert.equal(new Set(receipts.flatMap(receipt => receipt.records.map(record => record.id))).size, 24);
    const retries = await Promise.all(inputs.slice(0, 4).map((input, index) => connections[(index + 1) % 4]!.call<MutationReceipt>('wealth_record_transactions', input)));
    assert(retries.every(receipt => receipt.replayed));
    const shared = { date: '2026-11-15', request_id: 'concurrent-shared-0001', transactions: [{ ...lunch, amount: '2.00' }] };
    const sharedReceipts = await Promise.all(Array.from({ length: 8 }, (_, index) => connections[index % 4]!.call<MutationReceipt>('wealth_record_transactions', shared)));
    assert.equal(new Set(sharedReceipts.map(receipt => receipt.records[0]!.id)).size, 1);
    assert.equal(sharedReceipts.filter(receipt => !receipt.replayed).length, 1);
    const summary = await connections[2]!.call<SummaryResult>('wealth_get_summary', { start_date: '2026-11-15', end_date: '2026-11-15' });
    assert.equal(summary.transaction_count, 25);
    assert.equal(summary.expense_minor, 2900);
  } finally { await Promise.all(connections.map(connection => connection.close())); }
});

test('explicit CLI timezone determines the context date without an API or localhost server', { timeout: 60_000 }, async t => {
  const vault = await fixture(t);
  const connection = await connectMcp(vault.vaultPath, ['--timezone', 'America/Los_Angeles']);
  try {
    const formatted = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const before = formatted();
    const context = await connection.call<WealthContext>('wealth_get_context');
    assert([before, formatted()].includes(context.today));
  } finally { await connection.close(); }
});
