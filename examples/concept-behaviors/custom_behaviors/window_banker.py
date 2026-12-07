"""Invented season-neutral custom behavior example: bank pieces at a safe line until the window opens."""

import math


def decide(obs, params, memory):
    """Hold banked pieces at ``hold_xy`` when the scoring window is closed, then deliver when open."""
    memory["ticks"] = int(memory.get("ticks", 0)) + 1
    min_bank = int(params.get("min_bank", 1))
    hold_xy = tuple(params.get("hold_xy", (1.3, 0.25)))

    if len(obs.held) < min_bank:
        return None

    target = obs.score_target
    if target is not None and target.window_open:
        if target.ready:
            return {
                "action": "deliver",
                "goal_id": target.target_id,
                "reason": "window_bank_release",
                "signal_out": ("banked_ready", False),
            }
        return {
            "action": "drive_to_score",
            "goal_id": target.target_id,
            "reason": "window_bank_approach",
            "signal_out": ("banked_ready", True),
        }

    dist = math.hypot(obs.pose_xy[0] - hold_xy[0], obs.pose_xy[1] - hold_xy[1])
    if dist > 0.35:
        return {
            "action": "drive_to_point",
            "goal_id": "bank_line",
            "target_xy": hold_xy,
            "reason": "moving_to_bank_line",
            "signal_out": ("banked_ready", True),
        }
    return {
        "action": "stop",
        "outcome": "waiting",
        "reason": "holding_at_bank_line",
        "signal_out": ("banked_ready", True),
    }
