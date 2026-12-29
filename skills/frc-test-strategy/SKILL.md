---
name: frc-test-strategy
description: "Plan what to test in an FRC robot project and what evidence will count. Assign CAD, runtime asset, WPILib code, simulator and bench checks to editing, review or a stage gate. Use Robot Code to run a requested build, test or simulation."
---

# Plan the project's tests

Use [Test by need and risk](../../docs/testing-methodology.md) and the [robot project advisors](../../docs/robot-project-advisors.md). Inspect the current project, its build, existing checks, operating conditions and design or controls agreement. Ask what failure matters to the team. Use Agent Tests' strategy guidance if available and follow the project's existing phase and obligations.

1. Start with the behavior and the failure. Identify the artifact that owns the value or convention and the cheapest observation that can distinguish success from failure.
2. Reuse an existing check before adding one. Record the command or procedure, its input revision, a passing observation and a control that would fail. Give each invariant one main test.
3. Assign each check a moment and owner. Use a focused test while editing, project-owned portable tests for review, the committed design gate when marking a design effective, and a supervised bench procedure for physical claims. Keep expensive checks at the stage or event they protect.
4. A Field Lab outcome, a CAD or physics result, a WPILib program simulation and a physical robot result establish different things. Read the output that proves the requested behavior, such as cancellation, measured motion or a rejected input. Record an unavailable dependency or observation as an open check. For Kickoff and Conceptual Design (CP2–CP4), enforce the [multi-fidelity simulation & curve credibility boundary](../../docs/kickoff-checkpoints.md#multi-fidelity-simulation--curve-credibility) (also linked in [Judge a physics trial](../../docs/testing-methodology.md#judge-a-physics-trial)): treat Tier-1 `kinematic` sweeps as cycle-clock screening, confirm dynamic traction/braking, ramp traversal, and coupled full-load stability in Tier-2 `physics3d` rigid-body trials, require paired seeds and SE-gated `kneeStatus` (`resolved` vs. `flat_within_noise`), and never pool Tier-1 and Tier-2 points on one curve or ranking table.

Return a table of **risk**, **command or procedure**, **passing observation**, **when it runs**, and **current evidence**. Keep suggested checks separate from results already obtained. Hand off test implementation or a requested WPILib run to [Robot Code](../frc-robot-code/SKILL.md) and hosted scheduling to [Project CI](../frc-project-ci/SKILL.md). Hardware checks follow the [robot operations guardrail](../../docs/robot-code.md#robot-operations).
