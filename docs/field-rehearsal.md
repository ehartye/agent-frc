# Rehearse a native match

Use the [Field Lab launch](kickoff-field-lab.md) with a project scenario. Bind exact field copies from native geometry and give the robot physical starting poses and programs. Keep the team’s motion assumptions alongside the observations.

Run, step or reset the browser view. At the observation horizon, inspect physical events, paid referee credit and undecided evidence. Keep contact and support distinct. Save the trace for a claimed trajectory or rule-visible event.

## Test routes around, under, and over obstacles

Start at the first blocked pose. Identify the exact native field copy and installed game edition, the feature's physical purpose, its match phase and its configuration. Record the robot's heading, bumper and body geometry, mechanism configuration and carried load. Check whether the route is legal in that phase. Keep the obstacle registered. Hold the task, match clock, field, starting stock and poses, other robot programs, and referee reading fixed while changing the route or one body configuration.

Field Lab's planar motion checks a swept footprint against projected solids filtered by height. In [native Strategy](season-meta-lab.md), compare fixed waypoint programs using the same body within a context. For lower or raised travel configurations, run matched separate body assignments or use a [concept study](concept-study.md). Test deployment during transit or a student-authored waypoint program that changes route in response to a peer in a model that supports those actions.

- **Around.** Check the space at the turn, between the obstacles and where the robot rejoins the route. Program a specific alternate waypoint and compare the travel and waiting time against the same traffic.
- **Under or through.** Use the chosen opening's lower clearance bound and the maximum swept envelope for the loaded robot in the tested configuration. Include its approach and exit, any turning, and margins for field and robot tolerances. Check a reference path with insufficient clearance.
- **Over.** Check whether the field feature permits traversal. Use a source-bound 3D trial or a physical test for wheel support and traction, pitch and roll, clearances of the belly and bumpers, and load retention. Include entry, crest and exit and a blocked or insufficient-clearance control. [Choose the simulation for the question](simulator-selection.md)

Report the scope for each route. **Clearance only** means a geometry check shows whether the stated envelope fits under its assumptions. **Demonstrated traversal** means the robot completed the route in the stated rehearsal, 3D trial or physical test with the recorded body, load and conditions. **Unresolved** means the model or evidence leaves a relevant motion or condition open. Record where the attempted route stopped or completed and the associated travel time, waits and task outcome. Claim no legal route only when the relevant legal approaches have been checked. Otherwise qualify the failure to the route and conditions tested and name the next check.

Keep a scoped trial's findings with its own evidence. Use a separate model to answer that scoped physical question and the native referee to adjudicate each match's actual observations. Reserve whole-match 3D conclusions for a continuous 3D run that covers the deciding actions through native assessment.

## Two-tier conceptual rehearsal and 3D replay

Use `node "<plugin-root>/scripts/concept-rehearsal.mjs"` to combine fast Tier-1 kinematic sweeps (`study` or `match --mode kinematic`) with Tier-2 continuous 3D MuJoCo verification (`match --mode physics3d --pack-viewer <dir>`). Both tiers run against the installed kernel's native `game_model` referee with independent live-vs-replay parity, report per-robot tactical time budgets and `bottleneckHint` coaching diagnostics, and can pack a self-contained 3D replay viewer from `templates/concept-replay/`.
