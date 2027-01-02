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
export const FULL_ELEVATION_THRESHOLD_M = 1.05;

export const AXES = Object.freeze({
  clearance: Object.freeze(['low', 'tall']),
  aiming: Object.freeze(['non-turret-moving', 'turret-moving', 'stationary']),
  scoringFaces: Object.freeze(['single-face', 'multi-face']),
  packaging: Object.freeze(['standard', 'expandable', 'bumper-containment', 'between-modules']),
  endgame: Object.freeze(['climb', 'no-climb']),
});

const normSigToken = s => String(s ?? '').trim().toLowerCase().replace(/^piece\./, '').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');

function conceptHandlesBanking(rawDoc, compiledConcept, behaviorDoc = null) {
  if (rawDoc?.banking === true) return true;
  if (Array.isArray(rawDoc?.capabilities) && rawDoc.capabilities.some(x => /^(bank|ferry|pass)/i.test(String(x)))) return true;
  if (behaviorDoc && Array.isArray(behaviorDoc.behaviors)) {
    if (behaviorDoc.behaviors.some(b => b && (b.module === 'ferry_stock' || b.module === 'bank_stock'))) return true;
  }
  return false;
}

export function classifyConceptSignatureTraits(doc, {behaviorDoc = null} = {}) {
  const compiled = compileConceptBot(doc);
  const c = compiled.concept;
  const stowedH = c.body.stowedHeight;
  const maxH = c.body.maxHeight;
  const clearance = stowedH <= LOW_CLEARANCE_THRESHOLD_M + 1e-9 ? 'low' : 'tall';
  const hasHighPlace = c.outputs.some(o => o.kind === 'place' && Number(o.place?.releaseHeight?.max ?? 0) > FULL_ELEVATION_THRESHOLD_M);
  const hasRanged = c.outputs.some(o => o.kind === 'ranged');
  const elevation = (maxH > FULL_ELEVATION_THRESHOLD_M || hasHighPlace || hasRanged) ? 'full-elevation' : 'low-reach';
  const pieces = new Set();
  for (const inp of c.inputs ?? []) for (const p of inp.pieces ?? []) pieces.add(normSigToken(p));
  for (const out of c.outputs ?? []) for (const p of out.pieces ?? []) pieces.add(normSigToken(p));
  const endgame = c.endgame?.enabled ? 'climb' : 'no-climb';
  const banking = conceptHandlesBanking(doc, c, behaviorDoc);
  return {
    id: c.id,
    clearance,
    elevation,
    pieces: [...pieces].filter(Boolean).sort(),
    banking,
    endgame,
  };
}

function normalizeSignatureSpec(raw) {
  if (typeof raw === 'string') {
    const id = raw.trim();
    const toks = id.toLowerCase().split('+').map(t => t.trim()).filter(Boolean);
    const sig = {id};
    for (const t of toks) {
      if (t === 'low' || t === 'tall') sig.clearance = t;
      else if (t === 'low-reach' || t === 'full-elevation' || t === 'standard') sig.elevation = t;
      else if (t === 'bank' || t === 'score-plus-bank') sig.banking = true;
      else if (t === 'scoring-only' || t === 'no-bank') sig.banking = false;
      else if (t === 'no-climb') sig.endgame = 'no-climb';
      else if (t === 'climb' || /^l\d+$/.test(t)) sig.endgame = 'climb';
    }
    return sig;
  }
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id ?? raw.signatureId ?? '').trim();
  if (!id) return null;
  return {
    id,
    ...(raw.clearance ? {clearance: String(raw.clearance).toLowerCase()} : {}),
    ...(raw.elevation ? {elevation: String(raw.elevation).toLowerCase()} : {}),
    ...(Array.isArray(raw.pieces) ? {pieces: raw.pieces.map(normSigToken).filter(Boolean)} : {}),
    ...(typeof raw.banking === 'boolean' ? {banking: raw.banking} : {}),
    ...(raw.endgame ? {endgame: String(raw.endgame).toLowerCase()} : {}),
    ...(raw.climbTier ? {climbTier: String(raw.climbTier).toLowerCase()} : {}),
    ...(Number.isFinite(Number(raw.levelRank)) ? {levelRank: Number(raw.levelRank)} : {}),
  };
}

export function deriveParetoSignaturesFromNarratives(narDoc) {
  if (!narDoc || typeof narDoc !== 'object') return [];
  const explicit = narDoc.routineCombinationDiscovery?.paretoCapabilitySignatures;
  if (Array.isArray(explicit) && explicit.length) {
    return explicit.map(normalizeSignatureSpec).filter(Boolean);
  }
  const combos = Array.isArray(narDoc.routineCombinations) ? narDoc.routineCombinations : [];
  if (!combos.length) return [];
  const tagged = combos.filter(c => c?.paretoUndominated === true && c?.capabilitySignature);
  let chosen = tagged;
  if (!chosen.length) {
    const withSig = combos.filter(c => c?.capabilitySignature);
    if (!withSig.length) return [];
    const vec = c => [
      Number(c.totalSoloPts ?? c.soloScorePts ?? 0),
      Number(c.endgamePts ?? c.climbPts ?? 0),
      -Number(c.featureCount ?? 0),
      c.lowClearance ? 1 : 0,
    ];
    chosen = withSig.filter((c, i) => {
      const v = vec(c);
      return !withSig.some((o, j) => {
        if (i === j) return false;
        const ov = vec(o);
        return ov.every((val, k) => val >= v[k] - 1e-9) && ov.some((val, k) => val > v[k] + 1e-9);
      });
    });
  }
  const seen = new Set();
  const out = [];
  for (const c of chosen) {
    const sig = normalizeSignatureSpec(c.capabilitySignature);
    if (sig && !seen.has(sig.id)) {
      seen.add(sig.id);
      out.push(sig);
    }
  }
  return out;
}

export function conceptMatchesSignature(traits, sig) {
  if (!traits || !sig) return false;
  if (sig.clearance && sig.clearance !== 'any' && sig.clearance !== 'standard' && traits.clearance !== sig.clearance) {
    return false;
  }
  if (sig.elevation && sig.elevation !== 'any' && sig.elevation !== 'standard' && traits.elevation !== sig.elevation) {
    return false;
  }
  if (sig.endgame && sig.endgame !== 'any' && traits.endgame !== sig.endgame) {
    return false;
  }
  if (typeof sig.banking === 'boolean' && sig.banking && !traits.banking) {
    return false;
  }
  if (Array.isArray(sig.pieces) && sig.pieces.length > 0 && traits.pieces.length > 0) {
    for (const reqPiece of sig.pieces) {
      if (!traits.pieces.includes(reqPiece)) return false;
    }
  }
  return true;
}

export function evaluateCombinationCoverage(conceptEntries, requiredSignatures = []) {
  const req = (Array.isArray(requiredSignatures) ? requiredSignatures : []).map(normalizeSignatureSpec).filter(Boolean);
  const coveredSignatures = [];
  const uncoveredSignatures = [];
  for (const sig of req) {
    const matchedBy = [];
    for (const entry of conceptEntries) {
      if (conceptMatchesSignature(entry.traits, sig)) matchedBy.push(entry.id);
    }
    if (matchedBy.length) {
      coveredSignatures.push({id: sig.id, signature: sig, matchedBy});
    } else {
      uncoveredSignatures.push({id: sig.id, signature: sig});
    }
  }
  return {
    requiredSignatures: req,
    coveredSignatures,
    uncoveredSignatures,
    allCovered: uncoveredSignatures.length === 0,
  };
}

function classifyConcept(doc, fileName, {behaviorDoc = null} = {}) {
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
    traits: classifyConceptSignatureTraits(doc, {behaviorDoc}),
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
  narrativesFile = null,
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

  // Auto-discover motion-narratives.json to verify CP2 Pareto capability combination coverage.
  let combinationCoverage = null;
  const candidateNarrativesPaths = [
    narrativesFile ? path.resolve(narrativesFile) : null,
    dir ? path.resolve(dir, 'motion-narratives.json') : null,
    resolvedConceptsDir ? path.resolve(path.dirname(resolvedConceptsDir), 'motion-narratives.json') : null,
  ].filter(Boolean);
  const foundNarPath = candidateNarrativesPaths.find(p => existsSync(p)) ?? null;
  if (foundNarPath) {
    try {
      const narDoc = JSON.parse(readFileSync(foundNarPath, 'utf8').replace(/^\uFEFF/, ''));
      const reqSigs = deriveParetoSignaturesFromNarratives(narDoc);
      if (reqSigs.length) {
        combinationCoverage = evaluateCombinationCoverage(concepts, reqSigs);
        for (const uncov of combinationCoverage.uncoveredSignatures) {
          missingHighValue.push({
            id: `combo:${uncov.id}`,
            signatureId: uncov.id,
            source: 'cp2-pareto-combination',
            label: `CP2 Pareto combination: ${uncov.id}`,
            priority: 'high',
            rationale: `No feasible candidate in the CP3b pool covers Pareto-undominated CP2 capability signature "${uncov.id}".`,
          });
          recommendations.push(`Add a feasible candidate matching CP2 Pareto signature "${uncov.id}" or explicitly exclude it with a documented reason.`);
        }
      }
    } catch {
      combinationCoverage = null;
    }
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
    ...(combinationCoverage ? {combinationCoverage} : {}),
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
