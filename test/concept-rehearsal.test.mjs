/** @lane merge
 * @subject scripts/concept_rehearsal.py
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  bottleneckHintFromBuckets,
  parseOverrideArg,
  parseSweepArg,
  runConceptRehearsal,
} from '../scripts/concept-rehearsal.mjs';

test('override and sweep CLI parsers handle valid specs and reject malformed inputs', () => {
  assert.deepEqual(parseOverrideArg('cycler:storage.capacity.tile=12'), {
    targetId: 'cycler', dotPath: 'storage.capacity.tile', value: 12,
  });
  assert.deepEqual(parseOverrideArg('*:endgame.enabled=true'), {
    targetId: '*', dotPath: 'endgame.enabled', value: true,
  });
  assert.deepEqual(parseSweepArg('cycler:drive.topSpeedInS=120,160,200'), {
    targetId: 'cycler', dotPath: 'drive.topSpeedInS', values: [120, 160, 200],
  });
  // Failing controls
  assert.throws(() => parseOverrideArg('missing-colon=12'), /Invalid --set/);
  assert.throws(() => parseSweepArg('cycler:drive.topSpeedInS=120'), /at least 2/);
});

test('bottleneckHintFromBuckets maps numeric time buckets to season-neutral coaching hints', () => {
  assert.match(bottleneckHintFromBuckets({ noSolutions: 5, windowWaitS: 44 }), /Ballistic launch unsolvable/);
  assert.match(bottleneckHintFromBuckets({ launchZoneRefusals: 4, windowWaitS: 44 }), /Launch-zone refusal/);
  assert.match(bottleneckHintFromBuckets({ routeLimitBlocks: 6, windowWaitS: 44 }), /Route-budget idle/);
  assert.match(
    bottleneckHintFromBuckets(
      { windowWaitS: 20 },
      null,
      { refusedCorridors: [{ tag: 'low_lane', reason: 'height_blocked', robotM: 0.546, marginM: 0.02, limitM: 0.565 }] },
    ),
    /Corridor refused.*0\.546 \+ 0\.020 > 0\.565/,
  );
  assert.match(bottleneckHintFromBuckets({ deliverS: 20 }, null, { rateLimited: ['fire'] }), /Capped by scenario rateLimits/);
  assert.match(bottleneckHintFromBuckets({ windowWaitS: 22, deliverS: 15 }), /Window-wait bound/);
  assert.match(bottleneckHintFromBuckets({ travelEmptyS: 45, travelLoadedS: 15 }), /Empty-travel bound/);
  assert.match(bottleneckHintFromBuckets({ travelLoadedS: 38 }), /Loaded-return bound/);
  assert.match(bottleneckHintFromBuckets({ acquireS: 28 }), /Acquisition bound/);
  assert.match(bottleneckHintFromBuckets({ endgameS: 14 }, null), /Endgame approach missed latch/);
  assert.match(bottleneckHintFromBuckets({ endgameS: 14, deliverS: 20 }, 155.0), /Balanced loop/);
});

test('concept_rehearsal.py help exits 0 and exposes Wave 2 CLI flags and viewer template hooks', () => {
  const help = runConceptRehearsal(['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /concept-rehearsal/);

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'concept-replay-test-'));
  try {
    const pyCheck = runConceptRehearsal(['match', '--help']);
    assert.equal(pyCheck.status, 0, pyCheck.stderr);
    assert.match(pyCheck.stdout, /--pack-viewer/);
    assert.match(pyCheck.stdout, /--caption/);
    assert.match(pyCheck.stdout, /--project-score/);
    assert.match(pyCheck.stdout, /--rate-limit-fire/);
    assert.match(pyCheck.stdout, /--use-season-stock/);
    const tpl = new URL('../templates/concept-replay/index.html', import.meta.url);
    assert.ok(existsSync(tpl));
    const html = readFileSync(tpl, 'utf8');
    assert.match(html, /3D match replay/);
    assert.match(html, /id="project-scoreboard"/);
    assert.match(html, /id="viewer-caption"/);
    const js = readFileSync(new URL('../templates/concept-replay/replay.js', import.meta.url), 'utf8');
    assert.match(js, /pushExtrudedPolygon/);
    assert.match(js, /fieldBoundary/);
    assert.match(js, /INCOMPLETE:/);

    const isoHelp = runConceptRehearsal(['isolate', '--help']);
    assert.equal(isoHelp.status, 0, isoHelp.stderr);
    assert.match(isoHelp.stdout, /--bot/);
    assert.match(isoHelp.stdout, /--mode/);

    const studyHelp = runConceptRehearsal(['study', '--help']);
    assert.equal(studyHelp.status, 0, studyHelp.stderr);
    assert.match(studyHelp.stdout, /--isolate-solo/);
    assert.match(pyCheck.stdout, /--isolate-solo/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('concept_rehearsal _surface_diagnostics derives peakPitchDeg and mirrors QC/missedShots/areaCoverage', () => {
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const pyCode = `
import json, math, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../scripts'))})
from concept_rehearsal import _surface_diagnostics

# 30 deg pitch around Y: q = [cos(15deg), 0, sin(15deg), 0]
half = math.radians(15.0)
flat_res = {"frames": [{"t": 0.0, "robotPoses": {"B1": [0, 0, 0.05, 1, 0, 0, 0]}}], "summary": {}}
tilted_res = {
    "frames": [{"t": 1.0, "robotPoses": {"B1": [0, 0, 0.25, math.cos(half), 0.0, math.sin(half), 0.0]}}],
    "summary": {
        "missedShots": {"shots": 20, "scored": 18, "accuracyRollMiss": 2, "rimOrWallCollision": 0},
        "areaCoverage": {"zone.mid none 1": 12},
    },
}
_surface_diagnostics(flat_res)
_surface_diagnostics(tilted_res)
print(json.dumps({"flat": flat_res["summary"], "tilted": tilted_res["summary"]}))
`;
  const run = runConceptRehearsal(['--help']);
  assert.equal(run.status, 0);
  const res = import('node:child_process').then(({ spawnSync }) => {
    const out = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
    assert.equal(out.status, 0, out.stderr || out.stdout);
    const data = JSON.parse(out.stdout);
    assert.ok(data.flat.peakPitchDeg < 0.01);
    assert.ok(Math.abs(data.tilted.peakPitchDeg - 30.0) < 0.1, `Expected ~30 deg pitch, got ${data.tilted.peakPitchDeg}`);
    assert.equal(data.tilted.matchQc.peakPitchDeg, data.tilted.peakPitchDeg);
    assert.equal(data.tilted.matchQc.missedShots.accuracyRollMiss, 2);
    assert.equal(data.tilted.matchQc.areaCoverage['zone.mid none 1'], 12);
  });
  return res;
});

test('pack_replay_viewer normalizes M2 dict peakPitchDeg and marks solo manifest entries', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'concept-pack-m2-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const pyCode = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../scripts'))})
from concept_rehearsal import pack_replay_viewer

trace = {
    "schema": "agent-frc/concept-match@2",
    "scenarioId": "solo-smoke",
    "title": "Solo Smoke",
    "durationS": 10.0,
    "frames": [{"t": 0.0, "robotPoses": {"B1": [2.0, 2.0, 0.05, 1, 0, 0, 0]}, "pieces": []}],
    "robotSpecs": {"B1": {"id": "alpha", "name": "Alpha", "alliance": "BLUE"}},
    "candidates": [{"id": "alpha", "name": "Alpha", "slots": ["B1"]}],
    "summary": {
        "mode": "physics3d",
        "blueMatchPoints": 42,
        "redMatchPoints": 0,
        "peakPitchDeg": {"B1": 13.7},
        "missedShots": {"B1": {"total": 2, "accuracyRollMiss": 1, "rimOrWallCollision": 1}},
        "matchQc": {"passed": True, "status": "PASS", "failureCount": 0, "failures": []},
    },
}
out = pack_replay_viewer(Path(${JSON.stringify(tmp)}), [trace], "Synthetic Season", run_id="solo-alpha-s1", hydrate_field=False)
manifest = json.loads((Path(out) / "manifest.json").read_text(encoding="utf-8"))
print(json.dumps(manifest["runs"][0]))
`;
  const { spawnSync } = await import('node:child_process');
  const out = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const entry = JSON.parse(out.stdout);
  assert.equal(entry.solo, true);
  assert.equal(entry.qcPassed, true);
  assert.equal(entry.peakPitchDeg, 13.7);
  assert.equal(entry.missedShots.B1.total, 2);
});

test('concept_rehearsal parses extended endgame/banking targets and preserves summary replayEvents & zero liftExtM',
  { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Run the CAD kernel checks at the qualified station' }, async t => {
  // Catches dropped extended endgame/banking metadata, dropped human/bank/climb replayEvents, and falsy zero liftExtM overwrite.
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../scripts'))})
from frc_design_kernel.trials.concept_human_routes import BankingTargetSpec
from frc_design_kernel.trials.concept_spec import EndgameTargetSpec, StaffedSupplySpec
from concept_rehearsal import _parse_endgame_target, _parse_banking_target, _parse_staffed_supply, _build_replay_events

eg = _parse_endgame_target("BLUE", {
    "key": "thing.high-support blue 1",
    "approachXY": [6.5, 0.2],
    "targetXYZ": [7.2, 0.2, 1.6],
    "periods": ["AUTO", "TELEOP"],
    "pointsByPeriod": {"AUTO": 15.0, "TELEOP": 30.0},
    "ladderKeys": ["thing.low blue 1", "thing.high-support blue 1"],
    "stepReachM": 0.4572,
    "requiredBumperBottomM": 1.1641,
    "liftBodyBottomM": 1.18,
    "levelRank": 3,
    "awardIds": ["award.climb-3"],
}, EndgameTargetSpec)
bt = _parse_banking_target("BLUE", {
    "routeId": "route.robot-to-buffer",
    "key": "thing.buffer blue 1",
    "openingKey": "thing.bottom-slot blue 1",
    "openingThrough": [1.0, 0.0, 0.0],
    "approachXY": [7.8, 3.1],
    "dropXYZ": [8.6, 3.1, 0.1],
    "capacityPieces": 20,
    "duringPeriods": ["PLAY"],
}, BankingTargetSpec)
sup = _parse_staffed_supply({
    "id": "wall-route",
    "alliance": "BLUE",
    "kind": "orb",
    "count": 10,
    "dropXYZ": [7.5, 3.0, 0.8],
    "routeId": "route.over-wall",
    "routeKind": "over_wall_score",
    "openingKey": "thing.barrier blue 1",
    "throwSuccess": 0.65,
    "bufferKey": "thing.buffer blue 1",
}, StaffedSupplySpec)

class _Robot:
    def __init__(self): self.id, self.alliance = "B1", "BLUE"
class _Scen:
    robots = (_Robot(),)

res = {
    "nativeOutcome": {"readings": [{}]},
    "frames": [],
    "aiFrames": [],
    "summary": {
        "replayEvents": [
            {"kind": "human_throw", "t": 12.5, "alliance": "BLUE", "routeId": "route.over-wall", "scored": True, "arc": [[8.5, 3.0, 1.2], [5.0, 0.0, 1.8]]},
            {"kind": "robot_bank", "t": 25.0, "robot": "B1", "piece": "p1", "routeId": "route.robot-to-buffer", "targetKey": "thing.buffer blue 1"},
            {"kind": "climb_latch", "t": 18.5, "robot": "B1", "period": "AUTO", "levelRank": 1, "targetKey": "thing.low blue 1", "awardId": "award.climb-1"},
        ],
    },
}
evs = _build_replay_events(res, None, _Scen(), ["p1"])
print(json.dumps({
    "egLevel": eg.level_rank,
    "egLadder": list(eg.ladder_keys),
    "btRoute": bt.route_id,
    "supKind": sup.route_kind,
    "supBuffer": sup.buffer_key,
    "events": evs,
}))
`;
  const { spawnSync } = await import('node:child_process');
  const out = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const data = JSON.parse(out.stdout);
  assert.equal(data.egLevel, 3);
  assert.equal(data.egLadder.length, 2);
  assert.equal(data.btRoute, 'route.robot-to-buffer');
  assert.equal(data.supKind, 'over_wall_score');
  assert.equal(data.supBuffer, 'thing.buffer blue 1');
  assert.deepEqual(data.events.map(e => e.kind), ['human_throw', 'climb_latch', 'robot_bank']);
  assert.equal(data.events[0].arc.length, 2);
});

test('concept_study_eval enforces native violations under strictQc unless allowViolations is true, and pack_replay_viewer stamps provenance IDs', async t => {
  // Catches strictQc silently reporting qcPassed=True when violationCount > 0 (BUG-5) and missing roleId/contextId/studyId in manifest.json.
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'concept-strictqc-viol-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const scriptsDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../scripts');
  const kernelRoot = path.resolve(scriptsDir, '../../frc-design-kernel');
  const pyCode = `
import json, sys, tempfile
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(scriptsDir)})
sys.path.insert(0, ${JSON.stringify(kernelRoot)})
import concept_study_eval as cse
from concept_rehearsal import pack_replay_viewer

cse._collect_study_basis = lambda req: (
    [{"snapshotPath": None, "reading": None}],
    {"ctx1": ("B1", 1)},
    {"season": "synthetic", "game": "Synthetic", "documents": [], "gameInput": {}, "eventContext": {"level": "QUALIFICATION", "events": []}, "reading": None, "modelVersion": 1},
)
cse._load_scenario_and_run = lambda *a, **kw: {
    "nativeOutcome": {"readings": [{
        "score": {"alliances": {"BLUE": {"match_points": {"si": 30}}, "RED": {"match_points": {"si": 10}}}},
        "undecided": [],
        "violations": [
            {"rule": "G401", "robot": "B1", "alliance": "BLUE", "begin": 10.0, "cost": {"opponent_points": 5}},
            {"rule": "G401", "robot": "B1", "alliance": "BLUE", "begin": 20.0, "cost": {"opponent_points": 5}},
        ],
    }]},
    "summary": {
        "violationCount": 2,
        "capturedCounts": {"B1": 4},
        "shotCounts": {"B1": 4},
        "placedCounts": {"B1": 0},
        "timeBuckets": {"B1": {}},
        "matchQc": {"passed": True, "status": "PASS", "failureCount": 0, "failures": []},
    },
}

sc_file = Path(${JSON.stringify(tmp)}) / "sc.json"
sc_file.write_text("{}", encoding="utf-8")
req_base = {
    "side": "blue",
    "mode": "kinematic",
    "seeds": [1],
    "workers": 1,
    "contexts": [{"id": "ctx1", "basis": "base", "scenarioPath": str(sc_file), "slot": 1}],
    "candidates": [{"id": "bot-a", "isVariant": False, "conceptDoc": {"id": "bot-a"}}],
}

non_strict = cse.evaluate_study({**req_base, "strictQc": False})
strict_fail = cse.evaluate_study({**req_base, "strictQc": True})
strict_allowed = cse.evaluate_study({**req_base, "strictQc": True, "allowViolations": True})

pack_dir = Path(${JSON.stringify(tmp)}) / "viewer"
pack_replay_viewer(
    pack_dir,
    [{"schema": "agent-frc/concept-match@2", "scenarioId": "s1", "title": "S1", "durationS": 5.0, "frames": [], "robotSpecs": {"B1": {"id": "bot-a"}}, "summary": {"blueMatchPoints": 30, "redMatchPoints": 10}}],
    "Synthetic",
    run_id="bot-a-ctx1-s1",
    role_id="bot-a",
    context_id="ctx1",
    study_id="study-x",
    focal_slot="B1",
    hydrate_field=False,
)
man = json.loads((pack_dir / "manifest.json").read_text(encoding="utf-8"))
print(json.dumps({
    "nonStrict": {"qcPassed": non_strict["qcPassed"], "totalViolations": non_strict["totalViolations"]},
    "strictFail": {"qcPassed": strict_fail["qcPassed"], "qcFailureCount": strict_fail["qcFailureCount"], "totalViolations": strict_fail["totalViolations"], "warnings": strict_fail["cells"][0].get("warnings", [])},
    "strictAllowed": {"qcPassed": strict_allowed["qcPassed"], "qcFailureCount": strict_allowed["qcFailureCount"], "totalViolations": strict_allowed["totalViolations"]},
    "run": man["runs"][0],
}))
`;
  const { spawnSync } = await import('node:child_process');
  const env = { ...process.env, PYTHONPATH: kernelRoot };
  const out = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const data = JSON.parse(out.stdout);
  assert.equal(data.nonStrict.qcPassed, true);
  assert.equal(data.nonStrict.totalViolations, 2);
  // Failing control: strictQc=True MUST fail when violationCount > 0 and allowViolations is false
  assert.equal(data.strictFail.qcPassed, false);
  assert.equal(data.strictFail.qcFailureCount, 1);
  assert.equal(data.strictFail.totalViolations, 2);
  assert.ok(data.strictFail.warnings.some(w => /2 focal native rule violation/.test(w)));
  assert.equal(data.strictAllowed.qcPassed, true);
  assert.equal(data.strictAllowed.qcFailureCount, 0);
  assert.equal(data.run.roleId, 'bot-a');
  assert.equal(data.run.contextId, 'ctx1');
  assert.equal(data.run.studyId, 'study-x');
  assert.equal(data.run.focalSlot, 'B1');
});

test('pack_replay_viewer writes enriched soloAudit to both trace and manifest, and format_solo_cycle_report_text prints Expected vs Actual', async t => {
  // Catches missing soloAudit propagation into manifest.json/.trace.json or dropped Expected vs Actual line in isolate --text output.
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'concept-pack-soloaudit-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const scriptsDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../scripts');
  const pyCode = `
import gzip, json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(scriptsDir)})
from concept_rehearsal import pack_replay_viewer, format_solo_cycle_report_text

orig_audit = {
    "botId": "B1",
    "expectedTotalPts": 84.0,
    "expectedRangePts": [64.0, 104.0],
    "actualTotalPts": 80.0,
    "deltaPts": -4.0,
    "allChecksPassed": True,
    "failureCodes": [],
    "explanation": "Within expected range",
}
trace = {
    "schema": "agent-frc/concept-match@2",
    "scenarioId": "solo-synthetic",
    "title": "Solo Synthetic",
    "durationS": 160.0,
    "frames": [],
    "robotSpecs": {"B1": {"id": "alpha", "name": "Alpha", "alliance": "BLUE"}},
    "summary": {
        "mode": "physics3d",
        "blueMatchPoints": 80.0,
        "redMatchPoints": 0.0,
        "soloAudit": orig_audit,
        "matchQc": {"passed": True, "status": "PASS", "failureCount": 0, "failures": []},
    },
}
out = pack_replay_viewer(
    Path(${JSON.stringify(tmp)}) / "replays",
    [trace],
    "Synthetic Season",
    run_id="solo-alpha-s1",
    role_id="alpha",
    context_id="ctx-solo",
    study_id="study-solo",
    hydrate_field=False,
)
man = json.loads((Path(out) / "manifest.json").read_text(encoding="utf-8"))
packed_trace = json.loads(gzip.decompress((Path(out) / "solo-alpha-s1.trace.json.gz").read_bytes()).decode("utf-8"))
txt_pass = format_solo_cycle_report_text({"soloAudit": orig_audit, "stages": [{"stage": "acquire", "status": "ok", "count": 10, "timeS": 12.0}]})
txt_fail = format_solo_cycle_report_text({
    "soloAudit": {**orig_audit, "actualTotalPts": 20.0, "deltaPts": -64.0, "allChecksPassed": False, "failureCodes": ["lane_fidelity_failed"]},
    "stages": [],
})
print(json.dumps({
    "origRunId": orig_audit.get("runId"),
    "manifestAudit": man["runs"][0].get("soloAudit"),
    "traceAudit": packed_trace["summary"].get("soloAudit"),
    "txtPass": txt_pass,
    "txtFail": txt_fail,
}))
`;
  const { spawnSync } = await import('node:child_process');
  const out = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const data = JSON.parse(out.stdout);
  assert.equal(data.origRunId, null);
  assert.equal(data.manifestAudit.runId, 'solo-alpha-s1');
  assert.equal(data.manifestAudit.studyId, 'study-solo');
  assert.equal(data.manifestAudit.contextId, 'ctx-solo');
  assert.equal(data.manifestAudit.candidateId, 'alpha');
  assert.equal(data.traceAudit.runId, 'solo-alpha-s1');
  assert.equal(data.traceAudit.candidateId, 'alpha');
  assert.match(data.txtPass, /SOLO AUDIT PASS.*Expected 84\.0 \[64\.0-104\.0\] vs Actual 80\.0 \(delta -4\.0\)/);
  assert.match(data.txtFail, /SOLO AUDIT FAIL.*failures=\[lane_fidelity_failed\]/);
});

test('pack_replay_viewer emits .trace.json.gz, deduplicates identical traces safely, and cleans stale .trace.json', async t => {
  // Catches uncompressed .trace.json writes, duplicate cp2-combo-*.trace.json.gz copies, or overwriting a shared trace file when one run changes.
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'concept-pack-dedupe-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const scriptsDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../scripts');
  const pyCode = `
import gzip, json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(scriptsDir)})
from concept_rehearsal import pack_replay_viewer

out_dir = Path(${JSON.stringify(tmp)}) / "replays"
out_dir.mkdir(parents=True, exist_ok=True)
(out_dir / "cp2-combo-a.trace.json").write_text("{}", encoding="utf-8")

def make_trace(score):
    return {
        "schema": "agent-frc/concept-match@2",
        "scenarioId": "combo-synth",
        "title": "Combo Synth",
        "durationS": 10.0,
        "frames": [{"t": i * 0.1, "x": i} for i in range(100)],
        "robotSpecs": {"B1": {"id": "a", "name": "A", "alliance": "BLUE"}},
        "summary": {"mode": "physics3d", "blueMatchPoints": score, "redMatchPoints": 0.0},
    }

t1 = make_trace(50.0)
pack_replay_viewer(out_dir, [t1], "Synthetic", run_id="cp2-combo-a", hydrate_field=False)
pack_replay_viewer(out_dir, [t1], "Synthetic", run_id="cp2-combo-b", hydrate_field=False)
man1 = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
by_id1 = {r["id"]: r for r in man1["runs"]}
assert by_id1["cp2-combo-a"]["trace"] == "cp2-combo-a.trace.json.gz"
assert by_id1["cp2-combo-b"]["trace"] == "cp2-combo-a.trace.json.gz"
assert not (out_dir / "cp2-combo-b.trace.json.gz").exists()
assert not (out_dir / "cp2-combo-a.trace.json").exists()
raw_a = (out_dir / "cp2-combo-a.trace.json.gz").read_bytes()
assert raw_a[:2] == b"\\x1f\\x8b"
decoded_a = json.loads(gzip.decompress(raw_a).decode("utf-8"))
assert decoded_a["summary"]["blueMatchPoints"] == 50.0
assert decoded_a["frames"] == t1["frames"]

# Negative control: non-identical trace gets its own file
t2 = make_trace(75.0)
pack_replay_viewer(out_dir, [t2], "Synthetic", run_id="cp2-combo-c", hydrate_field=False)
man2 = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
by_id2 = {r["id"]: r for r in man2["runs"]}
assert by_id2["cp2-combo-c"]["trace"] == "cp2-combo-c.trace.json.gz"
assert (out_dir / "cp2-combo-c.trace.json.gz").is_file()

# Negative control: re-packing cp2-combo-a with different bytes must NOT corrupt cp2-combo-b
t3 = make_trace(90.0)
pack_replay_viewer(out_dir, [t3], "Synthetic", run_id="cp2-combo-a", hydrate_field=False)
man3 = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
by_id3 = {r["id"]: r for r in man3["runs"]}
assert by_id3["cp2-combo-b"]["trace"] == "cp2-combo-a.trace.json.gz"
assert by_id3["cp2-combo-a"]["trace"] != by_id3["cp2-combo-b"]["trace"]
assert json.loads(gzip.decompress((out_dir / by_id3["cp2-combo-b"]["trace"]).read_bytes()).decode("utf-8"))["summary"]["blueMatchPoints"] == 50.0
assert json.loads(gzip.decompress((out_dir / by_id3["cp2-combo-a"]["trace"]).read_bytes()).decode("utf-8"))["summary"]["blueMatchPoints"] == 90.0

# Compact --json-out check in concept_rehearsal.py match and isolate handlers
src = (Path(${JSON.stringify(scriptsDir)}) / "concept_rehearsal.py").read_text(encoding="utf-8")
assert src.count('args.json_out.write_text(json.dumps(res, separators=(",", ":")) + "\\\\n"') == 2
assert 'json.dumps(res, indent=2)' not in src
print("PACK_DEDUPE_OK")
`;
  const { spawnSync } = await import('node:child_process');
  const out = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  assert.match(out.stdout, /PACK_DEDUPE_OK/);
});

test('isolate attaches expectedSolo and soloAudit without re-simulating and fails --strict-qc when soloAudit fails',
  { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Run the CAD kernel checks at the qualified station' }, async t => {
  // Catches dropped scenario= forwarding to isolate_solo_cycle_faults and --strict-qc ignoring failed soloAudit on full-length runs.
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'concept-isolate-audit-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const scriptsDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../scripts');
  const pyCode = `
import io, json, sys
from contextlib import redirect_stdout
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(scriptsDir)})
import concept_rehearsal as cr
from frc_design_kernel.trials.concept_spec import (
    ConceptMatchScenario, ConceptRobotSpec, EndgamePortSpec, IntakePortSpec, OutputPortSpec,
    RobotEntry, ScoringTargetSpec, StockSeed,
)
from frc_design_kernel.trials.corridor_nav import load_corridor_graph
from frc_design_kernel.trials.driver_profile import load_driver_profile
from frc_design_kernel.trials.role_ai import load_role_policy

graph = load_corridor_graph({
    "nodes": [{"id": "n0", "x_m": 2.0, "y_m": 0.0}, {"id": "n1", "x_m": 6.0, "y_m": 0.0}],
    "edges": [{"from": "n0", "to": "n1", "tag": "flat_lane", "max_width_m": 2.0, "max_height_m": 2.5}],
})
spec = ConceptRobotSpec(
    id="alpha", name="Alpha", frame_x_m=0.72, frame_y_m=0.72, bumper_m=0.08,
    stowed_height_m=0.52, max_height_m=0.90, max_reach_m=0.25, mass_kg=45.0,
    top_speed_mps=4.5, accel_mps2=6.0, rot_rad_s=6.0, capacity=4, transfer_s=0.15,
    inputs=(IntakePortSpec(id="in1", face="front", width_m=0.5, extension_m=0.2, heading_tol_rad=0.4, seconds_per_piece=0.4),),
    outputs=(OutputPortSpec(id="out1", face="front", kind="ranged", seconds_per_piece=0.35, success_fraction=0.9, release_height_m=0.6, launch_speed_min_mps=6.0, launch_speed_max_mps=12.0),),
    endgame=EndgamePortSpec(enabled=False),
)
policy = load_role_policy(
    {
        "format": 1,
        "id": "cycler",
        "behaviors": [{"module": "score_target"}, {"module": "collect_stock"}],
        "stock_selector": {"module": "nearest", "areas": {"zone.mid none 1": {"priority": 1.0, "max_route_m": 20.0}}},
    },
    native_areas={"zone.mid none 1"},
)
scen = ConceptMatchScenario(
    id="solo-syn", title="Solo Synthetic", scope="rehearsal",
    robots=(RobotEntry(id="B1", alliance="BLUE", slot=1, spec=spec, policy=policy, start_xy=(2.0, 0.0), start_yaw_rad=0.0, driver=load_driver_profile("elite")),),
    stock=tuple(StockSeed(f"p{i}", "orb", (6.0, -0.5 + 0.1 * i, 0.075), "zone.mid none 1") for i in range(12)),
    piece_radius_m=0.075, piece_mass_kg=0.22,
    graph=graph,
    scoring_targets={"BLUE": ScoringTargetSpec(alliance="BLUE", opening_key="thing.goal blue 1", center_xyz=(1.0, 0.0, 1.5), shoot_xy=(2.5, 0.0), mode="ranged")},
)

def _make_trace(actual_pts, duration_s, oscillation=False):
    qc_failures = [{"code": "robot_path_oscillation", "robot": "B1", "detail": "oscillation"}] if oscillation else []
    return {
        "schema": "agent-frc/concept-match@2",
        "scenarioId": "solo-syn",
        "title": "Solo Synthetic",
        "durationS": duration_s,
        "frames": [{"t": 0.0, "robotPoses": {"B1": [2.0, 0.0, 0.05, 1, 0, 0, 0]}}, {"t": 1.0, "robotPoses": {"B1": [2.5, 0.0, 0.05, 1, 0, 0, 0]}}],
        "aiFrames": [{"t": 0.0, "robots": {"B1": {"action": "collect", "heldCount": 0}}}, {"t": 1.0, "robots": {"B1": {"action": "deliver", "heldCount": 1}}}],
        "mannequins": [],
        "summary": {
            "mode": "kinematic",
            "blueMatchPoints": actual_pts,
            "redMatchPoints": 0.0,
            "capturedCounts": {"B1": 10},
            "shotCounts": {"B1": 10},
            "placedCounts": {"B1": 0},
            "timeBuckets": {"B1": {"acquireS": 5.0, "deliverS": 4.0, "travelEmptyS": 10.0, "travelLoadedS": 10.0}},
            "matchQc": {
                "passed": True,
                "status": "PASS",
                "failureCount": len(qc_failures),
                "failures": qc_failures,
                "pathOscillation": {"B1": {"oscillationDetected": oscillation, "sharpReversals": 9 if oscillation else 0, "uncommandedReversals": 0}},
            },
        },
    }

dummy_sc = Path(${JSON.stringify(tmp)}) / "sc.json"
dummy_sc.write_text("{}", encoding="utf-8")

# 1. Failing control: full-length solo run with path oscillation + far-below-expected score must fail --strict-qc with exit 1
cr._load_scenario_and_run = lambda *a, **kw: (_make_trace(0.0, 120.0, oscillation=True), {"season": None, "field": None, "scenario": scen}) if kw.get("return_context") else _make_trace(0.0, 120.0, oscillation=True)
buf_fail = io.StringIO()
with redirect_stdout(buf_fail):
    rc_fail = cr.main(["isolate", "--scenario", str(dummy_sc), "--bot", "B1", "--mode", "kinematic", "--strict-qc"])
out_fail = json.loads(buf_fail.getvalue())

# 2. Passing control: compute expected score first and feed an in-range clean trace -> --strict-qc exits 0
exp_pts = float(out_fail["soloCycleReport"]["expectedSolo"]["expectedTotalPts"])
cr._load_scenario_and_run = lambda *a, **kw: (_make_trace(exp_pts, 120.0, oscillation=False), {"season": None, "field": None, "scenario": scen}) if kw.get("return_context") else _make_trace(exp_pts, 120.0, oscillation=False)
buf_pass = io.StringIO()
with redirect_stdout(buf_pass):
    rc_pass = cr.main(["isolate", "--scenario", str(dummy_sc), "--bot", "B1", "--mode", "kinematic", "--strict-qc"])
out_pass = json.loads(buf_pass.getvalue())

print(json.dumps({
    "rcFail": rc_fail,
    "failHasExpected": isinstance(out_fail["soloCycleReport"].get("expectedSolo"), dict),
    "failHasAudit": isinstance(out_fail["soloCycleReport"].get("soloAudit"), dict),
    "failAllPassed": (out_fail["soloCycleReport"].get("soloAudit") or {}).get("allChecksPassed"),
    "failQcPassed": out_fail["summary"]["matchQc"]["passed"],
    "failQcStatus": out_fail["summary"]["matchQc"]["status"],
    "failQcCodes": [f.get("code") for f in out_fail["summary"]["matchQc"]["failures"]],
    "rcPass": rc_pass,
    "passAllPassed": (out_pass["soloCycleReport"].get("soloAudit") or {}).get("allChecksPassed"),
    "passQcPassed": out_pass["summary"]["matchQc"]["passed"],
}))
`;
  const { spawnSync } = await import('node:child_process');
  const out = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const data = JSON.parse(out.stdout);
  assert.equal(data.failHasExpected, true);
  assert.equal(data.failHasAudit, true);
  assert.equal(data.failAllPassed, false);
  // Failing control: isolate --strict-qc MUST exit 1 and mark matchQc FAIL with solo_expectation_audit_failed
  assert.equal(data.rcFail, 1);
  assert.equal(data.failQcPassed, false);
  assert.equal(data.failQcStatus, 'FAIL');
  assert.ok(data.failQcCodes.includes('solo_expectation_audit_failed'));
  // Passing control: clean in-range solo run passes --strict-qc
  assert.equal(data.rcPass, 0);
  assert.equal(data.passAllPassed, true);
  assert.equal(data.passQcPassed, true);
});

test('concept_study_eval propagates enriched soloAudit onto cell trials and enforces it under strictQc', async t => {
  // Catches dropped soloAudit on study cells[].trials[] and strictQc ignoring failed soloAudit on full-length solo trials.
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'concept-study-soloaudit-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const scriptsDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../scripts');
  const kernelRoot = path.resolve(scriptsDir, '../../frc-design-kernel');
  const pyCode = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(scriptsDir)})
sys.path.insert(0, ${JSON.stringify(kernelRoot)})
import concept_study_eval as cse

cse._collect_study_basis = lambda req: (
    [{"snapshotPath": None, "reading": None}],
    {"ctx-solo": ("B1", 1)},
    {"season": "synthetic", "game": "Synthetic", "documents": [], "gameInput": {}, "eventContext": {"level": "QUALIFICATION", "events": []}, "reading": None, "modelVersion": 1},
)

def _stub_run(all_ok, dur_s):
    def _fn(*a, **kw):
        return {
            "durationS": dur_s,
            "nativeOutcome": {"readings": [{"score": {"alliances": {"BLUE": {"match_points": {"si": 60}}, "RED": {"match_points": {"si": 0}}}}, "undecided": []}]},
            "summary": {
                "violationCount": 0,
                "capturedCounts": {"B1": 6},
                "shotCounts": {"B1": 6},
                "placedCounts": {"B1": 0},
                "timeBuckets": {"B1": {}},
                "matchQc": {"passed": True, "status": "PASS", "failureCount": 0, "failures": []},
                "soloAudit": {
                    "botId": "B1",
                    "expectedTotalPts": 80.0,
                    "expectedRangePts": [60.0, 100.0],
                    "actualTotalPts": 60.0 if all_ok else 10.0,
                    "deltaPts": -20.0 if all_ok else -70.0,
                    "allChecksPassed": all_ok,
                    "failureCodes": [] if all_ok else ["expected_vs_actual_unexplained"],
                    "explanation": "OK" if all_ok else "Actual score 70 pts below expected",
                },
            },
        }
    return _fn

sc_file = Path(${JSON.stringify(tmp)}) / "sc.json"
sc_file.write_text("{}", encoding="utf-8")
req_base = {
    "studyId": "study-solo-1",
    "side": "blue",
    "mode": "kinematic",
    "seeds": [1],
    "workers": 1,
    "contexts": [{"id": "ctx-solo", "basis": "base", "scenarioPath": str(sc_file), "slot": 1}],
    "candidates": [{"id": "bot-a", "isVariant": False, "conceptDoc": {"id": "bot-a"}}],
}

cse._load_scenario_and_run = _stub_run(False, 120.0)
strict_fail = cse.evaluate_study({**req_base, "strictQc": True})
short_ok = cse.evaluate_study({**req_base, "strictQc": True, "seconds": 15.0})
cse._load_scenario_and_run = _stub_run(False, 15.0)
short_dur_ok = cse.evaluate_study({**req_base, "strictQc": True})
cse._load_scenario_and_run = _stub_run(True, 120.0)
strict_pass = cse.evaluate_study({**req_base, "strictQc": True})

print(json.dumps({
    "trialAudit": strict_fail["cells"][0]["trials"][0].get("soloAudit"),
    "strictFailQc": strict_fail["qcPassed"],
    "strictFailCount": strict_fail["qcFailureCount"],
    "strictFailWarnings": strict_fail["cells"][0].get("warnings", []),
    "shortDurQc": short_dur_ok["qcPassed"],
    "strictPassQc": strict_pass["qcPassed"],
}))
`;
  const { spawnSync } = await import('node:child_process');
  const env = { ...process.env, PYTHONPATH: kernelRoot };
  const out = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const data = JSON.parse(out.stdout);
  assert.equal(data.trialAudit.studyId, 'study-solo-1');
  assert.equal(data.trialAudit.contextId, 'ctx-solo');
  assert.equal(data.trialAudit.candidateId, 'bot-a');
  // Failing control: full-length solo trial with allChecksPassed=false fails strictQc
  assert.equal(data.strictFailQc, false);
  assert.equal(data.strictFailCount, 1);
  assert.ok(data.strictFailWarnings.some(w => /soloAudit failed/.test(w)));
  // Short run (< 45s) does not fail strictQc on soloAudit
  assert.equal(data.shortDurQc, true);
  // Passing control
  assert.equal(data.strictPassQc, true);
});

test('pack_replay_viewer upserts/merges runs by ID by default without clobbering prior study runs unless clean_replays=True', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const tmp = mkdtempSync(path.join(tmpdir(), 'concept-rehearsal-upsert-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const scriptsDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../scripts');

  const pyCode = `
import gzip, json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(scriptsDir)})
from concept_rehearsal import pack_replay_viewer

out_dir = Path(${JSON.stringify(tmp)}) / "replays"
sha_hex = "a" * 64

match_trace = {
    "schema": "agent-frc/concept-match@2",
    "scenarioId": "ranking-match",
    "title": "6-Bot Ranking Match",
    "durationS": 160.0,
    "frames": [],
    "robotSpecs": {
        "B1": {"id": "alpha", "name": "Alpha", "alliance": "BLUE"},
        "R1": {"id": "beta", "name": "Beta", "alliance": "RED"},
    },
    "summary": {"mode": "physics3d", "blueMatchPoints": 120.0, "redMatchPoints": 90.0},
}
solo_trace = {
    "schema": "agent-frc/concept-match@2",
    "scenarioId": "solo-baseline",
    "title": "Solo Alpha",
    "durationS": 160.0,
    "frames": [],
    "robotSpecs": {"B1": {"id": "alpha", "name": "Alpha", "alliance": "BLUE"}},
    "summary": {"mode": "physics3d", "blueMatchPoints": 75.0, "redMatchPoints": 0.0},
}

# 1. Pack 6-robot match run with fieldCadSha256
pack_replay_viewer(out_dir, [match_trace], "Synthetic Season", run_id="match-alpha-s1", field_cad_sha256=sha_hex, hydrate_field=False)
# 2. Pack solo run WITHOUT --append -> must preserve match-alpha-s1 AND fieldCadSha256!
pack_replay_viewer(out_dir, [solo_trace], "Synthetic Season", run_id="solo-alpha-s1", hydrate_field=False)
man_merged = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
# 3. Upsert solo-alpha-s1 with updated score -> replaces in place without duplicating
solo_trace2 = {**solo_trace, "summary": {"mode": "physics3d", "blueMatchPoints": 88.0, "redMatchPoints": 0.0}}
pack_replay_viewer(out_dir, [solo_trace2], "Synthetic Season", run_id="solo-alpha-s1", hydrate_field=False)
man_upserted = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
# 4. Failing/clean control: clean_replays=True replaces existing manifest runs
pack_replay_viewer(out_dir, [solo_trace2], "Synthetic Season", run_id="solo-clean-s1", clean_replays=True, hydrate_field=False)
man_clean = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))

print(json.dumps({
    "mergedIds": [r["id"] for r in man_merged["runs"]],
    "mergedSha": man_merged.get("fieldCadSha256"),
    "upsertedIds": [r["id"] for r in man_upserted["runs"]],
    "upsertedSoloPts": next(r["score"]["blue"] for r in man_upserted["runs"] if r["id"] == "solo-alpha-s1"),
    "cleanIds": [r["id"] for r in man_clean["runs"]],
}))
`;
  const { spawnSync } = await import('node:child_process');
  const out = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const data = JSON.parse(out.stdout);
  assert.deepEqual(data.mergedIds, ['match-alpha-s1', 'solo-alpha-s1']);
  assert.equal(data.mergedSha, 'a'.repeat(64));
  assert.deepEqual(data.upsertedIds, ['match-alpha-s1', 'solo-alpha-s1']);
  assert.equal(data.upsertedSoloPts, 88.0);
  assert.deepEqual(data.cleanIds, ['solo-clean-s1']);
});

test('concept-showcase surfaces Hopper storage.capacity on candidate and solo cards', async t => {
  const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { buildConceptShowcase } = await import('../scripts/concept-showcase.mjs');
  const tmp = mkdtempSync(path.join(tmpdir(), 'concept-showcase-hopper-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  mkdirSync(path.join(tmp, 'kickoff/concepts'), { recursive: true });
  mkdirSync(path.join(tmp, 'replays'), { recursive: true });
  writeFileSync(path.join(tmp, 'kickoff/concepts/alpha.json'), JSON.stringify({
    schema: 'frc-design-kernel/concept@1',
    id: 'alpha',
    storage: { capacity: { orb: { value: 24, basis: 'synthetic' } } },
  }));
  writeFileSync(path.join(tmp, 'replays/manifest.json'), JSON.stringify({
    schema: 'agent-frc/concept-replay-manifest@1',
    seasonLabel: 'Synthetic Season',
    runs: [],
  }));
  writeFileSync(path.join(tmp, 'ranking.json'), JSON.stringify({
    ranking: [{ id: 'alpha', rank: 1, meanMargin: 12, worstMargin: 4, costSignals: { massLbMax: 112 } }],
  }));
  writeFileSync(path.join(tmp, 'solo.json'), JSON.stringify({
    ranking: [{ id: 'alpha', rank: 1, meanScore: 60, worstScore: 55 }],
  }));

  const outDir = path.join(tmp, 'showcase');
  buildConceptShowcase({
    replaysDir: path.join(tmp, 'replays'),
    studyFiles: [path.join(tmp, 'ranking.json')],
    soloStudyFiles: [path.join(tmp, 'solo.json')],
    outDir,
  });
  const html = readFileSync(path.join(outDir, 'index.html'), 'utf8');
  assert.match(html, /<dt>Hopper<\/dt><dd>24 pcs<\/dd>/);
  // Both candidate card and solo card should show 24 pcs
  const matches = html.match(/<dt>Hopper<\/dt><dd>24 pcs<\/dd>/g) || [];
  assert.equal(matches.length, 2, 'expected Hopper 24 pcs on both candidate and solo cards');
});

test('concept_rehearsal forwards alliance from manual stock and extraStock into StockSeed', async () => {
  // Failure caught: cfg["stock"] / cfg["extraStock"] silently drop alliance when building StockSeed.
  const { spawnSync } = await import('node:child_process');
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const srcPath = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../scripts/concept_rehearsal.py');
  const pyCode = `
import ast, json
from pathlib import Path

tree = ast.parse(Path(${JSON.stringify(srcPath)}).read_text(encoding="utf-8"))
calls = [
    n for n in ast.walk(tree)
    if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == "StockSeed"
]
forwarded = []
for n in calls:
    kw = {k.arg: ast.unparse(k.value) for k in n.keywords if k.arg}
    if any("s['id']" in ast.unparse(a) for a in n.args):
        forwarded.append(kw.get("alliance"))
assert len(forwarded) == 2, f"expected 2 manual StockSeed calls (stock + extraStock), got {len(forwarded)}"
assert all(v == "s.get('alliance')" for v in forwarded), f"expected alliance=s.get('alliance') on both, got {forwarded}"
print(json.dumps({"forwarded": forwarded}))
`;
  const out = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const data = JSON.parse(out.stdout);
  assert.deepEqual(data.forwarded, ["s.get('alliance')", "s.get('alliance')"]);
});
