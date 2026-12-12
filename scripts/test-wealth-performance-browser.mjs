import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fixture = await esbuild.build({
	bundle: true, write: false, format: 'esm', platform: 'browser',
	loader: { '.png': 'dataurl' }, alias: { obsidian: resolve('scripts/browser-obsidian-adapter.mjs') },
	stdin: {
		resolveDir: process.cwd(), loader: 'js', contents: `
			import { TFile } from 'obsidian';
			import { PersonalRpgPanelView } from './src/panelView.ts';
			import { WealthService } from './src/wealthService.ts';
			const settings = {
				dataFolder: 'RPG', wealthRecordsFolder: 'Finance', wealthBalanceNote: '',
				wealthBaselineDate: '2025-01-01', wealthOpeningBalance: '1000',
				panelViewState: { version: 1, dataFolder: 'RPG', activePage: 'wealth', modules: {}, scroll: {} },
			};
			const records = new Map(), listeners = new Map(), reads = [];
			let mtime = 0, scanCount = 0, graphLoads = 0, failListing = false;
			const graph = Promise.withResolvers();
			const emit = (event, file) => {
				for (const callback of listeners.get(event) ?? []) callback(file);
			};
			const add = (date, amount, notify = true) => {
				const path = 'Finance/' + date + '.json';
				const raw = JSON.stringify({ schema_version: '1.2', date, finance: [
					{ type: 'income', amount }, { type: 'expense', amount: 10, category: 'Food' },
				] });
				const file = Object.assign(new TFile(), { path, extension: 'json', stat: { size: raw.length, mtime: ++mtime }, raw });
				records.set(path, file);
				if (notify) emit('create', file);
			};
			for (const date of ['2025-01-01', '2026-01-15', '2026-06-13']) add(date, 20, false);
			let blockedReads = 0;
			const read = async file => {
				reads.push(file.path);
				if (blockedReads > 0) { blockedReads--; throw new Error('Temporary sync lock'); }
				return file.raw;
			};
			const modify = (income, failures) => {
				const file = records.get('Finance/2026-12-01.json');
				const day = JSON.parse(file.raw);
				day.finance[0].amount = income; file.raw = JSON.stringify(day);
				file.stat = { size: file.raw.length, mtime: ++mtime };
				blockedReads = failures; emit('modify', file);
			};
			const vault = {
				getFiles: () => {
					scanCount++;
					if (failListing) throw new Error('Simulated vault listing failure');
					return [...records.values()];
				},
				read, cachedRead: read,
				getAbstractFileByPath: path => records.get(path) ?? null,
				on: (event, callback) => {
					if (!listeners.has(event)) listeners.set(event, new Set());
					listeners.get(event).add(callback);
					return { event, callback };
				},
				offref: ({ event, callback }) => listeners.get(event)?.delete(callback),
			};
			const service = new WealthService({ vault }, () => settings, async () => {}, async patch => {
				settings.wealthViewState = { ...settings.wealthViewState, ...patch };
			});
			const realLoad = service.load.bind(service);
			let validation, loadsFinished = 0;
			service.load = async (...args) => {
				if (validation) await validation.promise;
				try { return await realLoad(...args); }
				finally { loadsFinished++; }
			};
			const plugin = {
				settings, getWealthService: () => service,
				getService: () => ({ loadGraph: () => { graphLoads++; return graph.promise; }, loadMentions: async () => [] }),
				loadLayout: async () => ({ version: 1, positions: {}, pinnedIds: [] }),
				saveLayout: async () => {}, isBuildRunning: () => false, getProgress: () => null,
				savePanelViewState: async state => { settings.panelViewState = structuredClone(state); },
			};
			let view;
			const open = () => {
				view = new PersonalRpgPanelView({ contentEl: document.querySelector('#app') }, plugin);
				return view.onOpen();
			};
			window.performanceTest = {
				add, modify, reads, close: () => view.onClose(),
				get scanCount() { return scanCount; }, get graphLoads() { return graphLoads; },
				get loadsFinished() { return loadsFinished; },
				resolveGraph: () => graph.resolve({ version: 1, updatedAt: 'fixture', concepts: [], edges: [] }),
				setPage: page => view.setPage(page), state: () => view.getState().modules.wealth,
				stopList: value => { failListing = value; }, refresh: () => view.wealthView.refresh(),
				holdValidation: () => { validation = Promise.withResolvers(); },
				releaseValidation: () => { validation?.resolve(); validation = undefined; },
				reopen: async () => { await view.onClose(); await open(); },
			};
			void open();
		`,
	},
});

const origin = 'http://127.0.0.1:8765';
const css = await readFile('styles.css');
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_BROWSER });
try {
	const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Shanghai', reducedMotion: 'reduce' });
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.clock.install({ time: new Date('2026-12-06T04:00:00Z') });
	await page.route(`${origin}/**`, async route => {
		const path = new URL(route.request().url()).pathname;
		if (path === '/') {
			await route.fulfill({ contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="/styles.css"><style>body{margin:0}#app{height:100vh;overflow:auto}</style><main id="app"></main><script type="module" src="/fixture.mjs"></script>' });
		} else if (path === '/styles.css') {
			await route.fulfill({ contentType: 'text/css', body: css });
		} else if (path === '/fixture.mjs') {
			await route.fulfill({ contentType: 'text/javascript', body: fixture.outputFiles[0].text });
		} else {
			await route.fulfill({ status: 404 });
		}
	});
	await page.goto(origin);
	const graph = page.locator('[data-panel-module="technologies"]');
	const wealth = page.locator('[data-panel-module="wealth"]');
	const shown = () => wealth.locator('.rpg-wealth-balance').waitFor({ state: 'visible' });
	const chart = '.rpg-wealth-assets .rpg-wealth-time-chart';
	const state = () => page.evaluate(() => performanceTest.state());
	const selectPage = module => page.evaluate(value => performanceTest.setPage(value), module);
	const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	await shown();
	assert.match(await wealth.locator('.rpg-wealth-balance').textContent(), /1,030\.00/);
	assert.equal(await page.evaluate(() => performanceTest.graphLoads), 0, 'Wealth should be displayed before reading technology data');
	assert.equal(await page.evaluate(() => performanceTest.reads.length), 3);
	const initialScans = await page.evaluate(() => performanceTest.scanCount);

	await page.getByRole('button', { name: 'Asset interval', exact: true }).click();
	await page.getByRole('menuitemradio', { name: 'Week', exact: true }).click();
	await page.locator(`${chart} svg`).focus();
	await page.locator(`${chart} svg`).hover();
	const periods = await page.locator(chart).getAttribute('data-periods');
	await page.mouse.wheel(0, -240);
	await page.waitForFunction(([selector, previous]) => document.querySelector(selector)?.dataset.periods !== previous, [chart, periods]);
	await frame();
	const viewState = await state();
	const scroll = await page.evaluate(() => {
		const app = document.querySelector('#app'); app.scrollTop = 420; return app.scrollTop;
	});
	assert.ok(scroll > 0);
	const rememberPlot = () => page.locator(`${chart} svg`).evaluate(svg => { window.keptPlot = svg.firstElementChild; });
	const samePlot = () => page.locator(`${chart} svg`).evaluate(svg => svg.firstElementChild === window.keptPlot);
	await rememberPlot();
	await selectPage('technologies');
	await graph.waitFor({ state: 'visible' });
	await page.waitForFunction(() => performanceTest.graphLoads === 1);
	await frame();
	await selectPage('wealth');
	await shown();
	await frame();
	assert.ok(await samePlot(), 'a same-width tab switch should keep existing SVG children');
	assert.deepEqual(await state(), viewState);
	assert.equal(await page.evaluate(() => document.querySelector('#app').scrollTop), scroll);
	assert.equal(await page.evaluate(() => performanceTest.scanCount), initialScans, 'tab switches should not rescan wealth');

	await page.evaluate(() => performanceTest.refresh());
	await frame();
	assert.ok(await samePlot(), 'refreshing unchanged files should keep existing SVG children');
	assert.equal(await page.evaluate(() => performanceTest.reads.length), 3, 'refreshing unchanged files should not reread them');
	await page.setViewportSize({ width: 1300, height: 900 });
	await page.waitForFunction(selector => document.querySelector(selector)?.firstElementChild !== window.keptPlot, `${chart} svg`);
	assert.deepEqual(await state(), viewState);
	await page.setViewportSize({ width: 1440, height: 900 });
	await frame();
	await rememberPlot();

	const beforeReopen = await page.evaluate(() => ({ scans: performanceTest.scanCount, loads: performanceTest.loadsFinished }));
	await page.evaluate(() => { performanceTest.holdValidation(); void performanceTest.reopen(); });
	await page.waitForFunction(() => document.querySelector('.rpg-wealth-balance')?.textContent.includes('1,030.00')
		&& document.querySelector('.rpg-wealth-assets svg')?.firstElementChild !== window.keptPlot);
	assert.equal(await page.evaluate(() => performanceTest.scanCount), beforeReopen.scans, 'warm open should show a chart while its validation is blocked');
	assert.deepEqual(await state(), viewState);
	await page.evaluate(() => performanceTest.releaseValidation());
	await page.waitForFunction(previous => performanceTest.loadsFinished > previous, beforeReopen.loads);
	assert.equal(await page.evaluate(() => performanceTest.reads.length), 3);

	await selectPage('technologies');
	await graph.waitFor({ state: 'visible' });
	await page.evaluate(() => {
		performanceTest.resolveGraph();
		performanceTest.add('2026-12-01', 85);
	});
	await selectPage('wealth');
	await page.waitForFunction(() => document.querySelector('.rpg-wealth-balance')?.textContent.includes('1,105.00'));
	assert.match(await wealth.locator('[data-date="2026-12-01"]').getAttribute('aria-label'), /Income.*85\.00/);
	assert.deepEqual((await page.evaluate(() => performanceTest.reads)).slice(3), ['Finance/2026-12-01.json']);
	assert.deepEqual((await state()).balanceViewport, viewState.balanceViewport);
	await rememberPlot();
	await page.evaluate(() => { performanceTest.stopList(true); return performanceTest.refresh(); });
	assert.match(await wealth.locator('.rpg-wealth-status').textContent(), /Simulated vault listing failure/);
	assert.match(await wealth.locator('.rpg-wealth-balance').textContent(), /1,105\.00/);
	assert.ok(await samePlot(), 'a refresh error should keep the last valid SVG');
	await page.evaluate(() => performanceTest.stopList(false));
	await page.locator('.rpg-panel-mode-toggle').focus();
	const beforeShortcut = await page.evaluate(() => performanceTest.scanCount);
	await page.keyboard.press('Control+r');
	await page.waitForFunction(previous => performanceTest.scanCount === previous + 1, beforeShortcut);
	assert.deepEqual((await state()).balanceViewport, viewState.balanceViewport, 'same-day manual refresh preserves historical chart state');
	await wealth.getByRole('group', { name: 'Activity year', exact: true }).getByRole('button', { name: '2025', exact: true }).click();
	await wealth.getByRole('button', { name: 'Previous assets range', exact: true }).click();
	await frame();
	const historical = await state();
	assert.equal(historical.activityYear, '2025');
	await page.clock.setSystemTime(new Date('2026-12-06T15:59:58Z'));
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	const beforeMidnight = await page.evaluate(() => performanceTest.scanCount);
	await page.clock.runFor(2400);
	await page.waitForFunction(() => performanceTest.state().asOfDate === '2026-12-07');
	const rolled = await state();
	assert.equal(rolled.activityYear, '2026');
	assert.equal(rolled.month, '2026-12');
	assert.equal(rolled.date, '2026-12-07');
	assert.equal(rolled.balanceViewport.end, '2026-12-07');
	assert.equal(rolled.balanceViewport.interval, historical.balanceViewport.interval);
	assert.equal(rolled.balanceViewport.count, historical.balanceViewport.count);
	assert.equal(await page.evaluate(() => performanceTest.scanCount), beforeMidnight + 1);
	await wealth.getByRole('group', { name: 'Activity year', exact: true }).getByRole('button', { name: '2025', exact: true }).click();
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await selectPage('technologies'); await selectPage('wealth');
	assert.equal((await state()).activityYear, '2025', 'later switching the same day keeps the selected history');
	assert.equal(await page.evaluate(() => performanceTest.scanCount), beforeMidnight + 1);

	await page.clock.pauseAt(new Date('2026-12-06T16:05:00Z'));
	const readCount = () => page.evaluate(() => performanceTest.reads.length);
	const balance = () => wealth.locator('.rpg-wealth-balance').textContent();
	const previous = await state();
	const beforeFailure = await readCount();
	await page.evaluate(() => performanceTest.modify(90, 1));
	await page.clock.runFor(400);
	assert.match(await balance(), /1,105\.00/, 'keep prior balance during a temporary read failure');
	assert.equal(await readCount(), beforeFailure + 1);
	await selectPage('technologies');
	await page.clock.runFor(7000);
	assert.equal(await readCount(), beforeFailure + 1, 'hidden views must not retry');
	await selectPage('wealth');
	await page.clock.runFor(550);
	assert.match(await balance(), /1,110\.00/, 'retry once on return without a second vault event');
	assert.equal(await readCount(), beforeFailure + 2);
	assert.deepEqual((await state()).balanceViewport, previous.balanceViewport);
	assert.equal((await state()).activityYear, previous.activityYear);
	await page.evaluate(() => performanceTest.modify(95, 99));
	await page.clock.runFor(410);
	await rememberPlot();
	await page.clock.runFor(15000);
	assert.equal(await readCount(), beforeFailure + 6, 'stop after three retries');
	assert.ok(await samePlot(), 'repeated failures should keep existing chart nodes');
	await page.evaluate(() => performanceTest.modify(100, 1));
	await page.clock.runFor(400);
	await page.evaluate(() => performanceTest.modify(110, 0));
	await page.clock.runFor(2000);
	assert.equal(await readCount(), beforeFailure + 8, 'a newer file change supersedes a scheduled retry');
	assert.match(await balance(), /1,130\.00/);
	await page.evaluate(() => performanceTest.modify(115, 1));
	await page.clock.runFor(400);
	await page.evaluate(() => performanceTest.close());
	await page.clock.runFor(7000);
	assert.equal(await readCount(), beforeFailure + 9, 'closing the panel cancels pending retries');
	assert.deepEqual(errors, []);
	console.log('PASS Wealth: cold and warm opening, preserved chart state, incremental read, Ctrl+R, midnight refresh, same-day historical browsing.');
} finally {
	await browser.close();
}
