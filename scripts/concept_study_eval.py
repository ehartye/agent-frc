#!/usr/bin/env python3
"""Batch kernel evaluator and rules-basis verifier for ``agent-frc/concept-study@2``.

Evaluates base concept bots and one-at-a-time swept variants through the installed
``frc_design_kernel`` match solver (``kinematic`` or ``physics3d``) and native
``game_model`` referee across matched ``concept-rehearsal`` contexts and seeds.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor, as_completed
import hashlib
import json
import os
from pathlib import Path
import re
import statistics
import sys
import tempfile
from time import perf_counter
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from concept_rehearsal import _load_scenario_and_run, attribute_match_incidents  # noqa: E402


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _scenario_basis(scenario_path: Path, ctx_id: str) -> dict[str, Any]:
    from game_model.answers import answers as gm_answers
    from game_model.installed import load_installed
    from game_model.snapshots import read_snapshot

    cfg = json.loads(scenario_path.read_text(encoding="utf-8"))
    base_dir = scenario_path.parent
    if cfg.get("season") and not cfg.get("seasonSnapshot"):
        season_name = str(cfg["season"])
        local_pack = (base_dir / season_name).resolve()
        if local_pack.is_dir() and (local_pack / "snapshot.json").is_file():
            snap = local_pack / "snapshot.json"
            fdir = (base_dir / cfg["fieldGeometryDir"]).resolve() if cfg.get("fieldGeometryDir") else (local_pack / "field")
            season_obj = read_snapshot(snap)
            ans = gm_answers(season_obj)
            game_input = {
                "snapshotSha256": _sha256(snap),
                "extractedSha256": _sha256(fdir / "extracted.json"),
                "authoredSha256": _sha256(fdir / "authored.json"),
            }
            season_ref = None
            snapshot_path = str(snap)
        else:
            ans = gm_answers(load_installed(season_name))
            game_input = {"season": season_name}
            season_ref = season_name
            snapshot_path = None
    else:
        snap = (base_dir / cfg["seasonSnapshot"]).resolve()
        fdir = (base_dir / cfg["fieldGeometryDir"]).resolve()
        season_obj = read_snapshot(snap)
        ans = gm_answers(season_obj)
        game_input = {
            "snapshotSha256": _sha256(snap),
            "extractedSha256": _sha256(fdir / "extracted.json"),
            "authoredSha256": _sha256(fdir / "authored.json"),
        }
        season_ref = None
        snapshot_path = str(snap)

    level = str(cfg.get("matchLevel", "QUALIFICATION"))
    events = sorted(str(e) for e in (cfg.get("physicalEvents") or cfg.get("events") or ()))
    reading = cfg.get("reading", None)
    return {
        "contextId": ctx_id,
        "season": season_ref,
        "snapshotPath": snapshot_path,
        "game": ans.get("season", {}).get("game_name") or str(cfg.get("id", "game")),
        "documents": ans.get("season", {}).get("documents", []),
        "gameInput": game_input,
        "eventContext": {"level": level, "events": events},
        "reading": reading,
        "modelVersion": ans.get("model_version"),
        "robots": cfg.get("robots", []),
    }


def _match_basis(a: dict[str, Any], b: dict[str, Any]) -> bool:
    keys = ("season", "game", "documents", "gameInput", "eventContext", "reading")
    return all(a.get(k) == b.get(k) for k in keys)


def _resolve_focal_robot(robots: list[dict[str, Any]], side: str, slot: int | str, ctx_id: str) -> tuple[str, int]:
    side_u = side.upper()
    if isinstance(slot, str):
        for row in robots:
            if str(row.get("id")) == slot:
                if str(row.get("alliance", "")).upper() != side_u:
                    raise ValueError(f"{ctx_id}: focal robot {slot} is not on side {side}.")
                return str(row["id"]), int(row["slot"])
        raise ValueError(f"{ctx_id}: select an existing focal robot ID ({slot} not found).")
    for row in robots:
        if str(row.get("alliance", "")).upper() == side_u and int(row.get("slot", -1)) == int(slot):
            return str(row["id"]), int(row["slot"])
    raise ValueError(f"{ctx_id}: select an existing focal robot slot ({side} slot {slot} not found).")


def _run_single_trial_task(task: dict[str, Any]) -> dict[str, Any]:
    """Run one independent (context, candidate, seed) match in a top-level picklable worker."""
    res = _load_scenario_and_run(
        Path(task["scenarioPath"]),
        task["mode"],
        float(task["seconds"]) if task["seconds"] is not None else None,
        list(task.get("setOverrides") or ()),
        list(task["swapBots"]),
        seed_override=int(task["seed"]),
        swap_behaviors=list(task["swapBehaviors"]),
        ecosystem_path=Path(task["ecosystemPath"]) if task["ecosystemPath"] else None,
        blue_alliance_path=Path(task["blueAlliancePath"]) if task.get("blueAlliancePath") else None,
        red_alliance_path=Path(task["redAlliancePath"]) if task.get("redAlliancePath") else None,
        mirror_slots=list(task["mirrorSlots"]),
        save_frames=False,
        rate_limits_override=task.get("rateLimits"),
        corridor_speed_overrides=task.get("corridorSpeedOverrides"),
        focal_robot_id=task["focalId"],
        same_as_focal_override=bool(task.get("sameAsFocal", False)),
        staffed_supply_interval_s=task.get("staffedSupplyIntervalS"),
        staffed_supply_count=task.get("staffedSupplyCount"),
        reuse_static=True,
    )
    readings = res.get("nativeOutcome", {}).get("readings") or []
    wanted_reading = task["reading"]
    chosen = next(
        (r for r in readings if wanted_reading is None or r.get("reading") == wanted_reading),
        readings[0] if readings else None,
    )
    score_obj = (chosen or {}).get("score", {})
    alliances = score_obj.get("alliances", {})
    blue_pts = alliances.get("BLUE", {}).get("match_points", {}).get("si")
    red_pts = alliances.get("RED", {}).get("match_points", {}).get("si")
    score_error = score_obj.get("error")
    incomplete_rows = [str(x) for x in (score_obj.get("incomplete") or ())]
    # Paid match points are complete iff the native scorer populated both alliances without a match-point error.
    # Judge-only undecided observations and untold RP/other-credit rows are reported alongside the ranking.
    is_complete = blue_pts is not None and red_pts is not None and not score_error

    undecided_counts: dict[tuple[str, str, str], int] = {}
    for entry in (chosen or {}).get("undecided") or ():
        if isinstance(entry, dict):
            key = (str(entry.get("test", "")), str(entry.get("fact", "")), str(entry.get("missing", "")))
            ticks = int(entry.get("ticks", 1))
        else:
            key = (str(entry), "", "")
            ticks = 1
        undecided_counts[key] = undecided_counts.get(key, 0) + ticks

    summary = res.get("summary") or {}
    fid = task["focalId"]
    tb = (summary.get("timeBuckets") or {}).get(fid) or {}
    focal_summary = {
        "slot": fid,
        "captured": int((summary.get("capturedCounts") or {}).get(fid, 0)),
        "shot": int((summary.get("shotCounts") or {}).get(fid, 0)),
        "placed": int((summary.get("placedCounts") or {}).get(fid, 0)),
        "banked": int((summary.get("bankedCounts") or {}).get(fid, 0)),
        "latchedAtS": (summary.get("latchedAtS") or {}).get(fid),
        "climbs": list((summary.get("climbs") or {}).get(fid) or ()),
        "confirmTimeouts": int(tb.get("confirmTimeouts", 0)),
        "noSolutions": int(tb.get("noSolutions", 0)),
        "idleS": round(float(tb.get("idleOrDisabledS", 0.0)), 2),
        "creditCounts": dict((summary.get("creditCountsByRobot") or {}).get(fid) or {}),
    }

    blue_rp = summary.get("blueRankingPoints")
    red_rp = summary.get("redRankingPoints")
    rp_pair = (
        {"blue": float(blue_rp), "red": float(red_rp)}
        if (blue_rp is not None and red_rp is not None)
        else None
    )

    raw_solo_audit = summary.get("soloAudit")
    solo_audit = (
        {
            **raw_solo_audit,
            "studyId": task.get("studyId") or raw_solo_audit.get("studyId"),
            "contextId": task["ctxId"],
            "candidateId": task["cid"],
        }
        if isinstance(raw_solo_audit, dict)
        else None
    )

    raw_violations = (chosen or {}).get("violations")
    if not isinstance(raw_violations, list):
        raw_violations = res.get("liveViolations") if isinstance(res.get("liveViolations"), list) else []
    incidents = attribute_match_incidents(
        summary.get("matchQc") if isinstance(summary.get("matchQc"), dict) else None,
        raw_violations,
        fid,
        task.get("side") or "blue",
        is_solo=bool(task.get("isSolo", False)),
    )

    return {
        "ctxId": task["ctxId"],
        "cid": task["cid"],
        "seed": int(task["seed"]),
        "durationS": float(res.get("durationS") if res.get("durationS") is not None else (task.get("seconds") if task.get("seconds") is not None else 166.0)),
        "status": "complete" if is_complete else "open",
        "score": {"blue": float(blue_pts), "red": float(red_pts)} if (blue_pts is not None and red_pts is not None) else None,
        "blueRankingPoints": float(blue_rp) if blue_rp is not None else None,
        "redRankingPoints": float(red_rp) if red_rp is not None else None,
        "rankingPoints": rp_pair,
        "bonusRankingPoints": summary.get("bonusRankingPoints") or {"BLUE": [], "RED": []},
        "awardLines": summary.get("awardLines") or {"BLUE": {}, "RED": {}},
        "deliveryRoutes": summary.get("deliveryRoutes") or {"ALLOWED": {}, "UNRESOLVED": {}, "VIOLATION": {}},
        "bankedCounts": summary.get("bankedCounts") or {},
        "climbs": summary.get("climbs") or {},
        "humanShots": int(summary.get("humanShots", 0)),
        "humanScored": int(summary.get("humanScored", 0)),
        "matchQc": summary.get("matchQc"),
        "violationCount": int(incidents["violationCount"] if raw_violations else summary.get("violationCount", 0)),
        "focalViolationCount": incidents["focalViolationCount"],
        "offFocalViolationCount": incidents["offFocalViolationCount"],
        "foulMarkers": incidents["foulMarkers"],
        "focalQcPassed": incidents["focalQcPassed"],
        "fleetQcPassed": incidents["fleetQcPassed"],
        "focalQcFailures": incidents["focalQcFailures"],
        "offFocalQcFailures": incidents["offFocalQcFailures"],
        "scoreError": str(score_error) if score_error else None,
        "incompleteRows": incomplete_rows,
        "undecidedSummary": [[k[0], k[1], k[2], v] for k, v in undecided_counts.items()],
        "rateLimitsInEffect": summary.get("rateLimitsInEffect"),
        "focalRateLimited": bool((summary.get("rateLimitedRobots") or {}).get(fid)),
        "focalSummary": focal_summary,
        **({"soloAudit": solo_audit} if solo_audit is not None else {}),
    }


def _collect_study_basis(req: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, tuple[str, int]], dict[str, Any]]:
    side = str(req["side"]).lower()
    contexts = req["contexts"]
    bases: list[dict[str, Any]] = []
    focal_by_ctx: dict[str, tuple[str, int]] = {}
    for ctx in contexts:
        ctx_id = str(ctx["id"])
        sc_path = Path(ctx["scenarioPath"]).resolve()
        basis = _scenario_basis(sc_path, ctx_id)
        if bases and not _match_basis(bases[0], basis):
            raise ValueError(
                f"{ctx_id}: its native game inputs, document edition, event context or modeled reading differ from the study basis."
            )
        focal_by_ctx[ctx_id] = _resolve_focal_robot(basis["robots"], side, ctx["slot"], ctx_id)
        bases.append(basis)
    first_basis = bases[0]
    rules = {
        "season": first_basis["season"],
        "game": first_basis["game"],
        "documents": first_basis["documents"],
        "gameInput": first_basis["gameInput"],
        "eventContext": first_basis["eventContext"],
        "reading": first_basis["reading"],
        "modelVersion": first_basis["modelVersion"],
    }
    return bases, focal_by_ctx, rules


def inspect_basis(req: dict[str, Any]) -> dict[str, Any]:
    bases, _focal_by_ctx, rules = _collect_study_basis(req)
    return {"rules": rules, "firstSnapshotPath": bases[0]["snapshotPath"]}


def _aggregate_cell_opportunities(trials: list[dict[str, Any]], side: str, focal_id: str) -> dict[str, Any]:
    n = len(trials)
    if n == 0:
        return {
            "meanRp": None,
            "rankingPoints": None,
            "bonusRpRates": {},
            "awardMeans": {},
            "routeMeans": {"ALLOWED": {}, "UNRESOLVED": {}, "VIOLATION": {}, "bankedFocalMean": 0.0, "humanShotsMean": 0.0, "humanScoredMean": 0.0},
            "climbMeans": {"focalRate": 0.0, "focalLevels": {}, "allLevels": {}},
        }
    side_u = side.upper()
    rp_vals = [t["rankingPoints"] for t in trials if isinstance(t.get("rankingPoints"), dict)]
    if rp_vals:
        avg_blue_rp = round(sum(float(x["blue"]) for x in rp_vals) / len(rp_vals), 3)
        avg_red_rp = round(sum(float(x["red"]) for x in rp_vals) / len(rp_vals), 3)
        rp_pair = {"blue": avg_blue_rp, "red": avg_red_rp}
        mean_rp = rp_pair[side]
    else:
        rp_pair = None
        mean_rp = None

    bonus_counts: dict[str, int] = {}
    award_sums: dict[str, float] = {}
    route_sums: dict[str, dict[str, float]] = {"ALLOWED": {}, "UNRESOLVED": {}, "VIOLATION": {}}
    banked_focal_sum = 0.0
    human_shots_sum = 0.0
    human_scored_sum = 0.0
    focal_climb_hits = 0
    focal_level_counts: dict[str, int] = {}
    all_level_counts: dict[str, int] = {}

    for t in trials:
        for b_id in (t.get("bonusRankingPoints") or {}).get(side_u) or ():
            bonus_counts[str(b_id)] = bonus_counts.get(str(b_id), 0) + 1
        for aw_id, amt in ((t.get("awardLines") or {}).get(side_u) or {}).items():
            award_sums[str(aw_id)] = award_sums.get(str(aw_id), 0.0) + float(amt)
        dr = t.get("deliveryRoutes") or {}
        for status_k in ("ALLOWED", "UNRESOLVED", "VIOLATION"):
            for r_id, cnt in (dr.get(status_k) or {}).items():
                bucket = route_sums[status_k]
                bucket[str(r_id)] = bucket.get(str(r_id), 0.0) + float(cnt)
        banked_focal_sum += float((t.get("bankedCounts") or {}).get(focal_id, 0))
        human_shots_sum += float(t.get("humanShots", 0))
        human_scored_sum += float(t.get("humanScored", 0))
        climbs_map = t.get("climbs") or {}
        f_climbs = climbs_map.get(focal_id) or []
        if f_climbs:
            focal_climb_hits += 1
        for cl in f_climbs:
            tag = f"{cl.get('period', 'TELEOP')}:L{int(cl.get('levelRank', 1))}"
            focal_level_counts[tag] = focal_level_counts.get(tag, 0) + 1
        for rid_c, r_climbs in climbs_map.items():
            if not isinstance(r_climbs, list):
                continue
            for cl in r_climbs:
                tag = f"{cl.get('period', 'TELEOP')}:L{int(cl.get('levelRank', 1))}"
                all_level_counts[tag] = all_level_counts.get(tag, 0) + 1

    return {
        "meanRp": mean_rp,
        "rankingPoints": rp_pair,
        "bonusRpRates": {k: round(v / n, 4) for k, v in sorted(bonus_counts.items())},
        "awardMeans": {k: round(v / n, 4) for k, v in sorted(award_sums.items())},
        "routeMeans": {
            "ALLOWED": {k: round(v / n, 4) for k, v in sorted(route_sums["ALLOWED"].items())},
            "UNRESOLVED": {k: round(v / n, 4) for k, v in sorted(route_sums["UNRESOLVED"].items())},
            "VIOLATION": {k: round(v / n, 4) for k, v in sorted(route_sums["VIOLATION"].items())},
            "bankedFocalMean": round(banked_focal_sum / n, 4),
            "humanShotsMean": round(human_shots_sum / n, 4),
            "humanScoredMean": round(human_scored_sum / n, 4),
        },
        "climbMeans": {
            "focalRate": round(focal_climb_hits / n, 4),
            "focalLevels": {k: round(v / n, 4) for k, v in sorted(focal_level_counts.items())},
            "allLevels": {k: round(v / n, 4) for k, v in sorted(all_level_counts.items())},
        },
    }


def evaluate_study(req: dict[str, Any]) -> dict[str, Any]:
    side = str(req["side"]).lower()
    opp = "red" if side == "blue" else "blue"
    mode = str(req.get("mode") or "kinematic")
    seconds = req.get("seconds")
    seeds = [int(s) for s in (req.get("seeds") or [1])]
    contexts = req["contexts"]
    candidates = req["candidates"]
    allow_long = bool(req.get("allowLong", False))
    strict_qc = bool(req.get("strictQc", False))
    strict_qc_all_bots = bool(req.get("strictQcAllBots", False))
    allow_violations = bool(req.get("allowViolations", False))
    is_solo_study = bool(req.get("solo", False))
    budget_s = float(req.get("budgetSeconds") or 300.0)
    requested_workers = req.get("workers")
    rate_limits = req.get("rateLimits") if isinstance(req.get("rateLimits"), dict) else None

    bases, focal_by_ctx, rules = _collect_study_basis(req)
    first_basis = bases[0]

    with tempfile.TemporaryDirectory(prefix="agent-frc-concept-study-") as tmp_dir:
        tmp = Path(tmp_dir)
        cand_files: dict[str, Path] = {}
        for idx, cand in enumerate(candidates):
            p = tmp / f"cand_{idx}.json"
            doc = dict(cand["conceptDoc"])
            if "id" in doc:
                doc["id"] = re.sub(r"[^a-z0-9_-]+", "_", str(doc["id"]).lower()).strip("_-") or f"cand_{idx}"
            p.write_text(json.dumps(doc), encoding="utf-8")
            cand_files[str(cand["id"])] = p

        tasks: list[dict[str, Any]] = []
        for ctx in contexts:
            ctx_id = str(ctx["id"])
            sc_path = str(Path(ctx["scenarioPath"]).resolve())
            eco_path = str(Path(ctx["ecosystemPath"]).resolve()) if ctx.get("ecosystemPath") else None
            blue_al_path = str(Path(ctx["blueAlliancePath"]).resolve()) if ctx.get("blueAlliancePath") else None
            red_al_path = str(Path(ctx["redAlliancePath"]).resolve()) if ctx.get("redAlliancePath") else None
            mirror_slots = list(ctx.get("mirrorSlots") or ())
            ctx_rate_limits = ctx.get("rateLimits") if isinstance(ctx.get("rateLimits"), dict) else rate_limits
            ctx_corridor_speeds = ctx.get("corridorSpeedOverrides") if isinstance(ctx.get("corridorSpeedOverrides"), dict) else None
            ctx_same_as_focal = bool(ctx.get("sameAsFocal", False))
            ctx_base_only = bool(ctx.get("baseOnly", False))
            ctx_staffed_interval = ctx.get("staffedSupplyIntervalS")
            ctx_staffed_count = ctx.get("staffedSupplyCount")
            focal_id, _focal_slot = focal_by_ctx[ctx_id]
            for cand in candidates:
                if ctx_base_only and bool(cand.get("isVariant", False)):
                    continue
                cid = str(cand["id"])
                swap_bots = [f"{focal_id}={cand_files[cid]}"]
                swap_beh = [f"{focal_id}={cand['behaviorPath']}"] if cand.get("behaviorPath") else []
                raw_ov = cand.get("overrides")
                set_overrides = (
                    [
                        f"{focal_id}:{k}={str(v).lower() if isinstance(v, bool) else v}"
                        for k, v in raw_ov.items()
                    ]
                    if isinstance(raw_ov, dict) and raw_ov
                    else []
                )
                for seed in seeds:
                    tasks.append({
                        "studyId": req.get("studyId") or None,
                        "ctxId": ctx_id,
                        "cid": cid,
                        "seed": seed,
                        "side": side,
                        "isSolo": is_solo_study,
                        "scenarioPath": sc_path,
                        "mode": mode,
                        "seconds": seconds,
                        "setOverrides": set_overrides,
                        "swapBots": swap_bots,
                        "swapBehaviors": swap_beh,
                        "ecosystemPath": eco_path,
                        "blueAlliancePath": blue_al_path,
                        "redAlliancePath": red_al_path,
                        "mirrorSlots": mirror_slots,
                        "reading": first_basis["reading"],
                        "focalId": focal_id,
                        "rateLimits": ctx_rate_limits,
                        "corridorSpeedOverrides": ctx_corridor_speeds,
                        "sameAsFocal": ctx_same_as_focal,
                        "staffedSupplyIntervalS": ctx_staffed_interval,
                        "staffedSupplyCount": ctx_staffed_count,
                    })

        results_list: list[dict[str, Any]] = []
        default_workers = min(os.cpu_count() or 4, 8)
        workers = max(1, min(int(requested_workers) if requested_workers is not None else default_workers, max(1, len(tasks))))

        def _record_trial(row: dict[str, Any]) -> None:
            results_list.append(row)
            print(f"[concept:study] {len(results_list)}/{len(tasks)} matches complete", file=sys.stderr, flush=True)

        t0 = perf_counter()
        if not tasks:
            pass
        elif workers == 1 or len(tasks) <= 1:
            probe_n = min(3, len(tasks))
            for task in tasks[:probe_n]:
                _record_trial(_run_single_trial_task(task))
            if probe_n < len(tasks) and not allow_long:
                elapsed = perf_counter() - t0
                projected = (elapsed / probe_n) * len(tasks)
                if projected > budget_s:
                    return {
                        "status": "stopped",
                        "reason": "time-budget",
                        "projectedSeconds": round(projected, 1),
                        "plannedMatches": len(tasks),
                    }
            for task in tasks[probe_n:]:
                _record_trial(_run_single_trial_task(task))
        else:
            probe_n = min(max(workers, 3), len(tasks))
            pool = ProcessPoolExecutor(max_workers=workers)
            probe_futs: list[Any] = []
            rest_futs: list[Any] = []
            aborted = False
            try:
                probe_futs = [pool.submit(_run_single_trial_task, t) for t in tasks[:probe_n]]
                for fut in as_completed(probe_futs):
                    _record_trial(fut.result())
                if probe_n < len(tasks) and not allow_long:
                    elapsed = perf_counter() - t0
                    projected = (elapsed / probe_n) * len(tasks)
                    if projected > budget_s:
                        return {
                            "status": "stopped",
                            "reason": "time-budget",
                            "projectedSeconds": round(projected, 1),
                            "plannedMatches": len(tasks),
                        }
                if probe_n < len(tasks):
                    rest_futs = [pool.submit(_run_single_trial_task, t) for t in tasks[probe_n:]]
                    for fut in as_completed(rest_futs):
                        _record_trial(fut.result())
            except BaseException:
                aborted = True
                for fut in (*probe_futs, *rest_futs):
                    fut.cancel()
                pool.shutdown(wait=False, cancel_futures=True)
                for proc in list((getattr(pool, "_processes", None) or {}).values()):
                    if proc.is_alive():
                        proc.terminate()
                for proc in list((getattr(pool, "_processes", None) or {}).values()):
                    proc.join(timeout=2.0)
                    if proc.is_alive():
                        proc.kill()
                        proc.join(timeout=1.0)
                pool.shutdown(wait=True, cancel_futures=True)
                raise
            finally:
                if not aborted:
                    pool.shutdown(wait=True, cancel_futures=True)

    by_cell: dict[tuple[str, str], list[dict[str, Any]]] = {}
    open_tests: dict[tuple[str, str, str], list[int]] = {}
    incomplete_notes: set[str] = set()
    open_reasons: list[str] = []

    for row in results_list:
        by_cell.setdefault((row["ctxId"], row["cid"]), []).append(row)
        for test_id, fact, missing, ticks in row["undecidedSummary"]:
            bucket = open_tests.setdefault((test_id, fact, missing), [0, 0])
            bucket[0] += 1
            bucket[1] += int(ticks)
        for note in row["incompleteRows"]:
            incomplete_notes.add(note)
        if row["status"] != "complete":
            why = row["scoreError"] or ("; ".join(row["incompleteRows"]) if row["incompleteRows"] else "incomplete paid match points")
            if why not in open_reasons:
                open_reasons.append(why)

    cells: list[dict[str, Any]] = []
    qc_failure_count = 0
    ecosystem_qc_warnings: list[str] = []
    study_foul_markers: list[dict[str, Any]] = []
    for ctx in contexts:
        ctx_id = str(ctx["id"])
        focal_id, focal_slot = focal_by_ctx[ctx_id]
        for cand in candidates:
            if bool(ctx.get("baseOnly", False)) and bool(cand.get("isVariant", False)):
                continue
            cid = str(cand["id"])
            raw_trials = sorted(by_cell.get((ctx_id, cid), ()), key=lambda r: seeds.index(r["seed"]))
            trials = [
                {
                    "seed": r["seed"],
                    "status": r["status"],
                    "score": r["score"],
                    "violationCount": int(r.get("violationCount", 0)),
                    "focalViolationCount": int(r.get("focalViolationCount", 0)),
                    "offFocalViolationCount": int(r.get("offFocalViolationCount", 0)),
                    "focalQcPassed": bool(r.get("focalQcPassed", True)),
                    "fleetQcPassed": bool(r.get("fleetQcPassed", True)),
                    **({"foulMarkers": r["foulMarkers"]} if r.get("foulMarkers") else {}),
                    **({"rankingPoints": r["rankingPoints"], "blueRankingPoints": r["blueRankingPoints"], "redRankingPoints": r["redRankingPoints"]} if r.get("rankingPoints") is not None else {}),
                    **({"bonusRankingPoints": r["bonusRankingPoints"]} if r.get("bonusRankingPoints") is not None else {}),
                    **({"awardLines": r["awardLines"]} if r.get("awardLines") is not None else {}),
                    **({"deliveryRoutes": r["deliveryRoutes"]} if r.get("deliveryRoutes") is not None else {}),
                    **({"bankedCounts": r["bankedCounts"]} if r.get("bankedCounts") is not None else {}),
                    **({"climbs": r["climbs"]} if r.get("climbs") is not None else {}),
                    "humanShots": int(r.get("humanShots", 0)),
                    "humanScored": int(r.get("humanScored", 0)),
                    **({"matchQc": r["matchQc"]} if r.get("matchQc") is not None else {}),
                    **({"focalSummary": r["focalSummary"]} if r.get("focalSummary") else {}),
                    **({"soloAudit": r["soloAudit"]} if r.get("soloAudit") is not None else {}),
                }
                for r in raw_trials
            ]
            cell_warnings: list[str] = []
            cell_foul_markers: list[dict[str, Any]] = []
            tot_timeouts = sum(int((t.get("focalSummary") or {}).get("confirmTimeouts", 0)) for t in trials)
            if tot_timeouts > 0:
                cell_warnings.append(f"confirmTimeouts ({tot_timeouts} across {len(trials)} trial(s))")
            for r, t in zip(raw_trials, trials):
                qc = t.get("matchQc")
                focal_qc_fails = list(r.get("focalQcFailures") or ())
                off_focal_qc_fails = list(r.get("offFocalQcFailures") or ())
                fleet_qc_bad = isinstance(qc, dict) and not qc.get("passed", True)
                focal_qc_bad = not bool(t.get("focalQcPassed", True))
                focal_viol_cnt = int(t.get("focalViolationCount", 0))
                off_focal_viol_cnt = int(t.get("offFocalViolationCount", 0))
                viol_cnt = int(t.get("violationCount", 0))

                qc_bad = fleet_qc_bad if strict_qc_all_bots else focal_qc_bad
                viol_bad = (
                    strict_qc
                    and (not allow_violations)
                    and ((viol_cnt > 0) if strict_qc_all_bots else (focal_viol_cnt > 0))
                )
                sa = t.get("soloAudit")
                trial_dur = float(r.get("durationS") if r.get("durationS") is not None else (seconds if seconds is not None else 166.0))
                solo_bad = (
                    strict_qc
                    and trial_dur >= 45.0
                    and isinstance(sa, dict)
                    and sa.get("allChecksPassed") is False
                )
                if (strict_qc and qc_bad) or viol_bad or solo_bad:
                    qc_failure_count += 1

                if focal_qc_bad:
                    detail = "; ".join(str(x.get("detail") or x.get("code") or x) for x in focal_qc_fails[:2])
                    cell_warnings.append(f"seed {t['seed']} focal matchQc failed: {detail or 'matchQc failed'}")
                if off_focal_qc_fails:
                    off_detail = "; ".join(str(x.get("detail") or x.get("code") or x) for x in off_focal_qc_fails[:2])
                    msg = f"{cid} @ {ctx_id} seed {t['seed']} off-focal matchQc: {off_detail or 'matchQc failed'}"
                    ecosystem_qc_warnings.append(msg)
                    cell_warnings.append(f"seed {t['seed']} off-focal matchQc: {off_detail or 'matchQc failed'}")
                if viol_bad:
                    scope_lbl = "all-bot" if strict_qc_all_bots else "focal"
                    cell_warnings.append(f"seed {t['seed']} recorded {viol_cnt if strict_qc_all_bots else focal_viol_cnt} {scope_lbl} native rule violation(s)")
                if off_focal_viol_cnt > 0:
                    msg = f"{cid} @ {ctx_id} seed {t['seed']} recorded {off_focal_viol_cnt} off-focal native rule violation(s)"
                    ecosystem_qc_warnings.append(msg)
                    if not strict_qc_all_bots:
                        cell_warnings.append(f"seed {t['seed']} off-focal foul(s): {off_focal_viol_cnt}")
                if solo_bad and not qc_bad:
                    detail = sa.get("explanation") or ", ".join(str(c) for c in (sa.get("failureCodes") or ())) or "solo expectation audit failed"
                    cell_warnings.append(f"seed {t['seed']} soloAudit failed: {detail}")
                for fm in (t.get("foulMarkers") or ()):
                    cell_foul_markers.append(fm)
                    study_foul_markers.append({**fm, "context": ctx_id, "role": cid, "seed": t["seed"]})
            cell_total_violations = sum(int(t.get("violationCount", 0)) for t in trials)
            if trials and all(
                int((t.get("focalSummary") or {}).get("captured", 0)) == 0
                and int((t.get("focalSummary") or {}).get("shot", 0)) == 0
                and int((t.get("focalSummary") or {}).get("placed", 0)) == 0
                and int((t.get("focalSummary") or {}).get("banked", 0)) == 0
                for t in trials
            ):
                cell_warnings.append("focal robot recorded 0 captures/shots/placements in every trial")
            if trials and all(t["status"] == "complete" and t["score"] is not None for t in trials):
                avg_blue = sum(t["score"]["blue"] for t in trials) / len(trials)
                avg_red = sum(t["score"]["red"] for t in trials) / len(trials)
                avg_score = {"blue": avg_blue, "red": avg_red}
                margin: float | None = avg_score[side] - avg_score[opp]
                m_list = [t["score"][side] - t["score"][opp] for t in trials]
                margin_spread: dict[str, float] | None = {
                    "min": round(min(m_list), 3),
                    "max": round(max(m_list), 3),
                    "range": round(max(m_list) - min(m_list), 3),
                    "stdDev": round(statistics.pstdev(m_list), 3) if len(m_list) > 1 else 0.0,
                }
            else:
                avg_score = None
                margin = None
                margin_spread = None

            opp_agg = _aggregate_cell_opportunities(trials, side, focal_id)
            cells.append({
                "context": ctx_id,
                "role": cid,
                "focal": {"side": side, "slot": focal_slot, "robotId": focal_id},
                "score": avg_score,
                "margin": margin,
                "marginSpread": margin_spread,
                "totalViolations": cell_total_violations,
                "focalViolationCount": sum(int(t.get("focalViolationCount", 0)) for t in trials),
                "offFocalViolationCount": sum(int(t.get("offFocalViolationCount", 0)) for t in trials),
                "focalQcPassed": all(bool(t.get("focalQcPassed", True)) for t in trials) if trials else True,
                "fleetQcPassed": all(bool(t.get("fleetQcPassed", True)) for t in trials) if trials else True,
                **({"foulMarkers": cell_foul_markers} if cell_foul_markers else {}),
                **opp_agg,
                "trials": trials,
                **({"warnings": cell_warnings} if cell_warnings else {}),
            })

    all_complete = all(c["score"] is not None for c in cells)
    open_referee_tests = [
        {"test": k[0], "fact": k[1], "missing": k[2], "trials": v[0], "ticks": v[1]}
        for k, v in sorted(open_tests.items())
    ]
    rate_limits_in_effect = next((r.get("rateLimitsInEffect") for r in results_list if r.get("rateLimitsInEffect")), rate_limits)
    rate_limited_candidates = sorted({r["cid"] for r in results_list if r.get("focalRateLimited")})
    overall_total_violations = sum(int(r.get("violationCount", 0)) for r in results_list)
    overall_opp = _aggregate_cell_opportunities(results_list, side, focal_by_ctx[str(contexts[0]["id"])][0]) if contexts else {}
    if overall_opp is not None:
        overall_opp["totalViolations"] = overall_total_violations
    return {
        "status": "complete" if all_complete else "open",
        "openReason": "; ".join(open_reasons) if open_reasons else None,
        "strictQc": strict_qc,
        "strictQcAllBots": strict_qc_all_bots,
        "allowViolations": allow_violations,
        "qcPassed": qc_failure_count == 0,
        "qcFailureCount": qc_failure_count,
        "totalViolations": overall_total_violations,
        **({"ecosystemQcWarnings": ecosystem_qc_warnings} if ecosystem_qc_warnings else {}),
        **({"foulMarkers": study_foul_markers} if study_foul_markers else {}),
        "rules": rules,
        "firstSnapshotPath": first_basis["snapshotPath"],
        "contexts": [
            {
                "id": str(c["id"]),
                "basis": str(c["basis"]),
                "focalRobotId": focal_by_ctx[str(c["id"])][0],
                **({"baseContext": c["baseContext"]} if c.get("baseContext") else {}),
                **({"partnerSet": c["partnerSet"]} if c.get("partnerSet") else {}),
                **({"baseOnly": True} if c.get("baseOnly") else {}),
                **({"scenarioAxis": c["scenarioAxis"], "scenarioValue": c["scenarioValue"]} if c.get("scenarioAxis") else {}),
            }
            for c in contexts
        ],
        "cells": cells,
        "summary": overall_opp,
        "openRefereeTests": open_referee_tests,
        "incompleteScoreNotes": sorted(incomplete_notes),
        "rateLimitsInEffect": rate_limits_in_effect,
        "rateLimitedCandidates": rate_limited_candidates,
        "plannedMatches": len(tasks),
        "workers": workers,
    }


def verify_basis(req: dict[str, Any]) -> dict[str, Any]:
    expected = req["expectedRules"]
    for ctx in req["contexts"]:
        ctx_id = str(ctx["id"])
        basis = _scenario_basis(Path(ctx["scenarioPath"]).resolve(), ctx_id)
        if not _match_basis(basis, expected):
            raise ValueError(
                f"{ctx_id}: its native game inputs, document edition, event context or modeled reading differ from the study basis."
            )
    return {"ok": True}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Kernel batch evaluator for concept-study@2.")
    sub = parser.add_subparsers(dest="cmd", required=True)
    for name in ("evaluate", "verify-basis", "inspect-basis"):
        p = sub.add_parser(name)
        p.add_argument("--request", type=Path, required=True)
        if name == "evaluate":
            p.add_argument("--workers", type=int, default=None)
    args = parser.parse_args(argv)
    req = json.loads(args.request.read_text(encoding="utf-8"))
    if getattr(args, "workers", None) is not None:
        req["workers"] = args.workers
    if args.cmd == "evaluate":
        out = evaluate_study(req)
    elif args.cmd == "inspect-basis":
        out = inspect_basis(req)
    else:
        out = verify_basis(req)
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
