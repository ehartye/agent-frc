/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {trial} from '../scripts/historical-benchmark.mjs';

const sources = ['https://example.org/fixture'];
function fixture() {
  return {schema: 'historical-benchmark/v1', mechanismTypes: ['hinge', 'slide'], cases: [{
    id: 'c01', season: 9000, before: 8999, job: 'arm', piece: 'sample', task: {rise_m: 1},
    constraint: 'short path', tolerances: {rise_m: 0.1},
    rankings: {piece: [{id: '8998-example', name: 'Old lift', season: 8998, types: ['slide'], sources, score: 'secret'}]},
    outcome: {id: '9000-hidden', types: ['slide'], sources}, notes: 'secret'
  }]};
}
const reply = (arm, type) => ({arm, decisions: [{id: 'c01', concept: [type], confidence: 0.8, trade: 'stroke vs width',
  preliminary: {type, confidence: 0.5, risk: 'binding', test: 'complete 5 loaded strokes'}}]});

test('all unaided decisions precede older examples and both arms precede adjudication', () => {
  const run = trial(fixture());
  assert.doesNotMatch(JSON.stringify(run.next().value), /secret|hidden|Old lift|example/);
  const assisted = run.next(reply('unaided', 'hinge')).value;
  assert.doesNotMatch(JSON.stringify(assisted), /secret|hidden/);
  assert.equal(assisted.cases[0].examples[0].name, 'Old lift');
  const answer = reply('assisted', 'slide');
  answer.decisions[0].concept.unshift('hinge');
  const {done, value} = run.next(answer);
  assert.ok(done);
  assert.equal(value.rows[0].assisted.rank, 2);
  assert.equal(value.conceptual.unaided.confidentMisses, 1);
  assert.equal(value.conceptual.gained, 1);
  assert.equal(value.preliminary.changed, 1);
  assert.equal(value.preliminary.rateDelta, 1);
  assert.equal(value.preliminary.assisted.brier, 0.25);
});

test('a reordered shortlist need not change coverage or the final choice', () => {
  const run = trial(fixture());
  run.next();
  const one = reply('unaided', 'slide'), two = reply('assisted', 'slide');
  one.decisions[0].concept.push('hinge');
  two.decisions[0].concept.unshift('hinge');
  run.next(one);
  const {conceptual, preliminary} = run.next(two).value;
  assert.equal(conceptual.changed, 1);
  assert.equal(conceptual.gained + conceptual.lost + preliminary.changed, 0);
});

test('cutoff applies even when stricter than holdout, evidence and task cannot smuggle results', () => {
  for (const change of [
    c => c.before = 9001, c => c.rankings.piece[0].season++, c => c.rankings.piece[0].id = '9000-new',
    c => c.task.answer = 'slide', c => c.tolerances.rise_m = 'hidden'
  ]) {
    const report = fixture();
    change(report.cases[0]);
    assert.throws(() => trial(report).next());
  }
});

test('incomplete pairs, invented families and unsupported preliminary selections cannot score', () => {
  for (const bad of [reply('assisted', 'slide'), reply('unaided', 'other'), {arm: 'unaided', decisions: []},
    {arm: 'unaided', decisions: [{...reply('unaided','slide').decisions[0], concept: ['hinge']}]}]) {
    const run = trial(fixture());
    run.next();
    assert.throws(() => run.next(bad));
  }
  const report = fixture();
  report.cases[0].outcome.sources = [];
  const run = trial(report);
  run.next();
  run.next(reply('unaided', 'slide'));
  assert.throws(() => run.next(reply('assisted', 'slide')), /evidence/);
});
