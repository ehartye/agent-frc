"""Coaching hints, scenario dot-overrides, driver/ecosystem loading, and alliance remapping."""

from __future__ import annotations

import copy
import json
import math
from pathlib import Path
from typing import Any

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
            if mapped in native_areas and mapped not in sel["areas"]:
                new_areas[mapped] = cfg
            elif area_id in native_areas:
                # Preserve explicitly listed opposite-side zones when the own-side pair is
                # also listed (so own-alliance recirculated pieces remain retrievable across
                # midline; opponent pieces remain filtered by opp_tag in the kernel).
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
