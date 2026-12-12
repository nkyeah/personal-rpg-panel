// Explicit paid text smoke test. Uses a copied note; never changes the real vault.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import esbuild from 'esbuild';
const args=Object.fromEntries(process.argv.slice(2).reduce((pairs,value,index,all)=>index%2?pairs:[...pairs,[value.replace(/^--/,''),all[index+1]]],[]));
if(!args.settings||!args.note||!args.output)throw Error('Pass --settings <local data.json> --note <copied note> --output <private draft JSON>');
await esbuild.build({stdin:{contents:"export {JsonLlmClient} from './src/llmClient'; export {AdaptiveRequestQueue} from './src/requestQueue'; export * from './src/mainlineAi'; export {stableHash,preprocessSourceContent} from './src/technologyGraph';",resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',outfile:'.tmp-resolution/mainline-live.mjs'});
const {JsonLlmClient,AdaptiveRequestQueue,mainlinePrompt,parseStoryDraft,validateStoryInput,stableHash,preprocessSourceContent}=await import(pathToFileURL(resolve('.tmp-resolution/mainline-live.mjs')));
const settings=JSON.parse(await readFile(args.settings,'utf8'));
const endpoint=settings.llmEndpoints.find(entry=>entry.enabled&&new URL(entry.url).hostname==='api.deepseek.com');
if(!endpoint)throw Error('No enabled official DeepSeek endpoint');
const original=await readFile(args.note,'utf8'),text=preprocessSourceContent(args.note,original);if(text.length>12000)throw Error('Note exceeds 12,000 characters');
const input=validateStoryInput({goal:'Create a learning and minimal reproduction plan from this note, with checkable notes and experiment records.',hero:'Researcher',style:'A light science-fiction research adventure with practical tasks',paths:['real-note.md']});
const notes=[{path:'real-note.md',text,hash:stableHash(original)}];
globalThis.window=globalThis;
const queue=new AdaptiveRequestQueue(1);
const client=new JsonLlmClient(queue,async options=>{
 const response=await fetch(options.url,{method:options.method,headers:{...options.headers,'Content-Type':'application/json'},body:options.body});
 return {status:response.status,headers:Object.fromEntries(response.headers),json:await response.json()};
},[endpoint],settings.llmDefaultModel,180000);
const started=Date.now();
const value=await client.chat(mainlinePrompt(input,notes),value=>{try{parseStoryDraft(value,input,notes);return true;}catch{return false;}});
const draft=parseStoryDraft(value,input,notes),quests=draft.chapters.flatMap(chapter=>chapter.quests);
assert(!/\p{Script=Han}/u.test([draft.title,draft.premise,...draft.chapters.map(chapter=>chapter.narrative),...quests.flatMap(quest=>[quest.title,quest.action,quest.acceptance])].join(' ')),'New narrative and tasks must be in English');
assert(quests.every(quest=>quest.completedAt===null));assert(draft.chapters.every(chapter=>chapter.quests.some(quest=>quest.kind==='main')));
await mkdir(dirname(resolve(args.output)),{recursive:true});await writeFile(args.output,JSON.stringify(draft,null,2));
console.log(JSON.stringify({status:'passed',noteCharacters:text.length,chapters:draft.chapters.length,mainQuests:quests.filter(quest=>quest.kind==='main').length,sideQuests:quests.filter(quest=>quest.kind==='side').length,verifiedQuotes:quests.filter(quest=>quest.evidence).length,allTasksUncompleted:true,requests:queue.metrics.started,elapsedMs:Date.now()-started}));
