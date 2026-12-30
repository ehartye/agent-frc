// guided-project/v1. Only the task, search space and student notes travel.
// Use complete motor pairs and regenerate each profile with the local fit engine.
import {sample,valid as inDomain} from './scalar.mjs';
import {criteria,rankSamples} from './trade.mjs';

const only = (o,keys)=>o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).every(k=>keys.includes(k));
const valid = v=>Number.isFinite(v) && v>=1e-9 && v<=1e9;
const note = v=>typeof v==='string' && v.trim() && v.length<=360 && !/[\x00-\x1f\x7f]/.test(v);

export function exampleProject({mechanism:k,task:t}) {
  const [reduction,geometry] = {
    shooter:[[1,3],{radius_m:[.04,.06],angle_deg:[40,55,65],inertia_kg_m2:[.0003,.002],transfer:[.7,.85]}],
    intake:[[2,5,10],{radius_m:[.03,.05],gap_mm:[.85,.95,1.05].map(x=>x*t.diameter_mm),load_nm:[1]}],
    elevator:[[2,6,12],{radius_m:[.025,.05],carriage_kg:[3,5],travel_m:[t.lift_m ?? 1]}],
    climber:[[5,15,30],{radius_m:[.02,.04],travel_m:[.4]}],
    drive:[[4,6,9],{radius_m:[.04,.05,.075],friction:[.8]}],
    arm:[[10,30,60],{length_m:[.4,.6],arm_kg:[2,4]}],
    turret:[[5,15,30],{inertia_kg_m2:[.1,.2],sweep_deg:[t.travel_deg ?? 180],latency_s:[.06]}]
  }[k];
  return {schema:'guided-project/v1',maxMotors:k==='drive'?4:2,
    limit:(k==='drive'?t.drive_m_s:k==='climber'?t.climb_s:null) ?? criteria[k][3],weight:60,
    profiles:[[6000,3],[5000,4]],axes:{reduction,efficiency:[.8],...geometry}};
}

export function grids(s,p) {
  const keys = Object.keys(exampleProject(s).axes);
  if (!only(p,['schema','limit','weight','profiles','axes','maxMotors','choice','plan','risk','evidence','robustness','shortlist']) ||
      p.schema!=='guided-project/v1' || !valid(p.limit) || !Number.isFinite(p.weight) || p.weight<0 || p.weight>100 ||
      !Number.isInteger(p.maxMotors) || p.maxMotors<1 || p.maxMotors>8 ||
      !only(p.axes,keys) || !Array.isArray(p.profiles) || p.profiles.length<1 || p.profiles.length>4 ||
      !p.profiles.every(pair=>Array.isArray(pair) && pair.length===2 && pair.every(valid)) ||
      new Set(p.profiles.map(String)).size!==p.profiles.length)
    throw Error('Check the search. Use 1–8 motors, 1–4 distinct RPM / torque pairs, a positive limit and 0–100% weight.');
  if ('robustness' in p) validateBounds(s.mechanism,p.robustness);
  let size = p.maxMotors*p.profiles.length;
  for (const k of keys) {
    const v = p.axes[k];
    if (!Array.isArray(v) || !v.length || v.length>256 || new Set(v).size!==v.length ||
        !v.every(x=>(valid(x) || (x===0 && ['gap_mm','latency_s','load_nm'].includes(k))) &&
          (k!=='angle_deg' || x<90) && (!['transfer','efficiency'].includes(k) || x<=1)))
      throw Error('Enter distinct values in range for '+k+'.');
    size *= v.length;
  }
  if (size>256) throw Error(size+' combinations. Trim the lists or motor cap to 256 cases or fewer.');
  for (const k of ['plan','risk','evidence']) if (k in p && !note(p[k])) throw Error('Use 1–360 characters per note.');
  if ('choice' in p && (!only(p.choice,['reason']) || !note(p.choice.reason))) throw Error('Record the prototype rationale.');
  // Case numbers change when the grid is edited. Only complete hardware travels.
  if ('shortlist' in p) {
    const list=p.shortlist, dimensions=[...keys,'free_rpm','stall_nm','motors'];
    if (!Array.isArray(list) || list.length>3 || list.some(m=>
      !only(m,dimensions) || !keys.every(k=>p.axes[k].includes(m[k])) ||
      !Number.isInteger(m.motors) || m.motors<1 || m.motors>p.maxMotors ||
      !p.profiles.some(([rpm,nm])=>rpm===m.free_rpm && nm===m.stall_nm)) ||
      new Set(list.map(m=>dimensions.map(k=>m[k]).join(','))).size!==list.length)
      throw Error('Shortlist up to three distinct cases from this grid by exact hardware.');
  }
  return p.profiles.map(([free_rpm,stall_nm])=>({...p.axes,free_rpm,stall_nm,
    motors:Array.from({length:p.maxMotors},(_,i)=>i+1)}));
}

export function synthesis(s,p,calculate) {
  const samples = grids(s,p).flatMap(model=>calculate({...s,model}).samples);
  const result = rankSamples(s.mechanism,p,samples.map(row=>checked(s,row)));
  for (const row of result.rows) Object.assign(row,samples[row.index]);
  if (p.choice) {
    result.chosen = result.rows.find(r=>r.score!==undefined && only(s.model,Object.keys(r.inputs)) &&
      Object.entries(r.inputs).every(([k,v])=>s.model[k]===v));
    if (!result.chosen) throw Error('Prototype must match a listed eligible model. Clear the choice and review the search.');
  }
  if (p.robustness) stressSearch(s,p,result);
  return result;
}

function checked(s,{outputs:o,inputs,gaps}) {
  const issues = [...gaps];
  if (s.mechanism==='shooter') {
    if (!(o.entry_down_deg>1e-8)) issues.push('Descending entry required.');
    if (s.task.opening_mm && !(o.clearance_mm>0)) issues.push('Verify diameter and opening clearance.');
    if (s.task.cycle_s && !(o.recovery_s<=s.task.cycle_s)) issues.push('Recovery exceeds shot gap.');
  }
  if (s.mechanism==='intake' && s.task.compression_mm!=null && Math.abs(o.compression_delta_mm ?? Infinity)>1e-8)
    issues.push('Gap does not produce requested compression.');
  return {inputs,outputs:o,gaps:issues};
}

// Relative deviations from the nominal inputs. Each bound is a hypothesis.
// One-sided losses include zero. A tolerance also includes both signs.
export function factors(k) {
  const dimension = {arm:'length_m',intake:'gap_mm',turret:'inertia_kg_m2'}[k] ?? 'radius_m';
  const piece = k==='intake' ? 'diameter_mm' : 'mass_kg';
  return {
    voltage:{label:'Supply drop',fields:['free_rpm','stall_nm'],initial:15},
    efficiency:{label:'Efficiency loss',fields:['efficiency'],initial:5},
    ...(k==='turret'?{}:{load:{label:k==='intake'?'Piece diameter':'Piece or carried load',fields:[piece],initial:5,both:true}}),
    tolerance:{label:'Build tolerance',fields:[dimension],initial:2,both:true},
    wear:{label:k==='drive'?'Traction loss':'Wear loss',fields:[k==='drive'?'friction':k==='shooter'?'transfer':'stall_nm'],initial:5},
    control:{label:'Speed command shortfall',fields:['free_rpm'],initial:3}
  };
}

export function exampleBounds(k) {
  return {schema:'robustness/v1',...Object.fromEntries(Object.entries(factors(k)).map(([key,v])=>[key,v.initial]))};
}

function validateBounds(k,b) {
  const keys=Object.keys(factors(k));
  if (!only(b,['schema',...keys]) || b.schema!=='robustness/v1' ||
      !keys.every(key=>Number.isFinite(b[key]) && b[key]>=0 && b[key]<=50) ||
      !keys.some(key=>b[key]>0))
    throw Error('Use robustness/v1 and 0–50% per applicable factor. Vary at least one.');
}

function scenarios(k,b) {
  let cases=[{}];
  for (const [key,{both}] of Object.entries(factors(k))) {
    if (!b[key]) continue;
    const ends=both ? [-b[key],b[key]] : [-b[key]];
    cases=cases.flatMap(c=>[c,...ends.map(v=>({...c,[key]:v}))]);
  }
  return cases;
}

function evaluate(s,p,inputs,change,definitions) {
  const task={...s.task}, model={...inputs};
  for (const [key,percent] of Object.entries(change)) {
    for (const field of definitions[key].fields) {
      const target=key==='load'?task:model;
      target[field]*=1+percent/100;
      if (!inDomain(field,target[field]))
        return {change,status:'unknown',margin:null,value:null,reasons:['Outside model domain: '+field]};
    }
  }
  let result;
  try { result=sample(s.mechanism,task,model); }
  catch { return {change,status:'unknown',margin:null,value:null,reasons:['Nonfinite model output.']}; }
  const {status,margin,value,failed,unknown}=rankSamples(s.mechanism,p,[checked({...s,task},result)]).rows[0];
  return {change,status,margin,value,reasons:[...failed,...unknown],outputs:result.outputs};
}

function stressSearch(s,p,report) {
  const defs=factors(s.mechanism);
  const cases=scenarios(s.mechanism,p.robustness);
  const priority={rejected:3,unknown:2,conditional:1,screened:0};
  const severity=(a,b)=>priority[b.status]-priority[a.status] ||
    (a.margin??-Infinity)-(b.margin??-Infinity);
  for (const row of report.rows) {
    const ranges={}, reasons=new Set();
    const counts={screened:0,conditional:0,rejected:0,unknown:0};
    const trials=cases.map(change=>{
      const {outputs,...trial}=evaluate(s,p,row.inputs,change,defs);
      for (const [key,value] of Object.entries(outputs??{})) {
        const [lo,hi]=ranges[key]??[value,value];
        ranges[key]=[Math.min(lo,value),Math.max(hi,value)];
      }
      counts[trial.status]++;
      for (const reason of trial.reasons) reasons.add(reason);
      return trial;
    });
    const nominal=trials[0];
    const sensitivity=Object.keys(defs).filter(key=>p.robustness[key]).map(key=>{
      const ends=trials.filter(t=>key in t.change && Object.keys(t.change).length===1);
      const delta=ends.map(t=>t.margin===null || nominal.margin===null ? null : Math.abs(t.margin-nominal.margin));
      const impact=delta.includes(null)?null:Math.max(...delta);
      const {status,margin,change}=ends.sort(severity)[0];
      return {key,impact,status,margin,percent:change[key]};
    }).sort((a,b)=>priority[b.status]-priority[a.status] || (b.impact??Infinity)-(a.impact??Infinity));
    const worst=trials.sort(severity)[0];
    const margins=trials.map(t=>t.margin).filter(Number.isFinite);
    const minimum=margins.length?Math.min(...margins):null;
    const status=row.failed.length?'rejected':row.status==='unknown'?'unknown':
      worst.status==='rejected'?'fragile':worst.status==='screened' && row.unknown.length?'conditional':worst.status;
    row.stress={status,counts,ranges,minimum,worst,reasons:[...reasons],sensitivity};
  }
  const alternatives=report.rows.filter(row=>row.stress.status==='screened')
    .sort((a,b)=>b.stress.minimum-a.stress.minimum);
  report.robustness={samplesPerCase:cases.length,screened:alternatives.length,
    nominalLeader:report.eligible?report.rows[0].index:null,largestReserve:alternatives[0]?.index??null,
    factors:defs,advisory:'Endpoint grid only. No probability, continuous guarantee or hardware qualification. Prototype the worst combination and isolate the leading sensitivity.'};
}

// Reconstruct the comparison for one recorded setup, independent of search rank.
export function trialPrediction(scope) {
  const {mechanism,task,model,metric,robustness}=scope;
  const prediction=sample(mechanism,task,model).outputs[metric];
  if (!Number.isFinite(prediction)) throw Error('No prediction for that prototype.');
  if (!('robustness' in scope)) return {prediction,range:null};
  validateBounds(mechanism,robustness);
  const row={inputs:model,failed:[],unknown:[]};
  stressSearch(scope,scope,{rows:[row]});
  return {prediction,range:row.stress.ranges[metric]??null};
}
