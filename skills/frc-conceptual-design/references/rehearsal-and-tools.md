# Rehearsal, showcase, and sizing tools reference

Detailed command flags, solo-audit invariants, and `design-fit.mjs` sub-workflows for [`frc-conceptual-design`](../SKILL.md).

## `design-fit.mjs` sizing & engineering record steps

Use these private commands when comparing competing mechanisms before CP3b:

- **Task comparison:** `node scripts/design-fit.mjs conceptual plan.json`. Set the active year, grade filter, and tolerances before viewing matches. Start with task properties alone when hardware is undecided; sweep plausible hardware when known. Record missing comparisons, limiting assumptions, and a measurable test beside Bets on / Gives up. Carry the selected candidate's private report to preliminary design even when the provider returns a gap.
- **Browser exchange:** [Exchange a private study](../../../docs/design-fit.md#exchange-a-private-study). Export the report and import the edited study for a new comparison. Keep pins and browser estimates advisory.
- **Engineering record:** `node scripts/design-fit.mjs record concept-report.json reflection.json` and read back with `node scripts/design-fit.mjs read concept-record.json`. Ask what could overturn the decision and where its lesson applies; carry open checks and evidence gaps into sizing.
- **Decision handoff:** `node scripts/design-fit.mjs capabilities` before exchange. Require guided search, shortlist, and concept revision support. Compare alternatives at fixed inputs and save the exact selected report with student reasoning.
- **Guided hardware search:** `node scripts/design-fit.mjs suggest plan.json`. Replace synthetic assumptions, run conceptual review, inspect gaps, and document sacrifice and prototype threshold.
- **Robustness & sensitivity:** Review proposed bounds in `project.robustness`. Replace examples with measured ranges or label hypotheses. Compare the nominal leader with the largest fully screened reserve; record any fragile choice, limiting assumption, and deciding trial.
- **Whole-robot assembly review:** `node scripts/design-fit.mjs robot assembly.json`. Challenge conflicting boxes, shared loads, and timing; save the original private review and a test for the smallest margin.
- **Prototype trials:** Keep one measured outcome per independent run in the private notebook. Check the requirement and sampled range separately; investigate misses and propose a repeat before choosing hardware.
- **Mechanism trade studies:** Generate a bounded gearing and motor grid for each serious candidate. Inspect rejected options, vary priorities, and record student choice, sacrifice, and loaded prototype threshold.

## Two-tier rehearsal CLI (`scripts/concept-rehearsal.mjs`)

Backed by the installed kernel's `trials/concept_kinematic.py` and `trials/concept_mujoco.py`:

- **Multi-fidelity parameter sweeps (`study`):**
  `node "<plugin>/scripts/concept-rehearsal.mjs" study --scenario <file> --sweep <bot>:<dot.path>=v1,v2,... --mode kinematic|physics3d [--workers N] [--strict-qc]`
  Optional flags: `--set <bot>:<dot.path>=<value>`, `--swap-bot <id>=<file>`, `--swap-behavior <id>=<file>`, `--swap-driver <id>=<preset|file>`, `--ecosystem <file>`, `--blue-alliance <file>`, `--red-alliance <file>`, `--same-as-focal` / `--focal-slot <slot>`, `--mirror-slot B1=R1`.
  - Tier-1 `kinematic`: fast cycle-clock and multi-context break-even sweeps (including `/drive/strafeSpeed/value` when authored on `mecanum`/`other`).
  - Tier-2 `physics3d --workers N --strict-qc`: ramp/terrain traversal, mecanum crabbed-ramp slip or lateral defense pushing, differential/tank drop-center turning and side-face pivot dwell, and coupled full-load sweeps.
  - Never pool Tier-1 and Tier-2 points on one curve or ranking table. Check SE-gated `kneeStatus` (`resolved` vs. `flat_within_noise`) and engine pills (`Kinematic · Solid-OBB` vs. `3D Physics · MuJoCo`).
  - Prefer balanced emergent ecosystems exported by `meta:discover --export-ecosystems` ([Kickoff meta matrix and tournament](../../../docs/kickoff-meta-tournament.md)). Read `timeDiagnostics` and `bottleneckHint` on each robot.

- **Expected-vs-Actual solo study & path-oscillation audit (`isolate`, `qc`, `--strict-qc`):**
  1. **Predict before simulating:** Compute first-principles `expectedSolo` (`expectedRangePts` by period, expected cycles, `minPhysicalAcquireSPerPiece`, `primaryCorridorTag`) from drivetrain speed, corridor braking/grade cost, usable storage, serial port rates, active scoring windows, and climb time.
  2. **Audit physical & pathing invariants:** Run `node "<plugin>/scripts/concept-rehearsal.mjs" isolate --scenario <file> --mode physics3d --bot B1 --strict-qc --text` (or `concept:study` on a solo study with `--run-id-prefix solo- --pack-replays <dir> --strict-qc`, which auto-enables `--isolate-solo`, aggregates `soloAudit` into `results.soloExpectation`, and supports `--solo-expectation-out <file>`):
     - Pathing smoothness (`robot_path_oscillation`): high-tortuosity back-and-forth movement or repeated uncommanded `>125°` reversals is a pathing/hysteresis defect to diagnose before ranking candidates.
     - Serial port cadence & window urgency: realized acquisition time respects `secondsPerPiece` serially and loaded robots return before active scoring windows close.
     - Corridor & docking fidelity: low-profile candidates traverse flat underpasses rather than ramps, and climbers physically engage the support structure before elevation or latch credit.
     - Solo human-player alliance & field facing (`summary.matchQc.humanPlayers`): only the solo robot's alliance has present/activated human players, with `minInwardFacingDot >= 0.25`.
  3. **Explain, gate, and showcase:** Gate multi-robot alliance tournaments against passing solo results via `--solo-foundation <solo-results.json>` / `--require-solo-foundation` (or `"soloFoundation"` / `"requireSoloFoundation"` in `STUDY.json`). `concept:study` exits `1` if any base candidate is missing or failed. Pass `--replays`, `--study`, `--solo-study`, and `--opportunity-study` to `concept:showcase` to synthesize `#solo-expectation-audit` directly from `manifest.json` `soloAudit` entries and render `Solo foundation PASS/FAIL/MISSING` pills on `#candidates` cards.

- **Behavior inspection & match QA/QC (`inspect-behavior`, `qc`, `--strict-qc`):**
  Run `node "<plugin>/scripts/concept-rehearsal.mjs" inspect-behavior --scenario <file> --robot <id> --seconds 30 --text` (keep corridor graphs coarse at ~30–80 nodes) to verify module transitions, `[double-commit]`/`[hesitation]`/`[pin-reset]`/`[corridor-deny]` faults, and custom behavior SHA-256 provenance. Run `node "<plugin>/scripts/concept-rehearsal.mjs" qc --scenario <file> --text` (or pass `--strict-qc` to `match`) to verify `summary.matchQc` passes with zero looping, stationary (`>= 6.5 s` without capture/delivery), or oscillating robots, zero non-scoring cyclers, zero launcher self-collisions (`selfHitCount === 0`), `peakPitchDeg < 35°`, realized shot accuracy within margin (`missedShots`: `accuracyRollMiss` vs `rimOrWallCollision`), and no ignored major stock or scoring areas. See [four behavioral imagination lenses](../../../docs/concept-behaviors.md).

- **Local WebGL2 3D Match Simulator & Showcase (`--pack-viewer`, `refresh-viewer`, `concept:showcase`, `showcase:serve`):**
  - Packing upserts/merges runs by `run.id` into an existing `manifest.json` by default unless `--clean-replays` is passed.
  - `concept:study -- ... --pack-replays <dir> [--pack-all-contexts] [--strict-qc] [--strict-qc-all-bots] [--replay-mode kinematic|physics3d] [--run-id-prefix TEXT] [--no-hydrate-field] [--season-label TEXT]` packs each top candidate's median-margin trial across one or every study context.
  - Optional `endgame` fields: `endgame.periods` (`["AUTO"]` / `["TELEOP"]` / `["AUTO","TELEOP"]` / `"BOTH"`), `endgame.unlatchAfterAuto`, `endgame.multiStage`, `endgame.maxStages`, and `endgame.liftHeight` (with `reachHeight <= body.maxHeight`). Behaviors can include `bank_stock` alongside `routeModes` / `bankingTargets` scenarios.
  - Viewer surfaces local 3D field CAD, open-top 5-panel walled hoppers (`hopperBoundsM`), live `windowOpen` dimming, `#toggle-zone` ballistic **Scoring zone** overlay, staged vertical climber lifts, human-throw ballistic trajectories, live RP badges, climb badges (`Auto L1`, `Teleop L2`, `Teleop L3`), delivery route telemetry, `Shots`, `Pitch`, `QC`, visible focal/off-focal foul badges, `Solo cycle isolation`, clickable `#events`, and the collapsible **Native referee receipt** drawer.
  - Pass `--preliminary-href` / `--preliminary-summary` (or stage preliminary review under `<showcase>/preliminary-design/` with `--site` / `--preliminary`) so `concept:showcase` renders a direct Preliminary Design Review CTA.
  - Serve locally or on the classroom LAN with `npm run showcase:serve -- --dir <showcase-dir> [--kickoff-dir <kickoff-dir>] [--read-only] [--host IP|--lan]`.

- **Tier 2 native 3D MuJoCo verification (`match --mode physics3d`):**
  Drives articulated intakes, hoppers, ranged or placing outputs, and optional `endgame` latches through the native `game_model` referee with live-vs-replay parity. Opening approach envelopes, parent-bounded hollow scoring-station interiors, windowed perimeter walls, sloped goal-base aprons, demand-driven slot-aligned human chute feeding, AUTO starting-line locks, Drive Team mannequins, `Route`-derived `afterScore` routing, and multi-pose rim-clearing `shootPosesXY` are inferred from native `game_model` AST and field geometry. When `--pack-replays` runs without an explicit `--replay-mode` and MuJoCo is installed in the managed runtime, `concept:study` defaults consequential showcase replays to `physics3d` with `--strict-qc`, spiraling outward across remaining study seeds if the median seed fails QC.
