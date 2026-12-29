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

1. **Sweep motion sensitivity and locate deterministic curve knees.** For every motion marked `analyze` in CP1, run fast sensitivity sweeps (`concept:rehearse study` or `concept:study`) across key capabilities (drive speed, storage capacity, intake/output cadence, climb duration) and inspect the deterministic curve analysis:
   - `kneeValue` and `kneeIndex`: the earliest swept value where remaining gain to the best point falls inside the noise floor or where marginal slope drops below 25% of the initial slope.
   - `gainToKneePts` vs. `marginalGainBeyondKneePts`: how much score is earned reaching the knee versus chasing diminishing returns past it.
   - `dominantBottleneckAtKnee` and `dominantBottleneckShare`: the leading `timeBuckets` bottleneck at the knee (travel, queue/window wait, acquisition, unload, or endgame latch).

2. **Write and verify plain-English diminishing-returns narratives (`kickoff/motion-narratives.json`).**

   ```sh
   npm run kickoff:checkpoint -- narratives \
     --motion-scope kickoff/motion-scope.json \
     --studies kickoff/cp2-studies.json \
     --combinations kickoff/cp2-routine-combinations.json \
     --out kickoff/motion-narratives.json
   ```

   Every entry in `narrative.diminishingReturns[]` is verified programmatically against the actual swept `curves[]`: each `curveId` and `pointer` must exist, and its claimed `thresholdValue` must lie inside the adjacent swept bracket containing `kneeValue`. Hallucinated curves or out-of-bracket knee claims are rejected. Optional `--combinations` records head-to-head whole-match 1-robot routine combinations (`routineSchedule`, `totalSoloPts`, `cyclePts`/`endgamePts`, `bankedOrFerriedCount`, `timeBuckets`, `bottleneckHint`, and `replayRunId`) rendered as a stacked match-clock comparison table in Section 2 before the Archetype Roster.

3. **Build 4–6 paired Hardware + Behavior + Driver Archetype Cards.** Combine a reference concept bot, composable behavior, and driver tier into 4–6 contrasting archetypes (for example: fast low-profile cycler, high-capacity open-lane scorer, ferry/feeder support, and counter-defense specialist). Cite the CP2 knees (`kneeCitations`) that justify each archetype's headline parameters, and inspect 3D replays (`?run=<replayRunId>`) with students.

4. **Apply conversational parameter tweaks and approve CP2 (`kickoff/archetype-approval.json`).** Students can adjust archetype parameters in conversation with repeatable `--tweak <id>:<param>=<val>` flags without losing provenance:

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

---

## CP3a — Discover emergent alliance roles and select a match role (`frc-season-meta`)

1. **Run the empirical meta matrix (`meta:discover`) pinned to CP2.** Pass `--archetypes kickoff/archetype-approval.json` (and optionally `--require-checkpoints`) so `meta:discover` verifies an approved, non-stale CP1 → CP2 chain before simulating:

   ```sh
   npm run meta:discover -- \
     --scenario kickoff/scenario.json \
     --alliances-dir kickoff/alliances \
     --archetypes kickoff/archetype-approval.json \
     --pressures driver=rookie,veteran,elite \
     --export-ecosystems kickoff/ecosystems \
     --out kickoff/meta-matrix.json \
     --text
   ```

   `meta:discover` reports per-cell standard errors (`cellSeMatrix`), leaderboard `meanSe` and `headToHeadSe` (`±SE`), and a `settled` boolean (`seeds >= 2` and deciding margin `> 1.96 * SE`). Any leader or matchup inside the noise band is flagged `unsettled-leader` or `unsettled` so students know when to add seeds rather than over-interpreting a single noisy draw.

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
4. **Approve the candidate pool (`kickoff/candidate-pool.json`).**

   ```sh
   npm run kickoff:checkpoint -- candidates \
     --role-selection kickoff/role-selection.json \
     --input kickoff/cp3b-candidates.json \
     --actor-kind students \
     --who "Mechanical & Strategy Leads" \
     --rationale "Locked 4 feasible concept allocations spanning low-profile and high-capacity trades." \
     --out kickoff/candidate-pool.json
   ```

When `concept:study` runs on a non-solo study with `--candidate-pool` / `--require-checkpoints` (or when `kickoff/candidate-pool.json` or `kickoff/motion-scope.json` exists alongside the study), it verifies the complete CP1 → CP2 → CP3a → CP3b SHA-256 chain and every candidate's concept digest before playing matches.

---

## CP4 — Tournament rankings, selection, and handoff to Preliminary Design (`frc-conceptual-design`)

1. **Run `concept:study` and review the full evidence.** Compare candidate rankings, `partnerVersatility`, break-even fragility (`breakEvenInterval`), official limit screens, and packed 3D replays.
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

`status --diff` verifies every SHA-256 link across CP1 → CP4 and reports `changedCheckpoints`, `staleCheckpoints`, `deltaActions`, and a plain-English `diffNarrative`. Teams can then perform a **surgical delta rerun**—re-running and re-confirming only the stale downstream steps instead of restarting Kickoff from scratch.

---

## Progressive living showcase (`concept:showcase --kickoff-dir`)

You do not have to wait until CP4 to show students a clean visual dashboard. Run `concept:showcase` with `--kickoff-dir kickoff` (and `--replays docs/concept/replays` once `--pack-rough-cuts` has generated CP1 circuit loops) right after CP1 and re-run it after each checkpoint:

```sh
npm run concept:showcase -- --kickoff-dir kickoff --replays docs/concept/replays --out docs/concept
```

As checkpoints accumulate, `docs/concept/index.html` grows progressively:
- **Top 4-checkpoint progress stepper:** displays live badges (`APPROVED · <who>`, `EXPLORATORY`, `STALE — NEEDS RE-CONFIRM`, or `NEXT UP`) and short SHA-256 hashes computed directly on read.
- **CP1 (`#cp1-motions`):** analyzed, deferred, and excluded closed-loop circuit cards with rule citations, points/RP, supply caps, ceiling clearances, round-trip geometry, student rationale, and `?sketch=1` links to the repeating 3D rough-cut circuit loops once `--pack-rough-cuts` runs.
- **CP2 (`#cp2-archetypes`):** inline SVG sensitivity curves with `±SE` bands, dashed `kneeValue` markers, marginal-gain and dominant-bottleneck callouts, verified diminishing-returns bullets, and 4–6 Archetype Cards with `studentTweaks` badges and `?run=<replayRunId>` 3D replay links.
- **CP3 (`#cp3-role-candidates`):** `meta:discover` `±SE` leaderboard with `settled` / `unsettled` pills, chosen match role, fallback role, pattern narrative, and Candidate Concept Pool cards showing **Bets on / Gives up** and `concept:check` status badges.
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
- **CP2 (`#cp2-archetypes`):** interactive SVG sensitivity curve scrubbing (live preview dot, interpolated score, and *below knee / at knee / past knee* feedback) plus an archetype **Tweak Parameters** drawer with one-click **Snap to Knee** chips, `driverTier` / `roleSummary` / `headline` edits, and automatic `studentTweaks` provenance saved via `POST ./__kickoff/cp2`.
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
