"""Verify production module views retain DOM and durable viewing state."""
import argparse
import json
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--browser', required=True)
parser.add_argument('--output', required=True)
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
output = Path(args.output).resolve()
output.mkdir(parents=True, exist_ok=True)
records = [
    {'path': f'RPG面板/daily_rec/{day[:4]}/{day[5:7]}/{day}.json',
     'raw': json.dumps({'schema_version': '1.2', 'date': day, 'finance': [
         {'type': 'income', 'amount': 100}, {'type': 'expense', 'amount': 20, 'category': 'Food'}]})}
    for day in ['2024-09-01', '2025-01-01', '2026-09-01', '2026-11-15']
]
records.append({'path': 'RPG面板/daily_rec/account-balance.md',
                'raw': '# Account\n## Current balance\n- Balance: **1000 CNY**\n- Updated: 2024-09-01\n'})

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True, executable_path=args.browser)
    context = browser.new_context(viewport={'width': 1440, 'height': 1000}, reduced_motion='reduce', timezone_id='Asia/Shanghai')
    page = context.new_page()
    errors = []
    wealth_reads = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    routes = {
        '/ui.mjs': (root / '.tmp-resolution/ui.mjs', 'text/javascript'),
        '/styles.css': (root / 'styles.css', 'text/css'),
        '/graph.json': (root / 'scripts/fixtures/navigation-graph.json', 'application/json'),
    }

    def intercept(route):
        path = urlparse(route.request.url).path
        if path == '/':
            html = (root / 'scripts/graph-preview.html').read_text(encoding='utf-8')
            html = html.replace('</head>', '<style>#app{height:100vh;min-height:0;overflow:auto}</style></head>')
            route.fulfill(body=html, content_type='text/html')
        elif path == '/wealth-records.json':
            wealth_reads.append(path)
            route.fulfill(body=json.dumps(records), content_type='application/json')
        elif path in routes:
            route.fulfill(body=routes[path][0].read_bytes(), content_type=routes[path][1])
        else:
            route.fulfill(status=404, body='')

    page.route('http://127.0.0.1:8765/**', intercept)
    page.goto('http://127.0.0.1:8765/?legacy')  # Legacy quests retain independent view state.
    page.locator('.rpg-panel-mode-toggle').click()
    page.get_by_role('button', name='2D', exact=True).click()
    page.wait_for_function('window.rpgTest?.view?.force')
    page.evaluate('''async () => {
      const plugin = rpgTest.view.plugin;
      await plugin.getEquipmentService().store.addStarterEquipment();
      const service = plugin.getMainlineService();
      const draft = await service.generate({...service.newStoryInput(), goal:'Keep experiment progress', paths:[]});
      await service.store.add(draft);
      window.moduleLoads = {equipment:0, mainline:0, wealth:0};
      for (const [name, target] of [['equipment',plugin.getEquipmentService().store], ['mainline',service.store], ['wealth',plugin.getWealthService()]]) {
        const load = target.load;
        target.load = function(...args) { moduleLoads[name]++; return load.apply(this,args); };
      }
    }''')

    def switch(module):
        # Uses the same view entry point as the registered Obsidian module commands.
        page.evaluate('(module) => rpgTest.view.setPage(module)', module)
        page.wait_for_function('(module) => document.querySelector(`[data-panel-module="${module}"]`)?.hidden === false', arg=module)
        headings = {
            'technologies': 'Technology',
            'equipment': 'Equipment',
            'mainline': 'Legacy quests',
            'wealth': 'Wealth',
        }
        assert page.locator('.rpg-header .rpg-identity > *').all_text_contents() == [headings[module]]

    def scroll_to(value):
        return page.evaluate('(top) => {const el=rpgTest.view.contentEl; el.scrollTop=top; return el.scrollTop;}', value)

    def state():
        return page.evaluate('rpgTest.view.getState()')

    def choose(label, option):
        page.get_by_role('button', name=label, exact=True).click()
        page.get_by_role('menuitemradio', name=option, exact=True).click()

    search = page.get_by_role('searchbox', name='Find a technology or filter this level')
    search.fill('U-Net')
    search.press('Enter')
    page.get_by_label('Filter by technology type', exact=True).select_option('model')
    search.fill('u-net')
    canvas = page.locator('.rpg-dag-canvas')
    canvas.hover(position={'x': 300, 'y': 300})
    page.keyboard.down('Control')
    page.mouse.wheel(0, -120)
    page.keyboard.up('Control')
    technology = state()['technology']
    page.evaluate('window.keptCanvas=document.querySelector(".rpg-dag-canvas")')
    page.evaluate('''() => {
      const plugin=rpgTest.view.plugin;
      plugin.getProgress=()=>({phase:'extract',detail:'UI regression',current:5,total:10});
      for(let index=0;index<10;index++) rpgTest.view.renderProgressUpdate();
    }''')
    assert page.evaluate('keptCanvas===document.querySelector(".rpg-dag-canvas")')
    assert state()['technology'] == technology

    switch('equipment')
    page.wait_for_function('rpgTest.view.equipmentView?.loaded && !rpgTest.view.equipmentView.busy')
    page.get_by_role('searchbox', name='Search stored equipment', exact=True).fill('NASA')
    page.get_by_role('searchbox', name='Search equipment', exact=True).fill('Mac')
    page.get_by_role('button', name='Hardware', exact=True).click()
    page.get_by_role('button', name='+ Add equipment', exact=True).click()
    page.get_by_label('Name', exact=True).fill('Unsaved keyboard')
    equipment = state()['modules']['equipment']
    equipment_scroll = scroll_to(280)

    switch('mainline')
    page.wait_for_function('rpgTest.view.mainlineView?.loaded && !rpgTest.view.mainlineView.busy')
    page.get_by_role('button', name='Main quests: 划分数据星区', exact=True).click()
    page.get_by_label('Completion record (optional)', exact=True).fill('Keep this completion note')
    page.locator('.rpg-story-prologue summary').click()
    page.locator('.rpg-story-viewport').evaluate('(el) => el.scrollLeft=160')
    mainline = state()['modules']['mainline']
    mainline_scroll = scroll_to(320)

    switch('wealth')
    page.wait_for_function('rpgTest.view.wealthView?.loaded && !rpgTest.view.wealthView.loading')
    choose('Asset interval', 'Day')
    choose('Cash flow interval', 'Week')
    page.get_by_role('group', name='Activity year', exact=True).get_by_role('button', name='2025', exact=True).click()
    chart = page.locator('.rpg-wealth-assets .rpg-wealth-time-chart')
    before = chart.get_attribute('data-periods')
    chart.locator('svg').click()
    chart.locator('svg').hover()
    page.mouse.wheel(0, -180)
    page.wait_for_function('(count) => document.querySelector(".rpg-wealth-assets .rpg-wealth-time-chart").dataset.periods !== count', arg=before)
    page.get_by_role('button', name='Previous assets range', exact=True).click()
    page.wait_for_timeout(100)
    wealth = state()['modules']['wealth']
    wealth_scroll = scroll_to(700)
    loads = page.evaluate('({...moduleLoads})')
    page.evaluate('''() => window.keptPages=Object.fromEntries([...rpgTest.view.pageRoots].map(([key,value])=>[key,value]))''')

    for _ in range(3):
        switch('technologies')
        assert state()['technology'] == technology
        switch('equipment')
        assert page.get_by_label('Name', exact=True).input_value() == 'Unsaved keyboard'
        assert state()['modules']['equipment'] == equipment
        assert abs(page.evaluate('rpgTest.view.contentEl.scrollTop') - equipment_scroll) <= 1
        switch('mainline')
        assert state()['modules']['mainline'] == mainline
        assert page.get_by_label('Completion record (optional)', exact=True).input_value() == 'Keep this completion note'
        assert abs(page.evaluate('rpgTest.view.contentEl.scrollTop') - mainline_scroll) <= 1
        switch('wealth')
        assert state()['modules']['wealth'] == wealth
        assert abs(page.evaluate('rpgTest.view.contentEl.scrollTop') - wealth_scroll) <= 1
    assert page.evaluate('Object.entries(keptPages).every(([key,el])=>rpgTest.view.pageRoots.get(key)===el)')
    assert page.evaluate('keptCanvas===document.querySelector(".rpg-dag-canvas")')
    assert page.evaluate('({...moduleLoads})') == loads
    assert page.evaluate('mainlineCalls') == 1
    page.evaluate('rpgTest.view.flushViewState()')
    prior_wealth_reads = len(wealth_reads)
    page.reload()
    page.wait_for_function('window.rpgTest?.view?.activePage==="wealth" && rpgTest.view.wealthView?.loaded')
    assert len(wealth_reads) - prior_wealth_reads == 1
    assert state()['modules']['wealth'] == wealth
    assert abs(page.evaluate('rpgTest.view.contentEl.scrollTop') - wealth_scroll) <= 1
    switch('equipment')
    page.wait_for_function('rpgTest.view.equipmentView.loaded && !rpgTest.view.equipmentView.busy')
    assert state()['modules']['equipment'] == equipment
    switch('mainline')
    page.wait_for_function('rpgTest.view.mainlineView.loaded && !rpgTest.view.mainlineView.busy')
    assert state()['modules']['mainline'] == mainline
    assert page.evaluate('window.mainlineCalls??0') == 0
    switch('technologies')
    assert state()['technology'] == technology
    page.evaluate('rpgTest.reopen()')
    assert state()['technology'] == technology
    page.get_by_label('Filter by technology type', exact=True).select_option('all')
    page.evaluate('rpgTest.view.navigate(["cv"])')
    page.locator('.rpg-dag-edge.is-related').first.press('Enter')
    connection = page.get_by_role('complementary', name='Connection details', exact=True).inner_text()
    page.evaluate('rpgTest.reopen()')
    assert page.get_by_role('complementary', name='Connection details', exact=True).inner_text() == connection
    page.screenshot(path=str(output / 'panel-restored.png'))
    assert not errors, errors
    report = {'passed': True, 'switches': 12, 'sameMountedPageNodes': True, 'sameTechnologyCanvas': True,
              'noRepeatedModuleLoads': True, 'technologyNavigationAndCamera': True, 'equipmentDraftAndFilters': True,
              'mainlineNodeNotesAndMapPosition': True, 'wealthUnitsYearZoomAndPan': True,
              'perModuleScroll': True, 'freshPageReload': True, 'closedPanelReopen': True,
              'singleModuleLoadOnStartup': True,
              'connectionDetailsRestored': True,
              'restoreModelCalls': 0, 'browserErrors': errors}
    (output / 'panel-state-report.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps(report, indent=2))
    browser.close()
