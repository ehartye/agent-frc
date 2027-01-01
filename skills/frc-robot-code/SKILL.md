---
name: frc-robot-code
description: "Fix or implement robot code, including sensor, localization and control bugs. Build the WPILib program, run its tests or run desktop simulation. Retrieve robot logs or handle owner-authorized deployment. When the requested result is fault isolation, Troubleshoot leads and Robot Code retrieves supporting logs."
---
# Robot code: write, build, test, simulate and reach the robot

Everything that runs is done by the robot-code library, `frc-dev-kernel` (its `frc_dev` command). This skill decides what to run, in what order, and what a result means. The project never depends on this plugin. The commands, receipts, outcomes and traps are in the [robot-code reference](../../docs/robot-code.md).

Use this workflow for a requested code change, build, test or simulation. This includes fixes informed by diagnostic logs. Use [Modes](../frc-modes/SKILL.md) for expected driver and autonomous behavior, [Vision](../frc-vision/SKILL.md) for camera capture times, frame transforms and fusion, and [Swerve](../frc-swerve/SKILL.md) for wheel, module and gyro kinematics, conversions and odometry. Settle any requested design decisions before implementing them.

When the requested result is fault isolation, [Troubleshoot](../frc-troubleshoot/SKILL.md) leads and this workflow retrieves any supporting robot logs. For a readiness-only question, use [Setup](../frc-setup/SKILL.md). A Field Lab rehearsal compares match strategies in the [Strategy workflow](../frc-season-meta/SKILL.md). WPILib desktop simulation runs the robot program.

Read the [grounding policy](../../docs/grounding.md). Start with the [learning brief](../../docs/briefs.md): `npm run brief -- --workflow robot-code --season YEAR --as-of YYYY-MM-DD`. It is optional scaffolding, not a substitute for reading the sources.

Use [Test Strategy](../frc-test-strategy/SKILL.md) when the request is to decide what to verify, and [Project CI](../frc-project-ci/SKILL.md) when the request is to schedule project-owned checks on a runner.

## 1. Set up

- Establish the WPILib, GradleRIO and JDK versions, and the vendor libraries, from the project's own files.
- Ingest the CAD-to-code handoff contract (`agent-frc/detailed-handoff@1`) into `robot-code/detailed-handoff.json` before coding constants or transforms: run `npm run robot-code:seed -- --from-detailed ID` from an effective detailed design, or `npm run robot-code:seed -- --standalone --drivetrain swerve|differential|mecanum --design-name "NAME"` to iterate standalone before CAD freezes. Check cross-phase advisory sync with `npm run handoff:status`, and open a structured kickback with `npm run phase:return -- --from-phase robot-code --to-phase detailed-design ...` if code or simulation exposes a geometry or datum mismatch. See [Transfer CAD measurements into a simulation](../../docs/cad-code-io.md).
- Run `npm run setup:check -- --task robot-code --project PROJECT` from the plugin root (defaults to the unified managed runtime; pass `--python PYTHON_EXECUTABLE` to check a project venv). It checks the library imports, then relays the library's `doctor` for the project: the JDK against the version the project's build asks for, and warnings. Act on every warning before trusting a build. Install or update the library only with the owner's agreement, using the command the report gives.
- Set `JAVA_HOME` to the JDK the project needs for every later command.

## 2. Change the code

1. Trace inputs, units, subsystem state, command ownership and cleanup before changing anything.
2. Write a test that names the failure it catches, and a control that shows it can fail. Run it on the old code (it fails) and on the change (it passes).
3. Exercise timeout, interruption, disable and invalid-input paths before tuning.
4. For simulated sensors, read the [rotating observation and fault-transition checks](../../docs/planar-observation.md): body-frame observations need the rotational transport term, and a fault changes actuator policy while the plant keeps integrating forces.

For a mode-transition fix, verify cancellation and cleanup with a project-owned test or harness that exercises both modes in one run. Run the requested simulation at its supported level and report any missing transition evidence. Separate one-mode runs show how each mode behaves on its own.

## 3. Build, test and simulate, cheapest first

Run the requested checks. When verifying a build and test request, report those results. Use the simulation steps when the task includes desktop behavior or asks for simulation.

1. `python -m frc_dev build PROJECT`, then `python -m frc_dev test PROJECT`. Use `--rerun` when the receipt says `fromEarlierRun`.
2. `python -m frc_dev sim PROJECT --mode disabled --restore`: the program starts at all.
3. `--mode teleop --station red1 --restore`.
4. Each autonomous routine on both alliances: `--mode auto --station red2 --expect-motion --restore`, then a blue station. Mirroring faults show on one alliance only. With a `SendableChooser`, pick the routine with `--choose "CHOOSER=OPTION"`; a project that picks routines with its own code cannot be driven to another routine here: say so, and do not edit its default to get around it.
5. Read each receipt: outcome, errors with stack frames, loop overruns, tracked files the simulation changed, and the data-log motion. `stood-still`, `no-pose`, `no-data-log` and `not-chosen` are findings, never a pass.

## 4. Reach the robot

Follow the [robot-operations guardrail](../../docs/robot-code.md#robot-operations): build, test, simulate, find a robot and read its logs freely. Deploy only when the owner asks, naming the team number and the commit.

- `python -m frc_dev robot discover PROJECT` finds the robot with the project's own deploy target.
- `python -m frc_dev robot pull-logs ADDRESS --to FOLDER --newest N` copies logs, reading only, and summarizes each. `python -m frc_dev log FILE_OR_FOLDER` summarizes any log.
- `python -m frc_dev robot deploy PROJECT --confirm TEAM` only on the owner's request. It refuses a wrong team number and uncommitted changes; never pass `--allow-dirty` unless the owner asks for it.
- Never enable, disable or drive a robot, and never change its firmware or operating system: people do that.

## 5. Report

- State the test level reached: compile, unit test, headless simulation, or a supervised robot test. Never claim a later level from an earlier one; a simulation is not a robot test.
- Record each command and its receipt's outcome separately from proposed tests and recommendations.
- For each material claim, give its source and version, and say what is not verified.
