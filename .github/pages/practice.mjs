import {execFileSync} from 'node:child_process';
import {copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {fieldLabAssets, readFieldLabScenario} from '../../scripts/launch-field-lab.mjs';
import {kernelRepository, sha256File, validGameNode, validGamePython} from '../../scripts/game-runtime.mjs';

const webFiles = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'pyodide-lock.json', 'python_stdlib.zip', 'README.md'];
const assetFolder = 'field-lab';
const kernelRevision = 'eb9a4a12d9c62ac1575ceec2ed383e0875e4076c';
const practiceRevision = 'aac17000a9b0d13101eb70199d2d392fec56addc';
const practiceRepository = 'https://github.com/ehartye/frc-field-lab-examples';

function run(command, args, cwd) {
  return execFileSync(command,args,{cwd,encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:4*1024*1024}).trim();
}

export function assertEvaluatorWheel(python, wheel) {
  const entries=JSON.parse(run(python,['-I','-B','-c',
    'import json,sys,zipfile; print(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist()))',wheel]));
  if (!entries.includes('game_model/meanings.json') || !entries.includes('game_model/referee.py') ||
      !entries.length || !entries.every(name=>/^game_model\/(?:[a-z_]+\.py|meanings\.json)$/.test(name) ||
        /^game_model_evaluator-[\w.]+\.dist-info\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(name))) {
    throw Error('Public practice requires the kernel evaluator wheel containing only evaluator code, meanings and package metadata.');
  }
}

export async function locatePracticeDirectory(source) {
  const entries=await readdir(source,{withFileTypes:true});
  const directories=[source,...entries.filter(entry=>entry.isDirectory() && !entry.name.startsWith('.'))
    .map(entry=>path.join(source,entry.name))];
  const manifests=await Promise.all(directories.map(async directory=>
    (await readdir(directory,{withFileTypes:true})).some(entry=>entry.name==='scenarios.json' && entry.isFile())));
  const matches=directories.filter((_,index)=>manifests[index]);
  if (matches.length!==1) throw Error('The practice checkout needs exactly one scenarios.json in its root or an immediate child.');
  return matches[0];
}

function checkedRevision(checkout, expected, label) {
  const revision=run('git',['rev-parse','HEAD'],checkout);
  if (revision!==expected || run('git',['status','--short'],checkout)) {
    throw Error('Use a clean '+label+' checkout at '+expected+' for the public Field Lab.');
  }
  return revision;
}

export async function buildPractice(output, {source, practiceSource, python=process.env.PYTHON??'python', page}) {
  if (!source || !practiceSource) throw Error('Supply --kernel-source and --practice-source for the public Field Lab.');
  if (!validGameNode()) throw Error('The public Field Lab build needs Node 22+.');
  const revision=checkedRevision(source,kernelRevision,'kernel');
  const practiceCommit=checkedRevision(practiceSource,practiceRevision,'practice source');
  const directory=await locatePracticeDirectory(practiceSource);
  const drills=JSON.parse(await readFile(path.join(directory,'scenarios.json'),'utf8'));
  if (!Array.isArray(drills) || !drills.length ||
      !drills.every(row=>typeof row?.id==='string' && /^[a-z][a-z0-9-]*$/.test(row.id) &&
        typeof row.label==='string' && row.label.trim()) ||
      new Set(drills.map(({id})=>id)).size!==drills.length) {
    throw Error('Practice scenarios need unique file IDs and display labels.');
  }
  const version=run(python,['-I','-B','-c','import sys; print(sys.version.split()[0])']);
  if (!validGamePython(version)) throw Error('The public Field Lab build needs Python 3.14 or later.');
  const scratch=await mkdtemp(path.join(tmpdir(),'field-lab-evaluator-'));
  const release=path.join(output,assetFolder);
  try {
    const sourceReferee=path.join(source,'js','referee');
    const wheelDir=path.join(scratch,'wheel');
    run(python,['-I','-B',path.join(sourceReferee,'build_evaluator.py'),'--out',wheelDir],source);
    const wheels=(await readdir(wheelDir)).filter(name=>/^game_model_evaluator-[\w.]+-py3-none-any\.whl$/.test(name));
    if (wheels.length!==1) throw Error('Expected one native evaluator wheel.');
    const [wheel]=wheels, evaluator=path.join(wheelDir,wheel);
    assertEvaluatorWheel(python,evaluator);
    const venv=path.join(scratch,'python');
    run(python,['-I','-B','-m','venv',venv]);
    const isolated=path.join(venv,process.platform==='win32'?'Scripts/python.exe':'bin/python');
    run(isolated,['-I','-B','-m','pip','--disable-pip-version-check','install','--no-deps',evaluator]);
    const packageFiles=['package.json','package-lock.json'];
    await Promise.all(packageFiles.map(name=>copyFile(path.join(sourceReferee,name),path.join(scratch,name))));
    const npm=['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund'];
    if(process.platform==='win32')run('cmd.exe',['/d','/s','/c','npm.cmd '+npm.join(' ')],scratch);
    else run('npm',npm,scratch);
    const pyodideFolder=path.join(scratch,'node_modules','pyodide');
    const pyodideVersion=JSON.parse(await readFile(path.join(pyodideFolder,'package.json'),'utf8')).version;
    const pythonVersion=JSON.parse(await readFile(path.join(pyodideFolder,'pyodide-lock.json'),'utf8')).info.python;
    if (!/^\d+\.\d+\.\d+$/.test(pyodideVersion) || !validGamePython(pythonVersion)) {
      throw Error('The locked browser runtime has no usable source version.');
    }
    const runtime={python:isolated,seasonRoot:path.join(source,'seasons'),
      provenance:{revision,pyodideVersion,evaluatorSha256:sha256File(evaluator),practiceRevision:practiceCommit}};
    const practice=[];
    for (const {id,label} of drills) {
      const {input:{game,...input}}=await readFieldLabScenario(path.join(directory,id+'.json'),undefined,undefined,undefined,runtime);
      if (input.scenario.id!==id) throw Error('Each practice file must match its scenario ID.');
      practice.push({id,label,input});
    }
    const first=practice[0].input;
    if (practice.some(({input})=>input.scenario.season!==first.scenario.season ||
        JSON.stringify(input.gameInput)!==JSON.stringify(first.gameInput))) {
      throw Error('Choose one native season and kernel revision for the public Field Lab.');
    }
    const kernelPath=new URL(kernelRepository).pathname.replace(/\.git$/,'');
    const gameSource='https://raw.githubusercontent.com'+kernelPath+'/'+revision+'/seasons/'+first.scenario.season+'/';
    const assignments=new Map([...fieldLabAssets].filter(([name])=>name!=='/').map(([name,file])=>[name.slice(1),file]));
    assignments.set('runtime/KERNEL-LICENSE.txt',path.join(source,'LICENSE'));
    for (const name of ['PYODIDE-LICENSE.txt','CPYTHON-LICENSE.txt']) {
      assignments.set('runtime/'+name,fileURLToPath(new URL('./notices/'+name,import.meta.url)));
    }
    assignments.set('runtime/referee.mjs',path.join(sourceReferee,'referee.mjs'));
    assignments.set('runtime/'+wheel,evaluator);
    for(const name of webFiles)assignments.set('runtime/pyodide/'+name,path.join(pyodideFolder,name));
    await Promise.all([...assignments].map(async ([name,from])=>{
      const to=path.join(release,name);
      await mkdir(path.dirname(to),{recursive:true});
      await copyFile(from,to);
    }));
    await writeFile(path.join(release,'config.json'),JSON.stringify({
      practice,input:first,gameSource,wheel:'./runtime/'+wheel
    }));
    const notices='<p class="provenance">Runtime sources and licenses · '+
      '<a href="'+practiceRepository+'/tree/'+practiceCommit+'">Scenario inputs</a> · '+
      '<a href="./field-lab/runtime/KERNEL-LICENSE.txt">Kernel MIT notice</a> · '+
      '<a href="https://github.com/ehartye/frc-design-kernel/tree/'+revision+'/js/referee">Kernel source</a> · '+
      '<a href="https://github.com/pyodide/pyodide/tree/'+pyodideVersion+'">Pyodide source</a> · '+
      '<a href="./field-lab/runtime/PYODIDE-LICENSE.txt">Pyodide MPL-2.0 notice</a> · '+
      '<a href="https://github.com/python/cpython/tree/v'+pythonVersion+'">CPython source</a> · '+
      '<a href="./field-lab/runtime/CPYTHON-LICENSE.txt">CPython notice</a></p>';
    await writeFile(path.join(output,'field-lab.html'),page.replace('</main>',notices+'</main>'));
  } finally {
    await rm(scratch,{recursive:true,force:true});
  }
}
