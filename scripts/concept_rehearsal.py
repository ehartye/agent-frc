"""Thin coding-agent runner for two-tier concept match rehearsals, ecosystems and behavior inspection.

Converts ``frc-design-kernel/concept@1`` JSON (Pattern 1 per-quantity units) to SI ``ConceptRobotSpec``,
loads reusable project ``behaviors/*.json``, ``custom_behaviors/*.py``, ``drivers/*.json`` (or presets),
and ``ecosystems/*.json`` (``agent-frc/concept-ecosystem@1``), calls ``frc_design_kernel.trials``,
attaches student-facing ``bottleneckHint`` coaching strings from numeric ``timeBuckets``,
supports ``<2s`` ``inspect-behavior`` timelines, and packs the self-contained 3D replay viewer.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor
import copy
import gzip
import hashlib
import inspect
import json
import math
from math import pi
import os
from pathlib import Path
import re
import shutil
import sys
from typing import Any

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)


class ScenarioConfigError(ValueError):
    """Raised when a concept-rehearsal scenario JSON is invalid or uses the retired planar format."""


def validate_scenario_dict(cfg: Any, scenario_path: Path) -> dict[str, Any]:
    """Validate required concept-rehearsal scenario keys and reject retired planar scenarios cleanly."""
    if not isinstance(cfg, dict):
        raise ScenarioConfigError(f"{scenario_path}: scenario file must be a JSON object.")
    robots = cfg.get("robots")
    is_retired_planar = (
        "supplies" in cfg
        or "targets" in cfg
        or (isinstance(robots, list) and any(isinstance(r, dict) and "program" in r and "bot" not in r for r in robots))
    )
    if is_retired_planar:
        raise ScenarioConfigError(
            f"{scenario_path}: this scenario uses the retired planar Field Lab schema (supplies/targets/program). "
            "Migrate to concept-rehearsal keys: id, season (or seasonSnapshot + fieldGeometryDir), corridorGraph, "
            "robots[].{id,alliance,slot,bot,behavior,startXY}, stock, scoringTargets, optional endgameTargets and "
            "physicalEvents. See docs/kickoff-field-lab.md."
        )
    missing = [k for k in ("id", "corridorGraph", "robots") if not cfg.get(k)]
    if not cfg.get("season") and not (cfg.get("seasonSnapshot") and cfg.get("fieldGeometryDir")):
        missing.append("season (or seasonSnapshot + fieldGeometryDir)")
    if missing:
        raise ScenarioConfigError(f"{scenario_path}: scenario is missing required keys: {', '.join(missing)}.")
    return cfg

REPO_ROOT = Path(__file__).resolve().parents[1]
VIEWER_TEMPLATE_DIR = REPO_ROOT / "templates" / "concept-replay"
FONTS_TEMPLATE_DIR = REPO_ROOT / "templates" / "preliminary-review-fonts"
DRIVER_PRESETS = frozenset({"elite", "veteran", "rookie", "erratic"})
_DRIVER_ALIASES = {"novice": "rookie", "standard": "veteran", "experienced": "elite"}

import threading

from concept_rehearsal_coaching import (
    _check_graph_connectivity,
    _infer_decline_reasons,
    _load_alliance_doc,
    _load_ecosystem,
    _parse_slot_swaps,
    _remap_policy_for_alliance,
    _resolve_driver,
    apply_dot_override,
    attach_coaching_hints,
    bottleneck_hint_from_buckets,
    concept_bot_to_si_spec,
    drivetrain_advisories_for_raw,
    drivetrain_advisories_for_robots,
    parse_scalar,
)
from concept_rehearsal_field import (
    _build_scoring_target_map,
    _closed_loop,
    _extract_phases,
    _extract_season_limits,
    _extract_viewer_field_assets,
    _field_cache_dir,
    _maybe_hydrate_field_cad,
    _point_in_poly,
    _poly_area_abs,
    _poly_centroid,
    _read_cad_sha256,
    _resolve_scenario_cad_map,
    _resolve_season_cad_map,
    _resolve_season_ref_cad_map,
    _resolve_target_alliance,
    _sanitize_json,
)
from concept_rehearsal_replay import (
    FONTS_TEMPLATE_DIR,
    VIEWER_TEMPLATE_DIR,
    _award_points_for_achievement,
    _build_ordered_stock,
    _build_replay_events,
    _build_robot_specs_and_candidates,
    _build_score_timeline,
    _compute_hopper_bounds_for_spec,
    _copy_viewer_assets,
    _enrich_ai_frames,
    _parse_check_time,
    _reconstruct_custody,
    _violation_time,
    attribute_match_incidents,
    enrich_replay_trace,
    pack_replay_viewer,
    refresh_replay_viewer,
)

def _norm_piece_tok(name: str) -> str:
    return "-".join(str(name).strip().lower().removeprefix("piece.").replace("_", " ").split())


def _uses_season_preload(cfg: dict[str, Any]) -> bool:
    raw = cfg.get("preload")
    if raw == "season":
        return True
    if isinstance(raw, dict) and any(v == "season" for v in raw.values()):
        return True
    for row in (cfg.get("robots") or ()):
        if isinstance(row, dict) and row.get("preload") == "season":
            return True
    return False


def _select_season_preload_for_robot(spec: Any, season_sup: dict[str, Any] | None) -> tuple[str, int] | None:
    if not season_sup:
        return None
    raw_opts = season_sup.get("preload_options")
    raw_cap = season_sup.get("preload_cap")
    options: list[tuple[str, int]] = []
    if raw_opts:
        default_cap = int(raw_cap) if raw_cap is not None else 1
        for kind, cap in raw_opts:
            if isinstance(kind, str) and kind.strip():
                eff_cap = int(cap) if cap is not None else default_cap
                if eff_cap > 0:
                    options.append((kind.strip(), eff_cap))
    elif season_sup.get("preload"):
        p_kind, p_cap = season_sup["preload"]
        if isinstance(p_kind, str) and p_kind.strip() and int(p_cap) > 0:
            options.append((p_kind.strip(), int(p_cap)))
    if not options:
        return None

    cap_ceiling = int(raw_cap) if (raw_cap is not None and int(raw_cap) > 0) else None
    compatible = [
        (kind, min(cap, cap_ceiling) if cap_ceiling is not None else cap)
        for kind, cap in options
        if spec.can_hold_piece(kind, ()) and spec.can_output_piece(kind)
    ]
    if not compatible:
        return None

    # Prioritize the robot's primary output piece order when compatible.
    preferred_toks: list[str] = []
    for out_port in (getattr(spec, "outputs", ()) or ()):
        for p in (getattr(out_port, "pieces", ()) or ()):
            tok = _norm_piece_tok(p)
            if tok and tok not in preferred_toks:
                preferred_toks.append(tok)
    if preferred_toks:
        for tok in preferred_toks:
            for kind, cap in compatible:
                if _norm_piece_tok(kind) == tok:
                    return (kind, max(0, int(cap)))
    kind, cap = compatible[0]
    return (kind, max(0, int(cap)))


def _apply_per_robot_preloads(
    robots: list[Any],
    stock_list: list[Any],
    cfg: dict[str, Any],
    robot_preload_overrides: dict[str, Any],
    season_sup: dict[str, Any] | None,
    StockSeed: Any,
    RobotEntry: Any,
) -> list[Any]:
    cfg_preload = cfg.get("preload")
    preload_map = cfg_preload if isinstance(cfg_preload, dict) else None
    updated_robots: list[Any] = []
    for r in robots:
        if r.preload_ids:
            updated_robots.append(r)
            continue
        if r.id in robot_preload_overrides:
            directive = robot_preload_overrides[r.id]
        elif preload_map is not None:
            if r.id in preload_map:
                directive = preload_map[r.id]
            elif "*" in preload_map:
                directive = preload_map["*"]
            else:
                directive = None
        elif cfg_preload == "season":
            directive = "season"
        else:
            directive = None

        if directive is None or directive is False or directive == "" or directive == "none":
            updated_robots.append(r)
            continue

        chosen_kinds: list[str] = []
        if directive == "season":
            picked = _select_season_preload_for_robot(r.spec, season_sup)
            if picked is not None:
                p_kind, p_cap = picked
                held: list[str] = []
                n_max = min(int(p_cap), int(r.spec.capacity))
                while len(held) < n_max and r.spec.can_hold_piece(p_kind, held):
                    chosen_kinds.append(p_kind)
                    held.append(p_kind)
        else:
            if isinstance(directive, str):
                requested = [directive.strip()]
            elif isinstance(directive, (list, tuple)):
                requested = [str(x).strip() for x in directive if str(x).strip()]
            else:
                raise ScenarioConfigError(f"Invalid preload directive for robot {r.id!r}: {directive!r}")
            held = []
            for p_kind in requested:
                if len(held) >= int(r.spec.capacity):
                    break
                if not r.spec.can_hold_piece(p_kind, held):
                    raise ScenarioConfigError(
                        f"Explicit preload {p_kind!r} exceeds capacity or is incompatible with robot {r.id!r}."
                    )
                if not r.spec.can_output_piece(p_kind):
                    raise ScenarioConfigError(
                        f"Explicit preload {p_kind!r} cannot be output by robot {r.id!r}."
                    )
                chosen_kinds.append(p_kind)
                held.append(p_kind)

        if not chosen_kinds:
            updated_robots.append(r)
            continue
        pids: list[str] = []
        for k, p_kind in enumerate(chosen_kinds):
            pid = f"preload-{r.id.lower()}-{k + 1}"
            pids.append(pid)
            stock_list.append(StockSeed(pid, p_kind, (r.start_xy[0], r.start_xy[1], 0.25), ""))
        updated_robots.append(RobotEntry(
            id=r.id, alliance=r.alliance, slot=r.slot, spec=r.spec, policy=r.policy,
            start_xy=r.start_xy, start_yaw_rad=r.start_yaw_rad, driver=r.driver, preload_ids=tuple(pids),
        ))
    return updated_robots


def _parse_initial_placements(
    cfg: dict[str, Any],
    season: Any,
    field: Any,
    scenario_path: Path,
    season_sup: dict[str, Any] | None = None,
) -> tuple[Any, ...]:
    raw_ip = cfg.get("initialPlacements")
    if raw_ip is None or raw_ip == [] or raw_ip is False:
        return ()
    if raw_ip == "season":
        if season_sup is not None and "initial_placements" in season_sup:
            return tuple(season_sup["initial_placements"] or ())
        from frc_design_kernel.trials.concept_preloads import extract_season_initial_placements
        return tuple(extract_season_initial_placements(season, field) or ())
    if not isinstance(raw_ip, list):
        raise ScenarioConfigError(
            f"{scenario_path}: initialPlacements must be 'season' or an array of placement objects."
        )
    from frc_design_kernel.trials.concept_preloads import InitialPlacementSpec
    out: list[Any] = []
    for idx, item in enumerate(raw_ip):
        if not isinstance(item, dict):
            raise ScenarioConfigError(f"{scenario_path}: initialPlacements[{idx}] must be an object.")
        out.append(InitialPlacementSpec(
            alliance=str(item.get("alliance", "")).upper(),
            support_key=str(item.get("supportKey", "")),
            piece_kind=str(item.get("pieceKind", "")),
            count=int(item.get("count", 1)),
            scored=bool(item.get("scored", True)),
            state_id=str(item.get("stateId", "")),
            state_holds=bool(item.get("stateHolds", True)),
        ))
    return tuple(out)


def _parse_scoring_target(alliance: str, v: dict[str, Any], ScoringTargetSpec):
    poses = tuple((float(p[0]), float(p[1])) for p in (v.get("shootPosesXY") or ()))
    shoot_xy = (float(v["shootXY"][0]), float(v["shootXY"][1])) if v.get("shootXY") else (poses[0] if poses else (0.0, 0.0))
    y_band = v.get("returnYBandM")
    return ScoringTargetSpec(
        alliance=alliance,
        opening_key=str(v.get("openingKey", "")),
        center_xyz=tuple(float(x) for x in v["centerXYZ"]),
        shoot_xy=shoot_xy,
        sensor_key=str(v.get("sensorKey", "")),
        ferry_xy=(float(v["ferryXY"][0]), float(v["ferryXY"][1])) if v.get("ferryXY") else None,
        return_x_m=float(v.get("returnXM", 0.0)),
        shoot_zone_min_x_m=float(v["shootZoneMinXM"]) if v.get("shootZoneMinXM") is not None else None,
        mode=str(v.get("mode", "ranged")),
        support_key=str(v.get("supportKey", "")),
        zone_key=str(v.get("zoneKey", "")),
        piece_kinds=tuple(str(pk) for pk in (v.get("pieceKinds") or ())),
        shoot_poses_xy=poses,
        after_score=str(v.get("afterScore", "")),
        return_y_band_m=(float(y_band[0]), float(y_band[1])) if y_band else (-1.1, 1.1),
        max_pieces=int(v["maxPieces"]) if v.get("maxPieces") is not None else None,
        priority=float(v.get("priority", 1.0)),
        target_id=str(v.get("id", "")),
    )


def _parse_endgame_target(alliance: str, v: dict[str, Any], EndgameTargetSpec):
    poses = tuple((float(p[0]), float(p[1])) for p in (v.get("approachPosesXY") or ()))
    approach_xy = (float(v["approachXY"][0]), float(v["approachXY"][1])) if v.get("approachXY") else (poses[0] if poses else (0.0, 0.0))
    t_xyz = v.get("targetXYZ") or v.get("centerXYZ") or [approach_xy[0], approach_xy[1], 1.0]
    raw_pbp = v.get("pointsByPeriod") or {}
    points_by_period = {str(k).upper(): float(val) for k, val in raw_pbp.items()} if isinstance(raw_pbp, dict) else {}
    raw_periods = v.get("periods")
    periods = tuple(str(p).upper() for p in raw_periods) if isinstance(raw_periods, (list, tuple)) and raw_periods else ("TELEOP",)
    return EndgameTargetSpec(
        alliance=alliance,
        key=str(v["key"]),
        approach_xy=approach_xy,
        target_xyz=tuple(float(x) for x in t_xyz),
        ends_xyz=tuple(tuple(float(c) for c in pt) for pt in v["endsXYZ"]) if v.get("endsXYZ") else None,
        approach_poses_xy=poses,
        award_ids=tuple(str(a) for a in (v.get("awardIds") or ())),
        periods=periods,
        points_by_period=points_by_period,
        min_reach_height_m=float(v.get("minReachHeightM", 0.0)),
        step_reach_m=float(v.get("stepReachM", 0.0)),
        ladder_keys=tuple(str(k) for k in (v.get("ladderKeys") or ())),
        required_bumper_bottom_m=float(v.get("requiredBumperBottomM", 0.07)),
        lift_body_bottom_m=float(v.get("liftBodyBottomM", 0.12)),
        level_rank=int(v.get("levelRank", 1)),
    )


def _parse_banking_target(alliance: str, v: dict[str, Any], BankingTargetSpec):
    lane_drops = tuple(tuple(float(c) for c in pt) for pt in (v.get("laneDropsXYZ") or ()))
    return BankingTargetSpec(
        alliance=alliance,
        route_id=str(v.get("routeId", "")),
        key=str(v["key"]),
        opening_key=str(v.get("openingKey", "")),
        opening_through=tuple(float(c) for c in (v.get("openingThrough") or (-1.0, 0.0, 0.0))),
        approach_xy=(float(v["approachXY"][0]), float(v["approachXY"][1])),
        drop_xyz=tuple(float(c) for c in v["dropXYZ"]),
        capacity_pieces=int(v.get("capacityPieces", 25)),
        during_periods=tuple(str(p) for p in (v.get("duringPeriods") or ())),
        lane_drops_xyz=lane_drops,
    )


def _parse_staffed_supply(s: dict[str, Any], StaffedSupplySpec):
    rel_xyz = s.get("releaseXYZ")
    thru = s.get("openingThrough")
    drop = tuple(float(c) for c in s["dropXYZ"])
    cdir = s.get("chuteDirXYZ")
    if cdir:
        chute_dir = tuple(float(c) for c in cdir)
    elif rel_xyz:
        dx, dy = drop[0] - float(rel_xyz[0]), drop[1] - float(rel_xyz[1])
        dn = math.hypot(dx, dy)
        chute_dir = (dx / dn, dy / dn, 0.0) if dn > 1e-4 else (tuple(float(c) for c in thru) if thru else (0.0, 0.0, -1.0))
    elif thru:
        chute_dir = tuple(float(c) for c in thru)
    else:
        chute_dir = (0.0, 0.0, -1.0)
    rack_xyz = tuple(float(c) for c in s["rackXYZ"]) if s.get("rackXYZ") else None
    top_xyz = tuple(float(c) for c in s["chuteTopXYZ"]) if s.get("chuteTopXYZ") else None
    return StaffedSupplySpec(
        supply_id=str(s["id"]),
        alliance=str(s["alliance"]).upper(),
        kind=str(s["kind"]),
        count=int(s.get("count", 24)),
        drop_xyz=drop,
        area=str(s.get("area", "")),
        interval_s=float(s.get("intervalS", 2.0)),
        max_uncollected=int(s.get("maxUncollected", 3)),
        rack_xyz=rack_xyz,
        chute_top_xyz=top_xyz,
        chute_dir_xyz=chute_dir,
        blocked_in_auto=bool(s.get("blockedInAuto", False)),
        station_humans=int(s.get("stationHumans", 1)),
        route_id=str(s.get("routeId", "")),
        route_kind=str(s.get("routeKind", "chute")),
        opening_key=str(s.get("openingKey", "")),
        opening_through=tuple(float(c) for c in thru) if thru else (-1.0, 0.0, 0.0),
        target_key=str(s.get("targetKey", "")),
        throw_success=float(s.get("throwSuccess", 0.70)),
        release_xyz=tuple(float(c) for c in rel_xyz) if rel_xyz else None,
        buffer_key=str(s.get("bufferKey", "")),
    )


def _surface_diagnostics(res: dict[str, Any]) -> None:
    """Ensure peakPitchDeg, missedShots, areaCoverage, and soloCycleReport surface cleanly in summary and summary.matchQc."""
    summary = res.setdefault("summary", {})
    if summary.get("peakPitchDeg") is None:
        frames = res.get("frames") or ()
        peak_deg = 0.0
        saw_pose = False
        for fr in frames:
            if not isinstance(fr, dict):
                continue
            for pose in (fr.get("robotPoses") or {}).values():
                if not isinstance(pose, (list, tuple)) or len(pose) < 7:
                    continue
                qw, qx, qy, qz = float(pose[3]), float(pose[4]), float(pose[5]), float(pose[6])
                norm = math.sqrt(qw * qw + qx * qx + qy * qy + qz * qz) or 1.0
                qx, qy = qx / norm, qy / norm
                cos_tilt = max(-1.0, min(1.0, 1.0 - 2.0 * (qx * qx + qy * qy)))
                tilt_deg = math.degrees(math.acos(cos_tilt))
                if tilt_deg > peak_deg:
                    peak_deg = tilt_deg
                saw_pose = True
        if saw_pose:
            summary["peakPitchDeg"] = round(peak_deg, 2)
    qc = summary.get("matchQc")
    if not isinstance(qc, dict):
        qc = {"passed": True, "status": "PASS", "failureCount": 0, "failures": []}
        summary["matchQc"] = qc
    for key in ("peakPitchDeg", "missedShots", "areaCoverage", "soloCycleReport", "selfHitCount", "shotObstructedBySelf"):
        if key in summary and summary[key] is not None and key not in qc:
            qc[key] = summary[key]
    self_hits = summary.get("selfHitCount")
    if isinstance(self_hits, dict):
        failures = list(qc.get("failures") or ())
        added_self_hit = False
        for rid, raw_cnt in self_hits.items():
            cnt = int(raw_cnt or 0)
            if cnt <= 0:
                continue
            if not any(
                isinstance(f, dict) and f.get("code") == "launcher_self_obstruction" and f.get("robot") == rid
                for f in failures
            ):
                failures.append({
                    "code": "launcher_self_obstruction",
                    "robot": rid,
                    "selfHitCount": cnt,
                    "detail": f"Robot {rid} recorded {cnt} launched piece self-collision(s) with its own hopper, mast, or chassis.",
                })
                added_self_hit = True
        if added_self_hit:
            qc["failures"] = failures
            qc["failureCount"] = len(failures)
            qc["passed"] = False
            qc["status"] = "FAIL"


def run_solo_cycle_isolation(
    res_or_scenario: Any,
    bot_id: str = "B1",
    *,
    mode: str = "physics3d",
    seconds: float = 166.0,
    seed: int = 1,
    scenario: Any = None,
    season: Any = None,
    field: Any = None,
) -> dict[str, Any]:
    """Run kernel solo-cycle stage fault isolation on a rehearsal trace or scenario."""
    try:
        from frc_design_kernel.trials.cycle_isolator import isolate_solo_cycle_faults
    except ImportError as exc:
        raise ScenarioConfigError(
            "Solo-cycle fault isolation requires frc_design_kernel.trials.cycle_isolator in the active game runtime."
        ) from exc
    kwargs: dict[str, Any] = {
        "bot_id": bot_id,
        "mode": mode,
        "seconds": seconds,
        "seed": seed,
    }
    params = inspect.signature(isolate_solo_cycle_faults).parameters
    if "season" in params and season is not None:
        kwargs["season"] = season
    if "field" in params and field is not None:
        kwargs["field"] = field
    if "scenario" in params and scenario is not None:
        kwargs["scenario"] = scenario
    return isolate_solo_cycle_faults(res_or_scenario, **kwargs)


def format_solo_cycle_report_text(report: dict[str, Any]) -> str:
    """Format a soloCycleReport dict into concise student-readable diagnostic lines."""
    lines: list[str] = []
    audit = report.get("soloAudit") if isinstance(report, dict) else None
    expected_solo = report.get("expectedSolo") if isinstance(report, dict) else None
    if isinstance(audit, dict):
        a_status = "PASS" if audit.get("allChecksPassed", True) else "FAIL"
        exp_pts = audit.get("expectedTotalPts")
        exp_rng = audit.get("expectedRangePts")
        act_pts = audit.get("actualTotalPts")
        delta = audit.get("deltaPts")
        exp_str = f"{float(exp_pts):.1f}" if isinstance(exp_pts, (int, float)) else "?"
        rng_str = (
            f" [{float(exp_rng[0]):.1f}-{float(exp_rng[1]):.1f}]"
            if isinstance(exp_rng, (list, tuple)) and len(exp_rng) >= 2
            else ""
        )
        act_str = f"{float(act_pts):.1f}" if isinstance(act_pts, (int, float)) else "?"
        delta_str = f" (delta {float(delta):+.1f})" if isinstance(delta, (int, float)) else ""
        a_codes = ", ".join(str(c) for c in (audit.get("failureCodes") or ()))
        a_tail = f" failures=[{a_codes}]" if a_codes else ""
        lines.append(f"  [SOLO AUDIT {a_status}] Expected {exp_str}{rng_str} vs Actual {act_str}{delta_str}{a_tail}")
    elif isinstance(expected_solo, dict):
        exp_pts = expected_solo.get("expectedTotalPts")
        exp_rng = expected_solo.get("expectedRangePts")
        exp_str = f"{float(exp_pts):.1f}" if isinstance(exp_pts, (int, float)) else "?"
        rng_str = (
            f" [{float(exp_rng[0]):.1f}-{float(exp_rng[1]):.1f}]"
            if isinstance(exp_rng, (list, tuple)) and len(exp_rng) >= 2
            else ""
        )
        summary_blk = report.get("summary") if isinstance(report.get("summary"), dict) else {}
        act_pts = summary_blk.get("blueMatchPoints")
        act_str = f" vs Actual {float(act_pts):.1f}" if isinstance(act_pts, (int, float)) else ""
        lines.append(f"  [EXPECTED SOLO] Expected {exp_str}{rng_str}{act_str}")
    stages = report.get("stages") if isinstance(report.get("stages"), list) else []
    if not stages and isinstance(report, dict):
        for st_name in ("acquire", "transit_out", "window_wait", "aim_solve", "deliver", "transit_back", "endgame"):
            if isinstance(report.get(st_name), dict):
                stages.append({"stage": st_name, **report[st_name]})
    for st in stages:
        status = str(st.get("status", "ok")).upper()
        name = str(st.get("stage", "stage"))
        cnt = st.get("count", 0)
        t_s = float(st.get("timeS", 0.0))
        codes = ", ".join(str(c) for c in (st.get("failureCodes") or ()))
        hints = "; ".join(str(h) for h in (st.get("rootHints") or ()))
        tail = f" failures=[{codes}]" if codes else ""
        if hints:
            tail += f" — {hints}"
        lines.append(f"  [{status}] {name}: count={cnt}, time={t_s:.1f}s{tail}")
    if not lines:
        lines.append(f"  Solo report: {json.dumps(report)}")
    return "\n".join(lines)


def _apply_strict_solo_audit_qc(res: dict[str, Any], bot_id: str, strict_qc: bool) -> None:
    """Enforce solo expectation audit pass on full-length solo/isolated runs when --strict-qc is active."""
    if not strict_qc:
        return
    duration_s = float(res.get("durationS") or 0.0)
    if duration_s < 45.0:
        return
    summary = res.setdefault("summary", {})
    solo_audit = summary.get("soloAudit")
    if not isinstance(solo_audit, dict):
        iso = res.get("soloCycleReport") or summary.get("soloCycleReport")
        if isinstance(iso, dict) and isinstance(iso.get("soloAudit"), dict):
            solo_audit = iso["soloAudit"]
    if not (isinstance(solo_audit, dict) and solo_audit.get("allChecksPassed") is False):
        return
    qc = summary.get("matchQc")
    if not isinstance(qc, dict):
        qc = {"passed": True, "status": "PASS", "failureCount": 0, "failures": []}
        summary["matchQc"] = qc
    failures = list(qc.get("failures") or ())
    if not any(
        isinstance(f, dict) and f.get("code") == "solo_expectation_audit_failed" and f.get("robot") == bot_id
        for f in failures
    ):
        failures.append({
            "code": "solo_expectation_audit_failed",
            "robot": bot_id,
            "detail": solo_audit.get("explanation") or ",".join(str(c) for c in (solo_audit.get("failureCodes") or ())),
        })
    qc["failures"] = failures
    qc["failureCount"] = len(failures)
    qc["passed"] = False
    qc["status"] = "FAIL"


_STATIC_SCENARIO_CACHE_MAX = 8
_STATIC_SCENARIO_LOCK = threading.Lock()
_STATIC_SCENARIO_CACHE: dict[tuple[Any, ...], dict[str, Any]] = {}


def clear_static_scenario_cache() -> None:
    """Drop all memoized static scenario entries (thread-safe)."""
    with _STATIC_SCENARIO_LOCK:
        _STATIC_SCENARIO_CACHE.clear()


def _load_scenario_and_run(
    scenario_path: Path,
    mode: str,
    seconds: float | None,
    set_overrides: list[str],
    swap_bots: list[str],
    seed_override: int | None = None,
    swap_behaviors: list[str] | None = None,
    swap_drivers: list[str] | None = None,
    ecosystem_path: Path | None = None,
    *,
    blue_alliance_path: Path | None = None,
    red_alliance_path: Path | None = None,
    mirror_slots: list[str] | None = None,
    save_frames: bool = True,
    rate_limits_override: dict[str, Any] | None = None,
    clearance_margin_override: float | None = None,
    use_season_stock_override: bool = False,
    corridor_speed_overrides: dict[str, float] | None = None,
    focal_robot_id: str | None = None,
    same_as_focal_override: bool = False,
    staffed_supply_interval_s: float | None = None,
    staffed_supply_count: int | None = None,
    solo_bot_id: str | None = None,
    preload_mode_override: str | None = None,
    return_context: bool = False,
    reuse_static: bool = False,
) -> Any:
    from frc_design_kernel.trials.concept_endgame import discover_endgame_targets
    from frc_design_kernel.trials.concept_geometry import extract_season_supplies
    from frc_design_kernel.trials.concept_human_routes import BankingTargetSpec, extract_season_human_routes
    from frc_design_kernel.trials.concept_kinematic import run_kinematic_concept_match
    from frc_design_kernel.trials.concept_mujoco import run_mujoco_concept_match
    from frc_design_kernel.trials.concept_spec import (
        ConceptMatchScenario,
        EndgameTargetSpec,
        RateLimits,
        RobotEntry,
        ScoringTargetSpec,
        StaffedSupplySpec,
        StockSeed,
    )
    from frc_design_kernel.trials.corridor_nav import load_corridor_graph
    from frc_design_kernel.trials.role_ai import load_role_policy
    from game_model.geometry import read_geometry, season_geometry
    from game_model.installed import load_installed
    from game_model.snapshots import read_snapshot

    resolved_sc = str(scenario_path.resolve())
    speed_key = tuple(sorted((str(k), float(v)) for k, v in (corridor_speed_overrides or {}).items()))
    cache_key = (resolved_sc, speed_key)
    if reuse_static:
        with _STATIC_SCENARIO_LOCK:
            cached = _STATIC_SCENARIO_CACHE.get(cache_key)
    else:
        cached = None
    if cached is not None:
        cfg = cached["cfg"]
        base_dir = cached["base_dir"]
        season = cached["season"]
        field = cached["field"]
        graph_raw = cached["graph_raw"]
        graph = cached["graph"]
        native_areas = cached["native_areas"]
    else:
        try:
            raw_cfg = json.loads(scenario_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ScenarioConfigError(f"Could not read scenario {scenario_path}: {exc}") from exc
        cfg = validate_scenario_dict(raw_cfg, scenario_path)
        base_dir = scenario_path.parent
        if cfg.get("season") and not cfg.get("seasonSnapshot"):
            season_ref = str(cfg["season"])
            local_pack = (base_dir / season_ref).resolve()
            if local_pack.is_dir() and (local_pack / "snapshot.json").is_file():
                season = read_snapshot(local_pack / "snapshot.json")
                field = read_geometry(base_dir / cfg["fieldGeometryDir"]) if cfg.get("fieldGeometryDir") else season_geometry(season)
            else:
                season = load_installed(season_ref)
                field = read_geometry(base_dir / cfg["fieldGeometryDir"]) if cfg.get("fieldGeometryDir") else season_geometry(season)
            if field is None:
                raise ScenarioConfigError(f"{scenario_path}: season {season_ref} has no field geometry.")
        else:
            season = read_snapshot(base_dir / cfg["seasonSnapshot"])
            field = read_geometry(base_dir / cfg["fieldGeometryDir"])
        graph_raw = json.loads((base_dir / cfg["corridorGraph"]).read_text(encoding="utf-8"))
        if corridor_speed_overrides:
            for edge in graph_raw.get("edges") or ():
                if not isinstance(edge, dict):
                    continue
                eid = str(edge.get("id", ""))
                etag = str(edge.get("tag", ""))
                for target_key, factor in corridor_speed_overrides.items():
                    if target_key in ("*", eid, etag):
                        edge["speedFactor"] = float(factor)
                        edge["speed_factor"] = float(factor)
        graph = load_corridor_graph(graph_raw)
        native_areas = frozenset(cfg.get("nativeAreas", ()))
        if reuse_static:
            entry = {
                "cfg": cfg,
                "base_dir": base_dir,
                "season": season,
                "field": field,
                "graph_raw": graph_raw,
                "graph": graph,
                "native_areas": native_areas,
                "supplies": {},
                "endgame": None,
            }
            with _STATIC_SCENARIO_LOCK:
                if len(_STATIC_SCENARIO_CACHE) >= _STATIC_SCENARIO_CACHE_MAX and cache_key not in _STATIC_SCENARIO_CACHE:
                    _STATIC_SCENARIO_CACHE.pop(next(iter(_STATIC_SCENARIO_CACHE)))
                _STATIC_SCENARIO_CACHE[cache_key] = entry
                cached = entry

    eco_slots, eco_dir, eco_meta = _load_ecosystem(ecosystem_path)
    blue_al, blue_dir = _load_alliance_doc(blue_alliance_path)
    red_al, red_dir = _load_alliance_doc(red_alliance_path)
    bot_swaps = _parse_slot_swaps(swap_bots)
    beh_swaps = _parse_slot_swaps(swap_behaviors or [])
    drv_swaps = _parse_slot_swaps(swap_drivers or [])
    mirrors = _parse_slot_swaps(mirror_slots or [])

    overrides: list[tuple[str, str, Any]] = []
    for item in set_overrides:
        lhs, val_str = item.split("=", 1)
        target_id, dot_path = lhs.split(":", 1)
        overrides.append((target_id, dot_path, parse_scalar(val_str)))

    def _filter_policy_for_caps(raw_pol: dict[str, Any], caps: set[str], rid_label: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        from frc_design_kernel.trials.role_ai import MODULE_CAPABILITIES

        behs = list(raw_pol.get("behaviors") or ())
        kept: list[dict[str, Any]] = []
        skipped: list[dict[str, Any]] = []
        for b in behs:
            mod = str(b.get("module") or "")
            req = MODULE_CAPABILITIES.get(mod, frozenset())
            missing = sorted(req - caps)
            if missing:
                skipped.append({"robot": rid_label, "module": mod, "missingCapabilities": missing})
            else:
                kept.append(b)
        if not skipped:
            return raw_pol, []
        return {**raw_pol, "behaviors": kept}, skipped

    skipped_modules: list[dict[str, Any]] = []
    robots: list[RobotEntry] = []
    resolved_raw: dict[str, tuple[dict[str, Any], Path]] = {}
    raw_bots_by_id: dict[str, dict[str, Any]] = {}
    robot_preload_overrides: dict[str, Any] = {}
    for row in cfg["robots"]:
        rid = str(row["id"])
        if "preload" in row and row["preload"] is not None:
            robot_preload_overrides[rid] = row["preload"]
        alliance_name = row["alliance"].upper()
        slot_num = int(row["slot"])
        eco = eco_slots.get(rid) or eco_slots.get("*") or {}
        al_map, al_dir = (blue_al, blue_dir) if alliance_name == "BLUE" else (red_al, red_dir)
        al_slot = al_map.get(slot_num, {})

        slot_overrides: dict[str, Any] = {}
        if rid in bot_swaps:
            bot_path = Path(bot_swaps[rid])
        elif "*" in bot_swaps:
            bot_path = Path(bot_swaps["*"])
        elif al_slot.get("bot") and al_dir is not None:
            bot_path = al_dir / al_slot["bot"]
            if isinstance(al_slot.get("overrides"), dict):
                slot_overrides.update(al_slot["overrides"])
        elif eco.get("bot") and eco_dir is not None:
            bot_path = eco_dir / eco["bot"]
            if isinstance(eco.get("overrides"), dict):
                slot_overrides.update(eco["overrides"])
            if isinstance(al_slot.get("overrides"), dict):
                slot_overrides.update(al_slot["overrides"])
        else:
            bot_path = base_dir / row["bot"]
            if isinstance(eco.get("overrides"), dict):
                slot_overrides.update(eco["overrides"])
            if isinstance(al_slot.get("overrides"), dict):
                slot_overrides.update(al_slot["overrides"])
        raw_bot = json.loads(bot_path.read_text(encoding="utf-8"))
        for dot_path, val in slot_overrides.items():
            raw_bot = apply_dot_override(raw_bot, dot_path, val)
        for target_id, dot_path, val in overrides:
            if target_id in ("*", rid, raw_bot.get("id")):
                raw_bot = apply_dot_override(raw_bot, dot_path, val)
        spec = concept_bot_to_si_spec(raw_bot, str(bot_path))
        raw_bots_by_id[rid] = raw_bot

        if rid in beh_swaps:
            beh_path = Path(beh_swaps[rid])
        elif "*" in beh_swaps:
            beh_path = Path(beh_swaps["*"])
        elif al_slot.get("behavior") and al_dir is not None:
            beh_path = al_dir / al_slot["behavior"]
        elif eco.get("behavior") and eco_dir is not None:
            beh_path = eco_dir / eco["behavior"]
        else:
            beh_path = base_dir / row["behavior"]
        pol_raw = _remap_policy_for_alliance(json.loads(beh_path.read_text(encoding="utf-8")), alliance_name, native_areas)
        caps = {"drive", "intake", "output"} | ({"climber"} if spec.endgame.enabled else set())
        pol_filtered, sk = _filter_policy_for_caps(pol_raw, caps, rid)
        skipped_modules.extend(sk)
        policy = load_role_policy(pol_filtered, native_areas=native_areas, capabilities=caps, base_dir=beh_path.parent)
        resolved_raw[rid] = (pol_raw, beh_path.parent)

        if rid in drv_swaps:
            driver = _resolve_driver(drv_swaps[rid], Path.cwd())
        elif "*" in drv_swaps:
            driver = _resolve_driver(drv_swaps["*"], Path.cwd())
        elif al_slot.get("driver") is not None:
            driver = _resolve_driver(al_slot["driver"], al_dir or eco_dir or base_dir)
        elif eco.get("driver") is not None:
            driver = _resolve_driver(eco["driver"], eco_dir or al_dir or base_dir)
        elif eco_meta.get("driver") is not None:
            driver = _resolve_driver(eco_meta["driver"], eco_dir or al_dir or base_dir)
        else:
            driver = _resolve_driver(row.get("driver"), base_dir)

        yaw = float(row.get("startYawRad", pi if alliance_name == "BLUE" else 0.0))
        preload_ids = tuple(str(pid) for pid in (row.get("preloadIds") or ()))
        robots.append(RobotEntry(
            id=rid,
            alliance=alliance_name,
            slot=slot_num,
            spec=spec,
            policy=policy,
            start_xy=(float(row["startXY"][0]), float(row["startXY"][1])),
            start_yaw_rad=yaw,
            driver=driver,
            preload_ids=preload_ids,
        ))

    same_as_focal = bool(same_as_focal_override or eco_meta.get("sameAsFocal"))
    if same_as_focal and robots:
        by_id = {r.id: r for r in robots}
        focal_ref = by_id.get(focal_robot_id) if focal_robot_id else next((r for r in robots if r.alliance == "BLUE"), robots[0])
        if focal_ref is not None:
            raw_pol, pol_dir = resolved_raw[focal_ref.id]
            eco_drv = _resolve_driver(eco_meta.get("driver") or "veteran", eco_dir or base_dir)
            cloned: list[RobotEntry] = []
            for r in robots:
                if r.alliance == focal_ref.alliance and r.id != focal_ref.id and r.id not in bot_swaps:
                    remapped = _remap_policy_for_alliance(raw_pol, r.alliance, native_areas)
                    caps = {"drive", "intake", "output"} | ({"climber"} if focal_ref.spec.endgame.enabled else set())
                    remapped_f, sk = _filter_policy_for_caps(remapped, caps, r.id)
                    skipped_modules.extend(sk)
                    cloned_pol = load_role_policy(remapped_f, native_areas=native_areas, capabilities=caps, base_dir=pol_dir)
                    cloned.append(RobotEntry(
                        id=r.id, alliance=r.alliance, slot=r.slot, spec=focal_ref.spec, policy=cloned_pol,
                        start_xy=r.start_xy, start_yaw_rad=r.start_yaw_rad, driver=eco_drv, preload_ids=r.preload_ids,
                    ))
                    raw_bots_by_id[r.id] = raw_bots_by_id[focal_ref.id]
                else:
                    cloned.append(r)
            robots = cloned

    if mirrors:
        by_id = {r.id: r for r in robots}
        mirrored: list[RobotEntry] = []
        dst_to_src = {dst: src for src, dst in mirrors.items()}
        for r in robots:
            src_id = dst_to_src.get(r.id)
            if src_id and src_id in by_id:
                src = by_id[src_id]
                raw_pol, pol_dir = resolved_raw[src_id]
                remapped = _remap_policy_for_alliance(raw_pol, r.alliance, native_areas)
                caps = {"drive", "intake", "output"} | ({"climber"} if src.spec.endgame.enabled else set())
                remapped_f, sk = _filter_policy_for_caps(remapped, caps, r.id)
                skipped_modules.extend(sk)
                mirrored_pol = load_role_policy(remapped_f, native_areas=native_areas, capabilities=caps, base_dir=pol_dir)
                mirrored.append(RobotEntry(
                    id=r.id, alliance=r.alliance, slot=r.slot, spec=src.spec, policy=mirrored_pol,
                    start_xy=r.start_xy, start_yaw_rad=r.start_yaw_rad, driver=src.driver, preload_ids=r.preload_ids,
                ))
                raw_bots_by_id[r.id] = raw_bots_by_id[src_id]
            else:
                mirrored.append(r)
        robots = mirrored

    raw_route_modes = cfg.get("routeModes")
    raw_route_supplies = cfg.get("routeSupplies")
    route_modes: list[str] | None = None
    if isinstance(raw_route_modes, str):
        route_modes = [raw_route_modes]
    elif isinstance(raw_route_modes, (list, tuple)):
        route_modes = [str(m) for m in raw_route_modes if str(m).strip()]
    elif isinstance(raw_route_supplies, (list, tuple)) and all(isinstance(x, str) for x in raw_route_supplies):
        route_modes = [str(x) for x in raw_route_supplies if str(x).strip()]
    elif raw_route_supplies == "season":
        route_modes = ["all"]

    use_season_stock = use_season_stock_override or bool(cfg.get("useSeasonStock")) or cfg.get("stock") == "season"
    use_season_staffed = (
        cfg.get("staffedSupplies") == "season"
        or raw_route_supplies == "season"
        or (isinstance(raw_route_supplies, (list, tuple)) and all(isinstance(x, str) for x in raw_route_supplies))
        or (use_season_stock and "staffedSupplies" not in cfg)
    )
    max_zone_pieces = int(cfg["maxZonePieces"]) if cfg.get("maxZonePieces") is not None else None
    if use_season_stock or use_season_staffed or _uses_season_preload(cfg) or preload_mode_override == "season":
        sup_key = (tuple(route_modes) if route_modes is not None else None, max_zone_pieces)
        if cached is not None and sup_key in cached["supplies"]:
            season_sup = cached["supplies"][sup_key]
        else:
            if route_modes is not None:
                season_sup = extract_season_supplies(season, field, max_zone_pieces=max_zone_pieces, route_modes=route_modes)
            else:
                season_sup = extract_season_supplies(season, field, max_zone_pieces=max_zone_pieces)
            if cached is not None:
                cached["supplies"][sup_key] = season_sup
    else:
        season_sup = None
    if season_sup and season_sup.get("stock_warnings"):
        for w in season_sup["stock_warnings"]:
            print(
                f"concept-rehearsal: warning: zone stock capped for {w['zone']} ({w['side']}): "
                f"placed {w['placedCount']} of {w['nativeCount']} native pieces",
                file=sys.stderr,
            )

    if use_season_stock and season_sup is not None:
        stock_list = list(season_sup["stock"])
    else:
        stock_list = [
            StockSeed(str(s["id"]), str(s["kind"]), tuple(float(v) for v in s["at"]), str(s.get("area", "")), alliance=s.get("alliance"))
            for s in (cfg.get("stock") if isinstance(cfg.get("stock"), list) else ())
        ]
    for s in (cfg.get("extraStock") if isinstance(cfg.get("extraStock"), list) else ()):
        stock_list.append(StockSeed(str(s["id"]), str(s["kind"]), tuple(float(v) for v in s["at"]), str(s.get("area", "")), alliance=s.get("alliance")))

    if preload_mode_override is not None:
        preload_cfg: dict[str, Any] = {**cfg, "preload": preload_mode_override}
        preload_row_overrides: dict[str, Any] = {}
    else:
        preload_cfg = cfg
        preload_row_overrides = robot_preload_overrides
    robots = _apply_per_robot_preloads(
        robots, stock_list, preload_cfg, preload_row_overrides, season_sup, StockSeed, RobotEntry,
    )

    if use_season_staffed and season_sup is not None:
        staffed_supplies = tuple(season_sup["staffed_supplies"])
    elif isinstance(raw_route_supplies, list) and any(isinstance(x, dict) for x in raw_route_supplies):
        staffed_supplies = tuple(_parse_staffed_supply(s, StaffedSupplySpec) for s in raw_route_supplies if isinstance(s, dict))
    else:
        staffed_supplies = tuple(
            _parse_staffed_supply(s, StaffedSupplySpec)
            for s in (cfg.get("staffedSupplies") if isinstance(cfg.get("staffedSupplies"), list) else ())
        )
    throw_override: float | None = None
    if cfg.get("throwSuccess") is not None:
        throw_override = float(cfg["throwSuccess"])
    elif cfg.get("humanThrows") is False:
        throw_override = 0.0
    elif isinstance(cfg.get("humanThrows"), (int, float)) and not isinstance(cfg.get("humanThrows"), bool):
        throw_override = float(cfg["humanThrows"])
    elif isinstance(cfg.get("humanThrows"), dict) and cfg["humanThrows"].get("throwSuccess") is not None:
        throw_override = float(cfg["humanThrows"]["throwSuccess"])
    if staffed_supply_interval_s is not None or staffed_supply_count is not None or throw_override is not None:
        from dataclasses import replace as dc_replace
        staffed_supplies = tuple(
            dc_replace(
                sp,
                count=int(staffed_supply_count) if staffed_supply_count is not None else sp.count,
                interval_s=float(staffed_supply_interval_s) if staffed_supply_interval_s is not None else sp.interval_s,
                throw_success=(
                    throw_override
                    if (throw_override is not None and getattr(sp, "route_kind", "chute") in ("over_wall", "over_wall_score"))
                    else sp.throw_success
                ),
            )
            for sp in staffed_supplies
        )

    banking_targets: dict[str, tuple[BankingTargetSpec, ...]] = {}
    raw_bt = cfg.get("bankingTargets")
    if raw_bt == "season" or (raw_bt is None and route_modes is not None):
        raw_bank_list = (season_sup or {}).get("banking_targets")
        if raw_bank_list is None:
            _, raw_bank_list = extract_season_human_routes(season, field, route_modes=route_modes or ["bank"])
        by_al_bt: dict[str, list[BankingTargetSpec]] = {}
        for bt in raw_bank_list:
            by_al_bt.setdefault(bt.alliance, []).append(bt)
        banking_targets = {al: tuple(lst) for al, lst in by_al_bt.items()}
    elif isinstance(raw_bt, dict):
        for k, v in raw_bt.items():
            al = k.upper()
            if isinstance(v, list):
                banking_targets[al] = tuple(_parse_banking_target(al, item, BankingTargetSpec) for item in v)
            elif isinstance(v, dict):
                banking_targets[al] = (_parse_banking_target(al, v, BankingTargetSpec),)

    scoring: dict[str, Any] = {}
    for k, v in cfg.get("scoringTargets", {}).items():
        al = k.upper()
        if isinstance(v, list):
            scoring[al] = tuple(_parse_scoring_target(al, item, ScoringTargetSpec) for item in v)
        else:
            scoring[al] = _parse_scoring_target(al, v, ScoringTargetSpec)

    endgame: dict[str, Any] = {}
    raw_eg = cfg.get("endgameTargets")
    if raw_eg == "season":
        if cached is not None and cached["endgame"] is not None:
            endgame = cached["endgame"]
        else:
            endgame = discover_endgame_targets(season, field)
            if cached is not None:
                cached["endgame"] = endgame
    elif isinstance(raw_eg, dict):
        for k, v in raw_eg.items():
            al = k.upper()
            if isinstance(v, list):
                endgame[al] = tuple(_parse_endgame_target(al, item, EndgameTargetSpec) for item in v)
            else:
                endgame[al] = _parse_endgame_target(al, v, EndgameTargetSpec)

    raw_rl = rate_limits_override if rate_limits_override is not None else cfg.get("rateLimits")
    rate_limits = None
    if isinstance(raw_rl, dict) and (raw_rl.get("firePerS") is not None or raw_rl.get("intakePerS") is not None):
        rate_limits = RateLimits(
            fire_per_s=float(raw_rl["firePerS"]) if raw_rl.get("firePerS") is not None else None,
            intake_per_s=float(raw_rl["intakePerS"]) if raw_rl.get("intakePerS") is not None else None,
            basis=str(raw_rl.get("basis", "")),
        )
    clearance_m = float(clearance_margin_override if clearance_margin_override is not None else cfg.get("clearanceMarginM", 0.02))
    if solo_bot_id:
        solo_robots = [r for r in robots if r.id == solo_bot_id]
        if not solo_robots:
            raise ScenarioConfigError(f"{scenario_path}: solo bot {solo_bot_id!r} not found in scenario robots.")
        robots = solo_robots
    initial_placements = _parse_initial_placements(cfg, season, field, scenario_path, season_sup=season_sup)
    scenario = ConceptMatchScenario(
        id=str(cfg["id"]),
        title=str(cfg.get("title", cfg["id"])),
        scope=str(cfg.get("scope", "rehearsal")),
        robots=tuple(robots),
        stock=tuple(stock_list),
        piece_radius_m=float(cfg.get("pieceRadiusM", 0.075)),
        piece_mass_kg=float(cfg.get("pieceMassKg", 0.22)),
        graph=graph,
        scoring_targets=scoring,
        endgame_targets=endgame,
        match_level=str(cfg.get("matchLevel", "QUALIFICATION")),
        physical_events=tuple(cfg.get("physicalEvents") or cfg.get("events") or ()),
        field_seed=int(seed_override if seed_override is not None else cfg.get("fieldSeed", 1)),
        accuracy_scale=float(cfg.get("accuracyScale", 1.0)),
        staffed_supplies=staffed_supplies,
        banking_targets=banking_targets,
        clearance_margin_m=clearance_m,
        rate_limits=rate_limits,
        use_field_obstacles=bool(cfg.get("useFieldObstacles", True)),
        initial_placements=initial_placements,
    )
    is_solo = len(robots) == 1
    sim_save_frames = bool(save_frames or is_solo)
    if mode == "physics3d":
        try:
            res = run_mujoco_concept_match(season, field, scenario, seconds=seconds, save_frames=sim_save_frames)
        except (ImportError, RuntimeError) as exc:
            if "mujoco" in str(exc).lower():
                raise ScenarioConfigError(f"physics3d unavailable: mujoco is not installed in the active game runtime ({exc})") from exc
            raise
    else:
        res = run_kinematic_concept_match(season, field, scenario, seconds=seconds, save_frames=sim_save_frames)
    output_kinds_by_robot = {
        r.id: {getattr(o, "kind", "ranged") for o in getattr(r.spec, "outputs", ())}
        for r in robots
    }
    decline_reasons_by_robot = _infer_decline_reasons(
        robots, scoring, stock_list, staffed_supplies, banking_targets=banking_targets,
    )
    res["summary"] = attach_coaching_hints(
        res["summary"],
        output_kinds_by_robot=output_kinds_by_robot,
        decline_reasons_by_robot=decline_reasons_by_robot,
    )
    corridor_warnings = _check_graph_connectivity(graph_raw)
    if corridor_warnings:
        res["summary"]["corridorWarnings"] = corridor_warnings
    graph_tags = {str(e.get("tag", "")) for e in (graph_raw.get("edges") or ()) if isinstance(e, dict) and e.get("tag")}
    defender_warnings: list[str] = []
    tb_all = res["summary"].get("timeBuckets") or {}
    for r in robots:
        for b_spec in getattr(r.policy, "behaviors", ()):
            if b_spec.module in ("corridor_warden", "defend_zone"):
                choke_tags = set(b_spec.params.get("choke_tags") or ())
                if choke_tags and not (choke_tags & graph_tags):
                    defender_warnings.append(
                        f"{r.id} ({b_spec.module}): choke_tags {sorted(choke_tags)} match 0 corridor edges"
                    )
                else:
                    opp_blocks = sum(
                        int((tb_all.get(other.id) or {}).get("corridorBlocks", 0))
                        for other in robots
                        if other.alliance != r.alliance
                    )
                    if opp_blocks == 0:
                        defender_warnings.append(
                            f"{r.id} ({b_spec.module}): denied 0 opponent corridor crossings (verify corridor choke tags)"
                        )
    if defender_warnings:
        res["summary"]["defenderWarnings"] = defender_warnings
    if skipped_modules:
        res["summary"]["skippedModules"] = skipped_modules
    active_raw_bots = {r.id: raw_bots_by_id[r.id] for r in robots if r.id in raw_bots_by_id}
    dt_advisories = drivetrain_advisories_for_robots(active_raw_bots)
    if dt_advisories:
        res["summary"]["drivetrainAdvisories"] = dt_advisories

    # Attach swap-aware title, per-robot 3D specs, candidate map, and enriched 3D replay trace data.
    if save_frames:
        enrich_replay_trace(res, season, field, scenario)
    else:
        robot_specs, candidates = _build_robot_specs_and_candidates(season, None, scenario, (), compute_ring=False)
        res["robotSpecs"] = robot_specs
        res["candidates"] = candidates
    _surface_diagnostics(res)
    if is_solo:
        solo_bot = robots[0]
        effective_seconds = float(res.get("durationS") or seconds or 166.0)
        cand_id = str(getattr(solo_bot.spec, "concept_id", None) or getattr(solo_bot.spec, "id", None) or solo_bot.id)
        try:
            from frc_design_kernel.trials.solo_audit import evaluate_solo_expectation

            solo_audit = evaluate_solo_expectation(
                scenario,
                res,
                bot_id=solo_bot.id,
                seconds=effective_seconds,
                season=season,
                field=field,
                candidate_id=cand_id,
            )
            if isinstance(solo_audit, dict):
                res.setdefault("summary", {})["soloAudit"] = solo_audit
        except ImportError:
            pass
        if not save_frames:
            res["frames"] = []

    # Build a swap-aware default title when bots or ecosystems were swapped.
    title_tags: list[str] = []
    for slot_k, bot_p in sorted(bot_swaps.items()):
        title_tags.append(f"{slot_k}={Path(bot_p).stem}")
    if ecosystem_path is not None:
        title_tags.append(f"eco:{ecosystem_path.stem}")
    if blue_alliance_path is not None:
        title_tags.append(f"blue:{blue_alliance_path.stem}")
    if red_alliance_path is not None:
        title_tags.append(f"red:{red_alliance_path.stem}")
    if title_tags:
        base_title = str(res.get("title") or scenario.title)
        res["title"] = f"{base_title} [{', '.join(title_tags)}]"
    if return_context:
        return res, {"season": season, "field": field, "scenario": scenario}
    return res


def build_behavior_timeline(res: dict[str, Any], robot_filter: str | None = None) -> dict[str, Any]:
    """Extract chronological module/action transitions and driver/defense fault events from ``aiFrames``."""
    timeline: list[dict[str, Any]] = []
    last_sig: dict[str, tuple[str, str, Any, Any]] = {}
    fault_counts: dict[str, dict[str, int]] = {}
    robots_seen: list[str] = []
    for frame in res.get("aiFrames", ()):
        t = float(frame.get("t", 0.0))
        for rid, info in (frame.get("robots") or {}).items():
            if robot_filter and rid != robot_filter:
                continue
            if rid not in robots_seen:
                robots_seen.append(rid)
                fault_counts[rid] = {}
            sig = (str(info.get("module", "")), str(info.get("action", "")), info.get("goal"), info.get("fault"))
            if last_sig.get(rid) != sig:
                last_sig[rid] = sig
                fault = info.get("fault")
                if fault:
                    fault_counts[rid][fault] = fault_counts[rid].get(fault, 0) + 1
                timeline.append({
                    "t": round(t, 3),
                    "robot": rid,
                    "driver": info.get("driver", "elite"),
                    "module": sig[0],
                    "action": sig[1],
                    "goal": sig[2],
                    "reason": info.get("reason", ""),
                    "fault": fault,
                })
    summary = res.get("summary", {})
    return {
        "scenarioId": res.get("scenarioId"),
        "durationS": res.get("durationS"),
        "robots": robots_seen,
        "driverProfiles": summary.get("driverProfiles", {}),
        "customBehaviors": summary.get("customBehaviors", []),
        "faultCounts": fault_counts,
        "timeline": timeline,
        "timeDiagnostics": summary.get("timeDiagnostics", {}),
        **({"drivetrainAdvisories": summary["drivetrainAdvisories"]} if summary.get("drivetrainAdvisories") else {}),
    }


def format_behavior_timeline_text(report: dict[str, Any]) -> str:
    """Format an ``inspect-behavior`` report into concise human-readable lines."""
    lines = [f"Scenario: {report.get('scenarioId')} ({report.get('durationS')}s)"]
    for adv in report.get("drivetrainAdvisories") or ():
        rid_lbl = f"{adv['robot']} " if adv.get("robot") else ""
        lines.append(f"  [ADVISORY] {rid_lbl}{adv.get('code')}: {adv.get('message')}")
    for cb in report.get("customBehaviors") or ():
        lines.append(f"  custom:{cb['name']} ({cb['file']}, sha256={cb['sha256'][:10]}) - {cb['reason']}")
    for ev in report.get("timeline") or ():
        fault_str = f" [{ev['fault']}]" if ev.get("fault") else ""
        goal_str = f" -> {ev['goal']}" if ev.get("goal") else ""
        lines.append(
            f"[{ev['t']:5.1f}s] {ev['robot']} ({ev['driver']}) {ev['module'] or 'arbiter'} -> {ev['action']}{goal_str}{fault_str} ({ev['reason']})"
        )
    return "\n".join(lines)


def _add_common_swap_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--set", action="append", default=[], dest="overrides", help="In-memory override: <botId|*>:<dot.path>=<value>")
    parser.add_argument("--swap-bot", action="append", default=[], dest="swaps", help="Swap robot bot JSON: <robotId|*> = <path>")
    parser.add_argument("--swap-behavior", action="append", default=[], dest="swap_behaviors", help="Swap role_policy JSON: <robotId|*> = <path>")
    parser.add_argument("--swap-driver", action="append", default=[], dest="swap_drivers", help="Swap driver preset or JSON: <robotId|*> = <preset|path>")
    parser.add_argument("--ecosystem", type=Path, default=None, help="Load agent-frc/concept-ecosystem@1 peer cast JSON")
    parser.add_argument("--blue-alliance", type=Path, default=None, help="Load agent-frc/concept-alliance@1 JSON for BLUE slots")
    parser.add_argument("--red-alliance", type=Path, default=None, help="Load agent-frc/concept-alliance@1 JSON for RED slots")
    parser.add_argument("--mirror-slot", action="append", default=[], dest="mirror_slots", help="Mirror resolved bot/behavior/driver across slots: <srcId>=<dstId> (e.g. B1=R1)")
    parser.add_argument("--rate-limit-fire", type=float, default=None, help="Optional match-wide max fire rate (pieces/s)")
    parser.add_argument("--rate-limit-intake", type=float, default=None, help="Optional match-wide max intake rate (pieces/s)")
    parser.add_argument("--rate-limit-basis", default="", help="Basis string for --rate-limit-fire / --rate-limit-intake")
    parser.add_argument("--clearance-margin", type=float, default=None, help="Override corridor clearance margin (m)")
    parser.add_argument("--corridor-speed", action="append", default=[], dest="corridor_speeds", help="Override corridor speed factor: <edgeId|tag>=<factor>")
    parser.add_argument("--use-season-stock", action="store_true", help="Load staged game pieces and staffed supplies from native season Supply/Route rows")
    parser.add_argument("--staffed-supply-interval", type=float, default=None, help="Override staffed supply drop interval (seconds)")
    parser.add_argument("--staffed-supply-count", type=int, default=None, help="Override staffed supply piece count per station")


def _load_text_or_file(raw: str | None) -> str | None:
    if raw is None:
        return None
    if raw.startswith("@"):
        return Path(raw[1:]).read_text(encoding="utf-8").strip()
    return raw


def _load_json_or_file(raw: str | None) -> dict[str, Any] | None:
    text = _load_text_or_file(raw)
    if not text:
        return None
    val = json.loads(text)
    if not isinstance(val, dict):
        raise ValueError("--project-score must be a JSON object")
    return val


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="concept-rehearsal", description="Two-tier concept match rehearsal, ecosystems and behavior inspection CLI.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_match = sub.add_parser("match", help="Run one concept match in kinematic or physics3d mode.")
    p_match.add_argument("--scenario", required=True, type=Path)
    p_match.add_argument("--mode", choices=("kinematic", "physics3d"), default="kinematic")
    p_match.add_argument("--seconds", type=float, default=None)
    _add_common_swap_args(p_match)
    p_match.add_argument("--same-as-focal", action="store_true", help="Clone the focal robot's bot and behavior onto alliance partners")
    p_match.add_argument("--focal-slot", default="B1", help="Focal robot ID for --same-as-focal (default: B1)")
    p_match.add_argument("--seed", type=int, default=None)
    p_match.add_argument("--pack-viewer", type=Path, default=None)
    p_match.add_argument("--append", action="store_true", help="Upsert this run into an existing packed viewer directory (default behavior; kept for compatibility)")
    p_match.add_argument("--clean-replays", action="store_true", help="Replace existing manifest.json runs instead of upserting/merging by run ID")
    p_match.add_argument("--run-id", default=None, help="Explicit run ID inside manifest.json when packing a replay")
    p_match.add_argument("--run-title", default=None, help="Explicit human title for this run inside manifest.json")
    p_match.add_argument("--why", default=None, help="Why this consequential match was saved for student observation (or @path/to/file)")
    p_match.add_argument("--role-id", default=None, help="Explicit study candidate/role ID stamped onto manifest.json")
    p_match.add_argument("--context-id", default=None, help="Explicit study context ID stamped onto manifest.json")
    p_match.add_argument("--study-id", default=None, help="Explicit study ID stamped onto manifest.json")
    p_match.add_argument("--season-label", default="Season rehearsal")
    p_match.add_argument("--caption", default=None, help="Optional viewer caption/caveat text (or @path/to/file)")
    p_match.add_argument("--project-score", default=None, help="Optional project-scored JSON object (or @path/to/file) shown beside native receipt")
    p_match.add_argument("--no-hydrate-field", action="store_true", help="Skip hydrating the local viewer field GLB cache when packing a replay viewer")
    p_match.add_argument("--strict-qc", action="store_true", help="Exit with code 1 if summary.matchQc reports any focal QA/QC failure (or any bot with --strict-qc-all-bots)")
    p_match.add_argument("--strict-qc-all-bots", action="store_true", help="With --strict-qc, fail on off-focal partner/opponent QC failures and violations too")
    p_match.add_argument("--isolate-solo", action="store_true", help="Run solo-cycle stage fault isolation on the focal robot and attach soloCycleReport")
    p_match.add_argument("--json-out", type=Path, default=None)

    p_qc = sub.add_parser("qc", help="Run a match and enforce season-neutral QA/QC checks (loops, zero scoring, alliance-wide ignored major areas).")
    p_qc.add_argument("--scenario", required=True, type=Path)
    p_qc.add_argument("--mode", choices=("kinematic", "physics3d"), default="kinematic")
    p_qc.add_argument("--seconds", type=float, default=None)
    _add_common_swap_args(p_qc)
    p_qc.add_argument("--seed", type=int, default=None)
    p_qc.add_argument("--text", action="store_true", help="Print concise human-readable QA/QC status lines instead of JSON")
    p_qc.add_argument("--json-out", type=Path, default=None)

    p_iso = sub.add_parser("isolate", help="Run a solo single-bot rehearsal and isolate per-stage cycle faults.")
    p_iso.add_argument("--scenario", required=True, type=Path)
    p_iso.add_argument("--mode", choices=("kinematic", "physics3d"), default="physics3d")
    p_iso.add_argument("--bot", default="B1", help="Robot ID to isolate solo (default: B1)")
    p_iso.add_argument("--seconds", type=float, default=None)
    _add_common_swap_args(p_iso)
    p_iso.add_argument("--seed", type=int, default=1)
    p_iso.add_argument("--pack-viewer", type=Path, default=None)
    p_iso.add_argument("--append", action="store_true")
    p_iso.add_argument("--clean-replays", action="store_true", help="Replace existing manifest.json runs instead of upserting/merging by run ID")
    p_iso.add_argument("--run-id", default=None)
    p_iso.add_argument("--run-title", default=None)
    p_iso.add_argument("--why", default=None)
    p_iso.add_argument("--season-label", default="Season rehearsal")
    p_iso.add_argument("--no-hydrate-field", action="store_true")
    p_iso.add_argument("--strict-qc", action="store_true", help="Exit with code 1 if summary.matchQc fails")
    p_iso.add_argument("--text", action="store_true", help="Print concise human-readable stage isolation lines instead of JSON")
    p_iso.add_argument("--json-out", type=Path, default=None)

    p_study = sub.add_parser("study", help="Run Tier-1 kinematic or Tier-2 3D MuJoCo sweeps over parameter values or partner sets.")
    p_study.add_argument("--scenario", required=True, type=Path)
    p_study.add_argument("--mode", choices=["kinematic", "physics3d"], default="kinematic", help="Simulation fidelity tier (default: kinematic)")
    p_study.add_argument("--workers", type=int, default=1, help="Parallel worker processes for (value, seed) sweep tasks (default: 1)")
    p_study.add_argument("--strict-qc", action="store_true", help="Exit non-zero when any focal run fails strict QC")
    p_study.add_argument("--sweep", default=None, help="Sweep spec: <botId|*>:<dot.path>=v1,v2,...")
    p_study.add_argument("--partners", action="append", default=[], help="Partner ecosystem/alliance JSON path(s), repeatable or comma-separated")
    p_study.add_argument("--focal-slot", default="B1", help="Focal robot ID held constant during --partners sweeps (default: B1)")
    _add_common_swap_args(p_study)
    p_study.add_argument("--seeds", type=int, default=1)
    p_study.add_argument("--seconds", type=float, default=None)
    p_study.add_argument("--isolate-solo", action="store_true", help="Run solo-cycle stage fault isolation on the focal slot for each evaluated case")
    p_study.add_argument("--text", action="store_true", help="Print concise human-readable sweep summary instead of JSON")
    p_study.add_argument("--json-out", type=Path, default=None)

    p_insp = sub.add_parser("inspect-behavior", help="Run a fast (<2s) kinematic trace and print module switches, custom reasons and driver faults.")
    p_insp.add_argument("--scenario", required=True, type=Path)
    p_insp.add_argument("--robot", default=None, help="Filter timeline to one robot ID")
    p_insp.add_argument("--seconds", type=float, default=30.0)
    _add_common_swap_args(p_insp)
    p_insp.add_argument("--seed", type=int, default=None)
    p_insp.add_argument("--text", action="store_true", help="Print concise human-readable timeline lines instead of JSON")
    p_insp.add_argument("--json-out", type=Path, default=None)

    p_ref = sub.add_parser("refresh-viewer", help="Refresh viewer HTML/JS/CSS and stamp fieldCadSha256 in an existing packed replay directory.")
    p_ref.add_argument("--dir", required=True, type=Path, dest="replays_dir", help="Existing packed replay directory containing manifest.json")
    p_ref.add_argument("--season", required=True, help="Installed season name or local season pack directory")
    p_ref.add_argument("--no-hydrate-field", action="store_true", help="Skip hydrating the local viewer field GLB cache")

    args = parser.parse_args(argv)
    try:
        return _dispatch(args)
    except (ScenarioConfigError, OSError, json.JSONDecodeError, ValueError) as exc:
        print(f"concept-rehearsal: {exc}", file=sys.stderr)
        return 2


def _dispatch(args: argparse.Namespace) -> int:
    if args.cmd == "refresh-viewer":
        report = refresh_replay_viewer(
            args.replays_dir,
            args.season,
            hydrate_field=not bool(args.no_hydrate_field),
        )
        print(json.dumps(report, indent=2))
        return 0

    rl_override = None
    if args.rate_limit_fire is not None or args.rate_limit_intake is not None:
        rl_override = {
            "firePerS": args.rate_limit_fire,
            "intakePerS": args.rate_limit_intake,
            "basis": args.rate_limit_basis,
        }
    corridor_speed_overrides: dict[str, float] | None = None
    raw_corridor_speeds = getattr(args, "corridor_speeds", None) or []
    if raw_corridor_speeds:
        corridor_speed_overrides = {}
        for item in raw_corridor_speeds:
            if "=" not in str(item):
                raise ValueError(f"Invalid --corridor-speed '{item}': expected <edgeId|tag>=<factor>")
            k_part, v_part = str(item).split("=", 1)
            corridor_speed_overrides[k_part.strip()] = float(v_part.strip())
    common_kw = dict(
        blue_alliance_path=args.blue_alliance,
        red_alliance_path=args.red_alliance,
        mirror_slots=args.mirror_slots,
        rate_limits_override=rl_override,
        corridor_speed_overrides=corridor_speed_overrides,
        clearance_margin_override=args.clearance_margin,
        use_season_stock_override=bool(args.use_season_stock),
        staffed_supply_interval_s=args.staffed_supply_interval,
        staffed_supply_count=args.staffed_supply_count,
    )
    if args.cmd == "match":
        want_iso = bool(getattr(args, "isolate_solo", False))
        if want_iso:
            res, run_ctx = _load_scenario_and_run(
                args.scenario, args.mode, args.seconds, args.overrides, args.swaps, args.seed,
                args.swap_behaviors, args.swap_drivers, args.ecosystem,
                focal_robot_id=args.focal_slot,
                same_as_focal_override=bool(args.same_as_focal),
                return_context=True,
                **common_kw,
            )
            iso_report = run_solo_cycle_isolation(
                res,
                bot_id=args.focal_slot,
                mode=args.mode,
                seconds=float(res.get("durationS") or args.seconds or 166.0),
                seed=int(args.seed or 1),
                scenario=run_ctx["scenario"],
                season=run_ctx["season"],
                field=run_ctx["field"],
            )
            res["soloCycleReport"] = iso_report
            res.setdefault("summary", {})["soloCycleReport"] = iso_report
            if isinstance(iso_report.get("soloAudit"), dict):
                res["summary"]["soloAudit"] = iso_report["soloAudit"]
            _surface_diagnostics(res)
            _apply_strict_solo_audit_qc(res, args.focal_slot, bool(getattr(args, "strict_qc", False)))
        else:
            res = _load_scenario_and_run(
                args.scenario, args.mode, args.seconds, args.overrides, args.swaps, args.seed,
                args.swap_behaviors, args.swap_drivers, args.ecosystem,
                focal_robot_id=args.focal_slot,
                same_as_focal_override=bool(args.same_as_focal),
                **common_kw,
            )
        qc = (res.get("summary") or {}).get("matchQc") or {}
        if getattr(args, "strict_qc", False):
            if getattr(args, "strict_qc_all_bots", False):
                strict_failed = bool(qc and not qc.get("passed", True))
            else:
                inc = attribute_match_incidents(
                    qc if isinstance(qc, dict) else None,
                    None,
                    getattr(args, "focal_slot", None),
                    is_solo=bool(want_iso),
                )
                strict_failed = not bool(inc.get("focalQcPassed", True))
        else:
            strict_failed = False
        if args.pack_viewer is not None and not strict_failed:
            cad_json_path, field_cad_sha256 = _resolve_scenario_cad_map(args.scenario)
            pack_replay_viewer(
                args.pack_viewer,
                [res],
                args.season_label,
                caption=_load_text_or_file(args.caption),
                project_score=_load_json_or_file(args.project_score),
                append=bool(args.append),
                clean_replays=bool(getattr(args, "clean_replays", False)),
                run_id=args.run_id,
                run_title=args.run_title,
                why=_load_text_or_file(args.why),
                role_id=getattr(args, "role_id", None),
                context_id=getattr(args, "context_id", None),
                study_id=getattr(args, "study_id", None),
                focal_slot=getattr(args, "focal_slot", None),
                field_cad_sha256=field_cad_sha256,
                cad_json_path=cad_json_path,
                hydrate_field=not bool(args.no_hydrate_field),
            )
        payload = {"scenarioId": res["scenarioId"], "summary": res["summary"]}
        if "soloCycleReport" in res:
            payload["soloCycleReport"] = res["soloCycleReport"]
        if args.json_out is not None:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(json.dumps(res, separators=(",", ":")) + "\n", encoding="utf-8")
        print(json.dumps(payload, indent=2))
        if strict_failed:
            return 1
        return 0

    if args.cmd == "isolate":
        res, run_ctx = _load_scenario_and_run(
            args.scenario, args.mode, args.seconds, args.overrides, args.swaps, args.seed,
            args.swap_behaviors, args.swap_drivers, args.ecosystem,
            solo_bot_id=args.bot,
            return_context=True,
            **common_kw,
        )
        iso_report = run_solo_cycle_isolation(
            res,
            bot_id=args.bot,
            mode=args.mode,
            seconds=float(res.get("durationS") or args.seconds or 166.0),
            seed=int(args.seed or 1),
            scenario=run_ctx["scenario"],
            season=run_ctx["season"],
            field=run_ctx["field"],
        )
        res["soloCycleReport"] = iso_report
        res.setdefault("summary", {})["soloCycleReport"] = iso_report
        if isinstance(iso_report.get("soloAudit"), dict):
            res["summary"]["soloAudit"] = iso_report["soloAudit"]
        _surface_diagnostics(res)
        _apply_strict_solo_audit_qc(res, args.bot, bool(getattr(args, "strict_qc", False)))
        qc = (res.get("summary") or {}).get("matchQc") or {}
        if getattr(args, "strict_qc", False):
            if getattr(args, "strict_qc_all_bots", False):
                strict_failed = bool(qc and not qc.get("passed", True))
            else:
                inc = attribute_match_incidents(
                    qc if isinstance(qc, dict) else None,
                    None,
                    args.bot,
                    is_solo=True,
                )
                strict_failed = not bool(inc.get("focalQcPassed", True))
        else:
            strict_failed = False
        if args.pack_viewer is not None and not strict_failed:
            cad_json_path, field_cad_sha256 = _resolve_scenario_cad_map(args.scenario)
            pack_replay_viewer(
                args.pack_viewer,
                [res],
                args.season_label,
                append=bool(args.append),
                clean_replays=bool(getattr(args, "clean_replays", False)),
                run_id=args.run_id or f"solo-{args.bot.lower()}-s{args.seed or 1}",
                run_title=args.run_title,
                why=_load_text_or_file(args.why),
                field_cad_sha256=field_cad_sha256,
                cad_json_path=cad_json_path,
                hydrate_field=not bool(args.no_hydrate_field),
            )
        report = {
            "scenarioId": res["scenarioId"],
            "bot": args.bot,
            "mode": (res.get("summary") or {}).get("mode", args.mode),
            "summary": res["summary"],
            "soloCycleReport": iso_report,
        }
        if args.json_out is not None:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(json.dumps(res, separators=(",", ":")) + "\n", encoding="utf-8")
        if args.text:
            print(f"Solo cycle isolation: {res['scenarioId']} ({args.bot}, {report['mode']}, BLUE={(res.get('summary') or {}).get('blueMatchPoints', 0.0)})")
            for adv in (res.get("summary") or {}).get("drivetrainAdvisories") or ():
                rid_lbl = f"{adv['robot']} " if adv.get("robot") else ""
                print(f"  [ADVISORY] {rid_lbl}{adv.get('code')}: {adv.get('message')}")
            print(format_solo_cycle_report_text(iso_report))
        else:
            print(json.dumps(report, indent=2))
        if strict_failed:
            return 1
        return 0

    if args.cmd == "qc":
        res = _load_scenario_and_run(
            args.scenario, args.mode, args.seconds, args.overrides, args.swaps, args.seed,
            args.swap_behaviors, args.swap_drivers, args.ecosystem,
            save_frames=False,
            **common_kw,
        )
        summary = res.get("summary") or {}
        qc = summary.get("matchQc") or {"passed": True, "status": "PASS", "failureCount": 0, "failures": []}
        report = {
            "scenarioId": res["scenarioId"],
            "mode": summary.get("mode", args.mode),
            "blueMatchPoints": summary.get("blueMatchPoints", 0.0),
            "redMatchPoints": summary.get("redMatchPoints", 0.0),
            "matchQc": qc,
        }
        for key in ("peakPitchDeg", "missedShots", "areaCoverage", "drivetrainAdvisories"):
            if key in summary:
                report[key] = summary[key]
        if args.json_out is not None:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        if args.text:
            print(f"[{qc.get('status', 'PASS')}] {res['scenarioId']} ({report['mode']}) BLUE={report['blueMatchPoints']} RED={report['redMatchPoints']}")
            if "peakPitchDeg" in summary:
                print(f"  peakPitchDeg={summary['peakPitchDeg']}")
            if "missedShots" in summary:
                print(f"  missedShots={json.dumps(summary['missedShots'])}")
            for adv in summary.get("drivetrainAdvisories") or ():
                rid_lbl = f"{adv['robot']} " if adv.get("robot") else ""
                print(f"  [ADVISORY] {rid_lbl}{adv.get('code')}: {adv.get('message')}")
            for fail in qc.get("failures") or ():
                print(f"  FAIL {fail.get('code')}: {fail.get('detail')}")
        else:
            print(json.dumps(report, indent=2))
        return 0 if qc.get("passed", True) else 1

    if args.cmd == "inspect-behavior":
        res = _load_scenario_and_run(
            args.scenario, "kinematic", args.seconds, args.overrides, args.swaps, args.seed,
            args.swap_behaviors, args.swap_drivers, args.ecosystem,
            **common_kw,
        )
        report = build_behavior_timeline(res, args.robot)
        if args.json_out is not None:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(format_behavior_timeline_text(report) if args.text else json.dumps(report, indent=2))
        return 0

    partner_paths: list[Path] = []
    for entry in getattr(args, "partners", None) or ():
        for part in str(entry).split(","):
            if part.strip():
                partner_paths.append(Path(part.strip()))
    if not args.sweep and not partner_paths:
        raise ValueError("study requires --sweep or --partners")

    study_mode = str(getattr(args, "mode", "kinematic") or "kinematic")
    study_workers = int(getattr(args, "workers", 1) or 1)
    if study_workers < 1:
        raise ValueError("--workers must be a positive integer")
    study_strict_qc = bool(getattr(args, "strict_qc", False))
    study_text = bool(getattr(args, "text", False))
    seed_count = max(1, int(args.seeds))

    if partner_paths:
        partner_specs: list[dict[str, Any]] = []
        partner_tasks: list[dict[str, Any]] = []
        for p_idx, p_path in enumerate(partner_paths):
            doc = json.loads(p_path.read_text(encoding="utf-8"))
            schema = doc.get("schema")
            p_id = str(doc.get("id") or p_path.stem)
            kw = dict(common_kw)
            eco_p = args.ecosystem
            if schema == "agent-frc/concept-alliance@1":
                kw["blue_alliance_path"] = p_path
            elif schema == "agent-frc/concept-ecosystem@1":
                eco_p = p_path
            else:
                raise ValueError(f"{p_path}: --partners expects agent-frc/concept-ecosystem@1 or agent-frc/concept-alliance@1")
            partner_specs.append({"partnerSet": p_id, "file": str(p_path)})
            for seed in range(1, seed_count + 1):
                partner_tasks.append({
                    "kind": "partner",
                    "idx": p_idx,
                    "seed": seed,
                    "scenario": args.scenario,
                    "mode": study_mode,
                    "seconds": args.seconds,
                    "overrides": list(args.overrides),
                    "swaps": list(args.swaps),
                    "swap_behaviors": list(args.swap_behaviors),
                    "swap_drivers": list(args.swap_drivers),
                    "ecosystem": eco_p,
                    "focal_slot": args.focal_slot,
                    "common_kw": kw,
                })
        if study_workers > 1 and len(partner_tasks) > 1:
            with ProcessPoolExecutor(max_workers=min(study_workers, len(partner_tasks))) as pool:
                partner_outcomes = list(pool.map(_run_study_task, partner_tasks))
        else:
            partner_outcomes = [_run_study_task(t) for t in partner_tasks]
        by_partner: dict[int, list[dict[str, Any]]] = {}
        for out in partner_outcomes:
            by_partner.setdefault(int(out["idx"]), []).append(out)
        partner_rows = []
        for p_idx, spec in enumerate(partner_specs):
            outs = sorted(by_partner.get(p_idx, []), key=lambda o: int(o["seed"]))
            blue_pts = [float(o["bluePoints"]) for o in outs]
            margins = [float(o["margin"]) for o in outs]
            qc_failures = sum(1 for o in outs if o.get("qcFailed"))
            last_out = outs[-1] if outs else None
            mean_margin = sum(margins) / len(margins) if margins else 0.0
            partner_rows.append({
                "partnerSet": spec["partnerSet"],
                "file": spec["file"],
                "meanBluePoints": round(sum(blue_pts) / len(blue_pts), 2) if blue_pts else 0.0,
                "seBluePoints": round(_sample_se(blue_pts), 3),
                "seedBlueScores": [round(s, 2) for s in blue_pts],
                "meanMargin": round(mean_margin, 2),
                "margins": [round(m, 2) for m in margins],
                "qcFailures": qc_failures,
                "violationCount": last_out["violationCount"] if last_out else 0,
            })
        ms = [r["meanMargin"] for r in partner_rows]
        strict_qc_passed = all(r["qcFailures"] == 0 for r in partner_rows)
        report = {
            "scenario": str(args.scenario),
            "mode": study_mode,
            "focalSlot": args.focal_slot,
            "seeds": seed_count,
            "strictQcPassed": strict_qc_passed,
            "partnerResults": partner_rows,
            "spread": round(max(ms) - min(ms), 2) if ms else 0.0,
        }
        if args.json_out is not None:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        if study_text:
            print(f"Study partners: {args.scenario} (mode={study_mode}, focal={args.focal_slot}, seeds={seed_count}, strictQcPassed={strict_qc_passed})")
            for r in partner_rows:
                print(f"  {r['partnerSet']}: meanBlue={r['meanBluePoints']} ± {r['seBluePoints']} pts, meanMargin={r['meanMargin']} (qcFailures={r['qcFailures']})")
        else:
            print(json.dumps(report, indent=2))
        if study_strict_qc and not strict_qc_passed:
            return 1
        return 0

    lhs, raw_vals = args.sweep.split("=", 1)
    values = [v.strip() for v in raw_vals.split(",") if v.strip()]
    isolate_solo = bool(getattr(args, "isolate_solo", False))
    sweep_tasks: list[dict[str, Any]] = []
    for val_idx, raw_v in enumerate(values):
        for seed in range(1, seed_count + 1):
            sweep_tasks.append({
                "kind": "sweep",
                "idx": val_idx,
                "raw_v": raw_v,
                "seed": seed,
                "scenario": args.scenario,
                "mode": study_mode,
                "seconds": args.seconds,
                "overrides": [*args.overrides, f"{lhs}={raw_v}"],
                "swaps": list(args.swaps),
                "swap_behaviors": list(args.swap_behaviors),
                "swap_drivers": list(args.swap_drivers),
                "ecosystem": args.ecosystem,
                "focal_slot": args.focal_slot,
                "isolate_solo": isolate_solo,
                "strict_qc": study_strict_qc,
                "common_kw": dict(common_kw),
            })
    if study_workers > 1 and len(sweep_tasks) > 1:
        with ProcessPoolExecutor(max_workers=min(study_workers, len(sweep_tasks))) as pool:
            sweep_outcomes = list(pool.map(_run_study_task, sweep_tasks))
    else:
        sweep_outcomes = [_run_study_task(t) for t in sweep_tasks]
    by_val: dict[int, list[dict[str, Any]]] = {}
    for out in sweep_outcomes:
        by_val.setdefault(int(out["idx"]), []).append(out)
    rows = []
    for val_idx, raw_v in enumerate(values):
        outs = sorted(by_val.get(val_idx, []), key=lambda o: int(o["seed"]))
        run_scores = [float(o["bluePoints"]) for o in outs]
        qc_failures = sum(1 for o in outs if o.get("qcFailed"))
        last_out = outs[-1] if outs else None
        row_entry: dict[str, Any] = {
            "axis": lhs,
            "value": parse_scalar(raw_v),
            "meanBluePoints": round(sum(run_scores) / len(run_scores), 2) if run_scores else 0.0,
            "seBluePoints": round(_sample_se(run_scores), 3),
            "seedBlueScores": [round(s, 2) for s in run_scores],
            "qcFailures": qc_failures,
            "violationCount": last_out["violationCount"] if last_out else 0,
            "timeDiagnostics": last_out["timeDiagnostics"] if last_out else {},
        }
        if last_out is not None and last_out.get("soloCycleReport") is not None:
            row_entry["soloCycleReport"] = last_out["soloCycleReport"]
        rows.append(row_entry)
    strict_qc_passed = all(r["qcFailures"] == 0 for r in rows)
    report = {
        "scenario": str(args.scenario),
        "mode": study_mode,
        "axis": lhs,
        "seeds": seed_count,
        "strictQcPassed": strict_qc_passed,
        "results": rows,
    }
    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    if study_text:
        print(f"Study sweep: {args.scenario} (axis={lhs}, mode={study_mode}, seeds={seed_count}, strictQcPassed={strict_qc_passed})")
        for r in rows:
            print(f"  {r['value']}: mean={r['meanBluePoints']} ± {r['seBluePoints']} pts (qcFailures={r['qcFailures']})")
    else:
        print(json.dumps(report, indent=2))
    if study_strict_qc and not strict_qc_passed:
        return 1
    return 0


def _sample_se(values: list[float]) -> float:
    n = len(values)
    if n < 2:
        return 0.0
    mean = sum(values) / n
    variance = sum((x - mean) ** 2 for x in values) / (n - 1)
    return math.sqrt(variance / n)


def _run_study_task(task: dict[str, Any]) -> dict[str, Any]:
    """Top-level picklable worker for study --sweep and --partners (Windows-safe)."""
    kind = task["kind"]
    mode = str(task["mode"])
    seed = int(task["seed"])
    common_kw = dict(task.get("common_kw") or {})
    if kind == "partner":
        r = _load_scenario_and_run(
            task["scenario"], mode, task["seconds"], task["overrides"],
            task["swaps"], seed, task["swap_behaviors"], task["swap_drivers"], task["ecosystem"],
            save_frames=False,
            focal_robot_id=task["focal_slot"],
            **common_kw,
        )
        summary = r.get("summary") or {}
        bp = float(summary.get("blueMatchPoints", 0.0))
        rp = float(summary.get("redMatchPoints", 0.0))
        qc = summary.get("matchQc") or {}
        return {
            "idx": int(task["idx"]),
            "seed": seed,
            "bluePoints": bp,
            "margin": bp - rp,
            "qcFailed": bool(isinstance(qc, dict) and qc and not qc.get("passed", True)),
            "violationCount": int(summary.get("violationCount", 0)),
        }
    isolate_solo = bool(task.get("isolate_solo", False))
    last_iso = None
    if isolate_solo:
        r, run_ctx = _load_scenario_and_run(
            task["scenario"], mode, task["seconds"], task["overrides"],
            task["swaps"], seed, task["swap_behaviors"], task["swap_drivers"], task["ecosystem"],
            save_frames=True,
            solo_bot_id=task["focal_slot"],
            return_context=True,
            **common_kw,
        )
        last_iso = run_solo_cycle_isolation(
            r,
            bot_id=task["focal_slot"],
            mode=mode,
            seconds=float(r.get("durationS") or task["seconds"] or 166.0),
            seed=seed,
            scenario=run_ctx["scenario"],
            season=run_ctx["season"],
            field=run_ctx["field"],
        )
        r["soloCycleReport"] = last_iso
        r.setdefault("summary", {})["soloCycleReport"] = last_iso
        if isinstance(last_iso.get("soloAudit"), dict):
            r["summary"]["soloAudit"] = last_iso["soloAudit"]
        _surface_diagnostics(r)
        _apply_strict_solo_audit_qc(r, task["focal_slot"], bool(task.get("strict_qc", False)))
    else:
        r = _load_scenario_and_run(
            task["scenario"], mode, task["seconds"], task["overrides"],
            task["swaps"], seed, task["swap_behaviors"], task["swap_drivers"], task["ecosystem"],
            save_frames=False,
            solo_bot_id=None,
            **common_kw,
        )
    summary = r.get("summary") or {}
    qc = summary.get("matchQc") or {}
    return {
        "idx": int(task["idx"]),
        "seed": seed,
        "bluePoints": float(summary.get("blueMatchPoints", 0.0)),
        "qcFailed": bool(isinstance(qc, dict) and qc and not qc.get("passed", True)),
        "violationCount": int(summary.get("violationCount", 0)),
        "timeDiagnostics": summary.get("timeDiagnostics", {}),
        "soloCycleReport": last_iso,
    }


if __name__ == "__main__":
    raise SystemExit(main())
