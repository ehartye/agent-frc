"""Export a native game_model Season into season-neutral agent-frc/rules-model@1 JSON.

Reads an installed season pack (--season ID), a kickoff game-selection.json
(--from-kickoff FILE), or a native snapshot (--snapshot FILE) and writes a
compact, cleanly formatted JSON document for the Game Rules Browser.

No raw Python repr() values are emitted; all enums, quantities, dates, record
references, conditions, consequences, and cross-references are normalized into
plain strings or compact JSON objects.
"""

from __future__ import annotations

import argparse
import dataclasses
from datetime import date
from enum import Enum
import json
from pathlib import Path
import re
import sys
from typing import Any
from urllib.parse import urlparse

SCHEMA = "agent-frc/rules-model@1"
_START_STAGES = frozenset({"INSPECTION", "MATCH_START", "SETUP", "PRE_MATCH"})


def _human_enum(value: Enum) -> str:
    raw = str(value.name).strip()
    if not raw:
        return ""
    return raw.replace("_", " ").lower()


def _title_enum(value: Enum) -> str:
    text = _human_enum(value)
    return text[:1].upper() + text[1:] if text else ""


def _is_blank(value: Any) -> bool:
    return isinstance(value, Enum) and type(value).__name__ == "Blank"


def _is_unbounded(value: Any) -> bool:
    return isinstance(value, Enum) and type(value).__name__ == "Unbounded"


def _is_quantity(value: Any) -> bool:
    return hasattr(value, "si") and not dataclasses.is_dataclass(value)


def _is_http_url(value: str | None) -> bool:
    if not isinstance(value, str) or not value.strip():
        return False
    parsed = urlparse(value.strip())
    return parsed.scheme in ("http", "https") and bool(parsed.netloc)


def _is_pdf_url(value: str | None) -> bool:
    if not _is_http_url(value):
        return False
    parsed = urlparse(value.strip())
    return parsed.path.lower().endswith(".pdf") or "pdf" in (parsed.query or "").lower()


def _clean_text(value: Any, *, max_depth: int = 4) -> str:
    """Format any game_model value as clean human-readable text, never Python repr."""
    if value is None or _is_blank(value):
        return ""
    if _is_unbounded(value):
        return "unbounded"
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, (int, float)):
        return f"{value:g}" if isinstance(value, float) else str(value)
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Enum):
        return _human_enum(value)
    if _is_quantity(value):
        text = str(value).strip()
        if text == "1 items":
            return "1 item"
        if text == "1 match points":
            return "1 match point"
        return text
    if max_depth <= 0:
        return type(value).__name__.replace("_", " ").lower()
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        # Record reference: show its human label only (never inline nested sources/fields).
        if hasattr(value, "id") and hasattr(value, "label") and not type(value).__name__ in ("Tier", "Sanction"):
            lbl = getattr(value, "label", "") or getattr(value, "id", "")
            return str(lbl).strip()
        cls_name = type(value).__name__
        if cls_name == "Sanction":
            parts = []
            pen = getattr(value, "penalty", None)
            if pen is not None and not _is_blank(pen):
                parts.append(_clean_text(pen, max_depth=max_depth - 1))
            for fname in ("count", "points", "each", "to", "target"):
                if hasattr(value, fname):
                    fv = _clean_text(getattr(value, fname), max_depth=max_depth - 1)
                    if fv:
                        parts.append(fv if fname in ("count", "points") else f"{fname.replace('_', ' ')}: {fv}")
            return " ".join(p for p in parts if p)
        if cls_name == "Tier":
            effects = [_clean_text(e, max_depth=max_depth - 1) for e in (getattr(value, "effects", ()) or ())]
            effects = [e for e in effects if e]
            stated = _clean_text(getattr(value, "stated", ""), max_depth=max_depth - 1)
            when_parts = [_clean_text(w, max_depth=max_depth - 1) for w in (getattr(value, "when", ()) or ())]
            when_parts = [w for w in when_parts if w]
            cond_parts = [_clean_text(c, max_depth=max_depth - 1) for c in (getattr(value, "applies_if", ()) or ())]
            cond_parts = [c for c in cond_parts if c]
            head = "; ".join(effects) if effects else stated
            if not head:
                return ""
            qualifiers = []
            if when_parts:
                qualifiers.append("during " + ", ".join(when_parts))
            if cond_parts:
                qualifiers.append("if " + ", ".join(cond_parts))
            if stated and effects and stated.lower() not in head.lower():
                qualifiers.append(stated)
            return f"{head} ({'; '.join(qualifiers)})" if qualifiers else head
        parts = []
        for f in dataclasses.fields(value):
            if f.name in ("sources", "quote"):
                continue
            raw_v = getattr(value, f.name)
            if raw_v is None or _is_blank(raw_v) or raw_v is False or raw_v == () or raw_v == "":
                continue
            rendered = _clean_text(raw_v, max_depth=max_depth - 1)
            if not rendered:
                continue
            if f.name in ("of", "robot", "item", "target", "value", "at", "until", "state"):
                parts.append(rendered)
            else:
                parts.append(f"{f.name.replace('_', ' ')}: {rendered}")
        if not parts:
            return re.sub(r"(?<!^)(?=[A-Z])", " ", cls_name).lower()
        return ", ".join(parts)
    if isinstance(value, (tuple, list)):
        items = [_clean_text(x, max_depth=max_depth - 1) for x in value]
        return ", ".join(i for i in items if i)
    if isinstance(value, dict):
        items = [f"{k}: {_clean_text(v, max_depth=max_depth - 1)}" for k, v in value.items()]
        return ", ".join(items)
    return str(value).strip()


def _ref_obj(value: Any) -> dict[str, str] | None:
    if value is None or _is_blank(value) or _is_unbounded(value):
        return None
    if hasattr(value, "id") and hasattr(value, "label"):
        return {"id": str(value.id), "label": str(value.label)}
    return None


def _ref_list(items: Any) -> list[dict[str, str]]:
    out = []
    for item in items or ():
        r = _ref_obj(item)
        if r is not None:
            out.append(r)
    return out


def _text_list(items: Any) -> list[str]:
    out = []
    for item in items or ():
        txt = _clean_text(item)
        if txt:
            out.append(txt)
    return out


def _fmt_bound_pair(least: Any, most: Any) -> dict[str, str | None] | None:
    lo = None if (least is None or _is_blank(least) or _is_unbounded(least)) else _clean_text(least)
    hi = None if (most is None or _is_blank(most) or _is_unbounded(most)) else _clean_text(most)
    if not lo and not hi:
        return None
    if lo and hi and lo == hi:
        text = lo
    elif lo and hi:
        text = f"{lo} to {hi}"
    elif lo:
        text = f"at least {lo}"
    else:
        text = f"at most {hi}"
    return {"least": lo or None, "most": hi or None, "text": text}


def _fmt_band(value: Any) -> dict[str, str | None] | None:
    if value is None or _is_blank(value):
        return None
    if hasattr(value, "nominal") and hasattr(value, "least") and hasattr(value, "most"):
        nom = _clean_text(value.nominal) or None
        lo = _clean_text(value.least) or None
        hi = _clean_text(value.most) or None
        parts = []
        if nom:
            parts.append(nom)
        if lo and hi:
            parts.append(f"range {lo} to {hi}")
        elif lo:
            parts.append(f"min {lo}")
        elif hi:
            parts.append(f"max {hi}")
        return {"nominal": nom, "least": lo, "most": hi, "text": " · ".join(parts) if parts else None}
    txt = _clean_text(value)
    return {"nominal": txt, "least": None, "most": None, "text": txt} if txt else None


def _source_ids(row: Any) -> list[str]:
    return [str(s.id) for s in (getattr(row, "sources", ()) or ()) if hasattr(s, "id")]


def _cross_refs(season: Any, row: Any) -> dict[str, Any]:
    used_by = []
    seen: set[tuple[str, str]] = set()
    for ref_row, field_name in season.referrers(row.id):
        key = (str(ref_row.id), str(field_name))
        if key in seen:
            continue
        seen.add(key)
        used_by.append({
            "id": str(ref_row.id),
            "label": str(ref_row.label),
            "field": str(field_name),
        })
    return {
        "cites": _source_ids(row),
        "usedBy": used_by,
    }


def _is_start_rule(when_items: Any) -> bool:
    items = list(when_items or ())
    if not items:
        return False
    return all(isinstance(w, Enum) and w.name in _START_STAGES for w in items)


def _export_sources_and_docs(season: Any, base_mod: Any) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    docs_out: list[dict[str, Any]] = []
    doc_map: dict[str, dict[str, Any]] = {}
    for doc in season.of_type(base_mod.Document):
        loc = None if _is_blank(doc.location) else (str(doc.location).strip() or None)
        sha = None if _is_blank(doc.sha256) else (str(doc.sha256).strip() or None)
        issued = None if _is_blank(doc.issued) else doc.issued.isoformat() if isinstance(doc.issued, date) else str(doc.issued)
        entry = {
            "id": str(doc.id),
            "label": str(doc.label),
            "kind": _title_enum(doc.kind) if isinstance(doc.kind, Enum) else str(doc.kind),
            "version": str(doc.version),
            "issued": issued,
            "sha256": sha,
            "location": loc,
            "isPdfUrl": _is_pdf_url(loc),
            "isHttpUrl": _is_http_url(loc),
        }
        docs_out.append(entry)
        doc_map[entry["id"]] = entry

    sources_out: dict[str, dict[str, Any]] = {}
    for src in season.of_type(base_mod.Source):
        doc_id = str(src.document.id) if hasattr(src.document, "id") else None
        doc_entry = doc_map.get(doc_id or "", {})
        raw_page = src.page
        page_int = raw_page if isinstance(raw_page, int) and not isinstance(raw_page, bool) and raw_page >= 1 else None
        loc = doc_entry.get("location")
        pdf_url = None
        if doc_entry.get("isHttpUrl") and loc:
            pdf_url = f"{loc}#page={page_int}" if (page_int is not None and doc_entry.get("isPdfUrl")) else loc
        sources_out[str(src.id)] = {
            "id": str(src.id),
            "label": str(src.label),
            "key": str(src.key),
            "kind": _title_enum(src.kind) if isinstance(src.kind, Enum) else str(src.kind),
            "documentId": doc_id,
            "documentLabel": doc_entry.get("label"),
            "documentVersion": doc_entry.get("version"),
            "page": page_int,
            "quote": str(src.quote).strip(),
            "coverage": _title_enum(src.coverage) if isinstance(src.coverage, Enum) else str(src.coverage),
            "pdfUrl": pdf_url,
        }
    return docs_out, sources_out


def _export_limit(season: Any, row: Any) -> dict[str, Any]:
    bounds = _fmt_bound_pair(row.least, row.most)
    when_list = _text_list(row.when)
    consequences = _text_list(row.consequences)
    subj = _ref_obj(row.subject)
    return {
        "id": str(row.id),
        "type": "limit",
        "label": str(row.label),
        "actor": subj,
        "when": when_list,
        "measure": _title_enum(row.measure) if isinstance(row.measure, Enum) else _clean_text(row.measure),
        "basis": _title_enum(row.basis) if isinstance(row.basis, Enum) else _clean_text(row.basis),
        "per": _text_list(row.per),
        "bounds": bounds,
        "edges": _human_enum(row.edges) if isinstance(row.edges, Enum) else _clean_text(row.edges),
        "conditions": _text_list(row.conditions),
        "excludes": _text_list(row.excludes),
        "orMeets": _text_list(row.or_meets),
        "allowance": _text_list(row.allowance),
        "consequences": consequences,
        "judgedBy": _title_enum(row.judged_by) if isinstance(row.judged_by, Enum) else _clean_text(row.judged_by),
        "crossRefs": _cross_refs(season, row),
    }


def _export_requirement(season: Any, row: Any) -> dict[str, Any]:
    actor = _ref_obj(row.actor)
    return {
        "id": str(row.id),
        "type": "requirement",
        "label": str(row.label),
        "actor": actor,
        "when": _text_list(row.when),
        "must": _title_enum(row.must) if isinstance(row.must, Enum) else _clean_text(row.must),
        "among": _text_list(row.among),
        "involves": _text_list(row.involves),
        "excludes": _text_list(row.excludes),
        "demands": _text_list(row.demands),
        "conditions": _text_list(row.conditions),
        "allowance": _text_list(row.allowance),
        "consequences": _text_list(row.consequences),
        "judgedBy": _title_enum(row.judged_by) if isinstance(row.judged_by, Enum) else _clean_text(row.judged_by),
        "crossRefs": _cross_refs(season, row),
    }


def _export_game_and_clock(season: Any, field_mod: Any) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    games = season.of_type(field_mod.Game)
    game_out: dict[str, Any] = {"name": season.name or "Season", "year": None}
    if games:
        g = games[0]
        game_out = {
            "id": str(g.id),
            "label": str(g.label),
            "name": str(g.name),
            "year": int(g.year) if isinstance(g.year, int) else None,
            "alliances": _clean_text(g.alliances) or None,
            "robotsPerAlliance": _clean_text(g.robots_per_alliance) or None,
            "teamsPerAlliance": _clean_text(g.teams_per_alliance) or None,
            "matchEnd": _clean_text(g.match_end) or None,
            "momentaryUnder": _clean_text(g.momentary_under) or None,
            "continuousOver": _clean_text(g.continuous_over) or None,
            "evidenceCutoff": None if _is_blank(g.evidence_cutoff) else _clean_text(g.evidence_cutoff) or None,
            "crossRefs": _cross_refs(season, g),
        }

    clock_out = []
    for p in season.of_type(field_mod.Period):
        clock_out.append({
            "id": str(p.id),
            "type": "period",
            "label": str(p.label),
            "kind": _title_enum(p.kind) if isinstance(p.kind, Enum) else _clean_text(p.kind),
            "start": _clean_text(p.start) or None,
            "end": _clean_text(p.end) or None,
            "control": _title_enum(p.control) if isinstance(p.control, Enum) else _clean_text(p.control),
            "crossRefs": _cross_refs(season, p),
        })
    return game_out, clock_out


def _export_scoring(season: Any, scoring_mod: Any, rules_mod: Any) -> dict[str, list[dict[str, Any]]]:
    awards = []
    for a in season.of_type(scoring_mod.Award):
        awards.append({
            "id": str(a.id),
            "type": "award",
            "label": str(a.label),
            "term": None if _is_blank(a.term) else _clean_text(a.term) or None,
            "achievement": _ref_obj(a.achievement),
            "value": _clean_text(a.value) or None,
            "during": _text_list(a.during),
            "assessed": _clean_text(a.assessed) or None,
            "levels": _text_list(a.levels),
            "eachBeyond": None if _is_blank(a.each_beyond) else _clean_text(a.each_beyond) or None,
            "creditEvent": _title_enum(a.credit_event) if isinstance(a.credit_event, Enum) else _clean_text(a.credit_event),
            "crossRefs": _cross_refs(season, a),
        })

    achievements = []
    for ach in season.of_type(scoring_mod.Achievement):
        achievements.append({
            "id": str(ach.id),
            "type": "achievement",
            "label": str(ach.label),
            "term": None if _is_blank(ach.term) else _clean_text(ach.term) or None,
            "actor": _title_enum(ach.actor) if isinstance(ach.actor, Enum) else _clean_text(ach.actor),
            "test": _clean_text(ach.test) or None,
            "crossRefs": _cross_refs(season, ach),
        })

    caps = []
    for c in season.of_type(rules_mod.Exclusive):
        caps.append({
            "id": str(c.id),
            "type": "exclusive",
            "label": str(c.label),
            "rules": _ref_list(c.rules),
            "crossRefs": _cross_refs(season, c),
        })
    for c in season.of_type(rules_mod.CostOnRules):
        caps.append({
            "id": str(c.id),
            "type": "cost-on-rules",
            "label": str(c.label),
            "rules": _ref_list(c.rules),
            "consequences": _text_list(c.consequences),
            "crossRefs": _cross_refs(season, c),
        })
    for c in season.of_type(rules_mod.AddsUp):
        caps.append({
            "id": str(c.id),
            "type": "adds-up",
            "label": str(c.label),
            "penalty": _ref_obj(c.penalty),
            "count": _clean_text(c.count) or None,
            "becomes": _ref_obj(c.becomes),
            "per": _title_enum(c.per) if isinstance(c.per, Enum) else _clean_text(c.per),
            "levels": _text_list(c.levels),
            "crossRefs": _cross_refs(season, c),
        })
    return {"awards": awards, "achievements": achievements, "caps": caps}


def _export_field_and_pieces(season: Any, field_mod: Any, pieces_mod: Any, sizes_mod: Any, stores_mod: Any) -> dict[str, list[dict[str, Any]]]:
    pieces = [{
        "id": str(p.id), "type": "piece", "label": str(p.label),
        "term": None if _is_blank(p.term) else _clean_text(p.term) or None,
        "shape": _title_enum(p.shape) if isinstance(p.shape, Enum) else _clean_text(p.shape),
        "firmness": _title_enum(p.firmness) if isinstance(p.firmness, Enum) else _clean_text(p.firmness),
        "belongs": _title_enum(p.belongs) if isinstance(p.belongs, Enum) else _clean_text(p.belongs),
        "crossRefs": _cross_refs(season, p),
    } for p in season.of_type(pieces_mod.Piece)]

    supplies = [{
        "id": str(s.id), "type": "supply", "label": str(s.label),
        "piece": _ref_obj(s.piece), "at": _ref_obj(s.at),
        "whose": _title_enum(s.whose) if isinstance(s.whose, Enum) else _clean_text(s.whose),
        "bounds": _fmt_bound_pair(s.least, s.most),
        "chosen": _title_enum(s.chosen) if isinstance(s.chosen, Enum) else _clean_text(s.chosen),
        "shareOf": _ref_list(s.share_of),
        "crossRefs": _cross_refs(season, s),
    } for s in season.of_type(pieces_mod.Supply)]

    routes = [{
        "id": str(r.id), "type": "route", "label": str(r.label),
        "pieces": _ref_list(r.pieces),
        "fromPlace": _clean_text(r.from_place) or None,
        "toPlace": _clean_text(r.to_place) or None,
        "through": _text_list(r.through),
        "movedBy": _ref_obj(r.moved_by),
        "during": _text_list(r.during),
        "takes": None if _is_blank(r.takes) else _clean_text(r.takes) or None,
        "crossRefs": _cross_refs(season, r),
    } for r in season.of_type(pieces_mod.Route)]

    dimensions = [{
        "id": str(d.id), "type": "dimension", "label": str(d.label),
        "of": _ref_obj(d.of) or _clean_text(d.of) or None,
        "measure": _title_enum(d.measure) if isinstance(d.measure, Enum) else _clean_text(d.measure),
        "value": _fmt_band(d.value),
        "reference": None if _is_blank(d.reference) else _clean_text(d.reference) or None,
        "crossRefs": _cross_refs(season, d),
    } for d in season.of_type(sizes_mod.Dimension)]

    things = [{
        "id": str(t.id), "type": "thing", "label": str(t.label),
        "term": None if _is_blank(t.term) else _clean_text(t.term) or None,
        "kind": _title_enum(t.kind) if isinstance(t.kind, Enum) else _clean_text(t.kind),
        "belongs": _title_enum(t.belongs) if isinstance(t.belongs, Enum) else _clean_text(t.belongs),
        "copies": _clean_text(t.copies) or None,
        "partOf": _ref_obj(t.part_of),
        "roles": _text_list(t.roles),
        "crossRefs": _cross_refs(season, t),
    } for t in season.of_type(field_mod.Thing)]

    zones = [{
        "id": str(z.id), "type": "zone", "label": str(z.label),
        "term": None if _is_blank(z.term) else _clean_text(z.term) or None,
        "form": _title_enum(z.form) if isinstance(z.form, Enum) else _clean_text(z.form),
        "belongs": _title_enum(z.belongs) if isinstance(z.belongs, Enum) else _clean_text(z.belongs),
        "copies": _clean_text(z.copies) or None,
        "top": None if _is_blank(z.top) else _clean_text(z.top) or None,
        "tape": None if _is_blank(z.tape) else _clean_text(z.tape) or None,
        "partOf": _ref_obj(z.part_of),
        "crossRefs": _cross_refs(season, z),
    } for z in season.of_type(field_mod.Zone)]

    stores = [{
        "id": str(st.id), "type": "store", "label": str(st.label),
        "holder": _ref_obj(st.holder),
        "fills": _ref_list(st.fills),
        "most": _clean_text(st.most) or None,
        "usedBy": _ref_list(st.used_by),
        "crossRefs": _cross_refs(season, st),
    } for st in season.of_type(stores_mod.Store)]

    return {
        "pieces": pieces,
        "supplies": supplies,
        "routes": routes,
        "dimensions": dimensions,
        "things": things,
        "zones": zones,
        "stores": stores,
    }


def _export_open_items(season: Any, rules_mod: Any, needed_mod: Any) -> dict[str, list[dict[str, Any]]]:
    not_stated = [{
        "id": str(n.id), "type": "not-stated", "label": str(n.label),
        "role": _title_enum(n.role) if isinstance(n.role, Enum) else _clean_text(n.role),
        "measure": _title_enum(n.measure) if isinstance(n.measure, Enum) else _clean_text(n.measure),
        "stage": _title_enum(n.stage) if isinstance(n.stage, Enum) else _clean_text(n.stage),
        "reason": _clean_text(n.reason) or None,
        "piece": _ref_obj(n.piece),
        "crossRefs": _cross_refs(season, n),
    } for n in season.of_type(needed_mod.NotStated)]

    gaps = [{
        "id": str(g.id), "type": "gap", "label": str(g.label),
        "touches": _ref_list(g.touches),
        "missing": _clean_text(g.missing) or None,
        "crossRefs": _cross_refs(season, g),
    } for g in season.of_type(rules_mod.Gap)]

    disputes = [{
        "id": str(d.id), "type": "dispute", "label": str(d.label),
        "about": _ref_obj(d.about),
        "fieldName": _clean_text(d.field_name) or None,
        "followed": _ref_obj(d.followed) or _clean_text(d.followed) or None,
        "overruled": _ref_obj(d.overruled) or _clean_text(d.overruled) or None,
        "overruledSays": _clean_text(d.overruled_says) or None,
        "treatment": _title_enum(d.treatment) if isinstance(d.treatment, Enum) else _clean_text(d.treatment),
        "overruledValue": _clean_text(d.overruled_value) or None,
        "crossRefs": _cross_refs(season, d),
    } for d in season.of_type(rules_mod.Dispute)]

    return {"notStated": not_stated, "gaps": gaps, "disputes": disputes}


def export_rules_model(season: Any) -> dict[str, Any]:
    """Convert a loaded game_model Season into the agent-frc/rules-model@1 payload."""
    from game_model import base, field, needed, pieces, rules, scoring, sizes, stores

    documents, sources = _export_sources_and_docs(season, base)
    game, clock = _export_game_and_clock(season, field)
    scoring_out = _export_scoring(season, scoring, rules)
    field_out = _export_field_and_pieces(season, field, pieces, sizes, stores)

    inspection_and_start: list[dict[str, Any]] = []
    match_limits: list[dict[str, Any]] = []
    match_requirements: list[dict[str, Any]] = []

    for row in season.of_type(rules.Limit):
        item = _export_limit(season, row)
        if _is_start_rule(row.when):
            inspection_and_start.append(item)
        else:
            match_limits.append(item)

    for row in season.of_type(rules.Requirement):
        item = _export_requirement(season, row)
        if _is_start_rule(row.when):
            inspection_and_start.append(item)
        else:
            match_requirements.append(item)

    penalties = [{
        "id": str(p.id), "type": "penalty", "label": str(p.label),
        "term": None if _is_blank(p.term) else _clean_text(p.term) or None,
        "pointsToOpponent": _clean_text(p.points_to_opponent) or None,
        "effect": _title_enum(p.effect) if isinstance(p.effect, Enum) else _clean_text(p.effect),
        "pointsDeducted": _clean_text(p.points_deducted) or None,
        "crossRefs": _cross_refs(season, p),
    } for p in season.of_type(scoring.Penalty)]

    open_items = _export_open_items(season, rules, needed)

    counts = {
        "documents": len(documents),
        "sources": len(sources),
        "clock": len(clock),
        "awards": len(scoring_out["awards"]),
        "achievements": len(scoring_out["achievements"]),
        "caps": len(scoring_out["caps"]),
        "inspectionAndStartRules": len(inspection_and_start),
        "matchLimits": len(match_limits),
        "matchRequirements": len(match_requirements),
        "penalties": len(penalties),
        "pieces": len(field_out["pieces"]),
        "supplies": len(field_out["supplies"]),
        "routes": len(field_out["routes"]),
        "dimensions": len(field_out["dimensions"]),
        "things": len(field_out["things"]),
        "zones": len(field_out["zones"]),
        "stores": len(field_out["stores"]),
        "notStated": len(open_items["notStated"]),
        "gaps": len(open_items["gaps"]),
        "disputes": len(open_items["disputes"]),
    }

    return {
        "schema": SCHEMA,
        "season": season.name,
        "game": game,
        "documents": documents,
        "clock": clock,
        "scoring": scoring_out,
        "fieldAndPieces": field_out,
        "inspectionAndStartRules": inspection_and_start,
        "matchRulesAndPenalties": {
            "limits": match_limits,
            "requirements": match_requirements,
            "penalties": penalties,
        },
        "openItems": open_items,
        "sources": sources,
        "counts": counts,
    }


def _load_season(args: argparse.Namespace) -> Any:
    from game_model.installed import load_installed
    from game_model.snapshots import read_snapshot

    if args.snapshot:
        return read_snapshot(Path(args.snapshot))
    if args.season:
        return load_installed(str(args.season).strip())
    if args.from_kickoff:
        sel = json.loads(Path(args.from_kickoff).read_text(encoding="utf-8-sig"))
        snap = sel.get("snapshot")
        if isinstance(snap, str) and snap.strip():
            snap_path = Path(args.from_kickoff).resolve().parent / snap
            if snap_path.is_file():
                return read_snapshot(snap_path)
        season_id = sel.get("season") or (sel.get("game") or {}).get("season")
        if not season_id:
            raise ValueError(f"No 'season' or 'snapshot' found in {args.from_kickoff}")
        return load_installed(str(season_id).strip())
    raise ValueError("Supply one of --season ID, --from-kickoff FILE, or --snapshot FILE.")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export native game_model rules to agent-frc/rules-model@1 JSON.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--season", help="Installed kernel season pack ID.")
    group.add_argument("--from-kickoff", dest="from_kickoff", help="Path to kickoff/game-selection.json.")
    group.add_argument("--snapshot", help="Path to a native game_model snapshot.json.")
    parser.add_argument("--out", required=True, help="Output JSON path (e.g. docs/rules/rules-model.json).")
    args = parser.parse_args(argv)

    season = _load_season(args)
    payload = export_rules_model(season)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({
        "schema": payload["schema"],
        "out": str(out_path),
        "season": payload["season"],
        "counts": payload["counts"],
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
