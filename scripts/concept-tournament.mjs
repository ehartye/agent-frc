import path from 'node:path';
import {readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {LABELS, toSI} from './concept-bot.mjs';
import {expandConceptStudy} from './concept-study.mjs';
import {STUDY_SCHEMA,compareKernelConcepts,KERNEL_CONCEPT_SCOPE} from './concept-study-kernel.mjs';

export const RESULTS_SCHEMA='agent-frc/concept-results@1';
export const DEFAULT_MAX_MATCHES=2000;
// The merge-time guideline of docs/testing-methodology.md, and the matches timed to project the run.
export const TIME_GUIDELINE_S=300, TIMED_MATCHES=3;
const HELD_AT_BASE='Other swept quantities are held at their base values.';

const label=value=>typeof value==='string' && value.trim().length>0;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const decode=bytes=>JSON.parse(bytes.toString('utf8').replace(/^﻿/,''));
const tidy=n=>Number(n.toPrecision(12));
const round3=n=>Number(n.toFixed(3));
const posix=file=>file.split(path.sep).join('/');

function makeRng(seed=0x5eeda11e) {
  let state=seed>>>0;
  return ()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/0x100000000;};
}

function sampleSE(values) {
  if(values.length<2)return 0;
  const mean=values.reduce((a,b)=>a+b,0)/values.length;
  const variance=values.reduce((a,b)=>a+(b-mean)**2,0)/(values.length-1);
  return Math.sqrt(variance/values.length);
}

function popSD(values) {
  if(values.length<2)return 0;
  const mean=values.reduce((a,b)=>a+b,0)/values.length;
  return Math.sqrt(values.reduce((a,b)=>a+(b-mean)**2,0)/values.length);
}

function quantile(sorted,q) {
  if(!sorted.length)return null;
  const pos=(sorted.length-1)*q, lo=Math.floor(pos), hi=Math.ceil(pos);
  return lo===hi?sorted[lo]:sorted[lo]+(sorted[hi]-sorted[lo])*(pos-lo);
}

function pairedMarginsFor(roleId,ctxList,cellMap,side='blue') {
  const opp=side==='blue'?'red':'blue';
  const out=[];
  for(const ctx of ctxList){
    const cell=cellMap.get(roleId+'\u0000'+ctx.id);
    if(!cell)return null;
    if(Array.isArray(cell.trials) && cell.trials.length && cell.trials.every(t=>t?.score && Number.isFinite(t.score[side]) && Number.isFinite(t.score[opp]))){
      for(const t of cell.trials)out.push(t.score[side]-t.score[opp]);
    } else if(Number.isFinite(cell.margin)){
      out.push(cell.margin);
    } else {
      return null;
    }
  }
  return out;
}

function bootstrapBreakEvenInterval(pointPairedMargins,runnerUpPaired,atIndex,values,resamples=400) {
  const n=runnerUpPaired?.length??0;
  if(n<2 || !pointPairedMargins.every(arr=>arr && arr.length===n))return null;
  const rng=makeRng(0x5eeda11e + atIndex*31 + values.length*7);
  const lows=[], highs=[];
  let noLow=0, noHigh=0;
  for(let b=0;b<resamples;b++){
    const idxs=Array.from({length:n},()=>Math.floor(rng()*n));
    const ruMean=idxs.reduce((s,i)=>s+runnerUpPaired[i],0)/n;
    const comp=pointPairedMargins.map(arr=>idxs.reduce((s,i)=>s+arr[i],0)/n >= ruMean);
    if(!comp[atIndex]){noLow++;noHigh++;continue;}
    let lo=atIndex, hi=atIndex;
    while(lo>0 && comp[lo-1])lo--;
    while(hi<comp.length-1 && comp[hi+1])hi++;
    if(lo>0)lows.push(values[lo-1]); else noLow++;
    if(hi<comp.length-1)highs.push(values[hi+1]); else noHigh++;
  }
  lows.sort((a,b)=>a-b);
  highs.sort((a,b)=>a-b);
  return {
    resamples,
    low: lows.length?{lo:tidy(quantile(lows,0.025)),hi:tidy(quantile(lows,0.975)),noBreakEvenShare:round3(noLow/resamples)}:{lo:null,hi:null,noBreakEvenShare:round3(noLow/resamples)},
    high: highs.length?{lo:tidy(quantile(highs,0.025)),hi:tidy(quantile(highs,0.975)),noBreakEvenShare:round3(noHigh/resamples)}:{lo:null,hi:null,noBreakEvenShare:round3(noHigh/resamples)},
  };
}

// The cost of a candidate, from its document .
// assumedShare is the share of its labelled numbers (quantities and ranges) labelled `assumed`.
export function costSignals(doc) {
  const outputs=doc.outputs??[], ranged=outputs.filter(o=>o?.kind==='ranged').map(o=>o.ranged??{});
  let labelled=0, assumed=0;
  const walk=x=>{
    if(Array.isArray(x)){x.forEach(walk);return;}
    if(!x || typeof x!=='object')return;
    if(LABELS.includes(x.label) && (Number.isFinite(x.value) || Number.isFinite(x.min))){labelled++;if(x.label==='assumed')assumed++;}
    Object.values(x).forEach(walk);
  };
  walk(doc);
  let massLbMax=null;
  if(doc.mass && typeof doc.mass==='object'){
    const rawMax=Number.isFinite(doc.mass.max)?doc.mass.max:doc.mass.value;
    if(Number.isFinite(rawMax)&&typeof doc.mass.unit==='string')massLbMax=tidy(toSI(rawMax,'mass',doc.mass.unit)/0.45359237);
  }
  return {massLbMax,inputPorts:(doc.inputs??[]).length,outputPorts:outputs.length,
    ranged:ranged.length>0,turret:ranged.some(r=>r.turret!=null),
    adjustableElevation:ranged.some(r=>Number.isFinite(r.elevation?.min) && r.elevation.max>r.elevation.min),
    firesWhileMoving:ranged.some(r=>r.firesWhileMoving!==null && r.firesWhileMoving!==false && typeof r.firesWhileMoving==='object'),
    assumedShare:labelled?assumed/labelled:null};
}

// Input ports + output ports + turret + adjustable elevation + fires while moving.
export const featureCount=s=>s.inputPorts+s.outputPorts+[s.turret,s.adjustableElevation,s.firesWhileMoving].filter(Boolean).length;

// First place: the highest mean margin, then the highest worst margin, then the lower ID.
const byStanding=(a,b)=>b.meanMargin-a.meanMargin || b.worstMargin-a.worstMargin || (a.id<b.id?-1:a.id>b.id?1:0);
const firstOf=rows=>[...rows].sort(byStanding)[0];

// The analysis over played cells: {baseRoles: [{id, concept?}], contexts: [{id}], cells: [{role, context, margin}],
// axes and variants as expandConceptStudy returns them, signals: {<roleId>: costSignals}}.
export function analyzeTournament({
  baseRoles,contexts,cells,axes=[],variants=[],signals={},scoreLabel='paid match points',
  side='blue',partnerSets=[],referenceCandidate=null,scenarioSweeps=[],rateLimitsInEffect=null,
}) {
  const cellMap=new Map(cells.map(c=>[c.role+'\u0000'+c.context,c]));
  const margin=new Map(cells.map(c=>[c.role+'\u0000'+c.context,c.margin]));
  const baseContexts=contexts.filter(c=>!c.scenarioAxis);
  const activeContexts=baseContexts.length?baseContexts:contexts;
  const standing=(id,ctxList=activeContexts)=>{
    const margins=ctxList.map(c=>margin.get(id+'\u0000'+c.id));
    if(margins.some(m=>!Number.isFinite(m)))return null;
    // Rounded to 12 significant digits, so sums of fractional expected points compare exactly.
    return {id,margins:margins.map(tidy),meanMargin:tidy(margins.reduce((a,b)=>a+b,0)/margins.length),worstMargin:tidy(Math.min(...margins))};
  };
  const base=baseRoles.map(role=>{
    const row=standing(role.id,activeContexts);
    if(!row)throw Error('Role '+role.id+' needs a played margin in every context.');
    return {...row,concept:role.concept??null};
  });
  // Regret against the best base candidate in each context; variants are not candidates.
  const best=activeContexts.map((_,i)=>Math.max(...base.map(b=>b.margins[i])));
  const ranked=[...base].sort(byStanding).map((b,i)=>{
    const s=signals[b.id]??null;
    const paired=pairedMarginsFor(b.id,activeContexts,cellMap,side);
    const se=paired?round3(sampleSE(paired)):0;
    const ci=paired&&paired.length>=2?[round3(b.meanMargin-1.96*se),round3(b.meanMargin+1.96*se)]:null;
    return {rank:i+1,id:b.id,concept:b.concept,meanMargin:b.meanMargin,worstMargin:b.worstMargin,
      pairedSE:se,marginCI95:ci,
      maximumRegret:tidy(Math.max(...b.margins.map((m,j)=>best[j]-m))),
      margins:Object.fromEntries(activeContexts.map((c,j)=>[c.id,b.margins[j]])),
      costSignals:s,featureCount:s?featureCount(s):null};
  });
  // Pareto: no other candidate has a higher or equal mean margin with a lower or equal massLb.max and feature
  // count, and is strictly better in one of them. A candidate without a mass is not compared.
  const comparable=r=>r.costSignals && Number.isFinite(r.costSignals.massLbMax);
  const dominates=(o,r)=>o.meanMargin>=r.meanMargin && o.costSignals.massLbMax<=r.costSignals.massLbMax && o.featureCount<=r.featureCount &&
    (o.meanMargin>r.meanMargin || o.costSignals.massLbMax<r.costSignals.massLbMax || o.featureCount<r.featureCount);
  const ranking=ranked.map(r=>({...r,pareto:comparable(r)?!ranked.some(o=>o!==r && comparable(o) && dominates(o,r)):null}));
  const leader=ranking[0].id, second=ranking[1];
  // What puts the leader ahead of second place: the mean margin, the worst margin, or only the ID order.
  const leaderDecidedBy=!second || ranking[0].meanMargin>second.meanMargin?'meanMargin':
    ranking[0].worstMargin>second.worstMargin?'worstMargin':'id';

  const played=new Map(variants.filter(v=>v.status==='ok').map(v=>[v.id,standing(v.id,activeContexts)]).filter(([,row])=>row));
  const axisOf=v=>axes.find(a=>a.baseRole===v.baseRole && a.pointer===v.pointer);
  // A flip: one assumed variant, standing in for its base candidate, puts a different candidate first.
  const flips=[];
  for(const v of variants){
    if(!played.has(v.id) || axisOf(v)?.label!=='assumed')continue;
    const next=firstOf(base.map(b=>b.id===v.baseRole?{...played.get(v.id),id:b.id}:b)).id;
    if(next!==leader)flips.push({variant:v.id,pointer:v.pointer,value:v.value,newLeader:next});
  }

  const competitiveRanges=axes.map(axis=>{
    const role=axis.baseRole, runnerUp=firstOf(base.filter(b=>b.id!==role));
    const runnerUpPaired=pairedMarginsFor(runnerUp.id,activeContexts,cellMap,side);
    const points=[];
    const pointPaired=[];
    for(const value of axis.values){
      const isBase=value===tidy(axis.base);
      const vid=isBase?role:variants.find(v=>v.baseRole===role && v.pointer===axis.pointer && v.value===value && v.status==='ok')?.id;
      const row=isBase?base.find(b=>b.id===role):played.get(vid);
      if(!row)continue;
      points.push({value,meanMargin:row.meanMargin,worstMargin:row.worstMargin,competitive:row.meanMargin>=runnerUp.meanMargin});
      pointPaired.push(vid?pairedMarginsFor(vid,activeContexts,cellMap,side):null);
    }
    const at=points.findIndex(p=>p.value===tidy(axis.base));
    const entry={role,pointer:axis.pointer,label:axis.label,base:axis.base,runnerUp:runnerUp.id,
      runnerUpMeanMargin:runnerUp.meanMargin,competitiveAtBase:points[at].competitive};
    if(entry.competitiveAtBase){
      let lo=at,hi=at;
      while(lo>0 && points[lo-1].competitive)lo--;
      while(hi<points.length-1 && points[hi+1].competitive)hi++;
      const interval=bootstrapBreakEvenInterval(pointPaired,runnerUpPaired,at,points.map(p=>p.value));
      Object.assign(entry,{range:[points[lo].value,points[hi].value],
        breakEven:{low:lo>0?points[lo-1].value:null,high:hi<points.length-1?points[hi+1].value:null},
        ...(interval?{breakEvenInterval:interval}:{})});
    } else {
      // Not competitive at base: the nearest swept value on each side where it would match or overtake runnerUp.
      const nearest=list=>list.find(p=>p.competitive)?.value??null;
      Object.assign(entry,{range:null,breakEven:{low:null,high:null},
        overtakes:{low:nearest(points.slice(0,at).reverse()),high:nearest(points.slice(at+1))}});
    }
    if(rateLimitsInEffect?.firePerS && /\/outputs\/\d+\/secondsPerPiece\/value$/.test(axis.pointer)){
      const capped=points.map(p=>p.value).filter(v=>v>0 && (1/v)>rateLimitsInEffect.firePerS);
      if(capped.length)entry.rateCappedValues=capped;
    }
    return {...entry,margins:points,heldAtBase:true,
      statement:'Competitive where the mean margin is at least '+runnerUp.id+'’s '+runnerUp.meanMargin+' '+scoreLabel+'. '+HELD_AT_BASE};
  });

  // Scenario-level break-evens (e.g. corridor speed_factor or rate-limit sweeps).
  const scenarioBreakEvens=[];
  for(const sw of scenarioSweeps){
    for(const role of baseRoles){
      const points=[];
      const pointPaired=[];
      const runnerUpPairedByVal=[];
      for(const value of sw.values){
        const ctxList=value===sw.base?activeContexts:contexts.filter(c=>c.scenarioAxis===sw.id && c.scenarioValue===value);
        if(!ctxList.length)continue;
        const row=standing(role.id,ctxList);
        const others=baseRoles.filter(b=>b.id!==role.id).map(b=>standing(b.id,ctxList)).filter(Boolean);
        if(!row || !others.length)continue;
        const ru=firstOf(others);
        points.push({value,meanMargin:row.meanMargin,runnerUp:ru.id,runnerUpMeanMargin:ru.meanMargin,competitive:row.meanMargin>=ru.meanMargin});
        pointPaired.push(pairedMarginsFor(role.id,ctxList,cellMap,side));
        runnerUpPairedByVal.push(pairedMarginsFor(ru.id,ctxList,cellMap,side));
      }
      const at=points.findIndex(p=>p.value===sw.base);
      if(at<0)continue;
      const entry={role:role.id,axis:sw.id,kind:sw.kind,target:sw.target??null,base:sw.base,competitiveAtBase:points[at].competitive};
      if(entry.competitiveAtBase){
        let lo=at, hi=at;
        while(lo>0 && points[lo-1].competitive)lo--;
        while(hi<points.length-1 && points[hi+1].competitive)hi++;
        const diffs=pointPaired.map((arr,i)=>arr&&runnerUpPairedByVal[i]&&arr.length===runnerUpPairedByVal[i].length?arr.map((v,k)=>v-runnerUpPairedByVal[i][k]):null);
        const zeros=diffs[at]?diffs[at].map(()=>0):null;
        const interval=bootstrapBreakEvenInterval(diffs,zeros,at,points.map(p=>p.value));
        Object.assign(entry,{range:[points[lo].value,points[hi].value],
          breakEven:{low:lo>0?points[lo-1].value:null,high:hi<points.length-1?points[hi+1].value:null},
          ...(interval?{breakEvenInterval:interval}:{})});
      } else {
        const nearest=list=>list.find(p=>p.competitive)?.value??null;
        Object.assign(entry,{range:null,breakEven:{low:null,high:null},
          overtakes:{low:nearest(points.slice(0,at).reverse()),high:nearest(points.slice(at+1))}});
      }
      scenarioBreakEvens.push({...entry,margins:points});
    }
  }

  // Partner versatility summary across named partnerSets.
  let partnerVersatility=null;
  if(partnerSets.length){
    const refId=referenceCandidate && baseRoles.some(r=>r.id===referenceCandidate)?referenceCandidate:baseRoles[0].id;
    const byCandidate=baseRoles.map(role=>{
      const byPartnerSet={};
      const lifts=[];
      const ses=[];
      let worst=null;
      for(const ps of partnerSets){
        const ctxList=activeContexts.filter(c=>c.partnerSet===ps.id);
        if(!ctxList.length)continue;
        const candPaired=pairedMarginsFor(role.id,ctxList,cellMap,side);
        const refPaired=pairedMarginsFor(refId,ctxList,cellMap,side);
        if(!candPaired || !refPaired || candPaired.length!==refPaired.length)continue;
        const meanM=round3(candPaired.reduce((a,b)=>a+b,0)/candPaired.length);
        const pairedLifts=candPaired.map((v,i)=>v-refPaired[i]);
        const lift=round3(pairedLifts.reduce((a,b)=>a+b,0)/pairedLifts.length);
        const se=round3(sampleSE(pairedLifts));
        byPartnerSet[ps.id]={meanMargin:meanM,liftOverReference:lift,pairedSE:se,matches:candPaired.length};
        lifts.push(lift);
        ses.push(se);
        if(!worst || lift<worst.liftOverReference || (lift===worst.liftOverReference && meanM<worst.meanMargin)){
          worst={id:ps.id,meanMargin:meanM,liftOverReference:lift};
        }
      }
      const meanLift=lifts.length?round3(lifts.reduce((a,b)=>a+b,0)/lifts.length):0;
      const liftSpread=lifts.length?round3(Math.max(...lifts)-Math.min(...lifts)):0;
      const betweenSetSD=round3(popSD(lifts));
      const withinSetSeedSE=ses.length?round3(Math.sqrt(ses.reduce((a,b)=>a+b*b,0)/ses.length)):0;
      const signalToNoiseRatio=withinSetSeedSE>0?round3(betweenSetSD/withinSetSeedSE):null;
      return {id:role.id,referenceCandidate:refId,meanLift,liftSpread,betweenSetSD,withinSetSeedSE,signalToNoiseRatio,worstPartnerSet:worst,byPartnerSet};
    });
    partnerVersatility={referenceCandidate:refId,partnerSets:partnerSets.map(ps=>({id:ps.id,basis:ps.basis,sameAsFocal:Boolean(ps.sameAsFocal)})),candidates:byCandidate};
  }

  return {leader,leaderDecidedBy,ranking,fragility:{fragile:flips.length>0,flips},competitiveRanges,
    ...(scenarioBreakEvens.length?{scenarioBreakEvens}:{}),
    ...(partnerVersatility?{partnerVersatility}:{}),
    invalidVariants:variants.filter(v=>v.status==='invalid').map(({id,baseRole,pointer,value,error})=>({id,baseRole,pointer,value,error}))};
}

// Reads a {file, sha256} pin from the study's folder and verifies its digest.
function readPin(dir,ref,what) {
  if(!ref || typeof ref!=='object' || !label(ref.file) || !/^[a-f0-9]{64}$/.test(ref.sha256))
    throw Error(what+' must be pinned as {file, sha256}.');
  const file=path.resolve(dir,ref.file);
  let bytes;
  try{bytes=readFileSync(file);}catch{throw Error(what+' file '+ref.file+' cannot be read.');}
  if(hash(bytes)!==ref.sha256)throw Error('Source digest mismatch for '+ref.file+' ('+what+').');
  return {file,bytes};
}

// The better direction of each sweepable quantity: faster, quicker to accelerate and turn, more accurate and holding
// more pieces is better; a shorter time per piece or transfer is better. concept-select bounds a premise only on the
// worse side of this direction, and leaves the better side at the validity limit.
const HIGHER=new Set(['topSpeed','accel','rotation','successFraction','liftRate']), LOWER=new Set(['secondsPerPiece','transferTime','climbTime']);
export function betterDirection(pointer) {
  const fields=pointer.split('/').slice(1,-1), field=fields.at(-1);
  if(fields[0]==='storage' && fields[1]==='capacity')return 'higher';
  if(HIGHER.has(field))return 'higher';
  if(LOWER.has(field))return 'lower';
  throw Error('No better direction is defined for '+pointer+' ('+field+').');
}

// Builds and plays the tournament. options: maxMatches, allowLong, now (milliseconds), log, outDir (the folder
// result file references are relative to). Returns {status: 'ok', results} or {status: 'stopped', reason}.
export async function runTournament(studyFile,{maxMatches=DEFAULT_MAX_MATCHES,allowLong=false,full=false,workers,budgetSeconds,outPath,now=()=>performance.now(),log=()=>{},outDir,gameRuntime,projectRoot=process.cwd()}={}) {
  const studyPath=path.resolve(studyFile), dir=path.dirname(studyPath), refer=file=>posix(path.relative(outDir??dir,file));
  const studyBytes=readFileSync(studyPath), study=decode(studyBytes);
  if(study?.schema!==STUDY_SCHEMA || study.profile!==undefined)
    throw Error('Legacy planar alliance-study@1 / profile studies are retired. Supply an agent-frc/concept-study@2 concept study.');
  const documents=new Map(), concepts=[];
  for(const role of Array.isArray(study.roles)?study.roles:[]){
    if(role?.concept===undefined)continue;
    const pin=readPin(dir,role.concept,'role '+role.id+' concept');
    let document;
    try{document=decode(pin.bytes);}catch(error){throw Error(role.concept.file+': '+error.message);}
    documents.set(role.id,document);
    concepts.push({role:role.id,id:document?.id,file:refer(pin.file),sha256:role.concept.sha256});
  }
  const expansion=expandConceptStudy(study,documents);
  if(documents.size!==expansion.baseRoles.length)throw Error('Pin a concept bot for each native candidate.');
  const played=await compareKernelConcepts(study,expansion,documents,{dir,projectRoot,gameRuntime,maxMatches,full,allowLong,workers,budgetSeconds,outPath,log});
  if(played.status!=='ok')return played;
  const {comparison,axes,variants,openAxes,partnerSets=[],referenceCandidate=null,scenarioSweeps=[],openRefereeTests=[],incompleteScoreNotes=[],rules,officialLimits}=played;
  const contexts=comparison.contexts.map(({id,basis,baseContext,partnerSet,scenarioAxis,scenarioValue})=>({
    id,basis,
    ...(baseContext?{baseContext}:{}),
    ...(partnerSet?{partnerSet}:{}),
    ...(scenarioAxis?{scenarioAxis,scenarioValue}:{}),
  }));
  const signals=Object.fromEntries([...documents].map(([id,document])=>[id,costSignals(document)]));
  const analysis=comparison.status==='complete'?analyzeTournament({
    baseRoles:expansion.baseRoles.map(r=>({id:r.id,concept:documents.get(r.id).id})),
    contexts,cells:comparison.cells,axes,variants,signals,scoreLabel:'paid match points',
    side:study.side,partnerSets,referenceCandidate,scenarioSweeps,rateLimitsInEffect:comparison.rateLimitsInEffect??null,
  }):{leader:null,leaderDecidedBy:null,ranking:[],fragility:{fragile:false,flips:[]},competitiveRanges:[],invalidVariants:[]};
  const spreadFor=id=>{
    const ranges=(comparison.cells??[]).filter(c=>c.role===id && c.marginSpread).map(c=>c.marginSpread.range);
    if(!ranges.length)return {meanRange:0,maxRange:0};
    return {meanRange:Number((ranges.reduce((a,b)=>a+b,0)/ranges.length).toFixed(3)),maxRange:Number(Math.max(...ranges).toFixed(3))};
  };
  const results={schema:RESULTS_SCHEMA,status:comparison.status,reason:comparison.reason,
    study:{file:refer(studyPath),sha256:hash(studyBytes)},concepts,side:study.side,contexts,
    native:{rules,mode:study.mode??'kinematic',seeds:study.seeds??[1],workers:comparison.workers??1,openAxes,openRefereeTests,incompleteScoreNotes,
      ...(comparison.rateLimitsInEffect?{rateLimitsInEffect:comparison.rateLimitsInEffect}:{}),
      ...(comparison.rateLimitedCandidates?.length?{rateLimitedCandidates:comparison.rateLimitedCandidates}:{})},officialLimits,plannedMatches:comparison.plannedMatches,
    ...analysis,ranking:analysis.ranking.map(r=>({...r,massLb:officialLimits[r.id].massBudget,seedSpread:spreadFor(r.id)})),
    competitiveRanges:analysis.competitiveRanges.map(r=>({...r,betterDirection:betterDirection(r.pointer)})),
    axes:axes.map(a=>({...a,betterDirection:betterDirection(a.pointer)})),
    variants:variants.map(({document,...v})=>({...v,concept:document?.id??null})),
    scope:comparison.scope+' '+KERNEL_CONCEPT_SCOPE,detail:full?'full':'summary',comparison};
  return {status:'ok',results};
}

const USAGE='Usage: node "'+fileURLToPath(import.meta.url)+'" STUDY.json --out RESULTS.json [--game-runtime DIRECTORY] [--html PAGE.html] [--workers N] [--budget-seconds N] [--allow-long] [--max-matches N] [--full]';

// The command line. Returns the exit code; io injects the clock and output for tests.
export async function main(args,{now,log=console.log,error=console.error}={}) {
  if(args.some(a=>a==='--help'||a==='-h')){log(USAGE);return 0;}
  let study,out,html,gameRuntime,workers,budgetSeconds,allowLong=false,full=false,maxMatches=DEFAULT_MAX_MATCHES;
  for(let i=0;i<args.length;i++){
    const arg=args[i], value=()=>{const v=args[++i];if(v===undefined || v.startsWith('--'))throw Error(USAGE);return v;};
    try{
      if(arg==='--out' && out===undefined)out=value();
      else if(arg==='--html' && html===undefined)html=value();
      else if(arg==='--game-runtime' && gameRuntime===undefined)gameRuntime=value();
      else if(arg==='--workers'){workers=Number(value());if(!Number.isInteger(workers) || workers<1)throw Error('--workers takes a positive whole number.');}
      else if(arg==='--budget-seconds'){budgetSeconds=Number(value());if(!Number.isFinite(budgetSeconds) || budgetSeconds<=0)throw Error('--budget-seconds takes a positive number.');}
      else if(arg==='--allow-long')allowLong=true;
      else if(arg==='--full')full=true;
      else if(arg==='--max-matches'){maxMatches=Number(value());if(!Number.isInteger(maxMatches) || maxMatches<1)throw Error('--max-matches takes a positive whole number.');}
      else if(!arg.startsWith('--') && study===undefined)study=arg;
      else throw Error(USAGE);
    }catch(e){error(e.message);return 2;}
  }
  if(!study || !out){error(USAGE);return 2;}
  // Output folders are created before any match is played, so an unwritable path stops the run at once.
  const folder=file=>{
    try{mkdirSync(path.dirname(path.resolve(file)),{recursive:true});}
    catch(e){throw Error('Cannot create the folder for '+file+': '+e.message);}
  };
  try{
    folder(out);if(html!==undefined)folder(html);
    const outPath=path.resolve(out);
    const run=await runTournament(study,{maxMatches,allowLong,full,workers,budgetSeconds,outPath,log,gameRuntime,outDir:path.dirname(outPath),...(now?{now}:{})});
    if(run.status!=='ok')return 3;
    try{writeFileSync(out,JSON.stringify(run.results)+'\n');}catch(e){throw Error('Cannot write '+out+': '+e.message);}
    log('Results: '+path.resolve(out));
    if(html!==undefined){
      const page=new URL('./concept-results-page.mjs',import.meta.url);
      if(existsSync(page)){
        const {writeResultsPage}=await import(page.href);
        try{await writeResultsPage(run.results,html);}catch(e){throw Error('Cannot write '+html+': '+e.message);}
        log('Page: '+path.resolve(html));
      } else log('Results page not built: scripts/concept-results-page.mjs is not installed.');
    }
    return 0;
  }catch(e){error(e.message);return 2;}
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)process.exitCode=await main(process.argv.slice(2));
