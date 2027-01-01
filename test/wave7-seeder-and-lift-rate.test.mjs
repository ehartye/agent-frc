/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { compileConceptBot, validateConceptBot } from '../scripts/concept-bot.mjs';
import { betterDirection } from '../scripts/concept-tournament.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makePlaceConcept(liftRate) {
  return {
    schema: 'frc-design-kernel/concept@1',
    id: 'placer-lift-test',
    name: 'Placer Lift Test',
    basis: 'Synthetic unit test concept for optional place.liftRate',
    body: {
      frameLength: { value: 28, unit: 'in', label: 'assumed', basis: 'test' },
      frameWidth: { value: 28, unit: 'in', label: 'assumed', basis: 'test' },
      bumper: { value: 3.25, unit: 'in', label: 'assumed', basis: 'test' },
      stowedHeight: { value: 22, unit: 'in', label: 'assumed', basis: 'test' },
      maxHeight: { value: 78, unit: 'in', label: 'assumed', basis: 'test' },
      maxReach: { value: 12, unit: 'in', label: 'assumed', basis: 'test' },
    },
    drive: {
      type: 'swerve',
      topSpeed: { value: 4.5, unit: 'm/s', label: 'assumed', basis: 'test' },
      accel: { value: 4.0, unit: 'm/s2', label: 'assumed', basis: 'test' },
      rotation: { value: 360, unit: 'deg/s', label: 'assumed', basis: 'test' },
    },
    inputs: [{
      id: 'in-front', face: 'front', pieces: ['orb'],
      width: { value: 0.5, unit: 'm', label: 'assumed', basis: 'test' },
      extension: { value: 0.1, unit: 'm', label: 'assumed', basis: 'test' },
      headingTolerance: { value: 30, unit: 'deg', label: 'assumed', basis: 'test' },
      acquireHeight: { min: 0.0, max: 0.3, unit: 'm', label: 'assumed', basis: 'test' },
      secondsPerPiece: { value: 0.4, unit: 's', label: 'assumed', basis: 'test' },
      requiresStop: false,
    }],
    storage: {
      capacity: { orb: { value: 1, unit: 'pieces', label: 'assumed', basis: 'test' } },
      transferTime: { value: 0.1, unit: 's', label: 'assumed', basis: 'test' },
    },
    outputs: [{
      id: 'out-place', face: 'front', kind: 'place', pieces: ['orb'],
      secondsPerPiece: { value: 0.5, unit: 's', label: 'assumed', basis: 'test' },
      requiresStop: true,
      successFraction: { value: 0.95, unit: '1', label: 'assumed', basis: 'test' },
      place: {
        standOff: { min: 0.05, max: 0.25, unit: 'm', label: 'assumed', basis: 'test' },
        headingTolerance: { value: 20, unit: 'deg', label: 'assumed', basis: 'test' },
        releaseHeight: { min: 0.3, max: 1.9, unit: 'm', label: 'assumed', basis: 'test' },
        ...(liftRate !== undefined ? { liftRate } : {}),
      },
    }],
    concurrency: { intakeWhileScoring: false },
  };
}

test('place.liftRate validates as speed quantity, compiles to SI m/s, and sweeps higher-is-better', () => {
  const withoutRate = compileConceptBot(validateConceptBot(makePlaceConcept(undefined)));
  assert.equal(withoutRate.concept.outputs[0].place.liftRate, undefined);

  const withRate = compileConceptBot(validateConceptBot(makePlaceConcept({ value: 50, unit: 'in/s', label: 'assumed', basis: 'test' })));
  assert.ok(Math.abs(withRate.concept.outputs[0].place.liftRate - 1.27) < 1e-6);
  assert.equal(betterDirection('/outputs/0/place/liftRate/value'), 'higher');

  assert.throws(
    () => validateConceptBot(makePlaceConcept({ value: 2, unit: 'kg', label: 'assumed', basis: 'bad unit' })),
    /not a speed unit/i,
  );
});

test('seed_cast emits B2/B3-only partner ecosystems, matched primary output mode, and 28 m route ceiling', () => {
  const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
from seed_cast import seed_cast_from_answers

answers_doc = {
    "clock": {"robots_per_alliance": 3},
    "limits": {"mass": [], "envelope": [], "piece_counts": []},
    "supply": {"pieces": [{"term": "alpha", "sizes": []}, {"term": "beta", "sizes": []}]},
    "scoring": {"awards": [{"pieces": [{"term": "alpha"}]}, {"pieces": [{"term": "beta"}]}]},
    "field": {"zones": [{"term": "midfield"}]},
}
files = seed_cast_from_answers(answers_doc)
out = {
    "kitKind": files["bots/kit-workhorse.json"]["outputs"][0]["kind"],
    "medianKind": files["bots/median-cycler.json"]["outputs"][0]["kind"],
    "strongInputs": len(files["bots/strong-cycler.json"]["inputs"]),
    "weakSlots": sorted(files["partners/weak.json"]["slots"].keys()),
    "midSlots": sorted(files["partners/mid.json"]["slots"].keys()),
    "maxRoute": files["behaviors/independent-cycler.json"]["stock_selector"]["areas"]["zone.midfield"]["max_route_m"],
}
print(json.dumps(out))
`;
  const res = spawnSync('python', ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  const data = JSON.parse(res.stdout);
  assert.equal(data.kitKind, data.medianKind);
  assert.equal(data.strongInputs, 2);
  assert.deepEqual(data.weakSlots, ['B2', 'B3']);
  assert.deepEqual(data.midSlots, ['B2', 'B3']);
  assert.equal(data.maxRoute, 28.0);
});

test('seed_cast aligns shootPosesXY along inward opening_normal for low side-wall slots and seeds supply transit nodes', (t) => {
  const pyExe = process.env.PYTHON || 'python';
  const probe = spawnSync(pyExe, ['-c', 'import game_model, frc_design_kernel'], { encoding: 'utf8', windowsHide: true });
  if (probe.status !== 0) {
    if (process.env.FRC_TEST_REQUIRE_LIBRARY === '1') assert.fail('Prepared kernel runtime must be available where FRC_TEST_REQUIRE_LIBRARY=1');
    t.skip('Prepared kernel runtime not available on PYTHON');
    return;
  }
  const pyCode = `
import json, sys, types
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
from game_model.cli import load as load_season
from game_model.geometry_types import GeometryKind
from game_model.vocab import Alliance
import seed_cast

ex_season = load_season("example")
answers_doc = {
    "clock": {"robots_per_alliance": {"si": 3.0}},
    "limits": {"mass": [], "envelope": [], "piece_counts": []},
    "supply": {"pieces": [{"term": "token", "sizes": []}]},
    "scoring": {"awards": []},
    "field": {"zones": [{"term": "yard"}]},
}
award_ids = seed_cast._collect_award_target_points(ex_season, answers_doc)
opening_thing_id = next(iter(award_ids), "thing.side-slot")

# Synthetic season-neutral field with a low frontal opening on the +Y wall (normal pointing +Y into wall -> robot stands at -Y)
# and a corner staffed supply at (-7.5, 3.6).
class FakeOpening:
    kind = GeometryKind.OPENING
    of = opening_thing_id
    alliance = Alliance.BLUE
    copy = 1
    center = (5.0, 3.9, 0.90)
    outline = ((4.7, 3.9, 0.65), (5.3, 3.9, 0.65), (5.3, 3.9, 1.15), (4.7, 3.9, 1.15))
    through = (0.0, 1.0, 0.0)
    pieces = ()
    configurations = ()

class FakeField:
    boundary = ((-8.0, -4.0), (8.0, -4.0), (8.0, 4.0), (-8.0, 4.0))
    items = (FakeOpening(),)
    def item(self, of, alliance, copy):
        return next(i for i in self.items if i.of == of and i.alliance == alliance and i.copy == copy)

class FakeSupply:
    drop_xyz = (-7.5, 3.6, 0.05)
    slot_drops_xy = ((-7.4, 3.5), (-7.0, 3.7))

import frc_design_kernel.trials.concept_geometry as cg
orig_cg_extract = cg.extract_season_supplies
cg.extract_season_supplies = lambda _s, _f: {"staffed_supplies": (FakeSupply(),)}
try:
    res = seed_cast.build_starter_scenario_and_graph("synthetic", ex_season, FakeField(), answers_doc, ["zone.yard"])
finally:
    cg.extract_season_supplies = orig_cg_extract

blue_tgt = res["scenario.json"]["scoringTargets"]["BLUE"]
if isinstance(blue_tgt, list):
    blue_tgt = blue_tgt[0]
supply_nodes = [n for n in res["corridor-graph.json"]["nodes"] if n.get("region") == "supply"]
supply_edges = [e for e in res["corridor-graph.json"]["edges"] if e["from"].startswith("supply_") or e["to"].startswith("supply_")]
print(json.dumps({
    "shootXY": blue_tgt["shootXY"],
    "centerXYZ": blue_tgt["centerXYZ"],
    "supplyNodeCount": len(supply_nodes),
    "supplyEdgeCount": len(supply_edges),
}))
`;
  const res = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  // Low side-wall slot at (5.0, 3.9) with through=(0, 1, 0): shootXY must stand in front of it along -Y (y < 3.5, close in X near 5.0)
  assert.ok(data.shootXY[1] < 3.45 && data.shootXY[1] > 2.2, `Expected shootXY on -Y field side of side-wall slot, got ${JSON.stringify(data.shootXY)}`);
  assert.ok(Math.abs(data.shootXY[0] - 5.0) < 0.75, `Expected shootXY aligned in X with side-wall slot, got ${JSON.stringify(data.shootXY)}`);
  assert.ok(data.supplyNodeCount >= 1, 'Expected at least one supply corridor node');
  assert.ok(data.supplyEdgeCount >= 2, 'Expected supply node connected to base corridor graph');
});

test('seeded cycler behaviors defer during closed windows with ferry and defense fallbacks', () => {
  const pyExe = process.env.PYTHON || 'python';
  const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
import seed_cast
files = seed_cast.seed_cast_from_answers({}, native_areas=["zone.midfield"], field=None)
cyc = files["behaviors/independent-cycler.json"]
mods = {b["module"]: b for b in cyc["behaviors"]}
print(json.dumps({"score": mods["score_target"]["params"], "ferry": mods["ferry_stock"]["params"], "defend": mods["defend_zone"]}))
`;
  const res = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  assert.equal(data.score.when_closed, 'defer');
  assert.equal(data.score.stage_lead_s, 2.5);
  assert.equal(data.ferry.only_when_window_closed, true);
  assert.equal(data.ferry.min_next_window_s, 7.5);
  assert.equal(data.defend.when.window_open, false);
});

test('seed_cast stratifies midfield area priorities above home areas and compiles obstacle-free corridor graphs', () => {
  const pyExe = process.env.PYTHON || 'python';
  const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
import seed_cast
files = seed_cast.seed_cast_from_answers({}, native_areas=["zone.home blue 1", "zone.neutral none 1", "zone.field none 1"], field=None)
cyc = files["behaviors/independent-cycler.json"]
areas = cyc["stock_selector"]["areas"]
print(json.dumps({"module": cyc["stock_selector"]["module"], "areas": areas}))
`;
  const res = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  assert.equal(data.module, 'area-weighted');
  assert.equal(data.areas['zone.neutral none 1'].max_route_m, 28.0);
  // Failing control: neutral/midfield area priority must strictly exceed alliance home priority so midfield is not starved
  assert.ok(data.areas['zone.neutral none 1'].priority > data.areas['zone.home blue 1'].priority);
  assert.ok(data.areas['zone.home blue 1'].priority > data.areas['zone.field none 1'].priority);
});

test('seed_cast discover_endgame_targets preserves >3 multi-level climb targets without truncation',
  { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Run the CAD kernel checks at the qualified station' }, () => {
  // Catches legacy eg_list[:3] truncation or dropped levelRank/periods/ladderKeys metadata.
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
import seed_cast
from frc_design_kernel.trials.concept_endgame import EndgameTargetSpec

orig = seed_cast.build_starter_scenario_and_graph
assert "route_modes" in orig.__kwdefaults__, "expected keyword-only route_modes parameter"

# Verify discover_endgame_targets serialization keeps >3 targets and levelRank/periods metadata
import frc_design_kernel.trials.concept_endgame as ce
old_fn = ce.discover_endgame_targets
try:
    ce.discover_endgame_targets = lambda s, f: {
        "BLUE": tuple(
            EndgameTargetSpec(
                alliance="BLUE",
                key=f"thing.support-{i} blue 1",
                approach_xy=(5.0, 0.2),
                target_xyz=(5.5, 0.2, 0.6 + 0.3 * i),
                periods=("AUTO", "TELEOP") if i == 1 else ("TELEOP",),
                points_by_period={"AUTO": 15.0, "TELEOP": 10.0} if i == 1 else {"TELEOP": 10.0 * i},
                level_rank=i,
                ladder_keys=tuple(f"thing.support-{k} blue 1" for k in range(1, i + 1)),
            )
            for i in range(1, 5)
        )
    }
    print(json.dumps({"count": len(ce.discover_endgame_targets(None, None)["BLUE"]), "ranks": [t.level_rank for t in ce.discover_endgame_targets(None, None)["BLUE"]]}))
finally:
    ce.discover_endgame_targets = old_fn
`;
  const res = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  assert.equal(data.count, 4);
  assert.deepEqual(data.ranks, [1, 2, 3, 4]);
});

test('seed_cast discovers MATCH_START Requirement zones and indexes shared NONE detectors',
  { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Run the CAD kernel checks at the qualified station' }, () => {
  // Catches dropped shared-detector sensorKey wiring or hardcoded starting zones ignoring MATCH_START rules.
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const pyCode = `
import json, sys
from types import SimpleNamespace
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
import seed_cast
from game_model import Requirement
from game_model.scoring import Copy, InZone
from game_model.vocab import Alliance, Side, Stage, ThingKind, ZoneTest
from game_model.geometry_types import GeometryKind

robot_actor = SimpleNamespace(id="thing.robot", kind=ThingKind.ROBOT)
bumper_part = SimpleNamespace(id="thing.bumpers", kind=ThingKind.ROBOT_PART)
pad_a = SimpleNamespace(id="zone.pad-alpha")
pad_b = SimpleNamespace(id="zone.pad-beta")
bump_z = SimpleNamespace(id="zone.bumper-zone")
neg_z = SimpleNamespace(id="zone.keep-out")

def make_copy(of, side):
    obj = object.__new__(Copy)
    object.__setattr__(obj, "of", of)
    object.__setattr__(obj, "side", side)
    return obj

def make_in_zone(part, test, zones):
    obj = object.__new__(InZone)
    object.__setattr__(obj, "robot", SimpleNamespace())
    object.__setattr__(obj, "part", part)
    object.__setattr__(obj, "test", test)
    object.__setattr__(obj, "zones", zones)
    return obj

req_ok = SimpleNamespace(
    when=(Stage.MATCH_START,),
    actor=robot_actor,
    demands=(
        make_in_zone(robot_actor, ZoneTest.ENTIRELY_IN, (make_copy(pad_a, Side.OWN), pad_b)),
        make_in_zone(bumper_part, ZoneTest.ENTIRELY_IN, (bump_z,)),
        make_in_zone(robot_actor, ZoneTest.NOT_IN, (neg_z,)),
    ),
)
class FakeSeason:
    def of_type(self, cls):
        if cls is Requirement:
            return (req_ok,)
        return ()

zones = sorted(seed_cast._discover_match_start_zone_ids(FakeSeason()))
fallback_zones = sorted(seed_cast._discover_match_start_zone_ids(SimpleNamespace(of_type=lambda cls: ())))

# Verify shared detector indexing & BLUE alliance start side (+x) inside discovered zone.pad-alpha.
class FakePiece:
    def __init__(self, plan, band=(0.0, 0.05)):
        self.plan = plan
        self.band = band

def rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]

class FakeField:
    boundary = rect(-8.0, -4.0, 8.0, 4.0)
    items = (
        SimpleNamespace(kind=GeometryKind.SHAPE, of="zone.pad-alpha", alliance=Alliance.BLUE, copy=1, pieces=(FakePiece(rect(3.0, -2.5, 5.5, 2.5)),)),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="zone.pad-alpha", alliance=Alliance.RED, copy=1, pieces=(FakePiece(rect(-5.5, -2.5, -3.0, 2.5)),)),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="zone.alliance-area", alliance=Alliance.BLUE, copy=1, pieces=(FakePiece(rect(6.0, -3.5, 7.8, 3.5)),)),
        SimpleNamespace(kind=GeometryKind.OPENING, of="thing.shared-entry", alliance=None, copy=1, center=(0.0, 0.0, 2.5), outline=(), through=(0.0, 0.0, -1.0), pieces=()),
        SimpleNamespace(kind=GeometryKind.OPENING, of="thing.shared-sensor", alliance=None, copy=1, center=(0.0, 0.0, 1.8), outline=(), through=(0.0, 0.0, -1.0), pieces=()),
    )

import frc_design_kernel.trials.spatial_oracle as so
import frc_design_kernel.trials.concept_geometry as cg
from frc_design_kernel.trials.concept_spec import ScoringTargetSpec

orig_roles = seed_cast.__dict__.get("passage_stage_roles")
orig_disc = so.discover_scoring_targets_from_field
orig_poly = cg.extract_polygon_obstacles
import game_model.referee as gm_ref
orig_ref = gm_ref.passage_stage_roles

def fake_roles(season, key, geometry=None):
    if key.startswith("thing.shared-entry "):
        return {"stages": [{"role": "ENTRY", "assembly": "shared-goal"}]}
    if key.startswith("thing.shared-sensor "):
        return {"stages": [{"role": "DETECTOR", "assembly": "shared-goal"}]}
    return {"stages": []}

def fake_discover(season, field, graph=None):
    return (
        ScoringTargetSpec(alliance="BLUE", opening_key="thing.shared-entry none 1", center_xyz=(0.0, 0.0, 2.5), shoot_xy=(2.2, 0.0)),
        ScoringTargetSpec(alliance="RED", opening_key="thing.shared-entry none 1", center_xyz=(0.0, 0.0, 2.5), shoot_xy=(-2.2, 0.0)),
    )

import frc_design_kernel.trials.concept_field as cf
import frc_design_kernel.trials.concept_endgame as ceg
orig_guards = cf.extract_launch_zone_guards
orig_eg = ceg.discover_endgame_targets
orig_sup = cg.extract_season_supplies
orig_after = getattr(cg, "intuit_after_score_by_opening", None)
import frc_design_kernel.trials.concept_human_transport as cht
orig_cht_after = cht.intuit_after_score_by_opening
cf.extract_launch_zone_guards = lambda s, f: {}
ceg.discover_endgame_targets = lambda s, f: {}
cg.extract_season_supplies = lambda s, f: {"staffed_supplies": ()}
cht.intuit_after_score_by_opening = lambda s, f, sup: {}
gm_ref.passage_stage_roles = fake_roles
so.discover_scoring_targets_from_field = fake_discover
try:
    built = seed_cast.build_starter_scenario_and_graph("synthetic", FakeSeason(), FakeField(), {"clock": {"robots_per_alliance": {"si": 2}}}, ["zone.pad-alpha blue 1"])
finally:
    cf.extract_launch_zone_guards = orig_guards
    ceg.discover_endgame_targets = orig_eg
    cg.extract_season_supplies = orig_sup
    cht.intuit_after_score_by_opening = orig_cht_after
    gm_ref.passage_stage_roles = orig_ref
    so.discover_scoring_targets_from_field = orig_disc

sc = built["scenario.json"]
blue_xs = [r["startXY"][0] for r in sc["robots"] if r["alliance"] == "BLUE"]
red_xs = [r["startXY"][0] for r in sc["robots"] if r["alliance"] == "RED"]
print(json.dumps({
    "zones": zones,
    "fallbackZones": fallback_zones,
    "blueSensor": sc["scoringTargets"]["BLUE"].get("sensorKey"),
    "redSensor": sc["scoringTargets"]["RED"].get("sensorKey"),
    "blueXs": blue_xs,
    "redXs": red_xs,
}))
`;
  const res = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  assert.deepEqual(data.zones, ['zone.pad-alpha', 'zone.pad-beta']);
  assert.deepEqual(data.fallbackZones, ['zone.robot-starting-line', 'zone.robot-starting-zone']);
  assert.equal(data.blueSensor, 'thing.shared-sensor none 1');
  assert.equal(data.redSensor, 'thing.shared-sensor none 1');
  assert.ok(data.blueXs.every(x => x >= 3.0 && x <= 5.5), `BLUE starts must lie inside discovered zone.pad-alpha: ${data.blueXs}`);
  assert.ok(data.redXs.every(x => x <= -3.0 && x >= -5.5), `RED starts must lie inside discovered zone.pad-alpha: ${data.redXs}`);
});

test('seed_cast discovers rule-only DETECTOR Things absent from field.items and enforces >= 1.25 m start separation',
  { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Run the CAD kernel checks at the qualified station' }, () => {
  // Catches dropped sensorKey wiring when DETECTOR rows exist only in season.of_type(Thing) and sub-1.25 m startXY spacing.
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const pyCode = `
import json, sys
from math import hypot
from types import SimpleNamespace
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
import seed_cast
from game_model.field import Thing
from game_model.geometry_types import GeometryKind
from game_model.vocab import Alliance, Belonging
import game_model.referee as gm_ref
import frc_design_kernel.trials.spatial_oracle as so
import frc_design_kernel.trials.concept_geometry as cg
import frc_design_kernel.trials.concept_field as cf
import frc_design_kernel.trials.concept_endgame as ceg
import frc_design_kernel.trials.concept_human_transport as cht
from frc_design_kernel.trials.concept_spec import ScoringTargetSpec

class FakePiece:
    def __init__(self, plan, band=(0.0, 0.05)):
        self.plan = plan
        self.band = band

def rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]

class FakeField:
    boundary = rect(-8.0, -4.0, 8.0, 4.0)
    # Neither DETECTOR Thing appears in field.items.
    items = (
        SimpleNamespace(kind=GeometryKind.SHAPE, of="zone.robot-starting-zone", alliance=Alliance.BLUE, copy=1, pieces=(FakePiece(rect(3.0, -2.5, 5.5, 2.5)),)),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="zone.robot-starting-zone", alliance=Alliance.RED, copy=1, pieces=(FakePiece(rect(-5.5, -2.5, -3.0, 2.5)),)),
        SimpleNamespace(kind=GeometryKind.OPENING, of="thing.shared-entry", alliance=None, copy=1, center=(0.0, 0.0, 2.5), outline=(), through=(0.0, 0.0, -1.0), pieces=()),
        SimpleNamespace(kind=GeometryKind.OPENING, of="thing.alliance-entry", alliance=Alliance.BLUE, copy=1, center=(6.0, 0.0, 2.0), outline=(), through=(1.0, 0.0, 0.0), pieces=()),
        SimpleNamespace(kind=GeometryKind.OPENING, of="thing.alliance-entry", alliance=Alliance.RED, copy=1, center=(-6.0, 0.0, 2.0), outline=(), through=(-1.0, 0.0, 0.0), pieces=()),
    )

class FakeSeason:
    def __init__(self, things):
        self._things = things
    def of_type(self, cls):
        if cls is Thing:
            return self._things
        return ()

def fake_roles(season, key, geometry=None):
    if key.startswith("thing.shared-entry "):
        return {"stages": [{"role": "ENTRY", "assembly": "shared-goal"}]}
    if key.startswith("thing.shared-rule-sensor none "):
        return {"stages": [{"role": "DETECTOR", "assembly": "shared-goal"}]}
    if key.startswith("thing.alliance-entry "):
        return {"stages": [{"role": "ENTRY", "assembly": "alliance-goal"}]}
    if key.startswith("thing.alliance-rule-sensor "):
        return {"stages": [{"role": "DETECTOR", "assembly": "alliance-goal"}]}
    return {"stages": []}

def fake_discover(season, field, graph=None):
    return (
        ScoringTargetSpec(alliance="BLUE", opening_key="thing.shared-entry none 1", center_xyz=(0.0, 0.0, 2.5), shoot_xy=(2.2, 0.0)),
        ScoringTargetSpec(alliance="BLUE", opening_key="thing.alliance-entry blue 1", center_xyz=(6.0, 0.0, 2.0), shoot_xy=(4.2, 0.0)),
        ScoringTargetSpec(alliance="RED", opening_key="thing.shared-entry none 1", center_xyz=(0.0, 0.0, 2.5), shoot_xy=(-2.2, 0.0)),
        ScoringTargetSpec(alliance="RED", opening_key="thing.alliance-entry red 1", center_xyz=(-6.0, 0.0, 2.0), shoot_xy=(-4.2, 0.0)),
    )

def target_map(sc, al):
    raw = sc["scoringTargets"][al]
    items = raw if isinstance(raw, list) else [raw]
    return {t["openingKey"]: (t["sensorKey"] if "sensorKey" in t else "__OMITTED__") for t in items}

def min_pair_dist(sc, al):
    pts = [r["startXY"] for r in sc["robots"] if r["alliance"] == al]
    return min(hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]) for i in range(len(pts)) for j in range(i + 1, len(pts)))

orig_guards = cf.extract_launch_zone_guards
orig_eg = ceg.discover_endgame_targets
orig_sup = cg.extract_season_supplies
orig_cht_after = cht.intuit_after_score_by_opening
orig_ref = gm_ref.passage_stage_roles
orig_disc = so.discover_scoring_targets_from_field
cf.extract_launch_zone_guards = lambda s, f: {}
ceg.discover_endgame_targets = lambda s, f: {}
cg.extract_season_supplies = lambda s, f: {"staffed_supplies": ()}
cht.intuit_after_score_by_opening = lambda s, f, sup: {}
gm_ref.passage_stage_roles = fake_roles
so.discover_scoring_targets_from_field = fake_discover
try:
    answers = {"clock": {"robots_per_alliance": {"si": 3}}}
    with_detectors = FakeSeason((
        SimpleNamespace(id="thing.shared-rule-sensor", belongs=Belonging.SHARED),
        SimpleNamespace(id="thing.alliance-rule-sensor", belongs=Belonging.EACH_ALLIANCE),
    ))
    without_detectors = FakeSeason(())
    pos = seed_cast.build_starter_scenario_and_graph("synthetic", with_detectors, FakeField(), answers, ["zone.robot-starting-zone"])["scenario.json"]
    neg = seed_cast.build_starter_scenario_and_graph("synthetic", without_detectors, FakeField(), answers, ["zone.robot-starting-zone"])["scenario.json"]
finally:
    cf.extract_launch_zone_guards = orig_guards
    ceg.discover_endgame_targets = orig_eg
    cg.extract_season_supplies = orig_sup
    cht.intuit_after_score_by_opening = orig_cht_after
    gm_ref.passage_stage_roles = orig_ref
    so.discover_scoring_targets_from_field = orig_disc

print(json.dumps({
    "posBlue": target_map(pos, "BLUE"),
    "posRed": target_map(pos, "RED"),
    "negBlue": target_map(neg, "BLUE"),
    "negRed": target_map(neg, "RED"),
    "blueMinDist": min_pair_dist(pos, "BLUE"),
    "redMinDist": min_pair_dist(pos, "RED"),
}))
`;
  const res = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  assert.deepEqual(data.posBlue, {
    'thing.shared-entry none 1': 'thing.shared-rule-sensor none 1',
    'thing.alliance-entry blue 1': 'thing.alliance-rule-sensor blue 1',
  });
  assert.deepEqual(data.posRed, {
    'thing.shared-entry none 1': 'thing.shared-rule-sensor none 1',
    'thing.alliance-entry red 1': 'thing.alliance-rule-sensor red 1',
  });
  // Failing control: without any DETECTOR rows, sensorKey must be omitted.
  assert.deepEqual(data.negBlue, {
    'thing.shared-entry none 1': '__OMITTED__',
    'thing.alliance-entry blue 1': '__OMITTED__',
  });
  assert.deepEqual(data.negRed, {
    'thing.shared-entry none 1': '__OMITTED__',
    'thing.alliance-entry red 1': '__OMITTED__',
  });
  assert.ok(data.blueMinDist >= 1.25, `BLUE startXY pairwise distance must be >= 1.25 m, got ${data.blueMinDist}`);
  assert.ok(data.redMinDist >= 1.25, `RED startXY pairwise distance must be >= 1.25 m, got ${data.redMinDist}`);
});

test('seed_cast _pick_spread_start_points maximizes separation across disjoint diagonal polygons', () => {
  // Catches greedy index-target picker clustering robots inside one polygon or below 1.50 m spacing across disjoint diagonal zones.
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const pyCode = `
import json, sys
from math import hypot
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
from seed_cast import _pick_spread_start_points

def min_pair(pts):
    return min(hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]) for i in range(len(pts)) for j in range(i + 1, len(pts)))

# Exact branch (<= 28 candidates): two disjoint diagonal start-zone polygons
poly_a = [[round(3.0 + 0.4 * ix, 3), round(-3.4 + 0.6 * iy, 3)] for ix in range(3) for iy in range(4)]
poly_b = [[round(4.6 + 0.4 * ix, 3), round(1.6 + 0.6 * iy, 3)] for ix in range(3) for iy in range(4)]
exact_cands = poly_a + poly_b
assert len(exact_cands) <= 28
exact_picked = _pick_spread_start_points(exact_cands, 3)

# Greedy branch (> 28 candidates): dense grid across the same two disjoint diagonal polygons
dense_a = [[round(3.0 + 0.25 * ix, 3), round(-3.4 + 0.35 * iy, 3)] for ix in range(5) for iy in range(5)]
dense_b = [[round(4.6 + 0.25 * ix, 3), round(1.6 + 0.35 * iy, 3)] for ix in range(5) for iy in range(5)]
greedy_cands = dense_a + dense_b
assert len(greedy_cands) > 28
greedy_picked = _pick_spread_start_points(greedy_cands, 3)

# Failing control: tightly clustered candidates cannot reach 1.50 m spacing
cluster_cands = [[round(3.0 + 0.08 * i, 3), round(0.1 * j, 3)] for i in range(4) for j in range(4)]
cluster_picked = _pick_spread_start_points(cluster_cands, 3)

print(json.dumps({
    "exactCount": len(exact_cands),
    "exactPicked": exact_picked,
    "exactMinSep": round(min_pair(exact_picked), 3),
    "exactInA": sum(1 for p in exact_picked if p[1] < 0),
    "exactInB": sum(1 for p in exact_picked if p[1] > 0),
    "exactYSorted": [p[1] for p in exact_picked] == sorted(p[1] for p in exact_picked),
    "greedyCount": len(greedy_cands),
    "greedyPicked": greedy_picked,
    "greedyMinSep": round(min_pair(greedy_picked), 3),
    "greedyInA": sum(1 for p in greedy_picked if p[1] < 0),
    "greedyInB": sum(1 for p in greedy_picked if p[1] > 0),
    "greedyYSorted": [p[1] for p in greedy_picked] == sorted(p[1] for p in greedy_picked),
    "controlMinSep": round(min_pair(cluster_picked), 3),
}))
`;
  const res = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  assert.ok(data.exactCount <= 28 && data.greedyCount > 28);
  assert.ok(data.exactMinSep >= 1.50, `Exact maximin min_sep must be >= 1.50 m, got ${data.exactMinSep} (${JSON.stringify(data.exactPicked)})`);
  assert.ok(data.exactInA >= 1 && data.exactInB >= 1, `Exact picker must place robots in both polygons: ${JSON.stringify(data.exactPicked)}`);
  assert.equal(data.exactYSorted, true, 'Exact picked points must be sorted bottom-to-top by y');
  assert.ok(data.greedyMinSep >= 1.50, `Greedy maximin min_sep must be >= 1.50 m, got ${data.greedyMinSep} (${JSON.stringify(data.greedyPicked)})`);
  assert.ok(data.greedyInA >= 1 && data.greedyInB >= 1, `Greedy picker must place robots in both polygons: ${JSON.stringify(data.greedyPicked)}`);
  assert.equal(data.greedyYSorted, true, 'Greedy picked points must be sorted bottom-to-top by y');
  // Failing control proves the min_sep >= 1.50 m threshold rejects tightly clustered zones.
  assert.ok(data.controlMinSep < 1.50, `Expected clustered control min_sep < 1.50 m, got ${data.controlMinSep}`);
});

test('seed_cast ignores zone.*/inf openings, scales unbounded reachHeight, auto-discovers Store banking, and filters off-field targets',
  { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Run the CAD kernel checks at the qualified station' }, () => {
  // Catches zone.* inf planes forcing primary_ranged=True, short releaseHeight/endgame.reachHeight for elevated targets,
  // missing automatic route_modes=("bank", "feed") for Store-backed robot routes, and off-field scoringTargets leaking in.
  const pyExe = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const pyCode = `
import json, sys
from types import SimpleNamespace
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
import seed_cast
from game_model.field import Piece
from game_model.geometry_types import GeometryKind
from game_model.pieces import Route
from game_model.stores import Store
from game_model.vocab import Alliance, ThingKind
import frc_design_kernel.trials.spatial_oracle as so
import frc_design_kernel.trials.concept_endgame as ceg
import frc_design_kernel.trials.concept_human_routes as chr_mod
import frc_design_kernel.trials.concept_field as cf
import frc_design_kernel.trials.concept_geometry as cg
import frc_design_kernel.trials.concept_human_transport as cht
from frc_design_kernel.trials.concept_spec import ScoringTargetSpec
from frc_design_kernel.trials.concept_endgame import EndgameTargetSpec
from frc_design_kernel.trials.concept_human_routes import BankingTargetSpec

class FakePieceObj:
    def __init__(self, plan):
        self.plan = plan
        self.band = (0.0, 0.05)

def rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]

# Synthetic field with ONLY an infinite-z zone.* plane opening (must NOT flip primary_ranged=True).
zone_only_field = SimpleNamespace(
    boundary=rect(-8.0, -4.0, 8.0, 4.0),
    items=(
        SimpleNamespace(kind=GeometryKind.OPENING, of="zone.auto-plane", alliance=Alliance.BLUE, copy=1, outline=((-5.0, -3.0, float("inf")), (-5.0, 3.0, float("inf"))), center=None, pieces=()),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="zone.robot-starting-zone", alliance=Alliance.BLUE, copy=1, pieces=(FakePieceObj(rect(4.0, -2.5, 6.0, 2.5)),)),
        SimpleNamespace(kind=GeometryKind.SHAPE, of="zone.robot-starting-zone", alliance=Alliance.RED, copy=1, pieces=(FakePieceObj(rect(-6.0, -2.5, -4.0, 2.5)),)),
    ),
)

unbounded_ans = {
    "clock": {"robots_per_alliance": {"si": 2}},
    "limits": {"mass": [], "envelope": [{"measure": "HEIGHT", "stage": "MATCH_START", "limits": [{"most": {"si": 1.0}, "when": ["MATCH_START"]}]}], "piece_counts": []},
    "supply": {"pieces": [{"term": "block", "sizes": []}], "supplies": []},
    "scoring": {"awards": []},
    "field": {"zones": [{"term": "yard"}]},
}
bounded_ans = {
    **unbounded_ans,
    "limits": {
        "mass": [],
        "envelope": [
            {"measure": "HEIGHT", "stage": "MATCH_START", "limits": [{"most": {"si": 1.0}, "when": ["MATCH_START"]}]},
            {"measure": "HEIGHT", "stage": "WHOLE_MATCH", "limits": [{"most": {"si": 1.4}, "when": ["WHOLE_MATCH"]}]},
        ],
        "piece_counts": [],
    },
}

store_season = SimpleNamespace(
    of_type=lambda cls: (
        (SimpleNamespace(id="store.bank-a"),) if cls is Store
        else (SimpleNamespace(
            id="route.bank-in",
            moved_by=SimpleNamespace(kind=ThingKind.ROBOT),
            pieces=(object.__new__(Piece),),
            to_place=SimpleNamespace(kind=ThingKind.FIXED_STRUCTURE, id="zone.offfield-station"),
        ),) if cls is Route
        else ()
    )
)
no_store_season = SimpleNamespace(of_type=lambda cls: ())

orig_disc = so.discover_scoring_targets_from_field
orig_eg = ceg.discover_endgame_targets
orig_hr = chr_mod.extract_season_human_routes
orig_guards = cf.extract_launch_zone_guards
orig_sup = cg.extract_season_supplies
orig_after = cht.intuit_after_score_by_opening
try:
    so.discover_scoring_targets_from_field = lambda s, f, graph=None: (
        ScoringTargetSpec(alliance="BLUE", opening_key="", mode="place", support_key="thing.plate-high blue 1", center_xyz=(0.0, 0.0, 1.92), shoot_xy=(1.2, 0.0)),
        ScoringTargetSpec(alliance="BLUE", opening_key="", mode="place", support_key="thing.offfield blue 1", center_xyz=(11.5, 0.0, 1.5), shoot_xy=(10.5, 0.0)),
        ScoringTargetSpec(alliance="RED", opening_key="", mode="place", support_key="thing.plate-high red 1", center_xyz=(0.0, 0.0, 1.92), shoot_xy=(-1.2, 0.0)),
    )
    ceg.discover_endgame_targets = lambda s, f: {
        "BLUE": (EndgameTargetSpec(alliance="BLUE", key="thing.bar blue 1", approach_xy=(2.0, 0.0), target_xyz=(1.5, 0.0, 2.0), min_reach_height_m=2.05),),
        "RED": (EndgameTargetSpec(alliance="RED", key="thing.bar red 1", approach_xy=(-2.0, 0.0), target_xyz=(-1.5, 0.0, 2.0), min_reach_height_m=2.05),),
    }
    captured_modes = []
    def fake_hr(s, f, **kw):
        captured_modes.append(tuple(kw.get("route_modes") or ()))
        return [], [BankingTargetSpec(alliance="BLUE", route_id="route.bank-in", key="zone.offfield-station blue 1", opening_key="thing.bank-slot blue 1", opening_through=(1.0, 0.0, 0.0), approach_xy=(7.2, 0.0), drop_xyz=(8.3, 0.0, 0.2))]
    chr_mod.extract_season_human_routes = fake_hr
    cf.extract_launch_zone_guards = lambda s, f: {}
    cg.extract_season_supplies = lambda s, f: {"staffed_supplies": ()}
    cht.intuit_after_score_by_opening = lambda s, f, sup: {}

    unb_files = seed_cast.seed_cast_from_answers(unbounded_ans, field=zone_only_field, season=store_season)
    bnd_files = seed_cast.seed_cast_from_answers(bounded_ans, field=zone_only_field, season=store_season)

    built_store = seed_cast.build_starter_scenario_and_graph("synth", store_season, zone_only_field, unbounded_ans, ["zone.yard"])
    built_nostore = seed_cast.build_starter_scenario_and_graph("synth", no_store_season, zone_only_field, unbounded_ans, ["zone.yard"])
finally:
    so.discover_scoring_targets_from_field = orig_disc
    ceg.discover_endgame_targets = orig_eg
    chr_mod.extract_season_human_routes = orig_hr
    cf.extract_launch_zone_guards = orig_guards
    cg.extract_season_supplies = orig_sup
    cht.intuit_after_score_by_opening = orig_after

unb_med = unb_files["bots/median-cycler.json"]
unb_kit = unb_files["bots/kit-workhorse.json"]
bnd_med = bnd_files["bots/median-cycler.json"]
sc_store = built_store["scenario.json"]
sc_nostore = built_nostore["scenario.json"]
blue_tgts = sc_store["scoringTargets"]["BLUE"]
if not isinstance(blue_tgts, list):
    blue_tgts = [blue_tgts]

print(json.dumps({
    "unbKitKind": unb_kit["outputs"][0]["kind"],
    "unbMedKind": unb_med["outputs"][0]["kind"],
    "unbMaxH": unb_med["body"]["maxHeight"]["value"],
    "unbRelMax": unb_med["outputs"][0]["place"]["releaseHeight"]["max"],
    "unbEgReach": unb_med["endgame"]["reachHeight"]["value"],
    "bndMaxH": bnd_med["body"]["maxHeight"]["value"],
    "storeHasBank": "bankingTargets" in sc_store and "BLUE" in sc_store["bankingTargets"],
    "storeRouteModes": sc_store.get("routeModes"),
    "nostoreHasBank": "bankingTargets" in sc_nostore,
    "nostoreRouteModes": sc_nostore.get("routeModes"),
    "blueSupportKeys": [t.get("supportKey") for t in blue_tgts],
    "blueShootXY": blue_tgts[0]["shootXY"],
    "capturedModes": captured_modes,
}))
`;
  const res = spawnSync(pyExe, ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const data = JSON.parse(res.stdout);
  assert.equal(data.unbKitKind, 'place');
  assert.equal(data.unbMedKind, 'place');
  assert.ok(data.unbMaxH >= 2.05, `Expected unbounded maxHeight >= 2.05 m, got ${data.unbMaxH}`);
  assert.ok(data.unbRelMax >= 1.98, `Expected releaseHeight.max to cover 1.92 m target, got ${data.unbRelMax}`);
  assert.ok(data.unbEgReach >= 2.05, `Expected endgame.reachHeight >= 2.05 m, got ${data.unbEgReach}`);
  // Failing control 1: bounded in-play height limit (1.4 m) must cap maxHeight at 0.92 * 1.4 = 1.288 m.
  assert.ok(data.bndMaxH <= 1.29, `Bounded season must cap maxHeight <= 1.29 m, got ${data.bndMaxH}`);
  assert.equal(data.storeHasBank, true);
  assert.deepEqual(data.storeRouteModes, ['bank', 'feed']);
  // Failing control 2: season without Store must not auto-enable route_modes or bankingTargets.
  assert.equal(data.nostoreHasBank, false);
  assert.equal(data.nostoreRouteModes, null);
  // Failing control 3: off-field target at x=11.5 m (> 0.6 m outside boundary) must be filtered out.
  assert.deepEqual(data.blueSupportKeys, ['thing.plate-high blue 1']);
  assert.ok(Math.abs(data.blueShootXY[0]) <= 8.0 && Math.abs(data.blueShootXY[1]) <= 4.0);
});
