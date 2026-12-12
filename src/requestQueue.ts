export class RequestFailure extends Error {
	constructor(message: string, readonly retryable = false, readonly status = 0, readonly retryAfterMs = 0) { super(message); }
}

/** Work can be resumed; it must not be counted as a failed extraction. */
export class WorkPaused extends RequestFailure {
	constructor(message: string, readonly recoverable = false) { super(message); }
}

export class OutputTruncated extends RequestFailure {
	constructor() { super('Model output truncated; smaller input is required.', false, 200); }
}

export interface RequestMetrics {
	started: number; succeeded: number; failed: number; retries: number;
	timedOut: number; rateLimited: number; active: number; peakActive: number;
	limit: number; ceiling: number; circuitOpen: boolean; recoveries: number;
}

interface Job { start: () => void; reject: (error: Error) => void }

/** One shared ceiling for ALL API phases. A timeout never frees a still-live HTTP slot. */
export class AdaptiveRequestQueue {
	private jobs: Job[] = [];
	private active = 0;
	private ceiling = 8;
	private limit = 8;
	private streak = 0;
	private transientFailures = 0;
	private cooldownUntil = 0;
	private timer: number | undefined;
	private circuit: WorkPaused | undefined;
	private recoveries = 0;
	private idleWaiters = new Set<() => void>();
	private counts = { started: 0, succeeded: 0, failed: 0, retries: 0, timedOut: 0, rateLimited: 0, peakActive: 0 };

	constructor(ceiling = 8, private readonly adaptive = true) { this.begin(ceiling); }

	begin(ceiling: number) {
		if (this.active || this.jobs.length) throw new RequestFailure('Previous API requests are still running. Wait before starting another build.');
		this.ceiling = Math.max(1, Math.min(64, Math.floor(Number.isFinite(ceiling) ? ceiling : 8)));
		this.limit = this.adaptive ? Math.min(8, this.ceiling) : this.ceiling;
		this.circuit = undefined; this.streak = 0; this.transientFailures = 0; this.cooldownUntil = 0;
		this.recoveries = 0;
		if (this.timer) window.clearTimeout(this.timer);
		this.timer = undefined;
		this.counts = { started: 0, succeeded: 0, failed: 0, retries: 0, timedOut: 0, rateLimited: 0, peakActive: 0 };
	}

	get metrics(): RequestMetrics { return { ...this.counts, active: this.active, limit: this.limit, ceiling: this.ceiling, circuitOpen: Boolean(this.circuit), recoveries: this.recoveries }; }
	get isOpen() { return Boolean(this.circuit); }
	throwIfPaused() { if (this.circuit) throw this.circuit; }
	retry() { this.counts.retries++; }
	resetAdaptiveWindow() {
		if (!this.adaptive || this.circuit) return;
		this.limit = Math.min(this.limit, 8);
		this.streak = 0;
	}

	/** Bounded recovery only after every physical request has ended. Never reset metrics. */
	async recover(waitMs = 30000, cooldownMs = 2000): Promise<boolean> {
		const reason = this.circuit;
		if (!(reason instanceof WorkPaused) || !reason.recoverable || this.recoveries >= 2) return false;
		if (this.active) await new Promise<void>(resolve => {
			const done = () => { window.clearTimeout(timer); this.idleWaiters.delete(done); resolve(); };
			const timer = window.setTimeout(done, waitMs);
			this.idleWaiters.add(done);
		});
		if (this.active || this.circuit !== reason) return false;
		await new Promise<void>(resolve => window.setTimeout(resolve, cooldownMs));
		if (this.active || this.circuit !== reason) return false;
		this.recoveries++;
		this.limit = Math.max(1, Math.floor(this.limit / 2));
		this.streak = 0; this.transientFailures = 0; this.cooldownUntil = 0;
		this.circuit = undefined;
		return true;
	}

	open(error: Error) {
		this.circuit = error instanceof WorkPaused ? error : new WorkPaused(error.message);
		if (this.timer) window.clearTimeout(this.timer);
		this.timer = undefined;
		for (const job of this.jobs.splice(0)) job.reject(this.circuit);
		if (!this.circuit.recoverable) for (const done of [...this.idleWaiters]) done();
	}

	run<T>(task: () => Promise<T>, timeoutMs = 120000): Promise<T> {
		if (this.circuit) return Promise.reject(this.circuit);
		return new Promise<T>((resolve, reject) => {
			this.jobs.push({ reject, start: () => {
				const startedAt = Date.now();
				this.active++; this.counts.started++;
				this.counts.peakActive = Math.max(this.active, this.counts.peakActive);
				let timedOut = false;
				const timer = window.setTimeout(() => {
					timedOut = true; this.counts.timedOut++; this.counts.failed++;
					const error = new WorkPaused('API request timed out; waiting for outstanding requests before safe recovery.', true);
					if (!this.circuit) this.open(error);
					reject(error);
				}, timeoutMs);
				void Promise.resolve().then(task).then(value => {
					if (timedOut) return;
					this.counts.succeeded++;
					this.transientFailures = 0;
					if (this.adaptive && Date.now() - startedAt >= 30000) this.resetAdaptiveWindow();
					else if (this.adaptive && ++this.streak >= this.limit && Date.now() >= this.cooldownUntil) {
						this.limit = Math.min(this.ceiling, this.limit + Math.max(1, Math.floor(this.limit / 4))); this.streak = 0;
					}
					resolve(value);
				}, (error: unknown) => {
					if (timedOut) return;
					this.counts.failed++; this.streak = 0;
					if (error instanceof RequestFailure && error.retryable && error.status !== 200) {
						if (error.status === 429) this.counts.rateLimited++;
						if (this.adaptive) this.limit = Math.max(1, Math.floor(this.limit / 2));
						this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + Math.max(1000, error.retryAfterMs));
						if (++this.transientFailures >= 8 && !this.circuit) this.open(new WorkPaused('Repeated API failures; work paused for service recovery.', true));
					}
					reject(error instanceof Error ? error : new RequestFailure('Request failed.'));
				}).finally(() => {
					window.clearTimeout(timer); this.active--;
					if (!this.active) for (const done of [...this.idleWaiters]) done();
					this.drain();
				});
			} });
			this.drain();
		});
	}

	private drain() {
		if (this.circuit || !this.jobs.length) return;
		const remaining = this.cooldownUntil - Date.now();
		if (remaining > 0) {
			if (!this.timer) this.timer = window.setTimeout(() => { this.timer = undefined; this.drain(); }, Math.min(remaining, 2147483647));
			return;
		}
		while (this.active < this.limit && this.jobs.length) this.jobs.shift()!.start();
	}
}

/** Bounded workers; preserve input order and drain running work before propagating failure. */
export async function mapConcurrent<T, R>(items: T[], concurrency: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
	const result = new Array<R>(items.length);
	let next = 0, failed = false; let failure: unknown;
	await Promise.all(Array.from({ length: Math.min(items.length, Math.max(1, Math.floor(concurrency) || 1)) }, async () => {
		while (!failed && next < items.length) {
			const index = next++;
			try { result[index] = await worker(items[index]!, index); }
			catch (error) { if (!failed) failure = error; failed = true; }
		}
	}));
	if (failed) throw failure;
	return result;
}

export function batches<T>(items: T[], size: number): T[][] {
	const result: T[][] = [];
	for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
	return result;
}
