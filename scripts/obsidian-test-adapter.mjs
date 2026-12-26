export class TFile {
  constructor(path, stat={mtime:0,size:0}) { this.path=path;this.stat=stat;this.extension=path.split('.').at(-1); }
}
export const normalizePath = path => path.replaceAll('\\','/').replace(/\/{2,}/g,'/').replace(/^\.\//,'');
export class App {}
export class Plugin {
  constructor(app) { this.app=app; this.commands=[]; this.views=new Map(); this.settingsTabs=[]; }
  async loadData() { return this.saved ?? {dataFolder:'RPG',llmEndpoints:[]}; }
  async saveData(data) { if(this.failSave)throw Error('Simulated settings failure');this.saved=structuredClone(data); }
  registerView(type,factory) { this.views.set(type,factory); }
  addRibbonIcon() {}
  addCommand(command) { this.commands.push(command); }
  registerEvent() {}
  registerDomEvent() {}
  register() {}
  addSettingTab(tab) { this.settingsTabs.push(tab); }
}
export class ItemView {}
export class WorkspaceLeaf {}
export class TAbstractFile {}
export class Setting {}
export class PluginSettingTab {}
export class Notice { constructor(message) { globalThis.testNotices?.push(message); } }
export const requestUrl = options => globalThis.__rpgRequest(options);

export function setIcon(el, name) { if (el?.dataset) el.dataset.icon = name; }
