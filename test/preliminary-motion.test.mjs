/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {requirements,lookup} from '../scripts/preliminary-motion.mjs';

const provider = resolve('synthetic provider.py');
const base = {basis:'Assumed stroke, concept B',before:9000};
const lift = {...base,motion:'lift',travelM:0.72,travelTolM:0.02};
const launch = {...base,motion:'launch',rangeM:3.25,rangeTolM:0.25};
const fact = {part:'fact',basis:'team',text:'Travel',unit:'mm',value:720,sources:['https://example.org/test']};
const obs = {metric:'lift-travel',value_si_or_deg:0.72,endpoint_or_bound:false,fact};
const example = {id:'8999-demo/test',season:8999,page:'https://example.org/demo',type:'slide',type_ids:['slide'],
  pieces:[],evidence:{grade:'C'},grade_facts:[fact],reported:{'lift-travel':[obs]},
  comparison:{'lift-travel':{status:'near',gap_si_or_deg:0,nearest:obs}}};
const empty = {near:[],partial:[],outside:[],context:[]};
const report = {...requirements(lift),model:{},precedents:{...empty,near:[example]}};
const response = value => ({status:0,stdout:JSON.stringify(value)});

test('blockout and cycle calculation reach the provider in SI and retain their sources',t => {
  const dir = mkdtempSync(resolve(tmpdir(),'synthetic-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  writeFileSync(resolve(dir,'design.json'), JSON.stringify({parameters:{strokeMm:720,extendMs:600}}));
  const travelM = {file:'design.json',path:['parameters','strokeMm'],unit:'mm'};
  const timeS = {file:'design.json',path:['parameters','extendMs'],unit:'ms'};
  const plan = requirements({...lift,travelM,timeS,timeTolS:0.05},dir);
  assert.deepEqual(plan.request,requirements({...lift,timeS:0.6,timeTolS:0.05}).request);
  const result = lookup(plan,provider,(cmd,args) => {
    assert.equal(cmd,'python');
    assert.deepEqual(args.slice(args.indexOf(provider)),[provider,'motion','lift','--before','9000','--limit','3',
      '--travel-m','0.72','--travel-tol-m','0.02','--time-s','0.6','--time-tol-s','0.05','--json']);
    return response({...plan,precedents:empty,model:{assumptions:'Straight stroke',mean_speed_m_s:1.2}});
  });
  assert.equal(result.model.mean_speed_m_s,1.2);
  assert.equal(result.status,'gap');
  assert.deepEqual(result.input.travelM,travelM);
  for (const invalid of [{unit:'m'},{path:['missingMm']},{file:resolve(dir,'design.json')}]) {
    assert.throws(() => requirements({...lift,travelM:{...travelM,...invalid}},dir));
  }
});

test('reject missing tolerances, wrong units, invalid bounds and incomplete constraints',() => {
  for (const invalid of [{...base,motion:'lift',travelM:1},{...lift,timeTolS:1},{...lift,travelM:null},
    {...lift,travelM:'1 m'},{...lift,travelTolM:-1},{...launch,speedMS:4},{...launch,angleDeg:[60,30]},
    {...launch,entryDeg:[0,40]},{...launch,releaseM:1},{...launch,rangeM:Infinity},
    {...lift,before:0},{...lift,limit:0},{...lift,provider:'local.py'}]) assert.throws(() => requirements(invalid));
});

test('launch passes signed bands and keeps infeasibility separate from historical evidence',() => {
  const plan = requirements({...launch,limit:2,shape:'sphere',releaseM:0,heightM:2,angleDeg:[-5,45],
    entryDeg:[5,60],speedMS:7,speedTolMS:0,maxSpeedMS:3});
  const model = {status:'no ideal solution within constraints',samples:[],assumptions:'Ideal'};
  const result = lookup(plan,provider,(_,args) => {
    assert.deepEqual(args.slice(args.indexOf('--angle-deg')),['--angle-deg','-5','45','--entry-deg','5','60',
      '--speed-m-s','7','--speed-tol-m-s','0','--max-speed-m-s','3','--json']);
    return response({...plan,model,precedents:empty});
  });
  assert.deepEqual(result.model,model);
  assert.equal(result.status,'gap');
  assert.match(result.prototype,/release/);
});

test('a cited direct comparison is reviewable, never an approval',() => {
  const result = lookup(requirements(lift),provider,() => response(report));
  assert.equal(result.status,'review');
  assert.deepEqual(result.precedents.near,[example]);
  assert.match(result.decision,/Student/);
});

test('reject leaked seasons, unsupported comparisons, wrong units and unsafe or missing citations',() => {
  for (const change of [r => r.season=9000,r => r.id='9000-demo/test',r => r.page='file:///demo',
    r => r.grade_facts=[],r => r.grade_facts[0].sources=['javascript:alert(1)'],r => r.evidence.grade='D',
    r => r.reported['lift-travel'][0].fact.unit='ft',r => r.comparison['lift-travel'].status='unknown',
    r => r.comparison['lift-travel'].gap_si_or_deg=1]) {
    const bad = structuredClone(report);
    change(bad.precedents.near[0]);
    assert.deepEqual(lookup(requirements(lift),provider,() => response(bad)).precedents,{});
  }
});

test('missing, relative, unavailable, malformed or mismatched providers leave an explicit gap',() => {
  for (const path of ['', 'local.py']) assert.equal(lookup(requirements(lift),path,assert.fail).status,'gap');
  for (const child of [{status:1},{status:0,stdout:'bad'},response({...report,targets:{}})]) {
    const result = lookup(requirements(lift),provider,() => child);
    assert.equal(result.status,'gap');
    assert.match(result.prototype,/loaded/);
  }
});

test('stroke-only assumptions survive empty history and mixed evidence never supplies a nearest point', () => {
  const plan = requirements({...lift,evidence:'observed'});
  const value = {...obs,evidence:'observed'};
  const hit = {...example,reported:{'lift-travel':[value]},
    comparison:{'lift-travel':{...example.comparison['lift-travel'],nearest:value}}};
  const lookupRows = rows => lookup(plan,provider,(_,args) => {
    assert.equal(args[args.indexOf('--evidence')+1],'observed');
    return response({...plan,model:{assumptions:'Stroke only.'},precedents:{...empty,near:rows}});
  });
  assert.equal(lookupRows([hit]).status,'review');
  assert.equal(lookupRows([]).model.assumptions,'Stroke only.');
  for (const samples of [[],[value,obs],[value,{...value,evidence:'reported'}]])
    assert.equal(lookupRows([{...hit,reported:{'lift-travel':samples}}]).status,'gap');
  assert.equal(lookup(plan,provider,()=>response(report)).status,'gap');
  assert.throws(()=>requirements({...lift,evidence:'A'}),/evidence/);
});
