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

    # 1. Scoring & Endgame motions from scoring.awards
    scoring_awards = list((answers_doc.get("scoring") or {}).get("awards") or ())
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
        aw_pieces = [_slug(str(p.get("term") if isinstance(p, dict) else p), "piece") for p in (aw.get("pieces") or ())]
        aw_targets = [str(t.get("term") if isinstance(t, dict) else t) for t in (aw.get("targets") or ())]
        target_key = _slug(aw_targets[0], "field-target") if aw_targets else _slug(str(ach.get("term") or aw.get("term") or "target"), "target")
        period = _period_label(list(aw.get("periods") or ()), clock_phases)
        cites = _citations(aw)
        ach_term = str(ach.get("term") or aw.get("term") or target_key).strip()
        aw_term = str(aw.get("term") or ach_term).strip()

        states = ach.get("states") or ()
        window_parts: list[str] = []
        for st in states:
            if isinstance(st, dict):
                st_name = str(st.get("state") or st.get("term") or "").strip()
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
            est_cycle = [3.0, 12.0] if any(tok in ach_term.lower() for tok in ("high", "top", "deep", "3", "level-3")) else [2.0, 8.0]
            motions.append({
                "id": _unique_id(f"endgame-{aw_term}"),
                "kind": "endgame",
                "title": aw_term,
                "period": "endgame" if period == "match" else period,
                "pieces": [],
                "targetKey": target_key,
                "points": pts_num,
                "rpContribution": rp_note,
                "windowNote": window_note or (f"Final {clock['endgameWindowS']}s window" if clock["endgameWindowS"] else None),
                "supplyCap": None,
                "clearanceHeightM": target_heights.get(target_key),
                "estCycleRangeS": est_cycle,
                "ruleCitations": cites,
                "summary": f"Endgame robot task '{aw_term}' worth {pts_num} pts" + (f" ({rp_note})" if rp_note else "") + ".",
            })
        elif aw_pieces:
            cap = sum(caps.get(p, 0) for p in aw_pieces) or caps.get("*") or None
            h_m = target_heights.get(target_key)
            # Rough geometric cycle-time bounds from field length and target height.
            travel_lo = max(1.5, round(field_len * 0.22 / 4.2, 1))
            travel_hi = max(travel_lo + 1.5, round(field_len * 0.55 / 3.0 + (0.8 if (h_m or 0) > 1.0 else 0.3), 1))
            motions.append({
                "id": _unique_id(f"score-{aw_term}-{period}"),
                "kind": "scoring",
                "title": f"{aw_term} ({period})" if period != "match" else aw_term,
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
            })

    # 2. Feed / banking routes from supply.routes
    for idx, route in enumerate((answers_doc.get("supply") or {}).get("routes") or (), 1):
        r_pieces = [_slug(str(p.get("term") if isinstance(p, dict) else p), "piece") for p in (route.get("pieces") or ())]
        from_t = str((route.get("from") or {}).get("term") or "source")
        to_t = str((route.get("to") or {}).get("term") or "destination")
        takes_s = _si(route.get("takes"))
        lo_s = round(max(1.0, takes_s * 0.8), 1) if takes_s else 2.5
        hi_s = round(max(lo_s + 1.0, takes_s * 1.4), 1) if takes_s else 6.5
        cap = sum(caps.get(p, 0) for p in r_pieces) or caps.get("*") or None
        period = _period_label(list(route.get("during") or ()), clock_phases)
        title = f"Feed route: {from_t} -> {to_t}"
        motions.append({
            "id": _unique_id(f"feed-{from_t}-{to_t}-{idx}"),
            "kind": "feed_route",
            "title": title,
            "period": period,
            "pieces": r_pieces,
            "targetKey": _slug(to_t, "route-target"),
            "points": 0,
            "rpContribution": None,
            "windowNote": None,
            "supplyCap": cap,
            "clearanceHeightM": None,
            "estCycleRangeS": [lo_s, hi_s],
            "ruleCitations": _citations(route),
            "summary": f"Transfer {', '.join(r_pieces) or 'pieces'} from {from_t} to {to_t}.",
        })

    # 3. Low-ceiling / ramp traversal regimes from field zones, things, and optional field geometry
    seen_traversal: set[str] = set()
    for zone in (answers_doc.get("field") or {}).get("zones") or ():
        z_term = str(zone.get("term") or "").strip()
        z_slug = _slug(z_term, "zone")
        top_h = _si(zone.get("top"))
        low_sz = None
        for sz in zone.get("sizes") or ():
            if str(sz.get("measure") or "").upper() in ("CLEARANCE", "HEIGHT"):
                val = sz.get("value") or {}
                h = _si(val.get("nominal")) or _si(val.get("most")) or _si(val.get("least"))
                if h is not None and 0.30 <= h <= 1.25:
                    low_sz = h
                    break
        clearance = top_h if (top_h is not None and 0.30 <= top_h <= 1.25) else low_sz
        is_trav = clearance is not None or any(tok in z_term.lower() for tok in ("arch", "trench", "tunnel", "under", "ramp", "bump", "bridge", "passage", "choke"))
        if is_trav and z_slug not in seen_traversal:
            seen_traversal.add(z_slug)
            motions.append({
                "id": _unique_id(f"traverse-{z_slug}"),
                "kind": "traversal",
                "title": f"Traverse {z_term or z_slug}",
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
                "summary": f"Field traversal regime '{z_term or z_slug}'" + (f" with {round(clearance, 3)} m vertical clearance." if clearance is not None else "."),
            })

    if field is not None:
        for it in getattr(field, "items", ()):
            of_str = str(getattr(it, "of", ""))
            of_slug = _slug(of_str.replace("zone.", "").replace("thing.", ""), "")
            if not of_slug or of_slug in seen_traversal:
                continue
            pieces_geom = getattr(it, "pieces", ()) or ()
            low_bands = [float(pc.band[1]) for pc in pieces_geom if getattr(pc, "band", None) and 0.30 <= float(pc.band[1]) <= 1.20]
            if low_bands or any(tok in of_str.lower() for tok in ("under-", "ramp", "arch", "trench", "bump")):
                seen_traversal.add(of_slug)
                clr = round(min(low_bands), 3) if low_bands else None
                motions.append({
                    "id": _unique_id(f"traverse-{of_slug}"),
                    "kind": "traversal",
                    "title": f"Traverse {of_slug}",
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
