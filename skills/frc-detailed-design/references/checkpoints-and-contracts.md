# Detailed design checkpoints, contracts and commands

Reference for decoupled inter-phase contracts, `subsystem-ledger@1`, Pit Control Deck checkpoints (`DD1–DD3`), live `/__detailed/*` endpoints, and v2 layout/release commands in Detailed Design. Run commands from the project root; `PLUGIN` is the installed plugin folder and `ID` is the detailed design version (`MAJOR.MINOR`).

## Seed from Preliminary Design or start standalone

Detailed Design consumes a frozen `agent-frc/preliminary-handoff@1` snapshot or starts independently without waiting on an effective preliminary release:

```sh
# 1. Promoted from an effective preliminary release
npm run detailed:seed -- --design 1.0 --from-preliminary 1.0

# 2. Standalone iteration without an upstream preliminary release
npm run detailed:seed -- --design 1.0 --standalone --design-name "Tilting carriage" --frame-mm 711x711

# Seed the subsystem ledger and human-readable work-list.md
npm run detailed:checkpoint -- seed-ledger --design 1.0

# Check cross-phase advisory sync (standalone | synced | upstream-advanced | return-open)
npm run handoff:status
```

### What `preliminary-handoff@1` and `HANDOFF.md` hand over

| Handed over | What Detailed Design does with it |
| --- | --- |
| Blockout: `generated/design.step` | Insert into Fusion at the origin as reference (step 2) |
| Robot frame and datums: `frame`, `mounts`, note | Place each joint origin on its datum (step 2) |
| Envelopes: frame, bumpers, parked height, reach | Draw each limit as a `Limit` body in `Reservations` (step 2) |
| Interfaces and allowances: `mounts`, `contacts`, note | Track in `subsystem-ledger.json` `workItems[]`; draw every undrawn connection |
| Motion cases, cycle and displaced control (`judgement.json`) | Repeat unchanged on every Fusion export check (step 4) |
| Mass and loaded-voltage criteria (`requirements.json`) | Charge every subsystem update against the stated reserve (step 4) |
| Open risks and bench tests (`judgement.json` `risks[]`) | Seed `bench-tests.json` and track in `subsystem-ledger.json` (step 1) |
| Operating point and passing range | Model the hard stop or adjustment that holds it (step 3) |
| Trials and replays | Repeat each listed trial and any trial whose contact surfaces change (step 5) |
| First work items | Seed the first `workItems[]` rows in `subsystem-ledger.json` (step 1) |

## Subsystem ledger (`agent-frc/subsystem-ledger@1`)

Stored at `cad/detailed-design/designs/ID/subsystem-ledger.json` and rendered to human-readable `cad/detailed-design/work/ID/work-list.md`:

- `subsystems[]`: `{ id, name, owner, riskRank, blockoutSolids[], replacedSolids[], status, cotsStatus, openWorkItems[], openReturnIds[], lastCheckedCommit, lastVerdictSummary }`
  - `status`: `"queued" | "detailing" | "checked" | "returned" | "ready"`
  - `cotsStatus`: `"verified" | "stand-in" | "pending"`
- `workItems[]`: `{ id, kind, handoffRef, subsystemId, closingStep, passCriterion, failCriterion, status, evidenceRef }`
  - `kind`: `"work-item" | "interface" | "risk" | "reservation"`
  - `status`: `"open" | "closed" | "returned"`

## Pit Control Deck checkpoints (`DD1–DD3`)

Stored under `cad/detailed-design/designs/ID/checkpoints/` (`dd1-anchor.json`, `dd2-subsystems-bench.json`, `dd3-readiness-gate.json`, compiled `index.json` using `agent-frc/detailed-checkpoints@1`):

| Checkpoint | Schema | Authority & gate rule |
| --- | --- | --- |
| `DD1` Fusion Anchor & Work Plan | `agent-frc/detailed-anchor-checkpoint@1` | Locks `preliminary-handoff.json`, Fusion authority/lineage ref, `subsystem-ledger.json`, and seeded `bench-tests.json`. |
| `DD2` Subsystems, Reservations & Bench Closure | `agent-frc/detailed-subsystems-bench-checkpoint@1` | When `approved`, requires every non-returned subsystem `checked` or `ready` and `bench-tests.mjs` `effectiveProblems` empty. Allows `returned` subsystems during exploratory drafting so unrelated subsystems stay unblocked. |
| `DD3` 5-Step Mechanical Readiness & Effective Gate | `agent-frc/detailed-readiness-gate-checkpoint@1` | Hard-refuses `agent-exploratory` (must be `students` or `mentor`). Requires `DD1` and `DD2` approved by `students`/`mentor` and authoritative `readiness.json` with `showcaseEligibility === "pass"`. Optional `--emit-handoff` writes `detailed-handoff.json`. |

**No change detection:** `mechanical_readiness.py`, `layout_check.py`, and `stage-gate.mjs` never read `checkpoints/` or `subsystem-ledger.json` to skip or cache checks. UI badges read strictly from authoritative `readiness.json`, `layout-verdict.json`, and `bench-tests.json` (never synthesizing a `pass` badge from UI state).

```sh
npm run detailed:checkpoint -- status --design 1.0
npm run detailed:checkpoint -- dd1 --design 1.0 --actor-kind students --who "Student Name" --rationale "Fusion master anchored to handoff datums."
npm run detailed:checkpoint -- dd2 --design 1.0 --actor-kind students --who "Student Name" --rationale "All subsystems checked and before-build bench tests pass."
npm run detailed:checkpoint -- dd3 --design 1.0 --actor-kind mentor --who "Mentor Name" --rationale "5-step readiness passed; approved for effective." --emit-handoff
```

## Live Pit Control Deck workbench (`/__detailed/*`)

Serve the multi-phase site locally with `npm run showcase:serve -- --dir docs` (use `--read-only` to disable live writes, matching static GitHub Pages). The staged review page probes `GET ./__detailed/state` silently and renders the DD1–DD3 stepper, Subsystem Status Matrix, 4 Reservation Margin Gauges, Bench-Test Tracker Drawer, 5-Step Readiness Checklist Card, and 3D Interference & Contact Pair Inspector:

| Endpoint | Purpose |
| --- | --- |
| `GET /__detailed/state` | Returns `{ editable, design, designs, checkpoints, ledger, benchTests, readiness, handoff, openReturns, sync }` |
| `POST /__detailed/dd1`, `/dd2`, `/dd3` | Records `DD1`, `DD2`, or `DD3` checkpoint sign-off |
| `POST /__detailed/ledger` | Updates subsystem `status`, `owner`, `cotsStatus`, or `replacedSolids` |
| `POST /__detailed/bench-result` | Records a bench-test result (`bench-tests.mjs`) or updates `tag`, `owner`, or `plan` |
| `POST /__detailed/return` | Opens a `phase-return@1` record and marks the affected subsystem `returned` |
| `POST /__detailed/refresh-view` | Rebuilds the staged presentation view without re-running physics |

## v2 check, release, refresh-view, return and Robot Code handoff commands

```sh
# 1. Verify Fusion export, build solids, run layout check and build review page
python PLUGIN/scripts/fusion_authority.py . REGISTER EXPORT/lineage.json
python -m frc_design_kernel build cad/detailed-design/designs/ID/design.json --out cad/detailed-design/designs/ID/generated
node PLUGIN/scripts/design.mjs preliminary-check . cad/detailed-design/designs/ID/judgement.json --require-checked --workers 4
node PLUGIN/scripts/design.mjs preliminary-page . cad/detailed-design/designs/ID/judgement.json

# 2. Stage an in-progress draft (use --preliminary standalone when unlinked)
node PLUGIN/scripts/detailed-design-release.mjs stage . --design ID --inputs cad/detailed-design/designs/ID --preliminary VERSION --authority REGISTER --lineage EXPORT/lineage.json
node PLUGIN/scripts/design-publication.mjs check .

# 3. Refresh presentation, checkpoints or ledger on a staged/effective design (refuses physics changes)
node PLUGIN/scripts/design.mjs preliminary-page . cad/detailed-design/designs/ID/judgement.json
node PLUGIN/scripts/detailed-design-release.mjs refresh-view . --design ID
node PLUGIN/scripts/design-publication.mjs check .

# 4. Bench-test tracking
node PLUGIN/scripts/bench-tests.mjs seed . --design ID --preliminary VERSION
node PLUGIN/scripts/bench-tests.mjs result . --design ID --test TEST --value VALUE --note "TEXT"
node PLUGIN/scripts/bench-tests.mjs check . --design ID

# 5. Open a structured reservation kickback to Preliminary Design
npm run phase:return -- --from-phase detailed-design --to-phase preliminary-design --from-artifact cad/detailed-design/designs/ID/design.json --reason "Carriage bearing block intrudes on reserved path." --requested-action "Widen carriage envelope by 12 mm in 1.1."

# 6. Re-link after a new effective preliminary minor version (when no motion case changed)
node PLUGIN/scripts/detailed-design-release.mjs relink . --design ID --preliminary 1.1

# 7. Mark effective (runs DD1–DD3 checkpoint gate when present + full stage gate)
node PLUGIN/scripts/detailed-design-release.mjs effective . --design ID --readiness cad/detailed-design/readiness-result.json
node PLUGIN/scripts/design-publication.mjs check .

# 8. Export frozen detailed-handoff@1 for Robot Code
npm run phase:contract -- detailed-handoff --design ID --drivetrain swerve
```
