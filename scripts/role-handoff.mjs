import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {readStudy,evidenceReader,label} from './study-evidence.mjs';

const assert=(ok,message)=>{if(!ok)throw Error(message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const sorted=values=>[...values].sort();
const open=reason=>({status:'open',reason});
/** Carry a project-selected native trial into conceptual design without replaying or rescoring it. */
export function deriveNativeRoleDemand(selection,read) {
  assert(selection?.schema==='agent-frc/role-selection@2','Export a role selection from a native Strategy comparison using the current kernel.');
  const comparison=read(selection.comparison);
  const revision=comparison?.provenance?.revision;
  assert(comparison?.schema==='agent-frc/alliance-comparison@1'&&/^[a-f0-9]{40}$/.test(revision),
    'Select the saved output of a native Strategy comparison.');
  const context=comparison.contexts.find(row=>row.id===selection.context);
  const cellIndex=comparison.cells.findIndex(row=>row.context===selection.context&&row.role===selection.role);
  const cell=comparison.cells[cellIndex];
  const trialIndex=cell?.trials.findIndex(row=>row.sample===selection.sample);
  const trial=cell?.trials[trialIndex];
  assert(context?.field&&trial,'Choose a role, context and explicit sample from the native Strategy comparison.');
  const match=trial.match;
  assert(match.provenance?.revision===revision,'The selected trial has a different kernel revision from the comparison.');
  assert(match.modeledReading===comparison.modeledReading&&match.selection?.level===comparison.selection?.level&&
    same(sorted(match.selection?.events??[]),sorted(comparison.selection?.events??[])),
    'The selected trial has a different modeled reading or event context from the comparison.');
  const reading=match.referee?.readings.find(row=>row.reading===match.modeledReading);
  assert(reading||match.referee===null,'The selected trial has no result for its modeled reading.');

  const phase=context.field.phases.find(row=>row.name===selection.phase);
  assert(phase,'Choose a named native control phase in the selected context.');
  const windowS=selection.windowS??[0,phase.end-phase.start];
  assert(Array.isArray(windowS)&&windowS.length===2&&windowS.every(Number.isFinite)&&
    windowS[0]>=0&&windowS[0]<windowS[1]&&windowS[1]<=phase.end-phase.start,
    'Choose a positive window in seconds within the selected phase.');
  const matchWindowS=windowS.map(t=>phase.start+t);
  const inWindow=t=>Number.isFinite(t)&&t>=matchWindowS[0]&&t<matchWindowS[1];
  const choices=context.field.stations.filter(row=>row.key===selection.station&&
    (selection.outcome===undefined||row.outcome===selection.outcome));
  assert(selection.station===null?selection.outcome===undefined:choices.length===1,'Choose an exact task field copy or set the station to null for a narrative handoff.');
  const station=choices[0];
  const focalRobot=cell.focal.side[0].toUpperCase()+cell.focal.slot;
  const outcome=station?.outcome??null;
  const passage=outcome==='credited';
  const events=outcome===null?[]:passage?(reading?.events??[]):match.motion.events;
  const placement=outcome==='placed';
  const witnessed=events.filter(row=>row.robot===focalRobot&&row.key===station?.key&&
    inWindow(passage?row.at:row.t)&&(passage?row.credited?.length:row.operation===(placement?'place':'acquire')));
  const witnesses=witnessed.filter(row=>label(row.piece)&&(!placement||
    (label(row.support)&&Array.isArray(row.at)&&row.at.length===3&&row.at.every(Number.isFinite))));
  const observedPieces=station&&(!passage||reading)?witnesses.length:null;
  const completeWindow=reading||match.observationEnd>=matchWindowS[1];
  const relevantUndecided=passage&&reading?reading.undecided.filter(row=>
    [station.key,focalRobot,cell.focal.side.toUpperCase()].includes(row.holder)&&
    row.first<matchWindowS[1]&&row.last>=matchWindowS[0]):[];
  const reason=!station?'This role has no compatible station for a focal rate.':
    trial.status!=='complete'?'The selected trial has incomplete or undecided match-point evidence.':
    relevantUndecided.length?'The modeled reading has undecided evidence at this station or for the focal robot or alliance during the window.':
    witnessed.length!==witnesses.length?'An occurrence in the selected window lacks its piece identifier or placement support evidence.':
    !observedPieces?'No positive focal opportunity was witnessed in this window.':null;
  return {
    schema:'agent-frc/role-demand@2',
    identity:{role:cell.role,context:cell.context,sample:trial.sample,focalRobot,phase:phase.name,
      windowS,matchWindowS,station:station?.key??null,outcome},
    rules:{kernelRevision:revision,...match.source,eventContext:match.selection,reading:match.modeledReading},
    source:selection,comparisonTrace:'/cells/'+cellIndex+'/trials/'+trialIndex,
    status:reason?'open':'observed-opportunity',...(reason?{reason}:{}),
    observedPieces,observedPerSecond:observedPieces!==null&&completeWindow?observedPieces/(windowS[1]-windowS[0]):null,
    distinctPieces:observedPieces!==null?new Set(witnesses.map(row=>row.piece)).size:null,witnesses,
    scoringOpen:trial.scoringOpen,relevantUndecided,
    alliancePoints:{status:trial.status,score:trial.score,scope:'Whole sampled match under the modeled reading.'},
    focalPaidCredit:open('The referee reports paid match points by alliance.'),
    ...(station?{}:{next:'Link this comparison trace in the strategy narrative and capability record. State whose outcome was observed and leave the unsupported focal demand open.'}),
    scope:'Opportunity observed in one selected match sample and half-open window. State and support any project capability target separately.'
  };
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [file,root,...extra]=process.argv.slice(2);
    assert(file&&!extra.length,'Usage: role-handoff.mjs SELECTION.json [PROJECT_ROOT]');
    const selection=readStudy(file).value, read=evidenceReader(root??path.dirname(file));
    const demand=deriveNativeRoleDemand(selection,read);
    console.log(JSON.stringify(demand,null,2));
  }catch(e){console.error(e.message);process.exitCode=1;}
}
