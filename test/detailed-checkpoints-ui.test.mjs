/**
 * @lane merge
 * @subject scripts/detailed-checkpoints.mjs
 * @subject scripts/detailed-live-api.mjs
 * @subject scripts/detailed-workbench-page.mjs
 * @subject scripts/detailed-design-release.mjs
 * @subject templates/detailed-design-index.html
 * @subject templates/robot-highlights.html
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  SUBSYSTEM_LEDGER_SCHEMA,
  readDetailedCheckpoints,
  renderWorkListMarkdown,
  seedSubsystemLedger,
  validateDetailedCheckpointGate,
  validateSubsystemLedger,
  writeDd1,
  writeDd2,
  writeDd3,
} from '../scripts/detailed-checkpoints.mjs';
import {createDetailedLiveHandler} from '../scripts/detailed-live-api.mjs';
import {DETAILED_WORKBENCH_MARKER, enhanceDetailedReviewHtml} from '../scripts/detailed-workbench-page.mjs';
import {buildPreliminaryHandoff, seedDetailed, validateDetailedHandoff} from '../scripts/phase-contracts.mjs';
import {recordResult} from '../scripts/bench-tests.mjs';

function makeProject(t, {withBenchTest = true} = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'detailed-wb-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));

  const handoffPath = path.join(root, 'cad/preliminary-design/releases/1.0/preliminary-handoff.json');
  mkdirSync(path.dirname(handoffPath), {recursive: true});
  const handoff = buildPreliminaryHandoff({
    mode: 'promoted',
    preliminaryRelease: '1.0',
    architectureName: 'Tilting Carrier',
    issue: 'tilting-carrier-1.0',
    gateVerdict: 'layout-checked',
    envelopesMm: {frameLengthMm: 711.2, frameWidthMm: 711.2},
    budgets: {minBusV: 9.0, massRangeKg: [41.0, 44.5], massLimits: [{name: 'Inspection max', limitKg: 52.0, status: 'pass'}]},
    benchTests: withBenchTest
      ? [
          {id: 'pull-out', risk: 'Retention grip under shock', measure: 'Pull-out force', pass: 40, fail: 25, unit: 'N', tag: 'before-build'},
          {id: 'cycle-wear', risk: 'Belt wear over matches', measure: 'Tension drop', pass: 5, fail: 15, unit: '%', tag: 'on-robot'},
        ]
      : [],
    firstWorkItems: [
      {id: 'frame-detail', title: 'Replace frame blockout with machined rails', basis: 'Hold 1 mm clearance reserve.'},
    ],
  });
  writeFileSync(handoffPath, JSON.stringify(handoff, null, 2) + '\n');

  seedDetailed({
    projectRoot: root,
    design: '1.0',
    fromPreliminary: 'cad/preliminary-design/releases/1.0/preliminary-handoff.json',
  });
  const designDir = path.join(root, 'cad/detailed-design/designs/1.0');
  return {root, designDir, handoff};
}

function writeReadiness(root, {eligibility = 'pass', stepSha256 = 'a'.repeat(64), findings = []} = {}) {
  const file = path.join(root, 'cad/detailed-design/designs/1.0/readiness.json');
  const doc = {
    schema: 'agent-frc/mechanical-readiness-result@1',
    configuration: 'Tilting Carrier detailed stowed',
    stepSha256,
    archiveSha256: 'b'.repeat(64),
    buildReadiness: eligibility,
    showcaseEligibility: eligibility,
    findings,
  };
  writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  return {file, doc};
}

test('subsystem-ledger@1 seeds from handoff + design.json, renders markdown, and catches invalid ledger controls', t => {
  const {root, designDir} = makeProject(t);
  const {filePath, workListPath, ledger} = seedSubsystemLedger({
    projectRoot: root,
    design: '1.0',
    writeWorkList: true,
  });

  assert.equal(ledger.schema, SUBSYSTEM_LEDGER_SCHEMA);
  assert.ok(existsSync(filePath));
  assert.ok(existsSync(workListPath));
  assert.ok(ledger.subsystems.length >= 4);
  assert.ok(ledger.workItems.some(w => w.kind === 'risk' && w.id.includes('pull-out')));
  assert.deepEqual(validateSubsystemLedger(ledger), {ok: true, errors: []});

  const md = renderWorkListMarkdown(ledger);
  assert.match(md, /# Detailed Design Work List: 1\.0/);
  assert.match(md, /\| Risk \| ID \| Subsystem \| Owner \| Blockout Replaced \| COTS \| Status \| Open Returns \|/);

  // Failing controls: invalid status, duplicate subsystem ID, missing failCriterion.
  const badStatus = structuredClone(ledger);
  badStatus.subsystems[0].status = 'invented-status';
  assert.equal(validateSubsystemLedger(badStatus).ok, false);

  const dupId = structuredClone(ledger);
  dupId.subsystems.push({...structuredClone(dupId.subsystems[0])});
  assert.equal(validateSubsystemLedger(dupId).ok, false);

  const badWork = structuredClone(ledger);
  badWork.workItems[0].failCriterion = '';
  assert.equal(validateSubsystemLedger(badWork).ok, false);

  // LF-only check on written JSON.
  assert.doesNotMatch(readFileSync(path.join(designDir, 'subsystem-ledger.json'), 'utf8'), /\r\n/);
});

test('DD2 refuses failing before-build bench tests and incomplete non-returned subsystems, while allowing returned subsystems in exploratory mode', t => {
  const {root, designDir} = makeProject(t, {withBenchTest: true});
  const {ledger} = seedSubsystemLedger({projectRoot: root, design: '1.0'});

  // Exploratory DD2 allows returned/queued subsystems so unrelated subsystems stay unblocked.
  ledger.subsystems[0].status = 'returned';
  ledger.subsystems[0].openReturnIds = ['ret-example-1'];
  writeFileSync(path.join(designDir, 'subsystem-ledger.json'), JSON.stringify(ledger, null, 2) + '\n');

  const exploratory = writeDd2({
    projectRoot: root,
    design: '1.0',
    status: 'exploratory',
    actor: {kind: 'agent-exploratory', who: 'agent-exploratory'},
    rationale: 'Subsystem 0 returned; unrelated subsystems continue detailing.',
  });
  assert.equal(exploratory.checkpoint.status, 'exploratory');
  assert.deepEqual(exploratory.checkpoint.subsystemsSummary.returned, [ledger.subsystems[0].id]);

  // Failing control 1: approved DD2 refused when non-returned subsystems are not checked/ready.
  assert.throws(() => writeDd2({
    projectRoot: root,
    design: '1.0',
    status: 'approved',
    actor: {kind: 'students', who: 'Mechanical Subteam'},
    rationale: 'Trying to approve before detailing finished.',
  }), /non-returned subsystems must be checked or ready/);

  // Mark all non-returned subsystems checked/ready.
  for (const s of ledger.subsystems) {
    if (s.status !== 'returned') s.status = 'checked';
  }
  writeFileSync(path.join(designDir, 'subsystem-ledger.json'), JSON.stringify(ledger, null, 2) + '\n');

  // Failing control 2: approved DD2 refused when before-build bench test has no passing result or fails.
  assert.throws(() => writeDd2({
    projectRoot: root,
    design: '1.0',
    status: 'approved',
    actor: {kind: 'students', who: 'Mechanical Subteam'},
    rationale: 'Trying to approve with missing bench result.',
  }), /bench tests have open problems/);

  // Record a failing before-build bench result (20 N <= 25 N fail limit): still refused!
  recordResult({project: root, design: '1.0', test: 'pull-out', value: 20});
  assert.throws(() => writeDd2({
    projectRoot: root,
    design: '1.0',
    status: 'approved',
    actor: {kind: 'students', who: 'Mechanical Subteam'},
    rationale: 'Trying to approve with failing bench test.',
  }), /did not pass/);

  // Record a passing before-build bench result (45 N >= 40 N) + owner/plan on on-robot test -> DD2 approval succeeds!
  recordResult({project: root, design: '1.0', test: 'pull-out', value: 45});
  const benchPath = path.join(designDir, 'bench-tests.json');
  const benchDoc = JSON.parse(readFileSync(benchPath, 'utf8'));
  benchDoc.tests.find(x => x.id === 'cycle-wear').owner = 'Pit Crew';
  benchDoc.tests.find(x => x.id === 'cycle-wear').plan = 'Inspect after 10 practice runs';
  writeFileSync(benchPath, JSON.stringify(benchDoc, null, 2) + '\n');

  const approved = writeDd2({
    projectRoot: root,
    design: '1.0',
    status: 'approved',
    actor: {kind: 'students', who: 'Mechanical Subteam'},
    rationale: 'All non-returned subsystems checked and before-build bench test passed.',
  });
  assert.equal(approved.checkpoint.status, 'approved');
  assert.equal(approved.checkpoint.benchGate.ready, true);
});

test('DD3 hard-refuses agent-exploratory and non-passing readiness.json, and emits detailed-handoff@1 when passing', t => {
  const {root, designDir} = makeProject(t, {withBenchTest: false});
  const {ledger} = seedSubsystemLedger({projectRoot: root, design: '1.0'});
  for (const s of ledger.subsystems) s.status = 'ready';
  writeFileSync(path.join(designDir, 'subsystem-ledger.json'), JSON.stringify(ledger, null, 2) + '\n');

  writeDd1({
    projectRoot: root,
    design: '1.0',
    status: 'approved',
    actor: {kind: 'students', who: 'CAD Lead'},
    rationale: 'Fusion anchor and subsystem ledger verified.',
    fusionAuthorityRef: 'cad/fusion-authority.json',
    fusionLineageRef: 'cad/lineage.json',
  });
  writeDd2({
    projectRoot: root,
    design: '1.0',
    status: 'approved',
    actor: {kind: 'mentor', who: 'Design Mentor'},
    rationale: 'All subsystems ready and bench gate clear.',
  });

  // Failing control 1: non-passing readiness.json refused.
  writeReadiness(root, {eligibility: 'open', findings: [{domain: 'service', status: 'open', subject: 'cover', reason: 'tool access blocked'}]});
  assert.throws(() => writeDd3({
    projectRoot: root,
    design: '1.0',
    status: 'approved',
    actor: {kind: 'students', who: 'CAD Lead'},
    rationale: 'Trying to pass with open readiness.',
  }), /showcaseEligibility="open"/);

  // Switch to passing readiness.json.
  const {doc: passReadiness} = writeReadiness(root, {eligibility: 'pass'});

  // Failing control 2: agent-exploratory hard-refused even with passing readiness.
  assert.throws(() => writeDd3({
    projectRoot: root,
    design: '1.0',
    status: 'exploratory',
    actor: {kind: 'agent-exploratory', who: 'agent-exploratory'},
    rationale: 'Agent attempting DD3.',
  }), /agent-exploratory is refused/);

  // Failing control 3: placeholder actor.who refused.
  assert.throws(() => writeDd3({
    projectRoot: root,
    design: '1.0',
    status: 'approved',
    actor: {kind: 'students', who: 'TBD'},
    rationale: 'Placeholder reviewer.',
  }), /placeholder/i);

  // Passing DD3 with human actor + emitHandoff.
  const res = writeDd3({
    projectRoot: root,
    design: '1.0',
    status: 'approved',
    actor: {kind: 'mentor', who: 'Lead Mechanical Mentor'},
    rationale: '5-step mechanical readiness verified against authoritative readiness.json.',
    emitHandoff: true,
  });
  assert.equal(res.checkpoint.status, 'approved');
  assert.ok(res.handoff);
  assert.deepEqual(validateDetailedHandoff(res.handoff), {ok: true, errors: []});
  assert.ok(existsSync(path.join(designDir, 'detailed-handoff.json')));

  const gate = validateDetailedCheckpointGate({projectRoot: root, design: '1.0', readiness: passReadiness});
  assert.deepEqual(gate.errors, []);
  assert.equal(gate.ok, true);

  const loaded = readDetailedCheckpoints({projectRoot: root, design: '1.0'});
  assert.equal(loaded.index.checkpoints.dd1.status, 'approved');
  assert.equal(loaded.index.checkpoints.dd2.status, 'approved');
  assert.equal(loaded.index.checkpoints.dd3.status, 'approved');
});

test('/__detailed/* live API serves state, dd1..dd3, ledger, bench-result, return, and enforces CSRF + --read-only 404 controls', async t => {
  const {root, designDir} = makeProject(t, {withBenchTest: true});
  const {ledger} = seedSubsystemLedger({projectRoot: root, design: '1.0'});
  writeReadiness(root, {eligibility: 'pass'});

  // Failing control: --read-only returns null (so server answers 404).
  assert.equal(createDetailedLiveHandler({projectRoot: root, readOnly: true}), null);

  const api = createDetailedLiveHandler({projectRoot: root, readOnly: false});
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname.startsWith('/__detailed/')) {
      api.handleRequest(req, res, pathname);
    } else {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  // 1. GET /__detailed/state
  const stateRes = await fetch(`${baseUrl}/__detailed/state?design=1.0`);
  assert.equal(stateRes.status, 200);
  const state = await stateRes.json();
  assert.equal(state.editable, true);
  assert.equal(state.design, '1.0');
  assert.equal(state.ledger.schema, SUBSYSTEM_LEDGER_SCHEMA);
  assert.equal(state.readiness.showcaseEligibility, 'pass');

  // 2. Failing control: Cross-origin POST rejected with 403 (CSRF protection).
  const csrfRes = await fetch(`${baseUrl}/__detailed/dd1`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Origin: 'http://evil.invalid'},
    body: JSON.stringify({design: '1.0', status: 'approved', actor: {kind: 'students', who: 'CAD Lead'}, rationale: 'test'}),
  });
  assert.equal(csrfRes.status, 403);

  // 3. POST /__detailed/dd1
  const dd1Res = await fetch(`${baseUrl}/__detailed/dd1`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      design: '1.0',
      status: 'approved',
      actor: {kind: 'students', who: 'CAD Lead'},
      rationale: 'Anchor locked via live API.',
      fusionAuthorityRef: 'cad/fusion-authority.json',
    }),
  });
  assert.equal(dd1Res.status, 200);
  const dd1Body = await dd1Res.json();
  assert.equal(dd1Body.checkpoints.dd1.status, 'approved');

  // 4. POST /__detailed/ledger (update every subsystem to checked, assign owner & verified COTS)
  for (const sub of ledger.subsystems) {
    const lRes = await fetch(`${baseUrl}/__detailed/ledger`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        design: '1.0',
        subsystemId: sub.id,
        status: 'checked',
        owner: 'Mechanical Subteam',
        cotsStatus: 'verified',
        replacedSolids: sub.blockoutSolids,
      }),
    });
    assert.equal(lRes.status, 200);
  }

  // 5. POST /__detailed/bench-result (pass before-build + plan on-robot)
  const b1Res = await fetch(`${baseUrl}/__detailed/bench-result`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({design: '1.0', test: 'pull-out', value: 46, note: 'Passed on fixture'}),
  });
  assert.equal(b1Res.status, 200);
  const b2Res = await fetch(`${baseUrl}/__detailed/bench-result`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({design: '1.0', test: 'cycle-wear', tag: 'on-robot', owner: 'Drive Team', plan: 'Measure after practice'}),
  });
  assert.equal(b2Res.status, 200);
  const b2Body = await b2Res.json();
  assert.equal(b2Body.benchTests.ready, true);

  // 6. POST /__detailed/dd2 & POST /__detailed/dd3
  const dd2Res = await fetch(`${baseUrl}/__detailed/dd2`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({design: '1.0', status: 'approved', actor: {kind: 'students', who: 'CAD Lead'}, rationale: 'All subsystems checked & bench passed.'}),
  });
  assert.equal(dd2Res.status, 200);

  const dd3Res = await fetch(`${baseUrl}/__detailed/dd3`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({design: '1.0', status: 'approved', actor: {kind: 'mentor', who: 'Build Mentor'}, rationale: 'Readiness gate passed.', emitHandoff: true}),
  });
  assert.equal(dd3Res.status, 200);
  const dd3Body = await dd3Res.json();
  assert.equal(dd3Body.checkpoints.dd3.status, 'approved');
  assert.ok(dd3Body.handoff.detailed);

  // 7. POST /__detailed/return opens phase-return@1 and marks affected subsystem returned
  const firstSubId = ledger.subsystems[0].id;
  const retRes = await fetch(`${baseUrl}/__detailed/return`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      design: '1.0',
      subsystemId: firstSubId,
      toPhase: 'preliminary-design',
      reason: 'Gearbox clearance fell below 1 mm reservation.',
      requestedAction: 'Widen subsystem envelope by 12 mm.',
    }),
  });
  assert.equal(retRes.status, 200);
  const retBody = await retRes.json();
  assert.equal(retBody.returnRecord.schema, 'agent-frc/phase-return@1');
  assert.equal(retBody.returnRecord.status, 'open');
  const updatedSub = retBody.ledger.subsystems.find(s => s.id === firstSubId);
  assert.equal(updatedSub.status, 'returned');
  assert.ok(updatedSub.openReturnIds.includes(retBody.returnRecord.returnId));
  assert.ok(existsSync(path.join(root, retBody.returnFile)));
  assert.ok(existsSync(path.join(designDir, 'detailed-handoff.json')));
});

test('Detailed Pit Control Deck HTML renders Subsystem Matrix, 4 Reservation Gauges, Bench Drawer, 5-Step Readiness (no synthesized pass), and 3D Pair Inspector', t => {
  const {root} = makeProject(t, {withBenchTest: true});
  const {ledger} = seedSubsystemLedger({projectRoot: root, design: '1.0'});
  const benchTests = JSON.parse(readFileSync(path.join(root, 'cad/detailed-design/designs/1.0/bench-tests.json'), 'utf8'));
  const baseReview = '<!doctype html><html lang="en"><head><title>Review</title></head><main><div id="stage"></div></main></html>';

  // Control: when readiness.json is absent, 5-step readiness card MUST NOT synthesize a pass badge for showcaseEligibility.
  const withoutReadiness = enhanceDetailedReviewHtml(baseReview, {
    designId: '1.0',
    designRecord: {fusion: {archiveSha256: 'b'.repeat(64), stepSha256: 'a'.repeat(64), configuration: 'Stowed'}},
    ledger,
    benchTests,
    verdict: {
      status: 'layout-checked',
      motions: {acquire: {minGapMm: 2.4, allowanceMm: 1.0, findings: [{a: 'intake_arm', b: 'frame_rails', kind: 'failing-overlap', gapMm: -0.4}]}},
      weight: {rangeKg: [41.0, 44.5], limits: [{limitKg: 52.0}], cgDeltaMm: 8.5},
      electrical: {motions: {acquire: {minBusV: 10.2}}},
      attachment: {floating: []},
    },
    readiness: null,
  });

  assert.ok(withoutReadiness.includes(DETAILED_WORKBENCH_MARKER));
  assert.match(withoutReadiness, /id="cp-console-sticky"/);
  assert.match(withoutReadiness, /data-checkpoint="dd1"/);
  assert.match(withoutReadiness, /data-checkpoint="dd2"/);
  assert.match(withoutReadiness, /data-checkpoint="dd3"/);
  assert.match(withoutReadiness, /data-about-phase="dd1"/);
  assert.match(withoutReadiness, /data-about-phase="dd2"/);
  assert.match(withoutReadiness, /data-about-phase="dd3"/);
  assert.match(withoutReadiness, /id="dd-subsystem-matrix"/);
  assert.match(withoutReadiness, /data-gauge="clearance"/);
  assert.match(withoutReadiness, /data-gauge="inspection-mass"/);
  assert.match(withoutReadiness, /50% reserve/);
  assert.match(withoutReadiness, /data-gauge="cg-delta"/);
  assert.match(withoutReadiness, /data-gauge="loaded-vbus"/);
  assert.match(withoutReadiness, /id="dd-bench-drawer"/);
  assert.match(withoutReadiness, /Before-Build Gate Tests/);
  assert.match(withoutReadiness, /On-Robot Tests/);
  assert.match(withoutReadiness, /Fail to Pass scale/);
  assert.match(withoutReadiness, /1\. Identity/);
  assert.match(withoutReadiness, /2\. Interference &amp; Attachment/);
  assert.match(withoutReadiness, /3\. Shop &amp; Service/);
  assert.match(withoutReadiness, /4\. Loads &amp; Hardening/);
  assert.match(withoutReadiness, /5\. Verdict &amp; Bench Gate/);
  assert.match(withoutReadiness, /unverified/);
  assert.match(withoutReadiness, /Failing Overlap/);
  assert.match(withoutReadiness, /Unresolved Boolean/);
  assert.match(withoutReadiness, /Declared Fit/);
  assert.match(withoutReadiness, /Floating/);
  assert.match(withoutReadiness, /Reservation Breach/);
  assert.match(withoutReadiness, /#00b4d8/);
  assert.match(withoutReadiness, /#e63946/);
  assert.match(withoutReadiness, /0\.12/);

  // Upgraded templates carry Pit Control Deck tokens and Phase Switcher.
  const catalogTpl = readFileSync(new URL('../templates/detailed-design-index.html', import.meta.url), 'utf8');
  assert.match(catalogTpl, /--navy:#0f2447/);
  assert.match(catalogTpl, /--accent:#ff8c42/);
  assert.match(catalogTpl, /--paper:#f2f6f9/);
  assert.match(catalogTpl, /Barlow Condensed/);
  assert.match(catalogTpl, /pit-phase-switcher/);

  const highlightsTpl = readFileSync(new URL('../templates/robot-highlights.html', import.meta.url), 'utf8');
  assert.match(highlightsTpl, /--navy:#0f2447/);
  assert.match(highlightsTpl, /--accent:#ff8c42/);
  assert.match(highlightsTpl, /--paper:#f2f6f9/);
  assert.match(highlightsTpl, /Barlow Condensed/);
  assert.match(highlightsTpl, /\{\{phaseSwitcher\}\}/);
});
