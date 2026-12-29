"""Deterministic Kickoff motions catalog extractor from native game_model answers and field geometry.

Reads ``game_model.answers(season)`` (and optional field geometry) to emit an
``agent-frc/kickoff-motions-catalog@1`` JSON catalog of scoring motions, feed/banking routes,
low-ceiling/ramp traversal regimes, and endgame climb levels with rule citations, points/RP,
windows, supply caps, and rough geometric cycle-time bounds.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys
from typing import Any

SCHEMA = "agent-frc/kickoff-motions-catalog@1"


def _si(obj: Any, default: float | None = None) -> float | None:
    if isinstance(obj, dict) and isinstance(obj.get("si"), (int, float)):
        return float(obj["si"])
    if isinstance(obj, (int, float)):
        return float(obj)
    return default


def _slug(text: str, fallback: str = "item") -> str:
    s = re.sub(r"[^a-z0-9]+", "-", str(text or "").lower()).strip("-")
    return s or fallback


def _term_text(obj: Any) -> str:
    """Return clean text for a game_model term, ignoring Blank dicts (not_stated / not_applicable)."""
    if obj is None:
        return ""
    if isinstance(obj, str):
        return obj.strip()
    if isinstance(obj, dict):
        if "not_stated" in obj or "not_applicable" in obj:
            return ""
        if "term" in obj:
            return _term_text(obj.get("term"))
    return ""


def _trace_label(obj: Any) -> str:
    if not isinstance(obj, dict):
        return ""
    trace = obj.get("trace") or {}
    for lbl in trace.get("labels") or ():
        s = _term_text(lbl)
        if s:
            return s
    return ""


def _trace_id_slug(obj: Any) -> str:
    if not isinstance(obj, dict):
        return ""
    trace = obj.get("trace") or {}
    for row in trace.get("rows") or ():
        s = str(row or "").strip()
        if not s:
            continue
        s = re.sub(r"^(zone|thing|route|award|ach|dim|limit)\.", "", s, flags=re.IGNORECASE)
        slug = _slug(s, "")
        if slug:
            return slug
    return ""


def _resolve_place_label(place: Any, fallback: str = "") -> str:
    direct = _term_text(place)
    if direct:
        return direct
    if isinstance(place, dict):
        for parent in place.get("part_of") or ():
            p_txt = _resolve_place_label(parent, "")
            if p_txt:
                return p_txt
        lbl = _trace_label(place)
        if lbl:
            return lbl
        tid = _trace_id_slug(place)
        if tid:
            return tid
    return fallback


_TRAVERSAL_RE = re.compile(
    r"(?:^|[\s_-])(arch|trench|tunnel|under|ramp|bump|bridge|passage|choke)(?:$|[\s_-])",
    re.IGNORECASE,
)
_NON_TRAVERSAL_KINDS = {"MARKING", "SENSING_TARGET", "GROUPING", "FIELD"}
_NON_TRAVERSAL_TOKENS = (
    "bumper", "driver-station", "guardrail", "apriltag", "tape", "e-stop", "a-stop",
    "sensor", "outlet", "ethernet", "sponsor", "starting-line", "perimeter",
    "media-area", "queue-area", "technician-area", "outside-field", "carpet",
    "arena-control", "gate", "window", "shelf", "wall", "net", "divider", "door",
)


def _is_non_traversal_fixture(text: str, kind: str = "") -> bool:
    if str(kind or "").upper() in _NON_TRAVERSAL_KINDS:
        return True
    low = str(text or "").lower().replace(" ", "-")
    return any(tok in low for tok in _NON_TRAVERSAL_TOKENS)


def _traversal_overlaps(slug: str, seen: set[str]) -> bool:
    if slug in seen:
        return True
    toks = {t for t in slug.split("-") if len(t) >= 4 and t not in ("under", "over", "zone", "area", "field", "ramp")}
    for prev in seen:
        if prev == slug or prev in slug or slug in prev:
            return True
        prev_toks = {t for t in prev.split("-") if len(t) >= 4 and t not in ("under", "over", "zone", "area", "field", "ramp")}
        if toks and (toks & prev_toks):
            return True
    return False


def _roles(obj: Any) -> set[str]:
    if not isinstance(obj, dict):
        return set()
    return {str(r) for r in (obj.get("roles") or ()) if isinstance(r, str)}


def _excluded_roles(row: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    for ex in row.get("excludes") or ():
        out.update(_roles(ex))
    return out


def _citations(obj: dict[str, Any]) -> list[str]:
    trace = obj.get("trace") or {}
    out: list[str] = []
    for key in ("rows", "sources"):
        for item in trace.get(key) or ():
            s = str(item).strip()
            if s and s not in out:
                out.append(s)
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
            cites = _citations(chosen)
            return round(float(kg), 3), (cites[0] if cites else "native mass limit")
    return 52.0, "assumed default"


def _extract_clock(answers_doc: dict[str, Any]) -> dict[str, Any]:
    clock = answers_doc.get("clock") or {}
    robots_per = max(1, int(round(_si(clock.get("robots_per_alliance"), 3.0) or 3.0)))
    match_end = _si(clock.get("match_end"), 150.0) or 150.0
    auto_s = 0.0
    teleop_s = 0.0
    for phase in clock.get("phases") or ():
        s = _si(phase.get("start"), 0.0) or 0.0
        e = _si(phase.get("end"), s) or s
        dur = max(0.0, e - s)
        ctrl = str(phase.get("control") or "").upper()
        if ctrl == "AUTONOMOUS":
            auto_s += dur
        elif ctrl == "DRIVER_OPERATED":
            teleop_s += dur
    if auto_s == 0.0 and teleop_s == 0.0:
        teleop_s = match_end

    endgame_window_s: float | None = None
    windows = list(clock.get("windows") or ())
    if windows:
        end_wins = []
        for w in windows:
            ws = _si(w.get("start"), 0.0) or 0.0
            we = _si(w.get("end"), ws) or ws
            term = str(w.get("term") or "").lower()
            if "end" in term or abs(we - match_end) <= 1.0:
                end_wins.append(max(0.0, we - ws))
        if end_wins:
            endgame_window_s = round(min(end_wins), 2)
    return {
        "autoS": round(auto_s, 2),
        "teleopS": round(teleop_s, 2),
        "endgameWindowS": endgame_window_s,
        "robotsPerAlliance": robots_per,
    }


def _extract_robot_limits(answers_doc: dict[str, Any]) -> dict[str, Any]:
    limits = answers_doc.get("limits") or {}
    max_mass_kg, mass_rule = _select_robot_mass_limit(list(limits.get("mass") or ()))
    perims: list[float] = []
    start_heights: list[float] = []
    play_heights: list[float] = []
    for need in limits.get("envelope") or ():
        measure = str(need.get("measure") or "").upper()
        stage = str(need.get("stage") or "").upper()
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
    max_perim = round(min(perims), 3) if perims else 3.048
    start_h = round(min(start_heights), 3) if start_heights else (round(min(play_heights), 3) if play_heights else 1.067)
    in_play_h = round(min(play_heights), 3) if play_heights else None
    return {
        "maxMassKg": round(max_mass_kg, 3),
        "massRule": mass_rule,
        "maxPerimeterM": max_perim,
        "startHeightM": start_h,
        "inPlayHeightM": in_play_h,
    }


def _extract_pieces(answers_doc: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for p in (answers_doc.get("supply") or {}).get("pieces") or ():
        term = str(p.get("term") or "piece").strip() or "piece"
        pid = _slug(term, "piece")
        shape = str(p.get("shape") or "UNKNOWN")
        linear_m: list[float] = []
        masses: list[float] = []
        for sz in p.get("sizes") or ():
            measure = str(sz.get("measure") or "").upper()
            val = sz.get("value") or {}
            cand = _si(val.get("nominal")) or _si(val.get("least")) or _si(val.get("most"))
            if cand is None or cand <= 0:
                continue
            if measure == "MASS":
                masses.append(cand)
            elif measure != "PRESSURE" and 0.01 <= cand <= 2.0:
                linear_m.append(cand)
        mass_field = p.get("mass")
        if isinstance(mass_field, list):
            for sz in mass_field:
                val = sz.get("value") or {}
                cand = _si(val.get("nominal")) or _si(val.get("most")) or _si(val.get("least"))
                if cand is not None and cand > 0:
                    masses.append(cand)
        narrow_mm = round(min(linear_m) * 1000.0, 1) if linear_m else None
        mass_kg = round(min(masses), 4) if masses else None
        out.append({
            "id": pid,
            "term": term,
            "shape": shape,
            "narrowMm": narrow_mm,
            "massKg": mass_kg,
        })
    return out


def _supply_caps_by_piece(answers_doc: dict[str, Any], robots_per: int) -> dict[str, int]:
    supply = answers_doc.get("supply") or {}
    supplies = list(supply.get("supplies") or ())
    total_rows = [r for r in supplies if r.get("total")]
    rows = total_rows if total_rows else [r for r in supplies if not r.get("share_of")]
    caps: dict[str, int] = {}
    for row in rows:
        most = _si(row.get("most"))
        least = _si(row.get("least"), 0.0) or 0.0
        cnt = int(round(most if most is not None else least))
        if row.get("whose") == "EACH_ROBOT":
            cnt *= robots_per
        if cnt <= 0:
            continue
        p_list = row.get("pieces") or ()
        if not p_list:
            caps["*"] = caps.get("*", 0) + cnt
        else:
            for p in p_list:
                term = p.get("term") if isinstance(p, dict) else str(p)
                pid = _slug(str(term or "*"), "*")
                caps[pid] = caps.get(pid, 0) + cnt
    return caps


def _rp_map(answers_doc: dict[str, Any]) -> dict[str, str]:
    """Map achievement row id / term -> RP threshold description."""
    out: dict[str, str] = {}
    for aw in (answers_doc.get("scoring") or {}).get("awards") or ():
        val = aw.get("value") or {}
        q = str(val.get("q") or "")
        thr = aw.get("threshold")
        if q != "RankingPoints" and not thr:
            continue
        rp_val = _si(val, 1.0) or 1.0
        aw_term = str(aw.get("term") or (aw.get("achievement") or {}).get("term") or "bonus RP")
        if not isinstance(thr, dict):
            continue
        at_least = _si(thr.get("at_least"))
        note = f"+{int(rp_val) if rp_val == int(rp_val) else rp_val} RP via {aw_term}" + (
            f" (threshold {int(at_least) if at_least == int(at_least) else at_least})" if at_least is not None else ""
        )
        for key in ("counts", "sums"):
            for item in thr.get(key) or ():
                if isinstance(item, dict):
                    t = str(item.get("term") or "").strip().lower()
                    if t:
                        out[t] = note
                    for r in _citations(item):
                        out[r] = note
    return out


def _period_label(periods: list[Any], clock_phases: list[dict[str, Any]]) -> str:
    if not periods:
        return "match"
    labels: set[str] = set()
    for p in periods:
        if isinstance(p, str):
            low = p.lower()
            if "auto" in low or "opening" in low:
                labels.add("auto")
            elif "end" in low:
                labels.add("endgame")
            else:
                labels.add("teleop")
        elif isinstance(p, dict):
            term = str(p.get("term") or "").lower()
            s = _si(p.get("start"))
            e = _si(p.get("end"))
            if "auto" in term or "opening" in term:
                labels.add("auto")
            elif "end" in term:
                labels.add("endgame")
            else:
                matched = False
                for ph in clock_phases:
                    ps = _si(ph.get("start"))
                    pe = _si(ph.get("end"))
                    if s is not None and e is not None and ps is not None and pe is not None and s >= ps - 0.1 and e <= pe + 0.1:
                        ctrl = str(ph.get("control") or "").upper()
                        labels.add("auto" if ctrl == "AUTONOMOUS" else "teleop")
                        matched = True
                        break
                if not matched:
                    labels.add("teleop")
    if len(labels) == 1:
        return next(iter(labels))
    if "endgame" in labels and len(labels) == 1:
        return "endgame"
    return "match"


def _field_length_m(answers_doc: dict[str, Any]) -> float:
    size = (answers_doc.get("field") or {}).get("size") or {}
    for key in ("depth", "width"):
        rows = size.get(key)
        if isinstance(rows, list):
            for r in rows:
                val = (r.get("value") or {}) if isinstance(r, dict) else {}
                cand = _si(val.get("nominal")) or _si(val.get("most")) or _si(val.get("least"))
                if cand is not None and 5.0 <= cand <= 30.0:
                    return cand
    return 16.5


def _target_heights_from_field(answers_doc: dict[str, Any], field: Any) -> dict[str, float]:
    heights: dict[str, float] = {}
    for thing in (answers_doc.get("field") or {}).get("things") or ():
        term = _slug(str(thing.get("term") or ""), "")
        if not term:
            continue
        for sz in thing.get("sizes") or ():
            if str(sz.get("measure") or "").upper() in ("HEIGHT", "ELEVATION", "CLEARANCE"):
                val = sz.get("value") or {}
                h = _si(val.get("nominal")) or _si(val.get("most")) or _si(val.get("least"))
                if h is not None and h > 0:
                    heights[term] = round(h, 3)
                    break
    if field is not None:
        for it in getattr(field, "items", ()):
            of_slug = _slug(str(getattr(it, "of", "")).replace("thing.", "").replace("zone.", ""), "")
            outline = getattr(it, "outline", None)
            center = getattr(it, "center", None)
            if outline:
                z = sum(float(pt[2]) for pt in outline) / len(outline)
                if z > 0.05 and of_slug:
                    heights.setdefault(of_slug, round(z, 3))
            elif center is not None and len(center) >= 3 and float(center[2]) > 0.05 and of_slug:
                heights.setdefault(of_slug, round(float(center[2]), 3))
    return heights


def extract_motions_catalog(
    answers_doc: dict[str, Any],
    *,
    season_id: str | None = None,
    field: Any = None,
    kernel_revision: str | None = None,
) -> dict[str, Any]:
    """Extract an ``agent-frc/kickoff-motions-catalog@1`` document from ``game_model.answers``."""
    clock = _extract_clock(answers_doc)
    robot_limits = _extract_robot_limits(answers_doc)
    pieces = _extract_pieces(answers_doc)
    caps = _supply_caps_by_piece(answers_doc, clock["robotsPerAlliance"])
    rp_by_ach = _rp_map(answers_doc)
    clock_phases = list((answers_doc.get("clock") or {}).get("phases") or ())
    field_len = _field_length_m(answers_doc)
    target_heights = _target_heights_from_field(answers_doc, field)

    resolved_season = season_id or str((answers_doc.get("identity") or {}).get("season") or (answers_doc.get("season") or {}).get("game_name") or "custom-season")
    motions: list[dict[str, Any]] = []
    seen_ids: set[str] = set()

    def _unique_id(base: str) -> str:
        cid = _slug(base, "motion")
        if cid not in seen_ids:
            seen_ids.add(cid)
            return cid
        idx = 2
        while f"{cid}-{idx}" in seen_ids:
            idx += 1
        out_id = f"{cid}-{idx}"
        seen_ids.add(out_id)
        return out_id

    # Build field-thing lookup (slug -> term/kind) for target resolution and traversal filtering.
    field_things_by_slug: dict[str, dict[str, str]] = {}
    named_field_things: list[tuple[str, str]] = []
    for th in (answers_doc.get("field") or {}).get("things") or ():
        t_kind = str(th.get("kind") or "").upper()
        t_term = _term_text(th.get("term"))
        t_id = _trace_id_slug(th)
        if t_id:
            field_things_by_slug[t_id] = {"term": t_term or t_id, "kind": t_kind}
        if t_term:
            t_slug = _slug(t_term, "")
            if t_slug:
                field_things_by_slug.setdefault(t_slug, {"term": t_term, "kind": t_kind})
                if t_kind not in _NON_TRAVERSAL_KINDS:
                    named_field_things.append((t_term, t_slug))
    named_field_things.sort(key=lambda pair: len(pair[0]), reverse=True)

    # 1. Scoring & Endgame motions from scoring.awards (merging conditional phase-schedule duplicates)
    scoring_awards = list((answers_doc.get("scoring") or {}).get("awards") or ())
    merged_award_index: dict[tuple[Any, ...], dict[str, Any]] = {}
    scored_targets: set[str] = set()
    for aw in scoring_awards:
        ach = aw.get("achievement") or {}
        ach_kind = str(ach.get("kind") or "").upper()
        if ach_kind in ("RESULT", "COUNT_THRESHOLD", "POINTS_THRESHOLD") or aw.get("result") is not None:
            continue
        val = aw.get("value") or {}
        if str(val.get("q") or "") == "RankingPoints":
            continue
        pts = _si(val, 0.0)
        pts_num = int(pts) if pts is not None and pts == int(pts) else (round(pts, 2) if pts is not None else 0)
        aw_pieces = [_slug(_term_text(p) or str(p), "piece") for p in (aw.get("pieces") or ()) if _term_text(p) or isinstance(p, str)]
        cites = _citations(aw)
        ach_term = _term_text(ach.get("term")) or _trace_label(ach) or _term_text(aw.get("term")) or _trace_id_slug(aw) or "target"
        aw_term = _term_text(aw.get("term")) or ach_term
        aw_targets = [_resolve_place_label(t) for t in (aw.get("targets") or ())]
        aw_targets = [t for t in aw_targets if t]
        if aw_targets:
            target_key = _slug(aw_targets[0], "field-target")
        else:
            inferred = ""
            haystack = f"{aw_term} {ach_term}".lower()
            for term_txt, t_slug in named_field_things:
                if re.search(rf"(?:^|\W){re.escape(term_txt.lower())}(?:$|\W)", haystack):
                    inferred = t_slug
                    break
            target_key = inferred or _trace_id_slug(aw) or _slug(ach_term, "target")
        period = _period_label(list(aw.get("periods") or ()), clock_phases)

        states = ach.get("states") or ()
        window_parts: list[str] = []
        for st in states:
            if isinstance(st, dict):
                st_name = _term_text(st.get("state")) or _term_text(st.get("term"))
                holds = st.get("holds", True)
                if st_name:
                    window_parts.append(f"requires {st_name}" if holds else f"when not {st_name}")
            elif isinstance(st, str) and st.strip():
                window_parts.append(st.strip())
        window_note = "; ".join(window_parts) if window_parts else None

        rp_note = rp_by_ach.get(ach_term.lower())
        if not rp_note:
            for c in cites:
                if c in rp_by_ach:
                    rp_note = rp_by_ach[c]
                    break

        actor = str(ach.get("actor") or "").upper()
        is_endgame = (not aw_pieces) and (
            period == "endgame"
            or actor in ("ROBOT", "ALLIANCE")
            or any(tok in ach_term.lower() for tok in ("climb", "park", "hang", "level", "perch", "ascend", "elevate", "dock", "cage", "rung"))
        )
        if is_endgame:
            eff_period = "endgame" if period == "match" else period
            disp_title = f"{aw_term} (auto)" if (eff_period == "auto" and not aw_term.lower().endswith("(auto)")) else aw_term
            default_win = "During auto phase" if eff_period == "auto" else (f"Final {clock['endgameWindowS']}s window" if clock["endgameWindowS"] else None)
            eff_win = window_note or default_win
            merge_key = ("endgame", disp_title, eff_period, pts_num, (), target_key)
            if merge_key in merged_award_index:
                existing = merged_award_index[merge_key]
                for c in cites:
                    if c not in existing["ruleCitations"]:
                        existing["ruleCitations"].append(c)
                if eff_win and eff_win not in str(existing.get("windowNote") or ""):
                    existing["windowNote"] = f"{existing['windowNote']}; {eff_win}" if existing.get("windowNote") else eff_win
                continue
            est_cycle = [3.0, 12.0] if any(tok in ach_term.lower() for tok in ("high", "top", "deep", "3", "level-3")) else [2.0, 8.0]
            entry = {
                "id": _unique_id(f"endgame-{aw_term}-{eff_period}" if eff_period == "auto" else f"endgame-{aw_term}"),
                "kind": "endgame",
                "title": disp_title,
                "period": eff_period,
                "pieces": [],
                "targetKey": target_key,
                "points": pts_num,
                "rpContribution": rp_note,
                "windowNote": eff_win,
                "supplyCap": None,
                "clearanceHeightM": target_heights.get(target_key),
                "estCycleRangeS": est_cycle,
                "ruleCitations": cites,
                "summary": f"Endgame robot task '{disp_title}' worth {pts_num} pts" + (f" ({rp_note})" if rp_note else "") + ".",
            }
            merged_award_index[merge_key] = entry
            motions.append(entry)
        elif aw_pieces:
            scored_targets.add(target_key)
            disp_title = f"{aw_term} ({period})" if period != "match" else aw_term
            merge_key = ("scoring", disp_title, period, pts_num, tuple(aw_pieces), target_key)
            if merge_key in merged_award_index:
                existing = merged_award_index[merge_key]
                for c in cites:
                    if c not in existing["ruleCitations"]:
                        existing["ruleCitations"].append(c)
                if window_note and window_note not in str(existing.get("windowNote") or ""):
                    existing["windowNote"] = f"{existing['windowNote']}; {window_note}" if existing.get("windowNote") else window_note
                continue
            cap = sum(caps.get(p, 0) for p in aw_pieces) or caps.get("*") or None
            h_m = target_heights.get(target_key)
            travel_lo = max(1.5, round(field_len * 0.22 / 4.2, 1))
            travel_hi = max(travel_lo + 1.5, round(field_len * 0.55 / 3.0 + (0.8 if (h_m or 0) > 1.0 else 0.3), 1))
            entry = {
                "id": _unique_id(f"score-{aw_term}-{period}"),
                "kind": "scoring",
                "title": disp_title,
                "period": period,
                "pieces": aw_pieces,
                "targetKey": target_key,
                "points": pts_num,
                "rpContribution": rp_note,
                "windowNote": window_note,
                "supplyCap": cap,
                "clearanceHeightM": h_m,
                "estCycleRangeS": [travel_lo, travel_hi],
                "ruleCitations": cites,
                "summary": f"Score {', '.join(aw_pieces)} into {target_key} during {period} for {pts_num} pts" + (f" ({window_note})" if window_note else "") + ".",
            }
            merged_award_index[merge_key] = entry
            motions.append(entry)

    # 2. Feed / banking routes from supply.routes
    for idx, route in enumerate((answers_doc.get("supply") or {}).get("routes") or (), 1):
        actor_term = _term_text(route.get("moved_by"))
        if "STAFF" in actor_term.upper():
            continue
        r_pieces = [_slug(_term_text(p) or str(p), "piece") for p in (route.get("pieces") or ()) if _term_text(p) or isinstance(p, str)]
        from_t = _resolve_place_label(route.get("from"), "FIELD")
        through_list = [_resolve_place_label(x) for x in (route.get("through") or ()) if _resolve_place_label(x)]
        to_t = _resolve_place_label(route.get("to"), "") or (through_list[0] if through_list else "FIELD")
        if "ROBOT" in actor_term.upper() and from_t.upper() == "FIELD" and any(_slug(th) in scored_targets for th in through_list):
            continue
        takes_s = _si(route.get("takes"))
        lo_s = round(max(1.0, takes_s * 0.8), 1) if takes_s else 2.5
        hi_s = round(max(lo_s + 1.0, takes_s * 1.4), 1) if takes_s else 6.5
        cap = sum(caps.get(p, 0) for p in r_pieces) or caps.get("*") or None
        period = _period_label(list(route.get("during") or ()), clock_phases)
        if "ROBOT" in actor_term.upper():
            prefix = "Robot route"
        elif "HUMAN" in actor_term.upper() or (not actor_term and to_t.upper() == "FIELD"):
            prefix = "Human feed"
        else:
            prefix = "Field recirculation"
        r_label = _trace_label(route)
        title = f"{prefix}: {from_t} -> {to_t}"
        summary = f"Transfer {', '.join(r_pieces) or 'pieces'} from {from_t} to {to_t}" + (f" ({r_label})." if r_label else ".")
        motions.append({
            "id": _unique_id(f"feed-{from_t}-{to_t}-{idx}"),
            "kind": "feed_route",
            "title": title,
            "period": period,
            "pieces": r_pieces,
            "targetKey": _slug(to_t, "route-target"),
            "points": 0,
            "rpContribution": None,
            "windowNote": r_label or None,
            "supplyCap": cap,
            "clearanceHeightM": None,
            "estCycleRangeS": [lo_s, hi_s],
            "ruleCitations": _citations(route),
            "summary": summary,
        })

    # 3. Low-ceiling / ramp traversal regimes from field zones, things, and optional field geometry
    seen_traversal: set[str] = set()
    for zone in (answers_doc.get("field") or {}).get("zones") or ():
        if str(zone.get("side") or "").upper() == "ROBOT":
            continue
        z_term = _term_text(zone.get("term"))
        z_lbl = _trace_label(zone)
        z_id = _trace_id_slug(zone)
        z_slug = _slug(z_term or z_id or z_lbl, "zone")
        if _is_non_traversal_fixture(f"{z_term} {z_id} {z_lbl}"):
            continue
        top_h = _si(zone.get("top"))
        if top_h is not None and top_h < 0.25:
            continue
        low_sz = None
        for sz in zone.get("sizes") or ():
            if str(sz.get("measure") or "").upper() in ("CLEARANCE", "HEIGHT"):
                val = sz.get("value") or {}
                h = _si(val.get("nominal")) or _si(val.get("most")) or _si(val.get("least"))
                if h is not None and 0.30 <= h <= 1.25:
                    low_sz = h
                    break
        clearance = top_h if (top_h is not None and 0.30 <= top_h <= 1.25) else low_sz
        is_trav = clearance is not None or bool(_TRAVERSAL_RE.search(f"{z_term} {z_id} {z_lbl}"))
        if is_trav and not _traversal_overlaps(z_slug, seen_traversal):
            seen_traversal.add(z_slug)
            disp = z_term or z_lbl or z_slug
            motions.append({
                "id": _unique_id(f"traverse-{z_slug}"),
                "kind": "traversal",
                "title": f"Traverse {disp}",
                "period": "match",
                "pieces": [],
                "targetKey": z_slug,
                "points": 0,
                "rpContribution": None,
                "windowNote": f"Clearance {round(clearance, 3)} m" if clearance is not None else "Obstacle / ramp traversal",
                "supplyCap": None,
                "clearanceHeightM": round(clearance, 3) if clearance is not None else None,
                "estCycleRangeS": [0.8, 2.2],
                "ruleCitations": _citations(zone),
                "summary": f"Field traversal regime '{disp}'" + (f" with {round(clearance, 3)} m vertical clearance." if clearance is not None else "."),
            })

    for th in (answers_doc.get("field") or {}).get("things") or ():
        t_kind = str(th.get("kind") or "").upper()
        t_term = _term_text(th.get("term"))
        t_id = _trace_id_slug(th)
        t_lbl = _trace_label(th)
        t_slug = _slug(t_term or t_id, "")
        if not t_slug or _is_non_traversal_fixture(f"{t_term} {t_id} {t_lbl}", t_kind):
            continue
        if _TRAVERSAL_RE.search(f"{t_term} {t_id}") and not _traversal_overlaps(t_slug, seen_traversal):
            seen_traversal.add(t_slug)
            disp = t_term or t_lbl or t_slug
            motions.append({
                "id": _unique_id(f"traverse-{t_slug}"),
                "kind": "traversal",
                "title": f"Traverse {disp}",
                "period": "match",
                "pieces": [],
                "targetKey": t_slug,
                "points": 0,
                "rpContribution": None,
                "windowNote": "Obstacle / ramp traversal",
                "supplyCap": None,
                "clearanceHeightM": None,
                "estCycleRangeS": [0.8, 2.2],
                "ruleCitations": _citations(th),
                "summary": f"Field traversal regime '{disp}'.",
            })

    if field is not None:
        for it in getattr(field, "items", ()):
            of_str = str(getattr(it, "of", ""))
            of_slug = _slug(of_str.replace("zone.", "").replace("thing.", ""), "")
            th_meta = field_things_by_slug.get(of_slug) or {}
            if not of_slug or _is_non_traversal_fixture(of_str, th_meta.get("kind", "")) or _traversal_overlaps(of_slug, seen_traversal):
                continue
            pieces_geom = getattr(it, "pieces", ()) or ()
            # Overhead under-clearance requires an elevated bottom Z (band[0] >= 0.30), never floor-mounted walls.
            overhead_clearances = [
                float(pc.band[0])
                for pc in pieces_geom
                if getattr(pc, "band", None) and len(pc.band) >= 2
                and 0.30 <= float(pc.band[0]) <= 1.25
                and float(pc.band[1]) > float(pc.band[0]) + 0.03
            ]
            if (of_str.startswith("zone.") and overhead_clearances) or _TRAVERSAL_RE.search(of_slug):
                seen_traversal.add(of_slug)
                clr = round(min(overhead_clearances), 3) if overhead_clearances else None
                motions.append({
                    "id": _unique_id(f"traverse-{of_slug}"),
                    "kind": "traversal",
                    "title": f"Traverse {th_meta.get('term') or of_slug}",
                    "period": "match",
                    "pieces": [],
                    "targetKey": of_slug,
                    "points": 0,
                    "rpContribution": None,
                    "windowNote": f"Clearance {clr} m" if clr is not None else "Geometry traversal regime",
                    "supplyCap": None,
                    "clearanceHeightM": clr,
                    "estCycleRangeS": [0.8, 2.2],
                    "ruleCitations": [of_str],
                    "summary": f"Geometry traversal regime '{of_str}'" + (f" with {clr} m vertical clearance." if clr is not None else "."),
                })

    return {
        "schema": SCHEMA,
        "season": resolved_season,
        "kernelRevision": kernel_revision,
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "clock": clock,
        "robotLimits": robot_limits,
        "pieces": pieces,
        "motions": motions,
    }


def _load_field_geometry(season: Any, field_dir: Path | None) -> Any:
    if field_dir is not None and field_dir.exists():
        try:
            from game_model.geometry import read_geometry
            return read_geometry(field_dir)
        except Exception:
            pass
    try:
        from game_model.geometry import season_geometry
        return season_geometry(season)
    except Exception:
        return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="kickoff-motions",
        description="Extract agent-frc/kickoff-motions-catalog@1 from native game_model answers and optional field geometry.",
    )
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--season", help="Installed season ID, 'example', or path to season file")
    src.add_argument("--snapshot", type=Path, help="Path to native game_model snapshot JSON file")
    parser.add_argument("--field-dir", type=Path, default=None, help="Optional field geometry directory")
    parser.add_argument("--kernel-revision", default=None, help="Optional kernel commit SHA to record in the catalog")
    parser.add_argument("--out", type=Path, default=None, help="Optional output JSON path")
    args = parser.parse_args(argv)

    try:
        from game_model.answers import answers
        from game_model.cli import INSTALLED, load

        if args.snapshot is not None:
            season = load(str(args.snapshot))
            season_id = args.snapshot.stem
        else:
            p = Path(args.season)
            season = load(args.season) if (args.season == "example" or p.exists()) else load(f"{INSTALLED}{args.season}")
            season_id = args.season

        answers_doc = answers(season)
        field = _load_field_geometry(season, args.field_dir)
        catalog = extract_motions_catalog(
            answers_doc,
            season_id=season_id,
            field=field,
            kernel_revision=args.kernel_revision,
        )
        encoded = json.dumps(catalog, indent=2) + "\n"
        if args.out is not None:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(encoded, encoding="utf-8", newline="\n")
            print(json.dumps({
                "outPath": str(args.out.resolve()),
                "schema": catalog["schema"],
                "season": catalog["season"],
                "motionCount": len(catalog["motions"]),
            }, indent=2))
        else:
            sys.stdout.write(encoded)
        return 0
    except Exception as exc:
        print(f"kickoff-motions: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
