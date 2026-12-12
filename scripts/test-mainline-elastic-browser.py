"""Check desktop pointer gestures and spring return in the offline Mainline demo."""

import argparse
import re
from math import dist
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--browser", required=True)
parser.add_argument("--demo", default="previews/mainline-demo.html")
parser.add_argument("--stretch-shot", default="previews/mainline-stretch.png")
parser.add_argument("--rest-shot")
args = parser.parse_args()
url = Path(args.demo).resolve().as_uri()
elastic = re.compile(r"\bis-elastic\b")
measure_curve = """marker => {
    const station = marker.closest('.rd-station');
    const svg = station.querySelector('.rd-bent-route');
    const box = marker.getBoundingClientRect();
    const center = [box.left + box.width / 2, box.top + box.height / 2];
    if (!svg || getComputedStyle(svg).display === 'none') return {center};
    const before = svg.querySelector('.rd-bent-before');
    const after = svg.querySelector('.rd-bent-after');
    const point = (path, distance) => {
        const local = path.getPointAtLength(distance);
        const screen = local.matrixTransform(path.getScreenCTM());
        return [screen.x, screen.y];
    };
    const beforeLength = before.getTotalLength();
    const afterLength = after.getTotalLength();
    const assessHalo = (selector, comparisons) => {
        const path = svg.querySelector(selector);
        if (!path) return null;
        const style = getComputedStyle(path);
        const opacity = Number(style.opacity) * Number(style.strokeOpacity);
        const visible = opacity > 0 && style.visibility === 'visible' && style.display !== 'none';
        let gap = 0;
        for (const [reference, length, offset] of comparisons) {
            for (const number of [0, .25, .5, .75, 1]) {
                const [x, y] = point(reference, number * length);
                const [haloX, haloY] = point(path, offset + number * length);
                gap = Math.max(gap, Math.hypot(x - haloX, y - haloY));
            }
        }
        return {visible, opacity, width: parseFloat(style.strokeWidth), color: style.stroke, gap};
    };
    const activeHalo = station.dataset.trail === 'active' ? {
        base: assessHalo('.rd-bent-base-halo', [[before, beforeLength, 0], [after, afterLength, beforeLength]]),
        visited: assessHalo('.rd-bent-halo-before', [[before, beforeLength, 0]]),
        ahead: assessHalo('.rd-bent-halo-after', []),
        visitedColor: getComputedStyle(before).stroke,
        aheadColor: getComputedStyle(after).stroke,
    } : null;
    return {
        center, left: point(before, 0), right: point(after, afterLength),
        before: point(before, beforeLength), after: point(after, 0), activeHalo,
    };
}"""


def center(locator):
    box = locator.bounding_box()
    assert box is not None
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


def start_drag(page, beacon, offset_x, offset_y):
    x, y = center(beacon)
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + offset_x, y + offset_y, steps=6)
    return x, y


def observe_release(beacon):
    beacon.evaluate("""marker => {
        const measure = """ + measure_curve + """;
        window.springRelease = new Promise(resolve => {
            document.addEventListener('pointerup', () => {
                const start = performance.now();
                const trace = [];
                const sample = () => {
                    trace.push(measure(marker));
                    if (marker.closest('.is-elastic') && performance.now() - start < 1800) {
                        requestAnimationFrame(sample);
                    } else {
                        resolve(trace);
                    }
                };
                requestAnimationFrame(sample);
            }, { once: true, capture: true });
        });
    }""")


def check_curve(sample, edges=None):
    assert "before" in sample, ("The bent SVG is not visible", sample)
    gap = max(dist(sample["center"], sample["before"]), dist(sample["center"], sample["after"]))
    assert gap <= 1, ("The path separated from the marker", gap, sample)
    if edges:
        shift = max(dist(sample["left"], edges[0]), dist(sample["right"], edges[1]))
        assert shift <= 1, ("The outer ends moved", shift, sample)
    return gap


def check_active_halo(sample):
    halo = sample["activeHalo"]
    assert halo and halo["base"] and halo["visited"] and halo["ahead"], halo
    assert not halo["ahead"]["visible"], halo
    assert halo["visited"]["color"] == halo["visitedColor"], halo
    assert halo["base"]["color"] == halo["aheadColor"], halo
    assert halo["visitedColor"] != halo["aheadColor"], halo
    for band in (halo["base"], halo["visited"]):
        assert band["visible"] and 7.9 <= band["width"] <= 8.1, band
        assert abs(band["opacity"] - .25) <= .01 and band["gap"] <= 1, band
    return max(halo["base"]["gap"], halo["visited"]["gap"])


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True, executable_path=args.browser)
    page = browser.new_page(viewport={"width": 1440, "height": 1024}, reduced_motion="no-preference")
    errors = []
    network = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: network.append(request.url) if request.url.startswith(("http:", "https:")) else None)
    page.goto(url, wait_until="networkidle")
    route = page.get_by_role("region", name="Event route", exact=True)
    viewport_position = lambda: route.evaluate("el => el.scrollLeft")
    latest = page.get_by_role("button", name="View event: 与社区合作完成第一期数字档案", exact=True)
    neighbor = page.get_by_role("button", name="View event: 让展览首次支持无障碍导览", exact=True)
    beacon = neighbor.locator(".rd-beacon")
    station = neighbor.locator("xpath=..")

    expect(latest).to_have_attribute("aria-pressed", "true")
    expect(beacon).to_be_in_viewport()
    assert route.evaluate("el => getComputedStyle(el).scrollbarWidth") == "none"
    scroll_before = viewport_position()
    anchor_x, anchor_y = start_drag(page, beacon, -90, 46)
    moved_x, moved_y = center(beacon)
    expect(station).to_have_class(elastic)
    expect(station.locator(".rd-elastic-thread")).to_be_visible()
    assert moved_x < anchor_x - 32 and moved_y > anchor_y + 14, (anchor_x, anchor_y, moved_x, moved_y)
    assert abs(viewport_position() - scroll_before) <= 1
    first_curve = beacon.evaluate(measure_curve)
    fixed_edges = (first_curve["left"], first_curve["right"])
    worst_gap = check_curve(first_curve)

    # Eliminate pointer deflection without releasing the mouse, then pull back out.
    page.mouse.move(anchor_x, anchor_y, steps=5)
    returned_while_held = beacon.evaluate(measure_curve)
    assert dist(returned_while_held["center"], (anchor_x, anchor_y)) <= 1
    worst_gap = max(worst_gap, check_curve(returned_while_held, fixed_edges))
    page.mouse.move(anchor_x - 90, anchor_y + 46, steps=5)
    moved_x, moved_y = center(beacon)
    worst_gap = max(worst_gap, check_curve(beacon.evaluate(measure_curve), fixed_edges))

    observe_release(beacon)
    page.mouse.up()
    trace = page.evaluate("window.springRelease")
    expect(station).not_to_have_class(elastic)
    assert len(trace) >= 5, trace
    assert any(moved_x + 4 < frame["center"][0] < anchor_x - 4 for frame in trace), trace
    overshoot = max(frame["center"][0] for frame in trace) - anchor_x
    animated_curves = [frame for frame in trace if "before" in frame]
    assert len(animated_curves) >= 4
    worst_gap = max(worst_gap, *(check_curve(frame, fixed_edges) for frame in animated_curves))
    assert overshoot > 1, ("The marker never passed the anchor", overshoot, trace)
    end_x, end_y = center(beacon)
    assert abs(end_x - anchor_x) <= 2 and abs(end_y - anchor_y) <= 2, (end_x, end_y)
    expect(latest).to_have_attribute("aria-pressed", "true")
    assert abs(viewport_position() - scroll_before) <= 1

    # Drag the selected event itself, where the gold halo meets its preceding segment.
    latest_beacon = latest.locator(".rd-beacon")
    latest_beacon.click()
    active_station = latest.locator("xpath=..")
    seam = active_station.evaluate("""el => {
        const previous = el.previousElementSibling;
        const activeTrail = getComputedStyle(el, '::after');
        const previousTrail = getComputedStyle(previous, '::after');
        return previous.dataset.trail === 'passed' && el.dataset.trail === 'active' &&
            activeTrail.visibility === 'visible' && activeTrail.maskImage !== 'none' &&
            previousTrail.visibility === 'visible' && previousTrail.backgroundColor === activeTrail.backgroundColor &&
            Math.abs(previous.getBoundingClientRect().right - el.getBoundingClientRect().left) < 1;
    }""")
    assert seam, "Resting gold halo and preceding segment do not meet"
    if args.rest_shot:
        page.screenshot(path=str(Path(args.rest_shot).resolve()), full_page=True)
    start_drag(page, latest_beacon, -100, -50)
    held = latest_beacon.evaluate(measure_curve)
    worst_halo_gap = check_active_halo(held)
    screenshot = Path(args.stretch_shot).resolve()
    screenshot.parent.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(screenshot), full_page=True)
    observe_release(latest_beacon)
    page.mouse.up()
    active_trace = [frame for frame in page.evaluate("window.springRelease") if "before" in frame]
    assert len(active_trace) >= 5
    held_ends = (held["left"], held["right"])
    for frame in active_trace:
        check_curve(frame, held_ends)
        worst_halo_gap = max(worst_halo_gap, check_active_halo(frame))
    expect(latest).to_have_attribute("aria-pressed", "true")

    # The first marker can settle while another marker is grabbed.
    neighbor_anchor = start_drag(page, beacon, -80, 36)
    page.mouse.up()
    latest_anchor = start_drag(page, latest_beacon, -58, -30)
    returning = route.locator(".rd-station.is-elastic")
    expect(returning).to_have_count(2)
    page.mouse.up()
    expect(returning).to_have_count(0)
    for marker, anchor in ((beacon, neighbor_anchor), (latest_beacon, latest_anchor)):
        assert all(abs(end - start) <= 2 for end, start in zip(center(marker), anchor)), anchor
    expect(latest).to_have_attribute("aria-pressed", "true")

    # A drag-free pointer release on the same beacon must still select the event.
    beacon.click()
    expect(neighbor).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_role("complementary", name="Event detail")).to_contain_text("让展览首次支持无障碍导览")
    page.emulate_media(reduced_motion="reduce")
    anchor_x, anchor_y = start_drag(page, beacon, 70, 28)
    expect(station).to_have_class(elastic)
    assert center(beacon)[0] > anchor_x + 24
    page.mouse.up()
    # Reduced motion still follows the pointer and returns before the next rendered frame.
    assert station.evaluate("el => !el.classList.contains('is-elastic')")
    end_x, end_y = center(beacon)
    assert abs(end_x - anchor_x) <= 2 and abs(end_y - anchor_y) <= 2, (end_x, end_y)
    expect(neighbor).to_have_attribute("aria-pressed", "true")

    # Although the scrollbar is hidden, the background still accepts horizontal panning.
    background = route.evaluate("""viewport => {
        const frame = viewport.getBoundingClientRect();
        for (const inset of [8, 20, 36, 54]) {
            for (let x = frame.left + 5; x < frame.right - 110; x += 4) {
                const y = frame.top + inset;
                const target = document.elementFromPoint(x, y);
                if (target && viewport.contains(target) && !target.closest('.rd-beacon,.rd-row-body,.rd-year')) return [x, y];
            }
        }
        return null;
    }""")
    assert background is not None, "No visibly empty map point was available for the pan gesture"
    background_x, background_y = background
    initial_scroll = viewport_position()
    page.mouse.move(background_x, background_y)
    page.mouse.down()
    page.mouse.move(background_x + 100, background_y, steps=7)
    page.mouse.up()
    assert initial_scroll - viewport_position() > 60
    expect(neighbor).to_have_attribute("aria-pressed", "true")

    assert not errors, errors
    assert not network, network
    browser.close()
    print(f"PASS SVG joins at the marker during dragging and spring return, maximum gap {worst_gap:.2f}px. Outer ends stay fixed. Hidden scrollbar still pans from map background.")
    print(f"PASS selected station halo follows both route segments through {len(active_trace)} frames, maximum gap {worst_halo_gap:.2f}px. Gold ends at the active marker.")
    print(f"PASS desktop elastic markers, tether, click suppression, {len(trace)} return frames with {overshoot:.1f}px overshoot, independent returns, immediate reduced-motion return")
