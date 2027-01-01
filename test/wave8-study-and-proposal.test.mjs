/** @lane merge */
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {analyzeTournament, tCritical95} from '../scripts/concept-tournament.mjs';
import {workflowRows} from '../scripts/project-layout.mjs';
import {ROLE_SELECTION_SCHEMA, writeRoleSelection} from '../scripts/role-select.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

test('Wave 8: Student-t CI, noise-aware fragility, interpolated break-even, unusedAxis, and sameAsFocal split', () => {
  assert.equal(tCritical95(2), 4.303);
  assert.ok(tCritical95(2) > 4.0);

  const baseRoles = [{id: 'alpha'}, {id: 'beta'}];
  const contexts = [
    {id: 'c1@partner:mid', partnerSet: 'mid'},
    {id: 'c1@partner:strong', partnerSet: 'strong', baseOnly: true},
    {id: 'c1@partner:same', partnerSet: 'same', baseOnly: true},
  ];
  const partnerSets = [
    {id: 'mid', basis: 'mid partners', sameAsFocal: false},
    {id: 'strong', basis: 'strong partners', sameAsFocal: false},
    {id: 'same', basis: 'same role', sameAsFocal: true},
  ];
  const cells = [
    {role: 'alpha', context: 'c1@partner:mid', margin: 30, trials: [
      {seed: 1, status: 'complete', score: {blue: 60, red: 30}, focalSummary: {captured: 8, shot: 8, placed: 0}},
      {seed: 2, status: 'complete', score: {blue: 62, red: 32}, focalSummary: {captured: 8, shot: 8, placed: 0}},
      {seed: 3, status: 'complete', score: {blue: 58, red: 28}, focalSummary: {captured: 8, shot: 8, placed: 0}},
    ]},
    {role: 'beta', context: 'c1@partner:mid', margin: 20, trials: [
      {seed: 1, status: 'complete', score: {blue: 50, red: 30}},
      {seed: 2, status: 'complete', score: {blue: 52, red: 32}},
      {seed: 3, status: 'complete', score: {blue: 48, red: 28}},
    ]},
    {role: 'alpha', context: 'c1@partner:strong', margin: 35, trials: [
      {seed: 1, status: 'complete', score: {blue: 65, red: 30}},
      {seed: 2, status: 'complete', score: {blue: 67, red: 32}},
      {seed: 3, status: 'complete', score: {blue: 63, red: 28}},
    ]},
    {role: 'beta', context: 'c1@partner:strong', margin: 24, trials: [
      {seed: 1, status: 'complete', score: {blue: 54, red: 30}},
      {seed: 2, status: 'complete', score: {blue: 56, red: 32}},
      {seed: 3, status: 'complete', score: {blue: 52, red: 28}},
    ]},
    {role: 'alpha', context: 'c1@partner:same', margin: 120, trials: [
      {seed: 1, status: 'complete', score: {blue: 150, red: 30}},
      {seed: 2, status: 'complete', score: {blue: 150, red: 30}},
      {seed: 3, status: 'complete', score: {blue: 150, red: 30}},
    ]},
    {role: 'beta', context: 'c1@partner:same', margin: 20, trials: [
      {seed: 1, status: 'complete', score: {blue: 50, red: 30}},
      {seed: 2, status: 'complete', score: {blue: 50, red: 30}},
      {seed: 3, status: 'complete', score: {blue: 50, red: 30}},
    ]},
    // Variant for break-even interpolation (alpha at value 2 -> 30, value 4 -> 10, beta is 20 -> crossing ~3.0)
    {role: 'alpha@/outputs/0/secondsPerPiece/value=4', context: 'c1@partner:mid', margin: 10, trials: [
      {seed: 1, status: 'complete', score: {blue: 40, red: 30}, focalSummary: {captured: 4, shot: 4, placed: 0}},
      {seed: 2, status: 'complete', score: {blue: 42, red: 32}, focalSummary: {captured: 4, shot: 4, placed: 0}},
      {seed: 3, status: 'complete', score: {blue: 38, red: 28}, focalSummary: {captured: 4, shot: 4, placed: 0}},
    ]},
    // Unused axis variant (identical margin & focal counts)
    {role: 'alpha@/outputs/0/successFraction/value=0.5', context: 'c1@partner:mid', margin: 30, trials: [
      {seed: 1, status: 'complete', score: {blue: 60, red: 30}, focalSummary: {captured: 8, shot: 8, placed: 0}},
      {seed: 2, status: 'complete', score: {blue: 62, red: 32}, focalSummary: {captured: 8, shot: 8, placed: 0}},
      {seed: 3, status: 'complete', score: {blue: 58, red: 28}, focalSummary: {captured: 8, shot: 8, placed: 0}},
    ]},
    // Noisy flip on beta (mean 32 vs alpha 30, but huge seed variance -> withinNoise)
    {role: 'beta@/drive/topSpeed/value=5', context: 'c1@partner:mid', margin: 32, trials: [
      {seed: 1, status: 'complete', score: {blue: 100, red: 30}},
      {seed: 2, status: 'complete', score: {blue: 30, red: 32}},
      {seed: 3, status: 'complete', score: {blue: 56, red: 28}},
    ]},
  ];
  const axes = [
    {baseRole: 'alpha', pointer: '/outputs/0/secondsPerPiece/value', label: 'assumed', base: 2, values: [2, 4]},
    {baseRole: 'alpha', pointer: '/outputs/0/successFraction/value', label: 'assumed', base: 0.9, values: [0.5, 0.9]},
    {baseRole: 'beta', pointer: '/drive/topSpeed/value', label: 'assumed', base: 4, values: [4, 5]},
  ];
  const variants = [
    {id: 'alpha@/outputs/0/secondsPerPiece/value=4', baseRole: 'alpha', pointer: '/outputs/0/secondsPerPiece/value', value: 4, status: 'ok'},
    {id: 'alpha@/outputs/0/successFraction/value=0.5', baseRole: 'alpha', pointer: '/outputs/0/successFraction/value', value: 0.5, status: 'ok'},
    {id: 'beta@/drive/topSpeed/value=5', baseRole: 'beta', pointer: '/drive/topSpeed/value', value: 5, status: 'ok'},
  ];

  const out = analyzeTournament({baseRoles, contexts, cells, axes, variants, partnerSets, referenceCandidate: 'beta'});
  // Single-slot partnerVersatility excludes sameAsFocal (lift = 10 on mid, 11 on strong -> meanLift 10.5, NOT ~40)
  const alphaPv = out.partnerVersatility.candidates.find(c => c.id === 'alpha');
  assert.equal(alphaPv.meanLift, 10.5);
  assert.equal(alphaPv.sameRoleSummary.meanLift, 100);
  assert.equal(alphaPv.byPartnerSet.mid.resolved, true);

  // Interpolated break-even between 2 (margin 30) and 4 (margin 10) vs runner-up 20 => 3
  const rateRange = out.competitiveRanges.find(r => r.pointer === '/outputs/0/secondsPerPiece/value');
  assert.equal(rateRange.interpolatedBreakEven.high, 3);
  assert.deepEqual(rateRange.breakEvenBracket.high, {competitive: 2, failing: 4});

  // Unused axis flagged
  const unusedRange = out.competitiveRanges.find(r => r.pointer === '/outputs/0/successFraction/value');
  assert.equal(unusedRange.unusedAxis, true);

  // Noisy flip separated from confirmed flips
  assert.equal(out.fragility.withinNoiseFlips.length, 1);
  assert.equal(out.fragility.flips.some(f => f.variant === 'beta@/drive/topSpeed/value=5'), false);

  // Unknown referenceCandidate throws loudly
  assert.throws(
    () => analyzeTournament({baseRoles, contexts, cells, partnerSets, referenceCandidate: 'typo-id'}),
    /referenceCandidate "typo-id" does not match/,
  );
});

test('Wave 8: role:select CLI writes LF-only SHA-256-pinned role-selection@1', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-role-select-'));
  try {
    const ev = path.join(dir, 'meta-matrix.json');
    writeFileSync(ev, '{"ok":true}\n', 'utf8');
    const outPath = path.join(dir, 'kickoff', 'role-selection.json');
    const {document} = writeRoleSelection({
      role: 'primary-cycler',
      rationale: 'Selected primary-cycler from meta-matrix evidence.',
      evidenceFiles: [ev],
      outPath,
    });
    assert.equal(document.schema, ROLE_SELECTION_SCHEMA);
    assert.equal(document.evidence.length, 1);
    assert.match(document.evidence[0].sha256, /^[a-f0-9]{64}$/);
    const raw = readFileSync(outPath, 'utf8');
    assert.equal(raw.includes('\r\n'), false);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Wave 8: project-layout workflowRows accepts #anchor and tracked folder links', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-wf-links-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    mkdirSync(path.join(dir, 'docs'), {recursive: true});
    mkdirSync(path.join(dir, 'kickoff', 'proposals'), {recursive: true});
    writeFileSync(path.join(dir, 'kickoff', 'strategy.md'), '# Strategy\n\n## Rules basis\n', 'utf8');
    writeFileSync(path.join(dir, 'kickoff', 'proposals', 'p1.json'), '{}\n', 'utf8');
    writeFileSync(
      path.join(dir, 'docs', 'workflow.md'),
      '# Project workflow\n\n| Agent FRC skill | Project output | Supporting evidence |\n| --- | --- | --- |\n| frc-season-meta | [Strategy](../kickoff/strategy.md#rules-basis) | [Proposals](../kickoff/proposals/) |\n',
      'utf8',
    );
    execFileSync('git', ['-C', dir, 'add', '-A']);
    const rows = workflowRows(dir);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].output[0].file, 'kickoff/strategy.md');
    assert.equal(rows[0].output[0].anchor, 'rules-basis');
    assert.equal(rows[0].evidence[0].file, 'kickoff/proposals');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Wave 8: concept_rehearsal idle/placer hints & proposal_check uncredited-count + per-piece handling', () => {
  const py = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
from concept_rehearsal import bottleneck_hint_from_buckets, _check_graph_connectivity
from proposal_check import check_proposal_against_answers, format_report_text

idle_hint = bottleneck_hint_from_buckets({"idleOrDisabledS": 150.0, "deliverS": 0.0}, activity_count=0, decline_reasons=["score_target: robot outputs ['ranged'] do not match ['place']"])
assert idle_hint.startswith("Idle (150s):"), idle_hint
assert "Balanced loop" not in idle_hint

placer_hint = bottleneck_hint_from_buckets({"travelLoadedS": 45.0}, output_kinds={"place"})
assert "shoot-on-the-move" not in placer_hint, placer_hint

barrier_ignored = bottleneck_hint_from_buckets({"deliverS": 20.0}, refused_corridors=[{"tag": "hub", "reason": "ceiling_zone_blocked", "robotM": 0.5, "marginM": 0.02, "limitM": 0.001}])
assert "Corridor refused" not in barrier_ignored, barrier_ignored

disc = _check_graph_connectivity({"nodes": [{"id": "a"}, {"id": "b"}, {"id": "c"}], "edges": [{"a": "a", "b": "b"}]})
assert len(disc) == 1 and "2 disconnected components" in disc[0], disc

ans = {
  "clock": {"robots_per_alliance": {"si": 3}, "match_end": {"si": 150}, "phases": [{"term": "auto", "start": {"si": 0}, "end": {"si": 15}, "trace": {"rows": ["period.auto"]}}, {"term": "teleop", "start": {"si": 15}, "end": {"si": 150}, "trace": {"rows": ["period.teleop"]}}]},
  "supply": {"supplies": [{"total": True, "most": {"si": 100}}], "routes": [{"id": "r1"}]},
  "scoring": {"awards": [{"pieces": ["piece.disk"], "trace": {"rows": ["ach.goal", "period.teleop"]}}]},
}
prop = {
  "feasibilityAssumptions": {"freeSpeedMps": 4.0, "efficiencyFactor": 0.75, "defaultRoundTripM": 9.0, "autoRoundTripM": 3.0, "defaultHandlingS": 1.0, "handlingPerPieceS": 0.5, "piecesPerTrip": 10},
  "matchLog": {"alliances": [{"alliance": "BLUE", "happened": [{"achievement": "ach.goal", "period": "period.auto", "count": 5}, {"achievement": "ach.goal", "period": "period.teleop", "count": 20}]}]},
}
res = check_proposal_against_answers(ans, prop)
assert any(f["code"] == "uncredited-count" for f in res["findings"]), res["findings"]
assert res["alliances"]["BLUE"]["requiredRobotS"] > 15.0, res["alliances"]["BLUE"]
txt = format_report_text({"title": "T", "proposalId": "p", "season": "yard", "level": "QUALIFICATION", "verdict": "PASS", "officialScore": {}, "incompleteRules": [], "conservation": res})
assert "\\u00b7" not in txt and " - verdict: PASS" in txt, txt
print("WAVE8_PY_OK")
`;
  const run = spawnSync(py, ['-c', script], {encoding: 'utf8', windowsHide: true});
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /WAVE8_PY_OK/);
});

test('proposal_check classifies passive per-second/FMS states as 0 robot-s and balance establishments as 1 piece trip', () => {
  // Failure caught: per-second accrual or FMS activation states falsely triggering clock-exceeded/supply-exceeded,
  // or balance-establishment events slipping past piece/trip conservation.
  const py = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const script = `
import json, sys
from types import SimpleNamespace
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
import proposal_check as pc

ans = {
  "clock": {
    "robots_per_alliance": {"si": 3},
    "match_end": {"si": 150},
    "phases": [
      {"term": "auto", "start": {"si": 0}, "end": {"si": 15}, "trace": {"rows": ["period.auto"]}},
      {"term": "teleop", "start": {"si": 15}, "end": {"si": 150}, "trace": {"rows": ["period.teleop"]}},
    ],
  },
  "supply": {"supplies": [{"total": True, "most": {"si": 20}}], "routes": []},
  "scoring": {
    "awards": [
      {"term": "Balance ownership per second", "achievement": {"actor": "ALLIANCE", "term": "Balance ownership per second"}, "trace": {"rows": ["ach.plate-ownership-sec", "period.teleop"]}},
      {"term": "Balance ownership established", "achievement": {"actor": "ALLIANCE", "term": "Balance ownership established"}, "trace": {"rows": ["ach.plate-ownership-est", "period.teleop"]}},
      {"term": "Panel piece", "pieces": ["piece.block"], "trace": {"rows": ["ach.panel-block", "period.teleop"]}},
    ],
  },
}
# Realistic ownership-second counts + activation state via season_index MUST pass with 0 robot-s for passive rows.
season_idx = {
  "paidPeriods": {
    "ach.plate-ownership-sec": {"period.teleop"},
    "ach.plate-ownership-est": {"period.teleop"},
    "ach.panel-block": {"period.teleop"},
    "ach.mode-active": {"period.teleop"},
    "ach.auto-end-state": {"period.auto"},
  },
  "creditLeadIds": set(),
  "passiveIds": {"ach.plate-ownership-sec", "ach.mode-active", "ach.auto-end-state"},
  "establishmentIds": {"ach.plate-ownership-est"},
  "conditionDependents": {},
  "baseToSplits": {},
}
ok_prop = {
  "matchLog": {
    "alliances": [{
      "alliance": "BLUE",
      "happened": [
        {"achievement": "ach.plate-ownership-sec", "period": "period.teleop", "count": 120},
        {"achievement": "ach.mode-active", "period": "period.teleop", "count": 3},
        {"achievement": "ach.auto-end-state", "period": "period.auto", "count": 1},
        {"achievement": "ach.plate-ownership-est", "period": "period.teleop", "count": 2},
        {"achievement": "ach.panel-block", "period": "period.teleop", "count": 3},
      ],
    }],
  },
}
ok_res = pc.check_proposal_against_answers(ans, ok_prop, season_index=season_idx)
assert ok_res["verdict"] == "PASS", ok_res
assert ok_res["alliances"]["BLUE"]["proposedPieces"] == 5, ok_res["alliances"]["BLUE"]

# Override test: explicit fixedS on a passive achievement must be honored.
ov_prop = {
  **ok_prop,
  "cycleOverrides": {"ach.plate-ownership-sec": {"fixedS": 1.0}},
}
ov_res = pc.check_proposal_against_answers(ans, ov_prop, season_index=season_idx)
assert ov_res["alliances"]["BLUE"]["requiredRobotS"] > ok_res["alliances"]["BLUE"]["requiredRobotS"] + 100.0, ov_res

# Failing control: impossible piece count (non-recycled supply=20) MUST fail supply-exceeded & clock-exceeded.
bad_prop = {
  "matchLog": {
    "alliances": [{
      "alliance": "BLUE",
      "happened": [
        {"achievement": "ach.plate-ownership-sec", "period": "period.teleop", "count": 60},
        {"achievement": "ach.plate-ownership-est", "period": "period.teleop", "count": 15},
        {"achievement": "ach.panel-block", "period": "period.teleop", "count": 120},
      ],
    }],
  },
}
bad_res = pc.check_proposal_against_answers(ans, bad_prop, season_index=season_idx)
codes = {f["code"] for f in bad_res["findings"]}
assert bad_res["verdict"] == "FAIL", bad_res
assert "supply-exceeded" in codes and "clock-exceeded" in codes, bad_res["findings"]

# Fallback answers-only path (season_index=None) also passes realistic ownership-second counts.
fb_res = pc.check_proposal_against_answers(ans, {
  "matchLog": {
    "alliances": [{
      "alliance": "BLUE",
      "happened": [
        {"achievement": "ach.plate-ownership-sec", "period": "period.teleop", "count": 120},
        {"achievement": "ach.plate-ownership-est", "period": "period.teleop", "count": 2},
      ],
    }],
  },
})
assert fb_res["verdict"] == "PASS" and fb_res["alliances"]["BLUE"]["proposedPieces"] == 2, fb_res
print("PROPOSAL_PASSIVE_OK")
`;
  const run = spawnSync(py, ['-c', script], {encoding: 'utf8', windowsHide: true});
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /PROPOSAL_PASSIVE_OK/);
});
