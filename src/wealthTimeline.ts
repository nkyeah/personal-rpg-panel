import type { WealthDay } from './wealth';

export type WealthInterval = 'day' | 'week' | 'month' | 'year';
export interface CashFlowPeriod { date: string; end: string; income: number; expense: number; recordedDays: number; calendarDays: number }
export const INTERVAL_NAMES: Record<WealthInterval, string> = { day: 'Day', week: 'Week', month: 'Month', year: 'Year' };
export interface WealthViewState {
	assetInterval: WealthInterval;
	cashFlowInterval: WealthInterval;
	activityYear: string;
	categoryMonth: string;
}

export function normalizeWealthViewState(value?: Partial<WealthViewState>): WealthViewState {
	const state = value ?? {};
	const asset = state.assetInterval, flow = state.cashFlowInterval;
	return {
		assetInterval: asset && Object.keys(INTERVAL_NAMES).includes(asset) ? asset : 'month',
		cashFlowInterval: flow && Object.keys(INTERVAL_NAMES).includes(flow) ? flow : 'day',
		activityYear: typeof state.activityYear === 'string' && /^\d{4}$/.test(state.activityYear) ? state.activityYear : '',
		categoryMonth: typeof state.categoryMonth === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(state.categoryMonth) ? state.categoryMonth : '',
	};
}

export function addDays(date: string, count: number): string {
	return new Date(Date.parse(date) + count * 86400000).toISOString().slice(0, 10);
}

export function periodStart(date: string, interval: WealthInterval): string {
	if (interval === 'year') return date.slice(0, 4) + '-01-01';
	if (interval === 'month') return date.slice(0, 7) + '-01';
	if (interval === 'week') return addDays(date, -((new Date(date).getUTCDay() + 6) % 7));
	return date;
}

export function lifetimeSpending(days: WealthDay[], today: string) {
	const recorded = days.filter(day => day.date <= today).sort((a, b) => a.date.localeCompare(b.date));
	const first = recorded[0]?.date;
	const calendarDays = first ? Math.round((Date.parse(today) - Date.parse(first)) / 86400000) + 1 : 0;
	const expense = recorded.reduce((total, day) => total + day.expense, 0);
	return { first, today, calendarDays, recordedDays: recorded.length, expense, average: calendarDays ? Math.round(expense / calendarDays) : null };
}

export function cashFlowPeriods(days: WealthDay[], start: string, end: string, interval: WealthInterval): CashFlowPeriod[] {
	const byDate = new Map(days.map(day => [day.date, day]));
	const periods = new Map<string, CashFlowPeriod>();
	for (let date = start; date <= end; date = addDays(date, 1)) {
		const key = periodStart(date, interval);
		let period = periods.get(key);
		if (!period) { period = { date: key, end: date, income: 0, expense: 0, recordedDays: 0, calendarDays: Math.round((Date.parse(date) - Date.parse(key)) / 86400000) }; periods.set(key, period); }
		period.end = date; period.calendarDays++;
		const day = byDate.get(date);
		if (day) { period.income += day.income; period.expense += day.expense; period.recordedDays++; }
	}
	return [...periods.values()];
}

/** Balance intervals use the last observed closing balance in each period. */
export function balancePeriods<T extends { date: string; minor: number }>(points: T[], interval: WealthInterval): T[] {
	const periods = new Map<string, T>();
	for (const point of [...points].sort((a, b) => a.date.localeCompare(b.date))) periods.set(periodStart(point.date, interval), point);
	return [...periods.values()];
}

/** Zero missing cash flow carries the last known closing balance forward. */
export function carryBalanceDays(points: Array<{ date: string; minor: number; missingDays: number }>, today: string): Array<{ date: string; minor: number; missingDays: number }> {
	const sorted = points.filter(point => point.date <= today).sort((a, b) => a.date.localeCompare(b.date));
	if (!sorted.length) return [];
	const byDate = new Map(sorted.map(point => [point.date, point]));
	const result = [];
	let previous = sorted[0]!;
	for (let date = previous.date; date <= today; date = addDays(date, 1)) {
		previous = byDate.get(date) ?? { date, minor: previous.minor, missingDays: previous.missingDays + 1 };
		result.push(previous);
	}
	return result;
}

export function heatIntensity(net: number, maximum: number): number {
	if (!net) return 0;
	if (maximum <= 0) return 1;
	return Math.min(1, Math.log1p(Math.abs(net) / 100) / Math.log1p(maximum / 100));
}

export function heatLightness(net: number, maximum: number): number {
	return 28 + 48 * heatIntensity(net, maximum);
}

export function monthName(month: string): string {
	return new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function monthsBetween(first: string, last: string): string[] {
	const result: string[] = [];
	for (let year = Number(first.slice(0, 4)), month = Number(first.slice(5, 7)); `${year}-${String(month).padStart(2, '0')}` <= last; ) {
		result.push(`${year}-${String(month).padStart(2, '0')}`);
		month++; if (month === 13) { month = 1; year++; }
	}
	return result;
}
