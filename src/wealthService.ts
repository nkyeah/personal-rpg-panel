import type { App, TAbstractFile, TFile } from 'obsidian';
import type { PersonalRpgPanelSettings } from './settings';
import { wealthRecordsFolder } from './dataFolders';
import { isBalanceNotePath, parseBalanceNote, parseWealthDay } from './wealth';
import type { BalanceSnapshot, WealthData, WealthDay } from './wealth';
import type { WealthViewState } from './wealthTimeline';
import type { WealthFireSettings } from './wealthFire';
import { mapConcurrent } from './requestQueue';

const READ_CONCURRENCY = 8;
const MAX_LEDGER_BYTES = 1024 * 1024;
type ParsedFile<T> = ({ value: T; issue?: string } | { value?: undefined; issue: string }) & { readFailed?: boolean };
type FileVersion = { file: TFile; mtime: number; size: number };
type CacheEntry<T> = FileVersion & { result: ParsedFile<T>; dirty?: boolean };

function sameVersion(a: FileVersion, b: FileVersion): boolean {
	return a.file === b.file && a.mtime === b.mtime && a.size === b.size;
}

function sameData(previous: WealthData, next: WealthData): boolean {
	return previous.snapshot === next.snapshot
		&& previous.days.length === next.days.length && previous.days.every((day, i) => day === next.days[i])
		&& previous.issues.length === next.issues.length && previous.issues.every((issue, i) => issue === next.issues[i]);
}

export class WealthService {
	private readonly dayCache = new Map<string, CacheEntry<WealthDay>>();
	private readonly balanceCache = new Map<string, CacheEntry<BalanceSnapshot>>();
	private cacheScope = '';
	private snapshot?: { scope: string; data: WealthData; readFailed: boolean };
	private readPending?: Promise<WealthData>;
	private revision = 0;
	private readonly listeners = new Set<() => void>();
	private stopWatching?: () => void;

	constructor(private app: App, readonly settings: () => PersonalRpgPanelSettings, readonly save: (folder: string, date: string, opening: string) => Promise<void>, readonly saveViewState: (patch: Partial<WealthViewState>) => Promise<void> = async () => {}, readonly saveFireSettings: (settings: WealthFireSettings) => Promise<void> = async () => {}) {}
	get folder(): string { return wealthRecordsFolder(this.settings()); }

	private source() {
		const settings = this.settings(), folder = wealthRecordsFolder(settings), explicit = settings.wealthBalanceNote || '';
		return { folder, explicit, scope: JSON.stringify([folder, explicit]) };
	}

	cached(): WealthData | undefined {
		return this.snapshot?.scope === this.source().scope ? this.snapshot.data : undefined;
	}

	needsReadRetry(data: WealthData): boolean {
		return !!this.snapshot?.readFailed && this.cached() === data;
	}

	load(): Promise<WealthData> {
		if (this.readPending) return this.readPending;
		const pending = this.loadCurrent();
		this.readPending = pending;
		const clear = () => { this.readPending = undefined; };
		void pending.then(clear, clear);
		return pending;
	}

	private async loadCurrent(): Promise<WealthData> {
		for (;;) {
			const { folder, explicit, scope } = this.source();
			if (scope !== this.cacheScope) {
				this.dayCache.clear(); this.balanceCache.clear(); this.cacheScope = scope;
			}
			const revision = this.revision;
			const files: TFile[] = [], candidates: TFile[] = [];
			for (const file of this.app.vault.getFiles()) {
				const inFolder = file.path.startsWith(folder + '/');
				if (inFolder && file.extension === 'json') files.push(file);
				if (explicit ? file.path === explicit : inFolder && isBalanceNotePath(file.path)) candidates.push(file);
			}
			const selectedBalance = candidates.length === 1 ? candidates[0] : undefined;
			const [parsed, balance] = await Promise.all([
				mapConcurrent(files, selectedBalance ? READ_CONCURRENCY - 1 : READ_CONCURRENCY,
					file => this.readFile(file, this.dayCache, parseWealthDay, revision, MAX_LEDGER_BYTES)),
				selectedBalance ? this.readFile(selectedBalance, this.balanceCache, parseBalanceNote, revision) : undefined,
			]);
			if (revision !== this.revision || scope !== this.source().scope) continue;

			const paths = new Set(files.map(file => file.path));
			for (const path of this.dayCache.keys()) if (!paths.has(path)) this.dayCache.delete(path);
			for (const path of this.balanceCache.keys()) if (path !== selectedBalance?.path) this.balanceCache.delete(path);
			const readFailed = !!balance?.readFailed || parsed.some(result => result.readFailed);
			const next = this.assemble(parsed, balance, explicit, candidates.length);
			const data = this.snapshot?.scope === scope && sameData(this.snapshot.data, next) ? this.snapshot.data : next;
			this.snapshot = { scope, data, readFailed };
			return data;
		}
	}

	private async readFile<T>(file: TFile, cache: Map<string, CacheEntry<T>>, parse: (text: string, path: string) => T,
		revision: number, maxBytes?: number): Promise<ParsedFile<T>> {
		const { path, stat: { mtime, size } } = file;
		const version = { file, mtime, size };
		const previous = cache.get(path);
		if (previous && !previous.dirty && sameVersion(previous, version)) return previous.result;
		let result: ParsedFile<T>;
		if (maxBytes !== undefined && size > maxBytes) result = { issue: `${path}: File exceeds 1 MB.` };
		else {
			try {
				const raw = await this.app.vault.read(file);
				try { result = { value: parse(raw, path) }; }
				catch (error) { result = { issue: `${path}: ${error instanceof Error ? error.message : 'Invalid record.'}` }; }
			} catch (error) {
				// Keep the last valid value while a syncing file is temporarily unreadable.
				const value = previous?.result.value;
				const issue = `${path}: ${error instanceof Error ? error.message : 'Unable to read file.'}`;
				result = value === undefined ? { issue, readFailed: true } : { value, issue, readFailed: true };
			}
		}
		if (file.path !== path || file.stat.mtime !== mtime || file.stat.size !== size) this.revision++;
		if (!result.readFailed && revision === this.revision) {
			// A same-content rewrite should retain the existing view and chart data.
			if (previous && JSON.stringify(previous.result) === JSON.stringify(result)) result = previous.result;
			cache.set(path, { ...version, result });
		}
		return result;
	}

	private assemble(parsed: ParsedFile<WealthDay>[], balance: ParsedFile<BalanceSnapshot> | undefined, explicit: string, balanceCount: number): WealthData {
		const days: WealthDay[] = [], issues: string[] = [];
		for (const result of parsed) {
			if (result.value) days.push(result.value);
			if (result.issue) issues.push(result.issue);
		}
		const counts = new Map<string, number>(); for (const day of days) counts.set(day.date, (counts.get(day.date) ?? 0) + 1);
		for (const [date, count] of counts) if (count > 1) issues.push(`${date}: duplicate daily files excluded (${count} files).`);
		const data: WealthData = { days: days.filter(day => counts.get(day.date) === 1).sort((a, b) => a.date.localeCompare(b.date)), issues };
		if (explicit && !balanceCount) issues.push(`Balance note not found: ${explicit}`);
		if (balanceCount > 1) issues.push('Multiple balance notes found. Keep only one authoritative Account balance.md.');
		if (balance?.value) data.snapshot = balance.value;
		if (balance?.issue) issues.push(balance.issue);
		return data;
	}

	subscribe(change: () => void): () => void {
		this.listeners.add(change);
		if (!this.stopWatching) this.watch();
		return () => {
			this.listeners.delete(change);
			if (!this.listeners.size) { this.stopWatching?.(); this.stopWatching = undefined; }
		};
	}

	private watch(): void {
		const callback = (file: TAbstractFile, oldPath?: string) => {
			const { folder, explicit } = this.source();
			const matches = (path: string) => path === folder || folder.startsWith(path + '/')
				|| path === explicit || explicit.startsWith(path + '/')
				|| path.startsWith(folder + '/') && (!('stat' in file) || path.endsWith('.json') || !explicit && isBalanceNotePath(path));
			const paths = oldPath ? [file.path, oldPath] : [file.path];
			if (!paths.some(matches)) return;
			for (const path of paths) {
				const day = this.dayCache.get(path), balance = this.balanceCache.get(path);
				if (day) day.dirty = true;
				if (balance) balance.dirty = true;
			}
			this.revision++;
			for (const listener of this.listeners) listener();
		};
		const refs = [this.app.vault.on('create', callback), this.app.vault.on('modify', callback), this.app.vault.on('delete', callback), this.app.vault.on('rename', callback)];
		this.stopWatching = () => { for (const ref of refs) this.app.vault.offref(ref); };
	}

	async open(path: string): Promise<void> { await this.app.workspace.openLinkText(path, '', false); }
}
