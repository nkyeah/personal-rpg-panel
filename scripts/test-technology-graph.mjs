import assert from 'node:assert/strict';
import { mkdir, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const outdir = '.tmp-tests';
const outfile = `${outdir}/technologyGraph.mjs`;

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
await esbuild.build({ entryPoints: ['src/technologyGraph.ts'], bundle: true, format: 'esm', platform: 'node', outfile });

const {
	applyOverrides,
	calculateProficiency,
	cosineSimilarity,
	interleaveGroups,
	layoutDag,
	preprocessSourceContent,
	evidenceContext,
	removeTransitiveEdges,
	runWithConcurrency,
	shouldAnalyzeFile,
	technologyId,
	validateDag,
	wouldCreateCycle,
} = await import(pathToFileURL(outfile).href);

const concepts = ['computer-vision', 'detection', 'yolov8'].map((id) => ({
	id,
	name: id,
	type: 'technology',
	aliases: [],
	documentCount: 1,
	evidenceCount: 1,
	proficiencyScore: 5,
	lastSeenAt: '2026-09-19T00:00:00.000Z',
}));
const edges = [
	{ source: 'yolov8', target: 'detection', type: 'subtask_of', confidence: 0.9, origin: 'llm' },
	{ source: 'detection', target: 'computer-vision', type: 'subtask_of', confidence: 0.9, origin: 'llm' },
	{ source: 'yolov8', target: 'computer-vision', type: 'subtask_of', confidence: 0.7, origin: 'llm' },
];

assert.equal(technologyId('C++'), 'c-plusplus');
assert.equal(Math.round(cosineSimilarity([1, 0], [1, 0]) * 100), 100);
assert.equal(removeTransitiveEdges(edges).length, 2);
assert.equal(wouldCreateCycle(edges, { source: 'computer-vision', target: 'yolov8', type: 'related', confidence: 1, origin: 'user' }), false);
assert.equal(wouldCreateCycle(edges, { source: 'computer-vision', target: 'yolov8', type: 'subdomain_of', confidence: 1, origin: 'user' }), true);
assert.deepEqual(validateDag(concepts, removeTransitiveEdges(edges)), []);
assert.equal(layoutDag(concepts, edges).length, 3);

const overridden = applyOverrides(edges, {
	version: 1,
	aliases: {},
	forcedEdges: [{ source: 'computer-vision', target: 'yolov8', type: 'subdomain_of', confidence: 1, origin: 'user' }],
	blockedEdges: [{ source: 'yolov8', target: 'computer-vision', type: 'subtask_of' }],
});
assert.equal(overridden.some((edge) => edge.type === 'subdomain_of'), false);

const score = calculateProficiency([
	{ id: 'm1', fileId: 'f1', filePath: 'a.py', rawName: 'torch', candidateName: 'PyTorch', type: 'framework', evidenceLevel: 'implemented', confidence: 1, evidence: 'model', discoveredAt: new Date().toISOString() },
]);
assert.ok(score > 7);

const excalidraw = `---
excalidraw-plugin: parsed
tags: [excalidraw]
---
==⚠ Switch to EXCALIDRAW VIEW. ⚠==
# Excalidraw Data
## Text Elements
PyTorch is used for the model. ^JdPObVp4

Brain-computer interface research ^kWZvh7I6

## Embedded Files
hash: [[image.png]]

%%
## Drawing
\`\`\`compressed-json
TOKEN_HEAVY_LAYOUT_DATA
\`\`\`
%%`;
const extractedText = preprocessSourceContent('Excalidraw/research.md', excalidraw);
assert.match(extractedText, /PyTorch is used for the model/);
assert.match(extractedText, /Brain-computer interface research/);
assert.doesNotMatch(extractedText, /JdPObVp4|Embedded Files|TOKEN_HEAVY_LAYOUT_DATA|EXCALIDRAW VIEW/);
const withPrefix = excalidraw.replace('# Excalidraw Data', '# Research notes\nA handwritten explanation of semantic segmentation.\n\n# Excalidraw Data');
assert.match(preprocessSourceContent('Excalidraw/research.md', withPrefix), /handwritten explanation of semantic segmentation/);
assert.match(evidenceContext('Evolutionary optimization uses tournament selection for parent candidates.', 'tournament selection'), /Evolutionary optimization/);
assert.equal(evidenceContext('A note about CNNs.', 'unrelated evidence'), undefined);

const ordinaryMarkdown = '# Notes\nKeep the whole document.\n## Drawing\nThis is a normal heading.';
assert.equal(preprocessSourceContent('notes.md', ordinaryMarkdown), ordinaryMarkdown);

assert.deepEqual(
	interleaveGroups([['a1', 'a2', 'a3'], ['b1'], ['c1', 'c2']]),
	['a1', 'b1', 'c1', 'a2', 'c2', 'a3'],
);

let activeWorkers = 0;
let maximumWorkers = 0;
const processed = [];
await runWithConcurrency(['a', 'b', 'c', 'd', 'e'], 2, async (item) => {
	activeWorkers += 1;
	maximumWorkers = Math.max(maximumWorkers, activeWorkers);
	await new Promise((resolve) => setTimeout(resolve, 5));
	processed.push(item);
	activeWorkers -= 1;
});
assert.equal(maximumWorkers, 2);
assert.deepEqual(new Set(processed), new Set(['a', 'b', 'c', 'd', 'e']));

const analyzedFile = { id: 'f1', path: 'notes.md', hash: 'same', modifiedTime: 10, size: 20, status: 'analyzed' };
assert.equal(shouldAnalyzeFile(analyzedFile, { modifiedTime: 10, size: 20 }, false), false);
assert.equal(shouldAnalyzeFile(analyzedFile, { modifiedTime: 11, size: 20, hash: 'same' }, false), false);
assert.equal(shouldAnalyzeFile({ ...analyzedFile, status: 'pending' }, { modifiedTime: 10, size: 20 }, false), true);
assert.equal(shouldAnalyzeFile({ ...analyzedFile, status: 'failed' }, { modifiedTime: 10, size: 20 }, false), true);
assert.equal(shouldAnalyzeFile(analyzedFile, { modifiedTime: 10, size: 20 }, true), true);

await rm(outdir, { recursive: true, force: true });
console.log('technology graph tests passed');
