import { isHierarchyEdge } from './technologyGraph';
import type { TechnologyConcept, TechnologyEdge, TechnologyMention } from './technologyGraph';

export function hierarchyChildren(edges: TechnologyEdge[]): Map<string, string[]> {
	const result = new Map<string, string[]>();
	for (const edge of edges.filter(isHierarchyEdge)) {
		const children = result.get(edge.target) ?? [];
		if (!children.includes(edge.source)) children.push(edge.source);
		result.set(edge.target, children);
	}
	return result;
}

export function supportingConceptIds(id: string, byId: Map<string, TechnologyConcept>, children: Map<string, string[]>): string[] {
	const result = new Set<string>(), visited = new Set<string>();
	const visit = (current: string) => {
		if (visited.has(current)) return;
		visited.add(current);
		const concept = byId.get(current);
		if (concept && concept.origin !== 'inferred' && concept.evidenceCount > 0) result.add(current);
		for (const child of children.get(current) ?? []) visit(child);
	};
	visit(id);
	return [...result];
}

/** Project shared evidence into sibling-topic links with an explicit explanation. */
export function inferTopicAssociations(concepts: TechnologyConcept[], edges: TechnologyEdge[], mentions: TechnologyMention[]): TechnologyEdge[] {
	const byId = new Map(concepts.map(concept => [concept.id, concept]));
	const topics = concepts.filter(concept => concept.organizationRole);
	const children = hierarchyChildren(edges);
	const support = new Map(topics.map(topic => [topic.id, new Set(supportingConceptIds(topic.id, byId, children))]));
	const parents = new Map<string, Set<string>>();
	for (const edge of edges.filter(isHierarchyEdge)) {
		const values = parents.get(edge.source) ?? new Set<string>();
		values.add(edge.target); parents.set(edge.source, values);
	}
	const associations = edges.filter(edge => edge.type === 'related');
	const key = (a: string, b: string) => [a, b].sort().join('|');
	const existing = new Set(associations.map(edge => key(edge.source, edge.target)));
	const candidates: Array<{ edge: TechnologyEdge; strength: number }> = [];
	for (let first = 0; first < topics.length; first++) {
		const a = topics[first]!;
		for (const b of topics.slice(first + 1)) {
			if (existing.has(key(a.id, b.id))) continue;
			const aParents = parents.get(a.id) ?? new Set<string>(), bParents = parents.get(b.id) ?? new Set<string>();
			if (!(aParents.size === 0 && bParents.size === 0) && ![...aParents].some(parent => bParents.has(parent))) continue;
			const aSupport = support.get(a.id)!, bSupport = support.get(b.id)!;
			const shared = [...aSupport].filter(id => bSupport.has(id));
			const bridges = associations.filter(edge => aSupport.has(edge.source) && bSupport.has(edge.target)
				|| aSupport.has(edge.target) && bSupport.has(edge.source));
			if (!shared.length && !bridges.length) continue;
			const ids = [...new Set(shared.concat(bridges.flatMap(edge => [edge.source, edge.target])))];
			const names = ids.slice(0, 3).map(id => byId.get(id)?.name).filter(Boolean);
			candidates.push({
				strength: shared.length * 3 + bridges.length,
				edge: {
					source: a.id, target: b.id, type: 'related', origin: 'derived', confidence: 1,
					reason: (shared.length ? 'Shared observed topics include ' : 'Connected observed topics include ') + names.join(', ') + '.',
					inferredFromConceptIds: ids,
					evidenceMentionIds: mentions.filter(mention => mention.conceptId && ids.includes(mention.conceptId)).map(mention => mention.id),
				},
			});
		}
	}
	candidates.sort((a, b) => b.strength - a.strength || key(a.edge.source, a.edge.target).localeCompare(key(b.edge.source, b.edge.target)));
	const degree = new Map<string, number>(), result: TechnologyEdge[] = [];
	for (const { edge } of candidates) {
		if ((degree.get(edge.source) ?? 0) >= 4 || (degree.get(edge.target) ?? 0) >= 4) continue;
		result.push(edge);
		for (const id of [edge.source, edge.target]) degree.set(id, (degree.get(id) ?? 0) + 1);
	}
	return result;
}
