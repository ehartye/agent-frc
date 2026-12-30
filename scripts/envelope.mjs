import {sample,valid} from "./scalar.mjs";
export const COMMON = "free_rpm stall_nm motors reduction efficiency";
export const FIELDS = {
  "shooter": "radius_m angle_deg transfer inertia_kg_m2",
  "intake": "radius_m gap_mm load_nm",
  "elevator": "radius_m carriage_kg travel_m",
  "climber": "radius_m travel_m",
  "arm": "length_m arm_kg",
  "drive": "radius_m friction",
  "turret": "inertia_kg_m2 sweep_deg latency_s"
};
export const NEEDS = {
  "shooter": "distance_m rise_m mass_kg",
  "intake": "diameter_mm approach_m_s",
  "elevator": "mass_kg",
  "climber": "mass_kg",
  "arm": "mass_kg",
  "drive": "mass_kg",
  "turret": ""
};
const NOTES = {
  "shooter": "Point projectile in vacuum. Speed transfer uses wheel rim speed. Ideal energy exchange excludes spin and feed losses.",
  "intake": "Constant resisting torque. Geometric interference and speed ratio cannot establish grip or jam resistance.",
  "elevator": "Fixed effective radius and vertical load. Time from rest excludes braking, friction and stage inertia.",
  "climber": "Direct vertical hoist. Static torque is a requirement only. Verify brake, hook, rigging and structure independently.",
  "arm": "Horizontal uniform link with tip load. Speed is equilibrium at this pose. No counterbalance.",
  "drive": "All weight on driven wheels on level ground. No weight transfer or rolling resistance.",
  "turret": "Symmetric half-stall torque profile capped at half free speed. No backlash, tracking error or settling."
};
export function calculate({mechanism:kind,task,model}) {
  if (model === undefined) return null;
  if (!Object.hasOwn(FIELDS,kind)) throw Error('Choose a known mechanism.');
  for (const k of NEEDS[kind].split(' ').filter(Boolean))
    if (!valid(k,task[k])) throw Error('Check task value for '+k);
  const fields = (COMMON+' '+FIELDS[kind]).split(' ');
  if (!model || fields.length !== Object.keys(model).length) throw Error('Supply a complete model.');
  let rows = [{}];
  for (const k of fields) {
    const axis = Array.isArray(model[k]) ? model[k] : [model[k]];
    if (!axis.length || axis.length*rows.length > 256) throw Error('Use 1 to 256 combinations.');
    if (!axis.every(v=>valid(k,v)) || new Set(axis).size !== axis.length) throw Error('Check values for '+k);
    rows = rows.flatMap(row=>axis.map(v=>({...row,[k]:v})));
  }
  const samples = rows.map(row=>sample(kind,task,row)), ranges = {};
  for (const {outputs} of samples) for (const [k,v] of Object.entries(outputs)) {
    const [lo,hi] = ranges[k] ?? [v,v];
    ranges[k] = [Math.min(lo,v),Math.max(hi,v)];
  }
  return {samples,ranges,limitations:[
    'Calculated candidate only. Linear torque-speed curve at assumed supply, constant efficiency. No current limit, battery sag or thermal model. Stall is instantaneous.',
    NOTES[kind]]};
}
