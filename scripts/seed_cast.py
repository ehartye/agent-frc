"""Day-1 Kickoff reference cast, role catalog, and starter alliance folder seeder.

Reads ``game_model.answers(season)`` (``clock``, ``limits``, ``supply``, ``field``) to emit:
- ``bots/kit-workhorse.json`` & ``bots/median-cycler.json`` (``frc-design-kernel/concept@1``)
- ``behaviors/*.json`` (modular ``role_policy`` templates)
- ``alliances/*.json`` (starter ``agent-frc/concept-alliance@1`` compositions + ``alliances/README.md``
  showing how student pods of 3 drop their own alliance files into the folder for the tournament).
"""

from __future__ import annotations

import argparse
from itertools import combinations
import json
from math import hypot, isfinite
from pathlib import Path
import re
import sys
from typing import Any

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)


from _kickoff_common import _excluded_roles, _roles, _select_robot_mass_limit, _si, _slug


def _piece_key_from_answer(piece_row: dict[str, Any]) -> str:
    """Return canonical piece key from ``trace.rows`` ``piece.<id>`` when present, else slugified ``term``."""
    for row in (piece_row.get("trace") or {}).get("rows") or ():
        if isinstance(row, str) and row.startswith("piece."):
            tok = row.removeprefix("piece.").strip().lower()
            if tok:
                return tok
    return _slug(str(piece_row.get("term", "piece")))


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
        def _opening_avg_z(it: Any) -> float | None:
            outline = getattr(it, "outline", ()) or ()
            if outline:
                zs = [float(p[2]) for p in outline if len(p) >= 3 and isfinite(float(p[2]))]
                return (sum(zs) / len(zs)) if zs else None
            ctr = getattr(it, "center", None)
            if ctr is not None and len(ctr) >= 3 and isfinite(float(ctr[2])):
                return float(ctr[2])
            return None

        elev_openings = [
            it for it in getattr(field, "items", ())
            if it.kind == GeometryKind.OPENING
            and str(getattr(it, "of", "")).startswith("thing.")
            and (avg_z := _opening_avg_z(it)) is not None
            and avg_z >= 0.75
        ]
        primary_ranged = len(elev_openings) > 0

    # Rank pieces by scoring award frequency so the primary scored piece comes first.
    award_counts: dict[str, int] = {}
    for award in (answers_doc.get("scoring") or {}).get("awards") or ():
        seen_in_award: set[str] = set()
        for p in award.get("pieces") or ():
            if isinstance(p, dict):
                term = p.get("term")
                if isinstance(term, str) and term.strip():
                    seen_in_award.add(term.strip().lower())
                for row in (p.get("trace") or {}).get("rows") or ():
                    if isinstance(row, str) and row.startswith("piece."):
                        seen_in_award.add(row.removeprefix("piece.").strip().lower())
            elif isinstance(p, str) and p.strip():
                seen_in_award.add(p.strip().lower())
        for k in seen_in_award:
            award_counts[k] = award_counts.get(k, 0) + 1

    def _piece_award_count(piece_row: dict[str, Any]) -> int:
        term_k = str(piece_row.get("term", "")).strip().lower()
        id_k = _piece_key_from_answer(piece_row)
        return max(award_counts.get(term_k, 0), award_counts.get(id_k, 0))

    pieces = list((answers_doc.get("supply") or {}).get("pieces") or ())
    secondary_piece_key: str | None = None
    scored_piece_keys: list[str] = []
    if pieces:
        pieces.sort(key=lambda p: (-_piece_award_count(p), _piece_key_from_answer(p)))
        primary = pieces[0]
        piece_key = _piece_key_from_answer(primary)
        for pc in pieces:
            pk = _piece_key_from_answer(pc)
            if pk and pk not in scored_piece_keys and _piece_award_count(pc) > 0:
                scored_piece_keys.append(pk)
        if not scored_piece_keys:
            scored_piece_keys = [piece_key]
        if len(scored_piece_keys) >= 2:
            secondary_piece_key = scored_piece_keys[1]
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
        scored_piece_keys = [piece_key]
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

    in_play_limit: int | None = min(in_play_caps) if in_play_caps else None
    if in_play_limit is not None:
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
        "in_play_height_m": round(in_play_height_m, 3) if in_play_height_m is not None else None,
        "max_height_m": max_height_m,
        "max_height_basis": max_height_basis,
        "piece_key": piece_key,
        "secondary_piece_key": secondary_piece_key,
        "scored_piece_keys": scored_piece_keys,
        "in_play_limit": in_play_limit,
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


DRIVE_TYPES = ("swerve", "differential", "tank", "mecanum")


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
    drive_type: str = "swerve",
    out_cadence_s: float | None = None,
    out_success: float | None = None,
    piece_keys: list[str] | None = None,
) -> dict[str, Any]:
    if drive_type not in DRIVE_TYPES:
        raise ValueError(f"Unsupported drive_type {drive_type!r}; choose one of {', '.join(DRIVE_TYPES)}.")
    stowed_m = lim["stowed_height_m"]
    max_h_m = lim["max_height_m"]
    side_m = lim["frame_side_m"]
    port_pieces = list(dict.fromkeys(piece_keys)) if piece_keys else [lim["piece_key"]]
    if not port_pieces:
        port_pieces = [lim["piece_key"]]
    storage_cap: dict[str, Any] = {}
    for idx, pk in enumerate(port_pieces):
        if idx == 0:
            storage_cap[pk] = _qty(float(capacity), "pieces", lim["cap_basis"])
        else:
            extra_cap = 1 if lim.get("in_play_limit") is not None else max(1, min(capacity, 2))
            storage_cap[pk] = _qty(float(extra_cap), "pieces", "Seeded additional scored piece capacity")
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
            "pieces": list(port_pieces),
            "secondsPerPiece": _qty(out_cadence_s if out_cadence_s is not None else 0.32, "s", "Seeded ranged cadence"),
            "requiresStop": not fires_while_moving,
            "successFraction": _qty(out_success if out_success is not None else 0.94, "1", "Seeded stationary accuracy"),
            "ranged": ranged_cfg,
        }
    else:
        rel_min_m = round(
            min(0.25, max(0.0, float(lim["place_target_min_z_m"]) - 0.05))
            if lim.get("place_target_min_z_m") is not None
            else 0.05,
            3,
        )
        out_port = {
            "id": "out",
            "face": "front",
            "kind": "place",
            "pieces": list(port_pieces),
            "secondsPerPiece": _qty(out_cadence_s if out_cadence_s is not None else 0.45, "s", "Seeded placement cadence"),
            "requiresStop": True,
            "successFraction": _qty(out_success if out_success is not None else 0.96, "1", "Seeded placement reliability"),
            "place": {
                "standOff": _rng(0.05, 0.25, "m", "Seeded placement standoff"),
                "headingTolerance": _qty(12.0, "deg", "Seeded placement heading tolerance"),
                "releaseHeight": _rng(
                    rel_min_m,
                    round(min(max_h_m, max(0.85, 0.96 * max_h_m, float(lim.get("place_target_max_z_m", 0.0)) + 0.10)), 3),
                    "m",
                    "Seeded placement height band covering discovered target heights",
                ),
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
            "type": drive_type,
            "topSpeed": _qty(top_speed_mps, "m/s", f"Seeded {drive_type} loaded cruise speed"),
            "accel": _qty(accel_mps2, "m/s2", f"Seeded {drive_type} acceleration"),
            "rotation": _qty(280.0, "deg/s", "Seeded yaw rate"),
        },
        "inputs": [
            {
                "id": "in",
                "face": "front",
                "pieces": list(port_pieces),
                "width": _qty(0.55, "m", "Seeded front intake aperture"),
                "extension": _qty(0.16, "m", "Seeded intake deployment reach"),
                "headingTolerance": _qty(40.0, "deg", "Seeded acquisition heading tolerance"),
                "secondsPerPiece": _qty(0.30, "s", "Seeded intake acquisition cadence"),
                "requiresStop": False,
                "acquireHeight": _rng(0.0, max(0.25, lim["piece_size_m"] + 0.08), "m", "Floor pickup height band"),
            }
        ],
        "storage": {
            "capacity": storage_cap,
            "transferTime": _qty(0.15, "s", "Seeded internal transfer latency"),
        },
        "outputs": [out_port],
        "concurrency": {"intakeWhileScoring": False},
    }
    if endgame:
        endgame_reach_m = min(max_h_m, float(lim.get("endgame_reach_m", min(0.75, max_h_m))))
        doc["endgame"] = {
            "climbTime": _qty(2.5, "s", "Seeded endgame climb/latch duration"),
            "reachHeight": _qty(endgame_reach_m, "m", "Seeded endgame reach height"),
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
        from frc_design_kernel.geometry import overlapping_rule_zone_ids

        skip_rule_zones = overlapping_rule_zone_ids(field)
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


def _area_priority(area_key: str) -> float:
    low = area_key.lower()
    base = low.split(" ", 1)[0]
    if base in ("zone.field", "zone.field-space"):
        return 1.5
    if " none " in f" {low} " or "neutral" in low or "mid" in low or "center" in low:
        return 2.5
    return 2.0


def _has_store_banking_route(season: Any) -> bool:
    """Return True when a season defines a Store and a robot-moved Route delivering pieces off-field."""
    if season is None or not hasattr(season, "of_type"):
        return False
    try:
        from game_model.field import Piece
        from game_model.pieces import Route
        from game_model.scoring import unwrap
        from game_model.stores import Store
        from game_model.vocab import ThingKind
    except ImportError:
        return False
    if not list(season.of_type(Store)):
        return False
    for rt in season.of_type(Route):
        mover = unwrap(getattr(rt, "moved_by", None))
        is_robot = getattr(mover, "kind", None) is ThingKind.ROBOT or (
            getattr(mover, "kind", None) is ThingKind.GROUPING
            and any(getattr(unwrap(m), "kind", None) is ThingKind.ROBOT for m in getattr(mover, "members", ()))
        )
        if not is_robot:
            continue
        if not any(isinstance(unwrap(p), Piece) for p in (getattr(rt, "pieces", ()) or ())):
            continue
        to_row = unwrap(getattr(rt, "to_place", None))
        if getattr(to_row, "kind", None) is not ThingKind.FIELD:
            return True
    return False


def _refine_reach_limits_from_targets(lim: dict[str, Any], season: Any, field: Any) -> dict[str, Any]:
    """Raise unbounded maxHeight/releaseHeight and endgame.reachHeight to fit discovered targets."""
    if season is None or field is None:
        return lim
    updated = dict(lim)
    unbounded = updated.get("in_play_height_m") is None
    max_h = float(updated["max_height_m"])
    place_max_z = 0.0
    place_min_z: float | None = None
    eg_reach_m = 0.0

    try:
        from frc_design_kernel.trials.spatial_oracle import discover_scoring_targets_from_field

        for tgt in discover_scoring_targets_from_field(season, field):
            if getattr(tgt, "mode", "") != "place":
                continue
            cxyz = getattr(tgt, "center_xyz", None)
            if cxyz and len(cxyz) >= 3 and isfinite(float(cxyz[2])):
                tz = float(cxyz[2])
                place_max_z = max(place_max_z, tz)
                if tz >= 0.0:
                    place_min_z = tz if place_min_z is None else min(place_min_z, tz)
    except (ImportError, ValueError, TypeError, AttributeError, KeyError):
        pass

    try:
        from frc_design_kernel.trials.concept_endgame import discover_endgame_targets

        eg_map = discover_endgame_targets(season, field)
        for specs in (eg_map or {}).values():
            for sp in specs:
                req = float(getattr(sp, "min_reach_height_m", 0.0) or 0.0)
                if isfinite(req) and req > 0.0:
                    eg_reach_m = max(eg_reach_m, req)
    except (ImportError, ValueError, TypeError, AttributeError, KeyError):
        pass

    if place_min_z is not None:
        updated["place_target_min_z_m"] = round(place_min_z, 3)
    if place_max_z > 0.0:
        updated["place_target_max_z_m"] = round(place_max_z, 3)
        if unbounded and place_max_z + 0.15 > max_h:
            max_h = round(min(3.0, place_max_z + 0.15), 3)
            updated["max_height_m"] = max_h
            updated["max_height_basis"] = f"Assumed extended reach height covering elevated place target ({round(place_max_z, 3)} m; no in-play height limit)"
    if eg_reach_m > 0.0:
        if unbounded and eg_reach_m + 0.10 > max_h:
            max_h = round(min(3.0, eg_reach_m + 0.10), 3)
            updated["max_height_m"] = max_h
            updated["max_height_basis"] = f"Assumed extended reach height covering discovered endgame target ({round(eg_reach_m, 3)} m; no in-play height limit)"
        if unbounded or eg_reach_m <= max_h:
            updated["endgame_reach_m"] = round(min(max_h, max(0.75, eg_reach_m + 0.05)), 3)
    return updated


def seed_cast_from_answers(
    answers_doc: dict[str, Any],
    native_areas: list[str] | None = None,
    field: Any = None,
    season: Any = None,
    *,
    drive_type: str = "swerve",
) -> dict[str, dict[str, Any]]:
    """Generate starter concept@1 bots, modular behaviors, and concept-alliance@1 trios from ``answers``."""
    if drive_type not in DRIVE_TYPES:
        raise ValueError(f"Unsupported drive_type {drive_type!r}; choose one of {', '.join(DRIVE_TYPES)}.")
    lim = _refine_reach_limits_from_targets(_extract_limits(answers_doc, field=field), season, field)
    if _is_primary_front_opening(field, answers_doc, season=season):
        lim["primary_front_opening"] = True
    areas = list(native_areas) if native_areas else _extract_floor_area_keys(field, answers_doc)

    area_map_even = {a: {"priority": _area_priority(a), "max_route_m": 28.0} for a in areas}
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
        except (ImportError, ValueError, TypeError, AttributeError, KeyError):
            pass
    endgame_mod = {"module": "endgame_climb", "priority": 4.0, "params": {"start_remaining_s": 16.0, "expected_points": 10.0, "cycle_points": 2.0}}

    scored_keys = list(lim.get("scored_piece_keys") or [lim["piece_key"]])
    sec_key = lim.get("secondary_piece_key")
    place_all_keys = scored_keys if not primary_ranged else [lim["piece_key"]]
    strong_primary_keys = (
        [scored_keys[0], *[pk for pk in scored_keys[2:] if pk != sec_key]]
        if (not primary_ranged and sec_key)
        else place_all_keys
    )
    strong_bot = _make_concept(
        "strong-cycler", "Strong Championship Cycler (Seeded Reference)",
        f"High-tempo {drive_type} cycler seeded from native season limits for strong-partner versatility sweeps.",
        lim, mass_frac=(0.86, 0.96), top_speed_mps=5.1, accel_mps2=5.2,
        capacity=lim["cycler_cap"], ranged=primary_ranged, turret=primary_ranged, fires_while_moving=primary_ranged, endgame=True,
        drive_type=drive_type,
        out_cadence_s=0.18 if primary_ranged else 0.35, out_success=0.96,
        piece_keys=strong_primary_keys,
    )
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
            drive_type=drive_type,
            out_cadence_s=0.45 if primary_ranged else 0.70, out_success=0.82,
            piece_keys=place_all_keys,
        ),
        "bots/median-cycler.json": _make_concept(
            "median-cycler", "Median Regional Cycler (Seeded Reference)",
            f"Mid-pack multi-piece {drive_type} cycler seeded from native season limits and piece volume.",
            lim, mass_frac=(0.82, 0.92), top_speed_mps=4.4, accel_mps2=4.5,
            capacity=lim["cycler_cap"], ranged=primary_ranged, turret=primary_ranged, fires_while_moving=primary_ranged, endgame=True,
            drive_type=drive_type,
            piece_keys=place_all_keys,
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
            area_map_even, "area-weighted",
        ),
        "behaviors/kit-cycler.json": _role_policy(
            "Kit Cycler (No Climber)",
            [
                {"module": "score_target", "priority": 3.0, "params": {"min_batch": kit_batch_min, "when_closed": "defer", "stage_lead_s": 2.5}},
                {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": lim["kit_cap"]}},
                {"module": "ferry_stock", "priority": 1.8, "params": {"min_batch": 1, "only_when_window_closed": True, "min_next_window_s": 7.5}},
                {"module": "defend_zone", "priority": 1.2, "when": {"phases": ["DRIVER_OPERATED"], "window_open": False}, "params": {"pin_margin_frac": 0.78}},
            ],
            area_map_even, "area-weighted",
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
        "behaviors/shot-blocker.json": _role_policy(
            "Shot Blocker",
            [{"module": "shot_blocker", "priority": 4.0, "when": {"phases": ["DRIVER_OPERATED"]}, "params": {"engage_radius_m": 6.5, "standoff_m": 1.45, "pin_margin_frac": 0.78, "reset_s": 1.25, "ally_yield_radius_m": 1.2}}],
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


def _pick_spread_start_points(cand_pts: list[list[float]], robots_per: int) -> list[list[float]]:
    """Select ``robots_per`` distinct start points maximizing ``(round(min_pairwise_dist, 3), round(y_span, 3))``."""
    if len(cand_pts) <= robots_per:
        return sorted(cand_pts, key=lambda pt: (pt[1], pt[0]))
    if robots_per <= 1:
        return [cand_pts[len(cand_pts) // 2]]
    pts = sorted(cand_pts, key=lambda pt: (pt[1], pt[0]))
    n = len(pts)

    def _score(idxs: tuple[int, ...] | list[int]) -> tuple[float, float]:
        min_d = min(
            hypot(pts[idxs[a]][0] - pts[idxs[b]][0], pts[idxs[a]][1] - pts[idxs[b]][1])
            for a in range(len(idxs))
            for b in range(a + 1, len(idxs))
        )
        ys = [pts[i][1] for i in idxs]
        return (round(min_d, 3), round(max(ys) - min(ys), 3))

    best_idxs: list[int] | None = None
    best_score = (-1.0, -1.0)
    if n <= 28:
        for comb in combinations(range(n), robots_per):
            sc = _score(comb)
            if sc > best_score:
                best_score = sc
                best_idxs = list(comb)
    else:
        i_min_x = min(range(n), key=lambda i: (pts[i][0], pts[i][1]))
        i_max_x = max(range(n), key=lambda i: (pts[i][0], pts[i][1]))
        i_min_y = 0
        i_max_y = n - 1
        extremes = sorted({i_min_x, i_max_x, i_min_y, i_max_y})
        best_pair = (0, n - 1)
        best_pair_d = -1.0
        for i in range(n):
            pi_x, pi_y = pts[i][0], pts[i][1]
            for j in range(i + 1, n):
                d = hypot(pi_x - pts[j][0], pi_y - pts[j][1])
                if d > best_pair_d:
                    best_pair_d = d
                    best_pair = (i, j)
        candidate_seeds: list[list[int]] = [
            [best_pair[0], best_pair[1]],
            [i_min_y, i_max_y],
            [i_min_x, i_max_x],
        ]
        for ex in extremes:
            candidate_seeds.append([ex])
        for k in range(len(extremes)):
            for m in range(k + 1, len(extremes)):
                candidate_seeds.append([extremes[k], extremes[m]])
        seen_seeds: set[tuple[int, ...]] = set()
        for seed in candidate_seeds:
            key = tuple(sorted(set(seed)))
            if key in seen_seeds or len(key) > robots_per:
                continue
            seen_seeds.add(key)
            chosen = list(key)
            chosen_set = set(chosen)
            while len(chosen) < robots_per:
                nxt = max(
                    (i for i in range(n) if i not in chosen_set),
                    key=lambda i: (
                        round(min(hypot(pts[i][0] - pts[c][0], pts[i][1] - pts[c][1]) for c in chosen), 6),
                        round(
                            max(pts[i][1], *(pts[c][1] for c in chosen))
                            - min(pts[i][1], *(pts[c][1] for c in chosen)),
                            6,
                        ),
                        -i,
                    ),
                )
                chosen.append(nxt)
                chosen_set.add(nxt)
            sc = _score(chosen)
            if sc > best_score:
                best_score = sc
                best_idxs = chosen
    chosen_pts = [pts[i] for i in (best_idxs if best_idxs is not None else list(range(robots_per)))]
    chosen_pts.sort(key=lambda pt: (pt[1], pt[0]))
    return chosen_pts


def _discover_match_start_zone_ids(season: Any) -> set[str]:
    """Discover legal MATCH_START robot starting zone IDs from native Requirement rules."""
    from game_model import Requirement
    from game_model.scoring import Copy, InZone
    from game_model.vocab import Stage, ThingKind, ZoneTest

    fallback = {"zone.robot-starting-zone", "zone.robot-starting-line"}
    found: set[str] = set()
    if season is None or not hasattr(season, "of_type"):
        return fallback
    try:
        reqs = list(season.of_type(Requirement))
    except Exception:
        return fallback
    for req in reqs:
        when = getattr(req, "when", ()) or ()
        if Stage.MATCH_START not in when:
            continue
        if getattr(getattr(req, "actor", None), "kind", None) is not ThingKind.ROBOT:
            continue
        for dem in getattr(req, "demands", ()) or ():
            if not isinstance(dem, InZone):
                continue
            if getattr(dem, "test", None) not in (ZoneTest.ENTIRELY_IN, ZoneTest.PARTLY_IN):
                continue
            part = getattr(dem, "part", None)
            if part is not None and getattr(part, "kind", None) is not ThingKind.ROBOT:
                continue
            for z in getattr(dem, "zones", ()) or ():
                target = z.of if isinstance(z, Copy) else z
                zid = getattr(target, "id", "")
                if isinstance(zid, str) and zid.startswith("zone."):
                    found.add(zid)
    return found or fallback


def _discover_match_start_support_thing_ids(season: Any) -> set[str]:
    """Return concrete ``thing.*`` starting platform IDs when MATCH_START ``Touches`` excludes ``thing.field``."""
    from game_model import Requirement
    from game_model.scoring import Copy, Touches, unwrap
    from game_model.vocab import Stage, ThingKind

    if season is None or not hasattr(season, "of_type"):
        return set()
    try:
        reqs = list(season.of_type(Requirement))
    except Exception:
        return set()
    seen: set[int] = set()
    expanded: set[str] = set()

    def _expand(obj: Any) -> None:
        if obj is None or id(obj) in seen:
            return
        seen.add(id(obj))
        target = unwrap(obj.of if isinstance(obj, Copy) else obj)
        tid = getattr(target, "id", "")
        if isinstance(tid, str) and tid.startswith("thing."):
            if getattr(target, "kind", None) is ThingKind.GROUPING:
                for mem in getattr(target, "members", ()) or ():
                    _expand(mem)
            else:
                expanded.add(tid)

    found_touch = False
    for req in reqs:
        when = getattr(req, "when", ()) or ()
        if Stage.MATCH_START not in when:
            continue
        if getattr(getattr(req, "actor", None), "kind", None) is not ThingKind.ROBOT:
            continue
        for dem in getattr(req, "demands", ()) or ():
            if not isinstance(dem, Touches) or not getattr(dem, "touching", True):
                continue
            part = getattr(dem, "part", None)
            if part is not None and getattr(part, "kind", None) is not ThingKind.ROBOT:
                continue
            found_touch = True
            for th in getattr(dem, "things", ()) or ():
                _expand(th)
    if not found_touch or "thing.field" in expanded:
        return set()
    return {tid for tid in expanded if not any(tok in tid for tok in ("carpet", "floor", "field", "wall"))}


def _discover_match_start_forbidden_zone_ids(season: Any) -> set[str]:
    """Return ``zone.*`` IDs forbidden at MATCH_START via ``InZone(NOT_IN)`` on ROBOT."""
    from game_model import Requirement
    from game_model.scoring import Copy, InZone
    from game_model.vocab import Stage, ThingKind, ZoneTest

    forbidden: set[str] = set()
    if season is None or not hasattr(season, "of_type"):
        return forbidden
    try:
        reqs = list(season.of_type(Requirement))
    except Exception:
        return forbidden
    for req in reqs:
        when = getattr(req, "when", ()) or ()
        if Stage.MATCH_START not in when:
            continue
        if getattr(getattr(req, "actor", None), "kind", None) is not ThingKind.ROBOT:
            continue
        for dem in getattr(req, "demands", ()) or ():
            if not isinstance(dem, InZone) or getattr(dem, "test", None) is not ZoneTest.NOT_IN:
                continue
            part = getattr(dem, "part", None)
            if part is not None and getattr(part, "kind", None) is not ThingKind.ROBOT:
                continue
            for z in getattr(dem, "zones", ()) or ():
                target = z.of if isinstance(z, Copy) else z
                zid = getattr(target, "id", "")
                if isinstance(zid, str) and zid.startswith("zone."):
                    forbidden.add(zid)
    return forbidden


def _discover_start_wall_targets(season: Any, field: Any) -> dict[str, tuple[Any, ...]]:
    """Return alliance-keyed ``Stage.MATCH_START`` required wall targets via kernel helper."""
    from game_model import Requirement
    from frc_design_kernel.trials.start_wall import discover_start_wall_contacts

    if season is None or field is None or not hasattr(season, "of_type"):
        return {}
    try:
        reqs = list(season.of_type(Requirement))
    except Exception:
        return {}
    if not reqs or any(not hasattr(r, "must") for r in reqs):
        return {}
    for r in reqs:
        for d in getattr(r, "demands", ()) or ():
            if type(d).__name__ == "Touches" and not hasattr(d, "support"):
                return {}
    return discover_start_wall_contacts(season, field)


def _sample_wall_backed_starts(
    wall_targets: tuple[Any, ...],
    *,
    al_sign: float,
    min_x: float,
    max_x: float,
    min_y: float,
    max_y: float,
    cx: float,
    bumper_half_m: float,
    forbidden_polys: list[list[tuple[float, float]]],
    polygons: list[Any],
    ramps: list[Any],
    boundary: list[Any],
    point_in_polygon: Any,
    ramp_surface_at: Any,
    polygon_distance_2d: Any,
    is_in_field_xy: Any,
) -> list[list[float]]:
    """Sample robot centers backed flush against required ``MATCH_START`` alliance wall(s)."""
    wall_keys = {str(getattr(tgt, "key", "")) for tgt in wall_targets if getattr(tgt, "key", "")}
    wall_polys = [poly for tgt in wall_targets for poly in (getattr(tgt, "polygons", ()) or ()) if len(poly) >= 3]
    if wall_polys:
        all_wall_xs = [float(p[0]) for poly in wall_polys for p in poly]
        wall_face_x = min(all_wall_xs, key=lambda x: abs(x - cx))
        y_lo_raw = min(float(p[1]) for poly in wall_polys for p in poly)
        y_hi_raw = max(float(p[1]) for poly in wall_polys for p in poly)
    else:
        fx_vals = [float(tgt.fallback_x) for tgt in wall_targets if getattr(tgt, "fallback_x", None) is not None]
        wall_face_x = min(fx_vals, key=lambda x: abs(x - cx)) if fx_vals else (max_x if al_sign > 0 else min_x)
        y_lo_raw, y_hi_raw = min_y, max_y

    wall_offset_m = bumper_half_m + 0.01
    target_x = wall_face_x - al_sign * wall_offset_m
    clamp_pad_x = bumper_half_m + 0.01
    target_x = max(min_x + clamp_pad_x, min(max_x - clamp_pad_x, target_x))
    rx = round(float(target_x), 3)

    corner_pad = bumper_half_m + 0.005
    pad_y = bumper_half_m + 0.03
    y_lo = max(min_y + pad_y, y_lo_raw + pad_y)
    y_hi = min(max_y - pad_y, y_hi_raw - pad_y)
    if y_hi < y_lo:
        return []

    obs_polys: list[list[tuple[float, float]]] = []
    for obs in polygons:
        obs_key = str(obs.get("key", "") if isinstance(obs, dict) else getattr(obs, "key", ""))
        if obs_key and obs_key in wall_keys:
            continue
        plan = obs.get("plan") if isinstance(obs, dict) else getattr(obs, "plan", obs)
        if not plan or len(plan) < 3:
            continue
        pts = [(float(p[0]), float(p[1])) for p in plan]
        if not obs_key and wall_polys and any(polygon_distance_2d(pts, wp) <= 1e-6 for wp in wall_polys):
            continue
        obs_polys.append(pts)

    n_steps = 81
    cand_pts: list[list[float]] = []
    for k in range(n_steps):
        yk = round(y_lo + (k / (n_steps - 1)) * (y_hi - y_lo), 3)
        if len(boundary) >= 3 and not is_in_field_xy((rx, yk), 0.0):
            continue
        corners = (
            (rx - corner_pad, yk - corner_pad),
            (rx + corner_pad, yk - corner_pad),
            (rx + corner_pad, yk + corner_pad),
            (rx - corner_pad, yk + corner_pad),
        )
        if len(boundary) >= 3 and not all(point_in_polygon(c, boundary) for c in corners):
            continue
        if forbidden_polys and any(polygon_distance_2d(corners, fp) <= 0.01 for fp in forbidden_polys):
            continue
        if obs_polys and any(polygon_distance_2d(corners, op) <= 0.0 for op in obs_polys):
            continue
        if ramps and ramp_surface_at((rx, yk), ramps, 0.05)[0] > 0.0:
            continue
        if wall_polys and min(polygon_distance_2d(corners, wp) for wp in wall_polys) > 0.025:
            continue
        cand_pts.append([rx, yk])
    return cand_pts


def build_starter_scenario_and_graph(
    season_arg: str,
    season: Any,
    field: Any,
    answers_doc: dict[str, Any],
    areas: list[str],
    *,
    route_modes: list[str] | tuple[str, ...] | None = None,
) -> dict[str, Any]:
    """Generate a season-neutral starter corridor-graph.json and scenario.json from native geometry."""
    from math import atan2, hypot, isfinite, pi, radians
    from game_model import Award
    from game_model.field import EventKind, Thing
    from game_model.geometry_types import GeometryKind
    from game_model.referee import passage_stage_roles
    from game_model.scoring import Touches, unwrap
    from game_model.vocab import Actor, Alliance, Belonging
    import frc_design_kernel.trials.concept_geometry as cg
    from frc_design_kernel.trials.concept_field import (
        extract_launch_zone_guards,
        launch_zone_allows,
    )
    from frc_design_kernel.trials.concept_geometry import point_in_polygon
    from frc_design_kernel.trials.concept_endgame import discover_endgame_targets
    from frc_design_kernel.trials.concept_human_routes import extract_season_human_routes
    from frc_design_kernel.trials.concept_human_transport import intuit_after_score_by_opening
    from frc_design_kernel.trials.concept_season_env import (
        _hydrate_one_target_opening,
        extract_traversable_ramps,
        ramp_surface_at,
    )
    from frc_design_kernel.trials.concept_spec import (
        ConceptRobotSpec,
        IntakePortSpec,
        OutputPortSpec,
        ScoringTargetSpec,
    )
    from frc_design_kernel.trials.corridor_compiler import (
        compile_field_graph,
        corridor_graph_to_dict,
        validate_corridor_graph,
    )
    from frc_design_kernel.trials.corridor_nav import BotEnvelope
    from frc_design_kernel.trials.spatial_oracle import (
        check_ballistic_clearance,
        discover_scoring_targets_from_field,
        sample_feasible_launch_poses,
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
    polygons = cg.extract_polygon_obstacles(field)
    ramps = extract_traversable_ramps(field)
    items = list(getattr(field, "items", ()))

    # Discover legal MATCH_START robot starting zones from native rules (with generic fallback).
    discovered_start_zones = _discover_match_start_zone_ids(season)
    fallback_start_zones = {"zone.robot-starting-zone", "zone.robot-starting-line"}
    match_start_zones = (
        discovered_start_zones
        if any(it.kind == GeometryKind.SHAPE and it.of in discovered_start_zones for it in items)
        else fallback_start_zones
    )

    # Determine actual BLUE alliance side (+1.0 if BLUE starts/zones are at +x, else -1.0).
    blue_xs = [
        float(pt[0])
        for it in items
        if it.kind == GeometryKind.SHAPE and it.alliance is Alliance.BLUE
        and (
            it.of in match_start_zones
            or it.of.startswith("zone.robot-starting-")
            or it.of.startswith("zone.alliance-")
            or it.of.startswith("zone.wing")
        )
        for pc in getattr(it, "pieces", ()) for pt in pc.plan
    ]
    blue_sign = 1.0 if (blue_xs and (sum(blue_xs) / len(blue_xs)) > cx) else -1.0
    red_sign = -blue_sign
    side_sign = {"BLUE": blue_sign, "RED": red_sign}

    def _safe_xy(xy: tuple[float, float], r: float = 0.52) -> list[float]:
        pos, _ = cg.push_out_of_polygons_and_boundary(xy, r, 0.05, 0.70, polygons, boundary)
        return [round(float(pos[0]), 3), round(float(pos[1]), 3)]

    def _bumper_parts(xy: tuple[float, float]) -> dict[str, dict[str, Any]]:
        x, y = xy
        plan = [[x - 0.42, y - 0.42], [x + 0.42, y - 0.42], [x + 0.42, y + 0.42], [x - 0.42, y + 0.42]]
        return {"ROBOT": {"plan": plan}, "BUMPERS": {"plan": plan}}

    lim = _extract_limits(answers_doc, field=field)
    is_front_op = _is_primary_front_opening(field, answers_doc, season=season)
    piece_radius_m = max(0.05, 0.5 * float(lim.get("piece_size_m", 0.18)))

    sup_info = cg.extract_season_supplies(season, field)
    staffed_sups = tuple(sup_info.get("staffed_supplies", ()))

    bot_width_m = float(lim["frame_side_m"]) + 0.16
    compiled_graph = compile_field_graph(
        field,
        clearance_m=0.04,
        supplies=staffed_sups,
        bot_width_m=bot_width_m,
    )
    val_env = BotEnvelope(
        width_m=bot_width_m,
        upright_height_m=float(lim["stowed_height_m"]),
        clearance_m=float(lim.get("ground_clearance_m", 0.05)),
        max_grade_deg=35.0,
        speed_mps=4.4,
    )
    val_report = validate_corridor_graph(compiled_graph, val_env)
    if not val_report.valid and val_report.node_count > 0:
        print(
            f"seed_cast: warning: corridor graph validation issues: blocked={val_report.blocked_edges}, "
            f"disconnected={val_report.disconnected_nodes}, ramps={val_report.ramp_issues}",
            file=sys.stderr,
        )
    corridor_graph = corridor_graph_to_dict(compiled_graph)

    seed_out_port = OutputPortSpec(
        "out", "front", "ranged", 0.32,
        release_height_m=min(0.55, float(lim["stowed_height_m"])),
        launch_speed_min_mps=(4.5 if is_front_op else 5.0),
        launch_speed_max_mps=(12.5 if is_front_op else 10.5),
        elev_min_rad=radians(28.0 if is_front_op else 45.0),
        elev_max_rad=radians(65.0 if is_front_op else 72.0),
    )
    intuited_after = cg.intuit_after_score_by_opening(season, field, staffed_sups) if hasattr(cg, "intuit_after_score_by_opening") else {}
    if not intuited_after:
        intuited_after = intuit_after_score_by_opening(season, field, staffed_sups)
    launch_guards = extract_launch_zone_guards(season, field)
    detectors_by_asm: dict[tuple[str, str, int], str] = {}
    for it in items:
        if isinstance(it.alliance, Alliance):
            side = it.alliance.name.lower()
            al_name = it.alliance.name
        else:
            side = "none"
            al_name = "NONE"
        key = f"{it.of} {side} {it.copy}"
        try:
            info = passage_stage_roles(season, key, geometry=field)
        except (ValueError, TypeError, KeyError, AttributeError):
            continue
        for st in info.get("stages") or ():
            if st["role"] == "DETECTOR":
                detectors_by_asm.setdefault((st["assembly"], al_name, it.copy), key)
    for th in season.of_type(Thing):
        th_id = getattr(th, "id", "")
        if not isinstance(th_id, str) or not th_id.startswith("thing."):
            continue
        sides = (
            (("blue", "BLUE"), ("red", "RED"))
            if getattr(th, "belongs", None) is Belonging.EACH_ALLIANCE
            else (("none", "NONE"),)
        )
        for side, al_name in sides:
            key = f"{th_id} {side} 1"
            try:
                info = passage_stage_roles(season, key, geometry=field)
            except (ValueError, TypeError, KeyError, AttributeError):
                continue
            for st in info.get("stages") or ():
                if st["role"] == "DETECTOR":
                    detectors_by_asm.setdefault((st["assembly"], al_name, 1), key)

    def _sensor_for_key(key: str, al: str, copy_idx: int) -> str | None:
        try:
            info = passage_stage_roles(season, key, geometry=field)
            for st in info.get("stages") or ():
                if st["role"] == "ENTRY":
                    sk = (
                        detectors_by_asm.get((st["assembly"], al, copy_idx))
                        or detectors_by_asm.get((st["assembly"], "NONE", copy_idx))
                        or detectors_by_asm.get((st["assembly"], "NONE", 1))
                    )
                    if sk:
                        return sk
        except (ValueError, TypeError, KeyError, AttributeError):
            pass
        return None

    def _low_slot_poses(tgt: ScoringTargetSpec) -> list[list[float]]:
        n_vec = tgt.opening_normal
        if n_vec is None:
            return []
        nx, ny, nz = float(n_vec[0]), float(n_vec[1]), float(n_vec[2])
        hn = hypot(nx, ny)
        if not (hn > 0.5 and abs(nz) < 0.12 and tgt.center_xyz[2] < 1.35):
            return []
        ox, oy, _ = tgt.center_xyz
        ax, ay = -nx / hn, -ny / hn
        tx, ty = -ay, ax
        key = tgt.opening_key
        al = tgt.alliance
        out_poses: list[list[float]] = []
        for dist_s, lat_s in ((d, lat) for d in (0.75, 0.95, 1.15, 1.40) for lat in (0.0, 0.45, -0.45)):
            cand = _safe_xy((ox + ax * dist_s + tx * lat_s, oy + ay * dist_s + ty * lat_s), r=0.45)
            if launch_guards and not launch_zone_allows(launch_guards, al, key, _bumper_parts((cand[0], cand[1]))):
                continue
            if any(hypot(cand[0] - p[0], cand[1] - p[1]) < 0.85 for p in out_poses):
                continue
            mdx, mdy = ox - cand[0], oy - cand[1]
            mdn = hypot(mdx, mdy) or 1.0
            reach_step = min(0.45, max(0.0, mdn - 0.15))
            shot_yaw = atan2(mdy, mdx)
            muzzle = (cand[0] + (mdx / mdn) * reach_step, cand[1] + (mdy / mdn) * reach_step, seed_out_port.release_height_m)
            chk = check_ballistic_clearance(
                muzzle, tgt.center_xyz, seed_out_port,
                piece_radius_m=piece_radius_m,
                field_obstacles=polygons,
                target_thing_id=key.split(" ", 1)[0] if key else None,
                opening_normal=tgt.opening_normal,
                rim_outer_radius_m=tgt.rim_outer_radius_m or None,
                rim_clearance_m=tgt.rim_clearance_m or None,
                robot_yaw_rad=shot_yaw,
                check_yaw=False,
            )
            if chk.feasible:
                out_poses.append(cand)
                if len(out_poses) >= 3:
                    break
        return out_poses

    def _is_in_field_xy(xy: tuple[float, float] | list[float], max_outside_m: float = 0.0) -> bool:
        x, y = float(xy[0]), float(xy[1])
        if not (isfinite(x) and isfinite(y)):
            return False
        if len(boundary) < 3:
            return True
        if point_in_polygon((x, y), boundary):
            return True
        if max_outside_m <= 0.0:
            return False
        from frc_design_kernel.geometry import distance_to_polygon

        return distance_to_polygon(x, y, boundary) <= max_outside_m

    def _target_to_dict(tgt: ScoringTargetSpec) -> dict[str, Any]:
        ox, oy, oz = tgt.center_xyz
        shoot_poses = _low_slot_poses(tgt)
        if not shoot_poses:
            shoot_poses = [[round(float(p[0]), 3), round(float(p[1]), 3)] for p in tgt.shoot_poses_xy if isfinite(float(p[0])) and isfinite(float(p[1]))]
        if not shoot_poses and tgt.shoot_xy and isfinite(float(tgt.shoot_xy[0])) and isfinite(float(tgt.shoot_xy[1])):
            shoot_poses = [[round(float(tgt.shoot_xy[0]), 3), round(float(tgt.shoot_xy[1]), 3)]]
        if not shoot_poses:
            shoot_poses = [_safe_xy((ox + (1.8 if ox < cx else -1.8), oy))]
        if len(boundary) >= 3:
            shoot_poses = [
                p if _is_in_field_xy(p, 0.0) else _safe_xy((p[0], p[1]), r=0.45)
                for p in shoot_poses
            ]
        entry: dict[str, Any] = {
            "centerXYZ": [round(float(ox), 3), round(float(oy), 3), round(float(oz), 3)],
            "shootXY": shoot_poses[0],
            "priority": round(float(tgt.priority), 2),
        }
        if tgt.mode != "ranged":
            entry["mode"] = tgt.mode
        if tgt.opening_key:
            entry["openingKey"] = tgt.opening_key
            parts_k = tgt.opening_key.split()
            copy_idx = int(parts_k[2]) if len(parts_k) >= 3 and parts_k[2].isdigit() else 1
            sk = tgt.sensor_key or _sensor_for_key(tgt.opening_key, tgt.alliance, copy_idx)
            if sk:
                entry["sensorKey"] = sk
            after_sc = tgt.after_score or intuited_after.get((parts_k[0], tgt.alliance), "")
            if after_sc:
                entry["afterScore"] = after_sc
        if tgt.support_key:
            entry["supportKey"] = tgt.support_key
            entry.setdefault("afterScore", tgt.after_score or "rest")
        if tgt.piece_kinds:
            entry["pieceKinds"] = list(tgt.piece_kinds)
        if len(shoot_poses) >= 2:
            entry["shootPosesXY"] = shoot_poses
        return entry

    discovered = discover_scoring_targets_from_field(season, field, graph=compiled_graph)
    targets_by_al: dict[str, list[dict[str, Any]]] = {"BLUE": [], "RED": []}
    for tgt in discovered:
        ox, oy, oz = tgt.center_xyz
        if not (isfinite(float(ox)) and isfinite(float(oy)) and isfinite(float(oz))):
            continue
        if len(boundary) >= 3 and not _is_in_field_xy((ox, oy), max_outside_m=0.60):
            continue
        if tgt.alliance in targets_by_al:
            targets_by_al[tgt.alliance].append(_target_to_dict(tgt))

    # Duck-typed FakeField fallback when rule-backed discovery finds no openings for an alliance.
    for al in ("BLUE", "RED"):
        if targets_by_al[al]:
            continue
        for it in items:
            if it.kind != GeometryKind.OPENING or not isinstance(it.alliance, Alliance) or it.alliance.name != al:
                continue
            if not str(it.of).startswith("thing."):
                continue
            if any(tok in it.of for tok in ("chute", "outpost", "source", "station", "tape")):
                continue
            center = _item_center_xyz(it)
            if center is None:
                continue
            ox, oy, oz = center
            key = f"{it.of} {al.lower()} {it.copy}"
            base_tgt = ScoringTargetSpec(alliance=al, opening_key=key, center_xyz=(ox, oy, max(0.3, oz)), shoot_xy=(ox, oy))
            hydrated_tgt, _ = _hydrate_one_target_opening(field, base_tgt, piece_radius_m, intuited_after)
            ref_bot = ConceptRobotSpec(
                "seed", "Seed", float(lim["frame_side_m"]), float(lim["frame_side_m"]), 0.08,
                float(lim["stowed_height_m"]), float(lim["max_height_m"]), 0.25, 45.0,
                4.4, 4.5, 5.0, int(lim["cycler_cap"]), 0.15,
                (IntakePortSpec("in", "front", 0.55, 0.16, 0.7, 0.3),),
                (seed_out_port,),
            )
            sampled = sample_feasible_launch_poses(hydrated_tgt, ref_bot, field, compiled_graph, max_poses=4)
            s_xys = tuple((p[0], p[1]) for p in sampled)
            if s_xys:
                hydrated_tgt = ScoringTargetSpec(
                    alliance=hydrated_tgt.alliance,
                    opening_key=hydrated_tgt.opening_key,
                    center_xyz=hydrated_tgt.center_xyz,
                    shoot_xy=s_xys[0],
                    shoot_poses_xy=s_xys,
                    opening_normal=hydrated_tgt.opening_normal,
                    rim_outer_radius_m=hydrated_tgt.rim_outer_radius_m,
                    rim_clearance_m=hydrated_tgt.rim_clearance_m,
                    after_score=hydrated_tgt.after_score,
                )
            targets_by_al[al].append(_target_to_dict(hydrated_tgt))

    try:
        discovered_endgame = discover_endgame_targets(season, field)
    except Exception:
        discovered_endgame = {}
    banking_targets: dict[str, list[dict[str, Any]]] = {}
    effective_route_modes = (
        tuple(route_modes)
        if route_modes
        else (("bank", "feed") if _has_store_banking_route(season) else ())
    )
    if effective_route_modes:
        _, discovered_bank = extract_season_human_routes(season, field, route_modes=list(effective_route_modes))
        for bt in discovered_bank:
            entry_bt: dict[str, Any] = {
                "routeId": bt.route_id,
                "key": bt.key,
                "openingKey": bt.opening_key,
                "openingThrough": [round(float(c), 4) for c in bt.opening_through],
                "approachXY": _safe_xy(bt.approach_xy, r=0.45),
                "dropXYZ": [round(float(c), 4) for c in bt.drop_xyz],
                "capacityPieces": int(bt.capacity_pieces),
            }
            if bt.during_periods:
                entry_bt["duringPeriods"] = list(bt.during_periods)
            if bt.lane_drops_xyz:
                entry_bt["laneDropsXYZ"] = [[round(float(c), 4) for c in pt] for pt in bt.lane_drops_xyz]
            banking_targets.setdefault(bt.alliance, []).append(entry_bt)

    scoring_targets: dict[str, Any] = {}
    endgame_targets: dict[str, Any] = {}
    for al in ("BLUE", "RED"):
        al_sign = side_sign[al]
        combined = list(targets_by_al[al])
        combined.sort(key=lambda t: (-float(t.get("priority", 1.0)), str(t.get("openingKey") or t.get("supportKey") or "")))
        if combined:
            combined[0]["ferryXY"] = _safe_xy((cx + al_sign * 0.55 * hx, cy + 0.35 * hy))
            scoring_targets[al] = combined[0] if len(combined) == 1 else combined

        if discovered_endgame.get(al):
            native_eg_list: list[dict[str, Any]] = []
            for eg_spec in discovered_endgame[al]:
                ax, ay = _safe_xy(eg_spec.approach_xy, r=0.45)
                eg_dict: dict[str, Any] = {
                    "key": eg_spec.key,
                    "approachXY": [ax, ay],
                    "targetXYZ": [round(float(c), 4) for c in eg_spec.target_xyz],
                    "periods": list(eg_spec.periods),
                    "pointsByPeriod": {str(k): float(v) for k, v in eg_spec.points_by_period.items()},
                    "minReachHeightM": round(float(eg_spec.min_reach_height_m), 4),
                    "stepReachM": round(float(eg_spec.step_reach_m), 4),
                    "requiredBumperBottomM": round(float(eg_spec.required_bumper_bottom_m), 4),
                    "liftBodyBottomM": round(float(eg_spec.lift_body_bottom_m), 4),
                    "levelRank": int(eg_spec.level_rank),
                }
                if eg_spec.ends_xyz:
                    eg_dict["endsXYZ"] = [[round(float(c), 4) for c in pt] for pt in eg_spec.ends_xyz]
                if eg_spec.approach_poses_xy:
                    eg_dict["approachPosesXY"] = [_safe_xy(pt, r=0.45) for pt in eg_spec.approach_poses_xy]
                if eg_spec.award_ids:
                    eg_dict["awardIds"] = list(eg_spec.award_ids)
                if eg_spec.ladder_keys:
                    eg_dict["ladderKeys"] = list(eg_spec.ladder_keys)
                native_eg_list.append(eg_dict)
            endgame_targets[al] = native_eg_list
            continue

        # Discover award-backed robot endgame climb/support Thing IDs from native rules (FakeField fallback).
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
            endgame_targets[al] = eg_list

    start_support_things = _discover_match_start_support_thing_ids(season)
    forbidden_start_zones = _discover_match_start_forbidden_zone_ids(season)
    start_wall_targets = _discover_start_wall_targets(season, field)
    start_wall_thing_ids = {
        str(tgt.key).split(" ", 1)[0]
        for targets in start_wall_targets.values()
        for tgt in targets
        if getattr(tgt, "key", "")
    }
    if start_wall_thing_ids:
        start_support_things = start_support_things - start_wall_thing_ids
    robots_per = max(1, int(round(_si((answers_doc.get("clock") or {}).get("robots_per_alliance"), 3.0) or 3.0)))
    robots: list[dict[str, Any]] = []
    for al in ("BLUE", "RED"):
        al_sign = side_sign[al]
        wall_targets = start_wall_targets.get(al, ())
        support_polys = [
            [(float(p[0]), float(p[1])) for p in pc.plan]
            for it in items
            if it.kind == GeometryKind.SHAPE and isinstance(it.alliance, Alliance) and it.alliance.name == al
            and it.of in start_support_things
            for pc in getattr(it, "pieces", ()) if len(pc.plan) >= 3
        ] if start_support_things else []
        forbidden_polys = [
            [(float(p[0]), float(p[1])) for p in pc.plan]
            for it in items
            if it.kind == GeometryKind.SHAPE and isinstance(it.alliance, Alliance) and it.alliance.name == al
            and it.of in forbidden_start_zones
            for pc in getattr(it, "pieces", ()) if len(pc.plan) >= 3
        ] if forbidden_start_zones else []
        on_elevated_platform = bool(support_polys)
        wall_cand_pts: list[list[float]] = []
        if wall_targets:
            from frc_design_kernel.trials.start_wall import polygon_distance_2d

            wall_cand_pts = _sample_wall_backed_starts(
                wall_targets,
                al_sign=al_sign,
                min_x=min_x,
                max_x=max_x,
                min_y=min_y,
                max_y=max_y,
                cx=cx,
                bumper_half_m=0.5 * bot_width_m,
                forbidden_polys=forbidden_polys,
                polygons=polygons,
                ramps=ramps,
                boundary=boundary,
                point_in_polygon=point_in_polygon,
                ramp_surface_at=ramp_surface_at,
                polygon_distance_2d=polygon_distance_2d,
                is_in_field_xy=_is_in_field_xy,
            )
        start_polys = support_polys if on_elevated_platform else [
            [(float(p[0]), float(p[1])) for p in pc.plan]
            for it in items
            if it.kind == GeometryKind.SHAPE and isinstance(it.alliance, Alliance) and it.alliance.name == al
            and it.of in match_start_zones
            for pc in getattr(it, "pieces", ()) if len(pc.plan) >= 3
        ]
        if len(wall_cand_pts) >= robots_per:
            cand_pts = wall_cand_pts
        elif start_polys:
            sxs = [p[0] for poly in start_polys for p in poly]
            sys_ = [p[1] for poly in start_polys for p in poly]
            min_sx, max_sx = min(sxs), max(sxs)
            base_x = 0.5 * (min_sx + max_sx)
            is_wide_zone = (max_sx - min_sx) >= 0.50
            sample_x = base_x if is_wide_zone else (base_x + al_sign * 0.22)
            y_lo, y_hi = min(sys_) + 0.48, max(sys_) - 0.48
            # Sample candidates strictly legal for starting zone/line and clear of ramps/obstacles.
            cand_pts: list[list[float]] = []
            if not is_wide_zone:
                for k in range(49):
                    yk = y_lo + (k / 48.0) * max(0.1, y_hi - y_lo)
                    sx_safe = _safe_xy((sample_x, yk), r=0.48)
                    if hypot(sx_safe[0] - sample_x, sx_safe[1] - yk) > 0.08:
                        continue
                    if not on_elevated_platform and ramps and ramp_surface_at((sx_safe[0], sx_safe[1]), ramps, 0.05)[0] > 0.0:
                        continue
                    if forbidden_polys and any(point_in_polygon((sx_safe[0], sx_safe[1]), fp) for fp in forbidden_polys):
                        continue
                    if not (sx_safe[0] - 0.38 <= max_sx and sx_safe[0] + 0.38 >= min_sx):
                        continue
                    cand_pts.append(sx_safe)
            else:
                # Sample a 2D interior grid per polygon so diagonal/multi-polygon start zones keep robots well separated.
                center_only_pts: list[list[float]] = []
                for poly in start_polys:
                    pxs = [p[0] for p in poly]
                    pys = [p[1] for p in poly]
                    pad_m = 0.45
                    px0, px1 = min(pxs) + pad_m, max(pxs) - pad_m
                    py0, py1 = min(pys) + pad_m, max(pys) - pad_m
                    if px1 < px0 or py1 < py0:
                        if on_elevated_platform:
                            mx, my = 0.5 * (min(pxs) + max(pxs)), 0.5 * (min(pys) + max(pys))
                            if point_in_polygon((mx, my), poly):
                                center_only_pts.append([round(mx, 3), round(my, 3)])
                        continue
                    nx_steps = max(1, min(9, int((px1 - px0) / 0.35) + 1))
                    ny_steps = max(1, min(9, int((py1 - py0) / 0.35) + 1))
                    for ix in range(nx_steps):
                        xk = px0 + (0.5 if nx_steps == 1 else ix / (nx_steps - 1)) * (px1 - px0)
                        for iy in range(ny_steps):
                            yk = py0 + (0.5 if ny_steps == 1 else iy / (ny_steps - 1)) * (py1 - py0)
                            if on_elevated_platform:
                                sx_safe = [round(xk, 3), round(yk, 3)]
                            else:
                                sx_safe = _safe_xy((xk, yk), r=0.48)
                                if hypot(sx_safe[0] - xk, sx_safe[1] - yk) > 0.08:
                                    continue
                                if ramps and ramp_surface_at((sx_safe[0], sx_safe[1]), ramps, 0.05)[0] > 0.0:
                                    continue
                            if forbidden_polys and any(point_in_polygon((sx_safe[0], sx_safe[1]), fp) for fp in forbidden_polys):
                                continue
                            corners = (
                                (sx_safe[0] - 0.44, sx_safe[1] - 0.44),
                                (sx_safe[0] + 0.44, sx_safe[1] - 0.44),
                                (sx_safe[0] + 0.44, sx_safe[1] + 0.44),
                                (sx_safe[0] - 0.44, sx_safe[1] + 0.44),
                            )
                            if all(any(point_in_polygon(c, p) for p in start_polys) for c in corners):
                                cand_pts.append(sx_safe)
                            elif on_elevated_platform and any(point_in_polygon((sx_safe[0], sx_safe[1]), p) for p in start_polys):
                                center_only_pts.append(sx_safe)
                if len(cand_pts) < robots_per and center_only_pts:
                    seen_cp = {(round(p[0], 3), round(p[1], 3)) for p in cand_pts}
                    for cp in center_only_pts:
                        key_cp = (round(cp[0], 3), round(cp[1], 3))
                        if key_cp not in seen_cp:
                            cand_pts.append(cp)
                            seen_cp.add(key_cp)
                cand_pts.sort(key=lambda pt: (pt[1], pt[0]))
            if len(cand_pts) < robots_per:
                cand_pts = [
                    _safe_xy((base_x, y_lo + ((slot / (robots_per + 1)) if robots_per > 1 else 0.5) * max(0.1, y_hi - y_lo)), r=0.48)
                    for slot in range(1, robots_per + 1)
                ]
        else:
            base_x = cx + al_sign * 0.62 * hx
            y_lo, y_hi = cy - hy * 0.55, cy + hy * 0.55
            cand_pts = []
            for slot in range(1, robots_per + 1):
                cand = _safe_xy((base_x, y_lo + ((slot / (robots_per + 1)) if robots_per > 1 else 0.5) * max(0.1, y_hi - y_lo)), r=0.48)
                if forbidden_polys and any(point_in_polygon((cand[0], cand[1]), fp) for fp in forbidden_polys):
                    cand = _safe_xy((cx + al_sign * 0.72 * hx, cand[1]), r=0.48)
                cand_pts.append(cand)
        # Select robots_per distinct positions maximizing pairwise separation and vertical span, ordered bottom-to-top.
        picked = _pick_spread_start_points(cand_pts, robots_per)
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
        "initialPlacements": "season",
        "scoringTargets": scoring_targets,
    }
    if route_modes or banking_targets:
        scenario["routeModes"] = list(effective_route_modes)
    if banking_targets:
        scenario["bankingTargets"] = banking_targets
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
    parser.add_argument("--route-mode", action="append", default=[], dest="route_modes", help="Optional human/banking route mode(s) to discover")
    parser.add_argument("--drive-type", choices=DRIVE_TYPES, default="swerve", help="Drivetrain type for seeded starter bots (default: swerve)")
    args = parser.parse_args(argv)

    from game_model.answers import answers
    from game_model.cli import INSTALLED, load
    from game_model.geometry import season_geometry

    p = Path(args.season)
    season = load(args.season) if (args.season == "example" or p.exists()) else load(f"{INSTALLED}{args.season}")
    answers_doc = answers(season)
    field = season_geometry(season)
    resolved_areas = list(args.areas) if args.areas else _extract_floor_area_keys(field, answers_doc)
    files = seed_cast_from_answers(answers_doc, resolved_areas, field=field, season=season, drive_type=args.drive_type)
    if field is not None and not p.exists() and args.season != "example":
        files.update(build_starter_scenario_and_graph(
            args.season, season, field, answers_doc, resolved_areas,
            route_modes=args.route_modes or None,
        ))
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
