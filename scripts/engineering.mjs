import {calculate} from "./envelope.mjs";
import {synthesis} from "./project.mjs";
import {validateTrade,compareTrade} from "./trade.mjs";
import {analyze,scopeFor} from "./trials.mjs";
import {integrate} from "./robot.mjs";

const only=(o,keys)=>o && typeof o==="object" && !Array.isArray(o) && Object.keys(o).every(k=>keys.includes(k));
const note=(s,n=360)=>typeof s==="string" && s.trim() && s.length<=n && !/[\x00-\x1f\x7f]/.test(s);
export const same=(a,b)=>a===b || !!(a && b && typeof a==="object" && typeof b==="object" &&
  Array.isArray(a)===Array.isArray(b) && Object.keys(a).length===Object.keys(b).length &&
  Object.keys(a).every(k=>Object.hasOwn(b,k) && same(a[k],b[k])));
const scope=({model,...request})=>({limit:3,grades:["A","B","C"],...request});
export const prompts={
  change:"What changed and why?",
  assumptions:"Which assumptions need checking?",
  lesson:"What would you reuse or avoid?",
  applies:"When does that lesson apply?",
  review:"What did the reviewer challenge?",
  next:"Who will check what, and how will you know?"
};

export function appendRecord(prior,study,notes,robot,validate) {
  const record={schema:"engineering-record/v1",revisions:[
    ...(prior?.revisions??[]),structuredClone({study,notes,...(robot!==undefined && {robot})})
  ]};
  inspect(record,validate);
  return record;
}

// Store only inputs and attributed observations. Rebuild every revision, even historical ones.
export function inspect(record,validate) {
  if (!only(record,["schema","revisions"]) || record.schema!=="engineering-record/v1" ||
      !Array.isArray(record.revisions) || !record.revisions.length || record.revisions.length>12 ||
      new TextEncoder().encode(JSON.stringify(record,null,2)+"\n").length>4*1024*1024)
    throw Error("Use engineering-record/v1 with 1–12 revisions under 4 MiB.");
  let baseline;
  return record.revisions.map((revision,i)=>{
    const {study,notes,robot}=revision;
    if (!only(revision,["study","notes","robot"]) || !only(notes,Object.keys(prompts)) ||
        !Object.keys(prompts).every(k=>note(notes[k])) ||
        !only(study,["schema","scenario","study","pins","refs","filters","caseIndex","trade","project","notebook"]) ||
        study.schema!=="workbench/v1" || !only(study.study,["candidate","stage"]))
      throw Error("Complete every reflection in 1–360 characters. Save inputs only.");
    const {scenario:s,study:{candidate,stage},project,trade,notebook,pins,refs}=study;
    if (!note(candidate,128) || !["conceptual","preliminary"].includes(stage) || !s.before ||
        (stage==="preliminary" && (!baseline || !s.model)) ||
        (baseline && (candidate!==baseline.study.candidate || !same(scope(s),scope(baseline.scenario)))))
      throw Error("Begin with a concept. Keep its candidate, task, cutoff and evidence scope. Preliminary needs a model.");
    if (i) {
      for (const [j,series] of (record.revisions[i-1].study.notebook?.series??[]).entries()) {
        const newer=notebook?.series?.[j];
        if (!newer || !same({...newer,runs:newer.runs.slice(0,series.runs.length)},series))
          throw Error("Retain earlier prototype series and runs. Append new observations.");
      }
    }
    if (stage==="conceptual") {
      if (i && record.revisions[i-1].study.study.stage==="preliminary") throw Error("Start a new record for a new concept.");
      baseline=study;
    }
    if (!Array.isArray(pins) || !Array.isArray(refs) || !study.filters || typeof study.filters!=="object" || Array.isArray(study.filters) ||
        pins.length>3 || new Set(pins).size!==pins.length || !pins.every(id=>typeof id==="string" && /^\d{4}-\d+\/[a-z0-9-]+$/.test(id) && +id.slice(0,4)<s.before) ||
        !refs.every(r=>only(r,["id","sources"]) && pins.includes(r.id) && Array.isArray(r.sources) &&
          r.sources.length && r.sources.every(u=>{
            if (!note(u,2048) || !URL.canParse(u)) return false;
            const url=new URL(u);
            return url.protocol==="https:" && !url.username && !url.password;
          })) || new Set(refs.map(r=>r.id)).size!==refs.length)
      throw Error("Use earlier pinned references and HTTPS source leads.");
    validate.study(study);
    const envelope=calculate(s);
    if (trade!==undefined) validateTrade(s.model,trade);
    if (project!==undefined && trade!==undefined) throw Error("Choose one hardware search.");
    const search=project!==undefined?synthesis(s,project,calculate):trade?compareTrade(s,trade,envelope.samples):null;
    const sample=envelope?.samples[trade && search.chosen?search.chosen.index:study.caseIndex??0];
    const trials=notebook===undefined?[]:analyze(notebook,t=>validate.request({schema:"design-fit/v1",...t},candidate,s.before))
      .map((report,j)=>({...report,...notebook.series[j],matches:!!project?.choice && same(notebook.series[j].scope,scopeFor(s,project))}));
    let assembly;
    if (robot!==undefined) {
      assembly=integrate(robot,t=>validate.request(t,candidate,s.before));
      if (!sample || robot.candidate!==candidate || robot.before!==s.before ||
          !robot.parts.some(p=>same(p.request,{...s,model:sample.inputs})))
        throw Error("Capture this exact case in Robot with the same candidate and cutoff first.");
    }
    return {sample,envelope,search,trials,assembly};
  });
}

const fmt=v=>typeof v==="number"?Math.abs(v)<1e-12?0:Number(v.toPrecision(5)):v??"unknown";
const units=["kg_m2","m_s2","m_s","rad_s","deg_s","per_s","rpm","nm","mm","kg","deg","m","s","j","w","n"];
function name(key) {
  const unit=units.find(u=>key.endsWith("_"+u));
  const label=(unit?key.slice(0,-unit.length-1):key).replaceAll("_"," ");
  const symbol={kg_m2:"kg·m²",m_s2:"m/s²",m_s:"m/s",rad_s:"rad/s",deg_s:"°/s",per_s:"/s",
    nm:"N·m",deg:"°",j:"J",w:"W",n:"N"}[unit]??unit;
  return label+(symbol?" ("+symbol+")":"");
}
const list=o=>Object.entries(o??{}).filter(([k])=>k!=="schema")
  .map(([k,v])=>name(k)+" "+(v && typeof v==="object"?list(v):fmt(v))).join(" · ")||"none";
// Imported text stays inert in Markdown, including HTML and image syntax.
const safe=s=>String(s).replace(/[\r\n\u2028\u2029]/g," ").replace(/[\\\x60*_[\]<>!#|&~$]/g,"\\$&");
export function markdown(record,reports) {
  const lines=["# Private engineering record","","Recomputed estimates and student notes. Verify sources and test independently. No approval or readiness claim."];
  record.revisions.forEach(({study,notes,robot},i)=>{
    const {scenario:s,study:{candidate,stage},project,trade,pins,refs}=study;
    const {sample,envelope,search,trials,assembly}=reports[i];
    const add=(title,body)=>lines.push("", "**"+title+"**  ",safe(body));
    lines.push("", "## "+(i+1)+" · "+(i===reports.length-1?"Latest":"History")+" · "+stage+" · "+safe(candidate)+" · "+s.mechanism);
    add("Requirements",list(s.task)+" · tolerances "+list(s.tolerances)+" · before "+s.before+" · grades "+(s.grades??"default")+(s.evidence?" · value evidence "+s.evidence:"")+(s.evidence_metrics?" · metrics "+s.evidence_metrics.join(", "):"")+" · filters "+list(study.filters));
    if (!pins.length) add("Precedent gap","No references pinned.");
    for (const id of pins) add("Lead only",id+" · check task fit, grade and missing measurements · "+(refs.find(r=>r.id===id)?.sources.join(" ")??"missing source"));
    if (sample) {
      add("Modeled inputs",list(sample.inputs));
      add("Estimates",list(sample.outputs));
      if (s.mechanism==="shooter" && ["torus","annulus"].includes(s.task.shape))
        add("Ring fit","Check the projected width separately. Only the simple diameter field enters the opening check.");
      add("Limits",[...envelope.limitations,...sample.gaps].join(" "));
    } else add("Estimate gap","No model supplied.");
    if (search) {
      const p=project??trade;
      add("Decision",search.label+(search.direction>0?" ≥ ":" ≤ ")+p.limit+" · performance weight "+p.weight+"% · "+(search.chosen?"case "+(search.chosen.index+1)+" · "+p.choice.reason:"no choice"));
      add("Alternatives",search.eligible+" of "+search.rows.length+" eligible. Selected, leaders and first rejection when available.");
      for (const row of new Set([search.chosen,...search.rows.slice(0,3),search.rows.find(r=>r.failed.length)].filter(Boolean))) {
        add("Case "+(row.index+1),list(row.inputs??envelope.samples[row.index].inputs)+" · "+row.status+" · estimate "+fmt(row.value)+" · margin "+fmt(row.margin)+" · "+[...row.failed,...row.unknown].join(" "));
        if (row.stress) add("Stress",row.stress.status+" · worst margin "+fmt(row.stress.minimum)+" · "+list(row.stress.worst.change)+" · "+row.stress.reasons.join(" "));
      }
      add("Robustness",search.robustness?"Bounds (%) "+list(project.robustness)+" · "+search.robustness.advisory:"Bounds untested.");
    } else add("Decision gap","No trade study or hardware search.");
    add("Prototype", [project?.plan,project?.risk,project?.evidence].filter(Boolean).join(" · ")||"No plan, risk or trial notes recorded.");
    if (!trials.some(t=>t.matches)) add("Measurement gap","No matching prototype series.");
    for (const t of trials) add(t.matches?"Matching trials":"Historical trials",t.conditions+" · "+t.scope.unit+" · predicted "+fmt(t.prediction)+" · observed mean "+fmt(t.average)+" · bias "+fmt(t.bias)+" · misses "+t.misses+" · "+t.runs.map(r=>r.id+" ("+r.source+")").join(", "));
    if (assembly) add("Robot estimate",robot.basis+" · "+assembly.kg+" kg · peak "+assembly.peak_A+" A · cycle "+assembly.cycle_s+" s · margins "+list(assembly.margins)+" · "+assembly.gaps.join(" ")+" "+assembly.advisory);
    for (const [k,label] of Object.entries(prompts)) add(label,notes[k]);
  });
  return lines.join("\n")+"\n";
}
