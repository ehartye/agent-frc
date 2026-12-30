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


def parse_scalar(text: str) -> Any:
    low = text.strip().lower()
    if low == "true":
        return True
    if low == "false":
        return False
    try:
        return int(text) if text.strip().lstrip("-").isdigit() else float(text)
    except ValueError:
        return text


def apply_dot_override(doc: dict[str, Any], dot_path: str, raw_val: Any) -> dict[str, Any]:
    """Return a copy of a concept@1 document with one dot-path overridden in memory."""
    out = copy.deepcopy(doc)
    parts = [p for p in dot_path.split(".") if p]
    if not parts:
        raise ValueError("override path must be non-empty")
    cur: Any = out
    for key in parts[:-1]:
        if isinstance(cur, list):
            cur = cur[int(key)]
        else:
            if key not in cur or cur[key] is None:
                cur[key] = {}
            cur = cur[key]
    last = parts[-1]
    target = cur[int(last)] if isinstance(cur, list) else cur.get(last)
    if isinstance(target, dict) and "value" in target:
        target["value"] = raw_val
        target["basis"] = f"{target.get('basis', '')} (what-if override)".strip()
    elif isinstance(target, dict) and "min" in target and "max" in target and isinstance(raw_val, (int, float)):
        target["min"] = target["max"] = raw_val
    elif isinstance(cur, list):
        cur[int(last)] = raw_val
    else:
        cur[last] = raw_val
    return out


def bottleneck_hint_from_buckets(
    buckets: dict[str, Any],
    latched_s: float | None = None,
    *,
    refused_corridors: list[dict[str, Any]] | None = None,
    rate_limited: list[str] | None = None,
    output_kinds: set[str] | None = None,
    activity_count: int | None = None,
    decline_reasons: list[str] | None = None,
    self_hits: int = 0,
) -> str:
    """Turn kernel numeric timeBuckets and solver diagnostics into one concise, season-neutral coaching hint."""
    if int(self_hits or 0) > 0:
        return (
            f"Launcher self-obstruction ({int(self_hits)} self-hits): launched pieces collided with the robot's own "
            "hopper/mast; lower firing-sector hopper wall or raise releaseHeight"
        )
    idle_s = float(buckets.get("idleOrDisabledS", 0.0))
    w_wait = float(buckets.get("windowWaitS", 0.0))
    t_empty = float(buckets.get("travelEmptyS", 0.0))
    t_loaded = float(buckets.get("travelLoadedS", 0.0))
    t_acq = float(buckets.get("acquireS", 0.0))
    t_del = float(buckets.get("deliverS", 0.0))
    t_end = float(buckets.get("endgameS", 0.0))
    total_s = idle_s + w_wait + t_empty + t_loaded + t_acq + t_del + t_end
    if (total_s > 0.0 and idle_s >= 0.5 * total_s) or (activity_count == 0 and idle_s >= 10.0):
        why = "; ".join(decline_reasons[:2]) if decline_reasons else "no eligible behavior or compatible scoring target"
        return f"Idle ({idle_s:.0f}s): {why}"
    no_sol = int(buckets.get("noSolutions", 0))
    lz_ref = int(buckets.get("launchZoneRefusals", 0))
    rl_blk = int(buckets.get("routeLimitBlocks", 0))
    obs_ov = int(buckets.get("obstacleOverlapFrames", 0))
    rob_ov = int(buckets.get("robotOverlapFrames", 0))
    if no_sol >= 3:
        return f"Ballistic launch unsolvable ({no_sol} ticks): check releaseHeight, launchSpeed band, elevation limits, or shooting poses"
    if lz_ref >= 3:
        return f"Launch-zone refusal ({lz_ref} ticks): robot attempted to fire outside an allowed launch zone; move shootPosesXY inside the zone"
    if rl_blk >= 3:
        return f"Route-budget idle ({rl_blk} ticks): every reachable stock target exceeded max_route_m/max_route_s; raise route limit or add a nearer supply"
    if obs_ov >= 3:
        return f"Field obstacle overlap ({obs_ov} frames): robot footprint intersected a field solid; adjust approach poses or corridor nodes"
    if rob_ov >= 3:
        return f"Robot-to-robot overlap ({rob_ov} frames): robots wedged in a tight choke; stagger approach poses or widen corridor clearance"
    actionable_refusals = [
        rc for rc in (refused_corridors or ())
        if float(rc.get("limitM", 1.0)) > 0.10
    ]
    if actionable_refusals:
        first = actionable_refusals[0]
        r_m = float(first.get("robotM", 0.0))
        m_m = float(first.get("marginM", 0.0))
        l_m = float(first.get("limitM", 0.0))
        tag = first.get("tag") or first.get("id") or "corridor"
        why = first.get("reason", "envelope_blocked")
        if why in ("height_blocked", "ceiling_zone_blocked", "width_blocked"):
            return f"Corridor refused ({tag}: {why}, {r_m:.3f} + {m_m:.3f} > {l_m:.3f} m): lower stowed envelope or review clearanceMarginM"
    d_commits = int(buckets.get("doubleCommits", 0))
    c_blocks = int(buckets.get("corridorBlocks", 0))
    hesitations = int(buckets.get("hesitations", 0))
    if d_commits >= 3:
        return f"Partner coordination loss ({d_commits} double-commits): test separate area assignments or lower reliance on shared stock"
    if c_blocks >= 3:
        return f"Choke-point denial ({c_blocks} corridor blocks): test alternate passage envelope, ferrying over traffic, or ranged output"
    if hesitations >= 5:
        return f"Driver hesitation loss ({hesitations} mode-switch stalls): simplify behavior stack or increase arbiter commitment_s"
    if rate_limited:
        cap_str = "/".join(rate_limited)
        return f"Capped by scenario rateLimits ({cap_str}): robot port rate exceeds the active study/scenario ceiling"
    if w_wait >= 18.0:
        return f"Window-wait bound ({w_wait:.0f}s sitting full): test larger capacity or ferry_stock"
    if t_empty > t_loaded + 18.0 and t_empty >= 30.0:
        return f"Empty-travel bound ({t_empty:.0f}s): test dual-face intake or higher drive.topSpeed"
    if t_loaded >= 32.0:
        has_ranged = output_kinds is None or ("ranged" in output_kinds)
        if has_ranged:
            return f"Loaded-return bound ({t_loaded:.0f}s): test low-clearance corridor envelope or shoot-on-the-move"
        return f"Loaded-return bound ({t_loaded:.0f}s): test higher drive.topSpeed, nearer supply, or faster placement liftRate"
    if t_acq >= 24.0:
        return f"Acquisition bound ({t_acq:.0f}s): test wider intake or faster secondsPerPiece"
    if t_end >= 12.0 and latched_s is None:
        return f"Endgame approach missed latch ({t_end:.0f}s): start endgame earlier or widen approach"
    return f"Balanced loop ({t_del:.0f}s scoring, {t_empty + t_loaded:.0f}s travel, {w_wait:.0f}s window-wait)"


def _check_graph_connectivity(graph_raw: dict[str, Any]) -> list[str]:
    nodes = [str(n.get("id")) for n in (graph_raw.get("nodes") or ()) if isinstance(n, dict) and n.get("id")]
    if len(nodes) <= 1:
        return []
    adj: dict[str, set[str]] = {n: set() for n in nodes}
    for e in graph_raw.get("edges") or ():
        if not isinstance(e, dict):
            continue
        u = str(e.get("a") or e.get("from") or "")
        v = str(e.get("b") or e.get("to") or "")
        if u in adj and v in adj:
            adj[u].add(v)
            adj[v].add(u)
    visited: set[str] = set()
    components = 0
    for n in nodes:
        if n in visited:
            continue
        components += 1
        stack = [n]
        while stack:
            cur = stack.pop()
            if cur in visited:
                continue
            visited.add(cur)
            stack.extend(adj[cur] - visited)
    if components > 1:
        return [f"Corridor graph has {components} disconnected components across {len(nodes)} nodes; robots may stall with route_blocked."]
    return []


def _infer_decline_reasons(
    robots: list[Any],
    scoring: dict[str, Any],
    stock_list: list[Any],
    staffed_supplies: tuple[Any, ...],
    banking_targets: dict[str, Any] | None = None,
) -> dict[str, list[str]]:
    reasons_by_bot: dict[str, list[str]] = {}
    stock_areas = {str(s.area) for s in stock_list if getattr(s, "area", "")} | {str(s.area) for s in staffed_supplies if getattr(s, "area", "")}
    for r in robots:
        reasons: list[str] = []
        behaviors = getattr(r.policy, "behaviors", ()) or ()
        mod_names = {str(getattr(b, "module", "")) for b in behaviors}
        is_pure_banker = ("bank_stock" in mod_names) and ("score_target" not in mod_names) and bool((banking_targets or {}).get(r.alliance))
        t_raw = scoring.get(r.alliance)
        targets = list(t_raw) if isinstance(t_raw, tuple) else ([t_raw] if t_raw is not None else [])
        target_kinds = {getattr(t, "mode", None) or getattr(t, "kind", "ranged") for t in targets}
        bot_out_kinds = {getattr(o, "kind", "ranged") for o in getattr(r.spec, "outputs", ())}
        if not is_pure_banker:
            if targets and bot_out_kinds and not (bot_out_kinds & target_kinds):
                reasons.append(
                    f"score_target: robot outputs {sorted(bot_out_kinds)} do not match any {r.alliance} target kind {sorted(target_kinds)}"
                )
            elif not targets:
                reasons.append(f"score_target: no scoringTargets defined for {r.alliance}")
        opp_tag = " red " if r.alliance == "BLUE" else " blue "
        usable_stock_areas = {a for a in stock_areas if opp_tag not in f" {a} "}
        usable_stock_bases = {a.split(" ", 1)[0] for a in usable_stock_areas}
        pol_areas = getattr(r.policy, "areas", None)
        if pol_areas is None and getattr(r.policy, "stock_selector", None) is not None:
            pol_areas = getattr(r.policy.stock_selector, "areas", None)
        sel_areas = set(pol_areas.keys()) if isinstance(pol_areas, dict) or hasattr(pol_areas, "keys") else set()
        if sel_areas and usable_stock_areas and not (sel_areas & (usable_stock_areas | usable_stock_bases)):
            reasons.append(
                f"collect_stock: 0 pieces in policy areas {sorted(sel_areas)[:3]}; available stock areas: {sorted(usable_stock_areas)[:4]}"
            )
        if reasons:
            reasons_by_bot[r.id] = reasons
    return reasons_by_bot


def attach_coaching_hints(
    summary: dict[str, Any],
    *,
    output_kinds_by_robot: dict[str, set[str]] | None = None,
    decline_reasons_by_robot: dict[str, list[str]] | None = None,
) -> dict[str, Any]:
    """Attach season-neutral ``bottleneckHint`` entries onto a kernel summary's timeBuckets."""
    out = copy.deepcopy(summary)
    buckets_map = out.get("timeBuckets") or {}
    latched_map = out.get("latchedAtS") or {}
    refused_map = out.get("refusedCorridors") or {}
    limited_map = out.get("rateLimitedRobots") or {}
    cap_map = out.get("capturedCounts") or {}
    shot_map = out.get("shotCounts") or {}
    placed_map = out.get("placedCounts") or {}
    self_hit_map = out.get("selfHitCount") or {}
    diagnostics = {}
    for rid, b in buckets_map.items():
        act = int(cap_map.get(rid, 0)) + int(shot_map.get(rid, 0)) + int(placed_map.get(rid, 0))
        d_reasons = (decline_reasons_by_robot or {}).get(rid)
        s_hits = int(self_hit_map.get(rid, 0) or 0)
        diag_row = {
            **b,
            "bottleneckHint": bottleneck_hint_from_buckets(
                b,
                latched_map.get(rid),
                refused_corridors=refused_map.get(rid),
                rate_limited=limited_map.get(rid),
                output_kinds=(output_kinds_by_robot or {}).get(rid),
                activity_count=act,
                decline_reasons=d_reasons,
                self_hits=s_hits,
            ),
        }
        if d_reasons:
            diag_row["declineReasons"] = d_reasons
        diagnostics[rid] = diag_row
    out["timeDiagnostics"] = diagnostics
    return out


def drivetrain_advisories_for_raw(raw_bot: dict[str, Any], robot_id: str | None = None) -> list[dict[str, Any]]:
    """Return non-blocking drivetrain advisories for one ``frc-design-kernel/concept@1`` document."""
    drive_raw = raw_bot.get("drive") if isinstance(raw_bot, dict) else None
    drive_type = str((drive_raw or {}).get("type") or "swerve")
    canon = "differential" if drive_type == "tank" else drive_type
    advisories: list[dict[str, Any]] = []
    prefix = {"robot": robot_id} if robot_id else {}
    if canon == "differential":
        for inp in (raw_bot.get("inputs") or ()):
            if not isinstance(inp, dict):
                continue
            face = inp.get("face")
            if face in ("left", "right"):
                pid = str(inp.get("id") or "")
                advisories.append({
                    **prefix,
                    "code": "nonholonomic_side_input",
                    "severity": "advisory",
                    "driveType": drive_type,
                    "portId": pid,
                    "face": face,
                    "message": (
                        f'Differential/tank chassis declares {face}-face input port "{pid}": '
                        "nonholonomic drivetrain cannot strafe into a side face and must pivot on approach."
                    ),
                })
        for out in (raw_bot.get("outputs") or ()):
            if not isinstance(out, dict):
                continue
            face = out.get("face")
            ranged = out.get("ranged") if isinstance(out.get("ranged"), dict) else None
            has_turret = bool(ranged and ranged.get("turret") is not None)
            if face in ("left", "right") and not has_turret:
                pid = str(out.get("id") or "")
                advisories.append({
                    **prefix,
                    "code": "nonholonomic_side_output",
                    "severity": "advisory",
                    "driveType": drive_type,
                    "portId": pid,
                    "face": face,
                    "message": (
                        f'Differential/tank chassis declares fixed {face}-face output port "{pid}" without a turret: '
                        "nonholonomic drivetrain cannot strafe into a side face and must pivot on approach."
                    ),
                })
    elif canon == "mecanum":
        advisories.append({
            **prefix,
            "code": "mecanum_physics3d_check",
            "severity": "advisory",
            "driveType": drive_type,
            "message": "Mecanum drivetrain: verify crabbed-ramp slip and lateral defense pushing resistance in physics3d.",
        })
    elif canon == "other":
        advisories.append({
            **prefix,
            "code": "other_drive_holonomic_fallback",
            "severity": "advisory",
            "driveType": drive_type,
            "message": (
                'drive.type "other" falls back to holonomic swerve kinematics/dynamics during simulation; '
                "interpret mobility limits accordingly."
            ),
        })
    return advisories


def drivetrain_advisories_for_robots(raw_bots_by_id: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """Collect non-blocking drivetrain advisories across resolved scenario robots."""
    out: list[dict[str, Any]] = []
    for rid, raw_bot in raw_bots_by_id.items():
        out.extend(drivetrain_advisories_for_raw(raw_bot, robot_id=rid))
    return out


def concept_bot_to_si_spec(raw: dict[str, Any], source: str = "<dict>"):
    """Convert a ``frc-design-kernel/concept@1`` JSON dict into a kernel SI ``ConceptRobotSpec``."""
    from frc_design_kernel.source.concept import parse_concept
    from frc_design_kernel.trials.concept_spec import concept_to_robot_spec

    if raw.get("schema") != "frc-design-kernel/concept@1":
        raise ValueError(f"{source}: expected schema frc-design-kernel/concept@1")
    return concept_to_robot_spec(parse_concept(raw))


def _resolve_driver(raw_spec: Any, base_dir: Path):
    from frc_design_kernel.trials.driver_profile import load_driver_profile

    if raw_spec is None:
        return load_driver_profile("elite")
    if isinstance(raw_spec, dict):
        return load_driver_profile(raw_spec)
    text = str(raw_spec).strip()
    low = _DRIVER_ALIASES.get(text.lower(), text.lower())
    if low in DRIVER_PRESETS:
        return load_driver_profile(low)
    p = Path(text)
    if not p.is_absolute():
        p = base_dir / p
    return load_driver_profile(json.loads(p.read_text(encoding="utf-8")))


def _load_ecosystem(path: Path | None) -> tuple[dict[str, dict[str, Any]], Path | None, dict[str, Any]]:
    if path is None:
        return {}, None, {}
    doc = json.loads(path.read_text(encoding="utf-8"))
    if doc.get("schema") != "agent-frc/concept-ecosystem@1":
        raise ValueError(f"{path}: expected schema agent-frc/concept-ecosystem@1")
    slots = doc.get("slots")
    if not isinstance(slots, dict):
        raise ValueError(f"{path}: ecosystem.slots must be an object")
    meta = {
        "sameAsFocal": bool(doc.get("sameAsFocal", False)),
        "driver": doc.get("driver"),
    }
    return slots, path.parent, meta


def _load_alliance_doc(path: Path | None) -> tuple[dict[int, dict[str, Any]], Path | None]:
    if path is None:
        return {}, None
    doc = json.loads(path.read_text(encoding="utf-8"))
    if doc.get("schema") != "agent-frc/concept-alliance@1":
        raise ValueError(f"{path}: expected schema agent-frc/concept-alliance@1")
    members = doc.get("members")
    if not isinstance(members, list) or not members:
        raise ValueError(f"{path}: alliance.members must be a non-empty list")
    by_slot: dict[int, dict[str, Any]] = {}
    for m in members:
        if not isinstance(m, dict) or not isinstance(m.get("slot"), int) or m["slot"] < 1:
            raise ValueError(f"{path}: each alliance member requires a positive integer slot")
        by_slot[int(m["slot"])] = m
    return by_slot, path.parent


def _remap_policy_for_alliance(pol_raw: dict[str, Any], target_alliance: str, native_areas: set[str]) -> dict[str, Any]:
    out = copy.deepcopy(pol_raw)
    al_low = target_alliance.lower()
    src_tag = " red " if target_alliance == "BLUE" else " blue "
    dst_tag = " blue " if target_alliance == "BLUE" else " red "
    if isinstance(out.get("behaviors"), list):
        for beh in out["behaviors"]:
            if not isinstance(beh, dict):
                continue
            if beh.get("module") == "bank":
                beh["module"] = "bank_stock"
            params = beh.get("params")
            if isinstance(params, dict):
                for pk in ("target_key", "targetKey", "buffer_key", "bufferKey"):
                    val = params.get(pk)
                    if isinstance(val, str) and (src_tag in f" {val} " or dst_tag in f" {val} "):
                        params[pk] = val.replace(src_tag, dst_tag)
    sel = out.get("stock_selector")
    if not isinstance(sel, dict) or not isinstance(sel.get("areas"), dict):
        return out
    new_areas: dict[str, Any] = {}
    for area_id, cfg in sel["areas"].items():
        if area_id in native_areas and src_tag not in area_id:
            new_areas[area_id] = cfg
        elif src_tag in area_id or dst_tag in area_id:
            mapped = area_id.replace(src_tag, dst_tag)
            if mapped in native_areas:
                new_areas[mapped] = cfg
            elif area_id in native_areas:
                new_areas[area_id] = cfg
        else:
            # Map bare zone names (e.g. from kickoff:seed-cast) to alliance-qualified or shared native areas.
            direct = f"{area_id} {al_low} 1"
            if direct in native_areas:
                new_areas[direct] = cfg
            else:
                matches = [
                    na for na in sorted(native_areas)
                    if na.startswith(f"{area_id} {al_low} ") or na.startswith(f"{area_id} none ")
                ]
                for na in matches:
                    new_areas[na] = cfg
    if new_areas:
        sel["areas"] = new_areas
    return out


def _parse_slot_swaps(items: list[str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for item in items:
        if "=" not in item:
            raise ValueError(f"Invalid swap '{item}': expected <robotId|*> = <value>")
        k, v = item.split("=", 1)
        out[k.strip()] = v.strip()
    return out


def _poly_area_abs(plan: list[Any] | tuple[Any, ...]) -> float:
    n = len(plan)
    if n < 3:
        return 0.0
    s = 0.0
    for i in range(n):
        x0, y0 = float(plan[i][0]), float(plan[i][1])
        x1, y1 = float(plan[(i + 1) % n][0]), float(plan[(i + 1) % n][1])
        s += x0 * y1 - x1 * y0
    return 0.5 * abs(s)


def _poly_centroid(plan: list[Any] | tuple[Any, ...]) -> tuple[float, float]:
    n = max(1, len(plan))
    return (
        sum(float(p[0]) for p in plan) / n,
        sum(float(p[1]) for p in plan) / n,
    )


def _point_in_poly(xy: tuple[float, float], poly: list[tuple[float, float]] | tuple[tuple[float, float], ...]) -> bool:
    if len(poly) < 3:
        return True
    x, y = float(xy[0]), float(xy[1])
    inside = False
    n = len(poly)
    for i in range(n):
        x0, y0 = float(poly[i][0]), float(poly[i][1])
        x1, y1 = float(poly[(i + 1) % n][0]), float(poly[(i + 1) % n][1])
        if ((y0 > y) != (y1 > y)) and (x < (x1 - x0) * (y - y0) / (y1 - y0 + 1e-18) + x0):
            inside = not inside
    return inside


def _closed_loop(plan: list[Any] | tuple[Any, ...]) -> list[list[float]]:
    pts = [[round(float(p[0]), 4), round(float(p[1]), 4)] for p in plan]
    if pts and pts[0] != pts[-1]:
        pts.append(list(pts[0]))
    return pts


def _build_scoring_target_map(season: Any, scenario: Any) -> dict[tuple[str, str], str]:
    """Map ``(thing_id, item_alliance)`` to scoring alliance (``BLUE``/``RED``) using ``Thing.part_of`` ancestry."""
    from game_model.vocab import ThingKind

    rows = getattr(season, "rows", {}) if season is not None else {}
    mapping: dict[tuple[str, str], str] = {}
    if scenario is None:
        return mapping
    for al in ("BLUE", "RED"):
        targets = scenario.alliance_scoring_targets(al) if hasattr(scenario, "alliance_scoring_targets") else ()
        for tgt in targets:
            for key_attr in ("opening_key", "sensor_key", "support_key", "zone_key"):
                raw_key = str(getattr(tgt, key_attr, "") or "").strip()
                if not raw_key:
                    continue
                parts = raw_key.split()
                tid = parts[0]
                item_al = parts[1].upper() if len(parts) > 1 and parts[1].upper() in ("BLUE", "RED", "NONE") else al
                mapping[(tid, item_al)] = al
                # Walk Thing.part_of upward (excluding ThingKind.FIELD) to tag parent scoring structures.
                stack = list(getattr(rows.get(tid), "part_of", ()))
                seen: set[str] = {tid}
                while stack:
                    parent = stack.pop()
                    pid = getattr(parent, "id", None)
                    if not pid or pid in seen:
                        continue
                    seen.add(pid)
                    if getattr(parent, "kind", None) is ThingKind.FIELD:
                        continue
                    mapping.setdefault((pid, item_al), al)
                    stack.extend(getattr(parent, "part_of", ()))
    return mapping


def _resolve_target_alliance(
    thing_id: str,
    item_al: str,
    season: Any,
    target_map: dict[tuple[str, str], str],
) -> str | None:
    if not target_map:
        return None
    if (thing_id, item_al) in target_map:
        return target_map[(thing_id, item_al)]
    rows = getattr(season, "rows", {}) if season is not None else {}
    stack = list(getattr(rows.get(thing_id), "part_of", ()))
    seen: set[str] = {thing_id}
    while stack:
        parent = stack.pop()
        pid = getattr(parent, "id", None)
        if not pid or pid in seen:
            continue
        seen.add(pid)
        if (pid, item_al) in target_map:
            return target_map[(pid, item_al)]
        stack.extend(getattr(parent, "part_of", ()))
    return None


def _extract_viewer_field_assets(
    field: Any,
    season: Any,
    scenario: Any = None,
    boundary_override: list[Any] | tuple[Any, ...] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
    """Build season-neutral 3D field meshes, filtered floor markings, openings, and typed piece shape."""
    from frc_design_kernel.trials.concept_season_env import extract_traversable_ramps
    from game_model.field import Thing, Zone
    from game_model.geometry import GeometryKind
    from game_model.vocab import Tape, ThingKind

    raw_boundary = getattr(field, "boundary", ()) if field is not None else ()
    if not raw_boundary and boundary_override:
        raw_boundary = boundary_override
    boundary = [(float(p[0]), float(p[1])) for p in raw_boundary if len(p) >= 2]
    boundary_area = _poly_area_abs(boundary)

    white_lines: list[list[list[float]]] = []
    blue_lines: list[list[list[float]]] = []
    red_lines: list[list[list[float]]] = []
    zones: list[dict[str, Any]] = []
    openings: list[dict[str, Any]] = []
    world_meshes: list[dict[str, Any]] = []

    if len(boundary) >= 3:
        white_lines.append(_closed_loop(boundary))
        bxs = [p[0] for p in boundary]
        bys = [p[1] for p in boundary]
        cx = round(0.5 * (min(bxs) + max(bxs)), 4)
        white_lines.append([[cx, round(min(bys), 4)], [cx, round(max(bys), 4)]])

    ramps = extract_traversable_ramps(field) if field is not None else ()
    ramps_by_key: dict[str, list[Any]] = {}
    for rm in ramps:
        ramps_by_key.setdefault(rm.key, []).append(rm)

    target_map = _build_scoring_target_map(season, scenario)
    rows = getattr(season, "rows", {}) if season is not None else {}

    def _add_floor_line(al_name: str, loop: list[list[float]]) -> None:
        if al_name == "BLUE":
            blue_lines.append(loop)
        elif al_name == "RED":
            red_lines.append(loop)
        else:
            white_lines.append(loop)

    items = getattr(field, "items", ()) if field is not None else ()
    for it in items:
        raw_al = getattr(it, "alliance", None)
        al_name = getattr(raw_al, "name", "NONE")
        al = al_name if al_name in ("BLUE", "RED") else "NONE"
        item_key = f"{it.of} {al.lower()} {it.copy}"
        row = rows.get(it.of)
        if it.kind == GeometryKind.SHAPE:
            pcs = list(getattr(it, "pieces", ())) or (
                list(it.configurations[0].pieces) if getattr(it, "configurations", ()) else []
            )
            if it.of.startswith("zone."):
                if isinstance(row, Zone) and row.tape is Tape.INCLUDED:
                    for pc in pcs:
                        if len(getattr(pc, "plan", ())) < 3:
                            continue
                        z0 = float(pc.band[0])
                        if not math.isfinite(z0) or z0 > 0.02:
                            continue
                        centroid = _poly_centroid(pc.plan)
                        if boundary and not _point_in_poly(centroid, boundary):
                            continue
                        area = _poly_area_abs(pc.plan)
                        if boundary_area > 0.0 and area >= 0.48 * boundary_area:
                            continue
                        _add_floor_line(al, _closed_loop(pc.plan))
                        zones.append({
                            "name": item_key,
                            "alliance": al,
                            "plan": [[round(float(p[0]), 4), round(float(p[1]), 4)] for p in pc.plan],
                        })
                continue

            is_marking = (isinstance(row, Thing) and row.kind is ThingKind.MARKING) or (
                row is None and ("mark" in it.of.lower() or "tape" in it.of.lower())
            )
            if is_marking:
                for pc in pcs:
                    if len(getattr(pc, "plan", ())) < 3:
                        continue
                    z0 = float(pc.band[0])
                    if not math.isfinite(z0) or z0 > 0.05:
                        continue
                    if boundary and not _point_in_poly(_poly_centroid(pc.plan), boundary):
                        continue
                    _add_floor_line(al, _closed_loop(pc.plan))
                continue

            is_carpet_or_floor = "carpet" in it.of.lower() or it.of.lower().endswith(".floor")
            if is_carpet_or_floor:
                continue

            if isinstance(row, Thing) and row.kind is ThingKind.FIXED_STRUCTURE and al in ("BLUE", "RED"):
                for pc in pcs:
                    if len(getattr(pc, "plan", ())) < 3:
                        continue
                    z0, z1 = float(pc.band[0]), float(pc.band[1])
                    if math.isfinite(z0) and math.isfinite(z1) and z0 <= 0.02 and z1 <= 0.06:
                        area = _poly_area_abs(pc.plan)
                        if (boundary_area <= 0.0 or area < 0.25 * boundary_area) and (
                            not boundary or _point_in_poly(_poly_centroid(pc.plan), boundary)
                        ):
                            _add_floor_line(al, _closed_loop(pc.plan))

            target_al = _resolve_target_alliance(it.of, al, season, target_map)
            for pc in pcs:
                if len(getattr(pc, "plan", ())) < 3:
                    continue
                z0, z1 = float(pc.band[0]), float(pc.band[1])
                if not (math.isfinite(z0) and math.isfinite(z1)) or z1 <= 0.015 or z1 > 8.0 or (z1 - z0) < 0.01:
                    continue
                xs = [float(p[0]) for p in pc.plan]
                ys = [float(p[1]) for p in pc.plan]
                hx = 0.5 * (max(xs) - min(xs))
                hy = 0.5 * (max(ys) - min(ys))
                hz = 0.5 * (z1 - z0)
                if hx > 10.0 and hy > 5.0:
                    continue
                cx, cy = _poly_centroid(pc.plan)
                matched_ramp = None
                for rm in ramps_by_key.get(item_key, ()):
                    rcx, rcy = _poly_centroid(rm.plan)
                    if math.hypot(cx - rcx, cy - rcy) < 0.08 and abs(z1 - float(rm.height_m)) < 0.025:
                        matched_ramp = rm
                        break
                mesh_entry: dict[str, Any] = {
                    "body": "world",
                    "thing": str(it.of),
                    "name": item_key,
                    "alliance": al,
                    "traversable": matched_ramp is not None,
                    "targetAlliance": target_al,
                    "plan": [[round(float(p[0]), 4), round(float(p[1]), 4)] for p in pc.plan],
                    "band": [round(z0, 4), round(z1, 4)],
                    "pos": [round(0.5 * (min(xs) + max(xs)), 4), round(0.5 * (min(ys) + max(ys)), 4), round(0.5 * (z0 + z1), 4)],
                    "size": [round(max(0.015, hx), 4), round(max(0.015, hy), 4), round(max(0.015, hz), 4)],
                }
                if matched_ramp is not None:
                    mesh_entry["slopeDeg"] = round(float(matched_ramp.slope_deg), 3)
                world_meshes.append(mesh_entry)
        elif it.kind == GeometryKind.OPENING:
            outline = getattr(it, "outline", None)
            if outline and len(outline) >= 3 and all(
                len(p) >= 3 and all(math.isfinite(float(c)) for c in p[:3]) for p in outline
            ):
                pts3 = [[round(float(p[0]), 4), round(float(p[1]), 4), round(float(p[2]), 4)] for p in outline]
                center = [
                    round(sum(p[0] for p in pts3) / len(pts3), 4),
                    round(sum(p[1] for p in pts3) / len(pts3), 4),
                    round(sum(p[2] for p in pts3) / len(pts3), 4),
                ]
                op_entry = {
                    "name": item_key,
                    "alliance": al,
                    "targetAlliance": _resolve_target_alliance(it.of, al, season, target_map),
                    "outline": pts3,
                    "center": center,
                }
                thr = getattr(it, "through", None)
                if thr and len(thr) >= 3 and all(math.isfinite(float(c)) for c in thr[:3]):
                    op_entry["through"] = [round(float(c), 4) for c in thr[:3]]
                openings.append(op_entry)

    # Infer a season-neutral 3D game-piece shape from piece dimensions/metadata (no hard-coded season names).
    piece_shape = "sphere"
    things = getattr(season, "things", {}) if season is not None else {}
    for tid, th in things.items():
        if not str(tid).startswith("piece."):
            continue
        desc = (str(getattr(th, "name", "")) + " " + str(getattr(th, "note", "")) + " " + str(tid)).lower()
        if any(tok in desc for tok in ("torus", "ring", "donut")):
            piece_shape = "ring"
            break
        if any(tok in desc for tok in ("pipe", "tube", "cylinder", "pvc")):
            piece_shape = "cylinder"
            break
        if any(tok in desc for tok in ("cube", "box", "block")):
            piece_shape = "box"
            break
    field_markings = {
        "whiteLines": white_lines,
        "blueLines": blue_lines,
        "redLines": red_lines,
        "openings": openings,
        "zones": zones,
    }
    return world_meshes, field_markings, piece_shape


def _extract_phases(season: Any, duration_s: float) -> list[dict[str, Any]]:
    from game_model.field import Period
    from game_model.vocab import PeriodKind

    phases: list[dict[str, Any]] = []
    if season is not None and hasattr(season, "of_type"):
        raw_periods = [p for p in season.of_type(Period) if getattr(p, "kind", None) is PeriodKind.PHASE]
        raw_periods.sort(key=lambda p: (float(p.start.si), float(p.end.si)))
        for p in raw_periods:
            ctrl = p.control.name if hasattr(p.control, "name") else str(p.control)
            phases.append({
                "id": str(p.id),
                "label": str(getattr(p, "label", p.id)),
                "start": round(float(p.start.si), 4),
                "end": round(float(p.end.si), 4),
                "control": ctrl,
            })
    if phases and duration_s > phases[-1]["end"] + 1e-6:
        phases.append({
            "id": "period.assess",
            "label": "Assessment",
            "start": phases[-1]["end"],
            "end": round(float(duration_s), 4),
            "control": "ASSESS",
        })
    return phases


def _extract_season_limits(season: Any, phases: list[dict[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {
        "maxHeightM": [],
        "maxExtensionM": [],
        "singleSideExtension": False,
    }
    if season is None:
        return out
    try:
        from game_model.answers import answers
        ans = answers(season)
    except Exception:
        return out

    def _map_when(when_list: Any) -> list[str]:
        mapped: list[str] = []
        for item in when_list or ():
            if isinstance(item, str):
                mapped.append(item)
            elif isinstance(item, dict):
                s_val = (item.get("start") or {}).get("si")
                e_val = (item.get("end") or {}).get("si")
                if isinstance(s_val, (int, float)) and isinstance(e_val, (int, float)):
                    matched = [
                        p["id"] for p in phases
                        if abs(p["start"] - float(s_val)) < 1e-3 and abs(p["end"] - float(e_val)) < 1e-3
                    ]
                    if matched:
                        mapped.extend(matched)
                    else:
                        mapped.append(f"{round(float(s_val), 3)}-{round(float(e_val), 3)}")
        return mapped or ["WHOLE_MATCH"]

    env_list = (ans.get("limits") or {}).get("envelope") or ()
    seen_h: set[tuple[tuple[str, ...], float]] = set()
    seen_e: set[tuple[tuple[str, ...], float]] = set()
    for need_entry in env_list:
        if not isinstance(need_entry, dict):
            continue
        meas = need_entry.get("measure")
        stage = need_entry.get("stage")
        if stage == "MATCH_START":
            continue
        for lim in need_entry.get("limits") or ():
            if not isinstance(lim, dict):
                continue
            most = lim.get("most")
            if not isinstance(most, dict) or not isinstance(most.get("si"), (int, float)):
                continue
            most_m = round(float(most["si"]), 4)
            when = _map_when(lim.get("when"))
            key = (tuple(when), most_m)
            if meas == "HEIGHT" and key not in seen_h:
                seen_h.add(key)
                out["maxHeightM"].append({"when": when, "mostM": most_m})
            elif meas == "EXTENSION" and key not in seen_e:
                seen_e.add(key)
                out["maxExtensionM"].append({"when": when, "mostM": most_m})
                trace_labels = " ".join(str(x) for x in ((lim.get("trace") or {}).get("labels") or ())).lower()
                if "one side" in trace_labels or "single side" in trace_labels:
                    out["singleSideExtension"] = True
    return out


def _build_ordered_stock(res: dict[str, Any], scenario: Any) -> list[str]:
    ordered = [str(getattr(s, "piece_id", getattr(s, "id", ""))) for s in getattr(scenario, "stock", ())]
    frames = res.get("frames") or ()
    n_centers = len(frames[0].get("centersM") or ()) if frames and isinstance(frames[0], dict) else len(ordered)
    if n_centers > len(ordered):
        for sup in getattr(scenario, "staffed_supplies", ()):
            for k in range(max(0, int(getattr(sup, "count", 0)))):
                ordered.append(f"{sup.supply_id}-{k + 1}")
    if len(ordered) > n_centers and frames:
        ordered = ordered[:n_centers]
    while len(ordered) < n_centers:
        ordered.append(f"piece-{len(ordered) + 1}")
    return ordered


def _award_points_for_achievement(season: Any, ach_id: str, at_s: float) -> float:
    if season is None or not hasattr(season, "of_type"):
        return 0.0
    from game_model.scoring import Award
    total = 0.0
    for aw in season.of_type(Award):
        if getattr(getattr(aw, "achievement", None), "id", None) != ach_id:
            continue
        during = getattr(aw, "during", ())
        in_period = not during or any(float(p.start.si) - 1e-6 <= at_s <= float(p.end.si) + 3.0 for p in during)
        if in_period and hasattr(getattr(aw, "value", None), "si"):
            total = max(total, float(aw.value.si))
    return total


def _reconstruct_custody(
    frames: list[dict[str, Any]],
    ai_frames: list[dict[str, Any]],
    stock_idx: int | None,
    robot_id: str | None,
    at_s: float,
    entry_at: float | None,
) -> tuple[float | None, float | None]:
    if stock_idx is None or not robot_id or not frames:
        return None, None
    upper_t = entry_at if entry_at is not None else at_s
    upper_t = min(upper_t, at_s)
    # Find latest frame index <= upper_t
    end_idx = 0
    for i, fr in enumerate(frames):
        if float(fr.get("t", 0.0)) <= upper_t + 1e-6:
            end_idx = i
        else:
            break
    release_idx: int | None = None
    for i in range(end_idx, -1, -1):
        fr = frames[i]
        rpose = (fr.get("robotPoses") or {}).get(robot_id)
        centers = fr.get("centersM") or ()
        if rpose is None or stock_idx >= len(centers):
            continue
        ai_r = ((ai_frames[i].get("robots") or {}).get(robot_id) if i < len(ai_frames) else None) or {}
        held_cnt = int(ai_r.get("heldCount", 1))
        pc = centers[stock_idx]
        dist = math.hypot(float(pc[0]) - float(rpose[0]), float(pc[1]) - float(rpose[1]))
        if held_cnt > 0 and dist <= 0.72:
            release_idx = i
            break
    if release_idx is None:
        return None, None
    capture_idx = release_idx
    for i in range(release_idx - 1, -1, -1):
        fr = frames[i]
        rpose = (fr.get("robotPoses") or {}).get(robot_id)
        centers = fr.get("centersM") or ()
        if rpose is None or stock_idx >= len(centers):
            break
        ai_r = ((ai_frames[i].get("robots") or {}).get(robot_id) if i < len(ai_frames) else None) or {}
        held_cnt = int(ai_r.get("heldCount", 1))
        pc = centers[stock_idx]
        dist = math.hypot(float(pc[0]) - float(rpose[0]), float(pc[1]) - float(rpose[1]))
        if held_cnt > 0 and dist <= 0.72:
            capture_idx = i
        else:
            break
    cap_t = round(float(frames[capture_idx].get("t", 0.0)), 4)
    rel_t = round(float(frames[release_idx].get("t", 0.0)), 4)
    rel_t = min(rel_t, round(upper_t, 4))
    cap_t = min(cap_t, rel_t)
    return cap_t, rel_t


def _violation_time(v: dict[str, Any]) -> float | None:
    for key in ("t", "at", "begin"):
        raw = v.get(key)
        if raw is not None:
            try:
                val = float(raw)
                if math.isfinite(val):
                    return val
            except (TypeError, ValueError):
                continue
    return None


def _build_replay_events(
    res: dict[str, Any],
    season: Any,
    scenario: Any,
    ordered_stock: list[str],
) -> list[dict[str, Any]]:
    reading = ((res.get("nativeOutcome") or {}).get("readings") or [{}])[0] or {}
    frames = res.get("frames") or []
    ai_frames = res.get("aiFrames") or []
    stock_idx_map = {pid: i for i, pid in enumerate(ordered_stock)}
    robot_al = {r.id: r.alliance for r in getattr(scenario, "robots", ())}
    rows = getattr(season, "rows", {}) if season is not None else {}
    events_out: list[dict[str, Any]] = []

    def _infer_al(raw_al: Any, robot: str | None, key_text: str) -> str | None:
        if isinstance(raw_al, str) and raw_al.upper() in ("BLUE", "RED"):
            return raw_al.upper()
        if robot and robot in robot_al:
            return robot_al[robot]
        padded = f" {key_text.lower()} "
        if " blue " in padded:
            return "BLUE"
        if " red " in padded:
            return "RED"
        return None

    for ev in reading.get("events") or ():
        if not isinstance(ev, dict):
            continue
        at_s = round(float(ev.get("at", 0.0)), 4)
        credited = [str(c) for c in (ev.get("credited") or ())]
        piece = str(ev["piece"]) if ev.get("piece") is not None else None
        robot = str(ev["robot"]) if ev.get("robot") is not None else None
        key_text = str(ev.get("key") or "")
        al = _infer_al(ev.get("alliance"), robot, key_text)
        entry_raw = ev.get("entry")
        entry_at = round(float(entry_raw["at"]), 4) if isinstance(entry_raw, dict) and entry_raw.get("at") is not None else None
        s_idx = stock_idx_map.get(piece) if piece else None
        cap_at, rel_at = _reconstruct_custody(frames, ai_frames, s_idx, robot, at_s, entry_at)
        pts = round(sum(_award_points_for_achievement(season, cid, at_s) for cid in credited), 3)
        lbl = str(getattr(rows.get(credited[0]), "label", credited[0])) if credited else (key_text or "detection")
        events_out.append({
            "kind": "score" if credited else "detection",
            "at": at_s,
            "entryAt": entry_at,
            "releaseAt": rel_at,
            "captureAt": cap_at,
            "piece": piece,
            "stockIndex": s_idx,
            "robot": robot,
            "alliance": al,
            "credited": credited,
            "points": pts,
            "label": lbl,
            "rule": None,
        })

    # Timeline-backed credited placements / states
    credited_states: dict[str, set[str]] = {}
    for cr in reading.get("credits") or ():
        if isinstance(cr, dict) and cr.get("achievement"):
            credited_states.setdefault(str(cr["achievement"]), set()).add(str(cr.get("alliance") or "").upper())
    for tl in reading.get("timeline") or ():
        if not isinstance(tl, dict) or tl.get("change") != "BEGIN":
            continue
        sid = str(tl.get("state") or "")
        if sid not in credited_states:
            continue
        at_s = round(float(tl.get("at", 0.0)), 4)
        holder = str(tl.get("holder") or "")
        robot = holder if holder in robot_al else None
        piece = holder if holder in stock_idx_map else None
        s_idx = stock_idx_map.get(piece) if piece else None
        al = _infer_al(holder if holder in ("BLUE", "RED") else None, robot, holder)
        if al is None and len(credited_states[sid]) == 1:
            al = next(iter(credited_states[sid]))
        pts = round(_award_points_for_achievement(season, sid, at_s), 3)
        lbl = str(getattr(rows.get(sid), "label", sid))
        events_out.append({
            "kind": "placement",
            "at": at_s,
            "entryAt": None,
            "releaseAt": None,
            "captureAt": None,
            "piece": piece,
            "stockIndex": s_idx,
            "robot": robot,
            "alliance": al,
            "credited": [sid],
            "points": pts,
            "label": lbl,
            "rule": None,
        })

    # Violations
    seen_viol: set[tuple[float, str | None, str | None, str | None]] = set()
    raw_viols = list(res.get("liveViolations") or ()) + list(reading.get("violations") or ())
    for v in raw_viols:
        if not isinstance(v, dict):
            continue
        vt = _violation_time(v)
        at_s = round(vt if vt is not None else 0.0, 4)
        rule = str(v.get("rule") or v.get("limit") or v.get("id") or "") or None
        cand_rob = str(v.get("robot") or v.get("holder") or "")
        robot = cand_rob if cand_rob in robot_al else None
        al = _infer_al(v.get("alliance"), robot, cand_rob)
        sig = (round(at_s, 3), rule, robot, al)
        if sig in seen_viol:
            continue
        seen_viol.add(sig)
        lbl = str(v.get("label") or v.get("reason") or rule or "violation")
        events_out.append({
            "kind": "violation",
            "at": at_s,
            "entryAt": None,
            "releaseAt": None,
            "captureAt": None,
            "piece": None,
            "stockIndex": None,
            "robot": robot,
            "alliance": al,
            "credited": [],
            "points": 0.0,
            "label": lbl,
            "rule": rule,
        })

    # Extended summary events (human_delivery, human_throw, robot_bank, climb_latch, climb_unlatch)
    for ev in (res.get("summary") or {}).get("replayEvents") or ():
        if not isinstance(ev, dict):
            continue
        kind = str(ev.get("kind") or "event")
        at_s = round(float(ev.get("at", ev.get("t", 0.0))), 4)
        robot = str(ev["robot"]) if ev.get("robot") is not None else None
        piece = str(ev["piece"]) if ev.get("piece") is not None else None
        key_text = str(ev.get("targetKey") or ev.get("routeId") or "")
        al = _infer_al(ev.get("alliance"), robot, key_text)
        award_id = str(ev["awardId"]) if ev.get("awardId") else None
        pts = round(_award_points_for_achievement(season, award_id, at_s), 3) if award_id else 0.0
        if ev.get("label"):
            lbl = str(ev["label"])
        elif kind == "human_throw":
            lbl = "Human throw (scored)" if ev.get("scored") else "Human throw"
        elif kind == "human_delivery":
            lbl = f"Human delivery ({ev.get('routeId') or 'route'})"
        elif kind == "robot_bank":
            lbl = f"Robot bank ({ev.get('routeId') or 'buffer'})"
        elif kind == "climb_latch":
            lbl = f"Climb latch L{int(ev.get('levelRank', 1))} ({ev.get('period', 'TELEOP')})"
        elif kind == "climb_unlatch":
            lbl = f"Climb unlatch ({ev.get('period', 'AUTO')})"
        else:
            lbl = kind
        item_ev: dict[str, Any] = {
            "kind": kind,
            "at": at_s,
            "entryAt": None,
            "releaseAt": None,
            "captureAt": None,
            "piece": piece,
            "stockIndex": stock_idx_map.get(piece) if piece else None,
            "robot": robot,
            "alliance": al,
            "credited": [award_id] if award_id else [],
            "points": pts,
            "label": lbl,
            "rule": None,
        }
        for extra_k in ("routeId", "routeKind", "targetKey", "period", "levelRank", "awardId", "arc", "scored", "direction", "status"):
            if ev.get(extra_k) is not None:
                item_ev[extra_k] = ev[extra_k]
        events_out.append(item_ev)

    kind_order = {
        "score": 0,
        "placement": 1,
        "climb_latch": 1,
        "climb_unlatch": 1,
        "human_delivery": 2,
        "human_throw": 2,
        "robot_bank": 2,
        "detection": 3,
        "violation": 4,
    }
    events_out.sort(key=lambda e: (e["at"], kind_order.get(e["kind"], 9)))
    return events_out


def _parse_check_time(raw: Any) -> float | None:
    from fractions import Fraction
    if isinstance(raw, (int, float)):
        return float(raw) if math.isfinite(float(raw)) else None
    if isinstance(raw, str):
        try:
            return float(Fraction(raw.strip()))
        except (ValueError, ZeroDivisionError):
            return None
    return None


def _build_score_timeline(
    res: dict[str, Any],
    season: Any,
    scenario: Any,
    phases: list[dict[str, Any]],
) -> list[list[float]]:
    from game_model.matchlog import LogError, log_from_json
    from game_model.score import score as score_match
    from game_model.vocab import Alliance, Nature

    duration_s = round(float(res.get("durationS", 0.0)), 4)
    summary = res.get("summary") or {}
    final_blue = round(float(summary.get("blueMatchPoints", 0.0)), 4)
    final_red = round(float(summary.get("redMatchPoints", 0.0)), 4)

    reading = ((res.get("nativeOutcome") or {}).get("readings") or [{}])[0] or {}
    full_log = reading.get("log")
    if not isinstance(full_log, dict) or season is None:
        return [[0.0, 0.0, 0.0], [duration_s, final_blue, final_red]]

    robot_al = {r.id: r.alliance for r in getattr(scenario, "robots", ())}
    robot_slot = {r.id: int(r.slot) for r in getattr(scenario, "robots", ())}
    rows = getattr(season, "rows", {}) if hasattr(season, "rows") else {}

    # Collect sorted unique score-affecting timestamps
    ts_set: set[float] = set()
    for ev in reading.get("events") or ():
        if isinstance(ev, dict) and ev.get("at") is not None:
            t = round(float(ev["at"]), 4)
            if 0.0 < t <= duration_s + 1e-6:
                ts_set.add(min(t, duration_s))
    for tl in reading.get("timeline") or ():
        if isinstance(tl, dict) and tl.get("at") is not None:
            t = round(float(tl["at"]), 4)
            if 0.0 < t <= duration_s + 1e-6:
                ts_set.add(min(t, duration_s))
    for cr in reading.get("credits") or ():
        if isinstance(cr, dict):
            for c_raw in cr.get("checks") or ():
                ct = _parse_check_time(c_raw)
                if ct is not None and 0.0 < ct <= duration_s + 1e-6:
                    ts_set.add(min(round(ct, 4), duration_s))
    for v in list(res.get("liveViolations") or ()) + list(reading.get("violations") or ()):
        if isinstance(v, dict):
            vt = _violation_time(v)
            if vt is not None:
                t = round(vt, 4)
                if 0.0 < t <= duration_s + 1e-6:
                    ts_set.add(min(t, duration_s))
    ts_set.add(duration_s)
    sorted_ts = sorted(ts_set)

    # Index check times & timeline BEGIN times for state achievements
    check_time_by_key: dict[tuple[str, str, str | None, int | None], float] = {}
    for cr in reading.get("credits") or ():
        if not isinstance(cr, dict) or not cr.get("checks"):
            continue
        cts = [ct for ct in (_parse_check_time(c) for c in cr["checks"]) if ct is not None]
        if not cts:
            continue
        rob_id = cr.get("robot")
        slot = robot_slot.get(rob_id) if rob_id else None
        key = (str(cr.get("alliance") or "").upper(), str(cr.get("achievement") or ""), cr.get("period"), slot)
        check_time_by_key[key] = min(cts)

    begin_time_by_state: dict[tuple[str, str], float] = {}
    for tl in reading.get("timeline") or ():
        if not isinstance(tl, dict) or tl.get("change") != "BEGIN":
            continue
        sid = str(tl.get("state") or "")
        holder = str(tl.get("holder") or "")
        al = holder if holder in ("BLUE", "RED") else robot_al.get(holder)
        if al is None:
            padded = f" {holder.lower()} "
            al = "BLUE" if " blue " in padded else ("RED" if " red " in padded else "")
        if al:
            t = float(tl.get("at", 0.0))
            k = (al, sid)
            begin_time_by_state[k] = min(begin_time_by_state.get(k, t), t)

    # Pre-index events for fast slicing
    indexed_events: list[tuple[float, str, str, int | None]] = []
    for ev in reading.get("events") or ():
        if not isinstance(ev, dict) or not ev.get("credited"):
            continue
        at_s = float(ev.get("at", 0.0))
        rob = ev.get("robot")
        key_text = str(ev.get("key") or "")
        al = (ev.get("alliance") or robot_al.get(rob or "") or "").upper()
        if al not in ("BLUE", "RED"):
            padded = f" {key_text.lower()} "
            al = "BLUE" if " blue " in padded else ("RED" if " red " in padded else "")
        slot = robot_slot.get(rob) if rob else None
        for ach_id in ev.get("credited") or ():
            indexed_events.append((at_s, al, str(ach_id), slot))

    # Pre-index violations for penalty slicing (deduplicated across liveViolations and reading.violations)
    indexed_viols: list[tuple[float, str, int | None]] = []
    seen_viols_idx: set[tuple[float, str | None, str, int | None]] = set()
    for v in list(res.get("liveViolations") or ()) + list(reading.get("violations") or ()):
        if not isinstance(v, dict):
            continue
        vt = _violation_time(v)
        if vt is None:
            continue
        rule = str(v.get("rule") or v.get("limit") or v.get("id") or "") or None
        rob = v.get("robot") or v.get("holder")
        al = (v.get("alliance") or robot_al.get(rob or "") or "").upper()
        slot = robot_slot.get(rob) if rob else None
        if al in ("BLUE", "RED"):
            sig = (round(vt, 3), rule, al, slot)
            if sig not in seen_viols_idx:
                seen_viols_idx.add(sig)
                indexed_viols.append((vt, al, slot))

    # Pre-compute period bounds for assigning events to periods
    period_bounds = {p["id"]: (p["start"], p["end"]) for p in phases}

    # Linear fallback map from reading["score"]
    score_doc = reading.get("score") if isinstance(reading.get("score"), dict) else {}
    full_counts: dict[tuple[str, str], int] = {}
    for al_entry in full_log.get("alliances") or ():
        al_name = str(al_entry.get("alliance") or "").upper()
        for h in al_entry.get("happened") or ():
            k = (al_name, str(h.get("achievement") or ""))
            full_counts[k] = full_counts.get(k, 0) + int(h.get("count", 1))

    def _linear_fallback(partial_log: dict[str, Any]) -> tuple[float, float]:
        pts = {"BLUE": 0.0, "RED": 0.0}
        al_scores = score_doc.get("alliances")
        if isinstance(al_scores, dict):
            al_items = [(str(k).upper(), v) for k, v in al_scores.items() if isinstance(v, dict)]
        elif isinstance(al_scores, list):
            al_items = [(str(v.get("alliance") or "").upper(), v) for v in al_scores if isinstance(v, dict)]
        else:
            return 0.0, 0.0
        part_counts: dict[tuple[str, str], int] = {}
        for al_entry in partial_log.get("alliances") or ():
            al_name = str(al_entry.get("alliance") or "").upper()
            for h in al_entry.get("happened") or ():
                k = (al_name, str(h.get("achievement") or ""))
                part_counts[k] = part_counts.get(k, 0) + int(h.get("count", 1))
        for al_name, al_sc in al_items:
            if al_name not in pts:
                continue
            tot_full = sum(v for (a, _), v in full_counts.items() if a == al_name)
            tot_part = sum(v for (a, _), v in part_counts.items() if a == al_name)
            if tot_full <= 0:
                continue
            ratio = min(1.0, tot_part / tot_full)
            mp = al_sc.get("match_points")
            if isinstance(mp, dict) and mp.get("si") is not None:
                val = float(mp.get("si", 0.0))
                if val > 0.0:
                    pts[al_name] += val * ratio
                continue
            for line in al_sc.get("lines") or ():
                if not isinstance(line, dict):
                    continue
                val = float((line.get("amount") or {}).get("si", 0.0)) if isinstance(line.get("amount"), dict) else 0.0
                if val <= 0.0:
                    continue
                pts[al_name] += val * ratio
        return round(pts["BLUE"], 4), round(pts["RED"], 4)

    timeline_pts: list[list[float]] = [[0.0, 0.0, 0.0]]
    for t_i in sorted_ts:
        partial_alliances = []
        for al_entry in full_log.get("alliances") or ():
            al_name = str(al_entry.get("alliance") or "").upper()
            part_happened = []
            for h in al_entry.get("happened") or ():
                ach_id = str(h.get("achievement") or "")
                per_id = h.get("period")
                rob_slot = h.get("robot")
                ach_row = rows.get(ach_id)
                is_event = getattr(getattr(ach_row, "test", None), "nature", None) is Nature.EVENT
                if is_event:
                    p_lo, p_hi = period_bounds.get(per_id, (0.0, duration_s)) if per_id else (0.0, duration_s)
                    cnt = 0
                    for ev_t, ev_al, ev_ach, ev_slot in indexed_events:
                        if ev_t <= t_i + 1e-6 and ev_al == al_name and ev_ach == ach_id:
                            if rob_slot is not None and ev_slot != rob_slot:
                                continue
                            if per_id and not (p_lo - 1e-6 <= ev_t <= p_hi + 3.0):
                                continue
                            cnt += 1
                    cnt = min(int(h.get("count", 1)), cnt)
                    if cnt > 0:
                        part_happened.append({**h, "count": cnt})
                else:
                    ct = check_time_by_key.get((al_name, ach_id, per_id, rob_slot))
                    if ct is None:
                        ct = begin_time_by_state.get((al_name, ach_id), duration_s)
                    if t_i >= ct - 1e-6:
                        part_happened.append(dict(h))
            part_penalties = []
            for p in al_entry.get("penalties") or ():
                p_slot = p.get("robot")
                v_cnt = sum(
                    1 for vt, val, vslot in indexed_viols
                    if vt <= t_i + 1e-6 and val == al_name and (p_slot is None or vslot == p_slot)
                )
                v_cnt = min(int(p.get("count", 1)), v_cnt)
                if v_cnt > 0:
                    part_penalties.append({**p, "count": v_cnt})
            partial_alliances.append({
                "alliance": al_name,
                "happened": part_happened,
                "penalties": part_penalties,
            })
        partial_log = {
            "level": full_log.get("level", "QUALIFICATION"),
            "events": list(full_log.get("events") or ()),
            "alliances": partial_alliances,
        }
        prev_b, prev_r = timeline_pts[-1][1], timeline_pts[-1][2]
        try:
            ms = score_match(season, log_from_json(partial_log))
            if (Alliance.BLUE not in ms.alliances or Alliance.RED not in ms.alliances) and ms.incomplete:
                bad_ids = {str(item).split(" ", 1)[0].strip() for item in ms.incomplete if item}
                bad_ach_ids = set(bad_ids)
                for rid in bad_ids:
                    row = rows.get(rid)
                    ach_ref = getattr(row, "achievement", None)
                    if ach_ref is not None and getattr(ach_ref, "id", None):
                        bad_ach_ids.add(str(ach_ref.id))
                filtered_alliances = []
                for pa in partial_alliances:
                    kept = [
                        h for h in pa.get("happened") or ()
                        if (
                            getattr(getattr(rows.get(str(h.get("achievement") or "")), "test", None), "nature", None) is Nature.EVENT
                            or str(h.get("achievement") or "") not in bad_ach_ids
                        )
                    ]
                    filtered_alliances.append({**pa, "happened": kept})
                ms = score_match(season, log_from_json({**partial_log, "alliances": filtered_alliances}))
            if Alliance.BLUE in ms.alliances and Alliance.RED in ms.alliances:
                b_pts = round(float(ms.alliances[Alliance.BLUE].match_points.si), 4)
                r_pts = round(float(ms.alliances[Alliance.RED].match_points.si), 4)
            else:
                fb_b, fb_r = _linear_fallback(partial_log)
                b_pts, r_pts = max(prev_b, fb_b), max(prev_r, fb_r)
        except (LogError, KeyError, ValueError, TypeError):
            fb_b, fb_r = _linear_fallback(partial_log)
            b_pts, r_pts = max(prev_b, fb_b), max(prev_r, fb_r)
        if b_pts != timeline_pts[-1][1] or r_pts != timeline_pts[-1][2]:
            timeline_pts.append([round(t_i, 4), b_pts, r_pts])

    if timeline_pts[-1][0] < duration_s - 1e-6:
        timeline_pts.append([duration_s, final_blue, final_red])
    else:
        timeline_pts[-1] = [duration_s, final_blue, final_red]
    return timeline_pts


def _compute_hopper_bounds_for_spec(
    spec: Any,
    fx: float,
    fy: float,
    stowed_h: float,
    has_ranged: bool,
    piece_radius_m: float = 0.075,
) -> dict[str, Any]:
    """Return robot-local open-top hopper bounds (delegating to kernel helper with safe fallback)."""
    compute_fn = None
    try:
        from frc_design_kernel.trials.concept_hopper import compute_concept_hopper_bounds as compute_fn
    except ImportError:
        try:
            from frc_design_kernel.trials.concept_mujoco_ports import compute_concept_hopper_bounds as compute_fn
        except ImportError:
            compute_fn = None
    if spec is not None and compute_fn is not None:
        try:
            try:
                bounds = compute_fn(spec, piece_radius_m=piece_radius_m)
            except TypeError:
                bounds = compute_fn(spec)
            if isinstance(bounds, dict) and bounds.get("fromM") and bounds.get("toM"):
                return bounds
        except (AttributeError, TypeError, ValueError):
            pass
    hx = max(0.24, fx * 0.5)
    hy = max(0.24, fy * 0.5)
    gc = float(getattr(spec, "ground_clearance_m", 0.065) or 0.065)
    z0 = round(max(0.12, gc + 0.055), 4)
    z1 = round(max(z0 + 0.06, stowed_h - 0.008), 4)
    out: dict[str, Any] = {
        "fromM": [round(-hx * 0.84, 4), round(-hy * 0.82, 4), z0],
        "toM": [round(hx * 0.84, 4), round(hy * 0.82, 4), z1],
        "wallThicknessM": 0.014,
    }
    if has_ranged:
        out["launcherPocketM"] = {
            "fromM": [round(-hx * 0.84, 4), round(-min(0.16, hy * 0.45), 4), round(max(z0, z1 - 0.14), 4)],
            "toM": [round(-hx * 0.20, 4), round(min(0.16, hy * 0.45), 4), z1],
        }
    return out


def _build_robot_specs_and_candidates(
    season: Any,
    field: Any,
    scenario: Any,
    boundary: list[tuple[float, float]] | tuple[tuple[float, float], ...] = (),
    *,
    compute_ring: bool = True,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    from frc_design_kernel.trials.concept_field import extract_launch_zone_guards
    from frc_design_kernel.trials.concept_season_env import hydrate_scoring_target_openings
    from frc_design_kernel.trials.concept_spec import face_normal, solve_ballistic_lead

    if field is not None:
        scenario = hydrate_scoring_target_openings(field, scenario, season=season)
    guards = extract_launch_zone_guards(season, field) if (compute_ring and season is not None and field is not None) else {}
    boundary_poly = [[round(float(x), 4), round(float(y), 4)] for x, y in boundary] if len(boundary) >= 3 else []

    robot_specs: dict[str, Any] = {}
    cand_groups: dict[str, dict[str, Any]] = {}
    for r in getattr(scenario, "robots", ()):
        spec = r.spec
        cid = str(getattr(spec, "concept_id", "") or getattr(spec, "id", "") or r.id)
        cname = str(getattr(spec, "name", "") or cid)
        fx = float(getattr(spec, "frame_x_m", None) or getattr(spec, "frame_length_m", 0.72))
        fy = float(getattr(spec, "frame_y_m", None) or getattr(spec, "frame_width_m", 0.72))
        pol = getattr(r, "policy", None)
        role_label = str(getattr(pol, "name", "") or getattr(pol, "id", "") or "")
        if not role_label and getattr(pol, "behaviors", ()):
            role_label = str(pol.behaviors[0].module)

        inputs_out = []
        for inp in getattr(spec, "inputs", ()):
            nx, ny = face_normal(inp.face)
            inputs_out.append({
                "id": str(inp.id),
                "face": str(inp.face),
                "widthM": round(float(inp.width_m), 4),
                "extensionM": round(float(inp.extension_m), 4),
                "axis": [float(nx), float(ny), 0.0],
            })

        outputs_out = []
        turret_out = None
        ranged_out = None
        for out_p in getattr(spec, "outputs", ()):
            nx, ny = face_normal(out_p.face)
            has_t = bool(getattr(out_p, "has_turret", False))
            if has_t and turret_out is None:
                turret_out = out_p
            if getattr(out_p, "kind", "") == "ranged" and ranged_out is None:
                ranged_out = out_p
            outputs_out.append({
                "id": str(out_p.id),
                "face": str(out_p.face),
                "kind": str(out_p.kind),
                "hasTurret": has_t,
                "releaseHeightM": round(float(getattr(out_p, "release_height_m", 0.5)), 4),
                "axis": [float(nx), float(ny), 0.0],
            })

        turret_pivot = [0.0, 0.0, round(float(turret_out.release_height_m), 4)] if turret_out is not None else None
        eg_spec = getattr(spec, "endgame", None)
        has_endgame = bool(getattr(eg_spec, "enabled", False))
        stowed_h = round(float(getattr(spec, "stowed_height_m", 0.52)), 4)
        hook_spec = (
            {
                "homeM": [round(fx * 0.35, 4), 0.0, stowed_h],
                "extensionAxis": [0.0, 0.0, 1.0],
                "reachAxis": [1.0, 0.0, 0.0],
            }
            if has_endgame
            else None
        )

        scoring_ring = None
        if compute_ring and ranged_out is not None:
            targets = scenario.alliance_scoring_targets(r.alliance) if hasattr(scenario, "alliance_scoring_targets") else ()
            ranged_tgt = next((t for t in targets if getattr(t, "mode", "ranged") == "ranged"), targets[0] if targets else None)
            if ranged_tgt is not None:
                tz = float(ranged_tgt.center_xyz[2])
                mz = float(ranged_out.release_height_m)
                feasible = []
                for step_k in range(2, 81):
                    d_m = step_k * 0.15
                    if solve_ballistic_lead(
                        (0.0, 0.0, mz), (d_m, 0.0, tz), ranged_out,
                        opening_normal=getattr(ranged_tgt, "opening_normal", None),
                        rim_outer_radius_m=float(getattr(ranged_tgt, "rim_outer_radius_m", 0.0) or 0.0),
                        rim_clearance_m=float(getattr(ranged_tgt, "rim_clearance_m", 0.0) or 0.0),
                    ) is not None:
                        feasible.append(d_m)
                if feasible:
                    clip_polys: list[list[list[float]]] = []
                    place_id = str(getattr(ranged_tgt, "opening_key", "") or "").split(" ", 1)[0]
                    reqs = guards.get((r.alliance.upper(), place_id)) if place_id else None
                    if reqs:
                        for _, z_polys in reqs:
                            for zp in z_polys:
                                ring_pts = getattr(zp, "ring", zp)
                                if len(ring_pts) >= 3:
                                    clip_polys.append([[round(float(x), 4), round(float(y), 4)] for x, y in ring_pts])
                    elif boundary_poly:
                        clip_polys.append(boundary_poly)
                    scoring_ring = {
                        "centerXY": [round(float(ranged_tgt.center_xyz[0]), 4), round(float(ranged_tgt.center_xyz[1]), 4)],
                        "minRadiusM": round(min(feasible), 3),
                        "maxRadiusM": round(max(feasible), 3),
                        "clipPolys": clip_polys,
                    }
                    if field is not None:
                        try:
                            from frc_design_kernel.trials.spatial_oracle import compute_feasible_scoring_footprint

                            launch_polys = [zp for _, z_polys in (reqs or ()) for zp in z_polys]
                            f_polys = compute_feasible_scoring_footprint(
                                ranged_tgt,
                                spec,
                                field,
                                getattr(scenario, "graph", None),
                                allowed_launch_zones=launch_polys,
                                piece_radius_m=float(getattr(scenario, "piece_radius_m", 0.075)),
                            )
                            if f_polys:
                                scoring_ring["feasiblePolys"] = [
                                    [[round(float(x), 4), round(float(y), 4)] for x, y in poly]
                                    for poly in f_polys
                                ]
                        except ImportError:
                            pass

        piece_r_m = float(getattr(scenario, "piece_radius_m", 0.075) or 0.075)
        hopper_bounds = _compute_hopper_bounds_for_spec(spec, fx, fy, stowed_h, ranged_out is not None, piece_r_m)
        hopper_panels = hopper_bounds.get("hopperPanelsM") if isinstance(hopper_bounds, dict) else None
        turret_mount = hopper_bounds.get("turretMountM") if isinstance(hopper_bounds, dict) else None
        climber_mast = hopper_bounds.get("climberMastM") if isinstance(hopper_bounds, dict) else None
        if isinstance(turret_mount, dict) and isinstance(turret_mount.get("pivotM"), list) and len(turret_mount["pivotM"]) >= 3:
            turret_pivot = [round(float(v), 4) for v in turret_mount["pivotM"][:3]]

        robot_specs[r.id] = {
            "id": cid,
            "name": cname,
            "alliance": r.alliance,
            "roleLabel": role_label,
            "frameHalfXM": round(fx * 0.5, 4),
            "frameHalfYM": round(fy * 0.5, 4),
            "bumperM": round(float(getattr(spec, "bumper_m", 0.08)), 4),
            "stowedHeightM": stowed_h,
            "maxHeightM": round(float(getattr(spec, "max_height_m", 0.76)), 4),
            "capacity": int(getattr(spec, "capacity", 1)),
            "hopperBoundsM": hopper_bounds,
            "hopperPanelsM": hopper_panels,
            "turretMountM": turret_mount,
            "climberMastM": climber_mast,
            "hasRanged": ranged_out is not None,
            "hasEndgame": has_endgame,
            "endgame": (
                {
                    "targetKey": str(getattr(eg_spec, "target_key", "") or ""),
                    "climbTimeS": round(float(getattr(eg_spec, "climb_s", 3.0)), 3),
                    "reachHeightM": round(float(getattr(eg_spec, "reach_height_m", 0.74)), 4),
                    "liftHeightM": round(float(eg_spec.lift_height_m), 4) if getattr(eg_spec, "lift_height_m", None) is not None else None,
                    "climbPeriods": list(getattr(eg_spec, "climb_periods", ("TELEOP",))),
                    "unlatchAfterAuto": bool(getattr(eg_spec, "unlatch_after_auto", True)),
                    "multiStage": bool(getattr(eg_spec, "multi_stage", False)),
                    "maxStages": int(getattr(eg_spec, "max_stages", 1)),
                }
                if has_endgame
                else None
            ),
            "inputs": inputs_out,
            "outputs": outputs_out,
            "turretPivotM": turret_pivot,
            "hook": hook_spec,
            "scoringRing": scoring_ring,
        }
        grp = cand_groups.setdefault(cid, {"id": cid, "name": cname, "slots": []})
        grp["slots"].append(r.id)
    return robot_specs, list(cand_groups.values())


def _enrich_ai_frames(
    res: dict[str, Any],
    scenario: Any,
    ordered_stock: list[str],
    phases: list[dict[str, Any]],
) -> None:
    from frc_design_kernel.trials.concept_spec import face_angle, heading_error

    ai_frames = res.get("aiFrames") or ()
    frames = res.get("frames") or ()
    if not ai_frames:
        return
    stock_idx_map = {pid: i for i, pid in enumerate(ordered_stock)}
    active_windows = res.get("activeCreditWindows") or ()
    auto_end = next((float(p["end"]) for p in phases if p.get("control") == "AUTONOMOUS"), 0.0)

    def _window_open(alliance: str, t_s: float) -> bool:
        if not active_windows or t_s < auto_end:
            return True
        for w in active_windows:
            if not isinstance(w, dict):
                continue
            if str(w.get("alliance", "")).upper() != alliance:
                continue
            if w.get("eligible") is False:
                continue
            if float(w.get("start", 0.0)) - 1e-6 <= t_s <= float(w.get("end", 0.0)) + 1e-6:
                return True
        return False

    robots = getattr(scenario, "robots", ())
    for i, af in enumerate(ai_frames):
        if not isinstance(af, dict):
            continue
        t_s = float(af.get("t", 0.0))
        fr = frames[i] if i < len(frames) and isinstance(frames[i], dict) else {}
        rposes = fr.get("robotPoses") or {}
        centers = fr.get("centersM") or ()
        ai_robots = af.get("robots") or {}
        for r in robots:
            info = ai_robots.get(r.id)
            if not isinstance(info, dict):
                continue
            info.pop("shotArcXYZ", None)
            pose = rposes.get(r.id) or [r.start_xy[0], r.start_xy[1], 0.05, 1.0, 0.0, 0.0, 0.0]
            px, py = float(pose[0]), float(pose[1])
            qw, qx, qy, qz = float(pose[3]), float(pose[4]), float(pose[5]), float(pose[6])
            yaw = math.atan2(2.0 * (qw * qz + qx * qy), 1.0 - 2.0 * (qy * qy + qz * qz))

            spec = r.spec
            action = str(info.get("action") or "")
            goal = info.get("goal")
            held_cnt = int(info.get("heldCount", 0))

            # Per-input intake extension on the port facing target stock during collect/drive_to_stock
            intake_exts = [0.0] * len(spec.inputs)
            if action in ("collect", "drive_to_stock") and held_cnt < spec.capacity and spec.inputs:
                goal_xy = None
                if isinstance(goal, str) and goal in stock_idx_map and stock_idx_map[goal] < len(centers):
                    pc = centers[stock_idx_map[goal]]
                    goal_xy = (float(pc[0]), float(pc[1]))
                elif info.get("pathXY"):
                    last_pt = info["pathXY"][-1]
                    goal_xy = (float(last_pt[0]), float(last_pt[1]))
                if goal_xy is not None:
                    want_a = math.atan2(goal_xy[1] - py, goal_xy[0] - px)
                    best_k = min(
                        range(len(spec.inputs)),
                        key=lambda k: abs(heading_error(want_a - face_angle(spec.inputs[k].face), yaw)),
                    )
                    intake_exts[best_k] = round(float(spec.inputs[best_k].extension_m), 4)
                else:
                    intake_exts[0] = round(float(spec.inputs[0].extension_m), 4)

            # Target XY
            targets = scenario.alliance_scoring_targets(r.alliance) if hasattr(scenario, "alliance_scoring_targets") else ()
            tgt = next((t for t in targets if goal in (t.resolved_id, t.opening_key)), targets[0] if targets else None)
            eg_targets = scenario.alliance_endgame_targets(r.alliance) if hasattr(scenario, "alliance_endgame_targets") else ()
            eg_tgt = next((t for t in eg_targets if goal == t.key), eg_targets[0] if eg_targets else None)
            bank_targets = tuple((getattr(scenario, "banking_targets", {}) or {}).get(r.alliance, ()))
            bank_tgt = next((t for t in bank_targets if goal in (t.route_id, t.key)), bank_targets[0] if bank_targets else None)

            target_xy = None
            shot_arc_xyz = None
            if action in ("deliver", "drive_to_score") and tgt is not None:
                target_xy = [round(float(tgt.center_xyz[0]), 4), round(float(tgt.center_xyz[1]), 4)]
                if action == "deliver" and getattr(tgt, "mode", "ranged") == "ranged":
                    ranged_o = next((o for o in spec.outputs if getattr(o, "kind", "") == "ranged"), None)
                    if ranged_o is not None:
                        from frc_design_kernel.trials.concept_spec import sample_ballistic_arc, solve_ballistic_lead
                        muzzle_pt = (px, py, float(pose[2]) + float(getattr(ranged_o, "release_height_m", 0.5)))
                        sol = solve_ballistic_lead(
                            muzzle_pt, tgt.center_xyz, ranged_o,
                            opening_normal=getattr(tgt, "opening_normal", None),
                            rim_outer_radius_m=float(getattr(tgt, "rim_outer_radius_m", 0.0) or 0.0),
                            rim_clearance_m=float(getattr(tgt, "rim_clearance_m", 0.0) or 0.0),
                        )
                        if sol is not None:
                            shot_arc_xyz = sample_ballistic_arc(muzzle_pt, sol[0], sol[1], n=12)
            elif action == "ferry_release":
                ftgt = next((t for t in targets if getattr(t, "ferry_xy", None) is not None), None)
                if ftgt is not None and ftgt.ferry_xy is not None:
                    target_xy = [round(float(ftgt.ferry_xy[0]), 4), round(float(ftgt.ferry_xy[1]), 4)]
            elif action in ("bank_release", "drive_to_bank") and bank_tgt is not None:
                target_xy = [round(float(bank_tgt.drop_xyz[0]), 4), round(float(bank_tgt.drop_xyz[1]), 4)]
            elif action in ("climb", "drive_to_endgame", "unlatch") and eg_tgt is not None:
                target_xy = [round(float(eg_tgt.target_xyz[0]), 4), round(float(eg_tgt.target_xyz[1]), 4)]

            # Turret yaw
            turret_out = next((o for o in spec.outputs if getattr(o, "has_turret", False)), None)
            turret_yaw = 0.0
            if turret_out is not None and target_xy is not None and action in ("deliver", "drive_to_score", "ferry_release"):
                rel = heading_error(math.atan2(target_xy[1] - py, target_xy[0] - px), yaw + face_angle(turret_out.face))
                rel = max(float(turret_out.turret_min_rad), min(float(turret_out.turret_max_rad), rel))
                turret_yaw = round(rel, 4)

            # Lift & hook articulation
            existing_lift = info.get("liftExtM")
            max_lift = max(0.0, float(spec.max_height_m) - float(spec.stowed_height_m))
            if isinstance(existing_lift, (int, float)) and math.isfinite(float(existing_lift)):
                lift_ext = round(max(0.0, float(existing_lift)), 4)
            else:
                lift_ext = 0.0
                if (action == "climb" or info.get("latched")) and getattr(getattr(spec, "endgame", None), "enabled", False):
                    lift_ext = round(max(0.0, min(max_lift, float(spec.endgame.reach_height_m) - float(spec.stowed_height_m))), 4)
                elif action == "deliver" and tgt is not None and (
                    getattr(tgt, "mode", "") == "place" or any(getattr(o, "kind", "") == "place" for o in spec.outputs)
                ):
                    lift_ext = round(max(0.0, min(max_lift, float(tgt.center_xyz[2]) - float(spec.stowed_height_m))), 4)
            hook_reach = 0.0
            if (action == "climb" or info.get("latched")) and getattr(getattr(spec, "endgame", None), "enabled", False):
                hook_reach = 0.18 if action == "climb" else 0.12

            upright_h = round(float(spec.stowed_height_m) + lift_ext, 4)
            max_ext = round(max([0.0, *intake_exts, hook_reach]), 4)
            extending_sides = sum(1 for v in intake_exts if v > 1e-4) + (1 if hook_reach > 1e-4 else 0)

            info["intakeExtsM"] = intake_exts
            info["turretYawRad"] = turret_yaw
            info["liftExtM"] = lift_ext
            info["hookReachM"] = hook_reach
            info["uprightHeightM"] = upright_h
            info["maxExtensionM"] = max_ext
            info["extendingSides"] = extending_sides
            info["windowOpen"] = _window_open(r.alliance, t_s)
            info["targetXY"] = target_xy


def enrich_replay_trace(res: dict[str, Any], season: Any, field: Any, scenario: Any) -> dict[str, Any]:
    """Enrich a kernel match trace with season-neutral viewer geometry, phases, limits, scoreTimeline, events, specs and AI telemetry."""
    boundary_raw = getattr(field, "boundary", ()) if field is not None else ()
    if not boundary_raw:
        boundary_raw = res.get("fieldBoundary") or ()
    boundary = [(float(p[0]), float(p[1])) for p in boundary_raw if len(p) >= 2]

    world_meshes, field_markings, piece_shape = _extract_viewer_field_assets(
        field, season, scenario=scenario, boundary_override=boundary,
    )
    existing_meshes = list(res.get("viewerMeshes") or ())
    non_world = [m for m in existing_meshes if isinstance(m, dict) and m.get("body") != "world"]
    existing_world = [m for m in existing_meshes if isinstance(m, dict) and m.get("body") == "world"]
    if world_meshes:
        res["viewerMeshes"] = world_meshes + non_world
    elif existing_world:
        res["viewerMeshes"] = [
            {
                **m,
                "thing": m.get("thing") or m.get("name", ""),
                "traversable": bool(m.get("traversable", False)),
                "targetAlliance": m.get("targetAlliance", None),
            }
            for m in existing_world
        ] + non_world
    else:
        res["viewerMeshes"] = non_world

    res["fieldMarkings"] = field_markings
    piece_shapes = res.get("pieceShapes") if isinstance(res.get("pieceShapes"), dict) else {}
    if piece_shapes:
        primary_kind = next(
            (s.kind for s in getattr(scenario, "staffed_supplies", ()) if s.kind in piece_shapes),
            next((s.kind for s in getattr(scenario, "stock", ()) if s.kind in piece_shapes), next(iter(piece_shapes))),
        )
        p_info = piece_shapes.get(primary_kind) or {}
        if p_info.get("shape"):
            res["pieceShape"] = str(p_info["shape"])
        if p_info.get("radiusM") is not None:
            res["pieceRadiusM"] = float(p_info["radiusM"])
    res.setdefault("pieceShape", piece_shape)
    res.setdefault("pieceRadiusM", getattr(scenario, "piece_radius_m", 0.075))

    duration_s = float(res.get("durationS", 0.0))
    phases = _extract_phases(season, duration_s)
    res["phases"] = phases
    res["seasonLimits"] = _extract_season_limits(season, phases)

    ordered_stock = _build_ordered_stock(res, scenario)
    res["orderedStock"] = ordered_stock
    res["replayEvents"] = _build_replay_events(res, season, scenario, ordered_stock)
    res["scoreTimeline"] = _build_score_timeline(res, season, scenario, phases)

    robot_specs, candidates = _build_robot_specs_and_candidates(season, field, scenario, boundary, compute_ring=True)
    res["robotSpecs"] = robot_specs
    res["candidates"] = candidates
    if not res.get("humanMannequins"):
        try:
            from frc_design_kernel.trials.concept_stations import extract_human_mannequins
            res["humanMannequins"] = extract_human_mannequins(season, field, getattr(scenario, "robots", ()))
        except ImportError:
            res.setdefault("humanMannequins", [])

    if field is not None:
        from frc_design_kernel.trials.concept_season_env import hydrate_scoring_target_openings
        scenario = hydrate_scoring_target_openings(field, scenario, season=season)
    _enrich_ai_frames(res, scenario, ordered_stock, phases)
    return res


def _sanitize_json(obj: Any) -> Any:
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_sanitize_json(v) for v in obj]
    if isinstance(obj, tuple):
        return [_sanitize_json(v) for v in obj]
    return obj


_HEX64_RE = re.compile(r"^[0-9a-fA-F]{64}$")


def _read_cad_sha256(cad_json_path: Path) -> str | None:
    """Read and validate the lowercase 64-hex ``cad.sha256`` from a ``cad.json`` file."""
    try:
        doc = json.loads(cad_json_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(doc, dict):
        return None
    cad = doc.get("cad")
    if not isinstance(cad, dict):
        return None
    raw = cad.get("sha256")
    if isinstance(raw, str) and _HEX64_RE.fullmatch(raw.strip()):
        return raw.strip().lower()
    return None


def _resolve_season_cad_map(
    season: Any = None,
    *,
    field_dir: Path | str | None = None,
) -> tuple[Path | None, str | None]:
    """Locate ``<field_dir>/cad.json`` for a season and return ``(cad_json_path, cad_sha256)`` or ``(None, None)``."""
    candidates: list[Path] = []
    if field_dir is not None:
        candidates.append(Path(field_dir))
    season_field = getattr(season, "field", None) if season is not None else None
    if season_field is not None:
        candidates.append(Path(str(season_field)))
    seen: set[Path] = set()
    for cand in candidates:
        resolved_dir = cand.resolve()
        if resolved_dir in seen:
            continue
        seen.add(resolved_dir)
        cad_json = resolved_dir / "cad.json"
        if cad_json.is_file():
            sha = _read_cad_sha256(cad_json)
            if sha:
                return cad_json, sha
    return None, None


def _resolve_season_ref_cad_map(
    season_ref: str,
    *,
    base_dir: Path | None = None,
    field_geometry_dir: str | None = None,
    strict: bool = False,
) -> tuple[Path | None, str | None]:
    """Resolve ``(cad_json_path, cad_sha256)`` from an installed season ID or local season pack directory."""
    if field_geometry_dir:
        fdir = Path(field_geometry_dir)
        if not fdir.is_absolute() and base_dir is not None:
            fdir = base_dir / fdir
        cad_path, sha = _resolve_season_cad_map(field_dir=fdir)
        if cad_path is not None:
            return cad_path, sha

    local = Path(season_ref)
    if not local.is_absolute() and base_dir is not None and (base_dir / local).exists():
        local = (base_dir / local).resolve()
    if local.is_dir():
        for cand in (local / "field", local):
            cad_path, sha = _resolve_season_cad_map(field_dir=cand)
            if cad_path is not None:
                return cad_path, sha
        return None, None

    try:
        from game_model.installed import load_installed
        season = load_installed(season_ref)
    except Exception as exc:
        if strict:
            raise ValueError(
                f"Unknown season {season_ref!r}: not a local season directory or installed season pack ({exc})"
            ) from exc
        return None, None
    return _resolve_season_cad_map(season)


def _resolve_scenario_cad_map(scenario_path: Path) -> tuple[Path | None, str | None]:
    """Resolve ``(cad_json_path, cad_sha256)`` from a scenario JSON file without re-running simulation."""
    try:
        cfg = json.loads(scenario_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None, None
    if not isinstance(cfg, dict):
        return None, None
    base_dir = scenario_path.parent
    field_geom = cfg.get("fieldGeometryDir")
    if cfg.get("season") and not cfg.get("seasonSnapshot"):
        return _resolve_season_ref_cad_map(
            str(cfg["season"]),
            base_dir=base_dir,
            field_geometry_dir=str(field_geom) if field_geom else None,
        )
    if field_geom:
        return _resolve_season_cad_map(field_dir=base_dir / str(field_geom))
    return None, None


def _field_cache_dir() -> Path:
    env_dir = os.environ.get("FRC_FIELD_CACHE", "").strip()
    return Path(env_dir) if env_dir else Path.home() / ".cache" / "frc-design-kernel" / "field-cache"


def _maybe_hydrate_field_cad(
    cad_json_path: Path | None,
    *,
    skip_hydrate: bool = False,
) -> dict[str, Any]:
    """Ensure the cached viewer GLB exists in ``FRC_FIELD_CACHE``, degrading gracefully on offline/missing-OCP errors."""
    if cad_json_path is None:
        return {"hydrated": False, "skipped": True, "reason": "no_cad_map"}
    if skip_hydrate or os.environ.get("FRC_SKIP_FIELD_HYDRATE", "").strip() == "1":
        return {"hydrated": False, "skipped": True, "reason": "skipped"}
    try:
        from frc_design_kernel.measure.field_assets import ensure_cached_viewer_glb

        res = ensure_cached_viewer_glb(map_path=cad_json_path, cache_dir=_field_cache_dir())
        out: dict[str, Any] = {
            "hydrated": True,
            "glbPath": res.get("glbPath"),
            "glbCacheHit": bool(res.get("glbCacheHit", False)),
            "cacheHit": bool(res.get("cacheHit", False)),
        }
        if "itemCount" in res:
            out["itemCount"] = res["itemCount"]
        return out
    except Exception as exc:
        msg = " ".join(str(exc).splitlines()).strip() or type(exc).__name__
        print(f"concept-rehearsal: warning: field CAD viewer hydration skipped ({msg})", file=sys.stderr)
        return {"hydrated": False, "warning": msg}


def attribute_match_incidents(
    match_qc: dict[str, Any] | None,
    raw_violations: list[dict[str, Any]] | tuple[dict[str, Any], ...] | None,
    focal_id: str | None,
    focal_side: str = "blue",
    *,
    is_solo: bool = False,
) -> dict[str, Any]:
    """Attribute canonical kernel matchQc failures and referee violations to focal vs off-focal bots."""
    focal_id_s = str(focal_id).strip() if focal_id else None
    focal_side_l = str(focal_side or "blue").lower()
    qc_failures = list((match_qc or {}).get("failures") or ()) if isinstance(match_qc, dict) else []

    focal_qc_failures: list[dict[str, Any]] = []
    off_focal_qc_failures: list[dict[str, Any]] = []
    for f in qc_failures:
        if not isinstance(f, dict):
            (focal_qc_failures if is_solo else off_focal_qc_failures).append({"code": "qc_failure", "detail": str(f)})
            continue
        robot = f.get("robot")
        human = f.get("human")
        if robot is not None and str(robot).strip():
            if focal_id_s and str(robot).strip() == focal_id_s:
                focal_qc_failures.append(f)
            else:
                off_focal_qc_failures.append(f)
        elif human is not None and str(human).strip():
            off_focal_qc_failures.append(f)
        elif is_solo:
            focal_qc_failures.append(f)
        else:
            off_focal_qc_failures.append(f)

    marker_map: dict[tuple[str, str, bool, str], dict[str, Any]] = {}
    focal_viol_count = 0
    off_focal_viol_count = 0
    for v in (raw_violations or ()):
        if not isinstance(v, dict):
            continue
        robot = v.get("robot")
        person = v.get("person")
        side = str(v.get("alliance") or focal_side_l).lower()
        rule = str(v.get("rule") or v.get("limit") or v.get("kind") or "violation")
        cost = v.get("cost") if isinstance(v.get("cost"), dict) else {}
        pts_raw = cost.get("opponent_points")
        try:
            pts = float(pts_raw) if pts_raw is not None else 0.0
        except (TypeError, ValueError):
            pts = 0.0
        t_raw = v.get("begin") if v.get("begin") is not None else v.get("t")
        try:
            t_val = float(t_raw) if t_raw is not None else None
        except (TypeError, ValueError):
            t_val = None

        if robot is not None and str(robot).strip():
            robot_id = str(robot).strip()
            is_focal = bool(focal_id_s and robot_id == focal_id_s)
        elif person is not None and str(person).strip():
            robot_id = str(person).strip()
            is_focal = False
        elif is_solo:
            robot_id = focal_id_s or side.upper()
            is_focal = True
        else:
            robot_id = f"{side.upper()}-alliance"
            is_focal = False

        if is_focal:
            focal_viol_count += 1
        else:
            off_focal_viol_count += 1

        key = (robot_id, side, is_focal, rule)
        entry = marker_map.get(key)
        if entry is None:
            marker_map[key] = {
                "robotId": robot_id,
                "side": side,
                "isFocal": is_focal,
                "rule": rule,
                "count": 1,
                "points": round(pts, 2),
                "firstTimeS": round(t_val, 3) if t_val is not None else None,
            }
        else:
            entry["count"] += 1
            entry["points"] = round(entry["points"] + pts, 2)
            if t_val is not None and (entry["firstTimeS"] is None or t_val < entry["firstTimeS"]):
                entry["firstTimeS"] = round(t_val, 3)

    foul_markers = sorted(
        marker_map.values(),
        key=lambda m: (0 if m["isFocal"] else 1, m["robotId"], m["rule"]),
    )
    fleet_qc_passed = (len(qc_failures) == 0) and (
        bool(match_qc.get("passed", True)) if isinstance(match_qc, dict) else True
    )
    focal_qc_passed = (len(focal_qc_failures) == 0) and (fleet_qc_passed if (is_solo and not qc_failures) else True)
    return {
        "focalQcFailures": focal_qc_failures,
        "offFocalQcFailures": off_focal_qc_failures,
        "focalViolationCount": focal_viol_count,
        "offFocalViolationCount": off_focal_viol_count,
        "violationCount": focal_viol_count + off_focal_viol_count,
        "foulMarkers": foul_markers,
        "focalQcPassed": focal_qc_passed,
        "fleetQcPassed": fleet_qc_passed,
    }


def _copy_viewer_assets(output_dir: Path) -> list[str]:
    """Copy the latest viewer template assets and bundled fonts into ``output_dir``."""
    output_dir.mkdir(parents=True, exist_ok=True)
    copied: list[str] = []
    if VIEWER_TEMPLATE_DIR.is_dir():
        for src in sorted(VIEWER_TEMPLATE_DIR.iterdir()):
            if src.is_file():
                shutil.copy2(src, output_dir / src.name)
                copied.append(src.name)
    if FONTS_TEMPLATE_DIR.is_dir():
        fonts_dst = output_dir / "fonts"
        fonts_dst.mkdir(parents=True, exist_ok=True)
        for f_src in sorted(FONTS_TEMPLATE_DIR.iterdir()):
            if f_src.is_file() and f_src.suffix.lower() in (".woff2", ".css", ".txt", ".md"):
                shutil.copy2(f_src, fonts_dst / f_src.name)
                copied.append(f"fonts/{f_src.name}")
    return copied


def pack_replay_viewer(
    output_dir: Path,
    traces: list[dict[str, Any]],
    season_label: str = "Season rehearsal",
    *,
    caption: str | None = None,
    project_score: dict[str, Any] | None = None,
    append: bool = False,
    clean_replays: bool = False,
    run_id: str | None = None,
    run_title: str | None = None,
    why: str | None = None,
    role_id: str | None = None,
    context_id: str | None = None,
    study_id: str | None = None,
    focal_slot: str | None = None,
    field_cad_sha256: str | None = None,
    cad_json_path: Path | None = None,
    hydrate_field: bool = True,
) -> Path:
    """Copy the season-neutral WebGL2 3D replay viewer template, bundled fonts, and write ``manifest.json`` + traces."""
    _copy_viewer_assets(output_dir)

    manifest_path = output_dir / "manifest.json"
    preserve_existing = not clean_replays
    existing_runs: list[dict[str, Any]] = []
    existing_manifest: dict[str, Any] = {}
    if preserve_existing and manifest_path.is_file():
        try:
            existing_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(existing_manifest.get("runs"), list):
                existing_runs = [
                    r for r in existing_manifest["runs"]
                    if isinstance(r, dict)
                    and r.get("id")
                    and (not r.get("trace") or (output_dir / str(r["trace"])).is_file())
                ]
        except (OSError, json.JSONDecodeError):
            existing_runs = []

    def _file_sha256(path: Path) -> str | None:
        if not path.is_file():
            return None
        digest = hashlib.sha256()
        with path.open("rb") as fh:
            for chunk in iter(lambda: fh.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()

    existing_sha_to_file: dict[str, str] = {}
    existing_file_owners: dict[str, set[str]] = {}
    for er in existing_runs:
        er_id = str(er.get("id") or "")
        er_trace = str(er.get("trace") or "")
        if er_id and er_trace:
            existing_file_owners.setdefault(er_trace, set()).add(er_id)

    def _find_matching_trace(gz_sha: str, current_rid: str) -> str | None:
        cached = existing_sha_to_file.get(gz_sha)
        if cached and (existing_file_owners.get(cached, set()) - {current_rid}):
            return cached
        for tr_name, owners in existing_file_owners.items():
            if not tr_name.endswith(".trace.json.gz"):
                continue
            if not (owners - {current_rid}):
                continue
            sha = _file_sha256(output_dir / tr_name)
            if sha is None:
                continue
            existing_sha_to_file.setdefault(sha, tr_name)
            if sha == gz_sha:
                return tr_name
        return None

    new_runs: list[dict[str, Any]] = []
    for idx, trace in enumerate(traces):
        rid = str(run_id if (run_id and len(traces) == 1) else trace.get("runId") or trace.get("scenarioId", f"run-{idx + 1}"))
        safe_rid = "".join(ch if ch.isalnum() or ch in ("-", "_") else "-" for ch in rid).strip("-") or f"run-{idx + 1}"
        native_file = f"{safe_rid}.native.json"
        payload = _sanitize_json({k: v for k, v in trace.items() if k != "nativeOutcome"})
        if isinstance(payload.get("viewerMeshes"), list):
            payload["viewerMeshes"] = [
                m for m in payload["viewerMeshes"]
                if not (isinstance(m, dict) and isinstance(m.get("band"), list) and any(v is None for v in m["band"]))
            ]
        summary = trace.get("summary") or {}
        raw_solo_audit = summary.get("soloAudit")
        updated_solo_audit: dict[str, Any] | None = None
        if isinstance(raw_solo_audit, dict):
            updated_solo_audit = _sanitize_json({
                **raw_solo_audit,
                "runId": safe_rid,
                "studyId": study_id or raw_solo_audit.get("studyId"),
                "contextId": context_id or raw_solo_audit.get("contextId"),
                "candidateId": role_id or raw_solo_audit.get("candidateId"),
            })
            if isinstance(payload.get("summary"), dict):
                payload["summary"] = {**payload["summary"], "soloAudit": updated_solo_audit}
        raw_trace_bytes = (json.dumps(payload, separators=(",", ":"), allow_nan=False) + "\n").encode("utf-8")
        gz_trace_bytes = gzip.compress(raw_trace_bytes, compresslevel=6, mtime=0)
        gz_sha = hashlib.sha256(gz_trace_bytes).hexdigest()
        shared_trace = _find_matching_trace(gz_sha, safe_rid)
        if shared_trace is not None:
            trace_file = shared_trace
        else:
            desired_name = f"{safe_rid}.trace.json.gz"
            if existing_file_owners.get(desired_name, set()) - {safe_rid}:
                trace_file = f"{safe_rid}-{gz_sha[:8]}.trace.json.gz"
            else:
                trace_file = desired_name
            (output_dir / trace_file).write_bytes(gz_trace_bytes)
            existing_sha_to_file[gz_sha] = trace_file
        for prev_name, owners in list(existing_file_owners.items()):
            if prev_name != trace_file and safe_rid in owners:
                owners.discard(safe_rid)
        existing_file_owners.setdefault(trace_file, set()).add(safe_rid)
        (output_dir / native_file).write_text(json.dumps(_sanitize_json({"nativeOutcome": trace.get("nativeOutcome")}), indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n")
        entry: dict[str, Any] = {
            "id": safe_rid,
            "title": str(run_title if (run_title and len(traces) == 1) else trace.get("title", safe_rid)),
            "mode": summary.get("mode", "kinematic"),
            "trace": trace_file,
            "native": native_file,
            "score": {
                "blue": summary.get("blueMatchPoints"),
                "red": summary.get("redMatchPoints"),
            },
        }
        if trace.get("candidates"):
            entry["candidates"] = trace["candidates"]
        if why:
            entry["why"] = str(why)
        if role_id:
            entry["roleId"] = str(role_id)
        if context_id:
            entry["contextId"] = str(context_id)
        if study_id:
            entry["studyId"] = str(study_id)
        if focal_slot:
            entry["focalSlot"] = str(focal_slot)
        if caption:
            entry["caption"] = str(caption)
        if project_score is not None:
            entry["projectScore"] = project_score
        specs_map = trace.get("robotSpecs") or {}
        if safe_rid.startswith("solo-") or len(specs_map) == 1:
            entry["solo"] = True
        qc_doc = summary.get("matchQc")
        if isinstance(qc_doc, dict) and "passed" in qc_doc:
            entry["qcPassed"] = bool(qc_doc["passed"])
        readings = (trace.get("nativeOutcome") or {}).get("readings") or []
        raw_violations = []
        if readings and isinstance(readings[0], dict) and isinstance(readings[0].get("violations"), list):
            raw_violations = readings[0]["violations"]
        elif isinstance(trace.get("liveViolations"), list):
            raw_violations = trace["liveViolations"]
        eff_focal = focal_slot or (next(iter(specs_map.keys()), None) if isinstance(specs_map, dict) else None)
        eff_side = str((specs_map.get(eff_focal) or {}).get("alliance") or "blue").lower() if isinstance(specs_map, dict) and eff_focal else "blue"
        inc = attribute_match_incidents(
            qc_doc if isinstance(qc_doc, dict) else None,
            raw_violations,
            eff_focal,
            eff_side,
            is_solo=bool(entry.get("solo")),
        )
        entry["violationCount"] = inc["violationCount"]
        entry["focalViolationCount"] = inc["focalViolationCount"]
        entry["offFocalViolationCount"] = inc["offFocalViolationCount"]
        entry["focalQcPassed"] = inc["focalQcPassed"]
        entry["fleetQcPassed"] = inc["fleetQcPassed"]
        if inc["foulMarkers"]:
            entry["foulMarkers"] = inc["foulMarkers"]
        raw_pitch = summary.get("peakPitchDeg")
        if isinstance(raw_pitch, dict):
            pitch_vals = [float(v) for v in raw_pitch.values() if isinstance(v, (int, float)) and math.isfinite(float(v))]
            if pitch_vals:
                entry["peakPitchDeg"] = round(max(pitch_vals), 2)
        elif raw_pitch is not None:
            entry["peakPitchDeg"] = raw_pitch
        if summary.get("missedShots") is not None:
            entry["missedShots"] = summary["missedShots"]
        if summary.get("blueRankingPoints") is not None or summary.get("redRankingPoints") is not None:
            entry["rankingPoints"] = {
                "blue": summary.get("blueRankingPoints"),
                "red": summary.get("redRankingPoints"),
            }
        for opt_k in ("bonusRankingPoints", "climbs", "bankedCounts", "deliveryRoutes"):
            if summary.get(opt_k) is not None:
                entry[opt_k] = summary[opt_k]
        if updated_solo_audit is not None:
            entry["soloAudit"] = updated_solo_audit
        new_runs.append(entry)

    merged_runs = list(existing_runs)
    for nr in new_runs:
        pos = next((i for i, r in enumerate(merged_runs) if r.get("id") == nr["id"]), None)
        if pos is not None:
            merged_runs[pos] = nr
        else:
            merged_runs.append(nr)

    referenced_traces = {str(r.get("trace")) for r in merged_runs if r.get("trace")}
    for nr in new_runs:
        stale_raw = output_dir / f"{nr['id']}.trace.json"
        if stale_raw.name not in referenced_traces and stale_raw.is_file():
            stale_raw.unlink()

    trace_sha = next(
        (str(t["fieldCadSha256"]).strip().lower() for t in traces if isinstance(t.get("fieldCadSha256"), str) and _HEX64_RE.fullmatch(t["fieldCadSha256"].strip())),
        None,
    )
    resolved_sha = field_cad_sha256 or (_read_cad_sha256(cad_json_path) if cad_json_path is not None else None) or trace_sha
    manifest: dict[str, Any] = {
        "schema": "agent-frc/concept-replay-manifest@1",
        "seasonLabel": existing_manifest.get("seasonLabel") if (preserve_existing and existing_manifest.get("seasonLabel") and season_label == "Season rehearsal") else season_label,
        "runs": merged_runs,
    }
    if resolved_sha:
        manifest["fieldCadSha256"] = resolved_sha
    elif preserve_existing and existing_manifest.get("fieldCadSha256"):
        manifest["fieldCadSha256"] = existing_manifest["fieldCadSha256"]
    if caption and not append:
        manifest["caption"] = str(caption)
    elif preserve_existing and existing_manifest.get("caption"):
        manifest["caption"] = existing_manifest["caption"]
    if project_score is not None and not append:
        manifest["projectScore"] = project_score
    elif preserve_existing and existing_manifest.get("projectScore") is not None:
        manifest["projectScore"] = existing_manifest["projectScore"]
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")

    if cad_json_path is not None:
        _maybe_hydrate_field_cad(cad_json_path, skip_hydrate=not hydrate_field)
    return output_dir


def refresh_replay_viewer(
    replays_dir: Path,
    season_ref: str,
    *,
    hydrate_field: bool = True,
) -> dict[str, Any]:
    """Refresh viewer HTML/JS/CSS and stamp ``fieldCadSha256`` in an existing packed replay directory."""
    manifest_path = replays_dir / "manifest.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(f"{manifest_path}: manifest.json does not exist")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict):
        raise ValueError(f"{manifest_path}: manifest.json must be a JSON object")

    cad_json_path, cad_sha256 = _resolve_season_ref_cad_map(season_ref, strict=True)
    copied = _copy_viewer_assets(replays_dir)
    if cad_sha256:
        manifest["fieldCadSha256"] = cad_sha256
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")

    hyd = _maybe_hydrate_field_cad(cad_json_path, skip_hydrate=not hydrate_field)
    summary: dict[str, Any] = {
        "ok": True,
        "dir": str(replays_dir),
        "fieldCadSha256": cad_sha256 or manifest.get("fieldCadSha256"),
        "hydrated": bool(hyd.get("hydrated", False)),
        "assets": copied,
    }
    for key in ("glbPath", "glbCacheHit", "itemCount", "warning"):
        if key in hyd:
            summary[key] = hyd[key]
    return summary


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


_STATIC_SCENARIO_CACHE: dict[tuple[Any, ...], dict[str, Any]] = {}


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
    cached = _STATIC_SCENARIO_CACHE.get(cache_key) if reuse_static else None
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
            _STATIC_SCENARIO_CACHE[cache_key] = {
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
            cached = _STATIC_SCENARIO_CACHE[cache_key]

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
    for row in cfg["robots"]:
        rid = str(row["id"])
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
    if use_season_stock or use_season_staffed or cfg.get("preload") == "season":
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
            StockSeed(str(s["id"]), str(s["kind"]), tuple(float(v) for v in s["at"]), str(s.get("area", "")))
            for s in (cfg.get("stock") if isinstance(cfg.get("stock"), list) else ())
        ]
    for s in (cfg.get("extraStock") if isinstance(cfg.get("extraStock"), list) else ()):
        stock_list.append(StockSeed(str(s["id"]), str(s["kind"]), tuple(float(v) for v in s["at"]), str(s.get("area", ""))))

    if cfg.get("preload") == "season" and season_sup and season_sup.get("preload"):
        p_kind, p_cap = season_sup["preload"]
        updated_robots: list[RobotEntry] = []
        for r in robots:
            if r.preload_ids:
                updated_robots.append(r)
                continue
            if not (r.spec.can_hold_piece(p_kind, ()) and r.spec.can_output_piece(p_kind)):
                updated_robots.append(r)
                continue
            n_pre = min(p_cap, r.spec.capacity)
            pids = []
            for k in range(n_pre):
                pid = f"preload-{r.id.lower()}-{k + 1}"
                pids.append(pid)
                stock_list.append(StockSeed(pid, p_kind, (r.start_xy[0], r.start_xy[1], 0.25), ""))
            updated_robots.append(RobotEntry(
                id=r.id, alliance=r.alliance, slot=r.slot, spec=r.spec, policy=r.policy,
                start_xy=r.start_xy, start_yaw_rad=r.start_yaw_rad, driver=r.driver, preload_ids=tuple(pids),
            ))
        robots = updated_robots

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
