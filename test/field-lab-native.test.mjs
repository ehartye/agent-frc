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

test('a staffed floor entry keeps its identity through staging, passage and landing', async () => {
  const {createFieldLabGame} = await import('../scripts/field-lab-physics.mjs');
  const key = 'thing.rack blue 1', opening = 'thing.slot blue 1', field = 'zone.floor none 1';
  const boundary = [[0,-2], [4,-2], [4,2], [0,2]];
  const piece = 'piece.ball', id = 'thing.rack/blue/1/1';
  const entry = {route:'route.rack-to-floor', actor:'thing.operator', actorAlliance:'BLUE', opening, field,
    basis:'Test input', windows:[[0,5]], stagedAt:[[-.5,0,1]], releases:[{t:1, at:[-.1,0,1], velocityMPerS:[1,0,0]}]};
  const scenario = {ground:'thing.carpet none 1', targets:[], supplies:[{key}]};
  const bindings = {supplies:[{key,piece,alliance:null,entry}], phases:[{start:0}], passages:{},
    pieces:{[piece]:{radius:.05,mass:.2}}, items:{
      [key]:{kind:'SHAPE'},
      [opening]:{kind:'OPENING', outline:[[0,-.5,.8],[0,.5,.8],[0,.5,1.2],[0,-.5,1.2]], through:[1,0,0]},
      [field]:{kind:'SHAPE',pieces:[{plan:boundary}]},
    }};
  const physics = createFieldLabGame({scenario, geometry:{boundary}, geom:{boundary}, bindings}, {});
  const sim = {robots:[],game:physics.start([])};
  assert.deepEqual(physics.observe(sim,0).pieces[id].at,[-.5,0,1]);
  assert.equal(sim.game.motion.pieces.length,0);
  assert.equal(physics.nextEvent(sim),1);
  assert.deepEqual(physics.observe(sim,1).pieces[id].at,[-.1,0,1]);
  assert.equal(sim.game.staged.length,0);
  assert.deepEqual(physics.observe(sim,1.1).events,[{key:opening,piece:id,at:1.1}]);
  const landing = physics.nextEvent(sim);
  assert.ok(landing>1.1 && landing<1.5);
  assert.equal(physics.observe(sim,landing).pieces[id].borne_by,scenario.ground);
  assert.deepEqual(sim.game.motion.pieces.map(row=>[row.id,row.station,row.v]),[[id,key,[1,0]]]);
  assert.deepEqual(sim.game.events.map(event=>event.operation),['staff-release','staff-passage','landed']);
  assert.equal(physics.nextEvent(sim),Infinity);

  entry.releases[0].velocityMPerS = [-1,0,0];
  assert.throws(()=>physics.start([]),/cross its native opening/);
  entry.releases[0].velocityMPerS = [1,0,0];
  entry.windows = [[0,1.05]];
  assert.throws(()=>physics.start([]),/permitted window/);
});

test('a compound scoring entry reports its actual crossing and leaves detection and return open', async () => {
  const {createFieldLabGame} = await import('../scripts/field-lab-physics.mjs');
  const key = 'thing.opening blue 1', detector = 'thing.detector';
  const boundary = [[-2,-2], [4,-2], [4,2], [-2,2]];
  const piece = 'piece.ball', id = 'supply.preload/B1/1';
  const scenario = {ground:'thing.carpet none 1', targets:[key], supplies:[]};
  const bindings = {supplies:[], phases:[{start:0}], pieces:{[piece]:{radius:.05,mass:.2}},
    preloads:[{supply:'supply.preload', robot:'B1', count:1, piece, alliance:null}],
    returns:[{from:key, to:'zone.stock blue 1', pieces:[piece], afterS:1, windows:[[0,5]]}],
    passages:{[key]:[detector]},
    items:{[key]:{kind:'OPENING', outline:[[0,-1,0],[0,1,0],[0,1,2],[0,-1,2]], through:[1,0,0]}}};
  const physics = createFieldLabGame({scenario, geometry:{boundary}, geom:{boundary}, bindings}, {});
  const robot={id:'B1',p:[-.1,0],capacity:1};
  const sim = {robots:[robot],phaseIndex:0,game:physics.start([robot])};
  physics.apply(sim,robot,{operation:'attempt',station:key,launch:{heightM:1,velocityMPerS:[1,0,0]}},0);
  assert.equal(physics.nextEvent(sim),.1);
  const observation=physics.observe(sim,.1);
  assert.deepEqual(observation.events,[{key,piece:id,at:.1,robot:'B1',direction:'FORWARD'}]);
  assert.equal(observation.cutoff,true);
  assert.deepEqual(observation.pieces[id],{kind:piece,alliance:null,at:[0,0,1-9.80665*.1**2/2]});
  assert.equal(sim.game.events.at(-2).operation,'entry');
  assert.ok(sim.game.physicalOpen[0].reason.includes(detector));
  assert.deepEqual(sim.game.returns,[]);
  assert.equal(physics.nextEvent(sim),Infinity);
  assert.deepEqual(physics.observe(sim,.2).events,[]);
});
