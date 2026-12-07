/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import * as tournament from '../scripts/concept-tournament.mjs';
import {sweepableQuantities} from '../scripts/concept-study.mjs';

const read=rel=>JSON.parse(readFileSync(new URL(rel,import.meta.url),'utf8'));

// A hand-built tournament with known margins: three base candidates over two contexts, and one-at-a-time variants.
// A: 8, 6 (mean 7, worst 6). B: 10, 4 (mean 7, worst 4), heavier and with more features. C: 2, 0 (mean 1), lightest.
const transfer='/storage/transferTime/value',speed='/drive/topSpeed/value';
function fixture(label='assumed'){
  const margins={A:[8,6],B:[10,4],C:[2,0],
    ['A@'+transfer+'=0.5']:[9,9],['A@'+transfer+'=0.75']:[8,8],['A@'+transfer+'=1.25']:[6.5,6.5],['A@'+transfer+'=1.5']:[5,5],
    ['C@'+speed+'=2']:[7.5,7.5]};
  const contexts=[{id:'one'},{id:'two'}];
  const cells=Object.entries(margins).flatMap(([role,m])=>contexts.map((c,i)=>({role,context:c.id,margin:m[i]})));
  const variant=(baseRole,pointer,value,status='ok')=>({id:baseRole+'@'+pointer+'='+value,baseRole,pointer,value,status,
    ...(status==='ok'?{}:{error:'outside its validity range'})});
  return {
    baseRoles:[{id:'A'},{id:'B'},{id:'C'}],contexts,cells,
    axes:[{baseRole:'A',pointer:transfer,label,base:1,values:[0.5,0.75,1,1.25,1.5]},
      {baseRole:'C',pointer:speed,label,base:1,values:[0.5,1,2]}],
    variants:[variant('A',transfer,0.5),variant('A',transfer,0.75),variant('A',transfer,1.25),variant('A',transfer,1.5),
      variant('C',speed,0.5,'invalid'),variant('C',speed,2)],
    signals:{
      A:{massLbMax:100,inputPorts:1,outputPorts:1,ranged:false,turret:false,adjustableElevation:false,firesWhileMoving:false,assumedShare:0.5},
      B:{massLbMax:120,inputPorts:1,outputPorts:1,ranged:true,turret:true,adjustableElevation:true,firesWhileMoving:true,assumedShare:0.9},
      C:{massLbMax:80,inputPorts:1,outputPorts:1,ranged:false,turret:false,adjustableElevation:false,firesWhileMoving:false,assumedShare:0.5}}
  };
}

test('ranking orders base candidates by mean, then worst margin, with base-only regret, cost signals and Pareto flags',()=>{
  const result=tournament.analyzeTournament(fixture());
  assert.deepEqual(result.ranking.map(r=>[r.id,r.rank,r.meanMargin,r.worstMargin,r.maximumRegret]),
    [['A',1,7,6,2],['B',2,7,4,2],['C',3,1,0,8]]);
  assert.equal(result.leaderDecidedBy,'worstMargin');
  assert.deepEqual(result.ranking.map(r=>[r.id,r.featureCount,r.pareto]),[['A',2,true],['B',5,false],['C',2,true]]);
  assert.deepEqual(result.ranking.find(r=>r.id==='B').costSignals,fixture().signals.B);
  assert.deepEqual(result.invalidVariants,[{id:'C@'+speed+'=0.5',baseRole:'C',pointer:speed,value:0.5,error:'outside its validity range'}]);
});

test('fragility lists each assumed variant that would change the leader; the same sweep of observed values is not fragile',()=>{
  const fragile=tournament.analyzeTournament(fixture()).fragility;
  assert.equal(fragile.fragile,true);
  assert.deepEqual(fragile.flips,[
    {variant:'A@'+transfer+'=1.25',pointer:transfer,value:1.25,newLeader:'B'},
    {variant:'A@'+transfer+'=1.5',pointer:transfer,value:1.5,newLeader:'B'},
    {variant:'C@'+speed+'=2',pointer:speed,value:2,newLeader:'C'}]);
  assert.deepEqual(tournament.analyzeTournament(fixture('observed')).fragility,{fragile:false,flips:[]});
});

test('a competitive range ends at a found break-even on one side and the sweep end on the other, held at base',()=>{
  const ranges=tournament.analyzeTournament(fixture()).competitiveRanges;
  const leader=ranges.find(r=>r.role==='A'&&r.pointer===transfer);
  assert.equal(leader.runnerUp,'B');
  assert.deepEqual(leader.range,[0.5,1]);
  assert.deepEqual(leader.breakEven,{low:null,high:1.25});
  assert.equal(leader.heldAtBase,true);
  assert.match(leader.statement,/held at their base values/);
  // C is not competitive at its base value; it reports where it would overtake the leader. Its invalid value is not played.
  const trailing=ranges.find(r=>r.role==='C'&&r.pointer===speed);
  assert.equal(trailing.runnerUp,'A');
  assert.equal(trailing.range,null);
  assert.deepEqual(trailing.overtakes,{low:null,high:2});
  assert.deepEqual(trailing.margins.map(m=>m.value),[1,2]);
});

test('every sweepable quantity has a fixed better direction',()=>{
  const higher=['topSpeed','accel','rotation','successFraction','capacity'],lower=['secondsPerPiece','transferTime','climbTime'];
  for(const id of ['turret-shooter','fixed-shooter','front-intake-placer'])
    for(const {pointer} of sweepableQuantities(read('../examples/concept-bots/'+id+'.json'))){
      const field=pointer.includes('/capacity/')?'capacity':pointer.split('/').at(-2);
      assert.equal(tournament.betterDirection(pointer),higher.includes(field)?'higher':lower.includes(field)?'lower':'unlisted',pointer);
    }
  assert.equal(tournament.betterDirection('/endgame/climbTime/value'),'lower');
  assert.throws(()=>tournament.betterDirection('/body/frameLength/value'),/frameLength/);
});

test('the tournament refuses a legacy profile study before writing results', async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'concept-tournament-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const study=path.join(dir,'study.json'), output=path.join(dir,'result.json'), errors=[];
  writeFileSync(study,JSON.stringify({schema:'agent-frc/alliance-study@1',profile:{file:'old.json'}}));
  assert.equal(await tournament.main([study,'--out',output],{error:message=>errors.push(message)}),2);
  assert.match(errors.join(' '),/native Strategy role demand/);
  assert.equal(existsSync(output),false);
});
