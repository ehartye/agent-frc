/** @lane merge
 * @subject scripts/meta_discover.py
 * @subject examples/concept-rehearsal/scenario.json
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkWindowProposals, runProposalCheck } from '../scripts/proposal-check.mjs';
import { validateConceptBot } from '../scripts/concept-bot.mjs';
import { runSeedCast } from '../scripts/seed-cast.mjs';
import { runMetaDiscover } from '../scripts/meta-discover.mjs';
import { runConceptRehearsal } from '../scripts/concept-rehearsal.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PYTHON = process.env.PYTHON || 'python';

function hasKernel() {
  const probe = spawnSync(
    PYTHON,
    ['-c', 'import frc_design_kernel.trials.concept_kinematic, game_model.score'],
    { encoding: 'utf8' },
  );
  return probe.status === 0;
}

test('pure Python proposal conservation, seed-cast scaling, and clone-resistant Nash equilibrium work with failing controls', () => {
  const script = `
import sys
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from proposal_check import check_proposal_against_answers
from seed_cast import seed_cast_from_answers
from meta_discover import solve_nash_mixture, analyze_payoff_matrix

# 1. Zero-bot conservation checks: feasible pass + supply-exceeded & clock-exceeded failing controls
answers = {
    "clock": {
        "robots_per_alliance": {"si": 2.0},
        "match_end": {"si": 60.0},
        "phases": [
            {"term": "Opening", "start": {"si": 0.0}, "end": {"si": 10.0}, "control": "AUTONOMOUS", "trace": {"rows": ["period.opening"]}},
            {"term": "Main", "start": {"si": 10.0}, "end": {"si": 60.0}, "control": "DRIVER_OPERATED", "trace": {"rows": ["period.main"]}},
        ],
    },
    "limits": {
        "mass": [{"most": {"si": 48.0}}],
        "envelope": [{"measure": "HEIGHT", "limits": [{"most": {"si": 1.0}}]}],
        "piece_counts": [{"per": ["EACH_ROBOT"], "most": {"si": 3.0}}],
    },
    "supply": {
        "pieces": [{"term": "orb", "sizes": [{"value": {"nominal": {"si": 0.16}}}]}],
        "supplies": [{"total": True, "whose": "EACH_ALLIANCE", "most": {"si": 12.0}}],
        "routes": [],
    },
    "scoring": {
        "awards": [{"pieces": [{"term": "orb"}], "trace": {"rows": ["award.orb", "ach.orb-in-goal"]}}],
    },
    "field": {"zones": [{"term": "yard"}]},
}

ok_prop = {
    "feasibilityAssumptions": {"freeSpeedMps": 4.2, "efficiencyFactor": 0.75, "defaultRoundTripM": 6.0, "defaultHandlingS": 1.5, "recycledStock": False},
    "matchLog": {
        "level": "QUALIFICATION",
        "alliances": [
            {"alliance": "BLUE", "happened": [{"achievement": "ach.orb-in-goal", "period": "period.main", "robot": 1, "count": 6}]},
            {"alliance": "RED", "happened": [{"achievement": "ach.orb-in-goal", "period": "period.main", "robot": 1, "count": 4}]},
        ],
    },
}
res_ok = check_proposal_against_answers(answers, ok_prop)
assert res_ok["verdict"] == "PASS", res_ok

bad_supply = {
    **ok_prop,
    "matchLog": {
        "level": "QUALIFICATION",
        "alliances": [
            {"alliance": "BLUE", "happened": [{"achievement": "ach.orb-in-goal", "period": "period.main", "robot": None, "count": 16}]},
            {"alliance": "RED", "happened": []},
        ],
    },
}
res_sup = check_proposal_against_answers(answers, bad_supply)
assert res_sup["verdict"] == "FAIL" and any(f["code"] == "supply-exceeded" for f in res_sup["findings"]), res_sup

bad_clock = {
    **ok_prop,
    "feasibilityAssumptions": {**ok_prop["feasibilityAssumptions"], "recycledStock": True},
    "matchLog": {
        "level": "QUALIFICATION",
        "alliances": [
            {"alliance": "BLUE", "happened": [{"achievement": "ach.orb-in-goal", "period": "period.main", "robot": 1, "count": 25}]},
            {"alliance": "RED", "happened": []},
        ],
    },
}
res_clk = check_proposal_against_answers(answers, bad_clock)
assert res_clk["verdict"] == "FAIL" and any(f["code"] == "robot-clock-exceeded" for f in res_clk["findings"]), res_clk

# 2. Seed-cast scaling respects limits and robots_per_alliance
seeded = seed_cast_from_answers(answers, native_areas=["zone.yard blue 1"])
assert "bots/kit-workhorse.json" in seeded and "bots/median-cycler.json" in seeded
assert seeded["bots/median-cycler.json"]["body"]["maxHeight"]["value"] < 1.0
assert seeded["bots/median-cycler.json"]["mass"]["max"] <= 48.0
assert len(seeded["alliances/baseline-cyclers.json"]["members"]) == 2

# 3. Nash mixture: RPS equilibrium + clone invariance vs naive mean margin
rps = [[0.0, -1.0, 1.0], [1.0, 0.0, -1.0], [-1.0, 1.0, 0.0]]
w_rps = solve_nash_mixture(rps, iterations=1200)
assert all(abs(w - 1.0 / 3.0) < 0.03 for w in w_rps), w_rps

# Add a clone of Rock (index 3 duplicates index 0): Paper's naive mean jumps, but Nash stays ~1/3 for Paper & Scissors
rps_clone = [
    [0.0, -1.0, 1.0, 0.0],
    [1.0, 0.0, -1.0, 1.0],
    [-1.0, 1.0, 0.0, -1.0],
    [0.0, -1.0, 1.0, 0.0],
]
w_clone = solve_nash_mixture(rps_clone, iterations=1200)
assert abs((w_clone[0] + w_clone[3]) - 1.0 / 3.0) < 0.04, w_clone
assert abs(w_clone[1] - 1.0 / 3.0) < 0.04 and abs(w_clone[2] - 1.0 / 3.0) < 0.04, w_clone

rep = analyze_payoff_matrix(
    ["rock", "paper", "scissors"],
    {"rock": {"name": "Rock"}, "paper": {"name": "Paper"}, "scissors": {"name": "Scissors"}},
    rps,
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
    [[0, 0, 0], [0, 0, 0], [0, 0, 0]],
    {},
)
assert rep["activeMetaCycle"] is True
print("PURE_UNIT_CHECKS_OK")
`;
  const res = spawnSync(PYTHON, ['-c', script], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /PURE_UNIT_CHECKS_OK/);
});

test('shipped kickoff proposal and student-pod alliance examples and CLI --help wrappers work cleanly', () => {
  const prop = JSON.parse(readFileSync(path.join(REPO_ROOT, 'examples/kickoff-proposals/balanced-box-score.json'), 'utf8'));
  assert.equal(prop.schema, 'agent-frc/kickoff-proposal@1');
  for (const name of ['pod-alpha-cyclers.json', 'pod-bravo-choke-control.json', 'pod-charlie-pin-pressure.json']) {
    const al = JSON.parse(readFileSync(path.join(REPO_ROOT, 'examples/concept-alliances', name), 'utf8'));
    assert.equal(al.schema, 'agent-frc/concept-alliance@1');
    assert.ok(Array.isArray(al.members) && al.members.length >= 2);
  }
  const win = checkWindowProposals([
    { id: 'w-ok', stock: 12, opening: 6, incoming: 0, arrival: 0, goal: 4, cap: null, cycle: 1.5, travel: 2, setup: 0.5, window: 25, delivery: 'shuttle', points: 2 },
    { id: 'w-fail', stock: 12, opening: 6, incoming: 0, arrival: 0, goal: 4, cap: null, cycle: 1.5, travel: 2, setup: 0.5, window: 15, delivery: 'shuttle', points: 2 },
  ]);
  assert.equal(win[0].attainable, true);
  assert.equal(win[1].attainable, false);

  assert.equal(runProposalCheck(['--help'], { python: PYTHON }).status, 0);
  assert.equal(runSeedCast(['--help'], { python: PYTHON }).status, 0);
  assert.equal(runMetaDiscover(['--help'], { python: PYTHON }).status, 0);
});

test('end-to-end proposal:check, kickoff:seed-cast, folder-driven meta:discover tournament, ecosystem export and --mirror-slot work with installed kernel', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !hasKernel() && 'installed frc_design_kernel / game_model not available',
}, () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'agent-frc-meta-'));
  try {
    const prepScript = `
import json
from pathlib import Path
from game_model.snapshots import write_snapshot
import tests.game_model.referee_yard as yard

out = Path(${JSON.stringify(tmp)})
write_snapshot(yard.season(), out / "snapshot.json")
fdir = out / "field"
fdir.mkdir()
auth = yard.authored()
auth["items"].append({
    "of": "thing.goal-mouth", "alliance": "blue", "copy": 1, "kind": "opening",
    "source": {"cited": ["src.book"]},
    "outline": [[3.1, -0.4, 1.35], [3.9, -0.4, 1.35], [3.9, 0.4, 1.35], [3.1, 0.4, 1.35]],
    "through": [0.0, 0.0, -1.0],
})
(fdir / "authored.json").write_text(json.dumps(auth), encoding="utf-8")
(fdir / "extracted.json").write_text(json.dumps(yard.EXTRACTED), encoding="utf-8")
(out / "graph.json").write_text(json.dumps({
    "nodes": [
        {"id": "left", "x_m": -2.5, "y_m": 0.0, "region": "field"},
        {"id": "mid", "x_m": 0.0, "y_m": 0.0, "region": "field"},
        {"id": "right", "x_m": 2.5, "y_m": 0.0, "region": "field"},
    ],
    "edges": [
        {"from": "left", "to": "mid", "max_width_m": 1.25, "tag": "choke_west"},
        {"from": "mid", "to": "right", "max_width_m": 1.25, "tag": "choke_east"},
    ],
}), encoding="utf-8")
`;
    const prep = spawnSync(PYTHON, ['-c', prepScript], { encoding: 'utf8' });
    if (prep.status !== 0) return;

    const snapPath = path.join(tmp, 'snapshot.json');
    // 1. proposal:check against real referee_yard snapshot
    const propRes = runProposalCheck(
      ['--season', snapPath, '--proposal', path.join(REPO_ROOT, 'examples/kickoff-proposals/balanced-box-score.json')],
      { python: PYTHON },
    );
    assert.equal(propRes.status, 0, propRes.stderr);
    const propJson = JSON.parse(propRes.stdout);
    assert.equal(propJson.verdict, 'PASS');
    assert.equal(propJson.officialScore.BLUE.matchPoints, 15);

    // 2. kickoff:seed-cast generates valid concept@1 bots and starter alliances/
    const castDir = path.join(tmp, 'seeded-cast');
    const seedRes = runSeedCast(
      ['--season', snapPath, '--out-dir', castDir, '--area', 'zone.yard blue 1'],
      { python: PYTHON },
    );
    assert.equal(seedRes.status, 0, seedRes.stderr);
    assert.ok(existsSync(path.join(castDir, 'bots/median-cycler.json')));
    assert.ok(existsSync(path.join(castDir, 'alliances/baseline-cyclers.json')));

    // Add a custom student pod alliance into a tournament folder beside seeded alliances
    const tourneyDir = path.join(tmp, 'pod-alliances');
    const podA = path.join(castDir, 'alliances/baseline-cyclers.json');
    const podB = path.join(castDir, 'alliances/choke-control.json');
    const podCustom = path.join(castDir, 'alliances/pod-delta-pin.json');
    writeFileSync(podCustom, JSON.stringify({
      schema: 'agent-frc/concept-alliance@1',
      id: 'pod-delta-pin',
      name: 'Pod Delta: Custom Pin Pressure',
      authors: ['Pod Delta'],
      basis: 'Student pod entry testing pin-and-release defense.',
      members: [
        { slot: 1, bot: '../bots/median-cycler.json', behavior: '../behaviors/independent-cycler.json', driver: 'veteran' },
        { slot: 2, bot: '../bots/kit-workhorse.json', behavior: '../behaviors/pin-defender.json', driver: 'veteran' },
      ],
    }, null, 2), 'utf8');

    const scenarioPath = path.join(tmp, 'scenario.json');
    writeFileSync(scenarioPath, JSON.stringify({
      id: 'meta-tourney-yard',
      title: 'Synthetic Yard Meta Tournament',
      scope: 'match',
      seasonSnapshot: 'snapshot.json',
      fieldGeometryDir: 'field',
      corridorGraph: 'graph.json',
      nativeAreas: ['zone.yard blue 1'],
      robots: [
        { id: 'B1', alliance: 'BLUE', slot: 1, bot: path.join(castDir, 'bots/median-cycler.json'), behavior: path.join(castDir, 'behaviors/independent-cycler.json'), startXY: [1.0, -0.5], startYawRad: 0.0 },
        { id: 'B2', alliance: 'BLUE', slot: 2, bot: path.join(castDir, 'bots/kit-workhorse.json'), behavior: path.join(castDir, 'behaviors/independent-cycler.json'), startXY: [1.0, 0.5], startYawRad: 0.0 },
        { id: 'R1', alliance: 'RED', slot: 1, bot: path.join(castDir, 'bots/median-cycler.json'), behavior: path.join(castDir, 'behaviors/independent-cycler.json'), startXY: [-1.5, -0.5], startYawRad: 0.0 },
        { id: 'R2', alliance: 'RED', slot: 2, bot: path.join(castDir, 'bots/kit-workhorse.json'), behavior: path.join(castDir, 'behaviors/independent-cycler.json'), startXY: [-1.5, 0.5], startYawRad: 0.0 },
      ],
      stock: [
        { id: 'o1', kind: 'piece.orb', at: [1.6, 0.0, 0.08], area: 'zone.yard blue 1' },
        { id: 'o2', kind: 'piece.orb', at: [1.9, 0.0, 0.08], area: 'zone.yard blue 1' },
        { id: 'o3', kind: 'piece.orb', at: [-0.8, 0.0, 0.08], area: 'zone.yard blue 1' },
      ],
      scoringTargets: {
        BLUE: { openingKey: 'thing.goal-mouth blue 1', centerXYZ: [3.5, 0.0, 1.35], shootXY: [1.5, 0.0], returnXM: 1.7 },
      },
    }), 'utf8');

    // 3. meta:discover across 3 alliances (including student pod) + pressure sweep + balanced ecosystem export
    const ecoDir = path.join(tmp, 'exported-ecosystems');
    const metaRes = runMetaDiscover(
      [
        '--scenario', scenarioPath,
        '--alliance', podA, '--alliance', podB, '--alliance', podCustom,
        '--pressures', 'driver=rookie,elite',
        '--seconds', '10',
        '--export-ecosystems', ecoDir,
      ],
      { python: PYTHON },
    );
    assert.equal(metaRes.status, 0, metaRes.stderr);
    const metaJson = JSON.parse(metaRes.stdout);
    assert.equal(metaJson.pressures.length, 2);
    assert.equal(metaJson.pressures[0].leaderboard.length, 3);
    assert.ok(existsSync(path.join(ecoDir, 'emergent-champion-mirror.json')));
    assert.ok(existsSync(path.join(ecoDir, 'emergent-best-counter.json')));

    // 4. concept_rehearsal.py supports --blue-alliance, --red-alliance, and --mirror-slot B1=R1
    const matchRes = runConceptRehearsal(
      ['match', '--scenario', scenarioPath, '--seconds', '6', '--blue-alliance', podA, '--red-alliance', podB, '--swap-driver', 'B1=elite', '--mirror-slot', 'B1=R1'],
      { python: PYTHON },
    );
    assert.equal(matchRes.status, 0, matchRes.stderr);
    const matchJson = JSON.parse(matchRes.stdout);
    assert.equal(matchJson.summary.driverProfiles.B1, 'elite');
    assert.equal(matchJson.summary.driverProfiles.R1, 'elite');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('proposal_check piecesPerTrip, seed_cast role/volume/height selection, and scenario validation work with controls', () => {
  const script = `
import sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from proposal_check import check_proposal_against_answers, format_report_text
from seed_cast import seed_cast_from_answers
from concept_rehearsal import validate_scenario_dict, ScenarioConfigError, _remap_policy_for_alliance

# 1. proposal_check piecesPerTrip divides trip time across carried pieces; 1 piece/trip fails, 40 passes
answers = {
    "clock": {
        "robots_per_alliance": {"si": 3.0},
        "match_end": {"si": 160.0},
        "phases": [
            {"term": "Opening", "start": {"si": 0.0}, "end": {"si": 20.0}, "control": "AUTONOMOUS", "trace": {"rows": ["period.opening"]}},
            {"term": "Main", "start": {"si": 20.0}, "end": {"si": 160.0}, "control": "DRIVER_OPERATED", "trace": {"rows": ["period.main"]}},
        ],
    },
    "limits": {
        "mass": [
            {"subject": {"term": "BATTERY", "roles": ["BATTERY"]}, "excludes": [], "most": {"si": 6.58}, "trace": {"rows": ["limit.battery"]}},
            {"subject": {"term": "ROBOT", "roles": ["ROBOT"]}, "excludes": [{"roles": ["BUMPERS"]}], "most": {"si": 52.16}, "trace": {"rows": ["limit.robot-mass"]}},
            {"subject": {"term": "ROBOT", "roles": ["ROBOT"]}, "excludes": [], "most": {"si": 61.23}, "trace": {"rows": ["limit.robot-with-bumpers"]}},
        ],
        "envelope": [
            {"measure": "PERIMETER", "stage": "MATCH_START", "limits": [{"when": ["MATCH_START"], "most": {"si": 2.794}}]},
            {"measure": "HEIGHT", "stage": "MATCH_START", "limits": [{"when": ["MATCH_START"], "most": {"si": 1.067}}]},
            {"measure": "HEIGHT", "stage": "WHOLE_MATCH", "limits": []},
        ],
        "piece_counts": [
            {"per": ["EACH_ROBOT"], "when": ["MATCH_START"], "most": {"si": 8.0}},
            {"per": [{"term": "OPERATOR", "roles": []}], "when": ["WHOLE_MATCH"], "most": {"si": 2.0}},
        ],
    },
    "supply": {
        "pieces": [
            {"term": "alpha", "sizes": [{"measure": "DIAMETER", "value": {"nominal": {"si": 0.40}}}]},
            {"term": "beta", "sizes": [{"measure": "DIAMETER", "value": {"nominal": {"si": 0.15}}}]},
        ],
        "supplies": [{"total": True, "whose": "EACH_ALLIANCE", "most": {"si": 400.0}}],
        "routes": [{"id": "route.return"}],
    },
    "scoring": {
        "awards": [
            {"pieces": [{"term": "alpha"}], "trace": {"rows": ["award.a", "ach.alpha"]}},
            {"pieces": [{"term": "beta"}], "trace": {"rows": ["award.b1", "ach.beta"]}},
            {"pieces": [{"term": "beta"}], "trace": {"rows": ["award.b2", "ach.beta"]}},
            {"pieces": [{"term": "beta"}], "trace": {"rows": ["award.b3", "ach.beta"]}},
        ],
    },
    "field": {"zones": [{"term": "Alliance Zone"}]},
}

high_vol = {
    "feasibilityAssumptions": {"freeSpeedMps": 4.4, "efficiencyFactor": 0.72, "defaultRoundTripM": 7.0, "defaultHandlingS": 1.6},
    "matchLog": {
        "level": "QUALIFICATION",
        "alliances": [
            {"alliance": "BLUE", "happened": [{"achievement": "ach.beta", "period": "period.main", "robot": None, "count": 260}]},
            {"alliance": "RED", "happened": [{"achievement": "ach.beta", "period": "period.main", "robot": None, "count": 180}]},
        ],
    },
}
assert check_proposal_against_answers(answers, high_vol)["verdict"] == "FAIL"
high_vol_batch = {**high_vol, "feasibilityAssumptions": {**high_vol["feasibilityAssumptions"], "piecesPerTrip": 40}}
assert check_proposal_against_answers(answers, high_vol_batch)["verdict"] == "PASS"

# Undecided RP formatting does not crash on None
txt = format_report_text({
    "title": "T", "proposalId": "p", "verdict": "PASS", "season": "s", "level": "QUALIFICATION",
    "officialScore": {"BLUE": {"matchPoints": 64.0, "rankingPoints": None, "result": "WIN"}},
    "incompleteRules": ["ach.bonus-rp (missing events)"],
    "conservation": {"alliances": {"BLUE": {"proposedPieces": 6, "clockUtilization": 0.2}}, "findings": []},
})
assert "undecided RP" in txt and "[INCOMPLETE] ach.bonus-rp" in txt, txt

# 2. seed_cast handles dict per entries, picks ROBOT+BUMPERS-excluded mass, fits perimeter, reaches high when play height unbounded, picks award-leading piece, and guards defenders to DRIVER_OPERATED
seeded = seed_cast_from_answers(answers)
cycler = seeded["bots/median-cycler.json"]
workhorse = seeded["bots/kit-workhorse.json"]
assert cycler["mass"]["max"] > 40.0 and "limit.robot-mass" in cycler["mass"]["basis"], cycler["mass"]
assert 2 * (cycler["body"]["frameLength"]["value"] + cycler["body"]["frameWidth"]["value"]) <= 2.794, cycler["body"]
assert cycler["body"]["maxHeight"]["value"] >= 1.85, cycler["body"]["maxHeight"]
assert "beta" in cycler["storage"]["capacity"] and cycler["storage"]["capacity"]["beta"]["value"] > 8, cycler["storage"]
assert "beta" in workhorse["storage"]["capacity"], workhorse["storage"]
assert seeded["behaviors/corridor-warden.json"]["behaviors"][0]["when"]["phases"] == ["DRIVER_OPERATED"]

# 3. Bare seeded zone names remap to alliance-qualified native areas
remapped = _remap_policy_for_alliance(
    {"stock_selector": {"module": "nearest", "areas": {"zone.alliance-zone": {"priority": 2.0, "max_route_m": 12.0}}}},
    "BLUE",
    {"zone.alliance-zone blue 1", "zone.alliance-zone red 1"},
)
assert "zone.alliance-zone blue 1" in remapped["stock_selector"]["areas"], remapped

# 3b. Both-sides explicit areas are preserved (with distinct priorities intact); single-sided opposite area still mirrors (control)
both_sides = _remap_policy_for_alliance(
    {"stock_selector": {"module": "nearest", "areas": {
        "zone.alpha blue 1": {"priority": 2.5, "max_route_m": 12.0},
        "zone.alpha red 1": {"priority": 1.5, "max_route_m": 12.0},
    }}},
    "BLUE",
    {"zone.alpha blue 1", "zone.alpha red 1"},
)
assert set(both_sides["stock_selector"]["areas"].keys()) == {"zone.alpha blue 1", "zone.alpha red 1"}, both_sides
assert both_sides["stock_selector"]["areas"]["zone.alpha blue 1"]["priority"] == 2.5
assert both_sides["stock_selector"]["areas"]["zone.alpha red 1"]["priority"] == 1.5
single_side = _remap_policy_for_alliance(
    {"stock_selector": {"module": "nearest", "areas": {"zone.alpha red 1": {"priority": 2.0, "max_route_m": 12.0}}}},
    "BLUE",
    {"zone.alpha blue 1", "zone.alpha red 1"},
)
assert set(single_side["stock_selector"]["areas"].keys()) == {"zone.alpha blue 1"}, single_side

# 4. Retired planar scenario is refused with a clean migration message
try:
    validate_scenario_dict({"id": "old", "supplies": [], "targets": []}, Path("old.json"))
    raise AssertionError("expected ScenarioConfigError")
except ScenarioConfigError as exc:
    assert "retired planar" in str(exc)

print("WAVE1_UNIT_CHECKS_OK")
`;
  const res = spawnSync(PYTHON, ['-B', '-c', script], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /WAVE1_UNIT_CHECKS_OK/);
});

test('shipped example concept-rehearsal scenario runs cleanly and invalid proposals/scenarios exit 2 without traceback', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !hasKernel() && 'installed frc_design_kernel + game_model not available',
}, t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'agent-frc-wave1-cli-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  // 1. Shipped season-neutral example scenario runs end-to-end
  const exampleScenario = path.join(REPO_ROOT, 'examples/concept-rehearsal/scenario.json');
  const exRes = runConceptRehearsal(['match', '--scenario', exampleScenario, '--mode', 'kinematic', '--seconds', '12'], { python: PYTHON });
  assert.equal(exRes.status, 0, exRes.stderr);
  const exJson = JSON.parse(exRes.stdout);
  assert.equal(exJson.scenarioId, 'corridor-arena-example');

  // 2. Retired planar scenario exits 2 with clean stderr and no Traceback
  const oldScenario = path.join(tmp, 'old.json');
  writeFileSync(oldScenario, JSON.stringify({ id: 'old', supplies: [], targets: [] }));
  const oldRes = runConceptRehearsal(['match', '--scenario', oldScenario], { python: PYTHON });
  assert.equal(oldRes.status, 2);
  assert.match(oldRes.stderr, /retired planar/i);
  assert.doesNotMatch(oldRes.stderr, /Traceback/);

  // 3. Invalid proposal exits 2 with clean stderr and no Traceback
  const badProp = path.join(tmp, 'bad-proposal.json');
  writeFileSync(badProp, JSON.stringify({ matchLog: { level: 'QUALIFICATION', alliances: [{ alliance: 'BLUE', happened: [] }] } }));
  const badPropRes = runProposalCheck(['--season', path.join(REPO_ROOT, 'examples/concept-rehearsal/snapshot.json'), '--proposal', badProp], { python: PYTHON });
  assert.equal(badPropRes.status, 2);
  assert.match(badPropRes.stderr, /proposal-check:/);
  assert.doesNotMatch(badPropRes.stderr, /Traceback/);

  // 4. Every installed season (dynamically discovered) seeds valid LF-only concept@1 bots with robot mass (never battery mass)
  const seasonsProbe = spawnSync(PYTHON, ['-B', '-m', 'game_model', 'seasons'], { encoding: 'utf8' });
  if (seasonsProbe.status === 0 && seasonsProbe.stdout.trim()) {
    const installedSeasons = seasonsProbe.stdout.trim().split(/\r?\n/).filter(Boolean);
    for (const seasonId of installedSeasons) {
      const outDir = path.join(tmp, `cast-${seasonId}`);
      const seedRes = runSeedCast(['--season', seasonId, '--out-dir', outDir], { python: PYTHON });
      assert.equal(seedRes.status, 0, `${seasonId}: ${seedRes.stderr}`);
      for (const botFile of ['bots/kit-workhorse.json', 'bots/median-cycler.json']) {
        const rawText = readFileSync(path.join(outDir, botFile), 'utf8');
        assert.equal(rawText.includes('\r\n'), false, `${seasonId} ${botFile} must use LF`);
        const bot = JSON.parse(rawText);
        validateConceptBot(bot);
        assert.ok(bot.mass.max > 35, `${seasonId} ${botFile} mass.max ${bot.mass.max} must not be battery mass`);
      }
    }
  }
});

test('discover_meta --pack-replays writes cp3a-* runs per pressure, preserves seasonLabel/cp1-keep, and prunes stale cp3a-old-run', () => {
  // Failure caught: CP3a replay packing overwriting existing seasonLabel, losing cp1-* runs, leaking stale cp3a-* files,
  // or failing to emit cp3a-<pressure>-<champ>-vs-<counter> IDs and featuredReplays[].
  const helpRes = runMetaDiscover(['--help'], { python: PYTHON });
  assert.equal(helpRes.status, 0, helpRes.stderr);
  assert.match(helpRes.stdout, /--pack-replays/);
  assert.match(helpRes.stdout, /--replay-mode/);

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'agent-frc-cp3a-pack-'));
  try {
    const script = `
import gzip, json, sys, types
from pathlib import Path

sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from meta_discover import _resolve_meta_replay_mode, _slugify_token, discover_meta, main as meta_main
import concept_rehearsal
import concept_rehearsal_replay

# Control: mode resolution & slugify
assert _resolve_meta_replay_mode("physics3d") == "physics3d"
assert _resolve_meta_replay_mode("kinematic") == "kinematic"
assert _slugify_token("driver=rookie") == "driver-rookie"
assert _slugify_token("!!!") == "default"

root = Path(${JSON.stringify(tmp)})
scenario_path = root / "kickoff" / "scenario.json"
scenario_path.parent.mkdir(parents=True, exist_ok=True)
scenario_path.write_text(json.dumps({"id": "synth-cp3a", "scoringTargets": {}}), encoding="utf-8")

al_dir = root / "kickoff" / "alliances"
al_dir.mkdir(parents=True, exist_ok=True)
for aid in ("alpha", "bravo"):
    (al_dir / f"{aid}.json").write_text(json.dumps({
        "schema": "agent-frc/concept-alliance@1",
        "id": aid,
        "name": aid.title(),
        "authors": [aid],
        "members": [{"slot": 1, "driver": "veteran"}],
    }), encoding="utf-8")

replay_dir = root / "docs" / "concept" / "replays"
replay_dir.mkdir(parents=True, exist_ok=True)
# Pre-seed an existing manifest with custom seasonLabel, a non-cp3a run (cp1-keep), and a stale cp3a-old-run.
cp1_gz = replay_dir / "cp1-keep.trace.json.gz"
cp1_gz.write_bytes(gzip.compress(b'{"id":"cp1-keep"}\\n', mtime=0))
cp1_nat = replay_dir / "cp1-keep.native.json"
cp1_nat.write_text('{"nativeOutcome": null}\\n', encoding="utf-8")
old_gz = replay_dir / "cp3a-old-run.trace.json.gz"
old_gz.write_bytes(gzip.compress(b'{"id":"cp3a-old-run"}\\n', mtime=0))
old_nat = replay_dir / "cp3a-old-run.native.json"
old_nat.write_text('{"nativeOutcome": null}\\n', encoding="utf-8")
orphan_raw = replay_dir / "orphan.trace.json"
orphan_raw.write_text('{}', encoding="utf-8")

(replay_dir / "manifest.json").write_text(json.dumps({
    "schema": "agent-frc/concept-replay-manifest@1",
    "seasonLabel": "2099 SYNTHETIC",
    "runs": [
        {"id": "cp1-keep", "title": "CP1 Keep", "mode": "kinematic", "trace": "cp1-keep.trace.json.gz", "native": "cp1-keep.native.json", "score": {"blue": 0, "red": 0}},
        {"id": "cp3a-old-run", "title": "Stale CP3a", "mode": "kinematic", "trace": "cp3a-old-run.trace.json.gz", "native": "cp3a-old-run.native.json", "score": {"blue": 10, "red": 5}},
    ],
}, indent=2) + "\\n", encoding="utf-8")

def fake_run(sc_path, mode, seconds, overrides, *args, blue_alliance_path=None, red_alliance_path=None, save_frames=False, **kwargs):
    b_id = json.loads(Path(blue_alliance_path).read_text(encoding="utf-8"))["id"]
    r_id = json.loads(Path(red_alliance_path).read_text(encoding="utf-8"))["id"]
    b_pts = 40.0 if b_id == "alpha" else 20.0
    r_pts = 40.0 if r_id == "alpha" else 20.0
    return {
        "scenarioId": "synth-cp3a",
        "summary": {
            "mode": mode,
            "blueMatchPoints": b_pts,
            "redMatchPoints": r_pts,
            "timeBuckets": {"B1": {"windowWaitS": 2.0, "defendS": 0.0, "doubleCommits": 0.0, "corridorBlocks": 0.0}},
        },
        "frames": [] if save_frames else None,
        "nativeOutcome": None,
    }

orig_run = concept_rehearsal._load_scenario_and_run
concept_rehearsal._load_scenario_and_run = fake_run
try:
    json_out = root / "kickoff" / "meta-matrix.json"
    rc = meta_main([
        "--scenario", str(scenario_path),
        "--alliances-dir", str(al_dir),
        "--pressures", "driver=rookie,elite",
        "--workers", "1",
        "--pack-replays", str(replay_dir),
        "--replay-mode", "kinematic",
        "--json-out", str(json_out),
    ])
    assert rc == 0, rc
finally:
    concept_rehearsal._load_scenario_and_run = orig_run

rep = json.loads(json_out.read_text(encoding="utf-8"))
assert rep["packedReplayDir"] == "docs/concept/replays", rep["packedReplayDir"]
assert len(rep["pressures"]) == 2
expected_ids = ["cp3a-driver-rookie-alpha-vs-bravo", "cp3a-driver-elite-alpha-vs-bravo"]
for slice_rep, exp_id in zip(rep["pressures"], expected_ids):
    fr = slice_rep["featuredReplays"]
    assert len(fr) == 1, fr
    assert fr[0]["runId"] == exp_id, fr
    assert fr[0]["kind"] == "champion-vs-counter"
    assert fr[0]["mode"] == "kinematic"
    assert fr[0]["score"] == {"blue": 40.0, "red": 20.0}

manifest = json.loads((replay_dir / "manifest.json").read_text(encoding="utf-8"))
assert manifest["seasonLabel"] == "2099 SYNTHETIC", manifest["seasonLabel"]
run_ids = [r["id"] for r in manifest["runs"]]
assert "cp1-keep" in run_ids, run_ids
assert "cp3a-old-run" not in run_ids, run_ids
for exp_id in expected_ids:
    assert exp_id in run_ids, run_ids
    row = next(r for r in manifest["runs"] if r["id"] == exp_id)
    assert row.get("phase") == "cp3a", row
assert cp1_gz.is_file() and cp1_nat.is_file()
assert not old_gz.exists() and not old_nat.exists() and not orphan_raw.exists()
print("CP3A_PACK_OK")
`;
    const res = spawnSync(PYTHON, ['-B', '-c', script], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /CP3A_PACK_OK/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('meta_discover caps long cp3a replay run_id slugs to <= 64 chars with unique hash suffixes while preserving short slugs', () => {
  // Catches: Windows MAX_PATH (> 260 chars) failures caused by unbounded auto-combo CP3a replay filenames,
  // hash collisions between long matchups sharing a prefix, or unnecessary truncation of short readable slugs.
  const script = `
import re, sys
sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
from meta_discover import _build_cp3a_run_id

# Short slugs stay intact and readable.
assert _build_cp3a_run_id("alpha", "bravo", "default", multi_pressure=False) == "cp3a-alpha-vs-bravo"
assert _build_cp3a_run_id("alpha", "bravo", "driver=rookie", multi_pressure=True) == "cp3a-driver-rookie-alpha-vs-bravo"

# Exactly 64 chars stays untruncated.
exact_64 = "cp3a-" + ("a" * 50) + "-vs-" + ("b" * 5)
assert len(exact_64) == 64
assert _build_cp3a_run_id("a" * 50, "b" * 5, "default", multi_pressure=False) == exact_64

# Long auto-combo matchups truncate deterministically to <= 64 chars with an 8-char hex SHA-256 suffix.
long_champ = "auto-combo-specialist-alpha-climber-beta-defender-gamma-v1"
long_opp_1 = "auto-combo-specialist-alpha-climber-beta-cycler-delta-v1"
long_opp_2 = "auto-combo-specialist-alpha-climber-beta-cycler-epsilon-v1"
rid_1a = _build_cp3a_run_id(long_champ, long_opp_1, "driver=rookie", multi_pressure=True)
rid_1b = _build_cp3a_run_id(long_champ, long_opp_1, "driver=rookie", multi_pressure=True)
rid_2 = _build_cp3a_run_id(long_champ, long_opp_2, "driver=rookie", multi_pressure=True)
assert rid_1a == rid_1b, (rid_1a, rid_1b)
assert len(rid_1a) <= 64, (len(rid_1a), rid_1a)
assert len(rid_2) <= 64, (len(rid_2), rid_2)
assert re.search(r"-[0-9a-f]{8}$", rid_1a), rid_1a
assert re.search(r"-[0-9a-f]{8}$", rid_2), rid_2
# Negative control: two distinct matchups sharing the entire 55-char prefix get distinct hashes.
assert rid_1a != rid_2, (rid_1a, rid_2)
assert rid_1a[:40] == rid_2[:40]
print("CP3A_RUN_ID_CAP_OK")
`;
  const res = spawnSync(PYTHON, ['-B', '-c', script], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /CP3A_RUN_ID_CAP_OK/);
});
