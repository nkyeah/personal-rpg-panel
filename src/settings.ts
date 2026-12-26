import { App, Notice, PluginSettingTab, Setting, TFile, requestUrl } from 'obsidian';
import type PersonalRpgPanelPlugin from './main';
import { DEFAULT_IMAGE_API_URL, DEFAULT_IMAGE_MODEL } from './equipmentAi';
import type { EquipmentImageBackground } from './equipment';
import { moneyMinor, validWealthDate } from './wealth';
import { existingVaultPath, moduleDataFolder } from './dataFolders';
import { normalizeWealthViewState } from './wealthTimeline';
import type { WealthViewState } from './wealthTimeline';
import { normalizePanelViewState } from './panelViewState';
import type { PanelViewState } from './panelViewState';
import { normalizeWealthFireSettings } from './wealthFire';
import type { WealthFireSettings } from './wealthFire';
import { diaryFolders } from './diaryConfig';

export interface LlmEndpointSetting {
	id: string;
	name: string;
	url: string;
	apiKey: string;
	model: string;
	priority: number;
	enabled: boolean;
}

export interface PersonalRpgPanelSettings {
	panelViewState: PanelViewState;
	wealthRecordsFolder: string;
	wealthBalanceNote: string;
	wealthBaselineDate: string;
	wealthOpeningBalance: string;
	wealthViewState: WealthViewState;
	wealthFireSettings: WealthFireSettings;
	imageApiUrl: string;
	imageApiKey: string;
	imageModel: string;
	equipmentDefaultBackground: EquipmentImageBackground;
	mainlineDefaultHero: string;
	mainlineDefaultStyle: string;
	mainlineDiaryFolders: string[];
	mainlineDiaryWatch: boolean;
	mainlineLegacyView: boolean;
	dailyUpdatesEnabled: boolean;
	lastDailyUpdate: string;
	dataFolder: string;
	analysisFolders: string;
	scanExtensions: string;
	enableAutoAnalyze: boolean;
	autoAnalyzeDebounceSeconds: number;
	maxFileChars: number;
	maxFilesPerRun: number;
	analysisConcurrency: number;
	requestTimeoutSeconds: number;
	llmDefaultModel: string;
	llmEndpoints: LlmEndpointSetting[];
	embeddingUrl: string;
	embeddingApiKey: string;
	embeddingModel: string;
	embeddingTopK: number;
}

export const DEFAULT_LLM_URL = 'https://api.deepseek.com/chat/completions';
export const DEFAULT_LLM_MODEL = 'deepseek-flash';

export const DEFAULT_SETTINGS: PersonalRpgPanelSettings = {
	panelViewState: normalizePanelViewState(),
	wealthRecordsFolder: '',
	wealthBalanceNote: '',
	wealthBaselineDate: '',
	wealthOpeningBalance: '',
	wealthViewState: normalizeWealthViewState(),
	wealthFireSettings: normalizeWealthFireSettings(),
	imageApiUrl: DEFAULT_IMAGE_API_URL,
	imageApiKey: '',
	imageModel: DEFAULT_IMAGE_MODEL,
	equipmentDefaultBackground: 'transparent',
	mainlineDefaultHero: 'Researcher',
	mainlineDiaryFolders: [],
	mainlineDiaryWatch: true,
	mainlineLegacyView: false,
	dailyUpdatesEnabled: false,
	lastDailyUpdate: '',
	mainlineDefaultStyle: 'Research adventure with real-world actions and light science fiction',
	dataFolder: 'RPG Panel/data',
	analysisFolders: 'journal\nlearning\ntasks',
	scanExtensions: 'md,txt,py,js,jsx,ts,tsx,c,cc,cpp,h,hpp,java,go,rs,json,yaml,yml,toml',
	enableAutoAnalyze: false,
	autoAnalyzeDebounceSeconds: 120,
	maxFileChars: 48000,
	maxFilesPerRun: 10,
	analysisConcurrency: 32,
	requestTimeoutSeconds: 300,
	llmDefaultModel: DEFAULT_LLM_MODEL,
	llmEndpoints: [],
	embeddingUrl: 'https://api.openai.com/v1/embeddings',
	embeddingApiKey: '',
	embeddingModel: 'text-embedding-3-large',
	embeddingTopK: 8,
};

export function createLlmEndpointSetting(index: number): LlmEndpointSetting {
	return {
		id: `llm-${Date.now()}-${index}`,
		name: `LLM ${index + 1}`,
		url: DEFAULT_LLM_URL,
		apiKey: '',
		model: DEFAULT_LLM_MODEL,
		priority: index + 1,
		enabled: true,
	};
}

interface LegacyImageSettings {
	equipmentImageApiUrl?: string;
	equipmentImageApiKey?: string;
	equipmentImageModel?: string;
}

export function normalizeSettings(raw: Partial<PersonalRpgPanelSettings> & LegacyImageSettings): PersonalRpgPanelSettings {
	const { equipmentImageApiUrl, equipmentImageApiKey, equipmentImageModel, ...current } = raw;
	return {
		...DEFAULT_SETTINGS,
		...current,
		mainlineDiaryFolders: (Array.isArray(raw.mainlineDiaryFolders) ? raw.mainlineDiaryFolders : []).flatMap(value => { try { return diaryFolders([value]); } catch { return []; } }),
		mainlineDiaryWatch: raw.mainlineDiaryWatch !== false,
		mainlineLegacyView: raw.mainlineLegacyView === true,
		dailyUpdatesEnabled: raw.dailyUpdatesEnabled === true,
		lastDailyUpdate: validWealthDate(raw.lastDailyUpdate) ? raw.lastDailyUpdate : '',
		panelViewState: normalizePanelViewState(raw.panelViewState),
		wealthRecordsFolder: raw.wealthRecordsFolder ?? '',
		wealthViewState: normalizeWealthViewState(raw.wealthViewState),
		wealthFireSettings: normalizeWealthFireSettings(raw.wealthFireSettings),
		imageApiUrl: raw.imageApiUrl ?? equipmentImageApiUrl ?? DEFAULT_SETTINGS.imageApiUrl,
		imageApiKey: raw.imageApiKey ?? equipmentImageApiKey ?? '',
		imageModel: raw.imageModel ?? equipmentImageModel ?? DEFAULT_SETTINGS.imageModel,
		equipmentDefaultBackground: raw.equipmentDefaultBackground === 'white' || raw.equipmentDefaultBackground === 'black' ? raw.equipmentDefaultBackground : 'transparent',
		mainlineDefaultHero: raw.mainlineDefaultHero === '研究者' ? DEFAULT_SETTINGS.mainlineDefaultHero : raw.mainlineDefaultHero?.trim().slice(0, 40) || DEFAULT_SETTINGS.mainlineDefaultHero,
		mainlineDefaultStyle: raw.mainlineDefaultStyle === '科研冒险：现实行动，轻度科幻叙事' ? DEFAULT_SETTINGS.mainlineDefaultStyle : raw.mainlineDefaultStyle?.trim().slice(0, 200) || DEFAULT_SETTINGS.mainlineDefaultStyle,
		llmEndpoints: Array.isArray(raw.llmEndpoints) ? raw.llmEndpoints.map((endpoint, index) => ({
			...createLlmEndpointSetting(index),
			...endpoint,
			priority: Math.max(1, Number(endpoint.priority) || index + 1),
		})) : [],
		embeddingTopK: Math.max(1, Math.min(20, Number(raw.embeddingTopK) || DEFAULT_SETTINGS.embeddingTopK)),
		analysisConcurrency: Math.max(1, Math.min(64, Math.floor(Number(raw.analysisConcurrency) || DEFAULT_SETTINGS.analysisConcurrency))),
		requestTimeoutSeconds: Math.max(15, Math.min(600, Math.floor(Number(raw.requestTimeoutSeconds) || 300))),
	};
}

export type SettingsSection = 'general' | 'technologies' | 'equipment' | 'mainline' | 'wealth';

export class PersonalRpgPanelSettingTab extends PluginSettingTab {
	private section: SettingsSection = 'general';

	constructor(app: App, private readonly plugin: PersonalRpgPanelPlugin) {
		super(app, plugin);
		const unsubscribe = plugin.subscribeSettings?.(() => this.refreshPathFields());
		if (unsubscribe) plugin.register?.(unsubscribe);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass('rpg-settings');
		const nav = containerEl.createDiv({ cls: 'rpg-settings-nav', attr: { role: 'group', 'aria-label': 'Settings sections' } });
		const sections: Array<[SettingsSection, string]> = [['general', 'General'], ['technologies', 'Technology map'], ['equipment', 'Equipment'], ['mainline', 'Mainline'], ['wealth', 'Wealth']];
		for (const [id, label] of sections) {
			const button = nav.createEl('button', { text: label, attr: { type: 'button', 'aria-pressed': String(this.section === id) } });
			button.addEventListener('click', () => { this.section = id; this.display(); });
		}
		const body = containerEl.createDiv({ cls: 'rpg-settings-body' });
		switch (this.section) {
			case 'general': this.renderGeneral(body); break;
			case 'technologies': this.renderTechnologies(body); break;
			case 'equipment': this.renderEquipment(body); break;
			case 'mainline': this.renderMainline(body); break;
			case 'wealth': this.renderWealth(body); break;
		}
	}

	private renderGeneral(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Plugin').setHeading();
		this.pathField(containerEl, 'Data folder', 'dataFolder', DEFAULT_SETTINGS.dataFolder, 'Select or type a vault folder. Saved on blur or Enter. A new path moves the current data folder. An existing path selects its dataset.', async folder => this.plugin.applyDataFolder(folder || DEFAULT_SETTINGS.dataFolder));
		new Setting(containerEl)
			.setName('Update mainline and technology at midnight')
			.setDesc('Runs at 00:00 local time or once on the next launch or wake. Diary scans stay local. Incremental technology builds can send notes to your configured model providers and incur charges.')
			.addToggle(toggle => toggle.setValue(this.plugin.settings.dailyUpdatesEnabled).onChange(async enabled => {
				toggle.setDisabled(true);
				try { await this.plugin.setDailyUpdates(enabled); }
				catch {
					toggle.setValue(this.plugin.settings.dailyUpdatesEnabled);
					new Notice('Could not save the midnight schedule.');
				} finally { toggle.setDisabled(false); }
			}));
		new Setting(containerEl).setName('Language model API').setHeading();
		containerEl.createEl('p', { text: 'Shared by technology extraction, equipment note extraction and mainline generation. Only manually started tasks or enabled automatic analysis send notes to these endpoints.' });
		this.renderLanguageModels(containerEl);

		new Setting(containerEl).setName('Image generation API').setHeading();
		this.text(containerEl, 'Image API URL', 'OpenAI Images-compatible root URL, /v1 base URL or full /images/generations endpoint.', this.plugin.settings.imageApiUrl, 'https://your-provider.example/v1/images/generations', async value => {
			this.plugin.settings.imageApiUrl = value.trim();
		});
		this.text(containerEl, 'Image model', 'The image model name supplied by your provider.', this.plugin.settings.imageModel, 'gpt-image-2', async value => {
			this.plugin.settings.imageModel = value.trim();
		});
		this.password(containerEl, 'Image API key', 'Sent to the image API URL above. Keys are stored in local data.json. Manual generation makes one paid request per image.', this.plugin.settings.imageApiKey, async value => {
			this.plugin.settings.imageApiKey = value.trim();
		});
		this.renderEmbeddings(containerEl);
		new Setting(containerEl).setName('Model requests').setHeading();
		this.text(containerEl, 'Maximum concurrent model requests', 'Technology pipeline request limit (1–64). Equipment extraction and mainline generation run one task at a time.', String(this.plugin.settings.analysisConcurrency), '32', async value => {
			this.plugin.settings.analysisConcurrency = Math.max(1, Math.min(64, Number.parseInt(value, 10) || 32));
		});
		this.text(containerEl, 'Model request timeout (seconds)', 'Text and embedding request timeout (15–600 seconds).', String(this.plugin.settings.requestTimeoutSeconds), '300', async value => {
			this.plugin.settings.requestTimeoutSeconds = Math.max(15, Math.min(600, Number.parseInt(value, 10) || 300));
		});
	}

	private renderTechnologies(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Technology map').setHeading();
		this.moduleFolder(containerEl, 'technologies');
		this.apiShortcut(containerEl, 'Extraction uses the language model API in General.');
		this.area(containerEl, 'Analysis folders', 'One vault-relative folder per line. Supported text and code files are scanned recursively.', this.plugin.settings.analysisFolders, 'journal\nlearning\ntasks', async (value) => {
			this.plugin.settings.analysisFolders = value;
		});
		this.text(containerEl, 'File extensions', 'Comma-separated extensions without dots.', this.plugin.settings.scanExtensions, DEFAULT_SETTINGS.scanExtensions, async (value) => {
			this.plugin.settings.scanExtensions = value;
		});

		this.text(containerEl, 'Candidate count', 'Top-K embedding or lexical candidates for entity resolution and relation discovery.', String(this.plugin.settings.embeddingTopK), '8', async value => {
			this.plugin.settings.embeddingTopK = Math.max(1, Math.min(20, Number.parseInt(value, 10) || 8));
		});
		this.renderAnalysis(containerEl);
	}

	private renderLanguageModels(containerEl: HTMLElement): void {
		this.text(containerEl, 'Default model', 'Used when an endpoint leaves its model empty.', this.plugin.settings.llmDefaultModel, DEFAULT_LLM_MODEL, async (value) => {
			this.plugin.settings.llmDefaultModel = value.trim() || DEFAULT_LLM_MODEL;
		});
		this.plugin.settings.llmEndpoints.forEach((endpoint, index) => this.renderEndpoint(containerEl, endpoint, index));
		new Setting(containerEl)
			.setName('Add LLM endpoint')
			.setDesc('Add an OpenAI-compatible chat completions endpoint. Lower priorities run first.')
			.addButton((button) => button.setButtonText('Add').setCta().onClick(async () => {
				this.plugin.settings.llmEndpoints.push(createLlmEndpointSetting(this.plugin.settings.llmEndpoints.length));
				await this.plugin.saveSettings();
				this.display();
			}));

	}

	private renderEmbeddings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Embedding API (optional)').setHeading();
		this.text(containerEl, 'Embeddings URL', 'OpenAI-compatible endpoint. Leave the API key empty to use lexical recall only.', this.plugin.settings.embeddingUrl, DEFAULT_SETTINGS.embeddingUrl, async (value) => {
			this.plugin.settings.embeddingUrl = value.trim();
		});
		this.password(containerEl, 'Embeddings API key', 'Stored locally in Obsidian plugin data.', this.plugin.settings.embeddingApiKey, async (value) => {
			this.plugin.settings.embeddingApiKey = value.trim();
		});
		this.text(containerEl, 'Embedding model', 'Cloud or local endpoint model name.', this.plugin.settings.embeddingModel, DEFAULT_SETTINGS.embeddingModel, async (value) => {
			this.plugin.settings.embeddingModel = value.trim() || DEFAULT_SETTINGS.embeddingModel;
		});
		new Setting(containerEl)
			.setName('Embedding model connection')
			.setDesc('Send one short input and verify that the configured endpoint returns a vector.')
			.addButton((button) => button
				.setButtonText('Test connection')
				.onClick(async () => {
					button.setDisabled(true).setButtonText('Testing…');
					const startedAt = performance.now();
					try {
						const dimensions = await testEmbeddingEndpoint(this.plugin.settings);
						const elapsed = Math.round(performance.now() - startedAt);
						button.setButtonText(`Connected · ${elapsed} ms`);
						new Notice(`Embedding connected in ${elapsed} ms · ${dimensions} dimensions.`);
					} catch (error) {
						button.setButtonText('Test failed');
						new Notice(`Embedding connection failed: ${safeErrorMessage(error)}`);
					} finally {
						button.setDisabled(false);
					}
				}));

	}

	private renderAnalysis(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Incremental analysis').setHeading();
		new Setting(containerEl)
			.setName('Auto incremental analysis')
			.setDesc('Off by default to avoid unexpected API cost.')
			.addToggle((toggle) => toggle.setValue(this.plugin.settings.enableAutoAnalyze).onChange(async (value) => {
				this.plugin.settings.enableAutoAnalyze = value;
				await this.plugin.saveSettings();
			}));
		this.text(containerEl, 'Debounce seconds', 'Wait after a file changes before starting an incremental run.', String(this.plugin.settings.autoAnalyzeDebounceSeconds), '120', async (value) => {
			this.plugin.settings.autoAnalyzeDebounceSeconds = Math.max(15, Number.parseInt(value, 10) || 120);
		});
		this.text(containerEl, 'Maximum characters per extraction chunk', 'Longer notes are processed in multiple chunks. All readable source content is included.', String(this.plugin.settings.maxFileChars), '48000', async (value) => {
			this.plugin.settings.maxFileChars = Math.max(4000, Number.parseInt(value, 10) || 48000);
		});
	}

	private renderEquipment(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Equipment').setHeading();
		this.moduleFolder(containerEl, 'equipment');
		this.apiShortcut(containerEl, 'Note extraction and image generation use the shared APIs in General.');
		new Setting(containerEl).setName('Default image background').setDesc('Initial background for newly opened equipment views. Each image can use its own selection.').addDropdown(dropdown => {
			dropdown.addOptions({ transparent: 'Transparent PNG', white: 'White', black: 'Black' }).setValue(this.plugin.settings.equipmentDefaultBackground).onChange(async value => {
				this.plugin.settings.equipmentDefaultBackground = value as EquipmentImageBackground;
				await this.plugin.saveSettings();
			});
		});
	}

	private renderMainline(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Mainline').setHeading();
		this.moduleFolder(containerEl, 'mainline');
		let folders = this.plugin.settings.mainlineDiaryFolders.join('\n');
		new Setting(containerEl).setName('Diary folders').setDesc('One vault-relative folder per line, including its subfolders. The Daily Notes location is suggested when available.').addTextArea(area => {
			area.setValue(folders).setPlaceholder('Journal').onChange(value => { folders = value; });
		});
		let updateScanButton = () => {};
		const feedback = containerEl.createDiv({ attr: { role: 'status' } });
		new Setting(containerEl).addButton(button => button.setButtonText('Save diary folders').onClick(async () => {
			button.setDisabled(true);
			try {
				const roots = diaryFolders(folders.split(/\r?\n/)).map(path => existingVaultPath(this.plugin.app.vault, path));
				for (const path of roots) {
					const file = this.plugin.app.vault.getAbstractFileByPath(path);
					if (!file || file instanceof TFile) throw new Error('Choose an existing diary folder: ' + path);
					if (path === this.plugin.settings.dataFolder || path.startsWith(this.plugin.settings.dataFolder + '/')) throw new Error('Choose original diaries, not a panel output folder.');
				}
				await this.plugin.setDiaryOptions({ mainlineDiaryFolders: roots });
				feedback.textContent = 'Diary folders saved.';
				updateScanButton();
			} catch (error) { feedback.textContent = safeErrorMessage(error); }
			finally { button.setDisabled(false); }
		}));
		const maintenance = new Setting(containerEl)
			.setName('Diary and timeline')
			.setDesc('Scan saved diary folders locally for review candidates.');
		maintenance.addButton(button => button.setButtonText('Open Mainline.md').onClick(async () => {
			button.setDisabled(true);
			feedback.textContent = '';
			try { await this.plugin.getDiaryService().openChronicle(); }
			catch (error) { feedback.textContent = safeErrorMessage(error); }
			finally { button.setDisabled(false); }
		}));
		maintenance.addButton(button => {
			const label = 'Scan diaries';
			updateScanButton = () => { button.setDisabled(!this.plugin.settings.mainlineDiaryFolders.length); };
			button.setButtonText(label).onClick(async () => {
				button.setDisabled(true).setButtonText('Scanning diaries…');
				feedback.textContent = 'Scanning diaries…';
				try {
					const { files, pending, errors } = await this.plugin.scanDiaries();
					const count = pending.length;
					feedback.textContent = `Indexed ${files} ${files === 1 ? 'diary' : 'diaries'}. ${count} ${count === 1 ? 'candidate' : 'candidates'} to review.`
						+ (errors.length ? ` ${errors.length} ${errors.length === 1 ? 'diary' : 'diaries'} could not be scanned.` : '');
				} catch (error) { feedback.textContent = safeErrorMessage(error); }
				finally {
					button.setButtonText(label);
					updateScanButton();
				}
			});
			updateScanButton();
		});
		new Setting(containerEl).setName('Watch diary changes').setDesc('Refresh local review suggestions when selected notes change. No event is confirmed automatically.').addToggle(toggle => toggle.setValue(this.plugin.settings.mainlineDiaryWatch).onChange(async value => {
			try { await this.plugin.setDiaryOptions({ mainlineDiaryWatch: value }); }
			catch (error) { toggle.setValue(!value); feedback.textContent = safeErrorMessage(error); }
		}));
		new Setting(containerEl).setName('Legacy quest view').setDesc('Open the previous goal-based interface. Its data stays separate from your diary history.').addToggle(toggle => toggle.setValue(this.plugin.settings.mainlineLegacyView).onChange(async value => {
			try { await this.plugin.setDiaryOptions({ mainlineLegacyView: value }); this.display(); }
			catch (error) { toggle.setValue(!value); feedback.textContent = safeErrorMessage(error); }
		}));
		if (!this.plugin.settings.mainlineLegacyView) return;
		this.apiShortcut(containerEl, 'Legacy story generation uses the shared language model.');
		this.text(containerEl, 'Default character name', 'Used for a new storyline. Up to 40 characters.', this.plugin.settings.mainlineDefaultHero, DEFAULT_SETTINGS.mainlineDefaultHero, async value => {
			this.plugin.settings.mainlineDefaultHero = value.trim().slice(0, 40) || DEFAULT_SETTINGS.mainlineDefaultHero;
		});
		this.text(containerEl, 'Default story style', 'Used for a new storyline. Up to 200 characters.', this.plugin.settings.mainlineDefaultStyle, DEFAULT_SETTINGS.mainlineDefaultStyle, async value => {
			this.plugin.settings.mainlineDefaultStyle = value.trim().slice(0, 200) || DEFAULT_SETTINGS.mainlineDefaultStyle;
		});
	}

	private renderWealth(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Wealth').setHeading();
		this.moduleFolder(containerEl, 'wealth');
		containerEl.createEl('p', { text: 'Daily JSON records are read locally. Account balance.md takes priority over the manual opening balance.' });
		let date = this.plugin.settings.wealthBaselineDate;
		let amount = this.plugin.settings.wealthOpeningBalance;
		this.pathField(containerEl, 'Daily records folder', 'wealthRecordsFolder', moduleDataFolder(this.plugin.settings.dataFolder, 'wealth'), 'Defaults to the wealth module folder. Select a folder or type a path. Clear to restore the default. Saved on blur or Enter.', async folder => {
			await this.plugin.getWealthService().save(folder, this.plugin.settings.wealthBaselineDate, this.plugin.settings.wealthOpeningBalance);
		});
		this.pathField(containerEl, 'Balance note', 'wealthBalanceNote', 'Automatic', 'Optional Markdown note. Leave empty to detect account-balance.md, Account balance.md or 账户余额.md in the records folder.', async path => {
			path = path ? existingVaultPath(this.plugin.app.vault, path) : '';
			const previous = this.plugin.settings.wealthBalanceNote;
			const file = path ? this.plugin.app.vault.getAbstractFileByPath(path) : null;
			if (path && (!(file instanceof TFile) || file.extension !== 'md')) throw new Error('Select an existing Markdown balance note.');
			this.plugin.settings.wealthBalanceNote = path;
			try { await this.plugin.saveSettings(); } catch (error) { this.plugin.settings.wealthBalanceNote = previous; throw error; }
			await this.plugin.refreshOpenViews();
		}, true);
		new Setting(containerEl).setName('Baseline date').setDesc('Use with an opening balance.').addText(text => {
			text.inputEl.type = 'date';
			text.setValue(date).onChange(value => { date = value.trim(); });
		});
		new Setting(containerEl).setName('Opening balance').setDesc('Balance in yuan before transactions on the baseline date. Leave both fields empty to use only the balance note.').addText(text => {
			text.setValue(amount).setPlaceholder('0.00').onChange(value => { amount = value.trim(); });
		});
		const feedback = containerEl.createDiv({ attr: { role: 'status', 'aria-live': 'polite' } });
		new Setting(containerEl).addButton(button => button.setButtonText('Save wealth settings').setCta().onClick(async () => {
			button.setDisabled(true);
			try {
				if ((date || amount) && (!validWealthDate(date) || !amount)) throw new Error('Enter both a valid baseline date and an opening balance.');
				if (amount) moneyMinor(amount, true);
				await this.plugin.getWealthService().save(this.plugin.settings.wealthRecordsFolder, date, amount);
				feedback.textContent = 'Wealth settings saved.';
				await this.plugin.refreshOpenViews();
			} catch (error) { feedback.textContent = safeErrorMessage(error); }
			finally { button.setDisabled(false); }
		}));
	}

	private apiShortcut(container: HTMLElement, description: string): void {
		new Setting(container).setName('Shared API settings').setDesc(description).addButton(button => button.setButtonText('Open general').onClick(() => { this.section = 'general'; this.display(); }));
	}

	private moduleFolder(container: HTMLElement, module: 'technologies' | 'equipment' | 'mainline' | 'wealth'): void {
		const setting = new Setting(container).setName('Module data folder').setDesc(moduleDataFolder(this.plugin.settings.dataFolder, module));
		setting.descEl.dataset.moduleFolder = module;
	}

	private refreshPathFields(): void {
		if (!this.containerEl) return;
		this.containerEl.querySelectorAll<HTMLElement>('[data-module-folder]').forEach(el => {
			el.textContent = moduleDataFolder(this.plugin.settings.dataFolder, el.dataset.moduleFolder as 'technologies' | 'equipment' | 'mainline' | 'wealth');
		});
		this.containerEl.querySelectorAll<HTMLInputElement>('input[data-path-setting]').forEach(input => {
			const key = input.dataset.pathSetting as 'dataFolder' | 'wealthRecordsFolder' | 'wealthBalanceNote';
			if (input !== input.ownerDocument.activeElement) input.value = this.plugin.settings[key];
			if (key === 'wealthRecordsFolder') input.placeholder = moduleDataFolder(this.plugin.settings.dataFolder, 'wealth');
		});
		this.containerEl.querySelectorAll<HTMLDataListElement>('datalist[data-path-options]').forEach(list => this.pathOptions(list, list.dataset.pathOptions === 'wealthBalanceNote'));
	}
	private pathOptions(list: HTMLDataListElement, files: boolean): void {
		list.replaceChildren();
		const entries = this.plugin.app.vault.getAllLoadedFiles?.() ?? this.plugin.app.vault.getFiles();
		for (const entry of entries) {
			if (entry.path && !entry.path.split('/').some(part => part.startsWith('.')) && (files ? entry instanceof TFile && entry.extension === 'md' : !(entry instanceof TFile))) list.createEl('option', { attr: { value: entry.path } });
		}
	}

	private pathField(container: HTMLElement, name: string, key: 'dataFolder' | 'wealthRecordsFolder' | 'wealthBalanceNote', placeholder: string, description: string, save: (value: string) => Promise<void>, files = false): void {
		const feedback = container.createDiv({ attr: { role: 'status', 'aria-live': 'polite' } });
		let saved = this.plugin.settings[key], queue = Promise.resolve();
		new Setting(container).setName(name).setDesc(description).addText(text => {
			text.setValue(saved).setPlaceholder(placeholder); text.inputEl.dataset.pathSetting = key;
			const list = container.createEl('datalist', { attr: { id: `rpg-path-${key}` } });
			list.dataset.pathOptions = key;
			text.inputEl.setAttribute('list', list.id);
			this.pathOptions(list, files);
			const commit = () => {
				const value = text.inputEl.value.trim();
				queue = queue.catch(() => {}).then(async () => {
					if (value === saved) return;
					try { await save(value); saved = this.plugin.settings[key]; feedback.textContent = 'Path saved.'; this.refreshPathFields(); }
					catch (error) { feedback.textContent = safeErrorMessage(error); }
				});
			};
			text.inputEl.addEventListener('blur', commit);
			text.inputEl.addEventListener('change', commit);
			text.inputEl.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); commit(); } });
		});
	}

	private renderEndpoint(container: HTMLElement, endpoint: LlmEndpointSetting, index: number) {
		const card = container.createDiv({ cls: 'rpg-llm-endpoint-card' });
		new Setting(card)
			.setName(endpoint.name || `LLM ${index + 1}`)
			.setDesc(`Priority ${endpoint.priority}`)
			.addToggle((toggle) => toggle.setValue(endpoint.enabled).onChange(async (value) => {
				endpoint.enabled = value;
				await this.plugin.saveSettings();
			}))
			.addButton((button) => button
				.setButtonText('Test connection')
				.setTooltip(`Test ${endpoint.name || `LLM ${index + 1}`}`)
				.onClick(async () => {
					button.setDisabled(true).setButtonText('Testing…');
					const startedAt = performance.now();
					try {
						await testLlmEndpoint(endpoint, this.plugin.settings.llmDefaultModel);
						const elapsed = Math.round(performance.now() - startedAt);
						button.setButtonText(`Connected · ${elapsed} ms`);
						new Notice(`${endpoint.name || `LLM ${index + 1}`} connected in ${elapsed} ms.`);
					} catch (error) {
						button.setButtonText('Test failed');
						new Notice(`${endpoint.name || `LLM ${index + 1}`} connection failed: ${safeErrorMessage(error)}`);
					} finally {
						button.setDisabled(false);
					}
				}))
			.addButton((button) => button.setButtonText('Remove').onClick(async () => {
				this.plugin.settings.llmEndpoints.splice(index, 1);
				await this.plugin.saveSettings();
				this.display();
			}));
		this.text(card, 'Name', 'Local label.', endpoint.name, `LLM ${index + 1}`, async (value) => { endpoint.name = value.trim() || `LLM ${index + 1}`; });
		this.text(card, 'Priority', 'Lower numbers are attempted first.', String(endpoint.priority), String(index + 1), async (value) => { endpoint.priority = Math.max(1, Number.parseInt(value, 10) || index + 1); });
		this.text(card, 'URL', 'Chat completions endpoint.', endpoint.url, DEFAULT_LLM_URL, async (value) => { endpoint.url = value.trim(); });
		this.text(card, 'Model', 'Model sent in the request body.', endpoint.model, this.plugin.settings.llmDefaultModel, async (value) => { endpoint.model = value.trim(); });
		this.password(card, 'API key', 'Stored locally.', endpoint.apiKey, async (value) => { endpoint.apiKey = value.trim(); });
	}

	private text(container: HTMLElement, name: string, desc: string, value: string, placeholder: string, update: (value: string) => Promise<void>) {
		new Setting(container).setName(name).setDesc(desc).addText((text) => text.setPlaceholder(placeholder).setValue(value).onChange(async (next) => {
			try {
				await update(next);
				await this.plugin.saveSettings();
			} catch (error) { new Notice(safeErrorMessage(error)); }
		}));
	}

	private password(container: HTMLElement, name: string, desc: string, value: string, update: (value: string) => Promise<void>) {
		new Setting(container).setName(name).setDesc(desc).addText((text) => {
			text.inputEl.type = 'password';
			text.setPlaceholder('sk-...').setValue(value).onChange(async (next) => {
				await update(next);
				await this.plugin.saveSettings();
			});
		});
	}

	private area(container: HTMLElement, name: string, desc: string, value: string, placeholder: string, update: (value: string) => Promise<void>) {
		new Setting(container).setName(name).setDesc(desc).addTextArea((area) => {
			area.inputEl.rows = 5;
			area.setPlaceholder(placeholder).setValue(value).onChange(async (next) => {
				await update(next);
				await this.plugin.saveSettings();
			});
		});
	}
}

async function testLlmEndpoint(endpoint: LlmEndpointSetting, fallbackModel: string): Promise<void> {
	const url = endpoint.url.trim();
	const model = endpoint.model.trim() || fallbackModel.trim();
	if (!url) throw new Error('URL is empty.');
	if (!model) throw new Error('Model is empty.');

	const headers: Record<string, string> = {};
	if (endpoint.apiKey.trim()) headers.Authorization = `Bearer ${endpoint.apiKey.trim()}`;
	const response = await requestUrl({
		url,
		method: 'POST',
		contentType: 'application/json',
		headers,
		body: JSON.stringify({
			model,
			temperature: 0,
			max_tokens: 32,
			messages: [
				{ role: 'system', content: 'Reply with exactly OK.' },
				{ role: 'user', content: 'Connectivity test.' },
			],
		}),
		throw: false,
	});

	const payload = response.json as { choices?: unknown[]; error?: { message?: string } };
	if (response.status < 200 || response.status >= 300) {
		throw new Error(payload.error?.message
			? `HTTP ${response.status}: ${payload.error.message}`
			: `HTTP ${response.status}. Check URL, key, and model.`);
	}
	if (!Array.isArray(payload.choices) || payload.choices.length === 0) {
		throw new Error('The endpoint returned no completion choice.');
	}
}

async function testEmbeddingEndpoint(settings: PersonalRpgPanelSettings): Promise<number> {
	const url = settings.embeddingUrl.trim();
	const model = settings.embeddingModel.trim();
	if (!url) throw new Error('URL is empty.');
	if (!model) throw new Error('Model is empty.');

	const headers: Record<string, string> = {};
	if (settings.embeddingApiKey.trim()) headers.Authorization = `Bearer ${settings.embeddingApiKey.trim()}`;
	const response = await requestUrl({
		url,
		method: 'POST',
		contentType: 'application/json',
		headers,
		body: JSON.stringify({ model, input: ['connectivity test'] }),
		throw: false,
	});

	const payload = response.json as {
		data?: Array<{ embedding?: number[] }>;
		error?: { message?: string };
	};
	if (response.status < 200 || response.status >= 300) {
		throw new Error(payload.error?.message
			? `HTTP ${response.status}: ${payload.error.message}`
			: `HTTP ${response.status}. Check URL, key, and model.`);
	}
	const vector = payload.data?.[0]?.embedding;
	if (!Array.isArray(vector) || vector.length === 0) {
		throw new Error('The endpoint returned no embedding vector.');
	}
	return vector.length;
}

function safeErrorMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return message.replace(/sk-[A-Za-z0-9_-]+/g, '[redacted]').slice(0, 180);
}
