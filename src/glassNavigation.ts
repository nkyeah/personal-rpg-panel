// Equal-size targets stay put. Only the lens moves during a gesture.
type Grip = { id: number; start: number; offset: number; moved: boolean; captor: HTMLElement };
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export class GlassNavigation {
	private readonly buttons: HTMLButtonElement[];
	private readonly lens: HTMLElement;
	private win!: Window;
	private motion!: MediaQueryList;
	private observer!: ResizeObserver;
	private listeners!: AbortController;
	private readonly unwatchWindow?: () => void;
	private grip?: Grip;
	private ignoreClick = false;
	private wheel = { time: -Infinity, delta: 0, committed: false };
	private x = 0;
	private target = 0;
	private speed = 0;
	private cell = 0;
	private frame?: number;
	private lastTime = 0;
	private active = 0;
	private vertical = false;
	private highlighted?: HTMLButtonElement;

	constructor(private nav: HTMLElement, private kind: 'pages' | 'years' | 'menu' = 'pages') {
		this.buttons = Array.from(nav.querySelectorAll<HTMLButtonElement>(':scope > button'));
		nav.classList.add('rpg-glass-rail');
		this.lens = nav.createSpan({ cls: 'rpg-nav-mark', attr: { 'aria-hidden': 'true' } });
		// One filter per panel, shared by the bar and its date controls.
		if (kind === 'pages') installLensFilter(nav, nav.closest<HTMLElement>('.rpg-shell') ?? nav);
		this.bindWindow(nav.ownerDocument.defaultView!);
		this.unwatchWindow = nav.onWindowMigrated?.(win => {
			const next = win.document.defaultView;
			if (!next || next === this.win) return;
			this.unbindWindow();
			this.bindWindow(next);
			this.sync(true);
		});
	}

	private bindWindow(win: NonNullable<Document['defaultView']>): void {
		const nav = this.nav;
		this.win = win;
		this.motion = win.matchMedia('(prefers-reduced-motion: reduce)');
		this.listeners = new win.AbortController();
		const { signal } = this.listeners;
		this.observer = new win.ResizeObserver(() => this.sync(true));
		this.observer.observe(nav);
		this.observer.observe(this.buttons[0]!);
		nav.addEventListener('pointerdown', e => this.start(e), { signal });
		nav.addEventListener('pointermove', e => this.move(e), { signal });
		nav.addEventListener('pointerup', e => this.end(e), { signal });
		for (const name of ['lostpointercapture', 'pointercancel'] as const) {
			nav.addEventListener(name, e => { if (e.pointerId === this.grip?.id) this.cancel(); }, { signal });
		}
		nav.addEventListener('click', e => {
			if (!this.ignoreClick || e.detail === 0) return;
			e.preventDefault(); e.stopImmediatePropagation();
			this.ignoreClick = false;
		}, { capture: true, signal });
		if (this.kind === 'pages') nav.addEventListener('wheel', e => this.scroll(e), { signal, passive: false });
		if (this.kind === 'years') nav.addEventListener('keydown', e => {
			const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
			if (!step || e.altKey || e.ctrlKey || e.metaKey || this.grip) return;
			e.preventDefault(); e.stopPropagation();
			this.commit(clamp(this.active + step, 0, this.buttons.length - 1));
		}, { signal });
		if (this.kind === 'menu') {
			const follow = (e: Event) => {
				const index = this.buttons.indexOf(e.target as HTMLButtonElement);
				if (index < 0 || this.grip || !this.cell) return;
				this.preview(index);
				this.aim(index * this.cell);
			};
			nav.addEventListener('pointerover', follow, { signal });
			nav.addEventListener('focusin', follow, { signal });
			nav.addEventListener('pointerleave', () => {
				if (this.grip) return;
				this.preview(-1); this.aim(this.active * this.cell);
			}, { signal });
		}
		nav.ownerDocument.addEventListener('keydown', e => {
			if (e.key === 'Escape' && this.grip) {
				e.preventDefault(); e.stopPropagation(); this.cancel();
			}
		}, { capture: true, signal });
		this.win.addEventListener('blur', () => this.cancel(), { signal });
		this.motion.addEventListener('change', () => this.sync(true), { signal });
	}

	sync(resized = false): void {
		const first = this.buttons[0]!;
		const box = first.getBoundingClientRect();
		if (!box.width || !box.height) return;
		const vertical = this.win.getComputedStyle(this.nav).flexDirection === 'column';
		const size = vertical ? box.height : box.width;
		const index = this.buttons.findIndex(b => b.matches('[aria-pressed="true"],[aria-checked="true"]'));
		if (index < 0) return;
		if (this.grip && (resized || index !== this.active)) this.release(true);
		const instant = resized || !this.cell || this.cell !== size || this.vertical !== vertical;
		this.vertical = vertical;
		this.cell = size;
		this.active = index;
		if (this.grip) return;
		// Arrow keys can focus an option before the details element emits "toggle".
		const focused = this.kind === 'menu' ? this.buttons.indexOf(this.nav.ownerDocument.activeElement as HTMLButtonElement) : -1;
		const target = focused >= 0 ? focused : index;
		this.preview(focused);
		if (this.kind !== 'pages') {
			this.lens.style.setProperty('--cell-width', box.width + 'px');
			this.lens.style.setProperty('--cell-height', box.height + 'px');
			// Reveal an old year/month inside its rail without scrolling the Obsidian pane.
			const offset = vertical ? 'scrollTop' : 'scrollLeft';
			const visible = (vertical ? this.nav.clientHeight : this.nav.clientWidth) - 2 * (vertical ? first.offsetTop : first.offsetLeft);
			this.nav[offset] = clamp(this.nav[offset], (target + 1) * size - visible, target * size);
		}
		this.aim(target * size, instant);
	}

	dispose(): void {
		this.unwatchWindow?.();
		this.unbindWindow();
	}

	private unbindWindow(): void {
		this.listeners.abort();
		this.observer.disconnect();
		this.release(true);
		if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
		this.frame = undefined;
		this.wheel = { time: -Infinity, delta: 0, committed: false };
	}

	private axis(e: PointerEvent): number {
		return this.vertical ? e.clientY : e.clientX;
	}

	private point(e: PointerEvent): number {
		const first = this.buttons[0]!.getBoundingClientRect();
		return this.axis(e) - (this.vertical ? first.top : first.left) - this.cell / 2;
	}

	private nearest(x: number): number {
		return clamp(Math.round(x / this.cell), 0, this.buttons.length - 1);
	}

	private start(e: PointerEvent): void {
		if (!e.isPrimary || e.button !== 0 || this.grip || !this.cell) return;
		if (this.kind !== 'pages' && e.target === this.nav) return; // Leave the scrollbar and padding alone.
		this.ignoreClick = false;
		const x = this.point(e);
		// Keep the pointer's grab point when the active lens is picked up near an edge.
		const offset = this.nearest(x) === this.active ? x - this.active * this.cell : 0;
		const captor = (e.target as Element).closest<HTMLButtonElement>('button') ?? this.nav;
		captor.setPointerCapture(e.pointerId);
		this.grip = { id: e.pointerId, start: this.axis(e), offset, moved: false, captor };
		this.nav.classList.add('is-held');
		this.aim(this.nearest(x) * this.cell);
		this.preview(this.nearest(x));
	}

	private move(e: PointerEvent): void {
		const grip = this.grip;
		if (!grip || grip.id !== e.pointerId) return;
		const distance = Math.abs(this.axis(e) - grip.start);
		if (!grip.moved) {
			if (distance < 4) return;
			grip.moved = true;
		}
		// Blend out the initial grab offset so releasing over a neighbour always selects it.
		const pointer = this.point(e);
		const raw = pointer - grip.offset * Math.max(0, 1 - 2 * distance / this.cell);
		const limited = clamp(raw, 0, (this.buttons.length - 1) * this.cell);
		this.aim(limited + 10 * Math.tanh((raw - limited) / 56));
		this.preview(this.nearest(pointer));
	}

	private preview(index: number): void {
		if (this.highlighted === this.buttons[index]) return;
		this.highlighted?.classList.remove('is-preview');
		this.highlighted = this.buttons[index];
		this.highlighted?.classList.add('is-preview');
	}

	private release(suppress: boolean): void {
		const grip = this.grip;
		if (!grip) return;
		this.grip = undefined;
		this.ignoreClick = suppress;
		if (grip.captor.hasPointerCapture(grip.id)) grip.captor.releasePointerCapture(grip.id);
		this.nav.classList.remove('is-held');
		this.preview(-1);
	}

	private cancel(): void {
		if (!this.grip) return;
		this.release(true);
		this.aim(this.active * this.cell);
	}

	private end(e: PointerEvent): void {
		const grip = this.grip;
		if (!grip || grip.id !== e.pointerId) return;
		// Pointer capture also delivers releases over the page below the bar.
		const bar = this.nav.getBoundingClientRect();
		const margin = grip.moved ? Math.min(bar.height, bar.width) : 0;
		const outside = this.vertical ? e.clientX < bar.left - margin || e.clientX > bar.right + margin
			: e.clientY < bar.top - margin || e.clientY > bar.bottom + margin;
		if (outside || (this.kind !== 'pages' && (e.clientX < bar.left || e.clientX > bar.right || e.clientY < bar.top || e.clientY > bar.bottom))) {
			this.cancel();
			return;
		}
		if (!grip.moved) {
			this.release(false);
			// A short press uses the button's native click, including keyboard activation.
			if (e.target === this.nav) this.commit(this.nearest(this.point(e)));
			return;
		}
		const next = this.nearest(this.point(e));
		this.release(true);
		this.commit(next);
	}

	private commit(next: number): void {
		if (next !== this.active || this.kind === 'menu') {
			const button = this.buttons[next]!;
			button.focus({ preventScroll: true });
			button.click();
		} else this.aim(this.active * this.cell);
	}

	private scroll(e: WheelEvent): void {
		if (this.grip || e.ctrlKey || e.metaKey || e.altKey) return;
		const shift = e.shiftKey && !e.deltaX;
		const dx = shift ? e.deltaY : e.deltaX;
		if (!dx || (!shift && Math.abs(dx) <= Math.abs(e.deltaY))) return;
		e.preventDefault();
		const state = this.wheel;
		if (e.timeStamp - state.time > 180) { state.delta = 0; state.committed = false; }
		state.time = e.timeStamp;
		if (state.committed) return; // Ignore inertial events from the same trackpad flick.
		state.delta += dx * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.cell : 1);
		if (Math.abs(state.delta) < 38) return;
		state.committed = true;
		this.commit(clamp(this.active + Math.sign(state.delta), 0, this.buttons.length - 1));
	}

	private aim(x: number, instant = false): void {
		this.target = x;
		if (instant || this.motion.matches) {
			if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
			this.frame = undefined; this.speed = 0; this.x = x; this.paint();
		} else if (this.frame === undefined && (this.x !== x || this.speed)) {
			this.lastTime = this.win.performance.now();
			this.frame = this.win.requestAnimationFrame(this.tick);
		}
	}

	private tick = (time: number) => {
		let dt = clamp(time - this.lastTime, 1, 40) / 1000;
		this.lastTime = time;
		// A firm follower while held, then a lighter spring to settle into the slot.
		const omega = this.grip ? 78 : 24;
		const damping = this.grip ? 1 : .79;
		while (dt > 0) {
			const step = Math.min(dt, 1 / 240);
			this.speed += ((this.target - this.x) * omega * omega - 2 * damping * omega * this.speed) * step;
			this.x += this.speed * step;
			dt -= step;
		}
		if (Math.abs(this.x - this.target) < .12 && Math.abs(this.speed) < 3) {
			this.x = this.target; this.speed = 0; this.frame = undefined;
		} else this.frame = this.win.requestAnimationFrame(this.tick);
		this.paint();
	};

	private paint(): void {
		const stretch = Math.min(.16, Math.abs(this.speed) / 11500);
		this.lens.style.translate = (this.vertical ? '0 ' : '') + this.x + 'px';
		this.lens.style.transform = this.vertical ? `scale(${1-stretch*.36},${1+stretch})` : `scale(${1+stretch},${1-stretch*.36})`;
	}
}

/** Chromium samples this map only while the lens is lifted. Red and green encode
 * horizontal and vertical displacement across a capsule with a curved rim. */
function installLensFilter(nav: HTMLElement, scope: HTMLElement): void {
	const doc = nav.ownerDocument;
	const canvas = doc.createElement('canvas');
	canvas.width = 144; canvas.height = 52;
	const ctx = canvas.getContext('2d');
	if (!ctx) return;
	const image = ctx.createImageData(canvas.width, canvas.height);
	for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
		const dx = x + .5 - canvas.width / 2, dy = y + .5 - canvas.height / 2;
		const cap = dx - clamp(dx, -46, 46);
		const distance = Math.hypot(cap, dy);
		const rim = Math.pow(clamp((distance - 14) / 12, 0, 1), 2);
		const i = (y * canvas.width + x) * 4;
		// Keep glyphs sharp in the middle and bend only the curved perimeter.
		image.data[i] = 128 - cap * rim * 4.6;
		image.data[i + 1] = 128 - dy * rim * 4.6;
		image.data[i + 3] = 255;
	}
	ctx.putImageData(image, 0, 0);
	const ns = 'http://www.w3.org/2000/svg';
	const svg = doc.createElementNS(ns, 'svg');
	svg.setAttribute('width', '0'); svg.setAttribute('height', '0');
	svg.setAttribute('aria-hidden', 'true'); svg.classList.add('rpg-lens-filter');
	const filter = doc.createElementNS(ns, 'filter');
	filter.id = 'rpg-lens-' + crypto.randomUUID();
	filter.setAttribute('color-interpolation-filters', 'sRGB');
	filter.setAttribute('x', '0%'); filter.setAttribute('y', '0%');
	filter.setAttribute('width', '100%'); filter.setAttribute('height', '100%');
	const field = doc.createElementNS(ns, 'feImage');
	field.setAttribute('href', canvas.toDataURL());
	field.setAttribute('preserveAspectRatio', 'none'); field.setAttribute('result', 'field');
	const bend = doc.createElementNS(ns, 'feDisplacementMap');
	bend.setAttribute('in', 'SourceGraphic'); bend.setAttribute('in2', 'field');
	bend.setAttribute('xChannelSelector', 'R'); bend.setAttribute('yChannelSelector', 'G');
	bend.setAttribute('scale', '13');
	filter.append(field, bend); svg.append(filter); nav.append(svg);
	scope.style.setProperty('--lens-filter', 'url(#' + filter.id + ')');
}

// The light follows the local pointer. A single delegate covers dynamically built actions.
export function trackButtonLight(root: HTMLElement): () => void {
	const selector = '.rpg-glass-rail,.rpg-panel-mode-toggle,.rpg-atlas-filter,.rpg-dag-tool,.rpg-gear-manage,button,.rpg-wealth-menu > summary,.rd-actions select,input[type=date]';
	let lit: HTMLElement | undefined;
	const clear = () => {
		lit?.style.removeProperty('--glint-x');
		lit?.style.removeProperty('--glint-y');
		lit = undefined;
	};
	const move = (e: PointerEvent) => {
		const target = (e.target as Element).closest<HTMLElement>(selector);
		const surface = target?.closest<HTMLElement>('.rpg-glass-rail') ?? target;
		if (surface !== lit) clear();
		if (!surface || !surface.closest('.rpg-mast,.rpg-dag-toolbar,.rd-actions,.rpg-equip-edit,.rpg-wealth-toolbar,.rpg-gear-manage,.rpg-wealth-menu,.rpg-wealth-year-nav,.rpg-wealth-controls,.rpg-wealth-chart-navigation,.rpg-wealth-detail input[type=date]')) return;
		const box = surface.getBoundingClientRect();
		lit = surface;
		lit.style.setProperty('--glint-x', clamp(e.clientX - box.left, 0, box.width) + 'px');
		lit.style.setProperty('--glint-y', clamp(e.clientY - box.top, 0, box.height) + 'px');
	};
	root.addEventListener('pointermove', move);
	root.addEventListener('pointerleave', clear);
	return () => {
		root.removeEventListener('pointermove', move);
		root.removeEventListener('pointerleave', clear);
		clear();
	};
}
