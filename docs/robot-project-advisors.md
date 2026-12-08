# Structure, tests and CI for a robot project

| Ask for | Skill | What it returns |
| --- | --- | --- |
| Review or set up the layout | [Project Setup](../skills/frc-project-setup/SKILL.md) | A directory map, the smallest adoption changes and the checks needed after a move |
| Decide what to test | [Test Strategy](../skills/frc-test-strategy/SKILL.md) | A risk, command or procedure, passing observation, timing and evidence for each check |
| Plan or configure CI | [Project CI](../skills/frc-project-ci/SKILL.md) | The trigger, runner, toolchain, project commands, reporting and any site publishing |

[Setup](../skills/frc-setup/SKILL.md) checks an installed toolchain. [Robot Code](../skills/frc-robot-code/SKILL.md) implements a requested test, patch or simulation run. The advisors can review a checkout before applying changes.

## One robot project

Keep the project build where its toolchain expects it. In a GradleRIO Java project, the wrapper and build configuration belong at the project root, alongside the toolchain settings and vendor dependencies.

| Path | Purpose |
| --- | --- |
| `kickoff/` and `cad/` | Rules and strategy, authored design records, and Fusion sources or authorized references |
| `controls/` | Shared interface decisions for CAD, code and simulation. Link to the canonical calibration value. |
| `src/main/java/` | The WPILib Java program |
| `src/test/java/` | Java tests Gradle discovers |
| `src/main/deploy/` | Robot runtime assets, such as autonomous trajectories or configuration files |
| `sim/` and `experiments/` | Authored simulation scenarios and engineering studies, with their inputs and references |
| `tests/` and `scripts/` | Project-wide checks and commands outside the WPILib source sets |
| `docs/` and `artifacts/` | Versioned decisions and selected committed evidence (`docs/`, `experiments/<study>/`, or a top-level folder declared in `project-layout.json` `evidenceFolders`), and ignored scratch outputs (`artifacts/`) respectively |

Create folders when they have work to hold. Keep existing compiler, IDE and runtime paths that tools require. Record exact tool paths or top-level evidence exceptions using the layout checker where needed. Before moving a study, identify its loaders and pinned evidence paths, then rerun its original entry point after the move. Configure simulators to write generated output and logs to ignored locations.

## Follow one interface through the project

Suppose a drive design uses positive yaw for a left turn. Document the installed wheel datums in the CAD handoff and link it from `controls/`. Keep the actual wheel mapping in the robot program or its runtime configuration, and have the simulation use that same mapping. Link the design record, mapping and checks from the project workflow index.

| Risk | Evidence | When |
| --- | --- | --- |
| The CAD frame or wheel datum is wrong | Inspect the installed design against a stated forward axis and left/right datums | When the design interface or mounting changes |
| The program swaps the wheels | A focused Java test checks the expected left/right mapping and fails with the inputs deliberately swapped | While editing, and in the project's portable review checks |
| The simulated robot turns the wrong way | A fixed-input simulation checks the sign of the measured yaw against the scenario. A successful process exit alone gives no motion evidence. | On changes to the interface or simulation, or in CI after the scenario is reproducible there |
| The wired robot turns the wrong way | A supervised bench procedure compares observed motion with the expected convention | Before use, with the owner controlling the robot |

Apply the [existing testing policy](testing-methodology.md) to inspection and design gates. Lay out the actual commands and named results in the project. A complete combined project can run its native software checks in a clean checkout, using the robot code's own build and runner. [Project CI guide](project-ci.md#robot-code-without-a-published-site) · [Robot operations guardrail](robot-code.md#robot-operations)
