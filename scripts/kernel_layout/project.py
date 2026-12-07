"""The project a release is judged in: its Git checkout, the files the structure prescribes, and what Git says of the design.

scripts/project-structure.mjs reads the structure (templates/project-structure.json) and lists what is missing, misplaced or
unreadable. Nothing here searches for a file, and nothing names another location: the judge runs where the design lives.
Git is asked two things about the design's own files, the last commit that touched them and whether they have uncommitted
edits, for the log to show. Neither decides anything.
"""
from dataclasses import dataclass
import json
from pathlib import Path
import subprocess

SCRIPT = Path(__file__).resolve().parents[1] / "project-structure.mjs"
WRITTEN = ("results", "judge-log.json", "gate.json")


class Refused(ValueError):
    """Why nothing was judged: every problem, listed at once."""

    def __init__(self, what, problems):
        self.problems = list(problems)
        super().__init__("Refused " + what + ": " + str(len(self.problems)) + " problem" + ("" if len(self.problems) == 1 else "s") + ".\n"
                         + "\n".join("- " + p for p in self.problems))


@dataclass
class Project:
    """One release of one project, as the structure prescribes it."""
    root: Path
    release: str
    folder: Path | None     # the release folder
    files: dict             # {entry of the structure: project path} for each thing that is there
    problems: list          # [(entry of the structure, text)]
    notes: list

    def path(self, entry):
        return self.root / self.files[entry] if entry in self.files else None

    @property
    def results(self):
        return self.folder / "results"

    @property
    def log(self):
        return self.folder / "judge-log.json"

    @property
    def field(self):
        return self.root / "cad/field"

    def relative(self, path):
        return Path(path).relative_to(self.root).as_posix()


def find(start, release, full=False):
    """The project around a folder, with everything the structure prescribes for a release that is not there."""
    run = subprocess.run(["node", str(SCRIPT), str(release), *(["--full"] if full else [])], cwd=start, capture_output=True, text=True, encoding="utf-8")
    if run.returncode:
        raise Refused("at level 0, structure", [(run.stderr or run.stdout).strip()])
    found = json.loads(run.stdout)
    root = Path(found["root"])
    return Project(root=root, release=found["release"], folder=root / found["folder"] if found["folder"] else None, files=found["files"],
                   problems=[(p["id"], p["text"]) for p in found["problems"]], notes=found["notes"])


class Design:
    """What Git says of the design's own files: everything in the release folder but what the judge writes."""

    def __init__(self, project):
        own = [project.relative(project.folder), *(":(exclude)" + project.relative(project.folder / name) for name in WRITTEN)]
        ask = lambda *args: subprocess.Popen(["git", "-C", str(project.root), *args, "--", *own], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8")
        self.project, self._log = project, ask("log", "-1", "--format=%H %cI")
        self._status, self._found = ask("-c", "core.quotePath=false", "status", "--porcelain", "--untracked-files=all"), None

    def _read(self):
        if self._found is None:
            last, status = self._log.communicate()[0].split(), self._status.communicate()[0].splitlines()
            prefix = self.project.relative(self.project.folder) + "/"
            names = sorted(line[3:].strip('"').split(" -> ")[-1].removeprefix(prefix) for line in status if line.strip())
            self._found = (last[0], last[1]) if last else (None, None), names
        return self._found

    @property
    def committed(self):
        """(the last commit that touched the design's own files, its time), or (None, None)."""
        return self._read()[0]

    @property
    def edits(self):
        """The design's own files with uncommitted edits."""
        return self._read()[1]

    @property
    def commit(self):
        """The commit a result is of, or "uncommitted"."""
        return self.committed[0] if self.committed[0] and not self.edits else "uncommitted"
