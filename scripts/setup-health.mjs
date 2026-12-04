import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {GameRuntimeError, gameRuntimeRoot, recovery, resolveGameRuntime, validGameNode} from './game-runtime.mjs';
// The design library is unpinned: main is the release, so the check reports what is installed and how to update it.
export const designLibrary={distribution:'frc-design-kernel',module:'frc_design_kernel',install:'pip install --upgrade git+https://github.com/ehartye/frc-design-kernel'};
// The robot-code library runs everything for robot code (build, test, simulate, reach a robot); the plugin only calls it.
export const robotCodeLibrary={distribution:'frc-dev-kernel',module:'frc_dev',install:'pip install --upgrade "frc-dev-kernel[robot,nt] @ git+https://github.com/ehartye/frc-dev-kernel"'};
const profiles={core:[],'robot-code':[{distribution:robotCodeLibrary.distribution,module:robotCodeLibrary.module,required:true},{distribution:'pyntcore',module:'ntcore',required:false},{distribution:'paramiko',module:'paramiko',required:false}],'preliminary-design':[{distribution:'cadquery-ocp',module:'OCP',required:true},{distribution:designLibrary.distribution,module:designLibrary.module,required:true}],physics:[{distribution:'mujoco',module:'mujoco',required:true},{distribution:'numpy',module:'numpy',required:true},{distribution:'matplotlib',module:'matplotlib',required:false}], 'native-cad':[{distribution:'cadquery-ocp',module:'OCP',required:true},{distribution:'numpy',module:'numpy',required:false},{distribution:'vtk',module:'vtk',required:false}]};
export function selectLibraries(task){
 if(task==='cad-physics') {
  const combined=new Map();
  for(const library of [...profiles.physics,...profiles['native-cad']]){
   const previous=combined.get(library.module);
   combined.set(library.module,{...library,required:library.required||previous?.required===true});
  }
  return [...combined.values()];
 }
 if(!Object.hasOwn(profiles,task))throw Error('Unknown task; choose core, robot-code, physics, native-cad, cad-physics or preliminary-design');
 return structuredClone(profiles[task]);
}
export function assessLibraries(libraries,expected={}){
 return libraries.map(r=>({...r,status:r.importStatus!=='ok'?'import-failed':!r.version?'metadata-missing':expected[r.distribution]&&r.version!==expected[r.distribution]?'version-mismatch':'available',expectedVersion:expected[r.distribution]??null}));
}
// The suite's one Python: CI, the design library and every project run it.
export const suitePython='3.14';
const pythonOkay=version=>{const at=/^(\d+)\.(\d+)/.exec(version??''),[major,minor]=suitePython.split('.').map(Number);return !!at&&(+at[1]>major||+at[1]===major&&+at[2]>=minor);};
export function inspectEnvironment({task='core',python,expected={},project,expectedJava,cwd,appendPaths=[],gameRuntime,run=spawnSync}={}){
 if((cwd!==undefined||appendPaths.length)&&!['cad-physics','native-cad','physics','preliminary-design'].includes(task))throw Error('Python launch context requires a Python task');
 if(cwd!==undefined&&(typeof cwd!=='string'||!cwd.trim()))throw Error('Choose the test working directory');
 if(!Array.isArray(appendPaths)||appendPaths.some(p=>typeof p!=='string'||!p.trim()))throw Error('Each appended import path must be nonempty');
 if(task!=='robot-code'&&(project!==undefined||expectedJava!==undefined))throw Error('Project and Java options require --task robot-code');
 if(project!==undefined&&(typeof project!=='string'||!project.trim()))throw Error('Choose the robot project folder');
 if(task==='game-model'){
  if(Object.keys(expected).length)throw Error('Game tools check the prepared kernel revision and native formats; use --prepare-game-runtime to resolve kernel main.');
  return inspectGameEnvironment({python,root:gameRuntime,run});
 }
 if(gameRuntime!==undefined)throw Error('--game-runtime requires --task game-model');
 const selectable=selectLibraries(task);
 for(const [name,version] of Object.entries(expected)){
  const library=selectable.find(item=>item.distribution===name);
  if(!library||typeof version!=='string'||!version.trim()){
   const available=selectable.map(item=>item.distribution).join(', ')||'none';
   throw Error(`Use a nonempty exact version. Selectable distributions for ${task}: ${available}`);
  }
  library.required=true;
 }
 // Loading VTK can initialize native graphics libraries. Geometry-only callers do not need it.
 const selected=selectable.filter(library=>library.distribution!=='vtk'||library.required);
 const [major,minor]=process.versions.node.split('.').map(Number);const nodeOkay=major>20||(major===20&&minor>=11);
 const report={schema:'agent-frc/environment-health@1',task,node:{version:process.versions.node,supported:nodeOkay},python:null,libraries:[],ready:nodeOkay,limitations:['Installed/importable is not physics calibration or runtime compatibility proof.','No native renderer, GPU, Fusion session, robot hardware or plugin installation is tested.','No software is installed or updated. Reports may contain private executable/module paths; review before sharing.']};
 if(!selected.length){report.pythonStatus='not-needed-for-core';return report;}
 python??='python';
 if(typeof python!=='string'||!python.trim()||python.startsWith('-'))throw Error('Choose an explicit Python executable or command name, not shell arguments');
 const probe=new URL('./python-health.py',import.meta.url);
 const useTestContext=task==='cad-physics'||cwd!==undefined||appendPaths.length>0;
 // -c gives the test working directory the same import precedence as python -m.
 const args=useTestContext?['-B','-c',readFileSync(probe,'utf8'),JSON.stringify(selected),JSON.stringify(appendPaths)]:
  ['-B',fileURLToPath(probe),JSON.stringify(selected)];
 const child=run(python,args,{cwd,encoding:'utf8',timeout:20000,maxBuffer:1024*1024,windowsHide:true,shell:false});
 if(child.error||child.status!==0){report.pythonStatus='probe-failed';report.ready=false;report.diagnostic=child.error?.code??'nonzero-exit';report.detail=String(child.stderr??'').slice(0,1000);return report;}
 let data;try{data=JSON.parse(child.stdout);}catch{report.pythonStatus='invalid-probe-output';report.ready=false;return report;}
 if(!data?.interpreter||!Array.isArray(data.libraries)||data.libraries.length!==selected.length||data.libraries.some((r,i)=>r.distribution!==selected[i].distribution||r.module!==selected[i].module||r.required!==selected[i].required||!['ok','failed'].includes(r.importStatus))){report.pythonStatus='invalid-probe-shape';report.ready=false;return report;}
 const supported=pythonOkay(data.interpreter.version);
 report.python={...data.interpreter,supported};report.pythonStatus='probed';report.libraries=assessLibraries(data.libraries,expected);report.ready=nodeOkay&&supported&&report.libraries.every(r=>!r.required||r.status==='available');
 report.nextSteps=[...(supported?[]:[{python:data.interpreter.version,required:true,action:'Use Python '+suitePython+' or newer, the one version this suite uses'}]),...report.libraries.filter(r=>r.status!=='available').map(r=>({distribution:r.distribution,required:r.required,action:r.distribution===designLibrary.distribution&&r.status!=='version-mismatch'?'Install or update the design library in this interpreter, once the owner agrees: '+designLibrary.install+'. It has no pinned version: main is the release':r.distribution===robotCodeLibrary.distribution&&r.status!=='version-mismatch'?'Install or update the robot-code library in this interpreter, once the owner agrees: '+robotCodeLibrary.install+'. It has no pinned version: main is the release':['pyntcore','paramiko'].includes(r.distribution)&&r.status!=='version-mismatch'?'Optional: '+(r.distribution==='pyntcore'?'NetworkTables and choosing a routine in simulation':'reading logs off a robot')+' needs an extra of the robot-code library: '+robotCodeLibrary.install:r.status==='version-mismatch'?'Compare with project lockfile; do not silently upgrade':r.status==='metadata-missing'?'Import succeeded but distribution version is unresolved; inspect this interpreter':r.errorType==='ModuleNotFoundError'?'Confirm selected interpreter and project dependency manifest before proposing installation':'Inspect import exception and native dependency compatibility in the selected interpreter'}))];
 if(task==='robot-code')report.robotCode=projectDoctor({python,project,expectedJava,run,library:report.libraries[0]});
 if(report.robotCode?.status==='failed')report.ready=false;
 return report;
}

function inspectGameEnvironment({python, root, run}) {
 const directory=gameRuntimeRoot(root);
 const report={schema:'agent-frc/environment-health@1',task:'game-model',node:{version:process.versions.node,supported:validGameNode()},
  python:null,libraries:[],ready:false,nextSteps:[]};
 try {
  const runtime=resolveGameRuntime({root:directory,python,run});
  report.python={...runtime.interpreter,supported:true};
  report.pythonStatus='probed';
  report.gameModel={status:'available',directory,provenance:runtime.provenance,seasons:runtime.seasons};
  report.ready=true;
 } catch(error) {
  if(!(error instanceof GameRuntimeError))throw error;
  report.gameModel={status:error.code,directory,detail:error.detail};
  report.nextSteps.push({required:true,action:recovery});
 }
 return report;
}
// The library's own doctor checks the project and machine (JDK against the project, Docker, files, warnings); the plugin only relays it.
function projectDoctor({python,project,expectedJava,run,library}){
 if(project===undefined)return {status:'not-requested'};
 if(library?.status!=='available')return {status:'skipped',reason:'the robot-code library is not available in this interpreter'};
 const child=run(python,['-m','frc_dev','doctor',project,...(expectedJava===undefined?[]:['--expect-java',String(expectedJava)])],{encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024,windowsHide:true,shell:false});
 if(child.error||child.status!==0)return {status:'failed',diagnostic:child.error?.code??'nonzero-exit',detail:String(child.stderr??'').slice(0,1000)};
 try{const doctor=JSON.parse(child.stdout);if(doctor?.format!=='frc-dev/doctor@1')throw Error();return {status:'ran',doctor,warnings:doctor.warnings??[]};}
 catch{return {status:'failed',diagnostic:'invalid-doctor-output'};}
}
export function parseArgs(args){
 const opts={};
 const pins=new Map();
 for(let i=0;i<args.length;i++){
  const key=args[i];
  if(key==='--prepare-game-runtime'){opts.prepareGameRuntime=true;continue;}
  const value=args[++i];
  if(!value)throw Error('Missing option value');
  if(key==='--expect'){
   const at=value.indexOf('=');
   if(at<1)throw Error('Use distribution=exact-version');
   const name=value.slice(0,at),version=value.slice(at+1);
   if(pins.has(name)&&pins.get(name)!==version)throw Error('Conflicting exact versions for '+name);
   pins.set(name,version);
  }else if(key==='--task')opts.task=value;
  else if(key==='--python')opts.python=value;
  else if(key==='--game-runtime')opts.gameRuntime=value;
  else if(key==='--cwd')opts.cwd=value;
  else if(key==='--append-path')(opts.appendPaths??=[]).push(value);
  else if(key==='--project')opts.project=value;
  else if(key==='--expect-java')opts.expectedJava=value;
  else throw Error('Unknown option '+key);
 }
 if(opts.prepareGameRuntime&&opts.task!=='game-model')throw Error('--prepare-game-runtime requires --task game-model');
 return {...opts,expected:Object.fromEntries(pins)};
}
