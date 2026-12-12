import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

await mkdir('.tmp-resolution',{recursive:true});
const outfile=resolve('.tmp-resolution/service.mjs');
await esbuild.build({stdin:{contents:"export {TechnologyGraphService} from './src/technologyGraphService'; export {TFile} from 'obsidian';",resolveDir:process.cwd(),loader:'ts'},bundle:true,format:'esm',platform:'node',outfile,
  plugins:[{name:'obsidian-test',setup(b){b.onResolve({filter:/^obsidian$/},()=>({path:resolve('scripts/obsidian-test-adapter.mjs')}));}}]});
const {TechnologyGraphService,TFile}=await import(pathToFileURL(outfile).href);
globalThis.window=globalThis;
const records=new Map();let tick=1,requests=0;
const save=(path,text)=>{const file=new TFile(path,{mtime:tick++,size:text.length});records.set(path,{file,text});return file;};
const vault={getFiles:()=>[...records.values()].map(x=>x.file).filter(x=>x instanceof TFile),getAbstractFileByPath:p=>records.get(p)?.file,
  cachedRead:async f=>records.get(f.path).text,read:async f=>records.get(f.path).text,
  create:async(p,t)=>save(p,t),modify:async(f,t)=>save(f.path,t),createFolder:async p=>records.set(p,{file:{path:p}})};

const observed = graph => graph.concepts.filter(concept => concept.origin !== 'inferred');
function organizationReply(prompt) {
  if (prompt.startsWith('Review the completed technology browsing hierarchy')) return { renames: [], placements: [], groupMoves: [] };
  if (prompt.startsWith('Plan a technology browsing hierarchy')) {
    return { groups: [
      { key:'machine-learning', name:'Machine learning', type:'domain', parent:null, summary:'Organizes the observed learning methods.' },
      { key:'methods', name:'Methods', type:'topic', parent:'machine-learning', summary:'Groups the methods retained from the test notes.' },
    ] };
  }
  const input = JSON.parse(prompt.split('INPUT:\n')[1]);
  return { assignments: input.map(concept => ({ id:concept.id, parents:['methods'] })) };
}
globalThis.__rpgRequest=async ({body})=>{
  requests++;
  const p=JSON.parse(body).messages.at(-1).content;
  let answer;
  if(p.startsWith('Extract technology evidence')) {
    const text=p.split('\nContent:\n')[1];
    answer={mentions:['LoRA','QLoRA'].filter(n=>new RegExp(`(?<![A-Za-z])${n}(?![A-Za-z])`).test(text)).map(n=>({raw_name:n,suggested_name:n,type:'method',confidence:0.99,evidence:n,evidence_level:'read',relevance:'primary'}))};
  } else if(p.startsWith('Review technology extraction for omissions')) answer={mentions:[]};
  else if(p.includes('core 主技能')) {
    const input=JSON.parse(p.split('输入：')[1]);answer={items:input.map(c=>({id:c.id,tier:'core'}))};
  } else if(p.startsWith('Discover only clear technology relations')) answer={relations:[]};
  else if(p.startsWith('Plan a technology browsing hierarchy') || p.startsWith('Place observed technologies') || p.startsWith('Review the completed technology browsing hierarchy')) answer=organizationReply(p);
  else answer={groups:[]};
  return {status:200,json:{choices:[{message:{content:JSON.stringify(answer)}}]}};
};
const settings={dataFolder:'Notes/data',analysisFolders:'Notes\nNotes/ML',scanExtensions:'md,json',maxFileChars:48000,analysisConcurrency:2,embeddingApiKey:'',embeddingUrl:'',embeddingTopK:8,llmDefaultModel:'mock',llmEndpoints:[{id:'mock',name:'mock',url:'https://example.invalid/chat/completions',apiKey:'',model:'mock',enabled:true,priority:1}]};
const make=()=>new TechnologyGraphService({vault},settings);
const build = async forceAll => {
  const result = await make().build(forceAll,()=>{});
  assert.equal(result.organizationFailed, false, result.organizationError);
  return result;
};
save('Notes/ML/a.md','LoRA(Low-Rank Adaptation)\nLoRA不是把原始权重W做低秩分解，而是把微调增量delta_W做低秩分解');
save('Notes/data/do-not-scan.json','QLoRA');
let result=await build(false);
assert.equal(result.processedFiles,1);assert.equal(observed(result.graph).length,1);
assert.equal(observed(result.graph)[0].name,'LoRA');
assert.equal(result.graph.concepts.filter(concept=>concept.origin==='inferred').length,2);
const savedOrganization = JSON.parse(records.get('Notes/data/technologies/organization-state.json').text);
assert(savedOrganization.groups.length && Object.keys(savedOrganization.assignments).length === 1);
const before=requests;
result=await build(false);
assert.equal(result.processedFiles,0);assert.equal(requests,before,'unchanged scan must make zero model calls');
assert.deepEqual(JSON.parse(records.get('Notes/data/technologies/organization-state.json').text), savedOrganization, 'a successful organization plan and placements persist across service instances');
save('Notes/ML/a.md','QLoRA');
result=await build(false);
assert.equal(result.processedFiles,1);assert.deepEqual(observed(result.graph).map(c=>c.name),['QLoRA']);
assert.ok((await make().loadMentions()).every(m=>m.rawName==='QLoRA'));
records.delete('Notes/ML/a.md');
result=await build(false);
assert.equal(observed(result.graph).length,0);assert.equal(result.graph.concepts.length,0);assert.equal((await make().loadMentions()).length,0);
// Explicit user intent overrides automatic ontology rules (not a suggested semantic merge).
save('Notes/ML/a.md','LoRA QLoRA');
await build(false);
save('Notes/data/technologies/user-overrides.json',JSON.stringify({version:1,aliases:{LoRA:'qlora'},forcedEdges:[],blockedEdges:[]}));
result=await build(false);
assert.equal(result.processedFiles,0);
assert.deepEqual(observed(result.graph).map(c=>c.name),['QLoRA']);
assert.ok((await make().loadMentions()).every(m=>m.conceptId==='qlora'));
console.log('PASS lifecycle: real-text fixture, overlapping folders, generated-data exclusion, unchanged zero-call run, changed file replacement, deleted file cleanup');
console.log('PASS explicit user alias applied to previously resolved mentions without re-extraction');

// A blocked inferred topic keeps its identity through subsequent automatic reviews.
records.clear();
save('Notes/ML/blocked-topic.md', 'LoRA is a low-rank adaptation method.');
const baselineTransport = globalThis.__rpgRequest;
result = await build(false);
const blockedTopic = result.graph.concepts.find(concept => concept.origin === 'inferred' && concept.name === 'Methods');
const blockedSource = observed(result.graph).find(concept => concept.name === 'LoRA');
assert(blockedTopic && blockedSource);
const blockedEdge = { source: blockedSource.id, target: blockedTopic.id, type: 'grouped_under' };
assert(result.graph.edges.some(edge => edge.source === blockedEdge.source && edge.target === blockedEdge.target && edge.type === blockedEdge.type));
const blockedOverrides = { version: 1, aliases: {}, forcedEdges: [], blockedEdges: [blockedEdge] };
save('Notes/data/technologies/user-overrides.json', JSON.stringify(blockedOverrides));
let protectedReviewCalls = 0;
globalThis.__rpgRequest = async options => {
  const messages = JSON.parse(options.body).messages;
  const prompt = messages.find(message => message.role === 'user' && message.content.startsWith('Review the completed technology browsing hierarchy'))?.content;
  if (!prompt?.includes('STRUCTURE REVIEW')) return baselineTransport(options);
  requests++;
  protectedReviewCalls++;
  const reviewGroups = JSON.parse(prompt.split('GROUPS:\n')[1].split('\nCATALOG:')[0]);
  assert.equal(reviewGroups.find(group => group.key === 'methods').canRename, false,
    'an inferred topic referenced by blockedEdges must be protected at the production service entry');
  let answer = { renames: [], groupMoves: [], placements: [] };
  if (protectedReviewCalls === 1) {
    answer.renames = [{ key: 'methods', name: 'Renamed methods', summary: 'Would change the blocked topic identity.' }];
  } else {
    assert(messages.some(message => message.role === 'assistant' && message.content.includes('Renamed methods')));
    assert(messages.some(message => message.role === 'user' && message.content.includes('canRename=false')));
  }
  return { status: 200, json: { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }] } };
};
result = await build(false);
assert.equal(protectedReviewCalls, 2, 'a rejected protected-topic rename is corrected through the real schema-feedback retry');
assert.equal(result.requestMetrics.retries, 1);
assert.equal(result.processedFiles, 0);
const retainedBlockedTopic = result.graph.concepts.find(concept => concept.id === blockedTopic.id);
assert.equal(retainedBlockedTopic.name, 'Methods');
assert(!retainedBlockedTopic.supportingConceptIds.includes(blockedSource.id), 'a blocked child must leave the final inferred topic support set');
assert.equal(retainedBlockedTopic.lastSeenAt, '', 'a protected topic without reachable evidence has no retained evidence timestamp');
assert(!result.graph.concepts.some(concept => concept.name === 'Renamed methods'));
assert(!result.graph.edges.some(edge => edge.source === blockedEdge.source && edge.target === blockedEdge.target && edge.type === blockedEdge.type));
assert.deepEqual(JSON.parse(records.get('Notes/data/technologies/user-overrides.json').text), blockedOverrides);
const protectedCalls = requests;
await build(false);
assert.equal(requests, protectedCalls, 'an unchanged protected-topic build makes zero model calls');
globalThis.__rpgRequest = baselineTransport;
console.log('PASS blocked inferred topics: the real service protects user-blocked identities, rejects automatic renaming with schema feedback, preserves the block and resumes with zero calls');

// Fault-injected integration: real service + isolated vault, no external calls.
records.clear(); settings.analysisConcurrency=32;
let active=0,peak=0,writes=0,peakWrites=0;
const nativeSave=vault.modify;
vault.modify=async(file,text)=>{peakWrites=Math.max(peakWrites,++writes);await new Promise(r=>setTimeout(r,1));await nativeSave(file,text);writes--;};
for(let i=0;i<96;i++)save(`Notes/ML/test-${String(i).padStart(3,'0')}.md`,`Technique${i} is a synthetic reliability fixture, not a real skill.`);
const phases={};let shouldFailFile=true;
globalThis.__rpgRequest=async({body})=>{
  const prompt=JSON.parse(body).messages.at(-1).content;
  let phase='normalize';
  if(prompt.startsWith('Extract')) phase='extract';
  else if(prompt.startsWith('Review technology extraction for omissions')) phase='coverage';
  else if(prompt.includes('core 主技能')) phase='classify';
  else if(prompt.startsWith('Discover only')) phase='relate';
  else if(prompt.startsWith('Plan a technology browsing hierarchy')) phase='organize-plan';
  else if(prompt.startsWith('Place observed technologies')) phase='organize-place';
  else if(prompt.startsWith('Review the completed technology browsing hierarchy')) phase='organize-review';
  phases[phase]??={active:0,peak:0,calls:0};const metric=phases[phase];metric.calls++;metric.peak=Math.max(metric.peak,++metric.active);
  peak=Math.max(peak,++active);
  try{
    await new Promise(r=>setTimeout(r,3+(96-metric.calls)%7));
    let value;
    if(phase==='extract'){
      const name=prompt.split('\nContent:\n')[1].match(/Technique\d+/)[0];
      if(shouldFailFile&&name==='Technique0')return {status:400,json:{}};
      value={mentions:[{raw_name:name,suggested_name:name,type:'method',confidence:.99,evidence:name,evidence_level:'mentioned',relevance:'primary'}]};
    }else if(phase==='coverage')value={mentions:[]};
    else if(phase==='classify')value={items:JSON.parse(prompt.split('输入：')[1]).map(c=>({id:c.id,tier:'core'}))};
    else if(phase==='relate')value={relations:[]};
    else if(phase==='organize-plan'||phase==='organize-place'||phase==='organize-review')value=organizationReply(prompt);
    else value={groups:[]};
    return {status:200,json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]}};
  }finally{active--;metric.active--;}
};
result=await build(false);
assert.equal(result.failedFiles.length,1);assert.equal(observed(result.graph).length,95);
assert.ok(peak>8&&peak<=32);assert.ok(phases.classify.peak>=2);assert.ok(phases.relate.peak>=2);
assert.ok(phases['organize-plan'].calls >= 1);assert.ok(phases['organize-place'].peak >= 2);
assert.ok(phases.coverage.calls >= 1 && phases.coverage.peak >= 2);
assert.equal(peakWrites,1,'checkpoint writes must remain serialized');
const extracted=phases.extract.calls;
shouldFailFile=false;
result=await build(false);
assert.equal(result.failedFiles.length,0);assert.equal(result.processedFiles,1);
assert.equal(phases.extract.calls-extracted,1,'only failed file retried');assert.equal(observed(result.graph).length,96);
const calls=Object.values(phases).reduce((sum,p)=>sum+p.calls,0);
result=await build(false);
assert.equal(result.processedFiles,0);assert.equal(Object.values(phases).reduce((sum,p)=>sum+p.calls,0),calls);
assert.equal(active,0);assert.equal(result.requestMetrics.started,0);
console.log(`PASS parallel pipeline: 96 synthetic files, peak ${peak}, parallel classification/relations, serialized writes, one-file retry, unchanged zero-call run`);
records.clear();phases.extract.peak=0;
const chunkNames=['Technique101','Technique102','Technique103'];
save('Notes/ML/chunks.md',chunkNames.map(name=>name+' '.repeat(18000-name.length)).join(''));
result=await build(false);
assert.equal(result.processedFiles,1);assert.equal(observed(result.graph).length,3);
assert.equal(phases.extract.peak,3,'one file can use concurrent chunks within the shared ceiling');
console.log('PASS same-file chunk concurrency: 3 chunks, 3 nodes, bounded by shared queue');

// Persist one successful chunk, fail a sibling, then resume in a NEW service instance.
records.clear();settings.analysisConcurrency=2;settings.maxFileChars=48000;
const normalTransport=globalThis.__rpgRequest;
const chunkCalls=new Map();let failSecond=true;
globalThis.__rpgRequest=async options=>{
  const prompt=JSON.parse(options.body).messages.at(-1).content;
  if(prompt.startsWith('Extract')){
    const content=prompt.split('\nContent:\n')[1];const id=content.match(/Technique\d+/)[0];
    chunkCalls.set(id,(chunkCalls.get(id)||0)+1);
    if(id==='Technique202'&&failSecond)return {status:400,json:{}};
  }
  return normalTransport(options);
};
save('Notes/ML/resume.md','Technique201'+' '.repeat(18000-'Technique201'.length)+'Technique202');
result=await build(false);
assert.equal(result.failedFiles.length,1);assert.equal((await make().loadMentions()).length,0,'incomplete file must not replace prior evidence');
failSecond=false;
result=await build(false);
assert.equal(result.failedFiles.length,0);assert.equal(observed(result.graph).length,2);
assert.equal(chunkCalls.get('Technique201'),1,'successful chunk reused across service instances');
assert.equal(chunkCalls.get('Technique202'),2);
save('Notes/ML/resume.md','Technique203');
result=await build(false);
assert.deepEqual(observed(result.graph).map(c=>c.name),['Technique203'],'source changes invalidate chunk cache');
await build(true);assert.equal(chunkCalls.get('Technique203'),2,'explicit full rebuild bypasses cache');
console.log('PASS chunk checkpoints: restart resumes only failed chunks, source changes invalidate cache, full rebuild bypasses cache');

// Truncation fallback uses the real extractor/schema validator and exact text evidence.
records.clear();let spans=0;
globalThis.__rpgRequest=async options=>{
  const prompt=JSON.parse(options.body).messages.at(-1).content;
  if(prompt.startsWith('Extract')){
    spans++;const content=prompt.split('\nContent:\n')[1];
    if(content.length>5000)return {status:200,json:{choices:[{finish_reason:'length',message:{content:'{"mentions":['}}]}};
    const names=['LoRA','QLoRA'].filter(n=>new RegExp(`(?<![A-Za-z])${n}(?![A-Za-z])`).test(content));
    return {status:200,json:{choices:[{finish_reason:'stop',message:{content:JSON.stringify({mentions:names.map(n=>({raw_name:n,suggested_name:n,type:'method',confidence:.99,evidence:n,evidence_level:'read',relevance:'primary'}))})}}]}};
  }
  return normalTransport(options);
};
save('Notes/ML/truncated.md',('LoRA不是把原始权重W做低秩分解，而是把微调增量delta_W做低秩分解。\nQLoRA\n').repeat(180));
result=await build(false);
assert.equal(result.failedFiles.length,0);assert.equal(result.pendingFiles,0);
assert.deepEqual(observed(result.graph).map(c=>c.name).sort(),['LoRA','QLoRA']);assert.ok(spans>1);
assert.equal((await make().loadMentions()).length,2,'overlap must not duplicate evidence');
console.log('PASS truncated real-text response: automatic subdivision, exact evidence validation, overlap deduplication');

// One timeout fans out to pending work, not hundreds of fake endpoint failures.
records.clear();settings.analysisConcurrency=2;settings.requestTimeoutSeconds=.02;
let slow=true;let transportActive=0,maxTransportActive=0;
globalThis.__rpgRequest=async options=>{
  const prompt=JSON.parse(options.body).messages.at(-1).content;
  if(prompt.startsWith('Extract')){
    maxTransportActive=Math.max(maxTransportActive,++transportActive);
    try{
      if(slow){slow=false;await new Promise(r=>setTimeout(r,45));}
      return await normalTransport(options);
    }finally{transportActive--;}
  }
  return normalTransport(options);
};
for(let i=0;i<8;i++)save(`Notes/ML/timeout-${i}.md`,`Technique${300+i}`);
result=await build(false);
assert.equal(result.failedFiles.length,0);assert.equal(result.pendingFiles,0);assert.equal(observed(result.graph).length,8);
assert.equal(result.requestMetrics.timedOut,1);assert.equal(result.requestMetrics.recoveries,1);
assert.ok(maxTransportActive<=2);assert.equal(transportActive,0);
assert.ok(!JSON.parse(records.get('Notes/data/technologies/files.json').text).some(f=>f.error?.includes('No enabled')));
console.log('PASS extraction timeout: automatic safe recovery, pending not failed, no fake endpoint error, physical cap preserved');

// Repeated timeouts stop after the recovery budget; incremental can finish later.
records.clear();settings.analysisConcurrency=1;settings.requestTimeoutSeconds=.005;
globalThis.__rpgRequest=async options=>{
  if(JSON.parse(options.body).messages.at(-1).content.startsWith('Extract'))await new Promise(r=>setTimeout(r,15));
  return normalTransport(options);
};
save('Notes/ML/outage.md','Technique401');
result=await build(false);
assert.equal(result.failedFiles.length,0);assert.equal(result.pendingFiles,1);assert.equal(result.requestMetrics.recoveries,2);
assert.equal(JSON.parse(records.get('Notes/data/technologies/files.json').text)[0].status,'pending');
await new Promise(r=>setTimeout(r,30));
settings.requestTimeoutSeconds=120;globalThis.__rpgRequest=normalTransport;
result=await build(false);assert.equal(result.pendingFiles,0);assert.equal(observed(result.graph).length,1);
console.log('PASS persistent outage: bounded recovery leaves resumable pending files; next incremental completes');

// A permanently truncated tiny response remains a genuine failure, retaining prior evidence.
const previousEvidence=records.get('Notes/data/technologies/mentions.jsonl').text;
save('Notes/ML/outage.md','Technique402');let truncatedCalls=0;
globalThis.__rpgRequest=async options=>{
  if(JSON.parse(options.body).messages.at(-1).content.startsWith('Extract')){
    truncatedCalls++;return {status:200,json:{choices:[{finish_reason:'length',message:{content:'{'}}]}};
  }
  return normalTransport(options);
};
result=await build(false);
assert.equal(result.failedFiles.length,1);assert.equal(truncatedCalls,1,'minimum chunk size prevents unbounded splitting');
assert.equal(records.get('Notes/data/technologies/mentions.jsonl').text,previousEvidence);
assert.deepEqual(observed(result.graph).map(c=>c.name),['Technique401']);
console.log('PASS permanent truncation: bounded terminal failure preserves previous file evidence');

// Optional private source copy exercises the Mamba omission without committing personal notes.
const mambaText = process.argv[2] ? await readFile(resolve(process.argv[2]), 'utf8')
  : '# Mamba\n\nMamba uses selective state spaces for sequence modeling.\nThe Selection Mechanism adapts computation to the input.\n';
assert(/\bmamba\b/i.test(mambaText));
assert(/selection mechanism|选择机制/i.test(mambaText));
let mambaPrimaryCalls = 0, mambaCoverageCalls = 0, coverageUnavailable = false;
const mambaRequests = [];
globalThis.__rpgRequest = async options => {
  const prompt = JSON.parse(options.body).messages.at(-1).content;
  mambaRequests.push(prompt.startsWith('Extract') ? 'primary' : prompt.startsWith('Review technology extraction for omissions') ? 'coverage' : 'other');
  const content = prompt.split('\nContent:\n')[1];
  if (prompt.startsWith('Extract')) {
    mambaPrimaryCalls++;
    const raw = content.match(/selection mechanism|选择机制/i)?.[0];
    assert(raw);
    return { status:200, json:{ choices:[{ finish_reason:'stop', message:{ content:JSON.stringify({ mentions:[
      { raw_name:raw, suggested_name:'Selection Mechanism', type:'method', confidence:.99, evidence:raw, evidence_level:'read', relevance:'supporting' },
    ] }) } }] } };
  }
  if (prompt.startsWith('Review technology extraction for omissions')) {
    mambaCoverageCalls++;
    const covered = JSON.parse(prompt.split('EXISTING MENTIONS:\n')[1].split('\nThe following')[0]);
    assert(covered.some(item => item.suggested_name === 'Selection Mechanism'));
    if (coverageUnavailable) { coverageUnavailable = false; return { status:400, json:{} }; }
    const raw = content.match(/\bmamba\b/i)?.[0];
    assert(raw, 'the omitted Mamba concept must be present in the supplied body');
    return { status:200, json:{ choices:[{ finish_reason:'stop', message:{ content:JSON.stringify({ mentions:[
      { raw_name:raw, suggested_name:'Mamba', type:'model', confidence:.99, evidence:raw, evidence_level:'read', relevance:'primary' },
    ] }) } }] } };
  }
  return normalTransport(options);
};
records.clear(); settings.analysisConcurrency = 2; settings.requestTimeoutSeconds = 120;
save('Notes/ML/mamba.md', mambaText);
result = await build(false);
assert.equal(result.failedFiles.length, 0);
assert.deepEqual(observed(result.graph).map(concept => concept.name).sort(), ['Mamba', 'Selection Mechanism']);
const mamba = observed(result.graph).find(concept => concept.name === 'Mamba');
const sourceMention = (await make().loadMentions()).find(mention => mention.conceptId === mamba.id);
assert(sourceMention && sourceMention.evidence === mambaText.match(/\bmamba\b/i)[0]);
assert(mambaText.includes(sourceMention.evidence));
assert.equal(mambaPrimaryCalls, 1); assert.equal(mambaCoverageCalls, 1);
const unchangedMambaCalls = mambaRequests.length;
await build(false);
assert.equal(mambaRequests.length, unchangedMambaCalls, 'a complete primary and coverage pass needs zero incremental model calls');
console.log(`PASS Mamba coverage: the primary Selection Mechanism omission is supplemented with an exact body quote${process.argv[2] ? ' from the private real note' : ''}`);

const legacyIndex = JSON.parse(records.get('Notes/data/technologies/files.json').text);
for (const file of legacyIndex) file.extractionVersion = 3;
save('Notes/data/technologies/files.json', JSON.stringify(legacyIndex));
for (const path of [...records.keys()]) if (path.includes('/coverage-cache/')) records.delete(path);
await build(false);
assert.equal(mambaPrimaryCalls, 1, 'v3 primary checkpoints remain usable during the v4 coverage upgrade');
assert.equal(mambaCoverageCalls, 2);
console.log('PASS extraction version upgrade: v3 successful primary chunks survive and only missing coverage is requested');

records.clear(); mambaPrimaryCalls = 0; mambaCoverageCalls = 0; coverageUnavailable = true;
save('Notes/ML/mamba.md', mambaText);
result = await build(false);
assert.equal(result.failedFiles.length, 1);
assert.equal(mambaPrimaryCalls, 1); assert.equal(mambaCoverageCalls, 1);
assert.equal((await make().loadMentions()).length, 0, 'a failed coverage pass keeps incomplete file evidence unpublished');
const primaryCheckpoint = [...records.keys()].find(path => path.includes('/extraction-cache/'));
assert(primaryCheckpoint);
assert(Object.values(JSON.parse(records.get(primaryCheckpoint).text).chunks).some(chunk => chunk.status === 'done'));
result = await build(false);
assert.equal(result.failedFiles.length, 0);
assert.equal(mambaPrimaryCalls, 1, 'restarting after coverage failure must reuse successful primary chunks');
assert.equal(mambaCoverageCalls, 2);
assert([...records.keys()].some(path => path.includes('/coverage-cache/')));
assert.deepEqual(observed(result.graph).map(concept => concept.name).sort(), ['Mamba', 'Selection Mechanism']);
const recoveredMambaCalls = mambaRequests.length;
await build(false);
assert.equal(mambaRequests.length, recoveredMambaCalls);
console.log('PASS coverage restart: only the failed coverage is retried, successful primary evidence is reused, then unchanged builds make zero model calls');

const embeddingSettings={...settings,analysisConcurrency:32,embeddingApiKey:'local-test-key',embeddingUrl:'https://embedding.invalid/v1/embeddings',embeddingModel:'test-vectors'};
const embeddingConcepts=Array.from({length:155},(_,index)=>({id:'topic-'+index,name:'Topic '+String(index).padStart(3,'0'),type:'method',aliases:[],documentCount:1,evidenceCount:1,proficiencyScore:1,lastSeenAt:''}));
const embeddingDelay=()=>new Promise(resolve=>setTimeout(resolve,3));
const embeddingBatches=[];let embeddingQueries=0,embeddingActive=0,embeddingPeak=0,failMiddleBatch=false;
globalThis.__rpgRequest=async ({url,body})=>{
  assert.equal(url,embeddingSettings.embeddingUrl);
  const input=JSON.parse(body).input;
  embeddingPeak=Math.max(embeddingPeak,++embeddingActive);
  try {
    await embeddingDelay();
    if(input.length>1){
      embeddingBatches.push([...input]);
      if(failMiddleBatch&&input.some(text=>text.startsWith('Topic 064\n')))throw Error('temporary embedding outage');
    }else embeddingQueries++;
    return {status:200,json:{data:input.map((text,index)=>{
      const topic=Number(text.match(/Topic (\d+)/)[1]);
      return {index,embedding:[Math.sin(topic),Math.cos(topic),1]};
    })}};
  } finally {embeddingActive--;}
};
const embeddingService=new TechnologyGraphService({vault},embeddingSettings);
embeddingService.requestQueue.begin(32);
const embeddingCache={};
const recalled=await Promise.all(embeddingConcepts.slice(0,32).map(concept=>embeddingService.recallCandidates(concept.name+' '+concept.type,embeddingConcepts,embeddingCache)));
assert.equal(embeddingBatches.length,3,'parallel sources share one backfill partitioned into at most 64 inputs');
assert(embeddingBatches.every(input=>input.length<=64));
assert.equal(embeddingBatches.flat().length,155);
assert.equal(new Set(embeddingBatches.flat()).size,155,'every missing entity is embedded once');
assert.equal(Object.keys(embeddingCache).length,155);
assert.equal(embeddingQueries,32,'each source retains its original query-embedding representation');
for(const [index,candidates] of recalled.entries())assert(candidates.some(concept=>concept.id===embeddingConcepts[index].id));
assert(embeddingPeak>1&&embeddingPeak<=32);assert.equal(embeddingActive,0);
const savedVectors=JSON.stringify(embeddingCache);
await embeddingService.recallCandidates('Topic 032 method',embeddingConcepts,embeddingCache);
assert.equal(embeddingBatches.length,3,'a populated index is reused');
assert.equal(JSON.stringify(embeddingCache),savedVectors);
console.log('PASS embedding backfill: concurrent sources share one bounded index fill, preserve query vectors and reuse the cached index');

const retryService=new TechnologyGraphService({vault},embeddingSettings);
retryService.requestQueue.begin(32);
const retryCache={};embeddingBatches.length=0;failMiddleBatch=true;
const previousWarn=console.warn;console.warn=()=>{};
try {
  const fallback=await Promise.all(embeddingConcepts.slice(0,16).map(concept=>retryService.recallCandidates(concept.name+' '+concept.type,embeddingConcepts,retryCache)));
  assert(fallback.every(candidates=>candidates.length>0));
} finally {console.warn=previousWarn;}
assert.equal(embeddingBatches.length,3);
assert.equal(Object.keys(retryCache).length,91,'successful index partitions survive a failed partition');
assert.equal(embeddingActive,0,'failed shared fills drain physical requests');
failMiddleBatch=false;
await retryService.recallCandidates('Topic 064 method',embeddingConcepts,retryCache);
assert.equal(embeddingBatches.length,4);
assert.equal(embeddingBatches[3].length,64,'a retry embeds only the missing partition');
assert.equal(Object.keys(retryCache).length,155);
assert.equal(retryService.requestQueue.metrics.active,0);
console.log('PASS embedding recovery: one shared failure falls back safely, preserves completed partitions and retries only missing vectors');
