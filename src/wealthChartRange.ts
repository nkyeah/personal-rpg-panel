import { addDays, periodStart } from './wealthTimeline';
import type { WealthInterval } from './wealthTimeline';

export const DEFAULT_CHART_PERIODS = 30;
export const MIN_CHART_PERIODS = 5;
export interface WealthChartViewport { interval: WealthInterval; end: string; count: number }
export interface WealthChartRange { start: string; end: string; first: string; latest: string; minimumEnd: string; count: number; total: number }

export function shiftPeriod(date: string, interval: WealthInterval, count: number): string {
	const start = periodStart(date, interval);
	if (interval === 'day') return addDays(start, count);
	if (interval === 'week') return addDays(start, count * 7);
	const value = new Date(start);
	if (interval === 'month') value.setUTCMonth(value.getUTCMonth() + count);
	else value.setUTCFullYear(value.getUTCFullYear() + count);
	return value.toISOString().slice(0, 10);
}

export function periodDistance(first: string, last: string, interval: WealthInterval): number {
	if (interval === 'year') return Number(last.slice(0, 4)) - Number(first.slice(0, 4));
	if (interval === 'month') return periodDistance(first, last, 'year') * 12 + Number(last.slice(5, 7)) - Number(first.slice(5, 7));
	return Math.round((Date.parse(periodStart(last, interval)) - Date.parse(periodStart(first, interval))) / (86400000 * (interval === 'week' ? 7 : 1)));
}

/** Keep identical time-slot spacing even when the available history is shorter. */
export function chartRange(viewport: WealthChartViewport, firstDate: string, lastDate: string): WealthChartRange {
	const first = periodStart(firstDate, viewport.interval), latest = periodStart(lastDate, viewport.interval);
	const total = Math.max(1, periodDistance(first, latest, viewport.interval) + 1);
	const count = Math.max(MIN_CHART_PERIODS, Math.min(Math.max(DEFAULT_CHART_PERIODS, total), Math.round(viewport.count)));
	const minimumEnd = shiftPeriod(first, viewport.interval, Math.min(count, total) - 1);
	const requested = periodStart(viewport.end || lastDate, viewport.interval);
	const end = requested < minimumEnd ? minimumEnd : requested > latest ? latest : requested;
	return { start: shiftPeriod(end, viewport.interval, 1 - count), end, first, latest, minimumEnd, count, total };
}

/** Preserve the time beneath the pointer to within one aggregation period. */
export function zoomChartRange(range: WealthChartRange, interval: WealthInterval, delta: number, fraction: number): WealthChartViewport {
	const count = Math.max(MIN_CHART_PERIODS, Math.min(Math.max(DEFAULT_CHART_PERIODS, range.total), Math.round(range.count * Math.exp(Math.max(-300, Math.min(300, delta)) * 0.002))));
	const pointer = Math.max(0, Math.min(1, fraction));
	const anchor = shiftPeriod(range.start, interval, Math.round((range.count - 1) * pointer));
	return { interval, count, end: shiftPeriod(anchor, interval, Math.round((count - 1) * (1 - pointer))) };
}
