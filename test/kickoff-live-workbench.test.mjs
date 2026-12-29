/** @lane merge */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  writeArchetypeApproval,
  writeCandidatePool,
  writeMotionNarratives,
  writeMotionScope,
} from '../scripts/kickoff-checkpoints.mjs';
import {writeRoleSelection} from '../scripts/role-select.mjs';
import {createShowcaseServer} from '../scripts/showcase-serve.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function makeConceptDoc(id, name, {topSpeedFtS = 14, capPieces = 4} = {}) {
  return {
    schema: 'frc-design-kernel/concept@1',
    id,
    name,
    basis: 'Synthetic unit-test concept.',
    body: {
      frameLength: {value: 28, unit: 'in', label: 'assumed', basis: 'synthetic frame'},
      frameWidth: {value: 28, unit: 'in', label: 'assumed', basis: 'synthetic frame'},
      bumper: {value: 3.25, unit: 'in', label: 'assumed', basis: 'synthetic bumper'},
      stowedHeight: {value: 24, unit: 'in', label: 'assumed', basis: 'synthetic stow'},
      maxHeight: {value: 48, unit: 'in', label: 'assumed', basis: 'synthetic reach'},
      maxReach: {value: 10, unit: 'in', label: 'assumed', basis: 'synthetic reach'},
    },
    mass: {min: 95, max: 112, unit: 'lb', label: 'assumed', basis: 'synthetic mass'},
    drive: {
      type: 'swerve',
      topSpeed: {value: topSpeedFtS, unit: 'ft/s', label: 'assumed', basis: 'synthetic drive'},
      accel: {value: 12, unit: 'ft/s2', label: 'assumed', basis: 'synthetic accel'},
      rotation: {value: 360, unit: 'deg/s', label: 'assumed', basis: 'synthetic rot'},
    },
    inputs: [{
      id: 'intake',
      face: 'front',
      width: {value: 20, unit: 'in', label: 'assumed', basis: 'synthetic'},
      extension: {value: 4, unit: 'in', label: 'assumed', basis: 'synthetic'},
      pieces: ['orb'],
      headingTolerance: {value: 25, unit: 'deg', label: 'assumed', basis: 'synthetic'},
      acquireHeight: {min: 0, max: 6, unit: 'in', label: 'assumed', basis: 'synthetic'},
      secondsPerPiece: {value: 0.6, unit: 's', label: 'assumed', basis: 'synthetic'},
      requiresStop: false,
    }],
    storage: {
      capacity: {
        orb: {value: capPieces, unit: 'pieces', label: 'assumed', basis: 'synthetic hopper'},
      },
      transferTime: {value: 0.2, unit: 's', label: 'assumed', basis: 'synthetic'},
    },
    outputs: [{
      id: 'scorer',
      face: 'front',
      kind: 'place',
      pieces: ['orb'],
      secondsPerPiece: {value: 0.5, unit: 's', label: 'assumed', basis: 'synthetic'},
      requiresStop: true,
      successFraction: {value: 0.95, unit: '1', label: 'assumed', basis: 'synthetic'},
      place: {
        standOff: {min: 0, max: 12, unit: 'in', label: 'assumed', basis: 'synthetic'},
        headingTolerance: {value: 15, unit: 'deg', label: 'assumed', basis: 'synthetic'},
        releaseHeight: {min: 18, max: 36, unit: 'in', label: 'assumed', basis: 'synthetic'},
      },
    }],
  };
}

function createSyntheticProject() {
  const projRoot = mkdtempSync(path.join(tmpdir(), 'agent-frc-live-wb-'));
  const kickoffDir = path.join(projRoot, 'kickoff');
  const conceptsDir = path.join(kickoffDir, 'concepts');
  const seededDir = path.join(projRoot, 'seeded-cast');
  const showcaseDir = path.join(projRoot, 'docs', 'concept');
  const replaysDir = path.join(showcaseDir, 'replays');
  mkdirSync(conceptsDir, {recursive: true});
  mkdirSync(seededDir, {recursive: true});
  mkdirSync(replaysDir, {recursive: true});

  // Concept files: alpha is editable (under kickoff/concepts), beta is read-only (under seeded-cast)
  const alphaConceptPath = path.join(conceptsDir, 'alpha.json');
  const betaConceptPath = path.join(seededDir, 'beta.json');
  const behPath = path.join(seededDir, 'alpha-behavior.json');
  writeFileSync(alphaConceptPath, JSON.stringify(makeConceptDoc('alpha', 'Alpha Hopper', {topSpeedFtS: 14, capPieces: 4}), null, 2) + '\n', 'utf8');
  writeFileSync(betaConceptPath, JSON.stringify(makeConceptDoc('beta', 'Seeded Beta', {topSpeedFtS: 13, capPieces: 2}), null, 2) + '\n', 'utf8');
  writeFileSync(behPath, JSON.stringify({id: 'alpha-behavior', role: 'cycle'}) + '\n', 'utf8');

  // Fake check receipt on alpha (should be cleared when conceptParams change with runConceptCheck: false)
  const alphaCheckPath = path.join(conceptsDir, 'alpha.check.json');
  const alphaCheckBytes = Buffer.from(JSON.stringify({valid: true, feasible: true}) + '\n', 'utf8');
  writeFileSync(alphaCheckPath, alphaCheckBytes);

  // Proposal check file (must be preserved when CP1 is updated)
  const propCheckPath = path.join(kickoffDir, 'proposal-check.json');
  writeFileSync(propCheckPath, JSON.stringify({ok: true, checks: ['synthetic']}) + '\n', 'utf8');

  // CP1 catalog
  const catalogPath = path.join(kickoffDir, 'motions-catalog.json');
  writeFileSync(catalogPath, JSON.stringify({
    schema: 'agent-frc/kickoff-motions-catalog@1',
    season: '2099-yard',
    clock: {autoS: 15, teleopS: 135, endgameWindowS: 20},
    motions: [
      {id: 'yard-cycle', title: 'Yard Orb Cycle', kind: 'scoring', points: 2},
      {id: 'dock-climb', title: 'Dock Climb', kind: 'endgame', points: 6},
    ],
  }, null, 2) + '\n', 'utf8');

  // CP1 scope
  const scopeOut = writeMotionScope({
    outPath: path.join(kickoffDir, 'motion-scope.json'),
    catalogFile: catalogPath,
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Focus on yard cycles and climb.',
    decisions: [
      {motionId: 'yard-cycle', disposition: 'analyze', reason: 'Primary cycle.'},
      {motionId: 'dock-climb', disposition: 'defer', reason: 'Evaluate after cycles.'},
    ],
    proposalCheckFiles: [{file: propCheckPath, summary: 'Baseline check passed.'}],
  });

  // CP2 narratives
  const evFile = path.join(kickoffDir, 'curve-ev.json');
  writeFileSync(evFile, JSON.stringify({ok: true}) + '\n', 'utf8');
  const narOut = writeMotionNarratives({
    outPath: path.join(kickoffDir, 'motion-narratives.json'),
    motionScopeFile: scopeOut.outPath,
    studies: [{
      motionId: 'yard-cycle',
      title: 'Yard Cycle Speed Curve',
      evidenceFiles: [evFile],
      curves: [{
        id: 'speed-curve',
        label: 'Top speed',
        pointer: 'drive.topSpeed',
        unit: 'm/s',
        points: [
          {value: 3.0, meanPts: 18, sePts: 1.0},
          {value: 4.0, meanPts: 30, sePts: 1.0},
          {value: 4.6, meanPts: 34, sePts: 1.0},
          {value: 5.5, meanPts: 35, sePts: 1.0},
        ],
      }],
      narrative: {
        summary: 'Top speed saturates near 4.6 m/s on the short yard loop.',
        diminishingReturns: [{
          curveId: 'speed-curve',
          pointer: 'drive.topSpeed',
          thresholdValue: 4.6,
          unit: 'm/s',
          takeaway: 'Above 4.6 m/s intake dwell dominates cycle time.',
        }],
        archetypeImplications: 'Keep fast cycler archetypes near 4.6 m/s rather than chasing peak sprint speed.',
      },
    }],
  });

  // CP2 archetypes
  const archOut = writeArchetypeApproval({
    outPath: path.join(kickoffDir, 'archetype-approval.json'),
    motionScopeFile: scopeOut.outPath,
    motionNarrativesFile: narOut.outPath,
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Approve alpha baseline archetype.',
    archetypes: [{
      id: 'alpha',
      name: 'Alpha Cyclist',
      roleSummary: 'Fast yard orb cycler.',
      bot: alphaConceptPath,
      behavior: behPath,
      driverTier: 'veteran',
      headline: {topSpeedMps: 4.2, storageCapacity: 4},
      kneeCitations: ['yard-cycle: drive.topSpeed @ 4.6'],
    }],
  });

  // Meta matrix
  const metaPath = path.join(kickoffDir, 'meta-matrix.json');
  writeFileSync(metaPath, JSON.stringify({
    schema: 'agent-frc/meta-matrix@1',
    pressures: [{
      id: 'base',
      title: 'Base Meta',
      leaderboard: [{rank: 1, id: 'alpha', name: 'Alpha Cyclist', meanMargin: 12, settled: true, roleClass: 'scorer'}],
    }],
  }, null, 2) + '\n', 'utf8');

  // CP3a role selection
  const roleOut = writeRoleSelection({
    outPath: path.join(kickoffDir, 'role-selection.json'),
    role: 'cycler',
    title: 'Primary Orb Cycler',
    rationale: 'Highest mean margin in base meta.',
    actorKind: 'students',
    who: 'Strategy Subteam',
    season: '2099-yard',
    evidenceFiles: [metaPath],
    archetypesFile: archOut.outPath,
    fallbackRole: 'defender',
    patternNarrative: 'Cycles dominate when lanes stay clear.',
  });

  // CP3b candidate pool
  writeCandidatePool({
    outPath: path.join(kickoffDir, 'candidate-pool.json'),
    roleSelectionFile: roleOut.outPath,
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Compare editable alpha concept against seeded beta.',
    candidates: [
      {
        id: 'alpha',
        name: 'Alpha Hopper',
        concept: alphaConceptPath,
        checkReceipt: {file: 'concepts/alpha.check.json', sha256: sha256(alphaCheckBytes), feasible: true},
        betsOn: 'High speed yard loop.',
        givesUp: 'Endgame lift margin.',
      },
      {
        id: 'beta',
        name: 'Seeded Beta',
        concept: betaConceptPath,
        betsOn: 'Simple low-mass chassis.',
        givesUp: 'Storage capacity.',
      },
    ],
  });

  // Replays & showcase HTML with marker blocks and Section 4 #candidates
  writeFileSync(path.join(replaysDir, 'index.html'), '<html></html>\n', 'utf8');
  writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({runs: []}, null, 2) + '\n', 'utf8');
  writeFileSync(
    path.join(showcaseDir, 'index.html'),
    [
      '<!doctype html><html><body>',
      '<!--agent-frc:cp-stepper--><nav>OLD STEPPER</nav><!--/agent-frc:cp-stepper-->',
      '<!--agent-frc:cp-sections--><section>OLD SECTIONS</section><!--/agent-frc:cp-sections-->',
      '<section id="candidates" data-checkpoint="cp4"><p>SECTION_4_PRESERVED</p></section>',
      '</body></html>\n',
    ].join('\n'),
    'utf8',
  );

  return {projRoot, kickoffDir, conceptsDir, seededDir, showcaseDir, alphaConceptPath, betaConceptPath};
}

function assertNoAbsoluteOsPaths(text, projRoot, label) {
  assert.doesNotMatch(text, /[A-Za-z]:\\/, `${label} leaked a Windows drive path`);
  assert.doesNotMatch(text, /\/Users\//, `${label} leaked a /Users/ path`);
  assert.doesNotMatch(text, /\/home\//, `${label} leaked a /home/ path`);
  assert.ok(!text.includes(projRoot), `${label} leaked temp project root`);
  assert.ok(!text.includes(projRoot.split(path.sep).join('/')), `${label} leaked POSIX temp project root`);
}

async function startServer(rootDir, opts = {}) {
  const server = createShowcaseServer(rootDir, opts);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address();
  return {server, baseUrl: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`};
}

test('Control 1: readOnly and directories without kickoff/ return 404 on /__kickoff/*', async t => {
  const proj = createSyntheticProject();
  const bareDir = mkdtempSync(path.join(tmpdir(), 'agent-frc-live-bare-'));
  writeFileSync(path.join(bareDir, 'index.html'), '<h1>Bare</h1>\n', 'utf8');
  const ro = await startServer(proj.showcaseDir, {readOnly: true});
  const bare = await startServer(bareDir);
  t.after(() => {
    ro.server.close();
    bare.server.close();
    rmSync(proj.projRoot, {recursive: true, force: true});
    rmSync(bareDir, {recursive: true, force: true});
  });

  for (const [label, srv] of [['readOnly', ro], ['no kickoff/', bare]]) {
    const getRes = await fetch(`${srv.baseUrl}/__kickoff/state`);
    assert.equal(getRes.status, 404, `${label} GET /__kickoff/state must return 404`);
    const postRes = await fetch(`${srv.baseUrl}/__kickoff/cp1`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({}),
    });
    assert.equal(postRes.status, 404, `${label} POST /__kickoff/cp1 must return 404`);
  }
});

test('Control 2: CSRF, Content-Type, method, size, actor, motionId, and path-traversal guards reject bad requests', async t => {
  const proj = createSyntheticProject();
  const srv = await startServer(proj.showcaseDir);
  t.after(() => {
    srv.server.close();
    rmSync(proj.projRoot, {recursive: true, force: true});
  });

  const post = (route, body, headers = {}) => fetch(`${srv.baseUrl}${route}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', ...headers},
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  // Cross-origin Origin header
  assert.equal((await post('/__kickoff/cp1', {}, {Origin: 'http://evil.example'})).status, 403);
  // Cross-site Sec-Fetch-Site
  assert.equal((await post('/__kickoff/cp1', {}, {'Sec-Fetch-Site': 'cross-site'})).status, 403);
  // Non-JSON Content-Type
  assert.equal((await post('/__kickoff/cp1', '{}', {'Content-Type': 'text/plain'})).status, 415);
  // Oversized body (> 262144 bytes)
  const big = JSON.stringify({actorKind: 'students', who: 'Team', rationale: 'x'.repeat(270000)});
  assert.equal((await post('/__kickoff/cp1', big)).status, 413);
  // Wrong HTTP method
  assert.equal((await fetch(`${srv.baseUrl}/__kickoff/cp1`)).status, 405);
  assert.equal((await fetch(`${srv.baseUrl}/__kickoff/state`, {method: 'POST'})).status, 405);

  // Placeholder who: "agent"
  const badActor = await post('/__kickoff/cp1', {
    actorKind: 'students',
    who: 'agent',
    rationale: 'Valid rationale.',
    decisions: [{motionId: 'yard-cycle', disposition: 'analyze', reason: 'Keep.'}],
  });
  assert.equal(badActor.status, 400);
  assert.equal((await badActor.json()).ok, false);

  // Unknown motionId
  const badMotion = await post('/__kickoff/cp1', {
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Valid rationale.',
    decisions: [{motionId: 'does-not-exist', disposition: 'analyze', reason: 'Keep.'}],
  });
  assert.equal(badMotion.status, 400);

  // Path traversal in CP3b candidate id
  const travId = await post('/__kickoff/cp3b', {
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Traversal attempt.',
    candidates: [{id: '../outside', betsOn: 'x', givesUp: 'y'}],
  });
  assert.equal(travId.status, 403);

  // Path traversal in CP2 archetype bot ref
  const travBot = await post('/__kickoff/cp2', {
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Traversal attempt.',
    archetypes: [{
      id: 'evil-bot',
      bot: '../../outside-secret.json',
      behavior: '../seeded-cast/alpha-behavior.json',
    }],
  });
  assert.equal(travBot.status, 403);

  // Attempt to mutate read-only seeded-cast concept in CP3b
  const mutateSeeded = await post('/__kickoff/cp3b', {
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Try editing seeded cast.',
    candidates: [{
      id: 'beta',
      betsOn: 'Simple chassis.',
      givesUp: 'Capacity.',
      conceptParams: {topSpeedMps: 5.0},
    }],
  });
  assert.equal(mutateSeeded.status, 403);
});

test('E2E live workbench chain: state -> cp1 -> cp2 -> cp3a -> cp3b updates receipts, markers, and concept params', async t => {
  const proj = createSyntheticProject();
  const srv = await startServer(proj.showcaseDir);
  t.after(() => {
    srv.server.close();
    rmSync(proj.projRoot, {recursive: true, force: true});
  });

  // 1. GET /__kickoff/state (auto-discovered walking up from docs/concept)
  const stRes = await fetch(`${srv.baseUrl}/__kickoff/state`);
  assert.equal(stRes.status, 200);
  assert.match(stRes.headers.get('cache-control') || '', /no-store/i);
  const stRaw = await stRes.text();
  assertNoAbsoluteOsPaths(stRaw, proj.projRoot, 'GET /__kickoff/state');
  const st = JSON.parse(stRaw);
  assert.equal(st.schema, 'agent-frc/kickoff-live-state@1');
  assert.equal(st.editable, true);
  assert.equal(st.kickoffRelDir, 'kickoff');
  assert.equal(st.defaultActor.kind, 'students');
  assert.equal(st.defaultActor.who, 'Strategy Subteam');
  assert.equal(st.state.files.motionScope, 'kickoff/motion-scope.json');
  assert.equal(st.concepts.alpha.editable, true);
  assert.equal(st.concepts.alpha.file, 'kickoff/concepts/alpha.json');
  assert.equal(st.concepts.beta.editable, false);
  assert.equal(st.concepts.beta.file, 'seeded-cast/beta.json');
  assert.equal(st.concepts.alpha.params.storagePiece, 'orb');
  assert.equal(st.concepts.alpha.params.storageCapacity, 4);

  const sameOriginHeaders = {
    'Content-Type': 'application/json',
    Origin: srv.baseUrl,
    'Sec-Fetch-Site': 'same-origin',
  };

  // 2. POST /__kickoff/cp1
  const cp1Res = await fetch(`${srv.baseUrl}/__kickoff/cp1`, {
    method: 'POST',
    headers: sameOriginHeaders,
    body: JSON.stringify({
      actorKind: 'students',
      who: 'Maya & Leo',
      rationale: 'Promote dock climb into analysis scope.',
      decisions: [
        {motionId: 'yard-cycle', disposition: 'analyze', reason: 'Core cycle.'},
        {motionId: 'dock-climb', disposition: 'analyze', reason: 'High endgame swing.'},
      ],
    }),
  });
  assert.equal(cp1Res.status, 200);
  const cp1Raw = await cp1Res.text();
  assertNoAbsoluteOsPaths(cp1Raw, proj.projRoot, 'POST /__kickoff/cp1');
  const cp1 = JSON.parse(cp1Raw);
  assert.equal(cp1.ok, true);
  assert.equal(cp1.saved, 'kickoff/motion-scope.json');
  assert.ok(cp1.delta.staleCheckpoints.includes('CP2'), 'CP2 must be flagged stale after CP1 edit');

  // Verify motion-scope.json preserved proposalChecks and index.html markers updated while keeping Section 4
  const scopeOnDisk = JSON.parse(readFileSync(path.join(proj.kickoffDir, 'motion-scope.json'), 'utf8'));
  assert.equal(scopeOnDisk.proposalChecks.length, 1);
  assert.equal(scopeOnDisk.decisions.find(d => d.motionId === 'dock-climb').disposition, 'analyze');
  const indexAfterCp1 = readFileSync(path.join(proj.showcaseDir, 'index.html'), 'utf8');
  assert.ok(!indexAfterCp1.includes('OLD STEPPER'), 'stepper marker must be refreshed');
  assert.ok(!indexAfterCp1.includes('OLD SECTIONS'), 'sections marker must be refreshed');
  assert.match(indexAfterCp1, /SECTION_4_PRESERVED/, 'Section 4 content must be preserved');
  assert.match(indexAfterCp1, /Maya &amp; Leo/, 'updated actor name must appear in refreshed HTML');
  assertNoAbsoluteOsPaths(indexAfterCp1, proj.projRoot, 'index.html after CP1');

  // 3. POST /__kickoff/cp2 (with tweak + dedupe verification)
  const cp2Res = await fetch(`${srv.baseUrl}/__kickoff/cp2`, {
    method: 'POST',
    headers: sameOriginHeaders,
    body: JSON.stringify({
      actorKind: 'students',
      who: 'Maya & Leo',
      rationale: 'Snap alpha top speed to knee at 4.6 m/s.',
      archetypes: [{id: 'alpha', roleSummary: 'Knee-tuned fast yard cycler.', driverTier: 'average'}],
      tweaks: ['alpha:topSpeedMps=4.6', 'alpha:topSpeedMps=4.6'],
    }),
  });
  assert.equal(cp2Res.status, 200);
  const cp2 = JSON.parse(await cp2Res.text());
  assert.equal(cp2.ok, true);
  assert.equal(cp2.saved, 'kickoff/archetype-approval.json');
  const archOnDisk = JSON.parse(readFileSync(path.join(proj.kickoffDir, 'archetype-approval.json'), 'utf8'));
  const archBytes = readFileSync(path.join(proj.kickoffDir, 'archetype-approval.json'));
  const alphaArch = archOnDisk.archetypes.find(a => a.id === 'alpha');
  assert.equal(alphaArch.driverTier, 'average');
  assert.equal(alphaArch.headline.topSpeedMps, 4.6);
  assert.deepEqual(alphaArch.studentTweaks, ['topSpeedMps=4.6'], 'studentTweaks must be deduped');

  // 4. POST /__kickoff/cp3a (re-pinning upstreamArchetypeApproval)
  const cp3aRes = await fetch(`${srv.baseUrl}/__kickoff/cp3a`, {
    method: 'POST',
    headers: sameOriginHeaders,
    body: JSON.stringify({
      actorKind: 'mentor',
      who: 'Coach Rivera',
      role: 'cycler',
      title: 'Primary Orb Cycler (Re-confirmed)',
      fallbackRole: 'defender',
      patternNarrative: 'Re-confirmed after knee speed tweak.',
      rationale: 'Still top ranked role.',
    }),
  });
  assert.equal(cp3aRes.status, 200);
  const cp3a = JSON.parse(await cp3aRes.text());
  assert.equal(cp3a.ok, true);
  assert.equal(cp3a.saved, 'kickoff/role-selection.json');
  const roleOnDisk = JSON.parse(readFileSync(path.join(proj.kickoffDir, 'role-selection.json'), 'utf8'));
  assert.equal(roleOnDisk.season, '2099-yard');
  assert.equal(roleOnDisk.evidence.length, 1);
  assert.equal(roleOnDisk.upstreamArchetypeApproval.sha256, sha256(archBytes));

  // 5. POST /__kickoff/cp3b (edit betsOn/givesUp + tweak alpha concept params with runConceptCheck: false)
  const cp3bRes = await fetch(`${srv.baseUrl}/__kickoff/cp3b`, {
    method: 'POST',
    headers: sameOriginHeaders,
    body: JSON.stringify({
      actorKind: 'students',
      who: 'Maya & Leo',
      rationale: 'Increase alpha capacity and top speed; keep beta read-only.',
      runConceptCheck: false,
      candidates: [
        {
          id: 'alpha',
          betsOn: 'Faster knee-tuned loop with 6-orb hopper.',
          givesUp: 'Heavier top deck.',
          conceptParams: {topSpeedMps: 4.6, storageCapacity: 6},
        },
        {
          id: 'beta',
          betsOn: 'Low-cost backup option.',
          givesUp: 'Smaller capacity.',
        },
      ],
    }),
  });
  assert.equal(cp3bRes.status, 200);
  const cp3bRaw = await cp3bRes.text();
  assertNoAbsoluteOsPaths(cp3bRaw, proj.projRoot, 'POST /__kickoff/cp3b');
  const cp3b = JSON.parse(cp3bRaw);
  assert.equal(cp3b.ok, true);
  assert.equal(cp3b.saved, 'kickoff/candidate-pool.json');
  assert.deepEqual(cp3b.modifiedConcepts, ['kickoff/concepts/alpha.json']);

  // Verify alpha concept file preserved authored unit/label/basis and updated values
  const alphaOnDisk = JSON.parse(readFileSync(proj.alphaConceptPath, 'utf8'));
  assert.equal(alphaOnDisk.drive.topSpeed.unit, 'ft/s');
  assert.equal(alphaOnDisk.drive.topSpeed.label, 'assumed');
  assert.equal(alphaOnDisk.drive.topSpeed.basis, 'synthetic drive');
  assert.ok(Math.abs(alphaOnDisk.drive.topSpeed.value * 0.3048 - 4.6) < 1e-4);
  assert.equal(alphaOnDisk.storage.capacity.orb.value, 6);
  assert.equal(alphaOnDisk.storage.capacity.orb.unit, 'pieces');

  // Verify stale checkReceipt cleared and card renders UNCHECKED
  const poolOnDisk = JSON.parse(readFileSync(path.join(proj.kickoffDir, 'candidate-pool.json'), 'utf8'));
  const alphaPool = poolOnDisk.candidates.find(c => c.id === 'alpha');
  assert.equal(alphaPool.checkReceipt, undefined, 'stale checkReceipt must be cleared when runConceptCheck is false');
  assert.equal(alphaPool.concept.sha256, sha256(readFileSync(proj.alphaConceptPath)));
  assert.equal(poolOnDisk.upstreamRoleSelection.sha256, sha256(readFileSync(path.join(proj.kickoffDir, 'role-selection.json'))));
  assert.match(cp3b.sectionsHtml, /UNCHECKED/, 'CP3b card must honestly display UNCHECKED');
  assert.ok(existsSync(path.join(proj.showcaseDir, 'index.html')));
  assert.match(readFileSync(path.join(proj.showcaseDir, 'index.html'), 'utf8'), /SECTION_4_PRESERVED/);
});
