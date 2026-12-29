/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {review} from '../scripts/design-fit.mjs';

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
