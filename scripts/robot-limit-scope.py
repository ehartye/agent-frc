"""Read native robot-rule scopes and substantiate a source-bound claim subset."""

from fractions import Fraction
import json
import re
import sys
from pathlib import Path

from game_model import Basis, Blank, EventKind, Limit, Measure, Per, Requirement, Thing, ThingKind
from game_model.batch import resolve_roles, variants
from game_model.comply import Claim, check_robot, is_robot_rule, read_claims, tied, times_named
from game_model.field import Period
from game_model.installed import load_installed
from game_model.needed import NEEDS, answering
from game_model.quantities import Length, Mass
from game_model.serial import encode
from game_model.snapshots import read_snapshot


def event_kinds(season, ids):
    known = {item.id: item for item in season.of_type(EventKind)}
    return tuple(known[id_] for id_ in ids)


def time_name(when):
    return when.id if isinstance(when, Period) else when.name


def covers(times, required):
    return any(
        item == required or item.name == "ALWAYS"
        or (isinstance(required, Period) and item.name == "WHOLE_MATCH")
        for item in times
        if not isinstance(item, Period)
    ) or required in times


def _claim_name(x):
    if hasattr(x, "of") and hasattr(x, "side"):
        return f"{x.of.id}:{x.side.name}"
    return x.id if hasattr(x, "id") else x.name


def _is_bumper_exclude(e) -> bool:
    return "bumper" in _claim_name(e).lower() or any(r.name == "BUMPERS" for r in getattr(e, "roles", ()))


def inspection_budget(season, events):
    need = next(need for need in NEEDS if need.what == "robot mass")
    rows = answering(season, need)
    # An unspecified event is not evidence that an event-scoped budget is unique.
    if not events and any(row.events for row in rows):
        return None
    applicable = [row for row in rows if not row.events or set(row.events).intersection(events)]
    if len(applicable) > 1:
        narrowed = [
            row for row in applicable
            if getattr(row.subject, "kind", None) is ThingKind.ROBOT
            and any(_is_bumper_exclude(e) for e in row.excludes)
            and not any("console" in _claim_name(e).lower() for e in row.excludes)
        ]
        if len(narrowed) == 1:
            applicable = narrowed
    if len(applicable) != 1:
        return None
    row, = applicable
    if (row.conditions or row.or_meets or row.basis is not Basis.MEASURED
        or row.reference is not Blank.NOT_APPLICABLE or row.per not in ((Per.EACH_ITEM,), (Per.EACH_ROBOT,))
        or not isinstance(row.most, Mass) or row.most.si <= 0
        or (isinstance(row.least, Mass) and row.least.si >= row.most.si * 0.75)):
        return None
    # An unresolved source gap can block the native rule even when the typed limit has a number.
    findings = check_robot(season, [], events)
    if not any(item.rule == row.id and item.status == "CANNOT_TELL" for item in findings):
        return None
    return {
        "rule": row.id,
        "limit": encode(row.most),
        "per": encode(row.per),
        "excludes": encode(row.excludes),
    }


def assessment(found, per_copy):
    result = {"status": found.status, "margin": encode(found.margin) if found.margin is not None else None}
    if per_copy:
        result["detail"] = found.detail
    return result


def scope(season, row, claims, events, evidence):
    result = {
        "rule": row.id,
        "when": [time_name(when) for when in row.when],
        "events": [event.id for event in row.events],
        "conditions": len(row.conditions),
        "perCopy": isinstance(row, Limit) and any(tied(row, condition) for condition in row.conditions),
    }
    if evidence is None or not isinstance(row, Limit):
        return result

    scoped = [claims[index] for index in evidence["claims"]]
    missing = []
    # Empty Claim.when is accepted by the official matcher as ALWAYS. Evidence for an
    # entire stage still needs an explicitly declared time on its observation.
    for when in row.when:
        scoped_at = [claim for claim in scoped if covers(times_named(season, claim.when), when)]
        if not scoped_at:
            missing.append(time_name(when))
            continue
        finding = next(item for item in check_robot(season, scoped_at, events) if item.rule == row.id)
        if finding.status not in {"PASS", "FAIL", "DOES_NOT_APPLY"}:
            missing.append(time_name(when))

    finding = next(item for item in check_robot(season, scoped, events) if item.rule == row.id)
    return {**result, "missingTimes": missing, "scoped": assessment(finding, result["perCopy"])}


def _design_intent_findings(model, events, design_intent, budget):
    if not isinstance(design_intent, dict) or not design_intent:
        return []
    perim_id = next(
        (t.id for t in model.of_type(Thing) if any(r.name == "PERIMETER" for r in getattr(t, "roles", ()))),
        "NOT_APPLICABLE",
    )
    robot_limits = [r for r in model.of_type(Limit) if is_robot_rule(model, r)]
    mass_rows = [
        r for r in robot_limits
        if getattr(r.subject, "kind", None) is ThingKind.ROBOT
        and r.measure is Measure.MASS
        and r.basis is Basis.MEASURED
        and any(_is_bumper_exclude(e) for e in r.excludes)
        and not any("console" in _claim_name(e).lower() for e in r.excludes)
    ]
    ext_rows = [
        r for r in robot_limits
        if getattr(r.subject, "kind", None) is ThingKind.ROBOT
        and r.measure is Measure.EXTENSION
        and not r.excludes
    ]
    derived = []
    target_rule_ids: set[str] = set()
    if perim_id != "NOT_APPLICABLE" and isinstance(design_intent.get("perimeterM"), (int, float)) and design_intent["perimeterM"] > 0:
        derived.append(Claim(
            subject="PERIMETER", measure=Measure.PERIMETER, basis=Basis.MEASURED,
            value=Length(Fraction(str(round(float(design_intent["perimeterM"]), 6))), "m"),
            when=("MATCH_START",),
        ))
        target_rule_ids.update(r.id for r in robot_limits if r.measure is Measure.PERIMETER)
    if isinstance(design_intent.get("stowedHeightM"), (int, float)) and design_intent["stowedHeightM"] > 0:
        derived.append(Claim(
            subject="ROBOT", measure=Measure.HEIGHT, basis=Basis.MEASURED,
            value=Length(Fraction(str(round(float(design_intent["stowedHeightM"]), 6))), "m"),
            when=("MATCH_START",),
        ))
        target_rule_ids.update(r.id for r in robot_limits if r.measure is Measure.HEIGHT and getattr(r.subject, "kind", None) is ThingKind.ROBOT)
    if isinstance(design_intent.get("maxHeightM"), (int, float)) and design_intent["maxHeightM"] > 0:
        derived.append(Claim(
            subject="ROBOT", measure=Measure.HEIGHT, basis=Basis.MEASURED,
            value=Length(Fraction(str(round(float(design_intent["maxHeightM"]), 6))), "m"),
            when=("INSPECTION", "WHOLE_MATCH"),
        ))
        target_rule_ids.update(r.id for r in robot_limits if r.measure is Measure.HEIGHT and getattr(r.subject, "kind", None) is ThingKind.ROBOT)
    if isinstance(design_intent.get("maxReachM"), (int, float)) and design_intent["maxReachM"] >= 0:
        ext_scopes = list(dict.fromkeys(
            (_claim_name(r.reference), tuple(_claim_name(p) for p in r.per))
            for r in ext_rows
        )) or [(f"{perim_id}:OWN" if perim_id != "NOT_APPLICABLE" else "NOT_APPLICABLE", ("EACH_ITEM",))]
        for ref_str, per_tup in ext_scopes:
            derived.append(Claim(
                subject="ROBOT", measure=Measure.EXTENSION, basis=Basis.MEASURED,
                value=Length(Fraction(str(round(float(design_intent["maxReachM"]), 6))), "m"),
                when=(), per=per_tup, reference=ref_str,
            ))
        target_rule_ids.update(r.id for r in ext_rows)
    if isinstance(design_intent.get("massMaxKg"), (int, float)) and design_intent["massMaxKg"] > 0:
        mass_scopes = list(dict.fromkeys(
            (tuple(_claim_name(e) for e in r.excludes), tuple(_claim_name(p) for p in r.per))
            for r in mass_rows
        ))
        if not mass_scopes:
            raw_excl = budget.get("excludes") if isinstance(budget, dict) and budget.get("excludes") else ()
            norm_excl = tuple(e["ref"] if isinstance(e, dict) and "ref" in e else str(e) for e in raw_excl)
            mass_scopes = [(norm_excl, ("EACH_ITEM",))]
        for excl_tup, per_tup in mass_scopes:
            derived.append(Claim(
                subject="ROBOT", measure=Measure.MASS, basis=Basis.MEASURED,
                value=Mass(Fraction(str(round(float(design_intent["massMaxKg"]), 6))), "kg"),
                when=("INSPECTION",), per=per_tup, excludes=excl_tup,
            ))
        target_rule_ids.update(r.id for r in mass_rows)
    if not derived:
        return []
    resolved = resolve_roles(model, derived)
    return [
        {
            "rule": f.rule,
            "status": f.status,
            "margin": encode(f.margin) if f.margin is not None else None,
            "detail": f.detail,
        }
        for f in check_robot(model, resolved, events)
        if f.status in ("PASS", "FAIL") or (f.rule in target_rule_ids and f.status != "DOES_NOT_APPLY")
    ]


def _piece_metrics(model):
    try:
        from game_model.answers import answers as gm_answers
        from frc_design_kernel.measure.piece_geometry import pieces_metrics_from_answers
        ans = gm_answers(model)
        return {k: v.to_dict() for k, v in pieces_metrics_from_answers(ans).items()}
    except Exception:
        return {}


def _norm_piece(token):
    return re.sub(r"[\s_-]+", " ", str(token or "").strip().lower().removeprefix("piece.")).strip()


def _launcher_clearance(concept_path, piece_metrics):
    if not concept_path:
        return None
    try:
        from frc_design_kernel import check_concept_launcher_clearance
    except ImportError:
        return None
    doc = json.loads(Path(concept_path).read_text(encoding="utf-8"))
    if isinstance(doc, dict) and isinstance(doc.get("id"), str):
        doc["id"] = re.sub(r"[^a-z0-9_-]+", "_", doc["id"].lower()).strip("_-") or "concept"
    norm_metrics = {_norm_piece(k): v for k, v in (piece_metrics or {}).items() if isinstance(v, dict)}
    cap_map = (doc.get("storage") or {}).get("capacity")
    storage_radii_m = []
    all_storage_resolved = True
    if isinstance(cap_map, dict):
        for pk, cq in cap_map.items():
            raw_cnt = cq["value"] if isinstance(cq, dict) and "value" in cq else cq
            try:
                cnt = int(round(float(raw_cnt)))
            except (TypeError, ValueError):
                all_storage_resolved = False
                continue
            if cnt <= 0:
                continue
            m = norm_metrics.get(_norm_piece(pk))
            narrow_mm = m.get("narrowMm") if isinstance(m, dict) else None
            if isinstance(narrow_mm, (int, float)) and narrow_mm > 0:
                storage_radii_m.extend([float(narrow_mm) / 2000.0] * cnt)
            else:
                all_storage_resolved = False
    piece_radii_arg = storage_radii_m if (storage_radii_m and all_storage_resolved) else None
    ranged_radii_m = []
    for out_p in doc.get("outputs") or ():
        if not isinstance(out_p, dict) or out_p.get("kind") != "ranged":
            continue
        for piece_key in out_p.get("pieces") or ():
            m = norm_metrics.get(_norm_piece(piece_key))
            narrow_mm = m.get("narrowMm") if isinstance(m, dict) else None
            if isinstance(narrow_mm, (int, float)) and narrow_mm > 0:
                ranged_radii_m.append(float(narrow_mm) / 2000.0)
    if ranged_radii_m:
        piece_radius_m = max(ranged_radii_m)
    elif storage_radii_m:
        piece_radius_m = max(storage_radii_m)
    else:
        all_radii_m = [
            float(m["narrowMm"]) / 2000.0
            for m in norm_metrics.values()
            if isinstance(m.get("narrowMm"), (int, float)) and m["narrowMm"] > 0
        ]
        piece_radius_m = max(all_radii_m) if all_radii_m else 0.075
    return check_concept_launcher_clearance(
        doc,
        piece_radius_m=piece_radius_m,
        **({"piece_radii_m": piece_radii_arg} if piece_radii_arg is not None else {}),
    )


def query(request, claims_path, evidence_path):
    season = load_installed(request["season"]) if "season" in request else read_snapshot(request["snapshot"])
    claims = read_claims(claims_path)
    all_variants = list(variants(season))
    available_readings = [reading for reading, _ in all_variants]
    raw_evidence = json.loads(Path(evidence_path).read_text(encoding="utf-8"))
    evidence = {}
    for row in raw_evidence:
        if row["reading"] is None and None not in available_readings:
            for r_name in available_readings:
                evidence.setdefault((r_name, row["rule"]), {**row, "reading": r_name})
        else:
            evidence[(row["reading"], row["rule"])] = row
    design_intent = request.get("designIntent")
    concept_file = request.get("conceptFile")
    groups = []
    for reading, model in all_variants:
        events = event_kinds(model, request["events"])
        resolved = resolve_roles(model, claims)
        rows = [row for row in model.of_type(Limit) + model.of_type(Requirement) if is_robot_rule(model, row)]
        scopes = [scope(model, row, resolved, events, evidence.pop((reading, row.id), None)) for row in rows]
        budget = inspection_budget(model, events)
        metrics = _piece_metrics(model)
        groups.append({
            "reading": reading,
            "scopes": scopes,
            "inspectionBudget": budget,
            "designIntent": _design_intent_findings(model, events, design_intent, budget),
            "pieceMetrics": metrics,
            "launcherClearance": _launcher_clearance(concept_file, metrics),
        })
    if evidence:
        reading, rule = next(iter(evidence))
        avail_str = ", ".join(repr(r) for r in available_readings)
        raise ValueError(
            f"No native robot rule {rule!r} under reading {reading!r} for the supplied coverage. "
            f"Available readings: {avail_str}."
        )
    return groups


if __name__ == "__main__":
    try:
        request, claims_path, evidence_path = sys.argv[1:]
        print(json.dumps(query(json.loads(request), claims_path, evidence_path), ensure_ascii=True))
    except (LookupError, ValueError) as error:
        sys.exit(str(error))
