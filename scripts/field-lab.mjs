import {createRehearsalMotion} from './rehearsal-motion.mjs';
import {fieldGeometry} from './field-rehearsal-geometry.mjs';
import {createFieldLabGame} from './field-lab-physics.mjs';
import {createRefereeSession} from './field-lab-referee.mjs';

const tick = .05;
const roundTime = t => Number(t.toFixed(9));

function motionModel(scenario, bindings) {
  const idle='Hold position';
  const programs={idle:{label:idle,steps:[]}};
  const roster=scenario.robots.map(({alliance,slot,start,heading,program,body={}}) => {
    const side=alliance.toLowerCase(), id=alliance[0]+slot, physical={...scenario.body,...body};
    const {intake,bumperBand,...rest}=physical;
    const steps=program.map(row => ({...row,frame:'field'}));
    programs[id]={label:id,steps};
    const plans=Object.fromEntries(bindings.phases.map(p => [p.name,p.control==='NO_CONTROL' ? 'idle' : id]));
    return {id,side,slot,start,heading,plans,...rest,bumperBand,
      intake:{widthIn:intake.widthM,extensionIn:intake.extensionM}};
  });

  // Program steps are assigned to the official control phase containing their scheduled start.
  for (const robot of roster) {
    const program=programs[robot.id];
    program.byPeriod=Object.fromEntries(bindings.phases.map(p => [p.name,program.steps.filter(
      step => (step.notBefore??0)>=p.start && (step.notBefore??0)<p.end)]));
    program.steps=[];
  }
  const periods=bindings.phases.map(p => ({name:p.name,
    seconds:Math.floor((p.end-p.start+1e-8)/tick)*tick}));
  return {
    periods,programs,roster,defaults:{orders:Array(bindings.slots).fill('idle')},
    mirror:{redX:false,redY:false},setups:['project'],resourceLabel:'shared lane',waitCycles:scenario.waitCycles
  };
}

function nativeObstacles(items, keys) {
  return keys.flatMap(key => {
    const row=items[key];
    if (!row?.pieces?.length) throw Error(key+' needs native fixed shape geometry for the planar obstruction.');
    return row.pieces.map(piece => ({name:key,poly:piece.plan,low:piece.band?.[0]??0,kind:'solid'}));
  });
}

function robotFacts(r, geom, project, ground, cargo) {
  const {bands={},touches,extraParts={}}=project??{};
  const plan=geom.footprint(r.p,r);
  const hasGround=r.height>0 && (bands.ROBOT?.[0]??0)===0;
  return {alliance:r.side.toUpperCase(),slot:r.slot,parts:{
    ROBOT:{plan,band:bands.ROBOT??[0,r.height]},
    BUMPERS:{plan,band:bands.BUMPERS??r.bumperBand},...extraParts
  },touches:[
    ...(touches??(hasGround?[{other:ground,kind:'SUPPORT',part:'ROBOT'}]:[])),
    ...cargo.map(piece => ({other:piece.id,kind:'CONTACT'}))
  ]};
}

/** Build a private rehearsal from the selected native game, exact field copies and the team's physical policies. */
export function createFieldLab(input, gameModel) {
  const {scenario,selection,game}=input;
  const referee=createRefereeSession(gameModel.referee(game),selection,scenario.reading);
  try {
    return startFieldLab(input,referee);
  } catch (error) {
    referee.close();
    throw error;
  }
}

function startFieldLab(input,referee) {
  const {scenario,bindings,geometry,selection,provenance}=input;
  const {horizon,readings,times}=referee.schedule;
  const clock=readings.find(row => row.reading===referee.modeledReading).match_end;
  if (scenario.reading===undefined && new Set(readings.map(row => row.match_end)).size>1) {
    throw Error('The referee readings give different clocks. Choose an explicit modeled reading and restart.');
  }
  if (clock!==bindings.phases.at(-1)?.end) {
    throw Error('The selected reading has a different clock from the installed control phases. Its native control phases are required.');
  }
  if (bindings.alliances!==2) throw Error('The planar Field Lab needs a two-alliance game.');
  const model=motionModel(scenario,bindings);
  if (model.periods.some(p => p.seconds<tick)) throw Error('A native control phase is shorter than one planar motion tick.');
  const obstacles=nativeObstacles(bindings.items,scenario.obstacles);
  const geom=fieldGeometry(undefined,{boundary:geometry.boundary,obstacles,setups:model.setups});
  const effect=createFieldLabGame({...input,geom},referee);
  const motion=createRehearsalMotion({geom,model,game:{
    ...effect, observe() {}
  },field:{},metresPerUnit:1,robotSlots:bindings.slots});
  const sim=motion.create(model.roster,'project');
  sim.paused=false;
  const moments=scenario.observations;
  const customRobots=new Map();
  let time=0, budget=0, phaseIndex=0, motionTicks=0, scheduleIndex=0, witnessIndex=0;
  let outcome;
  const timeline=[], violations=[];

  function report() {
    const witness=moments[witnessIndex]?.t===time ? moments[witnessIndex++] : null;
    for (const [id,observation] of Object.entries(witness?.robots??{})) {
      customRobots.set(id,observation);
    }
    const {pieces,events}=effect.observe(sim,time);
    const robots=Object.fromEntries(sim.robots.map(r => [r.id,
      robotFacts(r,geom,customRobots.get(r.id),scenario.ground,sim.game.cargo[r.id])]));
    const reply=referee.report({t:time,robots,pieces,events,states:witness?.states,settings:witness?.settings});
    if (reply) {
      timeline.push(...reply.changes);
      violations.push(...reply.violations);
    }
    if (times[scheduleIndex]===time) scheduleIndex++;
  }

  function complete() {
    const periods=sim.phaseHistory.map(({robots,...phase}) => ({...phase,
      robots:robots.map(({travelIn,...robot}) => ({...robot,travelM:travelIn}))}));
    outcome={provenance,selection,source:{season:scenario.season??null,game:input.gameName,documents:input.edition},
      roleSelection:input.roleSelection,replay:scenario.id,motionEnd:clock,observationHorizon:horizon,
      motion:{events:sim.game.events,periods,waitCycles:sim.waitCycleLog},
      ...referee.finish()};
  }

  if (moments.some(w => w.t>horizon)) throw Error('Project observations must occur within the native observation horizon.');
  report();

  function advance(elapsed) {
    if (!Number.isFinite(elapsed) || elapsed<0) throw Error('Use nonnegative playback time.');
    budget=roundTime(Math.min(horizon,budget+elapsed));
    while (!outcome) {
      const phase=bindings.phases[phaseIndex];
      const end=phase?.end ?? Infinity;
      const nextMotion=phase && !sim.ended ? roundTime(phase.start+(motionTicks+1)*tick) : Infinity;
      const next=Math.min(nextMotion,end,times[scheduleIndex]??Infinity,moments[witnessIndex]?.t??Infinity,effect.nextEvent(sim));
      if (next>budget) return;
      time=next;
      if (time===nextMotion) {
        referee.startTick();
        motion.advance(sim,tick);
        motionTicks++;
      }
      report();
      if (time===end) {
        phaseIndex++;
        motionTicks=0;
        if (phaseIndex<bindings.phases.length) {
          motion.nextPhase(sim);
          sim.paused=false;
        }
      }
      if (time===horizon) complete();
    }
  }

  return {advance,close:referee.close,geom,sim,timeline,violations,clock,horizon,
    get time() { return time; }, get result() { return outcome; }};
}
