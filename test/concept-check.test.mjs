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
import { screenConceptLimits } from '../scripts/concept-limit-screen.mjs';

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
  delete invalid.drive.topSpeedInS;
  const input=run(t,{'concept.json':invalid},'concept.json','--snapshot','game.json','--kernel-revision','0'.repeat(40));
  assert.equal(input.status,2);
  assert.match(input.stderr,/drive\.topSpeedInS/);
});
