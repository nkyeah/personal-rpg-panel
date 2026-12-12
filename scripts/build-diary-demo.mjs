// Bundle the production Mainline view with a private, in-memory fixture.
import esbuild from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'previews/mainline-demo.html');
const css = await readFile('styles.css', 'utf8');
const { outputFiles } = await esbuild.build({
  write: false,
  bundle: true,
  minify: true,
  platform: 'browser',
  format: 'iife',
  alias: { obsidian: resolve('scripts/browser-obsidian-adapter.mjs') },
  define: { localStorage: 'window.demoMemory' },
  stdin: { resolveDir: process.cwd(), contents: String.raw`
import { DiaryView } from './src/diaryView';
import { applyConfirmation } from './src/diaryMarkdown';
import { anchorId } from './src/diaryAnchor';
import { createDiaryPreview } from './scripts/diary-preview.mjs';

const sampleEvents = [
  ['2023-09-14', '第一次在暗房冲洗自己的照片', 'experience', 'ordinary', '今天和社团第一次进暗房，把在校园拍的照片冲洗了出来。'],
  ['2023-12-08', '把第一次摄影展搬进图书馆', 'achievement', 'milestone', '今天和摄影社把第一次校内联展布置进了图书馆，展出了八张作品。'],
  ['2024-03-21', '组队完成城市无障碍地图', 'experience', 'notable', '今天我们把实地走访的无障碍入口标在了同一张地图上。'],
  ['2024-06-22', '上线校园二手书站', 'breakthrough', 'milestone', '今天和同学上线了二手书站，第一笔交换就在宿舍楼下完成。'],
  ['2024-11', '从拍单张照片转向记录社区故事', 'turning-point', 'notable', '十一月我放下了单张照片的练习，开始每周去老街记录一家店的故事。'],
  ['2025-04-16', '第一次带队完成社区访谈', 'experience', 'ordinary', '今天首次带队做完了社区访谈，回去把录音逐条整理成了文字。'],
  ['2025-07-24', '完成步行街口述史短片', 'achievement', 'milestone', '今天把三支步行街口述史短片做完了，已经放给参与访谈的店主看。'],
  ['2025-10-18', '开源图像标注工具', 'breakthrough', 'notable', '今天公开了自己写的图像标注工具，也补齐了示例和安装说明。'],
  ['2026-04-08', '让展览首次支持无障碍导览', 'breakthrough', 'milestone', '今天展览开放了无障碍导览，有语音路线和展品的文字说明。'],
  ['2026-11-04', '与社区合作完成第一期数字档案', 'achievement', 'milestone', '今天和社区确认了第一期数字档案，将六次访谈和老照片一并归档。'],
  ['', '第一次受邀做摄影分享', 'experience', 'notable', '回想起第一次受邀分享摄影，我当时讲了怎么在同一条路上拍出不同的故事。'],
  ['', '获得社区影像计划支持', 'achievement', 'ordinary', '前阵子社区影像计划给了我们一笔物料支持，够印出一套给居民的照片。']
];
const memory = new Map();
window.demoMemory = {
  getItem: key => memory.get(key) ?? null,
  setItem: (key, value) => memory.set(key, value),
};
const byId = id => document.getElementById(id);
function openDialog(name, body) {
  byId('dialog-name').textContent = name;
  byId('dialog-body').textContent = body;
  byId('dialog').showModal();
}
byId('close').onclick = () => byId('dialog').close();

async function start() {
  const { service, put, state } = createDiaryPreview();
  const folder = 'Demo panel/mainline';
  let markdown = null;
  for (const [index, [date, title, category, importance, quote]] of sampleEvents.entries()) {
    const fileDate = date.length === 10 ? date : date ? date + '-28' : '2026-11-' + (index + 3);
    const path = 'Diary/archive/' + fileDate + '.md';
    put(path, quote);
    const id = await anchorId(quote, quote);
    markdown = applyConfirmation(markdown, folder, { date, title, category, importance, path, quote, id });
  }
  put(folder + '/Mainline.md', markdown);
  const ready = await service.scan();
  if (ready.events.length !== sampleEvents.length || ready.missing.length || ready.errors.length)
    throw new Error('The sample chronology could not be validated.');
  const openSource = service.open.bind(service);
  service.open = async path => {
    await openSource(path);
    openDialog(path, state()[path]);
  };
  const view = new DiaryView(service, () => ['Diary']);
  const modeButton = byId('mode');
  let mode = 'view';
  modeButton.onclick = () => {
    mode = mode === 'view' ? 'edit' : 'view';
    modeButton.textContent = mode === 'view' ? 'Edit mode' : 'View mode';
    view.setMode(mode);
  };
  modeButton.disabled = false;
  view.mount(byId('stage'));
}
start().catch(error => {
  byId('stage').textContent = 'Could not open demo: ' + error.message;
});
` },
  logLevel: 'warning',
});

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">
  <title>Mainline preview</title>
  <style>${css}
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; background: #0e1920; color: #e2ebf6; font-family: "Segoe UI", sans-serif; }
    main { max-width: 1360px; margin: auto; padding: 25px clamp(14px, 3.4vw, 48px) 40px; }
    .demo-meta { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px 20px; margin: 0 0 18px; color: #a7b8cd; font-size: 13px; }
    .demo-meta h1 { font: inherit; color: #e2ebf6; margin: 0; }
    dialog { border: 1px solid #667892; border-radius: 12px; padding: 24px; background: #17263b; color: #e2ebf6; width: min(600px, 91vw); }
    dialog h2 { overflow-wrap: anywhere; margin-top: 0; }
    dialog::backdrop { background: #07101ac9; }
    dialog button, .demo-meta button { background: #293951; color: white; border: 1px solid #55657c; padding: 8px 14px; border-radius: 7px; cursor: pointer; }
    dialog pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 50vh; overflow: auto; }
  </style>
</head>
<body>
  <main>
    <header class="demo-meta"><h1>Mainline preview</h1><button type="button" id="mode" disabled>Edit mode</button></header>
    <section id="stage" aria-label="Mainline" aria-live="polite">Loading preview…</section>
  </main>
  <dialog id="dialog" aria-labelledby="dialog-name">
    <h2 id="dialog-name"></h2><pre id="dialog-body"></pre>
    <button type="button" id="close">Close</button>
  </dialog>
  <script>${outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>`;
await mkdir(dirname(out), { recursive: true });
await writeFile(out, html, 'utf8');
console.log(out);
