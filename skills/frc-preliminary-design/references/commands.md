# Preliminary design commands, in order

Run every command from the repository root. `PLUGIN` stands for the installed plugin's folder and `1.0` for the design's version. The examples use invented names.

`PLUGIN` must not change during a run. Point it at an installed copy of the plugin, or at a worktree of your own. A shared checkout that another session updates mid-run spoils the result. Record the revision with each result. The project holds no plugin file: every plugin command here is one you run, from the project root.

The official layout commands use the prepared game runtime for native geometry and game-rule screening. Run `node PLUGIN/scripts/check-environment.mjs --task game-model` and reuse its prepared interpreter and kernel revision in the layout check. [Environment check](../../../docs/setup-health.md#check-the-design-library)

## Contents

- [Start a design](#start-a-design)
- [Write the inputs](#write-the-inputs)
- [Generate the solids](#generate-the-solids)
- [Run the check](#run-the-check)
- [Look at it locally](#look-at-it-locally)
- [Record checkpoints (`PD1–PD3`)](#record-checkpoints-pd1pd3)
- [Run the design auditor](#run-the-design-auditor)
- [Publish a draft](#publish-a-draft)
- [Add trials and replays](#add-trials-and-replays)
- [Judge readiness](#judge-readiness)
- [Emit the handoff contract and note](#write-the-handoff-note)
- [Mark the design effective](#mark-the-design-effective)
- [Start the next version or handle a return](#start-the-next-version)
- [Windows and CI](#windows-and-ci)

## Start a design

Choose one of two entry paths:

```sh
# 1. Promoted from Conceptual Design (writes concept-handoff@1 snapshot + design.json + judgement.json)
npm run concept:promote -- kickoff/concept-selection.json --release 1.0

# 2. Standalone iteration without a prior concept study (writes mode: "standalone" concept-handoff@1)
npm run prelim:seed -- --release 1.0 --design-name "Tilting carriage" --frame-mm 711x711
```

To bootstrap a brand-new project with the example design, fonts and starter CI:

```sh
python PLUGIN/examples/design-source/create.py . --project-review --release 1.0 --design-name "Tilting carriage"
```

Run the starter once per project, with the geometry Python environment. Replace the example's design source, judgement file and records with the project's own. For a project with `iterations/active.json`, work in its active design root. [Design iterations](../../../docs/design-iterations.md)

## Write the inputs

A design's folder, `cad/preliminary-design/releases/1.0/`, holds everything the check reads. You write these files as data. No program builds them.

| File | Holds | Read by |
| --- | --- | --- |
| `concept-handoff.json` | Frozen inbound snapshot (`agent-frc/concept-handoff@1`, `promoted` or `standalone`) | The plugin |
| `design.json` | The design source: parameters, solids, groups, fixtures, mounts, contacts, motors, drives, poses, motions and trials | The design library |
| `judgement.json` | The judgement file (`layout-judgement@2`): rules, purposes, cycle, displaced control, attachment labels, premises, narrative objectives, interactions, missionCases, open risks and `page` reference | The plugin |
| `requirements.json` | Team criteria (`design-criteria@1`): kickoff game reference, group mass accounting and loaded bus voltage floor | The plugin |
| `page.json` | Optional display copy (`review-page@1`): title, focus, notes, phase titles and solid descriptions | The plugin |
| `narrative.md` | The strategic narrative the design answers | The plugin |
| `checkpoints/` | Human-authority records (`pd1-layout.json`, `pd2-trials-risks.json`, `pd3-effective.json`, compiled `index.json` `prelim-checkpoints@1`). Display-only `reviewedRun` provenance; never skips physics checks | The plugin |
| `preliminary-handoff.json` | Frozen outbound snapshot (`agent-frc/preliminary-handoff@1`) for Detailed Design | The plugin |
| `generated/` | `design.step`, `fixtures.step` and `manifest.json`, written by the library. Never edited | Both |

Keep the split: geometry and motion go in the design source, and every reason, allowance and label goes in the judgement file. The check refuses a judgement file that carries groups, mounts, poses or motions. [What goes where](../../../docs/preliminary-design.md#the-design-source-and-the-judgement-file)

Name the inputs by project-relative path. Record the selected kernel revision in the kickoff game.

## Generate the solids

```sh
python -m frc_design_kernel validate cad/preliminary-design/releases/1.0/design.json
python -m frc_design_kernel build cad/preliminary-design/releases/1.0/design.json --out cad/preliminary-design/releases/1.0/generated
```

`validate` checks the source without building it and names the entry that is wrong. `build` writes the STEP files and the manifest. Run `build` after editing the design source and before sharing its generated solids. Commit the generated folder with the source.

## Run the check

```sh
node PLUGIN/scripts/design.mjs preliminary-check . cad/preliminary-design/releases/1.0/judgement.json --require-checked
node PLUGIN/scripts/design.mjs preliminary-page . cad/preliminary-design/releases/1.0/judgement.json
```

Use the prepared game's Python for an installed game. The team criteria point to the kickoff selection and hold the part accounting and local voltage threshold. Use `--workers N` when sharing the computer. A full check issues a complete attempt with its own measurements, verdict and physical playback. The [layout reference](../../../docs/preliminary-design.md#mass-and-voltage-budgets) describes the native weight findings and evidence.

When changing presentation, run `preliminary-page` alone. It applies the edited display fields to the issued capture and names the reviewed result. Use `--latest-draft` to inspect a newer unresolved capture. `preliminary-check --issued --json` prints the latest complete verdict for engineering review. Run a fresh layout check when the design or its judgement changes.

Read `[records]`, `[motion]`, `[attachment]`, `[weight]`, `[scope]` and `[time]`, then the verdict and first unmet requirement. Give missing observations a source and use the current layout when correcting a failure.

## Look at it locally

```sh
npm run showcase:serve -- --dir docs
```

Open the printed Local or LAN URL (`http://127.0.0.1:8080/preliminary-design/releases/1.0/`). The page cannot load its scene from `file://`. `showcase:serve` hydrates the local field cache (`/__field-cache/*`) and exposes the live Preliminary Pit Control Deck API (`/__prelim/state`, `/__prelim/pd1..pd3`, `/__prelim/waive`, `/__prelim/risk`, `/__prelim/return`). Pass `--read-only` to disable live writes (matching static GitHub Pages). For a minimal static-only server of the preliminary folder alone, `python PLUGIN/scripts/serve_preliminary_review.py` also works.

## Record checkpoints (`PD1–PD3`)

```sh
npm run prelim:checkpoint -- status --release 1.0
npm run prelim:checkpoint -- pd1 --release 1.0 --actor-kind students --who "Student Name" --rationale "Layout, mass and bus voltage verified."
npm run prelim:checkpoint -- pd2 --release 1.0 --actor-kind students --who "Student Name" --rationale "Deciding trials pass and open risks carry bench tests."
npm run prelim:checkpoint -- pd3 --release 1.0 --actor-kind mentor --who "Mentor Name" --rationale "3-of-3 readiness met; approved for Detailed Design." --emit-handoff
```

`PD1` refuses `open` narrative objectives and unwaived `reopen` verdicts when approved. `PD2` refuses risks lacking `closedBy` or `benchTest {measure, pass, fail}`. `PD3` hard-refuses `agent-exploratory` (must be `students` or `mentor`) and requires `PD1` and `PD2` approved by `students`/`mentor`. Checkpoints record human authority and display-only `reviewedRun` provenance only — they never skip or cache `preliminary-check` or the stage gate (**No change detection**).

## Run the design auditor

```sh
node PLUGIN/scripts/design-audit.mjs .
```

Run it before you publish a draft and before you propose marking a design effective. It reports, by file and line, code that does the library's work outside `custom/`, generated files that do not regenerate from the source, custom shapes and laws that do more than their contract, and missing reasons, sources, controls and brackets. It is advice and blocks nothing. Take each finding to the owner as a check-in with what you propose; fix it, or declare it with its reason in `.design-audit.json`. [The design auditor](../../../docs/design-audit.md)

## Publish a draft

```sh
python PLUGIN/scripts/stage_preliminary_review.py 1.0 --design-name "Tilting carriage"
node PLUGIN/scripts/design-publication.mjs check .
```

`--design-name` is given once, the first time a major number is published. Publishing needs a `layout-checked` verdict (`records/layout-issue.json` -> `layout-verdict.json`) and a review scene (`review-scene.json.gz`) built by `design preliminary-page`. Every declared `missionCases` entry names a trial in `design.json` and a narrative objective `judgement.json` marks `represented` (and at least one `missionCases` entry is required before marking `effective`). Pass `--site` / `--preliminary` when publishing beside a conceptual showcase directory.

Commit, push the branch and open a pull request. The push runs the project's own CI: the path and secret scan and the site check. No design check runs there; the layout check and the publication check you just ran are the checks of a draft. The site deploys from the default branch, so the draft is published when the pull request merges. Then open the published URL, `/<repository>/preliminary-design/` on the project's Pages site, and play each motion.

After any later edit, regenerate the solids when the design source changed, rerun the check in the same folder and run the staging command for `1.0` again. That publishes the next draft of the same version. [Versions, drafts and statuses](../../../docs/design-publication.md#name-and-number-a-design)

## Add trials and replays

For each interaction that decides the design:

1. Declare it in the design source under `interactions`, with its `pieces`, `materials`, `drives` and any `adjustments`. In the judgement file, say what it `decides`, name its `trial` (or `noTrial` and why) and list the `cases` it stands behind. Run the layout check: it prints the screen verdict and its reasons on a `[screen]` line.
2. Write the trial under `trials` in the design source, then run the campaign after reading its estimate:

   ```powershell
   python -m frc_design_kernel try cad/preliminary-design/releases/1.0/design.json --out cad/preliminary-design/releases/1.0/records --estimate
   python -m frc_design_kernel try cad/preliminary-design/releases/1.0/design.json --out cad/preliminary-design/releases/1.0/records --trial pickup
   ```
3. Measure each mechanical adjustment at both ends, with the largest stage allowance:

   ```powershell
   python -m frc_design_kernel measure cad/preliminary-design/releases/1.0/design.json --out cad/preliminary-design/releases/1.0/records --extremes --min-gap 1
   ```
4. Store the issued trial and adjustment results in the judgement's records folder, then run the layout check again. Each `[trial]` line gives the result word.
5. Run `design preliminary-page` to show the recorded replay.

When the design or trial inputs change, name the deciding check or trial and run it on the revised design.

[Trials and replays](trials.md)

## Judge readiness

```sh
node PLUGIN/scripts/design.mjs effective-readiness . --release cad/preliminary-design/releases/1.0 --design "Tilting carriage 1.0"
```

The report lists the three criteria as met or not met, each with the reason. It writes nothing and always exits 0. Under criterion 2 a line for each interaction gives its verdict, its trial, the result and the input it leans on most. A mission case that no passing interaction lists is `not met`. [What it reads](../../../docs/preliminary-design.md#judge-readiness-to-be-marked-effective)

## Write the handoff note

Emit the machine-readable `agent-frc/preliminary-handoff@1` snapshot and its companion `HANDOFF.md` in the design's folder before proposing effective:

```sh
npm run phase:contract -- prelim-handoff --release 1.0 --markdown cad/preliminary-design/releases/1.0/HANDOFF.md
```

(Passing `--emit-handoff` to `npm run prelim:checkpoint -- pd3` also writes `preliminary-handoff.json`.) Keep `HANDOFF.md` to a page or two of tables so Detailed Design knows where each item is and what to do first.

| Section | Contents |
| --- | --- |
| Design | Name, version, the design source, the generated STEP and how its solids are named |
| Frame and datums | Origin, forward direction, floor height; each pivot axis, travel and mounting face, with coordinates |
| Envelopes | Frame perimeter, bumpers, parked height, greatest reach |
| Interfaces and allowances | Each fit tighter than about 10 mm, each intended contact or squeeze with its allowance, each connection still carrying an unmounted-allowance label |
| Operating point and windows | The setpoints the trials passed at, with the passing and failing value on each side |
| Motion cases | The cycle, the displaced control and the path tolerance each case was checked at |
| Budgets | Mass by subsystem and the reserve; loaded voltage by duty and the margin |
| Open risks and bench tests | Each risk in `judgement.json`, closed by a named design change or listed with its measure, pass value and fail value. A bench test may carry an optional `tag`: `before-build` when it must pass before the build, `on-robot` when it is run on the finished robot |
| Trials and replays | Which interactions were tried on blockout geometry and must be repeated on real parts |
| First work items | A short list for detailed design, riskiest first |

Take each figure from the design source, `judgement.json`, `layout-verdict.json` or a trial record, and name the file. Do not retype a number that a file already holds without saying which file.

## Mark the design effective

```sh
python PLUGIN/scripts/stage_preliminary_review.py --set-status 1.0 effective
```

Mark a design effective only after the user agrees and its inputs are committed. The stage gate requires a full layout check on the committed design and a complete readiness report. For a later presentation edit, use `design preliminary-page` to rebuild the scene from the issued evidence. [The stage gate](../../../docs/design-publication.md#the-stage-gate)

## Start the next version

```sh
python PLUGIN/scripts/stage_preliminary_review.py --copy-inputs 1.0 1.1
npm run handoff:status
npm run phase:return -- --from-phase preliminary-design --to-phase conceptual-design --from-artifact cad/preliminary-design/releases/1.0/judgement.json --reason "Envelope exceeds concept bound." --requested-action "Re-run concept study with taller stowed frame."
npm run phase:contract -- return-resolve --file returns/<return-id>.phase-return.json --summary "Adopted in 1.1 effective baseline." --artifact cad/preliminary-design/releases/1.1/preliminary-handoff.json
```

| Situation | What to do |
| --- | --- |
| An edit, fix or refinement of an in-progress design | Publish the same version again. It becomes the next draft |
| A change to an effective design, including a `phase-return@1` reservation that detailed design returned | The next minor version, such as `1.1`, then resolve the return record once effective |
| A different architecture, or a start-over | The next major version, such as `2.0`, with its own name |
| Checking cross-phase sync | `npm run handoff:status` prints advisory `standalone | synced | upstream-advanced | return-open` per phase |

## Windows and CI

- The commands run unchanged in PowerShell and in Git Bash. Use forward slashes in every path you write into a file.
- Keep committed paths short. A deep folder plus a long file name passes the Windows path length and fails a clone.
- Write no drive letter or home folder into a script, a design file or a record.
- The project's CI runs on Linux and runs only the project's own scan and site check. Run `node PLUGIN/scripts/design-publication.mjs check .` before every push.
- A project may depend on the design library. Whether its own CI regenerates the solids is the project's choice; the reference CI does not.
- After a plugin update, `preliminary-page` keeps a review page that already exists. If the project elects to replace that template, preserve its custom text first.
- Write browser-check captures to a scratch folder outside the checkout.
