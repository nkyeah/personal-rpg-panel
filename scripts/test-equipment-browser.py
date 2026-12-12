"""Equipment production view tests with local persistence and mocked remote calls."""
import argparse
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--browser', required=True)
parser.add_argument('--output', default='../validation')
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
output = Path(args.output).resolve()
output.mkdir(parents=True, exist_ok=True)
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=args.browser)
    page = browser.new_page(viewport={'width':1440,'height':1000}, reduced_motion='reduce')
    errors, external = [], []
    page.set_default_timeout(7000)
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('console', lambda message: errors.append(message.text) if message.type == 'error' else None)
    routes = {
        '/': (root/'scripts/graph-preview.html', 'text/html'),
        '/ui.mjs': (root/'.tmp-resolution/ui.mjs', 'text/javascript'),
        '/styles.css': (root/'styles.css', 'text/css'),
        '/graph.json': (root/'scripts/fixtures/navigation-graph.json', 'application/json'),
        '/equipment-laptop.png': (root/'assets/equipment/macbook-m2.png', 'image/png'),
    }
    def route(request):
        parsed = urlparse(request.request.url)
        if parsed.netloc != '127.0.0.1:8765':
            external.append(request.request.url)
            request.abort()
            return
        if parsed.path in ('/mentions.jsonl', '/favicon.ico'):
            request.fulfill(status=200, body='')
            return
        item = routes.get(parsed.path)
        if item and item[0].exists(): request.fulfill(body=item[0].read_bytes(), content_type=item[1])
        else: request.fulfill(status=404, body='')
    page.route('**/*', route)
    page.goto('http://127.0.0.1:8765', wait_until='networkidle')
    name = page.get_by_label('Name', exact=True)
    save = page.get_by_role('button', name='Save equipment', exact=True)
    def reveal(control):
        """Use the real disclosure, rather than forcing hidden inputs."""
        disclosure = control.locator('xpath=ancestor::details[1]')
        if disclosure.count() and not disclosure.evaluate('d => d.open'):
            disclosure.locator('summary').first.click()
        expect(control).to_be_visible()
    def items():
        return page.evaluate("JSON.parse(localStorage.getItem('rpg-equipment') || '{\"items\":[]}').items")
    page.get_by_role('button', name='2 Equipment').click()
    expect(page.get_by_role('button', name='+ Add equipment')).not_to_be_visible()
    page.get_by_role('button', name='Edit mode', exact=True).click()
    page.get_by_role('button', name='+ Add equipment').wait_for()
    page.screenshot(path=str(output/'equipment-empty.png'), full_page=True)
    page.get_by_role('button', name='+ Add equipment').click()
    expect(name).to_be_focused()
    expect(page.get_by_label('Notes', exact=True)).not_to_be_visible()
    expect(page.get_by_label('Next renewal date', exact=True)).not_to_be_visible()
    expect(page.get_by_label('Search equipment', exact=True)).not_to_be_visible()
    save.click()
    assert not items(), 'Blank item must never be saved.'
    expect(name).to_be_focused()
    name.fill('银色笔记本')
    page.screenshot(path=str(output/'equipment-intake.png'), full_page=True)
    page.set_viewport_size({'width':390,'height':844})
    expect(save).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    page.screenshot(path=str(output/'equipment-intake-mobile.png'), full_page=True)
    page.set_viewport_size({'width':1440,'height':1000})
    # One field is sufficient. A second submit delivered before the write resolves
    # must not register another item, even if it reaches the same form.
    page.evaluate('window.equipmentWriteDelay=200')
    save.evaluate("""button => {const form=button.form; form.requestSubmit(); form.requestSubmit();}""")
    page.get_by_role('heading', name='银色笔记本', exact=True).wait_for()
    page.evaluate('window.equipmentWriteDelay=0')
    assert len(items()) == 1 and items()[0]['billing'] == 'none'
    assert page.get_by_label('银色笔记本 image background', exact=True).input_value() == 'transparent'
    page.get_by_role('button', name='Generate item image (paid)').click()
    page.get_by_role('button', name='Regenerate (paid)').wait_for()
    assert page.evaluate("JSON.parse(localStorage.getItem('rpg-equipment')).items[0].image.background") == 'transparent'
    assert page.locator('.rpg-equip-visual img').evaluate("el=>getComputedStyle(el.parentElement).backgroundColor") == 'rgba(0, 0, 0, 0)'
    page.evaluate('window.equipmentFailImage=true')
    page.get_by_role('button', name='Regenerate (paid)').click()
    page.get_by_role('status').filter(has_text='模拟图片服务失败').wait_for()
    assert page.locator('.rpg-equip-card img').count() == 1
    page.get_by_role('button', name='Edit', exact=True).click()
    name.fill('草稿笔记本')
    page.get_by_role('button', name='Cancel editing').click()
    page.get_by_role('button', name='Keep editing', exact=True).click()
    expect(name).to_have_value('草稿笔记本')
    page.get_by_role('button', name='Cancel editing').click()
    page.get_by_role('button', name='Discard changes', exact=True).click()
    assert items()[0]['name'] == '银色笔记本'
    page.get_by_role('button', name='Edit', exact=True).click()
    notes = page.get_by_label('Notes', exact=True)
    reveal(notes)
    notes.fill('Retry should preserve this note.')
    page.evaluate('window.equipmentFailWrite=true')
    page.get_by_role('button', name='Save equipment').click()
    page.get_by_role('status').filter(has_text='模拟保存失败').wait_for()
    expect(notes).to_have_value('Retry should preserve this note.')
    assert items()[0]['notes'] == ''
    page.evaluate('window.equipmentFailWrite=false')
    save.click()
    page.get_by_role('heading', name='银色笔记本', exact=True).wait_for()
    assert len(items()) == 1 and items()[0]['notes'] == 'Retry should preserve this note.'
    page.get_by_role('button', name='+ Add equipment').click()
    page.get_by_label('Name', exact=True).fill('云端工具订阅')
    page.get_by_label('Type', exact=True).select_option('software')
    billing = page.get_by_label('Billing cycle', exact=True)
    reveal(billing)
    amount = page.get_by_label('Amount (enter 0 if free)', exact=True)
    expect(amount).not_to_be_visible()
    billing.select_option('once')
    expect(amount).to_be_visible()
    expect(page.get_by_label('Next renewal date', exact=True)).not_to_be_visible()
    billing.select_option('monthly')
    amount.fill('20.001')
    save.click()
    expect(amount).to_be_focused()
    assert len(items()) == 1
    amount.fill('20')
    page.get_by_label('Currency', exact=True).select_option('USD')
    page.get_by_label('Next renewal date', exact=True).fill('2026-10-20')
    # Previously entered price and renewal must not disappear silently when
    # the billing choice changes. Switching back restores both values.
    billing.select_option('none')
    save.click()
    expect(billing).to_be_focused()
    expect(page.get_by_role('button', name='Clear unused billing details')).to_be_visible()
    assert len(items()) == 1
    billing.select_option('monthly')
    expect(amount).to_have_value('20')
    expect(page.get_by_label('Next renewal date', exact=True)).to_have_value('2026-10-20')
    page.get_by_role('button', name='3 Mainline').click()
    page.get_by_role('button', name='2 Equipment').click()
    expect(name).to_have_value('云端工具订阅')
    page.evaluate('rpgTest.view.flushViewState()')
    page.reload(wait_until='networkidle')
    page.get_by_role('button', name='2 Equipment').click()
    expect(name).to_have_value('云端工具订阅')
    expect(amount).to_have_value('20')
    expect(amount).to_be_visible()
    name.press('Enter')
    page.get_by_role('heading', name='云端工具订阅', exact=True).wait_for()
    assert 'USD 20.00' in page.locator('.rpg-equip-summary').inner_text()
    page.get_by_role('button', name='Extract from note', exact=True).click()
    page.get_by_label('Note path').fill('生活/设备.md')
    page.get_by_role('button', name='Extract candidates (send body)').click()
    page.get_by_role('button', name='Review and add').wait_for()
    assert page.locator('.rpg-equip-card').count() == 2
    # The previous candidates must not follow a changed note path or a failed retry.
    note = page.get_by_label('Note path')
    extract = page.get_by_role('button', name='Extract candidates (send body)')
    rows = page.locator('.rpg-equip-candidate')
    note.fill('生活/其他.md')
    expect(rows).to_have_count(0)
    note.fill('生活/设备.md')
    extract.click()
    expect(rows).to_have_count(1)
    page.evaluate('''() => {
        const service = rpgTest.view.plugin.getEquipmentService();
        const extract = service.extract;
        service.extract = async () => { service.extract = extract; throw new Error('Offline fixture'); };
    }''')
    extract.click()
    page.get_by_role('status').filter(has_text='Offline fixture').wait_for()
    expect(rows).to_have_count(0)
    assert page.evaluate('rpgTest.view.equipmentView.getViewState().candidates.length') == 0
    extract.click()
    page.get_by_role('button', name='Review and add').click()
    assert '我正在使用测试键盘。' in page.locator('form blockquote').inner_text()
    page.get_by_role('button', name='Save equipment').click()
    page.get_by_role('button', name='Equipment with the same name already exists, please verify').wait_for()
    page.get_by_role('button', name='Extract from note', exact=True).click()
    card = page.locator('.rpg-equip-card').filter(has=page.get_by_role('heading', name='测试键盘', exact=True))
    card.get_by_role('button', name='Archive', exact=True).click()
    page.get_by_role('button', name='View archived').click()
    assert page.locator('.rpg-equip-card').count() == 1
    page.get_by_role('button', name='Restore', exact=True).click()
    page.get_by_role('button', name='View in use').click()
    page.get_by_label('Search equipment', exact=True).fill('笔记本')
    assert page.locator('.rpg-equip-card').count() == 1
    page.get_by_label('Search equipment', exact=True).fill('')
    page.screenshot(path=str(output/'equipment-desktop.png'), full_page=True)
    page.evaluate('rpgTest.view.flushViewState()')
    page.reload()
    page.get_by_role('button', name='2 Equipment').click()
    page.get_by_role('button', name='View mode', exact=True).wait_for()
    page.get_by_role('heading', name='银色笔记本', exact=True).wait_for()
    assert page.locator('.rpg-equip-card').count() == 3
    # The scene remains mounted while creating an item. Saving keeps it in storage.
    page.evaluate("window.sceneBeforeEdit = document.querySelector('.rpg-loadout-stage')")
    page.get_by_role('button', name='+ Add equipment').click()
    name.fill('NFC reader')
    reveal(billing)
    billing.select_option('yearly')
    amount.fill('12')
    page.get_by_label('Next renewal date', exact=True).fill('2027-12-31')
    billing.select_option('none')
    page.get_by_role('button', name='Clear unused billing details').click()
    save.click()
    page.get_by_role('button', name='+ Add equipment').wait_for()
    assert 'NFC reader' in page.locator('.rpg-loadout-warehouse').inner_text()
    assert page.evaluate("sceneBeforeEdit === document.querySelector('.rpg-loadout-stage')")
    cleared = next(i for i in items() if i['name']=='NFC reader')
    assert cleared['renewsOn'] == '' and cleared['amountMinor'] is None
    page.set_viewport_size({'width':390,'height':844})
    page.screenshot(path=str(output/'equipment-mobile.png'), full_page=True)
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    assert not external, external
    assert not errors, errors
    browser.close()
print('PASS equipment UI: focused quick entry, grouped billing, invalid amounts, safe discard, double submit, failed write/retry, draft recovery, import review, archive/restore, image failure and mobile; no external requests or browser errors.')
