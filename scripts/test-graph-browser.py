"""Production view regression in an Obsidian adapter: real notes and controlled graphs."""
import argparse
import json
from pathlib import Path, PurePosixPath
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--browser', required=True)
parser.add_argument('--output', default='../validation')
parser.add_argument('--fixture', default='../validation/technology-graph.json')
parser.add_argument('--mentions', help='Optional JSONL or JSON array of evidence mentions for the real graph fixture')
parser.add_argument('--source-root', help='Optional local source copy used to verify every evidence quotation')
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
output = Path(args.output).resolve()
output.mkdir(parents=True, exist_ok=True)
real_mentions = None
verified_sources = 0
if args.mentions:
    text = Path(args.mentions).read_text(encoding='utf-8-sig').strip()
    real_mentions = json.loads(text) if text.startswith('[') else [json.loads(line) for line in text.split('\n') if line.strip()]
    assert isinstance(real_mentions, list) and real_mentions
if args.source_root:
    assert real_mentions is not None, '--source-root requires --mentions'
    source_root = Path(args.source_root).resolve()
    source_texts = {}
    for mention in real_mentions:
        path = PurePosixPath(mention['filePath'].replace('\\', '/'))
        assert not path.is_absolute() and '..' not in path.parts and ':' not in str(path)
        parts = path.parts[1:] if path.parts[0] == source_root.name else path.parts
        source = source_root.joinpath(*parts).resolve()
        assert source.is_relative_to(source_root) and source.is_file()
        if source not in source_texts:
            source_texts[source] = source.read_text(encoding='utf-8-sig')
        assert mention['evidence'] in source_texts[source], f"Evidence mismatch for {mention['id']}"
        verified_sources += 1
report = {'evidenceQuotesVerified': verified_sources}

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=args.browser)
    errors = []

    def settle(page):
        page.wait_for_function('window.rpgTest?.view?.force && (rpgTest.view.layoutPaused || rpgTest.view.force.simulation.alpha() < 0.001)')

    def open_page(fixture, mobile=False, graph_data=None, mentions=None):
        context = browser.new_context(viewport={'width': 390 if mobile else 1440, 'height': 1000},
                                      reduced_motion='reduce' if mobile else 'no-preference')
        page = context.new_page()
        routes = {
            '/': (root / 'scripts/graph-preview.html', 'text/html'),
            '/styles.css': (root / 'styles.css', 'text/css'),
            '/ui.mjs': (root / '.tmp-resolution/ui.mjs', 'text/javascript'),
            '/graph.json': (Path(fixture).resolve(), 'application/json'),
        }

        def intercept(route):
            if urlparse(route.request.url).path == '/mentions.jsonl' and mentions is not None:
                route.fulfill(body='\n'.join(json.dumps(mention) for mention in mentions), content_type='application/x-ndjson')
                return
            if urlparse(route.request.url).path == '/graph.json' and graph_data is not None:
                route.fulfill(body=json.dumps(graph_data), content_type='application/json')
                return
            asset = routes.get(urlparse(route.request.url).path)
            if asset:
                route.fulfill(body=asset[0].read_bytes(), content_type=asset[1])
            else:
                route.fulfill(status=404, body='')

        page.route('http://127.0.0.1:8765/**', intercept)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto('http://127.0.0.1:8765')
        page.wait_for_load_state('networkidle')
        page.get_by_role('button', name='Edit mode', exact=True).click()
        page.get_by_role('button', name='2D', exact=True).click()
        settle(page)
        page.evaluate('''() => { rpgTest.view.app.workspace = {openLinkText: async (path, source, newLeaf) => {
          if (window.graphFailOpen) throw Error('Simulated source open failure');
          window.graphOpenedNotes ??= []; graphOpenedNotes.push({path, source, newLeaf});
        }}; }''')
        return page

    def ids(page):
        return page.locator('.rpg-tech-node').evaluate_all('(els)=>els.map(el=>el.dataset.id)')

    def node(page, node_id):
        return page.locator(f'.rpg-tech-node[data-id="{node_id}"]')

    def click_node(page, node_id):
        node(page, node_id).click()
        settle(page)

    def home(page):
        page.get_by_role('navigation', name='Technology path').get_by_role('button', name='All technologies', exact=True).click()
        settle(page)

    def positions(page):
        return page.evaluate('Object.fromEntries(rpgTest.view.force.nodes.map(n=>[n.id,[n.x,n.y]]))')

    def bounded_graph(page):
        sizes = page.evaluate('''() => {
          const canvas = document.querySelector('.rpg-dag-canvas');
          const detail = document.querySelector('.rpg-tech-detail');
          return {canvas: canvas.getBoundingClientRect().height,
            detail: detail.getBoundingClientRect().height,
            expected: Math.max(420, Math.min(680, innerHeight - 260))};
        }''')
        assert abs(sizes['canvas'] - sizes['expected']) <= 2, sizes
        assert abs(sizes['detail'] - sizes['canvas']) <= 2, sizes

    def drag(page, node_id, dx=24, dy=-12):
        box = node(page, node_id).bounding_box()
        x, y = box['x']+box['width']/2, box['y']+box['height']/2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x+dx, y+dy, steps=8)
        page.mouse.up()

    real = open_page(args.fixture, mentions=real_mentions)
    real_concepts = real.evaluate('Object.fromEntries(rpgTest.view.graphNav.byId)')
    real_edges = real.evaluate('rpgTest.view.graph.edges')
    def main_topics(node_ids, parent=None):
        organized_details = parent is not None and (real_concepts[parent].get('organizationRole') == 'topic' or (real_concepts[parent].get('origin') == 'inferred' and real_concepts[parent]['type'] == 'topic') or any(edge['type'] == 'grouped_under' and edge['target'] == parent for edge in real_edges))
        return [node_id for node_id in node_ids if organized_details or real_concepts[node_id].get('organizationRole') or real_concepts[node_id].get('origin') == 'inferred' or (
            real_concepts[node_id].get('displayTier') != 'detail' and (real_concepts[node_id].get('primaryEvidenceCount') is None or real_concepts[node_id]['primaryEvidenceCount'] > 0 or real_concepts[node_id]['type'] in ['domain', 'task']))]
    expected_roots = main_topics(real.evaluate('rpgTest.view.graphNav.roots'))
    assert set(ids(real)) == set(expected_roots)
    real.screenshot(path=str(output / 'hierarchy-real-home.png'), full_page=True)
    all_ids = real.evaluate('rpgTest.view.graph.concepts.map(c=>c.id)')
    assert real.evaluate('rpgTest.view.graph.concepts.every(c=>rpgTest.view.graphNav.pathTo(c.id).length > 0)')
    branch = real.evaluate('(roots)=>roots.find(id=>rpgTest.view.graphNav.children.get(id)?.length)', expected_roots)
    assert branch
    children = main_topics(real.evaluate('(id)=>rpgTest.view.graphNav.level(id)', branch), branch)
    name = real.evaluate('(id)=>rpgTest.view.graphNav.byId.get(id).name', branch)
    real.get_by_role('searchbox').fill(name)
    real.get_by_role('button', name='Fit graph', exact=True).click()
    settle(real)
    click_node(real, branch)
    assert set(ids(real)) == set(children)
    bounded_graph(real)
    real.screenshot(path=str(output / 'hierarchy-real-children.png'), full_page=True)
    home(real)
    assert set(ids(real)) == set(expected_roots)
    print(f'PASS graph fixture: {len(all_ids)} entities, {len(expected_roots)} roots, all reachable; direct-child drill-down and back')

    if real_mentions is not None:
        assert real.evaluate('rpgTest.view.mentions.length') == len(real_mentions), 'evidence must arrive through the preview service entry point'
        observed = [concept for concept in real_concepts.values() if concept.get('origin') != 'inferred' and concept['evidenceCount'] > 0]
        parent_map = real.evaluate('Object.fromEntries(rpgTest.view.graphNav.parents)')
        child_map = real.evaluate('Object.fromEntries(rpgTest.view.graphNav.children)')
        mentions_by_concept = {}
        for mention in real_mentions:
            mentions_by_concept.setdefault(mention['conceptId'], []).append(mention)
        shared_nodes = [concept for concept in observed if len(parent_map.get(concept['id'], [])) > 1 and not child_map.get(concept['id']) and mentions_by_concept.get(concept['id'])]
        assert shared_nodes, 'the real fixture must retain a shared observed leaf'
        shared = next((concept for concept in shared_nodes if concept['name'] == 'U-Net'), shared_nodes[0])

        def locate_real(page, concept_id, query=None):
            search = page.get_by_role('searchbox')
            search.fill(query or real_concepts[concept_id]['name'])
            page.locator(f'.rpg-graph-search-result[data-concept-id="{concept_id}"]').click()
            settle(page)
            assert page.evaluate('rpgTest.view.selectedId') == concept_id
            assert node(page, concept_id).is_visible()

        shared_paths = []
        for parent in parent_map[shared['id']][:2]:
            path = real.evaluate('(id)=>rpgTest.view.graphNav.pathTo(id)', parent) + [shared['id']]
            assert len(path) >= 2
            home(real)
            for ancestor in path[:-1]:
                click_node(real, ancestor)
            click_node(real, shared['id'])
            assert real.evaluate('rpgTest.view.breadcrumb') == path[:-1]
            assert real.locator('.rpg-tech-detail h3').inner_text() == shared['name']
            assert real.get_by_role('combobox', name='Filter by technology type').input_value() == 'overview'
            shared_paths.append(path)
        assert shared_paths[0][-2] != shared_paths[1][-2]
        quotes = {mention['evidence'] for mention in mentions_by_concept[shared['id']]}
        real.locator('.rpg-tech-disclosure > summary', has_text='Evidence trail').click()
        rendered_quotes = real.locator('.rpg-evidence-item > span').all_text_contents()
        assert rendered_quotes and all(quote in quotes for quote in rendered_quotes)
        source_button = real.locator('.rpg-evidence-source').first
        source_path = source_button.get_attribute('title')
        assert source_path in {mention['filePath'] for mention in mentions_by_concept[shared['id']]}
        source_button.click()
        assert real.evaluate('graphOpenedNotes.at(-1)') == {'path': source_path, 'source': '', 'newLeaf': False}
        real.screenshot(path=str(output / 'hierarchy-real-evidence.png'), full_page=True)

        shared_branches = [concept for concept in observed if len(parent_map.get(concept['id'], [])) > 1 and child_map.get(concept['id'])]
        shared_branch = next((concept for concept in shared_branches if concept['name'] == 'U-Net'), None)
        shared_branch_paths = []
        if shared_branch:
            for parent in parent_map[shared_branch['id']][:2]:
                path = real.evaluate('(id)=>rpgTest.view.graphNav.pathTo(id)', parent) + [shared_branch['id']]
                home(real)
                for ancestor in path:
                    click_node(real, ancestor)
                assert real.evaluate('rpgTest.view.breadcrumb') == path
                assert real.locator('.rpg-tech-detail h3').inner_text() == shared_branch['name']
                assert set(ids(real)) == set(main_topics(child_map[shared_branch['id']], shared_branch['id']))
                assert real.get_by_role('combobox', name='Filter by technology type').input_value() == 'overview'
                shared_branch_paths.append(path)
            assert shared_branch_paths[0][-2] != shared_branch_paths[1][-2]
            real.screenshot(path=str(output / 'hierarchy-real-shared-branch.png'), full_page=True)

        alias_match = None
        for concept in [shared] + observed:
            for alias in concept.get('aliases', []):
                if alias and real.evaluate('(query)=>rpgTest.view.graphNav.search(query)[0]?.id', alias) == concept['id']:
                    alias_match = (concept['id'], alias)
                    break
            if alias_match:
                break
        assert alias_match, 'the real fixture must provide an observed name alias'
        locate_real(real, alias_match[0], alias_match[1])

        home(real)
        organizer_id = next((node_id for node_id in expected_roots if real_concepts[node_id].get('origin') == 'inferred'), None)
        assert organizer_id
        click_node(real, organizer_id)
        assert real.locator('.rpg-detail-eyebrow').inner_text() == 'Organizing topic'
        assert real.locator('.rpg-score-value').count() == 0
        assert real.locator('.rpg-topic-supports button').count() > 0
        assert real.locator('.rpg-topic-sources .rpg-evidence-source').count() > 0
        real.screenshot(path=str(output / 'hierarchy-real-organizing-topic.png'), full_page=True)

        home(real)
        relation = next((edge for edge in real_edges if edge['type'] == 'related' and edge.get('origin') == 'derived' and edge.get('reason')
                         and edge['source'] in expected_roots and edge['target'] in expected_roots and edge.get('evidenceMentionIds')), None)
        assert relation, 'the real fixture must expose a sourced sibling-domain relation'
        line = real.locator(f'.rpg-dag-edge[data-source="{relation["source"]}"][data-target="{relation["target"]}"]')
        line.focus()
        real.keyboard.press('Enter')
        assert real.get_by_role('complementary', name='Connection details').is_visible()
        assert real.locator('.rpg-topic-summary').inner_text() == relation['reason']
        assert real.locator('.rpg-topic-provenance').inner_text() == 'Connected through shared evidence.'
        relation_quotes = {mention['evidence'] for mention in real_mentions if mention['id'] in relation['evidenceMentionIds']}
        displayed = real.locator('.rpg-evidence-item > span').all_text_contents()
        assert displayed and all(quote in relation_quotes for quote in displayed)
        real.screenshot(path=str(output / 'hierarchy-real-relation.png'), full_page=True)

        actual_mobile = open_page(args.fixture, mobile=True, mentions=real_mentions)
        assert actual_mobile.get_by_role('combobox', name='Filter by technology type').input_value() == 'overview'
        locate_real(actual_mobile, alias_match[0], alias_match[1])
        assert actual_mobile.evaluate('document.documentElement.scrollWidth <= innerWidth')
        actual_mobile.locator('.rpg-tech-disclosure > summary', has_text='Evidence trail').click()
        mobile_source = actual_mobile.locator('.rpg-evidence-source').first
        mobile_source_path = mobile_source.get_attribute('title')
        mobile_source.click()
        assert actual_mobile.evaluate('graphOpenedNotes.at(-1)') == {'path': mobile_source_path, 'source': '', 'newLeaf': False}
        actual_mobile.screenshot(path=str(output / 'hierarchy-real-mobile-evidence.png'), full_page=True)
        actual_mobile.context.close()
        report['realProvenance'] = {
            'loadedMentions': len(real_mentions), 'observedConcepts': len(observed), 'allConceptsReachable': True,
            'sharedConceptId': shared['id'], 'sharedRoutes': shared_paths, 'aliasConceptId': alias_match[0],
            'sharedBranchConceptId': shared_branch['id'] if shared_branch else None, 'sharedBranchRoutes': shared_branch_paths,
            'sourceLinkVerified': True, 'organizingTopicVerified': True, 'derivedRelationVerified': True,
            'mobileVerified': True,
        }
        print('PASS real provenance through the normal service entry: shared routes, aliases, exact source quotations, source actions, organizing topics, derived relations and mobile')
    real.context.close()

    fixture = root / 'scripts/fixtures/navigation-graph.json'
    page = open_page(fixture)
    assert page.get_by_role('combobox', name='Filter by technology type').input_value() == 'overview'
    collection = page.evaluate('rpgTest.view.graphNav.unclassifiedId')
    assert set(ids(page)) == {'cv', 'dl', collection}
    assert page.get_by_role('button', name='Back', exact=True).is_disabled()
    page.screenshot(path=str(output / 'hierarchy-home.png'), full_page=True)
    before = positions(page)
    drag(page, 'cv', 75, 35)
    settle(page)
    assert page.evaluate('rpgTest.view.breadcrumb') == []
    assert any(positions(page)[k] != v for k, v in before.items() if k != 'cv')
    page.get_by_role('button', name='Pause layout', exact=True).click()
    for _ in range(2):
        before = positions(page)['cv']
        scale = page.evaluate('rpgTest.view.scale')
        drag(page, 'cv')
        after = positions(page)['cv']
        assert abs(after[0]-before[0]-24/scale) < .1
        assert abs(after[1]-before[1]+12/scale) < .1
    page.get_by_role('button', name='Pin node', exact=True).click()
    pinned_root = positions(page)['cv']
    page.get_by_role('button', name='Resume layout', exact=True).click()
    settle(page)
    assert positions(page)['cv'] == pinned_root
    click_node(page, 'cv')
    assert set(ids(page)) == {'det', 'seg', 'cls'}
    assert page.locator('.rpg-dag-edge.is-related').count() == 3
    assert page.locator('.rpg-dag-edge.is-related[marker-end]').count() == 0
    page.screenshot(path=str(output / 'hierarchy-siblings.png'), full_page=True)
    print('PASS live drag, repeated scaled drag, pin, parent click, sibling triangle without arrows')

    page.get_by_role('button', name='Pause layout', exact=True).click()
    drag(page, 'det', 36, 18)
    page.get_by_role('button', name='Pin node', exact=True).click()
    pinned_child = positions(page)['det']
    assert 'det' in page.evaluate('rpgTest.saved.scopes["node:cv"].pinnedIds')
    home(page)
    assert positions(page)['cv'] == pinned_root
    click_node(page, 'dl')
    assert ids(page) == ['det']
    assert 'is-pinned' not in node(page, 'det').get_attribute('class')
    drag(page, 'det', -30, 10)
    home(page)
    click_node(page, 'cv')
    assert positions(page)['det'] == pinned_child
    assert 'is-pinned' in node(page, 'det').get_attribute('class')
    click_node(page, 'seg')
    assert set(ids(page)) == {'semantic', 'instance'}
    node(page, 'semantic').focus()
    page.keyboard.press('Enter')
    settle(page)
    assert ids(page) == ['unet']
    click_node(page, 'unet')
    assert page.evaluate('rpgTest.view.breadcrumb') == ['cv', 'seg', 'semantic']
    assert page.locator('.rpg-tech-detail h3').inner_text() == 'U-Net'
    assert page.locator('.rpg-tech-disclosure > summary', has_text='Evidence trail').is_visible()
    page.get_by_role('searchbox').fill('u net')
    page.get_by_role('searchbox').press('Enter')
    settle(page)
    assert page.evaluate('rpgTest.view.breadcrumb') == ['cv', 'seg', 'semantic']
    assert page.get_by_role('combobox', name='Filter by technology type').input_value() == 'overview'
    assert page.locator('.rpg-tech-detail h3').inner_text() == 'U-Net'
    page.screenshot(path=str(output / 'hierarchy-leaf.png'), full_page=True)
    page.locator('.rpg-tech-disclosure > summary', has_text='Outgoing').click()
    page.get_by_role('button', name='implemented_with · PyTorch', exact=True).click()
    settle(page)
    assert page.evaluate('rpgTest.view.breadcrumb') == [collection]
    assert set(ids(page)) == {'cpp', 'torch'}
    assert node(page, 'torch').is_visible()
    assert page.locator('.rpg-tech-detail h3').inner_text() == 'PyTorch'
    home(page)
    click_node(page, 'cv')
    click_node(page, 'seg')
    page.get_by_role('button', name='Back', exact=True).click()
    settle(page)
    assert set(ids(page)) == {'det', 'seg', 'cls'}
    print('PASS four levels, keyboard entry, leaf details, cross-branch link, breadcrumb/back, independent multi-parent positions')

    search = page.get_by_role('searchbox')
    search.click()
    search.press_sequentially('seg', delay=40)
    assert search.input_value() == 'seg'
    assert search.evaluate('(el)=>el===document.activeElement')
    assert ids(page) == ['seg']
    search.fill('no such technology')
    assert ids(page) == []
    assert page.get_by_text('No nodes match in this level.').is_visible()
    page.get_by_role('button', name='Clear filters', exact=True).click()
    assert set(ids(page)) == {'det', 'seg', 'cls'}
    page.get_by_role('combobox').select_option('model')
    assert ids(page) == [], 'type filters must not pull grandchildren into the current layer'
    page.get_by_role('button', name='Clear filters', exact=True).click()
    home(page)
    page.evaluate('rpgTest.reopen()')
    settle(page)
    assert positions(page)['cv'] == pinned_root
    click_node(page, 'cv')
    assert positions(page)['det'] == pinned_child
    assert 'is-pinned' in node(page, 'det').get_attribute('class')
    canvas = page.locator('.rpg-dag-canvas').bounding_box()
    page.mouse.move(canvas['x']+15, canvas['y']+20)
    scale = page.evaluate('rpgTest.view.scale')
    page.keyboard.down('Control')
    page.mouse.wheel(0, -100)
    page.keyboard.up('Control')
    page.wait_for_function('(scale)=>rpgTest.view.scale>scale', arg=scale)
    offset = page.evaluate('rpgTest.view.offsetX')
    page.mouse.down()
    page.mouse.move(canvas['x']+65, canvas['y']+40, steps=4)
    page.mouse.up()
    assert abs(page.evaluate('rpgTest.view.offsetX')-offset-50) < .1
    page.evaluate('''async () => {
      rpgTest.view.graph.concepts = rpgTest.view.graph.concepts.filter(c=>c.id!=="cv");
      rpgTest.view.graph.edges = rpgTest.view.graph.edges.filter(e=>e.source!=="cv" && e.target!=="cv");
      await rpgTest.view.refresh();
    }''')
    settle(page)
    assert page.evaluate('rpgTest.view.breadcrumb') == []
    page.evaluate('rpgTest.close()')
    assert page.evaluate('rpgTest.view.force===null')
    assert page.locator('.rpg-tech-node').count() == 0
    print('PASS scoped search, empty results, type filters, reopened layout, zoom/pan, stale path recovery, disposal')
    page.context.close()

    organized_graph = json.loads(fixture.read_text(encoding='utf-8'))
    cv = next(concept for concept in organized_graph['concepts'] if concept['id'] == 'cv')
    cv.update(origin='inferred', summary='Visual tasks organized from retained technologies.', supportingConceptIds=['unet'], documentCount=0, evidenceCount=0, proficiencyScore=0, primaryEvidenceCount=0)
    next(concept for concept in organized_graph['concepts'] if concept['id'] == 'dl')['organizationRole'] = 'domain'
    organized_graph['concepts'].extend([
        {'id':'activations', 'name':'Activation functions', 'type':'topic', 'origin':'inferred', 'summary':'Activation methods discussed in the source notes.', 'supportingConceptIds':['relu'], 'aliases':[], 'documentCount':0, 'evidenceCount':0, 'proficiencyScore':0, 'lastSeenAt':'', 'displayTier':'core', 'primaryEvidenceCount':0},
        {'id':'relu', 'name':'ReLU', 'type':'method', 'origin':'extracted', 'aliases':['Rectified Linear Unit'], 'documentCount':1, 'evidenceCount':1, 'proficiencyScore':2, 'lastSeenAt':'2026-11-13', 'displayTier':'detail', 'primaryEvidenceCount':0},
        {'id':'attention', 'name':'Attention', 'type':'method', 'origin':'extracted', 'organizationRole':'topic', 'aliases':[], 'documentCount':1, 'evidenceCount':1, 'proficiencyScore':2, 'lastSeenAt':'2026-11-13', 'displayTier':'core', 'primaryEvidenceCount':1},
        {'id':'self-attention', 'name':'Self-attention', 'type':'method', 'origin':'extracted', 'aliases':[], 'documentCount':1, 'evidenceCount':1, 'proficiencyScore':2, 'lastSeenAt':'2026-11-13', 'displayTier':'detail', 'primaryEvidenceCount':0},
    ])
    organized_graph['edges'].extend([
        {'source':'activations', 'target':'dl', 'type':'grouped_under', 'confidence':.96, 'origin':'llm', 'reason':'Activation functions form a neural-method browsing topic.'},
        {'source':'relu', 'target':'activations', 'type':'grouped_under', 'confidence':.96, 'origin':'llm', 'reason':'ReLU is an activation method.'},
        {'source':'attention', 'target':'dl', 'type':'grouped_under', 'confidence':.96, 'origin':'llm', 'reason':'Attention is a neural method.'},
        {'source':'self-attention', 'target':'attention', 'type':'grouped_under', 'confidence':.96, 'origin':'llm', 'reason':'Self-attention is grouped under attention methods.'},
    ])
    relation = next(edge for edge in organized_graph['edges'] if edge['type'] == 'related' and edge['source'] == 'det' and edge['target'] == 'seg')
    relation['reason'] = 'These visual tasks share image representations and retain different prediction targets.'
    relation.update(origin='derived', inferredFromConceptIds=['unet'], evidenceMentionIds=['shared-unet-evidence'])
    mentions = [
        {'id':'activation-evidence', 'fileId':'activation-note', 'filePath':'Research/Activations.md', 'rawName':'ReLU', 'candidateName':'ReLU', 'type':'method', 'evidenceLevel':'read', 'confidence':1, 'evidence':'ReLU sets negative activations to zero.', 'discoveredAt':'2026-11-13T00:00:00Z', 'conceptId':'relu', 'relevance':'supporting'},
        {'id':'shared-unet-evidence', 'fileId':'segmentation-note', 'filePath':'Research/Segmentation.md', 'rawName':'U-Net', 'candidateName':'U-Net', 'type':'model', 'evidenceLevel':'read', 'confidence':1, 'evidence':'U-Net is compared across visual prediction tasks.', 'discoveredAt':'2026-11-13T00:00:00Z', 'conceptId':'unet', 'relevance':'primary'},
    ]
    organized = open_page(fixture, graph_data=organized_graph, mentions=mentions)
    assert 'relu' not in ids(organized), 'the root level stays focused on organizing topics'
    assert node(organized, 'cv').get_attribute('data-origin') == 'inferred'
    click_node(organized, 'cv')
    assert organized.get_by_role('combobox', name='Filter by technology type').input_value() == 'overview'
    assert organized.locator('.rpg-detail-eyebrow').inner_text() == 'Organizing topic'
    assert organized.locator('.rpg-score-value').count() == 0
    assert organized.locator('.rpg-topic-summary').inner_text() == cv['summary']
    edge = organized.locator('.rpg-dag-edge.is-related').first
    edge.focus()
    organized.keyboard.press('Enter')
    assert organized.get_by_role('complementary', name='Connection details').is_visible()
    assert organized.locator('.rpg-topic-summary').inner_text() == relation['reason']
    assert organized.locator('.rpg-topic-provenance').inner_text() == 'Connected through shared evidence.'
    assert organized.get_by_role('heading', name='Relation evidence', exact=True).is_visible()
    assert organized.get_by_role('button', name='Open source note Research/Segmentation.md', exact=True).is_visible()
    home(organized)
    search = organized.get_by_role('searchbox')
    search.fill('Rectified Linear Unit')
    assert organized.locator('.rpg-graph-search-result[data-concept-id="relu"]').is_visible()
    search.press('Enter')
    settle(organized)
    assert organized.evaluate('rpgTest.view.breadcrumb') == ['dl', 'activations']
    assert organized.get_by_role('combobox', name='Filter by technology type').input_value() == 'overview'
    assert ids(organized) == ['relu']
    assert organized.locator('.rpg-evidence-item strong').text_content() == 'read'
    assert organized.locator('.rpg-evidence-item > span').text_content() == 'ReLU sets negative activations to zero.'
    organized.locator('.rpg-tech-disclosure > summary', has_text='Evidence trail').click()
    organized.get_by_role('button', name='Open source note Research/Activations.md', exact=True).click()
    assert organized.evaluate('graphOpenedNotes') == [{'path':'Research/Activations.md', 'source':'', 'newLeaf':False}]
    organized.evaluate('graphFailOpen=true')
    organized.get_by_role('button', name='Open source note Research/Activations.md', exact=True).click()
    organized.wait_for_function("window.rpgNotices?.at(-1).includes('Simulated source open failure')")
    organized.evaluate('graphFailOpen=false')
    organized.get_by_role('button', name='Back', exact=True).click()
    settle(organized)
    click_node(organized, 'activations')
    assert ids(organized) == ['relu'], 'detail children remain visible inside their organizing topic'
    assert organized.locator('.rpg-detail-eyebrow').inner_text() == 'Organizing topic'
    assert organized.locator('.rpg-score-value').count() == 0
    assert organized.locator('.rpg-tech-disclosure > summary', has_text='Evidence trail').count() == 0
    assert organized.locator('.rpg-detail-facts span').all_text_contents() == ['Supporting technologies', 'Supporting source notes']
    assert organized.locator('.rpg-detail-facts strong').all_text_contents() == ['1', '1']
    assert organized.get_by_role('button', name='Open source note Research/Activations.md', exact=True).is_visible()
    organized.screenshot(path=str(output / 'hierarchy-organizing-topic.png'), full_page=True)
    organized.get_by_role('button', name='ReLU', exact=True).click()
    settle(organized)
    assert organized.evaluate('rpgTest.view.breadcrumb') == ['dl', 'activations']
    assert organized.locator('.rpg-tech-detail h3').inner_text() == 'ReLU'
    home(organized)
    click_node(organized, 'dl')
    assert organized.locator('.rpg-detail-eyebrow').inner_text() == 'Domain'
    assert organized.locator('.rpg-score-value').inner_text() == '5'
    click_node(organized, 'attention')
    assert ids(organized) == ['self-attention'], 'an extracted parent with grouped_under children exposes its detail methods'
    assert organized.locator('.rpg-detail-eyebrow').inner_text() == 'Topic'
    assert organized.locator('.rpg-score-value').inner_text() == '2'
    assert organized.locator('.rpg-detail-facts').inner_text().startswith('Technology type')
    assert organized.get_by_role('combobox', name='Filter by technology type').input_value() == 'overview'
    organized.get_by_role('combobox', name='Filter by technology type').select_option('method')
    organized.get_by_role('button', name='Back', exact=True).click()
    settle(organized)
    click_node(organized, 'attention')
    assert organized.get_by_role('combobox', name='Filter by technology type').input_value() == 'method'
    assert ids(organized) == ['self-attention']
    organized.get_by_role('combobox', name='Filter by technology type').select_option('overview')
    home(organized)
    organized.get_by_role('searchbox').fill('rectified')
    organized.locator('.rpg-graph-search-result[data-concept-id="relu"]').click()
    settle(organized)
    assert organized.evaluate('rpgTest.view.breadcrumb') == ['dl', 'activations']
    organized.screenshot(path=str(output / 'hierarchy-organized-topic.png'), full_page=True)
    organized.evaluate('''() => {
      const details = document.querySelector('.rpg-tech-detail');
      for (let index = 0; index < 40; index++) {
        const paragraph = document.createElement('p');
        paragraph.textContent = 'Long source and relation evidence ' + index;
        details.appendChild(paragraph);
      }
    }''')
    bounded_graph(organized)
    assert organized.locator('.rpg-tech-detail').evaluate('(el) => el.scrollHeight > el.clientHeight'), 'long details scroll independently'
    organized.get_by_role('button', name='Fit graph', exact=True).click()
    bounds = organized.locator('.rpg-dag-canvas').bounding_box()
    node_bounds = node(organized, 'relu').bounding_box()
    assert bounds['y'] <= node_bounds['y'] < node_bounds['y'] + node_bounds['height'] <= bounds['y'] + bounds['height']
    report['boundedGraphAndScrollableDetails'] = True
    print('PASS long source details keep the desktop graph bounded, independently scrollable and fitted inside the canvas')
    print('PASS Main topics persistence, organizing-node provenance, supporting detail navigation, global aliases, source actions and related reasons')
    organized.context.close()

    mobile = open_page(fixture, mobile=True)
    assert mobile.evaluate('rpgTest.view.layoutPaused')
    click_node(mobile, 'cv')
    click_node(mobile, 'seg')
    click_node(mobile, 'semantic')
    mobile.screenshot(path=str(output / 'hierarchy-mobile.png'), full_page=True)
    assert mobile.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'no horizontal overflow'
    assert mobile.get_by_role('button', name='Back', exact=True).is_visible()
    assert ids(mobile) == ['unet']
    search = mobile.get_by_role('searchbox')
    search.fill('u net')
    assert mobile.locator('.rpg-graph-search-result[data-concept-id="unet"]').is_visible()
    assert mobile.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'global results stay inside the narrow viewport'
    search.press('ArrowDown')
    mobile.keyboard.press('Enter')
    settle(mobile)
    assert mobile.evaluate('rpgTest.view.breadcrumb') == ['cv', 'seg', 'semantic']
    assert ids(mobile) == ['unet']
    print('PASS 390px mobile, wrapped breadcrumbs, reduced motion, deep navigation')
    mobile.context.close()
    assert not errors, errors
    report['browserErrors'] = errors
    (output / 'technology-ui-report.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    browser.close()
    print('PASS no browser errors')
