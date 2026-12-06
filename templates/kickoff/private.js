import {loadGameModel} from './runtime/referee.mjs';
import {createFieldLab} from './scripts/field-lab.mjs';

const byId=id => document.getElementById(id);
const canvas=byId('field'), context=canvas.getContext('2d');
const timeFormat=new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:9,useGrouping:false});
const fmt=t => timeFormat.format(t)+' s';
const row=(list,text,t) => {
  const li=document.createElement('li');
  if (t!==undefined) {
    const time=document.createElement('span');
    time.className='timestamp';
    time.textContent=fmt(t);
    li.append(time);
  }
  li.append(text);
  list.append(li);
};
const save=(value,name,type) => {
  const url=URL.createObjectURL(new Blob([value],{type}));
  const link=document.createElement('a');
  link.download=name;
  link.href=url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url),1000);
};

async function loadPracticeGame(source, hashes) {
  async function read(name, expected) {
    const response=await fetch(new URL(name,source));
    if (!response.ok) throw Error('The kernel could not provide '+name+' for this practice match.');
    const bytes=await response.arrayBuffer();
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    const actual=Array.from(digest,byte=>byte.toString(16).padStart(2,'0')).join('');
    if (actual!==expected) throw Error('The practice match needs its exact native kernel data.');
    return new TextDecoder().decode(bytes);
  }
  const [snapshot,extracted,authored]=await Promise.all([
    read('snapshot.json',hashes.snapshotSha256),
    read('field/extracted.json',hashes.extractedSha256),
    read('field/authored.json',hashes.authoredSha256)
  ]);
  return {snapshot,field:{extracted,authored}};
}

try {
  const response=await fetch(new URL('./config.json',import.meta.url));
  if (!response.ok) throw Error('The Field Lab scenario could not be loaded.');
  const {input: initial, wheel, practice, gameSource}=await response.json();
  let input=initial;
  const pyodide=new URL('./runtime/pyodide/',import.meta.url);
  const [game,nativeGame]=await Promise.all([
    loadGameModel({wheel:new URL(wheel,import.meta.url),pyodide:new URL('pyodide.mjs',pyodide).href,indexURL:pyodide.href}),
    practice?loadPracticeGame(gameSource,input.gameInput):input.game
  ]);
  const [major,minor]=String(game.python).split('.').map(Number);
  if (!(major>3 || major===3 && minor>=14) || game.pyodide!==input.provenance.pyodideVersion) {
    throw Error('The browser did not load the prepared kernel runtime. Run game-model setup with --prepare-game-runtime.');
  }
  let lab, playing=false, requested=0, previous=0;
  const assignment={...input.conceptSelection};
  const launched=performance.now(), status=byId('status');
  const referee=game.referee(nativeGame);
  function identify() {
    const title=typeof input.gameName==='string'?input.gameName:'Kernel game';
    byId('game').textContent=title+' · '+input.scenario.id;
    byId('context').textContent=input.selection.level+' · kernel '+input.provenance.revision.slice(0,8);
    byId('basis').textContent=input.scenario.basis??'Prescribed team behavior. Ballistic passage is modeled without drag or contact in flight.';
    byId('source-list').replaceChildren();
    row(byId('source-list'),'Kernel revision '+input.provenance.revision);
    for (const document of input.edition) {
      if (document.kind==='MANUAL') row(byId('source-list'),'Manual '+(typeof document.edition==='string'?document.edition:document.trace?.labels?.join(', ')));
    }
    for (const key of [...input.scenario.supplies.map(s => s.key),...input.scenario.targets]) row(byId('source-list'),key);
  }
  const bounds=[0,1].map(i => [Math.min(...input.geometry.boundary.map(p => p[i])),Math.max(...input.geometry.boundary.map(p => p[i]))]);
  const scale=Math.min((canvas.width-38)/(bounds[0][1]-bounds[0][0]),(canvas.height-38)/(bounds[1][1]-bounds[1][0]));
  const map=([x,y]) => [canvas.width/2+scale*(x-(bounds[0][0]+bounds[0][1])/2),canvas.height/2-scale*(y-(bounds[1][0]+bounds[1][1])/2)];
  const fieldDetails=practice?JSON.parse(nativeGame.field.extracted).items
    .filter(item=>input.scenario.ground!==item.of+' '+item.alliance+' '+item.copy)
    .flatMap(item=>(item.pieces??[]).map(piece=>({...piece,alliance:item.alliance}))) : [];
  function polygon(points,fill,stroke) {
    context.beginPath();
    for (const [i,p] of points.entries()) i?context.lineTo(...map(p)):context.moveTo(...map(p));
    context.closePath();
    if (fill) {context.fillStyle=fill;context.fill();}
    if (stroke) {context.strokeStyle=stroke;context.stroke();}
  }
  function draw() {
    context.clearRect(0,0,canvas.width,canvas.height);
    polygon(lab.geom.boundary,'#23443b','#a1b9a9');
    context.save();
    context.clip();
    for (const {plan,band,alliance} of fieldDetails) {
      const floorMark=Number.isFinite(band[1]) && band[1]<=.003;
      const color=alliance==='blue'?'#547d9f':alliance==='red'?'#96645b':'#6f8a7e';
      polygon(plan,floorMark?color:'#36574e',floorMark?null:color);
    }
    context.restore();
    for (const solid of lab.geom.obstacles()) polygon(solid.poly,'#3e6054','#8aa99a');
    for (const key of input.scenario.targets) {
      const target=input.bindings.items[key];
      for(const outline of target.outline?[target.outline]:(target.pieces??[]).map(piece=>piece.plan))
        polygon(outline,'#52796b','#d7edce');
    }
    for (const p of [...lab.sim.game.motion.pieces,...lab.sim.game.staged.map(piece=>({...piece,p:piece.at,staged:true})),...lab.sim.game.placed.map(({piece,at})=>({...piece,p:at}))]) {
      context.beginPath();
      context.arc(...map(p.p),Math.max(2,p.radiusIn*scale),0,2*Math.PI);
      if (p.staged) {
        context.strokeStyle='#f3d895';
        context.stroke();
      } else {
        context.fillStyle='#f3d895';
        context.fill();
      }
    }
    const labelPixels=Math.max(15,Math.ceil(9*canvas.width/(canvas.clientWidth || canvas.width)));
    for (const r of lab.sim.robots) {
      polygon(lab.geom.footprint(r.p,r),r.side==='blue'?'#73c4ff':'#ff9382','#142b28');
      context.fillStyle='#142b28';
      context.font='bold '+labelPixels+'px Consolas, monospace';
      context.textAlign='center';
      context.textBaseline='middle';
      context.fillText(r.id,...map(r.p));
      const port=r.concept?.outputs.find(port=>port.id===r.portWork?.port);
      if(port){
        const turn={front:0,back:180,left:90,right:-90};
        const azimuth=(r.heading+turn[port.face]+(r.conceptAim?.[port.id]?.yaw??0))*Math.PI/180;
        context.beginPath();
        context.moveTo(...map(r.p));
        context.lineTo(...map([r.p[0]+Math.cos(azimuth)*.6,r.p[1]+Math.sin(azimuth)*.6]));
        context.strokeStyle='#142b28';
        context.stroke();
      }
    }
  }
  function present() {
    byId('clock').textContent=fmt(lab.time);
    byId('phase').textContent=lab.time>=lab.clock?'Referee assessment':lab.sim.phase.replace(/^period\./,'').replaceAll('-',' ');
    const events=byId('events');
    events.replaceChildren();
    const activity=[
      ...lab.sim.game.events.map(e => [e.t,(e.robot??e.alliance??'Field')+' '+e.operation+(e.piece?' '+e.piece:'')+
        (e.port?' via '+e.port:'')+(e.reason?' · '+e.reason:'')]),
      ...lab.timeline.map(e => [e.at,e.holder+' '+e.change.toLowerCase()+' '+e.state]),
      ...lab.violations.map(e => [e.begin,e.robot+' violates '+e.rule])
    ].sort((a,b) => a[0]-b[0]).slice(-18);
    for (const [t,text] of activity) row(events,text,t);
    if (!activity.length) row(events,'Waiting for a physical attempt or referee change.');
    draw();
    if (!lab.result) return;
    const {modeledReading,conditionalReadings,referee,motion,observationEnd,observationHorizon}=lab.result;
    const reading=referee?.readings.find(result => result.reading===modeledReading);
    const score=reading?.score.alliances;
    byId('final').textContent=score?(motion.physicalOpen.length?'Observed points · ':'')+
      'Blue '+score.BLUE.match_points.si+' / Red '+score.RED.match_points.si:reading?.score.error??'Match result open.';
    if (practice) {
      const entries=motion.events.filter(event=>event.operation==='entry');
      byId('observed-entries').hidden=!entries.length;
      for (const event of entries) row(byId('crossings'),event.robot+' · '+event.key+' · rim entry observed',event.t);
    }
    if (modeledReading!==null) row(byId('credits'),'Modeled reading '+modeledReading);
    for (const alternate of conditionalReadings) row(byId('credits'),'Conditional on this trajectory · '+alternate);
    for (const c of reading?.credits??[]) {
      row(byId('credits'),c.alliance+' · '+c.achievement+' × '+c.count+(c.checks?' at '+c.checks.join(', ')+' s':'')+
        (c.officials_call?' · officials’ call':c.asserted?' · asserted evidence':' · computed evidence'));
    }
    for (const u of reading?.undecided??[]) row(byId('open'),u.holder+' · '+u.test+' · '+u.missing);
    for (const u of motion.physicalOpen) row(byId('open'),u.robot+' · '+u.key+' · '+u.reason,u.t);
    byId('assessment').querySelector('summary').textContent=reading?'Credits and assessments ('+reading.credits.length+')':'Assessment pending';
    byId('open-findings').querySelector('summary').textContent='Undecided observations ('+
      ((reading?.undecided.length??0)+motion.physicalOpen.length)+')';
    byId('download').disabled=false;
    for (const id of ['step','finish','play']) byId(id).disabled=true;
    status.textContent=referee===null
      ?'Observed through '+fmt(observationEnd)+' of the '+fmt(observationHorizon)+' observation horizon. Downstream piece movement remains open.'
      :'Match assessed through '+fmt(observationHorizon)+'.'+(motion.physicalOpen.length?' Physical observations remain open.':'');
  }
  function advance(elapsed) {
    try {
      lab.advance(elapsed);
      present();
    } catch (problem) {
      playing=false;
      status.textContent=problem.message;
      for (const id of ['step','finish','play']) byId(id).disabled=true;
    }
  }
  function animate(now) {
    if (!playing || lab.result) return;
    const elapsed=previous?Math.min(.2,(now-previous)/1000):0;
    previous=now;
    advance(elapsed*5);
    if (playing && !lab.result) requested=requestAnimationFrame(animate);
  }
  function reset() {
    playing=false;
    cancelAnimationFrame(requested);
    lab?.close();
    lab=undefined;
    previous=0;
    byId('play').textContent='Play at 5×';
    byId('final').textContent='Pending through the observation horizon.';
    byId('observed-entries').hidden=true;
    byId('crossings').replaceChildren();
    byId('credits').replaceChildren();
    byId('open').replaceChildren();
    byId('download').disabled=true;
    try{
      lab=createFieldLab({...input,conceptSelection:assignment},referee);
    }catch(problem){
      context.clearRect(0,0,canvas.width,canvas.height);
      byId('events').replaceChildren();
      byId('clock').textContent=fmt(0);
      byId('phase').textContent='Awaiting an executable assignment';
      for(const id of ['play','step','finish'])byId(id).disabled=true;
      status.textContent=problem.message;
      return;
    }
    for (const id of ['play','step','finish']) byId(id).disabled=false;
    status.textContent='Ready.';
    present();
  }
  byId('play').onclick=() => {
    playing=!playing;
    previous=0;
    byId('play').textContent=playing?'Pause':'Play at 5×';
    if (playing) requested=requestAnimationFrame(animate);
  };
  byId('step').onclick=() => { playing=false; byId('play').textContent='Play at 5×'; advance(1); };
  byId('finish').onclick=() => { playing=false; advance(lab.horizon); };
  byId('reset').onclick=reset;
  byId('download').onclick=() => save(JSON.stringify(lab.result,null,2)+'\n',input.scenario.id+'-match.json','application/json');
  byId('save-notes').onclick=() => save([
    '# '+input.scenario.id,byId('narrative').value,'Kernel '+input.provenance.revision,
    input.selection.level+' '+input.selection.events.join(', '),
    lab?.result?'Referee result: '+byId('final').textContent:'Referee result pending.',
    ...(lab?.sim.game.events??[]).map(e => '- '+fmt(e.t)+' '+(e.robot??e.alliance??'Field')+' '+e.operation+' '+(e.piece??''))
  ].join('\n\n'),input.scenario.id+'-narrative.md','text/markdown');
  if(input.concepts?.length){
    for(const robot of input.scenario.robots){
      const id=robot.alliance[0]+robot.slot, label=document.createElement('label'), select=document.createElement('select');
      label.append(id+' concept ');
      select.append(new Option('Scenario body',''));
      for(const {concept} of input.concepts)select.append(new Option(concept.id,concept.id));
      select.value=assignment[id]??'';
      select.onchange=()=>{
        if(select.value)assignment[id]=select.value;
        else delete assignment[id];
        reset();
      };
      label.append(select);
      byId('concept-choices').append(label);
    }
    byId('robot-cards').hidden=false;
  }
  if (practice) {
    const rules=new URL('https://ehartye.github.io/frc-design-kernel/rules-browser.html');
    rules.search=new URLSearchParams({year:input.scenario.season,section:'scoring'});
    byId('practice-rules').href=rules.href;
    const select=byId('practice-scenario');
    for (const {id,label} of practice) select.append(new Option(label,id));
    select.onchange=()=>{
      input=practice.find(example=>example.id===select.value).input;
      identify();
      reset();
    };
    byId('practice').hidden=false;
  } else byId('notes').hidden=false;
  identify();
  reset();
  for (const id of ['workbench','sources']) byId(id).hidden=false;
  status.dataset.readyMs=String(performance.now()-launched+game.timings.ready_ms);
} catch (problem) {
  byId('status').textContent=problem.message;
}
