# Agent FRC

[![From game rules to robot design. Three milestones from the selected game to an effective detailed design.](docs/workflow.png)](https://ehartye.github.io/agent-frc/)

Agent FRC is a plugin for coding agents. It takes a student team from a new game manual to a robot design they can build, one decision at a time. The students make the decisions. The agent reads, models, measures and keeps the record. [Open the interactive guide](https://ehartye.github.io/agent-frc/) or [try the field lab](https://ehartye.github.io/agent-frc/field-lab.html).

Ask Agent FRC to **launch student training**. Start with a one-line Java fix and check it in your WPILib project's JUnit tests. [Training skill](skills/frc-training/SKILL.md) · [Try the training demo](https://ehartye.github.io/agent-frc/training.html)

## Five phases

Each phase settles one decision and hands its record to the next.

| Phase | The decision | What goes in | What comes out |
| --- | --- | --- | --- |
| **Kickoff to Conceptual** | Which role should we play, and which concept should play it? | [Select the kernel game](docs/project-rules-model.md), [compare roles](skills/frc-season-meta/SKILL.md), then [compare concepts](skills/frc-conceptual-design/SKILL.md). | The team's role decision, concept selection and accepted premises |
| **Conceptual to Preliminary** | Can the whole robot carry out the mission? | [Check the blockout](skills/frc-preliminary-design/SKILL.md) for clearance, mass and loaded voltage. Run the trials that could change the layout. | Effective preliminary release and its design handoff |
| **Preliminary to Detailed** | Can we build and verify the chosen design? | [Detail it in Fusion](skills/frc-detailed-design/SKILL.md), then [review mechanical readiness](skills/frc-mechanical-readiness/SKILL.md). | Effective assembly, fabrication information and bench-test record |

A later phase can send work back. When a concept can't meet its requirements, or a detailed part can't fit the space reserved for it, the decision that made it reopens. [What ends each phase](docs/design-phase-detail.md)

## Develop the robot program

Use [Project Setup](skills/frc-project-setup/SKILL.md) to plan where CAD, code and simulation live, [Test Strategy](skills/frc-test-strategy/SKILL.md) to choose checks and evidence, and [Project CI](skills/frc-project-ci/SKILL.md) to plan or configure the project's own workflow. [See how the three advisors work together](docs/robot-project-advisors.md).

Use [Robot Code](skills/frc-robot-code/SKILL.md) to implement, build, test and simulate the WPILib program. Use [Setup](skills/frc-setup/SKILL.md) to check the JDK and kernel. The Field Lab rehearses match strategy. WPILib desktop simulation runs the robot program.

[Drivetrain](skills/frc-swerve/SKILL.md), [driver and autonomous modes](skills/frc-modes/SKILL.md) and [vision](skills/frc-vision/SKILL.md) establish constraints and expected behavior. [Troubleshooting](skills/frc-troubleshoot/SKILL.md) uses evidence to choose the next diagnostic check. Use [Robot Highlights](skills/frc-robot-highlights/SKILL.md) to show the robot or [Start Over](skills/frc-start-over/SKILL.md) when a design needs a fresh direction.

## See it on real games

Three proof-of-concept projects use the plugin on past games. Each keeps its own rules, field, designs and results.

| Project | Open |
| --- | --- |
| [2024 proof of concept](https://github.com/ehartye/frc-2024-poc) | [Design review](https://ehartye.github.io/frc-2024-poc/preliminary-design/) · [Field lab](https://ehartye.github.io/frc-2024-poc/field-lab.html) |
| [2025 proof of concept](https://github.com/ehartye/frc-2025-poc) | [Design review](https://ehartye.github.io/frc-2025-poc/preliminary-design/) · [Field lab](https://ehartye.github.io/frc-2025-poc/field-lab.html) |
| [2026 proof of concept](https://github.com/ehartye/frc-2026-poc) | [Design review](https://ehartye.github.io/frc-2026-poc/preliminary-design/) · [Field lab](https://ehartye.github.io/frc-2026-poc/field-lab.html) |

## Install the plugin

```sh
claude plugin marketplace add ehartye/agent-frc
claude plugin install agent-frc@agent-frc-marketplace

codex plugin marketplace add ehartye/agent-frc
codex plugin add agent-frc@agent-frc-marketplace
```

In a Claude Code session, `/plugin install agent-frc --marketplace ehartye/agent-frc` does the same. Then ask the agent to set up a project for this year's game.

The Robot Code workflow can discover a robot and read its logs through frc-dev-kernel. A deploy requires the owner to request it and name the team and commit. [Robot operations guardrail](docs/robot-code.md#robot-operations)

[Update, run commands from an installation, or develop from a checkout](docs/local-plugin.md) · [How the plugin tests itself](docs/project-ci.md#how-the-plugin-repository-tests-itself)
