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


def _drive_moving_kg(drive):
    mk = drive.get("movingKg") if isinstance(drive, dict) else None
    if isinstance(mk, (int, float)) and not isinstance(mk, bool):
        return float(mk)
    if isinstance(mk, dict) and isinstance(mk.get("value"), (int, float)) and not isinstance(mk.get("value"), bool):
        return float(mk["value"])
    return None


def cargo(inputs, results):
    """(the verdict's cargo field or None, unmet rows) from the kernel cargo record and whole-robot drive mass."""
    cap_premises = [
        p for p in inputs.premises
        if isinstance(p.get("observes"), str) and (p["observes"] == "storage.capacity" or p["observes"].startswith("storage.capacity."))
    ]
    found = results.get(("cargo",))
    if found is None:
        if not cap_premises:
            return None, []
        unmet = [dict(kind="cargo", status="open", text="Storage capacity premise is declared, but design.cargo is missing from design.json")]
        return dict(status="open", capacity=None, packedCapacityEstimate=None, passagesOk=None, payloadMassOk=None), unmet
    unmet = []
    if not found.get("bayEnvelopeOk", True):
        unmet.append(dict(kind="cargo", text="Cargo bay geometry extends outside the stowed robot envelope: " + ", ".join(str(v) for v in found.get("bayEnvelopeViolations", []))))
    if not found.get("ignoreAuditOk", True):
        unmet.append(dict(kind="cargo", text="Cargo ignoreSolids lists structural/non-payload parts: " + ", ".join(str(v) for v in found.get("invalidIgnoredSolids", []))))
    if not found.get("passagesOk", True):
        clr = found.get("minPassageClearanceMm")
        narrow = found.get("pieceNarrowMm")
        clr_s = f"{clr:.2f}" if isinstance(clr, (int, float)) else str(clr)
        narrow_s = f"{narrow:.2f}" if isinstance(narrow, (int, float)) else str(narrow)
        unmet.append(dict(kind="cargo", text=f"Cargo passage envelope clearance ({clr_s} mm) < 0 (piece narrow dim {narrow_s} mm)"))
    if found.get("bayBlocked", False):
        unmet.append(dict(kind="cargo", text="Cargo storage bay is blocked by non-ignored solids: " + ", ".join(str(v) for v in found.get("bayBlockages", []))))
    if not found.get("bayContainmentOk", True):
        details = found.get("bayContainmentFailures") or []
        suffix = ": " + "; ".join(str(v) for v in details) if details else ""
        unmet.append(dict(kind="cargo", text="Cargo storage bay lacks physical floor or perimeter containment walls" + suffix))
    launch_ok = found.get("launchClearanceOk", True)
    launch_failures = list(found.get("launchClearanceFailures") or [])
    if not launch_ok:
        detail = "; ".join(str(v) for v in launch_failures) or "projectile sweep intersects robot solids"
        unmet.append(dict(
            kind="cargo",
            text="Launch-cone self-clearance: " + detail,
            limit="every ranged launch port clears non-launcher robot solids across its full yaw and elevation sweep",
            found=detail,
        ))
    if not found.get("payloadMassOk", True):
        mod_raw = found.get("modeledPayloadMassKg")
        mod_mass = mod_raw.get("value") if isinstance(mod_raw, dict) else mod_raw
        exp_raw = found.get("expectedFullLoadKg")
        exp_mass = exp_raw.get("value") if isinstance(exp_raw, dict) else exp_raw
        unmet.append(dict(kind="cargo", text=f"Modeled payload group mass ({mod_mass} kg) is below expected full cargo load ({exp_mass} kg)"))
    cap = found.get("capacity")
    packed = found.get("packedCapacityEstimate")
    packed_grid = found.get("packedGridCount")
    if isinstance(cap, (int, float)) and isinstance(packed_grid, (int, float)) and packed_grid < cap:
        unmet.append(dict(kind="cargo", text=f"Cargo bay discrete packing fits at most {int(packed_grid)} piece(s) vs claimed capacity {int(cap)}"))
    if not found.get("capacityOk", True) or (isinstance(cap, (int, float)) and isinstance(packed, (int, float)) and packed < cap):
        unmet.append(dict(kind="cargo", text=f"Cargo bay holds at most {packed} piece(s) conservatively vs claimed capacity {cap}"))
    dry = (found.get("dryInspectionMassKg") or {}).get("value")
    load = (found.get("expectedFullLoadKg") or {}).get("value")
    drive_checks = {}
    if isinstance(dry, (int, float)) and isinstance(load, (int, float)) and load > 0:
        req = 0.99 * (float(dry) + float(load))
        for name, drive in sorted((inputs.data.get("drives") or {}).items()):
            val = _drive_moving_kg(drive)
            if val is not None and val >= 0.5 * float(dry):
                ok = val >= req
                drive_checks[name] = dict(movingKg=val, requiredLoadedKg=round(float(dry) + float(load), 3), ok=ok)
                if not ok:
                    unmet.append(dict(kind="cargo", text=f"Drive {name} movingKg ({val:.2f} kg) is below loaded operating mass ({dry + load:.2f} kg)"))
    status = "fail" if any(r.get("status", "fail") == "fail" for r in unmet) else "open" if unmet else "pass"
    report = dict(
        found,
        status=status,
        driveMovingKgChecks=drive_checks,
        launchClearanceOk=bool(launch_ok),
        minLaunchClearanceMm=found.get("minLaunchClearanceMm"),
        launchPorts=list(found.get("launchPorts") or []),
        launchClearanceFailures=launch_failures,
    )
    return report, unmet
