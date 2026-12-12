import { LEGACY_EQUIPMENT_NAMES, loadouts, STARTER_EQUIPMENT, validateLoadouts } from './loadout';
import type { EquipmentAsset, Loadout } from './loadout';
export type EquipmentKind = 'hardware' | 'software';
export type BillingCycle = 'none' | 'once' | 'monthly' | 'yearly';
export type EquipmentStatus = 'active' | 'archived';
export type EquipmentImageBackground = 'transparent' | 'white' | 'black';
export const CURRENCIES = ['CNY', 'USD', 'EUR', 'HKD'] as const;
export type EquipmentCurrency = typeof CURRENCIES[number];

export interface EquipmentDraft {
	name: string;
	kind: EquipmentKind;
	category: string;
	notes: string;
	billing: BillingCycle;
	amount: string;
	currency: EquipmentCurrency;
	purchasedOn: string;
	renewsOn: string;
}

export interface EquipmentItem extends Omit<EquipmentDraft, 'amount'> {
	demoAsset?: EquipmentAsset;
	source?: { path: string; evidence: string };
	image?: { path: string; background: EquipmentImageBackground; prompt: string };
	id: string;
	amountMinor: number | null;
	status: EquipmentStatus;
	revision: number;
	createdAt: string;
	updatedAt: string;
}

export interface EquipmentData { version: 1; revision: number; items: EquipmentItem[]; loadouts?: Loadout[]; activeLoadoutId?: string }
export interface EquipmentPersistence {
	read(): Promise<string | null>;
	/** Implementation must serialize/atomically process the latest contents. */
	update(transform: (raw: string | null) => string): Promise<void>;
}

export const KIND_LABELS = { hardware: "Hardware", software: "Software / services" };
export const BILLING_LABELS = { none: "No cost recorded", once: "One-time purchase", monthly: "Monthly subscription", yearly: "Yearly subscription" };

export function validEquipmentCreationId(value: unknown): value is string {
	return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/** Abort the atomic transform before the adapter writes anything on an exact retry. */
class AlreadyCreated extends Error {
	constructor(readonly data: EquipmentData) { super('Equipment already created.'); }
}

export function emptyEquipmentDraft(kind: EquipmentKind = 'hardware'): EquipmentDraft {
	return { name: '', kind, category: '', notes: '', billing: 'none', amount: '', currency: 'CNY', purchasedOn: '', renewsOn: '' };
}

export function itemDraft(item: EquipmentItem): EquipmentDraft {
	return { ...item, amount: item.amountMinor === null ? '' : (item.amountMinor / 100).toFixed(2) };
}

export function validDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const date = new Date(`${value}T00:00:00Z`);
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function localDate(now = new Date()): string {
	return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function renewalDays(item: EquipmentItem, today = localDate()): number | null {
	if (item.status !== 'active' || !['monthly', 'yearly'].includes(item.billing) || !item.renewsOn) return null;
	return Math.round((Date.parse(`${item.renewsOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
}

export function money(minor: number, currency: EquipmentCurrency): string {
	return `${currency} ${(minor / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function monthlyCosts(items: EquipmentItem[]): Array<{ currency: EquipmentCurrency; minor: number }> {
	const totals = new Map<EquipmentCurrency, number>();
	for (const item of items) {
		if (item.status !== 'active' || item.amountMinor === null || !['monthly', 'yearly'].includes(item.billing)) continue;
		totals.set(item.currency, (totals.get(item.currency) ?? 0) + item.amountMinor / (item.billing === 'yearly' ? 12 : 1));
	}
	return [...totals].map(([currency, minor]) => ({ currency, minor })).sort((a, b) => a.currency.localeCompare(b.currency));
}

export function validateDraft(draft: EquipmentDraft): Omit<EquipmentItem, 'id' | 'status' | 'revision' | 'createdAt' | 'updatedAt'> {
	if (typeof draft.name !== 'string' || !draft.name.trim() || draft.name.trim().length > 100) throw new Error("Name is required and must not exceed 100 characters.");
	if (!['hardware', 'software'].includes(draft.kind)) throw new Error("Please select hardware or software.");
	if (!['none', 'once', 'monthly', 'yearly'].includes(draft.billing)) throw new Error("Invalid cost period.");
	if (!CURRENCIES.includes(draft.currency)) throw new Error("Invalid currency.");
	if (typeof draft.category !== 'string' || draft.category.length > 60 || typeof draft.notes !== 'string' || draft.notes.length > 4000) throw new Error("Category up to 60 characters, notes up to 4000 characters.");
	for (const value of [draft.purchasedOn, draft.renewsOn]) if (typeof value !== 'string' || (value && !validDate(value))) throw new Error("Invalid date. Please use a valid year, month, and day.");
	let amountMinor: number | null = null;
	if (draft.billing !== 'none' && draft.amount.trim()) {
		if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(draft.amount.trim())) throw new Error("Amount must be non-negative, with at most two decimal places and nine integer digits.");
		amountMinor = Math.round(Number(draft.amount) * 100);
	}
	if (draft.billing !== 'none' && amountMinor === null) throw new Error("Enter an amount after selecting a cost period. enter 0 if free.");
	return { name: draft.name.trim(), kind: draft.kind, category: draft.category.trim(), notes: draft.notes.trim(), billing: draft.billing,
		amountMinor, currency: draft.currency, purchasedOn: draft.purchasedOn,
		renewsOn: ['monthly', 'yearly'].includes(draft.billing) ? draft.renewsOn : '' };
}

/** Invalid/unknown files are never silently replaced by an empty collection. */
export function decodeEquipment(raw: string | null): EquipmentData {
	if (raw === null) return { version: 1, revision: 0, items: [] };
	try {
		const value = JSON.parse(raw) as EquipmentData;
		if (!value || value.version !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.items)) throw new Error();
		const ids = new Set<string>();
		validateLoadouts(value);
		for (const item of value.items) {
			if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id) || !Number.isSafeInteger(item.revision) || item.revision < 1
				|| !['active', 'archived'].includes(item.status) || typeof item.createdAt !== 'string' || typeof item.updatedAt !== 'string'
				|| !Number.isFinite(Date.parse(item.createdAt)) || !Number.isFinite(Date.parse(item.updatedAt))
				|| (item.amountMinor !== null && (!Number.isSafeInteger(item.amountMinor) || item.amountMinor < 0 || item.amountMinor > 99999999999))) throw new Error();
			validateDraft(itemDraft(item));
			if (item.demoAsset && !STARTER_EQUIPMENT.some(entry => entry.asset === item.demoAsset)) throw new Error();
			if (item.source && (typeof item.source.path !== 'string' || typeof item.source.evidence !== 'string')) throw new Error();
			if (item.image && (typeof item.image.path !== 'string' || typeof item.image.prompt !== 'string' || !['transparent', 'white', 'black'].includes(item.image.background))) throw new Error();
			ids.add(item.id);
		}
		return value;
	} catch { throw new Error("Equipment data could not be read or the version is unsupported. Saving has been stopped to protect the original file. please check equipment.json and try again."); }
}

export class EquipmentStore {
	private pending: Promise<unknown> = Promise.resolve();
	constructor(private readonly storage: EquipmentPersistence) {}
	async load(): Promise<EquipmentData> { await this.pending.catch(() => {}); return decodeEquipment(await this.storage.read()); }

	save(draft: EquipmentDraft, previous?: Pick<EquipmentItem, 'id' | 'revision'>, source?: EquipmentItem['source'], creationId?: string): Promise<EquipmentData> {
		const fields = validateDraft(draft);
		if (creationId !== undefined && (previous || !validEquipmentCreationId(creationId))) throw new Error("Invalid equipment creation ID. Please reopen a new draft.");
		const id = creationId?.toLowerCase();
		return this.change(data => {
			const created = id ? data.items.find(item => item.id === id) : undefined;
			if (created) {
				if (created.revision === 1 && created.status === 'active'
					&& created.source?.path === source?.path && created.source?.evidence === source?.evidence
					&& (Object.keys(fields) as (keyof typeof fields)[]).every(key => fields[key] === created[key])) throw new AlreadyCreated(data);
				throw new Error("This draft was already saved with different details, or the item has since changed. Check the saved item in inventory before editing it.");
			}
			if (source && !previous && data.items.some(item => item.source?.path === source.path && item.name.toLocaleLowerCase() === fields.name.toLocaleLowerCase())) throw new Error("An equipment item with the same name from this note has already been imported. Please edit the existing record.");
			const existing = previous ? data.items.find(item => item.id === previous.id) : undefined;
			if (previous && (!existing || existing.revision !== previous.revision)) throw new Error("This equipment item was updated in another view or file. Please cancel editing and refresh before retrying to avoid overwriting newer content.");
			const now = new Date().toISOString();
			const item: EquipmentItem = { ...existing, ...fields, ...(source ? { source } : {}), id: existing?.id ?? id ?? crypto.randomUUID(), revision: (existing?.revision ?? 0) + 1,
				status: existing?.status ?? 'active', createdAt: existing?.createdAt ?? now, updatedAt: now };
			data.items = existing ? data.items.map(entry => entry.id === item.id ? item : entry) : [...data.items, item];
		}).catch((error: unknown) => {
			if (error instanceof AlreadyCreated) return error.data;
			throw error;
		});
	}

	setImage(item: Pick<EquipmentItem, 'id' | 'revision'>, image: NonNullable<EquipmentItem['image']>): Promise<EquipmentData> {
		return this.change(data => {
			const current = data.items.find(entry => entry.id === item.id);
			if (!current || current.revision !== item.revision) throw new Error(`Equipment has changed. the image was kept at ${image.path}. Please refresh and handle it manually.`);
			current.image = image; current.revision++; current.updatedAt = new Date().toISOString();
		});
	}

	setStatus(item: Pick<EquipmentItem, 'id' | 'revision'>, status: EquipmentStatus): Promise<EquipmentData> {
		if (!['active', 'archived'].includes(status)) return Promise.reject(new Error("Invalid status."));
		return this.change(data => {
			const current = data.items.find(entry => entry.id === item.id);
			if (!current || current.revision !== item.revision) throw new Error("Equipment has been updated. Please refresh and try again.");
			current.status = status; current.revision++; current.updatedAt = new Date().toISOString();
			if (status === 'archived') for (const profile of data.loadouts ?? []) profile.itemIds = profile.itemIds.filter(id => id !== item.id);
		});
	}

	setEquipped(profileId: string, itemId: string, equipped: boolean, beforeId?: string): Promise<EquipmentData> {
		return this.change(data => {
			data.loadouts ??= loadouts(data);
			const profile = data.loadouts.find(entry => entry.id === profileId);
			if (!profile) throw new Error("The loadout no longer exists. Please refresh.");
			const item = data.items.find(entry => entry.id === itemId);
			if (!item || item.status !== 'active') throw new Error("Equipment does not exist or has been archived. Please refresh.");
			if (equipped && beforeId === undefined && profile.itemIds.includes(itemId)) return;
			const ids = profile.itemIds.filter(id => id !== itemId);
			if (equipped) {
				const index = beforeId === undefined ? ids.length : ids.indexOf(beforeId);
				if (index < 0) throw new Error("Insertion position has changed. Please refresh and try again.");
				ids.splice(index, 0, itemId);
			}
			profile.itemIds = ids;
		});
	}
	/** Restore only the ordered membership changed by a just-completed move. */
	restoreLoadout(profileId: string, expectedRevision: number, itemIds: readonly string[]): Promise<EquipmentData> {
		const previous = [...itemIds];
		return this.change(data => {
			const profile = data.loadouts?.find(entry => entry.id === profileId);
			if (!profile || data.revision !== expectedRevision) throw new Error('The inventory changed. Refresh before moving equipment again.');
			const active = new Set(data.items.filter(item => item.status === 'active').map(item => item.id));
			if (new Set(previous).size !== previous.length || previous.some(id => !active.has(id))) throw new Error('Some equipment is no longer available.');
			profile.itemIds = previous;
		});
	}
	switchLoadout(id: string): Promise<EquipmentData> {
		return this.change(data => {
			data.loadouts ??= loadouts(data);
			if (!data.loadouts.some(entry => entry.id === id)) throw new Error("Loadout does not exist.");
			data.activeLoadoutId = id;
		});
	}
	addLoadout(name: string): Promise<EquipmentData> {
		if (!name.trim() || name.trim().length > 40) return Promise.reject(new Error("Loadout name must be 1–40 characters."));
		return this.change(data => {
			data.loadouts ??= loadouts(data);
			if (data.loadouts.length >= 30) throw new Error("Up to 30 loadouts supported.");
			if (data.loadouts.some(entry => entry.name === name.trim())) throw new Error("Loadout name already exists.");
			const profile = { id: crypto.randomUUID(), name: name.trim(), itemIds: [] };
			data.loadouts.push(profile); data.activeLoadoutId = profile.id;
		});
	}
	/** Explicit demo opt-in, idempotent; never changes existing equipment fields or prices. */
	addStarterEquipment(): Promise<EquipmentData> {
		return this.change(data => {
			data.loadouts ??= loadouts(data);
			const added: string[] = [];
			for (const entry of STARTER_EQUIPMENT) {
				if (data.items.some(item => item.demoAsset === entry.asset || item.name.toLocaleLowerCase() === entry.name.toLocaleLowerCase() || item.name === LEGACY_EQUIPMENT_NAMES[entry.asset])) continue;
				const id = crypto.randomUUID(), now = new Date().toISOString();
				data.items.push({ ...validateDraft({ ...emptyEquipmentDraft(), name: entry.name, category: entry.category, notes: "Prototype sample equipment. appearance is an AI illustration, with no price or proof of ownership recorded." }), id, demoAsset: entry.asset, status: 'active', revision: 1, createdAt: now, updatedAt: now });
				added.push(id);
			}
			const profile = data.loadouts.find(entry => entry.id === data.activeLoadoutId) ?? data.loadouts[0]!;
			profile.itemIds.push(...added); data.activeLoadoutId = profile.id;
		});
	}

	private change(mutate: (data: EquipmentData) => void): Promise<EquipmentData> {
		const operation = this.pending.catch(() => {}).then(async () => {
			let saved: EquipmentData | undefined;
			await this.storage.update(raw => {
				const data = decodeEquipment(raw);
				mutate(data); data.revision++; saved = data;
				return JSON.stringify(data, null, 2) + '\n';
			});
			if (!saved) throw new Error("Equipment save did not complete. Please try again.");
			return saved;
		});
		this.pending = operation;
		return operation;
	}
}
