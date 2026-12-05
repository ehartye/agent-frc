/** @lane merge
 * @subject scripts/kickoff.mjs
 * @subject scripts/kickoff-window.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {analyzeWindow} from '../scripts/kickoff-window.mjs';

const kickoff = fileURLToPath(new URL('../scripts/kickoff.mjs', import.meta.url));
test('the real Kickoff command refuses a retired rules profile before any input is opened', () => {
  const run=spawnSync(process.execPath,[kickoff,'--profile','retired.json','--model-output','retired-copy.json'],{encoding:'utf8'});
  assert.equal(run.status,2);
  assert.match(run.stderr,/kernel season at Kickoff.*--scenario/);
});

test('screen rate, deadline, supply, points and limited slots independently',()=>{
  const trial={stock:25,opening:25,incoming:0,goal:25,window:5,cycle:.25,arrival:0,setup:0,travel:0,points:3,cap:null};
  const initial=analyzeWindow(trial);
  assert.equal(initial.rate,5);
  assert.equal(initial.delivered,20);
  assert.equal(initial.attainable,false);
  assert.equal(analyzeWindow({...trial,cycle:.20}).attainable,true);
  const late=analyzeWindow({...trial,opening:5,incoming:20,arrival:4,cycle:.20});
  assert.equal(late.rate,20);
  assert.equal(late.delivered,10);
  assert.equal(analyzeWindow({...trial,cap:6}).points,18);
  assert.equal(analyzeWindow({...trial,travel:5}).delivered,0);
  assert.equal(analyzeWindow({...trial,opening:0,incoming:25,arrival:5}).rate,Infinity);
  assert.throws(()=>analyzeWindow({...trial,incoming:1}));
  assert.throws(()=>analyzeWindow({...trial,cycle:0}));
});

test('one-at-a-time shuttle budgets every loaded leg and empty return',()=>{
  const trial={stock:4,opening:4,incoming:0,arrival:0,goal:3,window:15,cycle:1.5,setup:1,travel:2.4,points:2,cap:null};
  assert.equal(analyzeWindow({...trial,delivery:'staged'}).delivered,4);
  const shuttle=analyzeWindow({...trial,delivery:'shuttle'});
  assert.equal(shuttle.delivered,2);
  assert.equal(shuttle.outboundLegs,3);
  assert.equal(shuttle.returnLegs,2);
  assert.equal(analyzeWindow({...trial,delivery:'shuttle',opening:0,incoming:4,arrival:14}).delivered,0);
  assert.equal(analyzeWindow({...trial,delivery:'shuttle',travel:2,returnTravel:1,window:13.5}).delivered,3);
});
