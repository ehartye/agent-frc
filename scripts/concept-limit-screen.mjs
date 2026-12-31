import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {canonicalDriveType, toSI} from './concept-bot.mjs';
import {evidenceReader, label, readStudy} from './study-evidence.mjs';
import {posix} from './lib/io-utils.mjs';

const pointer = index => '/'+index;
const indexList = (values, length) => Array.isArray(values) && values.every(index =>
  Number.isSafeInteger(index) && index>=0 && index<length) && new Set(values).size===values.length;
const strings = values => Array.isArray(values) && values.every(label) && new Set(values).size===values.length;
const key = ({reading, rule}) => JSON.stringify([reading, rule]);

function input(root, ref) {
  if (ref === undefined) return {value:[]};
  if (typeof ref !== 'string') return {file:ref.path, value:evidenceReader(root)(ref)};
  const file=path.resolve(root, ref), saved=readStudy(file);
  return {file:posix(path.relative(root,file)), value:saved.value};
}

function evidenceRows(value, count) {
  if(!Array.isArray(value)) throw Error('Robot-limit coverage is an array of source-bound rule attestations.');
  const seen=new Set();
  return value.map((row,index)=>{
    if(!row || !Object.keys(row).every(field=>['rule','reading','claims','basis','conditions','events','copies'].includes(field)) ||
      !label(row.rule) || (row.reading!==null && !label(row.reading)) ||
      !indexList(row.claims,count) || !row.claims.length || !label(row.basis) ||
      !indexList(row.conditions??[],Number.MAX_SAFE_INTEGER) || !strings(row.events??[]) || !strings(row.copies??[]))
      throw Error('Coverage '+pointer(index)+' needs an exact native rule and reading, claim indices and a source basis.');
    const id=key(row);
    if(seen.has(id)) throw Error('Use one coverage record for '+row.rule+' under each reading.');
    seen.add(id);
    return row;
  });
}

function coverageFor(finding, scope, witness, claims, events, source) {
  const reasons=[];
  if(finding.status==='DOES_NOT_APPLY' && events.length && scope?.events.length && !scope.events.some(event=>events.includes(event)))
    return {status:'not applicable',reasons:['The explicitly selected event context falls outside this rule.']};
  if(!['PASS','FAIL','DOES_NOT_APPLY'].includes(finding.status))
    return {status:'open',reasons:[finding.detail]};
  if(!scope) return {status:'open',reasons:['The finding has no exact rule scope under this reading.']};

  const limited=scope.events.filter(event=>events.includes(event));
  if(scope.events.length && (!limited.length || !limited.every(event=>witness?.events?.includes(event))))
    reasons.push('Supply event coverage for '+(limited.length?limited:scope.events).join(', ')+'.');
  if(!witness) {
    const times=scope.when.length?' covering '+scope.when.join(', '):'';
    reasons.push('Supply source-bound observations'+times+' for this rule and reading.');
  } else {
    if(scope.missingTimes?.length) reasons.push('Missing matching observations for '+scope.missingTimes.join(', ')+'.');
    const {status,margin,detail}=scope.scoped??{};
    if(!isDeepStrictEqual({status,margin},{status:finding.status,margin:finding.margin}))
      reasons.push('The kernel does not reproduce this verdict and margin from the cited claims.');
    if(scope.perCopy && (!label(detail) || detail!==finding.detail))
      reasons.push('The cited claims do not reproduce the full native copy-by-copy finding.');
    const copies=new Set(witness.claims.map(index=>claims[index].copy).filter(Boolean));
    if(((scope.perCopy || copies.size) && !witness.copies?.length) ||
      witness.copies?.some(copy=>!copies.has(copy)) || [...copies].some(copy=>!witness.copies?.includes(copy)))
      reasons.push('Identify every relevant copy and cite its matching claims.');
  }
  if(scope.conditions && !(witness?.conditions?.length===scope.conditions &&
    witness.conditions.every(index=>index<scope.conditions)))
    reasons.push('Supply source evidence for the native conditions, including any zone or state.');
  return {status:reasons.length?'open':finding.status==='DOES_NOT_APPLY'?'not applicable':'source-bound',reasons,
    ...(witness?{source, basis:witness.basis, claims:witness.claims.map(pointer)}:{})};
}

function assumedMass(document, scopes, reading) {
  if(document.mass && typeof document.mass==='object') {
    const factor=document.mass.unit==='kg'?1/0.45359237:1;
    const rawMin=Number.isFinite(document.mass.min)?document.mass.min:document.mass.value;
    const rawMax=Number.isFinite(document.mass.max)?document.mass.max:document.mass.value;
    const rounding=value=>Number(value.toFixed(6));
    return {
      min:rounding(rawMin*factor),max:rounding(rawMax*factor),
      minKg:rounding(document.mass.unit==='kg'?rawMin:rawMin*0.45359237),
      maxKg:rounding(document.mass.unit==='kg'?rawMax:rawMax*0.45359237),
      authoredUnit:document.mass.unit,authoredMin:rawMin,authoredMax:rawMax,
      label:document.mass.label,basis:document.mass.basis,default:false,
    };
  }
  const budgets=scopes.filter(group=>reading===undefined || group.reading===reading)
    .map(group=>group.inspectionBudget);
  const [budget]=budgets;
  if(!budget || !budgets.every(other=>isDeepStrictEqual(budget,other))) return null;
  const kg=budget.limit.si, lb=kg/0.45359237;
  const rounding=value=>Number(value.toFixed(6));
  return {
    min:rounding(.75*lb),max:rounding(.95*lb),minKg:rounding(.75*kg),maxKg:rounding(.95*kg),
    authoredUnit:'kg',authoredMin:rounding(.75*kg),authoredMax:rounding(.95*kg),
    label:'assumed',default:true,
    basis:'Default 75–95% project budget from the native inspection limit '+budget.rule+
      ' in its stated counting and exclusion scope. Verify that accounting for inspection.',
    authority:budget,
  };
}

export function deriveDesignIntent(document) {
  if (!document || typeof document !== 'object' || !document.body) return null;
  const b = document.body;
  const len = (q, field) => (q && Number.isFinite(q.value) && typeof q.unit === 'string') ? toSI(q.value, field, q.unit) : null;
  const fl = len(b.frameLength, 'body.frameLength');
  const fw = len(b.frameWidth, 'body.frameWidth');
  const sh = len(b.stowedHeight, 'body.stowedHeight');
  const mh = len(b.maxHeight, 'body.maxHeight');
  const mr = len(b.maxReach, 'body.maxReach');
  let massMaxKg = null;
  if (document.mass && typeof document.mass === 'object' && typeof document.mass.unit === 'string') {
    const rawMax = Number.isFinite(document.mass.max) ? document.mass.max : document.mass.value;
    if (Number.isFinite(rawMax)) massMaxKg = toSI(rawMax, 'mass', document.mass.unit);
  }
  const out = {};
  if (fl !== null && fw !== null) out.perimeterM = Number((2 * (fl + fw)).toFixed(6));
  if (sh !== null) out.stowedHeightM = Number(sh.toFixed(6));
  if (mh !== null) out.maxHeightM = Number(mh.toFixed(6));
  if (mr !== null) out.maxReachM = Number(mr.toFixed(6));
  if (massMaxKg !== null) out.massMaxKg = Number(massMaxKg.toFixed(6));
  return Object.keys(out).length ? out : null;
}

const DEFAULT_GROUND_CLEARANCE_M = 0.0508;
const DEFAULT_MAX_USABLE_FRACTION = 0.45;
const DEFAULT_BULK_PACKING_FRACTION = 0.55;

const normPiece = token => String(token ?? '').trim().toLowerCase().replace(/^piece\./, '').replace(/[\s_-]+/g, ' ').trim();

function lookupMetrics(pieceMetrics, pieceKey) {
  if (!pieceMetrics || typeof pieceMetrics !== 'object') return null;
  const target = normPiece(pieceKey);
  if (pieceMetrics[target]) return pieceMetrics[target];
  for (const [k, v] of Object.entries(pieceMetrics)) {
    if (normPiece(k) === target) return v;
  }
  return null;
}

const SWERVE_MODULE_SIZE_M = 0.145;
const SWERVE_MODULE_HEIGHT_M = 0.115;
const BUMPER_SPLIT_GAP_M = 0.004;
const HOPPER_WALL_THICKNESS_M = 0.010;

export function screenCapacityLimits(document, pieceMetrics, {
  maxUsableFraction = DEFAULT_MAX_USABLE_FRACTION,
  bulkPackingFraction = DEFAULT_BULK_PACKING_FRACTION,
} = {}) {
  const capMap = document?.storage?.capacity;
  const body = document?.body;
  if (!capMap || typeof capMap !== 'object' || !body || !pieceMetrics || typeof pieceMetrics !== 'object') return [];
  const len = (q, field) => (q && Number.isFinite(q.value) && typeof q.unit === 'string') ? toSI(q.value, field, q.unit) : null;
  const fl = len(body.frameLength, 'body.frameLength');
  const fw = len(body.frameWidth, 'body.frameWidth');
  const sh = len(body.stowedHeight, 'body.stowedHeight');
  const bm = body.bumper ? (len(body.bumper, 'body.bumper') ?? 0) : 0;
  if (fl === null || fw === null || sh === null) return [];
  const chamferAreaCut = (halfX, halfY) => {
    if (body.frameProfile?.kind !== 'rear-chamfer') return 0.0;
    const [fx, fy] = body.frameProfile.shortSideFractions ?? [0.1, 0.1];
    const cx = Math.min(halfX * 0.4, 2.0 * halfX * Number(fx));
    const cy = Math.min(halfY * 0.4, 2.0 * halfY * Number(fy));
    return cx * cy;
  };
  let areaM2 = Math.max(0.0, fl * fw - chamferAreaCut(0.5 * fl, 0.5 * fw));
  const gcM = body.groundClearance ? (len(body.groundClearance, 'body.groundClearance') ?? DEFAULT_GROUND_CLEARANCE_M) : DEFAULT_GROUND_CLEARANCE_M;
  const bellyPackaging = body.bellyPackaging ?? 'standard';
  const betweenModules = bellyPackaging === 'between-modules';
  const bumperContainment = Boolean(document.storage?.bumperContainment);
  const stowedHClearM = Math.max(0.0, sh - gcM);
  const cornerKeepoutH = betweenModules ? Math.max(0.0, Math.min(SWERVE_MODULE_HEIGHT_M, stowedHClearM)) : 0.0;
  const cornerKeepoutVolM3 = betweenModules ? 4 * SWERVE_MODULE_SIZE_M * SWERVE_MODULE_SIZE_M * cornerKeepoutH : 0.0;
  let stowedVolM3 = Math.max(0.0, areaM2 * stowedHClearM - cornerKeepoutVolM3);
  const expH = document.storage?.expandedHeight ? (len(document.storage.expandedHeight, 'storage.expandedHeight') ?? sh) : sh;
  const expR = document.storage?.expandedReach ? (len(document.storage.expandedReach, 'storage.expandedReach') ?? 0) : 0;
  const primaryFace = document.inputs?.[0]?.face ?? 'front';
  const intakeFaceSpan = (primaryFace === 'front' || primaryFace === 'back') ? fw : fl;
  const effAreaM2 = areaM2 + (expR > 0 ? Math.max(0, expR) * intakeFaceSpan : 0);
  const activeTopM = Math.max(sh, expH);
  const hClearM = Math.max(0.0, activeTopM - gcM);
  const hClearMm = hClearM * 1000.0;
  const activeCornerKeepoutH = betweenModules ? Math.max(0.0, Math.min(SWERVE_MODULE_HEIGHT_M, hClearM)) : 0.0;
  const activeCornerKeepoutVolM3 = betweenModules ? 4 * SWERVE_MODULE_SIZE_M * SWERVE_MODULE_SIZE_M * activeCornerKeepoutH : 0.0;
  let volM3 = Math.max(0.0, effAreaM2 * hClearM - activeCornerKeepoutVolM3);
  let upperTrayVolumeM3 = 0.0;
  if (bumperContainment) {
    const overhang = Math.max(0.0, bm - HOPPER_WALL_THICKNESS_M);
    const bumperTopM = bm > 1e-6
      ? Math.min(sh - 0.035, gcM + 0.127)
      : gcM + Math.min(0.0508, Math.max(0.020, (sh - gcM) * 0.25));
    const splitZM = bumperTopM + BUMPER_SPLIT_GAP_M;
    if (overhang > 1e-6 && activeTopM > splitZM + 0.02) {
      const upperFl = fl + 2 * overhang;
      const upperFw = fw + 2 * overhang;
      const upperAreaM2 = Math.max(areaM2, upperFl * upperFw - chamferAreaCut(0.5 * upperFl, 0.5 * upperFw));
      const extraBandAreaM2 = Math.max(0.0, upperAreaM2 - areaM2);
      const stowedUpperH = Math.max(0.0, sh - splitZM);
      const activeUpperH = Math.max(0.0, activeTopM - splitZM);
      stowedVolM3 += extraBandAreaM2 * stowedUpperH;
      upperTrayVolumeM3 = extraBandAreaM2 * activeUpperH;
      volM3 += upperTrayVolumeM3;
    }
  }
  const expanded = expH > sh + 1e-9 || expR > 1e-9;
  const checks = [];
  for (const [pieceKey, capQ] of Object.entries(capMap)) {
    const metrics = lookupMetrics(pieceMetrics, pieceKey);
    const vol = Number(metrics?.solidVolumeM3 ?? metrics?.solid_volume_m3);
    const kepler = Number(metrics?.theoreticalPackingFraction ?? metrics?.theoretical_packing_fraction);
    const narrowMm = Number(metrics?.narrowMm ?? metrics?.narrow_mm);
    if (!metrics || !Number.isFinite(vol) || vol <= 0 || !Number.isFinite(kepler) || !Number.isFinite(narrowMm)) continue;
    const claimed = Math.round(Number(capQ?.value ?? capQ));
    if (!Number.isFinite(claimed)) continue;
    const stowedTheoreticalMax = Math.floor(stowedVolM3 * kepler / vol);
    const stowedRealisticMax = Math.floor(stowedVolM3 * maxUsableFraction * bulkPackingFraction / vol);
    const theoreticalMax = Math.floor(volM3 * kepler / vol);
    const realisticMax = Math.floor(volM3 * maxUsableFraction * bulkPackingFraction / vol);
    const reasons = [];
    if (hClearMm < narrowMm) reasons.push(`clear height ${hClearMm.toFixed(1)} mm < piece narrow dimension ${narrowMm.toFixed(1)} mm`);
    if (claimed > theoreticalMax) reasons.push(`claimed capacity ${claimed} > theoretical packing bound ${theoreticalMax}`);
    if (claimed > realisticMax) reasons.push(`claimed capacity ${claimed} > realistic usable envelope bound ${realisticMax}`);
    checks.push({
      piece: pieceKey,
      claimed,
      stowedTheoreticalMax,
      stowedRealisticMax,
      theoreticalMax,
      realisticMax,
      expanded,
      bellyPackaging,
      bumperContainment,
      ...(betweenModules ? {cornerKeepoutVolumeM3: Number(activeCornerKeepoutVolM3.toFixed(6))} : {}),
      ...(bumperContainment ? {upperTrayVolumeM3: Number(upperTrayVolumeM3.toFixed(6))} : {}),
      envelopeVolumeM3: Number(volM3.toFixed(6)),
      pieceVolumeM3: Number(vol.toFixed(8)),
      narrowMm: Number(narrowMm.toFixed(3)),
      clearHeightMm: Number(hClearMm.toFixed(3)),
      status: reasons.length ? 'fail' : 'pass',
      reason: reasons.length ? reasons.join('; ') : null,
    });
  }
  return checks;
}

export function drivetrainAdvisoriesFor(document) {
  const driveType = document?.drive?.type ?? 'swerve';
  const canon = canonicalDriveType(driveType);
  const advisories = [];
  if (canon === 'differential') {
    for (const p of document?.inputs ?? []) {
      if (p?.face === 'left' || p?.face === 'right') {
        advisories.push({
          code: 'nonholonomic_side_input',
          severity: 'advisory',
          driveType,
          portId: p.id,
          face: p.face,
          message: `Differential/tank chassis declares ${p.face}-face input port "${p.id}": nonholonomic drivetrain cannot strafe into a side face and must pivot on approach.`,
        });
      }
    }
    for (const p of document?.outputs ?? []) {
      if ((p?.face === 'left' || p?.face === 'right') && !p?.ranged?.turret) {
        advisories.push({
          code: 'nonholonomic_side_output',
          severity: 'advisory',
          driveType,
          portId: p.id,
          face: p.face,
          message: `Differential/tank chassis declares fixed ${p.face}-face output port "${p.id}" without a turret: nonholonomic drivetrain cannot strafe into a side face and must pivot on approach.`,
        });
      }
    }
  } else if (canon === 'mecanum') {
    advisories.push({
      code: 'mecanum_physics3d_check',
      severity: 'advisory',
      driveType,
      message: 'Mecanum drivetrain: verify crabbed-ramp slip and lateral defense pushing resistance in physics3d.',
    });
  } else if (canon === 'other') {
    advisories.push({
      code: 'other_drive_holonomic_fallback',
      severity: 'advisory',
      driveType,
      message: 'drive.type "other" falls back to holonomic swerve kinematics/dynamics during simulation; interpret mobility limits accordingly.',
    });
  }
  return advisories;
}

/** Keep native claim evaluation and evidence coverage side by side. Coverage never changes a kernel finding. */
export function screenConceptLimits(document, {runtime, selection, edition, reading, root, claimInput, limitEvidence, pieceMetrics, launcherClearance}) {
  const claims=input(root,claimInput), evidence=input(root,limitEvidence);
  if(!Array.isArray(claims.value) || claims.value.some(claim=>!claim || typeof claim!=='object' || Array.isArray(claim)))
    throw Error('Robot claims must be a file containing an array of native kernel Claims.');
  const attestations=evidenceRows(evidence.value,claims.value.length);
  const designIntentSpec=deriveDesignIntent(document);
  const temporary=mkdtempSync(path.join(tmpdir(),'native-robot-limit-'));
  const claimsFile=path.join(temporary,'claims.json'), evidenceFile=path.join(temporary,'evidence.json');
  const conceptFile=path.join(temporary,'concept.json');

  let reply, scopes;
  try {
    writeFileSync(claimsFile,JSON.stringify(claims.value));
    writeFileSync(evidenceFile,JSON.stringify(attestations));
    writeFileSync(conceptFile,JSON.stringify(document));
    reply=runtime.robot(selection,claimsFile);
    scopes=runtime.robotScope({...selection, ...(designIntentSpec?{designIntent:designIntentSpec}:{}), conceptFile},claimsFile,evidenceFile);
  } finally {
    rmSync(temporary,{recursive:true,force:true});
  }
  if(reading!==undefined && !reply.readings.some(row=>row.reading===reading))
    throw Error('Choose a modeled reading returned by the selected native game (available: '+
      reply.readings.map(row=>JSON.stringify(row.reading)).join(', ')+').');
  const selectedReading=reading===undefined && reply.readings.length===1?reply.readings[0].reading:reading;
  const namedOnly=reply.readings.length>0 && reply.readings.every(row=>row.reading!==null);
  const coverage=reply.readings.map(group=>{
    const scoped=new Map((scopes.find(row=>row.reading===group.reading)?.scopes??[]).map(row=>[row.rule,row]));
    return {
      reading:group.reading,
      findings:group.findings.map(finding=>{
        let index=attestations.findIndex(row=>key(row)===key({...finding,reading:group.reading}));
        if(index<0 && namedOnly) index=attestations.findIndex(row=>key(row)===key({...finding,reading:null}));
        return {rule:finding.rule,...coverageFor(finding,scoped.get(finding.rule),attestations[index],claims.value,
          selection.events,{file:evidence.file,pointer:pointer(index)})};
      }),
    };
  });
  const designIntent=scopes.map(group=>{
    const list=Array.isArray(group.designIntent)?group.designIntent:[];
    return {
      reading:group.reading,
      findings:list,
      summary:{
        pass:list.filter(f=>f.status==='PASS').length,
        fail:list.filter(f=>f.status==='FAIL').length,
        unresolved:list.filter(f=>f.status!=='PASS' && f.status!=='FAIL').length,
      },
    };
  });
  const scopeMetrics = pieceMetrics ?? scopes.find(row => selectedReading === undefined || row.reading === selectedReading)?.pieceMetrics ?? scopes[0]?.pieceMetrics;
  const capacityChecks = screenCapacityLimits(document, scopeMetrics);
  const resolvedLauncherClearance = launcherClearance
    ?? scopes.find(row => selectedReading === undefined || row.reading === selectedReading)?.launcherClearance
    ?? scopes[0]?.launcherClearance
    ?? null;
  const drivetrainAdvisories = drivetrainAdvisoriesFor(document);
  return {
    basis:{kernelRevision:runtime.provenance.revision,season:selection.season??null,edition,events:selection.events,
      ...(selection.snapshot?{snapshot:{file:posix(path.relative(root,selection.snapshot)),sha256:readStudy(selection.snapshot).sha256}}:{}),
      ...(selectedReading===undefined?{}:{reading:selectedReading})},
    claims:claims.value.map((claim,index)=>({claim,source:{file:claims.file,pointer:pointer(index)}})),
    reply,
    coverage,
    designIntent,
    capacityChecks,
    launcherClearance:resolvedLauncherClearance,
    drivetrainAdvisories,
    massBudget:assumedMass(document,scopes,selectedReading),
  };
}
