"""Exercise production Mainline against the isolated, synthetic diary vault."""
import argparse
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument("--browser", required=True)
parser.add_argument("--output", default="../validation")
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
out = Path(args.output).resolve()
out.mkdir(parents=True, exist_ok=True)
routes = {
    "/": ("scripts/graph-preview.html", "text/html"),
    "/ui.mjs": (".tmp-resolution/ui.mjs", "text/javascript"),
    "/styles.css": ("styles.css", "text/css"),
    "/graph.json": ("scripts/fixtures/navigation-graph.json", "application/json")
}
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=args.browser)
    page = browser.new_page(viewport={"width": 1280, "height": 840}, reduced_motion="reduce", timezone_id="Asia/Shanghai")
    errors, external = [], []
    page.set_default_timeout(8000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    def intercept(route):
        url = urlparse(route.request.url)
        if url.netloc != "127.0.0.1:8765":
            external.append(url.netloc)
            route.abort()
            return
        if url.path in ("/mentions.jsonl", "/favicon.ico"):
            route.fulfill(body="", status=200)
        elif url.path in routes:
            path, mime = routes[url.path]
            route.fulfill(body=(root/path).read_bytes(), content_type=mime)
        else:
            route.fulfill(body="", status=404)
    page.route("**/*", intercept)
    page.goto("http://127.0.0.1:8765", wait_until="networkidle")
    button = lambda name: page.get_by_role("button", name=name, exact=True)
    label = lambda name: page.get_by_label(name, exact=True)
    state = lambda: page.evaluate("diaryPreview.service.load()")
    inbox = page.get_by_role("region", name="Review inbox", exact=True)
    timeline = page.get_by_role("region", name="Confirmed timeline", exact=True)

    def ready():
        expect(page.locator(".rpg-diary")).to_have_attribute("aria-busy", "false")

    def edit():
        if button("Edit mode").is_visible():
            button("Edit mode").click()
        expect(button("View mode")).to_be_visible()
        expect(inbox).to_be_visible()
        expect(timeline).to_be_visible()

    def view():
        if button("View mode").is_visible():
            button("View mode").click()
        expect(button("Edit mode")).to_be_visible()
        expect(inbox).not_to_be_visible()
        expect(timeline).to_be_visible()

    def scan():
        page.evaluate("""async () => {
            await diaryPreview.service.scan();
            await rpgTest.view.refreshDiary();
        }""")
        ready()

    def review(target):
        edit()
        for _ in range(len(state()["pending"]) + 1):
            if page.locator("[data-diary-review]").get_attribute("data-diary-review") == target:
                return
            if not button("Next candidate").is_enabled():
                while button("Previous candidate").is_enabled():
                    button("Previous candidate").click()
            else:
                button("Next candidate").click()
        raise AssertionError("Candidate not reachable: " + target)
    button("3 Mainline").click()
    expect(page.get_by_role("heading", name="No dated events yet", exact=True)).to_be_visible()
    view()
    for removed in ("Open Mainline.md", "Source folders", "Scan diaries"):
        expect(button(removed)).not_to_be_visible()
    # Local preview: opening the panel, the disclosure and the chooser must send nothing.
    edit()
    page.locator("summary", has_text="Find events in one diary").click()
    send = button("Send this diary for review")
    expect(send).to_be_disabled()
    label("Diary to send").select_option("Diary/2026-03-10.md")
    assert not page.evaluate("window.diaryDiscoveryCalls || 0")
    send.click()
    ready()
    assert page.evaluate("diaryDiscoveryCalls") == 1 and not state()["events"]
    scan()
    initial = state()
    assert initial["events"] == [] and len(initial["pending"]) >= 4
    assert page.evaluate("!Object.hasOwn(diaryPreview.state(),'Demo panel/mainline/Mainline.md')")
    assert all(c["path"].startswith("Diary/") and "准备投稿" not in c["quote"] for c in initial["pending"])
    target = next(c for c in initial["pending"] if c["path"].endswith("2026-03-10.md"))
    review(target["id"])
    expect(label("Event date")).to_have_value("2026-03-09")
    button("Open source: " + target["path"]).click()
    assert page.evaluate("diaryOpened") == target["path"]
    page.screenshot(path=str(out/"diary-review.png"), full_page=True)
    title = "Paper acceptance arrived"
    # A delayed AI response must not overwrite edits made after the request was sent.
    page.evaluate("""() => {rpgTest.view.plugin.suggestDiary = () => new Promise(resolve => {
      window.finishSuggestion = () => resolve({title:'Stale title',category:'achievement',importance:'ordinary'});
    });}""")
    page.locator("summary", has_text="Optional AI suggestion").click()
    button("Send excerpt for an AI suggestion").click()
    label("Event title").fill(title)
    page.evaluate("window.finishSuggestion()")
    expect(page.get_by_role("status").filter(has_text="Suggestion skipped")).to_be_visible()
    expect(label("Event title")).to_have_value(title)
    label("Event date").fill("2025-02-30")
    button("Confirm event").click()
    expect(label("Event date")).to_be_focused()
    assert not state()["events"]
    label("Event date").fill("2026-03-09")
    label("Event importance").select_option("milestone")
    view()
    expect(label("Event title")).not_to_be_visible()
    edit()
    expect(label("Event title")).to_have_value(title)
    button("2 Equipment").click()
    button("3 Mainline").click()
    expect(label("Event title")).to_have_value(title)
    page.evaluate("rpgTest.view.flushViewState()")
    page.reload(wait_until="networkidle")
    button("3 Mainline").click()
    expect(button("View mode")).to_be_visible()
    expect(inbox).to_be_visible()
    expect(label("Event title")).to_have_value(title)
    page.evaluate("window.diaryFailWrite=true")
    button("Confirm event").click()
    expect(page.get_by_role("alert")).to_contain_text("Simulated write failure")
    expect(label("Event title")).to_have_value(title)
    assert not state()["events"]
    page.evaluate("window.diaryFailWrite=false")
    button("Confirm event").evaluate("(b)=>{const form=b.form;form.requestSubmit();form.requestSubmit();}")
    ready()
    first = state()["events"]
    assert len(first) == 1 and first[0]["title"] == title and first[0]["importance"] == "milestone"
    # Attach a second diary's evidence to the confirmed event without overwriting curated fields.
    page.evaluate("diaryPreview.put('Diary/2026-03-11.md','今天我收到了论文的正式录用通知。')")
    scan()
    same = next(c for c in state()["pending"] if c["path"].endswith("2026-03-11.md"))
    review(same["id"])
    label("Merge with").select_option(first[0]["id"])
    button("Merge evidence").click()
    ready()
    after = state()["events"]
    assert len(after) == 1 and len(after[0]["sources"]) == 2 and after[0]["title"] == title
    pending = state()["pending"]
    hide = next(c for c in pending if c["date"])
    review(hide["id"])
    button("Dismiss candidate").click()
    ready()
    scan()
    assert hide["id"] not in [c["id"] for c in state()["pending"]]
    for c in state()["pending"]:
        review(c["id"])
        button("Confirm event").click()
        ready()
    events = state()["events"]
    undated = next(c for c in events if not c["date"])
    edit()
    expect(inbox.get_by_role("heading", name="Date to confirm", exact=True)).to_be_visible()
    expect(timeline.locator("[data-diary-event]")).to_have_count(sum(bool(c["date"]) for c in events))
    label("Timeline year").select_option("2025")
    undated_button = inbox.get_by_role("button", name="Set date for: " + undated["title"], exact=True)
    undated_button.click()
    date_field = label("Confirmed event date")
    expect(date_field).to_be_focused()
    button("Open source: " + undated["path"]).click()
    assert page.evaluate("diaryOpened") == undated["path"]
    date_field.fill("2026-02-30")
    button("Save date").click()
    expect(date_field).to_be_focused()
    assert any(c["id"] == undated["id"] and not c["date"] for c in state()["events"])
    date_field.fill("2026-08-14")
    page.evaluate("rpgTest.view.flushViewState()")
    page.reload(wait_until="networkidle")
    button("3 Mainline").click()
    expect(button("View mode")).to_be_visible()
    expect(date_field).to_have_value("2026-08-14")
    expect(label("Timeline year")).to_have_value("2025")
    page.evaluate("window.diaryFailWrite=true")
    button("Save date").click()
    expect(page.get_by_role("alert")).to_contain_text("Simulated write failure")
    expect(date_field).to_have_value("2026-08-14")
    page.evaluate("window.diaryFailWrite=false")
    button("Save date").click()
    ready()
    dated = next(c for c in state()["events"] if c["id"] == undated["id"])
    assert dated["date"] == "2026-08-14" and dated["sources"] == undated["sources"]
    assert dated["title"] == undated["title"] and len(state()["events"]) == len(events)
    expect(undated_button).not_to_be_visible()
    view()
    expect(button("View event: " + dated["title"])).to_have_attribute("aria-pressed", "true")
    expect(timeline.locator("[data-diary-event]")).to_have_count(len(events))
    label("Timeline year").select_option("2026")
    assert all("2026" in e for e in page.locator(".rd-stop .rd-date").all_text_contents())
    label("Timeline year").select_option("")
    button("View event: " + title).click()
    event_detail = page.get_by_role("complementary", name="Event detail")
    more_evidence = event_detail.locator("details.rd-more-evidence")
    summary = more_evidence.locator("summary")
    expect(event_detail.get_by_role("blockquote").filter(visible=True)).to_have_count(1)
    expect(more_evidence).not_to_have_attribute("open", "")
    summary.focus()
    summary.press("Enter")
    expect(event_detail.get_by_role("blockquote").filter(visible=True)).to_have_count(2)
    button("Open source: " + same["path"]).click()
    assert page.evaluate("diaryOpened") == same["path"]
    summary.click()
    expect(event_detail.get_by_role("blockquote").filter(visible=True)).to_have_count(1)
    overlapping_years = timeline.evaluate("""el => Array.from(el.querySelectorAll('.rd-map-chapter')).flatMap(chapter => {
        const heading = chapter.querySelector('.rd-year');
        const bounds = heading.getBoundingClientRect();
        const overlap = Array.from(chapter.querySelectorAll('.rd-row-body')).some(card => {
            if (Number(getComputedStyle(card).opacity) < .1) return false;
            const box = card.getBoundingClientRect();
            return box.left < bounds.right && box.right > bounds.left && box.top < bounds.bottom && box.bottom > bounds.top;
        });
        return overlap ? [heading.textContent] : [];
    })""")
    assert not overlapping_years, f"Year headings overlap visible event titles: {overlapping_years}"
    page.screenshot(path=str(out/"diary-timeline.png"), full_page=True)
    # Keep confirmed events (and their original evidence) when a diary is removed.
    page.evaluate("(p)=>diaryPreview.put(p,'今天在整理笔记。')", target["path"])
    scan()
    expect(button("Open source: " + target["path"])).to_be_enabled()
    assert target["path"] in state()["missing"]
    page.evaluate("(p)=>diaryPreview.del(p)", target["path"])
    scan()
    assert target["path"] in state()["missing"] and len(state()["events"]) == len(events)
    expect(button("Open source: " + target["path"])).to_be_disabled()
    page.evaluate("diaryPreview.put('Diary/2025-03-01.md','今天我终于坐上了前往海岛的夜班车。')")
    edit()
    button("Find more local passages").click()
    ready()
    leads = state()["pending"]
    assert any(x.get("origin") == "passage" and "夜班车" in x["quote"] for x in leads)
    button("Find more local passages").click()
    ready()
    assert len(state()["pending"]) == len(leads)

    # A single curve spans each pair of beacons even across chapter and importance changes.
    view()
    geometry = """el => {
        const nodes = [...el.querySelectorAll('.rd-station .rd-beacon')];
        const edges = [...el.querySelectorAll('.rd-route-base')], lit = [...el.querySelectorAll('.rd-route-lit')];
        if (edges.length !== nodes.length - 1 || edges.length !== lit.length || !edges.length) return false;
        const gap = (edge, offset, node) => {
            const p = edge.getPointAtLength(offset).matrixTransform(edge.getScreenCTM());
            const b = node.getBoundingClientRect();
            return Math.hypot(p.x - b.left - b.width / 2, p.y - b.top - b.height / 2);
        };
        return edges.every((edge, i) => {
            const path = edge.getAttribute('d');
            return path && path.split('C').length === 2 && path === lit[i].getAttribute('d') &&
                getComputedStyle(edge).stroke !== 'none' && getComputedStyle(lit[i]).stroke !== 'none' &&
                gap(edge, 0, nodes[i]) < .6 && gap(edge, edge.getTotalLength(), nodes[i + 1]) < .6;
        });
    }"""
    assert timeline.evaluate(geometry)
    page.emulate_media(reduced_motion="no-preference")
    beacons = timeline.locator(".rd-station .rd-beacon")
    assert beacons.count() >= 3
    beacons.first.click()
    first_line = timeline.locator(".rd-route-lit").first
    expect(first_line).to_have_attribute("visibility", "hidden")
    beacons.nth(1).click()
    page.wait_for_function("""() => {
        const p = document.querySelector('.rd-route-lit');
        const fraction = parseFloat(p.getAttribute('stroke-dasharray'));
        return fraction > 0 && fraction < 1;
    }""")
    expect(first_line).to_have_attribute("stroke-dasharray", "none")
    anchor = beacons.nth(1).bounding_box()
    x, y = anchor["x"] + anchor["width"] / 2, anchor["y"] + anchor["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x - 56, y + 42, steps=6)
    expect(timeline.locator(".is-elastic")).to_have_count(1)
    assert timeline.evaluate(geometry)
    page.mouse.up()
    assert timeline.evaluate("""async el => {
        const aligned = """ + geometry + """;
        const limit = performance.now() + 2500;
        let frames = 0;
        while (el.querySelector('.is-elastic') && performance.now() < limit) {
            await new Promise(requestAnimationFrame);
            if (!aligned(el)) return false;
            frames++;
        }
        return frames > 1 && !el.querySelector('.is-elastic');
    }""")
    timeline.locator(".rd-map-track").evaluate("el => el.style.setProperty('--rd-cell','185.5px')")
    page.wait_for_function("(" + geometry + ")(document.querySelector('.rd-map-track'))")
    print("PASS Mainline continuity across mixed-width links, highlight sweep, drag, rebound and track resize.")
    assert not errors, errors
    assert not external, external
    browser.close()
    print("PASS production Mainline: view/edit separation, confirmed date repair, retry, merge, draft and mode restore, source loss, year filter, zero external requests.")
