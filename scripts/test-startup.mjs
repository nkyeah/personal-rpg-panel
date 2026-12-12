import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

globalThis.window = globalThis;
await esbuild.build({
  stdin: { contents: "export {default as PanelPlugin} from './src/main'; export {TFile} from 'obsidian';", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', loader: { '.png': 'dataurl' }, outfile: '.tmp-resolution/startup.mjs',
  plugins: [{ name: 'startup-host', setup(build) {
    build.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'startup-host' }));
    build.onLoad({ filter: /.*/, namespace: 'startup-host' }, () => ({ loader: 'js', contents: `
      export class TFile { constructor(path){this.path=path;this.name=path.split('/').at(-1);this.extension=this.name.split('.').at(-1);} }
      export class Plugin {
        constructor(app){this.app=app;this.commands=[];this.views=new Map();this.settingsTabs=[];}
        async loadData(){return {dataFolder:'RPG',llmEndpoints:[]};}
        registerView(type,factory){this.views.set(type,factory);}
        addRibbonIcon(){this.ribbon=true;}
        addCommand(command){this.commands.push(command);}
        registerEvent(){}
        addSettingTab(tab){this.settingsTabs.push(tab);}
      }
      export class App {} export class ItemView {} export function setIcon() {} export class Setting {}
      export class PluginSettingTab {} export class TAbstractFile {} export class WorkspaceLeaf {}
      export class Notice {constructor(message){globalThis.startupNotices.push(message);}}
      export const normalizePath=value=>value;
      export const requestUrl=()=>{throw Error('Startup must stay offline');};
    ` }));
  } }],
});
const { PanelPlugin, TFile } = await import(pathToFileURL(resolve('.tmp-resolution/startup.mjs')));
globalThis.startupNotices = [];

function host() {
  const files = new Map(), callbacks = [], listeners = new Map();
  const state = { ready: false, writes: 0, fail: false };
  const file = (path, text) => { const entry = new TFile(path); entry.text = text; files.set(path, entry); return entry; };
  const app = { workspace: { onLayoutReady: callback => callbacks.push(callback), getLeavesOfType: () => [] }, vault: {
    getAbstractFileByPath: path => files.get(path), getFiles: () => [...files.values()].filter(entry => entry instanceof TFile),
    on: (event, callback) => { listeners.set(event, callback); return {}; },
    createFolder: async path => { state.writes++; if (!state.ready || state.fail) throw Error('Folder already exists.'); files.set(path, { path }); },
    read: async entry => entry.text,
    createBinary: async (path, bytes) => file(path, new TextDecoder().decode(bytes)),
    rename: async (entry, path) => { files.delete(entry.path); entry.path = path; entry.name = path.split('/').at(-1); files.set(path, entry); },
    delete: async entry => files.delete(entry.path),
  } };
  const emit = (event, path, oldPath, folder = false) => listeners.get(event)(folder ? { path } : new TFile(path), oldPath);
  return { app, callbacks, state, emit };
}

const cold = host(), plugin = new PanelPlugin(cold.app);
await plugin.onload();
assert(plugin.ribbon); assert.equal(plugin.views.size, 1); assert(plugin.commands.some(command => command.id === 'open-panel'));
assert.equal(cold.state.writes, 0, 'folder work must wait for the initial vault index');
assert.equal(plugin.getStartupStatus().state, 'loading');
cold.state.ready = true; cold.callbacks.forEach(callback => callback()); await plugin.initializeData();
assert.equal(plugin.getStartupStatus().state, 'ready');
assert.equal(plugin.settingsTabs.length, 1);

const savedPreferences = [];
plugin.saveData = async settings => { savedPreferences.push(structuredClone(settings)); };
const wealth = plugin.getWealthService();
await Promise.all([
  wealth.saveViewState({ assetInterval: 'year' }),
  plugin.getWealthService().saveViewState({ cashFlowInterval: 'week', activityYear: '2024' }),
]);
assert.deepEqual(plugin.settings.wealthViewState, { assetInterval: 'year', cashFlowInterval: 'week', activityYear: '2024', categoryMonth: '' });
assert.deepEqual(savedPreferences.at(-1).wealthViewState, plugin.settings.wealthViewState);
assert.equal(savedPreferences.at(-1).dataFolder, 'RPG');
plugin.saveData = async () => { throw Error('Preference write failed'); };
const failedPreferences = await Promise.allSettled([
  wealth.saveViewState({ assetInterval: 'day' }),
  wealth.saveViewState({ cashFlowInterval: 'year' }),
]);
assert(failedPreferences.every(result => result.status === 'rejected'));
assert.deepEqual(plugin.settings.wealthViewState, savedPreferences.at(-1).wealthViewState);
plugin.saveData = async settings => { savedPreferences.push(structuredClone(settings)); };
await wealth.saveViewState({ categoryMonth: '2025-12' });
assert.equal(savedPreferences.at(-1).wealthViewState.assetInterval, 'year');
assert.equal(savedPreferences.at(-1).wealthViewState.categoryMonth, '2025-12');
console.log('PASS Wealth preferences: concurrent edits, persistence, repeated write failures, rollback and recovery preserve other settings');

const failure = host(), recoverable = new PanelPlugin(failure.app);
await recoverable.onload(); failure.state.ready = true; failure.state.fail = true;
failure.callbacks.forEach(callback => callback()); await recoverable.initializeData();
assert.equal(recoverable.getStartupStatus().state, 'error');
assert.match(recoverable.getStartupStatus().error, /Folder already exists/);
assert(recoverable.commands.some(command => command.id === 'open-panel'));
assert.equal(recoverable.settingsTabs.length, 1, 'settings must remain accessible after an initialization error');
failure.state.fail = false; await recoverable.initializeData();
assert.equal(recoverable.getStartupStatus().state, 'ready'); assert.equal(recoverable.views.size, 1);

const unloading = host(), unloaded = new PanelPlugin(unloading.app);
await unloaded.onload(); unloaded.onunload(); unloading.state.ready = true; unloading.callbacks.forEach(callback => callback());
await unloaded.initializeData();
assert.equal(unloading.state.writes, 0);
console.log('PASS cold startup: register before indexing, defer folder work, visible recoverable errors, retry without re-enabling, offline and unload safety');

// Exercise the registered vault callbacks and the real busy guards with a virtual debounce clock.
const clocks = new Map();
let time = 0, serial = 0;
globalThis.window = {
  setTimeout(fn, delay) { clocks.set(++serial, { fn, due: time + delay }); return serial; },
  clearTimeout(id) { clocks.delete(id); },
};
async function advance(ms) {
  const until = time + ms;
  for (;;) {
    await new Promise(setImmediate);
    const next = [...clocks].sort((a,b) => a[1].due - b[1].due)[0];
    if (!next || next[1].due > until) break;
    clocks.delete(next[0]); time = next[1].due;
    next[1].fn();
  }
  time = until;
}
const watch = host(), panel = new PanelPlugin(watch.app);
panel.loadData = async () => ({ dataFolder: 'Docs/RPG', analysisFolders: 'Docs\nML', scanExtensions: '.md, PY,json',
  mainlineDiaryFolders: ['Daily'], autoAnalyzeDebounceSeconds: 1 });
panel.saveData = async () => {};
await panel.onload();
assert.equal(panel.settings.enableAutoAnalyze, false);
const builds = [], diaryChanges = [];
let hold;
panel.getService = () => ({ build: async full => {
  assert.equal(full, false);
  builds.push(time);
  await hold;
  return { graph: { concepts: [], edges: [] }, failedFiles: [] };
} });
panel.getDiaryService = () => ({ scan: async paths => { diaryChanges.push(paths); } });
panel.settings.enableAutoAnalyze = true;
watch.emit('create', 'ML/cold.md');
panel.settings.enableAutoAnalyze = false;
watch.state.ready = true;
await panel.initializeData();
watch.emit('modify', 'ML/disabled.md');
panel.settings.enableAutoAnalyze = true;
watch.emit('modify', 'Daily/2026-01-01.md');
watch.emit('modify', 'ML-other/note.md');
watch.emit('modify', 'ML/image.png');
watch.emit('modify', 'ML/node_modules/lib.py');
watch.emit('create', 'ML/cache/index.json');
watch.emit('delete', 'ML/build/out.md');
watch.emit('rename', 'Docs/Panel', 'Docs/RPG', true);
await panel.pathUpdate;
assert.equal(panel.settings.dataFolder, 'Docs/Panel');
watch.emit('create', 'Docs/Panel/technologies/files.json');
watch.emit('modify', 'Docs/Panel/mainline/Mainline.md');
await advance(30000);
assert.deepEqual(diaryChanges, [['Daily/2026-01-01.md']]);
assert.deepEqual(builds, [], 'no startup, disabled, off-scope, ignored or output feedback scan');

watch.emit('create', 'ML/train.PY');
await advance(3000);
watch.emit('modify', 'ML/train.PY');
await advance(14999);
watch.emit('modify', 'Other/non-source.md');
assert.equal(builds.length, 0);
await advance(1);
assert.equal(builds.length, 1, 'only matching changes restart debounce with a 15 second floor');
for (const change of [
  ['rename', 'ML/from-outside.md', 'Other/old.md'],
  ['rename', 'Other/moved.txt', 'ML/from-outside.md'],
  ['rename', 'ML/source.py', 'ML/source.png'],
  ['rename', 'ML/source.png', 'ML/source.py'],
  ['delete', 'ML/train.PY'],
  ['delete', 'ML/Subfolder', undefined, true],
  ['rename', 'Learn', 'ML', true],
]) {
  const before = builds.length;
  watch.emit(...change);
  await advance(15000);
  assert.equal(builds.length, before + 1, JSON.stringify(change));
}
assert.equal(panel.settings.analysisFolders, 'Docs\nLearn');
watch.emit('modify', 'Learn/notes.md');
panel.settings.enableAutoAnalyze = false;
await advance(15000);
panel.settings.enableAutoAnalyze = true;
watch.emit('modify', 'Learn/notes.md');
panel.settings.enableAutoAnalyze = false;
await panel.saveSettings();
panel.settings.enableAutoAnalyze = true;
await advance(15000);
watch.emit('modify', 'Learn/notes.md');
panel.settings.analysisFolders = 'Docs';
await advance(15000);
assert.equal(builds.length, 8, 'recheck opt-in and source scope at dispatch, including quick off/on toggles');

let unblock;
hold = new Promise(resolve => { unblock = resolve; });
watch.emit('modify', 'Docs/one.md');
const manual = panel.runGraphBuild(false);
assert.equal(builds.length, 9);
assert.equal(clocks.size, 0, 'manual build consumes the pending debounce');
watch.emit('modify', 'Docs/changed-during-scan.md');
await advance(22000);
watch.emit('modify', 'Docs/last-change.md');
await advance(21000);
assert.equal(builds.length, 9);
assert.equal(clocks.size, 1, 'one trailing scan retained throughout the build');
unblock(); await manual;
await advance(30000);
assert.equal(builds.length, 10);
for (const service of ['mainlineService', 'equipmentService']) {
  const before = builds.length;
  panel[service] = { busy: true };
  watch.emit('modify', 'Docs/one.md');
  await advance(30000);
  assert.equal(builds.length, before);
  panel[service] = undefined;
  await advance(15000);
  assert.equal(builds.length, before + 1);
}
assert.equal(clocks.size, 0);
let finishRequest;
const trailingRequest = panel.apiQueue.run(() => new Promise(resolve => { finishRequest = resolve; }), 60000);
watch.emit('modify', 'Docs/one.md');
await advance(16000);
assert.equal(builds.length, 12, 'do not overlap a live request from a previous build');
finishRequest();
await trailingRequest;
await advance(15000);
assert.equal(builds.length, 13);
watch.emit('modify', 'Docs/one.md');
panel.onunload();
await advance(30000);
assert.equal(builds.length, 13);
assert.equal(clocks.size, 0);
console.log('PASS automatic technology updates: shared source scope, output isolation, rename/delete, debounce, opt-out, busy follow-up, manual build and unload');
