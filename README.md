<h1><picture><source media="(prefers-color-scheme: dark)" srcset="docs/brand/agent-frc-logo-on-dark.svg"><img src="docs/brand/agent-frc-logo-on-light.svg" alt="Agent FRC" height="96"></picture></h1>

[![From game rules to robot design. Kickoff to Conceptual, Conceptual to Preliminary, and Preliminary to Detailed.](docs/workflow.webp)](https://ehartye.github.io/agent-frc/)

Agent FRC helps student robotics teams use coding agents to choose a match role, design a robot, and develop its WPILib program. Students make the decisions. The agent models alternatives, runs checks, and records the evidence for each handoff.

[Open the workflow guide](https://ehartye.github.io/agent-frc/) · [Try the 3D Field Lab](https://ehartye.github.io/agent-frc/field-lab.html) · [Install Agent FRC](#install-agent-frc)

## Three design milestones

At Kickoff, [select the game from the prepared design kernel](docs/project-rules-model.md) and record the edition and event context. Keep that rules basis with the team's match evidence and design decisions.

| Milestone | What the team works through | What it carries forward |
| --- | --- | --- |
| **Kickoff to Conceptual** | [Model closed-loop scoring routines](skills/frc-scoring-routines/SKILL.md) (CP1–CP2), [compare 6-robot match roles](skills/frc-season-meta/SKILL.md) (CP3a), then [rehearse candidate robots](skills/frc-conceptual-design/SKILL.md) (CP3b–CP4) for the chosen role in matched conditions. | The role decision, selected concept, and accepted premises. |
| **Conceptual to Preliminary** | [Block out the whole robot](skills/frc-preliminary-design/SKILL.md). Check mission clearance, mass, and loaded voltage. Run trials that could change the layout. | An effective, versioned preliminary design with its handoff. |
| **Preliminary to Detailed** | Start from that release. [Model the parts and joints in Fusion](skills/frc-detailed-design/SKILL.md) and [review mechanical readiness](skills/frc-mechanical-readiness/SKILL.md) before accepting the design. | An effective detailed revision with fabrication information and a bench-test record. |

Before alliance meta at CP2, [compare whole-robot archetypes](docs/archetype-search.md) (`node scripts/archetype-search.mjs --from-kickoff kickoff --before YYYY --proposals kickoff/cp2-archetypes.json`) to check morphological diversity and catch `"split_across_robots"` co-packaging combinations before CP3a. Keep raw citations private and continue from first principles when no provider is configured. Use [historical design examples](docs/concept-examples.md) before CP3b for one risky mechanism step, and [`design-fit.mjs`](docs/design-fit.md) for single-mechanism task bounds and sizing.

[Review a whole robot](docs/design-fit.md#whole-robot-review) with `node scripts/design-fit.mjs robot assembly.json`. Supply the original conceptual review as a second file during preliminary sizing to compare mass, balance, clearance, simultaneous current and scoring cycle budgets.

[Compare a task and size a mechanism](docs/design-fit.md) across both milestones. Set `FRC_EXAMPLE_PROVIDER` to the absolute path of a trusted local Python script supporting `fit --json`. From the plugin root, run `node scripts/design-fit.mjs conceptual plan.json > concept-report.json` for candidate `roller-a`, then `node scripts/design-fit.mjs preliminary concept-report.json refinement.json` to compare roller gaps and gearing. Keep both reports private. Without a provider, the command preserves the task and identifies the evidence gap.

[Stress-test the search](docs/design-fit.md#robustness-and-sensitivity) across seven mechanism families. Compare the nominal leader with the greatest remaining performance margin under combined losses. Use the leading sensitivity to choose a trial. Rerun with measured tolerances in preliminary design.

[Keep a private engineering record](docs/design-fit.md#engineering-record) from concept through preliminary review. Recompute assumptions and measured discrepancies, explain the decision and carry the next test into the next revision.

[Record prototype trials](docs/design-fit.md#prototype-trials) in a private study. Compare each run with its predicted value, sampled range and requirement. Carry observations into preliminary sizing and check a proposed offset on fresh runs.

[Filter historical values by evidence](docs/design-fit.md#filter-by-value-evidence) in both design stages. Add `--evidence observed` to `concept-examples.mjs` or `"evidence":"observed"` to the design-fit request and preliminary motion file. Choose `observed`, `reported`, `command`, `estimate` or `unknown`. Omit the filter to include all five. A mechanism grade applies to the whole example.

[Check the adapter before exchanging private studies](docs/design-fit.md#decision-handoff). Run `node scripts/design-fit.mjs capabilities`. Keep the exact reviewed conceptual report for sizing. Generate revised inputs with `node scripts/design-fit.mjs template selected.json > refinement.json`.

[Search hardware from requirements](docs/design-fit.md#guided-hardware-search) with `node scripts/design-fit.mjs suggest plan.json`. Edit the synthetic motor profiles and geometry, screen alternatives at conceptual design and reconsider them against the preliminary blockout. Keep the prototype rationale, test evidence and risks private.

[Run a mechanism trade study](docs/design-fit.md#mechanism-trade-studies) with the same commands. Compare gearing and motor counts, inspect failed limits and Pareto alternatives, then carry the student’s reasoning into preliminary sizing. The adapter recalculates from a trusted provider and leaves an explicit gap when unavailable.

[Exchange a private study](docs/design-fit.md#exchange-a-private-study) with a compatible browser workbench. Export either report with `node scripts/design-fit.mjs export concept-report.json > study.json`. After editing the concept in the browser, run `node scripts/design-fit.mjs import edited.json > reviewed.json`. Inspect recalculated results separately from unverified pins and browser estimates. Preliminary imports also require the original conceptual report.

When a layout breaks an accepted assumption or a detailed component exceeds its reserved space, revisit the decision that set that constraint. [Design handoffs and return criteria](docs/design-phase-detail.md)

## Practice and develop robot code

- **Field Lab** rehearses match strategy, composable AI behaviors, driver profiles, and robot concepts in 3D physics under the selected game rules. [Set up your team's Field Lab](docs/kickoff-field-lab.md) or [try the public 3D Field Lab](https://ehartye.github.io/agent-frc/field-lab.html).
- **Student Training** starts with a one-line Java fix and uses JUnit to verify it in a WPILib project. [Training skill](skills/frc-training/SKILL.md) · [Try the training demo](https://ehartye.github.io/agent-frc/training.html)
- **Robot Code** helps you write, build, test, and simulate the WPILib program. Use the [setup check](skills/frc-setup/SKILL.md) for the required toolchain, then [run the robot code workflow](skills/frc-robot-code/SKILL.md).

For a new project, use [Project Setup, Test Strategy, and Project CI](docs/robot-project-advisors.md) to organize CAD, code, simulation, and evidence. [Browse the full skill reference](https://ehartye.github.io/agent-frc/reference.html).

## See it on real games

These proof-of-concept projects show design work and match replays from three seasons.

| Project | Open |
| --- | --- |
| [2024 proof of concept](https://github.com/ehartye/agent-frc-2024-poc) | [Concept workbench](https://ehartye.github.io/agent-frc-2024-poc/concept/) · [3D match replays](https://ehartye.github.io/agent-frc-2024-poc/concept/replays/) |
| [2025 proof of concept](https://github.com/ehartye/agent-frc-2025-poc) | [Concept workbench](https://ehartye.github.io/agent-frc-2025-poc/concept/) · [3D match replays](https://ehartye.github.io/agent-frc-2025-poc/concept/replays/) |
| [2026 proof of concept](https://github.com/ehartye/agent-frc-2026-poc) | [Concept workbench](https://ehartye.github.io/agent-frc-2026-poc/concept/) · [3D match replays](https://ehartye.github.io/agent-frc-2026-poc/concept/replays/) · [Design review](https://ehartye.github.io/agent-frc-2026-poc/preliminary-design/) |

## Install Agent FRC

[Download the install guide (PDF)](https://ehartye.github.io/agent-frc/install-guide.pdf) to set up Agent FRC with the searchable compendium of past robots, step by step. With the plugin installed, you can also ask your agent to [set up or search the compendium](skills/frc-compendium/SKILL.md). In the [workbench](https://ehartye.github.io/frc-bot-compendium/workbench/), compare [observed results with commands and estimates](skills/frc-compendium/references/archive.md#check-a-number), then [review a private design study](skills/frc-compendium/references/studies.md#exchange-private-files).

Before choosing or sizing a mechanism, [check compatibility warnings](docs/design-fit.md#read-compatibility-warnings). Both design stages separate conflicts from missing measurements and suggest a matched test against an alternative. The [historical exercise](docs/historical-benchmark.md) reveals this evidence only after the unaided choices are locked.

[Run a historical design benchmark](docs/historical-benchmark.md) to compare unaided concepts and preliminary choices with a second review using earlier mechanisms. The exercise runs separately from robot projects and releases.

**Claude Code**

```sh
claude plugin marketplace add ehartye/agent-frc
claude plugin install agent-frc@agent-frc-marketplace
```

**Codex**

```sh
codex plugin marketplace add ehartye/agent-frc
codex plugin add agent-frc@agent-frc-marketplace
```

**Antigravity**

```sh
git clone https://github.com/ehartye/agent-frc.git
agy plugin install ./agent-frc
agy plugin list
```

Start a new session and ask Agent FRC to set up your project. The game tools use Node 22 or later and Python 3.14 or later. [Prepare the kernel and select a game](docs/project-rules-model.md) · [Install, update, or develop from a checkout](docs/local-plugin.md)

Robot Code can discover a robot and read its logs. Deployment requires an owner request that names the team number and commit. [Robot operations guardrail](docs/robot-code.md#robot-operations)

[How the plugin tests itself](docs/project-ci.md#how-the-plugin-repository-tests-itself)
