// Run after node scripts/build-preview.mjs. Optional argument: screenshot directory.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const output = process.argv[2];
const origin = 'http://127.0.0.1:8765';
const assets = {
	'/': ['scripts/graph-preview.html', 'text/html'],
	'/styles.css': ['styles.css', 'text/css'],
	'/ui.mjs': ['.tmp-resolution/ui.mjs', 'text/javascript'],
	'/graph.json': ['scripts/fixtures/navigation-graph.json', 'application/json'],
};
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_BROWSER });
try {
	const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Shanghai' });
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
	await page.clock.setFixedTime(new Date('2026-11-12T04:00:00Z'));
	await page.addInitScript(() => {
		window.wealthFixture = [2024, 2025, 2026].map(year => {
			const date = year + '-09-01';
			const finance = [{ type: 'expense', amount: 30, category: 'Food' }, { type: 'income', amount: 100, category: 'Test' }];
			return { path: 'RPG面板/daily_rec/' + year + '/09/' + date + '.json', raw: JSON.stringify({ schema_version: '1.2', date, finance }) };
		});
		addEventListener('DOMContentLoaded', () => document.body.classList.add('theme-light'), { once: true });
	});
	await page.goto(origin);
	const tab = id => page.locator('[data-panel-page="' + id + '"]');
	await tab('wealth').click();
	const nav = page.locator('.rpg-wealth-year-nav');
	const year = value => nav.locator('button[data-year="' + value + '"]');
	const checkYear = async value => {
		await year(value).and(page.locator('[aria-pressed="true"]')).waitFor();
		assert.deepEqual(await nav.locator('button[aria-pressed="true"]').allTextContents(), [String(value)]);
		const days = page.locator('.rpg-wealth-activity-grid [data-date]');
		assert.equal(await days.first().getAttribute('data-date'), value + '-01-01');
		assert.equal(await days.count(), value === 2024 ? 366 : 365);
	};
	const screenshot = async name => {
		if (!output) return;
		await mkdir(output, { recursive: true });
		await page.screenshot({ path: join(output, name + '.png') });
	};
	await checkYear(2026);
	await page.evaluate(() => document.fonts.ready);
	for (const narrow of [false, true]) {
		if (narrow) {
			await page.setViewportSize({ width: 650, height: 900 });
			await page.evaluate(() => document.body.classList.replace('theme-light', 'theme-dark'));
		}
		await nav.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
		await page.waitForTimeout(350);
		await year(2026).click();
		await year(2026).press(narrow ? 'ArrowRight' : 'ArrowDown');
		await checkYear(2025);
		await year(2026).click();
		await checkYear(2026);
		const start = await year(2026).boundingBox(), end = await year(2024).boundingBox();
		assert.equal(Math.abs(end.x - start.x) > Math.abs(end.y - start.y), narrow, 'year rail orientation');
		for (const cancel of [true, false]) {
			await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
			await page.mouse.down();
			await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 });
			await page.waitForFunction(() => {
				const rail = document.querySelector('.rpg-wealth-year-nav.is-held');
				const lens = rail?.querySelector('.rpg-nav-mark')?.getBoundingClientRect();
				const target = rail?.querySelector('[data-year="2024"]')?.getBoundingClientRect();
				return lens?.width && lens.height && Math.abs(lens.x + lens.width / 2 - target.x - target.width / 2) < target.width / 3 &&
					Math.abs(lens.y + lens.height / 2 - target.y - target.height / 2) < target.height / 3;
			});
			await checkYear(2026);
			if (cancel) await page.keyboard.press('Escape');
			else await screenshot(narrow ? 'year-horizontal' : 'year-vertical');
			await page.mouse.up();
			await checkYear(cancel ? 2026 : 2024);
		}
	}
	await page.setViewportSize({ width: 1440, height: 1000 });
	const trigger = name => page.getByRole('button', { name, exact: true });
	await trigger('Category month').press('ArrowUp');
	const oldest = page.getByRole('menuitemradio', { name: 'September 2024' });
	await oldest.waitFor();
	await page.waitForFunction(() => {
		const menu = document.querySelector('.rpg-wealth-menu[open] .rpg-wealth-menu-options');
		const lens = menu?.querySelector('.rpg-nav-mark')?.getBoundingClientRect();
		const row = menu?.querySelector('button:focus')?.getBoundingClientRect();
		return row && lens && row.bottom <= menu.getBoundingClientRect().bottom + 1 && Math.abs(row.y - lens.y) < 2;
	});
	await page.keyboard.press('Escape');
	assert.ok(await trigger('Category month').evaluate(el => el === document.activeElement));
	const picks = [['Savings month', 'September 2026'], ['Asset interval', 'Year'], ['Cash flow interval', 'Week'], ['Category month', 'September 2025']];
	for (const [label, name] of picks) {
		await trigger(label).click();
		const menu = page.getByRole('menu', { name: label, exact: true });
		await menu.locator('.rpg-nav-mark').waitFor();
		const option = menu.getByRole('menuitemradio', { name, exact: true });
		if (label === 'Asset interval') {
			await menu.getByRole('menuitemradio', { checked: true }).hover();
			await page.mouse.down();
			const target = await option.boundingBox();
			await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
			await option.and(menu.locator('button.is-preview')).waitFor();
			assert.equal(await option.getAttribute('aria-checked'), 'false');
			await screenshot('date-menu');
			await page.mouse.up();
		} else await option.click();
		await page.getByRole('menu').waitFor({ state: 'hidden' });
	}
	assert.ok(await page.locator('.rpg-wealth-category').count());
	await trigger('Category month').click();
	const selected = page.getByRole('menuitemradio', { checked: true });
	await page.waitForFunction(() => {
		const menu = document.querySelector('.rpg-wealth-menu[open] .rpg-wealth-menu-options');
		const row = menu?.querySelector('button[aria-checked="true"]')?.getBoundingClientRect();
		return row && row.top >= menu.getBoundingClientRect().top - 1 && row.bottom <= menu.getBoundingClientRect().bottom + 1;
	});
	assert.equal(await selected.innerText(), 'September 2025');
	await trigger('Category month').press('Escape');
	await tab('technologies').click();
	await tab('wealth').click();
	await checkYear(2024);
	for (const [label, name] of picks) assert.ok((await trigger(label).innerText()).startsWith(name), label);
	assert.deepEqual(errors, []);
	console.log('PASS Wealth date controls: vertical and horizontal drags, preview, Escape, keys, leap year, month and interval menus, page restoration');
} finally {
	await browser.close();
}
