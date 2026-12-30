/** @lane merge */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {buildConceptShowcase, synthesizeSoloExpectation} from '../scripts/concept-showcase.mjs';
import {
  SOLO_EXPECTATION_SCHEMA,
  aggregateSoloExpectation,
  evaluateSoloFoundation,
  main as tournamentMain,
  runTournament,
} from '../scripts/concept-tournament.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const sha256 = text => createHash('sha256').update(text).digest('hex');

test('aggregateSoloExpectation aggregates cell soloAudit, catches failing seeds, and prefers packed 3D manifest entries', () => {
  const results = {
    side: 'blue',
    comparison: {
      study: 'solo-baseline',
      cells: [
        {
          role: 'alpha',
          context: 'solo-ctx',
          trials: [
            {seed: 1, score: {blue: 30, red: 0}, soloAudit: {candidateId: 'alpha', expectedTotalPts: 32, actualTotalPts: 30, deltaPts: -2, allChecksPassed: true}},
            {seed: 2, score: {blue: 34, red: 0}, soloAudit: {candidateId: 'alpha', expectedTotalPts: 32, actualTotalPts: 34, deltaPts: 2, allChecksPassed: true}},
          ],
        },
        {
          role: 'beta',
          context: 'solo-ctx',
          trials: [
            {seed: 1, score: {blue: 20, red: 0}, soloAudit: {candidateId: 'beta', expectedTotalPts: 30, actualTotalPts: 20, deltaPts: -10, allChecksPassed: false, failureCodes: ['robot_path_oscillation']}},
            {seed: 2, score: {blue: 28, red: 0}, soloAudit: {candidateId: 'beta', expectedTotalPts: 30, actualTotalPts: 28, deltaPts: -2, allChecksPassed: true}},
            {seed: 3, score: {blue: 30, red: 0}, soloAudit: {candidateId: 'beta', expectedTotalPts: 30, actualTotalPts: 30, deltaPts: 0, allChecksPassed: true}},
          ],
        },
      ],
    },
  };

  // Failing control: seed 1 failed for beta even though median seed 2 passed -> allPassed must be false.
  const raw = aggregateSoloExpectation(results);
  assert.equal(raw.schema, SOLO_EXPECTATION_SCHEMA);
  assert.equal(raw.totalCount, 2);
  assert.equal(raw.passedCount, 1);
  assert.equal(raw.allPassed, false);
  const betaRow = raw.runs.find(r => r.candidateId === 'beta');
  assert.equal(betaRow.allChecksPassed, false);

  // Packed 3D replay override: manifest.runs soloAudit replaces cell entries with real packed runId.
  const packed = aggregateSoloExpectation(results, {
    packedRuns: [
      {
        id: 'solo-alpha-s2',
        roleId: 'alpha',
        contextId: 'solo-ctx',
        studyId: 'solo-baseline',
        soloAudit: {runId: 'solo-alpha-s2', candidateId: 'alpha', contextId: 'solo-ctx', expectedTotalPts: 32, actualTotalPts: 33, deltaPts: 1, allChecksPassed: true},
      },
      {
        id: 'solo-beta-s2',
        roleId: 'beta',
        contextId: 'solo-ctx',
        studyId: 'solo-baseline',
        soloAudit: {runId: 'solo-beta-s2', candidateId: 'beta', contextId: 'solo-ctx', expectedTotalPts: 30, actualTotalPts: 29, deltaPts: -1, allChecksPassed: true},
      },
    ],
  });
  assert.equal(packed.allPassed, true);
  assert.equal(packed.passedCount, 2);
  assert.deepEqual(packed.runs.map(r => r.runId), ['solo-alpha-s2', 'solo-beta-s2']);

  // Empty control: no soloAudit anywhere returns null.
  assert.equal(aggregateSoloExpectation({comparison: {cells: [{role: 'alpha', context: 'c1', trials: [{seed: 1}]}]}}), null);
});

test('evaluateSoloFoundation checks candidate coverage and pass/fail verdicts across concept-results and solo-expectation files', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-solo-gate-unit-'));
  try {
    const passingResultsFile = path.join(dir, 'solo-pass.json');
    writeFileSync(passingResultsFile, JSON.stringify({
      schema: 'agent-frc/concept-results@1',
      qcPassed: true,
      concepts: [{role: 'alpha-role', id: 'alpha-bot'}],
      ranking: [{rank: 1, id: 'alpha-role', concept: 'alpha-bot', meanMargin: 32}],
      soloExpectation: {
        schema: SOLO_EXPECTATION_SCHEMA,
        passedCount: 1,
        totalCount: 1,
        allPassed: true,
        runs: [{runId: 'solo-alpha-s1', candidateId: 'alpha-role', allChecksPassed: true}],
      },
    }), 'utf8');

    const passingExpFile = path.join(dir, 'solo-beta-exp.json');
    writeFileSync(passingExpFile, JSON.stringify({
      schema: SOLO_EXPECTATION_SCHEMA,
      passedCount: 1,
      totalCount: 1,
      allPassed: true,
      runs: [{runId: 'solo-beta-s1', candidateId: 'beta', allChecksPassed: true}],
    }), 'utf8');

    const failingExpFile = path.join(dir, 'solo-beta-fail.json');
    writeFileSync(failingExpFile, JSON.stringify({
      schema: SOLO_EXPECTATION_SCHEMA,
      passedCount: 0,
      totalCount: 1,
      allPassed: false,
      runs: [{runId: 'solo-beta-s1', candidateId: 'beta', allChecksPassed: false}],
    }), 'utf8');

    const baseCandidates = [
      {roleId: 'alpha', conceptId: 'alpha-bot'},
      {roleId: 'beta', conceptId: 'beta-bot'},
    ];

    // Passing control: alpha matched via conceptId alias 'alpha-bot', beta matched via solo-expectation@1.
    const pass = evaluateSoloFoundation({
      baseCandidates,
      soloFoundationFiles: [passingResultsFile, passingExpFile],
      required: true,
      refer: p => path.basename(p),
    });
    assert.equal(pass.verified, true);
    assert.equal(pass.required, true);
    assert.deepEqual(pass.coveredCandidates, ['alpha', 'beta']);
    assert.deepEqual(pass.missingCandidates, []);
    assert.deepEqual(pass.failedCandidates, []);

    // Failing control 1: beta missing.
    const missing = evaluateSoloFoundation({
      baseCandidates,
      soloFoundationFiles: [passingResultsFile],
      required: true,
      refer: p => path.basename(p),
    });
    assert.equal(missing.verified, false);
    assert.deepEqual(missing.coveredCandidates, ['alpha']);
    assert.deepEqual(missing.missingCandidates, ['beta']);
    assert.deepEqual(missing.failedCandidates, []);

    // Failing control 2: beta failed.
    const failed = evaluateSoloFoundation({
      baseCandidates,
      soloFoundationFiles: [passingResultsFile, failingExpFile],
      required: true,
      refer: p => path.basename(p),
    });
    assert.equal(failed.verified, false);
    assert.deepEqual(failed.coveredCandidates, ['alpha']);
    assert.deepEqual(failed.missingCandidates, []);
    assert.deepEqual(failed.failedCandidates, ['beta']);

    // Per-candidate QC scoping: when doc.qcPassed === false is attributed to one candidate's cell trial
    // (matchQc.passed === false or violationCount > 0 with !allowViolations), only that candidate fails
    // while passing siblings remain covered.
    const scopedFailFile = path.join(dir, 'solo-scoped-fail.json');
    writeFileSync(scopedFailFile, JSON.stringify({
      schema: 'agent-frc/concept-results@1',
      qcPassed: false,
      allowViolations: false,
      ranking: [
        {rank: 1, id: 'alpha', meanMargin: 32},
        {rank: 2, id: 'beta', meanMargin: 28},
      ],
      comparison: {
        cells: [
          {role: 'alpha', context: 'solo', trials: [{seed: 1, matchQc: {passed: true}, violationCount: 0}]},
          {role: 'beta', context: 'solo', trials: [{seed: 1, matchQc: {passed: true}, violationCount: 1}]},
        ],
      },
    }), 'utf8');
    const scoped = evaluateSoloFoundation({
      baseCandidates,
      soloFoundationFiles: [scopedFailFile],
      required: true,
      refer: p => path.basename(p),
    });
    assert.equal(scoped.verified, false);
    assert.deepEqual(scoped.coveredCandidates, ['alpha']);
    assert.deepEqual(scoped.failedCandidates, ['beta']);

    // Fallback to study-level doc.qcPassed === false ONLY when doc has neither cells nor soloExpectation.runs.
    const studyLevelFailFile = path.join(dir, 'solo-study-level-fail.json');
    writeFileSync(studyLevelFailFile, JSON.stringify({
      schema: 'agent-frc/concept-results@1',
      qcPassed: false,
      ranking: [
        {rank: 1, id: 'alpha', meanMargin: 32},
        {rank: 2, id: 'beta', meanMargin: 28},
      ],
    }), 'utf8');
    const studyLevel = evaluateSoloFoundation({
      baseCandidates,
      soloFoundationFiles: [studyLevelFailFile],
      required: true,
      refer: p => path.basename(p),
    });
    assert.equal(studyLevel.verified, false);
    assert.deepEqual(studyLevel.coveredCandidates, []);
    assert.deepEqual(studyLevel.failedCandidates, ['alpha', 'beta']);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('runTournament and CLI fail fast before match evaluation when soloFoundation gate fails', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-solo-failfast-'));
  try {
    const alphaBot = JSON.parse(readFileSync(path.join(ROOT, 'examples/concept-bots/turret-shooter.json'), 'utf8'));
    alphaBot.id = 'alpha';
    const betaBot = JSON.parse(readFileSync(path.join(ROOT, 'examples/concept-bots/fixed-shooter.json'), 'utf8'));
    betaBot.id = 'beta';
    const alphaText = JSON.stringify(alphaBot, null, 2) + '\n';
    const betaText = JSON.stringify(betaBot, null, 2) + '\n';
    writeFileSync(path.join(dir, 'alpha.json'), alphaText, 'utf8');
    writeFileSync(path.join(dir, 'beta.json'), betaText, 'utf8');
    const soloOnlyAlpha = path.join(dir, 'solo-alpha.json');
    writeFileSync(soloOnlyAlpha, JSON.stringify({
      schema: SOLO_EXPECTATION_SCHEMA,
      passedCount: 1,
      totalCount: 1,
      allPassed: true,
      runs: [{runId: 'solo-alpha-s1', candidateId: 'alpha', allChecksPassed: true}],
    }), 'utf8');
    // Scenario path does NOT exist: if compareKernelConcepts were invoked, it would throw instead of failing fast.
    const studyFile = path.join(dir, 'study-failfast.json');
    writeFileSync(studyFile, JSON.stringify({
      schema: 'agent-frc/concept-study@2',
      id: 'failfast-study',
      side: 'blue',
      mode: 'kinematic',
      seeds: [1],
      conceptSweeps: {defaults: false, axes: {}},
      soloFoundation: ['solo-alpha.json'],
      requireSoloFoundation: true,
      roles: [
        {id: 'alpha', basis: 'a', concept: {file: 'alpha.json', sha256: sha256(alphaText)}},
        {id: 'beta', basis: 'b', concept: {file: 'beta.json', sha256: sha256(betaText)}},
      ],
      contexts: [
        {id: 'missing-ctx', scenario: 'does-not-exist-scenario.json', slot: 'B1', basis: 'unreached'},
      ],
    }, null, 2), 'utf8');

    const run = await runTournament(studyFile, {outDir: dir});
    assert.equal(run.status, 'stopped');
    assert.equal(run.reason, 'soloFoundationFailed');
    assert.equal(run.soloFoundation.verified, false);
    assert.deepEqual(run.soloFoundation.missingCandidates, ['beta']);

    const outPath = path.join(dir, 'out.json');
    const errs = [];
    const rc = await tournamentMain([studyFile, '--out', outPath], {log: () => {}, error: m => errs.push(m)});
    assert.equal(rc, 1, errs.join('\n'));
    assert.match(errs.join('\n'), /missing:\s*beta/i);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('concept-showcase synthesizes #solo-expectation-audit automatically without --solo-expectation and renders Solo foundation pills', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-showcase-zero-glue-'));
  try {
    const replaysDir = path.join(dir, 'replays');
    mkdirSync(replaysDir, {recursive: true});
    writeFileSync(path.join(replaysDir, 'index.html'), '<html></html>\n', 'utf8');
    writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({
      schema: 'agent-frc/concept-replay-manifest@1',
      seasonLabel: 'Synthetic Yard',
      runs: [
        {
          id: 'alpha-s1',
          title: '#1 alpha (seed 1, 52-30)',
          mode: 'physics3d',
          score: {blue: 52, red: 30},
          candidates: [{id: 'alpha', name: 'Alpha Bot', slots: ['B1']}],
        },
        {
          id: 'solo-alpha-s1',
          title: '#1 alpha [solo] (seed 1, 34-0)',
          mode: 'physics3d',
          solo: true,
          roleId: 'alpha',
          contextId: 'solo-ctx',
          studyId: 'solo-baseline',
          score: {blue: 34, red: 0},
          candidates: [{id: 'alpha', name: 'Alpha Bot', slots: ['B1']}],
          soloAudit: {
            runId: 'solo-alpha-s1',
            studyId: 'solo-baseline',
            contextId: 'solo-ctx',
            candidateId: 'alpha',
            expectedTotalPts: 32,
            expectedRangePts: [28, 36],
            actualTotalPts: 34,
            deltaPts: 2,
            autoPts: 10,
            teleopPts: 20,
            climbPts: 4,
            laneSummary: 'underpass 100% (8/8)',
            pathSmoothnessOk: true,
            uncommandedReversals: 0,
            allChecksPassed: true,
            explanation: 'Manifest 3D solo audit preferred.',
          },
        },
      ],
    }, null, 2), 'utf8');

    const soloStudyFile = path.join(dir, 'solo-results.json');
    writeFileSync(soloStudyFile, JSON.stringify({
      schema: 'agent-frc/concept-results@1',
      ranking: [
        {rank: 1, id: 'alpha', meanMargin: 34, worstMargin: 34},
        {rank: 2, id: 'beta', meanMargin: 24, worstMargin: 24},
      ],
      soloExpectation: {
        schema: SOLO_EXPECTATION_SCHEMA,
        passedCount: 1,
        totalCount: 2,
        allPassed: false,
        runs: [
          {
            runId: 'solo-alpha-s1',
            candidateId: 'alpha',
            expectedTotalPts: 30,
            actualTotalPts: 30,
            deltaPts: 0,
            allChecksPassed: true,
            explanation: 'Stale kinematic audit should be shadowed by manifest.runs.',
          },
          {
            runId: 'solo-beta-s1',
            candidateId: 'beta',
            expectedTotalPts: 30,
            expectedRangePts: [26, 34],
            actualTotalPts: 24,
            deltaPts: -6,
            pathSmoothnessOk: false,
            uncommandedReversals: 4,
            allChecksPassed: false,
            explanation: 'Oscillation in corridor.',
          },
        ],
      },
    }), 'utf8');

    const primaryStudyFile = path.join(dir, 'alliance-results.json');
    writeFileSync(primaryStudyFile, JSON.stringify({
      schema: 'agent-frc/concept-results@1',
      ranking: [
        {rank: 1, id: 'alpha', meanMargin: 22, worstMargin: 14, costSignals: {massLbMax: 108}},
        {rank: 2, id: 'beta', meanMargin: 10, worstMargin: 4, costSignals: {massLbMax: 102}},
        {rank: 3, id: 'gamma', meanMargin: 2, worstMargin: -2, costSignals: {massLbMax: 96}},
      ],
      soloFoundation: {
        verified: false,
        required: false,
        sources: ['solo-results.json'],
        coveredCandidates: ['alpha'],
        missingCandidates: ['gamma'],
        failedCandidates: ['beta'],
      },
    }), 'utf8');

    // Direct unit check on synthesizeSoloExpectation dedup & preference.
    const synth = synthesizeSoloExpectation({
      manifestRuns: JSON.parse(readFileSync(path.join(replaysDir, 'manifest.json'), 'utf8')).runs,
      soloStudies: [JSON.parse(readFileSync(soloStudyFile, 'utf8'))],
    });
    assert.equal(synth.totalCount, 2);
    assert.equal(synth.passedCount, 1);
    assert.equal(synth.runs.find(r => r.runId === 'solo-alpha-s1').explanation, 'Manifest 3D solo audit preferred.');

    // Build showcase WITHOUT --solo-expectation!
    const outDir = path.join(dir, 'showcase');
    buildConceptShowcase({
      replaysDir,
      studyFiles: [primaryStudyFile],
      soloStudyFiles: [soloStudyFile],
      outDir,
    });
    const html = readFileSync(path.join(outDir, 'index.html'), 'utf8');
    assert.match(html, /id="solo-expectation-audit"/);
    assert.match(html, /Manifest 3D solo audit preferred\./);
    assert.doesNotMatch(html, /Stale kinematic audit should be shadowed/);
    assert.match(html, /Oscillation in corridor\./);

    // Check Solo foundation pills on each #candidates card.
    const alphaCard = html.match(/<article class="cand-card[^"]*" data-candidate="alpha"[\s\S]*?<\/article>/)?.[0] ?? '';
    const betaCard = html.match(/<article class="cand-card[^"]*" data-candidate="beta"[\s\S]*?<\/article>/)?.[0] ?? '';
    const gammaCard = html.match(/<article class="cand-card[^"]*" data-candidate="gamma"[\s\S]*?<\/article>/)?.[0] ?? '';
    assert.match(alphaCard, /Solo foundation PASS/);
    assert.match(betaCard, /Solo foundation FAIL/);
    assert.match(gammaCard, /Solo foundation MISSING/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

const PYTHON = process.env.PYTHON || 'python';
function hasKernelRuntime() {
  const probe = spawnSync(PYTHON, ['-c', 'import frc_design_kernel.trials.concept_kinematic, game_model'], {encoding: 'utf8'});
  return probe.status === 0;
}

test('concept-tournament CLI enforces --solo-foundation / --require-solo-foundation gate (failing controls + passing control)', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !hasKernelRuntime() && 'installed frc_design_kernel + game_model not available',
}, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'agent-frc-solo-gate-cli-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));

  const prep = spawnSync(PYTHON, ['-c', `
import hashlib, json
from datetime import date
from pathlib import Path
from game_model import (
    Achievement, Actor, Award, Belonging, Blank, CheckedAt, Control, Copy, Count,
    CountedUntil, Coverage, DocKind, Document, Duration, Firmness, Game, InZone,
    Instant, Judge, MatchLevel, Nature, Observed, Period, PeriodKind, Piece,
    Points, Season, Shape, Side, Source, SourceKind, Tape, Tested, Thing,
    ThingKind, Unbounded, Zone, ZoneForm, ZoneTest,
)
from game_model.snapshots import write_snapshot
from game_model.vocab_select import CreditEvent, PartRole

out = Path(${JSON.stringify(root)})
NA = Blank.NOT_APPLICABLE
BOOK = "Synthetic solo-gate arena: Opening 0-4s, Main 4-10s."
DOC = Document(
    id="doc.gate", label="gate rule book", kind=DocKind.MANUAL, version="1",
    issued=date(2000, 1, 1), location="synthetic", sha256=hashlib.sha256(BOOK.encode()).hexdigest(),
)
SRC = Source(
    id="src.gate", label="gate rule", key="G1", kind=SourceKind.NUMBERED_RULE,
    document=DOC, page=1, quote=BOOK, coverage=Coverage.COVERED,
)
S = (SRC,)
BOTH = (MatchLevel.QUALIFICATION, MatchLevel.PLAYOFF)
def _own(row): return Copy(of=row, side=Side.OWN)

game = Game(
    id="game", label="synthetic gate match", sources=S,
    alliances=Count(2), robots_per_alliance=Count(2), teams_per_alliance=Count(2),
    match_end=Instant(10), momentary_under=Duration(3), continuous_over=Duration(8), year=2000,
)
opening = Period(id="period.opening", label="Opening", sources=S, kind=PeriodKind.PHASE, start=Instant(0), end=Instant(4), control=Control.AUTONOMOUS)
main_p = Period(id="period.main", label="Main", sources=S, kind=PeriodKind.PHASE, start=Instant(4), end=Instant(10), control=Control.DRIVER_OPERATED)
fld = Thing(id="thing.field", label="field", sources=S, kind=ThingKind.FIELD, belongs=Belonging.SHARED, copies=Count(1), part_of=())
robot = Thing(id="thing.robot", label="robot", sources=S, kind=ThingKind.ROBOT, belongs=Belonging.EACH_ALLIANCE, copies=Count(2), part_of=())
frame = Thing(id="thing.frame", label="frame", sources=S, kind=ThingKind.ROBOT_PART, belongs=Belonging.EACH_ROBOT, copies=NA, part_of=(robot,), roles=(PartRole.PERIMETER,))
goal = Thing(id="thing.goal", label="goal structure", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(fld,))
mouth = Thing(id="thing.goal-mouth", label="goal mouth", sources=S, kind=ThingKind.FEATURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(goal,))
orb = Piece(id="piece.orb", label="orb", sources=S, shape=Shape.BALL, firmness=Firmness.RIGID, belongs=Belonging.SHARED)
yard = Zone(id="zone.yard", label="yard", sources=S, form=ZoneForm.VOLUME, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), top=Unbounded.UNBOUNDED, tape=Tape.INCLUDED, part_of=(fld,))
in_yard = Achievement(id="ach.in-yard", label="in-yard", sources=S, actor=Actor.ROBOT, test=Observed(nature=Nature.STATE, judged_by=Judge.OFFICIALS, conditions=(InZone(robot=Tested.ACTOR, part=robot, test=ZoneTest.PARTLY_IN, zones=(_own(yard),)),)))
orb_goal = Achievement(id="ach.orb-in-goal", label="orb-in-goal", sources=S, actor=Actor.ALLIANCE, test=Observed(nature=Nature.EVENT, judged_by=Judge.FIELD_SYSTEM, involves=(orb, _own(goal)), conditions=()))
awards = (
    Award(id="award.opening-goal", label="opening-goal", sources=S, achievement=orb_goal, value=Points(2), during=(opening,), assessed=CountedUntil(until=opening.end), levels=BOTH, credit_event=CreditEvent.SENSED),
    Award(id="award.main-goal", label="main-goal", sources=S, achievement=orb_goal, value=Points(1), during=(main_p,), assessed=CountedUntil(until=main_p.end), levels=BOTH, credit_event=CreditEvent.SENSED),
    Award(id="award.yard-finish", label="yard-finish", sources=S, achievement=in_yard, value=Points(2), during=(main_p,), assessed=CheckedAt(at=Instant(10), reached_by=NA), levels=BOTH, credit_event=CreditEvent.CHECKED),
)
season = Season([DOC, SRC, game, opening, main_p, fld, robot, frame, goal, mouth, orb, yard, in_yard, orb_goal, *awards])
write_snapshot(season, out / "snapshot.json")
def rect(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

fdir = out / "field"
fdir.mkdir(exist_ok=True)
authored = {
    "schema": "game_model/field-authored@1",
    "identity": {"year": 2000, "manuals": [DOC.sha256]},
    "boundary": rect(-4.5, -3.0, 4.5, 3.0),
    "items": [
        {"of": "thing.goal", "alliance": "blue", "copy": 1, "kind": "shape", "source": {"cited": ["src.gate"]}, "pieces": [{"plan": rect(3.1, -0.5, 4.1, 0.5), "band": [0.0, 1.35]}]},
        {"of": "thing.goal-mouth", "alliance": "blue", "copy": 1, "kind": "opening", "source": {"cited": ["src.gate"]}, "outline": [[3.1, -0.4, 1.35], [3.9, -0.4, 1.35], [3.9, 0.4, 1.35], [3.1, 0.4, 1.35]], "through": [0.0, 0.0, -1.0]},
        {"of": "zone.yard", "alliance": "blue", "copy": 1, "kind": "shape", "source": {"cited": ["src.gate"]}, "pieces": [{"plan": rect(0.5, -2.5, 4.2, 2.5), "band": [0.0, 4.0]}]},
        {"of": "thing.goal", "alliance": "red", "copy": 1, "kind": "shape", "source": {"cited": ["src.gate"]}, "pieces": [{"plan": rect(-4.1, -0.5, -3.1, 0.5), "band": [0.0, 1.35]}]},
        {"of": "thing.goal-mouth", "alliance": "red", "copy": 1, "kind": "opening", "source": {"cited": ["src.gate"]}, "outline": [[-3.9, -0.4, 1.35], [-3.1, -0.4, 1.35], [-3.1, 0.4, 1.35], [-3.9, 0.4, 1.35]], "through": [0.0, 0.0, -1.0]},
        {"of": "zone.yard", "alliance": "red", "copy": 1, "kind": "shape", "source": {"cited": ["src.gate"]}, "pieces": [{"plan": rect(-4.2, -2.5, -0.5, 2.5), "band": [0.0, 4.0]}]},
    ],
}
extracted = {
    "schema": "frc-design-kernel/field-geometry@1",
    "units": {"length": "m", "angle": "deg"},
    "items": [],
    "skipped": {"parts": [], "items": []},
}
(fdir / "authored.json").write_text(json.dumps(authored), encoding="utf-8")
(fdir / "extracted.json").write_text(json.dumps(extracted), encoding="utf-8")
`], {encoding: 'utf8'});
  assert.equal(prep.status, 0, prep.stderr);

  const alphaBot = JSON.parse(readFileSync(path.join(ROOT, 'examples/concept-bots/turret-shooter.json'), 'utf8'));
  alphaBot.id = 'alpha';
  alphaBot.mass = {min: 90, max: 105, unit: 'lb', label: 'assumed', basis: 'Alpha candidate mass estimate.'};
  const betaBot = JSON.parse(readFileSync(path.join(ROOT, 'examples/concept-bots/fixed-shooter.json'), 'utf8'));
  betaBot.id = 'beta';
  betaBot.mass = {min: 85, max: 100, unit: 'lb', label: 'assumed', basis: 'Beta candidate mass estimate.'};
  const alphaText = JSON.stringify(alphaBot, null, 2) + '\n';
  const betaText = JSON.stringify(betaBot, null, 2) + '\n';
  writeFileSync(path.join(root, 'alpha.json'), alphaText, 'utf8');
  writeFileSync(path.join(root, 'beta.json'), betaText, 'utf8');
  const behText = JSON.stringify({
    format: 1,
    label: 'cycler',
    arbiter: {decision_interval_s: 0.25, commitment_s: 0.4, confirm_s: 1.0, recovery_s: 0.8, cooldown_s: 1.0},
    stock_selector: {
      module: 'area-weighted',
      areas: {'zone.yard blue 1': {priority: 2.0, max_route_m: 10.0}, 'zone.yard red 1': {priority: 2.0, max_route_m: 10.0}},
    },
    behaviors: [
      {module: 'score_target', priority: 3.0, params: {min_batch: 1}},
      {module: 'collect_stock', priority: 2.0, params: {fill_target: 2}},
    ],
  }, null, 2) + '\n';
  writeFileSync(path.join(root, 'beh.json'), behText, 'utf8');
  writeFileSync(path.join(root, 'graph.json'), JSON.stringify({
    nodes: [
      {id: 'left', x_m: -2.0, y_m: 0.0, region: 'field'},
      {id: 'right', x_m: 2.5, y_m: 0.0, region: 'field'},
    ],
    edges: [{from: 'left', to: 'right'}],
  }, null, 2), 'utf8');
  writeFileSync(path.join(root, 'scenario.json'), JSON.stringify({
    id: 'gate-arena',
    title: 'Synthetic Gate Arena',
    scope: 'alliance',
    seasonSnapshot: 'snapshot.json',
    fieldGeometryDir: 'field',
    corridorGraph: 'graph.json',
    nativeAreas: ['zone.yard blue 1', 'zone.yard red 1'],
    robots: [
      {id: 'B1', alliance: 'BLUE', slot: 1, bot: 'alpha.json', behavior: 'beh.json', driver: 'veteran', startXY: [1.0, -0.5], startYawRad: 0},
      {id: 'B2', alliance: 'BLUE', slot: 2, bot: 'beta.json', behavior: 'beh.json', driver: 'veteran', startXY: [1.0, 0.5], startYawRad: 0},
      {id: 'R1', alliance: 'RED', slot: 1, bot: 'alpha.json', behavior: 'beh.json', driver: 'veteran', startXY: [-1.0, -0.5], startYawRad: 3.14159},
      {id: 'R2', alliance: 'RED', slot: 2, bot: 'beta.json', behavior: 'beh.json', driver: 'veteran', startXY: [-1.0, 0.5], startYawRad: 3.14159},
    ],
    stock: [
      {id: 'orb-1', kind: 'piece.orb', at: [1.5, 0.0, 0.12], area: 'zone.yard blue 1'},
      {id: 'orb-2', kind: 'piece.orb', at: [-1.5, 0.0, 0.12], area: 'zone.yard red 1'},
    ],
    scoringTargets: {
      BLUE: {openingKey: 'thing.goal-mouth blue 1', centerXYZ: [3.5, 0.0, 1.35], shootXY: [1.8, 0.0]},
      RED: {openingKey: 'thing.goal-mouth red 1', centerXYZ: [-3.5, 0.0, 1.35], shootXY: [-1.8, 0.0]},
    },
  }, null, 2), 'utf8');

  const soloMissingFile = path.join(root, 'solo-missing.json');
  writeFileSync(soloMissingFile, JSON.stringify({
    schema: SOLO_EXPECTATION_SCHEMA,
    passedCount: 1,
    totalCount: 1,
    allPassed: true,
    runs: [{runId: 'solo-alpha-s1', candidateId: 'alpha', allChecksPassed: true}],
  }), 'utf8');

  const soloFailedFile = path.join(root, 'solo-failed.json');
  writeFileSync(soloFailedFile, JSON.stringify({
    schema: SOLO_EXPECTATION_SCHEMA,
    passedCount: 1,
    totalCount: 2,
    allPassed: false,
    runs: [
      {runId: 'solo-alpha-s1', candidateId: 'alpha', allChecksPassed: true},
      {runId: 'solo-beta-s1', candidateId: 'beta', allChecksPassed: false},
    ],
  }), 'utf8');

  const soloPassFile = path.join(root, 'solo-pass.json');
  writeFileSync(soloPassFile, JSON.stringify({
    schema: SOLO_EXPECTATION_SCHEMA,
    passedCount: 2,
    totalCount: 2,
    allPassed: true,
    runs: [
      {runId: 'solo-alpha-s1', candidateId: 'alpha', allChecksPassed: true},
      {runId: 'solo-beta-s1', candidateId: 'beta', allChecksPassed: true},
    ],
  }), 'utf8');

  const baseStudy = {
    schema: 'agent-frc/concept-study@2',
    id: 'alliance-gate-test',
    side: 'blue',
    mode: 'kinematic',
    seconds: 10,
    seeds: [1],
    conceptSweeps: {defaults: false, axes: {}},
    roles: [
      {id: 'alpha', basis: 'fast', concept: {file: 'alpha.json', sha256: sha256(alphaText)}, behavior: {file: 'beh.json', sha256: sha256(behText)}},
      {id: 'beta', basis: 'steady', concept: {file: 'beta.json', sha256: sha256(betaText)}, behavior: {file: 'beh.json', sha256: sha256(behText)}},
    ],
    contexts: [
      {id: 'base', scenario: 'scenario.json', slot: 'B1', basis: 'base match'},
    ],
  };

  const studyFile = path.join(root, 'study.json');
  writeFileSync(studyFile, JSON.stringify(baseStudy, null, 2), 'utf8');

  // Failing control 1: missing candidate beta rejected exit 1.
  const outMissing = path.join(root, 'out-missing.json');
  const errsMissing = [];
  const rcMissing = await tournamentMain(
    [studyFile, '--out', outMissing, '--solo-foundation', soloMissingFile, '--require-solo-foundation'],
    {log: () => {}, error: msg => errsMissing.push(msg)},
  );
  assert.equal(rcMissing, 1, errsMissing.join('\n'));
  assert.match(errsMissing.join('\n'), /missing:\s*beta/i);
  const resMissing = JSON.parse(readFileSync(outMissing, 'utf8'));
  assert.equal(resMissing.soloFoundation.verified, false);
  assert.deepEqual(resMissing.soloFoundation.missingCandidates, ['beta']);

  // Failing control 2: failed candidate beta rejected exit 1 under --strict-qc.
  const outFailed = path.join(root, 'out-failed.json');
  const errsFailed = [];
  const rcFailed = await tournamentMain(
    [studyFile, '--out', outFailed, '--solo-foundation', soloFailedFile, '--strict-qc'],
    {log: () => {}, error: msg => errsFailed.push(msg)},
  );
  assert.equal(rcFailed, 1, errsFailed.join('\n'));
  assert.match(errsFailed.join('\n'), /failed:\s*beta/i);
  const resFailed = JSON.parse(readFileSync(outFailed, 'utf8'));
  assert.equal(resFailed.soloFoundation.verified, false);
  assert.deepEqual(resFailed.soloFoundation.failedCandidates, ['beta']);

  // Passing control: STUDY.json soloFoundation + requireSoloFoundation passes with exit 0.
  const studyPassFile = path.join(root, 'study-pass.json');
  writeFileSync(studyPassFile, JSON.stringify({
    ...baseStudy,
    soloFoundation: ['solo-pass.json'],
    requireSoloFoundation: true,
  }, null, 2), 'utf8');
  const outPass = path.join(root, 'out-pass.json');
  const errsPass = [];
  const rcPass = await tournamentMain(
    [studyPassFile, '--out', outPass],
    {log: () => {}, error: msg => errsPass.push(msg)},
  );
  assert.equal(rcPass, 0, errsPass.join('\n'));
  const resPass = JSON.parse(readFileSync(outPass, 'utf8'));
  assert.equal(resPass.soloFoundation.verified, true);
  assert.equal(resPass.soloFoundation.required, true);
  assert.deepEqual(resPass.soloFoundation.coveredCandidates, ['alpha', 'beta']);
  assert.deepEqual(resPass.soloFoundation.missingCandidates, []);
  assert.deepEqual(resPass.soloFoundation.failedCandidates, []);
});
