import { isHierarchyEdge, wouldCreateCycle } from './technologyGraph';
import type { TechnologyConcept, TechnologyGraphData, TechnologyEdge } from './technologyGraph';

/** Child -> parent edges define navigation. Associations never define depth. */
export class GraphNavigation {
	readonly byId: Map<string, TechnologyConcept>;
	readonly children = new Map<string, string[]>();
	readonly parents = new Map<string, string[]>();
	readonly roots: string[];
	readonly unclassifiedId: string | null;
	readonly rejectedEdges: TechnologyEdge[] = [];

	constructor(graph: TechnologyGraphData) {
		this.byId = new Map(graph.concepts.map(c => [c.id, c]));
		const accepted: TechnologyEdge[] = [];
		for (const edge of graph.edges) {
			if (!isHierarchyEdge(edge)) continue;
			if (!this.byId.has(edge.source) || !this.byId.has(edge.target) || wouldCreateCycle(accepted, edge)) {
				this.rejectedEdges.push(edge); continue;
			}
			accepted.push(edge);
			const children = this.children.get(edge.target) ?? [];
			if (!children.includes(edge.source)) children.push(edge.source);
			this.children.set(edge.target, children);
			const parents = this.parents.get(edge.source) ?? [];
			if (!parents.includes(edge.target)) parents.push(edge.target);
			this.parents.set(edge.source, parents);
		}
		this.roots = graph.concepts.filter(c => !this.parents.has(c.id)).map(c => c.id);
		const unclassified = this.roots.filter(id => this.byId.get(id)?.type !== 'domain' && !this.children.has(id));
		this.unclassifiedId = null;
		if (unclassified.length) {
			let id = '__rpg_unclassified__';
			while (this.byId.has(id)) id += '_';
			this.unclassifiedId = id;
			this.byId.set(id, { id, name: 'Unclassified', type: 'collection', aliases: [], documentCount: 0,
				evidenceCount: 0, proficiencyScore: 0, lastSeenAt: '', displayTier: 'core' });
			this.children.set(id, unclassified);
			for (const child of unclassified) this.parents.set(child, [id]);
			const hidden = new Set(unclassified);
			this.roots = this.roots.filter(root => !hidden.has(root)).concat(id);
		}
	}

	level(parent: string | null): string[] { return parent === null ? this.roots : this.children.get(parent) ?? []; }

	validPath(path: string[]): string[] {
		const result: string[] = [];
		for (const id of path) {
			if (!this.level(result[result.length - 1] ?? null).includes(id)) break;
			result.push(id);
		}
		return result;
	}

	search(query: string): TechnologyConcept[] {
		const key = searchKey(query);
		if (!key) return [];
		return [...this.byId.values()].map(concept => {
			const canonical = searchKey(concept.name);
			const aliases = concept.aliases.map(searchKey);
			const names = [canonical, ...aliases];
			let score = 4;
			if (canonical === key) score = 0;
			else if (aliases.includes(key)) score = 1;
			else if (names.some(name => name.startsWith(key))) score = 2;
			else if (names.some(name => name.includes(key))) score = 3;
			return { concept, score };
		}).filter(match => match.score < 4)
			.sort((a, b) => a.score - b.score || a.concept.name.localeCompare(b.concept.name))
			.map(match => match.concept);
	}

	/** Prefer the deepest reachable part of the current route, then a shortest root path. */
	pathTo(id: string, context: string[] = []): string[] {
		if (!this.byId.has(id)) return [];
		const preferred = this.validPath(context);
		const ancestors = new Map(preferred.map((ancestor, index) => [ancestor, index]));
		const queue = [id], next = new Map<string, string | null>([[id, null]]);
		let anchor: string | undefined;
		let depth = -1;
		let fallback: string | undefined;
		for (let index = 0; index < queue.length; index++) {
			const current = queue[index]!;
			const currentDepth = ancestors.get(current);
			if (currentDepth !== undefined && currentDepth > depth) { anchor = current; depth = currentDepth; }
			const parents = this.parents.get(current) ?? [];
			if (!parents.length) fallback ??= current;
			for (const parent of parents) if (!next.has(parent)) { next.set(parent, current); queue.push(parent); }
		}
		let step: string | null = anchor ?? fallback ?? null;
		if (step === null) return [];
		const path = anchor ? preferred.slice(0, depth) : [];
		while (step !== null) { path.push(step); step = next.get(step) ?? null; }
		return path;
	}
}

function searchKey(value: string): string {
	return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, '');
}
