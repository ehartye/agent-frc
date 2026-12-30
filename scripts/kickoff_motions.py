"""Deterministic Kickoff motions catalog extractor from native game_model answers and field geometry.

Reads ``game_model.answers(season)`` (and optional field geometry) to emit an
``agent-frc/kickoff-motions-catalog@1`` JSON catalog of scoring motions, feed/banking routes,
low-ceiling/ramp traversal regimes, and endgame climb levels with rule citations, points/RP,
windows, supply caps, and rough geometric cycle-time bounds.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import gzip
import heapq
import json
import math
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
    r"(?:^|[\s_-])(arch|trench|tunnel|under|ramp|bump|ridge|bridge|passage|choke)(?:$|[\s_-])",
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


def _supply_zones(answers_doc: dict[str, Any]) -> list[str]:
    """Return human-readable pickup/staging locations from native supply rows."""
    seen: list[str] = []
    for row in (answers_doc.get("supply") or {}).get("supplies") or ():
        for key in ("where", "at", "zone"):
            loc = _resolve_place_label(row.get(key), "")
            if loc and loc.upper() not in ("FIELD", "ROBOT", "ALLIANCE") and loc not in seen:
                seen.append(loc)
    return seen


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
        aw_term = _term_text(aw.get("term")) or _term_text((aw.get("achievement") or {}).get("term")) or "bonus RP"
        if not isinstance(thr, dict):
            continue
        at_least = _si(thr.get("at_least"))
        note = f"+{int(rp_val) if rp_val == int(rp_val) else rp_val} RP via {aw_term}" + (
            f" (threshold {int(at_least) if at_least == int(at_least) else at_least})" if at_least is not None else ""
        )
        for key in ("counts", "sums"):
            for item in thr.get(key) or ():
                if isinstance(item, dict):
                    t = _term_text(item.get("term")).lower()
                    if t:
                        out[t] = note
                    for r in _citations(item):
                        out[r] = note
    return out


def _strip_phase_qualifiers(text: str) -> tuple[str, str | None]:
    """Strip parenthetical auto/teleop qualifiers from a title, returning (clean_title, note)."""
    s = str(text or "").strip()
    notes: list[str] = []
    def _repl(m: re.Match[str]) -> str:
        inner = m.group(1).strip()
        if re.search(r"\b(auto|teleop|max|not\s+amplified|amplified)\b", inner, re.IGNORECASE):
            notes.append(inner)
            return ""
        return m.group(0)
    cleaned = re.sub(r"\s*\(([^)]+)\)", _repl, s).strip()
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip()
    return cleaned or s, ("; ".join(notes) if notes else None)


def _format_points_summary(pts_by_period: dict[str, list[int | float]]) -> tuple[int | float, str]:
    order = ("auto", "teleop", "endgame", "match")
    labels = {"auto": "Auto", "teleop": "Teleop", "endgame": "Endgame", "match": "Match"}
    parts: list[str] = []
    all_pts: list[int | float] = []
    for per in order:
        vals = sorted({v for v in pts_by_period.get(per, ())})
        if not vals:
            continue
        all_pts.extend(vals)
        if len(vals) == 1:
            v = vals[0]
            unit = "pt" if v == 1 else "pts"
            parts.append(f"{labels[per]}: {v} {unit}")
        else:
            parts.append(f"{labels[per]}: {vals[0]}–{vals[-1]} pts")
    peak = max(all_pts) if all_pts else 0
    return peak, " · ".join(parts) if parts else f"{peak} pts"


def _fmt_m_in(meters: float) -> str:
    return f"{meters:.3f} m ({meters / 0.0254:.1f} in)"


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
    supply_locs = _supply_zones(answers_doc)
    pieces_by_id = {p["id"]: p for p in pieces}
    clock_phases = list((answers_doc.get("clock") or {}).get("phases") or ())
    field_len = _field_length_m(answers_doc)
    target_heights = _target_heights_from_field(answers_doc, field)

    resolved_season = season_id or str((answers_doc.get("identity") or {}).get("season") or (answers_doc.get("season") or {}).get("game_name") or "custom-season")
    motions: list[dict[str, Any]] = []
    supply_context: list[dict[str, Any]] = []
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

    # 1. Scoring & Endgame motions from scoring.awards (merging Auto/Teleop & shift duplicates for the same physical robot action)
    scoring_awards = list((answers_doc.get("scoring") or {}).get("awards") or ())
    merged_award_index: dict[tuple[Any, ...], dict[str, Any]] = {}
    merged_pts_map: dict[str, dict[str, list[int | float]]] = {}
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
        clean_title, qual_note = _strip_phase_qualifiers(aw_term)
        aw_targets = [_resolve_place_label(t) for t in (aw.get("targets") or ())]
        aw_targets = [t for t in aw_targets if t]
        if aw_targets:
            target_key = _slug(aw_targets[0], "field-target")
            target_disp = aw_targets[0]
        else:
            inferred = ""
            inferred_disp = ""
            haystack = f"{aw_term} {ach_term}".lower()
            for term_txt, t_slug in named_field_things:
                if re.search(rf"(?:^|\W){re.escape(term_txt.lower())}(?:$|\W)", haystack):
                    inferred = t_slug
                    inferred_disp = term_txt
                    break
            target_key = inferred or _trace_id_slug(aw) or _slug(ach_term, "target")
            target_disp = inferred_disp or target_key.upper()
        period = _period_label(list(aw.get("periods") or ()), clock_phases)

        states = ach.get("states") or ()
        window_parts: list[str] = []
        if qual_note:
            window_parts.append(qual_note)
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
            eff_period = "auto" if period == "auto" else "endgame"
            default_win = "During auto phase" if eff_period == "auto" else (f"Final {clock['endgameWindowS']}s window" if clock["endgameWindowS"] else None)
            eff_win = window_note or default_win
            merge_key = ("endgame", _slug(clean_title, target_key))
            if merge_key in merged_award_index:
                existing = merged_award_index[merge_key]
                merged_pts_map[existing["id"]].setdefault(eff_period, []).append(pts_num)
                if eff_period not in existing["period"]:
                    existing["period"] = "auto+endgame"
                for c in cites:
                    if c not in existing["ruleCitations"]:
                        existing["ruleCitations"].append(c)
                if eff_win and eff_win not in str(existing.get("windowNote") or ""):
                    existing["windowNote"] = f"{existing['windowNote']}; {eff_win}" if existing.get("windowNote") else eff_win
                if rp_note and not existing.get("rpContribution"):
                    existing["rpContribution"] = rp_note
                continue
            est_cycle = [3.0, 12.0] if any(tok in ach_term.lower() for tok in ("high", "top", "deep", "3", "level-3")) else [2.0, 8.0]
            mid = _unique_id(f"endgame-{clean_title}")
            merged_pts_map[mid] = {eff_period: [pts_num]}
            entry = {
                "id": mid,
                "kind": "endgame",
                "title": clean_title,
                "period": eff_period,
                "pieces": [],
                "targetKey": target_key,
                "targetDisplay": target_disp,
                "points": pts_num,
                "rpContribution": rp_note,
                "windowNote": eff_win,
                "supplyCap": None,
                "clearanceHeightM": target_heights.get(target_key),
                "estCycleRangeS": est_cycle,
                "ruleCitations": cites,
                "summary": f"Endgame robot task '{clean_title}' worth {pts_num} pts" + (f" ({rp_note})" if rp_note else "") + ".",
            }
            merged_award_index[merge_key] = entry
            motions.append(entry)
        elif aw_pieces:
            scored_targets.add(target_key)
            merge_key = ("scoring", tuple(aw_pieces), target_key)
            if merge_key in merged_award_index:
                existing = merged_award_index[merge_key]
                merged_pts_map[existing["id"]].setdefault(period, []).append(pts_num)
                if existing["period"] != period and existing["period"] != "auto+teleop":
                    existing["period"] = "auto+teleop"
                for c in cites:
                    if c not in existing["ruleCitations"]:
                        existing["ruleCitations"].append(c)
                if window_note and window_note not in str(existing.get("windowNote") or ""):
                    existing["windowNote"] = f"{existing['windowNote']}; {window_note}" if existing.get("windowNote") else window_note
                if rp_note and not existing.get("rpContribution"):
                    existing["rpContribution"] = rp_note
                continue
            cap = sum(caps.get(p, 0) for p in aw_pieces) or caps.get("*") or None
            h_m = target_heights.get(target_key)
            travel_lo = max(1.5, round(field_len * 0.22 / 4.2, 1))
            travel_hi = max(travel_lo + 1.5, round(field_len * 0.55 / 3.0 + (0.8 if (h_m or 0) > 1.0 else 0.3), 1))
            mid = _unique_id(f"score-{clean_title}")
            merged_pts_map[mid] = {period: [pts_num]}
            entry = {
                "id": mid,
                "kind": "scoring",
                "title": clean_title,
                "period": period,
                "pieces": aw_pieces,
                "targetKey": target_key,
                "targetDisplay": target_disp,
                "points": pts_num,
                "rpContribution": rp_note,
                "windowNote": window_note,
                "supplyCap": cap,
                "clearanceHeightM": h_m,
                "estCycleRangeS": [travel_lo, travel_hi],
                "ruleCitations": cites,
                "summary": f"Score {', '.join(aw_pieces)} into {target_disp} for {pts_num} pts.",
            }
            merged_award_index[merge_key] = entry
            motions.append(entry)

    # 2. Supply routes: keep ROBOT banking/feeding routes in motions[]; move Human/Field supply routes to supplyContext[]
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
        r_label = _trace_label(route)
        if "ROBOT" not in actor_term.upper():
            actor_kind = "Human Player" if ("HUMAN" in actor_term.upper() or (not actor_term and to_t.upper() == "FIELD")) else "Field Recirculation"
            supply_context.append({
                "id": _slug(f"supply-{from_t}-{to_t}-{idx}", f"supply-{idx}"),
                "actor": actor_kind,
                "title": f"{actor_kind}: {from_t} -> {to_t}",
                "fromLocation": from_t,
                "toLocation": to_t,
                "summary": r_label or f"Moves {', '.join(r_pieces) or 'pieces'} from {from_t} to {to_t}.",
                "ruleCitations": _citations(route),
            })
            continue
        takes_s = _si(route.get("takes"))
        lo_s = round(max(1.0, takes_s * 0.8), 1) if takes_s else 2.5
        hi_s = round(max(lo_s + 1.0, takes_s * 1.4), 1) if takes_s else 6.5
        cap = sum(caps.get(p, 0) for p in r_pieces) or caps.get("*") or None
        period = _period_label(list(route.get("during") or ()), clock_phases)
        piece_names = ", ".join((pieces_by_id.get(p, {}).get("term") or p.upper()) for p in r_pieces) or "game pieces"
        motions.append({
            "id": _unique_id(f"feed-{from_t}-{to_t}"),
            "kind": "feed_route",
            "title": f"Robot banking / transfer: {from_t} -> {to_t}",
            "period": period,
            "pieces": r_pieces,
            "targetKey": _slug(to_t, "route-target"),
            "points": 0,
            "pointsSummary": "0 direct pts (banks supply)",
            "rpContribution": None,
            "windowNote": r_label or "Useful during closed scoring windows or congested lanes",
            "supplyCap": cap,
            "clearanceHeightM": None,
            "estCycleRangeS": [lo_s, hi_s],
            "fromLocation": from_t,
            "toLocation": to_t,
            "ruleCitations": _citations(route),
            "summary": f"Transfer {piece_names} from {from_t} to {to_t}" + (f" ({r_label})." if r_label else "."),
            "plainDescription": (
                f"Pick up {piece_names} from {from_t} and push or dump them into {to_t}"
                + (f" ({r_label})" if r_label else "")
                + ". Earns 0 direct points on deposit, but lets an alliance stockpile pieces during closed scoring windows or hand off to a partner."
            ),
            "designQuestion": "Does banking pieces during closed or congested windows outperform holding extra pieces onboard?",
        })

    # 3. Driveline traversal regimes (strictly matching _TRAVERSAL_RE so elevated scoring/climb zones never leak in)
    seen_traversal: set[str] = set()
    in_play_h = robot_limits.get("inPlayHeightM") or robot_limits.get("startHeightM") or 0.762
    for zone in (answers_doc.get("field") or {}).get("zones") or ():
        if str(zone.get("side") or "").upper() == "ROBOT":
            continue
        z_term = _term_text(zone.get("term"))
        z_lbl = _trace_label(zone)
        z_id = _trace_id_slug(zone)
        z_slug = _slug(z_term or z_id or z_lbl, "zone")
        if _is_non_traversal_fixture(f"{z_term} {z_id} {z_lbl}"):
            continue
        if not _TRAVERSAL_RE.search(f"{z_term} {z_id} {z_lbl}"):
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
        if not _traversal_overlaps(z_slug, seen_traversal):
            seen_traversal.add(z_slug)
            disp = z_term or z_lbl or z_slug
            clr_r = round(clearance, 3) if clearance is not None else None
            motions.append({
                "id": _unique_id(f"traverse-{z_slug}"),
                "kind": "traversal",
                "title": f"Route regime: {disp}",
                "period": "match",
                "pieces": [],
                "targetKey": z_slug,
                "points": 0,
                "pointsSummary": "Route / envelope choice",
                "rpContribution": None,
                "windowNote": f"Ceiling clearance {_fmt_m_in(clr_r)}" if clr_r is not None else "Obstacle / ramp crossing",
                "supplyCap": None,
                "clearanceHeightM": clr_r,
                "estCycleRangeS": [0.8, 2.2],
                "fromLocation": "Alliance Zone <-> Midfield",
                "toLocation": f"{disp}" + (f" ({_fmt_m_in(clr_r)} max height)" if clr_r is not None else ""),
                "ruleCitations": _citations(zone),
                "summary": f"Field traversal regime '{disp}'" + (f" with {_fmt_m_in(clr_r)} vertical clearance." if clr_r is not None else "."),
                "plainDescription": (
                    f"Drive flat underneath {disp} to move between collection and scoring zones. "
                    f"The overhead ceiling is {_fmt_m_in(clr_r)} — {_fmt_m_in(max(0.0, in_play_h - clr_r))} lower than the {_fmt_m_in(in_play_h)} robot height limit, "
                    "which trades hopper and mechanism height for a fast, flat shortcut."
                    if clr_r is not None and clr_r < in_play_h
                    else f"Cross {disp} between field zones without an overhead height cap (full {_fmt_m_in(in_play_h)} robot height allowed)."
                ),
                "designQuestion": "Does the cycle-time shortcut of a low-ceiling corridor beat the larger storage volume of a full-height ramp-crossing robot?",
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
                "title": f"Route regime: Drive over {disp}",
                "period": "match",
                "pieces": [],
                "targetKey": t_slug,
                "points": 0,
                "pointsSummary": "Route / envelope choice",
                "rpContribution": None,
                "windowNote": f"No overhead ceiling (full {_fmt_m_in(in_play_h)} height allowed)",
                "supplyCap": None,
                "clearanceHeightM": None,
                "estCycleRangeS": [0.8, 2.2],
                "fromLocation": "Alliance Zone <-> Midfield",
                "toLocation": f"Over {disp} ramp",
                "ruleCitations": _citations(th),
                "summary": f"Field traversal regime over '{disp}'.",
                "plainDescription": (
                    f"Drive over the {disp} barrier to move between collection and scoring zones. "
                    f"Unlike a low-ceiling shortcut, this route lets your robot use the full {_fmt_m_in(in_play_h)} height limit for a taller bulk hopper or launcher, "
                    "at the cost of slower ramp crossing and tighter ground-clearance/bumper geometry."
                ),
                "designQuestion": "Does carrying a larger full-height hopper over the barrier outscore a faster low-profile robot using the flat shortcut?",
            })

    if field is not None:
        for it in getattr(field, "items", ()):
            of_str = str(getattr(it, "of", ""))
            of_slug = _slug(of_str.replace("zone.", "").replace("thing.", ""), "")
            th_meta = field_things_by_slug.get(of_slug) or {}
            if not of_slug or _is_non_traversal_fixture(of_str, th_meta.get("kind", "")) or _traversal_overlaps(of_slug, seen_traversal):
                continue
            if not _TRAVERSAL_RE.search(of_slug):
                continue
            pieces_geom = getattr(it, "pieces", ()) or ()
            overhead_clearances = [
                float(pc.band[0])
                for pc in pieces_geom
                if getattr(pc, "band", None) and len(pc.band) >= 2
                and 0.30 <= float(pc.band[0]) <= 1.25
                and float(pc.band[1]) > float(pc.band[0]) + 0.03
            ]
            seen_traversal.add(of_slug)
            clr = round(min(overhead_clearances), 3) if overhead_clearances else None
            disp = th_meta.get("term") or of_slug
            motions.append({
                "id": _unique_id(f"traverse-{of_slug}"),
                "kind": "traversal",
                "title": f"Route regime: {disp}",
                "period": "match",
                "pieces": [],
                "targetKey": of_slug,
                "points": 0,
                "pointsSummary": "Route / envelope choice",
                "rpContribution": None,
                "windowNote": f"Ceiling clearance {_fmt_m_in(clr)}" if clr is not None else "Obstacle / ramp crossing",
                "supplyCap": None,
                "clearanceHeightM": clr,
                "estCycleRangeS": [0.8, 2.2],
                "fromLocation": "Alliance Zone <-> Midfield",
                "toLocation": disp,
                "ruleCitations": [of_str],
                "summary": f"Geometry traversal regime '{of_str}'" + (f" with {_fmt_m_in(clr)} vertical clearance." if clr is not None else "."),
                "plainDescription": (
                    f"Drive through {disp} ({_fmt_m_in(clr)} overhead clearance) when moving across the field."
                    if clr is not None
                    else f"Cross {disp} when moving between collection and scoring zones."
                ),
                "designQuestion": "Does this route regime improve cycle time enough to justify its envelope or drivetrain trade-off?",
            })

    # Finalize merged scoring & endgame entries with plain-language descriptions and period point summaries.
    pickup_str = ", ".join(supply_locs[:3]) if supply_locs else "field staging & feed zones"
    for m in motions:
        mid = m["id"]
        if mid not in merged_pts_map:
            continue
        peak_pts, pts_summary = _format_points_summary(merged_pts_map[mid])
        m["points"] = peak_pts
        m["pointsSummary"] = pts_summary
        target_disp = m.pop("targetDisplay", m["targetKey"].upper())
        if m["kind"] == "scoring":
            p_desc_parts = []
            for pid in m.get("pieces") or ():
                pm = pieces_by_id.get(pid) or {}
                sz = f" ({pm['narrowMm']:.0f} mm {str(pm.get('shape') or 'piece').lower()})" if pm.get("narrowMm") else ""
                p_desc_parts.append(f"{pm.get('term') or pid.upper()}{sz}")
            p_desc = ", ".join(p_desc_parts) or "game pieces"
            m["fromLocation"] = pickup_str
            m["toLocation"] = target_disp
            m["summary"] = f"Score {p_desc} into {target_disp} ({pts_summary})."
            rp_tail = f" Counts toward {m['rpContribution']}." if m.get("rpContribution") else ""
            win_tail = f" Timing note: {m['windowNote']}." if m.get("windowNote") else ""
            m["plainDescription"] = (
                f"Pick up {p_desc} from {pickup_str}, drive into scoring range of {target_disp}, and deliver pieces to score ({pts_summary})."
                f"{win_tail}{rp_tail}"
            )
            m["designQuestion"] = "Where do intake speed, storage capacity, and unload rate hit diminishing returns once travel and active-window timing dominate?"
        elif m["kind"] == "endgame":
            m["fromLocation"] = "Field play -> Climb approach"
            m["toLocation"] = f"{target_disp} ({m['title']})"
            rp_tail = f" Contributes toward {m['rpContribution']}." if m.get("rpContribution") else ""
            win_tail = f" Window: {m['windowNote']}." if m.get("windowNote") else ""
            m["summary"] = f"{m['title']} ({pts_summary})."
            m["plainDescription"] = (
                f"Break off from piece cycling, align on {target_disp}, and complete '{m['title']}' ({pts_summary})."
                f"{win_tail}{rp_tail}"
            )
            m["designQuestion"] = "How many seconds of piece scoring can we trade for this climb, and how much mass and height budget does the mechanism take?"

    field_sketch, motions = _build_field_sketch_and_rough_cuts(
        answers_doc=answers_doc,
        field=field,
        motions=motions,
        pieces=pieces,
        pieces_by_id=pieces_by_id,
        field_things_by_slug=field_things_by_slug,
        robot_limits=robot_limits,
        field_len=field_len,
    )

    return {
        "schema": SCHEMA,
        "season": resolved_season,
        "kernelRevision": kernel_revision,
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "clock": clock,
        "robotLimits": robot_limits,
        "pieces": pieces,
        "supplyContext": supply_context,
        "fieldSketch": field_sketch,
        "motions": motions,
    }


_SKETCH_SKIP_TOKENS = (
    "apriltag", "tape", "driver-station", "outlet", "ethernet", "e-stop", "a-stop",
    "sensor", "emitter", "reflector", "carpet", "outside-field", "bumper-zone",
    "above-", "arena-control", "guardrail", "gate", "field-space", "starting-line",
    "center-line", "divider", "window", "shelf", "sponsor", "media-area", "queue-area",
    "technician-area", "perimeter", "net",
)


_RAMP_EXCLUDE_TOKENS = ("wall", "guardrail", "corral", "subwoofer")


def _finite_xy(pts: list[tuple[float, float]]) -> list[list[float]]:
    out: list[list[float]] = []
    for p in pts:
        if len(p) >= 2 and math.isfinite(float(p[0])) and math.isfinite(float(p[1])):
            out.append([round(float(p[0]), 2), round(float(p[1]), 2)])
    return out


def _point_in_poly(x: float, y: float, poly: list[tuple[float, float]]) -> bool:
    n = len(poly)
    if n < 3:
        return False
    inside = False
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def _dist_to_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx, dy = bx - ax, by - ay
    seg_sq = dx * dx + dy * dy
    if seg_sq < 1e-12:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / seg_sq))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def _dist_to_poly(x: float, y: float, poly: list[tuple[float, float]]) -> float:
    if len(poly) < 3:
        return float("inf")
    if _point_in_poly(x, y, poly):
        return 0.0
    best = float("inf")
    n = len(poly)
    for i in range(n):
        ax, ay = poly[i]
        bx, by = poly[(i + 1) % n]
        d = _dist_to_segment(x, y, ax, ay, bx, by)
        if d < best:
            best = d
    return best


def _poly_aabb(poly: list[tuple[float, float]]) -> tuple[float, float, float, float]:
    xs = [p[0] for p in poly]
    ys = [p[1] for p in poly]
    return (min(xs), max(xs), min(ys), max(ys))


def _polyline_len_3d(pts: list[list[float]]) -> float:
    tot = 0.0
    for i in range(len(pts) - 1):
        dx = float(pts[i + 1][0]) - float(pts[i][0])
        dy = float(pts[i + 1][1]) - float(pts[i][1])
        dz = (float(pts[i + 1][2]) if len(pts[i + 1]) >= 3 else 0.0) - (float(pts[i][2]) if len(pts[i]) >= 3 else 0.0)
        tot += math.sqrt(dx * dx + dy * dy + dz * dz)
    return tot


class _FieldNavigator:
    """Pure-Python 2D+Z occupancy grid & A* pathfinder over native field geometry."""

    def __init__(
        self,
        field: Any,
        *,
        field_len: float = 16.5,
        field_things_by_slug: dict[str, dict[str, str]] | None = None,
    ) -> None:
        self.half_x = round(max(4.0, field_len / 2.0), 2)
        self.step = 0.20
        self.field_things_by_slug = field_things_by_slug or {}
        self.has_geometry = False
        self.playable_polys: list[list[tuple[float, float]]] = []
        self.ramps: list[tuple[tuple[float, float, float, float], list[tuple[float, float]], float, str, str]] = []
        self.solids: list[tuple[tuple[float, float, float, float], list[tuple[float, float]], float, float, str]] = []
        self._grid_cache: dict[tuple[float, bool, float], tuple[list[bool], int, int, float, float]] = {}

        field_space_polys: list[list[tuple[float, float]]] = []
        bumper_zone_polys: list[list[tuple[float, float]]] = []
        wall_boxes: list[tuple[float, float, float, float]] = []
        rail_boxes: list[tuple[float, float, float, float]] = []

        if field is not None:
            for it in getattr(field, "items", ()):
                of_str = str(getattr(it, "of", ""))
                slug = _slug(of_str.replace("thing.", "").replace("zone.", ""), "")
                if not slug:
                    continue
                it_pieces = getattr(it, "pieces", ()) or ()
                it_outline = getattr(it, "outline", ()) or ()
                it_at = getattr(it, "at", ()) or ()

                item_polys_bands: list[tuple[list[tuple[float, float]], float, float, bool]] = []
                if it_pieces:
                    for pc in it_pieces:
                        plan = [
                            (float(pt[0]), float(pt[1]))
                            for pt in (getattr(pc, "plan", ()) or ())
                            if len(pt) >= 2 and math.isfinite(float(pt[0])) and math.isfinite(float(pt[1]))
                        ]
                        b = getattr(pc, "band", None)
                        z0 = float(b[0]) if (b and len(b) >= 1 and math.isfinite(float(b[0]))) else 0.0
                        z1 = float(b[1]) if (b and len(b) >= 2 and math.isfinite(float(b[1]))) else z0
                        if len(plan) >= 3:
                            self.has_geometry = True
                            item_polys_bands.append((plan, z0, z1, bool(getattr(pc, "traversable", False))))
                elif it_outline:
                    plan = [
                        (float(pt[0]), float(pt[1]))
                        for pt in it_outline
                        if len(pt) >= 2 and math.isfinite(float(pt[0])) and math.isfinite(float(pt[1]))
                    ]
                    zs = [float(pt[2]) for pt in it_outline if len(pt) >= 3 and pt[2] is not None and math.isfinite(float(pt[2]))]
                    z0 = min(zs) if zs else 0.0
                    z1 = max(zs) if zs else z0
                    if len(plan) >= 3:
                        self.has_geometry = True
                        item_polys_bands.append((plan, z0, z1, False))
                elif it_at and len(it_at) >= 2 and math.isfinite(float(it_at[0])) and math.isfinite(float(it_at[1])):
                    self.has_geometry = True

                # Playable floor polygons (NEVER union thing.carpet!)
                if of_str == "zone.field-space" or (of_str.startswith("zone.") and slug == "field-space"):
                    for poly, _z0, _z1, _tr in item_polys_bands:
                        field_space_polys.append(poly)
                elif of_str == "zone.bumper-zone" or (of_str.startswith("zone.") and slug == "bumper-zone"):
                    for poly, _z0, _z1, _tr in item_polys_bands:
                        bumper_zone_polys.append(poly)

                if of_str.startswith("thing.") and slug != "carpet":
                    it_trav = bool(getattr(it, "traversable", False))
                    disp = (self.field_things_by_slug.get(slug) or {}).get("term") or slug.replace("-", " ").title()
                    for poly, z0, z1, pc_trav in item_polys_bands:
                        aabb = _poly_aabb(poly)
                        if "alliance-wall" in slug:
                            wall_boxes.append(aabb)
                        elif "guardrail" in slug:
                            rail_boxes.append(aabb)
                        if z1 <= 0.065:
                            continue
                        is_excluded_ramp = any(tok in slug for tok in _RAMP_EXCLUDE_TOKENS)
                        if (
                            z0 <= 0.05
                            and 0.065 < z1 <= 0.22
                            and not is_excluded_ramp
                            and (it_trav or pc_trav or bool(_TRAVERSAL_RE.search(slug)))
                        ):
                            self.ramps.append((aabb, poly, z1, slug, disp))
                        else:
                            self.solids.append((aabb, poly, z0, z1, slug))

        # Resolve playable bounds in strict priority order:
        # 1. zone.field-space  2. zone.bumper-zone  3. interior of alliance-wall/guardrail  4. fallback
        chosen_polys = field_space_polys or bumper_zone_polys
        if chosen_polys:
            all_xs = [p[0] for poly in chosen_polys for p in poly]
            all_ys = [p[1] for poly in chosen_polys for p in poly]
            x_min, x_max = min(all_xs), max(all_xs)
            y_min, y_max = min(all_ys), max(all_ys)
            self.playable_polys = chosen_polys
        elif wall_boxes or rail_boxes:
            neg_x = [b[1] for b in wall_boxes if (b[0] + b[1]) * 0.5 < -1.0]
            pos_x = [b[0] for b in wall_boxes if (b[0] + b[1]) * 0.5 > 1.0]
            neg_y = [b[3] for b in rail_boxes if (b[2] + b[3]) * 0.5 < -1.0]
            pos_y = [b[2] for b in rail_boxes if (b[2] + b[3]) * 0.5 > 1.0]
            x_min = max(neg_x) if neg_x else -self.half_x
            x_max = min(pos_x) if pos_x else self.half_x
            y_min = max(neg_y) if neg_y else -4.03
            y_max = min(pos_y) if pos_y else 4.03
            if x_max <= x_min + 2.0:
                x_min, x_max = -self.half_x, self.half_x
            if y_max <= y_min + 2.0:
                y_min, y_max = -4.03, 4.03
            self.playable_polys = [[(x_min, y_min), (x_max, y_min), (x_max, y_max), (x_min, y_max)]]
        else:
            x_min, x_max, y_min, y_max = -self.half_x, self.half_x, -4.03, 4.03
            self.playable_polys = [[(x_min, y_min), (x_max, y_min), (x_max, y_max), (x_min, y_max)]]

        self.x_min = round(x_min, 3)
        self.x_max = round(x_max, 3)
        self.y_min = round(y_min, 3)
        self.y_max = round(y_max, 3)
        self.bounds = {
            "xMin": round(x_min, 2),
            "xMax": round(x_max, 2),
            "yMin": round(y_min, 2),
            "yMax": round(y_max, 2),
        }

    def is_inside_playable(self, x: float, y: float, margin: float = 0.0) -> bool:
        if x < self.x_min + margin or x > self.x_max - margin or y < self.y_min + margin or y > self.y_max - margin:
            return False
        if not any(_point_in_poly(x, y, poly) for poly in self.playable_polys):
            return False
        if margin > 0.0 and len(self.playable_polys) > 0:
            # Verify 8 compass points at radius=margin stay inside the union of playable polygons.
            d = margin * 0.70710678
            for dx, dy in (
                (margin, 0.0), (-margin, 0.0), (0.0, margin), (0.0, -margin),
                (d, d), (d, -d), (-d, d), (-d, -d),
            ):
                if not any(_point_in_poly(x + dx, y + dy, poly) for poly in self.playable_polys):
                    return False
        return True

    def is_free(
        self,
        x: float,
        y: float,
        bot_h: float = 0.50,
        allow_ramps: bool = False,
        clearance_r: float = 0.43,
    ) -> bool:
        if not self.is_inside_playable(x, y, margin=clearance_r):
            return False
        h_thresh = bot_h + 0.03
        for aabb, poly, z0, _z1, _slug in self.solids:
            if z0 < h_thresh:
                if x < aabb[0] - clearance_r or x > aabb[1] + clearance_r or y < aabb[2] - clearance_r or y > aabb[3] + clearance_r:
                    continue
                if _dist_to_poly(x, y, poly) < clearance_r:
                    return False
        if not allow_ramps:
            for aabb, poly, _z1, _slug, _disp in self.ramps:
                if x < aabb[0] - clearance_r or x > aabb[1] + clearance_r or y < aabb[2] - clearance_r or y > aabb[3] + clearance_r:
                    continue
                if _dist_to_poly(x, y, poly) < clearance_r:
                    return False
        return True

    def ramp_z_at(self, x: float, y: float) -> float:
        best_z = 0.0
        taper = 0.16
        for aabb, poly, z1, _slug, _disp in self.ramps:
            if x < aabb[0] - taper or x > aabb[1] + taper or y < aabb[2] - taper or y > aabb[3] + taper:
                continue
            d = _dist_to_poly(x, y, poly)
            if d == 0.0:
                if z1 > best_z:
                    best_z = z1
            elif d < taper:
                z_val = z1 * (1.0 - d / taper)
                if z_val > best_z:
                    best_z = z_val
        return round(best_z, 3)

    def ramps_crossed(self, pts: list[list[float]]) -> list[tuple[str, str]]:
        seen: list[tuple[str, str]] = []
        seen_slugs: set[str] = set()
        for p in pts:
            x, y = float(p[0]), float(p[1])
            for aabb, poly, _z1, slug, disp in self.ramps:
                if slug in seen_slugs:
                    continue
                if aabb[0] - 0.15 <= x <= aabb[1] + 0.15 and aabb[2] - 0.15 <= y <= aabb[3] + 0.15:
                    if _dist_to_poly(x, y, poly) <= 0.15:
                        seen_slugs.add(slug)
                        seen.append((slug, disp))
        return seen

    def corridors_under(self, pts: list[list[float]], bot_h: float) -> list[tuple[float, str, str]]:
        hits: dict[str, tuple[float, str, str]] = {}
        min_z0 = bot_h + 0.03
        for p in pts:
            x, y = float(p[0]), float(p[1])
            for aabb, poly, z0, z1, slug in self.solids:
                if not (min_z0 <= z0 <= 1.25 and z1 > z0 + 0.02):
                    continue
                if x < aabb[0] - 0.45 or x > aabb[1] + 0.45 or y < aabb[2] - 0.45 or y > aabb[3] + 0.45:
                    continue
                if _dist_to_poly(x, y, poly) <= 0.45:
                    disp = (self.field_things_by_slug.get(slug) or {}).get("term") or slug.replace("-", " ").title()
                    prev = hits.get(slug)
                    if prev is None or z0 < prev[0]:
                        hits[slug] = (round(z0, 3), slug, disp)
        return sorted(hits.values(), key=lambda item: item[0])

    def min_corridor_ceiling(self, answers_doc: dict[str, Any]) -> float:
        ceilings: list[float] = []
        for _aabb, _poly, z0, z1, _slug in self.solids:
            if 0.30 <= z0 <= 1.25 and z1 > z0 + 0.02:
                ceilings.append(z0)
        for zone in (answers_doc.get("field") or {}).get("zones") or ():
            top_h = _si(zone.get("top"))
            if top_h is not None and 0.30 <= top_h <= 1.25:
                z_txt = f"{_term_text(zone.get('term'))} {_trace_id_slug(zone)} {_trace_label(zone)}"
                if _TRAVERSAL_RE.search(z_txt) and not _is_non_traversal_fixture(z_txt):
                    ceilings.append(top_h)
        return round(min(ceilings), 3) if ceilings else 0.56

    def _get_grid(self, bot_h: float, allow_ramps: bool, clearance_r: float) -> tuple[list[bool], int, int, float, float]:
        key = (round(bot_h, 3), bool(allow_ramps), round(clearance_r, 3))
        cached = self._grid_cache.get(key)
        if cached is not None:
            return cached
        step = self.step
        nx = max(1, int(math.ceil((self.x_max - self.x_min) / step)))
        ny = max(1, int(math.ceil((self.y_max - self.y_min) / step)))
        x0 = self.x_min + step * 0.5
        y0 = self.y_min + step * 0.5
        free = [False] * (nx * ny)
        for iy in range(ny):
            wy = y0 + iy * step
            row_off = iy * nx
            for ix in range(nx):
                wx = x0 + ix * step
                if self.is_free(wx, wy, bot_h=bot_h, allow_ramps=allow_ramps, clearance_r=clearance_r):
                    free[row_off + ix] = True
        res = (free, nx, ny, x0, y0)
        self._grid_cache[key] = res
        return res

    def _segment_free(
        self,
        p0: tuple[float, float],
        p1: tuple[float, float],
        bot_h: float,
        allow_ramps: bool,
        clearance_r: float,
    ) -> bool:
        d = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
        steps = max(2, int(math.ceil(d / 0.10)))
        for k in range(1, steps):
            t = k / float(steps)
            if not self.is_free(
                p0[0] + (p1[0] - p0[0]) * t,
                p0[1] + (p1[1] - p0[1]) * t,
                bot_h=bot_h,
                allow_ramps=allow_ramps,
                clearance_r=clearance_r,
            ):
                return False
        return True

    def snap_free(
        self,
        tx: float,
        ty: float,
        min_d: float = 0.0,
        max_d: float = 2.2,
        prefer_xy: tuple[float, float] | None = None,
        *,
        bot_h: float = 0.50,
        allow_ramps: bool = False,
        clearance_r: float = 0.43,
    ) -> list[float]:
        for cr in (clearance_r, 0.36) if clearance_r > 0.36 else (clearance_r,):
            if min_d <= 0.0 and self.is_free(tx, ty, bot_h=bot_h, allow_ramps=allow_ramps, clearance_r=cr):
                return [round(tx, 2), round(ty, 2)]
            best_pt: tuple[float, float] | None = None
            best_score = float("inf")
            r_start = max(min_d, 0.15)
            n_rings = max(1, int(math.ceil((max_d - r_start) / 0.18)) + 1)
            for ri in range(n_rings):
                rad = min(max_d, r_start + ri * 0.18)
                for ai in range(24):
                    ang = ai * (2.0 * math.pi / 24.0)
                    cx = tx + math.cos(ang) * rad
                    cy = ty + math.sin(ang) * rad
                    if not self.is_free(cx, cy, bot_h=bot_h, allow_ramps=allow_ramps, clearance_r=cr):
                        continue
                    score = rad + (0.35 * math.hypot(cx - prefer_xy[0], cy - prefer_xy[1]) if prefer_xy else 0.0)
                    if score < best_score:
                        best_score = score
                        best_pt = (cx, cy)
            if best_pt is not None:
                return [round(best_pt[0], 2), round(best_pt[1], 2)]
        margin = 0.45
        return [
            round(max(self.x_min + margin, min(self.x_max - margin, tx)), 2),
            round(max(self.y_min + margin, min(self.y_max - margin, ty)), 2),
        ]

    def _route_once(
        self,
        start_xy: tuple[float, float],
        goal_xy: tuple[float, float],
        *,
        bot_h: float,
        allow_ramps: bool,
        lateral_bias_y: float,
        clearance_r: float,
    ) -> list[list[float]]:
        free, nx, ny, x0, y0 = self._get_grid(bot_h, allow_ramps, clearance_r)
        step = self.step

        def _nearest_free_cell(wx: float, wy: float) -> tuple[int, int] | None:
            ix0 = max(0, min(nx - 1, int(round((wx - x0) / step))))
            iy0 = max(0, min(ny - 1, int(round((wy - y0) / step))))
            if free[iy0 * nx + ix0]:
                return (ix0, iy0)
            best: tuple[int, int] | None = None
            best_d = float("inf")
            for rad in range(1, 5):
                for dy in range(-rad, rad + 1):
                    iy = iy0 + dy
                    if iy < 0 or iy >= ny:
                        continue
                    for dx in range(-rad, rad + 1):
                        ix = ix0 + dx
                        if ix < 0 or ix >= nx or not free[iy * nx + ix]:
                            continue
                        d = math.hypot((x0 + ix * step) - wx, (y0 + iy * step) - wy)
                        if d < best_d:
                            best_d = d
                            best = (ix, iy)
                if best is not None:
                    return best
            return None

        sc = _nearest_free_cell(start_xy[0], start_xy[1])
        gc = _nearest_free_cell(goal_xy[0], goal_xy[1])
        if sc is None or gc is None:
            return []

        s_idx = sc[1] * nx + sc[0]
        g_idx = gc[1] * nx + gc[0]
        total_cells = nx * ny
        g_score = [float("inf")] * total_cells
        parent = [-1] * total_cells
        g_score[s_idx] = 0.0
        mid_y = (start_xy[1] + goal_xy[1]) * 0.5 + lateral_bias_y
        use_bias = abs(lateral_bias_y) > 0.01

        gx_w = x0 + gc[0] * step
        gy_w = y0 + gc[1] * step
        open_heap: list[tuple[float, int]] = [(math.hypot(gx_w - (x0 + sc[0] * step), gy_w - (y0 + sc[1] * step)), s_idx)]
        closed = bytearray(total_cells)
        diag_cost = step * 1.41421356
        neighbors = (
            (1, 0, step), (-1, 0, step), (0, 1, step), (0, -1, step),
            (1, 1, diag_cost), (1, -1, diag_cost), (-1, 1, diag_cost), (-1, -1, diag_cost),
        )

        found = False
        while open_heap:
            _f, cur = heapq.heappop(open_heap)
            if cur == g_idx:
                found = True
                break
            if closed[cur]:
                continue
            closed[cur] = 1
            cx, cy = cur % nx, cur // nx
            cur_g = g_score[cur]
            for dx, dy, move_c in neighbors:
                nx_i, ny_i = cx + dx, cy + dy
                if nx_i < 0 or nx_i >= nx or ny_i < 0 or ny_i >= ny:
                    continue
                n_idx = ny_i * nx + nx_i
                if closed[n_idx] or not free[n_idx]:
                    continue
                if dx != 0 and dy != 0:
                    if not (free[cy * nx + nx_i] and free[ny_i * nx + cx]):
                        continue
                bias_pen = (0.045 * step * min(2.0, abs((y0 + ny_i * step) - mid_y))) if use_bias else 0.0
                ng = cur_g + move_c + bias_pen
                if ng < g_score[n_idx]:
                    g_score[n_idx] = ng
                    parent[n_idx] = cur
                    h = math.hypot(gx_w - (x0 + nx_i * step), gy_w - (y0 + ny_i * step))
                    heapq.heappush(open_heap, (ng + h, n_idx))

        if not found:
            return []

        raw_pts: list[tuple[float, float]] = []
        cur = g_idx
        while cur != -1:
            raw_pts.append((x0 + (cur % nx) * step, y0 + (cur // nx) * step))
            cur = parent[cur]
        raw_pts.reverse()
        raw_pts[0] = (float(start_xy[0]), float(start_xy[1]))
        raw_pts[-1] = (float(goal_xy[0]), float(goal_xy[1]))

        # Line-of-sight string-pulling (limit jump span when lateral_bias_y is active to keep visual loop curve)
        pulled: list[tuple[float, float]] = [raw_pts[0]]
        i = 0
        max_jump = 10 if use_bias else len(raw_pts)
        while i < len(raw_pts) - 1:
            hi = min(len(raw_pts) - 1, i + max_jump)
            best_j = i + 1
            for j in range(hi, i + 1, -1):
                if self._segment_free(raw_pts[i], raw_pts[j], bot_h, allow_ramps, clearance_r):
                    best_j = j
                    break
            pulled.append(raw_pts[best_j])
            i = best_j

        # Dense 3D polyline resampling (<= 0.22 m step) with ramp Z lift
        dense: list[list[float]] = []
        for idx in range(len(pulled) - 1):
            p0, p1 = pulled[idx], pulled[idx + 1]
            d = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
            n_sub = max(1, int(math.ceil(d / 0.22)))
            for k in range(n_sub):
                t = k / float(n_sub)
                wx = p0[0] + (p1[0] - p0[0]) * t
                wy = p0[1] + (p1[1] - p0[1]) * t
                wz = self.ramp_z_at(wx, wy) if allow_ramps else 0.0
                dense.append([round(wx, 3), round(wy, 3), round(wz, 3)])
        gx_f, gy_f = pulled[-1]
        gz_f = self.ramp_z_at(gx_f, gy_f) if allow_ramps else 0.0
        dense.append([round(gx_f, 3), round(gy_f, 3), round(gz_f, 3)])
        return dense

    def route(
        self,
        start_xy: list[float] | tuple[float, float],
        goal_xy: list[float] | tuple[float, float],
        *,
        bot_h: float = 0.50,
        allow_ramps: bool = False,
        lateral_bias_y: float = 0.0,
        clearance_r: float = 0.43,
    ) -> list[list[float]]:
        s = (float(start_xy[0]), float(start_xy[1]))
        g = (float(goal_xy[0]), float(goal_xy[1]))
        res = self._route_once(s, g, bot_h=bot_h, allow_ramps=allow_ramps, lateral_bias_y=lateral_bias_y, clearance_r=clearance_r)
        if not res and clearance_r > 0.36:
            res = self._route_once(s, g, bot_h=bot_h, allow_ramps=allow_ramps, lateral_bias_y=lateral_bias_y, clearance_r=0.36)
        return res


def _discover_supply_sources(answers_doc: dict[str, Any]) -> list[dict[str, Any]]:
    """Discover concrete repeatable/major piece supply sources from supply.supplies and non-robot routes."""
    supply = answers_doc.get("supply") or {}
    fed_slugs: set[str] = set()
    route_sources: list[dict[str, Any]] = []

    for r in supply.get("routes") or ():
        actor = _term_text(r.get("moved_by")).upper()
        if "ROBOT" in actor or "STAFF" in actor:
            continue
        from_lbl = _resolve_place_label(r.get("from"), "")
        to_lbl = _resolve_place_label(r.get("to"), "")
        r_pieces = [_slug(_term_text(p) or str(p), "piece") for p in (r.get("pieces") or ()) if _term_text(p) or isinstance(p, str)]
        if not r_pieces:
            r_pieces = ["*"]
        if to_lbl.upper() == "FIELD" and from_lbl and from_lbl.upper() not in ("FIELD", "ROBOT", "ALLIANCE"):
            fs = _slug(from_lbl, "")
            if fs:
                fed_slugs.add(fs)
                route_sources.append({"slug": fs, "label": from_lbl, "pieces": r_pieces, "maxCount": 0.0, "fed": True})
        elif to_lbl and to_lbl.upper() not in ("FIELD", "ROBOT", "ALLIANCE"):
            ts = _slug(to_lbl, "")
            if ts:
                fed_slugs.add(ts)

    by_slug: dict[str, dict[str, Any]] = {}
    for row in supply.get("supplies") or ():
        if row.get("preload") or row.get("total"):
            continue
        loc_lbl = _resolve_place_label(row.get("at"), "") or _resolve_place_label(row.get("where"), "") or _resolve_place_label(row.get("zone"), "")
        if not loc_lbl or loc_lbl.upper() in ("FIELD", "ROBOT", "ALLIANCE"):
            continue
        loc_slug = _slug(loc_lbl, "")
        if not loc_slug:
            continue
        cnt = float(_si(row.get("most")) or _si(row.get("least")) or 0.0)
        row_pieces = [_slug(_term_text(p) or str(p), "piece") for p in (row.get("pieces") or ()) if _term_text(p) or isinstance(p, str)]
        if not row_pieces:
            row_pieces = ["*"]
        existing = by_slug.get(loc_slug)
        if existing is None:
            by_slug[loc_slug] = {
                "slug": loc_slug,
                "label": loc_lbl,
                "pieces": list(dict.fromkeys(row_pieces)),
                "maxCount": cnt,
                "fed": loc_slug in fed_slugs,
            }
        else:
            existing["maxCount"] = max(existing["maxCount"], cnt)
            existing["fed"] = existing["fed"] or (loc_slug in fed_slugs)
            for p in row_pieces:
                if p not in existing["pieces"]:
                    existing["pieces"].append(p)

    for rs in route_sources:
        existing = by_slug.get(rs["slug"])
        if existing is None:
            by_slug[rs["slug"]] = rs
        else:
            existing["fed"] = True
            for p in rs["pieces"]:
                if p not in existing["pieces"]:
                    existing["pieces"].append(p)

    return list(by_slug.values())


def _select_sources_for_pieces(all_sources: list[dict[str, Any]], piece_ids: list[str]) -> list[dict[str, Any]]:
    pids = piece_ids or ["*"]
    matching = [s for s in all_sources if "*" in s["pieces"] or any(p in s["pieces"] for p in pids)]
    if not matching:
        return []
    largest = max((s["maxCount"] for s in matching), default=0.0)
    kept = [s for s in matching if s["fed"] or s["maxCount"] >= 12.0 or (largest > 0.0 and s["maxCount"] == largest)]
    return kept or matching[:1]


def _build_field_sketch_and_rough_cuts(
    *,
    answers_doc: dict[str, Any],
    field: Any,
    motions: list[dict[str, Any]],
    pieces: list[dict[str, Any]],
    pieces_by_id: dict[str, dict[str, Any]],
    field_things_by_slug: dict[str, dict[str, str]],
    robot_limits: dict[str, Any],
    field_len: float,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Build a lightweight 3D architectural field sketch, closed-loop circuits, and zero-physics roughCut keyframes."""
    nav = _FieldNavigator(field, field_len=field_len, field_things_by_slug=field_things_by_slug)
    bounds = dict(nav.bounds)
    structures: list[dict[str, Any]] = []
    # Index BLUE-preferred item locations by slug -> {xy, z0, z1, through, alliance}
    loc_index: dict[str, dict[str, Any]] = {}
    traversal_corridors: list[tuple[float, float]] = []

    if field is not None:
        for it in getattr(field, "items", ()):
            of_str = str(getattr(it, "of", ""))
            slug = _slug(of_str.replace("thing.", "").replace("zone.", ""), "")
            if not slug:
                continue
            al_raw = str(getattr(it, "alliance", ""))
            alliance = "blue" if "BLUE" in al_raw.upper() else ("red" if "RED" in al_raw.upper() else "neutral")
            pts: list[tuple[float, float]] = []
            z0, z1 = 0.0, 0.0
            it_pieces = getattr(it, "pieces", ()) or ()
            it_outline = getattr(it, "outline", ()) or ()
            it_at = getattr(it, "at", ()) or ()
            if it_pieces:
                z0s, z1s = [], []
                for pc in it_pieces:
                    for pt in getattr(pc, "plan", ()) or ():
                        if len(pt) >= 2 and math.isfinite(float(pt[0])) and math.isfinite(float(pt[1])):
                            pts.append((float(pt[0]), float(pt[1])))
                    b = getattr(pc, "band", None)
                    if b and len(b) >= 2:
                        if math.isfinite(float(b[0])):
                            z0s.append(float(b[0]))
                        if math.isfinite(float(b[1])):
                            z1s.append(float(b[1]))
                z0 = min(z0s) if z0s else 0.0
                z1 = max(z1s) if z1s else z0
            elif it_outline:
                zs = []
                for pt in it_outline:
                    if len(pt) >= 2 and math.isfinite(float(pt[0])) and math.isfinite(float(pt[1])):
                        pts.append((float(pt[0]), float(pt[1])))
                    if len(pt) >= 3 and pt[2] is not None and math.isfinite(float(pt[2])):
                        zs.append(float(pt[2]))
                z0 = min(zs) if zs else 0.0
                z1 = max(zs) if zs else z0
            elif it_at and len(it_at) >= 2 and math.isfinite(float(it_at[0])) and math.isfinite(float(it_at[1])):
                pts.append((float(it_at[0]), float(it_at[1])))
                z0 = z1 = float(it_at[2]) if len(it_at) >= 3 and math.isfinite(float(it_at[2])) else 0.0

            if not pts:
                continue

            cx = sum(p[0] for p in pts) / len(pts)
            cy = sum(p[1] for p in pts) / len(pts)
            thr_raw = getattr(it, "through", ()) or ()
            thr = [round(float(v), 3) for v in thr_raw[:3]] if len(thr_raw) >= 3 and all(math.isfinite(float(v)) for v in thr_raw[:3]) else []

            # Prefer BLUE copy 1, then neutral copy 1
            copy_n = int(getattr(it, "copy", 1) or 1)
            rank = (0 if alliance == "blue" else (1 if alliance == "neutral" else 2), copy_n)
            prev = loc_index.get(slug)
            if prev is None or rank < prev["_rank"]:
                loc_index[slug] = {"xy": [round(cx, 2), round(cy, 2)], "z0": round(z0, 2), "z1": round(z1, 2), "through": thr, "alliance": alliance, "_rank": rank}
            if alliance != "red" and _TRAVERSAL_RE.search(slug):
                traversal_corridors.append((cx, cy))

            # Add structural 3D prisms for the field diagram
            if of_str.startswith("thing.") and it_pieces and not any(tok in slug for tok in _SKETCH_SKIP_TOKENS) and len(structures) < 72:
                best_pc = max(it_pieces, key=lambda pc: len(getattr(pc, "plan", ()) or ()))
                poly = _finite_xy(list(getattr(best_pc, "plan", ()) or ()))
                b = getattr(best_pc, "band", (0.0, 0.2))
                bz0 = round(float(b[0]), 2) if len(b) >= 1 and math.isfinite(float(b[0])) else 0.0
                bz1 = round(float(b[1]), 2) if len(b) >= 2 and math.isfinite(float(b[1])) else round(bz0 + 0.25, 2)
                if len(poly) >= 3 and bz1 > bz0 + 0.01:
                    structures.append({
                        "of": slug,
                        "label": slug.replace("-", " ").upper(),
                        "alliance": alliance,
                        "z0": bz0,
                        "z1": min(bz1, 2.6),
                        "plan": poly,
                    })

    def _find_loc(slug: str, prefer_opening: bool = False) -> dict[str, Any] | None:
        if not slug:
            return None
        cands = [f"{slug}-opening", f"{slug}-pocket", f"{slug}-center", f"{slug}-tape-plane", slug] if prefer_opening else [slug, f"{slug}-opening", f"{slug}-center"]
        for c in cands:
            if c in loc_index:
                return loc_index[c]
        for k, v in loc_index.items():
            if slug in k or k in slug:
                return v
        return None

    def _clamp_xy(x: float, y: float, margin: float = 0.72) -> list[float]:
        return [
            round(max(bounds["xMin"] + margin, min(bounds["xMax"] - margin, x)), 2),
            round(max(bounds["yMin"] + margin, min(bounds["yMax"] - margin, y)), 2),
        ]

    p0 = pieces[0] if pieces else {"term": "PIECE", "shape": "BALL", "narrowMm": 150.0}
    piece_r = round(max(0.06, min(0.16, float(p0.get("narrowMm") or 150.0) / 2000.0)), 3)
    piece_meta = {"term": str(p0.get("term") or "PIECE"), "shape": str(p0.get("shape") or "BALL"), "radiusM": piece_r}
    in_play_h = float(robot_limits.get("inPlayHeightM") or robot_limits.get("startHeightM") or 0.76)

    # Preserve 100% backward compatibility when field is None (or has no 2D spatial geometry)
    if not nav.has_geometry:
        default_pickup_xy = [0.0, 0.0]
        for m in motions:
            kind = m.get("kind")
            tkey = str(m.get("targetKey") or "")
            if kind in ("scoring", "feed_route"):
                gx, gy, gz = round(bounds["xMax"] * 0.55, 2), 0.0, 1.35
                px, py = default_pickup_xy
                if math.hypot(px - gx, py - gy) < 1.8:
                    px, py = _clamp_xy(0.0, -1.6 if gy >= 0 else 1.6)
                standoff_d = 1.65 if gz > 0.6 else 1.25
                dx, dy = px - gx, py - gy
                dist = math.hypot(dx, dy) or 1.0
                sx, sy = _clamp_xy(gx + (dx / dist) * standoff_d, gy + (dy / dist) * standoff_d)
                m["roughCut"] = {
                    "mode": "piece-cycle",
                    "botBoxM": [0.74, 0.74, 0.50],
                    "piece": piece_meta,
                    "pickup": {"label": str(m.get("fromLocation") or "Pickup"), "xyz": [px, py, piece_r]},
                    "path": [[px, py, 0.0], [sx, sy, 0.0]],
                    "goal": {"label": str(m.get("toLocation") or tkey.upper()), "xyz": [gx, gy, gz], "arcZ": round(max(gz, 0.5) + (0.48 if gz > 0.6 else 0.22), 2)},
                    "steps": [
                        f"1. Piece at pickup ({m.get('fromLocation') or 'Pickup'})",
                        "2. Piece moves onto rough robot",
                        f"3. Rough robot moves to {m.get('toLocation') or tkey.upper()}",
                        f"4. Piece moves into {m.get('toLocation') or tkey.upper()}",
                    ],
                }
            elif kind == "endgame":
                title_low = str(m.get("title") or "").lower()
                cx, cy, cz = round(bounds["xMax"] * 0.78, 2), 0.3, (0.0 if ("park" in title_low or "leave" in title_low) else 0.9)
                ax, ay = _clamp_xy(cx - 2.0 if cx > 0 else cx + 2.0, cy)
                m["roughCut"] = {
                    "mode": "climb",
                    "botBoxM": [0.74, 0.74, 0.52],
                    "start": {"label": "Field play", "xyz": [ax, ay, 0.0]},
                    "dock": {"label": str(m.get("toLocation") or m.get("title")), "xyz": [cx, cy, 0.0]},
                    "climbZ": cz,
                    "steps": [
                        "1. Rough robot leaves field play",
                        f"2. Aligns at {m.get('toLocation') or tkey.upper()}",
                        f"3. Lifts to {cz:.2f} m ({m.get('title')})" if cz > 0.05 else f"3. Completes {m.get('title')}",
                    ],
                }
            elif kind == "traversal":
                tx, ty, ramp_z = round(bounds["xMax"] * 0.44, 2), 2.2, 0.16
                clr = m.get("clearanceHeightM")
                bot_h = round(max(0.32, min(0.48, float(clr) - 0.07)), 2) if clr is not None else round(max(0.55, min(0.74, in_play_h - 0.02)), 2)
                s_xy = _clamp_xy(tx + 2.0, ty)
                e_xy = _clamp_xy(tx - 2.0, ty)
                m["roughCut"] = {
                    "mode": "traversal",
                    "botBoxM": [0.74, 0.74, bot_h],
                    "start": {"label": "Alliance side", "xyz": [s_xy[0], s_xy[1], 0.0]},
                    "crossing": {"label": str(m.get("toLocation") or tkey.upper()), "xyz": [round(tx, 2), round(ty, 2), ramp_z], "ceilingZ": clr},
                    "end": {"label": "Midfield side", "xyz": [e_xy[0], e_xy[1], 0.0]},
                    "steps": [
                        "1. Approach route from Alliance side",
                        f"2. Pass under {clr} m ceiling ({bot_h} m low box)" if clr is not None else f"2. Drive over barrier ({bot_h} m full-height box)",
                        "3. Reach midfield pickup area",
                    ],
                }
        return {"bounds": bounds, "structures": structures}, motions

    # --- Spatial 2D+Z Closed-Loop Circuit Decomposition ---
    all_supply_sources = _discover_supply_sources(answers_doc)
    tall_bot_h = round(max(0.55, min(0.72, in_play_h - 0.02)), 2)
    min_corridor_ceiling = nav.min_corridor_ceiling(answers_doc)
    low_bot_h = round(max(0.34, min_corridor_ceiling - 0.08), 2)

    used_ids: set[str] = set()

    def _fresh_id(base: str) -> str:
        cid = _slug(base, "motion")
        if cid not in used_ids:
            used_ids.add(cid)
            return cid
        k = 2
        while f"{cid}-{k}" in used_ids:
            k += 1
        out_id = f"{cid}-{k}"
        used_ids.add(out_id)
        return out_id

    def _piece_meta_for(m_pieces: list[str]) -> dict[str, Any]:
        if m_pieces and m_pieces[0] in pieces_by_id:
            pm = pieces_by_id[m_pieces[0]]
            pr = round(max(0.06, min(0.16, float(pm.get("narrowMm") or 150.0) / 2000.0)), 3)
            return {"term": str(pm.get("term") or m_pieces[0].upper()), "shape": str(pm.get("shape") or "BALL"), "radiusM": pr}
        return dict(piece_meta)

    def _resolve_neutral_midfield_source(m_pieces: list[str]) -> dict[str, Any]:
        cands = _select_sources_for_pieces(all_supply_sources, m_pieces)
        best_mid = None
        for src in cands:
            loc = _find_loc(src["slug"])
            if loc and (loc["alliance"] == "neutral" or abs(loc["xy"][0]) < 2.6):
                if best_mid is None or src["maxCount"] > best_mid[0]["maxCount"]:
                    best_mid = (src, loc)
        if best_mid is not None:
            return {"slug": best_mid[0]["slug"], "label": best_mid[0]["label"], "xy": list(best_mid[1]["xy"]), "z": piece_r}
        for k in ("neutral-zone-staging", "midfield-staging", "neutral-zone"):
            loc = _find_loc(k)
            if loc:
                return {"slug": k, "label": k.replace("-", " ").title(), "xy": list(loc["xy"]), "z": piece_r}
        return {"slug": "midfield", "label": "Midfield", "xy": [0.0, 0.0], "z": piece_r}

    def _make_circuit_motion(
        base_m: dict[str, Any],
        *,
        src_slug: str,
        src_disp: str,
        src_xyz: list[float],
        target_disp: str,
        goal_xyz: list[float],
        outbound_xyz: list[list[float]],
        return_xyz: list[list[float]],
        bot_h: float,
        regime_tag: str,
        regime_disp: str | None,
        clearance_h: float | None,
        pm: dict[str, Any],
    ) -> dict[str, Any]:
        dist_m = round(_polyline_len_3d(outbound_xyz) + _polyline_len_3d(return_xyz), 1)
        lo_s = max(1.8, round(dist_m / 4.2 + 0.9, 1))
        hi_s = max(lo_s + 1.5, round(dist_m / 2.5 + 2.2, 1))
        is_feed = base_m.get("kind") == "feed_route"
        base_title = str(base_m.get("title") or base_m["id"])

        if regime_tag == "low":
            mid_seg = f"Under {regime_disp}"
            cid = _fresh_id(f"{base_m['id']}-{src_slug}-under-{_slug(regime_disp or 'corridor')}")
            title = f"{base_title} ({src_disp} <-> {mid_seg})" if not is_feed else f"Robot banking: {src_disp} <-> {mid_seg} <-> {target_disp}"
            from_loc = src_disp
            to_loc = f"{mid_seg} <-> {target_disp}"
            plain = (
                f"Closed-loop low-profile circuit: collect {pm['term']} at {src_disp}, drive flat under {regime_disp} "
                f"({clearance_h:.2f} m ceiling clearance), deliver into {target_disp}, and loop back ({dist_m:.1f} m round trip)."
            )
            dq = (
                f"Does staying under the {clearance_h:.2f} m {regime_disp} ceiling for a {dist_m:.1f} m flat loop "
                "outscore a taller robot that must cross a ramp or carry more pieces?"
            )
        elif regime_tag == "ramp":
            mid_seg = f"Over {regime_disp}"
            cid = _fresh_id(f"{base_m['id']}-{src_slug}-over-{_slug(regime_disp or 'ramp')}")
            title = f"{base_title} ({src_disp} <-> {mid_seg})" if not is_feed else f"Robot banking: {src_disp} <-> {mid_seg} <-> {target_disp}"
            from_loc = src_disp
            to_loc = f"{mid_seg} <-> {target_disp}"
            plain = (
                f"Closed-loop full-height circuit: collect {pm['term']} at {src_disp}, drive over {regime_disp} "
                f"(full {_fmt_m_in(in_play_h)} height allowed), deliver into {target_disp}, and return over the ramp ({dist_m:.1f} m round trip)."
            )
            dq = (
                f"Does full-height hopper/launcher volume over {regime_disp} ({dist_m:.1f} m loop) "
                "beat a faster low-ceiling corridor robot?"
            )
        else:
            cid = _fresh_id(f"{base_m['id']}-{src_slug}")
            title = f"{base_title} ({src_disp} <-> {target_disp})" if not is_feed else f"Robot banking: {src_disp} <-> {target_disp}"
            from_loc = src_disp
            to_loc = target_disp
            plain = (
                f"Closed-loop open-floor circuit: collect {pm['term']} at {src_disp}, drive unobstructed to {target_disp}, "
                f"deliver, and return to {src_disp} ({dist_m:.1f} m round trip)."
            )
            dq = (
                f"On this unobstructed {dist_m:.1f} m {src_disp} <-> {target_disp} loop, "
                "where do intake cadence, onboard capacity, and scoring speed hit diminishing returns?"
            )

        gz = float(goal_xyz[2])
        out_m = dict(base_m)
        out_m.update({
            "id": cid,
            "title": title,
            "isCircuit": True,
            "circuitDistanceM": dist_m,
            "clearanceHeightM": round(clearance_h, 3) if clearance_h is not None else None,
            "estCycleRangeS": [lo_s, hi_s],
            "fromLocation": from_loc,
            "toLocation": to_loc,
            "plainDescription": plain,
            "designQuestion": dq,
            "roughCut": {
                "mode": "piece-cycle",
                "isCircuit": True,
                "botBoxM": [0.74, 0.74, bot_h],
                "piece": pm,
                "pickup": {"label": src_disp, "xyz": [round(float(src_xyz[0]), 3), round(float(src_xyz[1]), 3), round(float(src_xyz[2]), 3)]},
                "path": outbound_xyz,
                "returnPath": return_xyz,
                "goal": {
                    "label": target_disp,
                    "xyz": [round(float(goal_xyz[0]), 3), round(float(goal_xyz[1]), 3), round(gz, 3)],
                    "arcZ": round(max(gz, bot_h + pm["radiusM"]) + (0.48 if gz > 0.6 else 0.22), 2),
                },
                "steps": [
                    f"1. Acquire {pm['term']} at {src_disp}",
                    f"2. Drive to {target_disp}" + (f" ({mid_seg})" if regime_tag in ("low", "ramp") else ""),
                    f"3. Deliver into {target_disp}",
                    f"4. Return to {src_disp} (closed loop)",
                ],
            },
        })
        return out_m

    exercised_traversals: set[str] = set()
    expanded_motions: list[dict[str, Any]] = []

    for m in motions:
        kind = m.get("kind")
        tkey = str(m.get("targetKey") or "")
        if kind in ("scoring", "feed_route"):
            pm = _piece_meta_for(list(m.get("pieces") or ()))
            pr = pm["radiusM"]
            gloc = _find_loc(tkey, prefer_opening=True)
            if gloc:
                gx, gy = float(gloc["xy"][0]), float(gloc["xy"][1])
                gz = max(pr, round((gloc["z0"] + gloc["z1"]) / 2.0, 2))
                thr = gloc.get("through") or []
            else:
                gx, gy, gz, thr = round(bounds["xMax"] * 0.55, 2), 0.0, 1.35, []
            target_disp = str(m.get("toLocation") or tkey.upper())

            # Determine supply sources for this motion
            src_entries: list[dict[str, Any]] = []
            if kind == "feed_route":
                from_raw = str(m.get("fromLocation") or "FIELD")
                if from_raw.upper() == "FIELD":
                    src_entries.append(_resolve_neutral_midfield_source(list(m.get("pieces") or ())))
                else:
                    floc = _find_loc(_slug(from_raw, ""))
                    if floc:
                        src_entries.append({"slug": _slug(from_raw, "source"), "label": from_raw, "xy": list(floc["xy"]), "z": pr})
                    else:
                        src_entries.append(_resolve_neutral_midfield_source(list(m.get("pieces") or ())))
            else:
                chosen_srcs = _select_sources_for_pieces(all_supply_sources, list(m.get("pieces") or ()))
                for src in chosen_srcs:
                    sloc = _find_loc(src["slug"])
                    if sloc:
                        src_entries.append({"slug": src["slug"], "label": src["label"], "xy": list(sloc["xy"]), "z": max(pr, sloc["z0"])})
                if not src_entries:
                    src_entries.append(_resolve_neutral_midfield_source(list(m.get("pieces") or ())))

            az = _find_loc("alliance-zone")
            min_goal_d = 1.35 if gz > 0.6 else 0.75
            if len(thr) >= 2 and math.hypot(thr[0], thr[1]) > 0.35:
                pref1 = (gx - thr[0] * min_goal_d, gy - thr[1] * min_goal_d)
                pref2 = (gx + thr[0] * min_goal_d, gy + thr[1] * min_goal_d)
                goal_pref = pref1 if nav.is_inside_playable(pref1[0], pref1[1], 0.45) else pref2
            elif az and math.hypot(az["xy"][0] - gx, az["xy"][1] - gy) > 1.2:
                goal_pref = (float(az["xy"][0]), float(az["xy"][1]))
            else:
                goal_pref = (float(src_entries[0]["xy"][0]), float(src_entries[0]["xy"][1]))

            goal_bot_xy = nav.snap_free(
                gx, gy, min_d=min_goal_d, max_d=2.4, prefer_xy=goal_pref, bot_h=tall_bot_h, allow_ramps=False,
            )

            for src in src_entries:
                sx_raw, sy_raw = float(src["xy"][0]), float(src["xy"][1])
                src_min_d = 0.0 if nav.is_free(sx_raw, sy_raw, bot_h=tall_bot_h, allow_ramps=False, clearance_r=0.43) else 0.65
                pickup_bot_xy = nav.snap_free(
                    sx_raw, sy_raw, min_d=src_min_d, max_d=2.2, prefer_xy=(goal_bot_xy[0], goal_bot_xy[1]), bot_h=tall_bot_h, allow_ramps=False,
                )
                src_xyz = [sx_raw, sy_raw, float(src.get("z") or pr)]

                tall_flat = nav.route(pickup_bot_xy, goal_bot_xy, bot_h=tall_bot_h, allow_ramps=False)
                if tall_flat:
                    ret_flat = (
                        nav.route(goal_bot_xy, pickup_bot_xy, bot_h=tall_bot_h, allow_ramps=False, lateral_bias_y=0.35)
                        or nav.route(goal_bot_xy, pickup_bot_xy, bot_h=tall_bot_h, allow_ramps=False, lateral_bias_y=-0.35)
                        or list(reversed(tall_flat))
                    )
                    expanded_motions.append(_make_circuit_motion(
                        m,
                        src_slug=src["slug"],
                        src_disp=src["label"],
                        src_xyz=src_xyz,
                        target_disp=target_disp,
                        goal_xyz=[gx, gy, gz],
                        outbound_xyz=tall_flat,
                        return_xyz=ret_flat,
                        bot_h=tall_bot_h,
                        regime_tag="open",
                        regime_disp=None,
                        clearance_h=m.get("clearanceHeightM"),
                        pm=pm,
                    ))
                else:
                    emitted_split = False
                    low_flat = nav.route(pickup_bot_xy, goal_bot_xy, bot_h=low_bot_h, allow_ramps=False)
                    if low_flat:
                        corridors = nav.corridors_under(low_flat, low_bot_h)
                        if corridors:
                            corr_clr, corr_slug, corr_disp = corridors[0]
                            exercised_traversals.add(corr_slug)
                        else:
                            corr_clr, corr_slug, corr_disp = min_corridor_ceiling, "under-corridor", "Low Corridor"
                        ret_low = (
                            nav.route(goal_bot_xy, pickup_bot_xy, bot_h=low_bot_h, allow_ramps=False, lateral_bias_y=0.35)
                            or nav.route(goal_bot_xy, pickup_bot_xy, bot_h=low_bot_h, allow_ramps=False, lateral_bias_y=-0.35)
                            or list(reversed(low_flat))
                        )
                        expanded_motions.append(_make_circuit_motion(
                            m,
                            src_slug=src["slug"],
                            src_disp=src["label"],
                            src_xyz=src_xyz,
                            target_disp=target_disp,
                            goal_xyz=[gx, gy, gz],
                            outbound_xyz=low_flat,
                            return_xyz=ret_low,
                            bot_h=low_bot_h,
                            regime_tag="low",
                            regime_disp=corr_disp,
                            clearance_h=corr_clr,
                            pm=pm,
                        ))
                        emitted_split = True

                    tall_ramp = nav.route(pickup_bot_xy, goal_bot_xy, bot_h=tall_bot_h, allow_ramps=True)
                    if tall_ramp:
                        crossed = nav.ramps_crossed(tall_ramp)
                        if crossed:
                            ramp_slug, ramp_disp = crossed[0]
                            exercised_traversals.add(ramp_slug)
                        else:
                            ramp_slug, ramp_disp = "ramp", "Barrier Ramp"
                        ret_ramp = (
                            nav.route(goal_bot_xy, pickup_bot_xy, bot_h=tall_bot_h, allow_ramps=True, lateral_bias_y=-0.35)
                            or nav.route(goal_bot_xy, pickup_bot_xy, bot_h=tall_bot_h, allow_ramps=True, lateral_bias_y=0.35)
                            or list(reversed(tall_ramp))
                        )
                        expanded_motions.append(_make_circuit_motion(
                            m,
                            src_slug=src["slug"],
                            src_disp=src["label"],
                            src_xyz=src_xyz,
                            target_disp=target_disp,
                            goal_xyz=[gx, gy, gz],
                            outbound_xyz=tall_ramp,
                            return_xyz=ret_ramp,
                            bot_h=tall_bot_h,
                            regime_tag="ramp",
                            regime_disp=ramp_disp,
                            clearance_h=None,
                            pm=pm,
                        ))
                        emitted_split = True

                    if not emitted_split:
                        direct_out = [[pickup_bot_xy[0], pickup_bot_xy[1], 0.0], [goal_bot_xy[0], goal_bot_xy[1], 0.0]]
                        direct_ret = [[goal_bot_xy[0], goal_bot_xy[1], 0.0], [pickup_bot_xy[0], pickup_bot_xy[1], 0.0]]
                        expanded_motions.append(_make_circuit_motion(
                            m,
                            src_slug=src["slug"],
                            src_disp=src["label"],
                            src_xyz=src_xyz,
                            target_disp=target_disp,
                            goal_xyz=[gx, gy, gz],
                            outbound_xyz=direct_out,
                            return_xyz=direct_ret,
                            bot_h=tall_bot_h,
                            regime_tag="open",
                            regime_disp=None,
                            clearance_h=m.get("clearanceHeightM"),
                            pm=pm,
                        ))
        elif kind == "endgame":
            m = dict(m)
            m["id"] = _fresh_id(m["id"])
            title_low = str(m.get("title") or "").lower()
            if "level 1" in title_low or "low" in title_low or "shallow" in title_low:
                cloc = _find_loc("rung-low", prefer_opening=True) or _find_loc("cage") or _find_loc(tkey)
            elif "level 2" in title_low or "mid" in title_low:
                cloc = _find_loc("rung-mid", prefer_opening=True) or _find_loc(tkey)
            elif "level 3" in title_low or "high" in title_low or "deep" in title_low:
                cloc = _find_loc("rung-high", prefer_opening=True) or _find_loc("cage") or _find_loc(tkey)
            else:
                cloc = _find_loc(tkey, prefer_opening=True)
            if cloc:
                cx_raw, cy_raw = float(cloc["xy"][0]), float(cloc["xy"][1])
                cz = round(max(0.0, (cloc["z0"] + cloc["z1"]) / 2.0), 2)
            else:
                cx_raw, cy_raw, cz = round(bounds["xMax"] * 0.78, 2), 0.3, 0.9
            if "park" in title_low or "leave" in title_low:
                cz = 0.0
            approach_ref = (cx_raw - 2.0 if cx_raw > 0 else cx_raw + 2.0, cy_raw)
            dock_xy = nav.snap_free(cx_raw, cy_raw, min_d=0.46, max_d=1.35, prefer_xy=approach_ref, bot_h=0.52, allow_ramps=False)
            start_xy = nav.snap_free(approach_ref[0], approach_ref[1], min_d=0.0, max_d=2.2, prefer_xy=(dock_xy[0], dock_xy[1]), bot_h=0.52, allow_ramps=False)
            climb_path = nav.route(start_xy, dock_xy, bot_h=0.52, allow_ramps=False) or [
                [start_xy[0], start_xy[1], 0.0],
                [dock_xy[0], dock_xy[1], 0.0],
            ]
            m["roughCut"] = {
                "mode": "climb",
                "botBoxM": [0.74, 0.74, 0.52],
                "start": {"label": "Field play", "xyz": [start_xy[0], start_xy[1], 0.0]},
                "dock": {"label": str(m.get("toLocation") or m.get("title")), "xyz": [dock_xy[0], dock_xy[1], 0.0]},
                "path": climb_path,
                "climbZ": cz,
                "steps": [
                    "1. Rough robot leaves field play",
                    f"2. Aligns at {m.get('toLocation') or tkey.upper()}",
                    f"3. Lifts to {cz:.2f} m ({m.get('title')})" if cz > 0.05 else f"3. Completes {m.get('title')}",
                ],
            }
            expanded_motions.append(m)
        elif kind == "traversal":
            # Keep standalone traversal card only if not already exercised by any generated circuit
            if _traversal_overlaps(tkey, exercised_traversals):
                continue
            m = dict(m)
            m["id"] = _fresh_id(m["id"])
            tloc = _find_loc(tkey)
            if tloc:
                tx, ty = float(tloc["xy"][0]), float(tloc["xy"][1])
                ramp_z = round(max(0.0, tloc["z1"]), 2) if m.get("clearanceHeightM") is None else 0.0
            else:
                tx, ty, ramp_z = round(bounds["xMax"] * 0.44, 2), 2.2, 0.16
            clr = m.get("clearanceHeightM")
            bot_h = round(max(0.32, min(0.48, float(clr) - 0.07)), 2) if clr is not None else tall_bot_h
            s_xy = nav.snap_free(tx + 2.0, ty, min_d=0.0, max_d=2.0, prefer_xy=(tx, ty), bot_h=bot_h, allow_ramps=(clr is None))
            e_xy = nav.snap_free(tx - 2.0, ty, min_d=0.0, max_d=2.0, prefer_xy=(tx, ty), bot_h=bot_h, allow_ramps=(clr is None))
            m["roughCut"] = {
                "mode": "traversal",
                "botBoxM": [0.74, 0.74, bot_h],
                "start": {"label": "Alliance side", "xyz": [s_xy[0], s_xy[1], 0.0]},
                "crossing": {"label": str(m.get("toLocation") or tkey.upper()), "xyz": [round(tx, 2), round(ty, 2), ramp_z], "ceilingZ": clr},
                "end": {"label": "Midfield side", "xyz": [e_xy[0], e_xy[1], 0.0]},
                "steps": [
                    "1. Approach route from Alliance side",
                    f"2. Pass under {clr} m ceiling ({bot_h} m low box)" if clr is not None else f"2. Drive over barrier ({bot_h} m full-height box)",
                    "3. Reach midfield pickup area",
                ],
            }
            expanded_motions.append(m)
        else:
            m = dict(m)
            m["id"] = _fresh_id(m["id"])
            expanded_motions.append(m)

    return {"bounds": bounds, "structures": structures}, expanded_motions


def _smoothstep(t: float) -> float:
    c = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
    return c * c * (3.0 - 2.0 * c)


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _lerp_angle(a0: float, a1: float, t: float) -> float:
    diff = ((a1 - a0 + math.pi) % (2.0 * math.pi)) - math.pi
    return a0 + diff * t


def _eval_polyline(pts: list[list[float]], t: float) -> tuple[float, float, float]:
    if not pts:
        return 0.0, 0.0, 0.0
    if len(pts) == 1:
        return float(pts[0][0]), float(pts[0][1]), 0.0
    segs: list[float] = []
    total = 0.0
    for i in range(len(pts) - 1):
        d = math.hypot(float(pts[i + 1][0]) - float(pts[i][0]), float(pts[i + 1][1]) - float(pts[i][1]))
        segs.append(d)
        total += d
    if total < 1e-4:
        return float(pts[0][0]), float(pts[0][1]), 0.0
    target = max(0.0, min(1.0, t)) * total
    acc = 0.0
    for idx, d in enumerate(segs):
        if acc + d >= target or idx == len(segs) - 1:
            lt = (target - acc) / d if d > 1e-4 else 0.0
            p0, p1 = pts[idx], pts[idx + 1]
            x = _lerp(float(p0[0]), float(p1[0]), lt)
            y = _lerp(float(p0[1]), float(p1[1]), lt)
            ang = math.atan2(float(p1[1]) - float(p0[1]), float(p1[0]) - float(p0[0]))
            return x, y, ang
        acc += d
    return float(pts[-1][0]), float(pts[-1][1]), 0.0


def _eval_polyline_3d(pts: list[list[float]], t: float) -> tuple[float, float, float, float]:
    if not pts:
        return 0.0, 0.0, 0.0, 0.0
    if len(pts) == 1:
        z0 = float(pts[0][2]) if len(pts[0]) >= 3 else 0.0
        return float(pts[0][0]), float(pts[0][1]), z0, 0.0
    segs: list[float] = []
    total = 0.0
    for i in range(len(pts) - 1):
        d = math.hypot(float(pts[i + 1][0]) - float(pts[i][0]), float(pts[i + 1][1]) - float(pts[i][1]))
        segs.append(d)
        total += d
    if total < 1e-4:
        z0 = float(pts[0][2]) if len(pts[0]) >= 3 else 0.0
        return float(pts[0][0]), float(pts[0][1]), z0, 0.0
    target = max(0.0, min(1.0, t)) * total
    acc = 0.0
    for idx, d in enumerate(segs):
        if acc + d >= target or idx == len(segs) - 1:
            lt = (target - acc) / d if d > 1e-4 else 0.0
            p0, p1 = pts[idx], pts[idx + 1]
            x = _lerp(float(p0[0]), float(p1[0]), lt)
            y = _lerp(float(p0[1]), float(p1[1]), lt)
            z0 = float(p0[2]) if len(p0) >= 3 else 0.0
            z1 = float(p1[2]) if len(p1) >= 3 else 0.0
            z = _lerp(z0, z1, lt)
            ang = math.atan2(float(p1[1]) - float(p0[1]), float(p1[0]) - float(p0[0]))
            return x, y, z, ang
        acc += d
    zf = float(pts[-1][2]) if len(pts[-1]) >= 3 else 0.0
    return float(pts[-1][0]), float(pts[-1][1]), zf, 0.0


def _viewer_piece_shape(raw_shape: str) -> str:
    s = str(raw_shape or "").upper()
    if any(tok in s for tok in ("RING", "TORUS")):
        return "ring"
    if any(tok in s for tok in ("TUBE", "CYL", "PIPE")):
        return "cylinder"
    return "sphere"


def _build_sketch_viewer_meshes(field_sketch: dict[str, Any]) -> list[dict[str, Any]]:
    bounds = field_sketch.get("bounds") or {"xMin": -8.25, "xMax": 8.25, "yMin": -4.05, "yMax": 4.05}
    x0, x1 = float(bounds.get("xMin", -8.25)), float(bounds.get("xMax", 8.25))
    y0, y1 = float(bounds.get("yMin", -4.05)), float(bounds.get("yMax", 4.05))
    meshes: list[dict[str, Any]] = [{
        "body": "world",
        "thing": "carpet",
        "kind": "carpet",
        "alliance": "NEUTRAL",
        "plan": [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
        "band": [0.0, 0.01],
    }]
    for st in field_sketch.get("structures") or ():
        plan = st.get("plan")
        if not isinstance(plan, list) or len(plan) < 3:
            continue
        al = str(st.get("alliance") or "neutral").upper()
        meshes.append({
            "body": "world",
            "thing": str(st.get("of") or "structure"),
            "kind": "structure",
            "alliance": al if al in ("BLUE", "RED") else "NEUTRAL",
            "plan": plan,
            "band": [float(st.get("z0", 0.0)), float(st.get("z1", 0.25))],
        })
    return meshes


def _synthesize_rough_cut_trace(
    motion: dict[str, Any],
    viewer_meshes: list[dict[str, Any]],
    *,
    duration_s: float = 8.0,
    dt_s: float = 0.05,
) -> dict[str, Any]:
    """Synthesize a pure zero-physics, zero-phase 3D trace for a CP1 motion rough-cut."""
    rc = motion.get("roughCut") or {}
    mode = str(rc.get("mode") or "piece-cycle")
    box = rc.get("botBoxM") or [0.74, 0.74, 0.50]
    bot_l, bot_w, bot_h = float(box[0]), float(box[1]), float(box[2])
    steps = list(rc.get("steps") or ())
    n_frames = max(2, int(round(duration_s / dt_s)) + 1)

    piece_meta = rc.get("piece") or {}
    piece_r = float(piece_meta.get("radiusM") or 0.075)
    has_piece = mode == "piece-cycle"
    raw_ret = rc.get("returnPath") or []
    is_circuit = bool(rc.get("isCircuit")) or (mode == "piece-cycle" and len(raw_ret) >= 2)

    path_xy: list[list[float]] = []
    arc_xyz: list[list[float]] = []
    if mode == "piece-cycle":
        raw_path = rc.get("path") or [[0.0, 0.0, 0.0]]
        outbound_xy = [[round(float(p[0]), 3), round(float(p[1]), 3)] for p in raw_path]
        if is_circuit and len(raw_ret) >= 2:
            ret_xy = [[round(float(p[0]), 3), round(float(p[1]), 3)] for p in raw_ret]
            path_xy = outbound_xy + ret_xy[1:]
        else:
            path_xy = outbound_xy
        end_p = raw_path[-1]
        end_z = float(end_p[2]) if len(end_p) >= 3 else 0.0
        goal_xyz = (rc.get("goal") or {}).get("xyz") or [0.0, 0.0, 1.0]
        z_start = end_z + bot_h + piece_r
        z_end = float(goal_xyz[2])
        z_peak = float((rc.get("goal") or {}).get("arcZ") or max(z_start, z_end) + 0.45)
        for k in range(15):
            tk = k / 14.0
            zk = (1.0 - tk) ** 2 * z_start + 2.0 * (1.0 - tk) * tk * z_peak + tk * tk * z_end
            arc_xyz.append([
                round(_lerp(float(end_p[0]), float(goal_xyz[0]), tk), 3),
                round(_lerp(float(end_p[1]), float(goal_xyz[1]), tk), 3),
                round(zk, 3),
            ])
    elif mode == "climb":
        climb_path = rc.get("path") or []
        if len(climb_path) >= 2:
            path_xy = [[round(float(p[0]), 3), round(float(p[1]), 3)] for p in climb_path]
        else:
            s_p = (rc.get("start") or {}).get("xyz") or [0.0, 0.0, 0.0]
            d_p = (rc.get("dock") or {}).get("xyz") or [1.0, 0.0, 0.0]
            path_xy = [[round(float(s_p[0]), 3), round(float(s_p[1]), 3)], [round(float(d_p[0]), 3), round(float(d_p[1]), 3)]]
    elif mode == "traversal":
        s_p = (rc.get("start") or {}).get("xyz") or [0.0, 0.0, 0.0]
        m_p = (rc.get("crossing") or {}).get("xyz") or [0.0, 0.0, 0.0]
        e_p = (rc.get("end") or {}).get("xyz") or [0.0, 0.0, 0.0]
        path_xy = [
            [round(float(s_p[0]), 3), round(float(s_p[1]), 3)],
            [round(float(m_p[0]), 3), round(float(m_p[1]), 3)],
            [round(float(e_p[0]), 3), round(float(e_p[1]), 3)],
        ]

    frames: list[dict[str, Any]] = []
    ai_frames: list[dict[str, Any]] = []
    for i in range(n_frames):
        t = round(i * dt_s, 3)
        u = i / float(n_frames - 1)
        bx = by = bz = bang = 0.0
        step_idx = 0
        piece_pos: list[float] | None = None

        if mode == "piece-cycle":
            raw_path = rc.get("path") or [[0.0, 0.0, 0.0]]
            start_p = raw_path[0]
            end_p = raw_path[-1]
            start_z = float(start_p[2]) if len(start_p) >= 3 else 0.0
            end_z = float(end_p[2]) if len(end_p) >= 3 else 0.0
            pk_xyz = (rc.get("pickup") or {}).get("xyz") or [float(start_p[0]), float(start_p[1]), piece_r]
            gl_xyz = (rc.get("goal") or {}).get("xyz") or [float(end_p[0]), float(end_p[1]), 1.0]
            z_end = float(gl_xyz[2])
            z_peak = float((rc.get("goal") or {}).get("arcZ") or max(end_z + bot_h + piece_r, z_end) + 0.45)

            if is_circuit:
                ret_path = raw_ret if len(raw_ret) >= 2 else list(reversed(raw_path))
                out_start_yaw = (
                    math.atan2(float(raw_path[1][1]) - float(start_p[1]), float(raw_path[1][0]) - float(start_p[0]))
                    if len(raw_path) >= 2
                    else 0.0
                )
                pk_dx, pk_dy = float(pk_xyz[0]) - float(start_p[0]), float(pk_xyz[1]) - float(start_p[1])
                pickup_yaw = math.atan2(pk_dy, pk_dx) if math.hypot(pk_dx, pk_dy) > 1e-3 else out_start_yaw
                gl_dx, gl_dy = float(gl_xyz[0]) - float(end_p[0]), float(gl_xyz[1]) - float(end_p[1])
                out_end_yaw = (
                    math.atan2(float(end_p[1]) - float(raw_path[-2][1]), float(end_p[0]) - float(raw_path[-2][0]))
                    if len(raw_path) >= 2
                    else out_start_yaw
                )
                goal_yaw = math.atan2(gl_dy, gl_dx) if math.hypot(gl_dx, gl_dy) > 1e-3 else out_end_yaw
                ret_end_yaw = (
                    math.atan2(float(ret_path[-1][1]) - float(ret_path[-2][1]), float(ret_path[-1][0]) - float(ret_path[-2][0]))
                    if len(ret_path) >= 2
                    else pickup_yaw
                )

                if u < 0.14:
                    step_idx = 0
                    t0 = _smoothstep(u / 0.14)
                    bx, by, bz = float(start_p[0]), float(start_p[1]), start_z
                    bang = _lerp_angle(pickup_yaw, out_start_yaw, t0)
                    piece_pos = [
                        _lerp(float(pk_xyz[0]), bx, t0),
                        _lerp(float(pk_xyz[1]), by, t0),
                        _lerp(float(pk_xyz[2]), bz + bot_h + piece_r, t0),
                    ]
                elif u < 0.48:
                    step_idx = 1
                    bx, by, bz, bang = _eval_polyline_3d(raw_path, _smoothstep((u - 0.14) / 0.34))
                    piece_pos = [bx, by, bz + bot_h + piece_r]
                elif u < 0.64:
                    step_idx = 2
                    t2 = _smoothstep((u - 0.48) / 0.16)
                    bx, by, bz = float(end_p[0]), float(end_p[1]), end_z
                    bang = _lerp_angle(out_end_yaw, goal_yaw, min(1.0, t2 * 3.0))
                    z_start = bz + bot_h + piece_r
                    z_arc = (1.0 - t2) ** 2 * z_start + 2.0 * (1.0 - t2) * t2 * z_peak + t2 * t2 * z_end
                    piece_pos = [
                        _lerp(bx, float(gl_xyz[0]), t2),
                        _lerp(by, float(gl_xyz[1]), t2),
                        z_arc,
                    ]
                elif u < 0.95:
                    step_idx = 3
                    bx, by, bz, bang = _eval_polyline_3d(ret_path, _smoothstep((u - 0.64) / 0.31))
                    piece_pos = [float(pk_xyz[0]), float(pk_xyz[1]), float(pk_xyz[2])]
                else:
                    step_idx = 3
                    t4 = _smoothstep((u - 0.95) / 0.05)
                    bx, by, bz = float(start_p[0]), float(start_p[1]), start_z
                    bang = pickup_yaw if i == n_frames - 1 else _lerp_angle(ret_end_yaw, pickup_yaw, t4)
                    piece_pos = [float(pk_xyz[0]), float(pk_xyz[1]), float(pk_xyz[2])]
            else:
                z_start = bot_h + piece_r
                if u < 0.18:
                    step_idx = 0
                    t0 = _smoothstep(u / 0.18)
                    bx = _lerp(float(start_p[0]) - 0.75, float(start_p[0]), t0)
                    by = float(start_p[1])
                    bang = 0.0
                    piece_pos = [float(pk_xyz[0]), float(pk_xyz[1]), float(pk_xyz[2])]
                elif u < 0.32:
                    step_idx = 1
                    t1 = _smoothstep((u - 0.18) / 0.14)
                    bx, by = float(start_p[0]), float(start_p[1])
                    bang = math.atan2(float(end_p[1]) - by, float(end_p[0]) - bx)
                    piece_pos = [
                        _lerp(float(pk_xyz[0]), bx, t1),
                        _lerp(float(pk_xyz[1]), by, t1),
                        _lerp(float(pk_xyz[2]), z_start, t1),
                    ]
                elif u < 0.72:
                    step_idx = 2
                    bx, by, bang = _eval_polyline(raw_path, _smoothstep((u - 0.32) / 0.40))
                    piece_pos = [bx, by, z_start]
                elif u < 0.92:
                    step_idx = 3
                    t3 = _smoothstep((u - 0.72) / 0.20)
                    bx, by = float(end_p[0]), float(end_p[1])
                    bang = math.atan2(float(gl_xyz[1]) - by, float(gl_xyz[0]) - bx)
                    z_arc = (1.0 - t3) ** 2 * z_start + 2.0 * (1.0 - t3) * t3 * z_peak + t3 * t3 * z_end
                    piece_pos = [
                        _lerp(bx, float(gl_xyz[0]), t3),
                        _lerp(by, float(gl_xyz[1]), t3),
                        z_arc,
                    ]
                else:
                    step_idx = 3
                    bx, by = float(end_p[0]), float(end_p[1])
                    bang = math.atan2(float(gl_xyz[1]) - by, float(gl_xyz[0]) - bx)
                    piece_pos = [float(gl_xyz[0]), float(gl_xyz[1]), float(gl_xyz[2])]
        elif mode == "climb":
            climb_path = rc.get("path") or []
            s_p = (rc.get("start") or {}).get("xyz") or [0.0, 0.0, 0.0]
            d_p = (rc.get("dock") or {}).get("xyz") or [1.0, 0.0, 0.0]
            climb_z = float(rc.get("climbZ") or 0.0)
            dock_yaw = (
                math.atan2(float(climb_path[-1][1]) - float(climb_path[-2][1]), float(climb_path[-1][0]) - float(climb_path[-2][0]))
                if len(climb_path) >= 2
                else math.atan2(float(d_p[1]) - float(s_p[1]), float(d_p[0]) - float(s_p[0]))
            )
            if u < 0.45:
                step_idx = 0
                tc = _smoothstep(u / 0.45)
                if len(climb_path) >= 2:
                    bx, by, bz, bang = _eval_polyline_3d(climb_path, tc)
                else:
                    bx = _lerp(float(s_p[0]), float(d_p[0]), tc)
                    by = _lerp(float(s_p[1]), float(d_p[1]), tc)
                    bang = dock_yaw
            elif u < 0.58:
                step_idx = 1
                bx, by, bang = float(d_p[0]), float(d_p[1]), dock_yaw
            else:
                step_idx = 2
                tl = _smoothstep((u - 0.58) / 0.32)
                bx, by, bang = float(d_p[0]), float(d_p[1]), dock_yaw
                bz = _lerp(0.0, climb_z, tl)
        elif mode == "traversal":
            s_p = (rc.get("start") or {}).get("xyz") or [0.0, 0.0, 0.0]
            m_p = (rc.get("crossing") or {}).get("xyz") or [0.0, 0.0, 0.0]
            e_p = (rc.get("end") or {}).get("xyz") or [0.0, 0.0, 0.0]
            tr = _smoothstep(u / 0.88 if u < 0.88 else 1.0)
            step_idx = 0 if tr < 0.32 else (1 if tr < 0.68 else 2)
            bx = _lerp(float(s_p[0]), float(e_p[0]), tr)
            by = _lerp(float(s_p[1]), float(e_p[1]), tr)
            bang = math.atan2(float(e_p[1]) - float(s_p[1]), float(e_p[0]) - float(s_p[0]))
            ramp_z = float(m_p[2]) if len(m_p) >= 3 else 0.0
            bz = max(0.0, 1.0 - abs(tr - 0.5) * 4.2) * ramp_z if ramp_z > 0.02 else 0.0

        bang = ((bang + math.pi) % (2.0 * math.pi)) - math.pi
        qw = round(math.cos(bang * 0.5), 5)
        qz = round(math.sin(bang * 0.5), 5)
        frames.append({
            "t": t,
            "robotPoses": {
                "ROUGH-BOT": [round(bx, 3), round(by, 3), round(bz, 3), qw, 0.0, 0.0, qz],
            },
            "centersM": [[round(piece_pos[0], 3), round(piece_pos[1], 3), round(piece_pos[2], 3)]] if (has_piece and piece_pos) else [],
        })
        action_txt = str(steps[min(step_idx, len(steps) - 1)]) if steps else mode
        ai_frames.append({
            "t": t,
            "robots": {
                "ROUGH-BOT": {
                    "action": action_txt,
                    "pathXY": path_xy,
                    **({"shotArcXYZ": arc_xyz} if arc_xyz else {}),
                },
            },
        })

    return {
        "schema": "agent-frc/concept-replay-trace@1",
        "modelVersion": "rough-cut-1",
        "title": str(motion.get("title") or motion.get("id") or "Rough-Cut Motion"),
        "scope": "CP1 rough-cut sketch (no physics, no phases)",
        "durationS": duration_s,
        "phases": [],
        "pieceShape": _viewer_piece_shape(piece_meta.get("shape", "BALL")),
        "pieceRadiusM": round(piece_r, 3),
        "orderedStock": ["P1"] if has_piece else [],
        "viewerMeshes": viewer_meshes,
        "robotSpecs": {
            "ROUGH-BOT": {
                "name": "Rough Robot",
                "alliance": "BLUE",
                "frameHalfXM": round(max(0.24, (bot_l - 0.16) / 2.0), 3),
                "frameHalfYM": round(max(0.24, (bot_w - 0.16) / 2.0), 3),
                "bumperM": 0.08,
                "stowedHeightM": round(bot_h, 3),
                "maxHeightM": round(bot_h, 3),
                "hasRanged": False,
                "hasEndgame": False,
                "roughBoxOnly": True,
            },
        },
        "frames": frames,
        "aiFrames": ai_frames,
        "events": [],
        "summary": {"mode": "sketch"},
    }


def pack_rough_cut_traces(
    catalog: dict[str, Any],
    *,
    season_ref: str,
    out_dir: Path,
    field_dir: Path | None = None,
    hydrate_field: bool = True,
) -> dict[str, Any]:
    """Pack zero-physics CP1 rough-cut 3D traces + viewer assets + real field CAD GLB reference."""
    script_dir = str(Path(__file__).resolve().parent)
    if script_dir not in sys.path:
        sys.path.insert(0, script_dir)
    from concept_rehearsal import (
        _copy_viewer_assets,
        _maybe_hydrate_field_cad,
        _resolve_season_ref_cad_map,
    )

    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    _copy_viewer_assets(out_dir)

    cad_json_path, cad_sha = _resolve_season_ref_cad_map(
        str(season_ref),
        field_geometry_dir=str(field_dir) if field_dir is not None else None,
        strict=False,
    )
    hydration = _maybe_hydrate_field_cad(cad_json_path, skip_hydrate=not hydrate_field)
    viewer_meshes = _build_sketch_viewer_meshes(catalog.get("fieldSketch") or {})

    manifest_runs: list[dict[str, Any]] = []
    for m in catalog.get("motions") or ():
        if not isinstance(m, dict) or not m.get("roughCut"):
            continue
        run_id = f"cp1-{m['id']}"
        trace_doc = _synthesize_rough_cut_trace(m, viewer_meshes)
        trace_name = f"{run_id}.trace.json.gz"
        raw_trace = json.dumps(trace_doc, separators=(",", ":")).encode("utf-8")
        (out_dir / trace_name).write_bytes(gzip.compress(raw_trace, compresslevel=6, mtime=0))
        stale_raw = out_dir / f"{run_id}.trace.json"
        if stale_raw.is_file():
            stale_raw.unlink()
        m["replayRunId"] = run_id
        manifest_runs.append({
            "id": run_id,
            "title": str(m.get("title") or m["id"]),
            "mode": "sketch",
            "trace": trace_name,
            "solo": True,
            "score": {"blue": None, "red": None},
        })

    season_label = f"Season {catalog.get('season', '')}".strip() or "Season rough-cut"
    manifest = {
        "schema": "agent-frc/concept-replay-manifest@1",
        "seasonLabel": season_label,
        "fieldCadSha256": cad_sha,
        "runs": manifest_runs,
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    return {
        "outDir": str(out_dir.resolve()),
        "runCount": len(manifest_runs),
        "fieldCadSha256": cad_sha,
        "hydration": hydration,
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
    parser.add_argument("--pack-rough-cuts", type=Path, default=None, help="Optional directory to pack zero-physics 3D rough-cut traces on the real field CAD")
    parser.add_argument("--no-hydrate-field", action="store_true", help="Skip hydrating the cached 3D field CAD GLB when packing rough-cuts")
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
        packed: dict[str, Any] | None = None
        if args.pack_rough_cuts is not None:
            packed = pack_rough_cut_traces(
                catalog,
                season_ref=str(args.snapshot or args.season),
                out_dir=args.pack_rough_cuts,
                field_dir=args.field_dir,
                hydrate_field=not args.no_hydrate_field,
            )
        encoded = json.dumps(catalog, indent=2) + "\n"
        if args.out is not None:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(encoded, encoding="utf-8", newline="\n")
            summary: dict[str, Any] = {
                "outPath": str(args.out.resolve()),
                "schema": catalog["schema"],
                "season": catalog["season"],
                "motionCount": len(catalog["motions"]),
            }
            if packed is not None:
                summary["roughCutRuns"] = packed["runCount"]
                summary["fieldCadSha256"] = packed["fieldCadSha256"]
            print(json.dumps(summary, indent=2))
        else:
            sys.stdout.write(encoded)
        return 0
    except Exception as exc:
        print(f"kickoff-motions: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
