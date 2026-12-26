import { ItemView, Notice, setIcon, WorkspaceLeaf } from 'obsidian';
import type PersonalRpgPanelPlugin from './main';
import { GlassNavigation, trackButtonLight } from './glassNavigation';
import { ForceLayout } from './forceLayout';
import { EquipmentView } from './equipmentView';
import { MainlineView } from './mainlineView';
import { DiaryView } from './diaryView';
import { WealthView } from './wealthView';
import { GraphNavigation } from './graphNavigation';
import { emptyLayout, normalizeLayout } from './graphLayout';
import { normalizePanelViewState, scrollPosition } from './panelViewState';
import { TechnologySphere } from './technologySphere';
import type { SphereScene } from './technologySphere';
import type { PanelMode, PanelPage, PanelViewState, ScrollPosition, TechnologyGraphView } from './panelViewState';
import type { GraphLayout, ScopeLayout } from './graphLayout';
import type { PositionedConcept, TechnologyConcept, TechnologyEdge, TechnologyGraphData, TechnologyMention } from './technologyGraph';

export const RPG_PANEL_VIEW_TYPE = 'personal-rpg-panel-view';
const GRAPH_WIDTH = 1800;
const GRAPH_HEIGHT = 1080;

export type { PanelPage } from './panelViewState';

interface DragState {
	id: string;
	pointerId: number;
	startClientX: number;
	startClientY: number;
	startX: number;
	startY: number;
	moved: boolean;
}

export const PAGES: Array<{ id: PanelPage; label: string; command: string }> = [
	{ id: 'technologies', label: 'Technology map', command: '1' },
	{ id: 'equipment', label: 'Equipment', command: '2' },
	{ id: 'mainline', label: 'Mainline', command: '3' },
	{ id: 'wealth', label: 'Wealth', command: '4' },
];

export class PersonalRpgPanelView extends ItemView {
	private equipmentView?: EquipmentView;
	private mainlineView?: MainlineView | DiaryView;
	async refreshDiary(): Promise<void> { if (this.mainlineView instanceof DiaryView) await this.mainlineView.refresh(); }
	private wealthView?: WealthView;
	private activePage: PanelPage = 'technologies';
	private panelMode: PanelMode = 'view';
	private graph: TechnologyGraphData = { version: 1, updatedAt: 'empty', concepts: [], edges: [] };
	private mentions: TechnologyMention[] = [];
	private layout: GraphLayout = emptyLayout();
	private selectedId: string | null = null;
	private selectedRelation?: { source: string; target: string; type: string };
	private search = '';
	private typeFilter = 'overview';
	private revealedId: string | null = null;
	private graphNav = new GraphNavigation(this.graph);
	private breadcrumb: string[] = [];
	private offsetX = 0;
	private offsetY = 0;
	private scale = 0.82;
	private panning = false;
	private lastPointerX = 0;
	private lastPointerY = 0;
	private dragging: DragState | null = null;
	private suppressClick = false;
	private force: ForceLayout | null = null;
	private sphere?: TechnologySphere;
	private sphereScene?: SphereScene;
	private graphView: TechnologyGraphView = 'sphere';
	private layoutDirty = false;
	private layoutRoot?: string;
	private refreshGeneration = 0;
	private layoutPaused = false;
	private graphSignature = '';
	private autoFit = true;
	private savedState = normalizePanelViewState();
	private pageRoots = new Map<PanelPage, HTMLElement>();
	private header?: HTMLElement;
	private pageNavigation?: HTMLElement;
	private glassNav?: GlassNavigation;
	private pages?: HTMLElement;
	private progressHost?: HTMLElement;
	private technologyDirty = true;
	private graphLoaded = false;
	private technologyNeedsLoad = true;
	private technologyLoad?: Promise<void>;
	private technologyError = '';
	private viewStateTimer?: number;
	private lastSavedState = '';
	private closed = false;
	private pendingScroll?: { page: PanelPage; position: ScrollPosition };

	constructor(leaf: WorkspaceLeaf, private readonly plugin: PersonalRpgPanelPlugin) {
		super(leaf);
		this.layoutPaused = this.contentEl.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches ?? false;
		const saved = normalizePanelViewState(this.plugin.settings?.panelViewState);
		if (saved.dataFolder === this.plugin.settings?.dataFolder) this.restoreState(saved);
		const remember = (event: Event) => {
			if (['wheel', 'pointerdown', 'keydown'].includes(event.type) && (event.target as HTMLElement)?.closest?.('.rpg-module-page')) this.pendingScroll = undefined;
			this.scheduleViewState();
		};
		for (const event of ['input', 'change', 'click', 'scroll', 'toggle', 'pointerdown', 'pointerup', 'keydown', 'wheel']) {
			this.contentEl.addEventListener(event, remember, true);
			this.register(() => this.contentEl.removeEventListener(event, remember, true));
		}
		const shortcut = (event: KeyboardEvent) => {
			if (this.closed || event.defaultPrevented || !event.ctrlKey || event.metaKey || event.altKey) return;
			const update = event.shiftKey && event.key.toLowerCase() === 'u';
			if (!update && (event.shiftKey || event.key.toLowerCase() !== 'r')) return;
			event.preventDefault(); event.stopPropagation();
			if (event.repeat) return;
			if (update) { void this.plugin.updateMainlineAndTechnology(); return; }
			void this.refreshAllModules().catch(error => console.error('[Personal RPG Panel] refresh failed', error));
		};
		this.contentEl.addEventListener('keydown', shortcut, true);
		this.register(() => this.contentEl.removeEventListener('keydown', shortcut, true));
		const mutations = new MutationObserver(() => this.restorePendingScroll());
		mutations.observe(this.contentEl, { childList: true, subtree: true });
		this.register(() => mutations.disconnect());
		this.register(() => this.stopForce());
		this.register(trackButtonLight(this.contentEl));
		this.register(() => this.disposeSphere());
		this.register(() => this.equipmentView?.unmount());
		this.register(() => this.mainlineView?.unmount());
		this.register(() => this.wealthView?.unmount());
		this.register(() => { void this.flushViewState(); });
	}

	getViewType() { return RPG_PANEL_VIEW_TYPE; }
	getDisplayText() { return 'Personal RPG Panel'; }
	getIcon() { return 'git-fork'; }

	async onOpen() {
		this.closed = false;
		void this.refresh().catch(error => console.error('[Personal RPG Panel] view refresh failed', error));
	}
	async onClose() {
		this.closed = true; this.refreshGeneration++;
		this.sphere?.setActive(false);
		await this.flushViewState(); await this.persistLayout();
		this.disposePages(); this.contentEl.empty();
	}

	getState(): Record<string, unknown> { return { ...this.snapshotState() }; }
	async setState(value: unknown): Promise<void> {
		const state = normalizePanelViewState(value);
		if (state.dataFolder !== this.plugin.settings?.dataFolder) return;
		const mounted = Boolean(this.pages);
		this.disposePages(); this.restoreState(state);
		if (!mounted || this.closed) return;
		if (this.graphLoaded) this.validateTechnologyState();
		this.render();
		if (this.activePage === 'technologies') void this.ensureTechnologyData();
	}

	private restoreState(state: PanelViewState): void {
		this.savedState = structuredClone(state); this.activePage = state.activePage;
		this.panelMode = state.mode ?? 'view';
		const technology = state.technology;
		this.graphView = technology?.graphView ?? 'sphere';
		if (!technology) return;
		this.breadcrumb = [...technology.breadcrumb]; this.selectedId = technology.selectedId; this.revealedId = technology.revealedId;
		this.selectedRelation = technology.relation;
		this.search = technology.search; this.typeFilter = technology.typeFilter;
		this.offsetX = technology.offsetX; this.offsetY = technology.offsetY; this.scale = technology.scale;
		if (technology.layoutPaused !== undefined) this.layoutPaused = technology.layoutPaused;
		this.autoFit = false;
	}

	private snapshotState(): PanelViewState {
		const active = this.pageRoots.get(this.activePage);
		if (active?.isConnected && !active.hidden && this.pendingScroll?.page !== this.activePage) this.savedState.scroll[this.activePage] = { top: this.contentEl.scrollTop, left: this.contentEl.scrollLeft };
		this.captureTechnologyScroll();
		const details = this.savedState.technology?.details ?? {};
		const modules = { ...this.savedState.modules };
		if (this.equipmentView) modules.equipment = this.equipmentView.getViewState();
		if (this.mainlineView) modules[this.mainlineView instanceof DiaryView ? 'diary' : 'mainline'] = this.mainlineView.getViewState();
		if (this.wealthView) modules.wealth = this.wealthView.getViewState();
		this.savedState = {
			version: 1, dataFolder: this.layoutRoot ?? this.plugin.settings?.dataFolder ?? '', activePage: this.activePage, mode: this.panelMode,
			scroll: { ...this.savedState.scroll }, modules,
			technology: { breadcrumb: [...this.breadcrumb], selectedId: this.selectedId, revealedId: this.revealedId,
				search: this.search, typeFilter: this.typeFilter, offsetX: this.offsetX, offsetY: this.offsetY,
				scale: this.scale, layoutPaused: this.layoutPaused, graphView: this.graphView, details,
				...(this.selectedRelation ? { relation: { ...this.selectedRelation } } : {}) },
		};
		return structuredClone(this.savedState);
	}

	private scheduleViewState(): void {
		if (this.closed) return;
		const win = this.contentEl.ownerDocument.defaultView!;
		win.clearTimeout(this.viewStateTimer);
		this.viewStateTimer = win.setTimeout(() => { void this.flushViewState(); }, 180);
	}

	async flushViewState(): Promise<void> {
		this.contentEl.ownerDocument.defaultView?.clearTimeout(this.viewStateTimer); this.viewStateTimer = undefined;
		const state = this.snapshotState(), signature = JSON.stringify(state);
		if (!state.dataFolder || signature === this.lastSavedState) return;
		this.app.workspace?.requestSaveLayout?.();
		try { await this.plugin.savePanelViewState?.(state); this.lastSavedState = signature; }
		catch (error) { console.error('[Personal RPG Panel] view state save failed', error); new Notice('Could not save the panel view. Check vault access.'); }
	}

	private captureTechnologyScroll(): void {
		const root = this.pageRoots.get('technologies');
		if (!root?.isConnected || root.hidden) return;
		const details: Record<string, ScrollPosition> = {};
		for (const selector of ['.rpg-tech-detail', '.rpg-topic-supports', '.rpg-topic-sources']) {
			const element = root.querySelector<HTMLElement>(selector);
			if (element) details[selector] = { top: element.scrollTop, left: element.scrollLeft };
		}
		if (this.savedState.technology) this.savedState.technology.details = details;
		else this.savedState.technology = { breadcrumb: [], selectedId: null, revealedId: null, search: '', typeFilter: 'overview', offsetX: 0, offsetY: 0, scale: 0.82, details };
	}

	private restoreScroll(): void {
		const position = scrollPosition(this.savedState.scroll[this.activePage]);
		this.pendingScroll = { page: this.activePage, position }; this.restorePendingScroll();
		if (this.activePage !== 'technologies') return;
		for (const [selector, saved] of Object.entries(this.savedState.technology?.details ?? {})) {
			const element = this.pageRoots.get('technologies')?.querySelector<HTMLElement>(selector);
			if (element) { element.scrollTop = saved.top; element.scrollLeft = saved.left; }
		}
	}

	private restorePendingScroll(): void {
		const pending = this.pendingScroll;
		if (!pending || pending.page !== this.activePage || this.closed) return;
		this.contentEl.scrollTop = pending.position.top; this.contentEl.scrollLeft = pending.position.left;
		if (this.contentEl.scrollHeight - this.contentEl.clientHeight >= pending.position.top - 1
			&& this.contentEl.scrollWidth - this.contentEl.clientWidth >= pending.position.left - 1) this.pendingScroll = undefined;
	}

	private validateTechnologyState(): void {
		const path = this.graphNav.validPath(this.breadcrumb);
		if (path.length !== this.breadcrumb.length) { this.autoFit = true; this.offsetX = 0; this.offsetY = 0; }
		this.breadcrumb = path;
		if (this.selectedRelation && !this.graph.edges.some(edge => edge.source === this.selectedRelation!.source && edge.target === this.selectedRelation!.target && edge.type === this.selectedRelation!.type)) this.selectedRelation = undefined;
		if (!this.selectedId || (!this.graphNav.level(this.currentParent).includes(this.selectedId) && this.selectedId !== this.currentParent)) this.selectedId = this.currentParent ?? null;
		if (this.selectedRelation) this.selectedId = null;
		if (!this.graphNav.byId.has(this.revealedId ?? '')) this.revealedId = null;
		const types = new Set(['overview', 'all', ...this.graph.concepts.map(concept => concept.type)]);
		if (!types.has(this.typeFilter)) this.typeFilter = 'overview';
	}

	private disposePages(): void {
		this.glassNav?.dispose(); this.glassNav = undefined;
		this.equipmentView?.unmount(); this.mainlineView?.unmount(); this.wealthView?.unmount(); this.stopForce();
		this.disposeSphere();
		this.equipmentView = undefined; this.mainlineView = undefined; this.wealthView = undefined;
		this.pageRoots.clear(); this.header = undefined; this.pageNavigation = undefined; this.pages = undefined; this.progressHost = undefined;
		this.technologyDirty = true;
		this.pendingScroll = undefined;
	}

	private disposeSphere(): void {
		this.sphere?.dispose(); this.sphere = undefined; this.sphereScene = undefined;
	}

	async refresh() {
		if (this.closed) return;
		const generation = ++this.refreshGeneration;
		const startup = this.plugin.getStartupStatus?.();
		if (startup && startup.state !== 'ready') {
			this.disposePages(); this.contentEl.empty();
			const status = this.contentEl.createDiv({ cls: 'rpg-empty-state', attr: { role: 'status' } });
			status.createEl('h3', { text: startup.state === 'error' ? 'Check the panel data folder' : 'Starting your panel…' });
			if (startup.error) status.createEl('p', { text: startup.error });
			if (startup.state === 'error') {
				const retry = status.createEl('button', { text: 'Retry initialization', attr: { type: 'button' } });
				retry.addEventListener('click', () => { retry.disabled = true; void this.plugin.initializeData().catch(error => { retry.disabled = false; console.error('[Personal RPG Panel] retry failed', error); }); });
			}
			return;
		}
		const root = this.plugin.settings?.dataFolder;
		this.snapshotState();
		this.stopForce();
		const savingLayout = this.persistLayout();
		if (this.layoutRoot && root !== this.layoutRoot) {
			this.disposePages();
			this.graphLoaded = false;
			const saved = normalizePanelViewState(this.plugin.settings?.panelViewState);
			this.breadcrumb = []; this.selectedId = null; this.selectedRelation = undefined; this.revealedId = null; this.search = ''; this.typeFilter = 'overview';
			this.offsetX = 0; this.offsetY = 0; this.scale = 0.82; this.autoFit = true;
			this.graphView = 'sphere';
			this.savedState = normalizePanelViewState();
			if (saved.dataFolder === root) this.restoreState(saved);
		}
		this.layoutRoot = root;
		this.technologyNeedsLoad = true; this.technologyLoad = undefined; this.technologyError = '';
		const page = this.activePage;
		const pageWasMounted = this.pageRoots.has(page);
		this.showPage(); this.restoreScroll(); this.scheduleViewState();
		if (page === 'technologies') return this.ensureTechnologyData(savingLayout);
		await savingLayout;
		if (generation !== this.refreshGeneration || page !== this.activePage || !pageWasMounted) return;
		if (page === 'equipment') await this.equipmentView?.refresh();
		if (page === 'mainline') await this.mainlineView?.refresh();
		if (page === 'wealth') await this.wealthView?.refresh();
	}

	async refreshTechnology(): Promise<void> {
		if (this.activePage === 'technologies') return this.refresh();
		// Keep the active page intact while invalidating the hidden map.
		this.refreshGeneration++;
		this.technologyNeedsLoad = true;
		this.technologyLoad = undefined;
		this.technologyError = '';
	}

	async refreshAllModules(): Promise<void> {
		const page = this.activePage;
		const current = this.refresh();
		const startup = this.plugin.getStartupStatus?.();
		if (startup && startup.state !== 'ready') return current;
		await Promise.all([
			current,
			page !== 'technologies' && this.pageRoots.has('technologies') ? this.ensureTechnologyData() : undefined,
			page !== 'equipment' ? this.equipmentView?.refresh() : undefined,
			page !== 'mainline' ? this.mainlineView?.refresh() : undefined,
			page !== 'wealth' ? this.wealthView?.refresh() : undefined,
		]);
	}

	private ensureTechnologyData(savingLayout = Promise.resolve()): Promise<void> {
		if (!this.technologyNeedsLoad) return Promise.resolve();
		if (this.technologyLoad) return this.technologyLoad;
		const generation = this.refreshGeneration;
		const current = () => generation === this.refreshGeneration && !this.closed;
		const load = savingLayout.then(async () => {
			if (!current()) return;
			const service = this.plugin.getService();
			const [graph, mentions, layout] = await Promise.all([service.loadGraph(), service.loadMentions(), this.plugin.loadLayout()]);
			if (!current()) return;
			this.graph = graph; this.mentions = mentions; this.layout = normalizeLayout(layout);
			this.graphNav = new GraphNavigation(graph);
			this.graphLoaded = true; this.technologyNeedsLoad = false; this.technologyDirty = true; this.technologyError = '';
			this.validateTechnologyState();
			if (this.activePage === 'technologies') this.render();
		}).catch(error => {
			if (!current()) return;
			this.technologyError = error instanceof Error ? error.message : String(error);
			console.error('[Personal RPG Panel] technology load failed', error);
			if (this.activePage === 'technologies') this.render();
		}).finally(() => { if (this.technologyLoad === load) this.technologyLoad = undefined; });
		this.technologyLoad = load;
		return load;
	}

	setPage(page: PanelPage) {
		if (this.activePage === page && this.pageRoots.has(page)) {
			this.contentEl.scrollTo({ top: 0, behavior: this.contentEl.ownerDocument.defaultView!.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
			return;
		}
		this.snapshotState();
		if (this.activePage === 'technologies') this.force?.pause(true);
		this.activePage = page;
		const startup = this.plugin.getStartupStatus?.();
		if (startup && startup.state !== 'ready') return;
		this.showPage(); this.restoreScroll(); this.scheduleViewState();
		if (page === 'technologies') void this.ensureTechnologyData();
	}

	renderProgressUpdate() {
		this.syncUpdateButton();
		if (this.progressHost) { this.progressHost.empty(); this.renderProgress(this.progressHost); }
		for (const button of Array.from(this.pageRoots.get('technologies')?.querySelectorAll<HTMLButtonElement>('.rpg-graph-build') ?? [])) button.disabled = this.plugin.isBuildRunning();
	}

	private render() {
		this.snapshotState();
		if (this.activePage === 'technologies') this.technologyDirty = true;
		this.showPage(); this.restoreScroll(); this.scheduleViewState();
	}

	private showPage(): void {
		if (this.closed) return;
		if (this.mainlineView && (this.mainlineView instanceof MainlineView) !== Boolean(this.plugin.settings.mainlineLegacyView)) {
			this.snapshotState(); this.mainlineView.unmount(); this.mainlineView = undefined;
			this.pageRoots.get('mainline')?.remove(); this.pageRoots.delete('mainline');
		}
		if (!this.pages) {
			this.contentEl.empty(); this.contentEl.addClass('personal-rpg-panel', 'rpg-panel', 'rpg-field-notes');
			const shell = this.contentEl.createDiv({ cls: 'rpg-shell' });
			this.pageNavigation = shell.createDiv({ cls: 'rpg-mast' }); this.renderNav(this.pageNavigation);
			this.header = shell.createDiv({ cls: 'rpg-heading' });
			this.pages = shell.createDiv({ cls: 'rpg-module-pages' });
		}
		if (this.pages.dataset.currentPage !== this.activePage) {
			const prev = PAGES.findIndex(p => p.id === this.pages!.dataset.currentPage);
			this.pages.style.setProperty('--fn-enter', prev > PAGES.findIndex(p => p.id === this.activePage) ? '-16px' : '16px');
			this.pages.dataset.currentPage = this.activePage;
			this.header!.empty(); this.renderHeader(this.header!);
		}
		this.syncMode();
		this.syncUpdateButton();
		for (const button of Array.from(this.pageNavigation!.querySelectorAll<HTMLButtonElement>('[data-panel-page]'))) {
			button.classList.toggle('is-active', button.dataset.panelPage === this.activePage);
			button.setAttribute('aria-pressed', String(button.dataset.panelPage === this.activePage));
		}
		this.glassNav?.sync();
		let root = this.pageRoots.get(this.activePage);
		const fresh = !root;
		if (!root) {
			root = this.pages.createDiv({ cls: 'rpg-content rpg-module-page', attr: { 'data-panel-module': this.activePage } });
			this.pageRoots.set(this.activePage, root);
		}
		for (const [page, element] of this.pageRoots) element.hidden = page !== this.activePage;
		this.wealthView?.setVisible(this.activePage === 'wealth');
		if (this.activePage === 'technologies') {
			if (fresh || this.technologyDirty) {
				this.stopForce(); void this.persistLayout(); root.empty(); this.renderTechnologyPage(root); this.technologyDirty = false;
			} else this.force?.pause(this.layoutPaused);
		} else if (fresh && this.activePage === 'equipment') {
			this.equipmentView = new EquipmentView(this.plugin.getEquipmentService(), () => !this.plugin.isBuildRunning() && !this.plugin.getMainlineService().busy, () => this.scheduleViewState());
			this.equipmentView.restoreViewState(this.savedState.modules.equipment); this.equipmentView.setMode(this.panelMode); this.equipmentView.mount(root);
		} else if (fresh && this.activePage === 'mainline') {
			this.mainlineView = this.plugin.settings.mainlineLegacyView ? new MainlineView(this.plugin.getMainlineService())
				: new DiaryView(this.plugin.getDiaryService(), () => this.plugin.settings.mainlineDiaryFolders, candidate => this.plugin.suggestDiary(candidate), path => this.plugin.discoverDiary(path));
			this.mainlineView.restoreViewState(this.savedState.modules[this.plugin.settings.mainlineLegacyView ? 'mainline' : 'diary']); this.mainlineView.setMode(this.panelMode); this.mainlineView.mount(root);
		} else if (fresh && this.activePage === 'wealth') {
			this.wealthView = new WealthView(this.plugin.getWealthService(), () => this.scheduleViewState());
			this.wealthView.restoreViewState(this.savedState.modules.wealth); this.wealthView.setMode(this.panelMode); this.wealthView.mount(root);
		}
		if (this.activePage === 'equipment') this.equipmentView?.setMode(this.panelMode);
		if (this.activePage === 'mainline') this.mainlineView?.setMode(this.panelMode);
		if (this.activePage === 'wealth') this.wealthView?.setMode(this.panelMode);
		if (this.activePage === 'mainline' && this.mainlineView instanceof DiaryView) this.mainlineView.reveal();
		this.sphere?.setActive(this.activePage === 'technologies' && this.graphView === 'sphere' && this.sphere.element.isConnected);
	}

	private renderHeader(container: HTMLElement) {
		const header = container.createDiv({ cls: 'rpg-header' });
		const identity = header.createDiv({ cls: 'rpg-identity' });
		const titles: Record<PanelPage, string> = {
			technologies: 'Technology',
			equipment: 'Equipment',
			mainline: this.plugin.settings.mainlineLegacyView ? 'Legacy quests' : 'Mainline',
			wealth: 'Wealth',
		};
		identity.createEl('h2', { text: titles[this.activePage] });
	}

	private syncUpdateButton(): void {
		const button = this.pageNavigation?.querySelector<HTMLButtonElement>('.rpg-panel-update');
		if (!button) return;
		const visible = (this.activePage === 'technologies' || this.activePage === 'mainline')
			&& typeof this.plugin.updateMainlineAndTechnology === 'function';
		const running = this.plugin.isBuildRunning();
		if (button.ariaHidden === String(!visible) && button.ariaBusy === String(running)) return;
		button.disabled = !visible || running;
		button.ariaHidden = String(!visible);
		button.ariaBusy = String(running);
	}

	private syncMode(): void {
		const toggle = this.pageNavigation!.querySelector<HTMLButtonElement>('.rpg-panel-mode-toggle')!;
		if (toggle.dataset.mode === this.panelMode) return;
		const editing = this.panelMode === 'edit';
		toggle.dataset.mode = this.panelMode;
		toggle.empty();
		setIcon(toggle.createSpan({ attr: { 'aria-hidden': 'true' } }), editing ? 'check' : 'pencil');
		toggle.createSpan({ text: editing ? 'View mode' : 'Edit mode' });
		toggle.classList.toggle('is-editing', editing);
		toggle.setAttribute('aria-pressed', String(editing));
	}


	private renderNav(container: HTMLElement) {
		const nav = container.createEl('nav', { cls: 'rpg-page-nav', attr: { 'aria-label': 'Personal RPG Panel' } });
		PAGES.forEach((page, index) => {
			const button = nav.createEl('button', { cls: 'rpg-page-button', attr: { type: 'button', 'aria-label': page.command + ' ' + page.label } });
			button.dataset.panelPage = page.id;
			button.createSpan({ text: page.id === 'technologies' ? 'Technology' : page.label });
			button.addEventListener('click', () => this.setPage(page.id));
			button.addEventListener('keydown', event => {
				const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
				if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
				event.preventDefault();
				const next = nav.querySelectorAll<HTMLButtonElement>('button')[(index + step + PAGES.length) % PAGES.length]!;
				next.focus({ preventScroll: true });
				next.click();
			});
		});
		this.glassNav = new GlassNavigation(nav);
		const label = 'Update Mainline and Technology';
		const update = container.createEl('button', { cls: 'rpg-panel-update', attr: { type: 'button', title: label + ' (Ctrl+Shift+U)', 'aria-label': label, 'aria-keyshortcuts': 'Control+Shift+U' } });
		setIcon(update, 'refresh-cw');
		update.addEventListener('click', () => { void this.plugin.updateMainlineAndTechnology(); });
		const toggle = container.createEl('button', { cls: 'rpg-panel-mode-toggle', attr: { type: 'button' } });
		toggle.addEventListener('click', () => {
			this.panelMode = this.panelMode === 'view' ? 'edit' : 'view';
			this.render();
			toggle.focus({ preventScroll: true });
			void this.flushViewState();
		});
	}

	private renderTechnologyPage(container: HTMLElement) {
		if (!this.graphLoaded) {
			const status = container.createDiv({ cls: 'rpg-empty-state', attr: { role: 'status' } });
			status.createEl('h3', { text: this.technologyError ? 'Unable to load the technology map' : 'Loading technology map…' });
			if (this.technologyError) {
				status.createEl('p', { text: this.technologyError });
				this.toolButton(status, 'Retry', () => { this.technologyError = ''; this.render(); void this.ensureTechnologyData(); });
			}
			return;
		}
		const panel = container.createDiv({ cls: 'rpg-technology-panel' });
		const atlas = this.graphView === 'sphere' && this.graph.concepts.length > 0;
		panel.classList.toggle('is-atlas', atlas);
		const tools = atlas ? panel.createDiv({ cls: 'rpg-atlas-tools' }) : panel;
		if (!atlas) this.renderBreadcrumb(tools);
		else this.renderHierarchyWarning(tools);
		this.renderToolbar(tools);
		this.progressHost = tools.createDiv(); this.renderProgress(this.progressHost);
		if (this.graph.concepts.length === 0) {
			const empty = panel.createDiv({ cls: 'rpg-empty-state' });
			empty.createEl('h3', { text: 'No technology evidence yet' });
			if (this.panelMode === 'edit') {
				empty.createEl('p', { text: 'Configure analysis folders and an LLM endpoint, then build the graph.' });
				this.toolButton(empty, 'Build first graph', () => { void this.plugin.runGraphBuild(false); }, this.plugin.isBuildRunning()).addClass('rpg-graph-build');
			} else empty.createEl('p', { text: 'Enter edit mode to build the graph.' });
			return;
		}

		const body = panel.createDiv({ cls: 'rpg-graph-body' });
		const graph = body.createDiv({ cls: this.graphView === 'sphere' ? 'rpg-dag-canvas rpg-sphere-host' : 'rpg-dag-canvas' });
		const topics = this.visibleTopics();
		const visibleIds = new Set(topics.map((concept) => concept.id));
		const visibleEdges = this.graph.edges.filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target));
		if (this.graphView === 'sphere') this.renderSphere(graph, topics, visibleEdges);
		else this.renderFlatGraph(graph, this.positionConcepts(topics), visibleEdges);
		if (!topics.length) {
			const empty = graph.createDiv({ cls: 'rpg-level-empty' });
			empty.createEl('p', { text: 'No nodes match in this level.' });
			this.toolButton(empty, 'Clear filters', () => { this.search = ''; this.typeFilter = 'all'; this.render(); });
		}
		this.renderDetail(body);
	}

	private renderSphere(host: HTMLElement, topics: TechnologyConcept[], links: TechnologyEdge[]): void {
		if (!this.sphere) this.sphere = new TechnologySphere(host, id => this.openConcept(id), id => this.highlightTopic(id));
		else host.append(this.sphere.element);
		const parent = this.graphNav.byId.get(this.currentParent ?? '');
		this.sphereScene = {
			path: this.breadcrumb, topics: topics.map(({ id, name, type }) => ({ id, name, type })),
			links: links.map(({ source, target }) => ({ source, target })), selectedId: this.selectedId,
			parent: parent && { id: parent.id, name: parent.name, type: parent.type },
		};
		this.sphere.update(this.sphereScene);
	}

	private renderFlatGraph(host: HTMLElement, concepts: PositionedConcept[], edges: TechnologyEdge[]): void {
		this.bindPanAndZoom(host);
		const viewport = host.createDiv({ cls: 'rpg-dag-viewport', attr: { style: this.viewportStyle() } });
		this.renderEdges(viewport, concepts, edges);
		this.renderNodes(viewport, concepts);
		if (this.panelMode === 'edit') this.renderLegend(host);
		this.startForce(viewport, concepts, edges);
	}

	private get currentParent(): string | null { return this.breadcrumb[this.breadcrumb.length - 1] ?? null; }

	private get scopeLayout(): ScopeLayout {
		if (this.currentParent === null) return this.layout;
		// Prefix prevents concept IDs such as __proto__ from being object properties.
		const key = `node:${this.currentParent}`;
		return this.layout.scopes[key] ??= { positions: {}, pinnedIds: [] };
	}

	private navigate(path: string[], selected: string | null = null, reveal = false) {
		this.selectedRelation = undefined;
		this.stopForce();
		void this.persistLayout();
		this.breadcrumb = this.graphNav.validPath(path);
		this.search = ''; this.revealedId = reveal ? selected : null;
		this.selectedId = selected ?? this.currentParent;
		this.autoFit = true; this.graphSignature = '';
		this.offsetX = 0; this.offsetY = 0;
		this.render();
		this.focusTechnologyLocation();
	}

	private focusTechnologyLocation(): void {
		const page = this.pageRoots.get('technologies');
		const heading = page?.querySelector<HTMLElement>('.is-atlas .rpg-tech-detail h3');
		if (heading) {
			heading.tabIndex = -1;
			heading.focus({ preventScroll: true });
			// A topic near the end of a long index may lead to another long index.
			const mast = this.pageNavigation?.getBoundingClientRect().bottom ?? 0;
			const top = heading.getBoundingClientRect().top;
			if (top < mast + 50) this.contentEl.scrollTop = Math.max(0, this.contentEl.scrollTop + top - mast - 72);
			return;
		}
		page?.querySelector<HTMLElement>('.rpg-breadcrumb [aria-current="page"]')?.focus({ preventScroll: true });
	}

	private openConcept(id: string) {
		if (!(this.graphNav.children.get(id)?.length)) { this.selectConcept(id); return; }
		const path = this.graphNav.level(this.currentParent).includes(id)
			? [...this.breadcrumb, id] : this.graphNav.pathTo(id, this.breadcrumb);
		this.navigate(path, id);
	}

	private revealConcept(id: string) {
		this.selectedRelation = undefined;
		if (this.graphNav.level(this.currentParent).includes(id)) {
			this.search = ''; this.revealedId = id; this.selectedId = id; this.render();
		} else {
			const path = this.graphNav.pathTo(id, this.breadcrumb);
			if (!path.length) return;
			this.navigate(path.slice(0, -1), id, true);
		}
		if (this.graphView === 'sphere' && this.sphere) {
			this.sphere.focusTopic(id);
			this.sphere.element.focus({ preventScroll: true });
		} else {
			Array.from(this.contentEl.querySelectorAll<HTMLElement>('.rpg-tech-node')).find(node => node.dataset.id === id)?.focus({ preventScroll: true });
		}
	}

	private renderBreadcrumb(container: HTMLElement) {
		const row = container.createDiv({ cls: 'rpg-level-nav' });
		this.toolButton(row, 'Back', () => this.navigate(this.breadcrumb.slice(0, -1), this.currentParent), !this.breadcrumb.length);
		const trail = row.createEl('nav', { cls: 'rpg-breadcrumb', attr: { 'aria-label': 'Technology path' } });
		const items = [{ id: null, label: 'All technologies' }, ...this.breadcrumb.map(id => ({ id, label: this.graphNav.byId.get(id)?.name ?? id }))];
		items.forEach((item, index) => {
			if (index) trail.createSpan({ cls: 'rpg-breadcrumb-separator', text: '›', attr: { 'aria-hidden': 'true' } });
			const button = trail.createEl('button', { text: item.label });
			if (index === items.length - 1) button.setAttribute('aria-current', 'page');
			button.addEventListener('click', () => this.navigate(this.breadcrumb.slice(0, index)));
		});
		this.renderHierarchyWarning(container);
	}

	private renderHierarchyWarning(container: HTMLElement): void {
		if (this.graphNav.rejectedEdges.length) container.createDiv({ cls: 'rpg-navigation-warning', text: `${this.graphNav.rejectedEdges.length} invalid hierarchy links hidden. Check overrides or rebuild relations.` });
	}

	/** Keep the current heading out of the path. A selected leaf is one step past its index. */
	private renderAtlasPath(detail: HTMLElement, inspecting: boolean): void {
		const ancestors = inspecting ? this.breadcrumb : this.breadcrumb.slice(0, -1);
		if (!this.breadcrumb.length && !inspecting) return;
		const trail = detail.createEl('nav', { cls: 'rpg-atlas-path', attr: { 'aria-label': 'Technology path' } });
		const label = (id: string) => this.graphNav.byId.get(id)?.name ?? id;
		const parent = ancestors.length ? label(ancestors[ancestors.length - 1]!) : 'All technologies';
		const back = trail.createEl('button', { cls: 'rpg-atlas-up', attr: { type: 'button', 'aria-label': 'Back', title: 'Back to ' + parent } });
		back.createSpan({ text: '←', attr: { 'aria-hidden': 'true' } });
		back.createSpan({ text: parent });
		back.addEventListener('click', () => {
			if (!inspecting) { this.navigate(ancestors); return; }
			const previous = this.selectedId;
			this.selectedId = this.currentParent;
			this.revealedId = null;
			this.render();
			this.focusTechnologyLocation();
			const items = this.pageRoots.get('technologies')?.querySelectorAll<HTMLButtonElement>('.rpg-topic-index button');
			const item = Array.from(items ?? []).find(el => el.dataset.topic === previous);
			if (item && item.getBoundingClientRect().bottom <= this.contentEl.getBoundingClientRect().bottom) item.focus({ preventScroll: true });
		});
		if (ancestors.length > 1) {
			const more = trail.createEl('button', { text: '…', cls: 'rpg-atlas-more', attr: { type: 'button', 'aria-label': 'Show ancestors', 'aria-expanded': 'false', title: 'Show ancestors' } });
			const links = trail.createDiv({ cls: 'rpg-atlas-ancestors' });
			links.hidden = true;
			ancestors.slice(0, -1).forEach((id, index) => {
				const link = links.createEl('button', { text: label(id), attr: { type: 'button' } });
				link.addEventListener('click', () => this.navigate(ancestors.slice(0, index + 1)));
			});
			const expand = (open: boolean) => {
				links.hidden = !open;
				more.setAttribute('aria-expanded', String(open));
				more.title = open ? 'Hide ancestors' : 'Show ancestors';
				more.setAttribute('aria-label', more.title);
			};
			more.addEventListener('click', () => expand(links.hidden));
			trail.addEventListener('keydown', event => {
				if (event.key === 'Escape' && !links.hidden) {
					event.preventDefault(); event.stopPropagation(); expand(false); more.focus();
				}
			});
		}
		if (ancestors.length) {
			const home = trail.createEl('button', { text: 'All', attr: { type: 'button', 'aria-label': 'All technologies', title: 'All technologies' } });
			home.addEventListener('click', () => this.navigate([]));
		}
	}

	private renderToolbar(container: HTMLElement) {
		const toolbar = container.createDiv({ cls: 'rpg-dag-toolbar' });
		this.renderSearch(toolbar);
		const compact = container.classList.contains('rpg-atlas-tools') && this.panelMode === 'view';
		const filters = compact ? toolbar.createEl('label', { cls: 'rpg-atlas-filter' }) : toolbar;
		if (compact) setIcon(filters.createSpan({ attr: { 'aria-hidden': 'true' } }), 'list-filter');
		const select = filters.createEl('select', { cls: 'rpg-dag-select', attr: { 'aria-label': 'Filter by technology type' } });
		const types = ['overview', 'all', ...new Set(this.graph.concepts.map((concept) => concept.type).filter(Boolean))];
		types.forEach((type) => select.createEl('option', { text: type === 'overview' ? 'Main topics' : type === 'all' ? 'All evidence' : type, value: type }));
		select.value = this.typeFilter;
		if (compact) {
			toolbar.addClass('is-compact');
			select.title = 'Filter by technology type · ' + select.selectedOptions[0]?.text;
			if (this.typeFilter !== 'overview') filters.createSpan({ text: select.selectedOptions[0]?.text, cls: 'rpg-active-filter' });
		}
		select.addEventListener('change', () => { this.typeFilter = select.value; this.revealedId = null; this.render(); });
		if (this.panelMode === 'edit') this.renderTechnologyEditTools(toolbar);
		if (this.graphView === 'sphere') {
			const reset = this.toolButton(toolbar, 'Reset view', () => this.sphere?.reset(), !this.graph.concepts.length);
			if (compact) {
				reset.setAttribute('aria-label', 'Reset view'); reset.title = 'Reset view';
				reset.empty(); setIcon(reset, 'rotate-ccw');
			}
		}
		else this.renderFlatGraphTools(toolbar);
	}

	private renderTechnologyEditTools(toolbar: HTMLElement): void {
		this.toolButton(toolbar, 'Incremental build', () => { void this.plugin.runGraphBuild(false); }, this.plugin.isBuildRunning()).addClass('rpg-graph-build');
		this.toolButton(toolbar, 'Full rebuild', () => { void this.plugin.runGraphBuild(true); }, this.plugin.isBuildRunning()).addClass('rpg-graph-build');
		this.toolButton(toolbar, 'Edit overrides', () => { void this.plugin.openOverrides(); });
		const modes = toolbar.createDiv({ cls: 'rpg-graph-view-switch', attr: { role: 'group', 'aria-label': 'Graph view' } });
		for (const [mode, label] of [['sphere', 'Sphere'], ['2d', '2D']] as const) {
			const button = this.toolButton(modes, label, () => {
				if (this.graphView === mode) return;
				this.graphView = mode;
				this.render();
				this.contentEl.querySelector<HTMLElement>('.rpg-graph-view-switch [aria-pressed="true"]')?.focus({ preventScroll: true });
			});
			button.setAttribute('aria-pressed', String(this.graphView === mode));
		}
	}

	private renderFlatGraphTools(toolbar: HTMLElement): void {
		this.toolButton(toolbar, 'Reset view', () => { this.offsetX = 0; this.offsetY = 0; this.scale = 0.82; this.render(); });
		const pause = toolbar.createEl('button', { cls: 'rpg-dag-tool', text: this.layoutPaused ? 'Resume layout' : 'Pause layout' });
		pause.setAttribute('aria-pressed', String(this.layoutPaused));
		pause.addEventListener('click', () => {
			this.layoutPaused = !this.layoutPaused;
			this.force?.pause(this.layoutPaused);
			pause.textContent = this.layoutPaused ? 'Resume layout' : 'Pause layout';
			pause.setAttribute('aria-pressed', String(this.layoutPaused));
		});
		this.toolButton(toolbar, 'Fit graph', () => this.fitGraph());
	}

	private renderSearch(toolbar: HTMLElement): void {
		const wrapper = toolbar.createDiv({ cls: 'rpg-graph-search' });
		setIcon(wrapper.createSpan({ cls: 'rpg-find-icon', attr: { 'aria-hidden': 'true' } }), 'search');
		const search = wrapper.createEl('input', { cls: 'rpg-dag-search', attr: { type: 'search', placeholder: 'Find a technology', 'aria-label': 'Find a technology or filter this level' } });
		search.title = 'Enter opens the first global match.';
		search.value = this.search;
		search.addEventListener('input', () => {
			const caret = search.selectionStart;
			this.search = search.value; this.revealedId = null; this.render();
			const replacement = this.contentEl.querySelector<HTMLInputElement>('.rpg-dag-search');
			replacement?.focus();
			if (caret !== null) replacement?.setSelectionRange(caret, caret);
		});
		if (!this.search.trim()) return;
		const matches = this.graphNav.search(this.search);
		const results = wrapper.createDiv({ cls: 'rpg-graph-search-results', attr: { role: 'group', 'aria-label': 'Matching technologies across all levels' } });
		results.createEl('small', { text: 'Global matches' });
		for (const concept of matches.slice(0, 12)) {
			const button = results.createEl('button', { cls: 'rpg-graph-search-result', attr: { type: 'button', 'data-concept-id': concept.id } });
			button.createEl('strong', { text: concept.name });
			button.createSpan({ text: this.graphNav.pathTo(concept.id, this.breadcrumb).map(id => this.graphNav.byId.get(id)?.name ?? id).join(' › ') });
			button.addEventListener('click', () => this.revealConcept(concept.id));
		}
		if (!matches.length) results.createEl('p', { text: 'No matching technology.' });
		search.addEventListener('keydown', event => {
			if (event.key === 'Enter' && matches[0]) { event.preventDefault(); this.revealConcept(matches[0].id); }
			if (event.key === 'ArrowDown') { event.preventDefault(); results.querySelector<HTMLButtonElement>('button')?.focus(); }
			if (event.key === 'Escape') { this.search = ''; this.render(); this.contentEl.querySelector<HTMLInputElement>('.rpg-dag-search')?.focus(); }
		});
	}

	private renderProgress(container: HTMLElement) {
		const progress = this.plugin.getProgress();
		if (!progress) return;
		const percent = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;
		const row = container.createDiv({ cls: `rpg-pipeline-status is-${progress.phase}` });
		row.createSpan({ cls: 'rpg-pipeline-phase', text: progress.phase.toUpperCase() });
		row.createSpan({ cls: 'rpg-pipeline-detail', text: progress.detail });
		row.createSpan({ cls: 'rpg-pipeline-count', text: `${progress.current}/${progress.total}` });
		const track = row.createDiv({ cls: 'rpg-pipeline-track' });
		track.createDiv({ cls: 'rpg-pipeline-fill', attr: { style: `width:${Math.max(0, Math.min(100, percent))}%` } });
	}

	private visibleTopics(): TechnologyConcept[] {
		const query = this.search.trim().toLowerCase();
		const level = new Set(this.graphNav.level(this.currentParent));
		const parent = this.graphNav.byId.get(this.currentParent ?? '');
		const organizedDetails = parent?.organizationRole === 'topic' || parent?.origin === 'inferred' && parent.type === 'topic'
			|| this.graph.edges.some(edge => edge.type === 'grouped_under' && edge.target === this.currentParent);
		return [...this.graphNav.byId.values()].filter((concept) => {
			const mainTopic = Boolean(concept.organizationRole) || concept.origin === 'inferred' || concept.displayTier !== 'detail'
				&& (concept.primaryEvidenceCount === undefined || concept.primaryEvidenceCount > 0 || concept.type === 'domain' || concept.type === 'task');
			const matchesType = this.typeFilter === 'all' || concept.type === this.typeFilter
				|| this.typeFilter === 'overview' && (organizedDetails || mainTopic)
				|| concept.id === this.revealedId;
			const haystack = `${concept.name} ${concept.type} ${concept.aliases.join(' ')}`.toLowerCase();
			return level.has(concept.id) && matchesType && (!query || haystack.includes(query));
		});
	}

	private positionConcepts(topics: TechnologyConcept[]): PositionedConcept[] {
		const savedPositions = this.scopeLayout.positions;
		return topics.map((concept, index) => {
			const saved = savedPositions[concept.id];
			const angle = index * Math.PI * (3 - Math.sqrt(5));
			const radius = 75 * Math.sqrt(index + 1);
			return { ...concept, depth: 0, x: saved?.x ?? GRAPH_WIDTH / 2 + radius * Math.cos(angle),
				y: saved?.y ?? GRAPH_HEIGHT / 2 + radius * Math.sin(angle) };
		});
	}

	private startForce(viewport: HTMLElement, concepts: PositionedConcept[], edges: TechnologyEdge[]) {
		const signature = JSON.stringify([concepts.map(c => c.id), edges.map(e => [e.source, e.target])]);
		const fresh = signature !== this.graphSignature;
		this.graphSignature = signature;
		const elements = new Map(Array.from(viewport.querySelectorAll<HTMLElement>('.rpg-tech-node')).map(el => [el.dataset.id, el]));
		const lines = Array.from(viewport.querySelectorAll<SVGLineElement>('.rpg-dag-edge'));
		const scope = this.scopeLayout;
		const force = new ForceLayout(concepts, edges, scope.pinnedIds, () => {
			for (const node of force.nodes) {
				const element = elements.get(node.id);
				element?.style.setProperty('--x', `${node.x}px`);
				element?.style.setProperty('--y', `${node.y}px`);
				scope.positions[node.id] = { x: node.x, y: node.y };
			}
			for (const line of lines) {
				const source = force.byId.get(line.dataset.source ?? '');
				const target = force.byId.get(line.dataset.target ?? '');
				if (source && target) {
					line.setAttribute('x1', String(source.x)); line.setAttribute('y1', String(source.y));
					line.setAttribute('x2', String(target.x)); line.setAttribute('y2', String(target.y));
				}
			}
			this.layoutDirty = true;
		}, () => {
			void this.persistLayout();
			if (this.autoFit) { this.fitGraph(); this.autoFit = false; }
			this.scheduleViewState();
		});
		this.force = force;
		force.start(this.layoutPaused, fresh && concepts.some(c => !scope.positions[c.id]));
		if (this.autoFit) this.fitGraph();
	}

	private stopForce() {
		this.force?.dispose(); this.force = null;
		this.dragging = null; this.panning = false;
	}

	private async persistLayout() {
		if (!this.layoutDirty) return;
		this.layoutDirty = false;
		await this.plugin.saveLayout(this.layout, this.layoutRoot);
	}

	private updateViewport() {
		const viewport = this.contentEl.querySelector<HTMLElement>('.rpg-dag-viewport');
		if (viewport) viewport.style.transform = this.viewportTransform();
	}

	private fitGraph() {
		const nodes = this.force?.nodes ?? [];
		const canvas = this.contentEl.querySelector<HTMLElement>('.rpg-dag-canvas');
		if (!canvas || !nodes.length) return;
		const minX = Math.min(...nodes.map(n => n.x)) - 90, maxX = Math.max(...nodes.map(n => n.x)) + 90;
		const minY = Math.min(...nodes.map(n => n.y)) - 90, maxY = Math.max(...nodes.map(n => n.y)) + 90;
		this.scale = clamp(Math.min(canvas.clientWidth / (maxX - minX), (canvas.clientHeight - 55) / (maxY - minY)), 0.12, 1);
		this.offsetX = (GRAPH_WIDTH / 2 - (minX + maxX) / 2) * this.scale;
		this.offsetY = (GRAPH_HEIGHT / 2 - (minY + maxY) / 2) * this.scale;
		this.updateViewport();
	}

	private renderEdges(container: HTMLElement, concepts: PositionedConcept[], edges: TechnologyEdge[]) {
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.addClass('rpg-dag-edges');
		svg.setAttribute('viewBox', `0 0 ${GRAPH_WIDTH} ${GRAPH_HEIGHT}`);
		const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
		const marker = document.createElementNS('http://www.w3.org/2000/svg', 'marker');
		marker.setAttribute('id', 'rpg-dag-arrow');
		marker.setAttribute('viewBox', '0 0 10 10');
		marker.setAttribute('refX', '9');
		marker.setAttribute('refY', '5');
		marker.setAttribute('markerWidth', '6');
		marker.setAttribute('markerHeight', '6');
		marker.setAttribute('orient', 'auto-start-reverse');
		const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
		marker.appendChild(path);
		defs.appendChild(marker);
		svg.appendChild(defs);
		const byId = new Map(concepts.map((concept) => [concept.id, concept]));
		edges.forEach((edge) => {
			const source = byId.get(edge.source);
			const target = byId.get(edge.target);
			if (!source || !target) return;
			const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
			line.setAttribute('x1', String(source.x)); line.setAttribute('y1', String(source.y));
			line.setAttribute('x2', String(target.x)); line.setAttribute('y2', String(target.y));
			line.setAttribute('data-source', edge.source); line.setAttribute('data-target', edge.target);
			if (edge.type !== 'related') line.setAttribute('marker-end', 'url(#rpg-dag-arrow)');
			line.addClass('rpg-dag-edge');
			if (edge.type === 'related') line.addClass('is-related');
			if (edge.origin === 'user') line.addClass('is-user');
			const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
			title.textContent = edge.reason || `${edge.type} · ${Math.round(edge.confidence * 100)}%`;
			line.appendChild(title);
			if (edge.type === 'related') {
				line.setAttribute('role', 'button'); line.setAttribute('tabindex', '0');
				line.setAttribute('aria-label', `${source.name} and ${target.name}`);
				line.addEventListener('pointerdown', event => event.stopPropagation());
				line.addEventListener('click', () => this.selectRelation(edge));
				line.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.selectRelation(edge); } });
			}
			svg.appendChild(line);
		});
		container.appendChild(svg);
	}

	private renderNodes(container: HTMLElement, concepts: PositionedConcept[]) {
		const maxScore = Math.max(1, ...this.graph.concepts.map((concept) => concept.proficiencyScore));
		concepts.forEach((concept) => {
			const intensity = concept.origin === 'inferred' ? 0 : Math.max(0.15, concept.proficiencyScore / maxScore);
			const children = this.graphNav.children.get(concept.id)?.length ?? 0;
			const node = container.createEl('button', {
				cls: `rpg-tech-node ${this.selectedId === concept.id ? 'is-selected' : ''} ${concept.origin === 'inferred' ? 'is-organizing' : ''}`,
				attr: {
					style: `--x:${concept.x}px;--y:${concept.y}px;--skill-intensity:${intensity};`,
					'data-type': concept.type,
					'data-origin': concept.origin ?? 'extracted',
					'data-organization-role': concept.organizationRole ?? '',
					'data-id': concept.id,
					'aria-label': `${concept.name}, ${children ? `${children} children, open next level` : 'view evidence'}, ${concept.type}`,
					title: `${concept.name} · ${children ? `${children} children — click to explore` : 'Click for evidence'}`,
				},
			});
			if (this.scopeLayout.pinnedIds.includes(concept.id)) node.addClass('is-pinned');
			node.createSpan({ cls: 'rpg-tech-node-core' });
			node.createEl('strong', { text: concept.name });
			if (this.panelMode === 'edit') node.createSpan({ cls: 'rpg-tech-node-type', text: this.conceptLabel(concept) });
			if (children && this.panelMode === 'edit') node.createSpan({ cls: 'rpg-node-children', text: `${children} ${children === 1 ? 'child' : 'children'} ›` });
			node.addEventListener('pointerdown', (event) => this.startNodeDrag(event, node, concept));
			node.addEventListener('pointermove', (event) => this.moveNode(event));
			node.addEventListener('pointerup', (event) => this.finishNodeDrag(event, node));
			node.addEventListener('pointercancel', (event) => this.finishNodeDrag(event, node));
			node.addEventListener('lostpointercapture', (event) => this.finishNodeDrag(event, node));
			node.addEventListener('click', (event) => {
				if (this.suppressClick) { event.preventDefault(); this.suppressClick = false; return; }
				this.openConcept(concept.id);
			});
		});
	}

	private selectConcept(id: string) {
		this.selectedRelation = undefined;
		this.selectedId = id;
		if (this.graphView === 'sphere' && this.sphere && this.sphereScene) {
			this.sphereScene = { ...this.sphereScene, selectedId: id };
			this.sphere.update(this.sphereScene);
		}
		this.contentEl.querySelectorAll<HTMLElement>('.rpg-tech-node').forEach(node => node.classList.toggle('is-selected', node.dataset.id === id));
		const body = this.contentEl.querySelector<HTMLElement>('.rpg-graph-body');
		body?.querySelector('.rpg-tech-detail')?.remove();
		if (body) this.renderDetail(body);
		if (this.graphView === 'sphere') this.focusTechnologyLocation();
	}

	private conceptLabel(concept: TechnologyConcept): string {
		if (concept.origin === 'inferred') return 'Organizing topic';
		if (concept.organizationRole === 'domain') return 'Domain';
		if (concept.organizationRole === 'topic') return 'Topic';
		return concept.type;
	}

	private selectRelation(edge: TechnologyEdge): void {
		const body = this.contentEl.querySelector<HTMLElement>('.rpg-graph-body');
		if (!body) return;
		this.selectedRelation = { source: edge.source, target: edge.target, type: edge.type };
		this.selectedId = null;
		this.contentEl.querySelectorAll<HTMLElement>('.rpg-tech-node').forEach(node => node.classList.remove('is-selected'));
		body.querySelector('.rpg-tech-detail')?.remove();
		this.renderConnectionDetail(body, edge);
	}

	private renderConnectionDetail(container: HTMLElement, edge: TechnologyEdge): void {
		const detail = container.createEl('aside', { cls: 'rpg-tech-detail', attr: { 'aria-label': 'Connection details' } });
		const source = this.graphNav.byId.get(edge.source), target = this.graphNav.byId.get(edge.target);
		if (this.panelMode === 'edit') detail.createSpan({ cls: 'rpg-detail-eyebrow', text: 'Related topics' });
		detail.createEl('h3', { text: `${source?.name ?? edge.source} & ${target?.name ?? edge.target}` });
		if (this.panelMode === 'edit' && edge.reason) detail.createEl('p', { cls: 'rpg-topic-summary', text: edge.reason });
		const provenance = { user: 'User-defined association.', llm: 'Model-inferred association.', derived: 'Connected through shared evidence.' };
		if (this.panelMode === 'edit') detail.createEl('p', { cls: 'rpg-topic-provenance', text: provenance[edge.origin] });
		this.toolButton(detail, `View ${source?.name ?? edge.source}`, () => this.revealConcept(edge.source));
		this.toolButton(detail, `View ${target?.name ?? edge.target}`, () => this.revealConcept(edge.target));
		const evidenceIds = new Set(edge.evidenceMentionIds ?? []);
		const mentions = this.mentions.filter(mention => evidenceIds.has(mention.id));
		if (mentions.length) {
			detail.createEl('h4', { text: 'Relation evidence' });
			this.renderEvidence(detail, mentions);
		}
	}

	private highlightTopic(id: string): void {
		const list = this.pageRoots.get('technologies')?.querySelector<HTMLElement>('.rpg-topic-index');
		if (!list) return;
		for (const button of Array.from(list.querySelectorAll<HTMLButtonElement>('button'))) {
			button.classList.toggle('is-highlighted', button.dataset.topic === (id || this.selectedId));
		}
	}

	private renderIndex(detail: HTMLElement): void {
		const topics = this.visibleTopics();
		if (!topics.length) return;
		const list = detail.createDiv({ cls: 'rpg-topic-index' });
		for (const topic of topics) {
			const entry = list.createEl('button', { attr: { type: 'button', 'data-topic': topic.id, 'aria-label': 'Open ' + topic.name } });
			entry.createSpan({ text: topic.name });
			setIcon(entry.createSpan({ attr: { 'aria-hidden': 'true' } }), 'arrow-up-right');
			entry.addEventListener('click', () => this.openConcept(topic.id));
		}
		const pointTo = (e: Event) => this.sphere?.highlight((e.target as HTMLElement).closest<HTMLElement>('[data-topic]')?.dataset.topic ?? '');
		list.addEventListener('pointerover', pointTo);
		list.addEventListener('focusin', pointTo);
		list.addEventListener('pointerleave', () => this.sphere?.highlight(''));
		list.addEventListener('focusout', () => this.sphere?.highlight(''));
		this.highlightTopic('');
	}

	private renderDetail(container: HTMLElement) {
		const relation = this.selectedRelation && this.graph.edges.find(edge => edge.source === this.selectedRelation!.source && edge.target === this.selectedRelation!.target && edge.type === this.selectedRelation!.type);
		if (relation) { this.renderConnectionDetail(container, relation); return; }
		const concept = this.graph.concepts.find((item) => item.id === this.selectedId);
		const detail = container.createEl('aside', { cls: 'rpg-tech-detail' });
		const atlas = this.graphView === 'sphere';
		const inspecting = !!concept && this.selectedId !== this.currentParent;
		if (atlas) {
			this.renderAtlasPath(detail, inspecting);
			const current = this.graphNav.byId.get(this.currentParent ?? '');
			detail.createEl('h3', { text: concept?.name ?? current?.name ?? 'All technologies', attr: { 'aria-current': 'page' } });
			if (!inspecting) this.renderIndex(detail);
		}
		if (this.selectedId && this.selectedId === this.graphNav.unclassifiedId) {
			if (!atlas) {
				detail.createEl('h3', { text: 'Unclassified' });
				if (this.panelMode === 'edit') detail.createEl('p', { text: 'A browsing collection for technologies awaiting an organizing topic.' });
			}
			if (this.panelMode === 'edit') detail.createEl('p', { text: 'Review parent links in overrides, or run an incremental build to discover missing links.' });
			return;
		}
		if (!concept) {
			if (!atlas && this.panelMode === 'edit') detail.createEl('p', { text: 'Select a technology node.' });
			return;
		}
		if (!atlas) {
			if (this.panelMode === 'edit') detail.createSpan({ cls: 'rpg-detail-eyebrow', text: concept.origin === 'inferred' || concept.organizationRole ? this.conceptLabel(concept) : concept.type.toUpperCase() });
			detail.createEl('h3', { text: concept.name });
		}
		if (this.panelMode === 'view') {
			if (inspecting) {
				const evidence = this.mentions.filter(mention => mention.conceptId === concept.id);
				if (evidence.length) this.renderEvidence(this.detailDisclosure(detail, 'Evidence trail'), evidence);
			}
			return;
		}
		const info = atlas && !inspecting ? this.detailDisclosure(detail, 'Topic details') : detail;
		if (concept.summary) info.createEl('p', { cls: 'rpg-topic-summary', text: concept.summary });
		if (this.graphView === '2d' && this.visibleTopics().some(c => c.id === concept.id)) {
			const pinned = this.scopeLayout.pinnedIds.includes(concept.id);
			this.toolButton(detail, pinned ? 'Unpin node' : 'Pin node', () => {
				this.scopeLayout.pinnedIds = pinned ? this.scopeLayout.pinnedIds.filter(id => id !== concept.id) : [...this.scopeLayout.pinnedIds, concept.id];
				this.force?.pin(concept.id, !pinned);
				this.layoutDirty = true; void this.persistLayout();
				this.contentEl.querySelectorAll<HTMLElement>('.rpg-tech-node').forEach(node => {
					if (node.dataset.id === concept.id) node.classList.toggle('is-pinned', !pinned);
				});
				this.selectConcept(concept.id);
			});
		}
		if (concept.origin === 'inferred') {
			this.renderOrganizingTopic(info, concept);
			this.renderRelations(detail, 'Outgoing', this.graph.edges.filter(edge => edge.source === concept.id), true);
			this.renderRelations(detail, 'Incoming', this.graph.edges.filter(edge => edge.target === concept.id), false);
			return;
		}
		info.createDiv({ cls: 'rpg-score-label', text: 'Relative evidence score' });
		info.createDiv({ cls: 'rpg-score-value', text: String(concept.proficiencyScore) });
		const facts = info.createDiv({ cls: 'rpg-detail-facts' });
		if (concept.organizationRole) this.fact(facts, 'Technology type', concept.type);
		this.fact(facts, 'Documents', String(concept.documentCount));
		this.fact(facts, 'Evidence', String(concept.evidenceCount));
		this.fact(facts, 'Aliases', concept.aliases.join(', ') || '—');
		const outgoing = this.graph.edges.filter((edge) => edge.source === concept.id);
		const incoming = this.graph.edges.filter((edge) => edge.target === concept.id);
		this.renderRelations(detail, 'Outgoing', outgoing, true);
		this.renderRelations(detail, 'Incoming', incoming, false);
		this.renderEvidence(this.detailDisclosure(detail, 'Evidence trail'), this.mentions.filter(mention => mention.conceptId === concept.id));
	}

	private renderOrganizingTopic(detail: HTMLElement, concept: TechnologyConcept): void {
		const ids = new Set(concept.supportingConceptIds ?? []);
		const supports = this.graph.concepts.filter(item => ids.has(item.id) && item.origin !== 'inferred' && item.evidenceCount > 0);
		const paths = [...new Set(this.mentions.filter(mention => ids.has(mention.conceptId ?? '')).map(mention => mention.filePath))];
		const facts = detail.createDiv({ cls: 'rpg-detail-facts' });
		this.fact(facts, 'Supporting technologies', String(supports.length));
		this.fact(facts, 'Supporting source notes', String(paths.length));
		detail.createEl('h4', { text: 'Supporting technologies' });
		const links = detail.createDiv({ cls: 'rpg-relation-list rpg-topic-supports' });
		for (const support of supports) {
			const button = links.createEl('button', { text: support.name, attr: { type: 'button' } });
			button.addEventListener('click', () => this.revealConcept(support.id));
		}
		if (paths.length) {
			detail.createEl('h4', { text: 'Supporting source notes' });
			const sources = detail.createDiv({ cls: 'rpg-evidence-list rpg-topic-sources' });
			for (const path of paths) this.sourceButton(sources, path);
		}
	}

	private renderEvidence(detail: HTMLElement, mentions: TechnologyMention[]): void {
		const list = detail.createDiv({ cls: 'rpg-evidence-list' });
		const evidence = mentions.slice(-5).reverse();
		for (const mention of evidence) {
			const item = list.createDiv({ cls: 'rpg-evidence-item' });
			item.createEl('strong', { text: mention.evidenceLevel });
			item.createSpan({ text: mention.evidence });
			this.sourceButton(item, mention.filePath);
		}
		if (evidence.length === 0) list.createSpan({ text: 'No retained mention.' });
	}

	private sourceButton(container: HTMLElement, path: string): void {
		const button = container.createEl('button', { cls: 'rpg-evidence-source', text: path, attr: { type: 'button', title: path, 'aria-label': `Open source note ${path}` } });
		button.addEventListener('click', () => {
			void this.app.workspace.openLinkText(path, '', false).catch(error => new Notice(`Could not open source note. ${error instanceof Error ? error.message : String(error)}`));
		});
	}

	private renderRelations(container: HTMLElement, title: string, edges: TechnologyEdge[], outgoing: boolean) {
		const list = this.detailDisclosure(container, title).createDiv({ cls: 'rpg-relation-list' });
		edges.forEach((edge) => {
			const otherId = outgoing ? edge.target : edge.source;
			const other = this.graph.concepts.find((concept) => concept.id === otherId);
			const item = list.createDiv({ cls: 'rpg-relation-item' });
			const button = item.createEl('button', { text: `${edge.type} · ${other?.name ?? otherId}`, attr: { type: 'button' } });
			button.addEventListener('click', () => this.revealConcept(otherId));
			if (edge.reason) item.createEl('small', { cls: 'rpg-relation-reason', text: edge.reason });
		});
		if (edges.length === 0) list.createSpan({ text: '—' });
	}

	private detailDisclosure(container: HTMLElement, title: string): HTMLDetailsElement {
		const section = container.createEl('details', { cls: 'rpg-tech-disclosure' });
		section.createEl('summary', { text: title });
		return section;
	}

	private fact(container: HTMLElement, label: string, value: string) {
		const row = container.createDiv();
		row.createSpan({ text: label });
		row.createEl('strong', { text: value });
	}

	private renderLegend(container: HTMLElement) {
		const legend = container.createDiv({ cls: 'rpg-dag-legend' });
		legend.createSpan({ text: 'Dashed line: related · Arrow: typed relation' });
		legend.createSpan({ text: 'Glow: relative evidence strength' });
		legend.createSpan({ text: 'Drag to rearrange · pin in details · scroll to zoom' });
	}

	private startNodeDrag(event: PointerEvent, node: HTMLElement, concept: PositionedConcept) {
		if (event.button !== 0 || this.dragging) return;
		event.stopPropagation();
		this.autoFit = false;
		this.selectConcept(concept.id);
		const position = this.force?.byId.get(concept.id) ?? concept;
		this.dragging = { id: concept.id, pointerId: event.pointerId, startClientX: event.clientX, startClientY: event.clientY, startX: position.x, startY: position.y, moved: false };
		this.force?.beginDrag(concept.id);
		node.setPointerCapture(event.pointerId);
		node.addClass('is-dragging');
	}

	private moveNode(event: PointerEvent) {
		const drag = this.dragging;
		if (!drag || drag.pointerId !== event.pointerId) return;
		event.preventDefault();
		const x = drag.startX + (event.clientX - drag.startClientX) / this.scale;
		const y = drag.startY + (event.clientY - drag.startClientY) / this.scale;
		if (Math.hypot(x - drag.startX, y - drag.startY) > 3) drag.moved = true;
		this.force?.drag(drag.id, x, y);
	}

	private finishNodeDrag(event: PointerEvent, node: HTMLElement) {
		const drag = this.dragging;
		if (!drag || drag.pointerId !== event.pointerId) return;
		this.dragging = null;
		try { node.releasePointerCapture(event.pointerId); } catch { /* capture already released */ }
		node.removeClass('is-dragging');
		this.force?.endDrag(drag.id);
		if (drag.moved) {
			this.suppressClick = true;
			void this.persistLayout();
			window.setTimeout(() => { this.suppressClick = false; }, 0);
		}
	}

	private bindPanAndZoom(graph: HTMLElement) {
		graph.addEventListener('pointerdown', (event) => {
			const target = event.target instanceof HTMLElement ? event.target : null;
			if (event.button !== 0 || target?.closest('button')) return;
			this.autoFit = false;
			this.panning = true; this.lastPointerX = event.clientX; this.lastPointerY = event.clientY;
			graph.setPointerCapture(event.pointerId); graph.addClass('is-panning');
		});
		graph.addEventListener('pointermove', (event) => {
			if (!this.panning) return;
			this.offsetX += event.clientX - this.lastPointerX; this.offsetY += event.clientY - this.lastPointerY;
			this.lastPointerX = event.clientX; this.lastPointerY = event.clientY;
			const viewport = graph.querySelector<HTMLElement>('.rpg-dag-viewport');
			if (viewport) viewport.style.transform = this.viewportTransform();
		});
		const endPan = (event: PointerEvent) => {
			this.panning = false;
			if (graph.hasPointerCapture(event.pointerId)) graph.releasePointerCapture(event.pointerId);
			graph.removeClass('is-panning');
		};
		graph.addEventListener('pointerup', endPan);
		graph.addEventListener('pointercancel', endPan);
		graph.addEventListener('lostpointercapture', endPan);
		graph.addEventListener('wheel', (event) => {
			if (!event.ctrlKey || !event.deltaY) return;
			event.preventDefault();
			this.autoFit = false;
			this.scale = clamp(this.scale + (event.deltaY < 0 ? 0.08 : -0.08), 0.12, 2.1);
			const viewport = graph.querySelector<HTMLElement>('.rpg-dag-viewport');
			if (viewport) viewport.style.transform = this.viewportTransform();
		}, { passive: false });
	}

	private viewportStyle(): string {
		return `width:${GRAPH_WIDTH}px;height:${GRAPH_HEIGHT}px;transform:${this.viewportTransform()};`;
	}

	private viewportTransform(): string {
		return `translate(calc(-50% + ${this.offsetX}px), calc(-50% + ${this.offsetY}px)) scale(${this.scale})`;
	}

	private toolButton(container: HTMLElement, label: string, action: () => void, disabled = false) {
		const button = container.createEl('button', { cls: 'rpg-dag-tool', text: label });
		button.disabled = disabled;
		button.addEventListener('click', action);
		return button;
	}

}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}
