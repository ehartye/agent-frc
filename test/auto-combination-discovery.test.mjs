/** @lane merge
 * @subject scripts/combine_routines.py
 * @subject scripts/kickoff-checkpoints.mjs
 * @subject scripts/meta_discover.py
 * @subject scripts/role-select.mjs
 * @subject scripts/concept-coverage.mjs
 * @subject scripts/kickoff-storyboard.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {
  MOTION_NARRATIVES_SCHEMA,
  MOTIONS_CATALOG_SCHEMA,
  ROUTINE_COMBINATIONS_SCHEMA,
  main as checkpointMain,
  writeArchetypeApproval,
  writeCandidatePool,
  writeMotionNarratives,
  writeMotionScope,
} from '../scripts/kickoff-checkpoints.mjs';
import {analyzeMotionCurve} from '../scripts/kickoff-knees.mjs';
import {conceptMatchesSignature, evaluateMorphologicalCoverage} from '../scripts/concept-coverage.mjs';
import {writeRoleSelection} from '../scripts/role-select.mjs';
import {loadKickoffCheckpoints, renderCheckpointSectionsHtml} from '../scripts/kickoff-storyboard.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PYTHON = process.env.PYTHON || 'python';

function hasKernelRoleAi() {
  const probe = spawnSync(PYTHON, ['-c', 'from frc_design_kernel.trials.role_ai import load_role_policy'], {encoding: 'utf8'});
  return probe.status === 0;
}

function makeSynthCatalog() {
  return {
    schema: MOTIONS_CATALOG_SCHEMA,
    season: 'synth-combo-season',
    kernelRevision: 'a'.repeat(40),
    generatedAt: '2026-01-10T12:00:00Z',
    clock: {autoS: 15, teleopS: 135, endgameWindowS: 20, robotsPerAlliance: 3},
    robotLimits: {maxMassKg: 52.16, massRule: 'limit.robot-mass', maxPerimeterM: 3.048, startHeightM: 1.067, inPlayHeightM: 2.0},
    pieces: [
      {id: 'orb', term: 'orb', shape: 'SPHERE', narrowMm: 150, massKg: 0.25},
      {id: 'rod', term: 'rod', shape: 'CYLINDER', narrowMm: 80, massKg: 0.20},
    ],
    motions: [
      {id: 'score-orb-high', kind: 'scoring', title: 'High Goal Orb', period: 'teleop', pieces: ['orb'], targetKey: 'high-goal', points: 3, clearanceHeightM: 1.8, estCycleRangeS: [2.0, 5.0], ruleCitations: ['award.orb-high'], summary: 'Score orb high.'},
      {id: 'score-rod-low', kind: 'scoring', title: 'Low Peg Rod', period: 'teleop', pieces: ['rod'], targetKey: 'low-peg', points: 4, clearanceHeightM: 0.75, estCycleRangeS: [2.5, 6.0], ruleCitations: ['award.rod-low'], summary: 'Score rod low.'},
      {id: 'feed-bank-orb', kind: 'feed_route', title: 'Bank Orb', period: 'teleop', pieces: ['orb'], targetKey: 'bank-zone', points: 0, clearanceHeightM: null, estCycleRangeS: [2.0, 4.0], ruleCitations: ['route.bank-orb'], summary: 'Bank orb.'},
      {id: 'traverse-under-arch', kind: 'traversal', title: 'Under Arch', period: 'match', pieces: [], targetKey: 'under-arch', points: 0, clearanceHeightM: 0.62, estCycleRangeS: [0.8, 2.0], ruleCitations: ['zone.under-arch'], summary: 'Low arch.'},
      {id: 'endgame-climb-l1', kind: 'endgame', title: 'Climb Level 1', period: 'endgame', pieces: [], targetKey: 'tower', points: 6, clearanceHeightM: 0.55, estCycleRangeS: [3.0, 6.0], ruleCitations: ['award.climb-l1'], summary: 'Climb L1.'},
      {id: 'endgame-climb-l2', kind: 'endgame', title: 'Climb Level 2', period: 'endgame', pieces: [], targetKey: 'tower', points: 12, clearanceHeightM: 1.15, estCycleRangeS: [5.0, 10.0], ruleCitations: ['award.climb-l2'], summary: 'Climb L2.'},
    ],
  };
}

function makeSpeedCurve() {
  return analyzeMotionCurve({
    id: 'drive-speed',
    pointer: '/drive/topSpeed/value',
    label: 'Drive top speed',
    unit: 'm/s',
    betterDirection: 'higher',
    points: [
      {value: 2.5, meanPts: 20, sePts: 1.0, dominantBucket: 'travel', dominantShare: 0.60},
      {value: 3.5, meanPts: 36, sePts: 1.0, dominantBucket: 'travel', dominantShare: 0.45},
      {value: 4.5, meanPts: 48, sePts: 1.0, dominantBucket: 'acquire', dominantShare: 0.48},
      {value: 5.5, meanPts: 50, sePts: 1.0, dominantBucket: 'acquire', dominantShare: 0.52},
    ],
  });
}

function runCli(scriptRel, args, cwd) {
  return spawnSync(process.execPath, [path.join(REPO_ROOT, scriptRel), ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
}

function writeMinimalConcept(filePath, {id, stowedIn = 22, maxIn = 48, piece = 'orb', ranged = false, climb = false} = {}) {
  const doc = {
    schema: 'frc-design-kernel/concept@1',
    id,
    name: id,
    basis: 'Synthetic test concept.',
    body: {
      frameLength: {value: 28, unit: 'in', label: 'assumed', basis: 'Test.'},
      frameWidth: {value: 28, unit: 'in', label: 'assumed', basis: 'Test.'},
      bumper: {value: 3, unit: 'in', label: 'assumed', basis: 'Test.'},
      stowedHeight: {value: stowedIn, unit: 'in', label: 'assumed', basis: 'Test.'},
      maxHeight: {value: maxIn, unit: 'in', label: 'required', basis: 'Test.'},
      maxReach: {value: 6, unit: 'in', label: 'assumed', basis: 'Test.'},
      frameProfile: {kind: 'rear-chamfer', shortSideFractions: [0.1, 0.1]},
    },
    drive: {
      type: 'swerve',
      topSpeed: {value: 4.4, unit: 'm/s', label: 'assumed', basis: 'Test.'},
      accel: {value: 6.0, unit: 'm/s2', label: 'assumed', basis: 'Test.'},
      rotation: {value: 360, unit: 'deg/s', label: 'assumed', basis: 'Test.'},
    },
    inputs: [
      {
        id: 'in-0',
        face: 'front',
        width: {value: 18, unit: 'in', label: 'assumed', basis: 'Test.'},
        extension: {value: 4, unit: 'in', label: 'assumed', basis: 'Test.'},
        pieces: [piece],
        headingTolerance: {value: 15, unit: 'deg', label: 'assumed', basis: 'Test.'},
        acquireHeight: {min: 0, max: 4, unit: 'in', label: 'assumed', basis: 'Test.'},
        secondsPerPiece: {value: 0.5, unit: 's', label: 'assumed', basis: 'Test.'},
        requiresStop: false,
      },
    ],
    storage: {
      capacity: {[piece]: {value: 2, unit: 'pieces', label: 'assumed', basis: 'Test.'}},
      transferTime: {value: 0.4, unit: 's', label: 'assumed', basis: 'Test.'},
    },
    outputs: [
      ranged
        ? {
            id: 'out-0',
            face: 'front',
            kind: 'ranged',
            pieces: [piece],
            secondsPerPiece: {value: 0.5, unit: 's', label: 'assumed', basis: 'Test.'},
            requiresStop: false,
            successFraction: {value: 0.8, unit: '1', label: 'assumed', basis: 'Test.'},
            ranged: {
              releaseHeight: {value: 20, unit: 'in', label: 'assumed', basis: 'Test.'},
              launchSpeed: {min: 5, max: 10, unit: 'm/s', label: 'assumed', basis: 'Test.'},
              elevation: {min: 25, max: 65, unit: 'deg', label: 'assumed', basis: 'Test.'},
              elevationSlew: {value: 90, unit: 'deg/s', label: 'assumed', basis: 'Test.'},
              aimTolerance: {value: 4, unit: 'deg', label: 'assumed', basis: 'Test.'},
            },
          }
        : {
            id: 'out-0',
            face: 'front',
            kind: 'place',
            pieces: [piece],
            secondsPerPiece: {value: 0.8, unit: 's', label: 'assumed', basis: 'Test.'},
            requiresStop: true,
            successFraction: {value: 0.9, unit: '1', label: 'assumed', basis: 'Test.'},
            place: {
              standOff: {min: 2, max: 8, unit: 'in', label: 'assumed', basis: 'Test.'},
              headingTolerance: {value: 10, unit: 'deg', label: 'assumed', basis: 'Test.'},
              releaseHeight: {min: 10, max: Math.max(20, maxIn - 2), unit: 'in', label: 'assumed', basis: 'Test.'},
            },
          },
    ],
    ...(climb ? {
      endgame: {
        climbTime: {value: 5.0, unit: 's', label: 'assumed', basis: 'Test.'},
        reachHeight: {value: 0.8, unit: 'm', label: 'assumed', basis: 'Test.'},
        liftHeight: {value: 0.5, unit: 'm', label: 'assumed', basis: 'Test.'},
      },
    } : {}),
  };
  mkdirSync(path.dirname(filePath), {recursive: true});
  writeFileSync(filePath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  return doc;
}

test('CP2 combine_routines enumerates capability combos, separates Tier-1/Tier-2, and narratives gate refuses manual bypass', t => {
  // Catches: missing multi-piece/elevation/banking/clearance/endgame enumeration, mixing Tier-1 screen scores into
  // Stage-2 combinations[], or narratives CLI failing to refuse missing/manual combinations when >= 2 non-auto analyze motions exist.
  const root = mkdtempSync(path.join(os.tmpdir(), 'auto-combo-cp2-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const kdir = path.join(root, 'kickoff');
  mkdirSync(kdir, {recursive: true});

  const catPath = path.join(kdir, 'motions-catalog.json');
  writeFileSync(catPath, JSON.stringify(makeSynthCatalog(), null, 2) + '\n', 'utf8');
  const scenPath = path.join(kdir, 'scenario.json');
  writeFileSync(scenPath, JSON.stringify({
    id: 'synth-scen',
    robots: [{id: 'B1', alliance: 'BLUE', slot: 1}],
    scoringTargets: {
      BLUE: [
        {id: 'high-goal', heightM: 1.8, pieceKinds: ['orb']},
        {id: 'low-peg', heightM: 0.75, pieceKinds: ['rod']},
      ],
    },
    bankingTargets: {BLUE: [{id: 'bank-zone'}]},
    endgameTargets: {BLUE: [{id: 'tower-l1', heightM: 0.55}, {id: 'tower-l2', heightM: 1.15}]},
  }, null, 2) + '\n', 'utf8');

  const cp1 = writeMotionScope({
    outPath: path.join(kdir, 'motion-scope.json'),
    catalogFile: catPath,
    actorKind: 'students',
    who: 'Strategy Leads',
    rationale: 'Analyze all motions for combination discovery.',
    decisions: makeSynthCatalog().motions.map(m => ({motionId: m.id, disposition: 'analyze', reason: 'Test'})),
  });

  // Run combine_routines with deterministic mock eval_fn returning distinct kinematic vs physics3d scores.
  const pyCode = `
import importlib.util, json, sys
from pathlib import Path
from unittest import mock
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from combine_routines import discover_routine_combinations

def mock_eval(task):
    cid = task["comboId"]
    is_p3d = task["mode"] == "physics3d"
    base = 30.0
    if "orb-rod" in cid:
        base += 20.0
    if "full-elevation" in cid:
        base += 10.0
    if "score-plus-bank" in cid:
        base += 5.0
    if "-low-" in cid:
        base += 4.0
    end = 12.0 if "l2" in cid else (6.0 if "l1" in cid else 0.0)
    # Offset physics3d slightly to prove Stage-1 and Stage-2 are kept strictly separate.
    delta = 1.5 if is_p3d else 0.0
    total = base + end + delta
    return {
        "comboId": cid,
        "seed": task["seed"],
        "mode": task["mode"],
        "totalSoloPts": total,
        "endgamePts": end,
        "cyclePts": total - end,
        "bankedOrFerriedCount": 3 if "score-plus-bank" in cid else 0,
        "timeBuckets": {"travelEmptyS": 20.0, "travelLoadedS": 20.0, "acquireS": 25.0, "deliverS": 30.0, "windowWaitS": 5.0, "endgameS": 10.0},
        "bottleneckHint": "Synthetic",
    }

with mock.patch.object(importlib.util, "find_spec", return_value=object()):
    doc = discover_routine_combinations(
        Path(${JSON.stringify(cp1.outPath)}),
        Path(${JSON.stringify(scenPath)}),
        top_k=4,
        screen_seeds=2,
        confirm_mode="physics3d",
        out_path=Path(${JSON.stringify(path.join(kdir, 'cp2-routine-combinations.json'))}),
        eval_fn=mock_eval,
    )
assert doc["schema"] == ${JSON.stringify(ROUTINE_COMBINATIONS_SCHEMA)}
assert doc["autoDiscovered"] is True
assert doc["enumeratedCount"] == 3 * 2 * 2 * 2 * 3, doc["enumeratedCount"]
assert doc["feasibleCount"] > 0
assert doc["screenedMode"] == "kinematic"
assert doc["confirmedMode"] == "physics3d"
assert all(r["screenedMode"] == "kinematic" for r in doc["screenedCombinations"])
assert all(c["mode"] == "physics3d" for c in doc["combinations"])
# Negative control: forced kinematic confirm mode stays kinematic even when MuJoCo appears available.
with mock.patch.object(importlib.util, "find_spec", return_value=object()):
    doc_kin = discover_routine_combinations(
        Path(${JSON.stringify(cp1.outPath)}),
        Path(${JSON.stringify(scenPath)}),
        top_k=4,
        screen_seeds=1,
        confirm_mode="kinematic",
        out_path=Path(${JSON.stringify(path.join(kdir, 'cp2-routine-combinations-kin.json'))}),
        eval_fn=mock_eval,
    )
assert doc_kin["confirmedMode"] == "kinematic"
assert all(c["mode"] == "kinematic" for c in doc_kin["combinations"])
assert len(doc["paretoCapabilitySignatures"]) >= 1
print("COMBINE_ROUTINES_OK")
`;
  const pyRes = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8'});
  assert.equal(pyRes.status, 0, pyRes.stderr);
  assert.match(pyRes.stdout, /COMBINE_ROUTINES_OK/);

  const speedCurve = makeSpeedCurve();
  const evFile = path.join(kdir, 'sweep.json');
  writeFileSync(evFile, JSON.stringify({curves: [speedCurve]}), 'utf8');
  const studiesFile = path.join(kdir, 'studies.json');
  writeFileSync(studiesFile, JSON.stringify([
    {
      motionId: 'score-orb-high',
      title: 'Orb speed',
      evidenceFiles: [evFile],
      curves: [speedCurve],
      narrative: {
        summary: 'Plateaus at 4.5 m/s.',
        diminishingReturns: [{curveId: 'drive-speed', pointer: '/drive/topSpeed/value', thresholdValue: 4.5, unit: 'm/s', takeaway: 'Acquire dominates above 4.5 m/s.'}],
        archetypeImplications: 'Target 4.5 m/s.',
      },
    },
  ], null, 2), 'utf8');

  // Negative control 1: narratives CLI refuses (exit 2) when >= 2 non-auto analyze motions lack auto-discovered combinations.
  const refused = runCli('scripts/kickoff-checkpoints.mjs', [
    'narratives',
    '--motion-scope', cp1.outPath,
    '--studies', studiesFile,
    '--out', path.join(kdir, 'motion-narratives.json'),
  ], root);
  assert.equal(refused.status, 2, `expected exit 2, got ${refused.status}: ${refused.stdout}\n${refused.stderr}`);
  assert.match(refused.stderr, /auto-discovered|kickoff:combine-routines/i);

  // Override control: --allow-manual-combinations permits and records override.
  const overridden = runCli('scripts/kickoff-checkpoints.mjs', [
    'narratives',
    '--motion-scope', cp1.outPath,
    '--studies', studiesFile,
    '--allow-manual-combinations', 'Testing single manual override path.',
    '--out', path.join(kdir, 'motion-narratives-override.json'),
  ], root);
  assert.equal(overridden.status, 0, overridden.stderr);
  const overrideDoc = JSON.parse(readFileSync(path.join(kdir, 'motion-narratives-override.json'), 'utf8'));
  assert.equal(overrideDoc.manualCombinationsOverride?.reason, 'Testing single manual override path.');

  // Passing case: passing cp2-routine-combinations.json succeeds and persists routineCombinationDiscovery.
  const passed = runCli('scripts/kickoff-checkpoints.mjs', [
    'narratives',
    '--motion-scope', cp1.outPath,
    '--studies', studiesFile,
    '--combinations', path.join(kdir, 'cp2-routine-combinations.json'),
    '--out', path.join(kdir, 'motion-narratives.json'),
  ], root);
  assert.equal(passed.status, 0, passed.stderr);
  const narDoc = JSON.parse(readFileSync(path.join(kdir, 'motion-narratives.json'), 'utf8'));
  assert.equal(narDoc.schema, MOTION_NARRATIVES_SCHEMA);
  assert.equal(narDoc.routineCombinationDiscovery?.autoDiscovered, true);
  assert.ok(Array.isArray(narDoc.routineCombinationDiscovery?.paretoCapabilitySignatures));
  assert.ok(narDoc.routineCombinationDiscovery.paretoCapabilitySignatures.length >= 1);
});

test('CP3a meta_discover enumerates C(A+R-1, R) combos with dedup, and role-select refuses reports without autoCombinationDiscovery', t => {
  // Catches: wrong multiset combination count, failure to deduplicate authored alliances, missing autoCombinationDiscovery
  // metadata, or role-select CLI failing to refuse meta reports without autoCombinationDiscovery.enabled === true.
  const root = mkdtempSync(path.join(os.tmpdir(), 'auto-combo-cp3a-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const kdir = path.join(root, 'kickoff');
  mkdirSync(path.join(kdir, 'alliances'), {recursive: true});

  const botA = path.join(root, 'concepts/arch-a.json');
  const botB = path.join(root, 'concepts/arch-b.json');
  const beh = path.join(root, 'behaviors/base.json');
  writeMinimalConcept(botA, {id: 'arch-a', stowedIn: 22, maxIn: 48, piece: 'orb', ranged: true, climb: true});
  writeMinimalConcept(botB, {id: 'arch-b', stowedIn: 30, maxIn: 48, piece: 'orb', ranged: false, climb: false});
  mkdirSync(path.dirname(beh), {recursive: true});
  writeFileSync(beh, JSON.stringify({schema: 'agent-frc/role-policy@1', format: 1, behaviors: []}), 'utf8');

  const cp2Path = path.join(kdir, 'archetype-approval.json');
  writeFileSync(cp2Path, JSON.stringify({
    schema: 'agent-frc/kickoff-archetype-approval@1',
    status: 'approved',
    archetypes: [
      {id: 'arch-a', name: 'Arch A', bot: {file: '../concepts/arch-a.json'}, behavior: {file: '../behaviors/base.json'}, driverTier: 'veteran', soloScorePts: 50},
      {id: 'arch-b', name: 'Arch B', bot: {file: '../concepts/arch-b.json'}, behavior: {file: '../behaviors/base.json'}, driverTier: 'veteran', soloScorePts: 30},
    ],
  }, null, 2), 'utf8');

  const scenPath = path.join(kdir, 'scenario.json');
  writeFileSync(scenPath, JSON.stringify({
    id: 'synth-3v3',
    robots: [
      {id: 'B1', alliance: 'BLUE', slot: 1}, {id: 'B2', alliance: 'BLUE', slot: 2}, {id: 'B3', alliance: 'BLUE', slot: 3},
      {id: 'R1', alliance: 'RED', slot: 1}, {id: 'R2', alliance: 'RED', slot: 2}, {id: 'R3', alliance: 'RED', slot: 3},
    ],
  }), 'utf8');

  // Authored alliance covers (arch-a, arch-a, arch-a), leaving 3 of C(2+3-1, 3)=4 combos unrepresented!
  const pyCode = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from meta_discover import discover_auto_alliance_combinations

authored_doc = {
    "schema": "agent-frc/concept-alliance@1",
    "id": "authored-aaa",
    "name": "Authored AAA",
    "authors": ["Students"],
    "members": [
        {"slot": 1, "archetypeId": "arch-a"},
        {"slot": 2, "archetypeId": "arch-a"},
        {"slot": 3, "archetypeId": "arch-a"},
    ],
}
entries = [("authored-aaa", Path(${JSON.stringify(path.join(kdir, 'alliances/aaa.json'))}), authored_doc)]

def mock_screen(task):
    # Give different deterministic scores based on candidate index
    ci = task["candIdx"]
    blue_is_cand = task["side"] == "blue"
    cand_pts = 40.0 + 10.0 * ci
    anc_pts = 35.0
    b_pts, r_pts = (cand_pts, anc_pts) if blue_is_cand else (anc_pts, cand_pts)
    return {"candIdx": ci, "side": task["side"], "bluePts": b_pts, "redPts": r_pts, "blueRp": 3.0 if b_pts > r_pts else 0.0, "redRp": 3.0 if r_pts > b_pts else 0.0}

promoted, meta = discover_auto_alliance_combinations(
    entries,
    Path(${JSON.stringify(cp2Path)}),
    Path(${JSON.stringify(scenPath)}),
    screen_seeds=2,
    top_k=2,
    screen_fn=mock_screen,
)
assert meta["enabled"] is True
assert meta["archetypeCount"] == 2
assert meta["robotsPerAlliance"] == 3
assert meta["totalMultisetCombinations"] == 4, meta
assert meta["alreadyAuthoredCombinations"] == 1, meta
assert meta["screenedCombinationsCount"] == 3, meta
assert len(promoted) >= 1 and all(aid.startswith("auto-combo-") for aid, _, _ in promoted), promoted
assert all(doc.get("autoDiscovered") is True and doc.get("authors") == ["Auto Combination Discovery"] for _, _, doc in promoted)
print("META_AUTO_COMBO_OK")
`;
  const pyRes = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8'});
  assert.equal(pyRes.status, 0, pyRes.stderr);
  assert.match(pyRes.stdout, /META_AUTO_COMBO_OK/);

  // Negative control: role-select CLI refuses (exit 2) when --archetypes is supplied and meta report lacks autoCombinationDiscovery.enabled === true.
  const manualMeta = path.join(kdir, 'meta-manual.json');
  writeFileSync(manualMeta, JSON.stringify({
    schema: 'agent-frc/meta-discovery-report@1',
    pressures: [{pressure: 'default', leaderboard: [{rank: 1, id: 'authored-aaa', meanMargin: 5.0}]}],
  }), 'utf8');

  const roleRefused = runCli('scripts/role-select.mjs', [
    '--role', 'primary-cycler',
    '--rationale', 'Trying manual report.',
    '--evidence', manualMeta,
    '--archetypes', cp2Path,
    '--actor-kind', 'students',
    '--who', 'Strategy Subteam',
    '--out', path.join(kdir, 'role-selection.json'),
  ], root);
  assert.equal(roleRefused.status, 2, `expected exit 2, got ${roleRefused.status}`);
  assert.match(roleRefused.stderr, /autoCombinationDiscovery/);

  // Override control: --allow-manual-alliances succeeds and records manualAlliancesOverride.
  const roleOverride = runCli('scripts/role-select.mjs', [
    '--role', 'primary-cycler',
    '--rationale', 'Manual alliance override test.',
    '--evidence', manualMeta,
    '--archetypes', cp2Path,
    '--allow-manual-alliances', 'Only one alliance authored for synthetic unit check.',
    '--actor-kind', 'students',
    '--who', 'Strategy Subteam',
    '--out', path.join(kdir, 'role-selection-override.json'),
  ], root);
  assert.equal(roleOverride.status, 0, roleOverride.stderr);
  const roleOvDoc = JSON.parse(readFileSync(path.join(kdir, 'role-selection-override.json'), 'utf8'));
  assert.equal(roleOvDoc.manualAlliancesOverride?.reason, 'Only one alliance authored for synthetic unit check.');

  // Exploratory bypass succeeds cleanly without override.
  const roleExp = runCli('scripts/role-select.mjs', [
    '--role', 'primary-cycler',
    '--rationale', 'Exploratory check.',
    '--evidence', manualMeta,
    '--archetypes', cp2Path,
    '--exploratory',
    '--actor-kind', 'agent-exploratory',
    '--who', 'agent-exploratory',
    '--out', path.join(kdir, 'role-selection-exp.json'),
  ], root);
  assert.equal(roleExp.status, 0, roleExp.stderr);

  // Passing case: report with autoCombinationDiscovery.enabled === true succeeds.
  const autoMeta = path.join(kdir, 'meta-auto.json');
  writeFileSync(autoMeta, JSON.stringify({
    schema: 'agent-frc/meta-discovery-report@1',
    autoCombinationDiscovery: {enabled: true, archetypeCount: 2, robotsPerAlliance: 3, totalMultisetCombinations: 4, screenedCombinationsCount: 3},
    pressures: [{pressure: 'default', leaderboard: [{rank: 1, id: 'auto-combo-arch-a-arch-a-arch-b', autoDiscovered: true, meanMargin: 8.0}]}],
  }), 'utf8');
  const roleOk = runCli('scripts/role-select.mjs', [
    '--role', 'primary-cycler',
    '--rationale', 'Auto-discovered report check.',
    '--evidence', autoMeta,
    '--archetypes', cp2Path,
    '--actor-kind', 'students',
    '--who', 'Strategy Subteam',
    '--out', path.join(kdir, 'role-selection.json'),
  ], root);
  assert.equal(roleOk.status, 0, roleOk.stderr);
});

test('CP3b concept-coverage & candidates gate require Pareto CP2 signatures, and storyboard renders Auto-discovered pills', t => {
  // Catches: missing combinationCoverage in evaluateMorphologicalCoverage, candidates CLI failing to refuse uncovered
  // Pareto signatures without --exclude-combination, or missing Auto-discovered pills in kickoff-storyboard.mjs.
  const root = mkdtempSync(path.join(os.tmpdir(), 'auto-combo-cp3b-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const kdir = path.join(root, 'kickoff');
  const conceptsDir = path.join(kdir, 'concepts');
  mkdirSync(conceptsDir, {recursive: true});

  const lowClimb = path.join(conceptsDir, 'low-climb.json');
  const tallNoClimb = path.join(conceptsDir, 'tall-no-climb.json');
  writeMinimalConcept(lowClimb, {id: 'low-climb', stowedIn: 22, maxIn: 56, piece: 'orb', ranged: true, climb: true});
  writeMinimalConcept(tallNoClimb, {id: 'tall-no-climb', stowedIn: 32, maxIn: 56, piece: 'orb', ranged: false, climb: false});

  const catPath = path.join(kdir, 'motions-catalog.json');
  writeFileSync(catPath, JSON.stringify(makeSynthCatalog(), null, 2), 'utf8');
  const cp1 = writeMotionScope({
    outPath: path.join(kdir, 'motion-scope.json'),
    catalogFile: catPath,
    actorKind: 'students',
    who: 'Strategy Leads',
    rationale: 'Scope.',
    decisions: [{motionId: 'score-orb-high', disposition: 'analyze', reason: 'Primary.'}],
  });
  const speedCurve = makeSpeedCurve();
  const evFile = path.join(kdir, 'ev.json');
  writeFileSync(evFile, JSON.stringify({curves: [speedCurve]}), 'utf8');
  const nar = writeMotionNarratives({
    outPath: path.join(kdir, 'motion-narratives.json'),
    motionScopeFile: cp1.outPath,
    studies: [{
      motionId: 'score-orb-high',
      title: 'Orb speed',
      evidenceFiles: [evFile],
      curves: [speedCurve],
      narrative: {
        summary: 'Knee at 4.5.',
        diminishingReturns: [{curveId: 'drive-speed', pointer: '/drive/topSpeed/value', thresholdValue: 4.5, unit: 'm/s', takeaway: 'Knee.'}],
        archetypeImplications: '4.5 m/s.',
      },
    }],
    routineCombinations: [{
      id: 'combo-low-climb',
      title: 'Low + climb',
      totalSoloPts: 60,
      endgamePts: 12,
      paretoUndominated: true,
      capabilitySignature: {id: 'low+full-elevation+orb+l2', clearance: 'low', elevation: 'full-elevation', pieces: ['orb'], banking: false, endgame: 'climb'},
    }],
    routineCombinationDiscovery: {
      autoDiscovered: true,
      enumeratedCount: 8,
      feasibleCount: 6,
      confirmedCount: 4,
      confirmedMode: 'kinematic',
      paretoCapabilitySignatures: [
        {id: 'low+full-elevation+orb+l2', clearance: 'low', elevation: 'full-elevation', pieces: ['orb'], banking: false, endgame: 'climb'},
        {id: 'tall+full-elevation+orb+l2', clearance: 'tall', elevation: 'full-elevation', pieces: ['orb'], banking: false, endgame: 'climb'},
      ],
    },
  });

  // Coverage detects uncovered tall+climb signature and puts it in missingHighValue.
  const cov = evaluateMorphologicalCoverage({dir: kdir});
  assert.ok(cov.combinationCoverage);
  assert.equal(cov.combinationCoverage.allCovered, false);
  assert.deepEqual(cov.combinationCoverage.coveredSignatures.map(x => x.id), ['low+full-elevation+orb+l2']);
  assert.deepEqual(cov.combinationCoverage.uncoveredSignatures.map(x => x.id), ['tall+full-elevation+orb+l2']);
  assert.ok(cov.missingHighValue.some(g => g.id === 'combo:tall+full-elevation+orb+l2'));

  // Prepare CP3a role-selection for candidates CLI test.
  const beh = path.join(kdir, 'beh.json');
  writeFileSync(beh, JSON.stringify({schema: 'agent-frc/role-policy@1', format: 1, behaviors: []}), 'utf8');
  const cp2 = writeArchetypeApproval({
    outPath: path.join(kdir, 'archetype-approval.json'),
    motionScopeFile: cp1.outPath,
    motionNarrativesFile: nar.outPath,
    actorKind: 'students',
    who: 'Strategy Leads',
    rationale: 'Approve.',
    archetypes: [{id: 'arch-a', name: 'Arch A', bot: lowClimb, behavior: beh, driverTier: 'veteran'}],
  });
  const metaPath = path.join(kdir, 'meta-matrix.json');
  writeFileSync(metaPath, JSON.stringify({
    schema: 'agent-frc/meta-discovery-report@1',
    autoCombinationDiscovery: {enabled: true, archetypeCount: 2, robotsPerAlliance: 3, totalMultisetCombinations: 4, screenedCombinationsCount: 3},
    pressures: [{pressure: 'default', leaderboard: [{rank: 1, id: 'auto-combo-arch-a-arch-a-arch-a', autoDiscovered: true, meanMargin: 6.0}]}],
  }), 'utf8');
  const cp3a = writeRoleSelection({
    outPath: path.join(kdir, 'role-selection.json'),
    role: 'cycler',
    rationale: 'Best role.',
    evidenceFiles: [metaPath],
    archetypesFile: cp2.outPath,
    actorKind: 'students',
    who: 'Strategy Leads',
    requireAutoCombinations: true,
  });

  const candsFile = path.join(kdir, 'candidates-input.json');
  writeFileSync(candsFile, JSON.stringify([
    {id: 'cand-low', name: 'Low Climb', concept: lowClimb, betsOn: 'Low arch', givesUp: 'Hopper height'},
    {id: 'cand-tall', name: 'Tall No-Climb', concept: tallNoClimb, betsOn: 'Volume', givesUp: 'Climb'},
  ]), 'utf8');

  // Negative control: candidates CLI refuses (exit 2) when tall+climb Pareto signature is uncovered.
  const candRefused = runCli('scripts/kickoff-checkpoints.mjs', [
    'candidates',
    '--role-selection', cp3a.outPath,
    '--input', candsFile,
    '--actor-kind', 'students',
    '--who', 'Mechanical Leads',
    '--rationale', 'Missing tall+climb.',
    '--out', path.join(kdir, 'candidate-pool.json'),
  ], root);
  assert.equal(candRefused.status, 2, `expected exit 2, got ${candRefused.status}`);
  assert.match(candRefused.stderr, /tall\+full-elevation\+orb\+l2/);

  // Override control: --exclude-combination justifies the omission and succeeds.
  const candOk = runCli('scripts/kickoff-checkpoints.mjs', [
    'candidates',
    '--role-selection', cp3a.outPath,
    '--input', candsFile,
    '--exclude-combination', 'tall+full-elevation+orb+l2=Low-ceiling chassis mandate rules out tall envelope.',
    '--actor-kind', 'students',
    '--who', 'Mechanical Leads',
    '--rationale', 'Justified exclusion.',
    '--out', path.join(kdir, 'candidate-pool.json'),
  ], root);
  assert.equal(candOk.status, 0, candOk.stderr);
  const poolDoc = JSON.parse(readFileSync(path.join(kdir, 'candidate-pool.json'), 'utf8'));
  assert.equal(poolDoc.excludedCombinations?.[0]?.signatureId, 'tall+full-elevation+orb+l2');
  assert.ok(poolDoc.combinationCoverage);

  // Storyboard renders Auto-discovered pills on CP2, CP3a, and CP3b.
  const state = loadKickoffCheckpoints({kickoffDir: kdir});
  const html = renderCheckpointSectionsHtml(state);
  assert.match(html, /data-auto-discovered="cp2"/);
  assert.match(html, /data-auto-discovered="cp3a"/);
  assert.match(html, /data-auto-discovered="cp3a-row"/);
  assert.match(html, /data-auto-discovered="cp3b"/);
});

test('combine_routines emits load_role_policy-valid behaviors and preserves distinct low vs mid endgame reach', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !hasKernelRoleAi() && 'installed frc_design_kernel.trials.role_ai not available',
}, () => {
  // Catches: stock_selector schema mismatch ("strategy" instead of "module" or missing native areas)
  // and clamping lower stepped endgame tiers above mid tiers (0.0635 m clamped >= 0.2286 m).
  const pyCode = `
import sys
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from combine_routines import _build_bot_and_behavior
from frc_design_kernel.trials.role_ai import load_role_policy

catalog = {
    "robotLimits": {"maxMassKg": 52.0, "maxPerimeterM": 3.048, "startHeightM": 1.067, "inPlayHeightM": 2.0},
    "pieces": [{"id": "orb", "shape": "SPHERE", "narrowMm": 150}],
}
native_areas = ["zone.supply blue 1", "zone.field none 1"]
dims = {
    "robotLimits": catalog["robotLimits"],
    "piecesMeta": {"orb": catalog["pieces"][0]},
    "lowClearanceLimitM": None,
    "hasElevatedTargets": True,
    "hasLowTargets": True,
    "nativeAreas": native_areas,
}
def make_spec(cid, rank, reach_m):
    return {
        "id": cid,
        "title": cid,
        "pieces": ["orb"],
        "elevationRegime": "full-elevation",
        "scheduleMode": "scoring-only",
        "banking": False,
        "clearanceMode": "standard",
        "lowClearance": False,
        "featureCount": 2 + rank,
        "endgameTier": {"id": cid, "title": cid, "levelRank": rank, "minReachHeightM": reach_m, "points": 3.0 * rank},
        "capabilitySignature": {"id": f"sig-{cid}"},
    }

low_bot, low_beh, low_err = _build_bot_and_behavior(make_spec("tier-low", 1, 0.0635), dims, catalog)
mid_bot, mid_beh, mid_err = _build_bot_and_behavior(make_spec("tier-mid", 2, 0.2286), dims, catalog)
assert low_err is None and mid_err is None, (low_err, mid_err)

assert low_beh["stock_selector"]["module"] == "nearest", low_beh["stock_selector"]
assert set(low_beh["stock_selector"]["areas"]) == set(native_areas), low_beh["stock_selector"]
policy = load_role_policy(low_beh, native_areas=native_areas, capabilities=("drive", "intake", "output", "climber"))
assert policy.retrieval == "nearest"
assert set(policy.areas) == set(native_areas)
# Also verify mid behavior validates with real load_role_policy.
mid_policy = load_role_policy(mid_beh, native_areas=native_areas, capabilities=("drive", "intake", "output", "climber"))
assert mid_policy.retrieval == "nearest"

# Negative control: legacy "strategy" key fails load_role_policy.
bad_beh = dict(low_beh)
bad_beh["stock_selector"] = {"strategy": "nearest"}
try:
    load_role_policy(bad_beh, native_areas=native_areas, capabilities=("drive", "intake", "output", "climber"))
    raise AssertionError("expected load_role_policy to reject stock_selector.strategy")
except ValueError as exc:
    assert "stock_selector.module" in str(exc), exc

low_reach = low_bot["endgame"]["reachHeight"]["value"]
mid_reach = mid_bot["endgame"]["reachHeight"]["value"]
assert low_reach < mid_reach, (low_reach, mid_reach)
assert abs(low_reach - 0.0635) < 1e-4, low_reach
assert abs(mid_reach - 0.2286) < 1e-4, mid_reach
assert low_bot["endgame"]["liftHeight"]["value"] <= low_reach, low_bot["endgame"]
print("KERNEL_ROLE_POLICY_AND_REACH_OK")
`;
  const pyRes = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8'});
  assert.equal(pyRes.status, 0, pyRes.stderr);
  assert.match(pyRes.stdout, /KERNEL_ROLE_POLICY_AND_REACH_OK/);
});

test('conceptMatchesSignature rejects empty traits.pieces when signature requires pieces', () => {
  // Catches: conceptMatchesSignature skipping sig.pieces checks when traits.pieces is empty.
  assert.equal(
    conceptMatchesSignature(
      {clearance: 'low', elevation: 'full-elevation', pieces: [], banking: false, endgame: 'climb'},
      {id: 'low+orb+climb', clearance: 'low', elevation: 'full-elevation', pieces: ['orb'], banking: false, endgame: 'climb'},
    ),
    false,
  );
  // Positive control: matching pieces still succeeds.
  assert.equal(
    conceptMatchesSignature(
      {clearance: 'low', elevation: 'full-elevation', pieces: ['orb'], banking: false, endgame: 'climb'},
      {id: 'low+orb+climb', clearance: 'low', elevation: 'full-elevation', pieces: ['orb'], banking: false, endgame: 'climb'},
    ),
    true,
  );
});

test('combine_routines uses scenario endgameTargets.minReachHeightM, reads centerXYZ[2], respects 1-piece limits, and sizes acquire/endgame params', () => {
  // Catches:
  // 1) reading overhead clearanceHeightM (1.981 m) instead of scenario.endgameTargets[].minReachHeightM (L1/L2/L3 pruned)
  // 2) _target_elevation_m missing centerXYZ[2] (collapsing elevationRegimes to ["standard"] and under-sizing maxHeight)
  // 3) synthesizing acquireHeight.max=0.10 below piece radius/drop height, ignoring 1-piece possession limits,
  //    picking ranged for place-only small pieces, or omitting endgame_climb params (start_remaining_s > 0).
  const pyCode = `
import sys
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from combine_routines import (
    _build_bot_and_behavior,
    _target_elevation_m,
    enumerate_routine_combinations,
)

# _target_elevation_m reads centerXYZ[2] and ignores booleans.
assert _target_elevation_m({"centerXYZ": [2.4, 3.9, 1.97]}) == 1.97
assert _target_elevation_m({"centerXYZ": [1.0, 2.0, True]}) is None
assert _target_elevation_m({"targetXYZ": [0.0, 0.0, 0.5588]}) == 0.5588

catalog = {
    "schema": "agent-frc/kickoff-motions-catalog@1",
    "clock": {"autoS": 0.0, "teleopS": 150.0, "endgameWindowS": 20.0, "robotsPerAlliance": 3},
    "robotLimits": {
        "maxMassKg": 56.7,
        "maxPerimeterM": 3.048,
        "startHeightM": 1.219,
        "inPlayHeightM": None,
        "inPlayPossessionLimit": 1,
    },
    "pieces": [
        {"id": "sphere-a", "term": "SPHERE A", "shape": "BALL", "narrowMm": 330.2, "massKg": None},
        {"id": "disc-b", "term": "DISC B", "shape": "RING", "narrowMm": 152.4, "massKg": None},
    ],
    "supplyContext": [{"id": "s1", "summary": "Station supply"}],
    "motions": [
        {"id": "score-a", "kind": "scoring", "title": "Score A", "period": "match", "pieces": ["sphere-a"], "points": 3, "clearanceHeightM": None},
        {"id": "score-b", "kind": "scoring", "title": "Score B", "period": "match", "pieces": ["disc-b"], "points": 2, "clearanceHeightM": None},
        # Auto bonus with overhead ceiling clearanceHeightM=1.981 and no matching endgameTarget -> skipped.
        {"id": "endgame-auto-1", "kind": "endgame", "title": "Auto Bonus 1", "period": "auto", "targetKey": "wall", "points": 3, "clearanceHeightM": 1.981, "ruleCitations": ["award.auto-1"]},
        # Real climb tiers carrying overhead ceiling clearanceHeightM=1.981 that MUST be ignored.
        {"id": "endgame-climb-level-1", "kind": "endgame", "title": "Climb L1", "period": "endgame", "targetKey": "wall", "points": 3, "clearanceHeightM": 1.981, "ruleCitations": ["award.climb-1"]},
        {"id": "endgame-climb-level-2", "kind": "endgame", "title": "Climb L2", "period": "endgame", "targetKey": "zone", "points": 6, "clearanceHeightM": None, "ruleCitations": ["award.climb-2"]},
        {"id": "endgame-climb-level-3", "kind": "endgame", "title": "Climb L3", "period": "endgame", "targetKey": "wall", "points": 12, "clearanceHeightM": 1.981, "ruleCitations": ["award.climb-3"]},
    ],
}
scope = {
    "decisions": [{"motionId": m["id"], "disposition": "analyze"} for m in catalog["motions"]],
}
scenario = {
    "id": "synth-elevated-place",
    "nativeAreas": ["zone.station blue 1", "zone.field none 1"],
    "scoringTargets": {
        "BLUE": [
            {"centerXYZ": [1.8, 0.0, 0.734], "mode": "place", "pieceKinds": ["piece.sphere-a"], "ferryXY": [4.5, 1.4]},
            {"centerXYZ": [2.4, 3.9, 0.548], "mode": "place", "pieceKinds": ["piece.sphere-a"]},
            {"centerXYZ": [2.4, 3.9, 1.970], "mode": "place", "pieceKinds": ["piece.sphere-a"]},
            {"centerXYZ": [2.4, 3.9, 0.548], "mode": "place", "pieceKinds": ["piece.disc-b"]},
            {"centerXYZ": [2.4, 3.9, 1.970], "mode": "place", "pieceKinds": ["piece.disc-b"]},
        ],
    },
    "endgameTargets": {
        "BLUE": [
            {"key": "thing.step-1 blue 1", "targetXYZ": [6.4, 0.0, 0.0635], "periods": ["TELEOP"], "pointsByPeriod": {"TELEOP": 3.0}, "minReachHeightM": 0.0635, "levelRank": 1, "awardIds": ["award.climb-1"]},
            {"key": "thing.step-2 blue 1", "targetXYZ": [7.6, 1.0, 0.2286], "periods": ["TELEOP"], "pointsByPeriod": {"TELEOP": 6.0}, "minReachHeightM": 0.2286, "levelRank": 2, "awardIds": ["award.climb-2"]},
            {"key": "thing.step-3 blue 1", "targetXYZ": [7.6, 0.0, 0.5588], "periods": ["TELEOP"], "pointsByPeriod": {"TELEOP": 12.0}, "minReachHeightM": 0.5588, "levelRank": 3, "awardIds": ["award.climb-3"]},
        ],
    },
}

specs, dims = enumerate_routine_combinations(scope, catalog, scenario)
assert dims["hasElevatedTargets"] is True
assert dims["hasLowTargets"] is True
assert abs(dims["maxTargetElevationM"] - 1.97) < 1e-4

# Endgame tiers match minReachHeightM (never 1.981 m) and skip unmatched auto bonus.
tiers = {t["levelRank"]: t["minReachHeightM"] for t in dims["endgameTiers"]}
assert tiers == {1: 0.0635, 2: 0.2286, 3: 0.5588}, tiers

# Both low-reach and full-elevation regimes are emitted.
elevs = {s["elevationRegime"] for s in specs}
assert elevs == {"low-reach", "full-elevation"}, elevs

# None of the L1/L2/L3 combinations are falsely pruned as 1.981 m > max_h.
checked = 0
for s in specs:
    bot, beh, err = _build_bot_and_behavior(s, dims, catalog)
    assert err is None, (s["id"], err)
    checked += 1
    if s["elevationRegime"] == "full-elevation":
        assert bot["body"]["maxHeight"]["value"] >= 1.97 + 0.15 - 1e-3, bot["body"]["maxHeight"]
    for inp in bot["inputs"]:
        assert inp["acquireHeight"]["max"] >= 0.45, inp["acquireHeight"]
    for pk, cap in bot["storage"]["capacity"].items():
        assert cap["value"] <= 1, (pk, cap)
    # Place-only targets produce kind=="place" even for small 152.4 mm disc-b.
    for out in bot["outputs"]:
        assert out["kind"] == "place", (s["id"], out)
        assert out["place"]["releaseHeight"]["max"] >= bot["body"]["maxHeight"]["value"] - 1e-3
    if s["endgameTier"] is not None:
        eg_mods = [b for b in beh["behaviors"] if b["module"] == "endgame_climb"]
        assert len(eg_mods) == 1
        assert eg_mods[0]["params"]["start_remaining_s"] > 0, eg_mods[0]
        assert eg_mods[0]["params"]["expected_points"] == s["endgameTier"]["points"], eg_mods[0]
        assert eg_mods[0]["params"]["cycle_points"] > 0, eg_mods[0]
assert checked == len(specs) and checked > 0

# Control: without endgameTargets, overhead clearanceHeightM=1.981 is STILL never used as climb reach.
scen_no_eg = dict(scenario, endgameTargets={})
_, dims_no_eg = enumerate_routine_combinations(scope, catalog, scen_no_eg)
for t in dims_no_eg["endgameTiers"]:
    assert t["minReachHeightM"] < 1.9, t

# Control: without inPlayPossessionLimit, volumetric capacity exceeds 1 for small disc-b.
cat_unlim = dict(catalog, robotLimits={k: v for k, v in catalog["robotLimits"].items() if k != "inPlayPossessionLimit"})
specs_u, dims_u = enumerate_routine_combinations(scope, cat_unlim, scenario)
disc_spec = next(s for s in specs_u if s["pieces"] == ["disc-b"] and s["elevationRegime"] == "full-elevation")
bot_u, _, err_u = _build_bot_and_behavior(disc_spec, dims_u, cat_unlim)
assert err_u is None and bot_u["storage"]["capacity"]["disc-b"]["value"] > 1, bot_u["storage"]["capacity"]
print("V02402_FIX_TESTS_OK")
`;
  const pyRes = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8'});
  assert.equal(pyRes.status, 0, pyRes.stderr);
  assert.match(pyRes.stdout, /V02402_FIX_TESTS_OK/);
});
