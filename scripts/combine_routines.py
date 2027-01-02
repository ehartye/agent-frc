"""CP2 Automatic 1-Robot Routine Combination Discovery (agent-frc/cp2-routine-combinations@1).

Enumerates distinct 1-robot whole-match capability and schedule combinations from approved CP1
``analyze`` motions in ``motion-scope.json``, the pinned ``motions-catalog.json``, and
``scenario.json``. Synthesizes valid ``frc-design-kernel/concept@1`` bots and modular
``role-policy@1`` behaviors under ``<kickoff-dir>/combo-candidates/``, pre-screens physical
limits and volumetric capacity, evaluates all feasible combinations in Stage 1 (parallel Tier-1
``kinematic``), then confirms every Pareto-undominated combination plus top-scoring picks up to
``--top-k`` in Stage 2 (Tier-2 ``physics3d`` when MuJoCo is available and not overridden, else
``kinematic``). Never mixes Tier-1 and Tier-2 scores in one table.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import hashlib
import importlib.util
import itertools
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
from typing import Any

SCHEMA = "agent-frc/cp2-routine-combinations@1"
CONCEPT_SCHEMA = "frc-design-kernel/concept@1"
ROLE_POLICY_SCHEMA = "agent-frc/role-policy@1"
LOW_REACH_THRESHOLD_M = 1.05
MAX_ENUMERATED_COMBOS = 96
MAX_TOP_K = 6

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)


def _sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _rel_posix(target: Path, base_dir: Path) -> str:
    return Path(os.path.relpath(target.resolve(), base_dir.resolve())).as_posix()


def _pin_file(target: Path, relative_to_dir: Path) -> dict[str, str]:
    resolved = target.resolve()
    return {"file": _rel_posix(resolved, relative_to_dir), "sha256": _sha256_file(resolved)}


def _slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(text).lower()).strip("-") or "combo"


def _resolve_confirm_mode(requested: str | None) -> str:
    if requested == "kinematic":
        return "kinematic"
    if importlib.util.find_spec("mujoco") is not None:
        return "physics3d"
    return "kinematic"


def _flat_scoring_targets(scenario_doc: dict[str, Any]) -> list[dict[str, Any]]:
    raw = scenario_doc.get("scoringTargets") or {}
    out: list[dict[str, Any]] = []
    if isinstance(raw, dict):
        for val in raw.values():
            if isinstance(val, list):
                out.extend(x for x in val if isinstance(x, dict))
            elif isinstance(val, dict):
                out.append(val)
    elif isinstance(raw, list):
        out.extend(x for x in raw if isinstance(x, dict))
    return out


def _target_elevation_m(target: dict[str, Any]) -> float | None:
    for key in ("heightM", "elevationM", "targetZ", "zM", "z"):
        val = target.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val)):
            return float(val)
    for key in ("centerXYZ", "centerM", "targetXYZ", "positionM"):
        vec = target.get(key)
        if (
            isinstance(vec, list)
            and len(vec) >= 3
            and isinstance(vec[2], (int, float))
            and not isinstance(vec[2], bool)
        ):
            f = float(vec[2])
            if math.isfinite(f):
                return f
    return None


def _flatten_endgame_targets(scenario_doc: dict[str, Any]) -> list[dict[str, Any]]:
    raw = scenario_doc.get("endgameTargets")
    if isinstance(raw, dict):
        # Prefer one alliance bucket so symmetric BLUE/RED entries do not duplicate tiers.
        for pref in ("BLUE", "RED"):
            bucket = raw.get(pref)
            if isinstance(bucket, list) and bucket:
                return [x for x in bucket if isinstance(x, dict)]
            if isinstance(bucket, dict):
                return [bucket]
        out: list[dict[str, Any]] = []
        for val in raw.values():
            if isinstance(val, list):
                out.extend(x for x in val if isinstance(x, dict))
            elif isinstance(val, dict):
                out.append(val)
        return out
    if isinstance(raw, list):
        return [x for x in raw if isinstance(x, dict)]
    return []


def _endgame_target_reach_m(target: dict[str, Any]) -> float | None:
    for hk in ("minReachHeightM", "reachHeightM", "stepReachM", "heightM", "elevationM"):
        hv = target.get(hk)
        if isinstance(hv, (int, float)) and not isinstance(hv, bool) and math.isfinite(float(hv)) and float(hv) >= 0.0:
            return float(hv)
    for vk in ("targetXYZ", "centerXYZ", "positionM"):
        vec = target.get(vk)
        if (
            isinstance(vec, list)
            and len(vec) >= 3
            and isinstance(vec[2], (int, float))
            and not isinstance(vec[2], bool)
        ):
            f = float(vec[2])
            if math.isfinite(f) and f >= 0.0:
                return f
    return None


def _endgame_target_rank(target: dict[str, Any], fallback_idx: int) -> int:
    raw_rank = target.get("levelRank")
    if isinstance(raw_rank, (int, float)) and not isinstance(raw_rank, bool) and int(raw_rank) >= 1:
        return int(raw_rank)
    text = f"{target.get('key', '')} {target.get('id', '')} {' '.join(str(a) for a in (target.get('awardIds') or ()))}"
    m = re.search(r"(?:level|tier|rung|l)[-\s_]?(\d+)", text, re.IGNORECASE)
    if m:
        return max(1, int(m.group(1)))
    return fallback_idx


def _match_endgame_target(
    em: dict[str, Any],
    rank: int,
    eg_targets: list[dict[str, Any]],
) -> dict[str, Any] | None:
    if not eg_targets:
        return None
    citations = {str(c).strip().lower() for c in (em.get("ruleCitations") or ()) if isinstance(c, str) and c.strip()}
    if citations:
        for t in eg_targets:
            awards = {str(a).strip().lower() for a in (t.get("awardIds") or ()) if isinstance(a, str) and a.strip()}
            if awards and citations.intersection(awards):
                return t
    tkey = str(em.get("targetKey") or "").strip().lower()
    if tkey:
        for t in eg_targets:
            cand_keys = [str(t.get("key") or ""), str(t.get("id") or ""), *(str(k) for k in (t.get("ladderKeys") or ()))]
            if any(ck and (tkey == ck.lower() or _slugify(tkey) == _slugify(ck)) for ck in cand_keys):
                return t
    # Auto-period bonus motions should not fall back by rank onto non-AUTO climb targets.
    em_period = str(em.get("period") or "").strip().upper()
    period_eligible = [
        t for t in eg_targets
        if em_period != "AUTO" or "AUTO" in {str(p).upper() for p in (t.get("periods") or ())}
    ]
    for idx, t in enumerate(period_eligible, 1):
        if _endgame_target_rank(t, idx) == rank:
            return t
    return None


def _resolve_possession_limits(
    catalog_doc: dict[str, Any],
    scenario_doc: dict[str, Any],
    scenario_path: Path | None = None,
) -> dict[str, Any]:
    """Return {"global": int | None, "byPiece": dict[str, int]} from explicit fields or game_model."""
    by_piece: dict[str, int] = {}
    global_caps: list[int] = []

    for src in (catalog_doc.get("robotLimits") or {}, scenario_doc):
        raw_lim = src.get("inPlayPossessionLimit")
        if isinstance(raw_lim, (int, float)) and not isinstance(raw_lim, bool) and int(raw_lim) >= 1:
            global_caps.append(int(raw_lim))
        raw_map = src.get("inPlayPossessionLimits")
        if isinstance(raw_map, dict):
            for k, v in raw_map.items():
                if isinstance(v, (int, float)) and not isinstance(v, bool) and int(v) >= 1:
                    pk = _slugify(str(k).removeprefix("piece."))
                    by_piece[pk] = min(by_piece.get(pk, int(v)), int(v))

    if not global_caps and not by_piece and scenario_doc.get("season") or (
        not global_caps and not by_piece and scenario_doc.get("seasonSnapshot")
    ):
        try:
            from _kickoff_common import _si
            from game_model.answers import answers as gm_answers
            from game_model.installed import load_installed
            from game_model.snapshots import read_snapshot

            season_obj = None
            if scenario_doc.get("seasonSnapshot") and scenario_path is not None:
                snap = (scenario_path.resolve().parent / str(scenario_doc["seasonSnapshot"])).resolve()
                if snap.is_file():
                    season_obj = read_snapshot(snap)
            elif scenario_doc.get("season"):
                sname = str(scenario_doc["season"])
                if scenario_path is not None:
                    local_snap = (scenario_path.resolve().parent / sname / "snapshot.json").resolve()
                    if local_snap.is_file():
                        season_obj = read_snapshot(local_snap)
                if season_obj is None:
                    season_obj = load_installed(sname)

            if season_obj is not None:
                ans = gm_answers(season_obj)
                for row in ((ans.get("limits") or {}).get("piece_counts") or ()):
                    if not isinstance(row, dict):
                        continue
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
                    if m is None or m < 1:
                        continue
                    cap_i = int(round(m))
                    global_caps.append(cap_i)
                    for pc in (row.get("pieces") or ()):
                        term = pc.get("term") if isinstance(pc, dict) else (pc if isinstance(pc, str) else None)
                        if isinstance(term, str) and term.strip():
                            pk = _slugify(term.removeprefix("piece."))
                            by_piece[pk] = min(by_piece.get(pk, cap_i), cap_i)
        except (ImportError, OSError, ValueError, KeyError, RuntimeError, FileNotFoundError, TypeError):
            pass

    return {
        "global": min(global_caps) if global_caps else None,
        "byPiece": by_piece,
    }


def _target_pieces(target: dict[str, Any]) -> list[str]:
    pieces: list[str] = []
    for key in ("pieceKinds", "pieces"):
        raw = target.get(key)
        if isinstance(raw, list):
            for p in raw:
                if isinstance(p, str) and p.strip():
                    pieces.append(_slugify(p.removeprefix("piece.")))
    single = target.get("pieceKind") or target.get("piece")
    if isinstance(single, str) and single.strip():
        pieces.append(_slugify(single.removeprefix("piece.")))
    return list(dict.fromkeys(pieces))


def _parse_level_rank(motion: dict[str, Any], fallback_idx: int) -> int:
    text = f"{motion.get('id', '')} {motion.get('title', '')}"
    m = re.search(r"(?:level|tier|rung|l)[-\s_]?(\d+)", text, re.IGNORECASE)
    if m:
        return max(1, int(m.group(1)))
    if re.search(r"\b(high|deep|top)\b", text, re.IGNORECASE):
        return max(2, fallback_idx)
    if re.search(r"\b(low|shallow|base|park)\b", text, re.IGNORECASE):
        return 1
    return fallback_idx


def _extract_motion_dimensions(
    scope_doc: dict[str, Any],
    catalog_doc: dict[str, Any],
    scenario_doc: dict[str, Any],
    *,
    scenario_path: Path | None = None,
) -> dict[str, Any]:
    catalog_by_id = {
        str(m["id"]): m
        for m in (catalog_doc.get("motions") or ())
        if isinstance(m, dict) and m.get("id")
    }
    analyzed: list[dict[str, Any]] = []
    for dec in scope_doc.get("decisions") or ():
        if not isinstance(dec, dict) or dec.get("disposition") != "analyze":
            continue
        mid = str(dec.get("motionId") or "").strip()
        if mid in catalog_by_id:
            analyzed.append(catalog_by_id[mid])
        elif mid:
            analyzed.append({"id": mid, "kind": "scoring", "title": mid, "pieces": []})

    scoring_motions = [m for m in analyzed if m.get("kind") == "scoring"]
    feed_motions = [m for m in analyzed if m.get("kind") == "feed_route"]
    traversal_motions = [m for m in analyzed if m.get("kind") == "traversal"]
    endgame_motions = [m for m in analyzed if m.get("kind") == "endgame"]

    piece_order: list[str] = []
    for m in scoring_motions:
        for p in m.get("pieces") or ():
            pid = _slugify(str(p).removeprefix("piece."))
            if pid and pid not in piece_order:
                piece_order.append(pid)

    targets = _flat_scoring_targets(scenario_doc)
    if not piece_order:
        for t in targets:
            for pid in _target_pieces(t):
                if pid not in piece_order:
                    piece_order.append(pid)
    if not piece_order:
        for p in catalog_doc.get("pieces") or ():
            if isinstance(p, dict) and p.get("id"):
                pid = _slugify(str(p["id"]))
                if pid not in piece_order:
                    piece_order.append(pid)
    if not piece_order:
        piece_order = ["game-piece"]

    target_elevs = [e for e in (_target_elevation_m(t) for t in targets) if e is not None]
    motion_elevs = [
        float(m["clearanceHeightM"])
        for m in scoring_motions
        if isinstance(m.get("clearanceHeightM"), (int, float)) and math.isfinite(float(m["clearanceHeightM"]))
    ]
    all_elevs = target_elevs + motion_elevs
    has_elevated_targets = any(e > LOW_REACH_THRESHOLD_M for e in all_elevs)
    has_low_targets = any(e <= LOW_REACH_THRESHOLD_M for e in target_elevs) if target_elevs else any(
        e <= LOW_REACH_THRESHOLD_M for e in motion_elevs
    )
    max_target_elev_m = round(max(all_elevs), 4) if all_elevs else None
    min_target_elev_m = round(min(all_elevs), 4) if all_elevs else None

    target_modes_by_piece: dict[str, set[str]] = {}
    target_elevs_by_piece: dict[str, list[float]] = {}
    for t in targets:
        t_mode = str(t.get("mode") or "").strip().lower()
        t_elev = _target_elevation_m(t)
        for pid in _target_pieces(t):
            if t_mode:
                target_modes_by_piece.setdefault(pid, set()).add(t_mode)
            if t_elev is not None:
                target_elevs_by_piece.setdefault(pid, []).append(t_elev)

    has_ferry_xy = any(t.get("ferryXY") is not None for t in targets)
    has_banking = bool(
        feed_motions
        or scenario_doc.get("bankingTargets")
        or scenario_doc.get("activeWindows")
        or has_ferry_xy
    )

    low_clearances = [
        float(m["clearanceHeightM"])
        for m in traversal_motions
        if isinstance(m.get("clearanceHeightM"), (int, float))
        and math.isfinite(float(m["clearanceHeightM"]))
        and 0.30 <= float(m["clearanceHeightM"]) <= LOW_REACH_THRESHOLD_M
    ]
    low_clearance_limit_m = round(min(low_clearances), 3) if low_clearances else None

    eg_targets = _flatten_endgame_targets(scenario_doc)
    endgame_tiers: list[dict[str, Any]] = []
    seen_tier_keys: set[tuple[int, float]] = set()
    for idx, em in enumerate(endgame_motions, 1):
        rank = _parse_level_rank(em, idx)
        matched_target = _match_endgame_target(em, rank, eg_targets)
        em_period = str(em.get("period") or "").strip().upper()
        # Skip auto-period bonuses that do not map to any modeled endgame target.
        if eg_targets and em_period == "AUTO" and matched_target is None:
            continue
        if matched_target is not None:
            rank = _endgame_target_rank(matched_target, rank)
            matched_h = _endgame_target_reach_m(matched_target)
            reach_m = round(matched_h, 4) if matched_h is not None else round(min(1.6, 0.35 + 0.40 * (rank - 1)), 4)
        else:
            # Never fall back to overhead clearanceHeightM for endgame reach.
            explicit_h = em.get("minReachHeightM") if em.get("minReachHeightM") is not None else em.get("reachHeightM")
            if isinstance(explicit_h, (int, float)) and not isinstance(explicit_h, bool) and math.isfinite(float(explicit_h)) and float(explicit_h) >= 0.0:
                reach_m = round(float(explicit_h), 4)
            else:
                reach_m = round(min(1.6, 0.35 + 0.40 * (rank - 1)), 4)
        dedup_key = (rank, reach_m)
        if dedup_key in seen_tier_keys:
            continue
        seen_tier_keys.add(dedup_key)
        pts = float(em.get("points") or 0.0)
        if pts <= 0.0 and matched_target is not None:
            pbp = matched_target.get("pointsByPeriod") or {}
            if isinstance(pbp, dict) and pbp:
                pts = max(float(v) for v in pbp.values() if isinstance(v, (int, float)))
        endgame_tiers.append({
            "id": _slugify(str(em.get("id") or f"climb-l{rank}")),
            "title": str(em.get("title") or f"Climb L{rank}"),
            "levelRank": rank,
            "minReachHeightM": reach_m,
            "points": pts,
        })
    endgame_tiers.sort(key=lambda t: (t["levelRank"], t["minReachHeightM"], -t["points"], t["id"]))

    pieces_meta: dict[str, dict[str, Any]] = {}
    for p in catalog_doc.get("pieces") or ():
        if isinstance(p, dict) and p.get("id"):
            pieces_meta[_slugify(str(p["id"]))] = p

    scoring_pts = [
        float(m["points"])
        for m in scoring_motions
        if isinstance(m.get("points"), (int, float)) and not isinstance(m.get("points"), bool) and float(m["points"]) > 0
    ]
    avg_cycle_pts = round(sum(scoring_pts) / len(scoring_pts), 2) if scoring_pts else 2.5
    raw_eg_win = (catalog_doc.get("clock") or {}).get("endgameWindowS")
    endgame_window_s = (
        float(raw_eg_win)
        if isinstance(raw_eg_win, (int, float)) and not isinstance(raw_eg_win, bool) and float(raw_eg_win) > 0
        else 18.0
    )
    possession_limits = _resolve_possession_limits(catalog_doc, scenario_doc, scenario_path=scenario_path)

    return {
        "analyzedCount": len(analyzed),
        "scoringMotions": scoring_motions,
        "feedMotions": feed_motions,
        "traversalMotions": traversal_motions,
        "endgameMotions": endgame_motions,
        "pieceTypes": piece_order,
        "piecesMeta": pieces_meta,
        "scoringTargets": targets,
        "hasElevatedTargets": has_elevated_targets,
        "hasLowTargets": has_low_targets,
        "maxTargetElevationM": max_target_elev_m,
        "minTargetElevationM": min_target_elev_m,
        "targetModesByPiece": target_modes_by_piece,
        "targetElevsByPiece": target_elevs_by_piece,
        "hasBanking": has_banking,
        "lowClearanceLimitM": low_clearance_limit_m,
        "endgameTiers": endgame_tiers,
        "endgameWindowS": endgame_window_s,
        "avgCyclePts": avg_cycle_pts,
        "possessionLimits": possession_limits,
        "nativeAreas": [
            str(a).strip()
            for a in (scenario_doc.get("nativeAreas") or ())
            if isinstance(a, str) and str(a).strip()
        ],
        "robotLimits": catalog_doc.get("robotLimits") or {},
    }


def _build_signature_id(clearance: str, elevation: str, pieces: list[str], banking: bool, endgame: str, climb_tier: str | None) -> str:
    parts: list[str] = []
    if clearance in ("low", "tall"):
        parts.append(clearance)
    if elevation in ("low-reach", "full-elevation"):
        parts.append(elevation)
    if len(pieces) > 1:
        parts.append("multi-piece")
    elif pieces:
        parts.append(pieces[0])
    if banking:
        parts.append("bank")
    if endgame == "climb":
        parts.append(climb_tier or "climb")
    else:
        parts.append("no-climb")
    return "+".join(parts)


def enumerate_routine_combinations(
    scope_doc: dict[str, Any],
    catalog_doc: dict[str, Any],
    scenario_doc: dict[str, Any],
    *,
    scenario_path: Path | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Enumerate distinct 1-robot whole-match capability and schedule combinations."""
    dims = _extract_motion_dimensions(scope_doc, catalog_doc, scenario_doc, scenario_path=scenario_path)
    piece_types: list[str] = dims["pieceTypes"]

    # Non-empty subsets of analyzed piece types (singletons + multi-piece combinations when >= 2)
    piece_sets: list[list[str]] = []
    max_r = min(len(piece_types), 3)
    for r in range(1, max_r + 1):
        for subset in itertools.combinations(piece_types, r):
            piece_sets.append(list(subset))

    elevation_regimes = ["low-reach", "full-elevation"] if dims["hasElevatedTargets"] else ["standard"]
    schedule_modes = ["scoring-only", "score-plus-bank"] if dims["hasBanking"] else ["scoring-only"]
    clearance_modes = ["low", "tall"] if dims["lowClearanceLimitM"] is not None else ["standard"]
    endgame_options: list[dict[str, Any] | None] = [None, *dims["endgameTiers"]]

    specs: list[dict[str, Any]] = []
    for p_set, elev, sched, clr, eg in itertools.product(
        piece_sets, elevation_regimes, schedule_modes, clearance_modes, endgame_options
    ):
        has_bank = sched == "score-plus-bank"
        endgame_kind = "climb" if eg is not None else "no-climb"
        climb_tier = f"l{eg['levelRank']}" if eg is not None else None
        sig_id = _build_signature_id(clr, elev, p_set, has_bank, endgame_kind, climb_tier)
        combo_id = _slugify(f"{'-'.join(p_set)}-{elev}-{sched}-{clr}-{climb_tier or 'no-climb'}")
        feature_count = (
            len(p_set)
            + (1 if elev == "full-elevation" else 0)
            + (1 if has_bank else 0)
            + (eg["levelRank"] if eg is not None else 0)
        )
        title_parts = [
            "/".join(p_set),
            elev.replace("-", " "),
            "bank+score" if has_bank else "score-only",
            "low-clearance" if clr == "low" else ("tall" if clr == "tall" else "standard-height"),
            f"climb L{eg['levelRank']}" if eg is not None else "no-climb",
        ]
        routine_schedule = {
            "auto": f"Score {'+'.join(p_set)} ({elev})",
            "openWindow": f"Cycle {'+'.join(p_set)} ({elev})",
            "closedWindow": "Bank/ferry staging pieces" if has_bank else "Hold onboard / position",
            "endgame": eg["title"] if eg is not None else "Continue scoring cycle",
        }
        specs.append({
            "id": combo_id,
            "title": " · ".join(title_parts),
            "pieces": p_set,
            "elevationRegime": elev,
            "scheduleMode": sched,
            "banking": has_bank,
            "clearanceMode": clr,
            "lowClearance": clr == "low",
            "endgameTier": eg,
            "featureCount": feature_count,
            "routineSchedule": routine_schedule,
            "capabilitySignature": {
                "id": sig_id,
                "clearance": clr if clr in ("low", "tall") else "any",
                "elevation": elev,
                "pieces": list(p_set),
                "banking": has_bank,
                "endgame": endgame_kind,
                "climbTier": climb_tier,
                "levelRank": eg["levelRank"] if eg is not None else 0,
            },
        })

    if len(specs) > MAX_ENUMERATED_COMBOS:
        # Preserve single-piece and all-piece extremes deterministically.
        prioritized = sorted(
            specs,
            key=lambda s: (
                0 if len(s["pieces"]) in (1, len(piece_types)) else 1,
                s["featureCount"],
                s["id"],
            ),
        )
        specs = prioritized[:MAX_ENUMERATED_COMBOS]
    return specs, dims


def _piece_volume_m3(piece_meta: dict[str, Any] | None) -> float:
    narrow_mm = (piece_meta or {}).get("narrowMm")
    if isinstance(narrow_mm, (int, float)) and float(narrow_mm) > 1.0:
        d = float(narrow_mm) / 1000.0
    else:
        d = 0.15
    shape = str((piece_meta or {}).get("shape") or "SPHERE").upper()
    if "SPHERE" in shape or "BALL" in shape:
        return (4.0 / 3.0) * math.pi * (d / 2.0) ** 3
    if "CYL" in shape or "DISC" in shape:
        return math.pi * (d / 2.0) ** 2 * max(0.04, d * 0.45)
    return d ** 3


def _build_bot_and_behavior(
    spec: dict[str, Any],
    dims: dict[str, Any],
    catalog_doc: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, Any], str | None]:
    """Synthesize a concept@1 bot doc and role-policy@1 behavior doc plus optional prune reason."""
    limits = dims["robotLimits"]
    max_mass_kg = float(limits.get("maxMassKg") or 52.16)
    max_perim_m = float(limits.get("maxPerimeterM") or 3.048)
    start_h_m = float(limits.get("startHeightM") or 1.067)
    raw_in_play_h = limits.get("inPlayHeightM")
    in_play_h_m = (
        float(raw_in_play_h)
        if isinstance(raw_in_play_h, (int, float))
        and not isinstance(raw_in_play_h, bool)
        and math.isfinite(float(raw_in_play_h))
        and float(raw_in_play_h) > 0.0
        else None
    )
    max_target_z = float(dims.get("maxTargetElevationM") or 0.0)

    # Frame sized inside max perimeter minus bumper band.
    bumper_m = 0.0762
    max_side = max(0.45, min(0.76, (max_perim_m / 4.0) - 0.03))
    frame_len_m = round(max_side, 3)
    frame_wid_m = round(max(0.45, max_side - 0.04), 3)

    if spec["lowClearance"] and dims["lowClearanceLimitM"] is not None:
        ceiling_m = float(dims["lowClearanceLimitM"])
        stowed_h_m = round(ceiling_m - 0.045, 3)
        if stowed_h_m < 0.30:
            return {}, {}, f"low_clearance_below_min_height ({stowed_h_m:.3f} m < 0.300 m)"
    elif spec["clearanceMode"] == "tall":
        stowed_h_m = round(min(start_h_m - 0.05, max(0.72, start_h_m * 0.85)), 3)
    else:
        stowed_h_m = round(min(start_h_m - 0.05, 0.72), 3)

    if spec["elevationRegime"] == "low-reach":
        cap_h = min(in_play_h_m, LOW_REACH_THRESHOLD_M) if in_play_h_m is not None else LOW_REACH_THRESHOLD_M
        max_h_m = round(min(cap_h, max(stowed_h_m, 0.98)), 3)
        if dims["hasElevatedTargets"] and not dims["hasLowTargets"]:
            return {}, {}, "no_low_reach_scoring_target (all scoring targets exceed 1.05 m)"
    elif spec["elevationRegime"] == "full-elevation":
        target_need_h = max(1.95, max_target_z + 0.15)
        if in_play_h_m is not None:
            max_h_m = round(max(stowed_h_m + 0.05, min(in_play_h_m, target_need_h)), 3)
        else:
            max_h_m = round(min(3.0, max(stowed_h_m + 0.05, target_need_h)), 3)
    else:
        cap_h = in_play_h_m if in_play_h_m is not None else max(start_h_m, 1.5)
        max_h_m = round(max(stowed_h_m + 0.05, min(cap_h, 1.35)), 3)

    # Volumetric capacity check bounded by native in-play possession limits when known.
    poss = dims.get("possessionLimits") or {}
    poss_global = poss.get("global")
    poss_by_piece = poss.get("byPiece") or {}
    usable_vol_m3 = 0.55 * frame_len_m * frame_wid_m * max(0.18, stowed_h_m - 0.14)
    capacity_map: dict[str, Any] = {}
    cap_values: list[int] = []
    for pid in spec["pieces"]:
        pm = dims["piecesMeta"].get(pid)
        p_vol = max(1e-5, _piece_volume_m3(pm))
        max_fit = int(usable_vol_m3 // p_vol)
        if max_fit < 1:
            return {}, {}, f"volumetric_capacity_exceeded ({pid} does not fit inside {stowed_h_m:.2f} m envelope)"
        cap_val = max(1, min(12 if p_vol < 0.004 else 3, max_fit))
        piece_limit = poss_by_piece.get(pid)
        if piece_limit is None:
            piece_limit = poss_global
        if isinstance(piece_limit, int) and piece_limit >= 1:
            cap_val = min(cap_val, piece_limit)
            cap_basis = f"Bounded by native in-play possession limit ({piece_limit}) and volumetric envelope."
        else:
            cap_basis = f"Synthesized volumetric estimate inside {frame_len_m:.2f}x{frame_wid_m:.2f}x{stowed_h_m:.2f} m envelope."
        cap_values.append(cap_val)
        capacity_map[pid] = {
            "value": cap_val,
            "unit": "pieces",
            "label": "assumed",
            "basis": cap_basis,
        }

    # Output kind per piece: match scoring target mode when declared, else fall back to piece size heuristic.
    modes_by_piece = dims.get("targetModesByPiece") or {}
    elevs_by_piece = dims.get("targetElevsByPiece") or {}
    has_elev_supply = bool(catalog_doc.get("supplyContext"))
    release_h = round(min(max_h_m, max(0.45, stowed_h_m * 0.85)), 3)
    inputs: list[dict[str, Any]] = []
    outputs: list[dict[str, Any]] = []
    for idx, pid in enumerate(spec["pieces"]):
        face = "front" if idx == 0 else "back"
        pm = dims["piecesMeta"].get(pid) or {}
        narrow_mm = pm.get("narrowMm")
        piece_dim_m = (float(narrow_mm) / 1000.0) if isinstance(narrow_mm, (int, float)) and float(narrow_mm) > 1.0 else 0.18
        piece_modes = modes_by_piece.get(pid) or set()
        if piece_modes:
            piece_ranged = any(m in ("ranged", "shoot") for m in piece_modes)
        else:
            piece_ranged = (narrow_mm or 160) <= 180 and spec["elevationRegime"] != "low-reach"

        # Cover floor pickup radius/drop height and elevated station/chute pickup band when supply context exists.
        acq_floor_m = max(0.45, piece_dim_m + 0.15)
        acq_max_m = round(max(acq_floor_m, 1.45 if (has_elev_supply or not piece_ranged) else acq_floor_m), 3)

        inputs.append({
            "id": f"intake-{pid}",
            "face": face,
            "width": {"value": round(min(frame_wid_m - 0.08, 0.54), 3), "unit": "m", "label": "assumed", "basis": "Synthesized intake width."},
            "extension": {"value": 0.16, "unit": "m", "label": "assumed", "basis": "Synthesized intake extension."},
            "pieces": [pid],
            "headingTolerance": {"value": 35, "unit": "deg", "label": "assumed", "basis": "Synthesized intake heading tolerance."},
            "acquireHeight": {"min": 0, "max": acq_max_m, "unit": "m", "label": "assumed", "basis": "Floor and station pickup band sized to piece diameter."},
            "secondsPerPiece": {"value": 0.45, "unit": "s", "label": "assumed", "basis": "Synthesized pickup cadence."},
            "requiresStop": False,
        })
        if piece_ranged:
            outputs.append({
                "id": f"out-{pid}",
                "face": face,
                "kind": "ranged",
                "pieces": [pid],
                "secondsPerPiece": {"value": 0.45, "unit": "s", "label": "assumed", "basis": "Synthesized ranged release cadence."},
                "requiresStop": False,
                "successFraction": {"value": 0.85, "unit": "1", "label": "assumed", "basis": "Synthesized stationary accuracy."},
                "ranged": {
                    "releaseHeight": {"value": release_h, "unit": "m", "label": "assumed", "basis": "Synthesized release height."},
                    "launchSpeed": {"min": 5.0, "max": 10.5, "unit": "m/s", "label": "assumed", "basis": "Synthesized launch speed band."},
                    "elevation": {"min": 25, "max": 68, "unit": "deg", "label": "assumed", "basis": "Synthesized hood angle range."},
                    "elevationSlew": {"value": 90, "unit": "deg/s", "label": "assumed", "basis": "Synthesized hood slew rate."},
                    "aimTolerance": {"value": 4, "unit": "deg", "label": "assumed", "basis": "Synthesized azimuth tolerance."},
                    "firesWhileMoving": {
                        "maxRobotSpeed": {"value": 2.0, "unit": "m/s", "label": "assumed", "basis": "Synthesized moving-shot speed cap."},
                        "successFraction": {"value": 0.68, "unit": "1", "label": "assumed", "basis": "Synthesized moving-shot accuracy."},
                    },
                },
            })
        else:
            p_elevs = elevs_by_piece.get(pid) or []
            rel_min_m = round(min(0.20, max(0.0, min(p_elevs) - 0.05)), 3) if p_elevs else 0.20
            rel_max_m = round(max(rel_min_m + 0.15, max_h_m), 3)
            outputs.append({
                "id": f"out-{pid}",
                "face": face,
                "kind": "place",
                "pieces": [pid],
                "secondsPerPiece": {"value": 0.45, "unit": "s", "label": "assumed", "basis": "Synthesized placement cadence."},
                "requiresStop": True,
                "successFraction": {"value": 0.92, "unit": "1", "label": "assumed", "basis": "Synthesized placement reliability."},
                "place": {
                    "standOff": {"min": 0.04, "max": 0.28, "unit": "m", "label": "assumed", "basis": "Synthesized placement stand-off."},
                    "headingTolerance": {"value": 15, "unit": "deg", "label": "assumed", "basis": "Synthesized alignment tolerance."},
                    "releaseHeight": {"min": rel_min_m, "max": rel_max_m, "unit": "m", "label": "assumed", "basis": "Synthesized vertical placement reach."},
                    "liftRate": {"value": 1.6, "unit": "m/s", "label": "assumed", "basis": "Synthesized elevator rate."},
                },
            })

    mass_hi = round(max(20.0, max_mass_kg - 0.5), 2)
    mass_lo = round(max(15.0, mass_hi - 8.0), 2)
    bot_doc: dict[str, Any] = {
        "schema": CONCEPT_SCHEMA,
        "id": spec["id"],
        "name": spec["title"],
        "basis": f"Auto-synthesized CP2 routine-combination candidate ({spec['capabilitySignature']['id']}).",
        "body": {
            "frameLength": {"value": frame_len_m, "unit": "m", "label": "assumed", "basis": "Synthesized within max perimeter."},
            "frameWidth": {"value": frame_wid_m, "unit": "m", "label": "assumed", "basis": "Synthesized within max perimeter."},
            "bumper": {"value": bumper_m, "unit": "m", "label": "assumed", "basis": "Standard bumper allowance."},
            "stowedHeight": {"value": stowed_h_m, "unit": "m", "label": "assumed", "basis": "Envelope clearance regime."},
            "maxHeight": {"value": max_h_m, "unit": "m", "label": "required", "basis": "Elevation regime height cap."},
            "maxReach": {"value": 0.20, "unit": "m", "label": "assumed", "basis": "Synthesized intake/placer extension."},
            "frameProfile": {"kind": "rear-chamfer", "shortSideFractions": [0.1, 0.1]},
        },
        "mass": {"min": mass_lo, "max": mass_hi, "unit": "kg", "label": "assumed", "basis": "Synthesized below catalog mass limit."},
        "drive": {
            "type": "swerve",
            "topSpeed": {"value": 4.4, "unit": "m/s", "label": "assumed", "basis": "Synthesized nominal swerve speed."},
            "accel": {"value": 6.0, "unit": "m/s2", "label": "assumed", "basis": "Synthesized nominal swerve accel."},
            "rotation": {"value": 360, "unit": "deg/s", "label": "assumed", "basis": "Synthesized nominal rotation cap."},
        },
        "inputs": inputs,
        "storage": {
            "capacity": capacity_map,
            "transferTime": {"value": 0.4, "unit": "s", "label": "assumed", "basis": "Synthesized internal transfer time."},
        },
        "outputs": outputs,
        "concurrency": {"intakeWhileScoring": not any(out.get("kind") == "place" for out in outputs)},
    }

    eg = spec["endgameTier"]
    fill_target = max(1, min(cap_values)) if cap_values else 1
    behaviors: list[dict[str, Any]] = [
        {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": fill_target}},
        {"module": "score_target", "priority": 3.0, "params": {"min_batch": 1, "when_closed": "defer", "stage_lead_s": 2.0}},
    ]
    if spec["banking"]:
        behaviors.append({"module": "ferry_stock", "priority": 2.5, "params": {}})
    if eg is not None:
        climb_h = max(0.05, float(eg["minReachHeightM"]))
        if climb_h > max_h_m + 1e-6:
            return {}, {}, f"endgame_reach_exceeds_max_height ({climb_h:.3f} m > {max_h_m:.3f} m)"
        bot_doc["endgame"] = {
            "climbTime": {"value": round(3.0 + 2.0 * eg["levelRank"], 1), "unit": "s", "label": "assumed", "basis": "Synthesized climb duration."},
            "reachHeight": {"value": round(climb_h, 4), "unit": "m", "label": "assumed", "basis": "Synthesized endgame reach height."},
            "liftHeight": {"value": round(min(climb_h, max(0.05, climb_h * 0.75)), 4), "unit": "m", "label": "assumed", "basis": "Synthesized endgame lift height."},
        }
        eg_win_s = float(dims.get("endgameWindowS") or 18.0)
        start_rem_s = round(min(20.0, max(12.0, eg_win_s)), 1)
        behaviors.append({
            "module": "endgame_climb",
            "priority": 5.0,
            "params": {
                "start_remaining_s": start_rem_s,
                "expected_points": float(eg.get("points") or 0.0),
                "cycle_points": float(dims.get("avgCyclePts") or 2.5),
            },
        })

    native_areas = dims.get("nativeAreas") or []
    stock_selector: dict[str, Any] = {"module": "nearest"}
    if native_areas:
        stock_selector["areas"] = {
            area_id: {"priority": 1.0, "max_route_m": 28.0}
            for area_id in native_areas
        }

    beh_doc: dict[str, Any] = {
        "schema": ROLE_POLICY_SCHEMA,
        "format": 1,
        "label": spec["id"],
        "stock_selector": stock_selector,
        "behaviors": behaviors,
        "arbiter": {"decision_interval_s": 0.25, "commitment_s": 0.5},
    }
    return bot_doc, beh_doc, None


def _batch_compile_concept_bots(bot_paths: list[Path]) -> dict[str, str | None]:
    """Validate synthesized concept@1 JSONs via scripts/concept-bot.mjs compileConceptBot."""
    if not bot_paths:
        return {}
    bot_module = (Path(_SCRIPT_DIR) / "concept-bot.mjs").resolve().as_uri()
    js = (
        f"import {{readFileSync}} from 'node:fs';"
        f"import {{compileConceptBot}} from {json.dumps(bot_module)};"
        f"const files = JSON.parse(process.argv[1]);"
        f"const out = {{}};"
        f"for (const f of files) {{"
        f"  try {{ compileConceptBot(JSON.parse(readFileSync(f, 'utf8'))); out[f] = null; }}"
        f"  catch (e) {{ out[f] = e.message; }}"
        f"}}"
        f"console.log(JSON.stringify(out));"
    )
    res = subprocess.run(
        ["node", "--input-type=module", "-e", js, json.dumps([str(p) for p in bot_paths])],
        capture_output=True, text=True, check=False,
    )
    if res.returncode != 0:
        raise RuntimeError(f"compileConceptBot batch validation failed: {res.stderr.strip() or res.stdout.strip()}")
    return json.loads(res.stdout)


def compute_pareto_frontier_ids(candidates: list[dict[str, Any]]) -> set[str]:
    """Return IDs undominated under maximizing (meanSoloPts, endgamePts, -featureCount, lowClearance)."""
    def _vec(c: dict[str, Any]) -> tuple[float, float, float, float]:
        return (
            float(c.get("screenMeanSoloPts", c.get("totalSoloPts", 0.0))),
            float(c.get("screenEndgamePts", c.get("endgamePts", 0.0))),
            -float(c.get("featureCount", 0)),
            1.0 if c.get("lowClearance") else 0.0,
        )

    vecs = {str(c["id"]): _vec(c) for c in candidates}
    undominated: set[str] = set()
    for cid, v in vecs.items():
        dominated = False
        for oid, ov in vecs.items():
            if oid == cid:
                continue
            if all(ov[k] >= v[k] - 1e-9 for k in range(4)) and any(ov[k] > v[k] + 1e-9 for k in range(4)):
                dominated = True
                break
        if not dominated:
            undominated.add(cid)
    return undominated


def _pick_solo_bot_id(scenario_doc: dict[str, Any]) -> str:
    robots = scenario_doc.get("robots") or ()
    for r in robots:
        if isinstance(r, dict) and str(r.get("alliance") or "").upper() == "BLUE" and r.get("id"):
            return str(r["id"])
    for r in robots:
        if isinstance(r, dict) and r.get("id"):
            return str(r["id"])
    return "B1"


def _scenario_uses_preload(scenario_doc: dict[str, Any]) -> bool:
    raw = scenario_doc.get("preload")
    if isinstance(raw, str):
        return raw.strip().lower() not in ("", "none", "false")
    return bool(raw)


def _run_combo_eval_task(task: dict[str, Any]) -> dict[str, Any]:
    """Top-level picklable worker executing one solo routine-combination evaluation."""
    from concept_rehearsal import _load_scenario_and_run
    from concept_rehearsal_coaching import bottleneck_hint_from_buckets

    solo_id = task["soloBotId"]
    trace = _load_scenario_and_run(
        Path(task["scenarioPath"]),
        task["mode"],
        task.get("seconds"),
        [],
        [f"{solo_id}={task['botPath']}"],
        task["seed"],
        [f"{solo_id}={task['behaviorPath']}"],
        [],
        None,
        solo_bot_id=solo_id,
        preload_mode_override="season" if task.get("useSeasonPreload") else None,
        save_frames=bool(task.get("saveFrames", False)),
        reuse_static=True,
    )
    summary = trace.get("summary") or {}
    total_pts = float(summary.get("blueMatchPoints") or 0.0)
    raw_endgame_pts = summary.get("blueEndgamePoints")
    if raw_endgame_pts is None:
        raw_endgame_pts = summary.get("endgamePoints")
    if raw_endgame_pts is not None:
        endgame_pts = float(raw_endgame_pts)
    else:
        climbs_map = summary.get("climbs") or {}
        solo_climbs = climbs_map.get(solo_id) if isinstance(climbs_map, dict) else None
        climb_awards = {
            str(c.get("awardId"))
            for c in (solo_climbs or ())
            if isinstance(c, dict) and c.get("awardId")
        }
        mp_lines = ((summary.get("matchPointLines") or {}).get("BLUE")) or ()
        if climb_awards and mp_lines:
            endgame_pts = sum(
                float(ln.get("si") or 0.0)
                for ln in mp_lines
                if isinstance(ln, dict) and str(ln.get("row") or "") in climb_awards
            )
        elif climb_awards:
            aw_lines = ((summary.get("awardLines") or {}).get("BLUE")) or {}
            endgame_pts = sum(float(aw_lines.get(aid) or 0.0) for aid in climb_awards)
        else:
            endgame_pts = 0.0
    cycle_pts = total_pts - endgame_pts
    buckets_all = summary.get("timeBuckets") or {}
    buckets = buckets_all.get(solo_id) if isinstance(buckets_all.get(solo_id), dict) else {}
    raw_banked = summary.get("blueBankedCount")
    if raw_banked is None:
        raw_banked = summary.get("bankedOrFerriedCount")
    if raw_banked is not None:
        banked = int(round(float(raw_banked)))
    else:
        bc = (summary.get("bankedCounts") or {}).get(solo_id, 0)
        fc = (summary.get("ferryCounts") or {}).get(solo_id, 0)
        banked = int(round(float(bc or 0) + float(fc or 0)))
    placed_cnt = int(round(float((summary.get("placedCounts") or {}).get(solo_id, 0) or 0)))
    hint = bottleneck_hint_from_buckets(buckets, None)
    return {
        "comboId": task["comboId"],
        "seed": task["seed"],
        "mode": str(summary.get("mode") or task["mode"]),
        "totalSoloPts": total_pts,
        "endgamePts": endgame_pts,
        "cyclePts": cycle_pts,
        "bankedOrFerriedCount": banked,
        "placedCount": placed_cnt,
        "timeBuckets": buckets,
        "bottleneckHint": hint,
        "trace": trace if task.get("saveFrames") else None,
    }


def _prune_stale_cp2_combo_runs(replay_dir: Path, keep_ids: set[str]) -> None:
    manifest_path = replay_dir / "manifest.json"
    if not manifest_path.is_file():
        return
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return
    runs = manifest.get("runs")
    if not isinstance(runs, list):
        return
    kept_runs = [
        r for r in runs
        if not (isinstance(r, dict) and str(r.get("id") or "").startswith("cp2-combo-") and str(r.get("id")) not in keep_ids)
    ]
    manifest["runs"] = kept_runs
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
    referenced: set[str] = set()
    for r in kept_runs:
        if isinstance(r, dict):
            for key in ("trace", "native"):
                val = r.get(key)
                if isinstance(val, str) and val:
                    referenced.add(val)
    for pattern in ("*.trace.json", "*.trace.json.gz", "*.native.json"):
        for fp in replay_dir.glob(pattern):
            if fp.is_file() and fp.name not in referenced:
                fp.unlink()


def _aggregate_combo_rows(rows: list[dict[str, Any]]) -> dict[str, Any]:
    totals = [float(r["totalSoloPts"]) for r in rows]
    ends = [float(r["endgamePts"]) for r in rows]
    cycles = [float(r["cyclePts"]) for r in rows]
    n = len(totals)
    mean_t = sum(totals) / n
    se_t = math.sqrt(sum((x - mean_t) ** 2 for x in totals) / (n - 1) / n) if n >= 2 else 0.0
    rep = rows[0]
    return {
        "totalSoloPts": round(mean_t, 2),
        "sePts": round(se_t, 2),
        "endgamePts": round(sum(ends) / n, 2),
        "cyclePts": round(sum(cycles) / n, 2),
        "bankedOrFerriedCount": int(round(sum(int(r.get("bankedOrFerriedCount", 0)) for r in rows) / n)),
        "placedCount": int(round(sum(int(r.get("placedCount", 0)) for r in rows) / n)),
        "timeBuckets": rep.get("timeBuckets") or {},
        "bottleneckHint": rep.get("bottleneckHint") or "",
        "mode": rep.get("mode") or "kinematic",
    }


def discover_routine_combinations(
    motion_scope_path: Path,
    scenario_path: Path,
    *,
    catalog_path: Path | None = None,
    replays_dir: Path | None = None,
    top_k: int = 4,
    screen_seeds: int = 2,
    confirm_mode: str = "auto",
    workers: int | None = None,
    out_path: Path | None = None,
    eval_fn: Any = None,
) -> dict[str, Any]:
    """Run full CP2 two-stage automatic 1-robot routine combination discovery."""
    scope_abs = motion_scope_path.resolve()
    scenario_abs = scenario_path.resolve()
    kickoff_dir = scope_abs.parent
    out_abs = out_path.resolve() if out_path is not None else (kickoff_dir / "cp2-routine-combinations.json")
    out_dir = out_abs.parent

    scope_doc = json.loads(scope_abs.read_text(encoding="utf-8"))
    if catalog_path is None:
        cat_ref = (scope_doc.get("catalog") or {}).get("file") if isinstance(scope_doc.get("catalog"), dict) else None
        catalog_path = (kickoff_dir / cat_ref).resolve() if cat_ref else (kickoff_dir / "motions-catalog.json")
    catalog_doc = json.loads(catalog_path.resolve().read_text(encoding="utf-8"))
    scenario_doc = json.loads(scenario_abs.read_text(encoding="utf-8"))

    specs, dims = enumerate_routine_combinations(scope_doc, catalog_doc, scenario_doc, scenario_path=scenario_abs)
    cand_dir = kickoff_dir / "combo-candidates"
    cand_dir.mkdir(parents=True, exist_ok=True)

    synthesized: list[tuple[dict[str, Any], Path | None, Path | None, str | None]] = []
    bot_paths_to_check: list[Path] = []
    for spec in specs:
        bot_doc, beh_doc, prune_reason = _build_bot_and_behavior(spec, dims, catalog_doc)
        if prune_reason is not None:
            synthesized.append((spec, None, None, prune_reason))
            continue
        bot_file = cand_dir / f"{spec['id']}.bot.json"
        beh_file = cand_dir / f"{spec['id']}.behavior.json"
        bot_file.write_text(json.dumps(bot_doc, indent=2) + "\n", encoding="utf-8", newline="\n")
        beh_file.write_text(json.dumps(beh_doc, indent=2) + "\n", encoding="utf-8", newline="\n")
        bot_paths_to_check.append(bot_file)
        synthesized.append((spec, bot_file, beh_file, None))

    compile_errors = _batch_compile_concept_bots(bot_paths_to_check)
    feasible_entries: list[dict[str, Any]] = []
    screened_records: list[dict[str, Any]] = []
    for spec, bot_file, beh_file, prune_reason in synthesized:
        err = prune_reason or (compile_errors.get(str(bot_file)) if bot_file is not None else None)
        if err is not None or bot_file is None or beh_file is None:
            screened_records.append({
                "id": spec["id"],
                "title": spec["title"],
                "feasible": False,
                "pruneReason": err or "synthesis_failed",
                "screenedMode": "kinematic",
                "capabilitySignature": spec["capabilitySignature"],
                "featureCount": spec["featureCount"],
                "lowClearance": spec["lowClearance"],
                "routineSchedule": spec["routineSchedule"],
            })
            continue
        feasible_entries.append({**spec, "botFile": bot_file, "behFile": beh_file})

    solo_bot_id = _pick_solo_bot_id(scenario_doc)
    use_season_preload = _scenario_uses_preload(scenario_doc)
    n_screen_seeds = max(1, int(screen_seeds))
    eff_top_k = max(1, min(int(top_k), MAX_TOP_K))
    runner = eval_fn or _run_combo_eval_task

    # Stage 1: Tier-1 kinematic screen across all feasible combinations.
    stage1_tasks = [
        {
            "comboId": entry["id"],
            "scenarioPath": str(scenario_abs),
            "soloBotId": solo_bot_id,
            "useSeasonPreload": use_season_preload,
            "botPath": str(entry["botFile"]),
            "behaviorPath": str(entry["behFile"]),
            "mode": "kinematic",
            "seed": seed,
            "saveFrames": False,
        }
        for entry in feasible_entries
        for seed in range(1, n_screen_seeds + 1)
    ]

    stage1_by_id: dict[str, list[dict[str, Any]]] = {e["id"]: [] for e in feasible_entries}
    default_workers = min(os.cpu_count() or 4, 8)
    eff_workers = max(1, min(int(workers) if workers is not None else default_workers, max(1, len(stage1_tasks))))
    if eval_fn is not None or eff_workers == 1 or len(stage1_tasks) <= 1:
        for t in stage1_tasks:
            res = runner(t)
            stage1_by_id[res["comboId"]].append(res)
    else:
        with ProcessPoolExecutor(max_workers=eff_workers) as pool:
            for fut in as_completed([pool.submit(runner, t) for t in stage1_tasks]):
                res = fut.result()
                stage1_by_id[res["comboId"]].append(res)

    screened_feasible: list[dict[str, Any]] = []
    entry_by_id = {e["id"]: e for e in feasible_entries}
    for entry in feasible_entries:
        agg = _aggregate_combo_rows(stage1_by_id[entry["id"]])
        rec = {
            "id": entry["id"],
            "title": entry["title"],
            "feasible": True,
            "screenedMode": "kinematic",
            "screenedSeeds": n_screen_seeds,
            "screenMeanSoloPts": agg["totalSoloPts"],
            "screenSePts": agg["sePts"],
            "screenEndgamePts": agg["endgamePts"],
            "screenCyclePts": agg["cyclePts"],
            "bankedOrFerriedCount": agg["bankedOrFerriedCount"],
            "timeBuckets": agg["timeBuckets"],
            "bottleneckHint": agg["bottleneckHint"],
            "capabilitySignature": entry["capabilitySignature"],
            "featureCount": entry["featureCount"],
            "lowClearance": entry["lowClearance"],
            "routineSchedule": entry["routineSchedule"],
            "bot": _pin_file(entry["botFile"], out_dir),
            "behavior": _pin_file(entry["behFile"], out_dir),
        }
        screened_feasible.append(rec)

    pareto_ids = compute_pareto_frontier_ids(screened_feasible)
    for rec in screened_feasible:
        rec["paretoUndominated"] = rec["id"] in pareto_ids
    screened_feasible.sort(key=lambda r: (not r["paretoUndominated"], -r["screenMeanSoloPts"], -r["screenEndgamePts"], r["featureCount"], r["id"]))
    screened_records.extend(screened_feasible)

    # Select all Pareto-undominated combos + top-scoring up to eff_top_k.
    selected_recs = [r for r in screened_feasible if r["paretoUndominated"]]
    if len(selected_recs) < eff_top_k:
        for r in screened_feasible:
            if r["id"] not in pareto_ids:
                selected_recs.append(r)
            if len(selected_recs) >= eff_top_k:
                break

    # Deduplicate Pareto capability signatures preserving order.
    pareto_sigs: list[dict[str, Any]] = []
    seen_sig_ids: set[str] = set()
    for r in screened_feasible:
        if not r["paretoUndominated"]:
            continue
        sig = r["capabilitySignature"]
        if sig["id"] not in seen_sig_ids:
            seen_sig_ids.add(sig["id"])
            pareto_sigs.append(sig)

    # Stage 2: confirmation run (physics3d when MuJoCo available & confirm_mode != kinematic).
    resolved_confirm_mode = _resolve_confirm_mode(confirm_mode)
    confirmed_combos: list[dict[str, Any]] = []
    traces_to_pack: list[dict[str, Any]] = []
    keep_replay_ids: set[str] = set()
    for rec in selected_recs:
        entry = entry_by_id[rec["id"]]
        run_id = f"cp2-combo-{rec['id']}"
        res = runner({
            "comboId": rec["id"],
            "scenarioPath": str(scenario_abs),
            "soloBotId": solo_bot_id,
            "useSeasonPreload": use_season_preload,
            "botPath": str(entry["botFile"]),
            "behaviorPath": str(entry["behFile"]),
            "mode": resolved_confirm_mode,
            "seed": 1,
            "saveFrames": replays_dir is not None,
        })
        confirmed_mode_actual = str(res.get("mode") or resolved_confirm_mode)
        combo_entry: dict[str, Any] = {
            "id": rec["id"],
            "title": rec["title"],
            "mode": confirmed_mode_actual,
            "bot": rec["bot"],
            "behavior": rec["behavior"],
            "routineSchedule": rec["routineSchedule"],
            "totalSoloPts": round(float(res["totalSoloPts"]), 2),
            "cyclePts": round(float(res["cyclePts"]), 2),
            "endgamePts": round(float(res["endgamePts"]), 2),
            "bankedOrFerriedCount": int(res.get("bankedOrFerriedCount", 0)),
            "placedCount": int(res.get("placedCount", 0)),
            "timeBuckets": res.get("timeBuckets") or {},
            "bottleneckHint": res.get("bottleneckHint") or "",
            "capabilitySignature": rec["capabilitySignature"],
            "paretoUndominated": rec["paretoUndominated"],
            "featureCount": rec["featureCount"],
            "lowClearance": rec["lowClearance"],
        }
        if replays_dir is not None and isinstance(res.get("trace"), dict):
            tr = res["trace"]
            tr["runId"] = run_id
            tr["scenarioId"] = run_id
            tr["phase"] = "cp2"
            tr["title"] = f"CP2 Routine Combo: {rec['title']}"
            traces_to_pack.append(tr)
            keep_replay_ids.add(run_id)
            combo_entry["replayRunId"] = run_id
        confirmed_combos.append(combo_entry)

    confirmed_combos.sort(key=lambda c: (-c["totalSoloPts"], -c["endgamePts"], c["featureCount"], c["id"]))

    if replays_dir is not None and traces_to_pack:
        from concept_rehearsal_replay import pack_replay_viewer

        replays_abs = replays_dir.resolve()
        replays_abs.mkdir(parents=True, exist_ok=True)
        _prune_stale_cp2_combo_runs(replays_abs, keep_replay_ids)
        pack_replay_viewer(replays_abs, traces_to_pack, "Kickoff Routine Combinations")

    doc: dict[str, Any] = {
        "schema": SCHEMA,
        "autoDiscovered": True,
        "upstreamMotionScope": _pin_file(scope_abs, out_dir),
        "enumeratedCount": len(specs),
        "feasibleCount": len(feasible_entries),
        "confirmedCount": len(confirmed_combos),
        "confirmedMode": resolved_confirm_mode,
        "screenedMode": "kinematic",
        "screenSeeds": n_screen_seeds,
        "topK": eff_top_k,
        "paretoCapabilitySignatures": pareto_sigs,
        "screenedCombinations": screened_records,
        "combinations": confirmed_combos,
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    out_abs.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8", newline="\n")
    return doc


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="combine-routines",
        description="CP2 automatic 1-robot routine combination discovery.",
    )
    parser.add_argument("--motion-scope", required=True, type=Path)
    parser.add_argument("--scenario", required=True, type=Path)
    parser.add_argument("--catalog", type=Path, default=None)
    parser.add_argument("--replays", type=Path, default=None)
    parser.add_argument("--top-k", type=int, default=4)
    parser.add_argument("--screen-seeds", type=int, default=2)
    parser.add_argument("--confirm-mode", choices=("auto", "physics3d", "kinematic"), default="auto")
    parser.add_argument("--workers", type=int, default=None)
    parser.add_argument("--out", type=Path, default=Path("kickoff/cp2-routine-combinations.json"))
    args = parser.parse_args(argv)

    doc = discover_routine_combinations(
        args.motion_scope,
        args.scenario,
        catalog_path=args.catalog,
        replays_dir=args.replays,
        top_k=args.top_k,
        screen_seeds=args.screen_seeds,
        confirm_mode=args.confirm_mode,
        workers=args.workers,
        out_path=args.out,
    )
    print(json.dumps({
        "schema": doc["schema"],
        "out": str(args.out.resolve()),
        "enumeratedCount": doc["enumeratedCount"],
        "feasibleCount": doc["feasibleCount"],
        "confirmedCount": doc["confirmedCount"],
        "confirmedMode": doc["confirmedMode"],
        "paretoCapabilitySignatureIds": [s["id"] for s in doc["paretoCapabilitySignatures"]],
    }, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
