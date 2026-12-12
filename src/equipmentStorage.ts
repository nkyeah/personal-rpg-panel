import { TFile, normalizePath } from 'obsidian';
import type { Vault } from 'obsidian';
import { EquipmentStore } from './equipment';

export function equipmentStore(vault: Vault, folder: string): EquipmentStore {
	let directory = vault.getAbstractFileByPath(folder);
	const dataPath = () => normalizePath(`${(directory ??= vault.getAbstractFileByPath(folder))?.path ?? folder.replace(/\/$/, '')}/equipment.json`);
	return new EquipmentStore({
		read: async () => {
			const file = vault.getAbstractFileByPath(dataPath());
			if (!file) return null;
			if (!(file instanceof TFile)) throw new Error('A folder occupies equipment.json. Check the data directory.');
			return vault.read(file);
		},
		update: async transform => {
			const segments = dataPath().split('/').slice(0, -1);
			let parent = '';
			for (const segment of segments) {
				parent = parent ? `${parent}/${segment}` : segment;
				if (!vault.getAbstractFileByPath(parent)) await vault.createFolder(parent);
			}
			const path = dataPath();
			const file = vault.getAbstractFileByPath(path);
			if (file instanceof TFile) await vault.process(file, raw => transform(raw));
			else if (file) throw new Error('A folder occupies equipment.json. Choose another data directory.');
			else await vault.create(path, transform(null));
		},
	});
}
