import {compatibility} from './compatibility.mjs';
import {checkEvidence,kinds} from './value-evidence.mjs';
import {inspect,appendRecord,markdown} from "./engineering.mjs";
import {integrate,proposal} from './robot.mjs';
import {searchArchetypes} from './archetype-search.mjs';
import {analyze} from './trials.mjs';
/** Optional, read-only task comparison and candidate physics for two design stages. */
import {createHash} from 'node:crypto';
import {calculate} from './envelope.mjs';
import {spawnSync} from 'node:child_process';
import {readFileSync, statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';

import {grids,synthesis,exampleProject,exampleBounds} from './project.mjs';
import {validateTrade,compareTrade} from './trade.mjs';
import {resolveKernelCliPython} from './game-runtime.mjs';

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
  checkEvidence(request);
  const metrics = request.evidence_metrics;
  if ('evidence_metrics' in request && (!request.evidence || !strings(metrics) || !metrics.length ||
      new Set(metrics).size !== metrics.length || !metrics.every(metricId)))
    throw Error('Supply evidence and unique metric names without endpoint suffixes.');
  if (Object.keys(request).some(k => !['schema','mechanism','task','grades','evidence','evidence_metrics','limit','before','tolerances','model'].includes(k))) {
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

const metricId = id => short(id) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) && !/-(min|max)$/.test(id);
const taskMetrics = {
  shooter:{distance_m:'shot-distance',throughput_per_s:'shot-rate',cycle_s:'playback-shot-gap'},
  drive:{drive_m_s:'drive-speed'},climber:{climb_s:'climb-time'},elevator:{lift_m:'lift-travel'},
  arm:{travel_deg:'angle-travel'},turret:{travel_deg:'angle-travel'}
};

function matchingValues(row,{evidence,evidence_metrics,mechanism}) {
  if (!evidence) return true;
  const valid = (metric,samples) => metricId(metric) && Array.isArray(samples) && samples.length &&
    samples.every(s => s.evidence === evidence && [metric,metric+'-min',metric+'-max'].includes(s.metric) &&
      Number.isFinite(s.value_si_or_deg) && Number.isFinite(s.fact.value) && s.fact.part === 'fact' &&
      text(s.fact.text) && text(s.fact.basis) && strings(s.fact.sources) && s.fact.sources.length);
  const values = row.value_evidence;
  if (!populated(values) || !Object.entries(values).every(([metric,samples]) => valid(metric,samples)) ||
      (evidence_metrics && !isDeepStrictEqual(Object.keys(values).sort(),[...evidence_metrics].sort()))) return false;
  // A qualifying measurement on the mechanism cannot vouch for another task field.
  for (const [field,metric] of Object.entries(taskMetrics[mechanism] ?? {})) {
    const samples = row.observations?.[field];
    const comparison = row.comparisons[field];
    if (!comparison && samples === undefined) continue;
    if (!valid(metric,samples)) return false;
    if (comparison) {
      const actual = comparison.interval_only
        ? ['-min','-max'].map(end=>samples.find(s=>s.metric===metric+end)?.value_si_or_deg)
        : samples.length===1 && samples[0].endpoint_or_bound===false && samples[0].value_si_or_deg;
      if (!isDeepStrictEqual(actual,comparison.actual)) return false;
    }
  }
  return true;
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
      consistentComparison(row,request.task) && matchingValues(row,request) && validEvidence(row));
}

function observations(notebook,candidate,request) {
  return analyze(notebook,scope=>validateScenario(candidate,{
    schema,before:request.before,limit:3,grades:['A'],...scope
  }));
}

// Bind private exchanges to the decision inputs, independent of key order,
// provider availability and saved outputs. This is not authentication.
export function revision({candidate,request,project,trade,notebook,workbench={}}) {
  const inputs={candidate,request,project,trade,notebook,...checkMetadata(workbench,request.model)};
  const canonical=JSON.stringify(inputs,(_,v)=>object(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
  return createHash('sha256').update(canonical).digest('hex');
}

export function refinementTemplate(concept) {
  const {candidate,request,project}=concept;
  if (concept.stage!=='conceptual' || !project) throw Error('Start with a guided conceptual report.');
  validateScenario(candidate,request);
  grids(request,project);
  const {choice,plan,risk,evidence,shortlist,...grid}=project;
  const model=project.choice ? request.model : synthesis(request,project,calculate).rows[0].inputs;
  return {candidate,model,project:grid};
}

function decision(request,project) {
  const row=project.choice ? synthesis(request,project,calculate).chosen : undefined;
  return {selection:row ? 'Case '+(row.index+1) : 'Unselected',model:request.model,
    axes:project.axes,profiles:project.profiles,maxMotors:project.maxMotors,
    limit:project.limit,weight:project.weight,bounds:project.robustness,
    rationale:project.choice?.reason,nominalMargin:row?.margin??null,
    minimumSampledMargin:row?.stress?.minimum??null};
}

export function review(stage, plan, refinement, provider = process.env.FRC_EXAMPLE_PROVIDER, run = spawnSync) {
  if (!object(plan) || (stage === 'conceptual' && Object.keys(plan).some(k => !['candidate','request','trade','project','notebook'].includes(k)))) {
    throw Error('Expected a candidate and request in the plan.');
  }
  const {candidate} = plan;
  let request = {limit:3,grades:['A','B','C'],...plan.request};
  checkPlan({candidate,request});
  if (stage === 'preliminary') {
    if (plan.stage !== 'conceptual' || !['review','gap'].includes(plan.status) || refinement?.candidate !== candidate ||
        !populated(refinement.model) || Object.keys(refinement).some(k => !['candidate','model','trade','project','notebook'].includes(k))) {
      throw Error('Supply a conceptual report and matching candidate with a replacement model.');
    }
    request = {...request,model:refinement.model};
    checkPlan({candidate,request});
  } else if (stage !== 'conceptual' || refinement !== undefined || plan.stage) {
    throw Error('Start with conceptual and a fresh plan.');
  }
  const trade = stage === 'conceptual' ? plan.trade : refinement.trade;
  if (trade !== undefined) {
    validateScenario(candidate,request);
    validateTrade(request.model,trade);
  }
  const project = stage==='conceptual' ? plan.project : refinement.project;
  if (project!==undefined) {
    validateScenario(candidate,request);
    if (trade!==undefined) throw Error('Choose one search at a time.');
    for (const model of grids(request,project)) validateScenario(candidate,{...request,model});
  }
  const base = {stage,candidate,request,...(project && {project,search:null}),...(trade && {trade,comparison:null}),
    cautions:[
      'Similarity measures proximity to nominal values. A higher rate can exceed a minimum even with low similarity.',
      'Missing properties and weak grades are leads only. Verify original sources and current rules.',
      'Calculated samples exclude real losses and limits. Check speed, load and recovery in matched trials.',
      ...(request.mechanism === 'shooter' ? ['Reaching a point does not prove entry. Check approach angle and opening clearance.'] : [])
    ],
    action:stage === 'conceptual'
    ? 'Compare alternatives and record unknowns before student selection.'
    : 'Verify the limiting case in a loaded trial against mission thresholds before committing geometry.'};
  const notebook = stage==='conceptual' ? plan.notebook :
    refinement.notebook===undefined ? plan.notebook : refinement.notebook;
  if (stage==='preliminary' && plan.notebook!==undefined) {
    observations(plan.notebook,candidate,request);
    for (const [i,series] of plan.notebook.series.entries()) {
      const next=notebook?.series?.[i];
      if (!Array.isArray(next?.runs) ||
          !isDeepStrictEqual({...next,runs:next.runs.slice(0,series.runs.length)},series))
        throw Error('Preserve conceptual series and runs. Append preliminary observations.');
    }
  }
  if (notebook!==undefined) {
    base.notebook=notebook;
    base.trials=observations(notebook,candidate,request);
    base.cautions.push('Each comparison belongs only to its recorded setup and conditions. Retest revised hardware. No readiness credit.');
  }
  if (stage==='preliminary') base.conceptRevision=revision(plan);
  if (stage==='preliminary' && plan.project!==undefined) {
    grids(plan.request,plan.project);
    base.decisionReview={original:decision(plan.request,plan.project),
      revised:project ? decision(request,project) : null,
      advisory:'Local estimates only. Null means unselected or untested. Verify with loaded trials.'};
    base.conceptProject = {project:plan.project,model:plan.request.model,
      advisory:'Original student intent only. Review changes against the prototype threshold.'};
  }
  if (stage === 'preliminary' && plan.trade !== undefined) {
    validateScenario(candidate,plan.request);
    validateTrade(plan.request.model,plan.trade);
    base.conceptTrade = {model:plan.request.model,trade:plan.trade,
      advisory:'Original assumptions and student rationale only. Verify replacement hardware and explain any departure.'};
  }
  if (stage === 'preliminary' && plan.workbench) {
    const {pins,filters,refs} = checkMetadata(plan.workbench,plan.request.model);
    bindEvidence(request,filters);
    base.workbench = {pins,filters,refs,advisory:'Concept references only. Recheck against the revised model.'};
  }
  const gap = reason => ({...base,status:'gap',reason,result:null});
  if (!provider || !isAbsolute(provider)) return gap('Set FRC_EXAMPLE_PROVIDER to a trusted absolute script path or continue from first principles.');
  const pythonExe = run === spawnSync ? resolveKernelCliPython() : 'python';
  const child = run(pythonExe,['-B','-X','utf8',provider,'fit','--json'],
    {input:JSON.stringify(request),encoding:'utf8',timeout:45000,windowsHide:true,maxBuffer:4*1024*1024});
  if (child.error || child.status !== 0) return gap('Provider unavailable or request rejected. Check Python, fit support and input units.');
  let result,coverage,checks;
  try {
    result = JSON.parse(child.stdout);
    if (!validResponse(result,request)) throw Error();
    // Secondary references lack the fact-level proof required by a filtered request.
    const {rigging,family_examples:familyExamples} = result;
    checks = compatibility(request,result.matches,{
      familyCoverage:result.family_coverage, guidanceOnly:result.guidance_only,
      comparable:result.comparable, ...(!request.evidence && {rigging,familyExamples})
    });
    // Expose secondary examples only through the checked projection.
    delete result.rigging;
    delete result.family_examples;
    coverage = result.matches.map((row,i) => ({
      id:row.id, compared:Object.keys(row.comparisons).length, requested:Object.keys(request.task).length,
      evidence:checks.leads[i].conflicts.length || row.missing.length || ['D','E'].includes(row.grade) ? 'lead' : 'inspect sources'
    }));
  } catch {
    return gap('Invalid provider response. Check request identity, envelope, scope and citations.');
  }
  if (project) {
    // The provider accepts rectangular grids. Issue one request per motor pair
    // to avoid combining unloaded speed from one motor with torque from another.
    const envelopes = [];
    for (const model of grids(request,project)) {
      const batch = review('conceptual',{candidate,request:{...request,model}},undefined,provider,run);
      if (!batch.result) return gap('Hardware search incomplete. '+batch.reason);
      envelopes.push(batch.result.envelope);
    }
    base.search = synthesis(request,project,()=>envelopes.shift());
    if (project.robustness) base.cautions.push(base.search.robustness.advisory);
    base.search.taskLeads = result.matches.map(({id,grade,sources,missing})=>({id,grade,sources,missing}));
    base.search.advisory = 'These leads share task properties only. Verify hardware and measure loaded performance independently.';
  }
  const comparison = trade && compareTrade(request,trade,result.envelope.samples);
  return {...base,status:'review',coverage,compatibility:checks,result,...(comparison && {comparison}),
    ...(!result.matches.length && {historyGap:'No cited task comparisons. Test independently.'})};
}

const short = v => text(v) && v.length <= 128 && !/[\x00-\x1f\x7f]/.test(v);
const only = (value, keys) => object(value) && Object.keys(value).every(k => keys.includes(k));
const numeric = ('mass_kg distance_m rise_m throughput_per_s approach_m_s cycle_s drive_m_s travel_deg lift_m climb_s '+
  'compression_mm opening_mm diameter_mm outer_diameter_mm inner_diameter_mm length_mm width_mm height_mm thickness_mm').split(' ');
const properties = ['shape','compliance','material','orientation','contact'];
const models = {
  shooter:['radius_m angle_deg transfer inertia_kg_m2','distance_m rise_m mass_kg'],
  intake:['radius_m gap_mm load_nm','diameter_mm approach_m_s'],
  elevator:['radius_m carriage_kg travel_m','mass_kg'],
  climber:['radius_m travel_m','mass_kg'],
  arm:['length_m arm_kg','mass_kg'],
  drive:['radius_m friction','mass_kg'],
  turret:['inertia_kg_m2 sweep_deg latency_s','']
};

function dimension(k,v) {
  return Number.isFinite(v) && v <= 1e9 &&
    (v >= 1e-9 || (v === 0 && ['load_nm','latency_s','gap_mm','compression_mm'].includes(k)) ||
      (k === 'rise_m' && v >= -1e9 && v <= 0)) &&
    (k !== 'angle_deg' || v < 90) && (k !== 'motors' || Number.isInteger(v)) &&
    (!['efficiency','transfer'].includes(k) || v <= 1);
}

function validateScenario(candidate,request) {
  checkPlan({candidate,request});
  const {task,model,tolerances} = request;
  if (!short(candidate) || !Object.entries(task).every(([k,v]) =>
      properties.includes(k) ? short(v) : numeric.includes(k) && dimension(k,v)) ||
      !Object.values(tolerances ?? {}).every(v => dimension('tolerance',v))) {
    throw Error('Check candidate, task fields, units and tolerances.');
  }
  if (!model) return;
  const [extra,required] = models[request.mechanism];
  const fields = ('free_rpm stall_nm motors reduction efficiency '+extra).split(' ');
  if (fields.length !== Object.keys(model).length ||
      !fields.every(k => [model[k]].flat().every(v => dimension(k,v))) ||
      !required.split(' ').filter(Boolean).every(k => Object.hasOwn(task,k))) {
    throw Error('Check required task and model inputs for this mechanism.');
  }
}

function checkMetadata({pins=[],filters={},refs=[],caseIndex},model) {
  const slug = s => short(s) && /^[a-z0-9-]+$/.test(s);
  if (!strings(pins) || pins.length > 3 || new Set(pins).size !== pins.length ||
      !pins.every(id => short(id) && /^\d{4}-\d+\/[a-z0-9-]+$/.test(id))) throw Error('Check the pinned reference IDs.');
  const band = v => [v.target,v.margin].every(n=>Number.isFinite(n) && n>=0 && n<=1e9);
  const groups = [['shot-distance','launch-speed','launch-angle'],['lift-travel','extension-time']];
  const siblings = groups.find(group=>group.includes(filters?.metric)) ?? [];
  if (!only(filters,['metric','target','margin','type','piece','basis','evidence','extra']) ||
      ('extra' in filters && !(only(filters.extra,siblings) && Object.entries(filters.extra).every(([metric,v]) =>
        metric !== filters.metric && only(v,['target','margin']) && band(v)))) ||
      !['type','piece'].every(k => !(k in filters) || slug(filters[k])) ||
      ('evidence' in filters && (!filters.metric || !kinds.includes(filters.evidence))) ||
      ('basis' in filters && !['team','observer','inference','record'].includes(filters.basis)) ||
      (['metric','target','margin'].some(k => k in filters) &&
       !(slug(filters.metric) && band(filters)))) {
    throw Error('Check the evidence filters and absolute tolerance.');
  }
  if (!Array.isArray(refs) || refs.length > pins.length || !refs.every(r => only(r,['id','sources']) &&
      pins.includes(r.id) && strings(r.sources) && r.sources.length && r.sources.every(link=>citation(link) && new URL(link).protocol === 'https:')) ||
      new Set(refs.map(r=>r.id)).size !== refs.length) throw Error('Check reference citations.');
  const count = model ? Object.values(model).reduce((n,v)=>n*[v].flat().length,1) : 0;
  if (caseIndex !== undefined && (!Number.isInteger(caseIndex) || caseIndex < 0 || caseIndex >= count))
    throw Error('Choose a case in this sweep.');
  return {pins,filters,refs,...(caseIndex !== undefined && {caseIndex})};
}

function bindEvidence(request,filters,importing=false) {
  if (!filters.evidence) return;
  const metrics = [filters.metric,...Object.keys(filters.extra ?? {}).sort()];
  if (importing) {
    request.evidence ??= filters.evidence;
    request.evidence_metrics ??= metrics;
  }
  if (request.evidence !== filters.evidence || !isDeepStrictEqual(request.evidence_metrics,metrics))
    throw Error('Conflicting value evidence. Restart conceptual design with matching filters and scenario.');
}

function checkCalculations(results,model) {
  if (results == null) return null;
  if (!only(results,['samples','ranges','limitations']) || !validEnvelope(results,model) ||
      !results.samples.every(row => only(row,['inputs','outputs','gaps']) &&
        Object.keys(row.outputs).every(k => /^[a-z][a-z0-9_]{0,63}$/.test(k)))) {
    throw Error('Check advisory calculations against the scenario inputs.');
  }
  return results;
}

export function exportStudy(report) {
  const {request,candidate,stage,status,workbench={}} = report;
  if (!['review','gap'].includes(status) || !['conceptual','preliminary'].includes(stage) ||
      (stage === 'preliminary' && !request?.model)) throw Error('Expected a conceptual or preliminary review.');
  validateScenario(candidate,request);
  if (report.trade !== undefined) validateTrade(request.model,report.trade);
  const metadata = checkMetadata(workbench,request.model);
  bindEvidence(request,metadata.filters);
  const results = checkCalculations(report.result?.envelope ?? workbench.results,request.model);
  if (report.project!==undefined) grids(request,report.project);
  if (report.notebook!==undefined) observations(report.notebook,candidate,request);
  return {schema:'workbench/v1',scenario:request,...(report.notebook && {notebook:report.notebook}),...(report.project && {project:report.project}),study:{candidate,stage,...(stage==='preliminary' && report.conceptRevision && {conceptRevision:report.conceptRevision})},...metadata,results,...(report.trade && {trade:report.trade})};
}

export function importStudy(doc,extra,provider,run) {
  if (!only(doc,['schema','scenario','study','pins','filters','results','refs','caseIndex','trade','project','notebook']) || doc.schema !== 'workbench/v1' ||
      !object(doc.scenario) || (doc.study !== undefined && (!only(doc.study,['candidate','stage','conceptRevision']) || ('conceptRevision' in doc.study && doc.study.stage!=='preliminary')))) {
    throw Error('Expected a workbench/v1 study.');
  }
  const {candidate,stage} = doc.study ?? {candidate:extra,stage:'conceptual'};
  const request = {limit:3,grades:['A','B','C'],...doc.scenario};
  validateScenario(candidate,request);
  if (doc.trade !== undefined) validateTrade(request.model,doc.trade);
  const metadata = checkMetadata(doc,request.model);
  bindEvidence(request,metadata.filters,true);
  checkPlan({candidate,request});
  const results = checkCalculations(doc.results,request.model);
  let report;
  if (stage === 'preliminary') {
    if (!object(extra) || extra.stage!=='conceptual' || !object(extra.request))
      throw Error('Missing original conceptual report. Run import STUDY.json CONCEPT_REPORT.json.');
    const original={...extra.request,model:request.model};
    const changes=[...new Set([...Object.keys(original),...Object.keys(request)])]
      .filter(k=>!isDeepStrictEqual(original[k],request[k]))
      .map(k=>k+' '+JSON.stringify(original[k])+' → '+JSON.stringify(request[k]));
    if (candidate!==extra.candidate) changes.unshift('candidate '+extra.candidate+' → '+candidate);
    if (changes.length) throw Error('Task or evidence scope changed. '+changes.join(', ')+'. Restart conceptual design.');
    if (!('conceptRevision' in doc.study))
      throw Error('Legacy preliminary study. Verify the original choice and notes manually, then run recover STUDY.json CONCEPT_REPORT.json.');
    if (doc.study.conceptRevision!==revision(extra))
      throw Error('Conceptual revision mismatch. Use the exact original conceptual report, including its selection, notes and references.');
    report = review(stage,extra,{candidate,model:request.model,trade:doc.trade,project:doc.project,notebook:doc.notebook},provider,run);
  } else {
    if (stage !== 'conceptual' || (doc.study && extra !== undefined)) throw Error('Check study stage and candidate.');
    report = review(stage,{candidate,request,trade:doc.trade,project:doc.project,notebook:doc.notebook},undefined,provider,run);
  }
  report.workbench = {...metadata,results,advisory:'Unverified browser calculations and reference leads. Use the separate provider result for a fresh comparison.',
    references:metadata.pins.map(id => ({id,providerSources:report.result?.matches.find(row=>row.id===id)?.sources ?? []}))};
  return report;
}

function screen(robot) {
  return integrate(robot,request=>validateScenario(robot.candidate,
    {before:robot.before,limit:3,grades:['A','B','C'],...request}));
}

export function reviewRobot(robot,concept,provider,run) {
  const summary=screen(robot);
  let baseline;
  if (concept!==undefined) {
    if (concept?.schema!=='robot-review/v1' || concept.stage!=='conceptual')
      throw Error('Supply the original conceptual robot review.');
    const original=concept.robot;
    baseline={robot:original,summary:screen(original)};
    const scope=r=>({candidate:r.candidate,before:r.before,
      requests:Object.fromEntries(r.parts.map(({request:{model,...rest}})=>[rest.mechanism,rest]))});
    if (!isDeepStrictEqual(scope(original),scope(robot)))
      throw Error('Candidate, mechanism tasks or evidence scope changed. Revisit conceptual design.');
  }
  const lookup=searchArchetypes(proposal(robot),provider,run);
  const history=lookup.result?.proposal_checks[0] ?? {status:'gap',reason:lookup.reason};
  return {schema:'robot-review/v1',stage:baseline?'preliminary':'conceptual',
    robot,summary,baseline,history,caution:'Check design types together across all earlier robots. Leads only, independent of piece and evidence grade.'};
}

const recordChecks={
  request:(request,candidate,before)=>validateScenario(candidate,{before,limit:3,grades:['A','B','C'],...request}),
  study(study) {
    this.request(study.scenario,study.study.candidate);
    bindEvidence(study.scenario,checkMetadata(study,study.scenario.model).filters);
  }
};

export function recordMarkdown(record) {
  return markdown(record,inspect(record,recordChecks));
}

export function captureRecord(report,reflection,prior) {
  if (!only(reflection,['notes','robot'])) throw Error('Supply notes and optionally a robot.');
  if (prior!==undefined) inspect(prior,recordChecks);
  // Capture the review inputs only. Ignore all supplied calculations and provider verdicts.
  const {workbench={},...plan}=report;
  const {results,...study}=exportStudy({...plan,result:null,workbench:{...workbench,results:null}});
  // Records embed their actual baseline instead of relying on a detached file.
  if (study.study.stage==='preliminary' && study.study.conceptRevision) {
    const original=prior?.revisions.findLast(r=>r.study.study.stage==='conceptual')?.study;
    if (!original || revision(importStudy(original,undefined,''))!==study.study.conceptRevision)
      throw Error('Begin with a concept. Record does not contain the original conceptual revision.');
    delete study.study.conceptRevision;
  }
  return appendRecord(prior,study,reflection.notes,reflection.robot,recordChecks);
}

export function resumeRecord(record,provider,run) {
  inspect(record,recordChecks);
  const latest=record.revisions.at(-1).study;
  const concept=record.revisions.findLast(r=>r.study.study.stage==='conceptual').study;
  const baseline=importStudy(concept,undefined,provider,run);
  return latest===concept?baseline:importStudy({...latest,study:{...latest.study,conceptRevision:revision(baseline)}},baseline,provider,run);
}

function read(file) {
  if (statSync(file).size > 5*1024*1024) throw Error('File exceeds 5 MiB.');
  return JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const usage = 'Usage: node scripts/design-fit.mjs capabilities | template CONCEPT_REPORT.json | recover LEGACY_STUDY.json CONCEPT_REPORT.json | record REPORT.json REFLECTION.json [PRIOR.json] | read RECORD.json | resume RECORD.json | robot STUDY.json [CONCEPT_REVIEW.json] | suggest PLAN.json | conceptual PLAN.json | preliminary CONCEPT_REPORT.json REFINEMENT.json | export REPORT.json | import STUDY.json [CANDIDATE_OR_CONCEPT_REPORT]';
  try {
    const [stage,file,extra,...rest] = process.argv.slice(2);
    if (stage==='capabilities' && !file) console.log(JSON.stringify({
      version:read(new URL('../plugin.json',import.meta.url)).version,
      supports:['guided-project/v1','concept-revision','shortlist','template','recover','value-evidence','compatibility']
    }));
    else if (stage === '--help') console.log(usage);
    else {
      if (!file || (stage==='record' ? !extra || rest.length>1 : rest.length || (!['import','robot'].includes(stage) && Boolean(extra) !== ['preliminary','recover'].includes(stage)))) throw Error(usage);
      const doc = read(file);
      let result;
      if (stage === 'read') process.stdout.write(recordMarkdown(doc));
      else if (stage === 'template') result=refinementTemplate(doc);
      else if (stage === 'recover') {
        if (doc.study?.stage!=='preliminary' || 'conceptRevision' in doc.study)
          throw Error('Recover only an unbound legacy preliminary study.');
        const original=read(extra);
        doc.study.conceptRevision=revision(original);
        result=importStudy(doc,original);
        result.cautions.push('Legacy baseline supplied manually. Original revision cannot be verified.');
      }
      else if (stage === 'record') result=captureRecord(doc,read(extra),rest.length?read(rest[0]):undefined);
      else if (stage === 'resume') result=resumeRecord(doc);
      else if (stage === 'robot') result=reviewRobot(doc,extra ? read(extra) : undefined);
      else if (stage === 'export' && doc?.schema==='robot-review/v1') {
        screen(doc.robot);
        result=doc.robot;
      } else if (stage === 'suggest') {
        const request = {grades:['A','B','C'],limit:3,...doc.request};
        validateScenario(doc.candidate,request);
        const project = {...exampleProject(request),robustness:exampleBounds(request.mechanism)};
        for (const model of grids(request,project)) validateScenario(doc.candidate,{...request,model});
        result = {candidate:doc.candidate,request,project};
      } else if (stage === 'import') {
        const context = doc?.study?.stage === 'preliminary' && extra ? read(extra) : extra;
        result = importStudy(doc,context);
      } else if (stage === 'export') result = exportStudy(doc);
      else result = review(stage,doc,extra ? read(extra) : undefined);
      if (stage !== 'read') console.log(JSON.stringify(result,null,2));
    }
  } catch (error) { console.error(error.message); process.exitCode = 2; }
}
