import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
await esbuild.build({entryPoints:['src/equipment.ts','src/loadout.ts','src/loadoutMotion.ts'],bundle:true,format:'esm',platform:'node',outdir:'.tmp-resolution/loadout'});
const {EquipmentStore,decodeEquipment,emptyEquipmentDraft}=await import(pathToFileURL(resolve('.tmp-resolution/loadout/equipment.js')));
const {currentLoadout,splitEquipment,orbitPosition,orbitAngleAt,STARTER_EQUIPMENT}=await import(pathToFileURL(resolve('.tmp-resolution/loadout/loadout.js')));
const {LoadoutMotion}=await import(pathToFileURL(resolve('.tmp-resolution/loadout/loadoutMotion.js')));
const count=STARTER_EQUIPMENT.length;
assert(STARTER_EQUIPMENT.some(item=>item.asset==='nasa-gray-backpack'));
assert(STARTER_EQUIPMENT.some(item=>item.asset==='orange-blanket'));
let raw=null, fail=false;
const store=new EquipmentStore({read:async()=>raw,update:async fn=>{if(fail)throw Error('Disk full');raw=fn(raw);}});
const old=await store.save({...emptyEquipmentDraft(),name:'Existing device',notes:'keep',billing:'once',amount:'19.99'});
const before=raw;
assert.equal(currentLoadout(await store.load()).name,'Research routine');assert.equal(raw,before);
const seeded=await store.addStarterEquipment();assert.equal(seeded.items.length,count+1);assert.deepEqual(seeded.items[0],old.items[0]);assert.equal(splitEquipment(seeded).equipped.length,count);
assert.equal((await store.addStarterEquipment()).items.length,count+1);
const demo=seeded.items.find(item=>item.demoAsset==='macbook-m2');
let data=await store.setEquipped('research',demo.id,false);assert.equal(splitEquipment(data).equipped.length,count-1);assert.equal(data.items.length,count+1);
await store.setEquipped('travel',demo.id,true);data=await store.switchLoadout('travel');assert.deepEqual(splitEquipment(data).equipped.map(item=>item.id),[demo.id]);
data=await store.switchLoadout('research');assert(!splitEquipment(data).equipped.some(item=>item.id===demo.id));
await Promise.all([store.setEquipped('research',demo.id,true),store.setEquipped('research',demo.id,true)]);
assert.equal(currentLoadout(await store.load()).itemIds.filter(id=>id===demo.id).length,1);
const snapshot=raw;fail=true;await assert.rejects(store.setEquipped('research',demo.id,false));assert.equal(raw,snapshot);fail=false;
data=await store.setStatus(demo,'archived');assert(data.loadouts.every(profile=>!profile.itemIds.includes(demo.id)));assert.equal(data.items.length,count+1);
await assert.rejects(store.setEquipped('travel',demo.id,true),/archived/);
const profile=await store.addLoadout('报告演示');assert.equal(currentLoadout(profile).name,'报告演示');assert.equal(splitEquipment(profile).equipped.length,0);
await assert.rejects(store.addLoadout('报告演示'),/already exists/i);
await assert.rejects(store.switchLoadout('unknown'));
assert.throws(()=>decodeEquipment(JSON.stringify({...profile,loadouts:[]})),/protect/i);
assert.throws(()=>decodeEquipment(JSON.stringify({...profile,activeLoadoutId:'missing'})),/protect/i);
for(const width of [280,390,700])for(let i=0;i<8;i++){const p=orbitPosition(i,8,1,width,350);assert(p.x>=40&&p.x<=width-40);assert(p.y>=50&&p.y<=300);}
// Upgrade a previous three-item catalog without changing records or scheme choices.
const legacyAssets=new Set(['macbook-m2','iphone15plus','edifier-headphones']);
const legacy=structuredClone(seeded);
legacy.items=legacy.items.filter(item=>!item.demoAsset||legacyAssets.has(item.demoAsset));
legacy.items.find(item=>item.demoAsset==='macbook-m2').notes='User-customized note';
const legacyIds=legacy.items.filter(item=>item.demoAsset).map(item=>item.id);
legacy.loadouts=[{id:'research',name:'Research routine',itemIds:legacyIds.slice(0,1)},{id:'travel',name:'Light travel',itemIds:legacyIds.slice(1)}];
legacy.activeLoadoutId='travel';
let upgradeRaw=JSON.stringify(legacy);
const upgradeStore=new EquipmentStore({read:async()=>upgradeRaw,update:async fn=>{upgradeRaw=fn(upgradeRaw);}});
const upgraded=await upgradeStore.addStarterEquipment();
assert.equal(upgraded.items.length,count+1);
assert.deepEqual(upgraded.items.slice(0,legacy.items.length),legacy.items);
assert.deepEqual(upgraded.loadouts[0],legacy.loadouts[0]);
assert.deepEqual(upgraded.loadouts[1].itemIds.slice(0,2),legacy.loadouts[1].itemIds);
assert.equal(upgraded.loadouts[1].itemIds.length,2+count-3);
const twice=await upgradeStore.addStarterEquipment();
assert.deepEqual(twice.items,upgraded.items);assert.deepEqual(twice.loadouts,upgraded.loadouts);
assert.deepEqual(decodeEquipment(upgradeRaw),twice);
const motion=new LoadoutMotion();motion.setItems(['a','b','c'],false);
const oldAngle=motion.angle('b');motion.setItems(['a','b','c','d'],true);
assert.equal(motion.angle('b'),oldAngle,'membership change must not teleport an existing item');
motion.tick(16,true,false);assert(motion.phase>0);assert(Math.abs(motion.angle('b')-oldAngle)<.01);
for(let i=0;i<60;i++)motion.tick(16,true,false);
const turn=2*Math.PI,angularError=(a,b)=>Math.abs(Math.atan2(Math.sin(a-b),Math.cos(a-b)));
assert(angularError(motion.angle('b')-motion.angle('a'),turn/4)<1e-9);
motion.setItems(['a','b'],true);motion.tick(160,true,false);
const interrupted=motion.angle('b');motion.setItems(['a','b','c'],true);assert.equal(motion.angle('b'),interrupted);
for(let i=0;i<60;i++)motion.tick(16,true,false);
assert(angularError(motion.angle('b')-motion.angle('a'),turn/3)<1e-9);
motion.setItems(['a','b','c','d'],true);const reducedPhase=motion.phase;motion.tick(16,false,true);
assert.equal(motion.phase,reducedPhase);assert(angularError(motion.angle('b')-motion.angle('a'),turn/4)<1e-9);
// Saved membership order, rather than creation order, controls the actual scene.
let orderedRaw=JSON.stringify(seeded);
const orderedStore=new EquipmentStore({read:async()=>orderedRaw,update:async fn=>{orderedRaw=fn(orderedRaw);}});
const allIds=seeded.items.filter(item=>item.demoAsset).map(item=>item.id);
const incoming=allIds[0];
for(const beforeId of allIds.slice(1)) {
 await orderedStore.setEquipped('research',incoming,false);
 const arranged=await orderedStore.setEquipped('research',incoming,true,beforeId);
 const ids=currentLoadout(arranged).itemIds;
 assert.equal(ids[ids.indexOf(incoming)+1],beforeId);
 assert.deepEqual(splitEquipment(arranged).equipped.map(item=>item.id),ids);
 assert.deepEqual(currentLoadout(await orderedStore.load()).itemIds,ids);
 const once=await orderedStore.setEquipped('research',incoming,true);assert.deepEqual(currentLoadout(once).itemIds,ids);
}
const safe=orderedRaw;await assert.rejects(orderedStore.setEquipped('research',incoming,true,'missing'),/Insertion position/i);assert.equal(orderedRaw,safe);
// Undo restores the exact order, including a formerly last item, and never rolls back another edit.
const prior=currentLoadout(await orderedStore.load()).itemIds;
const moved=await orderedStore.setEquipped('research',prior.at(-1),true,prior[0]);
const undone=await orderedStore.restoreLoadout('research',moved.revision,prior);
assert.deepEqual(currentLoadout(undone).itemIds,prior);
assert.deepEqual(undone.items,moved.items);
const protectedRaw=orderedRaw;
await assert.rejects(orderedStore.restoreLoadout('research',moved.revision,prior),/inventory changed/i);
await assert.rejects(orderedStore.restoreLoadout('research',undone.revision,['missing']),/no longer available/i);
assert.equal(orderedRaw,protectedRaw);
// Every gap, including the cyclic boundary, resolves to its clockwise front item.
const queueIds=['a','b','c','d','e'];
for(let removed=0;removed<queueIds.length;removed++) {
 const queue=new LoadoutMotion(.2);queue.setItems(queueIds,false);
 for(let index=0;index<queueIds.length;index++) {
  const after=queueIds[(index+1)%queueIds.length];
  const gap=queue.gapAngle(after);
  assert.equal(queue.insertionBefore(gap),after);
  const p=orbitPosition(0,1,gap,700,490);
  assert.equal(queue.insertionBefore(orbitAngleAt(p.x,p.y,700,490)),after);
 }
 const ahead=queueIds[(removed+1)%queueIds.length];
 const leaderOffset=queue.angle(ahead)-queue.phase;
 const offsets=new Map(queueIds.map(id=>[id,queue.angle(id)-queue.phase]));
 const survivors=queueIds.filter((_,index)=>index!==removed);queue.setItems(survivors,true);
 for(let frame=0;frame<65;frame++) {
  queue.tick(16,true,false);
  assert(Math.abs(queue.angle(ahead)-queue.phase-leaderOffset)<1e-9,'front item keeps its orbit speed');
  for(const id of survivors) {
   const offset=queue.angle(id)-queue.phase;assert(offset>=offsets.get(id)-1e-9,'followers never reflow backwards');offsets.set(id,offset);
  }
 }
 for(let index=0;index<survivors.length;index++)assert(angularError(queue.angle(survivors[(index+1)%survivors.length])-queue.angle(survivors[index]),turn/survivors.length)<1e-9);
}
const rapid=new LoadoutMotion();rapid.setItems(queueIds,false);rapid.setItems(['a','x','b','c','d','e'],true);
for(let frame=0;frame<10;frame++)rapid.tick(16,true,false);
const rapidSurvivors=['a','x','c','d','e'],rapidOffsets=new Map(rapidSurvivors.map(id=>[id,rapid.angle(id)-rapid.phase]));
rapid.setItems(rapidSurvivors,true);
for(let frame=0;frame<65;frame++) {rapid.tick(16,true,false);for(const id of rapidSurvivors){const offset=rapid.angle(id)-rapid.phase;assert(offset>=rapidOffsets.get(id)-1e-9);rapidOffsets.set(id,offset);}}
console.log('PASS loadouts: persisted arbitrary insertion, all cyclic gaps, forward-only closing with anchored front item, interrupted transitions, migration, profiles and failures');
