// Synthetic notes and a browser-only vault. No filesystem/network access.
import { TFile } from 'obsidian';
import { DiaryService } from '../src/diaryService';

export function createDiaryPreview() {
  const key='rpg-diary-demo-v1', folders=new Set(['Diary','Demo panel','Demo panel/mainline']);
  const fixtures = {
    'Diary/2024-09-01.md':'今天我获得了全国大学生数学建模竞赛一等奖。',
    'Diary/2025-02-12.md':'今天我完成了第一个开源项目的正式发布。',
    'Diary/2025-09-24.md':'今天我加入了计算机视觉实验室。',
    'Diary/2026-03-10.md':'昨天我收到了论文的正式录用通知。',
    'Diary/2026-04-21.md':'今天我正式发布了自己的第一个插件。',
    'Diary/2026-04-23.md':'前阵子我获得了校级创新奖学金。',
    'Diary/2026-04-29.md':'准备投稿论文。希望明年获得奖学金。',
    'Demo panel/wealth/2025-09-22.md':'今天我获得了绝不能混入日记的奖项。'
  };
  const file=(path,text)=>Object.assign(new TFile(),{path,text,extension:path.split('.').pop(),stat:{size:text.length,mtime:1}});
  const state=()=>JSON.parse(localStorage.getItem(key)??'null')??{...fixtures};
  const get=path=>{const s=state();return Object.hasOwn(s,path)?file(path,s[path]):folders.has(path)?{path}:null;};
  const put=(p,t)=>{const s=state();s[p]=t;localStorage.setItem(key,JSON.stringify(s));};
  const del=p=>{const s=state();delete s[p];localStorage.setItem(key,JSON.stringify(s));};
  const vault={
    getAbstractFileByPath:get,getMarkdownFiles:()=>Object.entries(state()).filter(([p])=>p.endsWith('.md')).map(([p,t])=>file(p,t)),
    read:async f=>{const t=state()[f.path];if(t===undefined)throw Error('Missing note');return t;},
    process:async(f,fn)=>{if(window.diaryFailWrite)throw Error('Simulated write failure');put(f.path,fn(state()[f.path]));},
    create:async(p,t)=>{if(window.diaryFailWrite)throw Error('Simulated write failure');if(get(p))throw Error('File already exists');put(p,t);return get(p);},
    createFolder:async p=>{folders.add(p);}
  };
  const app={vault,workspace:{getLeaf:()=>({openFile:async f=>{window.diaryOpened=f.path;}})}};
  const service=new DiaryService(app,()=>({dataFolder:'Demo panel',mainlineDiaryFolders:['Diary']}));
  return {service,put,del,state};
}
