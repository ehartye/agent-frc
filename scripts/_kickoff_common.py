"""Shared pure helpers for Kickoff game_model extractors and seeders."""
from __future__ import annotations

import re
from typing import Any


def _si(obj: Any, default: float | None = None) -> float | None:
    if isinstance(obj, dict):
        val = obj.get("si")
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            return float(val)
        return default
    if isinstance(obj, (int, float)) and not isinstance(obj, bool):
        return float(obj)
    return default


def _slug(text: str, fallback: str = "item") -> str:
    s = re.sub(r"[^a-z0-9]+", "-", str(text or "").lower()).strip("-")
    return s or fallback


def _roles(obj: Any) -> set[str]:
    if not isinstance(obj, dict):
        return set()
    return {str(r) for r in (obj.get("roles") or ()) if isinstance(r, str)}


def _excluded_roles(row: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    for ex in row.get("excludes") or ():
        out.update(_roles(ex))
    return out


def _citations(obj: dict[str, Any]) -> list[str]:
    trace = obj.get("trace") or {}
    out: list[str] = []
    for key in ("rows", "sources"):
        for item in trace.get(key) or ():
            s = str(item).strip()
            if s and s not in out:
                out.append(s)
    return out


def _select_robot_mass_limit(mass_rows: list[dict[str, Any]]) -> tuple[float, str]:
    valid = [(r, _si(r.get("most"))) for r in mass_rows if _si(r.get("most")) is not None]
    if not valid:
        return 52.0, "assumed default"
    tiers = [
        [(r, m) for r, m in valid if "ROBOT" in _roles(r.get("subject")) and "BUMPERS" in _excluded_roles(r)],
        [(r, m) for r, m in valid if "ROBOT" in _roles(r.get("subject"))],
        [(r, m) for r, m in valid if _roles(r.get("subject")).isdisjoint({"BATTERY", "BUMPERS"}) and m > 15.0],
        valid,
    ]
    for tier in tiers:
        if tier:
            chosen, kg = min(tier, key=lambda pair: pair[1])
            cites = _citations(chosen)
            return round(float(kg), 3), (cites[0] if cites else "native mass limit")
    return 52.0, "assumed default"
