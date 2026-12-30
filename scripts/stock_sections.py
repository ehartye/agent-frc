"""Measure directed changes in placed, piecewise-extruded solid stock."""
import argparse
import json
from pathlib import Path

from component_shape import compare_components
from evidence_io import pinned, read, require
from solid_primitives import direction, entities
from stock_section_measure import boundary_reserve, compare_limit, section_operation, stations, stock_difference


def run(root, plan):
    require(plan["schema"] == "agent-frc/stock-sections@1", "Invalid stock comparison plan")
    before, after = (pinned(root, plan[key]) for key in ("before", "after"))
    rows = plan["comparisons"]
    require(isinstance(rows, list) and rows and len({r["afterSolid"] for r in rows}) == len(rows),
            "Select unique installed solids")
    requests = [(r["afterSolid"], before, r["beforeSolid"], r["worldTransform"]) for r in rows]
    axes = {r["afterSolid"]: r["axisWorld"] for r in rows}
    comparisons = compare_components(after, requests, section_axes=axes)
    for row in rows:
        result = comparisons[row["afterSolid"]]
        resolution = row["resolutionMm3"]
        verdict = compare_limit(result["stockSections"], resolution)
        if result.get("measurementStatus") != "open" and max(result["absentMm3"], result["extraMm3"]) > resolution:
            verdict = "fail"
        elif verdict == "pass" and result.get("measurementStatus") == "open":
            verdict = "open"
        result["sourceMatch"] = verdict
    return {"beforeSha256": plan["before"]["sha256"], "afterSha256": plan["after"]["sha256"],
            "placements": rows, "comparisons": comparisons}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("plan", type=Path)
    args = parser.parse_args()
    report = run(args.project.resolve(), read(args.plan))
    print(json.dumps(report, indent=2, allow_nan=False))
    raise SystemExit(int(any(r["sourceMatch"] != "pass" for r in report["comparisons"].values())))
