import {createScoreAssessment} from './score-assessment.mjs';
import {inlineThemeFonts} from './theme-fonts.mjs';
import {loadScoreObservations,scoreProfileForOutput} from './score-observations.mjs';
import {allocateOpeningTasks} from './auto-allocation.mjs';
import {createFieldPieceMotion} from './field-piece-motion.mjs';
import { createRehearsalGame,rehearsalFindings } from './rehearsal-game.mjs';
import { createMatchSeries, createRehearsalSetup } from './rehearsal-series-core.mjs';
import { createTerminalRehearsal } from './rehearsal-terminal.mjs';
import {verifyRuleValues} from './rule-register.mjs';
import {validateWeightLimits} from './weight-limits.mjs';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { analyzeWindow } from './kickoff-window.mjs';
import { routeStudy } from './kickoff-routes.mjs';
import {framePlan,starterFrameProfile} from './frame-profile.mjs';
import { fieldGeometry } from './field-rehearsal-geometry.mjs';
import {createRehearsalMotion} from './rehearsal-motion.mjs';
import { createFieldRehearsal } from './field-rehearsal.mjs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { applyProfileDefaults, compileConceptBot, validateConceptBot } from './concept-bot.mjs';
import { createArcModel } from './concept-arc.mjs';

const plugin = new URL('../', import.meta.url);
const positive = n => Number.isFinite(n) && n > 0;
const label = s => typeof s === 'string' && s.trim().length > 0;

function verifyMatchClock(phases, periods) {
  let phaseIndex = 0;
  let elapsedTicks = 0;
  for (const period of periods) {
    const phase = phases[phaseIndex];
    const parent = period.scoringPhase === undefined ? period.name : period.scoringPhase;
    if (!phase || parent !== phase.name) {
      throw Error('Rehearsal period ' + period.name + ' must belong to the next scoring phase: ' + (phase?.name ?? 'match already complete'));
    }
    elapsedTicks += period.seconds * 20;
    const phaseTicks = phase.seconds * 20;
    if (elapsedTicks > phaseTicks) throw Error('Rehearsal exceeds the scoring clock for ' + phase.name);
    if (elapsedTicks === phaseTicks) {
      phaseIndex++;
      elapsedTicks = 0;
    }
  }
  if (phaseIndex < phases.length) throw Error('Rehearsal does not complete the scoring clock for ' + phases[phaseIndex].name);
}

function sourceLocator(s) {
  if(!label(s) || s!==s.trim() || /[\u0000-\u001f\u007f]/u.test(s))return false;
  if(/^https?:\/\//i.test(s)){
    try {const u=new URL(s);return Boolean(u.hostname) && !u.username && !u.password;} catch {return false;}
  }
  const file=s.replaceAll('\\','/');
  return !file.startsWith('/') && !/^[a-z][a-z0-9+.-]*:/i.test(file) &&
    file.split('/').every(part=>part && part!=='.' && part!=='..');
}

export function initialTrial(p) {
  const seed=p.trial || p.rehearsal?.defaults;
  const relative=Math.min(p.field.length,p.field.width)/12;
  const shape=seed?.frameProfile??p.frameProfile??(seed?undefined:starterFrameProfile());
  return {...(shape?{frameProfile:shape}:{}),length:seed?.length ?? relative,width:seed?.width ?? relative,height:seed?.height ?? relative,
    heading:seed?.heading ?? 0,x:p.trial?.x ?? p.field.length/4,y:p.trial?.y ?? p.field.width/3};
}

export function validateProfile(p) {
  if (p && Object.hasOwn(p,'manualBinding') && !Object.hasOwn(p,'ruleRegister')) throw Error('A reviewed manual binding requires its source register.');
  if (p && Object.hasOwn(p,"ruleRegister")) verifyRuleValues(p.ruleRegister,p);
  if (!p || (p.season!==undefined && !Number.isInteger(p.season)) || !label(p.game) || !label(p.edition) ||
      !sourceLocator(p.manual) || p.units !== 'in') {
    throw Error('Specify a game, edition, manual URL or project-relative source file, and inch units.');
  }
  if (![p.field?.length, p.field?.width].every(positive) || !label(p.field.source)) {
    throw Error('Field extents need positive dimensions and a source section.');
  }
  if(p.trial && (![p.trial.length,p.trial.width,p.trial.height].every(positive) ||
     p.trial.heading!==undefined && (!Number.isFinite(p.trial.heading) || Math.abs(p.trial.heading)>180) ||
     ['x','y'].some((axis,i)=>p.trial[axis]!==undefined && (!Number.isFinite(p.trial[axis]) ||
       p.trial[axis]<0 || p.trial[axis]>[p.field.length,p.field.width][i])))) throw Error('Invalid trial box or starting pose.');
  const trial=initialTrial(p);
  framePlan(trial.length,trial.width,trial.frameProfile,0,25.4);
  if(p.rehearsal?.defaults){
    const body=p.rehearsal.defaults;
    framePlan(body.length,body.width,body.frameProfile??p.frameProfile,body.bumper,25.4);
  }
  if (!p.limits || ![p.limits.height, p.limits.perimeter].every(n => n === null || positive(n)) ||
      !label(p.limits.source)) throw Error('Provide sourced limits or use null for an unknown.');
  if (p.weightLimits!==undefined) validateWeightLimits(p.weightLimits);
  if (!label(p.geometrySource) || !label(p.omissions) || !Array.isArray(p.landmarks) || !Array.isArray(p.levels)) {
    throw Error('Describe the geometry, source sections and omissions.');
  }
  for (const m of p.landmarks) {
    if (!label(m.name) || !Number.isFinite(m.x) || m.x < 0 || m.x > p.field.length ||
        !Number.isFinite(m.y) || m.y < 0 || m.y > p.field.width || !positive(m.acrossFlats) ||
        !positive(m.height) || ![4, 6, 8].includes(m.sides)) throw Error('Invalid landmark.');
  }
  if (!p.levels.every(v => label(v.name) && positive(v.height))) throw Error('Invalid height reference.');
  if (p.scoring) {
    const {source, inventory, phases, targets}=p.scoring;
    const count=n=>Number.isSafeInteger(n) && n>=0;
    if (!label(source) || ![inventory,phases,targets].every(a=>Array.isArray(a) && a.length) ||
        !inventory.every(i=>label(i.piece) && count(i.total) && label(i.distribution)) ||
        !phases.every(v=>label(v.name) && positive(v.seconds)) || new Set(phases.map(v=>v.name)).size!==phases.length ||
        !targets.every(t=>label(t.name) && inventory.some(i=>i.piece===t.piece) &&
          Array.isArray(t.points) && t.points.length===phases.length && t.points.every(count) &&
          (t.cap===undefined || count(t.cap)))) throw Error('Invalid scoring profile inventory, phases or targets.');
  }
  const map=p.scoring?.fieldMap;
  if (map) {
    const locations=a=>Array.isArray(a) && a.length>0 && a.every(q=>Array.isArray(q) && q.length===2 &&
      q.every(Number.isFinite) && q[0]>=0 && q[0]<=p.field.length && q[1]>=0 && q[1]<=p.field.width);
    if (!label(map.basis) || !locations(map.starts) || !map.sources || !map.targets ||
        !Array.isArray(map.routes) || !map.routes.length ||
        !map.routes.every(r=>p.scoring.inventory.some(i=>i.piece===r.piece) && locations(map.sources[r.piece]) &&
          (!r.autoSource || locations(map.sources[r.autoSource])) && locations(map.targets[r.goal]) &&
          Object.entries(r.sourceByPhase || {}).every(([name,key])=>p.scoring.phases.some(v=>v.name===name) && locations(map.sources[key])) &&
          (!r.preloadPhases || Array.isArray(r.preloadPhases) && r.preloadPhases.every(name=>p.scoring.phases.some(v=>v.name===name)))) ||
        (map.mirror && (typeof map.mirror.redX!=='boolean' || typeof map.mirror.redY!=='boolean')) ||
        !p.scoring.targets.every(t=>map.routes.some(r=>r.piece===t.piece && r.goal===t.goal))) {
      throw Error('Each modeled opportunity needs starting slots, piece locations and a compatible scoring location.');
    }
  }
  if(p.rehearsal){
    const r=p.rehearsal, pt=q=>Array.isArray(q) && q.length===2 && q.every(Number.isFinite);
    const nonnegative=n=>Number.isFinite(n) && n>=0;
    const labels=a=>Array.isArray(a) && a.length>0 && a.every(label) && new Set(a).size===a.length;
    if(r.schema!=='field-rehearsal/v1' || !label(r.basis) || !label(r.boundsNote) || !labels(r.sources) ||
      !label(r.resourceLabel) || !labels(r.setups) || !Array.isArray(r.planes) ||
      !r.planes.every(f=>label(f.name) && pt(f.at) && Number.isFinite(f.inwardDeg)) ||
      !Array.isArray(r.obstacles) || !r.obstacles.every(o=>label(o.name) && label(o.kind) &&
        Array.isArray(o.poly) && o.poly.length>=3 && o.poly.every(pt) &&
        (nonnegative(o.lower) || (o.lower && r.setups.every(s=>nonnegative(o.lower[s]))))) ||
      !Array.isArray(r.bands) || !r.bands.every(v=>pt(v.from) && pt(v.to)) ||
      !Array.isArray(r.starts) || r.starts.length!==3 || !r.starts.every(pt) ||
      typeof r.mirror?.redX!=='boolean' || typeof r.mirror.redY!=='boolean' ||
      !Array.isArray(r.periods) || !labels(r.periods.map(v=>v.name)) ||
      !r.periods.every(v=>positive(v.seconds) && Number.isSafeInteger(v.seconds*20)) ||
      !r.programs || !Object.keys(r.programs).length) throw Error('Invalid rehearsal geometry, setups, starts or periods.');
    if (r.waitCycles!==undefined && r.waitCycles!=='yield') throw Error('Set rehearsal.waitCycles to "yield" or omit it.');
    if (p.scoring) verifyMatchClock(p.scoring.phases,r.periods);
    else if (r.periods.some(v=>v.scoringPhase!==undefined)) throw Error('A rehearsal scoringPhase needs a scoring clock.');
    for(const ob of r.obstacles){
      // Require a consistently wound convex polygon with no degenerate edges.
      let sign=0;
      for(let i=0;i<ob.poly.length;i++){
        const a=ob.poly[i],b=ob.poly[(i+1)%ob.poly.length],c=ob.poly[(i+2)%ob.poly.length];
        const cross=(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]);
        if(!cross || (sign && Math.sign(cross)!==sign))throw Error('Use a convex rehearsal obstacle polygon.');
        sign=Math.sign(cross);
      }
    }
    const d=r.defaults;
    if(!d || ![d.length,d.width,d.height,d.speed].every(positive) || d.speed>500 ||
       !Number.isFinite(d.heading) || !nonnegative(d.bumper) || !Array.isArray(d.orders) || d.orders.length!==3 ||
       !d.orders.every(k=>Object.hasOwn(r.programs,k)))throw Error('Invalid rehearsal robot defaults.');
    // Optional target entry regions and robot limits. A ranged output can score only through an entry; the arc
    // check (scripts/concept-arc.mjs) reads it. Each factId names the rule-register fact that supports the value.
    // entry: {centerIn:[x,y,z], kind:'window', widthIn, heightIn, facingDeg, factId} or {centerIn, kind:'ring', radiusIn, factId}.
    // robotLimits: all four keys, each {value>0, factId} or null for unknown. A bare number is refused, so every
    // limit stays traceable to its fact. Weight limits are in weightLimits.
    const only=(o,keys)=>o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).every(k=>keys.includes(k) && o[k]!==undefined);
    for(const s of r.stations ?? []){
      if(s?.entry===undefined)continue;
      const e=s.entry,c=e?.centerIn;
      if(s.kind!=='scoring')throw Error('Only a scoring station may carry an entry region: '+s.id+'.');
      const shape=e?.kind==='window' ? only(e,['centerIn','kind','widthIn','heightIn','facingDeg','factId']) &&
          positive(e.widthIn) && positive(e.heightIn) && Number.isFinite(e.facingDeg) && Math.abs(e.facingDeg)<=360 :
        e?.kind==='ring' && only(e,['centerIn','kind','radiusIn','factId']) && positive(e.radiusIn);
      if(!shape || !label(e.factId) || !Array.isArray(c) || c.length!==3 || !c.every(Number.isFinite) ||
         c[0]<0 || c[0]>p.field.length || c[1]<0 || c[1]>p.field.width || c[2]<0) {
        throw Error('Give the entry of scoring station '+s.id+' a centerIn [x, y, z] on the field in inches, a factId and either ' +
          'kind "window" with widthIn, heightIn and facingDeg or kind "ring" with radiusIn.');
      }
    }
    if(r.robotLimits!==undefined){
      const keys=['perimeterIn','startingHeightIn','maxHeightIn','maxExtensionIn'],l=r.robotLimits;
      if(l?.massLb!==undefined)throw Error('rehearsal.robotLimits.massLb is not read: move the mass limit to weightLimits, under the name "inspection".');
      if(!only(l,keys) || !keys.every(k=>l[k]===null || only(l[k],['value','factId']) && positive(l[k].value) && label(l[k].factId))) {
        throw Error('Give rehearsal.robotLimits perimeterIn, startingHeightIn, maxHeightIn and maxExtensionIn, ' +
          'each {value, factId} with a positive value, or null for an unknown limit.');
      }
      if(l.maxHeightIn && l.startingHeightIn && l.maxHeightIn.value<l.startingHeightIn.value) {
        throw Error('rehearsal.robotLimits.maxHeightIn cannot be below startingHeightIn.');
      }
      // limits {perimeter, height} and robotLimits state the same rules; where both are known they must agree.
      for(const [older,newer,name] of [[p.limits.perimeter,l.perimeterIn,'perimeter'],[p.limits.height,l.startingHeightIn,'starting height']]) {
        if(older!==null && newer!==null && older!==newer.value) {
          throw Error('The '+name+' limit differs: limits gives '+older+' in and rehearsal.robotLimits gives '+newer.value+' in. Keep one value.');
        }
      }
    }
    // Embedded concept bots: {document, record}, where record is the document compiled against this profile.
    // A robot names one with concept: "<id>" on rehearsal.defaults or a roster row.
    const concepts=new Set();
    if(r.concepts!==undefined){
      if(!Array.isArray(r.concepts))throw Error('Give rehearsal.concepts as an array of {document, record}.');
      r.concepts.forEach((c,i)=>{
        const at='rehearsal.concepts['+i+']';
        if(!only(c,['document','record']) || !c.document || !c.record)throw Error(at+' needs exactly a document and its compiled record.');
        try{validateConceptBot(c.document);}catch(error){throw Error(at+'.document.'+error.message);}
        if(concepts.has(c.document.id))throw Error(at+': duplicate concept ID '+c.document.id+'.');
        concepts.add(c.document.id);
        if(!isDeepStrictEqual(c.record,compileConceptBot(applyProfileDefaults(c.document,p)))) {
          throw Error(at+'.record differs from concept '+c.document.id+' compiled against this profile. Embed it again with kickoff --concept.');
        }
      });
    }
    const rows=[['rehearsal.defaults',d],...(Array.isArray(d.roster)?d.roster:[]).map((row,i)=>['rehearsal.defaults.roster['+i+']',row]),
      ...(Array.isArray(r.series?.matches)?r.series.matches:[]).flatMap((m,j)=>(Array.isArray(m?.roster)?m.roster:[])
        .map((row,i)=>['rehearsal.series.matches['+j+'].roster['+i+']',row]))];
    for(const [where,row] of rows)if(row?.concept!==undefined && !concepts.has(row.concept)) {
      throw Error(where+'.concept names '+JSON.stringify(row.concept)+', which is not embedded in rehearsal.concepts.');
    }
    const waypoint=w=>w && label(w.label) && (!w.frame || ['alliance','field'].includes(w.frame)) &&
      (w.lock===undefined || w.lock===true || label(w.lock)) && (w.release===undefined || w.release===true && Boolean(w.lock)) &&
      (w.dwell===undefined || nonnegative(w.dwell)) && (pt(w.at) || (w.at && (pt(w.at.blue) && pt(w.at.red) ||
        pt(w.at.default) && Object.values(w.at.slots || {}).every(pt))));
    createRehearsalGame(p);
    const terminal=createTerminalRehearsal(p);
    if(terminal)for(const match of r.series?.matches ?? []){
      const robots=match.roster.map(row=>({...row,id:(row.side==='blue'?'B':'R')+row.slot}));
      terminal.start(robots,match.endgameAtRestAfterS,match.setup ?? r.setups[0]);
    }
    // A concept robot turns toward a step's requiredHeading, in field-frame degrees.
    for(const [name,program] of Object.entries(r.programs))for(const steps of [program?.steps,...Object.values(program?.byPeriod ?? {})]) {
      for(const step of Array.isArray(steps)?steps:[])if(step && Object.hasOwn(step,'requiredHeading') &&
        !(Number.isFinite(step.requiredHeading) && Math.abs(step.requiredHeading)<=360)) {
        throw Error('Program '+name+' step "'+step.label+'" needs requiredHeading in degrees between -360 and 360.');
      }
    }
    for(const program of Object.values(r.programs)){
      if(!label(program.label) || !Array.isArray(program.steps) || !program.steps.every(waypoint) ||
         Object.entries(program.byPeriod || {}).some(([name,steps])=>!r.periods.some(p=>p.name===name) ||
           !Array.isArray(steps) || !steps.every(waypoint)))throw Error('Invalid rehearsal behavior or waypoint.');
    }
  }
  return p;
}

// Append concept-bot documents to rehearsal.concepts, each with its record compiled against this profile
// (so a missing mass takes the profile's default). Duplicate IDs are refused.
export function embedConcepts(profile, documents) {
  if(!documents.length)return profile;
  if(!profile.rehearsal)throw Error('A concept bot needs a profile with a rehearsal.');
  const out=structuredClone(profile),list=out.rehearsal.concepts ??= [];
  for(const document of documents){
    validateConceptBot(document);
    if(list.some(c=>c.document?.id===document.id))throw Error('Concept '+document.id+' is already embedded in rehearsal.concepts.');
    list.push({document:structuredClone(document),record:compileConceptBot(applyProfileDefaults(document,out))});
  }
  return out;
}

export function rulesModel(profile) {
  validateProfile(profile);
  const {routeHypotheses: previous, ...model}=profile;
  if(!model.scoring?.fieldMap) return model;
  const hypotheses=[],trial=initialTrial(model),width=Math.max(trial.length,trial.width);
  for(const phase of model.scoring.phases) for(const route of model.scoring.fieldMap.routes) {
    const study=routeStudy(model,route.piece,route.goal,phase.name,null,width);
    hypotheses.push({phase:phase.name,piece:route.piece,destination:route.goal,
      trialBoxWidthIn:width,routeIn:study.line,lengthIn:study.length,traffic:study.traffic});
  }
  return {...model,routeHypotheses:hypotheses};
}

export async function buildLab(input, destination, comparison) {
  const profile=rulesModel(input);
  const asset = name => readFile(new URL('templates/kickoff/' + name, plugin), 'utf8');
  const [page, renderer, controls, opportunities, rehearsalUI] = await Promise.all(['index.html', 'scene.js', 'lab.js', 'opportunities.js', 'rehearsal.js'].map(asset));
  const json = JSON.stringify(profile).replaceAll('<', '\\u003c');
  const replacements={
    'ROLE COMPARISON':JSON.stringify(comparison ? {
      files:comparison.files,roles:comparison.roles,contexts:comparison.contexts.map(({id,basis})=>({id,basis})),side:comparison.side,
      cells:comparison.cells.map(({role,context,match,roster,focal,ordinary,terminal,margin,regret,byRobot})=>
        ({role,context,match,roster,focalId:(focal.side==='blue'?'B':'R')+focal.slot,ordinary,terminal,margin,regret,byRobot}))
    } : null).replaceAll('<','\\u003c'),
    PROFILE:json, SCENE:renderer, LAB:controls, 'ROUTE MODEL':routeStudy.toString(), 'WINDOW MODEL':analyzeWindow.toString(),
    'REHEARSAL MODEL':[framePlan.toString(),starterFrameProfile.toString(),initialTrial.toString(),fieldGeometry.toString(),createFieldPieceMotion.toString(),allocateOpeningTasks.toString(),createScoreAssessment.toString(),createArcModel.toString(),createRehearsalGame.toString(),rehearsalFindings.toString(),createTerminalRehearsal.toString(),createRehearsalMotion.toString(),createFieldRehearsal.toString(),createMatchSeries.toString(),createRehearsalSetup.toString(),
      'const rehearsal=createFieldRehearsal(profile); const rehearsalNotes=[];'].join('\n'),
    OPPORTUNITIES:opportunities, 'REHEARSAL UI':rehearsalUI, 'THEME FONTS':inlineThemeFonts()
  };
  // Match the original template once. Project-owned strings may legitimately contain a template marker.
  const output=page.replace(/\/\* ([A-Z ]+) \*\//g,(token,key)=>Object.hasOwn(replacements,key)?replacements[key]:token);
  await writeFile(destination, output, {flag: 'wx'});
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args=process.argv.slice(2),conceptFiles=[];
    if (args.includes('--help') || args.includes('--scenario') || args.includes('--replay')) {
      const {fieldLabUsage,launchFieldLab}=await import('./launch-field-lab.mjs');
      if (args.includes('--help')) console.log(fieldLabUsage+'\n       node scripts/kickoff.mjs --replay REPLAY.json [--game-runtime DIRECTORY] [--no-open | --trace MATCH.json]');
      else await launchFieldLab(args);
    } else {

    const usage='Usage: node scripts/kickoff.mjs --profile project.json [--concept concept.json ...] (--model-output rules.json | --output field.html)';
    if(args[0]==='--season')throw Error('Supply a project-owned profile with --profile. A season number cannot identify the rules edition and geometry.');
    let input,out,destination;
    for(let i=0;i<args.length;i+=2){
      const [option,value]=[args[i],args[i+1]];
      if(value===undefined || value.startsWith('--'))throw Error(usage);
      if(option==='--profile' && input===undefined)input=value;
      else if(option==='--concept')conceptFiles.push(value);
      else if(['--output','--model-output'].includes(option) && out===undefined)[out,destination]=[option,value];
      else throw Error(usage);
    }
    if(!input || !out)throw Error(usage);
    const documents=[];
    for(const file of conceptFiles){
      const document=JSON.parse(await readFile(file,'utf8'));
      try{validateConceptBot(document);}catch(error){throw Error(file+': '+error.message);}
      documents.push(document);
    }
    const profile=validateProfile(embedConcepts(validateProfile(await loadScoreObservations(JSON.parse(await readFile(input,'utf8')),input)),documents));
    if(out==='--model-output') {
      const pluginRoot=await realpath(fileURLToPath(plugin));
      const parent=await realpath(path.dirname(path.resolve(destination)));
      const relative=path.relative(pluginRoot,parent);
      if(!relative || (!path.isAbsolute(relative) && relative!=='..' && !relative.startsWith('..'+path.sep))){
        throw Error('Save the rules model in your team project, outside the plugin checkout or installed plugin folder.');
      }
      await writeFile(destination,JSON.stringify(scoreProfileForOutput(rulesModel(profile),input,destination),null,2)+'\n',{flag:'wx'});
    } else {
      await buildLab(profile,destination);
    }
    console.log(path.resolve(destination));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
