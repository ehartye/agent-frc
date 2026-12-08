"""Thin coding-agent runner for two-tier concept match rehearsals, ecosystems and behavior inspection.

Converts ``frc-design-kernel/concept@1`` JSON (Pattern 1 per-quantity units) to SI ``ConceptRobotSpec``,
loads reusable project ``behaviors/*.json``, ``custom_behaviors/*.py``, ``drivers/*.json`` (or presets),
and ``ecosystems/*.json`` (``agent-frc/concept-ecosystem@1``), calls ``frc_design_kernel.trials``,
attaches student-facing ``bottleneckHint`` coaching strings from numeric ``timeBuckets``,
supports ``<2s`` ``inspect-behavior`` timelines, and packs the self-contained 3D replay viewer.
"""

from __future__ import annotations

import argparse
import copy
import json
from math import pi
from pathlib import Path
import shutil
import sys
from typing import Any

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)


class ScenarioConfigError(ValueError):
    """Raised when a concept-rehearsal scenario JSON is invalid or uses the retired planar format."""


def validate_scenario_dict(cfg: Any, scenario_path: Path) -> dict[str, Any]:
    """Validate required concept-rehearsal scenario keys and reject retired planar scenarios cleanly."""
    if not isinstance(cfg, dict):
        raise ScenarioConfigError(f"{scenario_path}: scenario file must be a JSON object.")
    robots = cfg.get("robots")
    is_retired_planar = (
        "supplies" in cfg
        or "targets" in cfg
        or (isinstance(robots, list) and any(isinstance(r, dict) and "program" in r and "bot" not in r for r in robots))
    )
    if is_retired_planar:
        raise ScenarioConfigError(
            f"{scenario_path}: this scenario uses the retired planar Field Lab schema (supplies/targets/program). "
            "Migrate to concept-rehearsal keys: id, season (or seasonSnapshot + fieldGeometryDir), corridorGraph, "
            "robots[].{id,alliance,slot,bot,behavior,startXY}, stock, scoringTargets, optional endgameTargets and "
            "physicalEvents. See docs/kickoff-field-lab.md."
        )
    missing = [k for k in ("id", "corridorGraph", "robots") if not cfg.get(k)]
    if not cfg.get("season") and not (cfg.get("seasonSnapshot") and cfg.get("fieldGeometryDir")):
        missing.append("season (or seasonSnapshot + fieldGeometryDir)")
    if missing:
        raise ScenarioConfigError(f"{scenario_path}: scenario is missing required keys: {', '.join(missing)}.")
    return cfg

REPO_ROOT = Path(__file__).resolve().parents[1]
VIEWER_TEMPLATE_DIR = REPO_ROOT / "templates" / "concept-replay"
DRIVER_PRESETS = frozenset({"elite", "veteran", "rookie", "erratic"})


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
    """Return a copy of a concept@1 document with one dot-path overridden in memory."""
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
    d_commits = int(buckets.get("doubleCommits", 0))
    c_blocks = int(buckets.get("corridorBlocks", 0))
    hesitations = int(buckets.get("hesitations", 0))
    if d_commits >= 3:
        return f"Partner coordination loss ({d_commits} double-commits): test separate area assignments or lower reliance on shared stock"
    if c_blocks >= 3:
        return f"Choke-point denial ({c_blocks} corridor blocks): test alternate passage envelope, ferrying over traffic, or ranged output"
    if hesitations >= 5:
        return f"Driver hesitation loss ({hesitations} mode-switch stalls): simplify behavior stack or increase arbiter commitment_s"
    w_wait = float(buckets.get("windowWaitS", 0.0))
    t_empty = float(buckets.get("travelEmptyS", 0.0))
    t_loaded = float(buckets.get("travelLoadedS", 0.0))
    t_acq = float(buckets.get("acquireS", 0.0))
    t_del = float(buckets.get("deliverS", 0.0))
    t_end = float(buckets.get("endgameS", 0.0))
    if w_wait >= 18.0:
        return f"Window-wait bound ({w_wait:.0f}s sitting full): test larger capacity or ferry_stock"
    if t_empty > t_loaded + 18.0 and t_empty >= 30.0:
        return f"Empty-travel bound ({t_empty:.0f}s): test dual-face intake or higher drive.topSpeed"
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
    """Convert a ``frc-design-kernel/concept@1`` JSON dict into a kernel SI ``ConceptRobotSpec``."""
    from frc_design_kernel.source.concept import parse_concept
    from frc_design_kernel.trials.concept_spec import concept_to_robot_spec

    if raw.get("schema") != "frc-design-kernel/concept@1":
        raise ValueError(f"{source}: expected schema frc-design-kernel/concept@1")
    return concept_to_robot_spec(parse_concept(raw))


def _resolve_driver(raw_spec: Any, base_dir: Path):
    from frc_design_kernel.trials.driver_profile import load_driver_profile

    if raw_spec is None:
        return load_driver_profile("elite")
    if isinstance(raw_spec, dict):
        return load_driver_profile(raw_spec)
    text = str(raw_spec).strip()
    if text.lower() in DRIVER_PRESETS:
        return load_driver_profile(text.lower())
    p = Path(text)
    if not p.is_absolute():
        p = base_dir / p
    return load_driver_profile(json.loads(p.read_text(encoding="utf-8")))


def _load_ecosystem(path: Path | None) -> tuple[dict[str, dict[str, Any]], Path | None]:
    if path is None:
        return {}, None
    doc = json.loads(path.read_text(encoding="utf-8"))
    if doc.get("schema") != "agent-frc/concept-ecosystem@1":
        raise ValueError(f"{path}: expected schema agent-frc/concept-ecosystem@1")
    slots = doc.get("slots")
    if not isinstance(slots, dict):
        raise ValueError(f"{path}: ecosystem.slots must be an object")
    return slots, path.parent


def _load_alliance_doc(path: Path | None) -> tuple[dict[int, dict[str, Any]], Path | None]:
    if path is None:
        return {}, None
    doc = json.loads(path.read_text(encoding="utf-8"))
    if doc.get("schema") != "agent-frc/concept-alliance@1":
        raise ValueError(f"{path}: expected schema agent-frc/concept-alliance@1")
    members = doc.get("members")
    if not isinstance(members, list) or not members:
        raise ValueError(f"{path}: alliance.members must be a non-empty list")
    by_slot: dict[int, dict[str, Any]] = {}
    for m in members:
        if not isinstance(m, dict) or not isinstance(m.get("slot"), int) or m["slot"] < 1:
            raise ValueError(f"{path}: each alliance member requires a positive integer slot")
        by_slot[int(m["slot"])] = m
    return by_slot, path.parent


def _remap_policy_for_alliance(pol_raw: dict[str, Any], target_alliance: str, native_areas: set[str]) -> dict[str, Any]:
    out = copy.deepcopy(pol_raw)
    sel = out.get("stock_selector")
    if not isinstance(sel, dict) or not isinstance(sel.get("areas"), dict):
        return out
    al_low = target_alliance.lower()
    src_tag = " red " if target_alliance == "BLUE" else " blue "
    dst_tag = " blue " if target_alliance == "BLUE" else " red "
    new_areas: dict[str, Any] = {}
    for area_id, cfg in sel["areas"].items():
        if area_id in native_areas and src_tag not in area_id:
            new_areas[area_id] = cfg
        elif src_tag in area_id or dst_tag in area_id:
            mapped = area_id.replace(src_tag, dst_tag)
            if mapped in native_areas:
                new_areas[mapped] = cfg
            elif area_id in native_areas:
                new_areas[area_id] = cfg
        else:
            # Map bare zone names (e.g. from kickoff:seed-cast) to alliance-qualified or shared native areas.
            direct = f"{area_id} {al_low} 1"
            if direct in native_areas:
                new_areas[direct] = cfg
            else:
                matches = [
                    na for na in sorted(native_areas)
                    if na.startswith(f"{area_id} {al_low} ") or na.startswith(f"{area_id} none ")
                ]
                for na in matches:
                    new_areas[na] = cfg
    if new_areas:
        sel["areas"] = new_areas
    return out


def _parse_slot_swaps(items: list[str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for item in items:
        if "=" not in item:
            raise ValueError(f"Invalid swap '{item}': expected <robotId|*> = <value>")
        k, v = item.split("=", 1)
        out[k.strip()] = v.strip()
    return out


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
    scenario_path: Path,
    mode: str,
    seconds: float | None,
    set_overrides: list[str],
    swap_bots: list[str],
    seed_override: int | None = None,
    swap_behaviors: list[str] | None = None,
    swap_drivers: list[str] | None = None,
    ecosystem_path: Path | None = None,
    *,
    blue_alliance_path: Path | None = None,
    red_alliance_path: Path | None = None,
    mirror_slots: list[str] | None = None,
    save_frames: bool = True,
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
    from game_model.geometry import read_geometry, season_geometry
    from game_model.installed import load_installed
    from game_model.snapshots import read_snapshot

    try:
        raw_cfg = json.loads(scenario_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ScenarioConfigError(f"Could not read scenario {scenario_path}: {exc}") from exc
    cfg = validate_scenario_dict(raw_cfg, scenario_path)
    base_dir = scenario_path.parent
    if cfg.get("season") and not cfg.get("seasonSnapshot"):
        season = load_installed(str(cfg["season"]))
        field = read_geometry(base_dir / cfg["fieldGeometryDir"]) if cfg.get("fieldGeometryDir") else season_geometry(season)
        if field is None:
            raise ScenarioConfigError(f"{scenario_path}: installed season {cfg['season']} has no field geometry.")
    else:
        season = read_snapshot(base_dir / cfg["seasonSnapshot"])
        field = read_geometry(base_dir / cfg["fieldGeometryDir"])
    graph = load_corridor_graph(json.loads((base_dir / cfg["corridorGraph"]).read_text(encoding="utf-8")))
    native_areas = set(cfg.get("nativeAreas", ()))

    eco_slots, eco_dir = _load_ecosystem(ecosystem_path)
    blue_al, blue_dir = _load_alliance_doc(blue_alliance_path)
    red_al, red_dir = _load_alliance_doc(red_alliance_path)
    bot_swaps = _parse_slot_swaps(swap_bots)
    beh_swaps = _parse_slot_swaps(swap_behaviors or [])
    drv_swaps = _parse_slot_swaps(swap_drivers or [])
    mirrors = _parse_slot_swaps(mirror_slots or [])

    overrides: list[tuple[str, str, Any]] = []
    for item in set_overrides:
        lhs, val_str = item.split("=", 1)
        target_id, dot_path = lhs.split(":", 1)
        overrides.append((target_id, dot_path, parse_scalar(val_str)))

    robots: list[RobotEntry] = []
    resolved_raw: dict[str, tuple[dict[str, Any], Path]] = {}
    for row in cfg["robots"]:
        rid = str(row["id"])
        alliance_name = row["alliance"].upper()
        slot_num = int(row["slot"])
        eco = eco_slots.get(rid) or eco_slots.get("*") or {}
        al_map, al_dir = (blue_al, blue_dir) if alliance_name == "BLUE" else (red_al, red_dir)
        al_slot = al_map.get(slot_num, {})

        if rid in bot_swaps:
            bot_path = Path(bot_swaps[rid])
        elif "*" in bot_swaps:
            bot_path = Path(bot_swaps["*"])
        elif al_slot.get("bot") and al_dir is not None:
            bot_path = al_dir / al_slot["bot"]
        elif eco.get("bot") and eco_dir is not None:
            bot_path = eco_dir / eco["bot"]
        else:
            bot_path = base_dir / row["bot"]
        raw_bot = json.loads(bot_path.read_text(encoding="utf-8"))
        for target_id, dot_path, val in overrides:
            if target_id in ("*", rid, raw_bot.get("id")):
                raw_bot = apply_dot_override(raw_bot, dot_path, val)
        spec = concept_bot_to_si_spec(raw_bot, str(bot_path))

        if rid in beh_swaps:
            beh_path = Path(beh_swaps[rid])
        elif "*" in beh_swaps:
            beh_path = Path(beh_swaps["*"])
        elif al_slot.get("behavior") and al_dir is not None:
            beh_path = al_dir / al_slot["behavior"]
        elif eco.get("behavior") and eco_dir is not None:
            beh_path = eco_dir / eco["behavior"]
        else:
            beh_path = base_dir / row["behavior"]
        pol_raw = _remap_policy_for_alliance(json.loads(beh_path.read_text(encoding="utf-8")), alliance_name, native_areas)
        caps = {"drive", "intake", "output"} | ({"climber"} if spec.endgame.enabled else set())
        policy = load_role_policy(pol_raw, native_areas=native_areas, capabilities=caps, base_dir=beh_path.parent)
        resolved_raw[rid] = (pol_raw, beh_path.parent)

        if rid in drv_swaps:
            driver = _resolve_driver(drv_swaps[rid], Path.cwd())
        elif "*" in drv_swaps:
            driver = _resolve_driver(drv_swaps["*"], Path.cwd())
        elif al_slot.get("driver") is not None and al_dir is not None:
            driver = _resolve_driver(al_slot["driver"], al_dir)
        elif eco.get("driver") is not None and eco_dir is not None:
            driver = _resolve_driver(eco["driver"], eco_dir)
        else:
            driver = _resolve_driver(row.get("driver"), base_dir)

        yaw = float(row.get("startYawRad", pi if alliance_name == "BLUE" else 0.0))
        robots.append(RobotEntry(
            id=rid,
            alliance=alliance_name,
            slot=slot_num,
            spec=spec,
            policy=policy,
            start_xy=(float(row["startXY"][0]), float(row["startXY"][1])),
            start_yaw_rad=yaw,
            driver=driver,
        ))

    if mirrors:
        by_id = {r.id: r for r in robots}
        mirrored: list[RobotEntry] = []
        dst_to_src = {dst: src for src, dst in mirrors.items()}
        for r in robots:
            src_id = dst_to_src.get(r.id)
            if src_id and src_id in by_id:
                src = by_id[src_id]
                raw_pol, pol_dir = resolved_raw[src_id]
                remapped = _remap_policy_for_alliance(raw_pol, r.alliance, native_areas)
                caps = {"drive", "intake", "output"} | ({"climber"} if src.spec.endgame.enabled else set())
                mirrored_pol = load_role_policy(remapped, native_areas=native_areas, capabilities=caps, base_dir=pol_dir)
                mirrored.append(RobotEntry(
                    id=r.id, alliance=r.alliance, slot=r.slot, spec=src.spec, policy=mirrored_pol,
                    start_xy=r.start_xy, start_yaw_rad=r.start_yaw_rad, driver=src.driver,
                ))
            else:
                mirrored.append(r)
        robots = mirrored

    stock = tuple(
        StockSeed(str(s["id"]), str(s["kind"]), tuple(float(v) for v in s["at"]), str(s.get("area", "")))
        for s in cfg.get("stock", ())
    )
    scoring = {
        k.upper(): ScoringTargetSpec(
            alliance=k.upper(),
            opening_key=str(v["openingKey"]),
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
            alliance=k.upper(),
            key=str(v["key"]),
            approach_xy=(float(v["approachXY"][0]), float(v["approachXY"][1])),
            target_xyz=tuple(float(x) for x in v["targetXYZ"]),
            ends_xyz=tuple(tuple(float(c) for c in pt) for pt in v["endsXYZ"]) if v.get("endsXYZ") else None,
        )
        for k, v in cfg.get("endgameTargets", {}).items()
    }
    scenario = ConceptMatchScenario(
        id=str(cfg["id"]),
        title=str(cfg.get("title", cfg["id"])),
        scope=str(cfg.get("scope", "rehearsal")),
        robots=tuple(robots),
        stock=stock,
        piece_radius_m=float(cfg.get("pieceRadiusM", 0.075)),
        piece_mass_kg=float(cfg.get("pieceMassKg", 0.22)),
        graph=graph,
        scoring_targets=scoring,
        endgame_targets=endgame,
        match_level=str(cfg.get("matchLevel", "QUALIFICATION")),
        physical_events=tuple(cfg.get("physicalEvents") or cfg.get("events") or ()),
        field_seed=int(seed_override if seed_override is not None else cfg.get("fieldSeed", 1)),
        accuracy_scale=float(cfg.get("accuracyScale", 1.0)),
    )
    if mode == "physics3d":
        res = run_mujoco_concept_match(season, field, scenario, seconds=seconds, save_frames=save_frames)
    else:
        res = run_kinematic_concept_match(season, field, scenario, seconds=seconds, save_frames=save_frames)
    res["summary"] = attach_coaching_hints(res["summary"])
    return res


def build_behavior_timeline(res: dict[str, Any], robot_filter: str | None = None) -> dict[str, Any]:
    """Extract chronological module/action transitions and driver/defense fault events from ``aiFrames``."""
    timeline: list[dict[str, Any]] = []
    last_sig: dict[str, tuple[str, str, Any, Any]] = {}
    fault_counts: dict[str, dict[str, int]] = {}
    robots_seen: list[str] = []
    for frame in res.get("aiFrames", ()):
        t = float(frame.get("t", 0.0))
        for rid, info in (frame.get("robots") or {}).items():
            if robot_filter and rid != robot_filter:
                continue
            if rid not in robots_seen:
                robots_seen.append(rid)
                fault_counts[rid] = {}
            sig = (str(info.get("module", "")), str(info.get("action", "")), info.get("goal"), info.get("fault"))
            if last_sig.get(rid) != sig:
                last_sig[rid] = sig
                fault = info.get("fault")
                if fault:
                    fault_counts[rid][fault] = fault_counts[rid].get(fault, 0) + 1
                timeline.append({
                    "t": round(t, 3),
                    "robot": rid,
                    "driver": info.get("driver", "elite"),
                    "module": sig[0],
                    "action": sig[1],
                    "goal": sig[2],
                    "reason": info.get("reason", ""),
                    "fault": fault,
                })
    summary = res.get("summary", {})
    return {
        "scenarioId": res.get("scenarioId"),
        "durationS": res.get("durationS"),
        "robots": robots_seen,
        "driverProfiles": summary.get("driverProfiles", {}),
        "customBehaviors": summary.get("customBehaviors", []),
        "faultCounts": fault_counts,
        "timeline": timeline,
        "timeDiagnostics": summary.get("timeDiagnostics", {}),
    }


def format_behavior_timeline_text(report: dict[str, Any]) -> str:
    """Format an ``inspect-behavior`` report into concise human-readable lines."""
    lines = [f"Scenario: {report.get('scenarioId')} ({report.get('durationS')}s)"]
    for cb in report.get("customBehaviors") or ():
        lines.append(f"  custom:{cb['name']} ({cb['file']}, sha256={cb['sha256'][:10]}) - {cb['reason']}")
    for ev in report.get("timeline") or ():
        fault_str = f" [{ev['fault']}]" if ev.get("fault") else ""
        goal_str = f" -> {ev['goal']}" if ev.get("goal") else ""
        lines.append(
            f"[{ev['t']:5.1f}s] {ev['robot']} ({ev['driver']}) {ev['module'] or 'arbiter'} -> {ev['action']}{goal_str}{fault_str} ({ev['reason']})"
        )
    return "\n".join(lines)


def _add_common_swap_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--set", action="append", default=[], dest="overrides", help="In-memory override: <botId|*>:<dot.path>=<value>")
    parser.add_argument("--swap-bot", action="append", default=[], dest="swaps", help="Swap robot bot JSON: <robotId|*> = <path>")
    parser.add_argument("--swap-behavior", action="append", default=[], dest="swap_behaviors", help="Swap role_policy JSON: <robotId|*> = <path>")
    parser.add_argument("--swap-driver", action="append", default=[], dest="swap_drivers", help="Swap driver preset or JSON: <robotId|*> = <preset|path>")
    parser.add_argument("--ecosystem", type=Path, default=None, help="Load agent-frc/concept-ecosystem@1 peer cast JSON")
    parser.add_argument("--blue-alliance", type=Path, default=None, help="Load agent-frc/concept-alliance@1 JSON for BLUE slots")
    parser.add_argument("--red-alliance", type=Path, default=None, help="Load agent-frc/concept-alliance@1 JSON for RED slots")
    parser.add_argument("--mirror-slot", action="append", default=[], dest="mirror_slots", help="Mirror resolved bot/behavior/driver across slots: <srcId>=<dstId> (e.g. B1=R1)")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="concept-rehearsal", description="Two-tier concept match rehearsal, ecosystems and behavior inspection CLI.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_match = sub.add_parser("match", help="Run one concept match in kinematic or physics3d mode.")
    p_match.add_argument("--scenario", required=True, type=Path)
    p_match.add_argument("--mode", choices=("kinematic", "physics3d"), default="kinematic")
    p_match.add_argument("--seconds", type=float, default=None)
    _add_common_swap_args(p_match)
    p_match.add_argument("--seed", type=int, default=None)
    p_match.add_argument("--pack-viewer", type=Path, default=None)
    p_match.add_argument("--season-label", default="Season rehearsal")
    p_match.add_argument("--json-out", type=Path, default=None)

    p_study = sub.add_parser("study", help="Run fast Tier-1 kinematic sweeps over one or more values.")
    p_study.add_argument("--scenario", required=True, type=Path)
    p_study.add_argument("--sweep", required=True, help="Sweep spec: <botId|*>:<dot.path>=v1,v2,...")
    _add_common_swap_args(p_study)
    p_study.add_argument("--seeds", type=int, default=1)
    p_study.add_argument("--seconds", type=float, default=None)
    p_study.add_argument("--json-out", type=Path, default=None)

    p_insp = sub.add_parser("inspect-behavior", help="Run a fast (<2s) kinematic trace and print module switches, custom reasons and driver faults.")
    p_insp.add_argument("--scenario", required=True, type=Path)
    p_insp.add_argument("--robot", default=None, help="Filter timeline to one robot ID")
    p_insp.add_argument("--seconds", type=float, default=30.0)
    _add_common_swap_args(p_insp)
    p_insp.add_argument("--seed", type=int, default=None)
    p_insp.add_argument("--text", action="store_true", help="Print concise human-readable timeline lines instead of JSON")
    p_insp.add_argument("--json-out", type=Path, default=None)

    args = parser.parse_args(argv)
    try:
        return _dispatch(args)
    except (ScenarioConfigError, OSError, json.JSONDecodeError, ValueError) as exc:
        print(f"concept-rehearsal: {exc}", file=sys.stderr)
        return 2


def _dispatch(args: argparse.Namespace) -> int:
    if args.cmd == "match":
        res = _load_scenario_and_run(
            args.scenario, args.mode, args.seconds, args.overrides, args.swaps, args.seed,
            args.swap_behaviors, args.swap_drivers, args.ecosystem,
            blue_alliance_path=args.blue_alliance, red_alliance_path=args.red_alliance,
            mirror_slots=args.mirror_slots,
        )
        if args.pack_viewer is not None:
            pack_replay_viewer(args.pack_viewer, [res], args.season_label)
        payload = {"scenarioId": res["scenarioId"], "summary": res["summary"]}
        if args.json_out is not None:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(json.dumps(res, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(payload, indent=2))
        return 0

    if args.cmd == "inspect-behavior":
        res = _load_scenario_and_run(
            args.scenario, "kinematic", args.seconds, args.overrides, args.swaps, args.seed,
            args.swap_behaviors, args.swap_drivers, args.ecosystem,
            blue_alliance_path=args.blue_alliance, red_alliance_path=args.red_alliance,
            mirror_slots=args.mirror_slots,
        )
        report = build_behavior_timeline(res, args.robot)
        if args.json_out is not None:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(format_behavior_timeline_text(report) if args.text else json.dumps(report, indent=2))
        return 0

    lhs, raw_vals = args.sweep.split("=", 1)
    values = [v.strip() for v in raw_vals.split(",") if v.strip()]
    rows = []
    for raw_v in values:
        run_scores = []
        last_summary = None
        for seed in range(1, max(1, args.seeds) + 1):
            r = _load_scenario_and_run(
                args.scenario, "kinematic", args.seconds, [*args.overrides, f"{lhs}={raw_v}"],
                args.swaps, seed, args.swap_behaviors, args.swap_drivers, args.ecosystem,
                blue_alliance_path=args.blue_alliance, red_alliance_path=args.red_alliance,
                mirror_slots=args.mirror_slots, save_frames=False,
            )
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
