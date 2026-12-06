---
name: frc-conceptual-design
description: "Conceptual design of one robot for a chosen match role: write the concept of operations, describe each candidate robot as a concept bot (body, swerve drive, input and output ports, labelled ranges), check it with concept:check, rehearse it in the Field Lab, rank the candidates in a concept study with swept assumptions and record the student's selection for preliminary design. Use when asked to start conceptual design, write a ConOps, sketch candidate robots before CAD, author or check a concept bot, propose a robot mass range, choose intake or scoring faces, compare a placer with a shooter, a turret or hood range or firing while moving, rehearse a concept on the field, rank or sweep concept bots, run concept:study or concept:select, ask which concept is fragile or how much slower it could be, or prepare the handoff to preliminary design."
---

# Conceptual design of one robot for a chosen match role

Conceptual design decides what the robot does in a match and roughly what shape it takes to do it, before any CAD. Write the concept of operations (ConOps). Describe each candidate robot as a **concept bot**: one JSON file with its body, swerve drive, input and output ports and a labelled range for every number. Rehearse the candidates on the field, rank them in a concept study, and hand the student's selection to preliminary design. [Concept-bot format and behaviour](../../docs/concept-bots.md) · [Concept study](../../docs/concept-study.md) · [Exit criteria for the three phases](../../docs/design-phase-detail.md)

This skill designs one robot. Alliance-wide role selection belongs to `frc-season-meta`. Start from the game's prepared native rules and the team's accepted Strategy evidence. For an existing design, recover the selected cycle and candidate through [design continuation](../../docs/strategy-first-continuation.md).

## Settle the role before the robot

- **Read the team's Strategy decision.** Follow its [role evidence](../../docs/season-meta-lab.md#carry-native-strategy-evidence-into-conceptual-design) to the selected trial. Verify the active Kickoff revision, edition, event and modeled reading against the saved basis. If the role is missing or the basis differs, return to Strategy for a current comparison and explicit role choice. Carry the observed witnesses and open claims into the concept of operations. Use the capability record for targets the team adopted. If the role has no compatible station, read the actor and recipient of the observed contribution in the comparison trace and retain the unsupported demand as an open test.
- **Screen candidates against official rules.** Run [native `concept:check`](../../docs/concept-bots.md#screen-a-concept-against-native-robot-limits) on each concept with the accepted game, event context and reading. Supply native Claims only where source observations support the measurement, basis, scope and times. Review the kernel findings and keep missing phase, zone, event or copy coverage open, even when a numeric finding says `PASS`. Use a single sourced inspection accounting limit to propose a 75–95% assumed mass budget where available. Record project budgets as design premises and measured inspection evidence as separate Claims.
- **Compare native candidates.** Follow the [native study and selection](../../docs/concept-study.md#study-candidates-for-a-native-role) with the selected role, common task and matched contexts. [Check the field and piece flow](../../docs/kickoff-field-lab.md#check-the-field-and-piece-flow), then hold the field, finite stock and staffed release schedule fixed across candidates unless the study varies one explicitly. Rehearse compatible ports and read the custody, placement or opening witnesses alongside the referee's paid score. Pair uncertain actions with shared draws and physical misses. Review the full official screen and bring its failed or open findings forward with the team's explicit selection and accepted premises.
- **Role first.** State the alliance role, the scored event, the reserve time and the fallback. Walk one identifiable piece through approach, capture, retention, transfer, placement and reset, with the robot's position, time and energy at each step. Mark the operations that can overlap and the shared resources that prevent it.
- **Compare allocations, not suppliers.** Sketch competing ways to divide the functions before choosing purchased mechanisms. Start from a simple baseline. Try removing a transfer, reversing a path, using passive geometry or running functions in parallel. State what each candidate deliberately gives up. Each candidate becomes its own concept bot.
- **Partner-dependent roles.** When a role relies on a partner, [compare the complete alliance service chain](../../docs/alliance-completion.md) on the match clock and change partner availability before selecting an architecture. Revisit a selected role with the [saved role and refinement comparison](../../docs/whole-robot-comparison.md#test-a-refinement-against-the-selected-role).

## From candidate to handoff

1. Author each candidate under `kickoff/concepts/`. Label every nominal value or range with its basis. Use the invented [concept examples](../../examples/concept-bots/front-intake-placer.json) to see the format.
2. Run the native limits screen, then launch the team Field Lab with a `--concept` for each candidate. Compare its actual action, the native paid credit and open findings. Keep case conditions matched.
3. Run the native concept study, inspect the rankings and sensitivity, then record the team's explicit reason with `concept:select`. Reuse accepted premises only while the current game basis applies. Rerun a comparison and obtain fresh acceptance when the basis changes.
4. Hand Preliminary Design the distinct concept selection, its premise files, the accepted role and open observations. Use `--interface PART=GROUP` where the receiving design groups are known. Leave unsupported timing or performance open for a separate trial.

In the handoff, the **field prism** is the concept bot's body: frame, bumpers, stowed and maximum height and reach. The **interaction faces** are its declared input and output ports.

## Rehearse whole matches

Use [complete match rehearsals](../../docs/match-series.md) to test likely per-period behaviours for both alliances with finite piece stock, occupied robot footprints and explicit target activity. Compare the assessed native matches and carry observed queues and unresolved scoring conditions into the project strategy. Concept robots and robots without a concept can share one match. A robot without a concept keeps a fixed heading, a constant speed and the front intake. [Match rehearsal](../../docs/field-rehearsal.md)

In each scoring opportunity, state where the supply is, which pieces are already aboard and when loaded travel can begin. Keep the timing assumption in the student narrative.

Use the project's [frame profile](../../docs/frame-profile.md) for the concept's outline to compare rear-corner clearance at actual headings. A concept robot that rotates occupies its circumscribed circle for that tick. Confirm close corridor estimates in the occupied rehearsal or in CAD.

Every number in a concept bot is a premise. A candidate that wins only on assumed numbers shows which of them to measure first.
