// Concept bot: one season-neutral JSON document per candidate robot, schema frc-design-kernel/concept@1.
// Pattern 1 mixed units: every physical quantity or range carries its own authored `unit` (`in`, `mm`, `m`, `ft`,
// `lb`, `kg`, `ft/s`, `in/s`, `m/s`, `in/s2`, `m/s2`, `ft/s2`, `deg`, `deg/s`, `s`, `pieces`, `1`), `label`
// (`required` | `assumed` | `observed`) and `basis`. All values normalize immediately to exact SI on load.
// compileConceptBot unwraps the document into SI numbers for conceptual design checks and handoffs.
import { createHash } from 'node:crypto';
import { framePlan } from './frame-profile.mjs';

export const CONCEPT_SCHEMA='frc-design-kernel/concept@1';
export const BOT_NICKNAMES_SCHEMA='agent-frc/bot-nicknames@1';
export const MAX_NICKNAME_LENGTH=60;
export const LABELS=Object.freeze(['required','assumed','observed']);
export const FACES=Object.freeze(['front','back','left','right']);
export const DRIVE_TYPES=Object.freeze(['swerve','differential','tank','mecanum','other']);
export const canonicalDriveType=type=>type==='tank'?'differential':type;
export const UNIT_FACTORS=Object.freeze({
  length: Object.freeze({ m: 1, mm: 0.001, in: 0.0254, ft: 0.3048 }),
  mass: Object.freeze({ kg: 1, lb: 0.45359237 }),
  speed: Object.freeze({ 'm/s': 1, 'ft/s': 0.3048, 'in/s': 0.0254 }),
  accel: Object.freeze({ 'm/s2': 1, 'in/s2': 0.0254, 'ft/s2': 0.3048 }),
  angle: Object.freeze({ deg: 1 }),
  angular_speed: Object.freeze({ 'deg/s': 1 }),
  time: Object.freeze({ s: 1 }),
  count: Object.freeze({ pieces: 1 }),
  fraction: Object.freeze({ '1': 1 }),
});
export const SI_UNIT=Object.freeze({
  length: 'm', mass: 'kg', speed: 'm/s', accel: 'm/s2', angle: 'deg',
  angular_speed: 'deg/s', time: 's', count: 'pieces', fraction: '1',
});

// Field path (array index as [], capacity key as *) -> [lo, hi] in SI units, inclusive.
export const VALIDITY=Object.freeze({
  'body.frameLength':[0.0254,7.62],'body.frameWidth':[0.0254,7.62],'body.bumper':[0,0.3048],
  'body.stowedHeight':[0.0254,7.62],'body.maxHeight':[0.0254,7.62],'body.maxReach':[0,7.62],
  'body.groundClearance':[0,1.0],
  'mass':[0,226.796185],
  'drive.topSpeed':[0.0254,12.7],'drive.strafeSpeed':[0.0254,12.7],'drive.accel':[0.0254,50.8],'drive.rotation':[1,2000],
  'inputs[].width':[0.0254,7.62],'inputs[].extension':[0,7.62],'inputs[].headingTolerance':[0,180],
  'inputs[].acquireHeight':[0,7.62],'inputs[].secondsPerPiece':[0.01,60],
  'storage.capacity.*':[1,200],'storage.transferTime':[0,60],
  'storage.expandedHeight':[0.0254,7.62],'storage.expandedReach':[0,7.62],
  'outputs[].secondsPerPiece':[0.01,60],'outputs[].successFraction':[0,1],
  'outputs[].place.standOff':[0,7.62],'outputs[].place.headingTolerance':[0,180],'outputs[].place.releaseHeight':[0,7.62],'outputs[].place.liftRate':[0.05,12.0],
  'outputs[].ranged.releaseHeight':[0,7.62],'outputs[].ranged.launchSpeed':[0.0254,50.8],
  'outputs[].ranged.elevation':[-90,90],'outputs[].ranged.elevationSlew':[1,5000],
  'outputs[].ranged.turret':[-180,180],'outputs[].ranged.turretSlew':[1,5000],
  'outputs[].ranged.aimTolerance':[0,180],
  'outputs[].ranged.firesWhileMoving.maxRobotSpeed':[0.0254,12.7],
  'outputs[].ranged.firesWhileMoving.successFraction':[0,1],
  'endgame.climbTime':[0.1,60],'endgame.reachHeight':[0,7.62],'endgame.liftHeight':[0,7.62],
});

export const FIELD_KIND=Object.freeze({
  'body.frameLength':'length','body.frameWidth':'length','body.bumper':'length',
  'body.stowedHeight':'length','body.maxHeight':'length','body.maxReach':'length','body.groundClearance':'length',
  'mass':'mass',
  'drive.topSpeed':'speed','drive.strafeSpeed':'speed','drive.accel':'accel','drive.rotation':'angular_speed',
  'inputs[].width':'length','inputs[].extension':'length','inputs[].headingTolerance':'angle',
  'inputs[].acquireHeight':'length','inputs[].secondsPerPiece':'time',
  'storage.capacity.*':'count','storage.transferTime':'time',
  'storage.expandedHeight':'length','storage.expandedReach':'length',
  'outputs[].secondsPerPiece':'time','outputs[].successFraction':'fraction',
  'outputs[].place.standOff':'length','outputs[].place.headingTolerance':'angle','outputs[].place.releaseHeight':'length','outputs[].place.liftRate':'speed',
  'outputs[].ranged.releaseHeight':'length','outputs[].ranged.launchSpeed':'speed',
  'outputs[].ranged.elevation':'angle','outputs[].ranged.elevationSlew':'angular_speed',
  'outputs[].ranged.turret':'angle','outputs[].ranged.turretSlew':'angular_speed',
  'outputs[].ranged.aimTolerance':'angle',
  'outputs[].ranged.firesWhileMoving.maxRobotSpeed':'speed',
  'outputs[].ranged.firesWhileMoving.successFraction':'fraction',
  'endgame.climbTime':'time','endgame.reachHeight':'length','endgame.liftHeight':'length',
});

const INTEGER=new Set(['storage.capacity.*']);
const fail=(path,message)=>{throw Error(path+': '+message);};
const text=s=>typeof s==='string'&&s.trim().length>0;
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const at=(path,key)=>path?path+'.'+key:key;
const generic=path=>path.replace(/\[\d+\]/g,'[]').replace(/^storage\.capacity\..+$/,'storage.capacity.*');
const canonical=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?'['+x.map(canonical).join(',')+']':
  '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
const tidy=n=>Number(n.toPrecision(12));

export function normalizeBotNickname(raw) {
  if(typeof raw!=='string')throw Error('nickname must be a string.');
  const cleaned=raw.replace(/[\u0000-\u001f\u007f]+/g,' ').trim().replace(/\s+/g,' ');
  if(cleaned.length>MAX_NICKNAME_LENGTH)throw Error('nickname must be at most '+MAX_NICKNAME_LENGTH+' characters (got '+cleaned.length+').');
  return cleaned;
}

export function factorFor(field,unit) {
  const kind=FIELD_KIND[generic(field)];
  if(!kind)fail(field,'unknown concept quantity field.');
  const factors=UNIT_FACTORS[kind];
  if(!Object.hasOwn(factors,unit))fail(field+'.unit','"'+unit+'" is not a '+kind+' unit; use '+Object.keys(factors).join(', ')+'.');
  return {kind,factor:factors[unit],siUnit:SI_UNIT[kind]};
}

export function toSI(value,field,unit) {
  return tidy(value*factorFor(field,unit).factor);
}

export function fromSI(siValue,field,unit) {
  return tidy(siValue/factorFor(field,unit).factor);
}

function fields(o,path,required,optional=[]) {
  if(!object(o))fail(path||'concept','supply an object.');
  for(const k of required)if(o[k]===undefined)fail(at(path,k),'is required.');
  for(const k of Object.keys(o))if(!required.includes(k)&&!optional.includes(k))fail(at(path,k),'is not a concept field.');
  return o;
}
function provenance(o,path) {
  if(!LABELS.includes(o.label))fail(path+'.label','use required, assumed or observed.');
  if(!text(o.basis))fail(path+'.basis','state the basis for this value.');
}
function checkBounds(si,path,where=path) {
  const [lo,hi]=VALIDITY[generic(path)];
  if(!Number.isFinite(si)||si<lo-1e-9||si>hi+1e-9)fail(where,'must lie within '+lo+' to '+hi+' '+SI_UNIT[FIELD_KIND[generic(path)]]+'.');
  if(INTEGER.has(generic(path))&&!Number.isInteger(si))fail(where,'must be a whole number.');
  return si;
}
function quantity(o,path) {
  if(!object(o))fail(path,'supply a {value, unit, label, basis} quantity.');
  fields(o,path,['value','unit','label','basis'],['min','max','note']);provenance(o,path);
  const {factor}=factorFor(path,o.unit);
  if(!Number.isFinite(o.value))fail(path+'.value','must be a finite number.');
  const si=checkBounds(tidy(o.value*factor),path);
  if((o.min!==undefined)!==(o.max!==undefined))fail(path,'give both min and max when specifying bounds.');
  if(o.min!==undefined){
    const lo=checkBounds(tidy(o.min*factor),path,path+'.min'), hi=checkBounds(tidy(o.max*factor),path,path+'.max');
    if(lo>hi)fail(path,'min '+o.min+' exceeds max '+o.max+'.');
    if(si<lo-1e-9||si>hi+1e-9)fail(path,'value '+o.value+' must lie within ['+o.min+', '+o.max+'].');
  }
  return si;
}
function range(o,path,optional=[]) {
  if(!object(o))fail(path,'supply a {min, max, unit, label, basis} range.');
  fields(o,path,['unit','label','basis'],['value','min','max','note',...optional]);provenance(o,path);
  const {factor}=factorFor(path,o.unit);
  const hasRange=o.min!==undefined||o.max!==undefined;
  if(hasRange&&(o.min===undefined||o.max===undefined))fail(path,'give both min and max.');
  if(!hasRange&&o.value===undefined)fail(path,'give value or both min and max.');
  const aMin=hasRange?o.min:o.value, aMax=hasRange?o.max:o.value;
  if(!Number.isFinite(aMin)||!Number.isFinite(aMax))fail(path,'bounds must be finite numbers.');
  const min=checkBounds(tidy(aMin*factor),path,path+'.min');
  const max=checkBounds(tidy(aMax*factor),path,path+'.max');
  if(min>max)fail(path,'min '+aMin+' exceeds max '+aMax+'.');
  const value=o.value!==undefined?checkBounds(tidy(o.value*factor),path,path+'.value'):tidy(0.5*(min+max));
  if(value<min-1e-9||value>max+1e-9)fail(path,'value must lie within [min, max].');
  return {min,max,value,unit:o.unit};
}
function flag(v,path) {
  if(typeof v!=='boolean')fail(path,'use true or false.');
  return v;
}
function pieces(list,path) {
  if(!Array.isArray(list)||!list.length||!list.every(text)||new Set(list).size!==list.length)
    fail(path,'list one or more distinct piece types.');
  return [...list];
}
function face(v,path) {
  if(!FACES.includes(v))fail(path,'use front, back, left or right.');
  return v;
}

function parse(doc) {
  fields(doc,'',['schema','id','name','basis','body','drive','inputs','storage','outputs'],
    ['$schema','nickname','mass','endgame','concurrency','note']);
  if(doc.schema!==CONCEPT_SCHEMA)fail('schema','use '+CONCEPT_SCHEMA+'.');
  if(typeof doc.id!=='string'||!/^[a-z0-9][a-z0-9._-]*$/.test(doc.id))fail('id','use lower-case letters, digits, dot, dash or underscore.');
  for(const k of ['name','basis'])if(!text(doc[k]))fail(k,'supply a non-empty string.');
  let nickname;
  if(doc.nickname!==undefined){
    try{const clean=normalizeBotNickname(doc.nickname);if(clean)nickname=clean;}
    catch(e){fail('nickname',e.message);}
  }

  const b=fields(doc.body,'body',['frameLength','frameWidth','bumper','stowedHeight','maxHeight','maxReach'],['groundClearance','frameProfile','bellyPackaging']);
  const body=Object.fromEntries(['frameLength','frameWidth','bumper','stowedHeight','maxHeight','maxReach']
    .map(k=>[k,quantity(b[k],'body.'+k)]));
  if(b.groundClearance!==undefined)body.groundClearance=quantity(b.groundClearance,'body.groundClearance');
  if(body.maxHeight<body.stowedHeight-1e-9)fail('body.maxHeight','must not be below body.stowedHeight.');
  if(b.frameProfile!==undefined){
    try{framePlan(body.frameLength,body.frameWidth,b.frameProfile,body.bumper,1000);}
    catch(e){fail('body.frameProfile',e.message);}
  }
  const bellyPackaging=b.bellyPackaging===undefined?'standard':b.bellyPackaging;
  if(bellyPackaging!=='standard'&&bellyPackaging!=='between-modules')
    fail('body.bellyPackaging','use standard or between-modules.');
  body.bellyPackaging=bellyPackaging;

  let mass=null;
  if(doc.mass!==undefined){
    const r=range(doc.mass,'mass');
    mass={min:r.min,max:r.max,value:r.value,label:doc.mass.label,basis:doc.mass.basis,authoredUnit:doc.mass.unit,
      authoredMin:doc.mass.min??doc.mass.value,authoredMax:doc.mass.max??doc.mass.value};
  }

  const d=fields(doc.drive,'drive',['topSpeed','accel','rotation'],['type','strafeSpeed']);
  const driveType=d.type===undefined?'swerve':d.type;
  if(!DRIVE_TYPES.includes(driveType))fail('drive.type','use swerve, differential, tank, mecanum or other.');
  const canonDrive=canonicalDriveType(driveType);
  if(d.strafeSpeed!==undefined&&canonDrive!=='mecanum'&&canonDrive!=='other')
    fail('drive.strafeSpeed','is only allowed when drive.type is mecanum or other (got '+driveType+').');
  const topSpeed=quantity(d.topSpeed,'drive.topSpeed');
  const strafeSpeed=d.strafeSpeed!==undefined
    ? quantity(d.strafeSpeed,'drive.strafeSpeed')
    : canonDrive==='mecanum'
      ? tidy(0.8*topSpeed)
      : canonDrive==='differential'
        ? 0
        : topSpeed;
  const drive={type:driveType,topSpeed,strafeSpeed,
    accel:quantity(d.accel,'drive.accel'),rotation:quantity(d.rotation,'drive.rotation')};
  if(body.bellyPackaging==='between-modules'){
    if(driveType!=='swerve')fail('body.bellyPackaging','"between-modules" requires drive.type "swerve" (got '+driveType+').');
    if(body.frameLength<0.50-1e-9||body.frameWidth<0.50-1e-9)
      fail('body.bellyPackaging','"between-modules" requires frameLength >= 0.50 m and frameWidth >= 0.50 m.');
  }

  const span=f=>(f==='front'||f==='back'?body.frameWidth:body.frameLength)+2*body.bumper;
  const ids=new Set();
  const port=(p,path)=>{
    if(typeof p?.id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p.id))fail(path+'.id','use letters, digits, dot, dash or underscore.');
    if(ids.has(p.id))fail(path+'.id','"'+p.id+'" is already used by another port.');
    ids.add(p.id);
  };
  if(!Array.isArray(doc.inputs)||!doc.inputs.length)fail('inputs','supply a non-empty array of input ports.');
  const inputs=doc.inputs.map((p,i)=>{
    const path='inputs['+i+']';
    fields(p,path,['id','face','width','extension','pieces','headingTolerance','acquireHeight','secondsPerPiece','requiresStop'],['mount']);
    port(p,path);
    const side=face(p.face,path+'.face'), width=quantity(p.width,path+'.width');
    if(width>span(side)+1e-6)fail(path+'.width','must fit the bumpered '+side+' face ('+span(side)+' m).');
    const extension=quantity(p.extension,path+'.extension');
    const extHigh=p.extension.max!==undefined?toSI(p.extension.max,path+'.extension',p.extension.unit):extension;
    const mount=p.mount===undefined?(extension===0?'under-bumper':'over-bumper'):p.mount;
    if(mount!=='over-bumper'&&mount!=='under-bumper')fail(path+'.mount','use over-bumper or under-bumper.');
    if(mount==='under-bumper'&&extHigh>body.bumper+1e-6){
      fail(path+'.mount','"under-bumper" intake extension ('+extHigh+' m) exceeds body.bumper ('+body.bumper+' m).');
    }
    const acq=range(p.acquireHeight,path+'.acquireHeight');
    return {id:p.id,face:side,mount,width,extension,pieces:pieces(p.pieces,path+'.pieces'),
      headingTolerance:quantity(p.headingTolerance,path+'.headingTolerance'),
      acquireHeight:{min:acq.min,max:acq.max},
      secondsPerPiece:quantity(p.secondsPerPiece,path+'.secondsPerPiece'),requiresStop:flag(p.requiresStop,path+'.requiresStop')};
  });

  const s=fields(doc.storage,'storage',['capacity','transferTime'],['expandedHeight','expandedReach','bumperContainment']);
  if(!object(s.capacity)||!Object.keys(s.capacity).length)fail('storage.capacity','map each piece type to a capacity quantity.');
  const bumperContainment=s.bumperContainment===undefined?false:flag(s.bumperContainment,'storage.bumperContainment');
  const storage={capacity:Object.fromEntries(Object.entries(s.capacity).map(([k,q])=>[k,quantity(q,'storage.capacity.'+k)])),
    transferTime:quantity(s.transferTime,'storage.transferTime'),
    bumperContainment};
  if(s.expandedHeight!==undefined){
    const expandedHeight=quantity(s.expandedHeight,'storage.expandedHeight');
    if(expandedHeight<body.stowedHeight-1e-6)fail('storage.expandedHeight','must be at least body.stowedHeight.');
    if(expandedHeight>body.maxHeight+1e-6)fail('storage.expandedHeight','must not exceed body.maxHeight.');
    storage.expandedHeight=expandedHeight;
  }
  if(s.expandedReach!==undefined){
    const expandedReach=quantity(s.expandedReach,'storage.expandedReach');
    if(expandedReach>body.maxReach+1e-6)fail('storage.expandedReach','must not exceed body.maxReach.');
    storage.expandedReach=expandedReach;
  }

  if(!Array.isArray(doc.outputs)||!doc.outputs.length)fail('outputs','supply a non-empty array of output ports.');
  const outputs=doc.outputs.map((p,i)=>{
    const path='outputs['+i+']', kind=p?.kind;
    if(kind!=='place'&&kind!=='ranged')fail(path+'.kind','use place or ranged.');
    fields(p,path,['id','kind','pieces','secondsPerPiece','requiresStop','successFraction',kind],['face','faces']);
    port(p,path);
    let primaryFace, facesList;
    if(p.faces!==undefined){
      if(!Array.isArray(p.faces)||p.faces.length<1||p.faces.length>2)
        fail(path+'.faces','list 1 or 2 distinct robot faces.');
      facesList=p.faces.map((f,j)=>face(f,path+'.faces['+j+']'));
      if(new Set(facesList).size!==facesList.length)fail(path+'.faces','faces must be distinct.');
      if(p.face!==undefined){
        const f=face(p.face,path+'.face');
        if(f!==facesList[0])fail(path+'.face','must match faces[0] ("'+facesList[0]+'") when both face and faces are given.');
      }
      primaryFace=facesList[0];
    } else if(p.face!==undefined){
      primaryFace=face(p.face,path+'.face');
      facesList=[primaryFace];
    } else {
      fail(path+'.face','supply face or faces.');
    }
    const out={id:p.id,face:primaryFace,faces:facesList,kind,pieces:pieces(p.pieces,path+'.pieces'),
      secondsPerPiece:quantity(p.secondsPerPiece,path+'.secondsPerPiece'),requiresStop:flag(p.requiresStop,path+'.requiresStop'),
      successFraction:quantity(p.successFraction,path+'.successFraction')};
    const sub=path+'.'+kind;
    if(kind==='place'){
      const q=fields(p.place,sub,['standOff','headingTolerance','releaseHeight'],['liftRate']);
      const so=range(q.standOff,sub+'.standOff'), rh=range(q.releaseHeight,sub+'.releaseHeight');
      const lr=q.liftRate!==undefined?quantity(q.liftRate,sub+'.liftRate'):undefined;
      out.place={standOff:{min:so.min,max:so.max},headingTolerance:quantity(q.headingTolerance,sub+'.headingTolerance'),
        releaseHeight:{min:rh.min,max:rh.max},...(lr===undefined?{}:{liftRate:lr})};
    } else {
      const q=fields(p.ranged,sub,['releaseHeight','launchSpeed','elevation','aimTolerance'],
        ['elevationSlew','turret','turretSlew','firesWhileMoving']);
      const el=range(q.elevation,sub+'.elevation');
      const elSlew=q.elevationSlew!==undefined?quantity(q.elevationSlew,sub+'.elevationSlew'):null;
      if(el.min<el.max&&elSlew===null)fail(sub+'.elevationSlew','an adjustable elevation range needs elevationSlew.');
      let turret=null;
      if(q.turret!==undefined&&q.turret!==null){
        const t=range(q.turret,sub+'.turret');
        if(t.min===t.max)fail(sub+'.turret','a turret needs travel (min < max); omit turret for none.');
        if(t.min>0||t.max<0)fail(sub+'.turret','must include 0, the face normal where each match starts.');
        if(q.turretSlew===undefined)fail(sub+'.turretSlew','a turret needs turretSlew.');
        turret={minDeg:t.min,maxDeg:t.max,slewDegS:quantity(q.turretSlew,sub+'.turretSlew')};
      }
      let moving=false;
      if(q.firesWhileMoving!==undefined&&q.firesWhileMoving!==false){
        if(out.requiresStop)fail(sub+'.firesWhileMoving','an output that requiresStop cannot fire while moving.');
        const m=fields(q.firesWhileMoving,sub+'.firesWhileMoving',['maxRobotSpeed','successFraction']);
        moving={maxRobotSpeed:quantity(m.maxRobotSpeed,sub+'.firesWhileMoving.maxRobotSpeed'),
          successFraction:quantity(m.successFraction,sub+'.firesWhileMoving.successFraction')};
      }
      const ls=range(q.launchSpeed,sub+'.launchSpeed');
      out.ranged={releaseHeight:quantity(q.releaseHeight,sub+'.releaseHeight'),launchSpeed:{min:ls.min,max:ls.max},
        elevation:{min:el.min,max:el.max,slewDegS:elSlew},turret,
        aimTolerance:quantity(q.aimTolerance,sub+'.aimTolerance'),firesWhileMoving:moving};
    }
    return out;
  });
  for(const [list,name] of [[inputs,'inputs'],[outputs,'outputs']])list.forEach((p,i)=>p.pieces.forEach(piece=>{
    if(!Object.hasOwn(storage.capacity,piece))fail('storage.capacity.'+piece,'is required: '+name+'['+i+'] handles '+piece+'.');
  }));

  const c=doc.concurrency!==undefined?fields(doc.concurrency,'concurrency',['intakeWhileScoring']):{intakeWhileScoring:false};
  const concurrency={intakeWhileScoring:flag(c.intakeWhileScoring,'concurrency.intakeWhileScoring')};
  let endgame;
  if(doc.endgame!==undefined){
    const eg=fields(doc.endgame,'endgame',['climbTime'],['reachHeight','liftHeight','targetKey','periods','unlatchAfterAuto','multiStage','maxStages']);
    if(eg.targetKey!==undefined&&!text(eg.targetKey))fail('endgame.targetKey','supply a non-empty string.');
    const reachHeight=eg.reachHeight!==undefined?quantity(eg.reachHeight,'endgame.reachHeight'):Math.min(0.74,body.maxHeight);
    if(eg.reachHeight!==undefined&&reachHeight>body.maxHeight+1e-9){
      fail('endgame.reachHeight','must not exceed body.maxHeight ('+body.maxHeight+' m).');
    }
    let periods;
    if(eg.periods!==undefined){
      const rawPeriods=eg.periods==='BOTH'?['BOTH']:eg.periods;
      if(!Array.isArray(rawPeriods)||!rawPeriods.length||!rawPeriods.every(p=>p==='AUTO'||p==='TELEOP'||p==='BOTH')){
        fail('endgame.periods','list one or more of AUTO, TELEOP, or BOTH.');
      }
      if(rawPeriods.includes('BOTH')){
        periods=['AUTO','TELEOP'];
      }else{
        periods=[...new Set(rawPeriods)];
      }
    }
    let liftHeight;
    if(eg.liftHeight!==undefined)liftHeight=quantity(eg.liftHeight,'endgame.liftHeight');
    let unlatchAfterAuto;
    if(eg.unlatchAfterAuto!==undefined)unlatchAfterAuto=flag(eg.unlatchAfterAuto,'endgame.unlatchAfterAuto');
    let multiStage;
    if(eg.multiStage!==undefined)multiStage=flag(eg.multiStage,'endgame.multiStage');
    let maxStages;
    if(eg.maxStages!==undefined){
      if(typeof eg.maxStages!=='number'||!Number.isInteger(eg.maxStages)||eg.maxStages<1||eg.maxStages>10){
        fail('endgame.maxStages','must be a whole number between 1 and 10.');
      }
      maxStages=eg.maxStages;
    }
    endgame={
      enabled:true,
      target:eg.targetKey??'',
      climbTime:quantity(eg.climbTime,'endgame.climbTime'),
      reachHeight,
      ...(liftHeight===undefined?{}:{liftHeight}),
      ...(periods===undefined?{}:{periods}),
      ...(unlatchAfterAuto===undefined?{}:{unlatchAfterAuto}),
      ...(multiStage===undefined?{}:{multiStage}),
      ...(maxStages===undefined?{}:{maxStages}),
    };
  }
  return {body,frameProfile:b.frameProfile,...(nickname===undefined?{}:{nickname}),mass,drive,inputs,storage,outputs,concurrency,...(endgame===undefined?{}:{endgame})};
}

export function validateConceptBot(doc) {
  parse(doc);
  return doc;
}

export function compileConceptBot(doc) {
  const {body,frameProfile,nickname,...c}=parse(doc);
  return {
    length:body.frameLength,width:body.frameWidth,height:body.stowedHeight,bumper:body.bumper,speed:c.drive.topSpeed,
    ...(frameProfile===undefined?{}:{frameProfile:structuredClone(frameProfile)}),
    concept:{
      id:doc.id,digest:createHash('sha256').update(canonical(doc)).digest('hex'),
      ...(nickname===undefined?{}:{nickname}),
      drive:c.drive,
      body:{frameLength:body.frameLength,frameWidth:body.frameWidth,bumper:body.bumper,
        stowedHeight:body.stowedHeight,maxHeight:body.maxHeight,maxReach:body.maxReach,
        bellyPackaging:body.bellyPackaging},
      mass:c.mass,inputs:c.inputs,storage:c.storage,outputs:c.outputs,concurrency:c.concurrency,
      ...(c.endgame===undefined?{}:{endgame:c.endgame}),
    },
  };
}
