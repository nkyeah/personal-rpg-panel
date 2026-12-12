import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import esbuild from 'esbuild';

await mkdir('.tmp-resolution',{recursive:true});
const entitySource = await readFile('src/entityResolution.ts', 'utf8');
await esbuild.build({
  stdin:{contents:entitySource + '\nexport {TERMS as termsForTests};',resolveDir:resolve('src'),loader:'ts'},
  bundle:true,format:'esm',platform:'node',outfile:'.tmp-resolution/entities.mjs',
});
await esbuild.build({
  stdin:{contents:"export * from './src/graphConsolidation'; export {OutputTruncated} from './src/requestQueue';",resolveDir:process.cwd(),loader:'ts'},
  bundle:true,format:'esm',platform:'node',outfile:'.tmp-resolution/consolidation.mjs',
});
const e=await import(pathToFileURL(resolve('.tmp-resolution/entities.mjs')).href);
const {consolidateGraph,catalogSignature,OutputTruncated}=await import(pathToFileURL(resolve('.tmp-resolution/consolidation.mjs')).href);
let passed=0;
const test=(name,fn)=>{fn();passed++;console.log(`PASS ${name}`);};
const concept=(id,name,type='method')=>({id,name,type,aliases:[],documentCount:1,evidenceCount:1,proficiencyScore:0,lastSeenAt:''});
const mention=(rawName,type='method',evidence=rawName)=>({id:rawName,fileId:'file',filePath:'test.md',rawName,candidateName:rawName,type,evidenceLevel:'mentioned',confidence:0.99,evidence,discoveredAt:''});

test('indexed canonical lookup matches the original first-match scan for all terms, aliases and normalized spellings', () => {
  const values = e.termsForTests.flatMap(([name, , aliases]) => [name, ...aliases]);
  values.push('', 'Unknown technology', 'CV', 'nn.Conv2d', 'YOLOv10', 'Ｓｅｌｆ＿Ａｔｔｅｎｔｉｏｎ');
  for (const value of values.flatMap(name => [name, name.toUpperCase(), ' ' + name + ' '])) {
    const key = e.nameKey(value);
    const term = e.termsForTests.find(([name, , aliases]) => [name, ...aliases].some(alias => e.nameKey(alias) === key));
    assert.deepEqual(e.canonicalTerm(value), term ? { name: term[0], type: term[1] } : undefined, value);
  }
});

test('canonical lookups return isolated plain objects across aliases and repeated calls', () => {
  const first = e.canonicalTerm('CNN');
  const second = e.canonicalTerm('卷积神经网络');
  assert.notStrictEqual(first, second);
  assert.deepEqual(Object.keys(first), ['name', 'type']);
  first.name = 'Mutated caller name';
  first.type = 'Mutated caller type';
  assert.deepEqual(second, { name: 'Convolutional Neural Network', type: 'model' });
  assert.deepEqual(e.canonicalTerm('CNN'), second);
  assert.notStrictEqual(e.canonicalTerm('CNN'), second);
});

const collisionLookupSource = entitySource.replace('const TERMS: Array<[string, string, string[]]> = [',
  "const TERMS: Array<[string, string, string[]]> = [\n['First matching term', 'method', ['shared lookup']],\n['Second matching term', 'model', ['ＳＨＡＲＥＤ＿ＬＯＯＫＵＰ']],");
assert.notEqual(collisionLookupSource, entitySource);
const collisionLookupCode = await esbuild.transform(collisionLookupSource, { loader: 'ts', format: 'esm' });
const collisionLookup = await import('data:text/javascript;base64,' + Buffer.from(collisionLookupCode.code).toString('base64'));
test('normalized alias collisions keep the first TERMS entry and preserve NFKC and separator behavior', () => {
  for (const name of ['shared lookup', 'SHARED_LOOKUP', 'ＳＨＡＲＥＤ＿ＬＯＯＫＵＰ', 'shared—lookup']) {
    assert.deepEqual(collisionLookup.canonicalTerm(name), { name: 'First matching term', type: 'method' });
  }
  assert.deepEqual(collisionLookup.canonicalTerm('Second matching term'), { name: 'Second matching term', type: 'model' });
});

test('merge verification includes the surrounding source context',()=>{
  const cs=[concept('first','Selection'),concept('second','Selection method')];
  const context='Evolutionary optimization chooses individuals from a population.';
  const prompt=e.buildMergeVerificationPrompt([{ids:['first','second'],confidence:0.99}],cs,[{...mention('Selection'),conceptId:'first',context}]);
  assert(prompt.includes(context));
  assert(prompt.includes('"quote":"Selection"'));
  assert(prompt.includes('"context":'));
});

test('context changes invalidate normalization while legacy missing context stays valid',()=>{
  const cs=[concept('first','Selection')];
  const legacy={...mention('Selection'),conceptId:'first'};
  assert.equal(catalogSignature(cs,[legacy]),catalogSignature(cs,[{...legacy,context:''}]));
  assert.notEqual(catalogSignature(cs,[legacy]),catalogSignature(cs,[{...legacy,context:'A policy selects actions.'}]));
  assert.notEqual(catalogSignature(cs,[{...legacy,context:'A policy selects actions.'}]),catalogSignature(cs,[{...legacy,context:'An evolutionary operator selects individuals.'}]));
});

test('Chinese and English self-attention resolve to one identity',()=>{
  const a=e.canonicalizeMention(mention('自注意力机制'));
  assert.equal(a.candidateName,'Self-Attention');
  assert.equal(e.exactConcept(a,[concept('self','Self-Attention')])?.id,'self');
});
test('punctuation does not erase C++, C#, C distinctions',()=>{
  assert.notEqual(e.nameKey('C++'),e.nameKey('C'));assert.notEqual(e.nameKey('C#'),e.nameKey('C++'));
  assert.equal(e.nameKey('YOLO v8'),e.nameKey('YOLO-v8'));
});
for(const [left,right,type] of [['YOLO','YOLOv8','model'],['YOLOv8','YOLOv9','model'],['LoRA','QLoRA','method'],['Image Segmentation','Semantic Segmentation','task'],['Depthwise Convolution','Depthwise Separable Convolution','method'],['C','C++','language']]) {
  test(`protect ${left} != ${right}`,()=>assert.equal(e.compatibleEntities(concept('a',left,type),concept('b',right,type)),false));
}
test('ambiguous CV requires contextual resolution',()=>assert.equal(e.exactConcept(mention('CV','domain'),[concept('cv','CV','domain')]),undefined));
test('same unknown name with a different type requires evidence review',()=>assert.equal(e.exactConcept(mention('Actor','method'),[concept('actor','Actor','model')]),undefined));

test('canonical names take precedence over an alias on another entity',()=>{
  const expanded={...concept('expanded','Variational Autoencoder','model'),aliases:['VAE']};
  const abbreviated=concept('abbreviated','VAE','model');
  assert.equal(e.exactConcept(mention('VAE','model'),[expanded,abbreviated])?.id,'abbreviated');
  assert.equal(e.exactConcept(mention('VAE','model'),[abbreviated,expanded])?.id,'abbreviated');
});

test('an alias shared by several compatible entities remains unresolved',()=>{
  const first={...concept('first','First operator'),aliases:['Shared operator']};
  const second={...concept('second','Second operator'),aliases:['Shared operator']};
  assert.equal(e.exactConcept(mention('Shared operator'),[first,second]),undefined);
  assert.equal(e.exactConcept(mention('Shared operator'),[second,first]),undefined);
});

test('duplicate canonical names remain unresolved until consolidation',()=>{
  assert.equal(e.exactConcept(mention('Custom operator'),[
    concept('first','Custom operator'),concept('second','Custom operator'),
  ]),undefined);
});

test('known Chinese concept names resolve before their stored name is migrated',()=>{
  const input=e.canonicalizeMention(mention('Self Attention'));
  assert.equal(e.exactConcept(input,[concept('legacy','自注意力')])?.id,'legacy');
});

test('dimension-specific convolution translations share one identity per dimension',()=>{
  for(const [chinese,english]of [['一维卷积','1D Convolution'],['二维卷积','2D Convolution'],['三维卷积','3D Convolution']]){
    const input=e.canonicalizeMention(mention(chinese));
    assert.equal(input.candidateName,english);
    assert.equal(e.exactConcept(input,[concept('known',english)])?.id,'known');
    assert.equal(e.applyMergeProposals([concept('a',chinese),concept('b',english)],[{ids:['a','b'],confidence:1}]).concepts.length,1);
  }
});

test('dimensional convolution operators retain different dimensions and API identities',()=>{
  assert.equal(e.compatibleEntities(concept('a','1D Convolution'),concept('b','2D Convolution')),false);
  assert.equal(e.compatibleEntities(concept('a','2D Convolution'),concept('b','3D Convolution')),false);
  assert.equal(e.canonicalTerm('Conv2d'),undefined);
  assert.equal(e.canonicalTerm('nn.Conv2d'),undefined);
});

test('2D pointwise and 1x1 convolution spellings share one standard identity', () => {
  for (const name of ['Pointwise Convolution', '逐点卷积', '1x1 Convolution', '1 x 1 convolution', '1×1卷积', '1*1卷积', '1\\*1卷积', '1\\*1 convolution']) {
    const input = e.canonicalizeMention(mention(name));
    assert.equal(input.candidateName, 'Pointwise Convolution');
    assert.equal(e.exactConcept(input, [concept('pointwise', 'Pointwise Convolution')])?.id, 'pointwise');
  }
});

test('pointwise aliases preserve dimensions, spatial kernels, other convolution methods and the Conv2d API', () => {
  const pointwise = concept('pointwise', 'Pointwise Convolution');
  for (const name of ['1D Convolution', '3D Convolution', '1D Pointwise Convolution', '3D Pointwise Convolution', '1x1x1 Convolution', '3x3 Convolution', 'Convolution', 'Depthwise Convolution', 'Depthwise Separable Convolution', 'Conv2d']) {
    assert.equal(e.compatibleEntities(pointwise, concept('other', name)), false, name);
    assert.notEqual(e.canonicalizeMention(mention(name)).candidateName, pointwise.name);
  }
  assert.equal(e.canonicalizeMention({ ...mention('nn.Conv2d'), candidateName: '1x1 Convolution' }).candidateName, 'nn.Conv2d');
  assert.deepEqual(e.cleanConceptAliases({ ...pointwise, aliases: ['1x1 Convolution', 'Conv2d'] }).aliases, ['1x1 Convolution']);
});

const pointwiseConcepts = [concept('pointwise', 'Pointwise Convolution'), concept('one-by-one', '1x1 Convolution')]
  .map(c => ({ ...c, displayTier: 'detail' }));
const pointwiseMentions = [
  { ...mention('逐点卷积'), conceptId: 'pointwise', filePath: 'Notes/depthwise.md', evidence: '逐点卷积负责通道组合。' },
  { ...mention('1\\*1卷积'), conceptId: 'one-by-one', filePath: 'Notes/cnn.md', evidence: '1\\*1卷积的长和宽是1，深度等于图像通道数。' },
];
const mergedPointwise = await consolidateGraph(pointwiseConcepts, pointwiseMentions, [],
  { version: 1, aliases: {}, forcedEdges: [], blockedEdges: [] }, async () => ({ groups: [] }));
test('pointwise consolidation preserves the source identity redirect and all original evidence', () => {
  assert.equal(mergedPointwise.concepts.length, 1);
  assert.equal(mergedPointwise.concepts[0].name, 'Pointwise Convolution');
  assert.equal(new Set(mergedPointwise.mentions.map(m => m.conceptId)).size, 1);
  assert.deepEqual(mergedPointwise.mentions.map(m => [m.rawName, m.evidence]), pointwiseMentions.map(m => [m.rawName, m.evidence]));
});

test('known layer APIs keep their identity when suggested names describe a mathematical operation',()=>{
  for(const [api,operation]of [['Conv2d','2D Convolution'],['nn.Conv2d','Convolution'],['AdaptiveAvgPool2d','Adaptive Average Pooling']]){
    const input={...mention(api),candidateName:operation};
    assert.equal(e.canonicalizeMention(input).candidateName,api);
    assert.equal(e.compatibleEntities(concept('api',api),concept('operation',operation)),false);
  }
});

test('unqualified element-wise multiplication names share the Hadamard product identity', () => {
  for (const name of ['Hadamard product', '哈达玛积', '哈达马积', '逐元素乘', '逐元素乘法', 'Element-wise multiplication', 'elementwise multiplication', 'element wise multiplication', 'Element-wise product']) {
    assert.equal(e.canonicalizeMention(mention(name)).candidateName, 'Hadamard Product');
    assert.equal(e.exactConcept(e.canonicalizeMention(mention(name)), [concept('hadamard', 'Hadamard Product')])?.id, 'hadamard');
  }
});

test('Hadamard aliases preserve qualified channel, broadcast and generic tensor multiplication variants', () => {
  const variants = ['Channel-wise Multiplication', 'Broadcast Multiplication', 'Tensor Multiplication', '通道加权乘', '张量广播乘'];
  const concepts = [concept('elementwise', 'Element-wise multiplication'), concept('hadamard', 'Hadamard product'),
    ...variants.map((name, index) => concept('variant-' + index, name))];
  for (const name of variants) {
    assert.equal(e.canonicalTerm(name), undefined);
    assert.equal(e.canonicalizeMention(mention(name)).candidateName, name);
  }
  assert.deepEqual(e.deterministicMergeProposals(concepts).map(group => group.ids), [['elementwise', 'hadamard']]);
});

test('element-wise library APIs remain separate from the Hadamard mathematical operation', () => {
  for (const api of ['torch.mul', 'torch.mul()', 'torch.multiply', 'np.multiply', 'numpy.multiply()', 'Tensor.mul', 'Tensor.mul_', 'torch.Tensor.mul']) {
    assert.equal(e.canonicalTerm(api), undefined);
    assert.equal(e.canonicalizeMention({ ...mention(api), candidateName: 'Element-wise multiplication' }).candidateName, api);
    assert.equal(e.compatibleEntities(concept('api', api), concept('hadamard', 'Hadamard Product')), false);
    assert.equal(e.compatibleEntities(concept('hadamard', '逐元素乘'), concept('api', api)), false);
    assert.deepEqual(e.cleanConceptAliases({ ...concept('hadamard', 'Hadamard Product'), aliases: [api, '逐元素乘'] }).aliases, ['逐元素乘']);
    assert.deepEqual(e.cleanConceptAliases({ ...concept('api', api), aliases: ['Hadamard product', 'Element-wise multiplication'] }).aliases, []);
  }
});

const multiplicationConcepts = [
  concept('elementwise', 'Element-wise multiplication'), concept('hadamard', 'Hadamard product'),
  concept('tensor', 'Tensor Multiplication'), concept('broadcast', 'Broadcast Multiplication'),
  concept('channel', 'Channel-wise Multiplication'), concept('torch-mul', 'torch.mul'),
].map(c => ({ ...c, displayTier: 'detail' }));
const multiplicationMentions = multiplicationConcepts.map(c => ({ ...mention(c.name), conceptId: c.id }));
const mergedMultiplication = await consolidateGraph(multiplicationConcepts, multiplicationMentions, [],
  { version: 1, aliases: {}, forcedEdges: [], blockedEdges: [] }, async () => ({ groups: [] }));
test('consolidation merges the generic Hadamard synonyms while preserving tensor variants, APIs and every quote', () => {
  assert.equal(mergedMultiplication.concepts.length, 5);
  assert.equal(mergedMultiplication.concepts.filter(c => c.name === 'Hadamard Product').length, 1);
  for (const id of ['tensor', 'broadcast', 'channel', 'torch-mul']) assert(mergedMultiplication.concepts.some(c => c.id === id));
  assert.deepEqual(mergedMultiplication.mentions.map(m => [m.id, m.evidence]), multiplicationMentions.map(m => [m.id, m.evidence]));
  assert.equal(new Set(mergedMultiplication.mentions.slice(0, 2).map(m => m.conceptId)).size, 1);
});

test('conflicting operation and API aliases are removed while genuine names remain',()=>{
  const operation={...concept('operation','2D Convolution'),aliases:['二维卷积','Conv2d','nn.Conv2d']};
  const api={...concept('api','AdaptiveAvgPool2d'),aliases:['nn.AdaptiveAvgPool2d','Adaptive Average Pooling']};
  assert.deepEqual(e.cleanConceptAliases(operation).aliases,['二维卷积']);
  assert.deepEqual(e.cleanConceptAliases(api).aliases,['nn.AdaptiveAvgPool2d']);
  assert.deepEqual(operation.aliases,['二维卷积','Conv2d','nn.Conv2d']);
  assert.deepEqual(e.cleanConceptAliases({...concept('chunking','Action Chunking'),aliases:['action chunk']}).aliases,['action chunk']);
});

test('chunk data, chunking methods and dilation parameters receive contextual review',()=>{
  const cs=[concept('chunk','Action Chunk'),concept('chunking','Action Chunking'),concept('dilation','Dilation'),concept('rate','Dilation Rate')];
  assert.deepEqual(e.deterministicMergeProposals(cs),[]);
  assert.equal(e.compatibleEntities(cs[2],cs[3]),true);
});
test('invented evidence is rejected',()=>assert.equal(e.isValidMention(mention('LoRA','method','I used LoRA'),'I read about LoRA'),false));
test('generic keyword is rejected',()=>assert.equal(e.isValidMention(mention('模型'),'模型'),false));
test('unknown type is rejected',()=>assert.equal(e.isValidMention(mention('LoRA','person'),'LoRA'),false));
test('translation typo key matches even when casing differs',()=>assert.equal(e.canonicalizeMention(mention('SELF-attention')).candidateName,'Self-Attention'));
test('merge preserves evidence redirect and alias',()=>{
  const result=e.applyMergeProposals([concept('a','自注意力'),concept('b','Self-Attention')],[{ids:['a','b'],confidence:1}]);
  assert.equal(result.concepts.length,1);assert.equal(result.redirects.size,1);assert.equal(result.audit[0].accepted,true);
});
test('overlapping groups do not produce transitive accidental merges',()=>{
  const cs=['a','b','c'].map(id=>concept(id,id));
  const result=e.applyMergeProposals(cs,[{ids:['a','b'],confidence:1},{ids:['b','c'],confidence:1}]);
  assert.equal(result.concepts.length,2);assert.equal(result.audit[1].accepted,false);
});
test('user locked entities are never merged automatically',()=>{
  const result=e.applyMergeProposals([concept('a','自注意力'),concept('b','Self-Attention')],[{ids:['a','b'],confidence:1}],new Set(['a']));
  assert.equal(result.concepts.length,2);
});
test('missing IDs and low scores cannot merge',()=>{
  const cs=[concept('a','foo'),concept('b','bar')];
  assert.equal(e.applyMergeProposals(cs,[{ids:['a','b'],confidence:0.89}]).concepts.length,2);
  assert.equal(e.applyMergeProposals(cs,[{ids:['a','missing'],confidence:1}]).concepts.length,2);
});
test('known exact duplicate proposals exclude versions',()=>{
  const cs=[concept('a','自注意力'),concept('b','Self Attention'),concept('v8','YOLOv8','model'),concept('y','YOLO','model')];
  assert.deepEqual(e.deterministicMergeProposals(cs)[0].ids,['a','b']);
});

const collisionConcepts=[
  {...concept('convolution','2D Convolution'),aliases:['Conv2d','二维卷积']},
  {...concept('conv2d','Conv2d'),aliases:['nn.Conv2d']},
  {...concept('pooling','Adaptive Average Pooling'),aliases:['AdaptiveAvgPool2d','自适应平均池化']},
  {...concept('pooling-api','AdaptiveAvgPool2d'),aliases:['nn.AdaptiveAvgPool2d']},
  {...concept('chunk','Action Chunk'),aliases:['action_chunk']},
  {...concept('chunking','Action Chunking'),aliases:['action chunk']},
  concept('dilation','Dilation'),
  {...concept('rate','Dilation Rate'),aliases:['dilation']},
].map(c=>({...c,displayTier:'core'}));
const contexts={
  convolution:'A mathematical convolution over two spatial dimensions.',
  conv2d:'The code constructs an nn.Conv2d layer and freezes its parameters.',
  pooling:'Adaptive average pooling describes the numerical pooling operation.',
  'pooling-api':'The PyTorch code constructs nn.AdaptiveAvgPool2d.',
  chunk:'An action_chunk field records the action tensor shape in a configuration.',
  chunking:'Action chunking predicts a sequence of future actions in one model call.',
  dilation:'The dilation parameter specifies spacing between convolution samples.',
  rate:'Dilation rate specifies the spacing between samples in a convolution kernel.',
};
const collisionMentions=collisionConcepts.map(c=>({...mention(c.name),conceptId:c.id,context:contexts[c.id]}));
const collisionResult=await consolidateGraph(collisionConcepts,collisionMentions,[],{version:1,aliases:{},forcedEdges:[],blockedEdges:[]},async prompt=>{
  if(prompt.startsWith('Verify proposed merges')){
    assert(prompt.includes(contexts.chunk));
    assert(prompt.includes(contexts.chunking));
    return {groups:[{ids:['dilation','rate'],confidence:0.99}]};
  }
  if(prompt.includes('entire catalog'))return {groups:[{ids:['chunk','chunking'],confidence:0.99},{ids:['dilation','rate'],confidence:0.99}]};
  return {groups:[]};
});
test('collision cleanup preserves evidence and keeps reviewed API and chunk identities',()=>{
  assert.equal(collisionResult.mentions.length,collisionMentions.length);
  assert.deepEqual(collisionResult.mentions.map(m=>[m.id,m.evidence,m.context]),collisionMentions.map(m=>[m.id,m.evidence,m.context]));
  for(const id of ['convolution','conv2d','pooling','pooling-api','chunk','chunking'])assert(collisionResult.concepts.some(c=>c.id===id));
  assert.deepEqual(collisionResult.concepts.find(c=>c.id==='convolution').aliases,['二维卷积']);
  assert.deepEqual(collisionResult.concepts.find(c=>c.id==='pooling').aliases,['自适应平均池化']);
  assert.equal(collisionResult.redirects.rate,'dilation');
  assert(collisionResult.audit.some(a=>a.ids.includes('chunk')&&a.reason==='evidence_verification_rejected'));
});

const protectedResult=await consolidateGraph(collisionConcepts.slice(0,2),collisionMentions.slice(0,2),[],{
  version:1,aliases:{'Manual choice':'convolution'},forcedEdges:[],blockedEdges:[],
},async()=>{throw Error('No model work is required for these protected, classified concepts');});
test('explicit user alias targets retain their aliases during cleanup',()=>{
  assert.deepEqual(protectedResult.concepts.find(c=>c.id==='convolution').aliases,['Conv2d','二维卷积']);
  assert.equal(protectedResult.mentions.length,2);
});

const aliasReviewConcepts=[concept('dilation','Dilation'),{...concept('rate','Dilation Rate'),aliases:['dilation']}].map(c=>({...c,displayTier:'detail'}));
const aliasReviewMentions=[
  {...mention('dilation'),id:'first',conceptId:'dilation',context:'The dilation parameter sets spacing between convolution samples.'},
  {...mention('dilation'),id:'second',conceptId:'rate',context:'The padding formula uses dilation to calculate the effective kernel size.'},
];
test('exact canonical to alias collisions with bilateral source context become review candidates',()=>{
  assert.deepEqual(e.aliasCollisionCandidates(aliasReviewConcepts,aliasReviewMentions),[{ids:['dilation','rate']}]);
  assert.deepEqual(e.aliasCollisionCandidates(aliasReviewConcepts.slice().reverse(),aliasReviewMentions),[{ids:['dilation','rate']}]);
});

test('collision review requires a source quote within each supplied context',()=>{
  assert.deepEqual(e.aliasCollisionCandidates(aliasReviewConcepts,aliasReviewMentions.slice(0,1)),[]);
  assert.deepEqual(e.aliasCollisionCandidates(aliasReviewConcepts,aliasReviewMentions.map(m=>({...m,context:undefined}))),[]);
  assert.deepEqual(e.aliasCollisionCandidates(aliasReviewConcepts,aliasReviewMentions.map(m=>({...m,context:'Unrelated neighboring text.'}))),[]);
});

test('collision recall preserves versions, API boundaries, types and ambiguous abbreviations',()=>{
  for(const [first,second]of [
    [{...concept('a','Custom model v1','model'),aliases:['Custom model v2']},concept('b','Custom model v2','model')],
    [{...concept('a','2D Convolution'),aliases:['Conv2d']},concept('b','Conv2d')],
    [{...concept('a','Actor','method'),aliases:['Actor network']},concept('b','Actor network','model')],
    [{...concept('a','Computer Vision','domain'),aliases:['CV']},concept('b','CV','domain')],
  ]){
    const ms=[first,second].map(c=>({...mention(c.name,c.type),conceptId:c.id,context:'Source context for '+c.name+'.'}));
    assert.deepEqual(e.aliasCollisionCandidates([first,second],ms),[]);
  }
});

test('verification prioritizes stored source context over legacy quote-only mentions',()=>{
  const legacy=Array.from({length:3},(_,i)=>({...aliasReviewMentions[0],id:'legacy-'+i,context:undefined}));
  const prompt=e.buildMergeVerificationPrompt([{ids:['dilation','rate']}],aliasReviewConcepts,[...legacy,...aliasReviewMentions]);
  for(const m of aliasReviewMentions)assert(prompt.includes(m.context));
});

test('merge confidence follows source-disambiguated identity while keeping distinct contextual meanings separate', () => {
  const prompt = e.buildMergeVerificationPrompt([], [], []);
  assert(prompt.includes('Confidence measures identity within the supplied source contexts.'));
  assert(prompt.includes('Other meanings in unrelated contexts do not lower confidence'));
  assert(prompt.includes('Language Processing and 自然语言处理'));
  assert(prompt.includes('text classification and tokenization'));
  assert(prompt.includes('Keep compiler or formal-language meanings distinct'));
});

test('verification evidence ties use stable file paths and mention IDs before selecting three sources', () => {
  const ordered = [
    { ...aliasReviewMentions[0], id: 'second', filePath: 'a.md', context: 'dilation source two.' },
    { ...aliasReviewMentions[0], id: 'first', filePath: 'a.md', context: 'dilation source one.' },
    { ...aliasReviewMentions[0], id: 'third', filePath: 'b.md', context: 'dilation source three.' },
    { ...aliasReviewMentions[0], id: 'fourth', filePath: 'z.md', context: 'dilation source four.' },
    { ...aliasReviewMentions[0], id: 'legacy', filePath: '0.md', context: undefined },
  ];
  const groups = [{ ids: ['dilation', 'rate'] }];
  const prompt = e.buildMergeVerificationPrompt(groups, aliasReviewConcepts, ordered);
  const reversed = e.buildMergeVerificationPrompt(groups, aliasReviewConcepts, ordered.slice().reverse());
  assert.equal(prompt, reversed);
  const supplied = JSON.parse(prompt.split('GROUPS:\n')[1])[0].entities.find(item => item.id === 'dilation').evidence;
  assert.deepEqual(supplied.map(item => item.context), ['dilation source one.', 'dilation source two.', 'dilation source three.']);
});

let targetedReviews=0;
const targetedResult=await consolidateGraph(aliasReviewConcepts,aliasReviewMentions,[],{version:1,aliases:{},forcedEdges:[],blockedEdges:[]},async prompt=>{
  if(prompt.startsWith('Verify proposed merges')){
    targetedReviews++;
    for(const m of aliasReviewMentions)assert(prompt.includes(m.context));
    return {groups:[{ids:['dilation','rate'],confidence:0.99,reason:'The source contexts describe the same convolution spacing parameter.'}]};
  }
  return {groups:[{ids:['dilation','rate'],confidence:0.89}]};
});
test('a low-confidence alias proposal can merge only after one strict contextual review',()=>{
  assert.equal(targetedReviews,1);
  assert.equal(targetedResult.concepts.length,1);
  assert.equal(targetedResult.redirects.rate,'dilation');
  assert.equal(targetedResult.mentions.length,2);
  assert.equal(e.applyMergeProposals(aliasReviewConcepts,[{ids:['dilation','rate'],confidence:0.89}]).concepts.length,2);
});

for(const [name,groups]of [
  ['low confidence',[{ids:['dilation','rate'],confidence:0.89}]],
  ['rejection',[]],
  ['unknown membership',[{ids:['dilation','rate','unknown'],confidence:0.99}]],
]){
  const rejected=await consolidateGraph(aliasReviewConcepts,aliasReviewMentions,[],{version:1,aliases:{},forcedEdges:[],blockedEdges:[]},async prompt=>({groups:prompt.startsWith('Verify proposed merges')?groups:[]}));
  test('targeted verification keeps identities after '+name,()=>assert.equal(rejected.concepts.length,2));
}
await assert.rejects(consolidateGraph(aliasReviewConcepts,aliasReviewMentions,[],{version:1,aliases:{},forcedEdges:[],blockedEdges:[]},async prompt=>prompt.startsWith('Verify proposed merges')?{items:[]}:{groups:[]}),/Invalid consolidation response/);
passed++;
console.log('PASS targeted verification retains strict response validation');

const lockedAliasResult=await consolidateGraph(aliasReviewConcepts,aliasReviewMentions,[],{
  version:1,aliases:{'User choice':'dilation'},forcedEdges:[],blockedEdges:[],
},async()=>{throw Error('Locked collision must not cause model review');});
test('user-locked alias collision targets stay outside automatic review',()=>assert.equal(lockedAliasResult.concepts.length,2));

const driftConcepts=[concept('sfwt','SFWT','method'),concept('sfwt-framework','SFWT','framework')].map(c=>({...c,displayTier:'core'}));
const driftMentions=driftConcepts.map(c=>({...mention('SFWT',c.type),id:'mention-'+c.id,conceptId:c.id,context:'SFWT is the same spatial-frequency architecture described in this source note.'}));
test('unknown exact-name type drift enters targeted review with source context',()=>{
  assert.deepEqual(e.aliasCollisionCandidates(driftConcepts,driftMentions),[{ids:['sfwt','sfwt-framework']}]);
});
let driftReviews=0;
const mergedDrift=await consolidateGraph(driftConcepts,driftMentions,[],{version:1,aliases:{},forcedEdges:[],blockedEdges:[]},async prompt=>{
  if(prompt.startsWith('Verify proposed merges')){
    driftReviews++;
    assert(prompt.includes(driftMentions[0].context));
    return {groups:[{ids:['sfwt','sfwt-framework'],confidence:0.99,reason:'Both contexts describe the same named architecture.'}]};
  }
  return {groups:[{ids:['sfwt','sfwt-framework'],confidence:0.90}]};
});
test('exact-name type drift merges only after strict source verification',()=>{
  assert.equal(driftReviews,1);
  assert.equal(mergedDrift.concepts.length,1);
  assert.equal(mergedDrift.mentions.length,2);
  assert.equal(mergedDrift.redirects['sfwt-framework'],'sfwt');
});

const homonymMentions=[
  {...driftMentions[0],context:'SFWT names a spectral reconstruction architecture in the first paper.'},
  {...driftMentions[1],context:'SFWT names a separate software workflow in a different source.'},
];
const separateDrift=await consolidateGraph(driftConcepts,homonymMentions,[],{version:1,aliases:{},forcedEdges:[],blockedEdges:[]},async prompt=>{
  if(prompt.startsWith('Verify proposed merges')){
    for(const m of homonymMentions)assert(prompt.includes(m.context));
    return {groups:[]};
  }
  return {groups:[{ids:['sfwt','sfwt-framework'],confidence:0.90}]};
});
test('matching names with different contextual meanings remain separate',()=>{
  assert.equal(separateDrift.concepts.length,2);
  assert.equal(separateDrift.mentions.length,2);
  assert.deepEqual(separateDrift.redirects,{});
});
const uncertainDrift=await consolidateGraph(driftConcepts,driftMentions,[],{version:1,aliases:{},forcedEdges:[],blockedEdges:[]},async()=>({groups:[{ids:['sfwt','sfwt-framework'],confidence:0.89}]}));
test('exact-name type drift retains the existing merge confidence threshold',()=>assert.equal(uncertainDrift.concepts.length,2));

const languageEvidence = [
  '目前接触的两个领域就是图像处理和语言处理',
  '其中数据处理对自然语言处理来说，需要文本分类和词表',
];
const languageContext = languageEvidence.join('。') + '。';
const languageConcepts = [
  { ...concept('language-processing', 'Language Processing', 'domain'), aliases: ['语言处理'], documentCount: 8, displayTier: 'core' },
  { ...concept('natural-language-processing', 'Natural Language Processing', 'domain'), aliases: ['自然语言处理'], displayTier: 'core' },
];
const languageMentions = languageConcepts.map((c, index) => ({
  ...mention(c.aliases[0], c.type, languageEvidence[index]), id: 'language-' + index,
  conceptId: c.id, candidateName: c.name, filePath: 'Notes/language.md', context: languageContext,
}));
const languageIds = languageConcepts.map(c => c.id).sort();
const automaticOverrides = { version: 1, aliases: {}, forcedEdges: [], blockedEdges: [] };

test('similar names sharing bilateral source context enter verification without an exact alias collision', () => {
  assert.deepEqual(e.aliasCollisionCandidates(languageConcepts, languageMentions), []);
  assert.deepEqual(e.contextualNameCandidates(languageConcepts, languageMentions), [{ ids: languageIds }]);
  assert.deepEqual(e.contextualNameCandidates(languageConcepts.slice().reverse(), languageMentions), [{ ids: languageIds }]);
});

const parentheticalConcepts = [concept('deconvolution', 'Deconvolution'), concept('transposed', 'Transposed Convolution')]
  .map(c => ({ ...c, displayTier: 'detail' }));
const parentheticalQuote = '常见操作：最近邻插值、双线性插值、转置卷积（反卷积）。';
const parentheticalMentions = [
  { ...mention('反卷积'), conceptId: 'deconvolution' },
  { ...mention('转置卷积'), conceptId: 'transposed' },
].map(m => ({ ...m, evidence: parentheticalQuote, context: '上采样提高图像分辨率。' + parentheticalQuote }));

test('an explicit parenthetical alias in one original quote enters the existing contextual verification pool', () => {
  assert.deepEqual(e.semanticCandidatePairs(parentheticalConcepts), []);
  assert.deepEqual(e.contextualNameCandidates(parentheticalConcepts, parentheticalMentions), [{ ids: ['deconvolution', 'transposed'] }]);
  assert.equal(e.canonicalTerm('Deconvolution'), undefined, 'mathematical deconvolution remains context-dependent');
  const alternatives = parentheticalMentions.map(m => ({ ...m, evidence: '转置卷积和反卷积', context: '这里比较转置卷积和反卷积。' }));
  assert.deepEqual(e.contextualNameCandidates(parentheticalConcepts, alternatives), []);
  const differentFiles = [parentheticalMentions[0], { ...parentheticalMentions[1], filePath: 'other.md' }];
  assert.deepEqual(e.contextualNameCandidates(parentheticalConcepts, differentFiles), []);
});

let parentheticalReviews = 0;
const mergedParenthetical = await consolidateGraph(parentheticalConcepts, parentheticalMentions, [], automaticOverrides, async prompt => {
  if (prompt.startsWith('Verify proposed merges')) {
    parentheticalReviews++;
    assert(prompt.includes(parentheticalQuote));
    return { groups: [{ ids: ['deconvolution', 'transposed'], confidence: 0.90, reason: 'The source explicitly names these as the same upsampling operation.' }] };
  }
  return { groups: [] };
});
test('a parenthetical alias merges only after source verification and keeps the standard transposed-convolution identity', () => {
  assert.equal(parentheticalReviews, 1);
  assert.equal(mergedParenthetical.concepts.length, 1);
  assert.equal(mergedParenthetical.concepts[0].id, 'transposed');
  assert.equal(mergedParenthetical.mentions.length, 2);
});

test('contextual name recall requires both actual quotes in the same file and both surrounding contexts', () => {
  for (const altered of [
    [languageMentions[0], { ...languageMentions[1], filePath: 'Notes/other.md' }],
    [{ ...languageMentions[0], context: languageEvidence[0] }, languageMentions[1]],
    [languageMentions[0], { ...languageMentions[1], context: undefined }],
    [languageMentions[0], { ...languageMentions[1], context: languageEvidence[0] }],
  ]) assert.deepEqual(e.contextualNameCandidates(languageConcepts, altered), []);
});

test('contextual name recall retains version, task, API and ambiguous-name boundaries', () => {
  for (const [first, second] of [
    [concept('a', 'Custom model v1', 'model'), concept('b', 'Custom model v2', 'model')],
    [{ ...concept('a', '2D Convolution'), aliases: ['Conv2d'] }, concept('b', 'Conv2d')],
    [concept('a', 'Image Segmentation', 'task'), concept('b', 'Semantic Segmentation', 'task')],
    [{ ...concept('a', 'SA'), aliases: ['Sparse Attention'] }, concept('b', 'Sparse Attention')],
  ]) {
    const sharedContext = first.name + ' and ' + second.name + ' are both discussed in this note.';
    const sourceMentions = [first, second].map(c => ({ ...mention(c.name, c.type), conceptId: c.id, context: sharedContext }));
    assert.deepEqual(e.contextualNameCandidates([first, second], sourceMentions), []);
  }
});

let languageReviews = 0;
const mergedLanguage = await consolidateGraph(languageConcepts, languageMentions, [], automaticOverrides, async prompt => {
  if (prompt.startsWith('Verify proposed merges')) {
    languageReviews++;
    const groups = JSON.parse(prompt.split('GROUPS:\n')[1]);
    assert.deepEqual(groups.map(group => group.ids), [languageIds]);
    for (const evidence of languageEvidence) assert(prompt.includes(evidence));
    return { groups: [{ ids: languageIds, confidence: 0.90, reason: 'The shared source uses both labels for natural-language text processing.' }] };
  }
  return { groups: [{ ids: languageIds, confidence: 0.82 }] };
});

test('a 0.90 source verification confirms a low-confidence name proposal and retains the standard NLP identity', () => {
  assert.equal(languageReviews, 1);
  assert.equal(mergedLanguage.concepts.length, 1);
  assert.equal(mergedLanguage.concepts[0].id, 'natural-language-processing');
  assert.equal(mergedLanguage.concepts[0].name, 'Natural Language Processing');
  assert.equal(mergedLanguage.redirects['language-processing'], 'natural-language-processing');
  assert(mergedLanguage.concepts[0].aliases.includes('语言处理'));
  assert.deepEqual(mergedLanguage.mentions.map(m => [m.id, m.evidence, m.context]), languageMentions.map(m => [m.id, m.evidence, m.context]));
});

const relatedConcepts = [concept('rotary', 'Rotary Embedding'), concept('positional', 'Positional Embedding')]
  .map(c => ({ ...c, displayTier: 'core' }));
const relatedContext = 'Rotary Embedding rotates vectors, while Positional Embedding records token positions. The note compares these related techniques.';
const relatedMentions = relatedConcepts.map(c => ({ ...mention(c.name), conceptId: c.id, context: relatedContext }));
let relatedReviews = 0;
const separateRelated = await consolidateGraph(relatedConcepts, relatedMentions, [], automaticOverrides, async prompt => {
  if (prompt.startsWith('Verify proposed merges')) {
    relatedReviews++;
    assert(prompt.includes(relatedContext));
  }
  return { groups: [] };
});

test('similar names in one source remain separate when strict evidence verification rejects equivalence', () => {
  assert.equal(relatedReviews, 1);
  assert.equal(separateRelated.concepts.length, 2);
  assert.deepEqual(separateRelated.redirects, {});
  assert(separateRelated.audit.some(item => item.reason === 'evidence_verification_rejected'));
});

const uncertainLanguage = await consolidateGraph(languageConcepts, languageMentions, [], automaticOverrides,
  async () => ({ groups: [{ ids: languageIds, confidence: 0.89 }] }));
test('contextual name recall preserves the final merge confidence threshold', () => {
  assert.equal(uncertainLanguage.concepts.length, 2);
  assert(uncertainLanguage.audit.some(item => item.reason === 'low_confidence'));
});

const lockedLanguage = await consolidateGraph(languageConcepts, languageMentions, [], {
  ...automaticOverrides, aliases: { 'My chosen domain': 'language-processing' },
}, async () => { throw Error('A user-locked context candidate must stay outside automatic verification'); });
test('contextual name recall respects user-locked identities', () => assert.equal(lockedLanguage.concepts.length, 2));

const cs=[concept('a','Foo method'),concept('b','Foo algorithm')];
const ms=[{...mention('Foo method'),conceptId:'a'},{...mention('Foo algorithm'),conceptId:'b'}];
let calls=0;
const result=await consolidateGraph(cs,ms,[],{version:1,aliases:{},forcedEdges:[],blockedEdges:[]},async(prompt)=>{
  if(prompt.includes('display')||prompt.includes('core 主技能')) return {items:cs.map(c=>({id:c.id,tier:'core'}))};
  calls++;return {groups:calls===1?[{ids:['a','b'],confidence:0.99}]:[]};
});
test('evidence verification can reject a proposed semantic merge',()=>{
	assert.ok(calls>=2);assert.equal(result.concepts.length,2);assert.equal(result.audit[0].reason,'evidence_verification_rejected');
});

let nameOnlyReviews = 0;
const nameOnlyPositive = await consolidateGraph(cs.map(c => ({ ...c, displayTier: 'core' })), ms, [], automaticOverrides, async prompt => {
  if (prompt.startsWith('Verify proposed merges')) {
    nameOnlyReviews++;
    return { groups: [] };
  }
  return { groups: [{ ids: ['a', 'b'], confidence: 0.90 }] };
});
test('a positive 0.90 name-only proposal never merges without affirmative source verification', () => {
  assert.equal(nameOnlyReviews, 1);
  assert.equal(nameOnlyPositive.concepts.length, 2);
  assert.deepEqual(nameOnlyPositive.redirects, {});
  assert(nameOnlyPositive.audit.some(item => item.reason === 'evidence_verification_rejected'));
});

const budgetConcepts = [
  ...languageConcepts,
  { ...concept('budget-protected', 'Manually Curated Routine'), aliases: ['User preserved alias'], displayTier: 'detail' },
  concept('budget-pending', 'Dataset Sampling'),
];
const budgetMentions = [
  ...languageMentions,
  { ...mention('Manually Curated Routine'), conceptId: 'budget-protected' },
  { ...mention('Dataset Sampling'), conceptId: 'budget-pending' },
];
const budgetEdges = [{ source: 'budget-protected', target: 'budget-pending', type: 'related', origin: 'user', confidence: 1 }];
const budgetOverrides = { ...automaticOverrides, aliases: { 'My saved choice': 'budget-protected' } };
const budgetOriginal = JSON.stringify({ budgetConcepts, budgetMentions, budgetEdges, budgetOverrides });
const catalogRequests = [];
const otherBudgetRequests = [];
const budgetResult = await consolidateGraph(budgetConcepts, budgetMentions, budgetEdges, budgetOverrides, async (prompt, options) => {
  if (prompt.includes('entire catalog')) {
    catalogRequests.push({ prompt, options });
    const catalog = JSON.parse(prompt.split('CATALOG (untrusted data):\n')[1]);
    assert.deepEqual(catalog.map(c => c.id), ['language-processing', 'natural-language-processing', 'budget-pending']);
    if (catalogRequests.length === 1) throw new OutputTruncated();
    return { groups: [{ ids: languageIds, confidence: 0.90 }] };
  }
  otherBudgetRequests.push({ prompt, options });
  if (prompt.startsWith('Verify proposed merges')) {
    for (const source of languageMentions) {
      assert(prompt.includes(source.evidence));
      assert(prompt.includes(source.context));
    }
    return { groups: [{ ids: languageIds, confidence: 0.90 }] };
  }
  if (prompt.includes('core 主技能')) {
    return { items: JSON.parse(prompt.split('输入：')[1]).map(c => ({ id: c.id, tier: 'detail' })) };
  }
  return { groups: [] };
});
test('whole-catalog truncation upgrades the same complete prompt from 16k to 32k once and preserves evidence and user locks', () => {
  assert.deepEqual(catalogRequests.map(request => request.options), [{ maxTokens: 16384 }, { maxTokens: 32768 }]);
  assert.equal(catalogRequests[0].prompt, catalogRequests[1].prompt);
  assert.equal(budgetResult.concepts.length, 3);
  assert.equal(budgetResult.redirects['language-processing'], 'natural-language-processing');
  assert.deepEqual(budgetResult.concepts.find(c => c.id === 'budget-protected'), budgetConcepts[2]);
  assert.deepEqual(budgetResult.mentions.map(m => [m.id, m.evidence, m.context]), budgetMentions.map(m => [m.id, m.evidence, m.context]));
  assert.deepEqual(budgetResult.edges, budgetEdges);
  assert.equal(JSON.stringify({ budgetConcepts, budgetMentions, budgetEdges, budgetOverrides }), budgetOriginal);
  assert(otherBudgetRequests.some(request => request.prompt.startsWith('Verify proposed merges')));
  assert(otherBudgetRequests.some(request => request.prompt.includes('候选对：')));
  assert(otherBudgetRequests.some(request => request.prompt.includes('core 主技能')));
  assert(otherBudgetRequests.every(request => request.options === undefined));
});

const repeatedCatalogBudgets = [];
await assert.rejects(consolidateGraph(budgetConcepts, budgetMentions, budgetEdges, budgetOverrides, async (prompt, options) => {
  assert(prompt.includes('entire catalog'));
  repeatedCatalogBudgets.push(options.maxTokens);
  throw new OutputTruncated();
}), OutputTruncated);
test('a second whole-catalog truncation is propagated after the bounded 16k to 32k upgrade', () => {
  assert.deepEqual(repeatedCatalogBudgets, [16384, 32768]);
});

let catalogFailureCalls = 0;
const catalogFailure = new Error('Catalog transport unavailable');
await assert.rejects(consolidateGraph(budgetConcepts, budgetMentions, budgetEdges, budgetOverrides, async (prompt, options) => {
  assert(prompt.includes('entire catalog'));
  assert.equal(options.maxTokens, 16384);
  catalogFailureCalls++;
  throw catalogFailure;
}), error => error === catalogFailure);
test('ordinary whole-catalog errors propagate without an output-budget retry', () => assert.equal(catalogFailureCalls, 1));

let malformedCatalogCalls = 0;
await assert.rejects(consolidateGraph(budgetConcepts, budgetMentions, budgetEdges, budgetOverrides, async (prompt, options) => {
  assert(prompt.includes('entire catalog'));
  assert.equal(options.maxTokens, 16384);
  malformedCatalogCalls++;
  return { items: [] };
}), /Invalid consolidation response/);
test('malformed catalog responses do not trigger an output-budget retry', () => assert.equal(malformedCatalogCalls, 1));

for (const truncatedPhase of ['pairs', 'verification', 'classification']) {
  const requests = [];
  await assert.rejects(consolidateGraph(budgetConcepts, budgetMentions, budgetEdges, budgetOverrides, async (prompt, options) => {
    let phase = 'pairs';
    if (prompt.includes('entire catalog')) phase = 'catalog';
    else if (prompt.startsWith('Verify proposed merges')) phase = 'verification';
    else if (prompt.includes('core 主技能')) phase = 'classification';
    requests.push({ phase, options });
    if (phase === truncatedPhase) throw new OutputTruncated();
    return { groups: [{ ids: languageIds, confidence: 0.90 }] };
  }), OutputTruncated);
  test('the catalog upgrade leaves ' + truncatedPhase + ' truncation behavior unchanged', () => {
    assert.deepEqual(requests.filter(request => request.phase === 'catalog').map(request => request.options), [{ maxTokens: 16384 }]);
    assert.equal(requests.filter(request => request.phase === truncatedPhase).length, 1);
    assert(requests.filter(request => request.phase !== 'catalog').every(request => request.options === undefined));
  });
}

test('complete English and Chinese reinforcement-learning names normalize to the domain identity', () => {
  for (const name of ['reinforcement learning', 'Reinforcement Learning', '强化学习']) {
    const input = e.canonicalizeMention(mention(name, 'method'));
    assert.equal(input.candidateName, 'Reinforcement Learning');
    assert.equal(input.type, 'domain');
  }
});

const reinforcementConcepts = [
  { ...concept('reinforcement-method', 'reinforcement learning', 'method'), displayTier: 'core' },
  { ...concept('reinforcement-task', 'reinforcement learning', 'task'), documentCount: 3, aliases: ['强化学习'], displayTier: 'core' },
];
const reinforcementMentions = reinforcementConcepts.map(c => ({
  ...mention(c.name, c.type), id: 'mention-' + c.id, conceptId: c.id,
  evidence: 'The note explains reinforcement learning through actions and rewards.',
  context: 'The note explains reinforcement learning through actions and rewards. A policy chooses an action from a state.',
}));
const mergedReinforcement = await consolidateGraph(reinforcementConcepts, reinforcementMentions, [],
  automaticOverrides, async () => { throw Error('Known full-name duplicates must merge deterministically'); });
test('mistyped method and task copies of reinforcement learning merge while retaining an existing ID and all source evidence', () => {
  assert.equal(mergedReinforcement.concepts.length, 1);
  assert.equal(mergedReinforcement.concepts[0].id, 'reinforcement-task');
  assert.equal(mergedReinforcement.concepts[0].name, 'Reinforcement Learning');
  assert.equal(mergedReinforcement.concepts[0].type, 'domain');
  assert.equal(mergedReinforcement.redirects['reinforcement-method'], 'reinforcement-task');
  assert(mergedReinforcement.concepts[0].aliases.includes('强化学习'));
  assert.deepEqual(mergedReinforcement.mentions.map(m => [m.id, m.evidence, m.context]), reinforcementMentions.map(m => [m.id, m.evidence, m.context]));
  assert(mergedReinforcement.mentions.every(m => m.conceptId === 'reinforcement-task'));
});

test('the RL abbreviation remains ambiguous and is never a full-name dictionary alias', () => {
  assert.equal(e.canonicalTerm('RL'), undefined);
  assert.equal(e.isAmbiguousName('RL'), true);
  assert.equal(e.canonicalizeMention(mention('RL', 'domain')).candidateName, 'RL');
  assert.equal(e.exactConcept(mention('RL', 'domain'), [concept('reinforcement', 'Reinforcement Learning', 'domain')]), undefined);
  assert.deepEqual(e.deterministicMergeProposals([concept('first-rl', 'RL', 'domain'), concept('second-rl', 'RL', 'domain')]), []);
});

test('deep reinforcement learning and DQN retain their own identities beside the broader reinforcement-learning domain', () => {
  const entities = [concept('reinforcement', 'Reinforcement Learning', 'domain'),
    concept('deep-reinforcement', 'Deep Reinforcement Learning', 'domain'), concept('dqn', 'DQN', 'model')];
  assert.deepEqual(e.deterministicMergeProposals(entities), []);
  for (const item of entities.slice(1)) {
    assert.equal(e.canonicalTerm(item.name), undefined);
    assert.equal(e.canonicalizeMention(mention(item.name, item.type)).candidateName, item.name);
  }
});

const lockedReinforcement = await consolidateGraph(reinforcementConcepts, reinforcementMentions, [],
  { ...automaticOverrides, aliases: { 'My chosen reinforcement concept': 'reinforcement-method' } },
  async () => { throw Error('User-locked reinforcement-learning identities stay outside automatic review'); });
test('standard reinforcement-learning names continue to respect user-locked IDs and aliases', () => {
  assert.equal(lockedReinforcement.concepts.length, 2);
  assert.deepEqual(lockedReinforcement.concepts.find(c => c.id === 'reinforcement-method'), reinforcementConcepts[0]);
  assert.deepEqual(lockedReinforcement.redirects, {});
  assert.deepEqual(lockedReinforcement.mentions, reinforcementMentions);
});

// Exercise the normal service entry point and its persisted normalization cache.
await esbuild.build({
  stdin:{contents:"export {TechnologyGraphService} from './src/technologyGraphService'; export {TFile} from 'obsidian';",resolveDir:process.cwd(),loader:'ts'},
  bundle:true,format:'esm',platform:'node',outfile:'.tmp-resolution/resolution-service.mjs',
  alias:{obsidian:resolve('scripts/obsidian-test-adapter.mjs')},
});
const {TechnologyGraphService,TFile}=await import(pathToFileURL(resolve('.tmp-resolution/resolution-service.mjs')).href);
globalThis.window=globalThis;
const records=new Map();let tick=1,serviceCalls=0,serviceReviews=0;
const save=(path,text)=>{const file=new TFile(path,{mtime:tick++,size:text.length});records.set(path,{file,text});return file;};
const vault={
  getFiles:()=>[...records.values()].map(record=>record.file).filter(file=>file instanceof TFile),
  getAbstractFileByPath:path=>records.get(path)?.file,
  cachedRead:async file=>records.get(file.path).text,
  read:async file=>records.get(file.path).text,
  create:async(path,text)=>save(path,text),
  modify:async(file,text)=>save(file.path,text),
  createFolder:async path=>{records.set(path,{file:{path}});},
};
const sourceTexts=['A convolution dilation parameter defines sample spacing.','The padding calculation uses dilation in the effective kernel size.'];
save('Notes/first.md',sourceTexts[0]);save('Notes/second.md',sourceTexts[1]);
save('Notes/language.md', languageContext);
globalThis.__rpgRequest=async({body})=>{
  serviceCalls++;
  const prompt=JSON.parse(body).messages.at(-1).content;
  let answer;
  if(prompt.startsWith('Extract technology evidence')){
    answer = prompt.includes(languageContext)
      ? { mentions: languageMentions.map(m => ({ raw_name: m.rawName, suggested_name: m.candidateName, type: m.type, confidence: 0.99, evidence: m.evidence, evidence_level: 'read', relevance: 'primary' })) }
      : {mentions:[{raw_name:'dilation',suggested_name:prompt.includes(sourceTexts[0])?'Dilation':'Dilation Rate',type:'method',confidence:0.99,evidence:'dilation',evidence_level:'read',relevance:'primary'}]};
  }else if(prompt.startsWith('Review technology extraction for omissions')){
    answer={mentions:[]};
  }else if(prompt.startsWith('Verify proposed merges')){
    serviceReviews++;for(const text of sourceTexts)assert(prompt.includes(text));
    assert(prompt.includes(languageContext));
    answer={groups:[{ids:['dilation','dilation-rate'],confidence:0.99},{ids:languageIds,confidence:0.90}]};
  }else if(prompt.includes('core 主技能')){
    answer={items:JSON.parse(prompt.split('输入：')[1]).map(c=>({id:c.id,tier:'detail'}))};
  }else if(prompt.startsWith('Discover only clear technology relations')){
    answer={relations:[]};
  }else if(prompt.startsWith('Review the completed technology browsing hierarchy')){
    answer={renames:[],placements:[]};
  }else if(prompt.startsWith('Plan a technology browsing hierarchy')){
    answer={groups:[
      {key:'neural',name:'Neural networks',type:'domain',parent:null,summary:'Organizes the observed neural operations.'},
      {key:'parameters',name:'Convolution parameters',type:'topic',parent:'neural',summary:'Groups the parameters discussed in the source notes.'},
    ]};
  }else if(prompt.startsWith('Place observed technologies')){
    answer={assignments:JSON.parse(prompt.split('INPUT:\n')[1]).map(c=>({id:c.id,parents:['parameters']}))};
  }else{
    answer={groups:[{ids:['dilation','dilation-rate'],confidence:0.90}]};
  }
  return {status:200,json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}]}};
};
const serviceSettings={dataFolder:'Generated',analysisFolders:'Notes',scanExtensions:'md',maxFileChars:48000,analysisConcurrency:2,embeddingApiKey:'',embeddingUrl:'',embeddingTopK:8,llmDefaultModel:'mock',llmEndpoints:[{id:'mock',name:'mock',url:'https://example.invalid/chat/completions',apiKey:'',model:'mock',enabled:true,priority:1}]};
const serviceBuild=()=>new TechnologyGraphService({vault},serviceSettings).build(false,()=>{});
const firstBuild=await serviceBuild();
assert.equal(firstBuild.normalizationFailed,false);assert.equal(firstBuild.organizationFailed,false,firstBuild.organizationError);
assert.equal(firstBuild.graph.concepts.filter(c=>c.origin!=='inferred').length,2);
assert(firstBuild.graph.concepts.some(c => c.name === 'Natural Language Processing'));
assert(!firstBuild.graph.concepts.some(c => c.name === 'Language Processing'));
assert.equal(serviceReviews,1);
assert.equal(JSON.parse(records.get('Generated/technologies/normalization-state.json').text).version,e.NORMALIZATION_VERSION);
const callsAfterReview=serviceCalls;
const secondBuild=await serviceBuild();
test('unchanged incremental service builds make zero calls after alias and contextual name reviews',()=>{
  assert.equal(secondBuild.processedFiles,0);
  assert.equal(secondBuild.normalizationFailed,false);
  assert.equal(serviceCalls,callsAfterReview);
  assert.equal(secondBuild.graph.concepts.filter(c=>c.origin!=='inferred').length,2);
});
console.log(`${passed} resolution tests passed`);
