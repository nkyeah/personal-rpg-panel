import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
await esbuild.build({entryPoints:['src/equipment.ts','src/equipmentAi.ts'],bundle:true,format:'esm',platform:'node',outdir:'.tmp-resolution/equipment'});
const e=await import(pathToFileURL(resolve('.tmp-resolution/equipment/equipment.js')));
const ai=await import(pathToFileURL(resolve('.tmp-resolution/equipment/equipmentAi.js')));
let raw=null,fail=false;
const store=new e.EquipmentStore({read:async()=>raw,update:async fn=>{if(fail)throw Error('Disk full');raw=fn(raw);}});
const draft={...e.emptyEquipmentDraft(),name:'Laptop'};
let count=0;
const test=async(name,fn)=>{await fn();count++;console.log('PASS',name);};
await test('empty ledger and integer currency validation',async()=>{
 assert.equal((await store.load()).items.length,0);
 assert.equal(e.validateDraft({...draft,billing:'monthly',amount:'19.99'}).amountMinor,1999);
 for(const amount of ['-1','1.234','NaN','1e3']) assert.throws(()=>e.validateDraft({...draft,billing:'monthly',amount}));
 assert.equal(e.validDate('2026-02-30'),false);assert.equal(e.validDate('2024-02-29'),true);
});
await test('concurrent saves serialize without lost records',async()=>{
 await Promise.all(Array.from({length:20},(_,i)=>store.save({...draft,name:`Laptop ${i}`})));
 assert.equal((await store.load()).items.length,20);
});
await test('stale edits and archive protection',async()=>{
 const item=(await store.load()).items[0];await store.setStatus(item,'archived');
 await assert.rejects(store.save(draft,item),/updated/i);
 assert.equal((await store.load()).items[0].status,'archived');
});
await test('write failure does not clear data or poison queue',async()=>{
 const before=raw;fail=true;await assert.rejects(store.save(draft),/Disk/);assert.equal(raw,before);
 fail=false;await store.save(draft);assert.equal((await store.load()).items.length,21);
});
await test('retry after an ambiguous create acknowledges the original commit without a second write',async()=>{
 let bytes=null, loseReply=true, writes=0;
 const backend={read:async()=>bytes,update:async transform=>{
  bytes=transform(bytes);writes++;if(loseReply){loseReply=false;throw Error('Reply lost after write');}
 }};
 const token=crypto.randomUUID(), first=new e.EquipmentStore(backend), retry=new e.EquipmentStore(backend);
 const input={...draft,name:'  Headset  ',billing:'monthly',amount:'12.0'};
 await assert.rejects(first.save(input,undefined,undefined,token),/Reply lost/);
 const snapshot=bytes;
 const reply=await retry.save({...input,name:'Headset',amount:'12.00'},undefined,undefined,token);
 assert.equal(writes,1);assert.equal(bytes,snapshot);assert.equal(reply.revision,1);assert.equal(reply.items[0].id,token);
 await assert.rejects(retry.save({...input,name:'Other'},undefined,undefined,token),/already saved/);
 assert.equal(writes,1);assert.equal(bytes,snapshot);
 await retry.save(input,undefined,undefined,crypto.randomUUID());
 assert.equal((await retry.load()).items.length,2,'same model can be two separate physical items');
 await retry.save(input,reply.items[0]);const edited=bytes;
 await assert.rejects(first.save(input,undefined,undefined,token),/already saved/);
 assert.equal(bytes,edited,'even an edit with the same values must not be overwritten');
});
await test('simultaneous retries and imported evidence use the same create identity',async()=>{
 let bytes=null,writes=0;
 const target=new e.EquipmentStore({read:async()=>bytes,update:async fn=>{bytes=fn(bytes);writes++;}});
 const token=crypto.randomUUID(), source={path:'devices.md',evidence:'My headphones'};
 await Promise.all(Array.from({length:8},()=>target.save(draft,undefined,source,token)));
 assert.equal(writes,1);assert.equal((await target.load()).items.length,1);
 await assert.rejects(target.save(draft,undefined,{...source,evidence:'Other evidence'},token),/already saved/);
 await assert.rejects(target.save(draft,undefined,source,crypto.randomUUID()),/already been imported/);
 assert.throws(()=>target.save(draft,undefined,source,'invalid-id'),/Invalid equipment creation ID/);
 assert.throws(()=>target.save(draft,{id:token,revision:1},source,token),/Invalid equipment creation ID/);
 assert.equal(writes,1);
});
await test('corrupt and future schema never overwritten',async()=>{
 const before=raw;
 for(const invalid of ['{broken','{"version":2,"items":[]}']) {raw=invalid;await assert.rejects(store.save(draft),/protect/i);assert.equal(raw,invalid);}
 raw=before;
});
await test('monthly estimate separates currencies and excludes archived',()=>{
 const base={...e.validateDraft({...draft,billing:'yearly',amount:'120'}),status:'active'};
 assert.deepEqual(e.monthlyCosts([base,{...base,currency:'USD'},{...base,status:'archived'}]),[{currency:'CNY',minor:1000},{currency:'USD',minor:1000}]);
 assert.equal(e.renewalDays({...base,renewsOn:'2026-10-14'},'2026-10-13'),1);
});
await test('evidence, dedupe and import replay',async()=>{
 const value={items:[{name:'Laptop',kind:'hardware',category:'笔记本',evidence:'我在用 Laptop'}]};
 const candidates=ai.parseEquipmentCandidates({items:[...value.items,...value.items]},'我在用 Laptop。','设备.md');assert.equal(candidates.length,1);
 assert.throws(()=>ai.parseEquipmentCandidates(value,'他在用 Laptop','设备.md'),/evidence/i);
 const c=candidates[0];await store.save(c.draft,undefined,c.source);await assert.rejects(store.save(c.draft,undefined,c.source),/already been imported/i);
});
await test('image updates preserve fields and reject stale revision',async()=>{
 const item=(await store.load()).items[1];const image={path:'equipment-images/test.png',background:'white',prompt:'test'};
 await store.setImage(item,image);const updated=(await store.load()).items[1];assert.equal(updated.name,item.name);assert.deepEqual(updated.image,image);
 await assert.rejects(store.setImage(item,image),/changed/i);
});
await test('prompt omits notes, prices and credentials; path and PNG validation',()=>{
 assert.equal(ai.equipmentImageEndpoint(' https://images.example '),'https://images.example/v1/images/generations');
 assert.equal(ai.equipmentImageEndpoint('https://images.example/v1/'),'https://images.example/v1/images/generations');
 assert.equal(ai.equipmentImageEndpoint('https://images.example/proxy/v1'),'https://images.example/proxy/v1/images/generations');
 assert.equal(ai.equipmentImageEndpoint('http://127.0.0.1:8080/v1'),'http://127.0.0.1:8080/v1/images/generations');
 assert.equal(ai.equipmentImageEndpoint('https://images.example/custom/generate?api-version=1'),'https://images.example/custom/generate?api-version=1');
 for(const invalid of ['', 'not-a-url','file:///tmp/image','ftp://images.example','https://user:password@images.example','https://images.example/#secret'])assert.throws(()=>ai.equipmentImageEndpoint(invalid),/API URL/);
 const prompt=ai.equipmentImagePrompt({...draft,notes:'SECRET',amount:'12345'},'black');assert(!prompt.includes('SECRET'));assert(prompt.includes('#000000'));assert(prompt.includes('No people'));
 const transparent=ai.equipmentImagePrompt(draft);assert(transparent.includes('real alpha channel'));assert(transparent.includes('alpha 0'));assert(!transparent.includes('Solid pure'));
 for(const path of ['../x','C:/x','/x','.obsidian/x','a//b'])assert.throws(()=>ai.vaultRelativePath(path));
 assert.equal(ai.vaultRelativePath('生活/设备.md'),'生活/设备.md');
 assert.throws(()=>ai.decodePng(btoa('<svg></svg>')));assert.throws(()=>ai.decodePng('invalid###'));
 const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXxkAAAAASUVORK5CYII=';
 assert(ai.decodePng(png).byteLength>45);assert.throws(()=>ai.decodePng(Buffer.from(png,'base64').subarray(0,40).toString('base64')));
});
console.log(`${count} equipment suites passed.`);
