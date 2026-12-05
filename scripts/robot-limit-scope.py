"""Read native robot-rule scopes and substantiate a source-bound claim subset."""

import json
import sys
from pathlib import Path

from game_model import Basis, Blank, EventKind, Limit, Per, Requirement
from game_model.batch import resolve_roles, variants
from game_model.comply import check_robot, is_robot_rule, read_claims, tied, times_named
from game_model.field import Period
from game_model.installed import load_installed
from game_model.needed import NEEDS, answering
from game_model.quantities import Mass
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


def inspection_budget(season, events):
    need = next(need for need in NEEDS if need.what == "robot mass")
    rows = answering(season, need)
    # An unspecified event is not evidence that an event-scoped budget is unique.
    if not events and any(row.events for row in rows):
        return None
    applicable = [row for row in rows if not row.events or set(row.events).intersection(events)]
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


def query(request, claims_path, evidence_path):
    season = load_installed(request["season"]) if "season" in request else read_snapshot(request["snapshot"])
    claims = read_claims(claims_path)
    evidence = {(row["reading"], row["rule"]): row for row in json.loads(Path(evidence_path).read_text(encoding="utf-8"))}
    groups = []
    for reading, model in variants(season):
        events = event_kinds(model, request["events"])
        resolved = resolve_roles(model, claims)
        rows = [row for row in model.of_type(Limit) + model.of_type(Requirement) if is_robot_rule(model, row)]
        scopes = [scope(model, row, resolved, events, evidence.pop((reading, row.id), None)) for row in rows]
        groups.append({"reading": reading, "scopes": scopes, "inspectionBudget": inspection_budget(model, events)})
    if evidence:
        reading, rule = next(iter(evidence))
        raise ValueError(f"No native robot rule {rule!r} under reading {reading!r} for the supplied coverage.")
    return groups


if __name__ == "__main__":
    try:
        request, claims_path, evidence_path = sys.argv[1:]
        print(json.dumps(query(json.loads(request), claims_path, evidence_path), ensure_ascii=True))
    except (LookupError, ValueError) as error:
        sys.exit(str(error))
