/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {deriveDesignIntent, screenConceptLimits} from '../scripts/concept-limit-screen.mjs';
import {inspect} from '../scripts/project-layout.mjs';
import {analyzeTournament} from '../scripts/concept-tournament.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('deriveDesignIntent normalizes concept@1 body and mass into SI intent', () => {
  const raw = JSON.parse(readFileSync(path.join(ROOT, 'examples/concept-bots/turret-shooter.json'), 'utf8'));
  const doc = {...raw, mass: {min: 40, max: 50, unit: 'kg', label: 'assumed', basis: 'test budget'}};
  const intent = deriveDesignIntent(doc);
  assert.ok(intent.perimeterM > 0);
  assert.ok(intent.stowedHeightM > 0);
  assert.ok(intent.maxHeightM >= intent.stowedHeightM);
  assert.ok(intent.maxReachM >= 0);
  assert.equal(intent.massMaxKg, 50);
});

test('screenConceptLimits accepts reading:null fallback for named-only readings and rejects unknown readings with available list', () => {
  const doc = JSON.parse(readFileSync(path.join(ROOT, 'examples/concept-bots/turret-shooter.json'), 'utf8'));
  const fakeRuntime = {
    provenance: {revision: 'a'.repeat(40)},
    robot() {
      return {
        readings: [
          {reading: 'reading-a', findings: []},
          {reading: 'reading-b', findings: []},
        ],
      };
    },
    robotScope() {
      return [
        {reading: 'reading-a', scopes: [], designIntent: [{rule: 'limit.perimeter', status: 'PASS', margin: 0.1}], massBudget: null},
        {reading: 'reading-b', scopes: [], designIntent: [], massBudget: null},
      ];
    },
  };
  const report = screenConceptLimits(doc, {
    runtime: fakeRuntime,
    selection: {season: 'example', events: []},
    edition: ['Example'],
    reading: undefined,
  });
  assert.equal(report.designIntent.length, 2);
  assert.equal(report.designIntent[0].summary.pass, 1);

  assert.throws(
    () => screenConceptLimits(doc, {
      runtime: fakeRuntime,
      selection: {season: 'example', events: []},
      edition: ['Example'],
      reading: 'nonexistent-reading',
    }),
    /available: "reading-a", "reading-b"/,
  );
});

test('project-layout init creates starter files and inspect accepts .wiki-master.json and artifacts/.gitkeep', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-layout-'));
  try {
    assert.equal(spawnSync('git', ['-C', dir, 'init', '-q'], {encoding: 'utf8'}).status, 0);
    const initRes = spawnSync(process.execPath, [path.join(ROOT, 'scripts/project-layout.mjs'), 'init', dir], {encoding: 'utf8'});
    assert.equal(initRes.status, 0, initRes.stderr);
    assert.ok(existsSync(path.join(dir, 'project-layout.json')));
    assert.ok(existsSync(path.join(dir, '.gitattributes')));
    assert.ok(existsSync(path.join(dir, '.gitignore')));
    assert.ok(existsSync(path.join(dir, 'README.md')));
    assert.ok(existsSync(path.join(dir, 'artifacts', '.gitkeep')));
    assert.ok(readFileSync(path.join(dir, 'README.md'), 'utf8').includes('docs/workflow.md'));

    writeFileSync(path.join(dir, '.wiki-master.json'), '{"vault":"example"}\n', 'utf8');
    assert.equal(spawnSync('git', ['-C', dir, 'add', '.'], {encoding: 'utf8'}).status, 0);
    const clean = inspect(dir);
    assert.deepEqual(clean, [], `Expected clean layout, got: ${clean.join('; ')}`);

    // Control: any other file in artifacts/ is still rejected.
    writeFileSync(path.join(dir, 'artifacts', 'stray.txt'), 'oops\n', 'utf8');
    assert.equal(spawnSync('git', ['-C', dir, 'add', '-f', 'artifacts/stray.txt'], {encoding: 'utf8'}).status, 0);
    const dirty = inspect(dir);
    assert.ok(dirty.some(i => i.includes('artifacts/stray.txt')), `Expected artifacts/stray.txt rejection, got: ${dirty.join('; ')}`);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('analyzeTournament computes paired bootstrap breakEvenInterval, scenarioBreakEvens, and partnerVersatility', () => {
  const baseRoles = [{id: 'alpha'}, {id: 'beta'}];
  const partnerSets = [
    {id: 'weak', basis: 'Weak partners', sameAsFocal: false},
    {id: 'strong', basis: 'Strong partners', sameAsFocal: false},
  ];
  const scenarioSweeps = [
    {id: 'corridor-speed', basis: 'Corridor speed sweep', kind: 'corridorSpeedFactor', target: 'bump', base: 0.6, values: [0.3, 0.6, 0.9]},
  ];
  const contexts = [
    {id: 'c1@partner:weak', baseContext: 'c1', partnerSet: 'weak'},
    {id: 'c1@partner:strong', baseContext: 'c1', partnerSet: 'strong'},
    {id: 'c1@partner:weak@scenario:corridor-speed=0.3', baseContext: 'c1', partnerSet: 'weak', scenarioAxis: 'corridor-speed', scenarioValue: 0.3},
    {id: 'c1@partner:strong@scenario:corridor-speed=0.3', baseContext: 'c1', partnerSet: 'strong', scenarioAxis: 'corridor-speed', scenarioValue: 0.3},
    {id: 'c1@partner:weak@scenario:corridor-speed=0.9', baseContext: 'c1', partnerSet: 'weak', scenarioAxis: 'corridor-speed', scenarioValue: 0.9},
    {id: 'c1@partner:strong@scenario:corridor-speed=0.9', baseContext: 'c1', partnerSet: 'strong', scenarioAxis: 'corridor-speed', scenarioValue: 0.9},
  ];
  const makeCell = (role, context, margins) => ({
    role,
    context,
    margin: margins.reduce((a, b) => a + b, 0) / margins.length,
    trials: margins.map((m, i) => ({seed: i + 1, status: 'complete', score: {blue: 100 + m, red: 100}})),
  });
  const cells = [
    // Base contexts
    makeCell('alpha', 'c1@partner:weak', [10, 12]),
    makeCell('alpha', 'c1@partner:strong', [40, 44]),
    makeCell('beta', 'c1@partner:weak', [14, 16]),
    makeCell('beta', 'c1@partner:strong', [20, 24]),
    // Swept alpha variant (below base -> loses to beta)
    makeCell('alpha@/drive/topSpeed/value=2', 'c1@partner:weak', [-5, -3]),
    makeCell('alpha@/drive/topSpeed/value=2', 'c1@partner:strong', [5, 7]),
    makeCell('alpha@/drive/topSpeed/value=5', 'c1@partner:weak', [20, 22]),
    makeCell('alpha@/drive/topSpeed/value=5', 'c1@partner:strong', [50, 54]),
    // Scenario sweep: at 0.3 alpha loses; at 0.9 alpha wins big
    makeCell('alpha', 'c1@partner:weak@scenario:corridor-speed=0.3', [2, 4]),
    makeCell('alpha', 'c1@partner:strong@scenario:corridor-speed=0.3', [8, 10]),
    makeCell('beta', 'c1@partner:weak@scenario:corridor-speed=0.3', [14, 16]),
    makeCell('beta', 'c1@partner:strong@scenario:corridor-speed=0.3', [20, 24]),
    makeCell('alpha', 'c1@partner:weak@scenario:corridor-speed=0.9', [25, 27]),
    makeCell('alpha', 'c1@partner:strong@scenario:corridor-speed=0.9', [55, 59]),
    makeCell('beta', 'c1@partner:weak@scenario:corridor-speed=0.9', [14, 16]),
    makeCell('beta', 'c1@partner:strong@scenario:corridor-speed=0.9', [20, 24]),
  ];
  const axes = [{baseRole: 'alpha', pointer: '/drive/topSpeed/value', label: 'assumed', base: 4, values: [2, 4, 5]}];
  const variants = [
    {id: 'alpha@/drive/topSpeed/value=2', baseRole: 'alpha', pointer: '/drive/topSpeed/value', value: 2, status: 'ok'},
    {id: 'alpha@/drive/topSpeed/value=5', baseRole: 'alpha', pointer: '/drive/topSpeed/value', value: 5, status: 'ok'},
  ];

  const out = analyzeTournament({
    baseRoles, contexts, cells, axes, variants, side: 'blue',
    partnerSets, referenceCandidate: 'beta', scenarioSweeps,
  });

  assert.equal(out.leader, 'alpha');
  assert.ok(out.ranking[0].pairedSE > 0);
  assert.equal(out.ranking[0].marginCI95.length, 2);

  // Concept break-even interval
  assert.equal(out.competitiveRanges[0].breakEven.low, 2);
  assert.equal(out.competitiveRanges[0].breakEvenInterval.low.lo, 2);

  // Scenario break-even
  const alphaScenario = out.scenarioBreakEvens.find(s => s.role === 'alpha' && s.axis === 'corridor-speed');
  assert.equal(alphaScenario.competitiveAtBase, true);
  assert.equal(alphaScenario.breakEven.low, 0.3);
  assert.equal(alphaScenario.breakEvenInterval.low.lo, 0.3);

  // Control: beta is not competitive at base, overtakes at 0.3
  const betaScenario = out.scenarioBreakEvens.find(s => s.role === 'beta' && s.axis === 'corridor-speed');
  assert.equal(betaScenario.competitiveAtBase, false);
  assert.equal(betaScenario.overtakes.low, 0.3);

  // Partner versatility
  assert.equal(out.partnerVersatility.referenceCandidate, 'beta');
  const alphaPv = out.partnerVersatility.candidates.find(c => c.id === 'alpha');
  assert.equal(alphaPv.byPartnerSet.weak.liftOverReference, -4);
  assert.equal(alphaPv.byPartnerSet.strong.liftOverReference, 20);
  assert.equal(alphaPv.liftSpread, 24);
  assert.equal(alphaPv.worstPartnerSet.id, 'weak');
});

test('seed_cast_from_answers emits strong-cycler and six default partner ecosystems including same-role', () => {
  const py = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
from seed_cast import seed_cast_from_answers
files = seed_cast_from_answers({'clock': {'robots_per_alliance': {'si': 3}}, 'limits': {}, 'supply': {'pieces': [{'term': 'ball'}]}, 'field': {'zones': [{'term': 'mid'}]}})
print(json.dumps({'keys': sorted(files.keys()), 'sameRole': files['partners/same-role.json']}))
`;
  const res = spawnSync(py, ['-B', '-c', script], {encoding: 'utf8', timeout: 10000});
  assert.equal(res.status, 0, res.stderr);
  const data = JSON.parse(res.stdout);
  for (const expected of [
    'bots/strong-cycler.json',
    'partners/weak.json',
    'partners/mid.json',
    'partners/strong.json',
    'partners/mixed.json',
    'partners/ferry.json',
    'partners/same-role.json',
  ]) {
    assert.ok(data.keys.includes(expected), `Missing ${expected}`);
  }
  assert.equal(data.sameRole.sameAsFocal, true);
});
