import { setIcon } from 'obsidian';
import type { EquipmentData, EquipmentItem } from './equipment';
import { currentLoadout, equipmentLabel, orbitAngleAt, orbitPosition, splitEquipment } from './loadout';
import { LoadoutMotion } from './loadoutMotion';

interface Actions {
	image(item: EquipmentItem): string | null;
	avatar(): string;
	equip(profileId: string, itemId: string, equipped: boolean, beforeId?: string): void;
	manage(): void;
}

export interface LoadoutViewState {
	query: string;
	phase: number;
	shelfScrollTop: number;
	shelfScrollLeft: number;
}

/** One animation owner per open view; pointer and RAF resources are disposed on every remount. */
export class LoadoutView {
	private cleanups: Array<() => void> = [];
	private phase = 0;
	private query = '';
	private shelf?: HTMLElement;
	private shelfScrollTop = 0;
	private shelfScrollLeft = 0;
	private updateScene?: (data: EquipmentData) => boolean;
	private toggleBusy?: (busy: boolean) => void;
	constructor(private actions: Actions) {}
	getViewState(): LoadoutViewState {
		if (this.shelf?.getClientRects().length) { this.shelfScrollTop = this.shelf.scrollTop; this.shelfScrollLeft = this.shelf.scrollLeft; }
		return { query: this.query, phase: this.phase, shelfScrollTop: this.shelfScrollTop, shelfScrollLeft: this.shelfScrollLeft };
	}
	restoreViewState(value: unknown): void {
		if (!value || typeof value !== 'object' || Array.isArray(value)) return;
		const state = value as Partial<LoadoutViewState>;
		if (typeof state.query === 'string') this.query = state.query.slice(0, 4000);
		if (typeof state.phase === 'number' && Number.isFinite(state.phase)) this.phase = state.phase;
		if (typeof state.shelfScrollTop === 'number' && Number.isFinite(state.shelfScrollTop)) this.shelfScrollTop = Math.max(0, state.shelfScrollTop);
		if (typeof state.shelfScrollLeft === 'number' && Number.isFinite(state.shelfScrollLeft)) this.shelfScrollLeft = Math.max(0, state.shelfScrollLeft);
	}
	dispose(): void { this.getViewState(); this.shelf = undefined; this.updateScene = undefined; this.toggleBusy = undefined; for (const cleanup of this.cleanups.splice(0)) cleanup(); }
	update(data: EquipmentData): boolean { return this.updateScene?.(data) ?? false; }
	setBusy(busy: boolean): void { this.toggleBusy?.(busy); }
	mount(root: HTMLElement, data: EquipmentData, busy: boolean): void {
		this.dispose();
		const doc = root.ownerDocument, win = doc.defaultView!;
		const current = currentLoadout(data), { equipped, stored } = splitEquipment(data);
		const panel = root.createDiv({ cls: 'rpg-loadout' });
		const layout = panel.createDiv({ cls: 'rpg-loadout-layout' });
		const left = layout.createEl('section', { cls: 'rpg-loadout-current', attr: { 'aria-label': "Current equipment area" } });
		const heading = left.createDiv({ cls: 'rpg-loadout-heading' });
		heading.createEl('h3', { text: "Current equipment" });
		const equippedCount = heading.createSpan({ cls: 'rpg-loadout-count', text: `${equipped.length} equipped` });
		const stage = left.createDiv({ cls: 'rpg-loadout-stage', attr: { 'data-drop-zone': 'equipped' } });
		stage.createDiv({ cls: 'rpg-orbit-ring' }); stage.createDiv({ cls: 'rpg-character-platform' });
		const insertionMarker = stage.createSpan({ cls: 'rpg-orbit-insert', attr: { 'aria-hidden': 'true' } }); insertionMarker.hidden = true;
		setIcon(insertionMarker, 'plus');
		const avatar = stage.createEl('img', { cls: 'rpg-loadout-avatar', attr: { src: this.actions.avatar(), alt: "AI PhD cartoon character", draggable: 'false' } });
		avatar.addEventListener('error', () => { avatar.hidden = true; });
		const right = layout.createEl('section', { cls: 'rpg-loadout-warehouse', attr: { 'aria-label': "Equipment storage", 'data-drop-zone': 'warehouse' } });
		const warehouseHead = right.createDiv({ cls: 'rpg-loadout-heading' });
		warehouseHead.createEl('h3', { text: "Storage" });
		const storedCount = warehouseHead.createSpan({ cls: 'rpg-loadout-count', text: `${stored.length} available` });
		const finder = warehouseHead.createEl('label', { cls: 'rpg-gear-find' });
		setIcon(finder.createSpan({ attr: { 'aria-hidden': 'true' } }), 'search');
		const search = finder.createEl('input', { attr: { type: 'search', placeholder: "Search", 'aria-label': "Search stored equipment" } }); search.value = this.query;
		const shelf = right.createDiv({ cls: 'rpg-loadout-shelf' });
		const manage = right.createEl('button', { cls: 'rpg-gear-manage', text: 'Manage inventory', attr: { type: 'button' } });
		setIcon(manage.createSpan({ attr: { 'aria-hidden': 'true' } }), 'arrow-down');
		manage.addEventListener('click', () => this.actions.manage());
		this.shelf = shelf;
		shelf.addEventListener('scroll', () => { this.shelfScrollTop = shelf.scrollTop; this.shelfScrollLeft = shelf.scrollLeft; }, { passive: true });
		let held: HTMLElement | undefined, cancelDrag: (() => void) | undefined;
		const cancel = () => cancelDrag?.();
		const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') cancel(); };
		doc.addEventListener('keydown', escape);
		win.addEventListener('blur', cancel);
		this.cleanups.push(() => { cancel(); doc.removeEventListener('keydown', escape); win.removeEventListener('blur', cancel); });
		let nodes: HTMLElement[] = [];
		const tiles = new Map<string, HTMLButtonElement>();
		const origins = new Map<string, { x: number; y: number }>();
		const flights = new Map<HTMLElement, Animation>();
		const motion = new LoadoutMotion(this.phase);
		let insertionPointer: { id: string; x: number; y: number } | null = null;
		const media = win.matchMedia('(prefers-reduced-motion: reduce)');
		// Keep the dragged image at the pointer until the vault confirms the write.
		let pending: { tile: HTMLElement; ghost: HTMLElement } | undefined;
		const clearPending = () => {
			pending?.tile.classList.remove('is-dragging');
			pending?.ghost.remove();
			pending = undefined;
		};
		this.cleanups.push(clearPending);
		const tilt = (x: number, width = stage.clientWidth) => (width / 2 - x) * .15;
		const originFor = (tile: HTMLElement) => { const box = tile.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
		const insertionBefore = (id: string, x: number, y: number) => {
			const box = stage.getBoundingClientRect();
			const localX = x - box.left - stage.clientLeft;
			return motion.insertionBefore(orbitAngleAt(localX, y - box.top - stage.clientTop - tilt(localX), stage.clientWidth, stage.clientHeight), id);
		};
		const showInsertion = () => {
			if (!insertionPointer) { insertionMarker.hidden = true; return; }
			const { id, x, y } = insertionPointer, beforeId = insertionBefore(id, x, y);
			insertionMarker.hidden = !beforeId;
			if (beforeId) {
				const point = orbitPosition(0, 1, motion.gapAngle(beforeId, id), stage.clientWidth, stage.clientHeight);
				insertionMarker.style.left = `${point.x}px`; insertionMarker.style.top = `${point.y + tilt(point.x)}px`; insertionMarker.dataset.beforeId = beforeId;
			}
		};
		const itemButton = (parent: HTMLElement, item: EquipmentItem, isEquipped: boolean, orbit = false): HTMLButtonElement => {
			const tile = parent.createEl('button', { cls: `rpg-loadout-item ${orbit ? 'is-orbit' : ''}`, attr: { type: 'button', 'data-item-id': item.id } }); tile.disabled = busy;
			tile.dataset.equipped = String(isEquipped);
			if (item.demoAsset) tile.dataset.art = item.demoAsset;
			setIcon(tile.createSpan({ cls: 'rpg-gear-handle', attr: { 'aria-hidden': 'true' } }), 'grip-vertical');
			const equippedNow = () => tile.dataset.equipped === 'true';
			const url = this.actions.image(item);
			const fallback = () => {
				const icon = tile.createSpan({ cls: 'rpg-loadout-fallback', attr: { 'aria-hidden': 'true' } });
				setIcon(icon, item.kind === 'hardware' ? 'package' : 'app-window');
				tile.querySelector('.rpg-gear-handle')?.after(icon);
			};
			if (url) {
				const image = tile.createEl('img', { attr: { src: url, alt: '', draggable: 'false' } });
				image.addEventListener('error', () => { image.remove(); fallback(); }, { once: true });
			} else fallback();
			tile.createSpan({ cls: 'rpg-loadout-item-name', text: equipmentLabel(item) });
			setIcon(tile.createSpan({ cls: 'rpg-gear-add', attr: { 'aria-hidden': 'true' } }), 'plus');
			const detail = tile.createEl('small', { text: `${item.category || "Uncategorized"} · ${isEquipped ? "Click to unequip" : "Click to equip"}` }); detail.hidden = orbit;
			let suppressClick = false, pointer: number | null = null, startX = 0, startY = 0, moved = false, ghost: HTMLElement | null = null;
			const finish = () => {
				const captured = pointer; pointer = null;
				if (captured !== null && tile.hasPointerCapture(captured)) tile.releasePointerCapture(captured);
				held = undefined; cancelDrag = undefined; ghost?.remove(); ghost = null; tile.style.removeProperty('transform'); tile.classList.remove('is-dragging'); stage.classList.remove('is-drop-target'); right.classList.remove('is-drop-target');
				insertionPointer = null; insertionMarker.hidden = true;
			};
			const targetAt = (x: number, y: number): boolean | null => {
				const hit = doc.elementFromPoint(x, y)?.closest('[data-drop-zone]');
				if (hit === stage) return true; if (hit === right) return false; return null;
			};
			tile.addEventListener('pointerdown', event => {
				if (busy || held || event.button !== 0 || !event.isPrimary) return;
				const flight = flights.get(tile);
				if (flight) { const transform = win.getComputedStyle(tile).transform; flight.cancel(); flights.delete(tile); tile.style.transform = transform; }
				pointer = event.pointerId; startX = event.clientX; startY = event.clientY; moved = false; suppressClick = false; tile.setPointerCapture(pointer); held = tile;
				cancelDrag = () => { suppressClick = true; finish(); };
			});
			tile.addEventListener('pointermove', event => {
				if (pointer !== event.pointerId) return;
				if (!moved && Math.hypot(event.clientX - startX, event.clientY - startY) < 6) return;
				event.preventDefault();
				if (!moved) { moved = true; ghost = tile.cloneNode(true) as HTMLElement; ghost.className = 'rpg-loadout-ghost'; ghost.removeAttribute('data-item-id'); ghost.setAttribute('aria-hidden', 'true'); ghost.tabIndex = -1; doc.body.appendChild(ghost); tile.classList.add('is-dragging'); }
				ghost!.style.left = `${event.clientX}px`; ghost!.style.top = `${event.clientY}px`;
				const target = targetAt(event.clientX, event.clientY); stage.classList.toggle('is-drop-target', target === true); right.classList.toggle('is-drop-target', target === false);
				insertionPointer = target === true ? { id: item.id, x: event.clientX, y: event.clientY } : null; showInsertion();
			});
			tile.addEventListener('pointerup', event => {
				if (pointer !== event.pointerId) return;
				const target = targetAt(event.clientX, event.clientY); const shouldMove = moved && target !== null && (target !== equippedNow() || target);
				const beforeId = target === true ? insertionBefore(item.id, event.clientX, event.clientY) : undefined;
				if (shouldMove) {
					origins.set(item.id, { x: event.clientX, y: event.clientY });
					if (ghost) { pending = { tile, ghost }; ghost = null; }
				}
				suppressClick = moved; finish();
				if (pending) tile.classList.add('is-dragging');
				if (shouldMove) this.actions.equip(current.id, item.id, target, beforeId);
			});
			tile.addEventListener('pointercancel', event => { if (pointer === event.pointerId) cancel(); });
			tile.addEventListener('lostpointercapture', () => { if (pointer !== null) { suppressClick = true; finish(); } });
			tile.addEventListener('click', event => {
				if (suppressClick && event.detail > 0) { event.preventDefault(); suppressClick = false; return; }
				suppressClick = false;
				if (!busy) { origins.set(item.id, originFor(tile)); this.actions.equip(current.id, item.id, !equippedNow()); }
			});
			tiles.set(item.id, tile);
			return tile;
		};
		const overflow = left.createDiv({ cls: 'rpg-loadout-overflow' }); overflow.createEl('small', { text: "Other equipped items" });
		const emptyOrbit = stage.createSpan({ cls: 'rpg-loadout-empty-orbit', text: "Drag stored items here" });
		let shelfItems: Array<{ item: EquipmentItem; tile: HTMLElement }> = [];
		const empty = shelf.createDiv({ cls: 'rpg-loadout-shelf-empty' });
		const filterShelf = () => {
			for (const { item, tile } of shelfItems) tile.hidden = !`${equipmentLabel(item)} ${item.category}`.toLocaleLowerCase().includes(this.query.toLocaleLowerCase());
			empty.hidden = shelfItems.some(entry => !entry.tile.hidden);
		};
		search.addEventListener('input', () => { this.query = search.value; filterShelf(); });
		const placeOrbit = (node: HTMLElement, width = stage.clientWidth, height = stage.clientHeight) => {
			const point = orbitPosition(0, 1, motion.angle(node.dataset.itemId!), width, height);
			const lift = tilt(point.x, width);
			node.style.left = `${point.x}px`; node.style.top = `${point.y}px`; node.style.zIndex = point.front ? '5' : '2';
			node.style.setProperty('--gear-tilt', `${lift}px`);
			node.classList.toggle('is-right', point.x > width * .7);
			node.classList.toggle('is-high', point.y + lift < height * .23);
		};
		const reconcile = (next: EquipmentData, smooth: boolean) => {
			clearPending();
			const split = splitEquipment(next), orbitIds = new Set(split.equipped.slice(0, 8).map(item => item.id));
			stage.classList.toggle('is-dense', orbitIds.size > 4);
			right.classList.toggle('is-full', split.stored.length > 3);
			const equippedIds = new Set(split.equipped.map(item => item.id));
			motion.setItems([...orbitIds], smooth && !media.matches);
			const moved: Array<{ tile: HTMLElement; from: { x: number; y: number } }> = [];
			for (const item of [...split.equipped, ...split.stored]) {
				const isEquipped = equippedIds.has(item.id), orbit = orbitIds.has(item.id);
				const parent = orbit ? stage : isEquipped ? overflow : shelf;
				let tile = tiles.get(item.id);
				if (!tile) tile = itemButton(parent, item, isEquipped, orbit);
				else if (tile.parentElement !== parent) {
					const from = origins.get(item.id) ?? originFor(tile);
					flights.get(tile)?.cancel(); flights.delete(tile); parent.appendChild(tile);
					moved.push({ tile, from });
				}
				tile.dataset.equipped = String(isEquipped); tile.classList.toggle('is-orbit', orbit);
				if (isEquipped) tile.hidden = false;
				tile.setAttribute('aria-label', `${isEquipped ? "Unequip" : "Equip"} ${equipmentLabel(item)}`);
				const detail = tile.querySelector('small')!; detail.hidden = orbit; detail.textContent = `${item.category || "Uncategorized"} · ${isEquipped ? "Click to unequip" : "Click to equip"}`;
				if (orbit) placeOrbit(tile); else { tile.style.removeProperty('left'); tile.style.removeProperty('top'); tile.style.removeProperty('z-index'); }
			}
			const activeIds = new Set([...split.equipped, ...split.stored].map(item => item.id));
			for (const [id, tile] of tiles) if (!activeIds.has(id)) { flights.get(tile)?.cancel(); flights.delete(tile); tile.remove(); tiles.delete(id); }
			nodes = [...orbitIds].map(id => tiles.get(id)!);
			shelfItems = split.stored.map(item => ({ item, tile: tiles.get(item.id)! }));
			equippedCount.textContent = `${split.equipped.length} equipped`; storedCount.textContent = `${split.stored.length} available`;
			overflow.hidden = split.equipped.length <= 8; emptyOrbit.hidden = !!split.equipped.length;
			empty.textContent = split.stored.length ? "No matching items" : "Storage is empty"; filterShelf();
			if (smooth && !media.matches) for (const { tile, from } of moved) {
				if (tile.hidden) continue;
				const to = originFor(tile), base = tile.classList.contains('is-orbit') ? 'translate(-50%, -50%)' : 'translate(0, 0)';
				const flight = tile.animate([{ transform: `${base} translate(${from.x - to.x}px, ${from.y - to.y}px)` }, { transform: base }], { duration: 650, easing: 'cubic-bezier(.22, 1, .36, 1)' });
				flights.set(tile, flight);
				flight.onfinish = () => { if (flights.get(tile) === flight) flights.delete(tile); };
			}
			origins.clear();
		};
		reconcile(data, false);
		shelf.scrollTop = this.shelfScrollTop; shelf.scrollLeft = this.shelfScrollLeft;
		const revisions = new Map(data.items.map(item => [item.id, item.revision]));
		this.updateScene = next => {
			if (currentLoadout(next).id !== current.id || !panel.isConnected
				|| next.items.some(item => revisions.has(item.id) && revisions.get(item.id) !== item.revision)) return false;
			reconcile(next, true); for (const item of next.items) revisions.set(item.id, item.revision); return true;
		};
		this.toggleBusy = value => {
			busy = value; panel.classList.toggle('is-saving', value);
			if (!value) { clearPending(); origins.clear(); }
			for (const control of Array.from(panel.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input'))) control.disabled = value;
		};
		this.cleanups.push(() => { for (const flight of flights.values()) flight.cancel(); flights.clear(); });
		let frame = 0, last = 0, disposed = false;
		const animate = (now: number) => {
			if (disposed) return;
			const width = stage.clientWidth, height = stage.clientHeight;
			const paused = media.matches || doc.hidden || !width || !height;
			if (media.matches && flights.size) { for (const flight of flights.values()) flight.cancel(); flights.clear(); }
			motion.tick(last ? now - last : 0, !paused, media.matches); this.phase = motion.phase;
			showInsertion();
			last = now;
			for (const node of nodes) {
				// Only the grabbed item leaves the shared orbit; all other phases keep advancing.
				if (node === held || !width || !height) continue;
				placeOrbit(node, width, height);
			}
			frame = win.requestAnimationFrame(animate);
		};
		frame = win.requestAnimationFrame(animate);
		this.cleanups.push(() => { disposed = true; win.cancelAnimationFrame(frame); });
	}
}
