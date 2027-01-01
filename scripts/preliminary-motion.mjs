/** Read one preliminary motion, with dimensions taken directly from the blockout where available. */
import {checkEvidence} from './value-evidence.mjs';
import {spawnSync} from 'node:child_process';
import {readFileSync, realpathSync} from 'node:fs';
import {dirname, isAbsolute, relative, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual as equal} from 'node:util';
import {resolveKernelCliPython} from './game-runtime.mjs';

const text = v => typeof v === 'string' && v.trim().length > 0;
const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const dimensions = {
  launch: {rangeM:'m', rangeTolM:'m', speedMS:'m/s', speedTolMS:'m/s', angleDeg:'deg',
    releaseM:'m', heightM:'m', entryDeg:'deg', maxSpeedMS:'m/s'},
  lift: {travelM:'m', travelTolM:'m', timeS:'s', timeTolS:'s'}
};
const suffixes = {mm:'Mm', m:'M', ms:'Ms', s:'S', 'm/s':'MS', deg:'Deg'};
const filters = ['evidence','shape','piece','type'];
const groups = ['near','partial','outside','context'];
const metrics = {'lift-travel':['travelM','travelTolM'], 'extension-time':['timeS','timeTolS'],
  'shot-distance':['rangeM','rangeTolM'], 'launch-speed':['speedMS','speedTolMS'], 'launch-angle':['angleDeg']};
const snake = key => key.replace(/[A-Z]/g, c => '_' + c.toLowerCase());

function dimension(input, key, unit, base) {
  const invalid = () => { throw Error('Check ' + key + ' and its source (' + unit + ')'); };
  let value = input;
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const {file, path, unit:from} = input;
    if (!text(file) || isAbsolute(file) || !file.endsWith('.json') ||
        !Array.isArray(path) || !path.length || !text(path.at(-1)) || !Object.hasOwn(suffixes,from) ||
        !path.at(-1).endsWith(suffixes[from]) || Object.keys(input).length !== 3) invalid();
    const source = realpathSync(resolve(base,file));
    const local = relative(realpathSync(base),source);
    if (isAbsolute(local) || local.startsWith('..')) invalid();
    value = read(source);
    for (const step of path) {
      if (!(text(step) || Number.isSafeInteger(step)) || !value || typeof value !== 'object' ||
          !Object.hasOwn(value,step)) invalid();
      value = value[step];
    }
    if (from !== unit) {
      if (!Number.isFinite(value) || !(from === 'mm' && unit === 'm' || from === 'ms' && unit === 's')) invalid();
      value /= 1000;
    }
  }
  if (unit === 'deg') {
    if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite) ||
        !(-90 < value[0] && value[0] <= value[1] && value[1] < 90)) invalid();
  } else if (!Number.isFinite(value) || value > 1e6 ||
      value < (/Tol|^release|^height/.test(key) ? 0 : 1e-6)) invalid();
  return value;
}

export function requirements(input, base = '.') {
  checkEvidence(input);
  const {motion,basis,before,limit = 3} = input;
  if (!Object.hasOwn(dimensions,motion) || !text(motion) || !text(basis) ||
      !Number.isInteger(before) || before < 1000 || before > 9999 ||
      !Number.isSafeInteger(limit) || limit < 1) throw Error('Supply motion launch or lift, basis, before YYYY and a positive limit.');
  const request = {motion,before,limit};
  for (const [key,value] of Object.entries(input)) {
    if (['motion','basis','before','limit'].includes(key)) continue;
    if (filters.includes(key) && text(value) && !value.startsWith('-') && !value.includes('\0')) request[key] = value;
    else if (Object.hasOwn(dimensions[motion],key)) request[snake(key)] = dimension(value,key,dimensions[motion][key],base);
    else throw Error('Unexpected field or invalid filter ' + key);
  }
  const targets = {}, tolerances = {};
  for (const [metric,[key,tol]] of Object.entries(metrics)) {
    if (tol && Object.hasOwn(input,key) !== Object.hasOwn(input,tol)) throw Error('Supply both ' + key + ' and ' + tol);
    const value = request[snake(key)];
    if (value !== undefined) {
      targets[metric] = tol ? [value,value] : value;
      tolerances[metric] = tol ? request[snake(tol)] : 0;
    }
  }
  if (motion === 'lift' && !request.travel_m) throw Error('Supply travelM and travelTolM');
  if (motion === 'launch' && (!request.range_m || (request.height_m === undefined) !== (request.release_m === undefined) ||
      (request.max_speed_m_s || request.entry_deg) && request.height_m === undefined)) {
    throw Error('Supply rangeM and rangeTolM. Supply both heights for trajectory constraints.');
  }
  return {input,request,targets,tolerances};
}

function link(value) {
  if (!text(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return ['https:','http:'].includes(url.protocol) && !url.username && !url.password;
}

function cited(fact) {
  return fact.part === 'fact' && text(fact.text) && text(fact.basis) && fact.basis !== 'inference' &&
    Array.isArray(fact.sources) && fact.sources.length && fact.sources.every(link);
}

const lengthUnits = {m:1, mm:0.001, cm:0.01, ft:0.3048, in:0.0254};
const factors = {'lift-travel':lengthUnits, 'shot-distance':lengthUnits, 'extension-time':{s:1, ms:0.001},
  'launch-speed':{'m/s':1, 'ft/s':0.3048}, 'launch-angle':{deg:1, degrees:1}};

function measurement(o, metric) {
  const {fact, value_si_or_deg:value} = o;
  const bound = o.metric !== metric || /\b(under|less than|at most|at least|up to|over|more than)\b/i.test(fact.text);
  return cited(fact) && Number.isFinite(fact.value) && Number.isFinite(value) &&
    fact.value * factors[metric][fact.unit] === value && o.endpoint_or_bound === bound &&
    [metric,metric+'-min',metric+'-max'].includes(o.metric);
}

function validModel(model, request) {
  if (request.motion === 'lift' && !request.time_s) return equal(model,{}) || (text(model.assumptions) && Object.keys(model).length === 1);
  if (!text(model.assumptions)) return false;
  if (request.motion === 'lift') return model.mean_speed_m_s === request.travel_m / request.time_s;
  if (request.release_m === undefined) return model.samples === undefined && model.status === undefined;
  return Array.isArray(model.samples) &&
    model.status === (model.samples.length ? 'ideal solutions' : 'no ideal solution within constraints') &&
    model.samples.every(sample => sample.flight_s > 0 && sample.speed_m_s > 0 &&
      ['flight_s','speed_m_s','angle_deg','entry_down_deg','max_height_to_target_m'].every(k => Number.isFinite(sample[k])));
}

function validateRow(row, group, {request,targets,tolerances}) {
  const {id,page,type,pieces,reported,comparison,evidence,grade_facts} = row;
  if (!text(id) || !/^\d{4}-.+\/.+/.test(id) || Number(id.slice(0,4)) !== row.season || row.season >= request.before ||
      !link(page) || !text(type) || !Array.isArray(pieces) ||
      !Array.isArray(row.type_ids) || request.type && !row.type_ids.includes(request.type) ||
      (request.shape || request.piece) && !pieces.some(p => (!request.piece || p.id === request.piece) &&
        (!request.shape || [p.shape,p.physical?.shape].includes(request.shape))) ||
      !['A','B','C'].includes(evidence.grade) || !Array.isArray(grade_facts) || !grade_facts.length ||
      !grade_facts.every(cited) || !equal(Object.keys(comparison).sort(), Object.keys(targets).sort())) return false;
  for (const [metric,observations] of Object.entries(reported)) {
    if (!Object.hasOwn(metrics,metric) || !Array.isArray(observations) ||
        !observations.every(o => measurement(o,metric) && (!request.evidence || o.evidence === request.evidence))) return false;
  }
  const statuses = [];
  for (const [metric,[low,high]] of Object.entries(targets)) {
    const obs = reported[metric] ?? [];
    if (request.evidence && !obs.length) return false;
    const c = comparison[metric];
    let status = 'unknown';
    if (c.interval) {
      const [a,b] = ['-min','-max'].map(end => obs.find(o => o.metric === metric+end));
      if (obs.length !== 2 || !equal(c.interval,[a.value_si_or_deg,b.value_si_or_deg]) || !equal(a.fact.sources,b.fact.sources) ||
          c.interval[0] > c.interval[1] || c.interval[1] < low || c.interval[0] > high || c.gap_si_or_deg !== 0) return false;
      status = 'interval overlap';
    } else if (obs.length) {
      const {nearest} = c;
      if (!obs.some(o => equal(o,nearest))) return false;
      const gap = Math.max(0,low-nearest.value_si_or_deg,nearest.value_si_or_deg-high);
      if (gap !== c.gap_si_or_deg) return false;
      const roundoff = 2 * Number.EPSILON * Math.max(Math.abs(low), Math.abs(high),
        Math.abs(nearest.value_si_or_deg), tolerances[metric]);
      const near = gap <= tolerances[metric] + roundoff;
      status = nearest.endpoint_or_bound ? near ? 'endpoint near' : 'bound only' : near ? 'near' : 'outside';
    }
    if (status !== c.status || status === 'unknown' && !equal(c,{status:'unknown'})) return false;
    statuses.push(status);
  }
  return group === (statuses.includes('outside') ? 'outside' : statuses.every(s => s === 'near') ? 'near' :
    statuses.some(s => ['near','endpoint near','interval overlap'].includes(s)) ? 'partial' : 'context');
}

export function lookup(plan, provider = process.env.FRC_EXAMPLE_PROVIDER, run = spawnSync) {
  const {request,targets,tolerances} = plan;
  checkEvidence(request);
  const {motion,...options} = request;
  const prototype = motion === 'lift'
    ? 'Repeat loaded strokes. Measure travel, extension time, peak current and holding under load.'
    : 'Film repeated shots with the intended piece at both range limits. Measure release height, angle, speed, entry and recovery. Count misses.';
  const result = {...plan,prototype,decision:'Student review required. Historical similarity cannot establish feasibility or approve a design.'};
  const gap = reason => ({...result,status:'gap',reason,precedents:{}});
  if (!provider || !isAbsolute(provider)) return gap('Set FRC_EXAMPLE_PROVIDER to an absolute path to a trusted Python script.');
  const args = Object.entries(options).flatMap(([key,value]) => ['--'+key.replaceAll('_','-'), ...[value].flat().map(String)]);
  const pythonExe = run === spawnSync ? resolveKernelCliPython() : 'python';
  const child = run(pythonExe,['-B','-X','utf8',provider,'motion',motion,...args,'--json'],
    {encoding:'utf8',timeout:45000,windowsHide:true,maxBuffer:4*1024*1024});
  if (child.error || child.status !== 0) return gap('Motion provider unavailable. Check Python and provider support.');
  try {
    const report = JSON.parse(child.stdout);
    const {model,precedents} = report;
    if (!Object.entries(request).every(([k,v]) => equal(report.request[k],v)) ||
        !equal(targets,report.targets) || !equal(tolerances,report.tolerances) ||
        !validModel(model,request) || !equal(Object.keys(precedents).sort(), [...groups].sort()) ||
        !groups.every(g => Array.isArray(precedents[g]) && precedents[g].length <= request.limit &&
          precedents[g].every(row => validateRow(row,g,plan)))) throw Error();
    const found = groups.some(g => precedents[g].length);
    return {...result,model,precedents,status:found ? 'review' : 'gap',...(!found && {reason:'No cited examples returned.'})};
  } catch {
    return gap('Invalid response. Check citations, comparison values and historical scope.');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const usage = 'Usage: node scripts/preliminary-motion.mjs request.json (see docs/preliminary-motion.md)';
  try {
    if (process.argv.length !== 3) throw Error(usage);
    const file = process.argv[2];
    if (file === '--help') console.log(usage);
    else console.log(JSON.stringify(lookup(requirements(read(file),dirname(file))),null,2));
  } catch (error) { console.error(error.message); process.exitCode = 2; }
}
