---
name: frc-modes
description: "Specify or review FRC teleop, autonomous, trigger and interruption behavior. Produce a transition table or acceptance criteria. Use Robot Code to implement a requested change and run WPILib tests or simulation."
---
# Teleop and autonomous acceptance plan

Read [grounding policy](../../docs/grounding.md). Start with the [learning brief](../../docs/briefs.md): npm run brief -- --workflow modes --season YEAR --as-of YYYY-MM-DD. The brief is optional scaffolding, not a source-reading substitute. No vault is required; local catalog use must be explicitly configured.

## Establish context

- Selected season/manual and operating modes.
- Operator binding and interruption priority.
- Start pose, frame, completion and failure conditions.

## Work through the evidence

1. Trace initial binding state, rising/falling edges, early finish and a new press.
2. Separate readiness entry gates from continued feed authorization.
3. Specify timeout, mode-transition cancellation and immediate versus next-periodic cleanup.

Inspect unmatchedQueries, omitted counts, source versions and review dates. Open relevant official/pinned sources before factual decisions. Keep source findings, recommendations and unknowns separate. Never infer compatibility from an empty season list or a matching keyword.

## Reviewable output

Deliver a mode/trigger transition matrix with expected software observations. For each material claim identify source URL/version, applicability and verification level. Record actual commands/results separately from proposed tests.

- Every routine has bounded completion or explicit interruption behavior.
- Driver Station disable is distinguished from scheduler.disable.
- Trajectory reference limits are separate from corrected actuator commands.

Specify the expected scheduler ownership, cancellation, stale data handling, outputs on disable and re-enable, and when cleanup completes. Compare the table with any relevant offline observations already available. Give the table to [Robot Code](../frc-robot-code/SKILL.md) when implementation or verification is requested.

Before using a sensor to advance the mechanism, [check the mounted optical path and release evidence](../../docs/sensor-observability.md). Compare the seated and early-exit readings with the actual material and require an independent clearance observation for withdrawal.

When a mission must work across varied starts, freeze the controller and its observation access, then reconcile each achieved state, distinct item and final decision against the original roster. [Review a frozen mission cohort](../../docs/mission-cohort.md).

During [installed hardening](../../docs/mechanism-hardening.md), exercise interrupted possession, unpowered holding and the return to a known control state.
