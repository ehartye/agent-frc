---
name: frc-preliminary-design
description: "Preliminary design of the whole robot: block out a layout of about 30 to 80 solids, check the whole mission cycle for clearance, weight and loaded voltage, run the few physics trials that decide the architecture, and publish it as one named, versioned design with one review page. Use when asked to start, revise, check, publish or review a preliminary design, blockout or robot layout; to compare robot architectures; when the layout check fails, is slow or returns provisional; when parts float, a trial result is unclear or a published page looks wrong; to mark a design effective or hand it to detailed design; or when detailed design sends a reservation back."
---

# Preliminary design of the whole robot

Preliminary design decides the robot's architecture with a blockout: one solid per functional volume, checked through the whole mission cycle, plus the few physics trials that could change the choice. It is lightweight, fast iteration. Publish early as a draft and revise that draft in place.

The phase ends when the user marks the design **effective**. By then the whole cycle is checked, every mission-critical interaction passes a physics trial, and each open risk is closed or listed as a bench test with pass and fail numbers. Detailed design builds on that design.

Existing CAD is a premise you may revise. Judge the design by what works for the mission. Carry an earlier interface forward only when the project selects it and records why.

A design is data. You write a **design source**: solids, groups, mounts, poses and motions in one JSON file. The design library, `frc-design-kernel`, builds the solids from it and measures them. The plugin judges what the measurements mean. You write data and no program.

Guidelines: about 30 to 80 solids, clearances to about 10 mm, about a minute for a check while editing and about ten minutes for a trial campaign. Work may go past one after a check-in and an agreed, bounded budget.

## Words

| Word | Meaning |
| --- | --- |
| design | One architecture with a name and a version, such as "Tilting carriage 1.0" |
| version | `MAJOR.MINOR`. Major is the architecture; minor is its effective baseline. It names the folder under `releases/` |
| draft | One publish of an in-progress version. Drafts are counted and take no number |
| design source | `design.json`: solids, groups, fixtures, mounts, contacts, poses and motions. The library's file |
| judgement file | `judgement.json`: a stage for each motion, the cycle, the control, allowances, budgets and `presentation` text. The plugin's file |
| generated | What the library writes from the source: the STEP and its manifest. Never edited |
| case | One checked motion of the source with its stage: operating, park or service. Evidence, listed in the check results |
| animation | One mission phase played from start to end, whatever number of cases it was checked in |
| check | The layout check, `preliminary-check` |
| verdict | The saved result of a check, `records/<attempt>/layout-verdict.json` (`layout-verdict@1`) |
| review page | The one page that shows the design (`review.html`). Animation list holds each mission phase and replay; check results hold every motion |
| interaction | A game piece meeting the robot or the field, declared in the design source |
| screen verdict | `planar is enough`, `needs 3D` or `configurable`, with reasons |
| trial | A physics run, written as data in the design source and run by the library |
| adjustment | What the built robot can change: a slot, spring or setpoint |
| replay | A recorded trial, played in the review page's animation list |

## What to run for this change

| The change | Run |
| --- | --- |
| Geometry, a motion, a fixture | Regenerate the solids, then run the layout check |
| A tolerance or reserve, a trial, a mass or voltage budget | The layout check |
| The page, a title, a colour, a name, a version label, a status word, a document | `design preliminary-page` when the page shows it, then the publication check |
| Publishing a draft | A fresh layout check, the review page from its issued evidence, then the publication check |
| Marking a design effective | The command that marks it effective (runs the stage gate once on committed inputs) |
| The physics of an effective design | Never in place. Open the next minor version as a draft |

You run every one of these with the plugin. The project's CI is its own files, and a push only publishes. Time guidelines: about 1 minute while editing, 5 before merging, 15 at a stage gate. [Test by need and risk](../../docs/testing-methodology.md)

## Order of work

Follow the steps in order. Steps 3 to 7 repeat on every edit. [Every command, in order](references/commands.md)

The work has three stages, and each one settles before the next starts:

1. **Arrange and measure.** Write the design source, generate the solids and run the layout check until the whole cycle is clear.
2. **Planar trials.** Try each deciding interaction in its plane.
3. **3D confirmation** on the settled layout, for the interactions a plane cannot show.

Fix a finding from a later stage in the design source or trial data, never in a generated file or scene. Two round trips between planar and 3D on one interaction is a check-in. [Interactions, trials and adjustments](../../docs/preliminary-design.md#interactions-trials-and-adjustments)

1. **Read the strategic narrative and promote the concept selection.** List each objective and fallback as represented, open or out of scope. If no role or cycle is selected yet, use `frc-conceptual-design` first. Verify that the Kickoff selection matches the saved role and concept evidence. With an applicable `concept-selection.json`, run `npm run concept:promote -- <selection.json> --release 1.0` to lower `frc-design-kernel/concept@1` into `releases/1.0/design.json` (with scaffolded `cargo.launchPorts`) and wire immutable SI North Star premises into `judgement.json` via `premiseBindings`. Never edit upstream `premises/*.json`. If Preliminary Design outgrows the Conceptual Box (`reopen`), either retest (`npm run concept:retest -- <selection.json> --judgement <judgement.json>`) or record a student waiver (`npm run concept:waive -- <judgement.json> --premise <id> --basis "WHY"`). [Concept study handoff](../../docs/concept-study.md#hand-off-to-preliminary-design) · [Whole-robot review](../../docs/design-fit.md#whole-robot-review) (`node scripts/design-fit.mjs robot revised.json concept-robot.json`) · [Mechanism refinement steps](references/troubleshooting.md#design-fitmjs-refinement-steps) · [Motion comparison](../../docs/preliminary-motion.md) (`node scripts/preliminary-motion.mjs request.json`).
2. **Find or start the design.** Revise an existing in-progress design; otherwise name the architecture and start version `1.0`. A different architecture takes the next major version and its own name.
3. **Write the design source.** State the robot frame and floor first. Draw the largest constrained items, then the rest: about 30 to 80 solids from listed shapes parameterized cleanly. Place supplier and field parts from STEP files; list field parts and game pieces on the field as `fixtures`. Group solids that move as one body. Write a purpose and rationale for every solid in `judgement.json`. [Design source and judgement file](../../docs/preliminary-design.md#the-design-source-and-the-judgement-file)
4. **Write one motion per mission phase** (acquire, retain, transfer, deliver, reset, endgame, park, service) and its stage in `judgement.json`, plus one displaced control. Estimate mass and battery current by subsystem, with a reserve.
5. **Generate the solids and run the check with the prepared kernel.** Read modeled inspection findings, cargo bay volume, physical floor/perimeter wall containment (`bayContainmentOk`), discrete 3D packing (`packedGridCount`), passage clearance, projectile launch-cone self-clearance (`cargo.launchPorts` / `launchClearanceOk`, `ignoreGroups`/`ignoreSolids` audited to `role: "mechanism"`), and full-load checks. [Native mass screening](../../docs/preliminary-design.md#mass-and-voltage-budgets). Repeat until the verdict reads `layout-checked`.
6. **Publish the draft** and open the published page yourself. When served via `showcase:serve`, `review.html` hydrates the decimated local field GLB (`/__field-cache/<sha>/viewer-field.glb`) and falls back cleanly to `fixtures` solids in static hosting.
7. **Rank the risks, run deciding trials** (planar first, 3D only where screen says `needs 3D`), give each trial a control and brackets, state measured or assumed inputs with ranges, add replays to the animation list, and republish the same version. [Trials and replays](references/trials.md)
8. **Close each risk** with a design change or list it as a bench test with pass and fail numbers. Run the readiness report until it reads 3 of 3.
9. **Propose effective.** Write the [handoff note](references/commands.md#write-the-handoff-note), attach the readiness report and ask the user. The user decides.

When more than one architecture is plausible at step 2, block out each one coarsely against the same frame, field, mass and power figures. [Whole-robot comparison](../../docs/whole-robot-comparison.md)

## Defaults: do these without being asked

- **Layout:** (1) Nothing floats — trace every solid to the frame or label under `attachment.unmounted` ([Nothing floats](../../docs/preliminary-design.md#nothing-floats)). (2) Field parts are `fixtures` standing on the floor. (3) Use official field and supplier CAD; label stand-ins. (4) Follow the component palette; alliance bumper covers use `presentation.alliance`. (5) Omit fasteners, bearings, shafts, lines and brackets unless one is the risk. (6) Re-estimate mass and current lines after geometry changes. (7) Geometry lives in the source only; plain ASCII solid names.
- **One design, one page:** (8) Revise in place. (9) One review page, one animation list (split cases share `stages.CASE.phase`). (10) Everything generated stays in the design's own folder. (11) Presentation edits use `design preliminary-page` (`--latest-draft` keeps a newer unresolved check).
- **Checks and trials:** (12) Fit work to its guideline before starting. (13) Cap `--workers` at half the cores when anything else is running. (14) Regenerate before checking. (15) Never idle on a background run. (16) Record each trial to its settled end. (17) Stop when the decision is made.
- **Publishing:** (18) Commit and push after first passing check, each trial result, and each publish. (19) Run the publication check before pushing and resolve `Advice:` lines. (20) Open the published page in a browser after each push. (21) Keep paths short and relative. (22) Take the obvious default and say what you chose.
- **Tools:** (23) Check with one fixed copy of the plugin. The design library `main` branch is the release for robot projects (`frc-setup` reports installed version).

## Check in with the user before

- Refining a path or clearance tolerance below about 10 mm, or passing about 80 solids (`scopeGuidelines.extendedBudget`).
- Writing a second custom shape, or one longer than a few lines.
- A second round trip from a trial or a 3D result back to the layout on the same interaction.
- A squeezed soft game piece that forces a path tolerance finer than about 10 mm.
- Starting a check or trial campaign that will still pass about ten minutes after you have cut it.
- Dropping the architecture for another one, or starting over (`frc-start-over`).
- Scoping a narrative objective out, or changing a premise that conceptual design chose.
- Marking a design effective, superseded or withdrawn.

## Reference

- [Troubleshooting lookup & `design-fit.mjs` refinement steps](references/troubleshooting.md)
- [Commands in order, on Windows](references/commands.md)
- [The design auditor](../../docs/design-audit.md)
- [Trials and replays](references/trials.md)
- [Review page: regions, scene data, replay format](references/review-layout-template.md)
- [What the review page must let a reviewer do](references/presentation.md)
- [The layout check: design source, judgement file, flags and output](../../docs/preliminary-design.md)
- [The design library](https://github.com/ehartye/frc-design-kernel/blob/main/DESIGN.md)
- [Publishing, versions and statuses](../../docs/design-publication.md)
- [Phases, statuses and the effective bar](../../docs/design-phase-detail.md)
