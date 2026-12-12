export interface StorySource { path: string; hash: string }
export interface StoryEvidence { path: string; quote: string }
export interface StoryQuest {
	id: string; title: string; action: string; acceptance: string; kind: 'main' | 'side';
	evidence?: StoryEvidence; completedAt: string | null; result: string;
}
export interface StoryChapter { id: string; title: string; narrative: string; quests: StoryQuest[] }
export interface StoryDraft {
	id: string; title: string; premise: string; hero: string; goal: string; style: string;
	sources: StorySource[]; chapters: StoryChapter[]; generatedAt: string;
}
export interface Mainline extends StoryDraft { revision: number; archived: boolean; createdAt: string; updatedAt: string }
export interface MainlineData { version: 1; revision: number; stories: Mainline[]; selectedId?: string }
export interface MainlinePersistence { read(): Promise<string | null>; update(fn: (raw: string | null) => string): Promise<void> }
const isTimestamp = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && Number.isFinite(Date.parse(value));

export function textField(value: unknown, label: string, max: number, empty = false): string {
	if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max) throw new Error(`${label} is invalid or too long.`);
	return value.trim();
}
export function currentChapter(story: StoryDraft): number {
	return story.chapters.findIndex(chapter => chapter.quests.some(quest => quest.kind === 'main' && !quest.completedAt));
}
export function chapterUnlocked(story: StoryDraft, index: number): boolean {
	return story.chapters.slice(0, index).every(chapter => chapter.quests.filter(quest => quest.kind === 'main').every(quest => !!quest.completedAt));
}
export function storyProgress(story: StoryDraft): { done: number; total: number; sideDone: number; sideTotal: number } {
	const quests = story.chapters.flatMap(chapter => chapter.quests), main = quests.filter(quest => quest.kind === 'main'), side = quests.filter(quest => quest.kind === 'side');
	return { done: main.filter(quest => quest.completedAt).length, total: main.length, sideDone: side.filter(quest => quest.completedAt).length, sideTotal: side.length };
}
export function validateStory(story: StoryDraft): void {
	textField(story.id, "Story ID", 100); textField(story.title, "Title", 80); textField(story.premise, "Story prologue", 2400);
	textField(story.hero, "Character", 80); textField(story.goal, "Goal", 1500); textField(story.style, "Style", 200);
	if (!isTimestamp(story.generatedAt) || !Array.isArray(story.sources) || story.sources.length > 3 || !Array.isArray(story.chapters) || !story.chapters.length || story.chapters.length > 5) throw new Error("Invalid story structure.");
	const paths = new Set<string>(), ids = new Set<string>();
	for (const source of story.sources) {
		textField(source.path, "Note path", 1000); textField(source.hash, "Note fingerprint", 100);
		if (paths.has(source.path)) throw new Error("Duplicate source."); paths.add(source.path);
	}
	let total = 0;
	story.chapters.forEach((chapter, index) => {
		textField(chapter.id, "Chapter ID", 100); textField(chapter.title, "Chapter title", 80); textField(chapter.narrative, "Chapter story", 1200);
		if (ids.has(chapter.id) || !Array.isArray(chapter.quests) || !chapter.quests.length || chapter.quests.length > 4 || !chapter.quests.some(quest => quest.kind === 'main')) throw new Error("Invalid chapter structure."); ids.add(chapter.id);
		for (const quest of chapter.quests) {
			textField(quest.id, "Quest ID", 100); textField(quest.title, "Quest title", 80); textField(quest.action, "Quest action", 1500); textField(quest.acceptance, "Completion criteria", 800); textField(quest.result, "Completion record", 2000, true);
			if (ids.has(quest.id) || !['main', 'side'].includes(quest.kind) || (quest.completedAt !== null && !isTimestamp(quest.completedAt))) throw new Error("Invalid quest structure."); ids.add(quest.id);
			if (quest.completedAt && !chapterUnlocked(story, index)) throw new Error("Later chapters cannot be completed before the preceding mainline.");
			if (quest.evidence) { if (!paths.has(quest.evidence.path)) throw new Error("Invalid quest source."); textField(quest.evidence.quote, "Source text", 500); }
		}
		total += chapter.quests.length;
	});
	if (total > 20) throw new Error("Each mainline can have at most 20 quests.");
}
export function decodeMainline(raw: string | null): MainlineData {
	if (raw === null) return { version: 1, revision: 0, stories: [] };
	try {
		const data = JSON.parse(raw) as MainlineData;
		if (!data || data.version !== 1 || !Number.isSafeInteger(data.revision) || data.revision < 0 || !Array.isArray(data.stories) || data.stories.length > 100) throw new Error();
		const ids = new Set<string>();
		for (const story of data.stories) {
			validateStory(story);
			if (ids.has(story.id) || !Number.isSafeInteger(story.revision) || story.revision < 1 || typeof story.archived !== 'boolean' || !isTimestamp(story.createdAt) || !isTimestamp(story.updatedAt)) throw new Error();
			ids.add(story.id);
		}
		if (data.selectedId !== undefined && !ids.has(data.selectedId)) throw new Error();
		return data;
	} catch { throw new Error("mainline.json is corrupted or version-incompatible. writing stopped to protect existing data."); }
}

export class MainlineStore {
	private pending: Promise<unknown> = Promise.resolve();
	constructor(private persistence: MainlinePersistence) {}
	async load(): Promise<MainlineData> { return decodeMainline(await this.persistence.read()); }
	add(draft: StoryDraft): Promise<MainlineData> {
		validateStory(draft);
		if (draft.chapters.some(chapter => chapter.quests.some(quest => quest.completedAt || quest.result))) return Promise.reject(new Error("New stories can only start from an incomplete state."));
		return this.change(data => {
			if (data.stories.some(story => story.id === draft.id)) { data.selectedId = draft.id; return; }
			if (data.stories.length >= 100) throw new Error("The limit of 100 mainlines has been reached.");
			const now = new Date().toISOString();
			data.stories.push({ ...structuredClone(draft), revision: 1, archived: false, createdAt: now, updatedAt: now }); data.selectedId = draft.id;
		});
	}
	select(id: string): Promise<MainlineData> { return this.change(data => { if (!data.stories.some(story => story.id === id)) throw new Error("The mainline no longer exists."); data.selectedId = id; }); }
	archive(story: Pick<Mainline, 'id' | 'revision'>, archived: boolean): Promise<MainlineData> {
		return this.change(data => { const current = this.latest(data, story); current.archived = archived; this.touch(current); });
	}
	complete(story: Pick<Mainline, 'id' | 'revision'>, questId: string, done: boolean, result = ''): Promise<MainlineData> {
		textField(result, "Completion record", 2000, true);
		return this.change(data => {
			const current = this.latest(data, story);
			if (current.archived) throw new Error("Please restore this mainline first.");
			const index = current.chapters.findIndex(chapter => chapter.quests.some(quest => quest.id === questId));
			if (index < 0) throw new Error("The quest no longer exists.");
			const quest = current.chapters[index]!.quests.find(task => task.id === questId)!;
			if (done && !chapterUnlocked(current, index)) throw new Error("Please complete the mainline quests of the preceding chapters first.");
			if (!done && quest.kind === 'main' && current.chapters.slice(index + 1).some(chapter => chapter.quests.some(task => task.completedAt))) throw new Error("Please undo completed quests in later chapters first.");
			quest.completedAt = done ? new Date().toISOString() : null; quest.result = done ? result.trim() : ''; this.touch(current);
		});
	}
	private latest(data: MainlineData, previous: Pick<Mainline, 'id' | 'revision'>): Mainline {
		const story = data.stories.find(entry => entry.id === previous.id);
		if (!story || story.revision !== previous.revision) throw new Error("The mainline has been updated. please refresh and try again.");
		return story;
	}
	private touch(story: Mainline): void { story.revision++; story.updatedAt = new Date().toISOString(); }
	private change(fn: (data: MainlineData) => void): Promise<MainlineData> {
		const operation = this.pending.catch(() => {}).then(async () => {
			let saved: MainlineData | undefined;
			await this.persistence.update(raw => { const data = decodeMainline(raw); fn(data); data.revision++; decodeMainline(JSON.stringify(data)); saved = data; return JSON.stringify(data, null, 2); });
			if (!saved) throw new Error("Mainline save incomplete."); return saved;
		});
		this.pending = operation; return operation;
	}
}
