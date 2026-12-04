/** @lane merge */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const strategy = fileURLToPath(new URL('../scripts/strategy-lab.mjs', import.meta.url));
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
