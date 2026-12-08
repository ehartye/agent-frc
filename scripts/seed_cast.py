"""Day-1 Kickoff reference cast, role catalog, and starter alliance folder seeder.

Reads ``game_model.answers(season)`` (``clock``, ``limits``, ``supply``, ``field``) to emit:
- ``bots/kit-workhorse.json`` & ``bots/median-cycler.json`` (``frc-design-kernel/concept@1``)
- ``behaviors/*.json`` (modular ``role_policy`` templates)
- ``alliances/*.json`` (starter ``agent-frc/concept-alliance@1`` compositions + ``alliances/README.md``
  showing how student pods of 3 drop their own alliance files into the folder for the tournament).
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys
from typing import Any

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)


def _si(obj: Any, default: float | None = None) -> float | None:
    if isinstance(obj, dict) and isinstance(obj.get("si"), (int, float)):
        return float(obj["si"])
    return default


def _slug(text: str, fallback: str = "piece") -> str:
    s = re.sub(r"[^a-z0-9]+", "-", str(text).lower()).strip("-")
    return s or fallback


def _roles(obj: Any) -> set[str]:
    if not isinstance(obj, dict):
        return set()
    return {str(r) for r in (obj.get("roles") or ()) if isinstance(r, str)}


def _excluded_roles(row: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    for ex in row.get("excludes") or ():
        out.update(_roles(ex))
    return out


def _select_robot_mass_limit(mass_rows: list[dict[str, Any]]) -> tuple[float, str]:
    valid = [(r, _si(r.get("most"))) for r in mass_rows if _si(r.get("most")) is not None]
    if not valid:
        return 52.0, "assumed default"

    tiers = [
        [(r, m) for r, m in valid if "ROBOT" in _roles(r.get("subject")) and "BUMPERS" in _excluded_roles(r)],
        [(r, m) for r, m in valid if "ROBOT" in _roles(r.get("subject"))],
        [(r, m) for r, m in valid if _roles(r.get("subject")).isdisjoint({"BATTERY", "BUMPERS"}) and m > 15.0],
        valid,
    ]
    for tier in tiers:
        if tier:
            chosen, kg = min(tier, key=lambda pair: pair[1])
            trace = chosen.get("trace") or {}
            rows = [str(x) for x in (trace.get("rows") or ()) if isinstance(x, str)]
            sources = [str(x) for x in (trace.get("sources") or ()) if isinstance(x, str)]
            rule = rows[0] if rows else (sources[0] if sources else "native mass limit")
            return float(kg), rule
    return 52.0, "assumed default"


def _extract_limits(answers_doc: dict[str, Any], field: Any = None) -> dict[str, Any]:
    clock = answers_doc.get("clock") or {}
    robots_per = max(1, int(round(_si(clock.get("robots_per_alliance"), 3.0) or 3.0)))

    limits = answers_doc.get("limits") or {}
    max_mass_kg, mass_rule = _select_robot_mass_limit(list(limits.get("mass") or ()))

    perims: list[float] = []
    start_heights: list[float] = []
    play_heights: list[float] = []
    for need in limits.get("envelope") or ():
        measure = need.get("measure")
        stage = need.get("stage")
        for lim in need.get("limits") or ():
            m = _si(lim.get("most"))
            if m is None or m <= 0:
                continue
            if measure == "PERIMETER":
                perims.append(m)
            elif measure == "HEIGHT":
                when = lim.get("when") or ()
                is_start = stage == "MATCH_START" or (isinstance(when, list) and when == ["MATCH_START"])
                if is_start:
                    start_heights.append(m)
                elif not lim.get("conditions"):
                    play_heights.append(m)

    max_perim_m = min(perims) if perims else 3.048
    frame_side_m = round(min(0.70, 0.96 * (max_perim_m / 4.0)), 3)

    start_height_m = min(start_heights) if start_heights else (min(play_heights) if play_heights else 1.067)
    if play_heights:
        in_play_height_m: float | None = min(play_heights)
        max_height_m = round(0.92 * in_play_height_m, 3)
        max_height_basis = f"92% of in-play height limit ({round(in_play_height_m, 3)} m)"
    else:
        in_play_height_m = None
        max_height_m = round(max(1.85, start_height_m * 1.75), 3)
        max_height_basis = f"Assumed extended reach height (no in-play height limit; starting limit {round(start_height_m, 3)} m)"

    stowed_height_m = round(min(0.62, 0.72 * start_height_m, max_height_m), 3)
    primary_ranged = True
    if field is not None:
        from game_model.geometry_types import GeometryKind

        low_passages = [
            float(pc.band[1])
            for it in getattr(field, "items", ())
            if it.kind == GeometryKind.SHAPE and it.of.startswith("zone.under-")
            for pc in getattr(it, "pieces", ())
            if 0.40 <= float(pc.band[1]) <= 0.90
        ]
        if low_passages:
            stowed_height_m = round(min(stowed_height_m, min(low_passages) - 0.04), 3)
        elev_openings = [
            it for it in getattr(field, "items", ())
            if it.kind == GeometryKind.OPENING
            and (
                (getattr(it, "outline", ()) and sum(float(p[2]) for p in it.outline) / len(it.outline) >= 0.75)
                or (getattr(it, "center", None) is not None and float(it.center[2]) >= 0.75)
            )
        ]
        primary_ranged = len(elev_openings) > 0

    # Rank pieces by scoring award frequency so the primary scored piece comes first.
    award_counts: dict[str, int] = {}
    for award in (answers_doc.get("scoring") or {}).get("awards") or ():
        for p in award.get("pieces") or ():
            term = p.get("term") if isinstance(p, dict) else p
            if isinstance(term, str) and term.strip():
                k = term.strip().lower()
                award_counts[k] = award_counts.get(k, 0) + 1

    pieces = list((answers_doc.get("supply") or {}).get("pieces") or ())
    secondary_piece_key: str | None = None
    if pieces:
        pieces.sort(key=lambda p: (-award_counts.get(str(p.get("term", "")).strip().lower(), 0), _slug(str(p.get("term", "")))))
        primary = pieces[0]
        piece_key = _slug(str(primary.get("term", "piece")))
        if len(pieces) >= 2:
            sec = _slug(str(pieces[1].get("term", "")))
            if sec and sec != piece_key and award_counts.get(str(pieces[1].get("term", "")).strip().lower(), 0) > 0:
                secondary_piece_key = sec
        piece_size_m = 0.18
        linear_sizes: list[float] = []
        for sz in primary.get("sizes") or ():
            measure = str(sz.get("measure") or "").upper()
            if measure in ("MASS", "PRESSURE"):
                continue
            val = sz.get("value") or {}
            cand = _si(val.get("nominal")) or _si(val.get("most")) or _si(val.get("least"))
            if cand is not None and 0.03 <= cand <= 0.8:
                linear_sizes.append(cand)
        if linear_sizes:
            piece_size_m = max(linear_sizes)
    else:
        piece_key = "piece"
        piece_size_m = 0.18

    # Separate MATCH_START preload counts from in-play per-robot possession limits.
    in_play_caps: list[int] = []
    for row in limits.get("piece_counts") or ():
        per_strs = {p for p in (row.get("per") or ()) if isinstance(p, str)}
        if not ("EACH_ITEM" in per_strs or "EACH_ROBOT" in per_strs):
            continue
        when = row.get("when") or ()
        if isinstance(when, list) and when == ["MATCH_START"]:
            continue
        subj = row.get("subject")
        if isinstance(subj, dict) and subj.get("side") == "OPPONENT":
            continue
        m = _si(row.get("most"))
        if m is not None and m >= 1:
            in_play_caps.append(int(round(m)))

    usable_hopper_m3 = 0.42 * (frame_side_m ** 2) * stowed_height_m
    cell_m3 = max(0.001, (piece_size_m ** 3) / 0.58)
    vol_cap = max(2, min(60, int(round(usable_hopper_m3 / cell_m3))))

    if in_play_caps:
        in_play_limit = min(in_play_caps)
        cycler_cap = max(1, min(in_play_limit, vol_cap))
        kit_cap = 1
        cap_basis = f"Bounded by in-play per-robot possession limit ({in_play_limit}) and clear hopper volume"
    else:
        cycler_cap = vol_cap
        kit_cap = max(1, min(8, max(1, vol_cap // 3)))
        cap_basis = f"Assumed clear-volume hopper capacity from {frame_side_m} m frame envelope and {round(piece_size_m, 3)} m piece size (no in-play possession limit)"

    return {
        "robots_per_alliance": robots_per,
        "max_mass_kg": round(max_mass_kg, 2),
        "mass_rule": mass_rule,
        "max_perim_m": round(max_perim_m, 3),
        "frame_side_m": frame_side_m,
        "start_height_m": round(start_height_m, 3),
        "stowed_height_m": stowed_height_m,
        "max_height_m": max_height_m,
        "max_height_basis": max_height_basis,
        "piece_key": piece_key,
        "secondary_piece_key": secondary_piece_key,
        "primary_ranged": primary_ranged,
        "piece_size_m": round(piece_size_m, 3),
        "kit_cap": kit_cap,
        "cycler_cap": cycler_cap,
        "cap_basis": cap_basis,
    }


def _qty(value: float, unit: str, basis: str, label: str = "assumed") -> dict[str, Any]:
    return {"value": round(value, 4), "unit": unit, "label": label, "basis": basis}


def _rng(lo: float, hi: float, unit: str, basis: str, label: str = "assumed") -> dict[str, Any]:
    return {"min": round(lo, 4), "max": round(hi, 4), "unit": unit, "label": label, "basis": basis}


def _make_concept(
    bot_id: str,
    name: str,
    basis: str,
    lim: dict[str, Any],
    *,
    mass_frac: tuple[float, float],
    top_speed_mps: float,
    accel_mps2: float,
    capacity: int,
    ranged: bool,
    turret: bool,
    fires_while_moving: bool,
    endgame: bool,
    out_cadence_s: float | None = None,
    out_success: float | None = None,
) -> dict[str, Any]:
    stowed_m = lim["stowed_height_m"]
    max_h_m = lim["max_height_m"]
    side_m = lim["frame_side_m"]
    out_port: dict[str, Any]
    if ranged:
        ranged_cfg: dict[str, Any] = {
            "releaseHeight": _qty(min(0.55, stowed_m), "m", "Seeded release height within stowed envelope"),
            "launchSpeed": _rng(5.0, 10.5, "m/s", "Seeded mid-range launch envelope"),
            "elevation": _rng(45.0, 72.0, "deg", "Seeded launch elevation band"),
            "elevationSlew": _qty(90.0, "deg/s", "Seeded hood elevation slew rate"),
            "aimTolerance": _qty(6.0, "deg", "Seeded aiming tolerance"),
        }
        if turret:
            ranged_cfg["turret"] = _rng(-120.0, 120.0, "deg", "Seeded turret sweep")
            ranged_cfg["turretSlew"] = _qty(360.0, "deg/s", "Seeded turret slew rate")
        if fires_while_moving:
            ranged_cfg["firesWhileMoving"] = {
                "maxRobotSpeed": _qty(2.2, "m/s", "Seeded moving-shot speed limit"),
                "successFraction": _qty(0.84, "1", "Seeded moving-shot accuracy"),
            }
        out_port = {
            "id": "out",
            "face": "front",
            "kind": "ranged",
            "pieces": [lim["piece_key"]],
            "secondsPerPiece": _qty(out_cadence_s if out_cadence_s is not None else 0.32, "s", "Seeded ranged cadence"),
            "requiresStop": not fires_while_moving,
            "successFraction": _qty(out_success if out_success is not None else 0.94, "1", "Seeded stationary accuracy"),
            "ranged": ranged_cfg,
        }
    else:
        out_port = {
            "id": "out",
            "face": "front",
            "kind": "place",
            "pieces": [lim["piece_key"]],
            "secondsPerPiece": _qty(out_cadence_s if out_cadence_s is not None else 0.45, "s", "Seeded placement cadence"),
            "requiresStop": True,
            "successFraction": _qty(out_success if out_success is not None else 0.96, "1", "Seeded placement reliability"),
            "place": {
                "standOff": _rng(0.05, 0.25, "m", "Seeded placement standoff"),
                "headingTolerance": _qty(12.0, "deg", "Seeded placement heading tolerance"),
                "releaseHeight": _rng(0.25, round(min(max_h_m, max(0.85, 0.96 * max_h_m)), 3), "m", "Seeded placement height band up to extended reach"),
                "liftRate": _qty(1.4, "m/s", "Seeded vertical lift speed"),
            },
        }

    doc: dict[str, Any] = {
        "schema": "frc-design-kernel/concept@1",
        "id": bot_id,
        "name": name,
        "basis": basis,
        "body": {
            "frameLength": _qty(side_m, "m", f"Seeded square swerve frame within {lim['max_perim_m']} m perimeter limit"),
            "frameWidth": _qty(side_m, "m", f"Seeded square swerve frame within {lim['max_perim_m']} m perimeter limit"),
            "bumper": _qty(0.08, "m", "Seeded standard bumper depth"),
            "stowedHeight": _qty(stowed_m, "m", f"Within starting height limit ({lim['start_height_m']} m)"),
            "maxHeight": _qty(max_h_m, "m", lim["max_height_basis"]),
            "maxReach": _qty(0.25, "m", "Seeded intake/mechanism horizontal reach"),
            "groundClearance": _qty(0.05, "m", "Seeded standard carpet clearance"),
        },
        "mass": _rng(
            mass_frac[0] * lim["max_mass_kg"],
            mass_frac[1] * lim["max_mass_kg"],
            "kg",
            f"{int(round(mass_frac[0]*100))}-{int(round(mass_frac[1]*100))}% assumed budget of {lim['max_mass_kg']} kg robot mass limit ({lim['mass_rule']})",
        ),
        "drive": {
            "type": "swerve",
            "topSpeed": _qty(top_speed_mps, "m/s", "Seeded swerve loaded cruise speed"),
            "accel": _qty(accel_mps2, "m/s2", "Seeded swerve acceleration"),
            "rotation": _qty(280.0, "deg/s", "Seeded yaw rate"),
        },
        "inputs": [
            {
                "id": "in",
                "face": "front",
                "pieces": [lim["piece_key"]],
                "width": _qty(0.55, "m", "Seeded front intake aperture"),
                "extension": _qty(0.16, "m", "Seeded intake deployment reach"),
                "headingTolerance": _qty(40.0, "deg", "Seeded acquisition heading tolerance"),
                "secondsPerPiece": _qty(0.30, "s", "Seeded intake acquisition cadence"),
                "requiresStop": False,
                "acquireHeight": _rng(0.0, max(0.25, lim["piece_size_m"] + 0.08), "m", "Floor pickup height band"),
            }
        ],
        "storage": {
            "capacity": {lim["piece_key"]: _qty(float(capacity), "pieces", lim["cap_basis"])},
            "transferTime": _qty(0.15, "s", "Seeded internal transfer latency"),
        },
        "outputs": [out_port],
        "concurrency": {"intakeWhileScoring": False},
    }
    if endgame:
        doc["endgame"] = {
            "climbTime": _qty(2.5, "s", "Seeded endgame climb/latch duration"),
            "reachHeight": _qty(min(0.75, max_h_m), "m", "Seeded endgame reach height"),
        }
    return doc


def _role_policy(label: str, behaviors: list[dict[str, Any]], areas: dict[str, dict[str, Any]] | None = None, retrieval: str = "nearest") -> dict[str, Any]:
    pol: dict[str, Any] = {
        "format": 1,
        "label": label,
        "arbiter": {"decision_interval_s": 0.25, "commitment_s": 0.45, "confirm_s": 1.2, "recovery_s": 1.0, "cooldown_s": 1.5},
        "behaviors": behaviors,
    }
    if areas:
        pol["stock_selector"] = {"module": retrieval, "areas": areas}
    return pol


def seed_cast_from_answers(answers_doc: dict[str, Any], native_areas: list[str] | None = None, field: Any = None) -> dict[str, dict[str, Any]]:
    """Generate starter concept@1 bots, modular behaviors, and concept-alliance@1 trios from ``answers``."""
    lim = _extract_limits(answers_doc, field=field)
    areas = list(native_areas or ())
    if not areas and field is not None:
        from game_model.geometry_types import GeometryKind

        seen_a: set[str] = set()
        for it in getattr(field, "items", ()):
            if it.kind != GeometryKind.SHAPE or not it.of.startswith("zone."):
                continue
            if any(tok in it.of for tok in ("outside", "under-", "-line", "-staging")):
                continue
            if it.of not in seen_a:
                seen_a.add(it.of)
                areas.append(it.of)
    if not areas:
        for z in (answers_doc.get("field") or {}).get("zones") or ():
            term = z.get("term")
            if isinstance(term, str) and term.strip():
                areas.append(f"zone.{_slug(term)}")
    if not areas:
        areas = ["zone.primary"]

    area_map_even = {a: {"priority": 2.0, "max_route_m": 28.0} for a in areas}
    area_map_primary = {a: {"priority": 3.0 if idx == 0 else 1.0, "max_route_m": 28.0} for idx, a in enumerate(areas)}
    area_map_secondary = {a: {"priority": 3.0 if idx == len(areas) - 1 else 1.0, "max_route_m": 28.0} for idx, a in enumerate(areas)}
    batch_min = max(1, round(0.65 * lim["cycler_cap"]))
    primary_ranged = bool(lim.get("primary_ranged", True))

    strong_bot = _make_concept(
        "strong-cycler", "Strong Championship Cycler (Seeded Reference)",
        "High-tempo swerve cycler seeded from native season limits for strong-partner versatility sweeps.",
        lim, mass_frac=(0.86, 0.96), top_speed_mps=5.1, accel_mps2=5.2,
        capacity=lim["cycler_cap"], ranged=primary_ranged, turret=primary_ranged, fires_while_moving=primary_ranged, endgame=True,
        out_cadence_s=0.18 if primary_ranged else 0.35, out_success=0.96,
    )
    sec_key = lim.get("secondary_piece_key")
    if sec_key:
        strong_bot["storage"]["capacity"][sec_key] = _qty(1.0, "pieces", "Seeded secondary piece capacity")
        strong_bot["inputs"].append({
            "id": "in-secondary", "face": "back", "pieces": [sec_key],
            "width": _qty(0.45, "m", "Seeded secondary intake aperture"),
            "extension": _qty(0.14, "m", "Seeded secondary intake reach"),
            "headingTolerance": _qty(35.0, "deg", "Seeded secondary acquisition tolerance"),
            "secondsPerPiece": _qty(0.45, "s", "Seeded secondary acquisition cadence"),
            "requiresStop": False,
            "acquireHeight": _rng(0.0, 1.45, "m", "Floor and elevated secondary pickup band"),
        })
        strong_bot["outputs"].append({
            "id": "out-secondary", "face": "back", "kind": "place", "pieces": [sec_key],
            "secondsPerPiece": _qty(0.55, "s", "Seeded secondary placement cadence"),
            "requiresStop": True, "successFraction": _qty(0.94, "1", "Seeded secondary accuracy"),
            "place": {
                "standOff": _rng(0.05, 0.30, "m", "Seeded secondary standoff"),
                "headingTolerance": _qty(18.0, "deg", "Seeded secondary heading tolerance"),
                "releaseHeight": _rng(0.20, round(min(lim["max_height_m"], 2.1), 3), "m", "Seeded secondary release band"),
                "liftRate": _qty(1.4, "m/s", "Seeded secondary lift speed"),
            },
        })

    files: dict[str, dict[str, Any]] = {
        "bots/kit-workhorse.json": _make_concept(
            "kit-workhorse", "Kit Workhorse (Seeded Baseline)",
            "Conservative baseline robot seeded from native season limits and target mode.",
            lim, mass_frac=(0.75, 0.84), top_speed_mps=3.6, accel_mps2=3.6,
            capacity=lim["kit_cap"], ranged=primary_ranged, turret=False, fires_while_moving=False, endgame=False,
            out_cadence_s=0.45 if primary_ranged else 0.70, out_success=0.82,
        ),
        "bots/median-cycler.json": _make_concept(
            "median-cycler", "Median Regional Cycler (Seeded Reference)",
            "Mid-pack multi-piece swerve cycler seeded from native season limits and piece volume.",
            lim, mass_frac=(0.82, 0.92), top_speed_mps=4.4, accel_mps2=4.5,
            capacity=lim["cycler_cap"], ranged=primary_ranged, turret=primary_ranged, fires_while_moving=primary_ranged, endgame=True,
        ),
        "bots/strong-cycler.json": strong_bot,
        "behaviors/independent-cycler.json": _role_policy(
            "Independent Cycler",
            [
                {"module": "score_target", "priority": 3.0, "params": {"min_batch": batch_min, "when_closed": "stage"}},
                {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": lim["cycler_cap"]}},
            ],
            area_map_even,
        ),
        "behaviors/primary-lane-cycler.json": _role_policy(
            "Primary-Lane Cycler",
            [
                {"module": "score_target", "priority": 3.0, "params": {"min_batch": batch_min, "when_closed": "stage"}},
                {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": lim["cycler_cap"]}},
            ],
            area_map_primary, "area-weighted",
        ),
        "behaviors/secondary-lane-cycler.json": _role_policy(
            "Secondary-Lane Cycler",
            [
                {"module": "score_target", "priority": 3.0, "params": {"min_batch": batch_min, "when_closed": "defer"}},
                {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": lim["cycler_cap"]}},
            ],
            area_map_secondary, "area-weighted",
        ),
        "behaviors/ferry-feeder.json": _role_policy(
            "Ferry Feeder",
            [
                {"module": "ferry_stock", "priority": 3.5, "params": {"min_batch": 1, "only_when_window_closed": False}},
                {"module": "score_target", "priority": 2.5, "params": {"min_batch": 1, "when_closed": "defer"}},
                {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": lim["cycler_cap"]}},
            ],
            area_map_even,
        ),
        "behaviors/corridor-warden.json": _role_policy(
            "Corridor Warden",
            [{"module": "corridor_warden", "priority": 4.0, "when": {"phases": ["DRIVER_OPERATED"]}, "params": {"standoff_m": 0.35, "ally_yield_radius_m": 1.4}}],
        ),
        "behaviors/pin-defender.json": _role_policy(
            "Pin and Release Defender",
            [{"module": "pin_and_release", "priority": 4.0, "when": {"phases": ["DRIVER_OPERATED"]}, "params": {"pin_margin_frac": 0.78, "reset_s": 1.25}}],
        ),
        "behaviors/source-denier.json": _role_policy(
            "Source Denier",
            [{"module": "source_denier", "priority": 4.0, "when": {"phases": ["DRIVER_OPERATED"]}, "params": {"engage_radius_m": 3.5}}],
        ),
    }

    n = lim["robots_per_alliance"]

    def _alliance(aid: str, name: str, basis: str, specs: list[tuple[str, str, str]]) -> dict[str, Any]:
        members = []
        for idx in range(n):
            bot_f, beh_f, drv = specs[min(idx, len(specs) - 1)]
            members.append({"slot": idx + 1, "bot": f"../bots/{bot_f}", "behavior": f"../behaviors/{beh_f}", "driver": drv})
        return {
            "schema": "agent-frc/concept-alliance@1",
            "id": aid,
            "name": name,
            "authors": ["Seeded Baseline"],
            "basis": basis,
            "members": members,
        }

    files["alliances/baseline-cyclers.json"] = _alliance(
        "baseline-cyclers", "Baseline Independent Cyclers",
        "Symmetric control alliance where every robot runs the same independent scoring cycle.",
        [("median-cycler.json", "independent-cycler.json", "veteran")],
    )
    files["alliances/split-lane-offense.json"] = _alliance(
        "split-lane-offense", "Split-Lane Offense",
        "Divides collection areas between partners to test whether lane separation reduces double-commits and waits.",
        [
            ("median-cycler.json", "primary-lane-cycler.json", "veteran"),
            ("median-cycler.json", "secondary-lane-cycler.json", "veteran"),
            ("median-cycler.json", "independent-cycler.json", "veteran"),
        ],
    )
    files["alliances/feeder-synergy.json"] = _alliance(
        "feeder-synergy", "Scorer + Ferry Feeder",
        "Assigns one partner to ferry stock toward the scoring side while the remaining slot(s) cycle rapidly.",
        [
            ("median-cycler.json", "independent-cycler.json", "veteran"),
            ("median-cycler.json", "ferry-feeder.json", "veteran"),
            ("median-cycler.json", "independent-cycler.json", "veteran"),
        ],
    )
    files["alliances/choke-control.json"] = _alliance(
        "choke-control", "Scorer + Corridor Warden",
        "Dedicates one slot to anchoring the primary narrow passage against opponent transit.",
        [
            ("median-cycler.json", "independent-cycler.json", "veteran"),
            ("kit-workhorse.json", "corridor-warden.json", "veteran"),
            ("median-cycler.json", "independent-cycler.json", "veteran"),
        ],
    )
    files["alliances/pin-pressure.json"] = _alliance(
        "pin-pressure", "Scorer + Pin-and-Release Defender",
        "Dedicates one slot to legal pin-clock pressure cycling against opposing scorers.",
        [
            ("median-cycler.json", "independent-cycler.json", "veteran"),
            ("kit-workhorse.json", "pin-defender.json", "veteran"),
            ("median-cycler.json", "independent-cycler.json", "veteran"),
        ],
    )

    def _partner_ecosystem(pid: str, name: str, basis: str, specs: list[tuple[str, str, str]]) -> dict[str, Any]:
        slots: dict[str, Any] = {}
        for idx in range(1, n):
            bot_f, beh_f, drv = specs[min(idx - 1, len(specs) - 1)]
            slots[f"B{idx + 1}"] = {
                "bot": f"../bots/{bot_f}",
                "behavior": f"../behaviors/{beh_f}",
                "driver": drv,
            }
        return {
            "schema": "agent-frc/concept-ecosystem@1",
            "id": pid,
            "name": name,
            "basis": basis,
            "slots": slots,
        }

    files["partners/weak.json"] = _partner_ecosystem(
        "weak", "Weak Partners (Kit + Rookie)",
        "Two conservative kit-workhorse partners with rookie drivers.",
        [("kit-workhorse.json", "independent-cycler.json", "rookie")],
    )
    files["partners/mid.json"] = _partner_ecosystem(
        "mid", "Mid Partners (Regional Cyclers + Veteran)",
        "Two median regional cyclers with veteran drivers.",
        [("median-cycler.json", "independent-cycler.json", "veteran")],
    )
    files["partners/strong.json"] = _partner_ecosystem(
        "strong", "Strong Partners (Championship Cyclers + Elite)",
        "Two high-tempo championship cyclers with elite drivers.",
        [("strong-cycler.json", "independent-cycler.json", "elite")],
    )
    files["partners/mixed.json"] = _partner_ecosystem(
        "mixed", "Mixed Partners (One Strong + One Weak)",
        "One strong championship cycler (elite) paired with one kit workhorse (rookie).",
        [
            ("strong-cycler.json", "independent-cycler.json", "elite"),
            ("kit-workhorse.json", "independent-cycler.json", "rookie"),
        ],
    )
    files["partners/ferry.json"] = _partner_ecosystem(
        "ferry", "Ferry + Mid Partners",
        "One ferry feeder paired with one median regional scorer (veteran).",
        [
            ("median-cycler.json", "ferry-feeder.json", "veteran"),
            ("median-cycler.json", "independent-cycler.json", "veteran"),
        ],
    )
    files["partners/same-role.json"] = {
        "schema": "agent-frc/concept-ecosystem@1",
        "id": "same-role",
        "name": "Same-Role Overlap Partners",
        "basis": "Fills non-focal partner slots on the focal alliance with the focal candidate's own concept and behavior.",
        "sameAsFocal": True,
        "driver": "veteran",
        "slots": {},
    }
    return files


ALLIANCES_README = """# Kickoff Alliance Folder (`agent-frc/concept-alliance@1`)

Drop any `*.json` file with `"schema": "agent-frc/concept-alliance@1"` into this folder to include it
in the round-robin empirical meta matrix and Kickoff Student-Pod Alliance Tournament:

```sh
npm run meta:discover -- --scenario <scenario.json> --alliances-dir <this-folder> --text
```

Student pods of 3 can copy `baseline-cyclers.json` to `pod-<name>.json`, edit their `"authors"`,
point each `"slot"` at shared or custom `bots/`, `behaviors/`, `custom_behaviors/`, and `drivers/`,
and commit their file without conflicting with other pods.
"""


def build_starter_scenario_and_graph(
    season_arg: str,
    season: Any,
    field: Any,
    answers_doc: dict[str, Any],
    areas: list[str],
) -> dict[str, Any]:
    """Generate a season-neutral starter corridor-graph.json and scenario.json from native geometry."""
    from game_model.field import EventKind
    from game_model.geometry_types import GeometryKind
    from game_model.referee import passage_stage_roles
    from game_model.vocab import Alliance
    from frc_design_kernel.trials.concept_geometry import (
        extract_polygon_obstacles,
        push_out_of_polygons_and_boundary,
    )

    boundary = list(getattr(field, "boundary", ()))
    if len(boundary) >= 3:
        bxs = [float(p[0]) for p in boundary]
        bys = [float(p[1]) for p in boundary]
        min_x, max_x = min(bxs), max(bxs)
        min_y, max_y = min(bys), max(bys)
    else:
        min_x, max_x, min_y, max_y = -8.0, 8.0, -4.0, 4.0
    cx, cy = 0.5 * (min_x + max_x), 0.5 * (min_y + max_y)
    hx, hy = max(1.0, 0.5 * (max_x - min_x)), max(1.0, 0.5 * (max_y - min_y))
    polygons = extract_polygon_obstacles(field)

    def _safe_xy(xy: tuple[float, float]) -> list[float]:
        pos, _ = push_out_of_polygons_and_boundary(xy, 0.52, 0.05, 0.70, polygons, boundary)
        return [round(float(pos[0]), 3), round(float(pos[1]), 3)]

    raw_nodes = [
        ("blue_home", (cx - 0.62 * hx, cy)),
        ("blue_top", (cx - 0.55 * hx, cy + 0.55 * hy)),
        ("blue_bot", (cx - 0.55 * hx, cy - 0.55 * hy)),
        ("mid_top", (cx, cy + 0.58 * hy)),
        ("mid_center", (cx, cy)),
        ("mid_bot", (cx, cy - 0.58 * hy)),
        ("red_top", (cx + 0.55 * hx, cy + 0.55 * hy)),
        ("red_home", (cx + 0.62 * hx, cy)),
        ("red_bot", (cx + 0.55 * hx, cy - 0.55 * hy)),
    ]
    nodes = []
    for nid, pt in raw_nodes:
        xy = _safe_xy(pt)
        nodes.append({"id": nid, "x_m": xy[0], "y_m": xy[1]})
    edges = [
        {"from": "blue_home", "to": "blue_top"},
        {"from": "blue_home", "to": "blue_bot"},
        {"from": "blue_home", "to": "mid_center"},
        {"from": "blue_top", "to": "mid_top"},
        {"from": "blue_bot", "to": "mid_bot"},
        {"from": "mid_top", "to": "mid_center"},
        {"from": "mid_center", "to": "mid_bot"},
        {"from": "mid_top", "to": "red_top"},
        {"from": "mid_bot", "to": "red_bot"},
        {"from": "mid_center", "to": "red_home"},
        {"from": "red_top", "to": "red_home"},
        {"from": "red_bot", "to": "red_home"},
    ]
    corridor_graph = {"nodes": nodes, "edges": edges, "ceiling_zones": []}

    # Discover openings and pair passage entries with matching detectors via passage_stage_roles.
    items = list(getattr(field, "items", ()))
    openings_by_al: dict[str, list[dict[str, Any]]] = {"BLUE": [], "RED": []}
    detectors_by_asm: dict[tuple[str, str, int], str] = {}
    for it in items:
        if not isinstance(it.alliance, Alliance):
            continue
        side = it.alliance.name.lower()
        key = f"{it.of} {side} {it.copy}"
        try:
            info = passage_stage_roles(season, key, geometry=field)
        except Exception:
            continue
        for st in info.get("stages") or ():
            if st["role"] == "DETECTOR":
                detectors_by_asm.setdefault((st["assembly"], it.alliance.name, it.copy), key)

    for it in items:
        if it.kind != GeometryKind.OPENING or not isinstance(it.alliance, Alliance):
            continue
        al = it.alliance.name
        side = al.lower()
        key = f"{it.of} {side} {it.copy}"
        pts = list(getattr(it, "outline", ())) or [pt for pc in getattr(it, "pieces", ()) for pt in getattr(pc, "plan", ())]
        if pts and len(pts[0]) >= 3:
            ox = sum(float(p[0]) for p in pts) / len(pts)
            oy = sum(float(p[1]) for p in pts) / len(pts)
            oz = sum(float(p[2]) for p in pts) / len(pts)
        elif getattr(it, "center", None) is not None:
            ox, oy, oz = (float(c) for c in it.center)
        else:
            ox, oy, oz = (cx - 0.65 * hx if al == "BLUE" else cx + 0.65 * hx), cy, 1.5
        sensor_key = None
        try:
            info = passage_stage_roles(season, key, geometry=field)
            for st in info.get("stages") or ():
                if st["role"] == "ENTRY":
                    sensor_key = detectors_by_asm.get((st["assembly"], al, it.copy))
                    if sensor_key:
                        break
        except Exception:
            pass
        inward_dx = 1.8 if ox < cx else -1.8
        shoot_xy = _safe_xy((ox + inward_dx, oy))
        entry_dict: dict[str, Any] = {
            "openingKey": key,
            "centerXYZ": [round(ox, 3), round(oy, 3), round(max(0.3, oz), 3)],
            "shootXY": shoot_xy,
        }
        if sensor_key:
            entry_dict["sensorKey"] = sensor_key
        openings_by_al[al].append(entry_dict)

    scoring_targets: dict[str, Any] = {}
    endgame_targets: dict[str, Any] = {}
    for al in ("BLUE", "RED"):
        if len(openings_by_al[al]) == 1:
            scoring_targets[al] = openings_by_al[al][0]
        elif len(openings_by_al[al]) > 1:
            scoring_targets[al] = openings_by_al[al]
        else:
            # Placement-season fallback: discover interior alliance-owned elevated structures.
            place_tgts = []
            for it in items:
                if it.kind != GeometryKind.SHAPE or not isinstance(it.alliance, Alliance) or it.alliance.name != al:
                    continue
                if any(tok in it.of for tok in ("wall", "station", "perimeter", "guardrail", "carpet", "tape", "zone.")):
                    continue
                pcs = [pc for pc in getattr(it, "pieces", ()) if float(pc.band[1]) >= 0.75]
                if not pcs:
                    continue
                pts = [pt for pc in pcs for pt in pc.plan]
                ox = sum(float(p[0]) for p in pts) / len(pts)
                oy = sum(float(p[1]) for p in pts) / len(pts)
                oz = min(1.35, max(float(pc.band[1]) for pc in pcs))
                inward_dx = 1.4 if ox < cx else -1.4
                place_tgts.append({
                    "mode": "place",
                    "supportKey": f"{it.of} {al.lower()} {it.copy}",
                    "centerXYZ": [round(ox, 3), round(oy, 3), round(oz, 3)],
                    "shootXY": _safe_xy((ox + inward_dx, oy)),
                    "afterScore": "rest",
                })
            if len(place_tgts) == 1:
                scoring_targets[al] = place_tgts[0]
            elif len(place_tgts) > 1:
                scoring_targets[al] = place_tgts[:6]

        eg_list = []
        for it in items:
            if not isinstance(it.alliance, Alliance) or it.alliance.name != al:
                continue
            if not any(tok in it.of for tok in ("chain", "rung", "cage", "climb")):
                continue
            pcs = list(getattr(it, "pieces", ())) or (list(it.configurations[0].pieces) if getattr(it, "configurations", ()) else [])
            if not pcs:
                continue
            pts = [pt for pc in pcs for pt in pc.plan]
            ex = sum(float(p[0]) for p in pts) / len(pts)
            ey = sum(float(p[1]) for p in pts) / len(pts)
            ez = max(0.6, max(float(pc.band[1]) for pc in pcs))
            eg_list.append({
                "key": f"{it.of} {al.lower()} {it.copy}",
                "approachXY": _safe_xy((ex, ey)),
                "targetXYZ": [round(ex, 3), round(ey, 3), round(ez, 3)],
                "endsXYZ": [[round(ex, 3), round(ey - 0.35, 3), round(ez, 3)], [round(ex, 3), round(ey + 0.35, 3), round(ez, 3)]],
            })
        if eg_list:
            endgame_targets[al] = eg_list[:3]

    robots_per = max(1, int(round(_si((answers_doc.get("clock") or {}).get("robots_per_alliance"), 3.0) or 3.0)))
    robots: list[dict[str, Any]] = []
    for al in ("BLUE", "RED"):
        start_zone_pts = [
            pt for it in items
            if it.kind == GeometryKind.SHAPE and isinstance(it.alliance, Alliance) and it.alliance.name == al
            and it.of.startswith("zone.robot-starting-")
            for pc in getattr(it, "pieces", ()) for pt in pc.plan
        ]
        if start_zone_pts:
            sxs = [float(p[0]) for p in start_zone_pts]
            sys_ = [float(p[1]) for p in start_zone_pts]
            base_x = 0.5 * (min(sxs) + max(sxs))
            y_lo, y_hi = min(sys_) + 0.55, max(sys_) - 0.55
        else:
            base_x = cx - 0.62 * hx if al == "BLUE" else cx + 0.62 * hx
            y_lo, y_hi = cy - hy * 0.55, cy + hy * 0.55
        yaw = 0.0 if al == "BLUE" else 3.1416
        for slot in range(1, robots_per + 1):
            frac = (slot / (robots_per + 1)) if robots_per > 1 else 0.5
            sy = y_lo + frac * max(0.1, y_hi - y_lo)
            robots.append({
                "id": f"{al[0]}{slot}",
                "alliance": al,
                "slot": slot,
                "bot": "bots/median-cycler.json",
                "behavior": "behaviors/independent-cycler.json",
                "driver": "veteran",
                "startXY": _safe_xy((base_x, sy)),
                "startYawRad": yaw,
            })

    event_kinds = list(season.of_type(EventKind))
    physical_events = [event_kinds[0].id] if event_kinds else []

    scenario: dict[str, Any] = {
        "id": f"starter-{_slug(season_arg, 'season')}",
        "title": f"Starter Scenario ({season_arg})",
        "scope": "starter-seeded-cast",
        "season": season_arg,
        "corridorGraph": "corridor-graph.json",
        "nativeAreas": areas,
        "robots": robots,
        "stock": "season",
        "staffedSupplies": "season",
        "preload": "season",
        "scoringTargets": scoring_targets,
    }
    if endgame_targets:
        scenario["endgameTargets"] = endgame_targets
    if physical_events:
        scenario["physicalEvents"] = physical_events
    return {"corridor-graph.json": corridor_graph, "scenario.json": scenario}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="kickoff-seed-cast", description="Seed calibrated starter concept@1 bots, behaviors, alliances and starter scenario from native game_model answers.")
    parser.add_argument("--season", required=True, help="Installed season name, snapshot.json, season.py, or 'example'")
    parser.add_argument("--out-dir", required=True, type=Path, help="Output directory for bots/, behaviors/, alliances/, and starter scenario")
    parser.add_argument("--area", action="append", default=[], dest="areas", help="Explicit native area key(s) for stock_selector")
    args = parser.parse_args(argv)

    from game_model.answers import answers
    from game_model.cli import INSTALLED, load
    from game_model.geometry import season_geometry

    p = Path(args.season)
    season = load(args.season) if (args.season == "example" or p.exists()) else load(f"{INSTALLED}{args.season}")
    answers_doc = answers(season)
    field = season_geometry(season)
    resolved_areas = list(args.areas) if args.areas else [
        f"zone.{_slug(z['term'])}"
        for z in ((answers_doc.get("field") or {}).get("zones") or ())
        if isinstance(z.get("term"), str) and z["term"].strip()
    ]
    files = seed_cast_from_answers(answers_doc, resolved_areas or None, field=field)
    if field is not None and not p.exists() and args.season != "example":
        files.update(build_starter_scenario_and_graph(args.season, season, field, answers_doc, resolved_areas))
    for rel, payload in files.items():
        dst = args.out_dir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8", newline="\n")
    readme = args.out_dir / "alliances" / "README.md"
    readme.parent.mkdir(parents=True, exist_ok=True)
    readme.write_text(ALLIANCES_README, encoding="utf-8", newline="\n")
    print(json.dumps({"outDir": str(args.out_dir), "filesWritten": sorted([*files.keys(), "alliances/README.md"])}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
