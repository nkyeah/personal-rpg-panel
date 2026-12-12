import { chapterUnlocked, currentChapter, storyProgress, validateStory } from './mainline';
import type { Mainline, MainlineData, StoryDraft, StoryQuest } from './mainline';
import type { StoryInput } from './mainlineAi';
import type { MainlineService } from './mainlineService';
import { renderMainlineMap } from './mainlineMap';

interface MainlineMapPosition {
	storyId: string; generatedAt: string; left: number; top: number;
	prologueOpen: boolean; prologueLeft: number; prologueTop: number;
	detailNode: string; detailLeft: number; detailTop: number;
}
interface MainlineResultNote { storyId: string; generatedAt: string; questId: string; text: string }
export interface MainlineViewState {
	version: 1; showArchived: boolean; formOpen: boolean;
	selectedStoryId: string; selectedStoryGeneratedAt: string; selectedNode: string;
	input: StoryInput; pathsText: string;
	resultNotes: MainlineResultNote[]; mapPositions: MainlineMapPosition[];
	draft?: StoryDraft; draftFolder?: string;
}

function stateRecord(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function stateText(value: unknown, max: number, fallback = ''): string {
	return typeof value === 'string' ? value.slice(0, max) : fallback;
}
function scrollOffset(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? Math.min(10_000_000, Math.max(0, value)) : 0;
}
function resultNoteKey(storyId: string, generatedAt: string, questId: string): string {
	return JSON.stringify([storyId, generatedAt, questId]);
}

export class MainlineView {
	private root: HTMLElement | null = null;
	private mode: 'view' | 'edit' = 'view';
	private data: MainlineData = { version: 1, revision: 0, stories: [] };
	private loaded = false;
	private busy = false;
	private message = '';
	private error = false;
	private formOpen = false;
	private showArchived = false;
	private selectedStoryId = '';
	private selectedStoryGeneratedAt = '';
	private selectedNode = '';
	private draft?: StoryDraft;
	private draftFolder = '';
	private input: StoryInput;
	private pathsText = '';
	private resultNotes = new Map<string, MainlineResultNote>();
	private mapPositions = new Map<string, MainlineMapPosition>();
	private refreshPending = false;
	private positionObserver?: ResizeObserver;
	constructor(private service: MainlineService) { this.input = service.newStoryInput(); }
	getViewState(): MainlineViewState {
		this.capturePosition();
		return {
			version: 1, showArchived: this.showArchived, formOpen: this.formOpen,
			selectedStoryId: this.selectedStoryId, selectedStoryGeneratedAt: this.selectedStoryGeneratedAt, selectedNode: this.selectedNode,
			input: { ...this.input, paths: [...this.input.paths] }, pathsText: this.pathsText,
			resultNotes: [...this.resultNotes.values()].map(note => ({ ...note })),
			mapPositions: [...this.mapPositions.values()].map(position => ({ ...position })),
			...(this.draft ? { draft: structuredClone(this.draft), draftFolder: this.draftFolder } : {}),
		};
	}
	restoreViewState(value: unknown): void {
		const state = stateRecord(value); if (!state || state.version !== 1) return;
		this.showArchived = state.showArchived === true; this.formOpen = state.formOpen === true;
		this.selectedStoryId = stateText(state.selectedStoryId, 100);
		this.selectedStoryGeneratedAt = stateText(state.selectedStoryGeneratedAt, 100);
		this.selectedNode = stateText(state.selectedNode, 100);
		const input = stateRecord(state.input);
		if (input) this.input = {
			goal: stateText(input.goal, 1500, this.input.goal), hero: stateText(input.hero, 40, this.input.hero),
			style: stateText(input.style, 200, this.input.style),
			paths: Array.isArray(input.paths) ? input.paths.filter((path): path is string => typeof path === 'string').slice(0, 3).map(path => path.slice(0, 1000)) : [],
		};
		this.pathsText = stateText(state.pathsText, 3000);
		this.resultNotes.clear();
		for (const value of Array.isArray(state.resultNotes) ? state.resultNotes.slice(0, 2000) : []) {
			const entry = stateRecord(value); if (!entry) continue;
			const note = { storyId: stateText(entry.storyId, 100), generatedAt: stateText(entry.generatedAt, 100), questId: stateText(entry.questId, 100), text: stateText(entry.text, 2000) };
			if (note.storyId && note.generatedAt && note.questId) this.resultNotes.set(resultNoteKey(note.storyId, note.generatedAt, note.questId), note);
		}
		this.mapPositions.clear();
		for (const value of Array.isArray(state.mapPositions) ? state.mapPositions.slice(0, 101) : []) {
			const entry = stateRecord(value); if (!entry) continue;
			const position: MainlineMapPosition = {
				storyId: stateText(entry.storyId, 100), generatedAt: stateText(entry.generatedAt, 100),
				left: scrollOffset(entry.left), top: scrollOffset(entry.top), prologueOpen: entry.prologueOpen === true,
				prologueLeft: scrollOffset(entry.prologueLeft), prologueTop: scrollOffset(entry.prologueTop),
				detailNode: stateText(entry.detailNode, 100), detailLeft: scrollOffset(entry.detailLeft), detailTop: scrollOffset(entry.detailTop),
			};
			if (position.storyId && position.generatedAt) this.mapPositions.set(position.storyId, position);
		}
		this.draft = undefined; this.draftFolder = '';
		if (stateRecord(state.draft) && typeof state.draftFolder === 'string' && state.draftFolder.length <= 1000 && state.draftFolder.trim()) {
			try {
				const draft = state.draft as StoryDraft;
				if (typeof draft.generatedAt !== 'string' || draft.generatedAt.length > 100) throw new Error('Invalid draft timestamp.');
				validateStory(draft);
				if (draft.chapters.some(chapter => chapter.quests.some(quest => quest.completedAt || quest.result))) throw new Error('A pending draft must remain incomplete.');
				this.draft = {
					id: draft.id, title: draft.title, premise: draft.premise, hero: draft.hero, goal: draft.goal, style: draft.style, generatedAt: draft.generatedAt,
					sources: draft.sources.map(source => ({ path: source.path, hash: source.hash })),
					chapters: draft.chapters.map(chapter => ({ id: chapter.id, title: chapter.title, narrative: chapter.narrative,
						quests: chapter.quests.map(quest => ({ id: quest.id, title: quest.title, action: quest.action, acceptance: quest.acceptance, kind: quest.kind,
							completedAt: null, result: '', ...(quest.evidence ? { evidence: { path: quest.evidence.path, quote: quest.evidence.quote } } : {}),
						})),
					})),
				};
				this.draftFolder = state.draftFolder;
			} catch { /* Invalid persisted drafts are excluded from the preview. */ }
		}
		if (this.loaded) this.reconcileState();
		this.render(false);
	}
	setMode(mode: 'view' | 'edit'): void {
		if (mode === this.mode) return;
		this.mode = mode;
		this.render();
	}
	mount(root: HTMLElement): void {
		this.root = root; this.render(); void this.refresh();
	}
	unmount(): void { this.capturePosition(); this.positionObserver?.disconnect(); this.positionObserver = undefined; this.root = null; this.refreshPending = false; }
	async refresh(): Promise<void> {
		if (this.busy) { this.refreshPending = true; return; }
		this.refreshPending = false;
		await this.run(async () => {
			const folder = this.service.folder, data = await this.service.store.load();
			if (folder !== this.service.folder) { this.refreshPending = true; return; }
			this.data = data; this.loaded = true; this.reconcileState();
		});
	}
	private position(story: StoryDraft): MainlineMapPosition {
		let position = this.mapPositions.get(story.id);
		if (position?.generatedAt !== story.generatedAt) {
			position = { storyId: story.id, generatedAt: story.generatedAt, left: 0, top: 0, prologueOpen: false, prologueLeft: 0, prologueTop: 0, detailNode: '', detailLeft: 0, detailTop: 0 };
			this.mapPositions.set(story.id, position);
		}
		return position;
	}
	private capturePosition(): void {
		const viewport = this.root?.querySelector<HTMLElement>('.rpg-story-viewport');
		if (!viewport?.dataset.storyId || !viewport.getClientRects().length) return;
		const story = this.draft?.id === viewport.dataset.storyId ? this.draft : this.data.stories.find(story => story.id === viewport.dataset.storyId);
		if (!story || story.generatedAt !== viewport.dataset.generatedAt) return;
		const position = this.position(story);
		position.left = scrollOffset(viewport.scrollLeft); position.top = scrollOffset(viewport.scrollTop);
		const prologue = this.root?.querySelector<HTMLDetailsElement>('.rpg-story-prologue');
		if (prologue) { position.prologueOpen = prologue.open; position.prologueLeft = scrollOffset(prologue.scrollLeft); position.prologueTop = scrollOffset(prologue.scrollTop); }
		const detail = this.root?.querySelector<HTMLElement>('.rpg-story-detail');
		if (detail) { position.detailNode = detail.dataset.nodeId ?? ''; position.detailLeft = scrollOffset(detail.scrollLeft); position.detailTop = scrollOffset(detail.scrollTop); }
	}
	private restorePosition(viewport: HTMLElement, prologue: HTMLDetailsElement, detail: HTMLElement, position: MainlineMapPosition): void {
		const apply = () => {
			if (!viewport.getClientRects().length) return false;
			viewport.scrollLeft = position.left; viewport.scrollTop = position.top;
			prologue.scrollLeft = position.prologueLeft; prologue.scrollTop = position.prologueTop;
			detail.scrollLeft = position.detailNode === this.selectedNode ? position.detailLeft : 0;
			detail.scrollTop = position.detailNode === this.selectedNode ? position.detailTop : 0;
			return true;
		};
		if (!apply() && typeof ResizeObserver !== 'undefined') {
			this.positionObserver = new ResizeObserver(() => { if (apply()) { this.positionObserver?.disconnect(); this.positionObserver = undefined; } });
			this.positionObserver.observe(viewport);
		}
	}
	private reconcileState(): void {
		if (this.draft && this.data.stories.some(story => story.id === this.draft!.id)) { this.draft = undefined; this.draftFolder = ''; }
		const stories: StoryDraft[] = this.draft ? [...this.data.stories, this.draft] : this.data.stories;
		const byId = new Map(stories.map(story => [story.id, story]));
		for (const [id, position] of this.mapPositions) if (byId.get(id)?.generatedAt !== position.generatedAt) this.mapPositions.delete(id);
		for (const [key, note] of this.resultNotes) {
			const story = byId.get(note.storyId);
			if (story?.generatedAt !== note.generatedAt || !story.chapters.some(chapter => chapter.quests.some(quest => quest.id === note.questId))) this.resultNotes.delete(key);
		}
	}
	private async run(action: () => Promise<void>): Promise<void> {
		if (this.busy) return;
		this.busy = true; this.error = false; this.message = ''; this.render();
		try { await action(); }
		catch (error) { this.error = true; this.message = error instanceof Error ? error.message : "Main quest action failed. Please try again."; }
		finally { this.busy = false; this.render(); if (this.refreshPending && this.root) { this.refreshPending = false; await this.refresh(); } }
	}
	private button(root: HTMLElement, text: string, action: () => void, disabled = false): HTMLButtonElement {
		const button = root.createEl('button', { text, attr: { type: 'button' } }); button.disabled = this.busy || disabled; button.addEventListener('click', action); return button;
	}
	private render(capture = true): void {
		const root = this.root; if (!root) return;
		if (capture) this.capturePosition();
		this.positionObserver?.disconnect(); this.positionObserver = undefined;
		root.empty(); root.addClass('rpg-mainline');
		const editing = this.mode === 'edit';
		const tools = root.createDiv({ cls: 'rpg-story-toolbar' });
		if (editing) {
			this.button(tools, "+ Weave new main quest", () => { this.formOpen = !this.formOpen; this.render(); }, !this.loaded);
			this.button(tools, "Refresh main quests", () => { void this.refresh(); });
		}
		this.button(tools, this.showArchived ? "View in progress" : "View archived", () => { this.showArchived = !this.showArchived; this.render(); });
		if (this.message || this.busy) {
			root.createDiv({ cls: `rpg-story-status ${this.error ? 'is-error' : ''}`, text: this.message || 'Loading main quests…', attr: { role: 'status', 'aria-live': 'polite' } });
		}
		if (editing && this.formOpen) this.renderForm(root);
		const stories = this.data.stories.filter(story => story.archived === this.showArchived);
		const activeStory = stories.find(entry => entry.id === this.selectedStoryId && entry.generatedAt === this.selectedStoryGeneratedAt) ?? stories.find(entry => entry.id === this.data.selectedId) ?? stories[0];
		if (stories.length) {
			const nav = root.createDiv({ cls: 'rpg-story-tabs', attr: { role: 'group', 'aria-label': "Select main quest" } });
			for (const story of stories) {
				const button = this.button(nav, story.title, () => { void this.run(async () => { this.data = await this.service.store.select(story.id); this.selectedStoryId = story.id; this.selectedStoryGeneratedAt = story.generatedAt; this.selectedNode = ''; }); });
				button.setAttribute('aria-pressed', String(story.id === (this.draft ? this.data.selectedId : activeStory?.id)));
			}
		}
		if (this.draft && editing) this.renderDraft(root);
		else if (this.draft) this.renderStory(root, this.draft, true);
		else {
			if (activeStory) this.renderStory(root, activeStory);
			else {
				const empty = root.createDiv({ cls: 'rpg-story-empty' });
				empty.createSpan({ cls: 'rpg-kicker', text: "PROLOGUE / Unwritten chapter" }); empty.createEl('h3', { text: this.showArchived ? "No archived story yet" : "The next story starts with a goal" });
				if (editing) this.button(empty, "Set goal and character", () => { this.formOpen = true; this.render(); }, !this.loaded);
			}
		}
	}
	private renderForm(root: HTMLElement): void {
		const form = root.createEl('form', { cls: 'rpg-story-form' }); form.createEl('h3', { text: "Story starting point" });
		const fields = form.createDiv({ cls: 'rpg-story-fields' });
		const input = (title: string, value: string, max: number, change: (text: string) => void, multiline = false) => {
			const label = fields.createEl('label', { cls: multiline ? 'is-wide' : '' }); label.createSpan({ text: title });
			const field = label.createEl(multiline ? 'textarea' : 'input', { attr: { 'aria-label': title, maxlength: String(max) } }); field.value = value; field.disabled = this.busy;
			field.addEventListener('input', () => change(field.value)); return field;
		};
		const goal = input("Real-world goal", this.input.goal, 1500, value => { this.input.goal = value; }, true); goal.required = true; goal.placeholder = "For example: finish a first draft of a paper on image segmentation and organize reproducible experiments.";
		input("Character name", this.input.hero, 40, value => { this.input.hero = value; });
		input("Story style", this.input.style, 200, value => { this.input.style = value; }).required = true;
		const paths = input("Reference note paths (optional, one per line, up to 3)", this.pathsText, 3000, value => { this.pathsText = value; }, true); paths.placeholder = "Research/Project plan.md\nResearch/This week's experiments.md";
		const picker = form.createEl('select', { attr: { 'aria-label': "Select reference notes" } }); picker.disabled = this.busy;
		picker.createEl('option', { value: '', text: "Select a note to add as reference…" });
		try { for (const path of this.service.notes()) picker.createEl('option', { value: path, text: path }); } catch { /* Generation validates the configured folder before sending. */ }
		picker.addEventListener('change', () => { if (!picker.value) return; const selected = [...new Set([...this.pathsText.split(/\r?\n/).filter(Boolean), picker.value])]; this.pathsText = selected.join('\n'); paths.value = this.pathsText; picker.value = ''; });
		form.createEl('small', { text: "Only the goal, character, style, and selected note bodies are sent to the configured text model. Up to 12,000 characters per note, 24,000 total. API fees may apply. Preview first, then start." });
		const controls = form.createDiv({ cls: 'rpg-story-toolbar' });
		const submit = controls.createEl('button', { text: this.busy ? "Weaving…" : "Generate story draft (calls model)", attr: { type: 'submit' } }); submit.disabled = this.busy || this.service.busy || !!this.draft;
		this.button(controls, "Collapse settings", () => { this.formOpen = false; this.render(); });
		if (this.draft) form.createEl('small', { text: "A draft is already awaiting confirmation. Start or discard it first." });
		form.addEventListener('submit', event => {
			event.preventDefault(); if (this.busy || this.draft) return;
			const input = { ...this.input, paths: this.pathsText.split(/\r?\n/).map(path => path.trim()).filter(Boolean) };
			void this.run(async () => {
				const folder = this.service.folder; this.message = "AI is weaving the story. Preview when it's done…";
				this.draft = await this.service.generate(input); this.draftFolder = folder; this.selectedNode = ''; this.formOpen = false; this.message = "Draft generated. Review the story and quests, then decide whether to start.";
			});
		});
	}
	private renderDraft(root: HTMLElement): void {
		const draft = this.draft!;
		const review = root.createDiv({ cls: 'rpg-story-review' }); review.createEl('strong', { text: "Draft preview · not yet started" }); review.createEl('p', { text: "Review the real-world actions and completion criteria in each node. Once confirmed, all quests start as incomplete." });
		this.button(review, "Start this main story", () => { void this.run(async () => {
			if (this.service.folder !== this.draftFolder) throw new Error("The data directory has changed. Restore the original directory before saving the draft.");
			this.data = await this.service.store.add(draft); this.draft = undefined; this.showArchived = false; this.message = "Main story started. Complete the main quests of the current chapter first.";
		}); });
		this.button(review, "Discard draft and reconfigure", () => { this.draft = undefined; this.formOpen = true; this.selectedNode = ''; this.render(); });
		this.renderStory(root, draft, true);
	}
	private renderStory(root: HTMLElement, story: StoryDraft, preview = false): void {
		if (this.selectedStoryId !== story.id || this.selectedStoryGeneratedAt !== story.generatedAt) this.selectedNode = '';
		this.selectedStoryId = story.id; this.selectedStoryGeneratedAt = story.generatedAt;
		const position = this.position(story);
		const progress = storyProgress(story), current = currentChapter(story);
		const header = root.createDiv({ cls: 'rpg-story-intro' });
		header.createSpan({ cls: 'rpg-kicker', text: preview ? "DRAFT / Not yet begun" : current < 0 ? "EPILOGUE / Main story complete" : `CHAPTER ${current + 1} / Adventure in progress` });
		header.createEl('h3', { text: story.title }); header.createEl('p', { cls: 'rpg-story-goal', text: `${story.hero}'s goal: ${story.goal}` });
		const prologue = header.createEl('details', { cls: 'rpg-story-prologue' });
		prologue.open = position.prologueOpen;
		prologue.createEl('summary', { text: `Prologue · ${story.premise.slice(0, 64)}${story.premise.length > 64 ? '…' : ''}` });
		prologue.createEl('p', { cls: 'rpg-story-premise', text: story.premise });
		prologue.scrollLeft = position.prologueLeft; prologue.scrollTop = position.prologueTop;
		const summary = header.createDiv({ cls: 'rpg-story-progress' }); summary.createSpan({ text: `Main ${progress.done} / ${progress.total} · Side ${progress.sideDone} / ${progress.sideTotal}` });
		summary.createEl('progress', { attr: { max: String(progress.total), value: String(progress.done), 'aria-label': "Main quest progress" } });
		if (!preview && this.mode === 'edit') {
			const saved = story as Mainline;
			this.button(header, saved.archived ? "Resume main story" : "Archive main story", () => { void this.run(async () => { this.data = await this.service.store.archive(saved, !saved.archived); this.showArchived = !saved.archived; }); });
		}
		const layout = root.createDiv({ cls: 'rpg-story-layout' }), map = layout.createDiv({ cls: 'rpg-story-map' });
		if (!story.chapters.some(chapter => chapter.id === this.selectedNode || chapter.quests.some(quest => quest.id === this.selectedNode))) this.selectedNode = story.chapters[Math.max(0, current)]!.id;
		const detail = layout.createEl('aside', { cls: 'rpg-story-detail', attr: { 'aria-label': "Story node details" } });
		const show = () => {
			detail.empty(); this.renderDetail(detail, story, preview);
			detail.scrollLeft = position.detailNode === this.selectedNode ? position.detailLeft : 0;
			detail.scrollTop = position.detailNode === this.selectedNode ? position.detailTop : 0;
			for (const node of Array.from(map.querySelectorAll<HTMLElement>('[data-story-node]'))) node.setAttribute('aria-pressed', String(node.dataset.storyNode === this.selectedNode));
		};
		renderMainlineMap(map, story, this.selectedNode, id => { this.capturePosition(); this.selectedNode = id; show(); }, preview); show();
		const viewport = map.querySelector<HTMLElement>('.rpg-story-viewport')!; viewport.dataset.storyId = story.id; viewport.dataset.generatedAt = story.generatedAt;
		this.restorePosition(viewport, prologue, detail, position);
		const sources = root.createDiv({ cls: 'rpg-story-sources' }); sources.createEl('small', { text: story.sources.length ? "Notes referenced during generation" : "Generated from the goal only this time. no notes were sent." });
		for (const source of story.sources) this.button(sources, source.path, () => { void this.run(() => this.service.openNote(source.path)); });
	}
	private renderDetail(root: HTMLElement, story: StoryDraft, preview: boolean): void {
		root.dataset.nodeId = this.selectedNode;
		const index = story.chapters.findIndex(chapter => chapter.id === this.selectedNode || chapter.quests.some(quest => quest.id === this.selectedNode)), chapter = story.chapters[index]!;
		const unlocked = chapterUnlocked(story, index), quest = chapter.quests.find(task => task.id === this.selectedNode);
		root.createSpan({ cls: 'rpg-kicker', text: quest ? quest.kind === 'main' ? "MAIN QUEST / Main quest" : "SIDE QUEST / Optional side quest" : `CHAPTER ${index + 1} / Chapter story` });
		root.createEl('h3', { text: quest?.title ?? chapter.title });
		root.createEl('p', { cls: 'rpg-story-narrative', text: chapter.narrative });
		if (!quest) {
			root.createEl('h4', { text: "Chapter actions" });
			for (const task of chapter.quests) this.button(root, `${task.completedAt ? '✓ ' : ''}${task.kind === 'side' ? "Side · " : "Main · "}${task.title}`, () => { this.capturePosition(); this.selectedNode = task.id; root.empty(); this.renderDetail(root, story, preview); root.scrollLeft = 0; root.scrollTop = 0; this.root?.querySelectorAll<HTMLElement>('[data-story-node]').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.storyNode === this.selectedNode))); });
		} else this.renderQuest(root, story, quest, preview, unlocked);
		if (!preview && !unlocked) root.createEl('p', { cls: 'rpg-story-locked', text: "Unlocks after completing the main quests of the preceding chapter. Side quests do not affect later chapters." });
	}
	private renderQuest(root: HTMLElement, story: StoryDraft, quest: StoryQuest, preview: boolean, unlocked: boolean): void {
		root.createEl('h4', { text: "Real-world action" }); root.createEl('p', { text: quest.action });
		root.createEl('h4', { text: "Completion criteria" }); root.createEl('p', { text: quest.acceptance });
		if (quest.evidence) { root.createEl('blockquote', { text: quest.evidence.quote }); this.button(root, `Source: ${quest.evidence.path}`, () => { void this.run(() => this.service.openNote(quest.evidence!.path)); }); }
		if (preview) { root.createEl('small', { text: "You can record completion after confirming the main story start." }); return; }
		const saved = story as Mainline;
		if (quest.completedAt) {
			root.createEl('p', { cls: 'rpg-story-completed', text: "Completed · " + quest.completedAt.slice(0, 10) });
			if (quest.result) root.createEl('blockquote', { text: quest.result });
			if (this.mode === 'edit') this.button(root, "Undo completion", () => { void this.run(async () => { this.data = await this.service.store.complete(saved, quest.id, false); }); }, saved.archived);
		} else if (this.mode === 'edit') {
			const key = resultNoteKey(story.id, story.generatedAt, quest.id);
			const notes = root.createEl('textarea', { attr: { 'aria-label': "Completion record (optional)", maxlength: '2000', placeholder: "Record outputs, experiment results, or related notes as an archive for this part of the story." } }); notes.value = this.resultNotes.get(key)?.text ?? ''; notes.disabled = this.busy || saved.archived || !unlocked;
			notes.addEventListener('input', () => this.resultNotes.set(key, { storyId: story.id, generatedAt: story.generatedAt, questId: quest.id, text: notes.value }));
			this.button(root, "Confirm task completion", () => { void this.run(async () => { this.data = await this.service.store.complete(saved, quest.id, true, this.resultNotes.get(key)?.text ?? ''); this.resultNotes.delete(key); this.message = "Action recorded, story progress saved."; }); }, !unlocked || saved.archived);
		}
	}
}
