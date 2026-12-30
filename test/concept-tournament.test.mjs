/** @lane merge
 * @subject scripts/concept-tournament.mjs
 * @subject scripts/concept-study-kernel.mjs
 * @subject scripts/concept_study_eval.py
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import * as tournament from '../scripts/concept-tournament.mjs';
import * as select from '../scripts/concept-select.mjs';
import {sweepableQuantities} from '../scripts/concept-study.mjs';

const read=rel=>JSON.parse(readFileSync(new URL(rel,import.meta.url),'utf8'));

// A hand-built tournament with known margins: three base candidates over two contexts, and one-at-a-time variants.
// A: 8, 6 (mean 7, worst 6). B: 10, 4 (mean 7, worst 4), heavier and with more features. C: 2, 0 (mean 1), lightest.
const transfer='/storage/transferTime/value',speed='/drive/topSpeed/value';
function fixture(label='assumed'){
  const margins={A:[8,6],B:[10,4],C:[2,0],
    ['A@'+transfer+'=0.5']:[9,9],['A@'+transfer+'=0.75']:[8,8],['A@'+transfer+'=1.25']:[6.5,6.5],['A@'+transfer+'=1.5']:[5,5],
    ['C@'+speed+'=2']:[7.5,7.5]};
  const contexts=[{id:'one'},{id:'two'}];
  const cells=Object.entries(margins).flatMap(([role,m])=>contexts.map((c,i)=>({role,context:c.id,margin:m[i]})));
  const variant=(baseRole,pointer,value,status='ok')=>({id:baseRole+'@'+pointer+'='+value,baseRole,pointer,value,status,
    ...(status==='ok'?{}:{error:'outside its validity range'})});
  return {
    baseRoles:[{id:'A'},{id:'B'},{id:'C'}],contexts,cells,
    axes:[{baseRole:'A',pointer:transfer,label,base:1,values:[0.5,0.75,1,1.25,1.5]},
      {baseRole:'C',pointer:speed,label,base:1,values:[0.5,1,2]}],
    variants:[variant('A',transfer,0.5),variant('A',transfer,0.75),variant('A',transfer,1.25),variant('A',transfer,1.5),
      variant('C',speed,0.5,'invalid'),variant('C',speed,2)],
    signals:{
      A:{driveType:'swerve',massLbMax:100,inputPorts:1,outputPorts:1,ranged:false,turret:false,adjustableElevation:false,firesWhileMoving:false,assumedShare:0.5},
      B:{driveType:'swerve',massLbMax:120,inputPorts:1,outputPorts:1,ranged:true,turret:true,adjustableElevation:true,firesWhileMoving:true,assumedShare:0.9},
      C:{driveType:'swerve',massLbMax:80,inputPorts:1,outputPorts:1,ranged:false,turret:false,adjustableElevation:false,firesWhileMoving:false,assumedShare:0.5}}
  };
}

test('ranking orders base candidates by mean, then worst margin, with base-only regret, cost signals and Pareto flags',()=>{
  const result=tournament.analyzeTournament(fixture());
  assert.deepEqual(result.ranking.map(r=>[r.id,r.rank,r.meanMargin,r.worstMargin,r.maximumRegret]),
    [['A',1,7,6,2],['B',2,7,4,2],['C',3,1,0,8]]);
  assert.equal(result.leaderDecidedBy,'worstMargin');
  assert.deepEqual(result.ranking.map(r=>[r.id,r.featureCount,r.pareto]),[['A',2,true],['B',5,false],['C',2,true]]);
  assert.deepEqual(result.ranking.find(r=>r.id==='B').costSignals,fixture().signals.B);
  assert.deepEqual(result.invalidVariants,[{id:'C@'+speed+'=0.5',baseRole:'C',pointer:speed,value:0.5,error:'outside its validity range'}]);
});

test('fragility lists each assumed variant that would change the leader; the same sweep of observed values is not fragile',()=>{
  const fragile=tournament.analyzeTournament(fixture()).fragility;
  assert.equal(fragile.fragile,true);
  assert.deepEqual(fragile.flips,[
    {variant:'A@'+transfer+'=1.25',pointer:transfer,value:1.25,newLeader:'B'},
    {variant:'A@'+transfer+'=1.5',pointer:transfer,value:1.5,newLeader:'B'},
    {variant:'C@'+speed+'=2',pointer:speed,value:2,newLeader:'C'}]);
  assert.deepEqual(tournament.analyzeTournament(fixture('observed')).fragility,{fragile:false,flips:[]});
});

test('a competitive range ends at a found break-even on one side and the sweep end on the other, held at base',()=>{
  const ranges=tournament.analyzeTournament(fixture()).competitiveRanges;
  const leader=ranges.find(r=>r.role==='A'&&r.pointer===transfer);
  assert.equal(leader.runnerUp,'B');
  assert.deepEqual(leader.range,[0.5,1]);
  assert.deepEqual(leader.breakEven,{low:null,high:1.25});
  assert.equal(leader.heldAtBase,true);
  assert.match(leader.statement,/held at their base values/);
  // C is not competitive at its base value; it reports where it would overtake the leader. Its invalid value is not played.
  const trailing=ranges.find(r=>r.role==='C'&&r.pointer===speed);
  assert.equal(trailing.runnerUp,'A');
  assert.equal(trailing.range,null);
  assert.deepEqual(trailing.overtakes,{low:null,high:2});
  assert.deepEqual(trailing.margins.map(m=>m.value),[1,2]);
});

test('every sweepable quantity has a fixed better direction',()=>{
  const higher=['topSpeed','accel','rotation','successFraction','capacity'],lower=['secondsPerPiece','transferTime','climbTime'];
  for(const id of ['turret-shooter','fixed-shooter','front-intake-placer'])
    for(const {pointer} of sweepableQuantities(read('../examples/concept-bots/'+id+'.json'))){
      const field=pointer.includes('/capacity/')?'capacity':pointer.split('/').at(-2);
      assert.equal(tournament.betterDirection(pointer),higher.includes(field)?'higher':lower.includes(field)?'lower':'unlisted',pointer);
    }
  assert.equal(tournament.betterDirection('/endgame/climbTime/value'),'lower');
  assert.throws(()=>tournament.betterDirection('/body/frameLength/value'),/frameLength/);
});

test('the tournament refuses legacy planar alliance-study@1 and profile studies before writing results', async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'concept-tournament-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const study=path.join(dir,'study.json'), output=path.join(dir,'result.json'), errors=[];
  writeFileSync(study,JSON.stringify({schema:'agent-frc/alliance-study@1',profile:{file:'old.json'}}));
  assert.equal(await tournament.main([study,'--out',output],{error:message=>errors.push(message)}),2);
  assert.match(errors.join(' '),/concept-study@2/);
  assert.equal(existsSync(output),false);
});

const PYTHON = process.env.PYTHON || 'python';
function hasKernelYard() {
  const probe = spawnSync(PYTHON, ['-c', 'import frc_design_kernel.trials.concept_kinematic, game_model, tests.game_model.referee_yard'], {encoding:'utf8'});
  return probe.status === 0;
}

test('concept:study evaluates concept-study@2 on the kernel solver and feeds concept:select', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !hasKernelYard() && 'installed frc_design_kernel + referee_yard fixture not available',
}, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'kernel-concept-study-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const prep = spawnSync(PYTHON, ['-c', `
import json
from pathlib import Path
from game_model import Season
from game_model.snapshots import write_snapshot
import tests.game_model.referee_yard as yard
out = Path(${JSON.stringify(root)})
base = yard.season()
frame = yard.Thing(id="thing.frame", label="frame", sources=yard.S, kind=yard.ThingKind.ROBOT_PART, belongs=yard.Belonging.EACH_ROBOT, copies=yard.NA, part_of=(yard.ROBOT,), roles=(yard.PartRole.PERIMETER,))
write_snapshot(Season(rows=(*base.rows.values(), frame)), out / "snapshot.json")
fdir = out / "field"
fdir.mkdir()
auth = yard.authored()
auth["items"].append({
    "of": "thing.goal-mouth", "alliance": "blue", "copy": 1, "kind": "opening",
    "source": {"cited": ["src.book"]},
    "outline": [[3.1, -0.4, 1.35], [3.9, -0.4, 1.35], [3.9, 0.4, 1.35], [3.1, 0.4, 1.35]],
    "through": [0.0, 0.0, -1.0],
})
(fdir / "authored.json").write_text(json.dumps(auth), encoding="utf-8")
(fdir / "extracted.json").write_text(json.dumps(yard.EXTRACTED), encoding="utf-8")
(out / "graph.json").write_text(json.dumps({
    "nodes": [{"id": "left", "x_m": -2.0, "y_m": 0.0, "region": "field"}, {"id": "right", "x_m": 2.5, "y_m": 0.0, "region": "field"}],
    "edges": [{"from": "left", "to": "right"}],
}), encoding="utf-8")
(out / "cycler.json").write_text(json.dumps({
    "format": 1, "label": "cycler",
    "arbiter": {"decision_interval_s": 0.25, "commitment_s": 0.4, "confirm_s": 1.0, "recovery_s": 0.8, "cooldown_s": 1.0},
    "stock_selector": {"module": "area-weighted", "areas": {"zone.yard blue 1": {"priority": 2.0, "max_route_m": 10.0}}},
    "behaviors": [{"module": "score_target", "priority": 3.0, "params": {"min_batch": 1}}, {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": 2}}],
}), encoding="utf-8")
`], {encoding: 'utf8'});
  assert.equal(prep.status, 0, prep.stderr);

  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const fastBot = JSON.parse(readFileSync(path.join(repoRoot, 'examples/concept-bots/turret-shooter.json'), 'utf8'));
  fastBot.mass = {min: 90, max: 105, unit: 'lb', label: 'assumed', basis: 'Fast shooter estimate.'};
  const slowBot = JSON.parse(readFileSync(path.join(repoRoot, 'examples/concept-bots/fixed-shooter.json'), 'utf8'));
  slowBot.mass = {min: 85, max: 100, unit: 'lb', label: 'assumed', basis: 'Fixed shooter estimate.'};
  const fastBytes = Buffer.from(JSON.stringify(fastBot, null, 2) + '\n');
  const slowBytes = Buffer.from(JSON.stringify(slowBot, null, 2) + '\n');
  mkdirSync(path.join(root, 'concepts'), {recursive: true});
  writeFileSync(path.join(root, 'concepts/fast.json'), fastBytes);
  writeFileSync(path.join(root, 'concepts/slow.json'), slowBytes);

  writeFileSync(path.join(root, 'scenario.json'), JSON.stringify({
    id: 'yard-study', title: 'Yard Study', scope: 'solo',
    seasonSnapshot: 'snapshot.json', fieldGeometryDir: 'field', corridorGraph: 'graph.json',
    nativeAreas: ['zone.yard blue 1'],
    robots: [{id: 'B1', alliance: 'BLUE', slot: 1, bot: 'concepts/fast.json', behavior: 'cycler.json', startXY: [1.2, 0.0], startYawRad: 0.0}],
    stock: [
      {id: 'o1', kind: 'piece.orb', at: [1.7, 0.0, 0.08], area: 'zone.yard blue 1'},
      {id: 'o2', kind: 'piece.orb', at: [2.0, 0.0, 0.08], area: 'zone.yard blue 1'},
      {id: 'o3', kind: 'piece.orb', at: [2.3, 0.0, 0.08], area: 'zone.yard blue 1'},
    ],
    scoringTargets: {BLUE: {openingKey: 'thing.goal-mouth blue 1', centerXYZ: [3.5, 0.0, 1.35], shootXY: [1.5, 0.0], returnXM: 1.7}},
  }));

  const studyFile = path.join(root, 'study.json');
  writeFileSync(studyFile, JSON.stringify({
    schema: 'agent-frc/concept-study@2',
    id: 'yard-concept-study',
    side: 'blue',
    mode: 'kinematic',
    seconds: 12,
    seeds: [1],
    roles: [
      {id: 'fast', basis: 'Turret candidate.', concept: {file: 'concepts/fast.json', sha256: sha(fastBytes)}},
      {id: 'slow', basis: 'Fixed shooter candidate.', concept: {file: 'concepts/slow.json', sha256: sha(slowBytes)}},
    ],
    contexts: [
      {id: 'open', basis: 'Open yard context.', scenario: 'scenario.json', slot: 1},
    ],
    conceptSweeps: {
      defaults: false,
      axes: {fast: [{pointer: '/drive/topSpeed/value', values: [120, 180, 240]}]},
    },
  }, null, 2));

  const resultsFile = path.join(root, 'runs/results.json');
  const htmlFile = path.join(root, 'runs/results.html');
  const logs = [], errs = [];
  const code = await tournament.main([studyFile, '--out', resultsFile, '--html', htmlFile, '--workers', '2'], {
    log: s => logs.push(s), error: s => errs.push(s),
  });
  assert.equal(code, 0, errs.join('\n'));
  const results = JSON.parse(readFileSync(resultsFile, 'utf8'));
  assert.equal(results.schema, 'agent-frc/concept-results@1');
  assert.equal(results.status, 'complete');
  assert.equal(results.ranking.length, 2);
  assert.equal(results.native.workers, 2);
  assert.ok(Array.isArray(results.native.openRefereeTests));
  assert.ok(Array.isArray(results.native.incompleteScoreNotes));
  assert.ok(results.ranking[0].seedSpread && typeof results.ranking[0].seedSpread.meanRange === 'number');
  assert.ok(existsSync(htmlFile));

  // Verify serial (--workers 1) matches parallel (--workers 2) deterministically
  const serialFile = path.join(root, 'runs/results-serial.json');
  assert.equal(await tournament.main([studyFile, '--out', serialFile, '--workers', '1'], {log: () => {}, error: s => errs.push(s)}), 0, errs.join('\n'));
  const serialResults = JSON.parse(readFileSync(serialFile, 'utf8'));
  assert.deepEqual(serialResults.ranking.map(r => [r.id, r.meanMargin]), results.ranking.map(r => [r.id, r.meanMargin]));

  // Verify openRefereeTests & incompleteScoreNotes render in the results page without blocking ranking
  const {resultsPage} = await import('../scripts/concept-results-page.mjs');
  const rendered = resultsPage({
    ...results,
    native: {
      ...results.native,
      openRefereeTests: [{test: 'ach.judge-only', fact: 'definition', missing: 'officials decide', trials: 2, ticks: 10}],
      incompleteScoreNotes: ['ach.bonus-rp (missing event kind)'],
    },
  });
  assert.match(rendered, /id="open-referee-tests"/);
  assert.match(rendered, /ach\.judge-only/);
  assert.match(rendered, /ach\.bonus-rp/);

  // Verify time-budget guard stops early when projected time exceeds budgetSeconds without --allow-long
  const stopped = await tournament.runTournament(studyFile, {workers: 1, allowLong: false, budgetSeconds: 0.0001, log: () => {}});
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.reason, 'time-budget');

  const selLogs = [], selErrs = [];
  const selCode = await select.main(
    ['runs/results.json', '--candidate', results.leader, '--basis', 'Leads kernel kinematic study.', '--out', 'sel'],
    {cwd: root, log: s => selLogs.push(s), error: s => selErrs.push(s)},
  );
  assert.equal(selCode, 0, selErrs.join('\n'));
  const selection = JSON.parse(readFileSync(path.join(root, 'sel/concept-selection.json'), 'utf8'));
  assert.equal(selection.selected, results.leader);
  assert.ok(selection.premises.some(p => p.id.endsWith('.massKg')));
});

test('resolveDefaultReplayMode prefers explicit overrides, defaults to physics3d when mujoco is available, and selectConsequentialTrials includes neighboring fallback seeds', () => {
  assert.equal(tournament.resolveDefaultReplayMode({replayMode: 'kinematic', probeFn: () => true}), 'kinematic');
  assert.equal(tournament.resolveDefaultReplayMode({studyDoc: {replayMode: 'kinematic'}, probeFn: () => true}), 'kinematic');
  assert.equal(tournament.resolveDefaultReplayMode({studyDoc: {mode: 'kinematic'}, probeFn: () => true}), 'physics3d');
  assert.equal(tournament.resolveDefaultReplayMode({studyDoc: {mode: 'kinematic'}, probeFn: () => false}), 'kinematic');

  const picks = tournament.selectConsequentialTrials({
    side: 'blue',
    contexts: [{id: 'base'}],
    ranking: [{id: 'cand-a', rank: 1}],
    comparison: {
      cells: [{
        role: 'cand-a',
        context: 'base',
        focal: {robotId: 'B1'},
        trials: [
          {seed: 1, score: {blue: 50, red: 60}},
          {seed: 2, score: {blue: 70, red: 60}},
          {seed: 3, score: {blue: 90, red: 60}},
          {seed: 4, score: {blue: 110, red: 60}},
        ],
      }],
    },
  });
  assert.equal(picks.length, 1);
  assert.equal(picks[0].seed, 3);
  assert.deepEqual(picks[0].fallbackTrials.map(t => t.seed), [4, 2, 1]);
});

test('extractPackFailureReason surfaces matchQc failures from stdout and pruneOrphanReplayArtifacts removes stale traces only', () => {
  const qcStdout = JSON.stringify({
    summary: {
      matchQc: {
        passed: false,
        failures: [{ code: 'robot_loop_without_progress', detail: 'B2 stalled within 0.25 m for 16.0 s' }],
      },
    },
  });
  assert.match(tournament.extractPackFailureReason(qcStdout, '', 1), /B2 stalled within 0\.25 m/);
  assert.equal(tournament.extractPackFailureReason(qcStdout, 'fatal stderr', 1), 'fatal stderr');
  assert.equal(tournament.extractPackFailureReason('', '', 2), 'exit code 2');

  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-prune-'));
  try {
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      runs: [
        { id: 'keep-s1', trace: 'keep-s1.trace.json', native: 'keep-s1.native.json' },
        { id: 'keep-gz', trace: 'keep-gz.trace.json.gz', native: 'keep-gz.native.json' },
      ],
    }));
    writeFileSync(path.join(dir, 'keep-s1.trace.json'), '{}');
    writeFileSync(path.join(dir, 'keep-s1.native.json'), '{}');
    writeFileSync(path.join(dir, 'keep-gz.trace.json.gz'), 'gz');
    writeFileSync(path.join(dir, 'keep-gz.trace.json'), '{}');
    writeFileSync(path.join(dir, 'keep-gz.native.json'), '{}');
    writeFileSync(path.join(dir, 'stale-old.trace.json'), '{}');
    writeFileSync(path.join(dir, 'stale-old.trace.json.gz'), 'gz');
    writeFileSync(path.join(dir, 'stale-old.native.json'), '{}');
    writeFileSync(path.join(dir, 'index.html'), '<html></html>');

    const pruned = tournament.pruneOrphanReplayArtifacts(dir).sort();
    assert.deepEqual(pruned, ['keep-gz.trace.json', 'stale-old.native.json', 'stale-old.trace.json', 'stale-old.trace.json.gz']);
    assert.equal(existsSync(path.join(dir, 'keep-s1.trace.json')), true);
    assert.equal(existsSync(path.join(dir, 'keep-s1.native.json')), true);
    assert.equal(existsSync(path.join(dir, 'keep-gz.trace.json.gz')), true);
    assert.equal(existsSync(path.join(dir, 'keep-gz.native.json')), true);
    assert.equal(existsSync(path.join(dir, 'keep-gz.trace.json')), false);
    assert.equal(existsSync(path.join(dir, 'index.html')), true);
    assert.equal(existsSync(path.join(dir, 'stale-old.trace.json')), false);
    assert.equal(existsSync(path.join(dir, 'stale-old.trace.json.gz')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('analyzeTournament supports single-role studies and selectConsequentialTrials packs all contexts with --pack-all-contexts', () => {
  // Catches TypeError when runnerUp is undefined on 1-role capability studies and verifies multi-context packing opt-in.
  const analysis = tournament.analyzeTournament({
    baseRoles: [{ id: 'solo-climber', concept: 'climber-bot' }],
    contexts: [{ id: 'level-1' }, { id: 'level-2' }],
    cells: [
      { role: 'solo-climber', context: 'level-1', margin: 15, meanRp: 1.0, score: { blue: 15, red: 0 }, trials: [{ seed: 1, score: { blue: 15, red: 0 } }] },
      { role: 'solo-climber', context: 'level-2', margin: 30, meanRp: 2.0, score: { blue: 30, red: 0 }, trials: [{ seed: 1, score: { blue: 30, red: 0 } }] },
    ],
    axes: [{ baseRole: 'solo-climber', pointer: '/endgame/climbTime/value', label: 'assumed', base: 4, values: [2, 4, 6] }],
    variants: [],
    signals: { 'solo-climber': { massLbMax: 100, inputPorts: 1, outputPorts: 1, ranged: true, turret: false, adjustableElevation: false, firesWhileMoving: false, assumedShare: 0.5 } },
  });
  assert.equal(analysis.leader, 'solo-climber');
  assert.equal(analysis.ranking[0].meanRp, 1.5);
  assert.deepEqual(analysis.competitiveRanges, []);

  const mockResults = {
    side: 'blue',
    ranking: analysis.ranking,
    contexts: [{ id: 'level-1' }, { id: 'level-2' }],
    comparison: {
      cells: [
        { role: 'solo-climber', context: 'level-1', focal: { robotId: 'B1' }, trials: [{ seed: 1, score: { blue: 15, red: 0 } }] },
        { role: 'solo-climber', context: 'level-2', focal: { robotId: 'B1' }, trials: [{ seed: 2, score: { blue: 30, red: 0 } }] },
      ],
    },
  };
  // Failing control: default mode packs only primary context; packAllContexts packs both contexts.
  assert.equal(tournament.selectConsequentialTrials(mockResults).length, 1);
  const allPicks = tournament.selectConsequentialTrials(mockResults, { packAllContexts: true });
  assert.deepEqual(allPicks.map(p => p.contextId), ['level-1', 'level-2']);
});
