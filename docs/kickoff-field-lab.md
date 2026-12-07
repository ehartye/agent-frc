# Start a season at the field

Start with the team’s release packet. Create an external, project-owned model before students enter the field lab. An existing project can resume from its saved investigation. [Project rules model](project-rules-model.md) · [Continuation procedure](strategy-first-continuation.md)

## Rehearse a team scenario with the prepared kernel

Prepare the game runtime from the installed plugin, then start the Field Lab from your team project.

```sh
node "<plugin>/scripts/check-environment.mjs" --task game-model --prepare-game-runtime
node "<plugin>/scripts/concept-rehearsal.mjs" match --scenario kickoff/team-scenario.json --mode physics3d --pack-viewer kickoff/field-lab
```

Use `--no-open` to print the loopback URL. Keep the process running while using the lab. The prepared browser runtime works offline. For a Node capture, use `--trace match.json`. Add `--repeat COUNT` to capture repeated runs in the same prepared runtime.

The team scenario selects the installed `season`, native `events` and `level`. Give the exercise an `id`, a `ground` field-copy key and a `body` with length, width, height, bumper depth, bumper band, intake width and extension, physical capacity and speed in metres and seconds. Name each robot's alliance, slot, start, heading and program. Program steps describe movements, pickups and release conditions. Refer to each supply by native Supply ID, Piece ID and field-copy key, and each opening and planar obstacle by its exact field-copy key. Use the kernel field frame and metres throughout. Record project witness updates under `observations`, including the basis for an asserted field-system decision. Select the `reading` explicitly if referee readings would change the next action.

The match shows physical attempts and referee changes during motion. Official points and credits appear when the referee completes its observation horizon. The evidence download includes the native observations and the referee response, including assumed or missing facts and conditional alternative readings. Use Strategy notes to record the role, fallback and next experiment.

For a private concept rehearsal, repeat `--concept PATH.json` to load candidates from the project. Pick a concept on a robot's card and run that assignment against the same scenario. Use `--select ROBOT=CONCEPT` to set an assignment when the lab opens or when emitting `--trace MATCH.json`. The capture records each assigned concept, its physical actions and their witnesses. Use [concept study](concept-study.md#study-candidates-for-a-native-role) for matched samples and explicit selection.

Keep concept steps physical. An acquisition names its supply copy. A delivery through an opening names the opening and supplies its release velocity. A placement gives `placement.at`, the piece centre on release in metres, and uses the exact target or `placement.support` copy as its support. The model needs a supporting solid with a finite top or a sourced `placement.supportWitness` with a contact point `at` and `basis`. The latter remains an asserted observation in the trace. Uncertain playback needs a named `sample` with draws and a named physical miss for each uncertain action.

Bind `preloads` using an allocated native per-robot Supply, piece, holder and count. Bind a staffed or fixed handoff under its supply's `transfer` with a native Route, physical handoff position and basis. Use `durationS` for a stated handoff duration. A modeled return names a native Route, its exact opening and supply copies, transit delay, witnessed floor position and basis. Set `actorAlliance` for a Route whose location or recipient is relative to the actor. An evidenced return carries the released piece's ID back to the named source.

## Check the field and piece flow

Start with the whole native field and roster. Check the boundary, fixed and moving obstacles, preloads, all shared and alliance stock, and which inbound and return routes can change traffic, access or scoring during the trial. Use source-backed placement when available. Record any omitted stock, route or field interaction in the scenario evidence with the decision it could affect. Keep geometry and stock fixed when testing one design variable. Use a smaller fixture when the experiment explicitly isolates an interaction and its result is reported at that scope.

For a staffed release onto the floor, bind the native supply and give it an `entry`. Name the native `route`, `opening` and destination `field` copy, the `actorAlliance`, and a `basis` for the team's timing and physics. Supply a three-coordinate centre for every stored piece in `stagedAt`. Each item in `releases` takes the next staged piece and gives its match time `t`, release centre `at` and `velocityMPerS`. Use seconds, metres and the native field frame. The lab checks the allocation, the native route and time window, the opening clearance and the landing region. The trace tracks the same piece from staged stock through the opening to the floor. A robot can then acquire it using that supply's copy key. Match release inputs across candidates and inspect the recorded release, passage and landing counts.

To share a private replay, pack the self-contained 3D replay folder with `--pack-viewer <dir>` and send the scenario, permitted project evidence, and exact `kernelRevision` from the capture. The recipient opens `index.html` from that packed viewer folder or re-runs the scenario with `node "<plugin>/scripts/concept-rehearsal.mjs" match --scenario <file> --mode physics3d --pack-viewer <dir>`.

## Explore a public field rehearsal

Open the [public 3D Field Lab](https://ehartye.github.io/agent-frc/field-lab.html). Switch across the four recorded 3D MuJoCo runs on the invented corridor arena: baseline elite cyclers, choke-point warden and pin-and-release defense, Week-1 erratic partner faults with a native Main-phase height foul, and an AST-sandboxed custom `window_banker` behavior with SHA-256 provenance. Compare **Match & AI telemetry** (robot poses, planned corridors, driver faults, and bottleneck hints) against the **Official referee receipt** (paid match credits, rule violations, and open or undecided checks), and download the raw `*.trace.json` and `*.native.json` receipts. Record team decisions in your own Strategy comparison and brief.

## From the field to a design decision

In [Strategy](season-meta-lab.md), compare candidate roles using the same native game, matched contexts and the team’s physical programs. Choose and save the role from the Strategy comparison. In [Conceptual Design](concept-study.md), compare robots against that accepted role. A trial with open observations establishes what needs a witness before the team can rely on that outcome.
