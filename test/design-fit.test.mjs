/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {refinementTemplate,review,reviewRobot,exportStudy,importStudy,captureRecord,recordMarkdown,resumeRecord} from '../scripts/design-fit.mjs';

const provider = resolve('synthetic.py');
const plan = {candidate:'roller-a',request:{schema:'design-fit/v1',mechanism:'intake',
  before:3000,task:{shape:'sphere',diameter_mm:105,approach_m_s:1}}};
const refinement = {candidate:plan.candidate,model:{free_rpm:5400,stall_nm:2,motors:1,
  reduction:3,efficiency:0.7,radius_m:0.04,gap_mm:[90,105],load_nm:0.5}};

function mock(change = () => {}) {
  return (python,args,{input}) => {
    assert.equal(python,'python');
    assert.deepEqual(args.slice(-3),[provider,'fit','--json']);
    const request = JSON.parse(input);
    assert.equal(request.candidate,undefined);
    const model = request.model;
    const result = {request,schema:request.schema,mechanism:request.mechanism,
      gaps:['Partial coverage'],tests:['Measure misses.'],
      matches:[{id:'2999-demo',season:2999,grade:'B',score:1/3,sources:['https://example.org/a'],
        comparisons:{shape:{target:'sphere',actual:'sphere',score:1}},missing:['diameter_mm','approach_m_s']}],
      envelope:model ? {samples:model.gap_mm.map(gap_mm => ({inputs:{...model,gap_mm},
        outputs:{compression_mm:105-gap_mm},gaps:gap_mm===105 ? ['No grip'] : []})),
        ranges:{compression_mm:[0,15]},limitations:['Idealized.']} : null};
    change(result);
    return {status:0,stdout:JSON.stringify(result)};
  };
}

test('task-only concept carries scope to a new sweep, retaining incomplete history and failed cases', () => {
  const concept = review('conceptual',plan,undefined,provider,mock());
  assert.equal(concept.coverage[0].evidence,'lead');
  assert.equal(concept.result.envelope,null);
  const sized = review('preliminary',concept,refinement,provider,mock());
  assert.deepEqual(sized.request,{...concept.request,model:refinement.model});
  assert.deepEqual(sized.result.envelope.samples[1].gaps,['No grip']);
  assert.deepEqual(plan.request.task,sized.request.task);
  assert.equal(plan.request.model,undefined);
});

test('provider absence keeps both stages usable and rejected replies cannot award evidence', () => {
  const concept = review('conceptual',plan,undefined,'');
  assert.equal(concept.status,'gap');
  const sized = review('preliminary',concept,refinement,'relative.py');
  assert.equal(sized.status,'gap');
  assert.deepEqual(sized.request.model,refinement.model);
  for (const change of [
    r => r.request.task.diameter_mm++,
    r => r.matches[0].season++,
    r => r.matches[0].grade='E',
    r => r.matches[0].sources=['file:///example'],
    r => r.matches[0].grade_facts=[{sources:['https://user@example.org']}],
    r => r.matches[0].missing=[],
    r => r.envelope.samples.pop(),
    r => r.envelope.ranges.compression_mm[1]++
  ]) assert.equal(review('preliminary',concept,refinement,provider,mock(change)).result,null);
  const empty = review('preliminary',concept,refinement,provider,mock(r => r.matches=[]));
  assert.ok(empty.historyGap);
  assert.ok(empty.result.envelope);
});

test('reject out-of-order, wrong candidate, scope changes and invalid tolerances before execution', () => {
  assert.throws(() => review('preliminary',plan,refinement),/conceptual report/);
  const concept = review('conceptual',plan,undefined,'');
  for (const patch of [{candidate:'other'},{before:3001},{model:{}},{model:{gap_mm:[1,1]}}]) {
    assert.throws(() => review('preliminary',concept,{...refinement,...patch}));
  }
  for (const patch of [{before:null},{grades:[]},{task:{}},{tolerances:{shape:1}},{limit:0}]) {
    assert.throws(() => review('conceptual',{...plan,request:{...plan.request,...patch}}));
  }
});

test('private round trip preserves leads outside provider matches without granting evidence', () => {
  const concept = review('conceptual',plan,undefined,'');
  const study = exportStudy(concept);
  study.pins = ['2998-123/sample'];
  study.refs = [{id:study.pins[0],sources:['https://example.org/study']}];
  study.filters = {metric:'lift-travel',target:1,margin:0,extra:{'extension-time':{target:2,margin:0.1}}};
  const imported = importStudy(study,undefined,'');
  assert.equal(imported.status,'gap');
  assert.deepEqual(exportStudy(imported),study);
  assert.deepEqual(imported.workbench.references[0].providerSources,[]);
  const sizing = review('preliminary',imported,refinement,provider,mock());
  const next = {...exportStudy(sizing),caseIndex:1};
  assert.deepEqual(next.pins,study.pins);
  next.results.samples[0].outputs.compression_mm = 42;
  next.results.ranges.compression_mm[1] = 42;
  const checked = importStudy(next,imported,provider,mock());
  assert.equal(checked.result.envelope.samples[0].outputs.compression_mm,15);
  assert.equal(checked.workbench.results.samples[0].outputs.compression_mm,42);
  assert.equal(exportStudy(checked).caseIndex,1);
  assert.throws(()=>importStudy(next,undefined,''),/original conceptual/);
  assert.throws(()=>importStudy({...next,scenario:{...next.scenario,before:2999}},imported,''),/scope changed/);
});

test('reject malformed studies before executing a provider', () => {
  const study = {schema:'workbench/v1',scenario:plan.request};
  assert.equal(importStudy(study,plan.candidate,'').candidate,plan.candidate);
  let calls = 0;
  for (const patch of [{caseIndex:1},{pins:['../file']},{study:{}},{results:{}},
    {scenario:{...plan.request,model:{bad:1}}},{scenario:{...plan.request,task:{mass_kg:-1}}},
    {pins:['2999-123/item'],refs:[{id:'2999-123/item',sources:['javascript:example']} ]},
    {filters:{metric:'lift-travel',target:1,margin:0,extra:{'shot-distance':{target:2,margin:1}}}},
    {filters:{metric:'roller-speed',margin:-1,target:0}},{provider:'untrusted'}])
    assert.throws(()=>importStudy({...study,...patch},plan.candidate,provider,()=>calls++));
  assert.equal(calls,0);
});

test('a trade uses fresh samples, preserves student intent across refinement and never trusts a browser ranking', () => {
  const model = {...refinement.model,gap_mm:90,reduction:[2,4]};
  const trade = {schema:'trade-study/v1',limit:2,weight:75,
    choice:{motors:1,reduction:2,reason:'More surface speed at contact'}};
  const doc = {schema:'workbench/v1',scenario:{...plan.request,model},trade};
  const run = mock(r => {});
  const reply = (python,args,options) => {
    const seed = run(python,args,{input:JSON.stringify({...doc.scenario,model:refinement.model})});
    const result = JSON.parse(seed.stdout);
    result.request = JSON.parse(options.input);
    result.envelope = {limitations:['Idealized'],ranges:{approach_ratio:[1,3]},
      samples:model.reduction.map((reduction,i)=>({inputs:{...model,reduction},
        outputs:{approach_ratio:3-2*i},gaps:[]}))};
    return {status:0,stdout:JSON.stringify(result)};
  };
  const concept = importStudy(doc,plan.candidate,provider,reply);
  assert.equal(concept.comparison.chosen.margin,1);
  assert.equal(concept.comparison.eligible,1);
  assert.equal(concept.comparison.rows[1].status,'rejected');
  const file = exportStudy(concept);
  assert.deepEqual(file.trade,trade);
  assert.equal(importStudy(file,undefined,'').comparison,null);
  assert.throws(()=>importStudy({...file,trade:{...trade,winner:2}},undefined,provider,reply));
  assert.throws(()=>importStudy({...file,trade:{...trade,limit:4}},undefined,provider,reply));
  const refined = review('preliminary',concept,{candidate:plan.candidate,model,trade},provider,reply);
  assert.deepEqual(refined.conceptTrade.trade,trade);
  assert.deepEqual(importStudy(exportStudy(refined),concept,provider,reply).trade,trade);
  const single = review('preliminary',concept,refinement,provider,mock());
  assert.equal(single.trade,undefined);
  assert.deepEqual(single.conceptTrade.model,model);
});

test('guided hardware uses paired profiles, rejects incomplete batches and preserves conceptual context', () => {
  const project = {schema:'guided-project/v1',limit:2,weight:60,maxMotors:1,
    profiles:[[5000,2],[6000,3]],axes:{efficiency:[.8],gap_mm:[90,105],radius_m:[.04],reduction:[3],load_nm:[.5]}};
  const reply = mock(result=>{
    if (!result.envelope) return;
    const {model} = result.request;
    result.envelope.ranges.approach_ratio=[1,3];
    for (const row of result.envelope.samples) {
      row.inputs=Object.fromEntries(Object.entries(model).map(([k,v])=>[k,k==='gap_mm'?row.inputs.gap_mm:[v].flat()[0]]));
      row.outputs.approach_ratio=row.inputs.gap_mm===90?3:1;
    }
  });
  const concept=review('conceptual',{...plan,project},undefined,provider,reply);
  assert.equal(concept.search.eligible,2);
  assert.equal(concept.search.rows.length,4);
  assert.equal(concept.search.taskLeads[0].grade,'B');
  assert.equal(importStudy(exportStudy(concept),undefined,'').search,null);
  assert.throws(()=>review('conceptual',{...plan,project:{...project,maxMotors:9}},undefined,provider,reply));
  const robustness={schema:'robustness/v1',voltage:15,efficiency:5,control:3,wear:5,tolerance:2,load:20};
  const stressed=review('conceptual',{...plan,project:{...project,robustness}},undefined,provider,reply);
  assert.equal(stressed.search.robustness.samplesPerCase,144);
  assert.equal(stressed.search.rows[0].stress.status,'fragile');
  const forged=structuredClone(stressed);
  forged.search.rows[0].stress.status='screened';
  const study=exportStudy(forged);
  assert.equal(importStudy(study,undefined,provider,reply).search.rows[0].stress.status,'fragile');
  assert.equal(importStudy(study,undefined,'').search,null);
  const repeat=review('preliminary',stressed,{...refinement,project:study.project},provider,reply);
  assert.deepEqual(repeat.search.robustness,stressed.search.robustness);
  assert.deepEqual(repeat.conceptProject.project.robustness,robustness);
  assert.equal(review('preliminary',stressed,refinement,provider,mock()).search,undefined);
  study.project.robustness.voltage=51;
  assert.throws(()=>importStudy(study,undefined,provider,reply));
  const partial=review('conceptual',{...plan,project},undefined,provider,(...args)=>
    JSON.parse(args[2].input).model?.free_rpm===6000 ? {status:1}:reply(...args));
  assert.equal(partial.search,null);
  const sized=review('preliminary',concept,refinement,provider,mock());
  assert.deepEqual(sized.conceptProject.project,project);
  assert.equal(sized.search,undefined);
});

test('trial history survives refinement without trusting saved summaries or relabeling a run',()=>{
  const scope={mechanism:'intake',task:plan.request.task,model:{...refinement.model,gap_mm:90},
    metric:'approach_ratio',unit:'ratio',limit:2};
  const runs=[1,3,2].map((raw,i)=>({id:String(i),instrument:'encoder',source:'synthetic',channel:'speed',
    rawUnit:'ratio',factor:1,raw,samples:3,method:'mean',role:i===2?'holdout':'fit'}));
  const notebook={schema:'prototype/v1',series:[{scope,runs,conditions:'dry'}]};
  const concept=review('conceptual',{...plan,notebook},undefined,provider,mock());
  assert.equal(concept.trials[0].misses,1);
  assert.equal(concept.trials[0].calibration.correctedMAE,0);
  concept.trials[0].prediction=-1;
  const sized=review('preliminary',concept,refinement,provider,mock());
  assert.ok(sized.trials[0].prediction>0);
  assert.deepEqual(importStudy(exportStudy(sized),concept,'').trials,sized.trials);
  const altered=structuredClone(notebook);
  altered.series[0].runs[0].raw=8;
  assert.throws(()=>review('preliminary',concept,{...refinement,notebook:altered},provider,mock()),/Preserve/);
  scope.unit='rpm';
  assert.throws(()=>review('conceptual',{...plan,notebook},undefined,''),/units/);
});

test('assembly rechecks both budgets and refuses task drift or injected results',()=>{
  const request={...plan.request,model:{...refinement.model,gap_mm:90}};
  const part={request,type:'roller-contact',kg:5,amps:40,start_s:0,duration_s:1,
    x:0,y:0,z:200,length:100,width:100,height:100};
  const robot={schema:'whole-robot/v1',candidate:'roller-a',basis:'Synthetic',before:3000,
    limits:{kg:40,amps:80,idle_A:5,cycle_s:2,length:600,width:600,height:600},parts:[part]};
  const concept=reviewRobot(robot,undefined,'');
  assert.equal(concept.history.status,'gap');
  concept.summary.peak_A=0;
  const revised=reviewRobot({...robot,parts:[{...part,amps:90}]},concept,'');
  assert.equal(revised.baseline.summary.peak_A,45);
  assert.equal(revised.summary.margins.amps,-15);
  assert.throws(()=>reviewRobot({...robot,before:3001},concept,''),/conceptual/);
  assert.throws(()=>reviewRobot({...robot,parts:[{...part,request:{...request,task:{...request.task,diameter_mm:110}}}]},concept,''),/conceptual/);
  assert.throws(()=>reviewRobot({...robot,summary:{}},undefined,''));
  assert.throws(()=>reviewRobot({...robot,parts:[{...part,request:{...request,model:refinement.model}}]},undefined,''));
});

test('record replays original scope and ignores reported calculations',()=>{
  const reflection={notes:{change:'Adjust gap',assumptions:'Constant load',lesson:'Check slip',applies:'Under load',review:'Pending',next:'Time the roller'}};
  const concept=review('conceptual',plan,undefined,provider,mock());
  const first=captureRecord(concept,reflection);
  const refined=review('preliminary',concept,refinement,provider,mock());
  refined.result.envelope.samples[0].outputs.compression_mm=99999;
  const record=captureRecord(refined,reflection,first);
  assert.match(recordMarkdown(record),/compression .*15/);
  assert.doesNotMatch(recordMarkdown(record),/99999/);
  assert.equal(resumeRecord(record,provider,mock()).stage,'preliminary');
  assert.throws(()=>captureRecord(refined,reflection),/Begin with a concept/);
  for(const mutate of [
    s=>s.scenario.task.shape='cube',s=>s.scenario.before--,s=>s.study.candidate='other',
    s=>s.scenario.grades=['B'],s=>s.results={},s=>s.pins=['3001-1/late']
  ]){
    const doc=structuredClone(record);
    mutate(doc.revisions[1].study);
    assert.throws(()=>resumeRecord(doc,provider,mock()));
  }
});

test('a preliminary study binds the conceptual decision even without a provider',()=>{
  const concept=review('conceptual',plan,undefined,'');
  const file=exportStudy(review('preliminary',concept,refinement,''));
  const other={...concept,workbench:{pins:['2998-123/sample']}};
  assert.throws(()=>importStudy(file,other,''),/revision mismatch/);
  assert.throws(()=>importStudy({...file,scenario:{...file.scenario,before:2999}},concept,''),/3000 → 2999/);
  assert.equal(importStudy(file,concept,'').status,'gap');
  delete file.study.conceptRevision;
  assert.throws(()=>importStudy(file,concept,''),/recover/);
});

test('guided refinement retains dimensions and clears private decision fields',()=>{
  const project={schema:'guided-project/v1',maxMotors:2,weight:50,limit:1,
    profiles:[[5400,2]],axes:{reduction:[3],efficiency:[0.7],radius_m:[0.04],gap_mm:[90],load_nm:[0.5]},
    risk:'Wear',plan:'Inspect',evidence:'Trial pending'};
  const concept=review('conceptual',{...plan,project},undefined,'');
  const draft=refinementTemplate(concept);
  assert.equal(draft.model.gap_mm,90);
  assert.deepEqual(draft.project.axes.gap_mm,[90]);
  for (const k of ['risk','plan','evidence']) assert(!(k in draft.project));
  project.shortlist=[draft.model];
  assert.deepEqual(importStudy(exportStudy(concept),undefined,'').project.shortlist,[draft.model]);
  project.shortlist[0].motors=3;
  assert.throws(()=>exportStudy(concept),/Shortlist/);
});

const sample = {metric:'playback-feed-time',evidence:'observed',value_si_or_deg:0.3,endpoint_or_bound:false,
  fact:{part:'fact',text:'Timed feed',basis:'observer',value:0.3,sources:['https://example.org/feed']}};

test('binding value evidence survives import, refinement and export without widening a legacy response', () => {
  const filters = {metric:sample.metric,target:0.3,margin:0.1,evidence:'observed'};
  const study = {schema:'workbench/v1',scenario:plan.request,filters};
  const serve = mock(r => r.matches[0].value_evidence = {[sample.metric]:[sample]});
  assert.throws(()=>importStudy({...study,filters:{evidence:'observed'}},plan.candidate,''),/filters/);
  const concept = importStudy(study,plan.candidate,provider,serve);
  const narrowed = importStudy({...study,scenario:{...study.scenario,evidence:'observed'}},plan.candidate,'');
  assert.deepEqual(narrowed.request,concept.request);
  assert.equal(concept.status,'review');
  assert.deepEqual(concept.request.evidence_metrics,[sample.metric]);
  assert.equal(importStudy(study,plan.candidate,provider,mock()).status,'gap');
  const sized = review('preliminary',concept,refinement,provider,serve);
  const saved = exportStudy(sized);
  assert.deepEqual(saved.filters,filters);
  assert.equal(importStudy(saved,concept,provider,serve).status,'review');
  assert.throws(()=>importStudy({...saved,filters:{...filters,evidence:'estimate'}},concept),/Conflicting/);
  const scenario = {...saved.scenario,evidence:'estimate'};
  assert.throws(()=>importStudy({...saved,scenario,filters:{}},concept),/scope changed/);
  const empty = importStudy(study,plan.candidate,provider,mock(r=>r.matches=[]));
  assert.ok(empty.historyGap);
  for (const bad of [{evidence:'all'},{evidence:null},{evidence_metrics:['shot-rate']},
    {evidence:'reported',evidence_metrics:['shot-rate','shot-rate']},{evidence:'unknown',evidence_metrics:[]}])
    assert.throws(()=>review('conceptual',{...plan,request:{...plan.request,...bad}},undefined,''),/evidence/);
});

test('every named metric needs matching evidence and a task comparison must use its own eligible value', () => {
  const request = {...plan.request,mechanism:'shooter',task:{distance_m:0.3},evidence:'observed',
    evidence_metrics:['shot-distance','launch-speed']};
  const distance = {...sample,metric:'shot-distance'};
  const speed = {...sample,metric:'launch-speed'};
  const compare = (samples,values) => review('conceptual',{...plan,request},undefined,provider,mock(r=>{
    Object.assign(r.matches[0],{comparisons:{distance_m:{target:0.3,actual:0.3,score:1}},missing:[],
      observations:{distance_m:samples},value_evidence:values});
  }));
  const both = {'shot-distance':[distance],'launch-speed':[speed]};
  assert.equal(compare([distance],both).status,'review');
  const scoped = review('conceptual',{...plan,request},undefined,provider,mock(r=>{
    r.matches = [];
    r.family_examples = {'flywheel-launcher':{id:'unchecked'}};
  }));
  assert.equal(scoped.status,'review');
  assert.doesNotMatch(JSON.stringify(scoped),/unchecked/);
  assert.equal(compare([distance],{'shot-distance':[distance]}).status,'gap');
  for (const change of [{evidence:'command'},{value_si_or_deg:3},{fact:{...sample.fact,sources:[]}}])
    assert.equal(compare([{...distance,...change}],both).status,'gap');
});

test('both design stages recompute warnings and never inherit stale or out-of-scope alternatives', () => {
  const concept = review('conceptual',plan,undefined,provider,mock());
  assert.equal(concept.compatibility.familyCoverage,null);
  assert.deepEqual(concept.compatibility.leads[0].unknown,['diameter_mm','approach_m_s']);
  concept.compatibility.counterTest = 'untrusted';
  const response = (change = () => {}) => mock(r => {
    const row = r.matches[0];
    const evidence = {basis:'source',sources:row.sources};
    Object.assign(row,{types:['roller-contact'],outside:['diameter_mm'],missing:['approach_m_s']});
    Object.assign(row.comparisons.shape,evidence);
    row.comparisons.diameter_mm = {...evidence,target:105,actual:140,tolerance:10.5,within:false,score:0.23};
    r.comparable = 0;
    r.family_coverage = {'jaw-gripper':1,'roller-contact':1};
    r.family_examples = {'jaw-gripper':{...row,id:'2998-jaw',season:2998,types:['jaw-gripper']}};
    change(r);
  });
  const sized = review('preliminary',concept,refinement,provider,response());
  assert.match(sized.compatibility.counterTest,/pickup/);
  assert.deepEqual(sized.compatibility.leads[0].conflicts,['diameter_mm']);
  assert.equal(sized.compatibility.alternativesByFamily[0].id,'2998-jaw');
  assert.equal(sized.coverage[0].evidence,'lead');
  assert.equal(sized.result.family_examples,undefined);
  for (const change of [
    r => r.family_examples['jaw-gripper'].season = 3000,
    r => r.family_examples['jaw-gripper'].sources = ['javascript:bad'],
    r => r.matches[0].comparisons.diameter_mm.tolerance = 100,
    r => r.rigging = {'continuous-elevator':r.matches[0]}
  ]) assert.equal(review('preliminary',concept,refinement,provider,response(change)).status,'gap');
});
