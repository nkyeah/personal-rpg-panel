import { Notice, Plugin, TAbstractFile, TFile, normalizePath } from 'obsidian';
import { DEFAULT_SETTINGS, PersonalRpgPanelSettingTab, normalizeSettings } from './settings';
import type { PersonalRpgPanelSettings } from './settings';
import { EquipmentService } from './equipmentService';
import { MainlineService } from './mainlineService';
import { WealthService } from './wealthService';
import { ensureVaultFolder, existingVaultPath, moduleDataFolder, prepareDataFolders, renameVaultFolder } from './dataFolders';
import { loadoutAsset } from './loadoutAssets';
import { emptyLayout, normalizeLayout } from './graphLayout';
import type { GraphLayout } from './graphLayout';
import { AdaptiveRequestQueue } from './requestQueue';
import { TechnologyGraphService, technologySources } from './technologyGraphService';
import type { GraphBuildProgress } from './technologyGraphService';
import { PAGES, RPG_PANEL_VIEW_TYPE, PersonalRpgPanelView } from './panelView';
import type { PanelPage } from './panelView';
import { panelStateAfterRename, renamedPath, settingsAfterRename, updateModulePaths } from './pathChanges';
import { normalizeWealthViewState } from './wealthTimeline';
import { normalizePanelViewState } from './panelViewState';
import type { PanelViewState } from './panelViewState';
import { normalizeWealthFireSettings } from './wealthFire';
import type { WealthFireSettings } from './wealthFire';
import { DiaryService } from './diaryService';
import type { DiarySnapshot } from './diaryService';
import { DiaryAdvice } from './diaryAdvice';
import type { DiaryCandidate } from './diaryExtract';
import { inferDiaryRoot, isDiaryChange } from './diaryConfig';
import { DailyUpdate } from './dailyUpdate';
import { localDate } from './equipment';

export { PersonalRpgPanelView };

const LAYOUT_FILE = 'layout.json';

export default class PersonalRpgPanelPlugin extends Plugin {
	settings: PersonalRpgPanelSettings = DEFAULT_SETTINGS;
	private buildRunning = false;
	private updatingBoth = false;
	private readonly dailyUpdate = new DailyUpdate(
		() => this.updateBoth(true),
		async day => {
			this.settings.lastDailyUpdate = day;
			await this.saveSettings();
		},
		() => new Notice('Daily update or schedule save failed. Check panel settings and try a manual update.'),
	);
	private progress: GraphBuildProgress | null = null;
	private autoAnalyzeTimer: number | null = null;
	private readonly autoAnalyzePaths = new Map<string, boolean>();
	private layoutWrite: Promise<void> = Promise.resolve();
	private readonly apiQueue = new AdaptiveRequestQueue();
	private equipmentService?: EquipmentService;
	private wealthService?: WealthService;
	private mainlineService?: MainlineService;
	private diaryService?: DiaryService;
	private readonly diaryAdvice = new DiaryAdvice();
	private diaryTimer?: number;
	private diaryChanged = new Set<string>();
	private diaryRefreshTimer?: number;
	private diaryOptionsWrite: Promise<void> = Promise.resolve();
	getDiaryService(): DiaryService { return this.diaryService ??= new DiaryService(this.app, () => this.settings); }
	suggestDiary(event: DiaryCandidate) { return this.diaryAdvice.suggest(event, this.settings); }
	discoverDiary(path:string) { return this.getDiaryService().discover(path,(p,text)=>this.diaryAdvice.find(p,text,this.settings)); }
	async scanDiaries(): Promise<DiarySnapshot> {
		await this.diaryOptionsWrite;
		if (this.disposed || this.changingDataFolder) throw new Error('Wait for the panel to be ready.');
		if (!this.settings.mainlineDiaryFolders.length) throw new Error('Save at least one diary folder first.');
		const service = this.getDiaryService();
		if (service.busy) throw new Error('Wait for the current diary operation to finish.');
		// A full local scan includes the pending watcher batch. Later edits still get a new batch.
		window.clearTimeout(this.diaryTimer);
		this.diaryChanged.clear();
		const report = await service.scan();
		await this.refreshOpenDiaryViews();
		return report;
	}
	async setDiaryOptions(patch: Partial<Pick<PersonalRpgPanelSettings,'mainlineDiaryFolders'|'mainlineDiaryWatch'|'mainlineLegacyView'>>): Promise<void> {
		const write = (this.diaryOptionsWrite ?? Promise.resolve()).then(async () => {
			if (this.diaryService?.busy) throw new Error('Wait for the diary operation to finish.');
			const prior = Object.fromEntries(Object.keys(patch).map(key => [key, this.settings[key as keyof typeof patch]]));
			Object.assign(this.settings, patch);
			try { await this.saveSettings(); } catch (error) { Object.assign(this.settings, prior); throw error; }
			this.notifySettingsChange(); await this.refreshOpenViews();
		});
		this.diaryOptionsWrite = write.catch(() => {}); await write;
	}
	private changingDataFolder = false;
	private startupState: 'loading' | 'ready' | 'error' = 'loading';
	private startupError = '';
	private dataInitialization?: Promise<void>;
	private disposed = false;
	private pathRenames: Array<[string, string]> = [];
	private pathUpdate: Promise<void> = Promise.resolve();
	private settingsWrite: Promise<void> = Promise.resolve();
	private wealthViewWrite: Promise<void> = Promise.resolve();
	private wealthFireWrite: Promise<void> = Promise.resolve();
	private panelViewWrite: Promise<void> = Promise.resolve();
	private settingsListeners = new Set<() => void>();
	getEquipmentService(): EquipmentService { return this.equipmentService ??= new EquipmentService(this.app, () => this.settings, loadoutAsset); }
	getWealthService(): WealthService { return this.wealthService ??= new WealthService(this.app, () => this.settings, async (folder, date, opening) => {
		const previous = { ...this.settings };
		const source = folder.trim() ? existingVaultPath(this.app.vault, folder) : '';
		if (source && this.app.vault.getAbstractFileByPath(source) instanceof TFile) throw new Error('Choose a folder for daily records.');
		this.settings = { ...this.settings, wealthRecordsFolder: source, wealthBaselineDate: date, wealthOpeningBalance: opening };
		try { await this.saveSettings(); } catch (error) { this.settings = previous; throw error; }
		this.notifySettingsChange();
		await this.refreshOpenViews();
	}, patch => {
		const write = this.wealthViewWrite.then(async () => {
			const previous = this.settings.wealthViewState;
			const next = normalizeWealthViewState({ ...previous, ...patch });
			this.settings = { ...this.settings, wealthViewState: next };
			try { await this.saveSettings(); }
			catch (error) {
				if (this.settings.wealthViewState === next) this.settings = { ...this.settings, wealthViewState: previous };
				throw error;
			}
		});
		this.wealthViewWrite = write.catch(() => {});
		return write;
	}, settings => this.saveWealthFireSettings(settings)); }
	getMainlineService(): MainlineService { return this.mainlineService ??= new MainlineService(this.app, () => this.settings, () => !this.isBuildRunning() && !this.equipmentService?.busy); }

	saveWealthFireSettings(value: WealthFireSettings): Promise<void> {
		const snapshot = structuredClone(value);
		const write = this.wealthFireWrite.then(async () => {
			const next = normalizeWealthFireSettings(snapshot, true);
			const previous = this.settings.wealthFireSettings;
			this.settings = { ...this.settings, wealthFireSettings: next };
			try { await this.saveSettings(); }
			catch (error) {
				if (this.settings.wealthFireSettings === next) this.settings = { ...this.settings, wealthFireSettings: previous };
				throw error;
			}
		});
		this.wealthFireWrite = write.catch(() => {});
		return write;
	}

	async onload() {
		await this.loadSettings();
		this.registerView(RPG_PANEL_VIEW_TYPE, (leaf) => new PersonalRpgPanelView(leaf, this));
		this.addRibbonIcon('git-fork', 'Open Personal RPG Panel', () => { void this.activateView(); });
		this.addCommand({ id: 'open-panel', name: 'Open Personal RPG Panel', callback: () => { void this.activateView(); } });
		this.addCommand({
			id: 'update-mainline-and-technology', name: 'Update mainline and technology',
			callback: () => this.updateMainlineAndTechnology(),
		});
		this.registerDomEvent(window, 'focus', this.dailyUpdate.check);
		if (typeof document !== 'undefined') this.registerDomEvent(document, 'visibilitychange', this.dailyUpdate.check);
		this.addCommand({
			id: 'refresh-status', name: 'Refresh panel', hotkeys: [{ modifiers: ['Ctrl'], key: 'r' }],
			checkCallback: checking => {
				if (!this.app.workspace.getLeavesOfType(RPG_PANEL_VIEW_TYPE).length) return false;
				if (!checking) void this.refreshOpenViews(true).catch(error => console.error('[Personal RPG Panel] refresh failed', error));
				return true;
			},
		});
		this.addCommand({ id: 'build-technology-dag-incrementally', name: 'Build Technology DAG Incrementally', callback: () => { void this.runGraphBuild(false); } });
		this.addCommand({ id: 'rebuild-technology-dag', name: 'Rebuild Technology DAG', callback: () => { void this.runGraphBuild(true); } });
		this.addCommand({ id: 'edit-technology-graph-overrides', name: 'Edit Technology Graph Overrides', callback: () => { void this.openOverrides(); } });
		PAGES.forEach((page) => this.addCommand({
			id: `switch-${page.id}`,
			name: `Switch to ${page.label}`,
			callback: () => { void this.switchPage(page.id); },
		}));
		this.registerEvent(this.app.vault.on('modify', (file) => this.handleVaultChange(file)));
		this.registerEvent(this.app.vault.on('create', (file) => this.handleVaultChange(file)));
		this.registerEvent(this.app.vault.on('rename', (file, oldPath) => this.handleRename(file, oldPath)));
		this.registerEvent(this.app.vault.on('delete', file => {
			this.handleDiaryChange(file);
			this.queueTechnologyChange(file);
		}));
		this.addSettingTab(new PersonalRpgPanelSettingTab(this.app, this));
		this.app.workspace.onLayoutReady(() => {
			if (!this.disposed) void this.initializeData().catch(error => console.error('[Personal RPG Panel] view initialization failed', error));
		});
	}

	onunload() {
		this.disposed = true;
		this.dailyUpdate.stop();
		this.equipmentService?.dispose();
		this.mainlineService?.dispose();
		this.diaryAdvice.dispose(); window.clearTimeout(this.diaryTimer); window.clearTimeout(this.diaryRefreshTimer);
		this.apiQueue.open(new Error('Plugin unloaded; queued requests cancelled.'));
		this.cancelAutoAnalyze();
	}

	getStartupStatus() { return { state: this.startupState, error: this.startupError }; }

	initializeData(): Promise<void> {
		if (this.disposed) return Promise.resolve();
		if (this.dataInitialization) return this.dataInitialization;
		this.startupState = 'loading'; this.startupError = '';
		this.dataInitialization = (async () => {
			try {
				await prepareDataFolders(this.app.vault, this.settings.dataFolder);
				if (this.disposed) return;
				this.startupState = 'ready';
				this.startDailyUpdates();
			} catch (error) {
				if (this.disposed) return;
				this.startupState = 'error';
				this.startupError = (error instanceof Error ? error.message : String(error)).replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]');
				console.error('[Personal RPG Panel] data initialization failed', this.startupError);
				new Notice('Panel data initialization failed. Open the panel to retry or check its data folder in settings.');
			}
			await this.refreshOpenViews();
		})().finally(() => { this.dataInitialization = undefined; });
		return this.dataInitialization;
	}

	getService(): TechnologyGraphService {
		return new TechnologyGraphService(this.app, this.settings, this.apiQueue);
	}

	getProgress(): GraphBuildProgress | null {
		return this.progress;
	}

	isBuildRunning(): boolean {
		return this.buildRunning || this.updatingBoth;
	}

	private startDailyUpdates(): void {
		if (!this.disposed && this.startupState === 'ready' && this.settings.dailyUpdatesEnabled) {
			this.dailyUpdate.start(this.settings.lastDailyUpdate);
		}
	}

	async setDailyUpdates(enabled: boolean): Promise<void> {
		if (enabled === this.settings.dailyUpdatesEnabled) return;
		const previous = { dailyUpdatesEnabled: this.settings.dailyUpdatesEnabled, lastDailyUpdate: this.settings.lastDailyUpdate };
		this.dailyUpdate.stop();
		this.settings.dailyUpdatesEnabled = enabled;
		this.settings.lastDailyUpdate = enabled ? localDate() : '';
		try { await this.saveSettings(); }
		catch (error) { Object.assign(this.settings, previous); throw error; }
		finally { this.startDailyUpdates(); }
	}

	async updateMainlineAndTechnology(): Promise<void> {
		await this.updateBoth(false);
	}

	private async updateBoth(scheduled: boolean): Promise<'busy' | 'done'> {
		if (this.disposed || this.startupState !== 'ready' || this.changingDataFolder || this.isBuildRunning()
			|| this.mainlineService?.busy || this.equipmentService?.busy || this.diaryService?.busy || this.apiQueue.metrics.active) {
			if (!scheduled && !this.disposed) new Notice('The panel is busy. Try the update again when the current task finishes.');
			return 'busy';
		}
		this.updatingBoth = true;
		const status: string[] = [];
		let incomplete = false;
		const warn = (message: string) => { incomplete = true; status.push(message); };
		const ready = (folders: string[]) => folders.length > 0 && folders.every(path => {
			const entry = this.app.vault.getAbstractFileByPath(path);
			return entry && !(entry instanceof TFile);
		});
		try {
			this.renderOpenViews();
			await this.pathUpdate;
			await this.diaryOptionsWrite;
			if (this.disposed || (scheduled && !this.settings.dailyUpdatesEnabled)) return 'done';
			try {
				if (!ready(this.settings.mainlineDiaryFolders)) warn('Mainline skipped. Check diary folders.');
				else {
					const report = await this.scanDiaries();
					status.push(`Mainline · ${report.pending.length} awaiting review`);
					if (report.errors.length) warn(`${report.errors.length} diaries failed to scan.`);
				}
			} catch { warn('Diary scan failed. Check Mainline settings.'); }
			if (this.disposed || (scheduled && !this.settings.dailyUpdatesEnabled)) return 'done';
			// Missing source folders can look like mass deletions during vault sync.
			const { folders, matches } = technologySources(this.settings);
			if (!ready(folders) || !this.app.vault.getFiles().some(file => matches(file.path, false, file.extension))) {
				warn('Technology skipped. Check the source folders and file extensions.');
			} else if (!this.settings.llmEndpoints.some(endpoint => endpoint.enabled && endpoint.url.trim() && (endpoint.model.trim() || this.settings.llmDefaultModel))) {
				warn('Technology skipped. Configure a language model in General.');
			} else {
				const result = await this.runGraphBuild(false, true);
				if (!result) warn('Technology update failed. Check the build status.');
				else {
					status.push(`Technology · ${result.processedFiles} files processed`);
					if (result.failedFiles.length || result.pendingFiles || result.deferredMentions || result.failedRelations || result.normalizationFailed || result.organizationFailed) {
						warn('Some technology work remains. Run an update to resume.');
					}
				}
			}
			if (!this.disposed && (!scheduled || incomplete)) new Notice(status.join('\n'));
		} catch {
			if (!this.disposed) new Notice('Panel update interrupted. Check the source folders and try again.');
		} finally {
			this.updatingBoth = false;
			if (!this.disposed) this.renderOpenViews();
		}
		return 'done';
	}

	async runGraphBuild(forceAll: boolean, combined = false) {
		if (this.startupState !== 'ready') { new Notice('Wait for panel data initialization, or retry it from the panel.'); return; }
		if (this.mainlineService?.busy) { new Notice('Wait for story generation to finish before building the technology map.'); return; }
		if (this.equipmentService?.busy) { new Notice('Wait for the equipment task to finish before building the technology map.'); return; }
		if (this.buildRunning || (this.updatingBoth && !combined)) {
			new Notice('Technology graph build is already running.');
			return;
		}
		// A manual build covers everything already queued. Changes during it get their own turn.
		if (!this.apiQueue.metrics.active) this.cancelAutoAnalyze();
		this.buildRunning = true;
		this.progress = { phase: 'start', detail: 'Preparing technology graph pipeline', current: 0, total: 1 };
		this.renderOpenViews();
		try {
			const result = await this.getService().build(forceAll, (progress) => {
				this.progress = progress;
				this.renderOpenViews();
			});
			if (this.disposed) return;
			if (combined) {
				await Promise.all(this.app.workspace.getLeavesOfType(RPG_PANEL_VIEW_TYPE).map(async ({ view }) => {
					if (view instanceof PersonalRpgPanelView) await view.refreshTechnology();
				}));
				return result;
			}
			await this.refreshOpenViews();
			new Notice(`Technology DAG updated: ${result.graph.concepts.length} concepts, ${result.graph.edges.length} edges.`);
			if (result.failedFiles.length > 0) new Notice(`${result.failedFiles.length} files failed. Run incremental build to retry.`);
			if (result.pendingFiles > 0) new Notice(`${result.pendingFiles} files remain pending. The next incremental build will resume them.`);
			if (result.deferredMentions > 0) new Notice(`${result.deferredMentions} mentions were deferred. Incremental build will resume them without re-extracting completed files.`);
			if (result.normalizationFailed) new Notice('Global duplicate review is incomplete. Incremental build will retry it.');
			if (result.organizationFailed) new Notice('Topic organization is incomplete. Run an incremental build to resume saved placements.');
			if (result.failedRelations > 0) new Notice(`${result.failedRelations} entities need relation discovery retried.`);
			if (result.mergedConcepts > 0) new Notice(`${result.mergedConcepts} duplicate entities merged. See normalization-audit.json for details.`);
			return result;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.progress = { phase: 'error', detail: message, current: 0, total: 1 };
			this.renderOpenViews();
			if (!combined) new Notice(`Technology DAG build failed: ${message.slice(0, 180)}`);
			return;
		} finally {
			this.buildRunning = false;
			this.renderOpenViews();
		}
	}

	async loadLayout(): Promise<GraphLayout> {
		const path = this.dataPath(LAYOUT_FILE);
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return emptyLayout();
		try {
			const parsed = JSON.parse(await this.app.vault.read(file)) as Partial<GraphLayout>;
			return normalizeLayout(parsed);
		} catch {
			return emptyLayout();
		}
	}

	saveLayout(layout: GraphLayout, root = this.settings.dataFolder): Promise<void> {
		const snapshot = normalizeLayout(layout);
		const directory = this.app.vault.getAbstractFileByPath(root);
		const folder = () => moduleDataFolder(directory?.path ?? this.resolveMovedPath(root), 'technologies');
		const write = this.layoutWrite.then(() => this.writeLayout(snapshot, folder));
		this.layoutWrite = write.catch(() => { new Notice('Could not save graph positions. Check vault access.'); });
		return this.layoutWrite;
	}

	private async writeLayout(layout: GraphLayout, folder: () => string) {
		await ensureVaultFolder(this.app.vault, folder());
		const path = `${folder()}/${LAYOUT_FILE}`;
		const text = `${JSON.stringify({ ...normalizeLayout(layout), updatedAt: new Date().toISOString() }, null, 2)}\n`;
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) await this.app.vault.modify(file, text);
		else await this.app.vault.create(path, text);
	}

	async openOverrides() {
		if (this.startupState !== 'ready') { new Notice('Initialize panel data before editing graph overrides.'); return; }
		const path = await this.getService().ensureOverrideFile();
		await this.app.workspace.openLinkText(path, '', true);
	}

	async activateView() {
		let leaf = this.app.workspace.getLeavesOfType(RPG_PANEL_VIEW_TYPE)[0];
		if (!leaf) {
			leaf = this.app.workspace.getLeaf(true);
			await leaf.setViewState({ type: RPG_PANEL_VIEW_TYPE, active: true });
		}
		await this.app.workspace.revealLeaf(leaf);
	}

	async refreshOpenViews(allModules = false) {
		await Promise.all(this.app.workspace.getLeavesOfType(RPG_PANEL_VIEW_TYPE).map(async (leaf) => {
			if (!(leaf.view instanceof PersonalRpgPanelView)) return;
			if (allModules) await leaf.view.refreshAllModules();
			else await leaf.view.refresh();
		}));
	}

	async switchPage(page: PanelPage) {
		await this.activateView();
		this.app.workspace.getLeavesOfType(RPG_PANEL_VIEW_TYPE).forEach((leaf) => {
			if (leaf.view instanceof PersonalRpgPanelView) leaf.view.setPage(page);
		});
	}

	async loadSettings() {
		const saved = (await this.loadData()) as Partial<PersonalRpgPanelSettings> ?? {};
		this.settings = normalizeSettings(saved);
		if (saved.mainlineDiaryFolders === undefined) {
			try {
				const daily = JSON.parse(await this.app.vault.adapter.read(this.app.vault.configDir + '/daily-notes.json')) as {folder?: unknown};
				const root = inferDiaryRoot(daily.folder);
				if (root) this.settings.mainlineDiaryFolders = [root];
			} catch { /* Daily Notes is optional. No vault-wide fallback. */ }
		}
	}

	async saveSettings() {
		if (!this.settings.enableAutoAnalyze && this.autoAnalyzeTimer != null) this.cancelAutoAnalyze();
		const snapshot = structuredClone(this.settings);
		const write = (this.settingsWrite ?? Promise.resolve()).then(() => this.saveData(snapshot));
		this.settingsWrite = write.catch(() => {});
		await write;
	}

	savePanelViewState(state: PanelViewState): Promise<void> {
		let snapshot = structuredClone(normalizePanelViewState(state));
		const write = (this.panelViewWrite ?? Promise.resolve()).then(async () => {
			for (const [oldPath, newPath] of this.pathRenames ?? []) snapshot = panelStateAfterRename(snapshot, oldPath, newPath);
			if (snapshot.dataFolder !== this.settings.dataFolder) return;
			const previous = this.settings.panelViewState;
			this.settings = { ...this.settings, panelViewState: snapshot };
			try { await this.saveSettings(); }
			catch (error) {
				if (this.settings.panelViewState === snapshot) this.settings = { ...this.settings, panelViewState: previous };
				throw error;
			}
		});
		this.panelViewWrite = write.catch(() => {});
		return write;
	}

	subscribeSettings(listener: () => void): () => void {
		(this.settingsListeners ??= new Set()).add(listener);
		return () => this.settingsListeners.delete(listener);
	}
	private notifySettingsChange(): void { for (const listener of this.settingsListeners ?? []) listener(); }
	private resolveMovedPath(path: string): string {
		for (const [oldPath, newPath] of this.pathRenames ?? []) path = renamedPath(path, oldPath, newPath);
		return path;
	}

	private handleRename(file: TAbstractFile, oldPath: string): void {
		this.handleDiaryChange(file, oldPath);
		const newPath = file.path;
		const previous = this.settings;
		const next = settingsAfterRename(previous, oldPath, newPath);
		if (oldPath.includes('.migration-')) return;
		this.queueTechnologyChange(file, oldPath, next);
		const movedAsset = !(file instanceof TFile) || file.extension === 'png' || file.extension === 'md';
		const relevant = JSON.stringify(next) !== JSON.stringify(previous) || movedAsset;
		if (!relevant) return;
		(this.pathRenames ??= []).push([oldPath, newPath]);
		if (this.changingDataFolder) return;
		this.settings = next;
		this.notifySettingsChange();
		const update = (this.pathUpdate ?? Promise.resolve()).then(async () => {
			await this.saveSettings();
			await updateModulePaths(this.app.vault, this.settings.dataFolder, oldPath, newPath);
			await this.refreshOpenViews();
		});
		this.pathUpdate = update.catch(error => { console.error('[Personal RPG Panel] path update failed', error); new Notice('Folder renamed. Could not save every updated path. Check the panel settings and retry.'); });
	}

	async applyDataFolder(value: string): Promise<void> {
		if (this.changingDataFolder || this.dataInitialization || this.isBuildRunning() || this.equipmentService?.busy || this.mainlineService?.busy || this.diaryService?.busy) throw new Error('Wait for the current data or AI task to finish.');
		const folder = existingVaultPath(this.app.vault, value);
		if (folder === this.settings.dataFolder) return;
		for (const leaf of this.app.workspace.getLeavesOfType(RPG_PANEL_VIEW_TYPE)) {
			if (leaf.view instanceof PersonalRpgPanelView) await leaf.view.flushViewState();
		}
		this.changingDataFolder = true;
		const previous = this.settings;
		const original = this.app.vault.getAbstractFileByPath(previous.dataFolder);
		let moved = false;
		try {
			await this.layoutWrite;
			if (!this.app.vault.getAbstractFileByPath(folder) && original) {
				if (original instanceof TFile) throw new Error('The current data folder is a file.');
				if (folder.startsWith(original.path + '/')) throw new Error('Choose a location outside the current data folder.');
				const parent = folder.slice(0, folder.lastIndexOf('/'));
				if (folder.includes('/')) await ensureVaultFolder(this.app.vault, parent);
				await renameVaultFolder(this.app, original, folder); moved = true;
			}
			await prepareDataFolders(this.app.vault, folder);
			this.settings = { ...settingsAfterRename(previous, previous.dataFolder, folder), dataFolder: folder,
				panelViewState: moved ? panelStateAfterRename(previous.panelViewState, previous.dataFolder, folder) : normalizePanelViewState() };
			await this.saveSettings();
			if (moved) await updateModulePaths(this.app.vault, folder, previous.dataFolder, folder);
			else this.cancelAutoAnalyze(); // A different dataset has its own scan history.
			this.startupState = 'ready'; this.startupError = '';
			this.startDailyUpdates();
			this.notifySettingsChange();
			await this.refreshOpenViews();
		} catch (error) {
			if (moved && original) {
				await renameVaultFolder(this.app, original, previous.dataFolder);
				await updateModulePaths(this.app.vault, previous.dataFolder, folder, previous.dataFolder);
			}
			this.settings = previous;
			try { await this.saveSettings(); } catch { /* Keep the original in-memory configuration when storage is unavailable. */ }
			this.notifySettingsChange();
			throw error;
		} finally { this.changingDataFolder = false; }
	}

	private renderOpenViews() {
		this.app.workspace.getLeavesOfType(RPG_PANEL_VIEW_TYPE).forEach((leaf) => {
			if (leaf.view instanceof PersonalRpgPanelView) leaf.view.renderProgressUpdate();
		});
	}

	private async refreshOpenDiaryViews(): Promise<void> {
		if (this.disposed) return;
		await Promise.allSettled(this.app.workspace.getLeavesOfType(RPG_PANEL_VIEW_TYPE).map(async ({ view }) => {
			if (view instanceof PersonalRpgPanelView) await view.refreshDiary();
		}));
	}

	private handleDiaryChange(file:TAbstractFile, oldPath?:string): void {
		if (this.changingDataFolder || this.disposed || this.startupState !== 'ready') return;
		const { dataFolder, mainlineDiaryFolders: roots, mainlineDiaryWatch: watch } = this.settings;
		const paths = [oldPath ?? file.path, file.path];
		const output = moduleDataFolder(dataFolder, 'mainline');
		if (paths.some(path => path === output + '/Mainline.md' || path === output + '/diary-review-v1.json')) {
			window.clearTimeout(this.diaryRefreshTimer);
			this.diaryRefreshTimer = window.setTimeout(() => {
				void this.refreshOpenDiaryViews();
			}, 500);
		}
		if (!watch || !roots?.length || !paths.some(path => isDiaryChange(path, !(file instanceof TFile), roots, dataFolder))) return;
		for (const path of paths) this.diaryChanged.add(path);
		window.clearTimeout(this.diaryTimer);
		this.diaryTimer = window.setTimeout(() => {
			const changed = [...this.diaryChanged]; this.diaryChanged.clear();
			if (this.disposed || this.changingDataFolder || !this.settings.mainlineDiaryWatch || !this.settings.mainlineDiaryFolders.length) return;
			void this.getDiaryService().scan(changed).catch(() => { if (!this.disposed) new Notice('Diary scan failed. Open the Mainline settings to retry.'); });
		}, 1200);
	}
	private handleVaultChange(file: TAbstractFile) {
		this.handleDiaryChange(file);
		if (file instanceof TFile) this.queueTechnologyChange(file);
	}

	private cancelAutoAnalyze(): void {
		if (this.autoAnalyzeTimer !== null) window.clearTimeout(this.autoAnalyzeTimer);
		this.autoAnalyzeTimer = null;
		this.autoAnalyzePaths.clear();
	}

	private queueTechnologyChange(file: TAbstractFile, oldPath?: string, next = this.settings): void {
		if (this.disposed || this.changingDataFolder || this.startupState !== 'ready' || !this.settings.enableAutoAnalyze) return;
		const folder = !(file instanceof TFile);
		// A rename can cross the source boundary or rename the configured output folder itself.
		const removed = oldPath && technologySources(this.settings).matches(oldPath, folder);
		const added = technologySources(next).matches(file.path, folder);
		if (!added && !removed) return;
		if (removed) this.autoAnalyzePaths.set(oldPath, folder);
		if (added) this.autoAnalyzePaths.set(file.path, folder);
		if (this.autoAnalyzeTimer !== null) window.clearTimeout(this.autoAnalyzeTimer);
		const delay = Math.max(15, this.settings.autoAnalyzeDebounceSeconds || 120) * 1000;
		this.autoAnalyzeTimer = window.setTimeout(() => this.flushAutoAnalyze(), delay);
	}

	private flushAutoAnalyze(): void {
		this.autoAnalyzeTimer = null;
		if (this.disposed || !this.settings.enableAutoAnalyze || this.startupState !== 'ready') return this.cancelAutoAnalyze();
		if (this.changingDataFolder || this.isBuildRunning() || this.mainlineService?.busy || this.equipmentService?.busy || this.apiQueue.metrics.active) {
			// Keep a single trailing scan while another job or a timed-out HTTP request finishes.
			this.autoAnalyzeTimer = window.setTimeout(() => this.flushAutoAnalyze(), 5000);
			return;
		}
		const { matches } = technologySources(this.settings);
		const relevant = [...this.autoAnalyzePaths].some(([path, folder]) => matches(path, folder));
		this.autoAnalyzePaths.clear();
		if (relevant) void this.runGraphBuild(false);
	}

	private dataPath(relative: string): string {
		return normalizePath(`${moduleDataFolder(this.settings.dataFolder, 'technologies')}/${relative}`);
	}
}
