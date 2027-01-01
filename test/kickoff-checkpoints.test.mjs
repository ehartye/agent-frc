/** @lane merge
 * @subject scripts/kickoff_motions.py
 * @subject scripts/kickoff-knees.mjs
 * @subject scripts/kickoff-checkpoints.mjs
 * @subject scripts/kickoff-storyboard.mjs
 * @subject scripts/meta_discover.py
 * @subject scripts/meta-discover.mjs
 * @subject scripts/role-select.mjs
 * @subject scripts/concept-tournament.mjs
 * @subject scripts/concept-study-kernel.mjs
 * @subject scripts/concept_rehearsal.py
 * @subject scripts/concept-select.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {analyzeMotionCurve, extractCurvesFromStudy, verifyMotionNarrative} from '../scripts/kickoff-knees.mjs';
import {
  ARCHETYPE_APPROVAL_SCHEMA,
  CANDIDATE_POOL_SCHEMA,
  MOTION_NARRATIVES_SCHEMA,
  MOTION_SCOPE_SCHEMA,
  MOTIONS_CATALOG_SCHEMA,
  computeCheckpointDelta,
  inspectStudyArchetypeCoverage,
  validateActor,
  validateCheckpointChain,
  writeArchetypeApproval,
  writeCandidatePool,
  writeMotionNarratives,
  writeMotionScope,
} from '../scripts/kickoff-checkpoints.mjs';
import {resolveRoleOverrides} from '../scripts/concept-study-kernel.mjs';
import {writeRoleSelection} from '../scripts/role-select.mjs';
import {loadKickoffCheckpoints, renderCheckpointSectionsHtml} from '../scripts/kickoff-storyboard.mjs';
import {runMetaDiscover} from '../scripts/meta-discover.mjs';
import * as tournament from '../scripts/concept-tournament.mjs';
import * as select from '../scripts/concept-select.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PYTHON = process.env.PYTHON || 'python';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function makeSyntheticCatalog(seasonId = 'synthetic-disc-arch') {
  return {
    schema: MOTIONS_CATALOG_SCHEMA,
    season: seasonId,
    kernelRevision: 'a'.repeat(40),
    generatedAt: '2026-01-10T12:00:00Z',
    clock: {autoS: 15, teleopS: 135, endgameWindowS: 20, robotsPerAlliance: 3},
    robotLimits: {maxMassKg: 52.16, massRule: 'limit.robot-mass', maxPerimeterM: 3.048, startHeightM: 1.067, inPlayHeightM: 1.8},
    pieces: [{id: 'disc', term: 'disc', shape: 'CYLINDER', narrowMm: 50, massKg: 0.25}],
    motions: [
      {
        id: 'score-high-goal-teleop',
        kind: 'scoring',
        title: 'High Goal (teleop)',
        period: 'teleop',
        pieces: ['disc'],
        targetKey: 'high-goal',
        points: 3,
        rpContribution: '+1 RP via High-Goal Bonus (threshold 18)',
        windowNote: null,
        supplyCap: 40,
        clearanceHeightM: 1.9,
        estCycleRangeS: [2.5, 5.5],
        ruleCitations: ['award.high-goal', 'ach.disc-high-goal'],
        summary: 'Score disc into high-goal during teleop for 3 pts.',
      },
      {
        id: 'traverse-under-arch',
        kind: 'traversal',
        title: 'Traverse under-arch',
        period: 'match',
        pieces: [],
        targetKey: 'under-arch',
        points: 0,
        rpContribution: null,
        windowNote: 'Clearance 0.62 m',
        supplyCap: null,
        clearanceHeightM: 0.62,
        estCycleRangeS: [0.8, 2.2],
        ruleCitations: ['zone.under-arch'],
        summary: 'Field traversal regime under-arch with 0.62 m vertical clearance.',
      },
      {
        id: 'endgame-high-perch',
        kind: 'endgame',
        title: 'High Perch Climb',
        period: 'endgame',
        pieces: [],
        targetKey: 'perch-tower',
        points: 10,
        rpContribution: null,
        windowNote: 'Final 20s window',
        supplyCap: null,
        clearanceHeightM: 1.4,
        estCycleRangeS: [3.0, 10.0],
        ruleCitations: ['award.high-perch'],
        summary: 'Endgame robot task High Perch Climb worth 10 pts.',
      },
    ],
  };
}

function buildFullCheckpointTree(root, {exploratory = false} = {}) {
  const kdir = path.join(root, 'kickoff');
  mkdirSync(kdir, {recursive: true});
  const catPath = path.join(kdir, 'motions-catalog.json');
  writeFileSync(catPath, JSON.stringify(makeSyntheticCatalog(), null, 2) + '\n', 'utf8');

  const actorKind = exploratory ? 'agent-exploratory' : 'students';
  const who = exploratory ? 'agent-exploratory' : 'Strategy Subteam';

  // CP1: motion-scope.json
  const cp1 = writeMotionScope({
    outPath: path.join(kdir, 'motion-scope.json'),
    catalogFile: catPath,
    actorKind,
    who,
    exploratory,
    rationale: 'Focus on high-goal cycling and under-arch shortcut; defer high-perch until chassis budget is settled.',
    decisions: [
      {motionId: 'score-high-goal-teleop', disposition: 'analyze', reason: 'Primary match-point engine.'},
      {motionId: 'traverse-under-arch', disposition: 'analyze', reason: 'Cuts round-trip cycle distance.'},
      {motionId: 'endgame-high-perch', disposition: 'defer', reason: 'Evaluate after cycle tradeoffs.'},
    ],
  });

  // CP2 evidence: motion-narratives.json
  const speedCurve = analyzeMotionCurve({
    id: 'drive-speed',
    pointer: '/drive/topSpeed/value',
    label: 'Drive top speed',
    unit: 'm/s',
    betterDirection: 'higher',
    points: [
      {value: 2.5, meanPts: 24, sePts: 1.0, dominantBucket: 'travel', dominantShare: 0.62},
      {value: 3.5, meanPts: 42, sePts: 1.1, dominantBucket: 'travel', dominantShare: 0.48},
      {value: 4.5, meanPts: 54, sePts: 1.0, dominantBucket: 'intake', dominantShare: 0.44},
      {value: 5.5, meanPts: 56, sePts: 1.1, dominantBucket: 'intake', dominantShare: 0.51},
      {value: 6.5, meanPts: 57, sePts: 1.0, dominantBucket: 'intake', dominantShare: 0.54},
    ],
  });
  const evFile = path.join(kdir, 'sweep-evidence.json');
  writeFileSync(evFile, JSON.stringify({schema: 'synthetic-sweep@1', curves: [speedCurve]}, null, 2) + '\n', 'utf8');

  const nar = writeMotionNarratives({
    outPath: path.join(kdir, 'motion-narratives.json'),
    motionScopeFile: cp1.outPath,
    studies: [
      {
        motionId: 'score-high-goal-teleop',
        title: 'High-goal drive speed sensitivity',
        evidenceFiles: [evFile],
        curves: [speedCurve],
        narrative: {
          summary: 'Scoring climbs rapidly up to 4.5 m/s then plateaus as intake handling dominates.',
          diminishingReturns: [
            {
              curveId: 'drive-speed',
              pointer: '/drive/topSpeed/value',
              thresholdValue: 4.5,
              unit: 'm/s',
              takeaway: 'Above 4.5 m/s adds <= 3 pts because intake handling becomes the bottleneck.',
            },
          ],
          archetypeImplications: 'Target ~4.5 m/s drive with low-profile under-arch stow.',
        },
      },
    ],
  });

  // Archetype bot & behavior stubs
  const botA = path.join(root, 'concepts/turret.json');
  const botB = path.join(root, 'concepts/placer.json');
  const behA = path.join(root, 'behaviors/cycler.json');
  mkdirSync(path.dirname(botA), {recursive: true});
  mkdirSync(path.dirname(behA), {recursive: true});
  writeFileSync(botA, readFileSync(path.join(REPO_ROOT, 'examples/concept-bots/turret-shooter.json')));
  writeFileSync(botB, readFileSync(path.join(REPO_ROOT, 'examples/concept-bots/front-intake-placer.json')));
  writeFileSync(behA, JSON.stringify({schema: 'agent-frc/role-policy@1', behaviors: []}, null, 2) + '\n', 'utf8');

  // CP2: archetype-approval.json (with a student tweak)
  const cp2 = writeArchetypeApproval({
    outPath: path.join(kdir, 'archetype-approval.json'),
    motionScopeFile: cp1.outPath,
    motionNarrativesFile: nar.outPath,
    actorKind,
    who,
    exploratory,
    rationale: 'Approve ranged disc cycler calibrated to the 4.5 m/s knee.',
    archetypes: [
      {
        id: 'arch-cycler',
        name: 'Under-Arch Ranged Cycler',
        roleSummary: 'Fast under-arch transit with ranged disc output.',
        bot: botA,
        behavior: behA,
        driverTier: 'veteran',
        headline: {topSpeedMps: 4.5, capacity: 2, stowedHeightM: 0.56},
        kneeCitations: [{motionId: 'score-high-goal-teleop', curveId: 'drive-speed', pointer: '/drive/topSpeed/value', value: 4.5, reason: 'Drive speed knee'}],
      },
    ],
    tweaks: ['arch-cycler:topSpeedMps=4.6'],
  });

  // CP3a: role-selection.json
  const metaEv = path.join(kdir, 'meta-report.json');
  writeFileSync(metaEv, JSON.stringify({schema: 'agent-frc/meta-discovery-report@1', championId: 'arch-cycler'}, null, 2) + '\n', 'utf8');
  const cp3a = writeRoleSelection({
    outPath: path.join(kdir, 'role-selection.json'),
    role: 'ranged-cycler',
    title: 'Primary Ranged Cycler',
    rationale: 'Best Nash share and lowest regret across driver tiers.',
    evidenceFiles: [metaEv],
    actorKind,
    who,
    exploratory,
    archetypesFile: cp2.outPath,
    fallbackRole: 'low-basin-feeder',
    patternNarrative: 'Pairs cleanly with a feeder or defender partner.',
  });

  // CP3b: candidate-pool.json
  const cp3b = writeCandidatePool({
    outPath: path.join(kdir, 'candidate-pool.json'),
    roleSelectionFile: cp3a.outPath,
    actorKind,
    who,
    exploratory,
    rationale: 'Compare turret ranged cycler against simple placer fallback.',
    candidates: [
      {id: 'turret', name: 'Turret Shooter', concept: botA, betsOn: 'Ranged scoring while moving', givesUp: 'Extra mechanism complexity'},
      {id: 'placer', name: 'Front Placer', concept: botB, betsOn: 'Simple low-mass build', givesUp: 'Must drive to goal'},
    ],
  });

  return {kdir, catPath, cp1, nar, cp2, cp3a, cp3b, botA, botB};
}

test('kickoff_motions.py extracts motions catalogs for 3 distinct synthetic season shapes', () => {
  const pyCode = `
import sys
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from kickoff_motions import extract_motions_catalog

def base_clock(auto_s=15.0, teleop_s=135.0, end_s=20.0):
    return {
        "robots_per_alliance": {"si": 3.0},
        "match_end": {"si": auto_s + teleop_s},
        "phases": [
            {"term": "Auto", "start": {"si": 0.0}, "end": {"si": auto_s}, "control": "AUTONOMOUS", "trace": {"rows": ["period.auto"]}},
            {"term": "Teleop", "start": {"si": auto_s}, "end": {"si": auto_s + teleop_s}, "control": "DRIVER_OPERATED", "trace": {"rows": ["period.teleop"]}},
        ],
        "windows": [
            {"term": "Endgame", "start": {"si": auto_s + teleop_s - end_s}, "end": {"si": auto_s + teleop_s}, "trace": {"rows": ["window.endgame"]}},
        ],
    }

base_limits = {
    "mass": [{"subject": {"term": "ROBOT", "roles": ["ROBOT"]}, "excludes": [{"roles": ["BUMPERS"]}], "most": {"si": 52.16}, "trace": {"rows": ["limit.robot-mass"]}}],
    "envelope": [
        {"measure": "PERIMETER", "stage": "MATCH_START", "limits": [{"when": ["MATCH_START"], "most": {"si": 3.048}}]},
        {"measure": "HEIGHT", "stage": "MATCH_START", "limits": [{"when": ["MATCH_START"], "most": {"si": 1.067}}]},
    ],
}

# Shape 1: Ranged disc shooter + under-arch low-clearance traversal
shape1 = {
    "clock": base_clock(),
    "limits": base_limits,
    "supply": {
        "pieces": [{"term": "disc", "shape": "CYLINDER", "sizes": [{"measure": "HEIGHT", "value": {"nominal": {"si": 0.05}}}, {"measure": "MASS", "value": {"nominal": {"si": 0.24}}}]}],
        "supplies": [{"total": True, "whose": "EACH_ALLIANCE", "pieces": [{"term": "disc"}], "most": {"si": 30.0}}],
        "routes": [
            {"pieces": [{"term": "disc"}], "from": {"term": "field"}, "to": {"term": "bank-bin"}, "moved_by": {"term": "ROBOT"}, "during": [], "takes": {"si": 2.0}, "trace": {"rows": ["route.disc-bank"]}},
            {"pieces": [{"term": "disc"}], "from": {"term": "feeder"}, "to": {"term": "zone-mid"}, "moved_by": {"term": "HUMAN PLAYER"}, "during": [], "takes": {"si": 2.0}, "trace": {"rows": ["route.disc-feed"]}},
        ],
    },
    "scoring": {
        "awards": [
            {"term": "High Goal Disc", "achievement": {"term": "disc-in-high-goal", "actor": "PIECE", "kind": "PASSAGE", "states": []}, "pieces": [{"term": "disc"}], "targets": [{"term": "high-goal"}], "periods": [{"term": "Teleop", "start": {"si": 15.0}, "end": {"si": 150.0}}], "value": {"q": "MatchPoints", "si": 3.0}, "trace": {"rows": ["award.high-goal"]}},
            {"term": "Perch Climb", "achievement": {"term": "robot-on-perch", "actor": "ROBOT", "kind": "STATE", "states": []}, "pieces": [], "targets": [{"term": "perch"}], "periods": [{"term": "Endgame", "start": {"si": 130.0}, "end": {"si": 150.0}}], "value": {"q": "MatchPoints", "si": 10.0}, "trace": {"rows": ["award.perch"]}},
        ],
    },
    "field": {
        "size": {"depth": [{"value": {"nominal": {"si": 16.5}}}]},
        "things": [{"term": "high-goal", "sizes": [{"measure": "HEIGHT", "value": {"nominal": {"si": 1.95}}}]}],
        "zones": [{"term": "under-arch", "top": {"si": 0.62}, "sizes": [], "trace": {"rows": ["zone.under-arch"]}}],
    },
}
cat1 = extract_motions_catalog(shape1, season_id="synth-disc-arch")
assert cat1["schema"] == "agent-frc/kickoff-motions-catalog@1"
kinds1 = {m["kind"] for m in cat1["motions"]}
assert {"scoring", "feed_route", "traversal", "endgame"} <= kinds1, kinds1
arch = [m for m in cat1["motions"] if m["kind"] == "traversal"][0]
assert arch["clearanceHeightM"] == 0.62, arch

# Shape 2: Dual-piece orb + rod multi-level placer
shape2 = {
    "clock": base_clock(),
    "limits": base_limits,
    "supply": {
        "pieces": [
            {"term": "orb", "shape": "SPHERE", "sizes": [{"measure": "DIAMETER", "value": {"nominal": {"si": 0.22}}}]},
            {"term": "rod", "shape": "CYLINDER", "sizes": [{"measure": "DIAMETER", "value": {"nominal": {"si": 0.08}}}]},
        ],
        "supplies": [
            {"total": True, "whose": "EACH_ALLIANCE", "pieces": [{"term": "orb"}], "most": {"si": 18.0}},
            {"total": True, "whose": "EACH_ALLIANCE", "pieces": [{"term": "rod"}], "most": {"si": 24.0}},
        ],
        "routes": [],
    },
    "scoring": {
        "awards": [
            {"term": "Low Basin Orb", "achievement": {"term": "orb-low-basin", "actor": "PIECE", "kind": "PLACEMENT", "states": []}, "pieces": [{"term": "orb"}], "targets": [{"term": "low-basin"}], "periods": [], "value": {"q": "MatchPoints", "si": 2.0}, "trace": {"rows": ["award.low-orb"]}},
            {"term": "Upper Peg Rod", "achievement": {"term": "rod-upper-peg", "actor": "PIECE", "kind": "PLACEMENT", "states": []}, "pieces": [{"term": "rod"}], "targets": [{"term": "upper-peg"}], "periods": [], "value": {"q": "MatchPoints", "si": 5.0}, "trace": {"rows": ["award.upper-rod"]}},
        ],
    },
    "field": {"size": {}, "things": [], "zones": []},
}
cat2 = extract_motions_catalog(shape2, season_id="synth-dual-placer")
assert len(cat2["pieces"]) == 2
assert {p["id"] for p in cat2["pieces"]} == {"orb", "rod"}
assert len([m for m in cat2["motions"] if m["kind"] == "scoring"]) == 2

# Shape 3: Bulk-hopper active-window ball shooter
shape3 = {
    "clock": base_clock(auto_s=20.0, teleop_s=140.0, end_s=25.0),
    "limits": base_limits,
    "supply": {
        "pieces": [{"term": "ball", "shape": "SPHERE", "sizes": [{"measure": "DIAMETER", "value": {"nominal": {"si": 0.14}}}]}],
        "supplies": [{"total": True, "whose": "EACH_ALLIANCE", "pieces": [{"term": "ball"}], "most": {"si": 300.0}}],
        "routes": [],
    },
    "scoring": {
        "awards": [
            {"term": "Active Surge Ball", "achievement": {"term": "ball-active-surge", "actor": "PIECE", "kind": "PASSAGE", "states": [{"state": "surge-window", "holds": True}]}, "pieces": [{"term": "ball"}], "targets": [{"term": "surge-funnel"}], "periods": [], "value": {"q": "MatchPoints", "si": 1.0}, "trace": {"rows": ["award.surge-ball"]}},
        ],
    },
    "field": {"size": {}, "things": [], "zones": []},
}
cat3 = extract_motions_catalog(shape3, season_id="synth-bulk-window")
m3 = [m for m in cat3["motions"] if m["kind"] == "scoring"][0]
assert m3["supplyCap"] == 300 and m3["windowNote"] and "surge-window" in m3["windowNote"], m3
print("MOTIONS_3_SHAPES_OK")
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8'});
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /MOTIONS_3_SHAPES_OK/);
});

test('kickoff-knees.mjs finds deterministic knees and fails hallucinated or out-of-bracket claims', () => {
  const curve = analyzeMotionCurve({
    id: 'intake-cadence',
    pointer: '/inputs/0/secondsPerPiece/value',
    label: 'Intake cadence',
    unit: 's',
    betterDirection: 'lower',
    points: [
      {value: 1.2, meanPts: 20, sePts: 1.0, dominantBucket: 'intake', dominantShare: 0.65},
      {value: 0.8, meanPts: 40, sePts: 1.0, dominantBucket: 'intake', dominantShare: 0.45},
      {value: 0.5, meanPts: 52, sePts: 1.0, dominantBucket: 'travel', dominantShare: 0.50},
      {value: 0.3, meanPts: 54, sePts: 1.0, dominantBucket: 'travel', dominantShare: 0.55},
      {value: 0.2, meanPts: 55, sePts: 1.0, dominantBucket: 'travel', dominantShare: 0.58},
    ],
  });
  // Ordered worse -> better for lower: [1.2, 0.8, 0.5, 0.3, 0.2]; knee at 0.5 (index 2).
  assert.equal(curve.kneeValue, 0.5);
  assert.equal(curve.kneeIndex, 2);
  assert.equal(curve.gainToKneePts, 32);
  assert.equal(curve.marginalGainBeyondKneePts, 3);
  assert.equal(curve.dominantBottleneckAtKnee, 'travel');

  // Passing narrative inside bracket [0.3, 0.8]
  const okRes = verifyMotionNarrative({
    motionId: 'score-high-goal',
    curves: [curve],
    narrative: {
      summary: 'Intake cadence saturates near 0.5 s/piece.',
      diminishingReturns: [{curveId: 'intake-cadence', pointer: '/inputs/0/secondsPerPiece/value', thresholdValue: 0.5, unit: 's', takeaway: 'Travel dominates below 0.5 s.'}],
      archetypeImplications: 'Target 0.5 s intake.',
    },
  });
  assert.equal(okRes.ok, true, okRes.issues.join('; '));

  // Failing control 1: hallucinated curveId
  const badId = verifyMotionNarrative({
    motionId: 'score-high-goal',
    curves: [curve],
    narrative: {
      summary: 'Claim.',
      diminishingReturns: [{curveId: 'nonexistent-curve', pointer: '/inputs/0/secondsPerPiece/value', thresholdValue: 0.5, unit: 's', takeaway: 'Made up.'}],
      archetypeImplications: 'None.',
    },
  });
  assert.equal(badId.ok, false);
  assert.match(badId.issues.join(' '), /unknown curveId/);

  // Failing control 2: out-of-bracket thresholdValue (1.15 is outside [0.3, 0.8])
  const badBracket = verifyMotionNarrative({
    motionId: 'score-high-goal',
    curves: [curve],
    narrative: {
      summary: 'Claim.',
      diminishingReturns: [{curveId: 'intake-cadence', pointer: '/inputs/0/secondsPerPiece/value', thresholdValue: 1.15, unit: 's', takeaway: 'Wrong knee.'}],
      archetypeImplications: 'None.',
    },
  });
  assert.equal(badBracket.ok, false);
  assert.match(badBracket.issues.join(' '), /outside the swept knee bracket/);

  // Extract curves from concept-results@1
  const extracted = extractCurvesFromStudy({
    schema: 'agent-frc/concept-results@1',
    competitiveRanges: [
      {
        role: 'turret',
        pointer: '/drive/topSpeed/value',
        betterDirection: 'higher',
        margins: [
          {value: 2.5, meanMargin: 10},
          {value: 4.0, meanMargin: 28},
          {value: 5.5, meanMargin: 30},
        ],
      },
    ],
  });
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].kneeValue, 4);
});

test('checkpoint chain, strict actor authority, and surgical delta diff on upstream tweak work cleanly', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'kickoff-cp-delta-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));

  // Strict actor authority controls
  assert.throws(() => validateActor({actorKind: 'agent-exploratory', who: 'agent', exploratory: false}), /requires --exploratory/);
  assert.throws(() => validateActor({actorKind: 'students', who: 'agent', exploratory: false}), /not an agent placeholder/);
  assert.throws(() => validateActor({actorKind: 'mentor', who: '', exploratory: false}), /non-empty --who/);
  assert.equal(validateActor({actorKind: 'students', who: 'Drive Team', exploratory: false}).status, 'approved');
  assert.equal(validateActor({actorKind: 'agent-exploratory', who: 'agent-exploratory', exploratory: true}).status, 'exploratory');

  const tree = buildFullCheckpointTree(root, {exploratory: false});
  assert.equal(tree.cp2.document.archetypes[0].headline.topSpeedMps, 4.6);
  assert.deepEqual(tree.cp2.document.archetypes[0].studentTweaks, ['topSpeedMps=4.6']);

  // Clean chain validates and delta diff is clean
  const valid = validateCheckpointChain({dir: tree.kdir, upTo: 'CP3b', allowExploratory: false});
  assert.equal(valid.ok, true, valid.issues.join('; '));
  assert.equal(valid.status, 'approved');
  const cleanDelta = computeCheckpointDelta({dir: tree.kdir});
  assert.equal(cleanDelta.status, 'clean');
  assert.deepEqual(cleanDelta.staleCheckpoints, []);

  // Surgical tweak to CP2 (archetype-approval.json) -> CP3a and CP3b become stale, CP1 & CP2 stay clean!
  writeArchetypeApproval({
    outPath: tree.cp2.outPath,
    motionScopeFile: tree.cp1.outPath,
    motionNarrativesFile: tree.nar.outPath,
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Updated speed tweak to 4.8 m/s.',
    archetypes: tree.cp2.document.archetypes,
    tweaks: ['arch-cycler:topSpeedMps=4.8'],
  });
  const delta = computeCheckpointDelta({dir: tree.kdir});
  assert.equal(delta.status, 'stale');
  assert.deepEqual(delta.changedCheckpoints, ['CP2']);
  assert.deepEqual(delta.staleCheckpoints, ['CP3a', 'CP3b']);
  assert.equal(delta.deltaActions.length, 2);
  assert.match(delta.diffNarrative, /CP2/);
});

test('stale SHA-256 is blocked at concept:study (exit 1) and exploratory/agent-exploratory is hard-refused at concept:select (exit 2)', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'kickoff-cp-gates-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));

  const tree = buildFullCheckpointTree(root, {exploratory: false});

  // Create a minimal concept-study@2 pinned to botA and botB
  const studyPath = path.join(root, 'study.json');
  const botABytes = readFileSync(tree.botA);
  const botBBytes = readFileSync(tree.botB);
  writeFileSync(studyPath, JSON.stringify({
    schema: 'agent-frc/concept-study@2',
    id: 'cp-gate-study',
    side: 'blue',
    roles: [
      {id: 'turret', concept: {file: 'concepts/turret.json', sha256: sha(botABytes)}},
      {id: 'placer', concept: {file: 'concepts/placer.json', sha256: sha(botBBytes)}},
    ],
    contexts: [{id: 'open', scenario: 'open.json', slot: 1, basis: 'Synthetic open context.'}],
    checkpoints: {candidatePool: 'kickoff/candidate-pool.json', roleSelection: 'kickoff/role-selection.json'},
  }, null, 2), 'utf8');

  // Tamper with CP1 motion-scope.json so CP2..CP3b SHA-256 chain becomes stale
  const cp1Raw = JSON.parse(readFileSync(tree.cp1.outPath, 'utf8'));
  cp1Raw.rationale = 'Tampered after CP2 sign-off';
  writeFileSync(tree.cp1.outPath, JSON.stringify(cp1Raw, null, 2) + '\n', 'utf8');

  // concept:study MUST fail with exit 1 due to stale SHA-256 chain
  const studyErrors = [];
  const studyCode = await tournament.main([studyPath, '--out', path.join(root, 'runs/results.json')], {
    error: msg => studyErrors.push(msg),
  });
  assert.equal(studyCode, 1, studyErrors.join('\n'));
  assert.match(studyErrors.join(' '), /checkpoint gate failed|digest mismatch/i);

  // Build a concept-results@1 marked exploratory -> concept:select MUST hard-refuse (exit 2)
  const resultsPath = path.join(root, 'runs/results.json');
  mkdirSync(path.dirname(resultsPath), {recursive: true});
  writeFileSync(resultsPath, JSON.stringify({
    schema: 'agent-frc/concept-results@1',
    status: 'complete',
    checkpointStatus: 'exploratory',
    native: {rules: {}, mode: 'kinematic', seeds: [1], openAxes: []},
    study: {file: '../study.json', sha256: sha(readFileSync(studyPath))},
    concepts: [{role: 'turret', id: 'turret-shooter', file: '../concepts/turret.json', sha256: sha(botABytes)}],
    side: 'blue',
    contexts: [{id: 'open', basis: 'Open.'}],
    leader: 'turret',
    leaderDecidedBy: 'meanMargin',
    ranking: [{rank: 1, id: 'turret', meanMargin: 5, worstMargin: 5}],
    fragility: {fragile: false, flips: []},
    competitiveRanges: [],
    officialLimits: {turret: {basis: {reading: null}, reply: {readings: []}, coverage: []}},
  }), 'utf8');

  const selErrors1 = [];
  const selCode1 = await select.main(
    ['runs/results.json', '--candidate', 'turret', '--basis', 'Student choice.', '--out', 'sel'],
    {cwd: root, error: m => selErrors1.push(m)},
  );
  assert.equal(selCode1, 2);
  assert.match(selErrors1.join(' '), /refuses exploratory/i);

  // Also test agent-exploratory actor at concept:select -> hard-refused (exit 2)
  const selErrors2 = [];
  const selCode2 = await select.main(
    ['runs/results.json', '--candidate', 'turret', '--basis', 'Auto choice.', '--actor-kind', 'agent-exploratory', '--who', 'agent', '--out', 'sel'],
    {cwd: root, error: m => selErrors2.push(m)},
  );
  assert.equal(selCode2, 2);
  assert.match(selErrors2.join(' '), /refuses actor\.kind "agent-exploratory"/i);
});

test('meta_discover.py computes cellSeMatrix, meanSe, headToHeadSe, unsettled roleClass, and meta-discover.mjs enforces CP1->CP2 gate', t => {
  // 1. Python unit test of cellSeMatrix & unsettled sub-noise detection
  const pyCode = `
import sys
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from meta_discover import analyze_payoff_matrix, format_report_text

# Case A: 4 seeds, tiny 1.0 pt margin with 2.0 pt SE -> 1.0 <= 1.96 * 2.0 -> unsettled!
rep_noisy = analyze_payoff_matrix(
    ["alpha", "beta"],
    {"alpha": {"name": "Alpha"}, "beta": {"name": "Beta"}},
    [[0.0, 1.0], [-1.0, 0.0]],
    [[0, 3], [1, 0]],
    [[0, 0], [0, 0]],
    {},
    se_matrix=[[0.0, 2.0], [2.0, 0.0]],
    n_seeds=4,
)
assert rep_noisy["cellSeMatrix"] == [[0.0, 2.0], [2.0, 0.0]], rep_noisy["cellSeMatrix"]
lb = rep_noisy["leaderboard"]
assert lb[0]["id"] == "alpha" and lb[0]["settled"] is False and lb[0]["roleClass"] == "unsettled-leader", lb[0]
assert lb[1]["id"] == "beta" and lb[1]["settled"] is False and lb[1]["roleClass"] == "unsettled", lb[1]
assert lb[0]["meanSe"] == 2.0 and lb[0]["headToHeadSe"] == 2.0, lb[0]
txt = format_report_text({"scenario": "synth.json", "seeds": 4, "pressures": [{"pressure": "default", **rep_noisy}]})
assert "±2.0" in txt and "unsettled-leader" in txt, txt

# Case B: 4 seeds, large 12.0 pt margin with 1.5 pt SE -> 12.0 > 1.96 * 1.5 -> settled!
rep_clear = analyze_payoff_matrix(
    ["alpha", "beta"],
    {"alpha": {"name": "Alpha"}, "beta": {"name": "Beta"}},
    [[0.0, 12.0], [-12.0, 0.0]],
    [[0, 4], [0, 0]],
    [[0, 0], [0, 0]],
    {},
    se_matrix=[[0.0, 1.5], [1.5, 0.0]],
    n_seeds=4,
)
assert rep_clear["leaderboard"][0]["settled"] is True, rep_clear["leaderboard"][0]
assert rep_clear["leaderboard"][0]["roleClass"] == "meta-staple", rep_clear["leaderboard"][0]

# Case C: 1 seed -> settled is always False
rep_1 = analyze_payoff_matrix(
    ["alpha", "beta"],
    {"alpha": {"name": "Alpha"}, "beta": {"name": "Beta"}},
    [[0.0, 12.0], [-12.0, 0.0]],
    [[0, 1], [0, 0]],
    [[0, 0], [0, 0]],
    {},
    se_matrix=[[0.0, 0.0], [0.0, 0.0]],
    n_seeds=1,
)
assert rep_1["leaderboard"][0]["settled"] is False
print("META_SE_CHECKS_OK")
`;
  const pyRes = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8'});
  assert.equal(pyRes.status, 0, pyRes.stderr);
  assert.match(pyRes.stdout, /META_SE_CHECKS_OK/);

  // 2. meta-discover.mjs CP1->CP2 gate blocks exploratory checkpoints unless --exploratory is passed
  const root = mkdtempSync(path.join(os.tmpdir(), 'kickoff-meta-gate-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const tree = buildFullCheckpointTree(root, {exploratory: true});
  const scenarioPath = path.join(root, 'scenario.json');
  writeFileSync(scenarioPath, JSON.stringify({id: 'synth'}), 'utf8');

  const blocked = runMetaDiscover(['--scenario', scenarioPath, '--archetypes', tree.cp2.outPath], {python: PYTHON});
  assert.equal(blocked.status, 1, 'exploratory CP2 must block meta:discover without --exploratory');
  assert.match(blocked.stderr, /CP1->CP2 checkpoint gate/i);
});

test('kickoff_motions.py handles Blank dicts, merges conditional phase awards, and filters floor walls and staff routes', () => {
  const pyCode = `
import json, sys
from types import SimpleNamespace
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from kickoff_motions import extract_motions_catalog

blank = {"not_stated": "the manual prints no name for it"}
doc = {
    "identity": {"season": "synth-blank-filter"},
    "clock": {
        "robots_per_alliance": {"si": 3},
        "match_end": {"si": 160},
        "phases": [
            {"control": "AUTONOMOUS", "start": {"si": 0}, "end": {"si": 20}},
            {"control": "DRIVER_OPERATED", "start": {"si": 20}, "end": {"si": 160}},
        ],
        "windows": [{"term": "ENDGAME", "start": {"si": 130}, "end": {"si": 160}}],
    },
    "limits": {"mass": [], "envelope": []},
    "field": {
        "things": [
            {"term": "GOAL BOX", "kind": "FIXED_STRUCTURE", "trace": {"rows": ["thing.goal-box"]}},
            {"term": "RAMP", "kind": "FIXED_STRUCTURE", "trace": {"rows": ["thing.ramp"]}},
            {"term": blank, "kind": "FIXED_STRUCTURE", "trace": {"rows": ["thing.guardrail"]}},
            {"term": blank, "kind": "SENSING_TARGET", "trace": {"rows": ["thing.apriltag-arch"]}},
        ],
        "zones": [
            {"term": "BUMPER ZONE", "top": {"si": 0.146}, "trace": {"rows": ["zone.bumper-zone"], "labels": ["BUMPER ZONE"]}},
            {"term": blank, "top": {"si": 0.565}, "trace": {"rows": ["zone.under-arch"], "labels": ["space under arch"]}},
        ],
    },
    "supply": {
        "pieces": [{"term": "ORB", "shape": "BALL", "sizes": [{"measure": "DIAMETER", "value": {"nominal": {"si": 0.15}}}]}],
        "supplies": [{"total": True, "most": {"si": 100}, "pieces": [{"term": "ORB"}]}],
        "routes": [
            {"pieces": [{"term": "ORB"}], "from": {"term": blank}, "to": {"term": "FIELD"}, "moved_by": {"term": "FIELD STAFF"}, "trace": {"rows": ["route.staff-return"], "labels": ["returned by staff"]}},
            {"pieces": [{"term": "ORB"}], "from": {"term": "FIELD"}, "to": {"term": "BIN"}, "moved_by": {"term": "ROBOT"}, "trace": {"rows": ["route.robot-bank"], "labels": ["ORB pushed into BIN"]}},
            {"pieces": [{"term": "ORB"}], "from": {"term": "FIELD"}, "to": {"term": blank}, "through": [{"term": "GOAL BOX"}], "moved_by": {"term": "ROBOT"}, "trace": {"rows": ["route.goal-exit"]}},
        ],
    },
    "scoring": {
        "awards": [
            {"term": "ORB in GOAL BOX", "value": {"q": "Points", "si": 1}, "pieces": [{"term": "ORB"}], "targets": [{"term": blank}], "periods": ["teleop"], "achievement": {"kind": "EVENT", "term": "ORB in GOAL BOX"}, "trace": {"rows": ["award.phase-a"]}},
            {"term": "ORB in GOAL BOX", "value": {"q": "Points", "si": 1}, "pieces": [{"term": "ORB"}], "targets": [{"term": blank}], "periods": ["teleop"], "achievement": {"kind": "EVENT", "term": "ORB in GOAL BOX"}, "trace": {"rows": ["award.phase-b"]}},
            {"term": "CLIMB L1", "value": {"q": "Points", "si": 15}, "pieces": [], "targets": [], "periods": ["auto"], "achievement": {"kind": "STATE", "actor": "ROBOT", "term": "CLIMB L1"}, "trace": {"rows": ["award.climb-auto"]}},
        ],
    },
}
fake_field = SimpleNamespace(items=[
    SimpleNamespace(of="thing.guardrail", pieces=[SimpleNamespace(band=(0.0, 0.525))]),
    SimpleNamespace(of="thing.apriltag-arch", pieces=[SimpleNamespace(band=(0.55, 0.70))]),
    SimpleNamespace(of="thing.overhead-bridge", pieces=[SimpleNamespace(band=(0.62, 0.78))]),
])
cat = extract_motions_catalog(doc, season_id="synth-blank-filter", field=fake_field)
raw = json.dumps(cat)
assert "not_stated" not in raw and "not-stated" not in raw, raw
ids = [m["id"] for m in cat["motions"]]
scoring = [m for m in cat["motions"] if m["kind"] == "scoring"]
assert len(scoring) == 1, scoring
assert scoring[0]["targetKey"] == "goal-box", scoring[0]
assert set(scoring[0]["ruleCitations"]) == {"award.phase-a", "award.phase-b"}, scoring[0]
endgame = [m for m in cat["motions"] if m["kind"] == "endgame"]
assert len(endgame) == 1 and endgame[0]["period"] == "auto" and "auto" in endgame[0]["windowNote"].lower(), endgame[0]
feeds = [m for m in cat["motions"] if m["kind"] == "feed_route"]
assert len(feeds) == 1 and feeds[0]["title"].startswith("Robot banking / transfer: FIELD -> BIN"), feeds
trav_keys = {m["targetKey"] for m in cat["motions"] if m["kind"] == "traversal"}
assert "under-arch" in trav_keys and "ramp" in trav_keys and "overhead-bridge" in trav_keys, trav_keys
assert "bumper-zone" not in trav_keys and "guardrail" not in trav_keys and "apriltag-arch" not in trav_keys, trav_keys
assert isinstance(cat.get("fieldSketch"), dict) and "bounds" in cat["fieldSketch"], cat.get("fieldSketch")
assert all(isinstance(m.get("roughCut"), dict) and m["roughCut"].get("mode") in ("piece-cycle", "climb", "traversal") for m in cat["motions"]), cat["motions"]
print("BLANK_FILTER_OK")
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8'});
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /BLANK_FILTER_OK/);
});

test('kickoff_motions.py pack_rough_cut_traces emits zero-phase ROUGH-BOT traces and manifest for real-field viewer', () => {
  // Catches regressions in --pack-rough-cuts trace schema, ROUGH-BOT roughBoxOnly spec, or replayRunId stamping.
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'agent-frc-rough-pack-'));
  try {
    const pyCode = `
import gzip, json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from kickoff_motions import extract_motions_catalog, pack_rough_cut_traces

doc = {
    "clock": {"robots_per_alliance": {"si": 3}, "match_end": {"si": 150}, "phases": [], "windows": []},
    "limits": {"mass": [], "envelope": []},
    "field": {
        "things": [{"term": "GOAL", "kind": "FIXED_STRUCTURE", "trace": {"rows": ["thing.goal"]}}],
        "zones": [{"term": "UNDER ARCH", "top": {"si": 0.60}, "trace": {"rows": ["zone.under-arch"]}}],
    },
    "supply": {
        "pieces": [{"term": "ORB", "shape": "BALL", "sizes": [{"measure": "DIAMETER", "value": {"nominal": {"si": 0.15}}}]}],
        "supplies": [],
        "routes": [],
    },
    "scoring": {
        "awards": [
            {"term": "ORB in GOAL", "value": {"q": "Points", "si": 2}, "pieces": [{"term": "ORB"}], "targets": [{"term": "GOAL"}], "periods": ["teleop"], "achievement": {"kind": "EVENT", "term": "ORB in GOAL"}, "trace": {"rows": ["award.orb-goal"]}},
            {"term": "CLIMB L1", "value": {"q": "Points", "si": 10}, "pieces": [], "targets": [], "periods": ["endgame"], "achievement": {"kind": "STATE", "actor": "ROBOT", "term": "CLIMB L1"}, "trace": {"rows": ["award.climb"]}},
        ],
    },
}
cat = extract_motions_catalog(doc, season_id="synth-pack")
out_dir = Path(${JSON.stringify(tmpDir)})
(out_dir / f"cp1-{cat['motions'][0]['id']}.trace.json").write_text("{}", encoding="utf-8")
res = pack_rough_cut_traces(cat, season_ref="synth-pack", out_dir=out_dir, hydrate_field=False)
assert res["runCount"] == len(cat["motions"]) >= 3, res
assert (out_dir / "index.html").is_file() and (out_dir / "replay.js").is_file()
manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
assert manifest["schema"] == "agent-frc/concept-replay-manifest@1"
assert len(manifest["runs"]) == res["runCount"]
for m in cat["motions"]:
    assert m.get("replayRunId") == f"cp1-{m['id']}", m
    gz_path = out_dir / f"cp1-{m['id']}.trace.json.gz"
    assert gz_path.is_file(), gz_path
    assert not (out_dir / f"cp1-{m['id']}.trace.json").exists(), f"stale uncompressed trace left for {m['id']}"
    raw_gz = gz_path.read_bytes()
    assert raw_gz[:2] == b"\\x1f\\x8b"
    tr = json.loads(gzip.decompress(raw_gz).decode("utf-8"))
    assert tr["phases"] == [], tr["phases"]
    assert tr["robotSpecs"]["ROUGH-BOT"]["roughBoxOnly"] is True
    assert len(tr["frames"]) > 20
    if m["kind"] == "scoring":
        assert len(tr["frames"][0]["centersM"]) == 1
print("ROUGH_PACK_OK")
`;
    const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8'});
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /ROUGH_PACK_OK/);
  } finally {
    rmSync(tmpDir, {recursive: true, force: true});
  }
});

test('kickoff_motions.py decomposes walled-field circuits, ignores outer carpet, splits corridor vs ramp, and loops seamlessly', () => {
  // Catches playable bounds leaking into outer carpet, missing low-ceiling vs over-ramp split, obstacle clipping, missing ramp Z lift, or non-looping frames[0]!=frames[-1].
  const pyCode = `
import math, sys
from types import SimpleNamespace
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from kickoff_motions import extract_motions_catalog, _synthesize_rough_cut_trace, _build_sketch_viewer_meshes

def rect(x0, x1, y0, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]

doc = {
    "identity": {"season": "synth-walled-circuits"},
    "clock": {"robots_per_alliance": {"si": 3}, "match_end": {"si": 150}, "phases": [], "windows": []},
    "limits": {
        "mass": [],
        "envelope": [
            {"measure": "HEIGHT", "stage": "IN_PLAY", "limits": [{"most": {"si": 0.90}}]},
        ],
    },
    "field": {
        "size": {"depth": [{"value": {"nominal": {"si": 16.0}}}]},
        "things": [
            {"term": "GOAL BOX", "kind": "FIXED_STRUCTURE", "trace": {"rows": ["thing.goal-box"]}},
            {"term": "UNDER ARCH", "kind": "FIXED_STRUCTURE", "trace": {"rows": ["thing.under-arch"]}},
            {"term": "LOW RIDGE", "kind": "FIXED_STRUCTURE", "trace": {"rows": ["thing.low-ridge"]}},
            {"term": "MID WALL", "kind": "FIXED_STRUCTURE", "trace": {"rows": ["thing.mid-wall"]}},
            {"term": "PERCH POST", "kind": "FIXED_STRUCTURE", "trace": {"rows": ["thing.perch-post"]}},
        ],
        "zones": [
            {"term": "UNDER ARCH", "top": {"si": 0.56}, "trace": {"rows": ["zone.under-arch"]}},
        ],
    },
    "supply": {
        "pieces": [{"term": "ORB", "shape": "BALL", "sizes": [{"measure": "DIAMETER", "value": {"nominal": {"si": 0.15}}}]}],
        "supplies": [
            {"total": True, "most": {"si": 80}, "pieces": [{"term": "ORB"}]},
            {"at": {"term": "MIDFIELD STAGING"}, "most": {"si": 40}, "pieces": [{"term": "ORB"}]},
            {"at": {"term": "ALLIANCE BIN"}, "most": {"si": 24}, "pieces": [{"term": "ORB"}]},
        ],
        "routes": [],
    },
    "scoring": {
        "awards": [
            {"term": "ORB in GOAL BOX", "value": {"q": "Points", "si": 2}, "pieces": [{"term": "ORB"}], "targets": [{"term": "GOAL BOX"}], "periods": ["teleop"], "achievement": {"kind": "EVENT", "term": "ORB in GOAL BOX"}, "trace": {"rows": ["award.orb-goal"]}},
            {"term": "PERCH CLIMB", "value": {"q": "Points", "si": 10}, "pieces": [], "targets": [{"term": "PERCH POST"}], "periods": ["endgame"], "achievement": {"kind": "STATE", "actor": "ROBOT", "term": "PERCH CLIMB"}, "trace": {"rows": ["award.perch"]}},
        ],
    },
}

# Outer carpet extends to +/-11.28 m and MUST be ignored in favor of zone.field-space [-8, 8] x [-4, 4]
field = SimpleNamespace(items=[
    SimpleNamespace(of="thing.carpet", alliance="NEUTRAL", pieces=[SimpleNamespace(plan=rect(-11.28, 11.28, -5.5, 5.5), band=(0.0, 0.01))]),
    SimpleNamespace(of="zone.field-space", alliance="NEUTRAL", pieces=[SimpleNamespace(plan=rect(-8.0, 8.0, -4.0, 4.0), band=(0.0, 3.0))]),
    SimpleNamespace(of="zone.alliance-zone", alliance="BLUE", pieces=[SimpleNamespace(plan=rect(2.0, 8.0, -4.0, 4.0), band=(0.0, 3.0))]),
    SimpleNamespace(of="zone.midfield-staging", alliance="NEUTRAL", pieces=[SimpleNamespace(plan=rect(-3.0, -1.5, -1.0, 1.0), band=(0.0, 0.2))]),
    SimpleNamespace(of="zone.alliance-bin", alliance="BLUE", pieces=[SimpleNamespace(plan=rect(6.2, 7.2, -3.2, -2.2), band=(0.0, 0.2))]),
    SimpleNamespace(of="thing.goal-box", alliance="BLUE", pieces=[SimpleNamespace(plan=rect(4.2, 5.2, -0.5, 0.5), band=(0.0, 1.5))]),
    # Full-width barrier at x in [1.2, 1.8]: under-arch on +Y, solid mid-wall in center, traversable low-ridge on -Y
    SimpleNamespace(of="thing.under-arch", alliance="BLUE", pieces=[SimpleNamespace(plan=rect(1.2, 1.8, 1.8, 4.0), band=(0.56, 0.72))]),
    SimpleNamespace(of="thing.mid-wall", alliance="BLUE", pieces=[SimpleNamespace(plan=rect(1.2, 1.8, -1.6, 1.8), band=(0.0, 1.5))]),
    SimpleNamespace(of="thing.low-ridge", alliance="BLUE", traversable=True, pieces=[SimpleNamespace(plan=rect(1.2, 1.8, -4.0, -1.6), band=(0.0, 0.16))]),
    SimpleNamespace(of="thing.perch-post", alliance="BLUE", pieces=[SimpleNamespace(plan=rect(6.8, 7.2, 1.8, 2.2), band=(0.0, 1.4))]),
])

cat = extract_motions_catalog(doc, season_id="synth-walled-circuits", field=field)
b = cat["fieldSketch"]["bounds"]
assert b["xMin"] == -8.0 and b["xMax"] == 8.0 and b["yMin"] == -4.0 and b["yMax"] == 4.0, f"carpet leaked into bounds: {b}"

scoring = [m for m in cat["motions"] if m["kind"] == "scoring"]
midfield_circuits = [m for m in scoring if "midfield" in m["id"]]
local_circuits = [m for m in scoring if "alliance-bin" in m["id"]]
assert len(midfield_circuits) == 2, f"expected 2 midfield circuits (low-ceiling + over-ramp), got {midfield_circuits}"
assert len(local_circuits) == 1, f"expected 1 local open-floor circuit, got {local_circuits}"

low_c = [m for m in midfield_circuits if m.get("clearanceHeightM") is not None]
ramp_c = [m for m in midfield_circuits if m.get("clearanceHeightM") is None]
assert len(low_c) == 1 and abs(low_c[0]["clearanceHeightM"] - 0.56) < 1e-3, low_c
assert len(ramp_c) == 1, ramp_c

# Standalone traversal cards exercised by circuits must be suppressed
travs = [m for m in cat["motions"] if m["kind"] == "traversal"]
assert len(travs) == 0, f"exercised traversals should be suppressed: {travs}"

meshes = _build_sketch_viewer_meshes(cat["fieldSketch"])
ramp_max_z = 0.0
for m in scoring:
    assert m.get("isCircuit") is True and m.get("circuitDistanceM", 0) > 2.0, m
    tr = _synthesize_rough_cut_trace(m, meshes)
    frames = tr["frames"]
    assert frames[0]["robotPoses"]["ROUGH-BOT"] == frames[-1]["robotPoses"]["ROUGH-BOT"], f"non-looping pose for {m['id']}"
    assert frames[0]["centersM"] == frames[-1]["centersM"], f"non-looping piece for {m['id']}"
    for fr in frames:
        bx, by, bz = fr["robotPoses"]["ROUGH-BOT"][:3]
        assert -8.0 + 0.34 <= bx <= 8.0 - 0.34 and -4.0 + 0.34 <= by <= 4.0 - 0.34, f"out of playable bounds: {(bx, by)}"
        # Must stay safely clear of mid-wall [1.2, 1.8] x [-1.6, 1.8] and goal-box [4.2, 5.2] x [-0.5, 0.5]
        dx_w = max(1.2 - bx, 0.0, bx - 1.8)
        dy_w = max(-1.6 - by, 0.0, by - 1.8)
        assert math.hypot(dx_w, dy_w) >= 0.34, f"clipped mid-wall at {(bx, by)}"
        dx_g = max(4.2 - bx, 0.0, bx - 5.2)
        dy_g = max(-0.5 - by, 0.0, by - 0.5)
        assert math.hypot(dx_g, dy_g) >= 0.34, f"clipped goal-box at {(bx, by)}"
        if m is ramp_c[0]:
            ramp_max_z = max(ramp_max_z, bz)

assert ramp_max_z > 0.10, f"expected ramp crossing to lift z > 0.10, got {ramp_max_z}"

# Verify climb docks clear of perch-post [6.8, 7.2] x [1.8, 2.2]
climbs = [m for m in cat["motions"] if m["kind"] == "endgame"]
assert len(climbs) == 1
dk = climbs[0]["roughCut"]["dock"]["xyz"]
dx_p = max(6.8 - dk[0], 0.0, dk[0] - 7.2)
dy_p = max(1.8 - dk[1], 0.0, dk[1] - 2.2)
assert math.hypot(dx_p, dy_p) >= 0.34, f"climb dock clipped perch-post: {dk}"
print("WALLED_CIRCUITS_OK")
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8'});
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /WALLED_CIRCUITS_OK/);
});

test('writeMotionNarratives persists routineCombinations via JS API and --combinations CLI flag', () => {
  // Catches dropped routineCombinations or broken --combinations / --input aliases in kickoff-checkpoints.mjs.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-frc-cp2-combos-'));
  try {
    const kdir = path.join(dir, 'kickoff');
    mkdirSync(kdir, {recursive: true});
    const catPath = path.join(kdir, 'motions-catalog.json');
    writeFileSync(catPath, JSON.stringify(makeSyntheticCatalog(), null, 2) + '\n', 'utf8');
    const cp1 = writeMotionScope({
      outPath: path.join(kdir, 'motion-scope.json'),
      catalogFile: catPath,
      actorKind: 'students',
      who: 'Strategy Subteam',
      rationale: 'Analyze high-goal scoring.',
      decisions: [{motionId: 'score-high-goal-teleop', disposition: 'analyze', reason: 'Primary scorer'}],
    });
    const speedCurve = analyzeMotionCurve({
      id: 'drive-speed',
      pointer: '/drive/topSpeed/value',
      label: 'Drive top speed',
      unit: 'm/s',
      betterDirection: 'higher',
      points: [
        {value: 3.0, meanPts: 30, sePts: 1.0, dominantBucket: 'travel', dominantShare: 0.6},
        {value: 4.5, meanPts: 50, sePts: 1.0, dominantBucket: 'intake', dominantShare: 0.45},
      ],
    });
    const studiesFile = path.join(kdir, 'studies.json');
    writeFileSync(studiesFile, JSON.stringify([{
      motionId: 'score-high-goal-teleop',
      title: 'High-goal speed sweep',
      evidenceFiles: [],
      curves: [speedCurve],
      narrative: {
        summary: 'Levels out around 4.5 m/s.',
        diminishingReturns: [{curveId: 'drive-speed', pointer: '/drive/topSpeed/value', thresholdValue: 4.5, unit: 'm/s', takeaway: 'Speed saturates.'}],
        archetypeImplications: 'Target 4.5 m/s.',
      },
    }], null, 2) + '\n', 'utf8');
    const combosFile = path.join(kdir, 'combos.json');
    writeFileSync(combosFile, JSON.stringify([{
      id: 'combo-a',
      title: 'Alpha Burst + Climb',
      routineSchedule: {auto: 'Bin', openWindow: 'High goal', closedWindow: 'Bank', endgame: 'Perch'},
      totalSoloPts: 120,
      cyclePts: 100,
      endgamePts: 20,
      bankedCount: 6,
      ferryCount: 4,
      timeBuckets: {travelEmptyS: 20, travelLoadedS: 20, acquireS: 40, deliverS: 30, windowWaitS: 2, endgameS: 10, idleOrDisabledS: 38},
      bottleneckHint: 'Acquisition bound',
      replayRunId: 'cp2-combo-a',
    }], null, 2) + '\n', 'utf8');
    const outNar = path.join(kdir, 'motion-narratives.json');
    const cli = spawnSync(process.execPath, [
      path.join(REPO_ROOT, 'scripts', 'kickoff-checkpoints.mjs'),
      'narratives',
      '--motion-scope', cp1.outPath,
      '--input', studiesFile,
      '--combinations', combosFile,
      '--out', outNar,
    ], {encoding: 'utf8'});
    assert.equal(cli.status, 0, cli.stderr);
    const nar = JSON.parse(readFileSync(outNar, 'utf8'));
    assert.equal(nar.routineCombinations.length, 1);
    assert.equal(nar.routineCombinations[0].id, 'combo-a');
    assert.equal(nar.routineCombinations[0].bankedOrFerriedCount, 10);
    assert.equal(nar.routineCombinations[0].cyclePts, 100);
    assert.equal(nar.routineCombinations[0].endgamePts, 20);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('renderCp3Section uses pr.pressure label in data-param and heading when title/name/id are absent', t => {
  // Catches meta_discover.py pressure slices collapsing to a generic "Pressure scenario" heading and empty data-param.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-frc-cp3-pressure-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const kdir = path.join(dir, 'kickoff');
  mkdirSync(kdir, {recursive: true});
  writeFileSync(path.join(kdir, 'meta-report.json'), JSON.stringify({
    schema: 'agent-frc/meta-discovery-report@1',
    pressures: [
      {
        pressure: 'driver=veteran',
        leaderboard: [{rank: 1, id: 'alpha', name: 'Alpha', meanMargin: 12.5, meanSe: 1.5, settled: true, roleClass: 'meta-staple'}],
      },
      {
        id: 'explicit-id',
        title: 'Explicit Title',
        pressure: 'ignored-pressure',
        leaderboard: [{rank: 1, id: 'beta', name: 'Beta', meanMargin: 4.0, meanSe: 2.0, settled: false, roleClass: 'unsettled'}],
      },
      {
        leaderboard: [],
      },
    ],
  }, null, 2) + '\n', 'utf8');

  const state = loadKickoffCheckpoints({kickoffDir: kdir});
  const html = renderCheckpointSectionsHtml(state, {hasReplays: false});
  assert.match(html, /id="cp3-role-candidates"/);
  assert.match(html, /data-checkpoint="cp3a" data-param="driver=veteran"/);
  assert.match(html, /<h3 style="margin-bottom:6px">driver=veteran<\/h3>/);
  // Control 1: explicit id/title take precedence over pressure.
  assert.match(html, /data-checkpoint="cp3a" data-param="explicit-id"/);
  assert.match(html, /<h3 style="margin-bottom:6px">Explicit Title<\/h3>/);
  // Control 2: when id/name/title/pressure are all absent, falls back to generic heading.
  assert.match(html, /data-checkpoint="cp3a" data-param=""/);
  assert.match(html, /<h3 style="margin-bottom:6px">Pressure scenario<\/h3>/);
});

test('CP2 --tweak materializes concept@1 overrides, normalizes driverTier aliases, and keeps display keys headline-only', t => {
  // Catches CP2 student tweaks staying display-only without materializing concept@1 overrides,
  // failing to normalize legacy driverTier aliases, or leaking headline-only metadata into overrides.
  const root = mkdtempSync(path.join(os.tmpdir(), 'kickoff-cp2-tweak-e2e-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));

  const tree = buildFullCheckpointTree(root, {exploratory: false});
  const botDoc = JSON.parse(readFileSync(tree.botA, 'utf8'));
  const pieceKey = Object.keys(botDoc.storage.capacity)[0];
  const behA = path.join(root, 'behaviors/cycler.json');
  const archetypesInput = path.join(root, 'arch-input.json');
  writeFileSync(archetypesInput, JSON.stringify([
    {
      id: 'arch-cycler',
      name: 'Ranged Disc Cycler',
      roleSummary: 'Fast cycle with ranged scoring.',
      bot: tree.botA,
      behavior: behA,
      driverTier: 'standard',
      headline: {topSpeedMps: 4.5, localZoneOnly: false, climbLevel: 1},
      kneeCitations: [{motionId: 'score-high-goal-teleop', curveId: 'drive-speed', pointer: '/drive/topSpeed/value', value: 4.5, reason: 'Speed knee'}],
    },
  ], null, 2) + '\n', 'utf8');

  const outCp2 = path.join(tree.kdir, 'archetype-approval.json');
  const cli = spawnSync(process.execPath, [
    path.join(REPO_ROOT, 'scripts', 'kickoff-checkpoints.mjs'),
    'archetypes',
    '--motion-scope', tree.cp1.outPath,
    '--motion-narratives', tree.nar.outPath,
    '--input', archetypesInput,
    '--actor-kind', 'students',
    '--who', 'Strategy Subteam',
    '--rationale', 'Calibrate speed, capacity, intake, driverTier, and display metadata.',
    '--tweak', 'arch-cycler:topSpeedMps=4.9',
    '--tweak', 'arch-cycler:massMinKg=45',
    '--tweak', `arch-cycler:${pieceKey}Capacity=12`,
    '--tweak', 'arch-cycler:intakeSecondsPerPiece=0.35',
    '--tweak', 'arch-cycler:driverTier=experienced',
    '--tweak', 'arch-cycler:localZoneOnly=true',
    '--tweak', 'arch-cycler:climbLevel=3',
    '--tweak', 'arch-cycler:bankPort=true',
    '--tweak', 'arch-cycler:turretDeg=180',
    '--out', outCp2,
  ], {encoding: 'utf8'});
  assert.equal(cli.status, 0, cli.stderr);

  const cp2Doc = JSON.parse(readFileSync(outCp2, 'utf8'));
  const arch = cp2Doc.archetypes[0];
  assert.equal(arch.driverTier, 'elite');
  assert.ok(arch.overrides && typeof arch.overrides === 'object', 'expected materialized overrides object');
  assert.ok(Number.isFinite(arch.overrides['drive.topSpeed']), 'drive.topSpeed must be materialized');
  assert.ok(Number.isFinite(arch.overrides['mass.min']), 'mass.min must be materialized');
  assert.equal(arch.overrides[`storage.capacity.${pieceKey}`], 12);
  assert.equal(arch.overrides['inputs.0.secondsPerPiece'], 0.35);
  // Display-only keys remain in headline and must never leak into concept@1 overrides.
  assert.equal(arch.headline.localZoneOnly, true);
  assert.equal(arch.headline.climbLevel, 3);
  assert.equal(arch.headline.bankPort, true);
  assert.equal(arch.headline.turretDeg, 180);
  for (const key of ['localZoneOnly', 'climbLevel', 'bankPort', 'turretDeg', 'driverTier']) {
    assert.equal(Object.hasOwn(arch.overrides, key), false, `${key} must stay out of overrides`);
  }

  // Verify novice and standard aliases normalize deterministically (without stale studentTweaks overriding them).
  const cp2Nov = writeArchetypeApproval({
    outPath: path.join(tree.kdir, 'arch-nov.json'),
    motionScopeFile: tree.cp1.outPath,
    motionNarrativesFile: tree.nar.outPath,
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Verify novice alias.',
    archetypes: [{...arch, driverTier: 'novice', overrides: undefined, studentTweaks: undefined}],
    tweaks: [],
  });
  assert.equal(cp2Nov.document.archetypes[0].driverTier, 'rookie');
  const cp2Std = writeArchetypeApproval({
    outPath: path.join(tree.kdir, 'arch-std.json'),
    motionScopeFile: tree.cp1.outPath,
    motionNarrativesFile: tree.nar.outPath,
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Verify standard alias.',
    archetypes: [{...arch, driverTier: 'standard', overrides: undefined, studentTweaks: undefined}],
    tweaks: ['arch-cycler:topSpeedMps=4.7'],
  });
  assert.equal(cp2Std.document.archetypes[0].driverTier, 'veteran');

  // Regression check: reverting a numeric tweak (4.6 -> 5.0 -> 4.6) and driverTier (elite -> rookie -> elite)
  // keeps the LAST occurrence so materialized overrides and driverTier match headline.
  const cp2Revert = writeArchetypeApproval({
    outPath: path.join(tree.kdir, 'arch-revert.json'),
    motionScopeFile: tree.cp1.outPath,
    motionNarrativesFile: tree.nar.outPath,
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Revert speed and driverTier tweaks.',
    archetypes: [{...arch, driverTier: 'elite', overrides: undefined, studentTweaks: undefined}],
    tweaks: [
      'arch-cycler:topSpeedMps=4.6',
      'arch-cycler:topSpeedMps=5.0',
      'arch-cycler:topSpeedMps=4.6',
      'arch-cycler:driverTier=elite',
      'arch-cycler:driverTier=rookie',
      'arch-cycler:driverTier=elite',
    ],
  });
  const revArch = cp2Revert.document.archetypes[0];
  assert.equal(revArch.headline.topSpeedMps, 4.6);
  assert.equal(revArch.driverTier, 'elite');
  const cp2Revert46 = writeArchetypeApproval({
    outPath: path.join(tree.kdir, 'arch-revert-46.json'),
    motionScopeFile: tree.cp1.outPath,
    motionNarrativesFile: tree.nar.outPath,
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Baseline 4.6 check.',
    archetypes: [{...arch, driverTier: 'elite', overrides: undefined, studentTweaks: undefined}],
    tweaks: ['arch-cycler:topSpeedMps=4.6'],
  });
  assert.equal(revArch.overrides['drive.topSpeed'], cp2Revert46.document.archetypes[0].overrides['drive.topSpeed']);

  // Negative control: malformed tweak syntax or unknown archetype fails with non-zero exit.
  const badTweak = spawnSync(process.execPath, [
    path.join(REPO_ROOT, 'scripts', 'kickoff-checkpoints.mjs'),
    'archetypes',
    '--motion-scope', tree.cp1.outPath,
    '--motion-narratives', tree.nar.outPath,
    '--input', archetypesInput,
    '--actor-kind', 'students',
    '--who', 'Strategy Subteam',
    '--rationale', 'Should fail.',
    '--tweak', 'arch-cycler-missing-colon-and-eq',
    '--out', path.join(tree.kdir, 'arch-bad.json'),
  ], {encoding: 'utf8'});
  assert.notEqual(badTweak.status, 0, 'malformed --tweak must fail');
});

test('meta_discover.py enforces CP2 coverage, preserves exported ecosystems, and meta-discover.mjs forwards --archetypes', t => {
  // Catches meta:discover silently ignoring CP2 archetypes/overrides, allowing unmatched non-baseline slots
  // under strict checkpoints, dropping metadata during ecosystem export, or failing to forward --archetypes.
  const root = mkdtempSync(path.join(os.tmpdir(), 'kickoff-meta-prop-e2e-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));

  const tree = buildFullCheckpointTree(root, {exploratory: false});
  // Update CP2 with driverTier tweak and concept@1 overrides
  writeArchetypeApproval({
    outPath: tree.cp2.outPath,
    motionScopeFile: tree.cp1.outPath,
    motionNarrativesFile: tree.nar.outPath,
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Approve cycler with overrides and experienced driver.',
    archetypes: tree.cp2.document.archetypes,
    tweaks: ['arch-cycler:topSpeedMps=4.8', 'arch-cycler:driverTier=experienced'],
  });

  const alDir = path.join(root, 'alliances');
  mkdirSync(alDir, {recursive: true});
  const matchedAlPath = path.join(alDir, 'matched.json');
  const unmatchedAlPath = path.join(alDir, 'unmatched.json');
  const mixedBaselinePath = path.join(alDir, 'mixed-baseline.json');
  const behOther = path.join(root, 'behaviors/other.json');
  writeFileSync(behOther, JSON.stringify({schema: 'agent-frc/role-policy@1', behaviors: [{module: 'idle'}]}, null, 2) + '\n', 'utf8');

  writeFileSync(matchedAlPath, JSON.stringify({
    schema: 'agent-frc/concept-alliance@1',
    id: 'matched-al',
    name: 'Matched Alliance',
    members: [
      {slot: 1, archetype: 'arch-cycler', overrides: {'inputs.0.secondsPerPiece': 0.28}},
      {slot: 2, bot: '../concepts/turret.json', behavior: '../behaviors/cycler.json', driver: 'novice'},
      {slot: 3, archetype: 'arch-cycler', driver: 'standard'},
    ],
  }, null, 2) + '\n', 'utf8');

  writeFileSync(unmatchedAlPath, JSON.stringify({
    schema: 'agent-frc/concept-alliance@1',
    id: 'unmatched-al',
    name: 'Unmatched Alliance',
    members: [
      {slot: 1, bot: '../concepts/placer.json', behavior: '../behaviors/other.json', driver: 'standard'},
    ],
  }, null, 2) + '\n', 'utf8');

  writeFileSync(mixedBaselinePath, JSON.stringify({
    schema: 'agent-frc/concept-alliance@1',
    id: 'mixed-baseline-al',
    name: 'Baseline Control Alliance',
    members: [
      {slot: 1, archetype: 'arch-cycler'},
      {slot: 2, bot: '../concepts/placer.json', behavior: '../behaviors/other.json', baselineControl: true, driver: 'experienced'},
      {slot: 3, archetype: 'arch-cycler', overrides: {'drive.topSpeed': 5.1}},
    ],
  }, null, 2) + '\n', 'utf8');

  const ecoDir = path.join(root, 'ecosystems');
  const pyCode = `
import json, sys, tempfile
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from meta_discover import resolve_alliances_with_archetypes, _materialize_alliances, export_balanced_ecosystems

cp2 = Path(${JSON.stringify(tree.cp2.outPath)})
p_match = Path(${JSON.stringify(matchedAlPath)})
p_unmatch = Path(${JSON.stringify(unmatchedAlPath)})
p_base = Path(${JSON.stringify(mixedBaselinePath)})
eco_dir = Path(${JSON.stringify(ecoDir)})

load = lambda p: (json.loads(p.read_text(encoding="utf-8"))["id"], p, json.loads(p.read_text(encoding="utf-8")))

# Negative control: unmatched non-baseline slot MUST raise under require_checkpoints=True, exploratory=False.
try:
    resolve_alliances_with_archetypes([load(p_match), load(p_unmatch)], cp2, require_checkpoints=True, exploratory=False)
    raise AssertionError("expected ValueError for unmatched non-baseline slot")
except ValueError as exc:
    assert "unmatched alliance slot" in str(exc), str(exc)

# Exploratory mode downgrades unmatched slots to warnings instead of raising.
_, cov_exp, warns_exp = resolve_alliances_with_archetypes([load(p_match), load(p_unmatch)], cp2, require_checkpoints=True, exploratory=True)
assert cov_exp["unmatchedSlots"] and warns_exp, (cov_exp, warns_exp)

# Passing case: CP2 archetype + intentional baselineControl: true.
resolved, cov_ok, warns_ok = resolve_alliances_with_archetypes(
    [load(p_match), load(p_base)], cp2, require_checkpoints=True, exploratory=False
)
assert not warns_ok and not cov_ok["unmatchedSlots"], (cov_ok, warns_ok)
assert cov_ok["approvedArchetypeSlots"] == 5 and cov_ok["baselineControlSlots"] == 1, cov_ok

by_id = {aid: (p, doc) for aid, p, doc in resolved}
m1 = by_id["matched-al"][1]["members"][0]
m2 = by_id["matched-al"][1]["members"][1]
b2 = by_id["mixed-baseline-al"][1]["members"][1]
b3 = by_id["mixed-baseline-al"][1]["members"][2]
assert m1["archetypeId"] == "arch-cycler" and m1["overrides"]["inputs.0.secondsPerPiece"] == 0.28 and "drive.topSpeed" in m1["overrides"], m1
# CP2 driverTier=experienced tweak normalizes to elite on slots without explicit override/with driverTier tweak.
assert m1["driver"] == "elite" and m2["driver"] == "elite", (m1, m2)
assert b2["baselineControl"] is True and b2["driver"] == "experienced", b2
assert b3["overrides"]["drive.topSpeed"] == 5.1, b3

# Materialize writes absolute POSIX paths and normalized driver tiers.
with tempfile.TemporaryDirectory() as td:
    mat_paths = _materialize_alliances(resolved, Path(td))
    mat_doc = json.loads(mat_paths["mixed-baseline-al"].read_text(encoding="utf-8"))
    assert Path(mat_doc["members"][0]["bot"]).is_absolute() and "\\\\" not in mat_doc["members"][0]["bot"]
    assert Path(mat_doc["members"][0]["behavior"]).is_absolute()
    assert mat_doc["members"][1]["driver"] == "elite", mat_doc["members"][1]

# Export balanced ecosystems and verify preserved metadata + rookie_partners driver override.
written = export_balanced_ecosystems(
    eco_dir,
    {"championId": "mixed-baseline-al", "topCounterId": "matched-al"},
    by_id,
)
assert set(written) == {"emergent-champion-mirror.json", "emergent-best-counter.json", "quals-rookie-pressure.json"}, written
champ = json.loads((eco_dir / "emergent-champion-mirror.json").read_text(encoding="utf-8"))
assert champ["slots"]["B2"]["baselineControl"] is True and champ["slots"]["B2"]["driver"] == "elite", champ["slots"]["B2"]
assert champ["slots"]["B3"]["archetypeId"] == "arch-cycler" and champ["slots"]["B3"]["overrides"]["drive.topSpeed"] == 5.1, champ["slots"]["B3"]
assert champ["slots"]["R3"]["archetypeId"] == "arch-cycler" and "drive.topSpeed" in champ["slots"]["R3"]["overrides"], champ["slots"]["R3"]

quals = json.loads((eco_dir / "quals-rookie-pressure.json").read_text(encoding="utf-8"))
assert quals["slots"]["B2"]["driver"] == "erratic" and quals["slots"]["B2"]["baselineControl"] is True, quals["slots"]["B2"]
assert quals["slots"]["B3"]["driver"] == "rookie" and quals["slots"]["B3"]["overrides"]["drive.topSpeed"] == 5.1, quals["slots"]["B3"]
assert quals["slots"]["R1"]["driver"] == "rookie" and quals["slots"]["R1"]["overrides"]["inputs.0.secondsPerPiece"] == 0.28, quals["slots"]["R1"]
print("META_PROP_OK")
`;
  const pyRes = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8'});
  assert.equal(pyRes.status, 0, pyRes.stderr);
  assert.match(pyRes.stdout, /META_PROP_OK/);

  // Verify meta-discover.mjs forwards --archetypes when kickoff/archetype-approval.json exists.
  const scenarioPath = path.join(root, 'scenario.json');
  writeFileSync(scenarioPath, JSON.stringify({id: 'synth'}), 'utf8');
  const stubDir = path.join(root, 'py-stub-meta');
  mkdirSync(stubDir, {recursive: true});
  writeFileSync(
    path.join(stubDir, 'sitecustomize.py'),
    'import json, os, sys\n' +
      'if sys.argv and sys.argv[0].endswith("meta_discover.py"):\n' +
      '    print(json.dumps(sys.argv[1:]), flush=True)\n' +
      '    os._exit(0)\n',
    'utf8',
  );
  const stubEnv = {...process.env, PYTHONPATH: stubDir};
  const autoArgsRes = runMetaDiscover(['--scenario', scenarioPath, '--require-checkpoints'], {python: PYTHON, env: stubEnv});
  assert.equal(autoArgsRes.status, 0, autoArgsRes.stderr);
  const argv = JSON.parse(autoArgsRes.stdout.trim());
  const archIdx = argv.indexOf('--archetypes');
  assert.ok(archIdx >= 0, `expected --archetypes in forwarded args: ${JSON.stringify(argv)}`);
  assert.equal(path.resolve(argv[archIdx + 1]), path.resolve(tree.cp2.outPath));
  assert.equal(argv[argv.indexOf('--checkpoint-status') + 1], 'approved');
  // Negative control: explicit --archetypes must not be duplicated.
  const dupRes = runMetaDiscover(['--scenario', scenarioPath, '--archetypes', tree.cp2.outPath], {python: PYTHON, env: stubEnv});
  assert.equal(dupRes.status, 0, dupRes.stderr);
  const dupArgv = JSON.parse(dupRes.stdout.trim());
  assert.equal(dupArgv.filter(a => a === '--archetypes').length, 1);
});

test('concept_rehearsal.py applies slot-level overrides before CLI set_overrides and resolves driver aliases', t => {
  // Catches concept_rehearsal.py ignoring al_slot/eco overrides, letting slot overrides overwrite CLI --set,
  // or failing to normalize novice/standard/experienced driver aliases.
  const root = mkdtempSync(path.join(os.tmpdir(), 'kickoff-rehearsal-prop-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));

  const botFile = path.join(root, 'bot.json');
  const behFile = path.join(root, 'beh.json');
  writeFileSync(botFile, readFileSync(path.join(REPO_ROOT, 'examples/concept-bots/turret-shooter.json')));
  writeFileSync(behFile, JSON.stringify({schema: 'agent-frc/role-policy@1', behaviors: []}, null, 2) + '\n', 'utf8');

  const ecoFile = path.join(root, 'eco.json');
  writeFileSync(ecoFile, JSON.stringify({
    schema: 'agent-frc/concept-ecosystem@1',
    id: 'eco-test',
    driver: 'standard',
    slots: {
      B1: {bot: 'bot.json', behavior: 'beh.json', overrides: {'drive.topSpeed': 3.3, 'inputs.0.secondsPerPiece': 0.55}},
      B2: {bot: 'bot.json', behavior: 'beh.json', driver: 'novice', overrides: {'drive.topSpeed': 3.1}},
    },
  }, null, 2) + '\n', 'utf8');

  const alFile = path.join(root, 'al.json');
  writeFileSync(alFile, JSON.stringify({
    schema: 'agent-frc/concept-alliance@1',
    id: 'al-test',
    members: [
      {slot: 1, bot: 'bot.json', behavior: 'beh.json', driver: 'experienced', overrides: {'drive.topSpeed': 4.4}},
      {slot: 2, bot: 'bot.json', behavior: 'beh.json', driver: 'novice', overrides: {'drive.topSpeed': 3.6}},
    ],
  }, null, 2) + '\n', 'utf8');

  const graphFile = path.join(root, 'graph.json');
  writeFileSync(graphFile, JSON.stringify({nodes: [{id: 'a', xy: [0, 0]}], edges: []}, null, 2) + '\n', 'utf8');

  const scenFile = path.join(root, 'scenario.json');
  writeFileSync(scenFile, JSON.stringify({
    id: 'rehearsal-prop-synth',
    season: 'synth-season',
    corridorGraph: 'graph.json',
    robots: [
      {id: 'B1', alliance: 'BLUE', slot: 1, bot: 'bot.json', behavior: 'beh.json', startXY: [1, 1]},
      {id: 'B2', alliance: 'BLUE', slot: 2, bot: 'bot.json', behavior: 'beh.json', startXY: [2, 1]},
    ],
    stock: [],
    scoringTargets: {},
  }, null, 2) + '\n', 'utf8');

  const pyCode = `
import json, sys, types
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})

captured = {"drivers": [], "specs": [], "runs": []}

# Minimal stub of frc_design_kernel & game_model packages used by _load_scenario_and_run and _resolve_driver.
def _mk(name, is_pkg=False):
    m = types.ModuleType(name)
    if is_pkg:
        m.__path__ = []
    sys.modules[name] = m
    return m

_mk("frc_design_kernel", True)
_mk("frc_design_kernel.trials", True)
dp = _mk("frc_design_kernel.trials.driver_profile")
def load_driver_profile(spec):
    captured["drivers"].append(spec)
    return {"profile": spec}
dp.load_driver_profile = load_driver_profile

rai = _mk("frc_design_kernel.trials.role_ai")
rai.MODULE_CAPABILITIES = {}
rai.load_role_policy = lambda raw, **kw: raw

cn = _mk("frc_design_kernel.trials.corridor_nav")
cn.load_corridor_graph = lambda raw: raw

ce = _mk("frc_design_kernel.trials.concept_endgame")
ce.discover_endgame_targets = lambda *a, **kw: []

cgeo = _mk("frc_design_kernel.trials.concept_geometry")
cgeo.extract_season_supplies = lambda *a, **kw: {}

chr_mod = _mk("frc_design_kernel.trials.concept_human_routes")
chr_mod.BankingTargetSpec = lambda **kw: kw
chr_mod.extract_season_human_routes = lambda *a, **kw: []

ck = _mk("frc_design_kernel.trials.concept_kinematic")
def _fake_run_kin(*a, **kw):
    return {"summary": {"blueMatchPoints": 0, "redMatchPoints": 0, "timeBuckets": {}}, "frames": []}
ck.run_kinematic_concept_match = _fake_run_kin

cm = _mk("frc_design_kernel.trials.concept_mujoco")
cm.run_mujoco_concept_match = _fake_run_kin

cs = _mk("frc_design_kernel.trials.concept_spec")
class _Bag:
    def __init__(self, **kw):
        self.__dict__.update(kw)
class RobotEntry(_Bag):
    def __init__(self, **kw):
        super().__init__(**kw)
        captured["runs"].append(kw)
cs.ConceptMatchScenario = _Bag
cs.EndgameTargetSpec = _Bag
cs.RateLimits = _Bag
cs.RobotEntry = RobotEntry
cs.ScoringTargetSpec = _Bag
cs.StaffedSupplySpec = _Bag
cs.StockSeed = _Bag

_mk("game_model", True)
gg = _mk("game_model.geometry")
gg.read_geometry = lambda *a, **kw: object()
gg.season_geometry = lambda *a, **kw: object()
gi = _mk("game_model.installed")
gi.load_installed = lambda *a, **kw: object()
gs = _mk("game_model.snapshots")
gs.read_snapshot = lambda *a, **kw: object()

import concept_rehearsal as mod
# Stub SI converter so we inspect exact raw_bot dicts after slot + CLI overrides.
def fake_si(raw_bot, src):
    captured["specs"].append({
        "topSpeed": raw_bot["drive"]["topSpeed"]["value"],
        "intakeS": raw_bot["inputs"][0]["secondsPerPiece"]["value"],
    })
    return types.SimpleNamespace(endgame=types.SimpleNamespace(enabled=False))
mod.concept_bot_to_si_spec = fake_si
mod._remap_policy_for_alliance = lambda pol, *a, **kw: pol
mod._build_robot_specs_and_candidates = lambda *a, **kw: ({}, [])

# 1. Direct _resolve_driver alias checks
assert mod._resolve_driver("novice", Path("."))["profile"] == "rookie"
assert mod._resolve_driver("standard", Path("."))["profile"] == "veteran"
assert mod._resolve_driver("experienced", Path("."))["profile"] == "elite"
# Negative control: unknown non-file driver raises FileNotFoundError
try:
    mod._resolve_driver("nonexistent-driver-tier", Path("."))
    raise AssertionError("expected failure for unknown driver profile")
except (FileNotFoundError, OSError):
    pass

# 2. Full _load_scenario_and_run override precedence:
#    al_slot overrides > eco overrides, and CLI set_overrides > slot overrides!
captured["specs"].clear()
captured["runs"].clear()
mod._load_scenario_and_run(
    Path(${JSON.stringify(scenFile)}),
    "kinematic",
    10.0,
    ["B2:drive.topSpeed=5.9"],
    [],
    1,
    [],
    [],
    Path(${JSON.stringify(ecoFile)}),
    blue_alliance_path=Path(${JSON.stringify(alFile)}),
    save_frames=False,
)
b1_run, b2_run = captured["runs"][0], captured["runs"][1]
b1_spec, b2_spec = captured["specs"][0], captured["specs"][1]
# B1: alliance slot overrides drive.topSpeed=4.4 (no CLI override), driver=experienced -> elite
assert b1_spec["topSpeed"] == 4.4, b1_spec
assert b1_run["driver"]["profile"] == "elite", b1_run["driver"]
# B2: CLI set_override 5.9 beats alliance slot override 3.6, driver=novice -> rookie
assert b2_spec["topSpeed"] == 5.9, b2_spec
assert b2_run["driver"]["profile"] == "rookie", b2_run["driver"]

# 3. Ecosystem-only run verifies eco.overrides & eco driver aliases
captured["specs"].clear()
captured["runs"].clear()
mod._load_scenario_and_run(
    Path(${JSON.stringify(scenFile)}),
    "kinematic",
    10.0,
    ["B1:inputs.0.secondsPerPiece=0.19"],
    [],
    1,
    [],
    [],
    Path(${JSON.stringify(ecoFile)}),
    save_frames=False,
)
e1_run, e2_run = captured["runs"][0], captured["runs"][1]
e1_spec, e2_spec = captured["specs"][0], captured["specs"][1]
assert e1_spec["topSpeed"] == 3.3 and e1_spec["intakeS"] == 0.19, e1_spec
assert e1_run["driver"]["profile"] == "veteran", e1_run["driver"]
assert e2_spec["topSpeed"] == 3.1, e2_spec
assert e2_run["driver"]["profile"] == "rookie", e2_run["driver"]
print("REHEARSAL_PROP_OK")
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8'});
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /REHEARSAL_PROP_OK/);
});

test('concept-tournament.mjs and concept-study-kernel.mjs enforce CP3b behavior pins, CP4 archetype coverage, and resolveRoleOverrides merging', async t => {
  // Catches CP3b behavior/allowedBehaviors mismatch slipping past CP4, 100%-fallback multi-robot peer
  // contexts failing to warn (non-strict) or block (strictArchetypes / --require-checkpoints), and
  // resolveRoleOverrides failing to merge CP2 overrides or leaking swept pointer keys into variants.
  const root = mkdtempSync(path.join(os.tmpdir(), 'kickoff-cp4-prop-e2e-'));
  const origPython = process.env.PYTHON;
  const origPythonPath = process.env.PYTHONPATH;
  t.after(() => {
    if (origPython === undefined) delete process.env.PYTHON;
    else process.env.PYTHON = origPython;
    if (origPythonPath === undefined) delete process.env.PYTHONPATH;
    else process.env.PYTHONPATH = origPythonPath;
    rmSync(root, {recursive: true, force: true});
  });

  const tree = buildFullCheckpointTree(root, {exploratory: false});
  const behA = path.join(root, 'behaviors/cycler.json');
  const behAllowed = path.join(root, 'behaviors/allowed.json');
  const behBad = path.join(root, 'behaviors/bad.json');
  writeFileSync(behAllowed, JSON.stringify({schema: 'agent-frc/role-policy@1', behaviors: [{module: 'score'}]}, null, 2) + '\n', 'utf8');
  writeFileSync(behBad, JSON.stringify({schema: 'agent-frc/role-policy@1', behaviors: [{module: 'defend'}]}, null, 2) + '\n', 'utf8');

  // Re-write CP2 with concrete overrides for arch-cycler
  writeArchetypeApproval({
    outPath: tree.cp2.outPath,
    motionScopeFile: tree.cp1.outPath,
    motionNarrativesFile: tree.nar.outPath,
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Approve arch-cycler with topSpeed and intake overrides.',
    archetypes: tree.cp2.document.archetypes,
    tweaks: ['arch-cycler:topSpeedMps=4.8', 'arch-cycler:inputs.0.secondsPerPiece=0.31'],
  });

  // Re-write CP3a & CP3b pinning behavior + allowedBehaviors on turret
  const metaEv = path.join(tree.kdir, 'meta-report.json');
  const cp3a = writeRoleSelection({
    outPath: tree.cp3a.outPath,
    role: 'ranged-cycler',
    title: 'Primary Ranged Cycler',
    rationale: 'Best Nash share.',
    evidenceFiles: [metaEv],
    actorKind: 'students',
    who: 'Strategy Subteam',
    archetypesFile: tree.cp2.outPath,
  });
  writeCandidatePool({
    outPath: tree.cp3b.outPath,
    roleSelectionFile: cp3a.outPath,
    actorKind: 'students',
    who: 'Strategy Subteam',
    rationale: 'Pin behavior and allowedBehaviors.',
    candidates: [
      {id: 'turret', name: 'Turret', concept: tree.botA, behavior: behA, allowedBehaviors: [behAllowed], betsOn: 'Ranged', givesUp: 'Complex'},
      {id: 'placer', name: 'Placer', concept: tree.botB, betsOn: 'Simple', givesUp: 'Short range'},
    ],
  });

  // Multi-robot scenario with unapproved peer fallback
  const fallbackBot = path.join(root, 'concepts/fallback.json');
  writeFileSync(fallbackBot, readFileSync(tree.botB));
  const scenPath = path.join(root, 'multi-robot.json');
  writeFileSync(scenPath, JSON.stringify({
    id: 'multi-ctx',
    robots: [
      {id: 'B1', alliance: 'BLUE', slot: 1, bot: 'concepts/turret.json', behavior: 'behaviors/cycler.json'},
      {id: 'B2', alliance: 'BLUE', slot: 2, bot: 'concepts/fallback.json', behavior: 'behaviors/bad.json'},
      {id: 'R1', alliance: 'RED', slot: 1, bot: 'concepts/fallback.json', behavior: 'behaviors/bad.json'},
    ],
  }, null, 2) + '\n', 'utf8');

  // Exported CP3a archetype ecosystem
  const ecoPath = path.join(root, 'ecosystems/emergent-champion-mirror.json');
  mkdirSync(path.dirname(ecoPath), {recursive: true});
  writeFileSync(ecoPath, JSON.stringify({
    schema: 'agent-frc/concept-ecosystem@1',
    id: 'emergent-champion-mirror',
    slots: {
      B2: {bot: '../concepts/turret.json', behavior: '../behaviors/cycler.json', archetypeId: 'arch-cycler'},
      R1: {bot: '../concepts/fallback.json', behavior: '../behaviors/bad.json', baselineControl: true},
    },
  }, null, 2) + '\n', 'utf8');

  const botABytes = readFileSync(tree.botA);
  const botBBytes = readFileSync(tree.botB);
  const baseTopSpeed = JSON.parse(botABytes.toString('utf8')).drive.topSpeed.value;
  const makeStudy = ({turretBehavior = behA, ecosystem = null, strictArchetypes = false, turretOverrides = undefined, sweepSpeed = false} = {}) => {
    const studyPath = path.join(root, 'study.json');
    const roleT = {
      id: 'turret',
      basis: 'Turret candidate',
      concept: {file: 'concepts/turret.json', sha256: sha(botABytes)},
      behavior: {file: path.relative(root, turretBehavior).split(path.sep).join('/'), sha256: sha(readFileSync(turretBehavior))},
      archetype: 'arch-cycler',
      ...(turretOverrides ? {overrides: turretOverrides} : {}),
    };
    const studyDoc = {
      schema: 'agent-frc/concept-study@2',
      id: 'cp4-prop-study',
      side: 'blue',
      roles: [
        roleT,
        {id: 'placer', basis: 'Placer candidate', concept: {file: 'concepts/placer.json', sha256: sha(botBBytes)}},
      ],
      ...(sweepSpeed ? {conceptSweeps: {defaults: false, axes: {turret: [{pointer: '/drive/topSpeed/value', values: [Math.max(1, baseTopSpeed - 1), baseTopSpeed, baseTopSpeed + 1]}]}}} : {}),
      contexts: [{
        id: 'multi',
        scenario: 'multi-robot.json',
        slot: 1,
        basis: 'Multi-robot peer context.',
        ...(ecosystem ? {ecosystem: {file: path.relative(root, ecosystem).split(path.sep).join('/'), sha256: sha(readFileSync(ecosystem))}} : {}),
      }],
      checkpoints: {
        candidatePool: 'kickoff/candidate-pool.json',
        roleSelection: 'kickoff/role-selection.json',
        ...(strictArchetypes ? {strictArchetypes: true} : {}),
      },
    };
    writeFileSync(studyPath, JSON.stringify(studyDoc, null, 2) + '\n', 'utf8');
    return {studyPath, studyDoc};
  };

  // Control 1: CP3b behavior mismatch blocks CP4 even in non-strict mode.
  const badBehStudy = makeStudy({turretBehavior: behBad, ecosystem: ecoPath});
  const blockedBeh = await tournament.runTournament(badBehStudy.studyPath, {outDir: path.join(root, 'runs')});
  assert.equal(blockedBeh.status, 'stopped');
  assert.equal(blockedBeh.reason, 'checkpointsFailed');
  assert.match(blockedBeh.checkpointCheck.issues.join(' '), /behavior/i);
  assert.ok(blockedBeh.checkpointCheck.staleCheckpoints.includes('CP3b'));

  // Control 2: allowedBehaviors match passes CP3b pin check.
  const allowedStudy = makeStudy({turretBehavior: behAllowed, ecosystem: ecoPath});
  const allowedCheck = validateCheckpointChain({
    dir: tree.kdir,
    upTo: 'CP3b',
    studyRoles: allowedStudy.studyDoc.roles.map(r => ({
      role: r.id, conceptSha256: r.concept.sha256, behaviorSha256: r.behavior?.sha256 ?? null,
    })),
    studyContextCheck: {study: allowedStudy.studyDoc, studyDir: root},
    strictArchetypes: true,
  });
  assert.equal(allowedCheck.ok, true, allowedCheck.issues.join('; '));

  // Control 3: 100%-fallback multi-robot peer context blocks under --require-checkpoints & strictArchetypes.
  const fallbackStudy = makeStudy({turretBehavior: behA, ecosystem: null, strictArchetypes: false});
  const blockedStrictFlag = await tournament.runTournament(fallbackStudy.studyPath, {
    outDir: path.join(root, 'runs'),
    requireCheckpoints: true,
  });
  assert.equal(blockedStrictFlag.status, 'stopped');
  assert.equal(blockedStrictFlag.reason, 'checkpointsFailed');
  assert.match(blockedStrictFlag.checkpointCheck.issues.join(' '), /No multi-robot context/i);

  const fallbackStudyStrictCfg = makeStudy({turretBehavior: behA, ecosystem: null, strictArchetypes: true});
  const blockedStrictCfg = await tournament.runTournament(fallbackStudyStrictCfg.studyPath, {
    outDir: path.join(root, 'runs'),
  });
  assert.equal(blockedStrictCfg.status, 'stopped');
  assert.equal(blockedStrictCfg.reason, 'checkpointsFailed');
  assert.match(blockedStrictCfg.checkpointCheck.issues.join(' '), /No multi-robot context/i);

  // Control 4: Exported CP3a archetype ecosystem satisfies inspectStudyArchetypeCoverage & strict check.
  const ecoStudy = makeStudy({turretBehavior: behA, ecosystem: ecoPath, strictArchetypes: true});
  const cov = inspectStudyArchetypeCoverage({
    study: ecoStudy.studyDoc,
    studyDir: root,
    cp2Doc: tree.cp2.document,
    cp2Dir: tree.kdir,
  });
  assert.equal(cov.multiRobotContextCount, 1);
  assert.equal(cov.archetypeMatchedContextCount, 1);
  assert.deepEqual(cov.unmatchedContexts, []);
  const ecoCheck = validateCheckpointChain({
    dir: tree.kdir,
    upTo: 'CP3b',
    studyContextCheck: {study: ecoStudy.studyDoc, studyDir: root},
    strictArchetypes: true,
  });
  assert.equal(ecoCheck.ok, true, ecoCheck.issues.join('; '));
  assert.deepEqual(ecoCheck.warnings, []);

  // Control 5: resolveRoleOverrides merges CP2 overrides with explicit role.overrides (explicit wins).
  const mergedOv = resolveRoleOverrides(
    {id: 'turret', archetype: 'arch-cycler', overrides: {'inputs.0.secondsPerPiece': 0.22, 'mass.min': 48}},
    root,
    {kickoffDir: tree.kdir},
  );
  assert.ok(Number.isFinite(mergedOv['drive.topSpeed']));
  assert.equal(mergedOv['inputs.0.secondsPerPiece'], 0.22);
  assert.equal(mergedOv['mass.min'], 48);

  // Control 6: Non-strict runTournament emits results.checkpointWarnings on 100%-fallback peer context,
  // AND compareKernelConcepts sends merged overrides for base candidate while omitting swept pointer for variants.
  const capturePath = path.join(root, 'eval-request.json');
  const stubEvalDir = path.join(root, 'py-stub-eval');
  mkdirSync(stubEvalDir, {recursive: true});
  writeFileSync(path.join(stubEvalDir, 'sitecustomize.py'), `
import json, os, sys
args = sys.argv[1:]
argv0 = sys.argv[0] if sys.argv else ""
if argv0 == "-m" or ("game_model" in sys.argv and "robot" in sys.argv):
    print(json.dumps({"readings": []}), flush=True)
    os._exit(0)
if "robot-limit-scope.py" in argv0:
    print(json.dumps([]), flush=True)
    os._exit(0)
if "concept_study_eval.py" in argv0:
    req_idx = args.index("--request") + 1
    cmd = args[req_idx - 2]
    req = json.loads(open(args[req_idx], encoding="utf-8").read())
    rules = {"game": "synth", "season": "synth", "documents": {}, "eventContext": {"level": "qual", "events": []}}
    if cmd == "inspect-basis":
        print(json.dumps({"rules": rules, "firstSnapshotPath": None}), flush=True)
        os._exit(0)
    open(${JSON.stringify(capturePath)}, "w", encoding="utf-8").write(json.dumps(req))
    cells = []
    for ctx in req["contexts"]:
        for cand in req["candidates"]:
            cells.append({"role": cand["id"], "context": ctx["id"], "score": {"blue": 20, "red": 10}, "margin": 10.0, "trials": [{"seed": 1, "score": {"blue": 20, "red": 10}}]})
    print(json.dumps({"status": "complete", "rules": rules, "contexts": [{"id": c["id"], "basis": c["basis"]} for c in req["contexts"]], "cells": cells, "plannedMatches": len(cells), "workers": 1}), flush=True)
    os._exit(0)
`, 'utf8');
  process.env.PYTHON = PYTHON;
  process.env.PYTHONPATH = stubEvalDir;
  const warnStudy = makeStudy({
    turretBehavior: behA,
    ecosystem: null,
    strictArchetypes: false,
    turretOverrides: {'inputs.0.secondsPerPiece': 0.25},
    sweepSpeed: true,
  });
  const warnRun = await tournament.runTournament(warnStudy.studyPath, {outDir: path.join(root, 'runs')});
  assert.equal(warnRun.status, 'ok', warnRun.reason);
  assert.ok(Array.isArray(warnRun.results.checkpointWarnings) && warnRun.results.checkpointWarnings.length >= 1, 'expected results.checkpointWarnings');
  assert.match(warnRun.results.checkpointWarnings.join(' '), /No multi-robot context/i);
  const capturedReq = JSON.parse(readFileSync(capturePath, 'utf8'));
  const baseTurret = capturedReq.candidates.find(c => c.id === 'turret');
  const varTurret = capturedReq.candidates.find(c => c.id.startsWith('turret@/drive/topSpeed/value='));
  assert.ok(baseTurret?.overrides && Number.isFinite(baseTurret.overrides['drive.topSpeed']));
  assert.equal(baseTurret.overrides['inputs.0.secondsPerPiece'], 0.25);
  assert.ok(varTurret, 'expected swept speed variant candidate');
  assert.equal(Object.hasOwn(varTurret.overrides ?? {}, 'drive.topSpeed'), false, 'swept pointer key must be omitted on variant');
  assert.equal(varTurret.overrides?.['inputs.0.secondsPerPiece'], 0.25, 'non-swept merged override must remain on variant');
});

test('mutating meta-matrix.json after writeRoleSelection marks CP3a stale in loadKickoffCheckpoints and validateCheckpointChain', t => {
  // Failure caught: CP3a remaining approved/clean after its pinned evidence[] file (e.g., meta-matrix.json) changes on disk.
  const root = mkdtempSync(path.join(os.tmpdir(), 'agent-frc-cp3a-ev-stale-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const tree = buildFullCheckpointTree(root, {exploratory: false});
  const metaPath = path.join(tree.kdir, 'meta-matrix.json');
  writeFileSync(metaPath, JSON.stringify({schema: 'agent-frc/meta-discovery-report@1', pressures: [{pressure: 'default', leaderboard: []}]}, null, 2) + '\n', 'utf8');
  writeRoleSelection({
    outPath: path.join(tree.kdir, 'role-selection.json'),
    role: 'fast-cycler',
    title: 'Fast Cycler',
    rationale: 'Chosen from meta-matrix.json evidence.',
    evidenceFiles: [metaPath],
    archetypesFile: tree.cp2.outPath,
    actorKind: 'students',
    who: 'Strategy Subteam',
  });

  // Control: matching hash passes in both validator and storyboard loader.
  const okChain = validateCheckpointChain({dir: tree.kdir, upTo: 'CP3a'});
  assert.equal(okChain.ok, true, okChain.issues.join('; '));
  assert.equal(okChain.staleCheckpoints.includes('CP3a'), false);
  const okBoard = loadKickoffCheckpoints({kickoffDir: tree.kdir});
  assert.equal(okBoard.checkpoints.cp3a.stale, false);
  assert.equal(okBoard.checkpoints.cp3a.status, 'approved');

  // Mutate meta-matrix.json -> both must mark CP3a stale.
  writeFileSync(metaPath, JSON.stringify({schema: 'agent-frc/meta-discovery-report@1', pressures: [{pressure: 'driver=rookie', leaderboard: []}]}, null, 2) + '\n', 'utf8');
  const staleChain = validateCheckpointChain({dir: tree.kdir, upTo: 'CP3a'});
  assert.equal(staleChain.ok, false);
  assert.equal(staleChain.staleCheckpoints.includes('CP3a'), true, JSON.stringify(staleChain));
  assert.match(staleChain.issues.join(' '), /CP3a evidence digest mismatch/);
  const staleBoard = loadKickoffCheckpoints({kickoffDir: tree.kdir});
  assert.equal(staleBoard.checkpoints.cp3a.stale, true);
  assert.equal(staleBoard.checkpoints.cp3a.status, 'stale');
  assert.match(staleBoard.checkpoints.cp3a.staleReasons.join(' '), /meta-matrix\.json changed/);
});

test('kickoff_motions.py sanitizes non-finite clearanceHeightM/ceilingZ to None and rejects NaN/Inf JSON', () => {
  // Failure caught: unbounded plane/zone z=inf leaking into clearanceHeightM or ceilingZ and emitting invalid JSON Infinity/NaN.
  const pyCode = `
import json, math, sys
from types import SimpleNamespace
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from kickoff_motions import extract_motions_catalog

doc = {
    "clock": {"robots_per_alliance": {"si": 3}, "match_end": {"si": 150}, "phases": [{"term": "auto", "start": {"si": 0}, "end": {"si": 15}, "control": "AUTONOMOUS"}]},
    "limits": {"mass": [], "envelope": []},
    "field": {
        "size": {"depth": [{"value": {"nominal": {"si": 16.0}}}]},
        "things": [{"term": "ARCH", "kind": "FIXED_STRUCTURE", "trace": {"rows": ["thing.arch"]}}],
        "zones": [
            {"term": "START LINE", "top": {"si": float("inf")}, "trace": {"rows": ["zone.start-line"]}},
            {"term": "UNDER ARCH", "top": {"si": float("nan")}, "trace": {"rows": ["zone.under-arch"]}},
        ],
    },
    "supply": {"pieces": [], "supplies": [], "routes": []},
    "scoring": {
        "awards": [
            {"term": "CROSS LINE", "value": {"q": "Points", "si": 5}, "pieces": [], "targets": [{"term": "START LINE"}], "periods": ["auto"], "achievement": {"kind": "STATE", "actor": "ROBOT", "term": "CROSS LINE"}, "trace": {"rows": ["award.cross"]}},
        ],
    },
}
field = SimpleNamespace(items=[
    SimpleNamespace(of="zone.start-line", alliance="BLUE", copy=1, outline=((-5.0, -3.0, float("inf")), (-5.0, 3.0, float("inf"))), pieces=(), center=None, through=(1.0, 0.0, 0.0)),
    SimpleNamespace(of="thing.under-arch", alliance="BLUE", copy=1, outline=(), pieces=[SimpleNamespace(plan=[(-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)], band=(float("inf"), float("inf")))], center=None, through=()),
])
cat = extract_motions_catalog(doc, season_id="synth-nonfinite", field=field)
encoded = json.dumps(cat, allow_nan=False)
decoded = json.loads(encoded)
for m in decoded["motions"]:
    assert m.get("clearanceHeightM") is None or math.isfinite(m["clearanceHeightM"]), m
    rc = m.get("roughCut") or {}
    if isinstance(rc.get("crossing"), dict):
        cz = rc["crossing"].get("ceilingZ")
        assert cz is None or math.isfinite(cz), rc["crossing"]

# Failing control: strict allow_nan=False MUST reject an unsanitized Infinity payload.
try:
    json.dumps({"clearanceHeightM": float("inf")}, allow_nan=False)
    raise AssertionError("expected ValueError for Infinity with allow_nan=False")
except ValueError:
    pass
print("NONFINITE_SANITIZE_OK")
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8'});
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(res.stdout, /NONFINITE_SANITIZE_OK/);
});
