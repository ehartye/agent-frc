# Robot code reference

The [robot-code skill](../skills/frc-robot-code/SKILL.md) works through the robot-code library, [`frc-dev-kernel`](https://github.com/ehartye/frc-dev-kernel), a public, season-neutral Python library. The library runs things and reports them as JSON; this plugin decides what to run and what a result means. A robot project may pin the library in its own CI; it never depends on this plugin.

## Install

The unified managed runtime (`node scripts/check-environment.mjs --task game-model --prepare-game-runtime`, or `--refresh-runtime` to pull the latest `main`) installs `frc-dev-kernel[robot,nt]` automatically alongside the design kernel and converter packages (falling back to core `frc-dev-kernel` if an optional extra fails). For a standalone project virtual environment, you can still install it directly:

```sh
pip install --upgrade "frc-dev-kernel[robot,nt] @ git+https://github.com/ehartye/frc-dev-kernel"
```

Python 3.14. The library has no pinned version: its main branch is the release. The extras are optional: `nt` (pyntcore) for NetworkTables and choosing a routine in simulation, `robot` (paramiko) for reading logs off a robot. `npm run setup:check -- --task robot-code --project PROJECT` checks the unified managed runtime by default (or pass `--python PYTHON`) and runs the library's `doctor` on the project. Install or update only with the owner's agreement.

## Commands and receipts

Run each as `python -m frc_dev COMMAND`. Every output has a `format` name and a `generator` block (library version and commit, information only).

| Command | What it does | Format | Outcomes (exit code) |
|---|---|---|---|
| `doctor PROJECT [--expect-java N]` | The JDK (`java`, `javac`) against the Java version the project's build asks for; Docker; the project's files; `warnings` for setups that build wrongly without failing, such as Java sources with non-ASCII text and no source encoding before JDK 18 | `frc-dev/doctor@1` | always 0 |
| `build PROJECT`, `test PROJECT` | The project's own Gradle wrapper; compile errors with file and line; JUnit totals and each failing test | `frc-dev/build-receipt@1` | passed (0), failed (1), timeout (3), error (4) |
| `sim PROJECT --seconds S --mode M --station ST` | Headless `simulateJava` with a Driver Station stand-in; crashes with stack frames; loop overruns; tracked files the run changed (`--restore` puts back those clean before); what the robot did from its data log | `frc-dev/sim-receipt@1` | ran (0); crashed, exited, build-failed, stood-still, no-data-log, no-pose, not-chosen (1); error (4); did-not-start (5) |
| `sim ... --expect-motion` | Fails as `stood-still` when the watched pose never moved while enabled | | |
| `sim ... --choose "CHOOSER=OPTION"` | Picks a routine on a `SendableChooser` before enabling; the robot stays disabled until the chooser confirms it | | |
| `log FILE_OR_FOLDER` | Summarizes a data log: Driver Station modes, alliance station, how far each pose moved | `frc-dev/log-summary@1` | read (0), error (4) |
| `nt [--address A] [--prefix P]` | Reads NetworkTables from a running simulation or robot | `frc-dev/nt@1` | read (0), not-connected (1), error (4) |
| `robot discover PROJECT` | Finds the robot with the project's own GradleRIO discover task | `frc-dev/robot-receipt@1` | found (0), not-found (1), timeout (3), error (4) |
| `robot pull-logs ADDRESS --to FOLDER` | Copies `.wpilog` files over SFTP, reading only, then summarizes each | `frc-dev/robot-receipt@1` | pulled (0), failed (1), error (4) |
| `robot deploy PROJECT --confirm TEAM` | The project's own deploy, after the guardrail | `frc-dev/robot-receipt@1` | deployed (0), failed (1), refused (2), timeout (3), error (4) |

The robot commands carry `verifiedOnRobot: false` until a supervised run on a real robot confirms them.

## Robot operations

An agent may build, test and simulate robot code, find a robot and read its logs. It deploys only when the owner asks, naming the team number and the commit; the library refuses a deploy whose `--confirm` is not the project's team number, and refuses uncommitted changes unless `--allow-dirty`, which an agent passes only when the owner asks. Enabling, disabling and driving a robot stay with people at the Driver Station. Firmware and robot-image changes stay with people using the vendors' tools.

## Test levels

Compile, unit test, headless simulation and a supervised robot test are different states. Report the level reached and never claim a later one from an earlier one. A simulation that ran is not a routine that works: read the motion, and check both alliances.

## Known traps

- **Up-to-date tests.** Gradle skips the test task when nothing changed; the receipt then says `fromEarlierRun`. Use `--rerun`. Gradle does not treat files under `src/main/deploy/` as test inputs: after changing only those, run the project's `cleanTest` as well.
- **Simulation writes into the project.** Some programs rewrite tracked files while simulating. Use `--restore`, and never commit what a simulation wrote.
- **Java source encoding.** Before JDK 18 the compiler reads sources in the system's default encoding; on Windows a non-ASCII character compiles into different text. `doctor` warns; the fix is `tasks.withType(JavaCompile).configureEach { options.encoding = 'UTF-8' }` in the project's build.
- **PathPlanner settings work together.** PathPlanner treats the current a drive motor draws at the "true max drive speed" as friction. A top speed and a current limit that leave no torque make it plan zero acceleration: every routine stands still while the simulation still runs. `--expect-motion` catches it.
- **A path that ends moving.** PathPlanner stops the drivetrain only after a path that ends at zero speed. A step after a moving path that holds the routine (a timed shot) lets the robot coast unsteered.
- **Windows worktrees.** A Gradle daemon keeps files open: run the wrapper's `--stop` before removing a worktree.
- **Line endings in containers.** A `gradlew` checked out with Windows line endings fails on Linux; projects add `gradlew text eol=lf` to `.gitattributes`.
