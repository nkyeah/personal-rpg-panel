import argparse
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--browser', required=True)
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
output = root.parent / 'validation'
output.mkdir(exist_ok=True)
html = '''<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css">
<style>
:root{--interactive-accent:#427caf;--text-on-accent:white}*{box-sizing:border-box}
body{margin:0;background:#202127;color:#dedee3;font:15px system-ui}#app{max-width:940px;margin:auto;padding:28px}
button,input,textarea,select{font:inherit;color:inherit;background:#2e3038;border:1px solid #555966;border-radius:5px;padding:7px}
button{cursor:pointer}.setting-item{display:flex;gap:24px;align-items:center;justify-content:space-between;padding:18px 0;border-bottom:1px solid #383b44}
.setting-item-info{flex:1;min-width:0}.setting-item-name{font-weight:600}.setting-item-description{color:#a7abb7;font-size:13px;line-height:1.5;margin-top:5px}
.setting-item-control{display:flex;gap:8px;max-width:55%}.setting-item-heading{border-bottom:0;padding-bottom:0}.setting-item-heading .setting-item-name{font-size:20px}
.rpg-llm-endpoint-card{border:1px solid #454852;border-radius:8px;padding:0 16px;margin-top:20px}
@media(max-width:600px){#app{padding:16px}.setting-item{flex-direction:column;align-items:stretch;gap:12px}.setting-item-control{max-width:100%}.setting-item-control input{width:100%}}
</style></head><body><main id="app"></main><script type="module" src="/settings-ui.mjs"></script></body></html>'''

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=args.browser)
    page = browser.new_page(viewport={'width': 1200, 'height': 1000})
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def route(request):
        path = urlparse(request.request.url).path
        if path == '/':
            request.fulfill(body=html, content_type='text/html')
        elif path in ['/styles.css', '/settings-ui.mjs']:
            file = root / ('styles.css' if path.endswith('.css') else '.tmp-resolution/settings-ui.mjs')
            request.fulfill(body=file.read_bytes(), content_type='text/css' if path.endswith('.css') else 'text/javascript')
        else:
            request.abort()

    page.route('**/*', route)
    page.goto('http://127.0.0.1:8765')
    page.wait_for_load_state('networkidle')

    def section(name):
        page.get_by_role('group', name='Settings sections').get_by_role('button', name=name, exact=True).click()

    assert page.get_by_role('group', name='Settings sections').get_by_role('button').count() == 5
    page.get_by_label('Data folder', exact=True).fill('RPG Dashboard')
    page.get_by_label('Data folder', exact=True).press('Enter')
    page.wait_for_function("rpgSettings.plugin.settings.dataFolder === 'RPG Dashboard'")
    for module in ['technologies', 'equipment', 'mainline', 'wealth']:
        assert page.evaluate('(path)=>rpgSettings.folders.has(path)', f'RPG Dashboard/{module}')
    page.evaluate('window.rpgFailSave=true')
    page.get_by_label('Data folder', exact=True).fill('Failed root')
    page.get_by_label('Data folder', exact=True).press('Enter')
    page.get_by_role('status').filter(has_text='Simulated write failure').wait_for()
    assert page.evaluate('rpgSettings.plugin.settings.dataFolder') == 'RPG Dashboard'
    page.evaluate('window.rpgFailSave=false')
    page.get_by_label('Data folder', exact=True).fill('RPG Dashboard')
    assert page.get_by_label('Image API URL', exact=True).input_value() == 'https://legacy-images.example/v1'
    assert page.get_by_label('Image API key', exact=True).get_attribute('type') == 'password'
    assert page.get_by_label('API key', exact=True).get_attribute('type') == 'password'
    page.get_by_label('Image API URL', exact=True).fill('https://new-images.example/v1')
    page.get_by_label('Image API key', exact=True).fill('new-image-test-key')
    page.get_by_label('Image model', exact=True).fill('new-image-model')
    page.get_by_label('URL', exact=True).fill('https://new-text.example/v1/chat/completions')
    page.get_by_label('API key', exact=True).fill('new-text-test-key')
    page.get_by_label('Model', exact=True).fill('new-text-model')
    page.locator('.rpg-llm-endpoint-card').get_by_role('button', name='Test connection', exact=True).click()
    page.get_by_role('button', name='Connected', exact=False).wait_for()
    assert page.evaluate('rpgRequests.length') == 1
    assert page.evaluate('rpgRequests[0].url') == 'https://new-text.example/v1/chat/completions'
    assert page.evaluate('rpgRequests[0].headers.Authorization') == 'Bearer new-text-test-key'
    assert page.evaluate('JSON.parse(rpgRequests[0].body).model') == 'new-text-model'
    page.screenshot(path=str(output / 'settings-general.png'), full_page=True)

    section('Technology map')
    assert 'RPG Dashboard/technologies' in page.locator('.rpg-settings-body').inner_text()
    assert page.get_by_label('Analysis folders', exact=True).count() == 1
    assert page.get_by_label('Image API key', exact=True).count() == 0
    assert page.get_by_label('Default model', exact=True).count() == 0
    page.get_by_label('Analysis folders', exact=True).fill('MachineLearning\nResearch')
    page.get_by_label('Auto incremental analysis', exact=True).check()
    page.get_by_role('button', name='Open general', exact=True).click()
    assert page.get_by_label('Image API key', exact=True).count() == 1

    section('Equipment')
    page.get_by_label('Default image background', exact=True).select_option('black')
    assert page.locator('input[type=password]').count() == 0
    section('Mainline')
    assert page.get_by_label('Diary folders', exact=True).is_visible()
    scan = page.get_by_role('button', name='Scan diaries', exact=True)
    open_chronicle = page.get_by_role('button', name='Open Mainline.md', exact=True)
    assert scan.is_disabled()
    open_chronicle.click()
    page.get_by_role('status').filter(has_text='missing or no longer a Markdown file').wait_for()
    roots = page.get_by_label('Diary folders', exact=True)
    page.evaluate("rpgSettings.folders.set('Journal',{path:'Journal'});rpgSettings.folders.set('Journal/Sub',{path:'Journal/Sub'});")
    roots.fill('Journal\nJournal/Sub')
    page.get_by_role('button', name='Save diary folders', exact=True).click()
    page.wait_for_function("JSON.stringify(rpgSettings.plugin.settings.mainlineDiaryFolders)==='[\u0022Journal\u0022]'")
    roots.fill('Not an existing folder')
    page.get_by_role('button', name='Save diary folders', exact=True).click()
    page.get_by_text('Choose an existing diary folder: Not an existing folder', exact=True).wait_for()
    assert page.evaluate("rpgSettings.plugin.settings.mainlineDiaryFolders") == ['Journal']
    assert scan.is_enabled()
    page.evaluate("""() => {
      rpgSettings.createFile('Journal/2024-09-01.md', '今天我获得了全国大学生数学建模竞赛一等奖。');
      window.rpgTrackDiaryRefresh = true;
    }""")
    scan.click()
    page.get_by_role('status').filter(has_text='Indexed 1 diary. 1 candidate to review.').wait_for()
    assert page.evaluate('rpgDiaryRefreshes') == 1
    assert page.evaluate("""async () => {
      const service = rpgSettings.plugin.getDiaryService();
      const snapshot = await service.load();
      await service.confirm(snapshot.pending[0].id);
      return snapshot.events.length === 0;
    }""")
    open_chronicle.click()
    assert page.evaluate('rpgOpenedDiaryFile') == 'RPG Dashboard/mainline/Mainline.md'
    page.evaluate("""() => {
      rpgSettings.createFile('Journal/2025-02-12.md', '今天我完成了第一个开源项目的正式发布。');
      window.rpgFailDiaryWrite = true;
    }""")
    scan.click()
    page.get_by_role('status').filter(has_text='Simulated diary write failure').wait_for()
    assert page.evaluate('rpgDiaryRefreshes') == 1
    page.evaluate('window.rpgFailDiaryWrite = false')
    scan.click()
    page.get_by_role('status').filter(has_text='Indexed 2 diaries. 1 candidate to review.').wait_for()
    assert page.evaluate('rpgDiaryRefreshes') == 2
    page.evaluate('window.rpgTrackDiaryRefresh = false')
    page.get_by_label('Legacy quest view', exact=True).check()
    page.get_by_label('Default character name', exact=True).fill('AI PhD')
    page.get_by_label('Default story style', exact=True).fill('Research adventure')
    assert page.locator('input[type=password]').count() == 0

    section('Wealth')
    page.get_by_label('Daily records folder', exact=True).fill('Finance/daily')
    page.get_by_label('Daily records folder', exact=True).press('Tab')
    page.wait_for_function("rpgSettings.plugin.settings.wealthRecordsFolder==='Finance/daily'")
    page.get_by_label('Daily records folder', exact=True).fill('')
    page.get_by_label('Daily records folder', exact=True).press('Enter')
    page.wait_for_function("rpgSettings.plugin.settings.wealthRecordsFolder===''")
    assert page.get_by_label('Daily records folder', exact=True).get_attribute('placeholder')=='RPG Dashboard/wealth'
    assert page.get_by_label('Daily records folder', exact=True).get_attribute('list')
    page.get_by_label('Daily records folder', exact=True).fill('Finance/daily')
    page.get_by_label('Daily records folder', exact=True).press('Enter')
    page.wait_for_function("rpgSettings.plugin.settings.wealthRecordsFolder==='Finance/daily'")
    page.get_by_label('Baseline date', exact=True).fill('2026-09-01')
    page.get_by_label('Opening balance', exact=True).fill('100.00')
    page.get_by_role('button', name='Save wealth settings', exact=True).click()
    page.get_by_role('status').filter(has_text='Wealth settings saved.').wait_for()
    assert page.evaluate('rpgSettings.plugin.settings.wealthRecordsFolder') == 'Finance/daily'
    page.get_by_label('Opening balance', exact=True).fill('1.234')
    page.get_by_role('button', name='Save wealth settings', exact=True).click()
    page.get_by_role('status').filter(has_text='two decimals').wait_for()
    assert page.evaluate('rpgSettings.plugin.settings.wealthOpeningBalance') == '100.00'
    page.get_by_label('Opening balance', exact=True).fill('200.00')
    page.evaluate('window.rpgFailSave=true')
    page.get_by_role('button', name='Save wealth settings', exact=True).click()
    page.get_by_role('status').filter(has_text='Simulated write failure').wait_for()
    assert page.evaluate('rpgSettings.plugin.settings.wealthOpeningBalance') == '100.00'
    page.evaluate('window.rpgFailSave=false')
    # A queued layout save belongs to the root where it was requested.
    page.evaluate('''async () => {
        const p = rpgSettings.plugin, original = p.settings;
        let release;
        p.layoutWrite = new Promise(resolve => { release = resolve; });
        p.settings = {...original, dataFolder: 'Queue A'};
        const pending = p.saveLayout({version: 1, positions: {}});
        p.settings = {...original, dataFolder: 'Queue B'};
        release(); await pending;
        if (!rpgSettings.folders.has('Queue A/technologies/layout.json')) throw Error('Old layout saved to another root');
        if (rpgSettings.folders.has('Queue B/technologies/layout.json')) throw Error('New root received old layout');
        p.settings = original;
    }''')
    page.reload()
    page.wait_for_load_state('networkidle')
    state = page.evaluate('rpgSettings.plugin.settings')
    assert state['imageApiKey'] == 'new-image-test-key'
    assert state['dataFolder'] == 'RPG Dashboard'
    assert state['imageModel'] == 'new-image-model'
    assert 'equipmentImageApiKey' not in state
    assert state['mainlineDefaultHero'] == 'AI PhD'
    assert state['mainlineDefaultStyle'] == 'Research adventure'
    assert state['equipmentDefaultBackground'] == 'black'
    assert state['enableAutoAnalyze'] is True
    assert state['analysisFolders'] == 'MachineLearning\nResearch'
    assert state['wealthOpeningBalance'] == '100.00'
    page.set_viewport_size({'width': 390, 'height': 844})
    for name in ['General', 'Technology map', 'Equipment', 'Mainline', 'Wealth']:
        section(name)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), name
    page.screenshot(path=str(output / 'settings-mobile.png'), full_page=True)
    assert not errors, errors
    browser.close()

print('PASS settings UI: five sections, shared APIs, legacy migration, masked keys, connection test, persistence, validation, rollback and mobile layout')
