#!/usr/bin/env node
// CP3b Morphological Completeness Check (agent-frc/morphological-coverage@1).
// Evaluates candidate concepts under kickoff/concepts/*.json across five season-neutral
// morphological axes and reports populated cells, missing high-value combinations, and
// optional historical coverage checks (strictly --before YYYY).
import {existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {compileConceptBot} from './concept-bot.mjs';
import {lookup as lookupExamples} from './concept-examples.mjs';

export const MORPHOLOGICAL_COVERAGE_SCHEMA = 'agent-frc/morphological-coverage@1';
export const LOW_CLEARANCE_THRESHOLD_M = 0.66;

export const AXES = Object.freeze({
  clearance: Object.freeze(['low', 'tall']),
  aiming: Object.freeze(['non-turret-moving', 'turret-moving', 'stationary']),
  scoringFaces: Object.freeze(['single-face', 'multi-face']),
  packaging: Object.freeze(['standard', 'expandable', 'bumper-containment', 'between-modules']),
  endgame: Object.freeze(['climb', 'no-climb']),
});

function classifyConcept(doc, fileName) {
  const compiled = compileConceptBot(doc);
  const c = compiled.concept;
  const stowedH = c.body.stowedHeight;
  const clearance = stowedH <= LOW_CLEARANCE_THRESHOLD_M + 1e-9 ? 'low' : 'tall';

  const hasTurretMoving = c.outputs.some(
    o => o.kind === 'ranged' && o.ranged?.firesWhileMoving && o.ranged?.turret != null,
  );
  const hasNonTurretMoving = c.outputs.some(
    o => o.kind === 'ranged' && o.ranged?.firesWhileMoving && o.ranged?.turret == null,
  );
  const aiming = hasTurretMoving ? 'turret-moving' : hasNonTurretMoving ? 'non-turret-moving' : 'stationary';

  const hasPlace = c.outputs.some(o => o.kind === 'place');
  const hasRanged = c.outputs.some(o => o.kind === 'ranged');
  const hasMultiFace = c.outputs.some(o => (o.faces?.length ?? 1) > 1);
  const scoringFaces = hasMultiFace ? 'multi-face' : 'single-face';

  const packaging = [];
  if (c.body.bellyPackaging === 'between-modules') packaging.push('between-modules');
  if (c.storage.bumperContainment) packaging.push('bumper-containment');
  if (c.storage.expandedHeight !== undefined || c.storage.expandedReach !== undefined) packaging.push('expandable');
  if (!packaging.length) packaging.push('standard');

  const endgame = c.endgame?.enabled ? 'climb' : 'no-climb';

  return {
    id: c.id,
    file: fileName,
    stowedHeightM: Number(stowedH.toFixed(4)),
    clearance,
    aiming,
    scoringFaces,
    hasPlace,
    hasRanged,
    packaging,
    endgame,
    signature: `${clearance} + ${aiming} + ${scoringFaces} + ${packaging.join('/')} + ${endgame}`,
  };
}

function makeAxisSummary(records) {
  const counts = {
    clearance: Object.fromEntries(AXES.clearance.map(v => [v, 0])),
    aiming: Object.fromEntries(AXES.aiming.map(v => [v, 0])),
    scoringFaces: Object.fromEntries(AXES.scoringFaces.map(v => [v, 0])),
    packaging: Object.fromEntries(AXES.packaging.map(v => [v, 0])),
    endgame: Object.fromEntries(AXES.endgame.map(v => [v, 0])),
  };
  for (const r of records) {
    counts.clearance[r.clearance] += 1;
    counts.aiming[r.aiming] += 1;
    counts.scoringFaces[r.scoringFaces] += 1;
    for (const p of r.packaging) counts.packaging[p] += 1;
    counts.endgame[r.endgame] += 1;
  }
  return counts;
}

export function evaluateMorphologicalCoverage({
  conceptsDir,
  dir = null,
  before = null,
  provider = process.env.FRC_EXAMPLE_PROVIDER,
  exampleLookup = lookupExamples,
} = {}) {
  const resolvedConceptsDir = conceptsDir
    ? path.resolve(conceptsDir)
    : dir
      ? path.resolve(dir, 'concepts')
      : null;
  if (!resolvedConceptsDir || !existsSync(resolvedConceptsDir)) {
    throw Error(`Concepts directory not found: ${resolvedConceptsDir ?? '(none)'}`);
  }
  if (before !== null && (!Number.isInteger(before) || before < 1000 || before > 9999)) {
    throw Error(`--before must be a 4-digit integer year (got ${before}).`);
  }

  const files = readdirSync(resolvedConceptsDir)
    .filter(f => f.endsWith('.json'))
    .sort();
  if (!files.length) {
    throw Error(`No concept JSON files found in ${resolvedConceptsDir}.`);
  }

  const concepts = [];
  const invalidFiles = [];
  for (const f of files) {
    const full = path.join(resolvedConceptsDir, f);
    try {
      const doc = JSON.parse(readFileSync(full, 'utf8').replace(/^\uFEFF/, ''));
      if (doc?.schema !== 'frc-design-kernel/concept@1') continue;
      concepts.push(classifyConcept(doc, f));
    } catch (err) {
      invalidFiles.push({file: f, error: err.message});
    }
  }
  if (!concepts.length) {
    throw Error(`No valid frc-design-kernel/concept@1 files found in ${resolvedConceptsDir}.`);
  }

  const axisCounts = makeAxisSummary(concepts);
  const hasAnyPlace = concepts.some(c => c.hasPlace);
  const hasAnyRanged = concepts.some(c => c.hasRanged);
  const hasAnyClimb = concepts.some(c => c.endgame === 'climb');
  const hasMovingShot = axisCounts.aiming['non-turret-moving'] > 0 || axisCounts.aiming['turret-moving'] > 0;

  const populatedCells = concepts.map(c => ({
    id: c.id,
    file: c.file,
    clearance: c.clearance,
    aiming: c.aiming,
    scoringFaces: c.scoringFaces,
    packaging: c.packaging,
    endgame: c.endgame,
    stowedHeightM: c.stowedHeightM,
    signature: c.signature,
  }));

  const missingHighValue = [];
  const recommendations = [];
  const flagGap = (id, label, priority, rationale, recommendation) => {
    missingHighValue.push({id, label, priority, rationale});
    recommendations.push(recommendation);
  };

  const hasLow = axisCounts.clearance.low > 0;
  const hasTall = axisCounts.clearance.tall > 0;
  if (!hasLow) {
    flagGap(
      'low-clearance',
      `low clearance (<= ${LOW_CLEARANCE_THRESHOLD_M} m)`,
      'high',
      'No candidate fits under low overhead field structures without rerouting.',
      `Add a low-profile candidate (stowedHeight <= ${LOW_CLEARANCE_THRESHOLD_M} m) to test under-obstacle cycle routes.`,
    );
  }
  if (!hasTall) {
    flagGap(
      'tall-clearance',
      `tall clearance (> ${LOW_CLEARANCE_THRESHOLD_M} m)`,
      'medium',
      'No high-capacity or elevated candidate tests open-lane throughput against low-clearance compromises.',
      `Consider adding a taller candidate (stowedHeight > ${LOW_CLEARANCE_THRESHOLD_M} m) if open routes exist.`,
    );
  }

  if (hasAnyRanged && hasMovingShot) {
    if (axisCounts.aiming['non-turret-moving'] === 0) {
      flagGap(
        'non-turret-moving',
        'non-turret moving-shot',
        'high',
        'Only turreted moving-shot candidates are present; a lighter non-turret holonomic lead-aiming candidate may be undominated on cost/mass.',
        'Add a non-turret moving-shot candidate to test whether chassis yaw lead aiming replaces turret complexity.',
      );
    }
    if (axisCounts.aiming['turret-moving'] === 0) {
      flagGap(
        'turret-moving',
        'turret moving-shot',
        'medium',
        'No turreted moving-shot candidate tests continuous tracking under defense or rapid traversal.',
        'Consider adding a turreted moving-shot candidate to bound the accuracy/rate gain over chassis aiming.',
      );
    }
  }

  if (hasAnyPlace && axisCounts.scoringFaces['multi-face'] === 0) {
    flagGap(
      'multi-face-place',
      'multi-face placement output',
      'high',
      'Placement candidates only declare a single scoring face; a bi-directional (two-face) placer can cut turnaround time.',
      'Evaluate a multi-face placement output (`outputs[].faces: ["front", "back"]`) to measure turnaround savings.',
    );
  }

  if (axisCounts.packaging['between-modules'] === 0) {
    flagGap(
      'between-modules-packaging',
      'between-modules belly packaging',
      'medium',
      'No candidate lowers the central bay between swerve modules to gain low-CG volume under low ceilings.',
      'Evaluate `body.bellyPackaging: "between-modules"` on a swerve candidate (>= 0.50 m frame) if interior volume is tight.',
    );
  }
  if (axisCounts.packaging['bumper-containment'] === 0) {
    flagGap(
      'bumper-containment-packaging',
      'bumper-containment upper tray',
      'medium',
      'No candidate uses a two-tier hopper extending over the bumper band above the bumper plane.',
      'Evaluate `storage.bumperContainment: true` if bulk storage volume inside the frame well is binding.',
    );
  }

  if (hasAnyClimb && !concepts.some(c => c.clearance === 'low' && c.aiming === 'non-turret-moving' && c.endgame === 'climb')) {
    flagGap(
      'low+non-turret-moving+climb',
      'low + non-turret-moving + climb',
      hasAnyRanged ? 'high' : 'low',
      'Missing compact all-rounder combining low clearance, simple non-turret moving shot, and endgame climb.',
      'Test a `low + non-turret-moving + climb` concept to check whether a simpler low-profile build is Pareto-competitive.',
    );
  }

  let historicalCheck = null;
  if (before !== null) {
    if (provider) {
      try {
        const res = exampleLookup({
          before,
          job: 'deliver',
          task: 'score',
          piece: 'game-piece',
          constraint: 'packaging',
        }, provider);
        historicalCheck = {
          before,
          status: res.status,
          exampleCount: Array.isArray(res.examples) ? res.examples.length : 0,
          reason: res.reason ?? null,
        };
      } catch (err) {
        historicalCheck = {before, status: 'gap', exampleCount: 0, reason: err.message};
      }
    } else {
      historicalCheck = {before, status: 'gap', exampleCount: 0, reason: 'No FRC_EXAMPLE_PROVIDER configured'};
    }
  }

  const highPriorityGaps = missingHighValue.filter(g => g.priority === 'high').length;
  return {
    schema: MORPHOLOGICAL_COVERAGE_SCHEMA,
    conceptsDir: path.basename(resolvedConceptsDir),
    conceptCount: concepts.length,
    axes: {
      clearance: axisCounts.clearance,
      aiming: axisCounts.aiming,
      scoringFaces: axisCounts.scoringFaces,
      packaging: axisCounts.packaging,
      endgame: axisCounts.endgame,
    },
    populatedCells,
    missingHighValue,
    recommendations,
    complete: highPriorityGaps === 0,
    ...(historicalCheck ? {historicalCheck} : {}),
    ...(invalidFiles.length ? {invalidFiles} : {}),
  };
}

const USAGE = `Usage: node "${fileURLToPath(import.meta.url)}" --dir KICKOFF_DIR [--before YYYY] [--out kickoff/morphological-coverage.json]`;

export function main(args = process.argv.slice(2), {cwd = process.cwd(), log = console.log, error = console.error} = {}) {
  if (args.includes('--help') || args.includes('-h')) {
    log(USAGE);
    return 0;
  }
  let dir = null;
  let before = null;
  let out = null;
  try {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      const next = () => {
        const v = args[++i];
        if (v === undefined || v.startsWith('--')) throw Error(USAGE);
        return v;
      };
      if (arg === '--dir' && dir === null) dir = next();
      else if (arg === '--before' && before === null) before = Number(next());
      else if (arg === '--out' && out === null) out = next();
      else throw Error(USAGE);
    }
    if (!dir) throw Error(USAGE);
    const kickoffAbs = path.resolve(cwd, dir);
    const report = evaluateMorphologicalCoverage({dir: kickoffAbs, before});
    const outPath = out ? path.resolve(cwd, out) : path.join(kickoffAbs, 'morphological-coverage.json');
    mkdirSync(path.dirname(outPath), {recursive: true});
    writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    log(`Morphological coverage (${report.conceptCount} concepts, ${report.missingHighValue.length} gap(s)): ${outPath}`);
    return 0;
  } catch (err) {
    error('concept-coverage: ' + err.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
