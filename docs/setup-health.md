# Task-specific environment health

## Resolve the plugin used by this check

Run the [runtime resolver](../scripts/resolve-plugin-runtime.mjs) from a stable Agent FRC checkout. Determine whether the project accepts a compatible active installation or requires the source revision named in a historical experiment.

For an active marketplace installation, request a fresh host inventory immediately before launching the project check. The resolver checks the installed cache manifest for the selected identity, marketplace and version. It prints the root and version as JSON.

```sh
codex plugin list --marketplace agent-frc-marketplace --json | node scripts/resolve-plugin-runtime.mjs active agent-frc-marketplace
```

In a Codex session, the plugin root is two directories above the `SKILL.md` file that Codex opened. Run the resolver from that root when no separate checkout exists.

Pass the returned root to the project runner and record the version with its results. Use the configured marketplace name if different. For a custom cache parent, supply the directory containing the marketplace subdirectories as the last argument. The marketplace source checkout can advance independently. If an update removes the resolved directory, discard the incomplete run, resolve again and rerun the full check. The project tests establish compatibility.

### Claude Code session

In the running session, invoke `/agent-frc:frc-setup` and ask for the plugin root and version. Claude Code expands the installation directory inside the skill, so its command runs the resolver bundled with the selected plugin. The resolver reads that copy's `.claude-plugin/plugin.json` and reports its canonical root, name and declared version. This also works when the session loaded a directory with `--plugin-dir`. Keep the returned root with the check.

An ordinary terminal can inspect a separate launch with `claude --plugin-dir PATH_TO_PLUGIN plugin list --json` or a configured installation with `claude plugin list --json`. Inspect its enabled entry, source ID, scope and version. A local marketplace entry can list both an install path and a live source folder. Use the root expanded by the running skill for that session. Running a resolver from a manually chosen directory describes that directory. A declared version alone does not identify the Git commit or dirty files in a development checkout. [Claude Code plugin path substitutions](https://code.claude.com/docs/en/plugins-reference#where-each-variable-resolves)

### Historical checkout

For a pinned replay, read the full commit from the project receipt and select an existing clean checkout of that commit. The resolver checks the Git root, revision, pending changes and tracked plugin manifest. It reports failure if the reviewed source is absent.

```sh
node scripts/resolve-plugin-runtime.mjs pinned PATH_TO_REVIEWED_CHECKOUT FULL_COMMIT
```

Compare the recorded input hashes and toolchain versions separately. For a self-contained historical archive, use the project's archive verification and registered digest. Keep local paths in the private run record.

## Prepare the private game runtime

From the Agent FRC plugin root, use Node 22 or later and Python 3.14 or later. The check reports the plugin's declared version (`plugin.version`, `plugin.tag`, and `plugin.commitsBehindMain` when `origin/main` is reachable in a git checkout), the prepared kernel revision, native contract versions and available seasons. It runs offline after preparation. Pass `--help` to print the usage and valid `--task` names.

```sh
node scripts/check-environment.mjs --task game-model
```

When the runtime is missing or needs to be refreshed, explicitly prepare the kernel revision pinned by this Agent FRC release (`pinnedKernelRevision` in `scripts/game-runtime.mjs`). Add `--python PYTHON_EXECUTABLE` to choose a Python 3.14 or later bootstrap. The default runtime root is `~/.agent-frc/game-runtime`; set `FRC_GAME_RUNTIME`, pass `--game-runtime DIRECTORY`, or record `"gameRuntime": "path/to/runtime"` in `project-layout.json` to give a project its own isolated runtime root. Pass `--kernel-ref main` (or `--kernel-ref FULL_COMMIT`) only when explicitly testing another compatible kernel revision.

```sh
node scripts/check-environment.mjs --task game-model --prepare-game-runtime
```

One unified managed Python 3.14 environment (`~/.agent-frc/game-runtime`) holds all Agent FRC Python toolchains together: the pinned `frc-design-kernel[mujoco]` wheel, CAD/render packages (`vtk`, `matplotlib`), `frc-dev-kernel[robot,nt]` from `main` (falling back to core `frc-dev-kernel` if an optional extra fails), and the exact `season-rules-breakdown` PDF manual-converter packages (`pdfplumber`, `pdfminer.six`, `pypdfium2`, `pillow`, read from `manualpdf/preflight.py`). `runtime.json` records the installed `toolchains` status, and `--task game-model` reports it alongside `seasons`. Every non-`core` task in `check-environment.mjs`, `design-audit.mjs`, compendium provider callers, and `npm test` (`station` profile) resolves this unified interpreter automatically unless `--python` or `PYTHON` overrides it. Pass `--refresh-runtime` with `--prepare-game-runtime` to rebuild the unified generation even when the kernel revision is unchanged (for example, to update `frc-dev-kernel` from `main`).

If a prepared runtime is format-compatible but at an older revision than `pinnedKernelRevision`, `--task game-model` reports `ready: true` with `gameModel.status: "stale-kernel"`, names both revisions, and includes the prepare command in `nextSteps`. Preparing a newer revision carries previously installed season packs forward automatically, serializes concurrent prepares with a lockfile, and prunes superseded generations older than 15 minutes (keeping the current generation plus one complete fallback; incomplete partial directories are always pruned once past the age threshold). Pass `--prune-game-runtime` to prune superseded generations immediately.

The core kernel wheel contains no bundled historical season data. Install only the season pack(s) your project selects on demand (each pack is verified against `MODEL_VERSION`, `ANSWERS_VERSION`, and SHA-256 digests), or point directly at a local project season-pack directory holding `snapshot.json` and `field/`:

```sh
node scripts/check-environment.mjs --task game-model --install-season SEASON_ID
node scripts/check-environment.mjs --task game-model --season-pack PATH_TO_PACK_ZIP_OR_DIR
```

To optionally derive local, non-redistributable 3D visual field meshes (`.glb` or `.obj`) or fresh `extracted.json` from a publisher STEP archive verified against `cad.json`, run:

```sh
node scripts/field-hydrate.mjs --season SEASON_ID --out artifacts/field-meshes --format glb
```

Hydrated CAD downloads and cached viewer `.glb` assets live in `~/.cache/frc-design-kernel/field-cache/<cadSha256>/viewer-field.glb` (overrideable with `FRC_FIELD_CACHE`). Packing replays (`concept-rehearsal.mjs --pack-viewer`, `concept-rehearsal.mjs refresh-viewer`, or `concept:study --pack-replays`) hydrates `viewer-field.glb` automatically on seasons with `field/cad.json` (pass `--no-hydrate-field` or set `FRC_SKIP_FIELD_HYDRATE=1` to opt out) and records `"fieldCadSha256"` in `manifest.json`. `concept:showcase` and `stage_preliminary_review.py` automatically stage a deterministic gzipped `<siteRoot>/field-cache/<cadSha256>/viewer-field.glb.gz` for static GitHub Pages and local demonstrations (opt out in `concept:showcase` with `--no-stage-field-glb`). `showcase:serve` (`--host IP` / `--lan`) also serves `/__field-cache/<cadSha256>/viewer-field.glb` read-only as a fallback when no bundled `.glb.gz` is present.

Preparation verifies that the fetched kernel source matches this plugin's supported native contract versions (`MODEL_VERSION` and `ANSWERS_VERSION`) before building the wheel and installing its Python dependencies in an isolated environment. A refresh reuses a verified environment for the same kernel revision and Python bootstrap. Each new build takes additional disk space. Earlier generations stay available to runs that already selected them. Keep this private runtime outside the team project and use its reported Python executable for kernel-backed design checks.

### Resume a game with a saved kernel revision

A saved rehearsal or study names its exact kernel revision. If the prepared runtime needs updating, prepare the plugin's pinned kernel revision (or pass `--kernel-ref FULL_COMMIT` when replaying a compatible historical revision). When the saved revision still differs from the current runtime, retain the old run as evidence and make a new rehearsal or comparison using the project's inputs and the current rules. Record the team's acceptance of the new rules basis before using the new result in a design handoff.
## Check the design library

The official preliminary layout check measures with the design library and screens the selected game using the same prepared kernel revision.

```sh
node scripts/check-environment.mjs --task game-model
```

When preparing the runtime for the first time, follow [Prepare the game runtime](#prepare-the-private-game-runtime). Reuse the prepared installation for the layout check and carry the active Kickoff selection into Preliminary Design. For standalone OCP import diagnostics, use `--task native-cad`.

## Check the selected toolchain

For a project that uses VTK to render native CAD, read the exact versions from its lockfile and check them together in the rendering interpreter:

```sh
node scripts/check-environment.mjs --task native-cad --python PYTHON_EXECUTABLE --expect cadquery-ocp=OCP_VERSION --expect numpy=NUMPY_VERSION --expect vtk=VTK_VERSION
```

A pinned library must import and report the requested distribution version. A mismatch gives `ready: false` and exit 2. For geometry work without a VTK requirement, omit its pin. Run the project's render check separately to exercise the graphics backend.

For a Python suite that uses both native CAD and simulation, run the combined check with the suite's Python executable and its working directory.

```sh
node scripts/check-environment.mjs --task cad-physics --python PYTHON_EXECUTABLE --cwd TEST_DIRECTORY
```

The probe imports MuJoCo, NumPy and OCP in one Python process. Matplotlib is optional unless pinned. Only an explicit VTK pin loads the renderer library into the selected interpreter. Supply exact project pins with repeated `--expect distribution=version` arguments. The child inherits the caller's environment and uses the test directory for imports as in `python -m unittest`. If the real suite appends extra import directories after its interpreter's packages, mirror them in order with repeated `--append-path DIRECTORY` arguments. Use trusted project directories and the same interpreter options and environment when running the suite. Keep the JSON report private. It includes working directory, import path order, module origins, versions and import exceptions. A successful check establishes that the selected interpreter can import these libraries together. Run the suite to verify the design.

For robot code, check the robot-code library and the project together:

```sh
npm run setup:check -- --task robot-code --python PYTHON_EXECUTABLE --project PROJECT_FOLDER
```

The report lists the library, `frc-dev-kernel` (module `frc_dev`), with its version and the commit it was installed at, and its two optional extras, `pyntcore` (NetworkTables, choosing a routine in simulation) and `paramiko` (reading logs off a robot). Only the library is required. When it is missing, `nextSteps` gives the install command; run it only with the owner's agreement. With `--project`, the check then runs the library's own `python -m frc_dev doctor PROJECT_FOLDER` in the same interpreter and relays it under `robotCode`: the JDK found (`java` and `javac`) against the Java version the project's build asks for, Docker, the project's files, and `warnings`. Pass `--expect-java N` when the build does not say. A doctor that fails or prints something other than its report makes `ready:false`; its warnings do not, but act on them before trusting a build.

The plugin holds no JDK check of its own: the library owns it, so the same check runs for an agent and in a project's CI. Readiness covers the selected interpreter and the library's report only, not a build: run `python -m frc_dev build` as the next step. See the [robot-code reference](robot-code.md).

Use npm run setup:check -- --task core for Node-only artifact/trace tools. No Python process is launched for core. Use --task physics for MuJoCo/NumPy imports (with Matplotlib optional), --task native-cad for the optional headless OCP workflow (`cadquery-ocp`/OCP), --task cad-physics for CAD and simulation together, --task robot-code for `frc-dev-kernel` and its project doctor, and --task manual-converter to verify the exact pinned PDF converter packages. All Python tasks default to the unified managed runtime interpreter (`--game-runtime DIR` selects a custom runtime root) and still honor an explicit `--python PATH_OR_COMMAND` override.

Supply the project's actual Python executable, including its virtual-environment executable when applicable. The default command python means whichever that command resolves to here, not a claim it is the intended project environment. Output records sys.executable, Python version, prefix/basePrefix and virtual-environment status plus each selected installed distribution version, import health and module location. Imports execute installed package initialization; no installer, network call or hardware operation is requested by the probe. Only use trusted project environments. Each Python probe is bounded by a 20-second timeout and 1 MiB output limit.

Example: npm run setup:check -- --task physics --python python --expect mujoco=4.0.1. Repeat --expect for other selected distribution exact versions from the project's lockfile. No universal MuJoCo version is prescribed. A mismatched required version, missing distribution metadata or failed required import makes ready:false and exit2. Every explicit pin becomes a requirement for that invocation. An unpinned optional library in the probe can fail without blocking readiness. Conflicting pins for one distribution produce an error. Readiness means only this selected dependency check, not complete project readiness.

Inspect import failure details separately from absent metadata: an installed package can fail because of native binaries or incompatible dependencies; a module may import without distribution metadata. Do not solve either by blindly installing another copy. Module locations can expose unexpected environments/shadowing but the tool does not automatically prove a lockfile or verify package authenticity. No GPU/window renderer, simulation behavior, Gradle/WPILib setup, Fusion sign-in, host-plugin registration or hardware is tested.

The check performs no installation or updates and writes no report file itself. Output may contain private interpreter/module paths and error messages; review before sharing or committing it. Do not put local diagnostics into public repos. Retain task, version expectations and results with private evidence as appropriate.

Validation at introduction: six fixture-based tests cover core no-probe behavior, exact versions, required/optional failures, missing metadata/interpreter, malformed probe output and shell-free arguments. A real system-Python probe correctly reported MuJoCo missing; the selected project virtual environment correctly reported MuJoCo 4.0.1 / NumPy 2.5.5 importable and optional Matplotlib absent. No installation was needed or performed. These observations are not universal version requirements.
