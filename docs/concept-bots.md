# Describe and rehearse a concept bot

A concept bot is one candidate robot for conceptual design, written as one JSON document. It records the body, the drivetrain (`swerve` by default, or `differential`/`tank`, `mecanum`, or `other`), the faces that pick pieces up and the outputs that place or shoot them. Every number carries a label and a basis. The Field Lab then drives the robot the way that robot would drive. It accelerates, rotates, acquires only through its declared input faces and scores only from poses its outputs can reach.

The project owns each document. The plugin ships only invented examples: [a turret shooter](../examples/concept-bots/turret-shooter.json), [a fixed shooter](../examples/concept-bots/fixed-shooter.json) and [a front-intake placer](../examples/concept-bots/front-intake-placer.json). Replace every number in them with the team's own evidence or a labelled assumption.

## Format and units

The schema is `frc-design-kernel/concept@1`. Every dimensioned quantity carries its own authored `unit` (Pattern 1, matching the kernel's game model): rules and field dimensions can be written in `in`, `ft`, `lb`, or `ft/s`, while mechanism dimensions can use `mm`, `kg`, or `m/s`. All quantities normalize immediately to exact SI (`m`, `kg`, `m/s`, `m/s2`, `deg`, `deg/s`, `s`, `pieces`, `1`) on load while preserving authored units for reports. Plan angles are measured counterclockwise from +x. A face is `front`, `back`, `left` or `right`. Each face turns its normal 0°, 180°, +90° or −90° from the robot heading. The validator rejects any field the format does not define.

Every physical number is one of two shapes:

| Shape | JSON | Use |
| --- | --- | --- |
| Quantity | `{"value": 15, "unit": "ft/s", "label": "assumed", "basis": "…"}` | One value with its authored unit |
| Range | `{"min": 5.5, "max": 10.0, "unit": "m/s", "label": "assumed", "basis": "…"}` | A band. `min` must not exceed `max`. A fixed value is `min == max` |

`label` is `required` (a rule or a team decision), `assumed` (a placeholder or an estimate) or `observed` (measured on hardware or in a test). `basis` states where the number came from. Adjustable elevation and turret ranges pair with sibling `elevationSlew` and `turretSlew` quantities in `deg/s`.

## Fields

| Field | Contents |
| --- | --- |
| `schema`, `id`, `name`, `basis` | `frc-design-kernel/concept@1`. A lower-case slug ID, display name, and concept basis |
| `body` | `frameLength`, `frameWidth`, `bumper`, `stowedHeight`, `maxHeight` (not below stowed height), `maxReach` beyond the frame perimeter, optional `groundClearance`, optional `frameProfile` ([frame profile](frame-profile.md)), and optional `bellyPackaging` (`"standard"` default or `"between-modules"`; `"between-modules"` requires `drive.type: "swerve"`, `frameLength >= 0.50 m`, and `frameWidth >= 0.50 m` to lower a central bay between the four corner `0.145 × 0.145 m` swerve modules up to `groundClearance + 0.115 m`) |
| `mass` | An optional range or scalar (`lb` or `kg`). See [Mass and physical design checks](#mass-and-physical-design-checks) |
| `drive` | Optional `type` (**defaults to `"swerve"`**; supported values: `swerve`, `differential`, `tank` alias of `differential`, `mecanum`, `other` holonomic fallback with advisory) plus `topSpeed`, `accel`, `rotation`, and optional `strafeSpeed` (allowed only on `mecanum`/`other`; defaults to `0.80 × topSpeed` on `mecanum`, rejected on `swerve`/`differential`/`tank`) |
| `inputs[]` | Each has `id`, `face`, optional `mount` (`"under-bumper"` or `"over-bumper"`; defaults to `"under-bumper"` when `extension == 0`, else `"over-bumper"`; `"under-bumper"` is rejected when `extension > body.bumper`), `width` (must fit the bumpered face), `extension` beyond the bumper, `pieces[]`, `headingTolerance`, `acquireHeight`, `secondsPerPiece`, and `requiresStop` |
| `storage` | `capacity` (a `pieces` quantity per piece type), `transferTime` (`s`), optional `bumperContainment` (`boolean`, default `false`, modeling a two-tier hopper with an upper tray extending over the bumper band above `bumper_top + 0.004 m` while respecting `rear-chamfer`), and optional `expandedHeight` (`stowedHeight <= expandedHeight <= maxHeight`) and `expandedReach` (`0 <= expandedReach <= maxReach`) for deployable or netted hoppers. Every piece type a port handles needs a capacity |
| `outputs[]` | Each has `id`, `face` (single face) or `faces` (`1..2` distinct faces; `face` optional when `faces` is given, defaulting to `faces[0]`, and required to equal `faces[0]` when both are supplied; still counts as one output port), `kind` (`place` or `ranged`), `pieces[]`, `secondsPerPiece`, `requiresStop`, and `successFraction` (`unit: "1"`) |
| `outputs[].place` | `standOff`, `headingTolerance`, and `releaseHeight` |
| `outputs[].ranged` | `releaseHeight`, `launchSpeed`, `elevation`, optional `elevationSlew`, optional `turret` (including 0) + `turretSlew`, `aimTolerance`, and optional `firesWhileMoving` (`{maxRobotSpeed, successFraction}`) |
| `concurrency` | Optional `{intakeWhileScoring: true|false}` |
| `endgame` | Optional `{climbTime, reachHeight?, targetKey?}` |

Port IDs are unique across inputs and outputs. The validator stops at the first problem and names its field path, for example `drive.topSpeed: is required.`

## Validity ranges

Each number must lie inside its range. Capacities are whole numbers. These ranges are wide on purpose. They reject a typing error and mark the open side of a premise, and they are not design advice.

| Field | Range |
| --- | --- |
| `body.frameLength`, `body.frameWidth` | 0.025 to 7.62 m (1 to 300 in) |
| `body.bumper` | 0 to 0.305 m (0 to 12 in) |
| `body.stowedHeight`, `body.maxHeight` | 0.025 to 7.62 m (1 to 300 in) |
| `body.maxReach` | 0 to 7.62 m (0 to 300 in) |
| `mass` | 0 to 226.8 kg (0 to 500 lb) |
| `drive.topSpeed` | 0.025 to 12.7 m/s (1 to 500 in/s) |
| `drive.strafeSpeed` *(optional, `mecanum`/`other`; applied anisotropically on `mecanum`)* | 0.025 to 12.7 m/s (1 to 500 in/s) |
| `drive.accel` | 0.025 to 50.8 m/s² (1 to 2000 in/s²) |
| `drive.rotation` | 1 to 2000 deg/s |
| `inputs[].width` | 0.025 to 7.62 m (1 to 300 in) |
| `inputs[].extension`, `inputs[].acquireHeight` | 0 to 7.62 m (0 to 300 in) |
| `inputs[].headingTolerance` | 0 to 180 deg |
| `inputs[].secondsPerPiece`, `outputs[].secondsPerPiece` | 0.01 to 60 s |
| `storage.capacity.*` | 1 to 200 pieces, whole |
| `storage.transferTime` | 0 to 60 s |
| `storage.expandedHeight` *(optional)* | `body.stowedHeight` to `body.maxHeight` (within 0.025 to 7.62 m) |
| `storage.expandedReach` *(optional)* | 0 to `body.maxReach` (within 0 to 7.62 m) |
| `outputs[].successFraction`, `outputs[].ranged.firesWhileMoving.successFraction` | 0 to 1 |
| `outputs[].place.standOff`, `outputs[].place.releaseHeight`, `outputs[].ranged.releaseHeight` | 0 to 7.62 m (0 to 300 in) |
| `outputs[].place.liftRate` *(optional)* | 0.05 to 12.0 m/s (`m/s`, `ft/s`, `in/s`); adds `max(0, targetZ - stowedHeight) / liftRate` to placement dwell |
| `outputs[].place.headingTolerance`, `outputs[].ranged.aimTolerance` | 0 to 180 deg |
| `outputs[].ranged.launchSpeed` | 0.025 to 50.8 m/s (1 to 2000 in/s) |
| `outputs[].ranged.elevation` | −90 to 90 deg |
| `outputs[].ranged.turret` | −180 to 180 deg |
| `outputs[].ranged.elevationSlew`, `outputs[].ranged.turretSlew` | 1 to 5000 deg/s |
| `outputs[].ranged.firesWhileMoving.maxRobotSpeed` | 0.025 to 12.7 m/s (1 to 500 in/s) |
| `endgame.climbTime` | 0.1 to 60 s |
| `endgame.reachHeight` | 0 to 7.62 m (0 to 300 in) |

## Default swerve bounds

Start a drive from these bounds when the team has no module, gearing or current limit yet. Label each value `assumed` and cite these sources in its basis. Replace the bounds with the project's own module, gear ratio, wheel and current limits as soon as those are chosen.

| Field | Bound | What it stands for |
| --- | --- | --- |
| `drive.topSpeed` | 10–20 ft/s (3.0–6.1 m/s) | About 80% of the free speed of current purchased modules |
| `drive.accel` | 3.8–10.2 m/s² (150–400 in/s²) | Above the planners' gentle path defaults and below the traction limit, once current limits apply |
| `drive.rotation` | 180–540 deg/s | The rotation caps shipped in planners and library examples |

**Top speed.** Purchased modules reach roughly 12.5 to 25 ft/s free speed, depending on the module, the ratio and the motor. See the manufacturers' ratio options: [SDS MK4i](https://www.swervedrivespecialties.com/products/mk4i-swerve-module), [SDS MK4n](https://www.swervedrivespecialties.com/products/mk4n-swerve-module), [REV MAXSwerve gear ratio kit](https://www.revrobotics.com/rev-21-3008/), [WCP Swerve X2](https://docs.wcproducts.com/welcome/gearboxes/wcp-swerve-x2/general-info/ratio-options), [WCP Swerve X2S](https://docs.wcproducts.com/welcome/gearboxes/wcp-swerve-x2s/general-info/ratio-options) and [Thrifty Swerve](https://www.thethriftybot.com/products/thrifty-swerve). Motor free speeds come from [WCP's brushless motor data](https://docs.wcproducts.com/welcome/frc-build-system/electronics-and-pneumatics/brushless-motors) and [REV's motor comparison](https://docs.revrobotics.com/brushless/neo/compare). Choreo recommends about 80% of free speed as a usable maximum ([Choreo robot configuration](https://choreo.autos/document-settings/robot-configuration/)). PathPlanner asks for the true maximum speed under load ([PathPlanner robot config](https://pathplanner.dev/robot-config.html)). Eighty percent of 12.5–25 ft/s is 10–20 ft/s.

**Acceleration.** Traction limits acceleration to the wheel friction coefficient times g ([Choreo theoretical panel](https://raw.githubusercontent.com/SleipnirGroup/Choreo/717f5f151b1a644a7ca6f6e41886e8d152752482/src/components/config/robotconfig/TheoreticalPanel.tsx)). The planners' default coefficients are 1.2 ([PathPlanner defaults](https://raw.githubusercontent.com/mjansen4857/pathplanner/e02bbf3176588166e8fe5192ab8dea85f6d62f7a/lib/util/prefs.dart)) and 1.5 ([Choreo defaults](https://raw.githubusercontent.com/SleipnirGroup/Choreo/717f5f151b1a644a7ca6f6e41886e8d152752482/src/document/RobotConfigStore.ts)), which give about 460–580 in/s². Current limits cut the deliverable torque well below that ([CTRE current limits](https://v6.docs.ctr-electronics.com/en/stable/docs/hardware-reference/talonfx/improving-performance-with-current-limits.html)). The path defaults of 3 m/s² (about 118 in/s²) sit below the bound: PathPlanner's defaults above, and the [WPILib swerve controller example](https://raw.githubusercontent.com/wpilibsuite/allwpilib/v2026.2.1/wpilibjExamples/src/main/java/edu/wpi/first/wpilibj/examples/swervecontrollercommand/Constants.java).

**Rotation.** The [WPILib swerve example](https://raw.githubusercontent.com/wpilibsuite/allwpilib/v2026.2.1/wpilibjExamples/src/main/java/edu/wpi/first/wpilibj/examples/swervebot/Drivetrain.java) caps rotation at half a turn per second (180 deg/s). The [CTRE Phoenix 6 swerve example](https://raw.githubusercontent.com/CrossTheRoadElec/Phoenix6-Examples/b5d4978b3ee59bf463dc19281648ed06a2d74190/java/SwerveWithPathPlanner/src/main/java/frc/robot/RobotContainer.java) caps it at three quarters of a turn (270 deg/s). The PathPlanner defaults above cap it at 540 deg/s. These are drivability caps, below what the wheels could reach.

### Differential/tank and mecanum starting bounds & trade-offs

Four-module swerve remains the default drivetrain for a new robot unless the project or historical archetype calls for another architecture. When comparing `differential` (`tank` is an accepted alias; authored value is preserved while simulation and lowering treat it as `differential`) or `mecanum` candidates, label starting bounds `assumed` and replace them with the project's own motor, gearbox, wheel, and current limits as soon as those are selected.

| Drive type | Starting bounds (`assumed`) | Trade-offs & advisories |
| --- | --- | --- |
| `differential` / `tank` | `topSpeed` 10–18 ft/s (3.0–5.5 m/s); `accel` 3.0–8.5 m/s² (118–335 in/s²); `rotation` 180–450 deg/s; no `strafeSpeed` (rejected by schema) | Lower part count, simpler wiring/controls, and strong straight-line pushing with a 6-wheel drop-center chassis. Nonholonomic skid-steer cannot strafe: `left`/`right` input ports or fixed (non-turret) output ports trigger a non-blocking `drivetrainAdvisories[]` warning because the robot must drive longitudinally and pivot on approach. |
| `mecanum` | `topSpeed` 10–16 ft/s (3.0–4.9 m/s); `strafeSpeed` defaults to `0.80 × topSpeed` when omitted (typically 0.65–0.85× due to 45° roller geometry and slip); `accel` 2.5–7.0 m/s² (98–276 in/s²); `rotation` 180–420 deg/s | Holonomic translation with lower mechanical cost than swerve, but reduced lateral traction, anisotropic acceleration, and sensitivity to bumps or side pushing. Triggers a non-blocking `drivetrainAdvisories[]` reminder to verify crabbed-ramp slip and lateral defense pushing in Tier-2 `physics3d`. |
| `other` | Uses the project's own bounds; optional `strafeSpeed` accepted by schema (simulation uses isotropic `topSpeed`) | Preserves the concept label while falling back to holonomic swerve kinematics and 3D dynamics, emitting a non-blocking `drivetrainAdvisories[]` note. |

`drive.strafeSpeed` is rejected on `swerve` (isotropic holonomic) and `differential`/`tank` (nonholonomic), and is applied anisotropically only on `mecanum` (`other` falls back to isotropic `topSpeed`). On `concept:promote`, lowering builds matching non-floating chassis solids and drive keys (`4` `module_*` pods with `swerve_drive` for `swerve` or `drivetrain` for `other`, `6` `wheel_*` solids with `differential_drive` for `differential`/`tank`, and `4` `mecanum_*` solids with `mecanum_drive` for `mecanum`).

## Choose serial indexing vs. a bulk hopper

Pick the storage regime from the game's native possession rules, piece geometry, and supply density before CAD. Storage claims change `body.stowedHeight`, route eligibility, unload bottlenecks, launcher clearance, and loaded drive mass.

| Dimension | Controlled serial indexer (`1–2` pieces) | Bulk open/agitated hopper (`3+` pieces) |
| --- | --- | --- |
| When to use | Possession capped at 1–2 pieces, or pieces require strict orientation through transfer | Rules allow multi-piece or unlimited carrying and floor/station supply density rewards batch cycling |
| Envelope & route trade-off | Narrow channel leaves frame space free for low pivots, elevators, climbers, and bracing | Volume sets `stowedHeight` × footprint; compare a low-ceiling hopper clearing low underpasses against a tall high-capacity hopper on open routes |
| Capacity bound | Fix `storage.capacity.*` to the rule cap or controlled slot count (`1–2`) | Size from `(stowedHeight - groundClearance) * frameLength * frameWidth` for rigid hoppers, or declare `storage.expandedHeight` / `storage.expandedReach` for deployable or netted hoppers; pass `limits.capacityChecks` and `unobstructedCapacityOk` instead of picking round guesses. Note the **dynamic loaded transit height** trade-off: an expanded hopper raises capacity while carrying pieces, which can force loaded trips onto open routes instead of low overhead underpasses |
| Cycle bottleneck | Keep `storage.transferTime` short and focus on transit and placement dwell | Sweep `storage.capacity.*` jointly with unload/singulation cadence (`outputs[].secondsPerPiece` — wide/multi-stream launchers or low banking ports vs. single-stream turrets) and active scoring windows |
| Self-clearance | Confirm narrow throat clears moving pivots and frame rails | Co-budget wall height, `releaseHeight`, `turret` sweep, minimum launch elevation, and climber mast keep-out so `limits.launcherClearance` passes with zero self-hits |
| Promotion carry-over | Transfer controlled piece orientation and port timings | Carry `storage.capacity.*` as a North Star premise and include full-load `capacity * pieceMassKg` in loaded drive mass (`movingKg`) via `concept:promote` |

When a field mixes low overhead passages with open routes and supports multi-piece carrying, include both a low-ceiling hopper candidate and a taller high-capacity candidate in `concept:study` under matched clocks, stock, and peer rosters before choosing an architecture.

## Mass and physical design checks

Give `massLb` its own project basis. Treat an estimated range as a design budget. When the game supplies a single applicable inspection accounting limit, the native screen can propose 75–95% of that limit as an assumed starting range. Narrow it as component and assembly evidence becomes available.

Use exact kernel field copies for openings and placement surfaces. Give the project’s pose, face, release height and launch assumptions. The two-tier rehearsal (kinematic and 3D MuJoCo) follows the physical pickup, retention, placement or passage. The kernel evaluates each resulting observation. A missing geometric witness leaves the associated finding open. Confirm close clearances and actual launches in the receiving design trials.

## Screen a concept against native robot limits

Run from the project root with the prepared game runtime. Use the same installed season, kernel revision, event IDs and reading as the team's accepted rules basis. For an invented exercise, use `--snapshot path/to/native-snapshot.json` in place of `--season`. Repeat `--event ID` for each event kind in scope and give `--reading ID` when the rules basis selects a modeled reading. The report carries the revision, game edition, event context and available readings.

```sh
node "<plugin>/scripts/concept-check.mjs" concept.json --season SEASON_ID \
  --kernel-revision KERNEL_SHA --claims project-claims.json --coverage claim-coverage.json
```

`project-claims.json` contains the kernel's native Claim array. Use `python -m game_model explain Claim` with the prepared interpreter to see each field and accepted values. Supply the basis, kind of measurement, units, reference, counting scope, exclusions and times that the team can support. For measurements attributed to particular instances, use native `copy` names. Omit `--claims` to see what remains open before the team has observations. Concept dimensions and budget ranges are design estimates. Use sourced measurements separately for inspection.

Use `claim-coverage.json` to name the exact native rule, reading and zero-based claim indices covered by a source. This invented example cites a single inspection observation:

```json
[
  {
    "rule": "limit.mass",
    "reading": null,
    "claims": [0],
    "basis": "Scale record M-04 covers the assembled robot at inspection with the battery removed."
  }
]
```

Use `reading: null` for the base reading (or for seasons with only named modeled readings, where `reading: null` applies across every named reading). Add `events` for the exact event kinds observed, `conditions` for the zero-based indices of native conditions the source establishes, and `copies` to list each applicable named copy. Cite the observation or calculation that establishes the scope in `basis`. Claims need explicit times for time-scoped coverage. Compare claim windows and coverage with the actual rule. For example, an opening-only height observation can return a native numeric `PASS` while the later phase or zone coverage remains `open`.

Read `limits.designIntent` for direct screening of the concept bot's own `body` (`frameLength`, `frameWidth`, `stowedHeight`, `maxHeight`, `maxReach`) and `mass` against the native perimeter, starting/in-play height, extension, and inspection mass limits—even before `--claims` are supplied. Read `limits.capacityChecks` for physical volumetric capacity screening of `storage.capacity.*` against the active envelope volume (reporting `stowedTheoreticalMax` and `stowedRealisticMax` for the stowed chassis plus `theoreticalMax`, `realisticMax`, and `expanded` when `storage.expandedHeight` or `storage.expandedReach` is declared, deducting the four corner `0.145 × 0.145 m` swerve modules up to `groundClearance + 0.115 m` when `body.bellyPackaging` is `"between-modules"`, and adding the upper perimeter bumper-wall tray volume above `bumper_top + 0.004 m` respecting `rear-chamfer` when `storage.bumperContainment` is `true`) and the game piece's actual solid volume and narrowest dimension. Read `limits.launcherClearance` for turret rotation sweep, lowest-elevation projectile clearance across the full yaw band, and unobstructed hopper capacity (`turretRotationClearOk`, `launchClearanceOk`, `unobstructedCapacityOk`, `blockedYawRangesDeg`, `obstructingStructures`, `hopperPanelsM`, and `turretMountM`) whenever a concept combines a ranged launcher or turret with a hopper or climber mast (`concept:check` exits `0` when valid and `feasible`, `1` when valid JSON fails a physical limit, volumetric capacity check, or launcher self-clearance check while still printing full structured JSON, and `2` on invalid input/arguments). Read `limits.reply` for each native finding, margin and detail, and `limits.coverage` for the evidence that supports it or what the team still needs. Inspectors and referees retain judgment where the finding calls for it. A supported inspection accounting limit can supply an `assumed` 75–95% project mass budget with its native scope cited. A proposed budget goes in the design premise, with measured inspection evidence recorded as a Claim separately.

## Rehearse it in the Field Lab

Pass each candidate to the team Field Lab. The robot-card selector applies its compiled dimensions, drivetrain model and compatible ports to that roster slot and resets playback to the opening state.

```sh
node "<plugin>/scripts/concept-rehearsal.mjs" match --scenario kickoff/team-scenario.json --swap-bot B1=turret.json --mode physics3d --pack-viewer kickoff/field-lab
```

Choose the same focal slot and task for each trial. Use the [concept study](concept-study.md) for paired samples and sweeps. The trace records the concept digest, port choice, piece custody, physical evidence and exact referee result. Keep rates provisional until measured in the receiving experiment.

## What the model leaves out

- `concurrency.intakeWhileScoring` is recorded for preliminary design but has no effect in the version 1 rehearsal, because a robot runs one leg at a time.
- Ballistic lead solving is drag- and spin-free (Tier-2 `physics3d` models full 3D MuJoCo contact with rims, bounded station interiors, sloped aprons, ramps, obstacles, and rolling pieces; confirm aerodynamic drag and shooter spin in physical bench trials).
- One success fraction per port, plus one while moving. Accuracy does not vary with range.
- No input trajectory and no piece orientation at pickup. Acquisition is modelled by face, heading tolerance, mouth geometry and `acquireHeight`.
- Mass is a budget only in Tier-1 kinematic mode and does not include wheel-slip traction or battery sag models.
- Kinematic collision while rotating is conservative; Tier-2 `physics3d` uses continuous 3D OBB/mesh contact.
- Motion is optimistic. Acceleration follows a trapezoid with no battery sag or worn-carpet slip curve. On `swerve`, Tier-1 rotation runs independently of translation, although a real swerve at top speed has less wheel speed left to turn, so fast turning sprints come out too quick.
- Drivetrain models cover both tiers: `swerve` (and `other` as a holonomic fallback with advisory) uses isotropic holonomic Tier-1 kinematics and 4 corner `azimuth`+`spin` MuJoCo modules (`swerve_drive`); `differential`/`tank` uses nonholonomic skid-steer Tier-1 kinematics (zero body-frame lateral velocity, bidirectional forward/reverse selection, in-place pivot above 55° heading error, coupled linear/angular demand) and a 6-wheel drop-center (`2 mm` middle-axle drop) fixed-axle MuJoCo chassis (`differential_drive_3d`); `mecanum` uses anisotropic 4-wheel X-mecanum Tier-1 kinematics (`vx_max = topSpeed`, `vy_max = effective strafeSpeed`, coupled translation/rotation saturation budget, anisotropic acceleration) and 4 corner 45°-roller `ball`-jointed MuJoCo wheel spheres (`mecanum_drive_3d`). Remaining limits include side-face pivot dwell on `differential`/`tank`, crabbed-ramp slip and lateral defense pushing on `mecanum` (verify in `physics3d` and physical tests), and planar perimeter acquisition faces (`front`, `back`, `left`, `right`; underbody and top acquisition faces are not modelled). Robot-to-robot OBB pushing/collisions, dynamic parabolic ballistic shot occlusion with high-arc re-solve and close-contact aim perturbation (attenuated on turrets), and modular defense (`corridor_warden`, `source_denier`, `pin_and_release`, `shot_blocker`, `defend_zone`) are modelled in both rehearsal tiers.

Every number is a premise to test. A concept that wins on assumed numbers has only shown which assumptions to measure first.
