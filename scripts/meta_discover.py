"""Folder-driven Empirical Meta Matrix, pressure sweeps, and Student-Pod Alliance Tournament.

Discovers every ``agent-frc/concept-alliance@1`` JSON file in ``--alliances-dir`` (or explicit
``--alliance`` paths), plays a symmetrized K x K round-robin matrix across optional environment
pressures (e.g. ``driver=rookie,veteran,elite``), computes clone-resistant Nash equilibrium
meta weights and best-response counters, exports talent-balanced ``agent-frc/concept-ecosystem@1``
casts for B1 conceptual design, and optionally packs the top championship 3D replay.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
from typing import Any

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)


def solve_nash_mixture(payoff_matrix: list[list[float]], iterations: int = 800) -> list[float]:
    """Compute a symmetric zero-sum Nash mixed strategy via regret matching (clone-resistant)."""
    n = len(payoff_matrix)
    if n == 0:
        return []
    if n == 1:
        return [1.0]
    regret = [0.0] * n
    strat_sum = [0.0] * n
    p = [1.0 / n] * n
    for _ in range(max(50, iterations)):
        payoffs = [sum(payoff_matrix[i][j] * p[j] for j in range(n)) for i in range(n)]
        expected = sum(p[i] * payoffs[i] for i in range(n))
        for i in range(n):
            regret[i] = max(0.0, regret[i] + (payoffs[i] - expected))
        tot = sum(regret)
        p = [r / tot for r in regret] if tot > 1e-12 else [1.0 / n] * n
        for i in range(n):
            strat_sum[i] += p[i]
    s_tot = sum(strat_sum)
    return [round(v / s_tot, 4) for v in strat_sum] if s_tot > 1e-12 else [round(1.0 / n, 4)] * n


def _role_class(nash_w: float, worst_m: float) -> str:
    if nash_w >= 0.25 and worst_m >= -1.0:
        return "meta-staple"
    if nash_w >= 0.10:
        return "counter-pick"
    if nash_w >= 0.02:
        return "niche"
    return "dominated"


def analyze_payoff_matrix(
    alliance_ids: list[str],
    meta_by_id: dict[str, dict[str, Any]],
    matrix: list[list[float]],
    wins: list[list[int]],
    ties: list[list[int]],
    diag_by_id: dict[str, dict[str, float]],
) -> dict[str, Any]:
    """Compute clone-resistant Nash standings, W-L-T record, regret, counters and role labels."""
    n = len(alliance_ids)
    nash = solve_nash_mixture(matrix)
    col_best = [max(matrix[k][j] for k in range(n)) for j in range(n)] if n else []

    rows = []
    for i, aid in enumerate(alliance_ids):
        others = [j for j in range(n) if j != i]
        mean_m = sum(matrix[i][j] for j in others) / len(others) if others else 0.0
        worst_j = min(others, key=lambda j: matrix[i][j]) if others else i
        best_j = max(others, key=lambda j: matrix[i][j]) if others else i
        worst_m = matrix[i][worst_j] if others else 0.0
        max_regret = max(col_best[j] - matrix[i][j] for j in range(n)) if n else 0.0
        w_cnt = sum(wins[i][j] for j in others)
        t_cnt = sum(ties[i][j] for j in others)
        l_cnt = sum(wins[j][i] for j in others)
        info = meta_by_id.get(aid) or {}
        rows.append({
            "id": aid,
            "name": info.get("name", aid),
            "authors": info.get("authors", []),
            "basis": info.get("basis", ""),
            "nashWeight": nash[i],
            "meanMargin": round(mean_m, 2),
            "worstMargin": round(worst_m, 2),
            "maxRegret": round(max_regret, 2),
            "wins": w_cnt,
            "losses": l_cnt,
            "ties": t_cnt,
            "roleClass": _role_class(nash[i], worst_m),
            "bestCounter": {"id": alliance_ids[worst_j], "margin": round(worst_m, 2)},
            "bestPrey": {"id": alliance_ids[best_j], "margin": round(matrix[i][best_j], 2)},
            "diagnostics": diag_by_id.get(aid, {}),
        })

    rows.sort(key=lambda r: (-round(r["nashWeight"], 3), -r["worstMargin"], -r["meanMargin"], r["id"]))
    for rank, row in enumerate(rows, 1):
        row["rank"] = rank
    record_sorted = sorted(rows, key=lambda r: (-(r["wins"] * 2 + r["ties"]), -r["meanMargin"], r["id"]))
    rec_rank = {r["id"]: idx + 1 for idx, r in enumerate(record_sorted)}
    for row in rows:
        row["recordRank"] = rec_rank[row["id"]]

    active_meta = [r["id"] for r in rows if r["nashWeight"] >= 0.08]
    return {
        "alliances": alliance_ids,
        "payoffMatrix": [[round(v, 2) for v in r] for r in matrix],
        "leaderboard": rows,
        "activeMetaCycle": len(active_meta) >= 2,
        "championId": rows[0]["id"] if rows else None,
        "topCounterId": rows[0]["bestCounter"]["id"] if rows else None,
    }


def discover_alliance_files(alliances_dir: Path | None, explicit: list[Path]) -> list[tuple[str, Path, dict[str, Any]]]:
    """Load all ``agent-frc/concept-alliance@1`` files from a folder and/or explicit paths."""
    paths: list[Path] = []
    if alliances_dir is not None:
        for p in sorted(alliances_dir.glob("*.json")):
            paths.append(p)
    paths.extend(explicit)
    seen: set[Path] = set()
    found: list[tuple[str, Path, dict[str, Any]]] = []
    for p in paths:
        rp = p.resolve()
        if rp in seen:
            continue
        seen.add(rp)
        doc = json.loads(rp.read_text(encoding="utf-8"))
        if doc.get("schema") != "agent-frc/concept-alliance@1":
            continue
        aid = str(doc.get("id") or rp.stem)
        found.append((aid, rp, doc))
    if len(found) < 2:
        raise ValueError("meta:discover requires at least 2 agent-frc/concept-alliance@1 JSON files")
    return found


def parse_pressures(raw: str | None) -> list[dict[str, Any]]:
    """Parse ``--pressures`` (e.g. ``default`` or ``driver=rookie,veteran,elite``)."""
    if not raw or raw.strip().lower() == "default":
        return [{"label": "default", "swap_drivers": [], "overrides": []}]
    if "=" not in raw:
        raise ValueError(f"Invalid --pressures '{raw}': expected 'default', 'driver=a,b,...', or 'speed=0.85,1.0,...'")
    axis, vals_str = raw.split("=", 1)
    axis = axis.strip().lower()
    vals = [v.strip() for v in vals_str.split(",") if v.strip()]
    if axis == "driver":
        return [{"label": f"driver={v}", "swap_drivers": [f"*={v}"], "overrides": []} for v in vals]
    if axis == "speed":
        return [{"label": f"speed={v}", "swap_drivers": [], "overrides": [f"*:drive.topSpeed={v}"]} for v in vals]
    raise ValueError(f"Unsupported --pressures axis '{axis}'; use 'driver' or 'speed'")


def _rel_posix(target: Path, base_dir: Path) -> str:
    return Path(os.path.relpath(target.resolve(), base_dir.resolve())).as_posix()


def _slot_binding(member: dict[str, Any], alliance_dir: Path, out_dir: Path, driver_override: str | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if member.get("bot"):
        out["bot"] = _rel_posix(alliance_dir / member["bot"], out_dir)
    if member.get("behavior"):
        out["behavior"] = _rel_posix(alliance_dir / member["behavior"], out_dir)
    if driver_override is not None:
        out["driver"] = driver_override
    elif member.get("driver") is not None:
        drv = str(member["driver"])
        if drv.lower() in ("elite", "veteran", "rookie", "erratic"):
            out["driver"] = drv.lower()
        else:
            out["driver"] = _rel_posix(alliance_dir / drv, out_dir)
    return out


def export_balanced_ecosystems(
    export_dir: Path,
    analysis: dict[str, Any],
    alliance_files: dict[str, tuple[Path, dict[str, Any]]],
) -> list[str]:
    """Export talent-balanced & counter-meta ``agent-frc/concept-ecosystem@1`` casts for B1 conceptual design."""
    export_dir.mkdir(parents=True, exist_ok=True)
    champ_id = analysis["championId"]
    counter_id = analysis["topCounterId"] or champ_id
    champ_path, champ_doc = alliance_files[champ_id]
    ctr_path, ctr_doc = alliance_files[counter_id]

    def _build_slots(blue_doc, blue_dir, red_doc, red_dir, *, rookie_partners: bool = False) -> dict[str, dict[str, Any]]:
        slots: dict[str, dict[str, Any]] = {}
        for m in blue_doc["members"]:
            s = int(m["slot"])
            if s == 1:
                continue  # Leave B1 open for the team's candidate concept
            drv = ("erratic" if s == 2 else "rookie") if rookie_partners else None
            slots[f"B{s}"] = _slot_binding(m, blue_dir, export_dir, drv)
        for m in red_doc["members"]:
            s = int(m["slot"])
            drv = "rookie" if rookie_partners else None
            slots[f"R{s}"] = _slot_binding(m, red_dir, export_dir, drv)
        return slots

    casts = {
        "emergent-champion-mirror.json": {
            "schema": "agent-frc/concept-ecosystem@1",
            "id": "emergent-champion-mirror",
            "name": f"Emergent Champion Mirror ({champ_id})",
            "basis": f"Places B1 into the #1 emergent alliance ({champ_id}) against a full mirror of {champ_id} to prevent 1-vs-5 roster imbalance.",
            "slots": _build_slots(champ_doc, champ_path.parent, champ_doc, champ_path.parent),
        },
        "emergent-best-counter.json": {
            "schema": "agent-frc/concept-ecosystem@1",
            "id": "emergent-best-counter",
            "name": f"Emergent Best Counter ({champ_id} vs {counter_id})",
            "basis": f"Tests B1 inside {champ_id}'s partner structure against its strongest empirical counter ({counter_id}).",
            "slots": _build_slots(champ_doc, champ_path.parent, ctr_doc, ctr_path.parent),
        },
        "quals-rookie-pressure.json": {
            "schema": "agent-frc/concept-ecosystem@1",
            "id": "quals-rookie-pressure",
            "name": f"Week-1 Qualification Pressure ({champ_id})",
            "basis": "Tests B1 with the emergent role structure under rookie/erratic human execution faults.",
            "slots": _build_slots(champ_doc, champ_path.parent, ctr_doc, ctr_path.parent, rookie_partners=True),
        },
    }
    written = []
    for fname, payload in casts.items():
        dst = export_dir / fname
        dst.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        written.append(fname)
    return written


def discover_meta(
    scenario_path: Path,
    alliances_dir: Path | None,
    explicit_alliances: list[Path],
    *,
    pressures_raw: str | None = None,
    seeds: int = 1,
    seconds: float | None = None,
    export_ecosystems_dir: Path | None = None,
    pack_top_replays_dir: Path | None = None,
) -> dict[str, Any]:
    """Run the folder-driven K x K alliance tournament across pressure slices."""
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from concept_rehearsal import _load_scenario_and_run, pack_replay_viewer

    entries = discover_alliance_files(alliances_dir, explicit_alliances)
    alliance_ids = [aid for aid, _, _ in entries]
    alliance_files = {aid: (p, doc) for aid, p, doc in entries}
    meta_by_id = {aid: doc for aid, _, doc in entries}
    pressures = parse_pressures(pressures_raw)
    n = len(entries)

    pressure_reports = []
    for pres in pressures:
        matrix = [[0.0] * n for _ in range(n)]
        wins = [[0] * n for _ in range(n)]
        ties = [[0] * n for _ in range(n)]
        diag_acc = {aid: {"windowWaitS": 0.0, "defendS": 0.0, "doubleCommits": 0.0, "corridorBlocks": 0.0, "n": 0} for aid in alliance_ids}

        def _acc_diag(aid: str, summary: dict[str, Any], prefix: str) -> None:
            buckets = summary.get("timeBuckets") or {}
            acc = diag_acc[aid]
            for rid, b in buckets.items():
                if rid.startswith(prefix):
                    acc["windowWaitS"] += float(b.get("windowWaitS", 0.0))
                    acc["defendS"] += float(b.get("defendS", 0.0))
                    acc["doubleCommits"] += float(b.get("doubleCommits", 0.0))
                    acc["corridorBlocks"] += float(b.get("corridorBlocks", 0.0))
                    acc["n"] += 1

        for i in range(n):
            for j in range(i, n):
                ai_id, ai_path, _ = entries[i]
                aj_id, aj_path, _ = entries[j]
                if i == j:
                    r = _load_scenario_and_run(
                        scenario_path, "kinematic", seconds, pres["overrides"], [], 1,
                        [], pres["swap_drivers"], None,
                        blue_alliance_path=ai_path, red_alliance_path=ai_path, save_frames=False,
                    )
                    _acc_diag(ai_id, r["summary"], "B")
                    continue
                margins = []
                for seed in range(1, max(1, seeds) + 1):
                    r_fwd = _load_scenario_and_run(
                        scenario_path, "kinematic", seconds, pres["overrides"], [], seed,
                        [], pres["swap_drivers"], None,
                        blue_alliance_path=ai_path, red_alliance_path=aj_path, save_frames=False,
                    )
                    m_fwd = float(r_fwd["summary"]["blueMatchPoints"] - r_fwd["summary"]["redMatchPoints"])
                    _acc_diag(ai_id, r_fwd["summary"], "B")
                    _acc_diag(aj_id, r_fwd["summary"], "R")

                    r_rev = _load_scenario_and_run(
                        scenario_path, "kinematic", seconds, pres["overrides"], [], seed,
                        [], pres["swap_drivers"], None,
                        blue_alliance_path=aj_path, red_alliance_path=ai_path, save_frames=False,
                    )
                    m_rev = float(r_rev["summary"]["redMatchPoints"] - r_rev["summary"]["blueMatchPoints"])
                    _acc_diag(ai_id, r_rev["summary"], "R")
                    _acc_diag(aj_id, r_rev["summary"], "B")

                    pair_m = 0.5 * (m_fwd + m_rev)
                    margins.append(pair_m)
                    if pair_m > 1e-6:
                        wins[i][j] += 1
                    elif pair_m < -1e-6:
                        wins[j][i] += 1
                    else:
                        ties[i][j] += 1
                        ties[j][i] += 1
                mean_pair = sum(margins) / len(margins)
                matrix[i][j] = mean_pair
                matrix[j][i] = -mean_pair

        diag_avg = {
            aid: {
                "meanWindowWaitS": round(d["windowWaitS"] / max(1, d["n"]), 1),
                "meanDefendS": round(d["defendS"] / max(1, d["n"]), 1),
                "meanDoubleCommits": round(d["doubleCommits"] / max(1, d["n"]), 2),
                "meanCorridorBlocks": round(d["corridorBlocks"] / max(1, d["n"]), 2),
            }
            for aid, d in diag_acc.items()
        }
        analyzed = analyze_payoff_matrix(alliance_ids, meta_by_id, matrix, wins, ties, diag_avg)
        pressure_reports.append({"pressure": pres["label"], **analyzed})

    primary = pressure_reports[-1]
    exported = export_balanced_ecosystems(export_ecosystems_dir, primary, alliance_files) if export_ecosystems_dir else []

    replay_packed = None
    if pack_top_replays_dir is not None and primary["championId"]:
        c_id = primary["championId"]
        o_id = primary["topCounterId"] or (alliance_ids[1] if len(alliance_ids) > 1 else c_id)
        trace = _load_scenario_and_run(
            scenario_path, "kinematic", seconds, pressures[-1]["overrides"], [], 1,
            [], pressures[-1]["swap_drivers"], None,
            blue_alliance_path=alliance_files[c_id][0], red_alliance_path=alliance_files[o_id][0], save_frames=True,
        )
        trace["scenarioId"] = f"{c_id}-vs-{o_id}"
        trace["title"] = f"Featured Match: {c_id} (BLUE) vs {o_id} (RED)"
        pack_replay_viewer(pack_top_replays_dir, [trace], "Kickoff Alliance Tournament")
        replay_packed = str(pack_top_replays_dir)

    return {
        "schema": "agent-frc/meta-discovery-report@1",
        "scenario": str(scenario_path),
        "seeds": seeds,
        "pressures": pressure_reports,
        "exportedEcosystems": exported,
        "packedReplayDir": replay_packed,
    }


def format_report_text(report: dict[str, Any]) -> str:
    lines = [f"Empirical Meta & Alliance Tournament ({report['scenario']}, seeds={report['seeds']})"]
    for slice_rep in report.get("pressures") or ():
        lines.append(f"\n=== Pressure: {slice_rep['pressure']} ===")
        lines.append("Rank | Alliance | Authors | W-L-T | Mean | Worst | Nash% | Class | Best Counter")
        for r in slice_rep.get("leaderboard") or ():
            auth = ", ".join(r.get("authors") or ()) or "-"
            wlt = f"{r['wins']}-{r['losses']}-{r['ties']}"
            ctr = f"{r['bestCounter']['id']} ({r['bestCounter']['margin']:+.1f})"
            lines.append(
                f"  #{r['rank']} | {r['id']} | {auth} | {wlt} | {r['meanMargin']:+.1f} | {r['worstMargin']:+.1f} | "
                f"{r['nashWeight'] * 100:4.0f}% | {r['roleClass']} | {ctr}"
            )
    if report.get("exportedEcosystems"):
        lines.append("\nExported balanced ecosystems: " + ", ".join(report["exportedEcosystems"]))
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="meta-discover", description="Folder-driven K x K alliance meta matrix, pressure sweeps, and student-pod tournament.")
    parser.add_argument("--scenario", required=True, type=Path)
    parser.add_argument("--alliances-dir", type=Path, default=None, help="Directory of agent-frc/concept-alliance@1 JSON files")
    parser.add_argument("--alliance", action="append", default=[], type=Path, dest="alliances", help="Explicit alliance JSON file(s)")
    parser.add_argument("--pressures", default="default", help="Pressure sweep: default | driver=rookie,veteran,elite | speed=3.5,4.2,5.0")
    parser.add_argument("--seeds", type=int, default=1)
    parser.add_argument("--seconds", type=float, default=None)
    parser.add_argument("--export-ecosystems", type=Path, default=None, help="Directory to write balanced agent-frc/concept-ecosystem@1 casts")
    parser.add_argument("--pack-top-replays", type=Path, default=None, help="Directory to pack the featured championship 3D replay viewer")
    parser.add_argument("--text", action="store_true", help="Print human-readable tournament leaderboard instead of JSON")
    parser.add_argument("--markdown-out", type=Path, default=None)
    parser.add_argument("--json-out", type=Path, default=None)
    args = parser.parse_args(argv)

    report = discover_meta(
        args.scenario, args.alliances_dir, args.alliances,
        pressures_raw=args.pressures, seeds=args.seeds, seconds=args.seconds,
        export_ecosystems_dir=args.export_ecosystems, pack_top_replays_dir=args.pack_top_replays,
    )
    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    if args.markdown_out is not None:
        args.markdown_out.parent.mkdir(parents=True, exist_ok=True)
        args.markdown_out.write_text(format_report_text(report) + "\n", encoding="utf-8")
    print(format_report_text(report) if args.text else json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
