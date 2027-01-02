---
name: frc-season
description: "Use when selecting or interpreting an FRC season, manual, update, Kit of Parts or software baseline."
---
# Season and authority review

Read [grounding policy](../../docs/grounding.md). Start with the [learning brief](../../docs/briefs.md): npm run brief -- --workflow season --season YEAR --as-of YYYY-MM-DD. The brief is optional scaffolding, not a source-reading substitute. No vault is required; local catalog use must be explicitly configured.

For a rules question, resolve the current prepared kernel and the project’s selected game. Read [native lookup and edition verification](references/season-documents.md).

## Establish context

- Requested season and event.
- Manual edition and update trail.
- Decision date and deadline timezone.

## Work through the evidence

1. Open official manual and updates; identify the rule or explicitly unresolved question.
2. Separate final rules, previews, announcements and planning pages.
3. Record conflicting deadline wording and transaction-specific evidence.

Inspect unmatchedQueries, omitted counts, source versions and review dates. Open relevant official/pinned sources before factual decisions. Keep source findings, recommendations and unknowns separate. Never infer compatibility from an empty season list or a matching keyword.

## Reviewable output

Deliver a dated decision table with claim, authority, applicability and unresolved items. For each material claim identify source URL/version, applicability and verification level. Record actual commands/results separately from proposed tests.

- Every legality claim has an official edition/rule citation.
- Unknown future timings or dimensions stay unknown.
- Team registration/payment status is not assumed.

No hardware operation or deployment is authorized by this skill. Do not infer physical safety, CAD validity or model effectiveness from static review or passing software fixtures. Source/file/dependency licenses must be checked before copying.

Use the [native game selection](../../docs/project-rules-model.md) before selecting components. Link each restriction to its governing edition, locator, applicability and open interpretation.

## Generate the Game Rules Browser

Build a searchable, model-native HTML reference (`docs/rules/index.html` + `docs/rules/rules-model.json`) directly from the selected season pack without embedding or redistributing PDFs:

```sh
npm run rules:showcase -- --season <ID> --out docs/rules
# or from kickoff/game-selection.json:
npm run rules:showcase -- --from-kickoff kickoff/game-selection.json --out docs/rules
```

The browser provides instant search (`/` shortcut, `?q=` URL sync), deep-link hashes (`#<rule-id>`), section tabs (`Overview & Clock`, `Scoring & RPs`, `Robot Limits`, `Match Rules & Fouls`, `Field & Pieces`, `Open Notes`), collapsible verbatim quote drawers, and outbound official PDF page links (`<url>#page=N`). Missing season packs auto-install once against a healthy prepared runtime. `npm run project:hub` adds the **Game Rules** tab to the persistent top phase switcher whenever `docs/rules/index.html` exists.

## Check simulation compatibility

Before starting CP1 rehearsal sweeps on a season pack or local snapshot, run the simulation compatibility gate (`scripts/season-compatibility.mjs`):

```sh
npm run season:compat -- --season <ID-or-file> [--field-dir DIR] [--no-smoke] [--json] [--strict] --out kickoff/season-compatibility.json
```

`kickoff:checkpoint catalog` runs this gate automatically and writes `kickoff/season-compatibility.json`, failing on hard incompatibility unless `--exploratory` or `--skip-compat-check` is passed.
