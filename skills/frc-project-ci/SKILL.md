---
name: frc-project-ci
description: "Advise on or configure a robot project's own CI, GitHub Actions, runner and build/test commands, status checks and optional Pages publishing. Use Test Strategy to choose the checks and Robot Code to run them locally."
---

# Advise on or set up project CI

Start with the project's actual build, tests, workflows and review policy. Read the project files and distinguish a workflow found in Git from a check that has actually run. Use the [project's own CI guide](../../docs/project-ci.md) and the [advisor handoff](../../docs/robot-project-advisors.md).

1. For advice, return a plan naming the runner, toolchain, project command, reporting, trigger and why the job is useful. Keep existing workflows, branch rules and publishing settings intact. When asked to configure CI, apply the agreed workflow. Change remote policies only on a separate request.
2. Take the checks and expected results from [Test Strategy](../frc-test-strategy/SKILL.md). For GradleRIO, run the project's wrapper with its declared JDK and dependencies. Report the JUnit result and retain the reports when configured. Add desktop simulation after a bounded project command is reproducible on the chosen runner.
3. For a project with no Pages site, plan build, tests and publishing hygiene without site tasks. For a published site, preserve the existing publishing trigger and use the project-owned site check. Keep design stage gates local and physical tests supervised.
4. Check the workflow with the existing committed-workflow checker and actionlint when available. Use the [CI audit](../../docs/project-ci.md#audit-the-project-for-use-of-the-plugin) as a read-only clue. Pass `--no-site` when the project does not publish. Inspect possible dependencies before claiming project code calls the plugin, especially in third-party sources. List skipped folders and checks whose results are unknown.

The project owns its workflow and runs its own commands. Follow the [robot operations guardrail](../../docs/robot-code.md#robot-operations) and set workflow permissions to match the checks. Use [Robot Code](../frc-robot-code/SKILL.md) for a requested local build, test or simulation, and [Project Setup](../frc-project-setup/SKILL.md) for moving or creating project directories.
