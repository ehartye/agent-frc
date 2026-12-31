---
name: frc-detailed-design
description: "Use for detailed design of a robot in Fusion: ingest a preliminary-handoff@1 snapshot or seed standalone, model real parts, joints and fasteners, track subsystems and reservations through DD1-DD3 checkpoints, pass mechanical readiness, publish drafts until effective, and export detailed-handoff@1 for Robot Code."
---
# Detailed design in Fusion

Detailed design turns a preliminary layout (or a standalone frame seed) into a Fusion assembly a team can build. Work stays inside reserved paths, volumes, mass and bus-voltage margins, or sends the reservation back with a structured `phase-return@1`. The phase ends when a reviewed pull request marks the design `effective` on a passing 5-step mechanical-readiness review and `DD3` sign-off.

**Start here:** seed from the effective preliminary release (`npm run detailed:seed -- --design ID --from-preliminary VERSION`) or start standalone (`npm run detailed:seed -- --design ID --standalone --design-name "NAME" --frame-mm LxW`), then follow step 1. Check cross-phase advisory sync anytime with `npm run handoff:status`. This skill authorizes no hardware operation or deployment.

In the commands, `PLUGIN` is the [installed plugin folder](../../docs/setup-health.md#resolve-the-plugin-used-by-this-check), `REGISTER` is `cad/fusion-authority.json`, `EXPORT` is the newest export folder, and `ID` is the detailed design version (`MAJOR.MINOR`). A detailed design takes the name and major number of its preliminary architecture and counts its own minor baselines (`1.0`, `1.1`). Staging the same ID again counts the next draft without consuming a version. [Name and number a detailed design](../../docs/design-publication.md#name-and-number-a-detailed-design)

**Words.** The Fusion file is the registered saved Fusion design. The export is the STEP written from it. The blockout is the preliminary solids. A reservation is a volume, path, mass or voltage figure set aside for this subsystem. Reopened means read from the saved file after closing it.

## Pit Control Deck checkpoints (`DD1–DD3`) and decoupled contracts

Detailed Design uses a frozen `agent-frc/preliminary-handoff@1` snapshot (or a standalone seed) and tracks work through `subsystem-ledger.json` (`agent-frc/subsystem-ledger@1`) and three student-in-the-loop checkpoints via `npm run detailed:checkpoint` or `npm run showcase:serve -- --dir docs` (`/__detailed/*`; read-only on static Pages or `--read-only`):

1. **DD1 — Fusion Anchor & Work Plan (`detailed-anchor-checkpoint@1`):** Locks `preliminary-handoff.json`, Fusion authority/lineage, `subsystem-ledger.json`, and seeded `bench-tests.json`.
2. **DD2 — Subsystems, Reservations & Bench Closure (`detailed-subsystems-bench-checkpoint@1`):** Tracks blockout replacement, COTS verification, 4 reservation margin gauges (clearance, mass with 50% reserve marker, CG delta, `V_bus`), and `bench-tests.json`. Approving requires non-returned subsystems `checked`/`ready` and `bench-tests.mjs` `effectiveProblems` empty.
3. **DD3 — 5-Step Mechanical Readiness & Effective Gate (`detailed-readiness-gate-checkpoint@1`):** Hard-refuses `agent-exploratory` (must be `students` or `mentor`); requires `DD1`/`DD2` approved by `students`/`mentor` and authoritative `readiness.json` with `showcaseEligibility === "pass"`. Optionally emits `detailed-handoff.json` (`--emit-handoff`).

**No change detection:** `mechanical_readiness.py`, `layout_check.py`, and `stage-gate.mjs` never read `checkpoints/` or `subsystem-ledger.json` to skip or cache checks. UI badges reflect authoritative `readiness.json`, `layout-verdict.json`, and `bench-tests.json` only. Full schemas, handoff tables, and endpoints: [Checkpoints, contracts and commands](references/checkpoints-and-contracts.md).

## What to run for this change

| The change | Run |
| --- | --- |
| Geometry, a motion, a fixture | `frc_design_kernel build`, then `design.mjs preliminary-check` (`--require-checked`) and `preliminary-page` |
| A tolerance, reserve, trial, mass or voltage criterion | `design.mjs preliminary-check`, then `preliminary-page` |
| Page copy, title, colour, status, checkpoints or ledger | `design.mjs preliminary-page`, `detailed-design-release.mjs refresh-view`, then `design-publication.mjs check` |
| Publishing a draft | `detailed-design-release.mjs stage`, then `design-publication.mjs check` |
| Marking a design effective | `detailed-design-release.mjs effective` (runs `DD1–DD3` gate when present + full stage gate once on committed inputs) |
| The physics of an effective design | Never in place. Open the next minor version (`copy-inputs`) as a draft |

Time guidelines: about 1 minute while editing, 5 before merging, 15 at a stage gate. Stop and check in with the user if a run heads past its guideline. [Test by need and risk](../../docs/testing-methodology.md)

## Order of work

### 1. Seed the design, subsystem ledger and bench tests (`DD1`)

Ingest the frozen `preliminary-handoff@1` snapshot (`npm run detailed:seed -- --design ID --from-preliminary VERSION`) or start standalone (`npm run detailed:seed -- --design ID --standalone --design-name "NAME" --frame-mm LxW`). Seed `cad/detailed-design/designs/ID/subsystem-ledger.json` and `cad/detailed-design/work/ID/work-list.md` with `npm run detailed:checkpoint -- seed-ledger --design ID` before drawing anything.

Seed `cad/detailed-design/designs/ID/bench-tests.json` from the handoff with `node PLUGIN/scripts/bench-tests.mjs seed . --design ID --preliminary VERSION`. Give each test a tag (`before-build` or `on-robot`), an owner and a plan, and log results with `bench-tests.mjs result` (or `/__detailed/bench-result`). More simulation never closes a bench test. [Bench tests as records](../../docs/design-publication.md#bench-tests-handed-over-from-preliminary-design)

A case or budget line the handoff already shows as failing or thin is an open risk row, not a new violation. If `iterations/active.json` or the Fusion register names a different architecture from the effective preliminary design, check in — `frc-start-over` opens a new major version.

### 2. Start the Fusion file from the blockout

1. Create one new Fusion design in millimetres with its origin on the handoff datum and axes.
2. Save it beside `cad/fusion-authority.json` and register it before the first export. [Find the current Fusion design](../../docs/fusion-authority.md)
3. Insert the blockout STEP (`generated/design.step`) at the origin without editing its solids; measure one datum point to confirm the frame.
4. Put joint axes, mount points and travel limits in one root layout sketch that parts reference.
5. Put wiring, tool, hand and service volumes — plus thin `Limit` bodies for reach/height envelopes — in a `Reservations` component and keep them to the end.
6. Resolve the palette with `python PLUGIN/scripts/component_palette.py .` and colour parts by role. [CAD colour convention](../../docs/cad-color-convention.md)

Name components so the STEP export maps cleanly back to motion cases (`design.json` matches exact solid names):
- **One body per leaf component** (multiple bodies export as `NAME [index]`, which shifts with browser order).
- **Main replacement part** keeps the blockout solid's exact name so mounts, cases and the displaced control still find it.
- **Additional parts** use `BLOCKOUT NAME - part` (e.g., `Carriage plate - left bearing block`) so a small project script places each solid in its group in `design.json` (`{"name": "...", "group": "...", "part": {"file": "export-3/assembly.step", "solid": "..."}}`), adds its purpose/rationale in `judgement.json`, and updates mass accounting in `requirements.json`.

Keep `design.json` groups, poses, motions and declared contacts, and `judgement.json` stages, cycle and displaced control aligned with the handoff. Export, build solids, run `preliminary-check` (step 4), publish draft 1 (step 5) while the file still holds only the blockout to prove the frame and naming, and record `DD1` (`npm run detailed:checkpoint -- dd1 --design ID ...`).

### 3. Detail one subsystem at a time

Work riskiest subsystem first. With no specified drivetrain, default to four-module swerve and use `frc-swerve` before fixing mounts. Start a new chassis from the [frame profile](../../docs/frame-profile.md). For each subsystem:

| Order | Do | Method |
| --- | --- | --- |
| 1. Parts list | List site, part, option and job; fasteners name their joint | [Parts list](../../docs/article-functions.md) |
| 2. Purchased parts | Import exact manufacturer model; check units/datums; log in parts register | [Hardware catalog](../../docs/hardware-catalog.md) |
| 3. Structure & attachment | Design load, two patterns on real faces, stock, hardware, tool side, removal order | [Attachment design](../../docs/attachment-design.md) |
| 4. Shafts & bearings | Two supports, axial stops each way and a removal path | [Bearing stack](../../docs/axial-bearing-stack.md) · [Seated pilot](../../docs/seated-pilot.md) |
| 5. Fasteners | Model one real fastener per distinct joint and pattern; verify engagement & bottom clearance | [Fastener stacks](../../docs/fastener-stacks.md) |
| 6. Stops & tolerances | Model hard stops or adjustments at handoff setpoints across the passing trial range | [Operating space](../../docs/operating-space.md) |
| 7. Sensors & wiring | Mount each sensor and reserve wire, connector and hand space | [Sensor observability](../../docs/sensor-observability.md) · [Electrical review](../../docs/electrical-review.md) |
| 8. Joints | Give every moving part a Fusion joint on its datum, with limits | [Fusion handoff checks](../../docs/native-fusion-handoff.md) |

Delete a blockout solid in the same edit that gives its name to the real main part, and update `subsystem-ledger.json`. For match-deciding mechanisms, use `frc-mechanism-hardening`.

### 4. Keep the reservations checked (`DD2`)

After each subsystem, save, export from Fusion (`fusion_authority.export_issue(app, project_root, register_path, new_export_folder)`) into a fresh folder (e.g., `export-3`, deleting the old one since Git keeps it), update `design.json` `part.file` paths, update subsystem mass ranges and loaded-voltage duty inputs in `requirements.json` / `design.json` from Fusion, and run:

```sh
python PLUGIN/scripts/fusion_authority.py . REGISTER EXPORT/lineage.json
python -m frc_design_kernel build cad/detailed-design/designs/ID/design.json --out cad/detailed-design/designs/ID/generated
node PLUGIN/scripts/design.mjs preliminary-check . cad/detailed-design/designs/ID/judgement.json --require-checked --workers 4
node PLUGIN/scripts/design.mjs preliminary-page . cad/detailed-design/designs/ID/judgement.json
```

Verify all four reservations — **paths** (motion sweeps), **volumes** (`Reservations` + remaining blockouts), **mass** (upper estimate vs inspection limit in `requirements.json`), and **loaded voltage** (weak-battery bus floor) — before moving to the next subsystem. [Mass, centre of mass and voltage](../../docs/fusion-design-checkpoints.md) · [Layout check](../../docs/preliminary-design.md)

### 5. Publish the draft and inspect in the Pit Control Deck

Stage the same ID after each subsystem (`--preliminary VERSION`, or `--preliminary standalone` when unlinked). Rerun a physics trial when detailing alters a game-piece contact surface.

```sh
node PLUGIN/scripts/detailed-design-release.mjs stage . --design ID --inputs cad/detailed-design/designs/ID --preliminary VERSION --authority REGISTER --lineage EXPORT/lineage.json
node PLUGIN/scripts/design-publication.mjs check .
npm run showcase:serve -- --dir docs
```

Commit the Fusion file, export, check inputs, generated solids, ledger, checkpoints and published folder together. For presentation, ledger or checkpoint edits with unchanged physics, rebuild the page and run `node PLUGIN/scripts/detailed-design-release.mjs refresh-view . --design ID`. Once all non-returned subsystems are `checked`/`ready` and `bench-tests.mjs check` passes, record `DD2` (`npm run detailed:checkpoint -- dd2 --design ID ...`).

### 6. Take the 5-step mechanical-readiness review (`DD3`)

When every subsystem is detailed and no blockout solid remains, confirm `node PLUGIN/scripts/bench-tests.mjs check . --design ID` passes (every `before-build` test has a passing result; every `on-robot` test has an owner and plan), then run `frc-mechanical-readiness` on the reopened Fusion file. Fix any `open` or `fail` finding, republish the draft and review again.

### 7. Mark the design effective and export `detailed-handoff@1`

Check in before this step. Commit all design inputs, save the passing `readiness-result.json`, record student/mentor sign-off at `DD3`, mark effective, and export `detailed-handoff@1` for Robot Code:

```sh
npm run detailed:checkpoint -- dd3 --design ID --actor-kind mentor --who "Mentor Name" --rationale "5-step readiness passed." --emit-handoff
node PLUGIN/scripts/detailed-design-release.mjs effective . --design ID --readiness cad/detailed-design/readiness-result.json
node PLUGIN/scripts/design-publication.mjs check .
```

`effective` validates `DD1–DD3` when `checkpoints/index.json` exists, runs the full stage gate once on committed inputs, writes `gate.json`, and sets `effective` only when the gate and bench-test checks pass. Open one pull request with the status change, `gate.json`, `readiness.json`, `detailed-handoff.json`, entry page and README still.

## Return a reservation to preliminary design (`phase-return@1`)

Return a reservation when a path, volume, mass or voltage figure cannot be kept after local fixes:

1. Stop work on the affected interface; unrelated subsystems continue.
2. Open a structured return (`npm run phase:return -- --from-phase detailed-design --to-phase preliminary-design --from-artifact cad/detailed-design/designs/ID/design.json --reason "..." --requested-action "..."` or `/__detailed/return`), marking the affected subsystem `returned` in `subsystem-ledger.json`.
3. Check in with the user and hand the return record to `frc-preliminary-design` to open the next preliminary minor version (`stage_preliminary_review.py --copy-inputs 1.0 1.1`), or next major version for a new architecture.
4. Keep the detailed design `in-progress` under its same ID. Once the new preliminary baseline is effective, adopt any changed motions/stages, rerun `preliminary-check`, and re-stage with `--preliminary 1.1` (or `detailed-design-release.mjs relink . --design ID --preliminary 1.1` when no motion case changed).

## Defaults: do these without being asked

- **Starting:** Build on the effective preliminary handoff (or explicit standalone seed); keep one registered Fusion file per design; preserve handoff datums; delete each blockout solid in the same edit that names its real replacement.
- **Parts:** Nothing floats (`[attachment]` must be clear); declare intentional overlaps (press fits, threads, squeezed pieces) under `contacts` in `design.json`; use exact manufacturer models (label stand-ins); add Fusion joints with limits and hard stops; author shapes in Fusion; colour by role from the project palette.
- **Fusion & publishing:** Save, close and reopen before measuring anything reported; keep timeline healthy; work in a copy for scripted edits; stage drafts under the same ID after each subsystem; commit Fusion file, export, inputs and published view together; run `design-publication.mjs check` before pushing; use project-relative paths only.

## Check in with the user before

1. Opening a `phase-return@1` reservation kickback to Preliminary Design.
2. Using more than half of the remaining mass or loaded-voltage reserve.
3. Changing the drivetrain or a purchased part family.
4. Starting a check expected to run past the 30-minute guideline, or making a third local fix to the same clash.
5. Acting when `cad/fusion-authority.json` or `iterations/active.json` names a different architecture.
6. Marking the design `effective` (`DD3`).

## When you see this, try this

More symptoms and rare cases: [special cases](references/special-cases.md#symptoms-likely-causes) · [scope guidelines](references/scope-guidelines.md).

| You see | First thing to try | Check in when |
| --- | --- | --- |
| Export fails layout check | Read first failing pair/case. If `has no solid named`, fix component naming first, then check one datum, then geometry. | Both parts are unchanged blockouts |
| Bolted parts fail only by touching | Set `minGapMm` to `0` in `judgement.json` with `allowanceBasis`; keep running clearances as `Reservations` bodies. Overlap still fails. | A handoff clearance cannot be a body |
| Part crosses a reserved volume/path | Flip/rotate part, pick shorter/flatter option, move fastener/connector side, then rerun. | None works or a neighbour exceeds allowance |
| Mass reserve used up | List top 10 heaviest changes; check materials; count purchased assemblies once at supplier mass. | Upper estimate enters minimum reserve or exceeds limit |
| Check is too slow | Set `--workers` (cap at half cores when sharing the machine) and coarsen path tolerances on high-margin cases. | Whole-cycle check will pass 30 minutes |
