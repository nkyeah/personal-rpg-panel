import type { DiaryCandidate } from './diaryExtract';
import { attachDiarySpring } from './diarySpring';

const markers: Record<DiaryCandidate['category'], string> = {
	achievement: '✦',
	experience: '●',
	breakthrough: '◆',
	'turning-point': '▲',
};

type SelectEvent = (id: string, focus?: boolean) => void;
type Trail = { progress: number; frame?: number; painted: Set<HTMLElement> };
const trails = new WeakMap<HTMLElement, Trail>();

type RoutePoint = { stem: HTMLElement; x: number; y: number; dx: number; dy: number };
type RouteEdge = { base: SVGPathElement; lit: SVGPathElement; fraction: number };
const curves = new WeakMap<HTMLElement, DiaryCurves>();
const svgNamespace = 'http://www.w3.org/2000/svg';

/** One cubic per pair of beacons. Different widths and rises never meet at a mask seam. */
class DiaryCurves {
	private readonly points: RoutePoint[] = [];
	private readonly edges: RouteEdge[] = [];
	private readonly svg: SVGSVGElement;

	constructor(track: HTMLElement) {
		this.svg = track.ownerDocument.createElementNS(svgNamespace, 'svg');
		this.svg.classList.add('rd-route-curves');
		this.svg.setAttribute('aria-hidden', 'true');
		track.classList.add('rd-continuous');
		track.append(this.svg);
	}

	add(stem: HTMLElement): (dx: number, dy: number) => void {
		const point = { stem, x: 0, y: 0, dx: 0, dy: 0 };
		const index = this.points.push(point) - 1;
		if (index) {
			const base = stem.ownerDocument.createElementNS(svgNamespace, 'path');
			const lit = stem.ownerDocument.createElementNS(svgNamespace, 'path');
			base.classList.add('rd-route-base');
			lit.classList.add('rd-route-lit');
			lit.setAttribute('pathLength', '1');
			this.svg.append(base, lit);
			this.edges.push({ base, lit, fraction: -1 });
		}
		return (dx, dy) => {
			point.dx = dx;
			point.dy = dy;
			this.draw(index - 1);
			this.draw(index);
		};
	}

	resize(): void {
		const rect = this.svg.getBoundingClientRect();
		if (!rect.width || !rect.height) return;
		for (const point of this.points) {
			const anchor = point.stem.getBoundingClientRect();
			point.x = anchor.left - rect.left;
			point.y = anchor.top - rect.top;
		}
		for (let i = 0; i < this.edges.length; i++) this.draw(i);
	}

	private draw(index: number): void {
		const edge = this.edges[index];
		if (!edge) return;
		const a = this.points[index]!, b = this.points[index + 1]!;
		const x0 = a.x + a.dx, y0 = a.y + a.dy;
		const x1 = b.x + b.dx, y1 = b.y + b.dy;
		const handle = (x1 - x0) * .39;
		const curve = `M ${x0} ${y0} C ${x0 + handle} ${y0}, ${x1 - handle} ${y1}, ${x1} ${y1}`;
		edge.base.setAttribute('d', curve);
		edge.lit.setAttribute('d', curve);
	}

	reveal(progress: number): void {
		this.edges.forEach((edge, index) => {
			const fraction = Math.max(0, Math.min(1, progress - index));
			if (edge.fraction === fraction) return;
			edge.fraction = fraction;
			edge.lit.setAttribute('visibility', fraction ? 'visible' : 'hidden');
			edge.lit.setAttribute('stroke-dasharray', fraction === 1 ? 'none' : fraction + ' 1');
		});
	}
}

export function resizeDiaryRoute(viewport: HTMLElement): void {
	curves.get(viewport)?.resize();
}

export function diaryTitleStyle(title: string): string {
	if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u.test(title)) return 'rd-cjk-label';
	return title.length > 25 ? 'rd-long-label' : '';
}

function finalTrailFraction(index: number, selected: number): number {
	if (selected < 0 || index < selected) return 1;
	return index === selected ? .5 : 0;
}

function clearTrailPaint(station: HTMLElement): void {
	delete station.dataset.trailMoving;
	for (const name of ['--rd-trail-inset', '--rd-trail-before', '--rd-trail-after']) {
		station.style.removeProperty(name);
	}
}

/** Move a single highlighted edge across consecutive stations, including unequal-width segments. */
function travelTrail(viewport: HTMLElement, stations: HTMLElement[], active: number, animate: boolean): void {
	const view = viewport.ownerDocument.defaultView;
	const route = curves.get(viewport);
	const prior = trails.get(viewport);
	const destination = active < 0 ? stations.length : active + .5;
	const state = prior ?? { progress: destination, painted: new Set<HTMLElement>() };
	trails.set(viewport, state);
	if (state.frame !== undefined) view?.cancelAnimationFrame(state.frame);
	const settle = () => {
		for (const station of state.painted) clearTrailPaint(station);
		state.painted.clear();
		state.progress = destination;
		route?.reveal(destination - .5);
		state.frame = undefined;
	};
	const reduced = view?.matchMedia('(prefers-reduced-motion: reduce)');
	if (!view || !animate || reduced?.matches || !stations.length || !viewport.clientWidth || state.progress === destination) {
		settle();
		return;
	}

	const firstLeft = stations[0]!.getBoundingClientRect().left;
	const segments = stations.map(station => {
		const box = station.getBoundingClientRect();
		return { station, start: box.left - firstLeft, width: box.width };
	});
	const position = (progress: number) => {
		const index = Math.min(Math.floor(progress), segments.length - 1);
		const segment = segments[index]!;
		return segment.start + (progress - index) * segment.width;
	};
	const initial = state.progress;
	const from = position(initial);
	const to = position(destination);
	const duration = Math.min(820, 350 + Math.abs(to - from) * .45);
	const start = view.performance.now();
	const paint = (progress: number) => {
		if (route) {
			// Normalize each whole curve by arc length, so the sweep never changes speed at a cell boundary.
			state.progress = initial + (destination - initial) * progress;
			route.reveal(state.progress - .5);
			return;
		}
		const edge = from + (to - from) * progress;
		for (const [index, { station, start, width }] of segments.entries()) {
			const fraction = Math.max(0, Math.min(1, (edge - start) / width));
			if (fraction > 0) state.progress = index + fraction;
			if (fraction === finalTrailFraction(index, active)) {
				if (state.painted.delete(station)) clearTrailPaint(station);
				continue;
			}
			state.painted.add(station);
			station.dataset.trailMoving = '';
			station.style.setProperty('--rd-trail-inset', (100 * (1 - fraction)) + '%');
			station.style.setProperty('--rd-trail-before', String(Math.min(1, fraction * 2)));
			station.style.setProperty('--rd-trail-after', String(Math.max(0, fraction * 2 - 1)));
		}
	};
	const tick = (now: number) => {
		const time = Math.max(0, (now - start) / duration);
		if (time >= 1 || !viewport.isConnected || reduced?.matches) {
			settle();
			return;
		}
		const eased = time * time * (3 - 2 * time);
		paint(eased);
		state.frame = view.requestAnimationFrame(tick);
	};
	// The selection and detail change immediately. Paint the current edge before the browser draws them.
	paint(0);
	state.frame = view.requestAnimationFrame(tick);
}

function enableMousePan(viewport: HTMLElement): void {
	let drag: { id: number; origin: number; scroll: number; panning: boolean } | undefined;
	let suppressClick = false;
	viewport.addEventListener('pointerdown', event => {
		suppressClick = false;
		if (event.pointerType !== 'mouse' || event.button !== 0 || viewport.scrollWidth <= viewport.clientWidth) return;
		viewport.scrollTo({ left: viewport.scrollLeft, behavior: 'auto' });
		drag = { id: event.pointerId, origin: event.clientX, scroll: viewport.scrollLeft, panning: false };
	});
	viewport.addEventListener('pointermove', event => {
		if (!drag || event.pointerId !== drag.id || !(event.buttons & 1)) return;
		const distance = event.clientX - drag.origin;
		if (!drag.panning && Math.abs(distance) < 8) return;
		if (!drag.panning) {
			viewport.setPointerCapture(event.pointerId);
			drag.panning = true;
			suppressClick = true;
			viewport.classList.add('is-panning');
		}
		event.preventDefault();
		viewport.scrollLeft = drag.scroll - distance;
	});
	const finish = () => {
		drag = undefined;
		viewport.classList.remove('is-panning');
	};
	viewport.addEventListener('pointerup', finish);
	viewport.addEventListener('pointercancel', finish);
	viewport.addEventListener('lostpointercapture', finish);
	viewport.addEventListener('pointerleave', () => { if (!drag?.panning) finish(); });
	viewport.addEventListener('click', event => {
		if (!suppressClick || !event.detail) return;
		suppressClick = false;
		event.stopPropagation();
	}, true);
}

function eventButton(parent: HTMLElement, event: DiaryCandidate, selected: string, select: SelectEvent, reduced?: MediaQueryList, bendRoute?: (x: number, y: number) => void): HTMLButtonElement {
	const button = parent.createEl('button', {
		cls: 'rd-stop',
		attr: {
			type: 'button', 'data-diary-event': event.id, 'data-importance': event.importance,
			'data-category': event.category, 'aria-pressed': String(event.id === selected),
			'aria-label': 'View event: ' + event.title,
		},
	});
	const beacon = button.createSpan({ cls: 'rd-beacon', text: markers[event.category], attr: { 'aria-hidden': 'true' } });
	if (reduced) attachDiarySpring(parent, button, beacon, reduced, bendRoute);
	const body = button.createSpan({ cls: 'rd-row-body' });
	if (event.date) {
		const date = body.createEl('time', { cls: 'rd-date', text: event.date, attr: { datetime: event.date } });
		if (event.importance === 'milestone' && parent.classList.contains('rd-station')) {
			date.createSpan({ cls: 'rd-milestone-label', text: 'Milestone' });
		}
	}
	body.createEl('strong', { cls: diaryTitleStyle(event.title), text: event.title });
	button.addEventListener('click', () => select(event.id, true));
	return button;
}

export function renderDiaryRoute(parent: HTMLElement, events: DiaryCandidate[], selected: string, select: SelectEvent): HTMLElement {
	const viewport = parent.createDiv({ cls: 'rd-map-viewport', attr: { role: 'region', 'aria-label': 'Event route', tabindex: '0' } });
	enableMousePan(viewport);
	const reduced = viewport.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)');
	const map = viewport.createDiv({ cls: 'rd-map-track' });
	const route = map.closest('.rpg-field-notes') ? new DiaryCurves(map) : undefined;
	if (route) curves.set(viewport, route);
	map.style.setProperty('--rd-count', String(Math.max(4, events.length)));
	map.classList.toggle('rd-compact', events.length > 10);
	let year = '';
	let chapter = map;
	for (const [index, event] of events.entries()) {
		const key = event.date.slice(0, 4);
		if (year !== key) {
			year = key;
			chapter = map.createDiv({ cls: 'rd-map-chapter', attr: { role: 'group', 'aria-label': year } });
			chapter.createEl('h4', { cls: 'rd-year', text: year });
		}
		const stop = chapter.createDiv({
			cls: 'rd-station ' + (index % 2 ? 'is-south' : 'is-north'),
			attr: { 'data-importance': event.importance },
		});
		if (index === 0) stop.classList.add('rd-first');
		if (index === events.length - 1) stop.classList.add('rd-last');
		const stem = stop.createSpan({ cls: 'rd-station-stem', attr: { 'aria-hidden': 'true' } });
		const tether = stop.createSpan({ cls: 'rd-elastic-thread', attr: { 'aria-hidden': 'true' } });
		tether.createSpan({ cls: 'rd-elastic-origin' });
		eventButton(stop, event, selected, select, reduced, route?.add(stem));
	}
	route?.resize();
	updateDiaryRoute(viewport, selected);
	const positions = new Map(events.map((event, index) => [event.id, index]));
	viewport.addEventListener('keydown', event => {
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const key = event.key;
		const direction = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
		if (!direction && key !== 'Home' && key !== 'End') return;
		const focused = (event.target as HTMLElement).closest<HTMLElement>('[data-diary-event]');
		const active = positions.get(focused?.dataset.diaryEvent ?? viewport.dataset.active ?? '');
		const index = key === 'Home' ? 0 : key === 'End' ? events.length - 1 : active === undefined ? 0 : active + direction;
		if (!events[index]) return;
		event.preventDefault();
		select(events[index].id, true);
	});
	return viewport;
}

/** Keep the track in place so selection and movement can animate across adjacent stops. */
export function updateDiaryRoute(section: HTMLElement, selected: string, animate = false): void {
	const viewport = section.matches('.rd-map-viewport') ? section : section.querySelector<HTMLElement>('.rd-map-viewport');
	if (!viewport) return;
	const nodes = Array.from(viewport.querySelectorAll<HTMLElement>('[data-diary-event]'));
	const active = nodes.findIndex(node => node.dataset.diaryEvent === selected);
	viewport.dataset.active = selected;
	const stations: HTMLElement[] = [];
	for (const [index, node] of nodes.entries()) {
		node.setAttribute('aria-pressed', String(index === active));
		const segment = node.parentElement;
		if (segment) {
			stations.push(segment);
			segment.dataset.trail = active < 0 || index < active ? 'passed' : index === active ? 'active' : 'ahead';
		}
	}
	travelTrail(viewport, stations, active, animate);
}

export function alignDiaryAnnotation(viewport: HTMLElement, connector: HTMLElement): void {
	const anchor = viewport.querySelector<HTMLElement>('.rd-station[data-trail=active] .rd-station-stem');
	if (!anchor || !viewport.clientWidth) {
		connector.hidden = true;
		return;
	}
	const frame = viewport.getBoundingClientRect();
	const x = anchor.getBoundingClientRect().left;
	connector.hidden = x < frame.left + 6 || x > frame.right - 6;
	if (!connector.hidden) {
		connector.style.setProperty('--rd-note-x', (x - connector.getBoundingClientRect().left) + 'px');
	}
}
