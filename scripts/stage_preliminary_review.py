"""Publish a checked preliminary design release into the season site, set a release's design status, republish the view
of an effective release, copy a release's inputs to a new release folder, or remove a release.

A new release takes a version as its ID, MAJOR.MINOR. The major number is the architecture and carries its name, given
once with --design-name. The minor number counts the effective baselines of that architecture. A draft is a publish
of an in-progress version and takes no number: staging the same ID again counts it.

The coding agent runs this file from the installed plugin, at the project root. A project holds no copy of it.

Staging copies files and edits the release index. Marking a release effective first runs the stage gate
(stage-gate.mjs): the effective-readiness report must meet every criterion on the committed design, then the full
layout check runs on it. The status is set only when the gate passes, and the gate's record is written beside the
published release; a refused release keeps its status and gains no record.
Withdrawing a release is a status change: the index keeps the reason and the last commit that held its published
files, and the files leave the site."""
import argparse
import datetime
from contextlib import contextmanager
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

STATUSES = ("in-progress", "effective", "superseded", "withdrawn")
SCENE = "review-scene.json.gz"
VERSION = re.compile(r"([1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})")
PER_RELEASE = ("designStatus", "revision", "accepted", "refreshed", "reason", "lastCommit")
# What a push does with the change just made, said after each command. The method: docs/testing-methodology.md.
ON_PUSH = "On push: the project's workflow publishes the page. Nothing is rerun."
BEFORE_PUSH = "Before pushing, run the publication check: node PLUGIN/scripts/design-publication.mjs check ."
GATE = "gate.json"
JUDGEMENT = "judgement.json"
VERDICT = "layout-verdict.json"
VERDICT_SCHEMA = "agent-frc/layout-verdict@1"
ISSUE_INDEX = "layout-issue.json"
TEMPLATES = Path(__file__).resolve().parent.parent / "templates"


TEXT_PIN_EXTS = {".json", ".md", ".txt", ".yml", ".yaml"}


def _text_sha_matches(path, expected_sha):
    """Match a pin against raw bytes, or LF/CRLF-normalized UTF-8 for plain-text files only."""
    if not isinstance(expected_sha, str) or not expected_sha:
        return False
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() == expected_sha:
        return True
    if path.suffix.lower() not in TEXT_PIN_EXTS:
        return False
    text = raw.decode("utf-8")
    lf = text.replace("\r\n", "\n")
    if lf != text and hashlib.sha256(lf.encode("utf-8")).hexdigest() == expected_sha:
        return True
    crlf = lf.replace("\n", "\r\n")
    return crlf != text and hashlib.sha256(crlf.encode("utf-8")).hexdigest() == expected_sha


def read(path):
    return json.loads(path.read_bytes())


def inside(root, name):
    path = (root / name).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError("Missing release input: " + str(name))
    return path


def inside_dir(root, name):
    path = (root / name).resolve()
    if not path.is_relative_to(root) or not path.is_dir():
        raise ValueError("Missing release folder: " + str(name))
    return path


def replace_index(temporary, site):
    """Rename the complete new index over the old one, so a reader finds one or the other.

    Windows refuses the rename while a reader holds the index open; the reader finishes shortly."""
    for attempt in range(500):
        try:
            Path(temporary).replace(site / "releases.json")
            return
        except PermissionError:
            if attempt == 499:
                raise
            time.sleep(0.02)


@contextmanager
def update_index(site):
    # The OS releases this advisory lock on process exit, even after a crash.
    key = hashlib.sha256(os.path.normcase(str(site.resolve())).encode()).hexdigest()
    lock = Path(tempfile.gettempdir()) / ("preliminary-review-" + key + ".lock")
    with lock.open("a+b") as handle:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def load_index(site):
    listing = site / "releases.json"
    record = read(listing) if listing.exists() else {"releases": []}
    names = record["releases"]
    if len(names) != len(set(names)):
        raise ValueError("The release index lists a release twice")
    return record


def status_of(record, release):
    """A listed release without a designStatus entry is in progress."""
    return (record.get("designStatus") or {}).get(release, "in-progress")


def version_of(release):
    """(major, minor) of a version ID such as 1.0, else None."""
    match = VERSION.fullmatch(release or "")
    return (int(match[1]), int(match[2])) if match else None


def major_of(release):
    version = version_of(release)
    return version[0] if version else None


def design_name(record, major):
    """The name of the architecture a major number stands for, from the index."""
    name = ((record.get("designs") or {}).get(str(major)) or {}).get("name")
    return name if isinstance(name, str) and name.strip() else None


def title_of(record, release):
    """A version reads NAME MAJOR.MINOR."""
    name = design_name(record, major_of(release))
    return name + " " + release if name else release


def described(record, release):
    return "preliminary design " + title_of(record, release)


def state_of(record, release):
    """What a reader sees after the name: the draft count while in progress, then the status."""
    status = status_of(record, release)
    return ("draft " + str(revision_of(record, release)) + ", in progress") if status == "in-progress" else status


def in_progress_of(record, major, besides=None):
    """The in-progress version of an architecture, if it has one."""
    return next((r for r in record["releases"] if r != besides and major_of(r) == major and status_of(record, r) == "in-progress"), None)


def place_version(record, release, name):
    """Name the architecture of a version being staged and check where the version falls among those listed.

    Returns notes for the person staging. It refuses only what the index cannot hold: an unnamed architecture, a second
    name for one architecture, a second in-progress version of one architecture and a version behind one already listed."""
    major, minor = version_of(release)
    known, notes = design_name(record, major), []
    if name is not None:
        name = " ".join(name.split())
        if not 0 < len(name) <= 60:
            raise ValueError("Give the design a short name in words with --design-name, 60 characters at most")
    if known is None:
        if not name:
            raise ValueError("Name design " + str(major) + " with --design-name \"NAME\": a short name in words for the architecture. "
                             "Give it once, the first time a major number is staged; every version of that architecture keeps it")
        other = next((m for m in (record.get("designs") or {}) if (design_name(record, m) or "").lower() == name.lower()), None)
        if other:
            notes.append("design " + other + " is also named \"" + name + "\". A different architecture takes its own name.")
        record.setdefault("designs", {})[str(major)] = dict(name=name)
    elif name and name != known:
        raise ValueError("Design " + str(major) + " is named \"" + known + "\". A name stays with its architecture: a different architecture "
                         "takes the next major number with its own name. Correct a spelling by editing designs in releases.json in a pull request")
    if release in record["releases"]:
        return notes
    drafting = in_progress_of(record, major)
    if drafting:
        raise ValueError(title_of(record, drafting) + " is already in progress (draft " + str(revision_of(record, drafting)) + "). Revise it in "
                         "place: stage " + drafting + " again. A draft takes no number; a new number is for a new effective baseline or a new architecture")
    minors = [version_of(r)[1] for r in record["releases"] if major_of(r) == major]
    majors = sorted({major_of(r) for r in record["releases"]})
    if minors:
        following = str(major) + "." + str(max(minors) + 1)
        if minor < max(minors):
            raise ValueError("Version " + release + " comes before " + str(major) + "." + str(max(minors)) + ", which is already listed. The next version of "
                             + design_name(record, major) + " is " + following)
        if release != following:
            notes.append("the version after " + str(major) + "." + str(max(minors)) + " is " + following + "; " + release + " skips a number.")
        return notes
    if minor:
        notes.append("the first version of an architecture is " + str(major) + ".0; everything before its first effective baseline is a draft of " + str(major) + ".0.")
    if major != (majors[-1] + 1 if majors else 1):
        notes.append("the next architecture " + ("after design " + str(majors[-1]) + " is " + str(majors[-1] + 1) + ".0" if majors else "is 1.0") + "; " + release + " skips a number.")
    for earlier in majors:
        left = in_progress_of(record, earlier)
        if left:
            notes.append(title_of(record, left) + " is still in progress. If the team has left that architecture, mark it superseded or withdraw it.")
    return notes


def current_for(record):
    """The release the stable URL opens: the effective one, else the newest in-progress one, else the newest not withdrawn."""
    names = record["releases"]
    return (next((n for n in names if status_of(record, n) == "effective"), None)
            or next((n for n in reversed(names) if status_of(record, n) == "in-progress"), None)
            or next((n for n in reversed(names) if status_of(record, n) != "withdrawn"), None)
            or (names[-1] if names else None))


def save_index(record, site):
    record["current"] = current_for(record)
    if record["current"] is None:
        del record["current"]
    with tempfile.NamedTemporaryFile("w", dir=site, delete=False, encoding="utf-8", suffix=".json") as out:
        out.write(json.dumps(record, indent=2) + "\n")
    replace_index(out.name, site)


def project_root(season, inputs, view):
    """The folder a release's pins are written from: the season repository when its view names the release folder
    from there, else the release folder itself, for a package that was checked in its own folder."""
    season, inputs = season.resolve(), inputs.resolve()
    if isinstance(view, str) and view and (season / view).resolve().parent == inputs != season:
        return season
    return inputs


def checked_id(release):
    if not version_of(release):
        raise ValueError("Use a version as the release ID: MAJOR.MINOR, such as 1.0")
    return release


def verdict_identity(verdict):
    """What a layout-verdict@1 records of the physics: committed input digests, cycle, motions, weight, electrical,
    objectives, premises, interactions, adjustments and mission cases. Labels, seconds and ephemeral folder paths are left out.
    scripts/physics-identity.mjs holds the same form as verdictIdentity."""
    inp = verdict.get("inputs") or {}
    gen = inp.get("generated")
    base_name = lambda f: Path(f).name if isinstance(f, str) else None
    control = verdict.get("control")
    return {
        "the status": verdict.get("status"),
        "the design source": (inp.get("source") or {}).get("sha256"),
        "the requirements": (inp.get("requirements") or {}).get("sha256"),
        "the narrative": (inp.get("narrative") or {}).get("sha256"),
        "the kickoff game": (inp.get("game") or {}).get("sha256"),
        "the generated solids": {
            "manifest": (gen.get("manifest") or {}).get("sha256"),
            "designStepSha256": gen.get("designStepSha256"),
            "fixturesStepSha256": gen.get("fixturesStepSha256"),
        } if isinstance(gen, dict) else None,
        "the parts": sorted([base_name(p.get("file")), p.get("sha256")] for p in inp.get("parts") or []),
        "the premises": sorted([base_name(p.get("file")), p.get("sha256")] for p in inp.get("premises") or []),
        **({"the concept handoff": (inp.get("conceptHandoff") or {}).get("sha256")} if inp.get("conceptHandoff") else {}),
        "the trial campaign": (inp.get("trials") or {}).get("sha256"),
        "the adjustment records": (inp.get("adjustments") or {}).get("sha256"),
        "the measurement jobs": sorted([j.get("id"), j.get("kind")] for j in (verdict.get("records") or {}).get("jobs") or []),
        "the motions": sorted([m, (r or {}).get("status"), (r or {}).get("allowanceMm")] for m, r in (verdict.get("motions") or {}).items()),
        "the cycle": verdict.get("cycle") or [],
        "the displaced control": [control.get("motion"), control.get("displaced"), control.get("moving"),
                                  control.get("offsetMm"), control.get("rejected")] if isinstance(control, dict) else None,
        "the weight limits": sorted([l.get("rule") or l.get("name"), l.get("status")] for l in (verdict.get("weight") or {}).get("limits") or []),
        "the electrical results": sorted([m, (r or {}).get("status")] for m, r in (verdict.get("electrical") or {}).get("motions", {}).items()),
        "the narrative objectives": sorted([o.get("objective"), o.get("disposition")] for o in (verdict.get("narrative") or {}).get("objectives") or []),
        "the premise verdicts": sorted([p.get("id"), p.get("status")] for p in verdict.get("premises") or []),
        "the interactions": sorted([i.get("id"), i.get("verdict"), (i.get("trial") or {}).get("result"), (i.get("trial") or {}).get("state")]
                                   for i in verdict.get("interactions") or []),
        "the adjustments": sorted([a.get("name"), a.get("kind"), a.get("measured"),
                                   sorted([f.get("kind"), f.get("status")] for f in a.get("findings") or [])]
                                  for a in verdict.get("adjustments") or []),
        "the mission cases": sorted([m.get("name"), m.get("trial"), m.get("accomplishes"), m.get("objective"), m.get("state"), m.get("result")]
                                    for m in verdict.get("missionCases") or []),
        "the groups": verdict.get("groups"),
        "the cargo": ([verdict["cargo"].get("status"), verdict["cargo"].get("capacity"), verdict["cargo"].get("packedCapacityEstimate"),
                       verdict["cargo"].get("passagesOk"), verdict["cargo"].get("payloadMassOk")]
                      if isinstance(verdict.get("cargo"), dict) else None),
    }


def validate_scene(scene_file, verdict_file):
    """Validate review-scene.json.gz against layout-verdict.json via review-scene.mjs."""
    script = Path(__file__).with_name("review-scene.mjs")
    run = subprocess.run(["node", str(script), "validate", "-", "--verdict", str(verdict_file)],
                         input=scene_file.read_bytes(), capture_output=True)
    if run.returncode != 0:
        try:
            errors = json.loads(run.stdout)["errors"]
            raise ValueError("Invalid review scene: " + "; ".join(errors[:5]))
        except (ValueError, KeyError):
            raise ValueError("Invalid review scene: " + run.stderr.decode(errors="replace").strip()) from None


def ensure_site_assets(site, refresh=False):
    """Ensure the catalog index and fonts sit in site/preliminary so custom --site folders work standalone."""
    site.mkdir(parents=True, exist_ok=True)
    if not (site / "fonts").exists():
        shutil.copytree(TEMPLATES / "preliminary-review-fonts", site / "fonts")
    if refresh or not (site / "index.html").exists():
        shutil.copyfile(TEMPLATES / "preliminary-review-index.html", site / "index.html")


def stage(season, inputs, release, design=None, refresh=False, site_folder="docs", preliminary_folder="preliminary-design"):
    """Copy one release's checked files into the site and list it in the index as in progress.

    An in-progress release is revised in place: staging its ID again replaces its published files and counts a
    draft in the index, under `revision`. A release stops changing when it is marked effective, and stays so afterwards.

    refresh republishes the view of the effective release: a new review page or scene rebuild.
    Its verdict must record the physics the published verdict records. The status, the accepted date and the draft
    count stay as they are."""
    checked_id(release)
    season = season.resolve()
    site = season / site_folder / preliminary_folder
    inputs = inputs.resolve()
    plan_file = inside(inputs, JUDGEMENT)
    plan = read(plan_file)
    records_ref = plan.get("records") or {}
    if not isinstance(records_ref, dict) or not isinstance(records_ref.get("folder"), str):
        raise ValueError("A preliminary release names its records folder in judgement.json")
    records_dir = inside_dir(season, records_ref["folder"])
    issue_path = records_dir / ISSUE_INDEX
    if not issue_path.is_file():
        raise ValueError("No issued layout verdict at " + records_ref["folder"] + ". Run preliminary-check first")
    issue_state = read(issue_path)
    reviewed = issue_state.get("reviewed")
    if not isinstance(reviewed, str) or not (records_dir / reviewed / VERDICT).is_file():
        raise ValueError("A preliminary release needs a layout-checked verdict; run preliminary-check --require-checked")
    verdict_file = records_dir / reviewed / VERDICT
    result = read(verdict_file)
    if result.get("schema") != VERDICT_SCHEMA or result.get("issue") != plan.get("issue"):
        raise ValueError("The issued verdict does not match this judgement file")
    if not _text_sha_matches(plan_file, (result.get("inputs") or {}).get("planSha256")):
        raise ValueError("The verdict belongs to a different layout. Rerun preliminary-check and generate its review page")
    if result.get("status") != "layout-checked" or result.get("reopen"):
        raise ValueError("A preliminary release needs a layout-checked verdict; found " + str(result.get("status")))
    missions = plan.get("missionCases")
    if missions is None:
        missions = [{k: m[k] for k in ("name", "trial", "accomplishes", "objective") if k in m} for m in result.get("missionCases") or []]
    if not isinstance(missions, list):
        raise ValueError("judgement.json missionCases must be a list")
    viewer = inputs / "review.html"
    scene_file = inputs / SCENE
    if not viewer.is_file() or not scene_file.is_file():
        raise ValueError("Generate the review with preliminary-page: a release publishes review.html and " + SCENE)
    validate_scene(scene_file, verdict_file)
    staged_field_glb = None
    try:
        from kernel_layout import field_cad
        sha, _, _ = field_cad.ensure_viewer_glb_for_judgement(season, plan)
        if isinstance(sha, str) and re.fullmatch(r"[0-9a-f]{64}", sha):
            cache_root = Path(os.environ["FRC_FIELD_CACHE"]).resolve() if os.environ.get("FRC_FIELD_CACHE", "").strip() else (Path.home() / ".cache" / "frc-design-kernel" / "field-cache")
            cached_glb = cache_root / sha / "viewer-field.glb"
            staged_gz = season / site_folder / "field-cache" / sha / "viewer-field.glb.gz"
            if not staged_gz.is_file() and cached_glb.is_file():
                staged_gz.parent.mkdir(parents=True, exist_ok=True)
                staged_gz.write_bytes(gzip.compress(cached_glb.read_bytes(), compresslevel=6, mtime=0))
            if staged_gz.is_file():
                staged_field_glb = f"../../../field-cache/{sha}/viewer-field.glb.gz"
    except (ImportError, OSError, ValueError, KeyError, TypeError, RuntimeError) as exc:
        print(f"Note: could not prepare viewer field CAD GLB ({exc})", file=sys.stderr)
    source_ref = (plan.get("source") or {}).get("file")
    req_ref = (plan.get("requirements") or {}).get("file")
    if not isinstance(source_ref, str) or not isinstance(req_ref, str):
        raise ValueError("judgement.json must name source and requirements files")
    files = {
        "index.html": viewer,
        SCENE: scene_file,
        VERDICT: verdict_file,
        "design.json": inside(season, source_ref),
        JUDGEMENT: plan_file,
        "requirements.json": inside(season, req_ref),
    }
    ch_ref = (plan.get("conceptHandoff") or {}).get("file") if isinstance(plan.get("conceptHandoff"), dict) else None
    if isinstance(ch_ref, str) and (season / ch_ref).is_file():
        files["concept-handoff.json"] = inside(season, ch_ref)
    elif (inputs / "concept-handoff.json").is_file():
        files["concept-handoff.json"] = inputs / "concept-handoff.json"
    if (inputs / "checkpoints" / "index.json").is_file():
        files["checkpoints.json"] = inputs / "checkpoints" / "index.json"
    if (inputs / "preliminary-handoff.json").is_file():
        files["preliminary-handoff.json"] = inputs / "preliminary-handoff.json"

    record = dict(schema="agent-frc/preliminary-release@1", release=release, issue=result["issue"], phase="preliminary-design",
                  # Where the stage gate finds the committed inputs to rerun the layout check.
                  check=dict(project=inputs.relative_to(season).as_posix()),
                  missionCases=missions)
    if staged_field_glb:
        record["fieldGlb"] = staged_field_glb
    ensure_site_assets(site, refresh=refresh)
    with update_index(site), tempfile.TemporaryDirectory(dir=site.parent, prefix=".stage-") as tmp:
        index = load_index(site)
        notes = place_version(index, release, design) if not refresh else []
        if refresh:
            listed = release in index["releases"]
            if not listed or status_of(index, release) != "effective":
                raise ValueError("--refresh-view republishes the view of the effective release. " + sentence(described(index, release)) + " is "
                                 + (status_of(index, release) if listed else "not listed")
                                 + ("" if listed and status_of(index, release) != "in-progress" else "; stage it to publish or revise it: stage_preliminary_review.py " + release))
            try:
                before = read(site / "releases" / release / VERDICT)
            except (OSError, ValueError):
                raise ValueError("Release " + release + " has no published verdict to compare with")
            was, now = verdict_identity(before), verdict_identity(result)
            changed = [name for name in now if now[name] != was[name]] + (["the issue name"] if before.get("issue") != result.get("issue") else [])
            if changed:
                following = str(version_of(release)[0]) + "." + str(version_of(release)[1] + 1)
                raise ValueError(sentence(title_of(index, release)) + " is effective and this verdict differs from the published one in " + ", ".join(changed)
                                 + ". A view refresh keeps the physics. Work that changes it belongs to " + following + ", staged as a draft")
        elif release in index["releases"] and status_of(index, release) != "in-progress":
            major, minor = version_of(release)
            raise ValueError(title_of(index, release) + " is " + status_of(index, release) + " and no longer changes. Work toward its next baseline is "
                             + str(major) + "." + str(minor + 1) + ", staged as a draft; a different architecture takes the next major number with its own name")
        staged = Path(tmp) / release
        for name, source in files.items():
            (staged / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, staged / name)
        (staged / "release.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
        destination = site / "releases" / release
        if refresh and (destination / GATE).is_file():
            # The record of the stage gate stays with the effective release: a view refresh changes no physics.
            shutil.copyfile(destination / GATE, staged / GATE)
        destination.parent.mkdir(parents=True, exist_ok=True)
        replaced = destination.exists()
        if replaced and tree(destination) == tree(staged) and release in index["releases"]:
            print(sentence(described(index, release)) + " is unchanged (" + ("effective" if refresh else "draft " + str(revision_of(index, release))) + ")")
            return
        if replaced:
            # Git holds the earlier bytes; the pull request shows what changed.
            shutil.rmtree(destination)
        staged.rename(destination)
        if refresh:
            # A refresh is not a draft: the release keeps its status, its accepted date and its draft count. The index
            # records when the view was republished, under `refreshed`.
            commit = head_commit(season)
            index.setdefault("refreshed", {})[release] = dict(date=datetime.date.today().isoformat(), **(dict(commit=commit) if commit else {}))
            save_index(index, site)
            print("Refreshed the view of " + described(index, release) + " (effective). Its physics, status, accepted date and draft count are unchanged")
            print(BEFORE_PUSH)
            print(ON_PUSH)
            return
        # One version keeps one ID: an edit counts a draft here, in the field named revision, and adds no entry to the picker.
        number = revision_of(index, release) + 1 if replaced or release in index["releases"] else 1
        commit = head_commit(season)
        index.setdefault("revision", {})[release] = dict(number=number, date=datetime.date.today().isoformat(),
                                                         **(dict(commit=commit) if commit else {}))
        if release not in index["releases"]:
            index["releases"].append(release)
            index.setdefault("designStatus", {})[release] = "in-progress"
        save_index(index, site)
    print(("Revised " + described(index, release) + " in place" if number > 1 else "Staged " + described(index, release))
          + " (" + state_of(index, release) + ")")
    for note in notes:
        print("Note: " + note)
    print(BEFORE_PUSH)
    print(ON_PUSH)


def sentence(text):
    return text[:1].upper() + text[1:]


def stage_gate(season, release, budget_minutes=None, workers=None, check=None, site_folder="docs", preliminary_folder="preliminary-design"):
    """Run the stage gate of a release: its readiness report must meet every criterion, then the full layout check runs.

    The gate is the plugin's stage-gate.mjs. It prints what it ran and how long it took, and writes its record beside
    the published release. A release that does not pass keeps its status."""
    command = ["node", str(Path(__file__).resolve().with_name("stage-gate.mjs")), "preliminary", str(season), "--release", release,
               "--site", site_folder, "--preliminary", preliminary_folder]
    for flag, value in (("--budget-minutes", budget_minutes), ("--workers", workers), ("--check", check)):
        if value is not None:
            command += [flag, str(value)]
    sys.stdout.flush()
    if subprocess.run(command).returncode != 0:
        raise ValueError("Release " + release + " keeps its status: the stage gate did not pass")


def tree(folder):
    """Every file under a folder with its digest."""
    return {p.relative_to(folder).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.rglob("*") if p.is_file()}


def revision_of(index, release):
    """The draft count: how many times a release has been staged with changed files. One published before drafts were counted is at 1."""
    number = ((index.get("revision") or {}).get(release) or {}).get("number")
    return number if isinstance(number, int) and number > 0 else 1


def head_commit(folder):
    """The commit the checkout is at, which the revision was staged from. None outside Git or before a first commit."""
    try:
        run = subprocess.run(["git", "-C", str(folder), "rev-parse", "--verify", "-q", "HEAD"], capture_output=True, text=True)
        return run.stdout.strip() or None if run.returncode == 0 else None
    except OSError:
        return None


def last_commit(folder):
    """The last commit that changed a folder, where its files can still be read. None outside Git."""
    try:
        run = subprocess.run(["git", "-C", str(folder), "log", "-1", "--format=%H", "--", "."], capture_output=True, text=True)
        return run.stdout.strip() or None if run.returncode == 0 else None
    except OSError:
        return None


def set_status(site, release, status, reason=None):
    """Set a release's design status in the index. Making a release effective supersedes the one that was.

    Withdrawing needs a reason. The index keeps it with the last commit that held the release's published files,
    and the files leave the site. Git keeps them; the checked inputs under cad/ stay."""
    if status not in STATUSES:
        raise ValueError("Set a release to one of " + ", ".join(STATUSES))
    if status == "withdrawn" and not (reason or "").strip():
        raise ValueError("Give the reason for a withdrawal with --reason")
    if status != "withdrawn" and reason:
        raise ValueError("--reason applies to a withdrawal")
    with update_index(site):
        record = load_index(site)
        if release not in record["releases"]:
            raise ValueError("Unknown release: " + release)
        statuses = record.setdefault("designStatus", {})
        version = version_of(release)
        drafting = in_progress_of(record, version[0], besides=release) if status == "in-progress" else None
        if drafting:
            raise ValueError(title_of(record, drafting) + " is already in progress. One architecture has one in-progress version: revise " + drafting + " in place")
        if status == "effective":
            # The date it was accepted stays with the release, so it remains listed as a design once it is superseded.
            record.setdefault("accepted", {}).setdefault(release, datetime.date.today().isoformat())
            for other in record["releases"]:
                if other != release and status_of(record, other) == "effective":
                    statuses[other] = "superseded"
        for field in ("reason", "lastCommit"):
            # A release that returns from withdrawn is staged again; its withdrawal note goes with the old status.
            (record.get(field) or {}).pop(release, None)
            if field in record and not record[field]:
                del record[field]
        if status == "withdrawn":
            published = site / "releases" / release
            commit = last_commit(published) if published.is_dir() else None
            record.setdefault("reason", {})[release] = reason.strip()
            if commit:
                record.setdefault("lastCommit", {})[release] = commit
            if published.is_dir():
                shutil.rmtree(published)
        statuses[release] = status
        save_index(record, site)
    print(sentence(described(record, release)) + " is " + status + "; the site opens " + str(record["current"]))
    if status == "effective" and design_name(record, version[0]):
        latest = max(major_of(r) for r in record["releases"])
        print("Work toward the next baseline of " + design_name(record, version[0]) + " is " + str(version[0]) + "." + str(version[1] + 1)
              + ", staged as drafts until it is accepted. A different architecture is " + str(latest + 1) + ".0 with its own name.")
    print(ON_PUSH)


def step_digest(site, release):
    """The SHA-256 of the design STEP (or design source) a published release was checked on, from its verdict."""
    verdict_path = site / "releases" / release / VERDICT
    if verdict_path.is_file():
        try:
            inp = read(verdict_path).get("inputs") or {}
            digest = (inp.get("generated") or {}).get("designStepSha256") or (inp.get("source") or {}).get("sha256")
            return digest if isinstance(digest, str) and digest else None
        except (OSError, ValueError, AttributeError):
            return None
    try:
        digest = (read(site / "releases" / release / "receipt.json").get("step") or {}).get("sha256")
        return digest if isinstance(digest, str) and digest else None
    except (OSError, ValueError, AttributeError):
        return None


def copy_inputs(season, base, old, new):
    """Copy a release's check inputs to a new release folder and rewrite path references for the new folder.

    The review page, scene and records folder are not copied: the layout check and page builder write them for the
    new folder."""
    source, target = base / "releases" / checked_id(old), base / "releases" / checked_id(new)
    name = JUDGEMENT
    if not (source / name).is_file():
        raise ValueError("No judgement file at " + (source / name).relative_to(season).as_posix())
    if target.exists():
        raise ValueError(target.relative_to(season).as_posix() + " already exists. Choose a new release ID, or remove that folder first")
    before, after = source.relative_to(season).as_posix() + "/", target.relative_to(season).as_posix() + "/"
    digest = lambda file: hashlib.sha256(file.read_bytes()).hexdigest()
    left = {"receipt.json", SCENE, "review.html", "records", "checkpoints", "preliminary-handoff.json", "__pycache__"}
    done, rewritten = set(), []

    def repin(name):
        """Rewrite path references in one copied JSON file."""
        if name in done or not name.endswith(".json"):
            return
        done.add(name)
        try:
            data = json.loads((target / name).read_bytes())
        except (OSError, ValueError):
            return
        was = json.dumps(data)

        def walk(node):
            if isinstance(node, dict):
                for key in ("file", "folder"):
                    ref = node.get(key)
                    if isinstance(ref, str) and ref.startswith(before):
                        inner = ref[len(before):]
                        pinned = node.get("sha256") if key == "file" else None
                        if isinstance(pinned, str) and (not (source / inner).is_file() or digest(source / inner) != pinned):
                            raise ValueError(before + name + " pins " + ref + ", which is missing or differs from its pinned SHA-256. Resolve it in release "
                                             + old + " before copying")
                        if key == "file":
                            repin(inner)
                        node[key] = after + inner
                        if isinstance(pinned, str) and (target / inner).is_file():
                            node["sha256"] = digest(target / inner)
                for value in node.values():
                    walk(value)
            elif isinstance(node, list):
                for value in node:
                    walk(value)

        walk(data)
        if json.dumps(data) != was:
            (target / name).write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
            rewritten.append(name)

    try:
        shutil.copytree(source, target, ignore=lambda folder, names: [n for n in names if Path(folder) == source and n in left or n == "__pycache__"])
        if (source / "records").is_dir():
            for rec_name in ("trials.json", "adjustments.json"):
                if (source / "records" / rec_name).is_file():
                    (target / "records").mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(source / "records" / rec_name, target / "records" / rec_name)
        for file in sorted(target.rglob("*.json")):
            repin(file.relative_to(target).as_posix())
    except Exception:
        shutil.rmtree(target, ignore_errors=True)
        raise
    plan = after + name
    print("Copied the inputs of release " + old + " to " + after.rstrip("/") + " and wrote " + str(len(rewritten)) + " file"
          + ("" if len(rewritten) == 1 else "s") + " for the new paths. Now run the layout check and page build there, then stage " + new + ":\n"
          "  node PLUGIN/scripts/design.mjs preliminary-check . " + plan + " --require-checked\n"
          "  node PLUGIN/scripts/design.mjs preliminary-page . " + plan)


def remove(season, base, release, replaced_by=None, site_folder="docs", preliminary_folder="preliminary-design"):
    """Take a release out of the index and delete its published folder and its inputs folder. No redirect is left.

    This is the last step of renaming a release: the same design is first rebuilt, checked and staged under its new ID.
    A release that is or was effective is removed only when --replaced-by names the effective release of the same STEP."""
    checked_id(release)
    site = season / site_folder / preliminary_folder
    with update_index(site):
        record = load_index(site)
        if release not in record["releases"]:
            raise ValueError("Unknown release: " + release)
        if replaced_by is not None and (replaced_by == release or replaced_by not in record["releases"]):
            raise ValueError("--replaced-by names a listed release other than the one removed")
        gone, accepted = described(record, release), (record.get("accepted") or {}).get(release)
        if status_of(record, release) == "effective" or accepted:
            if replaced_by is None:
                raise ValueError(sentence(gone) + " is or was the effective design. Remove it only to rename it: stage the same design under its "
                                 "new ID, mark that release effective, then run --remove " + release + " --replaced-by NEW")
            if status_of(record, replaced_by) != "effective":
                raise ValueError("Release " + replaced_by + " is " + status_of(record, replaced_by) + ". Mark it effective before it replaces " + release)
            old, new = step_digest(site, release), step_digest(site, replaced_by)
            if not old or old != new:
                raise ValueError("Releases " + release + " and " + replaced_by + " were checked on different STEP files, or a receipt is missing. "
                                 "A rename keeps the design; a changed design is a new version and the earlier one stays as superseded")
            if accepted:
                # The design was accepted on the earlier date; the rename does not move it.
                record["accepted"][replaced_by] = min(accepted, record["accepted"].get(replaced_by, accepted))
        folders = [site / "releases" / release, base / "releases" / release]
        for folder in folders:
            if folder.is_dir():
                shutil.rmtree(folder)
        record["releases"].remove(release)
        for field in PER_RELEASE:
            (record.get(field) or {}).pop(release, None)
            if field in record and not record[field]:
                del record[field]
        version = version_of(release)
        if not any(major_of(r) == version[0] for r in record["releases"]):
            # A major number with no version left is free again, with its name.
            (record.get("designs") or {}).pop(str(version[0]), None)
        if "designs" in record and not record["designs"]:
            del record["designs"]
        save_index(record, site)
    print("Removed " + gone + (", replaced by " + described(record, replaced_by) if replaced_by else "") + ". Its folders "
          + " and ".join(f.resolve().relative_to(season.resolve()).as_posix() for f in folders) + " are deleted and no redirect is left: a link to ?release="
          + release + " now reports an unknown release. The site opens " + str(record.get("current")))
    try:
        links = read(season / "docs/detailed-design/designs.json").get("preliminary") or {}
    except (OSError, ValueError, AttributeError):
        links = {}
    for design in sorted(d for d, link in links.items() if link == release):
        print("Note: detailed design " + design + " names preliminary release " + release + ". Stage it again with --preliminary " + (replaced_by or "NEW") + ".")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("release", nargs="?")
    mode.add_argument("--set-status", nargs=2, metavar=("RELEASE", "STATUS"), help="Set a release " + ", ".join(STATUSES))
    mode.add_argument("--refresh-view", metavar="RELEASE",
                      help="Republish the view of the effective release from its folder: a new review page, new titles or a preliminary-page rebuild. "
                           "Refused when its verdict records different physics than the published one")
    mode.add_argument("--remove", metavar="RELEASE", help="Delete a release's folders and index entry after it was staged again under a new ID; no redirect is left")
    mode.add_argument("--copy-inputs", nargs=2, metavar=("FROM", "TO"),
                      help="Copy a release's check inputs to a new release folder with their path references written for the new folder, to start the next version or rename a release")
    parser.add_argument("--design-name", help="The architecture's name in words, given the first time a major number is staged, as in 1.0")
    parser.add_argument("--replaced-by", metavar="RELEASE", help="With --remove of a release that is or was effective: the effective release of the same STEP")
    parser.add_argument("--reason", help="Why the release is withdrawn, with --set-status RELEASE withdrawn")
    parser.add_argument("--budget-minutes", type=float, help="With --set-status RELEASE effective: stop the stage gate's layout check after this many minutes (default 45)")
    parser.add_argument("--workers", type=int, help="With --set-status RELEASE effective: worker processes of the stage gate's layout check")
    parser.add_argument("--site", default="docs", help="The site folder under the project root (default: docs)")
    parser.add_argument("--preliminary", default="preliminary-design", help="The preliminary folder under --site (default: preliminary-design)")
    parser.add_argument("--gate-check", help=argparse.SUPPRESS)
    parser.add_argument("--base", type=Path, default=Path("cad/preliminary-design"),
                        help="The project's preliminary design folder, which holds releases/ (default: cad/preliminary-design under the current folder)")
    args = parser.parse_args()
    base = args.base.resolve()
    try:
        if not base.is_dir():
            raise ValueError("No preliminary design folder at " + args.base.as_posix() + ". Run this from the project root, or name the folder with --base")
        if args.design_name is not None and args.refresh_view:
            raise ValueError("--design-name goes with staging a version; a view refresh changes no name")
        if args.design_name is not None and not args.release:
            raise ValueError("--design-name goes with staging a version, as in stage_preliminary_review.py 1.0 --design-name \"NAME\"")
        if args.replaced_by is not None and not args.remove:
            raise ValueError("--replaced-by goes with --remove")
        season = base.parents[1].resolve()
        if args.set_status:
            site = season / args.site / args.preliminary
            if args.set_status[1] == "effective":
                if args.set_status[0] not in load_index(site)["releases"]:
                    raise ValueError("Unknown release: " + args.set_status[0])
                if args.reason:
                    raise ValueError("--reason applies to a withdrawal")
                # The stage gate runs here, once, on the committed design. An earlier verdict is never taken for it.
                stage_gate(season, args.set_status[0], args.budget_minutes, args.workers, args.gate_check, args.site, args.preliminary)
            set_status(site, *args.set_status, reason=args.reason)
        elif args.copy_inputs:
            copy_inputs(season, base, *args.copy_inputs)
        elif args.remove:
            remove(season, base, args.remove, args.replaced_by, args.site, args.preliminary)
        elif args.refresh_view:
            stage(season, base / "releases" / args.refresh_view, args.refresh_view, refresh=True, site_folder=args.site, preliminary_folder=args.preliminary)
        else:
            stage(season, base / "releases" / args.release, args.release, args.design_name, site_folder=args.site, preliminary_folder=args.preliminary)
    except (KeyError, ValueError, OSError) as error:
        sys.exit(str(error))
