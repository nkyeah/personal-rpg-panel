import { readFile, writeFile, readdir, mkdir, stat, access } from 'node:fs/promises';
import { resolve, relative, dirname, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

// Replays the ACTUAL plugin service against an isolated vault. No copied implementation.
const args=Object.fromEntries(process.argv.slice(2).map(arg=>{const i=arg.indexOf('=');return [arg.slice(2,i),arg.slice(i+1)];}));
const sourceRoot=resolve(args.source||'../../work/MachineLearning');
const outRoot=resolve(args.output||'../../work/benchmark');
const cacheRoot=resolve(args.cache||'../../work/api-cache');
const limit=Number(args.limit||98),maxCalls=Number(args['max-calls']||180);
const endpoint='https://api.deepseek.com/chat/completions';
const model=process.env.DEEPSEEK_MODEL||'deepseek-flash';
const key=process.env.DEEPSEEK_API_KEY;
const hash=value=>createHash('sha256').update(value).digest('hex');
const usage={network_calls:0,cache_hits:0,input_tokens:0,output_tokens:0,model,endpoint};
await mkdir(outRoot,{recursive:true});await mkdir(cacheRoot,{recursive:true});
const requestLog=[];
let report;
const stagePrefixes=[
  ['Plan a technology browsing hierarchy','organization-plan'],
  ['Place observed technologies','organization-placement'],
  ['Review the completed technology browsing hierarchy','organization-review'],
  ['Review technology extraction for omissions','extraction-coverage'],
];
const attemptedRequests=new Set();
globalThis.window=globalThis;
globalThis.__rpgRequest=async options=>{
  if(options.url!==endpoint)throw Error('Benchmark only permits the official DeepSeek endpoint');
  const request=JSON.parse(options.body);request.model=model;
  const cachePath=resolve(cacheRoot,`${hash(JSON.stringify(request))}.json`);
  const repeated=attemptedRequests.has(cachePath);
  attemptedRequests.add(cachePath);
  if(!repeated)try { const json=JSON.parse(await readFile(cachePath,'utf8'));usage.cache_hits++;return {status:200,json}; }catch(error){if(error.code!=='ENOENT')throw error;}
  if(!key)throw Error('DEEPSEEK_API_KEY must be supplied through the environment');
  if(usage.network_calls>=maxCalls)throw Error('API call budget exhausted');
  usage.network_calls++;
  const started=Date.now();
  const response=await fetch(endpoint,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:`Bearer ${key}`},body:JSON.stringify(request),signal:AbortSignal.timeout(Number(args.timeout||300)*1000)});
  const json=await response.json();
  usage.input_tokens+=json.usage?.prompt_tokens||0;usage.output_tokens+=json.usage?.completion_tokens||0;
  const prompt=request.messages?.find(message=>message.role==='user')?.content||'';
  const phase=stagePrefixes.find(([prefix])=>prompt.startsWith(prefix))?.[1]||'extraction-or-resolution';
  requestLog.push({phase,request_hash:hash(JSON.stringify(request)),usage:json.usage,finish_reason:json.choices?.[0]?.finish_reason,status:response.status,elapsed_ms:Date.now()-started,content_characters:json.choices?.[0]?.message?.content?.length||0,reasoning_characters:json.choices?.[0]?.message?.reasoning_content?.length||0});
  let validJson=false;
  try { JSON.parse(json.choices?.[0]?.message?.content||'');validJson=true; } catch {}
  if(response.ok&&json.choices?.[0]?.finish_reason==='stop'&&validJson)await writeFile(cachePath,JSON.stringify(json));
  await writeFile(resolve(outRoot,'usage.json'),JSON.stringify({usage,requests:requestLog},null,2));
  return {status:response.status,json,headers:Object.fromEntries(response.headers)};
};
const bundle=resolve(outRoot,'service.mjs');
// Export the very same TFile constructor used by the bundle for instanceof checks.
await esbuild.build({stdin:{contents:"export {TechnologyGraphService} from './src/technologyGraphService'; export {TFile} from 'obsidian';",resolveDir:process.cwd(),loader:'ts'},bundle:true,format:'esm',platform:'node',outfile:bundle,
  plugins:[{name:'obsidian-test',setup(build){build.onResolve({filter:/^obsidian$/},()=>({path:resolve('scripts/obsidian-test-adapter.mjs')}));}}]});
const {TechnologyGraphService,TFile}=await import(pathToFileURL(bundle).href+`?v=${Date.now()}`);
async function list(root) {
  const result=[];
  for(const entry of await readdir(root,{withFileTypes:true})) {
    if(entry.isSymbolicLink())continue;
    const path=resolve(root,entry.name);
    if(entry.isDirectory())result.push(...await list(path));else if(entry.name.endsWith('.md'))result.push(path);
  }
  return result.sort();
}
const allPaths=await list(sourceRoot);
let selected=allPaths.slice(0,limit);
if(args.sample==='representative') {
  const wanted=['ArticlesDev/LoRA.md','Models/CNN族/CNN.md','Models/一堆注意力机制/自注意力.md','Models/一堆注意力机制/channel_attention模块.md','Models/YOLO/YOLOV8.md','watertalk/深度学习任务汇总.md','LLM/提示词/ai图片进一步变真实.md','Models/CNN族/转置卷积.md'];
  selected=allPaths.filter(path=>wanted.includes(relative(sourceRoot,path).replaceAll(sep,'/')));
}
const files=new Map();
for(const path of selected) {
  const pathStat=await stat(path),logical=`MachineLearning/${relative(sourceRoot,path).replaceAll(sep,'/')}`;
  files.set(logical,{file:new TFile(logical,{mtime:pathStat.mtimeMs,size:pathStat.size}),content:await readFile(path,'utf8')});
}
const datasetRoot=resolve(outRoot,'vault');await mkdir(datasetRoot,{recursive:true});
const checked=path=>{const absolute=resolve(datasetRoot,path);if(!absolute.startsWith(datasetRoot+sep))throw Error('Outside isolated test vault');return absolute;};
async function loadGenerated() {
  const walk=async root=>{for(const entry of await readdir(root,{withFileTypes:true})){const path=resolve(root,entry.name),logical=relative(datasetRoot,path).replaceAll(sep,'/');if(entry.isDirectory()){files.set(logical,{file:{path:logical}});await walk(path);}else{const s=await stat(path);files.set(logical,{file:new TFile(logical,{mtime:s.mtimeMs,size:s.size}),content:await readFile(path,'utf8')});}}};
  await walk(datasetRoot);
}
await loadGenerated();
const save=async(path,content)=>{await mkdir(dirname(checked(path)),{recursive:true});await writeFile(checked(path),content);const file=new TFile(path,{mtime:Date.now(),size:Buffer.byteLength(content)});files.set(path,{file,content});return file;};
const vault={
  getFiles:()=>[...files.values()].map(v=>v.file).filter(f=>f instanceof TFile),
  getAbstractFileByPath:path=>files.get(path)?.file??null,
  cachedRead:async file=>files.get(file.path).content,
  read:async file=>files.get(file.path).content,
  create:save,modify:async(file,content)=>save(file.path,content),
  createFolder:async path=>{await mkdir(checked(path),{recursive:true});files.set(path,{file:{path}});},
};
const settings={dataFolder:'dataset',analysisFolders:'MachineLearning',scanExtensions:'md',maxFileChars:Number(args['max-chars']||250000),analysisConcurrency:Number(args.concurrency||3),requestTimeoutSeconds:Number(args.timeout||300),
  embeddingApiKey:'',embeddingUrl:'',embeddingTopK:8,llmDefaultModel:model,llmEndpoints:[{id:'deepseek',name:'DeepSeek Flash',url:endpoint,apiKey:key||'',model,enabled:true,priority:1}]};
const service=new TechnologyGraphService({vault},settings);
let lastProgress=0;
const progress=p=>{if(Date.now()-lastProgress>3000||['done','partial','normalize','relate'].includes(p.phase)){console.log(`${p.phase}: ${p.current}/${p.total} ${p.detail}`);lastProgress=Date.now();}};
try {
  const result=await service.build(args.force==='true',progress);
  const mentions=await service.loadMentions();
  const evidenceFailures=mentions.filter(m=>!files.get(m.filePath)?.content.includes(m.evidence));
  report={...result,graph:undefined,selected_files:selected.length,total_available:allPaths.length,entities:result.graph.concepts.length,edges:result.graph.edges.length,
    primary_entities:result.graph.concepts.filter(c=>c.displayTier!=='detail'&&((c.primaryEvidenceCount||0)>0||c.type==='domain'||c.type==='task')).length,
    mentions:mentions.length,evidence_failures:evidenceFailures.map(m=>m.id),usage};
  await writeFile(resolve(outRoot,'report.json'),JSON.stringify(report,null,2));
  await writeFile(resolve(outRoot,'graph.json'),JSON.stringify(result.graph,null,2));
  console.log(JSON.stringify(report,null,2));
  if(result.failedFiles.length||result.pendingFiles||result.deferredMentions||result.normalizationFailed||result.organizationFailed||result.failedRelations||evidenceFailures.length)process.exitCode=1;
} catch(error) { console.error(error.message);process.exitCode=1; }
finally {
  const data=JSON.stringify({usage,requests:requestLog,report},null,2);
  await writeFile(resolve(outRoot,'usage.json'),data);
  await mkdir(resolve(outRoot,'run-history'),{recursive:true});
  await writeFile(resolve(outRoot,'run-history',`${Date.now()}.json`),data);
}
