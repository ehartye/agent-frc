# Preliminary design: the layout and its check

This page is the reference for the layout check: what the design source and the judgement file hold, what each flag does and how to read the result. For the order of work, the defaults and what to try when something fails, start from the [preliminary design skill](../skills/frc-preliminary-design/SKILL.md). For the commands in order, see [commands](../skills/frc-preliminary-design/references/commands.md).

A preliminary design is one robot frame and one layout: fixed structure and bumpers, mounts, moving members, a finite game piece, the field parts the mission touches and the service envelope. Simple conservative solids are enough to decide an architecture. Record what each one bounds and what geometry is missing.

Three kinds of repository take part, and each has one job:

| Repository | Holds | Runs |
| --- | --- | --- |
| The robot project | Data: the design source, custom shapes, the generated solids and records, the published page, its own CI | No plugin code |
| The design library, `frc-design-kernel` | Code that builds solids from a design source and measures clearance, attachment and mass along its motions | Nothing of the plugin |
| The plugin | The coding agent's tool: which cases to check, what a result means, readiness, the review page, publishing | The library |

The library builds and measures. The plugin judges. A design's end poses alone leave the path between them untested, so every motion is checked as a case.

## Contents

- [Work an invented example](#work-an-invented-example)
- [The design source and the judgement file](#the-design-source-and-the-judgement-file)
- [Work in three stages](#work-in-three-stages)
- [What a stage and the design source must say](#what-a-stage-and-the-design-source-must-say)
- [Run the check](#run-the-check)
- [Nothing floats](#nothing-floats)
- [Keep the layout a blockout](#keep-the-layout-a-blockout)
- [Interactions, trials and adjustments](#interactions-trials-and-adjustments)
- [Size the checks to the risk](#size-the-checks-to-the-risk)
- [Judge readiness to be marked effective](#judge-readiness-to-be-marked-effective)

## Work an invented example

With the geometry Python environment selected and the design library installed, write the example into a new folder, generate its solids and check it.

```sh
python examples/design-source/create.py layout-trial
node scripts/design.mjs preliminary-check layout-trial cad/preliminary-design/releases/1.0/judgement.json --require-checked
```

`layout-trial` stands for a repository. The design sits in the folder `cad/preliminary-design/releases/1.0/` inside it, with every file named from `layout-trial`, and nothing is generated at its top level. The starter draws nothing: it writes the design source and the judgement file as data, runs the library's `build` and then the check.

The carrier rotates 90° with a finite article while a neighbouring slide travels 12 mm. A separate park motion returns the carrier and slide. The service motion withdraws the group 80 mm. Each stage reserves 1 mm between unrelated solids. The layout clears acquisition, the loaded turn, release, parking and service withdrawal.

As a control, moving a fixed rail 50 mm into the arc leaves both operating end poses clear and puts the head through the rail at half travel. Read the pair and stroke fraction in the verdict. The example uses invented figures and simple shapes.

The invented robot weighs 11 to 13.5 kg against its 15 kg limit. Its 11.2 to 14 kg running estimate includes the article. Simultaneous demand of 32 to 50 A leaves 10.0 to 11.264 V in the weak-pack case, above the 9.2 V required. Raise the drive's upper estimate from 30 A to 80 A in the loaded turn and the low end falls to 8.5 V. That change reopens the layout decision with identical geometry.

## The design source and the judgement file

A design has two inputs, kept apart on purpose.

| File | Whose | Holds |
| --- | --- | --- |
| `design.json`, the design source | The library's | Parameters, solids, groups and what carries what, fixtures, mounts, contacts, poses and motions |
| `judgement.json`, the judgement file | The plugin's | The design source's name, a stage for each motion, the cycle, the displaced control, attachment labels, the scope guidelines, budgets, premises, the narrative list and the `presentation` text |

The rule for what goes where: if the library needs it to build or place a solid, it is in the design source. Every reason, allowance, label and explanation is in the judgement file. The check refuses a judgement file that carries `groups`, `mounts`, `contacts`, `poses`, `motions`, a `datum`, a `step` or a `motion` reference, and names what to move.

### The design source

The format is the library's and is described in its [design document](https://github.com/ehartye/frc-design-kernel/blob/main/DESIGN.md). The library is in its settling period, so the format may still change; after an update, the library's message says what to fix. What the layout check asks of a source:

- **Frame.** `frame` states the origin and axes in words. The floor is at Z = 0 unless `attachment.floorZMm` says otherwise.
- **Groups.** A group is one rigid body. Its `role` is one of `structure`, `bumper`, `drive`, `battery`, `mechanism`, `payload`, `service`, `other` or `fixture`. A layout needs the first six.
- **Solids.** One per functional volume, from the listed shapes, with sizes worked out from `parameters`. A purchased or field part is placed from its STEP file with `part`. A custom shape is the exception: it needs a reason and limits, and it only makes one solid.
- **Fixtures.** Field parts and game pieces on the field go under `fixtures`, never under `solids`. Use the official models where the project has them.
- **Mounts.** Each mechanism group has at least one mount with a `note`: the note is the basis the review shows. The mount point lies inside its host's box.
- **Contacts.** Two solids that are meant to touch are a [declared contact](#declare-an-intended-contact), with a note and the motions it holds in.
- **Poses and motions.** One motion for each checked stroke, starting from a named pose. A curved move is one motion: a `path` operation, or a motion `through` poses. Each motion of the cycle starts where the one before it ended.

Generate the solids with `python -m frc_design_kernel build SOURCE --out FOLDER`. Use the generated manifest and STEP files to inspect the build.

### The judgement file

Use the complete invented starter judgement as a reference. This excerpt shows how the inputs connect.

```json
{
  "schema": "agent-frc/layout-judgement@2",
  "issue": "invented-design-1.0",
  "source": {"file": "cad/preliminary-design/releases/1.0/design.json"},
  "records": {"folder": "cad/preliminary-design/releases/1.0/records"},
  "requirements": {"file": "cad/preliminary-design/requirements.json"},
  "page": {"file": "cad/preliminary-design/releases/1.0/page.json"},
  "control": {"motion": "loaded-turn", "displaced": "rail", "moving": "head",
              "offsetMm": [0, -50, 0], "basis": "Move the fixed rail into the arc"}
}
```

The design source names each motion. The judgement gives its allowances, local purposes and narrative cycle, plus the displaced control and accepted premises. The team keeps the presentation in its page file. The requirements reference points to the team criteria used in [mass and voltage budgets](#mass-and-voltage-budgets).

A stage holds:

| Field | Meaning |
| --- | --- |
| `purpose` | `operating`, `park` or `service` |
| `phase` | The mission phase whose animation plays this stage. [Animations](#animations-show-the-mission-the-check-list-shows-the-evidence) |
| `basis` | What the motion is, in a sentence |
| `minGapMm`, `allowanceBasis` | The allowance between unrelated solids, and why that figure |
| `pathToleranceMm` | How closely the motion follows the path it stands for. Reported against the scope guidelines |
| `absent` | Solids taken out of the scene before the motion, such as a cover removed before a part is lifted out |
| `extract` | `true` for a service withdrawal: the moved solids must end beyond the allowance of everything that stayed |
| `requiredContacts` | Pairs that must come within `maxGapMm` in a `window` of the stroke, such as a hook seating on a bar |
| `payloadCompression` | How deep a roller or guide may press into a ball or round-section game piece. [Judge a squeezed game piece](#judge-a-squeezed-game-piece) |
| `depth` | How many times the search may halve the stroke before it reports a pair as open. Default 9 |
| `carriedWith`, `transportedBy`, `freePath`, `supportedBy` | [What moved each payload](#move-a-payload-by-contact-transport), by the name of the design library trial that moved it |

Team criteria (`requirements.json` using `agent-frc/design-criteria@1`) stay beside the judgement file (or shared under `cad/preliminary-design/`) so the kickoff selection, group mass accounting and loaded bus voltage floor are read on their own.

### What the check does not do

- It runs no trial. The library runs them; the check reads their record. [Interactions, trials and adjustments](#interactions-trials-and-adjustments)
- It measures the full layout after checking its required inputs.

## Work in three stages

| Stage | What you do | It settles when |
| --- | --- | --- |
| 1. Arrange and measure | Write the design source, generate the solids, run the layout check | The issued verdict reads `layout-checked` |
| 2. Planar trials | Try each deciding interaction in its plane, with a control, brackets and a half-step repeat | Each trial passes, or its risk is listed as a bench test |
| 3. 3D confirmation | Try the interactions a plane cannot show, on the settled layout | The same |

A finding from stage 2 or 3 is fixed in the design source. Never edit a generated STEP, a manifest or a scene: the next generation would undo the edit and the verdict would describe solids nobody drew. After the fix, regenerate the solids, check the layout and rerun the deciding trial. Two round trips on one interaction is a check-in with the user.

## What a stage and the design source must say

### Name files by path

Name every file by its project-relative path, as `{"file": "..."}` (or `{"folder": "..."}` for `records`), and type no hash:

```json
"source": {"file": "cad/preliminary-design/releases/1.0/design.json"},
"records": {"folder": "cad/preliminary-design/releases/1.0/records"},
"requirements": {"file": "cad/preliminary-design/requirements.json"}
```

The same form serves every reference in the judgement file (`source`, `requirements`, `narrative.file`, `premises`, `page`). The check reads each committed file and records its SHA-256 digest in `layout-verdict.json` under `inputs`.

### The displaced control

Select a matched displaced control: one solid that stays still in a motion, shifted by a measured offset against one solid that moves there. The library measures that one pair with the solid shifted, and the check requires it to be rejected. A control that passes shows that the check could not have failed, so the verdict stays `provisional`.

### Narrative list and component explanations

Before drawing solids, read the project's current strategic narrative from opening through endgame, including contingencies. In the judgement file, set `narrative.file` to its project-relative file, as `{"file": "..."}`.

Under `narrative.objectives`, give each objective and fallback an `objective`, a `disposition` (`represented`, `open` or `out-of-scope`) and a `basis` naming its motion, gap or explicit scope decision. The author reconciles the list with the complete narrative. The check reads the source, records its digest under `inputs.narrative` in `layout-verdict.json` and verifies the recorded coverage.

For each solid and fixture, set `presentation.components[NAME].purpose` and `.rationale`. Explain the function and the reason this architecture needs the solid. These appear in the review page's inspector. The same entry takes the optional display `name`, `category`, `subsystem` and `material`, so a rename is a presentation edit.

A missing explanation or an open narrative objective leaves the verdict `provisional`, unless another finding already blocks it.

### Move a payload by contact transport

A fixed pocket, powered rollers or a deployable lip can move the article while no mechanism moves rigidly with it. Write the interaction's trial in the design source, run it with the library, and declare the transport in the stage with the trial's name:

```json
"transportedBy": {
  "carried article": {
    "mechanisms": ["carrier"],
    "drive": {"carrier": "Roller surface held at a fixed powered speed"},
    "trial": "pickup",
    "basis": "The article rolls in on the powered carrier surface"
  }
}
```

- Each transporter must be a `mechanism` group. A transporter that does not move in the motion needs a named `drive`.
- The payload's move in the motion must be the trial's fitted path: copy `trials.NAME.fit.operation` from the library's record into the design source as the move of every solid of the payload group. The judgement file names that record as `"trials": {"file": ".../records/trials.json"}`.
- When every condition holds, an operating stage satisfies the loaded-operating requirement.

A trial not in the record, a move that is not its fitted path or an undeclared stationary drive is listed in `missingInputs`, and the stage does not count. The check binds the path to the trial; the trial's record says what it found. [Find what moved the piece](../skills/frc-preliminary-design/references/trials.md#find-what-moved-the-piece)

### One trial, several stages

One trial can run through several stages, such as a drop, a ride on a pocket and a seat. Give each stage a window of the trial: `"trial": "receive", "window": [0.42, 0.91]`. Both ends are times at which the fit kept a point, listed in the record as `fit.atS`. The stage's move is then the fitted path through the kept points inside the window. Set the trial's `fitToleranceMm` small enough that each stage boundary is a kept point.

### A free payload path

A released, launched or dropped article is carried by nothing: its path comes from a trial. Declare the free path in the stage with the trial's name, and write its fitted path as the payload's move:

```json
"freePath": {"carried article": {"trial": "release", "basis": "The article leaves the carrier and flies free"}}
```

A free path never satisfies the loaded-operating requirement by itself. Another operating stage, or a carried or transported payload in the same stage, must show the mechanism moving the article. The review scene names the trial in the case's evidence method.

### A payload a field fixture supports

An article that rolls down a field chute or rests in a field target is supported by the field and moved by no mechanism. List the field part under `fixtures` in the design source and declare the support in the stage:

```json
"supportedBy": {"carried article": {"fixtures": ["lane"], "trial": "lane roll", "basis": "The article rolls down the lane"}}
```

Each name in `fixtures` must be a fixture present in the stage, and the payload's move is the trial's fitted path. Like a free path, a supported path never satisfies the loaded-operating requirement by itself.

A payload is declared once in a stage: carried, transported, on a free path or supported.

### Declare an intended contact

Unrelated solids must stay `minGapMm` apart. Two solids that are meant to touch, seat or share material fail that test until the design source says so. Decide which of these applies:

| The two solids | Do this |
| --- | --- |
| Are one physical part drawn as two, such as a line and its termination | Draw them as one solid |
| Have coincident faces by accident, leaving a sliver overlap or a near-zero gap | Pull one back by the clearance allowance |
| Meet at a designed joint or seat | Declare the contact |

Declare the contact where the design is written, with the motions it holds in:

```json
"contacts": [{"pair": ["carrier", "pivot"], "during": ["loaded-turn"], "note": "Carrier seats on the pivot"}]
```

Without `during` the contact holds in every motion. Declare only what the design intends. A declared contact removes that pair from the clearance test, so a real interference declared away is hidden.

### Judge a squeezed game piece

A roller or guide that squeezes a soft ball or a round-section ring shares volume with it by design. Declare the pair as a contact during that motion, then say in the stage how deep the squeeze may go:

```json
"payloadCompression": [{"payload": "sample", "contact": "pad", "maxDepthMm": 1, "basis": "Allowed one-sided squash of the piece"}]
```

The library measures how far the contact surface reaches inside the piece's section along the whole stroke, with a proven ceiling. The check judges it: `pass` when the deepest point stays within `maxDepthMm` and the ceiling is proven, `fail` past it, and `open` when the search reached its depth limit. A failing squeeze blocks the layout like a failing clearance case. `payload` is a solid of a payload group, `contact` is not, and `maxDepthMm` is above zero and less than the piece's section radius. The check prints one `[squeeze]` line per rule.

The allowed depth is a best guess with a basis, like every other input. Treat it as an assumption to cover with an adjustment, such as a slotted roller mount, and put the squeeze on the builder's bench-test list.

### Mass and voltage budgets

The team criteria state the local bus threshold, link the kickoff game selection and account for excluded parts by physical design group.

```json
{
  "schema": "agent-frc/design-criteria@1",
  "basis": "Invented minimum from the controller duty review",
  "minBusV": 9,
  "game": {"file": "kickoff/scenario.json"},
  "massAccounting": {
    "BATTERY": {"groups": ["power-pack"], "basis": "The complete battery assembly is in this group."},
    "LOCATION_TAG": {"groups": [], "basis": "The model's mass ledger contains no event tag."}
  }
}
```

Use the kickoff scenario that selects the installed kernel season, its exact revision and native event kinds. The invented example selects an invented native snapshot. Use the prepared game runtime's Python for both the game and CAD.

For each native inspection rule, the checker submits the high end of the measured mass range that the rule counts. Game pieces, field fixtures and service gauges stay outside robot mass. Each exclusion needs a sourced part binding, keyed by native part role or Thing ID. A battery or bumper binding must list exactly the corresponding group roles in the model. Use an empty group list with a basis for an absent part. Missing or contradictory accounting keeps the affected rule open. The verdict identifies the edition, event context, reading, rule, native status, signed margin and accounted groups. The screen evaluates the modeled design ranges. Physical inspection uses the actual robot.

The voltage check compares the low end of the loaded bus with the team's threshold and the motor voltage needed. A current-limited drive fails its check. [Shared electrical loads](shared-power-review.md) explains the accounting.

When `design.cargo` or a `storage.capacity.<piece>` premise is declared, the layout check also runs the kernel `cargo` job: clipping declared bays to the stowed robot envelope, subtracting non-`payload`/non-`fixture` solids to verify `packedCapacityEstimate >= capacity`, verifying discrete 3D packing (`packedGridCount >= capacity`) and physical floor/perimeter bay containment walls (`bayContainmentOk` / `bayContainmentFailures`, rejecting half-height walls on taller claimed bays), sweeping the piece through `passages` (allowing `ignoreSolids` only on `role: "mechanism"` rollers/guides, never `structure`/`drive`/`battery`/`bumper`), sweeping projectile paths across `launchPorts` (`pivotMm`, `muzzleForwardMm`, `baseYawDeg`, `yawRangeDeg`, `elevationRangeDeg`, optional `launchSpeedMps` gravity drop, and `minClearanceMm`; automatically scaffolded by `concept:promote` for ranged outputs, with `ignoreGroups`/`ignoreSolids` audited strictly to `role: "mechanism"`) to report `launchClearanceOk`, `minLaunchClearanceMm`, per-port `launchPorts`, and `launchClearanceFailures`, checking for full-width overhead bay blockages, verifying modeled `payload` group mass against full load (`capacity * pieceMassKg`), and confirming whole-robot drive `movingKg` includes `dryInspectionMassKg + expectedFullLoadKg`. While payload mass stays excluded from official dry weight limits (`notRobotWeight`), any failing `cargo` geometry, containment, discrete packing, passage, launch-cone self-clearance, or loaded drive mass blocks the verdict (`status: "blocked"`), and a missing `design.cargo` reopens `storage.capacity.*`.

## Run the check

From the project root, use `PLUGIN` to name the selected Agent FRC installation.

```sh
python -m frc_design_kernel build cad/preliminary-design/releases/1.0/design.json --out cad/preliminary-design/releases/1.0/generated
node PLUGIN/scripts/design.mjs preliminary-check . cad/preliminary-design/releases/1.0/judgement.json --require-checked
node PLUGIN/scripts/design.mjs preliminary-page . cad/preliminary-design/releases/1.0/judgement.json
```

The check captures the native design source and its referenced subsystem, trial, STEP and custom model files before requesting fresh measurements. The kernel uses those same files for every job, adjustment and the physical playback. `records/layout-issue.json` selects the complete result, including its verdict, native job records and playback. If a required file cannot be captured or the check is interrupted, the previously issued result stays available. Run a fresh check when geometry, motion, official inputs or budgets change.

| Flag | Effect |
| --- | --- |
| `--require-checked` | Exits 1 when the fresh result is anything other than `layout-checked` |
| `--json` | Prints the layout verdict as JSON |
| `--issued` | Reads the latest completed check, including an unresolved draft |
| `--workers N` | Sets the kernel's worker count |
| `--quiet` | Omits progress lines |

Read the named motions, attachments, weight findings, loaded voltages and first unmet requirement. The verdict is `layout-checked` when the required checks pass, `provisional` when evidence is open, `blocked` for a failing required check, and `reopen` for a premise the design has outgrown.

### Rebuild the review without rerunning the cases

For a presentation edit, run `design preliminary-page` by itself. It applies the authored display fields to the issued physical capture. The command names the reviewed result and keeps the last passing capture visible while a newer draft is unresolved. To inspect the newer capture, run `preliminary-page ... --latest-draft`. If the design has yet to pass its first check, the review shows the latest completed draft. `preliminary-page ... --check` compares the saved scene with that review without writing.

### Look at the result

Serve the generated `review.html` and its `review-scene.json.gz` over HTTP and open the page. `npm run showcase:serve` (or `python PLUGIN/scripts/serve_preliminary_review.py`) serves the published site from the project root; `python -m http.server` in that folder also works. Opened from `file://` the page cannot load the scene. When `scene.fieldCadSha256` is present, `stage_preliminary_review.py` automatically stages a deterministic gzipped `<site>/field-cache/<sha256>/viewer-field.glb.gz` from `FRC_FIELD_CACHE` (default `~/.cache/frc-design-kernel/field-cache`) and records `"fieldGlb": "../../../field-cache/<sha256>/viewer-field.glb.gz"` in `release.json`. `review.html` loads `scene.fieldGlb`, `../../../field-cache/<sha256>/viewer-field.glb.gz`, `../../field-cache/<sha256>/viewer-field.glb.gz`, `./field-cache/<sha256>/viewer-field.glb.gz`, and finally `/__field-cache/<sha256>/viewer-field.glb` (when served via `showcase:serve`), decompressing `.glb.gz` in the browser with `DecompressionStream`. It transforms the mesh with `fieldXform` or `fieldTransformMm`, renders official carpet and field structures with their STEP XCAF glTF material colors (excluding carpet from local framing), frames the robot alongside nearby official field interaction components on open and via **Fit field interaction** (with **Fit whole field** for the full arena without Z-clipping, orthographic by default for CAD clearance inspection with a **Perspective** toolbar toggle for natural whole-field viewing), supports click-to-inspect on official field CAD nodes in the Component Inspector, and hides coarse `fixture` overlay bodies while preserving `fixtures` solids as an automatic fallback when offline or unavailable.

The page fetches and decompresses the scene, which holds every value it shows. Use `design preliminary-page ... --check` to verify the scene against the selected issued capture and authored presentation.

Select an animation, orbit and pan around its solids, then play or scrub the position on the path. The page uses the same starting poses and ordered rigid transformations as the check, including simultaneous motion. The frames illustrate the stroke. The verdict gives the numerical bound, obstruction or open interval.

How the check counts pairs:

- Stationary pairs are checked in each retained scene.
- Pairs whose relative pose stays constant, including members carried by the same motion, are cleared without an exact query when their bounding boxes are more than `minGapMm` plus 0.001 mm apart. The verdict omits these rows and counts them in the case's `counts.constantPoseBroadPhase`.
- An exact constant-pose result is reused across cases only when both bodies have the same source solid and initial pose. `counts.constantPoseReused` records each reuse.

The scene stores one tessellation per body in its placed STEP pose. Each case carries only its frame placements, so the scene grows with the number of bodies and frames, not with the number of cases.

If one interface changes later, find its neighbours through the group roster. Recheck the affected loaded, park and withdrawal cases, repeat the displaced control and publish the result as the next draft.

### Animations show the mission; the check list shows the evidence

The review page keeps two things apart.

- **The animation list** is what a reviewer plays to see the robot do its job. It holds one entry per mission phase, such as reset, acquire, lift, feed or climb. Each entry plays that phase's whole motion from start to end as one clip. The requirement that a published design plays a mission task is about these entries.
- **The check results** are the evidence that the motion clears. A case is one straight segment of a path, so a phase checked at a fine tolerance has many cases. They sit in the "Check results and decision" section, one row per phase: the number of cases checked, their results, the tightest clearance, the allowance and the path tolerance used. Open a phase to see its cases. From the tightest or a failing case, jump the viewer to that pose inside the phase's animation.

A segment is not an animation. Splitting a path more finely adds rows to the check results and adds nothing to the animation list.

Name the phase of each case in its entry under `stages`, and give a phase a title under `presentation.phases`:

```json
{
  "stages": {
    "acquire-01": {"purpose": "operating", "phase": "acquire", "pathToleranceMm": 10},
    "acquire-02": {"purpose": "operating", "phase": "acquire", "pathToleranceMm": 10},
    "lift": {"purpose": "operating"}
  },
  "presentation": {
    "phases": {
      "acquire": {"title": "Acquire a piece from the floor"},
      "lift": {"title": "Lift to the delivery height", "headline": true}
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `stages.CASE.phase` | The mission phase this case is a segment of. The cases of one phase are consecutive in `cycle`, because one animation plays one continuous motion. |
| `presentation.phases.PHASE.title` | The name shown in the animation list and the check results. Without one, the phase ID is shown as words. |
| `presentation.phases.package-displacement-control.title` | The name the displaced control takes in the animation list. Without one it reads "Displaced control". The control takes a title only. |
| `presentation.phases.PHASE.headline` | `true` lists the phase under **Mission animations**; `false` lists it under **Other checked motions**. Without it, a phase is a mission animation when it holds an operating case of the cycle. Park and service phases are other checked motions. |

A judgement file that names no phase needs no edit. The phase of a case is then its ID without a trailing segment number, so `acquire-01`, `acquire-02` and `acquire_3` are one phase, `acquire`, when they follow one another. Only a number after `-`, `_`, `.` or a space counts: `lift-l2` stays `lift-l2`. A derived phase that returns later in the cycle becomes a second animation, `acquire-run-2`. When this still leaves more than twelve animations, the check writes a `[view]` note that asks for phase names. The note is information and does not change the result.

The displaced control is listed once, under **Check control**, by its title. A replay is listed under **Trial replays**. A link to `?case=ID` opens an animation, a replay or a case; a case opens inside its animation at its own start.

The scene carries the list as `animations`. Each entry holds `id`, `title`, `mission` and the `cases` it plays in order. If a judged path tolerance changes, run the layout check before rebuilding the view.

## Nothing floats

Every physical robot solid in a preliminary layout is held by something. It touches another robot solid, or the design source gives it a mount, and that chain of contacts and mounts leads to the frame. A solid that hangs in space reads as a mistake to a reviewer, so fix it before sharing the review page: draw the support that carries it, or add its mount. Do not wait to be asked.

Sometimes a support is deliberately not drawn yet. Label that solid as an unmounted allowance in the judgement file and give the reason:

```json
"attachment": {
  "unmounted": {"control-panel": "Panel stand-offs are chosen with the electrical layout in detailed design"}
}
```

List field parts under `fixtures` in the design source, not in a robot group, so they are drawn as field and left out of the robot. A fixture reaches the floor, or rests on a fixture that does. Label one that really hangs, such as a chain or a hanging target:

```json
"attachment": {
  "suspended": {"hanging-target": "Hangs from the overhead truss, which this layout does not include"}
}
```

### Read the attachment section of the layout check

After the motion cases, the layout check writes an `[attachment]` section to stderr. It reads the opening case at its start pose, the pose the review opens on.

```text
[attachment] acquire start pose, touching within 3 mm: 41 robot solids checked, 2 floating, 3 held by a registered mount alone, 1 unmounted allowance, 1 field fixture off the floor
[attachment] floating: camera (sensors); nearest attached solid upright-left, 38.5 mm away
[attachment] floating: hopper-wall (hopper); nearest attached solid frame-rail-rear, 12 mm away
[attachment] held across a gap by a registered mount alone: arm, arm-roller, lift-carriage
[attachment] unmounted allowance: control-panel (electrical): Panel stand-offs are chosen with the electrical layout in detailed design
[attachment] field fixture off the floor: target-shelf, lowest point 410 mm above the floor at Z = 0 mm
[attachment] note: nothing floats. Give each floating solid a support that touches it and traces to the frame, or give it a mount; ... Until then the layout is not layout-checked.
```

Read it after every check and clear each `floating` and `off the floor` line. How it decides:

- **Touching** means the surfaces are within 3 mm. State another figure as `attachment.gapMm`. A pair the design source declares as a contact touches.
- **The frame** is the connected set of solids that holds the most members of `structure` groups.
- **A registered mount** holds the member it names to its host. A mount without a member holds the member of its group that lies nearest the mount point. A solid held only this way, with no modelled solid touching it, is listed as held by a registered mount alone. That is not a finding, but it still looks detached in the review until its bracket or shaft is drawn.
- **An unmounted allowance** is listed apart with its reason, and so is anything it carries. When a labelled solid reaches the frame after all, the line says the label can go.
- **Left out:** field fixtures, game pieces (`payload` groups), `service` groups and components whose `volumeType` is `gauge`.
- **The floor** is Z = 0 in the robot frame. State another height as `attachment.floorZMm`.

The verdict carries the same report in its `attachment` field: `floating` (each with its `group`, `nearest` attached solid and `gapMm`), `heldByMountOnly`, `unmountedAllowances`, `onUnmountedAllowance`, `fixturesOffFloor` and `suspendedFixtures`.

The stock review page lists every row under **Attachment: nothing floats**, below the required components. Choose a row to select that solid in the model. An unmounted allowance is drawn hatched and the inspector shows its reason.

A floating solid or a field fixture off the floor that no label explains fails the layout: the verdict's status is `blocked`, its first unmet requirement names each one, and the layout is not layout-checked until each is supported, mounted or labelled with its reason.

The library measures it at the start pose of the opening stage. `--quiet` omits the stderr lines.

## Keep the layout a blockout

Preliminary design is lightweight, fast iteration. These are guidelines for how much detail a preliminary layout carries. They keep the work at the level where an architecture is decided, and they tell the agent when to check in with the user before going deeper. Work may go past a guideline with an agreed, bounded budget.

- **A preliminary layout is a blockout.** Use one solid per functional volume, about 30 to 80 solids for a whole robot. Leave out fasteners, bearings, lines and brackets unless one of them is the risk being examined.
- **Answer clearance questions to about 10 mm.** A fit tighter than that becomes a listed interface, with its allowance, for detailed design.
- **Keep mass and power as estimates.** Estimate by subsystem and hold a reserve.
- **Run physics trials on the few interactions that decide the architecture.**

The 30 to 80 solids and the 10 mm figure are starting figures, not measured values. A project states its own under `scopeGuidelines` in the judgement file:

```json
"scopeGuidelines": {"solids": 60, "toleranceMm": 15}
```

### Check in before going deeper

The agent pauses and tells the user when either of these is about to happen:

- the work would refine a path or clearance tolerance below 10 mm, or
- the layout would exceed 80 solids.

The agent and the user then agree an extended budget before the work continues. The budget names four things:

1. what extra detail is added,
2. which question it answers,
3. how much time, or how many cases or solids, it may use, and
4. when it stops.

The check-in makes sure the work is not getting carried away. Once the budget is agreed the work continues, and the agent checks in again before going past it. Record the agreed budget in the judgement file so the next reader sees it:

```json
"scopeGuidelines": {
  "extendedBudget": {
    "detail": "Idler shafts on the carrier",
    "question": "Does the carrier clear the rail with its shafts in place?",
    "allowance": "Six more solids and one case refined to 2 mm",
    "stopsWhen": "The carrier and rail pair is resolved either way"
  }
}
```

### Read the scope line of the layout check

Record the path tolerance each case was split at as `pathToleranceMm` in its entry under `stages` in the judgement file. Before the first case runs, the layout check writes one `[scope]` line to stderr with the number of placed solids and the finest declared path tolerance, each beside its guideline. Field fixtures are counted apart from the solids. A second line says so plainly when a guideline is passed, and names the agreed budget when the judgement file records one.

```text
[scope] solids=96 (guideline: up to about 80 for a whole robot) finest path tolerance=2 mm in lift-loaded (guideline: 10 mm or coarser) figures=plugin default
[scope] note: the layout has 96 solids, past the guideline of about 80 and lift-loaded is checked to a 2 mm path tolerance, finer than the guideline of 10 mm. This is information and does not change the result. Check in with the user and agree a bounded extended budget (what detail, for which question, how much time or how many cases or solids, and when it stops) before going deeper, then record it under scopeGuidelines.extendedBudget in the judgement file.
```

The verdict carries the same figures in its `scope` field: `solids`, `fieldFixtures`, the `guideline` figures and whether they came from the plugin default or the judgement file, `finestPathToleranceMm` with its case, the number of cases with no declared tolerance, the guidelines `passed`, and the agreed `extendedBudget` when one is recorded. The report is information. It never changes a status, a missing input or an exit code, and the publication check does not read it. A plan that sets none of these keys is checked as before; its verdict gains only the `scope` field. `--quiet` omits the stderr lines and keeps the field.

## Interactions, trials and adjustments

An **interaction** is a game piece meeting the robot or the field: a pickup, a hand-off, a hold, a launch. The design source declares each one with its piece, its section plane, the solids it meets and where the piece sits, and the trials and adjustments that go with it. The library computes plain facts about each interaction and runs each trial; the layout check judges what those facts mean and records it in the verdict. [The library's interactions, trials and adjustments](https://github.com/ehartye/frc-design-kernel/blob/main/DESIGN.md)

Say in the judgement file what each interaction decides and which trial answers it:

```json
"interactions": {
  "pickup": {"decides": "Whether the belt intake can replace the roller intake", "trial": "pickup", "cases": ["acquire-1"]},
  "staging": {"decides": "Nothing: the hopper floor holds the piece whatever the friction", "noTrial": "No result would change the hopper floor", "cases": []}
},
"trials": {"file": "cad/preliminary-design/releases/1.0/records/trials.json"},
"measurements": {"file": "cad/preliminary-design/releases/1.0/records/measurements.json"}
```

`decides` is the decision the trial could change. The review page and the readiness report say it beside each trial that is not run yet, so a reader sees what is open. Never run a trial whose outcome could not change a decision: give `noTrial` and the reason instead. `cases` are the stages whose motion the interaction stands behind; a mission case counts toward being effective only when an interaction that meets its bar lists it. `trials` and `measurements` name the library's records, in one folder. An interaction the judgement file does not explain is a missing input: what it decides is settled at the arrangement stage, before any trial runs.

### The screen verdict

At the arrangement stage, before a trial is written, the check reads the library's screen facts for each interaction and gives one verdict with its reasons in plain words. Each reason gives what was measured and the guideline it is held to, such as `unguided on the plus side of the plane; guideline: a guide within 15 mm, a tenth of the piece's width`:

| Verdict | When | What a trial must show |
| --- | --- | --- |
| `planar is enough` | The piece is round in the section, every meeting solid is the same across its width, and nothing leaves the plane | A planar trial: control rejected, brackets held, half step agrees |
| `needs 3D` | The answer may depend on what one section cannot show | A 3D trial (`"engine": "mujoco"`) |
| `configurable` | A simulated result is only a best guess: a deep squeeze, or a compliant or flexible surface | The best-guess case passes and a declared adjustment covers the assumed range |

The guidelines, kept in the plugin, send an interaction to `needs 3D` when:

- the piece is not round in the section;
- a meeting solid's section changes across the piece's width by more than about 5% of the piece's thickness, or 2 mm;
- a meeting solid has a face curved across the plane, such as a funnel, a dome or a cone;
- a side is unguided, or its gap is more than about a tenth of the piece's width. A ball counts only where a meeting solid ends inside its width;
- a mechanism the piece meets turns or slides out of the plane. The field moving under a driving robot does not count;
- more than one piece is involved;
- the target is off the plane;
- the stated approach angle is beyond about 10 degrees.

It goes to `configurable` when a squeeze is deeper than about a tenth of the piece's thickness or a meeting solid is compliant or flexible. These are guidelines. When the author knows better, override the verdict with the reason: `"override": {"verdict": "planar is enough", "reason": "The second ball waits behind the gate"}`. The verdict keeps the screened verdict beside the override, and the review page and the readiness report list every override.

### Trials and issued evidence

Write each trial as data in the design source and run it with the library: `python -m frc_design_kernel try design.json --out records`. The check reads its record and says, per interaction, the trial's result word, its engine, its stated and standing assumptions, every input with its source and range, the input it leans on most, and the adjustment windows the coverage campaign found. The readiness report compares the recorded trial outcome with the interaction's acceptance bar.

A stage binds a payload's motion to a trial by name, so the animation is the trial's own path:

```json
"transportedBy": {"carried article": {"mechanisms": ["carrier"], "drive": {"carrier": "Belt at its set speed"}, "trial": "pickup", "basis": "The belt lifts the piece"}}
```

The payload's move in that motion must then be the trial's `fit` operation, copied into the design source as it is. A move that differs is a missing input.

### Adjustments

What the built robot can change is design data in the source: a slotted mount (`mechanical`), a preload (`spring`) or a set speed (`setpoint`). A trial names the adjustments that apply to it, and the campaign reports the settings that pass at each end of each assumed range. Measure a mechanical adjustment at both ends: `python -m frc_design_kernel measure design.json --out records --extremes --min-gap N`, with `N` the largest stage allowance. The check records each adjustment, whether its ends were measured, and every pair that comes closer than the allowance only at an end.

### Work in order, and come back up in order

1. Arrange and measure: the layout check, with each interaction declared and screened.
2. Planar trials, for the interactions that are `planar is enough` or `configurable`.
3. 3D trials on the settled layout, for `needs 3D`.

Fix a finding from a later stage in the design source or the trial data, never in a generated scene. Sort a 3D finding before changing anything: the design is wrong, a mechanism setting is wrong, or the 3D model is wrong. Start at the earliest affected stage and name the check or trial to run. Two round trips between planar and 3D on one interaction is a check-in with the owner.

## Size the checks to the risk

Preliminary design is fast iteration. A revised layout should be checked and back in front of a reviewer in minutes, so decide how much checking a question deserves before running anything. A slow loop hides design problems behind queue time.

**Set a time budget first.** As a guideline, aim for a whole-cycle check of about ten minutes and a trial campaign of about ten minutes on the machine in use. Let the budget set the case and trial counts. When a run would pass it, cut the judgement file before starting. If the cut plan still passes it, check in with the user and agree a bounded budget. Report the budget and the actual time with the result.

**Check the whole cycle coarsely, then refine where the margin is thin.** Start with one case for each mission phase. When a recorded or planned path needs splitting, split it into as few cases as follow it within a stated tolerance, starting near 40 mm. The check sweeps each case continuously, so a coarse case still covers its whole move.

Treat any pair whose clearance is smaller than the tolerance as unresolved. Rerun only the phase that holds that pair at a finer tolerance. Leave phases with ample margin coarse and record the tolerance each phase was checked at as `pathToleranceMm`. Before refining below about 10 mm, [check in and agree a budget](#check-in-before-going-deeper).

**A squeezed soft piece is the usual reason to go finer, and it needs a budget like any other.** Where a soft game piece is squeezed against rollers or guides, path error is spent directly against the indentation allowance. Judge the depth with [`payloadCompression`](#judge-a-squeezed-game-piece) and list the squeeze as an interface with its allowance for detailed design. Refine that one phase below 10 mm only when the architecture depends on the squeeze, and only with an agreed budget that says how fine and for which phase. A wider stated squeeze allowance and a bench test of the squeeze are usually better than dozens of fine segments. However finely a phase is split, it stays [one animation](#animations-show-the-mission-the-check-list-shows-the-evidence): the segments are rows of the check results.

Fewer cases are not always faster. A coarse case sweeps a longer move and takes longer, so judge the judgement file by its total time.

**Read a failure before changing the design.** A failing pair after a coarse run is one of three things:

| Cause | How to tell | What to do |
| --- | --- | --- |
| Path approximation | The overlap is smaller than the path tolerance and shrinks when that phase is rerun at half the tolerance | Keep the finer tolerance for that phase |
| An undeclared joint or intended contact | The two solids are meant to touch, or are one part | [Declare the contact](#declare-an-intended-contact), or merge the solids |
| Real interference | The overlap is larger than the tolerance, or stays as the tolerance is refined | Move or reshape a part |

Find out which before moving a part. A sliver of a few cubic millimetres between coincident faces is contact, not a design finding.

**Size each trial to its question.** Rank the risks, write down the decision each trial could change, and stop when the decision is made. [Trials and replays](../skills/frc-preliminary-design/references/trials.md#size-a-trial-to-the-question)

**Keep presentation separate from physics.** After renaming or editing text, [rebuild the review](#rebuild-the-review-without-rerunning-the-cases) from its issued layout evidence. Run a fresh check when layout or motion changes. Status and page edits read the recorded evidence.

**Share the machine.** Pass `--workers` at half the cores when other work is running. Commit results as each step finishes so an interrupted campaign keeps what it found.

**Do not wait on a run.** Start a long check or campaign in the background and work on something that does not depend on it.

**Publish the increment.** An in-progress design goes to the project's site as soon as it passes its coarse check, with open risks listed. Later results revise that same version as its next draft.

## Judge readiness to be marked effective

The [exit criteria](design-phase-detail.md#exit-criteria-for-an-effective-preliminary-design) say what an effective preliminary design must show. The report judges them from the files in one design's folder:

```sh
node scripts/design.mjs effective-readiness PROJECT
```

`effective-readiness REPOSITORY --release cad/preliminary-design/releases/1.0` reads the release's judgement and issued layout verdict. Add `--design "NAME 1.0"` for a title or `--json` for the machine-readable report. The command reads existing evidence and exits 0 once the project folder is readable. Marking effective requires a separate full check on the committed design.

```text
Effective-readiness report for Turning carrier 1.0 (synthetic-package-1.0)
The stage gate marks a design effective only when every criterion is met.
[not met] 1. Whole mission cycle checked for clearance, mass and voltage
            - Narrative stage endgame has no case
[not met] 2. Every deciding interaction meets the bar its screen verdict sets, and backs every mission case
            - Interaction pickup (configurable): trial pickup is not covered: the outcome changes inside the assumed range of "materials.bumper.friction": it holds at 0.3 and changes at 0.2; no adjustment declared for this trial has a setting that passes at each end
            · pickup: configurable; trial pickup (planar): not covered; leans most on materials.bumper.friction
[not met] 3. Every open risk closed by a design change or carried as a bench test with numbers
            - Risk belt-slip has neither a closing design change (closedBy) nor a bench test with a measure, a pass value and a fail value
Bench tests to carry as verification items (results are not required to mark the design effective): none listed
Result: 1 of 3 criteria met.
```

Publishing a draft and being marked effective ask different things of the motion shown:

| To | The motion must be |
| --- | --- |
| Publish an in-progress draft | A `layout-checked` verdict in `records/layout-issue.json` (`reviewed`), plus any `missionCases` declared in `judgement.json` |
| Be marked effective | At least one `missionCase` in `judgement.json`, every mission case backed by a passing trial whose interaction meets its screen bar, whole cycle checked, and all risks closed or handed over as bench tests |

Declare what the report reads in `judgement.json`:

- **Cycle map.** Map every mission phase (`acquire`, `retain`, `transfer`, `deliver`, `reset`, `endgame`, `park`, `service`) in order as `[{phase, motions}]` or `{phase, notApplicable}`. Each motion must pass in a whole `layout-checked` verdict of this exact plan, with passing weight limits and passing electrical checks.

  The `service` phase needs a motion marked as `service` under `purposes`, `park` a motion marked `park`, and every other phase an `operating` motion. When a phase does not apply, give `{"phase": "...", "notApplicable": "reason"}`.
- **Interactions and mission cases.** Criterion 2 reads `verdict.interactions` and `verdict.missionCases`. Each interaction that decides the design meets its bar when:

  | Its verdict | It needs |
  | --- | --- |
  | `planar is enough` | A current trial record, planar or 3D, that is `passed` or `covered by adjustment` |
  | `needs 3D` | The same, from the 3D engine (`"engine": "mujoco"`) |
  | `configurable` | The same, and the trial names at least one declared adjustment |

  A mechanical adjustment the trial names must be measured at both ends with no pair closer than the allowance there. An interaction with `noTrial` is listed with its reason and backs no mission case. Every `missionCases` entry (`{name, trial, accomplishes, objective}`) must name a passing trial defined in `design.json` that backs no interaction failing its bar, and accomplish a `represented` narrative objective.
- **Risk register.** In `judgement.json`, list every open risk under `risks`, each with an `id` and the `risk`. Give `closedBy` for a design change (or trial/adjustment) that closes it, or `benchTest` with a `measure`, a `pass` value, a `fail` value and optionally a `unit` and a `tag` (`before-build` or `on-robot`). Detailed design [takes each one up as a record](design-publication.md#bench-tests-handed-over-from-preliminary-design). An empty list states that no risk remains, and a narrative objective still marked `open` keeps the criterion unmet.

The report reads the committed `judgement.json` and the issued `layout-verdict.json` (`layout-verdict@1`) without re-running measurements. The command that marks a release effective runs the stage gate (`stage-gate.mjs`) first, prints the readiness report, and keeps it in `gate.json`. Attach the report to the pull request that marks the release effective.
