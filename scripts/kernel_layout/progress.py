"""Where a run is, for another process to read while it runs: results/progress.json.

The judge rewrites the file whole as a check starts and ends, and at least every few seconds between, from a thread of its
own, so a worker that is stuck shows as a count that has not risen while the file keeps being written. --where reads it and
says one of: running, with how long there has been no progress; not responding (the process is there and its last word is
old); stopped early (the process is gone and the run never finished). Nothing else reads the file, and deleting it changes
no result. No finish time is guessed.

One run at a time judges a release: the lock is held by the operating system, so a killed run leaves none behind.
"""
import ctypes
import datetime
import json
import os
from pathlib import Path
import subprocess
import threading
import time

from .files import replace_json
from .journal import now

SCHEMA = "agent-frc/judge-progress@1"
FILE, LOCK = "progress.json", ".judge.lock"
EVERY_S = 2.0           # how often the file is rewritten between checks; the promise is 5 s
SAY_S = 5.0             # how often a long check says on standard output how far it is
STILL_S = 10            # a count that has not risen for this long is said to be still
SILENT_S = 30           # a process whose last word is older than this is not responding


def process_started(number):
    """When a process of this number started, as the system states it, or None when there is none. A number is used again
    after its process ends, so the number alone does not say that a run is still there."""
    if os.name == "nt":
        kernel = ctypes.windll.kernel32
        kernel.OpenProcess.restype = ctypes.c_void_p
        handle = ctypes.c_void_p(kernel.OpenProcess(0x1000, False, int(number)))        # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle.value:
            return None
        try:
            code, times = ctypes.c_ulong(), [ctypes.c_ulonglong() for _ in range(4)]
            kernel.GetExitCodeProcess(handle, ctypes.byref(code))
            kernel.GetProcessTimes(handle, *(ctypes.byref(t) for t in times))
            return str(times[0].value) if code.value == 259 else None                   # STILL_ACTIVE
        finally:
            kernel.CloseHandle(handle)
    try:
        fields = Path(f"/proc/{int(number)}/stat").read_text(encoding="utf-8").rsplit(")", 1)[1].split()
        return None if fields[0] in "ZX" else fields[19]
    except (OSError, IndexError):
        pass
    if Path("/proc/self/stat").exists():
        return None
    found = subprocess.run(["ps", "-o", "lstart=", "-p", str(int(number))], capture_output=True, text=True)
    return found.stdout.strip() or None


class Lock:
    """The one run of a release. Raises BlockingIOError when another run holds it."""

    def __init__(self, folder):
        self.handle = (Path(folder) / LOCK).open("a+b")
        try:
            if os.name == "nt":
                import msvcrt
                self.handle.seek(0)
                msvcrt.locking(self.handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as problem:
            self.handle.close()
            raise BlockingIOError("held") from problem

    def release(self):
        self.handle.close()


def named(row):
    return row["check"] + " of " + row["subject"]


def count_words(row):
    """How far into a check a run is: "4,810 of 27,028 pairs", and for a trial its run and step."""
    if row.get("done") is None:
        return ""
    if row.get("run"):
        return f", run {row['run']}, {row['runsDone']} of at most {row['runsAtMost']} runs done, step {row['done']:,} of {row['of']:,}"
    end = f" at {row['setting']:g}" if row.get("setting") is not None else ""
    return end + f", {row['done']:,} of {row['of']:,} {row.get('unit') or 'pairs'}"


class Progress:
    """Keeps progress.json while a run is on. say is given the same lines as they are said on standard output."""

    def __init__(self, folder, release, asked, journal, say):
        self.path, self.say, self.journal = Path(folder) / FILE, say, journal
        self.held = {"schema": SCHEMA, "release": release, "process": os.getpid(), "processStarted": process_started(os.getpid()), "asked": asked, "started": now(),
                     "state": "running", "level": None, "check": None, "subject": None, "done": None, "of": None, "now": [], "finished": [], "left": [], "failures": [],
                     "countRose": now(), "updated": now()}
        self.began, self.guard, self.going, self.began_at = time.perf_counter(), threading.RLock(), {}, {}
        self.ended, self.counts, self.said = threading.Event(), {}, time.monotonic()
        self.thread = threading.Thread(target=self._keep, daemon=True)
        self.write()
        self.thread.start()

    def _keep(self):
        while not self.ended.wait(EVERY_S):
            self.write()
            self.say_where()

    def write(self):
        with self.guard:
            self.held["updated"] = now()
            first = next(iter(self.going.values()), None)
            self.held["now"] = list(self.going.values())
            for key in ("level", "check", "subject", "done", "of"):
                self.held[key] = first.get(key) if first else None
            try:
                replace_json(self.path, self.held, 0.5)
            except OSError:
                pass        # a reader holds it or it was taken away: the next word is written again

    def say_where(self):
        """Say where a long check is, at most every few seconds."""
        with self.guard:
            rows = [(dict(row), time.perf_counter() - self.began_at[key]) for key, row in self.going.items()]
            if not rows or time.monotonic() - self.said < SAY_S:
                return
            self.said = time.monotonic()
        for row, seconds in rows:
            self.say(f"  level {row['level']}, {named(row)}{count_words(row)}, {seconds:.0f} s so far")

    def plan(self, left):
        with self.guard:
            self.held["left"] = left

    def rose(self):
        self.held["countRose"] = now()

    def start(self, row):
        """A check starts, or is first heard of: it is under way from now."""
        key = (row["check"], row["subject"])
        with self.guard:
            if key in self.going:
                return
            past, self.began_at[key] = self.journal.row(*key).get("seconds"), time.perf_counter()
            self.going[key] = {"level": row["level"], "check": row["check"], "subject": row["subject"], "since": now(), "done": None, "of": None,
                               **({"pastSeconds": past} if past is not None else {})}
        self.write()

    def heard(self, row, **more):
        """How far into a check the run is. A count that is higher than before is progress."""
        key = (row["check"], row["subject"])
        self.start(row)
        with self.guard:
            going = self.going[key]
            mark = (more.get("run"), more.get("runsDone"), more.get("setting"), more.get("part"))
            if self.counts.get(key, (None, -1))[0] != mark or more["done"] > self.counts[key][1]:
                self.counts[key] = (mark, more["done"])
                self.rose()
            going.update(more)
        if time.monotonic() - self.said >= SAY_S:
            self.write()

    def seconds(self, row):
        """How long a check has been under way, as a person watching a clock would count it."""
        began = self.began_at.get((row["check"], row["subject"]))
        return 0.0 if began is None else time.perf_counter() - began

    def finish(self, row):
        key = (row["check"], row["subject"])
        with self.guard:
            self.going.pop(key, None)
            self.began_at.pop(key, None)
            self.held["left"] = [r for r in self.held["left"] if (r["check"], r["subject"]) != key]
            self.held["finished"].append({k: row[k] for k in ("level", "check", "subject", "result", "seconds")})
            if row["result"] not in ("pass", "not judged"):
                self.held["failures"].append(row["text"])
            self.rose()
            self.said = time.monotonic()
        self.write()

    def end(self, state, words):
        """The run ended: finished, or stopped early by an error or by a person."""
        self.ended.set()
        self.thread.join(5)
        with self.guard:
            self.held.update(state=state, words=words, seconds=time.perf_counter() - self.began)
            if state == "finished":
                self.going.clear()
        self.write()


def ago(text):
    return (datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))).total_seconds()


def where(folder):
    """Where a run is, or how it ended, as lines. It only reads."""
    path = Path(folder) / FILE
    for attempt in range(20):
        try:
            held = json.loads(path.read_text(encoding="utf-8"))
            break
        except FileNotFoundError:
            return ["No run has been started here, or its progress file was taken away."]
        except (OSError, ValueError):
            if attempt == 19:
                return ["The progress file cannot be read: " + str(path)]
            time.sleep(0.05)
    checks, going = held.get("finished", []), held.get("now", [])
    on = "; ".join("level " + str(r["level"]) + ", " + named(r) + count_words(r) + f", {ago(r['since']):.0f} s in"
                   + (f" (last time this check took {r['pastSeconds']:.1f} s)" if r.get("pastSeconds") is not None else "") for r in going) or "between checks"
    if held["state"] == "finished":
        first = "finished: " + held.get("words", "")
    elif held["state"] != "running" or process_started(held["process"]) != held["processStarted"]:
        first = "stopped early, on " + on
    elif ago(held["updated"]) > SILENT_S:
        first = f"not responding: its last word is {ago(held['updated']):.0f} s old, on " + on
    else:
        still = ago(held["countRose"])
        first = ("running" if still < STILL_S else f"running, no progress for {still:.0f} s") + ": " + on
    lines = [first, f"asked: {held['asked']}, started {held['started']} by process {held['process']}, last word {ago(held['updated']):.0f} s ago",
             f"{len(checks)} check{'' if len(checks) == 1 else 's'} finished in {sum(r['seconds'] or 0 for r in checks):.1f} s; {len(held.get('left', []))} left"]
    return [*lines, "failures so far: " + ("; ".join(held["failures"]) if held.get("failures") else "none")]


def running(folder):
    """What the run that holds the release was asked, and its process."""
    try:
        held = json.loads((Path(folder) / FILE).read_text(encoding="utf-8"))
        return f"{held['asked']} (process {held['process']}, started {held['started']})"
    except (OSError, ValueError, KeyError):
        return "another run"
