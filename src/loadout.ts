import type { EquipmentData, EquipmentItem } from './equipment';

export interface Loadout { id: string; name: string; itemIds: string[] }
export const STARTER_EQUIPMENT = [
	{ asset: 'macbook-m2', name: 'MacBook Air M2', category: "Computer" },
	{ asset: 'iphone15plus', name: 'iPhone 15 Plus', category: "Phone" },
	{ asset: 'edifier-headphones', name: "Edifier headphones", category: "Headphones" },
	{ asset: 'nasa-gray-backpack', name: "NASA gray backpack", category: "Backpack" },
	{ asset: 'orange-blanket', name: "Orange blanket", category: "Daily necessities" },
] as const;
export type EquipmentAsset = typeof STARTER_EQUIPMENT[number]['asset'];
export const LEGACY_EQUIPMENT_NAMES: Record<string, string> = { 'edifier-headphones': '漫步者耳机', 'nasa-gray-backpack': 'NASA 灰色书包', 'orange-blanket': '橙色毛毯' };

export function equipmentLabel(item: EquipmentItem): string {
	const starter = STARTER_EQUIPMENT.find(entry => entry.asset === item.demoAsset);
	return starter && item.name === LEGACY_EQUIPMENT_NAMES[starter.asset] ? starter.name : item.name;
}

export function loadoutLabel(profile: Loadout): string {
	const names: Record<string, [string, string]> = { research: ['科研日常', 'Research routine'], travel: ['轻装出行', 'Light travel'], focus: ['专注模式', 'Focus mode'] };
	const entry = names[profile.id];
	return entry && profile.name === entry[0] ? entry[1] : profile.name;
}

/** Read-only migration: simply viewing old data never writes it. */
export function loadouts(data: EquipmentData): Loadout[] {
	return data.loadouts ?? [
		{ id: 'research', name: "Research routine", itemIds: [] },
		{ id: 'travel', name: "Light travel", itemIds: [] },
		{ id: 'focus', name: "Focus mode", itemIds: [] },
	];
}
export function currentLoadout(data: EquipmentData): Loadout {
	const profiles = loadouts(data);
	return profiles.find(profile => profile.id === data.activeLoadoutId) ?? profiles[0]!;
}
export function splitEquipment(data: EquipmentData): { equipped: EquipmentItem[]; stored: EquipmentItem[] } {
	const ids = new Set(currentLoadout(data).itemIds);
	const active = data.items.filter(item => item.status === 'active');
	const byId = new Map(active.map(item => [item.id, item]));
	return { equipped: [...ids].map(id => byId.get(id)).filter((item): item is EquipmentItem => !!item), stored: active.filter(item => !ids.has(item.id)) };
}
export function validateLoadouts(data: EquipmentData): void {
	if (data.loadouts === undefined) return;
	if (!Array.isArray(data.loadouts) || !data.loadouts.length || data.loadouts.length > 30) throw new Error("Invalid number of loadouts");
	const ids = new Set<string>();
	for (const profile of data.loadouts) {
		if (!profile || typeof profile.id !== 'string' || !profile.id || ids.has(profile.id) || typeof profile.name !== 'string' || !profile.name.trim() || profile.name.length > 40 || !Array.isArray(profile.itemIds) || profile.itemIds.some(id => typeof id !== 'string') || new Set(profile.itemIds).size !== profile.itemIds.length) throw new Error("Invalid loadout format");
		ids.add(profile.id);
	}
	if (data.activeLoadoutId !== undefined && !ids.has(data.activeLoadoutId)) throw new Error("Current loadout does not exist");
}
export function orbitPosition(index: number, count: number, phase: number, width: number, height: number): { x: number; y: number; front: boolean } {
	const angle = phase + index * Math.PI * 2 / Math.max(1, count) - Math.PI * .82;
	const radiusX = Math.max(40, width * .5 - (width < 430 ? 58 : 84));
	const radiusY = height * .30;
	return { x: width / 2 + Math.cos(angle) * radiusX, y: height / 2 + Math.sin(angle) * radiusY, front: Math.sin(angle) > 0 };
}

/** Pointer angle in the same coordinate system as LoadoutMotion.angle(). */
export function orbitAngleAt(x: number, y: number, width: number, height: number): number {
	const rx = Math.max(40, width * .5 - (width < 430 ? 58 : 84)), ry = Math.max(1, height * .30);
	return Math.atan2((y - height / 2) / ry, (x - width / 2) / rx) + Math.PI * .82;
}
