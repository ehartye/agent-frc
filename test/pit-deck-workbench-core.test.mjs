/** @lane merge */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {buildProjectHub, PROJECT_PHASES_SCHEMA} from '../scripts/project-hub.mjs';
import {unlinkedContent} from '../scripts/published-content.mjs';
import {createShowcaseServer, discoverPhaseDirs} from '../scripts/showcase-serve.mjs';
import {
  PIT_ABOUT_PHASE_CSS,
  PIT_BASE_CSS,
  PIT_CONSOLE_CSS,
  PIT_MODAL_CSS,
  PIT_PHASE_SWITCHER_CSS,
  PIT_PILLS_CSS,
  renderCheckpointConsoleScript,
  renderPhaseGuideDrawer,
  renderPhaseSwitcherHtml,
  renderPhaseSwitcherScript,
  renderPill,
  renderViewerModalHtml,
  renderViewerModalScript,
} from '../scripts/ui/pit-deck-kit.mjs';
import {
  assertConfined,
  assertSafeId,
  checkSameOrigin,
  HttpError,
  MAX_JSON_BODY_BYTES,
  PLACEHOLDER_WHO,
  readJsonBody,
  renderWorkbenchCoreClientScript,
  replaceBetweenComments,
  sendJson,
  WORKBENCH_CORE_STYLE,
  writeJsonAtomicLf,
} from '../scripts/ui/workbench-core.mjs';

function startServer(server) {
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const {port} = server.address();
      resolve({baseUrl: `http://127.0.0.1:${port}`, close: () => new Promise(r => server.close(r))});
    });
  });
}

function makeFakeReq(headers, chunks) {
  const req = new EventEmitter();
  req.headers = headers;
  req.pause = () => {};
  queueMicrotask(() => {
    for (const c of chunks) req.emit('data', Buffer.from(c));
    req.emit('end');
  });
  return req;
}

test('pit-deck-kit exports Pit Control Deck tokens, phase switcher, drawer, console script, and modal (with standalone control)', () => {
  // Catches drift or omission in shared Pit Control Deck tokens, standalone phase-switcher collapse,
  // collapsible About-this-phase drawer, sticky console globals, and <dialog> viewer modal.
  assert.match(PIT_BASE_CSS, /--navy:#0f2447/);
  assert.match(PIT_BASE_CSS, /--accent:#ff8c42/);
  assert.match(PIT_BASE_CSS, /--paper:#f2f6f9/);
  assert.match(PIT_BASE_CSS, /radial-gradient/);
  assert.match(PIT_PHASE_SWITCHER_CSS, /\.pit-phase-switcher/);
  assert.match(PIT_CONSOLE_CSS, /\.cp-console-sticky/);
  assert.match(PIT_ABOUT_PHASE_CSS, /\.cp-about-phase/);
  assert.match(PIT_PILLS_CSS, /\.cp-pill--synced/);
  assert.match(PIT_MODAL_CSS, /\.cp-replay-modal/);

  // Multi-phase switcher renders visible with sync badges.
  const multiSwitcher = renderPhaseSwitcherHtml({
    activePhase: 'concept',
    phases: [
      {id: 'concept', label: 'Concept', href: 'concept/index.html', version: 'CP4', status: 'approved', syncState: 'Synced'},
      {id: 'preliminary', label: 'Preliminary', href: 'preliminary-design/index.html', version: 'v1', status: 'in-progress', syncState: 'Upstream Advanced'},
    ],
  });
  assert.doesNotMatch(multiSwitcher, /id="pit-phase-switcher"[^>]*\bhidden\b/);
  assert.match(multiSwitcher, /aria-current="page"/);
  assert.match(multiSwitcher, /Synced/);
  assert.match(multiSwitcher, /Upstream Advanced/);

  // Control: standalone (single phase or empty) collapses cleanly with hidden attribute.
  const standaloneSwitcher = renderPhaseSwitcherHtml({
    activePhase: 'concept',
    phases: [{id: 'concept', label: 'Concept', href: 'concept/index.html', syncState: 'Standalone'}],
  });
  assert.match(standaloneSwitcher, /id="pit-phase-switcher"[^>]*\bhidden\b/);
  assert.match(renderPhaseSwitcherScript({activePhase: 'concept', phasesUrl: '../phases.json'}), /phases\.json/);

  // "About this phase" 3-column drawer + control for unknown phase ID.
  const drawer = renderPhaseGuideDrawer('cp1', {
    cp1: {objectives: ['Obj'], considerations: ['Cons'], explore: ['Exp']},
  });
  assert.match(drawer, /data-about-phase="cp1"/);
  assert.match(drawer, /01 · OBJECTIVES/);
  assert.match(drawer, /02 · CONSIDERATIONS/);
  assert.match(drawer, /03 · THINGS TO EXPLORE/);
  assert.equal(renderPhaseGuideDrawer('unknown-phase', {cp1: {objectives: ['Obj']}}), '');

  // Pill helper.
  assert.match(renderPill('Return Open', 'return-open'), /cp-pill--return-open/);

  // Parameterized checkpoint console script preserves required globals and IntersectionObserver/sessionStorage.
  const consoleJs = renderCheckpointConsoleScript({defaultCheckpoint: 'cp2', storageKey: 'test:key'});
  assert.match(consoleJs, /window\.__agentFrcGetActiveCheckpoint/);
  assert.match(consoleJs, /window\.__agentFrcSyncCheckpointNav/);
  assert.match(consoleJs, /IntersectionObserver/);
  assert.match(consoleJs, /sessionStorage/);

  // <dialog> viewer modal HTML and script.
  const modalHtml = renderViewerModalHtml({id: 'test-modal', defaultTitle: 'Preview'});
  const modalJs = renderViewerModalScript({id: 'test-modal', linkSelector: 'a.open-3d'});
  assert.match(modalHtml, /<dialog class="cp-replay-modal" id="test-modal"/);
  assert.match(modalJs, /showModal/);
});

test('workbench-core enforces CSRF, path confinement, 256 KB limit, placeholder actor rejection, LF atomic write, and comment replacement', async () => {
  // Catches regressions in live workbench server security checks and atomic LF-only persistence.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-wb-core-'));
  try {
    // Control 1: Cross-origin Origin header rejected with 403.
    assert.throws(
      () => checkSameOrigin({headers: {host: '127.0.0.1:8080', origin: 'https://evil.example'}}),
      err => err instanceof HttpError && err.status === 403,
    );
    // Control 2: Cross-site Sec-Fetch-Site rejected with 403.
    assert.throws(
      () => checkSameOrigin({headers: {host: '127.0.0.1:8080', 'sec-fetch-site': 'cross-site'}}),
      err => err instanceof HttpError && err.status === 403,
    );
    // Same-origin passes cleanly.
    assert.doesNotThrow(() => checkSameOrigin({headers: {host: '127.0.0.1:8080', origin: 'http://127.0.0.1:8080', 'sec-fetch-site': 'same-origin'}}));

    // Control 3: Path traversal rejected with 403.
    assert.throws(
      () => assertConfined(path.join(dir, '..', 'escape.json'), dir, 'escape'),
      err => err instanceof HttpError && err.status === 403,
    );
    assert.throws(
      () => assertSafeId('../bad', 'id'),
      err => err instanceof HttpError && err.status === 403,
    );
    assert.equal(assertSafeId('valid-id_1', 'id'), 'valid-id_1');

    // Control 4: Body exceeding 256 KB rejected with 413; non-JSON rejected with 415.
    const huge = Buffer.alloc(MAX_JSON_BODY_BYTES + 32, 'a');
    await assert.rejects(
      () => readJsonBody(makeFakeReq({'content-type': 'application/json'}, [huge])),
      err => err instanceof HttpError && err.status === 413,
    );
    assert.throws(
      () => readJsonBody(makeFakeReq({'content-type': 'text/plain'}, ['{}'])),
      err => err instanceof HttpError && err.status === 415,
    );
    const parsed = await readJsonBody(makeFakeReq({'content-type': 'application/json; charset=utf-8'}, ['{"ok":true}']));
    assert.deepEqual(parsed, {ok: true});

    // Control 5: Placeholder actor names rejected by PLACEHOLDER_WHO; real names allowed.
    for (const bad of ['agent', 'AI', 'bot', 'TBD', 'agent-exploratory']) {
      assert.equal(PLACEHOLDER_WHO.test(bad), true, `expected ${bad} to be rejected as placeholder`);
    }
    assert.equal(PLACEHOLDER_WHO.test('Alex Rivera'), false);
    assert.equal(PLACEHOLDER_WHO.test('Strategy Subteam'), false);

    // Atomic LF-only JSON write leaves no CRLF and no stray temp files.
    const outFile = path.join(dir, 'nested', 'state.json');
    writeJsonAtomicLf(outFile, {a: 1, note: 'line1'});
    const raw = readFileSync(outFile, 'utf8');
    assert.equal(raw.includes('\r\n'), false);
    assert.equal(raw.endsWith('\n'), true);
    assert.deepEqual(JSON.parse(raw), {a: 1, note: 'line1'});
    assert.deepEqual(readdirSync(path.dirname(outFile)), ['state.json']);

    // replaceBetweenComments replaces inner block and preserves markers; control returns original if missing.
    const tpl = '<div><!--start-->OLD<!--end--></div>';
    assert.equal(replaceBetweenComments(tpl, '<!--start-->', '<!--end-->', 'NEW'), '<div><!--start-->NEW<!--end--></div>');
    assert.equal(replaceBetweenComments(tpl, '<!--missing-->', '<!--end-->', 'NEW'), tpl);

    // Client factory emits file: guard and style.
    assert.match(WORKBENCH_CORE_STYLE, /\.cp-wb-bar/);
    const clientJs = renderWorkbenchCoreClientScript();
    assert.match(clientJs, /window\.location\.protocol === 'file:'/);
    assert.match(clientJs, /__agentFrcCreateWorkbenchCore/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('showcase-serve routes root and phase-prefixed live APIs, field-cache, and enforces --read-only 404 control', async () => {
  // Catches phase-prefix 404 regressions (e.g. /concept/__kickoff/state when serving docs/),
  // pluggable prelim/detailed handler routing, phase-directory auto-discovery, and --read-only enforcement.
  const projRoot = mkdtempSync(path.join(tmpdir(), 'agent-frc-serve-multi-'));
  const docsDir = path.join(projRoot, 'docs');
  const conceptDir = path.join(docsDir, 'concept');
  const kickoffDir = path.join(projRoot, 'kickoff');
  const prelimDir = path.join(projRoot, 'cad', 'preliminary-design');
  const detailedDir = path.join(projRoot, 'cad', 'detailed-design');
  const fieldCacheDir = path.join(projRoot, 'field-cache');
  const fakeSha = 'a'.repeat(64);
  mkdirSync(conceptDir, {recursive: true});
  mkdirSync(kickoffDir, {recursive: true});
  mkdirSync(prelimDir, {recursive: true});
  mkdirSync(detailedDir, {recursive: true});
  mkdirSync(path.join(fieldCacheDir, fakeSha), {recursive: true});

  writeFileSync(path.join(kickoffDir, 'motions-catalog.json'), JSON.stringify({
    schema: 'agent-frc/kickoff-motions-catalog@1',
    motions: [{id: 'm1', title: 'Motion 1', kind: 'scoring', points: 2}],
  }) + '\n');
  writeFileSync(path.join(fieldCacheDir, fakeSha, 'viewer-field.glb'), Buffer.from('glTF-synthetic'));
  writeFileSync(path.join(docsDir, 'index.html'), '<h1>Hub</h1>');

  // Verify auto-discovery from nested docs/concept directory walks up to project root.
  const discovered = discoverPhaseDirs(conceptDir);
  assert.equal(discovered.kickoffDir, kickoffDir);
  assert.equal(discovered.prelimDir, prelimDir);
  assert.equal(discovered.detailedDir, detailedDir);

  const prelimHandler = (_req, res, normalizedPath) => {
    sendJson(res, 200, {ok: true, editable: true, phase: 'prelim', path: normalizedPath});
  };
  const detailedHandler = {
    handleRequest(_req, res, normalizedPath) {
      sendJson(res, 200, {ok: true, editable: true, phase: 'detailed', path: normalizedPath});
    },
  };

  const liveServer = createShowcaseServer(docsDir, {
    fieldCacheDir,
    prelimLiveHandler: prelimHandler,
    detailedLiveHandler: detailedHandler,
  });
  const live = await startServer(liveServer);

  const roServer = createShowcaseServer(docsDir, {
    fieldCacheDir,
    prelimLiveHandler: prelimHandler,
    detailedLiveHandler: detailedHandler,
    readOnly: true,
  });
  const ro = await startServer(roServer);

  try {
    // Phase-prefixed and root __kickoff/state both succeed.
    const rConceptKickoff = await fetch(`${live.baseUrl}/concept/__kickoff/state`);
    assert.equal(rConceptKickoff.status, 200);
    const conceptKickoffJson = await rConceptKickoff.json();
    assert.equal(conceptKickoffJson.editable, true);

    const rRootKickoff = await fetch(`${live.baseUrl}/__kickoff/state`);
    assert.equal(rRootKickoff.status, 200);

    // Phase-prefixed __prelim/state and __detailed/state hit injected handlers with normalized paths.
    const rPrelim = await fetch(`${live.baseUrl}/preliminary-design/__prelim/state`);
    assert.equal(rPrelim.status, 200);
    assert.deepEqual(await rPrelim.json(), {ok: true, editable: true, phase: 'prelim', path: '/__prelim/state'});

    const rDetailed = await fetch(`${live.baseUrl}/detailed-design/__detailed/state`);
    assert.equal(rDetailed.status, 200);
    assert.deepEqual(await rDetailed.json(), {ok: true, editable: true, phase: 'detailed', path: '/__detailed/state'});

    // Phase-prefixed __field-cache route works.
    const rField = await fetch(`${live.baseUrl}/preliminary-design/__field-cache/${fakeSha}/viewer-field.glb`);
    assert.equal(rField.status, 200);
    assert.equal(await rField.text(), 'glTF-synthetic');

    // Control: --read-only returns 404 JSON on all live workbench routes.
    for (const urlPath of [
      '/concept/__kickoff/state',
      '/__kickoff/state',
      '/preliminary-design/__prelim/state',
      '/detailed-design/__detailed/state',
    ]) {
      const rRo = await fetch(`${ro.baseUrl}${urlPath}`);
      assert.equal(rRo.status, 404, `expected 404 in readOnly mode for ${urlPath}`);
      const body = await rRo.json();
      assert.equal(body.ok, false);
    }
  } finally {
    await live.close();
    await ro.close();
    rmSync(projRoot, {recursive: true, force: true});
  }
});

test('project-hub builds standalone and multi-phase hubs with phases.json schema and 0 unlinkedContent (plus unlinked control)', () => {
  // Catches broken phases.json schema, missing contract sync hints, or unlinked hub assets in published-content.mjs.
  const standaloneRoot = mkdtempSync(path.join(tmpdir(), 'agent-frc-hub-single-'));
  const multiRoot = mkdtempSync(path.join(tmpdir(), 'agent-frc-hub-multi-'));
  try {
    // 1. Standalone single-phase hub (Concept only).
    mkdirSync(path.join(standaloneRoot, 'docs', 'concept'), {recursive: true});
    writeFileSync(path.join(standaloneRoot, 'docs', 'concept', 'index.html'), '<!doctype html><h1>Concept</h1>');
    const single = buildProjectHub({projectRoot: standaloneRoot, siteDir: 'docs'});
    assert.equal(single.manifest.schema, PROJECT_PHASES_SCHEMA);
    assert.equal(single.manifest.standalone, true);
    assert.equal(single.manifest.phases.length, 1);
    assert.equal(single.manifest.phases[0].syncState, 'Standalone');
    assert.equal(existsSync(single.phasesJsonPath), true);
    assert.deepEqual(unlinkedContent(standaloneRoot, 'docs').files, []);

    // 2. Multi-phase hub (Concept + Preliminary + Detailed + contracts + open return).
    mkdirSync(path.join(multiRoot, 'kickoff'), {recursive: true});
    mkdirSync(path.join(multiRoot, 'contracts', 'returns'), {recursive: true});
    mkdirSync(path.join(multiRoot, 'docs', 'concept'), {recursive: true});
    mkdirSync(path.join(multiRoot, 'docs', 'preliminary-design', 'releases', 'v1'), {recursive: true});
    mkdirSync(path.join(multiRoot, 'docs', 'detailed-design', 'designs', 'r1'), {recursive: true});

    const selectionRaw = JSON.stringify({status: 'approved', selected: 'alpha-bot'}, null, 2) + '\n';
    writeFileSync(path.join(multiRoot, 'kickoff', 'concept-selection.json'), selectionRaw);
    const selectionSha = createHash('sha256').update(selectionRaw).digest('hex');

    const conceptHandoffRaw = JSON.stringify({
      schema: 'agent-frc/concept-handoff@1',
      sourceSelection: {file: 'kickoff/concept-selection.json', sha256: selectionSha},
    }, null, 2) + '\n';
    writeFileSync(path.join(multiRoot, 'contracts', 'concept-handoff.json'), conceptHandoffRaw);

    // Preliminary handoff pins an outdated concept handoff hash -> Upstream Advanced!
    const prelimHandoffRaw = JSON.stringify({
      schema: 'agent-frc/preliminary-handoff@1',
      upstreamConceptHandoff: {file: 'contracts/concept-handoff.json', sha256: '0'.repeat(64)},
    }, null, 2) + '\n';
    writeFileSync(path.join(multiRoot, 'contracts', 'preliminary-handoff.json'), prelimHandoffRaw);

    // Open return targeting detailed phase -> Return Open!
    writeFileSync(path.join(multiRoot, 'contracts', 'returns', 'ret-1.json'), JSON.stringify({
      id: 'ret-1',
      status: 'open',
      targetPhase: 'detailed',
    }, null, 2) + '\n');

    writeFileSync(path.join(multiRoot, 'docs', 'concept', 'index.html'), '<!doctype html><h1>Concept</h1>');
    writeFileSync(path.join(multiRoot, 'docs', 'preliminary-design', 'index.html'), '<!doctype html><h1>Prelim</h1>');
    writeFileSync(path.join(multiRoot, 'docs', 'preliminary-design', 'releases.json'), JSON.stringify({
      releases: ['v1'],
      designStatus: {v1: 'effective'},
    }, null, 2) + '\n');
    writeFileSync(path.join(multiRoot, 'docs', 'preliminary-design', 'releases', 'v1', 'summary.json'), '{}');

    writeFileSync(path.join(multiRoot, 'docs', 'detailed-design', 'index.html'), '<!doctype html><h1>Detailed</h1>');
    writeFileSync(path.join(multiRoot, 'docs', 'detailed-design', 'designs.json'), JSON.stringify({
      designs: ['r1'],
      designStatus: {r1: 'in-progress'},
    }, null, 2) + '\n');
    writeFileSync(path.join(multiRoot, 'docs', 'detailed-design', 'designs', 'r1', 'model.json'), '{}');

    const multi = buildProjectHub({projectRoot: multiRoot, siteDir: 'docs', title: 'Synthetic Multi-Phase Hub'});
    assert.equal(multi.manifest.schema, PROJECT_PHASES_SCHEMA);
    assert.equal(multi.manifest.standalone, false);
    assert.equal(multi.manifest.phases.length, 3);
    const byId = Object.fromEntries(multi.manifest.phases.map(p => [p.id, p]));
    assert.equal(byId.concept.syncState, 'Synced');
    assert.equal(byId.preliminary.syncState, 'Upstream Advanced');
    assert.equal(byId.detailed.syncState, 'Return Open');
    assert.equal(multi.manifest.contracts.openReturns, 1);

    // Every published file under docs/ is linked from docs/index.html -> 0 unlinked files.
    assert.deepEqual(unlinkedContent(multiRoot, 'docs').files, []);

    // Control: adding an unlinked orphan page causes unlinkedContent to report it.
    writeFileSync(path.join(multiRoot, 'docs', 'orphan-draft.html'), '<h1>Orphan</h1>');
    assert.deepEqual(unlinkedContent(multiRoot, 'docs').files, ['orphan-draft.html']);
  } finally {
    rmSync(standaloneRoot, {recursive: true, force: true});
    rmSync(multiRoot, {recursive: true, force: true});
  }
});

test('project-hub resolves kickoff/handoffs and release-scoped preliminary-handoff contracts by handoffId', () => {
  // Catches Project Hub showing STANDALONE instead of Synced / Upstream Advanced for real phase-contracts.mjs paths.
  const root = mkdtempSync(path.join(tmpdir(), 'agent-frc-hub-contracts-'));
  try {
    mkdirSync(path.join(root, 'kickoff', 'handoffs'), {recursive: true});
    mkdirSync(path.join(root, 'cad', 'preliminary-design', 'releases', '2.0'), {recursive: true});
    mkdirSync(path.join(root, 'docs', 'concept'), {recursive: true});
    mkdirSync(path.join(root, 'docs', 'preliminary-design', 'releases', '2.0'), {recursive: true});

    writeFileSync(path.join(root, 'kickoff', 'concept-selection.json'), JSON.stringify({status: 'approved', selected: 'winner-bot'}) + '\n');
    writeFileSync(path.join(root, 'kickoff', 'handoffs', 'winner-bot.concept-handoff.json'), JSON.stringify({
      schema: 'agent-frc/concept-handoff@1',
      handoffId: 'ch-winner-111',
      createdAt: '2026-12-31T08:00:00Z',
      origin: {mode: 'promoted', candidateId: 'winner-bot'},
    }) + '\n');
    writeFileSync(path.join(root, 'cad', 'preliminary-design', 'releases', '2.0', 'preliminary-handoff.json'), JSON.stringify({
      schema: 'agent-frc/preliminary-handoff@1',
      handoffId: 'ph-2-0-222',
      origin: {mode: 'promoted', preliminaryRelease: '2.0', upstreamConceptHandoffId: 'ch-winner-111'},
    }) + '\n');
    writeFileSync(path.join(root, 'docs', 'concept', 'index.html'), '<h1>Concept</h1>');
    writeFileSync(path.join(root, 'docs', 'preliminary-design', 'index.html'), '<h1>Prelim</h1>');
    writeFileSync(path.join(root, 'docs', 'preliminary-design', 'releases.json'), JSON.stringify({
      releases: ['2.0'],
      designStatus: {'2.0': 'effective'},
    }) + '\n');

    const synced = buildProjectHub({projectRoot: root, siteDir: 'docs'});
    assert.equal(synced.manifest.contracts.conceptHandoff, true);
    assert.equal(synced.manifest.contracts.preliminaryHandoff, true);
    const byId = Object.fromEntries(synced.manifest.phases.map(p => [p.id, p]));
    assert.equal(byId.concept.syncState, 'Synced');
    assert.equal(byId.preliminary.syncState, 'Synced');

    // Control: newer concept handoff ID marks preliminary Upstream Advanced.
    writeFileSync(path.join(root, 'kickoff', 'handoffs', 'winner-bot-v2.concept-handoff.json'), JSON.stringify({
      schema: 'agent-frc/concept-handoff@1',
      handoffId: 'ch-winner-999',
      createdAt: '2026-12-31T09:00:00Z',
      origin: {mode: 'promoted', candidateId: 'winner-bot'},
    }) + '\n');
    const adv = buildProjectHub({projectRoot: root, siteDir: 'docs'});
    const advById = Object.fromEntries(adv.manifest.phases.map(p => [p.id, p]));
    assert.equal(advById.preliminary.syncState, 'Upstream Advanced');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
