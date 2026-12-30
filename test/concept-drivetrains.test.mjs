/** @lane merge
 * @subject scripts/concept-bot.mjs
 * @subject scripts/concept-study.mjs
 * @subject scripts/concept-limit-screen.mjs
 * @subject scripts/concept_rehearsal.py
 * @subject scripts/concept-tournament.mjs
 * @subject scripts/concept-results-page.mjs
 * @subject scripts/seed_cast.py
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  DRIVE_TYPES,
  VALIDITY,
  canonicalDriveType,
  compileConceptBot,
  toSI,
  validateConceptBot,
} from '../scripts/concept-bot.mjs';
import {expandConceptStudy, sweepableQuantities} from '../scripts/concept-study.mjs';
import {drivetrainAdvisoriesFor} from '../scripts/concept-limit-screen.mjs';
import {betterDirection, costSignals} from '../scripts/concept-tournament.mjs';
import {resultsPage} from '../scripts/concept-results-page.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const turret = JSON.parse(readFileSync(new URL('../examples/concept-bots/turret-shooter.json', import.meta.url), 'utf8'));
const fixed = JSON.parse(readFileSync(new URL('../examples/concept-bots/fixed-shooter.json', import.meta.url), 'utf8'));
const edit = (doc, fn) => {
  const copy = structuredClone(doc);
  fn(copy);
  return copy;
};

test('drive.type defaults to swerve, expands supported enum, and maps tank alias to differential', () => {
  // Failure caught: omitted drive.type rejected or tank fails to canonicalize to differential.
  assert.deepEqual([...DRIVE_TYPES], ['swerve', 'differential', 'tank', 'mecanum', 'other']);
  assert.equal(canonicalDriveType('tank'), 'differential');
  assert.equal(canonicalDriveType('differential'), 'differential');
  assert.equal(canonicalDriveType('swerve'), 'swerve');
  assert.equal(canonicalDriveType('mecanum'), 'mecanum');
  assert.equal(canonicalDriveType('other'), 'other');

  const omitted = edit(turret, d => { delete d.drive.type; });
  assert.equal(validateConceptBot(omitted), omitted);
  const compiledDefault = compileConceptBot(omitted);
  assert.equal(compiledDefault.concept.drive.type, 'swerve');
  assert.equal(compiledDefault.concept.drive.strafeSpeed, compiledDefault.concept.drive.topSpeed);

  for (const dt of ['swerve', 'differential', 'tank', 'mecanum', 'other']) {
    const doc = edit(turret, d => { d.drive.type = dt; });
    assert.equal(validateConceptBot(doc), doc);
    assert.equal(compileConceptBot(doc).concept.drive.type, dt);
  }

  // Failing control: unknown drive type must be rejected naming drive.type.
  assert.throws(() => validateConceptBot(edit(turret, d => { d.drive.type = 'omni'; })), /drive\.type/);
});

test('drive.strafeSpeed enforces type gating and compiles expected defaults across all drivetrains', () => {
  // Failure caught: strafeSpeed silently accepted on swerve/differential/tank or wrong mecanum default.
  assert.deepEqual(VALIDITY['drive.strafeSpeed'], [0.0254, 12.7]);
  const topSi = toSI(180, 'drive.topSpeed', 'in/s');

  assert.equal(compileConceptBot(edit(turret, d => { d.drive.type = 'swerve'; })).concept.drive.strafeSpeed, topSi);
  assert.equal(compileConceptBot(edit(turret, d => { d.drive.type = 'other'; })).concept.drive.strafeSpeed, topSi);
  assert.equal(compileConceptBot(edit(turret, d => { d.drive.type = 'differential'; })).concept.drive.strafeSpeed, 0);
  assert.equal(compileConceptBot(edit(turret, d => { d.drive.type = 'tank'; })).concept.drive.strafeSpeed, 0);

  const mecDefault = compileConceptBot(edit(turret, d => { d.drive.type = 'mecanum'; })).concept.drive;
  assert.equal(mecDefault.strafeSpeed, Number((0.8 * topSi).toPrecision(12)));

  const mecCustom = edit(turret, d => {
    d.drive.type = 'mecanum';
    d.drive.strafeSpeed = {value: 100, unit: 'in/s', label: 'assumed', basis: 'Measured roller crab speed.'};
  });
  assert.equal(compileConceptBot(mecCustom).concept.drive.strafeSpeed, toSI(100, 'drive.strafeSpeed', 'in/s'));

  const otherCustom = edit(turret, d => {
    d.drive.type = 'other';
    d.drive.strafeSpeed = {value: 3.0, unit: 'm/s', label: 'assumed', basis: 'Custom drive lateral estimate.'};
  });
  assert.equal(compileConceptBot(otherCustom).concept.drive.strafeSpeed, 3.0);

  // Failing controls: strafeSpeed rejected on swerve, differential, and tank; out-of-bounds rejected on mecanum.
  for (const disallowed of ['swerve', 'differential', 'tank']) {
    const bad = edit(turret, d => {
      d.drive.type = disallowed;
      d.drive.strafeSpeed = {value: 2.0, unit: 'm/s', label: 'assumed', basis: 'Should fail.'};
    });
    assert.throws(() => validateConceptBot(bad), /drive\.strafeSpeed/);
  }
  const tooFast = edit(turret, d => {
    d.drive.type = 'mecanum';
    d.drive.strafeSpeed = {value: 20.0, unit: 'm/s', label: 'assumed', basis: 'Exceeds validity.'};
  });
  assert.throws(() => validateConceptBot(tooFast), /drive\.strafeSpeed/);
});

test('concept-study sweeps /drive/strafeSpeed/value only when authored and betterDirection is higher', () => {
  // Failure caught: authored strafeSpeed missing from sweepableQuantities or missing betterDirection.
  assert.equal(betterDirection('/drive/strafeSpeed/value'), 'higher');

  // Control: omitted strafeSpeed is not swept.
  const withoutStrafe = edit(turret, d => { d.drive.type = 'mecanum'; });
  assert.equal(sweepableQuantities(withoutStrafe).some(q => q.pointer === '/drive/strafeSpeed/value'), false);

  const withStrafe = edit(turret, d => {
    d.drive.type = 'mecanum';
    d.drive.strafeSpeed = {value: 3.0, unit: 'm/s', label: 'assumed', basis: 'Crabbing speed estimate.'};
  });
  const swept = sweepableQuantities(withStrafe);
  assert.equal(swept.some(q => q.pointer === '/drive/strafeSpeed/value'), true);

  const study = {
    roles: [{id: 'mec', basis: 'Invented mecanum candidate', concept: {file: 'mec.json'}, program: []}],
    conceptSweeps: {defaults: false, axes: {mec: [{pointer: '/drive/strafeSpeed/value', values: [2.0, 3.0, 4.0]}]}},
  };
  const expanded = expandConceptStudy(study, {mec: withStrafe});
  assert.deepEqual(
    expanded.variants.map(v => v.id),
    ['mec@/drive/strafeSpeed/value=2', 'mec@/drive/strafeSpeed/value=4'],
  );
  assert.equal(expanded.variants[0].document.drive.strafeSpeed.value, 2.0);
});

test('drivetrain advisories fire for side-face tank/differential, other, and mecanum in JS and Python', () => {
  // Failure caught: missing non-blocking advisory for side-face tank, mecanum physics3d, or other fallback.
  const tankSideInput = edit(fixed, d => {
    d.drive.type = 'tank';
    d.inputs[0].face = 'left';
  });
  const advTankIn = drivetrainAdvisoriesFor(tankSideInput);
  assert.ok(advTankIn.some(a => a.code === 'nonholonomic_side_input' && a.face === 'left'));

  const diffSideFixedOut = edit(fixed, d => {
    d.drive.type = 'differential';
    d.outputs[0].face = 'right';
  });
  const advDiffOut = drivetrainAdvisoriesFor(diffSideFixedOut);
  assert.ok(advDiffOut.some(a => a.code === 'nonholonomic_side_output' && a.face === 'right'));

  // Controls: front/back differential, turreted side output, and swerve side input emit zero advisories.
  assert.deepEqual(drivetrainAdvisoriesFor(edit(fixed, d => { d.drive.type = 'differential'; })), []);
  assert.deepEqual(drivetrainAdvisoriesFor(edit(turret, d => { d.drive.type = 'tank'; d.outputs[0].face = 'left'; })), []);
  assert.deepEqual(drivetrainAdvisoriesFor(edit(fixed, d => { d.drive.type = 'swerve'; d.inputs[0].face = 'right'; })), []);

  const advOther = drivetrainAdvisoriesFor(edit(fixed, d => { d.drive.type = 'other'; }));
  assert.ok(advOther.some(a => a.code === 'other_drive_holonomic_fallback' && /holonomic/i.test(a.message)));

  const advMec = drivetrainAdvisoriesFor(edit(fixed, d => { d.drive.type = 'mecanum'; }));
  assert.ok(advMec.some(a => a.code === 'mecanum_physics3d_check' && /physics3d/i.test(a.message) && /ramp/i.test(a.message)));

  // Parity check against Python helper in scripts/concept_rehearsal.py.
  const pyScript = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
from concept_rehearsal import drivetrain_advisories_for_raw, format_behavior_timeline_text
cases = json.loads(sys.stdin.read())
out = {k: drivetrain_advisories_for_raw(v, robot_id='B1') for k, v in cases.items()}
text = format_behavior_timeline_text({'scenarioId': 's', 'durationS': 10, 'drivetrainAdvisories': out['mecanum'], 'timeline': []})
print(json.dumps({'out': out, 'text': text}))
`;
  const pyRes = spawnSync(PY, ['-B', '-c', pyScript], {
    input: JSON.stringify({
      tankIn: tankSideInput,
      diffOut: diffSideFixedOut,
      diffFront: edit(fixed, d => { d.drive.type = 'differential'; }),
      tankTurret: edit(turret, d => { d.drive.type = 'tank'; d.outputs[0].face = 'left'; }),
      other: edit(fixed, d => { d.drive.type = 'other'; }),
      mecanum: edit(fixed, d => { d.drive.type = 'mecanum'; }),
    }),
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(pyRes.status, 0, pyRes.stderr);
  const pyData = JSON.parse(pyRes.stdout);
  assert.ok(pyData.out.tankIn.some(a => a.code === 'nonholonomic_side_input' && a.robot === 'B1'));
  assert.ok(pyData.out.diffOut.some(a => a.code === 'nonholonomic_side_output' && a.robot === 'B1'));
  assert.deepEqual(pyData.out.diffFront, []);
  assert.deepEqual(pyData.out.tankTurret, []);
  assert.ok(pyData.out.other.some(a => a.code === 'other_drive_holonomic_fallback'));
  assert.ok(pyData.out.mecanum.some(a => a.code === 'mecanum_physics3d_check'));
  assert.match(pyData.text, /\[ADVISORY\] B1 mecanum_physics3d_check:/);
});

test('costSignals records driveType and resultsPage renders a compact Drive column', () => {
  // Failure caught: costSignals omits driveType or resultsPage hides non-swerve drivetrain badges.
  assert.equal(costSignals(edit(turret, d => { delete d.drive.type; })).driveType, 'swerve');
  assert.equal(costSignals(edit(turret, d => { d.drive.type = 'tank'; })).driveType, 'tank');
  assert.equal(costSignals(edit(turret, d => { d.drive.type = 'mecanum'; })).driveType, 'mecanum');
  assert.equal(costSignals(edit(turret, d => { d.drive.type = 'other'; })).driveType, 'other');

  const html = resultsPage({
    study: {file: 'drivetrain-study.json'},
    side: 'blue',
    plannedMatches: 6,
    leaderDecidedBy: 'meanMargin',
    ranking: [
      {rank: 1, id: 'swerve-bot', concept: 's1', meanMargin: 10, worstMargin: 8, maximumRegret: 0, featureCount: 3, pareto: true, costSignals: costSignals(turret)},
      {rank: 2, id: 'tank-bot', concept: 't1', meanMargin: 7, worstMargin: 5, maximumRegret: 3, featureCount: 2, pareto: false, costSignals: costSignals(edit(fixed, d => { d.drive.type = 'tank'; }))},
      {rank: 3, id: 'mec-bot', concept: 'm1', meanMargin: 6, worstMargin: 4, maximumRegret: 4, featureCount: 2, pareto: false, costSignals: costSignals(edit(fixed, d => { d.drive.type = 'mecanum'; }))},
    ],
    contexts: [],
    fragility: {fragile: false, flips: []},
    competitiveRanges: [],
  });
  assert.match(html, /<th>Drive<\/th>/);
  assert.match(html, /<span class="drive-label">swerve<\/span>/);
  assert.match(html, /<span class="drive-pill drive-pill--tank" data-drive="tank">tank<\/span>/);
  assert.match(html, /<span class="drive-pill drive-pill--mecanum" data-drive="mecanum">mecanum<\/span>/);
});

test('seed_cast.py defaults to swerve and accepts --drive-type tank, differential, and mecanum', () => {
  // Failure caught: seed_cast drops swerve default or ignores --drive-type flag.
  const pyScript = `
import argparse, json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
from seed_cast import seed_cast_from_answers
answers = {'clock': {'robots_per_alliance': {'si': 3}}, 'limits': {}, 'supply': {'pieces': [{'term': 'ball'}]}, 'field': {'zones': [{'term': 'mid'}]}}
out = {
  'default': seed_cast_from_answers(answers)['bots/median-cycler.json']['drive']['type'],
  'tank': seed_cast_from_answers(answers, drive_type='tank')['bots/median-cycler.json']['drive']['type'],
  'differential': seed_cast_from_answers(answers, drive_type='differential')['bots/kit-workhorse.json']['drive']['type'],
  'mecanum': seed_cast_from_answers(answers, drive_type='mecanum')['bots/strong-cycler.json']['drive']['type'],
}
print(json.dumps(out))
`;
  const res = spawnSync(PY, ['-B', '-c', pyScript], {encoding: 'utf8', timeout: 10000});
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), {
    default: 'swerve',
    tank: 'tank',
    differential: 'differential',
    mecanum: 'mecanum',
  });

  // Failing control: invalid --drive-type rejected cleanly by CLI parser.
  const badCli = spawnSync(PY, ['-B', path.join(ROOT, 'scripts', 'seed_cast.py'), '--season', 'example', '--out-dir', 'unused', '--drive-type', 'hovercraft'], {
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.notEqual(badCli.status, 0);
  assert.match(badCli.stderr, /invalid choice/i);
});
