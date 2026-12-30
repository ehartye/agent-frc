/** @lane merge
 * @subject scripts/concept_rehearsal.py
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PYTHON = process.env.PYTHON || 'python';
const REHEARSAL_PY = path.join(ROOT, 'scripts', 'concept_rehearsal.py');

function mergedPythonPath() {
  return [path.join(ROOT, 'scripts'), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
}

function hasKernelTrials() {
  const probe = spawnSync(
    PYTHON,
    ['-c', 'import frc_design_kernel.trials.concept_kinematic, game_model'],
    { cwd: ROOT, env: { ...process.env, PYTHONPATH: mergedPythonPath() }, encoding: 'utf8' },
  );
  return probe.status === 0;
}

const KERNEL_OK = hasKernelTrials();

function runPy(code, envExtra = {}) {
  return execFileSync(PYTHON, ['-c', code], {
    cwd: ROOT,
    env: { ...process.env, PYTHONPATH: mergedPythonPath(), ...envExtra },
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
}

test('enrich_replay_trace produces clean floor markings, sloped ramps, targetAlliance, scoringRing, scoreTimeline, orderedStock parity, replayEvents, robotSpecs, and aiFrames', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !KERNEL_OK && 'installed frc_design_kernel + game_model not available',
}, () => {
  const pyScript = `
import copy, hashlib, json, math, tempfile
from datetime import date
from fractions import Fraction
from pathlib import Path

from concept_rehearsal import enrich_replay_trace
from frc_design_kernel.trials.concept_kinematic import run_kinematic_concept_match
try:
    import mujoco  # noqa: F401
    from frc_design_kernel.trials.concept_mujoco import run_mujoco_concept_match
    HAS_MUJOCO = True
except ImportError:
    HAS_MUJOCO = False
from frc_design_kernel.trials.concept_metrics import StaffedSupplySpec
from frc_design_kernel.trials.concept_spec import (
    ConceptMatchScenario, ConceptRobotSpec, EndgamePortSpec, EndgameTargetSpec,
    IntakePortSpec, OutputPortSpec, RobotEntry, ScoringTargetSpec, StockSeed,
)
from frc_design_kernel.trials.corridor_nav import CorridorGraph, NavEdge, NavNode
from frc_design_kernel.trials.role_ai import load_role_policy
from game_model import (
    Achievement, Actor, Award, Basis, Belonging, Blank, CheckedAt, Combine,
    Control, Copy, Count, CountedUntil, Coverage, DocKind, Document, Duration,
    Edges, Firmness, Game, InZone, Instant, Judge, Length, Limit, MatchLevel,
    Measure, Nature, Observed, Penalty, PenaltyEffect, Per, Period, PeriodKind,
    Piece, Points, Sanction, Season, Shape, Side, Source, SourceKind, Support,
    Tape, Tested, Thing, ThingKind, Tier, Times, Touches, Unbounded, Whom,
    Zone, ZoneForm, ZoneTest,
)
from game_model.geometry import read_geometry
from game_model.vocab_select import CreditEvent, PartRole

NA = Blank.NOT_APPLICABLE
BOOK = "Synthetic parity test arena: Opening 0-4s, Main 4-12s."
DOC = Document(
    id="doc.parity", label="parity rule book", kind=DocKind.MANUAL, version="1",
    issued=date(2000, 1, 1), location="synthetic", sha256=hashlib.sha256(BOOK.encode()).hexdigest(),
)
SRC = Source(
    id="src.parity", label="parity rule", key="P1", kind=SourceKind.NUMBERED_RULE,
    document=DOC, page=1, quote=BOOK, coverage=Coverage.COVERED,
)
S = (SRC,)
BOTH = (MatchLevel.QUALIFICATION, MatchLevel.PLAYOFF)

def _own(row):
    return Copy(of=row, side=Side.OWN)

game = Game(
    id="game", label="parity match", sources=S,
    alliances=Count(2), robots_per_alliance=Count(2), teams_per_alliance=Count(2),
    match_end=Instant(12), momentary_under=Duration(3), continuous_over=Duration(10), year=2000,
)
opening = Period(id="period.opening", label="Opening", sources=S, kind=PeriodKind.PHASE, start=Instant(0), end=Instant(4), control=Control.AUTONOMOUS)
main_p = Period(id="period.main", label="Main", sources=S, kind=PeriodKind.PHASE, start=Instant(4), end=Instant(12), control=Control.DRIVER_OPERATED)
fld = Thing(id="thing.field", label="field", sources=S, kind=ThingKind.FIELD, belongs=Belonging.SHARED, copies=Count(1), part_of=())
robot = Thing(id="thing.robot", label="robot", sources=S, kind=ThingKind.ROBOT, belongs=Belonging.EACH_ALLIANCE, copies=Count(2), part_of=())
bumpers = Thing(id="thing.bumpers", label="bumpers", sources=S, kind=ThingKind.ROBOT_PART, belongs=Belonging.EACH_ROBOT, copies=NA, part_of=(robot,), roles=(PartRole.BUMPERS,))
spine = Thing(id="thing.spine", label="center divider", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.SHARED, copies=Count(1), part_of=(fld,))
ramp = Thing(id="thing.slope-ridge", label="slope ridge", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(fld,))
goal = Thing(id="thing.goal", label="goal structure", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(fld,))
mouth = Thing(id="thing.goal-mouth", label="goal mouth", sources=S, kind=ThingKind.FEATURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(goal,))
ledge = Thing(id="thing.ledge", label="endgame ledge", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(fld,))
mark_line = Thing(id="thing.start-line", label="start line", sources=S, kind=ThingKind.MARKING, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(fld,))
orb = Piece(id="piece.orb", label="orb", sources=S, shape=Shape.BALL, firmness=Firmness.RIGID, belongs=Belonging.SHARED)

yard = Zone(id="zone.yard", label="yard", sources=S, form=ZoneForm.VOLUME, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), top=Unbounded.UNBOUNDED, tape=Tape.INCLUDED, part_of=(fld,))
air_zone = Zone(id="zone.air-envelope", label="air envelope", sources=S, form=ZoneForm.VOLUME, belongs=Belonging.SHARED, copies=Count(1), top=Unbounded.UNBOUNDED, tape=Tape.INCLUDED, part_of=(fld,))
off_zone = Zone(id="zone.off-field", label="off field", sources=S, form=ZoneForm.VOLUME, belongs=Belonging.SHARED, copies=Count(1), top=Unbounded.UNBOUNDED, tape=Tape.INCLUDED, part_of=(fld,))
huge_zone = Zone(id="zone.full-carpet", label="full carpet", sources=S, form=ZoneForm.VOLUME, belongs=Belonging.SHARED, copies=Count(1), top=Unbounded.UNBOUNDED, tape=Tape.INCLUDED, part_of=(fld,))

in_yard = Achievement(
    id="ach.in-yard", label="in-yard", sources=S, actor=Actor.ROBOT,
    test=Observed(nature=Nature.STATE, judged_by=Judge.OFFICIALS, conditions=(InZone(robot=Tested.ACTOR, part=robot, test=ZoneTest.PARTLY_IN, zones=(_own(yard),)),)),
)
on_ledge = Achievement(
    id="ach.on-ledge", label="on-ledge", sources=S, actor=Actor.ROBOT,
    test=Observed(nature=Nature.STATE, judged_by=Judge.OFFICIALS, conditions=(Touches(robot=Tested.ACTOR, part=robot, things=(_own(ledge),), excludes=(), via=(), within=(), touching=True, support=Support.SOME),)),
)
orb_goal = Achievement(
    id="ach.orb-in-goal", label="orb-in-goal", sources=S, actor=Actor.ALLIANCE,
    test=Observed(nature=Nature.EVENT, judged_by=Judge.FIELD_SYSTEM, involves=(orb, _own(goal)), conditions=()),
)
awards = (
    Award(id="award.opening-goal", label="opening-goal", sources=S, achievement=orb_goal, value=Points(2), during=(opening,), assessed=CountedUntil(until=opening.end), levels=BOTH, credit_event=CreditEvent.SENSED),
    Award(id="award.main-goal", label="main-goal", sources=S, achievement=orb_goal, value=Points(1), during=(main_p,), assessed=CountedUntil(until=main_p.end), levels=BOTH, credit_event=CreditEvent.SENSED),
    Award(id="award.yard-finish", label="yard-finish", sources=S, achievement=in_yard, value=Points(2), during=(main_p,), assessed=CheckedAt(at=Instant(12), reached_by=NA), levels=BOTH, credit_event=CreditEvent.CHECKED),
    Award(id="award.ledge-finish", label="ledge-finish", sources=S, achievement=on_ledge, value=Points(5), during=(main_p,), assessed=CheckedAt(at=Instant(12), reached_by=NA), levels=BOTH, credit_event=CreditEvent.CHECKED),
)
minor_foul = Penalty(id="pen.minor", label="minor foul", sources=S, points_to_opponent=Points(3), effect=PenaltyEffect.POINTS_TO_OPPONENT)
height_limit = Limit(
    id="limit.main-height", label="at most 1.05 m in Main", sources=S,
    subject=robot, measure=Measure.HEIGHT, basis=Basis.MEASURED, per=(Per.EACH_ITEM,),
    least=Unbounded.UNBOUNDED, most=Length(Fraction(21, 20)), edges=Edges.ALLOWED,
    or_meets=(), reference=NA, excludes=(), when=(main_p,), conditions=(),
    judged_by=Judge.OFFICIALS, allowance=(),
    consequences=(Tier(when=(), applies_if=(), stated="", combine=Combine.REPLACE, effects=(
        Sanction(penalty=minor_foul, times=Times.ONCE, whom=Whom.VIOLATING_ROBOT),
    )),),
)
season = Season([
    DOC, SRC, game, opening, main_p, fld, robot, bumpers, spine, ramp, goal, mouth, ledge, mark_line,
    orb, yard, air_zone, off_zone, huge_zone, in_yard, on_ledge, orb_goal, minor_foul, height_limit, *awards,
])

def rect(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

with tempfile.TemporaryDirectory() as td:
    fdir = Path(td) / "field"
    fdir.mkdir()
    authored = {
        "schema": "game_model/field-authored@1",
        "identity": {"year": 2000, "manuals": [DOC.sha256]},
        "boundary": rect(-5.0, -3.2, 5.0, 3.2),
        "items": [
            {"of": "thing.spine", "alliance": "none", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(-0.25, -0.8, 0.25, 0.8), "band": [0.0, 0.70]}]},
            {"of": "thing.slope-ridge", "alliance": "blue", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(1.2, 1.1, 2.0, 2.3), "band": [0.0, 0.14]}]},
            {"of": "thing.slope-ridge", "alliance": "red", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(-2.0, -2.3, -1.2, -1.1), "band": [0.0, 0.14]}]},
            {"of": "thing.goal", "alliance": "blue", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(4.1, -0.45, 4.7, 0.45), "band": [0.0, 1.45]}]},
            {"of": "thing.goal", "alliance": "red", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(-4.7, -0.45, -4.1, 0.45), "band": [0.0, 1.45]}]},
            {"of": "thing.goal-mouth", "alliance": "blue", "copy": 1, "kind": "opening", "source": {"cited": ["src.parity"]}, "outline": [[3.8, -0.4, 1.3], [4.6, -0.4, 1.3], [4.6, 0.4, 1.3], [3.8, 0.4, 1.3]], "through": [0.0, 0.0, -1.0]},
            {"of": "thing.goal-mouth", "alliance": "red", "copy": 1, "kind": "opening", "source": {"cited": ["src.parity"]}, "outline": [[-4.6, -0.4, 1.3], [-3.8, -0.4, 1.3], [-3.8, 0.4, 1.3], [-4.6, 0.4, 1.3]], "through": [0.0, 0.0, -1.0]},
            {"of": "thing.ledge", "alliance": "blue", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(3.2, 1.8, 3.9, 2.5), "band": [0.0, 0.18]}]},
            {"of": "thing.ledge", "alliance": "red", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(-3.9, -2.5, -3.2, -1.8), "band": [0.0, 0.18]}]},
            {"of": "thing.start-line", "alliance": "blue", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(1.9, -2.8, 2.0, 2.8), "band": [0.0, 0.005]}]},
            # Valid Tape.INCLUDED floor zone (< 48% of 64 m^2 = 30.72 m^2; this is 4.0 * 5.6 = 22.4 m^2)
            {"of": "zone.yard", "alliance": "blue", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(0.8, -2.8, 4.8, 2.8), "band": [0.0, 3.0]}]},
            {"of": "zone.yard", "alliance": "red", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(-4.8, -2.8, -0.8, 2.8), "band": [0.0, 3.0]}]},
            # Elevated air zone (z0 = 0.85 > 0.02) -> MUST be excluded from fieldMarkings
            {"of": "zone.air-envelope", "alliance": "none", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(-1.0, -1.0, 1.0, 1.0), "band": [0.85, 2.5]}]},
            # Off-field zone (centroid outside boundary) -> MUST be excluded from fieldMarkings
            {"of": "zone.off-field", "alliance": "none", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(5.5, -1.0, 6.5, 1.0), "band": [0.0, 1.0]}]},
            # Oversized floor zone (>= 48% of field area) -> MUST be excluded from fieldMarkings
            {"of": "zone.full-carpet", "alliance": "none", "copy": 1, "kind": "shape", "source": {"cited": ["src.parity"]}, "pieces": [{"plan": rect(-4.9, -3.1, 4.9, 3.1), "band": [0.0, 3.0]}]},
        ],
    }
    (fdir / "authored.json").write_text(json.dumps(authored), encoding="utf-8")
    (fdir / "extracted.json").write_text(json.dumps({"schema": "frc-design-kernel/field-geometry@1", "units": {"length": "m", "angle": "deg"}, "items": [], "skipped": {"parts": [], "items": []}}), encoding="utf-8")
    field = read_geometry(fdir)

    graph = CorridorGraph(
        points={
            "red_goal": NavNode("red_goal", -2.4, 0.0, "red"),
            "mid_n": NavNode("mid_n", 0.0, 2.0, "mid"),
            "mid_s": NavNode("mid_s", 0.0, -2.0, "mid"),
            "blue_goal": NavNode("blue_goal", 2.4, 0.0, "blue"),
        },
        edges=(
            NavEdge("red_goal", "mid_n"),
            NavEdge("red_goal", "mid_s"),
            NavEdge("mid_n", "blue_goal"),
            NavEdge("mid_s", "blue_goal"),
        ),
    )

    # Multi-face intake + turret + ranged + endgame bot with non-default frame_x_m=0.84, frame_y_m=0.66
    ranged_spec = ConceptRobotSpec(
        id="bot-turret", name="Turret Shooter",
        frame_x_m=0.84, frame_y_m=0.66, bumper_m=0.08,
        stowed_height_m=0.52, max_height_m=1.20, max_reach_m=0.30, mass_kg=50.0,
        top_speed_mps=4.2, accel_mps2=5.0, rot_rad_s=6.0, capacity=3, transfer_s=0.1,
        inputs=(
            IntakePortSpec("in-front", "front", 0.48, 0.20, 0.6, 0.25),
            IntakePortSpec("in-back", "back", 0.44, 0.16, 0.6, 0.30),
        ),
        outputs=(
            OutputPortSpec(
                "out-turret", "front", "ranged", 0.30, requires_stop=False,
                success_fraction=1.0, release_height_m=0.55,
                launch_speed_min_mps=5.5, launch_speed_max_mps=9.5,
                elev_min_rad=0.65, elev_max_rad=1.25, has_turret=True,
                turret_min_rad=-1.5, turret_max_rad=1.5, fires_while_moving=True,
                moving_max_speed_mps=2.5, moving_success_fraction=1.0,
            ),
        ),
        endgame=EndgamePortSpec(enabled=True, target_key="thing.ledge blue 1", climb_s=1.5, reach_height_m=0.95),
    )

    # Place-only bot (no ranged output -> scoringRing MUST be None)
    place_spec = ConceptRobotSpec(
        id="bot-placer", name="Close Placer",
        frame_x_m=0.78, frame_y_m=0.60, bumper_m=0.08,
        stowed_height_m=0.48, max_height_m=1.10, max_reach_m=0.25, mass_kg=46.0,
        top_speed_mps=3.8, accel_mps2=4.5, rot_rad_s=5.5, capacity=2, transfer_s=0.1,
        inputs=(IntakePortSpec("in-front", "front", 0.42, 0.15, 0.6, 0.3),),
        outputs=(OutputPortSpec("out-place", "front", "place", 0.35, place_height_min_m=0.2, place_height_max_m=1.4),),
        endgame=EndgamePortSpec(enabled=False),
    )

    pol_blue = load_role_policy({
        "format": 1,
        "label": "Blue Scorer",
        "arbiter": {"decision_interval_s": 0.25, "commitment_s": 0.45, "confirm_s": 1.2, "recovery_s": 1.0, "cooldown_s": 1.4},
        "stock_selector": {"module": "area-weighted", "areas": {"zone.yard blue 1": {"priority": 2.0, "max_route_m": 12.0}}},
        "behaviors": [
            {"module": "endgame_climb", "priority": 100, "params": {"start_remaining_s": 3.0}},
            {"module": "score_target", "priority": 80, "params": {"min_batch": 1, "when_closed": "stage"}},
            {"module": "collect_stock", "priority": 60, "params": {"fill_target": 2}},
        ],
    }, native_areas={"zone.yard blue 1", "zone.yard red 1"}, capabilities={"drive", "intake", "output", "climber"})

    pol_red = load_role_policy({
        "format": 1,
        "label": "Red Placer",
        "arbiter": {"decision_interval_s": 0.25, "commitment_s": 0.45, "confirm_s": 1.2, "recovery_s": 1.0, "cooldown_s": 1.4},
        "stock_selector": {"module": "area-weighted", "areas": {"zone.yard red 1": {"priority": 2.0, "max_route_m": 12.0}}},
        "behaviors": [
            {"module": "score_target", "priority": 80, "params": {"min_batch": 1, "when_closed": "stage"}},
            {"module": "collect_stock", "priority": 60, "params": {"fill_target": 2}},
        ],
    }, native_areas={"zone.yard blue 1", "zone.yard red 1"}, capabilities={"drive", "intake", "output"})

    stock = (
        StockSeed("orb-b1", "piece.orb", (2.1, -0.6, 0.08), "zone.yard blue 1"),
        StockSeed("orb-b2", "piece.orb", (2.3, 0.6, 0.08), "zone.yard blue 1"),
        StockSeed("orb-b3", "piece.orb", (2.2, -1.0, 0.08), "zone.yard blue 1"),
        StockSeed("orb-r1", "piece.orb", (-2.2, 0.5, 0.08), "zone.yard red 1"),
        StockSeed("orb-r2", "piece.orb", (-2.2, -0.5, 0.08), "zone.yard red 1"),
    )
    staffed = (
        StaffedSupplySpec("sup-blue", "BLUE", "piece.orb", 3, (3.4, -2.0, 0.12), "zone.yard blue 1", 2.0, 2),
    )
    scenario = ConceptMatchScenario(
        id="parity-test", title="Parity Test", scope="rehearsal",
        robots=(
            RobotEntry("B1", "BLUE", 1, ranged_spec, pol_blue, (2.2, -0.2), 0.0, preload_ids=("orb-b1",)),
            RobotEntry("B2", "BLUE", 2, place_spec, pol_blue, (2.2, 1.5), 0.0),
            RobotEntry("R1", "RED", 1, place_spec, pol_red, (-2.0, 0.5), math.pi),
            RobotEntry("R2", "RED", 2, ranged_spec, pol_red, (-2.2, -1.5), math.pi),
        ),
        stock=stock,
        piece_radius_m=0.075, piece_mass_kg=0.22, graph=graph,
        scoring_targets={
            "BLUE": ScoringTargetSpec("BLUE", "thing.goal-mouth blue 1", (4.2, 0.0, 1.3), (2.4, 0.0), return_x_m=1.2),
            "RED": ScoringTargetSpec("RED", "thing.goal-mouth red 1", (-4.2, 0.0, 1.3), (-2.4, 0.0), return_x_m=-1.2),
        },
        endgame_targets={
            "BLUE": EndgameTargetSpec("BLUE", "thing.ledge blue 1", (3.1, 2.0), (3.5, 2.1, 0.18)),
            "RED": EndgameTargetSpec("RED", "thing.ledge red 1", (-3.1, -2.0), (-3.5, -2.1, 0.18)),
        },
        staffed_supplies=staffed,
        force_illegal_extension=False,
    )

    # 1. Kinematic run (with staffed_supplies -> centersM has stock + staffed = 7)
    res_kin = run_kinematic_concept_match(season, field, scenario, seconds=13.0, save_frames=True)
    enriched_kin = enrich_replay_trace(res_kin, season, field, scenario)

    # 2. Physics3D run (tracks stock + staffed_supplies -> centersM has 8; falls back to physics3d-shaped trace if mujoco is absent)
    if HAS_MUJOCO:
        res_p3d = run_mujoco_concept_match(season, field, scenario, seconds=2.0, save_frames=True)
    else:
        res_p3d = copy.deepcopy(res_kin)
        res_p3d["viewerMeshes"] = list(res_p3d.get("viewerMeshes") or []) + [
            {"body": "B1", "name": "B1_chassis", "pos": [0.0, 0.0, 0.12], "size": [0.36, 0.36, 0.09]},
        ]
    enriched_p3d = enrich_replay_trace(res_p3d, season, field, scenario)

    out = {
        "kin": {
            "fieldMarkings": enriched_kin.get("fieldMarkings"),
            "viewerMeshes": enriched_kin.get("viewerMeshes"),
            "phases": enriched_kin.get("phases"),
            "seasonLimits": enriched_kin.get("seasonLimits"),
            "orderedStock": enriched_kin.get("orderedStock"),
            "centersLen": len(enriched_kin["frames"][0]["centersM"]),
            "replayEvents": enriched_kin.get("replayEvents"),
            "scoreTimeline": enriched_kin.get("scoreTimeline"),
            "summary": enriched_kin.get("summary"),
            "durationS": enriched_kin.get("durationS"),
            "robotSpecs": enriched_kin.get("robotSpecs"),
            "candidates": enriched_kin.get("candidates"),
            "aiFramesSample": enriched_kin["aiFrames"][:10],
            "aiFramesAllHasNoShotArc": all(
                "shotArcXYZ" not in rinfo
                for af in enriched_kin["aiFrames"]
                for rinfo in (af.get("robots") or {}).values()
            ),
        },
        "p3d": {
            "orderedStock": enriched_p3d.get("orderedStock"),
            "centersLen": len(enriched_p3d["frames"][0]["centersM"]),
            "nonWorldMeshCount": sum(1 for m in enriched_p3d.get("viewerMeshes", []) if m.get("body") != "world"),
            "worldMeshCount": sum(1 for m in enriched_p3d.get("viewerMeshes", []) if m.get("body") == "world"),
        },
    }
    print(json.dumps(out))
`;

  const raw = runPy(pyScript);
  const data = JSON.parse(raw);
  const kin = data.kin;
  const p3d = data.p3d;

  // 1. fieldMarkings: elevated air zone, off-field zone, oversized zone excluded; Tape.INCLUDED floor zone included
  assert.ok(kin.fieldMarkings, 'fieldMarkings must be populated');
  assert.ok(Array.isArray(kin.fieldMarkings.whiteLines) && kin.fieldMarkings.whiteLines.length >= 2, 'whiteLines must include boundary + centerline');
  const zoneNames = (kin.fieldMarkings.zones || []).map(z => z.name);
  assert.ok(zoneNames.some(n => n.includes('zone.yard blue 1')), 'Tape.INCLUDED floor zone must be in zones');
  assert.ok(!zoneNames.some(n => n.includes('zone.air-envelope')), 'elevated air zone MUST be excluded (failing control)');
  assert.ok(!zoneNames.some(n => n.includes('zone.off-field')), 'off-field zone MUST be excluded (failing control)');
  assert.ok(!zoneNames.some(n => n.includes('zone.full-carpet')), 'oversized >= 48% zone MUST be excluded');
  // Also verify air-envelope and off-field coordinates do not appear in whiteLines/blueLines/redLines
  const allLines = [
    ...(kin.fieldMarkings.whiteLines || []),
    ...(kin.fieldMarkings.blueLines || []),
    ...(kin.fieldMarkings.redLines || []),
  ];
  assert.ok(!allLines.some(poly => poly.some(([x]) => x > 5.2)), 'off-field coordinates MUST NOT appear in floor lines');
  assert.ok(!allLines.some(poly => poly.length >= 4 && poly.every(([x, y]) => Math.abs(x) <= 1.01 && Math.abs(y) <= 1.01 && (Math.abs(x) >= 0.99 || Math.abs(y) >= 0.99))), 'elevated air zone outline MUST NOT appear in floor lines');
  assert.ok((kin.fieldMarkings.openings || []).length >= 2, 'openings must be populated');
  const blueOpening = kin.fieldMarkings.openings.find(o => o.name.includes('thing.goal-mouth blue 1'));
  assert.ok(blueOpening, 'blue goal-mouth opening must exist');
  assert.equal(blueOpening.targetAlliance, 'BLUE');
  assert.equal(blueOpening.center.length, 3);

  // 2. viewerMeshes: traversable ramp + slopeDeg > 0, targetAlliance via part_of, non-world preserved
  const worldMeshes = (kin.viewerMeshes || []).filter(m => m.body === 'world');
  const rampMesh = worldMeshes.find(m => m.thing === 'thing.slope-ridge' && m.alliance === 'BLUE');
  assert.ok(rampMesh, 'ramp mesh must be present in world viewerMeshes');
  assert.equal(rampMesh.traversable, true, 'ramp mesh must have traversable: true');
  assert.ok(typeof rampMesh.slopeDeg === 'number' && rampMesh.slopeDeg > 0, 'ramp mesh must have slopeDeg > 0');
  const spineMesh = worldMeshes.find(m => m.thing === 'thing.spine');
  assert.ok(spineMesh, 'spine obstacle must be present');
  assert.equal(spineMesh.traversable, false, 'non-ramp obstacle must have traversable: false');
  const blueGoalMesh = worldMeshes.find(m => m.thing === 'thing.goal' && m.alliance === 'BLUE');
  assert.ok(blueGoalMesh, 'blue goal mesh must be present');
  assert.equal(blueGoalMesh.targetAlliance, 'BLUE', 'scoring target structure must resolve targetAlliance via Thing.part_of');
  const redGoalMesh = worldMeshes.find(m => m.thing === 'thing.goal' && m.alliance === 'RED');
  assert.ok(redGoalMesh, 'red goal mesh must be present');
  assert.equal(redGoalMesh.targetAlliance, 'RED');
  assert.ok(p3d.nonWorldMeshCount > 0, 'physics3d non-world robot meshes must be preserved');
  assert.ok(p3d.worldMeshCount > 0, 'physics3d world meshes must be enriched');

  // 3. phases: native PeriodKind.PHASE + Assessment when durationS > match_end
  assert.deepEqual(
    kin.phases.map(p => [p.id, p.start, p.end, p.control]),
    [
      ['period.opening', 0, 4, 'AUTONOMOUS'],
      ['period.main', 4, 12, 'DRIVER_OPERATED'],
      ['period.assess', 12, 13, 'ASSESS'],
    ],
  );

  // 4. seasonLimits
  assert.ok(kin.seasonLimits, 'seasonLimits must be populated');
  assert.ok(Array.isArray(kin.seasonLimits.maxHeightM) && kin.seasonLimits.maxHeightM.length >= 1, 'maxHeightM must extract 1.05 m limit');
  assert.ok(Math.abs(kin.seasonLimits.maxHeightM[0].mostM - 1.05) < 1e-3);
  assert.equal(typeof kin.seasonLimits.singleSideExtension, 'boolean');

  // 5. orderedStock parity in BOTH kinematic and physics3d (both include stock + staffed_supplies)
  assert.equal(kin.orderedStock.length, kin.centersLen, 'kinematic orderedStock length must equal centersM length (stock + staffed)');
  assert.equal(kin.orderedStock.length, 8);
  assert.equal(p3d.orderedStock.length, p3d.centersLen, 'physics3d orderedStock length must equal centersM length (stock + staffed)');
  assert.equal(p3d.orderedStock.length, 8);

  // 6. scoreTimeline: starts at [0, 0, 0], monotonic, ends at [durationS, blueMatchPoints, redMatchPoints]
  assert.ok(Array.isArray(kin.scoreTimeline) && kin.scoreTimeline.length >= 2, 'scoreTimeline must have >= 2 points');
  assert.deepEqual(kin.scoreTimeline[0], [0, 0, 0]);
  const lastScore = kin.scoreTimeline[kin.scoreTimeline.length - 1];
  assert.equal(lastScore[0], kin.durationS);
  assert.equal(lastScore[1], kin.summary.blueMatchPoints);
  assert.equal(lastScore[2], kin.summary.redMatchPoints);
  for (let i = 1; i < kin.scoreTimeline.length; i++) {
    assert.ok(kin.scoreTimeline[i][0] >= kin.scoreTimeline[i - 1][0], 'scoreTimeline timestamps must be non-decreasing');
    assert.ok(kin.scoreTimeline[i][1] >= kin.scoreTimeline[i - 1][1], 'blue score must be non-decreasing');
    assert.ok(kin.scoreTimeline[i][2] >= kin.scoreTimeline[i - 1][2], 'red score must be non-decreasing');
  }

  // 7. robotSpecs: frameHalfXM/YM from frame_x_m/frame_y_m (NOT 0.36 fallback), ranged vs place-only scoringRing
  const b1 = kin.robotSpecs.B1;
  const r1 = kin.robotSpecs.R1;
  assert.ok(b1 && r1);
  assert.equal(b1.frameHalfXM, 0.42, 'frameHalfXM must use frame_x_m / 2 (0.84/2 = 0.42), not 0.36 fallback');
  assert.equal(b1.frameHalfYM, 0.33, 'frameHalfYM must use frame_y_m / 2 (0.66/2 = 0.33), not 0.36 fallback');
  assert.equal(b1.inputs.length, 2);
  assert.ok(b1.turretPivotM && b1.turretPivotM.length === 3, 'turret bot must have turretPivotM');
  assert.ok(b1.hook && Array.isArray(b1.hook.homeM), 'endgame bot must have hook spec');
  assert.ok(b1.scoringRing, 'ranged bot must have non-null scoringRing');
  assert.ok(b1.scoringRing.minRadiusM < b1.scoringRing.maxRadiusM, 'scoringRing must have minRadiusM < maxRadiusM');
  assert.equal(r1.scoringRing, null, 'place-only bot MUST have scoringRing === null (failing control)');
  assert.equal(r1.turretPivotM, null);
  assert.equal(r1.hook, null);

  // 8. replayEvents: chronological, captureAt <= releaseAt <= at when present
  assert.ok(Array.isArray(kin.replayEvents) && kin.replayEvents.length >= 1, 'replayEvents must be populated');
  for (let i = 1; i < kin.replayEvents.length; i++) {
    assert.ok(kin.replayEvents[i].at >= kin.replayEvents[i - 1].at, 'replayEvents must be chronological');
  }
  const scoredEv = kin.replayEvents.find(e => e.kind === 'score' || e.kind === 'detection');
  assert.ok(scoredEv, 'expected at least one scored or detected event');
  assert.equal(typeof scoredEv.stockIndex, 'number');
  if (scoredEv.captureAt !== null && scoredEv.releaseAt !== null) {
    assert.ok(scoredEv.captureAt <= scoredEv.releaseAt + 1e-6, 'captureAt must be <= releaseAt');
    assert.ok(scoredEv.releaseAt <= scoredEv.at + 1e-6, 'releaseAt must be <= at');
  }

  // 9. aiFrames: enriched fields present, no shotArcXYZ
  assert.equal(kin.aiFramesAllHasNoShotArc, true, 'aiFrames MUST NOT emit per-frame shotArcXYZ');
  const b1Ai = kin.aiFramesSample[0].robots.B1;
  assert.ok(Array.isArray(b1Ai.intakeExtsM) && b1Ai.intakeExtsM.length === 2);
  assert.equal(typeof b1Ai.turretYawRad, 'number');
  assert.equal(typeof b1Ai.liftExtM, 'number');
  assert.equal(typeof b1Ai.hookReachM, 'number');
  assert.equal(typeof b1Ai.uprightHeightM, 'number');
  assert.equal(typeof b1Ai.maxExtensionM, 'number');
  assert.equal(typeof b1Ai.extendingSides, 'number');
  assert.equal(typeof b1Ai.windowOpen, 'boolean');
  assert.ok('targetXY' in b1Ai);
});

test('concept_rehearsal.py match accepts --same-as-focal and --focal-slot and clones focal bot onto alliance partners', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !KERNEL_OK && 'installed frc_design_kernel + game_model not available',
}, () => {
  const help = execFileSync(PYTHON, [REHEARSAL_PY, 'match', '--help'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.match(help, /--same-as-focal/, 'match --help must advertise --same-as-focal');
  assert.match(help, /--focal-slot/, 'match --help must advertise --focal-slot');

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'parity-same-as-focal-'));
  try {
    // Build a minimal synthetic scenario on disk and run `match --same-as-focal --focal-slot B1 --json-out ...`
    const setupPy = `
import hashlib, json
from datetime import date
from pathlib import Path
from game_model import (
    Achievement, Actor, Award, Belonging, Blank, Control, Copy, Count, CountedUntil,
    Coverage, DocKind, Document, Duration, Firmness, Game, Instant, Judge, MatchLevel,
    Nature, Observed, Period, PeriodKind, Piece, Points, Season, Shape, Side, Source,
    SourceKind, Thing, ThingKind,
)
from game_model.snapshots import write_snapshot
from game_model.vocab_select import CreditEvent

td = Path(${JSON.stringify(tmp)})
BOOK = "Synthetic CLI test"
DOC = Document(id="doc.cli", label="cli book", kind=DocKind.MANUAL, version="1", issued=date(2000,1,1), location="synthetic", sha256=hashlib.sha256(BOOK.encode()).hexdigest())
SRC = Source(id="src.cli", label="cli rule", key="C1", kind=SourceKind.NUMBERED_RULE, document=DOC, page=1, quote=BOOK, coverage=Coverage.COVERED)
S = (SRC,)
game = Game(id="game", label="cli match", sources=S, alliances=Count(2), robots_per_alliance=Count(2), teams_per_alliance=Count(2), match_end=Instant(4), momentary_under=Duration(1), continuous_over=Duration(2), year=2000)
p1 = Period(id="period.main", label="Main", sources=S, kind=PeriodKind.PHASE, start=Instant(0), end=Instant(4), control=Control.DRIVER_OPERATED)
fld = Thing(id="thing.field", label="field", sources=S, kind=ThingKind.FIELD, belongs=Belonging.SHARED, copies=Count(1), part_of=())
rob = Thing(id="thing.robot", label="robot", sources=S, kind=ThingKind.ROBOT, belongs=Belonging.EACH_ALLIANCE, copies=Count(2), part_of=())
goal = Thing(id="thing.goal", label="goal", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(fld,))
orb = Piece(id="piece.orb", label="orb", sources=S, shape=Shape.BALL, firmness=Firmness.RIGID, belongs=Belonging.SHARED)
ach = Achievement(id="ach.orb", label="orb", sources=S, actor=Actor.ALLIANCE, test=Observed(nature=Nature.EVENT, judged_by=Judge.FIELD_SYSTEM, involves=(orb, Copy(of=goal, side=Side.OWN)), conditions=()))
aw = Award(id="award.orb", label="orb", sources=S, achievement=ach, value=Points(1), during=(p1,), assessed=CountedUntil(until=p1.end), levels=(MatchLevel.QUALIFICATION, MatchLevel.PLAYOFF), credit_event=CreditEvent.SENSED)
season = Season([DOC, SRC, game, p1, fld, rob, goal, orb, ach, aw])
write_snapshot(season, td / "snapshot.json")

fdir = td / "field"
fdir.mkdir()
(fdir / "authored.json").write_text(json.dumps({
    "schema": "game_model/field-authored@1",
    "identity": {"year": 2000, "manuals": [DOC.sha256]},
    "boundary": [[-4.0, -2.5], [4.0, -2.5], [4.0, 2.5], [-4.0, 2.5]],
    "items": [],
}), encoding="utf-8")
(fdir / "extracted.json").write_text(json.dumps({
    "schema": "frc-design-kernel/field-geometry@1",
    "units": {"length": "m", "angle": "deg"},
    "items": [], "skipped": {"parts": [], "items": []},
}), encoding="utf-8")

def mk_bot(cid, name, fx_in):
    return {
        "schema": "frc-design-kernel/concept@1",
        "id": cid, "name": name, "basis": "Synthetic CLI test bot",
        "body": {
            "frameLength": {"value": fx_in, "unit": "in", "label": "assumed", "basis": "test"},
            "frameWidth": {"value": 26.0, "unit": "in", "label": "assumed", "basis": "test"},
            "bumper": {"value": 3.0, "unit": "in", "label": "assumed", "basis": "test"},
            "stowedHeight": {"value": 20.0, "unit": "in", "label": "assumed", "basis": "test"},
            "maxHeight": {"value": 32.0, "unit": "in", "label": "assumed", "basis": "test"},
            "maxReach": {"value": 10.0, "unit": "in", "label": "assumed", "basis": "test"},
        },
        "drive": {
            "type": "swerve",
            "topSpeed": {"value": 150.0, "unit": "in/s", "label": "assumed", "basis": "test"},
            "accel": {"value": 180.0, "unit": "in/s2", "label": "assumed", "basis": "test"},
            "rotation": {"value": 300.0, "unit": "deg/s", "label": "assumed", "basis": "test"},
        },
        "storage": {
            "capacity": {"orb": {"value": 2, "unit": "pieces", "label": "assumed", "basis": "test"}},
            "transferTime": {"value": 0.1, "unit": "s", "label": "assumed", "basis": "test"},
        },
        "inputs": [{
            "id": "in1", "face": "front",
            "width": {"value": 18.0, "unit": "in", "label": "assumed", "basis": "test"},
            "extension": {"value": 6.0, "unit": "in", "label": "assumed", "basis": "test"},
            "pieces": ["orb"],
            "headingTolerance": {"value": 30.0, "unit": "deg", "label": "assumed", "basis": "test"},
            "acquireHeight": {"min": 0, "max": 4, "unit": "in", "label": "assumed", "basis": "test"},
            "secondsPerPiece": {"value": 0.3, "unit": "s", "label": "assumed", "basis": "test"},
            "requiresStop": False,
        }],
        "outputs": [{
            "id": "out1", "face": "front", "kind": "place",
            "pieces": ["orb"],
            "secondsPerPiece": {"value": 0.3, "unit": "s", "label": "assumed", "basis": "test"},
            "requiresStop": True,
            "successFraction": {"value": 0.95, "unit": "1", "label": "assumed", "basis": "test"},
            "place": {
                "releaseHeight": {"value": 24, "unit": "in", "label": "assumed", "basis": "test"},
                "standOff": {"min": 2, "max": 8, "unit": "in", "label": "assumed", "basis": "test"},
                "headingTolerance": {"value": 15, "unit": "deg", "label": "assumed", "basis": "test"},
            },
        }],
    }

(td / "bot_focal.json").write_text(json.dumps(mk_bot("focal-bot", "Focal Bot", 32.0)), encoding="utf-8")
(td / "bot_other.json").write_text(json.dumps(mk_bot("other-bot", "Other Bot", 24.0)), encoding="utf-8")
(td / "beh.json").write_text(json.dumps({
    "format": 1, "label": "idle", "arbiter": {"decision_interval_s": 0.25, "commitment_s": 0.45, "confirm_s": 1.2, "recovery_s": 1.0, "cooldown_s": 1.4},
    "behaviors": [{"module": "score_target", "priority": 1.0, "params": {"min_batch": 1}}],
}), encoding="utf-8")
(td / "graph.json").write_text(json.dumps({
    "nodes": [{"id": "a", "x_m": -1.5, "y_m": 0.0}, {"id": "b", "x_m": 1.5, "y_m": 0.0}],
    "edges": [{"from": "a", "to": "b"}],
}), encoding="utf-8")
(td / "scenario.json").write_text(json.dumps({
    "id": "cli-test",
    "seasonSnapshot": "snapshot.json",
    "fieldGeometryDir": "field",
    "corridorGraph": "graph.json",
    "robots": [
        {"id": "B1", "alliance": "BLUE", "slot": 1, "bot": "bot_focal.json", "behavior": "beh.json", "startXY": [1.5, 0.8]},
        {"id": "B2", "alliance": "BLUE", "slot": 2, "bot": "bot_other.json", "behavior": "beh.json", "startXY": [1.5, -0.8]},
        {"id": "R1", "alliance": "RED", "slot": 1, "bot": "bot_other.json", "behavior": "beh.json", "startXY": [-1.5, 0.8]},
        {"id": "R2", "alliance": "RED", "slot": 2, "bot": "bot_other.json", "behavior": "beh.json", "startXY": [-1.5, -0.8]},
    ],
    "stock": [{"id": "orb-1", "kind": "piece.orb", "at": [0.0, 0.0, 0.08]}],
    "scoringTargets": {},
}), encoding="utf-8")
`;
    runPy(setupPy);
    const outPath = path.join(tmp, 'match-out.json');
    execFileSync(PYTHON, [
      REHEARSAL_PY, 'match',
      '--scenario', path.join(tmp, 'scenario.json'),
      '--seconds', '2',
      '--same-as-focal',
      '--focal-slot', 'B1',
      '--json-out', outPath,
    ], { cwd: ROOT, encoding: 'utf8' });

    const res = JSON.parse(readFileSync(outPath, 'utf8'));
    assert.equal(res.robotSpecs.B1.id, 'focal-bot');
    assert.equal(res.robotSpecs.B2.id, 'focal-bot', 'B2 MUST be cloned from focal slot B1 when --same-as-focal is set');
    assert.equal(res.robotSpecs.R1.id, 'other-bot', 'opponent R1 MUST NOT be cloned by --same-as-focal');
    assert.equal(res.aiFrames[0].robots.B2.driver, 'veteran', 'cloned partner driver MUST match study default (veteran)');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('enrich_replay_trace reads native violation begin timestamps, deduplicates against liveViolations, and withholds penalty points until t >= begin', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !KERNEL_OK && 'installed frc_design_kernel + game_model not available',
}, () => {
  const pyScript = `
import hashlib, json
from datetime import date
from fractions import Fraction
from concept_rehearsal import enrich_replay_trace
from frc_design_kernel.trials.concept_spec import (
    ConceptMatchScenario, ConceptRobotSpec, IntakePortSpec, OutputPortSpec, RobotEntry, StockSeed,
)
from frc_design_kernel.trials.corridor_nav import CorridorGraph, NavEdge, NavNode
from frc_design_kernel.trials.role_ai import load_role_policy
from game_model import (
    Achievement, Actor, Award, Basis, Belonging, Blank, Combine, Control, Copy, Count,
    CountedUntil, Coverage, DocKind, Document, Duration, Edges, Firmness, Game, Instant,
    Judge, Length, Limit, MatchLevel, Measure, Nature, Observed, Penalty, PenaltyEffect,
    Per, Period, PeriodKind, Piece, Points, Sanction, Season, Shape, Side, Source,
    SourceKind, Thing, ThingKind, Tier, Times, Unbounded, Whom,
)
from game_model.vocab_select import CreditEvent

NA = Blank.NOT_APPLICABLE
BOOK = "Synthetic violation timing test"
DOC = Document(id="doc.v", label="v book", kind=DocKind.MANUAL, version="1", issued=date(2000,1,1), location="synthetic", sha256=hashlib.sha256(BOOK.encode()).hexdigest())
SRC = Source(id="src.v", label="v rule", key="V1", kind=SourceKind.NUMBERED_RULE, document=DOC, page=1, quote=BOOK, coverage=Coverage.COVERED)
S = (SRC,)
BOTH = (MatchLevel.QUALIFICATION, MatchLevel.PLAYOFF)

game = Game(id="game", label="v match", sources=S, alliances=Count(2), robots_per_alliance=Count(1), teams_per_alliance=Count(1), match_end=Instant(10), momentary_under=Duration(1), continuous_over=Duration(2), year=2000)
p_open = Period(id="period.opening", label="Opening", sources=S, kind=PeriodKind.PHASE, start=Instant(0), end=Instant(4), control=Control.AUTONOMOUS)
p_main = Period(id="period.main", label="Main", sources=S, kind=PeriodKind.PHASE, start=Instant(4), end=Instant(10), control=Control.DRIVER_OPERATED)
fld = Thing(id="thing.field", label="field", sources=S, kind=ThingKind.FIELD, belongs=Belonging.SHARED, copies=Count(1), part_of=())
rob = Thing(id="thing.robot", label="robot", sources=S, kind=ThingKind.ROBOT, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=())
goal = Thing(id="thing.goal", label="goal", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(fld,))
orb = Piece(id="piece.orb", label="orb", sources=S, shape=Shape.BALL, firmness=Firmness.RIGID, belongs=Belonging.SHARED)
ach_orb = Achievement(id="ach.orb-in-goal", label="orb-in-goal", sources=S, actor=Actor.ALLIANCE, test=Observed(nature=Nature.EVENT, judged_by=Judge.FIELD_SYSTEM, involves=(orb, Copy(of=goal, side=Side.OWN)), conditions=()))
aw_open = Award(id="award.open", label="open", sources=S, achievement=ach_orb, value=Points(2), during=(p_open,), assessed=CountedUntil(until=p_open.end), levels=BOTH, credit_event=CreditEvent.SENSED)
pen_minor = Penalty(id="pen.minor", label="minor foul", sources=S, points_to_opponent=Points(3), effect=PenaltyEffect.POINTS_TO_OPPONENT)
lim_h = Limit(
    id="limit.main-height", label="height limit", sources=S, subject=rob, measure=Measure.HEIGHT,
    basis=Basis.MEASURED, per=(Per.EACH_ITEM,), least=Unbounded.UNBOUNDED, most=Length(Fraction(21, 20)),
    edges=Edges.ALLOWED, or_meets=(), reference=NA, excludes=(), when=(p_main,), conditions=(),
    judged_by=Judge.OFFICIALS, allowance=(),
    consequences=(Tier(when=(), applies_if=(), stated="", combine=Combine.REPLACE, effects=(
        Sanction(penalty=pen_minor, times=Times.ONCE, whom=Whom.VIOLATING_ROBOT),
    )),),
)
season = Season([DOC, SRC, game, p_open, p_main, fld, rob, goal, orb, ach_orb, aw_open, pen_minor, lim_h])

spec = ConceptRobotSpec(
    id="bot-v", name="V Bot", frame_x_m=0.72, frame_y_m=0.72, bumper_m=0.08,
    stowed_height_m=0.50, max_height_m=1.10, max_reach_m=0.20, mass_kg=45.0,
    top_speed_mps=3.5, accel_mps2=4.0, rot_rad_s=5.0, capacity=2, transfer_s=0.1,
    inputs=(IntakePortSpec("in1", "front", 0.4, 0.1, 0.5, 0.3),),
    outputs=(OutputPortSpec("out1", "front", "place", 0.3),),
)
pol = load_role_policy({
    "format": 1, "label": "p",
    "arbiter": {"decision_interval_s": 0.25, "commitment_s": 0.45, "confirm_s": 1.2, "recovery_s": 1.0, "cooldown_s": 1.4},
    "behaviors": [{"module": "score_target", "priority": 1.0, "params": {"min_batch": 1}}],
}, native_areas=set(), capabilities={"drive", "intake", "output"})
graph = CorridorGraph(points={"a": NavNode("a", -1.0, 0.0, "red"), "b": NavNode("b", 1.0, 0.0, "blue")}, edges=(NavEdge("a", "b"),))
scenario = ConceptMatchScenario(
    id="viol-test", title="Violation Test", scope="rehearsal",
    robots=(
        RobotEntry("B1", "BLUE", 1, spec, pol, (1.0, 0.0), 0.0),
        RobotEntry("R1", "RED", 1, spec, pol, (-1.0, 0.0), 3.1416),
    ),
    stock=(StockSeed("orb-1", "piece.orb", (0.0, 0.0, 0.08), ""),),
    piece_radius_m=0.075, piece_mass_kg=0.22, graph=graph, scoring_targets={},
)

res = {
    "scenarioId": "viol-test",
    "durationS": 10.0,
    "summary": {"blueMatchPoints": 2.0, "redMatchPoints": 3.0},
    "frames": [{"t": 0.0, "robotPoses": {"B1": [1.0, 0.0, 0.05, 1.0, 0.0, 0.0, 0.0], "R1": [-1.0, 0.0, 0.05, 0.0, 0.0, 0.0, 1.0]}, "centersM": [[0.0, 0.0, 0.08]]}],
    "aiFrames": [{"t": 0.0, "robots": {"B1": {"action": "stop", "heldCount": 0}, "R1": {"action": "stop", "heldCount": 0}}}],
    "liveViolations": [{"t": 4.0, "rule": "limit.main-height", "robot": "B1", "alliance": "BLUE"}],
    "nativeOutcome": {
        "readings": [{
            "events": [{"at": 2.0, "key": "thing.goal blue 1", "piece": "orb-1", "robot": "B1", "alliance": "BLUE", "credited": ["ach.orb-in-goal"]}],
            "timeline": [],
            "credits": [],
            "violations": [{"begin": 4.0, "rule": "limit.main-height", "robot": "B1", "alliance": "BLUE"}],
            "log": {
                "level": "QUALIFICATION",
                "events": [],
                "alliances": [
                    {"alliance": "BLUE", "happened": [{"achievement": "ach.orb-in-goal", "period": "period.opening", "robot": None, "count": 1}], "penalties": [{"penalty": "pen.minor", "robot": 1, "count": 1}]},
                    {"alliance": "RED", "happened": [], "penalties": []},
                ],
            },
        }],
    },
}

enriched = enrich_replay_trace(res, season, None, scenario)
print(json.dumps({"replayEvents": enriched["replayEvents"], "scoreTimeline": enriched["scoreTimeline"]}))
`;
  const data = JSON.parse(runPy(pyScript));
  const viols = data.replayEvents.filter(e => e.kind === 'violation');
  assert.equal(viols.length, 1, 'expected exactly ONE deduplicated violation event');
  assert.equal(viols[0].at, 4.0, 'violation timestamp must be 4.0 (from begin/t)');
  assert.equal(viols.filter(v => v.at === 0).length, 0, 'must NOT emit a phantom violation at t=0.0');

  // At t=2.0 (before the 4.0s violation), BLUE has 2 pts and RED MUST have 0 pts (penalty withheld)
  const at2 = data.scoreTimeline.find(row => Math.abs(row[0] - 2.0) < 1e-3);
  assert.ok(at2, 'scoreTimeline must include the t=2.0 scoring event');
  assert.deepEqual(at2, [2, 2, 0], 'penalty points MUST NOT be credited before t=4.0');

  // At t=4.0 (at the violation), RED receives the 3-point penalty
  const at4 = data.scoreTimeline.find(row => Math.abs(row[0] - 4.0) < 1e-3);
  assert.ok(at4, 'scoreTimeline must include the t=4.0 violation');
  assert.deepEqual(at4, [4, 2, 3], 'penalty points MUST be credited at t=4.0');
});
