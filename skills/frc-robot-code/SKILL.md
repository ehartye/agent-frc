---
name: frc-robot-code
description: "Use when writing, building, testing, simulating or deploying WPILib robot code, choosing an autonomous routine in simulation, reading robot logs, or checking a robot project's toolchain."
---
# Robot code: write, build, test, simulate and reach the robot

Everything that runs is done by the robot-code library, `frc-dev-kernel` (its `frc_dev` command). This skill decides what to run, in what order, and what a result means. The project never depends on this plugin. The commands, receipts, outcomes and traps are in the [robot-code reference](../../docs/robot-code.md).

For swerve kinematics, module conversions or odometry, use the [swerve skill](../frc-swerve/SKILL.md). For driver and autonomous behavior, use the [modes skill](../frc-modes/SKILL.md).

Read the [grounding policy](../../docs/grounding.md). Start with the [learning brief](../../docs/briefs.md): `npm run brief -- --workflow robot-code --season YEAR --as-of YYYY-MM-DD`. It is optional scaffolding, not a substitute for reading the sources.

## 1. Set up

- Establish the WPILib, GradleRIO and JDK versions, and the vendor libraries, from the project's own files.
- Run `npm run setup:check -- --task robot-code --python PYTHON_EXECUTABLE --project PROJECT` from the plugin root. It checks the library imports, then relays the library's `doctor` for the project: the JDK against the version the project's build asks for, and warnings. Act on every warning before trusting a build. Install or update the library only with the owner's agreement, using the command the report gives.
- Set `JAVA_HOME` to the JDK the project needs for every later command.

## 2. Change the code

1. Trace inputs, units, subsystem state, command ownership and cleanup before changing anything.
2. Write a test that names the failure it catches, and a control that shows it can fail. Run it on the old code (it fails) and on the change (it passes).
3. Exercise timeout, interruption, disable and invalid-input paths before tuning.
4. For simulated sensors, read the [rotating observation and fault-transition checks](../../docs/planar-observation.md): body-frame observations need the rotational transport term, and a fault changes actuator policy while the plant keeps integrating forces.

## 3. Build, test and simulate, cheapest first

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
