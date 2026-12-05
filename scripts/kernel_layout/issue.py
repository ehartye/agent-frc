"""Publish a complete layout check and its physical playback as one selectable issue."""
import gzip
import json
from pathlib import Path
import re

from atomic_file import write_atomic
from native_job import lease
from .files import read, reference, require
from .inputs import SCHEMA

FORMAT = "agent-frc/layout-issue@1"
INDEX = "layout-issue.json"
CAPTURE = "playback.json.gz"
VERDICT = "layout-verdict.json"
VERDICT_SCHEMA = "agent-frc/layout-verdict@1"
RUN = re.compile(r"layout-[a-z0-9_]+")


def locations(root, file):
    """Only the authored references a presentation command needs."""
    judgement = read(file)
    require(isinstance(judgement, dict) and judgement.get("schema") == SCHEMA,
            "Use a preliminary design judgement to select its issued layout evidence.")
    problems = []
    records = reference(root, judgement.get("records"), "records", problems, kind="folder")
    require(not problems, "Refused the issued evidence: " + "; ".join(problems))
    return records, judgement


def index_of(records):
    path = records / INDEX
    if not path.is_file():
        return None
    state = read(path)
    require(isinstance(state, dict) and set(state) == {"schema", "latest", "reviewed"}
            and state["schema"] == FORMAT and isinstance(state["latest"], str)
            and RUN.fullmatch(state["latest"]) and (state.get("reviewed") is None or
                isinstance(state["reviewed"], str) and RUN.fullmatch(state["reviewed"])),
            "The layout issue index cannot be read. Run a fresh layout check to issue new evidence.")
    return state


def select(records, *, review=False):
    """Capture the index once. A later publication cannot change the selected files."""
    state = index_of(records)
    require(state is not None, "No issued layout verdict. Run design preliminary-check before reading its evidence.")
    name = (state["reviewed"] or state["latest"]) if review else state["latest"]
    folder = (records / name).resolve()
    require(folder.parent == records.resolve() and folder.is_dir(), "The selected issued layout folder is missing.")
    return folder, state["latest"]


def verdict_at(folder, judgement):
    verdict = read(folder / VERDICT)
    require(isinstance(verdict, dict) and verdict.get("schema") == VERDICT_SCHEMA and verdict.get("issue") == judgement.get("issue"),
            "The issued layout verdict does not identify this judgement.")
    return verdict


def publish(records, attempt, verdict, playback):
    """Make the complete immutable attempt visible with one atomic index replacement."""
    content = json.dumps(playback, allow_nan=False, separators=(",", ":")).encode("utf-8")
    (attempt / CAPTURE).write_bytes(gzip.compress(content, compresslevel=6, mtime=0))
    (attempt / VERDICT).write_text(json.dumps(verdict, indent=1, allow_nan=False) + "\n", encoding="utf-8", newline="\n")
    index = records / INDEX
    with lease(index, publication=True):
        previous = index_of(records)
        checked = attempt.name if verdict["status"] == "layout-checked" else (previous or {}).get("reviewed")
        state = dict(schema=FORMAT, latest=attempt.name, reviewed=checked)
        write_atomic(index, (json.dumps(state, indent=1) + "\n").encode("utf-8"))
