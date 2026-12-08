"""Zero-bot Kickoff whiteboard proposal validator (rules score + supply & clock conservation).

Evaluates a whiteboard alliance proposal (``agent-frc/kickoff-proposal@1`` or raw ``game_model``
``MatchLog`` JSON) without running any simulated robot:
1. Scores official match points, ranking points, thresholds and incomplete/unsettled rules via ``game_model.score``.
2. Checks finite piece-supply conservation against ``game_model.answers["supply"]``.
3. Checks per-robot and alliance-wide clock/travel-time conservation against ``game_model.answers["clock"]``.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Any

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)


class ProposalInputError(ValueError):
    """Raised when a whiteboard proposal or match log is invalid or missing required fields."""


def _si(obj: Any, default: float | None = None) -> float | None:
    if isinstance(obj, dict) and isinstance(obj.get("si"), (int, float)):
        return float(obj["si"])
    return default


def _period_durations(answers_doc: dict[str, Any]) -> tuple[dict[str, float], float, int]:
    clock = answers_doc.get("clock") or {}
    robots_per = max(1, int(round(_si(clock.get("robots_per_alliance"), 3.0) or 3.0)))
    match_end = float(_si(clock.get("match_end"), 150.0) or 150.0)
    durations: dict[str, float] = {}
    active_total = 0.0
    for phase in clock.get("phases") or ():
        s = _si(phase.get("start"), 0.0) or 0.0
        e = _si(phase.get("end"), s) or s
        dur = max(0.0, e - s)
        ctrl = str(phase.get("control", ""))
        if ctrl != "NO_CONTROL":
            active_total += dur
        term = phase.get("term")
        if isinstance(term, str) and term.strip():
            durations[term.strip().lower()] = dur
        for rid in (phase.get("trace") or {}).get("rows") or ():
            durations[str(rid)] = dur
    if active_total <= 0.0:
        active_total = match_end
    return durations, active_total, robots_per


def _supply_bounds(answers_doc: dict[str, Any]) -> tuple[int, bool]:
    supply = answers_doc.get("supply") or {}
    supplies = supply.get("supplies") or ()
    total_rows = [row for row in supplies if row.get("total")]
    rows = total_rows if total_rows else [row for row in supplies if not row.get("share_of")]
    max_stock = 0
    for row in rows:
        most = _si(row.get("most"))
        least = _si(row.get("least"), 0.0) or 0.0
        count = int(round(most if most is not None else least))
        if row.get("whose") == "EACH_ROBOT":
            robots_per = max(1, int(round(_si((answers_doc.get("clock") or {}).get("robots_per_alliance"), 3.0) or 3.0)))
            count *= robots_per
        max_stock += max(0, count)
    has_routes = bool(supply.get("routes"))
    return max_stock, has_routes


def _piece_achievement_ids(answers_doc: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    for award in (answers_doc.get("scoring") or {}).get("awards") or ():
        if award.get("pieces"):
            for rid in (award.get("trace") or {}).get("rows") or ():
                if str(rid).startswith("ach."):
                    out.add(str(rid))
    return out


def _award_period_map(answers_doc: dict[str, Any]) -> dict[str, set[str]]:
    """Return {achievement_id: {period_ids...}} for achievements paid by any scoring award or threshold."""
    paid: dict[str, set[str]] = {}
    scoring = answers_doc.get("scoring") or {}
    for award in scoring.get("awards") or ():
        rows = [str(r) for r in ((award.get("trace") or {}).get("rows") or ())]
        achs = [r for r in rows if r.startswith("ach.")]
        periods = [r for r in rows if r.startswith("period.")]
        for p_item in award.get("periods") or ():
            if isinstance(p_item, str):
                periods.append(p_item)
        p_set = set(periods) if periods else {"*"}
        for a in achs:
            paid.setdefault(a, set()).update(p_set)
    for thr in scoring.get("thresholds") or ():
        rows = [str(r) for r in ((thr.get("trace") or {}).get("rows") or ())]
        for r in rows:
            if r.startswith("ach."):
                paid.setdefault(r, set()).add("*")
    return paid


def _derive_credit_lead_match_log(season: Any, match_log_raw: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    """Auto-derive CreditLead-split shift achievements when a proposal logs base counts per shift + AUTO counts."""
    import copy
    from game_model.terms import CreditLead

    # Find achievements whose definition has a CreditLead test and split variants (e.g. *-auto-leader / *-not-auto-leader).
    lead_achs = [
        (aid, ach)
        for aid, ach in getattr(season, "achievements", {}).items()
        if getattr(getattr(ach, "test", None), "credit_lead", None) is not None
        and isinstance(getattr(ach.test, "credit_lead", None), CreditLead)
    ]
    if not lead_achs:
        return match_log_raw, []
    lead_id = lead_achs[0][0]
    # Find achievements that are paid in shift periods and require lead_id vs not lead_id.
    pos_variants: list[str] = []
    neg_variants: list[str] = []
    shift_periods: set[str] = set()
    for aw in getattr(season, "awards", ()):
        a_id = getattr(aw, "achievement", "")
        if not a_id:
            continue
        if a_id.endswith("-auto-leader") or ("leader" in a_id and "not" not in a_id):
            pos_variants.append(a_id)
            if getattr(aw, "period", None):
                shift_periods.add(str(aw.period))
        elif "not-auto-leader" in a_id or ("not" in a_id and "leader" in a_id):
            neg_variants.append(a_id)
            if getattr(aw, "period", None):
                shift_periods.add(str(aw.period))
    if not (pos_variants and neg_variants and shift_periods):
        return match_log_raw, []

    base_ach = pos_variants[0].rsplit("-auto-leader", 1)[0]
    alliances = match_log_raw.get("alliances") or []
    already_split = any(
        str(row.get("achievement", "")) in (pos_variants[0], neg_variants[0], lead_id)
        for al in alliances
        for row in (al.get("happened") or ())
    )
    if already_split:
        return match_log_raw, []

    # Check if alliances logged base_ach in any shift period and in period.auto.
    auto_totals: dict[str, int] = {}
    has_shift_base = False
    for al in alliances:
        al_name = str(al.get("alliance", "")).upper()
        for row in al.get("happened") or ():
            ach = str(row.get("achievement", ""))
            per = str(row.get("period", ""))
            cnt = int(row.get("count", 0))
            if ach == base_ach and per == "period.auto":
                auto_totals[al_name] = auto_totals.get(al_name, 0) + cnt
            if ach == base_ach and per in shift_periods and cnt > 0:
                has_shift_base = True
    if not has_shift_base or not auto_totals:
        return match_log_raw, []

    leader_al = max(auto_totals.items(), key=lambda kv: kv[1])[0]
    derived = copy.deepcopy(match_log_raw)
    notes: list[str] = [f"Auto-derived {lead_id} for {leader_al} and shift-split {base_ach} rows from period.auto counts."]
    for al in derived.get("alliances") or ():
        al_name = str(al.get("alliance", "")).upper()
        is_leader = al_name == leader_al
        new_rows = []
        if is_leader:
            new_rows.append({"achievement": lead_id, "period": "period.auto", "count": 1})
        for row in al.get("happened") or ():
            if str(row.get("achievement", "")) == base_ach and str(row.get("period", "")) in shift_periods:
                nr = dict(row)
                nr["achievement"] = pos_variants[0] if is_leader else neg_variants[0]
                new_rows.append(nr)
            else:
                new_rows.append(row)
        al["happened"] = new_rows
    return derived, notes


def check_proposal_against_answers(answers_doc: dict[str, Any], proposal_doc: dict[str, Any]) -> dict[str, Any]:
    """Check a whiteboard proposal's piece conservation and clock/travel-time feasibility against ``answers``."""
    match_log = proposal_doc["matchLog"] if "matchLog" in proposal_doc else proposal_doc
    assump = dict(proposal_doc.get("feasibilityAssumptions") or {})
    overrides = dict(proposal_doc.get("cycleOverrides") or {})

    period_durs, active_clock_s, robots_per = _period_durations(answers_doc)
    max_stock, has_routes = _supply_bounds(answers_doc)
    piece_achs = _piece_achievement_ids(answers_doc)
    award_periods = _award_period_map(answers_doc)

    free_speed = max(0.5, float(assump.get("freeSpeedMps", 4.2)))
    eff = max(0.2, min(1.0, float(assump.get("efficiencyFactor", 0.72))))
    round_trip_m = max(0.0, float(assump.get("defaultRoundTripM", 8.5)))
    auto_round_trip_m = max(0.0, float(assump.get("autoRoundTripM", round_trip_m)))
    handling_s = max(0.0, float(assump.get("defaultHandlingS", 1.8)))
    per_piece_s = max(
        0.0,
        float(assump.get("handlingPerPieceS", float(assump.get("intakeS", 0.0)) + float(assump.get("releaseS", 0.0)))),
    )
    pieces_per_trip = max(1.0, float(assump.get("piecesPerTrip", assump.get("capacity", 1.0))))
    recycled = bool(assump.get("recycledStock", has_routes))
    default_trip_s = round_trip_m / (free_speed * eff) + handling_s + pieces_per_trip * per_piece_s
    default_cycle_s = default_trip_s / pieces_per_trip

    findings: list[dict[str, Any]] = []
    alliances_report: dict[str, Any] = {}

    for entry in match_log.get("alliances") or ():
        al = str(entry.get("alliance", "UNKNOWN")).upper()
        proposed_pieces = 0
        total_req_s = 0.0
        per_robot_s: dict[int, float] = {}
        per_period_s: dict[str, float] = {}
        for row in entry.get("happened") or ():
            ach_id = str(row.get("achievement", ""))
            cnt = int(row.get("count", 0))
            if cnt <= 0:
                continue
            period_id = row.get("period")
            paid_periods = award_periods.get(ach_id)
            if award_periods and (paid_periods is None or ("*" not in paid_periods and isinstance(period_id, str) and period_id not in paid_periods)):
                related = sorted(p for p in (paid_periods or ()) if p != "*")
                hint = f" (pays in: {', '.join(related)})" if related else " (no award pays this achievement in this period)"
                findings.append({
                    "severity": "WARN",
                    "code": "uncredited-count",
                    "alliance": al,
                    "detail": f"Logged {cnt} x {ach_id} in {period_id or 'unspecified period'} earns 0 points{hint}.",
                })
            ov = overrides.get(ach_id) or {}
            is_piece = (ach_id in piece_achs) or (not piece_achs and cnt > 1) or bool(ov.get("consumesPiece"))
            if is_piece:
                proposed_pieces += cnt
            base_rt = auto_round_trip_m if period_id == "period.auto" else round_trip_m
            rt_m = float(ov.get("roundTripM", base_rt))
            h_s = float(ov.get("handlingS", handling_s))
            pp_s = float(ov.get("handlingPerPieceS", per_piece_s))
            ppt = max(1.0, float(ov.get("piecesPerTrip", ov.get("capacity", pieces_per_trip))))
            if "cycleS" in ov:
                need_s = cnt * float(ov["cycleS"])
            elif is_piece:
                trips = max(1, int((cnt + ppt - 1) // ppt)) if ppt > 1.0 else cnt
                need_s = trips * (rt_m / (free_speed * eff) + h_s) + cnt * pp_s
            else:
                need_s = float(ov.get("fixedS", 2.5)) * cnt
            total_req_s += need_s
            robot_slot = row.get("robot")
            if isinstance(robot_slot, int):
                per_robot_s[robot_slot] = per_robot_s.get(robot_slot, 0.0) + need_s
            if isinstance(period_id, str) and period_id in period_durs:
                per_period_s[period_id] = per_period_s.get(period_id, 0.0) + need_s

        alliance_budget_s = robots_per * active_clock_s
        util = total_req_s / max(1e-6, alliance_budget_s)
        turnovers = round(proposed_pieces / max_stock, 2) if (max_stock > 0 and proposed_pieces > 0) else 0.0

        if not recycled and max_stock > 0 and proposed_pieces > max_stock:
            findings.append({
                "severity": "FAIL",
                "code": "supply-exceeded",
                "alliance": al,
                "detail": f"Proposed {proposed_pieces} non-recycled pieces exceeds finite season supply ({max_stock}).",
            })
        if util > 1.0:
            findings.append({
                "severity": "FAIL",
                "code": "clock-exceeded",
                "alliance": al,
                "detail": f"Proposed cycles require {total_req_s:.1f} robot-s across {alliance_budget_s:.1f} available robot-s ({util * 100:.0f}% utilization).",
            })
        elif util >= 0.80:
            findings.append({
                "severity": "WARN",
                "code": "clock-tight",
                "alliance": al,
                "detail": f"Alliance clock utilization is tight ({util * 100:.0f}%, {total_req_s:.1f}/{alliance_budget_s:.1f} robot-s); vulnerable to traffic or defense.",
            })

        for slot, r_sec in sorted(per_robot_s.items()):
            r_util = r_sec / max(1e-6, active_clock_s)
            if r_util > 1.0:
                findings.append({
                    "severity": "FAIL",
                    "code": "robot-clock-exceeded",
                    "alliance": al,
                    "detail": f"Robot slot {slot} requires {r_sec:.1f}s in a {active_clock_s:.1f}s active match ({r_util * 100:.0f}%).",
                })

        for pid, p_sec in sorted(per_period_s.items()):
            p_budget = robots_per * period_durs[pid]
            if p_budget > 0 and p_sec > p_budget:
                findings.append({
                    "severity": "FAIL",
                    "code": "period-clock-exceeded",
                    "alliance": al,
                    "detail": f"Period {pid} requires {p_sec:.1f} robot-s in {p_budget:.1f} available robot-s.",
                })

        alliances_report[al] = {
            "proposedPieces": proposed_pieces,
            "finiteSupplyBound": max_stock,
            "recycledStock": recycled,
            "inventoryTurnovers": turnovers,
            "requiredRobotS": round(total_req_s, 2),
            "availableRobotS": round(alliance_budget_s, 2),
            "clockUtilization": round(util, 3),
        }

    verdict = "FAIL" if any(f["severity"] == "FAIL" for f in findings) else ("TIGHT" if findings else "PASS")
    return {
        "verdict": verdict,
        "robotsPerAlliance": robots_per,
        "activeClockS": round(active_clock_s, 2),
        "defaultTripS": round(default_trip_s, 2),
        "defaultPiecesPerTrip": round(pieces_per_trip, 2),
        "defaultMinCycleS": round(default_cycle_s, 2),
        "alliances": alliances_report,
        "findings": findings,
    }


def _load_season(spec: str):
    from game_model.cli import INSTALLED, load

    p = Path(spec)
    if spec == "example" or p.exists():
        return load(spec)
    return load(f"{INSTALLED}{spec}")


def evaluate_proposal(season_spec: str, proposal_path: Path) -> dict[str, Any]:
    """Score a whiteboard proposal with ``game_model.score`` and check physical conservation."""
    from game_model.answers import answers
    from game_model.matchlog import LogError, log_from_json
    from game_model.score import score

    try:
        proposal_doc = json.loads(proposal_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ProposalInputError(f"Could not read proposal {proposal_path}: {exc}") from exc
    if not isinstance(proposal_doc, dict):
        raise ProposalInputError(f"Proposal {proposal_path} must be a JSON object.")

    match_log_raw = proposal_doc["matchLog"] if "matchLog" in proposal_doc else proposal_doc
    try:
        season = _load_season(season_spec)
        answers_doc = answers(season)
        derived_log, derivation_notes = _derive_credit_lead_match_log(season, match_log_raw)
        ms = score(season, log_from_json(derived_log))
    except (LogError, KeyError, ValueError, TypeError, OSError) as exc:
        raise ProposalInputError(str(exc)) from exc
    effective_doc = {**proposal_doc, "matchLog": derived_log} if "matchLog" in proposal_doc else derived_log
    conservation = check_proposal_against_answers(answers_doc, effective_doc)
    if derivation_notes:
        conservation["derivationNotes"] = derivation_notes

    official = {}
    for al, res in ms.alliances.items():
        official[al.name] = {
            "matchPoints": float(res.match_points.si) if res.match_points is not None else None,
            "rankingPoints": float(res.ranking_points.si) if res.ranking_points is not None else None,
            "result": res.result.name,
            "reached": list(res.reached),
            "lines": [{"id": rid, "label": lbl, "amount": repr(amt)} for rid, lbl, amt in res.lines],
            "notes": list(res.notes),
        }
    return {
        "schema": "agent-frc/proposal-check-result@1",
        "proposalId": proposal_doc.get("id", proposal_path.stem),
        "title": proposal_doc.get("title", proposal_path.stem),
        "season": ms.season,
        "level": ms.level.name,
        "verdict": conservation["verdict"],
        "officialScore": official,
        "incompleteRules": list(ms.incomplete),
        "untoldTotals": list(ms.untold),
        "conservation": conservation,
    }


def format_report_text(report: dict[str, Any]) -> str:
    lines = [
        f"Proposal: {report['title']} ({report['proposalId']}) - verdict: {report['verdict']}",
        f"Season: {report['season']} ({report['level']})",
    ]
    for al, sc in report.get("officialScore", {}).items():
        cons = (report.get("conservation") or {}).get("alliances", {}).get(al, {})
        pts_str = f"{sc['matchPoints']:g} pts" if sc.get("matchPoints") is not None else "undecided pts"
        rp_str = f"{sc['rankingPoints']:g} RP" if sc.get("rankingPoints") is not None else "undecided RP"
        lines.append(
            f"  {al}: {pts_str}, {rp_str} ({sc['result']}) | "
            f"{cons.get('proposedPieces', 0)} pcs, {cons.get('clockUtilization', 0.0) * 100:.0f}% clock"
        )
    for note in report.get("incompleteRules") or ():
        lines.append(f"  [INCOMPLETE] {note}")
    for f in (report.get("conservation") or {}).get("findings", ()):
        lines.append(f"  [{f['severity']}] {f['alliance']} {f['code']}: {f['detail']}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="proposal-check", description="Zero-bot Kickoff whiteboard proposal validator (official score + supply & clock conservation).")
    parser.add_argument("--season", required=True, help="Installed season name, snapshot.json, season.py, or 'example'")
    parser.add_argument("--proposal", required=True, type=Path, help="Path to kickoff-proposal@1 or game_model MatchLog JSON")
    parser.add_argument("--text", action="store_true", help="Print human-readable summary instead of JSON")
    parser.add_argument("--json-out", type=Path, default=None)
    parser.add_argument("--allow-infeasible", action="store_true", help="Exit 0 even when conservation verdict is FAIL")
    args = parser.parse_args(argv)

    try:
        report = evaluate_proposal(args.season, args.proposal)
    except ProposalInputError as exc:
        print(f"proposal-check: {exc}", file=sys.stderr)
        return 2
    if args.json_out is not None:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(format_report_text(report) if args.text else json.dumps(report, indent=2))
    return 0 if (report["verdict"] != "FAIL" or args.allow_infeasible) else 1


if __name__ == "__main__":
    raise SystemExit(main())
