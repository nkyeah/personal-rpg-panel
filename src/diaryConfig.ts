import { vaultRelativePath } from './equipmentAi';

export function diaryFolders(value: unknown): string[] {
	const folders = new Set<string>();
	for (const line of Array.isArray(value) ? value : []) {
		if (typeof line !== 'string' || !line.trim()) continue;
		const path = vaultRelativePath(line.trim().replace(/[\\/]+$/, ''));
		folders.add(path);
	}
	return [...folders].filter(p => ![...folders].some(parent => p.startsWith(parent + '/')));
}

/** Detect a root only for recognizable year/month Daily Notes layouts. Never the whole vault. */
export function inferDiaryRoot(folder: unknown): string | undefined {
	if (typeof folder !== 'string') return;
	try {
		const path = vaultRelativePath(folder.replace(/[\\/]+$/, ''));
		const root = path.replace(/(?:^|\/)(?:19|20)\d{2}(?:\/(?:0?[1-9]|1[0-2]))?$/, '');
		return root || undefined;
	} catch { return; }
}

export function isDiaryChange(path: string, folderEvent: boolean, roots: string[], dataFolder: string): boolean {
	if (path === dataFolder || path.startsWith(dataFolder + '/') || path.split('/').some(p => p.startsWith('.'))) return false;
	if (!folderEvent && !path.toLowerCase().endsWith('.md')) return false;
	return roots.some(root => root === path || path.startsWith(root + '/') || folderEvent && root.startsWith(path + '/'));
}
