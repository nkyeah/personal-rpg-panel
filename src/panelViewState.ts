export type PanelPage = 'technologies' | 'equipment' | 'mainline' | 'wealth';
export type PanelMode = 'view' | 'edit';
export type TechnologyGraphView = 'sphere' | '2d';

export interface ScrollPosition { top: number; left: number }
export interface TechnologyViewState {
	breadcrumb: string[];
	selectedId: string | null;
	revealedId: string | null;
	search: string;
	typeFilter: string;
	offsetX: number;
	offsetY: number;
	scale: number;
	layoutPaused?: boolean;
	graphView?: TechnologyGraphView;
	relation?: { source: string; target: string; type: string };
	details: Record<string, ScrollPosition>;
}
export interface PanelViewState {
	version: 1;
	dataFolder: string;
	activePage: PanelPage;
	mode?: PanelMode;
	technology?: TechnologyViewState;
	modules: Partial<Record<Exclude<PanelPage, 'technologies'> | 'diary', unknown>>;
	scroll: Partial<Record<PanelPage, ScrollPosition>>;
}

export function scrollPosition(value: unknown): ScrollPosition {
	const position = value as Partial<ScrollPosition> | null;
	return {
		top: typeof position?.top === 'number' && Number.isFinite(position.top) ? Math.max(0, position.top) : 0,
		left: typeof position?.left === 'number' && Number.isFinite(position.left) ? Math.max(0, position.left) : 0,
	};
}

export function normalizePanelViewState(value?: unknown): PanelViewState {
	const raw = value as Partial<PanelViewState> | null;
	const state: PanelViewState = { version: 1, dataFolder: '', activePage: 'technologies', modules: {}, scroll: {} };
	if (!raw || raw.version !== 1) return state;
	state.dataFolder = typeof raw.dataFolder === 'string' ? raw.dataFolder : '';
	if (['technologies', 'equipment', 'mainline', 'wealth'].includes(raw.activePage ?? '')) state.activePage = raw.activePage!;
	if (raw.mode === 'view' || raw.mode === 'edit') state.mode = raw.mode;
	for (const page of ['technologies', 'equipment', 'mainline', 'wealth'] as const) {
		if (raw.scroll?.[page]) state.scroll[page] = scrollPosition(raw.scroll[page]);
	}
	for (const page of ['equipment', 'mainline', 'diary', 'wealth'] as const) {
		if (raw.modules?.[page] && typeof raw.modules[page] === 'object') state.modules[page] = raw.modules[page];
	}
	const technology = raw.technology;
	if (technology && typeof technology === 'object') {
		const finite = (number: unknown, fallback: number) => typeof number === 'number' && Number.isFinite(number) ? number : fallback;
		state.technology = {
			breadcrumb: Array.isArray(technology.breadcrumb) ? technology.breadcrumb.filter(id => typeof id === 'string') : [],
			selectedId: typeof technology.selectedId === 'string' ? technology.selectedId : null,
			revealedId: typeof technology.revealedId === 'string' ? technology.revealedId : null,
			search: typeof technology.search === 'string' ? technology.search : '',
			typeFilter: typeof technology.typeFilter === 'string' ? technology.typeFilter : 'overview',
			offsetX: finite(technology.offsetX, 0), offsetY: finite(technology.offsetY, 0),
			scale: Math.max(0.12, Math.min(2.1, finite(technology.scale, 0.82))),
			details: {},
		};
		if (typeof technology.layoutPaused === 'boolean') state.technology.layoutPaused = technology.layoutPaused;
		if (technology.graphView === 'sphere' || technology.graphView === '2d') state.technology.graphView = technology.graphView;
		const relation = technology.relation;
		if (relation && typeof relation.source === 'string' && typeof relation.target === 'string' && typeof relation.type === 'string') {
			state.technology.relation = { source: relation.source, target: relation.target, type: relation.type };
		}
		for (const selector of ['.rpg-tech-detail', '.rpg-topic-supports', '.rpg-topic-sources']) {
			if (technology.details?.[selector]) state.technology.details[selector] = scrollPosition(technology.details[selector]);
		}
	}
	return state;
}
