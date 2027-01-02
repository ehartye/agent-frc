/** @lane merge */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {validateConceptBot} from '../scripts/concept-bot.mjs';
import {analyzeTournament} from '../scripts/concept-tournament.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

test('seed_cast seeds multi-piece place bots using piece.<id> trace rows and handles absent perimeter limit', () => {
  // Catches dropped 2nd/3rd/4th scored pieces on starter place bots, term-vs-id token mismatch, and empty perimeter crash.
  const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
from seed_cast import _piece_key_from_answer, seed_cast_from_answers

assert _piece_key_from_answer({"term": "Long Box Name", "trace": {"rows": ["piece.bx"]}}) == "bx"
assert _piece_key_from_answer({"term": "Fallback Disk"}) == "fallback-disk"

ans = {
    "clock": {"robots_per_alliance": {"si": 3}},
    "limits": {
        "mass": [{"most": {"si": 54.0}, "subject": {"roles": ["ROBOT"]}}],
        "envelope": [
            {"measure": "PERIMETER", "stage": "MATCH_START", "limits": []},
            {"measure": "HEIGHT", "stage": "MATCH_START", "limits": [{"most": {"si": 1.9}, "when": ["MATCH_START"]}]},
        ],
        "piece_counts": [],
    },
    "supply": {
        "pieces": [
            {"term": "Alpha Cube", "sizes": [{"measure": "WIDTH", "value": {"nominal": {"si": 0.40}}}], "trace": {"rows": ["piece.alpha-cube"]}},
            {"term": "Large Cylinder Container", "sizes": [{"measure": "WIDTH", "value": {"nominal": {"si": 0.55}}}], "trace": {"rows": ["piece.cyl"]}},
            {"term": "Beta Token", "sizes": [{"measure": "WIDTH", "value": {"nominal": {"si": 0.18}}}], "trace": {"rows": ["piece.beta-token"]}},
        ],
    },
    "scoring": {
        "awards": [
            {"pieces": [{"term": "Alpha Cube"}, {"term": "Alpha Cube"}]},
            {"pieces": [{"term": "Alpha Cube"}, {"term": "Large Cylinder Container"}]},
            {"pieces": [{"term": "Beta Token"}]},
        ],
    },
    "field": {"zones": [{"term": "yard"}]},
}

from types import SimpleNamespace
files = seed_cast_from_answers(ans, native_areas=["zone.yard"], field=SimpleNamespace(items=()))
print(json.dumps({
    "kit": files["bots/kit-workhorse.json"],
    "median": files["bots/median-cycler.json"],
    "strong": files["bots/strong-cycler.json"],
}))
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8', windowsHide: true});
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  for (const key of ['kit', 'median', 'strong']) {
    validateConceptBot(data[key]);
    assert.ok(data[key].body.frameLength.value <= 0.7 + 1e-6);
    const capKeys = new Set(Object.keys(data[key].storage.capacity));
    assert.deepEqual([...capKeys].sort(), ['alpha-cube', 'beta-token', 'cyl']);
  }
  assert.equal(data.strong.inputs.length, 2);
  assert.equal(data.strong.outputs.length, 2);
  assert.deepEqual([...new Set([...data.strong.inputs.flatMap(i => i.pieces)])].sort(), ['alpha-cube', 'beta-token', 'cyl']);
  assert.ok(data.median.outputs[0].place.releaseHeight.min <= 0.15, 'seeded releaseHeight.min must cover low place targets');
});

test('seed_cast discovers MATCH_START platform Touches (expanding groupings), respects NOT_IN zones, and skips zone.* openings in fallback',
  {skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Run the CAD kernel checks at the qualified station'}, () => {
  // Catches robots placed off elevated starting platforms, inside forbidden start zones, or zone.* planes turned into ranged targets.
  const pyCode = `
import json, sys
from types import SimpleNamespace
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
import seed_cast
from game_model import Requirement
from game_model.geometry_types import GeometryKind
from game_model.scoring import Copy, InZone, Touches
from game_model.vocab import Alliance, Side, Stage, ThingKind, ZoneTest
import frc_design_kernel.trials.spatial_oracle as so
import frc_design_kernel.trials.concept_endgame as ceg
import frc_design_kernel.trials.concept_field as cf
import frc_design_kernel.trials.concept_geometry as cg
import frc_design_kernel.trials.concept_human_transport as cht

robot_actor = SimpleNamespace(id="thing.robot", kind=ThingKind.ROBOT)
pad_1 = SimpleNamespace(id="thing.pad-one", kind=ThingKind.FIXED_STRUCTURE)
pad_2 = SimpleNamespace(id="thing.pad-two", kind=ThingKind.FIXED_STRUCTURE)
pad_grp = SimpleNamespace(id="thing.pad-group", kind=ThingKind.GROUPING, members=(pad_1, pad_2))
field_obj = SimpleNamespace(id="thing.field", kind=ThingKind.FIELD)
start_z = SimpleNamespace(id="zone.start-area")
ban_z = SimpleNamespace(id="zone.no-start")

def make_copy(of, side=Side.OWN):
    obj = object.__new__(Copy)
    object.__setattr__(obj, "of", of)
    object.__setattr__(obj, "side", side)
    return obj

def make_touches(things):
    obj = object.__new__(Touches)
    object.__setattr__(obj, "robot", SimpleNamespace())
    object.__setattr__(obj, "part", robot_actor)
    object.__setattr__(obj, "things", things)
    object.__setattr__(obj, "touching", True)
    return obj

def make_in_zone(test, zones):
    obj = object.__new__(InZone)
    object.__setattr__(obj, "robot", SimpleNamespace())
    object.__setattr__(obj, "part", robot_actor)
    object.__setattr__(obj, "test", test)
    object.__setattr__(obj, "zones", zones)
    return obj

class FakeSeason:
    def __init__(self, reqs):
        self._reqs = reqs
    def of_type(self, cls):
        return self._reqs if cls is Requirement else ()

plat_season = FakeSeason((SimpleNamespace(
    when=(Stage.MATCH_START,),
    actor=robot_actor,
    demands=(make_touches((pad_grp,)), make_in_zone(ZoneTest.PARTLY_IN, (make_copy(start_z),))),
),))
carpet_season = FakeSeason((SimpleNamespace(
    when=(Stage.MATCH_START,),
    actor=robot_actor,
    demands=(make_touches((field_obj, pad_1)), make_in_zone(ZoneTest.NOT_IN, (make_copy(ban_z),))),
),))

assert sorted(seed_cast._discover_match_start_support_thing_ids(plat_season)) == ["thing.pad-one", "thing.pad-two"]
# Failing control: when thing.field is allowed, do not restrict starts to elevated platforms.
assert seed_cast._discover_match_start_support_thing_ids(carpet_season) == set()
assert seed_cast._discover_match_start_forbidden_zone_ids(carpet_season) == {"zone.no-start"}

class FakePiece:
    def __init__(self, plan, band=(0.0, 0.06)):
        self.plan = plan
        self.band = band

def rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]

fake_field = SimpleNamespace(
    boundary=rect(-8.0, -4.0, 8.0, 4.0),
    items=(
        SimpleNamespace(kind=GeometryKind.SHAPE, of="zone.start-area", alliance=Alliance.BLUE, copy=1, pieces=(FakePiece(rect(5.5, -3.5, 7.9, 3.5), (0.0, 3.0)),)),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="zone.start-area", alliance=Alliance.RED, copy=1, pieces=(FakePiece(rect(-7.9, -3.5, -5.5, 3.5), (0.0, 3.0)),)),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="thing.pad-one", alliance=Alliance.BLUE, copy=1, pieces=(FakePiece(rect(5.6, -1.6, 6.8, 1.6), (0.0, 0.06)),)),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="thing.pad-two", alliance=Alliance.BLUE, copy=1, pieces=(FakePiece(rect(6.8, 0.6, 7.9, 1.6), (0.0, 0.22)),)),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="thing.pad-two", alliance=Alliance.BLUE, copy=2, pieces=(FakePiece(rect(6.8, -1.6, 7.9, -0.6), (0.0, 0.22)),)),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="thing.pad-one", alliance=Alliance.RED, copy=1, pieces=(FakePiece(rect(-6.8, -1.6, -5.6, 1.6), (0.0, 0.06)),)),
        SimpleNamespace(kind=GeometryKind.OPENING, of="zone.plane-line", alliance=Alliance.BLUE, copy=1, center=(2.0, 0.0, 0.5), outline=(), through=(1.0, 0.0, 0.0), pieces=()),
    ),
)

orig_disc = so.discover_scoring_targets_from_field
orig_eg = ceg.discover_endgame_targets
orig_guards = cf.extract_launch_zone_guards
orig_sup = cg.extract_season_supplies
orig_after = cht.intuit_after_score_by_opening
try:
    so.discover_scoring_targets_from_field = lambda s, f, graph=None: ()
    ceg.discover_endgame_targets = lambda s, f: {}
    cf.extract_launch_zone_guards = lambda s, f: {}
    cg.extract_season_supplies = lambda s, f: {"staffed_supplies": ()}
    cht.intuit_after_score_by_opening = lambda s, f, sup: {}
    built = seed_cast.build_starter_scenario_and_graph("synth", plat_season, fake_field, {"clock": {"robots_per_alliance": {"si": 3}}}, ["zone.start-area blue 1"])
finally:
    so.discover_scoring_targets_from_field = orig_disc
    ceg.discover_endgame_targets = orig_eg
    cf.extract_launch_zone_guards = orig_guards
    cg.extract_season_supplies = orig_sup
    cht.intuit_after_score_by_opening = orig_after

sc = built["scenario.json"]
blue_pts = [r["startXY"] for r in sc["robots"] if r["alliance"] == "BLUE"]
print(json.dumps({"bluePts": blue_pts, "blueTargets": sc["scoringTargets"].get("BLUE", [])}))
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8', windowsHide: true});
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  assert.equal(data.blueTargets.length, 0, 'zone.* plane opening must not leak into scoringTargets');
  assert.ok(data.bluePts.every(([x, y]) => x >= 5.6 && x <= 7.9 && Math.abs(y) <= 1.6), `BLUE starts must lie on pad-one/pad-two: ${JSON.stringify(data.bluePts)}`);
});

test('proposal_check suppresses superseded Cap upgrade rows and honors optional deemed_by without double-counting', () => {
  // Catches double-counted pieces/robot-s on most=1 upgraded award pairs and spurious uncredited-count on deemed_by rows.
  const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
from proposal_check import check_proposal_against_answers

ans = {
    "clock": {
        "robots_per_alliance": {"si": 3},
        "match_end": {"si": 150},
        "phases": [
            {"term": "auto", "start": {"si": 0}, "end": {"si": 15}, "trace": {"rows": ["period.auto"]}},
            {"term": "teleop", "start": {"si": 15}, "end": {"si": 150}, "trace": {"rows": ["period.teleop"]}},
        ],
    },
    "supply": {"supplies": [{"total": True, "most": {"si": 30}}], "routes": []},
    "scoring": {
        "awards": [
            {"pieces": [{"term": "token"}], "trace": {"rows": ["ach.set-low", "period.auto"]}},
            {"pieces": [{"term": "token"}], "trace": {"rows": ["ach.set-high", "period.auto"]}},
        ],
    },
}
season_idx = {
    "paidPeriods": {
        "ach.set-low": {"period.auto"},
        "ach.set-high": {"period.auto"},
        "ach.bonus-low": {"period.teleop"},
        "ach.bonus-high": {"period.teleop"},
    },
    "creditLeadIds": set(),
    "passiveIds": set(),
    "establishmentIds": set(),
    "conditionDependents": {},
    "baseToSplits": {},
    "capUpgrades": [
        {"per": "EACH_ALLIANCE", "values": {"ach.set-low": 6.0, "ach.set-high": 20.0}},
        {"per": "EACH_ROBOT", "values": {"ach.bonus-low": 3.0, "ach.bonus-high": 12.0}},
    ],
}

# Alliance cap upgrade + deemed_by + same-robot cap upgrade: only 1 piece & 1 high bonus charged.
prop_up = {
    "matchLog": {"alliances": [{"alliance": "BLUE", "happened": [
        {"achievement": "ach.set-low", "period": "period.auto", "count": 1},
        {"achievement": "ach.set-high", "period": "period.auto", "count": 1},
        {"achievement": "ach.bonus-low", "period": "period.teleop", "robot": 1, "count": 1},
        {"achievement": "ach.bonus-high", "period": "period.teleop", "robot": 1, "count": 1},
        {"achievement": "ach.rule-deemed", "period": "period.teleop", "count": 1, "deemed_by": "req.r1"},
    ]}]},
}
r_up = check_proposal_against_answers(ans, prop_up, season_index=season_idx)

# Failing control: different robot slots (robot 1 vs robot 2) must BOTH charge their respective fixedS.
prop_sep = {
    "matchLog": {"alliances": [{"alliance": "BLUE", "happened": [
        {"achievement": "ach.bonus-low", "period": "period.teleop", "robot": 2, "count": 1},
        {"achievement": "ach.bonus-high", "period": "period.teleop", "robot": 1, "count": 1},
    ]}]},
}
r_sep = check_proposal_against_answers(ans, prop_sep, season_index=season_idx)

print(json.dumps({
    "upVerdict": r_up["verdict"],
    "upPieces": r_up["alliances"]["BLUE"]["proposedPieces"],
    "upFindings": r_up["findings"],
    "sepReqS": r_sep["alliances"]["BLUE"]["requiredRobotS"],
}))
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8', windowsHide: true});
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  assert.equal(data.upVerdict, 'PASS');
  assert.equal(data.upPieces, 1, 'superseded lower award and deemed_by row must not double-count pieces');
  assert.equal(data.upFindings.length, 0, 'no spurious uncredited-count finding on deemed_by');
  assert.equal(data.sepReqS, 5.0, 'distinct robot slots in EACH_ROBOT cap must both retain their 2.5s budget');
});

test('kickoff_motions deduplicates piece slugs and classifies opening string periods as auto', () => {
  // Catches duplicate piece slugs in multi-ref awards and opening-period string IDs misclassified as teleop.
  const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
from kickoff_motions import _period_label, extract_motions_catalog

phases = [
    {"start": {"si": 0.0}, "end": {"si": 15.0}, "control": "DRIVER_OPERATED", "trace": {"rows": ["period.opening-window"]}},
    {"start": {"si": 15.0}, "end": {"si": 150.0}, "control": "DRIVER_OPERATED", "trace": {"rows": ["period.teleop"]}},
]
assert _period_label(["period.opening-window"], phases) == "auto"
assert _period_label(["period.teleop"], phases) == "teleop"

ans = {
    "clock": {"robots_per_alliance": {"si": 3}, "match_end": {"si": 150}, "phases": phases},
    "limits": {"mass": [], "envelope": []},
    "supply": {"pieces": [{"term": "Cube", "sizes": []}]},
    "scoring": {"awards": [{"term": "Pair", "pieces": [{"term": "Cube"}, {"term": "Cube"}], "periods": ["period.opening-window"], "value": {"si": 6}}]},
    "field": {},
}
cat = extract_motions_catalog(ans, season_id="synthetic")
scoring = [m for m in cat["motions"] if m["kind"] == "scoring"]
assert len(scoring) == 1
print(json.dumps({"period": scoring[0]["period"], "pieces": scoring[0]["pieces"]}))
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8', windowsHide: true});
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  assert.equal(data.period, 'auto');
  assert.deepEqual(data.pieces, ['cube']);
});

test('meta_discover and analyzeTournament handle 0-RP Qualification-Average seasons cleanly without NaN', () => {
  // Catches NaN/division-by-zero in 0-RP seasons and missing meanMatchPoints on meta_discover leaderboards.
  const pyCode = `
import json, math, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
from meta_discover import _aggregate_pressure_reports

ids = ["alpha", "bravo"]
meta = {"alpha": {"name": "Alpha"}, "bravo": {"name": "Bravo"}}
pressures = [{"label": "default"}]
completed = [
    {"pIdx": 0, "kind": "fwd", "i": 0, "j": 1, "seed": 1, "bluePts": 80.0, "redPts": 40.0, "timeBuckets": {}},
    {"pIdx": 0, "kind": "rev", "i": 0, "j": 1, "seed": 1, "bluePts": 50.0, "redPts": 90.0, "timeBuckets": {}},
]
rep = _aggregate_pressure_reports(ids, meta, pressures, completed, n_seeds=1)
json.dumps(rep, allow_nan=False)
bad_failed = False
try:
    _aggregate_pressure_reports(ids, meta, pressures, [{**completed[0], "bluePts": float("nan")}, completed[1]], n_seeds=1)
except ValueError:
    bad_failed = True
print(json.dumps({"leaderboard": rep[0]["leaderboard"], "badFailed": bad_failed}))
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8', windowsHide: true});
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  assert.equal(data.badFailed, true, 'non-finite match score must fail loudly');
  const alpha = data.leaderboard.find(r => r.id === 'alpha');
  const bravo = data.leaderboard.find(r => r.id === 'bravo');
  assert.equal(alpha.meanMatchPoints, 85);
  assert.equal(bravo.meanMatchPoints, 45);
  assert.equal(alpha.meanMargin, 40);

  // analyzeTournament with 0 RP and empty bonusRpRates produces clean ranking and zero NaN.
  const out = analyzeTournament({
    baseRoles: [{id: 'alpha'}, {id: 'beta'}],
    contexts: [{id: 'c1'}],
    cells: [
      {role: 'alpha', context: 'c1', margin: 40, meanRp: 0, bonusRpRates: {}, trials: [{seed: 1, score: {blue: 80, red: 40}}]},
      {role: 'beta', context: 'c1', margin: -40, meanRp: 0, bonusRpRates: {}, trials: [{seed: 1, score: {blue: 40, red: 80}}]},
    ],
  });
  assert.equal(out.leader, 'alpha');
  assert.equal(out.ranking[0].meanRp, 0);
  assert.equal(out.ranking[0].meanMargin, 40);
  assert.ok(Number.isFinite(out.ranking[0].meanMargin));
});

test('seed_cast seeds wall-backed startXY flush against MATCH_START required wall and clear of forbidden zones',
  {skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Run the CAD kernel checks at the qualified station'}, () => {
  // Catches robots placed off a required MATCH_START alliance wall or with bumper corners overlapping a forbidden zone.
  const pyCode = `
import json, math, sys
from types import SimpleNamespace
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
import seed_cast
from game_model import Requirement
from game_model.field import Thing
from game_model.geometry_types import GeometryKind
from game_model.scoring import Copy, InZone, Touches
from game_model.vocab import Alliance, Belonging, Must, Side, Stage, Support, ThingKind, ZoneTest
import frc_design_kernel.trials.spatial_oracle as so
import frc_design_kernel.trials.concept_endgame as ceg
import frc_design_kernel.trials.concept_field as cf
import frc_design_kernel.trials.concept_geometry as cg
import frc_design_kernel.trials.concept_human_transport as cht
from frc_design_kernel.trials.start_wall import polygon_distance_2d, robot_start_wall_touches

def make_thing(tid, kind, belongs=Belonging.EACH_ALLIANCE):
    obj = object.__new__(Thing)
    object.__setattr__(obj, "id", tid)
    object.__setattr__(obj, "kind", kind)
    object.__setattr__(obj, "belongs", belongs)
    return obj

robot_actor = make_thing("thing.robot", ThingKind.ROBOT, Belonging.EACH_ROBOT)
wall_thing = make_thing("thing.end-wall", ThingKind.FIXED_STRUCTURE, Belonging.EACH_ALLIANCE)
ban_zone = SimpleNamespace(id="zone.restricted-slot")

def make_copy(of, side=Side.OWN):
    obj = object.__new__(Copy)
    object.__setattr__(obj, "of", of)
    object.__setattr__(obj, "side", side)
    return obj

def make_touches(things, support=Support.CONTACT, touching=True):
    obj = object.__new__(Touches)
    object.__setattr__(obj, "robot", SimpleNamespace())
    object.__setattr__(obj, "part", robot_actor)
    object.__setattr__(obj, "things", things)
    object.__setattr__(obj, "support", support)
    object.__setattr__(obj, "touching", touching)
    return obj

def make_in_zone(test, zones):
    obj = object.__new__(InZone)
    object.__setattr__(obj, "robot", SimpleNamespace())
    object.__setattr__(obj, "part", robot_actor)
    object.__setattr__(obj, "test", test)
    object.__setattr__(obj, "zones", zones)
    return obj

class FakeSeason:
    def __init__(self, reqs):
        self._reqs = reqs
    def of_type(self, cls):
        return self._reqs if cls is Requirement else ()

class FakePiece:
    def __init__(self, plan, band=(0.0, 1.5)):
        self.plan = plan
        self.band = band

def rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]

wall_req = SimpleNamespace(
    must=Must.MUST,
    when=(Stage.MATCH_START,),
    actor=robot_actor,
    demands=(
        make_touches((make_copy(wall_thing),), support=Support.CONTACT, touching=True),
        make_in_zone(ZoneTest.NOT_IN, (make_copy(ban_zone),)),
    ),
)
# Failing control: Support.SOME (not CONTACT) must NOT trigger wall-backed start placement.
ctrl_req = SimpleNamespace(
    must=Must.MUST,
    when=(Stage.MATCH_START,),
    actor=robot_actor,
    demands=(
        make_touches((make_copy(wall_thing),), support=Support.SOME, touching=True),
    ),
)

wall_season = FakeSeason((wall_req,))
ctrl_season = FakeSeason((ctrl_req,))

blue_ban = rect(7.2, -1.5, 8.2, -0.2)
red_ban = rect(-8.2, 0.2, -7.2, 1.5)
fake_field = SimpleNamespace(
    boundary=rect(-8.2, -4.0, 8.2, 4.0),
    items=(
        SimpleNamespace(kind=GeometryKind.SHAPE, of="thing.end-wall", alliance=Alliance.BLUE, copy=1, pieces=(FakePiece(rect(8.2, -3.5, 8.6, 3.5)),)),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="thing.end-wall", alliance=Alliance.RED, copy=1, pieces=(FakePiece(rect(-8.6, -3.5, -8.2, 3.5)),)),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="zone.restricted-slot", alliance=Alliance.BLUE, copy=1, pieces=(FakePiece(blue_ban, (0.0, 3.0)),)),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="zone.restricted-slot", alliance=Alliance.RED, copy=1, pieces=(FakePiece(red_ban, (0.0, 3.0)),)),
    ),
)

orig_disc = so.discover_scoring_targets_from_field
orig_eg = ceg.discover_endgame_targets
orig_guards = cf.extract_launch_zone_guards
orig_sup = cg.extract_season_supplies
orig_after = cht.intuit_after_score_by_opening
try:
    so.discover_scoring_targets_from_field = lambda s, f, graph=None: ()
    ceg.discover_endgame_targets = lambda s, f: {}
    cf.extract_launch_zone_guards = lambda s, f: {}
    cg.extract_season_supplies = lambda s, f: {"staffed_supplies": ()}
    cht.intuit_after_score_by_opening = lambda s, f, sup: {}
    ans = {"clock": {"robots_per_alliance": {"si": 3}}}
    built = seed_cast.build_starter_scenario_and_graph("synth-wall", wall_season, fake_field, ans, ["zone.field none 1"])
    built_ctrl = seed_cast.build_starter_scenario_and_graph("synth-wall", ctrl_season, fake_field, ans, ["zone.field none 1"])
finally:
    so.discover_scoring_targets_from_field = orig_disc
    ceg.discover_endgame_targets = orig_eg
    cf.extract_launch_zone_guards = orig_guards
    cg.extract_season_supplies = orig_sup
    cht.intuit_after_score_by_opening = orig_after

wall_targets = seed_cast._discover_start_wall_targets(wall_season, fake_field)
ctrl_targets = seed_cast._discover_start_wall_targets(ctrl_season, fake_field)
robots = built["scenario.json"]["robots"]
ctrl_blue_xs = [r["startXY"][0] for r in built_ctrl["scenario.json"]["robots"] if r["alliance"] == "BLUE"]
print(json.dumps({
    "robots": robots,
    "ctrlBlueXs": ctrl_blue_xs,
    "ctrlHasWallTargets": bool(ctrl_targets),
    "blueTouches": [
        robot_start_wall_touches(wall_targets, r["alliance"], tuple(r["startXY"]), r["startYawRad"], 0.43, 0.43)
        for r in robots
    ],
    "blueBanDists": [
        round(polygon_distance_2d(
            ((r["startXY"][0]-0.43, r["startXY"][1]-0.43), (r["startXY"][0]+0.43, r["startXY"][1]-0.43),
             (r["startXY"][0]+0.43, r["startXY"][1]+0.43), (r["startXY"][0]-0.43, r["startXY"][1]+0.43)),
            blue_ban if r["alliance"] == "BLUE" else red_ban
        ), 4)
        for r in robots
    ],
}))
`;
  const res = spawnSync(PYTHON, ['-B', '-c', pyCode], {encoding: 'utf8', windowsHide: true});
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);

  // Failing control: without Support.CONTACT, wall-backed placement is not triggered.
  assert.equal(data.ctrlHasWallTargets, false);
  assert.ok(data.ctrlBlueXs.every(x => x < 7.0), `control without CONTACT should not snap to wall: ${JSON.stringify(data.ctrlBlueXs)}`);

  // Positive check: all 6 robots backed within 0.02 m of wall face, emit CONTACT, and stay strictly outside forbidden zone.
  assert.equal(data.robots.length, 6);
  for (let i = 0; i < data.robots.length; i++) {
    const r = data.robots[i];
    const expectedAbsX = 8.2 - 0.44;
    assert.ok(Math.abs(Math.abs(r.startXY[0]) - expectedAbsX) <= 0.02, `${r.id} start x=${r.startXY[0]} not flush with wall`);
    assert.equal(data.blueTouches[i].length, 1, `${r.id} must emit CONTACT with required start wall`);
    assert.equal(data.blueTouches[i][0].kind, 'CONTACT');
    assert.ok(data.blueBanDists[i] > 0.0, `${r.id} bumper corners must stay strictly outside forbidden zone`);
  }

  for (const al of ['BLUE', 'RED']) {
    const grp = data.robots.filter(r => r.alliance === al);
    assert.ok(grp[0].startXY[1] < grp[1].startXY[1] && grp[1].startXY[1] < grp[2].startXY[1], `${al} robots must be ordered by y`);
    for (let a = 0; a < grp.length; a++) {
      for (let b = a + 1; b < grp.length; b++) {
        const d = Math.hypot(grp[a].startXY[0] - grp[b].startXY[0], grp[a].startXY[1] - grp[b].startXY[1]);
        assert.ok(d >= 1.25, `${al} robots ${grp[a].id}/${grp[b].id} too close: ${d}`);
      }
    }
  }
});
