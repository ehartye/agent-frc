# Composable behaviors, driver profiles, and match ecosystems

Conceptual rehearsals are only as informative as the behaviors and human imperfections around your candidate robot. A robot that dominates against five polite, telepathic clones can stall in Week-1 qualifications when a partner chases the same piece, hogs a narrow passage, or hesitates on a mode switch — or in eliminations when an opponent parks a dedicated defender in your primary corridor.

## Project-level reusable assets

Keep reusable simulation AI assets in your robot project so they survive from Kickoff role discovery through playoff scouting:

- `behaviors/*.json` — modular `role_policy` (`format: 1`) files composing built-in modules (`collect_stock`, `score_target`, `ferry_stock`, `defend_zone`, `corridor_warden`, `source_denier`, `pin_and_release`, `shot_blocker`, `endgame_climb`) and optional conditional `when` predicates.
- `custom_behaviors/*.py` — narrow-door, AST-checked Python tactics (`decide(obs, params, memory)`) for season-bespoke behaviors that built-in modules cannot express.
- `drivers/*.json` — orthogonal `driver_profile` (`format: 1`) files separating *what role a robot plays* from *how reliably a human drive team executes it*. Built-in presets (`elite`, `veteran`, `rookie`, `erratic`) work directly by name.
- `ecosystems/*.json` — saved five-peer casts (`agent-frc/concept-ecosystem@1`) that bind peer slots to `{bot, behavior, driver}` for named contexts such as qualification chaos or regional choke-point defense.

See the invented teaching fixtures under [examples/concept-behaviors/](../examples/concept-behaviors/corridor-warden.json), [examples/concept-drivers/](../examples/concept-drivers/erratic-partner.json), and [examples/concept-ecosystems/](../examples/concept-ecosystems/choke-defense-meta.json).

## The four lenses of behavioral imagination

Before trusting a concept ranking, walk students through four concrete **"What if...?"** lenses:

1. **Lens 1 — Teammate reality (Week-1 qualification chaos).**
   - *Question:* What if our alliance partner ignores piece claims (`doubleCommits`), hesitates on mode switches (`hesitations`), refuses to yield in single-file corridors (`corridor_yield`), or leaves late for endgame?
   - *Tool:* Run `--ecosystem ecosystems/rookie-quals-chaos.json` or `--swap-driver B2=erratic` and inspect `doubleCommits` and `hesitations` in `timeDiagnostics`.
2. **Lens 2 — Specialized counter-defense.**
   - *Question:* What if an opponent dedicates one robot to `corridor_warden` in our main transit lane, denies our collection area with `source_denier`, cycles `pin_and_release` against a stationary shooter versus a moving turret, or contests ranged shooting arcs with `shot_blocker` (triggering dynamic ballistic shot occlusion, high-arc elevation re-solve when adjustable, and close-contact aim perturbation)?
   - *Tool:* Run `--swap-behavior R1=behaviors/corridor-warden.json`, `--swap-behavior R2=behaviors/pin-and-release.json`, or `--swap-behavior R3=behaviors/shot-blocker.json` and check `corridorBlocks`, `pinResets`, and missed/occluded shot counts.
3. **Lens 3 — Regional meta and elimination ecosystems.**
   - *Question:* How does our candidate rank across distinct five-peer ecosystems (heavy defense, double-ferry partner, rookie qualification chaos) rather than a single idealized cast?
   - *Tool:* Save named casts in `ecosystems/*.json` (`agent-frc/concept-ecosystem@1`) and run matched `study` or `match` comparisons across each ecosystem with fixed seeds.
4. **Lens 4 — Season-bespoke tactics (the narrow-door escape hatch).**
   - *Question:* Is there a game-specific maneuver (such as banking pieces near a line until a scoring window opens, or coordinating an alliance handoff via `alliance_signals`) that built-in modules cannot express?
   - *Tool:* Place `decide(obs, params, memory)` in `custom_behaviors/<name>.py` and register it under `role_policy.custom` with documented `reason` and `limits` (at least 20 characters each). The kernel AST-checks imports to `math` and `frc_design_kernel`, enforces capability and per-tick wall-time limits, and writes SHA-256 provenance rows into the match summary and 3D replay HUD.

## Built-in module, stock selector, and arbiter parameters

Every `behaviors/*.json` file (`format: 1`) lists prioritized `behaviors[]`, an optional `stock_selector`, and an optional `arbiter` block. Higher `priority` runs first; optional `when` predicates gate activation (`phases`, `min_remaining_s`, `max_remaining_s`, `min_field_stock`, `max_field_stock`, `min_score_margin`, `max_score_margin`, `window_open`).

| Block / module | Parameter | Meaning |
| --- | --- | --- |
| `collect_stock` | `fill_target` | Target held piece count before yielding to lower-priority modules (clamped to robot capacity) |
| `score_target` | `min_batch`, `congestion_min_batch`, `when_closed`, `stage_lead_s` | Minimum held pieces before driving to score (`1`..capacity); `congestion_min_batch` allows partial-batch scoring when pickup stalls in congestion; `when_closed` is `defer` (keep collecting, ferry-hoarding, or defending while scoring window is closed, staging only within `stage_lead_s` — default `2.5 s` — before the window opens) or `stage` (drive and hold at shot pose) |
| `ferry_stock` | `min_batch`, `only_when_window_closed`, `min_next_window_s`, `allow_on_congestion` | Minimum batch to ferry, whether to ferry only when the scoring window is closed, minimum seconds remaining until the next open window before dumping (`min_next_window_s`, so robots keep their final load for an imminent opening), and whether to fall back to ferrying when the primary scoring target is congested; requires a `ferryXY` coordinate on a scenario scoring target |
| `endgame_climb` | `start_remaining_s`, `expected_points`, `cycle_points` | Remaining-clock threshold to begin endgame approach, and climb-vs-cycle trade-off points (requires a robot `endgame` block and scenario `endgameTargets`) |
| `corridor_warden` | `standoff_m`, `ally_yield_radius_m` | Choke-point hold standoff and radius within which the defender yields to allies |
| `defend_zone`, `source_denier` | `engage_radius_m` | Engagement radius around target opponent or supply area |
| `pin_and_release` | `pin_margin_frac`, `reset_s` | Fraction of the referee pin clock before backing off and duration of the reset backoff |
| `shot_blocker` | `engage_radius_m`, `standoff_m`, `pin_margin_frac`, `reset_s`, `ally_yield_radius_m`, `target_robot`, `goal_xy` | Positions between an opposing shooter and its target line to contest or occlude ranged arcs (using `block_shot`), yielding to moving allies and backing off for illegal defense zones or pin-clock resets. Opposing shooters check parabolic 3D flight against live defender footprints and heights, sweeping higher elevation angles when adjustable and applying close-contact aim perturbation (attenuated to `0.35×` on turreted launchers) |
| `stock_selector` | `module`, `areas.<zone>.{priority, max_route_m, max_route_s}` | `nearest` or `area-weighted`; `areas` maps copy-qualified (`zone.foo blue 1`) or bare (`zone.foo`) native zone keys to priority and route/pursuit budgets |
| `arbiter` | `decision_interval_s`, `commitment_s`, `confirm_s`, `recovery_s`, `cooldown_s` | Replan cadence, active-module commitment window, intake confirmation timeout, jam recovery duration, and abandoned-target cooldown |

## Inspect before you sweep

Before running a multi-seed sweep on a new behavior or driver profile, run the `<2s` timeline inspector to verify the bot actually did what you imagined:

```bash
node "<plugin>/scripts/concept-rehearsal.mjs" inspect-behavior \
  --scenario <scenario.json> \
  --ecosystem <ecosystem.json> \
  --robot B1 \
  --seconds 30 \
  --text
```

The timeline prints every `(module, action, goal)` switch alongside driver and defense fault tags (`[double-commit]`, `[hesitation]`, `[pin-reset]`, `[corridor-deny]`) and custom behavior provenance hashes. The same fields appear live in the packed 3D replay HUD (`--pack-viewer <dir>`).
