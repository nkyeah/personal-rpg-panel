import { moneyMinor, snapshotBalances, validWealthDate, wealthBalances, wealthMoney, wealthSummary } from './wealth';
import type { WealthData } from './wealth';
import type { WealthService } from './wealthService';
import { WealthChart } from './wealthChart';
import { DEFAULT_CHART_PERIODS, MIN_CHART_PERIODS } from './wealthChartRange';
import type { WealthChartViewport } from './wealthChartRange';
import { moduleDataFolder } from './dataFolders';
import { wealthMenu } from './wealthControls';
import { GlassNavigation } from './glassNavigation';
import { wealthActivity } from './wealthActivity';
import { balancePeriods, carryBalanceDays, cashFlowPeriods, INTERVAL_NAMES, lifetimeSpending, monthName, monthsBetween, normalizeWealthViewState } from './wealthTimeline';
import type { WealthInterval, WealthViewState } from './wealthTimeline';
import { normalizeWealthFireSettings, wealthFireSummary } from './wealthFire';
import type { WealthFireSettings } from './wealthFire';
import type { PanelMode } from './panelViewState';

// A sync client may hold a daily file briefly after notifying Obsidian of a change.
const READ_RETRY_DELAYS = [500, 1500, 4000];

type WealthScrollKey = 'calendar' | 'detail' | 'ledger';
export interface WealthPanelViewState {
	page: 'overview' | 'detail';
	date: string;
	start: string;
	end: string;
	activityYear: string;
	month: string;
	asOfDate: string;
	balanceViewport: WealthChartViewport;
	incomeViewport: WealthChartViewport;
	scroll: Partial<Record<WealthScrollKey, { top: number; left: number }>>;
	openSections: string[];
	fireDraft?: WealthFireSettings;
}

function restoredViewport(value: unknown, fallback: WealthChartViewport): WealthChartViewport {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...fallback };
	const viewport = value as Partial<WealthChartViewport>;
	return {
		interval: viewport.interval && Object.keys(INTERVAL_NAMES).includes(viewport.interval) ? viewport.interval : fallback.interval,
		end: viewport.end === '' || validWealthDate(viewport.end) ? viewport.end : fallback.end,
		count: typeof viewport.count === 'number' && Number.isFinite(viewport.count)
			? Math.max(MIN_CHART_PERIODS, Math.min(Number.MAX_SAFE_INTEGER, Math.round(viewport.count))) : fallback.count,
	};
}

export class WealthView {
	private root: HTMLElement | null = null;
	private data: WealthData = { days: [], issues: [] };
	private date = '';
	private start = '';
	private end = '';
	private month = '';
	private activityYear = '';
	private asOfDate = '';
	private balanceViewport: WealthChartViewport = { interval: 'month', end: '', count: DEFAULT_CHART_PERIODS };
	private incomeViewport: WealthChartViewport = { interval: 'day', end: '', count: DEFAULT_CHART_PERIODS };
	private page: 'overview' | 'detail' = 'overview';
	private overviewPosition?: { top: number; left: number; day?: string };
	private mode: PanelMode = 'view';
	private error = '';
	private preferenceError = '';
	private fireDraft?: WealthFireSettings;
	private fireSaving = false;
	private fireFeedback = '';
	private fireHost?: HTMLElement;
	private fireMenuCleanups: Array<() => void> = [];
	private loading = false;
	private loaded = false;
	private visible = true;
	private renderPending = false;
	private dataSettings = '';
	private preferences: WealthViewState;
	private scrollPositions: WealthPanelViewState['scroll'] = {};
	private openSections = new Set<string>();
	private generation = 0;
	private unsubscribe?: () => void;
	private menuCleanups: Array<() => void> = [];
	private charts: WealthChart[] = [];
	private timer?: number;
	private queuedAttempt?: number;
	private midnightTimer?: number;
	private win?: Window;
	constructor(private service: WealthService, private onDayChange: () => void = () => {}) {
		this.preferences = normalizeWealthViewState(service.settings().wealthViewState);
		this.balanceViewport.interval = this.preferences.assetInterval; this.incomeViewport.interval = this.preferences.cashFlowInterval;
		this.activityYear = this.preferences.activityYear; this.month = this.preferences.categoryMonth;
	}
	getViewState(): WealthPanelViewState {
		this.captureLocalState();
		return {
			page: this.page, date: this.date, start: this.start, end: this.end, activityYear: this.activityYear, month: this.month, asOfDate: this.asOfDate,
			balanceViewport: { ...this.balanceViewport }, incomeViewport: { ...this.incomeViewport },
			scroll: Object.fromEntries(Object.entries(this.scrollPositions).map(([key, position]) => [key, { ...position }])),
			openSections: [...this.openSections],
			...(this.fireDraft ? { fireDraft: { ...this.fireDraft } } : {}),
		};
	}
	restoreViewState(value: unknown): void {
		if (!value || typeof value !== 'object' || Array.isArray(value)) return;
		const state = value as Partial<WealthPanelViewState>;
		if (state.page === 'overview' || state.page === 'detail') this.page = state.page;
		for (const key of ['date', 'start', 'end', 'asOfDate'] as const) if (state[key] === '' || validWealthDate(state[key])) this[key] = state[key];
		const preference = normalizeWealthViewState({ activityYear: state.activityYear, categoryMonth: state.month });
		if (typeof state.activityYear === 'string') this.activityYear = preference.activityYear;
		if (typeof state.month === 'string') this.month = preference.categoryMonth;
		this.balanceViewport = restoredViewport(state.balanceViewport, this.balanceViewport);
		this.incomeViewport = restoredViewport(state.incomeViewport, this.incomeViewport);
		// Unit choices are saved immediately and can be newer than a debounced panel snapshot.
		const stored = this.service.settings().wealthViewState;
		if (stored?.assetInterval && Object.keys(INTERVAL_NAMES).includes(stored.assetInterval) && this.balanceViewport.interval !== stored.assetInterval) {
			this.balanceViewport = { interval: stored.assetInterval, end: this.balanceViewport.end, count: DEFAULT_CHART_PERIODS };
		}
		if (stored?.cashFlowInterval && Object.keys(INTERVAL_NAMES).includes(stored.cashFlowInterval) && this.incomeViewport.interval !== stored.cashFlowInterval) {
			this.incomeViewport = { interval: stored.cashFlowInterval, end: this.incomeViewport.end, count: DEFAULT_CHART_PERIODS };
		}
		const latest = normalizeWealthViewState(stored);
		if (latest.activityYear) this.activityYear = latest.activityYear;
		if (latest.categoryMonth) this.month = latest.categoryMonth;
		this.scrollPositions = {};
		if (state.scroll && typeof state.scroll === 'object') for (const key of ['calendar', 'detail', 'ledger'] as const) {
			const position = state.scroll[key];
			if (position && Number.isFinite(position.top) && Number.isFinite(position.left)) this.scrollPositions[key] = { top: Math.max(0, position.top), left: Math.max(0, position.left) };
		}
		this.openSections = new Set(Array.isArray(state.openSections) ? state.openSections.filter(key => ['settings', 'issues', 'fireSettings'].includes(key)) : []);
		this.fireDraft = state.fireDraft && typeof state.fireDraft === 'object' ? normalizeWealthFireSettings(state.fireDraft) : undefined;
		if (this.fireDraft && state.fireDraft) for (const key of ['investableAssets', 'cashReserve', 'essentialMonthly'] as const) {
			if (typeof state.fireDraft[key] === 'string') this.fireDraft[key] = state.fireDraft[key];
		}
	}
	mount(root: HTMLElement): void {
		this.unmount(); this.root = root; this.win = root.ownerDocument.defaultView!;
		root.addEventListener('keydown', this.onDetailKey);
		this.syncPreferences();
		const cached = this.service.cached?.();
		if (cached) this.acceptData(cached);
		if (this.loaded) this.render();
		this.unsubscribe = this.service.subscribe(() => this.queueLoad());
		this.win.addEventListener('focus', this.checkDay);
		root.ownerDocument.addEventListener('visibilitychange', this.checkDay);
		this.scheduleMidnightRefresh();
		void this.load();
	}
	unmount(): void {
		this.captureLocalState();
		this.root?.removeEventListener('keydown', this.onDetailKey);
		this.generation++; this.unsubscribe?.(); this.unsubscribe = undefined; this.cancelLoadTimer();
		this.win?.clearTimeout(this.midnightTimer); this.midnightTimer = undefined;
		this.win?.removeEventListener('focus', this.checkDay);
		this.root?.ownerDocument.removeEventListener('visibilitychange', this.checkDay);
		for (const chart of this.charts.splice(0)) chart.dispose();
		for (const cleanup of this.menuCleanups.splice(0)) cleanup();
		for (const cleanup of this.fireMenuCleanups.splice(0)) cleanup();
		this.fireHost = undefined;
		this.root = null;
	}
	setVisible(visible: boolean): void {
		this.visible = visible;
		if (!this.root) return;
		if (!visible) {
			this.win?.clearTimeout(this.timer); this.timer = undefined;
			return;
		}
		if (this.loaded && this.asOfDate !== this.today()) this.checkDay();
		if (this.queuedAttempt !== undefined && this.timer === undefined) this.queueLoad(this.queuedAttempt);
		if (this.renderPending) this.render();
	}
	setMode(mode: PanelMode): void {
		if (this.mode === mode) return;
		this.mode = mode;
		if (this.page === 'detail') this.render();
		else this.renderFireCards();
	}
	refresh(): Promise<void> { return this.load(); }
	private scheduleMidnightRefresh(): void {
		if (!this.win) return;
		this.win.clearTimeout(this.midnightTimer);
		const now = new Date();
		const midnight = new Date(now); midnight.setHours(24, 0, 0, 0);
		this.midnightTimer = this.win.setTimeout(this.checkDay, midnight.getTime() - now.getTime());
	}
	private checkDay = (): void => {
		if (!this.root) return;
		this.scheduleMidnightRefresh();
		if (!this.loaded || this.asOfDate === this.today()) return;
		if (this.acceptData(this.data)) this.render();
		void this.load();
	};
	private syncPreferences(): boolean {
		const next = normalizeWealthViewState(this.service.settings().wealthViewState);
		const previous = [this.balanceViewport.interval, this.incomeViewport.interval, this.activityYear, this.month];
		if (next.assetInterval !== this.preferences.assetInterval && this.balanceViewport.interval !== next.assetInterval) this.balanceViewport = { interval: next.assetInterval, end: '', count: DEFAULT_CHART_PERIODS };
		if (next.cashFlowInterval !== this.preferences.cashFlowInterval && this.incomeViewport.interval !== next.cashFlowInterval) this.incomeViewport = { interval: next.cashFlowInterval, end: '', count: DEFAULT_CHART_PERIODS };
		if (next.activityYear !== this.preferences.activityYear) this.activityYear = next.activityYear;
		if (next.categoryMonth !== this.preferences.categoryMonth) this.month = next.categoryMonth;
		this.preferences = next;
		return this.balanceViewport.interval !== previous[0] || this.incomeViewport.interval !== previous[1]
			|| this.activityYear !== previous[2] || this.month !== previous[3];
	}
	private cancelLoadTimer(): void {
		this.win?.clearTimeout(this.timer);
		this.timer = undefined; this.queuedAttempt = undefined;
	}
	private queueLoad(attempt = 0): void {
		this.cancelLoadTimer();
		this.queuedAttempt = attempt;
		if (!this.root || !this.win || !this.visible) return;
		const delay = READ_RETRY_DELAYS[attempt - 1] ?? 350;
		this.timer = this.win.setTimeout(() => { void this.load(attempt); }, delay);
	}
	private async load(attempt = 0): Promise<void> {
		this.cancelLoadTimer();
		const version = ++this.generation; this.loading = true; this.error = '';
		if (this.loaded) this.updateStatus(); else this.render();
		let changed = false;
		try {
			const data = await this.service.load(); if (version !== this.generation || !this.root || this.queuedAttempt !== undefined) return;
			changed = this.acceptData(data);
			if (attempt < READ_RETRY_DELAYS.length && this.service.needsReadRetry?.(data)) this.queueLoad(attempt + 1);
		} catch (error) { if (version === this.generation) this.error = error instanceof Error ? error.message : 'Unable to load daily records.'; }
		finally { if (version === this.generation) { this.loading = false; if (changed || !this.loaded) this.render(); else this.updateStatus(); } }
	}
	private acceptData(data: WealthData): boolean {
		const preferencesChanged = this.syncPreferences();
		const settings = this.service.settings(), today = this.today();
		const configuration = JSON.stringify([settings.dataFolder, settings.wealthRecordsFolder, settings.wealthBalanceNote,
			settings.wealthBaselineDate, settings.wealthOpeningBalance, settings.wealthFireSettings]);
		if (this.loaded && this.data === data && this.asOfDate === today && this.dataSettings === configuration && !preferencesChanged) return false;
		const newDay = Boolean(this.asOfDate && this.asOfDate !== today);
		if (newDay || !this.balanceViewport.end) this.balanceViewport.end = today;
		if (newDay || !this.incomeViewport.end) this.incomeViewport.end = today;
		this.data = data;
		this.loaded = true; this.asOfDate = today; this.dataSettings = configuration;
		const recorded = data.days.filter(day => day.date <= today);
		const earliestYear = recorded[0]?.date.slice(0, 4) ?? today.slice(0, 4);
		if (newDay) {
			this.date = today; this.end = today; this.activityYear = today.slice(0, 4); this.month = today.slice(0, 7);
			if (this.preferences.activityYear !== this.activityYear || this.preferences.categoryMonth !== this.month) {
				this.remember({ activityYear: this.activityYear, categoryMonth: this.month });
			}
			this.onDayChange();
		}
		if (!this.activityYear || this.activityYear < earliestYear || this.activityYear > today.slice(0, 4)) this.activityYear = today.slice(0, 4);
		this.date ||= recorded.some(day => day.date === today) ? today : recorded.at(-1)?.date ?? today;
		this.start ||= recorded[0]?.date ?? today; this.end ||= today;
		this.month ||= today.slice(0, 7);
		return true;
	}
	private today(): string { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
	private button(root: HTMLElement, title: string, action: () => void): HTMLButtonElement {
		const button = root.createEl('button', { text: title, attr: { type: 'button' } }); button.disabled = this.loading && !this.loaded; button.addEventListener('click', action); return button;
	}
	private intervalMenu(root: HTMLElement, label: string, viewport: WealthChartViewport, chart: WealthChart): void {
		const intervals: WealthInterval[] = ['day', 'week', 'month', 'year'];
		this.charts.push(chart);
		this.menuCleanups.push(wealthMenu(root, label, viewport.interval, intervals.map(value => ({ value, label: INTERVAL_NAMES[value] })), value => {
			chart.setInterval(value as WealthInterval);
			this.remember(label === 'Asset interval' ? { assetInterval: value as WealthInterval } : { cashFlowInterval: value as WealthInterval });
		}));
	}
	private remember(patch: Partial<WealthViewState>): void {
		void this.service.saveViewState(patch).then(() => this.setPreferenceError(''), error => this.setPreferenceError(`Could not save view preferences. ${error instanceof Error ? error.message : String(error)}`));
	}
	private setPreferenceError(error: string): void {
		this.preferenceError = error;
		this.updateStatus();
	}
	private updateStatus(): void {
		const status = this.root?.querySelector('.rpg-wealth-status');
		if (status) status.textContent = this.loading && !this.loaded ? 'Reading daily records…' : this.error || this.preferenceError;
	}
	private balances() {
		const settings = this.service.settings(), today = this.today();
		const days = this.data.days.filter(day => day.date <= today);
		if (this.data.snapshot && this.data.snapshot.date > today) return [];
		const points = this.data.snapshot ? snapshotBalances(days, this.data.snapshot) : wealthBalances(days, settings.wealthBaselineDate, settings.wealthOpeningBalance);
		if (!this.data.snapshot && validWealthDate(settings.wealthBaselineDate) && settings.wealthBaselineDate <= today && settings.wealthOpeningBalance.trim() && points[0]?.date !== settings.wealthBaselineDate) {
			points.unshift({ date: settings.wealthBaselineDate, minor: moneyMinor(settings.wealthOpeningBalance, true), missingDays: 0 });
		}
		return carryBalanceDays(points, today);
	}
	private render(): void {
		const root = this.root; if (!root) return;
		if (!this.visible) { this.renderPending = true; return; }
		this.renderPending = false;
		this.captureLocalState();
		const chartSelector = '.rpg-wealth-time-chart svg';
		const selectedChart = Array.from(root.querySelectorAll<SVGSVGElement>(chartSelector)).findIndex(svg => svg.contains(root.ownerDocument.activeElement));
		const positions: Array<{ element: HTMLElement; top: number; left: number }> = [];
		for (let element: HTMLElement | null = root; element; element = element.parentElement) positions.push({ element, top: element.scrollTop, left: element.scrollLeft });
		this.renderContent(root);
		root.querySelectorAll<SVGSVGElement>(chartSelector)[selectedChart]?.focus({ preventScroll: true });
		root.querySelectorAll<HTMLElement>('[data-wealth-scroll]').forEach(element => {
			const position = this.scrollPositions[element.dataset.wealthScroll as WealthScrollKey];
			if (position) { element.scrollTop = position.top; element.scrollLeft = position.left; }
		});
		for (const position of positions) { position.element.scrollTop = position.top; position.element.scrollLeft = position.left; }
	}
	private captureLocalState(): void {
		this.root?.querySelectorAll<HTMLElement>('[data-wealth-scroll]').forEach(element => {
			if (element.getClientRects().length) this.scrollPositions[element.dataset.wealthScroll as WealthScrollKey] = { top: element.scrollTop, left: element.scrollLeft };
		});
		this.root?.querySelectorAll<HTMLDetailsElement>('[data-wealth-section]').forEach(element => {
			if (element.open) this.openSections.add(element.dataset.wealthSection!); else this.openSections.delete(element.dataset.wealthSection!);
		});
	}
	private onDetailKey = (event: KeyboardEvent): void => {
		if (this.page !== 'detail' || event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
		if ((event.target as HTMLElement).closest('input, textarea, select')) return;
		event.preventDefault(); event.stopPropagation(); this.showOverview();
	};
	private showDetail(day?: string): void {
		const panel = this.root?.closest<HTMLElement>('.personal-rpg-panel');
		if (panel) this.overviewPosition = { top: panel.scrollTop, left: panel.scrollLeft, day };
		if (day) this.date = day;
		this.page = 'detail'; this.render();
		if (panel) panel.scrollTop = 0;
		this.root?.querySelector<HTMLButtonElement>('.rpg-wealth-toolbar button')?.focus({ preventScroll: true });
	}
	private showOverview(): void {
		const position = this.overviewPosition;
		this.page = 'overview'; this.render();
		const panel = this.root?.closest<HTMLElement>('.personal-rpg-panel');
		if (panel) { panel.scrollTop = position?.top ?? 0; panel.scrollLeft = position?.left ?? 0; }
		const selector = position?.day ? `[data-date="${position.day}"]` : '.rpg-wealth-toolbar button';
		this.root?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
		this.overviewPosition = undefined;
	}
	private renderContent(root: HTMLElement): void {
		for (const cleanup of this.menuCleanups.splice(0)) cleanup();
		for (const cleanup of this.fireMenuCleanups.splice(0)) cleanup();
		this.fireHost = undefined;
		for (const chart of this.charts.splice(0)) chart.dispose();
		root.empty(); root.addClass('rpg-wealth');
		const toolbar = root.createDiv({ cls: 'rpg-wealth-toolbar' });
		const status = toolbar.createDiv({ attr: { role: 'status', 'aria-live': 'polite' }, cls: 'rpg-wealth-status' });
		status.textContent = this.loading && !this.loaded ? 'Reading daily records…' : this.error || this.preferenceError;
		const pageButton = this.button(toolbar, this.page === 'detail' ? 'Back to wealth' : 'Detail', () => this.page === 'detail' ? this.showOverview() : this.showDetail());
		pageButton.createSpan({ text: this.page === 'detail' ? '↙' : '↗', attr: { 'aria-hidden': 'true' } });
		if (this.loading && !this.loaded) return;
		const today = this.today(), lifetime = lifetimeSpending(this.data.days, today), first = lifetime.first ?? today;
		if (this.page === 'detail') { root.createEl('h3', { text: 'Wealth detail' }); this.renderDetail(root, lifetime); return; }
		if (!this.loaded) return;
		const feature = root.createDiv({ cls: 'rpg-wealth-feature' });
		this.fireHost = feature.createDiv({ cls: 'rpg-wealth-fire-layout' }); this.renderFireCards();
		this.renderAssets(feature);
		this.renderActivity(root, lifetime);
		const breakdown = root.createDiv({ cls: 'rpg-wealth-breakdown' });
		const flow = breakdown.createDiv({ cls: 'rpg-wealth-panel rpg-wealth-flow' });
		const flowHeader = flow.createDiv({ cls: 'rpg-wealth-section-heading' }), title = flowHeader.createEl('h3');
		title.createSpan({ text: 'Income', cls: 'rpg-wealth-income' }); title.createSpan({ text: ' & ' }); title.createSpan({ text: 'expenses', cls: 'rpg-wealth-expense' });
		const days = this.data.days.filter(day => day.date <= today);
		const chart = new WealthChart(flow, interval => cashFlowPeriods(days, first, today, interval).map(period => ({ date: period.date, end: period.end, value: period.expense, income: period.income, expense: period.expense, recordedDays: period.recordedDays })), this.incomeViewport, { label: 'Income and expenses over time', rangeLabel: 'Cash flow range', cashFlow: true });
		this.intervalMenu(flowHeader, 'Cash flow interval', this.incomeViewport, chart);
		this.renderCategories(breakdown, first, today);
	}
	private renderFireCards(): void {
		const root = this.fireHost; if (!root) return;
		for (const cleanup of this.fireMenuCleanups.splice(0)) cleanup();
		root.empty(); root.setAttribute('aria-busy', String(this.fireSaving));
		let balance: number | null = null;
		try { balance = this.balances().at(-1)?.minor ?? null; } catch { /* Manual FIRE values can still be used with an invalid balance source. */ }
		const today = this.today(), summary = wealthFireSummary(this.data.days, today, balance, this.service.settings().wealthFireSettings);
		const money = (value: number | null) => value === null ? '—' : wealthMoney(value);
		const percentage = (value: number | null) => value === null ? '—' : `${value.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
		const journey = root.createEl('section', { cls: 'rpg-wealth-panel rpg-wealth-fire-journey', attr: { 'aria-label': 'FIRE journey' } });
		const heading = journey.createDiv({ cls: 'rpg-wealth-section-heading' }); heading.createEl('h3', { text: 'FIRE progress', attr: { title: 'Financial Independence, Retire Early' } });
		const rate = heading.createDiv({ cls: 'rpg-wealth-fire-rate' }); rate.createSpan({ text: 'Withdrawal' });
		if (this.mode === 'edit') {
			this.fireMenuCleanups.push(wealthMenu(rate, 'Withdrawal assumption', String(summary.withdrawalRate), [3, 3.5, 4].map(value => ({ value: String(value), label: `${value}%` })), value => { void this.saveFirePatch({ withdrawalRate: Number(value) }); }));
		} else rate.createSpan({ text: `${summary.withdrawalRate}%` });
		const figure = journey.createDiv({ cls: 'rpg-wealth-fire-figure' }); figure.createEl('strong', { cls: 'rpg-wealth-fire-percent', text: percentage(summary.progressPercent) });
		const amounts = journey.createDiv({ cls: 'rpg-wealth-fire-amounts' });
		for (const [label, value] of [['FIRE assets', summary.investableMinor], ['Target', summary.targetMinor]] as const) {
			const item = amounts.createDiv(); item.createEl('small', { text: label }); item.createEl('strong', { text: money(value) });
		}
		const progress = journey.createEl('progress', { cls: 'rpg-wealth-fire-progress', attr: { max: '100', 'aria-label': 'FIRE target progress' } });
		progress.value = Math.max(0, Math.min(100, summary.progressPercent ?? 0));
		progress.setAttribute('aria-valuetext', summary.progressPercent === null ? 'Annual spending is needed to calculate a target' : percentage(summary.progressPercent));
		const annual = journey.createDiv({ cls: 'rpg-wealth-fire-annual' }); annual.createSpan({ text: 'Estimated annual spending' }); annual.createEl('strong', { text: money(summary.annualSpendingMinor) });
		const side = root.createDiv({ cls: 'rpg-wealth-fire-side' });
		const savings = side.createEl('section', { cls: 'rpg-wealth-panel rpg-wealth-fire-savings', attr: { 'aria-label': 'Savings rate' } });
		const savingsHead = savings.createDiv({ cls: 'rpg-wealth-section-heading' }); savingsHead.createEl('h3', { text: 'Savings rate' });
		const first = [...this.data.days.filter(day => day.date <= today).map(day => day.date.slice(0, 7)), summary.savingsMonth].sort()[0] ?? today.slice(0, 7);
		const months = monthsBetween(first, today.slice(0, 7)).reverse();
		this.fireMenuCleanups.push(wealthMenu(savingsHead, 'Savings month', summary.savingsMonth, months.map(value => ({ value, label: monthName(value) })), value => { void this.saveFirePatch({ savingsMonth: value }); }));
		savings.createEl('strong', { cls: `rpg-wealth-fire-metric${(summary.savingsRatePercent ?? 0) < 0 ? ' is-negative' : ''}`, text: percentage(summary.savingsRatePercent) });
		savings.createEl('p', { cls: 'rpg-wealth-muted', text: `${money(summary.surplusMinor)} net savings · ${summary.recordedDays} / ${summary.calendarDays} days recorded` });
		savings.createEl('small', { cls: 'rpg-wealth-muted', text: `Income ${money(summary.incomeMinor)} · spending ${money(summary.expenseMinor)}` });
		const cash = side.createEl('section', { cls: 'rpg-wealth-panel rpg-wealth-fire-cash', attr: { 'aria-label': 'Cash runway' } });
		cash.createEl('h3', { text: 'Cash runway' });
		cash.createEl('strong', { cls: 'rpg-wealth-fire-metric', text: summary.runwayMonths === null ? '—' : `${summary.runwayMonths.toLocaleString('en-US', { maximumFractionDigits: 1 })} months` });
		cash.createEl('p', { cls: 'rpg-wealth-muted', text: `${money(summary.cashMinor)} cash reserve · ${money(summary.essentialMonthlyMinor)} / month essentials` });
		if (this.mode === 'view') {
			const extra = journey.createEl('details', { cls: 'rpg-wealth-fire-assumptions' });
			extra.createEl('summary', { text: `Target ${money(summary.targetMinor)}` });
			extra.append(rate, amounts, annual);
			for (const section of [savings, cash]) {
				const metric = section.querySelector('.rpg-wealth-fire-metric');
				const details = section.createEl('details', { cls: 'rpg-wealth-fire-context' });
				const trigger = details.createEl('summary');
				if (metric) trigger.append(metric);
				details.append(...Array.from(section.querySelectorAll('.rpg-wealth-muted')));
			}
		}
		root.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = this.fireSaving; });
	}
	private async saveFirePatch(patch: Partial<WealthFireSettings>): Promise<void> {
		if (this.fireSaving) return;
		this.fireSaving = true;
		const focus = this.fireHost?.querySelector('summary:focus')?.getAttribute('aria-label');
		this.fireHost?.setAttribute('aria-busy', 'true');
		this.fireHost?.querySelectorAll<HTMLButtonElement>('button').forEach(button => { button.disabled = true; });
		try {
			await this.service.saveFireSettings({ ...normalizeWealthFireSettings(this.service.settings().wealthFireSettings), ...patch });
			if (this.fireDraft) this.fireDraft = { ...this.fireDraft, ...patch };
			this.setPreferenceError('');
		} catch (error) { this.setPreferenceError(`Could not save FIRE settings. ${error instanceof Error ? error.message : String(error)}`); }
		finally {
			this.fireSaving = false; this.renderFireCards();
			if (focus && this.fireHost?.getClientRects().length) this.fireHost.querySelector<HTMLElement>(`[aria-label="${focus}"]`)?.focus({ preventScroll: true });
		}
	}
	private renderActivity(root: HTMLElement, lifetime: ReturnType<typeof lifetimeSpending>): void {
		const today = this.today(), first = lifetime.first ?? today;
		const activity = root.createDiv({ cls: 'rpg-wealth-panel rpg-wealth-activity' });
		const heading = activity.createDiv({ cls: 'rpg-wealth-section-heading' });
		heading.createEl('h3', { text: 'Cash flow' });
		const layout = activity.createDiv({ cls: 'rpg-wealth-calendar-layout' });
		const calendar = layout.createDiv({ cls: 'rpg-wealth-calendar' });
		calendar.dataset.wealthScroll = 'calendar';
		const years = layout.createDiv({ cls: 'rpg-wealth-year-nav', attr: { role: 'group', 'aria-label': 'Activity year' } });
		const showYear = (year: string) => {
			this.activityYear = year; calendar.empty();
			wealthActivity(calendar, cashFlowPeriods(this.data.days.filter(day => day.date <= today), `${year}-01-01`, `${year}-12-31`, 'day'), today, day => this.showDetail(day));
			years.querySelectorAll<HTMLButtonElement>('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.year === year)));
			yearPicker.sync();
		};
		for (let year = Number(today.slice(0, 4)); year >= Number(first.slice(0, 4)); year--) {
			const value = String(year);
			const button = this.button(years, value, () => { showYear(value); this.remember({ activityYear: value }); });
			button.dataset.year = value;
		}
		const yearPicker = new GlassNavigation(years, 'years');
		this.menuCleanups.push(() => yearPicker.dispose());
		showYear(this.activityYear || today.slice(0, 4));
		const average = heading.createDiv({ cls: 'rpg-wealth-lifetime' });
		average.createSpan({ text: 'Average daily spending' }); average.createEl('strong', { text: lifetime.average === null ? '—' : wealthMoney(lifetime.average) });
		average.createEl('small', { text: lifetime.first ? `${lifetime.first} – ${today} · ${lifetime.calendarDays} calendar days` : 'Add your first daily record to begin.' });
	}
	private renderAssets(root: HTMLElement): void {
		const panel = root.createDiv({ cls: 'rpg-wealth-panel rpg-wealth-assets' });
		const heading = panel.createDiv({ cls: 'rpg-wealth-section-heading' }); heading.createEl('h3', { text: 'Total assets' });
		try {
			const balances = this.balances(), latest = balances.at(-1);
			if (latest) {
				const amount = panel.createEl('strong', { cls: 'rpg-wealth-balance', attr: { title: wealthMoney(latest.minor) } });
				const [currency, value = ''] = wealthMoney(latest.minor).split(' ');
				amount.createSpan({ text: currency + ' ', cls: 'rpg-wealth-currency' });
				amount.append(value);
			} else this.button(panel, 'Set an opening balance in Detail', () => this.showDetail());
			if (latest) panel.createEl('small', { cls: 'rpg-wealth-muted', text: `As of ${latest.date}${latest.missingDays ? ' · Incomplete record coverage' : ''}` });
			const chart = new WealthChart(panel, interval => balancePeriods(balances, interval).map(point => ({ date: point.date, value: point.minor })), this.balanceViewport, { label: 'Total assets over time', rangeLabel: 'Assets range' });
			this.intervalMenu(heading, 'Asset interval', this.balanceViewport, chart);
		} catch { panel.createEl('p', { text: 'Check the opening balance settings.' }); }
	}
	private renderCategories(root: HTMLElement, first: string, today: string): void {
		const panel = root.createDiv({ cls: 'rpg-wealth-panel rpg-wealth-categories' });
		const heading = panel.createDiv({ cls: 'rpg-wealth-section-heading' }); heading.createEl('h3', { text: 'Spending by category' });
		const selected = this.month || today.slice(0, 7);
		const months = [...new Set([...monthsBetween(first.slice(0, 7), today.slice(0, 7)), selected])].sort().reverse();
		const list = panel.createDiv({ cls: 'rpg-wealth-category-list' });
		this.menuCleanups.push(wealthMenu(heading, 'Category month', selected, months.map(value => ({ value, label: monthName(value) })), value => {
			this.month = value; this.remember({ categoryMonth: value }); this.renderCategoryRows(list, value, today);
		}));
		this.renderCategoryRows(list, selected, today);
	}
	private renderCategoryRows(panel: HTMLElement, selected: string, today: string): void {
		panel.empty();
		const sums = new Map<string, number>();
		for (const day of this.data.days.filter(day => day.date.startsWith(selected) && day.date <= today)) for (const entry of day.transactions) if (entry.type === 'expense') sums.set(entry.category, (sums.get(entry.category) ?? 0) + entry.minor);
		const total = [...sums.values()].reduce((sum, minor) => sum + minor, 0);
		if (!sums.size) panel.createEl('p', { cls: 'rpg-wealth-muted', text: 'No recorded expenses for this month.' });
		for (const [name, minor] of [...sums].sort((a, b) => b[1] - a[1])) {
			const row = panel.createDiv({ cls: 'rpg-wealth-category' }); row.createSpan({ text: name });
			row.createEl('meter', { attr: { min: '0', max: String(Math.max(1, total)), value: String(minor), 'aria-label': name } }); row.createSpan({ text: wealthMoney(minor) });
		}
	}
	private renderDetail(root: HTMLElement, lifetime: ReturnType<typeof lifetimeSpending>): void {
		const box = root.createDiv({ cls: 'rpg-wealth-detail', attr: { 'aria-label': 'Wealth detail' } });
		box.dataset.wealthScroll = 'detail';
		const toolbar = box.createDiv({ cls: 'rpg-wealth-controls' }); this.button(toolbar, 'Refresh records', () => { void this.load(); });
		box.createEl('p', { cls: 'rpg-wealth-muted', text: `${lifetime.recordedDays} of ${lifetime.calendarDays} days recorded since ${lifetime.first ?? '—'}. Average daily spending divides recorded expenses by every calendar day through today.` });
		const field = (title: string, value: string, action: (next: string) => void) => {
			const label = toolbar.createEl('label'); label.createSpan({ text: title });
			const input = label.createEl('input', { attr: { type: 'date', 'aria-label': title } }); input.value = value;
			input.addEventListener('change', () => { action(input.value); this.render(); });
		};
		field('Selected day', this.date, value => { this.date = value; }); this.button(toolbar, 'Today', () => { this.date = this.today(); this.render(); });
		field('From', this.start, value => { this.start = value; }); field('To', this.end, value => { this.end = value; });
		const day = this.data.days.find(record => record.date === this.date), cards = box.createDiv({ cls: 'rpg-wealth-daily rpg-wealth-cards' });
		const card = (label: string, value: string) => { const tile = cards.createDiv({ cls: 'rpg-wealth-card' }); tile.createEl('small', { text: label }); tile.createEl('strong', { text: value }); };
		card('Income', wealthMoney(day?.income ?? 0)); card('Expenses', wealthMoney(day?.expense ?? 0)); card('Net cash flow', wealthMoney((day?.income ?? 0) - (day?.expense ?? 0)));
		try {
			const summary = wealthSummary(this.data.days, this.start, this.end);
			box.createEl('p', { text: `Selected period · Income ${wealthMoney(summary.income)} · Expenses ${wealthMoney(summary.expense)} · Net ${wealthMoney(summary.net)} · ${summary.recordedDays}/${summary.calendarDays} days recorded`, cls: 'rpg-wealth-muted' });
		} catch { box.createEl('p', { text: 'Choose a valid start and end date.' }); }
		const snapshot = this.data.snapshot;
		if (snapshot) box.createEl('p', { cls: 'rpg-wealth-muted', text: `Settled balance snapshot ${wealthMoney(snapshot.minor)} on ${snapshot.date}. Earlier asset points are reconstructed from recorded flows. Expected income is excluded.` });
		const ledger = box.createDiv({ cls: 'rpg-wealth-panel' }); ledger.createEl('h3', { text: 'Selected day transactions' });
		ledger.dataset.wealthScroll = 'ledger';
		if (day) {
			this.button(ledger, 'Open source record', () => { void this.service.open(day.path).catch(error => { this.error = String(error); this.render(); }); });
			if (!day.transactions.length) ledger.createEl('p', { text: 'Recorded day with no transactions.' });
			for (const entry of day.transactions) { const row = ledger.createDiv({ cls: 'rpg-wealth-transaction' }); row.createSpan({ text: `${entry.type === 'income' ? 'Income' : 'Expense'} · ${entry.category}` }); row.createSpan({ text: entry.detail }); row.createEl('strong', { text: (entry.type === 'income' ? '+' : '−') + wealthMoney(entry.minor) }); }
		}
		if (this.mode === 'edit') { this.renderFireSettings(box); this.renderSettings(box); }
		if (this.data.issues.length) { const issues = box.createEl('details', { cls: 'rpg-wealth-panel' }); issues.dataset.wealthSection = 'issues'; issues.open = this.openSections.has('issues'); issues.createEl('summary', { text: `${this.data.issues.length} record issues — excluded from calculations` }); for (const issue of this.data.issues) issues.createEl('p', { text: issue }); }
	}
	private renderFireSettings(root: HTMLElement): void {
		const box = root.createEl('details', { cls: 'rpg-wealth-panel rpg-wealth-fire-settings' }); box.dataset.wealthSection = 'fireSettings'; box.open = this.openSections.has('fireSettings');
		box.createEl('summary', { text: 'FIRE plan settings' });
		box.createEl('p', { cls: 'rpg-wealth-muted', text: 'Leave fields empty to use account balance for FIRE assets, positive account balance for cash reserve, and estimated annual spending ÷ 12 for monthly essentials. Cash reserve and FIRE assets are separate views of these funds.' });
		const draft = { ...(this.fireDraft ?? normalizeWealthFireSettings(this.service.settings().wealthFireSettings)) };
		const form = box.createEl('form', { cls: 'rpg-wealth-controls rpg-wealth-fire-form' });
		const feedback = box.createDiv({ cls: 'rpg-wealth-muted', text: this.fireFeedback, attr: { role: 'status' } });
		for (const [key, label, placeholder] of [['investableAssets', 'Net FIRE assets (CNY)', 'Use account balance'], ['cashReserve', 'Cash reserve (CNY)', 'Use positive account balance'], ['essentialMonthly', 'Monthly essentials (CNY)', 'Use annual spending ÷ 12']] as const) {
			const wrapper = form.createEl('label'); wrapper.createSpan({ text: label });
			const input = wrapper.createEl('input', { attr: { type: 'text', inputmode: 'decimal', 'aria-label': label, placeholder } }); input.value = draft[key];
			input.addEventListener('input', () => { draft[key] = input.value; this.fireDraft = { ...draft }; feedback.textContent = ''; this.fireFeedback = ''; });
		}
		const rate = form.createDiv({ cls: 'rpg-wealth-fire-plan-rate' }); rate.createSpan({ text: 'Withdrawal assumption' });
		this.menuCleanups.push(wealthMenu(rate, 'Plan withdrawal assumption', String(draft.withdrawalRate), [3, 3.5, 4].map(value => ({ value: String(value), label: `${value}%` })), value => { draft.withdrawalRate = Number(value); this.fireDraft = { ...draft }; }));
		const submit = form.createEl('button', { text: 'Save FIRE settings', attr: { type: 'submit' } }); submit.disabled = this.loading || this.fireSaving;
		form.setAttribute('aria-busy', String(this.fireSaving));
		form.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button').forEach(control => { control.disabled = this.loading || this.fireSaving; });
		form.addEventListener('submit', event => { event.preventDefault(); if (this.fireSaving) return; void (async () => {
			try {
				const settings = normalizeWealthFireSettings(draft, true); this.fireSaving = true; form.setAttribute('aria-busy', 'true');
				form.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button').forEach(control => { control.disabled = true; });
				await this.service.saveFireSettings(settings); this.fireDraft = undefined; this.fireFeedback = 'FIRE plan saved.'; feedback.textContent = this.fireFeedback;
			} catch (error) { this.fireFeedback = error instanceof Error ? error.message : 'Unable to save FIRE settings.'; feedback.textContent = this.fireFeedback; }
			finally {
				this.fireSaving = false; form.setAttribute('aria-busy', 'false');
				form.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button').forEach(control => { control.disabled = this.loading; }); this.renderFireCards();
			}
		})(); });
	}
	private renderSettings(root: HTMLElement): void {
		const settings = this.service.settings(), box = root.createEl('details', { cls: 'rpg-wealth-panel' }); box.createEl('summary', { text: 'Data source & opening balance' });
		box.dataset.wealthSection = 'settings'; box.open = this.openSections.has('settings');
		if (this.data.snapshot) box.createEl('p', { cls: 'rpg-wealth-muted', text: `${this.data.snapshot.path} is active and takes priority over the manual opening balance below.` });
		const form = box.createEl('form', { cls: 'rpg-wealth-controls' });
		const input = (label: string, value: string, type: string) => { const wrapper = form.createEl('label'); wrapper.createSpan({ text: label }); const el = wrapper.createEl('input', { attr: { type, 'aria-label': label } }); el.value = value; return el; };
		const folder = input('Daily records folder', settings.wealthRecordsFolder, 'text'), date = input('Baseline date', settings.wealthBaselineDate, 'date'), amount = input('Opening balance (CNY)', settings.wealthOpeningBalance, 'text');
		folder.placeholder = moduleDataFolder(settings.dataFolder, 'wealth');
		folder.addEventListener('change', () => { void this.service.save(folder.value.trim(), settings.wealthBaselineDate, settings.wealthOpeningBalance).catch(error => { this.error = String(error); this.render(); }); });
		const submit = form.createEl('button', { text: 'Save wealth settings', attr: { type: 'submit' } }); submit.disabled = this.loading;
		box.createEl('p', { cls: 'rpg-wealth-muted', text: `Opening balance means the balance before transactions on the baseline date. Leave the source folder empty to read ${moduleDataFolder(settings.dataFolder, 'wealth')}. The folder is scanned across all years and months.` });
		const feedback = box.createDiv({ attr: { role: 'status' } });
		form.addEventListener('submit', event => { event.preventDefault(); void (async () => {
			try { if ((date.value || amount.value) && (!validWealthDate(date.value) || !amount.value.trim())) throw new Error('Enter both a baseline date and an opening balance.'); if (amount.value.trim()) moneyMinor(amount.value, true); submit.disabled = true; await this.service.save(folder.value.trim(), date.value, amount.value.trim()); await this.load(); }
			catch (error) { feedback.textContent = error instanceof Error ? error.message : 'Unable to save settings.'; submit.disabled = false; }
		})(); });
	}
}
