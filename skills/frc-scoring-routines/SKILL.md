---
name: frc-scoring-routines
description: "Model single-robot FRC scoring and banking routines as closed-loop field circuits before alliance meta or CAD. Use when asked to identify or scope Kickoff scoring motions and circuits (CP1), generate or inspect repeating 3D rough-cut circuit loops, estimate a solo scoring baseline or round-trip cycle budget, sweep drive speed, intake rate, hopper capacity or unload cadence for diminishing-returns knees, verify motion narratives, or approve calibrated simulation archetypes (CP2). Use frc-season-meta for 6-robot alliance meta and role selection (CP3a), and frc-conceptual-design for candidate robot concepts (CP3b-CP4)."
---

# Model single-robot scoring and banking routines (CP1 → CP2)

Model how one robot completes each scoring, banking, or endgame routine as a closed-loop field circuit before running 6-robot alliance meta (`frc-season-meta`) or authoring candidate concept bots (`frc-conceptual-design`). Follow the [student-in-the-loop Kickoff checkpoints guide](../../docs/kickoff-checkpoints.md) and **stop to engage students and mentors at CP1 and CP2** instead of running on autopilot.

**Hard rules:**
- **Never pass `--exploratory`** (or `actor.kind: "agent-exploratory"`) unless the user explicitly asks for an exploratory dry run; exploratory outputs are stamped `exploratory` and hard-blocked at `concept:select`.
- **Use native kernel rules and geometry** from the project's active season and revision. Keep project timing and physics assumptions separate from kernel facts.
- **No unverified baselines or pooled engines:** Do not carry a solo baseline or archetype into CP3a until its 3D physics rehearsal passes `--strict-qc` and matches its first-principles cycle budget. Follow the [multi-fidelity simulation & curve credibility policy](../../docs/kickoff-checkpoints.md#multi-fidelity-simulation--curve-credibility) and never pool Tier-1 `kinematic` and Tier-2 `physics3d` points on one curve or ranking table.
- **Chat or live workbench:** Students can review and tweak CP1 motions, CP2 curve scrubbers, and archetype parameters (including **Snap to Knee** and `studentTweaks` provenance) either conversationally in chat or interactively in the local `showcase:serve` browser workbench (`npm run showcase:serve -- --dir docs/concept`, auto-discovering `kickoff/` or taking `--kickoff-dir DIR`; pass `--read-only` on shared classroom networks). GitHub Pages stays static read-only. After browser edits, run `npm run kickoff:checkpoint -- status --dir kickoff --diff` to rerun only stale downstream deltas.

## CP1 — Scope closed-loop scoring circuits (`kickoff/motion-scope.json`)

1. **Extract the native motion catalog and pack 3D rough-cut circuit loops:**
   ```sh
   npm run kickoff:checkpoint -- catalog --season <ID> --pack-rough-cuts docs/concept/replays --out kickoff/motions-catalog.json
   npm run concept:showcase -- --kickoff-dir kickoff --replays docs/concept/replays --out docs/concept
   ```
   On a fresh runtime missing `<ID>`, CLI commands auto-install the season pack once before failing with `NotInstalled`. When `kickoff/game-selection.json` exists, both `catalog` and `concept:showcase` also generate `docs/rules/index.html` + `docs/rules/rules-model.json` (pass `--no-rules-browser` to skip) and turn rule IDs into clickable deep links (`../rules/index.html#<rule-id>`).
2. **Verify every routine is an obstacle-free closed loop on the real 3D field:**
   - Open the packed rough-cut replays in sketch mode (`?sketch=1`) and inspect each repeating circuit: `Pickup <-> Outbound Corridor <-> Target <-> Return Corridor <-> Pickup`.
   - Confirm exact copy-qualified `game_model` identifiers (`thing.*`, `zone.*`), supply pools, active scoring windows, and clearance envelopes.
   - Review round-trip distance, low-ceiling vs. ramp/open-lane trade-offs, and endgame timing with students. For blocked routes, [test alternate routes around, under, and over obstacles](../../docs/field-rehearsal.md#test-routes-around-under-and-over-obstacles) before dropping a routine.
3. **Record student scope decisions (`analyze` / `defer` / `exclude`):**
   ```sh
   npm run kickoff:checkpoint -- motions \
     --catalog kickoff/motions-catalog.json \
     --actor-kind students \
     --who "<names or subteam>" \
     --rationale "<plain-English scope rationale>" \
     --decisions kickoff/cp1-decisions.json \
     --out kickoff/motion-scope.json
   ```
   Use `--actor-kind students` or `--actor-kind mentor` naming the real reviewers.

## CP2 — Solo cycle budgets, capability sweeps, and Archetype Cards (`kickoff/motion-narratives.json` + `kickoff/archetype-approval.json`)

1. **Predict a first-principles round-trip cycle budget (`expectedSolo`):**
   - Follow [Establish a solo scoring baseline](../frc-season-meta/references/solo-scoring-baseline.md) and [check the field and piece flow](../../docs/kickoff-field-lab.md#check-the-field-and-piece-flow).
   - Compute expected points by period, cycle count, `minPhysicalAcquireSPerPiece`, and `primaryCorridorTag` from drivetrain speed, braking/grade cost, usable storage capacity, serial intake/output rates, active scoring windows, and endgame duration.
2. **Sweep capability axes with the multi-fidelity CP2 curve policy & five guardrails:**
   - **Tier-1 `kinematic` (`--mode kinematic`)** for throughput, cadence, capacity, and cycle-clock curves (`10 Hz`, 2D solid-OBB obstacle rejection, drivetrain-aware kinematics for `swerve` default, nonholonomic `differential`/`tank`, anisotropic `mecanum` including optional `drive.strafeSpeed`, and `other` holonomic fallback, 3D piece conservation, native `Referee`) via `npm run concept:rehearse -- study --sweep <bot>:<dot.path>=v1,v2,... --mode kinematic`.
   - **Flat-carpet `drive.topSpeed` (Guardrail 2):** `kinematic` serves *only* as a cycle-clock cruise-speed ceiling (with derated accel/decel); pair with a **Tier-2 `physics3d` confirmation spot-check** at/above the knee before making traction, braking, or gearing claims (and check crabbed-ramp slip / lateral pushing on `mecanum` or drop-center turning and side-face pivot dwell on `differential`/`tank`).
   - **`hopper capacity` (Guardrail 3):** pair kinematic capacity sweeps with `concept:check` volumetric packing and height-route feasibility **plus** a **Tier-2 `physics3d` coupled full-load (payload mass + raised CG/inertia) confirmation** at knee and max capacity whenever routes cross ramps or raised terrain.
   - **Tier-2 `physics3d` (`--mode physics3d --workers N --strict-qc`)** natively for ramp/terrain traversal curves and whole-match `cp2-combo-*` routine combinations.
   - **Noisy-knee rule (Guardrail 4):** use paired common random numbers across swept values, Kneedle-style smoothed (`S >= 1`) curvature detection (excluding endpoints), and SE-gated `kneeStatus` (`resolved` vs. `flat_within_noise` when the gain does not clear `±SE`) alongside `kneeValue`, `gainToKneePts`, `marginalGainBeyondKneePts`, and `dominantBottleneckAtKnee` (travel, queue/window wait, acquisition, unload, or endgame latch).
   - **UI Engine Pills & Non-Pooling (Guardrails 1 & 5):** every curve card shows `Kinematic · Solid-OBB` or `3D Physics · MuJoCo` with a scope tooltip; never mix Tier-1 and Tier-2 points on one curve or ranking table.
3. **Audit solo 3D physics runs with `--strict-qc`:**
   - Run `node "<plugin>/scripts/concept-rehearsal.mjs" isolate --scenario <file> --mode physics3d --bot B1 --strict-qc --text` (and pack 3D replays for student inspection).
   - Confirm zero `robot_path_oscillation` (no frequent back-and-forth movement or uncommanded `>125°` moving reversals), zero `launcher_self_obstruction` (`selfHitCount === 0`), `peakPitchDeg < 35°`, serial port cadence, intended corridor lane and climb docking, and valid same-alliance human-player inward facing (`summary.matchQc.humanPlayers`, `minInwardFacingDot >= 0.25`).
   - Whenever actual 3D scores diverge from `expectedSolo` or fail QC without a verified physical explanation, fix the scenario, corridor graph, or behavior hysteresis and re-run until `allChecksPassed === true`.
4. **Discover whole-match routine combinations (`kickoff:combine-routines`), verify narratives, and write `kickoff/motion-narratives.json`:**
   ```sh
   npm run kickoff:combine-routines -- \
     --motion-scope kickoff/motion-scope.json \
     --scenario kickoff/scenario.json \
     --replays docs/concept/replays \
     --out kickoff/cp2-routine-combinations.json
   npm run kickoff:checkpoint -- narratives \
     --motion-scope kickoff/motion-scope.json \
     --studies kickoff/cp2-studies.json \
     --combinations kickoff/cp2-routine-combinations.json \
     --out kickoff/motion-narratives.json
   ```
   `kickoff:combine-routines` enumerates distinct 1-robot capability and schedule combinations (piece-set subsets, low-reach vs. full-elevation `scoringTargets`, scoring-only vs. bank/ferry, low-clearance vs. tall envelope, crossed with `no-climb` and each analyzed endgame climb tier), synthesizes valid `concept@1` bots + `role-policy@1` behaviors under `<kickoff-dir>/combo-candidates/`, screens feasible combinations in parallel Tier-1 `kinematic` (`screenedCombinations[]`), and confirms all Pareto-undominated combinations plus top picks up to `--top-k` (default `4`, cap `6`) in Stage 2 (`combinations[]`, Tier-2 `physics3d` when MuJoCo is available and `--confirm-mode` is not `kinematic`, packing `cp2-combo-*` replays without touching non-`cp2-combo-*` runs). Never mix Tier-1 `kinematic` and Tier-2 `physics3d` points. When `motion-scope.json` has `>= 2` non-auto `analyze` motions (non-`--exploratory`), `kickoff:checkpoint narratives` refuses (exit `2`) unless `cp2-routine-combinations.json` has `autoDiscovered: true` (or `--allow-manual-combinations "<reason>"` is recorded). Every claimed `thresholdValue` is verified programmatically against the swept bracket containing `kneeValue`.
5. **Present 4–6 Archetype Cards, run optional historical archetype search, apply `--tweak` edits, and record CP2 approval:**
   - Optionally run `node scripts/archetype-search.mjs --from-kickoff <kickoff-dir> --before <YYYY> --proposals <kickoff-dir>/cp2-archetypes.json --grades A,B,C` from the installed plugin root ([whole-robot archetype search](../../docs/archetype-search.md)) before finalizing `cp2-archetypes.json` to ground contrasting 4-slot morphological families and flag `"split_across_robots"` co-packaging gaps around resolved CP2 knees. Check `shape_fallback_used`, keep `spec_only` / `cad_component_only` bounds separate from reported operation, keep raw citations private (never copy team names into `kickoff/archetype-approval.json`), and continue from first principles on `status: "gap"`.
   - Pair a calibrated reference concept bot (`swerve` by default; `differential`/`tank` or `mecanum` when a team or historical archetype calls for it, noting any `drivetrainAdvisories[]` and using `--drive-type` when seeding casts with `seed_cast.py`), composable behavior, and driver tier into 4–6 contrasting Hardware + Behavior + Driver Archetype Cards citing verified `kneeCitations` and 3D replays (`?run=<replayRunId>`).
   - Apply student parameter adjustments with repeatable `--tweak <id>:<param>=<val>` flags (or the live workbench's parameter drawer and **Snap to Knee** chips, which emit the same tweaks on save) and approve CP2. Tweaks normalize `driverTier` (`erratic | rookie | veteran | elite`, aliasing `novice` / `standard` / `experienced`) and materialize `concept@1` dot-path overrides (JSON pointers, direct dot paths, and common headline aliases with unit conversion) into `archetypes[].overrides` inside `kickoff/archetype-approval.json`, while non-concept display keys remain headline-only:
   ```sh
   npm run kickoff:checkpoint -- archetypes \
     --motion-scope kickoff/motion-scope.json \
     --motion-narratives kickoff/motion-narratives.json \
     --input kickoff/cp2-archetypes.json \
     --actor-kind students \
     --who "<names or subteam>" \
     --rationale "<plain-English approval rationale>" \
     --out kickoff/archetype-approval.json
   ```

## Handoff to `frc-season-meta` (CP3a)

1. Refresh the progressive living showcase so students can review CP1 circuits, CP2 sensitivity curves, and approved Archetype Cards together:
   ```sh
   npm run concept:showcase -- --kickoff-dir kickoff --replays docs/concept/replays --out docs/concept
   ```
2. Hand the approved, SHA-256-chained `kickoff/archetype-approval.json` (and verified solo foundation results) to `frc-season-meta` for 6-robot alliance meta discovery (`meta:discover`) and match-role selection (`role:select`, CP3a).
3. Whenever an upstream CP1 or CP2 choice changes later, run `npm run kickoff:checkpoint -- status --dir kickoff --diff` to identify surgical delta reruns.
