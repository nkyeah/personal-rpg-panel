import { TFile, normalizePath, requestUrl } from 'obsidian';
import type { App, Vault } from 'obsidian';
import { MainlineStore } from './mainline';
import type { StoryDraft } from './mainline';
import { mainlinePrompt, parseStoryDraft, validateStoryInput } from './mainlineAi';
import type { StoryInput, StoryNote } from './mainlineAi';
import { vaultRelativePath } from './equipmentAi';
import { JsonLlmClient } from './llmClient';
import { AdaptiveRequestQueue } from './requestQueue';
import type { PersonalRpgPanelSettings } from './settings';
import { preprocessSourceContent, stableHash } from './technologyGraph';
import { moduleDataFolder } from './dataFolders';

export function mainlineStore(vault: Vault, folder: string): MainlineStore {
	let directory = vault.getAbstractFileByPath(folder);
	const dataFolder = () => (directory ??= vault.getAbstractFileByPath(folder))?.path ?? folder;
	const dataPath = () => normalizePath(`${dataFolder()}/mainline.json`);
	return new MainlineStore({
		read: async () => {
			const file = vault.getAbstractFileByPath(dataPath());
			if (!file) return null;
			if (!(file instanceof TFile)) throw new Error("The mainline.json path is not a file.");
			return vault.read(file);
		},
		update: async fn => {
			let parent = '';
			for (const part of dataFolder().split('/')) { parent = parent ? `${parent}/${part}` : part; if (!vault.getAbstractFileByPath(parent)) await vault.createFolder(parent); }
			const path = dataPath();
			const file = vault.getAbstractFileByPath(path);
			if (file instanceof TFile) await vault.process(file, raw => fn(raw));
			else if (file) throw new Error("The mainline.json path is occupied by a directory and was not overwritten.");
			else await vault.create(path, fn(null));
		},
	});
}

export class MainlineService {
	private queue = new AdaptiveRequestQueue(1);
	private stores = new Map<string, MainlineStore>();
	private generating = false;
	private disposed = false;
	constructor(private app: App, private settings: () => PersonalRpgPanelSettings, private canGenerate = () => true) {}
	get busy(): boolean { return this.generating || this.queue.metrics.active > 0; }
	newStoryInput(): StoryInput {
		const settings = this.settings();
		return { goal: '', hero: settings.mainlineDefaultHero || "Researcher", style: settings.mainlineDefaultStyle || "Research adventure: real-world actions, light sci-fi narrative", paths: [] };
	}
	get folder(): string { return moduleDataFolder(this.settings().dataFolder, 'mainline'); }
	get store(): MainlineStore {
		const folder = this.folder;
		let store = this.stores.get(folder);
		if (!store) { store = mainlineStore(this.app.vault, folder); this.stores.set(folder, store); }
		return store;
	}
	dispose(): void { this.disposed = true; this.queue.open(new Error("Plugin unloaded. mainline generation stopped.")); }
	notes(): string[] { const root = vaultRelativePath(this.settings().dataFolder); return this.app.vault.getMarkdownFiles().filter(file => !file.path.startsWith(`${root}/`)).map(file => file.path); }
	async openNote(path: string): Promise<void> { await this.app.workspace.openLinkText(vaultRelativePath(path), '', false); }
	async generate(raw: StoryInput): Promise<StoryDraft> {
		if (this.disposed) throw new Error("Plugin unloaded.");
		if (this.busy) throw new Error("A mainline generation request is already in progress. Please wait for it to finish.");
		if (!this.canGenerate()) throw new Error("Please wait for the tech tree or equipment AI tasks to finish before generating the story.");
		const input = validateStoryInput(raw), folder = this.folder, settings = this.settings();
		if (!settings.llmEndpoints.some(endpoint => endpoint.enabled && endpoint.url.trim())) throw new Error("Please configure and enable the text model API in the plugin settings first.");
		this.generating = true;
		try {
			const notes: StoryNote[] = [];
			let total = 0;
			for (const rawPath of input.paths) {
				const path = vaultRelativePath(rawPath);
				const root = vaultRelativePath(settings.dataFolder);
				if (path === root || path.startsWith(`${root}/`)) throw new Error("Please select an original note, not the plugin's generated data directory.");
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile) || file.extension !== 'md') throw new Error(`Markdown note not found: ${path}`);
				const original = await this.app.vault.read(file);
				const text = preprocessSourceContent(file.path, original);
				if (!text.trim()) throw new Error(`Note is empty: ${path}`);
				total += text.length;
				if (text.length > 12000 || total > 24000) throw new Error("Each note is limited to 12,000 characters, up to 24,000 total. Please use summaries or split your notes. Body text was not sent.");
				notes.push({ path: file.path, text, hash: stableHash(original) });
			}
			if (this.disposed) throw new Error("Plugin unloaded.");
			this.queue.begin(1);
			const draftId = crypto.randomUUID();
			const client = new JsonLlmClient(this.queue, requestUrl, settings.llmEndpoints, settings.llmDefaultModel, settings.requestTimeoutSeconds * 1000);
			const result = await client.chat<unknown>(mainlinePrompt(input, notes), value => { try { parseStoryDraft(value, input, notes, draftId); return true; } catch { return false; } });
			if (this.disposed) throw new Error("Plugin unloaded.");
			if (this.folder !== folder) throw new Error("The data directory has changed. Please return to the original directory and try again.");
			return parseStoryDraft(result, input, notes, draftId);
		} finally { this.generating = false; }
	}
}
