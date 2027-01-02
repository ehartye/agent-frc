# Student-in-the-loop Kickoff and Conceptual Design checkpoints

Starting a new season with an automated simulation pipeline carries two opposite risks: rushing straight to mechanism sketches without testing the game's math, or letting an agent run the whole pipeline end-to-end while students only see a finished verdict at the end.

The **4-Checkpoint (5-artifact)** workflow keeps students and mentors in charge of every strategic commitment from Kickoff through Conceptual Design. Each checkpoint stops for a structured conversation, records the team's decision and reasoning in a SHA-256-chained JSON receipt under `kickoff/`, and updates a single progressive living showcase (`docs/concept/index.html`) that the whole room can inspect after every step.

## Overview of the four checkpoints

Skill ownership flows cleanly from single-robot closed-loop circuits to 6-robot alliance meta to candidate robot concepts: **`frc-scoring-routines` (CP1–CP2) → `frc-season-meta` (CP3a) → `frc-conceptual-design` (CP3b–CP4)**.

| Checkpoint | Owning skill | Artifact(s) under `kickoff/` | Schema | Student & mentor decision |
| --- | --- | --- | --- | --- |
| **CP1** | `frc-scoring-routines` | `motions-catalog.json` → `motion-scope.json` | `agent-frc/kickoff-motions-catalog@1` → `agent-frc/kickoff-motion-scope@1` | Which closed-loop scoring circuits, feed/banking routes, traversals, and endgame levels to `analyze`, `defer`, or `exclude` |
| **CP2** | `frc-scoring-routines` | `motion-narratives.json` + `archetype-approval.json` | `agent-frc/kickoff-motion-narratives@1` + `agent-frc/kickoff-archetype-approval@1` | Verified diminishing-returns curves, curve knees, bottlenecks, and 4–6 paired Hardware + Behavior + Driver Archetype Cards |
| **CP3a** | `frc-season-meta` | `role-selection.json` | `agent-frc/role-selection@1` | Non-provisional match role and fallback chosen from settled `meta:discover` alliance evidence |
| **CP3b** | `frc-conceptual-design` | `candidate-pool.json` | `agent-frc/kickoff-candidate-pool@1` | 3–4 competing `concept@1` allocations anchored to CP2 knees, pre-screened with `concept:check`, with explicit **Bets on / Gives up** narratives |
| **CP4** | `frc-conceptual-design` | `selection/concept-selection.json` → Preliminary Design | `agent-frc/concept-selection@1` | Final concept selection after `concept:study` rankings, partner versatility, 3D replays, and break-even fragility, followed by `concept:promote` |

---

## CP1 — Scope the game's closed-loop circuits and rules (`frc-scoring-routines`)

1. **Extract the native motion catalog and pack 3D rough-cut circuit loops.** Read the active season's `game_model` rules and field geometry into a structured catalog and emit repeating 3D rough-cut replays for every scoring and banking circuit:

   ```sh
   npm run kickoff:checkpoint -- catalog \
     --season <season-or-snapshot> \
     --pack-rough-cuts docs/concept/replays \
     --out kickoff/motions-catalog.json
   npm run concept:showcase -- --kickoff-dir kickoff --replays docs/concept/replays --out docs/concept
   ```

   `motions-catalog.json` models each candidate scoring or banking routine as an obstacle-free closed-loop field circuit (`Pickup <-> Outbound Corridor <-> Target <-> Return Corridor <-> Pickup`), alongside low-ceiling or ramp traversal regimes and endgame levels, with period, piece types, target key, points, ranking-point contribution, active window notes, supply cap, clearance height, round-trip distance, rough geometric cycle-time bounds, and rule citations.

   `kickoff:checkpoint catalog` also runs `npm run season:compat` (`scripts/season-compatibility.mjs`) and writes `kickoff/season-compatibility.json`, failing on hard simulation incompatibility unless `--exploratory` or `--skip-compat-check` is passed.

2. **Review the closed-loop circuits and 3D field with students.** Walk the room through the catalog and open each packed rough-cut replay in sketch mode (`?sketch=1`) so students can watch the repeating 3D circuit loop on the real field (or run zero-bot `proposal:check` box-score sanity checks on student whiteboard ideas). Ask which circuits are core to the team's goals, which should be deferred until later, and which should be excluded with a clear rule or physical reason.

3. **Record the CP1 scope approval (`kickoff/motion-scope.json`).**

   ```sh
   npm run kickoff:checkpoint -- motions \
     --catalog kickoff/motions-catalog.json \
     --actor-kind students \
     --who "Strategy & Drive Leads" \
     --rationale "Analyze primary high-goal cycle, low-arch traversal, and endgame climb; defer secondary feed route." \
     --decisions kickoff/cp1-decisions.json \
     --out kickoff/motion-scope.json
   ```

   Each decision marks a `motionId` as `analyze`, `defer`, or `exclude` with a plain-English `reason` (and optional `tweaks`). Optional `proposalChecks` pins link any `proposal:check` receipts discussed during Kickoff.

---

## CP2 — Measure motion curves, verify narratives, and approve Archetype Cards (`frc-scoring-routines`)

1. **Sweep motion sensitivity and locate SE-gated curve knees.** For every motion marked `analyze` in CP1, run sensitivity sweeps (`npm run concept:rehearse -- study --sweep <bot>:<dot.path>=v1,v2,... --mode {kinematic,physics3d} --workers N --strict-qc` or `concept:study`) following the [multi-fidelity tier policy](#multi-fidelity-simulation--curve-credibility) below (Tier-1 `kinematic` for cycle-clock throughput/cadence/capacity sweeps, paired with Tier-2 `physics3d` spot-checks for flat-carpet `drive.topSpeed` traction/braking and coupled full-load `hopper capacity` on ramps/raised terrain; Tier-2 `physics3d` natively for ramp/terrain traversal curves and whole-match `cp2-combo-*` routine combinations) and inspect the curve analysis:
   - `kneeValue`, `kneeIndex`, and `kneeStatus`: paired common random numbers across swept values with Kneedle-style smoothed (`S >= 1`) curvature detection (excluding endpoints) and SE gating (`resolved` vs. `flat_within_noise` when the score gain does not clear `±SE`).
   - `gainToKneePts` vs. `marginalGainBeyondKneePts`: how much score is earned reaching the knee versus chasing diminishing returns past it.
   - `dominantBottleneckAtKnee` and `dominantBottleneckShare`: the leading `timeBuckets` bottleneck at the knee (travel, queue/window wait, acquisition, unload, or endgame latch).
   - **Engine pills & non-pooling:** every curve card displays an explicit `Kinematic · Solid-OBB` or `3D Physics · MuJoCo` pill with a scope tooltip; never mix Tier-1 and Tier-2 points on one curve or ranking table.

2. **Automatically discover 1-robot routine combinations (`kickoff:combine-routines`) and write verified narratives (`kickoff/motion-narratives.json`).**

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

   `kickoff:combine-routines` (`scripts/combine_routines.py`, schema `agent-frc/cp2-routine-combinations@1`) enumerates distinct 1-robot capability and schedule combinations across analyzed piece-set subsets, low-reach (`<= 1.05 m`) vs. full-elevation (`> 1.05 m`) scoring targets, scoring-only vs. bank/ferry, low-clearance vs. tall envelope, and `no-climb` plus each analyzed endgame climb tier. It synthesizes valid `concept@1` bots + `role-policy@1` behaviors under `<kickoff-dir>/combo-candidates/`, screens feasible combinations in Stage 1 (parallel Tier-1 `kinematic`, recorded separately in `screenedCombinations[]`), and confirms all Pareto-undominated combinations plus top picks up to `--top-k` (default `4`, cap `6`) in Stage 2 (`combinations[]`, Tier-2 `physics3d` when MuJoCo is available and `--confirm-mode` is not `kinematic`, packing `cp2-combo-*` replays without touching non-`cp2-combo-*` runs). Tier-1 and Tier-2 scores are never mixed.

   When `motion-scope.json` has `>= 2` non-auto `analyze` motions (and `--exploratory` is not passed), `kickoff:checkpoint narratives` persists `routineCombinationDiscovery` alongside `routineCombinations` and **refuses (exit `2`)** if `routineCombinations` is empty or `routineCombinationDiscovery.autoDiscovered !== true` unless `--allow-manual-combinations "<reason>"` is recorded. Every entry in `narrative.diminishingReturns[]` is verified programmatically against the swept `curves[]`.

3. **Build 4–6 paired Hardware + Behavior + Driver Archetype Cards.** Combine a reference concept bot, composable behavior, and driver tier into 4–6 contrasting archetypes (for example: fast low-profile cycler, high-capacity open-lane scorer, ferry/feeder support, and counter-defense specialist). Optionally run the [whole-robot archetype search (`archetype-search/v1`)](archetype-search.md) (`node scripts/archetype-search.mjs --from-kickoff kickoff --before <YYYY> --proposals kickoff/cp2-archetypes.json`) to check morphological diversity and flag `"split_across_robots"` co-packaging gaps around resolved CP2 knees; keep raw citations private and continue from first principles on `status: "gap"`. Cite the CP2 knees (`kneeCitations`) that justify each archetype's headline parameters, and inspect 3D replays (`?run=<replayRunId>`) with students.

4. **Apply conversational parameter tweaks and approve CP2 (`kickoff/archetype-approval.json`).** Students can adjust archetype parameters in conversation with repeatable `--tweak <id>:<param>=<val>` flags (or in the live workbench's parameter drawer and **Snap to Knee** chips) without losing provenance:

   ```sh
   npm run kickoff:checkpoint -- archetypes \
     --motion-scope kickoff/motion-scope.json \
     --motion-narratives kickoff/motion-narratives.json \
     --input kickoff/cp2-archetypes.json \
     --tweak low-cycler:topSpeedMps=4.6 \
     --actor-kind students \
     --who "Strategy Subteam" \
     --rationale "Approved 5 archetypes anchored to CP2 knees after raising low-cycler speed." \
     --out kickoff/archetype-approval.json
   ```

   `archetypes` loads each card's `bot` JSON and materializes tweaks directly into `archetypes[].overrides` as `frc-design-kernel/concept@1` dot-path entries (preserving any explicit `overrides` object):
   - **`driverTier` normalization:** accepts `erratic`, `rookie`, `veteran`, or `elite` (default `veteran`), aliasing `novice` → `rookie`, `standard` → `veteran`, and `experienced` → `elite`.
   - **Supported parameter forms:** JSON pointers (for example `/drive/topSpeed/value` → `drive.topSpeed`), direct `concept@1` dot paths (`drive.topSpeed`, `drive.strafeSpeed`, `drive.accel`, `drive.type`, `body.stowedHeight`, `body.maxHeight`, `inputs.0.secondsPerPiece`, `outputs.0.secondsPerPiece`, `outputs.0.ranged.firesWhileMoving.successFraction`, `outputs.0.place.liftRate`, `endgame.climbTime`, `endgame.reachHeight`, `storage.capacity.<PIECE>`, `mass.min`, `mass.max`), and common headline aliases (such as `topSpeedMps` / `driveTopSpeedMps`, `strafeSpeedMps`, `accelMps2`, `stowedHeightM`, `maxHeightM`, `massMinKg`, `massMaxKg`, `storageCapacity` / `<piece>Capacity`, `intakeSecondsPerPiece` / `<piece>IntakeS`, `outputSecondsPerPiece` / `<piece>OutS` / `<piece>PlaceS`, `outputSuccessFraction`, `movingAccuracy`, `liftRateMps`, `climbTimeS`, and `reachHeightM`), converting SI units into the bot JSON's authored unit when present.
   - **Headline-only display keys:** non-concept metadata (such as `localZoneOnly`, `climbLevel`, `bankPort`, `turretDeg`, or `firesWhileMoving`) stays headline-only without erroring.

---

## CP3a — Discover emergent alliance roles and select a match role (`frc-season-meta`)

1. **Run the empirical meta matrix (`meta:discover`) pinned to CP2.** When `kickoff/archetype-approval.json` exists alongside the scenario (or `--archetypes` is passed), `meta:discover` verifies an approved, non-stale CP1 → CP2 chain and automatically forwards `--archetypes` into `meta_discover.py`:

   ```sh
   npm run meta:discover -- \
     --scenario kickoff/scenario.json \
     --alliances-dir kickoff/alliances \
     --archetypes kickoff/archetype-approval.json \
     --pressures driver=rookie,veteran,elite \
     --export-ecosystems kickoff/ecosystems \
     --pack-replays docs/concept/replays \
     --json-out kickoff/meta-matrix.json \
     --text
   ```

   During simulation, non-baseline alliance slots match approved CP2 archetypes by explicit `"archetype"` / `"archetypeId"` or `(bot, behavior)` SHA-256/path, inherit materialized CP2 `overrides` (merged beneath any slot `overrides` and CLI `--set` / pressure sweeps) and resolved `driverTier` (normalizing `novice` / `standard` / `experienced` aliases), and record `archetypeCoverage` (`approvedArchetypeSlots`, `baselineControlSlots`, `unmatchedSlots`, `appliedOverrides`) on the report. Intentional benchmark control alliances or slots declare `"baselineControl": true`. Unmatched slots or zero approved archetype slots warn in non-strict mode and **fail** under `--require-checkpoints` (when not `--exploratory`). Exported `concept-ecosystem@1` files (`--export-ecosystems`) preserve `archetypeId` (or `baselineControl: true`), `overrides`, and resolved `driver` (with `quals-rookie-pressure.json` overriding driver tiers while retaining `overrides`).

   Whenever `--archetypes` is supplied and `--no-auto-combinations` is not passed, `meta_discover.py` automatically enumerates all `C(A + R - 1, R)` multiset combinations with replacement of the `A` approved CP2 archetypes for `R = robots_per_alliance`, deduplicates any sorted `(archetypeId)` multiset already represented in `kickoff/alliances/*.json`, fast-screens unrepresented combinations in Tier-1 `kinematic` against `2–3` anchor alliances (`--auto-combinations-screen-seeds`, default `2`), promotes all `(screenMeanRp, screenMeanMargin)` Pareto-undominated trios plus top composite RP+margin trios up to `--auto-combinations-top-k` (default `6`) as `auto-combo-<slug>` (`autoDiscovered: true`), unions them with authored alliances for the full symmetrized `K x K` matrix, and records `autoCombinationDiscovery` at the top level of `meta-matrix.json`. When `--archetypes` is supplied (non-`--exploratory`, non-`--provisional`), `role:select` **refuses (exit `2`)** any `meta:discover` report missing `autoCombinationDiscovery.enabled === true` unless `--allow-manual-alliances "<reason>"` is explicitly passed.

   `meta:discover` runs 6-seed paired Tier-1 `kinematic` alliance matrices anchored to 3D-verified CP2 archetypes (never pooling Tier-1 and Tier-2 scores on one curve or ranking table), reporting per-cell standard errors (`cellSeMatrix`), leaderboard `meanSe` and `headToHeadSe` (`±SE`), and a `settled` boolean (`seeds >= 2` and deciding margin `> 1.96 * SE`). Any leader or matchup inside the noise band is flagged `unsettled-leader` or `unsettled` so students know when to add seeds rather than over-interpreting a single noisy draw. Passing `--pack-replays docs/concept/replays` (alias of `--pack-top-replays`) packs one champion-vs-counter confirmation replay per pressure slice into the unified replay viewer under `cp3a-*` run IDs (`--replay-mode physics3d` default when MuJoCo is installed, else `kinematic`), writes `featuredReplays[]` onto each pressure slice, preserves existing `manifest.json` `seasonLabel` and non-`cp3a-*` runs while pruning stale `cp3a-*` runs, and keeps `cp3a-*` out of CP4's saved consequential matches reel.

2. **Review emergent patterns and commit to a match role (`kickoff/role-selection.json`).** Discuss which alliances win, which counter-picks hold up across driver tiers, and what happens if a partner stalls. Record a non-provisional role selection pinned to `archetype-approval.json`:

   ```sh
   npm run role:select -- \
     --role primary-cycler \
     --fallback-role ferry-support \
     --archetypes kickoff/archetype-approval.json \
     --actor-kind students \
     --who "Full Design Team" \
     --pattern-narrative "Two cyclers plus one low-ceiling feeder win across veteran and elite driver tiers." \
     --rationale "Selected primary-cycler with ferry-support fallback after reviewing settled meta-matrix.json." \
     --evidence kickoff/meta-matrix.json \
     --out kickoff/role-selection.json
   ```

---

## CP3b — Co-design and pre-screen the candidate concept pool (`frc-conceptual-design`)

Before running a full concept tournament, students and mentors co-design **3–4 competing `frc-design-kernel/concept@1` allocations** for the chosen role:

1. **Anchor each candidate to CP2 knees.** Set drive speed, storage capacity, port cadences, and clearance envelopes from the verified CP2 curves rather than arbitrary guesses.
2. **Pre-screen every candidate with `concept:check`.** Verify official robot limits, volumetric storage capacity, and launcher/turret self-clearance before putting a candidate into the pool.
3. **Write explicit "Bets on / Gives up" narratives.** State plainly what each allocation bets on (for example, low-arch access or multi-piece burst scoring) and what it deliberately gives up (such as turret range or peak hopper capacity).
4. **Approve the candidate pool (`kickoff/candidate-pool.json`).** Each candidate may carry optional `behavior` (path or `{file, sha256}` pin), `allowedBehaviors[]` (array of pinned behavior files), and `baselineControl: true` (for benchmark controls exempt from CP2 behavior-divergence checks). Partial edits via the live workbench (`POST ./__kickoff/cp3b`) preserve existing pins and flags. When `motion-narratives.json` carries Pareto-undominated CP2 capability signatures (`paretoCapabilitySignatures`), `concept:coverage` reports `combinationCoverage` (flagging uncovered signatures in `missingHighValue`) and non-`--exploratory` `kickoff:checkpoint candidates` **refuses (exit `2`)** if any Pareto signature is uncovered by feasible candidates unless justified via `--exclude-combination <sigId>="<reason>"` (or `input.excludedCombinations[]`).

   ```sh
   npm run kickoff:checkpoint -- candidates \
     --role-selection kickoff/role-selection.json \
     --input kickoff/cp3b-candidates.json \
     --actor-kind students \
     --who "Mechanical & Strategy Leads" \
     --rationale "Locked 4 feasible concept allocations spanning low-profile and high-capacity trades." \
     --out kickoff/candidate-pool.json
   ```

When `concept:study` runs on a non-solo study with `--candidate-pool` / `--require-checkpoints` (or when `kickoff/candidate-pool.json` or `kickoff/motion-scope.json` exists alongside the study), it verifies the complete CP1 → CP2 → CP3a → CP3b SHA-256 chain and passes `studyRoles`, `studyContextCheck`, and `strictArchetypes` (`--require-checkpoints` or `checkpoints.strictArchetypes`):
- **Pinned CP3b behaviors:** any mismatch between a study role's behavior SHA-256 and a CP3b candidate's pinned `behavior` or `allowedBehaviors[]` **blocks `CP3b`**.
- **CP2 behavior divergence & unapproved peer ecosystems:** divergences from CP2 bot behaviors (when no CP3b behavior pin is set and `baselineControl` is not `true`) or multi-robot studies where zero peer contexts match approved CP2 archetypes warn in non-strict mode (`results.checkpointWarnings`) and **block** under `--require-checkpoints` / `strictArchetypes`.
- **Optional role overrides:** study roles also accept optional `archetype` and `overrides`, merging CP2 `archetype-approval.json` overrides beneath explicit `role.overrides` (omitting swept pointer keys for sweep variants) and applied via `set_overrides` in evaluation and `--set` during replay packing.

---

## CP4 — Tournament rankings, selection, and handoff to Preliminary Design (`frc-conceptual-design`)

1. **Run `concept:study` and review the full evidence.** Compare candidate rankings, `partnerVersatility`, break-even fragility (`breakEvenInterval`), official limit screens, and packed 3D replays.
   - **Focal-scoped `strictQc` & off-focal foul markers:** Under `--strict-qc` (or `study.strictQc: true`), `qcFailureCount` / `qcPassed` gate on the **focal** robot's `matchQc` failures, focal native rule violations (unless `allowViolations: true`), and `soloAudit` failures. Off-focal robot/human/alliance incidents populate `ecosystemQcWarnings` without failing a focal-scoped run (pass `--strict-qc-all-bots` or set `study.strictQcAllBots: true` to fail on all 6 bots). Every trial, packed replay `manifest.json` entry, study HTML report, showcase card/reel, and replay HUD always renders visible foul badges for both focal and off-focal bots (e.g. `Foul · B1 (focal)` vs. `Foul · R2 (off-focal)`).
   - **Retrieval sweep (`retrievalSweep`):** Concept studies can opt into `retrievalSweep` curves when evaluating pickup robustness across approach geometry and piece placement. Keep sweep curves matched to a single simulation fidelity tier (`kinematic` or `physics3d`).
2. **Record the team's selection with `concept:select`.**

   ```sh
   npm run concept:select -- kickoff/concept-results.json \
     --candidate low-arch-cycler \
     --actor-kind students \
     --who "Full Design Team" \
     --basis "Wins 4 of 5 partner sets with wider drive-speed break-even margin and passes all limit checks." \
     --out kickoff/selection
   ```

3. **Promote to Preliminary Design.** Run `npm run concept:promote -- kickoff/selection/concept-selection.json --release 1.0` to generate the starter `design@1` blockout and immutable SI North Star premises.

---

## Multi-fidelity simulation & curve credibility

Kickoff and Conceptual Design (CP1–CP4) use a **context-of-use two-tier simulation policy** so teams iterate quickly without mistaking a cycle-clock screen for rigid-body proof:

- **Tier-1 `kinematic` (`--mode kinematic`):** `10 Hz` solver with 2D solid-OBB obstacle/robot rejection, 3D piece conservation, and the native `Referee`. Fast enough for wide parameter sweeps and multi-seed alliance matrices, but does not model wheel slip, suspension/ramp pitch, or coupled payload-CG tipping.
- **Tier-2 `physics3d` (`--mode physics3d --workers N --strict-qc`):** Continuous 3D MuJoCo rigid-body physics (`250 Hz`) with articulated intakes, hoppers, ramps, contact dynamics, and native `Referee` parity. Authoritative for dynamic traversal, traction/braking, coupled payload-CG stability, solo baselines, whole-match routine combinations, and consequential replays.

### Tier-assignment matrix (CP1–CP4)

| Stage / Study | Default tier & command | Required confirmation / boundary |
| --- | --- | --- |
| **CP1** rough-cut circuit loops | Tier-0 Zero-Sim (`kickoff:checkpoint catalog --pack-rough-cuts`) | Zero physics claims; geometry/rules extraction and visual obstacle-free closed-loop verification on the 3D field (`?sketch=1`) |
| **CP2** throughput, cadence, & clock curves | Tier-1 `kinematic` (`concept:rehearse study --sweep ... --mode kinematic`) | Valid for cycle-clock bottlenecks (`travel`, `window_wait`, `acquire`, `unload`, `endgame`); labeled `Kinematic · Solid-OBB` |
| **CP2** flat-carpet `drive.topSpeed` | Tier-1 `kinematic` cruise-speed ceiling | Pair with a **Tier-2 `physics3d` spot-check at/above the knee** before traction, braking, or gearing claims (Guardrail 2) |
| **CP2** `hopper capacity` | Tier-1 `kinematic` capacity sweep | Pair with **`concept:check`** volumetric packing/height-route feasibility **plus** a **Tier-2 `physics3d` coupled full-load confirmation** at knee & max capacity whenever routes cross ramps or raised terrain (Guardrail 3) |
| **CP2** ramp/terrain traversal curves & `cp2-combo-*` | Tier-2 `physics3d` natively (`concept:rehearse study --sweep ... --mode physics3d --workers N --strict-qc`) | Paired seeds, Kneedle `S >= 1` curvature, SE-gated `kneeStatus`, `--strict-qc` |
| **CP3a** `meta:discover` alliance matrices | Tier-1 `kinematic` (6-seed paired matrices, `settled` at margin `> 1.96 * SE`) | Anchored to 3D-verified CP2 archetypes; back selected ecosystems with packed Tier-2 `physics3d` consequential replays |
| **CP3b** candidate pool (`candidate-pool.json`) | `concept:check` + CP2 knee anchoring | Carry `kneeStatus` and 3D confirmation spot-checks into candidate premises |
| **CP4** `concept:study` multi-context tournament & break-even sweeps | Tier-1 `kinematic` sweeps; Tier-2 `physics3d --strict-qc` for `solo-scoring`, opportunity studies, ramp/coupled-load sweeps, and packed consequential 6-robot replays | Keep Tier-1 and Tier-2 tables/curves strictly separate; never pool engines |

### Five operational guardrails

1. **UI Engine Pills & Scope Tooltips:** Every rendered curve card and study summary displays an explicit engine badge—**`Kinematic · Solid-OBB`** or **`3D Physics · MuJoCo`**—paired with a scope tooltip stating what that engine models and what requires 3D confirmation.
2. **Flat-carpet `drive.topSpeed` Ceiling:** Tier-1 `kinematic` speed sweeps serve *only* as a cycle-clock cruise-speed ceiling (using derated acceleration/deceleration). Before making traction, braking, or drivetrain-gearing claims, confirm the operating point with a Tier-2 `physics3d` spot-check at or above the knee.
3. **Coupled Full-Load `hopper capacity` Confirmation:** Pair kinematic hopper-capacity sweeps with `concept:check` volumetric packing and height-route feasibility, **plus** a Tier-2 `physics3d` coupled full-load run (full payload mass and raised CG/inertia) at the knee and maximum capacity whenever routes cross ramps or raised terrain.
4. **Noisy-Knee Detection & SE Gating (`kneeStatus`):** Sweeps use paired common random numbers across swept values, Kneedle-style smoothed (`S >= 1`) curvature detection with endpoint exclusion, and SE gating: curves report `kneeStatus: "resolved"` only when the gain clears `±SE`, and `kneeStatus: "flat_within_noise"` when the sweep stays inside the noise band so teams do not overfit noise.
5. **Strict Non-Pooling:** Never mix Tier-1 `kinematic` points and Tier-2 `physics3d` points on the same curve, knee calculation, or ranking table. Compare like-for-like within each tier and use Tier-2 `physics3d` to confirm dynamic cliffs and consequential matches.

---

## Actor authority and `--exploratory` dry runs

Every checkpoint receipt records an `actor` object and a `status`:

- **Approved (`status: "approved"`):** `actor.kind` is `"students"` or `"mentor"`, and `--who` names the real people or subteam who reviewed and approved the decision. Empty values and agent placeholders are rejected.
- **Exploratory (`status: "exploratory"`):** Passing `--exploratory` (or `actor.kind: "agent-exploratory"`) marks the checkpoint as an unapproved dry run and stamps `checkpointStatus: "exploratory"` onto downstream `meta:discover` and `concept:study` results.

**Guardrail:** Agents must never pass `--exploratory` on their own—only when the user explicitly asks for an exploratory dry run. At CP4, **`concept:select` hard-refuses (exit code `2`, with no `--exploratory` bypass)** if `results.checkpointStatus === "exploratory"` or if any referenced or discovered upstream checkpoint under `kickoff/` is exploratory, provisional, `agent-exploratory`, or SHA-256 stale.

---

## SHA-256 chain verification and surgical delta reruns

Each checkpoint pins its upstream artifact(s) by relative path and SHA-256 digest:

```text
motions-catalog.json → motion-scope.json (CP1)
  → motion-narratives.json → archetype-approval.json (CP2)
    → role-selection.json (CP3a)
      → candidate-pool.json (CP3b)
        → concept-results.json → concept-selection.json (CP4)
```

Whenever a team revises an upstream decision (for example, tweaking an archetype parameter at CP2 or re-scoping a motion at CP1), run:

```sh
npm run kickoff:checkpoint -- status --dir kickoff --diff
```

`status --diff` verifies every SHA-256 link across CP1 → CP4 and reports `changedCheckpoints`, `staleCheckpoints`, `deltaActions`, and a plain-English `diffNarrative`. CP3a also checks every SHA-256 `{file, sha256}` entry in `role-selection.json`'s `evidence[]` array (such as `meta-matrix.json`) in both `validateCheckpointChain` and `loadKickoffCheckpoints`, marking `CP3a` stale if the matrix changes after role sign-off. Teams can then perform a **surgical delta rerun**—re-running and re-confirming only the stale downstream steps instead of restarting Kickoff from scratch.

---

## Progressive living showcase (`concept:showcase --kickoff-dir`)

You do not have to wait until CP4 to show students a clean visual dashboard. Run `concept:showcase` with `--kickoff-dir kickoff` (and `--replays docs/concept/replays` once `--pack-rough-cuts` has generated CP1 circuit loops) right after CP1 and re-run it after each checkpoint:

```sh
npm run concept:showcase -- --kickoff-dir kickoff --replays docs/concept/replays --out docs/concept
```

As checkpoints accumulate, `docs/concept/index.html` grows progressively:
- **Top 4-checkpoint progress stepper:** displays live badges (`APPROVED · <who>`, `EXPLORATORY`, `STALE — NEEDS RE-CONFIRM`, or `NEXT UP`) and short SHA-256 hashes computed directly on read.
- **CP1 (`#cp1-motions`):** analyzed, deferred, and excluded closed-loop circuit cards with rule citations, points/RP, supply caps, ceiling clearances, round-trip geometry, student rationale, and `?sketch=1` links to the repeating 3D rough-cut circuit loops once `--pack-rough-cuts` runs.
- **CP2 (`#cp2-archetypes`):** inline SVG sensitivity curves with explicit engine pills (`Kinematic · Solid-OBB` or `3D Physics · MuJoCo`) and scope tooltips, `±SE` bands, dashed `kneeValue` markers with SE-gated `kneeStatus` (`resolved` vs. `flat_within_noise`), marginal-gain and dominant-bottleneck callouts, verified diminishing-returns bullets, and 4–6 Archetype Cards with `studentTweaks` badges and `?run=<replayRunId>` 3D replay links.
- **CP3 (`#cp3-role-candidates`):** full-width single-column `meta:discover` leaderboard cards (`Alliance`, `W-L-T`, `Mean (±SE)`, `Nash%`, `Best Counter`, `Bottlenecks`, `SETTLED`/`UNSETTLED` pills, `Class`) with embedded `cp3a-*` confirmation replay rows (`3D Physics · MuJoCo` / `Kinematic · Solid-OBB` pill, single-seed score clearly separated from Tier-1 `Mean ±SE`, and `▶ Watch 3D Match` modal link), chosen match role, fallback role, pattern narrative, and Candidate Concept Pool cards showing **Bets on / Gives up** and `concept:check` status badges.
- **CP4:** full concept tournament rankings, partner versatility, break-even fragility, solo expectation audit, and selected concept handoff.

---

## Live Interactive Workbench (`showcase:serve`) vs. Static GitHub Pages

The same `docs/concept/index.html` works in both modes—interactive locally during team reviews, and strictly static when published:

| Mode | Command / host | `/__kickoff/*` API | Edit controls |
| --- | --- | --- | --- |
| **Live local workbench** | `npm run showcase:serve -- --dir docs/concept` | Enabled when `kickoff/` is auto-discovered or passed via `--kickoff-dir DIR` | Visible (`LIVE WORKBENCH` bar + CP1–CP3b editors + CP2 scrubber) |
| **Classroom read-only** | `npm run showcase:serve -- --dir docs/concept --read-only` | Disabled (`404` on all `/__kickoff/*` routes) | Hidden |
| **Static GitHub Pages** | Published `docs/concept/index.html` | None | Zero visible edit chrome, zero console errors |

### What students can edit live in the browser

`showcase:serve` auto-discovers a sibling or ancestor `kickoff/` folder (up to 3 levels up, or use `--kickoff-dir DIR` explicitly) and unlocks progressive-enhancement controls directly on `docs/concept/index.html`:

- **CP1 (`#cp1-motions`):** inline `Analyze / Defer / Exclude` disposition toggles, editable reason text, optional `param=val` tweak chips, and section rationale saved via `POST ./__kickoff/cp1`.
- **CP2 (`#cp2-archetypes`):** interactive SVG sensitivity curve scrubbing (live preview dot, interpolated score, and *below knee / at knee / past knee* feedback) plus an archetype **Tweak Parameters** drawer with one-click **Snap to Knee** chips (`value`/`thresholdValue` citations with trailing `/value`, `/min`, `/max` stripped and headline-alias matching), `driverTier` (`erratic | rookie | veteran | elite`, default `veteran`) / `roleSummary` / `headline` edits, and automatic `studentTweaks` + materialized `concept@1` `overrides` saved via `POST ./__kickoff/cp2` identically to CLI `--tweak`.
- **CP3a (`#cp3-role-candidates`):** match role selection and re-confirmation drawer (`role`, `title`, `fallbackRole`, `patternNarrative`, `rationale`) saved via `POST ./__kickoff/cp3a`.
- **CP3b (`#cp3-role-candidates`):** candidate tradeoff (`Bets on` / `Gives up`) editor and numeric `concept@1` allocation tweaks for editable files under `kickoff/concepts/` (never `seeded-cast/`), with an optional **Re-run `concept:check` on save** toggle saved via `POST ./__kickoff/cp3b`. When that box is unchecked and a parameter changes, the stale `checkReceipt` is cleared so the card honestly shows `UNCHECKED` instead of a stale `PASS`.

### Receipts, in-place refresh, and surgical delta banner

Every save uses the exact same validation and SHA-256 chaining as the CLI—requiring a real `students` or `mentor` reviewer name, enforcing same-origin CSRF checks and project-root path confinement, and refusing machine paths in responses or HTML:

1. Writes the updated `kickoff/*.json` receipt on disk.
2. Refreshes the `<!--agent-frc:cp-stepper-->` and `<!--agent-frc:cp-sections-->` blocks inside `docs/concept/index.html` in place while preserving Section 4.
3. Surfaces a collapsible **Surgical Delta Banner** whenever downstream checkpoints go stale, showing the stale pills, `diffNarrative`, `deltaActions`, and a one-click **"Copy Rerun Prompt for Agent"** button.

After browser edits, the agent runs `npm run kickoff:checkpoint -- status --dir kickoff --diff` to rerun only the stale downstream deltas.

### Static publication stays read-only

All workbench controls carry the HTML `hidden` attribute by default, and generated HTML contains zero `href` or `src` references to `__kickoff/*`. On `file:` URLs, static GitHub Pages, or `--read-only` servers, the bootstrap probe stays inert with zero visible edit chrome and zero console errors.
