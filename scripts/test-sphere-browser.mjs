import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_BROWSER });
const origin = 'http://127.0.0.1:8765';
const assets = {
	'/': ['scripts/graph-preview.html', 'text/html'],
	'/styles.css': ['styles.css', 'text/css'],
	'/ui.mjs': ['.tmp-resolution/ui.mjs', 'text/javascript'],
	'/graph.json': [process.argv[2] || 'scripts/fixtures/navigation-graph.json', 'application/json'],
};
const output = process.argv[3];
const compare = (a, b) => Math.max(...Object.keys(a).map(id => Math.hypot(
	a[id][0] - b[id][0], a[id][1] - b[id][1],
)));

try {
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
	const errors = [];
	page.on('pageerror', error => errors.push(error.message));
	await page.route(`${origin}/**`, async route => {
		const asset = assets[new URL(route.request().url()).pathname];
		if (!asset) { await route.fulfill({ status: 404 }); return; }
		await route.fulfill({ body: await readFile(asset[0]), contentType: asset[1] });
	});
	await page.addInitScript(() => {
		const pending = new Map();
		let time = 1000;
		let nextId = 0;
		Object.defineProperty(performance, 'now', { value: () => time });
		window.requestAnimationFrame = callback => {
			const id = ++nextId;
			pending.set(id, callback);
			return id;
		};
		window.cancelAnimationFrame = id => pending.delete(id);
		window.stepSphereFrames = deltas => {
			for (const delta of deltas) {
				time += delta;
				const frames = [...pending.keys()];
				for (const frame of frames) {
					const callback = pending.get(frame);
					if (!callback) continue;
					pending.delete(frame);
					callback(time);
				}
			}
		};
	});
	await page.goto(origin);
	const globe = page.locator('.rpg-sphere');
	const node = id => globe.locator(`button.rpg-sphere-node[data-id="${id}"]`);
	const button = name => page.getByRole('button', { name, exact: true });
	const mode = page.locator('.rpg-panel-mode-toggle');
	const path = () => page.evaluate(() => rpgTest.view.breadcrumb);
	const step = (...deltas) => page.evaluate(deltas => stepSphereFrames(deltas), deltas);
	const positions = () => globe.locator('button.rpg-sphere-node').evaluateAll(nodes => Object.fromEntries(nodes.map(node => [
		node.dataset.id, [parseFloat(node.style.left), parseFloat(node.style.top)],
	])));
	const screenshot = async name => {
		if (!output) return;
		await mkdir(output, { recursive: true });
		await page.screenshot({ path: join(output, name) });
	};
	await globe.waitFor();
	await step(16, 16);
	assert.equal(await mode.innerText(), 'Edit mode');
	for (const name of ['Incremental build', 'Full rebuild', 'Edit overrides', 'Sphere', '2D']) assert.equal(await button(name).count(), 0, `${name} is available in edit mode only`);
	await mode.click();
	assert.equal(await mode.innerText(), 'View mode');
	assert.equal(await button('Sphere').getAttribute('aria-pressed'), 'true');
	for (const name of ['Incremental build', 'Full rebuild', 'Edit overrides', '2D']) assert.equal(await button(name).count(), 1);
	for (const name of ['Zoom in', 'Zoom out', 'Start rotation', 'Pause rotation', 'Hide links', 'Show links', 'Explore children']) assert.equal(await button(name).count(), 0);
	assert.equal(await page.locator('.rpg-level-count').count(), 0);
	await mode.click();
	await step(16, 16);
	assert.deepEqual(await path(), []);
	assert.equal(await node('cv').count(), 1);
	assert.equal(await node('seg').count(), 0, 'descendants are hidden on the overview');
	const initial = await positions();
	assert.ok(Number.isFinite(initial.cv[0]), 'the sphere has projected its nodes');
	await step(15000);
	assert.equal(compare(initial, await positions()), 0, 'a fresh sphere is still at the quarter-minute mark');
	await step(45000);
	assert.equal(compare(initial, await positions()), 0, 'a fresh sphere stays still for the first minute');
	await screenshot('sphere-overview.png');
	const box = await globe.boundingBox();
	const x = box.x + box.width / 2;
	const y = box.y + box.height / 2;
	// CV crosses the meridian at about 54 px. The label must track its dot through
	// repeated crossings, including small changes of direction around the centre.
	await page.evaluate(() => document.fonts.ready);
	await step(180);
	const relativeLabel = () => node('cv').evaluate(el => {
		const label = el.querySelector('.rpg-sphere-label');
		const text = label.getBoundingClientRect();
		const dot = el.querySelector('.rpg-sphere-dot').getBoundingClientRect();
		return {
			visible: getComputedStyle(label).visibility === 'visible' && text.width > 0,
			x: text.left + text.width / 2 - dot.left - dot.width / 2,
			y: text.top + text.height / 2 - dot.top - dot.height / 2,
			dot: dot.left + dot.width / 2,
		};
	});
	const anchor = await relativeLabel();
	assert.ok(anchor.visible && anchor.dot < x);
	await page.mouse.move(x, y);
	await page.mouse.down();
	for (const dx of [12, 30, 46, 52, 55, 64, 72, 56, 52, 48, 55, 62, 74]) {
		await page.mouse.move(x + dx, y);
		await step(16);
		const next = await relativeLabel();
		assert.ok(next.visible && Math.hypot(anchor.x - next.x, anchor.y - next.y) < 1, 'CV stays anchored while dragging');
	}
	assert.ok((await relativeLabel()).dot > x, 'the node actually crossed the centre');
	await page.mouse.move(x + 98, y + 39, { steps: 8 });
	await page.mouse.up();
	await step(16);
	assert.ok(compare(initial, await positions()) > 25, 'pointer drag rotates the sphere');
	assert.deepEqual(await path(), [], 'dragging does not activate a topic');
	await step(...Array.from({ length: 46 }, () => 16)); // Allow the flick to decelerate before measuring zoom.
	const beforeZoom = await positions();
	await page.mouse.wheel(0, -240);
	await step(...Array.from({ length: 22 }, () => 16));
	assert.equal(compare(beforeZoom, await positions()), 0, 'plain wheel leaves sphere zoom unchanged');
	await page.keyboard.down('Control');
	await page.mouse.wheel(0, -240);
	await page.keyboard.up('Control');
	await step(...Array.from({ length: 22 }, () => 16));
	assert.ok(compare(beforeZoom, await positions()) > 15, 'Ctrl+wheel zooms the sphere');
	await button('Reset view').click();
	await step(16, 700, ...Array.from({ length: 22 }, () => 16));
	assert.ok(compare(initial, await positions()) < 2, 'reset restores the overview camera');
	await node('cv').click();
	await step(16, 750);
	assert.deepEqual(await path(), ['cv']);
	assert.equal(await node('dl').count(), 0);
	assert.equal(await node('seg').count(), 1);
	assert.equal(await node('unet').count(), 0);
	const disclosures = page.locator('.rpg-tech-disclosure');
	assert.equal(await disclosures.count(), 0, 'branch names only in view mode');
	assert.equal(await page.locator('.rpg-tech-detail .rpg-topic-summary').count(), 0);
	await mode.click();
	await step(16, 750);
	assert.deepEqual(await disclosures.locator('summary').allTextContents(), ['Topic details', 'Outgoing', 'Incoming', 'Evidence trail']);
	assert.equal(await page.locator('.rpg-tech-disclosure[open]').count(), 0);
	await disclosures.locator('summary').filter({ hasText: 'Incoming' }).click();
	assert.equal(await page.locator('.rpg-tech-disclosure[open]').count(), 1);
	await mode.click();
	await step(16, 750);
	await screenshot('sphere-computer-vision.png');
	await node('seg').click();
	await step(16, 750);
	assert.deepEqual(await path(), ['cv', 'seg']);
	await node('semantic').click();
	await step(16, 750);
	const title = page.locator('.is-atlas .rpg-tech-detail h3');
	const index = page.locator('.is-atlas .rpg-topic-index');
	assert.ok((await title.boundingBox()).y < (await index.boundingBox()).y, 'the title precedes the items');
	assert.equal(await page.locator('.is-atlas .rpg-detail-eyebrow').count(), 0);
	assert.equal(await page.locator('.is-atlas .rpg-tech-detail').evaluate(el => getComputedStyle(el).overflowY), 'visible');
	const ancestors = page.locator('.rpg-atlas-ancestors');
	assert.equal(await ancestors.isVisible(), false);
	await button('Show ancestors').click();
	assert.equal(await ancestors.isVisible(), true);
	await page.keyboard.press('Escape');
	assert.equal(await ancestors.isVisible(), false);
	await node('unet').click();
	await step(16);
	assert.deepEqual(await path(), ['cv', 'seg', 'semantic']);
	assert.equal(await page.locator('.rpg-tech-detail h3').innerText(), 'U-Net');
	assert.equal(await page.locator('.rpg-tech-detail :is(.rpg-topic-summary,.rpg-detail-facts,.rpg-score-value)').count(), 0);
	await button('Back').click();
	await step(16, 750);
	assert.deepEqual(await path(), ['cv', 'seg', 'semantic'], 'a leaf first returns to its own index');
	await page.locator('.rpg-topic-index [data-topic="unet"]').waitFor();
	await button('Back').click();
	await step(16, 750);
	assert.deepEqual(await path(), ['cv', 'seg']);
	await page.locator('.rpg-topic-index [data-topic="semantic"]').waitFor();
	await button('All technologies').click();
	await step(16, 750);
	const search = page.getByRole('searchbox');
	await search.fill('U-Net');
	await search.press('Enter');
	await step(16, 750);
	assert.equal(await page.locator('.rpg-tech-detail h3').innerText(), 'U-Net');
	const filter = page.getByRole('combobox', { name: 'Filter by technology type' });
	await filter.selectOption('domain');
	await step(16);
	assert.equal(await node('unet').count(), 0);
	await button('All technologies').click();
	await filter.selectOption('overview');
	await step(16, 750);
	const beforeHide = await positions();
	await page.evaluate(() => rpgTest.view.setPage('equipment'));
	await globe.waitFor({ state: 'hidden' });
	await step(10000, 10000);
	assert.equal(compare(beforeHide, await positions()), 0, 'hidden module stays still');
	await page.evaluate(() => rpgTest.view.setPage('technologies'));
	await globe.waitFor();
	await step(16, 16);
	assert.equal(compare(beforeHide, await positions()), 0, 'returning preserves the camera');
	await mode.click();
	await button('2D').click();
	assert.equal(await button('2D').getAttribute('aria-pressed'), 'true');
	await page.locator('.rpg-tech-node[data-id="cv"]').waitFor();
	const flat = page.locator('.rpg-dag-canvas');
	await flat.hover();
	const scale = () => page.evaluate(() => rpgTest.view.scale);
	const beforeFlatZoom = await scale();
	await page.mouse.wheel(0, 100);
	assert.equal(await scale(), beforeFlatZoom);
	await page.keyboard.down('Control');
	await page.mouse.wheel(0, 100);
	await page.keyboard.up('Control');
	assert.ok(await scale() < beforeFlatZoom, 'Ctrl+wheel zooms the flat map');
	await mode.click();
	assert.equal(await button('2D').count(), 0);
	await page.evaluate(() => rpgTest.reopen());
	await page.locator('.rpg-tech-node[data-id="cv"]').waitFor();
	assert.equal(await globe.count(), 0, '2D mode survives reopen');
	await mode.click();
	await button('Sphere').click();
	await globe.waitFor();
	await page.evaluate(async () => {
		await rpgTest.close();
		const key = 'rpg-panel-view-state';
		const state = JSON.parse(localStorage.getItem(key));
		state.technology.sphereAutoRotate = true;
		state.technology.sphereSpinning = true;
		state.technology.sphereLinksVisible = false;
		state.technology.typeFilter = 'domain';
		localStorage.setItem(key, JSON.stringify(state));
	});
	await page.reload();
	await globe.waitFor();
	assert.equal(await button('Start rotation').count(), 0);
	assert.equal(await filter.inputValue(), 'domain', 'other saved preferences survive the rotation migration');
	await step(16, 16);
	const migrated = await positions();
	await step(15000);
	assert.equal(compare(migrated, await positions()), 0, 'legacy opt-in opens a still sphere');
	assert.deepEqual(errors, []);
	console.log('PASS view/edit tools, collapsible evidence, still sphere, Ctrl+wheel in both maps, hierarchy, search/filter, and view persistence');
} finally {
	await browser.close();
}
