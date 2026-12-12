import { paintSphere, type ProjectPoint, type SphereLine } from './technologySphereCanvas';
import {
	arc, axisRotation, childPoint, clamp, face, front, identity, interpolateRotation, inverse, mixPoint,
	multiply, normalized, overviewPoint, projection, right, rotate, up, type Rotation, type Vector,
} from './technologySphereGeometry';

interface Topic { id: string; name: string; type?: string }
export interface SphereScene {
	path: readonly string[];
	topics: readonly Topic[];
	parent?: Topic;
	links: readonly { source: string; target: string }[];
	selectedId?: string | null;
}

type LabelSide = 'left' | 'right' | 'above' | 'below';
const leftFirst: LabelSide[] = ['left', 'right', 'above', 'below'];
const rightFirst: LabelSide[] = ['right', 'left', 'above', 'below'];

interface Marker {
	id: string;
	label: HTMLSpanElement;
	element: HTMLElement;
	position: Vector;
	parent: boolean;
	side?: LabelSide;
	obstructedAt?: number;
}
interface Level {
	home: Rotation;
	camera: Rotation;
	zoom: number;
	anchor?: Vector;
	positions: Map<string, Vector>;
}

interface Bounds { left: number; right: number; top: number; bottom: number }

function overlaps(a: Bounds, b: Bounds): boolean {
	return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

const ease = (value: number) => value * value * (3 - 2 * value);

export class TechnologySphere {
	readonly element: HTMLDivElement;
	private window!: NonNullable<Document['defaultView']>;
	private readonly canvas: HTMLCanvasElement;
	private readonly labels: HTMLDivElement;
	private readonly context: CanvasRenderingContext2D | null;
	private observer!: ResizeObserver;
	private themeObserver!: MutationObserver;
	private handlers!: AbortController;
	private reducedMotion!: MediaQueryList;
	private readonly unwatchWindow?: () => void;
	private readonly levels = new Map<string, Level>();
	private scene?: SphereScene;
	private level?: Level;
	private levelKey = '';
	private markers: Marker[] = [];
	private edges: { a: Marker; b: Marker; parent: boolean; points: Vector[] }[] = [];
	private markerSignature = '';
	private camera = identity;
	private zoom = 1;
	private targetZoom = 1;
	private width = 0;
	private height = 0;
	private active = false;
	private light = false;
	private hovering = '';
	private requestId: number | undefined;
	private spread = 1;
	private motion?: { start: number; from: Rotation; to: Rotation; unfold: boolean };
	private pointer?: { id: number; x: number; y: number; time: number; dx: number; dy: number; moved: boolean };
	private coast?: { time: number; dx: number; dy: number };
	private suppressClick = 0;

	constructor(host: HTMLElement, private readonly onActivate: (id: string) => void, private readonly onHighlight?: (id: string) => void) {
		const doc = host.ownerDocument;
		this.element = doc.createElement('div');
		this.element.className = 'rpg-sphere';
		this.element.tabIndex = 0;
		this.element.setAttribute('aria-label', 'Technology sphere. Drag or use arrow keys to rotate. Use Ctrl and the mouse wheel, or plus or minus, to zoom.');
		this.canvas = doc.createElement('canvas');
		this.canvas.className = 'rpg-sphere-canvas';
		this.canvas.setAttribute('aria-hidden', 'true');
		this.context = this.canvas.getContext('2d');
		this.labels = doc.createElement('div');
		this.labels.className = 'rpg-sphere-nodes';
		this.element.append(this.canvas, this.labels);
		host.append(this.element);
		this.bindWindow(doc.defaultView!);
		void doc.fonts.ready.then(() => this.requestDraw());
		this.unwatchWindow = this.element.onWindowMigrated?.(win => {
			const next = win.document.defaultView;
			if (!next || next === this.window) return;
			if (this.motion) this.motion.start += next.performance.now() - this.window.performance.now();
			this.unbindWindow();
			this.pointer = undefined;
			this.highlight('');
			this.element.classList.remove('is-dragging');
			this.width = 0; this.height = 0;
			this.bindWindow(next);
			this.resize();
		});
	}

	update(scene: SphereScene): void {
		const key = JSON.stringify(scene.path);
		const changed = key !== this.levelKey;
		if (changed) {
			const entering = this.level !== undefined;
			if (this.level) {
				this.level.camera = this.motion?.to ?? this.camera;
				this.level.zoom = this.targetZoom;
			}
			const clicked = this.markers.find(marker => !marker.parent && marker.id === scene.parent?.id);
			let level = this.levels.get(key);
			const visited = Boolean(level);
			if (!level || (clicked && level.anchor !== clicked.position)) {
				const anchor = scene.parent ? clicked?.position ?? rotate(inverse(this.camera), front) : undefined;
				const home = anchor ? face(anchor, this.camera) : identity;
				level = { home, camera: home, anchor, zoom: level?.zoom ?? 1, positions: new Map() };
				this.levels.set(key, level);
			}
			this.level = level;
			this.levelKey = key;
			const focused = clicked && level.anchor ? face(level.anchor, this.camera) : undefined;
			this.goTo(focused ?? level.camera, level.zoom, Boolean(focused || (entering && !visited && level.anchor)));
		}
		this.scene = scene;
		this.refreshMarkers(scene);
		this.refreshEdges(scene);
		this.resize();
		this.requestDraw();
	}

	setActive(active: boolean): void {
		if (this.active === active) return;
		this.active = active;
		if (active) { this.syncTheme(); this.resize(); this.requestDraw(); }
		else {
			this.stopFrames();
			this.hovering = '';
			this.pointer = undefined;
			this.element.classList.remove('is-dragging');
		}
	}

	private zoomBy(multiplier: number): void {
		this.targetZoom = clamp(this.targetZoom * multiplier, .66, 1.72);
		this.requestDraw();
	}

	reset(): void { this.goTo(this.level?.home ?? identity, 1); }

	highlight(id: string): void {
		if (this.hovering === id) return;
		this.hovering = id;
		this.onHighlight?.(id);
		this.requestDraw();
	}

	focusTopic(id: string): void {
		const marker = this.markers.find(point => point.id === id);
		if (marker) this.goTo(face(marker.position, this.camera), this.targetZoom);
	}

	dispose(): void {
		this.setActive(false);
		this.unwatchWindow?.();
		this.unbindWindow();
		this.element.remove();
	}

	private bindWindow(win: NonNullable<Document['defaultView']>): void {
		this.window = win;
		this.handlers = new win.AbortController();
		this.reducedMotion = win.matchMedia('(prefers-reduced-motion: reduce)');
		this.observer = new win.ResizeObserver(() => this.resize());
		this.observer.observe(this.element);
		this.themeObserver = new win.MutationObserver(() => this.syncTheme());
		const options = { attributeFilter: ['class'] };
		this.themeObserver.observe(win.document.body, options);
		this.themeObserver.observe(win.document.documentElement, options);
		this.syncTheme();
		this.bindInput();
	}

	private unbindWindow(): void {
		this.stopFrames();
		this.handlers.abort();
		this.observer.disconnect();
		this.themeObserver.disconnect();
	}

	private syncTheme(): void {
		const light = this.element.closest('.theme-light') !== null;
		if (light === this.light) return;
		this.light = light;
		this.requestDraw();
	}

	private refreshMarkers(scene: SphereScene): void {
		const signature = JSON.stringify([scene.path, scene.topics.map(({ id, name }) => [id, name]), scene.parent?.name]);
		if (signature === this.markerSignature || !this.level) return;
		this.markerSignature = signature;
		this.hovering = '';
		const { positions, anchor, home } = this.level;
		const topics = scene.topics.filter(topic => topic.id !== scene.parent?.id);
		// Keep existing coordinates when a search temporarily hides part of this level.
		const layoutChanged = topics.some(topic => !positions.has(topic.id));
		if (layoutChanged) {
			positions.clear();
			topics.forEach((topic, index) => {
				const position = anchor ? childPoint(index, topics.length, anchor, home) : overviewPoint(index, topics.length);
				positions.set(topic.id, position);
			});
		}
		this.markers = topics.map(topic => this.makeMarker(topic, positions.get(topic.id)!, false));
		if (scene.parent && anchor) this.markers.push(this.makeMarker(scene.parent, anchor, true));
		this.labels.replaceChildren(...this.markers.map(marker => marker.element));
	}

	private makeMarker(topic: Topic, position: Vector, parent: boolean): Marker {
		const doc = this.element.ownerDocument;
		const element = parent ? doc.createElement('div') : doc.createElement('button');
		element.className = parent ? 'rpg-sphere-node is-parent' : 'rpg-sphere-node';
		if (!parent) {
			(element as HTMLButtonElement).type = 'button';
			element.dataset.id = topic.id;
			element.setAttribute('aria-label', topic.name);
		}
		element.title = topic.name;
		const dot = doc.createElement('span');
		dot.className = 'rpg-sphere-dot';
		const label = doc.createElement('span');
		label.className = 'rpg-sphere-label';
		label.textContent = topic.name;
		element.append(dot, label);
		return { id: topic.id, element, label, position, parent };
	}

	private refreshEdges(scene: SphereScene): void {
		this.edges = [];
		const byId = new Map(this.markers.map(marker => [marker.id, marker]));
		const parent = byId.get(scene.parent?.id ?? '');
		const seen = new Set<string>();
		for (const { source, target } of scene.links) {
			const a = byId.get(source), b = byId.get(target);
			if (!a || !b || a === b || a.parent || b.parent) continue;
			const key = JSON.stringify([source, target].sort());
			if (seen.has(key)) continue;
			seen.add(key);
			this.edges.push({ a, b, points: arc(a.position, b.position), parent: false });
		}
		if (parent) for (const marker of this.markers) {
			if (marker !== parent) this.edges.push({ a: parent, b: marker, points: arc(parent.position, marker.position), parent: true });
		}
	}

	private bindInput(): void {
		const root = this.element;
		const { signal } = this.handlers;
		root.addEventListener('click', event => {
			const id = (event.target as HTMLElement).closest<HTMLElement>('.rpg-sphere-node[data-id]')?.dataset.id;
			if (!id || (event.detail && this.window.performance.now() < this.suppressClick)) return;
			this.onActivate(id);
		}, { signal });
		const hover = (id: string) => this.highlight(id);
		root.addEventListener('pointerover', event => hover((event.target as HTMLElement).closest<HTMLElement>('.rpg-sphere-node[data-id]')?.dataset.id ?? ''), { signal });
		root.addEventListener('pointerout', event => {
			const next = event.relatedTarget;
			if (!(next instanceof this.window.Element) || !root.contains(next)) hover('');
		}, { signal });
		root.addEventListener('focusin', () => this.requestDraw(), { signal });
		root.addEventListener('focusout', () => this.requestDraw(), { signal });
		root.addEventListener('pointerdown', event => {
			if (!event.isPrimary || event.button !== 0) return;
			this.coast = undefined;
			this.pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, dx: 0, dy: 0, moved: false };
		}, { signal });
		root.addEventListener('pointermove', event => {
			const pointer = this.pointer;
			if (!pointer || pointer.id !== event.pointerId) return;
			const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
			if (!pointer.moved && Math.hypot(dx, dy) < 5) return;
			if (!pointer.moved) {
				pointer.moved = true;
				root.setPointerCapture(event.pointerId);
				root.classList.add('is-dragging');
				hover('');
			}
			const elapsed = Math.max(10, event.timeStamp - pointer.time);
			pointer.dx = clamp(dx / elapsed, -1, 1);
			pointer.dy = clamp(dy / elapsed, -1, 1);
			pointer.time = event.timeStamp;
			pointer.x = event.clientX;
			pointer.y = event.clientY;
			this.drag(dx, dy);
		}, { signal });
		const endDrag = (event: PointerEvent) => {
			if (this.pointer?.id !== event.pointerId) return;
			if (this.pointer.moved) this.suppressClick = this.window.performance.now() + 90;
			if (this.pointer.moved && event.type === 'pointerup' && !this.reducedMotion.matches && event.timeStamp - this.pointer.time < 85) {
				this.coast = { dx: this.pointer.dx, dy: this.pointer.dy, time: this.window.performance.now() };
			}
			this.pointer = undefined;
			root.classList.remove('is-dragging');
			this.requestDraw();
		};
		this.window.addEventListener('pointerup', endDrag, { signal });
		this.window.addEventListener('pointercancel', endDrag, { signal });
		root.addEventListener('lostpointercapture', endDrag, { signal });
		root.addEventListener('wheel', event => {
			if (!event.ctrlKey || !event.deltaY) return;
			event.preventDefault();
			const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.height : 1);
			this.zoomBy(Math.exp(-delta * .0013));
		}, { passive: false, signal });
		root.addEventListener('keydown', event => this.keydown(event), { signal });
		root.ownerDocument.addEventListener('visibilitychange', () => {
			if (root.ownerDocument.hidden) this.stopFrames();
			else this.requestDraw();
		}, { signal });
	}

	private keydown(event: KeyboardEvent): void {
		if (event.target !== this.element) return;
		const arrows: Record<string, [number, number]> = { ArrowLeft: [-30, 0], ArrowRight: [30, 0], ArrowUp: [0, -30], ArrowDown: [0, 30] };
		const delta = arrows[event.key];
		if (delta) this.drag(...delta);
		else if (event.key === '+' || event.key === '=') this.zoomBy(1.18);
		else if (event.key === '-') this.zoomBy(1 / 1.18);
		else if (event.key === 'Home') this.reset();
		else return;
		event.preventDefault();
	}

	private drag(dx: number, dy: number): void {
		const yaw = axisRotation(up, dx * .0075), pitch = axisRotation(right, dy * .0075);
		this.camera = normalized(multiply(multiply(yaw, pitch), this.camera));
		this.motion = undefined;
		this.spread = 1;
		this.requestDraw();
	}

	private goTo(camera: Rotation, zoom: number, unfold = false): void {
		this.coast = undefined;
		this.targetZoom = zoom;
		this.spread = 1;
		if (this.reducedMotion.matches || !this.scene) {
			this.camera = camera;
			this.zoom = zoom;
			this.motion = undefined;
		} else {
			this.spread = unfold ? 0 : 1;
			this.motion = { from: this.camera, to: camera, start: this.window.performance.now(), unfold };
		}
		this.requestDraw();
	}

	private stopFrames(): void {
		this.coast = undefined;
		if (this.requestId !== undefined) this.window.cancelAnimationFrame(this.requestId);
		this.requestId = undefined;
	}

	private resize(): void {
		const { width, height } = this.element.getBoundingClientRect();
		if (width === this.width && height === this.height) return;
		this.width = width;
		this.height = height;
		const density = Math.min(this.window.devicePixelRatio || 1, 2);
		this.canvas.width = Math.round(width * density);
		this.canvas.height = Math.round(height * density);
		this.context?.setTransform(density, 0, 0, density, 0, 0);
		this.requestDraw();
	}

	private requestDraw(): void {
		if (!this.active || this.requestId !== undefined || this.element.ownerDocument.hidden || !this.element.isConnected) return;
		this.requestId = this.window.requestAnimationFrame(time => this.draw(time));
	}

	private draw(time: number): void {
		this.requestId = undefined;
		if (!this.active || !this.width || !this.height || !this.element.isConnected) return;
		if (this.coast) {
			const step = clamp(time - this.coast.time, 1, 40);
			this.coast.time = time;
			const friction = Math.exp(-step / 120);
			this.coast.dx *= friction;
			this.coast.dy *= friction;
			if (Math.hypot(this.coast.dx, this.coast.dy) < .008) this.coast = undefined;
			else this.drag(this.coast.dx * step, this.coast.dy * step);
		}
		if (this.motion) {
			const progress = clamp((time - this.motion.start) / 630, 0, 1);
			this.camera = interpolateRotation(this.motion.from, this.motion.to, ease(progress));
			if (this.motion.unfold) this.spread = ease(clamp((progress - .26) / .74, 0, 1));
			if (progress === 1) this.motion = undefined;
		}
		const distance = this.targetZoom - this.zoom;
		this.zoom = Math.abs(distance) < .001 || this.reducedMotion.matches ? this.targetZoom : this.zoom + distance * .21;
		this.paint(time);
		if (this.motion || this.zoom !== this.targetZoom) this.requestDraw();
	}

	private paint(time: number): void {
		const { width, height, spread } = this;
		const radius = Math.min(width * (width < 420 ? .37 : .422), height * .424) * this.zoom;
		const project = projection(this.camera, width / 2, height / 2, radius);
		const anchor = this.level?.anchor;
		const positions = spread < 1 && anchor ? new Map(this.markers.map(marker => [marker.id, mixPoint(anchor, marker.position, spread)])) : undefined;
		const position = (marker: Marker) => positions?.get(marker.id) ?? marker.position;
		const focused = this.element.ownerDocument.activeElement;
		const emphasized = (marker: Marker) => marker.id === this.scene?.selectedId || marker.id === this.hovering || marker.element === focused;
		const marks = this.markers.map(marker => ({ position: position(marker),
			emphasized: emphasized(marker), opacity: marker.parent ? 1 : spread }));
		const lines: SphereLine[] = this.edges.map(({ a, b, parent, points }) => ({
			points: positions ? arc(position(a), position(b)) : points, parent, emphasized: emphasized(a) || emphasized(b),
		}));
		if (this.context) paintSphere(this.context, width, height, radius, project, marks, lines, spread, this.light);
		this.placeLabels(project, position, emphasized, time);
	}

	private placeLabels(project: ProjectPoint, position: (marker: Marker) => Vector, emphasized: (marker: Marker) => boolean, time: number): void {
		const { width, height, spread } = this;
		const projected = this.markers.map(marker => {
			const point = project(position(marker));
			const visible = point.x > 8 && point.x < width - 8 && point.y > 9 && point.y < height - 9;
			marker.element.hidden = !visible;
			return { marker, point, visible };
		});
		const rank = (marker: Marker, depth: number) => (marker.parent ? 5 : emphasized(marker) ? 3 : 0) + depth;
		projected.sort((a, b) => rank(b.marker, b.point.z) - rank(a.marker, a.point.z));
		const measurements = projected.map(entry => ({ ...entry, w: entry.marker.label.offsetWidth, h: entry.marker.label.offsetHeight }));
		const occupied: Bounds[] = [];
		if (spread >= .7) for (const { point: { x, y, z }, visible } of projected) {
			if (visible && z >= -.035) occupied.push({ left: x - 7, right: x + 7, top: y - 7, bottom: y + 7 });
		}
		for (const { marker, point: { x, y, z }, visible, w, h } of measurements) {
			const { element, parent } = marker;
			const usable = visible && spread >= .7 && z >= -.035;
			const top = parent ? y + 11 : y - h / 2;
			const boundsAt = (left: number, y0 = top): Bounds => ({ left: left - 2, right: left + w + 2, top: y0 - 2, bottom: y0 + h + 2 });
			let label = parent && visible ? boundsAt(x - w / 2) : undefined;
			if (!parent && visible && spread >= .7 && (z >= 0 || this.markers.length < 10 || emphasized(marker))) {
				// Keep the label attached to its original side even as the point crosses the meridian.
				const available = (side: LabelSide) => {
					const candidate = side === 'left' ? boundsAt(x - w - 12) : side === 'right' ? boundsAt(x + 12)
						: boundsAt(x - w / 2, side === 'above' ? y - 12 - h : y + 12);
					if (candidate.left <= 2 || candidate.right >= width - 2 || candidate.top <= 0 || candidate.bottom >= height) return;
					return occupied.some(box => overlaps(candidate, box)) ? undefined : candidate;
				};
				if (marker.side) label = available(marker.side);
				if (!label) {
					// A brief collision should not swap the label to the other side and back.
					// Only re-anchor after it has been hidden for a short interval.
					marker.obstructedAt ??= time;
					if (marker.side && time - marker.obstructedAt < 140) {
						this.requestDraw();
					} else {
						for (const side of x < width / 2 ? leftFirst : rightFirst) {
							label = available(side);
							if (label) { marker.side = side; break; }
						}
					}
				}
				if (label) marker.obstructedAt = undefined;
			} else if (!parent) marker.obstructedAt ??= time;
			if (label) occupied.push(label);
			const opacity = emphasized(marker) ? 1 : z >= 0 ? .85 + z * .15 : .72 + z * .52;
			element.classList.toggle('is-pointed', marker.id === this.hovering);
			element.classList.toggle('is-flipped', marker.side === 'left');
			element.classList.toggle('is-above', marker.side === 'above');
			element.classList.toggle('is-below', marker.side === 'below');
			element.classList.toggle('is-front', z >= 0);
			element.classList.toggle('is-selected', marker.id === this.scene?.selectedId);
			element.classList.toggle('is-label-hidden', !label);
			element.style.left = `${x}px`;
			element.style.top = `${y}px`;
			element.style.opacity = `${opacity * (parent ? 1 : spread)}`;
			element.style.zIndex = `${Math.round(100 + rank(marker, z) * 10)}`;
			element.style.setProperty('--sphere-dot-scale', `${.82 + z * .18}`);
			if (!parent) {
				element.tabIndex = usable ? 0 : -1;
				element.style.pointerEvents = usable ? 'auto' : 'none';
				element.setAttribute('aria-hidden', String(!usable));
			}
		}
	}
}
