import type { TechnologyConcept, TechnologyEdge, TechnologyMention, UserOverrides } from './technologyGraph';
import { stableHash } from './technologyGraph';
import {
	applyMergeProposals, buildConsolidationPrompt, buildMergeVerificationPrompt,
	deterministicMergeProposals,
	semanticCandidatePairs, buildPairReviewPrompt,
	canonicalTerm,
	cleanConceptAliases,
	aliasCollisionCandidates,
	contextualNameCandidates,
} from './entityResolution';
import type { MergeAudit, MergeProposal } from './entityResolution';
import type { JsonChatOptions } from './llmClient';
import { classifyDisplayTiers } from './conceptTriage';
import { batches, mapConcurrent, OutputTruncated } from './requestQueue';

export interface ConsolidationResult {
	concepts: TechnologyConcept[];
	edges: TechnologyEdge[];
	mentions: TechnologyMention[];
	audit: MergeAudit[];
	redirects: Record<string, string>;
}

export function catalogSignature(concepts: TechnologyConcept[], mentions: TechnologyMention[]): string {
	return stableHash(JSON.stringify([
		concepts.map(({ id, name, type, aliases }) => [id, name, type, [...aliases].sort()]).sort(),
		mentions.map((m) => [m.id, m.conceptId, m.evidence, m.context ?? '']).sort(),
	]));
}

function parseGroups(value: unknown): MergeProposal[] {
	if (!value || typeof value !== 'object' || !('groups' in value) || !Array.isArray(value.groups)) throw new Error('Invalid consolidation response');
	return value.groups.filter((g): g is MergeProposal => Boolean(g) && typeof g === 'object'
		&& Array.isArray((g as MergeProposal).ids) && (g as MergeProposal).ids.every((id) => typeof id === 'string')
		&& typeof (g as MergeProposal).confidence === 'number');
}

export async function consolidateGraph(
	concepts: TechnologyConcept[], mentions: TechnologyMention[], edges: TechnologyEdge[], overrides: UserOverrides,
	chat: (prompt: string, options?: JsonChatOptions) => Promise<unknown>,
	concurrency = 1,
): Promise<ConsolidationResult> {
	const protectedIds = new Set([
		...overrides.forcedEdges.flatMap((e) => [e.source, e.target]),
		...overrides.blockedEdges.flatMap((e) => [e.source, e.target]),
		...Object.values(overrides.aliases).flatMap((target) => concepts.filter((c) => c.id === target || c.name === target).map((c) => c.id)),
	]);
	const standardized = concepts.map((c) => {
		if (protectedIds.has(c.id)) return c;
		const cleaned = cleanConceptAliases(c);
		const term = canonicalTerm(cleaned.name);
		return term ? { ...cleaned, name: term.name, type: term.type, aliases: [...new Set([...cleaned.aliases, ...(cleaned.name !== term.name ? [cleaned.name] : [])])] } : cleaned;
	});
	const local = applyMergeProposals(standardized, deterministicMergeProposals(standardized), protectedIds);
	const intermediate = mentions.map((m) => ({ ...m, conceptId: m.conceptId ? local.redirects.get(m.conceptId) ?? m.conceptId : undefined }));
	const eligible = local.concepts.filter((c) => !protectedIds.has(c.id));
	const proposed: MergeProposal[] = [];
	// Whole-catalog recall covers Chinese/English synonyms without a separate embedding API.
	// Large catalogs use type blocks; cross-type duplicates then remain for manual review.
	const blocks = eligible.length <= 1500 ? [eligible] : [...new Set(eligible.map((c) => c.type))].flatMap((type) => {
		const group = eligible.filter((c) => c.type === type).sort((a, b) => a.name.localeCompare(b.name));
		const pages: TechnologyConcept[][] = [];
		for (let i = 0; i < group.length; i += 650) pages.push(group.slice(i, i + 700));
		return pages;
	});
	const catalogs = await mapConcurrent(blocks.filter(block => block.length > 1), concurrency, async block => {
		const prompt = buildConsolidationPrompt(block);
		let response: unknown;
		try {
			response = await chat(prompt, { maxTokens: 16384 });
		} catch (error) {
			if (!(error instanceof OutputTruncated)) throw error;
			response = await chat(prompt, { maxTokens: 32768 });
		}
		return parseGroups(response);
	});
	proposed.push(...catalogs.flat());
	const pairs = semanticCandidatePairs(eligible);
	const pairResults = await mapConcurrent(batches(pairs, 40), concurrency, async batch => {
		const allowed = new Set(batch.map((pair) => pair.map((c) => c.id).sort().join('|')));
		return parseGroups(await chat(buildPairReviewPrompt(batch))).filter((p) => allowed.has([...p.ids].sort().join('|')));
	});
	proposed.push(...pairResults.flat());
	const uniqueProposals = [...new Map(proposed.map((p) => [[...p.ids].sort().join('|'), p])).values()];
	// This pass selects verification candidates; only the later evidence-verified results are returned as merges.
	const checked = applyMergeProposals(local.concepts, uniqueProposals, protectedIds);
	const safeProposals = uniqueProposals.filter((p) => checked.audit.some((a) => a.accepted && [...a.ids].sort().join('|') === [...p.ids].sort().join('|')));
	// Source-context candidates reach verification independently of name-only proposal confidence.
	const collisionCandidates = aliasCollisionCandidates(eligible, intermediate);
	const contextCandidates = contextualNameCandidates(eligible, intermediate);
	const verificationCandidates = [...new Map([...safeProposals, ...collisionCandidates, ...contextCandidates].map(candidate => [[...candidate.ids].sort().join('|'), candidate])).values()];
	const verificationResults = await mapConcurrent(batches(verificationCandidates, 12), concurrency, async batch => {
		const allowed = new Set(batch.map((p) => [...p.ids].sort().join('|')));
		const response = parseGroups(await chat(buildMergeVerificationPrompt(batch, local.concepts, intermediate)));
		return response.filter((p) => allowed.has([...p.ids].sort().join('|')));
	});
	const verified = verificationResults.flat();
	const semantic = applyMergeProposals(local.concepts, verified, protectedIds);
	const redirects = new Map([...local.redirects, ...semantic.redirects]);
	const resolve = (id: string): string => semantic.redirects.get(local.redirects.get(id) ?? id) ?? local.redirects.get(id) ?? id;
	for (const [id] of redirects) redirects.set(id, resolve(id));
	const mappedMentions = mentions.map((m) => ({ ...m, conceptId: m.conceptId ? resolve(m.conceptId) : undefined }));
	const classified = await classifyDisplayTiers(semantic.concepts, mappedMentions, chat, concurrency);
	return {
		concepts: classified,
		mentions: mappedMentions,
		edges: edges.map((e) => ({ ...e, source: resolve(e.source), target: resolve(e.target) })).filter((e) => e.source !== e.target),
		audit: [...local.audit, ...checked.audit.filter((a) => !a.accepted), ...verificationCandidates.filter((p) => !verified.some((v) => [...v.ids].sort().join('|') === [...p.ids].sort().join('|'))).map((p) => ({ ids: p.ids, target: null, accepted: false, reason: 'evidence_verification_rejected' })), ...semantic.audit],
		redirects: Object.fromEntries(redirects),
	};
}
