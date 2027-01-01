---
name: frc-setup
description: "Check Agent FRC readiness for a task, including the installed plugin, Python libraries and the project's JDK or robot-code kernel. Report prerequisites and warnings before a build or experiment."
---
# Setup and installed-library check

If setup is the entry point for resuming a robot investigation, follow the [design continuation procedure](../../docs/strategy-first-continuation.md) before choosing the next mechanism experiment. For a runtime health request, use the task check below.

Identify the selected computer, project and task before changing anything. Reuse its documented interpreter/virtual environment or lockfile; do not assume system Python is the project Python. Ask only when project/environment selection is genuinely unresolved. Run the [environment health check](../../docs/setup-health.md), report the actual interpreter, required versus optional libraries, versions and import errors, then recommend the smallest correction. A repository checkout, installed Agent FRC host plugin, physics package and native Fusion application are separate things.

For core artifact/trace work, Python physics libraries are not required. For a selected MuJoCo experiment, check its actual Python executable and pinned MuJoCo/NumPy versions. Import success is not a render/contact/controller validation. Do not silently install, upgrade, switch interpreters or claim compatibility from presence alone. Preserve the user's environment and obtain required authorization before proposed changes. Verify again after an authorized correction.

## Current project checks

Before a project run that loads plugin scripts, [resolve its runtime identity](../../docs/setup-health.md#resolve-the-plugin-used-by-this-check). Use a fresh active install lookup for a compatible-current run, or a verified historical checkout for a pinned replay.

In Claude Code, when this plugin skill opens, run the command below. Claude Code inserts this skill's plugin directory in the command. Use the reported root for the rest of the check. If the placeholder is unresolved, report the missing host selection. In Codex, the plugin root is two directories above this file. Use the inventory procedure linked above to confirm it.

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/resolve-plugin-runtime.mjs" claude
```

For official preliminary design and conceptual rehearsal, use `setup:check -- --task game-model` and record the prepared kernel revision (if `gameModel.status` is `stale-kernel` or missing, run `node scripts/check-environment.mjs --task game-model --prepare-game-runtime`, then install the project's season pack with `--install-season SEASON_ID`, or pass `--prune-game-runtime` to remove superseded generations). One unified managed Python 3.14 runtime holds `frc-design-kernel[mujoco]`, `vtk`/`matplotlib`, `frc-dev-kernel[robot,nt]` (falling back to core), and the pinned PDF manual-converter packages (`--task manual-converter`); pass `--refresh-runtime` with `--prepare-game-runtime` to rebuild it and pull the latest `frc-dev-kernel`. All non-`core` tasks default to this managed runtime unless `--python` overrides it. Use `--task native-cad` to diagnose a standalone OCP import. [Check the design library](../../docs/setup-health.md#check-the-design-library)

For CAD rendering, check OCP, NumPy and VTK together using `--task native-cad` and repeat `--expect distribution=version` for each project pin. An explicitly pinned library must import at the requested version.

For a suite that imports native CAD and simulation packages together, use `setup:check -- --task cad-physics --python PYTHON_EXECUTABLE --cwd TEST_DIRECTORY`. Match the project's actual test import paths and retain the private diagnostic before running its tests.

For a robot-code readiness check, use `setup:check -- --task robot-code --project PROJECT_FOLDER` (defaults to the unified managed runtime; pass `--python PYTHON_EXECUTABLE` to inspect a separate interpreter). It checks the robot-code library imports, then relays the library's own doctor for the project: the JDK against the version the project's build asks for, and warnings. Report the readiness verdict here. Hand off a requested build, test or simulation to [Robot Code](../frc-robot-code/SKILL.md). [Check robot code](../../docs/setup-health.md#check-the-selected-toolchain)

To set up or connect the catalog of past robots, use [Compendium](../frc-compendium/SKILL.md).

For a readiness check, report the command, revision, versions, outcome and any unavailable prerequisite. Use [Project Setup](../frc-project-setup/SKILL.md) to scaffold a project and [Project CI](../frc-project-ci/SKILL.md) to advise on or set up its workflows.

Use npm run validate from the plugin root to check an installed copy or a checkout. From a plugin checkout, use npm run test:changed for the tests that cover the changed files and npm run test:portable for the whole portable suite. npm test is the full station suite: it also needs the CAD kernel, and it is run before a release tag or when asked.
