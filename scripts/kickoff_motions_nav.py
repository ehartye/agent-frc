"""Pure-geometry field navigation adapter for Kickoff CP1 rough-cuts.

Routes polygon tests, distances, 3D polyline lengths, and 2D obstacle/path routing
through ``frc_design_kernel.geometry`` (stdlib-only, phase-free, physics-free).
"""

from __future__ import annotations

import math
import re
from typing import Any

from _kickoff_common import _si, _slug

_TRAVERSAL_RE = re.compile(
    r"(?:^|[\s_-])(arch|trench|tunnel|under|ramp|bump|ridge|bridge|passage|choke)(?:$|[\s_-])",
    re.IGNORECASE,
)
_NON_TRAVERSAL_KINDS = {"MARKING", "SENSING_TARGET", "GROUPING", "FIELD"}
_NON_TRAVERSAL_TOKENS = (
    "bumper", "driver-station", "guardrail", "apriltag", "tape", "e-stop", "a-stop",
    "sensor", "outlet", "ethernet", "sponsor", "starting-line", "perimeter",
    "media-area", "queue-area", "technician-area", "outside-field", "carpet",
    "arena-control", "gate", "window", "shelf", "wall", "net", "divider", "door",
)
_RAMP_EXCLUDE_TOKENS = ("wall", "guardrail", "corral", "subwoofer")
_SKETCH_SKIP_TOKENS = (
    "apriltag", "tape", "driver-station", "outlet", "ethernet", "e-stop", "a-stop",
    "sensor", "emitter", "reflector", "carpet", "outside-field", "bumper-zone",
    "above-", "arena-control", "guardrail", "gate", "field-space", "starting-line",
    "center-line", "divider", "window", "shelf", "sponsor", "media-area", "queue-area",
    "technician-area", "perimeter", "net",
)


def _fmt_m_in(m: float) -> str:
    return f"{m:.2f} m ({m * 39.3701:.1f} in)"


def _traversal_overlaps(slug: str, seen: set[str]) -> bool:
    if slug in seen:
        return True
    toks = {t for t in slug.split("-") if len(t) >= 4 and t not in ("under", "over", "zone", "area", "field", "ramp")}
    for prev in seen:
        if prev == slug or prev in slug or slug in prev:
            return True
        prev_toks = {t for t in prev.split("-") if len(t) >= 4 and t not in ("under", "over", "zone", "area", "field", "ramp")}
        if toks and (toks & prev_toks):
            return True
    return False


def _resolve_place_label(place: Any, fallback: str = "") -> str:
    direct = _term_text(place)
    if direct:
        return direct
    if isinstance(place, dict):
        for parent in place.get("part_of") or ():
            p_txt = _resolve_place_label(parent, "")
            if p_txt:
                return p_txt
        lbl = _trace_label(place)
        if lbl:
            return lbl
        tid = _trace_id_slug(place)
        if tid:
            return tid
    return fallback


def _term_text(obj: Any) -> str:
    if obj is None:
        return ""
    if isinstance(obj, str):
        return obj.strip()
    if isinstance(obj, dict):
        if "not_stated" in obj or "not_applicable" in obj:
            return ""
        if "term" in obj:
            return _term_text(obj.get("term"))
    return ""


def _trace_label(obj: Any) -> str:
    if not isinstance(obj, dict):
        return ""
    trace = obj.get("trace") or {}
    for lbl in trace.get("labels") or ():
        s = _term_text(lbl)
        if s:
            return s
    return ""


def _trace_id_slug(obj: Any) -> str:
    if not isinstance(obj, dict):
        return ""
    trace = obj.get("trace") or {}
    for row in trace.get("rows") or ():
        s = str(row or "").strip()
        if not s:
            continue
        s = re.sub(r"^(zone|thing|route|award|ach|dim|limit)\.", "", s, flags=re.IGNORECASE)
        slug = _slug(s, "")
        if slug:
            return slug
    return ""


def _is_non_traversal_fixture(text: str, kind: str = "") -> bool:
    if str(kind or "").upper() in _NON_TRAVERSAL_KINDS:
        return True
    low = str(text or "").lower().replace(" ", "-")
    return any(tok in low for tok in _NON_TRAVERSAL_TOKENS)


def _finite_xy(pts: list[tuple[float, float]]) -> list[list[float]]:
    out: list[list[float]] = []
    for p in pts:
        if len(p) >= 2 and math.isfinite(float(p[0])) and math.isfinite(float(p[1])):
            out.append([round(float(p[0]), 2), round(float(p[1]), 2)])
    return out


def _point_in_poly(x: float, y: float, poly: list[tuple[float, float]]) -> bool:
    from frc_design_kernel.geometry import point_in_polygon

    return point_in_polygon((x, y), poly)


def _dist_to_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    from frc_design_kernel.geometry import distance_to_segment

    return distance_to_segment(px, py, ax, ay, bx, by)


def _dist_to_poly(x: float, y: float, poly: list[tuple[float, float]]) -> float:
    from frc_design_kernel.geometry import distance_to_polygon

    return distance_to_polygon(x, y, poly)


def _poly_aabb(poly: list[tuple[float, float]]) -> tuple[float, float, float, float]:
    from frc_design_kernel.geometry import polygon_aabb

    return polygon_aabb(poly)


def _polyline_len_3d(pts: list[list[float]]) -> float:
    from frc_design_kernel.geometry import polyline_length_3d

    return polyline_length_3d(pts)


class _FieldNavigator:
    """Thin adapter over ``frc_design_kernel.geometry.ObstacleMap2D`` (phase-free, physics-free)."""

    def __init__(
        self,
        field: Any,
        *,
        field_len: float = 16.5,
        field_things_by_slug: dict[str, dict[str, str]] | None = None,
    ) -> None:
        from frc_design_kernel.geometry import obstacle_map_from_field
        self.field_things_by_slug = field_things_by_slug or {}
        labels = {
            k: str(v.get("term") or "")
            for k, v in self.field_things_by_slug.items()
            if isinstance(v, dict) and v.get("term")
        }
        ramp_tags: set[str] = set()
        if field is not None:
            for it in getattr(field, "items", ()):
                of_str = str(getattr(it, "of", ""))
                if not of_str.startswith("thing."):
                    continue
                slug = _slug(of_str.replace("thing.", "").replace("zone.", ""), "")
                if slug and _TRAVERSAL_RE.search(slug) and not any(tok in slug for tok in _RAMP_EXCLUDE_TOKENS):
                    ramp_tags.add(slug)
        self._map = obstacle_map_from_field(
            field,
            field_len_m=field_len,
            default_half_y_m=4.03,
            step_m=0.20,
            min_obstacle_height_m=0.065,
            ramp_max_height_m=0.22,
            ramp_tags=sorted(ramp_tags),
            excluded_ramp_tokens=_RAMP_EXCLUDE_TOKENS,
            labels_by_tag=labels,
        )
        self.half_x = round(max(4.0, field_len / 2.0), 2)
        self.step = self._map.step_m
        self.has_geometry = self._map.has_geometry
        self.playable_polys = self._map.playable_polys
        self.x_min = self._map.x_min
        self.x_max = self._map.x_max
        self.y_min = self._map.y_min
        self.y_max = self._map.y_max
        self.bounds = dict(self._map.bounds)
        self.ramps = [(r.aabb, list(r.poly), r.z_max_m, r.tag, r.label or r.tag) for r in self._map.ramps]
        self.solids = [(o.aabb, list(o.poly), o.z_min_m, o.z_max_m, o.tag) for o in self._map.obstacles]

    def is_inside_playable(self, x: float, y: float, margin: float = 0.0) -> bool:
        return self._map.is_inside_playable(x, y, margin=margin)

    def is_free(
        self,
        x: float,
        y: float,
        bot_h: float = 0.50,
        allow_ramps: bool = False,
        clearance_r: float = 0.43,
    ) -> bool:
        return self._map.is_free(x, y, clearance_r=clearance_r, max_height_m=bot_h, allow_ramps=allow_ramps)

    def ramp_z_at(self, x: float, y: float) -> float:
        return self._map.elevation_at(x, y, taper_m=0.16)

    def ramps_crossed(self, pts: list[list[float]]) -> list[tuple[str, str]]:
        return self._map.ramps_crossed(pts, margin_m=0.15)

    def corridors_under(self, pts: list[list[float]], bot_h: float) -> list[tuple[float, str, str]]:
        return self._map.overhangs_under(pts, min_height_m=bot_h, max_ceiling_m=1.25, margin_m=0.45)

    def min_corridor_ceiling(self, answers_doc: dict[str, Any]) -> float:
        ceilings: list[float] = [
            obs.z_min_m
            for obs in self._map.obstacles
            if 0.30 <= obs.z_min_m <= 1.25 and obs.z_max_m > obs.z_min_m + 0.02
        ]
        for zone in (answers_doc.get("field") or {}).get("zones") or ():
            top_h = _si(zone.get("top"))
            if top_h is not None and 0.30 <= top_h <= 1.25:
                z_txt = f"{_term_text(zone.get('term'))} {_trace_id_slug(zone)} {_trace_label(zone)}"
                if _TRAVERSAL_RE.search(z_txt) and not _is_non_traversal_fixture(z_txt):
                    ceilings.append(top_h)
        return round(min(ceilings), 3) if ceilings else 0.56

    def snap_free(
        self,
        tx: float,
        ty: float,
        *,
        min_d: float = 0.0,
        max_d: float = 2.2,
        prefer_xy: tuple[float, float] | None = None,
        bot_h: float = 0.50,
        allow_ramps: bool = False,
        clearance_r: float = 0.43,
    ) -> tuple[float, float]:
        return self._map.snap_free(
            tx,
            ty,
            min_d=min_d,
            max_d=max_d,
            prefer_xy=prefer_xy,
            clearance_r=clearance_r,
            fallback_clearance_r=0.36,
            max_height_m=bot_h,
            allow_ramps=allow_ramps,
        )

    def route(
        self,
        start_xy: list[float] | tuple[float, float],
        goal_xy: list[float] | tuple[float, float],
        *,
        bot_h: float = 0.50,
        allow_ramps: bool = False,
        lateral_bias_y: float = 0.0,
        clearance_r: float = 0.43,
    ) -> list[list[float]]:
        return self._map.find_path(
            start_xy,
            goal_xy,
            clearance_r=clearance_r,
            fallback_clearance_r=0.36,
            max_height_m=bot_h,
            allow_ramps=allow_ramps,
            lateral_bias_y=lateral_bias_y,
            resample_step_m=0.22,
        )
