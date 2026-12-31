/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,readdirSync,mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import path from 'node:path';
import * as select from '../scripts/concept-select.mjs';
import * as page from '../scripts/concept-results-page.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const speed='/drive/topSpeed/value',success='/outputs/0/successFraction/value',intake='/inputs/0/secondsPerPiece/value',transfer='/storage/transferTime/value',
  release='/outputs/0/secondsPerPiece/value';
const curve=(values,base,cut)=>values.map(value=>({value,meanMargin:value===base?5:4,worstMargin:3,competitive:cut(value)}));

// A hand-built concept-results@1 file with known ranges, beside its study and the invented turret concept.
// The turret leads the placer (mean 5 against 4). Its five swept pointers: top speed (higher is better) breaks even
// below; success fraction (higher is better) below; intake time (lower is better) on both sides, a non-monotonic
// sweep; release time (lower is better) only below, on its better side; and transfer time never. The placer is over the 100 lb mass limit and
// is not competitive at its base value; it would overtake at a top speed of 300.
function project(t,over={}){
  const root=mkdtempSync(path.join(tmpdir(),'concept-select-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const put=(name,bytes)=>{mkdirSync(path.dirname(path.join(root,name)),{recursive:true});writeFileSync(path.join(root,name),bytes);return {file:name,sha256:sha(bytes)};};
  const concept=put('concepts/turret.json',readFileSync(new URL('../examples/concept-bots/turret-shooter.json',import.meta.url)));
  const placer=put('concepts/placer.json',readFileSync(new URL('../examples/concept-bots/front-intake-placer.json',import.meta.url)));
  const revision='a'.repeat(40), selection={level:'QUALIFICATION',events:[]};
  const eco=put('ecosystem.json',JSON.stringify({schema:'agent-frc/concept-ecosystem@1',id:'open-eco',slots:{}}));
  const scenarios=[{id:'open',scenario:'open.json',slot:1,basis:'Invented open area.',ecosystem:{file:eco.file,sha256:eco.sha256}},
    {id:'busy',scenario:'busy.json',slot:1,basis:'Invented shared area.'}];
  const rules={kernelRevision:revision,season:null,game:'Invented transfer',documents:[],
    gameInput:{snapshotSha256:'b'.repeat(64),extractedSha256:'c'.repeat(64),authoredSha256:'d'.repeat(64)},
    eventContext:selection,reading:null};
  put('rules.json',JSON.stringify(rules));
  const study=put('study.json',JSON.stringify({schema:'agent-frc/concept-study@2',id:'invented-study',side:'blue',
    roles:[{id:'turret'},{id:'placer'}],contexts:scenarios,kernelRevision:rules.kernelRevision}));
  const clear={basis:{reading:null},reply:{readings:[{reading:null,findings:[]}]},coverage:[{reading:null,findings:[]}]};
  const range=(pointer,base,values,range,breakEven,role='turret')=>({role,pointer,label:'assumed',base,runnerUp:role==='turret'?'placer':'turret',
    runnerUpMeanMargin:4,competitiveAtBase:true,range,breakEven,margins:curve(values,base,v=>v>=range[0]&&v<=range[1]),heldAtBase:true,
    statement:'Competitive where the mean margin is at least 4 expected points. Other swept quantities are held at their base values.'});
  const signals={massLbMax:95,inputPorts:1,outputPorts:1,ranged:true,turret:true,adjustableElevation:true,firesWhileMoving:true,assumedShare:27/28};
  const results={schema:'agent-frc/concept-results@1',study:{file:'../study.json',sha256:study.sha256},native:{rules,mode:'kinematic',seeds:[1],openAxes:[]},status:'complete',officialLimits:{turret:clear,placer:clear},
    concepts:[{role:'turret',id:'turret-shooter',file:'../concepts/turret.json',sha256:concept.sha256},
      {role:'placer',id:'front-intake-placer',file:'../concepts/placer.json',sha256:placer.sha256}],
    side:'blue',contexts:[{id:'open',basis:'An open lane.'},{id:'busy',basis:'A shared lane.'}],plannedMatches:20,
    leader:'turret',leaderDecidedBy:'meanMargin',
    ranking:[
      {rank:1,id:'turret',concept:'turret-shooter',meanMargin:5,worstMargin:3,maximumRegret:0,margins:{open:7,busy:3},costSignals:signals,featureCount:5,pareto:true,
        massLb:{min:75,max:95,label:'assumed',basis:'Default 75–95% of the inspection limit (robot-mass)',authority:{rule:'limit.mass'}},
        limits:{checks:{perimeter:'within',startingHeight:'within',maxHeight:'within',extension:'within',mass:'within'},exceeds:[]}},
      {rank:2,id:'placer',concept:'front-intake-placer',meanMargin:4,worstMargin:2,maximumRegret:1,margins:{open:6,busy:2},costSignals:null,featureCount:null,pareto:null,
        massLb:{min:90,max:110,label:'assumed',basis:'Invented student estimate.',default:false},
        limits:{checks:{perimeter:'within',startingHeight:'within',maxHeight:'within',extension:'within',mass:'exceeds'},
          exceeds:[{check:'mass',value:110,limit:100,unit:'lb'}]}}],
    fragility:{fragile:true,flips:[{variant:'turret@'+success+'=0.4',pointer:success,value:0.4,newLeader:'placer'}]},
    competitiveRanges:[
      range(speed,180,[90,135,180,225,270],[135,270],{low:90,high:null}),
      range(success,0.8,[0.4,0.6,0.8,1],[0.6,1],{low:0.4,high:null}),
      range(intake,0.5,[0.25,0.375,0.5,0.625,0.75],[0.375,0.625],{low:0.25,high:0.75}),
      range(transfer,0.75,[0.375,0.75,1.125],[0.375,1.125],{low:null,high:null}),
      range(release,0.4,[0.2,0.3,0.4,0.5,0.6],[0.3,0.6],{low:0.2,high:null}),
      {role:'placer',pointer:speed,label:'assumed',base:150,runnerUp:'turret',runnerUpMeanMargin:5,competitiveAtBase:false,range:null,
        breakEven:{low:null,high:null},overtakes:{low:null,high:300},margins:curve([75,150,300],150,v=>v===300),heldAtBase:true,
        statement:'Competitive where the mean margin is at least 5 expected points. Other swept quantities are held at their base values.'}],
    axes:[],variants:[],invalidVariants:[],scope:'Invented fixture. Expected points use declared success fractions; no physical reliability is inferred.',...over};
  put('runs/results.json',JSON.stringify(results));
  return root;
}
async function cli(root,args,updateScenario=()=>{}){
  const lines=[];
  const rules=readJson(root,'rules.json');
  const code=await select.main(['runs/results.json',...args],{cwd:root,log:s=>lines.push(s),error:s=>lines.push(s),
    runtimeResolver:({expectedRevision})=>{
      assert.equal(expectedRevision,rules.kernelRevision);
      return {};
    },
    readScenario(file,_root,_replay,{runtime}){
      const input={scenario:{reading:rules.reading},selection:rules.eventContext,gameName:rules.game,gameInput:{...rules.gameInput},
        edition:rules.documents,provenance:{revision:rules.kernelRevision}};
      updateScenario(input,path.basename(file));
      return {input,runtime};
    }});
  return {code,out:lines.join('\n')};
}
const readJson=(root,name)=>JSON.parse(readFileSync(path.join(root,name),'utf8'));

test('native official findings stay with the team’s choice and remain visible while scoring is open',t=>{
  const findings=[{rule:'limit.mass',label:'Robot mass',status:'FAIL',margin:{si:-1,base:'kg'},detail:'At inspection.'},
    {rule:'limit.height',label:'Robot height',status:'PASS',margin:{si:.25,base:'m'},detail:'Opening observation.'}];
  const screen={basis:{reading:null},reply:{readings:[{reading:null,findings}]},coverage:[{reading:null,findings:[
    {rule:'limit.mass',status:'source-bound',reasons:[]},{rule:'limit.height',status:'open',reasons:['Supply the main phase.']},
  ]}]};
  const root=project(t,{native:{},status:'complete',officialLimits:{placer:screen}});
  const results=readJson(root,'runs/results.json'),input={results,document:readJson(root,'concepts/placer.json'),
    studyFile:'study.json',candidate:'placer',basis:'The team chooses the simpler design and will address the findings.',
    selectionFile:'sel/concept-selection.json'};
  const {selection,warnings}=select.conceptSelection(input);
  assert.equal(selection.selected,'placer');
  assert.equal(selection.wasFirst,false);
  assert.deepEqual(selection.ranking.map(row=>row.id),['turret','placer']);
  assert.deepEqual(selection.officialLimits,screen);
  assert.match(warnings.join(' '),/FAIL findings and open evidence coverage/);
  const html=page.resultsPage({...results,status:'open',ranking:[]});
  assert.match(html,/Official robot-limit screening/);
  assert.match(html,/limit\.mass[\s\S]*FAIL/);
  assert.match(html,/limit\.height[\s\S]*PASS[\s\S]*Supply the main phase/);
  assert.throws(()=>select.conceptSelection({...input,results:{...results,officialLimits:undefined}}),/Rerun the native concept study/);
});

test('a selection writes its record and one-sided premises only for pointers with a break-even, plus the mass premise',async t=>{
  const root=project(t);
  const run=await cli(root,['--candidate','turret','--basis','Shoots from range; the student accepts the turret effort.','--out','sel']);
  assert.equal(run.code,0,run.out);
  const selection=readJson(root,'sel/concept-selection.json');
  assert.equal(selection.schema,'agent-frc/concept-selection@1');
  assert.equal(selection.selected,'turret');
  assert.equal(selection.basis,'Shoots from range; the student accepts the turret effort.');
  assert.deepEqual([selection.wasFirst,selection.pareto,selection.fragile],[true,true,true]);
  assert.deepEqual(selection.results,{file:'runs/results.json',sha256:sha(readFileSync(path.join(root,'runs/results.json')))});
  assert.deepEqual(selection.concept,{id:'turret-shooter',file:'concepts/turret.json',sha256:sha(readFileSync(path.join(root,'concepts/turret.json')))});
  assert.deepEqual(selection.ranking.map(r=>r.id),['turret','placer']);
  assert.equal(selection.ratePremises,'written');
  assert.deepEqual(readdirSync(path.join(root,'sel/premises')).sort(),
    ['drive.topSpeed','envelope.frameLength','envelope.frameWidth','envelope.maxHeight','envelope.maxReach','envelope.stowedHeight',
      'inputs.0.secondsPerPiece','massKg','outputs.0.successFraction','storage.capacity.tile'].map(n=>'invented-study.turret-shooter.'+n+'.json'));
  const cap=readJson(root,'sel/premises/invented-study.turret-shooter.storage.capacity.tile.json');
  assert.deepEqual([cap.unit,cap.category,cap.interfaces,cap.observes,cap.criterion,cap.betterDirection],
    ['pieces','storage',['storage'],'storage.capacity.tile',{range:[3,200]},'higher']);
  const premise=name=>readJson(root,'sel/premises/invented-study.turret-shooter.'+name+'.json');
  const common={scenarioId:'invented-study',phase:'conceptual-design',source:{file:'sel/concept-selection.json'}};
  // Higher top speed is better and it breaks even below: the lower bound is the last competitive value in SI m/s,
  // and the upper bound is the validity limit.
  const top=premise('drive.topSpeed');
  assert.deepEqual({scenarioId:top.scenarioId,phase:top.phase,source:top.source},common);
  assert.deepEqual([top.id,top.unit,top.interfaces,top.criterion],['invented-study.turret-shooter.drive.topSpeed','m/s',['drive'],{range:[135*0.0254,12.7]}]);
  assert.deepEqual([top.betterDirection,top.base],['higher',180*0.0254]);
  assert.deepEqual(top.authored,{value:180,bound:135,breakEven:90,unit:'in/s'});
  assert.match(top.basis,/higher is better/);assert.match(top.basis,/placer/);assert.match(top.basis,/held at base/);
  assert.ok(typeof top.scenario==='string' && top.scenario.length>0);
  const fraction=premise('outputs.0.successFraction');
  assert.deepEqual([fraction.unit,fraction.interfaces,fraction.criterion],['1',['shooter'],{range:[0.6,1]}]);
  // Lower intake time is better. Its sweep breaks even on both sides; only the worse (upper) side is bounded.
  const handling=premise('inputs.0.secondsPerPiece');
  assert.deepEqual([handling.unit,handling.interfaces,handling.criterion,handling.betterDirection],['s',['front-intake'],{range:[0.01,0.625]},'lower']);
  assert.match(handling.basis,/lower is better/);
  // A break-even only on the better side is sweep noise: no premise, and the selection says why.
  assert.deepEqual(selection.notBounded,[{pointer:release,betterDirection:'lower',breakEven:{low:0.2,high:null},
    reason:'break-even only on the better side (non-monotonic sweep)'}]);
  const mass=premise('massKg');
  assert.deepEqual([mass.unit,mass.interfaces,mass.criterion,mass.observes],['kg',['robot'],{range:[0,Number((95*0.45359237).toFixed(3))]},'mass.rangeKg']);
  const stowed=premise('envelope.stowedHeight');
  assert.deepEqual([stowed.unit,stowed.interfaces,stowed.criterion,stowed.observes],['mm',['robot'],{range:[0,Number((24*25.4).toFixed(3))]},'envelope.stowedHeightMm']);
  // A rate premise names no library fact: the author adds observes once a record states it.
  assert.equal(handling.observes,undefined);
  assert.match(mass.basis,/75–95 lb/);assert.match(mass.basis,/assumed/);assert.match(mass.basis,/kernel-sourced project budget/);
  assert.deepEqual(selection.premises.map(p=>p.file).sort(),readdirSync(path.join(root,'sel/premises')).map(f=>'sel/premises/'+f).sort());
});

test('selection input errors exit 2, and --interface renames one interface group',async t=>{
  const root=project(t);
  assert.equal((await cli(root,['--candidate','turret','--out','sel'])).code,2);
  assert.equal((await cli(root,['--candidate','turret','--basis','  ','--out','sel'])).code,2);
  const unknown=await cli(root,['--candidate','nobody','--basis','Why.','--out','sel']);
  assert.equal(unknown.code,2);assert.match(unknown.out,/nobody/);
  const renamed=await cli(root,['--candidate','turret','--basis','Why.','--out','sel','--interface','shooter=launcher']);
  assert.equal(renamed.code,0,renamed.out);
  assert.deepEqual(readJson(root,'sel/premises/invented-study.turret-shooter.outputs.0.successFraction.json').interfaces,['launcher']);
  assert.deepEqual(readJson(root,'sel/premises/invented-study.turret-shooter.drive.topSpeed.json').interfaces,['drive']);
});

test('a candidate that is not competitive at base hands off only its geometry and mass premises, with a warning and its overtake values',async t=>{
  const root=project(t);
  const run=await cli(root,['--candidate','placer','--basis','The student prefers the simpler placer.','--out','sel']);
  assert.equal(run.code,0,run.out);
  assert.match(run.out,/Warning: placer is not competitive at base/);
  const selection=readJson(root,'sel/concept-selection.json');
  assert.equal(selection.wasFirst,false);
  assert.equal(selection.ratePremises,'none — not competitive at base');
  assert.deepEqual(selection.overtakes,[{pointer:speed,low:null,high:300}]);
  assert.deepEqual(readdirSync(path.join(root,'sel/premises')).sort(),
    ['envelope.frameLength','envelope.frameWidth','envelope.maxHeight','envelope.maxReach','envelope.stowedHeight','massKg','storage.capacity.tile']
      .map(n=>'invented-study.front-intake-placer.'+n+'.json'));
  assert.deepEqual(readJson(root,'sel/premises/invented-study.front-intake-placer.massKg.json').criterion,{range:[0,Number((110*0.45359237).toFixed(3))]});
});

test('a rerun removes the conceptual-design premises of this selection it did not write, and nothing else',async t=>{
  const root=project(t),args=['--candidate','turret','--basis','Why.','--out','sel'];
  assert.equal((await cli(root,args)).code,0);
  const folder=path.join(root,'sel/premises'),written=readdirSync(folder).sort();
  const stale={...readJson(root,'sel/premises/invented-study.turret-shooter.drive.topSpeed.json'),id:'invented-study.turret-shooter.drive.accel'};
  writeFileSync(path.join(folder,'invented-study.turret-shooter.drive.accel.json'),JSON.stringify(stale));
  // Controls: an upstream preliminary-design premise, an unrelated JSON file and an unreadable one stay.
  writeFileSync(path.join(folder,'upstream.json'),JSON.stringify({...stale,id:'upstream',phase:'preliminary-design'}));
  writeFileSync(path.join(folder,'notes.json'),JSON.stringify({note:'kept'}));
  writeFileSync(path.join(folder,'broken.json'),'{');
  const rerun=await cli(root,args);
  assert.equal(rerun.code,0,rerun.out);
  assert.match(rerun.out,/Removed stale premise sel\/premises\/invented-study\.turret-shooter\.drive\.accel\.json/);
  assert.deepEqual(readdirSync(folder).sort(),[...written,'broken.json','notes.json','upstream.json'].sort());
});

test('the layout judgement accepts every generated premise unchanged and computes the mass it observes; a premise without a unit is rejected',async t=>{
  const root=project(t);
  assert.equal((await cli(root,['--candidate','turret','--basis','Why.','--out','sel'])).code,0);
  const python=process.env.PYTHON ?? (process.platform==='win32'?'python':'python3');
  execFileSync(python,['-B',fileURLToPath(new URL('./concept_premises_check.py',import.meta.url)),root,'sel/premises'],{stdio:'pipe'});
});

test('the results page shows the ranking, the fragility banner, the context table and a curve per axis, without cells',async t=>{
  const root=project(t),results=readJson(root,'runs/results.json');
  results.comparison={cells:[{events:['EVERY-CELL-MARKER']}]};
  const file=path.join(root,'page.html');
  await page.writeResultsPage(results,file);
  const html=readFileSync(file,'utf8');
  assert.match(html,/id="ranking"/);assert.match(html,/id="fragility"/);assert.match(html,/id="contexts"/);
  assert.equal((html.match(/<svg (?!class="site-mark")/g)??[]).length,results.competitiveRanges.length);
  assert.doesNotMatch(html,/EVERY-CELL-MARKER/);
  assert.doesNotMatch(html,/<script[^>]*\bsrc=/);
  assert.match(html,/Official robot-limit screening/);
  // Control: a ranking that is not fragile has no banner.
  await page.writeResultsPage({...results,fragility:{fragile:false,flips:[]}},file);
  assert.doesNotMatch(readFileSync(file,'utf8'),/id="fragility"/);
});


test('selection refuses changed Strategy evidence or native context and preserves issued files',async t=>{
  const root=project(t),args=['--candidate','turret','--basis','Team decision.','--out','sel'];
  const result=await cli(root,args);
  assert.equal(result.code,0,result.out);
  const selection=path.join(root,'sel/concept-selection.json');
  const premise=path.join(root,'sel/premises/invented-study.turret-shooter.massKg.json');
  const original=[readFileSync(selection),readFileSync(premise)];
  const eco=path.join(root,'ecosystem.json'), bytes=readFileSync(eco);
  writeFileSync(eco,Buffer.concat([bytes,Buffer.from(' ')]));
  const broken=await cli(root,args);
  assert.equal(broken.code,2);
  assert.match(broken.out,/Evidence digest changed/);
  writeFileSync(eco,bytes);
  for(const change of [
    input=>{input.gameInput.extractedSha256='changed';},
    input=>{input.gameInput.snapshotSha256='changed';},
    input=>{input.scenario.season='another';},
    input=>{input.provenance.revision='changed';},
    input=>{input.edition=['another edition'];},
    input=>{input.selection={...input.selection,events:['event.other']};},
    input=>{input.selection={...input.selection,level:'PRACTICE'};},
    input=>{input.scenario.reading='another';}
  ]){
    const saved=await cli(root,args,(input,file)=>{if(file==='busy.json')change(input);});
    assert.equal(saved.code,2);
    assert.match(saved.out,/busy: its native game inputs/);
  }
  assert.deepEqual([readFileSync(selection),readFileSync(premise)],original);
});

test('selection documents deployed/netted storage envelope in storage.capacity premise basis without inventing observes keys',t=>{
  const root=project(t);
  const conceptDoc=JSON.parse(readFileSync(path.join(root,'concepts/turret.json'),'utf8'));
  conceptDoc.body.maxHeight={value:42,unit:'in',label:'assumed',basis:'Expanded ceiling.'};
  conceptDoc.body.maxReach={value:10,unit:'in',label:'assumed',basis:'Expanded reach.'};
  conceptDoc.storage.expandedHeight={value:38,unit:'in',label:'assumed',basis:'Deployable collar.'};
  conceptDoc.storage.expandedReach={value:6,unit:'in',label:'assumed',basis:'Netted front bay.'};
  const results=JSON.parse(readFileSync(path.join(root,'runs/results.json'),'utf8'));
  const study=JSON.parse(readFileSync(path.join(root,'study.json'),'utf8'));
  const out=select.conceptSelection({
    results,document:conceptDoc,study,studyFile:path.join(root,'study.json'),
    candidate:'turret',basis:'Expandable hopper trade-off.',selectionFile:'sel/concept-selection.json',
    resultsRef:{file:'runs/results.json',sha256:'0'.repeat(64)},conceptRef:{id:'turret-shooter',file:'concepts/turret.json',sha256:'0'.repeat(64)},
  });
  const capPrem=out.premises.find(p=>p.observes==='storage.capacity.tile');
  assert.ok(capPrem,'expected storage.capacity.tile premise');
  assert.match(capPrem.basis,/Deployed\/netted storage envelope:.*expandedHeight 38 in.*expandedReach 6 in/);
  assert.ok(out.premises.every(p=>!p.observes||/^(mass\.rangeKg|envelope\.|storage\.capacity\.)/.test(p.observes)));
});
