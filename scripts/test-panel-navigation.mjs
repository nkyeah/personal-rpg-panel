// Run after node scripts/build-preview.mjs. Pass a directory to save screenshots.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const output = process.argv[2];
const origin = 'http://127.0.0.1:8765';
const assets = {
	'/': ['scripts/graph-preview.html', 'text/html'],
	'/styles.css': ['styles.css', 'text/css'],
	'/ui.mjs': ['.tmp-resolution/ui.mjs', 'text/javascript'],
	'/graph.json': ['scripts/fixtures/navigation-graph.json', 'application/json'],
};
const ids = ['technologies', 'equipment', 'mainline', 'wealth'];
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_BROWSER });
try {
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	page.setDefaultTimeout(6000);
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.route('**/*', async route => {
		const url = new URL(route.request().url());
		if (url.origin !== origin) {
			errors.push('Unexpected request to ' + url.origin);
			return route.abort();
		}
		const asset = assets[url.pathname];
		if (!asset) return route.fulfill({ status: 404 });
		await route.fulfill({ body: await readFile(asset[0]), contentType: asset[1] });
	});
	await page.addInitScript(() => {
		window.wealthFixture = [{
			path: 'RPG面板/daily_rec/2025/11/2025-11-12.json',
			raw: JSON.stringify({ schema_version: '1.2', date: '2025-11-12', finance: [{ type: 'expense', amount: 42, category: 'Example' }] }),
		}];
		addEventListener('DOMContentLoaded', () => document.body.classList.add('theme-light'), { once: true });
	});
	await page.goto(origin);
	await page.locator('.rpg-sphere canvas').waitFor();
	await page.evaluate(async () => {
		await document.fonts.ready;
		await rpgTest.seedEquipment();
		const { pending } = await diaryPreview.service.scan();
		for (const event of pending.filter(item => item.date).slice(0, 4)) await diaryPreview.service.confirm(event.id);
		// A second setPage call on the same destination resets its scroll position.
		window.pageCalls = [];
		const view = rpgTest.view;
		const setPage = view.setPage.bind(view);
		view.setPage = id => { pageCalls.push(id); return setPage(id); };
		window.mountedPages = new Map();
		document.addEventListener('pointerdown', event => { window.lastPointer = event.pointerId; }, true);
	});

	const nav = page.locator('.rpg-page-nav');
	const tab = id => nav.locator('[data-panel-page="' + id + '"]');
	const center = async el => {
		const { x, y, width, height } = await el.boundingBox();
		return { x: x + width / 2, y: y + height / 2 };
	};
	const screenshot = async name => {
		if (!output) return;
		await mkdir(output, { recursive: true });
		await page.screenshot({ path: join(output, name + '.png') });
	};
	const checkPage = async (id, calls = [id]) => {
		await page.waitForFunction(expected => {
			const active = document.querySelector('.rpg-page-nav [aria-pressed="true"]');
			const capsule = document.querySelector('.rpg-nav-mark').getBoundingClientRect();
			if (active?.dataset.panelPage !== expected || capsule.width < 20 || capsule.height < 15) return false;
			const box = active.getBoundingClientRect();
			return Math.abs(capsule.x + capsule.width / 2 - box.x - box.width / 2) < 4;
		}, id);
		assert.deepEqual(await page.locator('.rpg-module-page:visible').evaluateAll(nodes => nodes.map(n => n.dataset.panelModule)), [id]);
		assert.deepEqual(await page.evaluate(() => pageCalls.splice(0)), calls, 'exactly one navigation per completed gesture');
		assert.ok(await page.evaluate(() => [...document.querySelectorAll('.rpg-module-page')].every(node => {
			const key = node.dataset.panelModule;
			if (!mountedPages.has(key)) mountedPages.set(key, node);
			return mountedPages.get(key) === node;
		})), 'switching preserves mounted pages');
	};
	const move = async (id, steps = 1) => {
		const { x, y } = await center(tab(id));
		await page.mouse.move(x, y, { steps });
	};
	const beginDrag = async (from, to) => {
		await move(from);
		await page.mouse.down();
		await move(to, 10);
		await page.waitForFunction(id => {
			const box = document.querySelector('[data-panel-page="' + id + '"]').getBoundingClientRect();
			const capsule = document.querySelector('.rpg-nav-mark').getBoundingClientRect();
			return Math.abs(capsule.x + capsule.width / 2 - box.x - box.width / 2) < box.width / 2;
		}, to);
		assert.equal(await page.locator('.rpg-module-page:visible').getAttribute('data-panel-module'), from);
		assert.deepEqual(await page.evaluate(() => pageCalls), [], 'drag previews do not open intermediate modules');
	};
	assert.deepEqual(await nav.locator('[data-panel-page]').evaluateAll(nodes => nodes.map(n => n.dataset.panelPage)), ids);
	await checkPage('technologies', []);
	await screenshot('navigation-light');
	await beginDrag('technologies', 'mainline');
	assert.equal(await page.locator('.rpg-module-page').count(), 1, 'no speculative module loads');
	await screenshot('navigation-drag');
	await page.mouse.up();
	await checkPage('mainline');
	await page.locator('.rd-event-title').first().waitFor();
	await page.mouse.move(2, 2);
	await screenshot('navigation-after-drop');

	// Cross a single boundary, starting near the edge of the selected tab.
	const box = await tab('mainline').boundingBox();
	await page.mouse.move(box.x + 6, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x - 14, box.y + box.height / 2, { steps: 4 });
	await page.mouse.up();
	await checkPage('equipment');
	await tab('mainline').click();
	await checkPage('mainline');
	await tab('equipment').click();
	await checkPage('equipment');
	await page.locator('.rpg-loadout-warehouse').waitFor();
	await tab('equipment').press('ArrowRight');
	await checkPage('mainline');
	await tab('mainline').press('ArrowLeft');
	await checkPage('equipment');
	for (const cancel of ['Escape', 'pointercancel', 'outside']) {
		await beginDrag('equipment', 'wealth');
		if (cancel === 'Escape') await page.keyboard.press('Escape');
		else if (cancel === 'outside') await page.mouse.move((await center(tab('wealth'))).x, 300);
		else await page.evaluate(() => {
			const target = [...document.querySelectorAll('.rpg-page-nav, .rpg-page-nav *')].find(el => el.hasPointerCapture(lastPointer))
				?? document.querySelector('[data-panel-page="equipment"]');
			target.dispatchEvent(new PointerEvent('pointercancel', { pointerId: lastPointer, pointerType: 'mouse', isPrimary: true, bubbles: true }));
		});
		await page.mouse.up();
		await checkPage('equipment', []);
	}
	await page.evaluate(() => document.body.classList.replace('theme-light', 'theme-dark'));
	await page.mouse.move(2, 2);
	await page.waitForTimeout(350);
	await screenshot('navigation-dark');

	await move('equipment');
	await page.mouse.wheel(0, 120);
	await page.keyboard.down('Control');
	await page.mouse.wheel(180, 0);
	await page.keyboard.up('Control');
	await page.waitForTimeout(150);
	await checkPage('equipment', []);
	await move('equipment');
	await page.mouse.wheel(180, 0);
	await checkPage('mainline');
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.setViewportSize({ width: 720, height: 850 });
	await checkPage('mainline', []);
	await beginDrag('mainline', 'wealth');
	await page.mouse.up();
	await checkPage('wealth');
	await page.locator('.rpg-wealth-fire-journey').waitFor();
	assert.equal(await page.evaluate(() => mountedPages.size), 4);
	const bar = await nav.boundingBox();
	const mode = await page.locator('.rpg-panel-mode-toggle').boundingBox();
	assert.ok(bar.x >= 0 && bar.x + bar.width <= mode.x + 1 && mode.x + mode.width <= 721, 'navigation fits beside the mode switch');
	await page.mouse.move(2, 2);
	await screenshot('navigation-narrow');
	await beginDrag('wealth', 'technologies');
	await page.mouse.up();
	await checkPage('technologies');
	assert.equal(await page.locator('.rpg-sphere canvas').isVisible(), true);
	assert.deepEqual(errors, []);
	console.log('PASS navigation: live drag, single release, Escape and pointer cancellation, mouse, keys, wheel, narrow pane, themes and retained pages');
} finally {
	await browser.close();
}
