import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

globalThis.window = globalThis;
await esbuild.build({
  stdin: { contents: "export * from './src/panelViewState'; export {default as PanelPlugin} from './src/main'; export {settingsAfterRename} from './src/pathChanges'; export {WealthView} from './src/wealthView';", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', loader: { '.png': 'dataurl' },
  outfile: '.tmp-resolution/panel-view-state.mjs', alias: { obsidian: resolve('scripts/obsidian-test-adapter.mjs') },
});
const { normalizePanelViewState, PanelPlugin, settingsAfterRename, WealthView } = await import(pathToFileURL(resolve('.tmp-resolution/panel-view-state.mjs')));

assert.deepEqual(normalizePanelViewState(null), { version: 1, dataFolder: '', activePage: 'technologies', modules: {}, scroll: {} });
assert.deepEqual(normalizePanelViewState({ version: 99 }), normalizePanelViewState());
const state = normalizePanelViewState({
  version: 1, dataFolder: 'RPG', activePage: 'wealth', scroll: { wealth: { top: 610, left: 9 } },
  modules: { wealth: { page: 'detail' }, mainline: { selectedNode: 'quest-2' }, equipment: { mode: 'ledger' } },
  technology: { breadcrumb: ['cv', 'segmentation'], selectedId: 'u-net', revealedId: 'u-net', search: 'U-Net', typeFilter: 'model',
    offsetX: -80, offsetY: 37, scale: 1.3, layoutPaused: true, details: { '.rpg-tech-detail': { top: 320, left: 0 } } },
});
assert.deepEqual(normalizePanelViewState(JSON.parse(JSON.stringify(state))), state);
const invalid = normalizePanelViewState({ version: 1, activePage: 'unknown', scroll: { wealth: { top: -1, left: Infinity } },
  technology: { breadcrumb: ['cv', 5], scale: Infinity, offsetX: NaN, details: { '.rpg-tech-detail': { top: -4 } } } });
assert.equal(invalid.activePage, 'technologies');
assert.deepEqual(invalid.scroll.wealth, { top: 0, left: 0 });
assert.deepEqual(invalid.technology.breadcrumb, ['cv']);
assert.equal(invalid.technology.scale, 0.82);
assert.equal(invalid.technology.offsetX, 0);
assert.deepEqual(invalid.technology.details['.rpg-tech-detail'], { top: 0, left: 0 });
console.log('PASS panel snapshots: all four modules, technology navigation/camera, nested scroll, legacy defaults and malformed-state recovery');

const preferences = { assetInterval: 'year', cashFlowInterval: 'week', activityYear: '2024', categoryMonth: '2026-09' };
const wallet = new WealthView({ settings: () => ({ wealthViewState: preferences }) });
wallet.restoreViewState({ page: 'overview', activityYear: '2026', month: '2026-11',
  balanceViewport: { interval: 'month', end: '2026-11-01', count: 12 },
  incomeViewport: { interval: 'day', end: '2026-11-10', count: 14 } });
assert.equal(wallet.getViewState().balanceViewport.interval, 'year');
assert.equal(wallet.getViewState().incomeViewport.interval, 'week');
assert.equal(wallet.getViewState().activityYear, '2024');
assert.equal(wallet.getViewState().month, '2026-09');
wallet.restoreViewState({ balanceViewport: { interval: 'year', end: '2025-01-01', count: 7 } });
assert.deepEqual(wallet.getViewState().balanceViewport, { interval: 'year', end: '2025-01-01', count: 7 });
console.log('PASS immediate wealth choices take precedence over an older panel snapshot while matching chart zoom and range survive');

const app = { workspace: { onLayoutReady() {}, getLeavesOfType: () => [] }, vault: { on: () => ({}) } };
const plugin = new PanelPlugin(app);
await plugin.onload();
await Promise.all([
  plugin.savePanelViewState(state),
  plugin.getWealthService().saveViewState({ assetInterval: 'year', cashFlowInterval: 'week' }),
]);
assert.deepEqual(plugin.saved.panelViewState, state);
assert.equal(plugin.saved.wealthViewState.assetInterval, 'year');
assert.equal(plugin.saved.wealthViewState.cashFlowInterval, 'week');
const prior = structuredClone(plugin.settings.panelViewState);
plugin.failSave = true;
await assert.rejects(plugin.savePanelViewState({ ...state, activePage: 'mainline' }), /Simulated settings failure/);
assert.deepEqual(plugin.settings.panelViewState, prior);
assert.equal(plugin.settings.wealthViewState.assetInterval, 'year');
plugin.failSave = false;
await plugin.savePanelViewState({ ...state, activePage: 'equipment' });
assert.equal(plugin.saved.panelViewState.activePage, 'equipment');
const reopened = new PanelPlugin(app);
reopened.saved = structuredClone(plugin.saved);
await reopened.loadSettings();
assert.deepEqual(reopened.settings.panelViewState, plugin.settings.panelViewState);
console.log('PASS view-state persistence: concurrent wealth preferences, write failure rollback, retry and reopened plugin preserve unrelated settings');

const renamed = settingsAfterRename(plugin.settings, 'RPG', 'Renamed panel');
assert.equal(renamed.panelViewState.dataFolder, 'Renamed panel');
const draftSettings = settingsAfterRename({ ...plugin.settings, panelViewState: {
  ...state, modules: { mainline: { draftFolder: 'RPG/mainline', pathsText: 'RPG/profile.md',
    draft: { sources: [{ path: 'RPG/profile.md', hash: 'retained' }] } }, equipment: { note: 'RPG/gear.md' } },
} }, 'RPG', 'Renamed panel');
assert.equal(draftSettings.panelViewState.modules.mainline.draftFolder, 'Renamed panel/mainline');
assert.equal(draftSettings.panelViewState.modules.mainline.pathsText, 'Renamed panel/profile.md');
assert.equal(draftSettings.panelViewState.modules.mainline.draft.sources[0].path, 'Renamed panel/profile.md');
assert.equal(draftSettings.panelViewState.modules.equipment.note, 'Renamed panel/gear.md');
plugin.settings = renamed;
plugin.pathRenames.push(['RPG', 'Renamed panel']);
await plugin.savePanelViewState({ ...state, activePage: 'mainline' });
assert.equal(plugin.saved.panelViewState.dataFolder, 'Renamed panel');
const current = structuredClone(plugin.settings.panelViewState);
await plugin.savePanelViewState({ ...state, dataFolder: 'Different dataset', activePage: 'wealth' });
assert.deepEqual(plugin.settings.panelViewState, current);
plugin.onunload();
console.log('PASS view-state scope: renamed data roots retain their view and late writes from a different dataset are ignored');
