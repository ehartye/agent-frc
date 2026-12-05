"""Judge the weight against the season's limits and each powered motion's bus voltage, from the library's records.

The native game evaluator judges each official inspection claim. Payload, service gauges and field fixtures are
outside the robot mass. The design's mass record and declared part accounting supply the group ranges.

Voltage: each powered motion's electrical record states, for every drive the motion runs, the current and the motor
voltage it needs, and the bus voltage under all of them at once. The motion passes when the weak pack's bus, the low
end of the bus range, is at or above both the season's minBusV and the highest motor voltage any running drive needs,
and no drive is clamped at its current limit, which would mean it cannot make its torque. Adding every drive's peak
current at once is conservative, and the record says so.
"""
from . import official_weight


def weight(inputs, mass, native):
    """(the verdict's weight field, unmet rows) from the mass record."""
    groups = mass["groups"]
    excluded = sorted(g for g in groups if inputs.groups.get(g, {}).get("role") in ("payload", "service", "fixture"))
    official = official_weight.check(inputs, {g: row for g, row in groups.items() if g not in excluded}, native)
    unmet = []
    for row in official["limits"]:
        name = row.get("rule") or row["name"]
        if row["status"] == "fail":
            unmet.append(dict(kind="weight", text=f"Weight limit {name} ({row['name']}): up to {row['rangeKg'][1]:.2f} kg "
                              f"against {row['limitKg']:.2f} kg ({row['marginKg']:+.2f} kg)"))
        elif row["status"] == "open":
            unmet.append(dict(kind="weight", status="open", text=f"Weight limit {name} is open. {row['reason']}"))
    stray = sorted(set(mass["unweighed"]) - inputs.members(("service",)))
    if stray:
        unmet.append(dict(kind="weight", text="The mass record lists unweighed robot solids: " + ", ".join(stray)))
    return dict(totalKg=mass["totalKg"], rangeKg=mass["rangeKg"], notRobotWeight=excluded, **official), unmet


def motion_power(inputs, motion, found, floor):
    """(the verdict row, unmet rows) of one motion's electrical record."""
    drives, bus = found["drives"], found["bus"]
    need = {name: d["motorV"]["range"][1] for name, d in drives.items()}
    governs = max(need, key=need.get) if need and max(need.values()) > floor else "minBusV"
    required = max([floor, *need.values()])
    low = bus["volts"]["range"][0]
    clamped = sorted(name for name, d in drives.items() if d["clamped"])
    moved = sorted({n for d in drives.values() for n in d.get("unweighed", [])} - inputs.members(("service",)))
    row = dict(status="pass", busV=bus["volts"]["range"], loadA=bus["loadA"]["range"], requiredV=required, governs=governs, marginV=low - required,
               clamped=clamped, drives={name: dict(currentA=d["currentA"], neededA=d["neededA"], limitA=d["limitA"], clamped=d["clamped"], motorV=d["motorV"])
                                        for name, d in drives.items()},
               alsoRunning=[dict(drive=r["drive"], busA=r["busA"]) for r in found.get("alsoRunning", [])])
    unmet = []
    if low < required:
        why = "minBusV" if governs == "minBusV" else "drive " + governs + "'s motor"
        unmet.append(dict(kind="voltage", motion=motion, text="%s: weak-pack bus %.2f V against %.2f V required by %s (%+.2f V)" % (motion, low, required, why, low - required)))
    for name in clamped:
        d = drives[name]
        unmet.append(dict(kind="voltage", motion=motion, text="%s: drive %s needs up to %.1f A per motor and is clamped at its %g A limit, so it cannot make its "
                                                              "torque" % (motion, name, d["neededA"]["range"][1], d["limitA"])))
    if moved:
        unmet.append(dict(kind="voltage", motion=motion, status="open", text=motion + " moves unweighed solids: " + ", ".join(moved)))
    if any(r.get("status", "fail") == "fail" for r in unmet):
        row["status"] = "fail"
    return row, unmet


def electrical(inputs, results):
    """(the verdict's electrical field, unmet rows) from every powered motion's electrical record."""
    floor, rows, unmet = inputs.requirements.get("minBusV"), {}, []
    statement = None
    for case in inputs.cases:
        found = results.get(("electrical", case["id"]))
        if found is None:
            continue
        rows[case["id"]], more = motion_power(inputs, case["id"], found, floor)
        unmet += more
        statement = found.get("conservative")
    return dict(minBusV=floor, motions=rows, conservative=statement), unmet
