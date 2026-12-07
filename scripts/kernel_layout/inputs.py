"""Read every input of a release and list everything wrong with it, each problem with the part of the design it belongs to.

The design source is the library's and holds everything physical: solids and their weight, groups, mounts, contacts,
motors and drives, the battery, poses and motions. The judgement file is the plugin's and holds none of those, and it names
no file: every file is where the structure says it is.

    {"schema": "agent-frc/layout-judgement@3", "issue": "...",
     "narrative": {"objectives": [{"objective", "disposition", "basis"}]},
     "rules": {...}, "purposes": {...}, "motions": {...},
     "cycle": [{"phase", "motions": [...]} | {"phase", "notApplicable"}],
     "control": {"motion", "displaced", "moving", "offsetMm", "basis"},
     "attachment": {...}, "interactions": {...}, "missionCases": [...], "risks": [...], "scopeGuidelines": {...}}

The weight limits are the manual's, in the newest rules folder (limits.weight_limits); what the team decides, the minimum bus
voltage, is in cad/design-criteria.json. Judging one thing is stopped only by the problems of the parts it needs.
"""
from contextlib import redirect_stdout
from dataclasses import dataclass, field
import io
from types import SimpleNamespace

from . import limits, missions, premises, rules, stages
from .files import named, read
from .project import Project

SCHEMA = "agent-frc/layout-judgement@3"
INSTALL = "pip install --upgrade git+https://github.com/ehartye/frc-design-kernel"
ROLES = ("structure", "bumper", "drive", "battery", "mechanism", "payload", "service", "other", "fixture")
# Group roles that are not physical robot parts: game pieces, and service gauges or clearance envelopes.
NOT_ROBOT = ("payload", "service")
REQUIRED_ROLES = ("structure", "bumper", "drive", "battery", "mechanism", "payload")
# What belongs to the design source. A judgement file that carries one of these is refused, naming it.
SOURCE_KEYS = ("groups", "mounts", "contacts", "solids", "fixtures", "poses", "stages", "datum", "step", "design", "drives", "battery")
# Fields that named a file. Every file is where the structure says, so a judgement that names one is refused.
PATH_KEYS = ("source", "records", "requirements", "premises", "page")
KEYS = ("schema", "issue", "narrative", "rules", "purposes", "motions", "cycle", "control", "attachment", "interactions", "missionCases", "risks", "scopeGuidelines")
# The part of a design each entry of the structure belongs to.
PARTS = {"design": "source", "subsystems": "source", "parts": "source", "custom": "source", "trials": "source", "field": "source", "git": "all", "release": "all",
         "judgement": "judgement", "rules": "weight", "criteria": "criteria", "narrative": "narrative", "premises": "premises"}


def library():
    """The design library, or one message that says how to install it."""
    try:
        import frc_design_kernel
    except ImportError:
        raise ValueError("The design library frc-design-kernel is not installed in this Python. Install or update it with: " + INSTALL) from None
    return frc_design_kernel


class Problems:
    """Everything wrong with a release, each problem under the part of the design it belongs to."""

    def __init__(self, rows=()):
        self.rows = list(rows)

    def part(self, name):
        return Part(self, name)

    def of(self, needs=None):
        """The problems of the parts named (all of them when none is named), each once. A problem of all stops everything."""
        return list(dict.fromkeys(text for part, text in self.rows if needs is None or part == "all" or part in needs))


class Part:
    """The problems of one part, as the list a check appends to."""

    def __init__(self, problems, name):
        self.problems, self.name = problems, name

    def append(self, text):
        self.problems.rows.append((self.name, text))

    def extend(self, texts):
        for text in texts:
            self.append(text)


@dataclass
class Inputs:
    """One release as the judge reads it."""
    project: Project
    judgement: dict         # the judgement file as written
    design: object          # the library's loaded design source, or None
    floor: float | None     # minBusV of the design criteria
    limits: list | None     # the weight limits of the newest rules; None when they give none
    premises: list          # the accepted premises
    problems: Problems
    cases: list = field(default_factory=list)       # one record per motion: its purpose, rules and bindings, and the groups it moves
    groups: dict = field(default_factory=dict)      # {group: {role, members}}
    fixtures: set = field(default_factory=set)      # the names of the fixture solids
    roster: set = field(default_factory=set)        # every solid and fixture name
    mounts: list = field(default_factory=list)

    @property
    def data(self):
        return self.design.data

    @property
    def objectives(self):
        own = self.judgement.get("narrative")
        rows = own.get("objectives") if isinstance(own, dict) else None
        return rows if isinstance(rows, list) else []

    @property
    def rules_folder(self):
        return self.project.files.get("rulesFolder")

    def case(self, motion):
        return next(c for c in self.cases if c["id"] == motion)

    def members(self, roles):
        return {m for g in self.groups.values() if g["role"] in roles for m in g["members"]}


def source_groups(data, fixtures, problems):
    """{group: {role, members}} as the source states them. A role is one of the plugin's words."""
    groups = {}
    for name, entry in data["groups"].items():
        members = [s["name"] for s in [*data["solids"], *data["fixtures"]] if s["group"] == name]
        if not members:
            continue
        if entry.get("role") not in ROLES:
            problems.append("Group " + name + " in the design source has the role " + repr(entry.get("role")) + ". The judge reads one of: " + ", ".join(ROLES))
        elif entry["role"] == "fixture" and not set(members) <= fixtures:
            problems.append("Group " + name + " has the role fixture and holds a robot solid. List field parts under fixtures in the design source")
        groups[name] = dict(role=entry.get("role"), members=members)
    return groups


def unweighed(data, groups):
    """The robot solids no weight covers: no massKg or densityKgM3 of their own and no lump on their group. Service solids need none."""
    lumps = {g for g, entry in data["groups"].items() if "massKg" in entry}
    return sorted(s["name"] for s in data["solids"] if groups.get(s["group"], {}).get("role") not in ("service",)
                  and "massKg" not in s and "densityKgM3" not in s and s["group"] not in lumps)


def judgement_file(project, problems):
    """The judgement file, read and checked at its top level: {} when it cannot be read."""
    path, part = project.path("judgement"), problems.part("judgement")
    if path is None:
        return {}
    raw = read(path)
    if not (isinstance(raw, dict) and raw.get("schema") == SCHEMA and named(raw.get("issue"))):
        part.append("A judgement file has schema " + SCHEMA + " and an issue name")
        return raw if isinstance(raw, dict) else {}
    paths = [key for key in PATH_KEYS if key in raw] + (["narrative.file"] if isinstance(raw.get("narrative"), dict) and "file" in raw["narrative"] else [])
    if paths:
        part.append("The judgement file holds no paths: remove " + ", ".join(paths) + ". Every file is where the project structure says")
    stray = sorted(set(raw) & set(SOURCE_KEYS))
    if stray:
        part.append("The judgement file holds no geometry or motion. Move " + ", ".join(stray) + " to the design source, or remove "
                    + ("it" if len(stray) == 1 else "them") + ": the judge reads groups, mounts, poses and motions from the source")
    unknown = sorted(set(raw) - set(KEYS) - set(SOURCE_KEYS) - set(PATH_KEYS))
    if unknown:
        part.append("The judgement file has no field " + ", ".join(unknown) + "; it holds " + ", ".join(KEYS))
    return raw


def design_of(project, problems):
    """The library's design, loaded and its motions checked against their joints' travel; None when it does not load."""
    path, part = project.path("design"), problems.part("source")
    if path is None:
        return None
    kernel = library()
    from frc_design_kernel import cli
    try:
        design = kernel.load(path, field=project.field)
        with redirect_stdout(io.StringIO()):
            cli.validate(SimpleNamespace(source=path, field=project.field))     # joint travel and stated end poses; nothing is built
        return design
    except (ValueError, OSError) as problem:
        part.append("The design source does not load: " + str(problem))
        return None


def battery(design, cases, problems):
    """A battery for every powered motion."""
    powered = sorted(c["id"] for c in cases if c["powered"])
    if powered and not design.data.get("battery"):
        problems.append("Give the design source a battery: " + (", ".join(powered[:-1]) + " and " + powered[-1] if len(powered) > 1 else powered[0])
                        + " draw" + ("" if len(powered) > 1 else "s") + " from it")


def load(project):
    """Read everything. Nothing is refused here: what is wrong is listed under the part of the design it belongs to."""
    problems = Problems((PARTS[entry], text) for entry, text in project.problems)
    raw = judgement_file(project, problems)
    floor = limits.criteria(project.path("criteria"), problems.part("criteria"))
    listed = limits.weight_limits(read(project.path("rules")), problems.part("weight")) if project.path("rules") else None
    premises.objectives(raw, problems.part("narrative"))
    design = design_of(project, problems)
    inputs = Inputs(project=project, judgement=raw, design=design, floor=floor, limits=listed, premises=[], problems=problems)
    if design is None:
        return inputs
    data = design.data
    inputs.fixtures = {s["name"] for s in data["fixtures"]}
    inputs.groups = source_groups(data, inputs.fixtures, problems.part("source"))
    inputs.roster = {m for g in inputs.groups.values() for m in g["members"]}
    inputs.mounts = [dict(group=m["group"], on=m["on"], pointMm=m["atMm"], basis=m.get("note"), **({"member": m["member"]} if "member" in m else {})) for m in data["mounts"]]
    inputs.premises = premises.read_all(project, inputs.groups, problems.part("premises"))
    inputs.cases = rules.cases(raw, data, inputs.roster, inputs.members(("payload",)), problems)
    battery(design, inputs.cases, problems.part("electrical"))
    stages.moving(inputs)
    stages.checked(inputs, problems)
    missions.checked(inputs, problems)
    return inputs
