/** @lane merge */
import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import path from 'node:path';import {MANUAL_CONVERTER_PINS,pinnedKernelRevision,supportedKernelFormats} from '../scripts/game-runtime.mjs';import {inspectEnvironment,parseArgs,selectLibraries} from '../scripts/setup-health.mjs';
function fake(overrides={}){return (_exe,args,options)=>{assert.equal(options.shell,false);assert.equal(options.windowsHide,true);assert.equal(args[0],'-B');const specs=JSON.parse(args.at(-1));return {status:0,stdout:JSON.stringify({interpreter:{executable:'fixture-python',version:'3.14.10',prefix:'env',basePrefix:'base',virtualEnvironment:true},libraries:specs.map(r=>({...r,version:'4.0.1',origin:'fixture',importStatus:'ok',...(overrides[r.distribution]??{})}))})};};}
test('core never probes optional physics',()=>{const r=inspectEnvironment({task:'core',run:()=>{throw Error('must not execute');}});assert.equal(r.pythonStatus,'not-needed-for-core');assert.deepEqual(r.libraries,[]);});
test('physics reports chosen interpreter and exact required versions',()=>{const r=inspectEnvironment({task:'physics',python:'selected-python',expected:{mujoco:'4.0.1'},run:fake()});assert.equal(r.ready,true);assert.equal(r.python.virtualEnvironment,true);assert.equal(r.libraries[0].expectedVersion,'4.0.1');});
test('required mismatch/import failure blocks, optional failure does not',()=>{assert.equal(inspectEnvironment({task:'physics',expected:{mujoco:'other'},run:fake()}).ready,false);assert.equal(inspectEnvironment({task:'physics',run:fake({mujoco:{importStatus:'failed',errorType:'ImportError'}})}).ready,false);const r=inspectEnvironment({task:'physics',run:fake({matplotlib:{importStatus:'failed',errorType:'ModuleNotFoundError'}})});assert.equal(r.ready,true);assert.equal(r.nextSteps[0].required,false);});
test('metadata absence and unavailable interpreter are distinct',()=>{const r=inspectEnvironment({task:'physics',run:fake({mujoco:{version:null}})});assert.equal(r.libraries[0].status,'metadata-missing');assert.equal(r.ready,false);assert.equal(inspectEnvironment({task:'physics',run:()=>({error:{code:'ENOENT'}})}).pythonStatus,'probe-failed');});
test('bad args/profile/expectations and malformed output fail closed',()=>{assert.throws(()=>selectLibraries('everything'));assert.throws(()=>parseArgs(['--install','mujoco']));assert.throws(()=>parseArgs(['--python']));assert.throws(()=>inspectEnvironment({task:'physics',expected:{notSelected:'1'}}));assert.equal(inspectEnvironment({task:'physics',run:()=>({status:0,stdout:'not json'})}).ready,false);assert.equal(inspectEnvironment({task:'physics',run:()=>({status:0,stdout:'{}'})}).ready,false);});
test('options are passed as data, not shell commands; OCP distribution/module differ',()=>{let seen;inspectEnvironment({task:'native-cad',python:'path with spaces/python',run:(exe,args,opts)=>{seen=exe;return fake()(exe,args,opts);}});assert.equal(seen,'path with spaces/python');assert.equal(selectLibraries('native-cad')[0].distribution,'cadquery-ocp');assert.equal(selectLibraries('native-cad')[0].module,'OCP');assert.deepEqual(parseArgs(['--task','physics','--expect','numpy=2.0']),{task:'physics',expected:{numpy:'2.0'}});});
test('native CAD pins require the selected bindings together for this invocation',()=>{
  const expected={'cadquery-ocp':'4.0.1',numpy:'4.0.1',vtk:'4.0.1'};
  const probe=(pins,changes)=>inspectEnvironment({task:'native-cad',expected:pins,run:fake(changes)});
  const matched=probe(expected);
  assert.equal(matched.ready,true);
  assert.deepEqual(matched.libraries.map(row=>[row.distribution,row.required,row.expectedVersion]),
    Object.entries(expected).map(([name,version])=>[name,true,version]));
  for(const [distribution,observation,status] of [
    ['numpy',{version:'other'},'version-mismatch'],
    ['vtk',{importStatus:'failed',errorType:'ImportError'},'import-failed'],
    ['vtk',{version:null},'metadata-missing']
  ]){
    const changes={[distribution]:observation};
    const pinned=probe(expected,changes);
    assert.equal(pinned.ready,false);
    assert.equal(pinned.libraries.find(row=>row.distribution===distribution).status,status);
    assert.equal(pinned.nextSteps[0].required,true);
    const unpinned=probe({},changes);
    assert.equal(unpinned.ready,true);
    if(distribution==='vtk')assert.ok(unpinned.libraries.every(row=>row.module!=='vtk'));
    else assert.equal(unpinned.libraries.find(row=>row.distribution===distribution).required,false);
  }
  assert.throws(()=>probe({unknown:'1'}),/native-cad: cadquery-ocp, numpy, vtk/);
  assert.throws(()=>parseArgs(['--expect','vtk=1','--expect','vtk=2']),/Conflicting exact versions for vtk/);
  const repeated=parseArgs(['--expect','vtk=1','--expect','vtk=1']);
  assert.deepEqual(repeated.expected,{vtk:'1'});
  const unknown=parseArgs(['--task','native-cad','--expect','__proto__=1']);
  assert.throws(()=>inspectEnvironment(unknown),/native-cad: cadquery-ocp, numpy, vtk/);
});
test('official layout health uses the prepared game runtime; standalone OCP probing stays scoped',()=>{
  assert.throws(()=>inspectEnvironment({task:'preliminary-design',run:()=>assert.fail('do not probe ordinary imports')}),/--task game-model --prepare-game-runtime/);
  const geometry=inspectEnvironment({task:'native-cad',run:fake()});
  assert.equal(geometry.ready,true);
  assert.equal(geometry.task,'native-cad');
  assert.equal(geometry.gameModel,undefined);
});
test('an interpreter older than the suite Python is not ready, and the next step names the version',()=>{
  // Catches a check that calls an older Python ready. Control: the same probe on the suite version is ready.
  const at=version=>inspectEnvironment({task:'physics',run:(exe,args,options)=>{const made=fake()(exe,args,options),data=JSON.parse(made.stdout);data.interpreter.version=version;return {...made,stdout:JSON.stringify(data)};}});
  for(const version of ['3.13.12','3.9.1','2.7.18','',undefined]){const found=at(version);assert.equal(found.ready,false,String(version));assert.match(found.nextSteps[0].action,/Use Python 3\.14 or newer/);}
  for(const version of ['3.14.0','3.15.1','4.0.0'])assert.equal(at(version).ready,true,version);
});
// The robot-code task: the library must import, its extras are optional, and its own doctor checks the project.
const doctorReport={format:'frc-dev/doctor@1',java:{requiredMajor:17,problems:[]},warnings:['an invented warning']};
function robotCode({probe={},doctor={status:0,stdout:JSON.stringify(doctorReport)}}={}){const calls=[];return {calls,run:(exe,args,options)=>{calls.push(args);if(args[0]==='-m')return doctor;return fake(probe)(exe,args,options);}};}
test('robot code needs the robot-code library and says how to install it, without running its doctor',()=>{
  // Catches a missing library reported ready, or the doctor run with a library that is not there.
  const {calls,run}=robotCode({probe:{'frc-dev-kernel':{importStatus:'failed',errorType:'ModuleNotFoundError',version:null}}});
  const r=inspectEnvironment({task:'robot-code',project:'robot',run});
  assert.equal(r.ready,false);
  assert.match(r.nextSteps[0].action,/frc-dev-kernel\[robot,nt\] @ git\+https:\/\/github\.com\/ehartye\/frc-dev-kernel/);
  assert.equal(r.robotCode.status,'skipped');
  assert.equal(calls.filter(args=>args[0]==='-m').length,0);
});
test('robot code relays the library doctor for the project, and its extras stay optional',()=>{
  // Catches the project check skipped, its warnings dropped, or a missing extra blocking readiness.
  const {calls,run}=robotCode({probe:{pyntcore:{importStatus:'failed',errorType:'ModuleNotFoundError',version:null}}});
  const r=inspectEnvironment({task:'robot-code',project:'robot',expectedJava:'17',run});
  assert.equal(r.ready,true);
  assert.deepEqual(calls.find(args=>args[0]==='-m'),['-m','frc_dev','doctor','robot','--expect-java','17']);
  assert.equal(r.robotCode.status,'ran');
  assert.deepEqual(r.robotCode.warnings,['an invented warning']);
  assert.match(r.nextSteps[0].action,/^Optional: NetworkTables/);
});
test('a failed project doctor is not ready, and project options belong to the robot-code task',()=>{
  // Control: the doctor can fail the check; and project options on another task are refused.
  for(const doctor of [{status:1,stderr:'boom'},{status:0,stdout:'not json'},{status:0,stdout:'{"format":"other"}'}]){
    const {run}=robotCode({doctor});
    const r=inspectEnvironment({task:'robot-code',project:'robot',run});
    assert.equal(r.ready,false);
    assert.equal(r.robotCode.status,'failed');
  }
  assert.equal(inspectEnvironment({task:'robot-code',run:robotCode().run}).robotCode.status,'not-requested');
  assert.throws(()=>inspectEnvironment({task:'physics',project:'robot'}),/robot-code/);
  assert.throws(()=>selectLibraries('java'),/robot-code/);
  assert.deepEqual(parseArgs(['--task','robot-code','--project','robot','--expect-java','17']),{task:'robot-code',project:'robot',expectedJava:'17',expected:{}});
});
test('manual-converter enforces exact pinned PDF package versions and refreshes via unified runtime',()=>{
  // Catches a manual converter check that passes with drifted package versions.
  // Control: exact MANUAL_CONVERTER_PINS versions pass; any version drift fails.
  const makeRun=(versions={})=>fake(Object.fromEntries(Object.entries({...MANUAL_CONVERTER_PINS,...versions}).map(([k,v])=>[k,{version:v}])));
  const ok=inspectEnvironment({task:'manual-converter',run:makeRun()});
  assert.equal(ok.ready,true);
  assert.deepEqual(ok.libraries.map(r=>r.distribution),Object.keys(MANUAL_CONVERTER_PINS));
  const drifted=inspectEnvironment({task:'manual-converter',run:makeRun({pypdfium2:'9.9.9'})});
  assert.equal(drifted.ready,false);
  assert.equal(drifted.libraries.find(r=>r.distribution==='pypdfium2').status,'version-mismatch');
  assert.match(drifted.nextSteps[0].action,/--prepare-game-runtime --refresh-runtime/);
});
test('non-core Python tasks accept --game-runtime and resolve its prepared interpreter by default',t=>{
  // Catches health tasks ignoring --game-runtime and probing bare system Python instead.
  // Control: --task core still rejects --game-runtime.
  assert.throws(()=>inspectEnvironment({task:'core',gameRuntime:'/tmp/rt'}),/--game-runtime requires a Python task/);
  const root=mkdtempSync(path.join(tmpdir(),'setup-unified-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const gen=path.join(root,'runtime-fixture');
  const wheel='frc_design_kernel-0.1.0-py3-none-any.whl';
  mkdirSync(gen,{recursive:true});
  const bytes=`fixture ${wheel}`;
  writeFileSync(path.join(gen,wheel),bytes);
  writeFileSync(path.join(root,'current.json'),JSON.stringify({generation:'runtime-fixture'}));
  writeFileSync(path.join(gen,'runtime.json'),JSON.stringify({format:'agent-frc/game-runtime@1',revision:pinnedKernelRevision,wheel,artifacts:{[wheel]:createHash('sha256').update(bytes).digest('hex')}}));
  const expectedPy=path.join(gen,'python',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  for(const task of ['cad-physics','native-cad','physics','robot-code','manual-converter']){
    const seen=[];
    const res=inspectEnvironment({task,gameRuntime:root,run:(exe,args,opts)=>{
      seen.push(exe);
      if(exe===expectedPy&&args[2]?.endsWith('python-health.py')&&args[3]==='--game-runtime')return {status:0,stdout:JSON.stringify({interpreter:{executable:expectedPy,version:'3.14.10',virtualEnvironment:true},kernel:{modelVersion:supportedKernelFormats.model,answersVersion:supportedKernelFormats.answers,distributionVersion:'0.1.0'}})};
      if(exe===expectedPy&&args[2]==='-m'&&args[3]==='game_model')return {status:0,stdout:'2026\n'};
      const specs=JSON.parse(args[1]==='-c'?args[3]:args.at(-1));
      return {status:0,stdout:JSON.stringify({interpreter:{executable:exe,version:'3.14.10',prefix:'env',basePrefix:'base',virtualEnvironment:true},libraries:specs.map(r=>({...r,version:'4.0.1',origin:'fixture',importStatus:'ok'}))})};
    }});
    assert.ok(seen.includes(expectedPy),`task ${task} should probe ${expectedPy}`);
    assert.equal(res.pythonStatus,'probed');
  }
});
