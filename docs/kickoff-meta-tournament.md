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
  --pack-top-replays kickoff/tournament-replay \
  --text
```

Passing `--archetypes` or `--require-checkpoints` (or running when `kickoff/motion-scope.json` / `kickoff/archetype-approval.json` already exist alongside the scenario) verifies an approved, non-stale CP1 → CP2 chain before simulating; `--exploratory` is reserved for explicit user-requested dry runs and stamps `checkpointStatus: "exploratory"`. Refresh the progressive living storyboard after each checkpoint with `npm run concept:showcase -- --kickoff-dir kickoff --out docs/concept`.

`meta:discover` prints the planned match count up front, runs matches in parallel (`--workers N`, default `min(cpu_count, 8)`), streams per-match progress to stderr, checks the probe-batch projection against `--budget-seconds` (override with `--allow-long`), and writes LF-only JSON and Markdown files so SHA-256 ecosystem pins stay stable across operating systems.

### Running a Kickoff Day Student-Pod Alliance Tournament

To keep students actively engaged on Kickoff Day, split the group into **pods of 3 students**. Each pod copies a starter file into `kickoff/alliances/pod-<name>.json`, sets `"authors"`, customizes its 3 robot slots (referencing shared or pod-authored `bots/`, `behaviors/`, `custom_behaviors/`, and `drivers/`), and commits its file to the repo. Running `npm run meta:discover -- --alliances-dir kickoff/alliances --text --pack-top-replays ...` automatically enters every alliance in the folder into the round-robin tournament and packs the featured championship 3D replay for the room to watch. See [examples/concept-alliances/](../examples/concept-alliances/pod-alpha-cyclers.json).

## 4. Export balanced ecosystems and mirror slots for Conceptual Design

Passing `--export-ecosystems kickoff/ecosystems` writes three talent-balanced `agent-frc/concept-ecosystem@1` casts (`emergent-champion-mirror.json`, `emergent-best-counter.json`, `quals-rookie-pressure.json`) so your candidate `B1` is judged inside the emergent alliance structure rather than against five weak clones. During single-bot sweeps in `concept-rehearsal.mjs`, you can also pass `--blue-alliance`, `--red-alliance`, or `--mirror-slot B1=R1` to keep opponent talent matched as `B1` improves.
