/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { VALIDITY, compileConceptBot, validateConceptBot, toSI } from '../scripts/concept-bot.mjs';

const load=async name=>JSON.parse(await readFile(new URL('../examples/concept-bots/'+name+'.json',import.meta.url)));
const turret=await load('turret-shooter'), fixed=await load('fixed-shooter'), placer=await load('front-intake-placer');
const edit=(doc,change)=>{const copy=structuredClone(doc);change(copy);return copy;};
const rejects=(doc,pattern)=>{assert.throws(()=>validateConceptBot(doc),pattern);assert.throws(()=>compileConceptBot(doc),pattern);};
const reorder=x=>x===null||typeof x!=='object'?x:Array.isArray(x)?x.map(reorder):
  Object.fromEntries(Object.keys(x).reverse().map(k=>[k,reorder(x[k])]));
const wrapped=x=>x!==null&&typeof x==='object'&&(Object.hasOwn(x,'label')&&Object.hasOwn(x,'unit')||Object.values(x).some(wrapped));

test('the three invented examples validate and compile to exact SI rehearsal records',()=>{
  for(const doc of [turret,fixed,placer])assert.equal(validateConceptBot(doc),doc);
  const record=compileConceptBot(turret);
  assert.match(record.concept.digest,/^[0-9a-f]{64}$/);
  assert.deepEqual({...record,concept:{...record.concept,digest:'x'}},{
    length:toSI(28,'body.frameLength','in'),width:toSI(28,'body.frameWidth','in'),
    height:toSI(24,'body.stowedHeight','in'),bumper:toSI(3,'body.bumper','in'),
    speed:toSI(180,'drive.topSpeed','in/s'),frameProfile:{kind:'rear-chamfer',shortSideFractions:[0.1,0.1]},
    concept:{id:'turret-shooter',digest:'x',
      drive:{type:'swerve',topSpeed:toSI(180,'drive.topSpeed','in/s'),strafeSpeed:toSI(180,'drive.topSpeed','in/s'),accel:toSI(250,'drive.accel','in/s2'),rotation:360},
      body:{frameLength:toSI(28,'body.frameLength','in'),frameWidth:toSI(28,'body.frameWidth','in'),
        bumper:toSI(3,'body.bumper','in'),stowedHeight:toSI(24,'body.stowedHeight','in'),
        maxHeight:toSI(30,'body.maxHeight','in'),maxReach:toSI(6,'body.maxReach','in'),
        bellyPackaging:'standard'},
      mass:null,
      inputs:[{id:'front-intake',face:'front',mount:'over-bumper',width:toSI(20,'inputs[].width','in'),extension:toSI(6,'inputs[].extension','in'),
        pieces:['tile'],headingTolerance:15,acquireHeight:{min:0,max:toSI(4,'inputs[].acquireHeight','in')},secondsPerPiece:0.5,requiresStop:false}],
      storage:{capacity:{tile:3},transferTime:0.75,bumperContainment:false},
      outputs:[{id:'shooter',face:'front',faces:['front'],kind:'ranged',pieces:['tile'],secondsPerPiece:0.4,requiresStop:false,successFraction:0.8,
        ranged:{releaseHeight:toSI(22,'outputs[].ranged.releaseHeight','in'),
          launchSpeed:{min:toSI(200,'outputs[].ranged.launchSpeed','in/s'),max:toSI(400,'outputs[].ranged.launchSpeed','in/s')},
          elevation:{min:20,max:60,slewDegS:90},turret:{minDeg:-90,maxDeg:90,slewDegS:360},aimTolerance:3,
          firesWhileMoving:{maxRobotSpeed:toSI(60,'outputs[].ranged.firesWhileMoving.maxRobotSpeed','in/s'),successFraction:0.6}}}],
      concurrency:{intakeWhileScoring:true}}});
  const still=compileConceptBot(fixed).concept.outputs[0].ranged;
  assert.deepEqual([still.elevation,still.turret],[{min:40,max:40,slewDegS:null},null]);
  const place=compileConceptBot(placer);
  assert.deepEqual(place.concept.outputs[0].place,{
    standOff:{min:toSI(2,'outputs[].place.standOff','in'),max:toSI(8,'outputs[].place.standOff','in')},
    headingTolerance:10,
    releaseHeight:{min:toSI(10,'outputs[].place.releaseHeight','in'),max:toSI(40,'outputs[].place.releaseHeight','in')},
  });
  assert.equal(place.concept.outputs[0].ranged,undefined);
  assert.equal(place.concept.mass.min,toSI(90,'mass','lb'));
  assert.equal(place.concept.mass.max,toSI(110,'mass','lb'));
  assert.equal(place.concept.mass.authoredUnit,'lb');
  for(const doc of [turret,fixed,placer])assert.equal(wrapped(compileConceptBot(doc)),false);
  assert.equal(compileConceptBot(edit(turret,d=>delete d.body.frameProfile)).frameProfile,undefined);
});

test('mixed imperial and metric per-quantity units normalize to exact SI',()=>{
  const mixed=edit(turret,d=>{
    d.inputs[0].width={value:500,unit:'mm',label:'assumed',basis:'Metric roller width.'};
    d.drive.topSpeed={value:15,unit:'ft/s',label:'assumed',basis:'Speed in ft/s.'};
    d.mass={min:40,max:50,unit:'kg',label:'assumed',basis:'Metric mass range.'};
  });
  const c=compileConceptBot(mixed);
  assert.equal(c.concept.inputs[0].width,0.5);
  assert.equal(c.concept.drive.topSpeed,4.572);
  assert.equal(c.concept.mass.min,40);
  assert.equal(c.concept.mass.max,50);
});

test('invalid concepts name the offending field',()=>{
  rejects(edit(turret,d=>delete d.drive.topSpeed),/drive\.topSpeed/);
  rejects(edit(turret,d=>{d.drive.type='hovercraft';}),/drive\.type/);
  rejects(edit(turret,d=>{d.drive.accel.label='guess';}),/drive\.accel\.label/);
  rejects(edit(turret,d=>{d.drive.accel.basis=' ';}),/drive\.accel\.basis/);
  rejects(edit(turret,d=>{d.drive.rotation=360;}),/drive\.rotation/);
  rejects(edit(turret,d=>{d.body.frameLength.unit='kg';}),/body\.frameLength\.unit/);
  rejects(edit(turret,d=>{Object.assign(d.outputs[0].ranged.launchSpeed,{min:400,max:200});}),/outputs\[0\]\.ranged\.launchSpeed.*min/);
  rejects(edit(turret,d=>{d.outputs[0].successFraction.value=1.5;}),/outputs\[0\]\.successFraction/);
  rejects(edit(turret,d=>{d.drive.topSpeed.value=600;}),/drive\.topSpeed/);
  rejects(edit(turret,d=>{d.storage.capacity.tile.value=2.5;}),/storage\.capacity\.tile/);
  assert.equal(compileConceptBot(edit(turret,d=>{d.storage.capacity.tile.value=70;})).concept.storage.capacity.tile,70);
  assert.equal(compileConceptBot(edit(turret,d=>{d.storage.capacity.tile.value=200;})).concept.storage.capacity.tile,200);
  rejects(edit(turret,d=>{d.storage.capacity.tile.value=201;}),/storage\.capacity\.tile/);
  rejects(edit(turret,d=>delete d.storage.capacity.tile),/storage\.capacity/);
  rejects(edit(turret,d=>{d.outputs[0].pieces.push('disc');}),/storage\.capacity\.disc.*outputs\[0\]/);
  rejects(edit(turret,d=>{d.inputs[0].face='top';}),/inputs\[0\]\.face/);
  rejects(edit(turret,d=>{d.outputs[0].id='front-intake';}),/outputs\[0\]\.id/);
  rejects(edit(turret,d=>delete d.outputs[0].ranged.elevationSlew),/outputs\[0\]\.ranged\.elevationSlew/);
  rejects(edit(turret,d=>delete d.outputs[0].ranged.turretSlew),/outputs\[0\]\.ranged\.turretSlew/);
  rejects(edit(turret,d=>{d.schema='agent-frc/concept-bot@1';}),/schema/);
  rejects(edit(turret,d=>{d.outputs[0].requiresStop=true;}),/outputs\[0\]\.ranged\.firesWhileMoving: an output that requiresStop cannot fire while moving/);
  assert.equal(validateConceptBot(edit(turret,d=>{d.outputs[0].requiresStop=true;delete d.outputs[0].ranged.firesWhileMoving;})).outputs[0].requiresStop,true);
  rejects(edit(turret,d=>{d.defaultsApplied=['mass'];}),/defaultsApplied/);
  assert.ok(Object.isFrozen(VALIDITY));
  assert.ok(Object.values(VALIDITY).every(([lo,hi])=>Number.isFinite(lo)&&Number.isFinite(hi)&&lo<=hi));
});

test('the concept digest covers the source file: stable across key order, changed by content',()=>{
  const digest=doc=>compileConceptBot(doc).concept.digest;
  assert.equal(digest(reorder(turret)),digest(turret));
  assert.notEqual(digest(edit(fixed,d=>{d.mass={min:75,max:95,unit:'lb',label:'assumed',basis:'Student estimate.'};})),digest(fixed));
  assert.notEqual(digest(fixed),digest(turret));
  assert.notEqual(digest(edit(turret,d=>{d.drive.topSpeed.basis+=' Revised.';})),digest(turret));
});

test('optional endgame block validates, compiles, and rejects invalid fields',()=>{
  const withEndgame=edit(turret,d=>{
    d.endgame={targetKey:'thing.support-bar',climbTime:{value:2.5,unit:'s',label:'assumed',basis:'Bench hoist estimate.'},
      reachHeight:{value:29,unit:'in',label:'assumed',basis:'Hook reaches low bar.'}};
  });
  assert.equal(validateConceptBot(withEndgame),withEndgame);
  assert.deepEqual(compileConceptBot(withEndgame).concept.endgame,{
    enabled:true,target:'thing.support-bar',climbTime:2.5,reachHeight:toSI(29,'endgame.reachHeight','in'),
  });
  assert.equal(compileConceptBot(turret).concept.endgame,undefined);
  rejects(edit(withEndgame,d=>{d.endgame.climbTime.value=0;}),/endgame\.climbTime/);
});

test('staged multi-level and auto-period endgame fields validate, normalize, and enforce maxHeight reach compliance',()=>{
  const staged=edit(turret,d=>{
    d.endgame={
      targetKey:'thing.high-support blue 1',
      climbTime:{value:4.5,unit:'s',label:'assumed',basis:'Multi-stage hoist.'},
      reachHeight:{value:29,unit:'in',label:'assumed',basis:'Staged reach within frame ceiling.'},
      liftHeight:{value:48,unit:'in',label:'assumed',basis:'Total elevated hoist across stages.'},
      periods:['BOTH'],
      unlatchAfterAuto:true,
      multiStage:true,
      maxStages:3,
    };
  });
  assert.equal(validateConceptBot(staged),staged);
  const compiled=compileConceptBot(staged);
  assert.deepEqual(compiled.concept.endgame,{
    enabled:true,
    target:'thing.high-support blue 1',
    climbTime:4.5,
    reachHeight:toSI(29,'endgame.reachHeight','in'),
    liftHeight:toSI(48,'endgame.liftHeight','in'),
    periods:['AUTO','TELEOP'],
    unlatchAfterAuto:true,
    multiStage:true,
    maxStages:3,
  });
  // Failing control: reachHeight exceeding body.maxHeight (30 in / 0.762 m) must be rejected.
  rejects(edit(staged,d=>{d.endgame.reachHeight={value:36,unit:'in',label:'assumed',basis:'Over-height hook.'};}),/endgame\.reachHeight: must not exceed body\.maxHeight/);
  rejects(edit(staged,d=>{d.endgame.periods=['INVALID'];}) ,/endgame\.periods/);
  rejects(edit(staged,d=>{d.endgame.maxStages=0;}),/endgame\.maxStages/);
});

test('storage.expandedHeight, storage.expandedReach, and inputs[].mount validate, default, and enforce bounds',()=>{
  const expanded=edit(turret,d=>{
    d.body.maxHeight={value:40,unit:'in',label:'assumed',basis:'Frame ceiling.'};
    d.body.maxReach={value:12,unit:'in',label:'assumed',basis:'Max reach rule.'};
    d.storage.expandedHeight={value:36,unit:'in',label:'assumed',basis:'Deployable hopper collar.'};
    d.storage.expandedReach={value:8,unit:'in',label:'assumed',basis:'Netted front expansion.'};
    d.inputs[0].extension={value:2,unit:'in',label:'assumed',basis:'Recessed inside bumper.'};
    d.inputs[0].mount='under-bumper';
  });
  assert.equal(validateConceptBot(expanded),expanded);
  const c=compileConceptBot(expanded);
  assert.equal(c.concept.storage.expandedHeight,toSI(36,'storage.expandedHeight','in'));
  assert.equal(c.concept.storage.expandedReach,toSI(8,'storage.expandedReach','in'));
  assert.equal(c.concept.inputs[0].mount,'under-bumper');

  // Default mount is under-bumper when extension === 0, over-bumper when extension > 0.
  const zeroExt=edit(turret,d=>{d.inputs[0].extension={value:0,unit:'in',label:'assumed',basis:'Flush inside frame.'};});
  assert.equal(compileConceptBot(zeroExt).concept.inputs[0].mount,'under-bumper');
  assert.equal(compileConceptBot(turret).concept.inputs[0].mount,'over-bumper');

  // Failing controls: bounds and under-bumper extension > body.bumper.
  rejects(edit(expanded,d=>{d.storage.expandedHeight={value:20,unit:'in',label:'assumed',basis:'Below stowed.'};}),/storage\.expandedHeight: must be at least body\.stowedHeight/);
  rejects(edit(expanded,d=>{d.storage.expandedHeight={value:44,unit:'in',label:'assumed',basis:'Above maxHeight.'};}),/storage\.expandedHeight: must not exceed body\.maxHeight/);
  rejects(edit(expanded,d=>{d.storage.expandedReach={value:14,unit:'in',label:'assumed',basis:'Above maxReach.'};}),/storage\.expandedReach: must not exceed body\.maxReach/);
  rejects(edit(expanded,d=>{d.storage.expandedReach={value:-1,unit:'in',label:'assumed',basis:'Negative reach.'};}),/storage\.expandedReach/);
  rejects(edit(expanded,d=>{d.inputs[0].extension={value:4,unit:'in',label:'assumed',basis:'Too far for bumper.'};}),/inputs\[0\]\.mount.*"under-bumper"/);
  rejects(edit(expanded,d=>{d.inputs[0].extension={value:2,max:4,min:1,unit:'in',label:'assumed',basis:'Upper bound exceeds bumper.'};}),/inputs\[0\]\.mount.*"under-bumper"/);
  rejects(edit(expanded,d=>{d.inputs[0].mount='side-bumper';}),/inputs\[0\]\.mount/);
});
