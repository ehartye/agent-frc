import {criteria} from './trade.mjs';
import {trialPrediction} from './project.mjs';

export const units={recovery_s:'s',approach_ratio:'ratio',loaded_deg_s:'deg/s',
  lift_s:'s',free_m_s:'m/s',acquisition_s:'s'};

export function scopeFor({mechanism,task,model},{limit,robustness}) {
  const [metric]=criteria[mechanism];
  return {mechanism,task,model,metric,unit:units[metric],limit,...(robustness && {robustness})};
}

const fields=(o,keys)=>o && typeof o==='object' && !Array.isArray(o) &&
  Object.keys(o).every(k=>keys.includes(k));
const note=v=>typeof v==='string' && v.trim() && v.length<=160 && !/[\x00-\x1f\x7f]/.test(v);
const positive=v=>Number.isFinite(v) && v>0 && v<=1e9;
const mean=list=>list.reduce((a,b)=>a+b,0)/list.length;

// A notebook stores observations only. Rerun the original scalar model even
// for an old setup. Never insert a fitted correction into the hardware search.
export function analyze(book,validate) {
  if (!fields(book,['schema','series']) || book.schema!=='prototype/v1' ||
      !Array.isArray(book.series) || !book.series.length || book.series.length>24)
    throw Error('Use prototype/v1 with 1–24 test series.');
  const ids=new Set();
  return book.series.map(({scope,conditions,runs},i)=>{
    if (!fields(book.series[i],['scope','conditions','runs']) || !note(conditions) ||
        !Array.isArray(runs) || !runs.length || runs.length>64 ||
        !fields(scope,['mechanism','task','model','metric','unit','limit','robustness']) ||
        !positive(scope.limit) || !scope.model || !Object.values(scope.model).every(Number.isFinite))
      throw Error('Supply test conditions, a scalar design and 1–64 trials per series.');
    const {mechanism,task,model,metric,unit,limit}=scope;
    validate({mechanism,task,model});
    if (criteria[mechanism][0]!==metric || unit!==units[metric])
      throw Error('Match the measurement and units to the design criterion.');
    const {prediction,range}=trialPrediction(scope);
    const fit=[],holdout=[];
    const measurements=runs.map(run=>{
      if (!fields(run,['id','source','instrument','channel','rawUnit','factor','raw','samples','method','role']) ||
          ![run.id,run.source,run.channel,run.rawUnit].every(note) || ids.has(run.id.trim()) ||
          !['manual','encoder','motor','video','sensor'].includes(run.instrument) ||
          !['single','mean','min','max','delta'].includes(run.method) ||
          !Number.isSafeInteger(run.samples) || run.samples<1 || run.samples>500000 ||
          (run.method==='single')!==(run.samples===1) ||
          !['fit','holdout'].includes(run.role) || !positive(run.factor) ||
          !Number.isFinite(run.raw) || run.raw<0 || run.raw>1e9 || run.raw*run.factor>1e9 ||
          (run.rawUnit===unit && run.factor!==1))
        throw Error('Use unique run IDs, source, channel, units and valid measurements. Same units require factor 1.');
      ids.add(run.id.trim());
      const actual=run.raw*run.factor, error=actual-prediction;
      if (run.role==='fit' && holdout.length) throw Error('Freeze the fit before checking independent runs. Start a new series to refit.');
      (run.role==='fit'?fit:holdout).push(error);
      return {id:run.id,actual,error,meets:criteria[mechanism][2]*(actual-limit)>=0,
        outside:range ? actual<range[0] || actual>range[1] : null};
    });
    const values=measurements.map(r=>r.actual), average=mean(values);
    const offset=fit.length>=2?mean(fit):null;
    const mae=errors=>mean(errors.map(Math.abs));
    return {prediction,range,measurements,average,bias:average-prediction,
      mae:mae(measurements.map(r=>r.error)),
      spread:values.length>1?Math.sqrt(values.reduce((a,x)=>a+(x-average)**2,0)/(values.length-1)):null,
      misses:measurements.filter(r=>!r.meets).length,
      outside:range?measurements.filter(r=>r.outside).length:null,
      calibration:{offset,estimate:offset===null?null:prediction+offset,
        fit:fit.length,holdout:holdout.length,
        originalMAE:holdout.length?mae(holdout):null,
        correctedMAE:offset!==null && holdout.length?mae(holdout.map(e=>e-offset)):null}};
  });
}
