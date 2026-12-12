import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_BROWSER });
const output = process.argv[2];
const origin = 'http://127.0.0.1:8765';
const assets = {
	'/': ['scripts/graph-preview.html', 'text/html'],
	'/styles.css': ['styles.css', 'text/css'],
	'/ui.mjs': ['.tmp-resolution/ui.mjs', 'text/javascript'],
	'/graph.json': ['scripts/fixtures/navigation-graph.json', 'application/json'],
};

try {
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.route(`${origin}/**`, async route => {
		const asset = assets[new URL(route.request().url()).pathname];
		if (!asset) { await route.fulfill({ status: 404 }); return; }
		await route.fulfill({ body: await readFile(asset[0]), contentType: asset[1] });
	});
	await page.addInitScript(() => {
		window.wealthFixture = [
			['2025-11-12', 'expense', 42], ['2025-11-13', 'income', 350],
			['2025-11-15', 'expense', 122], ['2025-11-17', 'income', 95],
		].map(([date, type, amount]) => ({ path: `RPG面板/daily_rec/2025/11/${date}.json`, raw: JSON.stringify({
			schema_version: '1.2', date, finance: [{ type, amount, category: 'Example' }],
		}) }));
		addEventListener('DOMContentLoaded', () => document.body.classList.add('theme-dark'), { once: true });
	});
	await page.goto(origin);
	const active = () => page.locator('.rpg-module-page:not([hidden])');
	const button = name => active().getByRole('button', { name, exact: true });
	const mode = page.locator('.rpg-panel-mode-toggle');
	const tab = id => page.locator(`[data-panel-page="${id}"]`).click();
	const setTheme = theme => page.evaluate(name => {
		document.body.classList.toggle('theme-light', name === 'light');
		document.body.classList.toggle('theme-dark', name === 'dark');
	}, theme);
	const brightness = (selector, property) => page.locator(selector).first().evaluate((node, key) => {
		const context = document.createElement('canvas').getContext('2d');
		context.fillStyle = getComputedStyle(node).getPropertyValue(key);
		context.fillRect(0, 0, 1, 1);
		const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
		return { value: .2126 * red + .7152 * green + .0722 * blue, opacity: alpha / 255 };
	}, property);
	const screenshot = async file => {
		if (!output) return;
		await mkdir(output, { recursive: true });
		await page.screenshot({ path: join(output, file) });
	};
	const requirePaleSurface = async (selector, property = 'background-color') => {
		const { value, opacity } = await brightness(selector, property);
		assert.ok(value > 174 && opacity > .6, `${selector} has a light ${property} (${value}, ${opacity})`);
	};
	const requireDarkText = async (selector, property = 'color') => {
		const { value, opacity } = await brightness(selector, property);
		assert.ok(value < 120 && opacity > .8, `${selector} has dark text (${value}, ${opacity})`);
	};
	const canvas = page.locator('.rpg-sphere canvas');
	await canvas.waitFor();
	const canvasTheme = async light => {
		await page.waitForFunction(wantLight => {
			const target = document.querySelector('.rpg-sphere canvas');
			// No disk fill: sample the visible grid and verify the paper shows through it.
			const w = Math.min(100, target.width), h = Math.min(100, target.height);
			if (!w || !h) return false;
			const { data } = target.getContext('2d').getImageData((target.width-w)/2, (target.height-h)/2, w, h);
			let clear = 0, lines = 0;
			for (let i = 0; i < data.length; i += 4) {
				if (!data[i+3]) clear++;
				else if (data[i+3] > 15 && (wantLight ? data[i] < 175 : data[i] > 175)) lines++;
			}
			return clear > w * h * .75 && lines > 10;
		}, light);
	};
	await canvasTheme(false);
	const marker = page.locator('.rpg-sphere-node[data-id="cv"]');
	const position = () => marker.evaluate(node => [node.style.left, node.style.top]);
	const initialPosition = await position();
	await screenshot('technology-dark.png');
	await setTheme('light');
	await canvasTheme(true);
	assert.deepEqual(await position(), initialPosition, 'live theme update preserves sphere orientation');
	await requireDarkText('.rpg-identity h2');
	await requireDarkText('.rpg-sphere-node[data-id="cv"] .rpg-sphere-label');
	await screenshot('technology-light.png');
	const index = page.locator('.rpg-topic-index button[data-topic="cv"]');
	await index.hover();
	await page.locator('.rpg-sphere-node.is-pointed[data-id="cv"]').waitFor();
	await marker.hover();
	assert.equal(await index.evaluate(el => el.classList.contains('is-highlighted')), true);
	assert.equal(await mode.textContent(), 'Edit mode');
	assert.equal(await button('2D').count(), 0);
	assert.equal(await button('Incremental build').count(), 0);
	const modeAnchor = await mode.boundingBox();
	await mode.click();
	assert.equal(await mode.textContent(), 'View mode');
	await button('Incremental build').waitFor();
	await button('2D').click();
	await requirePaleSurface('.rpg-tech-node');
	await requireDarkText('.rpg-tech-node strong');
	await button('Sphere').click();
	await page.evaluate(() => rpgTest.seedEquipment());
	await page.locator('[data-panel-page="technologies"]').press('ArrowRight');
	assert.equal(await page.locator('[data-panel-page="equipment"]').getAttribute('aria-pressed'), 'true');
	await page.locator('.rpg-loadout-warehouse').waitFor();
	assert.equal(await mode.textContent(), 'View mode');
	assert.equal((await mode.boundingBox()).x, modeAnchor.x);
	await mode.click();
	assert.equal(await button('+ Add equipment').count(), 0);
	await page.locator('.rpg-loadout-warehouse').waitFor({ state: 'visible' });
	assert.equal((await brightness('.rpg-loadout-warehouse', 'background-color')).opacity, 0);
	await requireDarkText('.rpg-loadout-warehouse h3');
	await screenshot('equipment-light.png');
	await mode.click();
	await button('+ Add equipment').click();
	await page.locator('.rpg-gear-form').waitFor();
	await requirePaleSurface('.rpg-gear-form input');
	await requireDarkText('.rpg-gear-form h3');

	await tab('mainline');
	await page.locator('.rpg-diary[aria-busy="false"]').waitFor();
	await page.evaluate(async () => {
		const { pending } = await diaryPreview.service.scan();
		for (const candidate of pending.filter(item => item.date).slice(0, 4)) await diaryPreview.service.confirm(candidate.id);
		await rpgTest.view.refreshDiary();
	});
	await page.locator('.rd-event-title').first().waitFor();
	await requireDarkText('.rd-event-title');
	await screenshot('mainline-light.png');
	assert.equal(await button('Next event').count(), 0);
	assert.equal(await button('Previous event').count(), 0);
	assert.equal(await mode.textContent(), 'View mode');
	await requireDarkText('.rd-inbox h3');
	await mode.click();
	assert.equal(await page.locator('.rd-inbox').count(), 0);

	await tab('wealth');
	await page.locator('.rpg-wealth-fire-journey').waitFor();
	assert.equal(await mode.textContent(), 'Edit mode');
	assert.equal((await mode.boundingBox()).x, modeAnchor.x);
	assert.equal(await button('Withdrawal assumption').count(), 0);
	await requirePaleSurface('.rpg-wealth-activity');
	await requireDarkText('.rpg-wealth-time-chart svg text', 'fill');
	await screenshot('wealth-light.png');
	const chart = page.locator('.rpg-wealth-time-chart svg').first();
	await chart.evaluate(node => { node.dataset.testIdentity = 'unchanged'; });
	await setTheme('dark');
	assert.ok((await brightness('.rpg-wealth-activity', 'background-color')).value < 100);
	assert.equal(await chart.getAttribute('data-test-identity'), 'unchanged');
	await page.locator('.rpg-wealth-year-nav button', { hasText: '2025' }).click();
	const day = page.locator('.rpg-wealth-activity-cell[data-date="2025-11-12"]');
	await day.focus();
	await page.keyboard.press('ArrowDown');
	assert.equal(await page.evaluate(() => document.activeElement.dataset.date), '2025-11-13');
	await page.keyboard.press('Enter');
	await page.locator('.rpg-wealth-toolbar button', { hasText: 'Back to wealth' }).waitFor();
	await page.keyboard.press('Escape');
	assert.equal(await page.evaluate(() => document.activeElement.dataset.date), '2025-11-13');
	await tab('technologies');
	await canvasTheme(false);
	assert.deepEqual(await position(), initialPosition, 'switching in a hidden module restores its current theme and camera');
	await page.setViewportSize({ width: 760, height: 850 });
	for (const panel of ['technologies', 'equipment', 'mainline', 'wealth']) {
		await tab(panel);
		await page.evaluate(() => document.fonts.ready);
		await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		assert.deepEqual(await page.locator('.rpg-module-page:visible').evaluateAll(nodes => nodes.map(node => node.dataset.panelModule)), [panel]);
		const overhang = await page.locator('.rpg-field-notes').evaluate(el => el.scrollWidth - el.clientWidth);
		assert.ok(overhang < 2, panel + ' fits a narrow Obsidian pane, horizontal overflow ' + overhang);
		await screenshot(panel + '-split.png');
	}
	assert.deepEqual(errors, []);
	console.log('PASS Obsidian live light/dark theme, idle sphere redraw, 2D map, Equipment editor, Mainline and review, Wealth SVG and session state');
} finally {
	await browser.close();
}
