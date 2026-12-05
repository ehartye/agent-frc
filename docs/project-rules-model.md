# Select the native game at Kickoff

Prepare the game tools with Node 22 or later and Python 3.14 or later.

```sh
node PLUGIN/scripts/check-environment.mjs --task game-model --prepare-game-runtime
```

Use the Python executable reported by setup. List installed seasons and query the selected one with `python -m game_model seasons`, `python -m game_model answers --season NAME --json` and `python -m game_model geometry --season NAME --json`. Record one project selection in the [team Field Lab scenario](kickoff-field-lab.md) with `season`, `kernelRevision`, relevant native `events` and match `level`. Record `reading` if the rules return alternate readings that change the modeled trajectory. Use that same selection in each downstream run. Preliminary criteria link the project’s selection file.

Read the returned edition and source references for the decisions at hand. A conflicting or incomplete source stays open. Keep only the team’s physical assumptions, event context, evidence and decisions in the project. Follow [Strategy](season-meta-lab.md) for a matched comparison.
