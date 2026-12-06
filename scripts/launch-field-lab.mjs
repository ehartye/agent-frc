import {execFile, spawnSync} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs,promisify} from 'node:util';
import {createFieldLab} from './field-lab.mjs';
import {recovery, resolveGameRuntime} from './game-runtime.mjs';
import {digest} from './study-evidence.mjs';

export const fieldLabUsage='Usage: node scripts/kickoff.mjs --scenario SCENARIO.json [--concept CONCEPT.json] [--select ROBOT=CONCEPT] [--game-runtime DIRECTORY] [--no-open | --trace MATCH.json [--repeat COUNT]]';

const number=Number.isFinite;
const positive=value => number(value) && value>0;
const point=(value,n) => Array.isArray(value) && value.length===n && value.every(number);
const string=value => typeof value==='string' && value.trim()!=='';
const copyKey=value => string(value) && /^\S+ (blue|red|none) [1-9]\d*$/.test(value);
const alliance=value => ['BLUE','RED'].includes(value);
const require=(test,message) => { if (!test) throw Error(message); };
const script = name => fileURLToPath(new URL(name,import.meta.url));

function floorEntry(entry) {
  return entry && string(entry.route) && copyKey(entry.opening) && copyKey(entry.field) &&
    alliance(entry.actorAlliance) && string(entry.basis) &&
    Array.isArray(entry.stagedAt) && entry.stagedAt.every(at => point(at,3)) &&
    Array.isArray(entry.releases) && entry.releases.every((release,i) =>
      number(release?.t) && release.t>=0 && (i===0 || release.t>=entry.releases[i-1].t) &&
      point(release.at,3) && positive(release.at[2]) && point(release.velocityMPerS,3));
}

function teamScenario(value, study=false) {
  require(value && typeof value==='object' &&
    (string(value.season)!==string(value.snapshot)) && (!value.snapshot || string(value.field)),
    'Choose an installed kernel season or supply a native invented snapshot and field directory.');
  require(!value.scoring && !value.rehearsal && !value.ruleRegister && !value.limits && (!value.season || value.field===undefined),
    'Choose an installed kernel season and state the team’s physical assumptions. Use the native Field Lab scenario instead of a legacy rules profile.');
  const {body}=value;
  require(string(value.id) && copyKey(value.ground) && body && [body.length,body.width,body.height,body.speed].every(positive) &&
    number(body.bumper) && body.bumper>=0 && point(body.bumperBand,2) && body.bumperBand[0]>=0 && body.bumperBand[1]>=body.bumperBand[0] &&
    positive(body.intake?.widthM) && number(body.intake.extensionM) && body.intake.extensionM>=0 && Number.isSafeInteger(body.capacity) &&
    body.capacity>=0,'Give the team scenario a name, native ground key, robot dimensions, bumper band, intake and capacity in metres.');
  const supplies=value.supplies??[], targets=value.targets??[], obstacles=value.obstacles??[], observations=value.observations??[];
  require(Array.isArray(targets) && targets.every(copyKey) && Array.isArray(obstacles) && obstacles.every(copyKey) &&
    Array.isArray(supplies) && supplies.every(s => copyKey(s?.key) && string(s?.piece) && string(s?.supply) &&
      (s.positions===undefined || Array.isArray(s.positions) && s.positions.every(p => point(p,2))) &&
      (s.entry===undefined || s.transfer===undefined && s.positions===undefined && floorEntry(s.entry)) &&
      (s.transfer===undefined || string(s.transfer?.route) && point(s.transfer.at,3) && s.transfer.at[2]>0 &&
        string(s.transfer.basis) && s.positions===undefined &&
        (s.transfer.actorAlliance===undefined || alliance(s.transfer.actorAlliance)) &&
        (s.transfer.durationS===undefined || number(s.transfer.durationS) && s.transfer.durationS>=0))),
    'Bind each supply, opening and obstruction to its exact native field copy.');
  require(new Set(supplies.map(s => s.key)).size===supplies.length,'Bind a given floor copy only once per scenario.');
  const states=new Set(), keys=new Set([value.ground,...targets,...obstacles]);
  for (const source of supplies) if (source.entry) {
    keys.add(source.entry.opening);
    keys.add(source.entry.field);
  }
  require(value.sample===undefined || (!study && string(value.sample?.id) && value.sample.draws &&
    typeof value.sample.draws==='object' && !Array.isArray(value.sample.draws) &&
    Object.values(value.sample.draws).every(draw=>number(draw) && draw>=0 && draw<1)),
    'Supply named common draws in the study or one named scenario sample for browser playback.');
  require(Array.isArray(value.robots) && value.robots.length && value.robots.every(r =>
    ['BLUE','RED'].includes(r.alliance) && Number.isSafeInteger(r.slot) && point(r.start,2) && number(r.heading) && Array.isArray(r.program)),
    'Specify team robot slots, actual start poses in the kernel field frame and action programs.');
  const robots=new Set(value.robots.map(r => r.alliance[0]+r.slot));
  require(robots.size===value.robots.length,'Robot slots must be unique in the project scenario.');
  const preloads=value.preloads??[], returns=value.returns??[];
  require(Array.isArray(preloads) && preloads.every(row=>robots.has(row?.robot) && string(row.supply) && string(row.piece) &&
    (row.count===undefined || Number.isSafeInteger(row.count) && row.count>0)),
    'Each preload needs a native supply, piece, roster holder and positive allocation.');
  require(Array.isArray(returns) && returns.every(row=>string(row?.route) && targets.includes(row.from) &&
    supplies.some(source=>source.key===row.to && !source.transfer) &&
    number(row.afterS) && row.afterS>=1e-9 && point(row.at,2) && string(row.basis) &&
    (row.actorAlliance===undefined || alliance(row.actorAlliance))),
    'Each return needs a native route, bound copies, delay, floor position and basis.');
  for (const robot of value.robots) {
    for (const step of robot.program) {
      require(!Object.hasOwn(step??{},'deliveryRatePerS'),
        'The local deliveryRatePerS field is retired. Use native Field Lab physical actions on exact kernel field copies. '+recovery);
      require(string(step.label) && point(step.at,2) && (step.notBefore===undefined || number(step.notBefore) && step.notBefore>=0) &&
        (step.requiredHeading===undefined || number(step.requiredHeading)),
        'Give each action a label, a field position in metres and any team timing assumption.');
      if (step.whenState) {
        require(string(step.whenState.state) && string(step.whenState.holder),'Bind the behavior to a native state and its holder.');
        states.add(step.whenState.state);
      }
      if (step.operation==='acquire') require(supplies.some(s => s.key===step.station),'An acquisition needs a bound supply copy.');
      else if (step.operation==='attempt') require(targets.includes(step.station) && point(step.launch?.velocityMPerS,3) &&
        positive(step.launch.heightM),'A delivery needs an exact opening and a physical release height and velocity.');
      else if (step.operation==='place') {
        const {placement}=step, witness=placement?.supportWitness;
        require(targets.includes(step.station) && point(placement?.at,3) && placement.at[2]>0 &&
          (placement.support===undefined || copyKey(placement.support)) &&
          (witness===undefined || point(witness?.at,3) && string(witness?.basis)),
          'Placement needs a bound native target and physical release point in metres.');
        if(placement.support)keys.add(placement.support);
      }
      else require(step.operation===undefined,'Choose a physical acquisition, delivery attempt or movement step.');
      require(study || value.sample || (step.launch??step.placement)?.uncertainty===undefined,
        'An uncertain launch needs explicit common samples in a Strategy study.');
      const uncertainty=(step.launch??step.placement)?.uncertainty;
      if(uncertainty!==undefined)require(string(uncertainty.draw) &&
        (step.operation==='attempt'?point(uncertainty.missVelocityMPerS,3):point(uncertainty.missAt,3) && uncertainty.missAt[2]>0),
        'Supply a named draw and a physical miss velocity or position.');
      require(step.quantity===undefined || Number.isSafeInteger(step.quantity) && step.quantity>0,
        'An action quantity must be a positive whole number.');
      require(step.maxPieces===undefined || Number.isSafeInteger(step.maxPieces) && step.maxPieces>0,
        'A concept workload cap must be a positive whole number.');
      require(!Object.hasOwn(step,'outcome') && !Object.hasOwn(step,'points'),'Supply physical release evidence for an attempt. The kernel adjudicates its outcome.');
    }
  }
  require(Array.isArray(observations) && observations.every((w,i) => number(w.t) && w.t>=0 && (i===0 || w.t>observations[i-1].t)),
    'Project observation times must be unique and increasing.');
  for (const witness of observations) {
    for (const state of witness.states??[]) states.add(state.state);
    for (const key of Object.keys(witness.settings??{})) keys.add(key);
    for (const [robot, facts] of Object.entries(witness.robots??{})) {
      require(robots.has(robot),'A project robot witness must name its team roster slot.');
      for (const touch of facts.touches??[]) {
        if (copyKey(touch.other)) keys.add(touch.other);
      }
    }
  }
  return {scenario:{...value,supplies,targets,obstacles,observations,preloads,returns},keys:[...keys],states:[...states]};
}

function python(runtime,args,input) {
  const result=spawnSync(runtime.python,['-I','-B',...args],{input,encoding:'utf8',windowsHide:true,timeout:20000,
    maxBuffer:32*1024*1024});
  if (result.error || result.status!==0) throw Error(String(result.stderr||result.error?.message||'Native kernel query failed.').trim());
  return JSON.parse(result.stdout);
}

export async function readFieldLabScenario(source, root, replay, trial, evaluator) {
  const {scenario,keys,states}=teamScenario(JSON.parse(await readFile(source,'utf8')),Boolean(trial));
  const alternatives=[];
  if (trial) {
    const {side,slot,roles}=trial;
    const index=scenario.robots.findIndex(robot=>robot.alliance===side.toUpperCase() && robot.slot===slot);
    require(index>=0,'Choose an existing focal robot in '+scenario.id+'.');
    for (const {program} of roles) {
      const robots=[...scenario.robots];
      robots[index]={...robots[index],program};
      const variant=teamScenario({...scenario,robots},true);
      alternatives.push(variant.scenario);
      states.push(...variant.states);
      keys.push(...variant.keys);
    }
  }
  const revision=replay?.kernelRevision;
  if (revision!==undefined && scenario.kernelRevision!==undefined && revision!==scenario.kernelRevision) {
    throw Error('The replay and the scenario name different kernel revisions.');
  }
  if(evaluator){
    require(/^20\d{2}$/.test(scenario.season) && !scenario.snapshot &&
      (scenario.kernelRevision===undefined || scenario.kernelRevision===evaluator.provenance.revision),
      'Public practice needs a native season at the Pages kernel revision.');
  }
  const runtime=evaluator??trial?.runtime??resolveGameRuntime({root,expectedRevision:revision??scenario.kernelRevision});
  const selection={events:scenario.events??[],level:scenario.level??'QUALIFICATION'};
  let answers, geometryDocument, game, gameInput, paths={};
  if (scenario.season && !evaluator) {
    runtime.select({season:scenario.season,...selection});
    answers=runtime.answers(scenario.season);
    geometryDocument=runtime.geometry(scenario.season);
    game={season:scenario.season};
    gameInput={season:scenario.season};
  } else {
    if (evaluator) {
      const directory=path.join(evaluator.seasonRoot,scenario.season);
      paths={snapshot:path.join(directory,'snapshot.json'),field:path.join(directory,'field')};
    } else {
      const directory=path.dirname(path.resolve(source));
      paths={snapshot:path.resolve(directory,scenario.snapshot),field:path.resolve(directory,scenario.field)};
    }
    answers=python(runtime,['-m','game_model','answers',paths.snapshot,'--json']);
    geometryDocument=python(runtime,['-m','game_model','geometry',paths.snapshot,'--field',paths.field,'--json']);
    game={snapshot:await readFile(paths.snapshot,'utf8'),field:{
      extracted:await readFile(path.join(paths.field,'extracted.json'),'utf8'),
      authored:await readFile(path.join(paths.field,'authored.json'),'utf8')
    }};
    gameInput={snapshotSha256:digest(game.snapshot),
      extractedSha256:digest(game.field.extracted),authoredSha256:digest(game.field.authored)};
  }
  const req={season:paths.snapshot ? undefined : scenario.season,...selection,...paths,
    supplies:scenario.supplies,preloads:scenario.preloads,returns:scenario.returns,fieldKeys:keys,states:[...new Set(states)],
    matchPointTests:Boolean(trial)};
  const bindings=python(runtime,[script('./field-lab-bindings.py')],JSON.stringify(req));
  require(scenario.robots.length===bindings.alliances*bindings.slots,'Supply every starting robot in the native match roster.');
  const input={scenario,bindings,gameInput,roleSelection:replay?.roleSelection,geometry:{boundary:geometryDocument.geometry.boundary},
    selection,game,gameName:answers.season.game_name,edition:answers.season.documents,provenance:runtime.provenance};
  return {input,runtime,alternatives};
}

export const fieldLabAssets=new Map([
  ['/',script('../templates/kickoff/private.html')],['/private.js',script('../templates/kickoff/private.js')],
  ...['field-lab','field-lab-referee','field-lab-physics','field-piece-motion','field-rehearsal-geometry','frame-profile','rehearsal-motion']
    .map(file => ['/scripts/'+file+'.mjs',script('./'+file+'.mjs')])
]);
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.wasm':'application/wasm','.json':'application/json; charset=utf-8'};

async function serve({input,runtime}) {
  const assets=new Map(fieldLabAssets);
  let wheel;
  for (const [name,file] of runtime.browserAssets()) {
    assets.set('/runtime/'+name,file);
    if (name.endsWith('.whl')) wheel='/runtime/'+name;
  }
  const config=JSON.stringify({input,wheel});
  const server=createServer((request,response) => {
    const headers={'cache-control':'no-store','x-content-type-options':'nosniff'};
    if (request.headers.host!=='127.0.0.1:'+server.address().port) return response.writeHead(403,headers).end();
    if (request.method!=='GET') return response.writeHead(405,headers).end();
    if (request.url==='/config.json') {
      return response.writeHead(200,{...headers,'content-type':mime['.json']}).end(config);
    }
    const file=assets.get(request.url);
    if (!file) return response.writeHead(404,headers).end();
    const stream=createReadStream(file);
    stream.once('open',() => {
      response.writeHead(200,{...headers,'content-type':mime[path.extname(file)]??'application/octet-stream'});
      stream.pipe(response);
    });
    stream.once('error',() => response.writeHead(404,headers).end());
  });
  await new Promise((resolve,reject) => {
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  return {server,url:'http://127.0.0.1:'+server.address().port+'/'};
}

async function openBrowser(url) {
  const run=promisify(execFile);
  if (process.platform==='win32') {
    await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      'Start-Process -ErrorAction Stop -FilePath $env:AGENT_FRC_FIELD_LAB_URL'],
      {env:{...process.env,AGENT_FRC_FIELD_LAB_URL:url},windowsHide:true,timeout:10000});
  } else await run(process.platform==='darwin'?'open':'xdg-open',[url],{timeout:10000});
}

export async function launchFieldLab(args) {
  const {values}=parseArgs({args,options:{scenario:{type:'string'},replay:{type:'string'},
    'game-runtime':{type:'string'},'no-open':{type:'boolean'},trace:{type:'string'},repeat:{type:'string'},
    concept:{type:'string',multiple:true},select:{type:'string',multiple:true}}});
  require(Boolean(values.scenario)!==Boolean(values.replay) && !(values.trace && values['no-open']),fieldLabUsage);
  const repeat=Number(values.repeat??1);
  require(Number.isSafeInteger(repeat) && repeat>=1 && (!values.repeat || values.trace),fieldLabUsage);
  let source=values.scenario, replay;
  if (values.replay) {
    replay=JSON.parse(await readFile(values.replay,'utf8'));
    require(string(replay.scenario) && /^[a-f0-9]{40}$/.test(replay.kernelRevision),'A replay needs its scenario and exact kernel revision.');
    source=path.resolve(path.dirname(values.replay),replay.scenario);
  }
  const launch=await readFieldLabScenario(source,values['game-runtime'],replay);
  if(values.concept?.length || values.select?.length){
    const {compileFieldLabConcept}=await import('./concept-bot.mjs');
    const concepts=await Promise.all((values.concept??[]).map(async file=>
      compileFieldLabConcept(JSON.parse(await readFile(file,'utf8')))));
    require(new Set(concepts.map(row=>row.concept.id)).size===concepts.length,'Use unique concept card IDs.');
    const cards=new Map();
    for(const choice of values.select??[]){
      const [robot,id,...extra]=choice.split('=');
      require(!extra.length && !cards.has(robot) && launch.input.scenario.robots.some(row=>row.alliance[0]+row.slot===robot)
        && concepts.some(row=>row.concept.id===id),'Choose a loaded concept and existing slot as ROBOT=CONCEPT.');
      cards.set(robot,id);
    }
    launch.input.concepts=concepts;
    launch.input.conceptSelection=Object.fromEntries(cards);
  }
  if (values.trace) {
    const gameModel=await launch.runtime.loadReferee();
    try {
      const referee=gameModel.referee(launch.input.game);
      const matches=[];
      for (let i=0;i<repeat;i++) {
        const lab=createFieldLab(launch.input,referee);
        try {
          lab.advance(lab.horizon);
          matches.push(lab.result);
        } finally {
          lab.close();
        }
      }
      const output=values.repeat===undefined?matches[0]:{matches};
      await writeFile(values.trace,JSON.stringify(output,null,2)+'\n',{flag:'wx'});
    } finally {
      gameModel.close();
    }
    return;
  }
  const {server,url}=await serve(launch);
  console.log(url);
  if (!values['no-open']) await openBrowser(url).catch(error => console.error('Open '+url+' in your browser. '+error.message));
  process.once('SIGINT',() => server.close());
  process.once('SIGTERM',() => server.close());
}
