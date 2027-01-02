// Record the concept a student selects from a concept study, and the one-sided premises preliminary design holds.
//
// node <plugin-root>/scripts/concept-select.mjs RESULTS.json --candidate ID --basis "WHY" --out DIR [--interface PART=GROUP]...
//   (npm run concept:select -- … in a plugin checkout)
//   Run from the project root. RESULTS.json is an agent-frc/concept-results@1 file (npm run concept:study); its
//   study and concept pins resolve from its folder. DIR must be inside the project. Exit 0 when written, 2 on bad input.
//
// DIR/concept-selection.json (agent-frc/concept-selection@1) pins the results file and the selected concept, keeps
// the student's basis and a snapshot of the ranking, and says whether the selection was first, Pareto and fragile.
// DIR/premises/<id>.json holds one accepted premise per swept quantity of the selected role with a break-even, plus
// a mass premise, in the shape scripts/kernel_layout/premises.py accepted reads. The mass premise observes the library's
// mass record (observes: mass.rangeKg), so preliminary design works out its current value; a rate premise names no library
// fact, and the author adds observes once a record states one. Each range premise is
// one-sided. Each quantity has a fixed better direction (betterDirection in concept-tournament.mjs): the premise
// bounds only the worse side, at the last competitive value before the break-even there, and its better side is the
// validity limit, so a better observation never reopens the design. A break-even found only on the better side is
// noise from a non-monotonic sweep: no premise is written, and the selection lists the pointer under notBounded.
// Paths are relative to the project root.
// Premise IDs are <study ID>.<concept ID>.<pointer path>, so selections from different studies cannot collide.
// A candidate that is not competitive at its base values (any candidate behind the leader) gets no rate premise:
// the selection records ratePremises "none — not competitive at base" and where the candidate would overtake,
// and the command prints a warning. Only its mass premise reaches preliminary design.
// A selected role's ranking is a recommendation from the modelled field; the selection is the student's decision.
import path from 'node:path';
import {readFileSync,writeFileSync,mkdirSync,readdirSync,rmSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {compileConceptBot, toSI, SI_UNIT, FIELD_KIND} from './concept-bot.mjs';
import {sweepableQuantities} from './concept-study.mjs';
import {betterDirection} from './concept-tournament.mjs';
import {resolveGameRuntime} from './game-runtime.mjs';
import {STUDY_SCHEMA, verifyKernelStudyBasis} from './concept-study-kernel.mjs';
import {validateActor, validateCheckpointChain} from './kickoff-checkpoints.mjs';
import {buildConceptHandoff} from './phase-contracts.mjs';
import {computeCoLeaders} from './lib/concept-co-leaders.mjs';

export {computeCoLeaders};

export const SELECTION_SCHEMA='agent-frc/concept-selection@1';
const USAGE='Usage: node "'+fileURLToPath(import.meta.url)+'" RESULTS.json --candidate ID --basis "WHY" --out DIR [--actor-kind students|mentor] [--who "NAME"] [--solo-results FILE] [--allow-solo-audit-failures "REASON"] [--game-runtime DIRECTORY] [--interface PART=GROUP]...';

const label=value=>typeof value==='string' && value.trim().length>0;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const decode=bytes=>JSON.parse(bytes.toString('utf8').replace(/^﻿/,''));
const posix=file=>file.split(path.sep).join('/');
const within=(root,file)=>{const rel=path.relative(root,file);return rel!=='' && !rel.startsWith('..') && !path.isAbsolute(rel);};
const segments=pointer=>pointer.split('/').slice(1,-1).map(s=>s.replace(/~1/g,'/').replace(/~0/g,'~'));

// The SI unit of a swept quantity, from its field name.
export function unitOf(pointer) {
  const parts=segments(pointer), name=parts.at(-1);
  if(parts[0]==='storage' && parts[1]==='capacity')return 'pieces';
  if(name==='topSpeed')return 'm/s';
  if(name==='accel')return 'm/s2';
  if(name==='rotation')return 'deg/s';
  if(name==='secondsPerPiece' || name==='transferTime' || name==='climbTime')return 's';
  if(/Fraction$/.test(name))return '1';
  throw Error('No unit is known for '+pointer+'.');
}

// The default interface group of a swept quantity: drive, the port id, storage, or endgame.
export function interfaceOf(pointer,doc) {
  const [part,index]=segments(pointer);
  if(part==='drive' || part==='storage' || part==='endgame')return part;
  const port=(part==='inputs'?doc.inputs:part==='outputs'?doc.outputs:undefined)?.[Number(index)];
  if(!label(port?.id))throw Error('No port is named by '+pointer+'.');
  return port.id;
}

const premiseId=(concept,tag)=>(concept+'.'+tag).replace(/[^A-Za-z0-9._-]/g,'_');

// Build a compact per-candidate solo expected-vs-actual audit summary from a solo-scoring results document.
export function buildSoloAuditSummary(soloDoc, {selectedCandidate = null, sourceFile = null} = {}) {
  if (!soloDoc || typeof soloDoc !== 'object') return null;
  const byCandidate = new Map();
  const normalizeCodes = raw => {
    const out = [];
    if (Array.isArray(raw.failureCodes)) {
      for (const c of raw.failureCodes) if (c != null && String(c).trim()) out.push(String(c).trim());
    }
    if (Array.isArray(raw.failures)) {
      for (const f of raw.failures) {
        const val = typeof f === 'string' ? f : (f?.code ?? f?.check ?? f?.name ?? null);
        if (val != null && String(val).trim()) out.push(String(val).trim());
      }
    }
    if (raw.pathSmoothnessOk === false && !out.some(c => /path/i.test(c))) out.push('path-smoothness');
    if (raw.humanPlayerQc?.passed === false && !out.some(c => /human|hp/i.test(c))) out.push('human-player-qc');
    return [...new Set(out)];
  };
  const ingest = (cidRaw, entry) => {
    const id = String(cidRaw ?? '').trim();
    if (!id || !entry || typeof entry !== 'object') return;
    const passed = entry.allChecksPassed !== undefined
      ? Boolean(entry.allChecksPassed)
      : (entry.passed !== undefined ? Boolean(entry.passed) : (entry.qcPassed !== false));
    const codes = normalizeCodes(entry);
    const actualPts = Number.isFinite(Number(entry.actualTotalPts))
      ? Number(entry.actualTotalPts)
      : (Number.isFinite(Number(entry.actualPts)) ? Number(entry.actualPts) : null);
    const expectedRangePts = Array.isArray(entry.expectedRangePts) && entry.expectedRangePts.length === 2
      ? entry.expectedRangePts.map(Number)
      : null;
    const record = {id, actualPts, expectedRangePts, passed, failureCodes: codes};
    const prev = byCandidate.get(id);
    if (!prev || (!passed && prev.passed)) {
      byCandidate.set(id, record);
    } else if (!passed && !prev.passed) {
      prev.failureCodes = [...new Set([...prev.failureCodes, ...codes])];
    }
  };

  if (Array.isArray(soloDoc.soloExpectation?.runs) && soloDoc.soloExpectation.runs.length) {
    for (const er of soloDoc.soloExpectation.runs) {
      ingest(er.candidateId ?? er.role ?? er.id ?? er.runId, er);
    }
  } else if (Array.isArray(soloDoc.comparison?.cells)) {
    for (const cell of soloDoc.comparison.cells) {
      for (const t of cell?.trials ?? []) {
        if (t?.soloAudit && typeof t.soloAudit === 'object') {
          ingest(t.soloAudit.candidateId ?? cell.role, t.soloAudit);
        }
      }
    }
  } else if (Array.isArray(soloDoc.runs) && soloDoc.runs.length) {
    for (const er of soloDoc.runs) {
      ingest(er.candidateId ?? er.role ?? er.id ?? er.runId, er);
    }
  }
  const candidates = [...byCandidate.values()].sort((a, b) => a.id.localeCompare(b.id));
  if (!candidates.length) return null;
  const totalCandidates = candidates.length;
  const passedCount = candidates.filter(c => c.passed).length;
  const failedCount = totalCandidates - passedCount;
  const poolCalibrationFailure = failedCount >= Math.ceil(totalCandidates / 2);
  const selEntry = selectedCandidate ? candidates.find(c => c.id === selectedCandidate) : null;
  return {
    schema: 'agent-frc/solo-audit-summary@1',
    ...(sourceFile ? {sourceFile} : {}),
    totalCandidates,
    passedCount,
    failedCount,
    poolCalibrationFailure,
    selectedPassed: selEntry ? selEntry.passed : null,
    candidates,
  };
}

// The selection record and premise records for one candidate. renames maps a default interface name to a group.
export function conceptSelection({results,resultsRef,conceptRef,document,study,studyFile,candidate,basis,selectionFile,renames=new Map(),actor=null,soloAuditSummary=null,soloAuditOverride=null}) {
  if(results?.schema!=='agent-frc/concept-results@1')throw Error('Supply an agent-frc/concept-results@1 file.');
  if(!results.native)throw Error('Rerun concept:study from current native Strategy role evidence.');
  if(results.status!=='complete')throw Error('Resolve the open native study before selecting a candidate.');
  if(!label(basis))throw Error('Give the student’s reason for the selection with --basis.');
  const entry=results.ranking.find(r=>r.id===candidate);
  if(!entry)throw Error('Unknown candidate '+candidate+': choose one of '+results.ranking.map(r=>r.id).join(', ')+'.');
  const officialLimits=results.officialLimits?.[candidate];
  if(!officialLimits)throw Error('Rerun the native concept study to record official robot-limit screening for '+candidate+'.');
  const scenarioId=label(study?.id)?study.id:path.basename(studyFile,path.extname(studyFile));
  const scenario=candidate+(candidate===document.id?'':' (concept '+document.id+')')+' as the focal '+results.side+' robot in concept study '+scenarioId+
    ', contexts '+results.contexts.map(c=>c.id).join(', ')+'.';
  const quantities=new Map(sweepableQuantities(document).map(q=>[q.pointer,q]));
  const shared={scenario,scenarioId,phase:'conceptual-design',source:{file:selectionFile}};
  const coLeaders=computeCoLeaders(results);
  const statisticalStatus=results.leaderSeparatedFromRunnerUp===false?'pareto-co-leaders':'separated-leader';
  const isSelectedCoLeader=statisticalStatus==='pareto-co-leaders' && coLeaders.some(c=>c.id===candidate);
  const premises=[], notBounded=[];
  for(const row of results.competitiveRanges.filter(r=>r.role===candidate)){
    const {low,high}=row.breakEven??{};
    const q=quantities.get(row.pointer);
    if(!q)throw Error(row.pointer+' is not a sweepable quantity of '+document.id+'.');
    const direction=betterDirection(row.pointer), higher=direction==='higher';
    const unit=unitOf(row.pointer),[limitLow,limitHigh]=q.siValidity;
    const conv=v=>toSI(v,q.field,q.unit);
    const at=v=>Number(v.toFixed(3))+(unit==='1'?'':' '+unit);
    if(!row.range || (low===null && high===null)){
      if(isSelectedCoLeader && !row.competitiveAtBase){
        const baseSI=conv(row.base);
        const overtakeList=[row.overtakes?.low,row.overtakes?.high].filter(v=>v!=null);
        const overtakeNote=overtakeList.length?' Overtakes '+row.runnerUp+' at '+overtakeList.map(v=>at(conv(v))).join(' or ')+'.':'';
        premises.push({id:premiseId(scenarioId+'.'+document.id,segments(row.pointer).join('.')),...shared,
          category:'capability',
          basis:'Concept study '+scenarioId+' (statistical tie — Pareto co-leader): '+candidate+' is statistically tied with '+row.runnerUp+
            ' (base mean margin within paired noise). Preserves base '+row.pointer+' at '+at(baseSI)+'; '+(higher?'higher':'lower')+
            ' is better for this quantity, so the premise bounds only the '+(higher?'lower':'upper')+' side; the '+(higher?'upper':'lower')+
            ' bound is the validity limit '+at(higher?limitHigh:limitLow)+'.'+overtakeNote+' Other quantities held at base.',
          unit,interfaces:[interfaceOf(row.pointer,document)],criterion:{range:higher?[baseSI,limitHigh]:[limitLow,baseSI]},
          pointer:row.pointer,betterDirection:direction,base:baseSI,breakEven:null,coLeaderTie:true,
          runnerUp:row.runnerUp,studyMeanMargin:row.runnerUpMeanMargin,
          authored:{value:row.base,bound:row.base,breakEven:null,unit:q.unit}});
      }
      continue;
    }
    // The worse side: below the base for a quantity where higher is better, above it where lower is better.
    const worse=higher?low:high;
    if(worse===null){
      notBounded.push({pointer:row.pointer,betterDirection:direction,breakEven:{low,high},reason:'break-even only on the better side (non-monotonic sweep)'});
      continue;
    }
    const lastAuth=higher?row.range[0]:row.range[1];
    const last=conv(lastAuth), baseSI=conv(row.base), worseSI=conv(worse);
    premises.push({id:premiseId(scenarioId+'.'+document.id,segments(row.pointer).join('.')),...shared,
      category:'capability',
      basis:'Concept study '+scenarioId+': '+candidate+' stays competitive with runner-up '+row.runnerUp+' (mean margin at least '+
        Number(row.runnerUpMeanMargin.toFixed(3))+' paid match points) for '+row.pointer+(higher?' down to ':' up to ')+at(last)+
        ', base '+at(baseSI)+'; it stops being competitive at '+at(worseSI)+'; '+(higher?'higher':'lower')+' is better for this quantity, so '+
        'the premise bounds only the '+(higher?'lower':'upper')+' side; the '+(higher?'upper':'lower')+' bound is the validity limit '+
        at(higher?limitHigh:limitLow)+'. Other quantities held at base.',
      unit,interfaces:[interfaceOf(row.pointer,document)],criterion:{range:higher?[last,limitHigh]:[limitLow,last]},
      pointer:row.pointer,betterDirection:direction,base:baseSI,breakEven:worseSI,
      runnerUp:row.runnerUp,studyMeanMargin:row.runnerUpMeanMargin,
      authored:{value:row.base,bound:lastAuth,breakEven:worse,unit:q.unit}});
  }
  const rates=premises.length;
  const compiled=compileConceptBot(document);
  const envChecks=[
    ['stowedHeight','envelope.stowedHeightMm','stowed height'],
    ['maxHeight','envelope.maxHeightMm','max height'],
    ['frameLength','envelope.frameLengthMm','frame length'],
    ['frameWidth','envelope.frameWidthMm','frame width'],
    ['maxReach','envelope.maxReachMm','max horizontal reach'],
  ];
  for(const [field,observes,desc] of envChecks){
    const rawQ=document.body[field], mm=Number((compiled.concept.body[field]*1000).toFixed(3));
    premises.push({id:premiseId(scenarioId+'.'+document.id,'envelope.'+field),...shared,
      category:'geometry',
      basis:'Conceptual envelope '+desc+' '+rawQ.value+' '+rawQ.unit+' ('+mm+' mm), labelled '+rawQ.label+': '+rawQ.basis.replace(/\.$/,'')+'.',
      unit:'mm',interfaces:['robot'],criterion:{range:[0,mm]},observes,betterDirection:'lower',base:mm,
      authored:{value:rawQ.value,unit:rawQ.unit}});
  }
  const escapePtr=k=>String(k).replace(/~/g,'~0').replace(/\//g,'~1');
  const expandedStorageParts=[];
  if(document.storage?.expandedHeight && compiled.concept.storage.expandedHeight!==undefined){
    const eh=document.storage.expandedHeight, ehMm=Number((compiled.concept.storage.expandedHeight*1000).toFixed(3));
    expandedStorageParts.push('expandedHeight '+eh.value+' '+eh.unit+' ('+ehMm+' mm)');
  }
  if(document.storage?.expandedReach && compiled.concept.storage.expandedReach!==undefined){
    const er=document.storage.expandedReach, erMm=Number((compiled.concept.storage.expandedReach*1000).toFixed(3));
    expandedStorageParts.push('expandedReach '+er.value+' '+er.unit+' ('+erMm+' mm)');
  }
  const expandedStorageNote=expandedStorageParts.length
    ? ' Deployed/netted storage envelope: '+expandedStorageParts.join(', ')+'.'
    : '';
  for(const [piece,rawQ] of Object.entries(document.storage?.capacity??{})){
    if(!rawQ || typeof rawQ!=='object' || !Number.isFinite(rawQ.value))continue;
    const pointer='/storage/capacity/'+escapePtr(piece)+'/value';
    const existing=premises.find(p=>p.pointer===pointer);
    if(existing){
      existing.category='storage';
      existing.observes='storage.capacity.'+piece;
      if(expandedStorageNote)existing.basis+=expandedStorageNote;
      continue;
    }
    const val=Math.round(rawQ.value);
    premises.push({id:premiseId(scenarioId+'.'+document.id,'storage.capacity.'+piece),...shared,
      category:'storage',
      basis:'Conceptual storage capacity '+rawQ.value+' '+(rawQ.unit??'pieces')+' of '+piece+', labelled '+rawQ.label+': '+String(rawQ.basis??'').replace(/\.$/,'')+'.'+expandedStorageNote,
      unit:'pieces',interfaces:[interfaceOf(pointer,document)],criterion:{range:[val,200]},observes:'storage.capacity.'+piece,
      pointer,betterDirection:'higher',base:val,authored:{value:rawQ.value,unit:rawQ.unit??'pieces'}});
  }
  const mass=entry.massLb;
  if(!mass || !Number.isFinite(mass.max))throw Error('Candidate '+candidate+' has no mass range: give the concept mass.');
  const maxKg=Number((Number.isFinite(mass.maxKg)?mass.maxKg:mass.max*0.45359237).toFixed(3));
  const minKg=Number((Number.isFinite(mass.minKg)?mass.minKg:mass.min*0.45359237).toFixed(3));
  const massSource=mass.authority?'the kernel-sourced project budget':'the concept document';
  const authUnit=mass.authoredUnit??'lb', authMin=mass.authoredMin??mass.min, authMax=mass.authoredMax??mass.max;
  premises.push({id:premiseId(scenarioId+'.'+document.id,'massKg'),...shared,
    category:'mass',
    basis:'Mass range '+authMin+'–'+authMax+' '+authUnit+' ('+minKg+'–'+maxKg+' kg), labelled '+mass.label+', from '+massSource+': '+mass.basis.replace(/\.$/,'')+'. The drive and rate assumptions of '+document.id+
      ' were made for a robot at most '+maxKg+' kg.',
    unit:'kg',interfaces:['robot'],criterion:{range:[0,maxKg]},observes:'mass.rangeKg',betterDirection:'lower',base:maxKg,
    authored:{min:authMin,max:authMax,unit:authUnit}});
  const used=new Set(premises.flatMap(p=>p.interfaces));
  for(const [part,group] of renames){
    if(!used.has(part))throw Error('--interface '+part+': no premise uses that interface; use one of '+[...used].join(', ')+'.');
    for(const p of premises)p.interfaces=p.interfaces.map(i=>i===part?group:i);
  }
  const folder=path.posix.dirname(selectionFile), rows=results.competitiveRanges.filter(r=>r.role===candidate), warnings=[];
  const behind=rows.filter(r=>!r.competitiveAtBase);
  const ratePremises=rates?'written':rows.length && behind.length===rows.length?'none — not competitive at base':'none — no worse-side break-even within the sweeps';
  if(!rates)warnings.push('Warning: '+candidate+(ratePremises==='none — not competitive at base'?' is not competitive at base against '+results.leader:
    ' has no worse-side break-even within its sweeps')+', so no rate premise is written; only the mass premise bounds preliminary design.'+
    (behind.some(r=>r.overtakes?.low!=null || r.overtakes?.high!=null)?' It would match or overtake at: '+behind.filter(r=>r.overtakes?.low!=null || r.overtakes?.high!=null)
      .map(r=>r.pointer+' '+[r.overtakes.low,r.overtakes.high].filter(v=>v!=null).join(' or ')).join('; ')+'.':''));
  if(officialLimits){
    const reading=officialLimits.basis.reading;
    const findings=officialLimits.reply.readings.filter(group=>reading===undefined || group.reading===reading);
    const coverage=officialLimits.coverage.filter(group=>reading===undefined || group.reading===reading);
    const failed=findings.some(group=>group.findings.some(row=>row.status==='FAIL'));
    const open=coverage.some(group=>group.findings.some(row=>row.status==='open'));
    if(failed || open)warnings.push('Official robot-limit screen for '+candidate+' has '+
      [failed?'native FAIL findings':null,open?'open evidence coverage':null].filter(Boolean).join(' and ')+'. Review the findings in the selection record.');
  }
  const selection={schema:SELECTION_SCHEMA,selected:candidate,basis:basis.trim(),
    ...(actor?{actor}:{}),
    results:resultsRef,concept:conceptRef,scenarioId,
    wasFirst:results.leader===candidate,leader:results.leader,leaderDecidedBy:results.leaderDecidedBy,
    statisticalStatus,coLeaders,
    pareto:entry.pareto,fragile:results.fragility.fragile,flips:results.fragility.flips,
    ratePremises,notBounded,...(behind.length?{overtakes:behind.map(r=>({pointer:r.pointer,low:r.overtakes?.low??null,high:r.overtakes?.high??null}))}:{}),
    ranking:results.ranking,premises:premises.map(p=>({id:p.id,file:folder+'/premises/'+p.id+'.json'})),
    native:results.native,
    officialLimits,
    ...(soloAuditSummary?{soloAuditSummary}:{}),
    ...(soloAuditOverride?{soloAuditOverride}:{}),
    scope:results.scope,
    note:'The ranking is a recommendation from the modelled field; the student made this selection for the basis given.'};
  return {selection,premises,warnings};
}

function referencedCadPremises(projectRoot) {
  const referenced = new Set();
  if (!projectRoot) return referenced;
  const cadDir = path.join(projectRoot, 'cad');
  if (!existsSync(cadDir)) return referenced;
  (function walk(dir) {
    for (const item of readdirSync(dir, {withFileTypes: true})) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) walk(full);
      else if (item.isFile() && item.name === 'judgement.json') {
        try {
          const j = decode(readFileSync(full));
          for (const ref of j?.premises ?? []) {
            if (label(ref?.file)) referenced.add(path.resolve(projectRoot, ref.file));
          }
        } catch { /* ignore unreadable judgement files */ }
      }
    }
  })(cadDir);
  return referenced;
}

// The premise files in a folder that an earlier selection of the SAME candidate into the same folder wrote and this
// run did not: JSON accepted premise records with phase conceptual-design whose source is this selection file.
// NEVER deletes a premise belonging to a different candidate/concept or referenced by any cad/**/judgement.json.
export function stalePremises(folder,written,selectionFile,{candidatePrefix=null,projectRoot=null}={}) {
  const referenced=referencedCadPremises(projectRoot);
  return readdirSync(folder).filter(name=>name.endsWith('.json') && !written.has(name)).map(name=>path.join(folder,name)).filter(file=>{
    if(referenced.has(path.resolve(file)))return false;
    let record;
    try{record=decode(readFileSync(file));}catch{return false;}
    if(!(record!==null && typeof record==='object' && record.phase==='conceptual-design' && record.source?.file===selectionFile &&
      ['id','scenario','basis','unit'].every(k=>label(record[k])) && Array.isArray(record.interfaces) && Array.isArray(record.criterion?.range)))return false;
    if(candidatePrefix && !record.id.startsWith(candidatePrefix))return false;
    return true;
  });
}

// The command line. Returns the exit code; io injects the project root and output for tests.
export async function main(args,{cwd=process.cwd(),log=console.log,error=console.error,runtimeResolver=resolveGameRuntime,readScenario}={}) {
  let resultsArg,candidate,basis,out,gameRuntime,actorKind,who,soloResultsArg,allowSoloReason;const renames=new Map();
  try{
    for(let i=0;i<args.length;i++){
      const arg=args[i],value=()=>{const v=args[++i];if(v===undefined || v.startsWith('--'))throw Error(USAGE);return v;};
      if(arg==='--candidate' && candidate===undefined)candidate=value();
      else if(arg==='--basis' && basis===undefined)basis=value();
      else if(arg==='--out' && out===undefined)out=value();
      else if(arg==='--actor-kind' && actorKind===undefined)actorKind=value();
      else if(arg==='--who' && who===undefined)who=value();
      else if(arg==='--solo-results' && soloResultsArg===undefined)soloResultsArg=value();
      else if(arg==='--allow-solo-audit-failures' && allowSoloReason===undefined){
        const r=args[++i];
        if(r===undefined || r.startsWith('--') || !label(r))throw Error('--allow-solo-audit-failures requires a non-empty reason.');
        allowSoloReason=r.trim();
      }
      else if(arg==='--game-runtime' && gameRuntime===undefined)gameRuntime=value();
      else if(arg==='--interface'){
        const [part,group,...rest]=value().split('=');
        if(!label(part) || !label(group) || rest.length || renames.has(part))throw Error('Give each --interface once as PART=GROUP.');
        renames.set(part,group);
      }
      else if(!arg.startsWith('--') && resultsArg===undefined)resultsArg=arg;
      else throw Error(USAGE);
    }
    if(!resultsArg || !candidate || !out)throw Error(USAGE);
    if(!label(basis))throw Error('Give the student’s reason for the selection with --basis.');
    let actor=null;
    if(actorKind!==undefined){
      if(String(actorKind).trim()==='agent-exploratory'){
        throw Error('CP4 concept:select refuses actor.kind "agent-exploratory": only students or mentor may select the final concept.');
      }
      actor=validateActor({actorKind,who,exploratory:false}).actor;
    }
    const root=path.resolve(cwd), resultsFile=path.resolve(root,resultsArg), outDir=path.resolve(root,out);
    if(!within(root,resultsFile) || !within(root,outDir))throw Error('Keep the results file and the selection folder inside the project.');
    const project=file=>posix(path.relative(root,file));
    const resultsBytes=readFileSync(resultsFile), results=decode(resultsBytes), base=path.dirname(resultsFile);
    const readPin=(ref,what)=>{
      if(!label(ref?.file) || !/^[a-f0-9]{64}$/.test(ref?.sha256 ?? ''))throw Error('The results file does not pin '+what+'.');
      const file=path.resolve(base,ref.file);
      let bytes;try{bytes=readFileSync(file);}catch{throw Error(what+' file '+ref.file+' cannot be read.');}
      if(hash(bytes)!==ref.sha256)throw Error('Source digest mismatch for '+ref.file+' ('+what+').');
      if(!within(root,file))throw Error(what+' file '+ref.file+' is outside the project.');
      return {file,bytes};
    };
    if(results?.schema!=='agent-frc/concept-results@1')throw Error('Supply an agent-frc/concept-results@1 file.');
    if(results.checkpointStatus==='exploratory' || results.checkpointChain?.status==='exploratory'){
      throw Error('CP4 concept:select refuses exploratory study results: approve all upstream Kickoff checkpoints (CP1->CP3b) and rerun concept:study without --exploratory.');
    }
    // Hard-refuse if referenced or discovered upstream kickoff/ checkpoints are exploratory, provisional, agent-exploratory, or SHA-256 stale.
    const kickoffDirFromResults=results.checkpointChain?.dir ? path.resolve(base,results.checkpointChain.dir) : null;
    const discoveredKickoffDir=kickoffDirFromResults ?? (
      [path.join(root,'kickoff'), path.join(base,'kickoff')].find(d=>
        existsSync(path.join(d,'motion-scope.json')) ||
        existsSync(path.join(d,'archetype-approval.json')) ||
        existsSync(path.join(d,'role-selection.json')) ||
        existsSync(path.join(d,'candidate-pool.json'))
      ) ?? null
    );
    if(discoveredKickoffDir){
      const studyPin=results.study ? (()=>{try{return decode(readPin(results.study,'the study').bytes);}catch{return null;}})() : null;
      const studyDir=results.study?.file ? path.dirname(path.resolve(base,results.study.file)) : base;
      const studyCp=studyPin?.checkpoints && typeof studyPin.checkpoints==='object' ? studyPin.checkpoints : null;
      const effPool=studyCp?.candidatePool ? path.resolve(studyDir,studyCp.candidatePool) : null;
      const effRole=studyCp?.roleSelection ? path.resolve(studyDir,studyCp.roleSelection) : null;
      const studyRoles=Array.isArray(studyPin?.roles)
        ? studyPin.roles.filter(r=>r?.concept!==undefined).map(r=>({
            role:r.id,
            conceptSha256:r.concept?.sha256??null,
            behaviorSha256:r.behavior?.sha256??null,
          }))
        : null;
      const cpCheck=validateCheckpointChain({
        dir:discoveredKickoffDir,
        upTo:'CP3b',
        allowExploratory:false,
        candidateConcepts:results.concepts ?? null,
        ...(studyRoles ? {studyRoles} : {}),
        ...(effRole ? {roleSelectionPath:effRole} : {}),
        ...(effPool ? {candidatePoolPath:effPool} : {}),
        ...(studyPin ? {studyContextCheck:{study:studyPin,studyDir}} : {}),
        strictArchetypes:Boolean(studyCp?.strictArchetypes),
      });
      if(!cpCheck.ok){
        throw Error('CP4 concept:select refused due to upstream Kickoff checkpoint failure ('+cpCheck.status+'): '+cpCheck.issues.join('; '));
      }
    }
    if(!results.native)throw Error('Rerun concept:study from current native Strategy role evidence.');
    if(results.status!=='complete')throw Error('Resolve the open native study before selecting a candidate.');
    if(!results.ranking?.some(r=>r.id===candidate))throw Error('Unknown candidate '+candidate+': choose one of '+(results.ranking??[]).map(r=>r.id).join(', ')+'.');
    const pin=results.concepts?.find(c=>c.role===candidate);
    if(!pin)throw Error('Candidate '+candidate+' pins no concept bot.');
    const concept=readPin(pin,'the '+candidate+' concept'), study=readPin(results.study,'the study');
    const conceptStudy=decode(study.bytes);
    const {native}=results;
    if(conceptStudy?.schema!==STUDY_SCHEMA)throw Error('Rerun concept:study with an agent-frc/concept-study@2 study.');
    await verifyKernelStudyBasis(conceptStudy,native.rules,{
      dir:path.dirname(study.file),projectRoot:root,gameRuntime,runtimeResolver,readScenario,
    });
    // Discover solo-scoring.json / solo-scoring.results.json (or explicit --solo-results FILE) and gate selection on audit results.
    const studyDirForSolo=results.study?.file ? path.dirname(path.resolve(base,results.study.file)) : base;
    let soloResultsFile=null;
    if(soloResultsArg!==undefined){
      soloResultsFile=path.resolve(root,soloResultsArg);
      if(!within(root,soloResultsFile))throw Error('Keep --solo-results inside the project.');
      if(!existsSync(soloResultsFile))throw Error('Solo results file '+soloResultsArg+' cannot be read.');
    }else{
      const candidates=[
        path.join(base,'solo-scoring.json'),
        path.join(base,'solo-scoring.results.json'),
        path.join(studyDirForSolo,'solo-scoring.json'),
        path.join(studyDirForSolo,'solo-scoring.results.json'),
      ];
      soloResultsFile=candidates.find(f=>existsSync(f) && path.resolve(f)!==path.resolve(resultsFile)) ?? null;
    }
    let soloAuditSummary=null;
    let soloAuditOverride=null;
    if(soloResultsFile){
      const soloDoc=decode(readFileSync(soloResultsFile));
      soloAuditSummary=buildSoloAuditSummary(soloDoc,{selectedCandidate:candidate,sourceFile:project(soloResultsFile)});
      if(soloAuditSummary && (soloAuditSummary.selectedPassed===false || soloAuditSummary.poolCalibrationFailure===true)){
        const failedList=soloAuditSummary.candidates.filter(c=>c.passed===false)
          .map(c=>c.id+(c.failureCodes.length?' ['+c.failureCodes.join(', ')+']':'')).join('; ');
        const reasons=[
          soloAuditSummary.selectedPassed===false ? 'selected candidate "'+candidate+'" failed solo expected-vs-actual audit' : null,
          soloAuditSummary.poolCalibrationFailure ? 'pool calibration failure ('+soloAuditSummary.passedCount+'/'+soloAuditSummary.totalCandidates+' passed; >= half failed)' : null,
        ].filter(Boolean).join(' and ');
        if(!allowSoloReason){
          throw Error('CP4 concept:select refused: '+reasons+'. Failed: '+(failedList||'see solo audit')+'. Fix the underlying physics/controller issue and rerun the solo study, or pass --allow-solo-audit-failures "REASON" to record an explicit override.');
        }
        soloAuditOverride={reason:allowSoloReason,allowedAt:new Date().toISOString()};
      }
    }
    const selectionFile=project(path.join(outDir,'concept-selection.json'));
    const conceptDoc=decode(concept.bytes);
    const {selection,premises,warnings}=conceptSelection({results,document:conceptDoc,study:conceptStudy,studyFile:study.file,
      candidate,basis,selectionFile,renames,actor,soloAuditSummary,soloAuditOverride,
      resultsRef:{file:project(resultsFile),sha256:hash(resultsBytes)},
      conceptRef:{id:pin.id,file:project(concept.file),sha256:pin.sha256}});
    if(soloAuditOverride){
      warnings.push('Warning: solo audit failure override recorded — '+soloAuditOverride.reason);
    }
    mkdirSync(path.join(outDir,'premises'),{recursive:true});
    writeFileSync(path.join(outDir,'concept-selection.json'),JSON.stringify(selection,null,2)+'\n');
    for(const p of premises)writeFileSync(path.join(outDir,'premises',p.id+'.json'),JSON.stringify(p,null,2)+'\n');
    // Append-only concept handoff snapshot under kickoff/handoffs/<candidate>.concept-handoff.json.
    const handoffSlug=candidate.replace(/[^A-Za-z0-9._-]/g,'_');
    const handoffPath=path.join(root,'kickoff','handoffs',`${handoffSlug}.concept-handoff.json`);
    const gameSelRel=existsSync(path.join(root,'kickoff','game-selection.json'))
      ? 'kickoff/game-selection.json'
      : (existsSync(path.join(root,'kickoff')) ? readdirSync(path.join(root,'kickoff')).find(f=>f.endsWith('-selection.json')) : null);
    const handoffDoc=buildConceptHandoff({
      mode:'promoted',
      selectionFile,
      studyId:selection.scenarioId,
      candidateId:candidate,
      architectureName:conceptDoc.name ?? candidate,
      basis:selection.basis,
      actor:actor ?? null,
      gameRef:{
        selectionFile:gameSelRel ? (gameSelRel.startsWith('kickoff/') ? gameSelRel : 'kickoff/'+gameSelRel) : null,
        season:native?.rules?.season ?? null,
        snapshot:null,
      },
      conceptSnapshot:conceptDoc,
      premises,
    });
    mkdirSync(path.dirname(handoffPath),{recursive:true});
    writeFileSync(handoffPath,JSON.stringify(handoffDoc,null,2)+'\n');
    for(const w of warnings)log(w);
    log('Selection: '+selectionFile);
    log('Handoff: '+project(handoffPath));
    for(const p of selection.premises)log('Premise: '+p.file);
    const candidatePrefix=premiseId(selection.scenarioId+'.'+conceptDoc.id,'');
    for(const file of stalePremises(path.join(outDir,'premises'),new Set(premises.map(p=>p.id+'.json')),selectionFile,{candidatePrefix,projectRoot:root})){
      rmSync(file);
      log('Removed stale premise '+project(file));
    }
    return 0;
  }catch(e){error(e.message);return 2;}
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)process.exitCode=await main(process.argv.slice(2));
