export interface Transaction { type: 'income' | 'expense'; minor: number; category: string; detail: string }
export interface WealthDay { date: string; path: string; transactions: Transaction[]; income: number; expense: number }
export interface BalanceSnapshot { date: string; minor: number; path: string }
export interface WealthData { days: WealthDay[]; issues: string[]; snapshot?: BalanceSnapshot }
export function isBalanceNotePath(path: string): boolean {
	const name = path.split('/').at(-1)?.toLowerCase().replace(/[\s_-]/g, '');
	return name === 'accountbalance.md' || name === '账户余额.md';
}
export function parseBalanceNote(text: string, path: string): BalanceSnapshot {
	const section = text.match(/^## (?:Current balance|当前余额)\s*\r?\n([\s\S]*?)(?=^## |$(?![\s\S]))/mi)?.[1];
	if (!section) throw new Error('Missing Current balance section.');
	const amounts = [...section.matchAll(/^\s*-\s*(?:Balance|余额)\s*[:：]\s*\*\*(-?\d+(?:\.\d{1,2})?)\s*(?:CNY|元)\*\*\s*$/gmi)];
	const dates = [...section.matchAll(/^\s*-\s*(?:Updated|更新时间)\s*[:：]\s*(\d{4}-\d{2}-\d{2})(?:\s.*)?$/gmi)];
	if (amounts.length !== 1 || dates.length !== 1 || !validWealthDate(dates[0]![1])) throw new Error('Balance note needs one Balance and one Updated line.');
	return { date: dates[0]![1], minor: moneyMinor(amounts[0]![1], true), path };
}

/** The note is an already-settled snapshot: same-day flows must not be counted again. */
export function snapshotBalances(days: WealthDay[], snapshot: BalanceSnapshot): Array<{ date: string; minor: number; missingDays: number }> {
	const nets = new Map(days.map(day => [day.date, day.income - day.expense]));
	const dates = [...new Set([...nets.keys(), snapshot.date])].sort();
	const forward = dates.filter(date => date > snapshot.date), backward = dates.filter(date => date < snapshot.date).reverse();
	const points = [{ date: snapshot.date, minor: snapshot.minor, missingDays: 0 }];
	let value = snapshot.minor, previous = snapshot.date, missing = 0;
	for (const date of forward) { missing += Math.max(0, Math.round((Date.parse(date) - Date.parse(previous)) / 86400000) - 1); value += nets.get(date) ?? 0; points.push({ date, minor: value, missingDays: missing }); previous = date; }
	value = snapshot.minor; previous = snapshot.date; missing = 0;
	for (const date of backward) { const distance = Math.round((Date.parse(previous) - Date.parse(date)) / 86400000); missing += distance - (nets.has(previous) ? 1 : 0); value -= nets.get(previous) ?? 0; points.push({ date, minor: value, missingDays: missing }); previous = date; }
	return points.sort((a, b) => a.date.localeCompare(b.date));
}
export function validWealthDate(value: unknown): value is string {
	return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
export function moneyMinor(value: unknown, signed = false): number {
	const text = String(value);
	if ((typeof value !== 'string' && typeof value !== 'number') || !(signed ? /^-?\d+(?:\.\d{1,2})?$/ : /^\d+(?:\.\d{1,2})?$/).test(text)) throw new Error('Amounts must be non-negative numbers with at most two decimals.');
	const minor = Math.round(Number(text) * 100);
	if (!Number.isSafeInteger(minor) || Math.abs(minor) > 1e12) throw new Error('Amount is outside the supported range.');
	return minor;
}
export const wealthMoney = (minor: number): string => 'CNY ' + (minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function parseWealthDay(raw: string, path: string): WealthDay {
	const data = JSON.parse(raw.replace(/^\uFEFF/, '')) as { schema_version?: string; date?: unknown; finance?: Array<{ type: string; amount: unknown; category?: string; detail?: string; source?: string; currency?: string }> };
	if (!data || data.schema_version !== '1.2') throw new Error('Unsupported schema version (expected 1.2).');
	if (!validWealthDate(data.date) || path.split('/').pop() !== `${data.date}.json`) throw new Error('Invalid date or filename/date mismatch.');
	if (!Array.isArray(data.finance) || data.finance.length > 10000) throw new Error('Missing or invalid finance array.');
	const transactions: Transaction[] = data.finance.map(entry => {
		if (!entry || !['income', 'expense'].includes(entry.type)) throw new Error('Unknown finance type.');
		if (entry.currency !== undefined && entry.currency !== 'CNY') throw new Error('Only CNY is supported; foreign currencies are not combined.');
		for (const text of [entry.category, entry.detail, entry.source]) if (text !== undefined && (typeof text !== 'string' || text.length > 4000)) throw new Error('Invalid transaction text.');
		return { type: entry.type as Transaction['type'], minor: moneyMinor(entry.amount), category: entry.category || 'Uncategorized', detail: entry.detail || entry.source || '' };
	});
	const sum = (type: string) => transactions.filter(entry => entry.type === type).reduce((total, entry) => total + entry.minor, 0);
	return { date: data.date, path, transactions, income: sum('income'), expense: sum('expense') };
}
export function wealthSummary(days: WealthDay[], start: string, end: string) {
	if (!validWealthDate(start) || !validWealthDate(end) || start > end) throw new Error('Choose a valid start and end date.');
	const selected = days.filter(day => day.date >= start && day.date <= end);
	const calendarDays = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
	const income = selected.reduce((sum, day) => sum + day.income, 0), expense = selected.reduce((sum, day) => sum + day.expense, 0);
	return { days: selected, income, expense, net: income - expense, recordedDays: selected.length, missingDays: calendarDays - selected.length, calendarDays, average: selected.length ? Math.round(expense / selected.length) : null };
}
export function wealthBalances(days: WealthDay[], baselineDate: string, opening: string): Array<{ date: string; minor: number; missingDays: number }> {
	if (!validWealthDate(baselineDate) || !opening.trim()) return [];
	let balance = moneyMinor(opening, true), count = 0;
	return [...days].sort((a, b) => a.date.localeCompare(b.date)).filter(day => day.date >= baselineDate).map(day => {
		balance += day.income - day.expense; count++;
		const span = Math.round((Date.parse(day.date) - Date.parse(baselineDate)) / 86400000) + 1;
		return { date: day.date, minor: balance, missingDays: span - count };
	});
}
