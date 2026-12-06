'use strict';

const powerChoice = document.getElementById('power-choice');
function selectPowerTrial() {
  document.querySelectorAll('[data-power-trial]').forEach(result => {
    result.hidden = result.dataset.powerTrial !== powerChoice.value;
  });
}
powerChoice.addEventListener('change', selectPowerTrial);
selectPowerTrial();

const form=document.getElementById('rateForm');
function updateRate(){
  const inputs=Array.from(form.querySelectorAll('input'));
  const [target,time,cadence]=inputs.map(i=>i.valueAsNumber);
  const valid=inputs.every(i=>i.validity.valid);
  document.getElementById('required').value=valid?Number((target/time).toFixed(2)):'—';
  document.getElementById('capacity').value=valid?Number((1/cadence).toFixed(2)):'—';
  const delivered=Math.min(target,Math.floor(time/cadence+1e-10));
  document.getElementById('rateNote').textContent=valid?
    'At this cadence, the loader can deliver '+delivered+' of '+target+' pieces in the window.':
    'Enter a positive whole piece count and positive times within the field limits.';
}
form.addEventListener('input',updateRate);form.addEventListener('submit',e=>e.preventDefault());updateRate();

document.getElementById('suspensionChoice').addEventListener('change',event=>{
  for(const row of document.querySelectorAll('[data-suspension-pose]'))
    row.hidden=row.dataset.suspensionPose!==event.target.value;
});

document.getElementById('frameChoice').addEventListener('change',event=>{
  for(const row of document.querySelectorAll('[data-frame-option]'))row.hidden=row.dataset.frameOption!==event.target.value;
});

document.getElementById('throughputChoice').addEventListener('change',event=>{
  for(const row of document.querySelectorAll('[data-throughput-trial]'))row.hidden=row.dataset.throughputTrial!==event.target.value;
});

document.getElementById('captureChoice').addEventListener('change',event=>{
  const whole=event.target.value==='0',rect=document.getElementById('captureRegion');
  const bounds=whole?[2,2,1020,1020]:[276,594,502,287];
  ['x','y','width','height'].forEach((attr,i)=>rect.setAttribute(attr,bounds[i]));
  document.getElementById('captureNote').textContent=whole?'Check the assembly silhouette against its saved projection.':'Inspect the exposed wheel and fork. A missing lower assembly changes the occupied shape inside this rectangle.';
});

document.getElementById('liftFaultChoice').addEventListener('change',event=>{
  for(const row of document.querySelectorAll('[data-lift-fault]'))row.hidden=row.dataset.liftFault!==event.target.value;
});
document.getElementById('dutyChoice').addEventListener('change',event=>{
  for(const row of document.querySelectorAll('[data-duty-case]'))row.hidden=row.dataset.dutyCase!==event.target.value;
});
document.getElementById('coupledChoice').addEventListener('change',event=>{
  for(const row of document.querySelectorAll('[data-coupled-case]'))row.hidden=row.dataset.coupledCase!==event.target.value;
});

function openLinked(){document.getElementById(location.hash.slice(1))?.querySelector('details')?.setAttribute('open','');}
openLinked();window.addEventListener('hashchange',openLinked);
