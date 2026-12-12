import esbuild from 'esbuild';
import { resolve } from 'node:path';
await esbuild.build({entryPoints:['scripts/graph-preview.mjs'],bundle:true,format:'esm',platform:'browser',loader:{'.png':'dataurl'},alias:{obsidian:resolve('scripts/browser-obsidian-adapter.mjs')},outfile:'.tmp-resolution/ui.mjs'});
await esbuild.build({entryPoints:['scripts/settings-preview.mjs'],bundle:true,format:'esm',platform:'browser',loader:{'.png':'dataurl'},alias:{obsidian:resolve('scripts/browser-obsidian-adapter.mjs')},outfile:'.tmp-resolution/settings-ui.mjs'});
