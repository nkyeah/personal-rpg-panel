import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import esbuild from 'esbuild';
await esbuild.build({stdin:{contents:"export {DiaryService} from './src/diaryService'; export {anchorId} from './src/diaryAnchor'; export * from './src/diaryMarkdown'; export {TFile} from 'obsidian';",resolveDir:process.cwd(),loader:'ts'},bundle:true,format:'esm',platform:'node',outfile:'.tmp-resolution/test-diary-service.mjs',alias:{obsidian:resolve('scripts/obsidian-test-adapter.mjs')}});
const {DiaryService,TFile,readJournal,applyConfirmation,anchorId}=await import(pathToFileURL(resolve('.tmp-resolution/test-diary-service.mjs')));
globalThis.window=globalThis;
const docs=new Map(), folders=new Map(), reads=[],writes=[], modified=new Set();
const put=(path,text)=>{const f=new TFile(path);docs.set(path,{f,text});return f;};
const journal='Panel/mainline/Mainline.md',cache='Panel/mainline/diary-review-v1.json',a='Diary/2025-01-01 review.md',b='Diary/Sub/2025-01-02 review.md';
const legacy='Panel/mainline/mainline.json', legacyRaw=' {"old":true} ';put(legacy,legacyRaw);
const opts={dataFolder:'Panel',mainlineDiaryFolders:['Diary','Diary/Sub']};
let fail=false, opened='';
let beforeNextProcess;
const api={getAbstractFileByPath:path=>docs.get(path)?.f??folders.get(path),getMarkdownFiles:()=>[...docs.values()].map(x=>x.f).filter(f=>f.extension==='md'),
	read:async f=>{reads.push(f.path);if(modified.has(f.path))throw Error('Unavailable');return docs.get(f.path).text;},
	createFolder:async path=>{folders.set(path,{path});}, create:async (p,t)=>{if(docs.has(p)||fail)throw Error('Write failed');writes.push(p);return put(p,t);},
	process:async (f,fn)=>{
		if(fail)throw Error('Write failed');
		const change=beforeNextProcess;
		beforeNextProcess=undefined;
		change?.(f.path);
		const next=fn(docs.get(f.path).text);
		writes.push(f.path);put(f.path,next);
	}};
const app={vault:api,workspace:{getLeaf:()=>({openFile:async f=>{opened=f.path;}})}};
const svc=new DiaryService(app,()=>opts);
const q='I won a research scholarship.', r='I joined the robotics lab.', future='I plan to win a research scholarship.';
put(a,q+'\n'+future);put(b,r);put('Diary-extra/no.md',q);put('Diary/.private/ad.md',q);put('Panel/mainline/processed.md',q);
assert.deepEqual(await svc.load(),{events:[],pending:[],files:0,missing:[],errors:[]});assert.deepEqual(writes,[]);
let snap=await svc.scan();assert.deepEqual(new Set(snap.pending.map(c=>c.quote)),new Set([q,r]));assert.equal(snap.files,2);
assert.deepEqual(writes,[cache]);assert(!docs.has(journal));assert(!reads.includes('Diary-extra/no.md'));assert(!reads.includes('Diary/.private/ad.md'));
const aw=snap.pending.find(c=>c.path===a), lab=snap.pending.find(c=>c.path===b);
await svc.scan();assert.equal(writes.length,1,'unchanged cache not rewritten');
reads.length=0;await svc.scan([a]);assert(reads.includes(a)&&!reads.includes(b),'watcher reads only changed diaries');assert.equal(writes.length,1);
await assert.rejects(svc.confirm(aw.id,{date:'2999-01'}),/past events/);
await assert.rejects(svc.confirm(aw.id,{date:'2025-02-30'}),/date/);assert(!docs.has(journal));
put(a,q+'\n'+future+'\nA new paragraph.');await assert.rejects(svc.confirm(aw.id),/source diary changed/i);
await svc.scan([a]);fail=true;await assert.rejects(svc.confirm(aw.id),/Write failed/);assert(!docs.has(journal));fail=false;
snap=await svc.confirm(aw.id,{title:'Scholarship awarded',importance:'milestone'});assert.equal(snap.events.length,1);
assert.equal(snap.pending.length,1);assert.equal(snap.events[0].sources[0].quote,q);
const journalWrites=writes.filter(p=>p===journal).length;await svc.confirm(aw.id);assert.equal(writes.filter(p=>p===journal).length,journalWrites);
const crlf=docs.get(journal).text.replace('## Scholarship awarded','## My hand-edited scholarship').replaceAll('\n','\r\n')+'\r\nManual closing paragraph\r\n';
put(journal,crlf);snap=await svc.load();assert.equal(snap.events[0].title,'My hand-edited scholarship');
snap=await svc.confirm(lab.id,undefined,aw.id);assert.equal(snap.events.length,1);assert.equal(snap.events[0].sources.length,2);
assert(docs.get(journal).text.endsWith('Manual closing paragraph\r\n'));assert.equal(docs.get(journal).text.replace(/<!-- mainline:source [^\n]+\nSource: [^\n]+\n> I joined the robotics lab\.\n/,''),crlf);
await svc.open(b);assert.equal(opened,b);await assert.rejects(svc.open('missing.md'),/missing/i);
put(b,'No record of this event remains.');snap=await svc.scan([b]);assert.deepEqual(snap.missing,[b]);assert.equal(snap.events.length,1);
put(b,r);snap=await svc.scan([b]);assert.deepEqual(snap.missing,[]);docs.delete(b);snap=await svc.scan([b]);assert.deepEqual(snap.missing,[b]);
const newB='Diary/Renamed/2025-01-02 review.md';put(newB,r);snap=await svc.scan([b,newB]);assert.equal(snap.events.length,1);assert.equal(snap.pending.length,1);
await svc.dismiss(snap.pending[0].id);assert.equal((await svc.scan()).pending.length,0);
modified.add(a);snap=await svc.scan();assert.equal(snap.errors.length,1);assert.equal(snap.events.length,1);modified.clear();assert.equal((await svc.scan()).errors.length,0);
const originalCache=docs.get(cache).text, originalMD=docs.get(journal).text;put(cache,'{"version":99}');await assert.rejects(svc.scan(),/cache is damaged/);assert.equal(docs.get(cache).text,'{"version":99}');put(cache,originalCache);
put(journal,originalMD.replace('<!-- mainline:/event -->','<!-- mainline:broken -->'));await assert.rejects(svc.scan(),/damaged/);assert.equal(docs.get(cache).text,originalCache);put(journal,originalMD);
const weird={...aw,id:'e-odd',path:'Diary/[odd] #100% (1).md',quote:'I won [again](x) **this year**.'};
const oddDoc=applyConfirmation(null,'Panel/mainline',weird);
assert.deepEqual(readJournal(oddDoc,'Panel/mainline')[0].sources,[{id:weird.id,path:weird.path,quote:weird.quote}]);
assert.equal(readJournal(oddDoc.replace(/\(<([^>]+)>\)/,'($1)'),'Panel/mainline')[0].path,weird.path);
assert.equal(docs.get(legacy).text,legacyRaw);assert(!writes.includes(legacy));assert(![...new Set(writes)].some(p=>![cache,journal].includes(p)));
opts.mainlineDiaryFolders=['Other'];put('Other/2025-02-01.md',q);reads.length=0;snap=await svc.scan([a]);assert(reads.includes('Other/2025-02-01.md'));assert(!reads.includes(a));assert.equal(snap.events.length,1);assert.equal(snap.files,1);
const one='Other/2025-02-01.md',text='I spoke at my first public hearing.', prop={...aw,id:'e-extra',path:one,quote:text,title:'Reviewed laboratory milestone'};
await svc.openChronicle();assert.equal(opened,journal);assert(svc.sourceExists(one));assert(!svc.sourceExists('Other/missing.md'));
assert.deepEqual(svc.listDiaries(),[one]);
let calls=0;
await assert.rejects(svc.discover(a,()=>{calls++;}),/inside the configured/);assert.equal(calls,0);
put(one,q+'\n'+text);
await assert.rejects(svc.discover(one,async()=>[{...prop,quote:'Not in the diary.'}]),/does not match/);
await assert.rejects(svc.discover(one,async()=>{put(one,q);return [prop];}),/changed/);
put(one,q+'\n'+text);snap=await svc.discover(one,async(p,body)=>{assert.equal(p,one);assert(body.includes(text));return [prop,prop];});
assert.equal(snap.pending.filter(c=>c.quote===text).length,1);assert.equal(snap.events.length,1);
const discovered=snap.pending.find(c=>c.quote===text).id;
assert.equal((await svc.scan()).pending.filter(c=>c.id===discovered).length,1);
put(one,q+'\n'+text+'\nAnother diary paragraph.');assert((await svc.scan()).pending.some(c=>c.id===discovered));
put(one,q+'\n> '+text);assert(!(await svc.scan()).pending.some(c=>c.id===discovered));
put(one,q+'\n'+text);await svc.discover(one,async()=>[prop]);
await svc.dismiss(discovered);snap=await svc.discover(one,async()=>[prop,{...prop,id:'e-repeat'}]);assert(!snap.pending.some(c=>c.quote===text));
const oldCache=docs.get(cache).text;
await assert.rejects(svc.discover(one,async()=>{opts.mainlineDiaryFolders=['Elsewhere'];return []; }),/settings changed/);assert.equal(docs.get(cache).text,oldCache);
const lines=Array.from({length:8},(_,i)=>'I spoke at my first public hearing number '+i+'.');
put('Elsewhere/2025-01-01.md',lines.join('\n'));put('ELSEWHERE/secret.md',q);
snap=await svc.scan();assert.equal(snap.pending.length,0);assert(!reads.includes('ELSEWHERE/secret.md'));
let baseline=writes.length;snap=await svc.scanPassages();assert.deepEqual(snap.passageReport,{added:6,more:true});assert(snap.pending.every(c=>c.origin==='passage'));assert.equal(writes.length,baseline+1);
await svc.dismiss(snap.pending[0].id);snap=await svc.scanPassages();assert.deepEqual(snap.passageReport,{added:2,more:false});assert.equal(snap.pending.length,7);
baseline=writes.length;snap=await svc.scanPassages();assert.deepEqual(snap.passageReport,{added:0,more:false});assert.equal(writes.length,baseline);
put('Elsewhere/2025-01-01.md','> '+lines.join('\n> '));assert.equal((await svc.scan()).pending.length,0);
assert.equal(docs.get(journal).text,originalMD);
const anchorPath='Elsewhere/2025-02-05.md', quote='signed on the dotted line';
const paragraph='That evening, with three witnesses, I '+quote+'.';
const textBody='Separate paragraph.\n\n'+paragraph+'\n';
const anchor=await anchorId(textBody,quote);
assert.match(anchor,/^ref-v1-[0-9a-f]{64}$/);
assert.equal(await anchorId(textBody.replaceAll('\n','\r\n'),quote),anchor);
await assert.rejects(anchorId(textBody,'missing'),/exactly once/);
await assert.rejects(anchorId(textBody+'\n'+paragraph,quote),/exactly once/);
await assert.rejects(anchorId('aaa','aa'),/exactly once/);
await assert.rejects(anchorId(textBody,'Separate paragraph.\n'),/one diary line/);
const originalEvent={...aw,id:anchor,path:anchorPath,quote,title:'Signed an agreement',date:'2025-02-05'};
put(anchorPath,textBody);const annotated=applyConfirmation(originalMD,'Panel/mainline',originalEvent);
put(journal,annotated);
for(const op of [()=>svc.scan(),()=>svc.scanPassages(),()=>svc.discover(anchorPath,async()=>[])]){
	put(anchorPath,textBody);assert(!(await op()).missing.includes(anchorPath));
	put(anchorPath,'Unrelated note.\n\n'+textBody+'\nAnother paragraph.');assert(!(await op()).missing.includes(anchorPath));
	put(anchorPath,textBody.replace('I signed','I never signed'));assert((await op()).missing.includes(anchorPath));
	put(anchorPath,textBody+'\n'+paragraph);assert((await op()).missing.includes(anchorPath));
}
put(anchorPath,textBody);
await assert.rejects(svc.discover(anchorPath,async()=>[originalEvent]),/eligible complete evidence/);
assert.equal(docs.get(journal).text,annotated);

const undated={...originalEvent,id:'remembered-agreement',title:'An agreement with no date yet',date:''};
const undatedRaw=applyConfirmation(annotated,'Panel/mainline',undated)
	.replace('Date: Unknown','Date:  \tUnknown \t')
	.replace(/\r?\n/g,'\r\n')+'\r\nUnmanaged note: Unknown';
put(journal,undatedRaw);
const undatedSnapshot=await svc.load();
assert(undatedSnapshot.events.some(e=>e.id===undated.id && e.date===''));
const beforeDateWrite=writes.length;
await assert.rejects(svc.setDate('removed-entry','2025'),/no longer exists/);
for(const bad of ['', '2025-2', '2025-02-29', '2025-13', '0000', '2025\n', '2025-01-01\nDate: Unknown']) {
	await assert.rejects(svc.setDate(undated.id,bad),/valid date/);
}
await assert.rejects(svc.setDate(undated.id,'9999-01'),/future/);
fail=true;
await assert.rejects(svc.setDate(undated.id,'2025-02'),/Write failed/);
fail=false;
assert.equal(docs.get(journal).text,undatedRaw);
assert.equal(writes.length,beforeDateWrite);
beforeNextProcess=p=>put(p,undatedRaw+'\r\nAn Obsidian tab changed the file.');
await assert.rejects(svc.setDate(undated.id,'2025-02'),/changed in another view/);
assert(docs.get(journal).text.endsWith('An Obsidian tab changed the file.'));
put(journal,undatedRaw);
const [written, collision]=await Promise.allSettled([
	svc.setDate(undated.id,'2025-02'),
	svc.setDate(undated.id,'2025-02-05'),
]);
assert.equal(written.status,'fulfilled');
assert.equal(collision.status,'rejected');
assert.match(collision.reason.message,/already has a date/);
assert.deepEqual(written.value.events.find(e=>e.id===undated.id), {
	...undatedSnapshot.events.find(e=>e.id===undated.id), date:'2025-02',
});
const datedRaw=undatedRaw.replace('Date:  \tUnknown \t','Date:  \t2025-02 \t');
assert.equal(docs.get(journal).text,datedRaw);
assert.deepEqual(writes.slice(beforeDateWrite),[journal]);
await svc.setDate(undated.id,'2025-02');
assert.equal(writes.length,beforeDateWrite+1);
assert.equal(docs.get(journal).text,datedRaw);
console.log('PASS date review: confirmed undated events only, strict calendar precision, no future dates, CRLF and source preservation, compare-and-swap and idempotent retries.');
console.log('PASS curated source anchors: unique paragraph proof, all scan modes, CRLF and unrelated edits, stale negation and duplicates; discovery gates unchanged.');
console.log('PASS diary service: opt-in scan, scope boundaries, incremental cache, evidence checks, future date, confirm, idempotency, write failure, manual editing, CRLF, source merge/rename/deletion, rejection, malformed files, relative links, untouched legacy and zero diary writes.');
