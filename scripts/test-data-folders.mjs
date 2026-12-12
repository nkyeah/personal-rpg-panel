import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

await esbuild.build({
  stdin: { contents: "export * from './src/dataFolders'; export {TFile} from 'obsidian';", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', outfile: '.tmp-resolution/data-folders.mjs',
  alias: { obsidian: resolve('scripts/obsidian-test-adapter.mjs') },
});
const { TFile, DATA_MODULES, moduleDataFolder, wealthRecordsFolder, prepareDataFolders } = await import(pathToFileURL(resolve('.tmp-resolution/data-folders.mjs')));
const root = 'RPG/data';
for (const module of DATA_MODULES) assert.equal(moduleDataFolder(root, module), `${root}/${module}`);
for (const invalid of ['', '../outside', 'C:/outside', '/absolute', '.obsidian/data']) assert.throws(() => moduleDataFolder(invalid, 'wealth'));
assert.equal(wealthRecordsFolder({ dataFolder: root, wealthRecordsFolder: '' }), `${root}/wealth`);
assert.equal(wealthRecordsFolder({ dataFolder: root, wealthRecordsFolder: 'Finance/daily' }), 'Finance/daily');

function makeVault() {
  const entries = new Map();
  let copies = 0, failAt = 0, failWrite = false;
  const put = (path, text) => { const file = new TFile(path); entries.set(path, { file, text }); return file; };
  const vault = {
    getAbstractFileByPath: path => entries.get(path)?.file,
    getFiles: () => [...entries.values()].map(entry => entry.file).filter(file => file instanceof TFile),
    createFolder: async path => { assert(!entries.has(path)); entries.set(path, { file: { path } }); },
    read: async file => entries.get(file.path).text,
    create: async (path, text) => { assert(!entries.has(path)); return put(path, text); },
    readBinary: async file => {
      if (++copies === failAt) throw new Error('Simulated copy failure');
      const value = entries.get(file.path).text;
      return (typeof value === 'string' ? new TextEncoder().encode(value) : value).buffer;
    },
    createBinary: async (path, bytes) => {
      assert(!entries.has(path));
      const file = put(path, path.includes('.png') ? new Uint8Array(bytes) : new TextDecoder().decode(bytes));
      if (failWrite) { failWrite = false; entries.get(path).text = 'partial'; throw new Error('Simulated partial write'); }
      return file;
    },
    rename: async (file, path) => {
      assert(!entries.has(path)); const original = file.path;
      for (const [key, entry] of [...entries]) if (key === original || key.startsWith(original + '/')) {
        entries.delete(key); entry.file.path = path + key.slice(original.length); entries.set(entry.file.path, entry);
      }
    },
    delete: async file => { entries.delete(file.path); },
  };
  return { vault, entries, put, failNextCopy: () => { failAt = copies + 1; }, failNextWrite: () => { failWrite = true; } };
}

const test = makeVault();
test.entries.set(`${root}/embeddings`, { file: { path: `${root}/embeddings` } });
test.entries.set(`${root}/extraction-cache`, { file: { path: `${root}/extraction-cache` } });
test.put(`${root}/concepts.json`, '[{"id":"cv"}]');
test.put(`${root}/layout.json`, '{"version":3}');
test.put(`${root}/extraction-cache/chunk.json`, '{"checkpoint":true}');
test.put(`${root}/embeddings/index.json`, '{}');
test.put(`${root}/equipment-images/item.png`, new Uint8Array([1, 2, 3]));
const originalEquipment = JSON.stringify({ version: 1, revision: 7, items: [{ id: 'laptop', image: { path: `${root}/equipment-images/item.png` } }] });
test.put(`${root}/equipment.json`, originalEquipment);
test.put(`${root}/mainline.json`, '{"version":1,"stories":[]}');
test.put(`${root}/unrelated.md`, 'Private original note');
test.failNextCopy();
await assert.rejects(prepareDataFolders(test.vault, root), /copy failure/);
await prepareDataFolders(test.vault, root);
for (const module of DATA_MODULES) assert(test.entries.has(`${root}/${module}`));
assert.equal(test.entries.get(`${root}/technologies/concepts.json`).text, '[{"id":"cv"}]');
assert(test.entries.has(`${root}/technologies/extraction-cache/chunk.json`));
assert(test.entries.has(`${root}/technologies/embeddings/index.json`));
assert(test.entries.has(`${root}/mainline/mainline.json`));
assert(!test.entries.has(`${root}/embeddings`)); assert(!test.entries.has(`${root}/extraction-cache`));
assert([...test.entries.keys()].some(path => path.includes('/technologies/legacy-') && path.endsWith('/embeddings/index.json')));
assert.deepEqual(test.entries.get(`${root}/equipment/equipment-images/item.png`).text, new Uint8Array([1, 2, 3]));
const equipment = JSON.parse(test.entries.get(`${root}/equipment/equipment.json`).text);
assert.equal(equipment.items[0].image.path, `${root}/equipment/equipment-images/item.png`);
assert.equal(equipment.revision, 7);
assert.equal(test.entries.get(`${root}/equipment.json`).text, originalEquipment);
assert(!test.entries.has(`${root}/technologies/unrelated.md`));
test.put(`${root}/technologies/concepts.json`, 'new module data');
await prepareDataFolders(test.vault, root);
assert.equal(test.entries.get(`${root}/technologies/concepts.json`).text, 'new module data');
test.entries.delete(`${root}/technologies/concepts.json`);
await prepareDataFolders(test.vault, root);
assert(!test.entries.has(`${root}/technologies/concepts.json`), 'completed migration must not restore removed module files from legacy copies');
const broken = makeVault();
broken.put(`${root}/equipment.json`, '{broken');
await prepareDataFolders(broken.vault, root);
assert.equal(broken.entries.get(`${root}/equipment/equipment.json`).text, '{broken');
const blocked = makeVault();
blocked.put(`${root}/equipment`, 'A file');
await assert.rejects(prepareDataFolders(blocked.vault, root), /occupies/);
const conflict = makeVault();
conflict.put(`${root}/equipment.json`, originalEquipment);
conflict.entries.set(`${root}/equipment/equipment.json`, { file: { path: `${root}/equipment/equipment.json` } });
await assert.rejects(prepareDataFolders(conflict.vault, root), /occupies/);
const partial = makeVault();
partial.put(`${root}/concepts.json`, '[{"id":"original"}]');
partial.failNextWrite();
await assert.rejects(prepareDataFolders(partial.vault, root), /partial write/);
assert(!partial.entries.has(`${root}/technologies/concepts.json`));
assert(![...partial.entries.keys()].some(path => path.includes('.migration-')));
await prepareDataFolders(partial.vault, root);
assert.equal(partial.entries.get(`${root}/technologies/concepts.json`).text, '[{"id":"original"}]');
console.log('PASS data folders: four module paths, legacy graph/equipment/mainline migration, PNG bytes, image links, source preservation, idempotency, retry, conflicts and external finance source');
