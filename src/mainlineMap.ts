import { chapterUnlocked, currentChapter } from './mainline';
import type { StoryDraft } from './mainline';

/** A directed backbone of chapter milestones, with visible quest branches. */
export function renderMainlineMap(root: HTMLElement, story: StoryDraft, selected: string, choose: (id: string) => void, preview = false): void {
	root.createEl('p', { cls: 'rpg-story-map-help', text: 'Follow the chapter nodes and select a quest for its action and completion criteria. Solid lines mark main quests and dashed lines mark side quests.' });
	const viewport = root.createDiv({ cls: 'rpg-story-viewport', attr: { role: 'region', 'aria-label': "Main and side quest roadmap", tabindex: '0' } });
	const surface = viewport.createDiv({ cls: 'rpg-story-surface' });
	const height = story.chapters.length * 280 + 80;
	surface.style.height = `${height}px`;
	const svg = root.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.classList.add('rpg-story-wires'); svg.setAttribute('viewBox', `0 0 810 ${height}`); svg.setAttribute('aria-hidden', 'true'); surface.appendChild(svg);
	const active = currentChapter(story);
	const wire = (path: string, cls: string) => { const el = root.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path'); el.setAttribute('d', path); el.setAttribute('class', cls); svg.appendChild(el); };
	const node = (id: string, title: string, label: string, x: number, y: number, cls: string) => {
		const button = surface.createEl('button', { cls: `rpg-story-node ${cls}`, attr: { type: 'button', 'aria-label': `${label}: ${title}`, 'aria-pressed': String(selected === id), 'data-story-node': id } });
		button.style.left = `${x}px`; button.style.top = `${y}px`;
		button.createEl('small', { text: label }); button.createEl('strong', { text: title });
		button.addEventListener('click', () => choose(id));
	};
	story.chapters.forEach((chapter, index) => {
		const y = 120 + index * 280, unlocked = chapterUnlocked(story, index);
		const done = chapter.quests.filter(quest => quest.kind === 'main').every(quest => quest.completedAt);
		if (index) wire(`M 145 ${y - 235} L 145 ${y - 45}`, unlocked ? 'is-route is-open' : 'is-route');
		node(chapter.id, chapter.title, `Chapter ${index + 1} · ${preview ? "Not started" : done ? "Completed" : index === active ? "Current chapter" : unlocked ? "Reviewable" : "Locked"}`, 145, y, `is-chapter ${done ? 'is-done' : ''} ${!preview && index === active ? 'is-current' : ''} ${!preview && !unlocked ? 'is-locked' : ''}`);
		chapter.quests.forEach((quest, questIndex) => {
			const x = questIndex % 2 === 0 ? 420 : 675, qy = y - 64 + Math.floor(questIndex / 2) * 128;
			wire(`M 240 ${y} C ${280 + questIndex * 15} ${y}, ${x - 122} ${qy}, ${x - 101} ${qy}`, `${quest.kind === 'side' ? 'is-side' : 'is-main'} ${quest.completedAt ? 'is-done' : ''}`);
			node(quest.id, quest.title, `${quest.kind === 'main' ? "Main quests" : "Optional side quests"}${quest.completedAt ? " · Completed" : ''}`, x, qy, `is-quest ${quest.kind === 'side' ? 'is-side' : ''} ${quest.completedAt ? 'is-done' : ''} ${!preview && !unlocked ? 'is-locked' : ''}`);
		});
	});
}
