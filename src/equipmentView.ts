import { BILLING_LABELS, CURRENCIES, emptyEquipmentDraft, itemDraft, KIND_LABELS, money, monthlyCosts, renewalDays, validDate, validEquipmentCreationId, validateDraft } from './equipment';
import type { EquipmentData, EquipmentDraft, EquipmentImageBackground, EquipmentItem } from './equipment';
import type { EquipmentCandidate } from './equipmentAi';
import { vaultRelativePath } from './equipmentAi';
import type { EquipmentService } from './equipmentService';
import { LoadoutView } from './loadoutView';
import type { LoadoutViewState } from './loadoutView';
import { currentLoadout, equipmentLabel } from './loadout';
import { renderEquipmentEditor } from './equipmentEditor';

export interface EquipmentViewState {
	query: string;
	kind: 'all' | EquipmentItem['kind'];
	archived: boolean;
	background: EquipmentImageBackground;
	draft: EquipmentDraft | null;
	creationId?: string;
	detailsOpen?: boolean;
	previous?: Pick<EquipmentItem, 'id' | 'revision'>;
	source?: EquipmentItem['source'];
	importing: boolean;
	note: string;
	candidates: EquipmentCandidate[];
	loadout: LoadoutViewState;
}

function restoredDraft(value: unknown): EquipmentDraft | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const state = value as Partial<EquipmentDraft>, draft = emptyEquipmentDraft();
	for (const key of ['name', 'category', 'notes', 'amount'] as const) if (typeof state[key] === 'string') draft[key] = state[key];
	if (state.kind === 'hardware' || state.kind === 'software') draft.kind = state.kind;
	if (state.billing && Object.keys(BILLING_LABELS).includes(state.billing)) draft.billing = state.billing;
	if (state.currency && CURRENCIES.includes(state.currency)) draft.currency = state.currency;
	for (const key of ['purchasedOn', 'renewsOn'] as const) if (typeof state[key] === 'string' && (!state[key] || validDate(state[key]))) draft[key] = state[key];
	return draft;
}

function restoredSource(value: unknown): EquipmentItem['source'] {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
	const source = value as Partial<NonNullable<EquipmentItem['source']>>;
	if (typeof source.path !== 'string' || typeof source.evidence !== 'string' || source.evidence.length > 2000) return undefined;
	try { return { path: vaultRelativePath(source.path), evidence: source.evidence }; } catch { return undefined; }
}

export class EquipmentView {
	private root: HTMLElement | null = null;
	private scene?: HTMLElement;
	private editor?: HTMLElement;
	private status?: HTMLElement;
	private sceneData?: EquipmentData;
	private data: EquipmentData = { version: 1, revision: 0, items: [] };
	private loaded = false;
	private busy = false;
	private message = '';
	private error = false;
	private query = '';
	private kind = 'all';
	private archived = false;
	private draft: EquipmentDraft | null = null;
	private creationId?: string;
	private detailsOpen = false;
	private confirmDiscard = false;
	private previous?: Pick<EquipmentItem, 'id' | 'revision'>;
	private source?: EquipmentItem['source'];
	private importing = false;
	private note = '';
	private candidates: EquipmentCandidate[] = [];
	private background: EquipmentImageBackground = 'transparent';
	private mode: 'view' | 'edit' = 'view';
	private readonly loadout: LoadoutView;
	private clearUndo?: () => void;
	constructor(private readonly service: EquipmentService, private readonly canExtract: () => boolean, private readonly stateChanged: () => void = () => {}) {
		this.background = service.defaultBackground ?? 'transparent';
		this.loadout = new LoadoutView({ image: item => service.imageUrl(item), avatar: () => service.assetUrl('ai-phd'),
			equip: (profile, item, equipped, beforeId) => { void this.moveItem(profile, item, equipped, beforeId); },
			manage: () => {
				const target = this.editor?.querySelector<HTMLElement>('input[name=name], [data-equipment-add]');
				target?.focus({ preventScroll: true });
				target?.scrollIntoView({ block: 'center', behavior: target.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
			},
		});
	}
	private async moveItem(profile: string, item: string, equipped: boolean, beforeId?: string): Promise<void> {
		if (this.busy) return;
		const original = this.data, ids = currentLoadout(original).itemIds;
		const scene = this.scene, store = this.service.store;
		await this.run(async () => { this.data = await store.setEquipped(profile, item, equipped, beforeId); });
		if (this.error || !scene || scene !== this.scene || !scene.isConnected || store !== this.service.store) return;
		const next = currentLoadout(this.data), revision = this.data.revision;
		// A move made against stale inventory must never offer to revert another pane's changes.
		if (revision !== original.revision + 1 || next.id !== profile || (ids.length === next.itemIds.length && ids.every((id, i) => next.itemIds[i] === id))) return;
		const win = scene.ownerDocument.defaultView!;
		const toast = scene.createDiv({ cls: 'rpg-equip-undo', attr: { role: 'status' } });
		const entry = this.data.items.find(candidate => candidate.id === item);
		const name = entry ? equipmentLabel(entry) : 'Item';
		toast.createSpan({ text: equipped ? ids.includes(item) ? 'Order updated' : `${name} equipped` : `${name} moved to storage` });
		this.button(toast, 'Undo', () => { void this.run(async () => {
			if (store !== this.service.store) throw new Error('Equipment folder changed. Refresh the panel.');
			this.data = await store.restoreLoadout(profile, revision, ids);
		}); });
		const dismiss = () => { win.clearTimeout(timer); toast.remove(); this.clearUndo = undefined; };
		const timer = win.setTimeout(dismiss, 6500);
		this.clearUndo = dismiss;
	}
	getViewState(): EquipmentViewState {
		return {
			query: this.query, kind: this.kind as EquipmentViewState['kind'], archived: this.archived, background: this.background,
			draft: this.draft ? restoredDraft(this.draft) : null,
			...(this.draft ? { creationId: this.creationId, detailsOpen: this.detailsOpen } : {}),
			previous: this.previous ? { id: this.previous.id, revision: this.previous.revision } : undefined,
			source: this.source ? { ...this.source } : undefined, importing: this.importing, note: this.note,
			candidates: this.candidates.map(candidate => ({ draft: { ...candidate.draft }, source: { ...candidate.source } })),
			loadout: this.loadout.getViewState(),
		};
	}
	restoreViewState(value: unknown): void {
		if (!value || typeof value !== 'object' || Array.isArray(value)) return;
		const state = value as Partial<EquipmentViewState>;
		if (typeof state.query === 'string') this.query = state.query.slice(0, 4000);
		if (state.kind === 'all' || state.kind === 'hardware' || state.kind === 'software') this.kind = state.kind;
		if (typeof state.archived === 'boolean') this.archived = state.archived;
		if (state.background === 'transparent' || state.background === 'white' || state.background === 'black') this.background = state.background;
		if (typeof state.importing === 'boolean') this.importing = state.importing;
		if (typeof state.note === 'string') this.note = state.note.slice(0, 4000);
		this.draft = restoredDraft(state.draft);
		this.previous = undefined;
		if (this.draft && state.previous && typeof state.previous.id === 'string' && state.previous.id
			&& Number.isSafeInteger(state.previous.revision) && state.previous.revision >= 1) this.previous = { id: state.previous.id, revision: state.previous.revision };
		this.source = this.draft ? restoredSource(state.source) : undefined;
		// A damaged edit reference must never turn an edit into a new inventory entry.
		if (state.previous != null && !this.previous) { this.draft = null; this.source = undefined; }
		this.creationId = this.draft && !this.previous
			? (validEquipmentCreationId(state.creationId) ? state.creationId : crypto.randomUUID())
			: undefined;
		this.detailsOpen = typeof state.detailsOpen === 'boolean' ? state.detailsOpen : Boolean(this.draft && (this.draft.billing !== 'none' || this.draft.purchasedOn || this.draft.notes));
		this.confirmDiscard = false;
		this.candidates = [];
		if (Array.isArray(state.candidates)) for (const candidate of state.candidates.slice(0, 40)) {
			const draft = restoredDraft(candidate?.draft), source = restoredSource(candidate?.source);
			if (!draft || !source || source.evidence.trim().length < 3) continue;
			try {
				if (source.path !== vaultRelativePath(this.note)) continue;
				validateDraft(draft);
				this.candidates.push({ draft, source });
			} catch { /* Incomplete candidates remain outside the confirmation list. */ }
		}
		this.loadout.restoreViewState(state.loadout);
	}
	mount(root: HTMLElement): void {
		this.unmount();
		this.root = root;
		root.empty(); root.addClass('rpg-equipment');
		this.status = root.createDiv({ cls: 'rpg-equip-message', attr: { role: 'status', 'aria-live': 'polite' } });
		this.scene = root.createDiv({ cls: 'rpg-equip-scene' });
		this.editor = root.createDiv({ cls: 'rpg-equip-edit' });
		this.render();
		if (!this.busy) void this.refresh();
	}
	unmount(): void {
		this.clearUndo?.();
		this.loadout.dispose(); this.root = null;
		this.scene = undefined; this.editor = undefined; this.status = undefined; this.sceneData = undefined;
	}
	setMode(mode: 'view' | 'edit'): void {
		if (this.mode === mode) return;
		this.mode = mode; this.render();
	}
	refresh(): Promise<void> { return this.run(async () => { this.data = await this.service.store.load(); this.loaded = true; }); }
	private async run(action: () => Promise<void>): Promise<void> {
		if (this.busy) return;
		this.clearUndo?.();
		this.busy = true; this.error = false; this.message = '';
		this.render();
		try { await action(); }
		catch (error) { this.message = error instanceof Error ? error.message : "Operation failed, please try again."; this.error = true; }
		finally { this.busy = false; this.render(); }
	}
	private button(parent: HTMLElement, text: string, click: () => void, disabled = false): HTMLButtonElement {
		const button = parent.createEl('button', { text }); button.type = 'button'; button.disabled = disabled || this.busy;
		button.addEventListener('click', click); return button;
	}
	private render(): void {
		const { root, scene, editor, status } = this;
		if (!root || !scene || !editor || !status) return;
		const positions: Array<{ element: HTMLElement; top: number; left: number }> = [];
		for (let element: HTMLElement | null = root; element; element = element.parentElement) positions.push({ element, top: element.scrollTop, left: element.scrollLeft });
		root.classList.toggle('is-view-mode', this.mode === 'view');
		if (this.mode === 'edit' && editor.previousElementSibling !== status) editor.before(status);
		else if (this.mode === 'view' && root.firstElementChild !== status) root.prepend(status);
		status.textContent = this.message || (this.busy ? this.loaded ? 'Working…' : 'Loading equipment…' : '');
		status.classList.toggle('is-error', this.error);
		if (this.loaded && this.sceneData !== this.data) {
			if (!this.loadout.update(this.data)) { scene.empty(); this.loadout.mount(scene, this.data, this.busy); }
			this.sceneData = this.data;
		}
		this.loadout.setBusy(this.busy);
		editor.empty(); editor.hidden = this.mode !== 'edit';
		if (!editor.hidden) this.renderEditControls(editor);
		for (const position of positions) { position.element.scrollTop = position.top; position.element.scrollLeft = position.left; }
	}
	private renderEditControls(root: HTMLElement): void {
		if (this.draft) { this.renderEditor(root); return; }
		const toolbar = root.createDiv({ cls: 'rpg-equip-toolbar' });
		this.button(toolbar, "+ Add equipment", () => { this.startEditor(emptyEquipmentDraft()); }, !this.loaded).dataset.equipmentAdd = '';
		this.button(toolbar, "Extract from note", () => { this.importing = !this.importing; this.render(); }, !this.loaded);
		if (!this.loaded) return;
		const summary = root.createDiv({ cls: 'rpg-equip-summary' });
		const active = this.data.items.filter(item => item.status === 'active');
		for (const kind of ['hardware', 'software'] as const) {
			const cell = summary.createDiv(); cell.createSpan({ text: KIND_LABELS[kind] }); cell.createEl('strong', { text: String(active.filter(item => item.kind === kind).length).padStart(2, '0') });
		}
		const cost = summary.createDiv(); cost.createSpan({ text: "Subscriptions / monthly estimate" });
		cost.createEl('strong', { text: monthlyCosts(active).map(entry => money(entry.minor, entry.currency)).join(' · ') || '—' });
		if (this.importing) this.renderImport(root);
		const filters = root.createDiv({ cls: 'rpg-equip-toolbar' });
		const search = filters.createEl('input', { attr: { type: 'search', placeholder: "Search equipment, category, notes", 'aria-label': "Search equipment" } }); search.value = this.query;
		search.addEventListener('input', () => { this.query = search.value; this.renderList(list); });
		for (const [value, label] of [['all', "All"], ['hardware', "Hardware"], ['software', "Software / subscriptions"]]) {
			const button = this.button(filters, label!, () => { this.kind = value!; this.render(); }); button.classList.toggle('is-active', this.kind === value);
		}
		const archive = this.button(filters, this.archived ? "View in use" : "View archived", () => { this.archived = !this.archived; this.render(); }); archive.classList.toggle('is-active', this.archived);
		const layout = root.createDiv({ cls: 'rpg-equip-layout' });
		const list = layout.createDiv({ cls: 'rpg-equip-grid' }); this.renderList(list);
		const aside = layout.createEl('aside', { cls: 'rpg-equip-renewals' });
		aside.createEl('h3', { text: "Renewal reminders" });
		const upcoming = active.filter(item => { const days = renewalDays(item); return days !== null && days <= 30; }).sort((a, b) => a.renewsOn.localeCompare(b.renewsOn));
		if (!upcoming.length) aside.createEl('p', { text: "No renewal dates recorded in the next 30 days." });
		for (const item of upcoming) {
			const entry = aside.createDiv({ cls: 'rpg-equip-renewal' }); entry.createEl('strong', { text: equipmentLabel(item) });
			entry.createEl('p', { text: `${item.renewsOn} · ${renewalDays(item)! < 0 ? "Date has passed, please verify" : `In ${renewalDays(item)} days`}` });
		}
	}
	private renderList(list: HTMLElement): void {
		list.empty();
		const items = this.data.items.filter(item => item.status === (this.archived ? 'archived' : 'active') && (this.kind === 'all' || item.kind === this.kind) && `${equipmentLabel(item)} ${item.category} ${item.notes}`.toLocaleLowerCase().includes(this.query.toLocaleLowerCase()));
		if (!items.length) {
			const empty = list.createDiv({ cls: 'rpg-equip-empty' });
			empty.createEl('h3', { text: this.data.items.length ? 'No matching equipment' : 'No equipment yet' });
			if (!this.data.items.length) empty.createEl('p', { text: 'Add an item or extract equipment from a note.' });
		}
		for (const item of items) {
			const card = list.createEl('article', { cls: `rpg-equip-card is-${item.kind}`, attr: { 'data-id': item.id } });
			const visual = card.createDiv({ cls: `rpg-equip-visual ${item.image?.background === 'black' ? 'is-black' : item.image?.background === 'transparent' || (!item.image && item.demoAsset) ? 'is-transparent' : ''}` });
			const url = this.service.imageUrl(item);
			if (url) { const image = visual.createEl('img', { attr: { src: url, alt: `AI cartoon illustration of ${equipmentLabel(item)}`, loading: 'lazy' } }); image.addEventListener('error', () => { image.remove(); visual.createSpan({ text: "Image temporarily unavailable" }); }); }
			else { visual.createSpan({ cls: 'rpg-equip-glyph', text: item.kind === 'hardware' ? '◇' : '</>' }); visual.createEl('small', { text: item.kind === 'hardware' ? "Waiting to unlock item image" : "Digital tools" }); }
			const body = card.createDiv({ cls: 'rpg-equip-body' });
			body.createSpan({ cls: 'rpg-kicker', text: `${item.kind === 'hardware' ? 'HARDWARE' : 'SOFTWARE'} / ${item.category || "Uncategorized"}` });
			body.createEl('h3', { text: equipmentLabel(item) }); body.createEl('p', { text: `${BILLING_LABELS[item.billing]}${item.amountMinor === null ? '' : ` · ${money(item.amountMinor, item.currency)}`}` });
			if (item.notes) body.createEl('p', { cls: 'rpg-equip-notes', text: item.notes });
			if (item.purchasedOn) body.createEl('small', { text: `Purchased / started using ${item.purchasedOn}` });
			if (item.source) this.button(body, `Source: ${item.source.path}`, () => { void this.run(() => this.service.openSource(item)); });
			const actions = body.createDiv({ cls: 'rpg-equip-actions' });
			this.button(actions, "Edit", () => { this.startEditor(itemDraft(item), item, item.source); }, Boolean(this.draft));
			this.button(actions, item.status === 'archived' ? "Restore" : "Archive", () => { void this.run(async () => { this.data = await this.service.store.setStatus(item, item.status === 'active' ? 'archived' : 'active'); }); }, Boolean(this.draft));
			if (item.kind === 'hardware' && item.status === 'active') {
				const controls = body.createDiv({ cls: 'rpg-equip-actions' });
				const select = controls.createEl('select', { attr: { 'aria-label': `${equipmentLabel(item)} image background` } });
				select.createEl('option', { value: 'transparent', text: "Transparent background PNG" }); select.createEl('option', { value: 'white', text: "Pure white background" }); select.createEl('option', { value: 'black', text: "Pure black background" }); select.value = this.background;
				select.addEventListener('change', () => { this.background = select.value as EquipmentImageBackground; });
				this.button(controls, item.image ? "Regenerate (paid)" : "Generate item image (paid)", () => { const background = select.value as EquipmentImageBackground; void this.run(async () => {
					await this.service.generate(item, background, message => { this.message = message; this.render(); }); this.data = await this.service.store.load();
				}); }, Boolean(this.draft));
				body.createEl('small', { text: "AI illustration · sends name and category only · one per request" });
			}
		}
	}
	private startEditor(draft: EquipmentDraft, previous?: EquipmentItem, source?: EquipmentItem['source']): void {
		if (this.busy || this.draft) return;
		this.draft = draft; this.previous = previous; this.source = source;
		this.creationId = previous ? undefined : crypto.randomUUID();
		this.detailsOpen = Boolean(draft.billing !== 'none' || draft.notes || draft.purchasedOn || draft.renewsOn);
		this.confirmDiscard = false; this.message = ''; this.error = false;
		this.render(); this.root?.querySelector<HTMLInputElement>('form input[name=name]')?.focus(); this.stateChanged();
	}
	private clearEditor(): void {
		this.draft = null; this.creationId = undefined; this.previous = undefined; this.source = undefined;
		this.detailsOpen = false; this.confirmDiscard = false; this.stateChanged();
	}
	private hasChanges(draft: EquipmentDraft): boolean {
		const item = this.previous && this.data.items.find(entry => entry.id === this.previous?.id);
		if (this.source && !this.previous || this.previous && (!item || this.previous.revision !== item.revision)) return true;
		const base = item ? itemDraft(item) : emptyEquipmentDraft();
		return (Object.keys(emptyEquipmentDraft()) as (keyof EquipmentDraft)[]).some(key => draft[key] !== base[key]);
	}
	private renderEditor(root: HTMLElement): void {
		const draft = this.draft!;
		const cancel = () => {
			this.clearEditor(); this.message = ''; this.error = false; this.render();
			this.root?.querySelector<HTMLButtonElement>('[data-equipment-add]')?.focus();
		};
		const form = renderEquipmentEditor(root, {
			draft, editing: !!this.previous, busy: this.busy, source: this.source, detailsOpen: this.detailsOpen,
			duplicate: candidate => this.data.items.some(item => item.id !== this.previous?.id && item.kind === candidate.kind && item.name.trim().toLocaleLowerCase() === candidate.name.trim().toLocaleLowerCase()),
			onDetailsToggle: open => { if (form.isConnected && this.draft === draft) this.detailsOpen = open; },
			onSave: () => {
				if (!form.isConnected || this.confirmDiscard || this.draft !== draft || this.busy) return;
				void this.run(async () => {
					this.data = await this.service.store.save(draft, this.previous, this.source, this.creationId);
					this.clearEditor(); this.message = 'Equipment saved.';
				});
			},
			onCancel: () => {
				if (this.busy || this.draft !== draft) return;
				if (!this.hasChanges(draft)) { cancel(); return; }
				this.confirmDiscard = true; this.render();
				this.root?.querySelector<HTMLButtonElement>('[data-keep-draft]')?.focus();
			},
		});
		if (this.confirmDiscard) {
			form.inert = true;
			const prompt = root.createDiv({ cls: 'rpg-equip-discard', attr: { role: 'group', 'aria-label': 'Discard unsaved changes?' } });
			prompt.createEl('p', { text: 'Discard unsaved changes? Your inventory will stay as it is.' });
			this.button(prompt, 'Keep editing', () => {
				this.confirmDiscard = false; this.render(); this.root?.querySelector<HTMLInputElement>('input[name=name]')?.focus();
			}).dataset.keepDraft = '';
			this.button(prompt, 'Discard changes', cancel);
		}
	}
	private renderImport(root: HTMLElement): void {
		const box = root.createDiv({ cls: 'rpg-equip-editor' }); box.createEl('h3', { text: "Extract from specified note" });
		box.createEl('p', { text: 'Send one selected note to the shared language model and review its equipment candidates. Confirm prices and dates before saving.' });
		const input = box.createEl('input', { attr: { placeholder: "Note path in vault, e.g. Life/My Devices.md", 'aria-label': "Note path", list: 'rpg-equipment-notes' } }); input.value = this.note; input.disabled = this.busy;
		input.addEventListener('input', () => {
			if (input.value === this.note) return;
			this.note = input.value;
			this.candidates = [];
			box.querySelectorAll('.rpg-equip-candidate').forEach(row => row.remove());
			this.message = '';
			if (this.status) this.status.textContent = '';
			this.stateChanged();
		});
		const options = box.createEl('datalist', { attr: { id: 'rpg-equipment-notes' } });
		for (const path of this.service.notes()) options.createEl('option', { value: path });
		this.button(box, "Extract candidates (send body)", () => {
			// A failed refresh must not leave the previous note's suggestions available for import.
			this.candidates = [];
			void this.run(async () => {
				if (!this.canExtract()) throw new Error("The tech graph is still building. Please finish it before extracting equipment.");
				this.candidates = await this.service.extract(this.note);
				this.message = `Extracted ${this.candidates.length} candidates. Please review each before adding.`;
			}).then(() => this.stateChanged());
		});
		for (const candidate of this.candidates) {
			const row = box.createDiv({ cls: 'rpg-equip-candidate' }); row.createEl('strong', { text: candidate.draft.name }); row.createEl('blockquote', { text: candidate.source.evidence });
			const duplicate = this.data.items.some(item => item.name.trim().toLocaleLowerCase() === candidate.draft.name.trim().toLocaleLowerCase() && item.kind === candidate.draft.kind);
			this.button(row, duplicate ? "Equipment with the same name already exists, please verify" : "Review and add", () => { this.startEditor({ ...candidate.draft }, undefined, candidate.source); }, duplicate || Boolean(this.draft));
		}
	}
}
