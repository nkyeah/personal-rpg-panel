import { App, TFile, normalizePath, requestUrl } from 'obsidian';
import type { PersonalRpgPanelSettings } from './settings';
import {
	DEFAULT_ALIAS_RULES,
	EMPTY_OVERRIDES,
	applyOverrides,
	buildMentionExtractionPrompt,
	buildMentionCoveragePrompt,
	buildBatchRelationPrompt,
	validTypedRelation,
	calculateProficiency,
	cosineSimilarity,
	lexicalCandidates,
	interleaveGroups,
	normalizeTechnologyName,
	removeTransitiveEdges,
	shouldAnalyzeFile,
	stableHash,
	technologyId,
	preprocessSourceContent,
	evidenceContext,
	validateDag,
	wouldCreateCycle,
} from './technologyGraph';
import { EXTRACTION_VERSION, EXTRACTION_PROMPT_VERSION, NORMALIZATION_VERSION, TECHNOLOGY_TYPES, canonicalizeMention, exactConcept, isValidMention, nameKey } from './entityResolution';
import { catalogSignature, consolidateGraph } from './graphConsolidation';
import { AdaptiveRequestQueue, WorkPaused, batches, mapConcurrent } from './requestQueue';
import { extractWithCheckpoint } from './extractionCheckpoint';
import type { ExtractionCheckpoint } from './extractionCheckpoint';
import type { RequestMetrics } from './requestQueue';
import { JsonLlmClient } from './llmClient';
import { moduleDataFolder } from './dataFolders';
import { organizeTechnologies } from './technologyHierarchy';
import { hierarchyChildren, supportingConceptIds, inferTopicAssociations } from './hierarchyAssociations';
import type { HierarchyState } from './technologyHierarchy';
import type {
	AliasRules,
	EvidenceLevel,
	IndexedFile,
	TechnologyCandidate,
	TechnologyConcept,
	TechnologyEdge,
	TechnologyGraphData,
	TechnologyMention,
	UserOverrides,
} from './technologyGraph';

const FILES_PATH = 'files.json';
const MENTIONS_PATH = 'mentions.jsonl';
const CONCEPTS_PATH = 'concepts.json';
const CANDIDATES_PATH = 'candidates.json';
const EDGES_PATH = 'edges.json';
const ALIASES_PATH = 'aliases.json';
const OVERRIDES_PATH = 'user-overrides.json';
const EMBEDDINGS_PATH = 'embeddings/index.json';
const CHUNK_SIZE = 18000;

export interface GraphBuildProgress {
	phase: string;
	detail: string;
	current: number;
	total: number;
}

export interface GraphBuildResult {
	graph: TechnologyGraphData;
	processedFiles: number;
	failedFiles: string[];
	pendingFiles: number;
	deferredMentions: number;
	failedRelations: number;
	usedEmbeddingRecall: boolean;
	mergedConcepts: number;
	normalizationFailed: boolean;
	organizationFailed: boolean;
	organizationError?: string;
	requestMetrics?: RequestMetrics;
}

interface MentionExtractionResponse {
	mentions?: Array<{
		raw_name?: string;
		suggested_name?: string;
		type?: string;
		evidence_level?: string;
		confidence?: number;
		evidence?: string;
		relevance?: string;
	}>;
}

interface RelationResponse {
	relations?: Array<{ source?: string; target?: string; type?: string; confidence?: number }>;
}

interface EmbeddingResponse {
	data?: Array<{ index?: number; embedding?: number[] }>;
}

/** A vault event must use the same scope as the scan it would start. */
export function technologySources(settings: PersonalRpgPanelSettings, dataRoot = settings.dataFolder) {
	const folders = settings.analysisFolders.split(/\r?\n/).map(value => normalizePath(value.trim()).replace(/\/$/, '')).filter(Boolean);
	const extensions = new Set(settings.scanExtensions.split(',').map(value => value.trim().toLowerCase().replace(/^\./, '')).filter(Boolean));
	const ignored = /(^|\/)(\.git|node_modules|dist|build|\.cache|cache)(\/|$)/i;
	const output = normalizePath(dataRoot).replace(/\/$/, '');
	const matches = (path: string, folder: boolean, extension?: string) => {
		if (path === output || path.startsWith(output + '/') || ignored.test(path)) return false;
		if (!folder) {
			// On rename TFile.extension already describes the new path.
			const dot = path.lastIndexOf('.');
			const ext = extension ?? (dot > path.lastIndexOf('/') ? path.slice(dot + 1) : '');
			if (!extensions.has(ext.toLowerCase())) return false;
		}
		return folders.some(root => path === root || path.startsWith(root + '/') || folder && root.startsWith(path + '/'));
	};
	return { folders, matches };
}

export class TechnologyGraphService {
	private usedEmbeddings = false;
	private client: JsonLlmClient;
	private writes: Promise<void> = Promise.resolve();
	private embeddingBackfill?: Promise<void>;

	constructor(
		private readonly app: App,
		private readonly settings: PersonalRpgPanelSettings,
		private readonly requestQueue = new AdaptiveRequestQueue(),
	) {
		this.rootDirectory = this.app.vault.getAbstractFileByPath(settings.dataFolder);
		this.client = new JsonLlmClient(requestQueue, requestUrl, settings.llmEndpoints, settings.llmDefaultModel, (settings.requestTimeoutSeconds || 300) * 1000);
	}
	private rootDirectory: import('obsidian').TAbstractFile | null;
	private get dataRoot(): string { return (this.rootDirectory ??= this.app.vault.getAbstractFileByPath(this.settings.dataFolder))?.path ?? this.settings.dataFolder; }

	async loadGraph(): Promise<TechnologyGraphData> {
		const concepts = await this.readJson<TechnologyConcept[]>(CONCEPTS_PATH, []);
		const edges = await this.readJson<TechnologyEdge[]>(EDGES_PATH, []);
		return { version: 1, updatedAt: newestTimestamp(concepts), concepts, edges };
	}

	async loadMentions(): Promise<TechnologyMention[]> {
		return this.readJsonLines<TechnologyMention>(MENTIONS_PATH);
	}

	async ensureOverrideFile(): Promise<string> {
		const path = this.dataPath(OVERRIDES_PATH);
		if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFile)) {
			await this.writeJson(OVERRIDES_PATH, EMPTY_OVERRIDES);
		}
		return path;
	}

	async build(forceAll: boolean, onProgress: (progress: GraphBuildProgress) => void): Promise<GraphBuildResult> {
		this.requestQueue.begin(this.settings.analysisConcurrency);
		this.client = new JsonLlmClient(this.requestQueue, requestUrl, this.settings.llmEndpoints, this.settings.llmDefaultModel, (this.settings.requestTimeoutSeconds || 300) * 1000);
		this.usedEmbeddings = false;
		const endpoints = this.settings.llmEndpoints
			.filter((endpoint) => endpoint.enabled && endpoint.url.trim() && (endpoint.model.trim() || this.settings.llmDefaultModel))
			.sort((a, b) => a.priority - b.priority);
		if (endpoints.length === 0) throw new Error('Configure at least one LLM endpoint first.');

		await this.ensureDataset();
		const previousFiles = await this.readJson<IndexedFile[]>(FILES_PATH, []);
		const previousByPath = new Map(previousFiles.map((file) => [file.path, file]));
		let mentions = await this.readJsonLines<TechnologyMention>(MENTIONS_PATH);
		let concepts = await this.readJson<TechnologyConcept[]>(CONCEPTS_PATH, []);
		let edges = await this.readJson<TechnologyEdge[]>(EDGES_PATH, []);
		const candidates = await this.readJson<TechnologyCandidate[]>(CANDIDATES_PATH, []);
		const aliases = await this.readJson<AliasRules>(ALIASES_PATH, DEFAULT_ALIAS_RULES);
		const overrides = await this.readJson<UserOverrides>(OVERRIDES_PATH, EMPTY_OVERRIDES);
		edges = edges.filter(edge => edge.origin !== 'user').concat(applyOverrides(edges.filter(edge => edge.origin === 'user'), overrides));
		const previousGroups = concepts.filter(concept => concept.origin === 'inferred');
		const previousGroupIds = new Set(previousGroups.map(concept => concept.id));
		const previousGroupEdges = edges.filter(edge => previousGroupIds.has(edge.source) || previousGroupIds.has(edge.target) || edge.origin === 'derived');
		concepts = concepts.filter(concept => concept.origin !== 'inferred');
		edges = edges.filter(edge => edge.origin === 'user' || edge.origin !== 'derived' && edge.type !== 'grouped_under'
			&& !previousGroupIds.has(edge.source) && !previousGroupIds.has(edge.target));
		const embeddings = await this.readJson<Record<string, number[]>>(EMBEDDINGS_PATH, {});
		const files = this.scanFiles();
		const livePaths = new Set(files.map((file) => file.path));
		mentions = mentions.filter((mention) => livePaths.has(mention.filePath));

		onProgress({ phase: 'index', detail: `Indexing ${files.length} supported files`, current: 0, total: files.length });
		const indexed: IndexedFile[] = [];
		const changed: Array<{ file: TFile; index: IndexedFile; content: string }> = [];
		for (const [position, file] of files.entries()) {
			const previous = previousByPath.get(file.path);
			const needsVersionUpgrade = previous?.extractionVersion !== EXTRACTION_VERSION;
			if (previous && !shouldAnalyzeFile(previous, { modifiedTime: file.stat.mtime, size: file.stat.size }, forceAll || needsVersionUpgrade)) {
				indexed.push(previous);
			} else {
				const content = await this.app.vault.cachedRead(file);
				const index: IndexedFile = {
					id: previous?.id ?? `file-${stableHash(file.path)}`,
					path: file.path,
					hash: stableHash(content),
					modifiedTime: file.stat.mtime,
					size: file.stat.size,
					status: 'pending',
					extractionVersion: EXTRACTION_VERSION,
				};
				if (!shouldAnalyzeFile(previous, index, forceAll || needsVersionUpgrade)) {
					index.status = 'analyzed';
					index.analyzedAt = previous?.analyzedAt;
				} else {
					changed.push({ file, index, content });
				}
				indexed.push(index);
			}
			onProgress({ phase: 'index', detail: file.path, current: position + 1, total: files.length });
		}

		await this.writeJson(FILES_PATH, indexed);
		const batch = changed;
		let failedFiles: string[] = [];
		let extractedFiles = 0;
		let consecutiveFailures = 0;
		let extractionPaused = false;
		let persistExtraction = Promise.resolve();
		const attempted = new Set<string>();
		const resetCheckpoints = new Set<string>();
		for (let round = 0; round < 3; round++) {
			await mapConcurrent(batch.filter(item => item.index.status === 'pending'), this.settings.analysisConcurrency, async (item) => {
				if (extractionPaused || this.requestQueue.isOpen) return;
				attempted.add(item.index.id);
				try {
					const resetCache = forceAll && !resetCheckpoints.has(item.index.id);
					resetCheckpoints.add(item.index.id);
					const extracted = await this.extractMentions(item.index, item.content, resetCache);
					mentions = mentions.filter((mention) => mention.fileId !== item.index.id);
					mentions.push(...extracted);
					item.index.status = 'analyzed';
					item.index.analyzedAt = new Date().toISOString();
					delete item.index.error;
					consecutiveFailures = 0;
				} catch (error) {
					item.index.status = error instanceof WorkPaused ? 'pending' : 'failed';
					item.index.error = errorMessage(error);
					if (error instanceof WorkPaused) extractionPaused = true;
					consecutiveFailures += 1;
					if (consecutiveFailures >= Math.max(4, this.settings.analysisConcurrency * 2)) extractionPaused = true;
				}
				extractedFiles = attempted.size;
				failedFiles = indexed.filter(file => file.status === 'failed').map(file => file.path);
				onProgress({ phase: 'extract', detail: `${item.file.path} · failed ${failedFiles.length}`, current: extractedFiles, total: batch.length });
				persistExtraction = persistExtraction.then(async () => {
					await this.writeJsonLines(MENTIONS_PATH, mentions);
					await this.writeJson(FILES_PATH, indexed);
				});
				await persistExtraction;
			});
			if (!this.requestQueue.isOpen || round === 2) break;
			onProgress({ phase: 'recover', detail: 'Waiting for outstanding requests; will resume at lower concurrency if safe', current: extractedFiles, total: batch.length });
			if (!await this.requestQueue.recover()) break;
			extractionPaused = false; consecutiveFailures = 0;
		}
		failedFiles = indexed.filter(file => file.status === 'failed').map(file => file.path);
		const pendingFiles = indexed.filter((file) => file.status === 'pending').length;
		if (extractionPaused) {
			onProgress({ phase: 'paused', detail: `Paused after repeated network failures · ${pendingFiles} files remain pending`, current: extractedFiles, total: batch.length });
		}

		const contextFiles = new Map<string, string>();
		for (const mention of mentions.filter(item => !item.context)) {
			const file = files.find(item => item.path === mention.filePath);
			if (!file) continue;
			let content = contextFiles.get(file.path);
			if (content === undefined) {
				content = preprocessSourceContent(file.path, await this.app.vault.cachedRead(file));
				contextFiles.set(file.path, content);
			}
			mention.context = evidenceContext(content, mention.evidence);
		}
		// Reapply explicit user aliases to already-resolved mentions as well as new ones.
		for (const mention of mentions) {
			const targetName = overrides.aliases[mention.rawName] ?? overrides.aliases[mention.candidateName];
			if (!targetName) continue;
			const target = concepts.find((c) => c.id === targetName || c.name === targetName);
			if (target) {
				mention.conceptId = target.id;
				target.aliases = unique([...target.aliases, mention.rawName]).filter((a) => nameKey(a) !== nameKey(target.name));
			}
		}
		const aliasMap = buildAliasMap(aliases, overrides, concepts);
		const newConceptIds = new Set<string>();
		const unresolved = mentions.filter((mention) => !mention.conceptId || !concepts.some((concept) => concept.id === mention.conceptId))
			.sort((a, b) => nameKey(a.candidateName).localeCompare(nameKey(b.candidateName)) || a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
		let deferredMentions = 0;
		for (const [position, mention] of unresolved.entries()) {
			onProgress({ phase: 'resolve', detail: mention.candidateName, current: position, total: unresolved.length });
			try {
				Object.assign(mention, canonicalizeMention(mention));
				const userTarget = overrides.aliases[mention.rawName] ?? overrides.aliases[mention.candidateName];
				const explicit = userTarget ? concepts.find((c) => c.id === userTarget || c.name === userTarget)?.id : undefined;
				const ruleTarget = aliases.aliases[mention.rawName.toLowerCase()];
				const exact = explicit ?? exactConcept(mention, concepts)?.id
					?? (ruleTarget ? aliasMap.get(ruleTarget.toLowerCase()) : undefined);
				if (exact && concepts.some((concept) => concept.id === exact)) {
					mention.conceptId = exact;
					const target = concepts.find((c) => c.id === exact);
					if (target) {
						target.aliases = unique([...target.aliases, mention.rawName]).filter((alias) => nameKey(alias) !== nameKey(target.name));
						if (!TECHNOLOGY_TYPES.has(target.type)) target.type = mention.type;
					}
				} else {
					const displayName = normalizeTechnologyName(mention.candidateName || mention.rawName);
					let id = technologyId(displayName);
					if (concepts.some((concept) => concept.id === id)) id = `${id}-${stableHash(`${mention.type}:${mention.id}`)}`;
					const concept: TechnologyConcept = { id, name: displayName, type: mention.type, aliases: unique([mention.rawName].filter((value) => value.toLowerCase() !== displayName.toLowerCase())), documentCount: 0, evidenceCount: 0, proficiencyScore: 0, lastSeenAt: mention.discoveredAt };
					concepts.push(concept);
					mention.conceptId = id;
					newConceptIds.add(id);
					aliasMap.set(displayName.toLowerCase(), id);
					candidates.push({ name: displayName, type: concept.type, status: 'resolved', confidence: mention.confidence, mentionIds: [mention.id] });
				}
			} catch {
				deferredMentions += 1;
			}
			onProgress({ phase: 'resolve', detail: `${mention.candidateName} · deferred ${deferredMentions}`, current: position + 1, total: unresolved.length });
			if ((position + 1) % 10 === 0 || position + 1 === unresolved.length) {
				await this.writeJsonLines(MENTIONS_PATH, mentions);
				await this.writeJson(CONCEPTS_PATH, concepts);
				await this.writeJson(CANDIDATES_PATH, candidates.slice(-2000));
				await this.writeJson(EDGES_PATH, edges);
			}
		}

		const evidenceIds = new Set(mentions.map((m) => m.conceptId));
		concepts = concepts.filter((c) => evidenceIds.has(c.id) || overrides.forcedEdges.some((e) => e.source === c.id || e.target === c.id));
		const normalizationState = await this.readJson<{ signature?: string; version?: number }>('normalization-state.json', {});
		const signature = catalogSignature(concepts, mentions);
		let normalizationFailed = false;
		let mergedConcepts = 0;
		if (signature !== normalizationState.signature || normalizationState.version !== NORMALIZATION_VERSION) {
			this.requestQueue.resetAdaptiveWindow();
			onProgress({ phase: 'normalize', detail: `Reviewing ${concepts.length} entities globally`, current: 0, total: concepts.length });
			try {
				const before = { concepts, mentions, edges };
				const consolidated = await consolidateGraph(concepts, mentions, edges, overrides, (prompt, options) => this.client.chat<unknown>(prompt, undefined, options), this.settings.analysisConcurrency);
				mergedConcepts = concepts.length - consolidated.concepts.length;
				if (mergedConcepts > 0) await this.writeJson('normalization-backup.json', before);
				concepts = consolidated.concepts; mentions = consolidated.mentions; edges = consolidated.edges;
				await this.writeJson('normalization-audit.json', consolidated.audit);
				const oldRedirects = await this.readJson<Record<string, string>>('concept-redirects.json', {});
				for (const [key, value] of Object.entries(oldRedirects)) oldRedirects[key] = consolidated.redirects[value] ?? value;
				await this.writeJson('concept-redirects.json', { ...oldRedirects, ...consolidated.redirects });
				await this.writeJson(CONCEPTS_PATH, concepts);
				await this.writeJsonLines(MENTIONS_PATH, mentions);
				await this.writeJson(EDGES_PATH, edges);
				await this.writeJson('normalization-state.json', { signature: catalogSignature(concepts, mentions), version: NORMALIZATION_VERSION });
			} catch { normalizationFailed = true; }
		}

		let failedRelations = 0;
		this.requestQueue.resetAdaptiveWindow();
		const relationState = await this.readJson<Record<string, string>>('relation-state.json', {});
		const relationSignature = stableHash('hierarchy-v2|' + concepts.map((c) => `${c.id}:${c.name}:${c.type}`).sort().join('|'));
		const relationSources = concepts.filter((c) => newConceptIds.has(c.id) || relationState[c.id] !== relationSignature);
		const relationResults = await mapConcurrent(batches(relationSources, 16), this.settings.analysisConcurrency, async (sources, index) => {
			onProgress({ phase: 'relate', detail: `Batch ${index + 1} · ceiling ${this.requestQueue.metrics.ceiling}`, current: index * 16, total: relationSources.length });
			try {
				const recalled = concepts.length <= 700 ? concepts : [...new Map((await Promise.all(sources.map((source) => this.recallCandidates(`${source.name} ${source.type}`, concepts, embeddings)))).flat().concat(sources).map((c) => [c.id, c])).values()];
				const discovered = await this.chatJson<RelationResponse>(buildBatchRelationPrompt(sources, recalled));
				if (!Array.isArray(discovered.relations)) throw new Error('Invalid relation response');
				return { sources, recalled, discovered: { relations: discovered.relations } };
			} catch { return { sources, recalled: concepts, discovered: null }; }
		});
		// Apply in input order, never completion order: cycle decisions remain deterministic.
		for (const { sources, recalled, discovered } of relationResults) {
			if (discovered) {
				edges = edges.filter((edge) => edge.origin === 'user' || !sources.some((c) => c.id === edge.source));
				for (const relation of discovered.relations) {
					const source = sources.find((c) => c.id === relation.source), target = recalled.find((c) => c.id === relation.target);
					if (!source || !target || !relation.type || clampConfidence(relation.confidence) < 0.9 || !validTypedRelation(source, target, relation.type)) continue;
					const edge: TechnologyEdge = { source: source.id, target: target.id, type: relation.type, confidence: clampConfidence(relation.confidence), origin: 'llm' };
					if (!wouldCreateCycle(edges, edge)) edges.push(edge);
				}
				for (const source of sources) relationState[source.id] = relationSignature;
			} else {
				failedRelations += sources.length;
			}
		}
		await this.writeJson('relation-state.json', relationState);

		concepts = concepts.map((concept) => {
			const evidence = mentions.filter((mention) => mention.conceptId === concept.id);
			return {
				...concept,
				documentCount: new Set(evidence.map((mention) => mention.fileId)).size,
				evidenceCount: evidence.length,
				primaryEvidenceCount: evidence.filter((m) => m.relevance === 'primary').length,
				proficiencyScore: calculateProficiency(evidence),
				lastSeenAt: evidence.map((mention) => mention.discoveredAt).sort().at(-1) ?? concept.lastSeenAt,
			};
		}).filter((concept) => concept.evidenceCount > 0 || overrides.forcedEdges.some((edge) => edge.source === concept.id || edge.target === concept.id));
		const protectedGroups = previousGroups.filter(group => [...overrides.forcedEdges, ...overrides.blockedEdges]
			.some(edge => edge.source === group.id || edge.target === group.id));
		const organizationSignature = stableHash('organization-v4-reviewed|' + catalogSignature(concepts, mentions) + JSON.stringify(overrides));
		this.requestQueue.resetAdaptiveWindow();
		let hierarchy = await this.readJson<HierarchyState>('organization-state.json', { version: 1, signature: '', placementVersion: 2, groups: [], assignments: {} });
		if (forceAll || hierarchy.version !== 1 || hierarchy.signature !== organizationSignature || !Array.isArray(hierarchy.groups) || !hierarchy.assignments) {
			hierarchy = { version: 1, signature: organizationSignature, placementVersion: 2, groups: [], assignments: {} };
		}
		let organizationFailed = false, organizationError: string | undefined;
		try {
			onProgress({ phase: 'organize', detail: 'Building browsing domains and topics from observed technologies', current: 0, total: concepts.length });
			const organized = await organizeTechnologies(concepts, mentions, edges, hierarchy,
				(prompt, validate, options) => this.client.chat<unknown>(prompt, validate, options),
				snapshot => this.writeJson('organization-state.json', snapshot),
				this.settings.analysisConcurrency,
				(current, total) => onProgress({ phase: 'organize', detail: 'Placing technologies into browsing topics', current, total }),
				protectedGroups);
			concepts = organized.concepts; edges = organized.edges;
		} catch (error) {
			organizationFailed = true; organizationError = errorMessage(error);
			const currentIds = new Set(concepts.map(concept => concept.id));
			const retained = previousGroups.map(group => ({ ...group, supportingConceptIds: group.supportingConceptIds?.filter(id => currentIds.has(id)) }))
				.filter(group => group.supportingConceptIds?.length || protectedGroups.some(protectedGroup => protectedGroup.id === group.id));
			concepts.push(...retained); edges.push(...previousGroupEdges);
			onProgress({ phase: 'organize', detail: organizationError, current: 0, total: hierarchy.groups.length });
		}
		const liveConceptIds = new Set(concepts.map((concept) => concept.id));
		edges = edges.filter((edge) => liveConceptIds.has(edge.source) && liveConceptIds.has(edge.target));
		edges = applyOverrides(removeTransitiveEdges(edges.filter(edge => edge.origin !== 'derived')), overrides);
		const finalChildren = hierarchyChildren(edges);
		const finalConcepts = new Map(concepts.map(concept => [concept.id, concept]));
		for (const concept of concepts.filter(concept => concept.origin === 'inferred')) {
			concept.supportingConceptIds = supportingConceptIds(concept.id, finalConcepts, finalChildren);
			const support = new Set(concept.supportingConceptIds);
			concept.lastSeenAt = mentions.filter(mention => mention.conceptId && support.has(mention.conceptId))
				.map(mention => mention.discoveredAt).sort().at(-1) ?? '';
		}
		edges = applyOverrides([...edges, ...inferTopicAssociations(concepts, edges, mentions)], overrides);
		const validationErrors = validateDag(concepts, edges);
		if (validationErrors.length > 0) throw new Error(validationErrors.join('; '));

		await this.writeJson(FILES_PATH, indexed);
		await this.writeJsonLines(MENTIONS_PATH, mentions);
		await this.writeJson(CONCEPTS_PATH, concepts);
		await this.writeJson(CANDIDATES_PATH, candidates.slice(-2000));
		await this.writeJson(EDGES_PATH, edges);
		await this.writeJson(EMBEDDINGS_PATH, embeddings);
		const graph = { version: 1, updatedAt: new Date().toISOString(), concepts, edges };
		const phase = failedFiles.length > 0 || pendingFiles > 0 || deferredMentions > 0 || failedRelations > 0 || normalizationFailed || organizationFailed ? 'partial' : 'done';
		onProgress({ phase, detail: `${concepts.length} concepts · ${edges.length} edges · ${failedFiles.length} failed · ${pendingFiles} pending · ${deferredMentions} deferred`, current: extractedFiles, total: batch.length });
		const requestMetrics = this.requestQueue.metrics;
		await this.writeJson('request-metrics.json', requestMetrics);
		return { graph, processedFiles: extractedFiles, failedFiles, pendingFiles, deferredMentions, failedRelations, usedEmbeddingRecall: this.usedEmbeddings, mergedConcepts, normalizationFailed, organizationFailed, organizationError, requestMetrics };
	}

	private scanFiles(): TFile[] {
		const { folders, matches } = technologySources(this.settings, this.dataRoot);
		const matched = this.app.vault.getFiles().filter(file => matches(file.path, false, file.extension));
		return interleaveByFolders(matched, folders);
	}

	private async extractMentions(file: IndexedFile, content: string, force = false): Promise<TechnologyMention[]> {
		const prepared = preprocessSourceContent(file.path, content);
		if (!prepared) return [];
		const chunkSize = Math.max(1000, Math.min(CHUNK_SIZE, this.settings.maxFileChars || CHUNK_SIZE));
		const cachePath = `extraction-cache/${stableHash(file.path)}.json`;
		const signature = JSON.stringify([2, EXTRACTION_PROMPT_VERSION, file.path, file.hash, chunkSize,
			stableHash(JSON.stringify([this.settings.llmDefaultModel, this.settings.llmEndpoints.map(e => [e.url, e.model, e.enabled])]))]);
		let state = await this.readJson<ExtractionCheckpoint<TechnologyMention>>(cachePath, { version: 1, signature, chunks: {} });
		if (force || !state || state.version !== 1 || state.signature !== signature || !state.chunks || typeof state.chunks !== 'object') {
			state = { version: 1, signature, chunks: {} };
			await this.writeJson(cachePath, state);
		}
		const results = await extractWithCheckpoint(prepared, state, async (chunk, span) => {
			const response = await this.client.chat<MentionExtractionResponse>(buildMentionExtractionPrompt(file.path, chunk),
				value => Boolean(value && typeof value === 'object' && 'mentions' in value && Array.isArray(value.mentions)));
			return this.parseExtractedMentions(response, file, chunk, span);
		}, snapshot => this.writeJson(cachePath, snapshot), this.settings.analysisConcurrency, chunkSize);
		const coveragePath = `coverage-cache/${stableHash(file.path)}.json`;
		const coverageSignature = JSON.stringify([EXTRACTION_VERSION, signature]);
		let coverage = await this.readJson<ExtractionCheckpoint<TechnologyMention>>(coveragePath, { version: 1, signature: coverageSignature, chunks: {} });
		if (force || !coverage || coverage.version !== 1 || coverage.signature !== coverageSignature || !coverage.chunks || typeof coverage.chunks !== 'object') {
			coverage = { version: 1, signature: coverageSignature, chunks: {} };
			await this.writeJson(coveragePath, coverage);
		}
		const additions = await extractWithCheckpoint(prepared, coverage, async (chunk, span) => {
			const existing = results.filter(mention => chunk.includes(mention.evidence));
			const response = await this.client.chat<MentionExtractionResponse>(buildMentionCoveragePrompt(file.path, chunk, existing),
				value => Boolean(value && typeof value === 'object' && 'mentions' in value && Array.isArray(value.mentions)));
			return this.parseExtractedMentions(response, file, chunk, 'coverage-' + span);
		}, snapshot => this.writeJson(coveragePath, snapshot), this.settings.analysisConcurrency, chunkSize);
		return [...new Map([...additions, ...results].map(mention => [`${nameKey(mention.rawName)}:${mention.type}:${mention.evidence}`, mention])).values()];
	}

	private parseExtractedMentions(response: MentionExtractionResponse, file: IndexedFile, chunk: string, span: string): TechnologyMention[] {
		const mentions: TechnologyMention[] = [];
		for (const [mentionIndex, raw] of (response.mentions ?? []).entries()) {
			if (!raw || typeof raw.raw_name !== 'string' || typeof raw.evidence !== 'string' || (raw.suggested_name !== undefined && typeof raw.suggested_name !== 'string')) continue;
			if (!TECHNOLOGY_TYPES.has(raw.type ?? '')) continue;
			const rawName = normalizeTechnologyName(raw.raw_name ?? '');
			const candidateName = normalizeTechnologyName(raw.suggested_name || rawName);
			if (!rawName || !candidateName) continue;
			const mention = canonicalizeMention({
				id: `mention-${stableHash(`${file.id}:${span}:${mentionIndex}:${rawName}:${raw.evidence ?? ''}`)}`,
				fileId: file.id,
				filePath: file.path,
				rawName,
				candidateName,
				type: normalizeTechnologyName(raw.type || 'technology'),
				evidenceLevel: normalizeEvidenceLevel(raw.evidence_level),
				confidence: clampConfidence(raw.confidence),
				evidence: (raw.evidence || rawName).slice(0, 400),
				relevance: raw.relevance === 'primary' ? 'primary' : 'supporting',
				discoveredAt: new Date().toISOString(),
			});
			mention.context = evidenceContext(chunk, mention.evidence);
			if (isValidMention(mention, chunk)) mentions.push(mention);
		}
		return mentions;
	}

	private async recallCandidates(query: string, concepts: TechnologyConcept[], embeddings: Record<string, number[]>): Promise<TechnologyConcept[]> {
		const limit = this.settings.embeddingTopK;
		if (!this.settings.embeddingApiKey.trim() || !this.settings.embeddingUrl.trim()) return lexicalCandidates(query, concepts, limit);
		try {
			if (!this.embeddingBackfill) {
				this.embeddingBackfill = (async () => {
					const missing = concepts.filter((concept) => !embeddings[concept.id]);
					await mapConcurrent(batches(missing, 64), this.settings.analysisConcurrency, async batch => {
						const vectors = await this.embed(batch.map(concept => `${concept.name}\n${concept.type}\n${concept.aliases.join(', ')}`));
						batch.forEach((concept, index) => { const vector = vectors[index]; if (vector) embeddings[concept.id] = vector; });
					});
				})().finally(() => { this.embeddingBackfill = undefined; });
			}
			await this.embeddingBackfill;
			const [queryVector] = await this.embed([query]);
			if (!queryVector) return lexicalCandidates(query, concepts, limit);
			this.usedEmbeddings = true;
			return concepts.map((concept) => ({ concept, score: cosineSimilarity(queryVector, embeddings[concept.id] ?? []) }))
				.sort((a, b) => b.score - a.score)
				.slice(0, limit)
				.map(({ concept }) => concept);
		} catch (error) {
			console.warn('Embedding recall failed; using lexical recall.', error);
			return lexicalCandidates(query, concepts, limit);
		}
	}

	private async embed(input: string[]): Promise<number[][]> {
		const response = await this.requestQueue.run(() => requestUrl({
			url: this.settings.embeddingUrl,
			method: 'POST',
			contentType: 'application/json',
			headers: { Authorization: `Bearer ${this.settings.embeddingApiKey}` },
			body: JSON.stringify({ model: this.settings.embeddingModel, input }),
			throw: false,
		}), (this.settings.requestTimeoutSeconds || 300) * 1000);
		if (response.status < 200 || response.status >= 300) throw new Error(`Embedding API returned ${response.status}`);
		const data = response.json as EmbeddingResponse;
		return (data.data ?? []).sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((item) => item.embedding ?? []);
	}

	private async chatJson<T>(prompt: string): Promise<T> {
		return this.client.chat<T>(prompt);
	}

	private async ensureDataset() {
		await this.ensureFolder(moduleDataFolder(this.dataRoot, 'technologies'));
		await this.ensureFolder(this.dataPath('embeddings'));
		const defaults: Array<[string, unknown]> = [
			[FILES_PATH, []], [CONCEPTS_PATH, []], [CANDIDATES_PATH, []], [EDGES_PATH, []],
			[ALIASES_PATH, DEFAULT_ALIAS_RULES], [OVERRIDES_PATH, EMPTY_OVERRIDES], [EMBEDDINGS_PATH, {}],
		];
		for (const [relative, value] of defaults) {
			if (!(this.app.vault.getAbstractFileByPath(this.dataPath(relative)) instanceof TFile)) await this.writeJson(relative, value);
		}
		if (!(this.app.vault.getAbstractFileByPath(this.dataPath(MENTIONS_PATH)) instanceof TFile)) await this.app.vault.create(this.dataPath(MENTIONS_PATH), '');
	}

	private async readJson<T>(relative: string, fallback: T): Promise<T> {
		const file = this.app.vault.getAbstractFileByPath(this.dataPath(relative));
		if (!(file instanceof TFile)) return structuredClone(fallback);
		try { return JSON.parse(await this.app.vault.read(file)) as T; } catch { return structuredClone(fallback); }
	}

	private async readJsonLines<T>(relative: string): Promise<T[]> {
		const file = this.app.vault.getAbstractFileByPath(this.dataPath(relative));
		if (!(file instanceof TFile)) return [];
		const text = await this.app.vault.read(file);
		return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).flatMap((line) => {
			try { return [JSON.parse(line) as T]; } catch { return []; }
		});
	}

	private async writeJson(relative: string, value: unknown) {
		await this.writeText(relative, `${JSON.stringify(value, null, 2)}\n`);
	}

	private async writeJsonLines(relative: string, values: unknown[]) {
		await this.writeText(relative, values.map((value) => JSON.stringify(value)).join('\n') + (values.length > 0 ? '\n' : ''));
	}

	private async writeText(relative: string, text: string) {
		const write = this.writes.then(() => this.writeTextNow(relative, text));
		this.writes = write.catch(() => {});
		await write;
	}

	private async writeTextNow(relative: string, text: string) {
		let path = this.dataPath(relative);
		await this.ensureFolder(path.split('/').slice(0, -1).join('/'));
		path = this.dataPath(relative);
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) await this.app.vault.modify(file, text);
		else await this.app.vault.create(path, text);
	}

	private async ensureFolder(path: string) {
		const segments = normalizePath(path).split('/').filter(Boolean);
		let current = '';
		for (const segment of segments) {
			current = current ? `${current}/${segment}` : segment;
			if (!this.app.vault.getAbstractFileByPath(current)) await this.app.vault.createFolder(current);
		}
	}

	private dataPath(relative: string): string {
		return normalizePath(`${moduleDataFolder(this.dataRoot, 'technologies')}/${relative}`);
	}
}

function buildAliasMap(rules: AliasRules, overrides: UserOverrides, concepts: TechnologyConcept[]): Map<string, string> {
	const result = new Map<string, string>();
	for (const concept of concepts) {
		result.set(concept.name.toLowerCase(), concept.id);
		for (const alias of concept.aliases) result.set(alias.toLowerCase(), concept.id);
	}
	for (const [alias, targetName] of Object.entries({ ...rules.aliases, ...overrides.aliases })) {
		const target = concepts.find((concept) => concept.id === targetName || concept.name.toLowerCase() === targetName.toLowerCase());
		if (target) result.set(alias.toLowerCase(), target.id);
	}
	return result;
}

function normalizeEvidenceLevel(value: string | undefined): EvidenceLevel {
	if (value === 'read' || value === 'used' || value === 'implemented' || value === 'researched') return value;
	return 'mentioned';
}

function clampConfidence(value: number | undefined): number {
	return Math.max(0, Math.min(1, typeof value === 'number' && Number.isFinite(value) ? value : 0.5));
}

function unique(values: string[]): string[] {
	return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function newestTimestamp(concepts: TechnologyConcept[]): string {
	return concepts.map((concept) => concept.lastSeenAt).sort().at(-1) ?? 'empty';
}

function interleaveByFolders(files: TFile[], folders: string[]): TFile[] {
	const queues = folders.map((folder) => files
		.filter((file) => file.path === folder || file.path.startsWith(`${folder}/`))
		.sort((a, b) => a.path.localeCompare(b.path)));
	return [...new Map(interleaveGroups(queues).map((file) => [file.path, file])).values()];
}
