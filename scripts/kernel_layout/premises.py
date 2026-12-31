"""Judge what the layout was asked to answer: the narrative objectives and the premises it holds from upstream.

An accepted premise is a file, as conceptual design writes it (DIR/premises/<id>.json):

    {"id", "phase": "conceptual-design", "scenario", "basis", "unit", "interfaces": [groups or "robot"],
     "criterion": {"range": [low, high]} | {"equals": value}, "observes": "mass.rangeKg"}

observes names a fact the library states, so the current value is worked out, never typed:

    mass.rangeKg, mass.totalKg   the robot's weight, from the mass record (in kg, or converted to lb)
    envelope.<field>             a 3D physical envelope dimension from the envelope job (mm, m, in, ft)
    motions.<motion>.durationS   a motion's declared duration in seconds from the design source
    trials.<trial>.<path>        a field of a trial's record in trials.json

A judgement may bind observes/interfaces via premiseBindings and record deliberate student waivers via
premiseWaivers without mutating the immutable upstream premises/*.json files.
"""
from .files import named, number, read, reference

KEYS = {"id", "scenario", "scenarioId", "phase", "basis", "unit", "interfaces", "criterion", "observes",
        "pointer", "betterDirection", "base", "source", "authored", "breakEven", "runnerUp", "studyMeanMargin", "category"}
PHASES = ("conceptual-design", "preliminary-design")
MASS = ("mass.rangeKg", "mass.totalKg")
ENVELOPE = ("envelope.stowedHeightMm", "envelope.maxHeightMm", "envelope.frameLengthMm",
            "envelope.frameWidthMm", "envelope.bumperLengthMm", "envelope.bumperWidthMm", "envelope.maxReachMm")
MASS_UNITS = {"kg": 1.0, "lb": 1 / 0.45359237}
LENGTH_UNITS = {"mm": 1.0, "m": 0.001, "in": 1 / 25.4, "ft": 1 / 304.8}
DISPOSITIONS = ("represented", "open", "out-of-scope")
WAIVER_KEYS = {"premise", "basis", "decidedBy", "at"}
BINDING_KEYS = {"observes", "interfaces"}
EXTRA_ROW_KEYS = ("authored", "base", "breakEven", "runnerUp", "studyMeanMargin", "category", "betterDirection", "pointer", "basis")


def narrative(root, judgement, problems):
    """The narrative's file, which must resolve, and the objectives the layout was reviewed for."""
    own = judgement.get("narrative")
    if not isinstance(own, dict) or set(own) - {"file", "objectives"}:
        problems.append("Give narrative as {file, objectives}: the project's narrative and each objective's disposition and basis")
        return {"file": None, "objectives": []}
    reference(root, {"file": own.get("file")}, "narrative.file", problems)
    objectives = own.get("objectives", [])
    if not isinstance(objectives, list) or not all(isinstance(row, dict) and named(row.get("objective")) and named(row.get("basis"))
                                                   and row.get("disposition") in DISPOSITIONS for row in objectives):
        problems.append("Record each narrative objective, its disposition (" + ", ".join(DISPOSITIONS) + ") and basis")
        objectives = []
    return {"file": own.get("file"), "objectives": objectives}


def criterion_ok(criterion):
    if not isinstance(criterion, dict):
        return False
    if set(criterion) == {"range"}:
        found = criterion["range"]
        return isinstance(found, list) and len(found) == 2 and all(number(v) for v in found) and found[0] <= found[1]
    return set(criterion) == {"equals"} and (named(criterion["equals"]) or number(criterion["equals"]))


def observes_ok(premise):
    fact = premise.get("observes")
    if fact is None:
        return True
    if fact in MASS:
        return premise.get("unit") in MASS_UNITS
    if fact in ENVELOPE:
        return premise.get("unit") in LENGTH_UNITS
    if isinstance(fact, str) and fact.startswith("motions.") and fact.endswith(".durationS") and len(fact.split(".")) == 3:
        return premise.get("unit") == "s"
    if isinstance(fact, str) and (fact == "storage.capacity" or (fact.startswith("storage.capacity.") and len(fact.split(".")) == 3 and bool(fact.split(".")[2]))):
        return premise.get("unit") == "pieces"
    return isinstance(fact, str) and fact.startswith("trials.") and len(fact.split(".")) >= 3


def read_bindings(judgement, problems):
    """Optional {premise_id: {observes?, interfaces?}} bindings declared in judgement.json."""
    raw = judgement.get("premiseBindings")
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        problems.append("Give premiseBindings as an object mapping premise ID to {observes, interfaces}")
        return {}
    out = {}
    for pid, spec in raw.items():
        if not (named(pid) and isinstance(spec, dict) and set(spec) <= BINDING_KEYS and spec):
            problems.append("premiseBindings." + str(pid) + " holds observes and/or interfaces")
            continue
        if "observes" in spec and spec["observes"] is not None and not named(spec["observes"]):
            problems.append("premiseBindings." + pid + ".observes must be a non-empty fact path")
            continue
        if "interfaces" in spec and not (isinstance(spec["interfaces"], list) and spec["interfaces"] and all(named(x) for x in spec["interfaces"])):
            problems.append("premiseBindings." + pid + ".interfaces must be a non-empty list of group names")
            continue
        out[pid] = spec
    return out


def read_waivers(judgement, known_ids, problems):
    """Optional audited student waivers in judgement.json: [{premise, basis, decidedBy?, at?}]."""
    raw = judgement.get("premiseWaivers")
    if raw is None:
        return {}
    if not isinstance(raw, list):
        problems.append("Give premiseWaivers as a list of {premise, basis}")
        return {}
    waivers = {}
    for i, entry in enumerate(raw):
        if not (isinstance(entry, dict) and set(entry) <= WAIVER_KEYS and named(entry.get("premise")) and named(entry.get("basis"))):
            problems.append(f"premiseWaivers[{i}] requires non-empty premise and basis")
            continue
        pid = entry["premise"]
        if known_ids and pid not in known_ids:
            problems.append(f"premiseWaivers[{i}] names unknown premise {pid}")
            continue
        if pid in waivers:
            problems.append(f"premiseWaivers lists {pid} twice")
            continue
        waivers[pid] = dict(entry)
    return waivers


def _check_premise(found, where, groups, seen, problems, bindings=None):
    """Validate one premise dict (from a file or inline conceptHandoff) with premiseBindings applied in memory."""
    if not isinstance(found, dict) or set(found) - KEYS:
        problems.append(where + " holds " + ", ".join(sorted(KEYS)) + (": not " + ", ".join(sorted(set(found) - KEYS)) if isinstance(found, dict) else ""))
        return None
    found = dict(found)
    binding = (bindings or {}).get(found.get("id"))
    if binding:
        if "observes" in binding:
            found["observes"] = binding["observes"]
        if "interfaces" in binding:
            found["interfaces"] = list(binding["interfaces"])
    for key in ("id", "scenario", "basis", "unit"):
        if not named(found.get(key)):
            problems.append(where + ": give its " + key)
    if found.get("id") in seen:
        problems.append(where + " is accepted twice")
    seen.add(found.get("id"))
    if found.get("phase") not in PHASES:
        problems.append(where + ": its phase is " + " or ".join(PHASES))
    interfaces = found.get("interfaces")
    if not (isinstance(interfaces, list) and interfaces):
        problems.append(where + ": list the groups it bounds under interfaces")
    elif groups is not None and set(interfaces) - set(groups) - {"robot"}:
        problems.append("Unknown group in the interfaces of premise " + str(found.get("id")) + ": " + ", ".join(sorted(set(interfaces) - set(groups) - {"robot"})))
    if not criterion_ok(found.get("criterion")):
        problems.append(where + ": supply one criterion, an ordered finite range or a value it equals")
    if not observes_ok(found):
        problems.append(where + " observes " + str(found.get("observes")) + ". It names mass.*, envelope.*, motions.<m>.durationS, storage.capacity.<piece> or trials.<trial>.<field>")
    return found


def accepted(root, ref, groups, seen, problems, bindings=None):
    """One accepted premise file, read and checked, or None with its problems appended. groups None skips the interface check."""
    path = reference(root, ref, "a premise", problems)
    if path is None:
        return None
    found = read(path)
    where = "Premise " + str(found.get("id") if isinstance(found, dict) else path.name)
    return _check_premise(found, where, groups, seen, problems, bindings)


def read_all(root, judgement, groups, problems):
    """Every accepted premise the judgement points to (from premises[] and/or conceptHandoff), with premiseBindings applied."""
    rows = judgement.get("premises", [])
    if not isinstance(rows, list):
        problems.append("List the accepted premises as premises: [{file}]")
        return []
    bindings = read_bindings(judgement, problems)
    seen, found = set(), []
    handoff_ref = judgement.get("conceptHandoff")
    if handoff_ref is not None:
        hpath = reference(root, handoff_ref, "conceptHandoff", problems)
        if hpath is not None:
            handoff = read(hpath)
            if not isinstance(handoff, dict) or handoff.get("schema") != "agent-frc/concept-handoff@1" or not isinstance(handoff.get("premises"), list):
                problems.append("conceptHandoff must be an agent-frc/concept-handoff@1 file with a premises list")
            else:
                for idx, raw_p in enumerate(handoff["premises"]):
                    where = "Premise " + str(raw_p.get("id") if isinstance(raw_p, dict) and raw_p.get("id") else f"conceptHandoff.premises[{idx}]")
                    premise = _check_premise(raw_p, where, groups, seen, problems, bindings)
                    if premise is not None:
                        found.append(premise)
    for ref in rows:
        premise = accepted(root, ref, groups, seen, problems, bindings)
        if premise is not None:
            found.append(premise)
    return found


def within(criterion, value):
    """Whether an observed value, or the whole of an observed range, meets the criterion."""
    if "range" in criterion:
        low, high = criterion["range"]
        ends = value if isinstance(value, list) else [value]
        return all(number(v) and low <= v <= high for v in ends)
    return value == criterion["equals"]


def observed(premise, mass, trials, envelope=None, design_data=None, cargo=None):
    """The value of the fact a premise observes, in its unit; None when the record does not state it."""
    fact = premise["observes"]
    if fact in MASS:
        value = (mass or {}).get(fact.split(".")[1])
        scale = MASS_UNITS[premise["unit"]]
        return [v * scale for v in value] if isinstance(value, list) else value * scale if number(value) else None
    if fact in ENVELOPE:
        value = (envelope or {}).get(fact.split(".")[1])
        scale = LENGTH_UNITS[premise["unit"]]
        return value * scale if number(value) else None
    if isinstance(fact, str) and fact.startswith("motions.") and fact.endswith(".durationS"):
        motion = ((design_data or {}).get("motions") or {}).get(fact.split(".")[1])
        dur = motion.get("durationS") if isinstance(motion, dict) else None
        if number(dur):
            return float(dur)
        if isinstance(dur, dict):
            if isinstance(dur.get("assumed"), list) and len(dur["assumed"]) == 2 and all(number(v) for v in dur["assumed"]):
                return [float(dur["assumed"][0]), float(dur["assumed"][1])]
            if number(dur.get("value")):
                return float(dur["value"])
        return None
    if isinstance(fact, str) and (fact == "storage.capacity" or fact.startswith("storage.capacity.")):
        if not isinstance(cargo, dict):
            return 0
        ok = (
            cargo.get("bayEnvelopeOk") is True
            and cargo.get("ignoreAuditOk") is True
            and cargo.get("passagesOk") is True
            and cargo.get("bayBlocked") is False
            and cargo.get("payloadMassOk") is True
        )
        if not ok:
            return 0
        cap = cargo.get("capacity")
        packed = cargo.get("packedCapacityEstimate")
        if number(cap) and number(packed):
            return min(int(cap), int(packed))
        return 0
    _, name, *path = fact.split(".")
    value = ((trials or {}).get("trials") or {}).get(name)
    for key in path:
        value = value.get(key) if isinstance(value, dict) else None
    return value


def judged(premise, mass, trials=None, envelope=None, design_data=None, waivers=None, cargo=None):
    """One premise against what the records state now: within, reopen, waived, or not observed."""
    row = {key: premise.get(key) for key in ("id", "phase", "scenario", "unit", "criterion", "observes")}
    row["interfaces"] = sorted(premise["interfaces"])
    for key in EXTRA_ROW_KEYS:
        if premise.get(key) is not None:
            row[key] = premise[key]
    if premise.get("observes") is None:
        return dict(row, status="not observed", value=None)
    value = observed(premise, mass, trials, envelope=envelope, design_data=design_data, cargo=cargo)
    if value is None:
        return dict(row, status="not observed", value=None)
    if within(premise["criterion"], value):
        return dict(row, status="within", value=value)
    waiver = (waivers or {}).get(premise["id"])
    if waiver is not None:
        return dict(row, status="waived", value=value, waiver=waiver)
    return dict(row, status="reopen", value=value)
