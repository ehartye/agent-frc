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
import math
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
FONTS_TEMPLATE_DIR = REPO_ROOT / "templates" / "preliminary-review-fonts"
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


def bottleneck_hint_from_buckets(
    buckets: dict[str, Any],
    latched_s: float | None = None,
    *,
    refused_corridors: list[dict[str, Any]] | None = None,
    rate_limited: list[str] | None = None,
    output_kinds: set[str] | None = None,
    activity_count: int | None = None,
    decline_reasons: list[str] | None = None,
) -> str:
    """Turn kernel numeric timeBuckets and solver diagnostics into one concise, season-neutral coaching hint."""
    idle_s = float(buckets.get("idleOrDisabledS", 0.0))
    w_wait = float(buckets.get("windowWaitS", 0.0))
    t_empty = float(buckets.get("travelEmptyS", 0.0))
    t_loaded = float(buckets.get("travelLoadedS", 0.0))
    t_acq = float(buckets.get("acquireS", 0.0))
    t_del = float(buckets.get("deliverS", 0.0))
    t_end = float(buckets.get("endgameS", 0.0))
    total_s = idle_s + w_wait + t_empty + t_loaded + t_acq + t_del + t_end
    if (total_s > 0.0 and idle_s >= 0.5 * total_s) or (activity_count == 0 and idle_s >= 10.0):
        why = "; ".join(decline_reasons[:2]) if decline_reasons else "no eligible behavior or compatible scoring target"
        return f"Idle ({idle_s:.0f}s): {why}"
    no_sol = int(buckets.get("noSolutions", 0))
    lz_ref = int(buckets.get("launchZoneRefusals", 0))
    rl_blk = int(buckets.get("routeLimitBlocks", 0))
    obs_ov = int(buckets.get("obstacleOverlapFrames", 0))
    if no_sol >= 3:
        return f"Ballistic launch unsolvable ({no_sol} ticks): check releaseHeight, launchSpeed band, elevation limits, or shooting poses"
    if lz_ref >= 3:
        return f"Launch-zone refusal ({lz_ref} ticks): robot attempted to fire outside an allowed launch zone; move shootPosesXY inside the zone"
    if rl_blk >= 3:
        return f"Route-budget idle ({rl_blk} ticks): every reachable stock target exceeded max_route_m/max_route_s; raise route limit or add a nearer supply"
    if obs_ov >= 3:
        return f"Field obstacle overlap ({obs_ov} frames): robot footprint intersected a field solid; adjust approach poses or corridor nodes"
    actionable_refusals = [
        rc for rc in (refused_corridors or ())
        if float(rc.get("limitM", 1.0)) > 0.10
    ]
    if actionable_refusals:
        first = actionable_refusals[0]
        r_m = float(first.get("robotM", 0.0))
        m_m = float(first.get("marginM", 0.0))
        l_m = float(first.get("limitM", 0.0))
        tag = first.get("tag") or first.get("id") or "corridor"
        why = first.get("reason", "envelope_blocked")
        if why in ("height_blocked", "ceiling_zone_blocked", "width_blocked"):
            return f"Corridor refused ({tag}: {why}, {r_m:.3f} + {m_m:.3f} > {l_m:.3f} m): lower stowed envelope or review clearanceMarginM"
    d_commits = int(buckets.get("doubleCommits", 0))
    c_blocks = int(buckets.get("corridorBlocks", 0))
    hesitations = int(buckets.get("hesitations", 0))
    if d_commits >= 3:
        return f"Partner coordination loss ({d_commits} double-commits): test separate area assignments or lower reliance on shared stock"
    if c_blocks >= 3:
        return f"Choke-point denial ({c_blocks} corridor blocks): test alternate passage envelope, ferrying over traffic, or ranged output"
    if hesitations >= 5:
        return f"Driver hesitation loss ({hesitations} mode-switch stalls): simplify behavior stack or increase arbiter commitment_s"
    if rate_limited:
        cap_str = "/".join(rate_limited)
        return f"Capped by scenario rateLimits ({cap_str}): robot port rate exceeds the active study/scenario ceiling"
    if w_wait >= 18.0:
        return f"Window-wait bound ({w_wait:.0f}s sitting full): test larger capacity or ferry_stock"
    if t_empty > t_loaded + 18.0 and t_empty >= 30.0:
        return f"Empty-travel bound ({t_empty:.0f}s): test dual-face intake or higher drive.topSpeed"
    if t_loaded >= 32.0:
        has_ranged = output_kinds is None or ("ranged" in output_kinds)
        if has_ranged:
            return f"Loaded-return bound ({t_loaded:.0f}s): test low-clearance corridor envelope or shoot-on-the-move"
        return f"Loaded-return bound ({t_loaded:.0f}s): test higher drive.topSpeed, nearer supply, or faster placement liftRate"
    if t_acq >= 24.0:
        return f"Acquisition bound ({t_acq:.0f}s): test wider intake or faster secondsPerPiece"
    if t_end >= 12.0 and latched_s is None:
        return f"Endgame approach missed latch ({t_end:.0f}s): start endgame earlier or widen approach"
    return f"Balanced loop ({t_del:.0f}s scoring, {t_empty + t_loaded:.0f}s travel, {w_wait:.0f}s window-wait)"


def _check_graph_connectivity(graph_raw: dict[str, Any]) -> list[str]:
    nodes = [str(n.get("id")) for n in (graph_raw.get("nodes") or ()) if isinstance(n, dict) and n.get("id")]
    if len(nodes) <= 1:
        return []
    adj: dict[str, set[str]] = {n: set() for n in nodes}
    for e in graph_raw.get("edges") or ():
        if not isinstance(e, dict):
            continue
        u = str(e.get("a") or e.get("from") or "")
        v = str(e.get("b") or e.get("to") or "")
        if u in adj and v in adj:
            adj[u].add(v)
            adj[v].add(u)
    visited: set[str] = set()
    components = 0
    for n in nodes:
        if n in visited:
            continue
        components += 1
        stack = [n]
        while stack:
            cur = stack.pop()
            if cur in visited:
                continue
            visited.add(cur)
            stack.extend(adj[cur] - visited)
    if components > 1:
        return [f"Corridor graph has {components} disconnected components across {len(nodes)} nodes; robots may stall with route_blocked."]
    return []


def _infer_decline_reasons(
    robots: list[Any],
    scoring: dict[str, Any],
    stock_list: list[Any],
    staffed_supplies: tuple[Any, ...],
) -> dict[str, list[str]]:
    reasons_by_bot: dict[str, list[str]] = {}
    stock_areas = {str(s.area) for s in stock_list if getattr(s, "area", "")} | {str(s.area) for s in staffed_supplies if getattr(s, "area", "")}
    for r in robots:
        reasons: list[str] = []
        t_raw = scoring.get(r.alliance)
        targets = list(t_raw) if isinstance(t_raw, tuple) else ([t_raw] if t_raw is not None else [])
        target_kinds = {getattr(t, "mode", None) or getattr(t, "kind", "ranged") for t in targets}
        bot_out_kinds = {getattr(o, "kind", "ranged") for o in getattr(r.spec, "outputs", ())}
        if targets and bot_out_kinds and not (bot_out_kinds & target_kinds):
            reasons.append(
                f"score_target: robot outputs {sorted(bot_out_kinds)} do not match any {r.alliance} target kind {sorted(target_kinds)}"
            )
        elif not targets:
            reasons.append(f"score_target: no scoringTargets defined for {r.alliance}")
        opp_tag = " red " if r.alliance == "BLUE" else " blue "
        usable_stock_areas = {a for a in stock_areas if opp_tag not in f" {a} "}
        usable_stock_bases = {a.split(" ", 1)[0] for a in usable_stock_areas}
        pol_areas = getattr(r.policy, "areas", None)
        if pol_areas is None and getattr(r.policy, "stock_selector", None) is not None:
            pol_areas = getattr(r.policy.stock_selector, "areas", None)
        sel_areas = set(pol_areas.keys()) if isinstance(pol_areas, dict) or hasattr(pol_areas, "keys") else set()
        if sel_areas and usable_stock_areas and not (sel_areas & (usable_stock_areas | usable_stock_bases)):
            reasons.append(
                f"collect_stock: 0 pieces in policy areas {sorted(sel_areas)[:3]}; available stock areas: {sorted(usable_stock_areas)[:4]}"
            )
        if reasons:
            reasons_by_bot[r.id] = reasons
    return reasons_by_bot


def attach_coaching_hints(
    summary: dict[str, Any],
    *,
    output_kinds_by_robot: dict[str, set[str]] | None = None,
    decline_reasons_by_robot: dict[str, list[str]] | None = None,
) -> dict[str, Any]:
    """Attach season-neutral ``bottleneckHint`` entries onto a kernel summary's timeBuckets."""
    out = copy.deepcopy(summary)
    buckets_map = out.get("timeBuckets") or {}
    latched_map = out.get("latchedAtS") or {}
    refused_map = out.get("refusedCorridors") or {}
    limited_map = out.get("rateLimitedRobots") or {}
    cap_map = out.get("capturedCounts") or {}
    shot_map = out.get("shotCounts") or {}
    placed_map = out.get("placedCounts") or {}
    diagnostics = {}
    for rid, b in buckets_map.items():
        act = int(cap_map.get(rid, 0)) + int(shot_map.get(rid, 0)) + int(placed_map.get(rid, 0))
        d_reasons = (decline_reasons_by_robot or {}).get(rid)
        diag_row = {
            **b,
            "bottleneckHint": bottleneck_hint_from_buckets(
                b,
                latched_map.get(rid),
                refused_corridors=refused_map.get(rid),
                rate_limited=limited_map.get(rid),
                output_kinds=(output_kinds_by_robot or {}).get(rid),
                activity_count=act,
                decline_reasons=d_reasons,
            ),
        }
        if d_reasons:
            diag_row["declineReasons"] = d_reasons
        diagnostics[rid] = diag_row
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


def _load_ecosystem(path: Path | None) -> tuple[dict[str, dict[str, Any]], Path | None, dict[str, Any]]:
    if path is None:
        return {}, None, {}
    doc = json.loads(path.read_text(encoding="utf-8"))
    if doc.get("schema") != "agent-frc/concept-ecosystem@1":
        raise ValueError(f"{path}: expected schema agent-frc/concept-ecosystem@1")
    slots = doc.get("slots")
    if not isinstance(slots, dict):
        raise ValueError(f"{path}: ecosystem.slots must be an object")
    meta = {
        "sameAsFocal": bool(doc.get("sameAsFocal", False)),
        "driver": doc.get("driver"),
    }
    return slots, path.parent, meta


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


def _extract_viewer_field_assets(field: Any, season: Any) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
    """Build always-on Level-1 3D field meshes, floor/opening markings, and typed piece shape from native geometry."""
    from game_model.geometry import GeometryKind

    world_meshes: list[dict[str, Any]] = []
    zones: list[dict[str, Any]] = []
    openings: list[dict[str, Any]] = []
    items = getattr(field, "items", ()) if field is not None else ()
    for it in items:
        al = getattr(getattr(it, "alliance", None), "name", "NONE")
        if it.kind == GeometryKind.SHAPE:
            pcs = list(getattr(it, "pieces", ())) or (
                list(it.configurations[0].pieces) if getattr(it, "configurations", ()) else []
            )
            if it.of.startswith("zone."):
                for pc in pcs:
                    if len(getattr(pc, "plan", ())) >= 3:
                        zones.append({
                            "name": f"{it.of} {al.lower()} {it.copy}",
                            "alliance": al,
                            "plan": [[round(float(p[0]), 4), round(float(p[1]), 4)] for p in pc.plan],
                        })
                continue
            for pc in pcs:
                if len(getattr(pc, "plan", ())) < 3:
                    continue
                z0, z1 = float(pc.band[0]), float(pc.band[1])
                if not (math.isfinite(z0) and math.isfinite(z1)) or z1 - z0 < 0.01:
                    continue
                is_ramp = z0 <= 0.05 and 0.06 <= z1 <= 0.25 and any(
                    tok in it.of.lower() for tok in ("ramp", "bump", "bridge", "station")
                )
                world_meshes.append({
                    "body": "world",
                    "name": f"{it.of} {al.lower()} {it.copy}",
                    "alliance": al,
                    "traversable": is_ramp,
                    "plan": [[round(float(p[0]), 4), round(float(p[1]), 4)] for p in pc.plan],
                    "band": [round(z0, 4), round(z1, 4)],
                })
        elif it.kind == GeometryKind.OPENING:
            outline = getattr(it, "outline", None)
            if outline and len(outline) >= 3:
                openings.append({
                    "name": f"{it.of} {al.lower()} {it.copy}",
                    "alliance": al,
                    "outline": [[round(float(p[0]), 4), round(float(p[1]), 4), round(float(p[2]), 4)] for p in outline],
                })

    # Infer a season-neutral 3D game-piece shape from piece dimensions/metadata (no hard-coded season names).
    piece_shape = "sphere"
    things = getattr(season, "things", {}) if season is not None else {}
    for tid, th in things.items():
        if not str(tid).startswith("piece."):
            continue
        desc = (str(getattr(th, "name", "")) + " " + str(getattr(th, "note", "")) + " " + str(tid)).lower()
        if any(tok in desc for tok in ("torus", "ring", "donut")):
            piece_shape = "ring"
            break
        if any(tok in desc for tok in ("pipe", "tube", "cylinder", "pvc")):
            piece_shape = "cylinder"
            break
        if any(tok in desc for tok in ("cube", "box", "block")):
            piece_shape = "box"
            break
    return world_meshes, {"zones": zones, "openings": openings}, piece_shape


def _sanitize_json(obj: Any) -> Any:
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_sanitize_json(v) for v in obj]
    if isinstance(obj, tuple):
        return [_sanitize_json(v) for v in obj]
    return obj


def pack_replay_viewer(
    output_dir: Path,
    traces: list[dict[str, Any]],
    season_label: str = "Season rehearsal",
    *,
    caption: str | None = None,
    project_score: dict[str, Any] | None = None,
    append: bool = False,
    run_id: str | None = None,
    run_title: str | None = None,
    why: str | None = None,
) -> Path:
    """Copy the season-neutral WebGL2 3D replay viewer template, bundled fonts, and write ``manifest.json`` + traces."""
    output_dir.mkdir(parents=True, exist_ok=True)
    for asset in ("index.html", "replay.css", "replay.js"):
        src = VIEWER_TEMPLATE_DIR / asset
        if src.exists():
            shutil.copy2(src, output_dir / asset)
    if FONTS_TEMPLATE_DIR.is_dir():
        fonts_dst = output_dir / "fonts"
        fonts_dst.mkdir(parents=True, exist_ok=True)
        for f_src in FONTS_TEMPLATE_DIR.iterdir():
            if f_src.is_file() and f_src.suffix.lower() in (".woff2", ".css", ".txt", ".md"):
                shutil.copy2(f_src, fonts_dst / f_src.name)

    manifest_path = output_dir / "manifest.json"
    existing_runs: list[dict[str, Any]] = []
    existing_manifest: dict[str, Any] = {}
    if append and manifest_path.is_file():
        try:
            existing_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(existing_manifest.get("runs"), list):
                existing_runs = list(existing_manifest["runs"])
        except (OSError, json.JSONDecodeError):
            existing_runs = []

    new_runs: list[dict[str, Any]] = []
    for idx, trace in enumerate(traces):
        rid = str(run_id if (run_id and len(traces) == 1) else trace.get("runId") or trace.get("scenarioId", f"run-{idx + 1}"))
        safe_rid = "".join(ch if ch.isalnum() or ch in ("-", "_") else "-" for ch in rid).strip("-") or f"run-{idx + 1}"
        trace_file = f"{safe_rid}.trace.json"
        native_file = f"{safe_rid}.native.json"
        payload = _sanitize_json({k: v for k, v in trace.items() if k != "nativeOutcome"})
        if isinstance(payload.get("viewerMeshes"), list):
            payload["viewerMeshes"] = [
                m for m in payload["viewerMeshes"]
                if not (isinstance(m, dict) and isinstance(m.get("band"), list) and any(v is None for v in m["band"]))
            ]
        (output_dir / trace_file).write_text(json.dumps(payload, separators=(",", ":"), allow_nan=False) + "\n", encoding="utf-8", newline="\n")
        (output_dir / native_file).write_text(json.dumps(_sanitize_json({"nativeOutcome": trace.get("nativeOutcome")}), indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n")
        summary = trace.get("summary") or {}
        entry: dict[str, Any] = {
            "id": safe_rid,
            "title": str(run_title if (run_title and len(traces) == 1) else trace.get("title", safe_rid)),
            "mode": summary.get("mode", "kinematic"),
            "trace": trace_file,
            "native": native_file,
            "score": {
                "blue": summary.get("blueMatchPoints"),
                "red": summary.get("redMatchPoints"),
            },
        }
        if trace.get("candidates"):
            entry["candidates"] = trace["candidates"]
        if why:
            entry["why"] = str(why)
        if caption:
            entry["caption"] = str(caption)
        if project_score is not None:
            entry["projectScore"] = project_score
        new_runs.append(entry)

    merged_runs = list(existing_runs)
    for nr in new_runs:
        pos = next((i for i, r in enumerate(merged_runs) if r.get("id") == nr["id"]), None)
        if pos is not None:
            merged_runs[pos] = nr
        else:
            merged_runs.append(nr)

    manifest: dict[str, Any] = {
        "schema": "agent-frc/concept-replay-manifest@1",
        "seasonLabel": existing_manifest.get("seasonLabel") if (append and existing_manifest.get("seasonLabel") and season_label == "Season rehearsal") else season_label,
        "runs": merged_runs,
    }
    if caption and not append:
        manifest["caption"] = str(caption)
    elif existing_manifest.get("caption"):
        manifest["caption"] = existing_manifest["caption"]
    if project_score is not None and not append:
        manifest["projectScore"] = project_score
    elif existing_manifest.get("projectScore") is not None:
        manifest["projectScore"] = existing_manifest["projectScore"]
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
    return output_dir


def _parse_scoring_target(alliance: str, v: dict[str, Any], ScoringTargetSpec):
    poses = tuple((float(p[0]), float(p[1])) for p in (v.get("shootPosesXY") or ()))
    shoot_xy = (float(v["shootXY"][0]), float(v["shootXY"][1])) if v.get("shootXY") else (poses[0] if poses else (0.0, 0.0))
    y_band = v.get("returnYBandM")
    return ScoringTargetSpec(
        alliance=alliance,
        opening_key=str(v.get("openingKey", "")),
        center_xyz=tuple(float(x) for x in v["centerXYZ"]),
        shoot_xy=shoot_xy,
        sensor_key=str(v.get("sensorKey", "")),
        ferry_xy=(float(v["ferryXY"][0]), float(v["ferryXY"][1])) if v.get("ferryXY") else None,
        return_x_m=float(v.get("returnXM", 0.0)),
        shoot_zone_min_x_m=float(v["shootZoneMinXM"]) if v.get("shootZoneMinXM") is not None else None,
        mode=str(v.get("mode", "ranged")),
        support_key=str(v.get("supportKey", "")),
        zone_key=str(v.get("zoneKey", "")),
        piece_kinds=tuple(str(pk) for pk in (v.get("pieceKinds") or ())),
        shoot_poses_xy=poses,
        after_score=str(v.get("afterScore", "")),
        return_y_band_m=(float(y_band[0]), float(y_band[1])) if y_band else (-1.1, 1.1),
        max_pieces=int(v["maxPieces"]) if v.get("maxPieces") is not None else None,
        priority=float(v.get("priority", 1.0)),
        target_id=str(v.get("id", "")),
    )


def _parse_endgame_target(alliance: str, v: dict[str, Any], EndgameTargetSpec):
    poses = tuple((float(p[0]), float(p[1])) for p in (v.get("approachPosesXY") or ()))
    approach_xy = (float(v["approachXY"][0]), float(v["approachXY"][1])) if v.get("approachXY") else (poses[0] if poses else (0.0, 0.0))
    t_xyz = v.get("targetXYZ") or v.get("centerXYZ") or [approach_xy[0], approach_xy[1], 1.0]
    return EndgameTargetSpec(
        alliance=alliance,
        key=str(v["key"]),
        approach_xy=approach_xy,
        target_xyz=tuple(float(x) for x in t_xyz),
        ends_xyz=tuple(tuple(float(c) for c in pt) for pt in v["endsXYZ"]) if v.get("endsXYZ") else None,
        approach_poses_xy=poses,
    )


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
    rate_limits_override: dict[str, Any] | None = None,
    clearance_margin_override: float | None = None,
    use_season_stock_override: bool = False,
    corridor_speed_overrides: dict[str, float] | None = None,
    focal_robot_id: str | None = None,
    same_as_focal_override: bool = False,
    staffed_supply_interval_s: float | None = None,
    staffed_supply_count: int | None = None,
) -> dict[str, Any]:
    from frc_design_kernel.trials.concept_geometry import extract_season_supplies
    from frc_design_kernel.trials.concept_kinematic import run_kinematic_concept_match
    from frc_design_kernel.trials.concept_mujoco import run_mujoco_concept_match
    from frc_design_kernel.trials.concept_spec import (
        ConceptMatchScenario,
        EndgameTargetSpec,
        RateLimits,
        RobotEntry,
        ScoringTargetSpec,
        StaffedSupplySpec,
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
        season_ref = str(cfg["season"])
        local_pack = (base_dir / season_ref).resolve()
        if local_pack.is_dir() and (local_pack / "snapshot.json").is_file():
            season = read_snapshot(local_pack / "snapshot.json")
            field = read_geometry(base_dir / cfg["fieldGeometryDir"]) if cfg.get("fieldGeometryDir") else season_geometry(season)
        else:
            season = load_installed(season_ref)
            field = read_geometry(base_dir / cfg["fieldGeometryDir"]) if cfg.get("fieldGeometryDir") else season_geometry(season)
        if field is None:
            raise ScenarioConfigError(f"{scenario_path}: season {season_ref} has no field geometry.")
    else:
        season = read_snapshot(base_dir / cfg["seasonSnapshot"])
        field = read_geometry(base_dir / cfg["fieldGeometryDir"])
    graph_raw = json.loads((base_dir / cfg["corridorGraph"]).read_text(encoding="utf-8"))
    if corridor_speed_overrides:
        for edge in graph_raw.get("edges") or ():
            if not isinstance(edge, dict):
                continue
            eid = str(edge.get("id", ""))
            etag = str(edge.get("tag", ""))
            for target_key, factor in corridor_speed_overrides.items():
                if target_key in ("*", eid, etag):
                    edge["speedFactor"] = float(factor)
                    edge["speed_factor"] = float(factor)
    graph = load_corridor_graph(graph_raw)
    native_areas = set(cfg.get("nativeAreas", ()))

    eco_slots, eco_dir, eco_meta = _load_ecosystem(ecosystem_path)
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

    def _filter_policy_for_caps(raw_pol: dict[str, Any], caps: set[str], rid_label: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        from frc_design_kernel.trials.role_ai import MODULE_CAPABILITIES

        behs = list(raw_pol.get("behaviors") or ())
        kept: list[dict[str, Any]] = []
        skipped: list[dict[str, Any]] = []
        for b in behs:
            mod = str(b.get("module") or "")
            req = MODULE_CAPABILITIES.get(mod, frozenset())
            missing = sorted(req - caps)
            if missing:
                skipped.append({"robot": rid_label, "module": mod, "missingCapabilities": missing})
            else:
                kept.append(b)
        if not skipped:
            return raw_pol, []
        return {**raw_pol, "behaviors": kept}, skipped

    skipped_modules: list[dict[str, Any]] = []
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
        pol_filtered, sk = _filter_policy_for_caps(pol_raw, caps, rid)
        skipped_modules.extend(sk)
        policy = load_role_policy(pol_filtered, native_areas=native_areas, capabilities=caps, base_dir=beh_path.parent)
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
        preload_ids = tuple(str(pid) for pid in (row.get("preloadIds") or ()))
        robots.append(RobotEntry(
            id=rid,
            alliance=alliance_name,
            slot=slot_num,
            spec=spec,
            policy=policy,
            start_xy=(float(row["startXY"][0]), float(row["startXY"][1])),
            start_yaw_rad=yaw,
            driver=driver,
            preload_ids=preload_ids,
        ))

    same_as_focal = bool(same_as_focal_override or eco_meta.get("sameAsFocal"))
    if same_as_focal and robots:
        by_id = {r.id: r for r in robots}
        focal_ref = by_id.get(focal_robot_id) if focal_robot_id else next((r for r in robots if r.alliance == "BLUE"), robots[0])
        if focal_ref is not None:
            raw_pol, pol_dir = resolved_raw[focal_ref.id]
            eco_drv = _resolve_driver(eco_meta.get("driver") or "veteran", eco_dir or base_dir)
            cloned: list[RobotEntry] = []
            for r in robots:
                if r.alliance == focal_ref.alliance and r.id != focal_ref.id and r.id not in bot_swaps:
                    remapped = _remap_policy_for_alliance(raw_pol, r.alliance, native_areas)
                    caps = {"drive", "intake", "output"} | ({"climber"} if focal_ref.spec.endgame.enabled else set())
                    remapped_f, sk = _filter_policy_for_caps(remapped, caps, r.id)
                    skipped_modules.extend(sk)
                    cloned_pol = load_role_policy(remapped_f, native_areas=native_areas, capabilities=caps, base_dir=pol_dir)
                    cloned.append(RobotEntry(
                        id=r.id, alliance=r.alliance, slot=r.slot, spec=focal_ref.spec, policy=cloned_pol,
                        start_xy=r.start_xy, start_yaw_rad=r.start_yaw_rad, driver=eco_drv, preload_ids=r.preload_ids,
                    ))
                else:
                    cloned.append(r)
            robots = cloned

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
                remapped_f, sk = _filter_policy_for_caps(remapped, caps, r.id)
                skipped_modules.extend(sk)
                mirrored_pol = load_role_policy(remapped_f, native_areas=native_areas, capabilities=caps, base_dir=pol_dir)
                mirrored.append(RobotEntry(
                    id=r.id, alliance=r.alliance, slot=r.slot, spec=src.spec, policy=mirrored_pol,
                    start_xy=r.start_xy, start_yaw_rad=r.start_yaw_rad, driver=src.driver, preload_ids=r.preload_ids,
                ))
            else:
                mirrored.append(r)
        robots = mirrored

    use_season_stock = use_season_stock_override or bool(cfg.get("useSeasonStock")) or cfg.get("stock") == "season"
    use_season_staffed = cfg.get("staffedSupplies") == "season" or (use_season_stock and "staffedSupplies" not in cfg)
    max_zone_pieces = int(cfg["maxZonePieces"]) if cfg.get("maxZonePieces") is not None else None
    season_sup = (
        extract_season_supplies(season, field, max_zone_pieces=max_zone_pieces)
        if (use_season_stock or use_season_staffed or cfg.get("preload") == "season")
        else None
    )
    if season_sup and season_sup.get("stock_warnings"):
        for w in season_sup["stock_warnings"]:
            print(
                f"concept-rehearsal: warning: zone stock capped for {w['zone']} ({w['side']}): "
                f"placed {w['placedCount']} of {w['nativeCount']} native pieces",
                file=sys.stderr,
            )

    if use_season_stock and season_sup is not None:
        stock_list = list(season_sup["stock"])
    else:
        stock_list = [
            StockSeed(str(s["id"]), str(s["kind"]), tuple(float(v) for v in s["at"]), str(s.get("area", "")))
            for s in (cfg.get("stock") if isinstance(cfg.get("stock"), list) else ())
        ]
    for s in (cfg.get("extraStock") if isinstance(cfg.get("extraStock"), list) else ()):
        stock_list.append(StockSeed(str(s["id"]), str(s["kind"]), tuple(float(v) for v in s["at"]), str(s.get("area", ""))))

    if cfg.get("preload") == "season" and season_sup and season_sup.get("preload"):
        p_kind, p_cap = season_sup["preload"]
        updated_robots: list[RobotEntry] = []
        for r in robots:
            if r.preload_ids:
                updated_robots.append(r)
                continue
            if not (r.spec.can_hold_piece(p_kind, ()) and r.spec.can_output_piece(p_kind)):
                updated_robots.append(r)
                continue
            n_pre = min(p_cap, r.spec.capacity)
            pids = []
            for k in range(n_pre):
                pid = f"preload-{r.id.lower()}-{k + 1}"
                pids.append(pid)
                stock_list.append(StockSeed(pid, p_kind, (r.start_xy[0], r.start_xy[1], 0.25), ""))
            updated_robots.append(RobotEntry(
                id=r.id, alliance=r.alliance, slot=r.slot, spec=r.spec, policy=r.policy,
                start_xy=r.start_xy, start_yaw_rad=r.start_yaw_rad, driver=r.driver, preload_ids=tuple(pids),
            ))
        robots = updated_robots

    if use_season_staffed and season_sup is not None:
        staffed_supplies = tuple(season_sup["staffed_supplies"])
    else:
        staffed_supplies = tuple(
            StaffedSupplySpec(
                supply_id=str(s["id"]),
                alliance=str(s["alliance"]).upper(),
                kind=str(s["kind"]),
                count=int(s.get("count", 24)),
                drop_xyz=tuple(float(c) for c in s["dropXYZ"]),
                area=str(s.get("area", "")),
                interval_s=float(s.get("intervalS", 2.0)),
                max_uncollected=int(s.get("maxUncollected", 3)),
            )
            for s in (cfg.get("staffedSupplies") if isinstance(cfg.get("staffedSupplies"), list) else ())
        )
    if staffed_supply_interval_s is not None or staffed_supply_count is not None:
        staffed_supplies = tuple(
            StaffedSupplySpec(
                supply_id=sp.supply_id,
                alliance=sp.alliance,
                kind=sp.kind,
                count=int(staffed_supply_count) if staffed_supply_count is not None else sp.count,
                drop_xyz=sp.drop_xyz,
                area=sp.area,
                interval_s=float(staffed_supply_interval_s) if staffed_supply_interval_s is not None else sp.interval_s,
                max_uncollected=sp.max_uncollected,
            )
            for sp in staffed_supplies
        )

    scoring: dict[str, Any] = {}
    for k, v in cfg.get("scoringTargets", {}).items():
        al = k.upper()
        if isinstance(v, list):
            scoring[al] = tuple(_parse_scoring_target(al, item, ScoringTargetSpec) for item in v)
        else:
            scoring[al] = _parse_scoring_target(al, v, ScoringTargetSpec)

    endgame: dict[str, Any] = {}
    for k, v in cfg.get("endgameTargets", {}).items():
        al = k.upper()
        if isinstance(v, list):
            endgame[al] = tuple(_parse_endgame_target(al, item, EndgameTargetSpec) for item in v)
        else:
            endgame[al] = _parse_endgame_target(al, v, EndgameTargetSpec)

    raw_rl = rate_limits_override if rate_limits_override is not None else cfg.get("rateLimits")
    rate_limits = None
    if isinstance(raw_rl, dict) and (raw_rl.get("firePerS") is not None or raw_rl.get("intakePerS") is not None):
        rate_limits = RateLimits(
            fire_per_s=float(raw_rl["firePerS"]) if raw_rl.get("firePerS") is not None else None,
            intake_per_s=float(raw_rl["intakePerS"]) if raw_rl.get("intakePerS") is not None else None,
            basis=str(raw_rl.get("basis", "")),
        )
    clearance_m = float(clearance_margin_override if clearance_margin_override is not None else cfg.get("clearanceMarginM", 0.02))
    scenario = ConceptMatchScenario(
        id=str(cfg["id"]),
        title=str(cfg.get("title", cfg["id"])),
        scope=str(cfg.get("scope", "rehearsal")),
        robots=tuple(robots),
        stock=tuple(stock_list),
        piece_radius_m=float(cfg.get("pieceRadiusM", 0.075)),
        piece_mass_kg=float(cfg.get("pieceMassKg", 0.22)),
        graph=graph,
        scoring_targets=scoring,
        endgame_targets=endgame,
        match_level=str(cfg.get("matchLevel", "QUALIFICATION")),
        physical_events=tuple(cfg.get("physicalEvents") or cfg.get("events") or ()),
        field_seed=int(seed_override if seed_override is not None else cfg.get("fieldSeed", 1)),
        accuracy_scale=float(cfg.get("accuracyScale", 1.0)),
        staffed_supplies=staffed_supplies,
        clearance_margin_m=clearance_m,
        rate_limits=rate_limits,
        use_field_obstacles=bool(cfg.get("useFieldObstacles", True)),
    )
    if mode == "physics3d":
        try:
            res = run_mujoco_concept_match(season, field, scenario, seconds=seconds, save_frames=save_frames)
        except (ImportError, RuntimeError) as exc:
            if "mujoco" in str(exc).lower():
                raise ScenarioConfigError(f"physics3d unavailable: mujoco is not installed in the active game runtime ({exc})") from exc
            raise
    else:
        res = run_kinematic_concept_match(season, field, scenario, seconds=seconds, save_frames=save_frames)
    output_kinds_by_robot = {
        r.id: {getattr(o, "kind", "ranged") for o in getattr(r.spec, "outputs", ())}
        for r in robots
    }
    decline_reasons_by_robot = _infer_decline_reasons(robots, scoring, stock_list, staffed_supplies)
    res["summary"] = attach_coaching_hints(
        res["summary"],
        output_kinds_by_robot=output_kinds_by_robot,
        decline_reasons_by_robot=decline_reasons_by_robot,
    )
    corridor_warnings = _check_graph_connectivity(graph_raw)
    if corridor_warnings:
        res["summary"]["corridorWarnings"] = corridor_warnings
    graph_tags = {str(e.get("tag", "")) for e in (graph_raw.get("edges") or ()) if isinstance(e, dict) and e.get("tag")}
    defender_warnings: list[str] = []
    tb_all = res["summary"].get("timeBuckets") or {}
    for r in robots:
        for b_spec in getattr(r.policy, "behaviors", ()):
            if b_spec.module in ("corridor_warden", "defend_zone"):
                choke_tags = set(b_spec.params.get("choke_tags") or ())
                if choke_tags and not (choke_tags & graph_tags):
                    defender_warnings.append(
                        f"{r.id} ({b_spec.module}): choke_tags {sorted(choke_tags)} match 0 corridor edges"
                    )
                else:
                    opp_blocks = sum(
                        int((tb_all.get(other.id) or {}).get("corridorBlocks", 0))
                        for other in robots
                        if other.alliance != r.alliance
                    )
                    if opp_blocks == 0:
                        defender_warnings.append(
                            f"{r.id} ({b_spec.module}): denied 0 opponent corridor crossings (verify corridor choke tags)"
                        )
    if defender_warnings:
        res["summary"]["defenderWarnings"] = defender_warnings
    if skipped_modules:
        res["summary"]["skippedModules"] = skipped_modules

    # Attach swap-aware title, per-robot 3D specs, candidate map, and Level-1 native 3D field meshes.
    if save_frames:
        existing_world = [m for m in (res.get("viewerMeshes") or ()) if m.get("body") == "world"]
        world_meshes, field_markings, piece_shape = _extract_viewer_field_assets(field, season)
        if not existing_world:
            res["viewerMeshes"] = list(world_meshes) + list(res.get("viewerMeshes") or ())
        res.setdefault("fieldMarkings", field_markings)
        res.setdefault("pieceShape", piece_shape)
        res.setdefault("pieceRadiusM", scenario.piece_radius_m)

    robot_specs: dict[str, Any] = {}
    cand_groups: dict[str, dict[str, Any]] = {}
    for r in robots:
        cid = str(getattr(r.spec, "concept_id", "") or getattr(r.spec, "id", "") or r.id)
        cname = str(getattr(r.spec, "name", "") or cid)
        robot_specs[r.id] = {
            "id": cid,
            "name": cname,
            "alliance": r.alliance,
            "frameHalfXM": round(float(getattr(r.spec, "frame_length_m", 0.72)) * 0.5, 4),
            "frameHalfYM": round(float(getattr(r.spec, "frame_width_m", 0.72)) * 0.5, 4),
            "bumperM": round(float(getattr(r.spec, "bumper_m", 0.08)), 4),
            "stowedHeightM": round(float(getattr(r.spec, "stowed_height_m", 0.52)), 4),
            "maxHeightM": round(float(getattr(r.spec, "max_height_m", 0.76)), 4),
            "capacity": int(getattr(r.spec, "capacity", 1)),
            "hasRanged": any(getattr(o, "kind", "") == "ranged" for o in getattr(r.spec, "outputs", ())),
            "hasEndgame": bool(getattr(getattr(r.spec, "endgame", None), "enabled", False)),
        }
        grp = cand_groups.setdefault(cid, {"id": cid, "name": cname, "slots": []})
        grp["slots"].append(r.id)
    res["robotSpecs"] = robot_specs
    res["candidates"] = list(cand_groups.values())

    # Build a swap-aware default title when bots or ecosystems were swapped.
    title_tags: list[str] = []
    for slot_k, bot_p in sorted(bot_swaps.items()):
        title_tags.append(f"{slot_k}={Path(bot_p).stem}")
    if ecosystem_path is not None:
        title_tags.append(f"eco:{ecosystem_path.stem}")
    if blue_alliance_path is not None:
        title_tags.append(f"blue:{blue_alliance_path.stem}")
    if red_alliance_path is not None:
        title_tags.append(f"red:{red_alliance_path.stem}")
    if title_tags:
        base_title = str(res.get("title") or scenario.title)
        res["title"] = f"{base_title} [{', '.join(title_tags)}]"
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
    parser.add_argument("--rate-limit-fire", type=float, default=None, help="Optional match-wide max fire rate (pieces/s)")
    parser.add_argument("--rate-limit-intake", type=float, default=None, help="Optional match-wide max intake rate (pieces/s)")
    parser.add_argument("--rate-limit-basis", default="", help="Basis string for --rate-limit-fire / --rate-limit-intake")
    parser.add_argument("--clearance-margin", type=float, default=None, help="Override corridor clearance margin (m)")
    parser.add_argument("--use-season-stock", action="store_true", help="Load staged game pieces and staffed supplies from native season Supply/Route rows")
    parser.add_argument("--staffed-supply-interval", type=float, default=None, help="Override staffed supply drop interval (seconds)")
    parser.add_argument("--staffed-supply-count", type=int, default=None, help="Override staffed supply piece count per station")


def _load_text_or_file(raw: str | None) -> str | None:
    if raw is None:
        return None
    if raw.startswith("@"):
        return Path(raw[1:]).read_text(encoding="utf-8").strip()
    return raw


def _load_json_or_file(raw: str | None) -> dict[str, Any] | None:
    text = _load_text_or_file(raw)
    if not text:
        return None
    val = json.loads(text)
    if not isinstance(val, dict):
        raise ValueError("--project-score must be a JSON object")
    return val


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
    p_match.add_argument("--append", action="store_true", help="Append this run into an existing packed viewer directory instead of overwriting manifest.json")
    p_match.add_argument("--run-id", default=None, help="Explicit run ID inside manifest.json when packing a replay")
    p_match.add_argument("--run-title", default=None, help="Explicit human title for this run inside manifest.json")
    p_match.add_argument("--why", default=None, help="Why this consequential match was saved for student observation (or @path/to/file)")
    p_match.add_argument("--season-label", default="Season rehearsal")
    p_match.add_argument("--caption", default=None, help="Optional viewer caption/caveat text (or @path/to/file)")
    p_match.add_argument("--project-score", default=None, help="Optional project-scored JSON object (or @path/to/file) shown beside native receipt")
    p_match.add_argument("--json-out", type=Path, default=None)

    p_study = sub.add_parser("study", help="Run fast Tier-1 kinematic sweeps over parameter values or partner sets.")
    p_study.add_argument("--scenario", required=True, type=Path)
    p_study.add_argument("--sweep", default=None, help="Sweep spec: <botId|*>:<dot.path>=v1,v2,...")
    p_study.add_argument("--partners", action="append", default=[], help="Partner ecosystem/alliance JSON path(s), repeatable or comma-separated")
    p_study.add_argument("--focal-slot", default="B1", help="Focal robot ID held constant during --partners sweeps (default: B1)")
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
    rl_override = None
    if args.rate_limit_fire is not None or args.rate_limit_intake is not None:
        rl_override = {
            "firePerS": args.rate_limit_fire,
            "intakePerS": args.rate_limit_intake,
            "basis": args.rate_limit_basis,
        }
    common_kw = dict(
        blue_alliance_path=args.blue_alliance,
        red_alliance_path=args.red_alliance,
        mirror_slots=args.mirror_slots,
        rate_limits_override=rl_override,
        clearance_margin_override=args.clearance_margin,
        use_season_stock_override=bool(args.use_season_stock),
        staffed_supply_interval_s=args.staffed_supply_interval,
        staffed_supply_count=args.staffed_supply_count,
    )
    if args.cmd == "match":
        res = _load_scenario_and_run(
            args.scenario, args.mode, args.seconds, args.overrides, args.swaps, args.seed,
            args.swap_behaviors, args.swap_drivers, args.ecosystem,
            **common_kw,
        )
        if args.pack_viewer is not None:
            pack_replay_viewer(
                args.pack_viewer,
                [res],
                args.season_label,
                caption=_load_text_or_file(args.caption),
                project_score=_load_json_or_file(args.project_score),
                append=bool(args.append),
                run_id=args.run_id,
                run_title=args.run_title,
                why=_load_text_or_file(args.why),
            )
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
            **common_kw,
        )
        report = build_behavior_timeline(res, args.robot)
        if args.json_out is not None:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(format_behavior_timeline_text(report) if args.text else json.dumps(report, indent=2))
        return 0

    partner_paths: list[Path] = []
    for entry in getattr(args, "partners", None) or ():
        for part in str(entry).split(","):
            if part.strip():
                partner_paths.append(Path(part.strip()))
    if not args.sweep and not partner_paths:
        raise ValueError("study requires --sweep or --partners")

    if partner_paths:
        partner_rows = []
        for p_path in partner_paths:
            doc = json.loads(p_path.read_text(encoding="utf-8"))
            schema = doc.get("schema")
            p_id = str(doc.get("id") or p_path.stem)
            kw = dict(common_kw)
            eco_p = args.ecosystem
            if schema == "agent-frc/concept-alliance@1":
                kw["blue_alliance_path"] = p_path
            elif schema == "agent-frc/concept-ecosystem@1":
                eco_p = p_path
            else:
                raise ValueError(f"{p_path}: --partners expects agent-frc/concept-ecosystem@1 or agent-frc/concept-alliance@1")
            margins = []
            blue_pts = []
            last_summary = None
            for seed in range(1, max(1, args.seeds) + 1):
                r = _load_scenario_and_run(
                    args.scenario, "kinematic", args.seconds, args.overrides,
                    args.swaps, seed, args.swap_behaviors, args.swap_drivers, eco_p,
                    save_frames=False,
                    focal_robot_id=args.focal_slot,
                    **kw,
                )
                bp = float(r["summary"]["blueMatchPoints"])
                rp = float(r["summary"]["redMatchPoints"])
                blue_pts.append(bp)
                margins.append(bp - rp)
                last_summary = r["summary"]
            mean_margin = sum(margins) / len(margins)
            partner_rows.append({
                "partnerSet": p_id,
                "file": str(p_path),
                "meanBluePoints": round(sum(blue_pts) / len(blue_pts), 2),
                "meanMargin": round(mean_margin, 2),
                "margins": [round(m, 2) for m in margins],
                "violationCount": last_summary["violationCount"] if last_summary else 0,
            })
        ms = [r["meanMargin"] for r in partner_rows]
        report = {
            "scenario": str(args.scenario),
            "focalSlot": args.focal_slot,
            "seeds": args.seeds,
            "partnerResults": partner_rows,
            "spread": round(max(ms) - min(ms), 2) if ms else 0.0,
        }
        if args.json_out is not None:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(report, indent=2))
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
                save_frames=False,
                **common_kw,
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
