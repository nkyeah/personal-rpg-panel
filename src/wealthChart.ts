import { wealthMoney } from './wealth';
import { addDays, periodStart } from './wealthTimeline';
import type { WealthInterval } from './wealthTimeline';
import { chartRange, DEFAULT_CHART_PERIODS, MIN_CHART_PERIODS, shiftPeriod, zoomChartRange } from './wealthChartRange';
import type { WealthChartRange, WealthChartViewport } from './wealthChartRange';

/** Monotone cubic Hermite interpolation keeps segments within their observed values. */
export function smoothWealthPath(points: Array<{ x: number; y: number }>): string {
	if (!points.length) return '';
	const slopes = points.slice(1).map((point, index) => (point.y - points[index]!.y) / (point.x - points[index]!.x));
	const tangents = points.map((_, index) => {
		if (index === 0) return slopes[0] ?? 0;
		if (index === points.length - 1) return slopes[index - 1]!;
		const before = slopes[index - 1]!, after = slopes[index]!;
		return before * after <= 0 ? 0 : 2 / (1 / before + 1 / after);
	});
	for (let index = 0; index < slopes.length; index++) {
		const slope = slopes[index]!;
		if (slope === 0) { tangents[index] = 0; tangents[index + 1] = 0; continue; }
		const a = tangents[index]! / slope, b = tangents[index + 1]! / slope, norm = Math.hypot(a, b);
		if (norm > 3) { tangents[index] = 3 * a / norm * slope; tangents[index + 1] = 3 * b / norm * slope; }
	}
	let path = `M${points[0]!.x},${points[0]!.y}`;
	for (let index = 1; index < points.length; index++) {
		const before = points[index - 1]!, point = points[index]!, step = (point.x - before.x) / 3;
		path += ` C${before.x + step},${before.y + tangents[index - 1]! * step} ${point.x - step},${point.y - tangents[index]! * step} ${point.x},${point.y}`;
	}
	return path;
}

export interface WealthChartPoint { date: string; end?: string; value: number; income?: number; expense?: number; recordedDays?: number }
interface ChartOptions { label: string; rangeLabel: string; cashFlow?: boolean }

/** The surrounding panel stays mounted throughout unit changes, zoom and pan. */
export class WealthChart {
	private host: HTMLElement;
	private svg: SVGSVGElement;
	private readout: HTMLElement;
	private rangeText: HTMLElement;
	private countText: HTMLElement;
	private back: HTMLButtonElement;
	private forward: HTMLButtonElement;
	private observer: ResizeObserver;
	private win: Window;
	private wheelDocument: Document;
	private unwatchWindow?: () => void;
	private points: WealthChartPoint[] = [];
	private slots: Array<WealthChartPoint | undefined> = [];
	private range!: WealthChartRange;
	private width = 900;
	private frame?: number;
	private disposed = false;
	private zoomCount: number;
	private crosshair?: SVGLineElement;
	private markers: SVGCircleElement[][] = [];
	private highlighted = -1;
	private drag?: { pointer: number; x: number; end: string };

	constructor(root: HTMLElement, private provide: (interval: WealthInterval) => WealthChartPoint[], private viewport: WealthChartViewport, private options: ChartOptions) {
		this.zoomCount = viewport.count;
		this.win = root.ownerDocument.defaultView!;
		this.wheelDocument = root.ownerDocument;
		this.host = root.createDiv({ cls: 'rpg-wealth-time-chart' });
		const nav = this.host.createDiv({ cls: 'rpg-wealth-chart-navigation', attr: { 'aria-label': options.rangeLabel } });
		this.back = this.button(nav, '‹', `Previous ${options.rangeLabel.toLowerCase()}`, () => this.pan(-Math.max(1, this.range.count - 1)));
		const range = nav.createDiv({ cls: 'rpg-wealth-chart-window' });
		this.rangeText = range.createSpan(); this.countText = range.createEl('small');
		this.forward = this.button(nav, '›', `Next ${options.rangeLabel.toLowerCase()}`, () => this.pan(Math.max(1, this.range.count - 1)));
		this.button(nav, '↺', `Reset ${options.rangeLabel.toLowerCase()}`, () => this.reset());
		this.svg = root.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
		this.svg.setAttribute('role', 'group'); this.svg.setAttribute('tabindex', '0'); this.svg.setAttribute('aria-label', options.label);
		this.svg.setAttribute('aria-description', 'Click to select this chart, then scroll to zoom. Click outside or press the escape key to return to page scrolling.');
		this.host.appendChild(this.svg);
		this.readout = this.host.createEl('p', { cls: 'rpg-wealth-readout', attr: { role: 'status', 'aria-live': 'polite' } });
		this.wheelDocument.addEventListener('wheel', this.wheel, { passive: false });
		this.unwatchWindow = this.host.onWindowMigrated?.(win => {
			this.wheelDocument.removeEventListener('wheel', this.wheel);
			this.wheelDocument = win.document;
			this.wheelDocument.addEventListener('wheel', this.wheel, { passive: false });
			if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
			this.frame = undefined; this.win = win; this.schedule();
		});
		this.svg.addEventListener('pointerdown', this.pointerDown);
		this.svg.addEventListener('pointermove', this.pointerMove);
		this.svg.addEventListener('pointerup', this.pointerEnd);
		this.svg.addEventListener('pointercancel', this.pointerEnd);
		this.svg.addEventListener('lostpointercapture', this.pointerEnd);
		this.svg.addEventListener('pointerleave', this.hideCrosshair);
		this.svg.addEventListener('keydown', this.keyDown);
		this.observer = new ResizeObserver(() => {
			const width = this.host.clientWidth;
			if (width > 0 && Math.max(260, width) !== this.width) this.schedule();
		});
		this.observer.observe(this.host);
		this.points = this.provide(this.viewport.interval); this.draw();
	}

	setInterval(interval: WealthInterval): void {
		if (this.disposed || interval === this.viewport.interval) return;
		const point = this.slots.filter(point => !!point).at(-1);
		const context = point?.end ?? point?.date ?? this.range.end;
		this.viewport.interval = interval; this.viewport.count = DEFAULT_CHART_PERIODS; this.viewport.end = context;
		this.zoomCount = DEFAULT_CHART_PERIODS;
		this.points = this.provide(interval); this.drag = undefined; this.svg.classList.remove('is-dragging'); this.schedule();
	}

	dispose(): void {
		this.disposed = true; this.observer.disconnect();
		this.unwatchWindow?.(); this.unwatchWindow = undefined;
		if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
		if (this.drag && this.svg.hasPointerCapture(this.drag.pointer)) this.svg.releasePointerCapture(this.drag.pointer);
		this.drag = undefined;
		this.wheelDocument.removeEventListener('wheel', this.wheel);
		this.svg.removeEventListener('pointerdown', this.pointerDown);
		this.svg.removeEventListener('pointermove', this.pointerMove);
		this.svg.removeEventListener('pointerup', this.pointerEnd);
		this.svg.removeEventListener('pointercancel', this.pointerEnd);
		this.svg.removeEventListener('lostpointercapture', this.pointerEnd);
		this.svg.removeEventListener('pointerleave', this.hideCrosshair);
		this.svg.removeEventListener('keydown', this.keyDown);
	}

	private button(root: HTMLElement, text: string, label: string, action: () => void): HTMLButtonElement {
		const button = root.createEl('button', { text, attr: { type: 'button', 'aria-label': label } });
		button.addEventListener('click', action); return button;
	}
	private schedule(): void {
		if (this.disposed || this.frame !== undefined) return;
		this.frame = this.win.requestAnimationFrame(() => { this.frame = undefined; this.draw(); });
	}
	private el<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string>, text?: string): SVGElementTagNameMap[K] {
		const node = this.svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', name);
		for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
		if (text) node.textContent = text;
		this.svg.appendChild(node); return node;
	}
	private x(index: number): number { return 85 + index / (this.range.count - 1) * (this.width - 125); }
	private fraction(clientX: number): number {
		const box = this.svg.getBoundingClientRect();
		return Math.max(0, Math.min(1, ((clientX - box.left) / box.width * this.width - 85) / (this.width - 125)));
	}
	private pan(offset: number): void {
		this.viewport.end = shiftPeriod(this.range.end, this.viewport.interval, offset); this.schedule();
	}
	private reset(): void {
		this.viewport.end = ''; this.viewport.count = DEFAULT_CHART_PERIODS; this.zoomCount = DEFAULT_CHART_PERIODS; this.schedule();
	}
	private wheel = (event: WheelEvent): void => {
		if (this.disposed || !this.svg.contains(this.svg.ownerDocument.activeElement) || !event.deltaY || event.ctrlKey || event.metaKey) return;
		event.preventDefault(); event.stopPropagation();
		const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 240 : 1);
		const overChart = this.svg.contains(event.target as Node | null);
		this.zoom(delta, overChart ? this.fraction(event.clientX) : 0.5);
	};
	private zoom(delta: number, fraction: number): void {
		const current = chartRange(this.viewport, this.range.first, this.range.latest);
		this.zoomCount = Math.max(MIN_CHART_PERIODS, Math.min(Math.max(DEFAULT_CHART_PERIODS, current.total), this.zoomCount * Math.exp(Math.max(-300, Math.min(300, delta)) * 0.002)));
		const change = Math.log(Math.round(this.zoomCount) / current.count) / 0.002;
		Object.assign(this.viewport, zoomChartRange(current, this.viewport.interval, change, fraction)); this.schedule();
	}
	private pointerDown = (event: PointerEvent): void => {
		if (event.button !== 0 || !event.isPrimary) return;
		this.drag = { pointer: event.pointerId, x: event.clientX, end: this.range.end };
		this.svg.setPointerCapture(event.pointerId); this.svg.focus({ preventScroll: true });
		this.svg.classList.add('is-dragging');
	};
	private pointerMove = (event: PointerEvent): void => {
		if (this.drag?.pointer === event.pointerId) {
			const plotWidth = this.svg.getBoundingClientRect().width * (this.width - 125) / this.width;
			const offset = Math.round((this.drag.x - event.clientX) / plotWidth * (this.range.count - 1));
			this.viewport.end = shiftPeriod(this.drag.end, this.viewport.interval, offset); this.schedule();
			return;
		}
		this.showPoint(Math.round(this.fraction(event.clientX) * (this.range.count - 1)));
	};
	private pointerEnd = (event: PointerEvent): void => {
		if (this.drag?.pointer !== event.pointerId) return;
		this.drag = undefined; this.svg.classList.remove('is-dragging');
		if (this.svg.hasPointerCapture(event.pointerId)) this.svg.releasePointerCapture(event.pointerId);
	};
	private keyDown = (event: KeyboardEvent): void => {
		switch (event.key) {
			case 'Escape':
				(this.svg.ownerDocument.activeElement as SVGElement | null)?.blur();
				event.stopPropagation();
				break;
			case 'ArrowLeft': this.pan(-Math.max(1, Math.round(this.range.count / 5))); break;
			case 'ArrowRight': this.pan(Math.max(1, Math.round(this.range.count / 5))); break;
			case '+': case '=': this.zoom(-120, 0.5); break;
			case '-': this.zoom(120, 0.5); break;
			case '0': this.reset(); break;
			default: return;
		}
		event.preventDefault();
	};
	private hideCrosshair = (): void => {
		this.crosshair?.setAttribute('visibility', 'hidden');
		this.markers[this.highlighted]?.forEach(dot => dot.classList.remove('is-preview'));
		this.highlighted = -1;
		this.readout.textContent = ''; this.readout.removeAttribute('title');
	};
	private showPoint(index: number): void {
		if (index === this.highlighted) return;
		this.markers[this.highlighted]?.forEach(dot => dot.classList.remove('is-preview'));
		this.highlighted = index;
		this.markers[index]?.forEach(dot => dot.classList.add('is-preview'));
		const point = this.slots[index], date = shiftPeriod(this.range.start, this.viewport.interval, index);
		const text = !point ? `${date} · No record` : point.income === undefined ? `${point.date} · ${wealthMoney(point.value)}` : `${date} · Income ${wealthMoney(point.income)} · Expenses ${wealthMoney(point.expense ?? 0)}${point.recordedDays === 0 ? ' · No record' : ''}`;
		this.readout.textContent = text; this.readout.title = text;
		this.crosshair?.setAttribute('x1', String(this.x(index))); this.crosshair?.setAttribute('x2', String(this.x(index)));
		this.crosshair?.setAttribute('visibility', 'visible');
	}

	private draw(): void {
		const last = this.points.at(-1)?.date ?? new Date().toISOString().slice(0, 10), first = this.points[0]?.date ?? last;
		this.range = chartRange(this.viewport, first, last); this.viewport.end = this.range.end; this.viewport.count = this.range.count;
		if (Math.round(this.zoomCount) !== this.range.count) this.zoomCount = this.range.count;
		this.width = Math.max(260, this.host.clientWidth || this.width);
		this.svg.setAttribute('viewBox', `0 0 ${this.width} 240`);
		if (this.svg.contains(this.svg.ownerDocument.activeElement)) this.svg.focus({ preventScroll: true });
		this.svg.replaceChildren();
		this.markers = []; this.highlighted = -1;
		this.host.dataset.periods = String(this.range.count); this.host.dataset.start = this.range.start; this.host.dataset.end = this.range.end;
		this.rangeText.textContent = `${this.range.start} – ${addDays(shiftPeriod(this.range.end, this.viewport.interval, 1), -1)}`;
		this.countText.textContent = `${this.range.count} ${this.viewport.interval}s`;
		this.back.disabled = this.range.end <= this.range.minimumEnd; this.forward.disabled = this.range.end >= this.range.latest;
		const byPeriod = new Map(this.points.map(point => [periodStart(point.date, this.viewport.interval), point]));
		this.slots = Array.from({ length: this.range.count }, (_, index) => {
			const date = shiftPeriod(this.range.start, this.viewport.interval, index);
			return byPeriod.get(date) ?? (this.options.cashFlow ? { date, value: 0, income: 0, expense: 0, recordedDays: 0 } : undefined);
		});
		const series: Array<['value' | 'income' | 'expense', string]> = this.options.cashFlow ? [['income', 'income'], ['expense', 'expense']] : [['value', 'balance']];
		const values = this.slots.flatMap(point => point ? series.map(([key]) => point[key] ?? 0) : []);
		const minimum = values.length ? Math.min(...values) : 0, maximum = values.length ? Math.max(...values) : 0;
		const padding = Math.max(100, (maximum - minimum) * 0.1);
		const low = this.options.cashFlow ? 0 : minimum - padding, high = this.options.cashFlow ? Math.max(100, maximum) : maximum + padding;
		const y = (value: number) => 195 - (value - low) / (high - low) * 165;
		for (let tick = 0; tick <= 3; tick++) {
			const value = low + (high - low) * tick / 3;
			this.el('line', { x1: '85', x2: String(this.width - 40), y1: String(y(value)), y2: String(y(value)), class: 'grid' });
			this.el('text', { x: '72', y: String(y(value) + 4), 'text-anchor': 'end' }, (value / 100).toLocaleString('en-US', { maximumFractionDigits: high - low < 1000 ? 2 : 0 }));
		}
		for (const [key, cls] of series) {
			const segments: string[] = []; let segment: Array<{ x: number; y: number }> = [];
			this.slots.forEach((point, index) => {
				if (!point) { if (segment.length) segments.push(smoothWealthPath(segment)); segment = []; return; }
				segment.push({ x: this.x(index), y: y(point[key] ?? 0) });
				const dot = this.el('circle', { cx: String(this.x(index)), cy: String(y(point[key] ?? 0)), r: '3', tabindex: '0', role: 'img', 'aria-label': `${point.date} · ${wealthMoney(point[key] ?? 0)}`, class: `chart-dot is-${cls}` });
				(this.markers[index] ??= []).push(dot);
				if (index === this.range.count - 1) dot.classList.add('is-latest');
				dot.addEventListener('focus', () => this.showPoint(index));
			});
			if (segment.length) segments.push(smoothWealthPath(segment));
			this.el('path', { d: segments.join(' '), class: cls, 'pointer-events': 'none' });
		}
		for (const index of [0, Math.floor((this.range.count - 1) / 2), this.range.count - 1]) {
			const date = shiftPeriod(this.range.start, this.viewport.interval, index);
			this.el('text', { x: String(this.x(index)), y: '225', 'text-anchor': 'middle' }, this.viewport.interval === 'year' ? date.slice(0, 4) : this.viewport.interval === 'month' ? date.slice(0, 7) : date);
		}
		if (!values.length) this.el('text', { x: String(this.width / 2), y: '110', 'text-anchor': 'middle' }, 'No recorded data in this window');
		this.crosshair = this.el('line', { x1: '85', x2: '85', y1: '30', y2: '195', class: 'rpg-wealth-crosshair', visibility: 'hidden', 'pointer-events': 'none' });
		this.hideCrosshair();
	}
}
