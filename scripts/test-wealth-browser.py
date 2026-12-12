import argparse
import json
import math
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--browser', required=True)
parser.add_argument('--hover-only', action='store_true', help='Run just the Wealth calendar hover and keyboard checks.')
parser.add_argument('--records', help='Optional local record fixture folder; defaults to synthetic records, never a live vault.')
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
output = root.parent / 'validation'
if args.records:
    entries = [{'path': 'RPG面板/daily_rec/2026/09/' + file.name, 'raw': file.read_text(encoding='utf-8-sig')} for file in sorted(Path(args.records).glob('*.json'))]
else:
    samples = [
        ('2026-09-01', [{'type': 'income', 'amount': 100, 'category': 'Test'}, {'type': 'expense', 'amount': .1, 'category': 'Food'}, {'type': 'expense', 'amount': .2, 'category': 'Food'}]),
        ('2026-09-03', []),
        ('2026-09-19', [{'type': 'expense', 'amount': 19.5, 'category': 'Food'}]),
    ]
    entries = [{'path': f'RPG面板/daily_rec/2026/09/{day}.json', 'raw': json.dumps({'schema_version': '1.2', 'date': day, 'finance': finance})} for day, finance in samples]
expense = sum(round(t['amount'] * 100) for entry in entries for t in json.loads(entry['raw'])['finance'] if t['type'] == 'expense')
average = f'{((expense + 36) // 73) / 100:,.2f}'
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=args.browser)
    page = browser.new_page(viewport={'width': 1440, 'height': 1100}, timezone_id='Asia/Shanghai', reduced_motion='reduce')
    devtools = page.context.new_cdp_session(page)
    def document_wheel_listeners():
        document = devtools.send('Runtime.evaluate', {'expression': 'document'})['result']['objectId']
        listeners = devtools.send('DOMDebugger.getEventListeners', {'objectId': document})['listeners']
        devtools.send('Runtime.releaseObject', {'objectId': document})
        return sum(listener['type'] == 'wheel' for listener in listeners)
    page.add_init_script('''HTMLElement.prototype.onWindowMigrated=function(callback){
      const callbacks=this.__wealthMigrationCallbacks??=new Set(); callbacks.add(callback);
      return ()=>callbacks.delete(callback);
    };''')
    page.add_init_script("const NativeDate=Date; window.wealthClock='2026-11-12T04:00:00Z'; window.Date=class extends NativeDate {constructor(...args){super(...(args.length?args:[window.wealthClock]));} static now(){return new NativeDate(window.wealthClock).getTime();}};")
    errors = []
    remote_requests = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    routes = {'/': (root / 'scripts/graph-preview.html', 'text/html'), '/ui.mjs': (root / '.tmp-resolution/ui.mjs', 'text/javascript'), '/styles.css': (root / 'styles.css', 'text/css'), '/graph.json': (root / 'scripts/fixtures/navigation-graph.json', 'application/json')}
    def route(request):
        parsed = urlparse(request.request.url)
        if parsed.scheme in ['http', 'https'] and parsed.netloc != '127.0.0.1:8765':
            remote_requests.append(f'{parsed.scheme}://{parsed.netloc}{parsed.path}')
            request.abort(); return
        path = parsed.path
        if path == '/wealth-records.json': request.fulfill(body=json.dumps(entries), content_type='application/json'); return
        item = routes.get(path)
        if item: request.fulfill(body=item[0].read_bytes(), content_type=item[1])
        else: request.fulfill(status=404, body='')
    page.route('**/*', route)
    page.goto('http://127.0.0.1:8765'); page.wait_for_load_state('networkidle')
    idle_wheel_listeners = document_wheel_listeners()
    page.get_by_role('button', name='4 Wealth').click()
    cells = '.rpg-wealth-activity-grid [data-date]'
    page.locator(cells).first.wait_for()
    assert document_wheel_listeners() == idle_wheel_listeners + 2
    assert page.locator(cells).count() == 365
    assert page.get_by_role('group', name='Activity year', exact=True).get_by_role('button', name='2026', exact=True).get_attribute('aria-pressed') == 'true'
    assert page.get_by_role('button', name='Asset interval', exact=True).inner_text().startswith('Month')
    assert page.locator('[data-weekday="Monday"]').inner_text() == 'Mon'
    assert page.locator('[data-weekday="Wednesday"]').inner_text() == 'Wed'
    assert page.locator('[data-weekday="Friday"]').inner_text() == 'Fri'
    def weekday_alignment():
        for name, day in [('Monday', '2026-01-05'), ('Wednesday', '2026-01-07'), ('Friday', '2026-01-09')]:
            label = page.locator(f'[data-weekday="{name}"]').bounding_box()
            cell = page.locator(f'{cells}[data-date="{day}"]').bounding_box()
            assert abs(label['y'] + label['height'] / 2 - cell['y'] - cell['height'] / 2) <= 1, (name, label, cell)
    weekday_alignment()
    assert page.locator('.rpg-wealth-activity-grid .rpg-wealth-activity-padding').count() == 3
    assert page.get_by_role('button', name='Activity interval', exact=True).count() == 0
    assert page.get_by_label('Selected day', exact=True).count() == 0
    assert average in page.locator('.rpg-wealth-lifetime strong').inner_text()
    assert '73 calendar days' in page.locator('.rpg-wealth-lifetime').inner_text()
    journey = page.get_by_role('region', name='FIRE journey', exact=True)
    savings = page.get_by_role('region', name='Savings rate', exact=True)
    runway = page.get_by_role('region', name='Cash runway', exact=True)
    assert journey.count() == savings.count() == runway.count() == 1
    daily_minor = (expense + 36) // 73
    annual_minor = daily_minor * 356
    def money(minor):
        return f'CNY {minor / 100:,.2f}'
    assumptions = journey.locator('details.rpg-wealth-fire-assumptions')
    assert not assumptions.evaluate('el => el.open')
    assumptions.locator('summary').click()
    assert journey.locator('.rpg-wealth-fire-annual strong').is_visible()
    assert journey.locator('.rpg-wealth-fire-annual strong').inner_text() == money(annual_minor)
    assert '× 356 days' not in journey.inner_text()
    assert savings.locator('.rpg-wealth-fire-metric').inner_text() == '—'
    assert runway.locator('.rpg-wealth-fire-metric').inner_text() == '—'
    nets = {}
    for entry in entries:
        record = json.loads(entry['raw'])
        nets[record['date']] = sum(round(t['amount'] * 100) * (1 if t['type'] == 'income' else -1) for t in record['finance'])
    maximum = max(abs(net) for net in nets.values())
    for day, net in nets.items():
        cell = page.locator(f'{cells}[data-date="{day}"]')
        if net:
            assert cell.get_attribute('data-state') == ('positive' if net > 0 else 'negative')
            expected = 28 + 48 * math.log1p(abs(net) / 100) / math.log1p(maximum / 100)
            assert abs(float(cell.get_attribute('data-lightness')) - expected) < 1e-8
    def check_calendar_tone(cell, ink_percent):
        actual, expected = cell.evaluate('''(el, fraction) => {
            const ref = document.createElement('span');
            ref.style.backgroundColor = 'color-mix(in srgb, var(--ink) ' + fraction + '%, var(--paper))';
            el.append(ref);
            const colors = [el, ref].map(node => getComputedStyle(node).backgroundColor);
            ref.remove();
            return colors;
        }''', ink_percent)
        assert actual == expected and actual != 'rgba(0, 0, 0, 0)', (actual, expected)
        return actual
    for day in ['2026-11-12', '2026-12-31']:
        cell = page.locator(f'{cells}[data-date="{day}"]')
        assert cell.get_attribute('data-state') == 'missing'
        missing_tone = check_calendar_tone(cell, 7)
    past = page.locator(f'{cells}[data-date="2026-01-01"]')
    assert past.get_attribute('data-state') == 'past'
    assert check_calendar_tone(past, 20) != missing_tone
    tip = page.locator('.rpg-wealth-day-tooltip')
    def check_tip(cell, spent, earned, recorded, keyboard=False):
        if keyboard:
            cell.focus()
        else:
            cell.hover()
        tip.wait_for(state='visible', timeout=3000)
        lines = tip.inner_text().splitlines()
        assert cell.get_attribute('data-date') in lines
        assert f'Expenses {money(spent)}' in lines and f'Income {money(earned)}' in lines, lines
        assert ('No record' in lines) == (not recorded)
        assert cell.get_attribute('title') is None
        bounds = tip.bounding_box()
        assert bounds and bounds['x'] >= 0 and bounds['y'] >= 0
        assert bounds['x'] + bounds['width'] <= page.viewport_size['width']
        assert bounds['y'] + bounds['height'] <= page.viewport_size['height']
    record = json.loads(entries[0]['raw'])
    totals = {kind: sum(round(t['amount'] * 100) for t in record['finance'] if t['type'] == kind) for kind in ['expense', 'income']}
    check_tip(page.locator(f'{cells}[data-date="{record["date"]}"]'), totals['expense'], totals['income'], True)
    check_tip(past, 0, 0, False)
    page.locator('[data-weekday="Monday"]').hover()
    tip.wait_for(state='hidden')
    check_tip(past, 0, 0, False, keyboard=True)
    page.keyboard.press('Escape')
    tip.wait_for(state='hidden')
    print('PASS Wealth day tooltip: hover shows separate expenses and income, zero for missing days, leave hides, focus and Escape work.', flush=True)
    if args.hover_only:
        assert not errors and not remote_requests, (errors, remote_requests)
        browser.close()
        raise SystemExit(0)
    assert past.evaluate('el=>getComputedStyle(el).cursor') == 'default'
    def choose(label, value):
        if label == 'Activity year':
            page.get_by_role('group', name=label, exact=True).get_by_role('button', name=value, exact=True).click()
            return
        page.get_by_role('button', name=label, exact=True).click()
        page.get_by_role('menuitemradio', name=value, exact=True).click()
    choose('Category month', 'September 2026')
    assert page.locator('.rpg-wealth-category').count() > 0
    assert page.locator('.rpg-wealth-flow svg path.income').evaluate('el=>getComputedStyle(el).stroke') == page.locator('.rpg-wealth-income').evaluate('el=>getComputedStyle(el).color')
    assert ' C' in page.locator('.rpg-wealth-flow svg path.expense').get_attribute('d')
    assert page.locator('.rpg-wealth-flow circle').count() == 60
    assert page.locator('.rpg-wealth-flow circle').evaluate_all("els=>els.every(el=>el.getAttribute('aria-label').endsWith('CNY 0.00'))")
    # Persisted choices survive a fresh plugin/view instance and a full page reload.
    choose('Asset interval', 'Year'); choose('Cash flow interval', 'Week')
    page.reload(); page.wait_for_load_state('networkidle')
    page.get_by_role('button', name='4 Wealth').click()
    page.locator(cells).first.wait_for()
    assert page.get_by_role('button', name='Asset interval', exact=True).inner_text().startswith('Year')
    assert page.get_by_role('button', name='Cash flow interval', exact=True).inner_text().startswith('Week')
    assert page.get_by_role('button', name='Category month', exact=True).inner_text().startswith('September 2026')
    choose('Asset interval', 'Month'); choose('Cash flow interval', 'Day')
    page.evaluate('window.wealthFailSave=true'); choose('Asset interval', 'Week')
    page.locator('.rpg-wealth-status').filter(has_text='Could not save view preferences').wait_for()
    assert page.evaluate("JSON.parse(localStorage.getItem('rpg-wealth-settings')).wealthViewState.assetInterval") == 'month'
    page.evaluate('window.wealthFailSave=false'); choose('Asset interval', 'Month')
    page.wait_for_function("document.querySelector('.rpg-wealth-status').textContent === ''")
    page.get_by_role('button', name='Detail', exact=True).click()
    assert document_wheel_listeners() == idle_wheel_listeners
    assert page.get_by_role('heading', name='Wealth detail', exact=True).count() == 1
    for selector in ['.rpg-wealth-activity', '.rpg-wealth-assets', '.rpg-wealth-flow', '.rpg-wealth-categories']: assert page.locator(selector).count() == 0
    assert page.get_by_role('button', name='Detail', exact=True).count() == 0
    assert page.get_by_label('Selected day', exact=True).input_value() == '2026-09-19'
    page.get_by_label('Selected day', exact=True).fill('2026-10-01')
    assert page.locator('.rpg-wealth-daily strong').all_text_contents() == ['CNY 0.00'] * 3
    page.get_by_label('Selected day', exact=True).fill('2026-09-19')
    page.locator('.rpg-panel-mode-toggle').get_by_text('Edit mode', exact=True).click()
    page.get_by_text('Data source & opening balance', exact=True).click()
    page.get_by_label('Baseline date', exact=True).fill('2026-09-01')
    page.get_by_label('Opening balance (CNY)', exact=True).fill('10000')
    page.get_by_role('button', name='Save wealth settings', exact=True).click()
    page.get_by_role('button', name='Back to wealth', exact=True).click()
    page.locator('.rpg-wealth-balance').filter(has_text='CNY').wait_for()
    # FIRE uses the existing balance and the displayed rounded average, not a parallel ledger.
    initial_income = sum(round(t['amount'] * 100) for entry in entries for t in json.loads(entry['raw'])['finance'] if t['type'] == 'income')
    account_minor = 1000000 + initial_income - expense
    assert journey.locator('.rpg-wealth-fire-amounts strong').all_text_contents() == [money(account_minor), money(math.floor(annual_minor / .035 + .5))]
    assert page.get_by_label('FIRE target progress', exact=True).evaluate('el=>el.value') == min(100, max(0, account_minor / math.floor(annual_minor / .035 + .5) * 100))
    expected_monthly = math.floor(annual_minor / 12 + .5)
    if expected_monthly:
        actual_runway = float(runway.locator('.rpg-wealth-fire-metric').inner_text().split()[0].replace(',', ''))
        assert abs(actual_runway - max(account_minor, 0) / expected_monthly) <= .051

    page.get_by_role('button', name='Detail', exact=True).click()
    fire_settings = page.locator('[data-wealth-section="fireSettings"]')
    if not fire_settings.evaluate('el=>el.open'):
        page.get_by_text('FIRE plan settings', exact=True).click()
    fire_assets = page.get_by_label('Net FIRE assets (CNY)', exact=True)
    fire_cash = page.get_by_label('Cash reserve (CNY)', exact=True)
    fire_essentials = page.get_by_label('Monthly essentials (CNY)', exact=True)
    fire_submit = page.get_by_role('button', name='Save FIRE settings', exact=True)
    prior_fire = page.evaluate("JSON.parse(localStorage.getItem('rpg-wealth-settings')).wealthFireSettings??null")
    fire_assets.fill('5000.25'); fire_cash.fill('-1'); fire_essentials.fill('300')
    fire_submit.click()
    fire_settings.get_by_role('status').filter(has_text='Amounts must be non-negative').wait_for()
    assert fire_cash.input_value() == '-1'
    assert page.evaluate("JSON.parse(localStorage.getItem('rpg-wealth-settings')).wealthFireSettings??null") == prior_fire
    fire_cash.fill('900'); choose('Plan withdrawal assumption', '4%')
    page.evaluate('window.wealthFailSave=true')
    fire_submit.click()
    fire_settings.get_by_role('status').filter(has_text='Simulated settings failure').wait_for()
    assert fire_assets.input_value() == '5000.25' and fire_cash.input_value() == '900'
    assert fire_submit.is_enabled()
    assert page.evaluate("JSON.parse(localStorage.getItem('rpg-wealth-settings')).wealthFireSettings??null") == prior_fire
    page.evaluate('window.wealthFailSave=false')
    fire_submit.click()
    fire_settings.get_by_role('status').filter(has_text='FIRE plan saved.').wait_for()
    page.get_by_role('button', name='Back to wealth', exact=True).click()
    assert runway.locator('.rpg-wealth-fire-metric').inner_text() == '3 months'
    assert journey.locator('.rpg-wealth-fire-amounts strong').all_text_contents() == [money(500025), money(math.floor(annual_minor / .04 + .5))]
    page.locator('.rpg-wealth-assets svg').evaluate('el=>window.fireStableSvg=el')
    choose('Withdrawal assumption', '3%')
    page.wait_for_function("JSON.parse(localStorage.getItem('rpg-wealth-settings')).wealthFireSettings.withdrawalRate===3")
    assert journey.locator('.rpg-wealth-fire-amounts strong').last.inner_text() == money(math.floor(annual_minor / .03 + .5))
    assert page.evaluate('window.fireStableSvg===document.querySelector(".rpg-wealth-assets svg")')
    page.evaluate('window.wealthFailSave=true'); choose('Withdrawal assumption', '3.5%')
    page.locator('.rpg-wealth-status').filter(has_text='Could not save FIRE settings.').wait_for()
    assert page.get_by_role('button', name='Withdrawal assumption', exact=True).inner_text().startswith('3%')
    assert page.evaluate("JSON.parse(localStorage.getItem('rpg-wealth-settings')).wealthFireSettings.withdrawalRate") == 3
    page.evaluate('window.wealthFailSave=false'); choose('Withdrawal assumption', '4%')
    page.wait_for_function("document.querySelector('.rpg-wealth-status').textContent === ''")
    choose('Savings month', 'September 2026')
    expected_savings = round((initial_income - expense) / initial_income * 100, 1) if initial_income else None
    displayed_savings = savings.locator('.rpg-wealth-fire-metric').inner_text()
    assert displayed_savings == '—' if expected_savings is None else math.isclose(float(displayed_savings.rstrip('%').replace(',', '')), expected_savings, abs_tol=.051)
    page.evaluate('rpgTest.view.flushViewState()')
    page.reload(); page.wait_for_load_state('networkidle')
    page.get_by_role('button', name='4 Wealth').click()
    journey.wait_for()
    assert runway.locator('.rpg-wealth-fire-metric').inner_text() == '3 months'
    assert page.get_by_role('button', name='Savings month', exact=True).inner_text().startswith('September 2026')
    assert page.get_by_role('button', name='Withdrawal assumption', exact=True).inner_text().startswith('4%')
    page.get_by_role('button', name='Detail', exact=True).click()
    if not fire_settings.evaluate('el=>el.open'):
        page.get_by_text('FIRE plan settings', exact=True).click()
    assert fire_assets.input_value() == '5000.25' and fire_cash.input_value() == '900' and fire_essentials.input_value() == '300'
    # Explicit zero values persist; clearing fields returns to automatic account-based data.
    fire_assets.fill('-1'); fire_cash.fill('0'); fire_essentials.fill('0'); fire_submit.click()
    fire_settings.get_by_role('status').filter(has_text='FIRE plan saved.').wait_for()
    page.get_by_role('button', name='Back to wealth', exact=True).click()
    assert journey.locator('.rpg-wealth-fire-percent').inner_text().startswith('-')
    assert page.get_by_label('FIRE target progress', exact=True).evaluate('el=>el.value') == 0
    assert runway.locator('.rpg-wealth-fire-metric').inner_text() == '—'
    zero_settings = page.evaluate("JSON.parse(localStorage.getItem('rpg-wealth-settings')).wealthFireSettings")
    assert zero_settings['cashReserve'] == zero_settings['essentialMonthly'] == '0'
    page.get_by_role('button', name='Detail', exact=True).click()
    if not fire_settings.evaluate('el=>el.open'):
        page.get_by_text('FIRE plan settings', exact=True).click()
    fire_assets.fill(''); fire_cash.fill(''); fire_essentials.fill(''); choose('Plan withdrawal assumption', '3.5%'); fire_submit.click()
    fire_settings.get_by_role('status').filter(has_text='FIRE plan saved.').wait_for()
    page.get_by_role('button', name='Back to wealth', exact=True).click()
    choose('Savings month', 'November 2026')
    assert journey.locator('.rpg-wealth-fire-amounts strong').first.inner_text() == money(account_minor)
    page.evaluate("window.wealthClock='2026-11-13T04:00:00Z';wealthNotify()")
    page.wait_for_function("document.querySelector('.rpg-wealth-lifetime small').textContent.includes('74 calendar days')")
    assert journey.locator('.rpg-wealth-fire-annual strong').inner_text() == money(math.floor(expense / 74 + .5) * 356)
    page.evaluate("window.wealthClock='2026-11-12T04:00:00Z';wealthNotify()")
    page.wait_for_function("document.querySelector('.rpg-wealth-lifetime small').textContent.includes('73 calendar days')")
    assert journey.locator('.rpg-wealth-fire-annual strong').inner_text() == money(annual_minor)
    assert not remote_requests, remote_requests
    assert page.evaluate('(window.mainlineCalls??0)===0')
    print('PASS FIRE three cards, displayed daily average × 356, account defaults, manual/zero/cleared overrides, invalid save, failed write retry, rate/month changes, reload and date refresh; zero AI', flush=True)
    assert document_wheel_listeners() == idle_wheel_listeners + 2
    assert page.get_by_label('Selected day', exact=True).count() == 0
    assert '30 months' in page.locator('[aria-label="Assets range"]').inner_text()
    page.screenshot(path=str(output / 'wealth-desktop.png'), full_page=True)
    page.set_viewport_size({'width': 390, 'height': 844})
    weekday_alignment()
    page.screenshot(path=str(output / 'wealth-mobile.png'), full_page=True)
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    assert page.get_by_role('group', name='Activity year').get_by_role('button').count() == 1
    # Dense multi-year history verifies equal time slots and real pointer interactions.
    history = []
    cursor, end = date(2024, 9, 1), date(2026, 11, 12)
    index = 0
    while cursor <= end:
        day = cursor.isoformat()
        finance = [{'type': 'expense', 'amount': 1 + index % 50, 'category': 'Test'}]
        if index % 9 == 0: finance.append({'type': 'income', 'amount': 100, 'category': 'Test'})
        history.append({'path': f'RPG面板/daily_rec/{cursor.year}/{cursor.month:02}/{day}.json', 'raw': json.dumps({'schema_version': '1.2', 'date': day, 'finance': finance})})
        cursor += timedelta(days=1); index += 1
    note = '# Account balance\n\n## Current balance\n- Balance: **200 CNY**\n- Updated: 2026-09-19 12:04 (GMT+8)\n\n## Expected income\n- Scholarship: 12000 CNY'
    history.append({'path': 'RPG面板/daily_rec/Account balance.md', 'raw': note})
    page.evaluate('(entries)=>{window.wealthFixture=entries;wealthNotify();}', history)
    page.wait_for_function("document.querySelector('[data-date=\"2026-11-12\"]').dataset.state !== 'missing'")
    choose('Activity year', '2024')
    assert page.locator(cells).count() == 366
    assert page.get_by_role('group', name='Activity year').get_by_role('button').all_text_contents() == ['2026', '2025', '2024']
    assert page.locator('.rpg-wealth-activity-padding').count() == 0
    assert page.evaluate("JSON.parse(localStorage.getItem('rpg-wealth-settings')).wealthViewState.activityYear") == '2024'
    assert page.locator(f'{cells}[data-date="2024-01-01"]').get_attribute('data-state') == 'past'
    assert page.locator(f'{cells}[data-date="2024-09-01"]').get_attribute('data-state') == 'positive'
    page.evaluate('()=>rpgTest.reopen()')
    page.get_by_role('button', name='4 Wealth').click()
    page.locator(cells).first.wait_for()
    assert page.locator(cells).count() == 366
    assert page.get_by_role('group', name='Activity year').get_by_role('button', name='2024', exact=True).get_attribute('aria-pressed') == 'true'
    choose('Activity year', '2025'); assert page.locator(cells).count() == 365
    choose('Activity year', '2026')
    page.set_viewport_size({'width': 1440, 'height': 900})
    weekday_alignment()
    page.locator('.rpg-wealth-activity').screenshot(path=str(output / 'wealth-calendar-years.png'))
    def state(panel):
        return page.locator(panel + ' .rpg-wealth-time-chart').evaluate('el=>({...el.dataset})')
    def wait_frame():
        page.evaluate('()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
    def selected(svg):
        return svg.evaluate('el=>el.contains(document.activeElement)')
    def page_scrolls_over(svg, chart_state):
        svg.hover()
        before = page.evaluate('scrollY')
        page.mouse.wheel(0, -120)
        page.wait_for_function('(before)=>Math.abs(scrollY-before)>20', arg=before)
        wait_frame()
        assert state('.rpg-wealth-assets') == chart_state['assets']
        assert state('.rpg-wealth-flow') == chart_state['flow']
        assert not selected(svg)
    for panel, label, multiplier in [('.rpg-wealth-assets', 'Asset interval', 1), ('.rpg-wealth-flow', 'Cash flow interval', 2)]:
        # Keep a reference to the original chart and the other chart. No page refresh.
        page.locator(panel).evaluate("el=>{window.scrollTo(0,scrollY+el.getBoundingClientRect().top-100);window.stablePanel=el;window.stableSvg=el.querySelector('svg');}")
        scroll = page.evaluate('scrollY')
        top = page.locator(panel).bounding_box()['y']
        for unit, samples in [('Month', 27), ('Year', 3), ('Week', 30), ('Day', 30)]:
            choose(label, unit); wait_frame()
            assert state(panel)['periods'] == '30'
            assert page.locator(panel + ' circle').count() == (samples if multiplier == 1 else 30) * multiplier
            assert abs(page.evaluate('scrollY') - scroll) <= 1
            assert abs(page.locator(panel).bounding_box()['y'] - top) <= 1
            assert page.locator(panel).evaluate('el=>el===window.stablePanel&&el.querySelector("svg")===window.stableSvg')
        svg = page.locator(panel + ' svg')
        box = svg.bounding_box()
        x, y = box['x'] + box['width'] * .65, box['y'] + 110
        original = state(panel)
        other_panel = '.rpg-wealth-flow' if multiplier == 1 else '.rpg-wealth-assets'
        other_state = state(other_panel)
        original_path = page.locator(panel + ' path').first.get_attribute('d')
        # Hovering a chart leaves the ordinary page-scroll gesture available.
        assert not selected(svg)
        page_scrolls_over(svg, {'assets': state('.rpg-wealth-assets'), 'flow': state('.rpg-wealth-flow')})
        page.evaluate('(top)=>scrollTo(0,top)', scroll)
        wait_frame()
        page.mouse.click(x, y)
        assert selected(svg)
        page.mouse.wheel(0, -120); wait_frame()
        assert int(state(panel)['periods']) < 30
        assert page.locator(panel + ' path').first.get_attribute('d') != original_path
        assert state(other_panel) == other_state
        assert abs(page.evaluate('scrollY') - scroll) <= 1
        assert selected(svg)
        # Clicking a data point remains selected through repeated SVG redraws.
        svg.locator('circle').nth(5).click()
        assert selected(svg)
        before_periods = int(state(panel)['periods'])
        page.mouse.wheel(0, -120); wait_frame()
        assert int(state(panel)['periods']) < before_periods
        assert selected(svg)
        page.mouse.wheel(0, -120); wait_frame()
        assert selected(svg)
        # Small trackpad deltas accumulate and fast event bursts keep their effect.
        svg.evaluate("el=>{for(let i=0;i<20;i++)el.dispatchEvent(new WheelEvent('wheel',{deltaY:-1,clientX:el.getBoundingClientRect().left+el.clientWidth*.65,cancelable:true,bubbles:true}));}")
        wait_frame(); assert int(state(panel)['periods']) < 24
        before = state(panel)['end']
        page.mouse.move(x, y); page.mouse.down(); page.mouse.move(x + 150, y, steps=8); page.mouse.up(); wait_frame()
        assert state(panel)['end'] < before
        assert abs(page.evaluate('scrollY') - scroll) <= 1
        assert not svg.evaluate("el=>el.classList.contains('is-dragging')")
        # Wheel zoom at the middle of a historical window anchors the same date.
        prior = state(panel)
        page.mouse.wheel(0, -120); wait_frame()
        after = state(panel)
        fraction = svg.evaluate('(el,x)=>{const box=el.getBoundingClientRect(),w=el.viewBox.baseVal.width;return ((x-box.left)/box.width*w-85)/(w-125)}', x+150)
        anchor_before = date.fromisoformat(prior['start']) + timedelta(days=round((int(prior['periods'])-1)*fraction))
        anchor_after = date.fromisoformat(after['start']) + timedelta(days=round((int(after['periods'])-1)*fraction))
        assert abs((anchor_before-anchor_after).days) <= 1
        page.get_by_role('button', name='Reset ' + ('assets range' if multiplier == 1 else 'cash flow range')).click(); wait_frame()
        assert state(panel)['periods'] == '30' and state(panel)['end'] == original['end']
        svg.focus(); page.keyboard.press('+'); wait_frame(); assert int(state(panel)['periods']) < 30
        page.keyboard.press('0'); wait_frame(); assert state(panel)['periods'] == '30'
        # Wheel delta modes and hard limits preserve finite paths and fixed page height.
        svg.evaluate("el=>el.dispatchEvent(new WheelEvent('wheel',{deltaY:-3,deltaMode:1,clientX:el.getBoundingClientRect().left+el.clientWidth*.5,cancelable:true,bubbles:true}))")
        wait_frame(); assert int(state(panel)['periods']) < 30
        page.keyboard.press('0'); wait_frame()
        svg.evaluate("el=>{for(let i=0;i<20;i++)el.dispatchEvent(new WheelEvent('wheel',{deltaY:300,clientX:el.getBoundingClientRect().left+el.clientWidth*.5,cancelable:true,bubbles:true}));}")
        wait_frame(); assert state(panel)['periods'] == '803'
        assert state(panel)['start'] == '2024-09-01'
        svg.evaluate("el=>{for(let i=0;i<30;i++)el.dispatchEvent(new WheelEvent('wheel',{deltaY:-300,clientX:el.getBoundingClientRect().left+el.clientWidth*.5,cancelable:true,bubbles:true}));}")
        wait_frame(); assert state(panel)['periods'] == '5'
        assert page.locator(panel + ' path').evaluate_all("els=>els.every(el=>!(/NaN|Infinity/.test(el.getAttribute('d'))))")
        assert abs(page.evaluate('scrollY') - scroll) <= 1
        svg.focus(); page.keyboard.press('0'); wait_frame()
        page.mouse.move(x, y)
        assert page.locator(panel + ' .rpg-wealth-crosshair').get_attribute('visibility') == 'visible'
        page.keyboard.press('Escape')
        assert not selected(svg)
        page_scrolls_over(svg, {'assets': state('.rpg-wealth-assets'), 'flow': state('.rpg-wealth-flow')})
    # Selection follows clicks, including after moving the pointer to the other chart.
    assets = page.locator('.rpg-wealth-assets svg')
    flow = page.locator('.rpg-wealth-flow svg')
    assets.click()
    assert selected(assets) and not selected(flow)
    flow_state = state('.rpg-wealth-flow')
    previous_periods = int(state('.rpg-wealth-assets')['periods'])
    page.locator('.rpg-wealth-flow h3').hover()
    scroll = page.evaluate('scrollY')
    page.mouse.wheel(0, -120); wait_frame()
    assert int(state('.rpg-wealth-assets')['periods']) < previous_periods
    assert state('.rpg-wealth-flow') == flow_state
    assert abs(page.evaluate('scrollY') - scroll) <= 1
    flow.hover()
    scroll = page.evaluate('scrollY')
    previous_periods = int(state('.rpg-wealth-assets')['periods'])
    page.mouse.wheel(0, -120); wait_frame()
    assert int(state('.rpg-wealth-assets')['periods']) < previous_periods
    assert state('.rpg-wealth-flow') == flow_state
    assert abs(page.evaluate('scrollY') - scroll) <= 1
    assert selected(assets) and not selected(flow)
    flow.click()
    assert selected(flow) and not selected(assets)
    assets_state = state('.rpg-wealth-assets')
    previous_periods = int(state('.rpg-wealth-flow')['periods'])
    page.mouse.wheel(0, -120); wait_frame()
    assert int(state('.rpg-wealth-flow')['periods']) < previous_periods
    assert state('.rpg-wealth-assets') == assets_state
    # Clicking ordinary heading text relinquishes selection and restores scrolling.
    page.locator('.rpg-wealth-flow h3').click()
    assert not selected(flow) and not selected(assets)
    page_scrolls_over(flow, {'assets': state('.rpg-wealth-assets'), 'flow': state('.rpg-wealth-flow')})
    flow.click()
    assert selected(flow)
    choose('Cash flow interval', 'Month'); wait_frame()
    assert not selected(flow)
    page_scrolls_over(flow, {'assets': state('.rpg-wealth-assets'), 'flow': state('.rpg-wealth-flow')})
    assert document_wheel_listeners() == idle_wheel_listeners + 2
    # Automatic source refresh replaces the SVG while retaining the selected chart.
    for panel in ['.rpg-wealth-assets', '.rpg-wealth-flow']:
        svg = page.locator(panel + ' svg')
        svg.click()
        assert selected(svg)
        original_svg = svg.element_handle()
        original_state = state(panel)
        scroll = page.evaluate('scrollY')
        page.evaluate('wealthNotify()')
        page.wait_for_function('(old)=>!old.isConnected', arg=original_svg)
        assert selected(svg)
        assert state(panel) == original_state
        assert abs(page.evaluate('scrollY') - scroll) <= 1
        assert document_wheel_listeners() == idle_wheel_listeners + 2
        page.mouse.wheel(0, -120); wait_frame()
        assert int(state(panel)['periods']) < int(original_state['periods'])
        assert selected(svg)
        assert abs(page.evaluate('scrollY') - scroll) <= 1
        page.keyboard.press('Escape')
        assert not selected(svg)
    # Simulate Obsidian moving a live chart into another same-origin window.
    page.evaluate('''() => {
      const host=document.querySelector('.rpg-wealth-assets .rpg-wealth-time-chart');
      const svg=host.querySelector('svg'), marker=document.createComment('chart migration origin');
      const frame=document.createElement('iframe'); frame.id='wealth-chart-migration-fixture';
      frame.style.cssText='position:fixed;left:40px;top:40px;width:1100px;height:500px;background:#102030;z-index:99999';
      document.body.append(frame);
      window.chartMigrationFixture={host,svg,marker,frame,hostStyle:host.style.cssText,svgStyle:svg.style.cssText};
      host.replaceWith(marker); frame.contentDocument.body.append(frame.contentDocument.adoptNode(host));
      host.style.width='900px'; svg.style.cssText='display:block;width:900px;height:240px';
      const outside=frame.contentDocument.createElement('p'); outside.id='outside-migrated-chart'; outside.textContent='Outside the migrated chart';
      frame.contentDocument.body.append(outside);
      const space=frame.contentDocument.createElement('div'); space.style.height='2000px'; frame.contentDocument.body.append(space);
      for(const callback of host.__wealthMigrationCallbacks) callback(frame.contentWindow);
    }''')
    migrated = page.locator('#wealth-chart-migration-fixture').element_handle().content_frame()
    assert migrated is not None
    migrated_svg = migrated.locator('svg')
    migrated_chart = migrated.locator('.rpg-wealth-time-chart')
    migrated.wait_for_function("document.querySelector('.rpg-wealth-time-chart').dataset.periods")
    assert page.evaluate('chartMigrationFixture.host.__wealthMigrationCallbacks.size') == 1
    assert document_wheel_listeners() == idle_wheel_listeners + 1
    assert not selected(migrated_svg)
    before_migration_zoom = migrated_chart.get_attribute('data-periods')
    migrated_svg.hover()
    migrated_scroll = migrated.evaluate('scrollY')
    page.mouse.wheel(0, 120)
    migrated.wait_for_function('(before)=>scrollY>before+20', arg=migrated_scroll)
    assert migrated_chart.get_attribute('data-periods') == before_migration_zoom
    migrated_svg.click()
    assert selected(migrated_svg)
    migrated.locator('#outside-migrated-chart').hover()
    migrated_scroll = migrated.evaluate('scrollY')
    page.mouse.wheel(0, -120)
    migrated.wait_for_function('(count)=>document.querySelector(".rpg-wealth-time-chart").dataset.periods!==count', arg=before_migration_zoom)
    assert abs(migrated.evaluate('scrollY')-migrated_scroll) <= 1
    assert selected(migrated_svg)
    assert page.evaluate('''() => {
      const event=new WheelEvent('wheel',{deltaY:-120,bubbles:true,cancelable:true});
      document.body.dispatchEvent(event); return event.defaultPrevented;
    }''') is False
    migrated.locator('#outside-migrated-chart').click()
    assert not selected(migrated_svg)
    migrated_svg.hover()
    before_migration_zoom = migrated_chart.get_attribute('data-periods')
    migrated_scroll = migrated.evaluate('scrollY')
    page.mouse.wheel(0, 120)
    migrated.wait_for_function('(before)=>scrollY>before+20', arg=migrated_scroll)
    assert migrated_chart.get_attribute('data-periods') == before_migration_zoom
    page.evaluate('''() => {
      const chart=rpgTest.view.wealthView.charts.find(chart=>chart.host===chartMigrationFixture.host);
      chart.dispose();
    }''')
    assert document_wheel_listeners() == idle_wheel_listeners + 1
    assert page.evaluate('chartMigrationFixture.host.__wealthMigrationCallbacks.size') == 0
    migrated_svg.focus()
    assert migrated_svg.evaluate("el=>{const event=new WheelEvent('wheel',{deltaY:-120,bubbles:true,cancelable:true});el.dispatchEvent(event);return event.defaultPrevented;}") is False
    stale_migrated_host = page.evaluate_handle('chartMigrationFixture.host')
    page.evaluate('''() => {
      const fixture=chartMigrationFixture;
      fixture.host.style.cssText=fixture.hostStyle; fixture.svg.style.cssText=fixture.svgStyle;
      fixture.marker.replaceWith(document.adoptNode(fixture.host)); fixture.frame.remove();
      wealthNotify(); delete window.chartMigrationFixture;
    }''')
    page.wait_for_function('(old)=>!old.isConnected', arg=stale_migrated_host)
    assert document_wheel_listeners() == idle_wheel_listeners + 2
    # Thirty years of sparse history supply thirty real yearly samples as well.
    extra = []
    for year in range(1990, 2024):
        day = f'{year}-12-31'
        extra.append({'path': f'RPG面板/daily_rec/{year}/{day}.json', 'raw': json.dumps({'schema_version': '1.2', 'date': day, 'finance': []})})
    page.evaluate('(entries)=>{window.wealthFixture=entries;wealthNotify();}', extra + history)
    page.wait_for_function("document.querySelector('.rpg-wealth-lifetime small').textContent.startsWith('1990-12-31')")
    for panel, label, multiplier in [('.rpg-wealth-assets', 'Asset interval', 1), ('.rpg-wealth-flow', 'Cash flow interval', 2)]:
        choose(label, 'Year'); wait_frame()
        assert page.locator(panel + ' circle').count() == 30 * multiplier
        assert state(panel)['periods'] == '30'
    # Nested Obsidian-like scroll container stays fixed during unit changes, too.
    page.locator('#app').evaluate("el=>{el.style.height='700px';el.style.overflowY='auto';el.style.scrollBehavior='auto';el.scrollTop=el.querySelector('.rpg-wealth-assets').offsetTop-el.offsetTop-100;}")
    nested = page.locator('#app').evaluate('el=>el.scrollTop')
    choose('Asset interval', 'Day'); wait_frame()
    assert abs(page.locator('#app').evaluate('el=>el.scrollTop')-nested) <= 1
    # Repeated mount/unmount disposes observers, pending frames and old wheel handlers.
    stale = page.locator('.rpg-wealth-assets svg').element_handle()
    assert page.get_by_role('button', name='Open balance note', exact=True).count() == 0
    page.get_by_role('button', name='Detail', exact=True).click()
    assert document_wheel_listeners() == idle_wheel_listeners
    page.get_by_label('Selected day', exact=True).fill('2026-09-19')
    page.get_by_role('button', name='Open source record', exact=True).click()
    assert page.evaluate('wealthOpened').endswith('2026-09-19.json')
    page.get_by_role('button', name='Back to wealth', exact=True).click()
    assert document_wheel_listeners() == idle_wheel_listeners + 2
    assert stale.evaluate("el=>{const e=new WheelEvent('wheel',{deltaY:-120,cancelable:true});el.dispatchEvent(e);return e.defaultPrevented;}") is False
    # An opening balance remains constant when every day's cash flow is missing.
    page.evaluate('()=>{window.wealthFixture=[];wealthNotify();}')
    page.wait_for_function("document.querySelector('.rpg-wealth-lifetime strong').textContent==='—'")
    choose('Asset interval', 'Month'); wait_frame()
    assert state('.rpg-wealth-assets')['periods'] == '30'
    assert page.locator('.rpg-wealth-assets circle').count() == 3
    assert page.locator('.rpg-wealth-assets circle').evaluate_all("els=>els.every(el=>el.getAttribute('aria-label').endsWith('CNY 10,000.00'))")
    assert page.locator('.rpg-wealth-flow circle').count() == 60
    assert page.locator('.rpg-wealth-assets svg').bounding_box()['height'] == 240
    current_svg = page.locator('.rpg-wealth-assets svg').element_handle()
    page.get_by_role('button', name='3 Mainline').click()
    assert page.locator('.rpg-wealth').is_hidden()
    page.evaluate('rpgTest.close()')
    assert page.locator('.rpg-wealth').count() == 0
    assert document_wheel_listeners() == idle_wheel_listeners
    assert current_svg.evaluate("el=>{const e=new WheelEvent('wheel',{deltaY:-120,cancelable:true});el.dispatchEvent(e);return e.defaultPrevented;}") is False
    page.evaluate('''async () => {
      const service=rpgTest.view.plugin.getWealthService();
      window.savedWealthLoader=service.load;
      service.load=async()=>{throw Error('Simulated initial record read failure');};
      await rpgTest.reopen(); rpgTest.view.setPage('wealth');
    }''')
    page.locator('.rpg-wealth-status').filter(has_text='Simulated initial record read failure').wait_for()
    page.get_by_role('button', name='Detail', exact=True).click()
    settings_box = page.locator('[data-wealth-section="settings"]')
    if not settings_box.evaluate('(el) => el.open'):
        page.get_by_text('Data source & opening balance', exact=True).click()
    assert page.get_by_label('Daily records folder', exact=True).is_visible()
    assert not errors, errors
    assert not remote_requests, remote_requests
    assert page.evaluate('(window.mainlineCalls??0)===0')
    browser.close()
print('PASS Wealth calendar, saved preferences, equal 30-period units, click-selected wheel zoom, pointer-away selection, outside click/Escape scrolling, redraw/source refresh selection, same-origin window migration, stable scroll, pan, Detail and document listener disposal')
