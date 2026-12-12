"""Real pointer drag, animation, loadout persistence and transparent asset checks."""
import argparse
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--browser', required=True)
parser.add_argument('--output', default='../validation')
args = parser.parse_args()
STARTER_COUNT = 5
root = Path(__file__).resolve().parent.parent
output = Path(args.output).resolve()
output.mkdir(parents=True, exist_ok=True)
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=args.browser)
    context = browser.new_context(viewport={'width':1440,'height':1080})
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    routes = {
        '/': (root/'scripts/graph-preview.html','text/html'),
        '/ui.mjs': (root/'.tmp-resolution/ui.mjs','text/javascript'),
        '/styles.css': (root/'styles.css','text/css'),
        '/graph.json': (root/'scripts/fixtures/navigation-graph.json','application/json'),
    }
    def route(request):
        asset = routes.get(urlparse(request.request.url).path)
        if asset: request.fulfill(body=asset[0].read_bytes(),content_type=asset[1])
        else: request.fulfill(status=404,body='')
    page.route('http://127.0.0.1:8765/**',route)
    page.goto('http://127.0.0.1:8765')
    page.wait_for_load_state('networkidle')
    page.evaluate('rpgTest.seedEquipment()')
    page.get_by_role('button',name='2 Equipment').click()
    page.wait_for_function("count => document.querySelectorAll('.is-orbit').length === count", arg=STARTER_COUNT)
    page.wait_for_function("[...document.querySelectorAll('.rpg-loadout img')].every(i=>i.complete && i.naturalWidth>0)")
    assert page.locator('.rpg-loadout-avatar').count() == 1
    alpha = page.locator('.rpg-loadout img').evaluate_all("""imgs => imgs.map(img => {
      const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;
      const ctx=c.getContext('2d');ctx.drawImage(img,0,0);return ctx.getImageData(0,0,1,1).data[3];
    })""")
    assert alpha == [0] * (STARTER_COUNT + 1), alpha
    page.mouse.move(2,2)
    position = lambda: page.locator('.is-orbit').first.evaluate('el=>[el.style.left,el.style.top]')
    before=position();page.wait_for_timeout(350);assert before!=position(), 'orbit should move'
    # Hover and focus must not pause the orbit. Grab only one item while siblings keep moving.
    stage_box=page.locator('.rpg-loadout-stage').bounding_box()
    page.mouse.move(stage_box['x']+stage_box['width']/2,stage_box['y']+stage_box['height']/2)
    before=position();page.wait_for_timeout(300);assert before!=position(), 'hover must not freeze orbit'
    moving=page.locator('.is-orbit').first
    moving.focus()
    before=position();page.wait_for_timeout(300);assert before!=position(), 'focus must not freeze orbit'
    box=moving.bounding_box();x,y=box['x']+box['width']/2,box['y']+box['height']/2
    page.mouse.move(x,y);page.mouse.down()
    held_position=position()
    sibling=lambda: page.locator('.is-orbit').nth(1).evaluate('el=>[el.style.left,el.style.top]')
    before=sibling();page.wait_for_timeout(300)
    assert before!=sibling(), 'holding one item must not pause siblings'
    assert position()==held_position, 'grabbed original must leave orbit updates'
    page.mouse.move(x+45,y+30,steps=6)
    ghost=page.locator('.rpg-loadout-ghost')
    assert ghost.count()==1
    assert moving.evaluate('el=>getComputedStyle(el).opacity')=='0', 'no duplicate orbit copy'
    ghost_position=ghost.evaluate('el=>[el.style.left,el.style.top]')
    assert abs(float(ghost_position[0][:-2])-(x+45))<1 and abs(float(ghost_position[1][:-2])-(y+30))<1
    before=sibling();page.wait_for_timeout(300)
    assert before!=sibling(), 'siblings must move during actual drag'
    assert ghost.evaluate('el=>[el.style.left,el.style.top]')==ghost_position, 'held image follows pointer only'
    page.keyboard.press('Escape');page.mouse.up()
    assert ghost.count()==0
    assert moving.evaluate('el=>getComputedStyle(el).opacity')=='1'
    before=position();page.wait_for_timeout(300);assert before!=position(), 'cancelled item rejoins moving orbit'
    # Save latency must not replace the scene, stop rotation, or snap existing angles.
    phone=page.get_by_role('button',name='Unequip iPhone 15 Plus',exact=True)
    phone.focus();page.keyboard.press('Enter')
    page.get_by_role('button',name='Equip iPhone 15 Plus',exact=True).wait_for()
    page.wait_for_timeout(1000)
    page.evaluate("""() => {
      window.equipmentWriteDelay=400;
      window.smoothStage=document.querySelector('.rpg-loadout-stage');
      window.smoothSibling=document.querySelector('[aria-label="Unequip NASA gray backpack"]');
      window.smoothFrames=[];window.recordSmooth=true;
      const record=()=>{
        if(!window.recordSmooth)return;
        const r=window.smoothSibling.getBoundingClientRect();
        window.smoothFrames.push([r.x,r.y,window.smoothSibling.isConnected]);
        requestAnimationFrame(record);
      };requestAnimationFrame(record);
    }""")
    page.get_by_role('button',name='Equip iPhone 15 Plus',exact=True).click()
    before=position();page.wait_for_timeout(200);assert before!=position(), 'orbit continues while writing'
    page.get_by_role('button',name='Unequip iPhone 15 Plus',exact=True).wait_for()
    assert page.evaluate("smoothStage===document.querySelector('.rpg-loadout-stage') && smoothSibling===document.querySelector('[aria-label=\"Unequip NASA gray backpack\"]')")
    assert page.evaluate("document.querySelectorAll('.rpg-loadout-item').length") == STARTER_COUNT
    page.screenshot(path=str(output/'loadout-joining.png'),full_page=True)
    page.wait_for_timeout(1100)
    frames=page.evaluate('recordSmooth=false;equipmentWriteDelay=0;smoothFrames')
    assert len(frames)>30 and all(frame[2] for frame in frames), 'retained sibling must never detach'
    assert max(((b[0]-a[0])**2+(b[1]-a[1])**2)**.5 for a,b in zip(frames,frames[1:]))<35, 'no single-frame teleport'
    angles=page.locator('.is-orbit').evaluate_all("""nodes=>nodes.map(n=>{
      const s=n.parentElement,w=s.clientWidth,h=s.clientHeight;
      const rx=Math.max(40,w*.5-(w<430?58:84)),ry=h*.30;
      return Math.atan2((parseFloat(n.style.top)-h/2)/ry,(parseFloat(n.style.left)-w/2)/rx);
    })""")
    import math
    angles.sort()
    for a,b in zip(angles,angles[1:]+angles[:1]):
        assert abs((b-a)%(2*math.pi)-2*math.pi/STARTER_COUNT)<.02, 'spacing settles evenly'
    assert page.get_by_role('button',name='Pause orbit',exact=True).count()==0
    assert page.get_by_role('button',name='Load AI PhD sample equipment',exact=True).count()==0
    page.screenshot(path=str(output/'loadout-all-equipped.png'),full_page=True)

    def drag(source, target, cancel=False):
        source.evaluate("el => el.scrollIntoView({block: 'nearest'})")
        start=source.bounding_box();end=target.bounding_box()
        x,y=start['x']+start['width']/2,start['y']+start['height']/2
        page.mouse.move(x,y);page.mouse.down()
        page.mouse.move(end['x']+end['width']/2,end['y']+end['height']/2,steps=15)
        if cancel: page.keyboard.press('Escape')
        page.mouse.up()

    # Both new transparent sprites participate in the same two-way drag workflow.
    for item_name in ['NASA gray backpack', 'Orange blanket']:
        drag(page.get_by_role('button',name='Unequip '+item_name,exact=True),page.get_by_role('region',name='Equipment storage'))
        page.get_by_role('button',name='Equip '+item_name,exact=True).wait_for()
        assert page.locator('.is-orbit').count()==STARTER_COUNT-1
        drag(page.get_by_role('button',name='Equip '+item_name,exact=True),page.locator('.rpg-loadout-stage'))
        page.get_by_role('button',name='Unequip '+item_name,exact=True).wait_for()
        assert page.locator('.is-orbit').count()==STARTER_COUNT

    headphone=page.get_by_role('button',name='Unequip Edifier headphones',exact=True)
    warehouse=page.get_by_role('region',name='Equipment storage')
    drag(headphone,warehouse)
    page.get_by_role('button',name='Equip Edifier headphones',exact=True).wait_for()
    assert page.locator('.is-orbit').count()==STARTER_COUNT-1
    assert page.locator('.rpg-loadout-ghost').count()==0
    page.screenshot(path=str(output/'loadout-desktop.png'),full_page=True)
    drag(page.get_by_role('button',name='Equip Edifier headphones',exact=True),page.locator('.rpg-mast'))
    assert page.get_by_role('button',name='Equip Edifier headphones',exact=True).count()==1
    drag(page.get_by_role('button',name='Equip Edifier headphones',exact=True),page.locator('.rpg-loadout-stage'),cancel=True)
    assert page.get_by_role('button',name='Equip Edifier headphones',exact=True).count()==1
    drag(page.get_by_role('button',name='Equip Edifier headphones',exact=True),page.locator('.rpg-loadout-stage'))
    page.get_by_role('button',name='Unequip Edifier headphones',exact=True).wait_for()
    assert page.locator('.is-orbit').count()==STARTER_COUNT
    page.get_by_role('button',name='Unequip iPhone 15 Plus',exact=True).focus()
    page.keyboard.press('Enter')
    page.get_by_role('button',name='Equip iPhone 15 Plus',exact=True).wait_for()
    page.reload();page.get_by_role('button',name='2 Equipment').click()
    page.get_by_role('button',name='Equip iPhone 15 Plus',exact=True).wait_for()
    assert page.locator('.is-orbit').count()==STARTER_COUNT-1
    page.evaluate('window.equipmentFailWrite=true')
    page.get_by_role('button',name='Unequip MacBook Air M2',exact=True).focus()
    page.keyboard.press('Enter')
    page.get_by_role('status').filter(has_text='模拟保存失败').wait_for()
    assert page.locator('.is-orbit').count()==STARTER_COUNT-1
    page.evaluate('window.equipmentFailWrite=false')
    page.get_by_label('Search stored equipment',exact=True).fill('iPhone')
    assert page.locator('.rpg-loadout-shelf .rpg-loadout-item:visible').count()==1
    page.get_by_label('Search stored equipment',exact=True).fill('')
    assert page.get_by_role('button',name='New loadout',exact=True).count()==0
    page.emulate_media(reduced_motion='reduce');page.mouse.move(2,2)
    before=position();page.wait_for_timeout(300);assert before==position()
    page.set_viewport_size({'width':390,'height':844})
    page.screenshot(path=str(output/'loadout-mobile.png'),full_page=True)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.evaluate("window.sceneBeforeMode = document.querySelector('.rpg-loadout-stage')")
    page.get_by_role('button',name='Edit mode',exact=True).click()
    assert page.locator('.rpg-loadout-ghost').count()==0
    assert page.locator('.rpg-equip-card').count()==STARTER_COUNT
    page.get_by_role('button',name='View mode',exact=True).click()
    assert page.locator('.rpg-equip-card').count()==0
    assert page.evaluate("sceneBeforeMode === document.querySelector('.rpg-loadout-stage')")
    page.get_by_role('button',name='Unequip MacBook Air M2',exact=True).wait_for()
    page.evaluate('rpgTest.close()')
    assert page.locator('.rpg-loadout').count()==0
    assert not errors,errors
    touch_context=browser.new_context(viewport={'width':390,'height':844},has_touch=True,is_mobile=True,reduced_motion='reduce')
    touch=touch_context.new_page()
    touch.on('pageerror',lambda error:errors.append(str(error)))
    touch.route('http://127.0.0.1:8765/**',route)
    touch.goto('http://127.0.0.1:8765')
    touch.wait_for_function('Boolean(window.rpgTest)')
    touch.evaluate('rpgTest.seedEquipment()')
    touch.get_by_role('button',name='2 Equipment').tap()
    touch.get_by_role('button',name='Unequip iPhone 15 Plus',exact=True).tap()
    touch.get_by_role('button',name='Equip iPhone 15 Plus',exact=True).wait_for()
    touch.get_by_role('button',name='Equip iPhone 15 Plus',exact=True).tap()
    touch.get_by_role('button',name='Unequip iPhone 15 Plus',exact=True).wait_for()
    assert not errors,errors
    touch_context.close()
    browser.close()
print('PASS Equipment orbit: movement continues through hover, drag, and writes. Transparent assets, reduced motion, two-way drag, keyboard/touch, shared mode, persistence, and cleanup.')
