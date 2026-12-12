import { PersonalRpgPanelView } from '../src/main.ts';
import { EquipmentStore } from '../src/equipment.ts';
import { loadoutAsset } from '../src/loadoutAssets.ts';
import { MainlineStore } from '../src/mainline.ts';
import { parseStoryDraft, validateStoryInput } from '../src/mainlineAi.ts';
import { storyNote, storyResponse } from './mainline-fixture.mjs';
import { WealthService } from '../src/wealthService.ts';
import { normalizeWealthViewState } from '../src/wealthTimeline.ts';
import { normalizeWealthFireSettings } from '../src/wealthFire.ts';
import { createDiaryPreview } from './diary-preview.mjs';
const diaryPreview = window.diaryPreview = createDiaryPreview();
const wealthSettings={dataFolder:'RPG Panel/data',...(JSON.parse(localStorage.getItem('rpg-wealth-settings')??'null')??{wealthRecordsFolder:'RPG面板/daily_rec',wealthBaselineDate:'',wealthOpeningBalance:''})};
const wealthListeners=new Set();
window.wealthNotify=()=>{for(const callback of wealthListeners)callback();};
const wealthService={settings:()=>wealthSettings,subscribe:callback=>{wealthListeners.add(callback);return ()=>wealthListeners.delete(callback);},open:async path=>{window.wealthOpened=path;},
 saveViewState:async patch=>{if(window.wealthFailSave)throw Error('Simulated settings failure');wealthSettings.wealthViewState=normalizeWealthViewState({...wealthSettings.wealthViewState,...patch});localStorage.setItem('rpg-wealth-settings',JSON.stringify(wealthSettings));},
 saveFireSettings:async settings=>{if(window.wealthFailSave)throw Error('Simulated settings failure');wealthSettings.wealthFireSettings=normalizeWealthFireSettings(settings,true);localStorage.setItem('rpg-wealth-settings',JSON.stringify(wealthSettings));},
 save:async(folder,date,opening)=>{if(window.wealthFailSave)throw Error('Simulated settings failure');Object.assign(wealthSettings,{wealthRecordsFolder:folder,wealthBaselineDate:date,wealthOpeningBalance:opening});localStorage.setItem('rpg-wealth-settings',JSON.stringify(wealthSettings));},
 load:async()=>{
  const data=window.wealthFixture??await (await fetch('/wealth-records.json')).json();
  const entries=data.map(entry=>({path:entry.path,extension:entry.path.split('.').at(-1),stat:{size:entry.raw.length},raw:entry.raw}));
  const vault={getFiles:()=>entries,read:async file=>file.raw};
  return new WealthService({vault},()=>wealthSettings,async()=>{}).load();
 }
};
const mainlineStore = new MainlineStore({read:async()=>localStorage.getItem('rpg-mainline'),update:async fn=>{if(window.mainlineFailWrite)throw Error('模拟主线保存失败');localStorage.setItem('rpg-mainline',fn(localStorage.getItem('rpg-mainline')));}});
const mainlineService = {
	newStoryInput:()=>({goal:'',hero:'Researcher',style:'Research adventure with practical tasks',paths:[]}),
 store:mainlineStore,folder:'RPG',busy:false,notes:()=>[storyNote.path],openNote:async path=>{window.mainlineOpenedNote=path;},
 generate:async input=>{
  mainlineService.busy=true;window.mainlineCalls=(window.mainlineCalls??0)+1;
  try{await new Promise(resolve=>setTimeout(resolve,window.mainlineDelay??80));if(window.mainlineFailGenerate)throw Error('模拟剧情服务失败');const response=structuredClone(storyResponse);if(!input.paths.length)for(const chapter of response.chapters)for(const quest of chapter.quests)delete quest.evidence;return parseStoryDraft(response,validateStoryInput(input),input.paths.length?[storyNote]:[]);}
  finally{mainlineService.busy=false;}
 },
};
const equipmentStore = new EquipmentStore({
  read: async () => localStorage.getItem('rpg-equipment'),
  update: async fn => { if (window.equipmentWriteDelay) await new Promise(resolve => setTimeout(resolve, window.equipmentWriteDelay)); if (window.equipmentFailWrite) throw new Error('模拟保存失败'); localStorage.setItem('rpg-equipment', fn(localStorage.getItem('rpg-equipment'))); },
});
const equipmentService = {
	assetUrl: loadoutAsset,
  store: equipmentStore, notes: () => ['生活/设备.md'], openSource: async () => {},
  imageUrl: item => item.image ? '/equipment-laptop.png' : item.demoAsset ? loadoutAsset(item.demoAsset) : null,
  extract: async () => [{draft: {name:'测试键盘',kind:'hardware',category:'键盘',notes:'',billing:'none',amount:'',currency:'CNY',purchasedOn:'',renewsOn:''}, source:{path:'生活/设备.md',evidence:'我正在使用测试键盘。'}}],
  generate: async (item, background, status) => {
    status('测试生成中');
    if (window.equipmentFailImage) throw new Error('模拟图片服务失败，旧图未变更');
    await equipmentStore.setImage(item, {path:'test.png', background, prompt:'Test only'});
  },
};
const graph = await (await fetch('/graph.json')).json();
const mentionResponse = await fetch('/mentions.jsonl');
if (!mentionResponse.ok && mentionResponse.status !== 404) throw new Error('Unable to read the preview evidence fixture.');
const mentionText = mentionResponse.ok ? (await mentionResponse.text()).trim() : '';
const graphMentions = !mentionText ? [] : mentionText.startsWith('[')
  ? JSON.parse(mentionText) : mentionText.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
if (!Array.isArray(graphMentions)) throw new Error('The preview evidence fixture must contain mentions.');
let saved = JSON.parse(localStorage.getItem('rpg-layout') ?? 'null') ?? { version: 1, positions: {} };
let writes = 0;
const plugin = {
  settings: {dataFolder:wealthSettings.dataFolder,mainlineDiaryFolders:['Diary'],mainlineLegacyView:new URLSearchParams(location.search).has('legacy'),panelViewState:JSON.parse(localStorage.getItem('rpg-panel-view-state')??'null')},
  getDiaryService:()=>diaryPreview.service, suggestDiary:async c=>({title:c.title,category:c.category,importance:c.importance}),
  discoverDiary:async path=>{window.diaryDiscoveryCalls=(window.diaryDiscoveryCalls??0)+1;return diaryPreview.service.discover(path,async()=>[]);},
  savePanelViewState: async state => {if(window.panelFailSave)throw Error('Simulated panel state failure');plugin.settings.panelViewState=structuredClone(state);localStorage.setItem('rpg-panel-view-state',JSON.stringify(state));},
  getEquipmentService: () => equipmentService,
  getMainlineService: () => mainlineService,
  getWealthService: () => wealthService,
  getService: () => ({ loadGraph: async () => graph, loadMentions: async () => graphMentions }),
  loadLayout: async () => ({ pinnedIds: [], ...structuredClone(saved) }),
  saveLayout: async layout => { saved = structuredClone(layout); writes++; localStorage.setItem('rpg-layout', JSON.stringify(saved)); },
  isBuildRunning: () => false, getProgress: () => null,
  runGraphBuild: () => {}, openOverrides: () => {},
};
let view;
const open = async () => {
  view = new PersonalRpgPanelView({ contentEl: document.querySelector('#app') }, plugin);
  await view.onOpen();
};
await open();
window.rpgTest = {
  get view() { return view; }, get saved() { return saved; }, get writes() { return writes; },
  async seedEquipment() { await equipmentStore.addStarterEquipment(); },
  async close() { await view.onClose(); },
  async reopen() { await view.onClose(); await open(); },
};
