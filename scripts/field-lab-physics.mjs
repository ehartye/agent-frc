import {createFieldPieceMotion} from './field-piece-motion.mjs';

const gravity = 9.80665;
const epsilon = 1e-9;
const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
const dot = (a,b) => a.reduce((sum,v,i) => sum+v*b[i],0);
const subtract = (a,b) => a.map((v,i) => v-b[i]);
const cross = ([a,b,c],[d,e,f]) => [b*f-c*e,c*d-a*f,a*e-b*d];

function inConvex(plan, point, clearance = 0) {
  const signs = plan.map((a,i) => {
    const b = plan[(i+1)%plan.length], [dx,dy] = subtract(b,a);
    return (dx*(point[1]-a[1])-dy*(point[0]-a[0])) / Math.hypot(dx,dy);
  });
  return signs.every(d => d >= clearance-epsilon) || signs.every(d => d <= -clearance+epsilon);
}

function floorPositions(item, radius, count, placement) {
  const plans = item.pieces?.map(row => row.plan);
  if (!plans?.length) throw Error('A floor supply needs the selected copy’s native shape.');
  const min = [0,1].map(i => Math.min(...plans.flat().map(p => p[i])));
  const max = [0,1].map(i => Math.max(...plans.flat().map(p => p[i])));
  const fits = p => plans.some(plan => inConvex(plan,p,radius));
  if (placement !== undefined) {
    if (placement.length !== count || !placement.every((p,i) => fits(p) && placement.slice(0,i).every(q => distance(p,q) >= 2*radius-epsilon))) {
      throw Error('Place every supplied piece inside its native floor copy without overlap.');
    }
    return placement;
  }
  const points = [], pitch = radius*2.05;
  for (let y=min[1]+radius; y<=max[1]-radius+epsilon; y+=pitch) {
    for (let x=min[0]+radius; x<=max[0]-radius+epsilon; x+=pitch) {
      if (fits([x,y])) points.push([x,y]);
      if (points.length === count) return points;
    }
  }
  if (!count) return [];
  throw Error('The native supply does not fit a single planar layer. Supply witnessed positions for this rehearsal.');
}

function flightPoint(flight, elapsed) {
  return flight.start.map((v,i) => v+flight.velocity[i]*elapsed-(i===2 ? gravity*elapsed**2/2 : 0));
}

// A piece passes only when its centre crosses the native plane in the native direction with radius clearance.
function passage(flight, opening, radius) {
  const normal = opening.through, outline = opening.outline;
  if (!normal || !outline?.every(p => p.every(Number.isFinite))) {
    throw Error('The shot model needs the outline and direction of a finite native opening.');
  }
  const a = -gravity*normal[2]/2, b = dot(flight.velocity,normal);
  const c = dot(subtract(flight.start,outline[0]),normal), disc = b*b-4*a*c;
  const roots = Math.abs(a)<epsilon ? [-c/b] : disc>=0 ? [(-b-Math.sqrt(disc))/(2*a),(-b+Math.sqrt(disc))/(2*a)] : [];
  for (const t of roots.sort((x,y) => x-y)) {
    if (!Number.isFinite(t) || t<=0 || b+2*a*t<=0) continue;
    const centre = flightPoint(flight,t);
    const gap = outline.map((p,i) => {
      const face = subtract(outline[(i+1)%outline.length],p);
      return dot(cross(face,subtract(centre,p)),normal)/Math.hypot(...face);
    });
    if (gap.every(v => v>=radius-epsilon) || gap.every(v => v<=-radius+epsilon)) return t;
  }
  return null;
}

const faceTurn={front:0,back:180,left:90,right:-90};
const angleBetween=(target,from)=>((target-from)%360+540)%360-180;
function intake(robot, port) {
  const face=port?.face??'front';
  const angle = (robot.heading+faceTurn[face])*Math.PI/180, forward = [Math.cos(angle),Math.sin(angle)];
  const lateral = [-forward[1],forward[0]];
  const reach = faceDepth(robot,face)+(port?.extensionM??robot.intake.extensionIn);
  return {forward,lateral,reach,centre:robot.p.map((v,i) => v+reach*forward[i])};
}

function faceDepth(robot,face) {
  return (face==='front' || face==='back'?robot.length:robot.width)/2+robot.bumper;
}

function reaches(robot, piece, port) {
  const {forward,lateral,centre} = intake(robot, port), delta = subtract(piece.p,centre);
  const front = dot(delta,forward), side = Math.max(0,Math.abs(dot(delta,lateral))-(port?.widthM??robot.intake.widthIn)/2);
  if(!port)return front>=-epsilon && Math.hypot(front,side)<=piece.radiusIn+epsilon;
  const angle=Math.atan2(piece.p[1]-robot.p[1],piece.p[0]-robot.p[0])*180/Math.PI;
  return Math.abs(angleBetween(angle,robot.heading+faceTurn[port.face]))<=port.headingToleranceDeg+epsilon &&
    front>=-port.extensionM-epsilon && Math.hypot(Math.max(front,0),side)<=piece.radiusIn+epsilon;
}

function launchHeading(launch) {
  const [x,y]=launch.velocityMPerS;
  return Math.atan2(y,x)*180/Math.PI;
}

function shotElevation(launch) {
  const [x,y,z]=launch.velocityMPerS;
  return Math.atan2(z,Math.hypot(x,y))*180/Math.PI;
}

function executableShot(output, launch, elevation) {
  const [x,y,z]=launch.velocityMPerS;
  const speed=Math.hypot(x,y,z), range=output.elevationDeg;
  return speed>=output.speedMPerS.min-epsilon && speed<=output.speedMPerS.max+epsilon &&
    elevation>=range.min-epsilon && elevation<=range.max+epsilon;
}

function shotHeading(robot, leg, output) {
  if(leg.requiredHeading!==undefined)return leg.requiredHeading;
  const normal=robot.heading+faceTurn[output.face], toward=launchHeading(leg.launch);
  if(!output.turret)return toward-faceTurn[output.face];
  const offset=angleBetween(toward,normal);
  return robot.heading+offset-Math.max(output.turret.minDeg,Math.min(output.turret.maxDeg,offset));
}

function slew(current,target,speed,dt) {
  return current+Math.sign(target-current)*Math.min(Math.abs(target-current),speed*dt);
}

/** Physical stock, custody, dispatch and ballistic passage. The state behind this model has no points or awards. */
export function createFieldLabGame({scenario, geometry, geom, bindings}, referee) {
  const item = key => bindings.items[key];
  const motion = createFieldPieceMotion(geom);
  const sourceBindings = new Map(scenario.supplies.map(row => [row.key,row]));
  const sources = new Map(bindings.supplies.map(row => [row.key,{...row,item:item(row.key)}]));
  const targets = new Map(scenario.targets.map(key => {
    const target = item(key);
    if (!target) throw Error(key+' needs native field geometry.');
    return [key,target];
  }));
  const toClock = (sim,t) => Number((bindings.phases[sim.phaseIndex].start+t).toFixed(9));
  const toMoment = t => Number(t.toFixed(9));

  function stageEntry(row,piece,project) {
    const entry=row.entry, opening=item(entry.opening), field=item(entry.field);
    if (opening?.kind!=='OPENING' || !field?.pieces?.length) {
      throw Error('Choose the finite native opening and its planar field destination for '+entry.route+'.');
    }
    const stock=entry.stagedAt.map((at,i)=>({
      id:row.key.replaceAll(' ','/')+'/'+(i+1),type:row.piece,alliance:row.alliance,
      station:row.key,radiusIn:piece.radius,massKg:project.massKg??piece.mass,dragInS2:project.dragMPerS2??.4572,at,
    }));
    const releases=entry.releases.map(({t,at,velocityMPerS},i)=>{
      const piece=stock[i], flight={piece,key:entry.opening,time:toMoment(t),start:at,velocity:velocityMPerS,entry};
      const cross=passage(flight,opening,piece.radiusIn), land=floorArrival(flight,piece.radiusIn);
      if (at[2]<=piece.radiusIn || cross===null || cross>=land ||
          !entry.windows.some(([start,end])=>start<=t && toMoment(t+cross)<end)) {
        throw Error('Staffed release must cross its native opening in the permitted window: '+entry.route+' at '+t+' s.');
      }
      const p=flightPoint(flight,land).slice(0,2);
      if (!inConvex(geometry.boundary,p,piece.radiusIn) ||
          !field.pieces.some(shape=>inConvex(shape.plan,p,piece.radiusIn))) {
        throw Error('Staffed release must land inside its native field destination: '+entry.route+' at '+t+' s.');
      }
      return {...flight,crossAt:toMoment(t+cross),landAt:toMoment(t+land)};
    });
    return {stock,releases};
  }

  function start(robots) {
    const floor=[], staffed=[], staged=[], releases=[];
    for (const [key,row] of sources) {
      const piece = bindings.pieces[row.piece];
      if (!piece?.radius || !piece.mass) throw Error('Native size or mass is missing for '+row.piece+'.');
      const project = sourceBindings.get(key);
      if(row.entry){
        const entry=stageEntry(row,piece,project);
        staged.push(...entry.stock);
        releases.push(...entry.releases);
        continue;
      }
      if(row.transfer){
        const {at}=row.transfer;
        const position=row.item.kind==='POINT' || row.item.kind==='POSE'?row.item.at.every((v,i)=>Math.abs(v-at[i])<=epsilon):
          row.item.pieces?.some(shape=>inConvex(shape.plan,at) && shape.band[0]<=at[2] &&
            (shape.band[1]===null || shape.band[1]>=at[2]));
        if(!position)throw Error('Provide an evidenced staffed transfer position inside the exact native source '+key+'.');
        for(let i=1;i<=row.count;i++)staffed.push({id:key.replaceAll(' ','/')+'/'+i,type:row.piece,alliance:row.alliance,
          station:key,p:at.slice(0,2),height:at[2],transfer:row.transfer,radiusIn:piece.radius,massKg:piece.mass});
        continue;
      }
      const positions = floorPositions(row.item,piece.radius,row.count,project.positions);
      positions.forEach((p,i) => floor.push({id:key.replaceAll(' ','/')+'/'+(i+1),type:row.piece,alliance:row.alliance,
        station:key,p,radiusIn:piece.radius,massKg:project.massKg??piece.mass,dragInS2:project.dragMPerS2??.4572}));
    }
    const cargo=Object.fromEntries(robots.map(r => [r.id,[]]));
    const events=[];
    for(const row of bindings.preloads??[]){
      const {radius,mass}=bindings.pieces[row.piece]??{}, robot=robots.find(r=>r.id===row.robot);
      if(!robot || !radius || !mass)throw Error('Supply the native preload piece dimensions and a roster holder.');
      const bay=cargo[robot.id];
      const used=robot.concept?itemCount(bay,row.piece):bay.length;
      const capacity=robot.concept?robot.concept.capacity[row.piece]??0:robot.capacity;
      if(used+row.count>capacity)throw Error(robot.id+' cannot carry the selected native preload within its capacity.');
      for(let i=1;i<=row.count;i++){
        const id=row.supply+'/'+robot.id+'/'+i;
        bay.push({id,type:row.piece,alliance:row.alliance,p:[...robot.p],radiusIn:radius,massKg:mass,readyAt:0});
        events.push({t:0,robot:robot.id,operation:'preload',supply:row.supply,piece:id,at:[...robot.p,radius]});
      }
    }
    return {motion:motion.start(floor),opening:{},cargo,staffed,incoming:[],
      staged,releases:releases.sort((a,b)=>a.time-b.time),flights:[],placed:[],returns:[],passed:[],departed:[],events,physicalOpen:[]};
  }

  function record(sim, row) {
    sim.game.events.push(row);
  }

  function reservedCargo(sim,robot) {
    return [...sim.game.cargo[robot.id],...sim.game.incoming.filter(row=>row.event.robot===robot.id).map(row=>row.piece)];
  }

  function acquisitionEnd(piece,leg,time,delay=0) {
    const completed=toMoment(time+Math.max(delay,piece.transfer?.durationS??0));
    if(completed>=(leg.activeUntil??Infinity) ||
      (piece.transfer && !piece.transfer.windows.some(([start,end])=>start<=time && completed<end)))return;
    return completed;
  }

  // The current tick charges the first unit of dwell.
  function dwellEnd(time,dt,seconds,charged) {
    const remaining=Math.max(0,Math.ceil((seconds-epsilon)/dt)-charged-1);
    return toMoment(time+remaining*dt);
  }

  function firstReadyTick(time,dt,readyAt) {
    const at=toMoment(time+Math.max(0,Math.ceil((readyAt-time-epsilon)/dt))*dt);
    return at<readyAt?toMoment(at+dt):at;
  }

  function acquire(sim, robot, leg, time, port, delay=0) {
    const bay=sim.game.cargo[robot.id], quantity=leg.quantity??1;
    const eligible=availableStock(sim,time,robot).filter(p => p.station===leg.station && (!leg.piece || p.id===leg.piece) &&
      (p.alliance===null || p.alliance===robot.side.toUpperCase()) && reaches(robot,p,port));
    const occupied=reservedCargo(sim,robot);
    const room=port?1:Math.max(0,robot.capacity-occupied.length);
    const limit=Math.min(quantity,room);
    let count=0;
    for (const piece of eligible) {
      if(count>=limit)break;
      if(port && itemCount(occupied,piece.type)>=(robot.concept.capacity[piece.type]??0))continue;
      const completed=acquisitionEnd(piece,leg,time,delay);
      if(completed===undefined)continue;
      if(piece.transfer)sim.game.staffed=sim.game.staffed.filter(row=>row!==piece);
      else motion.take(sim.game.motion,piece.id);
      const event={t:completed,robot:robot.id,operation:'acquire',key:leg.station,piece:piece.id,at:[...piece.p,piece.height??piece.radiusIn],
        ...(port?{port:port.id,concept:robot.concept.id,heading:robot.heading,moving:robot.currentSpeedInS>epsilon}:{}),
        ...(piece.transfer?{route:piece.transfer.route,actor:piece.transfer.actor,basis:piece.transfer.basis}:{})};
      const entry=port?{...piece,readyAt:completed+robot.concept.transferS}:piece;
      if(completed>time){
        sim.game.incoming.push({event:{...event,startedS:time},piece:entry});
        record(sim,{...event,t:time,operation:'capture'});
      }else{
        bay.push(entry);
        record(sim,event);
      }
      count++;
    }
    return count;
  }

  function launch(sim, robot, leg, time, output, cargo, velocity, moving=false) {
    const bay=sim.game.cargo[robot.id], opening=targets.get(leg.station);
    if(opening?.kind!=='OPENING' || !opening.outline?.length || !opening.through){
      missing(sim,robot,leg,time,'Supply the exact native finite opening outline and direction.');
      return false;
    }
    const piece=output?cargo:bay[0];
    if (!piece) {
      record(sim,{t:time,robot:robot.id,operation:'empty',key:leg.station});
      return false;
    }
    const start=releasePoint(robot,output,leg.launch.heightM);
    if (start[2]<=piece.radiusIn) throw Error('A release height must be above the piece’s resting centre.');
    bay.splice(bay.indexOf(piece),1);
    const flight={piece,robot:robot.id,key:leg.station,time,start,velocity:velocity??leg.launch.velocityMPerS,
      ...(output?{port:output.id,concept:robot.concept.id,moving}:{})};
    const falling=floorArrival(flight,piece.radiusIn);
    const crossing=passage(flight,opening,piece.radiusIn);
    if (crossing!==null && crossing<falling) flight.crossAt=toMoment(time+crossing);
    flight.landAt=toMoment(time+falling);
    sim.game.flights.push(flight);
    record(sim,{t:time,robot:robot.id,operation:'attempt',key:leg.station,piece:piece.id,start,velocity:flight.velocity,
      ...(output?{port:output.id,concept:robot.concept.id,moving,heading:robot.heading,
        chassisVelocityMPerS:chassisVelocity(robot,[0,0,0],moving)}:{})});
    return true;
  }

  function releasePoint(robot,output,height) {
    if(!output)return [...robot.p,height];
    const theta=(robot.heading+faceTurn[output.face])*Math.PI/180, reach=faceDepth(robot,output.face);
    return [robot.p[0]+reach*Math.cos(theta),robot.p[1]+reach*Math.sin(theta),output.heightM];
  }

  function floorArrival({start,velocity},radius) {
    const vz=velocity[2];
    return (vz+Math.sqrt(vz*vz+2*gravity*(start[2]-radius)))/gravity;
  }

  function chassisVelocity(robot,relative,moving) {
    const speed=moving?robot.currentSpeedInS:0, [dx,dy]=robot.motionDir??[0,0];
    return [relative[0]+speed*dx,relative[1]+speed*dy,relative[2]];
  }

  function missing(sim,robot,leg,time,reason) {
    if(sim.game.physicalOpen.some(row=>row.robot===robot.id&&row.key===leg.station&&row.reason===reason))return;
    const row={t:time,robot:robot.id,operation:'open',key:leg.station,reason};
    sim.game.physicalOpen.push(row);
    record(sim,row);
  }

  function place(sim,robot,leg,time,output,piece,at=leg.placement.at) {
    const support=leg.placement.support??leg.station, solid=item(support), target=targets.get(leg.station);
    const witness=leg.placement.supportWitness;
    const modeled=solid?.supportingSolid && solid.kind==='SHAPE' &&
      solid.pieces?.some(row=>Number.isFinite(row.band[1])&&!row.rough);
    if(!modeled && !witness){
      missing(sim,robot,leg,time,'Provide a native supporting solid with a finite top or a separately sourced support observation.');
      return false;
    }
    const witnessed=witness && distance(witness.at,at)<=epsilon &&
      Math.abs(witness.at[2]+piece.radiusIn-at[2])<=epsilon;
    const fits=witnessed || modeled && solid.pieces.some(row=>!row.rough && Number.isFinite(row.band[1]) &&
      inConvex(row.plan,at,piece.radiusIn) && Math.abs(row.band[1]+piece.radiusIn-at[2])<=epsilon);
    const matchesTarget=support===leg.station || target?.pieces?.some(row=>inConvex(row.plan,at) &&
      row.band[0]<=at[2] && (row.band[1]===null || row.band[1]>=at[2]));
    if(sim.game.placed.some(row=>Math.hypot(...at.map((value,i)=>value-row.at[i]))<row.piece.radiusIn+piece.radiusIn-epsilon)){
      record(sim,{t:time,robot:robot.id,operation:'port-blocked',key:leg.station,port:output?.id,piece:piece.id,
        reason:'An existing piece occupies the requested placement.'});
      return false;
    }
    if(!matchesTarget || !fits){
      if(at[2]<=piece.radiusIn){
        record(sim,{t:time,robot:robot.id,operation:'port-blocked',key:leg.station,port:output?.id,piece:piece.id,
          reason:'The requested placement puts the piece below its floor clearance.'});
        return false;
      }
      const bay=sim.game.cargo[robot.id];
      bay.splice(bay.indexOf(piece),1);
      const landAt=toMoment(time+Math.sqrt(2*(at[2]-piece.radiusIn)/gravity));
      sim.game.flights.push({piece,robot:robot.id,key:leg.station,time,start:at,velocity:[0,0,0],landAt});
      record(sim,{t:time,robot:robot.id,operation:'placement-miss',key:leg.station,port:output?.id,piece:piece.id,at,
        reason:'The piece misses the selected native supporting surface.'});
      return true;
    }
    const bay=sim.game.cargo[robot.id];
    bay.splice(bay.indexOf(piece),1);
    sim.game.placed.push({piece,at,support});
    record(sim,{t:time,robot:robot.id,operation:'place',key:leg.station,piece:piece.id,at,support,
      port:output?.id,concept:robot.concept?.id,heading:robot.heading,
      ...(witnessed?{asserted:true,basis:witness.basis}:{})});
    return true;
  }

  function observe(sim,t) {
    const game=sim.game, events=[];
    let cutoff=false;
    game.passed=[];
    while (game.releases[0]?.time===t) {
      const flight=game.releases.shift(), {entry,piece}=flight;
      game.staged.splice(game.staged.indexOf(piece),1);
      game.flights.push(flight);
      record(sim,{t,operation:'staff-release',key:flight.key,piece:piece.id,route:entry.route,
        actor:entry.actor,alliance:entry.actorAlliance,basis:entry.basis,at:flight.start});
    }
    const arrived=game.incoming.filter(row=>row.event.t===t);
    game.incoming=game.incoming.filter(row=>row.event.t>t);
    for(const {event,piece} of arrived){
      game.cargo[event.robot].push(piece);
      record(sim,event);
    }
    const due=game.returns.filter(row=>row.at===t);
    game.returns=game.returns.filter(row=>row.at>t);
    for(const {route,piece,robot} of due){
      const p=route.at, source=sources.get(route.to);
      const clear=source?.item.pieces?.some(shape=>inConvex(shape.plan,p,piece.radiusIn)) &&
        game.motion.pieces.every(other=>distance(other.p,p)>=other.radiusIn+piece.radiusIn-epsilon) &&
        sim.robots.every(body=>!inConvex(geom.footprint(body.p,body),p,-piece.radiusIn));
      if(!clear){
        missing(sim,{id:robot},{station:route.to},t,'Supply an unoccupied witnessed position for the native return.');
        continue;
      }
      game.departed=game.departed.filter(row=>row!==piece);
      motion.put(game.motion,{...piece,p,station:route.to,v:[0,0]});
      record(sim,{t,robot,operation:'return',key:route.to,route:route.route,piece:piece.id,at:[...p,piece.radiusIn],basis:route.basis});
    }
    const carried=Object.entries(game.cargo).flatMap(([holder,bay]) => [...bay,
      ...game.incoming.filter(row=>row.event.robot===holder).map(row=>row.piece)].map(piece => {
      const [x,y]=sim.robots.find(r => r.id===holder).p;
      return [piece.id,{kind:piece.type,alliance:piece.alliance,at:[x,y,piece.radiusIn],holder,borne_by:holder,
        touches:[{other:holder,kind:'SUPPORT'}]}];
    }));
    const airborne=[], pending=[];
    for (const f of game.flights) {
      const {piece}=f, point=flightPoint(f,t-f.time);
      if (f.crossAt===t) {
        const detectors = Object.hasOwn(bindings.passages,f.key) ? bindings.passages[f.key] : null;
        events.push({key:f.key,piece:piece.id,at:t,...(f.robot ? {robot:f.robot} : {}),
          ...(detectors ? {direction:'FORWARD'} : {})});
        if (f.entry) {
          record(sim,{t,operation:'staff-passage',key:f.key,piece:piece.id,at:point,route:f.entry.route,
            actor:f.entry.actor,alliance:f.entry.actorAlliance});
          pending.push({...f,crossAt:undefined});
          airborne.push([piece.id,{kind:piece.type,alliance:piece.alliance,at:point}]);
          continue;
        }
        record(sim,{t,robot:f.robot,operation:detectors?'entry':'passage',key:f.key,piece:piece.id,at:point,
          ...(f.port?{port:f.port,concept:f.concept,moving:f.moving}:{})});
        if (detectors) {
          missing(sim,{id:f.robot},{station:f.key},t,'Downstream detection and piece movement remain open at '+detectors.join(' or ')+'.');
          cutoff=true;
        } else {
          game.departed.push(piece);
          game.passed.push(piece.id);
          const route=(bindings.returns??[]).find(row=>row.from===f.key && row.pieces.includes(piece.type) &&
            row.windows.some(([start,end])=>start<=t && t+row.afterS<end));
          if(route)game.returns.push({route,piece,robot:f.robot,at:toMoment(t+route.afterS)});
        }
      } else if (f.landAt===t) {
        const p=point.slice(0,2);
        if (inConvex(geometry.boundary,p,piece.radiusIn)) {
          const station=f.entry ? piece.station :
            [...sources].find(([,row]) => !row.entry && row.item.pieces?.some(shape => inConvex(shape.plan,p)))?.[0];
          motion.put(game.motion,{...piece,p,station,v:f.velocity.slice(0,2)});
        } else game.departed.push(piece);
        record(sim,{t,robot:f.robot,operation:'landed',key:f.key,piece:piece.id,at:point,
          ...(f.entry ? {route:f.entry.route,alliance:f.entry.actorAlliance} : {})});
        continue;
      } else pending.push(f);
      airborne.push([piece.id,{kind:piece.type,alliance:piece.alliance,at:point}]);
    }
    game.flights=pending;
    const floor=game.motion.pieces.map(piece => [piece.id,{kind:piece.type,alliance:piece.alliance,
      at:[...piece.p,piece.radiusIn],borne_by:scenario.ground,touches:[{other:scenario.ground,kind:'SUPPORT'}]}]);
    const placed=game.placed.map(({piece,at,support})=>[piece.id,{
      kind:piece.type,alliance:piece.alliance,at,borne_by:support,
      touches:[{other:support,kind:'SUPPORT',at:[at[0],at[1],at[2]-piece.radiusIn]}]
    }]);
    const staged=game.staged.map(piece=>[piece.id,{kind:piece.type,alliance:piece.alliance,at:piece.at}]);
    return {pieces:Object.fromEntries([...floor,...carried,...airborne,...placed,...staged]),events,cutoff};
  }

  function nextEvent(sim) {
    return Math.min(sim.game.releases[0]?.time??Infinity,
      ...sim.game.flights.map(f => f.crossAt??f.landAt),...sim.game.returns.map(row=>row.at),
      ...sim.game.incoming.map(row=>row.event.t));
  }

  function availableStock(sim, time, robot) {
    return [...sim.game.motion.pieces,...sim.game.staffed.filter(piece=>
      (!piece.transfer.recipient || piece.transfer.recipient===robot.side.toUpperCase()) &&
      piece.transfer.windows.some(([start,end])=>start<=time && time<end))];
  }

  function seek(sim,r,leg,phaseTime) {
    if (leg.operation!=='acquire') return null;
    const pickup=r.pickup??={count:0};
    if (reservedCargo(sim,r).length>=r.capacity || pickup.count>=(leg.quantity??1)) return {done:true};
    const free=availableStock(sim,toClock(sim,phaseTime),r).filter(p =>
      p.station===leg.station && (p.alliance===null || p.alliance===r.side.toUpperCase()));
    const current=free.find(p => p.id===pickup.id);
    if (current && reaches(r,current)) return {piece:current};
    if (current && r.waypoints?.length && r.target<r.waypoints.length && distance(current.p,pickup.position)<.00635) {
      return {moving:true};
    }
    const reserved=new Set(sim.robots.filter(other => other!==r).map(other => other.pickup?.id));
    const {forward,reach}=intake(r);
    const choices=free.filter(p => !reserved.has(p.id)).map(piece => ({
      piece,point:piece.p.map((v,i) => v-forward[i]*(reach+piece.radiusIn*.85))
    })).sort((a,b) => distance(r.p,a.point)-distance(r.p,b.point)||a.piece.id.localeCompare(b.piece.id));
    r.waypoints=null;
    r.dwell=0;
    for (const {piece,point} of choices) {
      const path=geom.plan(r.p,point,r,sim.setup);
      if (!path.length) continue;
      pickup.id=piece.id;
      pickup.position=[...piece.p];
      r.waypoints=path;
      r.target=1;
      return reaches(r,piece)?{piece}:{moving:true};
    }
    return {done:true};
  }

  const inRange=(value,range)=>value>=range.min-epsilon && value<=range.max+epsilon;
  const itemCount=(bay,kind)=>bay.filter(piece=>piece.type===kind).length;

  function conceptPickup(sim,robot,leg,time,dt,work) {
    const occupied=reservedCargo(sim,robot), moving=robot.currentSpeedInS>epsilon;
    const available=availableStock(sim,time,robot).filter(piece=>piece.station===leg.station && (!leg.piece || piece.id===leg.piece) &&
      (piece.alliance===null || piece.alliance===robot.side.toUpperCase()) &&
      itemCount(occupied,piece.type)<robot.concept.capacity[piece.type]);
    const ports=robot.concept.inputs.filter(port=>!leg.port || port.id===leg.port);
    const choices=available.flatMap(piece=>ports.filter(port=>port.pieces.includes(piece.type) && inRange(piece.height??piece.radiusIn,port.heightM))
      .map(port=>({piece,port})));
    if(!choices.length){
      if(work.count===0)record(sim,{t:time,robot:robot.id,operation:'pickup-blocked',key:leg.station,
        reason:available.length?'No intake matches the available piece type or pickup height.':
          'No available stock fits the remaining capacity for its type.'});
      return {done:true};
    }
    const heading=leg.requiredHeading;
    const turning=heading!==undefined && Math.abs(angleBetween(heading,robot.heading))>epsilon;
    const busy=port=>sim.game.incoming.some(row=>row.event.robot===robot.id && row.event.port===port.id);
    const contact=turning?[]:choices.filter(({piece,port})=>!busy(port) &&
      reaches(robot,piece,port) && (!moving || !port.requiresStop));
    const usable=contact.filter(({piece,port})=>{
      const charged=work.touch===piece.id+'\u0000'+port.id?robot.dwell:0;
      return port.requiresStop
        ?acquisitionEnd(piece,leg,dwellEnd(time,dt,port.secondsPerPiece,charged))!==undefined
        :acquisitionEnd(piece,leg,time,port.secondsPerPiece)!==undefined;
    });
    const reachable=usable.find(({piece,port})=>robot.dwell>0 && work.touch===piece.id+'\u0000'+port.id)??usable[0];
    if(!reachable){
      if(contact.length)return {goal:leg.point,heading};
      work.touch=null;
      robot.dwell=0;
      if(distance(robot.p,leg.point)>epsilon || turning || moving)return {goal:leg.point,heading};
      const proposals=choices.map(({piece,port})=>{
        const facing=heading??Math.atan2(piece.p[1]-robot.p[1],piece.p[0]-robot.p[0])*180/Math.PI-faceTurn[port.face];
        const angle=(facing+faceTurn[port.face])*Math.PI/180, reach=faceDepth(robot,port.face)+port.extensionM+.85*piece.radiusIn;
        return {goal:[piece.p[0]-reach*Math.cos(angle),piece.p[1]-reach*Math.sin(angle)],heading:facing};
      });
      const next=proposals.find(row=>geom.plan(robot.p,row.goal,{...robot,heading:row.heading},sim.setup).length);
      if(next)return next;
      record(sim,{t:time,robot:robot.id,operation:'pickup-blocked',key:leg.station,
        reason:'The selected intake face has no reachable approach to this stock.'});
      return {done:true};
    }
    const {piece,port}=reachable, id=piece.id+'\u0000'+port.id;
    if(!port.requiresStop){
      work.count+=acquire(sim,robot,{...leg,quantity:1,piece:piece.id},time,port,port.secondsPerPiece);
      return {goal:leg.point,heading};
    }
    if(work.touch!==id){work.touch=id;robot.dwell=0;}
    if(++robot.dwell*dt+epsilon>=port.secondsPerPiece){
      work.count+=acquire(sim,robot,{...leg,quantity:1,piece:piece.id},time,port);
      robot.dwell=0;
    }
    return {goal:leg.point,heading};
  }

  function choosePhysicalRelease(sim,robot,leg,time,output,piece,moving) {
    const ranged=output.kind==='ranged', shot=ranged?leg.launch:leg.placement;
    const fraction=moving?output.moving.successFraction:output.successFraction;
    const miss=ranged?shot.uncertainty?.missVelocityMPerS:shot.uncertainty?.missAt;
    if(fraction!==1 && (leg.draw===undefined || !miss)){
      missing(sim,robot,leg,time,'Supply a common draw and physical miss for the selected output port.');
      return false;
    }
    const success=fraction===1 || leg.draw<fraction;
    if(!ranged)return place(sim,robot,leg,time,output,piece,success?shot.at:miss);
    const relative=success?shot.velocityMPerS:miss;
    return launch(sim,robot,leg,time,output,piece,chassisVelocity(robot,relative,moving),moving);
  }

  function conceptRelease(sim,robot,leg,time,dt,work) {
    const bay=sim.game.cargo[robot.id], ranged=leg.operation==='attempt', moving=robot.currentSpeedInS>epsilon;
    const ports=robot.concept.outputs.filter(port=>port.kind===(ranged?'ranged':'place') && (!leg.port || port.id===leg.port));
    const choices=ports
      .flatMap(output=>bay.filter(piece=>output.pieces.includes(piece.type)).map(piece=>({output,piece})));
    if(!choices.length){
      const inbound=sim.game.incoming.some(row=>row.event.robot===robot.id && ports.some(port=>port.pieces.includes(row.piece.type)));
      return inbound?{goal:leg.point,heading:leg.requiredHeading}:{done:true};
    }
    const elevation=ranged?shotElevation(leg.launch):null;
    const toward=(ranged?launchHeading(leg.launch):
      Math.atan2(leg.placement.at[1]-leg.point[1],leg.placement.at[0]-leg.point[0])*180/Math.PI);
    const buildable=choices.flatMap(({output,piece})=>{
      const heading=ranged?shotHeading(robot,leg,output):leg.requiredHeading??toward-faceTurn[output.face];
      const normal=heading+faceTurn[output.face], yaw=angleBetween(toward,normal), turret=output.turret;
      const yawGoal=turret?Math.max(turret.minDeg,Math.min(turret.maxDeg,yaw)):0;
      if(Math.abs(yaw-yawGoal)>output.aimToleranceDeg+epsilon)return [];
      if(ranged && (output.heightM<=piece.radiusIn || !executableShot(output,leg.launch,elevation)))return [];
      if(!ranged){
        const normalRad=normal*Math.PI/180, depth=faceDepth(robot,output.face);
        const face=[leg.point[0]+depth*Math.cos(normalRad),leg.point[1]+depth*Math.sin(normalRad)];
        if(!inRange(leg.placement.at[2],output.heightM) || !inRange(distance(face,leg.placement.at),output.standOffM))return [];
      }
      return [{output,piece,heading,yawGoal}];
    });
    if(!buildable.length){
      record(sim,{t:time,robot:robot.id,operation:'port-blocked',key:leg.station,port:choices[0].output.id,
        reason:'The requested heading, reach, height or launch is outside the compatible output port envelope.'});
      return {done:true};
    }
    const cooldowns=robot.outputReady??={};
    const usable=buildable.filter(({output,piece})=>{
      if(leg.activeUntil===undefined)return true;
      const charged=work.port===output.id?robot.dwell:0;
      const dwell=dwellEnd(firstReadyTick(time,dt,piece.readyAt),dt,output.secondsPerPiece,charged);
      const cooldown=firstReadyTick(time,dt,(cooldowns[output.id]??0)-epsilon);
      return Math.max(dwell,cooldown)<leg.activeUntil;
    });
    const chosen=usable.find(row=>robot.dwell>0 && work.port===row.output.id && row.piece.readyAt<=time)??
      usable.find(row=>row.piece.readyAt<=time && (cooldowns[row.output.id]??0)<=time+epsilon)??usable[0];
    if(!chosen)return {goal:leg.point,heading:buildable[0].heading};
    const {output,piece,heading,yawGoal}=chosen;
    const arrived=distance(robot.p,leg.point)<=epsilon;
    const canMove=ranged && !output.requiresStop && output.moving && moving && robot.currentSpeedInS<=output.moving.speedMPerS+epsilon;
    const goal={goal:leg.point,heading};
    if((!arrived || moving) && !canMove)return goal;
    if(Math.abs(angleBetween(heading,robot.heading))>epsilon)return goal;
    if(ranged){
      const aim=(robot.conceptAim??={})[output.id]??={yaw:0,elevation:output.elevationDeg.min};
      if(Math.abs(aim.yaw-yawGoal)>epsilon || Math.abs(aim.elevation-elevation)>epsilon){
        if(output.turret)aim.yaw=slew(aim.yaw,yawGoal,output.turret.slewDegS,dt);
        if(output.elevationDeg.slewDegS)aim.elevation=slew(aim.elevation,elevation,output.elevationDeg.slewDegS,dt);
        return goal;
      }
    }
    if(piece.readyAt>time)return goal;
    if(moving){
      const opening=targets.get(leg.station);
      if(opening?.kind!=='OPENING' || !opening.outline?.every(row=>row.every(Number.isFinite)) || !opening.through){
        missing(sim,robot,leg,time,'Supply the exact native finite opening outline and direction.');
        return {done:true};
      }
      const flight={start:releasePoint(robot,output),velocity:chassisVelocity(robot,leg.launch.velocityMPerS,true)};
      const crossing=passage(flight,opening,piece.radiusIn);
      if(crossing===null || crossing>=floorArrival(flight,piece.radiusIn)){robot.dwell=0;return goal;}
    }
    if(work.port!==output.id){work.port=output.id;robot.dwell=0;}
    if(++robot.dwell*dt+epsilon<output.secondsPerPiece || (cooldowns[output.id]??0)>time+epsilon)return goal;
    const happened=choosePhysicalRelease(sim,robot,leg,time,output,piece,moving);
    if(!happened)return {done:true};
    work.count++;
    cooldowns[output.id]=time+output.secondsPerPiece;
    robot.dwell=0;
    return work.count>=(leg.maxPieces??Infinity) || !bay.length?{done:true}:goal;
  }

  function conceptStep(sim,robot,leg,phaseTime,dt) {
    const time=toClock(sim,phaseTime+dt);
    if(time>=leg.activeUntil)return {done:true};
    if(robot.portWork?.phase!==sim.phase || robot.portWork?.leg!==robot.leg)
      robot.portWork={phase:sim.phase,leg:robot.leg,count:0};
    const work=robot.portWork;
    if(work.count>=(leg.maxPieces??Infinity))return {done:true};
    return leg.operation==='acquire'?conceptPickup(sim,robot,leg,time,dt,work):conceptRelease(sim,robot,leg,time,dt,work);
  }

  return {
    start, seek, observe, nextEvent, conceptStep, replenish() {},
    unstick(_sim,robot) { robot.dwell=0; },
    restartLeg(_sim,robot) { robot.dwell=0; },
    move(sim,dt,begins) {
      motion.advance(sim.game.motion,dt,sim.robots.map((r,i) => ({...r,previousP:begins[i]})),sim.setup);
    },
    apply(sim,r,leg,t) {
      if (leg.operation==='attempt') launch(sim,r,leg,toClock(sim,t));
      if (leg.operation==='acquire') return acquire(sim,r,leg,toClock(sim,t));
      if (leg.operation==='place') {
        const piece=sim.game.cargo[r.id][0];
        if(piece)place(sim,r,leg,toClock(sim,t),undefined,piece);
      }
    },
    mayAct(sim,r,leg,t) {
      return (leg.notBefore===undefined || toClock(sim,t)>=leg.notBefore) &&
        (!leg.whenState || referee.state(leg.whenState.state,leg.whenState.holder)===(leg.whenState.holds??true));
    }
  };
}
