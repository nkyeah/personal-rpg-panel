import { transparentPng } from './equipmentTransparency';
import { TFile, requestUrl } from 'obsidian';
import type { App } from 'obsidian';
import type { EquipmentImageBackground, EquipmentItem, EquipmentStore } from './equipment';
import { equipmentStore } from './equipmentStorage';
import { assertPng, decodePng, DEFAULT_IMAGE_API_URL, DEFAULT_IMAGE_MODEL, equipmentImageEndpoint, equipmentImagePrompt, extractionPrompt, parseEquipmentCandidates, vaultRelativePath } from './equipmentAi';
import type { EquipmentCandidate } from './equipmentAi';
import { JsonLlmClient } from './llmClient';
import { AdaptiveRequestQueue } from './requestQueue';
import type { PersonalRpgPanelSettings } from './settings';
import { moduleDataFolder } from './dataFolders';

export class EquipmentService {
	private readonly queue = new AdaptiveRequestQueue();
	private stores = new Map<string, EquipmentStore>();
	private importing = false;
	private imaging = false;
	private disposed = false;
	constructor(private app: App, private settings: () => PersonalRpgPanelSettings, readonly assetUrl: (name: string) => string = () => '',
		private readonly checkTransparency = transparentPng) {}
	get busy(): boolean { return this.importing || this.imaging || this.queue.metrics.active > 0; }
	get defaultBackground(): EquipmentImageBackground { return this.settings().equipmentDefaultBackground ?? 'transparent'; }
	get store(): EquipmentStore {
		const folder = moduleDataFolder(this.settings().dataFolder, 'equipment');
		let store = this.stores.get(folder);
		if (!store) { store = equipmentStore(this.app.vault, folder); this.stores.set(folder, store); }
		return store;
	}
	dispose(): void { this.disposed = true; this.queue.open(new Error('Plugin unloaded.')); }
	notes(): string[] { return this.app.vault.getMarkdownFiles().map(file => file.path); }
	imageUrl(item: EquipmentItem): string | null {
		if (!item.image) return item.demoAsset ? this.assetUrl(item.demoAsset) || null : null;
		try {
			const file = this.app.vault.getAbstractFileByPath(vaultRelativePath(item.image.path));
			return file instanceof TFile && file.extension === 'png' ? this.app.vault.getResourcePath(file) : null;
		} catch { return null; }
	}
	async openSource(item: EquipmentItem): Promise<void> {
		if (item.source) await this.app.workspace.openLinkText(vaultRelativePath(item.source.path), '', false);
	}
	async extract(path: string): Promise<EquipmentCandidate[]> {
		if (this.disposed || this.importing) throw new Error("A note extraction task is already running. Please wait for it to finish.");
		const file = this.app.vault.getAbstractFileByPath(vaultRelativePath(path));
		if (!(file instanceof TFile) || file.extension !== 'md') throw new Error("Please select an existing Markdown note.");
		this.importing = true;
		try {
			const text = await this.app.vault.read(file);
			if (!text.trim()) return [];
			if (text.length > 32000) throw new Error("The first version supports notes up to 32,000 characters each. Please split long notes before selecting. Body text was not sent.");
			const settings = this.settings();
			this.queue.begin(1);
			const client = new JsonLlmClient(this.queue, requestUrl, settings.llmEndpoints, settings.llmDefaultModel, settings.requestTimeoutSeconds * 1000);
			const result = await client.chat<unknown>(extractionPrompt(text), value => {
				try { parseEquipmentCandidates(value, text, file.path); return true; } catch { return false; }
			});
			return parseEquipmentCandidates(result, text, file.path);
		} finally { this.importing = false; }
	}
	async generate(item: EquipmentItem, background: EquipmentImageBackground, status: (message: string) => void): Promise<void> {
		if (this.disposed || this.imaging) throw new Error("An image generation task is already running. Please wait for it to finish to avoid duplicate charges.");
		if (item.kind !== 'hardware') throw new Error("Cartoon item images are only for hardware.");
		const settings = this.settings();
		const key = settings.imageApiKey.trim();
		if (!key) throw new Error("Please enter the image API key in the plugin settings first.");
		const url = equipmentImageEndpoint(settings.imageApiUrl ?? DEFAULT_IMAGE_API_URL);
		const model = (settings.imageModel ?? DEFAULT_IMAGE_MODEL).trim();
		if (!model) throw new Error("Please enter the image model name in the plugin settings first.");
		const folder = moduleDataFolder(this.settings().dataFolder, 'equipment');
		const store = this.store;
		const directory = this.app.vault.getAbstractFileByPath(folder);
		this.imaging = true;
		const prompt = equipmentImagePrompt(item, background);
		const timer = window.setTimeout(() => status("The service is still generating. Failure has not been confirmed, so it will not be resubmitted. Please keep the plugin enabled."), 120000);
		try {
			status("Generating cartoon item image (one paid request). You may switch pages, but do not reload the plugin…");
			let response;
			try {
				response = await requestUrl({ url, method: 'POST', contentType: 'application/json', headers: { Authorization: `Bearer ${key}` }, throw: false,
					body: JSON.stringify({ model, prompt, n: 1, size: '1024x1024', quality: 'low', output_format: 'png', background: background === 'transparent' ? 'transparent' : 'opaque' }) });
			} catch { throw new Error("The image connection was interrupted, but the server may still have charged you. Please check the image provider's request records before deciding whether to retry."); }
			if (response.status < 200 || response.status >= 300) throw new Error(`The image API returned HTTP ${response.status}. No automatic retry. please check your quota, permissions, or service status.`);
			const data = response.json as { data?: Array<{ b64_json?: string; url?: string }> };
			const image = data.data?.[0];
			// Never fetch arbitrary external URLs or forward the API credential to a CDN.
			if (!image?.b64_json) throw new Error("The service did not return a base64 image (it may have returned only a link). No automatic retry this time. please retrieve the image from the image provider's request records.");
			const bytes = decodePng(image.b64_json);
			assertPng(bytes);
			const imageFolder = `${directory?.path ?? moduleDataFolder(this.settings().dataFolder, 'equipment')}/equipment-images`;
			let parent = '';
			for (const part of imageFolder.split('/')) {
				parent = parent ? `${parent}/${part}` : part;
				if (!this.app.vault.getAbstractFileByPath(parent)) await this.app.vault.createFolder(parent);
			}
			const base = imageFolder + '/' + crypto.randomUUID();
			const prepared = background === 'transparent' ? await this.checkTransparency(bytes).catch(() => null) : bytes;
			if (this.disposed) throw new Error('Equipment closed before the image could be saved.');
			if (prepared !== bytes) await this.app.vault.createBinary(base + '-original.png', bytes);
			if (!prepared) throw new Error('The provider returned an unsupported background. Your previous image is unchanged. Original saved at ' + base + '-original.png');
			const path = base + '.png';
			await this.app.vault.createBinary(path, prepared);
			await store.setImage(item, { path, prompt, background });
			status(prepared === bytes ? 'Image saved to the vault. The old image was kept.' : 'Background removed locally. The original PNG was kept.');
		} finally { window.clearTimeout(timer); this.imaging = false; }
	}
}
