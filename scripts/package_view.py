"""Build the review page beside the judgement from one issued physical capture and the authored page file.

    design preliminary-page PROJECT JUDGEMENT [--latest-draft] [--check] [--quiet]

The page displays the last passing issued capture, or the latest capture for a design awaiting its first pass.
The page is review.html, created once from the stock template, with a generated review-scene.json.gz.
With --check the command compares the scene with this review and writes nothing.

The page file holds only words and display choices, and it never reaches the verdict. The judgement file names it as
page: {file}. Every field is optional, and a solid with no entry shows its name, its group and its note from the source:

    {"schema": "agent-frc/review-page@1", "title": "...", "context": "...", "architecture": "...", "focus": "...",
     "notes": ["..."], "links": [{"label", "href"}], "alliance": "blue", "opening": "<motion>",
     "phases": {"<phase>": {"title": "...", "headline": true}},
     "solids": {"<solid>": {"name", "subsystem", "description", "category", "material"}},
     "cutaway": {"label": "...", "hides": ["<fixture>"], "outline": [[x, y, z], ...]}}

Each driven motion uses its issued nominal duration and shows the travel, peak current and bus voltage from the
electrical measurement.
"""
import argparse
import gzip
import hashlib
import json
import math
from pathlib import Path
import sys

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)
import re
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
import zlib

from atomic_file import write_atomic
from kernel_layout.files import digest, named, read, reference, require

CONTROL_ID = "package-displacement-control"
SCENE_SCHEMA = "agent-frc/preliminary-review-scene@2"
PAGE_SCHEMA = "agent-frc/review-page@1"
TEMPLATE = Path(__file__).resolve().parents[1] / "templates/preliminary-review/review.html"
PAGE_NAME, SCENE_FILE = "review.html", "review-scene.json.gz"
UNITS = "Millimetres in the design source frame; kg, A, V"
PAGE_KEYS = ("schema", "title", "context", "architecture", "focus", "notes", "links", "alliance", "opening", "phases", "solids", "cutaway", "fieldTransformMm", "fieldXform")
SOLID_KEYS = ("name", "subsystem", "description", "category", "material", "overlayHiddenWhenFieldGlb")
ROLE_COLOURS = {"drive": "mechanism", "payload": "game-piece", "battery": "electrical", "other": "reference", "service": "reserved-space"}
NOT_ROBOT = ("payload", "service")
METRIC = dict(metric="Minimum surface gap; positive overlap volume", units="mm, mm³")


def _round(values, places):
    return [round(v, places) + 0.0 for v in values]


def scene_payload(scenes):
    """Store each distinct tessellation once; cases keep only per-frame placements."""
    meshes, index, known, cases = [], {}, {}, []
    for case in scenes:
        bodies = {}
        for name, body in sorted(case["bodies"].items()):
            # A tessellation shared between cases is the same list; it is rounded and compared once.
            shared = (id(body["vertices"]), id(body["triangles"]))
            if shared not in known:
                mesh = dict(v=[_round(p, 4) for p in body["vertices"]], f=[list(t) for t in body["triangles"]])
                key = json.dumps(mesh, sort_keys=True, separators=(",", ":"))
                if key not in index:
                    index[key] = len(meshes)
                    meshes.append(mesh)
                known[shared] = index[key]
            bodies[name] = dict(mesh=known[shared], matrices=[_round(m, 7) for m in body["matrices"]])
        cases.append(dict(id=case["id"], bodies=bodies))
    return meshes, cases


def safe_href(href):
    """A link the review may follow: relative to the release page without a scheme, or https with a host."""
    parts = urlsplit(href) if isinstance(href, str) else None
    return bool(parts) and not re.search(r"[\x00-\x20\x7f\\]", href) and (
        parts.scheme == "https" and bool(re.fullmatch(r"[A-Za-z0-9.-]+", parts.netloc))
        or not parts.scheme and not parts.netloc and not href.startswith("/") and ":" not in href.split("/")[0])


def _mat16_ok(value):
    return (
        isinstance(value, list) and len(value) == 16
        and all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) for v in value)
    )


def page_file(root, ref, motions, solids, fixtures):
    """(the page file, its pin) or ({}, None) when the judgement names none. Refuses a page file the page cannot use, naming it."""
    from kernel_layout.stages import PHASES
    if ref is None:
        return {}, None
    problems = []
    path = reference(root, ref, "page", problems)
    require(not problems, "Refused the page: " + "; ".join(problems))
    name, page = path.name, read(path)
    require(isinstance(page, dict) and page.get("schema") == PAGE_SCHEMA, name + " has schema " + PAGE_SCHEMA)
    for key in sorted(set(page) - set(PAGE_KEYS)):
        problems.append(name + " has no field " + key + "; it holds " + ", ".join(PAGE_KEYS))
    for key in ("title", "context", "architecture", "focus", "alliance"):
        if key in page and not named(page[key]):
            problems.append(name + ": give " + key + " as words")
    if "notes" in page and not (isinstance(page["notes"], list) and all(named(n) for n in page["notes"])):
        problems.append(name + ": notes is a list of sentences")
    if not (isinstance(page.get("links", []), list) and all(isinstance(k, dict) and set(k) == {"label", "href"} and named(k["label"]) and safe_href(k["href"])
                                                          for k in page.get("links", []))):
        problems.append(name + ": links holds {label, href} with relative or https links")
    if "opening" in page and page["opening"] not in motions:
        problems.append(name + ": opening names " + str(page["opening"]) + ", which is not a motion of the design source")
    phases = page.get("phases", {})
    if not (isinstance(phases, dict) and set(phases) <= set(PHASES) and all(isinstance(v, dict) and set(v) <= {"title", "headline"} and named(v.get("title", "x"))
                                                                          and isinstance(v.get("headline", True), bool) for v in phases.values())):
        problems.append(name + ": phases maps a phase of the cycle (" + ", ".join(PHASES) + ") to {title, headline}")
    labels = page.get("solids", {})
    if not isinstance(labels, dict):
        problems.append(name + ": solids maps a solid of the design source to {" + ", ".join(SOLID_KEYS) + "}")
        labels = {}
    for solid, entry in sorted(labels.items()):
        if solid not in solids:
            problems.append(name + ": solids names " + solid + ", which is not a solid or fixture of the design source")
        elif not (isinstance(entry, dict) and set(entry) <= set(SOLID_KEYS)
                  and all(isinstance(v, bool) if k == "overlayHiddenWhenFieldGlb" else named(v) for k, v in entry.items())):
            problems.append(name + ": solids." + solid + " holds words for name, subsystem, description, category, material or boolean overlayHiddenWhenFieldGlb")
    if "fieldTransformMm" in page and not _mat16_ok(page["fieldTransformMm"]):
        problems.append(name + ": fieldTransformMm must be a 16-element array of finite numbers")
    if "fieldXform" in page:
        fx = page["fieldXform"]
        if not (isinstance(fx, dict) and all(k in motions and _mat16_ok(v) for k, v in fx.items())):
            problems.append(name + ": fieldXform must map motion IDs to 16-element arrays of finite numbers")
    cut = page.get("cutaway")
    if cut is not None and not (isinstance(cut, dict) and named(cut.get("label")) and isinstance(cut.get("hides"), list) and set(cut["hides"]) <= fixtures
                                and set(cut) <= {"label", "hides", "outline"}):
        problems.append(name + ": cutaway needs a label and the fixtures it hides")
    require(not problems, "Refused the page: " + "; ".join(problems))
    return page, dict(file=path.relative_to(root).as_posix(), sha256=digest(path))


def _colour(palette, category, role, alliance, fixture):
    """A body's viewing colour: its own category, else the field colour for a fixture, the alliance colour for a bumper, then its role."""
    own = palette.get(category) or palette.get(role)
    if not own and fixture:
        own = palette.get("field")
    if not own and role == "bumper":
        own = palette.get("bumper-" + alliance)
    return own or palette.get(ROLE_COLOURS.get(role, "")) or palette.get("reference") or "#8a9199"


def bodies_of(inputs, assembly, volumes, palette):
    """Every solid and fixture's issued physical record and default display labels."""
    data = inputs.data
    motors = {}
    for name, drive in sorted((data.get("drives") or {}).items()):
        if drive.get("motorSolid"):
            motors.setdefault(drive["motorSolid"], []).append(name)
    lumps = {g for g, entry in data["groups"].items() if "massKg" in entry}
    out = {}
    for name, solid in assembly.solids.items():
        role, fixture = inputs.groups[solid.group]["role"], solid.fixture
        category = "field" if fixture and role != "payload" else role
        volume = volumes.get(name)
        out[name] = dict(name=name, category=category, role=role, color=_colour(palette, category, role, "blue", fixture).lower(),
                         subsystem=solid.group, motionGroup=solid.group, material=None,
                         volumeMm3=None if volume is None else round(volume, 3), closed=volume is not None, fixture=fixture,
                         description=solid.note or None, massKg=solid.mass_kg,
                         massRangeKg=list(solid.mass_range_kg) if solid.mass_range_kg else None,
                         massFrom=solid.mass_from or ("group" if solid.group in lumps else None),
                         massExcluded="Field fixture; not robot weight" if fixture else "Not robot weight (" + role + ")" if role in NOT_ROBOT else None,
                         motorOf=motors.get(name, []))
        mounts = [dict(on=m["on"], pointMm=list(m["atMm"]), basis=m.get("note") or "") for m in data["mounts"] if m.get("member") == name]
        if mounts:
            out[name]["mounts"] = mounts
    return out


def results_of(rows):
    """A clearance record's kept pairs as the page lists them: failing, open, or near and clear."""
    out = []
    for r in rows:
        status = "fail" if r["proven"] and r["closerThanMinGap"] else "pass" if r["proven"] else "open"
        row = dict(pair=list(r["pair"]), status=status, method=r.get("method"))
        if r.get("t") is not None and r.get("gapMm") is not None:
            row["witness"] = dict(t=r["t"], gapMm=r["gapMm"], volumeMm3=r.get("overlapMm3") or 0)
        elif r.get("unresolved"):
            row["witness"] = list(r["unresolved"])
        if r.get("lowerBoundMm") is not None:
            row["lowerBoundMm"] = r["lowerBoundMm"]
        out.append(row)
    return out


def start_of(entry):
    start = entry.get("from")
    return "Where " + start["after"] + " ends" if isinstance(start, dict) else "Pose " + start if start else "As drawn"


def environment(inputs, case):
    present = sorted(inputs.fixtures - set(case["absent"]))
    return ("Field fixtures: " + ", ".join(present)) if present else "Robot only, floor at Z = 0"


def basis_of(entry):
    drives = sorted(entry.get("drive") or {})
    return entry.get("note") or ("Driven by " + ", ".join(drives) if drives else "Moved by " + str(entry.get("by")))


def limiting(row, record):
    """(pair, time, value, method) of a judged motion: its worst failing pair, its first open pair, or its closest one."""
    methods = {frozenset(r["pair"]): r.get("method") for r in record["result"]["pairs"]}
    if row["failing"]:
        w = min(row["failing"], key=lambda r: (r["gapMm"], -r["overlapMm3"]))
    elif row["open"]:
        w = row["open"][0]
        return w["pair"], None, {}, "Unresolved over t " + json.dumps(w["interval"]) + " at the search depth"
    else:
        w = row.get("closest")
    if not w:
        return None, None, None, "Every pair stays beyond the allowance in the broad phase"
    return list(w["pair"]), w["t"], dict(gapMm=w["gapMm"], volumeMm3=w.get("overlapMm3") or 0), methods.get(frozenset(w["pair"])) or "adaptive search"


def evidence_row(inputs, case, row, record):
    pair, t, value, method = limiting(row, record)
    entry = dict(case=case["id"], kind="nominal", purpose=case["purpose"], cause=case["cause"], result=row["status"], playable=True,
                 start=start_of(inputs.data["motions"][case["id"]]), groups=row["movingGroups"], environment=environment(inputs, case), **METRIC,
                 limitingPair=pair, limitingTime=t, limitingValue=value, allowanceMm=row["allowanceMm"], allowanceBasis=row["allowanceBasis"],
                 method=method, basis=basis_of(inputs.data["motions"][case["id"]]))
    if case.get("pathToleranceMm") is not None:
        entry["pathToleranceMm"] = case["pathToleranceMm"]
    for key in ("requiredContacts", "compression", "withdrawal"):
        if row.get(key):
            entry[key] = row[key]
    return entry


def control_row(inputs, verdict, case):
    control = verdict["control"]
    w = control.get("witness") or {}
    return dict(case=CONTROL_ID, kind="displaced control", purpose=case["purpose"], cause=case["cause"], expected="fail", playable=True,
                result="rejected as expected" if control["rejected"] else "not rejected",
                start=control["displaced"] + " displaced " + json.dumps(control["offsetMm"]) + " mm", groups=case["movingGroups"],
                environment=environment(inputs, case), **METRIC, limitingPair=w.get("pair"), limitingTime=w.get("t"),
                limitingValue=dict(gapMm=w["gapMm"], volumeMm3=w["overlapMm3"]) if w else None, allowanceMm=case["minGapMm"],
                allowanceBasis=case["allowanceBasis"], method="adaptive search", basis=control["basis"])


def motion_evidence(inputs, verdict, order, records):
    """The check list: each motion, the displaced control, and what no motion represents."""
    by_id = {c["id"]: c for c in inputs.cases}
    rows = [evidence_row(inputs, by_id[m], verdict["motions"][m], records[m]) for m in order]
    if verdict["control"]:
        rows.append(control_row(inputs, verdict, by_id[verdict["control"]["motion"]]))
    else:
        rows.append(dict(case=CONTROL_ID, kind="uncovered", result="missing", playable=False, note="The judgement file commissions no matched displaced control"))
    rows += [dict(case="objective: " + o["objective"], kind="uncovered", result=o["disposition"], playable=False, note=o.get("basis", ""))
             for o in verdict["narrative"]["objectives"] if o["disposition"] != "represented"]
    return rows


def animations(inputs, verdict):
    """One entry per phase of the cycle, playing its motions end to end; a motion outside the cycle plays alone."""
    purpose, placed, out = {c["id"]: c["purpose"] for c in inputs.cases}, set(), []
    for entry in verdict["cycle"]:
        motions = [m for m in entry.get("motions", []) if m not in placed]
        if not motions:
            continue
        placed.update(motions)
        out.append(dict(id=entry["phase"], title=entry["phase"].capitalize(),
                        mission=any(purpose[m] == "operating" for m in motions), cases=motions))
    taken = {a["id"] for a in out}
    for case in inputs.cases:
        if case["id"] not in placed:
            key = case["id"] if case["id"] not in taken else case["id"] + " (motion)"
            out.append(dict(id=key, title=case["id"], mission=False, cases=[case["id"]]))
    return out


def parked(inputs, records):
    """Every pair of robot solids that stays still in a motion: how many, those that overlap, those left unresolved."""
    robot, positive, unresolved, screened = inputs.roster - inputs.fixtures, {}, set(), set()
    for case in inputs.cases:
        still = sorted(robot - set(case["moved"]) - set(case["absent"]))
        screened.update((a, b) for i, a in enumerate(still) for b in still[i + 1:])
        for r in records[case["id"]]["result"]["pairs"]:
            pair = tuple(sorted(r["pair"]))
            if not set(pair) <= set(still):
                continue
            if r["proven"] and r["closerThanMinGap"] and (r.get("overlapMm3") or 0) > 0:
                positive[pair] = max(positive.get(pair, 0), round(r["overlapMm3"], 3))
            elif not r["proven"]:
                unresolved.add(pair)
    return dict(screenedPairs=len(screened), positive=[dict(pair=list(p), volumeMm3=v) for p, v in sorted(positive.items())],
                unresolved=[list(p) for p in sorted(unresolved)])


def weight_of(inputs, verdict, mass):
    from frc_design_kernel.source.sourced import span
    groups = {g: dict(massKg=row["massKg"], rangeKg=row["rangeKg"], members=inputs.groups.get(g, {}).get("members", []), extra=row.get("extra", []))
              for g, row in mass["groups"].items()}
    extra = [dict(name=e["name"], group=e["group"], rangeKg=list(span(e["massKg"])[1:]), note=e.get("note")) for e in inputs.data.get("extraMass", [])]
    w = verdict["weight"]
    return dict(totalKg=w["totalKg"], rangeKg=w["rangeKg"], notRobotWeight=w["notRobotWeight"], unweighed=mass.get("unweighed", []), groups=groups,
                extraMass=extra, limits=w["limits"], authority=w["authority"])


def power_of(inputs, verdict, order, electrical):
    """Each powered motion: every running drive's current and the motor voltage it needs, and the bus under all of them."""
    source, motions = inputs.data.get("drives") or {}, []
    members = lambda name: [source[name]["motorSolid"]] if source.get(name, {}).get("motorSolid") in inputs.roster else []
    for m in [m for m in order if m in verdict["electrical"]["motions"]]:
        row, found = verdict["electrical"]["motions"][m], electrical[m]
        drives = [dict(drive=name, motor=source[name].get("motor"), motorSolid=source[name].get("motorSolid"), count=d["count"], group=d["group"], kind=d["kind"],
                       change=d["change"], unit="°" if d["kind"] == "rotation" else "mm", currentA=d["currentA"]["range"], neededA=d["neededA"]["range"],
                       limitA=d["limitA"], motorV=d["motorV"]["range"], clamped=d["clamped"], busA=d["busA"]["range"], members=members(name))
                  for name, d in sorted(found["drives"].items())]
        also = [dict(drive=r["drive"], busA=r["busA"]["range"], members=members(r["drive"])) for r in found.get("alsoRunning", [])]
        bus = found["bus"]
        motions.append(dict(motion=m, status=row["status"], busV=row["busV"], loadA=row["loadA"], requiredV=row["requiredV"], governs=row["governs"],
                            marginV=row["marginV"], clamped=row["clamped"], openCircuitV=bus["openCircuitV"][1:], resistanceOhm=bus["resistanceOhm"][1:],
                            drives=drives, alsoRunning=also))
    return dict(minBusV=verdict["electrical"]["minBusV"], conservative=verdict["electrical"]["conservative"], motions=motions)


def return_criteria(verdict):
    conceptual = ["A represented narrative objective can no longer be represented by a motion",
                  *("Premise %s (%s) leaves %s · now %s" % (p["id"], p["unit"], json.dumps(p["criterion"]), p["status"]) for p in verdict["premises"])]
    return dict(preliminary=["A motion fails clearance, leaves an open interval or misses a required contact", "The displaced control is not rejected",
                             "A weight limit is exceeded at the high end of the weight range",
                             "A motion's weak-pack bus falls below minBusV or below a running drive's motor voltage", "A robot solid floats"],
                conceptual=conceptual)


def trial_replays(found, meshes, bodies, placed, palette):
    """The trial replays of the one animation list, from the library's trial records (kernel_layout.replays).

    found lists (replay, pieces) pairs: each piece a body with its display mesh, shared by every replay that draws it.
    The pieces and their meshes are appended to `bodies` and `meshes`; the replay rows are returned."""
    rows, mesh_index = [], {}
    for row, pieces in found:
        for use, mesh in pieces.items():
            key = hashlib.sha256(json.dumps(mesh, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
            if key not in mesh_index:
                mesh_index[key] = len(meshes)
                meshes.append(mesh)
            for member in [m for m in row["bodies"] if m == "piece: " + use or m.startswith("piece: " + use + " (")]:
                require(member not in placed or placed[member] == mesh_index[key], "Trial piece " + member + " is drawn with two shapes")
                placed[member] = mesh_index[key]
                bodies[member] = dict(name=member, category="game piece", role="payload", color=_colour(palette, "game piece", "payload", "blue", False).lower(),
                                      subsystem=None, motionGroup="trial piece", material=None, volumeMm3=None, closed=True, fixture=False,
                                      description="The trial's free piece, with the shape its record gives it; it moves as the run traced it",
                                      massKg=None, massRangeKg=None, massFrom=None, massExcluded="Game piece; not robot weight", motorOf=[])
        require(row["id"] not in {r["id"] for r in rows}, "Two trials replay under one ID: " + row["id"] + ". Name them apart")
        rows.append(dict(row, bodies={member: dict(mesh=placed[member], group=group) for member, group in sorted(row["bodies"].items()) if member in placed},
                         groups={name: [_round(m, 6) for m in series] for name, series in sorted(row["groups"].items())}))
    return rows


def north_star_of(verdict):
    """Build the optional Conceptual North Star scorecard & 3D envelope box from the verdict."""
    rows = [p for p in (verdict.get("premises") or []) if p.get("phase") == "conceptual-design"]
    env = verdict.get("envelope")
    if not rows and not env:
        return None
    box = {}
    for row in rows:
        obs = row.get("observes") or ""
        hi = (row.get("criterion") or {}).get("range", [None, None])[1] if isinstance((row.get("criterion") or {}).get("range"), list) else None
        if obs.startswith("envelope.") and hi is not None:
            box[obs.split(".", 1)[1]] = hi
    if not box and env:
        box = {k: env[k] for k in ("frameLengthMm", "frameWidthMm", "stowedHeightMm", "maxHeightMm", "maxReachMm") if k in env}
    return dict(
        waivedCount=sum(1 for r in rows if r.get("status") == "waived"),
        reopenCount=sum(1 for r in rows if r.get("status") == "reopen"),
        withinCount=sum(1 for r in rows if r.get("status") == "within"),
        envelopeBoxMm=box or None,
        measuredEnvelopeMm=env,
        rows=rows,
    )


def capture_layout(inputs, verdict):
    """Capture physical playback from the same loaded design and new records as the verdict."""
    from component_palette import resolve_palette
    from kernel_layout import measure, replays, view
    from kernel_layout.verdict import REQUIRED_ROLES
    root = inputs.root
    by_id, cycle = {c["id"]: c for c in inputs.cases}, [m for e in verdict["cycle"] for m in e.get("motions", [])]
    order = list(dict.fromkeys([m for m in cycle if m in by_id] + [c["id"] for c in inputs.cases]))
    record = lambda name: measure.read(inputs.records, name)
    slug = lambda s: re.sub(r"[^a-z0-9]+", "-", str(s).lower()).strip("-") or "x"
    clearances = {m: record("clearance.motion." + slug(m)) for m in order}
    electrical = {m: record(row["id"])["result"] for m in order for row in verdict["records"]["jobs"] if row["id"] == "electrical." + slug(m)}
    assembly, volumes = view.built(inputs)
    captured, volumes = view.scenes(inputs, assembly, volumes, order, verdict["control"])
    meshes, placed_cases = scene_payload(captured)
    palette = {k: v.lower() for k, v in resolve_palette(root).items()}
    bodies = bodies_of(inputs, assembly, volumes, palette)
    power = power_of(inputs, verdict, order, electrical)
    powered = {p["motion"]: p for p in power["motions"]}
    cases = []
    for placed in placed_cases:
        control = placed["id"] == CONTROL_ID
        m = verdict["control"]["motion"] if control else placed["id"]
        case, row = by_id[m], verdict["motions"][m]
        time, lines = view.readout(inputs, case, powered.get(m))
        shown = dict(id=placed["id"], label="Displaced control" if control else m + " (" + case["purpose"] + ")", kind="displaced control" if control else "nominal",
                     purpose=case["purpose"], cause=case["cause"], basis=verdict["control"]["basis"] if control else basis_of(inputs.data["motions"][m]),
                     status=("fail" if verdict["control"]["rejected"] else "pass") if control else row["status"], allowanceMm=case["minGapMm"],
                     bodies=placed["bodies"], removed=[], results=results_of(record("clearance.motion." + slug(m) + ".displaced." + slug(verdict["control"]["displaced"]))["result"]["pairs"]
                                                                             if control else clearances[m]["result"]["pairs"]), measure=lines)
        if time:
            shown["time"] = time
        cases.append(shown)
    first = {}
    for case in cases:
        for member, body in case["bodies"].items():
            first.setdefault(member, body["mesh"])
    narrative = verdict["narrative"]["file"]
    scene = dict(schema=SCENE_SCHEMA, issue=verdict["issue"], design=verdict["design"], title=None, context=None,
                 architecture=None, datum=inputs.data.get("frame"), units=UNITS, links=[], focus=None,
                 notes=None, cutaway=None,
                 sources=dict(design=dict(file=inputs.source.relative_to(root).as_posix(), sha256=inputs.design.sha256),
                              narrative=dict(file=narrative, sha256=digest(root / narrative)), page=None),
                 records=dict(folder=verdict["records"]["folder"], jobs=[dict(id=r["id"], file=r["file"], sha256=digest(inputs.records / r["file"]))
                                                                         for r in verdict["records"]["jobs"]],
                              trials=dict(file=(inputs.records / "trials.json").relative_to(root).as_posix(), sha256=digest(inputs.records / "trials.json"))
                              if (inputs.records / "trials.json").is_file() else None),
                 decision=dict(status=verdict["status"], firstUnmet=verdict["firstUnmet"]), unmet=verdict["unmet"], reopen=verdict["reopen"],
                 premises=verdict["premises"], palette=palette, meshes=meshes, bodies=bodies, cases=cases,
                 openingCase=order[0], animations=animations(inputs, verdict), parked=parked(inputs, clearances),
                 weight=weight_of(inputs, verdict, record("mass.drawn")["result"]), power=power,
                 required=[dict(role=role, ids=sorted(inputs.members((role,)))) for role in REQUIRED_ROLES],
                 narrativeReview=dict(source=dict(file=narrative, sha256=digest(root / narrative)), objectives=verdict["narrative"]["objectives"]),
                 motionEvidence=motion_evidence(inputs, verdict, order, clearances), returnCriteria=return_criteria(verdict),
                 interactions=verdict["interactions"], adjustments=verdict["adjustments"], attachment=verdict["attachment"])
    rows = trial_replays(replays.build(inputs), scene["meshes"], scene["bodies"], first, palette)
    if rows:
        scene["replays"] = rows
    ns = north_star_of(verdict)
    if ns is not None:
        scene["northStar"] = ns
    from kernel_layout import field_cad
    cargo = field_cad.cargo_summary(verdict)
    if cargo is not None:
        scene["cargo"] = cargo
    sha, _, _ = field_cad.resolve_field_cad(inputs)
    if sha:
        scene["fieldCadSha256"] = sha
        scene["fieldTransformMm"] = list(field_cad.DEFAULT_FIELD_TRANSFORM_MM)
    return dict(scene=scene, solids=sorted(inputs.roster), fixtures=sorted(inputs.fixtures))


def presented(root, reference_, capture, verdict):
    """Apply presentation-only choices to the already issued physical capture."""
    from component_palette import resolve_palette
    scene = capture["scene"]
    page, pin = page_file(root, reference_, verdict["motions"], set(capture["solids"]), set(capture["fixtures"]))
    palette = {k: v.lower() for k, v in resolve_palette(root).items()}
    alliance = page.get("alliance", "blue")
    require("bumper-" + alliance in palette, "The page's alliance needs a bumper colour in the component palette.")
    scene["palette"] = palette
    scene["sources"]["page"] = pin
    scene.update({key: page.get(key) for key in ("title", "context", "architecture", "focus", "notes", "cutaway")})
    scene["links"] = page.get("links", [])
    scene["openingCase"] = page.get("opening", scene["openingCase"])
    phases = {row["phase"] for row in verdict["cycle"] if row.get("motions")}
    for animation in scene["animations"]:
        if animation["id"] in phases:
            display = page.get("phases", {}).get(animation["id"], {})
            animation["title"] = display.get("title", animation["title"])
            animation["mission"] = display.get("headline", animation["mission"])
    for name, body in scene["bodies"].items():
        body.update(page.get("solids", {}).get(name, {}))
        body["color"] = _colour(palette, body["category"], body["role"], alliance, body["fixture"])
    if "fieldTransformMm" in page:
        scene["fieldTransformMm"] = [float(x) for x in page["fieldTransformMm"]]
    if "fieldXform" in page:
        fx = page["fieldXform"]
        for case in scene["cases"]:
            if case["id"] in fx:
                case["fieldXform"] = [float(x) for x in fx[case["id"]]]
    return scene


def _scene_and_judgement(root, file, *, latest=False, field_cad_sha256=None):
    """Read one immutable issued capture without opening the physical source files."""
    from kernel_layout import field_cad, issue
    records, judgement = issue.locations(root, file)
    selected, newest = issue.select(records, review=not latest)
    verdict = issue.verdict_at(selected, judgement)
    with gzip.open(selected / issue.CAPTURE, "rt", encoding="utf-8") as stream:
        capture = json.load(stream)
    scene = presented(root, judgement.get("page"), capture, verdict)
    if field_cad_sha256:
        require(field_cad.SHA256_RE.fullmatch(field_cad_sha256.lower()), "Supply a 64-character hex --field-cad-sha256.")
        scene["fieldCadSha256"] = field_cad_sha256.lower()
        scene.setdefault("fieldTransformMm", list(field_cad.DEFAULT_FIELD_TRANSFORM_MM))
    elif not scene.get("fieldCadSha256"):
        sha, _, _ = field_cad.resolve_field_cad_for_judgement(root, judgement)
        if sha:
            scene["fieldCadSha256"] = sha
            scene.setdefault("fieldTransformMm", list(field_cad.DEFAULT_FIELD_TRANSFORM_MM))
    return scene, verdict, selected.name, newest, judgement


def scene_of(root, file, *, latest=False, field_cad_sha256=None):
    """Read one immutable issued capture without opening the physical source files."""
    scene, verdict, selected, newest, _ = _scene_and_judgement(root, file, latest=latest, field_cad_sha256=field_cad_sha256)
    return scene, verdict, selected, newest


def validate(content, verdict):
    """Refuse a scene the stock page cannot play, or one that does not repeat the verdict judged from the records."""
    import subprocess
    with TemporaryDirectory() as temp:
        file = Path(temp) / "verdict.json"
        file.write_text(json.dumps(verdict), encoding="utf-8")
        run = subprocess.run(["node", str(Path(__file__).with_name("review-scene.mjs")), "validate", "-", "--verdict", str(file)], input=content, capture_output=True)
    try:
        errors = json.loads(run.stdout)["errors"]
    except (ValueError, KeyError):
        raise ValueError("Could not validate the review scene: " + run.stderr.decode(errors="replace").strip()) from None
    require(not errors, "The review scene is invalid: " + "; ".join(errors[:5]))


def build(root, file, check=False, *, latest=False, field_cad_sha256=None):
    """Build the page of one design, or with check say whether the committed scene is the one its records build.

    Returns {file, scene, bytes, current, written, verdict}. Nothing is written with check, or when the scene is current."""
    from kernel_layout import field_cad
    root, file = Path(root).resolve(), Path(file).resolve()
    scene, verdict, selected, newest, judgement = _scene_and_judgement(root, file, latest=latest, field_cad_sha256=field_cad_sha256)
    content = json.dumps(scene, allow_nan=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    validate(content, verdict)
    page, scene_file = file.with_name(PAGE_NAME), file.with_name(SCENE_FILE)
    try:
        stream = zlib.decompressobj(16 + zlib.MAX_WBITS)
        current = stream.decompress(scene_file.read_bytes(), len(content) + 1) == content and stream.eof
    except (OSError, zlib.error):
        current = False
    written = []
    if not check:
        if scene.get("fieldCadSha256") or judgement.get("requirements"):
            field_cad.ensure_viewer_glb_for_judgement(root, judgement, explicit_sha256=scene.get("fieldCadSha256"))
        if not page.exists():
            # The page is only ever created: a project may keep its own copy, which is never replaced.
            write_atomic(page, TEMPLATE.read_bytes().replace(b"\r\n", b"\n"), exclusive=True)
            written.append(PAGE_NAME)
        if not current:
            write_atomic(scene_file, gzip.compress(content, compresslevel=9, mtime=0))
            written.append(SCENE_FILE)
    return dict(file=scene_file.relative_to(root).as_posix(), scene=scene, bytes=len(content), current=current, written=written,
                verdict=verdict, selected=selected, newest=newest)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("project", type=Path)
    parser.add_argument("judgement", help="The project-relative judgement file; the page is written beside it")
    parser.add_argument("--check", action="store_true", help="Write nothing; exit 1 if the committed scene differs from the review")
    parser.add_argument("--latest-draft", action="store_true", help="Display the latest completed check, including an unresolved draft")
    parser.add_argument("--field-cad-sha256", help="Override fieldCadSha256 deterministically without touching local GLB cache")
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()
    try:
        from kernel_layout.files import project_path
        root = args.project.resolve()
        found = build(root, project_path(root, args.judgement), check=args.check, latest=args.latest_draft,
                      field_cad_sha256=args.field_cad_sha256)
    except (KeyError, IndexError, ValueError, TypeError, OSError, RuntimeError) as error:
        print(str(error), file=sys.stderr)
        return 2
    scene = found["scene"]
    motions = sum(1 for c in scene["cases"] if c["kind"] != "displaced control")
    told = (f"{motions} motion(s)" + (", the displaced control" if any(c["kind"] == "displaced control" for c in scene["cases"]) else "")
            + f" and {len(scene.get('replays', []))} trial replay(s) from {len(scene['records']['jobs'])} record(s); "
              f"issued {found['selected']}, verdict {scene['decision']['status']}")
    if found["selected"] != found["newest"]:
        told += f"; latest draft {found['newest']} is unresolved"
    if args.check:
        print(found["file"] + (" matches the review of the issued verdict: " + told if found["current"] else
                               " differs from the review of the issued verdict. Build it again with design preliminary-page " + args.project.as_posix()
                               + " " + args.judgement))
        return 0 if found["current"] else 1
    if not args.quiet:
        print(("Wrote " + ", ".join(found["written"]) if found["written"] else "Unchanged") + ": " + found["file"] + " shows " + told)
    return 0


if __name__ == "__main__":
    sys.exit(main())
