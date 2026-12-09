# Start a season at the field

Start with the team’s release packet and prepared game runtime. Create an external, project-owned scenario before students enter conceptual rehearsal, or try the shipped season-neutral example below. An existing project can resume from its saved investigation. [Project rules model](project-rules-model.md) · [Continuation procedure](strategy-first-continuation.md)

## Rehearse a scenario with `concept-rehearsal.mjs`

Prepare the game runtime from the installed plugin (the CLI automatically resolves the prepared runtime's Python interpreter, or accepts `--game-runtime DIRECTORY` / `PYTHON`), then run `concept-rehearsal.mjs`:

```sh
node "<plugin>/scripts/check-environment.mjs" --task game-model --prepare-game-runtime
node "<plugin>/scripts/concept-rehearsal.mjs" match --scenario examples/concept-rehearsal/scenario.json --mode kinematic --json-out artifacts/rehearsal.json --pack-viewer artifacts/field-lab
```

Subcommands and flags:

| Subcommand | Purpose | Key flags |
| --- | --- | --- |
| `match` | Run one full or timed match in Tier-1 `kinematic` or Tier-2 `physics3d` (MuJoCo) mode | `--scenario FILE`, `--mode kinematic\|physics3d`, `--seconds N`, `--seed N`, `--strict-qc`, `--json-out FILE`, `--pack-viewer DIR`, `--no-hydrate-field`, `--season-label TEXT`, `--set BOT:path=val`, `--swap-bot SLOT=FILE`, `--swap-behavior SLOT=FILE`, `--swap-driver SLOT=PRESET\|FILE`, `--ecosystem FILE`, `--blue-alliance FILE`, `--red-alliance FILE`, `--same-as-focal`, `--focal-slot SLOT`, `--mirror-slot SRC=DST` |
| `qc` | Run a match and enforce season-neutral QA/QC checks (`summary.matchQc`: active robot spatial loops/stalls without progress, zero-delivery offensive robots, and alliance-wide ignored major stock or scoring areas while allowing individual specialists to omit an area) | `--scenario FILE`, `--mode kinematic\|physics3d`, `--seconds N`, `--seed N`, `--text`, `--json-out FILE`, plus the same `--set` / `--swap-*` / alliance flags |
| `refresh-viewer` | Refresh packed viewer assets (`replay.js`, `index.html`, `replay.css`), stamp `"fieldCadSha256"` in `manifest.json`, and hydrate the cached 3D field `.glb` without re-simulating | `--dir DIR`, `--season SEASON_ID`, `--no-hydrate-field` |
| `study` | Run fast Tier-1 kinematic parameter sweeps over one dot-path axis | `--scenario FILE`, `--sweep BOT:path=v1,v2,...`, `--seeds N`, `--seconds N`, `--json-out FILE`, plus the same `--set` / `--swap-*` / alliance flags |
| `inspect-behavior` | Print a chronological timeline of module transitions, custom reasons, and driver faults (runtime scales with `--seconds` and corridor-graph size) | `--scenario FILE`, `--robot ID`, `--seconds N`, `--seed N`, `--text`, `--json-out FILE`, plus the same `--set` / `--swap-*` / alliance flags |

## Scenario JSON contract

A `concept-rehearsal` scenario JSON file binds a native kernel season (or synthetic snapshot), field geometry, corridor navigation graph, robot slots (`frc-design-kernel/concept@1` bots + modular `role_policy` behaviors + driver presets), field stock, and scoring/endgame targets. See the runnable season-neutral example in [examples/concept-rehearsal/scenario.json](../examples/concept-rehearsal/scenario.json).

| Field | Required | Description |
| --- | --- | --- |
| `id`, `title`, `scope` | `id` required | Scenario slug, human title, and scope label |
| `season` | Either `season` or `seasonSnapshot` + `fieldGeometryDir` | Installed kernel season ID (`"SEASON_ID"`); automatically resolves the installed snapshot and field geometry from the prepared runtime |
| `seasonSnapshot`, `fieldGeometryDir` | When `season` is omitted | Relative paths to a native `snapshot.json` and its `field/` folder (`authored.json` + `extracted.json`) |
| `corridorGraph` | Required | Relative path to a corridor navigation graph JSON (`nodes`, `edges`, optional `ceiling_zones`). Keep graphs coarse (~30–80 nodes) for fast routing. |
| `nativeAreas` | Recommended | Native zone/area copy keys available to `stock_selector.areas` |
| `robots` | Required | Array of `{id, alliance, slot, bot, behavior, driver, startXY, startYawRad}` entries |
| `stock`, `extraStock` | Recommended | `"season"` or an array of `{id, kind, at: [x, y, z], area}` initial field pieces; `extraStock` appends additional pieces on top of `"stock": "season"` |
| `scoringTargets` | Recommended | Map of `BLUE`/`RED` to `{openingKey, centerXYZ, shootXY, sensorKey, ferryXY, returnXM}` (or `"mode": "place"` with `supportKey`). Native field keys follow `"<row.id> <blue|red|none> <copy>"` (for example `"thing.goal-opening blue 1"`). |
| `endgameTargets` | Optional | Map of `BLUE`/`RED` to `{key, approachXY, targetXYZ, endsXYZ}` |
| `matchLevel`, `physicalEvents` | Optional | Native `MatchLevel` (default `"QUALIFICATION"`) and event-kind IDs (e.g. `["event.regional-district"]`, alias `events`) passed to `Referee.begin` |
| `maxZonePieces` | Optional | Optional cap per zone when `"stock": "season"` is set (omitted by default so the full native minimum stock is placed; when set below native minimum, a warning is recorded) |
| `pieceRadiusM`, `pieceMassKg`, `fieldSeed`, `accuracyScale` | Optional | Piece physical defaults, RNG seed, and accuracy multiplier |

The match evaluates physical trajectories, traffic, driver profiles, and modular behaviors through the kernel solver, then adjudicates the observation stream through the native `game_model` referee. Passing `--pack-viewer DIR` writes a self-contained offline 3D replay viewer (`index.html`, `manifest.json`, `*.trace.json`, `*.native.json`) that you can open directly in a browser or share alongside the scenario and `kernelRevision`.

## Check the field and piece flow

Start with the whole native field and roster. Check corridor heights and widths, fixed obstacles, starting stock, scoring targets, and event kinds (`physicalEvents`). Keep geometry and stock fixed when testing one design variable, and use `--swap-bot`, `--swap-behavior`, `--ecosystem`, or `--mirror-slot B1=R1` to keep peer talent matched while comparing candidates. Use [concept study](concept-study.md#study-candidates-for-a-native-role) for paired multi-context rankings, premise sweeps, and explicit selection.

## Explore a public field rehearsal

Open the [public 3D Field Lab](https://ehartye.github.io/agent-frc/field-lab.html). Switch across the four recorded 3D MuJoCo runs on the invented corridor arena: baseline elite cyclers, choke-point warden and pin-and-release defense, erratic partner faults with a native Main-phase height foul, and an AST-sandboxed custom `window_banker` behavior with SHA-256 provenance. Watch the live event-synchronized scoreboard (`scoreTimeline`) advance from `0` at `t = 0.000 s`, jump across native periods with the clickable `#phases` bar, toggle the `#toggle-zone` ballistic **Scoring zone** overlay (auto-disabled for `place`-only bots), click any scored event or violation in `#events` to populate **Inspect** with a `1.28x` piece highlight and 3D `gl.LINE_STRIP` carry-and-flight trail, and expand the collapsible **Native referee receipt** drawer to compare paid match credits, rule violations, and open or undecided checks before downloading the raw `*.trace.json` and `*.native.json` receipts. Record team decisions in your own Strategy comparison and brief.

## From the field to a design decision

## Scenario & Viewer Capabilities

- **Multi-target & placement scoring (`scoringTargets`):** Each alliance entry may be a single target object or an array of targets. Both `"mode": "ranged"` (using `openingKey`, `shootXY` / `shootPosesXY`, and ballistic `releaseHeight`) and `"mode": "place"` (using a modeled `supportKey` solid in field geometry) are supported, along with optional `pieceKinds`, `afterScore` (`return`, `leave`, `rest`), `maxPieces`, and `priority`.
- **Multi-pose endgame (`endgameTargets`):** Each alliance entry may list multiple climb targets or `approachPosesXY` so alliance partners can latch simultaneously without queuing at one spot.
- **Season-derived starter scenario & supplies:** Run `node "<plugin>/scripts/seed-cast.mjs" --season SEASON_ID --out-dir kickoff` to generate a runnable starter `scenario.json` and `corridor-graph.json` alongside the seeded `bots/`, `behaviors/`, `partners/`, and `alliances/` folders directly from the installed season pack's native geometry and passage roles. Set `"stock": "season"` (or `--use-season-stock`), `"staffedSupplies": "season"`, and `"preload": "season"` to materialize the full native minimum staged game pieces, human-player feeds, and per-robot preloads directly from the active season's native `Supply` and `Route` rows.
- **Explicit clearance margin & rate ceilings:** Scenarios accept `clearanceMarginM` (default `0.02`), `useFieldObstacles` (default `true`, using exact plan polygons and field perimeter), and optional match-wide `rateLimits: {firePerS, intakePerS, basis}` (or `--rate-limit-fire`, `--rate-limit-intake`, `--rate-limit-basis`). Refused corridors, route-budget idles, unsolvable shots, and active rate ceilings appear in `timeDiagnostics`.
- **Local 3D FIRST field CAD hydration & silent 2.5D fallback (`--pack-viewer`, `refresh-viewer`, `--no-hydrate-field`, `showcase:serve`):** On seasons with `field/cad.json`, `--pack-viewer` and `concept:rehearse refresh-viewer --dir <dir> --season <season>` automatically hydrate one viewer-decimated combined `viewer-field.glb` into the private out-of-repo cache (`~/.agent-frc/field-cache/<cadSha256>/viewer-field.glb`, overrideable via `FRC_FIELD_CACHE`; opt out with `--no-hydrate-field` or `FRC_SKIP_FIELD_HYDRATE=1`) and record only the public `"fieldCadSha256"` hash in `manifest.json` (`0` `.glb` files in the project directory). `npm run showcase:serve -- --dir <dir> [--host IP|--lan]` prints the exact bound host/LAN URL and streams `/__field-cache/<cadSha256>/viewer-field.glb` read-only so the WebGL2 viewer renders the official 3D field CAD with GPU `dFdx`/`dFdy` flat normals, cached GPU buffers across run switches, and live `windowOpen` dimming. On public GitHub Pages (or when uncached / offline), `/__field-cache/` returns `404` and the viewer falls back silently to 2.5D extrusions.
- **Standardized WebGL2 3D Replay Viewer & Consequential-Match Showcase (`--pack-viewer`, `concept:showcase`, `showcase:serve`):** Pass `--append`, `--run-id`, `--run-title`, `--why`, `--caption <text-or-@file>`, and `--project-score <json-or-@file>` to curate consequential matches in one `manifest.json` (`agent-frc/concept-replay-manifest@1`). Tier-1 `kinematic` runs enforce exact rotated-OBB robot-to-robot and height-banded field-obstacle collision resolution with 3D ramp poses (`robotOverlapFrames` and `obstacleOverlapFrames` are reported in `timeBuckets` and surfaced in `bottleneckHint`), while Tier-2 `physics3d` runs emit double-sloped 3D ramp meshes, solid field obstacles, preloads, staffed supplies, multi-opening watchers, and placement deliveries. The viewer renders clean physical floor markings, symmetric double-sloped 3D ramps, live `windowOpen` target and opening rim dimming, articulated multi-face concept bots, typed 3D pieces, and `?run=<id>&bot=<slot>` deep-links. Its telemetry rail pairs the live event-synchronized scoreboard (`scoreTimeline`), clickable `#phases` bar, `#toggle-zone` ballistic **Scoring zone** overlay (auto-disabled for `place`-only bots), and clickable `#events` list (**Inspect** + `1.28x` piece highlight and 3D `gl.LINE_STRIP` trail) with a collapsible **Native referee receipt** drawer showing `PAID SCORE COMPLETE` vs `Judge-only / witness checks` badges. Run `npm run concept:study -- ... --pack-replays <dir> [--replay-mode kinematic|physics3d] [--no-hydrate-field] [--season-label TEXT]` to pack each candidate's median trial with full partner-set fidelity (`--same-as-focal`, `--focal-slot`, partner ecosystems, alliances, rate limits, mirrored slots, and scenario-sweep overrides), `npm run concept:showcase` to publish the selection-aware candidate pool page (filtering candidate cards to study candidates across all `--study` files with aggregated minimum `worstMargin`), and `npm run showcase:serve -- --dir <dir> [--host IP|--lan]` to serve over loopback or LAN.

In [Strategy](season-meta-lab.md), validate whiteboard proposals with `proposal:check`, seed calibrated casts with `kickoff:seed-cast`, and discover emergent roles with `meta:discover`. In [Conceptual Design](concept-study.md), compare hand-authored concept bots against the accepted role and balanced peer ecosystems, then select one concept and promote it into Preliminary Design.
