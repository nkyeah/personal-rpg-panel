"""Actual gap-targeted drags and forward-only vacancy closing in the production UI."""
import argparse
import math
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
    page = browser.new_page(viewport={'width':1440,'height':1080})
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    files = {'/':(root/'scripts/graph-preview.html','text/html'),'/ui.mjs':(root/'.tmp-resolution/ui.mjs','text/javascript'),'/styles.css':(root/'styles.css','text/css'),'/graph.json':(root/'scripts/fixtures/navigation-graph.json','application/json')}
    def route(request):
        file = files.get(urlparse(request.request.url).path)
        if file: request.fulfill(body=file[0].read_bytes(),content_type=file[1])
        else: request.fulfill(status=404,body='')
    page.route('http://127.0.0.1:8765/**',route)
    page.goto('http://127.0.0.1:8765');page.wait_for_load_state('networkidle')
    page.evaluate('rpgTest.seedEquipment()')
    page.get_by_role('button',name='2 Equipment').click()
    page.get_by_role('button',name='Unequip iPhone 15 Plus',exact=True).wait_for()
    page.wait_for_timeout(100)
    def ids():
        return page.evaluate("(()=>{const d=JSON.parse(localStorage.getItem('rpg-equipment'));return d.loadouts.find(p=>p.id===d.activeLoadoutId).itemIds})()")
    incoming = page.get_by_role('button',name='Unequip iPhone 15 Plus',exact=True).get_attribute('data-item-id')
    original = ids();index = original.index(incoming);ahead = original[(index+1)%len(original)]
    page.evaluate("""ahead => {
      window.orderStage=document.querySelector('.rpg-loadout-stage');
      window.closingFrames=[];window.captureClosing=true;
      window.frontNode=document.querySelector(`[data-item-id="${ahead}"]`);
      const record=()=>{
        if(!captureClosing)return;
        const s=orderStage,w=s.clientWidth,h=s.clientHeight,rx=Math.max(40,w*.5-(w<430?58:84)),ry=h*.30;
        closingFrames.push([...s.querySelectorAll('.is-orbit')].map(n=>[n.dataset.itemId,Math.atan2((parseFloat(n.style.top)-h/2)/ry,(parseFloat(n.style.left)-w/2)/rx)]));
        requestAnimationFrame(record);
      };record();
    }""",ahead)
    page.get_by_role('button',name='Unequip iPhone 15 Plus',exact=True).focus();page.keyboard.press('Enter')
    page.get_by_role('button',name='Equip iPhone 15 Plus',exact=True).wait_for();page.wait_for_timeout(1100)
    frames = page.evaluate('captureClosing=false;closingFrames')
    survivors = ids();previous = dict(frames[0]);advanced = False
    angle_delta = lambda angle: math.atan2(math.sin(angle), math.cos(angle))
    # CSS serializes the moving pixel coordinates before this test projects them back to angles.
    angular_resolution = .00002
    for frame in frames[1:]:
        current = dict(frame)
        lead_change = angle_delta(current[ahead]-previous[ahead])
        assert lead_change >= -angular_resolution, f'the leader moved backwards by {lead_change} rad'
        for item,angle in frame:
            if item == ahead: continue
            relative_change = angle_delta(angle-previous[item]-lead_change)
            assert relative_change >= -angular_resolution, f'a follower moved backwards relative to the leader by {relative_change} rad'
            advanced = advanced or relative_change > .0001
        previous = current
    assert advanced and len(frames)>30
    assert page.evaluate('orderStage===document.querySelector(".rpg-loadout-stage") && frontNode.isConnected')

    def drag_gap(before_id, source_label):
        source=page.get_by_role('button',name=source_label,exact=True)
        source.evaluate("el => el.scrollIntoView({block: 'nearest'})")
        point=page.evaluate("""({beforeId,incoming})=>{
          const d=JSON.parse(localStorage.getItem('rpg-equipment')),ids=d.loadouts.find(p=>p.id===d.activeLoadoutId).itemIds.filter(id=>id!==incoming);
          const i=ids.indexOf(beforeId),behind=ids[(i-1+ids.length)%ids.length];
          const s=document.querySelector('.rpg-loadout-stage'),w=s.clientWidth,h=s.clientHeight,r=s.getBoundingClientRect();
          const rx=Math.max(40,w*.5-(w<430?58:84)),ry=h*.30;
          const angle=id=>{const n=document.querySelector(`[data-item-id="${id}"]`);return Math.atan2((parseFloat(n.style.top)-h/2)/ry,(parseFloat(n.style.left)-w/2)/rx);};
          const a=angle(behind),delta=((angle(beforeId)-a)%(Math.PI*2)+Math.PI*2)%(Math.PI*2),middle=a+delta/2;
          return {x:r.left+s.clientLeft+w/2+Math.cos(middle)*rx,y:r.top+s.clientTop+h/2+Math.sin(middle)*ry};
        }""",{'beforeId':before_id,'incoming':incoming})
        box=source.bounding_box();page.mouse.move(box['x']+box['width']/2,box['y']+box['height']/2);page.mouse.down()
        page.mouse.move(point['x'],point['y'],steps=12)
        marker=page.locator('.rpg-orbit-insert')
        assert marker.is_visible() and marker.get_attribute('data-before-id')==before_id
        page.screenshot(path=str(output/'loadout-insertion-gap.png'),full_page=True)
        page.mouse.up()
        page.get_by_role('button',name='Unequip iPhone 15 Plus',exact=True).wait_for()
        page.wait_for_function("id => document.querySelector(`[data-item-id=\"${id}\"]`).disabled===false",arg=incoming)
        arranged=ids();assert arranged[(arranged.index(incoming)+1)%len(arranged)]==before_id
        assert not marker.is_visible()
        assert page.evaluate('orderStage===document.querySelector(".rpg-loadout-stage")')
        page.wait_for_timeout(1000)

    # Try every gap, including the boundary between the last and first saved items.
    for before in survivors:
        if incoming in ids():
            page.get_by_role('button',name='Unequip iPhone 15 Plus',exact=True).focus();page.keyboard.press('Enter')
            page.get_by_role('button',name='Equip iPhone 15 Plus',exact=True).wait_for();page.wait_for_timeout(1000)
        drag_gap(before,'Equip iPhone 15 Plus')
    # Existing orbit items can also be dragged into a different gap.
    drag_gap(survivors[0],'Unequip iPhone 15 Plus')
    saved=ids();page.reload();page.get_by_role('button',name='2 Equipment').click()
    page.get_by_role('button',name='Unequip iPhone 15 Plus',exact=True).wait_for();assert ids()==saved
    assert page.locator('.is-orbit').count()==5
    page.evaluate('rpgTest.close()');assert page.locator('.rpg-orbit-insert').count()==0
    assert not errors,errors
    browser.close()
print('PASS order UI: all cyclic insertion gaps, live insertion marker, persisted order, orbit reordering, forward-only followers, fixed front item, retained scene and cleanup')
