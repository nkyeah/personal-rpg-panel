import { moneyMinor } from './wealth';
import type { WealthDay } from './wealth';
import { lifetimeSpending } from './wealthTimeline';

export const FIRE_ANNUAL_DAYS = 356;

export interface WealthFireSettings {
	withdrawalRate: number;
	investableAssets: string;
	cashReserve: string;
	essentialMonthly: string;
	savingsMonth: string;
}

export function normalizeWealthFireSettings(value?: unknown, strict = false): WealthFireSettings {
	const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<WealthFireSettings> : {};
	let withdrawalRate = raw.withdrawalRate ?? 3.5;
	if (typeof withdrawalRate !== 'number' || !Number.isFinite(withdrawalRate) || withdrawalRate < 0.1 || withdrawalRate > 10) {
		if (strict) throw new Error('Enter a withdrawal assumption between 0.1% and 10%.');
		withdrawalRate = 3.5;
	}
	const settings: WealthFireSettings = { withdrawalRate, investableAssets: '', cashReserve: '', essentialMonthly: '', savingsMonth: '' };
	for (const key of ['investableAssets', 'cashReserve', 'essentialMonthly'] as const) {
		const input = raw[key];
		if (input === undefined || input === '') continue;
		try {
			if (typeof input !== 'string') throw new Error('Enter amounts as CNY values.');
			const amount = input.trim();
			if (amount) moneyMinor(amount, key === 'investableAssets');
			settings[key] = amount;
		} catch (error) {
			if (strict) throw error;
		}
	}
	if (raw.savingsMonth !== undefined && raw.savingsMonth !== '') {
		if (typeof raw.savingsMonth === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw.savingsMonth)) settings.savingsMonth = raw.savingsMonth;
		else if (strict) throw new Error('Choose a valid savings month.');
	}
	return settings;
}

/** Annual spending follows the displayed daily average and the user's 356-day multiplier. */
export function wealthFireSummary(days: WealthDay[], today: string, balanceMinor: number | null, value?: unknown) {
	const settings = normalizeWealthFireSettings(value);
	const lifetime = lifetimeSpending(days, today);
	const averageDailyMinor = lifetime.average;
	const annual = averageDailyMinor === null ? null : averageDailyMinor * FIRE_ANNUAL_DAYS;
	const annualSpendingMinor = annual !== null && Number.isSafeInteger(annual) ? annual : null;
	const derivedMonthlyMinor = annualSpendingMinor === null ? null : Math.round(annualSpendingMinor / 12);
	const target = annualSpendingMinor && annualSpendingMinor > 0 ? Math.round(annualSpendingMinor / (settings.withdrawalRate / 100)) : null;
	const targetMinor = target !== null && Number.isSafeInteger(target) && target > 0 ? target : null;
	const accountMinor = balanceMinor !== null && Number.isSafeInteger(balanceMinor) ? balanceMinor : null;
	const investableMinor = settings.investableAssets ? moneyMinor(settings.investableAssets, true) : accountMinor;
	const cashMinor = settings.cashReserve ? moneyMinor(settings.cashReserve) : accountMinor === null ? null : Math.max(0, accountMinor);
	const essentialMonthlyMinor = settings.essentialMonthly ? moneyMinor(settings.essentialMonthly) : derivedMonthlyMinor;
	const currentMonth = today.slice(0, 7);
	const savingsMonth = settings.savingsMonth && settings.savingsMonth <= currentMonth ? settings.savingsMonth : currentMonth;
	const monthStart = `${savingsMonth}-01`;
	const nextMonth = new Date(`${monthStart}T00:00:00Z`);
	nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
	const monthEnd = new Date(nextMonth.getTime() - 86400000).toISOString().slice(0, 10);
	const end = monthEnd < today ? monthEnd : today;
	const recorded = days.filter(day => day.date.startsWith(savingsMonth) && day.date <= end);
	const incomeMinor = recorded.reduce((total, day) => total + day.income, 0);
	const expenseMinor = recorded.reduce((total, day) => total + day.expense, 0);
	const surplusMinor = incomeMinor - expenseMinor;
	return {
		annualDays: FIRE_ANNUAL_DAYS,
		averageDailyMinor, annualSpendingMinor, derivedMonthlyMinor, targetMinor, investableMinor,
		progressPercent: investableMinor !== null && targetMinor !== null ? investableMinor / targetMinor * 100 : null,
		cashMinor, essentialMonthlyMinor,
		runwayMonths: cashMinor !== null && essentialMonthlyMinor !== null && essentialMonthlyMinor > 0 ? cashMinor / essentialMonthlyMinor : null,
		withdrawalRate: settings.withdrawalRate,
		savingsMonth, incomeMinor, expenseMinor, surplusMinor,
		savingsRatePercent: incomeMinor > 0 ? surplusMinor / incomeMinor * 100 : null,
		recordedDays: recorded.length,
		calendarDays: Math.max(0, Math.round((Date.parse(end) - Date.parse(monthStart)) / 86400000) + 1),
		investableSource: settings.investableAssets ? 'manual' as const : 'account' as const,
		cashSource: settings.cashReserve ? 'manual' as const : 'account' as const,
		essentialsSource: settings.essentialMonthly ? 'manual' as const : 'average' as const,
	};
}
