import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({stdin:{contents:"export * from './src/diaryExtract';export * from './src/diaryDiscovery'",resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node'});
const {discoverDiary,extractDiary,MAX_DISCOVERY_TEXT}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const path='Diaries/2026-11-22 review.md',today='2026-11-22';
const local='昨天我收到了论文的正式录用通知。', extra='我在社区礼堂举办了人生第一场摄影展。';
const category='experience', importance='notable';
const event=(quote,overrides)=>({quote,category,importance,...overrides});
const test=async(body,events,check=()=>{})=> {
	let calls=0;
	const result=await discoverDiary(path,body,today,async prompt=>{calls++;check(prompt);return JSON.stringify({events})});
	assert.equal(calls,1);return result;
};
const want=extractDiary(path,local,today)[0];
const first=(await test(local,[event(local,{date:'1900',title:'Hacked',path:'fake.md',category:'turning-point'})]))[0];
assert.equal(first.date,'2026-11-21');assert.equal(first.id,want.id);assert.equal(first.title,want.title);assert.equal(first.path,path);assert.equal(first.category,want.category);
const all=await test(local+'\n'+extra,[event(extra),event(extra),event('I won a world title.'),event(local)]);
assert.equal(all.length,2);assert.equal(all[0].date,'');assert.equal(all[0].title,extra.slice(0,-1));assert.equal(all[0].quote,extra);
let calls=0;const noCall=async()=>{calls++;return {events:[]};};
for(const bad of ['../escape.md','/other/note.md','folder//note.md','C:/a.md','a\\b.md','folder/.','not-md.txt']){
	await assert.rejects(discoverDiary(bad,local,today,noCall),/Markdown/);
}
await assert.rejects(discoverDiary(path,local+'a'.repeat(MAX_DISCOVERY_TEXT),today,noCall),/limit/);
for(const skip of ['我计划完成实验项目。','## 明日计划\n'+extra,'> '+extra,'---\nname: '+extra+'\n---',
	'如果明天顺利，我获得了竞赛大奖。','我的朋友举办了摄影展。','I hope my paper was accepted.','~~~\n'+extra+'\n~~~','我没有参加摄影展。','我将会完成项目。','我在网页中看到了一场摄影展。',
	'我完成了一个脚本，密钥：placeholder-secrettokenvalue。','我完成了这个工具，token=sk-notARealApiKey012345678。']){
	assert.deepEqual(await discoverDiary(path,skip,today,noCall),[],skip);
}
assert.equal(calls,0);
await assert.rejects(test(local,[event('我收到了论文的正式录用通知')]),/eligible/);
await assert.rejects(test(extra,[event(extra,{category:'invalid'})]),/eligible/);
await assert.rejects(test(local,Array.from({length:9},()=>event(local))),/8/);
await assert.rejects(discoverDiary(path,extra,today,async()=>'<b>INVALID</b>'),/JSON/);
await assert.rejects(discoverDiary(path,extra,today,async()=>{throw Error('offline')}),/offline/);
assert.deepEqual(await test(extra,[]),[]);
const privacy=extra+'\n> quoted private detail\n## 明日计划\nprivate plan';
await test(privacy,[event(extra)],prompt=>{assert.ok(prompt.includes(extra));assert.ok(!prompt.includes('quoted private detail'));assert.ok(!prompt.includes('private plan'));assert.ok(!prompt.includes(path));});
const exc='---\nexcalidraw-plugin: parsed\n---\n# Excalidraw Data\n## Text Elements\n'+local+' ^123456\n## Drawing\n'+'z'.repeat(MAX_DISCOVERY_TEXT+100);
assert.equal((await test(exc,[event(local)],p=>assert.ok(!p.includes('zzzzz')))).length,1);
console.log('PASS opt-in diary discovery: single-call cap, new recall, exact evidence, redaction, no invented facts/dates, scope and failures; mock model only.');
