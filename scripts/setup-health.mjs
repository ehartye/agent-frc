import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {GameRuntimeError, MANUAL_CONVERTER_PINS, gameRuntimeRoot, pinnedKernelRevision, recovery, resolveGameRuntime, resolveKernelCliPython, validGameNode, validGamePython} from './game-runtime.mjs';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function inspectPluginCleanliness(root = PLUGIN_ROOT) {
 const warnings = [];
 if (existsSync(path.join(root, 'node_modules'))) {
  warnings.push('Plugin root contains node_modules/. Install from GitHub or a clean staged export (npm run plugin:stage) so ignored files are not copied into a local host cache.');
 }
 const artifactsDir = path.join(root, 'artifacts');
 if (existsSync(artifactsDir)) {
  try {
   const entries = readdirSync(artifactsDir).filter(name => name !== '.gitkeep');
   if (entries.length) {
    warnings.push('Plugin root contains local files under artifacts/. Install from GitHub or npm run plugin:stage instead of a working checkout.');
   }
  } catch { /* ignore */ }
 }
 return warnings;
}

export function inspectPluginVersion({root = PLUGIN_ROOT, run = spawnSync} = {}) {
 let version = null;
 const warnings = inspectPluginCleanliness(root);
 try {
  version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version ?? null;
 } catch {
  return {version: null, tag: null, commitsBehindMain: null, status: 'unknown', ...(warnings.length ? {warnings} : {})};
 }
 const tag = version ? `v${version}` : null;
 const git = args => run('git', args, {cwd: root, encoding: 'utf8', timeout: 5000, windowsHide: true, shell: false});
 const hasMain = git(['rev-parse', '-q', '--verify', 'origin/main']);
 if (hasMain?.error || hasMain?.status !== 0) {
  return {version, tag, commitsBehindMain: null, status: 'unknown', ...(warnings.length ? {warnings} : {})};
 }
 const hasTag = tag ? git(['rev-parse', '-q', '--verify', `refs/tags/${tag}`]) : null;
 const baseRef = hasTag && !hasTag.error && hasTag.status === 0 ? `refs/tags/${tag}` : 'HEAD';
 const count = git(['rev-list', '--count', `${baseRef}..origin/main`]);
 if (count?.error || count?.status !== 0) {
  return {version, tag, commitsBehindMain: null, status: 'unknown', ...(warnings.length ? {warnings} : {})};
 }
 const behind = Number(String(count.stdout ?? '').trim());
 if (!Number.isInteger(behind) || behind < 0) {
  return {version, tag, commitsBehindMain: null, status: 'unknown', ...(warnings.length ? {warnings} : {})};
 }
 return {version, tag, commitsBehindMain: behind, status: behind === 0 ? 'current' : 'behind-main', ...(warnings.length ? {warnings} : {})};
}
// The robot-code library runs everything for robot code (build, test, simulate, reach a robot); the plugin only calls it.
export const robotCodeLibrary={distribution:'frc-dev-kernel',module:'frc_dev',install:'pip install --upgrade "frc-dev-kernel[robot,nt] @ git+https://github.com/ehartye/frc-dev-kernel"'};
const profiles={core:[],'robot-code':[{distribution:robotCodeLibrary.distribution,module:robotCodeLibrary.module,required:true},{distribution:'pyntcore',module:'ntcore',required:false},{distribution:'paramiko',module:'paramiko',required:false}],physics:[{distribution:'mujoco',module:'mujoco',required:true},{distribution:'numpy',module:'numpy',required:true},{distribution:'matplotlib',module:'matplotlib',required:false}], 'native-cad':[{distribution:'cadquery-ocp',module:'OCP',required:true},{distribution:'numpy',module:'numpy',required:false},{distribution:'vtk',module:'vtk',required:false}],'manual-converter':[{distribution:'pdfplumber',module:'pdfplumber',required:true},{distribution:'pdfminer.six',module:'pdfminer',required:true},{distribution:'pypdfium2',module:'pypdfium2',required:true},{distribution:'pillow',module:'PIL',required:true}]};
export function selectLibraries(task){
 if(task==='cad-physics') {
  const combined=new Map();
  for(const library of [...profiles.physics,...profiles['native-cad']]){
   const previous=combined.get(library.module);
   combined.set(library.module,{...library,required:library.required||previous?.required===true});
  }
  return [...combined.values()];
 }
 if(!Object.hasOwn(profiles,task))throw Error('Unknown task; choose core, robot-code, physics, native-cad, cad-physics, manual-converter or game-model');
 return structuredClone(profiles[task]);
}
export function assessLibraries(libraries,expected={}){
 return libraries.map(r=>({...r,status:r.importStatus!=='ok'?'import-failed':!r.version?'metadata-missing':expected[r.distribution]&&r.version!==expected[r.distribution]?'version-mismatch':'available',expectedVersion:expected[r.distribution]??null}));
}
// CI uses the minimum supported Python.
export const suitePython='3.14';
export function inspectEnvironment({task='core',python,expected={},project,expectedJava,cwd,appendPaths=[],gameRuntime,allowStaleKernel=false,run=spawnSync}={}){
 if(task==='preliminary-design')throw Error('Official preliminary design uses the prepared game-model environment. '+recovery);
 if((cwd!==undefined||appendPaths.length)&&!['cad-physics','native-cad','physics'].includes(task))throw Error('Python launch context requires a Python task');
 if(cwd!==undefined&&(typeof cwd!=='string'||!cwd.trim()))throw Error('Choose the test working directory');
 if(!Array.isArray(appendPaths)||appendPaths.some(p=>typeof p!=='string'||!p.trim()))throw Error('Each appended import path must be nonempty');
 if(task!=='robot-code'&&(project!==undefined||expectedJava!==undefined))throw Error('Project and Java options require --task robot-code');
 if(project!==undefined&&(typeof project!=='string'||!project.trim()))throw Error('Choose the robot project folder');
 if(task==='game-model'){
  if(Object.keys(expected).length)throw Error('Game tools check the prepared kernel revision and native formats; use --prepare-game-runtime to prepare the pinned kernel revision.');
  return inspectGameEnvironment({python,root:gameRuntime,run,allowStaleKernel});
 }
 if(gameRuntime!==undefined&&task==='core')throw Error('--game-runtime requires a Python task');
 const effectiveExpected=task==='manual-converter'?{...MANUAL_CONVERTER_PINS,...expected}:expected;
 const selectable=selectLibraries(task);
 for(const [name,version] of Object.entries(effectiveExpected)){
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
 const report={schema:'agent-frc/environment-health@1',task,plugin:run===spawnSync?inspectPluginVersion():{version:JSON.parse(readFileSync(path.join(PLUGIN_ROOT,'package.json'),'utf8')).version??null,tag:null,commitsBehindMain:null,status:'unknown'},node:{version:process.versions.node,supported:nodeOkay},python:null,libraries:[],ready:nodeOkay,limitations:['Installed/importable is not physics calibration or runtime compatibility proof.','No native renderer, GPU, Fusion session, robot hardware or plugin installation is tested.','No software is installed or updated. Reports may contain private executable/module paths; review before sharing.']};
 if(!selected.length){report.pythonStatus='not-needed-for-core';return report;}
 if(python===undefined){
  python=(run===spawnSync||gameRuntime!==undefined)?resolveKernelCliPython({gameRuntime,env:gameRuntime!==undefined?{}:process.env,runtimeResolver:opts=>resolveGameRuntime({...opts,run})}):'python';
 }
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
 const supported=validGamePython(data.interpreter.version);
 const refreshCmd='node scripts/check-environment.mjs --task game-model --prepare-game-runtime --refresh-runtime';
 report.python={...data.interpreter,supported};report.pythonStatus='probed';report.libraries=assessLibraries(data.libraries,effectiveExpected);report.ready=nodeOkay&&supported&&report.libraries.every(r=>!r.required||r.status==='available');
 report.nextSteps=[...(supported?[]:[{python:data.interpreter.version,required:true,action:'Use Python '+suitePython+' or newer, the minimum this suite requires'}]),...report.libraries.filter(r=>r.status!=='available').map(r=>({distribution:r.distribution,required:r.required,action:r.distribution===robotCodeLibrary.distribution&&r.status!=='version-mismatch'?'Refresh the unified managed runtime ('+refreshCmd+') or install the robot-code library in this interpreter, once the owner agrees: '+robotCodeLibrary.install+'. It has no pinned version: main is the release':['pyntcore','paramiko'].includes(r.distribution)&&r.status!=='version-mismatch'?'Optional: '+(r.distribution==='pyntcore'?'NetworkTables and choosing a routine in simulation':'reading logs off a robot')+' needs an extra of the robot-code library: '+robotCodeLibrary.install:task==='manual-converter'?'Refresh the unified managed runtime ('+refreshCmd+') so the pinned manual converter packages match preflight.py.':r.status==='version-mismatch'?'Compare with project lockfile; do not silently upgrade':r.status==='metadata-missing'?'Import succeeded but distribution version is unresolved; inspect this interpreter':r.errorType==='ModuleNotFoundError'?'Confirm selected interpreter and project dependency manifest before proposing installation':'Inspect import exception and native dependency compatibility in the selected interpreter'}))];
 if(task==='robot-code')report.robotCode=projectDoctor({python,project,expectedJava,run,library:report.libraries[0]});
 if(report.robotCode?.status==='failed')report.ready=false;
 return report;
}

function countGenerations(directory) {
 try {
  return readdirSync(directory, {withFileTypes: true}).filter(e => e.isDirectory() && /^runtime-[\w-]+$/.test(e.name)).length;
 } catch {
  return 0;
 }
}

function readCurrentToolchains(directory) {
 try {
  const {generation} = JSON.parse(readFileSync(path.join(directory, 'current.json'), 'utf8'));
  if (!/^runtime-[\w-]+$/.test(generation)) return null;
  const receipt = JSON.parse(readFileSync(path.join(directory, generation, 'runtime.json'), 'utf8'));
  return receipt?.toolchains ?? null;
 } catch {
  return null;
 }
}

function inspectGameEnvironment({python, root, run, allowStaleKernel = false}) {
 const directory=gameRuntimeRoot(root);
 const report={schema:'agent-frc/environment-health@1',task:'game-model',plugin:run===spawnSync?inspectPluginVersion():{version:JSON.parse(readFileSync(path.join(PLUGIN_ROOT,'package.json'),'utf8')).version??null,tag:null,commitsBehindMain:null,status:'unknown'},node:{version:process.versions.node,supported:validGameNode()},
  python:null,libraries:[],ready:false,nextSteps:[]};
 try {
  const runtime=resolveGameRuntime({root:directory,python,run});
  report.python={...runtime.interpreter,supported:true};
  report.pythonStatus='probed';
  const stale = runtime.provenance.revision !== pinnedKernelRevision;
  const toolchains = readCurrentToolchains(directory);
  report.gameModel={status:stale?'stale-kernel':'available',directory,pinnedRevision:pinnedKernelRevision,generations:countGenerations(directory),provenance:runtime.provenance,seasons:runtime.seasons,...(toolchains?{toolchains}:{})};
  report.ready=!stale || Boolean(allowStaleKernel);
  if (stale) {
   report.nextSteps.push({required:!allowStaleKernel,action:`Prepared runtime is at kernel revision ${runtime.provenance.revision}, while this plugin release pins ${pinnedKernelRevision}. ${recovery}`});
  }
  if (!runtime.seasons.length) {
   report.nextSteps.push({required:false,action:'No season packs are installed yet. Install a season pack with: node scripts/check-environment.mjs --task game-model --install-season <SEASON_ID>'});
  }
 } catch(error) {
  if(!(error instanceof GameRuntimeError))throw error;
  report.gameModel={status:error.code,directory,pinnedRevision:pinnedKernelRevision,generations:countGenerations(directory),detail:error.detail};
  report.nextSteps.push({required:true,action:error.recovery ?? recovery});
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
export const ENVIRONMENT_USAGE =
 'Usage: node scripts/check-environment.mjs [--task core|robot-code|physics|native-cad|cad-physics|manual-converter|game-model] ' +
 '[--python PATH] [--prepare-game-runtime] [--refresh-runtime] [--prune-game-runtime] [--game-runtime DIR] [--kernel-ref REF] ' +
 '[--install-season ID]... [--season-pack PATH]... ' +
 '[--expect DIST=VERSION]... [--project DIR] [--expect-java VERSION] [--cwd DIR] [--append-path DIR]...';
export function parseArgs(args){
 const opts={};
 const pins=new Map();
 for(let i=0;i<args.length;i++){
  const key=args[i];
  if(key==='--help'||key==='-h'){opts.help=true;return {...opts,expected:{}};}
  if(key==='--prepare-game-runtime'){opts.prepareGameRuntime=true;continue;}
  if(key==='--refresh-runtime'){opts.refreshRuntime=true;continue;}
  if(key==='--prune-game-runtime'){opts.pruneGameRuntime=true;continue;}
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
  else if(key==='--kernel-ref')opts.kernelRef=value;
  else if(key==='--install-season')(opts.installSeasons??=[]).push(value);
  else if(key==='--season-pack')(opts.seasonPacks??=[]).push(value);
  else if(key==='--cwd')opts.cwd=value;
  else if(key==='--append-path')(opts.appendPaths??=[]).push(value);
  else if(key==='--project')opts.project=value;
  else if(key==='--expect-java')opts.expectedJava=value;
  else throw Error('Unknown option '+key);
 }
 if(opts.prepareGameRuntime&&opts.task!=='game-model')throw Error('--prepare-game-runtime requires --task game-model');
 if(opts.refreshRuntime&&!opts.prepareGameRuntime)throw Error('--refresh-runtime requires --prepare-game-runtime');
 if(opts.pruneGameRuntime&&opts.task!=='game-model')throw Error('--prune-game-runtime requires --task game-model');
 if((opts.installSeasons?.length||opts.seasonPacks?.length)&&opts.task!=='game-model')throw Error('--install-season and --season-pack require --task game-model');
 if(opts.kernelRef!==undefined&&!opts.prepareGameRuntime&&!opts.installSeasons?.length)throw Error('--kernel-ref requires --prepare-game-runtime');
 return {...opts,expected:Object.fromEntries(pins)};
}
