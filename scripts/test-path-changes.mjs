import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { storyInput, storyNote, storyResponse } from './mainline-fixture.mjs';

globalThis.window=globalThis;
await esbuild.build({stdin:{contents:`export {default as PanelPlugin} from './src/main'; export {TFile} from 'obsidian'; export * from './src/pathChanges'; export {equipmentStore} from './src/equipmentStorage'; export {emptyEquipmentDraft} from './src/equipment'; export {mainlineStore} from './src/mainlineService'; export {parseStoryDraft} from './src/mainlineAi';`,resolveDir:process.cwd(),loader:'ts'},bundle:true,format:'esm',platform:'node',loader:{'.png':'dataurl'},outfile:'.tmp-resolution/path-changes.mjs',alias:{obsidian:resolve('scripts/obsidian-test-adapter.mjs')}});
const {PanelPlugin,TFile,equipmentStore,emptyEquipmentDraft,mainlineStore,parseStoryDraft,settingsAfterRename}=await import(pathToFileURL(resolve('.tmp-resolution/path-changes.mjs')));
const entries=new Map(),listeners=new Map();
const put=(path,text)=>{const file=new TFile(path,{size:text.length});file.text=text;entries.set(path,file);return file;};
const vault={
 getAbstractFileByPath:path=>entries.get(path), getAllLoadedFiles:()=>[...entries.values()], getFiles:()=>[...entries.values()].filter(f=>f instanceof TFile),
 on:(name,callback)=>{const list=listeners.get(name)??[];list.push(callback);listeners.set(name,list);return {name,callback};},
 createFolder:async path=>{assert(!entries.has(path),path);entries.set(path,{path});},
 create:async(path,text)=>put(path,text), createBinary:async(path,bytes)=>put(path,new TextDecoder().decode(bytes)),
 read:async file=>file.text, modify:async(file,text)=>{file.text=text;}, process:async(file,fn)=>{file.text=fn(file.text);},
 delete:async file=>entries.delete(file.path),
 rename:async(file,path)=>{const old=file.path;assert(!entries.has(path));for(const [key,entry]of[...entries])if(key===old||key.startsWith(old+'/')){entries.delete(key);entry.path=path+key.slice(old.length);entries.set(entry.path,entry);}for(const callback of listeners.get('rename')??[])callback(file,old);},
};
const app={vault,workspace:{onLayoutReady:()=>{},getLeavesOfType:()=>[]},fileManager:{renameFile:(file,path)=>vault.rename(file,path)}};
const plugin=new PanelPlugin(app);await plugin.onload();await plugin.initializeData();
assert.equal(plugin.settings.wealthRecordsFolder,'');
const gear=equipmentStore(vault,'RPG/equipment');
let data=await gear.save({...emptyEquipmentDraft(),name:'Test laptop'});
data=await gear.setImage(data.items[0],{path:'RPG/equipment/equipment-images/test.png',prompt:'Test',background:'transparent'});
put('RPG/equipment/equipment-images/test.png','PNG test data');
const storyStore = mainlineStore(vault, 'RPG/mainline');
const movedNote = { ...storyNote, path: 'RPG/profile.md' };
const response = structuredClone(storyResponse);
for (const chapter of response.chapters) {
  for (const quest of chapter.quests) if (quest.evidence) quest.evidence.path = movedNote.path;
}
const draft = parseStoryDraft(response, { ...storyInput, paths: [movedNote.path] }, [movedNote]);
await storyStore.add(draft);
put('RPG/wealth/2024/2024-09-01.json',JSON.stringify({schema_version:'1.2',date:'2024-09-01',finance:[]}));
put('RPG/wealth/account-balance.md','# Account\n## Current balance\n- Balance: **200 CNY**\n- Updated: 2024-09-01\n');
const wealth=plugin.getWealthService();assert.equal((await wealth.load()).snapshot.minor,20000);
let release;plugin.layoutWrite=new Promise(resolve=>{release=resolve;});
const layout=plugin.saveLayout({version:3,scopes:{}},'RPG');
await vault.rename(entries.get('RPG'),'RPG renamed');await plugin.pathUpdate;
assert.equal(plugin.settings.dataFolder,'RPG renamed');assert.equal(plugin.saved.dataFolder,'RPG renamed');
assert.equal(plugin.settings.wealthRecordsFolder,'');
assert.equal((await wealth.load()).days.length,1);assert.equal((await wealth.load()).snapshot.minor,20000);
assert.equal((await gear.load()).items[0].image.path,'RPG renamed/equipment/equipment-images/test.png');
await gear.save({...emptyEquipmentDraft(),name:'Second laptop'});
release();await layout;
assert(entries.has('RPG renamed/technologies/layout.json'));assert(!entries.has('RPG'));
assert.equal((await gear.load()).items.length,2);
assert.equal((await storyStore.load()).stories[0].sources[0].path,'RPG renamed/profile.md');
await storyStore.add(draft);
assert(!entries.has('RPG'));

await vault.rename(entries.get('RPG renamed/wealth/account-balance.md'),'RPG renamed/wealth/My finances.md');await plugin.pathUpdate;
assert.equal(plugin.settings.wealthBalanceNote,'RPG renamed/wealth/My finances.md');
assert.equal((await wealth.load()).snapshot.minor,20000);
await vault.rename(entries.get('RPG renamed/wealth'),'RPG renamed/finance');await plugin.pathUpdate;
assert.equal(plugin.settings.wealthRecordsFolder,'RPG renamed/finance');assert.equal((await wealth.load()).days.length,1);
const renameFile=app.fileManager.renameFile;let transientFailures=2;
app.fileManager.renameFile=async(file,path)=>{if(transientFailures-->0)throw Error('EPERM: temporary sync lock');return renameFile(file,path);};
await plugin.applyDataFolder('RPG via settings');
app.fileManager.renameFile=renameFile;
assert(!entries.has('RPG renamed'));assert(entries.has('RPG via settings/finance/2024/2024-09-01.json'));
assert.equal(plugin.settings.wealthBalanceNote,'RPG via settings/finance/My finances.md');
assert.equal((await gear.load()).items.length,2);
plugin.failSave=true;
await assert.rejects(plugin.applyDataFolder('Failed root'),/Simulated settings failure/);
assert.equal(plugin.settings.dataFolder,'RPG via settings');assert(entries.has('RPG via settings'));assert(!entries.has('Failed root'));
plugin.failSave=false;
await vault.createFolder('Other dataset');await plugin.applyDataFolder('other dataset');
assert.equal(plugin.settings.dataFolder,'Other dataset');assert(entries.has('RPG via settings/equipment/equipment.json'));
assert.equal(settingsAfterRename(plugin.settings,'Other','Wrong').dataFolder,'Other dataset');
plugin.onunload();
console.log('PASS path changes: root/folder/note renames, default wealth, slugged balance note, queued layout and existing store writes, image references, settings moves, rollback, case matching and dataset switching');
