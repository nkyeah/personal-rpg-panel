"""Mainline production UI: preview, node/edge routes, real progress, failures and mobile."""
import argparse
import json
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--browser', required=True)
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
output = root.parent/'validation'
output.mkdir(parents=True, exist_ok=True)
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=args.browser)
    context = browser.new_context(viewport={'width':1600,'height':1100},reduced_motion='reduce')
    page = context.new_page()
    errors = []
    page.on('pageerror',lambda error:errors.append(str(error)))
    routes = {'/':(root/'scripts/graph-preview.html','text/html'),'/ui.mjs':(root/'.tmp-resolution/ui.mjs','text/javascript'),'/styles.css':(root/'styles.css','text/css'),'/graph.json':(root/'scripts/fixtures/navigation-graph.json','application/json')}
    def route(request):
        item = routes.get(urlparse(request.request.url).path)
        if item: request.fulfill(body=item[0].read_bytes(),content_type=item[1])
        else: request.fulfill(status=404,body='')
    page.route('http://127.0.0.1:8765/**',route)
    page.goto('http://127.0.0.1:8765/?legacy');page.wait_for_load_state('networkidle')
    page.get_by_role('button',name='3 Mainline').click()
    assert page.get_by_role('button',name='Set goal and character').is_hidden()
    page.get_by_role('button',name='Edit mode',exact=True).click()
    page.get_by_role('button',name='Set goal and character').click()
    page.get_by_label('Real-world goal',exact=True).fill('完成可复现的图像分割实验与论文初稿')
    page.get_by_label('Character name',exact=True).fill('星图Researcher')
    page.get_by_label('Select reference notes',exact=True).select_option('研究/实验计划.md')
    page.evaluate('mainlineFailGenerate=true')
    page.get_by_role('button',name='Generate story draft (calls model)',exact=True).click()
    page.get_by_role('status').filter(has_text='模拟剧情服务失败').wait_for()
    assert page.get_by_label('Real-world goal',exact=True).input_value()=='完成可复现的图像分割实验与论文初稿'
    assert page.evaluate("localStorage.getItem('rpg-mainline')") is None
    page.evaluate('mainlineFailGenerate=false')
    page.get_by_role('button',name='Generate story draft (calls model)',exact=True).click()
    page.get_by_role('button',name='Start this main story',exact=True).wait_for()
    assert page.locator('.rpg-story-node.is-chapter').count()==3
    assert page.locator('.rpg-story-wires path.is-route').count()==2
    assert page.locator('.rpg-story-wires path.is-side').count()==2
    assert page.evaluate("localStorage.getItem('rpg-mainline')") is None, 'draft is review-only'
    page.get_by_role('button',name='Main quests: 划分数据星区',exact=True).click()
    detail=page.get_by_role('complementary',name='Story node details')
    assert '保存一份可复用的数据划分清单' in detail.inner_text()
    assert detail.get_by_role('button',name='Confirm task completion',exact=True).count()==0
    page.screenshot(path=str(output/'mainline-preview.png'),full_page=True)
    page.evaluate('mainlineFailWrite=true')
    page.get_by_role('button',name='Start this main story',exact=True).click()
    page.get_by_role('status').filter(has_text='模拟主线保存失败').wait_for()
    assert page.get_by_role('button',name='Start this main story',exact=True).count()==1
    page.evaluate('mainlineFailWrite=false')
    page.get_by_role('button',name='Start this main story',exact=True).click()
    page.get_by_role('button',name='Archive main story',exact=True).wait_for()
    assert page.evaluate("JSON.parse(localStorage.getItem('rpg-mainline')).stories.length")==1
    page.get_by_role('button',name='Main quests: 复现基线',exact=True).click()
    assert detail.get_by_role('button',name='Confirm task completion',exact=True).is_disabled()
    page.get_by_role('button',name='Main quests: 划分数据星区',exact=True).click()
    detail.get_by_label('Completion record (optional)',exact=True).fill('划分清单与泄漏检查已保存')
    page.evaluate('mainlineFailWrite=true')
    detail.get_by_role('button',name='Confirm task completion',exact=True).click()
    page.get_by_role('status').filter(has_text='模拟主线保存失败').wait_for()
    assert detail.get_by_label('Completion record (optional)',exact=True).input_value()=='划分清单与泄漏检查已保存'
    page.evaluate('mainlineFailWrite=false')
    detail.get_by_role('button',name='Confirm task completion',exact=True).click()
    detail.get_by_role('button',name='Undo completion',exact=True).wait_for()
    page.get_by_role('button',name='Main quests: 复现基线',exact=True).click()
    assert detail.get_by_role('button',name='Confirm task completion',exact=True).is_enabled(), 'side quests must not block next chapter'
    detail.get_by_role('button',name='Confirm task completion',exact=True).click()
    detail.get_by_role('button',name='Undo completion',exact=True).wait_for()
    page.get_by_role('button',name='Main quests · Completed: 划分数据星区',exact=True).click()
    detail.get_by_role('button',name='Undo completion',exact=True).click()
    page.get_by_role('status').filter(has_text='Please undo completed quests in later chapters').wait_for()
    page.get_by_role('button',name='Optional side quests: 探索评价罗盘',exact=True).click()
    detail.get_by_role('button',name='Source: 研究/实验计划.md',exact=True).click()
    assert page.evaluate('mainlineOpenedNote')=='研究/实验计划.md'
    page.screenshot(path=str(output/'mainline-desktop.png'),full_page=True)
    page.reload();page.get_by_role('button',name='3 Mainline').click()
    page.get_by_role('button',name='Archive main story',exact=True).wait_for()
    assert 'Main 2 / 3' in page.locator('.rpg-story-progress').inner_text()
    assert 'Side 0 / 2' in page.locator('.rpg-story-progress').inner_text()
    page.get_by_role('button',name='Archive main story',exact=True).click()
    page.get_by_role('button',name='Resume main story',exact=True).wait_for()
    page.get_by_role('button',name='Resume main story',exact=True).click()
    page.get_by_role('button',name='Archive main story',exact=True).wait_for()
    page.set_viewport_size({'width':390,'height':844})
    page.screenshot(path=str(output/'mainline-mobile.png'),full_page=True)
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'), 'map overflow must be contained'
    page.get_by_role('button',name='+ Weave new main quest',exact=True).click()
    page.get_by_label('Real-world goal',exact=True).fill('第二条主线')
    page.get_by_label('Select reference notes',exact=True).select_option('研究/实验计划.md')
    page.evaluate('mainlineDelay=500')
    page.get_by_role('button',name='Generate story draft (calls model)',exact=True).click()
    page.get_by_role('button',name='2 Equipment').click()
    page.wait_for_timeout(600)
    assert page.locator('.rpg-mainline').is_hidden()
    page.get_by_role('button',name='3 Mainline').click()
    page.get_by_role('button',name='Start this main story',exact=True).wait_for()
    assert page.evaluate("JSON.parse(localStorage.getItem('rpg-mainline')).stories.length")==1
    page.get_by_role('button',name='Start this main story',exact=True).click()
    page.get_by_role('button',name='Archive main story',exact=True).wait_for()
    assert page.evaluate("JSON.parse(localStorage.getItem('rpg-mainline')).stories.length")==2
    page.evaluate('rpgTest.close()');assert page.locator('.rpg-mainline').count()==0
    # Render an actual model result from the copied real-note smoke test, if present.
    live=output/'mainline-live-clean-draft.json'
    if live.exists():
        draft=json.loads(live.read_text(encoding='utf-8'))
        story={**draft,'revision':1,'archived':False,'createdAt':draft['generatedAt'],'updatedAt':draft['generatedAt']}
        page.set_viewport_size({'width':1600,'height':1100})
        page.evaluate('(d)=>localStorage.setItem("rpg-mainline",JSON.stringify(d))',{'version':1,'revision':1,'stories':[story],'selectedId':story['id']})
        page.reload();page.get_by_role('button',name='3 Mainline').click()
        page.get_by_role('button',name='Archive main story',exact=True).wait_for()
        page.screenshot(path=str(output/'mainline-real-note.png'),full_page=True)
        assert page.locator('.rpg-story-node.is-chapter').count()==len(story['chapters'])
    assert not errors,errors
    context.close();browser.close()
print('PASS mainline UI: AI failure recovery, preview before start, node/edge mainline with side branches, task evidence, sequential unlock, optional branches, undo/write protection, archive, multiple stories, persistence, mobile and in-flight navigation')
