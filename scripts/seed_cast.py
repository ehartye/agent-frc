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
        is_front_op = bool(lim.get("primary_front_opening", False))
        ranged_cfg: dict[str, Any] = {
            "releaseHeight": _qty(min(0.55, stowed_m), "m", "Seeded release height within stowed envelope"),
            "launchSpeed": _rng(4.5 if is_front_op else 5.0, 12.5 if is_front_op else 10.5, "m/s", "Seeded mid-range launch envelope"),
            "elevation": _rng(28.0 if is_front_op else 45.0, 65.0 if is_front_op else 72.0, "deg", "Seeded launch elevation band"),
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
            "groundClearance": _qty(
                float(lim.get("ground_clearance_m", 0.05)),
                "m",
                lim.get("ground_clearance_basis", "Seeded standard carpet clearance"),
            ),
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


def _extract_floor_area_keys(field: Any, answers_doc: dict[str, Any]) -> list[str]:
    """Return copy-qualified floor zone keys when field geometry is available, else slugified zone names."""
    areas: list[str] = []
    if field is not None:
        from game_model.geometry_types import GeometryKind
        from game_model.vocab import Alliance
        from frc_design_kernel.trials.concept_geometry import _overlapping_rule_zone_ids

        skip_rule_zones = _overlapping_rule_zone_ids(field)
        seen_a: set[str] = set()
        field_wide: list[str] = []
        for it in getattr(field, "items", ()):
            if it.kind != GeometryKind.SHAPE or not it.of.startswith("zone.") or it.of in skip_rule_zones:
                continue
            if any(tok in it.of for tok in ("outside", "under-", "-line", "-staging")):
                continue
            side = it.alliance.name.lower() if isinstance(it.alliance, Alliance) else "none"
            key = f"{it.of} {side} {it.copy}"
            if key in seen_a:
                continue
            seen_a.add(key)
            if it.of in ("zone.field", "zone.field-space"):
                field_wide.append(key)
            else:
                areas.append(key)
        areas.extend(field_wide)
    if not areas:
        for z in (answers_doc.get("field") or {}).get("zones") or ():
            term = z.get("term")
            if isinstance(term, str) and term.strip():
                areas.append(f"zone.{_slug(term)}")
    if not areas:
        areas = ["zone.primary"]
    return areas


def _is_primary_front_opening(field: Any, answers_doc: dict[str, Any], season: Any = None) -> bool:
    if field is None:
        return False
    from math import sqrt
    from game_model.geometry_types import GeometryKind

    award_pts = _collect_award_target_points(season, answers_doc) if season is not None else {}
    person_through: set[str] = set()
    if season is not None and hasattr(season, "of_type"):
        from game_model.pieces import Route
        from game_model.scoring import unwrap
        from game_model.vocab import ThingKind

        for rt in season.of_type(Route):
            mover = rt.moved_by
            is_person = mover.kind is ThingKind.PERSON or (
                mover.kind is ThingKind.GROUPING
                and any(getattr(m, "kind", None) is ThingKind.PERSON for m in getattr(mover, "members", ()))
            )
            if is_person:
                for thr in rt.through:
                    person_through.add(unwrap(thr).id)
    scoring_ops = []
    for it in getattr(field, "items", ()):
        if it.kind != GeometryKind.OPENING or not getattr(it, "through", None):
            continue
        if award_pts and it.of not in award_pts:
            continue
        if not award_pts and it.of in person_through:
            continue
        scoring_ops.append(it)
    if not scoring_ops:
        return False
    for it in scoring_ops:
        tx, ty, tz = float(it.through[0]), float(it.through[1]), float(it.through[2])
        tn = sqrt(tx * tx + ty * ty + tz * tz) or 1.0
        if (tz / tn) < -0.5:
            return False
    return True


def seed_cast_from_answers(
    answers_doc: dict[str, Any],
    native_areas: list[str] | None = None,
    field: Any = None,
    season: Any = None,
) -> dict[str, dict[str, Any]]:
    """Generate starter concept@1 bots, modular behaviors, and concept-alliance@1 trios from ``answers``."""
    lim = _extract_limits(answers_doc, field=field)
    if _is_primary_front_opening(field, answers_doc, season=season):
        lim["primary_front_opening"] = True
    areas = list(native_areas) if native_areas else _extract_floor_area_keys(field, answers_doc)

    area_map_even = {a: {"priority": 2.0, "max_route_m": 28.0} for a in areas}
    area_map_primary = {a: {"priority": 3.0 if idx == 0 else 1.0, "max_route_m": 28.0} for idx, a in enumerate(areas)}
    area_map_secondary = {a: {"priority": 3.0 if idx == len(areas) - 1 else 1.0, "max_route_m": 28.0} for idx, a in enumerate(areas)}
    batch_min = max(1, round(0.65 * lim["cycler_cap"]))
    kit_batch_min = max(1, round(0.65 * lim["kit_cap"]))
    primary_ranged = bool(lim.get("primary_ranged", True))
    if field is not None and "ground_clearance_m" not in lim:
        try:
            from frc_design_kernel.trials.concept_season_env import extract_traversable_ramps
            if any(r.height_m >= 0.10 for r in extract_traversable_ramps(field)):
                lim = {**lim, "ground_clearance_m": 0.063, "ground_clearance_basis": "Seeded bumper-zone high clearance for traversable interior ramps"}
        except Exception:
            pass
    endgame_mod = {"module": "endgame_climb", "priority": 4.0, "params": {"start_remaining_s": 16.0, "expected_points": 10.0, "cycle_points": 2.0}}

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
                endgame_mod,
                {"module": "score_target", "priority": 3.0, "params": {"min_batch": batch_min, "when_closed": "defer", "stage_lead_s": 2.5}},
                {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": lim["cycler_cap"]}},
                {"module": "ferry_stock", "priority": 1.8, "params": {"min_batch": 1, "only_when_window_closed": True, "min_next_window_s": 7.5}},
                {"module": "defend_zone", "priority": 1.2, "when": {"phases": ["DRIVER_OPERATED"], "window_open": False}, "params": {"pin_margin_frac": 0.78}},
            ],
            area_map_even,
        ),
        "behaviors/kit-cycler.json": _role_policy(
            "Kit Cycler (No Climber)",
            [
                {"module": "score_target", "priority": 3.0, "params": {"min_batch": kit_batch_min, "when_closed": "defer", "stage_lead_s": 2.5}},
                {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": lim["kit_cap"]}},
                {"module": "ferry_stock", "priority": 1.8, "params": {"min_batch": 1, "only_when_window_closed": True, "min_next_window_s": 7.5}},
                {"module": "defend_zone", "priority": 1.2, "when": {"phases": ["DRIVER_OPERATED"], "window_open": False}, "params": {"pin_margin_frac": 0.78}},
            ],
            area_map_even,
        ),
        "behaviors/primary-lane-cycler.json": _role_policy(
            "Primary-Lane Cycler",
            [
                endgame_mod,
                {"module": "score_target", "priority": 3.0, "params": {"min_batch": batch_min, "when_closed": "defer", "stage_lead_s": 2.5}},
                {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": lim["cycler_cap"]}},
                {"module": "ferry_stock", "priority": 1.8, "params": {"min_batch": 1, "only_when_window_closed": True, "min_next_window_s": 7.5}},
                {"module": "defend_zone", "priority": 1.2, "when": {"phases": ["DRIVER_OPERATED"], "window_open": False}, "params": {"pin_margin_frac": 0.78}},
            ],
            area_map_primary, "area-weighted",
        ),
        "behaviors/secondary-lane-cycler.json": _role_policy(
            "Secondary-Lane Cycler",
            [
                endgame_mod,
                {"module": "score_target", "priority": 3.0, "params": {"min_batch": batch_min, "when_closed": "defer", "stage_lead_s": 2.5}},
                {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": lim["cycler_cap"]}},
                {"module": "ferry_stock", "priority": 1.8, "params": {"min_batch": 1, "only_when_window_closed": True, "min_next_window_s": 7.5}},
                {"module": "defend_zone", "priority": 1.2, "when": {"phases": ["DRIVER_OPERATED"], "window_open": False}, "params": {"pin_margin_frac": 0.78}},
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
        [("kit-workhorse.json", "kit-cycler.json", "rookie")],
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
            ("kit-workhorse.json", "kit-cycler.json", "rookie"),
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


def _collect_award_target_points(season: Any, answers_doc: dict[str, Any]) -> dict[str, float]:
    """Map native ``thing.*`` scoring target IDs to their maximum award point value."""
    from game_model import Award
    from game_model.scoring import unwrap

    pts: dict[str, float] = {}

    def _rec(tid: str, val: float) -> None:
        if isinstance(tid, str) and tid.startswith("thing."):
            pts[tid] = max(pts.get(tid, 0.0), max(0.5, float(val)))

    for award in (answers_doc.get("scoring") or {}).get("awards") or ():
        val = float(_si(award.get("value"), 1.0) or 1.0)
        passage = award.get("passage") or {}
        if isinstance(passage, dict):
            entry = passage.get("entry") or {}
            for r in ((entry.get("trace") or {}).get("rows") or ()):
                _rec(str(r), val)
        for tgt in award.get("targets") or ():
            if isinstance(tgt, dict):
                for r in ((tgt.get("trace") or {}).get("rows") or ()):
                    _rec(str(r), val)
        for r in ((award.get("trace") or {}).get("rows") or ()):
            _rec(str(r), val)

    def _walk_cond(obj: Any, val: float) -> None:
        if obj is None:
            return
        for attr in ("thing", "other", "zone", "target", "entry", "detector"):
            t = getattr(obj, attr, None)
            if t is not None:
                u = unwrap(t)
                tid = getattr(u, "id", "")
                if tid:
                    _rec(tid, val)
        for attr in ("things", "zones", "conditions", "cases", "of", "members", "any_of", "all_of"):
            sub = getattr(obj, attr, None)
            if isinstance(sub, (list, tuple, set)):
                for item in sub:
                    u = unwrap(item)
                    tid = getattr(u, "id", "")
                    if tid:
                        _rec(tid, val)
                    _walk_cond(item, val)

    for aw in season.of_type(Award):
        val = float(aw.value.si) if hasattr(getattr(aw, "value", None), "si") else 1.0
        ach = unwrap(aw.achievement)
        _walk_cond(getattr(ach, "test", None), val)
    return pts


def _item_center_xyz(it: Any) -> tuple[float, float, float] | None:
    from math import isfinite

    pts = list(getattr(it, "outline", ()))
    if pts and len(pts[0]) >= 3:
        xs = [float(p[0]) for p in pts if isfinite(float(p[0]))]
        ys = [float(p[1]) for p in pts if isfinite(float(p[1]))]
        zs = [float(p[2]) for p in pts if isfinite(float(p[2]))]
        if xs and ys and zs:
            return (sum(xs) / len(xs), sum(ys) / len(ys), sum(zs) / len(zs))
    if getattr(it, "center", None) is not None and len(it.center) >= 3:
        vals = [float(c) for c in it.center[:3]]
        if all(isfinite(v) for v in vals):
            return (vals[0], vals[1], vals[2])
    if getattr(it, "at", None) is not None and len(it.at) >= 2:
        ax, ay = float(it.at[0]), float(it.at[1])
        az = float(it.at[2]) if len(it.at) >= 3 and isfinite(float(it.at[2])) else 1.0
        if isfinite(ax) and isfinite(ay):
            return (ax, ay, az)
    if getattr(it, "ends", None) and len(it.ends) >= 2:
        p0, p1 = it.ends[0], it.ends[1]
        if len(p0) >= 3 and len(p1) >= 3:
            vals = [0.5 * (float(p0[k]) + float(p1[k])) for k in range(3)]
            if all(isfinite(v) for v in vals):
                return (vals[0], vals[1], vals[2])
    pcs = list(getattr(it, "pieces", ())) or (list(it.configurations[0].pieces) if getattr(it, "configurations", ()) else [])
    if pcs:
        plan_pts = [pt for pc in pcs for pt in getattr(pc, "plan", ())]
        if plan_pts:
            ox = sum(float(p[0]) for p in plan_pts) / len(plan_pts)
            oy = sum(float(p[1]) for p in plan_pts) / len(plan_pts)
            z_vals = [float(pc.band[1]) for pc in pcs if isfinite(float(pc.band[1]))]
            z0_vals = [float(pc.band[0]) for pc in pcs if isfinite(float(pc.band[0]))]
            oz = max(z_vals) if z_vals else (max(z0_vals) + 0.5 if z0_vals else 1.0)
            return (ox, oy, oz)
    return None


def build_starter_scenario_and_graph(
    season_arg: str,
    season: Any,
    field: Any,
    answers_doc: dict[str, Any],
    areas: list[str],
) -> dict[str, Any]:
    """Generate a season-neutral starter corridor-graph.json and scenario.json from native geometry."""
    from math import hypot, isfinite, pi, radians
    from game_model import Award
    from game_model.field import EventKind, Thing
    from game_model.geometry_types import GeometryKind
    from game_model.referee import passage_stage_roles
    from game_model.scoring import Touches, unwrap
    from game_model.vocab import Actor, Alliance
    from frc_design_kernel.trials.concept_field import (
        PlacementLedger,
        extract_launch_zone_guards,
        launch_zone_allows,
    )
    from frc_design_kernel.trials.concept_geometry import (
        extract_polygon_obstacles,
        extract_season_supplies,
        point_in_polygon,
        push_out_of_polygons_and_boundary,
    )
    from frc_design_kernel.trials.concept_human_transport import (
        intuit_after_score_by_opening,
    )
    from frc_design_kernel.trials.concept_season_env import (
        _hydrate_one_target_opening,
        extract_traversable_ramps,
        ramp_surface_at,
    )
    from frc_design_kernel.trials.concept_spec import (
        OutputPortSpec,
        ScoringTargetSpec,
        solve_ballistic_lead,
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
    ramps = extract_traversable_ramps(field)
    items = list(getattr(field, "items", ()))

    # Determine actual BLUE alliance side (+1.0 if BLUE starts/zones are at +x, else -1.0).
    blue_xs = [
        float(pt[0])
        for it in items
        if it.kind == GeometryKind.SHAPE and it.alliance is Alliance.BLUE
        and (it.of.startswith("zone.robot-starting-") or it.of.startswith("zone.alliance-zone") or it.of.startswith("zone.wing"))
        for pc in getattr(it, "pieces", ()) for pt in pc.plan
    ]
    blue_sign = 1.0 if (blue_xs and (sum(blue_xs) / len(blue_xs)) > cx) else -1.0
    red_sign = -blue_sign
    side_sign = {"BLUE": blue_sign, "RED": red_sign}

    def _safe_xy(xy: tuple[float, float], r: float = 0.52) -> list[float]:
        pos, _ = push_out_of_polygons_and_boundary(xy, r, 0.05, 0.70, polygons, boundary)
        return [round(float(pos[0]), 3), round(float(pos[1]), 3)]

    def _bumper_parts(xy: tuple[float, float]) -> dict[str, dict[str, Any]]:
        x, y = xy
        plan = [[x - 0.42, y - 0.42], [x + 0.42, y - 0.42], [x + 0.42, y + 0.42], [x - 0.42, y + 0.42]]
        return {"ROBOT": {"plan": plan}, "BUMPERS": {"plan": plan}}

    # Build oriented corridor graph with ceiling_zones, low-passage edges, and ramp edges.
    raw_nodes = [
        ("blue_home", (cx + blue_sign * 0.65 * hx, cy), "blue"),
        ("blue_top", (cx + blue_sign * 0.58 * hx, cy + 0.58 * hy), "blue"),
        ("blue_bot", (cx + blue_sign * 0.58 * hx, cy - 0.58 * hy), "blue"),
        ("mid_top", (cx, cy + 0.62 * hy), "neutral"),
        ("mid_center", (cx, cy), "neutral"),
        ("mid_bot", (cx, cy - 0.62 * hy), "neutral"),
        ("red_top", (cx + red_sign * 0.58 * hx, cy + 0.58 * hy), "red"),
        ("red_home", (cx + red_sign * 0.65 * hx, cy), "red"),
        ("red_bot", (cx + red_sign * 0.58 * hx, cy - 0.58 * hy), "red"),
    ]
    nodes: list[dict[str, Any]] = []
    node_xy: dict[str, tuple[float, float]] = {}
    for nid, pt, reg in raw_nodes:
        xy = _safe_xy(pt)
        nodes.append({"id": nid, "x_m": xy[0], "y_m": xy[1], "region": reg})
        node_xy[nid] = (xy[0], xy[1])

    edges: list[dict[str, Any]] = [
        {"from": "blue_home", "to": "blue_top"},
        {"from": "blue_home", "to": "blue_bot"},
        {"from": "blue_top", "to": "mid_top"},
        {"from": "blue_bot", "to": "mid_bot"},
        {"from": "blue_home", "to": "mid_center"},
        {"from": "mid_top", "to": "mid_center"},
        {"from": "mid_center", "to": "mid_bot"},
        {"from": "mid_top", "to": "red_top"},
        {"from": "mid_bot", "to": "red_bot"},
        {"from": "mid_center", "to": "red_home"},
        {"from": "red_top", "to": "red_home"},
        {"from": "red_bot", "to": "red_home"},
    ]

    ceiling_zones: list[dict[str, Any]] = []
    for z_idx, it in enumerate(items):
        if it.kind != GeometryKind.SHAPE or not it.of.startswith("zone.under-"):
            continue
        for p_idx, pc in enumerate(getattr(it, "pieces", ())):
            z1 = float(pc.band[1])
            if not (0.30 <= z1 <= 1.50) or len(pc.plan) < 3:
                continue
            xs = [float(p[0]) for p in pc.plan]
            ys = [float(p[1]) for p in pc.plan]
            x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
            side = it.alliance.name.lower() if isinstance(it.alliance, Alliance) else "shared"
            cz_id = f"{it.of.split('.', 1)[-1]}-{side}-{it.copy}-{p_idx + 1}"
            ceiling_zones.append({
                "id": cz_id,
                "x_min_m": round(x0, 4),
                "x_max_m": round(x1, 4),
                "y_min_m": round(y0, 4),
                "y_max_m": round(y1, 4),
                "max_height_m": round(z1, 4),
            })
            # Add a low-passage transit link across narrow side passages.
            if abs(x1 - x0) <= 2.4 and abs(y1 - y0) <= 2.4:
                my = 0.5 * (y0 + y1)
                a_xy = _safe_xy((x0 - 0.55, my), r=0.45)
                b_xy = _safe_xy((x1 + 0.55, my), r=0.45)
                na, nb = f"pass_{z_idx}_{p_idx}_a", f"pass_{z_idx}_{p_idx}_b"
                nodes.append({"id": na, "x_m": a_xy[0], "y_m": a_xy[1], "region": "passage"})
                nodes.append({"id": nb, "x_m": b_xy[0], "y_m": b_xy[1], "region": "passage"})
                node_xy[na], node_xy[nb] = (a_xy[0], a_xy[1]), (b_xy[0], b_xy[1])
                edges.append({"from": na, "to": nb, "tag": cz_id, "max_height_m": round(z1, 4)})
                for pid_n, pxy in ((na, node_xy[na]), (nb, node_xy[nb])):
                    nearest_base = min(
                        (k for k in node_xy if not k.startswith("pass_") and not k.startswith("ramp_")),
                        key=lambda k: hypot(node_xy[k][0] - pxy[0], node_xy[k][1] - pxy[1]),
                    )
                    edges.append({"from": pid_n, "to": nearest_base})

    for r_idx, ramp in enumerate(ramps):
        xs = [float(p[0]) for p in ramp.plan]
        ys = [float(p[1]) for p in ramp.plan]
        x0, x1, my = min(xs), max(xs), 0.5 * (min(ys) + max(ys))
        a_xy = _safe_xy((x0 - 0.55, my), r=0.45)
        b_xy = _safe_xy((x1 + 0.55, my), r=0.45)
        na, nb = f"ramp_{r_idx}_a", f"ramp_{r_idx}_b"
        nodes.append({"id": na, "x_m": a_xy[0], "y_m": a_xy[1], "region": "ramp"})
        nodes.append({"id": nb, "x_m": b_xy[0], "y_m": b_xy[1], "region": "ramp"})
        node_xy[na], node_xy[nb] = (a_xy[0], a_xy[1]), (b_xy[0], b_xy[1])
        edges.append({
            "from": na, "to": nb, "tag": f"ramp-{r_idx + 1}",
            "grade_deg": round(float(ramp.slope_deg), 2),
            "min_clearance_m": round(float(ramp.min_clearance_m), 4),
        })
        for pid_n, pxy in ((na, node_xy[na]), (nb, node_xy[nb])):
            nearest_base = min(
                (k for k in node_xy if not k.startswith("pass_") and not k.startswith("ramp_")),
                key=lambda k: hypot(node_xy[k][0] - pxy[0], node_xy[k][1] - pxy[1]),
            )
            edges.append({"from": pid_n, "to": nearest_base})

    sup_info = extract_season_supplies(season, field)
    for s_idx, sup in enumerate(sup_info.get("staffed_supplies", ())):
        slot_drops = getattr(sup, "slot_drops_xy", ())
        if slot_drops:
            sx = sum(float(p[0]) for p in slot_drops) / len(slot_drops)
            sy = sum(float(p[1]) for p in slot_drops) / len(slot_drops)
        else:
            sx, sy = float(sup.drop_xyz[0]), float(sup.drop_xyz[1])
        dx_c, dy_c = cx - sx, cy - sy
        dn_c = hypot(dx_c, dy_c) or 1.0
        wp = _safe_xy((sx + (dx_c / dn_c) * 0.65, sy + (dy_c / dn_c) * 0.65), r=0.48)
        if all(hypot(wp[0] - px, wp[1] - py) >= 1.25 for px, py in node_xy.values()):
            nid = f"supply_{s_idx + 1}"
            nodes.append({"id": nid, "x_m": wp[0], "y_m": wp[1], "region": "supply"})
            base_keys = sorted(
                (k for k in node_xy if not k.startswith(("pass_", "ramp_", "supply_"))),
                key=lambda k: hypot(node_xy[k][0] - wp[0], node_xy[k][1] - wp[1]),
            )
            for bk in base_keys[:2]:
                edges.append({"from": nid, "to": bk})
            node_xy[nid] = (wp[0], wp[1])

    corridor_graph = {"nodes": nodes, "edges": edges, "ceiling_zones": ceiling_zones}

    # Discover award-backed scoring openings (ranged) AND placement supports (place).
    lim = _extract_limits(answers_doc, field=field)
    is_front_op = _is_primary_front_opening(field, answers_doc, season=season)
    piece_radius_m = max(0.05, 0.5 * float(lim.get("piece_size_m", 0.18)))
    seed_out_port = OutputPortSpec(
        "out", "front", "ranged", 0.32,
        release_height_m=min(0.55, float(lim["stowed_height_m"])),
        launch_speed_min_mps=(4.5 if is_front_op else 5.0),
        launch_speed_max_mps=(12.5 if is_front_op else 10.5),
        elev_min_rad=radians(28.0 if is_front_op else 45.0),
        elev_max_rad=radians(65.0 if is_front_op else 72.0),
    )
    intuited_after = intuit_after_score_by_opening(season, field, sup_info.get("staffed_supplies", ()))
    award_pts = _collect_award_target_points(season, answers_doc)
    launch_guards = extract_launch_zone_guards(season, field)
    placements = PlacementLedger(season, field)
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

    openings_by_al: dict[str, list[dict[str, Any]]] = {"BLUE": [], "RED": []}
    for it in items:
        if it.kind != GeometryKind.OPENING or not isinstance(it.alliance, Alliance):
            continue
        if award_pts and it.of not in award_pts:
            continue
        if not award_pts and any(tok in it.of for tok in ("chute", "outpost", "source", "station", "tape")):
            continue
        center = _item_center_xyz(it)
        if center is None:
            continue
        ox, oy, oz = center
        al = it.alliance.name
        side = al.lower()
        key = f"{it.of} {side} {it.copy}"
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
        al_sign = side_sign[al]
        base_tgt = ScoringTargetSpec(
            alliance=al, opening_key=key,
            center_xyz=(ox, oy, max(0.3, oz)), shoot_xy=(ox, oy),
        )
        hydrated_tgt, _ = _hydrate_one_target_opening(field, base_tgt, piece_radius_m, intuited_after)
        # Prefer up to 3 deconflicted, launch-zone-legal, ballistically verified shoot poses along the opening's approach normal.
        shoot_poses: list[list[float]] = []
        n_vec = hydrated_tgt.opening_normal
        nx, ny, nz = (float(n_vec[0]), float(n_vec[1]), float(n_vec[2])) if n_vec is not None else (0.0, 0.0, 0.0)
        hn = hypot(nx, ny)
        is_low_slot = bool(hn > 0.5 and abs(nz) < 0.12 and hydrated_tgt.center_xyz[2] < 1.35)
        if hn > 0.35:
            ax, ay = -nx / hn, -ny / hn
            tx, ty = -ay, ax
            if is_low_slot:
                fan_grid = [(d, lat) for d in (0.62, 0.75, 0.90, 1.15, 1.50) for lat in (0.0, 0.45, -0.45)]
                min_pose_sep = 0.85
            else:
                fan_grid = [(d, lat) for d in (1.8, 2.2, 2.6, 1.4, 3.0, 3.4) for lat in (0.0, 1.15, -1.15, 1.65, -1.65)]
                min_pose_sep = 1.0
        else:
            ax, ay = al_sign, 0.0
            tx, ty = 0.0, 1.0
            fan_grid = [(d, lat) for d in (2.2, 2.6, 1.8, 3.0, 1.4, 3.4, -2.2, -1.8) for lat in (0.0, 1.25, -1.25, 1.75, -1.75)]
            min_pose_sep = 1.0
        cand_r = 0.45 if is_low_slot else 0.52
        for dist_s, lat_s in fan_grid:
            cand = _safe_xy((ox + ax * dist_s + tx * lat_s, oy + ay * dist_s + ty * lat_s), r=cand_r)
            if not launch_zone_allows(launch_guards, al, key, _bumper_parts((cand[0], cand[1]))):
                continue
            if any(hypot(cand[0] - p[0], cand[1] - p[1]) < min_pose_sep for p in shoot_poses):
                continue
            mdx, mdy = ox - cand[0], oy - cand[1]
            mdn = hypot(mdx, mdy) or 1.0
            reach_step = min(0.45, max(0.0, mdn - 0.15))
            if solve_ballistic_lead(
                (cand[0] + (mdx / mdn) * reach_step, cand[1] + (mdy / mdn) * reach_step, seed_out_port.release_height_m),
                hydrated_tgt.center_xyz,
                seed_out_port,
                (0.0, 0.0),
                opening_normal=hydrated_tgt.opening_normal,
                rim_outer_radius_m=hydrated_tgt.rim_outer_radius_m,
                rim_clearance_m=hydrated_tgt.rim_clearance_m,
            ) is None:
                continue
            shoot_poses.append(cand)
            if len(shoot_poses) >= 3:
                break
        if not shoot_poses:
            fallback_grid = ((0.75, 0.0), (0.95, 0.0), (1.2, 0.0)) if is_low_slot else ((1.8, 0.0), (2.2, 0.0), (1.4, 0.0), (2.0, 0.9), (2.0, -0.9), (-1.8, 0.0))
            for dist_s, lat_s in fallback_grid:
                cand = _safe_xy((ox + ax * dist_s + tx * lat_s, oy + ay * dist_s + ty * lat_s), r=cand_r)
                if launch_zone_allows(launch_guards, al, key, _bumper_parts((cand[0], cand[1]))):
                    shoot_poses.append(cand)
                    break
        if not shoot_poses:
            inward_dx = 1.8 if ox < cx else -1.8
            shoot_poses.append(_safe_xy((ox + inward_dx, oy)))
        entry_dict: dict[str, Any] = {
            "openingKey": key,
            "centerXYZ": [round(ox, 3), round(oy, 3), round(max(0.3, oz), 3)],
            "shootXY": shoot_poses[0],
            "priority": round(award_pts.get(it.of, 1.0), 2),
        }
        if len(shoot_poses) >= 2:
            entry_dict["shootPosesXY"] = shoot_poses
        if sensor_key:
            entry_dict["sensorKey"] = sensor_key
        after_sc = intuited_after.get((it.of, al), "")
        if after_sc:
            entry_dict["afterScore"] = after_sc
        openings_by_al[al].append(entry_dict)

    scoring_targets: dict[str, Any] = {}
    endgame_targets: dict[str, Any] = {}
    for al in ("BLUE", "RED"):
        al_sign = side_sign[al]
        place_tgts: list[dict[str, Any]] = []
        for it in items:
            if it.kind != GeometryKind.SHAPE or not isinstance(it.alliance, Alliance) or it.alliance.name != al:
                continue
            if any(tok in it.of for tok in ("wall", "station", "perimeter", "guardrail", "carpet", "tape", "zone.")):
                continue
            if award_pts and it.of not in award_pts:
                continue
            support_key = f"{it.of} {al.lower()} {it.copy}"
            try:
                placements.validate_support(support_key)
            except Exception:
                continue
            center = _item_center_xyz(it)
            if center is None:
                continue
            ox, oy, oz = center
            dx, dy = (cx + al_sign * 0.65 * hx) - ox, cy - oy
            dn = hypot(dx, dy) or 1.0
            place_tgts.append({
                "mode": "place",
                "supportKey": support_key,
                "centerXYZ": [round(ox, 3), round(oy, 3), round(max(0.25, min(2.2, oz)), 3)],
                "shootXY": _safe_xy((ox + (dx / dn) * 0.72, oy + (dy / dn) * 0.72), r=0.45),
                "afterScore": "rest",
                "priority": round(award_pts.get(it.of, 1.0), 2),
            })
        combined = openings_by_al[al] + place_tgts
        combined.sort(key=lambda t: (-float(t.get("priority", 1.0)), str(t.get("openingKey") or t.get("supportKey") or "")))
        if combined:
            combined[0]["ferryXY"] = _safe_xy((cx + al_sign * 0.55 * hx, cy + 0.35 * hy))
            scoring_targets[al] = combined[0] if len(combined) == 1 else combined

        # Discover award-backed robot endgame climb/support Thing IDs from native rules.
        eg_thing_ids: set[str] = set()
        eg_seen: set[int] = set()

        def _add_eg_thing(t_obj: Any) -> None:
            u = unwrap(t_obj)
            if isinstance(u, Thing) and u.id.startswith("thing."):
                eg_thing_ids.add(u.id)
                for parent in getattr(u, "part_of", ()):
                    up = unwrap(parent)
                    if isinstance(up, Thing) and up.id.startswith("thing."):
                        eg_thing_ids.add(up.id)

        def _walk_eg(obj: Any) -> None:
            if obj is None or id(obj) in eg_seen:
                return
            eg_seen.add(id(obj))
            if isinstance(obj, Touches):
                if getattr(obj, "touching", True):
                    _add_eg_thing(getattr(obj, "other", None))
                    for th in getattr(obj, "things", ()):
                        _add_eg_thing(th)
                return
            for attr in ("thing", "other", "target"):
                _add_eg_thing(getattr(obj, attr, None))
            for attr in ("state", "test", "row", "subject"):
                sub_obj = getattr(obj, attr, None)
                if sub_obj is not None:
                    _walk_eg(sub_obj)
            for attr in ("conditions", "cases", "of", "members", "any_of", "all_of", "involves", "things"):
                sub = getattr(obj, attr, None)
                if isinstance(sub, (list, tuple, set)):
                    for sub_item in sub:
                        _add_eg_thing(sub_item)
                        _walk_eg(sub_item)

        for aw in season.of_type(Award):
            ach = unwrap(aw.achievement)
            if getattr(ach, "actor", None) is Actor.ROBOT:
                _walk_eg(getattr(ach, "test", None))

        eg_list: list[dict[str, Any]] = []
        for it in items:
            if it.kind != GeometryKind.SHAPE or not isinstance(it.alliance, Alliance) or it.alliance.name != al:
                continue
            if any(tok in it.of for tok in ("carpet", "floor", "wall", "guardrail", "perimeter", "tape", "apriltag")):
                continue
            name_match = any(tok in it.of for tok in ("chain", "rung", "cage", "climb"))
            rule_match = it.of in eg_thing_ids
            if not (name_match or rule_match):
                continue
            center = _item_center_xyz(it)
            if center is None:
                continue
            ex, ey, ez = center
            if rule_match and not name_match and ez < 0.45:
                continue
            ez = max(0.6, ez)
            dx, dy = (cx + al_sign * 0.65 * hx) - ex, cy - ey
            dn = hypot(dx, dy) or 1.0
            eg_list.append({
                "key": f"{it.of} {al.lower()} {it.copy}",
                "approachXY": _safe_xy((ex + (dx / dn) * 0.70, ey + (dy / dn) * 0.70), r=0.48),
                "targetXYZ": [round(ex, 3), round(ey, 3), round(ez, 3)],
                "endsXYZ": [[round(ex, 3), round(ey - 0.35, 3), round(ez, 3)], [round(ex, 3), round(ey + 0.35, 3), round(ez, 3)]],
            })
        if eg_list:
            endgame_targets[al] = eg_list[:3]

    robots_per = max(1, int(round(_si((answers_doc.get("clock") or {}).get("robots_per_alliance"), 3.0) or 3.0)))
    robots: list[dict[str, Any]] = []
    for al in ("BLUE", "RED"):
        al_sign = side_sign[al]
        start_polys = [
            [(float(p[0]), float(p[1])) for p in pc.plan]
            for it in items
            if it.kind == GeometryKind.SHAPE and isinstance(it.alliance, Alliance) and it.alliance.name == al
            and it.of in ("zone.robot-starting-zone", "zone.robot-starting-line")
            for pc in getattr(it, "pieces", ()) if len(pc.plan) >= 3
        ]
        if start_polys:
            sxs = [p[0] for poly in start_polys for p in poly]
            sys_ = [p[1] for poly in start_polys for p in poly]
            min_sx, max_sx = min(sxs), max(sxs)
            base_x = 0.5 * (min_sx + max_sx)
            is_wide_zone = (max_sx - min_sx) >= 0.50
            sample_x = base_x if is_wide_zone else (base_x + al_sign * 0.22)
            y_lo, y_hi = min(sys_) + 0.48, max(sys_) - 0.48
            # Sample y candidates strictly legal for starting zone/line and clear of ramps/obstacles.
            cand_pts: list[list[float]] = []
            for k in range(49):
                yk = y_lo + (k / 48.0) * max(0.1, y_hi - y_lo)
                sx_safe = _safe_xy((sample_x, yk), r=0.48)
                if hypot(sx_safe[0] - sample_x, sx_safe[1] - yk) > 0.08:
                    continue
                if ramps and ramp_surface_at((sx_safe[0], sx_safe[1]), ramps, 0.05)[0] > 0.0:
                    continue
                if is_wide_zone:
                    corners = (
                        (sx_safe[0] - 0.44, sx_safe[1] - 0.44),
                        (sx_safe[0] + 0.44, sx_safe[1] - 0.44),
                        (sx_safe[0] + 0.44, sx_safe[1] + 0.44),
                        (sx_safe[0] - 0.44, sx_safe[1] + 0.44),
                    )
                    if not all(any(point_in_polygon(c, poly) for poly in start_polys) for c in corners):
                        continue
                else:
                    if not (sx_safe[0] - 0.38 <= max_sx and sx_safe[0] + 0.38 >= min_sx):
                        continue
                cand_pts.append(sx_safe)
            if len(cand_pts) < robots_per:
                cand_pts = [
                    _safe_xy((base_x, y_lo + ((slot / (robots_per + 1)) if robots_per > 1 else 0.5) * max(0.1, y_hi - y_lo)), r=0.48)
                    for slot in range(1, robots_per + 1)
                ]
        else:
            base_x = cx + al_sign * 0.62 * hx
            y_lo, y_hi = cy - hy * 0.55, cy + hy * 0.55
            cand_pts = [
                _safe_xy((base_x, y_lo + ((slot / (robots_per + 1)) if robots_per > 1 else 0.5) * max(0.1, y_hi - y_lo)), r=0.48)
                for slot in range(1, robots_per + 1)
            ]
        # Pick robots_per spread positions with >= 1.0 m separation when available.
        picked: list[list[float]] = []
        if len(cand_pts) <= robots_per:
            picked = list(cand_pts)
        else:
            for slot in range(robots_per):
                target_idx = int(round(slot * (len(cand_pts) - 1) / max(1, robots_per - 1))) if robots_per > 1 else len(cand_pts) // 2
                best_pt = min(
                    cand_pts,
                    key=lambda pt: (
                        0 if all(hypot(pt[0] - p0[0], pt[1] - p0[1]) >= 1.0 for p0 in picked) else 1,
                        abs(cand_pts.index(pt) - target_idx),
                    ),
                )
                picked.append(best_pt)
        yaw = round(pi, 4) if al_sign > 0 else 0.0
        for slot in range(1, robots_per + 1):
            robots.append({
                "id": f"{al[0]}{slot}",
                "alliance": al,
                "slot": slot,
                "bot": "bots/median-cycler.json",
                "behavior": "behaviors/independent-cycler.json",
                "driver": "veteran",
                "startXY": picked[slot - 1],
                "startYawRad": yaw,
            })

    event_kinds = list(season.of_type(EventKind))
    std_event = next(
        (ek.id for ek in event_kinds if getattr(getattr(ek, "level", None), "name", "") == "REGIONAL_OR_DISTRICT_EVENT"),
        None,
    )
    if std_event is None:
        std_event = next(
            (ek.id for ek in event_kinds if any(tok in ek.id for tok in ("regional", "district-event", "regular")) and "dcmp" not in ek.id and "cmp" not in ek.id),
            event_kinds[0].id if event_kinds else None,
        )
    physical_events = [std_event] if std_event else []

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
    resolved_areas = list(args.areas) if args.areas else _extract_floor_area_keys(field, answers_doc)
    files = seed_cast_from_answers(answers_doc, resolved_areas, field=field, season=season)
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
