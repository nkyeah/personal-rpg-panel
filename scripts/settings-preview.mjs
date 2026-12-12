import PersonalRpgPanelPlugin, { PersonalRpgPanelView } from '../src/main.ts';
import { PersonalRpgPanelSettingTab, normalizeSettings } from '../src/settings.ts';
import { TFile } from 'obsidian';

// Keep the plugin's real field initializers, including its queues and change tracking.
const plugin = new PersonalRpgPanelPlugin();
plugin.settings = normalizeSettings(JSON.parse(localStorage.getItem('rpg-settings') ?? 'null') ?? {
  equipmentImageApiUrl: 'https://legacy-images.example/v1',
  equipmentImageApiKey: 'legacy-test-key',
  equipmentImageModel: 'legacy-image-model',
  llmEndpoints: [{ id: 'primary', name: 'Primary', url: 'https://text.example/v1/chat/completions', apiKey: 'text-test-key', model: 'test-model', enabled: true, priority: 1 }],
});
plugin.saveSettings = async () => {
  if (window.rpgFailSave) throw new Error('Simulated write failure');
  localStorage.setItem('rpg-settings', JSON.stringify(plugin.settings));
};
plugin.refreshOpenViews = async () => {};
const folders = new Map();
const createFile = (path, text) => {
  const file = Object.assign(new TFile(), { path, text, extension: path.split('.').at(-1) });
  folders.set(path, file);
  return file;
};
const diaryView = Object.create(PersonalRpgPanelView.prototype);
diaryView.refreshDiary = async () => { window.rpgDiaryRefreshes = (window.rpgDiaryRefreshes ?? 0) + 1; };
plugin.app = { workspace: {
  getLeavesOfType: () => window.rpgTrackDiaryRefresh ? [{ view: diaryView }] : [],
  getLeaf: () => ({ openFile: async file => { window.rpgOpenedDiaryFile = file.path; } }),
}, vault: {
  getAbstractFileByPath: path => folders.get(path),
  getAllLoadedFiles: () => [...folders.values()],
  createFolder: async path => { folders.set(path, { path }); },
  getFiles: () => [...folders.values()].filter(file => file instanceof TFile),
  getMarkdownFiles: () => [...folders.values()].filter(file => file instanceof TFile && file.extension === 'md'),
  read: async file => file.text,
  process: async (file, transform) => {
    if (window.rpgFailDiaryWrite) throw new Error('Simulated diary write failure');
    file.text = transform(file.text);
    return file.text;
  },
  create: async (path, text) => createFile(path, text),
  createBinary: async (path, bytes) => createFile(path, new TextDecoder().decode(bytes)),
  rename: async (file, path) => { const old = file.path; for (const [key,entry] of [...folders]) if(key===old||key.startsWith(old+'/')){folders.delete(key);entry.path=path+key.slice(old.length);folders.set(entry.path,entry);} },
  delete: async file => { folders.delete(file.path); },
  modify: async (file, text) => { file.text = text; },
} };
plugin.app.fileManager = { renameFile: async(file,path)=>{const old=file.path;await plugin.app.vault.rename(file,path);plugin.handleRename(file,old);} };
window.rpgMockRequest = async options => {
  window.rpgRequests ??= [];
  window.rpgRequests.push(options);
  return { status: 200, json: { choices: [{ message: { content: 'OK' } }], data: [{ embedding: [0.1, 0.2] }] } };
};
const tab = new PersonalRpgPanelSettingTab({}, plugin);
tab.display();
window.rpgSettings = { plugin, tab, folders, createFile };
