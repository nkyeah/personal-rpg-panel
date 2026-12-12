import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import { moneyMinor, parseWealthDay, validWealthDate, wealthSummary } from '../../../src/wealth.js';
import type { WealthDay } from '../../../src/wealth.js';
import { EXPENSE_CATEGORIES, WealthStoreError } from './types.js';
import type { FinanceRecord, MutationReceipt, RecordTransactionsInput, RecordsQuery, RecordsResult, StoreIssue, SummaryQuery, SummaryResult, UpdateTransactionInput, WealthContext, WealthStoreOptions } from './types.js';

const MAX_DAY_BYTES = 1024 * 1024;
const JOURNAL = '.wealth-mcp-journal';
const FIELDS = ['type', 'amount', 'category', 'detail', 'source', 'raw_data'] as const;
type JsonObject = Record<string, unknown>;
interface Context { vault: string; root: string; folder: string; exists: boolean; today: string; assertLock: () => void }
interface DailyFile { file: string; raw: string | null; data: JsonObject; parsed: WealthDay }
interface Change { path: string; beforeHash: string | null; afterHash: string; after: string }
interface Journal { version: 1; changes: Change[] }

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const slash = (value: string) => value.split(path.sep).join('/');
const object = (value: unknown): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value);
const code = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
function fail(name: string, message: string): never { throw new WealthStoreError(name, message); }
const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));
function date(value: unknown): string { if (!validWealthDate(value)) fail('INVALID_DATE', 'Dates must be real calendar dates formatted YYYY-MM-DD.'); return value; }
function text(value: unknown, field: string, maximum = 4000): string {
  if (typeof value !== 'string' || value.length > maximum) fail('INVALID_INPUT', `${field} must be text of at most ${maximum} characters.`);
  return value;
}
function requestId(value: unknown): string {
  const id = text(value, 'request_id', 200);
  if (!id.trim()) fail('INVALID_INPUT', 'request_id must be a nonempty identifier.');
  return id;
}
function relativeParts(value: string): string[] {
  if (!value || path.isAbsolute(value) || path.win32.isAbsolute(value) || /^[a-z]:/i.test(value) || /[\0-\x1f]/.test(value)) fail('UNSAFE_PATH', 'Paths must be relative to the vault.');
  const parts = value.replace(/\\/g, '/').split('/');
  if (parts.includes('..')) fail('UNSAFE_PATH', 'Parent-directory path segments are not allowed.');
  return parts.filter(part => part && part !== '.');
}
function within(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}
async function safePath(vault: string, candidate: string, links = new Set<string>()): Promise<void> {
  if (!within(vault, candidate)) fail('UNSAFE_PATH', 'Record paths must remain inside the vault.');
  let existing = candidate;
  for (;;) {
    try {
      if ((await fs.lstat(existing)).isSymbolicLink()) {
        if (links.has(existing)) fail('UNSAFE_PATH', 'Symbolic-link cycles are not supported.');
        links.add(existing);
        await safePath(vault, path.resolve(path.dirname(existing), await fs.readlink(existing)), links);
      }
      if (!within(vault, await fs.realpath(existing))) fail('UNSAFE_PATH', 'A symbolic link points outside the vault.');
      return;
    } catch (error) {
      if (code(error) !== 'ENOENT') throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      existing = parent;
    }
  }
}
function normalizedTransaction(value: unknown, partial = false): JsonObject {
  if (!object(value) || Object.keys(value).some(key => !(FIELDS as readonly string[]).includes(key))) fail('INVALID_TRANSACTION', 'Transactions contain only type, amount, category, detail, source and raw_data.');
  const output: JsonObject = {};
  if (!partial || Object.hasOwn(value, 'type')) {
    if (value.type !== 'income' && value.type !== 'expense') fail('INVALID_TRANSACTION', 'Transaction type must be income or expense.');
    output.type = value.type;
  }
  if (!partial || Object.hasOwn(value, 'amount')) {
    try { output.amount = moneyMinor(value.amount) / 100; }
    catch { fail('INVALID_AMOUNT', 'Amounts must be nonnegative CNY values with at most two decimals, within the supported range.'); }
  }
  for (const key of ['category', 'detail', 'source', 'raw_data'] as const) {
    if (!partial || Object.hasOwn(value, key)) output[key] = text(value[key] === undefined && !partial ? '' : value[key], key);
  }
  return output;
}
function validateWrittenFields(entry: JsonObject, changes?: JsonObject, previousType?: unknown): void {
  const typeChanged = changes === undefined || (Object.hasOwn(changes, 'type') && changes.type !== previousType);
  const touched = (field: string) => changes === undefined || Object.hasOwn(changes, field);
  if ((typeChanged || touched('raw_data')) && (typeof entry.raw_data !== 'string' || !entry.raw_data.trim())) {
    fail('RAW_DATA_REQUIRED', 'Supply nonempty raw_data from the original recording or correction.');
  }
  if (entry.type === 'expense' && (typeChanged || touched('category')) && !(EXPENSE_CATEGORIES as readonly unknown[]).includes(entry.category)) {
    fail('INVALID_CATEGORY', `Expense category must be one of: ${EXPENSE_CATEGORIES.join(', ')}.`);
  }
  if (entry.type === 'income' && (typeChanged || touched('source')) && (typeof entry.source !== 'string' || !entry.source.trim())) {
    fail('SOURCE_REQUIRED', 'Income transactions need a nonempty source.');
  }
}
function identity(entry: JsonObject, day: string, index: number): { id: string; revision: number } {
  const metadata = entry._wealth_mcp;
  if (metadata !== undefined) {
    if (!object(metadata) || typeof metadata.id !== 'string' || !metadata.id || metadata.id.length > 200 || !Number.isSafeInteger(metadata.revision) || Number(metadata.revision) < 0) fail('INVALID_METADATA', 'Transaction metadata contains an invalid id or revision.');
    return { id: metadata.id, revision: Number(metadata.revision) };
  }
  return { id: 'legacy_' + digest(`${day}\n${index}\n${JSON.stringify(entry)}`).slice(0, 32), revision: 0 };
}
function projection(entry: JsonObject, day: string, file: string, index: number): FinanceRecord {
  const metadata = identity(entry, day, index), minor = moneyMinor(entry.amount);
  return { ...metadata, date: day, path: file, index, type: entry.type as FinanceRecord['type'], amount: minor / 100, amount_minor: minor,
    category: typeof entry.category === 'string' && entry.category ? entry.category : 'Uncategorized', detail: typeof entry.detail === 'string' ? entry.detail : typeof entry.source === 'string' ? entry.source : '',
    source: typeof entry.source === 'string' ? entry.source : '', raw_data: typeof entry.raw_data === 'string' ? entry.raw_data : '' };
}
function requests(data: JsonObject): JsonObject {
  if (data._wealth_mcp === undefined) return {};
  if (!object(data._wealth_mcp)) fail('INVALID_METADATA', 'Daily MCP metadata must be an object.');
  const saved = data._wealth_mcp.requests;
  if (saved === undefined) return {};
  if (!object(saved)) fail('INVALID_METADATA', 'Daily MCP requests must be an object.');
  return saved;
}
function replay(data: JsonObject, id: string, hash: string): MutationReceipt | undefined {
  const saved = requests(data);
  if (!Object.hasOwn(saved, id)) return undefined;
  const request = saved[id];
  if (!object(request) || request.hash !== hash) fail('REQUEST_CONFLICT', 'request_id was already used with a different payload.');
  const receipt = request.receipt;
  if (!object(receipt) || receipt.request_id !== id || !Array.isArray(receipt.records) || !Array.isArray(receipt.paths)) fail('INVALID_METADATA', 'The saved request receipt is invalid.');
  const records = receipt.records.map(value => {
    if (!object(value)) fail('INVALID_METADATA', 'The saved finance receipt is invalid.');
    const day = date(value.date), file = text(value.path, 'receipt path'); relativeParts(file);
    const entry = normalizedTransaction(Object.fromEntries(FIELDS.map(field => [field, value[field]])));
    if (typeof value.id !== 'string' || !value.id || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0 || !Number.isSafeInteger(value.index) || Number(value.index) < 0) fail('INVALID_METADATA', 'The saved finance receipt identity is invalid.');
    return projection({ ...entry, _wealth_mcp: { id: value.id, revision: value.revision } }, day, file, Number(value.index));
  });
  const paths = receipt.paths.map(value => { const file = text(value, 'receipt path'); relativeParts(file); return file; });
  return { request_id: id, replayed: true, records, paths };
}
function remember(data: JsonObject, id: string, hash: string, receipt: MutationReceipt): void {
  data._wealth_mcp = { ...(object(data._wealth_mcp) ? data._wealth_mcp : {}), requests: { ...requests(data), [id]: { hash, receipt } } };
}

export class WealthStore {
  constructor(private readonly options: WealthStoreOptions) {}

  async context(): Promise<WealthContext> {
    return this.operation(false, async context => ({ vault_name: path.basename(context.vault), records_folder: context.folder, records_exists: context.exists, today: context.today, currency: 'CNY', schema_version: '1.2' }));
  }

  async getRecords(query: RecordsQuery = {}): Promise<RecordsResult> {
    if (!object(query as unknown)) fail('INVALID_INPUT', 'Record filters must be an object.');
    if (query.include_future !== undefined && typeof query.include_future !== 'boolean') fail('INVALID_INPUT', 'include_future must be a boolean.');
    if (query.date !== undefined) date(query.date);
    if (query.start_date !== undefined) date(query.start_date);
    if (query.end_date !== undefined) date(query.end_date);
    if (query.date && (query.start_date || query.end_date)) fail('INVALID_RANGE', 'Use either date or a date range.');
    if (query.start_date && query.end_date && query.start_date > query.end_date) fail('INVALID_RANGE', 'start_date must not follow end_date.');
    const offset = query.offset ?? 0, limit = query.limit ?? 100;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) fail('INVALID_PAGINATION', 'offset must be nonnegative and limit must be between 1 and 500.');
    return this.operation(false, async context => {
      const { files, issues } = await this.collection(context, query.date ?? query.start_date, query.date ?? query.end_date, query.include_future);
      const records = files.flatMap(file => (file.data.finance as JsonObject[]).map((entry, index) => projection(entry, file.parsed.date, slash(path.relative(context.vault, file.file)), index)));
      return { records: records.slice(offset, offset + limit), total: records.length, offset, limit, next_offset: offset + limit < records.length ? offset + limit : null, issues };
    });
  }

  async getSummary(query: SummaryQuery = {}): Promise<SummaryResult> {
    if (!object(query as unknown)) fail('INVALID_INPUT', 'Summary filters must be an object.');
    if (query.include_future !== undefined && typeof query.include_future !== 'boolean') fail('INVALID_INPUT', 'include_future must be a boolean.');
    if (query.start_date !== undefined) date(query.start_date);
    if (query.end_date !== undefined) date(query.end_date);
    return this.operation(false, async context => {
      const { files, issues } = await this.collection(context, query.start_date, query.end_date, query.include_future), days = files.map(file => file.parsed);
      const latest = query.include_future ? [context.today, ...days.map(day => day.date)].sort().at(-1)! : context.today;
      const end = query.end_date ? query.include_future ? query.end_date : [query.end_date, context.today].sort()[0]! : latest;
      const first = days.filter(day => day.date <= end)[0]?.date ?? end, start = query.start_date ?? first;
      if (start > end) fail('INVALID_RANGE', 'start_date must not follow the effective end_date. Future dates require include_future.');
      const result = wealthSummary(days, start, end);
      if (![result.income, result.expense, result.net].every(Number.isSafeInteger)) fail('AMOUNT_OVERFLOW', 'The combined monetary totals exceed the supported integer range.');
      return { start_date: start, end_date: end, currency: 'CNY', income_minor: result.income, expense_minor: result.expense, net_minor: result.net,
        average_daily_expense_minor: Math.round(result.expense / result.calendarDays), recorded_days: result.recordedDays, calendar_days: result.calendarDays,
        missing_days: result.missingDays, coverage: result.recordedDays / result.calendarDays, transaction_count: result.days.reduce((sum, day) => sum + day.transactions.length, 0), issues };
    });
  }

  async recordTransactions(input: RecordTransactionsInput): Promise<MutationReceipt> {
    if (!object(input as unknown)) fail('INVALID_INPUT', 'A transaction request must be an object.');
    const day = date(input.date), id = requestId(input.request_id);
    if (!Array.isArray(input.transactions) || input.transactions.length < 1 || input.transactions.length > 100) fail('INVALID_TRANSACTION', 'Supply between 1 and 100 transactions.');
    const transactions = input.transactions.map(value => { const entry = normalizedTransaction(value); validateWrittenFields(entry); return entry; });
    const hash = digest(JSON.stringify({ operation: 'record', date: day, transactions }));
    return this.operation(true, async context => this.retryExternal(async () => {
      const cached = await this.findRequest(context, id, hash);
      if (cached) return cached;
      const file = await this.findDay(context, day);
      const finance = file.data.finance as JsonObject[];
      const records = transactions.map(entry => {
        const transaction = { ...entry, _wealth_mcp: { id: randomUUID(), revision: 1 } }, index = finance.length;
        finance.push(transaction);
        return projection(transaction, day, slash(path.relative(context.vault, file.file)), index);
      });
      const receipt: MutationReceipt = { request_id: id, replayed: false, records, paths: [slash(path.relative(context.vault, file.file))] };
      remember(file.data, id, hash, receipt);
      await this.commit(context, [this.change(context, file)]);
      return receipt;
    }));
  }

  async updateTransaction(input: UpdateTransactionInput): Promise<MutationReceipt> {
    if (!object(input as unknown)) fail('INVALID_INPUT', 'An update request must be an object.');
    const day = date(input.date), targetDay = input.new_date === undefined ? day : date(input.new_date), id = requestId(input.request_id);
    const transactionId = text(input.transaction_id, 'transaction_id', 200);
    if (!transactionId || !Number.isSafeInteger(input.expected_revision) || input.expected_revision < 0) fail('INVALID_INPUT', 'Supply transaction_id and a nonnegative expected_revision.');
    const patch = normalizedTransaction(input.changes, true);
    if (Object.keys(patch).length === 0 && targetDay === day) fail('INVALID_UPDATE', 'Supply transaction changes or a different new_date.');
    const hash = digest(JSON.stringify({ operation: 'update', date: day, new_date: targetDay, transaction_id: transactionId, expected_revision: input.expected_revision, changes: patch }));
    return this.operation(true, async context => this.retryExternal(async () => {
      const cached = await this.findRequest(context, id, hash);
      if (cached) return cached;
      const source = await this.findDay(context, day);
      const destination = targetDay === day ? source : await this.findDay(context, targetDay);
      const finance = source.data.finance as JsonObject[];
      const matches = finance.map((entry, index) => ({ entry, index, metadata: identity(entry, day, index) })).filter(item => item.metadata.id === transactionId);
      if (matches.length !== 1) fail(matches.length ? 'INVALID_METADATA' : 'NOT_FOUND', 'The transaction id must identify exactly one transaction on the supplied date.');
      const current = matches[0]!;
      if (current.metadata.revision !== input.expected_revision) fail('REVISION_CONFLICT', 'The transaction changed. Read its latest revision before updating.');
      const updated = { ...current.entry, ...patch, _wealth_mcp: { ...(object(current.entry._wealth_mcp) ? current.entry._wealth_mcp : {}), id: current.metadata.id, revision: current.metadata.revision + 1 } };
      validateWrittenFields(updated, patch, current.entry.type);
      let index = current.index;
      if (destination === source) finance[index] = updated;
      else {
        // Preserve the original identity before removing an earlier legacy row shifts its index.
        for (let position = index + 1; position < finance.length; position++) {
          const entry = finance[position]!;
          if (entry._wealth_mcp === undefined) finance[position] = { ...entry, _wealth_mcp: identity(entry, day, position) };
        }
        finance.splice(index, 1); const targetFinance = destination.data.finance as JsonObject[]; index = targetFinance.length; targetFinance.push(updated);
      }
      const touched = destination === source ? [source] : [source, destination];
      const receipt: MutationReceipt = { request_id: id, replayed: false, records: [projection(updated, targetDay, slash(path.relative(context.vault, destination.file)), index)], paths: touched.map(file => slash(path.relative(context.vault, file.file))) };
      for (const file of touched) remember(file.data, id, hash, receipt);
      await this.commit(context, touched.map(file => this.change(context, file)));
      return receipt;
    }));
  }

  private async resolveContext(): Promise<Context> {
    let vault: string;
    try { vault = await fs.realpath(path.resolve(this.options.vaultPath)); }
    catch { return fail('INVALID_VAULT', 'The configured vault directory does not exist.'); }
    if (!(await fs.stat(vault)).isDirectory()) fail('INVALID_VAULT', 'The configured vault must be a directory.');
    const settingsPath = path.join(vault, '.obsidian', 'plugins', 'personal-rpg-panel', 'data.json');
    await safePath(vault, settingsPath);
    let settings: JsonObject = {};
    try {
      const buffer = await fs.readFile(settingsPath);
      if (buffer.length > MAX_DAY_BYTES) fail('INVALID_CONFIGURATION', 'The plugin settings file is too large.');
      const parsed: unknown = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''));
      if (!object(parsed)) fail('INVALID_CONFIGURATION', 'The plugin settings must be a JSON object.');
      settings = parsed;
    } catch (error) {
      if (code(error) !== 'ENOENT') {
        if (error instanceof WealthStoreError) throw error;
        fail('INVALID_CONFIGURATION', 'The plugin settings file could not be read as JSON.');
      }
    }
    const configured = typeof settings.wealthRecordsFolder === 'string' && settings.wealthRecordsFolder.trim() ? settings.wealthRecordsFolder.trim() : `${typeof settings.dataFolder === 'string' && settings.dataFolder.trim() ? settings.dataFolder.trim() : 'RPG Panel/data'}/wealth`;
    const parts = relativeParts(configured), root = path.resolve(vault, ...parts);
    await safePath(vault, root);
    let exists = false;
    try { if (!(await fs.stat(root)).isDirectory()) fail('INVALID_ROOT', 'The daily records location must be a directory.'); exists = true; }
    catch (error) { if (code(error) !== 'ENOENT') throw error; }
    const now = (this.options.now ?? (() => new Date()))();
    const today = date(`${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`);
    return { vault, root, folder: parts.join('/'), exists, today, assertLock: () => {} };
  }

  private async operation<T>(write: boolean, action: (context: Context) => Promise<T>): Promise<T> {
    if (!write) return this.readOperation(action);
    const context = await this.resolveContext();
    if (!context.exists) { await safePath(context.vault, context.root); await fs.mkdir(context.root, { recursive: true }); await safePath(context.vault, context.root); context.exists = true; }
    const lockPath = path.join(context.root, '.wealth-mcp.lock'); await safePath(context.vault, lockPath);
    let compromised: Error | undefined;
    let release: () => Promise<void>;
    try {
      release = await lockfile.lock(context.root, { realpath: true, lockfilePath: lockPath, stale: 10000, update: 2000,
        retries: { retries: 100, minTimeout: 20, maxTimeout: 200, factor: 1.3 }, onCompromised: (error: Error) => { compromised = error; } });
    } catch { return fail('LOCK_UNAVAILABLE', 'The daily records are busy or their lock cannot be acquired. Retry later.'); }
    context.assertLock = () => { if (compromised) fail('LOCK_COMPROMISED', 'The daily-record lock was lost. Retry this request.'); };
    try {
      await this.recover(context); context.assertLock();
      const result = await action(context); context.assertLock(); return result;
    } finally { await release().catch(error => { if (!compromised) throw error; }); }
  }

  private async readSnapshot(context: Context): Promise<{ locked: boolean; mtimeNs: bigint | null }> {
    const present = async (file: string): Promise<boolean> => {
      try { await fs.lstat(file); return true; }
      catch (error) { if (code(error) === 'ENOENT') return false; throw error; }
    };
    const journal = path.join(context.root, JOURNAL); await safePath(context.vault, journal);
    if (await present(journal)) fail('RECOVERY_REQUIRED', 'A pending cross-day move requires recovery. Retry the original wealth_update_transaction call with the same request_id and payload, then repeat this read. This read did not change any records.');
    const locked = await present(path.join(context.root, '.wealth-mcp.lock'));
    try {
      const information = await fs.stat(context.root, { bigint: true });
      if (!information.isDirectory()) fail('INVALID_ROOT', 'The daily records location must be a directory.');
      return { locked, mtimeNs: information.mtimeNs };
    } catch (error) { if (code(error) === 'ENOENT') return { locked, mtimeNs: null }; throw error; }
  }

  private async readOperation<T>(action: (context: Context) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const context = await this.resolveContext(), before = await this.readSnapshot(context);
      if (!before.locked) {
        context.exists = before.mtimeNs !== null;
        let outcome: { ok: true; value: T } | { ok: false; error: unknown };
        try { outcome = { ok: true, value: await action(context) }; }
        catch (error) { outcome = { ok: false, error }; }
        const after = await this.readSnapshot(context);
        if (!after.locked && before.mtimeNs === after.mtimeNs) {
          if (!outcome.ok) throw outcome.error;
          return outcome.value;
        }
      }
      if (attempt < 4) await wait(20);
    }
    return fail('BUSY', 'Daily records are changing. Retry this read after the current writer finishes, or retry the original failed write with the same request_id. This read did not change any records.');
  }

  private async paths(context: Context, includesDay: (day: string) => boolean = () => true): Promise<Map<string, string[]>> {
    const files = new Map<string, string[]>(), visited = new Set<string>();
    if (!context.exists) return files;
    const visit = async (directory: string): Promise<void> => {
      await safePath(context.vault, directory);
      const real = await fs.realpath(directory);
      if (visited.has(real)) return;
      visited.add(real);
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        if (entry.name.startsWith('.wealth-mcp')) continue;
        if (entry.isFile() && /^\d{4}-\d{2}-\d{2}\.json$/.test(entry.name) && !includesDay(entry.name.slice(0, 10))) continue;
        if (!entry.isDirectory() && !entry.isSymbolicLink() && !/^\d{4}-\d{2}-\d{2}\.json$/.test(entry.name)) continue;
        const file = path.join(directory, entry.name); await safePath(context.vault, file);
        try {
          const stat = await fs.stat(file);
          if (stat.isDirectory()) await visit(file);
          else if (stat.isFile() && /^\d{4}-\d{2}-\d{2}\.json$/.test(entry.name)) {
            const key = entry.name.slice(0, 10);
            if (includesDay(key)) files.set(key, [...(files.get(key) ?? []), file]);
          }
        } catch (error) { if (code(error) !== 'ENOENT') throw error; }
      }
    };
    await visit(context.root); return files;
  }

  private validate(raw: string, file: string): { data: JsonObject; parsed: WealthDay } {
    if (Buffer.byteLength(raw, 'utf8') > MAX_DAY_BYTES) fail('FILE_TOO_LARGE', 'A daily record exceeds the 1 MiB limit.');
    let data: unknown;
    try { data = JSON.parse(raw.replace(/^\uFEFF/, '')); }
    catch { return fail('INVALID_JSON', 'The daily record contains invalid JSON.'); }
    if (!object(data) || data.schema_version !== '1.2') fail('UNSUPPORTED_SCHEMA', 'Only daily record schema version 1.2 can be used.');
    if (data.food !== undefined && !Array.isArray(data.food)) fail('INVALID_DAY', 'The existing food field must be an array.');
    let parsed: WealthDay;
    try { parsed = parseWealthDay(raw, slash(file)); }
    catch (error) { return fail('INVALID_DAY', error instanceof Error ? error.message : 'The daily record is invalid.'); }
    if (![parsed.income, parsed.expense].every(Number.isSafeInteger)) fail('AMOUNT_OVERFLOW', 'The daily monetary totals exceed the supported integer range.');
    requests(data);
    const ids = new Set<string>();
    for (const [index, value] of (data.finance as JsonObject[]).entries()) {
      if (value.raw_data !== undefined) text(value.raw_data, 'raw_data');
      const metadata = identity(value, parsed.date, index);
      if (ids.has(metadata.id)) fail('INVALID_METADATA', 'A daily record contains duplicate transaction ids.');
      ids.add(metadata.id);
    }
    return { data, parsed };
  }

  private async read(context: Context, file: string): Promise<DailyFile> {
    await safePath(context.vault, file);
    const stat = await fs.stat(file);
    if (stat.size > MAX_DAY_BYTES) fail('FILE_TOO_LARGE', 'A daily record exceeds the 1 MiB limit.');
    const raw = await fs.readFile(file, 'utf8');
    return { file, raw, ...this.validate(raw, file) };
  }

  private async collection(context: Context, start?: string, end?: string, includeFuture = false): Promise<{ files: DailyFile[]; issues: StoreIssue[] }> {
    const files: DailyFile[] = [], issues: StoreIssue[] = [];
    const inRange = (day: string) => (!start || day >= start) && (!end || day <= end) && (includeFuture || day <= context.today);
    for (const [day, candidates] of [...await this.paths(context, inRange)].sort(([left], [right]) => left.localeCompare(right))) {
      if (candidates.length > 1) { for (const file of candidates) issues.push({ code: 'DUPLICATE_DATE', path: slash(path.relative(context.vault, file)), message: `Duplicate records for ${day} were excluded.` }); continue; }
      const file = candidates[0]!;
      try { files.push(await this.read(context, file)); }
      catch (error) { issues.push({ code: error instanceof WealthStoreError ? error.code : 'READ_FAILED', path: slash(path.relative(context.vault, file)), message: error instanceof WealthStoreError ? error.message : 'The daily record could not be read.' }); }
    }
    return { files, issues };
  }

  private async findDay(context: Context, day: string): Promise<DailyFile> {
    const candidates = (await this.paths(context, candidate => candidate === day)).get(day) ?? [];
    if (candidates.length > 1) fail('DUPLICATE_DATE', `Multiple files exist for ${day}. Resolve them before writing.`);
    if (candidates.length === 1) return this.read(context, candidates[0]!);
    const file = path.join(context.root, day.slice(0, 4), day.slice(5, 7), `${day}.json`);
    await safePath(context.vault, file);
    const data: JsonObject = { schema_version: '1.2', date: day, food: [], finance: [], total_calories_kcal: 0, total_macros_g: { carbs: 0, protein: 0, fat: 0 } };
    return { file, raw: null, data, parsed: parseWealthDay(JSON.stringify(data), slash(file)) };
  }

  private async findRequest(context: Context, id: string, hash: string): Promise<MutationReceipt | undefined> {
    let found: MutationReceipt | undefined;
    for (const candidates of (await this.paths(context)).values()) for (const file of candidates) {
      let daily: DailyFile;
      try { daily = await this.read(context, file); }
      catch (error) {
        if (error instanceof WealthStoreError && error.code !== 'UNSAFE_PATH') continue;
        if (code(error) === 'ENOENT') continue;
        throw error;
      }
      const candidate = replay(daily.data, id, hash);
      if (!candidate) continue;
      if (found && JSON.stringify(found) !== JSON.stringify(candidate)) fail('REQUEST_CONFLICT', 'request_id has conflicting saved receipts.');
      found = candidate;
    }
    return found;
  }

  private change(context: Context, file: DailyFile): Change {
    const after = JSON.stringify(file.data, null, 2) + '\n'; this.validate(after, file.file);
    return { path: slash(path.relative(context.root, file.file)), beforeHash: file.raw === null ? null : digest(file.raw), afterHash: digest(after), after };
  }

  private async currentHash(context: Context, file: string): Promise<string | null> {
    await safePath(context.vault, file);
    try { const stat = await fs.stat(file); if (stat.size > MAX_DAY_BYTES * 6) fail('FILE_TOO_LARGE', 'The file exceeds the supported size.'); return digest(await fs.readFile(file)); }
    catch (error) { if (code(error) === 'ENOENT') return null; throw error; }
  }

  private async atomic(context: Context, file: string, content: string, expected: string | null): Promise<void> {
    context.assertLock(); await safePath(context.vault, file);
    await fs.mkdir(path.dirname(file), { recursive: true }); await safePath(context.vault, file);
    const temporary = path.join(path.dirname(file), `.${path.basename(file)}.wealth-${randomUUID()}.tmp`);
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      handle = await fs.open(temporary, 'wx', 0o600); await handle.writeFile(content, 'utf8'); await handle.sync(); await handle.close(); handle = undefined;
      for (let attempt = 0; ; attempt++) {
        context.assertLock(); await safePath(context.vault, file);
        if (await this.currentHash(context, file) !== expected) fail('EXTERNAL_MODIFICATION', 'The record changed outside the MCP. Retrying requires a fresh read.');
        try { await fs.rename(temporary, file); break; }
        catch (error) { if (!['EPERM', 'EACCES', 'EBUSY'].includes(code(error) ?? '') || attempt >= 5) throw error; await wait(20 * 2 ** attempt); }
      }
      // Directory fsync is supported on POSIX and may be unavailable on Windows.
      try { const directory = await fs.open(path.dirname(file), 'r'); try { await directory.sync(); } finally { await directory.close(); } } catch { /* The candidate file itself was fsynced before rename. */ }
    } finally {
      await handle?.close().catch(() => {});
      await safePath(context.vault, temporary);
      await fs.unlink(temporary).catch(error => { if (code(error) !== 'ENOENT') throw error; });
    }
  }

  private async commit(context: Context, changes: Change[]): Promise<void> {
    context.assertLock();
    if (changes.length === 1) { const change = changes[0]!; await this.atomic(context, this.recordPath(context, change.path), change.after, change.beforeHash); return; }
    for (const change of changes) if (await this.currentHash(context, this.recordPath(context, change.path)) !== change.beforeHash) fail('EXTERNAL_MODIFICATION', 'A daily record changed before the move could be committed.');
    const journal: Journal = { version: 1, changes };
    const raw = JSON.stringify(journal) + '\n';
    await this.atomic(context, path.join(context.root, JOURNAL), raw, null);
    await this.applyJournal(context, journal, digest(raw));
  }

  private recordPath(context: Context, value: string): string {
    const parts = relativeParts(value);
    if (parts.some(part => part.startsWith('.wealth-mcp'))) fail('UNSAFE_PATH', 'Recovery changes cannot target MCP internal files.');
    const file = path.resolve(context.root, ...parts);
    if (!within(context.root, file) || !/^\d{4}-\d{2}-\d{2}\.json$/.test(path.basename(file))) fail('UNSAFE_PATH', 'Recovery changes must refer to daily JSON files inside the records folder.');
    return file;
  }

  private async recover(context: Context): Promise<void> {
    const file = path.join(context.root, JOURNAL); await safePath(context.vault, file);
    let raw: string;
    try { if ((await fs.stat(file)).size > MAX_DAY_BYTES * 6) fail('RECOVERY_CONFLICT', 'The pending move journal is too large.'); raw = await fs.readFile(file, 'utf8'); }
    catch (error) { if (code(error) === 'ENOENT') return; throw error; }
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return fail('RECOVERY_CONFLICT', 'The pending move journal contains invalid JSON.'); }
    if (!object(value) || value.version !== 1 || !Array.isArray(value.changes) || value.changes.length !== 2) fail('RECOVERY_CONFLICT', 'The pending move journal has an unsupported format.');
    const seen = new Set<string>();
    for (const change of value.changes) {
      if (!object(change) || typeof change.path !== 'string' || typeof change.after !== 'string' || typeof change.afterHash !== 'string' || (change.beforeHash !== null && typeof change.beforeHash !== 'string')) fail('RECOVERY_CONFLICT', 'The pending move journal contains an invalid change.');
      const target = this.recordPath(context, change.path);
      if (seen.has(target) || digest(change.after) !== change.afterHash) fail('RECOVERY_CONFLICT', 'The pending move journal contains conflicting hashes or paths.');
      this.validate(change.after, target); seen.add(target);
    }
    await this.applyJournal(context, value as unknown as Journal, digest(raw));
  }

  private async applyJournal(context: Context, journal: Journal, journalHash: string): Promise<void> {
    const journalPath = path.join(context.root, JOURNAL);
    if (await this.currentHash(context, journalPath) !== journalHash) fail('RECOVERY_CONFLICT', 'The pending move journal changed during recovery.');
    // Check every file before resuming so an unrelated edit never causes a partial replay.
    for (const change of journal.changes) {
      const current = await this.currentHash(context, this.recordPath(context, change.path));
      if (current !== change.beforeHash && current !== change.afterHash) fail('RECOVERY_CONFLICT', 'A pending move conflicts with an external edit. Resolve the journal before further operations.');
    }
    for (const change of journal.changes) {
      const target = this.recordPath(context, change.path), current = await this.currentHash(context, target);
      if (current === change.afterHash) continue;
      if (current !== change.beforeHash) fail('RECOVERY_CONFLICT', 'A pending move conflicts with an external edit.');
      try { await this.atomic(context, target, change.after, change.beforeHash); }
      catch (error) { if (error instanceof WealthStoreError && error.code === 'EXTERNAL_MODIFICATION') fail('RECOVERY_CONFLICT', 'A pending move conflicts with an external edit.'); throw error; }
    }
    await safePath(context.vault, journalPath);
    if (await this.currentHash(context, journalPath) !== journalHash) fail('RECOVERY_CONFLICT', 'The pending move journal changed during recovery.');
    await fs.unlink(journalPath);
  }

  private async retryExternal<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try { return await operation(); }
      catch (error) { if (!(error instanceof WealthStoreError) || error.code !== 'EXTERNAL_MODIFICATION' || attempt >= 3) throw error; }
    }
  }
}
