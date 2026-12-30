"""Zero-physics CP1 rough-cut trace synthesis and gzipped viewer packing."""

from __future__ import annotations

import gzip
import json
import math
from pathlib import Path
import sys
from typing import Any

from _kickoff_common import _slug

def _smoothstep(t: float) -> float:
    c = 0.0 if t < 0.0 else (1.0 if t > 1.0 else t)
    return c * c * (3.0 - 2.0 * c)


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _lerp_angle(a0: float, a1: float, t: float) -> float:
    diff = ((a1 - a0 + math.pi) % (2.0 * math.pi)) - math.pi
    return a0 + diff * t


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


def _eval_polyline_3d(pts: list[list[float]], t: float) -> tuple[float, float, float, float]:
    if not pts:
        return 0.0, 0.0, 0.0, 0.0
    if len(pts) == 1:
        z0 = float(pts[0][2]) if len(pts[0]) >= 3 else 0.0
        return float(pts[0][0]), float(pts[0][1]), z0, 0.0
    segs: list[float] = []
    total = 0.0
    for i in range(len(pts) - 1):
        d = math.hypot(float(pts[i + 1][0]) - float(pts[i][0]), float(pts[i + 1][1]) - float(pts[i][1]))
        segs.append(d)
        total += d
    if total < 1e-4:
        z0 = float(pts[0][2]) if len(pts[0]) >= 3 else 0.0
        return float(pts[0][0]), float(pts[0][1]), z0, 0.0
    target = max(0.0, min(1.0, t)) * total
    acc = 0.0
    for idx, d in enumerate(segs):
        if acc + d >= target or idx == len(segs) - 1:
            lt = (target - acc) / d if d > 1e-4 else 0.0
            p0, p1 = pts[idx], pts[idx + 1]
            x = _lerp(float(p0[0]), float(p1[0]), lt)
            y = _lerp(float(p0[1]), float(p1[1]), lt)
            z0 = float(p0[2]) if len(p0) >= 3 else 0.0
            z1 = float(p1[2]) if len(p1) >= 3 else 0.0
            z = _lerp(z0, z1, lt)
            ang = math.atan2(float(p1[1]) - float(p0[1]), float(p1[0]) - float(p0[0]))
            return x, y, z, ang
        acc += d
    zf = float(pts[-1][2]) if len(pts[-1]) >= 3 else 0.0
    return float(pts[-1][0]), float(pts[-1][1]), zf, 0.0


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
    duration_s: float = 8.0,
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
    raw_ret = rc.get("returnPath") or []
    is_circuit = bool(rc.get("isCircuit")) or (mode == "piece-cycle" and len(raw_ret) >= 2)

    path_xy: list[list[float]] = []
    arc_xyz: list[list[float]] = []
    if mode == "piece-cycle":
        raw_path = rc.get("path") or [[0.0, 0.0, 0.0]]
        outbound_xy = [[round(float(p[0]), 3), round(float(p[1]), 3)] for p in raw_path]
        if is_circuit and len(raw_ret) >= 2:
            ret_xy = [[round(float(p[0]), 3), round(float(p[1]), 3)] for p in raw_ret]
            path_xy = outbound_xy + ret_xy[1:]
        else:
            path_xy = outbound_xy
        end_p = raw_path[-1]
        end_z = float(end_p[2]) if len(end_p) >= 3 else 0.0
        goal_xyz = (rc.get("goal") or {}).get("xyz") or [0.0, 0.0, 1.0]
        z_start = end_z + bot_h + piece_r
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
        climb_path = rc.get("path") or []
        if len(climb_path) >= 2:
            path_xy = [[round(float(p[0]), 3), round(float(p[1]), 3)] for p in climb_path]
        else:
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
            start_z = float(start_p[2]) if len(start_p) >= 3 else 0.0
            end_z = float(end_p[2]) if len(end_p) >= 3 else 0.0
            pk_xyz = (rc.get("pickup") or {}).get("xyz") or [float(start_p[0]), float(start_p[1]), piece_r]
            gl_xyz = (rc.get("goal") or {}).get("xyz") or [float(end_p[0]), float(end_p[1]), 1.0]
            z_end = float(gl_xyz[2])
            z_peak = float((rc.get("goal") or {}).get("arcZ") or max(end_z + bot_h + piece_r, z_end) + 0.45)

            if is_circuit:
                ret_path = raw_ret if len(raw_ret) >= 2 else list(reversed(raw_path))
                out_start_yaw = (
                    math.atan2(float(raw_path[1][1]) - float(start_p[1]), float(raw_path[1][0]) - float(start_p[0]))
                    if len(raw_path) >= 2
                    else 0.0
                )
                pk_dx, pk_dy = float(pk_xyz[0]) - float(start_p[0]), float(pk_xyz[1]) - float(start_p[1])
                pickup_yaw = math.atan2(pk_dy, pk_dx) if math.hypot(pk_dx, pk_dy) > 1e-3 else out_start_yaw
                gl_dx, gl_dy = float(gl_xyz[0]) - float(end_p[0]), float(gl_xyz[1]) - float(end_p[1])
                out_end_yaw = (
                    math.atan2(float(end_p[1]) - float(raw_path[-2][1]), float(end_p[0]) - float(raw_path[-2][0]))
                    if len(raw_path) >= 2
                    else out_start_yaw
                )
                goal_yaw = math.atan2(gl_dy, gl_dx) if math.hypot(gl_dx, gl_dy) > 1e-3 else out_end_yaw
                ret_end_yaw = (
                    math.atan2(float(ret_path[-1][1]) - float(ret_path[-2][1]), float(ret_path[-1][0]) - float(ret_path[-2][0]))
                    if len(ret_path) >= 2
                    else pickup_yaw
                )

                if u < 0.14:
                    step_idx = 0
                    t0 = _smoothstep(u / 0.14)
                    bx, by, bz = float(start_p[0]), float(start_p[1]), start_z
                    bang = _lerp_angle(pickup_yaw, out_start_yaw, t0)
                    piece_pos = [
                        _lerp(float(pk_xyz[0]), bx, t0),
                        _lerp(float(pk_xyz[1]), by, t0),
                        _lerp(float(pk_xyz[2]), bz + bot_h + piece_r, t0),
                    ]
                elif u < 0.48:
                    step_idx = 1
                    bx, by, bz, bang = _eval_polyline_3d(raw_path, _smoothstep((u - 0.14) / 0.34))
                    piece_pos = [bx, by, bz + bot_h + piece_r]
                elif u < 0.64:
                    step_idx = 2
                    t2 = _smoothstep((u - 0.48) / 0.16)
                    bx, by, bz = float(end_p[0]), float(end_p[1]), end_z
                    bang = _lerp_angle(out_end_yaw, goal_yaw, min(1.0, t2 * 3.0))
                    z_start = bz + bot_h + piece_r
                    z_arc = (1.0 - t2) ** 2 * z_start + 2.0 * (1.0 - t2) * t2 * z_peak + t2 * t2 * z_end
                    piece_pos = [
                        _lerp(bx, float(gl_xyz[0]), t2),
                        _lerp(by, float(gl_xyz[1]), t2),
                        z_arc,
                    ]
                elif u < 0.95:
                    step_idx = 3
                    bx, by, bz, bang = _eval_polyline_3d(ret_path, _smoothstep((u - 0.64) / 0.31))
                    piece_pos = [float(pk_xyz[0]), float(pk_xyz[1]), float(pk_xyz[2])]
                else:
                    step_idx = 3
                    t4 = _smoothstep((u - 0.95) / 0.05)
                    bx, by, bz = float(start_p[0]), float(start_p[1]), start_z
                    bang = pickup_yaw if i == n_frames - 1 else _lerp_angle(ret_end_yaw, pickup_yaw, t4)
                    piece_pos = [float(pk_xyz[0]), float(pk_xyz[1]), float(pk_xyz[2])]
            else:
                z_start = bot_h + piece_r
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
            climb_path = rc.get("path") or []
            s_p = (rc.get("start") or {}).get("xyz") or [0.0, 0.0, 0.0]
            d_p = (rc.get("dock") or {}).get("xyz") or [1.0, 0.0, 0.0]
            climb_z = float(rc.get("climbZ") or 0.0)
            dock_yaw = (
                math.atan2(float(climb_path[-1][1]) - float(climb_path[-2][1]), float(climb_path[-1][0]) - float(climb_path[-2][0]))
                if len(climb_path) >= 2
                else math.atan2(float(d_p[1]) - float(s_p[1]), float(d_p[0]) - float(s_p[0]))
            )
            if u < 0.45:
                step_idx = 0
                tc = _smoothstep(u / 0.45)
                if len(climb_path) >= 2:
                    bx, by, bz, bang = _eval_polyline_3d(climb_path, tc)
                else:
                    bx = _lerp(float(s_p[0]), float(d_p[0]), tc)
                    by = _lerp(float(s_p[1]), float(d_p[1]), tc)
                    bang = dock_yaw
            elif u < 0.58:
                step_idx = 1
                bx, by, bang = float(d_p[0]), float(d_p[1]), dock_yaw
            else:
                step_idx = 2
                tl = _smoothstep((u - 0.58) / 0.32)
                bx, by, bang = float(d_p[0]), float(d_p[1]), dock_yaw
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

        bang = ((bang + math.pi) % (2.0 * math.pi)) - math.pi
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
        trace_name = f"{run_id}.trace.json.gz"
        raw_trace = json.dumps(trace_doc, separators=(",", ":")).encode("utf-8")
        (out_dir / trace_name).write_bytes(gzip.compress(raw_trace, compresslevel=6, mtime=0))
        stale_raw = out_dir / f"{run_id}.trace.json"
        if stale_raw.is_file():
            stale_raw.unlink()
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
