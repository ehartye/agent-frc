/** @lane merge */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const kickoff = fileURLToPath(new URL('../scripts/kickoff.mjs', import.meta.url));
const selection = {level: 'QUALIFICATION', events: []};
const roof = {other: 'thing.beam blue 1', kind: 'SUPPORT', part: 'ROBOT'};
const platform = {other: 'thing.carpet none 1', kind: 'CONTACT', part: 'BUMPERS'};
const robot = {alliance: 'BLUE', slot: 1, parts: {}, touches: [roof, platform]};

function referee(readings, respond) {
  const calls = [];
  const schedule = {times: [0, .075, .1], horizon: .1,
    readings: readings.map(reading => ({reading, match_end: .05}))};
  return {calls, begin(args) {
    assert.deepEqual(args, selection);
    return {
      observationSchedule: () => schedule,
      step(snapshot) {
        calls.push(snapshot);
        return {t: snapshot.t, readings: readings.map(reading => ({
          reading, changes: respond(snapshot.t, reading), violations: []
        }))};
      },
      end: () => ({readings: readings.map(reading => ({reading, credits: []}))})
    };
  }};
}

test('the normal Kickoff command exposes the native project scenario launch', () => {
  const result = spawnSync(process.execPath, [kickoff, '--help'], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--scenario.*--no-open/);
});

test('observation keeps support distinct from contact and reports its withdrawal', async () => {
  const {createRefereeSession} = await import('../scripts/field-lab-referee.mjs');
  const instance = referee([null], () => []);
  const session = createRefereeSession(instance, selection);
  session.report({t: 0, robots: {B1: robot}, pieces: {}});
  session.report({t: .05, robots: {B1: robot}, pieces: {}});
  session.report({t: .075, robots: {B1: {...robot, touches: [platform]}}, pieces: {}});
  session.report({t: .1, robots: {B1: {...robot, touches: [platform]}}, pieces: {}});
  assert.deepEqual(instance.calls, [
    {t: 0, robots: {B1: robot}, pieces: {}},
    {t: .075, robots: {B1: {...robot, touches: [platform]}}},
    {t: .1}
  ]);
  assert.deepEqual(session.finish().modeledReading, null);
});

test('divergent changes require a modeled reading and apply from the next motion tick', async () => {
  const {createRefereeSession} = await import('../scripts/field-lab-referee.mjs');
  const change = {state: 'ach.enabled', holder: 'BLUE', change: 'BEGIN', at: .075};
  const changed = (t, reading) => t === .075 && reading === 'assisted' ? [change] : [];
  const snapshot = t => ({t, robots: {B1: robot}, pieces: {}});
  const missing = createRefereeSession(referee(['observed', 'assisted'], changed), selection);
  missing.report(snapshot(0));
  assert.throws(() => missing.report(snapshot(.075)), /choose.*modeled reading/i);

  const chosen = createRefereeSession(referee(['observed', 'assisted'], changed), selection, 'assisted');
  chosen.report(snapshot(0));
  chosen.startTick(.075);
  chosen.report(snapshot(.075));
  assert.equal(chosen.state('ach.enabled', 'BLUE'), false);
  chosen.startTick(.1);
  assert.equal(chosen.state('ach.enabled', 'BLUE'), true);
  chosen.report(snapshot(.1));
  assert.deepEqual(chosen.finish().conditionalReadings, ['observed']);
});


test('an event at an exact scheduled instant is reported once with the native field copy', async () => {
  const {createRefereeSession} = await import('../scripts/field-lab-referee.mjs');
  const instance = referee([null], () => []);
  const session = createRefereeSession(instance, selection);
  session.report({t: 0, robots: {B1: robot}, pieces: {}});
  const event = {key: 'thing.opening red 2', piece: 'p1', robot: 'B1', at: .075};
  const piece = {kind: 'piece.round', alliance: null, at: [4, -1, 2]};
  session.report({t: .075, robots: {B1: robot}, pieces: {p1: piece}, events: [event]});
  session.report({t: .1, robots: {B1: robot}, pieces: {}});
  piece.at[0] = 20;
  const {frames} = session.finish();
  assert.deepEqual(frames.slice(1), [
    {t: .075, pieces: {p1: {...piece, at: [4,-1,2]}}, events: [event]},
    {t: .1, pieces: {p1: null}}
  ]);
});
