/**
 * @lane merge
 * @subject scripts/concept-bot.mjs
 * @subject scripts/concept-limit-screen.mjs
 * @subject scripts/concept-tournament.mjs
 * @subject scripts/concept-select.mjs
 * @subject scripts/concept-results-page.mjs
 * @subject scripts/concept-showcase.mjs
 * @subject scripts/concept-coverage.mjs
 * @subject scripts/kickoff-blind-seal.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {compileConceptBot, validateConceptBot} from '../scripts/concept-bot.mjs';
import {screenCapacityLimits} from '../scripts/concept-limit-screen.mjs';
import {analyzeTournament, costSignals} from '../scripts/concept-tournament.mjs';
import {computeCoLeaders, conceptSelection} from '../scripts/concept-select.mjs';
import {resultsPage} from '../scripts/concept-results-page.mjs';
import {renderConceptShowcaseHtml} from '../scripts/concept-showcase.mjs';
import {loadKickoffCheckpoints, renderCp3Section} from '../scripts/kickoff-storyboard.mjs';
import {evaluateMorphologicalCoverage, MORPHOLOGICAL_COVERAGE_SCHEMA} from '../scripts/concept-coverage.mjs';
import {
  auditTranscriptIsolation,
  BLIND_SEAL_SCHEMA,
  CUTOFF_MODE,
  main as blindSealMain,
  sealKickoff,
  verifyKickoffSeal,
} from '../scripts/kickoff-blind-seal.mjs';

const loadExample = name =>
  JSON.parse(readFileSync(new URL(`../examples/concept-bots/${name}.json`, import.meta.url), 'utf8'));
const clone = (doc, fn) => {
  const copy = structuredClone(doc);
  fn(copy);
  return copy;
};

const syntheticMetrics = {
  tile: {
    solidVolumeM3: 0.002,
    theoreticalPackingFraction: 0.74,
    narrowMm: 50,
  },
};

test('concept-bot: outputs[].faces, body.bellyPackaging, and storage.bumperContainment validate, compile, and reject bad inputs', () => {
  const placer = loadExample('front-intake-placer');
  const dual = clone(placer, d => {
    delete d.outputs[0].face;
    d.outputs[0].faces = ['front', 'back'];
    d.body.bellyPackaging = 'between-modules';
    d.storage.bumperContainment = true;
  });
  assert.equal(validateConceptBot(dual), dual);
  const compiled = compileConceptBot(dual);
  assert.equal(compiled.concept.outputs[0].face, 'front');
  assert.deepEqual(compiled.concept.outputs[0].faces, ['front', 'back']);
  assert.equal(compiled.concept.body.bellyPackaging, 'between-modules');
  assert.equal(compiled.concept.storage.bumperContainment, true);

  // Matching explicit face + faces is allowed.
  const matching = clone(dual, d => {
    d.outputs[0].face = 'front';
  });
  assert.equal(compileConceptBot(matching).concept.outputs[0].face, 'front');

  // Failing controls:
  // 1. Mismatched face vs faces[0]
  assert.throws(
    () => validateConceptBot(clone(dual, d => { d.outputs[0].face = 'left'; })),
    /outputs\[0\]\.face: must match faces\[0\]/,
  );
  // 2. Duplicate faces
  assert.throws(
    () => validateConceptBot(clone(dual, d => { d.outputs[0].faces = ['front', 'front']; })),
    /distinct/,
  );
  // 3. Too many faces (>2)
  assert.throws(
    () => validateConceptBot(clone(dual, d => { d.outputs[0].faces = ['front', 'back', 'left']; })),
    /1 or 2 distinct/,
  );
  // 4. Neither face nor faces
  assert.throws(
    () => validateConceptBot(clone(placer, d => { delete d.outputs[0].face; })),
    /outputs\[0\]\.face: supply face or faces/,
  );
  // 5. between-modules requires swerve
  assert.throws(
    () => validateConceptBot(clone(dual, d => { d.drive.type = 'differential'; })),
    /between-modules.*swerve/,
  );
  // 6. between-modules requires frameLength >= 0.50 m and frameWidth >= 0.50 m
  assert.throws(
    () => validateConceptBot(clone(dual, d => { d.body.frameLength = {value: 0.45, unit: 'm', label: 'assumed', basis: 'Too short.'}; })),
    /frameLength >= 0\.50 m/,
  );
  assert.throws(
    () => validateConceptBot(clone(dual, d => { d.body.frameWidth = {value: 0.40, unit: 'm', label: 'assumed', basis: 'Too narrow.'}; })),
    /frameWidth >= 0\.50 m/,
  );
  // 7. Invalid bellyPackaging enum
  assert.throws(
    () => validateConceptBot(clone(placer, d => { d.body.bellyPackaging = 'under-floor'; })),
    /body\.bellyPackaging/,
  );
  // 8. Non-boolean bumperContainment
  assert.throws(
    () => validateConceptBot(clone(placer, d => { d.storage.bumperContainment = 'yes'; })),
    /storage\.bumperContainment/,
  );
});

test('concept-limit-screen: between-modules deducts 4 corner modules and bumperContainment adds rear-chamfer-aware upper tray', () => {
  const base = clone(loadExample('turret-shooter'), d => {
    delete d.body.frameProfile;
    d.body.frameLength = {value: 0.70, unit: 'm', label: 'assumed', basis: 'Box frame.'};
    d.body.frameWidth = {value: 0.70, unit: 'm', label: 'assumed', basis: 'Box frame.'};
    d.body.bumper = {value: 0.08, unit: 'm', label: 'assumed', basis: 'Standard bumper.'};
    d.body.stowedHeight = {value: 0.60, unit: 'm', label: 'assumed', basis: 'Stowed height.'};
    d.body.maxHeight = {value: 0.80, unit: 'm', label: 'assumed', basis: 'Max height.'};
    d.body.groundClearance = {value: 0.05, unit: 'm', label: 'assumed', basis: 'Ground clearance.'};
    d.storage.capacity = {tile: {value: 5, unit: 'pieces', label: 'assumed', basis: 'Claimed.'}};
  });

  const std = screenCapacityLimits(base, syntheticMetrics)[0];
  const between = screenCapacityLimits(clone(base, d => { d.body.bellyPackaging = 'between-modules'; }), syntheticMetrics)[0];
  const trayBox = screenCapacityLimits(clone(base, d => { d.storage.bumperContainment = true; }), syntheticMetrics)[0];
  const trayChamfer = screenCapacityLimits(clone(base, d => {
    d.storage.bumperContainment = true;
    d.body.frameProfile = {kind: 'rear-chamfer', shortSideFractions: [0.15, 0.15]};
  }), syntheticMetrics)[0];

  // Failing control check: between-modules MUST reduce volume by 4 * 0.145^2 * 0.115 m^3 (~0.0096715 m^3).
  const expectedKeepout = 4 * 0.145 * 0.145 * 0.115;
  assert.ok(between.envelopeVolumeM3 < std.envelopeVolumeM3);
  assert.ok(Math.abs((std.envelopeVolumeM3 - between.envelopeVolumeM3) - expectedKeepout) < 1e-4);
  assert.equal(between.bellyPackaging, 'between-modules');

  // bumperContainment adds upper tray volume above bumper_top + 0.004 m; rear-chamfer yields strictly less than box.
  assert.ok(trayBox.upperTrayVolumeM3 > 0);
  assert.ok(trayBox.envelopeVolumeM3 > std.envelopeVolumeM3);
  assert.ok(trayChamfer.envelopeVolumeM3 < trayBox.envelopeVolumeM3);
  assert.equal(trayBox.bumperContainment, true);
  assert.equal(std.bumperContainment, false);
});

test('concept-tournament costSignals: multiFaceOutput is true only for multi-face outputs while outputPorts stays length', () => {
  const placer = loadExample('front-intake-placer');
  const singleSig = costSignals(placer);
  assert.equal(singleSig.multiFaceOutput, false);
  assert.equal(singleSig.outputPorts, 1);

  const dual = clone(placer, d => {
    delete d.outputs[0].face;
    d.outputs[0].faces = ['front', 'back'];
  });
  const dualSig = costSignals(dual);
  assert.equal(dualSig.multiFaceOutput, true);
  assert.equal(dualSig.outputPorts, 1);
});

test('concept-select + UI: pareto-co-leaders sets statisticalStatus, preserves co-leader premises, and renders tie banner', () => {
  const turret = loadExample('turret-shooter');
  const placer = loadExample('front-intake-placer');
  const clear = {basis: {reading: null}, reply: {readings: [{reading: null, findings: []}]}, coverage: [{reading: null, findings: []}]};
  const tiedResults = {
    schema: 'agent-frc/concept-results@1',
    status: 'complete',
    native: {rules: {kernelRevision: 'a'.repeat(40), season: null}, mode: 'kinematic', seeds: [1, 2], openAxes: []},
    study: {file: 'study.json', sha256: '0'.repeat(64)},
    side: 'blue',
    contexts: [{id: 'open', basis: 'Open lane.'}],
    leader: 'turret',
    leaderDecidedBy: 'meanMargin',
    leaderSeparatedFromRunnerUp: false,
    officialLimits: {turret: clear, placer: clear},
    ranking: [
      {
        rank: 1, id: 'turret', concept: 'turret-shooter', meanMargin: 12.0, worstMargin: 9.0, maximumRegret: 0,
        meanRp: 2.5, pairedSE: 2.0, marginCI95: [7.5, 16.5], pareto: true, featureCount: 5,
        costSignals: {turret: true, massLbMax: 110},
        massLb: {min: 95, max: 110, label: 'assumed', basis: 'Budget.'},
      },
      {
        rank: 2, id: 'placer', concept: 'front-intake-placer', meanMargin: 11.2, worstMargin: 9.5, maximumRegret: 0.8,
        meanRp: 2.4, pairedSE: 2.0, marginCI95: [6.7, 15.7], pareto: true, featureCount: 2,
        costSignals: {turret: false, massLbMax: 95},
        massLb: {min: 80, max: 95, label: 'assumed', basis: 'Budget.'},
      },
    ],
    fragility: {fragile: false, flips: []},
    competitiveRanges: [
      {
        role: 'placer', pointer: '/drive/topSpeed/value', label: 'assumed', base: 150,
        runnerUp: 'turret', runnerUpMeanMargin: 12.0, competitiveAtBase: false,
        range: null, breakEven: {low: null, high: null}, overtakes: {low: null, high: 200},
        margins: [{value: 150, meanMargin: 11.2, worstMargin: 9.5, competitive: false}],
      },
    ],
  };

  // Co-leaders detected cleanly.
  const coLeaders = computeCoLeaders(tiedResults);
  assert.deepEqual(coLeaders.map(c => c.id), ['turret', 'placer']);

  // Selecting tied runner-up co-leader writes full capability premise anchored at base.
  const tieSel = conceptSelection({
    results: tiedResults,
    resultsRef: {file: 'runs/results.json', sha256: '1'.repeat(64)},
    conceptRef: {id: 'front-intake-placer', file: 'concepts/placer.json', sha256: '2'.repeat(64)},
    document: placer,
    study: {id: 'tie-study'},
    studyFile: 'study.json',
    candidate: 'placer',
    basis: 'Simpler buildable co-leader.',
    selectionFile: 'sel/concept-selection.json',
  });
  assert.equal(tieSel.selection.statisticalStatus, 'pareto-co-leaders');
  assert.deepEqual(tieSel.selection.coLeaders.map(c => c.id), ['turret', 'placer']);
  assert.equal(tieSel.selection.ratePremises, 'written');
  const tieSpeedPremise = tieSel.premises.find(p => p.pointer === '/drive/topSpeed/value');
  assert.ok(tieSpeedPremise);
  assert.equal(tieSpeedPremise.coLeaderTie, true);

  // Failing control: separated leader sets separated-leader and does NOT emit rate premises for behind candidate.
  const separatedResults = {...tiedResults, leaderSeparatedFromRunnerUp: true};
  assert.deepEqual(computeCoLeaders(separatedResults), []);
  const sepSel = conceptSelection({
    results: separatedResults,
    resultsRef: {file: 'runs/results.json', sha256: '1'.repeat(64)},
    conceptRef: {id: 'front-intake-placer', file: 'concepts/placer.json', sha256: '2'.repeat(64)},
    document: placer,
    study: {id: 'sep-study'},
    studyFile: 'study.json',
    candidate: 'placer',
    basis: 'Deliberately picking trailing candidate.',
    selectionFile: 'sel/concept-selection.json',
  });
  assert.equal(sepSel.selection.statisticalStatus, 'separated-leader');
  assert.deepEqual(sepSel.selection.coLeaders, []);
  assert.equal(sepSel.selection.ratePremises, 'none — not competitive at base');
  assert.equal(sepSel.premises.find(p => p.pointer === '/drive/topSpeed/value'), undefined);

  // Results page & showcase banners render UNDECIDED — PARETO CO-LEADERS only when leaderSeparatedFromRunnerUp === false.
  const tiedPageHtml = resultsPage(tiedResults);
  assert.match(tiedPageHtml, /UNDECIDED — PARETO CO-LEADERS/);
  assert.match(tiedPageHtml, /Mean RP/);
  assert.match(tiedPageHtml, /Features/);
  assert.match(tiedPageHtml, /Turret/);
  assert.match(tiedPageHtml, /Mass max \(lb\)/);
  assert.doesNotMatch(resultsPage(separatedResults), /UNDECIDED — PARETO CO-LEADERS/);

  const tiedShowcase = renderConceptShowcaseHtml({
    coLeaderStudies: [{title: 'Tie Study', leader: 'turret', coLeaders}],
    candidates: tiedResults.ranking,
  });
  assert.match(tiedShowcase, /UNDECIDED — PARETO CO-LEADERS/);
  const sepShowcase = renderConceptShowcaseHtml({
    coLeaderStudies: [],
    candidates: separatedResults.ranking,
  });
  assert.doesNotMatch(sepShowcase, /UNDECIDED — PARETO CO-LEADERS/);
});

test('computeCoLeaders: paired-t inclusion ignores pareto flag and excludes untied lightweight candidate even with overlapping marginal CIs', () => {
  const results = {
    leaderSeparatedFromRunnerUp: false,
    ranking: [
      {
        rank: 1, id: 'alpha', concept: 'bot-alpha', meanMargin: 19.45, worstMargin: 10,
        pairedSE: 2.5, marginCI95: [13.9, 25.0], pareto: true, featureCount: 5,
        pairedGapFromLeader: 0, pairedGapSE: 0, statisticallyTiedWithLeader: true,
        costSignals: {turret: true, massLbMax: 118},
      },
      {
        rank: 2, id: 'beta', concept: 'bot-beta', meanMargin: 18.85, worstMargin: 9,
        pairedSE: 2.5, marginCI95: [13.3, 24.4], pareto: false, featureCount: 6,
        pairedGapFromLeader: 0.6, pairedGapSE: 1.1, statisticallyTiedWithLeader: true,
        costSignals: {turret: true, massLbMax: 122},
      },
      {
        rank: 3, id: 'gamma', concept: 'bot-gamma', meanMargin: 17.95, worstMargin: 8,
        pairedSE: 2.5, marginCI95: [12.4, 23.5], pareto: false, featureCount: 7,
        pairedGapFromLeader: 1.5, pairedGapSE: 1.2, statisticallyTiedWithLeader: true,
        costSignals: {turret: false, massLbMax: 125},
      },
      {
        // Failing control: lightweight pareto:true candidate losing by -9.75 pts with overlapping marginal CI [5.0, 14.4].
        rank: 4, id: 'lightweight-loser', concept: 'bot-light', meanMargin: 9.7, worstMargin: 2,
        pairedSE: 2.1, marginCI95: [5.0, 14.4], pareto: true, featureCount: 2,
        pairedGapFromLeader: 9.75, pairedGapSE: 1.3, statisticallyTiedWithLeader: false,
        costSignals: {turret: false, massLbMax: 85},
      },
    ],
  };

  const coLeaders = computeCoLeaders(results);
  assert.deepEqual(coLeaders.map(c => c.id), ['alpha', 'beta', 'gamma']);
  assert.equal(coLeaders[0].pairedGapFromLeader, 0);
  assert.equal(coLeaders[0].pairedGapSE, 0);
  assert.equal(coLeaders[1].pareto, false);
  assert.equal(coLeaders[1].pairedGapFromLeader, 0.6);
  assert.equal(coLeaders[1].pairedGapSE, 1.1);
  assert.equal(coLeaders[2].pareto, false);
  assert.equal(coLeaders[2].pairedGapFromLeader, 1.5);
  assert.equal(coLeaders[2].pairedGapSE, 1.2);
  assert.equal(coLeaders.some(c => c.id === 'lightweight-loser'), false);

  // Failing control (legacy fallback when statisticallyTiedWithLeader is undefined):
  // Overlapping marginal CIs ([13.9, 25.0] vs [5.0, 14.4]) MUST NOT admit lightweight-loser when gap > 1.96 * max(topSE, rSE).
  const legacyResults = {
    leaderSeparatedFromRunnerUp: false,
    ranking: [
      {
        rank: 1, id: 'alpha', meanMargin: 19.45, worstMargin: 10,
        pairedSE: 2.5, marginCI95: [13.9, 25.0], pareto: true, featureCount: 5,
        costSignals: {turret: true, massLbMax: 118},
      },
      {
        rank: 2, id: 'beta', meanMargin: 16.5, worstMargin: 9,
        pairedSE: 2.5, marginCI95: [11.0, 22.0], pareto: false, featureCount: 6,
        costSignals: {turret: false, massLbMax: 122},
      },
      {
        rank: 3, id: 'lightweight-loser', meanMargin: 9.7, worstMargin: 2,
        pairedSE: 2.1, marginCI95: [5.0, 14.4], pareto: true, featureCount: 2,
        costSignals: {turret: false, massLbMax: 85},
      },
    ],
  };
  const legacyCoLeaders = computeCoLeaders(legacyResults);
  assert.deepEqual(legacyCoLeaders.map(c => c.id), ['alpha', 'beta']);
  assert.equal(legacyCoLeaders.some(c => c.id === 'lightweight-loser'), false);
  assert.equal('pairedGapFromLeader' in legacyCoLeaders[0], false);
  assert.equal('pairedGapSE' in legacyCoLeaders[0], false);
});

test('analyzeTournament: emits pairedGapFromLeader, pairedGapSE, and statisticallyTiedWithLeader and flips leaderSeparatedFromRunnerUp accurately', () => {
  const makeTrials = scores => scores.map((s, i) => ({seed: i + 1, score: {blue: s, red: 0}}));
  const ctx = [{id: 'open'}];
  const baseRoles = [{id: 'leader'}, {id: 'close-dom'}, {id: 'far-light'}];
  const signals = {
    leader: {inputPorts: 1, outputPorts: 1, turret: true, adjustableElevation: false, firesWhileMoving: false, massLbMax: 110},
    'close-dom': {inputPorts: 2, outputPorts: 2, turret: true, adjustableElevation: false, firesWhileMoving: false, massLbMax: 120},
    'far-light': {inputPorts: 1, outputPorts: 1, turret: false, adjustableElevation: false, firesWhileMoving: false, massLbMax: 85},
  };

  // Tied case: leader and dominated close-dom differ by small noisy paired delta (mean +0.5),
  // while lightweight far-light trails consistently by -10 pts with overlapping marginal CIs.
  const tiedCells = [
    {role: 'leader', context: 'open', margin: 20, trials: makeTrials([12, 16, 20, 24, 28, 20])},
    {role: 'close-dom', context: 'open', margin: 19.5, trials: makeTrials([13, 14, 21, 22, 29, 18])},
    {role: 'far-light', context: 'open', margin: 10, trials: makeTrials([2, 6, 10, 14, 18, 10])},
  ];
  const tiedRes = analyzeTournament({baseRoles, contexts: ctx, cells: tiedCells, signals});
  assert.equal(tiedRes.leaderSeparatedFromRunnerUp, false);
  assert.equal(tiedRes.ranking[0].pairedGapFromLeader, 0);
  assert.equal(tiedRes.ranking[0].pairedGapSE, 0);
  assert.equal(tiedRes.ranking[0].statisticallyTiedWithLeader, true);
  assert.equal(tiedRes.ranking[1].id, 'close-dom');
  assert.equal(tiedRes.ranking[1].pareto, false);
  assert.equal(tiedRes.ranking[1].pairedGapFromLeader, 0.5);
  assert.ok(tiedRes.ranking[1].pairedGapSE > 0);
  assert.equal(tiedRes.ranking[1].statisticallyTiedWithLeader, true);
  assert.equal(tiedRes.ranking[2].id, 'far-light');
  assert.equal(tiedRes.ranking[2].pareto, true);
  assert.equal(tiedRes.ranking[2].pairedGapFromLeader, 10);
  assert.equal(tiedRes.ranking[2].pairedGapSE, 0);
  assert.equal(tiedRes.ranking[2].statisticallyTiedWithLeader, false);
  assert.deepEqual(computeCoLeaders(tiedRes).map(c => c.id), ['leader', 'close-dom']);

  // Failing control (separated case): every challenger trails consistently beyond paired t95 * SE.
  const sepCells = [
    {role: 'leader', context: 'open', margin: 20, trials: makeTrials([12, 16, 20, 24, 28, 20])},
    {role: 'close-dom', context: 'open', margin: 15, trials: makeTrials([7, 11, 15, 19, 23, 15])},
    {role: 'far-light', context: 'open', margin: 10, trials: makeTrials([2, 6, 10, 14, 18, 10])},
  ];
  const sepRes = analyzeTournament({baseRoles, contexts: ctx, cells: sepCells, signals});
  assert.equal(sepRes.leaderSeparatedFromRunnerUp, true);
  assert.equal(sepRes.ranking[1].statisticallyTiedWithLeader, false);
  assert.equal(sepRes.ranking[2].statisticallyTiedWithLeader, false);
  assert.deepEqual(computeCoLeaders(sepRes), []);
});

test('concept-coverage: evaluates 5 axes, flags missing high-value cells, and renders CP3 coverage table', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'optb-cov-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const conceptsDir = path.join(dir, 'concepts');
  mkdirSync(conceptsDir, {recursive: true});

  const tallTurret = clone(loadExample('turret-shooter'), d => {
    d.id = 'tall-turret';
    d.body.stowedHeight = {value: 0.72, unit: 'm', label: 'assumed', basis: 'Tall chassis.'};
    d.body.maxHeight = {value: 0.90, unit: 'm', label: 'assumed', basis: 'Max.'};
    d.endgame = {climbTime: {value: 3.0, unit: 's', label: 'assumed', basis: 'Hoist.'}};
  });
  const singlePlacer = clone(loadExample('front-intake-placer'), d => {
    d.id = 'single-placer';
    d.body.stowedHeight = {value: 0.70, unit: 'm', label: 'assumed', basis: 'Tall placer.'};
    d.body.maxHeight = {value: 0.90, unit: 'm', label: 'assumed', basis: 'Max.'};
  });
  writeFileSync(path.join(conceptsDir, 'tall-turret.json'), JSON.stringify(tallTurret));
  writeFileSync(path.join(conceptsDir, 'single-placer.json'), JSON.stringify(singlePlacer));

  const report = evaluateMorphologicalCoverage({dir, before: 2025, provider: null});
  assert.equal(report.schema, MORPHOLOGICAL_COVERAGE_SCHEMA);
  assert.equal(report.conceptCount, 2);
  assert.equal(report.complete, false);
  assert.equal(report.historicalCheck.before, 2025);
  const gapIds = report.missingHighValue.map(g => g.id);
  assert.ok(gapIds.includes('low-clearance'));
  assert.ok(gapIds.includes('non-turret-moving'));
  assert.ok(gapIds.includes('multi-face-place'));
  assert.ok(gapIds.includes('low+non-turret-moving+climb'));

  // Adding a low + non-turret-moving + climb + multi-face + between-modules + bumper-containment concept fills all high gaps!
  const allRounder = clone(loadExample('fixed-shooter'), d => {
    d.id = 'low-all-rounder';
    d.body.stowedHeight = {value: 0.60, unit: 'm', label: 'assumed', basis: 'Low profile.'};
    d.body.maxHeight = {value: 0.80, unit: 'm', label: 'assumed', basis: 'Max.'};
    d.body.frameLength = {value: 0.70, unit: 'm', label: 'assumed', basis: 'Swerve.'};
    d.body.frameWidth = {value: 0.70, unit: 'm', label: 'assumed', basis: 'Swerve.'};
    d.body.bellyPackaging = 'between-modules';
    d.storage.bumperContainment = true;
    d.outputs[0].requiresStop = false;
    delete d.outputs[0].face;
    d.outputs[0].faces = ['front', 'back'];
    d.outputs[0].ranged.firesWhileMoving = {
      maxRobotSpeed: {value: 2.0, unit: 'm/s', label: 'assumed', basis: 'Moving shot.'},
      successFraction: {value: 0.7, unit: '1', label: 'assumed', basis: 'Accuracy.'},
    };
    d.endgame = {climbTime: {value: 2.5, unit: 's', label: 'assumed', basis: 'Climb.'}};
  });
  writeFileSync(path.join(conceptsDir, 'low-all-rounder.json'), JSON.stringify(allRounder));
  const fullReport = evaluateMorphologicalCoverage({dir});
  assert.equal(fullReport.complete, true);
  assert.equal(fullReport.missingHighValue.length, 0);

  // Showcase CP3 panel renders the coverage table when morphological-coverage.json exists.
  writeFileSync(path.join(dir, 'morphological-coverage.json'), JSON.stringify(report));
  const state = loadKickoffCheckpoints({kickoffDir: dir});
  const cp3Html = renderCp3Section(state);
  assert.match(cp3Html, /id="cp3b-coverage"/);
  assert.match(cp3Html, /Morphological Coverage \(2 concepts\)/);
  assert.match(cp3Html, /low-clearance|low clearance/);

  // Failing control: invalid --before year rejected.
  assert.throws(() => evaluateMorphologicalCoverage({dir, before: 99}), /--before/);
});

test('kickoff-blind-seal: unified exclusive --before <= season, transcript isolation audits, and failing controls', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'optb-seal-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  mkdirSync(path.join(dir, 'concepts'), {recursive: true});
  mkdirSync(path.join(dir, 'handoffs'), {recursive: true});
  writeFileSync(path.join(dir, 'concept-selection.json'), JSON.stringify({selected: 'bot-a'}));
  writeFileSync(path.join(dir, 'study.json'), JSON.stringify({id: 'study-1'}));
  writeFileSync(path.join(dir, 'ranking.json'), JSON.stringify({leader: 'bot-a'}));
  writeFileSync(path.join(dir, 'morphological-coverage.json'), JSON.stringify({schema: MORPHOLOGICAL_COVERAGE_SCHEMA}));
  writeFileSync(path.join(dir, 'concepts', 'bot-a.json'), JSON.stringify({id: 'bot-a'}));
  writeFileSync(path.join(dir, 'handoffs', 'bot-a.concept-handoff.json'), JSON.stringify({candidateId: 'bot-a'}));

  // Failing controls: before > season MUST be refused (unified exclusive --before < YYYY allows before == season).
  assert.throws(() => sealKickoff({dir, season: 2025, before: 2026}), /must be <= season/);
  assert.equal(blindSealMain(['seal', '--dir', dir, '--season', '2025', '--before', '2026'], {error: () => {}}), 2);

  // Without --transcript: isolation records verified=false, and --require-isolation refuses.
  const {outPath, seal} = sealKickoff({dir, season: 2025, before: 2025});
  assert.equal(seal.schema, BLIND_SEAL_SCHEMA);
  assert.equal(seal.season, 2025);
  assert.equal(seal.compendiumCutoffBefore, 2025);
  assert.equal(seal.cutoffMode, CUTOFF_MODE);
  assert.deepEqual(seal.isolation, {verified: false, reason: 'no-transcript-supplied'});
  assert.equal(Object.keys(seal.files).length, 6);
  assert.equal(verifyKickoffSeal({dir, file: outPath}).ok, true);
  assert.equal(blindSealMain(['verify', '--dir', dir, '--file', outPath], {log: () => {}, error: () => {}}), 0);
  assert.equal(
    blindSealMain(['verify', '--dir', dir, '--file', outPath, '--require-isolation'], {log: () => {}, error: () => {}}),
    1,
  );
  assert.equal(
    blindSealMain(['seal', '--dir', dir, '--season', '2025', '--before', '2025', '--require-isolation'], {log: () => {}, error: () => {}}),
    1,
  );

  // Clean transcript covering Antigravity, Claude Code, and Codex benign events.
  const cleanLog = path.join(dir, 'clean.jsonl');
  writeFileSync(
    cleanLog,
    [
      JSON.stringify({tool_calls: [{name: 'default_api:read_file', args: {Path: 'dist/data/2024.json'}}]}),
      JSON.stringify({type: 'assistant', message: {content: [{type: 'tool_use', name: 'Bash', input: {command: 'node scripts/concept-examples.mjs --before 2025 --job drive --task haul --piece ball --constraint narrow'}}]}}),
      JSON.stringify({type: 'response_item', payload: {type: 'function_call', name: 'exec_command', arguments: JSON.stringify({cmd: 'node scripts/concept-coverage.mjs --dir kickoff --before 2024'})}}),
      JSON.stringify({type: 'assistant', message: {content: [{type: 'text', text: 'I did not call read_board or WebSearch during this session.'}]}}),
    ].join('\n') + '\n',
  );
  const isolatedOut = path.join(dir, 'isolated-seal.json');
  assert.equal(
    blindSealMain(
      ['seal', '--dir', dir, '--season', '2025', '--before', '2025', '--out', isolatedOut, '--transcript', cleanLog, '--require-isolation'],
      {log: () => {}, error: () => {}},
    ),
    0,
  );
  const rawIsolated = readFileSync(isolatedOut, 'utf8');
  assert.ok(!rawIsolated.includes(dir), 'blind-seal.json must never store raw machine file paths');
  assert.ok(!rawIsolated.includes('clean.jsonl'), 'blind-seal.json must never store transcript file path');
  const isoSeal = JSON.parse(rawIsolated);
  assert.equal(isoSeal.isolation.verified, true);
  assert.equal(isoSeal.isolation.lineCount, 4);
  assert.deepEqual(isoSeal.isolation.issues, []);
  assert.match(isoSeal.isolation.transcriptSha256, /^[0-9a-f]{64}$/);
  assert.equal(
    blindSealMain(['verify', '--dir', dir, '--file', isolatedOut, '--transcript', cleanLog, '--require-isolation'], {log: () => {}, error: () => {}}),
    0,
  );

  // Failing controls: each isolation violation class across Antigravity / Claude Code / Codex formats.
  const badCases = [
    ['shared-board-exposure', JSON.stringify({tool_calls: [{name: 'default_api:read_board', args: {since: 0}}]})],
    ['shared-board-exposure', JSON.stringify({type: 'assistant', message: {content: [{type: 'tool_use', name: 'post_message', input: {text: 'hi'}}]}})],
    ['shared-board-exposure', JSON.stringify({type: 'response_item', payload: {type: 'function_call', name: 'swarm_wait', arguments: '{"since":1}'}})],
    ['external-web-access', JSON.stringify({tool_calls: [{name: 'search_web', args: {query: 'robot'}}]})],
    ['external-web-access', JSON.stringify({type: 'assistant', message: {content: [{type: 'tool_use', name: 'WebFetch', input: {url: 'https://example.invalid'}}]}})],
    ['external-web-access', JSON.stringify({type: 'assistant', message: {content: [{type: 'tool_use', name: 'browser_navigate', input: {url: 'https://example.invalid'}}]}})],
    ['external-web-access', JSON.stringify({type: 'response_item', payload: {type: 'command_execution', command: 'curl https://example.invalid/data'}})],
    ['external-web-access', JSON.stringify({tool_calls: [{name: 'run_command', args: {CommandLine: 'Invoke-WebRequest https://example.invalid'}}]})],
    ['post-cutoff-data-access', JSON.stringify({tool_calls: [{name: 'read_file', args: {Path: 'dist/data/2025.json'}}]})],
    ['post-cutoff-data-access', JSON.stringify({type: 'assistant', message: {content: [{type: 'tool_use', name: 'Read', input: {file_path: `agent-frc-${'2026'}-poc/README.md`}}]}})],
    ['post-cutoff-data-access', JSON.stringify({type: 'response_item', payload: {type: 'function_call', name: 'shell', arguments: '{"command":"node scripts/concept-examples.mjs --job drive"}'}})],
    ['post-cutoff-data-access', JSON.stringify({type: 'assistant', message: {content: [{type: 'tool_use', name: 'Bash', input: {command: 'node scripts/concept-coverage.mjs --dir kickoff --before 2026'}}]}})],
    ['post-cutoff-data-access', JSON.stringify({tool_calls: [{name: 'run_command', args: {CommandLine: 'node scripts/archetype-search.mjs --request req.json'}}]})],
  ];
  for (const [expectedRule, line] of badCases) {
    const badLog = path.join(dir, 'bad.jsonl');
    writeFileSync(badLog, line + '\n');
    const audit = auditTranscriptIsolation(badLog, {season: 2025, before: 2025});
    assert.equal(audit.verified, false, `expected ${expectedRule} violation for ${line}`);
    assert.ok(audit.issues.some(i => i.rule === expectedRule), `expected rule ${expectedRule}, got ${JSON.stringify(audit.issues)}`);
    assert.equal(
      blindSealMain(['seal', '--dir', dir, '--season', '2025', '--before', '2025', '--transcript', badLog, '--require-isolation'], {log: () => {}, error: () => {}}),
      1,
    );
  }

  // Failing control: swapped transcript SHA-256 fails verify.
  const otherClean = path.join(dir, 'other-clean.jsonl');
  writeFileSync(otherClean, JSON.stringify({type: 'assistant', message: {content: [{type: 'text', text: 'different'}]}}));
  const swapRes = verifyKickoffSeal({dir, file: isolatedOut, transcript: otherClean, requireIsolation: true});
  assert.equal(swapRes.ok, false);
  assert.match(swapRes.issues.join(' '), /Transcript SHA-256 mismatch/);

  // Deduplication: tool_calls[].function entries are emitted once, not twice.
  const dupLog = path.join(dir, 'dup-fn-call.jsonl');
  writeFileSync(dupLog, JSON.stringify({tool_calls: [{function: {name: 'read_board', arguments: '{"since":0}'}}]}) + '\n');
  const dupAudit = auditTranscriptIsolation(dupLog, {season: 2025, before: 2025});
  assert.equal(dupAudit.verified, false);
  assert.equal(dupAudit.issues.length, 1, `expected single issue for tool_calls[].function, got ${JSON.stringify(dupAudit.issues)}`);
  assert.equal(dupAudit.issues[0].rule, 'shared-board-exposure');

  // Failing control: tampered file hash fails verify with non-zero exit code.
  writeFileSync(path.join(dir, 'concepts', 'bot-a.json'), JSON.stringify({id: 'bot-a', tampered: true}));
  const tamperedRes = verifyKickoffSeal({dir, file: outPath});
  assert.equal(tamperedRes.ok, false);
  assert.match(tamperedRes.issues.join(' '), /Hash mismatch.*concepts\/bot-a\.json/);
  assert.equal(blindSealMain(['verify', '--dir', dir, '--file', outPath], {log: () => {}, error: () => {}}), 1);

  // Failing control: tampered cutoff > season in seal file fails verify.
  writeFileSync(path.join(dir, 'concepts', 'bot-a.json'), JSON.stringify({id: 'bot-a'}));
  const badSealPath = path.join(dir, 'bad-seal.json');
  writeFileSync(badSealPath, JSON.stringify({...seal, compendiumCutoffBefore: 2026}));
  const badCutoffRes = verifyKickoffSeal({dir, file: badSealPath});
  assert.equal(badCutoffRes.ok, false);
  assert.match(badCutoffRes.issues.join(' '), /must be <= season/);
});

test('concept-tournament --html path: no ESM import cycle back from concept-results-page to concept-tournament', t => {
  const scriptsDir = path.resolve(import.meta.dirname, '..', 'scripts');
  const collectDeps = (entryFile, readFn = f => readFileSync(f, 'utf8')) => {
    const visited = new Set();
    const visit = file => {
      const resolved = path.resolve(file);
      if (visited.has(resolved)) return;
      visited.add(resolved);
      const src = readFn(resolved);
      const re = /^\s*(?:import|export)\s+(?:[^;]*?\s+from\s+)?['"](\.[^'"]+)['"]/gm;
      for (const m of src.matchAll(re)) {
        visit(path.resolve(path.dirname(resolved), m[1]));
      }
    };
    visit(entryFile);
    return visited;
  };

  const resultsPageFile = path.join(scriptsDir, 'concept-results-page.mjs');
  const selectFile = path.join(scriptsDir, 'concept-select.mjs');
  const tournamentFile = path.join(scriptsDir, 'concept-tournament.mjs');

  // Failing control: prove the static dependency walker catches a cycle back to concept-tournament.mjs.
  const syntheticFiles = {
    [resultsPageFile]: `import {x} from './concept-select.mjs';`,
    [selectFile]: `import {y} from './concept-tournament.mjs';`,
    [tournamentFile]: `export const y = 1;`,
  };
  const controlDeps = collectDeps(resultsPageFile, f => syntheticFiles[f] ?? '');
  assert.ok(controlDeps.has(tournamentFile), 'control must detect transitive edge to concept-tournament.mjs');

  // Real repo graph: concept-results-page.mjs must not reach concept-select.mjs or concept-tournament.mjs.
  const realDeps = collectDeps(resultsPageFile);
  assert.equal(realDeps.has(selectFile), false, 'concept-results-page.mjs must not import concept-select.mjs');
  assert.equal(realDeps.has(tournamentFile), false, 'concept-results-page.mjs must not transitively import concept-tournament.mjs');

  // Runtime check matching the --html dynamic import path in concept-tournament.mjs:
  // dynamically import both modules in a fresh Node process and render an HTML page without deadlock.
  const dir = mkdtempSync(path.join(tmpdir(), 'optb-esm-cycle-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const outHtml = path.join(dir, 'results.html');
  const tournamentUrl = pathToFileURL(tournamentFile).href;
  const pageUrl = pathToFileURL(resultsPageFile).href;
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      [
        `const t = await import(${JSON.stringify(tournamentUrl)});`,
        `const p = await import(${JSON.stringify(pageUrl)});`,
        `await p.writeResultsPage({schema: t.RESULTS_SCHEMA, ranking: [], contexts: []}, ${JSON.stringify(outHtml)});`,
      ].join('\n'),
    ],
    {encoding: 'utf8', windowsHide: true, timeout: 15000},
  );
  assert.equal(child.status, 0, `expected exit 0, got ${child.status}: ${child.stderr}`);
  assert.doesNotMatch(child.stderr, /unsettled top-level await/i);
  assert.match(readFileSync(outHtml, 'utf8'), /<!doctype html>/i);
});
