/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import * as select from '../scripts/concept-select.mjs';
import {renderConceptShowcaseHtml} from '../scripts/concept-showcase.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function makeProject(t, {soloFileName = null, soloDoc = null} = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'solo-audit-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const put = (name, bytes) => {
    const abs = path.join(root, name);
    mkdirSync(path.dirname(abs), {recursive: true});
    writeFileSync(abs, bytes);
    return {file: name, sha256: sha(bytes)};
  };
  const conceptA = put('concepts/bot-a.json', readFileSync(new URL('../examples/concept-bots/turret-shooter.json', import.meta.url)));
  const conceptB = put('concepts/bot-b.json', readFileSync(new URL('../examples/concept-bots/front-intake-placer.json', import.meta.url)));
  const revision = 'a'.repeat(40);
  const rules = {
    kernelRevision: revision, season: null, game: 'Synthetic game', documents: [],
    gameInput: {snapshotSha256: 'b'.repeat(64), extractedSha256: 'c'.repeat(64), authoredSha256: 'd'.repeat(64)},
    eventContext: {level: 'QUALIFICATION', events: []}, reading: null,
  };
  put('rules.json', JSON.stringify(rules));
  const eco = put('ecosystem.json', JSON.stringify({schema: 'agent-frc/concept-ecosystem@1', id: 'eco', slots: {}}));
  const study = put('study.json', JSON.stringify({
    schema: 'agent-frc/concept-study@2', id: 'synth-study', side: 'blue',
    roles: [{id: 'bot-a'}, {id: 'bot-b'}],
    contexts: [{id: 'open', scenario: 'open.json', slot: 1, basis: 'Synthetic.', ecosystem: {file: eco.file, sha256: eco.sha256}}],
    kernelRevision: revision,
  }));
  const clear = {basis: {reading: null}, reply: {readings: [{reading: null, findings: []}]}, coverage: [{reading: null, findings: []}]};
  const results = {
    schema: 'agent-frc/concept-results@1',
    study: {file: '../study.json', sha256: study.sha256},
    native: {rules, mode: 'kinematic', seeds: [1], openAxes: []},
    status: 'complete',
    officialLimits: {'bot-a': clear, 'bot-b': clear},
    concepts: [
      {role: 'bot-a', id: 'turret-shooter', file: '../concepts/bot-a.json', sha256: conceptA.sha256},
      {role: 'bot-b', id: 'front-intake-placer', file: '../concepts/bot-b.json', sha256: conceptB.sha256},
    ],
    side: 'blue', contexts: [{id: 'open', basis: 'Open.'}], plannedMatches: 6,
    leader: 'bot-a', leaderDecidedBy: 'meanMargin',
    ranking: [
      {
        rank: 1, id: 'bot-a', concept: 'turret-shooter', meanMargin: 10, worstMargin: 6, maximumRegret: 0, margins: {open: 10}, pareto: true,
        massLb: {min: 75, max: 95, label: 'assumed', basis: 'Synthetic mass.'},
        limits: {checks: {perimeter: 'within', startingHeight: 'within', maxHeight: 'within', extension: 'within', mass: 'within'}, exceeds: []},
      },
      {
        rank: 2, id: 'bot-b', concept: 'front-intake-placer', meanMargin: 4, worstMargin: 1, maximumRegret: 6, margins: {open: 4}, pareto: false,
        massLb: {min: 75, max: 95, label: 'assumed', basis: 'Synthetic mass.'},
        limits: {checks: {perimeter: 'within', startingHeight: 'within', maxHeight: 'within', extension: 'within', mass: 'within'}, exceeds: []},
      },
    ],
    fragility: {fragile: false, flips: []},
    competitiveRanges: [],
    axes: [], variants: [], invalidVariants: [],
    scope: 'Synthetic test fixture.',
  };
  put('runs/results.json', JSON.stringify(results));
  if (soloFileName && soloDoc) put(soloFileName, JSON.stringify(soloDoc));
  return {root, rules};
}

async function runSelect(root, rules, args) {
  const lines = [];
  const code = await select.main(['runs/results.json', ...args], {
    cwd: root,
    log: s => lines.push(s),
    error: s => lines.push(s),
    runtimeResolver: ({expectedRevision}) => {
      assert.equal(expectedRevision, rules.kernelRevision);
      return {};
    },
    readScenario(_file, _root, _replay, {runtime}) {
      return {
        input: {
          scenario: {reading: rules.reading}, selection: rules.eventContext,
          gameName: rules.game, gameInput: {...rules.gameInput},
          edition: rules.documents, provenance: {revision: rules.kernelRevision},
        },
        runtime,
      };
    },
  });
  return {code, out: lines.join('\n')};
}

test('concept-select stays backward-compatible when no solo-scoring file exists', async t => {
  // Failure caught: breaking existing concept-select workflows that have no solo-scoring file.
  const {root, rules} = makeProject(t);
  const res = await runSelect(root, rules, ['--candidate', 'bot-a', '--basis', 'Leads cleanly.', '--out', 'kickoff']);
  assert.equal(res.code, 0, res.out);
  const sel = JSON.parse(readFileSync(path.join(root, 'kickoff', 'concept-selection.json'), 'utf8'));
  assert.equal(sel.soloAuditSummary, undefined);
});

test('concept-select refuses exit 2 when selected candidate fails solo audit, and allows explicit override', async t => {
  // Failure caught: allowing a candidate that failed solo expected-vs-actual checks to be selected silently.
  const soloDoc = {
    soloExpectation: {
      runs: [
        {candidateId: 'bot-a', actualTotalPts: 0, expectedRangePts: [40, 60], allChecksPassed: false, failureCodes: ['exit-stall', 'score-below-range']},
        {candidateId: 'bot-b', actualTotalPts: 50, expectedRangePts: [40, 60], allChecksPassed: true, failureCodes: []},
        {candidateId: 'bot-c', actualTotalPts: 48, expectedRangePts: [40, 60], allChecksPassed: true, failureCodes: []},
      ],
    },
  };
  const {root, rules} = makeProject(t, {soloFileName: 'runs/solo-scoring.json', soloDoc});
  // Refused without override
  const refused = await runSelect(root, rules, ['--candidate', 'bot-a', '--basis', 'Pick A.', '--out', 'kickoff']);
  assert.equal(refused.code, 2);
  assert.match(refused.out, /selected candidate "bot-a" failed solo expected-vs-actual audit/);
  assert.match(refused.out, /exit-stall/);

  // Empty override reason also refused
  const badOverride = await runSelect(root, rules, ['--candidate', 'bot-a', '--basis', 'Pick A.', '--out', 'kickoff', '--allow-solo-audit-failures', '   ']);
  assert.equal(badOverride.code, 2);

  // Explicit override succeeds and records soloAuditOverride + soloAuditSummary
  const ok = await runSelect(root, rules, ['--candidate', 'bot-a', '--basis', 'Pick A.', '--out', 'kickoff', '--allow-solo-audit-failures', 'Verified separately on bench']);
  assert.equal(ok.code, 0, ok.out);
  const sel = JSON.parse(readFileSync(path.join(root, 'kickoff', 'concept-selection.json'), 'utf8'));
  assert.equal(sel.soloAuditSummary.totalCandidates, 3);
  assert.equal(sel.soloAuditSummary.passedCount, 2);
  assert.equal(sel.soloAuditSummary.failedCount, 1);
  assert.equal(sel.soloAuditSummary.poolCalibrationFailure, false);
  assert.equal(sel.soloAuditSummary.selectedPassed, false);
  assert.equal(sel.soloAuditOverride.reason, 'Verified separately on bench');
});

test('concept-select refuses exit 2 on poolCalibrationFailure even when selected candidate passed', async t => {
  // Failure caught: selecting a winner from a pool where >= half of candidates failed solo calibration.
  const soloDoc = {
    soloExpectation: {
      runs: [
        {candidateId: 'bot-a', actualTotalPts: 55, expectedRangePts: [45, 65], allChecksPassed: true, failureCodes: []},
        {candidateId: 'bot-b', actualTotalPts: 0, expectedRangePts: [35, 50], allChecksPassed: false, failureCodes: ['path-oscillation']},
      ],
    },
  };
  const {root, rules} = makeProject(t, {soloFileName: 'runs/solo-scoring.results.json', soloDoc});
  const res = await runSelect(root, rules, ['--candidate', 'bot-a', '--basis', 'A passed.', '--out', 'kickoff']);
  assert.equal(res.code, 2);
  assert.match(res.out, /pool calibration failure \(1\/2 passed/);
  assert.match(res.out, /path-oscillation/);
});

test('concept-showcase suppresses dead Watch 3D links for unpacked runs and renders Solo Audit Alert Banner', () => {
  // Failure caught: dead Watch 3D hrefs for unpacked QC-failed solo runs, and silent solo calibration failures in CP4.
  const html = renderConceptShowcaseHtml({
    seasonLabel: 'Synthetic Season',
    candidates: [{id: 'bot-a', name: 'Bot A', rank: 1, meanMargin: 10, worstMargin: 5}],
    runs: [{id: 'match-1', title: 'Match 1', mode: 'physics3d', score: {blue: 30, red: 20}, candidates: [{id: 'bot-a', side: 'blue', slot: 'B1'}]}],
    soloCandidates: [{id: 'bot-a', name: 'Bot A', rank: 1, meanScore: 55, worstScore: 55}],
    soloRuns: [{id: 'solo-packed', title: 'Solo Packed', mode: 'physics3d', isSolo: true, score: {blue: 55, red: 0}, candidates: [{id: 'bot-a', side: 'blue', slot: 'B1'}]}],
    allRuns: [
      {id: 'match-1', title: 'Match 1', mode: 'physics3d', packed: true},
      {id: 'solo-packed', title: 'Solo Packed', mode: 'physics3d', packed: true},
    ],
    soloExpectation: {
      runs: [
        {runId: 'solo-packed', candidateId: 'bot-a', actualTotalPts: 55, expectedRangePts: [45, 65], allChecksPassed: true, failureCodes: []},
        {runId: 'solo-unpacked-qc-fail', candidateId: 'bot-b', actualTotalPts: 0, expectedRangePts: [40, 60], allChecksPassed: false, failureCodes: ['exit-stall']},
      ],
    },
  });

  // Packed run still gets Watch 3D link (positive control)
  assert.match(html, /href="replays\/index\.html\?run=solo-packed&amp;bot=B1">Watch 3D<\/a>/);
  // Unpacked run gets pill, NO dead href
  assert.doesNotMatch(html, /run=solo-unpacked-qc-fail/);
  assert.match(html, /data-unpacked="true">Unpacked \(QC failed\)<\/span>/);
  // Solo Audit Calibration Alert Banner rendered with counts and failure codes
  assert.match(html, /id="solo-audit-alert"/);
  assert.match(html, /SOLO AUDIT — POOL CALIBRATION FAILURE \(1\/2 PASS\)/);
  assert.match(html, /<code>exit-stall<\/code>/);

  // Control: when all solo runs pass, no alert banner is rendered
  const cleanHtml = renderConceptShowcaseHtml({
    seasonLabel: 'Synthetic Season',
    candidates: [{id: 'bot-a', name: 'Bot A', rank: 1, meanMargin: 10, worstMargin: 5}],
    runs: [],
    soloExpectation: {
      runs: [{runId: 'solo-packed', candidateId: 'bot-a', actualTotalPts: 55, expectedRangePts: [45, 65], allChecksPassed: true}],
    },
    allRuns: [{id: 'solo-packed', title: 'Solo Packed', mode: 'physics3d', packed: true}],
  });
  assert.doesNotMatch(cleanHtml, /id="solo-audit-alert"/);
});
