/** @lane merge */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {buildConceptShowcase, refreshShowcaseStoryboardHtml, renderConceptShowcaseHtml} from '../scripts/concept-showcase.mjs';
import {loadKickoffCheckpoints, renderCp3Section, renderCurveSvg} from '../scripts/kickoff-storyboard.mjs';
import {scanText} from '../scripts/branch-scan.mjs';
import {checkSite, relativeLinks} from '../templates/project-ci/site-check.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

function writeJsonWithSha(filePath, obj) {
  const raw = JSON.stringify(obj, null, 2) + '\n';
  writeFileSync(filePath, raw, 'utf8');
  return createHash('sha256').update(Buffer.from(raw, 'utf8')).digest('hex');
}

function seedCp1(kickoffDir) {
  const catalogFile = path.join(kickoffDir, 'motions-catalog.json');
  const catalogSha = writeJsonWithSha(catalogFile, {
    schema: 'agent-frc/kickoff-motions-catalog@1',
    season: 'Synthetic Yard Season',
    kernelRevision: '0000000',
    clock: {autoS: 15, teleopS: 135, endgameWindowS: 20, robotsPerAlliance: 3},
    robotLimits: {maxMassKg: 54.4, massRule: 'R102', maxPerimeterM: 3.05, startHeightM: 1.05, inPlayHeightM: 1.8},
    pieces: [
      {id: 'orb', term: 'Orb', shape: 'sphere', narrowMm: 180, massKg: 0.25},
      {id: 'disc', term: 'Disc', shape: 'cylinder', narrowMm: 220, massKg: 0.32},
    ],
    motions: [
      {
        id: 'high-goal-cycle',
        kind: 'scoring',
        title: 'High Goal Orb Cycle',
        period: 'auto+teleop',
        pieces: ['orb'],
        targetKey: 'high-goal',
        points: 5,
        rpContribution: 'Scoring threshold RP (24 orbs)',
        windowNote: 'Active throughout match',
        supplyCap: 36,
        clearanceHeightM: 1.45,
        estCycleRangeS: [4.2, 6.8],
        ruleCitations: ['G201', 'S104'],
        summary: 'Collect orb from central lane and launch into elevated high goal.',
      },
      {
        id: 'under-arch-feed',
        kind: 'feed_route',
        title: 'Under-Arch Relay Feed',
        period: 'teleop',
        pieces: ['orb'],
        targetKey: 'home-zone',
        points: 0,
        rpContribution: 'Enables partner throughput',
        windowNote: 'Teleop only',
        supplyCap: null,
        clearanceHeightM: 0.72,
        estCycleRangeS: [3.1, 4.5],
        ruleCitations: ['G305'],
        summary: 'Relay orbs under the low-clearance arch to alliance staging zone.',
      },
      {
        id: 'low-basin-dump',
        kind: 'scoring',
        title: 'Low Basin Deposit',
        period: 'teleop',
        pieces: ['disc'],
        targetKey: 'low-basin',
        points: 1,
        rpContribution: null,
        windowNote: 'Always open',
        supplyCap: 12,
        clearanceHeightM: null,
        estCycleRangeS: [5.0, 7.5],
        ruleCitations: ['S110'],
        summary: 'Deposit discs into floor-level basin for low marginal return.',
      },
    ],
  });

  const scopeFile = path.join(kickoffDir, 'motion-scope.json');
  const scopeSha = writeJsonWithSha(scopeFile, {
    schema: 'agent-frc/kickoff-motion-scope@1',
    status: 'approved',
    recordedAt: '2026-01-10T18:00:00Z',
    actor: {kind: 'students', who: 'Strategy Subteam'},
    catalog: {file: 'kickoff/motions-catalog.json', sha256: catalogSha},
    rationale: 'Prioritize high-goal orb cycling and keep under-arch relay on watchlist; exclude low-basin disc dump.',
    decisions: [
      {motionId: 'high-goal-cycle', disposition: 'analyze', reason: 'Primary scoring and RP driver.', tweaks: {maxRangeM: 4.5}},
      {motionId: 'under-arch-feed', disposition: 'defer', reason: 'Evaluate only if partner congestion appears.'},
      {motionId: 'low-basin-dump', disposition: 'exclude', reason: 'Too few points per second.'},
    ],
  });

  return {catalogFile, catalogSha, scopeFile, scopeSha};
}

function seedCp2(kickoffDir, scopeSha) {
  const narrativesFile = path.join(kickoffDir, 'motion-narratives.json');
  const narrativesSha = writeJsonWithSha(narrativesFile, {
    schema: 'agent-frc/kickoff-motion-narratives@1',
    upstreamMotionScope: {file: 'kickoff/motion-scope.json', sha256: scopeSha},
    studies: [
      {
        motionId: 'high-goal-cycle',
        title: 'High Goal Orb Cycle Sensitivity',
        evidenceFiles: [{file: 'kickoff/sweeps/high-goal-speed.json', sha256: 'aaaa1111'}],
        replayRunId: 'sweep-high-goal-knee',
        curves: [
          {
            id: 'drive-speed',
            pointer: 'bot.drivetrain.maxSpeedMps',
            label: 'Top Drive Speed',
            unit: 'm/s',
            betterDirection: 'higher',
            points: [
              {value: 3.0, meanPts: 42.0, sePts: 1.8, dominantBucket: 'transit', dominantShare: 0.64},
              {value: 4.0, meanPts: 56.5, sePts: 1.9, dominantBucket: 'transit', dominantShare: 0.52},
              {value: 4.5, meanPts: 63.0, sePts: 1.7, dominantBucket: 'intake', dominantShare: 0.48},
              {value: 5.5, meanPts: 65.2, sePts: 2.0, dominantBucket: 'intake', dominantShare: 0.56},
            ],
            kneeValue: 4.5,
            kneeIndex: 2,
            gainToKneePts: 21.0,
            marginalGainBeyondKneePts: 2.2,
            dominantBottleneckAtKnee: 'intake',
            dominantBottleneckShare: 0.48,
          },
        ],
        narrative: {
          summary: 'Transit speed dominates until 4.5 m/s, after which intake acquisition caps cycle rate.',
          diminishingReturns: [
            {
              curveId: 'drive-speed',
              pointer: 'bot.drivetrain.maxSpeedMps',
              thresholdValue: 4.5,
              unit: 'm/s',
              takeaway: 'Above 4.5 m/s, extra top speed adds only +2.2 pts while increasing tip risk.',
            },
          ],
          archetypeImplications: 'Keep drivetrain around 4.5 m/s and invest mass budget in wide intake capture.',
        },
      },
    ],
  });

  const archetypesFile = path.join(kickoffDir, 'archetype-approval.json');
  const archetypesSha = writeJsonWithSha(archetypesFile, {
    schema: 'agent-frc/kickoff-archetype-approval@1',
    status: 'approved',
    recordedAt: '2026-01-11T19:00:00Z',
    actor: {kind: 'students', who: 'Design Lead'},
    upstreamMotionScope: {file: 'kickoff/motion-scope.json', sha256: scopeSha},
    motionNarratives: {file: 'kickoff/motion-narratives.json', sha256: narrativesSha},
    rationale: 'Approve two complementary archetypes grounded in the 4.5 m/s drive-speed knee.',
    archetypes: [
      {
        id: 'arch-fast-cycler',
        name: 'Fast High-Goal Cycler',
        roleSummary: 'High-rate orb scorer operating at the 4.5 m/s speed knee.',
        bot: {file: 'kickoff/bots/fast-cycler.json', sha256: 'bbbb2222'},
        behavior: {file: 'kickoff/behaviors/fast-cycler.json', sha256: 'cccc3333'},
        driverTier: 'experienced',
        headline: {topSpeedMps: 4.5, capacity: 4, intakeCadenceS: 0.55},
        kneeCitations: [{motionId: 'high-goal-cycle', curveId: 'drive-speed', pointer: 'bot.drivetrain.maxSpeedMps', value: 4.5, reason: 'At knee'}],
        soloScorePts: 63.0,
        replayRunId: 'solo-arch-fast-cycler',
        studentTweaks: ['capacity=4 (bumped from 3)'],
      },
      {
        id: 'arch-low-feeder',
        name: 'Under-Arch Feeder',
        roleSummary: 'Low-profile orb collector clearing the 0.72 m arch.',
        bot: {file: 'kickoff/bots/low-feeder.json', sha256: 'dddd4444'},
        behavior: {file: 'kickoff/behaviors/low-feeder.json', sha256: 'eeee5555'},
        driverTier: 'standard',
        headline: {topSpeedMps: 4.2, capacity: 6, stowedHeightM: 0.65},
        kneeCitations: [{motionId: 'high-goal-cycle', curveId: 'drive-speed', pointer: 'bot.drivetrain.maxSpeedMps', value: 4.5, reason: 'Below knee for compactness'}],
        soloScorePts: 48.5,
        replayRunId: 'solo-arch-low-feeder',
      },
    ],
  });

  return {narrativesFile, narrativesSha, archetypesFile, archetypesSha};
}

function seedCp3(kickoffDir, archetypesSha) {
  const metaFile = path.join(kickoffDir, 'meta-matrix.json');
  writeJsonWithSha(metaFile, {
    schema: 'agent-frc/meta-discovery-report@1',
    pressures: [
      {
        id: 'regional-balanced',
        title: 'Regional Balanced Field',
        leaderboard: [
          {rank: 1, id: 'arch-fast-cycler', name: 'Fast High-Goal Cycler', meanMargin: 18.4, meanSe: 2.1, settled: true, roleClass: 'dominant-scorer'},
          {rank: 2, id: 'arch-low-feeder', name: 'Under-Arch Feeder', meanMargin: 6.2, meanSe: 3.9, settled: false, roleClass: 'unsettled-support'},
        ],
      },
    ],
  });

  const roleFile = path.join(kickoffDir, 'role-selection.json');
  const roleSha = writeJsonWithSha(roleFile, {
    schema: 'agent-frc/role-selection@1',
    role: 'primary-orb-cycler',
    title: 'Primary High-Goal Orb Cycler',
    status: 'approved',
    recordedAt: '2026-01-12T17:00:00Z',
    recordedBy: 'Captain Ava',
    actor: {kind: 'students', who: 'Captain Ava'},
    upstreamArchetypeApproval: {file: 'kickoff/archetype-approval.json', sha256: archetypesSha},
    fallbackRole: 'under-arch-support',
    patternNarrative: 'Fast High-Goal Cycler holds a settled +18.4 ± 2.1 margin edge across regional partner mixes.',
    rationale: 'Commit to primary orb cycling with under-arch support as fallback.',
    evidence: {metaReport: 'kickoff/meta-matrix.json'},
  });

  const poolFile = path.join(kickoffDir, 'candidate-pool.json');
  const poolSha = writeJsonWithSha(poolFile, {
    schema: 'agent-frc/kickoff-candidate-pool@1',
    status: 'approved',
    recordedAt: '2026-01-12T20:00:00Z',
    actor: {kind: 'mentor', who: 'Lead Mentor'},
    upstreamRoleSelection: {file: 'kickoff/role-selection.json', sha256: roleSha},
    rationale: 'Advance two mechanically distinct cycler concepts that passed concept:check.',
    candidates: [
      {
        id: 'alpha-turret',
        name: 'Alpha Turret Cycler',
        concept: {file: 'kickoff/concepts/alpha-turret.json', sha256: '1111aaaa'},
        checkReceipt: {file: 'kickoff/checks/alpha-turret.json', sha256: '2222bbbb', feasible: true},
        betsOn: 'Fast aim-on-the-move scoring at 4.5 m/s knee with zero chassis rotation penalty.',
        givesUp: 'Extra turret mass and wiring complexity; cannot pass under 0.72 m arch.',
        kneeCitations: ['bot.drivetrain.maxSpeedMps@4.5'],
      },
      {
        id: 'beta-fixed',
        name: 'Beta Fixed-Hood Cycler',
        concept: {file: 'kickoff/concepts/beta-fixed.json', sha256: '3333cccc'},
        checkReceipt: {file: 'kickoff/checks/beta-fixed.json', sha256: '4444dddd', feasible: true},
        betsOn: 'Low CG, sub-arch clearance, and simple mechanical packaging.',
        givesUp: 'Requires brief chassis alignment pause before launch.',
        kneeCitations: ['bot.drivetrain.maxSpeedMps@4.5'],
      },
    ],
  });

  return {metaFile, roleFile, roleSha, poolFile, poolSha};
}

test('kickoff-storyboard: progressive CP1-only build succeeds with zero replays and passes site-check', () => {
  // Catches regressions where CP1-only builds crash without --replays or emit broken relative links to replays/index.html.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-cp1-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    const {scopeSha} = seedCp1(kickoffDir);

    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');

    const cli = spawnSync(process.execPath, [
      path.join(ROOT, 'scripts', 'concept-showcase.mjs'),
      '--kickoff-dir', kickoffDir,
      '--out', outDir,
    ], {encoding: 'utf8'});
    assert.equal(cli.status, 0, cli.stderr);

    const html = readFileSync(path.join(outDir, 'index.html'), 'utf8');
    assert.match(html, /data-checkpoint-stepper="true"/);
    assert.match(html, /APPROVED · Strategy Subteam/);
    assert.match(html, new RegExp(scopeSha.slice(0, 8)));
    assert.match(html, /id="cp1-motions"/);
    assert.match(html, /data-checkpoint="cp1" data-param="high-goal-cycle" data-disposition="analyze"/);
    assert.match(html, /data-disposition="defer"/);
    assert.match(html, /data-disposition="exclude"/);
    assert.match(html, /G201/);
    assert.match(html, /1\.45 m/);
    assert.match(html, /Prioritize high-goal orb cycling/);
    // Zero replays -> must NOT emit a broken replays/index.html link
    assert.doesNotMatch(html, /href="replays\/index\.html"/);
    assert.doesNotMatch(html, /id="cp2-archetypes"/);
    assert.doesNotMatch(html, /id="cp3-role-candidates"/);
    assert.doesNotMatch(html, /<h2>4\. Tournament &amp; Selection<\/h2>|id="candidates"/);
    assert.doesNotMatch(html, /href="#candidates"/);

    assert.deepEqual(checkSite(docsDir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: CP1+CP2 renders SVG knee marker, diminishing-returns bullets, and archetype cards with tweaks', () => {
  // Catches missing SVG knee callouts, omitted diminishing-returns takeaways, or missing data-param attributes at CP2.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-cp2-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    const {scopeSha} = seedCp1(kickoffDir);
    seedCp2(kickoffDir, scopeSha);

    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');
    const res = buildConceptShowcase({kickoffDir, outDir});
    assert.equal(res.hasKickoffCheckpoints, true);
    assert.equal(res.checkpointStatuses.cp1, 'approved');
    assert.equal(res.checkpointStatuses.cp2, 'approved');
    assert.equal(res.checkpointStatuses.cp3, 'next-up');

    const html = readFileSync(res.indexPath, 'utf8');
    assert.match(html, /id="cp2-archetypes"/);
    assert.match(html, /<svg class="cp-curve-svg"/);
    assert.match(html, /data-knee-line="true"/);
    assert.match(html, /Knee: 4\.5 m\/s/);
    assert.match(html, /\+2\.2 pts beyond knee/);
    assert.match(html, /Bottleneck at knee: intake \(48%\)/);
    assert.match(html, /Above 4\.5 m\/s, extra top speed adds only \+2\.2 pts/);
    assert.match(html, /Fast High-Goal Cycler/);
    assert.match(html, /Tweak: capacity=4 \(bumped from 3\)/);
    assert.match(html, /data-param="arch-fast-cycler\.topSpeedMps"/);

    // Also verify standalone renderCurveSvg export handles minimal curves cleanly.
    const emptySvg = renderCurveSvg({id: 'empty', label: 'Empty Curve', points: []});
    assert.match(emptySvg, /No swept curve points recorded/);

    assert.deepEqual(checkSite(docsDir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: CP1-CP3b renders meta ±SE settled/unsettled pills, role selection, and candidate betsOn/givesUp', () => {
  // Catches regressions in CP3a/CP3b rendering (meta ±SE, settled badges, role fallback, and Bets On / Gives Up cards).
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-cp3-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    const {scopeSha} = seedCp1(kickoffDir);
    const {archetypesSha} = seedCp2(kickoffDir, scopeSha);
    seedCp3(kickoffDir, archetypesSha);

    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');
    const res = buildConceptShowcase({kickoffDir, outDir});
    assert.equal(res.checkpointStatuses.cp3, 'approved');
    assert.equal(res.checkpointStatuses.cp4, 'next-up');

    const html = readFileSync(res.indexPath, 'utf8');
    assert.match(html, /id="cp3-role-candidates"/);
    assert.match(html, /18\.4 ± 2\.1/);
    assert.match(html, /SETTLED/);
    assert.match(html, /UNSETTLED/);
    assert.match(html, /dominant-scorer/);
    assert.match(html, /Primary High-Goal Orb Cycler/);
    assert.match(html, /under-arch-support/);
    assert.match(html, /Alpha Turret Cycler/);
    assert.match(html, /concept:check PASS/);
    assert.match(html, /<b>Bets On<\/b>Fast aim-on-the-move scoring/);
    assert.match(html, /<b>Gives Up<\/b>Extra turret mass/);
    assert.match(html, /data-checkpoint="cp3b" data-param="alpha-turret"/);

    assert.deepEqual(checkSite(docsDir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: full CP1-CP4 build with replays and selection links cleanly and passes site-check', () => {
  // Catches broken links or missing selection state when combining kickoff checkpoints with 3D replays and CP4 tournament results.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-cp4-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    const {scopeSha} = seedCp1(kickoffDir);
    const {archetypesSha} = seedCp2(kickoffDir, scopeSha);
    const {poolSha} = seedCp3(kickoffDir, archetypesSha);

    const selFile = path.join(kickoffDir, 'concept-selection.json');
    writeJsonWithSha(selFile, {
      schema: 'agent-frc/concept-selection@1',
      status: 'approved',
      selected: 'alpha-turret',
      actor: {kind: 'students', who: 'Build Team'},
      upstreamCandidatePool: {file: 'kickoff/candidate-pool.json', sha256: poolSha},
      reason: 'Best median margin and partner versatility.',
    });

    const replaysDir = path.join(dir, 'packed-replays');
    mkdirSync(replaysDir, {recursive: true});
    writeFileSync(path.join(replaysDir, 'index.html'), '<!doctype html><html><body>Replay Viewer</body></html>\n', 'utf8');
    writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({
      schema: 'agent-frc/concept-replay-manifest@1',
      seasonLabel: 'Synthetic Yard Season',
      runs: [
        {
          id: 'alpha-turret-s1',
          title: '#1 alpha-turret (seed 1, 74-52)',
          score: {blue: 74, red: 52},
          candidates: [{id: 'alpha-turret', name: 'Alpha Turret Cycler', slots: ['B1']}],
        },
      ],
    }, null, 2) + '\n', 'utf8');

    const studyFile = path.join(dir, 'study-results.json');
    writeJsonWithSha(studyFile, {
      ranking: [
        {rank: 1, id: 'alpha-turret', meanMargin: 22.0, worstMargin: 14.0, costSignals: {massLbMax: 112}},
        {rank: 2, id: 'beta-fixed', meanMargin: 11.5, worstMargin: 4.0, costSignals: {massLbMax: 101}},
      ],
    });

    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');
    const res = buildConceptShowcase({
      kickoffDir,
      replaysDir,
      studyFiles: [studyFile],
      outDir,
    });
    assert.equal(res.hasSelection, true);
    assert.deepEqual(res.checkpointStatuses, {cp1: 'approved', cp2: 'approved', cp3: 'approved', cp4: 'approved'});

    const html = readFileSync(res.indexPath, 'utf8');
    assert.match(html, /<h1>Conceptual Design Showcase<\/h1>/);
    assert.match(html, /SELECTED FOR PRELIMINARY DESIGN/);
    assert.match(html, /Open 3D Field Explorer/);
    assert.match(html, /replays\/index\.html\?run=solo-arch-fast-cycler/);
    assert.match(html, /replays\/index\.html\?run=alpha-turret-s1&amp;bot=B1/);

    assert.deepEqual(checkSite(docsDir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: stale upstream SHA-256 renders visible STALE badge in stepper and section', () => {
  // Control test proving SHA-256 verification catches upstream edits and flags downstream checkpoints as STALE.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-stale-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    const {scopeFile, scopeSha} = seedCp1(kickoffDir);
    const {archetypesSha} = seedCp2(kickoffDir, scopeSha);
    seedCp3(kickoffDir, archetypesSha);

    // Mutate CP1 motion-scope.json AFTER CP2 & CP3 were recorded -> CP2 & CP3 become stale!
    const mutatedScope = JSON.parse(readFileSync(scopeFile, 'utf8'));
    mutatedScope.rationale = 'Updated rationale after CP2 was already approved.';
    writeFileSync(scopeFile, JSON.stringify(mutatedScope, null, 2) + '\n', 'utf8');

    const state = loadKickoffCheckpoints({kickoffDir});
    assert.equal(state.checkpoints.cp1.stale, false);
    assert.equal(state.checkpoints.cp2.stale, true);
    assert.equal(state.checkpoints.cp2.status, 'stale');
    assert.equal(state.checkpoints.cp3a.stale, true);
    assert.equal(state.checkpoints.cp3b.stale, true);

    const outDir = path.join(dir, 'docs', 'concept');
    const res = buildConceptShowcase({kickoffDir, outDir});
    assert.equal(res.checkpointStatuses.cp1, 'approved');
    assert.equal(res.checkpointStatuses.cp2, 'stale');
    assert.equal(res.checkpointStatuses.cp3, 'stale');

    const html = readFileSync(res.indexPath, 'utf8');
    assert.match(html, /data-checkpoint="cp2" data-status="stale"/);
    assert.match(html, /STALE — NEEDS RE-CONFIRM/);
    assert.match(html, /motion-scope\.json changed/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: exploratory checkpoint renders EXPLORATORY badge', () => {
  // Control test proving agent-exploratory / exploratory status renders a visible EXPLORATORY badge.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-exp-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    const {catalogSha} = seedCp1(kickoffDir);
    writeJsonWithSha(path.join(kickoffDir, 'motion-scope.json'), {
      schema: 'agent-frc/kickoff-motion-scope@1',
      status: 'exploratory',
      recordedAt: '2026-01-10T18:00:00Z',
      actor: {kind: 'agent-exploratory', who: 'dry-run'},
      catalog: {file: 'kickoff/motions-catalog.json', sha256: catalogSha},
      rationale: 'Dry run exploration only.',
      decisions: [{motionId: 'high-goal-cycle', disposition: 'analyze', reason: 'Dry run'}],
    });

    const outDir = path.join(dir, 'docs', 'concept');
    const res = buildConceptShowcase({kickoffDir, outDir});
    assert.equal(res.checkpointStatuses.cp1, 'exploratory');
    const html = readFileSync(res.indexPath, 'utf8');
    assert.match(html, /data-checkpoint="cp1" data-status="exploratory"/);
    assert.match(html, /EXPLORATORY/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: unapproved CP1 marks only CP1 active (others upcoming) and embeds rough-cut 3D preview drawers', () => {
  // Catches all 4 checkpoints showing NEXT UP simultaneously or missing inline rough-cut 3D motion preview drawers.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-cp1-active-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    writeJsonWithSha(path.join(kickoffDir, 'motions-catalog.json'), {
      schema: 'agent-frc/kickoff-motions-catalog@1',
      season: 'Synthetic Yard Season',
      kernelRevision: '0000000',
      clock: {autoS: 15, teleopS: 135, endgameWindowS: 20, robotsPerAlliance: 3},
      robotLimits: {maxMassKg: 54.4, massRule: 'R102', maxPerimeterM: 3.05, startHeightM: 1.05, inPlayHeightM: 1.2},
      pieces: [{id: 'orb', term: 'ORB', shape: 'BALL', narrowMm: 150, massKg: 0.2}],
      supplyContext: [{id: 'supply-chute', actor: 'Human Player', title: 'Human Player: CHUTE -> FIELD', summary: 'Human player introduces ORBs.'}],
      motions: [
        {
          id: 'score-orb-goal',
          kind: 'scoring',
          title: 'ORB scored in GOAL',
          period: 'auto+teleop',
          pieces: ['orb'],
          targetKey: 'goal',
          points: 2,
          pointsSummary: 'Auto: 2 pts · Teleop: 1 pt',
          fromLocation: 'Midfield staging',
          toLocation: 'GOAL',
          plainDescription: 'Pick up ORB from midfield and launch into GOAL.',
          designQuestion: 'Where does intake cadence flatten out?',
          ruleCitations: ['G201'],
        },
      ],
    });
    const replaysDir = path.join(dir, 'packed-replays');
    mkdirSync(replaysDir, {recursive: true});
    writeFileSync(path.join(replaysDir, 'index.html'), '<!doctype html><html><body>Replay Viewer</body></html>\n', 'utf8');
    writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({
      schema: 'agent-frc/concept-replay-manifest@1',
      seasonLabel: 'Synthetic Yard Season',
      runs: [{id: 'cp1-score-orb-goal', title: 'Rough Cut: Score ORB', solo: true, score: {blue: 20, red: 0}, candidates: [{id: 'placeholder', slots: ['B1']}]}],
    }, null, 2) + '\n', 'utf8');

    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');
    const res = buildConceptShowcase({kickoffDir, replaysDir, outDir});
    assert.deepEqual(res.checkpointStatuses, {cp1: 'next-up', cp2: 'upcoming', cp3: 'upcoming', cp4: 'upcoming'});

    const html = readFileSync(res.indexPath, 'utf8');
    assert.match(html, /<h1>Kickoff &amp; Concept Workbench<\/h1>/);
    assert.match(html, /Kickoff &amp; conceptual design · In progress/);
    assert.doesNotMatch(html, /Conceptual Design Showcase|Candidate showcase/);
    assert.doesNotMatch(html, /id="solo-scoring-study"/);
    assert.match(html, /ACTIVE · IN REVIEW/);
    assert.match(html, /UPCOMING/);
    assert.match(html, /Field Supply &amp; Human Feed Context/);
    assert.match(html, /class="cta cp-watch-btn" href="replays\/index\.html\?run=cp1-score-orb-goal&amp;bot=ROUGH-BOT&amp;sketch=1"/);
    assert.match(html, /id="cp-replay-modal"/);
    assert.match(html, /Watch Rough-Cut 3D Motion/);
    assert.deepEqual(checkSite(docsDir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: zero-sim roughCut sketches render interactive canvas modal with zero replays directory', () => {
  // Catches regressions where CP1 rough-cut sketches require pre-existing replays/ or fail site-check without replays.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-sketch-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    writeJsonWithSha(path.join(kickoffDir, 'motions-catalog.json'), {
      schema: 'agent-frc/kickoff-motions-catalog@1',
      season: 'Synthetic Day-1 Season',
      kernelRevision: '0000000',
      clock: {autoS: 15, teleopS: 135, endgameWindowS: 20, robotsPerAlliance: 3},
      robotLimits: {maxMassKg: 54.4, massRule: 'R102', maxPerimeterM: 3.05, startHeightM: 1.05, inPlayHeightM: 1.2},
      pieces: [{id: 'orb', term: 'ORB', shape: 'BALL', narrowMm: 150, massKg: 0.2}],
      fieldSketch: {bounds: {xMin: -8.2, xMax: 8.2, yMin: -4.0, yMax: 4.0}, structures: []},
      motions: [
        {
          id: 'score-orb-goal',
          kind: 'scoring',
          title: 'ORB scored in GOAL',
          period: 'auto+teleop',
          pieces: ['orb'],
          targetKey: 'goal',
          points: 2,
          pointsSummary: 'Auto: 2 pts · Teleop: 1 pt',
          fromLocation: 'Midfield',
          toLocation: 'GOAL',
          plainDescription: 'Pick up ORB from midfield and move into GOAL.',
          roughCut: {
            mode: 'piece-cycle',
            botBoxM: [0.74, 0.74, 0.5],
            piece: {term: 'ORB', shape: 'BALL', radiusM: 0.075},
            pickup: {label: 'Midfield', xyz: [0, 0, 0.075]},
            path: [[0, 0, 0], [3.0, 0, 0]],
            goal: {label: 'GOAL', xyz: [4.5, 0, 1.4], arcZ: 1.9},
            steps: ['1. Pickup', '2. Load', '3. Move', '4. Score'],
          },
          ruleCitations: ['G201'],
        },
      ],
    });
    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');
    const res = buildConceptShowcase({kickoffDir, outDir});
    const html = readFileSync(res.indexPath, 'utf8');
    assert.match(html, /class="cta cp-sketch-btn" data-sketch-motion="score-orb-goal"/);
    assert.match(html, /id="cp-sketch-modal"/);
    assert.match(html, /ZERO-PHYSICS ROUGH SKETCH/);
    assert.doesNotMatch(html, /href="replays\/index\.html"/);
    assert.deepEqual(checkSite(docsDir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: closed-loop circuits render loop route bar, circuitDistanceM kv, and returnPath in sketch payload', () => {
  // Catches missing closed-loop route markers (↔ + ↻), omitted Circuit loop distance, or stripped returnPath in 2D sketch fallback.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-circuit-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    writeJsonWithSha(path.join(kickoffDir, 'motions-catalog.json'), {
      schema: 'agent-frc/kickoff-motions-catalog@1',
      season: 'Synthetic Circuit Season',
      kernelRevision: '0000000',
      clock: {autoS: 15, teleopS: 135, endgameWindowS: 20, robotsPerAlliance: 3},
      robotLimits: {maxMassKg: 54.4, massRule: 'R102', maxPerimeterM: 3.05, startHeightM: 1.05, inPlayHeightM: 1.2},
      pieces: [{id: 'orb', term: 'ORB', shape: 'BALL', narrowMm: 150, massKg: 0.2}],
      fieldSketch: {bounds: {xMin: -8.0, xMax: 8.0, yMin: -4.0, yMax: 4.0}, structures: []},
      motions: [
        {
          id: 'score-orb-midfield-over-ridge',
          kind: 'scoring',
          title: 'ORB in GOAL BOX (Midfield <-> Over Low Ridge)',
          period: 'teleop',
          pieces: ['orb'],
          targetKey: 'goal-box',
          points: 2,
          pointsSummary: 'Teleop: 2 pts',
          isCircuit: true,
          circuitDistanceM: 14.2,
          fromLocation: 'Midfield Staging',
          toLocation: 'Over Low Ridge <-> GOAL BOX',
          plainDescription: 'Closed-loop full-height circuit over Low Ridge.',
          roughCut: {
            mode: 'piece-cycle',
            isCircuit: true,
            botBoxM: [0.74, 0.74, 0.72],
            piece: {term: 'ORB', shape: 'BALL', radiusM: 0.075},
            pickup: {label: 'Midfield Staging', xyz: [-2.0, 0.0, 0.075]},
            path: [[-2.0, 0.0, 0.0], [1.5, -2.5, 0.16], [3.2, 0.0, 0.0]],
            returnPath: [[3.2, 0.0, 0.0], [1.5, -2.8, 0.16], [-2.0, 0.0, 0.0]],
            goal: {label: 'GOAL BOX', xyz: [4.5, 0.0, 1.2], arcZ: 1.7},
            steps: ['1. Acquire', '2. Outbound', '3. Deliver', '4. Return'],
          },
          ruleCitations: ['G201'],
        },
      ],
    });
    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');
    const res = buildConceptShowcase({kickoffDir, outDir});
    const html = readFileSync(res.indexPath, 'utf8');
    assert.match(html, /<span>Midfield Staging<\/span><span>↔<\/span><span>Over Low Ridge &lt;-&gt; GOAL BOX<\/span><span title="Closed-loop circuit">↻<\/span>/);
    assert.match(html, /<div><dt>Circuit loop<\/dt><dd>14\.2 m<\/dd><\/div>/);
    assert.match(html, /"returnPath":\[\[3\.2,0,0\]/);
    assert.deepEqual(checkSite(docsDir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: CP2 routineCombinations renders comparison table, schedule pills, time bar, and modal replay links', () => {
  // Catches regressions in the CP2 whole-match 1-robot routine combinations table and stacked match-clock bar.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-combos-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    const {scopeSha} = seedCp1(kickoffDir);
    const narFile = path.join(kickoffDir, 'motion-narratives.json');
    writeJsonWithSha(narFile, {
      schema: 'agent-frc/kickoff-motion-narratives@1',
      upstreamMotionScope: {file: 'kickoff/motion-scope.json', sha256: scopeSha},
      studies: [
        {
          motionId: 'high-goal-cycle',
          title: 'High Goal Orb Cycle Sensitivity',
          evidenceFiles: [],
          curves: [
            {
              id: 'drive-speed',
              pointer: '/drive/topSpeed/value',
              label: 'Top Drive Speed',
              unit: 'm/s',
              betterDirection: 'higher',
              points: [
                {value: 3.0, meanPts: 40, sePts: 1, dominantBucket: 'travel', dominantShare: 0.6},
                {value: 4.5, meanPts: 60, sePts: 1, dominantBucket: 'intake', dominantShare: 0.45},
              ],
              kneeValue: 4.5,
              kneeIndex: 1,
              gainToKneePts: 20,
              marginalGainBeyondKneePts: 0,
            },
          ],
          narrative: {
            summary: 'Drive speed improves output to 4.5 m/s.',
            diminishingReturns: [{curveId: 'drive-speed', pointer: '/drive/topSpeed/value', thresholdValue: 4.5, unit: 'm/s', takeaway: 'Levels out at 4.5 m/s.'}],
            archetypeImplications: 'Use 4.5 m/s drivetrain.',
          },
        },
      ],
      routineCombinations: [
        {
          id: 'combo-hoard-perch',
          title: 'Ridge Hoarder + Perch Climb',
          routineSchedule: {auto: 'Bin sweep', openWindow: 'Midfield burst', closedWindow: 'Hoard', endgame: 'Perch L2'},
          totalSoloPts: 155,
          cyclePts: 135,
          endgamePts: 20,
          bankedOrFerriedCount: 12,
          timeBuckets: {travelEmptyS: 20, travelLoadedS: 22, acquireS: 60, deliverS: 30, windowWaitS: 2, endgameS: 10, idleOrDisabledS: 16},
          bottleneckHint: 'Intake acquisition bound',
          replayRunId: 'cp2-combo-hoard-perch',
        },
      ],
    });
    const replaysDir = path.join(dir, 'replays');
    mkdirSync(replaysDir, {recursive: true});
    writeFileSync(path.join(replaysDir, 'index.html'), '<!doctype html><html><body>Replay</body></html>\n', 'utf8');
    writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({
      schema: 'agent-frc/concept-replay-manifest@1',
      runs: [{id: 'cp2-combo-hoard-perch', title: 'Ridge Hoarder', solo: true, score: {blue: 155, red: 0}}],
    }), 'utf8');
    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');
    const res = buildConceptShowcase({kickoffDir, replaysDir, outDir});
    const html = readFileSync(res.indexPath, 'utf8');
    assert.match(html, /id="cp2-routine-combinations"/);
    assert.match(html, /Ridge Hoarder \+ Perch Climb/);
    assert.match(html, /<b>Auto:<\/b> Bin sweep/);
    assert.match(html, /<b>Closed:<\/b> Hoard/);
    assert.match(html, /135 cycle \+ 20 end · 12 banked\/ferried/);
    assert.match(html, /class="cp-tbar"/);
    assert.match(html, /class="cta cp-watch-btn" href="replays\/index\.html\?run=cp2-combo-hoard-perch&amp;bot=B1"/);
    assert.deepEqual(checkSite(docsDir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: Kickoff page with studies but 0 candidates/matches renders studies without CP4 placeholders', () => {
  // Catches standalone studies unlocking CP4 in the stepper or rendering empty #candidates / #match-reel sections during Kickoff.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-studies-only-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    seedCp1(kickoffDir);
    const kickoffState = loadKickoffCheckpoints({kickoffDir});
    const studyList = [{href: 'studies/solo-scoring.html', label: 'Solo scoring study'}];

    const kickoffHtml = renderConceptShowcaseHtml({
      kickoffState,
      studies: studyList,
      hasReplays: false,
    });
    assert.match(kickoffHtml, /Concept study reports/);
    assert.match(kickoffHtml, /href="studies\/solo-scoring\.html"/);
    assert.doesNotMatch(kickoffHtml, /id="candidates"/);
    assert.doesNotMatch(kickoffHtml, /id="match-reel"/);
    assert.doesNotMatch(kickoffHtml, /<a class="cp-step" href="#candidates" data-checkpoint="cp4"/);

    // Control: non-Kickoff page preserves the unconditional #candidates and #match-reel layout.
    const plainHtml = renderConceptShowcaseHtml({
      kickoffState: null,
      studies: studyList,
      hasReplays: false,
    });
    assert.match(plainHtml, /Concept study reports/);
    assert.match(plainHtml, /id="candidates"/);
    assert.match(plainHtml, /id="match-reel"/);
    assert.doesNotMatch(plainHtml, /<!--agent-frc:cp-stepper-->/);
    assert.doesNotMatch(plainHtml, /<!--agent-frc:cp-sections-->/);
    assert.doesNotMatch(plainHtml, /id="cp-workbench-bar"/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: Phase C markers, hidden static workbench chrome, site-check, and branch-scan', () => {
  // Catches missing refresh markers, visible workbench controls on static builds, broken __kickoff href/src, or personal paths in HTML.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-wb-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    const {scopeSha} = seedCp1(kickoffDir);
    const {archetypesSha} = seedCp2(kickoffDir, scopeSha);
    seedCp3(kickoffDir, archetypesSha);

    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');
    const res = buildConceptShowcase({kickoffDir, outDir});
    const html = readFileSync(res.indexPath, 'utf8');

    assert.match(html, /<!--agent-frc:cp-stepper-->[\s\S]*data-checkpoint-stepper="true"[\s\S]*<!--\/agent-frc:cp-stepper-->/);
    assert.match(html, /<!--agent-frc:cp-sections-->[\s\S]*id="cp1-motions"[\s\S]*<!--\/agent-frc:cp-sections-->/);
    assert.match(html, /\.cp-wb-only\[hidden\]\{display:none!important\}/);
    assert.match(html, /<div id="cp-workbench-bar" class="cp-wb-only" data-wb-only="true" hidden><\/div>/);
    assert.match(html, /fetch\('\.\/__kickoff\/state'/);

    // No HTML href/src attribute may point at __kickoff/* (would break static site-check).
    const links = relativeLinks(html);
    assert.equal(links.some(l => l.includes('__kickoff')), false, `unexpected __kickoff link in: ${links.join(', ')}`);
    assert.deepEqual(checkSite(docsDir), []);
    assert.deepEqual(scanText(html), []);

    // Verify every inline executable <script> parses cleanly as JS.
    const scriptMatches = [...html.matchAll(/<script(?:\s+type="([^"]*)")?>([\s\S]*?)<\/script>/gi)];
    assert.ok(scriptMatches.length >= 1, 'expected inline bootstrap script');
    for (const [, type, body] of scriptMatches) {
      if (type && type !== 'text/javascript') continue;
      assert.doesNotThrow(() => new Function(body), 'inline script syntax error');
    }

    // Sticky two-tier Pit Console: single active panel + active-checkpoint-scoped sub-nav.
    assert.match(html, /id="cp-console-sticky"/);
    assert.match(html, /role="tablist"/);
    assert.match(html, /id="cp-subnav-shelf"/);
    assert.match(html, /window\.__agentFrcSyncCheckpointNav=/);
    assert.match(html, /id="cp-tab-cp3"[^>]*aria-selected="true"/);
    assert.match(html, /id="cp1-motions"[^>]*hidden/);
    assert.match(html, /id="cp2-archetypes"[^>]*hidden/);
    assert.match(html, /id="cp3-role-candidates"[^>]*role="tabpanel"[^>]*>/);
    assert.doesNotMatch(html, /id="cp3-role-candidates"[^>]*hidden/);
    const subnavMatch = html.match(/id="cp-subnav-links">([\s\S]*?)<\/div>/);
    assert.ok(subnavMatch, 'expected SSR sub-nav links container');
    assert.match(subnavMatch[1], /href="#cp3a-role"|href="#cp3b-pool"|href="#cp3-meta"/);
    assert.doesNotMatch(subnavMatch[1], /href="#cp1-|href="#cp2-/);
    assert.doesNotMatch(html, /aria-label="Page sections"/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: refreshShowcaseStoryboardHtml updates marker blocks and preserves Section 4', () => {
  // Catches in-place storyboard refreshes dropping Section 4 (#candidates) or failing to propagate downstream staleness.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-refresh-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    const {scopeFile, scopeSha} = seedCp1(kickoffDir);
    const {archetypesSha} = seedCp2(kickoffDir, scopeSha);
    seedCp3(kickoffDir, archetypesSha);

    const studyFile = path.join(dir, 'study-results.json');
    writeJsonWithSha(studyFile, {
      ranking: [{rank: 1, id: 'alpha-turret', meanMargin: 21.0, worstMargin: 12.0, costSignals: {massLbMax: 110}}],
    });

    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');
    const res = buildConceptShowcase({kickoffDir, studyFiles: [studyFile], outDir});
    const beforeHtml = readFileSync(res.indexPath, 'utf8');
    const section4Marker = '<section class="candidate-grid" id="candidates"';
    const beforeTail = beforeHtml.slice(beforeHtml.indexOf(section4Marker));
    assert.ok(beforeTail.includes('alpha-turret'));
    assert.doesNotMatch(beforeHtml, /STALE — NEEDS RE-CONFIRM/);

    // Mutate CP1 motion-scope.json -> CP2/CP3 become stale.
    const scopeDoc = JSON.parse(readFileSync(scopeFile, 'utf8'));
    scopeDoc.rationale = 'Revised scope rationale triggering surgical delta.';
    writeFileSync(scopeFile, JSON.stringify(scopeDoc, null, 2) + '\n', 'utf8');

    const refreshed = refreshShowcaseStoryboardHtml(res.indexPath, {kickoffDir});
    assert.equal(refreshed.updated, true);
    assert.equal(refreshed.checkpointStatuses.cp1, 'approved');
    assert.equal(refreshed.checkpointStatuses.cp2, 'stale');
    assert.equal(refreshed.checkpointStatuses.cp3, 'stale');
    assert.equal(refreshed.checkpointStatuses.cp4, 'next-up');

    const afterHtml = readFileSync(res.indexPath, 'utf8');
    assert.match(afterHtml, /STALE — NEEDS RE-CONFIRM/);
    assert.match(afterHtml, /Revised scope rationale triggering surgical delta\./);
    assert.equal(afterHtml.slice(afterHtml.indexOf(section4Marker)), beforeTail);
    assert.deepEqual(checkSite(docsDir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: renderCurveSvg emits sorted data-curve-points JSON with kneeValue and plot bounds', () => {
  // Catches unsorted or missing data-curve-points JSON that would break the live CP2 sensitivity curve scrubber.
  const html = renderCurveSvg({
    id: 'drive-speed',
    pointer: 'bot.drivetrain.maxSpeedMps',
    label: 'Top Drive Speed',
    unit: 'm/s',
    kneeValue: 4.5,
    points: [
      {value: 5.5, meanPts: 65.2, sePts: 2.0},
      {value: 3.0, meanPts: 42.0, sePts: 1.8},
      {value: 4.5, meanPts: 63.0, sePts: 1.7},
    ],
  });
  const m = /data-curve-points="([^"]+)"/.exec(html);
  assert.ok(m, 'expected data-curve-points attribute on figure.cp-curve-card');
  const decoded = m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const payload = JSON.parse(decoded);
  assert.equal(payload.kneeValue, 4.5);
  assert.equal(payload.unit, 'm/s');
  assert.equal(payload.pointer, 'bot.drivetrain.maxSpeedMps');
  assert.deepEqual(payload.points.map(p => p.value), [3.0, 4.5, 5.5]);
  assert.ok(payload.plot && payload.plot.W > 0 && payload.plot.H > 0);
});

test('kickoff-storyboard: all 4 About this phase drawers render collapsed with 3 headings and zero open attr', () => {
  // Catches any phase guide drawer defaulting to open or missing one of the three required briefing columns.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-about-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    const {scopeSha} = seedCp1(kickoffDir);
    const {archetypesSha} = seedCp2(kickoffDir, scopeSha);
    seedCp3(kickoffDir, archetypesSha);
    const studyFile = path.join(dir, 'study-results.json');
    writeJsonWithSha(studyFile, {
      ranking: [{rank: 1, id: 'alpha-turret', meanMargin: 21.0, worstMargin: 12.0, costSignals: {massLbMax: 110}}],
    });
    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');
    const res = buildConceptShowcase({kickoffDir, studyFiles: [studyFile], outDir});
    const html = readFileSync(res.indexPath, 'utf8');
    for (const phase of ['cp1', 'cp2', 'cp3', 'cp4']) {
      const m = html.match(new RegExp(`<details class="cp-about-phase" data-about-phase="${phase}"([^>]*)>([\\s\\S]*?)<\\/details>`));
      assert.ok(m, `missing About this phase drawer for ${phase}`);
      assert.doesNotMatch(m[1], /\bopen\b/, `${phase} drawer must be collapsed by default`);
      assert.match(m[2], /PHASE GUIDE/);
      assert.match(m[2], /About this phase/);
      assert.match(m[2], /01 · OBJECTIVES/);
      assert.match(m[2], /02 · CONSIDERATIONS/);
      assert.match(m[2], /03 · THINGS TO EXPLORE/);
    }
    assert.deepEqual(checkSite(docsDir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: CP3 rollup distinguishes missing, draft, and exploratory CP3b from approved CP3a', () => {
  // Catches CP3 blindly reporting APPROVED when CP3b is absent/draft/exploratory or omitting #cp3b-pool empty state.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-cp3-split-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    mkdirSync(kickoffDir, {recursive: true});
    const {scopeSha} = seedCp1(kickoffDir);
    const {archetypesSha} = seedCp2(kickoffDir, scopeSha);
    const roleFile = path.join(kickoffDir, 'role-selection.json');
    const roleSha = writeJsonWithSha(roleFile, {
      schema: 'agent-frc/role-selection@1',
      upstreamArchetypeApproval: {file: 'kickoff/archetype-approval.json', sha256: archetypesSha},
      actor: {kind: 'students', who: 'Strategy Subteam'},
      role: 'cycler',
      title: 'Primary Cycler',
      rationale: 'Strongest average margin.',
    });

    // Case 1: CP3a approved, CP3b missing -> 3A APPROVED · 3B NEXT UP + empty #cp3b-pool
    const stateMissing = loadKickoffCheckpoints({kickoffDir});
    assert.equal(stateMissing.checkpoints.cp3a.status, 'approved');
    assert.equal(stateMissing.checkpoints.cp3b.present, false);
    const stepMissing = stateMissing.steps.find(s => s.id === 'cp3');
    assert.equal(stepMissing.status, 'next-up');
    assert.equal(stepMissing.label, '3A APPROVED · 3B NEXT UP');
    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');
    const built = buildConceptShowcase({kickoffDir, outDir});
    const html = readFileSync(built.indexPath, 'utf8');
    assert.match(html, /id="cp3b-pool" data-cp-subnav="Candidate Pool \(0\)"/);
    assert.match(html, /3A APPROVED · 3B NEXT UP/);

    // Case 2: CP3b draft -> AWAITING APPROVAL, rollup stays 3A APPROVED · 3B NEXT UP
    const poolFile = path.join(kickoffDir, 'candidate-pool.json');
    writeJsonWithSha(poolFile, {
      schema: 'agent-frc/candidate-pool@1',
      status: 'draft',
      upstreamRoleSelection: {file: 'kickoff/role-selection.json', sha256: roleSha},
      actor: {kind: 'students', who: 'Strategy Subteam'},
      rationale: 'Draft pool.',
      candidates: [],
    });
    const stateDraft = loadKickoffCheckpoints({kickoffDir});
    assert.equal(stateDraft.checkpoints.cp3b.status, 'next-up');
    assert.equal(stateDraft.checkpoints.cp3b.label, 'AWAITING APPROVAL');
    assert.equal(stateDraft.steps.find(s => s.id === 'cp3').label, '3A APPROVED · 3B NEXT UP');

    // Case 3: CP3b exploratory -> 3A APPROVED · 3B EXPLORATORY
    writeJsonWithSha(poolFile, {
      schema: 'agent-frc/candidate-pool@1',
      upstreamRoleSelection: {file: 'kickoff/role-selection.json', sha256: roleSha},
      actor: {kind: 'agent-exploratory', who: 'agent-exploratory'},
      rationale: 'Exploratory pool.',
      candidates: [],
    });
    const stateExp = loadKickoffCheckpoints({kickoffDir});
    assert.equal(stateExp.checkpoints.cp3b.status, 'exploratory');
    assert.equal(stateExp.steps.find(s => s.id === 'cp3').status, 'exploratory');
    assert.equal(stateExp.steps.find(s => s.id === 'cp3').label, '3A APPROVED · 3B EXPLORATORY');

    // Case 4 (control): CP3a approved + CP3b approved -> APPROVED
    writeJsonWithSha(poolFile, {
      schema: 'agent-frc/candidate-pool@1',
      upstreamRoleSelection: {file: 'kickoff/role-selection.json', sha256: roleSha},
      actor: {kind: 'students', who: 'Strategy Subteam'},
      rationale: 'Approved pool.',
      candidates: [],
    });
    const stateOk = loadKickoffCheckpoints({kickoffDir});
    assert.equal(stateOk.steps.find(s => s.id === 'cp3').status, 'approved');
    assert.match(stateOk.steps.find(s => s.id === 'cp3').label, /^APPROVED/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('kickoff-storyboard: CP4 marks STALE on changed ranking.json and suppresses SELECTED banner for stale/exploratory/draft', () => {
  // Catches stale ranking.json or exploratory/draft selections displaying a green SELECTED FOR PRELIMINARY DESIGN banner.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-storyboard-cp4-stale-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    const resultsDir = path.join(kickoffDir, 'results');
    mkdirSync(resultsDir, {recursive: true});
    const {scopeSha} = seedCp1(kickoffDir);
    const {archetypesSha} = seedCp2(kickoffDir, scopeSha);
    const {poolSha} = seedCp3(kickoffDir, archetypesSha);
    const rankingFile = path.join(resultsDir, 'ranking.json');
    const rankingSha = writeJsonWithSha(rankingFile, {
      ranking: [{rank: 1, id: 'alpha-turret', meanMargin: 14.0, worstMargin: 6.0}],
    });
    const selFile = path.join(kickoffDir, 'concept-selection.json');
    writeJsonWithSha(selFile, {
      schema: 'agent-frc/concept-selection@1',
      upstreamCandidatePool: {file: 'kickoff/candidate-pool.json', sha256: poolSha},
      results: {file: 'kickoff/results/ranking.json', sha256: rankingSha},
      actor: {kind: 'students', who: 'Team Leadership'},
      selected: 'alpha-turret',
      reason: 'Best margin across matched contexts.',
    });

    const docsDir = path.join(dir, 'docs');
    const outDir = path.join(docsDir, 'concept');

    // Control: matching ranking.json -> approved green SELECTED banner & title
    const okBuild = buildConceptShowcase({kickoffDir, studyFiles: [rankingFile], outDir});
    assert.equal(okBuild.checkpointStatuses.cp4, 'approved');
    const okHtml = readFileSync(okBuild.indexPath, 'utf8');
    assert.match(okHtml, /SELECTED FOR PRELIMINARY DESIGN/);
    assert.match(okHtml, /<h1>Conceptual Design Showcase<\/h1>/);
    assert.match(okHtml, /class="selected-badge">SELECTED<\/span>/);
    assert.match(okHtml, /\.opp-grid\{display:grid;grid-template-columns:minmax\(0,1fr\);gap:16px\}/);
    assert.match(okHtml, /\.opp-card\{[^}]*min-width:0/);

    // Mutate ranking.json -> CP4 stale, green SELECTED banner/badge/title suppressed
    writeJsonWithSha(rankingFile, {
      ranking: [{rank: 1, id: 'alpha-turret', meanMargin: 28.0, worstMargin: 18.0}],
    });
    const staleBuild = buildConceptShowcase({kickoffDir, studyFiles: [rankingFile], outDir});
    assert.equal(staleBuild.checkpointStatuses.cp4, 'stale');
    const staleHtml = readFileSync(staleBuild.indexPath, 'utf8');
    assert.match(staleHtml, /SELECTION STALE — NEEDS RE-CONFIRM/);
    assert.match(staleHtml, /ranking\.json changed/);
    assert.doesNotMatch(staleHtml, /SELECTED FOR PRELIMINARY DESIGN/);
    assert.doesNotMatch(staleHtml, /<h1>Conceptual Design Showcase<\/h1>/);
    assert.doesNotMatch(staleHtml, /class="selected-badge">SELECTED<\/span>/);

    // Draft selection -> pending banner, no green SELECTED banner/title
    const freshSha = writeJsonWithSha(rankingFile, {
      ranking: [{rank: 1, id: 'alpha-turret', meanMargin: 28.0, worstMargin: 18.0}],
    });
    writeJsonWithSha(selFile, {
      schema: 'agent-frc/concept-selection@1',
      status: 'draft',
      upstreamCandidatePool: {file: 'kickoff/candidate-pool.json', sha256: poolSha},
      results: {file: 'kickoff/results/ranking.json', sha256: freshSha},
      actor: {kind: 'students', who: 'Team Leadership'},
      selected: 'alpha-turret',
      reason: 'Pending review.',
    });
    const draftBuild = buildConceptShowcase({kickoffDir, studyFiles: [rankingFile], outDir});
    const draftHtml = readFileSync(draftBuild.indexPath, 'utf8');
    assert.match(draftHtml, /SELECTION PENDING APPROVAL/);
    assert.doesNotMatch(draftHtml, /SELECTED FOR PRELIMINARY DESIGN/);
    assert.doesNotMatch(draftHtml, /<h1>Conceptual Design Showcase<\/h1>/);

    // Exploratory selection -> exploratory banner, no green SELECTED banner/title
    writeJsonWithSha(selFile, {
      schema: 'agent-frc/concept-selection@1',
      upstreamCandidatePool: {file: 'kickoff/candidate-pool.json', sha256: poolSha},
      results: {file: 'kickoff/results/ranking.json', sha256: freshSha},
      actor: {kind: 'agent-exploratory', who: 'agent-exploratory'},
      selected: 'alpha-turret',
      reason: 'Exploratory run.',
    });
    const expBuild = buildConceptShowcase({kickoffDir, studyFiles: [rankingFile], outDir});
    const expHtml = readFileSync(expBuild.indexPath, 'utf8');
    assert.match(expHtml, /EXPLORATORY SELECTION — NOT APPROVED/);
    assert.doesNotMatch(expHtml, /SELECTED FOR PRELIMINARY DESIGN/);
    assert.doesNotMatch(expHtml, /<h1>Conceptual Design Showcase<\/h1>/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('renderCp3Section shows extended alliance metrics and confirmation replays while buildConceptShowcase excludes cp3a-* from CP4 match reel', () => {
  // Failure caught: CP3a dropping W-L-T/Nash%/Best Counter/Bottlenecks or confirmation replay CTA,
  // or cp3a-* confirmation replays leaking into CP4 Saved consequential matches (#match-reel / runCount).
  const state = {
    metaReport: {
      pressures: [
        {
          pressure: 'driver=veteran',
          leaderboard: [
            {
              rank: 1,
              id: 'alpha-rush',
              name: 'Alpha Rush',
              wins: 4,
              losses: 1,
              ties: 0,
              meanMargin: 12.5,
              meanSe: 2.1,
              nashWeight: 0.62,
              settled: true,
              roleClass: 'meta-staple',
              bestCounter: {id: 'bravo-wall', margin: -3.2},
              diagnostics: {meanWindowWaitS: 4.5, meanDefendS: 8.2, meanDoubleCommits: 0.25, meanCorridorBlocks: 1.5},
            },
          ],
          featuredReplays: [
            {
              runId: 'cp3a-driver-veteran-alpha-rush-vs-bravo-wall',
              kind: 'champion-vs-counter',
              pressure: 'driver=veteran',
              mode: 'physics3d',
              seed: 1,
              blueAllianceId: 'alpha-rush',
              redAllianceId: 'bravo-wall',
              title: 'CP3a Meta (driver=veteran): alpha-rush (BLUE) vs bravo-wall (RED)',
              score: {blue: 58.0, red: 45.0},
            },
          ],
        },
      ],
    },
    roleSelection: null,
    candidatePool: null,
    checkpoints: {cp3a: {status: 'next-up', label: 'NEXT UP', stale: false, staleReasons: []}, cp3b: {status: 'next-up', label: 'NEXT UP', stale: false, staleReasons: []}},
  };
  const allRuns = [
    {
      id: 'cp3a-driver-veteran-alpha-rush-vs-bravo-wall',
      phase: 'cp3a',
      title: 'CP3a Meta (driver=veteran): alpha-rush (BLUE) vs bravo-wall (RED)',
      mode: 'physics3d',
      score: {blue: 58.0, red: 45.0},
    },
  ];
  const cp3Html = renderCp3Section(state, {hasReplays: true, replayHrefPrefix: 'replays/index.html', allRuns});
  assert.match(cp3Html, /<th>Alliance<\/th>/);
  assert.doesNotMatch(cp3Html, /<th>Archetype<\/th>/);
  assert.match(cp3Html, /W-L-T/);
  assert.match(cp3Html, /4-1-0/);
  assert.match(cp3Html, /Nash%/);
  assert.match(cp3Html, /62%/);
  assert.match(cp3Html, /Best Counter/);
  assert.match(cp3Html, /bravo-wall/);
  assert.match(cp3Html, /Bottlenecks/);
  assert.match(cp3Html, /Wait 4\.5s/);
  assert.match(cp3Html, /Def 8\.2s/);
  assert.match(cp3Html, /Dbl 0\.25/);
  assert.match(cp3Html, /Blk 1\.5/);
  assert.match(cp3Html, /class="cta cp-watch-btn"/);
  assert.match(cp3Html, /replays\/index\.html\?run=cp3a-driver-veteran-alpha-rush-vs-bravo-wall/);
  assert.match(cp3Html, /3D Physics/);

  // Control: compact fallback without extended fields still uses Alliance header and omits W-L-T/Nash%.
  const compactHtml = renderCp3Section({
    ...state,
    metaReport: {pressures: [{pressure: 'default', leaderboard: [{rank: 1, id: 'solo-a', meanMargin: 5.0, meanSe: 1.0, settled: false}]}]},
  }, {hasReplays: false});
  assert.match(compactHtml, /<th>Alliance<\/th>/);
  assert.doesNotMatch(compactHtml, /W-L-T/);
  assert.doesNotMatch(compactHtml, /Nash%/);

  // buildConceptShowcase must exclude cp3a-* runs from CP4 Saved consequential matches (#match-reel & runCount).
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-cp3a-showcase-'));
  try {
    const kickoffDir = path.join(dir, 'kickoff');
    const replaysDir = path.join(dir, 'docs', 'concept', 'replays');
    const outDir = path.join(dir, 'docs', 'concept');
    mkdirSync(kickoffDir, {recursive: true});
    mkdirSync(replaysDir, {recursive: true});
    writeJsonWithSha(path.join(kickoffDir, 'meta-matrix.json'), {
      schema: 'agent-frc/meta-discovery-report@1',
      ...state.metaReport,
    });
    writeFileSync(path.join(replaysDir, 'index.html'), '<!doctype html><title>Viewer</title>\n', 'utf8');
    writeJsonWithSha(path.join(replaysDir, 'manifest.json'), {
      schema: 'agent-frc/concept-replay-manifest@1',
      seasonLabel: 'Synthetic Season',
      runs: [
        {id: 'cp1-rough-cut', title: 'CP1 Loop', mode: 'kinematic', score: {blue: 0, red: 0}},
        ...allRuns,
        {id: 'cp4-match-1', title: 'CP4 Consequential Match', mode: 'physics3d', score: {blue: 60, red: 50}, candidates: [{id: 'cand-a', name: 'Cand A', slots: ['B1']}]},
      ],
    });
    const built = buildConceptShowcase({kickoffDir, replaysDir, outDir});
    assert.equal(built.runCount, 1);
    const html = readFileSync(built.indexPath, 'utf8');
    const reelStart = html.indexOf('id="match-reel"');
    assert.ok(reelStart >= 0, 'expected #match-reel');
    const reelEnd = html.indexOf('</section>', reelStart);
    const reelSlice = html.slice(reelStart, reelEnd);
    assert.match(reelSlice, /cp4-match-1/);
    assert.doesNotMatch(reelSlice, /cp3a-driver-veteran-alpha-rush-vs-bravo-wall/);
    assert.doesNotMatch(reelSlice, /cp1-rough-cut/);
    assert.match(html, /class="cta cp-watch-btn" href="replays\/index\.html\?run=cp3a-driver-veteran-alpha-rush-vs-bravo-wall"/);
    assert.match(html, /\.cp-meta-grid\{display:grid;grid-template-columns:minmax\(0,1fr\)/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
