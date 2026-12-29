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

    field_sketch = _build_field_sketch_and_rough_cuts(
        answers_doc=answers_doc,
        field=field,
        motions=motions,
        pieces=pieces,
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


def _finite_xy(pts: list[tuple[float, float]]) -> list[list[float]]:
    out: list[list[float]] = []
    for p in pts:
        if len(p) >= 2 and math.isfinite(float(p[0])) and math.isfinite(float(p[1])):
            out.append([round(float(p[0]), 2), round(float(p[1]), 2)])
    return out


def _build_field_sketch_and_rough_cuts(
    *,
    answers_doc: dict[str, Any],
    field: Any,
    motions: list[dict[str, Any]],
    pieces: list[dict[str, Any]],
    robot_limits: dict[str, Any],
    field_len: float,
) -> dict[str, Any]:
    """Build a lightweight 3D architectural field sketch and zero-physics roughCut keyframes for every motion."""
    half_x = round(max(4.0, field_len / 2.0), 2)
    bounds = {"xMin": -half_x, "xMax": half_x, "yMin": -4.05, "yMax": 4.05}
    structures: list[dict[str, Any]] = []
    # Index BLUE-preferred item locations by slug -> {xy, z0, z1, through, alliance}
    loc_index: dict[str, dict[str, Any]] = {}
    traversal_corridors: list[tuple[float, float]] = []

    if field is not None:
        xs_field: list[float] = []
        ys_field: list[float] = []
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
            if slug in ("field-space", "field", "carpet"):
                xs_field.extend(p[0] for p in pts)
                ys_field.extend(p[1] for p in pts)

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

        if xs_field and ys_field:
            bounds = {
                "xMin": round(min(xs_field), 2),
                "xMax": round(max(xs_field), 2),
                "yMin": round(min(ys_field), 2),
                "yMax": round(max(ys_field), 2),
            }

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

    # Pick a clean default pickup location on the playable field
    pickup_loc = (
        _find_loc("neutral-zone-fuel-staging")
        or _find_loc("neutral-zone")
        or _find_loc("coral-station")
        or _find_loc("source-zone")
        or _find_loc("depot")
    )
    default_pickup_xy = _clamp_xy(pickup_loc["xy"][0], pickup_loc["xy"][1]) if pickup_loc else [0.0, 0.0]

    p0 = pieces[0] if pieces else {"term": "PIECE", "shape": "BALL", "narrowMm": 150.0}
    piece_r = round(max(0.06, min(0.16, float(p0.get("narrowMm") or 150.0) / 2000.0)), 3)
    piece_meta = {"term": str(p0.get("term") or "PIECE"), "shape": str(p0.get("shape") or "BALL"), "radiusM": piece_r}
    in_play_h = float(robot_limits.get("inPlayHeightM") or robot_limits.get("startHeightM") or 0.76)

    for m in motions:
        kind = m.get("kind")
        tkey = str(m.get("targetKey") or "")
        if kind in ("scoring", "feed_route"):
            gloc = _find_loc(tkey, prefer_opening=True)
            if gloc:
                gx, gy = gloc["xy"]
                gz = max(piece_r, round((gloc["z0"] + gloc["z1"]) / 2.0, 2))
                thr = gloc.get("through") or []
            else:
                gx, gy, gz, thr = round(bounds["xMax"] * 0.55, 2), 0.0, 1.35, []

            px, py = default_pickup_xy
            if math.hypot(px - gx, py - gy) < 1.8:
                px, py = _clamp_xy(0.0, -1.6 if gy >= 0 else 1.6)

            # Compute clean robot standoff spot ~1.55 m from goal on playable approach side
            standoff_d = 1.65 if gz > 0.6 else 1.25
            if len(thr) >= 2 and math.hypot(thr[0], thr[1]) > 0.35:
                # Approach opposite the pass-through direction (or into field if out-of-bounds)
                sx1, sy1 = gx - thr[0] * standoff_d, gy - thr[1] * standoff_d
                sx2, sy2 = gx + thr[0] * standoff_d, gy + thr[1] * standoff_d
                in1 = bounds["xMin"] + 0.5 <= sx1 <= bounds["xMax"] - 0.5 and bounds["yMin"] + 0.5 <= sy1 <= bounds["yMax"] - 0.5
                sx, sy = _clamp_xy(sx1, sy1) if in1 else _clamp_xy(sx2, sy2)
            else:
                # Stand on alliance-interior side of goal (toward +x alliance zone if goal is midfield, else toward pickup)
                az = _find_loc("alliance-zone")
                ref_x, ref_y = (az["xy"][0], az["xy"][1]) if az and math.hypot(az["xy"][0] - gx, az["xy"][1] - gy) > 1.2 else (px, py)
                dx, dy = ref_x - gx, ref_y - gy
                dist = math.hypot(dx, dy) or 1.0
                sx, sy = _clamp_xy(gx + (dx / dist) * standoff_d, gy + (dy / dist) * standoff_d)

            path_pts = [[px, py, 0.0]]
            # If line pickup->standoff crosses directly through goal XY (e.g. midfield barrier), route via nearest corridor
            if (px - gx) * (sx - gx) < 0 and abs(py - gy) < 1.2 and abs(sy - gy) < 1.2:
                if traversal_corridors:
                    cx, cy = min(traversal_corridors, key=lambda c: abs(c[0] - gx) + abs(c[1] - py))
                    path_pts.append([round(cx, 2), round(cy, 2), 0.0])
                else:
                    path_pts.append(_clamp_xy(gx, gy + (2.0 if gy <= 0 else -2.0)))
            path_pts.append([sx, sy, 0.0])

            m["roughCut"] = {
                "mode": "piece-cycle",
                "botBoxM": [0.74, 0.74, 0.50],
                "piece": piece_meta,
                "pickup": {"label": str(m.get("fromLocation") or "Pickup"), "xyz": [px, py, piece_r]},
                "path": path_pts,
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
            cloc = None
            if "level 1" in title_low or "low" in title_low or "shallow" in title_low:
                cloc = _find_loc("rung-low", prefer_opening=True) or _find_loc("cage") or _find_loc(tkey)
            elif "level 2" in title_low or "mid" in title_low:
                cloc = _find_loc("rung-mid", prefer_opening=True) or _find_loc(tkey)
            elif "level 3" in title_low or "high" in title_low or "deep" in title_low:
                cloc = _find_loc("rung-high", prefer_opening=True) or _find_loc("cage") or _find_loc(tkey)
            else:
                cloc = _find_loc(tkey, prefer_opening=True)
            if cloc:
                cx, cy = _clamp_xy(cloc["xy"][0], cloc["xy"][1], 0.55)
                cz = round(max(0.0, (cloc["z0"] + cloc["z1"]) / 2.0), 2)
            else:
                cx, cy, cz = round(bounds["xMax"] * 0.78, 2), 0.3, 0.9
            if "park" in title_low or "leave" in title_low:
                cz = 0.0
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
            tloc = _find_loc(tkey)
            if tloc:
                tx, ty = tloc["xy"]
                ramp_z = round(max(0.0, tloc["z1"]), 2) if m.get("clearanceHeightM") is None else 0.0
            else:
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

    return {"bounds": bounds, "structures": structures}


def _smoothstep(t: float) -> float:
    c = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
    return c * c * (3.0 - 2.0 * c)


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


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
    duration_s: float = 6.5,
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

    path_xy: list[list[float]] = []
    arc_xyz: list[list[float]] = []
    if mode == "piece-cycle":
        raw_path = rc.get("path") or [[0.0, 0.0, 0.0]]
        path_xy = [[round(float(p[0]), 3), round(float(p[1]), 3)] for p in raw_path]
        end_p = raw_path[-1]
        goal_xyz = (rc.get("goal") or {}).get("xyz") or [0.0, 0.0, 1.0]
        z_start = bot_h + piece_r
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
            pk_xyz = (rc.get("pickup") or {}).get("xyz") or [float(start_p[0]), float(start_p[1]), piece_r]
            gl_xyz = (rc.get("goal") or {}).get("xyz") or [float(end_p[0]), float(end_p[1]), 1.0]
            z_start = bot_h + piece_r
            z_end = float(gl_xyz[2])
            z_peak = float((rc.get("goal") or {}).get("arcZ") or max(z_start, z_end) + 0.45)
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
            s_p = (rc.get("start") or {}).get("xyz") or [0.0, 0.0, 0.0]
            d_p = (rc.get("dock") or {}).get("xyz") or [1.0, 0.0, 0.0]
            climb_z = float(rc.get("climbZ") or 0.0)
            bang = math.atan2(float(d_p[1]) - float(s_p[1]), float(d_p[0]) - float(s_p[0]))
            if u < 0.45:
                step_idx = 0
                tc = _smoothstep(u / 0.45)
                bx = _lerp(float(s_p[0]), float(d_p[0]), tc)
                by = _lerp(float(s_p[1]), float(d_p[1]), tc)
            elif u < 0.58:
                step_idx = 1
                bx, by = float(d_p[0]), float(d_p[1])
            else:
                step_idx = 2
                tl = _smoothstep((u - 0.58) / 0.32)
                bx, by = float(d_p[0]), float(d_p[1])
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
        trace_name = f"{run_id}.trace.json"
        (out_dir / trace_name).write_text(
            json.dumps(trace_doc, separators=(",", ":")),
            encoding="utf-8",
            newline="\n",
        )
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
