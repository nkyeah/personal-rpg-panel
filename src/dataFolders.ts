import { TFile } from 'obsidian';
import type { App, TAbstractFile, Vault } from 'obsidian';
import { vaultRelativePath } from './equipmentAi';

export const DATA_MODULES = ['technologies', 'equipment', 'mainline', 'wealth'] as const;
export type DataModule = typeof DATA_MODULES[number];

export function existingVaultPath(vault: Vault, path: string): string {
	const normalized = vaultRelativePath(path);
	return vault.getAbstractFileByPath(normalized)?.path ?? vault.getAllLoadedFiles?.().find(file => file.path.toLowerCase() === normalized.toLowerCase())?.path ?? normalized;
}

export async function renameVaultFolder(app: App, folder: TAbstractFile, path: string): Promise<void> {
	const delays = [200, 500, 1000];
	for (let attempt = 0; ; attempt++) {
		try { await app.fileManager.renameFile(folder, path); return; }
		catch (error) {
			if (folder.path === path) return;
			const message = error instanceof Error ? error.message : String(error);
			if (attempt >= delays.length || !/\b(?:EPERM|EBUSY)\b/.test(message)) throw error;
			await new Promise(resolve => window.setTimeout(resolve, delays[attempt]));
		}
	}
}

export function moduleDataFolder(root: string, module: DataModule): string {
	return `${vaultRelativePath(root)}/${module}`;
}

export function wealthRecordsFolder(settings: { dataFolder: string; wealthRecordsFolder: string }): string {
	return settings.wealthRecordsFolder.trim() ? vaultRelativePath(settings.wealthRecordsFolder) : moduleDataFolder(settings.dataFolder, 'wealth');
}

export async function ensureVaultFolder(vault: Vault, folder: string): Promise<void> {
	let current = '';
	for (const part of vaultRelativePath(folder).split('/')) {
		current = current ? `${current}/${part}` : part;
		const existing = vault.getAbstractFileByPath(current);
		if (existing instanceof TFile) throw new Error(`A file occupies the data folder ${current}.`);
		if (!existing) {
			try { await vault.createFolder(current); }
			catch (error) {
				const created = vault.getAbstractFileByPath(current);
				if (!created || created instanceof TFile) throw error;
			}
		}
	}
}

const LEGACY_TECH_FILES = new Set([
	'files.json', 'mentions.jsonl', 'concepts.json', 'candidates.json', 'edges.json',
	'aliases.json', 'user-overrides.json', 'layout.json', 'relation-state.json',
	'normalization-state.json', 'normalization-backup.json', 'normalization-audit.json',
	'concept-redirects.json', 'request-metrics.json',
]);

async function consolidateTechnologyData(vault: Vault, root: string): Promise<void> {
	const legacy = vault.getFiles().filter(file => {
		const relative = file.path.slice(root.length + 1);
		return file.path.startsWith(`${root}/`) && (LEGACY_TECH_FILES.has(relative) || /^layout-[^/]+\.json$/.test(relative));
	});
	const directories = ['embeddings', 'extraction-cache'].map(name => vault.getAbstractFileByPath(`${root}/${name}`)).filter((file): file is TAbstractFile => !!file && !(file instanceof TFile));
	if (!legacy.length && !directories.length) return;
	const archive = `${moduleDataFolder(root, 'technologies')}/legacy-${crypto.randomUUID().slice(0, 8)}`;
	await ensureVaultFolder(vault, archive);
	for (const file of [...legacy, ...directories]) await vault.rename(file, `${archive}/${file.name ?? file.path.split('/').at(-1)}`);
}

async function createMigrationFile(vault: Vault, path: string, bytes: ArrayBuffer): Promise<void> {
	const temporaryPath = `${path}.migration-${crypto.randomUUID()}`;
	try {
		const temporary = await vault.createBinary(temporaryPath, bytes);
		await vault.rename(temporary, path);
	} finally {
		const temporary = vault.getAbstractFileByPath(temporaryPath);
		// Remove the incomplete UUID staging file owned by this migration.
		if (temporary instanceof TFile) await vault.delete(temporary);
	}
}

/** Copy the flat layout once. Existing module files take priority on every retry. */
export async function prepareDataFolders(vault: Vault, rawRoot: string): Promise<void> {
	const root = vaultRelativePath(rawRoot);
	for (const module of DATA_MODULES) await ensureVaultFolder(vault, moduleDataFolder(root, module));
	const markerPath = `${root}/storage-layout.json`;
	const marker = vault.getAbstractFileByPath(markerPath);
	if (marker) {
		if (!(marker instanceof TFile)) throw new Error(`A folder occupies the layout file ${markerPath}.`);
		const layout = JSON.parse(await vault.read(marker)) as { version?: number };
		if (layout?.version !== 1) throw new Error('Unsupported data folder layout version.');
		await consolidateTechnologyData(vault, root);
		return;
	}
	const files = vault.getFiles().filter(file => file.path.startsWith(`${root}/`));
	const copy = async (file: TFile, target: string) => {
		const existing = vault.getAbstractFileByPath(target);
		if (existing instanceof TFile) return;
		if (existing) throw new Error(`A folder occupies the data file ${target}.`);
		await ensureVaultFolder(vault, target.slice(0, target.lastIndexOf('/')));
		await createMigrationFile(vault, target, await vault.readBinary(file));
	};
	for (const file of files) {
		const relative = file.path.slice(root.length + 1);
		if (LEGACY_TECH_FILES.has(relative) || relative.startsWith('embeddings/') || relative.startsWith('extraction-cache/')) {
			await copy(file, `${moduleDataFolder(root, 'technologies')}/${relative}`);
		} else if (relative === 'mainline.json') {
			await copy(file, `${moduleDataFolder(root, 'mainline')}/${relative}`);
		} else if (relative.startsWith('equipment-images/')) {
			await copy(file, `${moduleDataFolder(root, 'equipment')}/${relative}`);
		}
	}
	const equipment = files.find(file => file.path === `${root}/equipment.json`);
	const target = `${moduleDataFolder(root, 'equipment')}/equipment.json`;
	const existingEquipment = vault.getAbstractFileByPath(target);
	if (equipment && existingEquipment && !(existingEquipment instanceof TFile)) throw new Error(`A folder occupies the data file ${target}.`);
	if (equipment && !existingEquipment) {
		const raw = await vault.read(equipment);
		let text = raw;
		try {
			const data = JSON.parse(raw) as { version?: number; items?: Array<{ image?: { path?: string } }> };
			if (data.version === 1 && Array.isArray(data.items)) {
				for (const item of data.items) {
					if (typeof item?.image?.path === 'string' && item.image.path.startsWith(`${root}/equipment-images/`)) {
						item.image.path = `${moduleDataFolder(root, 'equipment')}/${item.image.path.slice(root.length + 1)}`;
					}
				}
				text = JSON.stringify(data, null, 2) + '\n';
			}
		} catch { /* Preserve invalid legacy content for the equipment view's diagnostics. */ }
		await createMigrationFile(vault, target, new TextEncoder().encode(text).buffer);
	}
	await createMigrationFile(vault, markerPath, new TextEncoder().encode(JSON.stringify({ version: 1, modules: DATA_MODULES }) + '\n').buffer);
	await consolidateTechnologyData(vault, root);
}
