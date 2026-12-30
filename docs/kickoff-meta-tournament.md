# Kickoff blank-page breaker, empirical meta matrix, and student-pod tournament

Starting a new season from a blank page creates two traps: either students argue over whiteboard scores that violate piece supply and clock physics, or they freeze five slow "vanilla" peers and optimize one robot against an lopsided roster.

Use this three-command Kickoff pipeline inside the [4-Checkpoint student-in-the-loop Kickoff workflow](kickoff-checkpoints.md) (CP1 → CP2 → CP3a) to move from brand-new rules to emergent roles and balanced Conceptual Design casts:

## 1. Validate whiteboard box-scores with zero bots (`proposal:check`)

Before modeling a single robot, write each student alliance proposal as an `agent-frc/kickoff-proposal@1` JSON (or raw `game_model` `MatchLog` JSON) and validate it against the native season rules, finite piece supply, and clock/travel-time conservation:

```sh
npm run proposal:check -- --season <season-or-snapshot> --proposal kickoff/proposals/my-proposal.json --text
```

`proposal:check` scores official match points, ranking points, and rule thresholds via `game_model.score`, and flags `supply-exceeded` (non-recycled counts above finite stock) or `clock-exceeded` / `clock-tight` (cycles exceeding available robot-seconds). Set `feasibilityAssumptions.piecesPerTrip` (alias `capacity`, default `1`) when robots carry multiple pieces per trip so round-trip travel time is divided across the batch, or supply per-achievement `cycleOverrides: {"<achievement>": {"cycleS": ..., "piecesPerTrip": ...}}`. In `matchLog`, include `"events": ["event.<kind>"]` when ranking-point thresholds depend on event kind (otherwise ranking points are reported as undecided alongside the incomplete rule notes), and supply `"copy": N` on each `happened` row for per-location capped achievements. See [balanced-box-score.json](../examples/kickoff-proposals/balanced-box-score.json).

## 2. Seed calibrated reference bots, behaviors, and starter alliances (`kickoff:seed-cast`)

Generate a legal, season-neutral starter cast directly from `game_model.answers` (`limits`, `supply`, and `clock`):

```sh
npm run kickoff:seed-cast -- --season <season-or-snapshot> --out-dir kickoff/seeded-cast
```

This creates:
- `bots/kit-workhorse.json` and `bots/median-cycler.json` (`frc-design-kernel/concept@1`, sized within the season's mass, height, and piece limits).
- `behaviors/*.json` (independent cycler, split-lane cyclers, ferry feeder, corridor warden, pin defender, source denier).
- `alliances/*.json` (`agent-frc/concept-alliance@1` baseline compositions ready for head-to-head play).

## 3. Run the empirical meta matrix & Kickoff student-pod tournament (`meta:discover`)

`meta:discover` reads **every `agent-frc/concept-alliance@1` JSON file in a folder** (`--alliances-dir`), plays a symmetrized $K \times K$ round-robin matrix (both Blue and Red sides so field asymmetry cancels) across optional environment pressures (`--pressures driver=rookie,veteran,elite` or `speed=3.5,4.4,5.2`), and reports:
- **Win-Loss-Tie, mean margin, and per-cell `±SE` (`settled` / `unsettled`)** — reports `cellSeMatrix` across seeds plus `meanSe` and `headToHeadSe` on leaderboard rows. A leader is marked `settled: true` only when `seeds >= 2` and the deciding margin exceeds `1.96 * SE`; sub-noise edges are flagged `unsettled-leader` / `unsettled` so teams know when to add seeds.
- **Clone-resistant Nash equilibrium meta weight (`Nash%`) & max regret** — so submitting three nearly identical cycler alliances cannot skew ratings against a genuine counter-pick.
- **Best Counter & `TimeBuckets` bottleneck shifts** explaining *why* a specialized role emerged or faded under each driver/speed pressure.

```sh
npm run meta:discover -- \
  --scenario kickoff/scenario.json \
  --alliances-dir kickoff/seeded-cast/alliances \
  --archetypes kickoff/archetype-approval.json \
  --pressures driver=rookie,veteran,elite \
  --workers 6 \
  --budget-seconds 300 \
  --max-matches 2000 \
  --export-ecosystems kickoff/ecosystems \
  --pack-replays docs/concept/replays \
  --text
```

Passing `--archetypes` or `--require-checkpoints` (or running when `kickoff/motion-scope.json` / `kickoff/archetype-approval.json` already exist alongside the scenario) verifies an approved, non-stale CP1 → CP2 chain and automatically forwards `archetype-approval.json` into `meta_discover.py`; `--exploratory` is reserved for explicit user-requested dry runs and stamps `checkpointStatus: "exploratory"`.

### Unified CP3a confirmation replays (`--pack-replays`)

Passing `--pack-replays docs/concept/replays` (alias of `--pack-top-replays`) packs one featured champion-vs-counter confirmation replay per pressure slice into the unified replay viewer using `cp3a-*` run IDs (`cp3a-<champ>-vs-<counter>` for a single default pressure, or `cp3a-<pressure>-<champ>-vs-<counter>` across pressure sweeps) and stamps `phase: "cp3a"`:

- **Default replay mode:** `--replay-mode` defaults to `physics3d` when MuJoCo is installed (otherwise `kinematic`). Pass `--replay-mode physics3d` or `--replay-mode kinematic` explicitly to override.
- **Report binding:** Each pressure slice writes `featuredReplays[]` (`runId`, `kind`, `pressure`, `mode`, `seed`, `blueAllianceId`, `redAllianceId`, `title`, `score`) so the CP3a leaderboard card renders the matching confirmation replay row and `▶ Watch 3D Match` link distinctly from Tier-1 `Mean (±SE)`.
- **Manifest preservation & pruning:** Existing `manifest.json` `seasonLabel` and non-`cp3a-*` runs (such as `cp1-*` rough-cuts, `solo-*` baselines, and CP4 match runs) are preserved, while stale `cp3a-*` entries and orphaned trace/native files are pruned. `cp3a-*` runs are filtered out of CP4's saved consequential matches reel.
- **Evidence staleness:** `role-selection.json` `evidence[]` SHA-256 entries (such as `meta-matrix.json`) are checked on read in both `validateCheckpointChain` and `loadKickoffCheckpoints`; mutating `meta-matrix.json` after role sign-off marks `CP3a` stale.

Refresh the progressive living storyboard after each checkpoint with `npm run concept:showcase -- --kickoff-dir kickoff --replays docs/concept/replays --out docs/concept`.

### CP2 Archetype binding, overrides, and `archetypeCoverage`

When `archetype-approval.json` is supplied or auto-discovered, `meta:discover` propagates approved CP2 edits directly into the tournament matches:

- **Slot matching & overrides:** Each non-baseline alliance slot matches an approved CP2 archetype by explicit `"archetype"` / `"archetypeId"` or `(bot, behavior)` SHA-256/path. Matched slots populate `bot` and `behavior` if omitted, merge materialized CP2 `overrides` underneath any slot `overrides` and CLI `--set` / pressure sweeps, and apply the normalized CP2 `driverTier` (`erratic | rookie | veteran | elite`, aliasing `novice` / `standard` / `experienced`) when `driverTier=` was tweaked or no slot `driver` is set.
- **Intentional controls:** Benchmark control alliances or individual slots declare `"baselineControl": true` so they stay exempt from CP2 matching.
- **Coverage & strict gate:** The `agent-frc/meta-discovery-report@1` JSON records `archetypeCoverage` (`approvedArchetypeSlots`, `baselineControlSlots`, `unmatchedSlots`, `appliedOverrides`). Non-empty `unmatchedSlots` or zero approved archetype slots warn in non-strict mode and fail under `--require-checkpoints` (when not `--exploratory`).

`meta:discover` prints the planned match count up front, runs matches in parallel (`--workers N`, default `min(cpu_count, 8)`), streams per-match progress to stderr, checks the probe-batch projection against `--budget-seconds` (override with `--allow-long`), and writes LF-only JSON and Markdown files so SHA-256 ecosystem pins stay stable across operating systems.

### Running a Kickoff Day Student-Pod Alliance Tournament

To keep students actively engaged on Kickoff Day, split the group into **pods of 3 students**. Each pod copies a starter file into `kickoff/alliances/pod-<name>.json`, sets `"authors"`, customizes its 3 robot slots (referencing shared or pod-authored `bots/`, `behaviors/`, `custom_behaviors/`, and `drivers/`), and commits its file to the repo. Running `npm run meta:discover -- --alliances-dir kickoff/alliances --text --pack-replays docs/concept/replays` automatically enters every alliance in the folder into the round-robin tournament and packs one featured champion-vs-counter confirmation replay per pressure slice into the unified viewer (`cp3a-*`). See [examples/concept-alliances/](../examples/concept-alliances/pod-alpha-cyclers.json).

## 4. Export balanced ecosystems and mirror slots for Conceptual Design

Passing `--export-ecosystems kickoff/ecosystems` writes three talent-balanced `agent-frc/concept-ecosystem@1` casts (`emergent-champion-mirror.json`, `emergent-best-counter.json`, `quals-rookie-pressure.json`) so your candidate `B1` is judged inside the emergent alliance structure rather than against five weak clones. Each exported slot preserves `archetypeId` (or `baselineControl: true`), materialized `overrides` (when non-empty), and resolved `driver` (`quals-rookie-pressure.json` still overrides drivers to rookie/erratic while retaining `overrides`). During single-bot sweeps in `concept-rehearsal.mjs`, you can also pass `--blue-alliance`, `--red-alliance`, or `--mirror-slot B1=R1` to keep opponent talent matched as `B1` improves.
