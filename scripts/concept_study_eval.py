#!/usr/bin/env python3
"""Batch kernel evaluator and rules-basis verifier for ``agent-frc/concept-study@2``.

Evaluates base concept bots and one-at-a-time swept variants through the installed
``frc_design_kernel`` match solver (``kinematic`` or ``physics3d``) and native
``game_model`` referee across matched ``concept-rehearsal`` contexts and seeds.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys
import tempfile
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from concept_rehearsal import _load_scenario_and_run  # noqa: E402


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _scenario_basis(scenario_path: Path, ctx_id: str) -> dict[str, Any]:
    from game_model.answers import answers as gm_answers
    from game_model.snapshots import read_snapshot

    cfg = json.loads(scenario_path.read_text(encoding="utf-8"))
    base_dir = scenario_path.parent
    if cfg.get("season") and not cfg.get("seasonSnapshot"):
        season_name = str(cfg["season"])
        ans = gm_answers(season=season_name)
        game_input: dict[str, Any] = {"season": season_name}
        season_ref: str | None = season_name
        snapshot_path: str | None = None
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
    events = sorted(str(e) for e in cfg.get("physicalEvents", ()))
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


def evaluate_study(req: dict[str, Any]) -> dict[str, Any]:
    side = str(req["side"]).lower()
    opp = "red" if side == "blue" else "blue"
    mode = str(req.get("mode") or "kinematic")
    seconds = req.get("seconds")
    seeds = [int(s) for s in (req.get("seeds") or [1])]
    contexts = req["contexts"]
    candidates = req["candidates"]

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

    cells: list[dict[str, Any]] = []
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

        for ctx in contexts:
            ctx_id = str(ctx["id"])
            sc_path = Path(ctx["scenarioPath"]).resolve()
            eco_path = Path(ctx["ecosystemPath"]).resolve() if ctx.get("ecosystemPath") else None
            mirror_slots = list(ctx.get("mirrorSlots") or ())
            focal_id, focal_slot = focal_by_ctx[ctx_id]

            for cand in candidates:
                cid = str(cand["id"])
                swap_bots = [f"{focal_id}={cand_files[cid]}"]
                swap_beh = [f"{focal_id}={cand['behaviorPath']}"] if cand.get("behaviorPath") else []
                trials: list[dict[str, Any]] = []
                for seed in seeds:
                    res = _load_scenario_and_run(
                        sc_path,
                        mode,
                        float(seconds) if seconds is not None else None,
                        [],
                        swap_bots,
                        seed_override=seed,
                        swap_behaviors=swap_beh,
                        ecosystem_path=eco_path,
                        mirror_slots=mirror_slots,
                        save_frames=False,
                    )
                    readings = res.get("nativeOutcome", {}).get("readings") or []
                    chosen = next(
                        (r for r in readings if first_basis["reading"] is None or r.get("reading") == first_basis["reading"]),
                        readings[0] if readings else None,
                    )
                    score_obj = (chosen or {}).get("score", {})
                    alliances = score_obj.get("alliances", {})
                    blue_pts = alliances.get("BLUE", {}).get("match_points", {}).get("si")
                    red_pts = alliances.get("RED", {}).get("match_points", {}).get("si")
                    undecided = (chosen or {}).get("undecided") or []
                    is_complete = (
                        blue_pts is not None
                        and red_pts is not None
                        and bool(score_obj.get("complete"))
                        and not undecided
                    )
                    trials.append({
                        "seed": seed,
                        "status": "complete" if is_complete else "open",
                        "score": {"blue": float(blue_pts), "red": float(red_pts)} if (blue_pts is not None and red_pts is not None) else None,
                        "violationCount": int(res.get("summary", {}).get("violationCount", 0)),
                    })

                if all(t["status"] == "complete" and t["score"] is not None for t in trials):
                    avg_blue = sum(t["score"]["blue"] for t in trials) / len(trials)
                    avg_red = sum(t["score"]["red"] for t in trials) / len(trials)
                    avg_score = {"blue": avg_blue, "red": avg_red}
                    margin: float | None = avg_score[side] - avg_score[opp]
                else:
                    avg_score = None
                    margin = None

                cells.append({
                    "context": ctx_id,
                    "role": cid,
                    "focal": {"side": side, "slot": focal_slot, "robotId": focal_id},
                    "score": avg_score,
                    "margin": margin,
                    "trials": trials,
                })

    all_complete = all(c["score"] is not None for c in cells)
    return {
        "status": "complete" if all_complete else "open",
        "rules": rules,
        "firstSnapshotPath": first_basis["snapshotPath"],
        "contexts": [{"id": str(c["id"]), "basis": str(c["basis"]), "focalRobotId": focal_by_ctx[str(c["id"])][0]} for c in contexts],
        "cells": cells,
        "plannedMatches": len(contexts) * len(candidates) * len(seeds),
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
    for name in ("evaluate", "verify-basis"):
        p = sub.add_parser(name)
        p.add_argument("--request", type=Path, required=True)
    args = parser.parse_args(argv)
    req = json.loads(args.request.read_text(encoding="utf-8"))
    out = evaluate_study(req) if args.cmd == "evaluate" else verify_basis(req)
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
