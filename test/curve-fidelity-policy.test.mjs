/** @lane merge
 * @subject scripts/concept_rehearsal.py
 * @subject scripts/kickoff-knees.mjs
 * @subject scripts/kickoff-checkpoints.mjs
 * @subject scripts/kickoff-storyboard.mjs
 * @subject scripts/concept-tournament.mjs
 * @subject scripts/concept-results-page.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {analyzeMotionCurve, extractCurvesFromStudy, verifyMotionNarrative} from '../scripts/kickoff-knees.mjs';
import {
  MOTIONS_CATALOG_SCHEMA,
  writeMotionNarratives,
  writeMotionScope,
} from '../scripts/kickoff-checkpoints.mjs';
import {
  STORYBOARD_STYLE,
  loadKickoffCheckpoints,
  renderCheckpointSectionsHtml,
  renderCurveSvg,
} from '../scripts/kickoff-storyboard.mjs';
import {analyzeTournament} from '../scripts/concept-tournament.mjs';
import {resultsPage} from '../scripts/concept-results-page.mjs';
import {runConceptRehearsal} from '../scripts/concept-rehearsal.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PYTHON = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

const KINEMATIC_TOOLTIP =
  'Cycle-clock screen (10 Hz 2D solid-OBB + piece conservation + native Referee); omits wheel slip, inertia, ramp pitch, and pushing — confirm cliffs in 3D';
const PHYSICS3D_TOOLTIP =
  '250 Hz 3D rigid-body &amp; contact dynamics; omits battery sag, thermal derating, and worn-carpet calibration unless coupled';

test('concept_rehearsal.py study --help exposes --mode, --workers, --strict-qc, and --text', () => {
  // Catches missing multi-fidelity sweep CLI flags on the study subcommand.
  const res = runConceptRehearsal(['study', '--help']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /--mode\s+\{kinematic,physics3d\}/);
  assert.match(res.stdout, /--workers/);
  assert.match(res.stdout, /--strict-qc/);
  assert.match(res.stdout, /--text/);
});

test('concept_rehearsal.py study --sweep computes paired-seed seBluePoints, mode stamp, and strict-qc exit code', () => {
  // Catches hardcoded kinematic mode, missing paired-seed SE, unpicklable Windows worker, or ignored --strict-qc failures.
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'curve-study-py-'));
  try {
    const outKin = path.join(tmp, 'kin.json');
    const outPhys = path.join(tmp, 'phys.json');
    const outFail = path.join(tmp, 'fail.json');
    const pyCode = `
import io, json, pickle, sys
from contextlib import redirect_stdout
from pathlib import Path

sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
import concept_rehearsal as cr

# Verify top-level worker is picklable for Windows ProcessPoolExecutor.
assert len(pickle.dumps(cr._run_study_task)) > 0

calls = []
def fake_load(scenario, mode, seconds, overrides, swaps, seed, *args, **kwargs):
    calls.append((mode, seed, list(overrides)))
    val = float(overrides[-1].split("=")[-1])
    base = 20.0 + 10.0 * val
    delta = {1: -2.0, 2: 0.0, 3: 2.0}.get(seed, 0.0)
    qc_passed = not (mode == "physics3d" and val >= 5.0 and seed == 2)
    return {
        "scenarioId": "synthetic",
        "summary": {
            "mode": mode,
            "blueMatchPoints": base + delta,
            "redMatchPoints": 15.0,
            "violationCount": 0,
            "timeDiagnostics": {},
            "matchQc": {"passed": qc_passed, "status": "PASS" if qc_passed else "FAIL", "failureCount": 0 if qc_passed else 1, "failures": []},
        },
    }

cr._load_scenario_and_run = fake_load

buf1 = io.StringIO()
with redirect_stdout(buf1):
    rc1 = cr.main(["study", "--scenario", "dummy.json", "--mode", "kinematic", "--sweep", "B1:drive.topSpeed.value=2,4", "--seeds", "3", "--json-out", ${JSON.stringify(outKin)}])
assert rc1 == 0, rc1

buf2 = io.StringIO()
with redirect_stdout(buf2):
    rc2 = cr.main(["study", "--scenario", "dummy.json", "--mode", "physics3d", "--sweep", "B1:drive.topSpeed.value=2,4", "--seeds", "3", "--text", "--json-out", ${JSON.stringify(outPhys)}])
assert rc2 == 0, rc2

# Failing control: --strict-qc exits non-zero when a focal physics3d run fails QC.
buf3 = io.StringIO()
with redirect_stdout(buf3):
    rc3 = cr.main(["study", "--scenario", "dummy.json", "--mode", "physics3d", "--strict-qc", "--sweep", "B1:drive.topSpeed.value=4,5", "--seeds", "3", "--json-out", ${JSON.stringify(outFail)}])

print(json.dumps({
    "rc1": rc1,
    "rc2": rc2,
    "rc3": rc3,
    "textOut": buf2.getvalue(),
    "kin": json.loads(Path(${JSON.stringify(outKin)}).read_text(encoding="utf-8")),
    "phys": json.loads(Path(${JSON.stringify(outPhys)}).read_text(encoding="utf-8")),
    "fail": json.loads(Path(${JSON.stringify(outFail)}).read_text(encoding="utf-8")),
    "modesSeen": sorted(set(c[0] for c in calls)),
}))
`;
    const run = spawnSync(PYTHON, ['-c', pyCode], {encoding: 'utf8', windowsHide: true});
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const data = JSON.parse(run.stdout);
    assert.deepEqual(data.modesSeen, ['kinematic', 'physics3d']);
    assert.equal(data.kin.mode, 'kinematic');
    assert.equal(data.kin.strictQcPassed, true);
    assert.equal(data.kin.results[0].meanBluePoints, 40);
    // Sample SE of [38, 40, 42] is sqrt(4 / 3) = 1.155
    assert.ok(Math.abs(data.kin.results[0].seBluePoints - 1.155) < 0.01);
    assert.deepEqual(data.kin.results[0].seedBlueScores, [38, 40, 42]);
    assert.equal(data.kin.results[0].qcFailures, 0);

    assert.equal(data.phys.mode, 'physics3d');
    assert.match(data.textOut, /mode=physics3d/);

    // Failing control: --strict-qc exits 1 and flags strictQcPassed=false + qcFailures=1
    assert.equal(data.rc3, 1);
    assert.equal(data.fail.strictQcPassed, false);
    assert.equal(data.fail.results[0].qcFailures, 0);
    assert.equal(data.fail.results[1].qcFailures, 1);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

test('analyzeMotionCurve resists early 3D jitter via 3-pt smoothing + Kneedle, gates flat_within_noise, and rejects mixed modes', () => {
  // Catches premature knee selection on noisy dips, false knees on flat curves within SE, and Tier-1/Tier-2 pooling.
  const jitteryCurve = analyzeMotionCurve({
    id: 'noisy-speed',
    pointer: '/drive/topSpeed/value',
    label: 'Drive top speed',
    unit: 'm/s',
    betterDirection: 'higher',
    mode: 'physics3d',
    points: [
      {value: 2.5, meanPts: 30, sePts: 1.5},
      {value: 3.5, meanPts: 45, sePts: 1.5},
      {value: 4.0, meanPts: 44, sePts: 1.5}, // 1-point noise dip
      {value: 5.0, meanPts: 64, sePts: 1.5}, // true knee
      {value: 6.0, meanPts: 66, sePts: 1.5},
      {value: 7.0, meanPts: 67, sePts: 1.5},
    ],
  });
  assert.equal(jitteryCurve.mode, 'physics3d');
  assert.equal(jitteryCurve.kneeStatus, 'resolved');
  assert.equal(jitteryCurve.kneeValue, 5);
  assert.deepEqual(jitteryCurve.kneeBand, [4, 6]);

  // Flat-within-noise SE gating: totalGain = 2.0 <= 1.5 * 2.0 (3.0)
  const flatCurve = analyzeMotionCurve({
    id: 'flat-accel',
    pointer: '/drive/accel/value',
    label: 'Drive accel',
    unit: 'm/s2',
    mode: 'physics3d',
    points: [
      {value: 3.0, meanPts: 50.0, sePts: 2.0},
      {value: 4.5, meanPts: 51.2, sePts: 2.0},
      {value: 6.0, meanPts: 52.0, sePts: 2.0},
      {value: 7.5, meanPts: 51.5, sePts: 2.0},
    ],
  });
  assert.equal(flatCurve.kneeStatus, 'flat_within_noise');
  assert.equal(Array.isArray(flatCurve.kneeBand) && flatCurve.kneeBand.length === 2, true);

  // Failing control (Guardrail 5): mixing kinematic and physics3d points on one curve throws.
  assert.throws(
    () =>
      analyzeMotionCurve({
        id: 'mixed-tier',
        pointer: '/drive/topSpeed/value',
        points: [
          {value: 3.0, meanPts: 30, mode: 'kinematic'},
          {value: 4.5, meanPts: 52, mode: 'physics3d'},
        ],
      }),
    /mixes incompatible simulation modes/i,
  );
  assert.throws(
    () =>
      analyzeMotionCurve({
        id: 'mixed-engine-declared',
        pointer: '/drive/topSpeed/value',
        mode: 'kinematic',
        points: [
          {value: 3.0, meanPts: 30, engine: 'mujoco'},
          {value: 4.5, meanPts: 52, engine: 'mujoco'},
        ],
      }),
    /mixes incompatible simulation modes/i,
  );
});

test('extractCurvesFromStudy carries seBluePoints -> sePts and studyDoc.mode -> curve.mode', () => {
  // Catches dropped SE error bars or dropped mode stamps when converting study sweep outputs into curves.
  const studySweepDoc = {
    scenario: 'synthetic.json',
    mode: 'physics3d',
    axis: 'B1:drive.topSpeed.value',
    seeds: 5,
    results: [
      {value: 3.0, meanBluePoints: 30, seBluePoints: 1.4},
      {value: 4.0, meanBluePoints: 50, seBluePoints: 1.2},
      {value: 5.0, meanBluePoints: 62, seBluePoints: 1.1},
      {value: 6.0, meanBluePoints: 64, seBluePoints: 1.3},
    ],
  };
  const curves = extractCurvesFromStudy(studySweepDoc);
  assert.equal(curves.length, 1);
  assert.equal(curves[0].mode, 'physics3d');
  assert.equal(curves[0].points[0].sePts, 1.4);
  assert.equal(curves[0].kneeStatus, 'resolved');
});

test('writeMotionNarratives rejects mixed-mode pre-analyzed curves, normalizes mode/kneeStatus, and preserves routineCombination mode', () => {
  // Catches Guardrail 5 bypass on pre-analyzed curves or dropped mode metadata in motion-narratives.json.
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'curve-cp2-'));
  try {
    const kdir = path.join(tmp, 'kickoff');
    mkdirSync(kdir, {recursive: true});
    const catPath = path.join(kdir, 'motions-catalog.json');
    writeFileSync(
      catPath,
      JSON.stringify({
        schema: MOTIONS_CATALOG_SCHEMA,
        season: 'synthetic',
        motions: [{id: 'cycle-high', kind: 'scoring', title: 'Cycle High'}],
      }),
    );
    const scope = writeMotionScope({
      outPath: path.join(kdir, 'motion-scope.json'),
      catalogFile: catPath,
      actorKind: 'students',
      who: 'Strategy Lead',
      rationale: 'Analyze cycle speed.',
      decisions: [{motionId: 'cycle-high', disposition: 'analyze', reason: 'Primary scorer.'}],
    });
    const ev = path.join(kdir, 'ev.json');
    writeFileSync(ev, '{}\n');

    // Failing control: pre-analyzed curve mixing modes is rejected.
    assert.throws(
      () =>
        writeMotionNarratives({
          outPath: path.join(kdir, 'motion-narratives.json'),
          motionScopeFile: scope.outPath,
          studies: [
            {
              motionId: 'cycle-high',
              title: 'Cycle speed',
              evidenceFiles: [ev],
              curves: [
                {
                  id: 'speed',
                  pointer: '/drive/topSpeed/value',
                  kneeValue: 4.5,
                  kneeIndex: 1,
                  points: [
                    {value: 3.0, meanPts: 30, mode: 'kinematic'},
                    {value: 4.5, meanPts: 55, mode: 'physics3d'},
                  ],
                },
              ],
              narrative: {
                summary: 'Speed rises.',
                diminishingReturns: [{curveId: 'speed', pointer: '/drive/topSpeed/value', thresholdValue: 4.5, takeaway: 'Knee.'}],
                archetypeImplications: 'Target 4.5.',
              },
            },
          ],
        }),
      /mixes incompatible simulation modes/i,
    );

    // Valid pre-analyzed curve missing mode/kneeStatus gets normalized; routineCombination mode preserved.
    const nar = writeMotionNarratives({
      outPath: path.join(kdir, 'motion-narratives.json'),
      motionScopeFile: scope.outPath,
      studies: [
        {
          motionId: 'cycle-high',
          title: 'Cycle speed',
          evidenceFiles: [ev],
          curves: [
            {
              id: 'speed',
              pointer: '/drive/topSpeed/value',
              kneeValue: 4.5,
              kneeIndex: 1,
              points: [
                {value: 3.0, meanPts: 30, sePts: 0},
                {value: 4.5, meanPts: 55, sePts: 0},
                {value: 6.0, meanPts: 57, sePts: 0},
              ],
            },
          ],
          narrative: {
            summary: 'Speed rises.',
            diminishingReturns: [{curveId: 'speed', pointer: '/drive/topSpeed/value', thresholdValue: 4.5, takeaway: 'Knee.'}],
            archetypeImplications: 'Target 4.5.',
          },
        },
      ],
      routineCombinations: [
        {id: 'combo-a', title: 'Combo A', mode: 'physics3d', totalSoloPts: 64, replayRunId: 'combo-a-3d'},
      ],
    });
    const savedCurve = nar.document.studies[0].curves[0];
    assert.equal(savedCurve.mode, 'kinematic');
    assert.equal(savedCurve.kneeStatus, 'resolved');
    assert.deepEqual(savedCurve.kneeBand, [3, 6]);
    assert.equal(nar.document.routineCombinations[0].mode, 'physics3d');
    assert.equal(verifyMotionNarrative(nar.document.studies[0]).ok, true);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

test('renderCurveSvg and CP2 routine combinations render engine pills, scope tooltips, and flat_within_noise callout', () => {
  // Catches missing engine validity pills, wrong tooltips, or over-claimed knees on flat-within-noise curves.
  assert.match(STORYBOARD_STYLE, /\.cp-engine-pill--kinematic/);
  assert.match(STORYBOARD_STYLE, /\.cp-engine-pill--physics3d/);

  const kinCurve = analyzeMotionCurve({
    id: 'kin-speed',
    pointer: '/drive/topSpeed/value',
    label: 'Drive Speed',
    unit: 'm/s',
    mode: 'kinematic',
    points: [
      {value: 3.0, meanPts: 25, sePts: 0},
      {value: 4.5, meanPts: 52, sePts: 0},
      {value: 6.0, meanPts: 55, sePts: 0},
    ],
  });
  const kinHtml = renderCurveSvg(kinCurve);
  assert.match(kinHtml, /class="cp-engine-pill cp-engine-pill--kinematic"/);
  assert.match(kinHtml, /data-engine="kinematic"/);
  assert.ok(kinHtml.includes('Kinematic · Solid-OBB'));
  assert.ok(kinHtml.includes(KINEMATIC_TOOLTIP));
  assert.match(kinHtml, /data-knee-line="true"/);
  assert.equal(kinHtml.includes('Flat within noise (±SE)'), false);

  const flatPhysCurve = analyzeMotionCurve({
    id: 'phys-flat',
    pointer: '/drive/accel/value',
    label: 'Drive Accel',
    unit: 'm/s2',
    mode: 'physics3d',
    points: [
      {value: 3.0, meanPts: 50, sePts: 2.5},
      {value: 4.5, meanPts: 51, sePts: 2.5},
      {value: 6.0, meanPts: 52, sePts: 2.5},
      {value: 7.5, meanPts: 51, sePts: 2.5},
    ],
  });
  const flatHtml = renderCurveSvg(flatPhysCurve);
  assert.match(flatHtml, /class="cp-engine-pill cp-engine-pill--physics3d"/);
  assert.match(flatHtml, /data-engine="physics3d"/);
  assert.ok(flatHtml.includes('3D Physics · MuJoCo'));
  assert.ok(flatHtml.includes(PHYSICS3D_TOOLTIP));
  assert.ok(flatHtml.includes('Flat within noise (±SE)'));
  assert.equal(flatHtml.includes('data-knee-line="true"'), false);

  // CP2 Routine Combination row renders physics3d engine pill when rc.mode === 'physics3d'
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'curve-sb-'));
  try {
    const kdir = path.join(tmp, 'kickoff');
    mkdirSync(kdir, {recursive: true});
    writeFileSync(
      path.join(kdir, 'motion-narratives.json'),
      JSON.stringify({
        schema: 'agent-frc/kickoff-motion-narratives@1',
        studies: [],
        routineCombinations: [
          {id: 'combo-3d', title: '3D Combo', mode: 'physics3d', totalSoloPts: 72, replayRunId: 'combo-3d-run'},
        ],
      }),
    );
    const state = loadKickoffCheckpoints({kickoffDir: kdir});
    const html = renderCheckpointSectionsHtml(state, {hasReplays: true});
    assert.ok(html.includes('3D Physics · MuJoCo'));
    assert.match(html, /data-param="combo-3d"[^>]*data-engine="physics3d"/);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

test('analyzeTournament refuses mixed-mode cells and resultsPage renders engine pills gracefully with or without mode', () => {
  // Catches Guardrail 5 violation in tournament ranking tables and missing/crashing engine pills in resultsPage.
  assert.throws(
    () =>
      analyzeTournament({
        baseRoles: [{id: 'A'}, {id: 'B'}],
        contexts: [{id: 'c1'}],
        cells: [
          {role: 'A', context: 'c1', margin: 10, mode: 'kinematic'},
          {role: 'B', context: 'c1', margin: 8, mode: 'physics3d'},
        ],
      }),
    /Cannot pool mixed-mode study cells/i,
  );

  const baseDoc = {
    schema: 'agent-frc/concept-results@1',
    study: {file: 'study.json', sha256: 'a'.repeat(64)},
    side: 'blue',
    plannedMatches: 6,
    leaderDecidedBy: 'meanMargin',
    ranking: [{rank: 1, id: 'A', concept: 'bot-a', meanMargin: 10, worstMargin: 8, maximumRegret: 0}],
    contexts: [{id: 'c1', basis: 'base'}],
    competitiveRanges: [
      {
        role: 'A',
        pointer: '/drive/topSpeed/value',
        label: 'assumed',
        base: 4.5,
        runnerUp: 'B',
        runnerUpMeanMargin: 6,
        range: [4.0, 5.0],
        breakEven: {low: 3.5, high: null},
        margins: [
          {value: 3.5, meanMargin: 5, competitive: false},
          {value: 4.5, meanMargin: 10, competitive: true},
          {value: 5.0, meanMargin: 11, competitive: true},
        ],
      },
    ],
  };

  // Physics3d resultsPage renders 3D Physics pill in both metadata line and #sweeps figure
  const html3d = resultsPage({...baseDoc, mode: 'physics3d'});
  assert.ok(html3d.includes('3D Physics · MuJoCo'));
  assert.ok(html3d.includes(PHYSICS3D_TOOLTIP));
  assert.match(html3d, /<figure data-engine="physics3d">/);

  // Older concept-results@1 JSON omitting mode renders gracefully with Kinematic fallback pill
  const htmlLegacy = resultsPage(baseDoc);
  assert.ok(htmlLegacy.includes('Kinematic · Solid-OBB'));
  assert.ok(htmlLegacy.includes(KINEMATIC_TOOLTIP));
  assert.match(htmlLegacy, /<figure data-engine="kinematic">/);
});
