# Search and verify past examples

Run Python 3.14+ commands from the trusted [compendium checkout](https://github.com/ehartye/frc-bot-compendium). Replace `YYYY` with an exclusive cutoff. Use the local checkout's help and docs if its version differs from the website. No provider setting is needed here.

## Find an example

- **Browse.** Open [Find a design example](https://ehartye.github.io/frc-bot-compendium/#find). Browse by season, team, job or design type. Follow robot stories and decisions to their source claims. Pin up to three mechanisms, change filters and compare facts side by side. Decisions can inform trade-offs but cannot be pinned. Browser keyword order can differ from local SQLite ranking.
- **Read the records without an index.** Use `python tools/compendium.py types`, `python tools/compendium.py find --function acquire` and `python tools/compendium.py story ROBOT_ID`. Use the exact robot ID from the archive. For catalog maintenance, follow the [record model](https://github.com/ehartye/frc-bot-compendium/blob/main/docs/robot-model.md) and run `python tools/compendium.py check`.
- **Search across claims.** [Build the index](setup.md) before using `find` below. A plain build removes semantic search. For an existing index first check its mode. Each returned line is a JSON example. Empty output means no matches.

```sh
python tools/discovery.py find --function acquire --condition driving --shape sphere --dimension diameter 100 300 --before YYYY
python tools/discovery.py find --kind decision --text "reduce friction" --limit 3
python tools/discovery.py find --hybrid --historical --text "pick up loose pieces" --before YYYY
```

Consult `python tools/discovery.py find --help` and the [field and unit reference](https://github.com/ehartye/frc-bot-compendium#search-dimensions-and-units). Combine team, season, function, type, objective (`--serves`), source basis and mechanism grade with [problem, condition, failure, pattern or metric IDs](https://github.com/ehartye/frc-bot-compendium/blob/main/data/engineering.json). Metric presence alone says nothing about proximity to a target. A piece ID is season-specific. Shape, material and inclusive millimetre bounds must match the same piece. Missing tags mean unknown.

Use `--historical` with `--hybrid` and `--before` to rebuild candidates and word statistics within the cutoff. `python tools/discovery.py evaluate` checks historical retrieval in memory. [Compare keyword and hybrid search](https://github.com/ehartye/frc-bot-compendium#optional-semantic-search) with `python tools/compare_search.py`. Neither benchmark tests actual hardware.

## Check a number

Open [Research](https://ehartye.github.io/frc-bot-compendium/workbench/), select a metric under **Compare by** and choose **Value evidence**. With the default **All values**, a missing companion metric can leave a partial match. When you choose an origin, every requested metric must have a value of that origin before the mechanism enters the ranking. For example, an observed stroke with only a reported extension time cannot satisfy an observed search for both. Pins retain context in **Compare**.

| Value label | What the number can tell you |
| --- | --- |
| Observed | A video interval or telemetry measurement shows an event. Check playback speed, landmarks, sampling and load. A first crossing may precede settling. |
| Reported result | The team describes an outcome. Ask how many trials, under which conditions and with what failures. |
| Command or setting | Code requests or assumes a value. Seek measured feedback for achieved motion. |
| Estimate | A free-speed calculation, simulation, CAD measurement or team estimate depends on assumptions. |
| Unverified | A specification or unclear claim needs a test or better source. |

**Source** describes who supplied the fact. **Mechanism grade** describes the mechanism as a whole. A covers measurement under stated conditions, B repeated success, C observed operation, D documentation and E inference. A high grade cannot turn a command into a result. For packaging leads choose **Task similarity**, include E and inspect **Layout references** separately from scored matches.

For a local audit run `python -B tools/build_site.py`. Serve only the generated public directory with `python -m http.server 8765 --bind 127.0.0.1 --directory dist` and open `http://127.0.0.1:8765/workbench/`, or run this Python from the checkout. Keep source URLs private in design work.

```python
import json
from pathlib import Path

catalog = json.loads(Path("dist/data/workbench.json").read_text(encoding="utf-8"))
for row in catalog["rows"]:
    speeds = row["observations"].get("drive-speed", [])
    if len({s.get("evidence", "unknown") for s in speeds}) > 1:
        for sample in speeds:
            fact = sample["fact"]
            print(row["id"], row["grade"], sample.get("evidence", "unknown"),
                  fact["text"], fact["basis"], fact["sources"])
```

This finds different evidence for one metric on the same mechanism across all grades and years. Check the project cutoff separately. The five keys are `observed`, `reported`, `command`, `estimate` and `unknown`. Older builds may lack these labels. Use the [current guide](https://github.com/ehartye/frc-bot-compendium/blob/main/docs/workbench.md#read-the-evidence-for-a-number) and inspect the cited facts. In a private review, capture the example ID, metric, units, selected evidence, citation and test conditions before exporting a [compatible copy](studies.md#exchange-private-files). Compare those notes with the fresh provider matches. If the local search index predates value evidence, [rebuild it in its existing mode](setup.md). With a current provider, use `find --evidence observed --metric drive-speed` or add `--evidence observed` to a motion search. For motion, every requested metric must qualify. Carry the same [value evidence into design-fit](../../../docs/design-fit.md#filter-by-value-evidence).

## Compare motion

These queries need no index. Set the target, reference frame, load and acceptable error before searching.

```sh
python tools/discovery.py motion performance position-95-time --target 0.30 --margin 0.03 --before YYYY --json
python tools/discovery.py motion lift --travel-m 1 --travel-tol-m 0.05 --time-s 0.5 --time-tol-s 0.05 --before YYYY
python tools/discovery.py motion launch --range-m 3 --release-m 1 --height-m 2 --angle-deg 35 65 --entry-deg 30 40 --max-speed-m-s 7 --before YYYY
```

Use [motion guidance](https://github.com/ehartye/frc-bot-compendium/blob/main/docs/motion.md) for metric units, optional constraints, launch trajectories and result groups. Default grades are A–C. Explicitly request `--include-unverified` for weaker leads. Separate near, partial, outside and context-only results. A bound cannot verify interior performance. Joint constraints may draw on separate trials. For [controller evidence](https://github.com/ehartye/frc-bot-compendium/blob/main/docs/controller-evidence.md), distinguish command, timing gate, simulation and observed response.

## Inspect the original evidence

| Question | Next action |
| --- | --- |
| Where are the original files? | [Inventory citations and assets](https://github.com/ehartye/frc-bot-compendium/blob/main/docs/artifacts.md) with `python tools/artifacts.py`. Use `--find EXAMPLE_ID`, `--ingest MANIFEST` and `--verify` for private retrieval and integrity checks. Even `--find` refreshes the private manifest. Use one writer at a time and confirm rights independently. |
| Can I reproduce the number? | Follow [measurement recipes](https://github.com/ehartye/frc-bot-compendium/blob/main/docs/measurements.md) with `python tools/measure.py RECIPE.json`. Add `--log FILE.wpilog` for supported logs. Check video projection, shaft conventions, launch assumptions and drive ratios. |
| How much space does it take? | Use [CAD extraction and replay](https://github.com/ehartye/frc-bot-compendium/blob/main/docs/cad-geometry.md) for STEP and mesh inputs. In Research, compare CAD axes from one component, pose and frame. Check file identity, units and revision. An envelope cannot prove clearance through motion. |
| Which shapes look similar? | The [private shape pilot](https://github.com/ehartye/frc-bot-compendium/blob/main/docs/similarity.md) uses Pillow, reviewed STLs or masks and `tools/similarity.py build` then `find`. Run `python tools/compare_shapes.py` for the synthetic benchmark. Shape alone cannot establish function. |
| How well did a model predict earlier behavior? | Run `python tools/calibration.py --before YYYY --grades ABC` and read the [paired checks](https://github.com/ehartye/frc-bot-compendium/blob/main/docs/calibration.md). Check comparable units, loads and sample size. Plan an independent test. |
