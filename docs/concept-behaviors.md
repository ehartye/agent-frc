# Composable behaviors, driver profiles, and match ecosystems

Conceptual rehearsals are only as informative as the behaviors and human imperfections around your candidate robot. A robot that dominates against five polite, telepathic clones can stall in Week-1 qualifications when a partner chases the same piece, hogs a narrow passage, or hesitates on a mode switch — or in eliminations when an opponent parks a dedicated defender in your primary corridor.

## Project-level reusable assets

Keep reusable simulation AI assets in your robot project so they survive from Kickoff role discovery through playoff scouting:

- `behaviors/*.json` — modular `role_policy` (`format: 1`) files composing built-in modules (`collect_stock`, `score_target`, `ferry_stock`, `defend_zone`, `corridor_warden`, `source_denier`, `pin_and_release`, `endgame_climb`) and optional conditional `when` predicates.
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
   - *Question:* What if an opponent dedicates one robot to `corridor_warden` in our main transit lane, denies our collection area with `source_denier`, or cycles `pin_and_release` against a stationary shooter versus a moving turret?
   - *Tool:* Run `--swap-behavior R1=behaviors/corridor-warden.json` or `--swap-behavior R2=behaviors/pin-and-release.json` and check `corridorBlocks` and `pinResets`.
3. **Lens 3 — Regional meta and elimination ecosystems.**
   - *Question:* How does our candidate rank across distinct five-peer ecosystems (heavy defense, double-ferry partner, rookie qualification chaos) rather than a single idealized cast?
   - *Tool:* Save named casts in `ecosystems/*.json` (`agent-frc/concept-ecosystem@1`) and run matched `study` or `match` comparisons across each ecosystem with fixed seeds.
4. **Lens 4 — Season-bespoke tactics (the narrow-door escape hatch).**
   - *Question:* Is there a game-specific maneuver (such as banking pieces near a line until a scoring window opens, or coordinating an alliance handoff via `alliance_signals`) that built-in modules cannot express?
   - *Tool:* Place `decide(obs, params, memory)` in `custom_behaviors/<name>.py` and register it under `role_policy.custom` with documented `reason` and `limits` (at least 20 characters each). The kernel AST-checks imports to `math` and `frc_design_kernel`, enforces capability and per-tick wall-time limits, and writes SHA-256 provenance rows into the match summary and 3D replay HUD.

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
