import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
await esbuild.build({stdin:{contents:"export {EquipmentService} from './src/equipmentService'; export {inspectBackground} from './src/equipmentTransparency'; export {TFile} from 'obsidian';",resolveDir:process.cwd(),loader:'ts'},bundle:true,format:'esm',platform:'node',outfile:'.tmp-resolution/equipment-service.mjs',alias:{obsidian:resolve('scripts/obsidian-test-adapter.mjs')}});
const {EquipmentService,TFile,inspectBackground}=await import(pathToFileURL(resolve('.tmp-resolution/equipment-service.mjs')));
globalThis.window=globalThis;
const records=new Map();let writes=0,calls=0;
const save=(path,text)=>{const file=new TFile(path);records.set(path,{file,text});return file;};
const vault={getAbstractFileByPath:path=>records.get(path)?.file,getMarkdownFiles:()=>[...records.values()].map(x=>x.file).filter(f=>f.extension==='md'),read:async file=>records.get(file.path).text,
 create:async(path,text)=>save(path,text),createFolder:async path=>records.set(path,{file:{path}}),process:async(file,fn)=>save(file.path,fn(records.get(file.path).text)),
 createBinary:async(path,bytes)=>{writes++;save(path,bytes);},getResourcePath:file=>'app://'+file.path};
const settings={dataFolder:'RPG',imageApiKey:'test-key-not-real',llmDefaultModel:'mock',requestTimeoutSeconds:5,llmEndpoints:[{url:'https://example.invalid/chat',model:'mock',apiKey:'test',enabled:true,priority:1}]};
let prepare=async bytes=>bytes;
const service=new EquipmentService({vault,workspace:{}},()=>settings,undefined,bytes=>prepare(bytes));
settings.equipmentDefaultBackground='black';assert.equal(service.defaultBackground,'black');
const draft={name:'Laptop',kind:'hardware',category:'Computer',notes:'PRIVATE',billing:'none',amount:'',currency:'CNY',purchasedOn:'',renewsOn:''};
let item=(await service.store.save(draft)).items[0];
let release;
globalThis.__rpgRequest=async options=>{calls++;assert.equal(options.url,'https://www.dmxapi.cn/v1/images/generations');assert.equal(options.headers.Authorization,'Bearer test-key-not-real');assert(!options.body.includes('PRIVATE'));await new Promise(r=>release=r);return {status:503,json:{}};};
const pending=service.generate(item,'white',()=>{});
assert(service.busy);await assert.rejects(service.generate(item,'white',()=>{}),/already running/i);
release();await assert.rejects(pending,/503/);assert.equal(calls,1);assert.equal(writes,0);assert(!service.busy);
globalThis.__rpgRequest=async()=>({status:200,json:{data:[{url:'https://evil.invalid/leak'}]}});
await assert.rejects(service.generate(item,'white',()=>{}),/base64/);assert.equal(writes,0);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXxkAAAAASUVORK5CYII=','base64');
globalThis.__rpgRequest=async()=>({status:200,json:{data:[{b64_json:png.toString('base64')}]}});
globalThis.__rpgRequest=async options=>{const body=JSON.parse(options.body);assert.equal(body.background,'transparent');assert.equal(body.output_format,'png');assert(body.prompt.includes('real alpha channel'));return {status:200,json:{data:[{b64_json:png.toString('base64')}]}};};
await service.generate(item,'transparent',()=>{});assert.equal(writes,1);item=(await service.store.load()).items[0];assert(item.image.path.startsWith('RPG/equipment/equipment-images/'));assert.equal(item.image.background,'transparent');
const original=item.image.path;

// Changing provider must change URL, model and credential together, with no DMX fallback.
settings.imageApiUrl='https://custom-images.example/proxy/v1/';settings.imageModel='custom-image-model';settings.imageApiKey='custom-test-key';
let customCalls=0;
globalThis.__rpgRequest=async options=>{customCalls++;assert.equal(options.url,'https://custom-images.example/proxy/v1/images/generations');assert.equal(options.headers.Authorization,'Bearer custom-test-key');const body=JSON.parse(options.body);assert.equal(body.model,'custom-image-model');assert.equal(body.background,'transparent');return {status:200,json:{data:[{b64_json:png.toString('base64')}]}};};
await service.generate(item,'transparent',()=>{});assert.equal(customCalls,1);item=(await service.store.load()).items[0];
for(const invalid of ['', 'javascript:alert(1)','https://user:pass@custom-images.example']) {
 settings.imageApiUrl=invalid;await assert.rejects(service.generate(item,'transparent',()=>{}),/API URL/);assert.equal(customCalls,1);assert(!service.busy);
}
settings.imageApiUrl='https://custom-images.example/proxy/v1/';settings.imageModel='';await assert.rejects(service.generate(item,'transparent',()=>{}),/model name/i);assert.equal(customCalls,1);
settings.imageModel='custom-image-model';
const customOriginal=item.image.path;
globalThis.__rpgRequest=async()=>({status:200,json:{data:[{b64_json:'garbage'}]}});
await assert.rejects(service.generate(item,'black',()=>{}));assert.equal((await service.store.load()).items[0].image.path,customOriginal);assert.notEqual(customOriginal,original);
save('设备.md','我在用 Laptop。候选想买 iPad。');
settings.llmEndpoints[0]={...settings.llmEndpoints[0],url:'https://shared-text.example/v1/chat/completions',apiKey:'shared-text-test-key',model:'shared-text-model'};
globalThis.__rpgRequest=async options=>{assert.equal(options.url,settings.llmEndpoints[0].url);assert.equal(options.headers.Authorization,'Bearer shared-text-test-key');assert.equal(JSON.parse(options.body).model,'shared-text-model');assert(JSON.parse(options.body).messages.at(-1).content.includes('我在用 Laptop'));return {status:200,json:{choices:[{message:{content:JSON.stringify({items:[{name:'Laptop',kind:'hardware',category:'Computer',evidence:'我在用 Laptop'}]})}}]}};};
const before=(await service.store.load()).items.length;
assert.equal((await service.extract('设备.md')).length,1);assert.equal((await service.store.load()).items.length,before,'extraction never auto-saves');
await assert.rejects(service.extract('../secret.md'),/path/i);
save('long.md','x'.repeat(32001));await assert.rejects(service.extract('long.md'),/32,000/);
// Keep paid originals, protect an existing image on uncertainty, and preserve enclosed light colors.
const rgba = new Uint8ClampedArray(32 * 32 * 4).fill(255);
for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) {
 if (x === 8 || x === 23 || y === 8 || y === 23) rgba[(32*y+x)*4+1]=50;
}
assert.equal(inspectBackground(rgba,32,32),'cleaned');
assert.equal(rgba[3],0);
assert.equal(rgba[(32*16+16)*4+3],255);
assert.equal(inspectBackground(rgba,32,32),'transparent');
assert.equal(inspectBackground(rgba.fill(255),32,32),'unknown');
assert.equal(inspectBackground(rgba.fill(0),32,32),'unknown');
settings.imageModel='custom-image-model';
globalThis.__rpgRequest=async()=>({status:200,json:{data:[{b64_json:png.toString('base64')}]}});
prepare=async()=>null;
await assert.rejects(service.generate(item,'transparent',()=>{}),/Original saved/);
assert.equal((await service.store.load()).items[0].image.path,customOriginal);
assert.equal([...records.keys()].filter(k=>k.endsWith('-original.png')).length,1);
prepare=async bytes=>bytes.slice(0);
await service.generate(item,'transparent',()=>{});
assert.equal([...records.keys()].filter(k=>k.endsWith('-original.png')).length,2);
const installed=(await service.store.load()).items[0].image.path;
assert.notEqual(installed,customOriginal);
assert(!installed.endsWith('-original.png'));
service.dispose();await assert.rejects(service.generate(item,'white',()=>{}));

// Legacy image settings are migrated before services receive their shared settings.
await esbuild.build({entryPoints:['src/settings.ts'],bundle:true,format:'esm',platform:'node',outfile:'.tmp-resolution/equipment-settings.mjs',plugins:[{
 name:'settings-host',setup(build){
  build.onResolve({filter:/^obsidian$/},()=>({path:'obsidian',namespace:'settings-host'}));
  build.onLoad({filter:/.*/,namespace:'settings-host'},()=>({loader:'js',contents:'export class TFile {} export class PluginSettingTab {} export class Setting {} export class App {} export class Notice {} export const requestUrl=()=>{throw Error("No network in settings tests")};'}));
 }
}]});
const {normalizeSettings}=await import(pathToFileURL(resolve('.tmp-resolution/equipment-settings.mjs')));
const legacy=normalizeSettings({equipmentImageApiKey:'existing-local-key'});
assert.equal(normalizeSettings({}).wealthRecordsFolder,'');
assert.equal(normalizeSettings({dataFolder:'Existing root'}).wealthRecordsFolder,'');
assert.equal(normalizeSettings({dataFolder:'Existing root',wealthRecordsFolder:''}).wealthRecordsFolder,'');
assert.equal(legacy.imageApiUrl,'https://www.dmxapi.cn/v1/images/generations');assert.equal(legacy.imageModel,'gpt-image-2-ssvip');assert.equal(legacy.imageApiKey,'existing-local-key');
assert(!('equipmentImageApiKey' in legacy));
assert.equal(normalizeSettings({equipmentImageApiUrl:'',equipmentImageModel:''}).imageApiUrl,'');
assert.equal(normalizeSettings({equipmentImageApiKey:'old-key',imageApiKey:'new-key'}).imageApiKey,'new-key');
assert.equal(normalizeSettings({equipmentImageApiKey:'old-key',imageApiKey:''}).imageApiKey,'');
assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(legacy))),legacy);
console.log('PASS equipment service: shared image API URL/model/key, legacy settings migration, no silent fallback, single-flight, image preservation and unload');
