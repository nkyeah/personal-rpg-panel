const TURN = Math.PI * 2;
const REFLOW_MS = 900;
const wrap = (angle: number) => ((angle % TURN) + TURN) % TURN;
interface Slot { offset: number; from: number; to: number; elapsed: number }

/** Shared rotation never resets when membership changes. Only relative spacing eases. */
export class LoadoutMotion {
	phase: number;
	private ids: string[] = [];
	private slots = new Map<string, Slot>();
	constructor(phase = 0) { this.phase = phase; }
	setItems(ids: string[], smooth: boolean): void {
		if (ids.length === this.ids.length && ids.every((id, index) => id === this.ids[index])) return;
		const removed = this.ids.filter(id => !ids.includes(id));
		const onlyRemoval = removed.length > 0 && ids.every(id => this.ids.includes(id));
		const firstRemoved = this.ids.indexOf(removed[0]!);
		// Increasing angle is the travel direction: the next surviving item is ahead.
		const ahead = onlyRemoval ? [...this.ids.slice(firstRemoved + 1), ...this.ids.slice(0, firstRemoved + 1)].find(id => ids.includes(id)) : undefined;
		const anchorId = ahead ?? this.ids.find(id => ids.includes(id)) ?? ids[0];
		const anchorIndex = anchorId ? ids.indexOf(anchorId) : 0;
		const anchor = anchorId ? this.slots.get(anchorId)?.offset ?? 0 : 0;
		const gap = TURN / Math.max(1, ids.length);
		const targets = new Map<string, number>();
		if (onlyRemoval && anchorId) {
			// Unwrap the queue backwards from the leader, then find the least forward
			// shift that also works when a previous spacing animation is still running.
			const behind: Array<{ id: string; from: number; distance: number }> = [];
			let previous = anchor, advance = 0;
			for (let distance = 0; distance < ids.length; distance++) {
				const id = ids[(anchorIndex - distance + ids.length) % ids.length]!;
				const offset = this.slots.get(id)!.offset;
				const from = distance ? previous - wrap(previous - offset) : anchor;
				previous = from; advance = Math.max(advance, from + distance * gap - anchor);
				behind.push({ id, from, distance });
			}
			for (const { id, from, distance } of behind) targets.set(id, this.slots.get(id)!.offset + Math.max(0, anchor + advance - distance * gap - from));
		} else ids.forEach((id, index) => targets.set(id, anchor + (index - anchorIndex) * gap));
		for (const id of this.slots.keys()) if (!ids.includes(id)) this.slots.delete(id);
		ids.forEach((id, index) => {
			const target = targets.get(id)!;
			const old = this.slots.get(id);
			// An inserted item starts inside its selected gap rather than at a fixed index.
			const next = ids.slice(index + 1).concat(ids.slice(0, index)).find(candidate => this.slots.has(candidate));
			const previous = ids.slice(0, index).reverse().concat(ids.slice(index + 1).reverse()).find(candidate => this.slots.has(candidate));
			const entry = previous && next ? this.slots.get(previous)!.offset + (previous === next ? TURN : wrap(this.slots.get(next)!.offset - this.slots.get(previous)!.offset)) / 2 : target;
			const from = old?.offset ?? entry;
			const delta = onlyRemoval ? Math.max(0, target - from) : Math.atan2(Math.sin(target - from), Math.cos(target - from));
			this.slots.set(id, { offset: smooth ? from : target, from, to: from + delta, elapsed: smooth ? 0 : REFLOW_MS });
		});
		this.ids = [...ids];
	}
	tick(deltaMs: number, rotate: boolean, reducedMotion: boolean): void {
		const dt = Math.max(0, Math.min(50, deltaMs));
		if (rotate) this.phase = (this.phase + dt / 80000 * TURN) % TURN;
		for (const slot of this.slots.values()) {
			slot.elapsed = reducedMotion ? REFLOW_MS : Math.min(REFLOW_MS, slot.elapsed + dt);
			const t = slot.elapsed / REFLOW_MS, ease = t * t * (3 - 2 * t);
			slot.offset = slot.from + (slot.to - slot.from) * ease;
		}
	}
	angle(id: string): number { return this.phase + (this.slots.get(id)?.offset ?? 0); }
	insertionBefore(angle: number, excludeId?: string): string | undefined {
		return this.ids.filter(id => id !== excludeId).sort((a, b) => wrap(this.angle(a) - angle) - wrap(this.angle(b) - angle))[0];
	}
	gapAngle(beforeId: string, excludeId?: string): number {
		const ids = this.ids.filter(id => id !== excludeId), index = ids.indexOf(beforeId);
		const behind = ids[(index - 1 + ids.length) % ids.length];
		if (!behind) return this.angle(beforeId);
		const start = this.angle(behind);
		return start + (ids.length === 1 ? TURN : wrap(this.angle(beforeId) - start)) / 2;
	}
}
