"""Field geometry asset extraction, season limits, and cached CAD map resolution."""

from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import re
import sys
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]

def _poly_area_abs(plan: list[Any] | tuple[Any, ...]) -> float:
    n = len(plan)
    if n < 3:
        return 0.0
    acc = 0.0
    for i in range(n):
        x0, y0 = float(plan[i][0]), float(plan[i][1])
        x1, y1 = float(plan[(i + 1) % n][0]), float(plan[(i + 1) % n][1])
        acc += x0 * y1 - x1 * y0
    return abs(acc) * 0.5


def _poly_centroid(plan: list[Any] | tuple[Any, ...]) -> tuple[float, float]:
    n = len(plan)
    if n == 0:
        return (0.0, 0.0)
    return (sum(float(p[0]) for p in plan) / n, sum(float(p[1]) for p in plan) / n)


def _point_in_poly(xy: tuple[float, float], poly: list[tuple[float, float]] | tuple[tuple[float, float], ...]) -> bool:
    from frc_design_kernel.geometry import point_in_polygon

    return point_in_polygon(xy, poly)


def _closed_loop(plan: list[Any] | tuple[Any, ...]) -> list[list[float]]:
    pts = [[round(float(p[0]), 4), round(float(p[1]), 4)] for p in plan]
    if pts and pts[0] != pts[-1]:
        pts.append(list(pts[0]))
    return pts


def _build_scoring_target_map(season: Any, scenario: Any) -> dict[tuple[str, str], str]:
    """Map ``(thing_id, item_alliance)`` to scoring alliance (``BLUE``/``RED``) using ``Thing.part_of`` ancestry."""
    from game_model.vocab import ThingKind

    rows = getattr(season, "rows", {}) if season is not None else {}
    mapping: dict[tuple[str, str], str] = {}
    if scenario is None:
        return mapping
    for al in ("BLUE", "RED"):
        targets = scenario.alliance_scoring_targets(al) if hasattr(scenario, "alliance_scoring_targets") else ()
        for tgt in targets:
            for key_attr in ("opening_key", "sensor_key", "support_key", "zone_key"):
                raw_key = str(getattr(tgt, key_attr, "") or "").strip()
                if not raw_key:
                    continue
                parts = raw_key.split()
                tid = parts[0]
                item_al = parts[1].upper() if len(parts) > 1 and parts[1].upper() in ("BLUE", "RED", "NONE") else al
                mapping[(tid, item_al)] = al
                # Walk Thing.part_of upward (excluding ThingKind.FIELD) to tag parent scoring structures.
                stack = list(getattr(rows.get(tid), "part_of", ()))
                seen: set[str] = {tid}
                while stack:
                    parent = stack.pop()
                    pid = getattr(parent, "id", None)
                    if not pid or pid in seen:
                        continue
                    seen.add(pid)
                    if getattr(parent, "kind", None) is ThingKind.FIELD:
                        continue
                    mapping.setdefault((pid, item_al), al)
                    stack.extend(getattr(parent, "part_of", ()))
    return mapping


def _resolve_target_alliance(
    thing_id: str,
    item_al: str,
    season: Any,
    target_map: dict[tuple[str, str], str],
) -> str | None:
    if not target_map:
        return None
    if (thing_id, item_al) in target_map:
        return target_map[(thing_id, item_al)]
    rows = getattr(season, "rows", {}) if season is not None else {}
    stack = list(getattr(rows.get(thing_id), "part_of", ()))
    seen: set[str] = {thing_id}
    while stack:
        parent = stack.pop()
        pid = getattr(parent, "id", None)
        if not pid or pid in seen:
            continue
        seen.add(pid)
        if (pid, item_al) in target_map:
            return target_map[(pid, item_al)]
        stack.extend(getattr(parent, "part_of", ()))
    return None


def _extract_viewer_field_assets(
    field: Any,
    season: Any,
    scenario: Any = None,
    boundary_override: list[Any] | tuple[Any, ...] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
    """Build season-neutral 3D field meshes, filtered floor markings, openings, and typed piece shape."""
    from frc_design_kernel.trials.concept_season_env import extract_traversable_ramps
    from game_model.field import Thing, Zone
    from game_model.geometry import GeometryKind
    from game_model.vocab import Tape, ThingKind

    raw_boundary = getattr(field, "boundary", ()) if field is not None else ()
    if not raw_boundary and boundary_override:
        raw_boundary = boundary_override
    boundary = [(float(p[0]), float(p[1])) for p in raw_boundary if len(p) >= 2]
    boundary_area = _poly_area_abs(boundary)

    white_lines: list[list[list[float]]] = []
    blue_lines: list[list[list[float]]] = []
    red_lines: list[list[list[float]]] = []
    zones: list[dict[str, Any]] = []
    openings: list[dict[str, Any]] = []
    world_meshes: list[dict[str, Any]] = []

    if len(boundary) >= 3:
        white_lines.append(_closed_loop(boundary))
        bxs = [p[0] for p in boundary]
        bys = [p[1] for p in boundary]
        cx = round(0.5 * (min(bxs) + max(bxs)), 4)
        white_lines.append([[cx, round(min(bys), 4)], [cx, round(max(bys), 4)]])

    ramps = extract_traversable_ramps(field) if field is not None else ()
    ramps_by_key: dict[str, list[Any]] = {}
    for rm in ramps:
        ramps_by_key.setdefault(rm.key, []).append(rm)

    target_map = _build_scoring_target_map(season, scenario)
    rows = getattr(season, "rows", {}) if season is not None else {}

    def _add_floor_line(al_name: str, loop: list[list[float]]) -> None:
        if al_name == "BLUE":
            blue_lines.append(loop)
        elif al_name == "RED":
            red_lines.append(loop)
        else:
            white_lines.append(loop)

    items = getattr(field, "items", ()) if field is not None else ()
    for it in items:
        raw_al = getattr(it, "alliance", None)
        al_name = getattr(raw_al, "name", "NONE")
        al = al_name if al_name in ("BLUE", "RED") else "NONE"
        item_key = f"{it.of} {al.lower()} {it.copy}"
        row = rows.get(it.of)
        if it.kind == GeometryKind.SHAPE:
            pcs = list(getattr(it, "pieces", ())) or (
                list(it.configurations[0].pieces) if getattr(it, "configurations", ()) else []
            )
            if it.of.startswith("zone."):
                if isinstance(row, Zone) and row.tape is Tape.INCLUDED:
                    for pc in pcs:
                        if len(getattr(pc, "plan", ())) < 3:
                            continue
                        z0 = float(pc.band[0])
                        if not math.isfinite(z0) or z0 > 0.02:
                            continue
                        centroid = _poly_centroid(pc.plan)
                        if boundary and not _point_in_poly(centroid, boundary):
                            continue
                        area = _poly_area_abs(pc.plan)
                        if boundary_area > 0.0 and area >= 0.48 * boundary_area:
                            continue
                        _add_floor_line(al, _closed_loop(pc.plan))
                        zones.append({
                            "name": item_key,
                            "alliance": al,
                            "plan": [[round(float(p[0]), 4), round(float(p[1]), 4)] for p in pc.plan],
                        })
                continue

            is_marking = (isinstance(row, Thing) and row.kind is ThingKind.MARKING) or (
                row is None and ("mark" in it.of.lower() or "tape" in it.of.lower())
            )
            if is_marking:
                for pc in pcs:
                    if len(getattr(pc, "plan", ())) < 3:
                        continue
                    z0 = float(pc.band[0])
                    if not math.isfinite(z0) or z0 > 0.05:
                        continue
                    if boundary and not _point_in_poly(_poly_centroid(pc.plan), boundary):
                        continue
                    _add_floor_line(al, _closed_loop(pc.plan))
                continue

            is_carpet_or_floor = "carpet" in it.of.lower() or it.of.lower().endswith(".floor")
            if is_carpet_or_floor:
                continue

            if isinstance(row, Thing) and row.kind is ThingKind.FIXED_STRUCTURE and al in ("BLUE", "RED"):
                for pc in pcs:
                    if len(getattr(pc, "plan", ())) < 3:
                        continue
                    z0, z1 = float(pc.band[0]), float(pc.band[1])
                    if math.isfinite(z0) and math.isfinite(z1) and z0 <= 0.02 and z1 <= 0.06:
                        area = _poly_area_abs(pc.plan)
                        if (boundary_area <= 0.0 or area < 0.25 * boundary_area) and (
                            not boundary or _point_in_poly(_poly_centroid(pc.plan), boundary)
                        ):
                            _add_floor_line(al, _closed_loop(pc.plan))

            target_al = _resolve_target_alliance(it.of, al, season, target_map)
            for pc in pcs:
                if len(getattr(pc, "plan", ())) < 3:
                    continue
                z0, z1 = float(pc.band[0]), float(pc.band[1])
                if not (math.isfinite(z0) and math.isfinite(z1)) or z1 <= 0.015 or z1 > 8.0 or (z1 - z0) < 0.01:
                    continue
                xs = [float(p[0]) for p in pc.plan]
                ys = [float(p[1]) for p in pc.plan]
                hx = 0.5 * (max(xs) - min(xs))
                hy = 0.5 * (max(ys) - min(ys))
                hz = 0.5 * (z1 - z0)
                if hx > 10.0 and hy > 5.0:
                    continue
                cx, cy = _poly_centroid(pc.plan)
                matched_ramp = None
                for rm in ramps_by_key.get(item_key, ()):
                    rcx, rcy = _poly_centroid(rm.plan)
                    if math.hypot(cx - rcx, cy - rcy) < 0.08 and abs(z1 - float(rm.height_m)) < 0.025:
                        matched_ramp = rm
                        break
                mesh_entry: dict[str, Any] = {
                    "body": "world",
                    "thing": str(it.of),
                    "name": item_key,
                    "alliance": al,
                    "traversable": matched_ramp is not None,
                    "targetAlliance": target_al,
                    "plan": [[round(float(p[0]), 4), round(float(p[1]), 4)] for p in pc.plan],
                    "band": [round(z0, 4), round(z1, 4)],
                    "pos": [round(0.5 * (min(xs) + max(xs)), 4), round(0.5 * (min(ys) + max(ys)), 4), round(0.5 * (z0 + z1), 4)],
                    "size": [round(max(0.015, hx), 4), round(max(0.015, hy), 4), round(max(0.015, hz), 4)],
                }
                if matched_ramp is not None:
                    mesh_entry["slopeDeg"] = round(float(matched_ramp.slope_deg), 3)
                world_meshes.append(mesh_entry)
        elif it.kind == GeometryKind.OPENING:
            outline = getattr(it, "outline", None)
            if outline and len(outline) >= 3 and all(
                len(p) >= 3 and all(math.isfinite(float(c)) for c in p[:3]) for p in outline
            ):
                pts3 = [[round(float(p[0]), 4), round(float(p[1]), 4), round(float(p[2]), 4)] for p in outline]
                center = [
                    round(sum(p[0] for p in pts3) / len(pts3), 4),
                    round(sum(p[1] for p in pts3) / len(pts3), 4),
                    round(sum(p[2] for p in pts3) / len(pts3), 4),
                ]
                op_entry = {
                    "name": item_key,
                    "alliance": al,
                    "targetAlliance": _resolve_target_alliance(it.of, al, season, target_map),
                    "outline": pts3,
                    "center": center,
                }
                thr = getattr(it, "through", None)
                if thr and len(thr) >= 3 and all(math.isfinite(float(c)) for c in thr[:3]):
                    op_entry["through"] = [round(float(c), 4) for c in thr[:3]]
                openings.append(op_entry)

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
    field_markings = {
        "whiteLines": white_lines,
        "blueLines": blue_lines,
        "redLines": red_lines,
        "openings": openings,
        "zones": zones,
    }
    return world_meshes, field_markings, piece_shape


def _extract_phases(season: Any, duration_s: float) -> list[dict[str, Any]]:
    from game_model.field import Period
    from game_model.vocab import PeriodKind

    phases: list[dict[str, Any]] = []
    if season is not None and hasattr(season, "of_type"):
        raw_periods = [p for p in season.of_type(Period) if getattr(p, "kind", None) is PeriodKind.PHASE]
        raw_periods.sort(key=lambda p: (float(p.start.si), float(p.end.si)))
        for p in raw_periods:
            ctrl = p.control.name if hasattr(p.control, "name") else str(p.control)
            phases.append({
                "id": str(p.id),
                "label": str(getattr(p, "label", p.id)),
                "start": round(float(p.start.si), 4),
                "end": round(float(p.end.si), 4),
                "control": ctrl,
            })
    if phases and duration_s > phases[-1]["end"] + 1e-6:
        phases.append({
            "id": "period.assess",
            "label": "Assessment",
            "start": phases[-1]["end"],
            "end": round(float(duration_s), 4),
            "control": "ASSESS",
        })
    return phases


def _extract_season_limits(season: Any, phases: list[dict[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {
        "maxHeightM": [],
        "maxExtensionM": [],
        "singleSideExtension": False,
    }
    if season is None:
        return out
    try:
        from game_model.answers import answers
        ans = answers(season)
    except Exception:
        return out

    def _map_when(when_list: Any) -> list[str]:
        mapped: list[str] = []
        for item in when_list or ():
            if isinstance(item, str):
                mapped.append(item)
            elif isinstance(item, dict):
                s_val = (item.get("start") or {}).get("si")
                e_val = (item.get("end") or {}).get("si")
                if isinstance(s_val, (int, float)) and isinstance(e_val, (int, float)):
                    matched = [
                        p["id"] for p in phases
                        if abs(p["start"] - float(s_val)) < 1e-3 and abs(p["end"] - float(e_val)) < 1e-3
                    ]
                    if matched:
                        mapped.extend(matched)
                    else:
                        mapped.append(f"{round(float(s_val), 3)}-{round(float(e_val), 3)}")
        return mapped or ["WHOLE_MATCH"]

    env_list = (ans.get("limits") or {}).get("envelope") or ()
    seen_h: set[tuple[tuple[str, ...], float]] = set()
    seen_e: set[tuple[tuple[str, ...], float]] = set()
    for need_entry in env_list:
        if not isinstance(need_entry, dict):
            continue
        meas = need_entry.get("measure")
        stage = need_entry.get("stage")
        if stage == "MATCH_START":
            continue
        for lim in need_entry.get("limits") or ():
            if not isinstance(lim, dict):
                continue
            most = lim.get("most")
            if not isinstance(most, dict) or not isinstance(most.get("si"), (int, float)):
                continue
            most_m = round(float(most["si"]), 4)
            when = _map_when(lim.get("when"))
            key = (tuple(when), most_m)
            if meas == "HEIGHT" and key not in seen_h:
                seen_h.add(key)
                out["maxHeightM"].append({"when": when, "mostM": most_m})
            elif meas == "EXTENSION" and key not in seen_e:
                seen_e.add(key)
                out["maxExtensionM"].append({"when": when, "mostM": most_m})
                trace_labels = " ".join(str(x) for x in ((lim.get("trace") or {}).get("labels") or ())).lower()
                if "one side" in trace_labels or "single side" in trace_labels:
                    out["singleSideExtension"] = True
    return out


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


_HEX64_RE = re.compile(r"^[0-9a-fA-F]{64}$")


def _read_cad_sha256(cad_json_path: Path) -> str | None:
    """Read and validate the lowercase 64-hex ``cad.sha256`` from a ``cad.json`` file."""
    try:
        doc = json.loads(cad_json_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(doc, dict):
        return None
    cad = doc.get("cad")
    if not isinstance(cad, dict):
        return None
    raw = cad.get("sha256")
    if isinstance(raw, str) and _HEX64_RE.fullmatch(raw.strip()):
        return raw.strip().lower()
    return None


def _resolve_season_cad_map(
    season: Any = None,
    *,
    field_dir: Path | str | None = None,
) -> tuple[Path | None, str | None]:
    """Locate ``<field_dir>/cad.json`` for a season and return ``(cad_json_path, cad_sha256)`` or ``(None, None)``."""
    candidates: list[Path] = []
    if field_dir is not None:
        candidates.append(Path(field_dir))
    season_field = getattr(season, "field", None) if season is not None else None
    if season_field is not None:
        candidates.append(Path(str(season_field)))
    seen: set[Path] = set()
    for cand in candidates:
        resolved_dir = cand.resolve()
        if resolved_dir in seen:
            continue
        seen.add(resolved_dir)
        cad_json = resolved_dir / "cad.json"
        if cad_json.is_file():
            sha = _read_cad_sha256(cad_json)
            if sha:
                return cad_json, sha
    return None, None


def _resolve_season_ref_cad_map(
    season_ref: str,
    *,
    base_dir: Path | None = None,
    field_geometry_dir: str | None = None,
    strict: bool = False,
) -> tuple[Path | None, str | None]:
    """Resolve ``(cad_json_path, cad_sha256)`` from an installed season ID or local season pack directory."""
    if field_geometry_dir:
        fdir = Path(field_geometry_dir)
        if not fdir.is_absolute() and base_dir is not None:
            fdir = base_dir / fdir
        cad_path, sha = _resolve_season_cad_map(field_dir=fdir)
        if cad_path is not None:
            return cad_path, sha

    local = Path(season_ref)
    if not local.is_absolute() and base_dir is not None and (base_dir / local).exists():
        local = (base_dir / local).resolve()
    if local.is_dir():
        for cand in (local / "field", local):
            cad_path, sha = _resolve_season_cad_map(field_dir=cand)
            if cad_path is not None:
                return cad_path, sha
        return None, None

    try:
        from game_model.installed import load_installed
        season = load_installed(season_ref)
    except Exception as exc:
        if strict:
            raise ValueError(
                f"Unknown season {season_ref!r}: not a local season directory or installed season pack ({exc})"
            ) from exc
        return None, None
    return _resolve_season_cad_map(season)


def _resolve_scenario_cad_map(scenario_path: Path) -> tuple[Path | None, str | None]:
    """Resolve ``(cad_json_path, cad_sha256)`` from a scenario JSON file without re-running simulation."""
    try:
        cfg = json.loads(scenario_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None, None
    if not isinstance(cfg, dict):
        return None, None
    base_dir = scenario_path.parent
    field_geom = cfg.get("fieldGeometryDir")
    if cfg.get("season") and not cfg.get("seasonSnapshot"):
        return _resolve_season_ref_cad_map(
            str(cfg["season"]),
            base_dir=base_dir,
            field_geometry_dir=str(field_geom) if field_geom else None,
        )
    if field_geom:
        return _resolve_season_cad_map(field_dir=base_dir / str(field_geom))
    return None, None


def _field_cache_dir() -> Path:
    env_dir = os.environ.get("FRC_FIELD_CACHE", "").strip()
    return Path(env_dir) if env_dir else Path.home() / ".cache" / "frc-design-kernel" / "field-cache"


def _maybe_hydrate_field_cad(
    cad_json_path: Path | None,
    *,
    skip_hydrate: bool = False,
) -> dict[str, Any]:
    """Ensure the cached viewer GLB exists in ``FRC_FIELD_CACHE``, degrading gracefully on offline/missing-OCP errors."""
    if cad_json_path is None:
        return {"hydrated": False, "skipped": True, "reason": "no_cad_map"}
    if skip_hydrate or os.environ.get("FRC_SKIP_FIELD_HYDRATE", "").strip() == "1":
        return {"hydrated": False, "skipped": True, "reason": "skipped"}
    try:
        from frc_design_kernel.measure.field_assets import ensure_cached_viewer_glb

        res = ensure_cached_viewer_glb(map_path=cad_json_path, cache_dir=_field_cache_dir())
        out: dict[str, Any] = {
            "hydrated": True,
            "glbPath": res.get("glbPath"),
            "glbCacheHit": bool(res.get("glbCacheHit", False)),
            "cacheHit": bool(res.get("cacheHit", False)),
        }
        if "itemCount" in res:
            out["itemCount"] = res["itemCount"]
        return out
    except Exception as exc:
        msg = " ".join(str(exc).splitlines()).strip() or type(exc).__name__
        print(f"concept-rehearsal: warning: field CAD viewer hydration skipped ({msg})", file=sys.stderr)
        return {"hydrated": False, "warning": msg}
