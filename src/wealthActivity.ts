import { wealthMoney } from './wealth';
import type { CashFlowPeriod } from './wealthTimeline';
import { heatIntensity, heatLightness, monthName } from './wealthTimeline';

export function wealthActivity(root: HTMLElement, periods: CashFlowPeriod[], today: string, openDay: (date: string) => void): void {
	const maximum = periods.reduce((max, period) => Math.max(max, Math.abs(period.income - period.expense)), 0);
	const groups = new Map<string, CashFlowPeriod[]>();
	for (const period of periods) {
		const year = period.date.slice(0, 4);
		const group = groups.get(year) ?? []; group.push(period); groups.set(year, group);
	}
	for (const [year, group] of groups) {
		const row = root.createDiv({ cls: 'rpg-wealth-activity-year' });
		const padding = group[0] ? (new Date(group[0].date).getUTCDay() + 6) % 7 : 0;
		const columnsInYear = Math.ceil((padding + group.length) / 7);
		const months = row.createDiv({ cls: 'rpg-wealth-activity-months', attr: { 'aria-hidden': 'true' } });
		months.style.gridTemplateColumns = `repeat(${columnsInYear}, minmax(0, 1fr))`;
		const columns = new Set<number>();
		group.forEach((period, index) => {
			const column = Math.floor((padding + index) / 7) + 1;
			if ((index === 0 || period.date.endsWith('-01')) && !columns.has(column)) {
				const label = months.createSpan({ text: monthName(period.date.slice(0, 7)).slice(0, 3) }); label.style.gridColumn = String(column); columns.add(column);
			}
		});
		const weekdays = row.createDiv({ cls: 'rpg-wealth-weekdays', attr: { 'aria-label': 'Weekdays, Monday first' } });
		for (const [index, label, name] of [[1, 'Mon', 'Monday'], [3, 'Wed', 'Wednesday'], [5, 'Fri', 'Friday'], [7, 'Sun', 'Sunday']] as const) {
			const day = weekdays.createSpan({ text: label, attr: { title: name, 'data-weekday': name } }); day.style.gridRow = String(index);
		}
		const grid = row.createDiv({ cls: 'rpg-wealth-activity-grid', attr: { role: 'group', 'aria-label': `${year} cash flow, Monday first` } });
		const tip = row.createDiv({ cls: 'rpg-wealth-day-tooltip', attr: { popover: 'manual', 'aria-hidden': 'true' } });
		tip.hidden = true;
		const hide = () => { tip.hidePopover?.(); tip.hidden = true; };
		const show = (event: Event) => {
			const cell = (event.target as HTMLElement).closest<HTMLElement>('[data-date]');
			if (!cell) { hide(); return; }
			tip.textContent = cell.getAttribute('aria-label');
			tip.hidden = false; tip.showPopover?.();
			const anchor = cell.getBoundingClientRect(), box = tip.getBoundingClientRect(), doc = root.ownerDocument.documentElement;
			tip.style.left = `${Math.max(4, Math.min(anchor.left, doc.clientWidth - box.width - 4))}px`;
			tip.style.top = `${anchor.top >= box.height + 8 ? anchor.top - box.height - 6 : Math.min(anchor.bottom + 6, doc.clientHeight - box.height - 4)}px`;
		};
		grid.addEventListener('pointerover', show);
		grid.addEventListener('focusin', show);
		grid.addEventListener('pointerleave', hide);
		grid.addEventListener('focusout', hide);
		const cells: HTMLElement[] = [];
		const activate = (cell: HTMLElement) => {
			if (!cell.dataset.date || cell.getAttribute('role') !== 'button') return;
			hide(); openDay(cell.dataset.date);
		};
		grid.addEventListener('click', event => activate(event.target as HTMLElement));
		grid.addEventListener('focusin', event => {
			const cell = event.target as HTMLElement;
			if (!cell.dataset.date) return;
			const previous = grid.querySelector<HTMLElement>('[tabindex="0"]');
			if (previous) previous.tabIndex = -1;
			cell.tabIndex = 0;
		});
		grid.addEventListener('keydown', event => {
			const cell = event.target as HTMLElement;
			if (event.key === 'Escape') { hide(); return; }
			if (event.key === 'Enter' || event.key === ' ') {
				event.preventDefault(); activate(cell); return;
			}
			const offsets: Record<string, number> = { ArrowLeft: -7, ArrowRight: 7, ArrowDown: 1, ArrowUp: -1 };
			const delta = offsets[event.key];
			if (delta) { event.preventDefault(); cells[cells.indexOf(cell) + delta]?.focus(); }
		});
		row.addEventListener('wheel', hide, { passive: true });
		grid.style.gridTemplateColumns = `repeat(${columnsInYear}, minmax(0, 1fr))`; grid.style.aspectRatio = `${columnsInYear} / 7`;
		for (let index = 0; index < padding; index++) grid.createSpan({ cls: 'rpg-wealth-activity-padding' });
		for (const period of group) {
			const net = period.income - period.expense;
			const kind = !period.recordedDays ? period.date < today ? 'past' : 'missing' : net > 0 ? 'positive' : net < 0 ? 'negative' : 'neutral';
			const range = period.date === period.end ? period.date : `${period.date} – ${period.end}`;
			const description = `${range}\nExpenses ${wealthMoney(period.expense)}\nIncome ${wealthMoney(period.income)}${period.recordedDays ? '' : '\nNo record'}`;
			const cell = grid.createSpan({ cls: `rpg-wealth-activity-cell is-${kind}`, attr: { role: period.recordedDays ? 'button' : 'img', tabindex: '-1', 'aria-label': description, 'data-date': period.date, 'data-state': kind } });
			cells.push(cell);
			if (net && period.recordedDays) {
				const lightness = heatLightness(net, maximum);
				cell.style.backgroundColor = `hsl(${net > 0 ? '155 33%' : '13 56%'} ${lightness}%)`;
				cell.dataset.intensity = String(heatIntensity(net, maximum)); cell.dataset.lightness = String(lightness);
			}
		}
		const entry = cells.find(cell => cell.dataset.date === today) ?? cells.find(cell => cell.getAttribute('role') === 'button') ?? cells[0];
		if (entry) entry.tabIndex = 0;
	}
	const legend = root.createDiv({ cls: 'rpg-wealth-activity-legend' });
	for (const [kind, label] of [['missing', 'Today / future unrecorded'], ['neutral', 'Balanced / past unrecorded'], ['negative', 'Expenses > income'], ['positive', 'Income > expenses']]) {
		const entry = legend.createSpan(); entry.createSpan({ cls: `rpg-wealth-activity-cell is-${kind}` }); entry.createSpan({ text: label });
	}
	legend.createSpan({ cls: 'rpg-wealth-intensity', text: 'Lower amount' });
	legend.createSpan({ cls: 'rpg-wealth-intensity-scale', attr: { 'aria-hidden': 'true' } });
	legend.createSpan({ cls: 'rpg-wealth-intensity', text: 'Higher amount' });
}
