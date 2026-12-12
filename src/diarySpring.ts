const MAX_PULL = 178;
const FRICTION = 7.5;
const FREQUENCY = 18;
const SVG = 'http://www.w3.org/2000/svg';

/** The standalone preview keeps its fixed-height track and glow. */
function makeBentRoute(station: HTMLElement, origin: HTMLElement): (x: number, y: number) => void {
	const svg = station.ownerDocument.createElementNS(SVG, 'svg');
	svg.classList.add('rd-bent-route');
	svg.setAttribute('aria-hidden', 'true');
	const path = (role: string) => {
		const line = station.ownerDocument.createElementNS(SVG, 'path');
		line.classList.add(role);
		svg.appendChild(line);
		return line;
	};
	const baseHalo = path('rd-bent-base-halo');
	const beforeHalo = path('rd-bent-halo-before');
	const afterHalo = path('rd-bent-halo-after');
	const stem = path('rd-bent-stem');
	const before = path('rd-bent-before');
	const after = path('rd-bent-after');
	const beforeGold = path('rd-bent-gold-before');
	const afterGold = path('rd-bent-gold-after');
	for (const line of [beforeHalo, afterHalo, beforeGold, afterGold]) line.setAttribute('pathLength', '1');
	station.prepend(svg);
	return (offsetX, offsetY) => {
		const { width, height } = station.getBoundingClientRect();
		if (!width || !height) return;
		const routeY = 151;
		const anchorX = width / 2;
		const x = anchorX + offsetX;
		const y = origin.offsetTop + offsetY;
		const shoulder = Math.min(52, width * .235);
		svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
		const incoming = `M -.5 ${routeY} C ${shoulder} ${routeY}, ${x - shoulder} ${y}, ${x} ${y}`;
		const outgoingCurve = `C ${x + shoulder} ${y}, ${width - shoulder} ${routeY}, ${width + .5} ${routeY}`;
		const outgoing = `M ${x} ${y} ${outgoingCurve}`;
		baseHalo.setAttribute('d', `${incoming} ${outgoingCurve}`);
		beforeHalo.setAttribute('d', incoming);
		afterHalo.setAttribute('d', outgoing);
		before.setAttribute('d', incoming);
		after.setAttribute('d', outgoing);
		beforeGold.setAttribute('d', incoming);
		afterGold.setAttribute('d', outgoing);
		stem.setAttribute('d', `M ${x} ${y} C ${x} ${y + 24}, ${anchorX} ${height - 15}, ${anchorX} ${height}`);
	};
}

/** Drag a single beacon while its position on the chronological route stays fixed. */
export function attachDiarySpring(station: HTMLElement, button: HTMLButtonElement, beacon: HTMLElement, reduced: MediaQueryList, bendRoute?: (x: number, y: number) => void): void {
	const view = station.ownerDocument.defaultView;
	if (!view) return;
	const viewport = station.closest<HTMLElement>('.rd-map-viewport');
	const origin = station.querySelector<HTMLElement>('.rd-station-stem');
	const clock = view.performance;
	let offsetX = 0;
	let offsetY = 0;
	let frame = 0;
	let holding: { id: number; x: number; y: number; baseX: number; baseY: number; moved: boolean; maxX: number } | undefined;
	let suppressClick = false;

	function paint(x: number, y: number): void {
		offsetX = x;
		offsetY = y;
		station.style.setProperty('--rd-pull-x', x + 'px');
		station.style.setProperty('--rd-pull-y', y + 'px');
		station.style.setProperty('--rd-pull-length', Math.hypot(x, y) + 'px');
		station.style.setProperty('--rd-pull-angle', Math.atan2(y, x) + 'rad');
		if ((x || y) && !bendRoute && origin) bendRoute = makeBentRoute(station, origin);
		bendRoute?.(x, y);
	}

	function settle(): void {
		paint(0, 0);
		station.classList.remove('is-elastic');
		frame = 0;
	}

	const recoil = () => {
		const start = clock.now();
		const x = offsetX;
		const y = offsetY;
		const tick = (now: number) => {
			const time = Math.max(0, (now - start) / 1000);
			if (!station.isConnected || reduced.matches || time >= 1.15) {
				settle();
				return;
			}
			// A damped oscillator at rest on release, along the axis back to the fixed point.
			const scale = Math.exp(-FRICTION * time) * (Math.cos(FREQUENCY * time) + FRICTION / FREQUENCY * Math.sin(FREQUENCY * time));
			paint(x * scale, y * scale);
			frame = view.requestAnimationFrame(tick);
		};
		if (reduced.matches) settle();
		else frame = view.requestAnimationFrame(tick);
	};

	beacon.addEventListener('pointerdown', event => {
		if (event.pointerType !== 'mouse' || event.button !== 0 || holding) return;
		event.stopPropagation();
		viewport?.scrollTo({ left: viewport.scrollLeft, behavior: 'auto' });
		if (frame) view.cancelAnimationFrame(frame);
		frame = 0;
		suppressClick = false;
		const distance = Math.hypot(offsetX, offsetY);
		const factor = distance ? -MAX_PULL * Math.log1p(-Math.min(.999, distance / MAX_PULL)) / distance : 1;
		const maxX = station.closest('.rpg-field-notes') ? station.clientWidth * .42 : MAX_PULL;
		holding = { id: event.pointerId, x: event.clientX, y: event.clientY, baseX: offsetX * factor, baseY: offsetY * factor, moved: false, maxX };
		station.classList.add('is-holding');
		beacon.setPointerCapture(event.pointerId);
	});
	beacon.addEventListener('pointermove', event => {
		if (!holding || holding.id !== event.pointerId || !(event.buttons & 1)) return;
		const dx = event.clientX - holding.x;
		const dy = event.clientY - holding.y;
		if (!holding.moved && Math.hypot(dx, dy) < 5) return;
		holding.moved = true;
		suppressClick = true;
		station.classList.add('is-elastic');
		const x = holding.baseX + dx;
		const y = holding.baseY + dy;
		const distance = Math.hypot(x, y);
		const factor = distance > 0 ? MAX_PULL * -Math.expm1(-distance / MAX_PULL) / distance : 1;
		paint(Math.max(-holding.maxX, Math.min(holding.maxX, x * factor)), y * factor);
		event.preventDefault();
	});
	const release = (event: PointerEvent) => {
		if (holding?.id !== event.pointerId) return;
		holding = undefined;
		station.classList.remove('is-holding');
		if (offsetX || offsetY) recoil();
		else settle();
	};
	beacon.addEventListener('pointerup', release);
	beacon.addEventListener('pointercancel', release);
	beacon.addEventListener('lostpointercapture', release);
	button.addEventListener('click', event => {
		if (suppressClick && event.detail > 0) event.stopImmediatePropagation();
		suppressClick = false;
	}, true);
}
