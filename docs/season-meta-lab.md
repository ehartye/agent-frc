# Season meta lab

At kickoff, put the source-edition rules model in the robot project. Draw starts, supplies, legal paths, scoring zones, restricted areas and terminal slots. Count how many pieces can reach each zone by each period. Estimate the upper bound on points and the minimum useful accepted pieces per second. Give the team a choice of roles before showing mechanism sketches. Identify which windows, score caps and shared resources create opportunities for a partner to help.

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

The report marks open rankings and shows the selected trial's open match-point checks. The download refers to the exact saved comparison bytes. Keep that file at its original path. The handoff reads its native rules revision, event context and modeled reading. Use the ordinary comparison output for the handoff. Keep a separate full trace when a claim requires snapshots and per-step referee replies. Returning under another kernel revision, event context or reading requires a new comparison and explicit acceptance in the decision record.

```sh
node "<plugin-root>/scripts/role-handoff.mjs" kickoff/role-selection.json . > kickoff/role-demand.json
```

Carry the resulting role evidence and the accepted strategy brief into Conceptual Design. Read `witnesses`, `observedPieces`, `observedPerSecond` and `distinctPieces` as evidence from the selected match sample. A pickup is a custody observation from the motion record. A credited passage uses the selected referee reading's event, field copy, actor, piece and native achievement IDs. One passage can satisfy more than one achievement. The alliance's paid match points cover that full sampled match, and focal paid attribution stays open. Read `status` and `reason` before using any number. Set a capability target separately, with its own basis in the [Capability and Verification Contract](../templates/capability-contract.md).

For a terminal or partner-credit role without a compatible station, choose **No compatible station**. In the strategy brief and capability record, link the comparison and `comparisonTrace` named by the handoff. Read that trial's modeled referee result and physical motion. Record which actor performed the action, whose outcome was credited, and which claim remains open. Use the chosen role and its next experiment to compare candidate robots. The role report leaves the focal station count and rate unset.

### Explore the invented guide exercise

Run the supplied field engine on a profile and role matrix. The [invented study](../examples/design-methods/alliance.json) uses the [training field](../examples/kickoff/training-field.json).

```sh
npm run strategy:compare -- examples/kickoff/training-field.json examples/design-methods/alliance.json --html strategy-lab.html
node scripts/strategy-lab.mjs examples/kickoff/training-field.json examples/design-methods/alliance.json --replay pad crossing role-replay.json
npm run kickoff -- --profile role-replay.json --output role-lab.html
```

In strategy-lab.html select a focal role and a partner setup. Compare the ordinary and terminal points, wait and accepted rate by period, then replay that combination on the field. The separate role-lab.html exports one selected combination as a normal published match for sharing. Both roles in one context face the same peers, field setup, inventory and clock. The first role is the baseline. Each context names a published match, a one-based focal roster slot and the reason for the setup. Optional peers occupy named side/slot positions. A role changes only the phases in its `plans`. An omitted `endgame` inherits the focal robot’s plan, an explicit null clears it, and an object supplies its replacement.

Inspect ordinary and terminal credit separately. Compare each robot’s acquired pieces, accepted outcomes, travel distance, waiting, possession and terminal result. A blocked teammate can lose an opportunity while the focal robot’s independent score improves. The baseline-relative alliance change counts that interaction once. The worst margin tests the weakest supplied context. Maximum regret measures the largest gap to another available role in the same context. A tipping point is the mixture of two supplied contexts where their expected margins cross. In the teaching field the delivery role ties the opponent in an open lane and loses by six points in shared traffic. The pad role loses by four and five points respectively. Its expected margin is better when shared traffic occurs more than four matches in five. Estimate context frequency from project evidence before adopting that role.

Freeze a held-out setup before selecting or editing the role. Replay it from the same rules edition. Save both input hashes, profiles, peers and scored witnesses, then write the fallback, confidence limits and next test into the [strategic narrative](game-to-robot-strategy.md). A tied score with different blocked time can still change which robot should yield a corridor. The field model’s credited action supplies a conditional opportunity estimate until the installed mechanism demonstrates that criterion and rate.

Stop exploring when another comparison would leave the same shortlist and next measurement. Carry the team's selected role, the demand window and open quantities into conceptual design.

## Play a concept bot in a role

A role may set the focal robot's [concept bot](concept-bots.md) with `concept`. The focal robot in each of that role's cells then drives that concept. A role without `concept` leaves the focal robot as the profile defines it. There are two forms:

| Form | Meaning |
| --- | --- |
| `{"file": "...", "sha256": "..."}` | A concept file, resolved from the study file's folder, with the SHA-256 of its bytes. The comparison validates the document and embeds it in a copy of the profile. A stale digest stops the run and names the file |
| `{"id": "..."}` | A concept already embedded in the profile's `rehearsal.concepts`, for example by kickoff `--concept`. An ID that is not embedded stops the run |

A bare string such as `"concept": "placer"` is refused. Two roles may pin the same file. Two different files with the same concept ID are refused. A study without concept roles plays exactly as before. `compareRoles` accepts 2 to 12 roles; its `maxRoles` option raises the cap, which a [concept study](concept-study.md) uses for its swept variants. To rank several concepts and sweep their assumptions, write a concept study rather than comparing them by hand.

## Hand the selected opportunity to the robot designers

Choose the focal role, partner setup, design period and station in the field lab. **Save selected role for design** downloads a small selection file containing the original profile and study digests. Keep the source files available at the paths in that selection, relative to your project root. For the generated lab, paths are relative to the build working directory if it contains both inputs, otherwise their common parent. A pair on different drives can still be studied by authoring project-relative references under one project root.

Run `node scripts/role-handoff.mjs SELECTION.json PROJECT_ROOT`. It replays the field, lists the focal robot’s observed piece IDs and event times, and divides completed outcomes by the entire selected window. A retrieval station generates an acquisition requirement. A scoring station generates its own credited outcome criterion. A blocked opportunity with no observed events leaves the positive target open. Use a student-selected subwindow by setting `windowS` to start and end seconds on the period’s 0.05 s clock. The start is included and the cutoff excluded. Keep a separate project requirement when the team chooses a higher target than this replay demonstrated. [Compare a refinement against this selection](whole-robot-comparison.md#test-a-refinement-against-the-selected-role).
