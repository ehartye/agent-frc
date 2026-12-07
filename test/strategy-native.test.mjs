/** @lane merge */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {digest} from '../scripts/study-evidence.mjs';

const strategy = fileURLToPath(new URL('../scripts/strategy-lab.mjs', import.meta.url));
const handoff = fileURLToPath(new URL('../scripts/role-handoff.mjs', import.meta.url));
const revision = 'a'.repeat(40);
const selection = {level:'QUALIFICATION',events:[]};
const target = 'thing.opening blue 1';
const stock = 'thing.stock none 1';
const flight = {
  label:'Release',at:[0,0],notBefore:.25,operation:'attempt',station:target,
  launch:{heightM:.6,velocityMPerS:[2,0,0],
    uncertainty:{draw:'release',successFraction:.5,missVelocityMPerS:[0,0,0]}}
};
const acquire = {label:'Pick up',at:[0,0],notBefore:.05,operation:'acquire',station:stock};
const recover = {...acquire,label:'Recover',notBefore:.8};
const roles = [
  {id:'deliver',basis:'Release and check the remaining stock',program:[acquire,flight,recover]},
  {id:'hold',basis:'Hold the starting piece',program:[acquire]}
];
const contexts = ['near','far'].map(id => ({id,scenario:id+'.json',slot:1,basis:'Invented starting position'}));
const samples = [{id:'low',draws:{release:.25}},{id:'high',draws:{release:.75}}];
const study = {schema:'agent-frc/alliance-study@1',id:'stock-at-the-opening',side:'blue',kernelRevision:revision,roles,contexts,samples};
const boundary = [[-3,-2],[3,-2],[3,2],[-3,2]];

function input(context) {
  const focal = {alliance:'BLUE',slot:1,start:[0,0],heading:0,program:[]};
  const partner = {alliance:'RED',slot:1,start:[-2,context.id==='near'?0:1],heading:0,program:[]};
  const scenario = {
    id:context.id,ground:'thing.floor none 1',supplies:[{key:stock,positions:[[.48,0]]}],
    obstacles:[],targets:[target],observations:[],robots:[focal,partner],
    body:{length:.6,width:.55,height:.5,speed:2,bumper:0,bumperBand:[.1,.2],
      capacity:1,intake:{widthM:.5,extensionM:.1}}
  };
  return {
    context,
    input:{scenario,provenance:{revision},selection,game:{season:'invented'},gameName:'Invented opening',
      bindings:{alliances:2,slots:1,phases:[{name:'period.play',start:0,end:2,control:'DRIVER'}],passages:{},
        matchPointTests:[{reading:null,tests:['ach.delivery']}],
        supplies:[{key:stock,piece:'piece.orb',count:1,alliance:null}],
        pieces:{'piece.orb':{radius:.1,mass:.2}},
        items:{
          [stock]:{pieces:[{plan:[[-.2,-.4],[.65,-.4],[.65,.4],[-.2,.4]]}]},
          [target]:{kind:'OPENING',outline:[[.3,-.3,.1],[.3,.3,.1],[.3,.3,.9],[.3,-.3,.9]],through:[1,0,0]}
        }},
      geometry:{boundary}},
    alternatives:roles.map(role=>({...scenario,robots:[{...focal,program:role.program},partner]}))
  };
}

function cappedReferee(undecidedTest) {
  let builds=0;
  return {get builds(){return builds;},referee(){
    builds++;
    return {begin(options){
      assert.deepEqual(options,selection);
      const crossings=[];
      return {
        observationSchedule:()=>({times:[0,2],horizon:2,readings:[{reading:null,match_end:2}]}),
        step(snapshot){
          crossings.push(...(snapshot.events??[]));
          return {readings:[{reading:null,changes:[],violations:[]}]};
        },
        end(){
          return {readings:[{reading:null,credits:crossings.map(event=>({event})),
            events:crossings.map(event=>({...event,credited:['ach.delivery','ach.also-placed']})),
            undecided:undecidedTest?[{test:undecidedTest,holder:'BLUE'}]:[],
            score:{complete:true,alliances:{BLUE:{match_points:{si:0}},RED:{match_points:{si:0}}}}}]};
        }
      };
    }};
  }};
}

test('the normal Strategy command budgets every sample before opening a comparison view', () => {
  const dir=mkdtempSync(path.join(tmpdir(),'frc-strategy-budget-'));
  try {
    const file=path.join(dir,'study.json');
    writeFileSync(file,JSON.stringify(study));
    const result=spawnSync(process.execPath,[strategy,'--study',file,'--out','result.json','--html','report.html','--max-matches','7'],
      {encoding:'utf8',cwd:dir});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/8 matches.*7/);
    assert.doesNotMatch(result.stderr,/ENOENT/);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});

test('the Strategy view requires a distinct report and project-owned comparison', () => {
  const folder=mkdtempSync(path.join(tmpdir(),'frc-strategy-project-'));
  try {
    const file=path.join(folder,'study.json');
    const project=mkdtempSync(path.join(folder,'project-'));
    writeFileSync(file,JSON.stringify(study));
    for(const [out,report,problem] of [
      ['../comparison.json','guide.html',/comparison.*inside the project root/i],
      ['result.json','result.json',/distinct.*comparison.*report/i]
    ]) {
      const result=spawnSync(process.execPath,[strategy,'--study',file,'--out',out,'--html',report],
        {encoding:'utf8',cwd:project});
      assert.equal(result.status,1);
      assert.match(result.stderr,problem);
    }
  } finally {
    rmSync(folder,{recursive:true,force:true});
  }
});

test('common draws select physical releases, including zero and certain modeled success', async () => {
  const {sampledScenario}=await import('../scripts/strategy-native.mjs');
  const scenario=input(contexts[0]).alternatives[0];
  const velocity=(variant, sample)=>sampledScenario(variant,sample).robots[0].program[1].launch.velocityMPerS;
  assert.deepEqual(velocity(scenario,samples[0]),[2,0,0]);
  assert.deepEqual(velocity(scenario,samples[1]),[0,0,0]);
  for(const [probability,expected] of [[0,[0,0,0]],[1,[2,0,0]]]){
    const variant=structuredClone(scenario);
    variant.robots[0].program[1].launch.uncertainty.successFraction=probability;
    for(const sample of samples)assert.deepEqual(velocity(variant,sample),expected);
  }
  assert.throws(()=>velocity(scenario,{id:'missing',draws:{}}),/release/);
  assert.deepEqual(scenario.robots[0].program[1],flight);
});

test('a miss can return stock for another pickup, and a referee occurrence does not guarantee paid points', async () => {
  const {playNativeComparison}=await import('../scripts/strategy-native.mjs');
  const game=cappedReferee();
  const result=playNativeComparison(study,contexts.map(input),game,{full:true});
  assert.equal(game.builds,1);
  const cell=result.cells.find(row=>row.context==='near'&&row.role==='deliver');
  const [on,off]=cell.trials;
  const acquisitions=trial=>trial.match.motion.events.filter(event=>event.operation==='acquire').map(event=>event.piece);
  assert.equal(acquisitions(on).length,1);
  assert.deepEqual(acquisitions(off),[acquisitions(on)[0],acquisitions(on)[0]]);
  assert.equal(on.match.frames.flatMap(frame=>frame.events??[]).length,1);
  assert.equal(off.match.frames.flatMap(frame=>frame.events??[]).length,0);
  assert.equal(on.match.referee.readings[0].credits.length,1);
  assert.equal(cell.score.blue,0);
  assert.equal(cell.contribution.status,'open');
});

test('an undecided match-point test keeps the decision open while other undecided findings remain in the receipt', async () => {
  const {playNativeComparison}=await import('../scripts/strategy-native.mjs');
  const open=playNativeComparison(study,contexts.map(input),cappedReferee('ach.delivery'));
  assert.equal(open.status,'open');
  assert.equal(open.maximin,undefined);
  for(const {trials} of open.cells)for(const trial of trials) {
    assert.equal(trial.score.blue,0);
    assert.deepEqual(trial.scoringOpen,[{test:'ach.delivery',holder:'BLUE'}]);
  }
  const other=playNativeComparison(study,contexts.map(input),cappedReferee('limit.service'));
  assert.equal(other.status,'complete');
  assert.deepEqual(other.cells[0].trials[0].match.referee.readings[0].undecided,[{test:'limit.service',holder:'BLUE'}]);
});

test('a compound entry closes the qualified prefix without exporting a terminal score', async () => {
  const {playNativeComparison}=await import('../scripts/strategy-native.mjs');
  const {deriveNativeRoleDemand}=await import('../scripts/role-handoff.mjs');
  const prepared=contexts.map(input);
  for(const {input:{bindings}} of prepared) bindings.passages[target]=['thing.detector'];
  const comparison=playNativeComparison(study,prepared,cappedReferee(),{full:true});
  const cell=comparison.cells.find(row=>row.context==='near'&&row.role==='deliver');
  const [prefix,miss]=cell.trials;
  assert.equal(comparison.status,'open');
  assert.equal(cell.score,null);
  assert.equal(prefix.status,'open');
  assert.equal(prefix.score,null);
  const {match}=prefix, last=match.frames.at(-1);
  assert.equal(match.observationHorizon,2);
  assert.equal(match.observationEnd,last.t);
  assert.equal(match.motionEnd,last.t);
  assert.equal(match.referee,null);
  assert.ok(last.t<match.observationHorizon);
  assert.equal(last.events[0].key,target);
  assert.equal(last.events[0].direction,'FORWARD');
  const piece=last.events[0].piece;
  assert.ok(Math.abs(last.pieces[piece].at[0]-.3)<1e-9);
  assert.equal(last.pieces[piece].holder,undefined);
  assert.ok(match.frames.every(frame=>frame.pieces?.[piece]!==null));
  assert.match(prefix.physicalOpen[0].reason,/Downstream detection/);
  assert.equal(miss.status,'complete');
  assert.equal(miss.match.observationEnd,miss.match.observationHorizon);
  assert.equal(miss.match.referee.readings[0].score.complete,true);

  const demand=deriveNativeRoleDemand({schema:'agent-frc/role-selection@2',context:'near',role:'deliver',sample:'low',
    phase:'period.play',station:target},()=>comparison);
  assert.equal(demand.status,'open');
  assert.equal(demand.observedPieces,null);
  assert.equal(demand.observedPerSecond,null);
  assert.equal(demand.alliancePoints.score,null);
});

test('native role handoff keeps focal occurrences, complete-trial alliance points and open decisions distinct', async () => {
  const {playNativeComparison}=await import('../scripts/strategy-native.mjs');
  const comparison=playNativeComparison(study,contexts.map(input),cappedReferee());
  const dir=mkdtempSync(path.join(tmpdir(),'frc-role-handoff-'));
  const base={schema:'agent-frc/role-selection@2',role:'deliver',context:'near',sample:'low',
    phase:'period.play',station:target};
  const run=(result, choice={}, expected=0)=>{
    const evidence=JSON.stringify(result);
    writeFileSync(path.join(dir,'comparison.json'),evidence);
    writeFileSync(path.join(dir,'selection.json'),JSON.stringify({
      ...base,...choice,comparison:{path:'comparison.json',sha256:digest(evidence)}
    }));
    const proc=spawnSync(process.execPath,[handoff,'selection.json','.'],{cwd:dir,encoding:'utf8'});
    assert.equal(proc.status,expected,proc.stderr);
    return expected?proc.stderr:JSON.parse(proc.stdout);
  };
  try {
    const report=run(comparison);
    const candidate=comparison.cells.find(cell=>cell.role==='deliver'&&cell.context==='near');
    const native=candidate.trials[0].match.referee.readings[0].events[0];
    assert.equal(report.schema,'agent-frc/role-demand@2');
    assert.equal(report.status,'observed-opportunity');
    assert.deepEqual(report.identity,{role:'deliver',context:'near',sample:'low',focalRobot:'B1',
      phase:'period.play',windowS:[0,2],matchWindowS:[0,2],station:target,outcome:'credited'});
    assert.equal(report.rules.kernelRevision,revision);
    assert.equal(report.rules.reading,null);
    assert.deepEqual(report.rules.eventContext,selection);
    assert.deepEqual(report.witnesses,[native]);
    assert.equal(report.observedPieces,1,'one passage even if multiple achievements were credited');
    assert.equal(report.observedPerSecond,.5);
    assert.equal(report.distinctPieces,1);
    assert.equal(report.requiredPieces,undefined,'a single replay never chooses a hardware requirement');
    assert.deepEqual(report.alliancePoints.score,{blue:0,red:0});
    assert.equal(report.focalPaidCredit.status,'open');

    const atStart=run(comparison,{windowS:[native.at,2]});
    const atCutoff=run(comparison,{windowS:[0,native.at]});
    assert.equal(atStart.observedPieces,1);
    assert.equal(atCutoff.observedPieces,0);
    assert.equal(atCutoff.status,'open');
    const pickup=run(comparison,{station:stock,sample:'high'});
    assert.equal(pickup.identity.outcome,'acquired');
    assert.equal(pickup.observedPieces,2);
    assert.equal(pickup.distinctPieces,1);

    const rejected=structuredClone(comparison);
    rejected.cells.find(cell=>cell.role==='deliver'&&cell.context==='near')
      .trials[0].match.referee.readings[0].events[0].credited=[];
    assert.equal(run(rejected).observedPieces,0,'the same physical passage has no attributed occurrence');
    const partner=structuredClone(comparison);
    partner.cells.find(cell=>cell.role==='deliver'&&cell.context==='near')
      .trials[0].match.referee.readings[0].events[0].robot='R1';
    assert.equal(run(partner).observedPieces,0,'another robot does not establish the focal opportunity');

    const unresolved=playNativeComparison(study,contexts.map(input),cappedReferee('ach.delivery'));
    const open=run(unresolved);
    assert.equal(open.status,'open');
    assert.equal(open.observedPieces,1);
    assert.equal(open.alliancePoints.status,'open');
    assert.deepEqual(open.scoringOpen,[{test:'ach.delivery',holder:'BLUE'}]);
    const stationless=run(comparison,{station:null});
    assert.equal(stationless.status,'open');
    assert.equal(stationless.observedPieces,null);
    assert.match(stationless.next,/strategy narrative.*capability record/i);
    assert.match(stationless.comparisonTrace,/^\/cells\/\d+\/trials\/\d+$/);
    assert.match(run(comparison,{station:'thing.missing none 1'},1),/field copy/);
    assert.match(run(comparison,{windowS:[0,3]},1),/phase/);
    const wrongRevision=structuredClone(comparison);
    const wrongMatch=wrongRevision.cells.find(cell=>cell.role==='deliver'&&cell.context==='near').trials[0].match;
    wrongMatch.provenance={...wrongMatch.provenance,revision:'b'.repeat(40)};
    assert.match(run(wrongRevision,{},1),/revision/);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});
test('native concept ports change physical events while the focal program and peers stay matched', async () => {
  const {prepareConceptAlternatives}=await import('../scripts/concept-native.mjs');
  const {playNativeComparison}=await import('../scripts/strategy-native.mjs');
  const document=JSON.parse(readFileSync(new URL('../examples/concept-bots/fixed-shooter.json',import.meta.url),'utf8'));
  document.body.frameLength.value=12;
  document.body.bumper.value=1;
  const port=document.inputs[0];
  port.extension.value=10;
  port.pieces=['piece.orb'];
  port.secondsPerPiece.value=.05;
  port.acquireHeight.max=5;
  document.storage.capacity={'piece.orb':{...document.storage.capacity.tile,value:1}};
  document.storage.transferTime.value=.05;
  const output=document.outputs[0];
  output.pieces=port.pieces;
  output.requiresStop=true;
  output.successFraction.value=1;
  output.secondsPerPiece.value=.1;
  output.ranged.releaseHeight.value=24;
  output.ranged.launchSpeed.min=60;
  output.ranged.launchSpeed.max=90;
  output.ranged.elevation.min=0;
  output.ranged.elevation.max=0;
  delete output.ranged.firesWhileMoving;
  document.concurrency.intakeWhileScoring=false;
  const delayed=structuredClone(document);
  delayed.id='slow-output';
  delayed.outputs[0].secondsPerPiece.value=2;
  const documents=new Map([['prompt',document],['delayed',delayed]]);
  const candidates=[...documents.keys()].map(id=>({id,basis:'Compare candidate port timing'}));
  const program=[acquire,{...flight,launch:{heightM:.6,velocityMPerS:[2,0,0]}}];
  const demand={identity:{phase:'period.play',station:target,outcome:'credited',matchWindowS:[0,2]}};
  const compared={...study,roles:candidates,program,samples:[samples[0]]};
  const prepared=contexts.map(context=>{
    const launch=input(context);
    return {...launch,alternatives:prepareConceptAlternatives(launch.input,context,compared,documents,demand)};
  });
  const cells=playNativeComparison(compared,prepared,cappedReferee()).cells;
  for(const context of contexts){
    const [prompt,slow]=cells.filter(cell=>cell.context===context.id).map(cell=>cell.trials[0].match);
    assert.equal(prompt.motion.events.filter(row=>row.operation==='acquire').length,1);
    assert.equal(slow.motion.events.filter(row=>row.operation==='acquire').length,1);
    assert.equal(prompt.referee.readings[0].events.length,1);
    assert.equal(slow.referee.readings[0].events.length,0);
    assert.ok(prompt.motion.events.some(row=>row.operation==='attempt' && row.start[0]>0));
    assert.deepEqual(prepared.find(row=>row.context===context).alternatives.map(row=>row.robots[1]),
      [input(context).input.scenario.robots[1],input(context).input.scenario.robots[1]]);
  }
  const rear=structuredClone(document);
  rear.outputs[0].face='back';
  const aimedDocs=new Map([['prompt',document],['delayed',rear]]);
  const aimed=contexts.map(context=>{
    const launch=input(context);
    return {...launch,alternatives:prepareConceptAlternatives(launch.input,context,compared,aimedDocs,demand)};
  });
  const aimedCells=playNativeComparison(compared,aimed,cappedReferee()).cells;
  const attempts=aimedCells.filter(cell=>cell.context==='near').map(cell=>
    cell.trials[0].match.motion.events.find(row=>row.operation==='attempt'));
  assert.ok(attempts[1].t>attempts[0].t, 'the rear face turns into the same commanded shot');
  assert.ok(attempts[1].start[0]>0, 'the launch begins on the actual rear output face');
  const turret=structuredClone(document);
  turret.outputs[0].ranged.elevation.min=-10;
  turret.outputs[0].ranged.elevationSlew={value:10,unit:'deg/s',label:'assumed',basis:'Fixture'};
  turret.outputs[0].ranged.turret={min:-60,max:60,unit:'deg',label:'assumed',basis:'Fixture'};
  turret.outputs[0].ranged.turretSlew={value:90,unit:'deg/s',label:'assumed',basis:'Fixture'};
  const slewStudy={...compared,program:[acquire,{...program[1],requiredHeading:30}]};
  const slewContext=input(contexts[0]);
  const slewCases=prepareConceptAlternatives(slewContext.input,contexts[0],slewStudy,
    new Map([['prompt',document],['delayed',turret]]),demand);
  const slewCells=playNativeComparison(slewStudy,[{...slewContext,alternatives:slewCases}],cappedReferee()).cells;
  assert.equal(slewCells[0].trials[0].match.referee.readings[0].events.length,0,'a fixed port cannot aim off its required heading');
  const slewed=slewCells[1].trials[0].match.motion.events.find(row=>row.operation==='attempt');
  assert.ok(slewed.t>1.25,'the turret and hood take time to reach the commanded shot');
  assert.equal(slewCells[1].trials[0].match.referee.readings[0].events.length,1);
  const altered={...compared,roles:[{...compared.roles[0],program:[acquire,{...program[1],station:'thing.other blue 1'}]},compared.roles[1]]};
  assert.throws(()=>prepareConceptAlternatives(prepared[0].input,contexts[0],altered,documents,demand),/common task/);
});

test('physical concept placement reports supported custody and distinguishes a missing witness from a known miss', async () => {
  const {prepareConceptAlternatives}=await import('../scripts/concept-native.mjs');
  const {playNativeComparison}=await import('../scripts/strategy-native.mjs');
  const base=JSON.parse(readFileSync(new URL('../examples/concept-bots/front-intake-placer.json',import.meta.url),'utf8'));
  base.body.frameLength.value=12;
  base.body.bumper.value=1;
  const port=base.inputs[0];
  port.extension.value=10;
  port.width.value=12;
  port.pieces=['piece.orb'];
  port.secondsPerPiece.value=.05;
  port.acquireHeight.max=5;
  base.storage.capacity={'piece.orb':{value:1,unit:'pieces',label:'assumed',basis:'Invented storage'}};
  base.storage.transferTime.value=.05;
  const output=base.outputs[0];
  output.face='front';
  output.pieces=port.pieces;
  output.place.standOff={min:1,max:8,unit:'in',label:'assumed',basis:'Invented reach'};
  output.place.releaseHeight={min:20,max:30,unit:'in',label:'assumed',basis:'Invented shelf'};
  output.place.headingTolerance.value=10;
  output.successFraction.value=1;
  output.secondsPerPiece.value=.1;
  const low=structuredClone(base);
  low.id='below-shelf';
  low.outputs[0].place.releaseHeight.max=12;
  low.outputs[0].place.releaseHeight.min=1;
  const documents=new Map([['place',base],['low',low]]);
  const candidates=[...documents.keys()].map(id=>({id,basis:'Compare physical placement heights'}));
  const step={label:'Place',at:[0,0],notBefore:.25,operation:'place',station:target,
    placement:{at:[.3,0,.6]}};
  const demand={identity:{phase:'period.play',station:target,outcome:'placed',matchWindowS:[0,2]}};
  const compared={...study,roles:candidates,program:[acquire,step],samples:[samples[0]]};
  const fixture=input(contexts[0]);
  fixture.input.bindings.items[target]={kind:'SHAPE',supportingSolid:true,
    pieces:[{plan:[[.2,-.2],[.4,-.2],[.4,.2],[.2,.2]],band:[.2,.5]}]};
  const prepare=()=>({...fixture,alternatives:prepareConceptAlternatives(fixture.input,fixture.context,compared,documents,demand)});
  const result=playNativeComparison(compared,[prepare()],cappedReferee(),{full:true});
  const [supported,miss]=result.cells.map(cell=>cell.trials[0]);
  const placed=supported.match.motion.events.find(row=>row.operation==='place');
  assert.equal(placed.port,output.id);
  assert.equal(placed.key,target);
  assert.ok(result.contexts[0].field.stations.some(row=>row.key===target&&row.outcome==='placed'));
  const {deriveNativeRoleDemand}=await import('../scripts/role-handoff.mjs');
  const selected={schema:'agent-frc/role-selection@2',role:'place',context:fixture.context.id,sample:samples[0].id,
    phase:'period.play',station:target,outcome:'placed'};
  const placement=deriveNativeRoleDemand(selected,()=>result);
  assert.equal(placement.status,'observed-opportunity');
  assert.deepEqual(placement.witnesses,[placed]);
  assert.equal(placement.focalPaidCredit.status,'open');
  assert.equal(deriveNativeRoleDemand({...selected,role:'low'},()=>result).status,'open');
  assert.equal(deriveNativeRoleDemand({...selected,windowS:[0,placed.t]},()=>result).status,'open');
  assert.equal(supported.match.frames.find(f=>f.pieces?.[placed.piece]?.borne_by===target).pieces[placed.piece].holder,undefined);
  assert.equal(miss.score.blue,0);
  assert.equal(miss.status,'complete');
  assert.ok(miss.match.motion.events.some(row=>row.operation==='port-blocked'));
  const late={...structuredClone(output),id:'late-output',secondsPerPiece:{...output.secondsPerPiece,value:1.2}};
  compared.program[1]={...step,activeUntil:placed.t+.05};
  demand.identity.matchWindowS=[0,placed.t+.05];
  for(const [ports,expected] of [[[output],true],[[late,output],true],[[output,late],true],[[late],false]]){
    base.outputs=ports;
    const replay=playNativeComparison(compared,[prepare()],cappedReferee(),{full:true});
    const match=replay.cells[0].trials[0].match;
    assert.deepEqual(match.motion.events.filter(row=>row.operation==='place'),expected?[placed]:[]);
  }
  base.outputs=[output];
  compared.program[1]=step;
  demand.identity.matchWindowS=[0,2];
  fixture.input.bindings.items[target].supportingSolid=false;
  const withheld=playNativeComparison(compared,[prepare()],cappedReferee());
  assert.equal(withheld.cells[0].trials[0].score.blue,0);
  assert.equal(withheld.cells[0].trials[0].status,'open');
  assert.match(withheld.cells[0].trials[0].physicalOpen[0].reason,/support/i);
  assert.equal(withheld.status,'open');
});

test('a native preload and a supported delayed return keep one piece identity through custody and reacquisition', async () => {
  const {createFieldLab}=await import('../scripts/field-lab.mjs');
  const fixture=input(contexts[0]).input;
  fixture.bindings.supplies[0].count=0;
  fixture.scenario.supplies[0].positions=[];
  fixture.bindings.preloads=[{supply:'supply.preload',robot:'B1',piece:'piece.orb',count:1,alliance:null}];
  fixture.bindings.returns=[{route:'route.back',from:target,to:stock,afterS:.3,at:[.48,0],pieces:['piece.orb'],
    windows:[[0,2]],basis:'Invented gravity return observation'}];
  fixture.scenario.robots[0].program=[{...flight,launch:{heightM:.6,velocityMPerS:[2,0,0]}},recover];
  const lab=createFieldLab(fixture,cappedReferee().referee());
  lab.advance(lab.horizon);
  const {frames,motion}=lab.result;
  const first=Object.entries(frames[0].pieces).find(([,piece])=>piece.holder==='B1');
  assert.ok(first, 'native initial custody is present');
  const [id]=first;
  const changes=frames.filter(frame=>Object.hasOwn(frame.pieces??{},id)).map(frame=>frame.pieces[id]);
  assert.ok(changes.some(piece=>piece===null),'the piece is off field during its return');
  const returned=motion.events.find(event=>event.operation==='return');
  assert.equal(returned.piece,id);
  assert.equal(motion.events.find(event=>event.operation==='acquire').piece,id);
  assert.equal(changes.at(-1).holder,'B1');
});

test('native moving releases use common draws and their measured chassis velocity', async () => {
  const {prepareConceptAlternatives}=await import('../scripts/concept-native.mjs');
  const {playNativeComparison}=await import('../scripts/strategy-native.mjs');
  const bot=JSON.parse(readFileSync(new URL('../examples/concept-bots/fixed-shooter.json',import.meta.url),'utf8'));
  bot.body.frameLength.value=12;
  bot.body.bumper.value=1;
  bot.drive.accel.value=100;
  bot.inputs[0].pieces=['piece.orb'];
  bot.storage.capacity={'piece.orb':{...bot.storage.capacity.tile,value:1}};
  bot.outputs[0].pieces=['piece.orb'];
  const output=bot.outputs[0];
  output.requiresStop=false;
  output.secondsPerPiece.value=.02;
  output.successFraction.value=1;
  output.ranged.releaseHeight.value=24;
  output.ranged.launchSpeed.min=60;
  output.ranged.launchSpeed.max=90;
  output.ranged.elevation.min=0;
  output.ranged.elevation.max=0;
  output.ranged.firesWhileMoving.maxRobotSpeed.value=60;
  output.ranged.firesWhileMoving.successFraction.value=.5;
  const stationary=structuredClone(bot);
  stationary.id='stationary';
  stationary.outputs[0].requiresStop=true;
  delete stationary.outputs[0].ranged.firesWhileMoving;
  const capped=structuredClone(bot);
  capped.id='low-speed-cap';
  capped.outputs[0].ranged.firesWhileMoving.maxRobotSpeed.value=1;
  const documents=new Map([['mobile',bot],['stationary',stationary],['low-speed-cap',capped]]);
  const scenario=input(contexts[0]);
  const {bindings}=scenario.input;
  bindings.preloads=[{supply:'supply.preload',robot:'B1',piece:'piece.orb',count:1,alliance:null}];
  const compared={...study,contexts:[scenario.context],
    roles:[...documents.keys()].map(id=>({id,basis:'Compare moving and stationary releases'})),
    program:[{...flight,at:[.1,0],notBefore:.05,launch:{heightM:.6,velocityMPerS:[2,0,0],
      uncertainty:{draw:'release',missVelocityMPerS:[-2,0,0]}}}]};
  const demand={identity:{phase:'period.play',station:target,outcome:'credited',matchWindowS:[0,2]}};
  const alternatives=prepareConceptAlternatives(scenario.input,scenario.context,compared,documents,demand);
  const run=playNativeComparison(compared,[{...scenario,alternatives}],cappedReferee());
  const [pass,miss]=run.cells[0].trials.map(row=>row.match);
  const [stopped]=run.cells[1].trials.map(row=>row.match);
  const [limited]=run.cells[2].trials.map(row=>row.match);
  const attempted=match=>match.motion.events.find(row=>row.operation==='attempt');
  assert.equal(attempted(pass).moving,true);
  assert.equal(attempted(miss).moving,true);
  assert.equal(attempted(stopped).moving,false);
  assert.equal(attempted(stopped).velocity[0],2);
  assert.equal(attempted(limited).moving,false,'the low speed allowance prevents a moving release');
  assert.equal(attempted(pass).velocity[0],2+attempted(pass).chassisVelocityMPerS[0]);
  assert.ok(attempted(pass).chassisVelocityMPerS[0]>0);
  assert.ok(Math.abs(attempted(pass).velocity[0]-attempted(miss).velocity[0]-4)<1e-9);
  assert.equal(pass.referee.readings[0].events.length,1);
  assert.equal(miss.referee.readings[0].events.length,0);
  assert.ok(miss.motion.events.some(row=>row.operation==='landed' && row.piece===attempted(miss).piece));
});

test('native outputs choose a compatible port and retain distinct preloaded piece types', async () => {
  const {createFieldLab}=await import('../scripts/field-lab.mjs');
  const {compileFieldLabConcept}=await import('../scripts/concept-bot.mjs');
  const bot=JSON.parse(readFileSync(new URL('../examples/concept-bots/fixed-shooter.json',import.meta.url),'utf8'));
  bot.body.frameLength.value=12;
  bot.body.bumper.value=1;
  bot.inputs[0].pieces=['piece.orb','piece.cube'];
  bot.storage.capacity=Object.fromEntries(bot.inputs[0].pieces.map(kind=>[kind,{...bot.storage.capacity.tile,value:1}]));
  const rear=bot.outputs[0];
  rear.face='back';
  rear.requiresStop=true;
  rear.secondsPerPiece.value=.1;
  rear.successFraction.value=1;
  rear.pieces=['piece.orb'];
  rear.ranged.releaseHeight.value=24;
  rear.ranged.launchSpeed.min=60;
  rear.ranged.launchSpeed.max=90;
  rear.ranged.elevation.min=0;
  rear.ranged.elevation.max=0;
  delete rear.ranged.firesWhileMoving;
  const forward={...structuredClone(rear),id:'forward',face:'front'};
  const cube={...structuredClone(forward),id:'cube',pieces:['piece.cube']};
  bot.outputs.push(forward,cube);
  const {input:fixture}=input(contexts[0]);
  fixture.bindings.pieces['piece.cube']=fixture.bindings.pieces['piece.orb'];
  fixture.bindings.preloads=bot.inputs[0].pieces.map(piece=>({supply:'supply.preload-'+piece,robot:'B1',piece,count:1,alliance:null}));
  fixture.scenario.robots[0].program=[{...flight,requiredHeading:0,launch:{heightM:.6,velocityMPerS:[2,0,0]}}];
  fixture.concepts=[compileFieldLabConcept(bot)];
  fixture.conceptSelection={B1:bot.id};
  const lab=createFieldLab(fixture,cappedReferee().referee());
  lab.advance(lab.horizon);
  const {frames,motion}=lab.result;
  const releases=motion.events.filter(row=>row.operation==='attempt');
  assert.deepEqual(releases.map(row=>row.port),['forward','cube']);
  assert.deepEqual(releases.map(row=>frames[0].pieces[row.piece].kind),['piece.orb','piece.cube']);
  assert.ok(releases[1].t>releases[0].t);
});

test('a moving intake captures first and completes transfer later without exceeding per-type capacity', async () => {
  const {createFieldLab}=await import('../scripts/field-lab.mjs');
  const {compileFieldLabConcept}=await import('../scripts/concept-bot.mjs');
  const bot=JSON.parse(readFileSync(new URL('../examples/concept-bots/fixed-shooter.json',import.meta.url),'utf8'));
  bot.body.frameLength.value=12;
  bot.body.bumper.value=1;
  bot.inputs[0].extension.value=10;
  bot.inputs[0].pieces=['piece.orb'];
  bot.inputs[0].acquireHeight.max=5;
  bot.inputs[0].secondsPerPiece.value=.15;
  bot.inputs[0].requiresStop=false;
  bot.outputs[0].pieces=['piece.orb'];
  bot.storage.capacity={'piece.orb':{...bot.storage.capacity.tile,value:1}};
  const {input:fixture}=input(contexts[0]);
  fixture.scenario.supplies[0].positions=[[.54,0],[.54,.23]];
  fixture.bindings.supplies[0].count=2;
  fixture.scenario.robots[0].program=[{...acquire,at:[.27,0],requiredHeading:0}];
  fixture.concepts=[compileFieldLabConcept(bot)];
  fixture.conceptSelection={B1:bot.id};
  const lab=createFieldLab(fixture,cappedReferee().referee());
  lab.advance(lab.horizon);
  const {frames,motion}=lab.result;
  const captured=motion.events.filter(row=>row.operation==='capture');
  const acquired=motion.events.filter(row=>row.operation==='acquire');
  assert.equal(captured.length,1);
  assert.equal(captured[0].moving,true);
  assert.equal(acquired.length,1);
  assert.equal(acquired[0].piece,captured[0].piece);
  assert.equal(acquired[0].startedS,captured[0].t);
  assert.ok(Math.abs(acquired[0].t-captured[0].t-.15)<1e-9);
  const custody=frames.find(frame=>frame.pieces?.[captured[0].piece]?.holder==='B1');
  assert.ok(custody.t<acquired[0].t,'the captured piece is already in robot custody during transfer');
  const prompt=bot.inputs[0], late={...structuredClone(prompt),id:'late-intake',
    secondsPerPiece:{...prompt.secondsPerPiece,value:.8}};
  fixture.scenario.robots[0].program[0].activeUntil=acquired[0].t+.05;
  for(const [ports,expected] of [[[prompt],true],[[late,prompt],true],[[prompt,late],true],[[late],false]]){
    bot.inputs=ports;
    fixture.concepts=[compileFieldLabConcept(bot)];
    const replay=createFieldLab(fixture,cappedReferee().referee());
    replay.advance(replay.horizon);
    const observed=replay.result.motion.events.filter(row=>['capture','acquire'].includes(row.operation));
    assert.deepEqual(observed,expected?[...captured,...acquired]:[]);
  }
  bot.inputs=[prompt];
  fixture.concepts=[compileFieldLabConcept(bot)];
  for(const until of [acquired[0].t-.01,acquired[0].t]){
    fixture.scenario.robots[0].program[0].activeUntil=until;
    const bounded=createFieldLab(fixture,cappedReferee().referee());
    bounded.advance(bounded.horizon);
    assert.ok(!bounded.result.motion.events.some(row=>['capture','acquire'].includes(row.operation)));
    assert.ok(!bounded.result.frames.some(frame=>Object.values(frame.pieces??{}).some(piece=>piece?.holder==='B1')));
  }

  const staffed=[.48,0,.12];
  fixture.bindings.items[stock]={kind:'POINT',at:staffed};
  Object.assign(fixture.bindings.supplies[0],{count:1,transfer:{at:staffed,durationS:.05,windows:[[0,.35]],
    recipient:'BLUE',route:'route.staffed',actor:'thing.handler'}});
  fixture.scenario.robots[0].program=[{...acquire,requiredHeading:0,activeUntil:1}];
  const stopped={...prompt,requiresStop:true};
  for(const [ports,expected] of [[[late,prompt],true],[[late,stopped],true],[[late],false]]){
    bot.inputs=ports;
    fixture.concepts=[compileFieldLabConcept(bot)];
    const replay=createFieldLab(fixture,cappedReferee().referee());
    replay.advance(replay.horizon);
    const transfers=replay.result.motion.events.filter(row=>['capture','acquire'].includes(row.operation));
    assert.deepEqual(transfers.map(({operation,port})=>[operation,port]),expected?
      [['capture',prompt.id],['acquire',prompt.id]]:[]);
    if(expected)assert.ok(transfers[1].t<.35);
  }
});

test('native Field Lab keeps simultaneous reservations of distinct resources independent', async () => {
  const {createFieldLab}=await import('../scripts/field-lab.mjs');
  const {input:fixture}=input(contexts[0]);
  const resources=['near passage','far passage'];
  for (const [i,robot] of fixture.scenario.robots.entries()) {
    robot.program=[{label:'Occupy passage',at:robot.start,dwell:.5,lock:resources[i],release:true}];
  }
  const lab=createFieldLab(fixture,cappedReferee().referee());
  lab.advance(.05);
  assert.deepEqual(resources.map(key=>lab.sim.resources[key].owner),['B1','R1']);
  lab.advance(1);
  assert.deepEqual(resources.map(key=>lab.sim.resources[key].owner),[null,null]);
  lab.close();
});
