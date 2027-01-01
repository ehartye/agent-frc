import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,existsSync,mkdirSync,readdirSync,unlinkSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {LABELS, toSI} from './concept-bot.mjs';
import {expandConceptStudy} from './concept-study.mjs';
import {readJson, sha256 as hash} from './lib/io-utils.mjs';
import {STUDY_SCHEMA,compareKernelConcepts,KERNEL_CONCEPT_SCOPE,resolveRoleOverrides} from './concept-study-kernel.mjs';
import {resolveKernelCliPython} from './game-runtime.mjs';
import {discoverKickoffDir,validateCheckpointChain} from './kickoff-checkpoints.mjs';

export const RESULTS_SCHEMA='agent-frc/concept-results@1';
export const SOLO_EXPECTATION_SCHEMA='agent-frc/solo-expectation@1';
export const DEFAULT_MAX_MATCHES=2000;
// The merge-time guideline of docs/testing-methodology.md, and the matches timed to project the run.
export const TIME_GUIDELINE_S=300, TIMED_MATCHES=3;
const HELD_AT_BASE='Other swept quantities are held at their base values.';

const label=value=>typeof value==='string' && value.trim().length>0;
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

// Two-sided 95% Student-t critical value for df = n - 1.
const T_CRIT_95={
  1:12.706, 2:4.303, 3:3.182, 4:2.776, 5:2.571, 6:2.447, 7:2.365, 8:2.306, 9:2.262, 10:2.228,
  11:2.201, 12:2.179, 13:2.160, 14:2.145, 15:2.131, 16:2.120, 17:2.110, 18:2.101, 19:2.093, 20:2.086,
  25:2.060, 30:2.042, 40:2.021, 60:2.000, 120:1.980,
};
export function tCritical95(df) {
  if(!Number.isFinite(df) || df<1)return 1.96;
  const k=Math.floor(df);
  if(T_CRIT_95[k]!==undefined)return T_CRIT_95[k];
  if(k>120)return 1.96;
  const keys=Object.keys(T_CRIT_95).map(Number).sort((a,b)=>a-b);
  const hi=keys.find(x=>x>=k)??120;
  const lo=[...keys].reverse().find(x=>x<=k)??1;
  if(lo===hi)return T_CRIT_95[lo];
  return T_CRIT_95[lo]+(T_CRIT_95[hi]-T_CRIT_95[lo])*(k-lo)/(hi-lo);
}

function interpolateCrossing(xComp, yComp, xFail, yFail, targetY) {
  const dy=yComp-yFail;
  if(!Number.isFinite(dy) || Math.abs(dy)<1e-12)return tidy((xComp+xFail)/2);
  const frac=Math.max(0, Math.min(1, (yComp-targetY)/dy));
  return tidy(xComp+(xFail-xComp)*frac);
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
  const driveType=doc.drive?.type??'swerve';
  return {driveType,massLbMax,inputPorts:(doc.inputs??[]).length,outputPorts:outputs.length,
    multiFaceOutput:outputs.some(o=>(o?.faces?.length??1)>1),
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
  // Guardrail 5: refuse pooling mixed-mode study cells (kinematic vs physics3d) in a single ranking table.
  const seenModes=new Set();
  const normMode=raw=>{
    if(raw==null||raw==='')return null;
    const s=String(raw).trim().toLowerCase();
    if(s==='kinematic'||s==='solid-obb'||s==='tier1'||s==='tier-1')return 'kinematic';
    if(s==='physics3d'||s==='mujoco'||s==='3d'||s==='tier2'||s==='tier-2')return 'physics3d';
    return s;
  };
  for(const c of cells??[]){
    const cm=normMode(c?.mode??c?.engine);
    if(cm)seenModes.add(cm);
    for(const t of Array.isArray(c?.trials)?c.trials:[]){
      const tm=normMode(t?.mode??t?.engine);
      if(tm)seenModes.add(tm);
    }
  }
  if(seenModes.size>1){
    throw Error(`Cannot pool mixed-mode study cells (${[...seenModes].sort().join(', ')}) in a single ranking table; keep kinematic and physics3d evaluations separate.`);
  }
  const cellMap=new Map(cells.map(c=>[c.role+'\u0000'+c.context,c]));
  const margin=new Map(cells.map(c=>[c.role+'\u0000'+c.context,c.margin]));
  const baseContexts=contexts.filter(c=>!c.scenarioAxis);
  const activeContexts=baseContexts.length?baseContexts:contexts;
  const variantContextsList=activeContexts.filter(c=>!c.baseOnly);
  const variantContexts=variantContextsList.length?variantContextsList:activeContexts;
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
  const aggregateOppFor=id=>{
    const roleCells=activeContexts.map(c=>cellMap.get(id+'\u0000'+c.id)).filter(Boolean);
    const rpCells=roleCells.filter(c=>Number.isFinite(c.meanRp));
    const meanRp=rpCells.length?round3(rpCells.reduce((s,c)=>s+c.meanRp,0)/rpCells.length):null;
    const bonusCounts={};
    const awardSums={};
    const allowedSums={}, unresolvedSums={}, violationSums={};
    let bankedFocalSum=0, humanShotsSum=0, humanScoredSum=0, climbRateSum=0;
    const focalLevelSums={}, allLevelSums={};
    for(const c of roleCells){
      for(const [k,v] of Object.entries(c.bonusRpRates??{}))bonusCounts[k]=(bonusCounts[k]??0)+Number(v);
      for(const [k,v] of Object.entries(c.awardMeans??{}))awardSums[k]=(awardSums[k]??0)+Number(v);
      const rm=c.routeMeans??{};
      for(const [k,v] of Object.entries(rm.ALLOWED??{}))allowedSums[k]=(allowedSums[k]??0)+Number(v);
      for(const [k,v] of Object.entries(rm.UNRESOLVED??{}))unresolvedSums[k]=(unresolvedSums[k]??0)+Number(v);
      for(const [k,v] of Object.entries(rm.VIOLATION??{}))violationSums[k]=(violationSums[k]??0)+Number(v);
      bankedFocalSum+=Number(rm.bankedFocalMean??0);
      humanShotsSum+=Number(rm.humanShotsMean??0);
      humanScoredSum+=Number(rm.humanScoredMean??0);
      const cm=c.climbMeans??{};
      climbRateSum+=Number(cm.focalRate??0);
      for(const [k,v] of Object.entries(cm.focalLevels??{}))focalLevelSums[k]=(focalLevelSums[k]??0)+Number(v);
      for(const [k,v] of Object.entries(cm.allLevels??{}))allLevelSums[k]=(allLevelSums[k]??0)+Number(v);
    }
    const n=Math.max(1,roleCells.length);
    const avgObj=m=>Object.fromEntries(Object.entries(m).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,round3(v/n)]));
    return {
      ...(meanRp!==null?{meanRp}:{}),
      ...(Object.keys(bonusCounts).length?{bonusRpRates:avgObj(bonusCounts)}:{}),
      ...(Object.keys(awardSums).length?{awardMeans:avgObj(awardSums)}:{}),
      ...((Object.keys(allowedSums).length || Object.keys(unresolvedSums).length || Object.keys(violationSums).length || bankedFocalSum>0 || humanShotsSum>0)?{
        routeMeans:{
          ALLOWED:avgObj(allowedSums),
          UNRESOLVED:avgObj(unresolvedSums),
          VIOLATION:avgObj(violationSums),
          bankedFocalMean:round3(bankedFocalSum/n),
          humanShotsMean:round3(humanShotsSum/n),
          humanScoredMean:round3(humanScoredSum/n),
        },
      }:{}),
      ...((climbRateSum>0 || Object.keys(focalLevelSums).length || Object.keys(allLevelSums).length)?{
        climbMeans:{
          focalRate:round3(climbRateSum/n),
          focalLevels:avgObj(focalLevelSums),
          allLevels:avgObj(allLevelSums),
        },
      }:{}),
    };
  };
  const ranked=[...base].sort(byStanding).map((b,i)=>{
    const s=signals[b.id]??null;
    const paired=pairedMarginsFor(b.id,activeContexts,cellMap,side);
    const se=paired?round3(sampleSE(paired)):0;
    const tCrit=paired&&paired.length>=2?tCritical95(paired.length-1):null;
    const ci=tCrit!==null?[round3(b.meanMargin-tCrit*se),round3(b.meanMargin+tCrit*se)]:null;
    return {rank:i+1,id:b.id,concept:b.concept,meanMargin:b.meanMargin,worstMargin:b.worstMargin,
      pairedSE:se,marginCI95:ci,
      maximumRegret:tidy(Math.max(...b.margins.map((m,j)=>best[j]-m))),
      margins:Object.fromEntries(activeContexts.map((c,j)=>[c.id,b.margins[j]])),
      ...aggregateOppFor(b.id),
      costSignals:s,featureCount:s?featureCount(s):null};
  });
  // Pareto: no other candidate has a higher or equal mean margin with a lower or equal massLb.max and feature
  // count, and is strictly better in one of them. A candidate without a mass is not compared.
  const comparable=r=>r.costSignals && Number.isFinite(r.costSignals.massLbMax);
  const dominates=(o,r)=>o.meanMargin>=r.meanMargin && o.costSignals.massLbMax<=r.costSignals.massLbMax && o.featureCount<=r.featureCount &&
    (o.meanMargin>r.meanMargin || o.costSignals.massLbMax<r.costSignals.massLbMax || o.featureCount<r.featureCount);
  const baseRanking=ranked.map(r=>({...r,pareto:comparable(r)?!ranked.some(o=>o!==r && comparable(o) && dominates(o,r)):null}));
  const leader=baseRanking[0].id, second=baseRanking[1];
  // What puts the leader ahead of second place: the mean margin, the worst margin, or only the ID order.
  const leaderDecidedBy=!second || baseRanking[0].meanMargin>second.meanMargin?'meanMargin':
    baseRanking[0].worstMargin>second.worstMargin?'worstMargin':'id';
  const lp=pairedMarginsFor(leader,activeContexts,cellMap,side);
  const ranking=baseRanking.map(r=>{
    if(r.id===leader){
      return {...r,pairedGapFromLeader:0,pairedGapSE:0,statisticallyTiedWithLeader:true};
    }
    const rp=pairedMarginsFor(r.id,activeContexts,cellMap,side);
    if(lp && rp && lp.length===rp.length && lp.length>=2){
      const diffs=lp.map((v,k)=>v-rp[k]);
      const gap=diffs.reduce((a,b)=>a+b,0)/diffs.length;
      const gapSe=sampleSE(diffs);
      const tied=Math.abs(gap) <= tCritical95(diffs.length-1)*gapSe + 1e-9;
      return {...r,pairedGapFromLeader:round3(gap),pairedGapSE:round3(gapSe),statisticallyTiedWithLeader:tied};
    }
    return r;
  });
  let leaderSeparatedFromRunnerUp=null;
  if(ranking.length>=2 && ranking.slice(1).some(r=>typeof r.statisticallyTiedWithLeader==='boolean')){
    leaderSeparatedFromRunnerUp=!ranking.slice(1).some(r=>r.statisticallyTiedWithLeader===true);
  }

  const baseForVariants=baseRoles.map(role=>{
    const row=standing(role.id,variantContexts);
    return row?{...row,concept:role.concept??null}:base.find(b=>b.id===role.id);
  });
  const variantLeader=firstOf(baseForVariants).id;
  const played=new Map(variants.filter(v=>v.status==='ok').map(v=>[v.id,standing(v.id,variantContexts)]).filter(([,row])=>row));
  const axisOf=v=>axes.find(a=>a.baseRole===v.baseRole && a.pointer===v.pointer);
  // A flip: one assumed variant, standing in for its base candidate, puts a different candidate first.
  // Separate confirmed flips (exceeding paired t-interval) from within-noise flips.
  const flips=[];
  const withinNoiseFlips=[];
  for(const v of variants){
    if(!played.has(v.id) || axisOf(v)?.label!=='assumed')continue;
    const substituted=baseForVariants.map(b=>b.id===v.baseRole?{...played.get(v.id),id:b.id}:b);
    const next=firstOf(substituted).id;
    if(next!==variantLeader){
      const hasMultiSeedTrials=variantContexts.some(c=>{
        const vc=cellMap.get(v.id+'\u0000'+c.id);
        return Array.isArray(vc?.trials) && vc.trials.length>=2;
      });
      const vPaired=hasMultiSeedTrials?pairedMarginsFor(v.id,variantContexts,cellMap,side):null;
      const lPaired=hasMultiSeedTrials?pairedMarginsFor(next===v.baseRole?variantLeader:next,variantContexts,cellMap,side):null;
      let pairedSE=null, withinNoise=false;
      if(vPaired && lPaired && vPaired.length===lPaired.length && vPaired.length>=2){
        const diffs=vPaired.map((val,k)=>val-lPaired[k]);
        const meanDiff=diffs.reduce((a,b)=>a+b,0)/diffs.length;
        const se=sampleSE(diffs);
        pairedSE=round3(se);
        withinNoise=se>0 && Math.abs(meanDiff) <= tCritical95(diffs.length-1)*se;
      }
      const flipRow={variant:v.id,pointer:v.pointer,value:v.value,newLeader:next,...(pairedSE!==null?{pairedSE,withinNoise}:{})};
      if(withinNoise)withinNoiseFlips.push(flipRow);
      else flips.push(flipRow);
    }
  }

  const competitiveRanges=baseForVariants.length<2?[]:axes.map(axis=>{
    const role=axis.baseRole, runnerUp=firstOf(baseForVariants.filter(b=>b.id!==role));
    if(!runnerUp)return null;
    const runnerUpPaired=pairedMarginsFor(runnerUp.id,variantContexts,cellMap,side);
    const points=[];
    const pointPaired=[];
    const pointFocalSigs=[];
    for(const value of axis.values){
      const isBase=value===tidy(axis.base);
      const vid=isBase?role:variants.find(v=>v.baseRole===role && v.pointer===axis.pointer && v.value===value && v.status==='ok')?.id;
      const row=isBase?baseForVariants.find(b=>b.id===role):played.get(vid);
      if(!row)continue;
      points.push({value,meanMargin:row.meanMargin,worstMargin:row.worstMargin,competitive:row.meanMargin>=runnerUp.meanMargin});
      pointPaired.push(vid?pairedMarginsFor(vid,variantContexts,cellMap,side):null);
      const sig=variantContexts.map(c=>{
        const cell=cellMap.get((vid??role)+'\u0000'+c.id);
        return (cell?.trials??[]).map(t=>t.focalSummary?`${t.focalSummary.captured}/${t.focalSummary.shot}/${t.focalSummary.placed}`:'').join(',');
      }).join('|');
      pointFocalSigs.push(sig);
    }
    const at=points.findIndex(p=>p.value===tidy(axis.base));
    const entry={role,pointer:axis.pointer,label:axis.label,base:axis.base,runnerUp:runnerUp.id,
      runnerUpMeanMargin:runnerUp.meanMargin,competitiveAtBase:points[at].competitive};
    if(points.length>=2){
      const mMin=Math.min(...points.map(p=>p.meanMargin)), mMax=Math.max(...points.map(p=>p.meanMargin));
      const sameFocal=new Set(pointFocalSigs).size===1;
      if(Math.abs(mMax-mMin)<1e-9 && sameFocal){
        entry.unusedAxis=true;
        entry.unusedHint='All swept values produced identical margins and focal counts; this premise may be unused by the robot or behavior (for example stationary successFraction on a robot that always fires while moving).';
      }
    }
    if(entry.competitiveAtBase){
      let lo=at,hi=at;
      while(lo>0 && points[lo-1].competitive)lo--;
      while(hi<points.length-1 && points[hi+1].competitive)hi++;
      const interval=bootstrapBreakEvenInterval(pointPaired,runnerUpPaired,at,points.map(p=>p.value));
      const beLow=lo>0?points[lo-1].value:null;
      const beHigh=hi<points.length-1?points[hi+1].value:null;
      const interpLow=lo>0?interpolateCrossing(points[lo].value,points[lo].meanMargin,points[lo-1].value,points[lo-1].meanMargin,runnerUp.meanMargin):null;
      const interpHigh=hi<points.length-1?interpolateCrossing(points[hi].value,points[hi].meanMargin,points[hi+1].value,points[hi+1].meanMargin,runnerUp.meanMargin):null;
      const unboundedSides=[];
      if(lo===0)unboundedSides.push('low');
      if(hi===points.length-1)unboundedSides.push('high');
      Object.assign(entry,{range:[points[lo].value,points[hi].value],
        breakEven:{low:beLow,high:beHigh},
        breakEvenBracket:{
          low:lo>0?{competitive:points[lo].value,failing:points[lo-1].value}:null,
          high:hi<points.length-1?{competitive:points[hi].value,failing:points[hi+1].value}:null,
        },
        interpolatedBreakEven:{low:interpLow,high:interpHigh},
        ...(unboundedSides.length?{unboundedSides}:{}),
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
  }).filter(Boolean);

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
  // Headline stats (meanLift, liftSpread, betweenSetSD, signalToNoiseRatio, worstPartnerSet) cover
  // single-slot (!sameAsFocal) sets; sameAsFocal sets are summarized separately in sameRoleSummary.
  let partnerVersatility=null;
  if(partnerSets.length){
    if(referenceCandidate && !baseRoles.some(r=>r.id===referenceCandidate)){
      throw Error('referenceCandidate "' + referenceCandidate + '" does not match any study candidate (' + baseRoles.map(r=>r.id).join(', ') + ').');
    }
    const refId=referenceCandidate ?? baseRoles[0].id;
    const byCandidate=baseRoles.map(role=>{
      const byPartnerSet={};
      const singleLifts=[], singleSes=[];
      const sameRoleBySet={};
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
        const tCrit=pairedLifts.length>=2?tCritical95(pairedLifts.length-1):null;
        const liftCI95=tCrit!==null?[round3(lift-tCrit*se),round3(lift+tCrit*se)]:null;
        const resolved=tCrit!==null?Math.abs(lift)>tCrit*se:null;
        const cellRec={meanMargin:meanM,liftOverReference:lift,pairedSE:se,liftCI95,resolved,matches:candPaired.length,sameAsFocal:Boolean(ps.sameAsFocal)};
        byPartnerSet[ps.id]=cellRec;
        if(ps.sameAsFocal){
          sameRoleBySet[ps.id]=cellRec;
        } else {
          singleLifts.push(lift);
          singleSes.push(se);
          if(!worst || lift<worst.liftOverReference || (lift===worst.liftOverReference && meanM<worst.meanMargin)){
            worst={id:ps.id,meanMargin:meanM,liftOverReference:lift};
          }
        }
      }
      const statLifts=singleLifts.length?singleLifts:Object.values(byPartnerSet).map(v=>v.liftOverReference);
      const statSes=singleSes.length?singleSes:Object.values(byPartnerSet).map(v=>v.pairedSE);
      const meanLift=statLifts.length?round3(statLifts.reduce((a,b)=>a+b,0)/statLifts.length):0;
      const liftSpread=statLifts.length?round3(Math.max(...statLifts)-Math.min(...statLifts)):0;
      const betweenSetSD=round3(popSD(statLifts));
      const withinSetSeedSE=statSes.length?round3(Math.sqrt(statSes.reduce((a,b)=>a+b*b,0)/statSes.length)):0;
      const signalToNoiseRatio=withinSetSeedSE>0?round3(betweenSetSD/withinSetSeedSE):null;
      const sameRoleEntries=Object.values(sameRoleBySet);
      const sameRoleSummary=sameRoleEntries.length?{
        sets:sameRoleBySet,
        meanLift:round3(sameRoleEntries.reduce((a,v)=>a+v.liftOverReference,0)/sameRoleEntries.length),
      }:null;
      return {
        id:role.id,referenceCandidate:refId,meanLift,liftSpread,betweenSetSD,withinSetSeedSE,signalToNoiseRatio,
        worstPartnerSet:worst,byPartnerSet,
        ...(sameRoleSummary?{sameRoleSummary}:{}),
      };
    });
    partnerVersatility={referenceCandidate:refId,partnerSets:partnerSets.map(ps=>({id:ps.id,basis:ps.basis,sameAsFocal:Boolean(ps.sameAsFocal)})),candidates:byCandidate};
  }

  return {leader,leaderDecidedBy,
    ...(leaderSeparatedFromRunnerUp!==null?{leaderSeparatedFromRunnerUp}:{}),
    ranking,fragility:{fragile:flips.length>0,flips,...(withinNoiseFlips.length?{withinNoiseFlips}:{})},competitiveRanges,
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
const HIGHER=new Set(['topSpeed','strafeSpeed','accel','rotation','successFraction','liftRate']), LOWER=new Set(['secondsPerPiece','transferTime','climbTime']);
export function betterDirection(pointer) {
  const fields=pointer.split('/').slice(1,-1), field=fields.at(-1);
  if(fields[0]==='storage' && fields[1]==='capacity')return 'higher';
  if(HIGHER.has(field))return 'higher';
  if(LOWER.has(field))return 'lower';
  throw Error('No better direction is defined for '+pointer+' ('+field+').');
}

export function aggregateSoloExpectation(results, {packedRuns=[]}={}) {
  const side=results?.side??'blue';
  const opp=side==='blue'?'red':'blue';
  const studyId=results?.comparison?.study??null;
  const packedByKey=new Map();
  const packedList=[];
  for(const r of Array.isArray(packedRuns)?packedRuns:[]){
    if(!r?.soloAudit || typeof r.soloAudit!=='object')continue;
    const sa={
      ...r.soloAudit,
      runId:r.soloAudit.runId || r.id,
      studyId:r.soloAudit.studyId ?? r.studyId ?? studyId,
      contextId:r.soloAudit.contextId ?? r.contextId ?? null,
      candidateId:r.soloAudit.candidateId ?? r.roleId ?? r.candidates?.[0]?.id ?? r.id,
    };
    const key=`${sa.candidateId}\u0000${sa.contextId??''}`;
    packedByKey.set(key,sa);
    packedList.push({key,sa});
  }
  const usedKeys=new Set();
  const runs=[];
  for(const cell of results?.comparison?.cells??[]){
    const soloTrials=(cell?.trials??[]).filter(t=>t?.soloAudit && typeof t.soloAudit==='object');
    if(!soloTrials.length)continue;
    const exactKey=`${cell.role}\u0000${cell.context??''}`;
    const fallbackKey=`${cell.role}\u0000`;
    const packed=packedByKey.get(exactKey) ?? packedByKey.get(fallbackKey);
    if(packed){
      const usedKey=packedByKey.has(exactKey)?exactKey:fallbackKey;
      if(!usedKeys.has(usedKey)){
        usedKeys.add(usedKey);
        runs.push(packed);
      }
      continue;
    }
    const sorted=[...soloTrials].sort((a,b)=>{
      const ma=a?.score && Number.isFinite(a.score[side]) && Number.isFinite(a.score[opp])?a.score[side]-a.score[opp]:0;
      const mb=b?.score && Number.isFinite(b.score[side]) && Number.isFinite(b.score[opp])?b.score[side]-b.score[opp]:0;
      return ma-mb;
    });
    const medianTrial=sorted[Math.floor(sorted.length/2)];
    const failingTrial=sorted.find(t=>t.soloAudit?.allChecksPassed===false);
    const chosen=(medianTrial?.soloAudit?.allChecksPassed!==false && failingTrial)?failingTrial:medianTrial;
    const raw=chosen.soloAudit;
    const ctxSlug=cell.context?String(cell.context).replace(/[^a-zA-Z0-9._-]+/g,'-').replace(/^-+|-+$/g,''):'';
    const fallbackRunId=raw.runId || `solo-${cell.role}${ctxSlug?'-'+ctxSlug:''}${chosen.seed!=null?'-s'+chosen.seed:''}`;
    runs.push({
      ...raw,
      runId:fallbackRunId,
      studyId:raw.studyId ?? studyId,
      contextId:raw.contextId ?? cell.context ?? null,
      candidateId:raw.candidateId ?? cell.role,
    });
  }
  for(const {key,sa} of packedList){
    if(!usedKeys.has(key)){
      usedKeys.add(key);
      runs.push(sa);
    }
  }
  const deduped=[];
  const seenRunIds=new Set();
  for(const r of runs){
    const rid=String(r.runId ?? '');
    if(rid && seenRunIds.has(rid))continue;
    if(rid)seenRunIds.add(rid);
    deduped.push(r);
  }
  if(!deduped.length)return null;
  const passedCount=deduped.filter(r=>r.allChecksPassed===true).length;
  const totalCount=deduped.length;
  return {
    schema:SOLO_EXPECTATION_SCHEMA,
    passedCount,
    totalCount,
    allPassed:passedCount===totalCount,
    runs:deduped,
  };
}

export function evaluateSoloFoundation({baseCandidates=[],soloFoundationFiles=[],required=false,refer=file=>posix(file)}={}) {
  const sources=[];
  const verdictsByCand=new Map();
  const addVerdict=(cid,passed,source)=>{
    if(!label(cid))return;
    const list=verdictsByCand.get(cid)??[];
    list.push({passed:Boolean(passed),source});
    verdictsByCand.set(cid,list);
  };
  for(const rawPath of soloFoundationFiles){
    const absPath=path.resolve(rawPath);
    let doc;
    try{
      doc=decode(readFileSync(absPath));
    }catch(e){
      throw Error(`Cannot read solo-foundation file ${rawPath}: ${e.message}`);
    }
    const sourceRef=refer(absPath);
    sources.push(sourceRef);
    const aliases=new Map();
    const linkAlias=(a,b)=>{
      if(!label(a) || !label(b) || a===b)return;
      if(!aliases.has(a))aliases.set(a,new Set());
      if(!aliases.has(b))aliases.set(b,new Set());
      aliases.get(a).add(b);
      aliases.get(b).add(a);
    };
    for(const c of Array.isArray(doc?.concepts)?doc.concepts:[])linkAlias(c?.role,c?.id);
    for(const row of Array.isArray(doc?.ranking)?doc.ranking:[])linkAlias(row?.id,row?.concept);
    const record=(cid,passed)=>{
      addVerdict(cid,passed,sourceRef);
      for(const alt of aliases.get(cid)??[])addVerdict(alt,passed,sourceRef);
    };
    if(doc?.schema===SOLO_EXPECTATION_SCHEMA || (Array.isArray(doc?.runs) && !Array.isArray(doc?.ranking) && !doc?.soloExpectation)){
      for(const r of Array.isArray(doc.runs)?doc.runs:[]){
        if(!label(r?.candidateId))continue;
        const ok=r.allChecksPassed!==false && r.qcPassed!==false;
        record(r.candidateId,ok);
      }
    } else {
      const cells=Array.isArray(doc?.comparison?.cells)?doc.comparison.cells:[];
      const allowViolations=Boolean(doc?.allowViolations);
      const expRuns=Array.isArray(doc?.soloExpectation?.runs)?doc.soloExpectation.runs:[];
      const cellTrialFailed=t=>t?.soloAudit?.allChecksPassed===false || t?.matchQc?.passed===false || (!allowViolations && Number(t?.violationCount)>0);
      const candidateCells=cid=>cells.filter(c=>c?.role===cid && Array.isArray(c.trials) && c.trials.length>0);
      const candidateExpRuns=cid=>expRuns.filter(r=>r?.candidateId===cid);
      const hasPerCandidateEvidence=cid=>candidateCells(cid).length>0 || candidateExpRuns(cid).length>0;
      const cellHasFailure=cid=>candidateCells(cid).some(c=>c.trials.some(cellTrialFailed));
      if(expRuns.length){
        for(const r of expRuns){
          if(!label(r?.candidateId))continue;
          const ok=r.allChecksPassed!==false && r.qcPassed!==false && !cellHasFailure(r.candidateId);
          record(r.candidateId,ok);
        }
      }
      if(Array.isArray(doc?.ranking)){
        for(const row of doc.ranking){
          if(!label(row?.id))continue;
          const fallbackDocQc=hasPerCandidateEvidence(row.id)?true:(doc?.qcPassed!==false);
          const ok=fallbackDocQc && row.qcPassed!==false && row.matchQc?.passed!==false && !cellHasFailure(row.id);
          record(row.id,ok);
        }
      }
      for(const c of cells){
        if(!label(c?.role) || !Array.isArray(c.trials) || !c.trials.length)continue;
        if(!verdictsByCand.has(c.role)){
          record(c.role,!c.trials.some(cellTrialFailed));
        }
      }
    }
  }
  const coveredCandidates=[], missingCandidates=[], failedCandidates=[];
  for(const cand of baseCandidates){
    const roleId=cand?.roleId ?? cand?.id;
    const conceptId=cand?.conceptId ?? cand?.concept ?? null;
    if(!label(roleId))continue;
    const records=[...(verdictsByCand.get(roleId)??[])];
    if(label(conceptId) && conceptId!==roleId)records.push(...(verdictsByCand.get(conceptId)??[]));
    if(!records.length)missingCandidates.push(roleId);
    else if(records.some(r=>!r.passed))failedCandidates.push(roleId);
    else coveredCandidates.push(roleId);
  }
  return {
    verified:missingCandidates.length===0 && failedCandidates.length===0,
    required:Boolean(required),
    sources,
    coveredCandidates,
    missingCandidates,
    failedCandidates,
  };
}

// Builds and plays the tournament. options: maxMatches, allowLong, now (milliseconds), log, outDir (the folder
// result file references are relative to). Returns {status: 'ok', results} or {status: 'stopped', reason}.
export async function runTournament(studyFile,{maxMatches=DEFAULT_MAX_MATCHES,allowLong=false,full=false,workers,budgetSeconds,outPath,strictQc=false,strictQcAllBots=false,soloFoundation=[],requireSoloFoundation=false,candidatePool=null,roleSelection=null,requireCheckpoints=false,exploratory=false,isolateSolo=false,runIdPrefix='',now=()=>performance.now(),log=()=>{},outDir,gameRuntime,projectRoot=process.cwd()}={}) {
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

  // Kickoff CP1->CP2->CP3a->CP3b checkpoint gate for non-solo studies.
  const isSoloStudy=Boolean(study.solo || isolateSolo || runIdPrefix==='solo-');
  let checkpointStatus=null;
  let checkpointChain=null;
  let checkpointWarnings=null;
  let resolvedKickoffDir=null;
  if(!isSoloStudy){
    const studyCp=study.checkpoints && typeof study.checkpoints==='object'?study.checkpoints:null;
    const effPool=candidatePool ?? (studyCp?.candidatePool?path.resolve(dir,studyCp.candidatePool):null);
    const effRole=roleSelection ?? (studyCp?.roleSelection?path.resolve(dir,studyCp.roleSelection):null);
    let kickoffDir=effPool?path.dirname(path.resolve(effPool)):(effRole?path.dirname(path.resolve(effRole)):null);
    if(!kickoffDir){
      for(const cand of [dir,path.join(dir,'kickoff'),path.join(path.dirname(dir),'kickoff')]){
        if(existsSync(path.join(cand,'motion-scope.json')) || existsSync(path.join(cand,'candidate-pool.json'))){
          kickoffDir=cand;
          break;
        }
      }
    }
    const shouldEnforce=Boolean(requireCheckpoints || effPool || effRole || studyCp || kickoffDir);
    if(shouldEnforce){
      const resolvedDir=kickoffDir ?? discoverKickoffDir(studyPath) ?? path.join(dir,'kickoff');
      resolvedKickoffDir=resolvedDir;
      const studyRoles=(Array.isArray(study.roles)?study.roles:[])
        .filter(r=>r?.concept!==undefined)
        .map(r=>({
          role:r.id,
          conceptSha256:r.concept?.sha256??null,
          behaviorSha256:r.behavior?.sha256??null,
        }));
      const cpCheck=validateCheckpointChain({
        dir:resolvedDir,
        upTo:'CP3b',
        allowExploratory:Boolean(exploratory),
        candidateConcepts:concepts,
        roleSelectionPath:effRole,
        candidatePoolPath:effPool,
        studyRoles,
        studyContextCheck:{study,studyDir:dir},
        strictArchetypes:Boolean(requireCheckpoints || studyCp?.strictArchetypes),
      });
      if(!cpCheck.ok){
        return {
          status:'stopped',
          reason:'checkpointsFailed',
          checkpointCheck:cpCheck,
          results:{
            schema:RESULTS_SCHEMA,
            status:'blocked',
            reason:'Kickoff checkpoint gate failed.',
            checkpointStatus:cpCheck.status,
            checkpointIssues:cpCheck.issues,
            ...(study.title?{title:study.title}:{}),
            study:{file:refer(studyPath),sha256:hash(studyBytes)},
            concepts,
            side:study.side,
          },
        };
      }
      if(Array.isArray(cpCheck.warnings) && cpCheck.warnings.length){
        checkpointWarnings=cpCheck.warnings;
      }
      checkpointStatus=(exploratory || cpCheck.status==='exploratory')?'exploratory':'approved';
      checkpointChain={
        dir:refer(resolvedDir),
        status:checkpointStatus,
        checkpoints:Object.fromEntries(
          Object.entries(cpCheck.checkpoints).map(([k,v])=>[k,{file:refer(v.file),sha256:v.sha256,status:v.status}]),
        ),
      };
    } else if(exploratory){
      checkpointStatus='exploratory';
    }
  }
  const studyFoundationPaths=(Array.isArray(study.soloFoundation)?study.soloFoundation:[]).map(p=>path.resolve(dir,p));
  const cliFoundationPaths=(Array.isArray(soloFoundation)?soloFoundation:[]).map(p=>path.resolve(p));
  const soloFoundationFiles=[...new Set([...studyFoundationPaths,...cliFoundationPaths])];
  const effectiveRequireSoloFoundation=Boolean(requireSoloFoundation || study.requireSoloFoundation);
  const effectiveStrictQc=Boolean(strictQc || study.strictQc);
  const effectiveStrictQcAllBots=Boolean(strictQcAllBots || study.strictQcAllBots);
  const soloFoundationVerdict=(soloFoundationFiles.length>0 || effectiveRequireSoloFoundation)
    ? evaluateSoloFoundation({
        baseCandidates:expansion.baseRoles.map(r=>({roleId:r.id,conceptId:documents.get(r.id)?.id??null})),
        soloFoundationFiles,
        required:effectiveRequireSoloFoundation,
        refer,
      })
    : null;
  if(soloFoundationVerdict && (effectiveRequireSoloFoundation || (effectiveStrictQc && soloFoundationVerdict.sources.length>0)) && !soloFoundationVerdict.verified){
    return {
      status:'stopped',
      reason:'soloFoundationFailed',
      soloFoundation:soloFoundationVerdict,
      results:{
        schema:RESULTS_SCHEMA,
        status:'blocked',
        reason:'Solo-foundation gate failed.',
        ...(study.title?{title:study.title}:{}),
        strictQc:effectiveStrictQc,
        qcPassed:false,
        study:{file:refer(studyPath),sha256:hash(studyBytes)},
        concepts,
        side:study.side,
        soloFoundation:soloFoundationVerdict,
      },
    };
  }
  const played=await compareKernelConcepts(study,expansion,documents,{dir,projectRoot,gameRuntime,maxMatches,full,allowLong,workers,budgetSeconds,outPath,strictQc:effectiveStrictQc,strictQcAllBots:effectiveStrictQcAllBots,kickoffDir:resolvedKickoffDir,log});
  if(played.status!=='ok')return played;
  const {comparison,axes,variants,openAxes,partnerSets=[],referenceCandidate=null,scenarioSweeps=[],openRefereeTests=[],incompleteScoreNotes=[],rules,officialLimits}=played;
  const contexts=comparison.contexts.map(({id,basis,baseContext,partnerSet,baseOnly,scenarioAxis,scenarioValue})=>({
    id,basis,
    ...(baseContext?{baseContext}:{}),
    ...(partnerSet?{partnerSet}:{}),
    ...(baseOnly?{baseOnly}:{}),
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
  const studyMode=study.mode??'kinematic';
  const results={schema:RESULTS_SCHEMA,mode:studyMode,status:comparison.status,reason:comparison.reason,
    ...(study.title?{title:study.title}:{}),
    strictQc:comparison.strictQc??effectiveStrictQc,
    strictQcAllBots:comparison.strictQcAllBots??effectiveStrictQcAllBots,
    allowViolations:comparison.allowViolations??Boolean(study.allowViolations),
    qcPassed:comparison.qcPassed??true,
    qcFailureCount:comparison.qcFailureCount??0,
    totalViolations:comparison.totalViolations??0,
    ...(comparison.ecosystemQcWarnings?.length?{ecosystemQcWarnings:comparison.ecosystemQcWarnings}:{}),
    ...(comparison.foulMarkers?.length?{foulMarkers:comparison.foulMarkers}:{}),
    ...(comparison.summary?{summary:comparison.summary}:{}),
    study:{file:refer(studyPath),sha256:hash(studyBytes)},concepts,side:study.side,contexts,
    native:{rules,mode:studyMode,seeds:study.seeds??[1],workers:comparison.workers??1,openAxes,openRefereeTests,incompleteScoreNotes,
      ...(comparison.rateLimitsInEffect?{rateLimitsInEffect:comparison.rateLimitsInEffect}:{}),
      ...(comparison.rateLimitedCandidates?.length?{rateLimitedCandidates:comparison.rateLimitedCandidates}:{})},officialLimits,plannedMatches:comparison.plannedMatches,
    ...analysis,ranking:analysis.ranking.map(r=>({...r,massLb:officialLimits[r.id].massBudget,seedSpread:spreadFor(r.id)})),
    competitiveRanges:analysis.competitiveRanges.map(r=>({...r,betterDirection:betterDirection(r.pointer)})),
    axes:axes.map(a=>({...a,betterDirection:betterDirection(a.pointer)})),
    variants:variants.map(({document,...v})=>({...v,concept:document?.id??null})),
    scope:comparison.scope+' '+KERNEL_CONCEPT_SCOPE,detail:full?'full':'summary',comparison};
  const soloExpectation=aggregateSoloExpectation(results);
  if(soloExpectation){
    results.soloExpectation=soloExpectation;
    if(results.strictQc && soloExpectation.allPassed===false){
      results.qcPassed=false;
      results.qcFailureCount=Math.max(1,results.qcFailureCount??0);
    }
  }
  if(soloFoundationVerdict)results.soloFoundation=soloFoundationVerdict;
  if(checkpointStatus)results.checkpointStatus=checkpointStatus;
  if(checkpointChain)results.checkpointChain=checkpointChain;
  if(checkpointWarnings?.length)results.checkpointWarnings=checkpointWarnings;
  return {status:'ok',results};
}

// Pick consequential trials from a completed study to pack into the local 3D replay viewer:
// each base candidate's median-margin trial on the primary context so packed replays reproduce
// the study's exact headline trials by construction.
export function selectConsequentialTrials(results, {packAllContexts = false} = {}) {
  const ranking=results?.ranking??[];
  const cells=results?.comparison?.cells??[];
  const side=results?.side??'blue';
  const opp=side==='blue'?'red':'blue';
  const allContexts=(results?.contexts??[]).filter(c=>c?.id);
  const baseContexts=allContexts.filter(c=>!c.scenarioAxis);
  const primaryCtx=baseContexts[0]?.id ?? allContexts[0]?.id;
  if(!primaryCtx)return [];
  const targetContexts=packAllContexts?allContexts:[allContexts.find(c=>c.id===primaryCtx)].filter(Boolean);
  const picks=[];
  const seen=new Set();
  for(const row of ranking){
    for(const ctx of targetContexts){
      const key=`${row.id}\u0000${ctx.id}`;
      if(seen.has(key))continue;
      const cell=cells.find(c=>c.role===row.id && c.context===ctx.id);
      const trials=(cell?.trials??[]).filter(t=>t?.score && Number.isFinite(t.score[side]) && Number.isFinite(t.score[opp]));
      if(!trials.length)continue;
      seen.add(key);
      const sorted=[...trials].sort((a,b)=>(a.score[side]-a.score[opp])-(b.score[side]-b.score[opp]));
      const medianIdx=Math.floor(sorted.length/2);
      const medianTrial=sorted[medianIdx];
      const margin=Number((medianTrial.score[side]-medianTrial.score[opp]).toFixed(1));
      const fallbackTrials=[];
      for(let step=1;step<sorted.length;step++){
        for(const sign of [1,-1]){
          const idx=medianIdx+sign*step;
          if(idx>=0 && idx<sorted.length){
            const tr=sorted[idx];
            fallbackTrials.push({
              seed:tr.seed,
              margin:Number((tr.score[side]-tr.score[opp]).toFixed(1)),
              score:tr.score,
            });
          }
        }
      }
      picks.push({
        candidateId:row.id,
        rank:row.rank,
        contextId:ctx.id,
        focalSlot:cell?.focal?.robotId ?? 'B1',
        seed:medianTrial.seed,
        margin,
        score:medianTrial.score,
        fallbackTrials,
        why:`Rank #${row.rank} (${row.id}) median-margin trial on ${ctx.id} (seed ${medianTrial.seed}, margin ${margin >= 0 ? '+' : ''}${margin} pts).`,
      });
    }
  }
  return picks;
}

export function extractPackFailureReason(stdout,stderr,status=null){
  const err=String(stderr??'').trim();
  if(err)return err;
  const out=String(stdout??'').trim();
  if(out){
    const first=out.indexOf('{'), last=out.lastIndexOf('}');
    if(first>=0 && last>first){
      try{
        const parsed=JSON.parse(out.slice(first,last+1));
        const failures=parsed?.summary?.matchQc?.failures;
        if(Array.isArray(failures) && failures.length){
          return failures.map(f=>f?.detail || f?.code).filter(Boolean).join('; ').slice(0,260);
        }
      }catch{
        // Non-JSON stdout; fall through to status fallback.
      }
    }
  }
  return status!==null && status!==undefined ? `exit code ${status}` : 'strict QC failed';
}

export function pruneOrphanReplayArtifacts(replayDir){
  const mfPath=path.join(replayDir,'manifest.json');
  if(!existsSync(mfPath))return [];
  const mf=JSON.parse(readFileSync(mfPath,'utf8'));
  const keep=new Set();
  for(const r of mf?.runs??[]){
    if(r?.trace)keep.add(path.basename(r.trace));
    if(r?.native)keep.add(path.basename(r.native));
  }
  const pruned=[];
  for(const entry of readdirSync(replayDir)){
    if((entry.endsWith('.trace.json') || entry.endsWith('.trace.json.gz') || entry.endsWith('.native.json')) && !keep.has(entry)){
      unlinkSync(path.join(replayDir,entry));
      pruned.push(entry);
    }
  }
  return pruned;
}

export function resolveDefaultReplayMode({replayMode,studyDoc,gameRuntime,probeFn}={}){
  if(replayMode==='kinematic' || replayMode==='physics3d')return replayMode;
  if(studyDoc?.replayMode==='kinematic' || studyDoc?.replayMode==='physics3d')return studyDoc.replayMode;
  if(typeof probeFn==='function')return probeFn()?'physics3d':(studyDoc?.mode??'kinematic');
  try{
    const py=resolveKernelCliPython({gameRuntime});
    if(py){
      const probe=spawnSync(py,['-c','import mujoco'],{encoding:'utf8',windowsHide:true,timeout:8000});
      if(probe.status===0)return 'physics3d';
    }
  }catch{
    // Fall back to study mode or kinematic when managed runtime is unavailable.
  }
  return studyDoc?.mode??'kinematic';
}

const USAGE='Usage: node "'+fileURLToPath(import.meta.url)+'" STUDY.json --out RESULTS.json [--game-runtime DIRECTORY] [--html PAGE.html] [--pack-replays DIR] [--pack-all-contexts] [--replay-mode kinematic|physics3d] [--run-id-prefix TEXT] [--isolate-solo] [--solo-expectation-out FILE] [--solo-foundation FILE]... [--require-solo-foundation] [--candidate-pool FILE] [--role-selection FILE] [--require-checkpoints] [--exploratory] [--strict-qc] [--strict-qc-all-bots] [--season-label TEXT] [--append] [--no-hydrate-field] [--workers N] [--budget-seconds N] [--allow-long] [--max-matches N] [--full]';

// The command line. Returns the exit code; io injects the clock and output for tests.
export async function main(args,{now,log=console.log,error=console.error}={}) {
  if(args.some(a=>a==='--help'||a==='-h')){log(USAGE);return 0;}
  let study,out,html,packReplays,packAllContexts=false,replayMode,runIdPrefix='',isolateSolo=false,soloExpectationOut,requireSoloFoundation=false,candidatePool,roleSelection,requireCheckpoints=false,exploratory=false,strictQc=false,strictQcAllBots=false,seasonLabel,appendReplays=false,noHydrateField=false,gameRuntime,workers,budgetSeconds,allowLong=false,full=false,maxMatches=DEFAULT_MAX_MATCHES;
  const soloFoundation=[];
  for(let i=0;i<args.length;i++){
    const arg=args[i], value=()=>{const v=args[++i];if(v===undefined || v.startsWith('--'))throw Error(USAGE);return v;};
    try{
      if(arg==='--out' && out===undefined)out=value();
      else if(arg==='--html' && html===undefined)html=value();
      else if(arg==='--pack-replays' && packReplays===undefined)packReplays=value();
      else if(arg==='--pack-all-contexts')packAllContexts=true;
      else if(arg==='--replay-mode' && replayMode===undefined){
        replayMode=value();
        if(replayMode!=='kinematic' && replayMode!=='physics3d')throw Error('--replay-mode must be "kinematic" or "physics3d".');
      }
      else if(arg==='--run-id-prefix')runIdPrefix=value();
      else if(arg==='--isolate-solo')isolateSolo=true;
      else if(arg==='--solo-expectation-out' && soloExpectationOut===undefined)soloExpectationOut=value();
      else if(arg==='--solo-foundation')soloFoundation.push(value());
      else if(arg==='--require-solo-foundation')requireSoloFoundation=true;
      else if(arg==='--candidate-pool' && candidatePool===undefined)candidatePool=value();
      else if(arg==='--role-selection' && roleSelection===undefined)roleSelection=value();
      else if(arg==='--require-checkpoints')requireCheckpoints=true;
      else if(arg==='--exploratory')exploratory=true;
      else if(arg==='--strict-qc')strictQc=true;
      else if(arg==='--strict-qc-all-bots')strictQcAllBots=true;
      else if(arg==='--season-label' && seasonLabel===undefined)seasonLabel=value();
      else if(arg==='--append')appendReplays=true;
      else if(arg==='--no-hydrate-field')noHydrateField=true;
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
    folder(out);if(html!==undefined)folder(html);if(soloExpectationOut!==undefined)folder(soloExpectationOut);
    const outPath=path.resolve(out);
    const run=await runTournament(study,{maxMatches,allowLong,full,workers,budgetSeconds,outPath,strictQc,strictQcAllBots,soloFoundation,requireSoloFoundation,candidatePool,roleSelection,requireCheckpoints,exploratory,isolateSolo,runIdPrefix,log,gameRuntime,outDir:path.dirname(outPath),...(now?{now}:{})});
    if(run.status==='stopped' && run.reason==='checkpointsFailed'){
      const issues=run.checkpointCheck?.issues ?? [];
      error(`Kickoff checkpoint gate failed (${run.checkpointCheck?.status ?? 'blocked'}): ${issues.join('; ')}`);
      return 1;
    }
    if(run.status==='stopped' && run.reason==='soloFoundationFailed'){
      if(run.results){
        try{writeFileSync(out,JSON.stringify(run.results)+'\n');}catch(e){throw Error('Cannot write '+out+': '+e.message);}
      }
      const sf=run.soloFoundation;
      const parts=[];
      if(sf.missingCandidates.length)parts.push('missing: '+sf.missingCandidates.join(', '));
      if(sf.failedCandidates.length)parts.push('failed: '+sf.failedCandidates.join(', '));
      error(`Solo-foundation gate failed (${parts.join('; ') || 'unverified'}). Pass verified solo results via --solo-foundation or study.soloFoundation.`);
      return 1;
    }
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
    const studyDoc=decode(readFileSync(path.resolve(study)));
    const effectivePackAll=packAllContexts || Boolean(studyDoc.packAllContexts);
    const effectiveStrictQc=strictQc || Boolean(studyDoc.strictQc);
    const effectiveRequireSolo=requireSoloFoundation || Boolean(studyDoc.requireSoloFoundation);
    const effectiveIsolateSolo=isolateSolo || Boolean(studyDoc.solo) || runIdPrefix==='solo-';
    if(run.results.soloFoundation && (effectiveRequireSolo || (effectiveStrictQc && run.results.soloFoundation.sources.length>0)) && !run.results.soloFoundation.verified){
      const parts=[];
      if(run.results.soloFoundation.missingCandidates.length)parts.push('missing: '+run.results.soloFoundation.missingCandidates.join(', '));
      if(run.results.soloFoundation.failedCandidates.length)parts.push('failed: '+run.results.soloFoundation.failedCandidates.join(', '));
      error(`Solo-foundation gate failed (${parts.join('; ') || 'unverified'}). Pass verified solo results via --solo-foundation or study.soloFoundation.`);
      return 1;
    }
    if(packReplays!==undefined && run.results.status==='complete'){
      const studyDir=path.dirname(path.resolve(study));
      const picks=selectConsequentialTrials(run.results,{packAllContexts:effectivePackAll});
      const rehearsalScript=fileURLToPath(new URL('./concept-rehearsal.mjs',import.meta.url));
      const replayDir=path.resolve(packReplays);
      const effectiveSeasonLabel=seasonLabel ?? studyDoc.title ?? studyDoc.id ?? 'Concept study';
      const effectiveReplayMode=resolveDefaultReplayMode({replayMode,studyDoc,gameRuntime});
      const sideLower=String(studyDoc.side ?? 'blue').toLowerCase();
      let packed=0;
      const packedRunIds=new Set();
      const hydratedScenarios=new Set();
      let hydrationWarned=false;
      for(let k=0;k<picks.length;k++){
        const pick=picks[k];
        const roleDoc=(studyDoc.roles??[]).find(r=>r.id===pick.candidateId);
        const baseCtxId=pick.contextId.split('@')[0];
        const partnerMatch=pick.contextId.match(/@partner:([^@]+)/);
        const psId=partnerMatch?partnerMatch[1]:null;
        const scenarioMatch=pick.contextId.match(/@scenario:([^=@]+)=([^@]+)/);
        const swId=scenarioMatch?scenarioMatch[1]:null;
        const swRawVal=scenarioMatch?scenarioMatch[2]:null;
        const swVal=swRawVal!==null?Number(swRawVal):null;
        const ctxDoc=(studyDoc.contexts??[]).find(c=>c.id===baseCtxId) ?? studyDoc.contexts?.[0];
        const psDoc=psId?(studyDoc.partnerSets??[]).find(p=>p.id===psId) ?? null:null;
        const swDoc=swId?(studyDoc.scenarioSweeps??[]).find(s=>s.id===swId) ?? null:null;
        if(!roleDoc?.concept?.file || !ctxDoc?.scenario)continue;
        const tagParts=[];
        if(psId)tagParts.push(psId);
        if(swId && swRawVal!==null)tagParts.push(`${swId}-${swRawVal}`);
        const ctxSlug=String(pick.contextId).replace(/[^a-zA-Z0-9._-]+/g,'-').replace(/^-+|-+$/g,'');
        const partnerTag=psId?` [partners: ${psId}]`:'';
        const ctxTitleTag=effectivePackAll && !psId?` [${pick.contextId}]`:'';
        const scenarioFile=path.resolve(studyDir,ctxDoc.scenario);
        const candidates=[
          {seed:pick.seed,margin:pick.margin,score:pick.score},
          ...(effectiveReplayMode==='physics3d'?(pick.fallbackTrials??[]):[]),
        ];
        let packedThisPick=false;
        let lastErr='';
        for(let attempt=0;attempt<candidates.length;attempt++){
          const cand=candidates[attempt];
          const sideSuffix=sideLower==='red'?'-red':'';
          let baseRunId;
          if(effectivePackAll){
            baseRunId=`${pick.candidateId}-${ctxSlug}-s${cand.seed}`+sideSuffix;
          } else {
            baseRunId=(tagParts.length?`${pick.candidateId}-${tagParts.join('-')}-s${cand.seed}`:`${pick.candidateId}-s${cand.seed}`)+sideSuffix;
          }
          const runId=`${runIdPrefix}${baseRunId}`;
          const soloTag=runIdPrefix==='solo-'||Boolean(studyDoc.solo)?' [solo]':'';
          const runTitle=`#${pick.rank} ${pick.candidateId}${soloTag}${partnerTag}${ctxTitleTag} (seed ${cand.seed}, ${cand.score.blue}-${cand.score.red})`;
          const whyText=attempt===0?pick.why:`Rank #${pick.rank} (${pick.candidateId}) neighboring-seed trial on ${pick.contextId} (seed ${cand.seed}, margin ${cand.margin >= 0 ? '+' : ''}${cand.margin} pts; fallback after QC failure on median seed ${pick.seed}).`;
          const studyIdStr=String(studyDoc.id || path.basename(study,path.extname(study)));
          const cmdArgs=[
            rehearsalScript,'match',
            '--scenario',scenarioFile,
            '--mode',effectiveReplayMode,
            '--seed',String(cand.seed),
            '--swap-bot',`${pick.focalSlot}=${path.resolve(studyDir,roleDoc.concept.file)}`,
            '--focal-slot',pick.focalSlot,
            '--pack-viewer',replayDir,
            '--season-label',effectiveSeasonLabel,
            '--run-id',runId,
            '--run-title',runTitle,
            '--why',whyText,
            '--role-id',pick.candidateId,
            '--context-id',pick.contextId,
            '--study-id',studyIdStr,
          ];
          if(effectiveReplayMode==='physics3d' || effectiveStrictQc){
            cmdArgs.push('--strict-qc');
            if(strictQcAllBots || studyDoc.strictQcAllBots)cmdArgs.push('--strict-qc-all-bots');
          }
          if(effectiveIsolateSolo)cmdArgs.push('--isolate-solo');
          if(roleDoc.behavior?.file)cmdArgs.push('--swap-behavior',`${pick.focalSlot}=${path.resolve(studyDir,roleDoc.behavior.file)}`);
          const replayKickoffDir=candidatePool
            ? path.dirname(path.resolve(candidatePool))
            : (roleSelection
              ? path.dirname(path.resolve(roleSelection))
              : (studyDoc.checkpoints?.candidatePool
                ? path.dirname(path.resolve(studyDir,studyDoc.checkpoints.candidatePool))
                : (studyDoc.checkpoints?.roleSelection ? path.dirname(path.resolve(studyDir,studyDoc.checkpoints.roleSelection)) : null)));
          const roleOverrides=resolveRoleOverrides(roleDoc,studyDir,{kickoffDir:replayKickoffDir});
          if(roleOverrides){
            for(const [dotPath,val] of Object.entries(roleOverrides)){
              cmdArgs.push('--set',`${pick.focalSlot}:${dotPath}=${val}`);
            }
          }
          const ecoFile=psDoc?.ecosystem?.file ?? (typeof psDoc?.ecosystem==='string'?psDoc.ecosystem:null) ?? ctxDoc?.ecosystem?.file ?? (typeof ctxDoc?.ecosystem==='string'?ctxDoc.ecosystem:null);
          if(ecoFile)cmdArgs.push('--ecosystem',path.resolve(studyDir,ecoFile));
          const allianceFile=psDoc?.alliance?.file ?? (typeof psDoc?.alliance==='string'?psDoc.alliance:null);
          const blueAllianceFile=(sideLower==='blue'?allianceFile:null) ?? ctxDoc?.blueAlliance?.file ?? (typeof ctxDoc?.blueAlliance==='string'?ctxDoc.blueAlliance:null);
          const redAllianceFile=(sideLower==='red'?allianceFile:null) ?? ctxDoc?.redAlliance?.file ?? (typeof ctxDoc?.redAlliance==='string'?ctxDoc.redAlliance:null);
          if(blueAllianceFile)cmdArgs.push('--blue-alliance',path.resolve(studyDir,blueAllianceFile));
          if(redAllianceFile)cmdArgs.push('--red-alliance',path.resolve(studyDir,redAllianceFile));
          if(Boolean(psDoc?.sameAsFocal || ctxDoc?.sameAsFocal))cmdArgs.push('--same-as-focal');
          const mirrorList=[];
          if(typeof ctxDoc.mirrorSlot==='string' && ctxDoc.mirrorSlot.trim())mirrorList.push(ctxDoc.mirrorSlot.trim());
          if(Array.isArray(ctxDoc.mirrorSlots)){
            for(const m of ctxDoc.mirrorSlots)if(typeof m==='string' && m.trim())mirrorList.push(m.trim());
          } else if(ctxDoc.mirrorSlots && typeof ctxDoc.mirrorSlots==='object'){
            for(const [src,dst] of Object.entries(ctxDoc.mirrorSlots))mirrorList.push(`${src}=${dst}`);
          }
          for(const m of mirrorList)cmdArgs.push('--mirror-slot',m);
          const mergedRateLimits={...(studyDoc.rateLimits??{}),...(ctxDoc.rateLimits??{})};
          if(swDoc && Number.isFinite(swVal)){
            if(swDoc.kind==='corridorSpeedFactor' && swDoc.target)cmdArgs.push('--corridor-speed',`${swDoc.target}=${swVal}`);
            else if(swDoc.kind==='rateLimitFirePerS')mergedRateLimits.firePerS=swVal;
            else if(swDoc.kind==='rateLimitIntakePerS')mergedRateLimits.intakePerS=swVal;
            else if(swDoc.kind==='staffedSupplyInterval')cmdArgs.push('--staffed-supply-interval',String(swVal));
            else if(swDoc.kind==='staffedSupplyCount')cmdArgs.push('--staffed-supply-count',String(Math.max(1,Math.round(swVal))));
          }
          if(Number.isFinite(mergedRateLimits.firePerS))cmdArgs.push('--rate-limit-fire',String(mergedRateLimits.firePerS));
          if(Number.isFinite(mergedRateLimits.intakePerS))cmdArgs.push('--rate-limit-intake',String(mergedRateLimits.intakePerS));
          if(studyDoc.seconds)cmdArgs.push('--seconds',String(studyDoc.seconds));
          if(gameRuntime)cmdArgs.push('--game-runtime',gameRuntime);
          if(noHydrateField || hydratedScenarios.has(scenarioFile))cmdArgs.push('--no-hydrate-field');
          if(appendReplays || packed>0)cmdArgs.push('--append');
          log(`[concept:study] Packing replay ${k + 1}/${picks.length}: ${runId} (${pick.contextId}, seed ${cand.seed}, mode ${effectiveReplayMode})...`);
          const child=spawnSync(process.execPath,cmdArgs,{encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024});
          hydratedScenarios.add(scenarioFile);
          if(child.status===0){
            packed++;
            packedRunIds.add(runId);
            packedThisPick=true;
            if(!hydrationWarned && child.stderr){
              const warnLine=String(child.stderr).split(/\r?\n/).find(line=>/warning:.*field cad|warning:.*hydrat/i.test(line));
              if(warnLine){log(warnLine.trim());hydrationWarned=true;}
            }
            break;
          }
          lastErr=extractPackFailureReason(child.stdout,child.stderr,child.status);
          if(attempt+1<candidates.length){
            log(`[concept:study] Seed ${cand.seed} failed strict QC for ${pick.candidateId}; retrying neighboring seed ${candidates[attempt+1].seed}...`);
          }
        }
        if(!packedThisPick)log(`Warning: failed to pack replay for ${pick.candidateId}: ${lastErr}`);
      }
      if(!appendReplays && packed>0){
        pruneOrphanReplayArtifacts(replayDir);
      }
      if(packedRunIds.size>0){
        const mfPath=path.join(replayDir,'manifest.json');
        if(existsSync(mfPath)){
          try{
            const mf=readJson(mfPath);
            const packedRuns=(mf?.runs??[]).filter(r=>packedRunIds.has(r?.id) && r?.soloAudit && typeof r.soloAudit==='object');
            if(packedRuns.length>0){
              const updatedSoloExp=aggregateSoloExpectation(run.results,{packedRuns});
              if(updatedSoloExp){
                run.results.soloExpectation=updatedSoloExp;
                if(effectiveStrictQc && updatedSoloExp.allPassed===false){
                  run.results.qcPassed=false;
                  run.results.qcFailureCount=Math.max(1,run.results.qcFailureCount??0);
                }
                writeFileSync(out,JSON.stringify(run.results)+'\n');
              }
            }
          }catch(err){
            if(err instanceof SyntaxError || err?.code==='ENOENT'){
              log(`Skipping malformed replay manifest readback (${mfPath}): ${err.message}`);
            }else{
              throw err;
            }
          }
        }
      }
      log(`Packed ${packed} consequential replay(s) to ${replayDir}`);
    }
    if(soloExpectationOut!==undefined){
      const payload=run.results.soloExpectation ?? {schema:SOLO_EXPECTATION_SCHEMA,passedCount:0,totalCount:0,allPassed:true,runs:[]};
      try{writeFileSync(soloExpectationOut,JSON.stringify(payload,null,2)+'\n');}catch(e){throw Error('Cannot write '+soloExpectationOut+': '+e.message);}
      log('Solo expectation: '+path.resolve(soloExpectationOut));
    }
    if(effectiveStrictQc && run.results.soloExpectation?.allPassed===false){
      run.results.qcPassed=false;
      run.results.qcFailureCount=Math.max(1,run.results.qcFailureCount??0);
      try{writeFileSync(out,JSON.stringify(run.results)+'\n');}catch(err){log(`Warning: could not update strict QC result in ${out}: ${err.message}`);}
    }
    if(effectiveStrictQc && run.results.qcPassed===false){
      error(`Strict QC failed on ${run.results.qcFailureCount ?? 1} study trial(s).`);
      return 1;
    }
    return 0;
  }catch(e){error(e.message);return 2;}
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)process.exitCode=await main(process.argv.slice(2));
