// The static, offline page of a concept study: the ranking with cost signals and Pareto flags, a fragility banner,
// the margin in each match context and one margin curve per swept quantity with its competitive range and
// break-even values. It reads only the summary fields of agent-frc/concept-results@1, never comparison.cells.
import {writeFileSync} from 'node:fs';
import {inlineThemeFonts} from './theme-fonts.mjs';

const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=n=>Number.isFinite(n)?String(Number(n.toFixed(3))):'—';
const yes=flag=>flag===true?'yes':flag===false?'no':'—';
const pct=n=>Number.isFinite(n)?Math.round(n*100)+'%':'—';

const STYLE=`:root{--ink:#182e49;--muted:#516677;--paper:#f7faf8;--card:#ffffff;--line:#b7c9d0;--accent:#194fb0;--band:#d9ecdf;
--good:#1f7a4d;--bad:#b4432a;--warn-bg:#fae3ce;--warn-edge:#b85a26;--head:#142f63;
--display:"Barlow Condensed","Franklin Gothic Medium","Arial Narrow",sans-serif;--body:"Source Sans 3","Segoe UI",sans-serif}
@media (prefers-color-scheme:dark){:root{--ink:#e9edf2;--muted:#a3afbd;--paper:#11161c;--card:#1a222b;--line:#33404d;--accent:#8db7ff;
--band:#1f3a2c;--good:#6fd0a8;--bad:#ff9a86;--warn-bg:#3a2617;--warn-edge:#f0bd5e;--head:#c9d7ef}}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 var(--body)}
header.site-header{background:#142f63;color:#ffffff;border-bottom:4px solid #ffb282}
.site-bar{max-width:72rem;margin:0 auto;padding:0 clamp(14px,3vw,48px);min-height:62px;display:flex;align-items:center;justify-content:space-between;gap:14px 24px}
.site-brand{display:inline-flex;align-items:center;gap:.7rem;font:700 21px/1 var(--body);letter-spacing:-.03em;color:#ffffff}
.site-mark{display:flex;align-items:flex-end;gap:2px;transform:skew(-14deg)}
.site-mark i{display:block;width:6px;height:18px;background:#ffb282}
.site-mark i:nth-child(2){height:25px}.site-mark i:nth-child(3){height:13px}
.site-context{font:500 .8rem ui-monospace,Consolas,monospace;color:#dfeaf4}
main{max-width:72rem;margin:0 auto;padding:1.5rem clamp(14px,3vw,48px) 3rem}
h1,h2,h3{font-family:var(--display);color:var(--head);margin:1.4rem 0 .4rem;line-height:1.1}h1{font-size:2.2rem;margin-top:0}h2{font-size:1.5rem}h3{font-size:1.15rem;margin:0 0 .3rem;overflow-wrap:anywhere}
p{margin:.3rem 0}.muted,figcaption{color:var(--muted)}figcaption{font-size:.9rem}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;font-size:.95rem}
th,td{border-bottom:1px solid var(--line);padding:4px 10px 4px 0;text-align:left;vertical-align:top}th{font-weight:600}td.n{text-align:right}
#fragility{background:var(--warn-bg);border-left:5px solid var(--warn-edge);padding:10px 14px;margin:1rem 0}#fragility ul{margin:.3rem 0 0;padding-left:1.2rem}
.sweeps{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,330px),1fr));gap:16px}
figure{margin:0;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px}
svg{display:block;width:100%;height:auto}svg text{fill:var(--muted);font:11px var(--body)}
.axis{stroke:var(--line)}.curve{fill:none;stroke:var(--accent);stroke-width:2}.runner{stroke:var(--muted);stroke-dasharray:4 3}
.range{fill:var(--band)}.even{stroke:var(--bad);stroke-width:1.5;stroke-dasharray:2 2}.base{stroke:var(--ink);stroke-width:1}
.dot-in{fill:var(--good)}.dot-out{fill:var(--bad)}code{font-size:.9em}
.badge{display:inline-block;border-radius:4px;padding:0 6px;font-size:.85rem;white-space:nowrap}.badge.warn{background:var(--warn-bg);border:1px solid var(--warn-edge)}
.rp-pills{display:flex;flex-wrap:wrap;gap:4px}.rp-pill{display:inline-block;padding:1px 6px;border-radius:3px;font:600 .78rem ui-monospace,Consolas,monospace;background:var(--band);color:var(--good);border:1px solid var(--good)}
.verdict-allowed{color:var(--good);font-weight:600}.verdict-unresolved{color:var(--warn-edge);font-weight:600}.verdict-violation{color:var(--bad);font-weight:600}
#official-limits details{padding:.6rem 0;border-bottom:1px solid var(--line)}#official-limits summary{cursor:pointer;overflow-wrap:anywhere}
#official-limits th,#official-limits td{min-width:6.5rem}#official-limits td:nth-child(5){min-width:15rem}
`;

const screenId=id=>'robot-limits-'+encodeURIComponent(id);
const readingRows=(screen,rows)=>rows.filter(group=>screen.basis.reading===undefined || group.reading===screen.basis.reading);
function officialLabel(screen) {
  const failed=readingRows(screen,screen.reply.readings).flatMap(group=>group.findings).filter(row=>row.status==='FAIL').length;
  const open=readingRows(screen,screen.coverage).flatMap(group=>group.findings).filter(row=>row.status==='open').length;
  return [failed?`${failed} FAIL`:null,open?`${open} open`:null].filter(Boolean).join(' · ') || 'Screening details';
}

function nativeLimitDetails(screens) {
  const candidates=Object.entries(screens).map(([id,screen])=>{
    const readings=screen.reply.readings.map(group=>{
      const coverage=new Map(screen.coverage.find(row=>row.reading===group.reading)?.findings.map(row=>[row.rule,row]));
      const rows=group.findings.map(finding=>{
        const evidence=coverage.get(finding.rule), margin=finding.margin;
        return `<tr><th scope="row"><code>${esc(finding.rule)}</code><br>${esc(finding.label)}</th><td>${esc(finding.status)}</td>
<td>${margin?`${num(margin.si)} ${esc(margin.base??'')}`:'—'}</td><td>${esc(evidence?.status??'open')}</td>
<td>${esc(finding.detail??'')}${evidence?.reasons?.map(reason=>`<p>${esc(reason)}</p>`).join('')??''}
${evidence?.basis?`<p>${esc(evidence.basis)} · <code>${esc(evidence.source.file)}${esc(evidence.source.pointer)}</code></p>`:''}</td></tr>`;
      }).join('\n');
      return `<h3>${esc(group.reading??'Base reading')}${screen.basis.reading===group.reading?' · selected':''}</h3>
<div class="scroll"><table><thead><tr><th>Rule</th><th>Kernel finding</th><th>Native margin</th><th>Evidence coverage</th><th>Basis and details</th></tr></thead>
<tbody>${rows}</tbody></table></div>`;
    }).join('\n');
    const budget=screen.massBudget;
    return `<details id="${esc(screenId(id))}"><summary><strong>${esc(id)}</strong> · ${esc(officialLabel(screen))}</summary>
${budget?`<p>Project mass budget ${num(budget.min)} to ${num(budget.max)} lb · ${esc(budget.label)}. ${esc(budget.basis)}</p>`:''}
${readings}</details>`;
  }).join('\n');
  return `<section id="official-limits"><h2>Official robot-limit screening</h2>
<p>Each candidate carries native findings and evidence coverage. The team reviews both when it records a choice.</p>${candidates}</section>`;
}

// One margin curve: mean margin against the swept value, the runner-up's mean, the competitive range and break-evens.
function curve(row) {
  const W=360,H=190,L=44,R=12,T=14,B=36, pts=row.margins??[];
  const xs=pts.map(p=>p.value), ys=[...pts.map(p=>p.meanMargin),row.runnerUpMeanMargin].filter(Number.isFinite);
  const [x0,x1]=xs.length?[Math.min(...xs),Math.max(...xs)]:[0,1], [y0,y1]=ys.length?[Math.min(...ys),Math.max(...ys)]:[0,1];
  const padY=(y1-y0)*0.12||1;
  const X=v=>x1===x0?L+(W-L-R)/2:L+(v-x0)/(x1-x0)*(W-L-R), Y=v=>T+(y1+padY-v)/((y1+padY)-(y0-padY))*(H-T-B);
  const parts=[`<line class="axis" x1="${L}" y1="${H-B}" x2="${W-R}" y2="${H-B}"/>`,`<line class="axis" x1="${L}" y1="${T}" x2="${L}" y2="${H-B}"/>`];
  if(row.range){
    const a=X(row.range[0]),b=X(row.range[1]),w=Math.max(b-a,4);
    parts.push(`<rect class="range" x="${(b-a<4?a-2:a).toFixed(1)}" y="${T}" width="${w.toFixed(1)}" height="${H-T-B}"><title>Competitive range ${num(row.range[0])} to ${num(row.range[1])}</title></rect>`);
  }
  if(Number.isFinite(row.runnerUpMeanMargin))parts.push(`<line class="runner" x1="${L}" x2="${W-R}" y1="${Y(row.runnerUpMeanMargin).toFixed(1)}" y2="${Y(row.runnerUpMeanMargin).toFixed(1)}"><title>Runner-up ${esc(row.runnerUp)}: ${num(row.runnerUpMeanMargin)}</title></line>`);
  parts.push(`<line class="base" x1="${X(row.base).toFixed(1)}" x2="${X(row.base).toFixed(1)}" y1="${T}" y2="${H-B}"/>`);
  for(const [side,value] of Object.entries(row.breakEven??{}))if(value!==null){
    parts.push(`<line class="even" x1="${X(value).toFixed(1)}" x2="${X(value).toFixed(1)}" y1="${T}" y2="${H-B}"><title>Break-even ${side}: ${num(value)}</title></line>`,
      `<text x="${X(value).toFixed(1)}" y="${T+10}" text-anchor="${X(value)>W-R-60?'end':X(value)<L+60?'start':'middle'}">break-even ${num(value)}</text>`);
  }
  if(pts.length)parts.push(`<polyline class="curve" points="${pts.map(p=>X(p.value).toFixed(1)+','+Y(p.meanMargin).toFixed(1)).join(' ')}"/>`);
  for(const p of pts)parts.push(`<circle class="${p.competitive?'dot-in':'dot-out'}" cx="${X(p.value).toFixed(1)}" cy="${Y(p.meanMargin).toFixed(1)}" r="3.5"><title>${num(p.value)}: mean ${num(p.meanMargin)}</title></circle>`);
  parts.push(`<text x="${L}" y="${H-B+14}" text-anchor="middle">${num(x0)}</text>`,`<text x="${W-R}" y="${H-B+14}" text-anchor="end">${num(x1)}</text>`,
    `<text x="${(L+W-R)/2}" y="${H-6}" text-anchor="middle">swept value (base ${num(row.base)})</text>`,
    `<text x="${L-4}" y="${Y(y1).toFixed(1)}" text-anchor="end">${num(y1)}</text>`,`<text x="${L-4}" y="${Y(y0).toFixed(1)}" text-anchor="end">${num(y0)}</text>`);
  const summary=row.range?`competitive from ${num(row.range[0])} to ${num(row.range[1])}`:'not competitive at its base value';
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Mean margin of ${esc(row.role)} against ${esc(row.pointer)}: ${summary}">${parts.join('')}</svg>`;
}

function sweepCaption(row) {
  const be=row.breakEven??{}, ibe=row.interpolatedBreakEven??{}, brk=row.breakEvenBracket??{};
  const fmtSide=(v,iv,br,w)=>{
    if(v===null||v===undefined)return w+': none within the sweep';
    const crossing=Number.isFinite(iv)?` (interpolated ~${num(iv)} between ${num(br?.competitive)} and ${num(br?.failing)})`:'';
    return `${w}: ${num(v)}${crossing}`;
  };
  const range=row.range?`Competitive range ${num(row.range[0])} to ${num(row.range[1])}. Break-even ${fmtSide(be.low,ibe.low,brk.low,'below')}, ${fmtSide(be.high,ibe.high,brk.high,'above')}.`:
    `Not competitive at base. ${[row.overtakes?.low,row.overtakes?.high].some(v=>v!==null&&v!==undefined)?
      `It would match or overtake ${esc(row.runnerUp)} at ${[row.overtakes.low,row.overtakes.high].filter(v=>v!==null&&v!==undefined).map(num).join(' or ')}.`:
      `No swept value matches or overtakes ${esc(row.runnerUp)}.`}`;
  const unused=row.unusedAxis?` Unused axis: ${esc(row.unusedHint??'all swept values produced identical results.')}`:'';
  return `${range}${unused} ${esc(row.statement??'Other swept quantities are held at their base values.')}`;
}

function formatAwardsSummary(awardMeans) {
  const entries = Object.entries(awardMeans ?? {}).filter(([, v]) => Number.isFinite(v) && v > 0);
  if (!entries.length) return '—';
  return entries.map(([k, v]) => `<code>${esc(k.replace(/^award\./, ''))}</code>: ${num(v)}`).join('<br>');
}

function formatRoutesSummary(routeMeans) {
  if (!routeMeans) return '—';
  const parts = [];
  for (const [status, cls] of [['ALLOWED', 'verdict-allowed'], ['UNRESOLVED', 'verdict-unresolved'], ['VIOLATION', 'verdict-violation']]) {
    for (const [rid, cnt] of Object.entries(routeMeans[status] ?? {})) {
      if (cnt > 0) parts.push(`<span class="${cls}">${esc(status)}</span> <code>${esc(rid.replace(/^route\./, ''))}</code> (${num(cnt)})`);
    }
  }
  if (Number(routeMeans.bankedFocalMean) > 0) parts.push(`banked: ${num(routeMeans.bankedFocalMean)}`);
  if (Number(routeMeans.humanShotsMean) > 0) parts.push(`human shots: ${num(routeMeans.humanScoredMean ?? 0)}/${num(routeMeans.humanShotsMean)}`);
  return parts.length ? parts.join('<br>') : '—';
}

function formatClimbsSummary(climbMeans) {
  const levels = Object.entries(climbMeans?.focalLevels ?? {}).filter(([, v]) => Number(v) > 0);
  if (!levels.length) return '—';
  return levels.map(([k, v]) => `<code>${esc(k)}</code>: ${pct(Number(v))}`).join('<br>');
}

function formatBonusPills(bonusRpRates) {
  const entries = Object.entries(bonusRpRates ?? {}).filter(([, v]) => Number(v) > 0);
  if (!entries.length) return '—';
  return `<div class="rp-pills">${entries.map(([k, v]) => `<span class="rp-pill">${esc(k.replace(/^award\./, ''))} ${pct(Number(v))}</span>`).join('')}</div>`;
}

export function resultsPage(results) {
  const ranking=results.ranking??[], contexts=results.contexts??[], flips=results.fragility?.flips??[];
  const hasRp=ranking.some(r=>Number.isFinite(r.meanRp));
  const leader=ranking[0], second=ranking[1];
  const decided={meanMargin:'by mean margin',worstMargin:`on worst margin: ${esc(second?.id)} has the same mean`,id:`only by ID order: ${esc(second?.id)} has the same mean and worst margin`}[results.leaderDecidedBy]??'';
  const s=r=>r.costSignals??{};
  const screens=results.officialLimits;
  const rows=ranking.map(r=>`<tr><td class="n">${r.rank}</td><th scope="row">${esc(r.id)}</th><td>${esc(r.concept??'—')}</td>
<td class="n">${num(r.meanMargin)}</td><td class="n">${num(r.worstMargin)}</td><td class="n">${num(r.maximumRegret)}</td>${hasRp?`<td class="n">${num(r.meanRp)}</td>`:''}
<td class="n">${num(s(r).massLbMax)}</td><td class="n">${num(s(r).inputPorts)}</td><td class="n">${num(s(r).outputPorts)}</td>
<td>${yes(s(r).ranged)}</td><td>${yes(s(r).turret)}</td><td>${yes(s(r).adjustableElevation)}</td><td>${yes(s(r).firesWhileMoving)}</td>
<td class="n">${pct(s(r).assumedShare)}</td><td class="n">${num(r.featureCount)}</td><td>${yes(r.pareto)}</td><td>${screens?.[r.id]?
  `<a href="#${esc(screenId(r.id))}">${esc(officialLabel(screens[r.id]))}</a>`:'—'}</td></tr>`).join('\n');
  const noiseFlips=results.fragility?.withinNoiseFlips??[];
  const banner=results.fragility?.fragile?`<section id="fragility" role="alert"><strong>Fragile: ${esc(leader?.id)} leads, but depends on these assumptions.</strong>
Each variant below changes one assumed quantity and puts another candidate first beyond paired seed noise.
<ul>${flips.map(f=>`<li><code>${esc(f.pointer)}</code> = ${num(f.value)} (${esc(f.variant.split('@')[0])}) puts <strong>${esc(f.newLeader)}</strong> first</li>`).join('')}</ul></section>`:
    (noiseFlips.length?`<p class="muted">Note: ${noiseFlips.length} variant flip${noiseFlips.length===1?' was':'s were'} within paired seed uncertainty and not counted as fragility.</p>`:'');
  const contextRows=contexts.map(c=>`<tr><th scope="row">${esc(c.id)}</th>${ranking.map(r=>`<td class="n">${num(r.margins?.[c.id])}</td>`).join('')}<td>${esc(c.basis??'')}</td></tr>`).join('\n');
  const figures=(results.competitiveRanges??[]).map(row=>`<figure><h3>${esc(row.role)} · <code>${esc(row.pointer)}</code></h3>
<p class="muted">${esc(row.label)} quantity · base ${num(row.base)}${row.betterDirection?' · '+esc(row.betterDirection)+' is better':''}</p>${curve(row)}<figcaption>${sweepCaption(row)}</figcaption></figure>`).join('\n');
  const invalid=(results.invalidVariants??[]).length?`<h2>Variants not played</h2><ul>${results.invalidVariants.map(v=>`<li><code>${esc(v.id)}</code>: ${esc(v.error)}</li>`).join('')}</ul>`:'';
  const open=results.native && results.status==='open';
  const heading=open?`<p role="alert"><strong>Native comparison still open.</strong> ${esc(results.reason)}</p>`:
    `<p>First by the ranking: <strong>${esc(leader?.id??'—')}</strong>${decided?' — decided '+decided:''}. The ranking is a recommendation; the student selects the concept and records why.</p>`;
  const unmodeled=(results.native?.openAxes??[]).length?`<h2>Assumptions still open</h2><ul>${results.native.openAxes
    .map(axis=>`<li>${esc(axis.baseRole)} · <code>${esc(axis.pointer)}</code></li>`).join('')}</ul>`:'';
  const openTests=results.native?.openRefereeTests??[];
  const incompleteNotes=results.native?.incompleteScoreNotes??[];
  const openRefereeSection=(openTests.length||incompleteNotes.length)?`<section id="open-referee-tests"><h2>Open referee &amp; non-match-point observations</h2>
<p class="muted">Paid match points are complete and decide the ranking above. The observations below were left undecided by the simulation or touch only non-match-point totals (such as ranking points).</p>
${incompleteNotes.length?`<ul>${incompleteNotes.map(note=>`<li>${esc(note)}</li>`).join('')}</ul>`:''}
${openTests.length?`<details><summary>${openTests.length} grouped undecided referee test${openTests.length===1?'':'s'}</summary>
<div class="scroll"><table><thead><tr><th>Rule / test</th><th>Fact</th><th>Missing observation</th><th>Trials</th><th>Ticks</th></tr></thead>
<tbody>${openTests.map(row=>`<tr><td><code>${esc(row.test)}</code></td><td>${esc(row.fact)}</td><td>${esc(row.missing)}</td><td class="n">${row.trials}</td><td class="n">${row.ticks}</td></tr>`).join('\n')}</tbody></table></div></details>`:''}</section>`:'';
  const rl=results.native?.rateLimitsInEffect;
  const rlCapped=results.native?.rateLimitedCandidates??[];
  const rateLimitLine=rl?`<p class="muted"><strong>Rate limits in effect:</strong> ${[
    rl.firePerS!=null?`fire ≤ ${num(rl.firePerS)}/s`:null,
    rl.intakePerS!=null?`intake ≤ ${num(rl.intakePerS)}/s`:null,
  ].filter(Boolean).join(', ')}${rl.basis?` (${esc(rl.basis)})`:''}${rlCapped.length?` · Capped candidates: ${rlCapped.map(c=>`<code>${esc(c)}</code>`).join(', ')}`:''}</p>`:'';
  const hasOpportunity = ranking.some(r => Number.isFinite(r.meanRp) || r.bonusRpRates || r.awardMeans || r.routeMeans || r.climbMeans);
  const opportunityRows = hasOpportunity
    ? ranking.map(r => `<tr><th scope="row">${esc(r.id)}</th><td class="n">${num(r.meanRp)}</td><td>${formatBonusPills(r.bonusRpRates)}</td><td>${formatAwardsSummary(r.awardMeans)}</td><td>${formatRoutesSummary(r.routeMeans)}</td><td>${formatClimbsSummary(r.climbMeans)}</td></tr>`).join('\n')
    : '';
  const oppCells = (results.comparison?.cells ?? []).filter(c => Number.isFinite(c.meanRp) || c.awardMeans || c.routeMeans || c.climbMeans);
  const oppCellRows = oppCells.length > 1
    ? oppCells.map(c => `<tr><td>${esc(c.context)}</td><th scope="row">${esc(c.role)}</th><td class="n">${num(c.meanRp)}</td><td>${formatBonusPills(c.bonusRpRates)}</td><td>${formatAwardsSummary(c.awardMeans)}</td><td>${formatRoutesSummary(c.routeMeans)}</td><td>${formatClimbsSummary(c.climbMeans)}</td></tr>`).join('\n')
    : '';
  const opportunitySection = hasOpportunity
    ? `<section id="scoring-opportunities"><h2>Scoring opportunities, Ranking Points &amp; routes</h2>
<div class="scroll"><table class="opp-table"><thead><tr><th>Candidate</th><th>Mean RP</th><th>Bonus RP attainment</th><th>Awards (mean)</th><th>Delivery routes &amp; banking</th><th>Climbs (period:level)</th></tr></thead>
<tbody>${opportunityRows}</tbody></table></div>
${oppCellRows ? `<details style="margin-top:.75rem"><summary>Per-context opportunity breakdown (${oppCells.length} cell${oppCells.length===1?'':'s'})</summary>
<div class="scroll"><table class="opp-table"><thead><tr><th>Context</th><th>Candidate</th><th>Mean RP</th><th>Bonus RP attainment</th><th>Awards (mean)</th><th>Delivery routes &amp; banking</th><th>Climbs</th></tr></thead>
<tbody>${oppCellRows}</tbody></table></div></details>` : ''}
</section>`
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Concept study results</title><style>${inlineThemeFonts()}${STYLE}</style></head>
<body><header class="site-header"><div class="site-bar"><span class="site-brand"><span class="site-mark" aria-hidden="true"><i></i><i></i><i></i></span>Agent FRC</span><span class="site-context">Conceptual design · Study results</span></div></header><main>
<h1>Concept study results</h1>
<p>Study <code>${esc(results.study?.file??'')}</code> · ${results.plannedMatches??'—'} matches · focal side ${esc(results.side??'')}</p>
${rateLimitLine}
${heading}
${banner}
<h2>Ranking</h2>
<div class="scroll"><table id="ranking"><thead><tr><th>Rank</th><th>Candidate</th><th>Concept</th><th>Mean margin</th><th>Worst margin</th><th>Max regret</th>${hasRp?'<th>Mean RP</th>':''}
<th>Mass max (lb)</th><th>Input ports</th><th>Output ports</th><th>Ranged</th><th>Turret</th><th>Adjustable elevation</th><th>Fires moving</th><th>Assumed</th><th>Features</th><th>Pareto</th><th>Limits</th></tr></thead>
<tbody>${rows}</tbody></table></div>
<p class="muted">Margins are alliance points minus opponent points in paid match points, averaged over the contexts. Regret is against the best base candidate in each context. Pareto: no other candidate has an equal or higher mean margin with an equal or lower maximum mass and feature count and is better in one of them.</p>
${opportunitySection}
${screens?nativeLimitDetails(screens):''}
${openRefereeSection}
<h2>Margin by context</h2>
<div class="scroll"><table id="contexts"><thead><tr><th>Context</th>${ranking.map(r=>`<th>${esc(r.id)}</th>`).join('')}<th>Basis</th></tr></thead>
<tbody>${contextRows}</tbody></table></div>
<h2>Swept assumptions</h2>
<p class="muted">Each curve changes one quantity of one candidate; every other quantity is held at base. The shaded band is the competitive range around the base value (vertical line), the dashed line the runner-up's mean margin and red dashed lines the break-even values.</p>
<div class="sweeps" id="sweeps">${figures}</div>
${invalid}
${unmodeled}
<h2>Scope</h2><p class="muted">${esc(results.scope??'')}</p>
</main></body></html>
`;
}

export async function writeResultsPage(results,file) {
  writeFileSync(file,resultsPage(results));
}
