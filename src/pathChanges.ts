import { TFile } from 'obsidian';
import type { Vault } from 'obsidian';
import type { PersonalRpgPanelSettings } from './settings';
import { moduleDataFolder, wealthRecordsFolder } from './dataFolders';
import { isBalanceNotePath } from './wealth';
import { normalizePanelViewState } from './panelViewState';
import type { PanelViewState } from './panelViewState';

export function renamedPath(path: string, oldPath: string, newPath: string): string {
	if (path === oldPath || path.startsWith(oldPath + '/')) return newPath + path.slice(oldPath.length);
	return path;
}

export function panelStateAfterRename(state: unknown, oldPath: string, newPath: string): PanelViewState {
	const next = structuredClone(normalizePanelViewState(state));
	next.dataFolder = renamedPath(next.dataFolder, oldPath, newPath);
	rebaseReferences(next.modules, oldPath, newPath);
	const mainline = next.modules.mainline as Record<string, unknown> | undefined;
	if (mainline && typeof mainline.draftFolder === 'string') mainline.draftFolder = renamedPath(mainline.draftFolder, oldPath, newPath);
	if (mainline && typeof mainline.pathsText === 'string') mainline.pathsText = mainline.pathsText.split(/\r?\n/).map(path => renamedPath(path, oldPath, newPath)).join('\n');
	const equipment = next.modules.equipment as Record<string, unknown> | undefined;
	if (equipment && typeof equipment.note === 'string') equipment.note = renamedPath(equipment.note, oldPath, newPath);
	return next;
}

export function settingsAfterRename(settings: PersonalRpgPanelSettings, oldPath: string, newPath: string): PersonalRpgPanelSettings {
	const dataFolder = renamedPath(settings.dataFolder, oldPath, newPath);
	let records = renamedPath(settings.wealthRecordsFolder, oldPath, newPath);
	const previousRecords = wealthRecordsFolder(settings);
	if (!records && dataFolder === settings.dataFolder) {
		const moved = renamedPath(previousRecords, oldPath, newPath);
		if (moved !== previousRecords) records = moved;
	}
	let balance = renamedPath(settings.wealthBalanceNote, oldPath, newPath);
	if (!balance && isBalanceNotePath(oldPath) && oldPath.startsWith(previousRecords + '/')) balance = newPath;
	return {
		...settings, dataFolder, wealthRecordsFolder: records, wealthBalanceNote: balance,
		mainlineDiaryFolders: (settings.mainlineDiaryFolders ?? []).map(path => renamedPath(path, oldPath, newPath)),
		panelViewState: panelStateAfterRename(settings.panelViewState, oldPath, newPath),
		analysisFolders: settings.analysisFolders.split(/\r?\n/).map(path => {
			const moved = renamedPath(path.trim(), oldPath, newPath);
			return moved === path.trim() ? path : moved;
		}).join('\n'),
	};
}

/** Rebase stored note/image references atomically, preserving unrelated record fields. */
export async function updateModulePaths(vault: Vault, root: string, oldPath: string, newPath: string): Promise<void> {
	for (const [module, name, records] of [['equipment', 'equipment.json', 'items'], ['mainline', 'mainline.json', 'stories']] as const) {
		const file = vault.getAbstractFileByPath(`${moduleDataFolder(root, module)}/${name}`);
		if (!(file instanceof TFile)) continue;
		await vault.process(file, raw => {
			let data: Record<string, unknown>;
			try { data = JSON.parse(raw) as Record<string, unknown>; } catch { return raw; }
			if (data?.version !== 1 || !Array.isArray(data[records])) return raw;
			let changed = false;
			for (const record of data[records] as Array<Record<string, unknown>>) {
				if (rebaseReferences(record, oldPath, newPath)) {
					if (typeof record.revision === 'number') record.revision++;
					changed = true;
				}
			}
			if (!changed) return raw;
			if (typeof data.revision === 'number') data.revision++;
			return JSON.stringify(data, null, 2) + '\n';
		});
	}
}

function rebaseReferences(value: unknown, oldPath: string, newPath: string): boolean {
	if (!value || typeof value !== 'object') return false;
	let changed = false;
	for (const [key, child] of Object.entries(value)) {
		if ((key === 'path' || key === 'filePath') && typeof child === 'string') {
			const path = renamedPath(child, oldPath, newPath);
			if (path !== child) { (value as Record<string, unknown>)[key] = path; changed = true; }
		} else if (rebaseReferences(child, oldPath, newPath)) changed = true;
	}
	return changed;
}
