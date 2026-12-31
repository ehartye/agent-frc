/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {lookup} from '../scripts/concept-examples.mjs';

// Synthetic provider records.
const query = {before: 9000, job: 'transfer', task: 'move sideways', piece: 'soft ring', constraint: 'tight turn'};
const provider = resolve('sample provider.py');
const claim = {part: 'cost', text: 'May snag', basis: 'inference', sources: ['https://example.org/test']};
const row = {id: '8999-demo/test', season: 8999, functions: ['transfer'], name: 'Demo', claims: [claim],
  engineering: {evidence: {grade: 'D'}}, match: {mode: 'bm25', fallback: 'offline'}};

test('cutoff and task reach the provider and inference survives offline ranking', () => {
  const result = lookup(query, provider, (cmd, args) => {
    assert.equal(cmd, 'python');
    assert.deepEqual(args.slice(args.indexOf(provider)), [provider, 'find', '--hybrid', '--historical',
      '--function', 'transfer', '--before', '9000', '--text', 'move sideways soft ring tight turn', '--limit', '5']);
    return {status: 0, stdout: JSON.stringify(row)};
  });
  assert.equal(result.status, 'review');
  const [hit] = result.examples;
  assert.deepEqual(hit.claims, [claim]);
  assert.equal(hit.evidence.grade, 'D');
  assert.equal(hit.fallback, 'offline');
});

test('a leaking season, wrong function or broken citation rejects the whole response', () => {
  for (const invalid of [{season: 9000, id: '9000-demo/test'}, {id: '9001-demo/test'}, {functions: ['drive']},
    {claims: []}, {claims: [{...claim, sources: []}]}, {claims: [{...claim, sources: ['file:///demo']}]}]) {
    const result = lookup(query, provider, () => ({status: 0,
      stdout: JSON.stringify(row) + '\n' + JSON.stringify({...row, ...invalid})}));
    assert.equal(result.status, 'gap');
    assert.deepEqual(result.examples, []);
  }
});

test('missing, offline, empty and malformed providers leave a visible gap', () => {
  assert.throws(() => lookup({...query, before: undefined}), /before/);
  assert.equal(lookup(query, '').status, 'gap');
  assert.equal(lookup(query, 'relative.py').status, 'gap');
  for (const response of [{status: 1}, {status: 0, stdout: ''}, {status: 0, stdout: '{'}]) {
    const result = lookup(query, provider, () => response);
    assert.equal(result.status, 'gap');
    assert.ok(result.reason);
  }
});

test('exact shape is passed through and checked against physical piece data', () => {
  const lookupShape = pieces => lookup({...query, shape: 'sphere'}, provider, (_, args) => {
    assert.equal(args[args.indexOf('--shape') + 1], 'sphere');
    return {status: 0, stdout: JSON.stringify({...row, pieces})};
  });
  assert.equal(lookupShape([{physical: {shape: 'ring'}}]).status, 'gap');
  assert.equal(lookupShape([{physical: {shape: 'sphere'}}]).status, 'review');
});

test('a matching fact must identify the requested metric and origin, even among mixed claims', () => {
  const scoped = {...query,metric:'drive-speed',evidence:'unknown'};
  const hit = {...row,claims:[claim,{...claim,part:'fact',value:3}]};
  const value = {id:'drive-speed',fact:0,evidence:'unknown'};
  const search = tag => lookup(scoped,provider,(_,args) => {
    assert.deepEqual(args.slice(-6),['--metric','drive-speed','--evidence','unknown','--limit','5']);
    return {status:0,stdout:JSON.stringify({...hit,value_evidence:tag && [tag]})};
  });
  assert.deepEqual(search(value).examples[0].valueEvidence,[value]);
  for (const tag of [undefined,{...value,id:'shot-rate'},{...value,fact:1},{...value,evidence:'reported'}])
    assert.equal(search(tag).status,'gap');
  assert.throws(()=>lookup({...query,evidence:'all'},''),/evidence/);
});
