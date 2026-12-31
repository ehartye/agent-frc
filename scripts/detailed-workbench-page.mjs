// Detailed Design Pit Control Deck Workbench UI enhancer.
// Wraps/augments a staged Detailed design review HTML (review.html) with:
//   - Top Phase Switcher & Pit Control Deck chrome
//   - Sticky 3-step checkpoint console (DD1, DD2, DD3) + "About this phase" drawers
//   - Silent live workbench actor bar (GET ./__detailed/state)
//   - DD1: preliminary-handoff@1 & Fusion Authority/Lineage provenance + Subsystem Work Plan summary
//   - DD2: Subsystem Status Matrix Card (click to isolate solids), 4 Reservation Margin Gauges
//          (Clearance mm, Inspection Mass w/ 50% reserve marker, CG delta, Loaded V_bus floor),
//          Bench-Test Tracker Drawer (before-build vs on-robot, Fail->Between->Pass scale),
//          and Open phase-return@1 action
//   - DD3: 5-Step Mechanical Readiness Checklist Card (strictly from authoritative readiness.json,
//          layout-verdict.json, and bench-tests.json), 3D Interference & Contact Pair Inspector
//          (5 filter chips; click ghosts others to 12% opacity, Solid A cyan #00b4d8, Solid B crimson #e63946),
//          and Effective Gate & detailed-handoff@1 panel.
//
// Never synthesizes a "pass" badge from UI state. Static GitHub Pages builds stay 100% read-only.
import {verdict as benchVerdict, effectiveProblems, summary as benchSummary} from './bench-tests.mjs';
import {
  BRAND_MARK,
  PIT_ABOUT_PHASE_CSS,
  PIT_BASE_CSS,
  PIT_CONSOLE_CSS,
  PIT_PHASE_SWITCHER_CSS,
  PIT_PILLS_CSS,
  esc,
  renderCheckpointConsoleScript,
  renderPhaseGuideDrawer,
  renderPhaseSwitcherHtml,
  renderPhaseSwitcherScript,
  renderPill,
} from './ui/pit-deck-kit.mjs';
import {WORKBENCH_CORE_STYLE, renderWorkbenchCoreClientScript} from './ui/workbench-core.mjs';

export const DETAILED_WORKBENCH_MARKER = '<!--agent-frc:detailed-workbench-->';

const PHASE_GUIDE_COPY = {
  dd1: {
    tag: 'DD1 GUIDE',
    title: 'About DD1 · Fusion Anchor & Work Plan',
    subtitle: 'Lock the preliminary handoff, Fusion lineage, subsystem work ledger, and bench-test register',
    objectives: [
      'Confirm the <code>preliminary-handoff@1</code> contract and Fusion authority/lineage export before detailing.',
      'Assign each subsystem an owner, risk rank, and blockout solids to replace.',
      'Verify every handed-over risk is seeded in <code>bench-tests.json</code>.',
    ],
    considerations: [
      'Do not detail parts against an unverified or unregistered Fusion export.',
      'Keep COTS hardware tracked separately (<code>verified</code>, <code>stand-in</code>, or <code>pending</code>).',
    ],
    explore: [
      'Review which subsystems carry the highest risk rank and tackle them first.',
      'Confirm whether the design is promoted from an effective preliminary release or seeded standalone.',
    ],
  },
  dd2: {
    tag: 'DD2 GUIDE',
    title: 'About DD2 · Subsystems, Reservations & Bench Closure',
    subtitle: 'Replace blockout solids, guard reservation margins, and close before-build bench tests',
    objectives: [
      'Track blockout-to-detailed solid replacement across every subsystem in the matrix.',
      'Hold clearance, inspection mass (with 50% reserve), CG shift, and loaded <code>V_bus</code> floor margins.',
      'Pass all <code>before-build</code> bench tests and assign owner + plan for every <code>on-robot</code> test.',
    ],
    considerations: [
      'If one subsystem violates a reservation or fails a bench test, open a <code>phase-return@1</code> so unrelated subsystems stay unblocked.',
      'DD2 approval requires every non-returned subsystem to be <code>checked</code> or <code>ready</code> and zero bench-test problems.',
    ],
    explore: [
      'Click any subsystem row in the matrix to isolate its solids in the 3D assembly viewer.',
      'Compare measured bench values against the Fail → Between → Pass scale.',
    ],
  },
  dd3: {
    tag: 'DD3 GUIDE',
    title: 'About DD3 · 5-Step Mechanical Readiness & Effective Gate',
    subtitle: 'Verify authoritative readiness, inspect interference pairs in 3D, and approve the effective baseline',
    objectives: [
      'Confirm all 5 mechanical readiness steps strictly from authoritative <code>readiness.json</code>, <code>layout-verdict.json</code>, and <code>bench-tests.json</code>.',
      'Inspect every flagged interference, boolean, fit, floating, or reservation-breach pair in 3D.',
      'Record human student/mentor approval and optionally emit <code>detailed-handoff@1</code> for robot code.',
    ],
    considerations: [
      '<code>agent-exploratory</code> is hard-refused at DD3; only named students or mentors may approve.',
      'No UI toggle can synthesize a passing readiness verdict — only authoritative check files decide.',
    ],
    explore: [
      'Filter contact pairs by category and click a pair to ghost unrelated solids to 12% opacity.',
      'Verify the STEP and archive SHA-256 hashes match the registered Fusion authority.',
    ],
  },
};

const DETAILED_WORKBENCH_CSS = `
${PIT_BASE_CSS}
${PIT_PILLS_CSS}
${PIT_PHASE_SWITCHER_CSS}
${PIT_CONSOLE_CSS}
${PIT_ABOUT_PHASE_CSS}
${WORKBENCH_CORE_STYLE}
.dd-deck-wrap{max-width:1920px;margin:0 auto;padding:0 2vw}
.dd-deck-wrap .cp-stepper{grid-template-columns:repeat(3,minmax(180px,1fr))}
.dd-deck-wrap .cp-console-sticky{margin:0 -2vw 1rem}
.dd-card{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:14px 16px;margin:0 0 14px;box-shadow:0 2px 8px rgba(15,36,71,.04)}
.dd-card-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 14px;margin:0 0 10px;padding-bottom:8px;border-bottom:1px solid #d9e4ec}
.dd-card-head h2,.dd-card-head h3{margin:0;font-family:var(--display);color:var(--navy);font-size:1.35rem}
.dd-grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:14px}
.dd-grid-4{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:12px}
.dd-kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px 14px;margin:0}
.dd-kv dt{font:700 .68rem var(--mono);text-transform:uppercase;letter-spacing:.07em;color:var(--muted)}
.dd-kv dd{margin:2px 0 0;font:600 .88rem var(--body);color:var(--ink);overflow-wrap:anywhere}
.dd-mono{font-family:var(--mono);font-size:.82rem}
.dd-matrix-table{width:100%;border-collapse:collapse;font-size:.86rem}
.dd-matrix-table th{font:700 .7rem var(--mono);text-transform:uppercase;letter-spacing:.05em;color:var(--muted);text-align:left;padding:7px 8px;border-bottom:2px solid var(--line);background:#eef4f9}
.dd-matrix-table td{padding:8px;border-bottom:1px solid #dce6ee;vertical-align:middle}
.dd-matrix-row{cursor:pointer;transition:background .12s ease}
.dd-matrix-row:hover{background:#eef5fc}
.dd-matrix-row.is-isolated{background:#fff4ea;outline:2px solid var(--accent);outline-offset:-2px}
.dd-bar-track{position:relative;height:10px;border-radius:999px;background:#dce6ee;overflow:hidden;min-width:86px}
.dd-bar-fill{height:100%;background:var(--blue);border-radius:999px;transition:width .2s ease}
.dd-bar-fill--good{background:var(--good)}
.dd-bar-fill--warn{background:var(--accent)}
.dd-bar-fill--fail{background:#c2452d}
.dd-gauge{border:1px solid var(--line);border-top:3px solid var(--navy);border-radius:5px;padding:10px 12px;background:#fafcfe;display:grid;gap:6px}
.dd-gauge[data-tone="pass"]{border-top-color:var(--good)}
.dd-gauge[data-tone="warn"]{border-top-color:var(--accent)}
.dd-gauge[data-tone="fail"]{border-top-color:#c2452d}
.dd-gauge-label{font:700 .7rem var(--mono);text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
.dd-gauge-val{font:700 1.35rem/1.1 var(--display);color:var(--navy);font-variant-numeric:tabular-nums}
.dd-gauge-track{position:relative;height:10px;border-radius:999px;background:#dce6ee;overflow:visible}
.dd-gauge-fill{height:100%;border-radius:999px;background:var(--blue)}
.dd-gauge-marker{position:absolute;top:-3px;bottom:-3px;width:2px;background:var(--navy);z-index:2}
.dd-gauge-marker::after{content:attr(data-marker);position:absolute;top:-15px;left:50%;transform:translateX(-50%);font:700 .6rem var(--mono);color:var(--navy);white-space:nowrap}
.dd-scale{display:grid;grid-template-columns:1fr 1fr 1fr;gap:2px;border-radius:4px;overflow:hidden;font:700 .68rem var(--mono);text-align:center;margin-top:4px}
.dd-scale-seg{padding:3px 6px;background:#edf2f5;color:var(--muted)}
.dd-scale-seg[data-active="fail"]{background:#fbe1dc;color:#932917}
.dd-scale-seg[data-active="between"]{background:#fae3ce;color:#8a4018}
.dd-scale-seg[data-active="pass"]{background:var(--good-bg);color:var(--good)}
.dd-steps-list{display:grid;gap:8px;margin:0;padding:0;list-style:none}
.dd-step-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 14px;padding:9px 12px;border:1px solid #d5e1ea;border-left:4px solid var(--line);border-radius:4px;background:#fafcfe}
.dd-step-row[data-state="pass"]{border-left-color:var(--good);background:#f4fbf7}
.dd-step-row[data-state="fail"]{border-left-color:#c2452d;background:#fff5f4}
.dd-step-row[data-state="open"]{border-left-color:var(--accent);background:#fff9f3}
.dd-chip-bar{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 10px}
.dd-filter-chip{padding:4px 10px;border-radius:999px;border:1px solid var(--line);background:#ffffff;color:var(--navy);font:600 .76rem var(--mono);cursor:pointer}
.dd-filter-chip.is-active,.dd-filter-chip[aria-pressed="true"]{background:var(--navy);color:#ffffff;border-color:var(--navy)}
.dd-pair-list{display:grid;gap:6px;max-height:280px;overflow:auto}
.dd-pair-btn{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;width:100%;text-align:left;padding:8px 11px;border:1px solid #d0dde7;border-radius:4px;background:#ffffff;cursor:pointer}
.dd-pair-btn:hover{background:#eef5fc;border-color:var(--blue)}
.dd-pair-btn.is-active{border-color:var(--navy);background:#eef5fc;box-shadow:inset 4px 0 0 #00b4d8,inset -4px 0 0 #e63946}
.dd-solid-a{display:inline-block;padding:1px 6px;border-radius:3px;background:rgba(0,180,216,.16);color:#005f73;border:1px solid #00b4d8;font:700 .74rem var(--mono)}
.dd-solid-b{display:inline-block;padding:1px 6px;border-radius:3px;background:rgba(230,57,70,.16);color:#9b1b26;border:1px solid #e63946;font:700 .74rem var(--mono)}
.dd-pair-banner{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-radius:4px;background:#0f2447;color:#ffffff;font:600 .8rem var(--mono);margin-bottom:8px}
`;

const PAIR_CATEGORIES = [
  {id: 'failing-overlap', label: 'Failing Overlap'},
  {id: 'unresolved-boolean', label: 'Unresolved Boolean'},
  {id: 'declared-fit', label: 'Declared Fit'},
  {id: 'floating', label: 'Floating'},
  {id: 'reservation-breach', label: 'Reservation Breach'},
];

function shortSha(s) {
  return typeof s === 'string' && s.length > 12 ? s.slice(0, 12) : (s || '—');
}

function cpStatusLabel(cp) {
  if (!cp || !cp.status || cp.status === 'upcoming') return {status: 'upcoming', label: 'Not recorded', tone: 'upcoming'};
  if (cp.status === 'approved') return {status: 'approved', label: `Approved (${cp.actor?.who || cp.actor?.kind || 'team'})`, tone: 'approved'};
  return {status: 'exploratory', label: 'Exploratory', tone: 'exploratory'};
}

function extractGauges({verdict, handoff}) {
  // 1. Clearance margin (mm)
  let minClearanceMm = null;
  let clearanceAllowanceMm = null;
  if (verdict && verdict.motions && typeof verdict.motions === 'object') {
    for (const m of Object.values(verdict.motions)) {
      if (typeof m?.minGapMm === 'number') {
        minClearanceMm = minClearanceMm === null ? m.minGapMm : Math.min(minClearanceMm, m.minGapMm);
      }
      if (typeof m?.allowanceMm === 'number') {
        clearanceAllowanceMm = clearanceAllowanceMm === null ? m.allowanceMm : Math.max(clearanceAllowanceMm, m.allowanceMm);
      }
    }
  }
  const clearanceTone = minClearanceMm === null
    ? 'upcoming'
    : (clearanceAllowanceMm !== null && minClearanceMm < clearanceAllowanceMm ? 'fail' : 'pass');

  // 2. Inspection mass (kg) with 50% reserve marker
  let massKg = null;
  let massLimitKg = null;
  if (Array.isArray(verdict?.weight?.rangeKg) && verdict.weight.rangeKg.length >= 2) {
    massKg = verdict.weight.rangeKg[1];
  } else if (Array.isArray(handoff?.budgets?.massRangeKg) && handoff.budgets.massRangeKg.length >= 2) {
    massKg = handoff.budgets.massRangeKg[1];
  }
  const limits = Array.isArray(verdict?.weight?.limits) ? verdict.weight.limits : (Array.isArray(handoff?.budgets?.massLimits) ? handoff.budgets.massLimits : []);
  const activeMassLimit = limits.find(l => typeof l?.limitKg === 'number' || typeof l?.maxKg === 'number');
  if (activeMassLimit) massLimitKg = activeMassLimit.limitKg ?? activeMassLimit.maxKg ?? null;
  const massPct = massKg !== null && massLimitKg ? Math.min(100, Math.round((massKg / massLimitKg) * 100)) : 0;
  const massTone = massKg === null ? 'upcoming' : (massLimitKg && massKg > massLimitKg ? 'fail' : massPct > 85 ? 'warn' : 'pass');

  // 3. CG delta (mm)
  const cgDeltaMm = typeof verdict?.weight?.cgDeltaMm === 'number'
    ? verdict.weight.cgDeltaMm
    : typeof verdict?.cg?.deltaMm === 'number'
      ? verdict.cg.deltaMm
      : null;
  const cgTone = cgDeltaMm === null ? 'upcoming' : (cgDeltaMm > 25 ? 'warn' : 'pass');

  // 4. Loaded V_bus floor (V)
  let minBusV = null;
  const limitBusV = typeof handoff?.budgets?.minBusV === 'number' ? handoff.budgets.minBusV : 9;
  if (verdict?.electrical?.motions && typeof verdict.electrical.motions === 'object') {
    for (const r of Object.values(verdict.electrical.motions)) {
      const v = r?.minBusV ?? r?.busV;
      if (typeof v === 'number') minBusV = minBusV === null ? v : Math.min(minBusV, v);
    }
  }
  const busTone = minBusV === null ? 'upcoming' : (minBusV < limitBusV ? 'fail' : minBusV < limitBusV + 0.5 ? 'warn' : 'pass');

  return {
    clearance: {value: minClearanceMm, allowance: clearanceAllowanceMm, tone: clearanceTone},
    mass: {value: massKg, limit: massLimitKg, pct: massPct, tone: massTone},
    cg: {value: cgDeltaMm, tone: cgTone},
    bus: {value: minBusV, limit: limitBusV, tone: busTone},
  };
}

function collectContactPairs({verdict, readiness}) {
  const pairs = [];
  if (verdict && verdict.motions && typeof verdict.motions === 'object') {
    for (const [motionId, m] of Object.entries(verdict.motions)) {
      for (const f of (Array.isArray(m?.findings) ? m.findings : [])) {
        const solidA = f?.a ?? f?.solidA ?? f?.solids?.[0] ?? 'solid-a';
        const solidB = f?.b ?? f?.solidB ?? f?.solids?.[1] ?? 'solid-b';
        const rawKind = String(f?.kind ?? f?.status ?? '').toLowerCase();
        let category = 'failing-overlap';
        if (rawKind.includes('boolean') || rawKind.includes('unresolved')) category = 'unresolved-boolean';
        else if (rawKind.includes('fit') || rawKind.includes('declared')) category = 'declared-fit';
        else if (rawKind.includes('reserv') || rawKind.includes('envelope')) category = 'reservation-breach';
        pairs.push({
          id: `${motionId}:${solidA}:${solidB}`,
          category,
          motion: motionId,
          solidA,
          solidB,
          detail: f?.reason ?? (typeof f?.gapMm === 'number' ? `gap ${f.gapMm.toFixed(2)} mm` : rawKind || 'contact'),
        });
      }
    }
  }
  for (const fl of (Array.isArray(verdict?.attachment?.floating) ? verdict.attachment.floating : [])) {
    const solidA = typeof fl === 'string' ? fl : (fl?.solid ?? fl?.name ?? 'floating-solid');
    pairs.push({
      id: `floating:${solidA}`,
      category: 'floating',
      motion: 'attachment',
      solidA,
      solidB: 'chassis',
      detail: 'Unattached / floating solid in layout verdict',
    });
  }
  for (const f of (Array.isArray(readiness?.findings) ? readiness.findings : [])) {
    if (!f || f.status === 'pass') continue;
    const dom = String(f.domain ?? '').toLowerCase();
    let category = 'reservation-breach';
    if (dom.includes('interfer') || dom.includes('overlap')) category = 'failing-overlap';
    else if (dom.includes('boolean')) category = 'unresolved-boolean';
    else if (dom.includes('fit')) category = 'declared-fit';
    else if (dom.includes('attach') || dom.includes('float')) category = 'floating';
    pairs.push({
      id: `readiness:${f.domain ?? 'finding'}:${f.subject ?? pairs.length}`,
      category,
      motion: f.domain ?? 'readiness',
      solidA: f.subject ?? 'assembly',
      solidB: f.against ?? 'envelope',
      detail: f.reason ?? f.status ?? 'open finding',
    });
  }
  return pairs;
}

function buildFiveStepReadiness({designRecord, verdict, readiness, benchTests}) {
  const hasReadiness = Boolean(readiness && readiness.schema === 'agent-frc/mechanical-readiness-result@1');
  const stepMatch = hasReadiness && designRecord?.fusion?.stepSha256
    ? readiness.stepSha256 === designRecord.fusion.stepSha256
    : false;
  const step1State = !hasReadiness ? 'open' : (stepMatch ? 'pass' : 'fail');
  const step1Detail = !hasReadiness
    ? 'Authoritative readiness.json not yet recorded.'
    : stepMatch
      ? `STEP ${shortSha(readiness.stepSha256)} matches registered Fusion export.`
      : 'STEP SHA-256 mismatch between readiness.json and design.json.';

  const verdictPass = verdict?.status === 'layout-checked' && !(verdict?.attachment?.floating?.length);
  const step2State = !verdict ? 'open' : (verdictPass ? 'pass' : 'fail');
  const step2Detail = !verdict
    ? 'No layout-verdict.json found.'
    : verdictPass
      ? `Layout verdict "${verdict.status}", 0 floating solids.`
      : `Layout verdict "${verdict.status}" (${(verdict.attachment?.floating ?? []).length} floating solids).`;

  const findings = Array.isArray(readiness?.findings) ? readiness.findings : [];
  const shopOpen = findings.filter(f => f?.status !== 'pass' && /shop|service|fasten|tool|fabricat/i.test(String(f?.domain ?? '')));
  const step3State = !hasReadiness ? 'open' : (shopOpen.length === 0 ? 'pass' : 'fail');
  const step3Detail = !hasReadiness
    ? 'Awaiting authoritative mechanical readiness review.'
    : shopOpen.length === 0
      ? 'Zero open shop or serviceability findings.'
      : `${shopOpen.length} open shop/service finding(s).`;

  const loadOpen = findings.filter(f => f?.status !== 'pass' && /load|duty|harden|struct|motor|electr/i.test(String(f?.domain ?? '')));
  const step4State = !hasReadiness ? 'open' : (loadOpen.length === 0 ? 'pass' : 'fail');
  const step4Detail = !hasReadiness
    ? 'Awaiting authoritative mechanical readiness review.'
    : loadOpen.length === 0
      ? 'Zero open loads or hardening findings.'
      : `${loadOpen.length} open loads/hardening finding(s).`;

  const benchProbs = benchTests ? effectiveProblems(benchTests, null) : [];
  const eligPass = hasReadiness && readiness.showcaseEligibility === 'pass';
  const step5State = !hasReadiness ? 'open' : (eligPass && benchProbs.length === 0 ? 'pass' : 'fail');
  const step5Detail = !hasReadiness
    ? 'Awaiting authoritative readiness.json (showcaseEligibility) and bench gate.'
    : `showcaseEligibility="${readiness.showcaseEligibility}", bench problems=${benchProbs.length}.`;

  return [
    {num: '1', title: '1. Identity', state: step1State, detail: step1Detail},
    {num: '2', title: '2. Interference & Attachment', state: step2State, detail: step2Detail},
    {num: '3', title: '3. Shop & Service', state: step3State, detail: step3Detail},
    {num: '4', title: '4. Loads & Hardening', state: step4State, detail: step4Detail},
    {num: '5', title: '5. Verdict & Bench Gate', state: step5State, detail: step5Detail},
  ];
}

function renderBenchRow(t) {
  const v = benchVerdict(t);
  const unit = t.unit ? ` ${t.unit}` : '';
  const measured = t.result?.value !== undefined ? `${t.result.value}${unit}` : (t.result?.passed === true ? 'passed' : t.result?.passed === false ? 'failed' : 'unrecorded');
  const tagLabel = t.tag || 'untagged';
  const pillTone = v === 'pass' ? 'approved' : v === 'fail' ? 'stale' : v === 'between' ? 'exploratory' : 'upcoming';
  return `<div class="dd-step-row" data-bench-id="${esc(t.id)}" data-bench-tag="${esc(tagLabel)}" data-state="${v === 'pass' ? 'pass' : v === 'fail' ? 'fail' : 'open'}">
    <div style="flex:1 1 240px">
      <strong>${esc(t.id)}</strong> · ${esc(t.measure)}
      <div class="muted dd-mono">pass ${esc(t.pass)}${esc(unit)} · fail ${esc(t.fail)}${esc(unit)} · recorded: <strong>${esc(measured)}</strong>${t.owner ? ` · owner: ${esc(t.owner)}` : ''}${t.plan ? ` · plan: ${esc(t.plan)}` : ''}</div>
      <div class="dd-scale" aria-label="Fail to Pass scale">
        <span class="dd-scale-seg" data-active="${v === 'fail' ? 'fail' : ''}">Fail (${esc(t.fail)})</span>
        <span class="dd-scale-seg" data-active="${v === 'between' ? 'between' : ''}">Between</span>
        <span class="dd-scale-seg" data-active="${v === 'pass' ? 'pass' : ''}">Pass (${esc(t.pass)})</span>
      </div>
    </div>
    <div>${renderPill(tagLabel, t.tag === 'before-build' ? 'next' : t.tag === 'on-robot' ? 'tweak' : 'upcoming')} ${renderPill(v, pillTone)}</div>
  </div>`;
}

export function renderDetailedWorkbenchFragment({
  designId = '1.0',
  designRecord = null,
  checkpoints = null,
  ledger = null,
  handoff = null,
  detailedHandoff = null,
  benchTests = null,
  verdict = null,
  readiness = null,
  openReturns = [],
  phases = [],
} = {}) {
  const cpIdx = checkpoints?.checkpoints ?? checkpoints?.index?.checkpoints ?? {};
  const dd1Meta = cpStatusLabel(cpIdx.dd1 ?? checkpoints?.dd1);
  const dd2Meta = cpStatusLabel(cpIdx.dd2 ?? checkpoints?.dd2);
  const dd3Meta = cpStatusLabel(cpIdx.dd3 ?? checkpoints?.dd3);

  const subsystems = Array.isArray(ledger?.subsystems) ? [...ledger.subsystems].sort((a, b) => a.riskRank - b.riskRank) : [];
  const workItems = Array.isArray(ledger?.workItems) ? ledger.workItems : [];
  const gauges = extractGauges({verdict, handoff});
  const steps = buildFiveStepReadiness({designRecord, verdict, readiness, benchTests});
  const pairs = collectContactPairs({verdict, readiness});

  const allBench = Array.isArray(benchTests?.tests) ? benchTests.tests : [];
  const beforeBuildTests = allBench.filter(t => t.tag === 'before-build');
  const onRobotTests = allBench.filter(t => t.tag === 'on-robot');
  const untaggedTests = allBench.filter(t => t.tag !== 'before-build' && t.tag !== 'on-robot');
  const benchSum = benchTests ? benchSummary(benchTests) : null;

  const phaseSwitcher = renderPhaseSwitcherHtml({
    activePhase: 'detailed-design',
    phases,
    basePath: '../../../',
  });

  const dd1Html = `
    <section class="cp-panel" id="dd1" data-cp-panel="dd1">
      ${renderPhaseGuideDrawer('dd1', PHASE_GUIDE_COPY)}
      <div class="dd-grid-2">
        <article class="dd-card" id="dd1-provenance" data-cp-subnav="Provenance">
          <div class="dd-card-head">
            <h2>Preliminary Handoff &amp; Fusion Authority</h2>
            ${renderPill(handoff?.origin?.mode || (designRecord?.preliminary?.mode === 'standalone' ? 'standalone' : 'promoted'), handoff?.origin?.mode === 'standalone' ? 'standalone' : 'synced')}
          </div>
          <dl class="dd-kv">
            <div><dt>Design ID</dt><dd class="dd-mono">${esc(designId)}</dd></div>
            <div><dt>Handoff ID</dt><dd class="dd-mono">${esc(handoff?.handoffId || '—')}</dd></div>
            <div><dt>Preliminary Basis</dt><dd>${esc(handoff?.origin?.preliminaryRelease || designRecord?.preliminary?.release || designRecord?.preliminary?.mode || '—')}</dd></div>
            <div><dt>Architecture</dt><dd>${esc(handoff?.origin?.architectureName || '—')}</dd></div>
            <div><dt>Fusion Archive SHA-256</dt><dd class="dd-mono">${esc(shortSha(designRecord?.fusion?.archiveSha256))}</dd></div>
            <div><dt>Fusion STEP SHA-256</dt><dd class="dd-mono">${esc(shortSha(designRecord?.fusion?.stepSha256))}</dd></div>
            <div><dt>Configuration</dt><dd>${esc(designRecord?.fusion?.configuration || '—')}</dd></div>
            <div><dt>Fusion Revision</dt><dd class="dd-mono">${esc(designRecord?.fusion?.revision || '—')}</dd></div>
          </dl>
        </article>
        <article class="dd-card" id="dd1-workplan" data-cp-subnav="Work Plan">
          <div class="dd-card-head">
            <h2>Subsystem Work Plan &amp; DD1 Anchor</h2>
            ${renderPill(dd1Meta.label, dd1Meta.tone)}
          </div>
          <dl class="dd-kv">
            <div><dt>Subsystems Tracked</dt><dd>${subsystems.length}</dd></div>
            <div><dt>Open Work Items</dt><dd>${workItems.filter(w => w.status === 'open').length} / ${workItems.length}</dd></div>
            <div><dt>Seeded Bench Tests</dt><dd>${allBench.length}</dd></div>
            <div><dt>DD1 Rationale</dt><dd>${esc(cpIdx.dd1?.rationale || checkpoints?.dd1?.rationale || 'Pending DD1 anchor lock.')}</dd></div>
          </dl>
          <div class="cp-wb-panel cp-wb-only" id="dd1-wb-controls" hidden></div>
        </article>
      </div>
    </section>`;

  const matrixRowsHtml = subsystems.length
    ? subsystems.map(s => {
        const total = Array.isArray(s.blockoutSolids) ? s.blockoutSolids.length : 0;
        const rep = Array.isArray(s.replacedSolids) ? s.replacedSolids.length : 0;
        const pct = total > 0 ? Math.min(100, Math.round((rep / total) * 100)) : 0;
        const solidsJson = esc(JSON.stringify([...new Set([...(s.blockoutSolids || []), ...(s.replacedSolids || [])])]));
        const statusTone = s.status === 'ready' || s.status === 'checked' ? 'approved' : s.status === 'returned' ? 'stale' : s.status === 'detailing' ? 'exploratory' : 'upcoming';
        const cotsTone = s.cotsStatus === 'verified' ? 'approved' : s.cotsStatus === 'stand-in' ? 'exploratory' : 'upcoming';
        const clearancePill = s.lastVerdictSummary
          ? renderPill(s.lastVerdictSummary, /pass/i.test(s.lastVerdictSummary) && verdict?.status === 'layout-checked' ? 'approved' : 'upcoming')
          : renderPill('Unchecked', 'upcoming');
        const returnsHtml = (s.openReturnIds || []).length
          ? s.openReturnIds.map(r => renderPill(r, 'return-open')).join(' ')
          : '<span class="muted">—</span>';
        return `<tr class="dd-matrix-row" data-subsystem-id="${esc(s.id)}" data-solids="${solidsJson}" tabindex="0" title="Click to isolate solids in 3D viewer">
          <td class="dd-mono">#${esc(s.riskRank)}</td>
          <td><strong>${esc(s.name)}</strong><div class="muted dd-mono">${esc(s.id)}</div></td>
          <td>
            <div class="dd-bar-track" aria-label="${pct}% blockout replaced"><div class="dd-bar-fill${pct === 100 ? ' dd-bar-fill--good' : ''}" style="width:${pct}%"></div></div>
            <span class="muted dd-mono">${pct}% (${rep}/${total})</span>
          </td>
          <td>${renderPill(s.cotsStatus, cotsTone)}</td>
          <td>${clearancePill}</td>
          <td class="dd-mono">${esc(s.massDeltaKg !== undefined && s.massDeltaKg !== null ? `${s.massDeltaKg} kg` : '—')}</td>
          <td>${esc(s.owner || 'Unassigned')}</td>
          <td>${renderPill(s.status, statusTone)}</td>
          <td>${returnsHtml}</td>
        </tr>`;
      }).join('')
    : `<tr><td colspan="9" class="muted">No subsystem-ledger.json seeded yet. Run <code>detailed-checkpoints.mjs seed-ledger</code>.</td></tr>`;

  const dd2Html = `
    <section class="cp-panel" id="dd2" data-cp-panel="dd2" hidden>
      ${renderPhaseGuideDrawer('dd2', PHASE_GUIDE_COPY)}
      <article class="dd-card" id="dd-subsystem-matrix" data-cp-subnav="Subsystem Matrix">
        <div class="dd-card-head">
          <h2>Subsystem Status Matrix</h2>
          <div>
            ${renderPill(dd2Meta.label, dd2Meta.tone)}
            <button type="button" class="cp-wb-btn cp-wb-btn--secondary cp-wb-btn--small" id="dd-clear-isolate" hidden>Show All Solids</button>
          </div>
        </div>
        <p class="muted" style="margin:0 0 8px">Click a subsystem row to isolate its solids in the 3D assembly viewer below.</p>
        <div style="overflow-x:auto">
          <table class="dd-matrix-table">
            <thead>
              <tr><th>Risk</th><th>Subsystem</th><th>Blockout Replaced</th><th>COTS</th><th>Clearance / Attach</th><th>Mass Δ</th><th>Owner</th><th>Status</th><th>Returns</th></tr>
            </thead>
            <tbody id="dd-matrix-body">${matrixRowsHtml}</tbody>
          </table>
        </div>
        <div class="cp-wb-panel cp-wb-only" id="dd2-wb-controls" hidden></div>
      </article>

      <article class="dd-card" id="dd-reservation-gauges" data-cp-subnav="Reservation Gauges">
        <div class="dd-card-head">
          <h2>4 Reservation Margin Gauges</h2>
          <span class="muted dd-mono">Authoritative verdict &amp; handoff limits</span>
        </div>
        <div class="dd-grid-4">
          <div class="dd-gauge" data-gauge="clearance" data-tone="${esc(gauges.clearance.tone)}">
            <span class="dd-gauge-label">1 · Clearance Margin</span>
            <span class="dd-gauge-val">${gauges.clearance.value !== null ? `${gauges.clearance.value.toFixed(2)} mm` : 'Not measured'}</span>
            <div class="dd-gauge-track"><div class="dd-gauge-fill" style="width:${gauges.clearance.value !== null ? Math.min(100, Math.max(8, Math.round(gauges.clearance.value * 10))) : 0}%"></div></div>
            <span class="muted dd-mono">Allowance: ${gauges.clearance.allowance !== null ? `${gauges.clearance.allowance} mm` : '—'}</span>
          </div>
          <div class="dd-gauge" data-gauge="inspection-mass" data-tone="${esc(gauges.mass.tone)}">
            <span class="dd-gauge-label">2 · Inspection Mass</span>
            <span class="dd-gauge-val">${gauges.mass.value !== null ? `${gauges.mass.value.toFixed(2)} kg` : 'Not measured'}</span>
            <div class="dd-gauge-track">
              <div class="dd-gauge-fill" style="width:${gauges.mass.pct}%"></div>
              <span class="dd-gauge-marker" style="left:50%" data-marker="50% reserve" title="50% reserve marker"></span>
            </div>
            <span class="muted dd-mono">Limit: ${gauges.mass.limit !== null ? `${gauges.mass.limit} kg` : '—'} · 50% reserve marker</span>
          </div>
          <div class="dd-gauge" data-gauge="cg-delta" data-tone="${esc(gauges.cg.tone)}">
            <span class="dd-gauge-label">3 · CG Δ Shift</span>
            <span class="dd-gauge-val">${gauges.cg.value !== null ? `${gauges.cg.value.toFixed(1)} mm` : 'Not measured'}</span>
            <div class="dd-gauge-track"><div class="dd-gauge-fill" style="width:${gauges.cg.value !== null ? Math.min(100, Math.round(gauges.cg.value * 2)) : 0}%"></div></div>
            <span class="muted dd-mono">Against preliminary datum</span>
          </div>
          <div class="dd-gauge" data-gauge="loaded-vbus" data-tone="${esc(gauges.bus.tone)}">
            <span class="dd-gauge-label">4 · Loaded V_bus Floor</span>
            <span class="dd-gauge-val">${gauges.bus.value !== null ? `${gauges.bus.value.toFixed(2)} V` : 'Not measured'}</span>
            <div class="dd-gauge-track"><div class="dd-gauge-fill" style="width:${gauges.bus.value !== null ? Math.min(100, Math.round((gauges.bus.value / 12.6) * 100)) : 0}%"></div></div>
            <span class="muted dd-mono">Floor limit: ${gauges.bus.limit} V</span>
          </div>
        </div>
      </article>

      <div class="dd-grid-2">
        <article class="dd-card" id="dd-bench-drawer" data-cp-subnav="Bench Tracker">
          <div class="dd-card-head">
            <h2>Bench-Test Tracker</h2>
            <span class="muted dd-mono">${benchSum ? `${benchSum.beforeBuildPassed}/${benchSum.beforeBuild} before-build · ${benchSum.onRobotPlanned}/${benchSum.onRobot} on-robot` : 'No bench-tests.json'}</span>
          </div>
          <details class="cp-wb-drawer" open>
            <summary>Before-Build Gate Tests (${beforeBuildTests.length})</summary>
            <div class="cp-wb-drawer-body">
              ${beforeBuildTests.length ? beforeBuildTests.map(renderBenchRow).join('') : '<p class="muted">No before-build bench tests.</p>'}
            </div>
          </details>
          <details class="cp-wb-drawer" ${onRobotTests.length ? 'open' : ''}>
            <summary>On-Robot Tests (${onRobotTests.length})</summary>
            <div class="cp-wb-drawer-body">
              ${onRobotTests.length ? onRobotTests.map(renderBenchRow).join('') : '<p class="muted">No on-robot bench tests.</p>'}
            </div>
          </details>
          ${untaggedTests.length ? `<details class="cp-wb-drawer" open><summary>Untagged Tests (${untaggedTests.length})</summary><div class="cp-wb-drawer-body">${untaggedTests.map(renderBenchRow).join('')}</div></details>` : ''}
          <div class="cp-wb-panel cp-wb-only" id="dd-bench-wb-controls" hidden></div>
        </article>

        <article class="dd-card" id="dd-return-action" data-cp-subnav="Phase Returns">
          <div class="dd-card-head">
            <h2>Phase Returns (<code>phase-return@1</code>)</h2>
            ${renderPill(openReturns.length ? `${openReturns.length} open` : 'None open', openReturns.length ? 'return-open' : 'synced')}
          </div>
          ${openReturns.length
            ? `<ul class="dd-steps-list">${openReturns.map(r => `<li class="dd-step-row" data-state="fail"><div><strong>${esc(r.returnId)}</strong> (${esc(r.fromPhase)} → ${esc(r.toPhase)})<div class="muted">${esc(r.reason)}</div></div>${renderPill('open', 'return-open')}</li>`).join('')}</ul>`
            : '<p class="muted">No open phase returns. If a subsystem breaks a preliminary reservation, open a return to keep unrelated subsystems unblocked.</p>'}
          <div class="cp-wb-panel cp-wb-only" id="dd-return-wb-controls" hidden></div>
        </article>
      </div>
    </section>`;

  const dd3Html = `
    <section class="cp-panel" id="dd3" data-cp-panel="dd3" hidden>
      ${renderPhaseGuideDrawer('dd3', PHASE_GUIDE_COPY)}
      <div class="dd-grid-2">
        <article class="dd-card" id="dd-readiness-checklist" data-cp-subnav="5-Step Readiness">
          <div class="dd-card-head">
            <h2>5-Step Mechanical Readiness Checklist</h2>
            ${renderPill(readiness?.showcaseEligibility || 'unverified', readiness?.showcaseEligibility === 'pass' ? 'approved' : readiness ? 'stale' : 'upcoming')}
          </div>
          <p class="muted" style="margin:0 0 8px">Strictly reflects authoritative <code>readiness.json</code>, <code>layout-verdict.json</code>, and <code>bench-tests.json</code>.</p>
          <ol class="dd-steps-list">
            ${steps.map(st => `<li class="dd-step-row" data-readiness-step="${esc(st.num)}" data-state="${esc(st.state)}">
              <div><strong>${esc(st.title)}</strong><div class="muted">${esc(st.detail)}</div></div>
              ${renderPill(st.state === 'pass' ? 'Pass' : st.state === 'fail' ? 'Fail' : 'Open', st.state === 'pass' ? 'approved' : st.state === 'fail' ? 'stale' : 'exploratory')}
            </li>`).join('')}
          </ol>
        </article>

        <article class="dd-card" id="dd-pair-inspector" data-cp-subnav="3D Pair Inspector">
          <div class="dd-card-head">
            <h2>3D Interference &amp; Contact Pair Inspector</h2>
            <span class="muted dd-mono">${pairs.length} recorded pair(s)</span>
          </div>
          <div class="dd-chip-bar" role="toolbar" aria-label="Filter contact pairs">
            ${PAIR_CATEGORIES.map((c, idx) => `<button type="button" class="dd-filter-chip${idx === 0 ? ' is-active' : ''}" data-pair-filter="${esc(c.id)}" aria-pressed="${idx === 0 ? 'true' : 'false'}">${esc(c.label)}</button>`).join('')}
          </div>
          <div class="dd-pair-banner" id="dd-pair-active-banner" hidden>
            <span id="dd-pair-active-text"></span>
            <button type="button" class="cp-wb-btn cp-wb-btn--secondary cp-wb-btn--small" id="dd-pair-clear">Clear Highlight</button>
          </div>
          <div class="dd-pair-list" id="dd-pair-list">
            ${pairs.length
              ? pairs.map(p => `<button type="button" class="dd-pair-btn" data-pair-category="${esc(p.category)}" data-solid-a="${esc(p.solidA)}" data-solid-b="${esc(p.solidB)}">
                  <span><span class="dd-solid-a">${esc(p.solidA)}</span> ↔ <span class="dd-solid-b">${esc(p.solidB)}</span> · <span class="muted dd-mono">${esc(p.motion)}</span></span>
                  <span class="muted dd-mono">${esc(p.detail)}</span>
                </button>`).join('')
              : '<p class="muted">No failing interference, unresolved boolean, floating, or reservation-breach pairs recorded.</p>'}
          </div>
        </article>
      </div>

      <article class="dd-card" id="dd-effective-gate" data-cp-subnav="Effective Gate">
        <div class="dd-card-head">
          <h2>Effective Gate &amp; <code>detailed-handoff@1</code></h2>
          ${renderPill(dd3Meta.label, dd3Meta.tone)}
        </div>
        <dl class="dd-kv">
          <div><dt>DD1 Anchor</dt><dd>${esc(dd1Meta.label)}</dd></div>
          <div><dt>DD2 Subsystems &amp; Bench</dt><dd>${esc(dd2Meta.label)}</dd></div>
          <div><dt>DD3 Readiness Gate</dt><dd>${esc(dd3Meta.label)}</dd></div>
          <div><dt>Detailed Handoff ID</dt><dd class="dd-mono">${esc(detailedHandoff?.handoffId || checkpoints?.dd3?.detailedHandoff?.handoffId || 'Not emitted yet')}</dd></div>
        </dl>
        <div class="cp-wb-panel cp-wb-only" id="dd3-wb-controls" hidden></div>
      </article>
    </section>`;

  const stepperHtml = `
    <div id="cp-console-sentinel"></div>
    <nav class="cp-console-sticky" id="cp-console-sticky" aria-label="Detailed design checkpoints">
      <div class="cp-stepper" role="tablist">
        <a class="cp-step is-active" href="#dd1" role="tab" aria-selected="true" data-checkpoint="dd1" data-status="${esc(dd1Meta.status)}">
          <div class="cp-step-head"><span class="cp-step-num"><span class="cp-step-dot"></span>DD1</span>${renderPill(dd1Meta.label, dd1Meta.tone)}</div>
          <div class="cp-step-title">Fusion Anchor &amp; Work Plan</div>
        </a>
        <a class="cp-step" href="#dd2" role="tab" aria-selected="false" data-checkpoint="dd2" data-status="${esc(dd2Meta.status)}">
          <div class="cp-step-head"><span class="cp-step-num"><span class="cp-step-dot"></span>DD2</span>${renderPill(dd2Meta.label, dd2Meta.tone)}</div>
          <div class="cp-step-title">Subsystems, Reservations &amp; Bench</div>
        </a>
        <a class="cp-step" href="#dd3" role="tab" aria-selected="false" data-checkpoint="dd3" data-status="${esc(dd3Meta.status)}">
          <div class="cp-step-head"><span class="cp-step-num"><span class="cp-step-dot"></span>DD3</span>${renderPill(dd3Meta.label, dd3Meta.tone)}</div>
          <div class="cp-step-title">5-Step Readiness &amp; Gate</div>
        </a>
      </div>
      <div class="cp-subnav-shelf" id="cp-subnav-shelf">
        <span class="cp-subnav-label" id="cp-subnav-label">DD1 Jump</span>
        <div class="cp-subnav-links" id="cp-subnav-links"></div>
      </div>
    </nav>`;

  return `${DETAILED_WORKBENCH_MARKER}
<header class="site-header">
  <div class="site-bar">
    <a class="site-brand" href="../../index.html"><span class="site-mark">${BRAND_MARK}</span><span>Agent FRC · Detailed Design</span></a>
    <div class="site-bar-right">
      <span class="site-context">Design ${esc(designId)}</span>
      <a class="site-top-link" href="../../index.html">Detailed Catalog</a>
    </div>
  </div>
  ${phaseSwitcher}
</header>
<div class="dd-deck-wrap" id="dd-workbench-root" data-design-id="${esc(designId)}">
  <div id="cp-workbench-bar" class="cp-wb-only" hidden></div>
  ${stepperHtml}
  ${dd1Html}
  ${dd2Html}
  ${dd3Html}
</div>`;
}

function renderDetailedWorkbenchScript(designId) {
  const cfg = JSON.stringify({
    designId: String(designId || ''),
    stateUrl: './__detailed/state?design=' + encodeURIComponent(String(designId || '')),
    ghostOpacity: 0.12,
    solidAColor: '#00b4d8',
    solidBColor: '#e63946',
  }).replace(/<\/script/gi, '<\\/script');

  return `${renderPhaseSwitcherScript({activePhase: 'detailed-design', phasesUrl: '../../../phases.json'})}
${renderCheckpointConsoleScript({defaultCheckpoint: 'dd1'})}
${renderWorkbenchCoreClientScript({globalName: '__agentFrcCreateWorkbenchCore'})}
<script>(function(){
  var CFG=${cfg};
  function notifyViewer(type, detail){
    window.dispatchEvent(new CustomEvent(type,{detail:detail}));
    var stage=document.getElementById('stage');
    if(stage){
      if(detail&&detail.active){
        stage.setAttribute('data-dd-focus',type);
        stage.setAttribute('data-dd-ghost-opacity',String(CFG.ghostOpacity));
      }else{
        stage.removeAttribute('data-dd-focus');
        stage.removeAttribute('data-dd-ghost-opacity');
      }
    }
  }
  // Subsystem Matrix row click -> isolate solids in 3D viewer
  var clearIsoBtn=document.getElementById('dd-clear-isolate');
  document.addEventListener('click',function(ev){
    var row=ev.target&&ev.target.closest?ev.target.closest('tr.dd-matrix-row[data-solids]'):null;
    if(!row)return;
    var allRows=document.querySelectorAll('tr.dd-matrix-row');
    for(var i=0;i<allRows.length;i++)allRows[i].classList.remove('is-isolated');
    row.classList.add('is-isolated');
    var solids=[];
    try{solids=JSON.parse(row.getAttribute('data-solids')||'[]');}catch(_e){}
    if(clearIsoBtn)clearIsoBtn.hidden=false;
    notifyViewer('agent-frc:isolate-solids',{active:true,subsystemId:row.getAttribute('data-subsystem-id'),solids:solids,ghostOpacity:CFG.ghostOpacity});
  });
  if(clearIsoBtn){
    clearIsoBtn.addEventListener('click',function(){
      var allRows=document.querySelectorAll('tr.dd-matrix-row');
      for(var i=0;i<allRows.length;i++)allRows[i].classList.remove('is-isolated');
      clearIsoBtn.hidden=true;
      notifyViewer('agent-frc:isolate-solids',{active:false,solids:[]});
    });
  }
  // 3D Interference & Contact Pair Inspector filter chips + pair highlight (ghost 12%, cyan #00b4d8 / crimson #e63946)
  var pairBanner=document.getElementById('dd-pair-active-banner');
  var pairText=document.getElementById('dd-pair-active-text');
  var pairClear=document.getElementById('dd-pair-clear');
  function applyPairFilter(cat){
    var chips=document.querySelectorAll('.dd-filter-chip[data-pair-filter]');
    for(var i=0;i<chips.length;i++){
      var act=chips[i].getAttribute('data-pair-filter')===cat;
      chips[i].classList.toggle('is-active',act);
      chips[i].setAttribute('aria-pressed',act?'true':'false');
    }
    var btns=document.querySelectorAll('.dd-pair-btn[data-pair-category]');
    for(var j=0;j<btns.length;j++){
      btns[j].hidden=cat&&btns[j].getAttribute('data-pair-category')!==cat;
    }
  }
  document.addEventListener('click',function(ev){
    var chip=ev.target&&ev.target.closest?ev.target.closest('.dd-filter-chip[data-pair-filter]'):null;
    if(chip){applyPairFilter(chip.getAttribute('data-pair-filter'));return;}
    var pair=ev.target&&ev.target.closest?ev.target.closest('.dd-pair-btn[data-solid-a]'):null;
    if(!pair)return;
    var allPairs=document.querySelectorAll('.dd-pair-btn');
    for(var i=0;i<allPairs.length;i++)allPairs[i].classList.remove('is-active');
    pair.classList.add('is-active');
    var a=pair.getAttribute('data-solid-a')||'';
    var b=pair.getAttribute('data-solid-b')||'';
    if(pairBanner&&pairText){
      pairText.textContent='Highlighting Solid A ('+a+' #00b4d8) vs Solid B ('+b+' #e63946) · others ghosted to 12%';
      pairBanner.hidden=false;
    }
    notifyViewer('agent-frc:highlight-pair',{active:true,solidA:a,solidB:b,solidAColor:CFG.solidAColor,solidBColor:CFG.solidBColor,ghostOpacity:CFG.ghostOpacity});
  });
  if(pairClear){
    pairClear.addEventListener('click',function(){
      var allPairs=document.querySelectorAll('.dd-pair-btn');
      for(var i=0;i<allPairs.length;i++)allPairs[i].classList.remove('is-active');
      if(pairBanner)pairBanner.hidden=true;
      notifyViewer('agent-frc:highlight-pair',{active:false,solidA:null,solidB:null});
    });
  }
  // Silent live workbench probe
  if(typeof window.__agentFrcCreateWorkbenchCore==='function'){
    var wb=window.__agentFrcCreateWorkbenchCore({
      barId:'cp-workbench-bar',
      badgeLabel:'DETAILED WORKBENCH',
      actorPlaceholder:'e.g. Mechanical Lead',
      stateUrl:CFG.stateUrl,
      readyMessage:'Live Detailed Workbench ready',
    });
    if(wb){
      wb.probe(function(state){
        wb.renderActorBar();
        var panels=document.querySelectorAll('.cp-wb-panel.cp-wb-only');
        for(var i=0;i<panels.length;i++)panels[i].removeAttribute('hidden');
        var dd1Box=document.getElementById('dd1-wb-controls');
        if(dd1Box){
          var r1=wb.el('input',{className:'cp-wb-input',placeholder:'DD1 rationale (e.g. Fusion lineage and ledger verified)'});
          var b1=wb.el('button',{className:'cp-wb-btn cp-wb-btn--primary',type:'button',textContent:'Approve DD1 Anchor',onclick:function(){
            var actor=wb.requireValidActor();if(!actor)return;
            wb.postJson('./__detailed/dd1',{design:CFG.designId,status:'approved',actor:actor,rationale:r1.value||'DD1 approved in live workbench'},{btn:b1,busyLabel:'Saving DD1…',onSuccess:function(){wb.setToast('DD1 approved','ok');}});
          }});
          dd1Box.replaceChildren(r1,b1);
        }
        var dd2Box=document.getElementById('dd2-wb-controls');
        if(dd2Box){
          var r2=wb.el('input',{className:'cp-wb-input',placeholder:'DD2 rationale (subsystems checked & bench tests closed)'});
          var b2=wb.el('button',{className:'cp-wb-btn cp-wb-btn--primary',type:'button',textContent:'Approve DD2 Subsystems & Bench',onclick:function(){
            var actor=wb.requireValidActor();if(!actor)return;
            wb.postJson('./__detailed/dd2',{design:CFG.designId,status:'approved',actor:actor,rationale:r2.value||'DD2 approved in live workbench'},{btn:b2,busyLabel:'Saving DD2…',onSuccess:function(){wb.setToast('DD2 approved','ok');}});
          }});
          dd2Box.replaceChildren(r2,b2);
        }
        var dd3Box=document.getElementById('dd3-wb-controls');
        if(dd3Box){
          var r3=wb.el('input',{className:'cp-wb-input',placeholder:'DD3 rationale (5-step mechanical readiness verified)'});
          var emitChk=wb.el('input',{type:'checkbox',checked:true});
          var b3=wb.el('button',{className:'cp-wb-btn cp-wb-btn--primary',type:'button',textContent:'Approve DD3 & Emit Handoff',onclick:function(){
            var actor=wb.requireValidActor();if(!actor)return;
            wb.postJson('./__detailed/dd3',{design:CFG.designId,status:'approved',actor:actor,rationale:r3.value||'DD3 approved in live workbench',emitHandoff:emitChk.checked},{btn:b3,busyLabel:'Saving DD3…',onSuccess:function(){wb.setToast('DD3 approved','ok');}});
          }});
          dd3Box.replaceChildren(r3,wb.el('label',{className:'cp-wb-check'},[emitChk,' Emit detailed-handoff@1']),b3);
        }
        var retBox=document.getElementById('dd-return-wb-controls');
        if(retBox){
          var retReason=wb.el('input',{className:'cp-wb-input',placeholder:'Reason for returning to preliminary design'});
          var retAction=wb.el('input',{className:'cp-wb-input',placeholder:'Requested upstream action'});
          var retBtn=wb.el('button',{className:'cp-wb-btn cp-wb-btn--secondary',type:'button',textContent:'Open phase-return@1',onclick:function(){
            var actor=wb.requireValidActor();if(!actor)return;
            wb.postJson('./__detailed/return',{design:CFG.designId,toPhase:'preliminary-design',actor:actor,reason:retReason.value,requestedAction:retAction.value},{btn:retBtn,busyLabel:'Opening return…',onSuccess:function(){wb.setToast('Phase return opened','ok');}});
          }});
          retBox.replaceChildren(retReason,retAction,retBtn);
        }
      });
    }
  }
})();</script>`;
}

/**
 * Enhance a staged Detailed design review HTML with the Pit Control Deck Workbench UI.
 * Leaves minimal stub HTML (without </head>) untouched when `force` is false so
 * legacy fixture tests that compare stub HTML verbatim continue to pass.
 */
export function enhanceDetailedReviewHtml(html, options = {}) {
  const src = String(html ?? '');
  if (src.includes(DETAILED_WORKBENCH_MARKER)) return src;
  const hasHeadClose = src.includes('</head>');
  const hasHtmlClose = src.includes('</html>');
  if (!hasHeadClose && !options.force) return src;

  const styleBlock = `<style id="dd-workbench-style">${DETAILED_WORKBENCH_CSS}</style>`;
  const fragment = renderDetailedWorkbenchFragment(options);
  const scripts = renderDetailedWorkbenchScript(options.designId);

  let out = src;
  if (hasHeadClose) {
    out = out.replace('</head>', `${styleBlock}\n</head>`);
  } else {
    out = `${styleBlock}\n${out}`;
  }

  if (out.includes('<main>')) {
    out = out.replace('<main>', `${fragment}\n<main>`);
  } else if (out.includes('<body')) {
    out = out.replace(/<body[^>]*>/, m => `${m}\n${fragment}`);
  } else {
    out = `${fragment}\n${out}`;
  }

  if (hasHtmlClose) {
    out = out.replace('</html>', `${scripts}\n</html>`);
  } else {
    out = `${out}\n${scripts}`;
  }
  return out;
}
