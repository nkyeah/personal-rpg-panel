import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import test from 'node:test';
import type { FinanceRecord, RecordsResult, SummaryResult, WealthContext } from '../src/types.js';
import { connectMcp } from './fixtures/client.js';
import { fixture, seedEvaluation } from './fixtures/vault.js';

async function snapshot(root: string) {
  const result: Record<string, string> = {};
  const visit = async (folder: string) => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) result[relative(root, path)] = createHash('sha256').update(await readFile(path)).digest('hex');
    }
  };
  await visit(root);
  return result;
}

test('all ten independent read-only evaluation answers are verified through the actual SDK and never modify fixture files', { timeout: 120_000 }, async t => {
  const vault = await fixture(t); await seedEvaluation(vault);
  const before = await snapshot(vault.vaultPath);
  const connection = await connectMcp(vault.vaultPath);
  let calls = 0;
  try {
    const context = await connection.call<WealthContext>('wealth_get_context'); calls++;
    assert.equal(context.records_folder, 'Ledger/wealth');
    const summary = async (start_date: string, end_date: string) => {
      calls++; return connection.call<SummaryResult>('wealth_get_summary', { start_date, end_date });
    };
    const records = async (start_date: string, end_date: string) => {
      const values: FinanceRecord[] = [];
      let offset: number | null = 0;
      do {
        calls++;
        const result: RecordsResult = await connection.call<RecordsResult>('wealth_get_records', { start_date, end_date, limit: 2, offset });
        assert(result.records.length <= 2);
        values.push(...result.records); offset = result.next_offset;
      } while (offset !== null);
      return values;
    };
    const net = (items: FinanceRecord[]) => items.reduce((total, item) => total + item.amount_minor * (item.type === 'income' ? 1 : -1), 0);
    const answers: string[] = [];

    const december = await records('2025-12-30', '2025-12-31');
    const decemberSummary = await summary('2025-12-30', '2025-12-31');
    assert.equal(net(december), decemberSummary.net_minor);
    answers.push((decemberSummary.net_minor / 100).toFixed(2));

    const firstFive = await summary('2026-01-01', '2026-01-05');
    const emptyRecordedDay = await summary('2026-01-05', '2026-01-05');
    assert.equal(emptyRecordedDay.recorded_days, 1);
    assert.equal((await records('2026-01-05', '2026-01-05')).length, 0);
    answers.push(String(firstFive.missing_days));

    const january = await records('2026-01-01', '2026-01-10');
    const januarySummary = await summary('2026-01-01', '2026-01-10');
    assert.equal(net(january), januarySummary.net_minor);
    answers.push((january.filter(item => item.type === 'expense' && item.category === 'Food').reduce((total, item) => total + item.amount_minor, 0) / 100).toFixed(2));

    const purchases = await records('2026-01-01', '2026-01-10');
    answers.push(purchases.filter(item => item.type === 'expense').sort((a, b) => b.amount_minor - a.amount_minor)[0]!.detail);

    const yearBoundary = await records('2025-12-30', '2026-01-01');
    assert.equal(yearBoundary.length, (await summary('2025-12-30', '2026-01-01')).transaction_count);
    answers.push(String(yearBoundary.filter(item => item.type === 'expense' && item.detail === 'Coffee' && item.amount_minor === 2200).length));

    const refunds = await records('2025-12-30', '2026-01-10');
    assert.equal(net(refunds), (await summary('2025-12-30', '2026-01-10')).net_minor);
    answers.push((refunds.filter(item => item.type === 'income' && item.category === 'Refund').reduce((total, item) => total + item.amount_minor, 0) / 100).toFixed(2));

    const leap = await summary('2024-02-28', '2024-03-01');
    assert.equal(leap.calendar_days, 3);
    assert.equal(net(await records('2024-02-28', '2024-03-01')), leap.net_minor);
    answers.push((leap.net_minor / 100).toFixed(2));

    const savings = await summary('2026-01-01', '2026-01-05');
    assert.equal(net(await records('2026-01-01', '2026-01-05')), savings.net_minor);
    answers.push((savings.net_minor / savings.income_minor * 100).toFixed(2));

    const daily = new Map<string, number>();
    for (const item of await records('2026-01-01', '2026-01-10')) daily.set(item.date, (daily.get(item.date) ?? 0) + item.amount_minor * (item.type === 'income' ? 1 : -1));
    const [worstDate, worstNet] = [...daily].sort((a, b) => a[1] - b[1])[0]!;
    assert.equal((await summary(worstDate, worstDate)).net_minor, worstNet);
    answers.push(worstDate);

    const combined = await records('2025-12-30', '2026-01-10');
    const totalExpense = (await summary('2025-12-30', '2025-12-31')).expense_minor + (await summary('2026-01-01', '2026-01-10')).expense_minor;
    const software = combined.filter(item => item.type === 'expense' && item.category === 'Software').reduce((total, item) => total + item.amount_minor, 0);
    answers.push((software / totalExpense * 100).toFixed(2));

    const xml = await readFile(new URL('./fixtures/evaluation.xml', import.meta.url), 'utf8');
    const expected = [...xml.matchAll(/<answer>([^<]+)<\/answer>/g)].map(match => match[1]);
    assert.equal(expected.length, 10);
    assert.deepEqual(answers, expected);
    assert.deepEqual(await snapshot(vault.vaultPath), before, 'Read-only question evaluation must not write daily records, IDs, or settings.');
    t.diagnostic(`Verified ten fixed-answer questions with ${calls} real read-only MCP calls; no model API was used.`);
  } finally { await connection.close(); }
});
