"""Field-sketch extraction and zero-physics CP1 rough-cut circuit builder."""

from __future__ import annotations

import math
from typing import Any

from _kickoff_common import _si, _slug
from kickoff_motions_nav import (
    _FieldNavigator,
    _SKETCH_SKIP_TOKENS,
    _TRAVERSAL_RE,
    _finite_xy,
    _fmt_m_in,
    _is_non_traversal_fixture,
    _polyline_len_3d,
    _resolve_place_label,
    _term_text,
    _trace_id_slug,
    _trace_label,
    _traversal_overlaps,
)

def _finite_opt(val: Any) -> float | None:
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        f = float(val)
        return f if math.isfinite(f) else None
    return None


def _discover_supply_sources(answers_doc: dict[str, Any]) -> list[dict[str, Any]]:
    """Discover concrete repeatable/major piece supply sources from supply.supplies and non-robot routes."""
    supply = answers_doc.get("supply") or {}
    fed_slugs: set[str] = set()
    route_sources: list[dict[str, Any]] = []

    for r in supply.get("routes") or ():
        actor = _term_text(r.get("moved_by")).upper()
        if "ROBOT" in actor or "STAFF" in actor:
            continue
        from_lbl = _resolve_place_label(r.get("from"), "")
        to_lbl = _resolve_place_label(r.get("to"), "")
        r_pieces = [_slug(_term_text(p) or str(p), "piece") for p in (r.get("pieces") or ()) if _term_text(p) or isinstance(p, str)]
        if not r_pieces:
            r_pieces = ["*"]
        if to_lbl.upper() == "FIELD" and from_lbl and from_lbl.upper() not in ("FIELD", "ROBOT", "ALLIANCE"):
            fs = _slug(from_lbl, "")
            if fs:
                fed_slugs.add(fs)
                route_sources.append({"slug": fs, "label": from_lbl, "pieces": r_pieces, "maxCount": 0.0, "fed": True})
        elif to_lbl and to_lbl.upper() not in ("FIELD", "ROBOT", "ALLIANCE"):
            ts = _slug(to_lbl, "")
            if ts:
                fed_slugs.add(ts)

    by_slug: dict[str, dict[str, Any]] = {}
    for row in supply.get("supplies") or ():
        if row.get("preload") or row.get("total"):
            continue
        loc_lbl = _resolve_place_label(row.get("at"), "") or _resolve_place_label(row.get("where"), "") or _resolve_place_label(row.get("zone"), "")
        if not loc_lbl or loc_lbl.upper() in ("FIELD", "ROBOT", "ALLIANCE"):
            continue
        loc_slug = _slug(loc_lbl, "")
        if not loc_slug:
            continue
        cnt = float(_si(row.get("most")) or _si(row.get("least")) or 0.0)
        row_pieces = [_slug(_term_text(p) or str(p), "piece") for p in (row.get("pieces") or ()) if _term_text(p) or isinstance(p, str)]
        if not row_pieces:
            row_pieces = ["*"]
        existing = by_slug.get(loc_slug)
        if existing is None:
            by_slug[loc_slug] = {
                "slug": loc_slug,
                "label": loc_lbl,
                "pieces": list(dict.fromkeys(row_pieces)),
                "maxCount": cnt,
                "fed": loc_slug in fed_slugs,
            }
        else:
            existing["maxCount"] = max(existing["maxCount"], cnt)
            existing["fed"] = existing["fed"] or (loc_slug in fed_slugs)
            for p in row_pieces:
                if p not in existing["pieces"]:
                    existing["pieces"].append(p)

    for rs in route_sources:
        existing = by_slug.get(rs["slug"])
        if existing is None:
            by_slug[rs["slug"]] = rs
        else:
            existing["fed"] = True
            for p in rs["pieces"]:
                if p not in existing["pieces"]:
                    existing["pieces"].append(p)

    return list(by_slug.values())


def _select_sources_for_pieces(all_sources: list[dict[str, Any]], piece_ids: list[str]) -> list[dict[str, Any]]:
    pids = piece_ids or ["*"]
    matching = [s for s in all_sources if "*" in s["pieces"] or any(p in s["pieces"] for p in pids)]
    if not matching:
        return []
    largest = max((s["maxCount"] for s in matching), default=0.0)
    kept = [s for s in matching if s["fed"] or s["maxCount"] >= 12.0 or (largest > 0.0 and s["maxCount"] == largest)]
    return kept or matching[:1]


def _build_field_sketch_and_rough_cuts(
    *,
    answers_doc: dict[str, Any],
    field: Any,
    motions: list[dict[str, Any]],
    pieces: list[dict[str, Any]],
    pieces_by_id: dict[str, dict[str, Any]],
    field_things_by_slug: dict[str, dict[str, str]],
    robot_limits: dict[str, Any],
    field_len: float,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Build a lightweight 3D architectural field sketch, closed-loop circuits, and zero-physics roughCut keyframes."""
    nav = _FieldNavigator(field, field_len=field_len, field_things_by_slug=field_things_by_slug)
    bounds = dict(nav.bounds)
    structures: list[dict[str, Any]] = []
    # Index BLUE-preferred item locations by slug -> {xy, z0, z1, through, alliance}
    loc_index: dict[str, dict[str, Any]] = {}
    traversal_corridors: list[tuple[float, float]] = []

    if field is not None:
        for it in getattr(field, "items", ()):
            of_str = str(getattr(it, "of", ""))
            slug = _slug(of_str.replace("thing.", "").replace("zone.", ""), "")
            if not slug:
                continue
            al_raw = str(getattr(it, "alliance", ""))
            alliance = "blue" if "BLUE" in al_raw.upper() else ("red" if "RED" in al_raw.upper() else "neutral")
            pts: list[tuple[float, float]] = []
            z0, z1 = 0.0, 0.0
            it_pieces = getattr(it, "pieces", ()) or ()
            it_outline = getattr(it, "outline", ()) or ()
            it_at = getattr(it, "at", ()) or ()
            if it_pieces:
                z0s, z1s = [], []
                for pc in it_pieces:
                    for pt in getattr(pc, "plan", ()) or ():
                        if len(pt) >= 2 and math.isfinite(float(pt[0])) and math.isfinite(float(pt[1])):
                            pts.append((float(pt[0]), float(pt[1])))
                    b = getattr(pc, "band", None)
                    if b and len(b) >= 2:
                        if math.isfinite(float(b[0])):
                            z0s.append(float(b[0]))
                        if math.isfinite(float(b[1])):
                            z1s.append(float(b[1]))
                z0 = min(z0s) if z0s else 0.0
                z1 = max(z1s) if z1s else z0
            elif it_outline:
                zs = []
                for pt in it_outline:
                    if len(pt) >= 2 and math.isfinite(float(pt[0])) and math.isfinite(float(pt[1])):
                        pts.append((float(pt[0]), float(pt[1])))
                    if len(pt) >= 3 and pt[2] is not None and math.isfinite(float(pt[2])):
                        zs.append(float(pt[2]))
                z0 = min(zs) if zs else 0.0
                z1 = max(zs) if zs else z0
            elif it_at and len(it_at) >= 2 and math.isfinite(float(it_at[0])) and math.isfinite(float(it_at[1])):
                pts.append((float(it_at[0]), float(it_at[1])))
                z0 = z1 = float(it_at[2]) if len(it_at) >= 3 and math.isfinite(float(it_at[2])) else 0.0

            if not pts:
                continue

            cx = sum(p[0] for p in pts) / len(pts)
            cy = sum(p[1] for p in pts) / len(pts)
            thr_raw = getattr(it, "through", ()) or ()
            thr = [round(float(v), 3) for v in thr_raw[:3]] if len(thr_raw) >= 3 and all(math.isfinite(float(v)) for v in thr_raw[:3]) else []

            # Prefer BLUE copy 1, then neutral copy 1
            copy_n = int(getattr(it, "copy", 1) or 1)
            rank = (0 if alliance == "blue" else (1 if alliance == "neutral" else 2), copy_n)
            prev = loc_index.get(slug)
            if prev is None or rank < prev["_rank"]:
                loc_index[slug] = {"xy": [round(cx, 2), round(cy, 2)], "z0": round(z0, 2), "z1": round(z1, 2), "through": thr, "alliance": alliance, "_rank": rank}
            if alliance != "red" and _TRAVERSAL_RE.search(slug):
                traversal_corridors.append((cx, cy))

            # Add structural 3D prisms for the field diagram
            if of_str.startswith("thing.") and it_pieces and not any(tok in slug for tok in _SKETCH_SKIP_TOKENS) and len(structures) < 72:
                best_pc = max(it_pieces, key=lambda pc: len(getattr(pc, "plan", ()) or ()))
                poly = _finite_xy(list(getattr(best_pc, "plan", ()) or ()))
                b = getattr(best_pc, "band", (0.0, 0.2))
                bz0 = round(float(b[0]), 2) if len(b) >= 1 and math.isfinite(float(b[0])) else 0.0
                bz1 = round(float(b[1]), 2) if len(b) >= 2 and math.isfinite(float(b[1])) else round(bz0 + 0.25, 2)
                if len(poly) >= 3 and bz1 > bz0 + 0.01:
                    structures.append({
                        "of": slug,
                        "label": slug.replace("-", " ").upper(),
                        "alliance": alliance,
                        "z0": bz0,
                        "z1": min(bz1, 2.6),
                        "plan": poly,
                    })

    def _find_loc(slug: str, prefer_opening: bool = False) -> dict[str, Any] | None:
        if not slug:
            return None
        cands = [f"{slug}-opening", f"{slug}-pocket", f"{slug}-center", f"{slug}-tape-plane", slug] if prefer_opening else [slug, f"{slug}-opening", f"{slug}-center"]
        for c in cands:
            if c in loc_index:
                return loc_index[c]
        for k, v in loc_index.items():
            if slug in k or k in slug:
                return v
        return None

    def _clamp_xy(x: float, y: float, margin: float = 0.72) -> list[float]:
        return [
            round(max(bounds["xMin"] + margin, min(bounds["xMax"] - margin, x)), 2),
            round(max(bounds["yMin"] + margin, min(bounds["yMax"] - margin, y)), 2),
        ]

    p0 = pieces[0] if pieces else {"term": "PIECE", "shape": "BALL", "narrowMm": 150.0}
    piece_r = round(max(0.06, min(0.16, float(p0.get("narrowMm") or 150.0) / 2000.0)), 3)
    piece_meta = {"term": str(p0.get("term") or "PIECE"), "shape": str(p0.get("shape") or "BALL"), "radiusM": piece_r}
    in_play_h = float(robot_limits.get("inPlayHeightM") or robot_limits.get("startHeightM") or 0.76)

    # Preserve 100% backward compatibility when field is None (or has no 2D spatial geometry)
    if not nav.has_geometry:
        default_pickup_xy = [0.0, 0.0]
        for m in motions:
            kind = m.get("kind")
            tkey = str(m.get("targetKey") or "")
            if kind in ("scoring", "feed_route"):
                gx, gy, gz = round(bounds["xMax"] * 0.55, 2), 0.0, 1.35
                px, py = default_pickup_xy
                if math.hypot(px - gx, py - gy) < 1.8:
                    px, py = _clamp_xy(0.0, -1.6 if gy >= 0 else 1.6)
                standoff_d = 1.65 if gz > 0.6 else 1.25
                dx, dy = px - gx, py - gy
                dist = math.hypot(dx, dy) or 1.0
                sx, sy = _clamp_xy(gx + (dx / dist) * standoff_d, gy + (dy / dist) * standoff_d)
                m["roughCut"] = {
                    "mode": "piece-cycle",
                    "botBoxM": [0.74, 0.74, 0.50],
                    "piece": piece_meta,
                    "pickup": {"label": str(m.get("fromLocation") or "Pickup"), "xyz": [px, py, piece_r]},
                    "path": [[px, py, 0.0], [sx, sy, 0.0]],
                    "goal": {"label": str(m.get("toLocation") or tkey.upper()), "xyz": [gx, gy, gz], "arcZ": round(max(gz, 0.5) + (0.48 if gz > 0.6 else 0.22), 2)},
                    "steps": [
                        f"1. Piece at pickup ({m.get('fromLocation') or 'Pickup'})",
                        "2. Piece moves onto rough robot",
                        f"3. Rough robot moves to {m.get('toLocation') or tkey.upper()}",
                        f"4. Piece moves into {m.get('toLocation') or tkey.upper()}",
                    ],
                }
            elif kind == "endgame":
                title_low = str(m.get("title") or "").lower()
                cx, cy, cz = round(bounds["xMax"] * 0.78, 2), 0.3, (0.0 if ("park" in title_low or "leave" in title_low) else 0.9)
                ax, ay = _clamp_xy(cx - 2.0 if cx > 0 else cx + 2.0, cy)
                m["roughCut"] = {
                    "mode": "climb",
                    "botBoxM": [0.74, 0.74, 0.52],
                    "start": {"label": "Field play", "xyz": [ax, ay, 0.0]},
                    "dock": {"label": str(m.get("toLocation") or m.get("title")), "xyz": [cx, cy, 0.0]},
                    "climbZ": cz,
                    "steps": [
                        "1. Rough robot leaves field play",
                        f"2. Aligns at {m.get('toLocation') or tkey.upper()}",
                        f"3. Lifts to {cz:.2f} m ({m.get('title')})" if cz > 0.05 else f"3. Completes {m.get('title')}",
                    ],
                }
            elif kind == "traversal":
                tx, ty, ramp_z = round(bounds["xMax"] * 0.44, 2), 2.2, 0.16
                clr = _finite_opt(m.get("clearanceHeightM"))
                bot_h = round(max(0.32, min(0.48, float(clr) - 0.07)), 2) if clr is not None else round(max(0.55, min(0.74, in_play_h - 0.02)), 2)
                s_xy = _clamp_xy(tx + 2.0, ty)
                e_xy = _clamp_xy(tx - 2.0, ty)
                m["roughCut"] = {
                    "mode": "traversal",
                    "botBoxM": [0.74, 0.74, bot_h],
                    "start": {"label": "Alliance side", "xyz": [s_xy[0], s_xy[1], 0.0]},
                    "crossing": {"label": str(m.get("toLocation") or tkey.upper()), "xyz": [round(tx, 2), round(ty, 2), ramp_z], "ceilingZ": clr},
                    "end": {"label": "Midfield side", "xyz": [e_xy[0], e_xy[1], 0.0]},
                    "steps": [
                        "1. Approach route from Alliance side",
                        f"2. Pass under {clr} m ceiling ({bot_h} m low box)" if clr is not None else f"2. Drive over barrier ({bot_h} m full-height box)",
                        "3. Reach midfield pickup area",
                    ],
                }
        return {"bounds": bounds, "structures": structures}, motions

    # --- Spatial 2D+Z Closed-Loop Circuit Decomposition ---
    all_supply_sources = _discover_supply_sources(answers_doc)
    tall_bot_h = round(max(0.55, min(0.72, in_play_h - 0.02)), 2)
    min_corridor_ceiling = _finite_opt(nav.min_corridor_ceiling(answers_doc))
    if min_corridor_ceiling is None:
        min_corridor_ceiling = 0.56
    low_bot_h = round(max(0.34, min_corridor_ceiling - 0.08), 2)

    used_ids: set[str] = set()

    def _fresh_id(base: str) -> str:
        cid = _slug(base, "motion")
        if cid not in used_ids:
            used_ids.add(cid)
            return cid
        k = 2
        while f"{cid}-{k}" in used_ids:
            k += 1
        out_id = f"{cid}-{k}"
        used_ids.add(out_id)
        return out_id

    def _piece_meta_for(m_pieces: list[str]) -> dict[str, Any]:
        if m_pieces and m_pieces[0] in pieces_by_id:
            pm = pieces_by_id[m_pieces[0]]
            pr = round(max(0.06, min(0.16, float(pm.get("narrowMm") or 150.0) / 2000.0)), 3)
            return {"term": str(pm.get("term") or m_pieces[0].upper()), "shape": str(pm.get("shape") or "BALL"), "radiusM": pr}
        return dict(piece_meta)

    def _resolve_neutral_midfield_source(m_pieces: list[str]) -> dict[str, Any]:
        cands = _select_sources_for_pieces(all_supply_sources, m_pieces)
        best_mid = None
        for src in cands:
            loc = _find_loc(src["slug"])
            if loc and (loc["alliance"] == "neutral" or abs(loc["xy"][0]) < 2.6):
                if best_mid is None or src["maxCount"] > best_mid[0]["maxCount"]:
                    best_mid = (src, loc)
        if best_mid is not None:
            return {"slug": best_mid[0]["slug"], "label": best_mid[0]["label"], "xy": list(best_mid[1]["xy"]), "z": piece_r}
        for k in ("neutral-zone-staging", "midfield-staging", "neutral-zone"):
            loc = _find_loc(k)
            if loc:
                return {"slug": k, "label": k.replace("-", " ").title(), "xy": list(loc["xy"]), "z": piece_r}
        return {"slug": "midfield", "label": "Midfield", "xy": [0.0, 0.0], "z": piece_r}

    def _make_circuit_motion(
        base_m: dict[str, Any],
        *,
        src_slug: str,
        src_disp: str,
        src_xyz: list[float],
        target_disp: str,
        goal_xyz: list[float],
        outbound_xyz: list[list[float]],
        return_xyz: list[list[float]],
        bot_h: float,
        regime_tag: str,
        regime_disp: str | None,
        clearance_h: float | None,
        pm: dict[str, Any],
    ) -> dict[str, Any]:
        dist_m = round(_polyline_len_3d(outbound_xyz) + _polyline_len_3d(return_xyz), 1)
        lo_s = max(1.8, round(dist_m / 4.2 + 0.9, 1))
        hi_s = max(lo_s + 1.5, round(dist_m / 2.5 + 2.2, 1))
        is_feed = base_m.get("kind") == "feed_route"
        base_title = str(base_m.get("title") or base_m["id"])

        clr_opt = _finite_opt(clearance_h)
        if regime_tag == "low":
            mid_seg = f"Under {regime_disp}"
            cid = _fresh_id(f"{base_m['id']}-{src_slug}-under-{_slug(regime_disp or 'corridor')}")
            title = f"{base_title} ({src_disp} <-> {mid_seg})" if not is_feed else f"Robot banking: {src_disp} <-> {mid_seg} <-> {target_disp}"
            from_loc = src_disp
            to_loc = f"{mid_seg} <-> {target_disp}"
            clr_txt = f" ({clr_opt:.2f} m ceiling clearance)" if clr_opt is not None else ""
            plain = (
                f"Closed-loop low-profile circuit: collect {pm['term']} at {src_disp}, drive flat under {regime_disp}"
                f"{clr_txt}, deliver into {target_disp}, and loop back ({dist_m:.1f} m round trip)."
            )
            dq_clr = f"{clr_opt:.2f} m " if clr_opt is not None else ""
            dq = (
                f"Does staying under the {dq_clr}{regime_disp} ceiling for a {dist_m:.1f} m flat loop "
                "outscore a taller robot that must cross a ramp or carry more pieces?"
            )
        elif regime_tag == "ramp":
            mid_seg = f"Over {regime_disp}"
            cid = _fresh_id(f"{base_m['id']}-{src_slug}-over-{_slug(regime_disp or 'ramp')}")
            title = f"{base_title} ({src_disp} <-> {mid_seg})" if not is_feed else f"Robot banking: {src_disp} <-> {mid_seg} <-> {target_disp}"
            from_loc = src_disp
            to_loc = f"{mid_seg} <-> {target_disp}"
            plain = (
                f"Closed-loop full-height circuit: collect {pm['term']} at {src_disp}, drive over {regime_disp} "
                f"(full {_fmt_m_in(in_play_h)} height allowed), deliver into {target_disp}, and return over the ramp ({dist_m:.1f} m round trip)."
            )
            dq = (
                f"Does full-height hopper/launcher volume over {regime_disp} ({dist_m:.1f} m loop) "
                "beat a faster low-ceiling corridor robot?"
            )
        else:
            cid = _fresh_id(f"{base_m['id']}-{src_slug}")
            title = f"{base_title} ({src_disp} <-> {target_disp})" if not is_feed else f"Robot banking: {src_disp} <-> {target_disp}"
            from_loc = src_disp
            to_loc = target_disp
            plain = (
                f"Closed-loop open-floor circuit: collect {pm['term']} at {src_disp}, drive unobstructed to {target_disp}, "
                f"deliver, and return to {src_disp} ({dist_m:.1f} m round trip)."
            )
            dq = (
                f"On this unobstructed {dist_m:.1f} m {src_disp} <-> {target_disp} loop, "
                "where do intake cadence, onboard capacity, and scoring speed hit diminishing returns?"
            )

        gz = float(goal_xyz[2])
        out_m = dict(base_m)
        out_m.update({
            "id": cid,
            "title": title,
            "isCircuit": True,
            "circuitDistanceM": dist_m,
            "clearanceHeightM": round(clr_opt, 3) if clr_opt is not None else None,
            "estCycleRangeS": [lo_s, hi_s],
            "fromLocation": from_loc,
            "toLocation": to_loc,
            "plainDescription": plain,
            "designQuestion": dq,
            "roughCut": {
                "mode": "piece-cycle",
                "isCircuit": True,
                "botBoxM": [0.74, 0.74, bot_h],
                "piece": pm,
                "pickup": {"label": src_disp, "xyz": [round(float(src_xyz[0]), 3), round(float(src_xyz[1]), 3), round(float(src_xyz[2]), 3)]},
                "path": outbound_xyz,
                "returnPath": return_xyz,
                "goal": {
                    "label": target_disp,
                    "xyz": [round(float(goal_xyz[0]), 3), round(float(goal_xyz[1]), 3), round(gz, 3)],
                    "arcZ": round(max(gz, bot_h + pm["radiusM"]) + (0.48 if gz > 0.6 else 0.22), 2),
                },
                "steps": [
                    f"1. Acquire {pm['term']} at {src_disp}",
                    f"2. Drive to {target_disp}" + (f" ({mid_seg})" if regime_tag in ("low", "ramp") else ""),
                    f"3. Deliver into {target_disp}",
                    f"4. Return to {src_disp} (closed loop)",
                ],
            },
        })
        return out_m

    exercised_traversals: set[str] = set()
    expanded_motions: list[dict[str, Any]] = []

    for m in motions:
        kind = m.get("kind")
        tkey = str(m.get("targetKey") or "")
        if kind in ("scoring", "feed_route"):
            pm = _piece_meta_for(list(m.get("pieces") or ()))
            pr = pm["radiusM"]
            gloc = _find_loc(tkey, prefer_opening=True)
            if gloc:
                gx, gy = float(gloc["xy"][0]), float(gloc["xy"][1])
                gz = max(pr, round((gloc["z0"] + gloc["z1"]) / 2.0, 2))
                thr = gloc.get("through") or []
            else:
                gx, gy, gz, thr = round(bounds["xMax"] * 0.55, 2), 0.0, 1.35, []
            target_disp = str(m.get("toLocation") or tkey.upper())

            # Determine supply sources for this motion
            src_entries: list[dict[str, Any]] = []
            if kind == "feed_route":
                from_raw = str(m.get("fromLocation") or "FIELD")
                if from_raw.upper() == "FIELD":
                    src_entries.append(_resolve_neutral_midfield_source(list(m.get("pieces") or ())))
                else:
                    floc = _find_loc(_slug(from_raw, ""))
                    if floc:
                        src_entries.append({"slug": _slug(from_raw, "source"), "label": from_raw, "xy": list(floc["xy"]), "z": pr})
                    else:
                        src_entries.append(_resolve_neutral_midfield_source(list(m.get("pieces") or ())))
            else:
                chosen_srcs = _select_sources_for_pieces(all_supply_sources, list(m.get("pieces") or ()))
                for src in chosen_srcs:
                    sloc = _find_loc(src["slug"])
                    if sloc:
                        src_entries.append({"slug": src["slug"], "label": src["label"], "xy": list(sloc["xy"]), "z": max(pr, sloc["z0"])})
                if not src_entries:
                    src_entries.append(_resolve_neutral_midfield_source(list(m.get("pieces") or ())))

            az = _find_loc("alliance-zone")
            min_goal_d = 1.35 if gz > 0.6 else 0.75
            if len(thr) >= 2 and math.hypot(thr[0], thr[1]) > 0.35:
                pref1 = (gx - thr[0] * min_goal_d, gy - thr[1] * min_goal_d)
                pref2 = (gx + thr[0] * min_goal_d, gy + thr[1] * min_goal_d)
                goal_pref = pref1 if nav.is_inside_playable(pref1[0], pref1[1], 0.45) else pref2
            elif az and math.hypot(az["xy"][0] - gx, az["xy"][1] - gy) > 1.2:
                goal_pref = (float(az["xy"][0]), float(az["xy"][1]))
            else:
                goal_pref = (float(src_entries[0]["xy"][0]), float(src_entries[0]["xy"][1]))

            goal_bot_xy = nav.snap_free(
                gx, gy, min_d=min_goal_d, max_d=2.4, prefer_xy=goal_pref, bot_h=tall_bot_h, allow_ramps=False,
            )

            for src in src_entries:
                sx_raw, sy_raw = float(src["xy"][0]), float(src["xy"][1])
                src_min_d = 0.0 if nav.is_free(sx_raw, sy_raw, bot_h=tall_bot_h, allow_ramps=False, clearance_r=0.43) else 0.65
                pickup_bot_xy = nav.snap_free(
                    sx_raw, sy_raw, min_d=src_min_d, max_d=2.2, prefer_xy=(goal_bot_xy[0], goal_bot_xy[1]), bot_h=tall_bot_h, allow_ramps=False,
                )
                src_xyz = [sx_raw, sy_raw, float(src.get("z") or pr)]

                tall_flat = nav.route(pickup_bot_xy, goal_bot_xy, bot_h=tall_bot_h, allow_ramps=False)
                if tall_flat:
                    ret_flat = (
                        nav.route(goal_bot_xy, pickup_bot_xy, bot_h=tall_bot_h, allow_ramps=False, lateral_bias_y=0.35)
                        or nav.route(goal_bot_xy, pickup_bot_xy, bot_h=tall_bot_h, allow_ramps=False, lateral_bias_y=-0.35)
                        or list(reversed(tall_flat))
                    )
                    expanded_motions.append(_make_circuit_motion(
                        m,
                        src_slug=src["slug"],
                        src_disp=src["label"],
                        src_xyz=src_xyz,
                        target_disp=target_disp,
                        goal_xyz=[gx, gy, gz],
                        outbound_xyz=tall_flat,
                        return_xyz=ret_flat,
                        bot_h=tall_bot_h,
                        regime_tag="open",
                        regime_disp=None,
                        clearance_h=m.get("clearanceHeightM"),
                        pm=pm,
                    ))
                else:
                    emitted_split = False
                    low_flat = nav.route(pickup_bot_xy, goal_bot_xy, bot_h=low_bot_h, allow_ramps=False)
                    if low_flat:
                        corridors = nav.corridors_under(low_flat, low_bot_h)
                        if corridors:
                            raw_corr_clr, corr_slug, corr_disp = corridors[0]
                            corr_clr = _finite_opt(raw_corr_clr)
                            exercised_traversals.add(corr_slug)
                        else:
                            corr_clr, corr_slug, corr_disp = min_corridor_ceiling, "under-corridor", "Low Corridor"
                        ret_low = (
                            nav.route(goal_bot_xy, pickup_bot_xy, bot_h=low_bot_h, allow_ramps=False, lateral_bias_y=0.35)
                            or nav.route(goal_bot_xy, pickup_bot_xy, bot_h=low_bot_h, allow_ramps=False, lateral_bias_y=-0.35)
                            or list(reversed(low_flat))
                        )
                        expanded_motions.append(_make_circuit_motion(
                            m,
                            src_slug=src["slug"],
                            src_disp=src["label"],
                            src_xyz=src_xyz,
                            target_disp=target_disp,
                            goal_xyz=[gx, gy, gz],
                            outbound_xyz=low_flat,
                            return_xyz=ret_low,
                            bot_h=low_bot_h,
                            regime_tag="low",
                            regime_disp=corr_disp,
                            clearance_h=corr_clr,
                            pm=pm,
                        ))
                        emitted_split = True

                    tall_ramp = nav.route(pickup_bot_xy, goal_bot_xy, bot_h=tall_bot_h, allow_ramps=True)
                    if tall_ramp:
                        crossed = nav.ramps_crossed(tall_ramp)
                        if crossed:
                            ramp_slug, ramp_disp = crossed[0]
                            exercised_traversals.add(ramp_slug)
                        else:
                            ramp_slug, ramp_disp = "ramp", "Barrier Ramp"
                        ret_ramp = (
                            nav.route(goal_bot_xy, pickup_bot_xy, bot_h=tall_bot_h, allow_ramps=True, lateral_bias_y=-0.35)
                            or nav.route(goal_bot_xy, pickup_bot_xy, bot_h=tall_bot_h, allow_ramps=True, lateral_bias_y=0.35)
                            or list(reversed(tall_ramp))
                        )
                        expanded_motions.append(_make_circuit_motion(
                            m,
                            src_slug=src["slug"],
                            src_disp=src["label"],
                            src_xyz=src_xyz,
                            target_disp=target_disp,
                            goal_xyz=[gx, gy, gz],
                            outbound_xyz=tall_ramp,
                            return_xyz=ret_ramp,
                            bot_h=tall_bot_h,
                            regime_tag="ramp",
                            regime_disp=ramp_disp,
                            clearance_h=None,
                            pm=pm,
                        ))
                        emitted_split = True

                    if not emitted_split:
                        direct_out = [[pickup_bot_xy[0], pickup_bot_xy[1], 0.0], [goal_bot_xy[0], goal_bot_xy[1], 0.0]]
                        direct_ret = [[goal_bot_xy[0], goal_bot_xy[1], 0.0], [pickup_bot_xy[0], pickup_bot_xy[1], 0.0]]
                        expanded_motions.append(_make_circuit_motion(
                            m,
                            src_slug=src["slug"],
                            src_disp=src["label"],
                            src_xyz=src_xyz,
                            target_disp=target_disp,
                            goal_xyz=[gx, gy, gz],
                            outbound_xyz=direct_out,
                            return_xyz=direct_ret,
                            bot_h=tall_bot_h,
                            regime_tag="open",
                            regime_disp=None,
                            clearance_h=m.get("clearanceHeightM"),
                            pm=pm,
                        ))
        elif kind == "endgame":
            m = dict(m)
            m["id"] = _fresh_id(m["id"])
            title_low = str(m.get("title") or "").lower()
            if "level 1" in title_low or "low" in title_low or "shallow" in title_low:
                cloc = _find_loc("rung-low", prefer_opening=True) or _find_loc("cage") or _find_loc(tkey)
            elif "level 2" in title_low or "mid" in title_low:
                cloc = _find_loc("rung-mid", prefer_opening=True) or _find_loc(tkey)
            elif "level 3" in title_low or "high" in title_low or "deep" in title_low:
                cloc = _find_loc("rung-high", prefer_opening=True) or _find_loc("cage") or _find_loc(tkey)
            else:
                cloc = _find_loc(tkey, prefer_opening=True)
            if cloc:
                cx_raw, cy_raw = float(cloc["xy"][0]), float(cloc["xy"][1])
                cz = round(max(0.0, (cloc["z0"] + cloc["z1"]) / 2.0), 2)
            else:
                cx_raw, cy_raw, cz = round(bounds["xMax"] * 0.78, 2), 0.3, 0.9
            if "park" in title_low or "leave" in title_low:
                cz = 0.0
            approach_ref = (cx_raw - 2.0 if cx_raw > 0 else cx_raw + 2.0, cy_raw)
            dock_xy = nav.snap_free(cx_raw, cy_raw, min_d=0.46, max_d=1.35, prefer_xy=approach_ref, bot_h=0.52, allow_ramps=False)
            start_xy = nav.snap_free(approach_ref[0], approach_ref[1], min_d=0.0, max_d=2.2, prefer_xy=(dock_xy[0], dock_xy[1]), bot_h=0.52, allow_ramps=False)
            climb_path = nav.route(start_xy, dock_xy, bot_h=0.52, allow_ramps=False) or [
                [start_xy[0], start_xy[1], 0.0],
                [dock_xy[0], dock_xy[1], 0.0],
            ]
            m["roughCut"] = {
                "mode": "climb",
                "botBoxM": [0.74, 0.74, 0.52],
                "start": {"label": "Field play", "xyz": [start_xy[0], start_xy[1], 0.0]},
                "dock": {"label": str(m.get("toLocation") or m.get("title")), "xyz": [dock_xy[0], dock_xy[1], 0.0]},
                "path": climb_path,
                "climbZ": cz,
                "steps": [
                    "1. Rough robot leaves field play",
                    f"2. Aligns at {m.get('toLocation') or tkey.upper()}",
                    f"3. Lifts to {cz:.2f} m ({m.get('title')})" if cz > 0.05 else f"3. Completes {m.get('title')}",
                ],
            }
            expanded_motions.append(m)
        elif kind == "traversal":
            # Keep standalone traversal card only if not already exercised by any generated circuit
            if _traversal_overlaps(tkey, exercised_traversals):
                continue
            m = dict(m)
            m["id"] = _fresh_id(m["id"])
            tloc = _find_loc(tkey)
            if tloc:
                tx, ty = float(tloc["xy"][0]), float(tloc["xy"][1])
                ramp_z = round(max(0.0, tloc["z1"]), 2) if m.get("clearanceHeightM") is None else 0.0
            else:
                tx, ty, ramp_z = round(bounds["xMax"] * 0.44, 2), 2.2, 0.16
            clr = _finite_opt(m.get("clearanceHeightM"))
            bot_h = round(max(0.32, min(0.48, float(clr) - 0.07)), 2) if clr is not None else tall_bot_h
            s_xy = nav.snap_free(tx + 2.0, ty, min_d=0.0, max_d=2.0, prefer_xy=(tx, ty), bot_h=bot_h, allow_ramps=(clr is None))
            e_xy = nav.snap_free(tx - 2.0, ty, min_d=0.0, max_d=2.0, prefer_xy=(tx, ty), bot_h=bot_h, allow_ramps=(clr is None))
            m["roughCut"] = {
                "mode": "traversal",
                "botBoxM": [0.74, 0.74, bot_h],
                "start": {"label": "Alliance side", "xyz": [s_xy[0], s_xy[1], 0.0]},
                "crossing": {"label": str(m.get("toLocation") or tkey.upper()), "xyz": [round(tx, 2), round(ty, 2), ramp_z], "ceilingZ": clr},
                "end": {"label": "Midfield side", "xyz": [e_xy[0], e_xy[1], 0.0]},
                "steps": [
                    "1. Approach route from Alliance side",
                    f"2. Pass under {clr} m ceiling ({bot_h} m low box)" if clr is not None else f"2. Drive over barrier ({bot_h} m full-height box)",
                    "3. Reach midfield pickup area",
                ],
            }
            expanded_motions.append(m)
        else:
            m = dict(m)
            m["id"] = _fresh_id(m["id"])
            expanded_motions.append(m)

    return {"bounds": bounds, "structures": structures}, expanded_motions
