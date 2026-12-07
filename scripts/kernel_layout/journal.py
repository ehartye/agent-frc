"""The log of a release, judge-log.json: one row for each check and subject, the latest run only.

A row says what ran, when, with what result and how long it took, and the commit of the design it ran on. A row is written
as its check finishes, and replaced the next time. The log is read to be shown, and to try the motion that failed last time
first. Nothing reads it to skip, carry, refuse or pass anything: edited, deleted or unreadable, it changes no verdict.

    {"check", "subject", "time", "result", "figure", "limit", "unit", "seconds", "full", "commit"}

full is whether the row is part of a run of the whole design, with nothing named. A weight row also names the rules folder
its limit came from. A row of named solids is under its own subject and names the motion and the solids it was limited to.
"""
import datetime
import json

from .files import replace_json

SCHEMA = "agent-frc/judge-log@1"
ORDER = ("structure", "readable", "cycle", "build", "weighed", "weight", "premise", "electrical", "attachment", "control", "clearance", "contacts",
         "squeeze", "withdrawal", "adjustment", "trial", "path", "interaction")


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def plain(time):
    """A Git time as the log writes times: in UTC, to the second."""
    return datetime.datetime.fromisoformat(time).astimezone(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


class Journal:
    def __init__(self, path):
        self.path, self.rows = path, {}
        try:
            for row in json.loads(path.read_text(encoding="utf-8"))["rows"]:
                self.rows[row["check"], row["subject"]] = row
        except (OSError, ValueError, KeyError, TypeError):
            self.rows = {}

    def row(self, check, subject):
        return self.rows.get((check, subject)) or {}

    def ran(self, check, subject):
        """When a check last ran on a subject, or None."""
        return self.row(check, subject).get("time")

    def put(self, row):
        self.rows[row["check"], row["subject"]] = row
        self.write()

    def drop(self, gone):
        """Drop the rows whose subject the design no longer has."""
        left = {key: row for key, row in self.rows.items() if not gone(row)}
        if len(left) != len(self.rows):
            self.rows = left
            self.write()

    def failed(self, checks):
        """The subjects whose last result of these checks was not a pass."""
        return {row["subject"] for row in self.rows.values() if row["check"] in checks and row.get("result") not in ("pass", "not judged")}

    def listed(self):
        place = {check: i for i, check in enumerate(ORDER)}
        return [self.rows[key] for key in sorted(self.rows, key=lambda key: (place.get(key[0], len(ORDER)), str(key[1])))]

    def write(self):
        replace_json(self.path, {"schema": SCHEMA, "rows": self.listed()})


def shown(journal, design):
    """The log as lines: each row's time beside the last commit that touched the design's own files."""
    commit, time = design.committed
    lines = ["The design's own files were last committed at " + plain(time) + " (" + commit[:12] + ")." if commit else "The design's own files were never committed.",
             "They have uncommitted edits: " + ", ".join(design.edits) if design.edits else "They have no uncommitted edits."]
    if not journal.rows:
        return [*lines, "Nothing has been judged yet."]
    table = [("check", "subject", "result", "ran", "design", "figure", "limit", "took", "run")]
    for row in journal.listed():
        unit = " " + row["unit"] if row.get("unit") else ""
        figure = lambda value: "" if value is None else (f"{value:.4g}" if isinstance(value, (int, float)) else str(value)) + unit
        commit = str(row.get("commit"))
        table.append((row["check"], row["subject"], str(row.get("result")), str(row.get("time")), commit if commit == "uncommitted" else commit[:12], figure(row.get("figure")),
                      figure(row.get("limit")), f"{row.get('seconds') or 0:.1f} s", "whole design" if row.get("full") else "on its own"))
    widths = [max(len(str(line[i])) for line in table) for i in range(len(table[0]))]
    return [*lines, *("  ".join(str(cell).ljust(width) for cell, width in zip(line, widths)).rstrip() for line in table)]
