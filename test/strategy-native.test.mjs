/** @lane merge */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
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
      bindings:{alliances:2,slots:1,phases:[{name:'period.play',start:0,end:2,control:'DRIVER'}],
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

test('the normal Strategy command counts every native sample before loading a scenario', () => {
  const dir=mkdtempSync(path.join(tmpdir(),'frc-strategy-budget-'));
  try {
    const file=path.join(dir,'study.json');
    writeFileSync(file,JSON.stringify(study));
    const result=spawnSync(process.execPath,[strategy,'--study',file,'--out',path.join(dir,'result.json'),'--max-matches','7'],
      {encoding:'utf8'});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/8 matches.*7/);
    assert.doesNotMatch(result.stderr,/ENOENT/);
  } finally {
    rmSync(dir,{recursive:true,force:true});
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
