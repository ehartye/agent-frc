// trade-study/v1. The browser and the optional design adapter run this policy
// on their own fit samples. No ranking, feasibility flag or score crosses trust boundaries.
export const criteria = {
  shooter: ['recovery_s','Recovery (s)',-1,.33],
  intake: ['approach_ratio','Surface / approach',1,1.5],
  arm: ['loaded_deg_s','Horizontal speed (°/s)',1,30],
  elevator: ['lift_s','Lift time (s)',-1,1],
  climber: ['lift_s','Lift time (s)',-1,2],
  drive: ['free_m_s','Unloaded speed (m/s)',1,4],
  turret: ['acquisition_s','Acquisition time (s)',-1,1]
};

const only = (o,keys) => o && typeof o === 'object' && !Array.isArray(o) &&
  Object.keys(o).every(k => keys.includes(k));
const values = v => Array.isArray(v) ? v : [v];

export function validateTrade(model, trade) {
  if (!model || !only(trade,['schema','limit','weight','choice']) || trade.schema !== 'trade-study/v1' ||
      !(Number.isFinite(trade.limit) && trade.limit > 0 && trade.limit <= 1e9) ||
      !(Number.isFinite(trade.weight) && trade.weight >= 0 && trade.weight <= 100))
    throw Error('Set a positive performance limit and a performance weight from 0 to 100.');
  const motors = values(model.motors), ratios = values(model.reduction);
  const size = motors.length * ratios.length;
  if (size < 2 || size > 64 || Object.keys(model).some(k =>
      !['motors','reduction'].includes(k) && Array.isArray(model[k])))
    throw Error('Compare 2–64 motor count × reduction combinations at fixed geometry and load.');
  if ('choice' in trade) {
    const c = trade.choice;
    if (!only(c,['motors','reduction','reason']) || !motors.includes(c.motors) || !ratios.includes(c.reduction) ||
        typeof c.reason !== 'string' || !c.reason.trim() || c.reason.length > 240 || /[\x00-\x1f\x7f]/.test(c.reason))
      throw Error('Choose a listed configuration and give a reason in 1–240 characters.');
  }
}

export function compareTrade({mechanism,model}, trade, samples) {
  validateTrade(model,trade);
  const result = rankSamples(mechanism,trade,samples);
  const chosen = trade.choice && result.rows.find(r=>r.score!==undefined && r.motors===trade.choice.motors && r.reduction===trade.choice.reduction);
  if (trade.choice && !chosen) throw Error('Selected configuration failed the screen. Reconsider the trade.');
  return {...result,chosen};
}

export function rankSamples(mechanism,trade,samples) {
  const [metric,label,direction] = criteria[mechanism];
  const rows = samples.map(({inputs,outputs,gaps},index) => {
    const {motors,reduction} = inputs;
    const value = outputs[metric] ?? null;
    const margin = value === null ? null : direction*(value-trade.limit);
    // An arm can clear the horizontal screen while range remains unverified.
    const unknown = gaps.filter(g => mechanism === 'arm' && g.startsWith('Single-pose calculation'));
    const failed = gaps.filter(g => !unknown.includes(g));
    if (value === null) unknown.push(label+' unavailable.');
    else if (margin < 0) failed.push(label+' outside limit.');
    return {index,motors,reduction,value,margin,unknown,failed,
      status:failed.length ? 'rejected' : value === null ? 'unknown' : unknown.length ? 'conditional' : 'screened'};
  });
  const pool = rows.filter(r => ['conditional','screened'].includes(r.status));
  if (pool.length) {
    const margins = pool.map(r=>r.margin), counts = pool.map(r=>r.motors);
    const low = Math.min(...margins), high = Math.max(...margins);
    const min = Math.min(...counts), max = Math.max(...counts);
    for (const r of pool) {
      r.frontier = !pool.some(p => p.margin >= r.margin && p.motors <= r.motors &&
        (p.margin > r.margin || p.motors < r.motors));
      r.performance = high === low ? 1 : (r.margin-low)/(high-low);
      r.economy = min === max ? 1 : (max-r.motors)/(max-min);
      r.score = trade.weight*r.performance + (100-trade.weight)*r.economy;
    }
  }
  rows.sort((a,b)=>(b.score ?? -1)-(a.score ?? -1) || Number(!!b.frontier)-Number(!!a.frontier) || a.index-b.index);
  return {metric,label,direction,rows,eligible:pool.length};
}
