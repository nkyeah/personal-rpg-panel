import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

await esbuild.build({
  entryPoints: ['src/wealthFire.ts'], bundle: true, format: 'esm', platform: 'node',
  outfile: '.tmp-resolution/wealth-fire.mjs',
});
const { wealthFireSummary, normalizeWealthFireSettings } = await import(pathToFileURL(resolve('.tmp-resolution/wealth-fire.mjs')));
const defaults = { withdrawalRate: 3.5, investableAssets: '', cashReserve: '', essentialMonthly: '', savingsMonth: '' };
const day = (date, income, expense) => ({ date, path: `${date}.json`, income, expense, transactions: [] });
const settings = patch => ({ ...defaults, ...patch });
const close = (actual, expected, message) => assert(Math.abs(actual - expected) < 1e-8, message ?? `${actual} must equal ${expected}`);
let passed = 0;
function check(name, run) { run(); passed++; console.log(`PASS FIRE ${name}`); }

check('settings defaults and independent snapshots', () => {
  for (const value of [undefined, null, {}, [], 'invalid']) assert.deepEqual(normalizeWealthFireSettings(value), defaults);
  const first = normalizeWealthFireSettings(); first.investableAssets = '1';
  assert.deepEqual(normalizeWealthFireSettings(), defaults);
});

check('rounded displayed daily spending times exactly 356', () => {
  const result = wealthFireSummary([day('2026-11-10', 0, 4)], '2026-11-12', 42000000);
  assert.equal(result.annualDays, 356);
  assert.equal(result.averageDailyMinor, 1); // 4/3 cents rounds to the existing displayed daily average.
  assert.equal(result.annualSpendingMinor, 356);
  assert.notEqual(result.annualSpendingMinor, Math.round(4 / 3 * 356));
  assert.notEqual(result.annualSpendingMinor, result.averageDailyMinor * 365);
  assert.equal(result.derivedMonthlyMinor, 30);
  assert.equal(result.essentialMonthlyMinor, 30);
  assert.equal(result.investableMinor, 42000000);
  assert.equal(result.cashMinor, 42000000);
  assert.equal(result.investableSource, 'account');
  assert.equal(result.cashSource, 'account');
  assert.equal(result.essentialsSource, 'average');
  assert(Math.abs(result.targetMinor - 356 / .035) <= .5, 'target is expressed in minor currency units');
  close(result.progressPercent, 42000000 / result.targetMinor * 100);
  close(result.runwayMonths, 42000000 / 30);
});

const monthly = [
  day('2026-10-31', 200000, 30000),
  day('2026-11-01', 100000, 10000),
  day('2026-11-10', 0, 30000),
  day('2026-11-13', 900000, 90000),
];
check('current-month savings exclude future records and count missing days as zero', () => {
  const result = wealthFireSummary(monthly, '2026-11-12', 42000000);
  assert.equal(result.savingsMonth, '2026-11');
  assert.equal(result.incomeMinor, 100000);
  assert.equal(result.expenseMinor, 40000);
  assert.equal(result.surplusMinor, 60000);
  assert.equal(result.savingsRatePercent, 60);
  assert.equal(result.recordedDays, 2);
  assert.equal(result.calendarDays, 12);
  assert.equal(result.averageDailyMinor, Math.round(70000 / 13));
  assert.equal(result.annualSpendingMinor, Math.round(70000 / 13) * 356);
});

check('a selected complete month uses that month only', () => {
  const result = wealthFireSummary(monthly, '2026-11-12', 42000000, settings({ savingsMonth: '2026-10' }));
  assert.equal(result.savingsMonth, '2026-10');
  assert.equal(result.incomeMinor, 200000);
  assert.equal(result.expenseMinor, 30000);
  assert.equal(result.surplusMinor, 170000);
  assert.equal(result.savingsRatePercent, 85);
  assert.equal(result.recordedDays, 1);
  assert.equal(result.calendarDays, 31);
  const leap = wealthFireSummary([day('2024-02-29', 100, 20)], '2026-11-12', 0, settings({ savingsMonth: '2024-02' }));
  assert.equal(leap.calendarDays, 29);
  assert.equal(leap.savingsRatePercent, 80);
  const future = wealthFireSummary(monthly, '2026-11-12', 0, settings({ savingsMonth: '2026-12' }));
  assert.equal(future.savingsMonth, '2026-11', 'future persisted selection falls back to the current month');
});

check('advancing the date includes newly elapsed records and rolls the default savings month', () => {
  const result = wealthFireSummary(monthly, '2026-11-13', 42000000);
  assert.equal(result.incomeMinor, 1000000);
  assert.equal(result.expenseMinor, 130000);
  assert.equal(result.recordedDays, 3);
  assert.equal(result.calendarDays, 13);
  const december = wealthFireSummary(monthly, '2026-12-01', 42000000);
  assert.equal(december.savingsMonth, '2026-12');
  assert.equal(december.incomeMinor, 0);
  assert.equal(december.expenseMinor, 0);
  assert.equal(december.savingsRatePercent, null);
  assert.equal(december.calendarDays, 1);
});

check('manual net assets and cash remain separate and empty values restore automatic values', () => {
  const manual = wealthFireSummary(monthly, '2026-11-12', 42000000, settings({ investableAssets: '-123.45', cashReserve: '900.01', essentialMonthly: '300' }));
  assert.equal(manual.investableMinor, -12345);
  assert.equal(manual.cashMinor, 90001);
  assert.equal(manual.essentialMonthlyMinor, 30000);
  assert.equal(manual.investableSource, 'manual');
  assert.equal(manual.cashSource, 'manual');
  assert.equal(manual.essentialsSource, 'manual');
  assert(manual.progressPercent < 0);
  close(manual.runwayMonths, 90001 / 30000);
  const auto = wealthFireSummary(monthly, '2026-11-12', 42000000, settings({ investableAssets: '', cashReserve: '', essentialMonthly: '' }));
  assert.equal(auto.investableMinor, 42000000);
  assert.equal(auto.cashMinor, 42000000);
  assert.equal(auto.essentialMonthlyMinor, auto.derivedMonthlyMinor);
});

check('explicit zero overrides survive and zero essentials avoid division by zero', () => {
  const result = wealthFireSummary(monthly, '2026-11-12', 42000000, settings({ investableAssets: '0', cashReserve: '0', essentialMonthly: '0' }));
  assert.equal(result.investableMinor, 0);
  assert.equal(result.cashMinor, 0);
  assert.equal(result.essentialMonthlyMinor, 0);
  assert.equal(result.progressPercent, 0);
  assert.equal(result.runwayMonths, null);
  assert.equal(result.investableSource, 'manual');
  assert.equal(result.cashSource, 'manual');
  assert.equal(result.essentialsSource, 'manual');
  assert.equal(wealthFireSummary(monthly, '2026-11-12', 42000000, settings({ cashReserve: '0', essentialMonthly: '1' })).runwayMonths, 0);
});

check('negative account balance preserves debt but never derives negative cash', () => {
  const result = wealthFireSummary(monthly, '2026-11-12', -12000);
  assert.equal(result.investableMinor, -12000);
  assert.equal(result.cashMinor, 0);
  assert.equal(result.runwayMonths, 0);
  assert(result.progressPercent < 0);
});

check('missing records and unavailable account balance use meaningful nulls', () => {
  const noData = wealthFireSummary([], '2026-11-12', null);
  for (const key of ['averageDailyMinor', 'annualSpendingMinor', 'derivedMonthlyMinor', 'targetMinor', 'investableMinor', 'progressPercent', 'cashMinor', 'essentialMonthlyMinor', 'runwayMonths', 'savingsRatePercent']) assert.equal(noData[key], null, key);
  assert.equal(noData.incomeMinor, 0);
  assert.equal(noData.expenseMinor, 0);
  assert.equal(noData.recordedDays, 0);
  assert.equal(noData.calendarDays, 12);
  const future = wealthFireSummary([day('2026-11-13', 100, 100)], '2026-11-12', null);
  assert.equal(future.averageDailyMinor, null);
  assert.equal(future.recordedDays, 0);
  const knownBalance = wealthFireSummary([], '2026-11-12', 10000);
  assert.equal(knownBalance.investableMinor, 10000);
  assert.equal(knownBalance.cashMinor, 10000);
  assert.equal(knownBalance.targetMinor, null);
});

check('zero income, overspending and zero historical spending stay finite', () => {
  const zeroIncome = wealthFireSummary([day('2026-11-12', 0, 100)], '2026-11-12', 0);
  assert.equal(zeroIncome.savingsRatePercent, null);
  assert.equal(zeroIncome.surplusMinor, -100);
  const deficit = wealthFireSummary([day('2026-11-12', 100, 150)], '2026-11-12', 0);
  assert.equal(deficit.savingsRatePercent, -50);
  const zeroSpending = wealthFireSummary([day('2026-11-12', 100, 0)], '2026-11-12', 10000);
  assert.equal(zeroSpending.averageDailyMinor, 0);
  assert.equal(zeroSpending.annualSpendingMinor, 0);
  assert.equal(zeroSpending.savingsRatePercent, 100);
  for (const summary of [zeroIncome, deficit, zeroSpending]) for (const value of Object.values(summary)) if (typeof value === 'number') assert(Number.isFinite(value));
});

check('withdrawal alternatives change the target without changing observed spending', () => {
  const input = [day('2026-11-12', 100000, 10000)];
  const results = [3, 3.5, 4].map(withdrawalRate => wealthFireSummary(input, '2026-11-12', 42000000, settings({ withdrawalRate })));
  assert(results[0].targetMinor > results[1].targetMinor && results[1].targetMinor > results[2].targetMinor);
  for (const result of results) {
    assert.equal(result.annualSpendingMinor, 3560000);
    assert(Math.abs(result.targetMinor - 3560000 / (result.withdrawalRate / 100)) <= .5);
  }
  for (const withdrawalRate of [.1, 2.75, 10]) assert.equal(normalizeWealthFireSettings(settings({ withdrawalRate }), true).withdrawalRate, withdrawalRate);
});

check('invalid persisted values fall back while strict saves reject instead of erasing input', () => {
  for (const [key, values] of [
    ['withdrawalRate', [0, .09, 10.01, -1, NaN, Infinity, 'oops']],
    ['investableAssets', ['1e3', '1.234', 'abc', {}, Infinity]],
    ['cashReserve', ['-1', '1e3', '1.234', 'abc', {}]],
    ['essentialMonthly', ['-1', '1e3', '1.234', 'abc', {}]],
    ['savingsMonth', ['2026-00', '2026-13', '2026-11-12', 'not-a-month']],
  ]) for (const value of values) {
    const input = settings({ [key]: value });
    assert.equal(normalizeWealthFireSettings(input)[key], defaults[key], `${key}: invalid storage must fall back`);
    assert.throws(() => normalizeWealthFireSettings(input, true), `${key}: invalid save must fail`);
  }
  assert.deepEqual(normalizeWealthFireSettings(settings({ investableAssets: '-1.25', cashReserve: '0', essentialMonthly: '0', savingsMonth: '2026-02' }), true), settings({ investableAssets: '-1.25', cashReserve: '0', essentialMonthly: '0', savingsMonth: '2026-02' }));
});

check('summary does not mutate financial records or caller settings', () => {
  const data = structuredClone(monthly), originalData = structuredClone(data);
  const options = settings({ cashReserve: '100.50' }), originalOptions = structuredClone(options);
  wealthFireSummary(data, '2026-11-12', 10000, options);
  assert.deepEqual(data, originalData);
  assert.deepEqual(options, originalOptions);
});

globalThis.window = globalThis;
let modelCalls = 0;
globalThis.__rpgRequest = () => { modelCalls++; throw new Error('FIRE tests must not call a model'); };
await esbuild.build({
  entryPoints: ['src/main.ts'], bundle: true, format: 'esm', platform: 'node',
  loader: { '.png': 'dataurl' }, outfile: '.tmp-resolution/wealth-fire-plugin.mjs',
  alias: { obsidian: resolve('scripts/obsidian-test-adapter.mjs') },
});
const { default: PanelPlugin } = await import(pathToFileURL(resolve('.tmp-resolution/wealth-fire-plugin.mjs')));
const app = { workspace: { onLayoutReady() {}, getLeavesOfType: () => [] }, vault: { on: () => ({}) } };
const plugin = new PanelPlugin(app);
await plugin.onload();
const first = settings({ investableAssets: '100.25', cashReserve: '50', withdrawalRate: 3 });
const second = settings({ investableAssets: '-20.10', cashReserve: '0', essentialMonthly: '1.25', withdrawalRate: 4 });
await Promise.all([
  plugin.getWealthService().saveFireSettings(first),
  plugin.getWealthService().saveViewState({ assetInterval: 'year', cashFlowInterval: 'week' }),
  plugin.getWealthService().saveFireSettings(second),
]);
assert.deepEqual(plugin.saved.wealthFireSettings, second);
assert.equal(plugin.saved.wealthViewState.assetInterval, 'year');
assert.equal(plugin.saved.wealthViewState.cashFlowInterval, 'week');
passed++; console.log('PASS FIRE actual plugin queued saves preserve concurrent wealth view preferences and the final plan');

const priorSettings = structuredClone(plugin.settings.wealthFireSettings);
const priorSaved = structuredClone(plugin.saved);
plugin.failSave = true;
await assert.rejects(plugin.getWealthService().saveFireSettings(first), /Simulated settings failure/);
assert.deepEqual(plugin.settings.wealthFireSettings, priorSettings);
assert.deepEqual(plugin.saved, priorSaved);
plugin.failSave = false;
await assert.rejects(plugin.getWealthService().saveFireSettings(settings({ cashReserve: '-1' })));
assert.deepEqual(plugin.settings.wealthFireSettings, priorSettings);
await plugin.getWealthService().saveFireSettings(first);
assert.deepEqual(plugin.saved.wealthFireSettings, first);
assert.equal(plugin.saved.wealthViewState.assetInterval, 'year');
const reopened = new PanelPlugin(app);
reopened.saved = structuredClone(plugin.saved);
await reopened.loadSettings();
assert.deepEqual(reopened.settings.wealthFireSettings, first);
assert.equal(reopened.settings.wealthViewState.cashFlowInterval, 'week');
assert.equal(modelCalls, 0);
plugin.onunload();
passed++; console.log('PASS FIRE actual plugin persistence rolls back failed/invalid writes, retries, reopens and makes zero model calls');

console.log(`PASS ${passed} FIRE financial, validation and persistence regression groups; local fixtures only, zero model calls`);
