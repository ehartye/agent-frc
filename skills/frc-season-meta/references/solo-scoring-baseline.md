# Establish a solo scoring baseline

Use a solo study to find what one robot could accomplish, what limits its score, and which assumptions need a test before the team compares alliance roles.

## Set the study inputs

Use the installed kernel for the selected game, event, field geometry, starting allocation, control phases, rule restrictions and scoring. Keep the full field and its stock. Place one robot at a legal start. Record which human-player actions and replenishment are part of the case. Use a supported one-robot rehearsal when it can run the native referee. If the installed evaluator requires the full match roster, record the available solo physical observations and analytic score estimate. Keep referee credit open until a native observation supports it.

Save the study assumptions with the project and read them back before each run. Accept changes in conversation, update the named premise, and rerun the affected comparison. Record the drive, whole-robot operating mass, usable storage, pickup and delivery rates, routes and terminal actions. Use the native rules to check limits in their stated scope.

## Estimate motion and storage

When the team asks for a strong reference, use a credible legal drivetrain at the upper whole-robot mass and choose a commercially available gear ratio where it helps bound the comparison. Cite the motor curve, gearing and effective wheel diameter. Account for the operating mass under load, available voltage and current, traction, braking and obstacles. Report the free speed, modeled loaded speed and travel time over the actual route. Compare alternate legal gearing over the distances and stops that affect the cycle. Let the team override hardware or operating assumptions in the project.

Use a rough **clear storage volume** inside the usable robot envelope. Subtract space reserved for the intake, feed path, moving parts and inaccessible pockets. Use the native piece dimensions to check that each narrow dimension admits a piece and that the path can load and empty the space. For a sphere, calculate piece volume as `π × diameter³ / 6`. For other geometries, use the piece shape and orientation that can actually fit.

Estimate the piece count as `floor(clear storage volume × packing fraction / piece volume)`. Use a sourced packing range or label the range as assumed. Sweep the low and high counts. Carry forward the estimated range and check retention, refill and discharge when they could change the design choice.

## Schedule the score

Give the robot a legal opening and a repeatable acquisition, transport and delivery cycle. Time the captures, travel, stops, feed, flight or placement and the actual scoring observation. Use the native scoring window at the deciding observation. Account for the control cutoff and continued physical motion during any native assessment interval. Track available pieces and returns when scoring changes where pieces can be collected again.

Compute a score ceiling under named premises. A relaxed bound can assume perfect delivery or immediate access to stock. A route estimate includes travel and the volume and rates the robot can handle. A witnessed score uses the observations from the physical run and the native referee's credits. Record the assumptions that account for the differences. If the rates needed for a defensible number are missing, give the timing or capacity bound the evidence supports and name the missing inputs.

Compare continuing ordinary play with any terminal action the case can support. Include the time required to reach the objective, complete it and satisfy the native assessment.

## Verify Expected vs. Actual and Resolve Pathing Oscillation

Before accepting any simulated solo baseline, pair the first-principles expected range (`expectedSolo`: expected points by period, cycle count, serial intake floor, and primary corridor lane) with the 3D physics rehearsal (`concept-rehearsal.mjs isolate --mode physics3d --bot B1 --strict-qc`).

1. **Flag pathing oscillation as a defect:** Frequent oscillation, `4 s` back-and-forth thrashing (`path >= 3.8 m` for `<= 0.45 m` net movement), or repeated uncommanded `>125°` moving reversals (`robot_path_oscillation`) indicates a pathing or arbiter-hysteresis defect (corridor cost tie, waypoint handoff, batch-unload preemption, or closed-window transition deadband). Resolve it before trusting the score.
2. **Verify physical invariants:** Confirm serial intake cadence (`acquireS / captured >= effective_intake_s`), intended flat-underpass vs. ramp routing, physical climb docking before elevation/latch credit, and active-window closing return timing.
3. **Explain, gate, and carry forward:** If actual 3D points fall outside the expected range without a verified physical cause (for example, an exact window cutoff or finite supply limit), fix the underlying scenario, corridor graph, or behavior and re-run until expected and actual align (`soloAudit.allChecksPassed === true`). Running `concept:study` on a solo study with `--run-id-prefix solo- --pack-replays <dir> --strict-qc` automatically populates `results.soloExpectation` (and optional `--solo-expectation-out <file>`).

Carry the verified solo results into the full-roster alliance study via `--solo-foundation <solo-results.json> --require-solo-foundation` (or `"soloFoundation"` / `"requireSoloFoundation"` in `STUDY.json`), where traffic, partners and opponents can change the result while the gate confirms every candidate has a passing solo foundation.

## Multi-fidelity CP2 curves and 3D confirmation guardrails

When sweeping solo capabilities for CP2 curves (`npm run concept:rehearse -- study --sweep <bot>:<dot.path>=v1,v2,... --mode {kinematic,physics3d} --workers N --strict-qc`), enforce the [multi-fidelity simulation & curve credibility policy](../../../docs/kickoff-checkpoints.md#multi-fidelity-simulation--curve-credibility) and all five guardrails:

1. **Tier-1 `kinematic` (`--mode kinematic`)** (`10 Hz`, 2D solid-OBB obstacle rejection, 3D piece conservation, native `Referee`) covers throughput, cadence, capacity, and cycle-clock curves.
2. **Flat-carpet `drive.topSpeed` (Guardrail 2):** treat `kinematic` strictly as a cycle-clock cruise-speed ceiling (with derated accel/decel); pair with a **Tier-2 `physics3d` confirmation spot-check** at or above the knee before making traction, braking, or gearing claims.
3. **`hopper capacity` (Guardrail 3):** pair kinematic capacity sweeps with `concept:check` volumetric packing and height-route feasibility **plus** a **Tier-2 `physics3d` coupled full-load (payload mass + raised CG/inertia) confirmation** at knee and max capacity whenever routes cross ramps or raised terrain.
4. **Tier-2 `physics3d` (`--mode physics3d --workers N --strict-qc`)** runs natively for ramp/terrain traversal curves and whole-match `cp2-combo-*` routine combinations.
5. **Noisy-knee rule (Guardrail 4):** sweeps use paired common random numbers across swept values, Kneedle-style smoothed (`S >= 1`) curvature detection with endpoint exclusion, and SE-gated `kneeStatus` (`resolved` vs. `flat_within_noise` when the gain does not clear `±SE`).
6. **UI Engine Pills & Non-Pooling (Guardrails 1 & 5):** every curve card carries an explicit `Kinematic · Solid-OBB` or `3D Physics · MuJoCo` pill with a scope tooltip; never mix Tier-1 and Tier-2 points on one curve or ranking table.
