"""Replay event/timeline enrichment, incident attribution, and 3D viewer packing."""

from __future__ import annotations

import gzip
import hashlib
import json
import math
from math import pi
from pathlib import Path
import shutil
import sys
from typing import Any

from concept_rehearsal_coaching import (
    _remap_policy_for_alliance,
    _resolve_driver,
    concept_bot_to_si_spec,
    drivetrain_advisories_for_raw,
)
from concept_rehearsal_field import (
    _HEX64_RE,
    _build_scoring_target_map,
    _extract_phases,
    _extract_season_limits,
    _extract_viewer_field_assets,
    _maybe_hydrate_field_cad,
    _read_cad_sha256,
    _resolve_scenario_cad_map,
    _resolve_season_ref_cad_map,
    _resolve_target_alliance,
    _sanitize_json,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
VIEWER_TEMPLATE_DIR = REPO_ROOT / "templates" / "concept-replay"
FONTS_TEMPLATE_DIR = REPO_ROOT / "templates" / "preliminary-review-fonts"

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
    try:
        from frc_design_kernel.trials.concept_hopper import compute_concept_hopper_bounds as compute_fn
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
        if trace.get("phase"):
            entry["phase"] = str(trace["phase"])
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
