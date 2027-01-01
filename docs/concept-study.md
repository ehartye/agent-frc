# Rank concept bots in a concept study

A concept study puts several hand-authored [concept bots](concept-bots.md) into one alliance study as roles. `concept:study` plays every candidate in the same published match contexts, together with variants that each change one assumed number. It ranks the candidates by mean paid match-point margin beside their cost signals and a Pareto flag. It warns when a swept assumption would change the leader, and it reports where each candidate stops being competitive. The student then selects a concept with `concept:select` and records why. That command writes the selection and the one-sided premise records that preliminary design's layout check reads.

The ranking is a recommendation from the modelled field. It is not a decision. The tools never select a concept, never promote one and never combine the measures into one score. The student selects, and the selection keeps the student's reason.

Study → rank → select → hand off:

1. Write the study: candidates, contexts and sweeps.
2. `concept:study` plays and ranks them and writes the results file and page.
3. The student reads the ranking, fragility and ranges, then runs `concept:select` with a basis.
4. `frc-preliminary-design` starts from the selection and lists its premises.

The plugin ships an invented [front-intake placer](../examples/concept-bots/front-intake-placer.json), [turret shooter](../examples/concept-bots/turret-shooter.json) and [fixed shooter](../examples/concept-bots/fixed-shooter.json) for learning the concept format.

## Study candidates for a native role

Start from the [student-in-the-loop Kickoff checkpoints](kickoff-checkpoints.md) (CP1 → CP2 → CP3a → CP3b) and the team's pinned [native role evidence](season-meta-lab.md#carry-native-strategy-evidence-into-conceptual-design). Before running a non-solo concept tournament, co-design and `concept:check`-screen 3–4 competing `concept@1` allocations anchored to CP2 curve knees with explicit **Bets on / Gives up** narratives and record CP3b approval in `kickoff/candidate-pool.json`. Keep the decision and any capability target in the narrative. The tool verifies the selected observation and uses the same native game, event context, reading and phase window. For a role without a compatible station, follow its comparison trace and use the task the team accepted in the narrative and capability record.

In an `agent-frc/concept-study@2` study, give the study `id`, `side` (`blue` or `red`), `mode` (`kinematic` or `physics3d`, default `kinematic`), optional `seconds`, `seeds` (default `[1]`), and optional `kernelRevision`. Give each candidate in `roles` an `id`, `basis`, `concept` pin as `{file, sha256}`, optional `behavior` pin as `{file, sha256}`, and optional `archetype` (CP2 archetype ID) and `overrides` (dot-path map; merges CP2 `archetype-approval.json` overrides beneath explicit `role.overrides`, omitting swept pointer keys for sweep variants, and applied via `set_overrides` in evaluation and `--set` in replay packing). Use `contexts` to name `concept-rehearsal` scenarios as `{id, scenario, slot, basis}` with optional `ecosystem: {file, sha256}` (such as casts exported by `meta:discover --export-ecosystems`, preserving `archetypeId`, `baselineControl`, `overrides`, and resolved `driver`) and `mirrorSlot` (for example `"B1=R1"`). Concept, behavior, ecosystem, and scenario paths resolve from the study file. Starts, stock, and peer behavior stay fixed within a context. Refer to the kernel game directly through the scenarios.

Candidate dimensions, drive and compatible ports determine which actions execute. Compare floor or staffed acquisition, capacity by piece type, transfer timing, placement at an exact native support and releases through a finite opening. A moving ranged release uses the candidate's speed cap and adds measured chassis velocity. For uncertain actions, supply the same named draws and a physical miss for the paired candidates. Use the custody and port trace alongside the kernel's paid score. Missing required physical evidence keeps the affected case and selection open. The rehearsal serializes port actions and records the authored concurrency premise.

Give each role optional `claims` and `limitEvidence` references as `{path, sha256}` relative to the project root. Use the [same native Claim and coverage files as concept:check](concept-bots.md#screen-a-concept-against-native-robot-limits). The runner evaluates each base candidate against the accepted rules basis and records `officialLimits` in its JSON and HTML. Review native findings and evidence coverage alongside the performance ranking. The team names its chosen candidate and reason, and the selection carries that candidate's full screen, including any failed or open findings. State a project mass range before selecting. If a single applicable inspection accounting scope provides the 75–95% assumed budget, the project can adopt that range with its source identified.

Give `samples` with unique `id` values and common named `draws` in `[0, 1)`. A non-certain output needs the commanded launch's `uncertainty.draw` and physical `missVelocityMPerS`. The candidate's success fraction decides which physical velocity it produces for the draw. The referee adjudicates every event and pays the full-match alliance score, including later assessment of releases commanded inside the role window. The study holds the ranking open when a trial has unresolved match-point evidence. Unsupported sweep axes stay visible as open. Use `conceptSweeps: {defaults: false, axes: {...}}` to run a few deciding variations.

Run both commands from the project root. An explicit prepared runtime outside the default directory uses `--game-runtime DIRECTORY` on both commands.

```sh
node "<plugin-root>/scripts/concept-tournament.mjs" kickoff/concept-study.json --out kickoff/concept-results.json
node "<plugin-root>/scripts/concept-select.mjs" kickoff/concept-results.json --candidate ID --basis "The team's reason" --out kickoff/selection
```

Take the selection and its observed scope into preliminary design. The selector verifies the saved Strategy evidence and the current native basis of every match context before issuing premises. Restore missing evidence, or rerun and accept the updated comparison when the basis has changed. A measured input outside its accepted premise reopens the concept. Rate observations from this rehearsal remain provisional until the receiving trials check them.

## Sweep the assumptions

A variant changes one quantity of one candidate. Every other quantity stays at its base value. A variant is played as its own role, with ID `<role>@<pointer>=<value>` and the same declared tasks and initial conditions as its base. Its concept ID is `<concept id>.<path>.<value>`, for example `turret-shooter.drive.topSpeedInS.90`. The base value of each sweep is played by the base role itself.

These quantities can be swept. Each is a JSON Pointer to a quantity's `value`. Ranges such as `{min, max}` are never swept.

| Pointer | Quantity |
| --- | --- |
| `/drive/topSpeed/value`, `/drive/accel/value`, `/drive/rotation/value` | Drive speed, acceleration and rotation |
| `/drive/strafeSpeed/value` | Lateral strafe speed (when `drive.strafeSpeed` is authored on `mecanum` or `other`) |
| `/inputs/<i>/secondsPerPiece/value` | An input's time per piece |
| `/storage/capacity/<type>/value` | The capacity for one piece type |
| `/storage/transferTime/value` | The transfer time |
| `/outputs/<i>/secondsPerPiece/value` | An output's time per piece |
| `/outputs/<i>/successFraction/value` | An output's success fraction |
| `/outputs/<i>/place/liftRate/value` | A placement output's vertical lift rate |
| `/outputs/<i>/ranged/firesWhileMoving/successFraction/value` | The success fraction while moving, when the output fires while moving |
| `/endgame/climbTime/value` | Endgame climb or latch duration, when `endgame.enabled` is `true` |

For interactive what-if sweeps during student design discussions, run `node "<plugin-root>/scripts/concept-rehearsal.mjs" study --scenario <file> --sweep <bot>:<dot.path>=v1,v2,...` with optional `--set` and `--swap-bot` overrides to test ideas in memory and inspect each robot's `bottleneckHint` before editing the checked-in concept JSON.

**Default sweeps.** With `defaults: true`, the default, every sweepable quantity labelled `assumed` is swept over its base value × 0.5, 0.75, 1, 1.25 and 1.5. Each value is clipped to the quantity's [validity range](concept-bots.md#validity-ranges). Capacities are rounded to whole pieces, and duplicate values are removed, so a capacity of 1 sweeps only 1 and 2. A success fraction of 0.8 sweeps 0.4, 0.6, 0.8 and 1. Values are rounded to 12 significant digits. Quantities labelled `required` or `observed` are not swept by default. With `defaults: false`, only explicit axes are swept.

**Explicit axes.** `axes` maps a role ID to a list of `{pointer, values}`. Use explicit axes to compare the assumptions that matter:

```json
"conceptSweeps": {
  "defaults": false,
  "axes": {"turret-shooter": [
    {"pointer": "/drive/accel/value", "values": [125, 250, 375]},
    {"pointer": "/inputs/0/secondsPerPiece/value", "values": [0.375, 0.5, 0.625]}
  ]}
}
```

An explicit axis replaces the default sweep for its pointer. It takes 2 to 9 distinct values, and they must include the base value. It may sweep a quantity of any label. Its values are not clipped or rounded. Each variant is validated again as a concept bot. A variant the validator rejects, such as a success fraction of 1.2 or a capacity of 2.5, is listed with its error and is not played.

A flat sweep is a finding. A short route may exercise acceleration and rotation without reaching top speed. Hold other quantities fixed and examine the recorded motion before deciding which assumption to test next.

## Run the study

From the team project, run the installed plugin's script. In the plugin checkout, `npm run concept:study --` runs the same script.

```sh
node "<plugin-root>/scripts/concept-tournament.mjs" study.json --out results.json [--html page.html] [--candidate-pool FILE] [--role-selection FILE] [--require-checkpoints] [--exploratory] [--pack-replays DIR] [--replay-mode kinematic|physics3d] [--run-id-prefix TEXT] [--isolate-solo] [--solo-expectation-out FILE] [--solo-foundation FILE]... [--require-solo-foundation] [--strict-qc] [--strict-qc-all-bots] [--no-hydrate-field] [--workers N] [--budget-seconds N] [--allow-long] [--max-matches N] [--full]
```

For non-solo studies, passing `--candidate-pool`, `--require-checkpoints`, or running alongside `kickoff/motion-scope.json` / `kickoff/candidate-pool.json` verifies the full CP1 → CP2 → CP3a → CP3b SHA-256 chain and candidate concept digests before playing matches (exiting `1` if missing, stale, or exploratory unless `--exploratory` is passed for an explicit dry run). `concept:study` passes `studyRoles`, `studyContextCheck`, and `strictArchetypes` (`--require-checkpoints` or `checkpoints.strictArchetypes`):
- **CP3b behavior pinning:** `candidate-pool.json` candidates support optional `behavior`, `allowedBehaviors[]`, and `baselineControl: true` pins; a role behavior SHA-256 mismatch against pinned `behavior`/`allowedBehaviors[]` **blocks `CP3b`**.
- **CP2 behavior & peer-ecosystem checks:** divergences from CP2 bot behaviors (when unpinned in CP3b and not `baselineControl: true`) or multi-robot studies where zero peer contexts match approved CP2 archetypes warn in non-strict mode (`results.checkpointWarnings`) and **block** under `--require-checkpoints` / `strictArchetypes`.
Use `npm run concept:showcase -- --kickoff-dir kickoff --out docs/concept` to build and update the progressive living showcase from CP1 through CP4 (even before replays exist at CP1).

Official robot limits are screened before matches begin so invalid limit or claim inputs fail fast. Solo studies (`study.solo: true`, `--run-id-prefix solo-`, or `--isolate-solo`) automatically aggregate `soloAudit` records (preferring packed 3D `entry.soloAudit` from `manifest.json` when `--pack-replays` runs) into `results.soloExpectation` (and optional `--solo-expectation-out FILE`), and fail `--strict-qc` (or `study.strictQc: true`) with exit code `1` when `allPassed` is `false`. By default, `strictQc` is **focal-scoped**: `qcFailureCount` and `qcPassed` gate on the focal robot's `matchQc` failures, the focal robot's native rule violations (unless `allowViolations: true`), and `soloAudit` failures, while off-focal incidents are recorded under `ecosystemQcWarnings` (pass `--strict-qc-all-bots` or set `study.strictQcAllBots: true` to fail on all 6 bots). Every trial, packed replay `manifest.json` entry, study results HTML report, showcase card/reel, and replay HUD emits visible foul badges for **both** focal and off-focal bots (e.g. `Foul · B1 (focal)` vs. `Foul · R2 (off-focal)`). Multi-robot alliance studies can gate on prior solo results via repeatable `--solo-foundation FILE` and `--require-solo-foundation` (or `"soloFoundation": ["../results/solo-scoring.json"]` and `"requireSoloFoundation": true` in `STUDY.json`): each referenced `agent-frc/concept-results@1` or `agent-frc/solo-expectation@1` file is checked directly by candidate ID and pass/fail verdict, recording `results.soloFoundation` (`verified`, `required`, `sources`, `coveredCandidates`, `missingCandidates`, `failedCandidates`) and exiting `1` when required (or under `--strict-qc` with sources) and any base candidate is missing or failed. `concept:showcase` automatically synthesizes `#solo-expectation-audit` from `manifest.json` `soloAudit` entries plus `--solo-study` / `--opportunity-study` results (with `--solo-expectation FILE` retained as an optional override) and displays `Solo foundation PASS` / `FAIL` / `MISSING` pills on `#candidates` cards. When `--pack-replays DIR` (or `concept_rehearsal.py --pack-viewer DIR`) is given on a season with `field/cad.json`, the runner upserts/merges runs by `run.id` into an existing `manifest.json` (preserving prior study runs whose `.trace.json.gz` or `.trace.json` files exist on disk unless `--clean-replays` is passed), records `hopperBoundsM` on each robot spec for open-top 5-panel hopper rendering, records `"fieldCadSha256"` in `manifest.json`, and automatically hydrates `~/.cache/frc-design-kernel/field-cache/<cadSha256>/viewer-field.glb` unless `--no-hydrate-field` or `FRC_SKIP_FIELD_HYDRATE=1` is set; `concept:showcase` automatically stages a deterministic gzipped `<siteRoot>/field-cache/<cadSha256>/viewer-field.glb.gz` (opt out with `--no-stage-field-glb`) and stamps `"fieldGlb": "../../field-cache/<cadSha256>/viewer-field.glb.gz"` in `manifest.json` so static GitHub Pages and local servers render official 3D field CAD with zero 404s, falling back to `/__field-cache/` when served via `showcase:serve` and silently to 2.5D extrusions when unavailable. `concept:showcase` also surfaces each candidate's Hopper / Storage capacity (`storage.capacity`) on both alliance candidate cards and solo baseline cards. Studies always execute fresh from current inputs with no partial-trial resume cache.

The runner plays independent `(context, candidate, seed)` matches in parallel (up to `--workers N`, defaulting to up to 8 local CPU workers). It times the first probe wave to project total wall time and stops before play exceeds 5 minutes unless `--allow-long` is passed; when `--allow-long` is passed, the worker process timeout scales with the planned match count and mode instead of cutting off at 5 minutes. A study may also declare optional `rateLimits: {firePerS, intakePerS, basis}` to cap every robot's firing/intake ceiling across all contexts without editing individual concept bots; `native.rateLimitsInEffect` and `native.rateLimitedCandidates` record the active ceiling and any capped candidates on the results file and HTML page. A trial is complete when its paid match points are complete; judge-only undecided observations and non-match-point notes (such as ranking points when event kinds are omitted) are grouped under `native.openRefereeTests` and `native.incompleteScoreNotes` beside the ranking. Record open and failed findings when choosing what to check in preliminary design.

| Exit | Meaning |
| --- | --- |
| 0 | The results file was written, and the page when `--html` was given |
| 1 | Strict QC failed (including a failed `soloExpectation` audit) or the `--solo-foundation` / `--require-solo-foundation` gate rejected missing or failed candidates |
| 2 | Invalid input: a missing or stale pin, a study with fewer than 1 or more than 8 base roles, an invalid explicit axis or a usage error |
| 3 | The run budget stopped it: too many planned matches, or a projection over 5 minutes without `--allow-long` |

The results file, `agent-frc/concept-results@1`, holds:
- the study and concept pins plus the accepted native role evidence;
- the contexts and the planned match count;
- the ranking with each candidate's mass range and limit screen, fragility, competitive ranges and axes (each with its `betterDirection`), variants and the variants not played;
- the scope statement;
- the embedded `alliance-comparison@1` result. By default, `detail: "summary"`, each cell keeps its margin, scores, regret, baseline changes and its paired trials. `--full` keeps the native snapshots and referee replies.

## Read the ranking

Margin is paid alliance points minus opponent points. A variant produces a physical outcome for each declared common sample before the kernel adjudicates the match.

The ranking covers the base candidates only. It orders them by mean margin across the contexts, then by worst margin, then by ID. `leaderDecidedBy` says which of the three put the leader first. Each row also gives the margin in every context and the maximum regret: the largest gap to the best base candidate in the same context.

Each candidate carries ten cost signals, read from its document:

| Signal | Meaning |
| --- | --- |
| `driveType` | Authored `drive.type` (defaults to `"swerve"`; displayed in the results page `Drive` column to highlight `differential`/`tank`, `mecanum`, or `other` alongside `swerve`) |
| `massLbMax` | The upper end of its mass range, including the 75–95% default |
| `inputPorts`, `outputPorts` | How many ports of each kind (a two-face output port still counts as `1` output port) |
| `multiFaceOutput` | Whether any output port declares two distinct faces (`outputs[].faces`) |
| `ranged` | Whether any output is ranged |
| `turret`, `adjustableElevation`, `firesWhileMoving` | Whether any ranged output has a turret, an elevation range or fires while moving |
| `assumedShare` | The share of its labelled numbers that are labelled `assumed` |

The feature count is input ports + output ports + turret + adjustable elevation + fires while moving. A candidate is **Pareto** when no other candidate has an equal or higher mean margin with an equal or lower `massLbMax` and feature count, and is strictly better in one of them. A candidate without a mass range is not compared and shows no Pareto flag. A heavier candidate with more features and the same mean margin is therefore not Pareto.

The scope statement says what the result covers: the prescribed field behaviour and scoring criteria for the supplied contexts. No opponent probability is inferred, and "Expected points use declared success fractions; no physical reliability is inferred."

## Fragility

The ranking is **fragile** when one variant of a quantity labelled `assumed`, standing in for its base candidate, would by mean margin put a different candidate first. That covers a leader's assumption swept down and another candidate's assumption swept up. The results list each such variant with the candidate it would put first. The page then shows the leader as fragile and names the assumptions it depends on. Measure those first.

## Competitive range and break-even

For each candidate and each swept quantity:
- the **runner-up** is the best other base candidate by mean margin;
- the candidate is **competitive** at a value when its mean margin there is at least the runner-up's;
- the **competitive range** is the run of swept values around the base value where it stays competitive;
- the **break-even** on each side is the first swept value where it is no longer competitive, or `null` when the sweep ends first;
- **`breakEvenInterval`** reports paired bootstrap 95% intervals (`lo`, `hi`, and `noBreakEvenShare`) over matched `(context, seed)` trials whenever two or more paired observations exist, alongside each candidate's `pairedSE` and `marginCI95`.

A candidate that is not competitive at its base value has no range. Its `overtakes` gives the nearest swept value on each side where it would match or overtake the runner-up, or `null`.

Every range holds the other quantities at their base values, and each result says so. The study does not test two assumptions moving together.

### Scenario sweeps and partner versatility

A study can also sweep scenario-level assumptions and alliance partner casts natively:

- **`scenarioSweeps`**: list `{id, basis, kind, target?, base, values}` where `kind` is `corridorSpeedFactor` (with corridor edge id or tag in `target`), `rateLimitFirePerS`, or `rateLimitIntakePerS`. Results report per-candidate competitive ranges, `breakEven`, and `breakEvenInterval` under `scenarioBreakEvens`.
- **`partnerSets`**: list `{id, basis, ecosystem?, alliance?, sameAsFocal?}` (such as the `partners/{weak,mid,strong,mixed,ferry,same-role}.json` files emitted by `kickoff:seed-cast`) with optional `referenceCandidate`. Results report `partnerVersatility`: per-partner `meanMargin`, paired `liftOverReference`, `pairedSE`, plus across-set `liftSpread`, `betweenSetSD`, `withinSetSeedSE`, `signalToNoiseRatio`, and `worstPartnerSet`. For quick single-candidate checks, `concept-rehearsal.mjs study --scenario <file> --partners p1.json,p2.json --focal-slot B1` sweeps partner files directly.

## The results page

`--html` writes a static page that works offline. It shows:
- the ranking table with the `Drive` column, cost signals, feature count and Pareto flag;
- a fragility banner when the ranking is fragile;
- the margin in each context;
- one curve per swept quantity: the mean margin at each value, the base value, the runner-up's mean as a dashed line, the competitive range shaded, each break-even marked, and whether higher or lower is better;
- any variants not played, and the scope.

## Select a concept

```sh
node "<plugin-root>/scripts/concept-select.mjs" results.json --candidate turret-shooter --actor-kind students --who "Design Team" --basis "Why the team chose it" --out kickoff/selection [--interface robot=chassis]...
```

Run it from the project root. The results file and the output folder must be inside the project, and every recorded path is relative to the project root. `--basis` is required: the student's reason, in the student's words. `concept:select` exits `0` when it writes the records and `2` on bad input—including a missing basis, `results.checkpointStatus === "exploratory"`, or any referenced/discovered upstream `kickoff/` checkpoint that is exploratory, provisional, `agent-exploratory`, or SHA-256 stale (with no `--exploratory` bypass).

**`concept-selection.json`** (`agent-frc/concept-selection@1`) holds:
- pins to the results file and the selected concept;
- the selected ID, the basis and the study ID as `scenarioId`;
- whether the selection was first, Pareto and fragile, with the leader, `leaderDecidedBy`, `statisticalStatus` (`"separated-leader"` or `"pareto-co-leaders"`), `coLeaders` (populated side-by-side with buildability tie-breakers when `leaderSeparatedFromRunnerUp === false`), and the flips;
- `ratePremises`: `written`, `none — not competitive at base` or `none — no worse-side break-even within the sweeps`; `notBounded`, the quantities whose only break-even lies on their better side; and for a candidate behind the leader, `overtakes`: where each sweep would match or overtake it;
- the ranking snapshot, the scope and the list of premise files.

**`premises/<id>.json`** holds the accepted SI North Star premises, in the shape `scripts/kernel_layout/premises.py` reads. Each ID is `<study id>.<concept id>.<path>`, such as `concept-study-example.turret-shooter.drive.accel`, so selections from different studies cannot collide. Each record holds `id`, `category` (`geometry`, `mass`, or `capability`), `scenario`, `scenarioId`, `basis`, `phase: "conceptual-design"`, `unit` (SI: `mm`, `kg`, `m/s`, `m/s2`, `deg/s`, `s`, `pieces`, `1`), `authored` (the student's original unit and value), `interfaces`, `source` (the selection file) and `criterion: {range: [lo, hi]}`.

- **A better direction for every quantity.** Higher is better for top speed, acceleration, rotation, capacity and every success fraction. Lower is better for every time per piece, transfer time, climb time, envelope dimensions and mass. `betterDirection(pointer)` in `scripts/concept-tournament.mjs` defines this, and every premise record carries its `betterDirection` and `base`.
- **One premise per quantity with a worse-side break-even.** A premise is written in SI for each swept quantity of the selected candidate that is competitive at base and stops being competitive on its worse side, along with `breakEven`, `runnerUp`, and `studyMeanMargin`.
- **Physical geometry and mass box.** Every selection automatically emits 3D envelope premises (`envelope.stowedHeightMm`, `envelope.maxHeightMm`, `envelope.frameLengthMm`, `envelope.frameWidthMm`, `envelope.maxReachMm`, all in `mm`) and a mass premise (`mass.rangeKg`, in `kg`), each directly observed by the kernel's `envelope` and `mass` measurement jobs.

Before CP4 tournament play, run the CP3b morphological completeness check (`npm run concept:coverage -- --dir kickoff [--before YYYY] [--out kickoff/morphological-coverage.json]`) to inspect candidate coverage across clearance height (`low <= 0.66 m` vs `tall`), moving-shot/aiming mode (`non-turret-moving`, `turret-moving`, `stationary`), scoring face symmetry (`single-face` vs `multi-face` when `place` ports exist), storage packaging (`standard`, `expandable`, `bumper-containment`, `between-modules`), and endgame (`climb` vs `no-climb`). When present, `concept:showcase` renders the summary table on the `#cp-tab-cp3` panel. After CP4 selection and handoff, lock the kickoff artifacts and unified exclusive historical cutoff (`compendiumCutoffBefore <= season`, matching `--before YYYY` strictly `< YYYY` semantics used by `concept:coverage`, `concept:examples`, and `archetype-search`) with `npm run kickoff:blind-seal -- seal --dir kickoff --season YYYY --before YYYY [--transcript PATH.jsonl] [--require-isolation]` and verify integrity later with `npm run kickoff:blind-seal -- verify --dir kickoff [--transcript PATH.jsonl] [--require-isolation]`. When `--transcript` is supplied, `blind-seal.json` records `cutoffMode: "exclusive-before"` and `isolation: { verified, transcriptSha256, lineCount, issues }` (never storing raw machine file paths) auditing Antigravity, Claude Code, and Codex JSONL logs for shared swarm board tools, external web/browser access, and post-cutoff reads. When omitted, `isolation` records `{ verified: false, reason: "no-transcript-supplied" }`, and `--require-isolation` refuses unless `isolation.verified === true`.

## Hand off to preliminary design

Run `npm run concept:promote -- <selection.json> --release 1.0` to lower the pinned `frc-design-kernel/concept@1` into a zero-floating starter `design@1` blockout (`releases/1.0/design.json`) and wire all immutable conceptual `premises/*.json` files into `judgement.json` (using `premiseBindings` for cycle durations and group names). Nobody edits a premise record by hand.

The Preliminary Review page displays the **Conceptual North Star** scorecard and a toggleable 3D **Conceptual box** wireframe around the robot solids. When Preliminary Design outgrows a conceptual bound (`reopen`), students have two explicit, audited choices:
1. **Re-run Conceptual with Preliminary's measured bounds:** `npm run concept:retest -- <selection.json> --judgement <judgement.json>` derives `<id>-prelim-measured.json` (`label: "observed"`) from the latest layout verdict and re-runs the pinned study to see whether the measured robot still leads or flips the leader.
2. **Record a deliberate student waiver:** `npm run concept:waive -- <judgement.json> --premise <id> --basis "WHY"` appends an audited waiver to `judgement.json`'s `premiseWaivers[]` without modifying `premises/*.json`, unblocking `reopen` while displaying a prominent **`WAIVED PREMISE`** badge on the review page. [Premises in the layout check](preliminary-design.md)

## What the study leaves out

- One quantity at a time. No interaction between swept quantities, no full-factorial grid and no generated feature combinations. Candidates are whole, hand-authored concepts.
- Seeded stochastic draws: `seeds` (`[1, 2, ...]`) vary shot outcomes and piece returns across matched plays. Each cell records `marginSpread` (`min`, `max`, `range`, `stdDev`) and each ranking row carries `seedSpread` (`meanRange`, `maxRange`). A single-seed sweep step smaller than the observed seed spread is noise; use multiple seeds when candidates are close.
- No weighted single score, and no automatic selection or promotion.
- Rehearsal drivetrain and modeling limits: `swerve` (default), `differential`/`tank`, and `mecanum` are simulated in both tiers, while `other` falls back to holonomic swerve with an advisory (`drivetrainAdvisories[]`); check remaining limits such as battery sag, worn-carpet slip, side-face pivot dwell on `differential`/`tank`, and crabbed-ramp slip on `mecanum`. [What the model leaves out](concept-bots.md#what-the-model-leaves-out)
