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
const posix=file=>file.split(path.sep).join('/');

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
export function analyzeTournament({baseRoles,contexts,cells,axes=[],variants=[],signals={},scoreLabel='paid match points'}) {
  const margin=new Map(cells.map(c=>[c.role+'\u0000'+c.context,c.margin]));
  const standing=id=>{
    const margins=contexts.map(c=>margin.get(id+'\u0000'+c.id));
    if(margins.some(m=>!Number.isFinite(m)))return null;
    // Rounded to 12 significant digits, so sums of fractional expected points compare exactly.
    return {id,margins:margins.map(tidy),meanMargin:tidy(margins.reduce((a,b)=>a+b,0)/margins.length),worstMargin:tidy(Math.min(...margins))};
  };
  const base=baseRoles.map(role=>{
    const row=standing(role.id);
    if(!row)throw Error('Role '+role.id+' needs a played margin in every context.');
    return {...row,concept:role.concept??null};
  });
  // Regret against the best base candidate in each context; variants are not candidates.
  const best=contexts.map((_,i)=>Math.max(...base.map(b=>b.margins[i])));
  const ranked=[...base].sort(byStanding).map((b,i)=>{
    const s=signals[b.id]??null;
    return {rank:i+1,id:b.id,concept:b.concept,meanMargin:b.meanMargin,worstMargin:b.worstMargin,
      maximumRegret:tidy(Math.max(...b.margins.map((m,j)=>best[j]-m))),
      margins:Object.fromEntries(contexts.map((c,j)=>[c.id,b.margins[j]])),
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

  const played=new Map(variants.filter(v=>v.status==='ok').map(v=>[v.id,standing(v.id)]).filter(([,row])=>row));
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
    const points=axis.values.flatMap(value=>{
      const row=value===tidy(axis.base)?base.find(b=>b.id===role):
        played.get(variants.find(v=>v.baseRole===role && v.pointer===axis.pointer && v.value===value && v.status==='ok')?.id);
      return row?[{value,meanMargin:row.meanMargin,worstMargin:row.worstMargin,competitive:row.meanMargin>=runnerUp.meanMargin}]:[];
    });
    const at=points.findIndex(p=>p.value===tidy(axis.base));
    const entry={role,pointer:axis.pointer,label:axis.label,base:axis.base,runnerUp:runnerUp.id,
      runnerUpMeanMargin:runnerUp.meanMargin,competitiveAtBase:points[at].competitive};
    if(entry.competitiveAtBase){
      let lo=at,hi=at;
      while(lo>0 && points[lo-1].competitive)lo--;
      while(hi<points.length-1 && points[hi+1].competitive)hi++;
      Object.assign(entry,{range:[points[lo].value,points[hi].value],
        breakEven:{low:lo>0?points[lo-1].value:null,high:hi<points.length-1?points[hi+1].value:null}});
    } else {
      // Not competitive at base: the nearest swept value on each side where it would match or overtake runnerUp.
      const nearest=list=>list.find(p=>p.competitive)?.value??null;
      Object.assign(entry,{range:null,breakEven:{low:null,high:null},
        overtakes:{low:nearest(points.slice(0,at).reverse()),high:nearest(points.slice(at+1))}});
    }
    return {...entry,margins:points,heldAtBase:true,
      statement:'Competitive where the mean margin is at least '+runnerUp.id+'’s '+runnerUp.meanMargin+' '+scoreLabel+'. '+HELD_AT_BASE};
  });
  return {leader,leaderDecidedBy,ranking,fragility:{fragile:flips.length>0,flips},competitiveRanges,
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
const HIGHER=new Set(['topSpeed','accel','rotation','successFraction']), LOWER=new Set(['secondsPerPiece','transferTime','climbTime']);
export function betterDirection(pointer) {
  const fields=pointer.split('/').slice(1,-1), field=fields.at(-1);
  if(fields[0]==='storage' && fields[1]==='capacity')return 'higher';
  if(HIGHER.has(field))return 'higher';
  if(LOWER.has(field))return 'lower';
  throw Error('No better direction is defined for '+pointer+' ('+field+').');
}

// Builds and plays the tournament. options: maxMatches, allowLong, now (milliseconds), log, outDir (the folder
// result file references are relative to). Returns {status: 'ok', results} or {status: 'stopped', reason}.
export async function runTournament(studyFile,{maxMatches=DEFAULT_MAX_MATCHES,allowLong=false,full=false,workers,budgetSeconds,now=()=>performance.now(),log=()=>{},outDir,gameRuntime,projectRoot=process.cwd()}={}) {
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
  const played=await compareKernelConcepts(study,expansion,documents,{dir,projectRoot,gameRuntime,maxMatches,full,allowLong,workers,budgetSeconds,log});
  if(played.status!=='ok')return played;
  const {comparison,axes,variants,openAxes,openRefereeTests=[],incompleteScoreNotes=[],rules,officialLimits}=played;
  const contexts=comparison.contexts.map(({id,basis})=>({id,basis}));
  const signals=Object.fromEntries([...documents].map(([id,document])=>[id,costSignals(document)]));
  const analysis=comparison.status==='complete'?analyzeTournament({
    baseRoles:expansion.baseRoles.map(r=>({id:r.id,concept:documents.get(r.id).id})),
    contexts,cells:comparison.cells,axes,variants,signals,scoreLabel:'paid match points'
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

const USAGE='Usage: node "'+fileURLToPath(import.meta.url)+'" STUDY.json --out RESULTS.json [--game-runtime DIRECTORY] [--html PAGE.html] [--workers N] [--allow-long] [--max-matches N] [--full]';

// The command line. Returns the exit code; io injects the clock and output for tests.
export async function main(args,{now,log=console.log,error=console.error}={}) {
  let study,out,html,gameRuntime,workers,allowLong=false,full=false,maxMatches=DEFAULT_MAX_MATCHES;
  for(let i=0;i<args.length;i++){
    const arg=args[i], value=()=>{const v=args[++i];if(v===undefined || v.startsWith('--'))throw Error(USAGE);return v;};
    try{
      if(arg==='--out' && out===undefined)out=value();
      else if(arg==='--html' && html===undefined)html=value();
      else if(arg==='--game-runtime' && gameRuntime===undefined)gameRuntime=value();
      else if(arg==='--workers'){workers=Number(value());if(!Number.isInteger(workers) || workers<1)throw Error('--workers takes a positive whole number.');}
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
    const run=await runTournament(study,{maxMatches,allowLong,full,workers,log,gameRuntime,outDir:path.dirname(path.resolve(out)),...(now?{now}:{})});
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
