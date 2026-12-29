/** Optional, read-only task comparison and candidate physics for two design stages. */
import {spawnSync} from 'node:child_process';
import {readFileSync, statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';

const schema = 'design-fit/v1';
const mechanisms = ['intake','shooter','arm','drive','elevator','climber','turret'];
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const populated = v => object(v) && Object.keys(v).length > 0;
const text = v => typeof v === 'string' && v.trim().length > 0;
const strings = v => Array.isArray(v) && v.every(text);
const finite = v => typeof v === 'number' ? Number.isFinite(v) :
  v === null || typeof v !== 'object' || Object.values(v).every(finite);

function checkPlan({candidate,request}) {
  if (!text(candidate) || !object(request) || request.schema !== schema ||
      !mechanisms.includes(request.mechanism)) throw Error('Supply candidate and a design-fit/v1 mechanism request.');
  const {task,before,limit,grades,tolerances,model} = request;
  if (!Number.isInteger(before) || before < 1000 || before > 9999 ||
      !Number.isInteger(limit) || limit < 1 || limit > 20 ||
      !strings(grades) || !grades.length || !grades.every(g => /^[A-E]$/.test(g))) {
    throw Error('Set before to the active year, limit to 1–20 and grades to a nonempty selection of A–E.');
  }
  if (Object.keys(request).some(k => !['schema','mechanism','task','grades','limit','before','tolerances','model'].includes(k))) {
    throw Error('Unexpected request key.');
  }
  if (!populated(task) || !Object.values(task).every(v => text(v) || Number.isFinite(v)) ||
      (tolerances !== undefined && (!object(tolerances) || !Object.entries(tolerances).every(([k,v]) =>
        Number.isFinite(task[k]) && Number.isFinite(v) && v > 0)))) throw Error('Supply a task and positive absolute tolerances for numeric targets.');
  if (model !== undefined && (!populated(model) ||
      Object.values(model).reduce((n,v) => n * [v].flat().length,1) > 256 ||
      !Object.values(model).every(v =>
    Number.isFinite(v) || (Array.isArray(v) && v.length && new Set(v).size === v.length && v.every(Number.isFinite))))) {
    throw Error('Model inputs must be finite numbers or nonempty numeric sweeps with distinct values (up to 256 cases).');
  }
}

function citation(link) {
  if (!text(link) || !URL.canParse(link)) return false;
  const url = new URL(link);
  return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
}

function validEnvelope(envelope, model) {
  if (!model) return envelope === null;
  if (!object(envelope) || !object(envelope.ranges) || !strings(envelope.limitations) ||
      !envelope.limitations.length || !Array.isArray(envelope.samples)) return false;
  const axes = Object.entries(model);
  const size = axes.reduce((n,[,value]) => n * [value].flat().length,1);
  if (size > 256 || size !== envelope.samples.length) return false;
  const ranges = Object.create(null);
  const combinations = new Set();
  for (const {inputs,outputs,gaps} of envelope.samples) {
    if (!populated(inputs) || Object.keys(inputs).length !== axes.length ||
        !axes.every(([k,v]) => [v].flat().includes(inputs[k])) ||
        !object(outputs) || !strings(gaps) || !(populated(outputs) || gaps.length)) return false;
    combinations.add(JSON.stringify(axes.map(([k]) => inputs[k])));
    for (const [key,value] of Object.entries(outputs)) {
      if (!Number.isFinite(value)) return false;
      const [lo,hi] = ranges[key] ?? [value,value];
      ranges[key] = [Math.min(lo,value),Math.max(hi,value)];
    }
  }
  return combinations.size === size && isDeepStrictEqual({...ranges},envelope.ranges);
}

function validEvidence(value) {
  if (value === null || typeof value !== 'object') return true;
  return Object.entries(value).every(([k,v]) => k === 'sources'
    ? strings(v) && v.length && v.every(citation) : validEvidence(v));
}

function validActual({target,actual,interval_only}) {
  if (text(target)) return text(actual) || (strings(actual) && actual.length > 0);
  return Number.isFinite(actual) || (interval_only === true && Array.isArray(actual) &&
    actual.length === 2 && actual.every(Number.isFinite) && actual[0] <= actual[1]);
}

function consistentComparison(row, task) {
  if (!populated(row.comparisons) || !strings(row.missing)) return false;
  const missing = Object.keys(task).filter(k => !Object.hasOwn(row.comparisons,k));
  return isDeepStrictEqual(missing.sort(),[...row.missing].sort()) &&
    Object.entries(row.comparisons).every(([k,v]) => Object.hasOwn(task,k) &&
      v.target === task[k] && validActual(v) &&
      Number.isFinite(v.score) && v.score >= 0 && v.score <= 1);
}

function validResponse(result, request) {
  const {mechanism,envelope,matches,gaps,tests} = result;
  return result.schema === schema && mechanism === request.mechanism &&
    isDeepStrictEqual(result.request,request) && finite(result) &&
    strings(gaps) && strings(tests) && tests.length &&
    validEnvelope(envelope,request.model) &&
    Array.isArray(matches) && matches.length <= request.limit && matches.every(row =>
      Number.isInteger(row.season) && row.season >= 1000 && row.season < request.before &&
      text(row.id) && row.id.startsWith(row.season+'-') && request.grades.includes(row.grade) &&
      Number.isFinite(row.score) && row.score >= 0 && row.score <= 1 &&
      strings(row.sources) && row.sources.length && row.sources.every(citation) &&
      consistentComparison(row,request.task) && validEvidence(row));
}

export function review(stage, plan, refinement, provider = process.env.FRC_EXAMPLE_PROVIDER, run = spawnSync) {
  if (!object(plan) || (stage === 'conceptual' && Object.keys(plan).some(k => !['candidate','request'].includes(k)))) {
    throw Error('Expected a candidate and request in the plan.');
  }
  const {candidate} = plan;
  let request = {limit:3,grades:['A','B','C'],...plan.request};
  checkPlan({candidate,request});
  if (stage === 'preliminary') {
    if (plan.stage !== 'conceptual' || !['review','gap'].includes(plan.status) || refinement?.candidate !== candidate ||
        !populated(refinement.model) || Object.keys(refinement).some(k => !['candidate','model'].includes(k))) {
      throw Error('Supply a conceptual report and matching candidate with a replacement model.');
    }
    request = {...request,model:refinement.model};
    checkPlan({candidate,request});
  } else if (stage !== 'conceptual' || refinement !== undefined || plan.stage) {
    throw Error('Start with conceptual and a fresh plan.');
  }
  const base = {stage,candidate,request,
    cautions:[
      'Similarity measures proximity to nominal values. A higher rate can exceed a minimum even with low similarity.',
      'Missing properties and weak grades are leads only. Verify original sources and current rules.',
      'Calculated samples exclude real losses and limits. Check speed, load and recovery in matched trials.',
      ...(request.mechanism === 'shooter' ? ['Reaching a point does not prove entry. Check approach angle and opening clearance.'] : [])
    ],
    action:stage === 'conceptual'
    ? 'Compare alternatives and record unknowns before student selection.'
    : 'Verify the limiting case in a loaded trial against mission thresholds before committing geometry.'};
  const gap = reason => ({...base,status:'gap',reason,result:null});
  if (!provider || !isAbsolute(provider)) return gap('Set FRC_EXAMPLE_PROVIDER to a trusted absolute script path or continue from first principles.');
  const child = run('python',['-B','-X','utf8',provider,'fit','--json'],
    {input:JSON.stringify(request),encoding:'utf8',timeout:45000,windowsHide:true,maxBuffer:4*1024*1024});
  if (child.error || child.status !== 0) return gap('Provider unavailable or request rejected. Check Python, fit support and input units.');
  try {
    const result = JSON.parse(child.stdout);
    if (!validResponse(result,request)) throw Error();
    const coverage = result.matches.map(row => ({
      id:row.id, compared:Object.keys(row.comparisons).length, requested:Object.keys(request.task).length,
      evidence:row.missing.length || ['D','E'].includes(row.grade) ? 'lead' : 'inspect sources'
    }));
    return {...base,status:'review',coverage,result,
      ...(!result.matches.length && {historyGap:'No cited task comparisons. Test independently.'})};
  } catch {
    return gap('Invalid provider response. Check request identity, envelope, scope and citations.');
  }
}

function read(file) {
  if (statSync(file).size > 5*1024*1024) throw Error('File exceeds 5 MiB.');
  return JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const usage = 'Usage: node scripts/design-fit.mjs conceptual PLAN.json | preliminary CONCEPT_REPORT.json REFINEMENT.json';
  try {
    const [stage,file,extra,...rest] = process.argv.slice(2);
    if (stage === '--help') console.log(usage);
    else {
      if (!file || rest.length || Boolean(extra) !== (stage === 'preliminary')) throw Error(usage);
      console.log(JSON.stringify(review(stage,read(file),extra ? read(extra) : undefined),null,2));
    }
  } catch (error) { console.error(error.message); process.exitCode = 2; }
}
