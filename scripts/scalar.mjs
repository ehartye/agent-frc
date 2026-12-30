const G = 9.80665;

export const rad = Math.PI/180;

function liftTime(distance, speed, acceleration) {
  const tau = speed / acceleration;
  let lo = 0, hi = distance/speed + tau;
  for (let i=0; i<90; i++) {
    const t = (lo+hi)/2;
    if (speed*(t + tau*Math.expm1(-t/tau)) < distance) lo = t;
    else hi = t;
  }
  return hi;
}

export function sample(kind, t, p) {
  const w = p.free_rpm*Math.PI/30/p.reduction;
  const torque = p.motors*p.stall_nm*p.reduction*p.efficiency;
  const o = {free_rad_s:w, stall_nm:torque, peak_power_w:torque*w/4};
  const gaps = [], m = t.mass_kg, r = p.radius_m;
  if (kind === 'shooter') {
    const d = t.distance_m, h = t.rise_m, slope = Math.tan(p.angle_deg*rad);
    if (slope <= h/d || d*slope <= h) gaps.push('Target is on or above the launch ray.');
    else {
      const time = Math.sqrt(2*(d*slope-h)/G), vx = d/time;
      const peak = Math.min(time, slope*vx/G), v = Math.hypot(vx,slope*vx);
      const required = v/r/p.transfer, energy = m*v**2/2, I = p.inertia_kg_m2;
      const stored = I*required**2/2;
      Object.assign(o, {angle_deg:Math.atan(slope)/rad, speed_m_s:v, flight_s:time,
        entry_down_deg:Math.atan(slope-2*h/d)/rad, max_height_to_target_m:slope*vx*peak-G*peak**2/2,
        required_rad_s:required, projectile_j:energy, stored_j:stored, speed_margin_m_s:w*r*p.transfer-v});
      if (o.entry_down_deg <= 1e-8) gaps.push('Arrival at or before apex. A top opening needs descending entry.');
      if (t.opening_mm && t.diameter_mm) {
        o.clearance_mm = t.opening_mm-t.diameter_mm;
        if (o.clearance_mm <= 0) gaps.push('No nominal diameter clearance.');
      }
      if (required >= w) gaps.push('Required speed meets or exceeds free speed.');
      if (stored <= energy) gaps.push('Flywheel energy is insufficient for a positive residual speed.');
      if (required < w && stored > energy) {
        o.after_rad_s = Math.sqrt(2*(stored-energy)/I);
        const drop = 2*energy/I/(required+o.after_rad_s);
        o.recovery_s = I*w/torque*Math.log1p(drop/(w-required));
        if (t.throughput_per_s) {
          o.recovery_margin_s = 1/t.throughput_per_s-o.recovery_s;
          if (o.recovery_margin_s < 0) gaps.push('Recovery exceeds feed interval.');
        }
      }
    }
  } else if (kind === 'intake') {
    o.interference_mm = t.diameter_mm-p.gap_mm;
    o.compression_mm = Math.max(0,o.interference_mm);
    o.surface_m_s = r*w*Math.max(0,1-p.load_nm/torque);
    o.approach_ratio = o.surface_m_s/t.approach_m_s;
    if (o.interference_mm <= 0) gaps.push('No positive compression.');
    if (o.surface_m_s <= t.approach_m_s) gaps.push('No surface speed margin over approach.');
    if ('compression_mm' in t) o.compression_delta_mm = o.compression_mm-t.compression_mm;
  } else if (kind === 'elevator' || kind === 'climber') {
    const carriage = p.carriage_kg ?? 0, load = m+carriage, force = torque/r;
    Object.assign(o,{stall_force_n:force, hold_nm:load*G*r, hold_margin_nm:torque-load*G*r,
      stall_payload_kg:force/G-carriage, initial_accel_m_s2:force/load-G});
    if (kind === 'elevator' && p.travel_m < t.lift_m)
      gaps.push('Modeled stroke is shorter than requested lift. Time covers modeled travel only.');
    if (force <= load*G) gaps.push('Cannot lift this load.');
    else {
      o.loaded_m_s = w*r*(1-load*G/force);
      o.lift_s = liftTime(p.travel_m,o.loaded_m_s,o.initial_accel_m_s2);
      if (kind === 'climber' && o.lift_s > t.climb_s)
        gaps.push('Lift alone exceeds the requested climb time.');
    }
  } else if (kind === 'arm') {
    o.hold_nm = G*p.length_m*(m+p.arm_kg/2);
    o.hold_margin_nm = torque-o.hold_nm;
    o.stall_payload_kg = torque/G/p.length_m-p.arm_kg/2;
    o.loaded_deg_s = w/rad*Math.max(0,1-o.hold_nm/torque);
    if (torque <= o.hold_nm) gaps.push('Insufficient horizontal lifting torque.');
    if ('travel_deg' in t) gaps.push('Single-pose calculation cannot verify the requested arm travel.');
  } else if (kind === 'drive') {
    o.traction_n = m*G*p.friction;
    o.stall_force_n = torque/r;
    o.push_n = Math.min(o.traction_n,o.stall_force_n);
    o.initial_accel_m_s2 = o.push_n/m;
    o.free_m_s = w*r;
    if (t.drive_m_s >= o.free_m_s) gaps.push('Requested drive speed meets or exceeds the unloaded ceiling.');
  } else {
    const alpha = torque/(2*p.inertia_kg_m2), travel = p.sweep_deg*rad;
    const peak = Math.min(w/2,Math.sqrt(alpha*travel));
    o.peak_deg_s = peak/rad;
    o.slew_s = travel/peak+peak/alpha;
    o.acquisition_s = o.slew_s+p.latency_s;
    if (p.sweep_deg < t.travel_deg) gaps.push('Modeled sweep is shorter than requested travel. Time covers modeled sweep only.');
  }
  if (!Object.values(o).every(Number.isFinite)) throw Error('Use less extreme model values.');
  return {inputs:p,outputs:o,gaps};
}

export function valid(k,v) {
  const min = k === 'rise_m' ? -1e9 : ['gap_mm','compression_mm','load_nm','latency_s'].includes(k) ? 0 : 1e-9;
  return Number.isFinite(v) && v >= min && v <= 1e9 && (k !== 'motors' || Number.isInteger(v))
    && (k !== 'angle_deg' || v < 90) && (!['efficiency','transfer'].includes(k) || v <= 1);
}
