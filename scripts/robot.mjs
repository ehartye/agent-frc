import {sample} from "./scalar.mjs";
/** One scoring cycle. Only inputs cross the file boundary. All distances in mm. */
export const families = {
  drive:["swerve-drive","differential-drive","mecanum-drive"],
  intake:["roller-contact","jaw-gripper","vacuum-gripper"],
  shooter:["flywheel-launcher"], turret:["rotary-turret"],
  arm:["pivoting-arm","articulated-arm","four-bar-linkage"],
  elevator:["guided-elevator","cascade-elevator","continuous-elevator"],
  climber:["winch","hook-engagement","climbing-stilt"]
};
const axes = ["x","y","z"];
const extents = ["length","width","height"];
const number = (n,min=.001) => Number.isFinite(n) && n>=min && n<=1e6;
const exact = (obj,fields) => obj && typeof obj==="object" && !Array.isArray(obj) &&
  Object.keys(obj).length===fields.length && fields.every(k=>Object.hasOwn(obj,k));
const short = s => typeof s==="string" && s.trim() && s.length<=128 && !/[\x00-\x1f\x7f]/.test(s);
const round = n=>Math.round(n*1e9)/1e9;
const end = p=>round(p.start_s+p.duration_s);

export function integrate(robot,validate) {
  if (!exact(robot,["schema","candidate","before","basis","limits","parts"]) ||
      robot.schema!=="whole-robot/v1" || !short(robot.candidate) || !short(robot.basis) ||
      !Number.isInteger(robot.before) || robot.before<1000 || robot.before>9999 ||
      !Array.isArray(robot.parts) || !robot.parts.length || robot.parts.length>7)
    throw Error("Supply a whole-robot/v1 candidate, assumptions, four-digit cutoff and 1–7 cases.");
  const {limits,parts}=robot;
  if (!exact(limits,["kg","amps","idle_A","cycle_s",...extents]) ||
      !Object.keys(limits).every(k=>number(limits[k],k==="idle_A"?0:.001)))
    throw Error("Check positive budgets and nonnegative background current.");
  const seen=new Set();
  for (const p of parts) {
    const kind=p?.request?.mechanism;
    if (!exact(p,["request","type","kg","amps","start_s","duration_s",...axes,...extents]) ||
        typeof kind!=="string" || !Object.hasOwn(families,kind) || !families[kind].includes(p.type) ||
        seen.has(kind) || !p.request.model || !Object.values(p.request.model).every(Number.isFinite))
      throw Error("Use one scalar model per family and a compatible archive design type.");
    validate(p.request);
    seen.add(kind);
    if (!["kg","amps","duration_s",...extents].every(k=>number(p[k])) ||
        !axes.every(k=>number(p[k],-1e6)) || !number(p.start_s,0))
      throw Error("Check "+kind+" dimensions, mass, active current and timing.");
  }
  const sum = f=>parts.reduce((n,p)=>n+f(p),0);
  const kg=sum(p=>p.kg);
  const cg_mm=axes.map(a=>round(sum(p=>p.kg*p[a])/kg));
  const marks=[...new Set([0,...parts.flatMap(p=>[round(p.start_s),end(p)])])].sort((a,b)=>a-b);
  const windows=marks.slice(0,-1).map((from_s,i)=>{
    const running=parts.filter(p=>round(p.start_s)<=from_s && from_s<end(p));
    const amps=round(running.reduce((a,p)=>a+p.amps,limits.idle_A));
    return {from_s,to_s:marks[i+1],running:running.map(p=>p.request.mechanism),amps,margin_A:round(limits.amps-amps)};
  });
  const peak_A=Math.max(...windows.map(w=>w.amps));
  const cycle_s=marks.at(-1);
  const pairs=[],bounds=[];
  for (const [i,p] of parts.entries()) {
    const name=p.request.mechanism;
    const margins_mm=axes.map((a,j)=>{
      const size=limits[extents[j]], center=j===2?size/2:0;
      return round((size-p[extents[j]])/2-Math.abs(p[a]-center));
    });
    bounds.push({name,margins_mm});
    for (const q of parts.slice(0,i)) {
      const gaps=axes.map((a,j)=>Math.abs(p[a]-q[a])-(p[extents[j]]+q[extents[j]])/2);
      pairs.push({names:[q.request.mechanism,name],gap_mm:round(Math.max(...gaps))});
    }
  }
  const margins={kg:round(limits.kg-kg),amps:round(limits.amps-peak_A),cycle_s:round(limits.cycle_s-cycle_s),
    envelope_mm:Math.min(...bounds.flatMap(b=>b.margins_mm))};
  const gaps=[];
  if (!seen.has("drive")) gaps.push("Drive absent. Include chassis and other loads before interpreting totals.");
  const cases=parts.map(({request:{mechanism,task,model},duration_s})=>{
    const {outputs,gaps:issues}=sample(mechanism,task,model);
    const timing=["recovery_s","acquisition_s","lift_s"].find(k=>k in outputs);
    const margin_s=timing ? round(duration_s-outputs[timing]) : null;
    for (const issue of issues) gaps.push(mechanism+" · "+issue);
    if (margin_s<0) gaps.push(mechanism+" · window too short for "+timing);
    return {mechanism,timing,modeled_s:outputs[timing],margin_s};
  });
  const drive=parts.find(p=>p.request.mechanism==="drive");
  if (drive && round(kg-drive.request.task.mass_kg)!==0)
    gaps.push("Drive model uses "+drive.request.task.mass_kg+" kg. Recheck at assembled mass.");
  if (parts.length<2) gaps.push("Add another family to check coexistence.");
  return {kg:round(kg),cg_mm,cycle_s,peak_A,margins,bounds,pairs,windows,gaps,cases,
    conflict:cases.some(c=>c.margin_s<0)||Object.values(margins).some(x=>x<0)||pairs.some(p=>p.gap_mm<=0),
    advisory:"Estimate only. Check omitted mass, wiring, loaded current, sag, swept clearance, sequencing and repeated cycles on hardware."};
}

export function proposal({parts,before}) {
  const shape=parts.find(p=>p.request.task.shape)?.request.task.shape;
  return {schema:"archetype-search/v1",before,piece:{shape:shape||"unspecified"},
    proposals:[{id:"assembly",mechanisms:parts.map(p=>p.type)}]};
}
