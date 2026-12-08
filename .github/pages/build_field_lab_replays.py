#!/usr/bin/env python3
"""Generate 4 contrasting 3D MuJoCo replays for the public Agent FRC Field Lab.

Uses an invented, season-neutral 2v2 corridor arena and rule book built directly
with ``game_model`` and ``frc_design_kernel.trials.concept_mujoco``.
"""

from __future__ import annotations

import argparse
from datetime import date
from fractions import Fraction
import hashlib
import json
from math import pi, radians
from pathlib import Path
import sys
import tempfile
import time

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from concept_rehearsal import attach_coaching_hints, enrich_replay_trace, pack_replay_viewer  # noqa: E402
from frc_design_kernel.trials.concept_mujoco import run_mujoco_concept_match  # noqa: E402
from frc_design_kernel.trials.concept_spec import (  # noqa: E402
    ConceptMatchScenario,
    ConceptRobotSpec,
    EndgamePortSpec,
    EndgameTargetSpec,
    IntakePortSpec,
    OutputPortSpec,
    RobotEntry,
    ScoringTargetSpec,
    StockSeed,
)
from frc_design_kernel.trials.corridor_nav import CorridorGraph, NavEdge, NavNode  # noqa: E402
from frc_design_kernel.trials.driver_profile import load_driver_profile  # noqa: E402
from frc_design_kernel.trials.role_ai import load_role_policy  # noqa: E402
from game_model import (  # noqa: E402
    Achievement,
    Actor,
    Award,
    Band,
    Basis,
    Belonging,
    Blank,
    CheckedAt,
    Combine,
    Control,
    Copy,
    Count,
    CountedUntil,
    Coverage,
    Dimension,
    DocKind,
    Document,
    Duration,
    Edges,
    Exactness,
    Firmness,
    Game,
    InState,
    InZone,
    Instant,
    Judge,
    Length,
    Limit,
    MatchLevel,
    Measure,
    Measured,
    Nature,
    Observed,
    Penalty,
    PenaltyEffect,
    Per,
    Period,
    PeriodKind,
    Piece,
    Points,
    Sanction,
    Season,
    Shape,
    Side,
    Source,
    SourceKind,
    Support,
    Tape,
    Tested,
    Thing,
    ThingKind,
    Tier,
    Times,
    Touches,
    Unbounded,
    Whom,
    Zone,
    ZoneForm,
    ZoneTest,
)
from game_model.geometry import read_geometry  # noqa: E402
from game_model.vocab_select import CreditEvent, PartRole  # noqa: E402

NA = Blank.NOT_APPLICABLE
BOOK_TEXT = (
    "Invented corridor arena rule book: two alliances of two robots. Opening 0-4 s "
    "(autonomous), Main 4-14 s (driver-operated). Shared orbs through an alliance goal "
    "mouth earn 2 points in Opening and 1 point in Main, plus 2 bonus points while a "
    "partner occupies its alliance switch pad. Ending in the yard earns 2 points; "
    "resting on the ledge earns 5 points. In Main robots may be at most 1.05 m tall."
)
DOC = Document(
    id="doc.arena",
    label="invented corridor arena rule book",
    kind=DocKind.MANUAL,
    version="1",
    issued=date(2000, 1, 1),
    location=".github/pages/build_field_lab_replays.py",
    sha256=hashlib.sha256(BOOK_TEXT.encode()).hexdigest(),
)
SRC = Source(
    id="src.arena",
    label="arena rule book",
    key="A1",
    kind=SourceKind.NUMBERED_RULE,
    document=DOC,
    page=1,
    quote="invented corridor arena rule book",
    coverage=Coverage.COVERED,
)
S = (SRC,)
BOTH = (MatchLevel.QUALIFICATION, MatchLevel.PLAYOFF)


def _own(row) -> Copy:
    return Copy(of=row, side=Side.OWN)


def _build_synthetic_season() -> Season:
    game = Game(
        id="game",
        label="synthetic corridor match",
        sources=S,
        alliances=Count(2),
        robots_per_alliance=Count(2),
        teams_per_alliance=Count(2),
        match_end=Instant(14),
        momentary_under=Duration(3),
        continuous_over=Duration(10),
        year=2000,
    )
    opening = Period(
        id="period.opening", label="Opening", sources=S, kind=PeriodKind.PHASE,
        start=Instant(0), end=Instant(4), control=Control.AUTONOMOUS,
    )
    main = Period(
        id="period.main", label="Main", sources=S, kind=PeriodKind.PHASE,
        start=Instant(4), end=Instant(14), control=Control.DRIVER_OPERATED,
    )
    field = Thing(id="thing.field", label="field", sources=S, kind=ThingKind.FIELD, belongs=Belonging.SHARED, copies=Count(1), part_of=())
    robot = Thing(id="thing.robot", label="robot", sources=S, kind=ThingKind.ROBOT, belongs=Belonging.EACH_ALLIANCE, copies=Count(2), part_of=())
    bumpers = Thing(id="thing.bumpers", label="bumpers", sources=S, kind=ThingKind.ROBOT_PART, belongs=Belonging.EACH_ROBOT, copies=NA, part_of=(robot,), roles=(PartRole.BUMPERS,))
    spine = Thing(id="thing.spine", label="center spine", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.SHARED, copies=Count(1), part_of=(field,))
    curb = Thing(id="thing.curb", label="perimeter curb", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.SHARED, copies=Count(4), part_of=(field,))
    goal = Thing(id="thing.goal", label="goal frame", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(field,))
    mouth = Thing(id="thing.goal-mouth", label="goal mouth", sources=S, kind=ThingKind.FEATURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(goal,))
    ledge = Thing(id="thing.ledge", label="endgame ledge", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(field,))
    orb = Piece(id="piece.orb", label="orb", sources=S, shape=Shape.BALL, firmness=Firmness.RIGID, belongs=Belonging.SHARED)
    yard = Zone(id="zone.yard", label="yard", sources=S, form=ZoneForm.VOLUME, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), top=Unbounded.UNBOUNDED, tape=Tape.INCLUDED, part_of=(field,))
    switch = Zone(id="zone.switch", label="switch", sources=S, form=ZoneForm.VOLUME, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), top=Unbounded.UNBOUNDED, tape=Tape.INCLUDED, part_of=(field,))

    in_yard = Achievement(
        id="ach.in-yard", label="in-yard", sources=S, actor=Actor.ROBOT,
        test=Observed(nature=Nature.STATE, judged_by=Judge.OFFICIALS, conditions=(InZone(robot=Tested.ACTOR, part=robot, test=ZoneTest.PARTLY_IN, zones=(_own(yard),)),)),
    )
    on_ledge = Achievement(
        id="ach.on-ledge", label="on-ledge", sources=S, actor=Actor.ROBOT,
        test=Observed(nature=Nature.STATE, judged_by=Judge.OFFICIALS, conditions=(Touches(robot=Tested.ACTOR, part=robot, things=(_own(ledge),), excludes=(), via=(), within=(), touching=True, support=Support.SOME),)),
    )
    on_switch = Achievement(
        id="ach.on-switch", label="on-switch", sources=S, actor=Actor.ROBOT,
        test=Observed(nature=Nature.STATE, judged_by=Judge.OFFICIALS, conditions=(InZone(robot=Tested.ACTOR, part=robot, test=ZoneTest.PARTLY_IN, zones=(_own(switch),)),)),
    )
    lit = Achievement(
        id="ach.lit", label="lit", sources=S, actor=Actor.ALLIANCE,
        test=Observed(
            nature=Nature.STATE, judged_by=Judge.FIELD_SYSTEM,
            conditions=(Measured(subject=on_switch, measure=Measure.COUNT, basis=Basis.MEASURED, per=(Per.EACH_ALLIANCE,), least=Count(1), most=Unbounded.UNBOUNDED, edges=Edges.ALLOWED),),
        ),
    )
    orb_goal = Achievement(
        id="ach.orb-in-goal", label="orb-in-goal", sources=S, actor=Actor.ALLIANCE,
        test=Observed(nature=Nature.EVENT, judged_by=Judge.FIELD_SYSTEM, involves=(orb, _own(goal)), conditions=()),
    )
    orb_lit = Achievement(
        id="ach.orb-lit-goal", label="orb-lit-goal", sources=S, actor=Actor.ALLIANCE,
        test=Observed(nature=Nature.EVENT, judged_by=Judge.FIELD_SYSTEM, involves=(orb, _own(goal)), conditions=(InState(robot=Tested.ACTOR, state=lit, holds=True),)),
    )

    awards = (
        Award(id="award.opening-goal", label="opening-goal", sources=S, achievement=orb_goal, value=Points(2), during=(opening,), assessed=CountedUntil(until=opening.end), levels=BOTH, credit_event=CreditEvent.SENSED),
        Award(id="award.main-goal", label="main-goal", sources=S, achievement=orb_goal, value=Points(1), during=(main,), assessed=CountedUntil(until=main.end), levels=BOTH, credit_event=CreditEvent.SENSED),
        Award(id="award.lit-bonus", label="lit-bonus", sources=S, achievement=orb_lit, value=Points(2), during=(opening, main), assessed=CountedUntil(until=main.end), levels=BOTH, credit_event=CreditEvent.SENSED),
        Award(id="award.yard-finish", label="yard-finish", sources=S, achievement=in_yard, value=Points(2), during=(main,), assessed=CheckedAt(at=Instant(14), reached_by=NA), levels=BOTH, credit_event=CreditEvent.CHECKED),
        Award(id="award.ledge-finish", label="ledge-finish", sources=S, achievement=on_ledge, value=Points(5), during=(main,), assessed=CheckedAt(at=Instant(14), reached_by=NA), levels=BOTH, credit_event=CreditEvent.CHECKED),
    )

    minor_foul = Penalty(
        id="pen.minor", label="minor foul", sources=S,
        points_to_opponent=Points(3), effect=PenaltyEffect.POINTS_TO_OPPONENT,
    )
    height_limit = Limit(
        id="limit.main-height", label="at most 1.05 m in Main", sources=S,
        subject=robot, measure=Measure.HEIGHT, basis=Basis.MEASURED, per=(Per.EACH_ITEM,),
        least=Unbounded.UNBOUNDED, most=Length(Fraction(21, 20)), edges=Edges.ALLOWED,
        or_meets=(), reference=NA, excludes=(), when=(main,), conditions=(),
        judged_by=Judge.OFFICIALS, allowance=(),
        consequences=(Tier(when=(), applies_if=(), stated="", combine=Combine.REPLACE, effects=(
            Sanction(penalty=minor_foul, times=Times.ONCE, whom=Whom.VIOLATING_ROBOT),
        )),),
    )

    rows = [
        DOC, SRC, game, opening, main, field, robot, bumpers, spine, curb, goal, mouth, ledge,
        orb, yard, switch, in_yard, on_ledge, on_switch, lit, orb_goal, orb_lit,
        minor_foul, height_limit, *awards,
    ]
    return Season(rows)


def _rect(x0: float, y0: float, x1: float, y1: float) -> list[list[float]]:
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


def _build_synthetic_geometry(work_dir: Path):
    authored = {
        "schema": "game_model/field-authored@1",
        "identity": {"year": 2000, "manuals": [DOC.sha256]},
        "boundary": _rect(-4.85, -3.05, 4.85, 3.05),
        "items": [
            # Central spine barrier forcing north/south choke corridors
            {
                "of": "thing.spine", "alliance": "none", "copy": 1, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(-0.32, -1.10, 0.32, 1.10), "band": [0.0, 0.68]}],
            },
            # Perimeter curbs (north, south, east, west)
            {
                "of": "thing.curb", "alliance": "none", "copy": 1, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(-4.85, 2.90, 4.85, 3.05), "band": [0.0, 0.26]}],
            },
            {
                "of": "thing.curb", "alliance": "none", "copy": 2, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(-4.85, -3.05, 4.85, -2.90), "band": [0.0, 0.26]}],
            },
            {
                "of": "thing.curb", "alliance": "none", "copy": 3, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(4.70, -2.90, 4.85, 2.90), "band": [0.0, 0.26]}],
            },
            {
                "of": "thing.curb", "alliance": "none", "copy": 4, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(-4.85, -2.90, -4.70, 2.90), "band": [0.0, 0.26]}],
            },
            # Blue and Red goal frames (3D boxes) + elevated goal openings
            {
                "of": "thing.goal", "alliance": "blue", "copy": 1, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(3.95, -0.46, 4.55, 0.46), "band": [0.0, 1.48]}],
            },
            {
                "of": "thing.goal", "alliance": "red", "copy": 1, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(-4.55, -0.46, -3.95, 0.46), "band": [0.0, 1.48]}],
            },
            {
                "of": "thing.goal-mouth", "alliance": "blue", "copy": 1, "kind": "opening",
                "source": {"cited": ["src.arena"]},
                "outline": [[3.65, -0.42, 1.32], [4.45, -0.42, 1.32], [4.45, 0.42, 1.32], [3.65, 0.42, 1.32]],
                "through": [0.0, 0.0, -1.0],
            },
            {
                "of": "thing.goal-mouth", "alliance": "red", "copy": 1, "kind": "opening",
                "source": {"cited": ["src.arena"]},
                "outline": [[-4.45, -0.42, 1.32], [-3.65, -0.42, 1.32], [-3.65, 0.42, 1.32], [-4.45, 0.42, 1.32]],
                "through": [0.0, 0.0, -1.0],
            },
            # Blue and Red endgame ledges
            {
                "of": "thing.ledge", "alliance": "blue", "copy": 1, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(3.15, 1.65, 3.85, 2.35), "band": [0.0, 0.18]}],
            },
            {
                "of": "thing.ledge", "alliance": "red", "copy": 1, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(-3.85, -2.35, -3.15, -1.65), "band": [0.0, 0.18]}],
            },
            # Yards & switch zones
            {
                "of": "zone.yard", "alliance": "blue", "copy": 1, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(0.45, -2.85, 4.65, 2.85), "band": [0.0, 4.0]}],
            },
            {
                "of": "zone.yard", "alliance": "red", "copy": 1, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(-4.65, -2.85, -0.45, 2.85), "band": [0.0, 4.0]}],
            },
            {
                "of": "zone.switch", "alliance": "blue", "copy": 1, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(1.55, -2.25, 2.45, -1.35), "band": [0.0, 2.0]}],
            },
            {
                "of": "zone.switch", "alliance": "red", "copy": 1, "kind": "shape",
                "source": {"cited": ["src.arena"]},
                "pieces": [{"plan": _rect(-2.45, 1.35, -1.55, 2.25), "band": [0.0, 2.0]}],
            },
        ],
    }
    extracted = {
        "schema": "frc-design-kernel/field-geometry@1",
        "units": {"length": "m", "angle": "deg"},
        "items": [],
        "skipped": {"parts": [], "items": []},
    }
    fdir = work_dir / "field"
    fdir.mkdir(parents=True, exist_ok=True)
    (fdir / "authored.json").write_text(json.dumps(authored), encoding="utf-8")
    (fdir / "extracted.json").write_text(json.dumps(extracted), encoding="utf-8")
    return read_geometry(fdir)


def _corridor_graph() -> CorridorGraph:
    pts = {
        "red_goal": NavNode("red_goal", -2.35, 0.0, "red"),
        "red_north": NavNode("red_north", -1.45, 1.95, "red"),
        "red_south": NavNode("red_south", -1.45, -1.95, "red"),
        "choke_north": NavNode("choke_north", 0.0, 1.95, "mid"),
        "choke_south": NavNode("choke_south", 0.0, -1.95, "mid"),
        "blue_north": NavNode("blue_north", 1.45, 1.95, "blue"),
        "blue_south": NavNode("blue_south", 1.45, -1.95, "blue"),
        "blue_goal": NavNode("blue_goal", 2.35, 0.0, "blue"),
    }
    edges = (
        NavEdge("red_goal", "red_north"),
        NavEdge("red_goal", "red_south"),
        NavEdge("red_north", "choke_north", max_width_m=1.35, tag="choke_north"),
        NavEdge("red_south", "choke_south", max_width_m=1.35, tag="choke_south"),
        NavEdge("choke_north", "blue_north", max_width_m=1.35, tag="choke_north"),
        NavEdge("choke_south", "blue_south", max_width_m=1.35, tag="choke_south"),
        NavEdge("blue_north", "blue_goal"),
        NavEdge("blue_south", "blue_goal"),
    )
    return CorridorGraph(points=pts, edges=edges)


def _make_bot(bot_id: str, name: str, *, stowed_height_m: float = 0.56, top_speed_mps: float = 4.3) -> ConceptRobotSpec:
    return ConceptRobotSpec(
        id=bot_id,
        name=name,
        frame_x_m=0.70,
        frame_y_m=0.70,
        bumper_m=0.08,
        stowed_height_m=stowed_height_m,
        max_height_m=max(0.92, stowed_height_m + 0.12),
        max_reach_m=0.26,
        mass_kg=51.0,
        top_speed_mps=top_speed_mps,
        accel_mps2=4.6,
        rot_rad_s=5.2,
        capacity=3,
        transfer_s=0.10,
        inputs=(IntakePortSpec("in", "front", 0.56, 0.16, radians(45.0), 0.24),),
        outputs=(OutputPortSpec("out", "front", "ranged", 0.24, False, 0.99, 0.54, 4.8, 11.2, radians(44.0), radians(72.0)),),
        endgame=EndgamePortSpec(enabled=False, target_key="thing.ledge", climb_s=2.0, reach_height_m=0.65),
    )


def _cycler_policy(area: str):
    return load_role_policy(
        {
            "format": 1,
            "label": "cycler",
            "arbiter": {"decision_interval_s": 0.25, "commitment_s": 0.45, "confirm_s": 1.2, "recovery_s": 1.0, "cooldown_s": 1.4},
            "stock_selector": {"module": "area-weighted", "areas": {area: {"priority": 2.0, "max_route_m": 12.0}}},
            "behaviors": [
                {"module": "score_target", "priority": 3.0, "params": {"min_batch": 1, "when_closed": "stage"}},
                {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": 2}},
            ],
        },
        native_areas={area},
        capabilities={"drive", "intake", "output"},
    )


def _base_stock() -> tuple[StockSeed, ...]:
    return (
        StockSeed("ob1", "piece.orb", (1.35, 0.75, 0.08), "zone.yard blue 1"),
        StockSeed("ob2", "piece.orb", (1.75, 0.15, 0.08), "zone.yard blue 1"),
        StockSeed("ob3", "piece.orb", (1.35, -0.75, 0.08), "zone.yard blue 1"),
        StockSeed("ob4", "piece.orb", (0.85, 1.95, 0.08), "zone.yard blue 1"),
        StockSeed("ob5", "piece.orb", (0.85, -1.95, 0.08), "zone.yard blue 1"),
        StockSeed("or1", "piece.orb", (-1.35, 0.75, 0.08), "zone.yard red 1"),
        StockSeed("or2", "piece.orb", (-1.75, -0.15, 0.08), "zone.yard red 1"),
        StockSeed("or3", "piece.orb", (-1.35, -0.75, 0.08), "zone.yard red 1"),
        StockSeed("or4", "piece.orb", (-0.85, 1.95, 0.08), "zone.yard red 1"),
        StockSeed("or5", "piece.orb", (-0.85, -1.95, 0.08), "zone.yard red 1"),
    )


def _targets() -> dict[str, ScoringTargetSpec]:
    return {
        "BLUE": ScoringTargetSpec(
            alliance="BLUE",
            opening_key="thing.goal-mouth blue 1",
            center_xyz=(4.05, 0.0, 1.32),
            shoot_xy=(2.25, 0.0),
            return_x_m=2.1,
        ),
        "RED": ScoringTargetSpec(
            alliance="RED",
            opening_key="thing.goal-mouth red 1",
            center_xyz=(-4.05, 0.0, 1.32),
            shoot_xy=(-2.25, 0.0),
            return_x_m=-2.1,
        ),
    }


def _endgame_targets() -> dict[str, EndgameTargetSpec]:
    return {
        "BLUE": EndgameTargetSpec("BLUE", "thing.ledge blue 1", (3.50, 2.00, 0.18), (2.60, 2.00)),
        "RED": EndgameTargetSpec("RED", "thing.ledge red 1", (-3.50, -2.00, 0.18), (-2.60, -2.00)),
    }


def build_public_replays(output_dir: Path, seconds: float = 14.0) -> dict:
    t0 = time.monotonic()
    season = _build_synthetic_season()
    beh_dir = REPO_ROOT / "examples" / "concept-behaviors"
    drv_dir = REPO_ROOT / "examples" / "concept-drivers"
    areas = {"zone.yard blue 1", "zone.yard red 1"}
    caps = {"drive", "intake", "output"}

    blue_cycler = _cycler_policy("zone.yard blue 1")
    red_cycler = _cycler_policy("zone.yard red 1")
    warden_pol = load_role_policy(json.loads((beh_dir / "corridor-warden.json").read_text(encoding="utf-8")), native_areas=areas, capabilities=caps, base_dir=beh_dir)
    pin_pol = load_role_policy(json.loads((beh_dir / "pin-and-release.json").read_text(encoding="utf-8")), native_areas=areas, capabilities=caps, base_dir=beh_dir)
    banker_pol = load_role_policy(json.loads((beh_dir / "window-banker.json").read_text(encoding="utf-8")), native_areas=areas, capabilities=caps, base_dir=beh_dir)
    erratic_drv = load_driver_profile(json.loads((drv_dir / "erratic-partner.json").read_text(encoding="utf-8")))
    elite_drv = load_driver_profile("elite")
    veteran_drv = load_driver_profile("veteran")

    switch_holder_pol = load_role_policy(
        {
            "format": 1,
            "label": "switch-holder",
            "arbiter": {"decision_interval_s": 0.25, "commitment_s": 0.5, "confirm_s": 1.2, "recovery_s": 1.0, "cooldown_s": 1.2},
            "behaviors": [
                {"module": "defend_zone", "priority": 3.0, "params": {"hold_xy": [2.0, -1.80]}},
            ],
        },
        native_areas=areas,
        capabilities=caps,
    )

    graph = _corridor_graph()
    stock = _base_stock()
    targets = _targets()
    endgame = _endgame_targets()

    def make_scenario(sid: str, title: str, robots: tuple[RobotEntry, ...], seed: int) -> ConceptMatchScenario:
        return ConceptMatchScenario(
            id=sid,
            title=title,
            scope="full-match",
            robots=robots,
            stock=stock,
            piece_radius_m=0.075,
            piece_mass_kg=0.22,
            graph=graph,
            scoring_targets=targets,
            endgame_targets=endgame,
            field_seed=seed,
        )

    runs_spec = [
        make_scenario(
            "baseline-3d-cyclers",
            "1 · Baseline 3D Cyclers (Elite Drivers)",
            (
                RobotEntry("B1", "BLUE", 1, _make_bot("cycler-b1", "Blue Cycler 1"), blue_cycler, (2.25, 0.95), pi, driver=elite_drv),
                RobotEntry("B2", "BLUE", 2, _make_bot("cycler-b2", "Blue Cycler 2"), blue_cycler, (2.25, -0.95), pi, driver=elite_drv),
                RobotEntry("R1", "RED", 1, _make_bot("cycler-r1", "Red Cycler 1"), red_cycler, (-2.25, 0.95), 0.0, driver=elite_drv),
                RobotEntry("R2", "RED", 2, _make_bot("cycler-r2", "Red Cycler 2"), red_cycler, (-2.25, -0.95), 0.0, driver=elite_drv),
            ),
            seed=41,
        ),
        make_scenario(
            "corridor-warden-defense",
            "2 · Choke-Point Warden & Pin-and-Release Defense",
            (
                RobotEntry("B1", "BLUE", 1, _make_bot("cycler-b1", "Blue Cycler 1"), blue_cycler, (2.25, 1.35), pi, driver=elite_drv),
                RobotEntry("B2", "BLUE", 2, _make_bot("cycler-b2", "Blue Cycler 2"), blue_cycler, (2.25, -1.35), pi, driver=veteran_drv),
                RobotEntry("R1", "RED", 1, _make_bot("warden-r1", "Red Corridor Warden", top_speed_mps=4.5), warden_pol, (-1.15, 1.85), 0.0, driver=veteran_drv),
                RobotEntry("R2", "RED", 2, _make_bot("pinner-r2", "Red Pin-and-Release", top_speed_mps=4.5), pin_pol, (-1.15, -1.85), 0.0, driver=veteran_drv),
            ),
            seed=42,
        ),
        make_scenario(
            "week1-driver-chaos",
            "3 · Week-1 Partner Faults & Height Foul",
            (
                RobotEntry("B1", "BLUE", 1, _make_bot("cycler-b1", "Blue Cycler 1"), blue_cycler, (2.25, 0.95), pi, driver=veteran_drv),
                RobotEntry("B2", "BLUE", 2, _make_bot("erratic-b2", "Blue Erratic Partner"), blue_cycler, (2.25, -0.95), pi, driver=erratic_drv),
                RobotEntry("R1", "RED", 1, _make_bot("cycler-r1", "Red Cycler 1"), red_cycler, (-2.25, 0.95), 0.0, driver=veteran_drv),
                RobotEntry("R2", "RED", 2, _make_bot("overtall-r2", "Red Over-Tall Fixture", stowed_height_m=1.18), red_cycler, (-2.25, -0.95), 0.0, driver=veteran_drv),
            ),
            seed=43,
        ),
        make_scenario(
            "custom-window-banker",
            "4 · Custom window_banker Switch Synergy (AST-Sandboxed)",
            (
                RobotEntry("B1", "BLUE", 1, _make_bot("banker-b1", "Blue Window Banker"), banker_pol, (2.35, 0.65), pi, driver=elite_drv),
                RobotEntry("B2", "BLUE", 2, _make_bot("switch-b2", "Blue Switch Activator"), switch_holder_pol, (2.05, -1.70), pi, driver=elite_drv),
                RobotEntry("R1", "RED", 1, _make_bot("cycler-r1", "Red Cycler 1"), red_cycler, (-2.25, 0.95), 0.0, driver=veteran_drv),
                RobotEntry("R2", "RED", 2, _make_bot("warden-r2", "Red Corridor Warden"), warden_pol, (-1.20, -1.80), 0.0, driver=veteran_drv),
            ),
            seed=44,
        ),
    ]

    with tempfile.TemporaryDirectory(prefix="agent-frc-field-lab-") as tmp:
        field = _build_synthetic_geometry(Path(tmp))
        traces = []
        for sc in runs_spec:
            res = run_mujoco_concept_match(
                season, field, sc, seconds=seconds, step_dt=0.004, sample_dt=0.10, verify_replay=True, save_frames=True
            )
            res["summary"] = attach_coaching_hints(
                res["summary"],
                output_kinds_by_robot={r.id: {str(o.kind) for o in r.spec.outputs} for r in sc.robots},
            )
            enrich_replay_trace(res, season, field, sc)
            traces.append(res)

    pack_replay_viewer(output_dir, traces, season_label="Public 3D rehearsal · Synthetic corridor arena")
    return {
        "output": str(output_dir),
        "runs": [
            {
                "id": t["scenarioId"],
                "title": t["title"],
                "mode": t["summary"]["mode"],
                "bluePoints": t["summary"]["blueMatchPoints"],
                "redPoints": t["summary"]["redMatchPoints"],
                "violations": t["summary"]["violationCount"],
                "worldMeshes": sum(1 for m in t.get("viewerMeshes", []) if m.get("body") == "world"),
                "customBehaviors": len(t["summary"].get("customBehaviors", [])),
            }
            for t in traces
        ],
        "elapsedS": round(time.monotonic() - t0, 2),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Build 4 public 3D MuJoCo replays for Agent FRC Field Lab.")
    parser.add_argument("--out", type=Path, required=True, help="Output folder for replay assets and manifest.json")
    parser.add_argument("--seconds", type=float, default=14.0, help="Match horizon per run in seconds (default 14)")
    args = parser.parse_args()
    summary = build_public_replays(args.out, seconds=args.seconds)
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
