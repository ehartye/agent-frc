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


from _kickoff_common import _si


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
    phase_by_span: dict[tuple[float, float], list[str]] = {}
    for phase in ((answers_doc.get("clock") or {}).get("phases") or ()):
        s = _si(phase.get("start"))
        e = _si(phase.get("end"))
        pids = [str(r) for r in ((phase.get("trace") or {}).get("rows") or ()) if str(r).startswith("period.")]
        if s is not None and e is not None and pids:
            phase_by_span.setdefault((round(s, 3), round(e, 3)), []).extend(pids)
    scoring = answers_doc.get("scoring") or {}
    for award in scoring.get("awards") or ():
        rows = [str(r) for r in ((award.get("trace") or {}).get("rows") or ())]
        achs = [r for r in rows if r.startswith("ach.")]
        periods = [r for r in rows if r.startswith("period.")]
        for p_item in award.get("periods") or ():
            if isinstance(p_item, str):
                periods.append(p_item)
            elif isinstance(p_item, dict):
                s = _si(p_item.get("start"))
                e = _si(p_item.get("end"))
                if s is not None and e is not None:
                    periods.extend(phase_by_span.get((round(s, 3), round(e, 3)), ()))
        p_set = set(periods) if periods else {"*"}
        for a in achs:
            paid.setdefault(a, set()).update(p_set)
    for thr in scoring.get("thresholds") or ():
        rows = [str(r) for r in ((thr.get("trace") or {}).get("rows") or ())]
        for r in rows:
            if r.startswith("ach."):
                paid.setdefault(r, set()).add("*")
    return paid


def _collect_instate_refs(obj: Any, out: list[tuple[str, bool]]) -> None:
    if obj is None:
        return
    cls_name = type(obj).__name__
    if cls_name == "InState":
        target = getattr(obj, "state", None) or getattr(obj, "row", None)
        if target is not None:
            tid = getattr(target, "id", None)
            if tid is None and hasattr(target, "of"):
                tid = getattr(target.of, "id", None)
            if isinstance(tid, str) and tid:
                out.append((tid, bool(getattr(obj, "holds", True))))
    for attr in ("conditions", "cases", "of", "members", "any_of", "all_of"):
        sub = getattr(obj, attr, None)
        if isinstance(sub, (list, tuple, set)):
            for item in sub:
                _collect_instate_refs(item, out)


def _is_per_sec_text(ach_id: str, label: str = "") -> bool:
    aid_low = ach_id.lower()
    lbl_low = label.lower()
    return ("per second" in lbl_low) or ("/sec" in lbl_low) or aid_low.endswith("-sec") or ("-sec-" in aid_low)


def _is_establishment_text(ach_id: str, label: str = "") -> bool:
    aid_low = ach_id.lower()
    lbl_low = label.lower()
    return aid_low.endswith("-est") or ("-est-" in aid_low) or ("-ownership-est" in aid_low) or ("established" in lbl_low)


def _classify_awards_from_answers(answers_doc: dict[str, Any]) -> tuple[set[str], set[str]]:
    """Fallback classifier for passive per-second accrual and establishment events from answers JSON."""
    passive: set[str] = set()
    establish: set[str] = set()
    for award in (answers_doc.get("scoring") or {}).get("awards") or ():
        if award.get("pieces"):
            continue
        ach = award.get("achievement") or {}
        ach_actor = str(ach.get("actor") or "").upper()
        lbl = str(ach.get("term") or award.get("term") or "")
        rows = [str(r) for r in ((award.get("trace") or {}).get("rows") or ()) if str(r).startswith("ach.")]
        for rid in rows:
            if ach_actor and ach_actor != "ALLIANCE":
                continue
            if _is_per_sec_text(rid, lbl):
                passive.add(rid)
            elif _is_establishment_text(rid, lbl):
                establish.add(rid)
    return passive, establish


def _analyze_season_scoring(season: Any, answers_doc: dict[str, Any]) -> dict[str, Any]:
    """Extract exact paid period maps, condition dependencies, passive/establishment sets, cap upgrades, and CreditLead splits."""
    from game_model import Achievement, Award, Cap, Count, CreditLead
    from game_model.scoring import unwrap
    from game_model.stores import Store

    paid_periods: dict[str, set[str]] = {}
    for aw in season.of_type(Award):
        ach = unwrap(aw.achievement)
        aid = getattr(ach, "id", "")
        if not aid:
            continue
        pers = {unwrap(p).id for p in (getattr(aw, "during", ()) or ()) if hasattr(unwrap(p), "id")}
        paid_periods.setdefault(aid, set()).update(pers or {"*"})
    for thr in (answers_doc.get("scoring") or {}).get("thresholds") or ():
        for r in (thr.get("trace") or {}).get("rows") or ():
            if str(r).startswith("ach."):
                paid_periods.setdefault(str(r), set()).add("*")

    store_used_ids: set[str] = set()
    for st in season.of_type(Store):
        for use in getattr(st, "used_by", ()) or ():
            u_ach = unwrap(getattr(use, "achievement", None))
            uid = getattr(u_ach, "id", "")
            if uid:
                store_used_ids.add(uid)

    credit_lead_ids: set[str] = set()
    passive_ids: set[str] = set()
    establishment_ids: set[str] = set()
    condition_dependents: dict[str, set[str]] = {}
    base_to_splits: dict[str, set[str]] = {}
    for ach in season.of_type(Achievement):
        test = getattr(ach, "test", None)
        if isinstance(getattr(test, "credit_lead", None), CreditLead):
            credit_lead_ids.add(ach.id)
        actor_name = getattr(getattr(ach, "actor", None), "name", "")
        judged_name = getattr(getattr(test, "judged_by", None), "name", "")
        nature_name = getattr(getattr(test, "nature", None), "name", "")
        decided_at = getattr(test, "decided_at", None)
        has_decided_at = decided_at is not None and type(decided_at).__name__ != "Blank"
        inv_ids = [getattr(unwrap(x), "id", "") for x in (getattr(test, "involves", ()) or ())]
        has_piece = any(iid.startswith("piece.") for iid in inv_ids)
        lbl = str(getattr(ach, "label", "") or "")
        is_alliance_fms = actor_name == "ALLIANCE" and judged_name == "FIELD_SYSTEM"
        if is_alliance_fms:
            is_per_sec = _is_per_sec_text(ach.id, lbl)
            is_fms_state = (not has_piece) and (
                nature_name == "STATE" or has_decided_at or ach.id in store_used_ids
            )
            if is_per_sec or is_fms_state:
                passive_ids.add(ach.id)
            elif nature_name == "EVENT" and _is_establishment_text(ach.id, lbl):
                establishment_ids.add(ach.id)
        refs: list[tuple[str, bool]] = []
        _collect_instate_refs(test, refs)
        for cond_id, _ in refs:
            if ach.id in paid_periods:
                condition_dependents.setdefault(cond_id, set()).add(ach.id)
        for suffix in ("-auto-leader", "-not-auto-leader"):
            if ach.id.endswith(suffix) and ach.id in paid_periods:
                base_id = ach.id[: -len(suffix)]
                base_to_splits.setdefault(base_id, set()).add(ach.id)

    cap_upgrades: list[dict[str, Any]] = []
    for cap in season.of_type(Cap):
        most = getattr(cap, "most", None)
        over = getattr(cap, "over", ()) or ()
        if not isinstance(most, Count) or int(round(float(most.si))) != 1 or len(over) < 2:
            continue
        ranked: dict[str, float] = {}
        for aw_ref in over:
            aw = unwrap(aw_ref)
            ach = unwrap(getattr(aw, "achievement", None))
            aid = getattr(ach, "id", "")
            val = getattr(aw, "value", None)
            pts = float(val.si) if val is not None and hasattr(val, "si") else 0.0
            if aid:
                ranked[aid] = max(ranked.get(aid, 0.0), pts)
        if len(ranked) >= 2:
            cap_upgrades.append({
                "per": getattr(getattr(cap, "per", None), "name", "EACH_ALLIANCE"),
                "values": ranked,
            })

    return {
        "paidPeriods": paid_periods,
        "creditLeadIds": credit_lead_ids,
        "passiveIds": passive_ids,
        "establishmentIds": establishment_ids,
        "conditionDependents": condition_dependents,
        "baseToSplits": base_to_splits,
        "capUpgrades": cap_upgrades,
    }


def _derive_credit_lead_match_log(season: Any, match_log_raw: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    """Auto-derive CreditLead-split shift achievements when a proposal logs base counts per shift + AUTO counts."""
    import copy
    from game_model import Achievement, Award, CreditLead
    from game_model.scoring import unwrap

    lead_achs = [
        ach for ach in season.of_type(Achievement)
        if isinstance(getattr(getattr(ach, "test", None), "credit_lead", None), CreditLead)
    ]
    if not lead_achs:
        return match_log_raw, []
    lead_id = lead_achs[0].id

    pos_ach_id: str | None = None
    neg_ach_id: str | None = None
    pos_periods: set[str] = set()
    neg_periods: set[str] = set()
    for aw in season.of_type(Award):
        ach = unwrap(aw.achievement)
        aid = getattr(ach, "id", "")
        if not aid:
            continue
        refs: list[tuple[str, bool]] = []
        _collect_instate_refs(getattr(ach, "test", None), refs)
        lead_refs = [holds for cid, holds in refs if cid == lead_id]
        if not lead_refs:
            continue
        pers = {unwrap(p).id for p in (getattr(aw, "during", ()) or ()) if hasattr(unwrap(p), "id")}
        if any(lead_refs):
            pos_ach_id = pos_ach_id or aid
            pos_periods.update(pers)
        else:
            neg_ach_id = neg_ach_id or aid
            neg_periods.update(pers)
    shift_periods = pos_periods | neg_periods
    if not (pos_ach_id and neg_ach_id and shift_periods):
        return match_log_raw, []

    base_ach = pos_ach_id.rsplit("-auto-leader", 1)[0]
    alliances = match_log_raw.get("alliances")
    if not isinstance(alliances, list):
        return match_log_raw, []
    already_split = any(
        isinstance(row, dict) and str(row.get("achievement", "")) in (pos_ach_id, neg_ach_id, lead_id)
        for al in alliances
        if isinstance(al, dict)
        for row in (al.get("happened") or ())
    )
    if already_split:
        return match_log_raw, []

    auto_totals: dict[str, int] = {}
    has_shift_base = False
    for al in alliances:
        if not isinstance(al, dict):
            continue
        al_name = str(al.get("alliance", "")).upper()
        for row in al.get("happened") or ():
            if not isinstance(row, dict):
                continue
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
            ach_s = str(row.get("achievement", ""))
            per_s = str(row.get("period", ""))
            if ach_s == base_ach and is_leader and per_s in pos_periods:
                nr = dict(row)
                nr["achievement"] = pos_ach_id
                new_rows.append(nr)
            elif ach_s == base_ach and not is_leader and per_s in neg_periods:
                nr = dict(row)
                nr["achievement"] = neg_ach_id
                new_rows.append(nr)
            else:
                new_rows.append(row)
        al["happened"] = new_rows
    return derived, notes


def check_proposal_against_answers(
    answers_doc: dict[str, Any],
    proposal_doc: dict[str, Any],
    *,
    season_index: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Check a whiteboard proposal's piece conservation and clock/travel-time feasibility against ``answers``."""
    match_log = proposal_doc["matchLog"] if "matchLog" in proposal_doc else proposal_doc
    assump = dict(proposal_doc.get("feasibilityAssumptions") or {})
    overrides = dict(proposal_doc.get("cycleOverrides") or {})

    period_durs, active_clock_s, robots_per = _period_durations(answers_doc)
    max_stock, has_routes = _supply_bounds(answers_doc)
    piece_achs = _piece_achievement_ids(answers_doc)
    award_periods = (season_index or {}).get("paidPeriods") or _award_period_map(answers_doc)
    credit_lead_ids: set[str] = (season_index or {}).get("creditLeadIds") or set()
    if season_index is not None and "passiveIds" in season_index:
        passive_ids: set[str] = set(season_index.get("passiveIds") or ())
        establishment_ids: set[str] = set(season_index.get("establishmentIds") or ())
    else:
        passive_ids, establishment_ids = _classify_awards_from_answers(answers_doc)
    condition_dependents: dict[str, set[str]] = (season_index or {}).get("conditionDependents") or {}
    base_to_splits: dict[str, set[str]] = (season_index or {}).get("baseToSplits") or {}
    cap_upgrades: list[dict[str, Any]] = list((season_index or {}).get("capUpgrades") or ())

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
        rows = list(entry.get("happened") or ())
        logged_achs = {str(r.get("achievement", "")) for r in rows if int(r.get("count", 0)) > 0}
        superseded_idxs: set[int] = set()
        for cap_grp in cap_upgrades:
            vals = cap_grp.get("values") or {}
            per_robot = cap_grp.get("per") == "EACH_ROBOT"
            best_by_scope: dict[Any, float] = {}
            for r in rows:
                aid = str(r.get("achievement", ""))
                if int(r.get("count", 0)) <= 0 or aid not in vals:
                    continue
                scope = r.get("robot") if per_robot else None
                best_by_scope[scope] = max(best_by_scope.get(scope, float("-inf")), float(vals[aid]))
            for idx_r, r in enumerate(rows):
                aid = str(r.get("achievement", ""))
                if int(r.get("count", 0)) <= 0 or aid not in vals:
                    continue
                scope = r.get("robot") if per_robot else None
                if float(vals[aid]) < best_by_scope.get(scope, float("-inf")):
                    superseded_idxs.add(idx_r)
        for idx_r, row in enumerate(rows):
            ach_id = str(row.get("achievement", ""))
            cnt = int(row.get("count", 0))
            if cnt <= 0:
                continue
            if idx_r in superseded_idxs:
                continue
            deemed_by = row.get("deemed_by")
            is_deemed = isinstance(deemed_by, str) and bool(deemed_by.strip())
            period_id = row.get("period")
            paid_periods = award_periods.get(ach_id)
            is_condition_satisfied = is_deemed or (ach_id in credit_lead_ids) or bool(condition_dependents.get(ach_id, set()) & logged_achs)
            if award_periods and not is_condition_satisfied and (paid_periods is None or ("*" not in paid_periods and isinstance(period_id, str) and period_id not in paid_periods)):
                hint_parts: list[str] = []
                related = sorted(p for p in (paid_periods or ()) if p != "*")
                if related:
                    hint_parts.append(f"pays in: {', '.join(related)}")
                deps = sorted(condition_dependents.get(ach_id, set()) | base_to_splits.get(ach_id, set()))
                if deps:
                    dep_desc = []
                    for d_id in deps:
                        d_pers = sorted(p for p in award_periods.get(d_id, set()) if p != "*")
                        dep_desc.append(f"{d_id} ({', '.join(d_pers)})" if d_pers else d_id)
                    hint_parts.append(f"paid via: {'; '.join(dep_desc)}")
                hint = f" ({'; '.join(hint_parts)})" if hint_parts else " (no award pays this achievement in this period)"
                findings.append({
                    "severity": "WARN",
                    "code": "uncredited-count",
                    "alliance": al,
                    "detail": f"Logged {cnt} x {ach_id} in {period_id or 'unspecified period'} earns 0 points{hint}.",
                })
            ov = overrides.get(ach_id) or {}
            is_passive = ach_id in passive_ids
            is_est = ach_id in establishment_ids
            if "consumesPiece" in ov:
                is_piece = bool(ov["consumesPiece"])
            elif is_passive or is_deemed:
                is_piece = False
            else:
                is_piece = (ach_id in piece_achs) or is_est or (not piece_achs and cnt > 1)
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
            elif is_passive or is_deemed:
                need_s = float(ov.get("fixedS", 0.0)) * cnt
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
    from game_model.batch import variants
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
        season_index = _analyze_season_scoring(season, answers_doc)
        derived_log, derivation_notes = _derive_credit_lead_match_log(season, match_log_raw)
        parsed_log = log_from_json(derived_log)
        ms = score(season, parsed_log)
    except (LogError, KeyError, ValueError, TypeError, OSError) as exc:
        raise ProposalInputError(str(exc)) from exc
    effective_doc = {**proposal_doc, "matchLog": derived_log} if "matchLog" in proposal_doc else derived_log
    conservation = check_proposal_against_answers(answers_doc, effective_doc, season_index=season_index)
    if derivation_notes:
        conservation["derivationNotes"] = derivation_notes

    def _format_alliances(match_score: Any) -> dict[str, Any]:
        out: dict[str, Any] = {}
        for al, res in match_score.alliances.items():
            out[al.name] = {
                "matchPoints": float(res.match_points.si) if res.match_points is not None else None,
                "rankingPoints": float(res.ranking_points.si) if res.ranking_points is not None else None,
                "result": res.result.name,
                "reached": list(res.reached),
                "lines": [{"id": rid, "label": lbl, "amount": repr(amt)} for rid, lbl, amt in res.lines],
                "notes": list(res.notes),
            }
        return out

    official = _format_alliances(ms)
    reading_scores: dict[str, dict[str, Any]] = {}
    if not official:
        v_list = list(variants(season))
        if v_list:
            for r_name, v_season in v_list:
                r_ms = score(v_season, parsed_log)
                reading_scores[r_name] = _format_alliances(r_ms)
            first_scores = next(iter(reading_scores.values()))
            if first_scores:
                official = first_scores
    result: dict[str, Any] = {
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
    if reading_scores:
        result["readingScores"] = reading_scores
    return result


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
    for r_name, r_scores in (report.get("readingScores") or {}).items():
        summary_parts = [
            f"{al}={sc['matchPoints']:g} pts" if sc.get("matchPoints") is not None else f"{al}=undecided"
            for al, sc in r_scores.items()
        ]
        lines.append(f"  [READING] {r_name}: {', '.join(summary_parts)}")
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
