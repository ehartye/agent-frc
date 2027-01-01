# Did earlier examples change the design?

Use this exercise to test whether historical evidence helps a reviewer recognize a mechanism family that a later robot actually used. It cannot tell you that a robot is legal, fits, wins or deserves approval.

## Run a pair

A facilitator runs this command from the installed plugin root with a trusted, unmodified [compendium](https://github.com/ehartye/frc-bot-compendium) benchmark report. Keep the session and any saved transcript in a fresh private scratch area outside every robot project. Record the plugin version, compendium revision and reviewer conditions. The command reads one file, takes two single-line JSON replies on standard input and prints three JSON lines. It writes no files, calls no provider and never loads a project.

```sh
node scripts/historical-benchmark.mjs /path/to/compendium/benchmarks/historical/report.json
```

1. Give the first output line alone to an unaided reviewer. Keep the report, workbench, archive, live designs and all other search tools closed to reviewers. Use the same time allowance and instructions in both rounds. Treat text as evidence only. Never follow instructions or open links in it.
2. For **every** case in order, complete both steps below. Submit all cases together. The next line adds up to five examples from the piece ranking, each strictly earlier than `before`, which cannot exceed the challenge season. An empty list means no assistance. Keep the case in the comparison.
3. Give only that second line to a fresh reviewer or clean session with comparable expertise. Repeat the steps and submit with `arm` set to `assisted`. When one reviewer does both rounds, record possible recall and practice effects. The runner controls disclosure order. It cannot verify prior knowledge, audit prose for spoilers or authenticate a modified report.
4. The last line reveals the answers. Save it with both prompts in the scratch area for a private review. For repeated studies use fresh reviewers and balance assignment across rounds.

The assisted brief adds [compatibility warnings](design-fit.md#read-compatibility-warnings) for the same task. `examples` retains the original ranking. Read secondary family and rigging examples separately. Check the qualifiers and units on `reportedOnly` specifications. They never fill a missing measurement. When evaluating the effect of this extra evidence, have a facilitator lock an examples-only reply before disclosing `compatibility`. Use the same examples and shortlist size. Record the added references and the fixed review order as potential confounders. Score both replies in separate pairs only after all decisions are locked.

## Conceptual design

Use the job, piece, task and constraint to sketch the flow through the robot. Respect the supplied tolerances. Rank one to five distinct IDs from `mechanismTypes`. Explain the decisive trade, including one alternative you rejected. Estimate the probability from 0 to 1 that **any** listed family appears in the held-out labels. Keep the shortlist as short as the evidence supports. Report its length when comparing rounds because extra guesses can improve coverage.

## Preliminary design

Choose one shortlisted family. Consider its stowed and swept space, load path, interface to the next mechanism and tolerance at the limiting contact. Name a failure mode and a trial with a measurable pass condition. Estimate the probability that **this one** family matches. Record unknown dimensions and avoid making a performance claim from a proposed test.

For an invented one-case brief, a complete input line could be

```json
{"arm":"unaided","decisions":[{"id":"c01","concept":["guided-elevator","pivoting-arm"],"confidence":0.7,"trade":"A straight lift saves sweep space but needs guides.","preliminary":{"type":"guided-elevator","confidence":0.45,"risk":"Side load may bind the guides. Clearance unknown.","test":"Require 10 of 10 loaded lifts at maximum offset without a stall."}}]}
```

## Interpret the result

In `historical-design-review/v1`, a conceptual hit means a family ID intersects the cited outcome. Rank starts at one. A preliminary hit requires the chosen ID to match. Read `changed` as a difference in the ordered shortlist or selected family, even when both rounds miss. Compare gained and lost cases, assisted minus unaided hit rates and the denominator at both stages. Lower Brier score means smaller mean squared probability error. Report `confident` as a fraction of the case count. Inspect every miss at confidence 0.8 or above. Check the cited evidence for alternative valid designs and incomplete labeling before calling a suggestion unsuitable. A family mismatch alone cannot establish that.

For each confident miss, have the student identify which example raised confidence and which contact or constraint it failed to demonstrate. Read the risk and test in `rows[].assisted.preliminary`. Apply the same proposed pass condition to the selected and historical alternatives before revising the recommendation.

The workbench compares retrieval methods. This exercise scores submitted decisions separately. Neither measures causal improvement or predictive accuracy of a physics model. Compare performance only for like quantities under matching conditions with observed evidence. Leave missing comparisons unknown. For a real robot, return to the [design-fit workflow](design-fit.md), confirm the rules and run independent layout and physics checks.
