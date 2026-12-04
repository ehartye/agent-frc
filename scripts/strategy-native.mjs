import {lstat,readFile,realpath,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {isDeepStrictEqual,parseArgs} from 'node:util';
import {createFieldLab} from './field-lab.mjs';
import {readFieldLabScenario} from './launch-field-lab.mjs';
import {studyRows,summarizeComparison} from './strategy-comparison.mjs';
import {digest,maxStudyBytes} from './study-evidence.mjs';
import {nativeStrategyPage} from './strategy-native-report.mjs';

const label=value=>typeof value==='string' && value.trim().length>0;
const chance=value=>Number.isFinite(value) && value>=0 && value<=1;
const velocity=value=>Array.isArray(value) && value.length===3 && value.every(Number.isFinite);
const maxDefault=2000;
const secondsGuideline=300;

function checkStudy(study,maxMatches) {
  if(study?.schema!=='agent-frc/alliance-study@1' || !label(study.id) ||
      !['blue','red'].includes(study.side) || !/^[a-f0-9]{40}$/.test(study.kernelRevision) ||
      study.profile!==undefined)
    throw Error('Give the native alliance study an ID, focal side and exact prepared kernel revision.');
  const roles=studyRows(study.roles,'role',2,12);
  const contexts=studyRows(study.contexts,'context',2,16);
  const samples=studyRows(study.samples,'sample');
  for(const role of roles) {
    if(!label(role.basis) || !Array.isArray(role.program) ||
        Object.keys(role).some(key=>!['id','basis','program'].includes(key)))
      throw Error('Role '+role.id+' needs a basis and a focal robot program.');
  }
  for(const context of contexts) {
    if(!label(context.basis) || !label(context.scenario) || path.isAbsolute(context.scenario) ||
        !Number.isSafeInteger(context.slot) || context.slot<1 ||
        Object.keys(context).some(key=>!['id','basis','scenario','slot'].includes(key)))
      throw Error('Context '+context.id+' needs a basis, a relative Field Lab scenario and a focal slot.');
  }
  for(const sample of samples) {
    if(!sample.draws || typeof sample.draws!=='object' || Array.isArray(sample.draws) ||
        !Object.values(sample.draws).every(draw=>chance(draw) && draw<1))
      throw Error('Sample '+sample.id+' needs named draws in [0, 1).');
  }
  if(!Number.isSafeInteger(maxMatches) || maxMatches<1)
    throw Error('--max-matches needs a positive whole number.');
  const planned=roles.length*contexts.length*samples.length;
  if(planned>maxMatches)throw Error('Planned '+planned+' matches exceeds --max-matches '+maxMatches+'.');
  return planned;
}

function sampledAction(step,sample) {
  if(step.launch?.uncertainty===undefined)return step;
  const {uncertainty,...launch}=step.launch;
  if(step.operation!=='attempt' || !label(uncertainty?.draw) || !chance(uncertainty.successFraction) ||
      !velocity(uncertainty.missVelocityMPerS))
    throw Error('An uncertain launch needs a named draw, a success fraction and a physical miss velocity.');
  const draw=sample.draws[uncertainty.draw];
  if(!Object.hasOwn(sample.draws,uncertainty.draw) || !chance(draw) || draw===1)
    throw Error('Sample '+sample.id+' needs draw '+uncertainty.draw+' in [0, 1).');
  return {...step,launch:{...launch,velocityMPerS:draw<uncertainty.successFraction?
    launch.velocityMPerS:uncertainty.missVelocityMPerS}};
}

/** Resolve project-declared uncertainty before the planar motion and referee see the release. */
export function sampledScenario(scenario,sample) {
  return {...scenario,robots:scenario.robots.map(robot=>({
    ...robot,program:robot.program.map(step=>sampledAction(step,sample))
  }))};
}

function scoreTrial(input,scenario,sample,referee,full) {
  const lab=createFieldLab({...input,scenario},referee);
  try {
    lab.advance(lab.horizon);
    const {frames,replies,...result}=lab.result;
    const reading=result.referee.readings.find(row=>row.reading===result.modeledReading);
    const {tests}=input.bindings.matchPointTests.find(row=>row.reading===result.modeledReading);
    const scoringOpen=reading.undecided.filter(row=>tests.includes(row.test));
    const native=reading.score;
    const blue=native.alliances?.BLUE?.match_points?.si;
    const red=native.alliances?.RED?.match_points?.si;
    const score=Number.isFinite(blue) && Number.isFinite(red)?{blue,red}:null;
    const status=score && native.complete && !scoringOpen.length?'complete':'open';
    return {sample:sample.id,score,status,scoringOpen,match:full?{...result,frames,replies}:result};
  } finally {
    lab.close();
  }
}

function averageScore(trials) {
  if(trials.some(trial=>trial.status!=='complete'))return null;
  return Object.fromEntries(['blue','red'].map(side=>[
    side,trials.reduce((sum,trial)=>sum+trial.score[side],0)/trials.length
  ]));
}

function studyBasis(input) {
  const {game,selection,provenance,scenario}=input;
  return {game,selection:{...selection,events:[...selection.events].sort()},provenance,reading:scenario.reading};
}

/** Compare complete native match results. The baseline and each alternative face the same context and draw. */
export function playNativeComparison(study,prepared,gameModel,{full=false,allowLong=false,log=()=>{},expectedReading}={}) {
  const {roles,side,samples}=study;
  const [{input:first}]=prepared;
  const basis=studyBasis(first);
  if(basis.provenance.revision!==study.kernelRevision || prepared.some(item=>!isDeepStrictEqual(studyBasis(item.input),basis)))
    throw Error('Match the kernel revision, game, event context and reading across all study contexts.');
  const contexts=prepared.map(({context,input})=>({...context,field:{
    phases:input.bindings.phases,
    stations:[
      ...input.bindings.supplies.filter(row=>row.alliance===null || row.alliance===side.toUpperCase())
        .map(({key})=>({key,outcome:'acquired'})),
      ...input.scenario.targets.map(key=>({key,outcome:'credited'}))
    ]
  }}));
  const opponent=side==='blue'?'red':'blue';
  const cells=[];
  const planned=prepared.length*roles.length*samples.length;
  const timed=Math.min(3,planned);
  const started=performance.now();
  const referee=gameModel.referee(first.game);
  let played=0, modeledReading;
  for(const {context,input,alternatives} of prepared) {
    for(const [index,role] of roles.entries()) {
      const trials=samples.map(sample=>{
        const scenario=sampledScenario(alternatives[index],sample);
        const trial=scoreTrial(input,scenario,sample,referee,full);
        if(expectedReading!==undefined && trial.match.modeledReading!==expectedReading)
          throw Error('The modeled referee reading differs from the selected role evidence.');
        if(modeledReading===undefined)modeledReading=trial.match.modeledReading;
        else if(trial.match.modeledReading!==modeledReading)throw Error('Choose the same modeled reading for every trial.');
        const elapsed=(performance.now()-started)/1000;
        if(++played===timed) {
          const projected=elapsed/timed*planned;
          log('Timed '+timed+' matches. Projected '+Math.round(projected)+' s for '+planned+' matches.');
          if(projected>secondsGuideline && !allowLong)
            throw Error('The projected run exceeds the '+secondsGuideline+' s study guideline. Narrow the study or use --allow-long.');
        }
        if(elapsed>secondsGuideline && !allowLong)
          throw Error('The run reached the '+secondsGuideline+' s study guideline. Narrow the study or use --allow-long.');
        return trial;
      });
      const score=averageScore(trials);
      cells.push({context:context.id,role:role.id,focal:{side,slot:context.slot},score,
        margin:score===null?null:score[side]-score[opponent],trials,
        contribution:{status:'open',reason:'Station-level paid credit needs an attributable native witness.'}});
    }
  }
  const profile={game:first.gameName,edition:first.edition};
  const complete=cells.every(cell=>cell.score!==null);
  const comparison=complete?summarizeComparison({profile,side,roles,contexts},cells):
    {schema:'agent-frc/alliance-comparison@1',cells,contexts,side};
  return {...comparison,study:study.id,status:complete?'complete':'open',
    ...(complete?{}:{reason:'At least one native trial has an incomplete score or undecided match-point test.'}),
    provenance:basis.provenance,selection:basis.selection,modeledReading,samples,plannedMatches:planned,
    scope:'Paired native match points under the supplied contexts and physical draws. Each supplied draw has equal weight.'};
}

async function reportDestinations({out,html,'project-root':projectRoot='.'}) {
  const root=await realpath(projectRoot);
  const located=async file=>path.join(await realpath(path.dirname(path.resolve(file))),path.basename(file));
  const [comparison,report]=await Promise.all([located(out),located(html)]);
  const relative=path.relative(root,comparison);
  if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))
    throw Error('Save the comparison inside the project root so the role handoff can read it.');
  if(!path.relative(comparison,report))
    throw Error('Choose distinct paths for the comparison JSON and the HTML report.');
  for(const file of [comparison,report]){
    try { await lstat(file); }
    catch(error) { if(error.code==='ENOENT')continue; throw error; }
    throw Error('Choose a new filename for '+file+'.');
  }
  return {comparison,report,relative:relative.split(path.sep).join('/')};
}

export async function launchNativeStrategy(args) {
  const {values}=parseArgs({args,options:{
    study:{type:'string'},out:{type:'string'},html:{type:'string'},'project-root':{type:'string'},'game-runtime':{type:'string'},
    'max-matches':{type:'string'},'allow-long':{type:'boolean'},full:{type:'boolean'}
  }});
  if(!values.study || !values.out)
    throw Error('Use strategy-lab.mjs --study STUDY.json --out RESULTS.json [--html REPORT.html] [--project-root DIRECTORY] [--game-runtime DIRECTORY] [--max-matches COUNT] [--allow-long] [--full].');
  const study=JSON.parse(await readFile(values.study,'utf8'));
  const planned=checkStudy(study,Number(values['max-matches']??maxDefault));
  const view=values.html?await reportDestinations(values):null;
  const log=message=>console.error(message);
  log('Planned '+planned+' matches across '+study.roles.length+' roles, '+study.contexts.length+' contexts and '+study.samples.length+' samples.');
  const directory=path.dirname(path.resolve(values.study));
  const prepared=[];
  let runtime;
  for(const context of study.contexts) {
    const launch=await readFieldLabScenario(path.resolve(directory,context.scenario),values['game-runtime'],
      {kernelRevision:study.kernelRevision},{slot:context.slot,side:study.side,roles:study.roles,runtime});
    runtime=launch.runtime;
    prepared.push({context,...launch});
  }
  const gameModel=await runtime.loadReferee();
  try {
    const comparison=playNativeComparison(study,prepared,gameModel,
      {full:values.full,allowLong:values['allow-long'],log});
    const bytes=Buffer.from(JSON.stringify(comparison,null,2)+'\n');
    if(!view){
      await writeFile(values.out,bytes,{flag:'wx'});
      return;
    }
    if(bytes.length>maxStudyBytes)
      throw Error('Role selection needs a comparison JSON up to 32 MB. Omit --full or narrow the study.');
    const page=nativeStrategyPage(comparison,{path:view.relative,sha256:digest(bytes)});
    await writeFile(view.comparison,bytes,{flag:'wx'});
    try {
      await writeFile(view.report,page,{flag:'wx'});
    } catch(error) {
      throw Error('Saved the comparison JSON at '+view.comparison+'. The HTML report could not be written. Keep the comparison and retry with two new output names. '+error.message,
        {cause:error});
    }
  } finally {
    gameModel.close();
  }
}
