/** @lane merge
 * @subject scripts/concept-check.mjs
 * @subject scripts/concept-limit-screen.mjs
 * @subject scripts/robot-limit-scope.py
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isConceptFeasible } from '../scripts/concept-check.mjs';
import { screenConceptLimits, screenCapacityLimits } from '../scripts/concept-limit-screen.mjs';
import { pinnedKernelRevision } from '../scripts/game-runtime.mjs';

const read = rel => JSON.parse(readFileSync(new URL('../' + rel, import.meta.url)));
const turret = read('examples/concept-bots/turret-shooter.json');
const cli = fileURLToPath(new URL('../scripts/concept-check.mjs', import.meta.url));

function run(t, files, ...args) {
  const dir = mkdtempSync(path.join(tmpdir(), 'concept-check-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  for (const [name, value] of Object.entries(files)) writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
  const result = spawnSync(process.execPath, [cli, ...args], {cwd:dir, encoding:'utf8'});
  return {...result, report:result.stdout ? JSON.parse(result.stdout) : null};
}

test('a native PASS stays visible while phase, zone or event evidence is open', t=>{
  const root=mkdtempSync(path.join(tmpdir(),'concept-coverage-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const claim={subject:'ROBOT',measure:'HEIGHT',basis:'MEASURED',value:['1','m'],when:['period.opening']};
  const margin={q:'Length',si:.25,base:'m'};
  const reading=null,rule='limit.height';
  const reply={readings:[{reading,findings:[{rule,status:'PASS',margin,detail:'a numerical result'}]}]};
  const ruleScope={rule,when:['period.opening','period.main'],conditions:1,events:['event.demo'],
    missingTimes:['period.main'],scoped:{status:'PASS',margin}};
  const options={root,selection:{season:'invented',events:[]},edition:[],claimInput:'claim.json',limitEvidence:'coverage.json',runtime:{
    provenance:{revision:'0'.repeat(40)},robot(selection,file){assert.deepEqual(JSON.parse(readFileSync(file)),[claim]);return reply;},
    robotScope(){return [{reading,scopes:[ruleScope],inspectionBudget:{rule:'limit.mass',limit:{si:50},per:['EACH_ITEM'],excludes:[]}}];},
  }};
  writeFileSync(path.join(root,'claim.json'),JSON.stringify([claim]));
  const attestation={rule,reading,claims:[0],basis:'Invented observation recording exactly the opening phase.'};
  writeFileSync(path.join(root,'coverage.json'),JSON.stringify([attestation]));
  const report=screenConceptLimits(turret,options);
  assert.deepEqual(report.reply,reply);
  assert.deepEqual(report.claims,[{claim,source:{file:'claim.json',pointer:'/0'}}]);
  assert.equal(report.massBudget.label,'assumed');
  const finding=report.coverage[0].findings[0];
  assert.equal(finding.status,'open');
  assert.match(finding.reasons.join(' '),/event\.demo.*period\.main.*zone/);

  // The native scoped assessment now confirms the full time and measurement, with explicit event and condition evidence.
  options.selection.events=['event.demo'];
  claim.when.push('period.main');
  ruleScope.missingTimes=[];
  writeFileSync(path.join(root,'claim.json'),JSON.stringify([claim]));
  writeFileSync(path.join(root,'coverage.json'),JSON.stringify([{...attestation,events:['event.demo'],conditions:[0]}]));
  const complete=screenConceptLimits(turret,options).coverage[0].findings[0];
  assert.equal(complete.status,'source-bound');
  assert.deepEqual(complete.source,{file:'coverage.json',pointer:'/0'});

  // Citing different evidence cannot borrow the original numerical verdict.
  ruleScope.scoped={status:'CANNOT_TELL',margin:null};
  const mismatched=screenConceptLimits(turret,options).coverage[0].findings[0];
  assert.equal(mismatched.status,'open');
  assert.match(mismatched.reasons.join(' '),/does not reproduce/);
});

test('reject a legacy rule profile and keep concept validation before runtime setup', t => {
  const legacy=run(t,{'concept.json':turret},'concept.json','--profile','retired.json');
  assert.equal(legacy.status,2);
  assert.match(legacy.stderr,/installed kernel season and native Claims/);
  const invalid=structuredClone(turret);
  delete invalid.drive.topSpeed;
  const input=run(t,{'concept.json':invalid},'concept.json','--snapshot','game.json','--kernel-revision','0'.repeat(40));
  assert.equal(input.status,2);
  assert.match(input.stderr,/drive\.topSpeed/);
});

test('screenCapacityLimits rejects physically impossible volumetric claims while passing realistic counts', () => {
  const pieceMetrics = {
    tile: {
      term: 'tile',
      shape: 'SPHERE',
      narrowMm: 150,
      dimensionsMm: [150, 150, 150],
      solidVolumeM3: (4 / 3) * Math.PI * (0.075 ** 3),
      theoreticalPackingFraction: 0.7405,
    },
  };
  // turret has ~0.71 * 0.71 * 0.56 = 0.28 m3 -> ~38 realistic max for 150 mm sphere (0.001767 m3).
  const ok = screenCapacityLimits(turret, pieceMetrics);
  assert.equal(ok.length, 1);
  assert.equal(ok[0].status, 'pass');
  assert.equal(isConceptFeasible({ capacityChecks: ok, designIntent: [], reply: { readings: [] } }), true);

  const oversubscribed = structuredClone(turret);
  oversubscribed.storage.capacity.tile.value = 120;
  const bad = screenCapacityLimits(oversubscribed, pieceMetrics);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].status, 'fail');
  assert.match(bad[0].reason, /realistic|theoretical/);
  assert.equal(isConceptFeasible({ capacityChecks: bad, designIntent: [], reply: { readings: [] } }), false);
  assert.equal(isConceptFeasible({ capacityChecks: ok, designIntent: [], reply: { readings: [] }, launcherClearance: { ok: true } }), true);
  assert.equal(isConceptFeasible({ capacityChecks: ok, designIntent: [], reply: { readings: [] }, launcherClearance: { ok: false, failures: [{ code: 'launch_obstructed' }] } }), false);
});

test('concept-check CLI preserves valid:true JSON and exits 1 on infeasible limit, 0 when feasible, and robot-limit-scope emits pieceMetrics',
  { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Requires frc_design_kernel Python runtime' }, t => {
    const py = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
    const dir = mkdtempSync(path.join(tmpdir(), 'concept-cap-cli-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const seedPy = `
import json, sys
from dataclasses import replace
from pathlib import Path
import game_model.example_season as es
from game_model import Band, Belonging, Blank, Choice, Count, Dimension, Exactness, Fact, Firmness, Gap, Length, Measure, NotStated, Piece, Season, Shape, Supply
from game_model.snapshots import write_snapshot

root = Path(sys.argv[1])
facts = []
for v in vars(es).values():
    if isinstance(v, (Fact, NotStated, Gap)):
        facts.append(v)
    elif isinstance(v, tuple):
        facts.extend(x for x in v if isinstance(x, (Fact, NotStated, Gap)))
tile = Piece(id="piece.tile", label="tile", term="tile", sources=(es.X103,), shape=Shape.BALL, firmness=Firmness.RIGID, belongs=Belonging.EACH_ALLIANCE)
tile_d = Dimension(id="dim.tile-d", label="tile", sources=(es.X103,), of=tile, measure=Measure.DIAMETER,
                   value=Band(nominal=Length(150, "mm"), least=Length(148, "mm"), most=Length(152, "mm"), exactness=Exactness.NOMINAL), reference=Blank.NOT_APPLICABLE)
tile_sup = Supply(id="supply.tiles", label="tiles", sources=(es.X103,), piece=tile, at=es.FIELD, whose=Belonging.EACH_ALLIANCE, least=Count(200), most=Count(200), chosen=Choice.FIXED, share_of=())
write_snapshot(Season([*facts, tile, tile_d, tile_sup]), root / "snap.json")
`;
    const seedRun = spawnSync(py, ['-B', '-c', seedPy, dir], { encoding: 'utf8' });
    assert.equal(seedRun.status, 0, seedRun.stderr);

    // Verify robot-limit-scope.py emits pieceMetrics from snap.json with M2 Python.
    const scopePy = fileURLToPath(new URL('../scripts/robot-limit-scope.py', import.meta.url));
    writeFileSync(path.join(dir, 'empty.json'), '[]');
    const selJson = JSON.stringify({ snapshot: path.join(dir, 'snap.json'), events: [] });
    const scopeRun = spawnSync(py, ['-B', scopePy, selJson, path.join(dir, 'empty.json'), path.join(dir, 'empty.json')], { cwd: dir, encoding: 'utf8' });
    assert.equal(scopeRun.status, 0, scopeRun.stderr);
    const scopeOut = JSON.parse(scopeRun.stdout);
    assert.ok(scopeOut[0]?.pieceMetrics?.tile, 'robot-limit-scope must emit pieceMetrics for tile');
    assert.equal(Math.round(scopeOut[0].pieceMetrics.tile.narrowMm), 150);

    const okBot = structuredClone(turret);
    okBot.mass = { min: 30, max: 35, unit: 'kg', label: 'assumed', basis: 'Under 50 kg.' };
    writeFileSync(path.join(dir, 'ok.json'), JSON.stringify(okBot, null, 2));
    const passRes = spawnSync(process.execPath, [cli, 'ok.json', '--snapshot', 'snap.json', '--kernel-revision', pinnedKernelRevision], {
      cwd: dir, encoding: 'utf8',
    });
    assert.equal(passRes.status, 0, passRes.stderr);
    const passDoc = JSON.parse(passRes.stdout);
    assert.equal(passDoc.valid, true);
    assert.equal(passDoc.feasible, true);
    assert.ok(Array.isArray(passDoc.limits.capacityChecks));
    assert.equal(passDoc.limits.launcherClearance?.ok, true);
    assert.ok(Array.isArray(passDoc.limits.launcherClearance?.hopperPanelsM));
    assert.ok(passDoc.limits.launcherClearance?.hopperPanelsM.length >= 5);
    assert.ok(Array.isArray(passDoc.limits.launcherClearance?.turretMountM?.pivotM));

    // Failing control: launcher releaseHeight buried below hopper walls with low elevation fails self-clearance.
    const obstructedBot = structuredClone(okBot);
    obstructedBot.body.stowedHeight.value = 0.65;
    obstructedBot.body.stowedHeight.unit = 'm';
    obstructedBot.outputs[0].ranged.releaseHeight.value = 0.22;
    obstructedBot.outputs[0].ranged.releaseHeight.unit = 'm';
    obstructedBot.outputs[0].ranged.elevation.min = 10;
    obstructedBot.outputs[0].ranged.elevation.max = 25;
    writeFileSync(path.join(dir, 'obstructed.json'), JSON.stringify(obstructedBot, null, 2));
    const obsRes = spawnSync(process.execPath, [cli, 'obstructed.json', '--snapshot', 'snap.json', '--kernel-revision', pinnedKernelRevision], {
      cwd: dir, encoding: 'utf8',
    });
    assert.equal(obsRes.status, 1, obsRes.stderr);
    const obsDoc = JSON.parse(obsRes.stdout);
    assert.equal(obsDoc.valid, true);
    assert.equal(obsDoc.feasible, false);
    assert.equal(obsDoc.limits.launcherClearance?.ok, false);
    assert.ok((obsDoc.limits.launcherClearance?.failures?.length ?? 0) > 0);
    assert.ok(
      obsDoc.limits.launcherClearance?.launchClearanceOk === false ||
      obsDoc.limits.launcherClearance?.turretRotationClearOk === false ||
      obsDoc.limits.launcherClearance?.unobstructedCapacityOk === false,
      'obstructed concept must report a specific launcher clearance failure flag',
    );

    const badBot = structuredClone(okBot);
    badBot.mass = { min: 70, max: 80, unit: 'kg', label: 'assumed', basis: 'Over 65 kg.' };
    writeFileSync(path.join(dir, 'bad.json'), JSON.stringify(badBot, null, 2));
    const failRes = spawnSync(process.execPath, [cli, 'bad.json', '--snapshot', 'snap.json', '--kernel-revision', pinnedKernelRevision], {
      cwd: dir, encoding: 'utf8',
    });
    assert.equal(failRes.status, 1, failRes.stderr);
    const failDoc = JSON.parse(failRes.stdout);
    assert.equal(failDoc.valid, true);
    assert.equal(failDoc.feasible, false);
  });
