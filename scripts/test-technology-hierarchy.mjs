import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

await mkdir('.tmp-resolution', { recursive: true });
const outfile = resolve('.tmp-resolution/technology-hierarchy.mjs');
await esbuild.build({
  stdin: {
    contents: `export * from './src/technologyHierarchy';
      export {reviewHierarchy} from './src/technologyHierarchyReview';
      export {inferTopicAssociations} from './src/hierarchyAssociations';
      export {isHierarchyEdge,validateDag} from './src/technologyGraph';
      export {GraphNavigation} from './src/graphNavigation';
      export {OutputTruncated} from './src/requestQueue';`,
    resolveDir: process.cwd(), loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile,
});
const { organizeTechnologies, materializeHierarchy, reviewHierarchy, inferTopicAssociations, isHierarchyEdge, validateDag, GraphNavigation, OutputTruncated } = await import(pathToFileURL(outfile).href);

function concept(id, name, type, extra = {}) {
  return { id, name, type, aliases: [], origin: 'extracted', displayTier: 'core',
    documentCount: 1, evidenceCount: 1, primaryEvidenceCount: 1, proficiencyScore: 4,
    lastSeenAt: '2026-11-13T00:00:00Z', ...extra };
}
function emptyState() { return { version: 1, signature: 'fixture-catalog', groups: [], assignments: {}, placementVersion: 2 }; }
function mention(item) {
  return { id: `mention-${item.id}`, conceptId: item.id, fileId: `file-${item.id}`,
    filePath: `Notes/${item.id}.md`, rawName: item.name, candidateName: item.name, type: item.type,
    evidence: `The note discusses ${item.name}.`, context: `Authored test context for ${item.name}.`,
    evidenceLevel: 'read', relevance: 'primary', confidence: 1, discoveredAt: item.lastSeenAt };
}
function inputBatch(prompt) {
  assert(prompt.startsWith('Place observed technologies'));
  return JSON.parse(prompt.split('INPUT:\n')[1]);
}
function reviewPhase(prompt) {
  assert(prompt.startsWith('Review the completed technology browsing hierarchy'));
  return prompt.includes('COMPONENT REVIEW') ? 'review-components' : 'review-structure';
}
function reviewBatch(prompt) {
  assert.equal(reviewPhase(prompt), 'review-components');
  return JSON.parse(prompt.split('INPUT:\n')[1].split('\nPOSSIBLE OWNERS')[0]);
}
const noReviewEdits = { renames: [], groupMoves: [], placements: [] };
function verifiedReply(value, validate) {
  assert.equal(typeof validate, 'function');
  assert.equal(validate(value), true, 'the fake model response must satisfy the production schema validator');
  return structuredClone(value);
}
function parentsOf(graph, id) {
  return graph.edges.filter(edge => edge.source === id && isHierarchyEdge(edge)).map(edge => edge.target).sort();
}
function between(edge, first, second) {
  return edge.source === first && edge.target === second || edge.source === second && edge.target === first;
}

const concepts = [
  concept('cv', 'Computer Vision', 'domain'),
  concept('dl', 'Deep Learning', 'domain'),
  concept('ml', 'Machine Learning', 'domain'),
  concept('seg', 'Semantic Segmentation', 'task'),
  concept('cnn', 'Convolutional Neural Network', 'model', { aliases: ['CNN'] }),
  concept('attention', 'Attention', 'method'),
  concept('self-attention', 'Self-Attention', 'method', { displayTier: 'detail' }),
  concept('unet', 'U-Net', 'model', { aliases: ['UNet', 'U Net'] }),
  concept('pytorch', 'PyTorch', 'framework'),
  concept('cityscapes', 'Cityscapes', 'dataset'),
  concept('python', 'Python', 'language'),
  concept('yolo', 'YOLO', 'model'),
  concept('yolov8', 'YOLOv8', 'model'),
  concept('yolov9', 'YOLOv9', 'model'),
];
const mentions = concepts.map(mention);
const semanticEdges = [
  { source: 'cv', target: 'ml', type: 'subdomain_of', origin: 'llm', confidence: .96 },
  { source: 'dl', target: 'ml', type: 'subdomain_of', origin: 'llm', confidence: .96 },
  { source: 'unet', target: 'seg', type: 'model_for', origin: 'llm', confidence: .96 },
  { source: 'self-attention', target: 'unet', type: 'related', origin: 'llm', confidence: .96, reason: 'The test notes compare their representation contexts.' },
];
const groups = [
  { key: 'vision-domain', name: 'Computer Vision', type: 'domain', parent: null, summary: 'Organizes visual prediction tasks.', existingConceptId: 'cv' },
  { key: 'deep-domain', name: 'Deep Learning', type: 'domain', parent: null, summary: 'Organizes neural architectures and methods.', existingConceptId: 'dl' },
  { key: 'engineering-domain', name: 'ML engineering', type: 'domain', parent: null, summary: 'Organizes implementation tools and languages.' },
  { key: 'segmentation-topic', name: 'Semantic Segmentation', type: 'topic', parent: 'vision-domain', summary: 'Groups semantic segmentation models.', existingConceptId: 'seg' },
  { key: 'cnn-topic', name: 'Convolutional networks', type: 'topic', parent: 'deep-domain', summary: 'Groups convolutional model architectures.', existingConceptId: 'cnn' },
  { key: 'attention-topic', name: 'Attention', type: 'topic', parent: 'deep-domain', summary: 'Groups attention mechanisms.', existingConceptId: 'attention' },
  { key: 'frameworks-topic', name: 'Training frameworks', type: 'topic', parent: 'engineering-domain', summary: 'Groups training frameworks.' },
  { key: 'datasets-topic', name: 'Vision datasets', type: 'topic', parent: 'vision-domain', summary: 'Groups vision datasets.' },
  { key: 'languages-topic', name: 'Programming languages', type: 'topic', parent: 'engineering-domain', summary: 'Groups implementation languages.' },
  { key: 'yolo-topic', name: 'YOLO family', type: 'topic', parent: 'vision-domain', summary: 'Groups named YOLO versions.', existingConceptId: 'yolo' },
];
const placements = {
  // Planned identities use their group-plan parents, including observed domains.
  cv: ['cnn-topic'], dl: ['vision-domain'], ml: ['deep-domain'],
  seg: ['engineering-domain'], cnn: ['vision-domain'], attention: ['frameworks-topic'], yolo: ['cnn-topic'],
  'self-attention': ['attention-topic'], unet: ['segmentation-topic', 'cnn-topic', 'cnn-topic'],
  pytorch: ['frameworks-topic'], cityscapes: ['datasets-topic'], python: ['languages-topic'],
  yolov8: ['yolo'], yolov9: ['yolo'],
};
const original = JSON.stringify({ concepts, mentions, semanticEdges, groups });
let disk = emptyState();
const saved = [], calls = [], progress = [];
const save = async state => { disk = structuredClone(state); saved.push(JSON.stringify(state)); };
const chat = async (prompt, validate) => {
	if (prompt.startsWith('Review the completed technology browsing hierarchy')) {
		calls.push({ phase: reviewPhase(prompt) });
    if (reviewPhase(prompt) === 'review-components') {
      assert.equal(validate({ renames: [], groupMoves: [], placements: [{
        id: 'cv', parents: ['cnn-topic'], reason: 'Would narrow a canonical broad domain.',
      }] }), false);
    }
		return verifiedReply(noReviewEdits, validate);
	}
  if (prompt.startsWith('Plan a technology browsing hierarchy')) {
    calls.push({ phase: 'plan' });
    const catalog = JSON.parse(prompt.split('CATALOG:\n')[1]);
    assert(catalog.every(item => item.context.length === 1));
    assert(catalog.some(item => item.context[0].surroundingText.includes('Authored test context')));
    return verifiedReply({ groups }, validate);
  }
  const input = inputBatch(prompt);
  calls.push({ phase: 'place', ids: input.map(item => item.id) });
  return verifiedReply({ assignments: input.map(item => ({ id: item.id, parents: placements[item.id] })) }, validate);
};
const organized = await organizeTechnologies(concepts, mentions, semanticEdges, emptyState(), chat, save, 2,
  (current, total) => progress.push([current, total]));
const byId = new Map(organized.concepts.map(item => [item.id, item]));
assert.deepEqual(validateDag(organized.concepts, organized.edges), []);
assert.equal(new Set(organized.concepts.map(item => item.id)).size, organized.concepts.length);
assert.deepEqual(organized.concepts.filter(item => item.origin !== 'inferred').map(item => item.id), concepts.map(item => item.id));
for (const item of concepts) {
  const current = byId.get(item.id);
  assert.equal(current.type, item.type);
  assert.equal(current.documentCount, item.documentCount);
  assert.equal(current.evidenceCount, item.evidenceCount);
  assert.equal(current.proficiencyScore, item.proficiencyScore);
}
for (const item of organized.concepts.filter(item => item.origin === 'inferred')) {
  assert.equal(item.documentCount, 0); assert.equal(item.evidenceCount, 0);
  assert.equal(item.primaryEvidenceCount, 0); assert.equal(item.proficiencyScore, 0);
  assert(item.supportingConceptIds.length > 0);
  assert(item.supportingConceptIds.every(id => byId.get(id)?.origin !== 'inferred' && byId.get(id).evidenceCount > 0));
}
assert.deepEqual(parentsOf(organized, 'cv'), []);
assert.deepEqual(parentsOf(organized, 'dl'), []);
assert.deepEqual(parentsOf(organized, 'ml'), [], 'a previously observed domain is promoted to the broad domain layer');
assert.equal(byId.get('ml').organizationRole, 'domain');
assert.deepEqual(parentsOf(organized, 'cnn'), ['dl'], 'the planned organization parent overrides a conflicting leaf placement');
assert.deepEqual(parentsOf(organized, 'attention'), ['dl']);
assert.equal(byId.get('attention').organizationRole, 'topic');
assert.equal(byId.get('attention').type, 'method');
assert.deepEqual(parentsOf(organized, 'self-attention'), ['attention']);
assert.deepEqual(parentsOf(organized, 'unet'), ['cnn', 'seg']);
assert.equal(organized.concepts.filter(item => item.id === 'unet').length, 1, 'shared U-Net retains one identity');
assert.deepEqual(byId.get('unet').aliases, ['UNet', 'U Net']);
for (const [id, groupName] of [['pytorch', 'Training frameworks'], ['cityscapes', 'Vision datasets'], ['python', 'Programming languages']]) {
  const target = organized.concepts.find(item => item.name === groupName);
  assert.deepEqual(parentsOf(organized, id), [target.id]);
}
assert.deepEqual(parentsOf(organized, 'yolov8'), ['yolo']);
assert.deepEqual(parentsOf(organized, 'yolov9'), ['yolo']);
assert.equal(byId.get('yolov8').name, 'YOLOv8'); assert.equal(byId.get('yolov9').name, 'YOLOv9');
assert(organized.edges.some(edge => edge.source === 'dl' && edge.target === 'ml' && edge.type === 'related' && edge.reason.includes('subdomain_of')),
  'automatic semantic context is retained when it would move a planned root below another domain');
assert.deepEqual(disk.assignments.unet, ['segmentation-topic', 'cnn-topic'], 'duplicate placement parents are normalized');
assert.deepEqual(calls.map(call => call.phase), ['plan', 'place', 'review-structure', 'review-components']);
assert(saved.length >= 4); assert.deepEqual(progress.at(-1), [concepts.length, concepts.length]);
assert.equal(disk.reviewed, true);
assert.equal(disk.structureReviewed, true);
assert.deepEqual([...disk.reviewedIds].sort(), concepts.map(item => item.id).sort());
assert.equal(JSON.stringify({ concepts, mentions, semanticEdges, groups }), original, 'organization preserves its source inputs');
console.log('PASS hierarchy: observed domains, meaningful method/framework/dataset/language groups, shared identities, versions and zero direct evidence for inferred topics');

const shared = organized.edges.find(edge => edge.origin === 'derived' && between(edge, 'cv', 'dl'));
assert(shared && shared.reason.startsWith('Shared observed topics include'));
assert(shared.inferredFromConceptIds.includes('unet'));
assert(shared.evidenceMentionIds.includes('mention-unet'));
const bridge = organized.edges.find(edge => edge.origin === 'derived' && between(edge, 'attention', 'cnn'));
assert(bridge && bridge.reason.startsWith('Connected observed topics include'));
assert(bridge.inferredFromConceptIds.includes('self-attention') && bridge.inferredFromConceptIds.includes('unet'));
for (const edge of organized.edges.filter(edge => edge.origin === 'derived')) {
  assert.equal(edge.type, 'related');
  assert(edge.inferredFromConceptIds.every(id => byId.get(id)?.origin !== 'inferred'));
  assert(edge.evidenceMentionIds.length > 0);
  assert(edge.evidenceMentionIds.every(id => mentions.some(item => item.id === id && edge.inferredFromConceptIds.includes(item.conceptId))));
}
assert(!organized.edges.some(edge => edge.origin === 'derived' && between(edge, 'seg', 'cnn')), 'cross-level topics are not presented as siblings');
const explicit = { source: 'cv', target: 'dl', type: 'related', origin: 'user', confidence: 1 };
const projected = inferTopicAssociations(organized.concepts, [...organized.edges.filter(edge => edge.origin !== 'derived'), explicit], mentions);
assert(!projected.some(edge => between(edge, 'cv', 'dl')), 'an existing user association is retained without a duplicate projection');
assert.deepEqual(inferTopicAssociations(organized.concepts, semanticEdges.concat(organized.edges.filter(edge => edge.type === 'grouped_under')), mentions),
  inferTopicAssociations(organized.concepts, semanticEdges.concat(organized.edges.filter(edge => edge.type === 'grouped_under')), mentions));
console.log('PASS derived sibling associations: shared observed concepts, real mention references, bridge explanations and user-link deduplication');

let cachedCalls = 0;
const cached = await organizeTechnologies(concepts, mentions, semanticEdges, structuredClone(disk), async () => { cachedCalls++; throw Error('Unexpected model call'); }, save, 2, () => {});
assert.equal(cachedCalls, 0);
assert.deepEqual(cached.concepts, organized.concepts); assert.deepEqual(cached.edges, organized.edges);
assert.deepEqual(materializeHierarchy(concepts, mentions, semanticEdges, structuredClone(disk)), { concepts: organized.concepts, edges: organized.edges });
const userHierarchy = materializeHierarchy(concepts, mentions, [{ source: 'cv', target: 'ml', type: 'subdomain_of', origin: 'user', confidence: 1 }], structuredClone(disk));
assert.deepEqual(parentsOf(userHierarchy, 'cv'), ['ml'], 'explicit user hierarchy keeps precedence over an automatic root plan');
console.log('PASS persisted hierarchy state: successful plan and placements resume with zero model calls, deterministic materialization and explicit user precedence');

const simpleGroups = [
  { key: 'learning', name: 'Machine learning', type: 'domain', parent: null, summary: 'Organizes observed methods.' },
  { key: 'methods', name: 'Methods', type: 'topic', parent: 'learning', summary: 'Groups observed methods.' },
];
const methods = [concept('method-a', 'Method A', 'method'), concept('method-b', 'Method B', 'method')];
const invalidPlans = [
  { groups: [{ ...simpleGroups[0], type: 'topic' }] },
  { groups: [...simpleGroups, { key: 'missing-parent', name: 'Missing parent', type: 'topic', parent: 'absent', summary: 'Invalid reference.' }] },
  { groups: [simpleGroups[0], { ...simpleGroups[1], parent: 'cycle' }, { key: 'cycle', name: 'Cycle', type: 'topic', parent: 'methods', summary: 'Invalid cycle.' }] },
  { groups: [simpleGroups[0], { ...simpleGroups[1], existingConceptId: 'invented-id' }] },
];
for (const plan of invalidPlans) {
  let writes = 0;
  await assert.rejects(organizeTechnologies(methods, methods.map(mention), [], emptyState(), async (prompt, validate) => {
    assert(prompt.startsWith('Plan a technology browsing hierarchy')); assert.equal(validate(plan), false); return plan;
  }, async () => { writes++; }, 1, () => {}), /hierarchy|domain|existing concept/i);
  assert.equal(writes, 0, 'invalid plans are rejected before checkpointing');
}
const invalidGroupFields = [
  { value: null, error: /hierarchy plan must be an object/ },
  { value: {}, error: /groups must be an array/ },
  { value: { groups: [] }, error: /groups must contain at least one hierarchy domain root/ },
  { value: { groups: [null] }, error: /groups\[0\] must be a hierarchy group object/ },
  { value: { groups: [{ ...simpleGroups[0], key: 'invalid key' }] }, error: /groups\[0\]\.key="invalid key".*1-80/ },
  { value: { groups: [{ ...simpleGroups[0], key: 'a'.repeat(81) }] }, error: /groups\[0\]\.key=.*1-80/ },
  { value: { groups: [simpleGroups[0], { ...simpleGroups[1], key: 'learning' }] }, error: /groups\[1\]\.key="learning" duplicates groups\[0\]\.key/ },
  { value: { groups: [{ ...simpleGroups[0], name: '' }] }, error: /groups\[0\]\.name for key "learning".*nonempty/ },
  { value: { groups: [{ ...simpleGroups[0], name: 'a'.repeat(121) }] }, error: /groups\[0\]\.name for key "learning".*120 characters/ },
  { value: { groups: [{ ...simpleGroups[0], type: 'model' }] }, error: /groups\[0\]\.type="model" for key "learning".*domain or topic/ },
  { value: { groups: [{ ...simpleGroups[0], type: 'topic' }] }, error: /groups\[0\]\.type="topic" for key "learning".*parent is null/ },
  { value: { groups: [{ ...simpleGroups[0], parent: undefined }] }, error: /groups\[0\]\.parent=undefined for key "learning"/ },
  { value: { groups: [{ ...simpleGroups[0], parent: 7 }] }, error: /groups\[0\]\.parent=7 for key "learning"/ },
  { value: { groups: [simpleGroups[0], { ...simpleGroups[1], parent: 'absent' }] }, error: /groups\[1\]\.parent="absent" for key "methods".*unknown hierarchy group key/ },
  { value: { groups: [{ ...simpleGroups[0], summary: undefined }] }, error: /groups\[0\]\.summary for key "learning".*nonempty/ },
  { value: { groups: [{ ...simpleGroups[0], summary: ' ' }] }, error: /groups\[0\]\.summary for key "learning".*nonempty/ },
  { value: { groups: [{ ...simpleGroups[0], existingConceptId: 7 }] }, error: /groups\[0\]\.existingConceptId=7 for key "learning"/ },
  { value: { groups: [{ ...simpleGroups[0], existingConceptId: '' }] }, error: /groups\[0\]\.existingConceptId="" for key "learning"/ },
  { value: { groups: [simpleGroups[0], { ...simpleGroups[1], existingConceptId: 'absent' }] }, error: /groups\[1\]\.existingConceptId="absent" for key "methods".*unknown existing concept ID/ },
  { value: { groups: [simpleGroups[0], { ...simpleGroups[1], parent: 'cycle' }, { ...simpleGroups[1], key: 'cycle', parent: 'methods' }] }, error: /groups\[2\]\.parent="methods" for key "cycle".*cyclic hierarchy path methods -> cycle -> methods/ },
];
for (const fixture of invalidGroupFields) {
  let writes = 0;
  await assert.rejects(organizeTechnologies(methods, methods.map(mention), [], emptyState(), async (prompt, validate, options) => {
    assert(prompt.startsWith('Plan a technology browsing hierarchy'));
    assert.equal(validate(fixture.value), false);
    assert.match(options.validationError(), fixture.error, 'schema retry feedback identifies the exact invalid group and field');
    return fixture.value;
  }, async () => { writes++; }, 1, () => {}), fixture.error);
  assert.equal(writes, 0);
}
let numericKeyState;
const numericGroups = [
  { ...simpleGroups[0], key: '3d-vision', name: '3D vision' },
  { ...simpleGroups[1], key: '2d_ops', parent: '3d-vision', name: '2D operations' },
];
const numericKeyGraph = await organizeTechnologies(methods, methods.map(mention), [], emptyState(), async (prompt, validate) => {
  if (prompt.startsWith('Plan a technology browsing hierarchy')) {
    assert(prompt.includes('2d-convolution') && prompt.includes('3d-vision'));
    assert(prompt.includes('1-80') && prompt.includes('1-120'));
    return verifiedReply({ groups: numericGroups }, validate);
  }
  if (prompt.startsWith('Place observed technologies')) return verifiedReply({ assignments: inputBatch(prompt).map(item => ({ id: item.id, parents: ['2d_ops'] })) }, validate);
  return verifiedReply(noReviewEdits, validate);
}, async state => { numericKeyState = structuredClone(state); }, 1, () => {});
assert.deepEqual(validateDag(numericKeyGraph.concepts, numericKeyGraph.edges), []);
const numericTopic = numericKeyGraph.concepts.find(item => item.name === '2D operations');
assert.deepEqual(parentsOf(numericKeyGraph, 'method-a'), [numericTopic.id]);
assert.deepEqual(numericKeyState.groups.map(group => group.key), ['3d-vision', '2d_ops']);
console.log('PASS hierarchy plan schema: 2D/3D keys preserve exact references, invalid fields identify their index and key, and duplicate/unknown/cyclic plans remain rejected');
await assert.rejects(organizeTechnologies(methods, methods.map(mention), [], emptyState(), async (prompt, validate) => {
  if (prompt.startsWith('Plan a technology browsing hierarchy')) return verifiedReply({ groups: simpleGroups }, validate);
  const response = { assignments: inputBatch(prompt).map(item => ({ id: item.id, parents: ['invented-parent'] })) };
  assert.equal(validate(response), false); return response;
}, async () => {}, 1, () => {}), /placement/i);
let selfPlacementWrites = 0;
await assert.rejects(organizeTechnologies(methods, methods.map(mention), [], emptyState(), async (prompt, validate) => {
  if (prompt.startsWith('Plan a technology browsing hierarchy')) return verifiedReply({ groups: simpleGroups }, validate);
  const response = { assignments: inputBatch(prompt).map(item => ({ id: item.id, parents: [item.id] })) };
  assert.equal(validate(response), false, 'a catalog ID cannot be its own browsing parent');
  return response;
}, async () => { selfPlacementWrites++; }, 1, () => {}), /Unknown, self or missing technology placement/);
assert.equal(selfPlacementWrites, 1, 'a rejected self-parent response must not be checkpointed after the valid plan');
await assert.rejects(organizeTechnologies(methods, methods.map(mention), [], emptyState(), async (prompt, validate) => {
  if (prompt.startsWith('Plan a technology browsing hierarchy')) return verifiedReply({ groups: simpleGroups }, validate);
  const response = { assignments: inputBatch(prompt).map(item => ({ id: item.id, parents: ['methods'], additionalParents: ['invented-parent'] })) };
  assert.equal(validate(response), false, 'additional parents must reference existing groups or observed identities');
  return response;
}, async () => {}, 1, () => {}), /placement/i);
await assert.rejects(organizeTechnologies(methods, methods.map(mention), [], emptyState(), async (prompt, validate) => {
  if (prompt.startsWith('Plan a technology browsing hierarchy')) return verifiedReply({ groups: simpleGroups }, validate);
  const response = { assignments: [{ id: 'method-a', parents: ['methods'] }] };
  assert.equal(validate(response), false); return response;
}, async () => {}, 1, () => {}), /Incomplete technology placements/);
assert.throws(() => materializeHierarchy(methods, methods.map(mention), [], {
  ...emptyState(), groups: simpleGroups, assignments: { 'method-a': ['missing'], 'method-b': ['methods'] },
}), /Unknown browsing group/);
assert.throws(() => materializeHierarchy(methods, methods.map(mention), [], {
  ...emptyState(), groups: simpleGroups, assignments: { 'method-a': ['method-b'], 'method-b': ['method-a'] },
}), /conflict with the existing hierarchy/);
console.log('PASS hierarchy validation: domain roots, unknown parents and existing IDs, cyclic plans, complete assignments and cyclic placements');

const batchConcepts = Array.from({ length: 27 }, (_, index) => concept(`batch-${index}`, `Batch method ${index}`, 'method'));
const batchMentions = batchConcepts.map(mention);
let persisted = emptyState(), failLastBatch = true;
const batchCalls = [];
const batchChat = async (prompt, validate) => {
	if (prompt.startsWith('Review the completed technology browsing hierarchy')) return verifiedReply(noReviewEdits, validate);
  if (prompt.startsWith('Plan a technology browsing hierarchy')) {
    batchCalls.push({ phase: 'plan' }); return verifiedReply({ groups: simpleGroups }, validate);
  }
  const input = inputBatch(prompt);
  batchCalls.push({ phase: 'place', ids: input.map(item => item.id) });
  if (input.some(item => item.id === 'batch-24') && failLastBatch) throw Error('Placement batch unavailable');
  return verifiedReply({ assignments: input.map(item => ({ id: item.id, parents: ['methods'] })) }, validate);
};
const persist = async state => { persisted = JSON.parse(JSON.stringify(state)); };
await assert.rejects(organizeTechnologies(batchConcepts, batchMentions, [], emptyState(), batchChat, persist, 1, () => {}), /Placement batch unavailable/);
assert.equal(persisted.groups.length, 2); assert.equal(Object.keys(persisted.assignments).length, 24);
assert.equal(persisted.assignments['batch-24'], undefined);
failLastBatch = false;
const beforeResume = batchCalls.length;
await organizeTechnologies(batchConcepts, batchMentions, [], structuredClone(persisted), batchChat, persist, 1, () => {});
assert.deepEqual(batchCalls.slice(beforeResume), [{ phase: 'place', ids: ['batch-24', 'batch-25', 'batch-26'] }]);
assert.equal(Object.keys(persisted.assignments).length, batchConcepts.length);
assert.equal(batchCalls.filter(call => call.phase === 'plan').length, 1);
const afterResume = batchCalls.length;
await organizeTechnologies(batchConcepts, batchMentions, [], structuredClone(persisted), batchChat, persist, 1, () => {});
assert.equal(batchCalls.length, afterResume, 'the fully recovered state requires zero additional model calls');
console.log('PASS hierarchy recovery: a failed placement batch preserves its plan and successful batches, retries only missing IDs, then reaches a zero-call incremental run');

const budgets = [];
await organizeTechnologies(methods, methods.map(mention), [], emptyState(), async (prompt, validate, options) => {
	if (prompt.startsWith('Review the completed technology browsing hierarchy')) return verifiedReply(noReviewEdits, validate);
  if (prompt.startsWith('Plan a technology browsing hierarchy')) {
    budgets.push(options);
    if (budgets.length === 1) throw new OutputTruncated();
    return verifiedReply({ groups: simpleGroups }, validate);
  }
  return verifiedReply({ assignments: inputBatch(prompt).map(item => ({ id: item.id, parents: ['methods'] })) }, validate);
}, async () => {}, 1, () => {});
assert.deepEqual(budgets.map(options => options.maxTokens), [16384, 32768]);
assert(budgets.every(options => options.thinking === 'disabled'));
let persistentTruncations = 0;
await assert.rejects(organizeTechnologies(methods, methods.map(mention), [], emptyState(), async prompt => {
  assert(prompt.startsWith('Plan a technology browsing hierarchy')); persistentTruncations++; throw new OutputTruncated();
}, async () => { assert.fail('a truncated plan must not be checkpointed'); }, 1, () => {}), OutputTruncated);
assert.equal(persistentTruncations, 2, 'plan output-budget escalation has a bounded retry');
let emptyCalls = 0;
assert.deepEqual((await organizeTechnologies([], [], [], emptyState(), async () => { emptyCalls++; }, async () => {}, 1, () => {})).concepts, []);
assert.equal(emptyCalls, 0);
console.log('PASS hierarchy planning budget: 16k then 32k after truncation, bounded repeated truncation and empty-catalog zero-call behavior');

const shortcut = { source: 'unet', target: 'cv', type: 'model_for', origin: 'llm', confidence: .96 };
const shortcutGraph = materializeHierarchy(concepts, mentions, [...semanticEdges, shortcut], structuredClone(disk));
assert.deepEqual(parentsOf(shortcutGraph, 'unet'), ['cnn', 'seg']);
assert(shortcutGraph.edges.some(edge => edge.source === 'unet' && edge.target === 'cv' && edge.type === 'related' && edge.reason.includes('model_for')));
const userShortcutGraph = materializeHierarchy(concepts, mentions, [...semanticEdges, { ...shortcut, origin: 'user' }], structuredClone(disk));
assert.deepEqual(parentsOf(userShortcutGraph, 'unet'), ['cnn', 'cv', 'seg']);
assert(userShortcutGraph.edges.some(edge => edge.source === 'unet' && edge.target === 'cv' && edge.origin === 'user' && edge.type === 'model_for'));
console.log('PASS closest branch entries: automatic ancestor shortcuts retain semantic context, cross-branch shared identities and explicit user hierarchy remain');

const reviewConcepts = [
  concept('full', 'Full Fine-Tuning', 'method'), concept('adapter', 'Low-rank adapter', 'method'),
  concept('paper-method', 'Paper method', 'method'), concept('signal-a', 'Localization signal', 'method'), concept('signal-b', 'Connectivity signal', 'method'),
];
const reviewMentions = reviewConcepts.map(mention);
const reviewState = {
  ...emptyState(), groups: [
    { key: 'learning', name: 'Deep learning', type: 'domain', parent: null, summary: 'Organizes neural training and compression.' },
    { key: 'adapters', name: 'Parameter-efficient adapters', type: 'topic', parent: 'learning', summary: 'Groups adapters and full fine-tuning.' },
    { key: 'compression', name: 'Compression methods', type: 'topic', parent: 'learning', summary: 'Groups compression methods and their components.' },
    { key: 'adapter-model', name: 'Low-rank adapter', type: 'topic', parent: 'adapters', summary: 'Organizes adapter implementation.', existingConceptId: 'adapter' },
  ], assignments: { full: ['adapters'], adapter: ['adapters'], 'paper-method': ['compression'], 'signal-a': ['compression'], 'signal-b': ['compression'] },
};
const reviewEdits = {
  renames: [{ key: 'adapters', name: 'Fine-tuning and adaptation', summary: 'Groups full fine-tuning and parameter-efficient adapters.' }],
  placements: ['signal-a', 'signal-b'].map(id => ({ id, parents: ['paper-method'], reason: 'The source introduces this signal as a component of the paper method.' })),
};
let reviewCalls = 0, reviewedDisk;
const reviewChat = async (prompt, validate, options) => {
  assert(prompt.startsWith('Review the completed technology browsing hierarchy'));
  const componentReview = reviewPhase(prompt) === 'review-components';
  if (componentReview) assert(prompt.includes('Authored test context'));
  else assert(prompt.includes('canRename'));
  assert.equal(options.maxTokens, 16384);
  assert.equal(options.thinking, 'disabled');
  reviewCalls++;
  assert.equal(validate({ renames: [{ key: 'adapter-model', name: 'Changed actual identity', summary: 'Invalid rename.' }], placements: [] }), false);
  assert.equal(validate({ renames: [{ key: 'adapters', name: 'Paper method', summary: 'Replaces an actual identity.' }], placements: [] }), false);
  assert.equal(validate({ renames: [], placements: [{ id: 'full', parents: ['invented'], reason: 'Invalid parent.' }] }), false);
  assert.equal(validate({ renames: [], placements: [{ id: 'signal-a', parents: ['signal-b'], reason: 'Cyclic edit.' }, { id: 'signal-b', parents: ['signal-a'], reason: 'Cyclic edit.' }] }), false);
  return verifiedReply({
    renames: componentReview ? [] : reviewEdits.renames,
    groupMoves: [],
    placements: componentReview ? reviewEdits.placements : [],
  }, validate);
};
const reviewed = await organizeTechnologies(reviewConcepts, reviewMentions, [], structuredClone(reviewState), reviewChat,
  async state => { reviewedDisk = structuredClone(state); }, 2, () => {});
const broadGroup = reviewed.concepts.find(item => item.name === 'Fine-tuning and adaptation');
assert(broadGroup && broadGroup.origin === 'inferred');
assert.deepEqual(parentsOf(reviewed, 'full'), [broadGroup.id]);
assert.deepEqual(parentsOf(reviewed, 'signal-a'), ['paper-method']);
assert.deepEqual(parentsOf(reviewed, 'signal-b'), ['paper-method']);
assert(reviewed.edges.some(edge => edge.source === 'signal-a' && edge.reason.includes('component of the paper method')));
assert.equal(reviewed.concepts.find(item => item.id === 'adapter').name, 'Low-rank adapter');
assert.equal(reviewedDisk.reviewed, true);
await organizeTechnologies(reviewConcepts, reviewMentions, [], reviewedDisk, async () => assert.fail('A completed review must be reused'), async () => {}, 2, () => {});
assert.equal(reviewCalls, 2);
let failedReviewState;
await assert.rejects(organizeTechnologies(reviewConcepts, reviewMentions, [], structuredClone(reviewState), async () => { throw Error('Review temporarily unavailable'); },
  async state => {
    assert.deepEqual(state.groups, reviewState.groups, 'an unsuccessful review must preserve the saved group plan');
    assert.deepEqual(state.assignments, reviewState.assignments, 'an unsuccessful review must preserve the saved placements');
    assert.notEqual(state.reviewed, true);
    failedReviewState = structuredClone(state);
  }, 2, () => {}), /Review temporarily unavailable/);
assert(failedReviewState);
await organizeTechnologies(reviewConcepts, reviewMentions, [], failedReviewState, reviewChat, async () => {}, 2, () => {});
assert.equal(reviewCalls, 4);
console.log('PASS evidence-based hierarchy review: accurate inferred scope, component nesting, immutable observed identities, invalid/cyclic edit rejection, saved review and review-only recovery');

const mechanism = concept('mechanism', 'Recorded mechanism', 'method');
const broadDomain = concept('broad-domain', 'Broad domain', 'domain');
const misplacedGroups = {
  ...reviewState, reviewed: true, reviewVersion: 1,
  groups: [...reviewState.groups,
    { key: 'specific-root', name: 'Recorded mechanism', type: 'domain', parent: null, existingConceptId: 'mechanism', summary: 'Groups mechanism implementation details.' },
    { key: 'broad-root', name: 'Broad domain', type: 'domain', parent: null, existingConceptId: 'broad-domain', summary: 'Organizes a recorded broad field.' },
  ], assignments: { ...reviewState.assignments, mechanism: ['specific-root'], 'broad-domain': ['broad-root'] },
};
const rootConcepts = [...reviewConcepts, mechanism, broadDomain];
let upgraded;
const fixedRoot = await organizeTechnologies(rootConcepts, rootConcepts.map(mention), [], structuredClone(misplacedGroups), async (prompt, validate) => {
  assert(prompt.startsWith('Review the completed technology browsing hierarchy'));
  if (reviewPhase(prompt) === 'review-components') return verifiedReply(noReviewEdits, validate);
  assert.equal(validate({ renames: [], groupMoves: [], placements: [] }), true, 'an extracted type is a hint and does not veto a reviewed broad-domain role');
  assert.equal(validate({ renames: [], groupMoves: [{ key: 'broad-root', parent: 'learning' }], placements: [] }), true, 'a recorded subfield can use a broader parent when the semantic review supports it');
  assert.equal(validate({ renames: [], groupMoves: [{ key: 'specific-root', parent: 'absent' }], placements: [] }), false);
  assert.equal(validate({ renames: [], groupMoves: [{ key: 'learning', parent: 'adapters' }, { key: 'specific-root', parent: 'learning' }], placements: [] }), false);
  return verifiedReply({ renames: [], groupMoves: [{ key: 'specific-root', parent: 'learning' }], placements: [] }, validate);
}, async state => { upgraded = structuredClone(state); }, 2, () => {});
assert.equal(fixedRoot.concepts.find(item => item.id === 'mechanism').organizationRole, undefined, 'an observed leaf keeps its original technology role');
assert(parentsOf(fixedRoot, 'mechanism').length === 1);
assert.equal(upgraded.reviewVersion, 4);
await organizeTechnologies(rootConcepts, rootConcepts.map(mention), [], upgraded, async () => assert.fail('An upgraded successful review is cached'), async () => {}, 2, () => {});
console.log('PASS topic-parent review: domain roles follow semantic context, cycles are rejected and review upgrades reuse the saved plan');

const originalNarrowGroup = materializeHierarchy(reviewConcepts, reviewMentions, [], reviewState).concepts.find(item => item.name === 'Parameter-efficient adapters');
const protectedReview = await organizeTechnologies(reviewConcepts, reviewMentions, [], structuredClone(reviewState), async (prompt, validate) => {
  assert(prompt.startsWith('Review the completed technology browsing hierarchy'));
  assert.equal(validate(reviewEdits), false, 'a group referenced by explicit user relationships cannot be renamed automatically');
  return verifiedReply({ renames: [], groupMoves: [], placements: [] }, validate);
}, async () => {}, 2, () => {}, [originalNarrowGroup]);
assert.equal(protectedReview.concepts.find(item => item.id === originalNarrowGroup.id).name, originalNarrowGroup.name);
console.log('PASS review respects organizing topics protected by explicit user relationships');

const leafCatalog = Array.from({ length: 130 }, (_, index) => concept('leaf-' + index, 'Recorded operation ' + index, 'method', { displayTier: 'detail' }));
const leafPlan = [simpleGroups[0], ...leafCatalog.map(item => ({
  key: item.id, name: item.name, type: 'topic', parent: 'learning', summary: 'A recorded implementation operation.', existingConceptId: item.id,
}))];
let leafDisk;
const reviewedLeaves = [];
const leaves = await organizeTechnologies(leafCatalog, leafCatalog.map(mention), [], emptyState(), async (prompt, validate, options) => {
  if (prompt.startsWith('Plan a technology browsing hierarchy')) return verifiedReply({ groups: leafPlan }, validate);
  if (prompt.startsWith('Place observed technologies')) {
    return verifiedReply({ assignments: inputBatch(prompt).map(item => ({
      id: item.id, parents: [item.id], additionalParents: item.id === 'leaf-1' ? ['leaf-0'] : [],
    })) }, validate);
  }
  assert(prompt.startsWith('Review the completed technology browsing hierarchy'), 'a reused observed leaf already has its planned parent');
  if (reviewPhase(prompt) === 'review-structure') return verifiedReply(noReviewEdits, validate);
  const catalog = reviewBatch(prompt);
  assert(catalog.length <= 24);
  assert.equal(options.maxTokens, 16384);
  assert.equal(options.thinking, 'disabled');
  assert(catalog.every(item => !item.servesAsGroup));
  reviewedLeaves.push(...catalog.map(item => item.id));
  return verifiedReply({ renames: [], groupMoves: [], placements: catalog.some(item => item.id === 'leaf-1')
    ? [{ id: 'leaf-1', parents: ['leaf-0'], reason: 'The source defines this as an internal component of operation zero.' }] : [] }, validate);
}, async state => { leafDisk = structuredClone(state); }, 4, () => {});
assert.equal(leaves.concepts.filter(item => item.origin !== 'inferred').length, 130);
assert.equal(leaves.concepts.find(item => item.id === 'leaf-2').organizationRole, undefined);
assert.equal(leaves.concepts.find(item => item.id === 'leaf-2').displayTier, 'detail');
assert.equal(leaves.concepts.find(item => item.id === 'leaf-0').organizationRole, 'topic');
assert.deepEqual(parentsOf(leaves, 'leaf-1'), ['leaf-0']);
assert.equal(Object.keys(leafDisk.assignments).length, leafCatalog.length, 'every observed identity is considered for useful additional paths');
assert.deepEqual(leafDisk.additionalAssignments['leaf-1'], ['leaf-0']);
assert(leafDisk.assignmentReasons['leaf-1'].includes('internal component'));
assert.deepEqual([...reviewedLeaves].sort(), leafCatalog.map(item => item.id).sort());
assert.equal(new Set(reviewedLeaves).size, reviewedLeaves.length);
await organizeTechnologies(leafCatalog, leafCatalog.map(mention), [], leafDisk, async () => assert.fail('Reused leaf plans are cached'), async () => {}, 4, () => {});
console.log('PASS complete model plans: reused observed leaves retain identity and detail tiers, receive additional paths and component review, and resume with zero calls');

const sharedConcepts = [...concepts.filter(item => ['cv', 'dl', 'seg', 'cnn', 'unet'].includes(item.id)),
  concept('unet-block', 'U-Net decoder block', 'method', { displayTier: 'detail' })];
const sharedMentions = sharedConcepts.map(mention);
const sharedGroups = [...groups.filter(group => ['vision-domain', 'deep-domain', 'segmentation-topic', 'cnn-topic'].includes(group.key)),
  { key: 'unet-model', name: 'U-Net', type: 'topic', parent: 'segmentation-topic', summary: 'Groups the recorded U-Net architecture and its decoder component.', existingConceptId: 'unet' }];
const sharedPlacements = {
  cv: ['cnn-topic'], dl: ['vision-domain'], seg: ['deep-domain'], cnn: ['vision-domain'],
  unet: ['unet-model'], 'unet-block': ['unet'],
};
const sharedCalls = [];
let sharedDisk;
const sharedChat = async (prompt, validate) => {
  if (prompt.startsWith('Plan a technology browsing hierarchy')) {
    sharedCalls.push('plan');
    return verifiedReply({ groups: sharedGroups }, validate);
  }
  if (prompt.startsWith('Place observed technologies')) {
    sharedCalls.push('place');
    return verifiedReply({ assignments: inputBatch(prompt).map(item => ({
      id: item.id, parents: sharedPlacements[item.id],
      additionalParents: item.id === 'unet' ? ['cnn-topic', 'unet-block'] : [],
    })) }, validate);
  }
  sharedCalls.push(reviewPhase(prompt));
  return verifiedReply(noReviewEdits, validate);
};
const saveShared = async state => { sharedDisk = structuredClone(state); };
const sharedGraph = await organizeTechnologies(sharedConcepts, sharedMentions, [], emptyState(), sharedChat, saveShared, 2, () => {});
assert.equal(sharedGraph.concepts.filter(item => item.id === 'unet').length, 1);
assert.deepEqual(parentsOf(sharedGraph, 'unet'), ['cnn', 'seg']);
assert.deepEqual(parentsOf(sharedGraph, 'unet-block'), ['unet']);
assert.deepEqual(parentsOf(sharedGraph, 'cnn'), ['dl'], 'ordinary parents cannot replace the planned CNN architecture path');
assert(!sharedGraph.edges.some(edge => edge.source === 'unet' && edge.target === 'unet-block' && isHierarchyEdge(edge)),
  'a cyclic additional candidate is safely skipped');
assert.deepEqual(validateDag(sharedGraph.concepts, sharedGraph.edges), []);
const sharedNavigation = new GraphNavigation({ version: 1, updatedAt: '', concepts: sharedGraph.concepts, edges: sharedGraph.edges });
assert.deepEqual(sharedNavigation.pathTo('unet', ['cv', 'seg']), ['cv', 'seg', 'unet']);
assert.deepEqual(sharedNavigation.pathTo('unet', ['dl', 'cnn']), ['dl', 'cnn', 'unet']);
assert.equal(sharedGraph.concepts.find(item => item.id === 'unet').evidenceCount, 1);
assert.equal(sharedDisk.placementVersion, 2);
const explicitlyReviewedShared = materializeHierarchy(sharedConcepts, sharedMentions, [], {
  ...structuredClone(sharedDisk), assignments: { ...sharedDisk.assignments, unet: ['segmentation-topic'] },
  assignmentReasons: { ...sharedDisk.assignmentReasons, unet: 'The explicit source review retains this complete parent set.' },
});
assert.deepEqual(parentsOf(explicitlyReviewedShared, 'unet'), ['seg'], 'a reviewed complete parent set supersedes earlier additional candidates');
const legacyShared = structuredClone(sharedDisk);
delete legacyShared.placementVersion;
delete legacyShared.additionalAssignments;
const beforeSharedUpgrade = sharedCalls.length;
const upgradedShared = await organizeTechnologies(sharedConcepts, sharedMentions, [], legacyShared, sharedChat, saveShared, 2, () => {});
assert.deepEqual(sharedCalls.slice(beforeSharedUpgrade), ['place', 'review-structure', 'review-components']);
assert.deepEqual(parentsOf(upgradedShared, 'unet'), ['cnn', 'seg']);
assert.deepEqual(sharedDisk.groups, sharedGroups, 'placement migration preserves the successful group plan');
await organizeTechnologies(sharedConcepts, sharedMentions, [], structuredClone(sharedDisk),
  async () => assert.fail('A migrated multi-parent hierarchy must make zero model calls'), async () => {}, 2, () => {});
console.log('PASS planned shared identities: U-Net keeps one observed ID along segmentation and convolutional paths, cyclic additions are skipped, and old placement state upgrades without replanning');

const reviewBatchConcepts = Array.from({ length: 72 }, (_, index) => concept(`review-${index}`, `Recorded review method ${index}`, 'method'));
const reviewBatchMentions = reviewBatchConcepts.map(mention);
const reviewBatchState = {
  ...emptyState(), groups: structuredClone(simpleGroups),
  assignments: Object.fromEntries(reviewBatchConcepts.map(item => [item.id, ['methods']])),
};
let reviewCheckpoint, failReviewBatch = true, activeReviews = 0, reviewPeak = 0;
const checkpointCalls = [];
const checkpointChat = async (prompt, validate, options) => {
  const phase = reviewPhase(prompt);
  if (phase === 'review-structure') {
    checkpointCalls.push({ phase });
    assert.equal(options.thinking, 'disabled');
    return verifiedReply(noReviewEdits, validate);
  }
  const input = reviewBatch(prompt);
  const ids = input.map(item => item.id);
  checkpointCalls.push({ phase, ids });
  assert(ids.length <= 24);
  assert.equal(options.maxTokens, 16384);
  assert.equal(options.thinking, 'disabled');
  assert.equal(validate({ renames: [{ key: 'methods', name: 'Changed topic', summary: 'Forbidden local rename.' }], groupMoves: [], placements: [] }), false);
  assert.equal(validate({ renames: [], groupMoves: [{ key: 'methods', parent: 'learning' }], placements: [] }), false);
  const outside = reviewBatchConcepts.find(item => !ids.includes(item.id));
  assert.equal(validate({ renames: [], groupMoves: [], placements: [{ id: outside.id, parents: ['methods'], reason: 'Outside this input batch.' }] }), false);
  activeReviews++;
  reviewPeak = Math.max(reviewPeak, activeReviews);
  try {
    await new Promise(resolve => setTimeout(resolve, 5));
    if (ids.includes('review-24') && failReviewBatch) throw Error('Component review batch unavailable');
    return verifiedReply({ renames: [], groupMoves: [], placements: [{
      id: ids[0], parents: ['methods'], reason: `The source-supported placement was reviewed for ${ids[0]}.`,
    }] }, validate);
  } finally {
    activeReviews--;
  }
};
const saveReviewCheckpoint = async state => { reviewCheckpoint = structuredClone(state); };
await assert.rejects(organizeTechnologies(reviewBatchConcepts, reviewBatchMentions, [], structuredClone(reviewBatchState),
  checkpointChat, saveReviewCheckpoint, 1, () => {}), /Component review batch unavailable/);
assert.equal(reviewCheckpoint.structureReviewed, true);
assert.equal(reviewCheckpoint.reviewVersion, 4);
assert.notEqual(reviewCheckpoint.reviewed, true);
assert.deepEqual([...reviewCheckpoint.reviewedIds].sort(), reviewBatchConcepts.slice(0, 24).map(item => item.id).sort());
assert(reviewCheckpoint.assignmentReasons['review-0'].includes('review-0'));
const beforeReviewResume = checkpointCalls.length;
failReviewBatch = false;
const recoveredReview = await organizeTechnologies(reviewBatchConcepts, reviewBatchMentions, [], structuredClone(reviewCheckpoint),
  checkpointChat, saveReviewCheckpoint, 2, () => {});
const reviewResumeCalls = checkpointCalls.slice(beforeReviewResume);
assert(reviewResumeCalls.every(call => call.phase === 'review-components'), 'a saved structure review must survive a later component failure');
assert.deepEqual(reviewResumeCalls.flatMap(call => call.ids).sort(), reviewBatchConcepts.slice(24).map(item => item.id).sort());
assert.equal(new Set(reviewResumeCalls.flatMap(call => call.ids)).size, 48, 'only missing review IDs are retried once');
assert.equal(reviewPeak, 2, 'independent component batches use the requested concurrency');
assert.equal(activeReviews, 0);
assert.equal(reviewCheckpoint.reviewed, true);
assert.deepEqual([...reviewCheckpoint.reviewedIds].sort(), reviewBatchConcepts.map(item => item.id).sort());
for (const id of ['review-0', 'review-24', 'review-48']) {
  assert(reviewCheckpoint.assignmentReasons[id].includes(id), 'parallel successful batches retain every reviewed placement');
  assert(recoveredReview.edges.some(edge => edge.source === id && edge.reason.includes(id)));
}
await organizeTechnologies(reviewBatchConcepts, reviewBatchMentions, [], structuredClone(reviewCheckpoint),
  async () => assert.fail('A complete structure and component review must require zero model calls'), async () => {}, 2, () => {});
assert.equal(checkpointCalls.filter(call => call.phase === 'review-structure').length, 1);
console.log('PASS review checkpoints: a failed component batch preserves structure and completed IDs, retries only missing IDs concurrently without losing edits, then makes zero calls');

const splitConcepts = reviewBatchConcepts.slice(0, 4);
const splitState = {
  ...emptyState(), groups: structuredClone(simpleGroups),
  assignments: Object.fromEntries(splitConcepts.map(item => [item.id, ['methods']])),
};
const splitSizes = [];
let splitDisk;
await organizeTechnologies(splitConcepts, splitConcepts.map(mention), [], splitState, async (prompt, validate, options) => {
  if (reviewPhase(prompt) === 'review-structure') return verifiedReply(noReviewEdits, validate);
  const input = reviewBatch(prompt);
  splitSizes.push(input.length);
  assert.equal(options.maxTokens, 16384);
  assert.equal(options.thinking, 'disabled');
  if (input.length > 2) throw new OutputTruncated();
  return verifiedReply(noReviewEdits, validate);
}, async state => { splitDisk = structuredClone(state); }, 2, () => {});
assert.deepEqual(splitSizes.sort((a, b) => a - b), [2, 2, 4]);
assert.deepEqual([...splitDisk.reviewedIds].sort(), splitConcepts.map(item => item.id).sort());
assert.equal(splitDisk.reviewed, true);
await organizeTechnologies(splitConcepts, splitConcepts.map(mention), [], structuredClone(splitDisk),
  async () => assert.fail('Successfully subdivided component reviews must be cached'), async () => {}, 2, () => {});
console.log('PASS bounded component review: a truncated 16k batch splits into smaller evidence-preserving checkpoints and resumes with zero calls');

const structureState = {
  ...emptyState(), groups: structuredClone(simpleGroups),
  assignments: Object.fromEntries(methods.map(item => [item.id, ['methods']])),
};
const structureBudgets = [];
let structureDisk, structureComponents = 0;
await organizeTechnologies(methods, methods.map(mention), [], structuredClone(structureState), async (prompt, validate, options) => {
  if (reviewPhase(prompt) === 'review-components') {
    structureComponents++;
    assert.equal(options.maxTokens, 16384);
    assert.equal(options.thinking, 'disabled');
    return verifiedReply(noReviewEdits, validate);
  }
  structureBudgets.push(options);
  if (structureBudgets.length === 1) throw new OutputTruncated();
  return verifiedReply(noReviewEdits, validate);
}, async state => { structureDisk = structuredClone(state); }, 2, () => {});
assert.deepEqual(structureBudgets.map(options => options.maxTokens), [16384, 32768]);
assert(structureBudgets.every(options => options.thinking === 'disabled'));
assert.equal(structureComponents, 1);
assert.equal(structureDisk.structureReviewed, true);
assert.equal(structureDisk.reviewed, true);
await organizeTechnologies(methods, methods.map(mention), [], structuredClone(structureDisk),
  async () => assert.fail('A completed structure retry must be cached'), async () => {}, 2, () => {});
const permanentStructureBudgets = [];
let permanentStructureDisk;
await assert.rejects(organizeTechnologies(methods, methods.map(mention), [], structuredClone(structureState), async (prompt, _validate, options) => {
  assert.equal(reviewPhase(prompt), 'review-structure', 'component reviews must wait for a valid structure review');
  permanentStructureBudgets.push(options);
  throw new OutputTruncated();
}, async state => { permanentStructureDisk = structuredClone(state); }, 2, () => {}), OutputTruncated);
assert.deepEqual(permanentStructureBudgets.map(options => options.maxTokens), [16384, 32768]);
assert(permanentStructureBudgets.every(options => options.thinking === 'disabled'));
assert.notEqual(permanentStructureDisk.structureReviewed, true);
assert.notEqual(permanentStructureDisk.reviewed, true);
assert.deepEqual(permanentStructureDisk.groups, structureState.groups);
assert.deepEqual(permanentStructureDisk.assignments, structureState.assignments);
console.log('PASS structure review budget: truncation retries once from 16k to 32k without thinking, retains resumable state on failure, and caches a successful retry');

const identityConcepts = [
  concept('first-match', 'First observed method', 'method', { aliases: ['Shared label', 'Null fallback'] }),
  concept('later-canonical', 'Shared label', 'method'),
  concept('explicit-match', 'Explicit observed method', 'method'),
  concept('empty-id-fallback', 'Empty ID fallback', 'method'),
  concept('previously-reviewed', 'Reviewed method', 'method'),
];
const identityState = {
  ...emptyState(), reviewVersion: 4, reviewedIds: identityConcepts.map(item => item.id),
  groups: [
    { key: 'identity-root', name: 'Hierarchy navigation', type: 'domain', parent: null, summary: 'Organizes recorded methods.' },
    { key: 'alias-parent', name: 'Alias family', type: 'topic', parent: 'identity-root', summary: 'Organizes an observed method family.' },
    { key: 'alias-match', name: ' Shared_label ', type: 'topic', parent: 'alias-parent', summary: 'Reuses the first matching observed alias.' },
    { key: 'null-match', name: 'Null fallback', type: 'topic', parent: 'identity-root', existingConceptId: null, summary: 'Null IDs use the name lookup.' },
    { key: 'explicit-match', name: 'Shared label', type: 'topic', parent: 'identity-root', existingConceptId: 'explicit-match', summary: 'An explicit ID has priority over its name.' },
    { key: 'empty-match', name: 'Empty ID fallback', type: 'topic', parent: 'identity-root', existingConceptId: '', summary: 'Empty explicit IDs retain nullish precedence.' },
    { key: 'reviewed-match', name: 'Reviewed method', type: 'topic', parent: 'identity-root', summary: 'Reuses an observed method.' },
    { key: 'rename-topic', name: 'Fresh inferred topic', type: 'topic', parent: 'identity-root', summary: 'An inferred topic available for review.' },
    { key: 'pinned-topic', name: 'Pinned inferred topic', type: 'topic', parent: 'identity-root', summary: 'A topic referenced by a user relationship.' },
  ],
  assignments: {
    'first-match': ['rename-topic', 'pinned-topic'],
    'later-canonical': ['alias-match', 'null-match', 'explicit-match'],
    'explicit-match': ['alias-parent'],
    'empty-id-fallback': ['empty-match'],
    'previously-reviewed': ['reviewed-match'],
  },
  additionalAssignments: { 'first-match': ['extra-parent', 'alias-parent'], 'previously-reviewed': ['extra-parent'] },
  assignmentReasons: { 'previously-reviewed': 'The earlier source review confirmed this placement.' },
};
const identityOriginal = JSON.stringify({ identityConcepts, identityState });
const pinnedIdentity = concept('pinned-identity', 'Pinned inferred topic', 'topic', { origin: 'inferred' });
let identityReviewCalls = 0;
await reviewHierarchy(identityConcepts, identityConcepts.map(mention), structuredClone(identityState), async (prompt, validate, options) => {
  identityReviewCalls++;
  assert.equal(reviewPhase(prompt), 'review-structure');
  assert.equal(options.thinking, 'disabled');
  const catalog = JSON.parse(prompt.split('CATALOG:\n')[1]);
  const suppliedGroups = JSON.parse(prompt.split('GROUPS:\n')[1].split('\nCATALOG:')[0]);
  const entries = new Map(catalog.map(item => [item.id, item]));
  assert.deepEqual(entries.get('first-match').parents, ['alias-parent', 'identity-root', 'extra-parent']);
  assert.deepEqual(entries.get('later-canonical').parents, ['alias-match', 'null-match', 'explicit-match']);
  assert.deepEqual(entries.get('explicit-match').parents, ['identity-root']);
  assert.deepEqual(entries.get('empty-id-fallback').parents, ['empty-match']);
  assert.deepEqual(entries.get('previously-reviewed').parents, ['reviewed-match']);
  const groupsByKey = new Map(suppliedGroups.map(group => [group.key, group]));
  assert.equal(groupsByKey.get('alias-match').canRename, false);
  assert.equal(groupsByKey.get('null-match').canRename, false);
  assert.equal(groupsByKey.get('explicit-match').canRename, false);
  assert.equal(groupsByKey.get('empty-match').canRename, true);
  assert.equal(groupsByKey.get('pinned-topic').canRename, false);
  return verifiedReply(noReviewEdits, validate);
}, () => {}, [pinnedIdentity]);
assert.equal(identityReviewCalls, 1);
assert.equal(JSON.stringify({ identityConcepts, identityState }), identityOriginal);
console.log('PASS indexed review identities: first matching alias precedes a later canonical name, explicit/null/empty IDs preserve precedence and reviewed/additional parents retain their behavior');

await reviewHierarchy(identityConcepts, identityConcepts.map(mention), structuredClone(identityState), async (prompt, validate, options) => {
  assert.equal(reviewPhase(prompt), 'review-structure');
  assert.equal(options.thinking, 'disabled');
  const rename = (key, name) => ({ renames: [{ key, name, summary: 'A proposed source-grounded scope correction.' }], groupMoves: [], placements: [] });
  assert.equal(validate(rename('alias-match', 'Renamed observed identity')), false);
  assert.equal(validate(rename('explicit-match', 'Renamed explicit identity')), false);
  assert.equal(validate(rename('pinned-topic', 'Renamed user topic')), false);
  assert.equal(validate(rename('rename-topic', 'Null_fallback')), false, 'the newly proposed name must immediately resolve through the observed alias index');
  assert.equal(validate(rename('rename-topic', 'Shared label')), false);
  assert.equal(validate(rename('rename-topic', 'A specific inferred scope')), true);
  assert.equal(validate(rename('empty-match', 'A renamed empty-ID group')), true, 'explicit empty strings keep the previous falsy-identity behavior');
  return verifiedReply(noReviewEdits, validate);
}, () => {}, [pinnedIdentity]);
assert.equal(JSON.stringify({ identityConcepts, identityState }), identityOriginal);
console.log('PASS indexed review rename protection: observed and explicit identities, new-name alias collisions and user-protected topics retain their guards without changing empty-ID behavior');

const domainHintConcepts = [
  concept('mathematics', 'Mathematics', 'domain'),
  concept('physics', 'Physics', 'domain', { aliases: ['Physics foundations'] }),
  concept('robotics', 'Robotics', 'domain'),
  concept('alphabet', 'Alphabet', 'domain'),
  concept('cardinality', 'Cardinality', 'domain'),
  concept('empty-set', 'Empty set', 'domain'),
  concept('subset', 'Subset', 'domain'),
  concept('peano', 'Peano axioms', 'domain'),
  concept('force', 'Force', 'domain'),
  concept('electric-field', 'Electric field', 'domain'),
  concept('atomic-structure', 'Atomic structure', 'domain'),
  concept('robot-kinematics', 'Robot kinematics', 'method'),
];
const domainHintGroups = [
  { key: 'math', name: 'Mathematics', type: 'domain', parent: null, existingConceptId: 'mathematics', summary: 'Organizes observed mathematical foundations.' },
  { key: 'math-sets', name: 'Set theory', type: 'topic', parent: 'math', summary: 'Organizes set definitions and operations.' },
  { key: 'math-axioms', name: 'Arithmetic foundations', type: 'topic', parent: 'math', summary: 'Organizes the axioms of arithmetic.' },
  { key: 'alphabet-topic', name: 'Alphabet', type: 'topic', parent: 'math-sets', existingConceptId: 'alphabet', summary: 'A named collection of symbols.' },
  { key: 'physics', name: 'Physics', type: 'domain', parent: null, existingConceptId: 'physics', summary: 'Organizes the recorded physical subjects.' },
  { key: 'mechanics', name: 'Mechanics', type: 'topic', parent: 'physics', summary: 'Organizes motion and forces.' },
  { key: 'electromagnetism', name: 'Electromagnetism', type: 'topic', parent: 'physics', summary: 'Organizes electric and magnetic fields.' },
  { key: 'atomic-physics', name: 'Atomic physics', type: 'topic', parent: 'physics', summary: 'Organizes atomic structure.' },
  { key: 'robotics', name: 'Robotics', type: 'domain', parent: null, existingConceptId: 'robotics', summary: 'Organizes robot mechanisms and motion.' },
];
const domainHintPlacements = {
  mathematics: ['math'], physics: ['physics'], robotics: ['robotics'],
  alphabet: ['alphabet-topic'], cardinality: ['math-sets'], 'empty-set': ['math-sets'], subset: ['math-sets'], peano: ['math-axioms'],
  force: ['mechanics'], 'electric-field': ['electromagnetism'], 'atomic-structure': ['atomic-physics'], 'robot-kinematics': ['robotics'],
};
const domainHintOriginal = JSON.stringify({ domainHintConcepts, domainHintGroups });
let domainHintDisk, sawDomainHintStructure = false;
const domainHintGraph = await organizeTechnologies(domainHintConcepts, domainHintConcepts.map(mention), [], emptyState(), async (prompt, validate) => {
  if (prompt.startsWith('Plan a technology browsing hierarchy')) {
    for (const subject of ['Physics', 'Electronics', 'Embedded systems', 'Robotics', 'Programming', 'Mathematics']) assert(prompt.includes(subject));
    for (const family of ['gradient-based', 'evolutionary', 'constrained', 'multi-objective', 'combinatorial', 'spectral-analysis', 'filtering', 'combinational-module']) assert(prompt.includes(family));
    assert(prompt.includes('including domain, is a hint'));
    assert(prompt.includes('Motion, force, electromagnetism and atomic structure'));
    assert(!prompt.includes('10-60'), 'group count follows the actual multidisciplinary catalog');
    return verifiedReply({ groups: domainHintGroups }, validate);
  }
  if (prompt.startsWith('Place observed technologies')) return verifiedReply({ assignments: inputBatch(prompt).map(item => ({ id: item.id, parents: domainHintPlacements[item.id] })) }, validate);
  if (reviewPhase(prompt) === 'review-structure') {
    sawDomainHintStructure = true;
    assert(prompt.includes('including domain, is a hint'));
    assert(prompt.includes('Definitions, operators, named sets and axioms'));
    assert(prompt.includes('Motion, force, electromagnetism and atomic structure'));
  }
  return verifiedReply(noReviewEdits, validate);
}, async state => { domainHintDisk = structuredClone(state); }, 2, () => {});
assert(sawDomainHintStructure);
for (const id of ['mathematics', 'physics', 'robotics']) assert.deepEqual(parentsOf(domainHintGraph, id), []);
const domainHintTopics = new Map(domainHintGraph.concepts.map(item => [item.name, item.id]));
for (const id of ['alphabet', 'cardinality', 'empty-set', 'subset']) assert.deepEqual(parentsOf(domainHintGraph, id), [domainHintTopics.get('Set theory')]);
assert.deepEqual(parentsOf(domainHintGraph, 'peano'), [domainHintTopics.get('Arithmetic foundations')]);
assert.deepEqual(parentsOf(domainHintGraph, 'force'), [domainHintTopics.get('Mechanics')]);
assert.deepEqual(parentsOf(domainHintGraph, 'electric-field'), [domainHintTopics.get('Electromagnetism')]);
assert.deepEqual(parentsOf(domainHintGraph, 'atomic-structure'), [domainHintTopics.get('Atomic physics')]);
assert.deepEqual(parentsOf(domainHintGraph, 'robot-kinematics'), ['robotics']);
assert(domainHintDisk.groups.every(group => !group.key.startsWith('observed-domain-')));
assert.equal(domainHintDisk.groups.find(group => group.key === 'alphabet-topic').type, 'topic');
assert.equal(domainHintDisk.groups.find(group => group.key === 'alphabet-topic').parent, 'math-sets');
for (const id of ['physics', 'robotics']) assert.equal(domainHintGraph.concepts.find(item => item.id === id).organizationRole, 'domain');
const domainHintNavigation = new GraphNavigation({ version: 1, updatedAt: '', concepts: domainHintGraph.concepts, edges: domainHintGraph.edges });
assert.deepEqual([...domainHintNavigation.roots].sort(), ['mathematics', 'physics', 'robotics']);
assert.equal(JSON.stringify({ domainHintConcepts, domainHintGroups }), domainHintOriginal);
assert.deepEqual(validateDag(domainHintGraph.concepts, domainHintGraph.edges), []);
await organizeTechnologies(domainHintConcepts, domainHintConcepts.map(mention), [], structuredClone(domainHintDisk),
  async () => assert.fail('A completed multidisciplinary hierarchy must be cached'), async () => {}, 2, () => {});
console.log('PASS multidisciplinary domain hints: mathematical definitions keep their topic parents, physical concepts follow Physics, genuine Physics/Robotics roots remain, and completed state resumes with zero calls');

const previousDomainPlan = {
  ...structuredClone(domainHintDisk),
  groups: [...structuredClone(domainHintDisk.groups), {
    key: 'observed-domain-cardinality', name: 'Cardinality', type: 'domain', parent: null,
    existingConceptId: 'cardinality', summary: 'The retained description of the previously organized cardinality concept.',
  }],
};
const previousDomainGraph = materializeHierarchy(domainHintConcepts, domainHintConcepts.map(mention), [], previousDomainPlan);
const previousDomainLeaf = previousDomainGraph.concepts.find(item => item.id === 'cardinality');
assert.equal(previousDomainLeaf.organizationRole, 'domain');
assert.deepEqual(parentsOf(previousDomainGraph, 'cardinality'), []);
const previousObserved = previousDomainGraph.concepts.filter(item => item.origin !== 'inferred');
const previousObservedSnapshot = JSON.stringify(previousObserved);
const reassignedDomainGraph = materializeHierarchy(previousObserved, domainHintConcepts.map(mention), [], structuredClone(domainHintDisk));
const reassignedDomainLeaf = reassignedDomainGraph.concepts.find(item => item.id === 'cardinality');
const expectedReassignedLeaf = { ...previousDomainLeaf };
delete expectedReassignedLeaf.organizationRole;
assert.deepEqual(reassignedDomainLeaf, expectedReassignedLeaf, 'removing the stale role preserves the complete observed record, including summary, type, ID, score and evidence counts');
assert.deepEqual(parentsOf(reassignedDomainGraph, 'cardinality'), [domainHintTopics.get('Set theory')]);
for (const id of ['mathematics', 'physics', 'robotics']) {
  assert.equal(reassignedDomainGraph.concepts.find(item => item.id === id).organizationRole, 'domain');
  assert.deepEqual(parentsOf(reassignedDomainGraph, id), []);
}
assert.equal(JSON.stringify(previousObserved), previousObservedSnapshot, 'role cleanup does not mutate the input records');
console.log('PASS stale domain role cleanup: a former definition root moves into Mathematics without its old domain role, retains its observed record and summary, and preserves planned broad-domain roles');
