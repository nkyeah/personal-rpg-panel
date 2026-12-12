"""Verify the redesigned Mainline using the bundled synthetic diary preview."""

import argparse
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--browser", required=True)
parser.add_argument("--demo", default="previews/mainline-demo.html")
parser.add_argument("--output", default="previews")
args = parser.parse_args()
demo = Path(args.demo).resolve()
output = Path(args.output).resolve()
output.mkdir(parents=True, exist_ok=True)

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True, executable_path=args.browser)
    page = browser.new_page(viewport={"width": 1440, "height": 1024}, reduced_motion="reduce")
    errors = []
    network = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: network.append(request.url) if request.url.startswith(("http:", "https:")) else None)
    page.goto(demo.as_uri(), wait_until="networkidle")

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def check_width():
        overflow = page.evaluate("""() => {
            if (document.documentElement.scrollWidth <= innerWidth) return [];
            return [innerWidth, document.documentElement.scrollWidth, ...[...document.querySelectorAll('body *')].flatMap(el => {
                const box = el.getBoundingClientRect();
                return !el.closest('.rd-map-viewport') && box.right > innerWidth ? [[String(el.className), box.right]] : [];
            }).slice(0, 12)];
        }""")
        assert not overflow, ("Mainline overflows its host", overflow)
        assert page.locator(".rpg-diary").evaluate("el => el.scrollWidth <= el.clientWidth + 1"), "The event route overflows the panel"

    route = page.get_by_role("region", name="Event route", exact=True)
    markers = route.locator("[data-diary-event]")
    selected = page.locator('[data-diary-event][aria-pressed="true"]')
    detail = page.get_by_role("complementary", name="Event detail", exact=True)
    story_plane = page.locator(".rd-story-plane")
    guide = story_plane.locator(".rd-note-connector")
    years = page.get_by_label("Timeline year", exact=True)
    timeline = page.get_by_role("region", name="Confirmed timeline", exact=True)
    expect(timeline.get_by_role("button", name="Previous event", exact=True)).to_have_count(0)
    expect(timeline.get_by_role("button", name="Next event", exact=True)).to_have_count(0)

    def remember_nav():
        return page.evaluate("""() => {
            const controls = Array.from(document.querySelectorAll('.rd-journey-bar .rd-actions > *'));
            window.navTargets = controls;
            return controls.map(control => {
                const {x, y, width, height} = control.getBoundingClientRect();
                return [x, y, width, height];
            });
        }""")

    def check_nav(positions):
        after = page.evaluate("""() => {
            const controls = Array.from(document.querySelectorAll('.rd-journey-bar .rd-actions > *'));
            return controls.map((control, index) => {
                const {x, y, width, height} = control.getBoundingClientRect();
                return {same: control === window.navTargets[index], size: [x, y, width, height]};
            });
        }""")
        assert len(after) == len(positions) == 2
        for former, current in zip(positions, after):
            assert current["same"], "Changing an event replaced a timeline control"
            assert all(abs(a - b) < .25 for a, b in zip(former, current["size"])), (former, current)

    oldest_title = "第一次在暗房冲洗自己的照片"
    latest_title = "与社区合作完成第一期数字档案"
    latest = button("View event: " + latest_title)

    expect(markers).to_have_count(10)
    expect(page.locator("[data-diary-event]")).to_have_count(10)
    inbox = page.get_by_role("region", name="Review inbox", exact=True)
    expect(inbox).not_to_be_visible()
    expect(page.get_by_role("heading", name="Date to confirm", exact=True)).not_to_be_visible()
    expect(latest).to_have_attribute("aria-pressed", "true")
    expect(detail).to_contain_text(latest_title)
    expect(story_plane.get_by_role("region", name="Event route", exact=True)).to_have_count(1)
    expect(story_plane.get_by_role("complementary", name="Event detail", exact=True)).to_have_count(1)
    assert guide.evaluate("el => !!el.closest('[aria-hidden=true]')")
    expect(guide).to_be_visible()
    guide_x = """el => parseFloat(getComputedStyle(el).getPropertyValue('--rd-note-x'))"""
    before_x = guide.evaluate(guide_x)
    expected_x = latest.locator(".rd-beacon").evaluate("""el => {
        const marker = el.getBoundingClientRect();
        const guide = document.querySelector('.rd-note-connector').getBoundingClientRect();
        return marker.left + marker.width / 2 - guide.left;
    }""")
    assert abs(before_x - expected_x) < 2, (before_x, expected_x)
    check_width()
    page.screenshot(path=str(output / "mainline-desktop.png"), full_page=True)
    nav_at_latest = remember_nav()
    markers.nth(-2).locator(".rd-beacon").click()
    expect(markers.nth(-2)).to_have_attribute("aria-pressed", "true")
    check_nav(nav_at_latest)
    latest.click()
    expect(latest).to_have_attribute("aria-pressed", "true")
    check_nav(nav_at_latest)
    instant = page.evaluate(r"""() => {
        const stations = Array.from(document.querySelectorAll('.rd-station'));
        const visible = index => {
            const station = stations.at(index);
            const clip = getComputedStyle(station, '::after').clipPath;
            if (!clip.startsWith('inset(')) throw new Error('Missing route clip ' + clip);
            const values = clip.slice(6, -1).trim().split(' ');
            const right = values[1] ?? values[0];
            return 1 - Number.parseFloat(right) / (right.endsWith('%') ? 100 : station.clientWidth);
        };
        stations.at(-2).querySelector('button').click();
        const previous = [visible(-2), visible(-1)];
        stations.at(-1).querySelector('button').click();
        return {previous, next: [visible(-2), visible(-1)]};
    }""")
    assert instant == {"previous": [.5, 0], "next": [1, .5]}, instant

    # The baseline map makes room for the important cards while retaining every keyboard target.
    ordinary = button("View event: 第一次带队完成社区访谈")
    ordinary_label = ordinary.locator(".rd-row-body")
    shown = "el => {const s = getComputedStyle(el); return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > .95;}"
    hidden = "el => {const s = getComputedStyle(el); return s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < .05;}"
    assert ordinary_label.evaluate(hidden)
    widths = {}
    for importance in ("ordinary", "notable", "milestone"):
        station = route.locator(f'.rd-station[data-importance="{importance}"]').first
        widths[importance] = station.evaluate("el => el.getBoundingClientRect().width")
        if importance != "ordinary":
            assert station.locator(".rd-row-body").evaluate(shown)
    assert widths["ordinary"] < widths["notable"] < widths["milestone"], widths
    ordinary.locator(".rd-beacon").hover()
    assert ordinary_label.evaluate(shown)
    years.hover()
    page.keyboard.press("Tab")
    ordinary.focus()
    expect(ordinary).to_be_focused()
    assert ordinary_label.evaluate(shown)
    ordinary.press("Enter")
    expect(ordinary).to_have_attribute("aria-pressed", "true")
    expect(detail).to_contain_text("第一次带队完成社区访谈")
    active_station = route.locator('.rd-station[data-trail="active"]')
    expect(active_station.locator('[data-diary-event][aria-pressed="true"]')).to_have_attribute(
        "aria-label", "View event: 第一次带队完成社区访谈",
    )
    assert route.locator('.rd-station[data-trail="passed"]').count() > 0
    check_nav(nav_at_latest)
    years.focus()
    assert ordinary_label.evaluate(shown)
    button("Latest event").click()
    assert not detail.evaluate("el => el.getAnimations({subtree:true}).some(a => a.playState === 'running')")

    # Starting a drag on a card must pan the map without clicking that card on release.
    neighbor = button("View event: 让展览首次支持无障碍导览")
    expect(neighbor).to_be_in_viewport(ratio=0.75)
    box = neighbor.locator(".rd-row-body").bounding_box()
    assert box is not None
    start_x, start_y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    scroll_before = route.evaluate("el => el.scrollLeft")
    frame = route.bounding_box()
    active_beacon = latest.locator(".rd-beacon").bounding_box()
    assert frame is not None and active_beacon is not None
    drag_distance = min(80, frame["x"] + frame["width"] - active_beacon["x"] - 28)
    assert drag_distance > 12, f"Insufficient visible map room to test guide tracking: {drag_distance}px"
    page.mouse.move(start_x, start_y)
    page.mouse.down()
    page.mouse.move(start_x + drag_distance, start_y, steps=6)
    page.mouse.up()
    pan = scroll_before - route.evaluate("el => el.scrollLeft")
    assert pan > 12
    expect(latest).to_have_attribute("aria-pressed", "true")
    page.wait_for_function("""expected => {
        const guide = document.querySelector('.rd-note-connector');
        return !guide.hidden &&
            Math.abs(parseFloat(getComputedStyle(guide).getPropertyValue('--rd-note-x')) - expected) < 2;
    }""", arg=before_x + pan)

    # The selected note remains readable when the linked station leaves the viewport.
    route.evaluate("el => el.scrollLeft = 0")
    expect(guide).to_be_hidden()
    assert guide.evaluate("el => el.hidden")
    expect(detail).to_contain_text(latest_title)
    button("Open source: Diary/archive/2026-11-04.md").click()
    expect(page.get_by_role("dialog")).to_contain_text("六次访谈和老照片")
    button("Close").click()
    button("Latest event").click()
    expect(guide).to_be_visible()
    neighbor.click()
    expect(neighbor).to_have_attribute("aria-pressed", "true")

    # Traverse an event with the keyboard and reveal its proof.
    picked = button("View event: 开源图像标注工具")
    picked.focus()
    picked.press("Enter")
    expect(picked).to_have_attribute("aria-pressed", "true")
    expect(detail).to_contain_text("开源图像标注工具")
    expect(selected).to_have_count(1)
    picked.press("ArrowLeft")
    expect(button("View event: 完成步行街口述史短片")).to_be_focused()
    expect(detail).to_contain_text("完成步行街口述史短片")
    button("View event: 完成步行街口述史短片").press("ArrowRight")
    expect(picked).to_be_focused()
    source = button("Open source: Diary/archive/2025-10-18.md")
    source.click()
    expect(page.get_by_role("dialog")).to_contain_text("示例和安装说明")
    button("Close").click()
    expect(source).to_be_focused()

    button("Edit mode").click()
    expect(inbox).to_be_visible()
    expect(inbox.locator("[data-undated-event]")).to_have_count(2)
    expect(markers).to_have_count(10)
    edit_nav = remember_nav()
    button("View event: 完成步行街口述史短片").click()
    check_nav(edit_nav)
    picked.click()
    check_nav(edit_nav)
    button("View mode").click()
    expect(inbox).not_to_be_visible()
    expect(picked).to_have_attribute("aria-pressed", "true")
    expect(detail).to_contain_text("开源图像标注工具")

    years.select_option("2023")
    expect(markers).to_have_count(2)
    assert all("2023" in date for date in markers.locator(".rd-date").all_text_contents())
    oldest = button("View event: " + oldest_title)
    oldest.click()
    expect(selected).to_have_attribute("aria-label", "View event: " + oldest_title)
    years.select_option("")
    expect(markers).to_have_count(10)
    expect(page.locator("[data-diary-event]")).to_have_count(10)
    button("Latest event").click()
    expect(latest).to_have_attribute("aria-pressed", "true")
    button("Edit mode").click()
    undated = button("Set date for: 第一次受邀做摄影分享")
    undated.click()
    expect(inbox.get_by_label("Confirmed event date")).to_be_visible()
    expect(guide).to_be_visible()
    expect(detail).to_contain_text(latest_title)
    inbox.get_by_role("button", name="Open source: Diary/archive/2026-11-13.md", exact=True).click()
    expect(page.get_by_role("dialog")).to_contain_text("在同一条路上拍出不同的故事")
    button("Close").click()
    button("View mode").click()
    button("Latest event").click()
    expect(guide).to_be_visible()

    # Attach a truly wrapping note via review, then expand it in the viewer.
    page.evaluate("""() => {
        const key = 'rpg-diary-demo-v1';
        const files = JSON.parse(window.demoMemory.getItem(key));
        files['Diary/2026-11-18.md'] = '今天我完成了地方影像档案项目，从整理受访者授权、逐条修复录音、标注旧照片，到归并有些重复的手绘地图，再给社区站点添加无障碍读屏文本和字幕，最后把影像展用到的所有素材装进一份清单并与街坊确认了原始档案可以安全保存。';
        window.demoMemory.setItem(key, JSON.stringify(files));
    }""")
    button("Edit mode").click()
    button("Find more local passages").click()
    expect(page.locator(".rpg-diary")).to_have_attribute("aria-busy", "false")
    long_source = inbox.get_by_role("button", name="Open source: Diary/2026-11-18.md", exact=True)
    for direction in ("Previous candidate", "Next candidate"):
        for _ in range(20):
            if long_source.is_visible() or not button(direction).is_enabled():
                break
            button(direction).click()
    expect(long_source).to_be_visible()
    page.get_by_label("Merge with", exact=True).select_option(latest.get_attribute("data-diary-event"))
    button("Merge evidence").click()
    expect(page.locator(".rpg-diary")).to_have_attribute("aria-busy", "false")
    button("View mode").click()
    button("Latest event").click()
    more = detail.locator(".rd-more-evidence summary")
    expect(more).to_be_visible()
    multi_note_nav = remember_nav()
    more.click()
    expect(detail.get_by_role("blockquote")).to_have_count(2)
    wrapped = detail.get_by_role("blockquote").last
    expect(wrapped).to_contain_text("逐条修复录音")
    assert wrapped.evaluate("""el => {
        const text = document.createRange();
        text.selectNodeContents(el);
        return text.getClientRects().length > 1;
    }""")
    check_nav(multi_note_nav)
    markers.nth(-2).locator(".rd-beacon").click()
    check_nav(multi_note_nav)
    latest.click()
    expect(latest).to_have_attribute("aria-pressed", "true")
    check_nav(multi_note_nav)

    # A narrow split pane in the desktop app must scope horizontal overflow to the route.
    page.locator("main").evaluate("el => el.style.maxWidth = '580px'")
    check_width()
    assert route.evaluate("el => el.scrollWidth > el.clientWidth")
    route.evaluate("el => el.scrollLeft = 0")
    expect(oldest).to_be_in_viewport(ratio=0.75)
    oldest.click()
    expect(detail).to_contain_text(oldest_title)
    button("Latest event").click()
    expect(latest).to_be_in_viewport(ratio=0.75)
    expect(latest).to_have_attribute("aria-pressed", "true")
    assert route.evaluate("el => el.scrollLeft > 0")
    expect(guide).to_be_visible()

    motion_page = browser.new_page(viewport={"width": 710, "height": 930}, reduced_motion="no-preference")
    motion_page.on("pageerror", lambda error: errors.append(str(error)))
    motion_page.on("request", lambda request: network.append(request.url) if request.url.startswith(("http:", "https:")) else None)
    motion_page.goto(demo.as_uri(), wait_until="networkidle")
    motion_route = motion_page.get_by_role("region", name="Event route", exact=True)
    expect(motion_route.locator("[data-diary-event]")).to_have_count(10)

    sequence = motion_page.evaluate(r"""async () => {
        const stations = Array.from(document.querySelectorAll('.rd-station'));
        const from = stations.at(-2);
        const to = stations.at(-1);
        const nextButton = to.querySelector('button');
        const previousButton = from.querySelector('button');
        const revealed = station => {
            const clip = getComputedStyle(station, '::after').clipPath;
            if (!clip.startsWith('inset(')) throw new Error('Missing route clip ' + clip);
            const inset = clip.slice(6, -1).trim().split(' ');
            const right = inset[1] ?? inset[0];
            return 1 - Number.parseFloat(right) / (right.endsWith('%') ? 100 : station.clientWidth);
        };
        const frame = () => new Promise(requestAnimationFrame);
        const sample = () => [revealed(from), revealed(to)];
        const waitFor = async predicate => {
            const timeout = performance.now() + 2300;
            do {
                const measured = sample();
                if (predicate(measured)) return measured;
                await frame();
            } while (performance.now() < timeout);
            throw new Error('The route did not reach the expected position: ' + sample());
        };
        const atStart = ([old, fresh]) => Math.abs(old - .5) < .015 && fresh < .015;
        const atEnd = ([old, fresh]) => old > .985 && Math.abs(fresh - .5) < .015;
        from.querySelector('button').click();
        await waitFor(atStart);
        nextButton.click();
        const selectedImmediately = to.querySelector('button').getAttribute('aria-pressed') === 'true';
        const forward = [];
        await waitFor(position => {
            forward.push(position);
            return atEnd(position);
        });
        previousButton.click();
        await waitFor(atStart);
        nextButton.click();
        const turningAt = await waitFor(([old, fresh]) => old > .56 && old < .9 && fresh < .02);
        previousButton.click();
        const reversedImmediately = from.querySelector('button').getAttribute('aria-pressed') === 'true';
        const turningAfter = sample();
        const reverse = [];
        await waitFor(position => {
            reverse.push(position);
            return atStart(position);
        });
        return {selectedImmediately, reversedImmediately, forward, turningAt, turningAfter, reverse};
    }""")
    assert sequence["selectedImmediately"] and sequence["reversedImmediately"], sequence
    forward = sequence["forward"]
    assert sum(.515 < old < .985 for old, _ in forward) >= 3, forward
    assert sum(.015 < fresh < .485 for _, fresh in forward) >= 3, forward
    assert all(old >= .985 or fresh < .015 for old, fresh in forward), forward
    assert all(abs(a - b) < .1 for a, b in zip(sequence["turningAt"], sequence["turningAfter"])), sequence
    reverse = sequence["reverse"]
    assert all(fresh < .015 for _, fresh in reverse), reverse
    assert all(b[0] <= a[0] + .01 for a, b in zip(reverse, reverse[1:])), reverse

    movement = motion_page.evaluate("""async () => {
        const map = () => document.querySelector('.rd-map-viewport');
        const detail = () => document.querySelector('.rd-event-detail');
        const originalMap = map();
        map().querySelector('button[data-diary-event]').click();
        map().scrollTo({left:0,behavior:'instant'});
        await new Promise(requestAnimationFrame);
        document.querySelector('[aria-label="Latest event"]').click();
        const frames = new Set();
        let faded = false;
        const start = performance.now();
        while (performance.now() - start < 1300) {
            await new Promise(requestAnimationFrame);
            frames.add(Math.round(map().scrollLeft));
            faded ||= detail().getAnimations({subtree:true}).some(a => a.playState === 'running' &&
                a.effect?.getKeyframes().some(frame => frame.opacity !== undefined));
        }
        const max = map().scrollWidth - map().clientWidth;
        return {steps:frames.size, faded, distance:max, end:map().scrollLeft, stableMap:originalMap === map()};
    }""")
    assert movement["steps"] > 4 and movement["faded"] and movement["stableMap"], movement
    assert movement["distance"] > 100 and abs(movement["end"] - movement["distance"]) < 3, movement
    motion_page.evaluate("""async () => {
        const route = document.querySelector('.rd-map-viewport');
        route.querySelector('button[data-diary-event]').click();
        route.scrollTo({left:0,behavior:'instant'});
        await new Promise(requestAnimationFrame);
        document.querySelector('[aria-label="Latest event"]').click();
    }""")
    motion_page.wait_for_function("""() => {
        const route = document.querySelector('.rd-map-viewport');
        return route.scrollLeft > 0 && route.scrollLeft < route.scrollWidth - route.clientWidth - 2;
    }""")
    motion_page.emulate_media(reduced_motion="reduce")
    stopped = motion_page.evaluate("""async () => {
        const route = () => document.querySelector('.rd-map-viewport');
        const samples = [];
        for (let i = 0; i < 5; i++) {
            await new Promise(requestAnimationFrame);
            samples.push(route().scrollLeft);
        }
        const paused = {
            stable: new Set(samples.slice(-3)).size === 1,
            interrupted: samples.at(-1) < route().scrollWidth - route().clientWidth - 2,
            animating:document.querySelector('.rd-event-detail').getAnimations({subtree:true}).some(a => a.playState === 'running'),
        };
        document.querySelector('[aria-label="Latest event"]').click();
        await new Promise(requestAnimationFrame);
        return {...paused, jumped:route().scrollLeft >= route().scrollWidth - route().clientWidth - 2};
    }""")
    assert stopped == {"stable": True, "interrupted": True, "animating": False, "jumped": True}, stopped

    assert not errors, errors
    assert not network, network
    browser.close()
    print(f"Smooth scroll: {movement['steps']} distinct positions across {movement['distance']}px. Runtime reduced motion canceled pan and detail animation.")
    print("Canvas guide: real drag moves the guide with the active station. Offscreen stations leave the note readable.")
    print("Selecting adjacent stations follows a continuous gold trail and reverses in place when interrupted. Timeline controls stay fixed as notes change.")
    print("PASS dated route with separate edit inbox, station hierarchy, year and keyboard navigation, drag, smooth scroll and fade, reduced motion, desktop split pane, zero external requests")
