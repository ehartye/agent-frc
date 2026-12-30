// guided-project/v1. Only the task, search space and student notes travel.
// Use complete motor pairs and regenerate each profile with the local fit engine.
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
  if (!only(p,['schema','limit','weight','profiles','axes','maxMotors','choice','plan','risk','evidence']) ||
      p.schema!=='guided-project/v1' || !valid(p.limit) || !Number.isFinite(p.weight) || p.weight<0 || p.weight>100 ||
      !Number.isInteger(p.maxMotors) || p.maxMotors<1 || p.maxMotors>8 ||
      !only(p.axes,keys) || !Array.isArray(p.profiles) || p.profiles.length<1 || p.profiles.length>4 ||
      !p.profiles.every(pair=>Array.isArray(pair) && pair.length===2 && pair.every(valid)) ||
      new Set(p.profiles.map(String)).size!==p.profiles.length)
    throw Error('Check the search. Use 1–8 motors, 1–4 distinct RPM / torque pairs, a positive limit and 0–100% weight.');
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
  return p.profiles.map(([free_rpm,stall_nm])=>({...p.axes,free_rpm,stall_nm,
    motors:Array.from({length:p.maxMotors},(_,i)=>i+1)}));
}

export function synthesis(s,p,calculate) {
  const samples = grids(s,p).flatMap(model=>calculate({...s,model}).samples);
  const checked = samples.map(({outputs:o,inputs,gaps})=>{
    const issues = [...gaps];
    if (s.mechanism==='shooter') {
      if (!(o.entry_down_deg>1e-8)) issues.push('Descending entry required.');
      if (s.task.opening_mm && !(o.clearance_mm>0)) issues.push('Verify diameter and opening clearance.');
      if (s.task.cycle_s && !(o.recovery_s<=s.task.cycle_s)) issues.push('Recovery exceeds shot gap.');
    }
    if (s.mechanism==='intake' && s.task.compression_mm!=null && Math.abs(o.compression_delta_mm ?? Infinity)>1e-8)
      issues.push('Gap does not produce requested compression.');
    return {inputs,outputs:o,gaps:issues};
  });
  const result = rankSamples(s.mechanism,p,checked);
  for (const row of result.rows) Object.assign(row,samples[row.index]);
  if (p.choice) {
    result.chosen = result.rows.find(r=>r.score!==undefined && only(s.model,Object.keys(r.inputs)) &&
      Object.entries(r.inputs).every(([k,v])=>s.model[k]===v));
    if (!result.chosen) throw Error('Prototype must match a listed eligible model. Clear the choice and review the search.');
  }
  return result;
}
