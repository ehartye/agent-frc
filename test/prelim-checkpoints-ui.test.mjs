/**
 * @lane merge
 * @subject scripts/prelim-checkpoints.mjs
 * @subject scripts/prelim-live-api.mjs
 * @subject scripts/stage-gate.mjs
 * @subject templates/preliminary-review/review.html
 * @subject templates/preliminary-review-index.html
 */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import http from 'node:http';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

import {extractPreliminaryHandoff} from '../scripts/phase-contracts.mjs';
import {
  PD1_SCHEMA,
  PD2_SCHEMA,
  PD3_SCHEMA,
  PRELIM_CHECKPOINTS_INDEX_SCHEMA,
  readPrelimCheckpoints,
  validatePrelimCheckpointGate,
  writePd1,
  writePd2,
  writePd3,
} from '../scripts/prelim-checkpoints.mjs';
import {createPrelimLiveHandler} from '../scripts/prelim-live-api.mjs';
import {preliminaryGate} from '../scripts/stage-gate.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function writeJson(file, data) {
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function makeSyntheticProject(t, {
  release = '1.0',
  openObjective = false,
  unwaivedReopen = false,
  openRisk = false,
  badInteraction = false,
} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'prelim-cp-test-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  const relDir = path.join(dir, 'cad', 'preliminary-design', 'releases', release);
  const recDir = path.join(relDir, 'records', 'issue-001');
  mkdirSync(recDir, {recursive: true});

  const premiseFile = path.join(dir, 'kickoff', 'premises', 'height-cap.json');
  writeJson(premiseFile, {
    schema: 'agent-frc/concept-premise@1',
    id: 'height-cap',
    phase: 'conceptual-design',
    observes: 'envelope.stowedHeightMm',
    unit: 'mm',
    criterion: {range: [0, 900]},
  });

  writeJson(path.join(dir, 'cad', 'preliminary-design', 'requirements.json'), {
    schema: 'agent-frc/design-criteria@1',
    minBusV: 9,
    massAccounting: {},
  });

  writeJson(path.join(relDir, 'design.json'), {
    schema: 'frc-design-kernel/design@1',
    name: 'Synthetic Arm 1.0',
    datum: {origin: 'frame-center-floor', axes: {x: 'forward', y: 'left', z: 'up'}},
    groups: {chassis: {role: 'structure'}},
    mounts: [],
    solids: [{name: 'frame_rails', group: 'chassis', shape: {kind: 'box', fromMm: [-300, -300, 40], toMm: [300, 300, 120]}}],
    motions: {acquire: {from: 'stowed', to: 'deployed', durationS: 0.4, moves: {}}},
  });

  writeFileSync(path.join(relDir, 'narrative.md'), '# Synthetic Arm\n\nSynthetic narrative.\n', 'utf8');

  const objectives = [
    {objective: 'Acquire target cleanly', disposition: 'represented', basis: 'Covered by acquire motion.'},
    ...(openObjective ? [{objective: 'Endgame hang', disposition: 'open', basis: 'Not yet resolved.'}] : []),
  ];
  const risks = openRisk
    ? [{id: 'roller-slip', risk: 'Roller friction may slip on wet surface.'}]
    : [
        {id: 'cable-snag', risk: 'Cable slack near pivot.', closedBy: 'Added spiral wrap guide channel.'},
        {
          id: 'intake-grip',
          risk: 'Compression grip force over tolerance stack.',
          benchTest: {measure: 'pullout force', pass: 25, fail: 12, unit: 'N', tag: 'before-build'},
        },
      ];

  const interactions = badInteraction
    ? [{id: 'pickup', decides: '', verdict: 'planar is enough'}]
    : [{id: 'pickup', decides: 'Whether roller captures the piece in 0.4 s', verdict: 'planar is enough', trial: {name: 'pickup-planar', engine: 'planar', result: 'passed', state: 'current'}}];

  const judgement = {
    schema: 'agent-frc/layout-judgement@2',
    issue: 'synthetic-arm-1.0',
    source: {file: `cad/preliminary-design/releases/${release}/design.json`},
    records: {folder: `cad/preliminary-design/releases/${release}/records`},
    requirements: {file: 'cad/preliminary-design/requirements.json'},
    narrative: {file: `cad/preliminary-design/releases/${release}/narrative.md`, objectives},
    premises: [{file: 'kickoff/premises/height-cap.json'}],
    cycle: [
      {phase: 'acquire', motions: ['acquire']},
      {phase: 'retain', notApplicable: 'Synthetic fixture.'},
      {phase: 'transfer', notApplicable: 'Synthetic fixture.'},
      {phase: 'deliver', notApplicable: 'Synthetic fixture.'},
      {phase: 'reset', notApplicable: 'Synthetic fixture.'},
      {phase: 'endgame', notApplicable: 'Synthetic fixture.'},
      {phase: 'park', notApplicable: 'Synthetic fixture.'},
      {phase: 'service', notApplicable: 'Synthetic fixture.'},
    ],
    missionCases: [{name: 'pickup-case', trial: 'pickup-planar', accomplishes: 'Acquire piece', objective: 'Acquire target cleanly'}],
    interactions,
    risks,
  };
  writeJson(path.join(relDir, 'judgement.json'), judgement);

  const verdict = {
    schema: 'agent-frc/layout-verdict@1',
    issue: 'synthetic-arm-1.0',
    status: 'layout-checked',
    reopen: unwaivedReopen ? [{id: 'height-cap', phase: 'conceptual-design', reason: 'Stowed height exceeds conceptual bound'}] : [],
    unmet: [],
    premises: [
      {
        id: 'height-cap',
        phase: 'conceptual-design',
        status: unwaivedReopen ? 'reopen' : 'within',
        unit: 'mm',
        value: unwaivedReopen ? 940 : 850,
        criterion: {range: [0, 900]},
      },
    ],
    weight: {totalKg: 41.2, rangeKg: [39.5, 43.0], limits: [{name: 'inspection', status: 'pass', limitKg: 52}]},
    electrical: {minBusV: 9, motions: {acquire: {status: 'pass', busV: [10.4, 11.2]}}},
    motions: {acquire: {status: 'pass'}},
    cycle: judgement.cycle,
    interactions,
    adjustments: [],
    missionCases: [{name: 'pickup-case', trial: 'pickup-planar', accomplishes: 'Acquire piece', objective: 'Acquire target cleanly', state: 'current', result: 'passed'}],
    envelope: {frameLengthMm: 711, frameWidthMm: 711, stowedHeightMm: 850},
  };
  writeJson(path.join(recDir, 'layout-verdict.json'), verdict);
  writeJson(path.join(relDir, 'records', 'layout-issue.json'), {reviewed: 'issue-001', latest: 'issue-001'});

  return {dir, relDir, release, verdict};
}

test('PD1 refuses open narrative objectives, unwaived reopen items, and placeholder actors when approved; writes LF-only atomic checkpoints when valid', t => {
  // Control 1: open narrative objective must be refused on approved PD1.
  const openObjProj = makeSyntheticProject(t, {openObjective: true});
  assert.throws(
    () => writePd1({projectRoot: openObjProj.dir, release: '1.0', actorKind: 'students', who: 'Mechanical Subteam', rationale: 'Checked layout.'}),
    /open objective/i,
    'PD1 must refuse open narrative objectives when status is approved',
  );

  // Control 2: unwaived reopen in verdict must be refused on approved PD1.
  const reopenProj = makeSyntheticProject(t, {unwaivedReopen: true});
  assert.throws(
    () => writePd1({projectRoot: reopenProj.dir, release: '1.0', actorKind: 'mentor', who: 'Alex Rivera', rationale: 'Checked layout.'}),
    /unwaived reopen/i,
    'PD1 must refuse unwaived reopen items when status is approved',
  );

  // Control 3: placeholder who must be refused for human actorKind.
  const cleanProj = makeSyntheticProject(t);
  assert.throws(
    () => writePd1({projectRoot: cleanProj.dir, release: '1.0', actorKind: 'students', who: 'agent', rationale: 'Checked layout.'}),
    /non-empty --who/i,
    'PD1 must refuse placeholder actor names',
  );

  // Passing PD1 writes pd1-layout.json + index.json with LF-only endings and display-only reviewedRun.
  const res = writePd1({
    projectRoot: cleanProj.dir,
    release: '1.0',
    actorKind: 'students',
    who: 'Mechanical Subteam',
    rationale: 'Clearances, weight, and bus voltage reviewed.',
  });
  assert.equal(res.document.schema, PD1_SCHEMA);
  assert.equal(res.document.status, 'approved');
  assert.equal(res.document.reviewedRun.status, 'layout-checked');
  assert.deepEqual(res.document.reviewedRun.weightRangeKg, [39.5, 43.0]);
  assert.equal(res.document.reviewedRun.minBusV, 10.4);
  assert.equal(res.index.schema, PRELIM_CHECKPOINTS_INDEX_SCHEMA);
  const rawIndex = readFileSync(path.join(cleanProj.relDir, 'checkpoints', 'index.json'), 'utf8');
  assert.ok(!rawIndex.includes('\r\n'), 'checkpoints/index.json must be LF-only');
});

test('PD2 refuses open risks without closedBy/benchTest and invalid interaction dispositions when approved; passes when closed or bench-tested', t => {
  // Control 1: open risk without closedBy or benchTest must fail PD2 approved.
  const openRiskProj = makeSyntheticProject(t, {openRisk: true});
  assert.throws(
    () => writePd2({projectRoot: openRiskProj.dir, release: '1.0', actorKind: 'students', who: 'Mechanical Subteam', rationale: 'Reviewed risks.'}),
    /neither closedBy nor a valid benchTest/i,
    'PD2 must refuse risks without closedBy or valid benchTest',
  );

  // Control 2: interaction missing decides / trial must fail PD2 approved.
  const badIntProj = makeSyntheticProject(t, {badInteraction: true});
  assert.throws(
    () => writePd2({projectRoot: badIntProj.dir, release: '1.0', actorKind: 'students', who: 'Mechanical Subteam', rationale: 'Reviewed interactions.'}),
    /missing decides/i,
    'PD2 must refuse interactions without decides and trial/noTrial',
  );

  // Passing PD2 records risk summary and interaction counts.
  const cleanProj = makeSyntheticProject(t);
  const res = writePd2({
    projectRoot: cleanProj.dir,
    release: '1.0',
    actorKind: 'mentor',
    who: 'Jordan Lee',
    rationale: 'All deciding interactions covered and risks closed or bench-tested.',
  });
  assert.equal(res.document.schema, PD2_SCHEMA);
  assert.equal(res.document.status, 'approved');
  assert.deepEqual(res.document.risksSummary, {total: 2, closedByDesign: 1, benchTests: 1, open: 0});
});

test('PD3 hard-refuses agent-exploratory and unapproved prerequisites; approves with human sign-off and emits preliminary-handoff@1', t => {
  const proj = makeSyntheticProject(t);

  // Control 1: PD3 must hard-refuse agent-exploratory.
  assert.throws(
    () => writePd3({projectRoot: proj.dir, release: '1.0', actorKind: 'agent-exploratory', who: 'agent-exploratory', rationale: 'Auto sign-off.', exploratory: true}),
    /refuses actor\.kind "agent-exploratory"/i,
    'PD3 must hard-refuse agent-exploratory',
  );

  // Control 2: PD3 must refuse when PD1 is exploratory instead of human-approved.
  writePd1({projectRoot: proj.dir, release: '1.0', actorKind: 'agent-exploratory', who: 'agent-exploratory', rationale: 'Draft check.', exploratory: true});
  writePd2({projectRoot: proj.dir, release: '1.0', actorKind: 'students', who: 'Mechanical Subteam', rationale: 'Risks closed.'});
  assert.throws(
    () => writePd3({projectRoot: proj.dir, release: '1.0', actorKind: 'students', who: 'Mechanical Subteam', rationale: 'Ready for effective.'}),
    /PD1 has status "exploratory"/i,
    'PD3 must refuse exploratory PD1',
  );

  // Approve PD1 as human, then approve PD3 with emitHandoff.
  writePd1({projectRoot: proj.dir, release: '1.0', actorKind: 'students', who: 'Mechanical Subteam', rationale: 'Layout approved.'});
  const res = writePd3({
    projectRoot: proj.dir,
    release: '1.0',
    actorKind: 'mentor',
    who: 'Jordan Lee',
    rationale: 'Approved for Detailed Design handoff.',
    emitHandoff: true,
  });
  assert.equal(res.document.schema, PD3_SCHEMA);
  assert.equal(res.document.status, 'approved');
  assert.equal(res.handoff?.schema, 'agent-frc/preliminary-handoff@1');
  assert.ok(existsSync(path.join(proj.relDir, 'preliminary-handoff.json')), 'PD3 --emit-handoff must write preliminary-handoff.json');

  const gate = validatePrelimCheckpointGate(proj.relDir);
  assert.equal(gate.ok, true);
  assert.equal(readPrelimCheckpoints(proj.relDir).steps.length, 3);
});

test('preliminaryGate refuses incomplete PD1-PD3 checkpoints when checkpoints/index.json exists or requireCheckpoints is true', t => {
  const proj = makeSyntheticProject(t);
  const pubDir = path.join(proj.dir, 'docs', 'preliminary-design', 'releases', '1.0');
  mkdirSync(pubDir, {recursive: true});
  writeJson(path.join(proj.dir, 'docs', 'preliminary-design', 'releases.json'), {
    current: '1.0',
    releases: ['1.0'],
    designs: {1: {name: 'Synthetic Arm'}},
    designStatus: {'1.0': 'in-progress'},
  });
  writeJson(path.join(pubDir, 'release.json'), {
    schema: 'agent-frc/preliminary-release@1',
    release: '1.0',
    issue: 'synthetic-arm-1.0',
    phase: 'preliminary-design',
    check: {project: 'cad/preliminary-design/releases/1.0'},
    missionCases: [],
  });
  const planSha256 = createHash('sha256').update(readFileSync(path.join(proj.relDir, 'judgement.json'))).digest('hex');
  writeJson(path.join(pubDir, 'layout-verdict.json'), {
    ...proj.verdict,
    inputs: {planSha256},
  });

  // Write only PD1 (PD2 & PD3 missing) so checkpoints/index.json exists -> preliminaryGate must refuse!
  writePd1({projectRoot: proj.dir, release: '1.0', actorKind: 'students', who: 'Mechanical Subteam', rationale: 'PD1 only.'});
  assert.throws(
    () => preliminaryGate({project: proj.dir, release: '1.0', run: () => { throw Error('layout check should not run before checkpoint refusal'); }}),
    /preliminary checkpoints PD1–PD3 are not complete.*PD2 checkpoint is missing.*PD3 checkpoint is missing/i,
    'preliminaryGate must refuse incomplete checkpoints before running the layout check',
  );
});

test('live API /__prelim/* serves state, enforces CSRF and --read-only 404, and handles pd1..pd3, waive, risk, and return', async t => {
  const proj = makeSyntheticProject(t, {unwaivedReopen: true, openRisk: true});

  // Control 1: --read-only returns null (treated as 404 by server).
  assert.equal(createPrelimLiveHandler({projectRoot: proj.dir, readOnly: true}), null, 'readOnly must disable live handler');

  const api = createPrelimLiveHandler({projectRoot: proj.dir, release: '1.0'});
  assert.ok(api, 'live handler should initialize for project with preliminary releases');

  const server = http.createServer((req, res) => {
    const idx = req.url.indexOf('/__prelim/');
    return api.handleRequest(req, res, idx >= 0 ? req.url.slice(idx) : req.url);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });
  const {port} = server.address();
  const base = `http://127.0.0.1:${port}`;

  // 1. GET /__prelim/state
  const stRes = await fetch(`${base}/__prelim/state`);
  assert.equal(stRes.status, 200);
  const st = await stRes.json();
  assert.equal(st.editable, true);
  assert.equal(st.release, '1.0');
  assert.deepEqual(st.releases, ['1.0']);
  assert.ok(st.readiness && st.readiness.of === 3);

  // Control 2: Cross-origin CSRF POST must be rejected with 403.
  const csrfRes = await fetch(`${base}/__prelim/pd1`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Origin: 'https://evil.example'},
    body: JSON.stringify({actorKind: 'students', who: 'Mechanical Subteam', rationale: 'CSRF test'}),
  });
  assert.equal(csrfRes.status, 403, 'cross-origin POST must be rejected with 403');

  // Control 3: Unknown route returns 404.
  const notFoundRes = await fetch(`${base}/__prelim/does-not-exist`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'});
  assert.equal(notFoundRes.status, 404);

  // 2. POST /__prelim/waive resolves the unwaived reopen premise in judgement.json without touching kickoff/premises/*.json.
  const premiseBefore = readFileSync(path.join(proj.dir, 'kickoff', 'premises', 'height-cap.json'), 'utf8');
  const waiveRes = await fetch(`${base}/__prelim/waive`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({premiseId: 'height-cap', basis: 'Measured height fits under field clearance with 40 mm margin.', decidedBy: 'Mechanical Subteam'}),
  });
  assert.equal(waiveRes.status, 200);
  const waiveData = await waiveRes.json();
  assert.equal(waiveData.ok, true);
  assert.equal(waiveData.waiver.premise, 'height-cap');
  assert.equal(readFileSync(path.join(proj.dir, 'kickoff', 'premises', 'height-cap.json'), 'utf8'), premiseBefore, 'upstream premise file must remain immutable');

  // 3. POST /__prelim/pd1 now succeeds because height-cap is waived!
  const pd1Res = await fetch(`${base}/__prelim/pd1`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({actorKind: 'students', who: 'Mechanical Subteam', rationale: 'Layout reviewed and height-cap waived.'}),
  });
  assert.equal(pd1Res.status, 200);
  const pd1Data = await pd1Res.json();
  assert.equal(pd1Data.checkpoint.status, 'approved');

  // 4. POST /__prelim/risk closes the open risk with a benchTest.
  const riskRes = await fetch(`${base}/__prelim/risk`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      id: 'roller-slip',
      risk: 'Roller friction may slip on wet surface.',
      benchTest: {measure: 'wet pull force', pass: 20, fail: 10, unit: 'N', tag: 'before-build'},
    }),
  });
  assert.equal(riskRes.status, 200);
  const riskData = await riskRes.json();
  assert.equal(riskData.risk.benchTest.measure, 'wet pull force');

  // 5. POST /__prelim/pd2 succeeds now that roller-slip has a valid benchTest.
  const pd2Res = await fetch(`${base}/__prelim/pd2`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({actorKind: 'mentor', who: 'Jordan Lee', rationale: 'Trials and bench test register complete.'}),
  });
  assert.equal(pd2Res.status, 200);
  assert.equal((await pd2Res.json()).checkpoint.status, 'approved');

  // 6. POST /__prelim/pd3 succeeds and emits preliminary-handoff.json.
  const pd3Res = await fetch(`${base}/__prelim/pd3`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({actorKind: 'mentor', who: 'Jordan Lee', rationale: 'Signed off for Detailed Design.', emitHandoff: true}),
  });
  assert.equal(pd3Res.status, 200);
  const pd3Data = await pd3Res.json();
  assert.equal(pd3Data.checkpoint.status, 'approved');
  assert.equal(pd3Data.handoff?.schema, 'agent-frc/preliminary-handoff@1');

  // 7. POST /__prelim/return writes a valid agent-frc/phase-return@1 record.
  const retRes = await fetch(`${base}/__prelim/return`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      toPhase: 'conceptual-design',
      reason: 'Stowed height grew 40 mm beyond concept box.',
      requestedAction: 'Re-run concept match sim with updated height.',
    }),
  });
  assert.equal(retRes.status, 200);
  const retData = await retRes.json();
  assert.equal(retData.phaseReturn.schema, 'agent-frc/phase-return@1');
  assert.ok(existsSync(path.join(proj.dir, retData.file)), 'phase return file must be written under returns/');
});

test('review.html and preliminary-review-index.html ship Pit Control Deck palette, sticky PD1-PD3 console, Risk register, and Readiness scorecard', () => {
  const reviewHtml = readFileSync(path.join(ROOT, 'templates', 'preliminary-review', 'review.html'), 'utf8');
  const indexHtml = readFileSync(path.join(ROOT, 'templates', 'preliminary-review-index.html'), 'utf8');

  // Pit Control Deck palette tokens
  for (const token of ['--navy:#0f2447', '--accent:#ff8c42', '--paper:#f2f6f9']) {
    assert.ok(reviewHtml.includes(token), `review.html must define Pit Control Deck token ${token}`);
    assert.ok(indexHtml.includes(token), `preliminary-review-index.html must define Pit Control Deck token ${token}`);
  }

  // Pit Control Deck structural hooks in review.html
  assert.match(reviewHtml, /id="pit-phase-switcher"/, 'review.html must include Top Phase Switcher');
  assert.match(reviewHtml, /id="cp-console-sticky"/, 'review.html must include sticky PD1-PD3 console');
  assert.match(reviewHtml, /id="tab-pd1"[\s\S]*id="tab-pd2"[\s\S]*id="tab-pd3"/, 'review.html must include PD1, PD2, PD3 stepper tabs');
  assert.match(reviewHtml, /id="cp-workbench-bar"[^>]*hidden/, 'live workbench actor bar must start hidden for static/GitHub Pages');
  assert.match(reviewHtml, /01 · OBJECTIVES[\s\S]*02 · CONSIDERATIONS[\s\S]*03 · THINGS TO EXPLORE/, 'review.html must include 3-column About this phase drawer');
  assert.match(reviewHtml, /id="cargoCard"/, 'review.html must include Cargo / Launch-Cone Self-Clearance card');
  assert.match(reviewHtml, /id="adjustmentCards"/, 'review.html must include Mechanical Adjustment End-Clearance cards');
  assert.match(reviewHtml, /id="riskRegisterCard"/, 'review.html must include Risk & Bench-Test Register card');
  assert.match(reviewHtml, /id="readinessScorecard"/, 'review.html must include Effective-Readiness 3-of-3 Scorecard');
  assert.match(reviewHtml, /id="authorityChecklist"/, 'review.html must include Pre-Gate Authority Checklist');
  assert.match(reviewHtml, /id="handoffPreview"/, 'review.html must include preliminary-handoff@1 preview');
  assert.match(reviewHtml, /\.\/__prelim\/state/, 'review.html must probe ./__prelim/state for live workbench mode');
  assert.match(reviewHtml, /detectPageRelease/, 'review.html must scope live state queries to the active release');
  assert.match(reviewHtml, /Stage Gate Receipt \(gate\.json\)/, 'review.html must display stage gate receipt in PD3');

  // CSS polish regressions: #links horizontal gap/separator and .cp-wb-actor input specificity/contrast after generic input rule
  assert.match(reviewHtml, /#links\{[^}]*display:flex[^}]*gap:6px 14px[^}]*\}/, 'review.html must space header #links with flex gap');
  assert.match(reviewHtml, /#links a\+a::before\{[^}]*content:"·"[^}]*margin-right:14px[^}]*\}/, 'review.html must separate adjacent header #links with a middle dot');
  const genericInputRule = 'button,select,input:not([type=checkbox]):not([type=range]){';
  const actorHardenedRule = '.cp-wb-actor select,.cp-wb-actor input#cp-wb-actor-who,.cp-wb-actor input:not([type=checkbox]):not([type=range]){';
  const genericIdx = reviewHtml.indexOf(genericInputRule);
  const actorIdx = reviewHtml.indexOf(actorHardenedRule);
  assert.ok(genericIdx >= 0, 'review.html must contain the generic button/select/input rule');
  assert.ok(actorIdx > genericIdx, 'hardened .cp-wb-actor input rule must appear AFTER the generic input rule so it is never overridden to white-on-white');
  assert.equal(reviewHtml.slice(0, genericIdx).includes('.cp-wb-actor select,.cp-wb-actor input{'), false, 'shadowed .cp-wb-actor rule must not remain before the generic input rule');
  const actorRuleSlice = reviewHtml.slice(actorIdx, actorIdx + 420);
  assert.match(actorRuleSlice, /background:#15315c;color:#fff/, '.cp-wb-actor inputs must keep dark background and white text');
  assert.match(actorRuleSlice, /\.cp-wb-actor input::placeholder\{color:#b8cce2;opacity:1\}/, '.cp-wb-actor input placeholder must stay legible on dark background');
  assert.match(actorRuleSlice, /\.cp-wb-actor select:disabled,\.cp-wb-actor input:disabled\{background:#102748;color:#dbe7f4;opacity:\.9\}/, '.cp-wb-actor disabled inputs must retain readable contrast');
});

test('prelim live API resolves published layout-verdict.json when cad records/ are absent and scopes multi-release URLs by path', async t => {
  // Catches clean-clone PD3 showing "1 of 3 INCOMPLETE — No issued layout verdict yet" when gitignored
  // cad/.../records/ folders are absent, and catches historical release views leaking the latest release.
  const proj = makeSyntheticProject(t, {release: '1.0'});
  const rel1 = path.join(proj.dir, 'cad', 'preliminary-design', 'releases', '1.0');
  const rel2 = path.join(proj.dir, 'cad', 'preliminary-design', 'releases', '2.0');
  const pub1 = path.join(proj.dir, 'docs', 'preliminary-design', 'releases', '1.0');
  const pub2 = path.join(proj.dir, 'docs', 'preliminary-design', 'releases', '2.0');
  mkdirSync(rel2, {recursive: true});
  mkdirSync(pub1, {recursive: true});
  mkdirSync(pub2, {recursive: true});

  // Publish 1.0 verdict + gate.json, then delete gitignored cad/.../records/ (clean clone simulation).
  writeJson(path.join(pub1, 'layout-verdict.json'), proj.verdict);
  writeJson(path.join(pub1, 'gate.json'), {
    schema: 'agent-frc/stage-gate@1',
    phase: 'preliminary-design',
    design: '1.0',
    verdict: 'pass',
    date: '2026-12-31',
    elapsedSeconds: 12,
    commit: 'abc1234567890',
  });
  rmSync(path.join(rel1, 'records'), {recursive: true, force: true});

  // Add release 2.0 with NO verdict anywhere (control: must stay 1 of 3 with "No issued layout verdict yet").
  const j1 = JSON.parse(readFileSync(path.join(rel1, 'judgement.json'), 'utf8'));
  writeJson(path.join(rel2, 'judgement.json'), {
    ...j1,
    issue: 'synthetic-arm-2.0',
    source: {file: 'cad/preliminary-design/releases/2.0/design.json'},
    records: {folder: 'cad/preliminary-design/releases/2.0/records'},
  });
  writeJson(path.join(rel2, 'design.json'), JSON.parse(readFileSync(path.join(rel1, 'design.json'), 'utf8')));

  const api = createPrelimLiveHandler({projectRoot: proj.dir});
  const server = http.createServer((req, res) => api.handleRequest(req, res, '/__prelim/state'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });
  const {port} = server.address();
  const base = `http://127.0.0.1:${port}`;

  // Release 1.0 requested via URL path must NOT leak 2.0 and MUST resolve docs/1.0/layout-verdict.json -> 3 of 3!
  const r1 = await (await fetch(`${base}/preliminary-design/releases/1.0/__prelim/state`)).json();
  assert.equal(r1.release, '1.0');
  assert.equal(r1.verdict?.issue, 'synthetic-arm-1.0');
  assert.equal(r1.readiness?.met, 3);
  assert.equal(r1.readiness?.of, 3);
  assert.equal(r1.stageGate?.verdict, 'pass');

  // Control: release 2.0 has no verdict in records/ or docs/ -> readiness must report 1 of 3 ("No issued layout verdict yet").
  const r2 = await (await fetch(`${base}/preliminary-design/releases/2.0/__prelim/state`)).json();
  assert.equal(r2.release, '2.0');
  assert.equal(r2.verdict, null);
  assert.equal(r2.readiness?.met, 1);
  assert.match(r2.readiness?.criteria?.[0]?.reasons?.[0] || '', /No issued layout verdict yet/);
});

test('PD3 handoff emission preserves envelope, mass, gateVerdict, and verdictFile from published layout-verdict.json when records/ are absent', async t => {
  // Catches approving PD3 on a clean checkout (no gitignored cad/.../records/) stripping envelopesMm,
  // budgets.massRangeKg, budgets.massLimits, origin.gateVerdict, and blockout.verdictFile.
  const proj = makeSyntheticProject(t, {release: '1.0'});
  const rel1 = path.join(proj.dir, 'cad', 'preliminary-design', 'releases', '1.0');
  const pub1 = path.join(proj.dir, 'docs', 'preliminary-design', 'releases', '1.0');
  mkdirSync(pub1, {recursive: true});

  const publishedVerdict = {
    ...proj.verdict,
    envelope: {stowedHeightMm: 494, frameLengthMm: 671, frameWidthMm: 671},
    weight: {rangeKg: [42.5, 46.6], limits: [{rule: 'limit.r103', status: 'pass'}]},
  };
  writeJson(path.join(pub1, 'layout-verdict.json'), publishedVerdict);
  rmSync(path.join(rel1, 'records'), {recursive: true, force: true});

  const api = createPrelimLiveHandler({projectRoot: proj.dir});
  const server = http.createServer((req, res) => {
    const idx = req.url.indexOf('/__prelim/');
    return api.handleRequest(req, res, idx >= 0 ? req.url.slice(idx) : req.url);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });
  const {port} = server.address();
  const base = `http://127.0.0.1:${port}`;
  const post = (route, payload) => fetch(`${base}${route}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  });

  assert.equal((await post('/preliminary-design/releases/1.0/__prelim/pd1', {
    actorKind: 'students', who: 'Mechanical Subteam', rationale: 'Layout reviewed.',
  })).status, 200);
  assert.equal((await post('/preliminary-design/releases/1.0/__prelim/pd2', {
    actorKind: 'students', who: 'Mechanical Subteam', rationale: 'Trials reviewed.',
  })).status, 200);
  const pd3Res = await post('/preliminary-design/releases/1.0/__prelim/pd3', {
    actorKind: 'mentor', who: 'Jordan Lee', rationale: 'Ready for handoff.', emitHandoff: true,
  });
  assert.equal(pd3Res.status, 200);
  const pd3Body = await pd3Res.json();
  assert.equal(pd3Body.handoff?.origin?.gateVerdict, 'layout-checked');
  assert.equal(pd3Body.handoff?.envelopesMm?.stowedHeightMm, 494);
  assert.deepEqual(pd3Body.handoff?.budgets?.massRangeKg, [42.5, 46.6]);
  assert.equal(pd3Body.handoff?.budgets?.massLimits?.length, 1);
  assert.equal(pd3Body.handoff?.blockout?.verdictFile, 'docs/preliminary-design/releases/1.0/layout-verdict.json');

  // Control: mismatched issue in published layout-verdict.json must be rejected instead of cross-contaminating.
  writeJson(path.join(pub1, 'layout-verdict.json'), {...publishedVerdict, issue: 'other-release-2.0'});
  const rejected = extractPreliminaryHandoff({projectRoot: proj.dir, release: '1.0', inputsDir: rel1});
  assert.equal(rejected.origin.gateVerdict, null);
  assert.deepEqual(rejected.envelopesMm, {});
  assert.equal(rejected.blockout.verdictFile, null);
});
