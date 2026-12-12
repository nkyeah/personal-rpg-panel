import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const fixture = process.argv[2];
const mentionsFixture = process.argv[3];
if (!fixture) throw new Error('Usage: node scripts/serve-graph-preview.mjs <technology-graph.json> [mentions.jsonl]');
const graph = await readFile(resolve(fixture));
const mentions = mentionsFixture ? await readFile(resolve(mentionsFixture)) : null;
await import('./build-preview.mjs');
const routes = {
  '/': ['scripts/graph-preview.html', 'text/html'],
  '/styles.css': ['styles.css', 'text/css'],
  '/ui.mjs': ['.tmp-resolution/ui.mjs', 'text/javascript'],
};
createServer(async (req, res) => {
  if (req.url === '/graph.json') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(graph); return; }
  if (req.url === '/mentions.jsonl' && mentions) { res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' }); res.end(mentions); return; }
  const route = routes[req.url];
  if (!route) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': route[1] }); res.end(await readFile(route[0]));
}).listen(8765, '127.0.0.1', () => console.log('Graph preview at http://127.0.0.1:8765 (local-only)'));
