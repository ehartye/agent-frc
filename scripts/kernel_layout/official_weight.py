"""Submit the layout's accounted inspection mass to the selected native game evaluator."""
from fractions import Fraction
from importlib import util
import json
from pathlib import Path
import re
import subprocess
import sys
import sysconfig

from game_model import Basis, Blank, EventKind, Per, Stage, Thing, ThingKind, Unbounded
from game_model.answer_values import trace
from game_model.answers import season_family
from game_model.batch import player, variants
from game_model.comply import Claim, check_robot
from game_model.installed import load_installed
from game_model.needed import NEEDS, answering
from game_model.quantities import Mass
from game_model.serial import encode
from game_model.snapshots import read_snapshot
from game_model.vocab_select import PartRole

from .files import named, read, require

ROBOT_MASS = next(need for need in NEEDS if need.what == "robot mass")
SETUP = Path(__file__).resolve().parents[1] / "check-environment.mjs"
REVISION = re.compile(r"[0-9a-f]{40}")
PART_GROUP_ROLES = {PartRole.BATTERY: "battery", PartRole.BUMPERS: "bumper"}


def verify_running_kernel():
    """The active layout process must import the same installed packages as the setup probe."""
    packages = Path(sysconfig.get_path("purelib")).resolve()
    for package in ("frc_design_kernel", "game_model"):
        spec = util.find_spec(package)
        expected = (packages / package).resolve()
        actual = [] if spec is None else [Path(path).resolve() for path in spec.submodule_search_locations or ()]
        require(actual == [expected], f"The running layout imports {package} outside the prepared kernel. "
                "Use the prescribed game runtime and the ordinary preliminary-check command.")


def prepared_revision(expected):
    """Use the existing setup verifier and prove it covers this exact interpreter."""
    require(isinstance(expected, str) and REVISION.fullmatch(expected),
            "Pin kernelRevision in the kickoff game selection to the prepared game runtime.")
    opened = subprocess.run(["node", str(SETUP), "--task", "game-model", "--python", sys.executable],
                            capture_output=True, encoding="utf-8", timeout=40, check=False)
    if not opened.stdout:
        raise ValueError("Cannot verify the prepared game runtime: " + opened.stderr.strip())
    report = json.loads(opened.stdout)
    model = report["gameModel"]
    if opened.returncode != 0 or not report["ready"]:
        raise ValueError(model["detail"] + " " + " ".join(step["action"] for step in report["nextSteps"]) +
                         " Then run preliminary-check with that runtime's Python.")
    actual = model["provenance"]["revision"]
    require(actual == expected, f"The kickoff game selects kernel {expected}; the prepared runtime is {actual}. "
            "Use the prescribed game setup and accept a current kickoff selection before checking the design.")
    verify_running_kernel()
    return actual


def has_selection(doc):
    return isinstance(doc, dict) and sum(named(doc.get(key)) for key in ("season", "snapshot", "seasonPack")) == 1


def prepare(inputs):
    """Resolve the existing kickoff selection before running any layout measurement."""
    selection = read(inputs.game_file)
    require(has_selection(selection), "The kickoff game selection needs an installed season or native invented snapshot.")
    events = selection.get("events", [])
    require(isinstance(events, list) and all(named(event) for event in events) and len(events) == len(set(events)),
            "Give the kickoff game selection distinct native EventKind IDs.")
    chosen = selection.get("reading")
    require(chosen is None or named(chosen), "Choose a named native reading in the kickoff game selection.")
    authority = dict(selection=inputs.game_file.relative_to(inputs.root).as_posix(), events=events)
    if named(selection.get("season")):
        authority["kernelRevision"] = prepared_revision(selection.get("kernelRevision"))
        game = load_installed(selection["season"])
        authority["season"] = game.name
    elif named(selection.get("seasonPack")):
        local = Path(selection["seasonPack"])
        pack_dir = (inputs.game_file.parent / local).resolve()
        snapshot = pack_dir / "snapshot.json"
        require(not local.is_absolute() and pack_dir.is_relative_to(inputs.root) and snapshot.is_file(),
                "Name the local seasonPack directory relative to the kickoff game selection, inside the project, holding snapshot.json.")
        game = read_snapshot(snapshot)
        authority["seasonPack"] = pack_dir.relative_to(inputs.root).as_posix()
        revision = selection.get("kernelRevision")
        authority["kernelRevision"] = prepared_revision(revision) if revision is not None else None
    else:
        local = Path(selection["snapshot"])
        snapshot = (inputs.game_file.parent / local).resolve()
        require(not local.is_absolute() and snapshot.is_relative_to(inputs.root) and snapshot.is_file(),
                "Name the invented native snapshot relative to the kickoff game selection, inside the project.")
        game = read_snapshot(snapshot)
        authority["snapshot"] = snapshot.relative_to(inputs.root).as_posix()
        revision = selection.get("kernelRevision")
        authority["kernelRevision"] = prepared_revision(revision) if revision is not None else None
    authority.update(edition=season_family(game)["documents"], reading=chosen)
    read_as = [(reading, model) for reading, model in variants(game) if chosen is None or reading == chosen]
    require(bool(read_as), "The selected native reading does not exist in the kickoff game.")
    checked = []
    for reading, model in read_as:
        event_kinds = {event.id: event for event in model.of_type(EventKind)}
        require(set(events) <= set(event_kinds), "Choose native EventKind IDs for the selected game: " +
                (", ".join(sorted(event_kinds)) or "none"))
        checked.append((reading, model, tuple(event_kinds[event] for event in events), accounting(model, inputs)))
    return authority, checked


def accounting(model, inputs):
    """Bind only explicitly identified robot parts to their stated physical groups."""
    result = {}
    for key, evidence in inputs.requirements["massAccounting"].items():
        try:
            part = player(model, PartRole[key]) if key in PartRole.__members__ else model.get(key)
        except (ValueError, KeyError) as error:
            raise ValueError(f"Cannot resolve mass accounting for {key}: {error}") from None
        require(isinstance(part, Thing) and part.kind is ThingKind.ROBOT_PART,
                f"Mass accounting for {key} must name a native robot part.")
        require(part.id not in result, f"Mass accounting repeats the same native part through {key}.")
        result[part.id] = dict(evidence, binding=key)
        group_roles = {PART_GROUP_ROLES[role] for role in part.roles if role in PART_GROUP_ROLES}
        if group_roles:
            wanted = {name for name, group in inputs.groups.items() if group["role"] in group_roles}
            if set(evidence["groups"]) != wanted:
                required = ", ".join(sorted(wanted)) or "no groups (absence)"
                result[part.id]["problem"] = (f"Correct massAccounting for {key}. Its native part roles require "
                                              f"the complete modeled group set: {required}.")
    return result


def observation(row, groups, bindings):
    """The worst end of the drawn mass range for a supported whole-robot inspection scope."""
    if (not isinstance(row.subject, Thing) or row.subject.kind is not ThingKind.ROBOT or row.subject.leaves_out
            or row.when != (Stage.INSPECTION,) or row.basis is not Basis.MEASURED or row.reference is not Blank.NOT_APPLICABLE
            or not isinstance(row.most, Mass) or not isinstance(row.least, Unbounded) or row.or_meets
            or any(not isinstance(part, Thing) or part.kind is not ThingKind.ROBOT_PART for part in row.excludes)
            or row.per not in ((Per.EACH_ITEM,), (Per.EACH_ROBOT,))):
        return None, {}, "The mass check needs evidence for a different native scope or bound."
    if row.conditions:
        return None, {}, "The mass check needs evidence for its native conditions."
    missing = [part.id for part in row.excludes if part.id not in bindings]
    if missing:
        return None, {}, "Bind the excluded parts in massAccounting: " + ", ".join(missing)
    excluded = {part.id: bindings[part.id] for part in row.excludes}
    invalid = [part["problem"] for part in excluded.values() if "problem" in part]
    if invalid:
        return None, {}, " ".join(invalid)
    left = [group for part in excluded.values() for group in part["groups"]]
    if len(left) != len(set(left)) or not set(left) <= set(groups):
        return None, {}, "Bind each excluded part to its own measured groups."
    counted = sorted(set(groups) - set(left))
    if not counted:
        return None, {}, "The drawing has no accounted groups of robot mass in this scope."
    low, high = [sum(Fraction(str(groups[group]["rangeKg"][i])) for group in counted) for i in (0, 1)]
    claim = Claim(subject=row.subject.id, measure=row.measure, value=Mass(high, "kg"), basis=Basis.MEASURED,
                  when=(Stage.INSPECTION.name,), per=(row.per[0].name,), excludes=tuple(excluded))
    source = dict(rangeKg=[float(low), float(high)], countedGroups=counted, excludesGroups=left, accounting=excluded)
    return claim, source, None


def claim_input(claim):
    """The exact native robot CLI Claim input form."""
    return dict(subject=claim.subject, measure=claim.measure.name, value=[str(claim.value.si), "kg"],
                basis=claim.basis.name, when=list(claim.when), per=list(claim.per),
                reference=claim.reference, excludes=list(claim.excludes))


def check(inputs, groups, prepared):
    """Report native findings for each required inspection weight rule and separate evidence coverage."""
    authority, readings = prepared
    limits, claims = [], []
    for reading, model, events, bindings in readings:
        rows = answering(model, ROBOT_MASS)
        observations = {row.id: observation(row, groups, bindings) for row in rows}
        native = {found.rule: found for found in check_robot(
            model, [claim for claim, _, _ in observations.values() if claim is not None], events)}
        for row in rows:
            found = native[row.id]
            claim, source, missing = observations[row.id]
            reason = missing or found.detail
            if row.events and not events:
                reason = "Select the applicable native event kind in the kickoff game selection."
            applicable = found.status != "DOES_NOT_APPLY"
            supported = claim is not None and (not row.events or bool(events))
            status = ("not applicable" if not applicable else
                      found.status.lower() if supported and found.status in ("PASS", "FAIL") else "open")
            range_fields = dict(rangeKg=None, excludesGroups=[])
            range_fields.update(source)
            limits.append(dict(name=row.label, rule=row.id, reading=reading, status=status, nativeStatus=found.status,
                               detail=found.detail, coverage="accounted" if supported else "open", reason=reason,
                               limitKg=float(row.most.si) if isinstance(row.most, Mass) else None, **range_fields,
                               margin=encode(found.margin) if found.margin is not None else None,
                               marginKg=float(found.margin.si) if found.margin is not None else None,
                               basis="Drawn mass range at inspection from the layout's measured mass record",
                               source=trace(row)))
            if claim is not None:
                claims.append(dict(rule=row.id, reading=reading, claim=claim_input(claim),
                                   source=dict(criteria=inputs.criteria_file.relative_to(inputs.root).as_posix(),
                                               measurement="measurements/mass.drawn.json", **source)))
        if not rows:
            limits.append(dict(name="Inspection mass", rule=None, reading=reading, status="open", nativeStatus=None,
                               rangeKg=None, limitKg=None, marginKg=None, excludesGroups=[],
                               reason="The native game supplies no supported inspection mass rule for this reading."))
    return dict(authority=authority, claims=claims, limits=limits)
