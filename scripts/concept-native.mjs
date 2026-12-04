import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {compileConceptBot} from './concept-bot.mjs';
import {readFieldLabScenario} from './launch-field-lab.mjs';
import {deriveNativeRoleDemand} from './role-handoff.mjs';
import {studyRows} from './strategy-comparison.mjs';
import {playNativeComparison} from './strategy-native.mjs';
import {evidenceReader, label} from './study-evidence.mjs';

const inch = .0254;
const inMetres = range => ({min:range.min*inch,max:range.max*inch});
const supportedSweeps = /^\/(drive\/(topSpeedInS|accelInS2|rotationDegS)|inputs\/0\/secondsPerPiece|storage\/(capacity\/[^/]+|transferS)|outputs\/0\/(secondsPerPiece|successFraction))\/value$/;
export const NATIVE_CONCEPT_SCOPE =
  'The planar comparison models serialized floor pickup and stationary ranged release from a commanded pose, with the candidate’s facing, aim travel and slew. '+
  'A project gives each commanded shot and any sampled miss velocity. Placement, multiple ports, moving shots, simultaneous actions and native robot limit screening remain open.';

function candidateBody(document) {
  const {length,width,height,bumper,speed,frameProfile,concept}=compileConceptBot(document);
  const [input]=concept.inputs, [output]=concept.outputs;
  const [piece]=input?.pieces??[];
  if(concept.inputs.length!==1 || concept.outputs.length!==1 ||
    output.kind!=='ranged' || output.ranged.firesWhileMoving ||
    concept.concurrency.intakeWhileScoring ||
    input.pieces.length!==1 || output.pieces.length!==1 || output.pieces[0]!==piece)
    throw Error(document.id+': this native study supports one floor intake and one stationary ranged output for the same piece. Other port behavior remains open.');
  return {
    length:length*inch,width:width*inch,height:height*inch,bumper:bumper*inch,speed:speed*inch,
    ...(frameProfile?{frameProfile}:{}),
    intake:{widthM:input.widthIn*inch,extensionM:input.extensionIn*inch},
    capacity:concept.storage.capacity[piece],
    concept:{
      id:concept.id, piece, drive:{...concept.drive,topSpeedInS:concept.drive.topSpeedInS*inch,accelInS2:concept.drive.accelInS2*inch},
      input:{id:input.id,face:input.face,secondsPerPiece:input.secondsPerPiece,heightM:inMetres(input.acquireHeightIn)},
      output:{id:output.id,face:output.face,secondsPerPiece:output.secondsPerPiece,successFraction:output.successFraction,
        aimToleranceDeg:output.ranged.aimToleranceDeg,elevationDeg:output.ranged.elevationDeg,turret:output.ranged.turret,
        heightM:output.ranged.releaseHeightIn*inch,speedMPerS:inMetres(output.ranged.launchSpeedInS)},
      transferS:concept.storage.transferS
    }
  };
}

function candidateProgram(program,concept,until) {
  return program.map(step=>{
    const next={...step,activeUntil:until};
    if(step.operation!=='attempt')return next;
    const {output}=concept, {uncertainty,velocityMPerS}=step.launch;
    if(output.successFraction!==1 && !uncertainty)
      throw Error(concept.id+': supply a common draw and a physical miss velocity for a non-certain output.');
    const programmedLaunch={...step.launch,heightM:output.heightM,commandedVelocityMPerS:velocityMPerS};
    if(uncertainty)programmedLaunch.uncertainty={...uncertainty,successFraction:output.successFraction};
    return {...next,launch:programmedLaunch};
  });
}

export function prepareConceptAlternatives(input,context,study,documents,demand,bodies) {
  const {scenario,bindings}=input, {station,outcome,phase,matchWindowS}=demand.identity;
  const index=scenario.robots.findIndex(robot=>robot.alliance===study.side.toUpperCase() && robot.slot===context.slot);
  if(index<0)throw Error(context.id+': select an existing focal robot slot.');
  const fieldPhase=bindings.phases.find(row=>row.name===phase);
  if(!fieldPhase || fieldPhase.control==='NO_CONTROL' || matchWindowS[0]<fieldPhase.start || matchWindowS[1]>fieldPhase.end)
    throw Error(context.id+': the accepted role window needs a native control phase.');
  const operation=outcome==='credited'?'attempt':'acquire', focal=scenario.robots[index];
  const focalId=focal.alliance[0]+focal.slot;
  if((scenario.observations??[]).some(row=>Object.hasOwn(row.robots??{},focalId)))
    throw Error(context.id+': a project witness overrides the focal robot. Remove the override to compare its candidate physics.');
  if(!study.program.some(step=>step.operation===operation && step.station===station))
    throw Error('The shared focal program needs the selected role’s exact station and outcome.');
  for(const step of study.program) {
    if(step.notBefore===undefined || step.notBefore<matchWindowS[0] || step.notBefore>=matchWindowS[1])
      throw Error('Place each shared focal step in the accepted half-open role window.');
  }
  return study.roles.map(role=>{
    const body=bodies?.get(role.id)??candidateBody(documents.get(role.id)), robots=[...scenario.robots];
    for(const step of study.program) {
      if(step.operation==='acquire' && !bindings.supplies.some(row=>row.key===step.station && row.piece===body.concept.piece))
        throw Error(role.id+': the input does not handle the native piece at '+step.station+'.');
    }
    robots[index]={...focal,body:{bumperBand:focal.body?.bumperBand??scenario.body.bumperBand,...body},
      program:candidateProgram(study.program,body.concept,matchWindowS[1])};
    return {...scenario,robots};
  });
}

export async function compareNativeConcepts(study,expansion,documents,{dir,projectRoot,gameRuntime,maxMatches,full,allowLong,log}) {
  if(study.profile!==undefined || !label(study.id) || !['blue','red'].includes(study.side) ||
    !/^[a-f0-9]{40}$/.test(study.kernelRevision) || !Array.isArray(study.program) || !study.program.length)
    throw Error('Give the native concept study an ID, accepted role, focal side, shared program and exact kernel revision.');
  for(const role of studyRows(study.roles,'candidate',2,8))
    if(!label(role.basis) || Object.keys(role).some(key=>!['id','basis','concept'].includes(key)))
      throw Error('Give candidate '+role.id+' a basis and concept pin. Every candidate uses the study’s shared program.');
  const read=evidenceReader(projectRoot), demand=read(study.roleDemand);
  const {identity,rules}=demand;
  if(demand?.schema!=='agent-frc/role-demand@2' || demand.status!=='observed-opportunity' ||
    rules?.kernelRevision!==study.kernelRevision || !identity?.station ||
    identity.focalRobot?.[0]!==study.side[0].toUpperCase() ||
    !isDeepStrictEqual(demand,deriveNativeRoleDemand(demand.source,read)))
    throw Error('Supply a verified native role-demand observation for the same side and revision. Unsupported or open roles need evidence before a native comparison.');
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
  const bodies=new Map(candidates.map(role=>[role.id,candidateBody(expandedDocs.get(role.id))]));
  const nativeStudy={...study,roles:candidates};
  const prepared=[];
  let runtime;
  for(const context of contexts) {
    if(!label(context.basis) || !label(context.scenario) || path.isAbsolute(context.scenario) ||
      !Number.isSafeInteger(context.slot) || context.slot<1)
      throw Error('Give each context a relative native scenario, focal slot and basis.');
    const launch=await readFieldLabScenario(path.resolve(dir,context.scenario),gameRuntime,
      {kernelRevision:study.kernelRevision,roleSelection:demand.source},
      {slot:context.slot,side:study.side,roles:[{program:study.program}],runtime});
    runtime=launch.runtime;
    const {input}=launch, {selection}=input;
    if((input.scenario.season??null)!==rules.season || !isDeepStrictEqual(input.gameName,rules.game) ||
      !isDeepStrictEqual(input.edition,rules.documents) || selection.level!==rules.eventContext.level ||
      !isDeepStrictEqual([...selection.events].sort(),[...rules.eventContext.events].sort()))
      throw Error(context.id+': its game, document edition or event context differs from the role evidence.');
    const alternatives=prepareConceptAlternatives(input,context,nativeStudy,expandedDocs,demand,bodies);
    prepared.push({context,input,alternatives});
  }
  const game=await runtime.loadReferee();
  try {
    const comparison=playNativeComparison(nativeStudy,prepared,game,{full,allowLong,log,expectedReading:rules.reading});
    return {status:'ok',comparison,axes,variants,openAxes,rules,role:demand.identity};
  } finally {
    game.close();
  }
}
