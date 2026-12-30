# Season meta lab

At Kickoff, select the native kernel game and record the revision and event. Use native geometry to inspect starts, supplies, legal paths, scoring zones, restricted areas and terminal slots. Count how many pieces can reach each zone by each period. Estimate the upper bound on points and the minimum useful accepted pieces per second. Give the team a choice of roles before showing mechanism sketches. Identify which windows, score caps and shared resources create opportunities for a partner to help.

## Find roles worth comparing

Start with a simple independent scoring cycle. Look for other contributions in documented match play or by rehearsing generic robots with different legal routes, priorities or timing. Watch where pieces stop moving, which robots wait and who earns credit. Record the source and season for a historical observation. For a rehearsal, record which actions the model supports and the timing or success you assumed. Keep a documented role open for a separate test if the model cannot express it.

## Match the comparisons

For each proposed role, write its opening, main and closing actions, partner it enables, opposition it depends on, resource it consumes, build burden, fallback and disconfirming observation. Include a simple independent role. Pick a second context where access, partner choice, piece supply or terminal occupancy changes. For competition incentives, show qualification objectives and elimination margin separately using the project’s actual rules. The CLI computes match points and margin. Ranking incentives require a separate project evaluator.

Start with one changed action on the same field state. Count the extra alliance credit after points the action displaces, shared caps and objectives already earned. Trace a handoff through the partner's credited outcome. Estimate a useful rate when the role needs one, and record the assumptions and evidence for it.

### Compare team scenarios with the kernel referee

Follow the [student-in-the-loop Kickoff checkpoints](kickoff-checkpoints.md) (CP1 motion scope → CP2 verified curves & archetypes → CP3a role selection) using the prepared game runtime from [Field Lab](kickoff-field-lab.md) with `npm run proposal:check`, `npm run kickoff:seed-cast`, and `npm run meta:discover` ([Kickoff meta matrix and student-pod tournament](kickoff-meta-tournament.md)). Within each context, keep the field, opening stock, starting poses, partner/opponent ecosystem, and modeled referee reading fixed while varying the focal robot's role or behavior policy.

```sh
node "<plugin-root>/scripts/seed-cast.mjs" --season SEASON_ID --out-dir kickoff
node "<plugin-root>/scripts/meta-discover.mjs" --scenario kickoff/scenario.json --alliances-dir kickoff/alliances --archetypes kickoff/archetype-approval.json --export-ecosystems kickoff/ecosystems --json-out kickoff/meta-matrix.json
node "<plugin-root>/scripts/role-select.mjs" --role primary-cycler --fallback-role ferry-support --archetypes kickoff/archetype-approval.json --actor-kind students --who "Strategy Subteam" --pattern-narrative "Two cyclers plus a low-ceiling feeder hold the highest margin across driver tiers." --rationale "Team selected primary-cycler after reviewing settled meta-matrix.json." --evidence kickoff/meta-matrix.json --out kickoff/role-selection.json
```

When `kickoff/archetype-approval.json` is present or passed via `--archetypes`, `meta:discover` forwards it into `meta_discover.py`, matches non-baseline alliance slots by `"archetype"`/`"archetypeId"` or `(bot, behavior)` SHA-256/path, applies CP2 `overrides` and normalized `driverTier` (`erratic | rookie | veteran | elite`, aliasing `novice`/`standard`/`experienced`) during simulation, records `archetypeCoverage` (`approvedArchetypeSlots`, `baselineControlSlots`, `unmatchedSlots`, `appliedOverrides`), allows explicit `"baselineControl": true` controls, fails under `--require-checkpoints` (non-exploratory) when slots are unmatched or zero approved archetype slots are used, and preserves `archetypeId`/`baselineControl`/`overrides`/resolved `driver` in exported `concept-ecosystem@1` files. `meta:discover` reports per-cell `±SE` (`cellSeMatrix`, `meanSe`, `headToHeadSe`) and classifies each leader as `settled` or `unsettled` (`seeds >= 2` and deciding margin `> 1.96 * SE`). Refresh the progressive living showcase at any checkpoint with `npm run concept:showcase -- --kickoff-dir kickoff --out docs/concept`.

Each trial preserves physical actions, native credits and paid match points. Read the score under its modeled reading. An undecided match-point test keeps the comparison open, and its numeric receipt remains available for inspection. Check recovery and later access with the physical evidence. Use measured or assumed rate evidence separately when carrying a team-selected role into a hardware demand.

### Carry native Strategy evidence into conceptual design

Make the team's role decision in the [strategy brief](game-to-robot-strategy.md), with who chose it, when, why and what would reopen it, linking the saved `meta-matrix.json` and chosen ecosystem file from `kickoff/`. Returning under another kernel revision, document edition, field geometry, event context or reading requires a new comparison and explicit acceptance in the decision record.

```sh
node "<plugin-root>/scripts/concept-rehearsal.mjs" match --scenario kickoff/scenario.json --ecosystem kickoff/ecosystems/balanced.json --mode physics3d --pack-viewer kickoff/field-lab
```

Carry the resulting role evidence and the accepted strategy brief into Conceptual Design. Read `witnesses`, `observedPieces`, `observedPerSecond` and `distinctPieces` as evidence from the selected match sample. A pickup is a custody observation from the motion record. A supported placement uses the recorded field copy, time, focal robot, piece and support. Choose the placement field copy in the report and use a `place` action at that copy in the conceptual study. A credited passage uses the selected referee reading's event, field copy, actor, piece and native achievement IDs. One passage can satisfy more than one achievement. The alliance's paid match points cover that full sampled match, and focal paid attribution stays open. Read `status` and `reason` before using any number. Set a capability target separately, with its own basis in the [Capability and Verification Contract](../templates/capability-contract.md).

For a terminal or partner-credit role without a compatible station, choose **No compatible station**. In the strategy brief and capability record, link the comparison and `comparisonTrace` named by the handoff. Read that trial's modeled referee result and physical motion. Record which actor performed the action, whose outcome was credited, and which claim remains open. Use the chosen role and its next experiment to compare candidate robots. The role report leaves the focal station count and rate unset.

### Practice the distinction between motion and credit

In the [public 3D Field Lab](https://ehartye.github.io/agent-frc/field-lab.html), compare the four recorded 3D MuJoCo runs on the same invented arena while varying composable AI behaviors, human driver profiles, and robot height limits. Inspect how physical motion, AI intent, paid official referee credits, rule violations, and open checks stay separate in the **Official referee receipt**. In a team study, use the same evidence discipline for motion, rule-visible occurrences, paid credit and partner effects.
