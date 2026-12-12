import type { DiaryCandidate } from './diaryExtract';
import type { DiaryService, DiarySnapshot } from './diaryService';
import { alignDiaryAnnotation, diaryTitleStyle, renderDiaryRoute, resizeDiaryRoute, updateDiaryRoute } from './diaryRoute';

type Edits = Pick<DiaryCandidate, 'title' | 'date' | 'category' | 'importance'>;
type Draft = Edits & { id: string; stamp: string; merge: string };
type DateDraft = { id: string; value: string };
type DiaryViewState = {
	version: 3;
	active: string;
	candidate: string;
	year: string;
	take: number;
	routeScroll?: number;
	draft?: Draft;
	dateDraft?: DateDraft;
};
const categories: Record<Edits['category'], string> = { achievement: 'Achievement', experience: 'Experience', breakthrough: 'Breakthrough', 'turning-point': 'Turning point' };
const levels: Record<Edits['importance'], string> = { ordinary: 'Ordinary', notable: 'Notable', milestone: 'Milestone' };
const empty = (): DiarySnapshot => ({ events: [], pending: [], missing: [], files: 0, errors: [] });
const sorted = (a: DiaryCandidate, b: DiaryCandidate) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
const newDraft = (c: DiaryCandidate): Draft => {
	let stamp = 2166136261;
	for (const char of JSON.stringify([c.id, c.title, c.quote, c.path, c.date, c.category, c.importance])) stamp = Math.imul(stamp ^ char.charCodeAt(0), 16777619);
	return { id: c.id, stamp: String(stamp >>> 0), title: c.title, date: c.date, category: c.category, importance: c.importance, merge: '' };
};
const cleanDate = (value: string): boolean => {
	if (!value) return true;
	if (!/^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/.test(value) || value.startsWith('0000')) return false;
	const today = new Date(), limit = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');
	if (value > limit.slice(0, value.length)) return false;
	if (value.length < 10) return true;
	const parsed = new Date(value + 'T00:00:00Z'); return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

export class DiaryView {
	private root?: HTMLElement;
	private data = empty();
	private mode: 'view' | 'edit' = 'view';
	private active = '';
	private candidate = '';
	private year = '';
	private take = 60;
	private routeScroll = 0;
	private revealEvent = true;
	private routeResize?: ResizeObserver;
	private motion?: MediaQueryList;
	private stopPanOnReducedMotion = (event: MediaQueryListEvent) => {
		if (!event.matches) return;
		const route = this.root?.querySelector<HTMLElement>('.rd-map-viewport');
		route?.scrollTo({ left: route.scrollLeft, behavior: 'auto' });
	};
	private draft?: Draft;
	private dateDraft?: DateDraft;
	private message = '';
	private failed = false;
	private waiting = false;
	private epoch = 0;
	private aiRequest = 0;
	private aiBusy = false;
	private requestDetails = '';
	private discoveryOpen = false;
	private discoveryPath = '';
	busy = false;
	loaded = false;
	constructor(private service: DiaryService, private folders: () => string[],
		private suggest?: (candidate: DiaryCandidate) => Promise<Pick<Edits, 'title' | 'category' | 'importance'>>,
		private discover?: (path: string) => Promise<DiarySnapshot>) {}
	getViewState(): DiaryViewState {
		const viewport = this.root?.querySelector<HTMLElement>('.rd-map-viewport');
		return { version: 3, active: this.active, candidate: this.candidate, year: this.year,
			take: this.take, routeScroll: viewport?.clientWidth ? viewport.scrollLeft : this.routeScroll,
			...(this.draft ? { draft: { ...this.draft } } : {}), ...(this.dateDraft ? { dateDraft: { ...this.dateDraft } } : {}) };
	}
	restoreViewState(value: unknown): void {
		if (!value || typeof value !== 'object') return;
		const v = value as Omit<Partial<DiaryViewState>, 'version'> & { version?: number };
		if (v.version !== 2 && v.version !== 3) return;
		this.active = typeof v.active === 'string' ? v.active : ''; this.candidate = typeof v.candidate === 'string' ? v.candidate : '';
		this.year = typeof v.year === 'string' && /^\d{4}$/.test(v.year) ? v.year : '';
		this.take = Number.isSafeInteger(v.take) ? Math.max(60, Math.min(10000, Number(v.take))) : 60;
		if (typeof v.routeScroll === 'number' && Number.isFinite(v.routeScroll) && v.routeScroll >= 0) {
			this.routeScroll = v.routeScroll;
			this.revealEvent = false;
		}
		if (typeof v.dateDraft?.id === 'string' && typeof v.dateDraft?.value === 'string') {
			this.dateDraft = { id: v.dateDraft.id, value: v.dateDraft.value.slice(0, 10) };
		}
		const d = v.draft;
		if (d && typeof d.id === 'string' && typeof d.stamp === 'string' && typeof d.title === 'string' && typeof d.date === 'string'
			&& Object.prototype.hasOwnProperty.call(categories, d.category) && Object.prototype.hasOwnProperty.call(levels, d.importance) && typeof d.merge === 'string')
			this.draft = { ...d, title: d.title.slice(0, 500), date: d.date.slice(0, 32) };
	}
	setMode(mode: 'view' | 'edit'): void {
		if (mode === this.mode) return;
		this.mode = mode;
		this.message = '';
		this.failed = false;
		this.render();
	}
	mount(root: HTMLElement): void {
		this.root = root;
		this.motion = root.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)');
		this.motion?.addEventListener('change', this.stopPanOnReducedMotion);
		this.render();
		void this.refresh();
	}
	unmount(): void {
		this.routeResize?.disconnect();
		this.routeResize = undefined;
		this.motion?.removeEventListener('change', this.stopPanOnReducedMotion);
		this.motion = undefined;
		this.epoch++;
		this.aiRequest++;
		this.aiBusy = false;
		this.root = undefined;
		this.busy = false;
		this.waiting = false;
	}
	reveal(animate = false): void {
		const viewport = this.root?.querySelector<HTMLElement>('.rd-map-viewport');
		if (!viewport?.clientWidth) return;
		if (this.revealEvent) {
			const active = viewport.querySelector<HTMLElement>('[aria-pressed=true]');
			if (active) {
				const frame = viewport.getBoundingClientRect();
				const card = active.getBoundingClientRect();
				const left = viewport.scrollLeft + (card.left + card.right - frame.left - frame.right) / 2;
				viewport.scrollTo({ left, behavior: animate && !this.motion?.matches ? 'smooth' : 'auto' });
			}
			this.routeScroll = viewport.scrollLeft;
			this.revealEvent = false;
		}
		const connector = this.root?.querySelector<HTMLElement>('.rd-note-connector');
		if (connector) alignDiaryAnnotation(viewport, connector);
	}
	async refresh(): Promise<void> {
		if (this.busy) { this.waiting = true; return; }
		await this.run(() => this.service.load(), undefined, true);
	}
	private async run(action: () => Promise<DiarySnapshot>, done?: () => string, silent = false): Promise<void> {
		if (this.busy || !this.root) return;
		const epoch = this.epoch; this.busy = true;
		if (!silent || !this.loaded) { this.message = silent ? 'Reading your chronicle…' : 'Working…'; this.failed = false; this.render(); }
		try {
			const data = await action(); if (epoch !== this.epoch) return;
			this.data = data; this.loaded = true;
			if (done) this.message = done(); else if (!this.failed && this.message === 'Reading your chronicle…') this.message = '';
			this.failed = false;
		} catch (error) {
			if (epoch !== this.epoch) return;
			this.message = error instanceof Error ? error.message : 'Could not read or update the chronicle. Try again.'; this.failed = true;
		} finally {
			if (epoch === this.epoch) {
				this.busy = false; this.render();
				if (this.waiting) { this.waiting = false; void this.refresh(); }
			}
		}
	}
	private button(p: HTMLElement, label: string, action: () => void, cls = '', disabled = false) {
		const b = p.createEl('button', { cls, text: label, attr: { type: 'button' } }); b.disabled = this.busy || disabled;
		b.addEventListener('click', () => { if (!b.disabled) action(); }); return b;
	}
	private render(): void {
		const root = this.root; if (!root) return;
		const doc = root.ownerDocument, old = doc.activeElement;
		const scroller = root.closest<HTMLElement>('.personal-rpg-panel') ?? doc.scrollingElement;
		const scrollTop = scroller?.scrollTop ?? 0;
		const previousRoute = root.querySelector<HTMLElement>('.rd-map-viewport');
		if (previousRoute?.clientWidth) this.routeScroll = previousRoute.scrollLeft;
		this.routeResize?.disconnect();
		this.routeResize = undefined;
		const focused = old && root.contains(old) ? old as HTMLElement : undefined;
		const eventId = focused?.dataset.diaryEvent;
		const focus = focused?.getAttribute('aria-label');
		const input = old?.tagName === 'INPUT' ? old as HTMLInputElement : undefined;
		const range = input && input.type === 'text' ? [input.selectionStart, input.selectionEnd] : undefined;
		root.empty(); const page = root.createDiv({ cls: 'rpg-diary', attr: { 'aria-busy': String(this.busy) } });
		if (!this.loaded || this.mode === 'view') this.renderFeedback(page);
		if (this.loaded) {
			this.renderTimeline(page);
			if (this.mode === 'edit') this.renderReview(page);
		}
		if (scroller && scrollTop) scroller.scrollTop = scrollTop;
		if (focus && !this.busy) {
			const replacement = Array.from(page.querySelectorAll<HTMLElement>('[aria-label]')).find(el =>
				eventId ? el.dataset.diaryEvent === eventId : el.getAttribute('aria-label') === focus && el.matches('button, input, select, textarea, [tabindex]'));
			replacement?.focus({ preventScroll: true });
			if (range && replacement?.tagName === 'INPUT') (replacement as HTMLInputElement).setSelectionRange(range[0] ?? 0, range[1] ?? 0);
		}
	}

	private renderFeedback(page: HTMLElement): void {
		if (this.message) page.createDiv({ cls: this.failed ? 'rd-feedback is-error' : 'rd-feedback', text: this.message, attr: { role: this.failed ? 'alert' : 'status' } });
		if (this.failed) this.button(page, 'Reload chronicle', () => { this.message = ''; void this.refresh(); });
		if (this.mode === 'edit' && (this.data.errors.length || this.data.missing.length)) {
			const details = page.createEl('details', { cls: 'rd-warnings' });
			details.createEl('summary', { text: `Source notices (${this.data.errors.length + this.data.missing.length})` });
			for (const path of this.data.missing) details.createEl('p', { text: 'Source missing or changed: ' + path });
			for (const message of this.data.errors) details.createEl('p', { text: message });
		}
	}
	private selectEvent(section: HTMLElement, shown: DiaryCandidate[], id: string, focus = false): void {
		const entry = shown.find(event => event.id === id);
		if (!entry || !section.isConnected) return;
		const previous = section.querySelector<HTMLElement>('.rd-event-detail');
		const changed = this.active !== id;
		this.active = id;
		if (changed) {
			updateDiaryRoute(section, id, true);
			const plane = section.querySelector<HTMLElement>('.rd-story-plane')!;
			previous?.remove();
			this.renderEventDetail(plane, entry, true);
		}
		this.revealEvent = true;
		this.reveal(true);
		if (focus) {
			Array.from(section.querySelectorAll<HTMLButtonElement>('[data-diary-event]'))
				.find(node => node.dataset.diaryEvent === id)?.focus({ preventScroll: true });
		}
	}

	private renderTimeline(page: HTMLElement): void {
		const data = this.data.events;
		const ordered = data.filter(event => event.date).sort(sorted);
		const years = [...new Set(ordered.map(event => event.date.slice(0, 4)))].reverse();
		if (this.year && !years.includes(this.year)) this.year = '';
		const events = this.year ? ordered.filter(event => event.date.startsWith(this.year)) : ordered;
		const shown = events.slice(-this.take);
		let entry = shown.find(event => event.id === this.active);
		if (!entry) {
			entry = shown.at(-1);
			this.active = entry?.id ?? '';
			this.revealEvent = true;
		}
		const section = page.createEl('section', { cls: 'rd-journey', attr: { 'aria-label': 'Confirmed timeline' } });
		const choose = (id: string, focus?: boolean) => this.selectEvent(section, shown, id, focus);
		const bar = section.createDiv({ cls: 'rd-bar rd-journey-bar' });
		const title = bar.createDiv({ cls: 'rd-journey-title' });
		title.createEl('h3', { text: 'Life route' });
		if (years.length) title.createSpan({ text: years.length === 1 ? years[0] : years.at(-1) + ' — ' + years[0] });
		const tools = bar.createDiv({ cls: 'rd-actions' });
		if (ordered.length) {
			const select = tools.createEl('select', { attr: { 'aria-label': 'Timeline year' } });
			select.createEl('option', { text: 'All years' }).value = '';
			for (const year of years) select.createEl('option', { value: year, text: year });
			select.value = this.year;
			select.addEventListener('change', () => {
				this.year = select.value;
				this.take = 60;
				this.routeScroll = 0;
				this.revealEvent = true;
				this.render();
			});
		}
		if (this.mode === 'edit') {
			const total = this.data.pending.length + data.filter(item => !item.date).length;
			this.button(bar, 'Review inbox (' + total + ')', () => {
				const inbox = page.querySelector<HTMLElement>('.rd-inbox');
				inbox?.focus({ preventScroll: true });
				inbox?.scrollIntoView({ block: 'start', behavior: this.motion?.matches ? 'auto' : 'smooth' });
			}, 'rd-inbox-jump');
		}
		if (ordered.length) {
			const latest = ordered.at(-1);
			this.button(tools, 'Latest', () => {
				if (!latest) return;
				if (!this.year) { choose(latest.id); return; }
				this.active = latest.id;
				this.year = '';
				this.revealEvent = true;
				this.render();
			}, 'rd-latest', !latest).setAttribute('aria-label', 'Latest event');
		}
		if (!entry) {
			const box = section.createDiv({ cls: 'rd-empty' });
			box.createEl('h4', { text: 'No dated events yet' });
			box.createEl('p', { text: 'Scan diaries from the settings, then review the results in edit mode.' });
			return;
		}

		const plane = section.createDiv({ cls: 'rd-story-plane' });
		if (shown.length) {
			const map = plane.createDiv({ cls: 'rd-map' });
			const viewport = renderDiaryRoute(map, shown, this.active, choose);
			const join = plane.createDiv({ cls: 'rd-note-join', attr: { 'aria-hidden': 'true' } });
			const connector = join.createDiv({ cls: 'rd-note-connector' });
			const align = () => {
				if (viewport.clientWidth) this.routeScroll = viewport.scrollLeft;
				alignDiaryAnnotation(viewport, connector);
			};
			viewport.addEventListener('scroll', align, { passive: true });
			const Observer = viewport.ownerDocument.defaultView?.ResizeObserver;
			if (Observer) {
				this.routeResize = new Observer(() => { resizeDiaryRoute(viewport); align(); });
				this.routeResize.observe(viewport);
				// The track can reflow inside a fixed-width pane, including after a hidden view mounts.
				viewport.querySelectorAll('.rd-continuous, .rd-continuous .rd-station').forEach(item => this.routeResize?.observe(item));
			}
			viewport.scrollLeft = this.routeScroll;
			this.reveal();
			if (events.length > shown.length) {
				this.button(map, 'Show earlier entries', () => {
					this.take += 60;
					this.revealEvent = true;
					this.render();
				});
			}
		}
		this.renderEventDetail(plane, entry, false);
	}

	private renderEventDetail(section: HTMLElement, entry: DiaryCandidate, entering: boolean): void {
		const detail = section.createEl('aside', {
			cls: 'rd-detail rd-event-detail' + (entering ? ' is-entering' : ''),
			attr: { 'aria-label': 'Event detail', 'data-category': entry.category, 'data-importance': entry.importance },
		});
		const caption = detail.createDiv({ cls: 'rd-event-caption' });
		const meta = caption.createDiv();
		meta.createEl('p', { cls: 'rd-tags', text: categories[entry.category] + (entry.importance === 'milestone' ? ' · Milestone' : '') });
		meta.createEl('h4', { cls: 'rd-event-title ' + diaryTitleStyle(entry.title), text: entry.title });
		caption.createEl('p', { cls: 'rd-date', text: entry.date || 'Date unknown' });
		const excerpts = detail.createDiv({ cls: 'rd-excerpts' });
		this.evidence(excerpts, entry, true);
	}
	private evidence(container: HTMLElement, c: DiaryCandidate, collapse = false) {
		const full=c as DiaryCandidate & { sources?: {path:string;quote:string}[] };
		const unique = new Map<string, {path:string;quote:string}>();
		for (const source of [{ path: c.path, quote: c.quote }, ...(full.sources ?? [])]) {
			if (source.path) unique.set(JSON.stringify([source.path, source.quote]), source);
		}
		const sources = [...unique.values()];
		let target = container;
		for (const [i, s] of sources.entries()) {
			if (collapse && i === 1) {
				target = container.createEl('details', { cls: 'rd-more-evidence' });
				target.createEl('summary', { text: `More sources (${sources.length - 1})` });
			}
			target.createEl('blockquote',{text:s.quote});
			const flagged=this.data.missing.includes(s.path), missing=flagged&&!this.service.sourceExists(s.path);
			const file = s.path.split('/').at(-1) ?? s.path;
			const b=this.button(target, (missing?'Unavailable · ':flagged?'Check evidence · ':'↗ ')+file, () => {
				void this.service.open(s.path).catch((error: unknown)=>{ this.failed=true;this.message=error instanceof Error?error.message:'Could not open the source.';this.render(); });
			},'rd-source',missing);b.setAttribute('aria-label','Open source: '+s.path); b.title = s.path;
		}
	}
	private heading(parent: HTMLElement, title: string): void {
		parent.createDiv({ cls: 'rd-heading' }).createEl('h3', { text: title });
	}
	private discovery(panel: HTMLElement):void {
		if(!this.discover)return;
		const host=panel.createEl('details',{cls:'rd-ai rd-deep'});host.createEl('summary',{text:'Find events in one diary'});
		host.open=this.discoveryOpen;
		const content=host.createDiv();
		const build=()=>{
			content.empty();if(!host.open)return;
			content.createEl('small',{text:'Send eligible passages from one selected diary to your configured model. No other diaries are sent. This may incur a charge. Results go to the review inbox, not your timeline.'});
			let paths:string[];try{paths=this.service.listDiaries();}catch(error){content.createEl('small',{text:error instanceof Error?error.message:'Unable to list the selected folders.'});return;}
			const label=content.createEl('label',{text:'Diary to send'}), select=label.createEl('select',{attr:{'aria-label':'Diary to send'}});
			select.createEl('option',{text:'Choose one diary…'}).value='';
			for(const path of paths)select.createEl('option',{value:path,text:path});
			if(!paths.includes(this.discoveryPath))this.discoveryPath='';select.value=this.discoveryPath;select.disabled=this.busy;
			const send=this.button(content,'Send this diary for review',()=>{
				const path=select.value;if(!path || !paths.includes(path) || !this.discover)return;
				void this.run(()=>this.discover!(path),()=>{this.discoveryOpen=false;this.discoveryPath='';return 'Diary reviewed. Check any candidates before confirming.';});
			},'',!select.value);
			select.addEventListener('change',()=>{this.discoveryPath=select.value;send.disabled=this.busy || !select.value;});
		};
		build();
		host.addEventListener('toggle',()=>{if(host.isConnected){this.discoveryOpen=host.open;build();}});
	}

	private showDatedEvent(id: string): void {
		const events = this.data.events.filter(event => event.date).sort(sorted);
		const index = events.findIndex(event => event.id === id);
		if (index < 0) return;
		this.active = id;
		this.year = '';
		this.take = Math.max(this.take, events.length - index);
		this.revealEvent = true;
	}

	private renderUndated(panel: HTMLElement): void {
		const events = this.data.events.filter(event => !event.date);
		if (!events.length) return;
		const section = panel.createEl('section', { cls: 'rd-undated', attr: { 'aria-label': 'Date to confirm' } });
		section.createEl('h4', { text: 'Date to confirm' });
		const choices = section.createDiv({ cls: 'rd-undated-list' });
		for (const event of events) {
			const button = this.button(choices, event.title, () => {
				if (this.dateDraft?.id !== event.id) this.dateDraft = { id: event.id, value: '' };
				this.render();
				this.root?.querySelector<HTMLInputElement>('.rd-date-editor input')?.focus();
			}, 'rd-undated-choice');
			button.dataset.undatedEvent = event.id;
			button.setAttribute('aria-label', 'Set date for: ' + event.title);
			button.setAttribute('aria-pressed', String(event.id === this.dateDraft?.id));
		}
		const draft = this.dateDraft;
		const event = events.find(item => item.id === draft?.id);
		if (!draft || !event) return;
		const details = section.createDiv({ cls: 'rd-date-editor' });
		details.createEl('strong', { text: event.title });
		const form = details.createEl('form');
		const date = form.createEl('input', { attr: { type: 'text', 'aria-label': 'Confirmed event date', placeholder: '2025, 2025-03 or 2025-03-14' } });
		date.value = draft.value;
		date.required = true;
		date.maxLength = 10;
		date.disabled = this.busy;
		date.addEventListener('input', () => {
			draft.value = date.value;
			date.setCustomValidity('');
		});
		const save = form.createEl('button', { text: 'Save date', cls: 'rd-primary', attr: { type: 'submit' } });
		save.disabled = this.busy;
		form.addEventListener('submit', event => {
			event.preventDefault();
			if (!form.isConnected || this.busy || this.mode !== 'edit') return;
			const value = draft.value.trim();
			if (!value || !cleanDate(value)) {
				date.setCustomValidity('Enter a valid date in the past or present.');
				date.reportValidity();
				return;
			}
			void this.run(() => this.service.setDate(draft.id, value), () => {
				this.dateDraft = undefined;
				this.showDatedEvent(draft.id);
				return 'Date saved. The event is now on the timeline.';
			});
		});
		this.evidence(details, event, true);
	}

	private renderReview(page: HTMLElement) {
		const panel=page.createEl('section',{cls:'rd-inbox',attr:{'aria-label':'Review inbox',tabindex:'-1'}});
		const bar=panel.createDiv({cls:'rd-bar'});this.heading(bar,'Review inbox');
		this.renderFeedback(panel);
		this.renderUndated(panel);
		const local=panel.createDiv({cls:'rd-wider'});
		this.button(local,'Find more local passages',()=>{void this.run(()=>this.service.scanPassages(),()=>{
			const report=this.data.passageReport;
			return (report?.added ?? 0)+' additional passages for review.'+(report?.more?' Run again for the next batch.':' No further passages found.');
		});},'',!this.folders().length);
		this.discovery(panel);
		const list=this.data.pending;
		if(!list.length){panel.createDiv({cls:'rd-empty',text:'Nothing awaiting review. New candidates will appear here after scanning your diaries.'});return;}
		let i=list.findIndex(c=>c.id===this.candidate);if(i<0)i=0;
		const c=list[i]!; this.candidate=c.id;
		const initial=newDraft(c);
		if(!this.draft || this.draft.stamp!==initial.stamp || this.draft.id!==c.id)this.draft=initial;
		const draft=this.draft;
		const nav=bar.createDiv({cls:'rd-actions'}); const step=(di:number)=>{this.candidate=list[i+di]!.id;this.draft=undefined;this.render();};
		const changed=(Object.keys(initial) as (keyof Draft)[]).some(k=>initial[k]!==draft[k]);
		const back=this.button(nav,'Previous candidate',()=>step(-1),'',i===0||changed);
		nav.createSpan({cls:'rd-counter',text:`${i+1} / ${list.length}`});
		const next=this.button(nav,'Next candidate',()=>step(1),'',i===list.length-1||changed);
		const grid=panel.createDiv({cls:'rd-layout rd-review',attr:{'data-diary-review':c.id}});
		const form=grid.createEl('form',{cls:'rd-form'}), fields=form.createEl('fieldset');fields.disabled=this.busy;
		const field=(key:'title'|'date',label:string)=>{
			const host=fields.createEl('label',{text:label});const input=host.createEl('input',{attr:{type:'text','aria-label':label}});
			input.value=draft[key];input.maxLength=key==='date'?10:500;input.required=key==='title';
			input.addEventListener('input',()=>{draft[key]=input.value;input.setCustomValidity('');});return input;
		};
		const title=field('title','Event title');const date=field('date','Event date');date.placeholder='2025, 2025-03 or 2025-03-14';
		fields.createEl('small',{text:'Unknown date? Leave it blank.'});
		const duo=fields.createDiv({cls:'rd-duo'});
		const opts=(box:HTMLElement,label:string,values:Record<string,string>,value:string,change:(s:string)=>void)=>{
			const host=box.createEl('label',{text:label}); const el=host.createEl('select',{attr:{'aria-label':label}});
			for(const [v,t] of Object.entries(values))el.createEl('option',{text:t}).value=v;el.value=value;el.addEventListener('change',()=>change(el.value));return el;
		};
		const cat=opts(duo,'Event category',categories,draft.category,v=>draft.category=v as Edits['category']);
		const level=opts(duo,'Event importance',levels,draft.importance,v=>draft.importance=v as Edits['importance']);
		const existing=this.data.events;
		if(draft.merge&&!existing.some(e=>e.id===draft.merge))draft.merge='';
		if(existing.length){
			const choices:Record<string,string>={'':'Create a new event'};
			for(const event of existing)choices[event.id]=(event.date || 'Undated')+' · '+event.title;
			opts(fields,'Merge with',choices,draft.merge,v=>{draft.merge=v;sync();});
		}
		const note=fields.createEl('small',{text:'Only the evidence will be added. The confirmed entry keeps its title, date and importance.'});
		const buttons=fields.createDiv({cls:'rd-actions'}), submit=buttons.createEl('button',{cls:'rd-primary',attr:{type:'submit'}});
		const remove=this.button(buttons,'Dismiss candidate',()=>{void this.run(()=>this.service.dismiss(c.id),()=>{this.draft=undefined;return 'Candidate dismissed. Your timeline was not changed.';});});
		const reset=this.button(buttons,'Reset edits',()=>{this.draft=undefined;this.render();});
		const sync=()=>{
			const dirty=(Object.keys(initial) as (keyof Draft)[]).some(k=>initial[k]!==draft[k]);
			const merge=!!draft.merge;
			for(const el of [title,date,cat,level])el.disabled=merge;
			note.hidden=!merge;submit.textContent=merge?'Merge evidence':'Confirm event';
			reset.hidden=!dirty;back.disabled=this.busy||dirty||i===0;next.disabled=this.busy||dirty||i===list.length-1;remove.disabled=this.busy||dirty;
		};
		sync();fields.addEventListener('input',sync);fields.addEventListener('change',sync);
		form.addEventListener('submit',e=>{e.preventDefault();if(this.busy || !form.isConnected)return;
			if(!draft.merge&&!draft.title.trim()){title.setCustomValidity('Enter an event title.');title.reportValidity();return;}
			if(!draft.merge&&!cleanDate(draft.date.trim())){date.setCustomValidity('Use a valid date in the past or present, or leave it blank.');date.reportValidity();return;}
			void this.run(()=>this.service.confirm(c.id,draft.merge ? undefined : { title:draft.title.trim(),date:draft.date.trim(),category:draft.category,importance:draft.importance }, draft.merge || undefined),()=>{
				this.draft=undefined;
				this.showDatedEvent(draft.merge || c.id);
				return draft.merge?'Evidence merged.':'Event added to your chronicle.';
			});
		});
		const evidence=grid.createEl('aside',{cls:'rd-detail',attr:{'aria-label':'Candidate evidence'}});this.heading(evidence,'Source evidence');this.evidence(evidence,c);
		if(this.suggest){
			const ai=evidence.createEl('details',{cls:'rd-ai'});ai.createEl('summary',{text:'Optional AI suggestion'});
			ai.open=this.requestDetails===c.id;
			ai.addEventListener('toggle',()=>{if(ai.isConnected && this.candidate===c.id)this.requestDetails=ai.open?c.id:'';});
			ai.createEl('small',{text:'Send only this candidate’s quoted passage to your configured model. Your full diary is not sent. A request may incur a charge. Review the suggested fields before confirming.'});
			this.button(ai,'Send excerpt for an AI suggestion',()=>{void this.suggestFields(c,draft);},'',this.aiBusy || !!draft.merge);
		}
	}
	private async suggestFields(c: DiaryCandidate,draft: Draft) {
		if(this.busy || this.aiBusy || !this.suggest || !this.root || this.candidate!==c.id) return;
		const req=++this.aiRequest, before=JSON.stringify(draft);this.aiBusy=true;this.message='Requesting a suggestion…';this.failed=false;this.render();
		try {
			const suggestion=await this.suggest(c);
			if(this.aiRequest!==req || this.mode!=='edit' || this.candidate!==c.id || this.draft!==draft || this.busy || JSON.stringify(draft)!==before) {
				if(this.aiRequest===req && this.message==='Requesting a suggestion…')this.message='Suggestion skipped because the review changed.'; return;
			}
			if(!suggestion || typeof suggestion.title!=='string' || !suggestion.title.trim() || suggestion.title.length>500 || !Object.prototype.hasOwnProperty.call(categories,suggestion.category)||!Object.prototype.hasOwnProperty.call(levels,suggestion.importance))throw new Error('The model returned invalid fields. Your draft was kept.');
			draft.title=suggestion.title.trim(); draft.category=suggestion.category; draft.importance=suggestion.importance;
			this.message='Suggestion ready. Check it against the original excerpt; nothing has been confirmed.';
		} catch(error) {
			if(this.aiRequest===req && this.mode==='edit' && this.candidate===c.id){this.failed=true;this.message=error instanceof Error?error.message:'No suggestion returned. Your draft was kept.';}
		} finally { if(this.aiRequest===req){this.aiBusy=false;this.render();} }
	}
}
