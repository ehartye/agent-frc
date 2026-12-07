# Season meta lab

At Kickoff, select the native kernel game and record the revision and event. Use native geometry to inspect starts, supplies, legal paths, scoring zones, restricted areas and terminal slots. Count how many pieces can reach each zone by each period. Estimate the upper bound on points and the minimum useful accepted pieces per second. Give the team a choice of roles before showing mechanism sketches. Identify which windows, score caps and shared resources create opportunities for a partner to help.

## Find roles worth comparing

Start with a simple independent scoring cycle. Look for other contributions in documented match play or by rehearsing generic robots with different legal routes, priorities or timing. Watch where pieces stop moving, which robots wait and who earns credit. Record the source and season for a historical observation. For a rehearsal, record which actions the model supports and the timing or success you assumed. Keep a documented role open for a separate test if the model cannot express it.

## Match the comparisons

For each proposed role, write its opening, main and closing actions, partner it enables, opposition it depends on, resource it consumes, build burden, fallback and disconfirming observation. Include a simple independent role. Pick a second context where access, partner choice, piece supply or terminal occupancy changes. For competition incentives, show qualification objectives and elimination margin separately using the project’s actual rules. The CLI computes match points and margin. Ranking incentives require a separate project evaluator.

Start with one changed action on the same field state. Count the extra alliance credit after points the action displaces, shared caps and objectives already earned. Trace a handoff through the partner's credited outcome. Estimate a useful rate when the role needs one, and record the assumptions and evidence for it.

### Compare team scenarios with the kernel referee

Use the prepared game runtime from [Field Lab](kickoff-field-lab.md). Create an `agent-frc/alliance-study@1` file with an `id`, the focal `side`, and the exact `kernelRevision` from setup. In `contexts`, give each case an `id`, `basis`, relative Field Lab `scenario` path and one-based focal `slot`. Use the same native game, event selection and modeled reading across contexts. Each entry in `roles` gives a candidate `id`, `basis` and focal `program` in the Field Lab's physical action format. The first role is the baseline. Within a context, every role shares the field, opening stock, starting poses, bodies, peer programs and witnessed facts.

Set `samples` before running. Each sample has an `id` and a `draws` object. For a modeled uncertain release, add `uncertainty` to its `launch`. Name a `draw`, give the assumed `successFraction` between zero and one, and supply a `missVelocityMPerS` in the field frame. Each sample supplies the named draw between zero inclusive and one exclusive. A draw below the fraction uses the stated release velocity. All other draws use the stated miss velocity. The motion model follows the piece from either release. For prescribed behavior, supply one sample with an empty `draws` object.

```sh
npm run strategy:compare -- --study team-study.json --out comparison.json
```

To open a comparison and save a selected trial, run the installed script from the project root.

```sh
node "<plugin-root>/scripts/strategy-lab.mjs" --study kickoff/team-study.json --out kickoff/comparison.json --html kickoff/comparison.html
```

Open the HTML report locally. Use two unused output names. From another working directory, pass `--project-root` with the project directory and put the comparison JSON inside it. The report runs offline.

Each trial preserves physical actions, native credits and paid match points. Read the score under its modeled reading. An undecided match-point test keeps the comparison open, and its numeric receipt remains available for inspection. Check recovery and later access with the physical evidence. Use measured or assumed rate evidence separately when carrying a team-selected role into a hardware demand. Add `--full` to retain the snapshots and referee replies for an audit.

Each role, context and sample consumes one match. The command checks `--max-matches` before loading the scenarios and projects time from the first three matches. Narrow a long run or use `--allow-long` after considering its projected time.

### Carry native Strategy evidence into conceptual design

Make the team's role decision in the [strategy brief](game-to-robot-strategy.md), with who chose it, when, why and what would reopen it. In the Strategy report, choose the role, context, sample, native phase and exact field copy. The window starts out as the full selected phase. Narrow it if the decision depends on a shorter period. Offsets are seconds from phase start, including the start and excluding the end. Use **Save role selection** and keep the downloaded `role-selection.json` in the project's `kickoff/` folder.

The report marks open rankings and shows the selected trial's open match-point checks. The download refers to the exact saved comparison bytes. Keep that file at its original path. The handoff reads its native rules revision, event context and modeled reading. Use the ordinary comparison output for the handoff. Keep a separate full trace when a claim requires snapshots and per-step referee replies. Returning under another kernel revision, document edition, field geometry, event context or reading requires a new comparison and explicit acceptance in the decision record.

```sh
node "<plugin-root>/scripts/role-handoff.mjs" kickoff/role-selection.json . > kickoff/role-demand.json
```

Carry the resulting role evidence and the accepted strategy brief into Conceptual Design. Read `witnesses`, `observedPieces`, `observedPerSecond` and `distinctPieces` as evidence from the selected match sample. A pickup is a custody observation from the motion record. A supported placement uses the recorded field copy, time, focal robot, piece and support. Choose the placement field copy in the report and use a `place` action at that copy in the conceptual study. A credited passage uses the selected referee reading's event, field copy, actor, piece and native achievement IDs. One passage can satisfy more than one achievement. The alliance's paid match points cover that full sampled match, and focal paid attribution stays open. Read `status` and `reason` before using any number. Set a capability target separately, with its own basis in the [Capability and Verification Contract](../templates/capability-contract.md).

For a terminal or partner-credit role without a compatible station, choose **No compatible station**. In the strategy brief and capability record, link the comparison and `comparisonTrace` named by the handoff. Read that trial's modeled referee result and physical motion. Record which actor performed the action, whose outcome was credited, and which claim remains open. Use the chosen role and its next experiment to compare candidate robots. The role report leaves the focal station count and rate unset.

### Practice the distinction between motion and credit

In the [public 3D Field Lab](https://ehartye.github.io/agent-frc/field-lab.html), compare the four recorded 3D MuJoCo runs on the same invented arena while varying composable AI behaviors, human driver profiles, and robot height limits. Inspect how physical motion, AI intent, paid official referee credits, rule violations, and open checks stay separate in the **Official referee receipt**. In a team study, use the same evidence discipline for motion, rule-visible occurrences, paid credit and partner effects.
