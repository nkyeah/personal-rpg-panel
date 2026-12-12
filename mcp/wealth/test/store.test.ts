import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { mkdir, readFile, rmdir, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import lockfile from 'proper-lockfile';
import { WealthStore } from '../src/store.js';
import { WealthStoreError } from '../src/types.js';
import type { TransactionInput } from '../src/types.js';
import { fixedNow, fixture, lunch, preservedSections, seedEvaluation } from './fixtures/vault.js';

const storeFor = (vault: { vaultPath: string }) => new WealthStore({ vaultPath: vault.vaultPath, now: fixedNow });
const rejectedWrite = async (operation: Promise<unknown>) => {
  await assert.rejects(operation, error => error instanceof WealthStoreError && typeof error.code === 'string' && error.code.length > 0);
};

test('date filters isolate unrelated damaged days while full-history queries report them', async t => {
  const vault = await fixture(t), store = storeFor(vault);
  await vault.writeDay('2026-11-12', [lunch]);
  const damaged = await vault.writeDay('2026-11-11');
  await writeFile(damaged.path, '{', 'utf8');
  assert.equal((await store.getRecords({date: '2026-11-12'})).total, 1);
  const result = await store.getSummary({start_date: '2026-11-12', end_date: '2026-11-12'});
  assert.equal(result.expense_minor, 1820);
  assert.equal(result.issues.length, 0);
  assert.equal((await store.getSummary()).issues.length, 1);
});

test('context follows saved folder changes and reads no secrets from settings', async t => {
  const vault = await fixture(t, { llmApiKey: 'synthetic-secret-never-return' });
  const store = storeFor(vault);
  const context = await store.context();
  assert.equal(context.records_folder, 'Ledger/wealth');
  assert.equal(context.currency, 'CNY');
  assert.equal(context.schema_version, '1.2');
  assert.equal(context.today, '2026-11-18');
  assert(!JSON.stringify(context).includes('synthetic-secret-never-return'));
  await vault.setSettings({ dataFolder: 'Moved panel' });
  assert.equal((await store.context()).records_folder, 'Moved panel/wealth');
  await vault.setSettings({ wealthRecordsFolder: 'Manual ledger' });
  assert.equal((await store.context()).records_folder, 'Manual ledger');
});

test('queries for a missing records folder stay read-only and the first write creates only the expected day path', async t => {
  const vault = await fixture(t); await rmdir(vault.recordsRoot);
  const store = storeFor(vault);
  assert.equal((await store.context()).records_exists, false);
  assert.equal((await store.getRecords()).total, 0);
  assert.equal((await store.getSummary()).transaction_count, 0);
  await assert.rejects(stat(vault.recordsRoot), { code: 'ENOENT' });
  await store.recordTransactions({ date: '2026-11-15', request_id: 'missing-root-0001', transactions: [lunch] });
  assert.equal((await store.getRecords({ date: '2026-11-15' })).total, 1);
  assert((await stat(vault.path('2026-11-15'))).isFile());
});

test('ordinary reads perform no mkdir or lock acquisition and leave all legacy file bytes intact', async t => {
  const vault = await fixture(t);
  await vault.writeDay('2026-11-15', [lunch], preservedSections);
  const before = await readFile(vault.path('2026-11-15'), 'utf8');
  const mkdirMock = t.mock.method(fs, 'mkdir', async () => { throw new Error('A read must not create any directory.'); });
  const lockMock = t.mock.method(lockfile, 'lock', async () => { throw new Error('A read must not acquire a filesystem lock.'); });
  const store = storeFor(vault);
  assert.equal((await store.context()).records_folder, 'Ledger/wealth');
  assert.equal((await store.getRecords({ date: '2026-11-15' })).total, 1);
  assert.equal((await store.getSummary({ start_date: '2026-11-15', end_date: '2026-11-15' })).expense_minor, 1820);
  assert.equal(mkdirMock.mock.callCount(), 0);
  assert.equal(lockMock.mock.callCount(), 0);
  assert.equal(await readFile(vault.path('2026-11-15'), 'utf8'), before);
});

test('a writer that completes between read snapshots triggers a fresh read instead of returning mixed state', async t => {
  const vault = await fixture(t);
  await vault.writeDay('2026-11-15', [lunch]);
  const reader = storeFor(vault), writer = storeFor(vault);
  type Collection = (...args: unknown[]) => Promise<unknown>;
  const instrumented = reader as unknown as { collection: Collection };
  const collect = instrumented.collection.bind(reader);
  let injected = false;
  const mocked = t.mock.method(instrumented, 'collection', async (...args: unknown[]) => {
    const result = await collect(...args);
    if (!injected) {
      injected = true;
      await writer.recordTransactions({ date: '2026-11-15', request_id: 'completed-writer-001', transactions: [{ ...lunch, amount: '2.00' }] });
    }
    return result;
  });
  const result = await reader.getRecords({ date: '2026-11-15' });
  assert.equal(result.total, 2);
  assert(mocked.mock.callCount() >= 2, 'Root mtimeNs must notice a completed writer even when its lock no longer exists.');
});

test('reads return bounded BUSY while a writer lock exists without changing the lock or any record', async t => {
  const vault = await fixture(t);
  await vault.writeDay('2026-11-15', [lunch]);
  const lock = join(vault.recordsRoot, '.wealth-mcp.lock');
  await mkdir(lock);
  const before = await readFile(vault.path('2026-11-15'), 'utf8');
  const started = Date.now();
  await assert.rejects(storeFor(vault).getRecords(), (error: unknown) => error instanceof WealthStoreError && error.code === 'BUSY');
  assert(Date.now() - started < 5000, 'Read retry must be bounded.');
  assert((await stat(lock)).isDirectory());
  assert.equal(await readFile(vault.path('2026-11-15'), 'utf8'), before);
});

test('append preserves food, nutrition, unknown keys, and the original legacy transaction', async t => {
  const vault = await fixture(t);
  const old = { ...lunch, amount: 10.25, custom_transaction: { preserve: ['untouched'] } };
  const original = await vault.writeDay('2026-11-15', [old], preservedSections);
  const receipt = await storeFor(vault).recordTransactions({ date: '2026-11-15', request_id: 'append-preserve-001', transactions: [lunch] });
  assert.equal(receipt.records.length, 1);
  assert.equal(receipt.records[0]!.amount_minor, 1820);
  const after = await vault.readDay('2026-11-15');
  for (const [key, value] of Object.entries(original.body)) if (key !== 'finance') assert.deepEqual(after[key], value, key);
  assert.deepEqual((after.finance as unknown[])[0], old);
  assert.equal((after.finance as unknown[]).length, 2);
  assert.equal((await storeFor(vault).getRecords({ date: '2026-11-15' })).total, 2);
});

test('same request replays exactly once, conflicting payload refuses, distinct requests preserve equal amounts', async t => {
  const vault = await fixture(t);
  const store = storeFor(vault);
  const input = { date: '2026-11-15', request_id: 'idempotency-0001', transactions: [lunch] };
  const first = await store.recordTransactions(input);
  const raw = await readFile(vault.path(input.date), 'utf8');
  const replay = await storeFor(vault).recordTransactions(structuredClone(input));
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.records, first.records);
  assert.equal(await readFile(vault.path(input.date), 'utf8'), raw);
  await rejectedWrite(store.recordTransactions({ ...input, transactions: [{ ...lunch, amount: 19 }] }));
  assert.equal(await readFile(vault.path(input.date), 'utf8'), raw);
  await rejectedWrite(store.recordTransactions({ ...input, date: '2026-11-16' }));
  assert.equal((await store.getRecords({ date: '2026-11-16' })).total, 0, 'Changing a date is a conflicting payload for the same globally unique request id.');
  const second = await store.recordTransactions({ ...input, request_id: 'idempotency-0002' });
  assert.notEqual(second.records[0]!.id, first.records[0]!.id);
  const records = await store.getRecords({ date: input.date });
  assert.equal(records.total, 2);
  assert.deepEqual(records.records.map(record => record.amount_minor), [1820, 1820]);
});

test('exact cents accumulate without floating point drift and an invalid batch is atomic', async t => {
  const vault = await fixture(t);
  const store = storeFor(vault);
  await store.recordTransactions({ date: '2026-11-15', request_id: 'exact-cents-0001', transactions: [{ ...lunch, amount: .1 }, { ...lunch, amount: .2 }] });
  assert.equal((await store.getSummary({ start_date: '2026-11-15', end_date: '2026-11-15' })).expense_minor, 30);
  const before = await readFile(vault.path('2026-11-15'), 'utf8');
  for (const amount of ['1.234', '1e3', '-1', NaN, Infinity, '10000000000.01']) {
    await rejectedWrite(store.recordTransactions({ date: '2026-11-15', request_id: 'bad-amount-' + String(amount), transactions: [lunch, { ...lunch, amount }] }));
    assert.equal(await readFile(vault.path('2026-11-15'), 'utf8'), before);
  }
});

test('an external ledger edit between read and atomic rename is retained when append retries', async t => {
  const vault = await fixture(t);
  const day = await vault.writeDay('2026-11-15', [], preservedSections);
  // The store resolves the vault root, which can expand a Windows short path or a temporary directory alias.
  const ledgerPath = await fs.realpath(day.path);
  const store = storeFor(vault);
  type Atomic = (context: unknown, path: string, content: string, expected: string | null) => Promise<void>;
  const instrumented = store as unknown as { atomic: Atomic };
  const atomic = instrumented.atomic.bind(store);
  let attempts = 0;
  t.mock.method(instrumented, 'atomic', async (context: unknown, path: string, content: string, expected: string | null) => {
    assert.equal(await fs.realpath(path), ledgerPath);
    attempts++;
    if (attempts === 1) {
      const document = await vault.readDay('2026-11-15');
      (document.finance as unknown[]).push({ ...lunch, type: 'income', amount: '7.00', detail: 'Concurrent ordinary file editor' });
      await writeFile(path, JSON.stringify(document), 'utf8');
    }
    await atomic(context, path, content, expected);
  });
  await store.recordTransactions({ date: '2026-11-15', request_id: 'external-edit-0001', transactions: [lunch] });
  assert.equal(attempts, 2, 'The real atomic write must detect the conflicting edit and retry once.');
  const records = await store.getRecords({ date: '2026-11-15' });
  assert.equal(records.total, 2);
  assert(records.records.some(record => record.type === 'income' && record.amount_minor === 700));
  assert(records.records.some(record => record.type === 'expense' && record.amount_minor === 1820));
  assert.deepEqual((await vault.readDay('2026-11-15')).food, preservedSections.food);
});

test('an unsafe aggregate is reported and cannot be rounded into a silently incorrect balance', async t => {
  const vault = await fixture(t);
  await vault.writeDay('2026-11-15', Array.from({ length: 10000 }, () => ({ type: 'expense', amount: '10000000000' })));
  const before = await readFile(vault.path('2026-11-15'), 'utf8');
  const store = storeFor(vault);
  const queried = await store.getRecords({ date: '2026-11-15' });
  assert.equal(queried.total, 0);
  assert(queried.issues.length > 0);
  await rejectedWrite(store.recordTransactions({ date: '2026-11-15', request_id: 'unsafe-total-0001', transactions: [lunch] }));
  assert.equal(await readFile(vault.path('2026-11-15'), 'utf8'), before);
});

test('legacy reads are byte-preserving; first update persists revision one and stale updates refuse', async t => {
  const vault = await fixture(t);
  const legacy = { ...lunch, arbitrary: { keep: 'legacy custom field' } };
  await vault.writeDay('2026-11-15', [legacy], preservedSections);
  const store = storeFor(vault), before = await readFile(vault.path('2026-11-15'), 'utf8');
  const record = (await store.getRecords({ date: '2026-11-15' })).records[0]!;
  assert.equal(record.revision, 0);
  assert(record.id.startsWith('legacy_'));
  assert.equal(await readFile(vault.path('2026-11-15'), 'utf8'), before);
  const update = { date: record.date, request_id: 'legacy-update-0001', transaction_id: record.id, expected_revision: 0, changes: { amount: '19.30', detail: 'Corrected synthetic lunch' } };
  const updated = await store.updateTransaction(update);
  assert.equal(updated.records[0]!.revision, 1);
  assert.equal(updated.records[0]!.amount_minor, 1930);
  const after = await vault.readDay(record.date);
  assert.deepEqual(after.food, preservedSections.food);
  assert.deepEqual((after.finance as Array<Record<string, unknown>>)[0]!.arbitrary, legacy.arbitrary);
  const bytes = await readFile(vault.path(record.date), 'utf8');
  await rejectedWrite(store.updateTransaction({ ...update, request_id: 'legacy-update-stale', changes: { amount: '20.00' } }));
  assert.equal(await readFile(vault.path(record.date), 'utf8'), bytes);
  const replay = await storeFor(vault).updateTransaction(update);
  assert.equal(replay.replayed, true);
  assert.equal(replay.records[0]!.revision, 1);
});

test('new writes enforce fixed expense categories, original evidence and income provenance', async t => {
  const vault = await fixture(t), store = storeFor(vault);
  const invalid = [
    { ...lunch, category: 'Food' },
    { ...lunch, category: '' },
    { ...lunch, raw_data: '' },
    { ...lunch, raw_data: '   ' },
    { ...lunch, type: 'income' as const, source: '' },
  ];
  for (const [index, entry] of invalid.entries()) await rejectedWrite(store.recordTransactions({ date: '2026-11-15', request_id: `required-fields-${index}`, transactions: [entry] }));
  assert.equal((await store.getRecords({ date: '2026-11-15' })).total, 0);
  const valid = await store.recordTransactions({ date: '2026-11-15', request_id: 'required-fields-valid', transactions: [lunch, { ...lunch, type: 'income', source: 'Scholarship' }] });
  assert.equal(valid.records.length, 2);
});

test('amount-only legacy corrections stay editable while affected fields and real type changes validate the final transaction', async t => {
  const vault = await fixture(t), store = storeFor(vault);
  const legacyExpense = { ...lunch, category: 'Food', raw_data: '', source: '' };
  const legacyIncome = { ...lunch, type: 'income', category: 'Legacy funding', raw_data: '', source: '' };
  await vault.writeDay('2026-11-15', [legacyExpense, legacyIncome], preservedSections);
  const records = (await store.getRecords({ date: '2026-11-15' })).records;
  let sequence = 0;
  const update = (record: typeof records[number], changes: Partial<TransactionInput>) => store.updateTransaction({
    date: record.date, transaction_id: record.id, expected_revision: record.revision,
    request_id: `affected-fields-${++sequence}`, changes,
  });
  const expense = (await update(records[0]!, { amount: '19.30' })).records[0]!;
  const income = (await update(records[1]!, { amount: '25.00' })).records[0]!;
  assert.equal(expense.category, 'Food');
  assert.equal(income.source, '');
  const before = await readFile(vault.path('2026-11-15'), 'utf8');
  await rejectedWrite(update(expense, { category: 'Food' }));
  await rejectedWrite(update(expense, { raw_data: '' }));
  await rejectedWrite(update(income, { source: '' }));
  await rejectedWrite(update(expense, { type: 'income', raw_data: 'A refund correction.' }));
  await rejectedWrite(update(income, { type: 'expense', raw_data: 'A purchase correction.' }));
  assert.equal(await readFile(vault.path('2026-11-15'), 'utf8'), before);
  const corrected = await update(expense, { type: 'income', source: 'Refund', raw_data: 'Refund for the earlier synthetic lunch.' });
  assert.equal(corrected.records[0]!.type, 'income');
  assert.equal(corrected.records[0]!.source, 'Refund');
  const newExpense = await update(income, { type: 'expense', category: '餐饮', raw_data: 'Purchase corrected from an old income entry.' });
  assert.equal(newExpense.records[0]!.category, '餐饮');
  assert.deepEqual((await vault.readDay('2026-11-15')).food, preservedSections.food);
});

test('cross-day update moves one identity, preserves both documents, and replay never duplicates', async t => {
  const vault = await fixture(t);
  await vault.writeDay('2026-11-15', [], preservedSections);
  await vault.writeDay('2026-11-16', [], { ...preservedSections, day_marker: 'destination' });
  const store = storeFor(vault);
  const inserted = (await store.recordTransactions({ date: '2026-11-15', request_id: 'move-create-0001', transactions: [lunch] })).records[0]!;
  const input = { date: inserted.date, request_id: 'move-change-0001', transaction_id: inserted.id, expected_revision: inserted.revision, new_date: '2026-11-16', changes: { amount: '22.00' } };
  const moved = await store.updateTransaction(input);
  assert.equal(moved.records[0]!.id, inserted.id);
  assert.equal(moved.records[0]!.date, '2026-11-16');
  assert.equal(moved.records[0]!.revision, inserted.revision + 1);
  assert.equal((await store.getRecords({ date: '2026-11-15' })).total, 0);
  assert.equal((await store.getRecords({ date: '2026-11-16' })).total, 1);
  assert.deepEqual((await vault.readDay('2026-11-15')).food, preservedSections.food);
  assert.equal((await vault.readDay('2026-11-16')).day_marker, 'destination');
  assert.equal((await storeFor(vault).updateTransaction(input)).replayed, true);
  assert.equal((await store.getRecords({ date: '2026-11-16' })).total, 1);
});

test('moving the first of three identical legacy purchases preserves later IDs and updates the original third purchase', async t => {
  const vault = await fixture(t), store = storeFor(vault);
  await vault.writeDay('2026-11-15', [structuredClone(lunch), structuredClone(lunch), structuredClone(lunch)], preservedSections);
  const original = (await store.getRecords({ date: '2026-11-15' })).records;
  assert.equal(new Set(original.map(record => record.id)).size, 3);
  assert(original.every(record => record.revision === 0));
  await store.updateTransaction({ date: '2026-11-15', request_id: 'legacy-shift-move-001', transaction_id: original[0]!.id, expected_revision: 0, new_date: '2026-11-16', changes: {} });
  const remaining = (await store.getRecords({ date: '2026-11-15' })).records;
  assert.deepEqual(remaining.map(record => record.id), [original[1]!.id, original[2]!.id]);
  assert.deepEqual(remaining.map(record => record.revision), [0, 0]);
  const update = await store.updateTransaction({ date: '2026-11-15', request_id: 'legacy-shift-edit-001', transaction_id: original[2]!.id, expected_revision: 0, changes: { amount: '99.00' } });
  assert.equal(update.records[0]!.id, original[2]!.id);
  assert.equal(update.records[0]!.revision, 1);
  const after = (await store.getRecords({ date: '2026-11-15' })).records;
  assert.deepEqual(after.map(record => [record.id, record.amount_minor]), [[original[1]!.id, 1820], [original[2]!.id, 9900]]);
  assert.equal((await store.getRecords({ date: '2026-11-16' })).records[0]!.id, original[0]!.id);
  assert.deepEqual((await vault.readDay('2026-11-15')).food, preservedSections.food);
});

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
async function pendingMove(t: Parameters<typeof fixture>[0]) {
  const vault = await fixture(t);
  await vault.writeDay('2026-11-15', [], preservedSections);
  await vault.writeDay('2026-11-16', [{ ...lunch, amount: '3.00', detail: 'Unrelated destination purchase' }], preservedSections);
  const store = storeFor(vault);
  const record = (await store.recordTransactions({ date: '2026-11-15', request_id: 'recovery-record-0001', transactions: [lunch] })).records[0]!;
  const paths = [vault.path('2026-11-15'), vault.path('2026-11-16')];
  const before = await Promise.all(paths.map(path => readFile(path, 'utf8')));
  const move = { date: record.date, transaction_id: record.id, expected_revision: record.revision, new_date: '2026-11-16', request_id: 'recovery-move-0001', changes: { amount: '22.00' } };
  await store.updateTransaction(move);
  const after = await Promise.all(paths.map(path => readFile(path, 'utf8')));
  const journal = { version: 1, changes: paths.map((path, index) => ({
    path: relative(vault.recordsRoot, path).replaceAll('\\', '/'),
    beforeHash: digest(before[index]!), afterHash: digest(after[index]!), after: after[index]!,
  })) };
  const journalPath = join(vault.recordsRoot, '.wealth-mcp-journal');
  return { vault, store, record, paths, before, after, move, journal, journalPath };
}

for (const completed of [0, 1, 2]) {
  test(`a cross-day WAL recovers after ${completed} of two renames, once only and with replay receipts intact`, async t => {
    const pending = await pendingMove(t);
    for (let index = 0; index < 2; index++) await writeFile(pending.paths[index]!, index < completed ? pending.after[index]! : pending.before[index]!, 'utf8');
    const journalBytes = JSON.stringify(pending.journal);
    await writeFile(pending.journalPath, journalBytes, 'utf8');
    const reopened = storeFor(pending.vault);
    const bytesBeforeRead = await Promise.all(pending.paths.map(path => readFile(path, 'utf8')));
    for (const read of [() => reopened.context(), () => reopened.getRecords(), () => reopened.getSummary()]) {
      await assert.rejects(read(), (error: unknown) => error instanceof WealthStoreError && error.code === 'RECOVERY_REQUIRED' && /same request_id/.test(error.message));
      assert.deepEqual(await Promise.all(pending.paths.map(path => readFile(path, 'utf8'))), bytesBeforeRead);
      assert.equal(await readFile(pending.journalPath, 'utf8'), journalBytes);
    }
    assert.equal((await reopened.updateTransaction(pending.move)).replayed, true);
    const result = await reopened.getRecords({ start_date: '2026-11-15', end_date: '2026-11-16' });
    assert.equal(result.records.filter(record => record.id === pending.record.id).length, 1);
    const moved = result.records.find(record => record.id === pending.record.id)!;
    assert.equal(moved.date, '2026-11-16');
    assert.equal(moved.revision, pending.record.revision + 1);
    assert.deepEqual(await Promise.all(pending.paths.map(path => readFile(path, 'utf8'))), pending.after);
    await assert.rejects(readFile(pending.journalPath), { code: 'ENOENT' });
    assert.equal((await reopened.updateTransaction(pending.move)).replayed, true);
    assert.deepEqual((await pending.vault.readDay('2026-11-16')).food, preservedSections.food);
    assert.equal((await reopened.getRecords({ date: '2026-11-16' })).total, 2);
  });
}

test('WAL conflict preflight preserves both sides and the journal instead of overwriting an external edit', async t => {
  const pending = await pendingMove(t);
  const edited = JSON.stringify({ ...JSON.parse(pending.before[1]!), external_edit: 'Keep this edit' });
  await writeFile(pending.paths[0]!, pending.before[0]!, 'utf8');
  await writeFile(pending.paths[1]!, edited, 'utf8');
  const journalBytes = JSON.stringify(pending.journal);
  await writeFile(pending.journalPath, journalBytes, 'utf8');
  await assert.rejects(storeFor(pending.vault).getRecords(), (error: unknown) => error instanceof WealthStoreError && error.code === 'RECOVERY_REQUIRED');
  await assert.rejects(storeFor(pending.vault).updateTransaction(pending.move), (error: unknown) => error instanceof WealthStoreError && error.code === 'RECOVERY_CONFLICT');
  assert.equal(await readFile(pending.paths[0]!, 'utf8'), pending.before[0]);
  assert.equal(await readFile(pending.paths[1]!, 'utf8'), edited);
  assert.equal(await readFile(pending.journalPath, 'utf8'), journalBytes);
});

test('WAL path traversal is refused before any pending change is replayed', async t => {
  const pending = await pendingMove(t);
  for (let index = 0; index < 2; index++) await writeFile(pending.paths[index]!, pending.before[index]!, 'utf8');
  pending.journal.changes[1]!.path = '../2026-11-16.json';
  await writeFile(pending.journalPath, JSON.stringify(pending.journal), 'utf8');
  await assert.rejects(storeFor(pending.vault).getRecords(), (error: unknown) => error instanceof WealthStoreError && error.code === 'RECOVERY_REQUIRED');
  await rejectedWrite(storeFor(pending.vault).updateTransaction(pending.move));
  assert.deepEqual(await Promise.all(pending.paths.map(path => readFile(path, 'utf8'))), pending.before);
});

test('duplicate date refuses writes without choosing one document or changing either', async t => {
  const vault = await fixture(t);
  const first = await vault.writeDay('2026-11-15', [lunch]);
  const duplicate = join(vault.recordsRoot, 'duplicate/2026-11-15.json');
  await mkdir(dirname(duplicate), { recursive: true });
  await writeFile(duplicate, JSON.stringify(first.body), 'utf8');
  const before = await Promise.all([readFile(first.path, 'utf8'), readFile(duplicate, 'utf8')]);
  await rejectedWrite(storeFor(vault).recordTransactions({ date: '2026-11-15', request_id: 'duplicate-date-001', transactions: [lunch] }));
  assert.deepEqual(await Promise.all([readFile(first.path, 'utf8'), readFile(duplicate, 'utf8')]), before);
  assert((await storeFor(vault).getRecords()).issues.length > 0);
});

for (const [name, raw] of [['corrupt JSON', '{broken'], ['unsupported schema', JSON.stringify({ schema_version: '2', date: '2026-11-15', finance: [] })]] as const) {
  test(`${name} refuses writes and remains unchanged`, async t => {
    const vault = await fixture(t);
    const path = vault.path('2026-11-15');
    await mkdir(dirname(path), { recursive: true }); await writeFile(path, raw, 'utf8');
    await rejectedWrite(storeFor(vault).recordTransactions({ date: '2026-11-15', request_id: 'bad-file-write-001', transactions: [lunch] }));
    assert.equal(await readFile(path, 'utf8'), raw);
    assert((await storeFor(vault).getRecords()).issues.length > 0);
  });
}

test('invalid dates and traversal through saved settings cannot create records outside the root', async t => {
  const vault = await fixture(t), store = storeFor(vault);
  for (const date of ['2026-02-30', '2025-02-29', '2026/11/15', '../escape', '2026-13-01']) await rejectedWrite(store.recordTransactions({ date, request_id: 'invalid-date-0001', transactions: [lunch] }));
  await vault.setSettings({ wealthRecordsFolder: '../outside' });
  await rejectedWrite(store.recordTransactions({ date: '2026-11-15', request_id: 'traversal-folder-001', transactions: [lunch] }));
  await vault.setSettings({ wealthRecordsFolder: vault.directory });
  await rejectedWrite(store.recordTransactions({ date: '2026-11-15', request_id: 'absolute-folder-001', transactions: [lunch] }));
});

test('a records-root directory symlink cannot redirect writes outside the vault', async t => {
  const vault = await fixture(t), outside = join(vault.directory, 'outside');
  await mkdir(outside);
  await rmdir(vault.recordsRoot);
  await symlink(outside, vault.recordsRoot, process.platform === 'win32' ? 'junction' : 'dir');
  await rejectedWrite(storeFor(vault).recordTransactions({ date: '2026-11-15', request_id: 'symlink-root-0001', transactions: [lunch] }));
});

test('future records are excluded by default and included only on request; leap days are valid', async t => {
  const vault = await fixture(t);
  await vault.writeDay('2024-02-29', [{ ...lunch, amount: '1.00' }]);
  await vault.writeDay('2099-01-01', [{ ...lunch, amount: '999.00' }]);
  const store = storeFor(vault);
  assert.equal((await store.getRecords()).total, 1);
  assert.equal((await store.getRecords({ include_future: true })).total, 2);
  assert.equal((await store.getSummary({ start_date: '2024-02-29', end_date: '2099-01-01' })).expense_minor, 100);
  assert.equal((await store.getSummary({ start_date: '2024-02-29', end_date: '2099-01-01', include_future: true })).expense_minor, 100000);
});

test('default local date handles a UTC-midnight boundary in two time zones', async t => {
  const vault = await fixture(t), prior = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Shanghai';
    assert.equal((await new WealthStore({ vaultPath: vault.vaultPath, now: () => new Date('2026-12-31T16:30:00Z') }).context()).today, '2027-01-01');
    process.env.TZ = 'America/Los_Angeles';
    assert.equal((await new WealthStore({ vaultPath: vault.vaultPath, now: () => new Date('2026-12-31T16:30:00Z') }).context()).today, '2026-12-31');
  } finally { if (prior === undefined) delete process.env.TZ; else process.env.TZ = prior; }
});

test('stable evaluation fixtures paginate and reconcile exact summary totals including empty recorded days', async t => {
  const vault = await fixture(t); await seedEvaluation(vault);
  const store = storeFor(vault);
  let offset = 0;
  const ids = new Set<string>();
  do {
    const page = await store.getRecords({ start_date: '2025-12-30', end_date: '2026-01-10', limit: 2, offset });
    assert(page.records.length <= 2);
    for (const record of page.records) { assert(!ids.has(record.id)); ids.add(record.id); }
    offset = page.next_offset ?? -1;
  } while (offset >= 0);
  assert.equal(ids.size, 14);
  const summary = await store.getSummary({ start_date: '2026-01-01', end_date: '2026-01-05' });
  assert.equal(summary.income_minor, 21000);
  assert.equal(summary.expense_minor, 161000);
  assert.equal(summary.net_minor, -140000);
  assert.equal(summary.transaction_count, 6);
  assert.equal(summary.recorded_days, 3);
  assert.equal(summary.calendar_days, 5);
  assert.equal(summary.missing_days, 2);
});
