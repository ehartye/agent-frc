# Describe and rehearse a concept bot

A concept bot is one candidate robot for conceptual design, written as one JSON document. It records the body, the swerve drive, the faces that pick pieces up and the outputs that place or shoot them. Every number carries a label and a basis. The Field Lab then drives the robot the way that robot would drive. It accelerates, rotates, acquires only through its declared input faces and scores only from poses its outputs can reach.

The project owns each document. The plugin ships only invented examples: [a turret shooter](../examples/concept-bots/turret-shooter.json), [a fixed shooter](../examples/concept-bots/fixed-shooter.json) and [a front-intake placer](../examples/concept-bots/front-intake-placer.json). Replace every number in them with the team's own evidence or a labelled assumption.

## Format and units

The schema is `agent-frc/concept-bot@1`. Units are inches, seconds and degrees, as in the field rehearsal. Plan angles are measured counterclockwise from +x. A face is `front`, `back`, `left` or `right`. Each face turns its normal 0°, 180°, +90° or −90° from the robot heading. The validator rejects any field the format does not define.

Every physical number is one of two shapes:

| Shape | JSON | Use |
| --- | --- | --- |
| Quantity | `{"value": 180, "label": "assumed", "basis": "…"}` | One value |
| Range | `{"min": 200, "max": 400, "label": "assumed", "basis": "…"}` | A band. `min` must not exceed `max`. A fixed value is `min == max` |

`label` is `required` (a rule or a team decision), `assumed` (a placeholder or an estimate) or `observed` (measured on hardware or in a test). `basis` states where the number came from. An elevation or turret range also carries `slewDegS`, a quantity. An adjustable range needs `slewDegS`. A fixed one can give `null` or omit it.

## Fields

| Field | Contents |
| --- | --- |
| `schema`, `id`, `name`, `basis` | The schema string. An ID of letters, digits, dot, dash or underscore. A name. Where the concept came from |
| `body` | `frameLengthIn`, `frameWidthIn`, `bumperIn`, `stowedHeightIn`, `maxHeightIn` (not below the stowed height) and `maxReachIn`, the greatest extension beyond the frame perimeter. An optional `frameProfile` uses the [frame profile](frame-profile.md) kinds |
| `massLb` | An optional range in pounds. See [Mass is a range](#mass-is-a-range) |
| `drive` | `type: "swerve"` plus `topSpeedInS`, `accelInS2` and `rotationDegS`. Version 1 admits only swerve |
| `inputs[]` | Each has `id`, `face`, `widthIn` (it must fit the bumpered face), `extensionIn` beyond the bumper, `pieces[]`, `headingToleranceDeg`, `acquireHeightIn {min,max}`, `secondsPerPiece` and `requiresStop` |
| `storage` | `capacity`, a quantity for each piece type, and `transferS`, the time from acquisition until the piece is ready at an output. Every piece type a port handles needs a capacity |
| `outputs[]` | Each has `id`, `face`, `kind` (`place` or `ranged`), `pieces[]`, `secondsPerPiece`, `requiresStop` and `successFraction`, the share of releases that score |
| `outputs[].place` | `standOffIn {min,max}` from the face to the target, `headingToleranceDeg` and `releaseHeightIn {min,max}` |
| `outputs[].ranged` | `releaseHeightIn` and `launchSpeedInS {min,max}`. `elevationDeg {min,max,slewDegS}`. `turret`: `null`, or `{min,max,slewDegS}` in degrees from the face normal, with travel that includes 0. `aimToleranceDeg`. `firesWhileMoving`: `false`, or `{maxRobotSpeedInS, successFraction}`, whose fraction replaces the port's own while the robot moves. An output with `requiresStop: true` must set `firesWhileMoving` to `false` |
| `concurrency` | `intakeWhileScoring`, true or false. It is recorded for preliminary design; the version 1 rehearsal does not use it (see [What the model leaves out](#what-the-model-leaves-out)) |
| `endgame` | Optional endgame capability: `enabled` (`true` or `false`), `target` (native field target key), `climbS` (quantity, seconds), and `reachHeightIn` (quantity, inches) |

Port IDs are unique across inputs and outputs. The validator stops at the first problem and names its field path, for example `drive.topSpeedInS: is required.`

## Validity ranges

Each number must lie inside its range. Capacities are whole numbers. These ranges are wide on purpose. They reject a typing error and mark the open side of a premise, and they are not design advice.

| Field | Range |
| --- | --- |
| `body.frameLengthIn`, `body.frameWidthIn` | 1 to 300 |
| `body.bumperIn` | 0 to 12 |
| `body.stowedHeightIn`, `body.maxHeightIn` | 1 to 300 |
| `body.maxReachIn` | 0 to 300 |
| `massLb` | 0 to 500 |
| `drive.topSpeedInS` | 1 to 500 |
| `drive.accelInS2`, `drive.rotationDegS` | 1 to 2000 |
| `inputs[].widthIn` | 1 to 300 |
| `inputs[].extensionIn`, `inputs[].acquireHeightIn` | 0 to 300 |
| `inputs[].headingToleranceDeg` | 0 to 180 |
| `inputs[].secondsPerPiece`, `outputs[].secondsPerPiece` | 0.01 to 60 |
| `storage.capacity.*` | 1 to 50, whole |
| `storage.transferS` | 0 to 60 |
| `outputs[].successFraction`, `outputs[].ranged.firesWhileMoving.successFraction` | 0 to 1 |
| `outputs[].place.standOffIn`, `outputs[].place.releaseHeightIn`, `outputs[].ranged.releaseHeightIn` | 0 to 300 |
| `outputs[].place.headingToleranceDeg`, `outputs[].ranged.aimToleranceDeg` | 0 to 180 |
| `outputs[].ranged.launchSpeedInS` | 1 to 2000 |
| `outputs[].ranged.elevationDeg` | −90 to 90 |
| `outputs[].ranged.turret` | −180 to 180 |
| `outputs[].ranged.elevationDeg.slewDegS`, `outputs[].ranged.turret.slewDegS` | 1 to 5000 |
| `outputs[].ranged.firesWhileMoving.maxRobotSpeedInS` | 1 to 500 |
| `endgame.climbS` | 0.1 to 60 |
| `endgame.reachHeightIn` | 0 to 300 |

## Default swerve bounds

Start a drive from these bounds when the team has no module, gearing or current limit yet. Label each value `assumed` and cite these sources in its basis. Replace the bounds with the project's own module, gear ratio, wheel and current limits as soon as those are chosen.

| Field | Bound | What it stands for |
| --- | --- | --- |
| `topSpeedInS` | 120–240 in/s (10–20 ft/s) | About 80% of the free speed of current purchased modules |
| `accelInS2` | 150–400 in/s² (3.8–10.2 m/s²) | Above the planners' gentle path defaults and below the traction limit, once current limits apply |
| `rotationDegS` | 180–540 deg/s | The rotation caps shipped in planners and library examples |

**Top speed.** Purchased modules reach roughly 12.5 to 25 ft/s free speed, depending on the module, the ratio and the motor. See the manufacturers' ratio options: [SDS MK4i](https://www.swervedrivespecialties.com/products/mk4i-swerve-module), [SDS MK4n](https://www.swervedrivespecialties.com/products/mk4n-swerve-module), [REV MAXSwerve gear ratio kit](https://www.revrobotics.com/rev-21-3008/), [WCP Swerve X2](https://docs.wcproducts.com/welcome/gearboxes/wcp-swerve-x2/general-info/ratio-options), [WCP Swerve X2S](https://docs.wcproducts.com/welcome/gearboxes/wcp-swerve-x2s/general-info/ratio-options) and [Thrifty Swerve](https://www.thethriftybot.com/products/thrifty-swerve). Motor free speeds come from [WCP's brushless motor data](https://docs.wcproducts.com/welcome/frc-build-system/electronics-and-pneumatics/brushless-motors) and [REV's motor comparison](https://docs.revrobotics.com/brushless/neo/compare). Choreo recommends about 80% of free speed as a usable maximum ([Choreo robot configuration](https://choreo.autos/document-settings/robot-configuration/)). PathPlanner asks for the true maximum speed under load ([PathPlanner robot config](https://pathplanner.dev/robot-config.html)). Eighty percent of 12.5–25 ft/s is 10–20 ft/s.

**Acceleration.** Traction limits acceleration to the wheel friction coefficient times g ([Choreo theoretical panel](https://raw.githubusercontent.com/SleipnirGroup/Choreo/717f5f151b1a644a7ca6f6e41886e8d152752482/src/components/config/robotconfig/TheoreticalPanel.tsx)). The planners' default coefficients are 1.2 ([PathPlanner defaults](https://raw.githubusercontent.com/mjansen4857/pathplanner/e02bbf3176588166e8fe5192ab8dea85f6d62f7a/lib/util/prefs.dart)) and 1.5 ([Choreo defaults](https://raw.githubusercontent.com/SleipnirGroup/Choreo/717f5f151b1a644a7ca6f6e41886e8d152752482/src/document/RobotConfigStore.ts)), which give about 460–580 in/s². Current limits cut the deliverable torque well below that ([CTRE current limits](https://v6.docs.ctr-electronics.com/en/stable/docs/hardware-reference/talonfx/improving-performance-with-current-limits.html)). The path defaults of 3 m/s² (about 118 in/s²) sit below the bound: PathPlanner's defaults above, and the [WPILib swerve controller example](https://raw.githubusercontent.com/wpilibsuite/allwpilib/v2026.2.1/wpilibjExamples/src/main/java/edu/wpi/first/wpilibj/examples/swervecontrollercommand/Constants.java).

**Rotation.** The [WPILib swerve example](https://raw.githubusercontent.com/wpilibsuite/allwpilib/v2026.2.1/wpilibjExamples/src/main/java/edu/wpi/first/wpilibj/examples/swervebot/Drivetrain.java) caps rotation at half a turn per second (180 deg/s). The [CTRE Phoenix 6 swerve example](https://raw.githubusercontent.com/CrossTheRoadElec/Phoenix6-Examples/b5d4978b3ee59bf463dc19281648ed06a2d74190/java/SwerveWithPathPlanner/src/main/java/frc/robot/RobotContainer.java) caps it at three quarters of a turn (270 deg/s). The PathPlanner defaults above cap it at 540 deg/s. These are drivability caps, below what the wheels could reach.

## Mass and physical design checks

Give `massLb` its own project basis. Treat an estimated range as a design budget. When the game supplies a single applicable inspection accounting limit, the native screen can propose 75–95% of that limit as an assumed starting range. Narrow it as component and assembly evidence becomes available.

Use exact kernel field copies for openings and placement surfaces. Give the project’s pose, face, release height and launch assumptions. The planar rehearsal follows the physical pickup, retention, placement or passage. The kernel evaluates each resulting observation. A missing geometric witness leaves the associated finding open. Confirm close clearances and actual launches in the receiving design trials.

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

Use `reading: null` for the base reading. Add `events` for the exact event kinds observed, `conditions` for the zero-based indices of native conditions the source establishes, and `copies` to list each applicable named copy. Cite the observation or calculation that establishes the scope in `basis`. Claims need explicit times for time-scoped coverage. Compare claim windows and coverage with the actual rule. For example, an opening-only height observation can return a native numeric `PASS` while the later phase or zone coverage remains `open`.

Read `limits.reply` for each native finding, margin and detail, and `limits.coverage` for the evidence that supports it or what the team still needs. Inspectors and referees retain judgment where the finding calls for it. A supported inspection accounting limit can supply an `assumed` 75–95% project mass budget with its native scope cited. A proposed budget goes in the design premise, with measured inspection evidence recorded as a Claim separately.

## Rehearse it in the Field Lab

Pass each candidate to the team Field Lab. The robot-card selector applies its compiled dimensions, swerve drive and compatible ports to that roster slot and resets playback to the opening state.

```sh
node "<plugin>/scripts/kickoff.mjs" --scenario kickoff/team-scenario.json --concept turret.json --concept placer.json
```

Choose the same focal slot and task for each trial. Use the [concept study](concept-study.md) for paired samples and sweeps. The trace records the concept digest, port choice, piece custody, physical evidence and exact referee result. Keep rates provisional until measured in the receiving experiment.

## What the model leaves out

- `concurrency.intakeWhileScoring` is recorded for preliminary design but has no effect in the version 1 rehearsal, because a robot runs one leg at a time.
- No drag, spin or contact on release. Confirm flight and contact in the deciding physical trial.
- One success fraction per port, plus one while moving. Accuracy does not vary with range.
- No input trajectory and no piece orientation at pickup. Acquisition is modelled by face, heading tolerance, mouth geometry and `acquireHeightIn`.
- Mass is a budget only and never changes the motion.
- Collision while rotating is conservative: a turning robot occupies its whole circumscribed circle.
- Motion is optimistic. Acceleration follows a trapezoid with no traction or current model. Rotation runs independently of translation, although a real swerve at top speed has less wheel speed left to turn, so fast turning sprints come out too quick.
- Swerve only in version 1. Tank, mecanum, underbody and top acquisition faces, defence and pushing are not modelled.

Every number is a premise to test. A concept that wins on assumed numbers has only shown which assumptions to measure first.
