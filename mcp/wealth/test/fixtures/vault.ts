import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestContext } from 'node:test';

let packageDirectory = dirname(fileURLToPath(import.meta.url));
while (!existsSync(join(packageDirectory, 'package.json'))) {
  const parent = dirname(packageDirectory);
  if (parent === packageDirectory) throw new Error('Cannot find the Wealth MCP package.');
  packageDirectory = parent;
}
export const packageRoot = packageDirectory;
const scratchRoot = resolve(process.env.WEALTH_MCP_TEST_TMPDIR ?? join(tmpdir(), 'personal-rpg-wealth-mcp-tests'));
export const fixedNow = () => new Date('2026-11-18T04:00:00Z');

export async function fixture(t: TestContext, settings: Record<string, unknown> = {}) {
  await mkdir(scratchRoot, { recursive: true });
  const directory = await mkdtemp(join(scratchRoot, 'case-'));
  const vaultPath = join(directory, 'vault');
  const configPath = join(vaultPath, '.obsidian/plugins/personal-rpg-panel/data.json');
  const recordsRoot = join(vaultPath, 'Ledger/wealth');
  const config = { dataFolder: 'Ledger', wealthRecordsFolder: '', ...settings };
  await mkdir(dirname(configPath), { recursive: true });
  await mkdir(recordsRoot, { recursive: true });
  await writeFile(configPath, JSON.stringify(config), 'utf8');
  t.after(async () => {
    const part = relative(scratchRoot, resolve(directory));
    if (!part || isAbsolute(part) || part === '..' || part.startsWith('..\\') || part.startsWith('../')) throw new Error('Refusing cleanup outside owned test scratch root.');
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return {
    directory, vaultPath, configPath, recordsRoot, config,
    async setSettings(patch: Record<string, unknown>) {
      Object.assign(config, patch);
      await writeFile(configPath, JSON.stringify(config), 'utf8');
    },
    path(date: string) { return join(recordsRoot, date.slice(0, 4), date.slice(5, 7), `${date}.json`); },
    async writeDay(date: string, finance: unknown[] = [], extra: Record<string, unknown> = {}) {
      const path = this.path(date);
      await mkdir(dirname(path), { recursive: true });
      const body = { schema_version: '1.2', date, finance, ...extra };
      await writeFile(path, JSON.stringify(body, null, 2) + '\n', 'utf8');
      return { path, body };
    },
    async readDay(date: string) { return JSON.parse(await readFile(this.path(date), 'utf8')) as Record<string, unknown>; },
  };
}

export const lunch = { type: 'expense' as const, amount: '18.20', category: '餐饮', detail: 'Lunch', source: 'Manual test', raw_data: 'Synthetic lunch costs CNY 18.20.' };
export const preservedSections = {
  food: [{ place: 'Fixture cafeteria', items: [{ name: 'Noodles', amount: 1, unit: 'bowl', calories_kcal: 500, macros_g: { carbs: 80, protein: 15, fat: 12 } }], raw_data: 'Synthetic noodles, one bowl.' }],
  diary: { text: 'Handwritten synthetic fixture; no real personal data.', mood: 4 },
  custom_extension: { keep: true, nested: [1, { text: 'Preserve unknown keys and UTF-8: 测试' }] },
};

export async function seedEvaluation(vault: Awaited<ReturnType<typeof fixture>>) {
  const entry = (type: 'income' | 'expense', amount: string, category: string, detail: string) => ({ type, amount, category, detail, source: 'Synthetic evaluation', raw_data: `Synthetic ${detail}: CNY ${amount}.` });
  const samples: Array<[string, unknown[]]> = [
    ['2024-02-28', [entry('income', '100.00', 'Gift', 'Gift'), entry('expense', '10.10', 'Food', 'Breakfast')]],
    ['2024-02-29', [entry('expense', '20.20', 'Food', 'Lunch')]],
    ['2024-03-01', [entry('expense', '30.30', 'Transport', 'Train')]],
    ['2025-12-30', [entry('expense', '22.00', 'Food', 'Coffee'), entry('expense', '40.00', 'Transport', 'Train'), entry('income', '1000.00', 'Salary', 'Salary')]],
    ['2025-12-31', [entry('expense', '22.00', 'Food', 'Coffee'), entry('expense', '96.00', 'Software', 'IDE subscription'), entry('income', '35.55', 'Refund', 'Refund')]],
    ['2026-01-01', [entry('expense', '80.00', 'Food', 'Groceries'), entry('expense', '22.00', 'Food', 'Coffee'), entry('income', '200.00', 'Bonus', 'Bonus')]],
    ['2026-01-03', [entry('expense', '1500.00', 'Equipment', 'Keyboard'), entry('expense', '8.00', 'Transport', 'Bus'), entry('income', '10.00', 'Refund', 'Refund')]],
    ['2026-01-05', []],
    ['2026-01-10', [entry('expense', '200.00', 'Food', 'Restaurant'), entry('expense', '12.00', 'Software', 'Cloud storage')]],
  ];
  for (const [date, finance] of samples) await vault.writeDay(date, finance, preservedSections);
}
