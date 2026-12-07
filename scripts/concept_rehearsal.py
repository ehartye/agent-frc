"""Thin coding-agent runner for two-tier concept match rehearsals and conversational sweeps.

Converts ``agent-frc/concept-bot@1`` JSON (in, lb, deg) to SI ``ConceptRobotSpec``,
calls ``frc_design_kernel.trials.{concept_kinematic,concept_mujoco}``, attaches
student-facing ``bottleneckHint`` coaching strings from numeric ``timeBuckets``,
and optionally packs a self-contained WebGL2 3D replay viewer from ``templates/concept-replay/``.
"""

from __future__ import annotations

import argparse
import copy
import json
from math import pi, radians
from pathlib import Path
import shutil
import sys
from typing import Any

IN_TO_M = 0.0254
LB_TO_KG = 0.45359237
REPO_ROOT = Path(__file__).resolve().parents[1]
VIEWER_TEMPLATE_DIR = REPO_ROOT / "templates" / "concept-replay"


def _val(obj: Any, default: float | None = None) -> float:
    if obj is None:
        if default is None:
            raise ValueError("missing required quantity")
        return float(default)
    if isinstance(obj, (int, float)):
        return float(obj)
    if "value" in obj:
        return float(obj["value"])
    if "min" in obj and "max" in obj:
        return 0.5 * (float(obj["min"]) + float(obj["max"]))
    raise ValueError(f"unsupported quantity shape: {obj}")


def _range(obj: Any, default: tuple[float, float] | None = None) -> tuple[float, float]:
    if obj is None:
        if default is None:
            raise ValueError("missing required range")
        return default
    if isinstance(obj, (int, float)):
        v = float(obj)
        return v, v
    if "min" in obj and "max" in obj:
        return float(obj["min"]), float(obj["max"])
    if "value" in obj:
        v = float(obj["value"])
        return v, v
    raise ValueError(f"unsupported range shape: {obj}")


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
    """Return a copy of a concept-bot@1 document with one dot-path overridden in memory."""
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


def bottleneck_hint_from_buckets(buckets: dict[str, Any], latched_s: float | None = None) -> str:
    """Turn kernel numeric timeBuckets into one concise, season-neutral coaching hint."""
    w_wait = float(buckets.get("windowWaitS", 0.0))
    t_empty = float(buckets.get("travelEmptyS", 0.0))
    t_loaded = float(buckets.get("travelLoadedS", 0.0))
    t_acq = float(buckets.get("acquireS", 0.0))
    t_del = float(buckets.get("deliverS", 0.0))
    t_end = float(buckets.get("endgameS", 0.0))
    if w_wait >= 18.0:
        return f"Window-wait bound ({w_wait:.0f}s sitting full): test larger capacity or ferry_stock"
    if t_empty > t_loaded + 18.0 and t_empty >= 30.0:
        return f"Empty-travel bound ({t_empty:.0f}s): test dual-face intake or higher topSpeedInS"
    if t_loaded >= 32.0:
        return f"Loaded-return bound ({t_loaded:.0f}s): test low-clearance corridor envelope or shoot-on-the-move"
    if t_acq >= 24.0:
        return f"Acquisition bound ({t_acq:.0f}s): test wider intake or faster secondsPerPiece"
    if t_end >= 12.0 and latched_s is None:
        return f"Endgame approach missed latch ({t_end:.0f}s): start endgame earlier or widen approach"
    return f"Balanced loop ({t_del:.0f}s scoring, {t_empty + t_loaded:.0f}s travel, {w_wait:.0f}s window-wait)"


def attach_coaching_hints(summary: dict[str, Any]) -> dict[str, Any]:
    """Attach season-neutral ``bottleneckHint`` entries onto a kernel summary's timeBuckets."""
    out = copy.deepcopy(summary)
    buckets_map = out.get("timeBuckets") or {}
    latched_map = out.get("latchedAtS") or {}
    diagnostics = {}
    for rid, b in buckets_map.items():
        diagnostics[rid] = {**b, "bottleneckHint": bottleneck_hint_from_buckets(b, latched_map.get(rid))}
    out["timeDiagnostics"] = diagnostics
    return out


def concept_bot_to_si_spec(raw: dict[str, Any], source: str = "<dict>"):
    """Convert an ``agent-frc/concept-bot@1`` JSON dict into a kernel SI ``ConceptRobotSpec``."""
    from frc_design_kernel.trials.concept_spec import (
        ConceptRobotSpec,
        EndgamePortSpec,
        IntakePortSpec,
        OutputPortSpec,
    )

    if raw.get("schema") != "agent-frc/concept-bot@1":
        raise ValueError(f"{source}: expected schema agent-frc/concept-bot@1")
    body, drive, storage = raw["body"], raw["drive"], raw["storage"]
    cap = int(round(_val(next(iter(storage["capacity"].values())))))

    inputs = []
    for inp in raw["inputs"]:
        acq_min, acq_max = _range(inp.get("acquireHeightIn"), (0.0, 8.0))
        inputs.append(IntakePortSpec(
            id=str(inp["id"]), face=str(inp["face"]),
            width_m=_val(inp["widthIn"]) * IN_TO_M, extension_m=_val(inp["extensionIn"]) * IN_TO_M,
            heading_tol_rad=radians(_val(inp["headingToleranceDeg"])),
            seconds_per_piece=_val(inp["secondsPerPiece"]),
            requires_stop=bool(inp.get("requiresStop", False)),
            acquire_min_m=acq_min * IN_TO_M, acquire_max_m=acq_max * IN_TO_M,
        ))

    outputs = []
    for out in raw["outputs"]:
        ranged, place = out.get("ranged") or {}, out.get("place") or {}
        spd_min, spd_max = _range(ranged.get("launchSpeedInS"), (220.0, 340.0))
        el_min, el_max = _range(ranged.get("elevationDeg"), (48.0, 68.0))
        el_slew = _val((ranged.get("elevationDeg") or {}).get("slewDegS"), 90.0) if isinstance(ranged.get("elevationDeg"), dict) else 90.0
        turret = ranged.get("turret")
        if isinstance(turret, dict):
            t_min, t_max = _range(turret)
            t_slew = _val(turret.get("slewDegS"), 360.0)
        else:
            t_min, t_max, t_slew = 0.0, 0.0, 360.0
        fwm = ranged.get("firesWhileMoving", False)
        if isinstance(fwm, dict):
            fires_moving, mov_spd, mov_acc = True, _val(fwm.get("maxRobotSpeedInS"), 60.0) * IN_TO_M, _val(fwm.get("successFraction"), 0.75)
        elif fwm is True:
            fires_moving, mov_spd, mov_acc = True, 72.0 * IN_TO_M, 0.78
        else:
            fires_moving, mov_spd, mov_acc = False, 0.0, 0.0
        so_min, so_max = _range(place.get("standOffIn"), (2.0, 10.0))
        ph_min, ph_max = _range(place.get("releaseHeightIn"), (10.0, 40.0))
        rel_h = _val(ranged.get("releaseHeightIn"), 20.0) * IN_TO_M if out.get("kind") == "ranged" else 0.5 * (ph_min + ph_max) * IN_TO_M
        outputs.append(OutputPortSpec(
            id=str(out["id"]), face=str(out["face"]), kind=str(out["kind"]),
            seconds_per_piece=_val(out["secondsPerPiece"]),
            requires_stop=bool(out.get("requiresStop", not fires_moving)),
            success_fraction=_val(out.get("successFraction"), 0.92),
            release_height_m=rel_h, launch_speed_min_mps=spd_min * IN_TO_M, launch_speed_max_mps=spd_max * IN_TO_M,
            elev_min_rad=radians(el_min), elev_max_rad=radians(el_max), elev_slew_rad_s=radians(el_slew),
            aim_tol_rad=radians(_val(ranged.get("aimToleranceDeg"), 6.0)),
            has_turret=isinstance(turret, dict), turret_min_rad=radians(t_min), turret_max_rad=radians(t_max),
            turret_slew_rad_s=radians(t_slew), fires_while_moving=fires_moving,
            moving_max_speed_mps=mov_spd, moving_success_fraction=mov_acc,
            stand_off_min_m=so_min * IN_TO_M, stand_off_max_m=so_max * IN_TO_M,
            place_heading_tol_rad=radians(_val(place.get("headingToleranceDeg"), 12.0)),
            place_height_min_m=ph_min * IN_TO_M, place_height_max_m=ph_max * IN_TO_M,
        ))

    eg_raw = raw.get("endgame") or {}
    endgame = EndgamePortSpec(
        enabled=bool(eg_raw.get("enabled", False)),
        target_key=str(eg_raw.get("target", "")),
        climb_s=_val(eg_raw.get("climbS"), 3.0),
        reach_height_m=_val(eg_raw.get("reachHeightIn"), 29.0) * IN_TO_M,
    )
    conc = raw.get("concurrency") or {}
    return ConceptRobotSpec(
        id=str(raw["id"]), name=str(raw["name"]),
        frame_x_m=_val(body["frameLengthIn"]) * IN_TO_M, frame_y_m=_val(body["frameWidthIn"]) * IN_TO_M,
        bumper_m=_val(body["bumperIn"]) * IN_TO_M, stowed_height_m=_val(body["stowedHeightIn"]) * IN_TO_M,
        max_height_m=_val(body["maxHeightIn"]) * IN_TO_M, max_reach_m=_val(body["maxReachIn"]) * IN_TO_M,
        mass_kg=_val(raw.get("massLb"), 120.0) * LB_TO_KG,
        top_speed_mps=_val(drive["topSpeedInS"]) * IN_TO_M, accel_mps2=_val(drive["accelInS2"]) * IN_TO_M,
        rot_rad_s=radians(_val(drive["rotationDegS"])), capacity=cap, transfer_s=_val(storage["transferS"]),
        inputs=tuple(inputs), outputs=tuple(outputs), endgame=endgame,
        intake_while_scoring=bool(conc.get("intakeWhileScoring", False)),
    )


def pack_replay_viewer(output_dir: Path, traces: list[dict[str, Any]], season_label: str = "Season rehearsal") -> Path:
    """Copy the season-neutral WebGL2 replay viewer template and write ``manifest.json`` + traces."""
    output_dir.mkdir(parents=True, exist_ok=True)
    for asset in ("index.html", "replay.css", "replay.js"):
        src = VIEWER_TEMPLATE_DIR / asset
        if src.exists():
            shutil.copy2(src, output_dir / asset)
    runs = []
    for idx, trace in enumerate(traces):
        run_id = str(trace.get("scenarioId", f"run-{idx + 1}"))
        trace_file = f"{run_id}.trace.json"
        native_file = f"{run_id}.native.json"
        payload = {k: v for k, v in trace.items() if k != "nativeOutcome"}
        (output_dir / trace_file).write_text(json.dumps(payload, separators=(",", ":")) + "\n", encoding="utf-8")
        (output_dir / native_file).write_text(json.dumps({"nativeOutcome": trace.get("nativeOutcome")}, indent=2) + "\n", encoding="utf-8")
        runs.append({
            "id": run_id,
            "title": trace.get("title", run_id),
            "mode": trace.get("summary", {}).get("mode", "kinematic"),
            "trace": trace_file,
            "native": native_file,
        })
    manifest = {"schema": "agent-frc/concept-replay-manifest@1", "seasonLabel": season_label, "runs": runs}
    (output_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return output_dir


def _load_scenario_and_run(
    scenario_path: Path, mode: str, seconds: float | None, set_overrides: list[str],
    swap_bots: list[str], seed_override: int | None = None,
) -> dict[str, Any]:
    from frc_design_kernel.trials.concept_kinematic import run_kinematic_concept_match
    from frc_design_kernel.trials.concept_mujoco import run_mujoco_concept_match
    from frc_design_kernel.trials.concept_spec import (
        ConceptMatchScenario,
        EndgameTargetSpec,
        RobotEntry,
        ScoringTargetSpec,
        StockSeed,
    )
    from frc_design_kernel.trials.corridor_nav import load_corridor_graph
    from frc_design_kernel.trials.role_ai import load_role_policy
    from game_model.geometry import read_geometry
    from game_model.snapshots import read_snapshot

    cfg = json.loads(scenario_path.read_text(encoding="utf-8"))
    base_dir = scenario_path.parent
    season = read_snapshot(base_dir / cfg["seasonSnapshot"])
    field = read_geometry(base_dir / cfg["fieldGeometryDir"])
    graph = load_corridor_graph(json.loads((base_dir / cfg["corridorGraph"]).read_text(encoding="utf-8")))
    native_areas = set(cfg.get("nativeAreas", ()))

    swaps = dict(item.split("=", 1) for item in swap_bots)
    overrides: list[tuple[str, str, Any]] = []
    for item in set_overrides:
        lhs, val_str = item.split("=", 1)
        target_id, dot_path = lhs.split(":", 1)
        overrides.append((target_id, dot_path, parse_scalar(val_str)))

    robots = []
    for row in cfg["robots"]:
        rid = str(row["id"])
        bot_path = Path(swaps[rid]) if rid in swaps else (base_dir / row["bot"])
        raw_bot = json.loads(bot_path.read_text(encoding="utf-8"))
        for target_id, dot_path, val in overrides:
            if target_id in ("*", rid, raw_bot.get("id")):
                raw_bot = apply_dot_override(raw_bot, dot_path, val)
        spec = concept_bot_to_si_spec(raw_bot, str(bot_path))
        pol_raw = json.loads((base_dir / row["behavior"]).read_text(encoding="utf-8"))
        caps = {"drive", "intake", "output"} | ({"climber"} if spec.endgame.enabled else set())
        policy = load_role_policy(pol_raw, native_areas=native_areas, capabilities=caps)
        yaw = float(row.get("startYawRad", pi if row["alliance"].upper() == "BLUE" else 0.0))
        robots.append(RobotEntry(
            id=rid, alliance=row["alliance"].upper(), slot=int(row["slot"]),
            spec=spec, policy=policy, start_xy=(float(row["startXY"][0]), float(row["startXY"][1])),
            start_yaw_rad=yaw,
        ))

    stock = tuple(
        StockSeed(str(s["id"]), str(s["kind"]), tuple(float(v) for v in s["at"]), str(s.get("area", "")))
        for s in cfg.get("stock", ())
    )
    scoring = {
        k.upper(): ScoringTargetSpec(
            alliance=k.upper(), opening_key=str(v["openingKey"]),
            center_xyz=tuple(float(x) for x in v["centerXYZ"]),
            shoot_xy=(float(v["shootXY"][0]), float(v["shootXY"][1])),
            sensor_key=str(v.get("sensorKey", "")),
            ferry_xy=(float(v["ferryXY"][0]), float(v["ferryXY"][1])) if v.get("ferryXY") else None,
            return_x_m=float(v.get("returnXM", 0.0)),
        )
        for k, v in cfg.get("scoringTargets", {}).items()
    }
    endgame = {
        k.upper(): EndgameTargetSpec(
            alliance=k.upper(), key=str(v["key"]),
            approach_xy=(float(v["approachXY"][0]), float(v["approachXY"][1])),
            target_xyz=tuple(float(x) for x in v["targetXYZ"]),
            ends_xyz=tuple(tuple(float(c) for c in pt) for pt in v["endsXYZ"]) if v.get("endsXYZ") else None,
        )
        for k, v in cfg.get("endgameTargets", {}).items()
    }
    scenario = ConceptMatchScenario(
        id=str(cfg["id"]), title=str(cfg.get("title", cfg["id"])), scope=str(cfg.get("scope", "rehearsal")),
        robots=tuple(robots), stock=stock,
        piece_radius_m=float(cfg.get("pieceRadiusM", 0.075)),
        piece_mass_kg=float(cfg.get("pieceMassKg", 0.22)),
        graph=graph, scoring_targets=scoring, endgame_targets=endgame,
        match_level=str(cfg.get("matchLevel", "QUALIFICATION")),
        physical_events=tuple(cfg.get("physicalEvents", ())),
        field_seed=int(seed_override if seed_override is not None else cfg.get("fieldSeed", 1)),
        accuracy_scale=float(cfg.get("accuracyScale", 1.0)),
    )
    if mode == "physics3d":
        res = run_mujoco_concept_match(season, field, scenario, seconds=seconds)
    else:
        res = run_kinematic_concept_match(season, field, scenario, seconds=seconds)
    res["summary"] = attach_coaching_hints(res["summary"])
    return res


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="concept-rehearsal", description="Two-tier concept match rehearsal and conversational sweep CLI.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_match = sub.add_parser("match", help="Run one concept match in kinematic or physics3d mode.")
    p_match.add_argument("--scenario", required=True, type=Path)
    p_match.add_argument("--mode", choices=("kinematic", "physics3d"), default="kinematic")
    p_match.add_argument("--seconds", type=float, default=None)
    p_match.add_argument("--set", action="append", default=[], dest="overrides", help="In-memory override: <botId|*>:<dot.path>=<value>")
    p_match.add_argument("--swap-bot", action="append", default=[], dest="swaps", help="Swap robot bot JSON: <robotId>=<path>")
    p_match.add_argument("--seed", type=int, default=None)
    p_match.add_argument("--pack-viewer", type=Path, default=None)
    p_match.add_argument("--season-label", default="Season rehearsal")
    p_match.add_argument("--json-out", type=Path, default=None)

    p_study = sub.add_parser("study", help="Run fast Tier-1 kinematic sweeps over one or more values.")
    p_study.add_argument("--scenario", required=True, type=Path)
    p_study.add_argument("--sweep", required=True, help="Sweep spec: <botId|*>:<dot.path>=v1,v2,...")
    p_study.add_argument("--set", action="append", default=[], dest="overrides")
    p_study.add_argument("--swap-bot", action="append", default=[], dest="swaps")
    p_study.add_argument("--seeds", type=int, default=1)
    p_study.add_argument("--seconds", type=float, default=None)
    p_study.add_argument("--json-out", type=Path, default=None)

    args = parser.parse_args(argv)
    if args.cmd == "match":
        res = _load_scenario_and_run(args.scenario, args.mode, args.seconds, args.overrides, args.swaps, args.seed)
        if args.pack_viewer is not None:
            pack_replay_viewer(args.pack_viewer, [res], args.season_label)
        payload = {"scenarioId": res["scenarioId"], "summary": res["summary"]}
        if args.json_out is not None:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(json.dumps(res, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(payload, indent=2))
        return 0

    lhs, raw_vals = args.sweep.split("=", 1)
    values = [v.strip() for v in raw_vals.split(",") if v.strip()]
    rows = []
    for raw_v in values:
        run_scores = []
        last_summary = None
        for seed in range(1, max(1, args.seeds) + 1):
            r = _load_scenario_and_run(args.scenario, "kinematic", args.seconds, [*args.overrides, f"{lhs}={raw_v}"], args.swaps, seed)
            run_scores.append(r["summary"]["blueMatchPoints"])
            last_summary = r["summary"]
        rows.append({
            "axis": lhs,
            "value": parse_scalar(raw_v),
            "meanBluePoints": round(sum(run_scores) / len(run_scores), 2),
            "violationCount": last_summary["violationCount"] if last_summary else 0,
            "timeDiagnostics": last_summary.get("timeDiagnostics", {}) if last_summary else {},
        })
    report = {"scenario": str(args.scenario), "axis": lhs, "seeds": args.seeds, "results": rows}
    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
