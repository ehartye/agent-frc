/**
 * @lane merge
 * @subject scripts/concept_rehearsal.py
 * @subject scripts/concept_study_eval.py
 * @subject scripts/concept-study-kernel.mjs
 * @subject scripts/concept-tournament.mjs
 * @subject scripts/concept-results-page.mjs
 * @subject scripts/concept-showcase.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {resultsPage} from '../scripts/concept-results-page.mjs';
import {renderConceptShowcaseHtml} from '../scripts/concept-showcase.mjs';
import {main as tournamentMain} from '../scripts/concept-tournament.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

test('attribute_match_incidents separates focal vs off-focal failures and emits compact foulMarkers', () => {
  const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(REPO, 'scripts'))})
from concept_rehearsal import attribute_match_incidents

match_qc = {
    "passed": False,
    "failures": [
        {"code": "robot_loop_without_progress", "robot": "R2", "alliance": "RED", "detail": "off-focal loop"},
        {"code": "human_facing_away_from_field", "human": "BLUE-HP", "alliance": "BLUE", "detail": "hp facing"},
        {"code": "alliance_ignored_scoring_area", "alliance": "BLUE", "detail": "alliance miss"},
    ],
}
violations = [
    {"rule": "G404", "robot": "R2", "alliance": "RED", "begin": 12.5, "cost": {"opponent_points": 5}},
    {"rule": "G404", "robot": "R2", "alliance": "RED", "begin": 18.0, "cost": {"opponent_points": 5}},
    {"rule": "G401", "robot": "B1", "alliance": "BLUE", "begin": 30.2, "cost": {"opponent_points": 15}},
    {"rule": "G410", "person": "HP1", "alliance": "RED", "t": 44.0, "cost": {"opponent_points": 2}},
]
multi = attribute_match_incidents(match_qc, violations, "B1", "blue", is_solo=False)
solo = attribute_match_incidents({"passed": False, "failures": [{"code": "alliance_ignored_scoring_area", "alliance": "BLUE", "detail": "solo miss"}]}, [], "B1", "blue", is_solo=True)
print(json.dumps({"multi": multi, "solo": solo}))
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8', windowsHide: true});
  if (res.error?.code === 'ENOENT') {
    if (process.env.FRC_TEST_REQUIRE_LIBRARY === '1') assert.fail('Python required');
    return;
  }
  assert.equal(res.status, 0, res.stderr);
  const {multi, solo} = JSON.parse(res.stdout);

  // Off-focal matchQc + human + alliance failures must NOT fail focal-scoped focalQcPassed.
  assert.equal(multi.focalQcPassed, true);
  assert.equal(multi.fleetQcPassed, false);
  assert.equal(multi.focalViolationCount, 1);
  assert.equal(multi.offFocalViolationCount, 3);
  assert.equal(multi.violationCount, 4);

  const b1 = multi.foulMarkers.find(m => m.robotId === 'B1');
  assert.deepEqual(b1, {robotId: 'B1', side: 'blue', isFocal: true, rule: 'G401', count: 1, points: 15, firstTimeS: 30.2});
  const r2 = multi.foulMarkers.find(m => m.robotId === 'R2');
  assert.deepEqual(r2, {robotId: 'R2', side: 'red', isFocal: false, rule: 'G404', count: 2, points: 10, firstTimeS: 12.5});
  const hp = multi.foulMarkers.find(m => m.robotId === 'HP1');
  assert.deepEqual(hp, {robotId: 'HP1', side: 'red', isFocal: false, rule: 'G410', count: 1, points: 2, firstTimeS: 44});

  // In solo runs, alliance-level failure attributes to the lone focal robot.
  assert.equal(solo.focalQcPassed, false);
  assert.equal(solo.fleetQcPassed, false);
});

test('concept-tournament CLI enforces strictQc forwarding and --strict-qc-all-bots flag', async () => {
  const logs = [];
  const rcHelp = await tournamentMain(['--help'], {log: m => logs.push(m)});
  assert.equal(rcHelp, 0);
  assert.ok(logs.join('\n').includes('--strict-qc-all-bots'));

  // Static contract checks ensuring never `strictQc ?? study.strictQc` and corridorSpeedFactor is forwarded.
  const kernelSrc = readFileSync(path.join(REPO, 'scripts', 'concept-study-kernel.mjs'), 'utf8');
  assert.ok(kernelSrc.includes('Boolean(strictQc || study.strictQc)'));
  assert.ok(kernelSrc.includes('Boolean(strictQcAllBots || study.strictQcAllBots)'));
  assert.ok(!kernelSrc.includes('strictQc ?? study.strictQc'));
  assert.ok(!kernelSrc.includes('checkpointPath'));
  assert.ok(!kernelSrc.includes('studyKey'));
  assert.ok(!kernelSrc.includes('.partial.jsonl'));

  const tourSrc = readFileSync(path.join(REPO, 'scripts', 'concept-tournament.mjs'), 'utf8');
  assert.ok(tourSrc.includes('strictQc:effectiveStrictQc'));
  assert.ok(tourSrc.includes('strictQcAllBots:effectiveStrictQcAllBots'));
  assert.ok(tourSrc.includes("swDoc.kind==='corridorSpeedFactor' && swDoc.target"));
  assert.ok(tourSrc.includes("'--corridor-speed'"));
});

test('evaluate_study gates on focal incidents by default and fails off-focal only with strictQcAllBots', () => {
  const pyCode = `
import json, sys, tempfile
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0, ${JSON.stringify(path.join(REPO, 'scripts'))})
import concept_study_eval as ev

def fake_run_trial(task):
    return {
        "ctxId": task["ctxId"],
        "cid": task["cid"],
        "seed": task["seed"],
        "durationS": 150.0,
        "status": "complete",
        "score": {"blue": 50.0, "red": 40.0},
        "blueRankingPoints": 2.0,
        "redRankingPoints": 0.0,
        "rankingPoints": {"blue": 2.0, "red": 0.0},
        "bonusRankingPoints": {"BLUE": [], "RED": []},
        "awardLines": {"BLUE": {}, "RED": {}},
        "deliveryRoutes": {"ALLOWED": {}, "UNRESOLVED": {}, "VIOLATION": {}},
        "bankedCounts": {},
        "climbs": {},
        "humanShots": 0,
        "humanScored": 0,
        "matchQc": {"passed": False, "failures": [{"code": "robot_loop_without_progress", "robot": "R2", "alliance": "RED", "detail": "off-focal loop"}]},
        "violationCount": 1,
        "focalViolationCount": 0,
        "offFocalViolationCount": 1,
        "foulMarkers": [{"robotId": "R2", "side": "red", "isFocal": False, "rule": "G404", "count": 1, "points": 5.0, "firstTimeS": 10.0}],
        "focalQcPassed": True,
        "fleetQcPassed": False,
        "focalQcFailures": [],
        "offFocalQcFailures": [{"code": "robot_loop_without_progress", "robot": "R2", "alliance": "RED", "detail": "off-focal loop"}],
        "scoreError": None,
        "incompleteRows": [],
        "undecidedSummary": [],
        "rateLimitsInEffect": None,
        "focalRateLimited": False,
        "focalSummary": {"slot": "B1", "captured": 3, "shot": 3, "placed": 0, "banked": 0, "confirmTimeouts": 0},
    }

def fake_basis(req):
    bases = [{"snapshotPath": None, "reading": None, "robots": [{"id": "B1", "alliance": "BLUE", "slot": 1}]}]
    rules = {"season": "synthetic", "game": "Synthetic", "documents": [], "gameInput": {}, "eventContext": {"level": "QUALIFICATION", "events": []}, "reading": None, "modelVersion": 3}
    return bases, {"ctx1": ("B1", 1)}, rules

with tempfile.TemporaryDirectory() as d:
    req = {
        "studyId": "s1", "side": "blue", "mode": "kinematic", "seconds": 150, "seeds": [1],
        "workers": 1, "strictQc": True, "strictQcAllBots": False, "allowViolations": False,
        "contexts": [{"id": "ctx1", "basis": "b", "scenarioPath": str(Path(d) / "sc.json"), "slot": 1}],
        "candidates": [{"id": "candA", "isVariant": False, "conceptDoc": {"id": "cand_a"}, "behaviorPath": None, "overrides": None}],
    }
    with patch.object(ev, "_collect_study_basis", side_effect=fake_basis), patch.object(ev, "_run_single_trial_task", side_effect=fake_run_trial):
        focal_res = ev.evaluate_study(req)
        all_res = ev.evaluate_study({**req, "strictQcAllBots": True})
    def fake_focal_bad(task):
        row = fake_run_trial(task)
        row["focalViolationCount"] = 1
        row["offFocalViolationCount"] = 0
        row["focalQcPassed"] = False
        row["focalQcFailures"] = [{"code": "robot_loop_without_progress", "robot": "B1", "alliance": "BLUE", "detail": "focal loop"}]
        row["offFocalQcFailures"] = []
        row["foulMarkers"] = [{"robotId": "B1", "side": "blue", "isFocal": True, "rule": "G401", "count": 1, "points": 15.0, "firstTimeS": 5.0}]
        return row
    with patch.object(ev, "_collect_study_basis", side_effect=fake_basis), patch.object(ev, "_run_single_trial_task", side_effect=fake_focal_bad):
        focal_bad_res = ev.evaluate_study(req)
print(json.dumps({"focal": focal_res, "allBots": all_res, "focalBad": focal_bad_res}))
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8', windowsHide: true});
  if (res.error?.code === 'ENOENT') {
    if (process.env.FRC_TEST_REQUIRE_LIBRARY === '1') assert.fail('Python required');
    return;
  }
  assert.equal(res.status, 0, res.stderr);
  const {focal, allBots, focalBad} = JSON.parse(res.stdout);

  // Off-focal foul does NOT fail focal-scoped strictQc, DOES emit ecosystemQcWarnings + foulMarkers.
  assert.equal(focal.qcPassed, true);
  assert.equal(focal.qcFailureCount, 0);
  assert.ok(focal.ecosystemQcWarnings?.length >= 1);
  assert.ok(focal.foulMarkers?.some(m => m.robotId === 'R2' && m.isFocal === false));
  assert.equal(focal.cells[0].focalQcPassed, true);
  assert.equal(focal.cells[0].fleetQcPassed, false);

  // Same off-focal foul DOES fail when strictQcAllBots is true.
  assert.equal(allBots.qcPassed, false);
  assert.equal(allBots.qcFailureCount, 1);

  // Focal foul / matchQc failure DOES fail focal-scoped strictQc.
  assert.equal(focalBad.qcPassed, false);
  assert.equal(focalBad.qcFailureCount, 1);
  assert.ok(focalBad.foulMarkers?.some(m => m.robotId === 'B1' && m.isFocal === true));
});

test('resultsPage and renderShowcaseHtml display visible focal and off-focal foul badges', () => {
  const results = {
    schema: 'agent-frc/concept-results@1',
    side: 'blue',
    mode: 'kinematic',
    study: {file: 'study.json', sha256: 'a'.repeat(64)},
    plannedMatches: 2,
    contexts: [{id: 'ctx-1', basis: 'test'}],
    ranking: [
      {id: 'cand-a', concept: 'bot-a', rank: 1, meanMargin: 12, worstMargin: 8, maximumRegret: 0, margins: {'ctx-1': 12}, featureCount: 2, pareto: true},
    ],
    ecosystemQcWarnings: ['cand-a @ ctx-1 seed 1 recorded 1 off-focal native rule violation(s)'],
    foulMarkers: [
      {robotId: 'B1', side: 'blue', isFocal: true, rule: 'G401', count: 1, points: 15, firstTimeS: 10},
      {robotId: 'R2', side: 'red', isFocal: false, rule: 'G404', count: 2, points: 10, firstTimeS: 20},
    ],
    comparison: {
      cells: [
        {
          context: 'ctx-1',
          role: 'cand-a',
          foulMarkers: [
            {robotId: 'B1', side: 'blue', isFocal: true, rule: 'G401', count: 1, points: 15, firstTimeS: 10},
            {robotId: 'R2', side: 'red', isFocal: false, rule: 'G404', count: 2, points: 10, firstTimeS: 20},
          ],
        },
      ],
    },
  };
  const pageHtml = resultsPage(results);
  assert.match(pageHtml, /Foul · B1 \(focal\)/);
  assert.match(pageHtml, /Foul · R2 \(off-focal\)/);
  assert.match(pageHtml, /ecosystem-qc-warnings/);

  const showcaseHtml = renderConceptShowcaseHtml({
    seasonLabel: 'Synthetic',
    title: 'Test Showcase',
    candidates: [{id: 'cand-a', name: 'Cand A', concept: 'bot-a', rank: 1, meanMargin: 12, worstMargin: 8}],
    runs: [
      {
        id: 'run-1',
        title: 'Cand A vs Field',
        mode: 'kinematic',
        score: {blue: 50, red: 38},
        candidates: [{id: 'cand-a', name: 'Cand A'}],
        focalSlot: 'B1',
        foulMarkers: [
          {robotId: 'R2', side: 'red', isFocal: false, rule: 'G404', count: 1, points: 5, firstTimeS: 15},
        ],
      },
    ],
    hasSelection: false,
    hasReplays: true,
  });
  assert.match(showcaseHtml, /Foul · R2 \(off-focal\)/);
  assert.match(showcaseHtml, /data-foul-scope="off-focal"/);
});
