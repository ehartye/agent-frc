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
function intake(robot) {
  const face=robot.concept?.input.face??'front';
  const angle = (robot.heading+faceTurn[face])*Math.PI/180, forward = [Math.cos(angle),Math.sin(angle)];
  const lateral = [-forward[1],forward[0]];
  const reach = faceDepth(robot,face)+robot.intake.extensionIn;
  return {forward,lateral,reach,centre:robot.p.map((v,i) => v+reach*forward[i])};
}

function faceDepth(robot,face) {
  return (face==='front' || face==='back'?robot.length:robot.width)/2+robot.bumper;
}

function reaches(robot, piece) {
  const {forward,lateral,centre} = intake(robot), delta = subtract(piece.p,centre);
  const front = dot(delta,forward), side = Math.max(0,Math.abs(dot(delta,lateral))-robot.intake.widthIn/2);
  return front>=-epsilon && Math.hypot(front,side)<=piece.radiusIn+epsilon;
}

function launchHeading(launch) {
  const [x,y]=launch.commandedVelocityMPerS;
  return Math.atan2(y,x)*180/Math.PI;
}

function shotElevation(launch) {
  const [x,y,z]=launch.commandedVelocityMPerS;
  return Math.atan2(z,Math.hypot(x,y))*180/Math.PI;
}

function executableShot(robot, launch, elevation) {
  const [x,y,z]=launch.commandedVelocityMPerS, {output}=robot.concept;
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
  const motion = createFieldPieceMotion({},geom);
  const sourceBindings = new Map(scenario.supplies.map(row => [row.key,row]));
  const sources = new Map(bindings.supplies.map(row => [row.key,{...row,item:item(row.key)}]));
  const targets = new Map(scenario.targets.map(key => {
    const target = item(key);
    if (target?.kind!=='OPENING') throw Error(key+' needs native OPENING geometry for physical passage.');
    return [key,target];
  }));
  const toClock = (sim,t) => Number((bindings.phases[sim.phaseIndex].start+t).toFixed(9));

  function start(robots) {
    const floor = [];
    for (const [key,row] of sources) {
      const piece = bindings.pieces[row.piece];
      if (!piece?.radius || !piece.mass) throw Error('Native size or mass is missing for '+row.piece+'.');
      const project = sourceBindings.get(key);
      const positions = floorPositions(row.item,piece.radius,row.count,project.positions);
      positions.forEach((p,i) => floor.push({id:key.replaceAll(' ','/')+'/'+(i+1),type:row.piece,alliance:row.alliance,
        station:key,p,radiusIn:piece.radius,massKg:project.massKg??piece.mass,dragInS2:project.dragMPerS2??.4572}));
    }
    return {motion:motion.start(floor),opening:{},cargo:Object.fromEntries(robots.map(r => [r.id,[]])),
      flights:[],passed:[],departed:[],events:[]};
  }

  function record(sim, row) {
    sim.game.events.push(row);
  }

  function acquire(sim, robot, leg, time) {
    const bay=sim.game.cargo[robot.id], quantity=leg.quantity??1;
    const eligible=sim.game.motion.pieces.filter(p => p.station===leg.station && (!leg.piece || p.id===leg.piece) &&
      (p.alliance===null || p.alliance===robot.side.toUpperCase()) && reaches(robot,p));
    const selected=eligible.slice(0,Math.min(quantity,robot.capacity-bay.length));
    for (const piece of selected) {
      motion.take(sim.game.motion,piece.id);
      bay.push(piece);
      record(sim,{t:time,robot:robot.id,operation:'acquire',key:leg.station,piece:piece.id,at:[...piece.p,piece.radiusIn]});
    }
    return selected.length;
  }

  function launch(sim, robot, leg, time) {
    const bay=sim.game.cargo[robot.id], opening=targets.get(leg.station);
    const piece=bay.shift();
    if (!piece) {
      record(sim,{t:time,robot:robot.id,operation:'empty',key:leg.station});
      return;
    }
    const face=robot.concept?.output.face??'front';
    const angle=(robot.heading+faceTurn[face])*Math.PI/180;
    const offset=robot.concept?faceDepth(robot,face):0;
    const start=[robot.p[0]+offset*Math.cos(angle),robot.p[1]+offset*Math.sin(angle),leg.launch.heightM];
    if (start[2]<=piece.radiusIn) throw Error('A release height must be above the piece’s resting centre.');
    const flight={piece,robot:robot.id,key:leg.station,time,start,velocity:leg.launch.velocityMPerS};
    const vz=flight.velocity[2], falling=(vz+Math.sqrt(vz*vz+2*gravity*(start[2]-piece.radiusIn)))/gravity;
    const crossing=passage(flight,opening,piece.radiusIn);
    if (crossing!==null && crossing<falling) flight.crossAt=toMoment(time+crossing);
    flight.landAt=toMoment(time+falling);
    sim.game.flights.push(flight);
    record(sim,{t:time,robot:robot.id,operation:'attempt',key:leg.station,piece:piece.id,start,velocity:flight.velocity});
  }

  const toMoment = t => Number(t.toFixed(9));

  function observe(sim,t) {
    const game=sim.game, events=[];
    game.passed=[];
    const carried=Object.entries(game.cargo).flatMap(([holder,bay]) => bay.map(piece => {
      const [x,y]=sim.robots.find(r => r.id===holder).p;
      return [piece.id,{kind:piece.type,alliance:piece.alliance,at:[x,y,piece.radiusIn],holder,borne_by:holder,
        touches:[{other:holder,kind:'SUPPORT'}]}];
    }));
    const airborne=[], pending=[];
    for (const f of game.flights) {
      const {piece}=f, point=flightPoint(f,t-f.time);
      if (f.crossAt===t) {
        events.push({key:f.key,piece:piece.id,robot:f.robot,at:t});
        game.passed.push(piece.id);
        game.departed.push(piece);
        record(sim,{t,robot:f.robot,operation:'passage',key:f.key,piece:piece.id,at:point});
      } else if (f.landAt===t) {
        const p=point.slice(0,2);
        if (inConvex(geometry.boundary,p,piece.radiusIn)) {
          const station=[...sources].find(([,row]) => row.item.pieces.some(shape => inConvex(shape.plan,p)))?.[0];
          motion.put(game.motion,{...piece,p,station,v:f.velocity.slice(0,2)});
        } else game.departed.push(piece);
        record(sim,{t,robot:f.robot,operation:'landed',key:f.key,piece:piece.id,at:point});
        continue;
      } else pending.push(f);
      airborne.push([piece.id,{kind:piece.type,alliance:piece.alliance,at:point}]);
    }
    game.flights=pending;
    const floor=game.motion.pieces.map(piece => [piece.id,{kind:piece.type,alliance:piece.alliance,
      at:[...piece.p,piece.radiusIn],borne_by:scenario.ground,touches:[{other:scenario.ground,kind:'SUPPORT'}]}]);
    return {pieces:Object.fromEntries([...floor,...carried,...airborne]),events};
  }

  function nextEvent(sim) {
    return Math.min(Infinity,...sim.game.flights.map(f => f.crossAt??f.landAt));
  }

  function seek(sim,r,leg) {
    if (leg.operation!=='acquire') return null;
    const g=sim.game, pickup=r.pickup??={count:0};
    if (g.cargo[r.id].length>=r.capacity || pickup.count>=(leg.quantity??1)) return {done:true};
    const free=g.motion.pieces.filter(p => p.station===leg.station && (p.alliance===null || p.alliance===r.side.toUpperCase()));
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

  function conceptStep(sim,robot,leg,phaseTime,dt) {
    const {input,output,transferS,piece:kind}=robot.concept;
    const time=toClock(sim,phaseTime+dt);
    if(time>=leg.activeUntil)return {done:true};
    const carrying=sim.game.cargo[robot.id].length;
    const heading=leg.operation==='attempt'?shotHeading(robot,leg,output):leg.requiredHeading;
    if(distance(robot.p,leg.point)>epsilon || robot.currentSpeedInS>epsilon)return {goal:leg.point,heading};
    const waitingForTurn=heading!==undefined && Math.abs(angleBetween(heading,robot.heading))>epsilon;
    if(waitingForTurn)return {goal:leg.point,heading};
    if(leg.operation==='acquire'){
      const pickup=robot.pickup??={count:0};
      if(carrying>=robot.capacity || pickup.count>=(leg.quantity??1))return {done:true};
      const free=sim.game.motion.pieces.find(piece=>piece.station===leg.station && piece.type===kind &&
        (!leg.piece || piece.id===leg.piece) && (piece.alliance===null || piece.alliance===robot.side.toUpperCase()) &&
        piece.radiusIn>=input.heightM.min-epsilon && piece.radiusIn<=input.heightM.max+epsilon && reaches(robot,piece));
      if(!free){robot.dwell=0;return {waiting:'Waiting for reachable stock at '+input.id,heading};}
      if(++robot.dwell*dt+epsilon>=input.secondsPerPiece){
        pickup.count+=acquire(sim,robot,{...leg,quantity:1,piece:free.id},time);
        robot.dwell=0;
        if(pickup.count>=(leg.quantity??1))return {done:true};
      }
      return {heading};
    }
    if(!carrying)return {done:true};
    const elevation=shotElevation(leg.launch), yaw=angleBetween(launchHeading(leg.launch),robot.heading+faceTurn[output.face]);
    const turret=output.turret;
    const yawGoal=turret?Math.max(turret.minDeg,Math.min(turret.maxDeg,yaw)):0;
    if(!executableShot(robot,leg.launch,elevation) || Math.abs(yaw-yawGoal)>output.aimToleranceDeg+epsilon){
      record(sim,{t:time,robot:robot.id,operation:'port-blocked',key:leg.station,port:output.id,
        reason:'Commanded shot outside the stationary port envelope.'});
      return {done:true};
    }
    // Model the travel to the commanded shot from the last physical aim in this match.
    const aim=robot.conceptAim??={yaw:0,elevation:output.elevationDeg.min};
    const ready=Math.abs(aim.yaw-yawGoal)<=epsilon && Math.abs(aim.elevation-elevation)<=epsilon;
    if(!ready){
      if(turret)aim.yaw=slew(aim.yaw,yawGoal,turret.slewDegS,dt);
      if(output.elevationDeg.slewDegS)aim.elevation=slew(aim.elevation,elevation,output.elevationDeg.slewDegS,dt);
      return {heading};
    }
    if(++robot.dwell*dt+epsilon>=transferS+output.secondsPerPiece){
      launch(sim,robot,leg,time);
      return {done:true};
    }
    return {heading};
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
    },
    mayAct(sim,r,leg,t) {
      return (leg.notBefore===undefined || toClock(sim,t)>=leg.notBefore) &&
        (!leg.whenState || referee.state(leg.whenState.state,leg.whenState.holder)===(leg.whenState.holds??true));
    }
  };
}
