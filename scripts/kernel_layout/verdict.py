"""Measure the requested layout from scratch and issue a verdict for presentation."""
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from shutil import rmtree
from tempfile import TemporaryDirectory, mkdtemp
from time import perf_counter

from . import attachment, interactions, issue, jobs as asking, judge as judging, limits, measure, official_weight, premises, scope, stages
from .files import digest, read
from .inputs import library, load, refused

REQUIRED_ROLES = ("structure", "bumper", "drive", "battery", "mechanism", "payload")


def trial_records(inputs):
    """Read the separately issued campaign evidence."""
    path = inputs.records / "trials.json"
    return read(path) if path.is_file() else None


def measured(inputs, asked, workers, say):
    """({tag: result}, the jobs just measured)."""
    listed = [job for job, _ in asked]
    entries = measure.record(inputs.design, listed, inputs.records, workers=workers,
                             report=lambda entry: say(f"[records] {entry['id']}: measured"))
    folder = inputs.records.relative_to(inputs.root).as_posix() if inputs.records.is_relative_to(inputs.root) else inputs.records.as_posix()
    say(f"[records] {len(entries)} measured in {folder}/measurements")
    return ({tag: e["record"]["result"] for (_, tag), e in zip(asked, entries)},
            [dict(id=e["id"], kind=e["kind"], file=e["file"], action="measured") for e in entries])


def structure(inputs, found):
    """The layout's roles and mounts. Each gap is an unmet row."""
    unmet = [dict(kind="structure", text="Missing role from the layout: " + role) for role in REQUIRED_ROLES
             if role not in {g["role"] for g in inputs.groups.values()}]
    if not inputs.mounts:
        unmet.append(dict(kind="structure", text="No mount datums registered"))
    for key, group in sorted(inputs.groups.items()):
        if group["role"] == "mechanism" and not any(m["group"] == key for m in inputs.mounts):
            unmet.append(dict(kind="structure", text="Missing mount datum for " + key))
    unmet += [dict(kind="structure", text="Mount datum of " + m["group"] + " (" + m["member"] + ") is " + f"{m['pointToOnMm']:g}" + " mm from its host " + m["on"])
              for m in found.get("mountsOffHost", [])]
    return unmet


def upstream(inputs, mass, campaign, envelope=None, say=None, cargo=None):
    """(premise rows, reopen rows, unmet rows): each premise against what the records state, and the narrative's open objectives."""
    rows = [premises.judged(p, mass, campaign, envelope=envelope, design_data=inputs.data, waivers=inputs.premise_waivers, cargo=cargo)
            for p in inputs.premises]
    reopen, unmet = [], []
    for row in rows:
        if say and row.get("observes"):
            say(f"[north-star] {row['id']}: {row['status']} (observed {row['value']} {row['unit']} vs {row['criterion']})")
        if row["status"] == "reopen":
            affected = sorted(inputs.groups) if "robot" in row["interfaces"] else row["interfaces"]
            reopen.append(dict(phase=row["phase"], reason=row["id"], affected=affected))
            unmet.append(dict(kind="premise", text="Reopened " + row["phase"] + ": premise " + row["id"] + " is " + str(row["value"]) + " " + row["unit"]
                              + ", outside " + str(row["criterion"])))
        elif row["status"] == "not observed":
            unmet.append(dict(kind="premise", status="open", text="Premise " + row["id"] + " is not observed: name the fact a record states under observes"))
    objectives = inputs.narrative["objectives"]
    if not objectives:
        unmet.append(dict(kind="narrative", text="Account for the narrative objectives and fallbacks"))
    unmet += [dict(kind="narrative", text="Open narrative objective: " + o["objective"]) for o in objectives if o["disposition"] == "open"]
    return rows, reopen, unmet


def judged(inputs, results, campaign, adjustments, paths, path_unmet, native, say):
    """The verdict from the records, and the stderr lines said along the way."""
    unmet, motions = list(path_unmet), {}
    payloads = inputs.members(("payload",))
    for case in inputs.cases:
        motions[case["id"]] = judging.motion_row(case, results, payloads)
        row = judging.motion_unmet(case["id"], motions[case["id"]])
        if row:
            unmet.append(row)
        say(f"[motion] {case['id']}: {motions[case['id']]['status']}" + ("" if not row else " (" + row["text"] + ")"))
    spec = stages.control(inputs, [])
    control = judging.control_row(spec, results[("control",)]) if spec else None
    if not control or not control["rejected"]:
        unmet.append(dict(kind="control", status="open", text="Missing matched displaced control" if not control else
                          "Displaced control " + control["displaced"] + " was not rejected: the shifted pair stays clear, so it cannot show the check fails"))
    found, lines = attachment.report(inputs, results[("attachment",)])
    for line in lines:
        say(line)
    weight, more = limits.weight(inputs, results[("mass",)], native)
    for row in weight["limits"]:
        say(f"[weight] {row['rule'] or row['name']}: {row['status']}" +
            (f" ({row['marginKg']:+.2f} kg)" if row["marginKg"] is not None else f" ({row['reason']})"))
    power, extra = limits.electrical(inputs, results)
    cargo_report, cargo_unmet = limits.cargo(inputs, results)
    if cargo_report and say:
        say(f"[cargo] {cargo_report.get('status')}: packed {cargo_report.get('packedCapacityEstimate')} vs claimed {cargo_report.get('capacity')}")
    cycle, gaps = stages.continuity(inputs)
    rows, reopen, upper = upstream(inputs, results[("mass",)], campaign, envelope=results.get(("envelope",)), say=say, cargo=results.get(("cargo",)))
    screened, unexplained = interactions.judge(inputs, measure.Screened(inputs), campaign, say)
    unmet += [*structure(inputs, found), *more, *extra, *cargo_unmet, *stages.coverage(inputs, paths), *gaps, *upper, *unexplained]
    verdict = dict(schema=issue.VERDICT_SCHEMA, issue=inputs.judgement["issue"], design=inputs.data["name"], library=library().generator(), motions=motions,
                   control=control, attachment=found, weight=weight, envelope=results.get(("envelope",)), electrical=power, cycle=cycle, premises=rows, reopen=reopen,
                   narrative=inputs.narrative, interactions=screened, adjustments=interactions.extremes(inputs, adjustments, results),
                   missionCases=interactions.mission_cases(inputs, campaign), risks=inputs.judgement.get("risks", []),
                   groups=inputs.groups, **({"cargo": cargo_report} if cargo_report is not None else {}))
    verdict["status"], verdict["firstUnmet"], verdict["unmet"] = judging.decide(verdict, unmet)
    verdict["scope"], lines = scope.report(inputs, len(inputs.roster - inputs.fixtures), len(inputs.fixtures))
    for line in lines:
        say(line)
    return verdict


def issued(root, file):
    """Read the result already issued for this review. It cannot drive a fresh layout check."""
    records, judgement = issue.locations(root, file)
    folder, _ = issue.select(records)
    return issue.verdict_at(folder, judgement)


_TEXT_PIN_EXTS = {".json", ".md", ".txt", ".yml", ".yaml"}


def _text_sha_matches(path, expected_sha):
    """Match a pin against raw bytes, or LF/CRLF-normalized UTF-8 for plain-text files only."""
    if not isinstance(expected_sha, str) or not expected_sha:
        return False
    raw = path.read_bytes()
    if sha256(raw).hexdigest() == expected_sha:
        return True
    if path.suffix.lower() not in _TEXT_PIN_EXTS:
        return False
    text = raw.decode("utf-8")
    lf = text.replace("\r\n", "\n")
    if lf != text and sha256(lf.encode("utf-8")).hexdigest() == expected_sha:
        return True
    crlf = lf.replace("\n", "\r\n")
    return crlf != text and sha256(crlf.encode("utf-8")).hexdigest() == expected_sha


def _input_pins(inputs, source_records):
    """Committed input digests recorded on the verdict for stage-gate and publication verification."""
    root = inputs.root.resolve()
    rel = lambda path: path.resolve().relative_to(root).as_posix()
    pin = lambda path: dict(file=rel(path), sha256=digest(path))
    source_sha = digest(inputs.source)
    manifest_path = inputs.source.parent / "generated" / "manifest.json"
    generated = None
    if manifest_path.is_file():
        manifest = read(manifest_path)
        if not _text_sha_matches(inputs.source, (manifest.get("design") or {}).get("sourceSha256")):
            raise ValueError(f"The generated solids are of an earlier design source ({rel(manifest_path)}); rebuild generated solids before judging")
        generated = dict(manifest=pin(manifest_path))
        gen_files = manifest.get("files") if isinstance(manifest.get("files"), dict) else {}
        if isinstance(gen_files.get("design"), str) and (manifest_path.parent / gen_files["design"]).is_file():
            generated["designStepSha256"] = digest(manifest_path.parent / gen_files["design"])
        if isinstance(gen_files.get("fixtures"), str) and (manifest_path.parent / gen_files["fixtures"]).is_file():
            generated["fixturesStepSha256"] = digest(manifest_path.parent / gen_files["fixtures"])
    part_paths = {inputs.design.part_file(s["part"]) for s in (*inputs.design.solids(), *inputs.design.solids(fixtures=True)) if "part" in s}
    parts = [dict(file=rel(inputs.source.parent / p.relative_to(inputs.design.folder)), sha256=digest(p))
             for p in sorted(part_paths, key=lambda x: x.relative_to(inputs.design.folder).as_posix())]
    premise_files = sorted({p["file"] for p in inputs.judgement.get("premises", []) if isinstance(p, dict) and isinstance(p.get("file"), str)})
    trials_path = source_records / "trials.json" if source_records is not None else None
    adj_path = source_records / "adjustments.json" if source_records is not None else None
    pins = dict(
        planSha256=digest(inputs.file),
        checkedFromRoot=(inputs.file.resolve().parent != root),
        source=dict(file=rel(inputs.source), sha256=source_sha),
        requirements=pin(inputs.criteria_file),
        narrative=pin(root / inputs.narrative["file"]),
        game=pin(inputs.game_file),
        parts=parts,
        premises=[pin(root / f) for f in premise_files],
    )
    if generated is not None:
        pins["generated"] = generated
    ch_ref = inputs.judgement.get("conceptHandoff")
    if isinstance(ch_ref, dict) and isinstance(ch_ref.get("file"), str) and (root / ch_ref["file"]).is_file():
        pins["conceptHandoff"] = pin(root / ch_ref["file"])
    if trials_path is not None and trials_path.is_file():
        pins["trials"] = pin(trials_path)
    if adj_path is not None and adj_path.is_file():
        pins["adjustments"] = pin(adj_path)
    return pins


def judge(root, file, *, workers=None, progress=None, records_dir=None):
    """Judge one design and return its verdict. Raises ValueError, naming every problem, when it cannot be judged."""
    say, began = progress or (lambda line: None), perf_counter()
    with TemporaryDirectory(prefix="frc-layout-source-") as folder:
        inputs = load(Path(root), Path(file), source_folder=Path(folder))
        return _judge(inputs, workers, say, began, records_dir=records_dir)


def _judge(inputs, workers, say, began, records_dir=None):
    if inputs.records is None:
        raise refused(["Name the folder of the library's records as records: {folder}"])
    source_records = inputs.records
    pins = _input_pins(inputs, source_records)
    native = official_weight.prepare(inputs)
    target_dir = Path(records_dir).resolve() if records_dir is not None else source_records
    target_dir.mkdir(parents=True, exist_ok=True)
    attempt = Path(mkdtemp(prefix="layout-", dir=target_dir))
    inputs = replace(inputs, records=attempt)
    try:
        for name in ("trials.json", "adjustments.json"):
            try:
                data = (source_records / name).read_bytes()
            except FileNotFoundError:
                continue
            (attempt / name).write_bytes(data)
        campaign = trial_records(inputs)
        problems, path_unmet = [], []
        paths = stages.fits(inputs, campaign, problems, path_unmet)
        if problems:
            raise refused(problems)
        asked = asking.asked(inputs, stages.control(inputs, []))
        results, listed = measured(inputs, asked, workers, say)
        adjustments = read(attempt / "adjustments.json") if (attempt / "adjustments.json").is_file() else None
        verdict = judged(inputs, results, campaign, adjustments, paths, path_unmet, native, say)
        verdict["inputs"] = pins
        folder_text = attempt.relative_to(inputs.root).as_posix() if attempt.is_relative_to(inputs.root) else attempt.as_posix()
        verdict["records"] = dict(folder=folder_text, jobs=listed)
        physics = perf_counter() - began
        if records_dir is None:
            from package_view import capture_layout
            playback = capture_layout(inputs, verdict)
            elapsed = perf_counter() - began
            verdict["seconds"] = dict(total=elapsed, layout=physics, playback=elapsed - physics)
        else:
            playback = None
            verdict["seconds"] = dict(total=physics, layout=physics, playback=0.0)
    except BaseException:
        # It has not been named in the index and has no readers.
        rmtree(attempt, ignore_errors=True)
        raise
    if records_dir is None:
        # From the start of publication, never remove the folder. A process can be interrupted after
        # the index replacement and before the publication helper returns.
        issue.publish(source_records, attempt, verdict, playback)
    return verdict
