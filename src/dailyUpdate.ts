import { localDate } from './equipment';

/** One timer per plugin, independent of the number of open panel views. */
export class DailyUpdate {
	private timer?: number;
	private lastDay?: string;
	private generation = 0;
	private running = false;

	constructor(
		private readonly update: () => Promise<'done' | 'busy'>,
		private readonly remember: (day: string) => Promise<void>,
		private readonly reportError: () => void,
	) {}

	start(lastDay: string): void {
		this.stop();
		this.lastDay = lastDay || localDate();
		this.check();
	}

	stop(): void {
		this.generation++;
		this.lastDay = undefined;
		window.clearTimeout(this.timer);
		this.timer = undefined;
	}

	// Focus/visibility changes also check the date after sleep or a clock change.
	readonly check = (): void => {
		if (this.running || this.lastDay === undefined) return;
		window.clearTimeout(this.timer);
		const now = new Date(), today = localDate(now);
		if (today > this.lastDay) {
			void this.run(today);
			return;
		}
		// Use a local calendar boundary instead of assuming a day is 24 hours.
		const next = new Date(now);
		next.setHours(24, 0, 0, 0);
		this.timer = window.setTimeout(this.check, next.getTime() - now.getTime());
	};

	private async run(day: string): Promise<void> {
		const generation = this.generation;
		this.running = true;
		let busy = false;
		try {
			busy = await this.update() === 'busy';
			if (busy || generation !== this.generation) return;
			// A partial run is an attempt too. Don't repeat paid requests on every focus.
			this.lastDay = day;
			await this.remember(day);
		} catch {
			if (generation === this.generation) {
				this.lastDay = day;
				this.reportError();
			}
		} finally {
			this.running = false;
			if (busy && generation === this.generation) this.timer = window.setTimeout(this.check, 60_000);
			else this.check();
		}
	}
}
