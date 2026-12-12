import esbuild from 'esbuild';
import { readFileSync } from 'node:fs';
import process from 'process';
import { builtinModules } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const d3License = readFileSync(new URL('./node_modules/d3-force/LICENSE', import.meta.url), 'utf8').trim();
const banner = `/*
Personal RPG Panel · https://github.com/nkyeah/personal-rpg-panel
Includes d3-force, d3-dispatch, d3-quadtree and d3-timer.

${d3License}
*/
`;

const prod = process.argv[2] === 'production';
const projectRoot = dirname(fileURLToPath(import.meta.url));

const context = await esbuild.context({
	banner: {
		js: banner,
	},
	entryPoints: [resolve(projectRoot, 'src/main.ts')],
	bundle: true,
	loader: { '.png': 'dataurl' },
	external: [
		'obsidian',
		'electron',
		'@codemirror/autocomplete',
		'@codemirror/collab',
		'@codemirror/commands',
		'@codemirror/language',
		'@codemirror/lint',
		'@codemirror/search',
		'@codemirror/state',
		'@codemirror/view',
		'@lezer/common',
		'@lezer/highlight',
		'@lezer/lr',
		...builtinModules,
	],
	format: 'cjs',
	target: 'es2021',
	logLevel: 'info',
	sourcemap: prod ? false : 'inline',
	treeShaking: true,
	outfile: resolve(projectRoot, 'main.js'),
	minify: prod,
});

if (prod) {
	await context.rebuild();
	process.exit(0);
} else {
	await context.watch();
}
