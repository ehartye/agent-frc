import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {compileFieldLabConcept} from './concept-bot.mjs';
import {screenConceptLimits} from './concept-limit-screen.mjs';
import {readFieldLabScenario} from './launch-field-lab.mjs';
import {deriveNativeRoleDemand} from './role-handoff.mjs';
import {studyRows} from './strategy-comparison.mjs';
import {playNativeComparison} from './strategy-native.mjs';
import {evidenceReader, label} from './study-evidence.mjs';

const supportedSweeps = /^\/(drive\/(topSpeed|accel|rotation)|inputs\/\d+\/secondsPerPiece|storage\/(capacity\/[^/]+|transferTime)|outputs\/\d+\/(secondsPerPiece|successFraction|ranged\/firesWhileMoving\/successFraction)|endgame\/climbTime)\/value$/;
export const NATIVE_CONCEPT_SCOPE =
  'The planar comparison models serialized candidate port actions and retains native referee results. '+
  'Project release, transfer and return observations retain their basis. Simultaneous actions remain open. '+
  'Official robot-limit findings accompany each candidate and the team records its selection.';

export function candidateProgram(program,until) {
  return program.map(step=>({...step,activeUntil:until,conceptAction:true}));
}

export function prepareConceptAlternatives(input,context,study,documents,demand,bodies) {
  const {scenario,bindings}=input, {station,outcome,phase,matchWindowS}=demand.identity;
  const index=scenario.robots.findIndex(robot=>robot.alliance===study.side.toUpperCase() && robot.slot===context.slot);
  if(index<0)throw Error(context.id+': select an existing focal robot slot.');
  const fieldPhase=bindings.phases.find(row=>row.name===phase);
  if(!fieldPhase || fieldPhase.control==='NO_CONTROL' || matchWindowS[0]<fieldPhase.start || matchWindowS[1]>fieldPhase.end)
    throw Error(context.id+': the accepted role window needs a native control phase.');
  const operation={credited:'attempt',placed:'place',acquired:'acquire'}[outcome];
  const matchesRole=step=>step.operation===operation&&step.station===station;
  const focal=scenario.robots[index];
  const focalId=focal.alliance[0]+focal.slot;
  if((scenario.observations??[]).some(row=>Object.hasOwn(row.robots??{},focalId)))
    throw Error(context.id+': a project witness overrides the focal robot. Remove the override to compare its candidate physics.');
  if(station && !study.program.some(matchesRole))
    throw Error('The shared focal program needs the selected role’s exact station and outcome.');
  return study.roles.map(role=>{
    const body=bodies?.get(role.id)??compileFieldLabConcept(documents.get(role.id)), robots=[...scenario.robots];
    const program=role.program??study.program;
    const task=steps=>steps.filter(step=>step.operation).map(step=>[
      step.operation==='acquire'?'acquire':'release',step.station,step.maxPieces??null]);
    if(!isDeepStrictEqual(task(program),task(study.program)) || (station && !program.some(matchesRole)))
      throw Error(role.id+': candidate actions must preserve the common task, exact copies and workload caps.');
    for(const step of program) {
      if(step.notBefore===undefined || step.notBefore<matchWindowS[0] || step.notBefore>=matchWindowS[1])
        throw Error('Place each focal step in the accepted half-open role window.');
    }
    robots[index]={...focal,body:{bumperBand:focal.body?.bumperBand??scenario.body.bumperBand,...body},
      program:candidateProgram(program,matchWindowS[1])};
    return {...scenario,robots};
  });
}

export function verifyConceptRole(study,read) {
  const demand=read(study.roleDemand);
  const {identity,rules}=demand??{};
  const usable=demand?.status==='observed-opportunity' || (identity?.station===null && demand?.comparisonTrace);
  if(demand?.schema!=='agent-frc/role-demand@2' || !usable ||
    rules?.kernelRevision!==study.kernelRevision || (!rules.season && !rules.gameInput) ||
    identity?.focalRobot?.[0]!==study.side[0].toUpperCase() ||
    !isDeepStrictEqual(demand,deriveNativeRoleDemand(demand.source,read)))
    throw Error('Supply a verified native role-demand observation for the same side and revision. Unsupported or open roles need evidence before a native comparison.');
  return demand;
}

export async function readConceptContexts(study,demand,{dir,gameRuntime,roles,runtime,readScenario=readFieldLabScenario}) {
  const {rules}=demand;
  const contexts=studyRows(study.contexts,'context',2,16);
  const programs=(roles??study.roles).map(role=>({program:role.program??study.program}));
  const verified=[];
  for(const context of contexts){
    if(!label(context.basis) || !label(context.scenario) || path.isAbsolute(context.scenario) ||
      !Number.isSafeInteger(context.slot) || context.slot<1)
      throw Error('Give each context a relative native scenario, focal slot and basis.');
    const launch=await readScenario(path.resolve(dir,context.scenario),gameRuntime,
      {kernelRevision:study.kernelRevision,roleSelection:demand.source},
      {slot:context.slot,side:study.side,roles:programs,runtime});
    runtime=launch.runtime;
    const {input}=launch, {selection,scenario}=input;
    if(input.provenance.revision!==rules.kernelRevision || (scenario.season??null)!==rules.season ||
      !isDeepStrictEqual(input.gameName,rules.game) || !isDeepStrictEqual(input.gameInput,rules.gameInput) ||
      !isDeepStrictEqual(input.edition,rules.documents) || selection.level!==rules.eventContext.level ||
      !isDeepStrictEqual([...selection.events].sort(),[...rules.eventContext.events].sort()) ||
      (scenario.reading!==undefined && scenario.reading!==rules.reading))
      throw Error(context.id+': its native game inputs, document edition, event context or modeled reading differ from the role evidence.');
    verified.push({context,input});
  }
  return {contexts:verified,runtime};
}

export async function compareNativeConcepts(study,expansion,documents,{dir,projectRoot,gameRuntime,maxMatches,full,allowLong,log}) {
  if(study.profile!==undefined || !label(study.id) || !['blue','red'].includes(study.side) ||
    !/^[a-f0-9]{40}$/.test(study.kernelRevision) || !Array.isArray(study.program) || !study.program.length)
    throw Error('Give the native concept study an ID, accepted role, focal side, shared program and exact kernel revision.');
  for(const role of studyRows(study.roles,'candidate',2,8)){
    if(!label(role.basis) || Object.keys(role).some(key=>!['id','basis','concept','program','claims','limitEvidence'].includes(key)) ||
      (role.program!==undefined && !Array.isArray(role.program)))
      throw Error('Give candidate '+role.id+' a basis and concept pin. Candidate programs must preserve the common task.');
    if([role.claims,role.limitEvidence].some(ref=>ref!==undefined && (!label(ref?.path) || !/^[a-f0-9]{64}$/.test(ref?.sha256))))
      throw Error('Pin candidate '+role.id+' robot-limit Claims and coverage as {path, sha256} from the project root.');
  }
  const demand=verifyConceptRole(study,evidenceReader(projectRoot)), {rules}=demand;
  const contexts=studyRows(study.contexts,'context',2,16), samples=studyRows(study.samples,'sample');
  for(const sample of samples)
    if(!sample.draws || typeof sample.draws!=='object' || Array.isArray(sample.draws) ||
      !Object.values(sample.draws).every(draw=>Number.isFinite(draw) && draw>=0 && draw<1))
      throw Error('Sample '+sample.id+' needs named draws in [0, 1).');
  const axes=expansion.axes.filter(axis=>supportedSweeps.test(axis.pointer));
  const variants=expansion.variants.filter(variant=>supportedSweeps.test(variant.pointer));
  const openAxes=expansion.axes.filter(axis=>!supportedSweeps.test(axis.pointer)).map(({baseRole,pointer})=>({baseRole,pointer}));
  const candidates=[...expansion.baseRoles,...variants.filter(row=>row.status==='ok').map(row=>expansion.roles.find(role=>role.id===row.id))];
  const planned=candidates.length*contexts.length*samples.length;
  log('Planned '+planned+' native concept matches across '+contexts.length+' matched contexts.');
  if(planned>maxMatches){
    log('Stopped before play: '+planned+' matches exceed --max-matches '+maxMatches+'.');
    return {status:'stopped',reason:'max-matches',planned};
  }
  const expandedDocs=new Map([...documents,...variants.filter(row=>row.status==='ok').map(row=>[row.id,row.document])]);
  const bodies=new Map(candidates.map(role=>[role.id,compileFieldLabConcept(expandedDocs.get(role.id))]));
  const nativeStudy={...study,roles:candidates};
  const {contexts:verifiedContexts,runtime}=await readConceptContexts(study,demand,{dir,gameRuntime,roles:candidates});
  const prepared=verifiedContexts.map(({input,context})=>({input,context,
    alternatives:prepareConceptAlternatives(input,context,nativeStudy,expandedDocs,demand,bodies)}));
  const first=prepared[0], {events,level}=first.input.selection;
  const gameSelector=rules.season?{season:rules.season}:
    {snapshot:path.resolve(path.dirname(path.resolve(dir,first.context.scenario)),first.input.scenario.snapshot)};
  const selection={...gameSelector,events,level};
  const officialLimits=Object.fromEntries(study.roles.map(role=>[role.id,screenConceptLimits(documents.get(role.id),{
    runtime,selection,edition:rules.documents,reading:rules.reading,root:projectRoot,
    claimInput:role.claims,limitEvidence:role.limitEvidence,
  })]));
  const game=await runtime.loadReferee();
  try {
    const comparison=playNativeComparison(nativeStudy,prepared,game,{full,allowLong,log,expectedReading:rules.reading});
    return {status:'ok',comparison,axes,variants,openAxes,rules,role:demand.identity,officialLimits};
  } finally {
    game.close();
  }
}
