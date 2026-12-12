// Explicitly opt-in paid text-model smoke test. Never logs credentials or note contents.
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import esbuild from 'esbuild';
const args=Object.fromEntries(process.argv.slice(2).reduce((a,v,i,all)=>i%2?a:[...a,[v.replace(/^--/,''),all[i+1]]],[]));
if(!args.settings || !args.note) throw Error('Pass --settings <local plugin data.json> --note <copied real note>');
await esbuild.build({stdin:{contents:"export {JsonLlmClient} from './src/llmClient'; export {AdaptiveRequestQueue} from './src/requestQueue'; export * from './src/equipmentAi';",resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',outfile:'.tmp-resolution/equipment-live.mjs'});
const {JsonLlmClient,AdaptiveRequestQueue,extractionPrompt,parseEquipmentCandidates}=await import(pathToFileURL(resolve('.tmp-resolution/equipment-live.mjs')));
const settings=JSON.parse(await readFile(args.settings,'utf8'));
const endpoint=settings.llmEndpoints.find(e=>e.enabled && new URL(e.url).hostname==='api.deepseek.com');
if(!endpoint)throw Error('No enabled official DeepSeek endpoint');
globalThis.window=globalThis;
const queue=new AdaptiveRequestQueue(1);
const client=new JsonLlmClient(queue,async options=>{
 const response=await fetch(options.url,{method:options.method,headers:{...options.headers,'Content-Type':'application/json'},body:options.body});
 return {status:response.status,headers:Object.fromEntries(response.headers),json:await response.json()};
},[endpoint],settings.llmDefaultModel,180000);
const cases=[{name:'copied real note (negative ownership)',text:await readFile(args.note,'utf8'),expected:0},
 {name:'synthetic positive/control fixture',text:'我现在的主力设备是一台 ThinkPad T14，每天用它写代码。我正在使用 Obsidian 记录笔记。想买 iPad，但还没有下单。朋友的 MacBook 很好看。',expected:2}];
for(const entry of cases){
 const started=Date.now();
 const value=await client.chat(extractionPrompt(entry.text),value=>{try{parseEquipmentCandidates(value,entry.text,'test.md');return true;}catch{return false;}});
 const candidates=parseEquipmentCandidates(value,entry.text,'test.md');
 assert.equal(candidates.length,entry.expected,entry.name);
 if(entry.expected)assert(candidates.every(c=>/ThinkPad|Obsidian/i.test(c.draft.name)));
 console.log(JSON.stringify({case:entry.name,candidates:candidates.length,evidenceValidated:true,elapsedMs:Date.now()-started}));
}
console.log(JSON.stringify({requests:queue.metrics.started,status:'passed'}));
