---
name: frc-project-setup
description: "Review where CAD, simulation, WPILib code, tests and evidence belong in one robot project. Advise on an existing folder layout or initialize and adopt an agreed layout when asked."
---

# Set up a robot project

Start at the project checkout. Inventory active branches, worktrees, untracked evidence, existing entry points and inputs with pinned paths. Coordinate a cutover with active authors before moving studies.

## Review or adopt the layout

For advice, run the read-only `project-layout.mjs check` and read the project's build and simulation entry points. Classify surprising paths as toolchain, authored inputs, generated outputs, or durable evidence. Return a table of what belongs where, the smallest proposed moves, and what to rerun if a move is adopted. Keep the checkout intact while advising.

When asked to apply an agreed layout, keep a working GradleRIO project at its existing root with its wrapper, settings, `.wpilib/`, `vendordeps/` and standard source sets. Add folders as the project needs them. A design-first project can add robot code at the root later. [Unified robot project layout](../../docs/robot-project-advisors.md#one-robot-project)

| Folder | What students find there |
| --- | --- |
| `kickoff/` | The kernel game selection, team Field Lab scenarios, comparison and strategy narrative |
| `cad/` | Current Fusion design or authorized project link, editable archives, purchased-part register and reopen receipts |
| `controls/` | Interface decisions, coordinate conventions and calibration references shared by CAD, simulation and code |
| `src/` | WPILib program, native test source sets and deploy assets when using GradleRIO |
| `sim/` | Authored field and robot simulation scenarios and inputs |
| `experiments/<study>/` | One design question or tightly coupled historical campaign, with its inputs, results and boundaries |
| `tests/` and `scripts/` | Regression entry points and project maintenance commands |
| `docs/` | Student-facing guidance, the unified project hub (`docs/index.html` + `docs/phases.json`), the model-native Game Rules Browser (`docs/rules/`), and phase showcases (`docs/concept/`, `docs/preliminary-design/`, `docs/detailed-design/`) |
| `returns/` | Structured inter-phase return records (`agent-frc/phase-return@1`) when a downstream phase kicks a bound or reservation back upstream |
| `artifacts/` | Ignored local runs and restricted supplier material, with durable evidence captured before cleanup |

Use `node <plugin>/scripts/project-layout.mjs init <project>` when asked for the full design scaffold. For a smaller adoption, create the agreed folders and use `node <plugin>/scripts/project-layout.mjs agents <project>` when the project needs the design instructions. Record additional exact IDE or tool paths under `toolchainFiles` in `project-layout.json`. Record a top-level folder of pinned trial inputs, traces or field models under `evidenceFolders` if they need to stay where their records expect them. Check the resulting layout with `node <plugin>/scripts/project-layout.mjs check <project>`. The agent runs the checker from the plugin.

During adoption, move independent studies into their own directories. Move a historically interdependent campaign together when its receipts and loaders rely on relative paths. Keep its original runnable entry point and distinguish frozen inputs from current authoring files. Re-run a representative historical replay and test discovery from the new layout. Link the current Fusion design, strategic narrative, trials and showcase from the project README. Follow the [CAD and supplier handoff](../frc-detailed-design/SKILL.md) and [README still and highlights workflow](../frc-robot-highlights/SKILL.md).

Use the [component palette](../../docs/cad-color-convention.md) during CAD setup. A new project inherits the plugin defaults. Keep project-specific role colors in version control at `cad/component-palette.json`. Reference that single mapping from native models and student-facing views.


## Write the Design checks block

`project-layout.mjs init` writes a short **Design checks** block into the project's `AGENTS.md`, between two marker lines. It tells any agent in the project what to run for which change, before a skill loads: the layout check for geometry, motion and budgets; the publication check alone for a page, a name or a status; the stage gate, run by the command that marks a design effective; no edit in place to the physics of an effective design; and the time guidelines. It is instruction only: its text and its two marker lines name no plugin, repository or path. Refresh it with `node <plugin>/scripts/project-layout.mjs agents <project>`: it replaces the block in place, including a block between the earlier marker lines that named the plugin, and leaves the rest of the file alone.

## Hand off testing and CI

Use [Test Strategy](../frc-test-strategy/SKILL.md) to choose checks and evidence. Use [Project CI](../frc-project-ci/SKILL.md) to review or write the project's workflows. Project CI runs the project's own commands.

## Version the workflow outputs

Keep each completed analysis, strategic narrative, constraint register, design review and verification report in the project checkout, beside its subject. A private wiki can carry team history and research. Students should be able to read the deliverables from a clean checkout. Link the project workflow from the README and showcase.

Full initialization creates `docs/workflow.md`. Its table uses the columns **Agent FRC skill**, **Project output** and **Supporting evidence**. Use the invoked skill name, relative Markdown links to committed outputs, and relevant evidence or an em dash. Link an agreed interface to its design source, implementation and verification evidence. The layout check verifies index references when the index exists. For the standard showcase, add the pinned [workflow link configuration](../../docs/showcase-evidence.md).

Generate or refresh the unified multi-phase entry page and phase manifest with `npm run project:hub -- --project . --site docs` (writes `docs/index.html` and `docs/phases.json` powering the Top Phase Switcher across Game Rules, Conceptual, Preliminary, Detailed and Robot Code). Missing kernel season packs auto-install once against a healthy prepared runtime when invoked via `kickoff:checkpoint catalog`, `kickoff:seed-cast`, `proposal:check`, or `rules:showcase`. Check advisory cross-phase sync and Git tracking of contract inputs with `npm run handoff:status`. Serve the whole multi-phase Pit Control Deck locally with `npm run showcase:serve -- --dir docs` (auto-discovers `kickoff/`, `cad/preliminary-design/` and `cad/detailed-design/` and mounts `/__kickoff/*`, `/__prelim/*`, `/__detailed/*` and `/__field-cache/*`; pass `--read-only` to match static GitHub Pages).

For a publicly downloadable whole robot, bind the student archive to its own reopened component, feature and joint evidence. [Verify the public Fusion handoff](../../docs/public-fusion-handoff.md).

Keep the project’s [frame and bumper outline](../../docs/frame-profile.md) with CAD settings. Fresh project setup creates the rear-chamfer convention. Preserve any explicit robot outline during adoption.

Use the [Fusion authority and revision handoff](../../docs/fusion-authority.md) to establish the one current saved native design, the STEP exported from that design and the identity of the engineering evidence. When resuming in another checkout or before replacing a published view, verify the selected register and lineage with `fusion_authority.py`. For a mechanical review, use `fusion_issue_inventory.capture` in Fusion for missing commissioned poses. [Resume a registered master](../../docs/fusion-authority.md#resume-a-registered-master)

For a project with `iterations/active.json`, follow its active design root before recovering older records. After a decision to start over, use `frc-start-over` to preserve the evidence and open a fresh numbered design. [Design iterations](../../docs/design-iterations.md)

When pausing or moving a Fusion design to another computer, commit the archive, register, lineage and STEP and let Git carry them. For extra files, record the selected native files and canonical STEP, then verify them in the receiving checkout. [Transfer an issued design](../../docs/fusion-authority.md#move-a-design-to-another-computer)
