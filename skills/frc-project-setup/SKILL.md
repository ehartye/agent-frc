---
name: frc-project-setup
description: "Initialize, adopt and enforce the student robot project layout across kickoff, Fusion CAD, controls, simulation, experiments and published evidence."
---

# Set up a robot project

Start at the project checkout. Inventory active branches, worktrees, untracked evidence, existing entry points and inputs with pinned paths. Coordinate a cutover with active authors before moving studies.

The structure is prescribed in one file, `<plugin>/templates/project-structure.json`. Initializing creates it, the layout check and the judge read it, and these two tables are generated from it.

<!-- project-structure:start -->
| Folder | What students find there |
| --- | --- |
| `kickoff/` | The rules as data, the field model, the student pre-sim and the strategic narrative |
| `cad/` | The design criteria, the field models, the preliminary design releases, the current Fusion design or authorized project link, editable archives, the purchased-part register and reopen receipts |
| `controls/` | The promoted control implementation, calibration definitions and coordinate conventions |
| `sim/` | Shared field and robot simulation entry points |
| `experiments/` | One folder for each design question or tightly coupled historical campaign, with its inputs, results and boundaries |
| `tests/` | Regression entry points |
| `scripts/` | Project maintenance commands |
| `docs/` | Student-facing guidance and the robot showcase; put the published CAD view in `docs/robot/cad/` |
| `artifacts/` | Ignored local runs and restricted supplier material, with durable evidence captured before cleanup |

| Path | Holds | Written by | Must be there |
| --- | --- | --- | --- |
| `kickoff/rules/<yyyy-mm-dd>/rules.json` | The manual's facts, every weight limit included. The newest folder by name is current | Case study | Always |
| `kickoff/rules/<yyyy-mm-dd>/geometry.json` | The pieces' geometry, made beside the rules. The judge does not need it | Case study | Optional |
| `kickoff/rules/<yyyy-mm-dd>/envelope.json` | The delivery envelope, made beside the rules. The judge does not need it | Case study | Optional |
| `kickoff/rehearsal.json` | The field rehearsal, if the project has one. The judge does not need it | Case study | Optional |
| `kickoff/strategic-narrative.md` | The strategic narrative. Never copied | Strategic narrative | Always |
| `cad/design-criteria.json` | What the team decides: the minimum bus voltage and its basis | The team | Always |
| `cad/field/` | Official field models, shared by every release. A part names one as `field` | The team | If the design uses it |
| `cad/preliminary-design/releases/<version>/design.json` | The design source. It names its own files relative to itself | The author | Always |
| `cad/preliminary-design/releases/<version>/subsystems/` | The subsystem files `design.json` lists | The author | If the design uses it |
| `cad/preliminary-design/releases/<version>/parts/` | The supplier STEP files the design places | The author | If the design uses it |
| `cad/preliminary-design/releases/<version>/custom/` | The code of registered custom shapes, force laws and criteria | The author | If the design uses it |
| `cad/preliminary-design/releases/<version>/trials/` | The trial files `design.json` names | The author | If the design uses it |
| `cad/preliminary-design/releases/<version>/judgement.json` | The rules, the cycle, the control, what each interaction decides, mission cases and risks. No file paths | The author | Always |
| `cad/preliminary-design/releases/<version>/premises/*.json` | The accepted premises, one file each | Conceptual design | For a full judgement |
| `cad/preliminary-design/releases/<version>/page.json` | The review page's words. They never reach the verdict | The author | Optional |
| `cad/preliminary-design/releases/<version>/results/` | The measurements, the trial records and the review page. Committed, except `progress.json` | The judge | Written by the judge |
| `cad/preliminary-design/releases/<version>/judge-log.json` | What ran, when and with what result: one row for each check and subject, the latest run only | The judge | Written by the judge |
| `cad/preliminary-design/releases/<version>/gate.json` | The record of the full judgement | The full judgement | Written by the judge |
<!-- project-structure:end -->

The newest rules folder by name is the current one. A rules update is a new folder. Each fact has one home, chosen by who decides it: the manual's facts, every weight limit included, are in `rules.json`; what the team decides is in `cad/design-criteria.json`; which group is the bumper, the battery and so on is in `design.json`. Computed results are never stored as a second copy. A design judged with anything prescribed missing, misplaced or unreadable is refused with all of it listed. Nothing is searched for, and a file the structure does not know is a note that stops nothing.

Work on a design where it lives, in the project's Git checkout. A separate workspace is a Git worktree, which holds every tracked file. Never copy a design to a scratch folder: scratch is for logs and one-off scripts.

Run `node <plugin>/scripts/project-layout.mjs init <project>` to create the folders in an existing Git checkout. The steps that own the files write them: case study writes the rules folder and comes before conceptual design. Store new artifacts only where they are used. Keep required build-system roots in place. Use `project-layout.json` with a `toolchainFiles` array for additional exact tool paths. List a top-level folder of recorded evidence that a design is checked from, such as trial inputs, traces or field models, in its `evidenceFolders` array, so the files stay at the paths their records pin. Run `node <plugin>/scripts/project-layout.mjs check <project>` yourself on each change. Nothing in the project calls it: do not copy the checker into the project, and do not pin, check out or call the plugin from the project's CI.

During adoption, move independent studies into their own directories. Move a historically interdependent campaign together when its receipts and loaders rely on relative paths. Keep its original runnable entry point and distinguish frozen inputs from current authoring files. Re-run a representative historical replay and test discovery from the new layout. Link the current Fusion design, strategic narrative, trials and showcase from the project README. Follow the [CAD and supplier handoff](../frc-detailed-design/SKILL.md) and [README still and highlights workflow](../frc-robot-highlights/SKILL.md).

Use the [component palette](../../docs/cad-color-convention.md) during CAD setup. A new project inherits the plugin defaults. Keep project-specific role colors in version control at `cad/component-palette.json`. Reference that single mapping from native models and student-facing views.


## Write the Design checks block

`project-layout.mjs init` writes a short **Design checks** block into the project's `AGENTS.md`, between two marker lines. It tells any agent in the project what to run for which change, before a skill loads: the judge with the one motion, solid, subsystem, check, adjustment or trial being worked on named; the publication check alone for a page, a name or a status; the whole judgement, run by the command that marks a design effective; no edit in place to the physics of an effective design; no design copied to a scratch folder; and the time guidelines. It is instruction only: its text and its two marker lines name no plugin, repository or path. Refresh it with `node <plugin>/scripts/project-layout.mjs agents <project>`: it replaces the block in place, including a block between the earlier marker lines that named the plugin, and leaves the rest of the file alone.

## Write the project's own CI

A project runs CI that belongs to it. Write it from the references in `<plugin>/templates/project-ci/`: copy `ci.yml` to `.github/workflows/ci.yml`, and `scan.mjs` and `site-check.mjs` to `scripts/ci/`. On every push it scans for personal paths and secrets and checks that the published site is whole; on the default branch it publishes `docs/`. Add the project's own tests as steps that run the project's own commands. Project code never runs plugin code: no project file may name the plugin, a path into it or a pin of it, and the project carries no copy or wrapper of a plugin command. Before the first push, lint the committed workflow with actionlint through `project-checks.mjs <project> workflows`: a YAML error stops GitHub from starting any job. Then run `node <plugin>/scripts/project-ci-audit.mjs <project>`. It is advice and blocks nothing. It lists, by file and line, project code that runs or imports plugin code, the places it could not classify, a missing scan or site check and how the project's copies differ from the references. Clear every file it lists, or declare it with a reason in `.project-ci-audit.json`; a declared exception is listed on every run. The plugin's `examples/sample-project/` is a complete invented project to compare with. [Write the project's CI](../../docs/project-ci.md#write-the-projects-ci)

## Version the workflow outputs

Keep each completed analysis, strategic narrative, constraint register, design review and verification report in the project checkout, beside its subject. A private wiki can carry team history and research. Students should be able to read the deliverables from a clean checkout. Link the project workflow from the README and showcase.

Initialization creates `docs/workflow.md`. Its table uses the columns **Agent FRC skill**, **Project output** and **Supporting evidence**. Use the invoked skill name, relative Markdown links to committed outputs, and relevant evidence or an em dash. Existing kickoff and design documents stay in their canonical directories. The layout check verifies index references when the index exists. For the standard showcase, add the pinned [workflow link configuration](../../docs/showcase-evidence.md).

For a publicly downloadable whole robot, bind the student archive to its own reopened component, feature and joint evidence. [Verify the public Fusion handoff](../../docs/public-fusion-handoff.md).

Keep the project’s [frame and bumper outline](../../docs/frame-profile.md) with CAD settings. Fresh project setup creates the rear-chamfer convention. Preserve any explicit robot outline during adoption.

Use the [Fusion authority and revision handoff](../../docs/fusion-authority.md) to establish the one current saved native design, the STEP exported from that design and the identity of the engineering evidence. When resuming in another checkout or before replacing a published view, verify the selected register and lineage with `fusion_authority.py`. For a mechanical review, use `fusion_issue_inventory.capture` in Fusion for missing commissioned poses. [Resume a registered master](../../docs/fusion-authority.md#resume-a-registered-master)

The project's CI runs the [path and secret scan](../../docs/project-ci.md#the-path-and-secret-scan) on every pushed branch. Before pushing a workflow change, [check the committed workflow](../../docs/project-ci.md#check-the-workflows-before-pushing) with the approved actionlint executable.

Add the project’s own tests to its workflow as steps, verify the actual default branch and choose branch-served or generated Pages when the team publishes CAD. [A project's own CI](../../docs/project-ci.md)

For a project with `iterations/active.json`, follow its active design root before recovering older records. After a decision to start over, use `frc-start-over` to preserve the evidence and open a fresh numbered design. [Design iterations](../../docs/design-iterations.md)

When pausing or moving a Fusion design to another computer, commit the archive, register, lineage and STEP and let Git carry them. For extra files, record the selected native files and canonical STEP, then verify them in the receiving checkout. [Transfer an issued design](../../docs/fusion-authority.md#move-a-design-to-another-computer)
