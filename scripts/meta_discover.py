"""Folder-driven Empirical Meta Matrix, pressure sweeps, and Student-Pod Alliance Tournament.

Discovers every ``agent-frc/concept-alliance@1`` JSON file in ``--alliances-dir`` (or explicit
``--alliance`` paths), plays a symmetrized K x K round-robin matrix across optional environment
pressures (e.g. ``driver=rookie,veteran,elite``), computes clone-resistant Nash equilibrium
meta weights and best-response counters, exports talent-balanced ``agent-frc/concept-ecosystem@1``
casts for B1 conceptual design, and optionally packs the top championship 3D replay.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import copy
import hashlib
import importlib.util
import itertools
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
from time import perf_counter
from typing import Any

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

_DRIVER_ALIASES = {"novice": "rookie", "standard": "veteran", "experienced": "elite"}
_VALID_DRIVERS = frozenset({"elite", "veteran", "rookie", "erratic"})


def _normalize_driver(raw: Any, default: str = "veteran") -> str:
    if raw is None:
        return default
    text = str(raw).strip().lower()
    mapped = _DRIVER_ALIASES.get(text, text)
    return mapped if mapped in _VALID_DRIVERS else text


def _sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _resolve_meta_replay_mode(requested: str | None) -> str:
    if requested in ("physics3d", "kinematic"):
        return requested
    return "physics3d" if importlib.util.find_spec("mujoco") is not None else "kinematic"


_MAX_CP3A_RUN_ID_LEN = 64


def _slugify_token(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "default"


def _build_cp3a_run_id(champion_id: str, opponent_id: str, pressure_label: str, *, multi_pressure: bool) -> str:
    p_slug = _slugify_token(pressure_label)
    raw = (
        f"cp3a-{champion_id}-vs-{opponent_id}"
        if (not multi_pressure and p_slug == "default")
        else f"cp3a-{p_slug}-{champion_id}-vs-{opponent_id}"
    )
    if len(raw) <= _MAX_CP3A_RUN_ID_LEN:
        return raw
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:8]
    prefix = raw[: _MAX_CP3A_RUN_ID_LEN - 9].rstrip("-_")
    return f"{prefix}-{digest}"


def _prune_stale_cp3a_runs(replay_dir: Path, keep_ids: set[str]) -> None:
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
        if not (isinstance(r, dict) and str(r.get("id") or "").startswith("cp3a-") and str(r.get("id")) not in keep_ids)
    ]
    manifest["runs"] = kept_runs
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
    referenced: set[str] = set()
    for r in kept_runs:
        if not isinstance(r, dict):
            continue
        for key in ("trace", "native"):
            val = r.get(key)
            if isinstance(val, str) and val:
                referenced.add(val)
    for pattern in ("*.trace.json", "*.trace.json.gz", "*.native.json"):
        for fp in replay_dir.glob(pattern):
            if fp.is_file() and fp.name not in referenced:
                fp.unlink()


def _resolve_ref_path(base_dir: Path, ref: Any) -> Path | None:
    raw = ref if isinstance(ref, str) else (ref.get("file") if isinstance(ref, dict) else None)
    if not isinstance(raw, str) or not raw.strip():
        return None
    p = Path(raw.strip())
    return p.resolve() if p.is_absolute() else (base_dir / p).resolve()


def _index_cp2_archetypes(
    cp2_doc: dict[str, Any],
    cp2_dir: Path,
) -> tuple[dict[str, dict[str, Any]], dict[tuple[str, str], dict[str, Any]], dict[tuple[Path, Path], dict[str, Any]]]:
    by_id: dict[str, dict[str, Any]] = {}
    by_sha: dict[tuple[str, str], dict[str, Any]] = {}
    by_path: dict[tuple[Path, Path], dict[str, Any]] = {}
    for raw_arch in cp2_doc.get("archetypes") or ():
        if not isinstance(raw_arch, dict) or not raw_arch.get("id"):
            continue
        aid = str(raw_arch["id"])
        bot_abs = _resolve_ref_path(cp2_dir, raw_arch.get("bot"))
        beh_abs = _resolve_ref_path(cp2_dir, raw_arch.get("behavior"))
        bot_sha = raw_arch["bot"].get("sha256") if isinstance(raw_arch.get("bot"), dict) else None
        beh_sha = raw_arch["behavior"].get("sha256") if isinstance(raw_arch.get("behavior"), dict) else None
        entry = {**raw_arch, "_bot_abs": bot_abs, "_beh_abs": beh_abs}
        by_id[aid] = entry
        if isinstance(bot_sha, str) and isinstance(beh_sha, str):
            by_sha[(bot_sha, beh_sha)] = entry
        if bot_abs is not None and beh_abs is not None:
            by_path[(bot_abs, beh_abs)] = entry
    return by_id, by_sha, by_path


def _match_member_archetype(
    member: dict[str, Any],
    al_dir: Path,
    by_id: dict[str, dict[str, Any]],
    by_sha: dict[tuple[str, str], dict[str, Any]],
    by_path: dict[tuple[Path, Path], dict[str, Any]],
) -> tuple[dict[str, Any] | None, str]:
    explicit = member.get("archetype") or member.get("archetypeId")
    if explicit is not None and str(explicit).strip():
        found = by_id.get(str(explicit).strip())
        if found is None:
            return None, f"unknown archetype id '{explicit}'"
        return found, ""
    bot_abs = _resolve_ref_path(al_dir, member.get("bot"))
    beh_abs = _resolve_ref_path(al_dir, member.get("behavior"))
    if bot_abs is None or beh_abs is None:
        return None, "missing archetype id and/or (bot, behavior) reference"
    found = by_path.get((bot_abs, beh_abs))
    if found is not None:
        return found, ""
    if bot_abs.is_file() and beh_abs.is_file():
        found = by_sha.get((_sha256_file(bot_abs), _sha256_file(beh_abs)))
        if found is not None:
            return found, ""
    return None, "no matching approved CP2 archetype for (bot, behavior)"


def resolve_alliances_with_archetypes(
    entries: list[tuple[str, Path, dict[str, Any]]],
    archetypes_path: Path,
    *,
    require_checkpoints: bool = False,
    exploratory: bool = False,
) -> tuple[list[tuple[str, Path, dict[str, Any]]], dict[str, Any], list[str]]:
    """Bind alliance members to CP2 approved archetypes, merging overrides and driverTier."""
    cp2_path = archetypes_path.resolve()
    cp2_dir = cp2_path.parent
    cp2_doc = json.loads(cp2_path.read_text(encoding="utf-8"))
    by_id, by_sha, by_path = _index_cp2_archetypes(cp2_doc, cp2_dir)

    approved_slots = 0
    baseline_slots = 0
    unmatched_slots: list[dict[str, Any]] = []
    applied_overrides: list[dict[str, Any]] = []
    resolved_entries: list[tuple[str, Path, dict[str, Any]]] = []

    for aid, apath, adoc in entries:
        al_dir = apath.parent
        new_doc = copy.deepcopy(adoc)
        alliance_baseline = new_doc.get("baselineControl") is True
        for member in new_doc.get("members") or ():
            if not isinstance(member, dict):
                continue
            if alliance_baseline or member.get("baselineControl") is True:
                member["baselineControl"] = True
                baseline_slots += 1
                continue
            arch, err_reason = _match_member_archetype(member, al_dir, by_id, by_sha, by_path)
            if arch is None:
                unmatched_slots.append({"alliance": aid, "slot": member.get("slot"), "reason": err_reason})
                continue
            approved_slots += 1
            member["archetypeId"] = str(arch["id"])
            if not member.get("bot") and arch.get("_bot_abs") is not None:
                member["bot"] = _rel_posix(arch["_bot_abs"], al_dir)
            if not member.get("behavior") and arch.get("_beh_abs") is not None:
                member["behavior"] = _rel_posix(arch["_beh_abs"], al_dir)
            arch_ov = arch.get("overrides") if isinstance(arch.get("overrides"), dict) else {}
            mem_ov = member.get("overrides") if isinstance(member.get("overrides"), dict) else {}
            merged_ov = {**arch_ov, **mem_ov}
            if merged_ov:
                member["overrides"] = merged_ov
                applied_overrides.append({
                    "alliance": aid,
                    "slot": member.get("slot"),
                    "archetypeId": str(arch["id"]),
                    "overrides": dict(merged_ov),
                })
            has_driver_tweak = any(str(t).startswith("driverTier=") for t in (arch.get("studentTweaks") or ()))
            if has_driver_tweak or not member.get("driver"):
                member["driver"] = _normalize_driver(arch.get("driverTier", "veteran"))
            elif isinstance(member.get("driver"), str) and member["driver"].strip().lower() in _DRIVER_ALIASES:
                member["driver"] = _normalize_driver(member["driver"])
        resolved_entries.append((aid, apath, new_doc))

    coverage = {
        "approvedArchetypeSlots": approved_slots,
        "baselineControlSlots": baseline_slots,
        "unmatchedSlots": unmatched_slots,
        "appliedOverrides": applied_overrides,
    }
    warnings: list[str] = []
    if unmatched_slots or approved_slots == 0:
        parts: list[str] = []
        if unmatched_slots:
            desc = ", ".join(f"{u['alliance']} slot {u['slot']} ({u['reason']})" for u in unmatched_slots[:8])
            if len(unmatched_slots) > 8:
                desc += f" (+{len(unmatched_slots) - 8} more)"
            parts.append(f"unmatched alliance slot(s): {desc}")
        if approved_slots == 0:
            parts.append("0 approved CP2 archetype slots matched")
        msg = (
            "CP2 archetype coverage gap: "
            + "; ".join(parts)
            + ". Bind each slot to a CP2 archetype via \"archetype\": \"<id>\" (or matching bot+behavior), "
            "or mark intentional control alliances/slots with \"baselineControl\": true."
        )
        if require_checkpoints and not exploratory:
            raise ValueError(msg)
        warnings.append(msg)
    return resolved_entries, coverage, warnings


def _materialize_alliances(
    entries: list[tuple[str, Path, dict[str, Any]]],
    tmp_dir: Path,
) -> dict[str, Path]:
    """Write resolved alliance JSONs into tmp_dir with absolute POSIX file paths for worker processes."""
    out_paths: dict[str, Path] = {}
    for idx, (aid, orig_path, doc) in enumerate(entries):
        al_dir = orig_path.parent
        mat = copy.deepcopy(doc)
        for member in mat.get("members") or ():
            if not isinstance(member, dict):
                continue
            for key in ("bot", "behavior"):
                ref = _resolve_ref_path(al_dir, member.get(key))
                if ref is not None:
                    member[key] = ref.as_posix()
            drv = member.get("driver")
            if isinstance(drv, str) and drv.strip():
                norm = _normalize_driver(drv, default="")
                if norm in _VALID_DRIVERS:
                    member["driver"] = norm
                else:
                    d_ref = _resolve_ref_path(al_dir, drv)
                    if d_ref is not None:
                        member["driver"] = d_ref.as_posix()
        dst = tmp_dir / f"alliance_{idx}.json"
        dst.write_text(json.dumps(mat), encoding="utf-8", newline="\n")
        out_paths[aid] = dst
    return out_paths


def solve_nash_mixture(payoff_matrix: list[list[float]], iterations: int = 800) -> list[float]:
    """Compute a symmetric zero-sum Nash mixed strategy via regret matching (clone-resistant)."""
    n = len(payoff_matrix)
    if n == 0:
        return []
    if n == 1:
        return [1.0]
    regret = [0.0] * n
    strat_sum = [0.0] * n
    p = [1.0 / n] * n
    for _ in range(max(50, iterations)):
        payoffs = [sum(payoff_matrix[i][j] * p[j] for j in range(n)) for i in range(n)]
        expected = sum(p[i] * payoffs[i] for i in range(n))
        for i in range(n):
            regret[i] = max(0.0, regret[i] + (payoffs[i] - expected))
        tot = sum(regret)
        p = [r / tot for r in regret] if tot > 1e-12 else [1.0 / n] * n
        for i in range(n):
            strat_sum[i] += p[i]
    s_tot = sum(strat_sum)
    return [round(v / s_tot, 4) for v in strat_sum] if s_tot > 1e-12 else [round(1.0 / n, 4)] * n


def _role_class(nash_w: float, worst_m: float) -> str:
    if nash_w >= 0.25 and worst_m >= -1.0:
        return "meta-staple"
    if nash_w >= 0.10:
        return "counter-pick"
    if nash_w >= 0.02:
        return "niche"
    return "dominated"


def analyze_payoff_matrix(
    alliance_ids: list[str],
    meta_by_id: dict[str, dict[str, Any]],
    matrix: list[list[float]],
    wins: list[list[int]],
    ties: list[list[int]],
    diag_by_id: dict[str, dict[str, float]],
    se_matrix: list[list[float]] | None = None,
    n_seeds: int = 1,
    mean_pts_by_id: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Compute clone-resistant Nash standings, W-L-T record, SE uncertainty, regret, counters and role labels."""
    n = len(alliance_ids)
    eff_se = se_matrix if se_matrix is not None else [[0.0] * n for _ in range(n)]
    nash = solve_nash_mixture(matrix)
    col_best = [max(matrix[k][j] for k in range(n)) for j in range(n)] if n else []
    idx_by_id = {aid: i for i, aid in enumerate(alliance_ids)}

    rows = []
    for i, aid in enumerate(alliance_ids):
        others = [j for j in range(n) if j != i]
        mean_m = sum(matrix[i][j] for j in others) / len(others) if others else 0.0
        mean_se = math.sqrt(sum(eff_se[i][j] ** 2 for j in others)) / len(others) if others else 0.0
        worst_j = min(others, key=lambda j: matrix[i][j]) if others else i
        best_j = max(others, key=lambda j: matrix[i][j]) if others else i
        worst_m = matrix[i][worst_j] if others else 0.0
        max_regret = max(col_best[j] - matrix[i][j] for j in range(n)) if n else 0.0
        w_cnt = sum(wins[i][j] for j in others)
        t_cnt = sum(ties[i][j] for j in others)
        l_cnt = sum(wins[j][i] for j in others)
        info = meta_by_id.get(aid) or {}
        rows.append({
            "id": aid,
            "name": info.get("name", aid),
            "authors": info.get("authors", []),
            "basis": info.get("basis", ""),
            **({"autoDiscovered": True} if info.get("autoDiscovered") is True else {}),
            "nashWeight": nash[i],
            "meanMargin": round(mean_m, 2),
            **({"meanMatchPoints": round(float(mean_pts_by_id[aid]), 2)} if (mean_pts_by_id and aid in mean_pts_by_id and math.isfinite(float(mean_pts_by_id[aid]))) else {}),
            "meanSe": round(mean_se, 2),
            "headToHeadSe": 0.0,
            "settled": False,
            "worstMargin": round(worst_m, 2),
            "maxRegret": round(max_regret, 2),
            "wins": w_cnt,
            "losses": l_cnt,
            "ties": t_cnt,
            "roleClass": _role_class(nash[i], worst_m),
            "bestCounter": {"id": alliance_ids[worst_j], "margin": round(worst_m, 2)},
            "bestPrey": {"id": alliance_ids[best_j], "margin": round(matrix[i][best_j], 2)},
            "diagnostics": diag_by_id.get(aid, {}),
        })

    rows.sort(key=lambda r: (-round(r["nashWeight"], 3), -r["worstMargin"], -r["meanMargin"], r["id"]))
    for rank, row in enumerate(rows, 1):
        row["rank"] = rank

    # Compute headToHeadSe and settled status against the deciding adjacent rival in standings.
    for pos, row in enumerate(rows):
        if len(rows) < 2:
            row["headToHeadSe"] = 0.0
            row["settled"] = bool(n_seeds >= 2)
            continue
        rival = rows[1] if pos == 0 else rows[pos - 1]
        ri = idx_by_id[row["id"]]
        rj = idx_by_id[rival["id"]]
        h2h_se = float(eff_se[ri][rj])
        row["headToHeadSe"] = round(h2h_se, 2)
        if n_seeds < 2:
            row["settled"] = False
        else:
            deciding_margin = abs(matrix[ri][rj]) if h2h_se > 0 else abs(row["meanMargin"] - rival["meanMargin"])
            deciding_se = h2h_se if h2h_se > 0 else math.hypot(row["meanSe"], rival["meanSe"])
            is_settled = deciding_margin > 1.96 * deciding_se if deciding_se > 0 else deciding_margin > 1e-6
            row["settled"] = bool(is_settled)
            if not is_settled:
                row["roleClass"] = "unsettled-leader" if pos == 0 else "unsettled"

    record_sorted = sorted(rows, key=lambda r: (-(r["wins"] * 2 + r["ties"]), -r["meanMargin"], r["id"]))
    rec_rank = {r["id"]: idx + 1 for idx, r in enumerate(record_sorted)}
    for row in rows:
        row["recordRank"] = rec_rank[row["id"]]

    active_meta = [r["id"] for r in rows if r["nashWeight"] >= 0.08]
    return {
        "alliances": alliance_ids,
        "payoffMatrix": [[round(v, 2) for v in r] for r in matrix],
        "cellSeMatrix": [[round(v, 2) for v in r] for r in eff_se],
        "leaderboard": rows,
        "activeMetaCycle": len(active_meta) >= 2,
        "championId": rows[0]["id"] if rows else None,
        "topCounterId": rows[0]["bestCounter"]["id"] if rows else None,
    }


def _robots_per_alliance(scenario_path: Path, entries: list[tuple[str, Path, dict[str, Any]]]) -> int:
    try:
        sc_doc = json.loads(scenario_path.read_text(encoding="utf-8"))
        robots = sc_doc.get("robots") or ()
        blue_cnt = sum(1 for r in robots if isinstance(r, dict) and str(r.get("alliance") or "").upper() == "BLUE")
        red_cnt = sum(1 for r in robots if isinstance(r, dict) and str(r.get("alliance") or "").upper() == "RED")
        if blue_cnt >= 1:
            return blue_cnt
        if red_cnt >= 1:
            return red_cnt
    except (OSError, json.JSONDecodeError):
        pass
    for _, _, doc in entries:
        mems = doc.get("members") or ()
        if len(mems) >= 1:
            return len(mems)
    return 3


def _build_synthetic_archetype_alliance(
    combo_ids: tuple[str, ...],
    by_id: dict[str, dict[str, Any]],
    cp2_dir: Path,
    *,
    aid: str | None = None,
    name: str | None = None,
    auto_discovered: bool = True,
) -> tuple[str, Path, dict[str, Any]]:
    sorted_ids = tuple(sorted(combo_ids))
    slug = _slugify_token("-".join(sorted_ids))
    eff_id = aid or f"auto-combo-{slug}"
    counts: dict[str, int] = {}
    for x in sorted_ids:
        counts[x] = counts.get(x, 0) + 1
    label = " + ".join(f"{cnt}x {k}" if cnt > 1 else k for k, cnt in sorted(counts.items()))
    members: list[dict[str, Any]] = []
    for slot_idx, arch_id in enumerate(sorted_ids, 1):
        arch = by_id[arch_id]
        bot_abs = arch.get("_bot_abs")
        beh_abs = arch.get("_beh_abs")
        mem: dict[str, Any] = {
            "slot": slot_idx,
            "archetypeId": arch_id,
            "driver": _normalize_driver(arch.get("driverTier", "veteran")),
        }
        if bot_abs is not None:
            mem["bot"] = Path(bot_abs).resolve().as_posix()
        if beh_abs is not None:
            mem["behavior"] = Path(beh_abs).resolve().as_posix()
        if isinstance(arch.get("overrides"), dict) and arch["overrides"]:
            mem["overrides"] = dict(arch["overrides"])
        members.append(mem)
    doc: dict[str, Any] = {
        "schema": "agent-frc/concept-alliance@1",
        "id": eff_id,
        "name": name or f"Auto Combo: {label}",
        "authors": ["Auto Combination Discovery"] if auto_discovered else ["Anchor"],
        "basis": f"Enumerated multiset archetype combination ({label}).",
        "autoDiscovered": bool(auto_discovered),
        "members": members,
    }
    return eff_id, cp2_dir / f"{eff_id}.json", doc


def _select_screen_anchors(
    by_id: dict[str, dict[str, Any]],
    authored_entries: list[tuple[str, Path, dict[str, Any]]],
    robots_per: int,
    cp2_dir: Path,
) -> list[tuple[str, Path, dict[str, Any]]]:
    ranked = sorted(
        by_id.values(),
        key=lambda a: (-(float(a["soloScorePts"]) if isinstance(a.get("soloScorePts"), (int, float)) else 0.0), str(a["id"])),
    )
    anchors: list[tuple[str, Path, dict[str, Any]]] = []
    seen_sigs: set[tuple[str, ...]] = set()
    if ranked:
        top_id = str(ranked[0]["id"])
        sig = tuple([top_id] * robots_per)
        anchors.append(_build_synthetic_archetype_alliance(sig, by_id, cp2_dir, aid=f"anchor-top-{_slugify_token(top_id)}", name=f"Top Anchor ({robots_per}x {top_id})", auto_discovered=False))
        seen_sigs.add(sig)
    if len(ranked) >= 2:
        med_id = str(ranked[len(ranked) // 2]["id"])
        sig = tuple([med_id] * robots_per)
        if sig not in seen_sigs:
            anchors.append(_build_synthetic_archetype_alliance(sig, by_id, cp2_dir, aid=f"anchor-med-{_slugify_token(med_id)}", name=f"Median Anchor ({robots_per}x {med_id})", auto_discovered=False))
            seen_sigs.add(sig)
    # Prefer baseline/defense authored anchor.
    def _anchor_priority(item: tuple[str, Path, dict[str, Any]]) -> tuple[int, str]:
        aid, _, doc = item
        text = f"{aid} {doc.get('name', '')}".lower()
        if doc.get("baselineControl") is True:
            return (0, aid)
        if re.search(r"defen|baseline|anchor|stall|warden", text):
            return (1, aid)
        return (2, aid)
    for item in sorted(authored_entries, key=_anchor_priority):
        aid, apath, adoc = item
        mids = [m.get("archetypeId") for m in (adoc.get("members") or ()) if isinstance(m, dict)]
        sig = tuple(sorted(str(x) for x in mids if x)) if len(mids) == robots_per and all(mids) else ()
        if sig and sig in seen_sigs:
            continue
        anchors.append((aid, apath, adoc))
        if len(anchors) >= 3:
            break
    return anchors[:3]


def _pareto_rp_margin_indices(rows: list[dict[str, Any]]) -> set[int]:
    undominated: set[int] = set()
    for idx, r in enumerate(rows):
        rp = float(r["screenMeanRp"])
        mg = float(r["screenMeanMargin"])
        dominated = False
        for oidx, o in enumerate(rows):
            if oidx == idx:
                continue
            orp = float(o["screenMeanRp"])
            omg = float(o["screenMeanMargin"])
            if orp >= rp - 1e-9 and omg >= mg - 1e-9 and (orp > rp + 1e-9 or omg > mg + 1e-9):
                dominated = True
                break
        if not dominated:
            undominated.add(idx)
    return undominated


def _run_screen_match_task(task: dict[str, Any]) -> dict[str, Any]:
    from concept_rehearsal import _load_scenario_and_run

    r = _load_scenario_and_run(
        Path(task["scenarioPath"]), "kinematic", task["seconds"], [], [], task["seed"],
        [], [], None,
        blue_alliance_path=Path(task["bluePath"]), red_alliance_path=Path(task["redPath"]), save_frames=False,
        reuse_static=True,
    )
    summary = r["summary"]
    b_pts = float(summary.get("blueMatchPoints") or 0.0)
    r_pts = float(summary.get("redMatchPoints") or 0.0)
    b_rp = summary.get("blueRankingPoints")
    r_rp = summary.get("redRankingPoints")
    if not isinstance(b_rp, (int, float)) or not math.isfinite(float(b_rp)):
        b_rp = 3.0 if b_pts > r_pts + 1e-6 else (1.0 if abs(b_pts - r_pts) <= 1e-6 else 0.0)
    if not isinstance(r_rp, (int, float)) or not math.isfinite(float(r_rp)):
        r_rp = 3.0 if r_pts > b_pts + 1e-6 else (1.0 if abs(r_pts - b_pts) <= 1e-6 else 0.0)
    return {
        "candIdx": task["candIdx"],
        "side": task["side"],
        "bluePts": b_pts,
        "redPts": r_pts,
        "blueRp": float(b_rp),
        "redRp": float(r_rp),
    }


def discover_auto_alliance_combinations(
    entries: list[tuple[str, Path, dict[str, Any]]],
    archetypes_path: Path,
    scenario_path: Path,
    *,
    screen_seeds: int = 2,
    top_k: int = 6,
    seconds: float | None = None,
    workers: int | None = None,
    screen_fn: Any = None,
) -> tuple[list[tuple[str, Path, dict[str, Any]]], dict[str, Any]]:
    """Enumerate C(A+R-1, R) multiset archetype alliances, fast-screen unrepresented ones, and promote Pareto+top-K."""
    cp2_path = archetypes_path.resolve()
    cp2_dir = cp2_path.parent
    cp2_doc = json.loads(cp2_path.read_text(encoding="utf-8"))
    by_id, _, _ = _index_cp2_archetypes(cp2_doc, cp2_dir)
    arch_ids = sorted(by_id.keys())
    robots_per = _robots_per_alliance(scenario_path, entries)
    if not arch_ids:
        return [], {
            "enabled": False,
            "archetypeCount": 0,
            "robotsPerAlliance": robots_per,
            "totalMultisetCombinations": 0,
            "alreadyAuthoredCombinations": 0,
            "screenedCombinationsCount": 0,
            "promotedAllianceIds": [],
            "topScreened": [],
        }

    all_combos = list(itertools.combinations_with_replacement(arch_ids, robots_per))
    authored_sigs: set[tuple[str, ...]] = set()
    for _, _, doc in entries:
        mems = doc.get("members") or ()
        if doc.get("baselineControl") is True:
            continue
        mids = [m.get("archetypeId") for m in mems if isinstance(m, dict)]
        if len(mids) == robots_per and all(isinstance(x, str) and x for x in mids):
            authored_sigs.add(tuple(sorted(mids)))

    unrepresented = [c for c in all_combos if tuple(sorted(c)) not in authored_sigs]
    anchors = _select_screen_anchors(by_id, entries, robots_per, cp2_dir)
    cand_entries = [_build_synthetic_archetype_alliance(c, by_id, cp2_dir) for c in unrepresented]

    n_seeds = max(1, int(screen_seeds))
    eff_top_k = max(1, int(top_k))
    screened_rows: list[dict[str, Any]] = []
    if cand_entries and anchors:
        with tempfile.TemporaryDirectory(prefix="agent-frc-meta-screen-") as tmp_str:
            tmp_dir = Path(tmp_str)
            cand_dir = tmp_dir / "cands"
            cand_dir.mkdir(parents=True, exist_ok=True)
            cand_paths = _materialize_alliances(cand_entries, cand_dir)
            anchor_dir = tmp_dir / "anchors"
            anchor_dir.mkdir(parents=True, exist_ok=True)
            anchor_paths = _materialize_alliances(anchors, anchor_dir)
            tasks: list[dict[str, Any]] = []
            for ci, (cid, _, _) in enumerate(cand_entries):
                for anchor_id, _, _ in anchors:
                    for seed in range(1, n_seeds + 1):
                        tasks.append({
                            "candIdx": ci, "side": "blue", "seed": seed,
                            "scenarioPath": str(scenario_path), "seconds": seconds,
                            "bluePath": str(cand_paths[cid]), "redPath": str(anchor_paths[anchor_id]),
                        })
                        tasks.append({
                            "candIdx": ci, "side": "red", "seed": seed,
                            "scenarioPath": str(scenario_path), "seconds": seconds,
                            "bluePath": str(anchor_paths[anchor_id]), "redPath": str(cand_paths[cid]),
                        })
            runner = screen_fn or _run_screen_match_task
            by_cand: dict[int, list[dict[str, Any]]] = {ci: [] for ci in range(len(cand_entries))}
            default_workers = min(os.cpu_count() or 4, 8)
            eff_workers = max(1, min(int(workers) if workers is not None else default_workers, max(1, len(tasks))))
            if screen_fn is not None or eff_workers == 1 or len(tasks) <= 1:
                for t in tasks:
                    res = runner(t)
                    by_cand[res["candIdx"]].append(res)
            else:
                with ProcessPoolExecutor(max_workers=eff_workers) as pool:
                    for fut in as_completed([pool.submit(runner, t) for t in tasks]):
                        res = fut.result()
                        by_cand[res["candIdx"]].append(res)

            for ci, (cid, _, _) in enumerate(cand_entries):
                rows = by_cand[ci]
                margins: list[float] = []
                scores: list[float] = []
                rps: list[float] = []
                wins = 0
                for row in rows:
                    if row["side"] == "blue":
                        s_me, s_op = float(row["bluePts"]), float(row["redPts"])
                        rp_me = float(row["blueRp"])
                    else:
                        s_me, s_op = float(row["redPts"]), float(row["bluePts"])
                        rp_me = float(row["redRp"])
                    m = s_me - s_op
                    margins.append(m)
                    scores.append(s_me)
                    rps.append(rp_me)
                    if m > 1e-6:
                        wins += 1
                cnt = max(1, len(rows))
                mean_rp = sum(rps) / cnt
                mean_m = sum(margins) / cnt
                mean_s = sum(scores) / cnt
                win_rate = wins / cnt
                screened_rows.append({
                    "id": cid,
                    "archetypeIds": list(unrepresented[ci]),
                    "screenMeanRp": round(mean_rp, 3),
                    "screenMeanMargin": round(mean_m, 2),
                    "screenMeanScore": round(mean_s, 2),
                    "screenWinRate": round(win_rate, 3),
                    "composite": round(mean_rp * 100.0 + mean_m, 3),
                })

    pareto_idxs = _pareto_rp_margin_indices(screened_rows)
    for idx, row in enumerate(screened_rows):
        row["paretoUndominated"] = idx in pareto_idxs
    screened_rows.sort(key=lambda r: (not r["paretoUndominated"], -r["composite"], -r["screenMeanRp"], -r["screenMeanMargin"], r["id"]))

    cand_by_id = {cid: entry for entry in cand_entries for cid in (entry[0],)}
    promoted_ids: list[str] = []
    # Promote every Pareto-undominated trio first, then fill up to eff_top_k by composite.
    for row in screened_rows:
        if row["paretoUndominated"]:
            promoted_ids.append(row["id"])
    if len(promoted_ids) < eff_top_k:
        for row in screened_rows:
            if row["id"] not in promoted_ids:
                promoted_ids.append(row["id"])
            if len(promoted_ids) >= eff_top_k:
                break

    existing_ids = {aid for aid, _, _ in entries}
    promoted_entries = [cand_by_id[pid] for pid in promoted_ids if pid not in existing_ids]
    meta_summary = {
        "enabled": True,
        "archetypeCount": len(arch_ids),
        "robotsPerAlliance": robots_per,
        "totalMultisetCombinations": len(all_combos),
        "alreadyAuthoredCombinations": len(authored_sigs),
        "screenedCombinationsCount": len(screened_rows),
        "promotedAllianceIds": [e[0] for e in promoted_entries],
        "topScreened": screened_rows[:12],
    }
    return promoted_entries, meta_summary


def discover_alliance_files(alliances_dir: Path | None, explicit: list[Path], *, allow_fewer: bool = False) -> list[tuple[str, Path, dict[str, Any]]]:
    """Load all ``agent-frc/concept-alliance@1`` files from a folder and/or explicit paths."""
    paths: list[Path] = []
    if alliances_dir is not None:
        for p in sorted(alliances_dir.glob("*.json")):
            paths.append(p)
    paths.extend(explicit)
    seen: set[Path] = set()
    found: list[tuple[str, Path, dict[str, Any]]] = []
    for p in paths:
        rp = p.resolve()
        if rp in seen:
            continue
        seen.add(rp)
        doc = json.loads(rp.read_text(encoding="utf-8"))
        if doc.get("schema") != "agent-frc/concept-alliance@1":
            continue
        aid = str(doc.get("id") or rp.stem)
        found.append((aid, rp, doc))
    if len(found) < 2 and not allow_fewer:
        raise ValueError("meta:discover requires at least 2 agent-frc/concept-alliance@1 JSON files")
    return found


def parse_pressures(raw: str | None) -> list[dict[str, Any]]:
    """Parse ``--pressures`` (e.g. ``default`` or ``driver=rookie,veteran,elite``)."""
    if not raw or raw.strip().lower() == "default":
        return [{"label": "default", "swap_drivers": [], "overrides": []}]
    if "=" not in raw:
        raise ValueError(f"Invalid --pressures '{raw}': expected 'default', 'driver=a,b,...', or 'speed=0.85,1.0,...'")
    axis, vals_str = raw.split("=", 1)
    axis = axis.strip().lower()
    vals = [v.strip() for v in vals_str.split(",") if v.strip()]
    if axis == "driver":
        return [{"label": f"driver={v}", "swap_drivers": [f"*={v}"], "overrides": []} for v in vals]
    if axis == "speed":
        return [{"label": f"speed={v}", "swap_drivers": [], "overrides": [f"*:drive.topSpeed={v}"]} for v in vals]
    raise ValueError(f"Unsupported --pressures axis '{axis}'; use 'driver' or 'speed'")


def _rel_posix(target: Path, base_dir: Path) -> str:
    return Path(os.path.relpath(target.resolve(), base_dir.resolve())).as_posix()


def _slot_binding(member: dict[str, Any], alliance_dir: Path, out_dir: Path, driver_override: str | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if member.get("bot"):
        out["bot"] = _rel_posix(alliance_dir / member["bot"], out_dir)
    if member.get("behavior"):
        out["behavior"] = _rel_posix(alliance_dir / member["behavior"], out_dir)
    if member.get("archetypeId"):
        out["archetypeId"] = str(member["archetypeId"])
    if member.get("baselineControl") is True:
        out["baselineControl"] = True
    if isinstance(member.get("overrides"), dict) and member["overrides"]:
        out["overrides"] = dict(member["overrides"])
    if driver_override is not None:
        out["driver"] = driver_override
    elif member.get("driver") is not None:
        drv = str(member["driver"])
        norm = _normalize_driver(drv, default="")
        if norm in _VALID_DRIVERS:
            out["driver"] = norm
        else:
            out["driver"] = _rel_posix(alliance_dir / drv, out_dir)
    return out


def export_balanced_ecosystems(
    export_dir: Path,
    analysis: dict[str, Any],
    alliance_files: dict[str, tuple[Path, dict[str, Any]]],
) -> list[str]:
    """Export talent-balanced & counter-meta ``agent-frc/concept-ecosystem@1`` casts for B1 conceptual design."""
    export_dir.mkdir(parents=True, exist_ok=True)
    champ_id = analysis["championId"]
    counter_id = analysis["topCounterId"] or champ_id
    champ_path, champ_doc = alliance_files[champ_id]
    ctr_path, ctr_doc = alliance_files[counter_id]

    def _build_slots(blue_doc, blue_dir, red_doc, red_dir, *, rookie_partners: bool = False) -> dict[str, dict[str, Any]]:
        slots: dict[str, dict[str, Any]] = {}
        for m in blue_doc["members"]:
            s = int(m["slot"])
            if s == 1:
                continue  # Leave B1 open for the team's candidate concept
            drv = ("erratic" if s == 2 else "rookie") if rookie_partners else None
            slots[f"B{s}"] = _slot_binding(m, blue_dir, export_dir, drv)
        for m in red_doc["members"]:
            s = int(m["slot"])
            drv = "rookie" if rookie_partners else None
            slots[f"R{s}"] = _slot_binding(m, red_dir, export_dir, drv)
        return slots

    casts = {
        "emergent-champion-mirror.json": {
            "schema": "agent-frc/concept-ecosystem@1",
            "id": "emergent-champion-mirror",
            "name": f"Emergent Champion Mirror ({champ_id})",
            "basis": f"Places B1 into the #1 emergent alliance ({champ_id}) against a full mirror of {champ_id} to prevent 1-vs-5 roster imbalance.",
            "slots": _build_slots(champ_doc, champ_path.parent, champ_doc, champ_path.parent),
        },
        "emergent-best-counter.json": {
            "schema": "agent-frc/concept-ecosystem@1",
            "id": "emergent-best-counter",
            "name": f"Emergent Best Counter ({champ_id} vs {counter_id})",
            "basis": f"Tests B1 inside {champ_id}'s partner structure against its strongest empirical counter ({counter_id}).",
            "slots": _build_slots(champ_doc, champ_path.parent, ctr_doc, ctr_path.parent),
        },
        "quals-rookie-pressure.json": {
            "schema": "agent-frc/concept-ecosystem@1",
            "id": "quals-rookie-pressure",
            "name": f"Week-1 Qualification Pressure ({champ_id})",
            "basis": "Tests B1 with the emergent role structure under rookie/erratic human execution faults.",
            "slots": _build_slots(champ_doc, champ_path.parent, ctr_doc, ctr_path.parent, rookie_partners=True),
        },
    }
    written = []
    for fname, payload in casts.items():
        dst = export_dir / fname
        dst.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8", newline="\n")
        written.append(fname)
    return written


def _run_meta_match_task(task: dict[str, Any]) -> dict[str, Any]:
    """Run one independent meta-discovery match in a picklable top-level worker."""
    from concept_rehearsal import _load_scenario_and_run

    r = _load_scenario_and_run(
        Path(task["scenarioPath"]), "kinematic", task["seconds"], task["overrides"], [], task["seed"],
        [], task["swapDrivers"], None,
        blue_alliance_path=Path(task["bluePath"]), red_alliance_path=Path(task["redPath"]), save_frames=False,
        reuse_static=True,
    )
    summary = r["summary"]
    b_raw = summary.get("blueMatchPoints")
    r_raw = summary.get("redMatchPoints")
    if b_raw is None or r_raw is None:
        raise ValueError(f"Missing match score in meta match {task.get('bluePath')} vs {task.get('redPath')}: ({b_raw}, {r_raw})")
    b_pts = float(b_raw)
    r_pts = float(r_raw)
    if not (math.isfinite(b_pts) and math.isfinite(r_pts)):
        raise ValueError(f"Non-finite match score in meta match {task.get('bluePath')} vs {task.get('redPath')}: ({b_pts}, {r_pts})")
    return {
        "pIdx": task["pIdx"],
        "kind": task["kind"],
        "i": task["i"],
        "j": task["j"],
        "seed": task["seed"],
        "bluePts": b_pts,
        "redPts": r_pts,
        "timeBuckets": summary.get("timeBuckets") or {},
    }


def _build_meta_tasks(
    entries: list[tuple[str, Path, dict[str, Any]]],
    sim_paths: dict[str, Path],
    pressures: list[dict[str, Any]],
    scenario_path: Path,
    seconds: float | None,
    n_seeds: int,
) -> list[dict[str, Any]]:
    n = len(entries)
    tasks: list[dict[str, Any]] = []
    for p_idx, pres in enumerate(pressures):
        for i in range(n):
            for j in range(i, n):
                ai_path = sim_paths[entries[i][0]]
                aj_path = sim_paths[entries[j][0]]
                if i == j:
                    tasks.append({
                        "pIdx": p_idx, "kind": "self", "i": i, "j": j, "seed": 1,
                        "scenarioPath": str(scenario_path), "seconds": seconds,
                        "overrides": pres["overrides"], "swapDrivers": pres["swap_drivers"],
                        "bluePath": str(ai_path), "redPath": str(ai_path),
                    })
                else:
                    for seed in range(1, n_seeds + 1):
                        tasks.append({
                            "pIdx": p_idx, "kind": "fwd", "i": i, "j": j, "seed": seed,
                            "scenarioPath": str(scenario_path), "seconds": seconds,
                            "overrides": pres["overrides"], "swapDrivers": pres["swap_drivers"],
                            "bluePath": str(ai_path), "redPath": str(aj_path),
                        })
                        tasks.append({
                            "pIdx": p_idx, "kind": "rev", "i": i, "j": j, "seed": seed,
                            "scenarioPath": str(scenario_path), "seconds": seconds,
                            "overrides": pres["overrides"], "swapDrivers": pres["swap_drivers"],
                            "bluePath": str(aj_path), "redPath": str(ai_path),
                        })
    return tasks


def _execute_meta_tasks(
    tasks: list[dict[str, Any]],
    workers: int | None,
    max_matches: int,
    budget_seconds: float,
    allow_long: bool,
    n_pressures: int,
) -> list[dict[str, Any]]:
    total_planned = len(tasks)
    if total_planned > max(1, int(max_matches)):
        raise ValueError(
            f"meta:discover planned {total_planned} matches, exceeding --max-matches {max_matches}. "
            "Reduce alliances, pressures, or seeds, or raise --max-matches."
        )
    default_workers = min(os.cpu_count() or 4, 8)
    eff_workers = max(1, min(int(workers) if workers is not None else default_workers, max(1, total_planned)))
    print(
        f"[meta:discover] Planned {total_planned} kinematic matches across {n_pressures} pressure(s) on {eff_workers} worker(s).",
        file=sys.stderr, flush=True,
    )
    completed: list[dict[str, Any]] = []
    t0 = perf_counter()
    probe_n = min(max(eff_workers, 2), total_planned)

    def _run_slice(sub: list[dict[str, Any]], pool: ProcessPoolExecutor | None) -> None:
        it = (fut.result() for fut in as_completed([pool.submit(_run_meta_match_task, t) for t in sub])) if pool is not None else (_run_meta_match_task(t) for t in sub)
        for res in it:
            completed.append(res)
            print(f"[meta:discover] {len(completed)}/{total_planned} matches complete", file=sys.stderr, flush=True)

    def _check_budget() -> None:
        if probe_n < total_planned and not allow_long:
            projected = ((perf_counter() - t0) / probe_n) * total_planned
            if projected > budget_seconds:
                raise RuntimeError(
                    f"meta:discover stopped after {probe_n} probe matches: projected {projected:.1f}s exceeds "
                    f"--budget-seconds {budget_seconds:.0f}s (pass --allow-long, --budget-seconds, or --workers)."
                )

    if eff_workers == 1 or total_planned <= 1:
        _run_slice(tasks[:probe_n], None)
        _check_budget()
        if probe_n < total_planned:
            _run_slice(tasks[probe_n:], None)
    else:
        with ProcessPoolExecutor(max_workers=eff_workers) as pool:
            _run_slice(tasks[:probe_n], pool)
            _check_budget()
            if probe_n < total_planned:
                _run_slice(tasks[probe_n:], pool)
    return completed


def _aggregate_pressure_reports(
    alliance_ids: list[str],
    meta_by_id: dict[str, dict[str, Any]],
    pressures: list[dict[str, Any]],
    completed: list[dict[str, Any]],
    n_seeds: int,
) -> list[dict[str, Any]]:
    n = len(alliance_ids)
    by_pressure: dict[int, list[dict[str, Any]]] = {idx: [] for idx in range(len(pressures))}
    for row in completed:
        by_pressure[row["pIdx"]].append(row)

    pressure_reports = []
    for p_idx, pres in enumerate(pressures):
        matrix = [[0.0] * n for _ in range(n)]
        se_matrix = [[0.0] * n for _ in range(n)]
        wins = [[0] * n for _ in range(n)]
        ties = [[0] * n for _ in range(n)]
        diag_acc = {aid: {"windowWaitS": 0.0, "defendS": 0.0, "doubleCommits": 0.0, "corridorBlocks": 0.0, "n": 0} for aid in alliance_ids}

        def _acc_diag(aid: str, buckets: dict[str, Any], prefix: str) -> None:
            acc = diag_acc[aid]
            for rid, b in buckets.items():
                if rid.startswith(prefix):
                    acc["windowWaitS"] += float(b.get("windowWaitS", 0.0))
                    acc["defendS"] += float(b.get("defendS", 0.0))
                    acc["doubleCommits"] += float(b.get("doubleCommits", 0.0))
                    acc["corridorBlocks"] += float(b.get("corridorBlocks", 0.0))
                    acc["n"] += 1

        pair_sides: dict[tuple[int, int, int], dict[str, float]] = {}
        pts_sum = {aid: 0.0 for aid in alliance_ids}
        pts_cnt = {aid: 0 for aid in alliance_ids}
        for row in by_pressure[p_idx]:
            i, j, kind = row["i"], row["j"], row["kind"]
            ai_id, aj_id = alliance_ids[i], alliance_ids[j]
            b_val = float(row["bluePts"])
            r_val = float(row["redPts"])
            if not (math.isfinite(b_val) and math.isfinite(r_val)):
                raise ValueError(f"Non-finite match score for {ai_id} vs {aj_id}: ({b_val}, {r_val})")
            if kind == "self":
                _acc_diag(ai_id, row["timeBuckets"], "B")
            elif kind == "fwd":
                _acc_diag(ai_id, row["timeBuckets"], "B")
                _acc_diag(aj_id, row["timeBuckets"], "R")
                pts_sum[ai_id] += b_val
                pts_cnt[ai_id] += 1
                pts_sum[aj_id] += r_val
                pts_cnt[aj_id] += 1
                pair_sides.setdefault((i, j, row["seed"]), {})["fwd"] = b_val - r_val
            else:
                _acc_diag(ai_id, row["timeBuckets"], "R")
                _acc_diag(aj_id, row["timeBuckets"], "B")
                pts_sum[ai_id] += r_val
                pts_cnt[ai_id] += 1
                pts_sum[aj_id] += b_val
                pts_cnt[aj_id] += 1
                pair_sides.setdefault((i, j, row["seed"]), {})["rev"] = r_val - b_val

        for i in range(n):
            for j in range(i + 1, n):
                margins = []
                for seed in range(1, n_seeds + 1):
                    sides = pair_sides.get((i, j, seed), {})
                    pair_m = 0.5 * (sides.get("fwd", 0.0) + sides.get("rev", 0.0))
                    margins.append(pair_m)
                    if pair_m > 1e-6:
                        wins[i][j] += 1
                    elif pair_m < -1e-6:
                        wins[j][i] += 1
                    else:
                        ties[i][j] += 1
                        ties[j][i] += 1
                mean_pair = sum(margins) / len(margins)
                cell_se = math.sqrt(sum((m - mean_pair) ** 2 for m in margins) / (len(margins) - 1) / len(margins)) if len(margins) >= 2 else 0.0
                matrix[i][j] = mean_pair
                matrix[j][i] = -mean_pair
                se_matrix[i][j] = cell_se
                se_matrix[j][i] = cell_se

        diag_avg = {
            aid: {
                "meanWindowWaitS": round(d["windowWaitS"] / max(1, d["n"]), 1),
                "meanDefendS": round(d["defendS"] / max(1, d["n"]), 1),
                "meanDoubleCommits": round(d["doubleCommits"] / max(1, d["n"]), 2),
                "meanCorridorBlocks": round(d["corridorBlocks"] / max(1, d["n"]), 2),
            }
            for aid, d in diag_acc.items()
        }
        mean_pts_by_id = {aid: pts_sum[aid] / pts_cnt[aid] for aid in alliance_ids if pts_cnt[aid] > 0}
        analyzed = analyze_payoff_matrix(
            alliance_ids, meta_by_id, matrix, wins, ties, diag_avg,
            se_matrix=se_matrix, n_seeds=n_seeds,
            mean_pts_by_id=mean_pts_by_id,
        )
        pressure_reports.append({"pressure": pres["label"], **analyzed})
    return pressure_reports


def _collect_behavior_warnings(
    scenario_path: Path,
    alliance_files: dict[str, tuple[Path, dict[str, Any]]],
) -> list[str]:
    warnings: list[str] = []
    try:
        sc_doc = json.loads(scenario_path.read_text(encoding="utf-8"))
        raw_tgts = sc_doc.get("scoringTargets") or {}
        flat_tgts: list[dict[str, Any]] = []
        for v in raw_tgts.values():
            if isinstance(v, list):
                flat_tgts.extend(x for x in v if isinstance(x, dict))
            elif isinstance(v, dict):
                flat_tgts.append(v)
        has_ferry = any(t.get("ferryXY") is not None for t in flat_tgts)
        has_endgame = bool(sc_doc.get("endgameTargets"))
        for aid, (apath, adoc) in alliance_files.items():
            for mem in adoc.get("members") or ():
                bref = mem.get("behavior")
                if not isinstance(bref, str):
                    continue
                bpath = (apath.parent / bref).resolve()
                if not bpath.exists():
                    continue
                bdoc = json.loads(bpath.read_text(encoding="utf-8"))
                mods = {str(b.get("module")) for b in (bdoc.get("behaviors") or ()) if isinstance(b, dict)}
                if "ferry_stock" in mods and not has_ferry:
                    warnings.append(f"Alliance {aid} slot {mem.get('slot')} uses ferry_stock, but scenario scoringTargets define no ferryXY.")
                if "endgame_climb" in mods and not has_endgame:
                    warnings.append(f"Alliance {aid} slot {mem.get('slot')} uses endgame_climb, but scenario defines no endgameTargets.")
    except (OSError, json.JSONDecodeError, ValueError, TypeError, KeyError, AttributeError) as exc:
        warnings.append(f"Skipped behavior-target cross-check: {exc}")
    return warnings


def discover_meta(
    scenario_path: Path,
    alliances_dir: Path | None,
    explicit_alliances: list[Path],
    *,
    pressures_raw: str | None = None,
    seeds: int = 1,
    seconds: float | None = None,
    workers: int | None = None,
    max_matches: int = 2000,
    budget_seconds: float = 300.0,
    allow_long: bool = False,
    export_ecosystems_dir: Path | None = None,
    pack_top_replays_dir: Path | None = None,
    replay_mode: str | None = None,
    archetypes_path: Path | None = None,
    require_checkpoints: bool = False,
    exploratory: bool = False,
    no_auto_combinations: bool = False,
    auto_combinations_screen_seeds: int = 2,
    auto_combinations_top_k: int = 6,
) -> dict[str, Any]:
    """Run the folder-driven K x K alliance tournament across pressure slices."""
    from concept_rehearsal import _load_scenario_and_run, pack_replay_viewer

    allow_fewer = archetypes_path is not None and not no_auto_combinations
    entries = discover_alliance_files(alliances_dir, explicit_alliances, allow_fewer=allow_fewer)
    archetype_coverage: dict[str, Any] | None = None
    auto_combo_summary: dict[str, Any] | None = None
    warnings: list[str] = []
    if archetypes_path is not None:
        if entries:
            entries, archetype_coverage, arch_warnings = resolve_alliances_with_archetypes(
                entries, archetypes_path, require_checkpoints=require_checkpoints, exploratory=exploratory,
            )
            warnings.extend(arch_warnings)
        if not no_auto_combinations:
            promoted_entries, auto_combo_summary = discover_auto_alliance_combinations(
                entries, archetypes_path, scenario_path,
                screen_seeds=auto_combinations_screen_seeds,
                top_k=auto_combinations_top_k,
                seconds=seconds,
                workers=workers,
            )
            entries = [*entries, *promoted_entries]
            if len(entries) < 2:
                raise ValueError("meta:discover requires at least 2 alliances after automatic archetype combination discovery")
        elif len(entries) < 2:
            raise ValueError("meta:discover requires at least 2 agent-frc/concept-alliance@1 JSON files")

    alliance_ids = [aid for aid, _, _ in entries]
    alliance_files = {aid: (p, doc) for aid, p, doc in entries}
    meta_by_id = {aid: doc for aid, _, doc in entries}
    pressures = parse_pressures(pressures_raw)
    n_seeds = max(1, int(seeds))

    replay_packed = None
    with tempfile.TemporaryDirectory(prefix="agent-frc-meta-alliances-") as tmp_dir_str:
        sim_paths = _materialize_alliances(entries, Path(tmp_dir_str)) if archetypes_path is not None else {aid: p for aid, p, _ in entries}
        tasks = _build_meta_tasks(entries, sim_paths, pressures, scenario_path, seconds, n_seeds)
        completed = _execute_meta_tasks(tasks, workers, max_matches, budget_seconds, allow_long, len(pressures))
        pressure_reports = _aggregate_pressure_reports(alliance_ids, meta_by_id, pressures, completed, n_seeds)
        primary = pressure_reports[-1]
        exported = export_balanced_ecosystems(export_ecosystems_dir, primary, alliance_files) if export_ecosystems_dir else []
        if pack_top_replays_dir is not None:
            eff_replay_mode = _resolve_meta_replay_mode(replay_mode)
            traces_to_pack: list[dict[str, Any]] = []
            keep_cp3a_ids: set[str] = set()
            for pres, slice_rep in zip(pressures, pressure_reports):
                c_id = slice_rep.get("championId")
                if not c_id:
                    slice_rep["featuredReplays"] = []
                    continue
                o_id = slice_rep.get("topCounterId") or (alliance_ids[1] if len(alliance_ids) > 1 else c_id)
                run_id = _build_cp3a_run_id(
                    c_id, o_id, pres["label"], multi_pressure=len(pressures) > 1
                )
                trace = _load_scenario_and_run(
                    scenario_path, eff_replay_mode, seconds, pres["overrides"], [], 1,
                    [], pres["swap_drivers"], None,
                    blue_alliance_path=sim_paths[c_id], red_alliance_path=sim_paths[o_id], save_frames=True,
                )
                summary = trace.get("summary") or {}
                title = (
                    f"CP3a Meta ({pres['label']}): {c_id} (BLUE) vs {o_id} (RED)"
                    if pres["label"] != "default"
                    else f"CP3a Meta: {c_id} (BLUE) vs {o_id} (RED)"
                )
                trace["runId"] = run_id
                trace["scenarioId"] = run_id
                trace["phase"] = "cp3a"
                trace["title"] = title
                slice_rep["featuredReplays"] = [{
                    "runId": run_id,
                    "kind": "champion-vs-counter",
                    "pressure": pres["label"],
                    "mode": summary.get("mode", eff_replay_mode),
                    "seed": 1,
                    "blueAllianceId": c_id,
                    "redAllianceId": o_id,
                    "title": title,
                    "score": {
                        "blue": summary.get("blueMatchPoints"),
                        "red": summary.get("redMatchPoints"),
                    },
                }]
                traces_to_pack.append(trace)
                keep_cp3a_ids.add(run_id)
            if traces_to_pack:
                _prune_stale_cp3a_runs(pack_top_replays_dir, keep_cp3a_ids)
                season_label = "Kickoff Alliance Tournament"
                existing_manifest_path = pack_top_replays_dir / "manifest.json"
                if existing_manifest_path.is_file():
                    try:
                        existing_doc = json.loads(existing_manifest_path.read_text(encoding="utf-8"))
                        if isinstance(existing_doc, dict) and str(existing_doc.get("seasonLabel") or "").strip():
                            season_label = "Season rehearsal"
                    except (OSError, json.JSONDecodeError):
                        pass
                pack_replay_viewer(pack_top_replays_dir, traces_to_pack, season_label)
                project_root = scenario_path.resolve().parent.parent
                try:
                    replay_packed = pack_top_replays_dir.resolve().relative_to(project_root).as_posix()
                except ValueError:
                    replay_packed = pack_top_replays_dir.as_posix()

    warnings.extend(_collect_behavior_warnings(scenario_path, alliance_files))
    return {
        "schema": "agent-frc/meta-discovery-report@1",
        "scenario": str(scenario_path),
        "seeds": seeds,
        "pressures": pressure_reports,
        "exportedEcosystems": exported,
        "packedReplayDir": replay_packed,
        **({"archetypeCoverage": archetype_coverage} if archetype_coverage is not None else {}),
        **({"autoCombinationDiscovery": auto_combo_summary} if auto_combo_summary is not None else {}),
        **({"warnings": warnings} if warnings else {}),
    }


def format_report_text(report: dict[str, Any]) -> str:
    lines = [f"Empirical Meta & Alliance Tournament ({report['scenario']}, seeds={report['seeds']})"]
    for warn in report.get("warnings") or ():
        lines.append(f"  [WARN] {warn}")
    for slice_rep in report.get("pressures") or ():
        lines.append(f"\n=== Pressure: {slice_rep['pressure']} ===")
        lines.append("Rank | Alliance | Authors | W-L-T | Mean (±SE) | Worst | Nash% | Class | Best Counter")
        for r in slice_rep.get("leaderboard") or ():
            auth = ", ".join(r.get("authors") or ()) or "-"
            wlt = f"{r['wins']}-{r['losses']}-{r['ties']}"
            ctr = f"{r['bestCounter']['id']} ({r['bestCounter']['margin']:+.1f})"
            se_val = float(r.get("meanSe", 0.0))
            mean_str = f"{r['meanMargin']:+.1f}±{se_val:.1f}"
            lines.append(
                f"  #{r['rank']} | {r['id']} | {auth} | {wlt} | {mean_str} | {r['worstMargin']:+.1f} | "
                f"{r['nashWeight'] * 100:4.0f}% | {r['roleClass']} | {ctr}"
            )
    if report.get("exportedEcosystems"):
        lines.append("\nExported balanced ecosystems: " + ", ".join(report["exportedEcosystems"]))
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="meta-discover", description="Folder-driven K x K alliance meta matrix, pressure sweeps, and student-pod tournament.")
    parser.add_argument("--scenario", required=True, type=Path)
    parser.add_argument("--alliances-dir", type=Path, default=None, help="Directory of agent-frc/concept-alliance@1 JSON files")
    parser.add_argument("--alliance", action="append", default=[], type=Path, dest="alliances", help="Explicit alliance JSON file(s)")
    parser.add_argument("--pressures", default="default", help="Pressure sweep: default | driver=rookie,veteran,elite | speed=3.5,4.2,5.0")
    parser.add_argument("--seeds", type=int, default=1)
    parser.add_argument("--seconds", type=float, default=None)
    parser.add_argument("--workers", type=int, default=None, help="Parallel worker processes (default: min(cpu_count, 8))")
    parser.add_argument("--max-matches", type=int, default=2000, help="Maximum planned matches allowed (default: 2000)")
    parser.add_argument("--budget-seconds", type=float, default=300.0, help="Probe-projected time budget in seconds (default: 300)")
    parser.add_argument("--allow-long", action="store_true", help="Continue even when the probe projection exceeds --budget-seconds")
    parser.add_argument("--export-ecosystems", type=Path, default=None, help="Directory to write balanced agent-frc/concept-ecosystem@1 casts")
    parser.add_argument("--pack-top-replays", "--pack-replays", dest="pack_top_replays", type=Path, default=None, help="Directory to pack featured CP3a champion-vs-counter replay(s) into the viewer")
    parser.add_argument("--replay-mode", choices=("physics3d", "kinematic"), default=None, help="Simulation mode for packed CP3a replays (default: physics3d if MuJoCo is installed, else kinematic)")
    parser.add_argument("--archetypes", type=Path, default=None, help="Optional CP2 kickoff/archetype-approval.json")
    parser.add_argument("--no-auto-combinations", action="store_true", help="Disable automatic C(A+R-1, R) archetype combination discovery")
    parser.add_argument("--auto-combinations-screen-seeds", type=int, default=2, help="Tier-1 kinematic screen seeds per unrepresented multiset trio (default: 2)")
    parser.add_argument("--auto-combinations-top-k", type=int, default=6, help="Maximum auto-discovered multiset trios promoted beyond Pareto frontier (default: 6)")
    parser.add_argument("--require-checkpoints", action="store_true", help="Require approved non-stale CP1->CP2 checkpoints")
    parser.add_argument("--exploratory", action="store_true", help="Allow exploratory CP1->CP2 checkpoints and stamp report exploratory")
    parser.add_argument("--checkpoint-status", default=None, help="Internal checkpoint status stamped by wrapper")
    parser.add_argument("--text", action="store_true", help="Print human-readable tournament leaderboard instead of JSON")
    parser.add_argument("--markdown-out", type=Path, default=None)
    parser.add_argument("--json-out", type=Path, default=None)
    args = parser.parse_args(argv)

    report = discover_meta(
        args.scenario, args.alliances_dir, args.alliances,
        pressures_raw=args.pressures, seeds=args.seeds, seconds=args.seconds,
        workers=args.workers, max_matches=args.max_matches,
        budget_seconds=args.budget_seconds, allow_long=args.allow_long,
        export_ecosystems_dir=args.export_ecosystems, pack_top_replays_dir=args.pack_top_replays,
        replay_mode=args.replay_mode,
        archetypes_path=args.archetypes, require_checkpoints=args.require_checkpoints,
        exploratory=args.exploratory,
        no_auto_combinations=args.no_auto_combinations,
        auto_combinations_screen_seeds=args.auto_combinations_screen_seeds,
        auto_combinations_top_k=args.auto_combinations_top_k,
    )
    if args.checkpoint_status:
        report["checkpointStatus"] = args.checkpoint_status
    elif args.exploratory:
        report["checkpointStatus"] = "exploratory"
    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8", newline="\n")
    if args.markdown_out is not None:
        args.markdown_out.parent.mkdir(parents=True, exist_ok=True)
        args.markdown_out.write_text(format_report_text(report) + "\n", encoding="utf-8", newline="\n")
    print(format_report_text(report) if args.text else json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
