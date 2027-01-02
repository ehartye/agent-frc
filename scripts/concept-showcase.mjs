#!/usr/bin/env node
// Standardized, selection-aware Conceptual Design Showcase builder for Agent FRC.
// Displays the top concept candidates with direct ?run=<id>&bot=<slot> links into saved consequential
// 3D match replays, links study result pages, and highlights the team-selected candidate(s) once
// kickoff/concept-selection.json (agent-frc/concept-selection@1) is recorded.
import {cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';
import {BRAND_ICON, BRAND_MARK} from './brand-mark.mjs';
import {inlineThemeFonts} from './theme-fonts.mjs';
import {resultsPage} from './concept-results-page.mjs';
import {computeCoLeaders} from './concept-select.mjs';
import {
  PIT_BASE_CSS,
  PIT_PHASE_SWITCHER_CSS,
  formatRuleIdLink,
  renderBotNicknameBadge,
  renderCheckpointConsoleScript,
  renderPhaseSwitcherHtml,
  renderPhaseSwitcherScript,
} from './ui/pit-deck-kit.mjs';
import {buildRulesShowcase} from './rules-showcase.mjs';
import {replaceBetweenComments} from './ui/workbench-core.mjs';
import {
  loadKickoffCheckpoints,
  renderCheckpointSectionsHtml,
  renderCheckpointStepperHtml,
  renderPhaseGuideDrawer,
  resolveDefaultActiveCheckpoint,
  STORYBOARD_STYLE,
} from './kickoff-storyboard.mjs';
import {
  renderKickoffWorkbenchBootstrapHtml,
  SECTIONS_MARKER_END,
  SECTIONS_MARKER_START,
  STEPPER_MARKER_END,
  STEPPER_MARKER_START,
  WORKBENCH_STYLE,
} from './kickoff-workbench-client.mjs';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const num = n => Number.isFinite(n) ? String(Number(n.toFixed(1))) : '—';

const STYLE = `${PIT_BASE_CSS}${PIT_PHASE_SWITCHER_CSS}
.candidate-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr));gap:16px}
.cand-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--navy);border-radius:4px;padding:14px 16px;display:flex;flex-direction:column;gap:10px;box-shadow:0 2px 8px rgba(15,36,71,.04)}
.cand-card.is-selected{border:2px solid var(--good);border-top:6px solid var(--good);box-shadow:0 6px 20px rgba(14,98,69,.11)}
.cand-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
.rank-badge{font:700 .74rem var(--mono);padding:3px 7px;background:#e8eff6;color:var(--navy);border-radius:3px}
.selected-badge{font:700 .72rem var(--mono);padding:3px 8px;background:var(--good);color:#ffffff;border-radius:3px}
.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(72px,1fr));gap:8px;padding:8px 0;border-top:1px solid #e4ecef;border-bottom:1px solid #e4ecef;font-variant-numeric:tabular-nums}
.metrics div{display:flex;flex-direction:column}
.metrics dt{font:600 .66rem var(--mono);color:var(--muted);text-transform:uppercase}
.metrics dd{margin:2px 0 0;font:700 1.04rem var(--mono);color:var(--ink)}
.match-links{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:7px}
.match-link{display:block;padding:8px 10px;border:1px solid var(--line);background:#f7fafc;color:var(--ink);text-decoration:none;border-radius:4px;transition:border-color .12s ease,background .12s ease}
.match-link:hover{border-color:var(--blue);background:#eef5fc}
.match-link strong{color:var(--blue);font-weight:700}
.match-link small{display:block;color:var(--muted);font-size:.82rem;margin-top:2px}
.cta-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:.65rem}
.reel{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:12px}
.reel-card{background:var(--card);border:1px solid var(--line);border-radius:4px;padding:12px 14px;display:flex;flex-direction:column;gap:6px;box-shadow:0 2px 6px rgba(15,36,71,.03)}
.reel-card a{color:var(--blue);font-weight:700;text-decoration:none}
.reel-card a:hover{text-decoration:underline}
.opp-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:16px}
.opp-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--blue);border-radius:4px;padding:14px 16px;display:flex;flex-direction:column;gap:10px;min-width:0}
.opp-pills{display:flex;flex-wrap:wrap;gap:5px}
.opp-pill{display:inline-block;padding:2px 7px;border-radius:3px;font:600 .74rem var(--mono);background:var(--good-bg);color:var(--good);border:1px solid #96ccb4}
.opp-pill.warn{background:#fde9d6;color:#a34812;border-color:#d79b68}
.opp-pill.bad{background:#fce3e0;color:#9f2218;border-color:#d98b7c}
.foul-badges{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.foul-badge{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:3px;font:700 .72rem var(--mono);white-space:nowrap;border:1px solid #d79b68;background:#fde9d6;color:#a34812}
.foul-badge--focal{border-color:#d98b7c;background:#fce3e0;color:#9f2218}
.foul-badge--off-focal{border-color:#d79b68;background:#fde9d6;color:#a34812}
.foul-badge a.rule-ref-link,.rule-ref-link{color:inherit;text-decoration:underline;text-underline-offset:2px}
.opp-table{width:100%;border-collapse:collapse;font-size:.86rem;font-variant-numeric:tabular-nums}
.opp-table th,.opp-table td{padding:6px 8px;border-bottom:1px solid #e4ecef;text-align:left;vertical-align:top}
.opp-table th{background:#edf3f8;font:700 .71rem var(--mono);text-transform:uppercase;color:var(--navy)}
.opp-table td.n{text-align:right}
.opp-table a{color:var(--blue);font-weight:700;text-decoration:none}
.opp-table a:hover{text-decoration:underline}
.co-leaders-banner{background:#fae3ce;border:1px solid #d79b68;border-left:5px solid #8a4018;border-radius:4px;padding:12px 16px;margin:0 0 1.2rem}
.co-leaders-banner h2{margin:0 0 .35rem;font-size:1.15rem;color:#8a4018}
.solo-audit-alert{background:#fce3e0;border-color:#d98b7c;border-left-color:#9f2218}
.solo-audit-alert h2{color:#9f2218}
.solo-audit-alert--warn{background:#fae3ce;border-color:#d79b68;border-left-color:#8a4018}
.solo-audit-alert--warn h2{color:#8a4018}
`;

function formatRunFoulBadges(run, {rulesHref = null} = {}) {
  const markers = Array.isArray(run?.foulMarkers) ? run.foulMarkers : [];
  if (!markers.length) {
    const total = Number(run?.violationCount ?? 0);
    if (total > 0) {
      return `<div class="foul-badges"><span class="foul-badge foul-badge--off-focal" data-foul-scope="off-focal">Foul · ${total}</span></div>`;
    }
    return '';
  }
  const deduped = new Map();
  for (const m of markers) {
    if (!m || typeof m !== 'object') continue;
    const robotId = String(m.robotId || m.robot || (m.side ? String(m.side).toUpperCase() : 'bot'));
    const isFocal = Boolean(m.isFocal);
    const rule = String(m.rule || 'foul');
    const key = `${robotId}|${isFocal ? 1 : 0}|${rule}`;
    const prev = deduped.get(key);
    if (!prev) {
      deduped.set(key, {
        robotId,
        isFocal,
        rule,
        count: Number(m.count) || 1,
        points: Number(m.points) || 0,
        firstTimeS: m.firstTimeS ?? null,
      });
    } else {
      prev.count += Number(m.count) || 1;
      prev.points += Number(m.points) || 0;
    }
  }
  const items = [...deduped.values()].sort((a, b) => (a.isFocal === b.isFocal ? a.robotId.localeCompare(b.robotId) : (a.isFocal ? -1 : 1)));
  return `<div class="foul-badges">${items.map(m => {
    const scope = m.isFocal ? 'focal' : 'off-focal';
    const cls = m.isFocal ? 'foul-badge foul-badge--focal' : 'foul-badge foul-badge--off-focal';
    const title = `${m.rule}${m.count > 1 ? ` ×${m.count}` : ''}${m.points ? ` (+${num(m.points)} pts)` : ''}${m.firstTimeS != null ? ` @ ${num(m.firstTimeS)}s` : ''}`;
    const ruleLink = rulesHref && m.rule && m.rule !== 'foul'
      ? ` · ${formatRuleIdLink(m.rule, {rulesHref, className: 'rule-ref-link'})}`
      : '';
    return `<span class="${cls}" data-foul-scope="${scope}" title="${esc(title)}">Foul · ${esc(m.robotId)} (${scope})${ruleLink}</span>`;
  }).join('')}</div>`;
}

export function extractStorageCapacity(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const pickVal = v => {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.round(v);
    if (v && typeof v === 'object') {
      if (typeof v.value === 'number' && Number.isFinite(v.value) && v.value >= 0) return Math.round(v.value);
      if (typeof v.max === 'number' && Number.isFinite(v.max) && v.max >= 0) return Math.round(v.max);
      if (typeof v.min === 'number' && Number.isFinite(v.min) && v.min >= 0) return Math.round(v.min);
    }
    return null;
  };
  const direct = pickVal(obj.storageCapacity) ?? pickVal(obj.storage?.capacity) ?? pickVal(obj.capacity);
  if (direct != null) return direct;
  if (obj.storage?.capacity && typeof obj.storage.capacity === 'object') {
    for (const sub of Object.values(obj.storage.capacity)) {
      const nested = pickVal(sub);
      if (nested != null) return nested;
    }
  }
  if (obj.storage && typeof obj.storage === 'object') {
    for (const sub of Object.values(obj.storage)) {
      const nested = pickVal(sub?.capacity ?? sub);
      if (nested != null) return nested;
    }
  }
  return null;
}

function discoverConceptCapacities({conceptsDir = null, searchRoots = []} = {}) {
  const capMap = new Map();
  const dirs = [];
  if (conceptsDir && existsSync(path.resolve(conceptsDir))) {
    dirs.push(path.resolve(conceptsDir));
  }
  const seen = new Set(dirs);
  for (const rawRoot of searchRoots) {
    if (!rawRoot) continue;
    let cur = path.resolve(rawRoot);
    for (let depth = 0; depth < 4; depth++) {
      const cand = path.join(cur, 'kickoff', 'concepts');
      if (!seen.has(cand) && existsSync(cand)) {
        seen.add(cand);
        dirs.push(cand);
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  for (const dir of dirs) {
    let entries = [];
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      try {
        const doc = JSON.parse(readFileSync(path.join(dir, ent.name), 'utf8'));
        const cap = extractStorageCapacity(doc);
        if (cap == null) continue;
        const stem = ent.name.slice(0, -5);
        if (!capMap.has(stem)) capMap.set(stem, cap);
        if (typeof doc.id === 'string' && doc.id.trim() && !capMap.has(doc.id.trim())) {
          capMap.set(doc.id.trim(), cap);
        }
      } catch { /* ignore unreadable concept files */ }
    }
  }
  return capMap;
}

export function numericPeakPitch(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (raw && typeof raw === 'object') {
    const vals = Object.values(raw).map(Number).filter(Number.isFinite);
    if (vals.length) return Math.max(...vals);
  }
  return null;
}

export function isSoloReplayRun(run) {
  if (!run || typeof run !== 'object') return false;
  if (run.solo === true || String(run.id || '').startsWith('solo-')) return true;
  const slots = (run.candidates || []).flatMap(c => c.slots || []);
  const hasRedBot = slots.some(s => String(s).startsWith('R'));
  if (hasRedBot || slots.length > 1) return false;
  return slots.length === 1 && run.score != null && Number(run.score.red) === 0;
}

const isCp1PreviewRun = r => String(r?.id || '').startsWith('cp1-');
const isCp3aMetaRun = r => String(r?.id || '').startsWith('cp3a-') || r?.phase === 'cp3a';
const isKickoffPhaseRun = r => isCp1PreviewRun(r) || isCp3aMetaRun(r);

export function formatReplayTitle(run) {
  const titleStr = String(run?.title || run?.id || '');
  const hasScore = run?.score && run.score.blue != null && run.score.red != null;
  if (!hasScore) return titleStr;
  const hasScoreAlready =
    titleStr.includes(`${run.score.blue}-${run.score.red}`) ||
    titleStr.includes(`${run.score.blue}–${run.score.red}`);
  if (hasScoreAlready) return titleStr;
  if (/\(seed\s+\d+,\s*-?\d+(?:\.\d+)?\s*[-–]\s*-?\d+(?:\.\d+)?\)/i.test(titleStr)) {
    return titleStr.replace(
      /(\(seed\s+\d+,\s*)-?\d+(?:\.\d+)?\s*[-–]\s*-?\d+(?:\.\d+)?(\))/i,
      `$1${run.score.blue}-${run.score.red}$2`,
    );
  }
  return `${titleStr} (${run.score.blue}–${run.score.red})`;
}

export function matchPrimaryRunCandidates(run, candidates) {
  if (!run || !Array.isArray(candidates) || candidates.length === 0) return [];
  if (run.roleId) {
    const byRole = candidates.filter(c => c.id === run.roleId);
    if (byRole.length) return byRole;
  }
  const rid = String(run.id || '');
  const title = String(run.title || '');
  const runCands = Array.isArray(run.candidates) ? run.candidates : [];
  const matchesToken = (candId) => {
    const re = new RegExp(`(?:^|[^a-zA-Z0-9])${escapeRegex(candId)}(?:$|[^a-zA-Z0-9])`);
    return re.test(rid) || re.test(title);
  };
  const raw = candidates.filter(c =>
    runCands.some(rc => rc.id === c.id || (c.name && c.name !== c.id && rc.name === c.name)) ||
    rid.includes(c.id) ||
    title.includes(c.id),
  );
  return raw.filter(c => !candidates.some(other =>
    other.id !== c.id &&
    String(other.id).startsWith(`${c.id}-`) &&
    matchesToken(other.id),
  ));
}

export function matchSoloRunCandidates(run, soloCandidates) {
  if (!run || !Array.isArray(soloCandidates) || soloCandidates.length === 0) return [];
  if (run.roleId) {
    const byRole = soloCandidates.filter(c => c.id === run.roleId);
    if (byRole.length) return byRole;
  }
  const rid = String(run.id || '');
  const title = String(run.title || '');
  const runCands = Array.isArray(run.candidates) ? run.candidates : [];

  // 1. Prefer explicit solo-<candidateId> / solo-<candidateId>-s<seed> prefix (single longest candidateId match).
  const firstPrefix = [...soloCandidates]
    .sort((a, b) => String(b.id).length - String(a.id).length)
    .find(c =>
      rid === `solo-${c.id}` ||
      new RegExp(`^solo-${escapeRegex(c.id)}-s\\d+(?:-[a-z0-9._-]+)?$`).test(rid) ||
      rid.startsWith(`solo-${c.id}-`),
    );
  if (firstPrefix) return [firstPrefix];

  const matchesToken = (candId) => {
    const re = new RegExp(`(?:^|[^a-zA-Z0-9])${escapeRegex(candId)}(?:$|[^a-zA-Z0-9])`);
    return re.test(rid) || re.test(title);
  };

  // 2. Direct candidate ID or distinct name match in run.candidates (excluding shorter shadowed prefixes).
  const byCandMeta = soloCandidates
    .filter(c => runCands.some(rc => rc.id === c.id || (c.name && c.name !== c.id && rc.name === c.name)))
    .filter(c => !soloCandidates.some(other =>
      other.id !== c.id &&
      String(other.id).startsWith(`${c.id}-`) &&
      matchesToken(other.id),
    ));
  if (byCandMeta.length) return byCandMeta;

  // 3. Fallback substring match on run id/title when run id lacks solo-<id>- prefix.
  const firstSub = [...soloCandidates]
    .sort((a, b) => String(b.id).length - String(a.id).length)
    .find(c => rid.includes(c.id) || title.includes(c.id));
  return firstSub ? [firstSub] : [];
}

function renderSoloStudyPageHtml({
  title = 'Solo Bot Scoring Study',
  seasonLabel = 'Conceptual design',
  soloCandidates = [],
  soloRuns = [],
  replayHrefBase = '../replays/index.html',
} = {}) {
  const rowsHtml = soloCandidates.map(c => {
    const appearances = soloRuns.filter(r => matchSoloRunCandidates(r, soloCandidates).some(m => m.id === c.id));
    const linksHtml = appearances.map(r => {
      const slot = (r.candidates || []).find(rc => rc.id === c.id || rc.name === c.name)?.slots?.[0] || 'B1';
      const href = `${replayHrefBase}?run=${encodeURIComponent(r.id)}&bot=${encodeURIComponent(slot)}`;
      return `<div><a href="${esc(href)}">${esc(r.title || r.id)}</a></div>`;
    }).join('');
    const qcLabel = c.qcPassed === true ? 'PASS' : (c.qcPassed === false ? 'FAIL' : '—');
    const pitchLabel = Number.isFinite(c.peakPitchDeg) ? `${Number(c.peakPitchDeg).toFixed(1)}°` : '—';
    return `<tr>
      <td><strong>#${esc(c.rank ?? '—')} ${esc(c.name || c.id)}</strong><br><small class="muted"><code>${esc(c.id)}</code></small></td>
      <td>${num(c.meanScore)}</td>
      <td>${num(c.worstScore)}</td>
      <td>${c.massLbMax != null ? num(c.massLbMax) + ' lb' : '—'}</td>
      <td>${esc(qcLabel)}</td>
      <td>${esc(pitchLabel)}</td>
      <td>${linksHtml || '<span class="muted">No 3D replay packed</span>'}</td>
    </tr>`;
  }).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#142f63">
  ${BRAND_ICON}
  <title>${esc(title)} · Agent FRC</title>
  <style>${inlineThemeFonts()}${STYLE}
    table.solo-table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);margin-top:1rem}
    table.solo-table th,table.solo-table td{padding:10px 12px;border-bottom:1px solid #e4ecef;text-align:left;vertical-align:top;font-size:.92rem}
    table.solo-table th{background:#edf3f7;font:700 .76rem var(--mono);text-transform:uppercase;color:var(--navy)}
    table.solo-table a{color:var(--blue);font-weight:700;text-decoration:none}
    table.solo-table a:hover{text-decoration:underline}
  </style>
</head>
<body>
  <header class="site-header">
    <div class="site-bar">
      <span class="site-brand">${BRAND_MARK}Agent FRC</span>
      <span class="site-context">Conceptual design · Solo scoring baseline</span>
    </div>
  </header>
  <main>
    <p class="eyebrow">${esc(seasonLabel)}</p>
    <h1>${esc(title)}</h1>
    <p class="lead">Single-robot scoring capability study (no partners or opponents), isolated from 6-robot alliance tournament rankings.</p>
    <div class="cta-row"><a class="cta secondary" href="../index.html">Back to Showcase</a><a class="cta" href="${esc(replayHrefBase)}">Open 3D Replay Viewer</a></div>
    <table class="solo-table" id="solo-study-table">
      <thead><tr><th>Candidate</th><th>Mean solo pts</th><th>Worst seed pts</th><th>Mass max</th><th>QC</th><th>Peak pitch</th><th>3D Replays</th></tr></thead>
      <tbody>${rowsHtml || '<tr><td colspan="7" class="muted">No solo candidates evaluated.</td></tr>'}</tbody>
    </table>
  </main>
</body>
</html>
`;
}

function formatOppPills(bonusRpRates) {
  const entries = Object.entries(bonusRpRates ?? {}).filter(([, v]) => Number(v) > 0);
  if (!entries.length) return '<span class="muted">—</span>';
  return `<div class="opp-pills">${entries.map(([k, v]) => `<span class="opp-pill">${esc(k.replace(/^award\./, ''))} ${Math.round(Number(v) * 100)}%</span>`).join('')}</div>`;
}

function formatOppAwards(awardMeans) {
  const entries = Object.entries(awardMeans ?? {}).filter(([, v]) => Number.isFinite(v) && v > 0);
  if (!entries.length) return '—';
  return entries.map(([k, v]) => `<code>${esc(k.replace(/^award\./, ''))}</code>: ${num(v)}`).join(' · ');
}

function formatOppRoutes(routeMeans, bankedCounts) {
  const parts = [];
  if (routeMeans) {
    for (const [status, cls] of [['ALLOWED', ''], ['UNRESOLVED', ' warn'], ['VIOLATION', ' bad']]) {
      for (const [rid, cnt] of Object.entries(routeMeans[status] ?? {})) {
        if (cnt > 0) parts.push(`<span class="opp-pill${cls}">${esc(status)} ${esc(rid.replace(/^route\./, ''))} (${num(cnt)})</span>`);
      }
    }
    if (Number(routeMeans.bankedFocalMean) > 0) parts.push(`<span class="opp-pill">banked ${num(routeMeans.bankedFocalMean)}</span>`);
    if (Number(routeMeans.humanShotsMean) > 0) parts.push(`<span class="opp-pill">human ${num(routeMeans.humanScoredMean ?? 0)}/${num(routeMeans.humanShotsMean)}</span>`);
  }
  if (!parts.length && bankedCounts && typeof bankedCounts === 'object') {
    const tot = Object.values(bankedCounts).reduce((s, v) => s + Number(v || 0), 0);
    if (tot > 0) parts.push(`<span class="opp-pill">banked ${tot}</span>`);
  }
  return parts.length ? `<div class="opp-pills">${parts.join('')}</div>` : '—';
}

function formatOppClimbs(climbMeans) {
  const levels = Object.entries(climbMeans?.focalLevels ?? {}).filter(([, v]) => Number(v) > 0);
  if (!levels.length) return '—';
  return levels.map(([k, v]) => `<code>${esc(k)}</code> ${Math.round(Number(v) * 100)}%`).join(' · ');
}

const escapeRegex = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function focalSlotForRun(r, candId, side = 'blue') {
  if (r?.focalSlot) return r.focalSlot;
  const sidePrefix = String(side || 'blue').toLowerCase() === 'red' ? 'R' : 'B';
  const match = (r?.candidates || []).find(
    rc => rc.id === candId && Array.isArray(rc.slots) && rc.slots.some(s => String(s).toUpperCase().startsWith(sidePrefix)),
  );
  if (match) {
    return match.slots.find(s => String(s).toUpperCase().startsWith(sidePrefix)) || match.slots[0];
  }
  return sidePrefix === 'R' ? 'R1' : 'B1';
}

function runMatchesOpportunityCell(opp, r, candId, ctxId = null) {
  if (!r || !candId) return false;
  if (r.studyId && opp?.studyId && r.studyId !== opp.studyId) return false;

  if (r.roleId) {
    if (r.roleId !== candId) return false;
  } else {
    const sidePrefix = String(opp?.side || 'blue').toLowerCase() === 'red' ? 'R' : 'B';
    const titleStr = String(r.title || '');
    const hasRankedTitle = /^#\d+\s+/.test(titleStr);
    const hasTitleRole = new RegExp('(?:^|\\s)#\\d+\\s+' + escapeRegex(candId) + '(?:\\s|$|\\[|\\()').test(titleStr);
    if (hasRankedTitle && !hasTitleRole) return false;
    const hasFocalCand = (r.candidates || []).some(c => {
      if (c.id !== candId) return false;
      if (!Array.isArray(c.slots) || !c.slots.length) return true;
      if (r.focalSlot) return c.slots.includes(r.focalSlot);
      return c.slots.some(s => String(s).toUpperCase().startsWith(sidePrefix));
    });
    const rid = String(r.id || '');
    const hasExactRid = new RegExp('(?:^|-)' + escapeRegex(candId) + '-(?:.+-)?s\\d+(?:-[a-z]+)?$').test(rid);
    if (!hasFocalCand && !hasTitleRole && !hasExactRid) return false;
  }

  if (!ctxId) return true;
  if (r.contextId) return r.contextId === ctxId;
  if (String(r.title || '').includes(`[${ctxId}]`)) return true;
  const slug = String(ctxId).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) return false;
  const rid = String(r.id || '');
  return new RegExp('(?:^|-)' + escapeRegex(candId) + '-' + escapeRegex(slug) + '-s\\d+(?:-[a-z]+)?$').test(rid);
}

function matchOpportunityReplays(opp, allRuns) {
  const rows = (opp.cells && opp.cells.length) ? opp.cells : (opp.rows || []);
  return allRuns.filter(r => rows.some(row => runMatchesOpportunityCell(opp, r, row.role || row.id, row.context || null)));
}

function renderOpportunityStudyPageHtml({
  study,
  seasonLabel = 'Conceptual design',
  allRuns = [],
  replayHrefBase = '../replays/index.html',
} = {}) {
  const matchedRuns = matchOpportunityReplays(study, allRuns);
  const rowsHtml = (study.cells || study.rows || []).map(row => {
    const isCell = Boolean(row.context && row.role);
    const candId = isCell ? row.role : row.id;
    const ctxId = isCell ? row.context : null;
    const runMatches = matchedRuns.filter(r => runMatchesOpportunityCell(study, r, candId, ctxId));
    const linksHtml = runMatches.map(r => {
      const slot = focalSlotForRun(r, candId, study.side || 'blue');
      return `<div><a href="${esc(`${replayHrefBase}?run=${encodeURIComponent(r.id)}&bot=${encodeURIComponent(slot)}`)}">${esc(r.title || r.id)}</a></div>`;
    }).join('');
    const meanPts = isCell ? (row.score?.[study.side || 'blue'] ?? row.margin) : row.meanMargin;
    return `<tr>
      ${ctxId ? `<td><code>${esc(ctxId)}</code></td>` : ''}
      <td><strong>${esc(candId)}</strong></td>
      <td class="n">${num(meanPts)}</td>
      <td class="n">${num(row.meanRp)}</td>
      <td>${formatOppPills(row.bonusRpRates)}</td>
      <td>${formatOppAwards(row.awardMeans)}</td>
      <td>${formatOppRoutes(row.routeMeans)}</td>
      <td>${formatOppClimbs(row.climbMeans)}</td>
      <td>${linksHtml || '<span class="muted">—</span>'}</td>
    </tr>`;
  }).join('\n');
  const hasContextCol = Boolean((study.cells || []).length);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#142f63">${BRAND_ICON}
<title>${esc(study.title)} · Agent FRC</title>
<style>${inlineThemeFonts()}${STYLE}</style></head>
<body>
  <header class="site-header"><div class="site-bar"><span class="site-brand">${BRAND_MARK}Agent FRC</span><span class="site-context">Conceptual design · Scoring-opportunity study</span></div></header>
  <main>
    <p class="eyebrow">${esc(seasonLabel)} · ${esc(study.mode || 'physics3d')}</p>
    <h1>${esc(study.title)}</h1>
    <p class="lead">Native scoring-opportunity breakdown across Ranking Points, bonus RP thresholds, award lines, delivery routes, and staged climbs.</p>
    <div class="cta-row"><a class="cta secondary" href="../index.html">Back to Showcase</a><a class="cta" href="${esc(replayHrefBase)}">Open 3D Replay Viewer</a></div>
    <div style="overflow-x:auto;margin-top:1rem">
      <table class="opp-table" id="opportunity-study-table">
        <thead><tr>${hasContextCol ? '<th>Context</th>' : ''}<th>Candidate</th><th>Score</th><th>Mean RP</th><th>Bonus RP</th><th>Award breakdown</th><th>Delivery routes &amp; banking</th><th>Climbs</th><th>3D Replays</th></tr></thead>
        <tbody>${rowsHtml || '<tr><td colspan="9" class="muted">No opportunity trials recorded.</td></tr>'}</tbody>
      </table>
    </div>
  </main>
</body></html>`;
}

export function renderConceptShowcaseHtml({
  title = null,
  seasonLabel = 'Conceptual design',
  candidates = [],
  runs = [],
  soloCandidates = [],
  soloRuns = [],
  allRuns = null,
  soloStudyHref = null,
  soloExpectation = null,
  opportunityStudies = [],
  coLeaderStudies = [],
  studies = [],
  selection = null,
  preliminaryHref = null,
  preliminarySummary = null,
  replayHrefBase = 'replays/index.html',
  rulesHref = null,
  scrimmageHref = null,
  nicknames = null,
  kickoffState = null,
  hasReplays = true,
} = {}) {
  const nickMap = nicknames && typeof nicknames === 'object'
    ? nicknames
    : (kickoffState?.nicknames && typeof kickoffState.nicknames === 'object' ? kickoffState.nicknames : {});
  const nickBadge = id => renderBotNicknameBadge(id, nickMap[id] || null);
  const selectedIds = new Set();
  if (selection) {
    if (selection.selected) selectedIds.add(String(selection.selected));
    if (selection.candidate) selectedIds.add(String(selection.candidate));
    if (selection.role) selectedIds.add(String(selection.role));
    if (Array.isArray(selection.selectedCandidates)) {
      for (const id of selection.selectedCandidates) selectedIds.add(String(id));
    }
  }
  const selectedWithBadges = [...selectedIds].map(id => `${esc(id)}${nickBadge(id)}`).join(', ');
  const hasSelection = selectedIds.size > 0;
  const cp4Badge = kickoffState?.checkpoints?.cp4 || null;
  const selectionStatusRaw = String(selection?.status ?? selection?.approvalStatus ?? selection?.state ?? '').trim().toLowerCase();
  const selectionIsDraft = Boolean(selection) && (
    selection.approved === false
    || ['draft', 'pending', 'in-progress', 'in-review', 'unapproved', 'needs-review'].includes(selectionStatusRaw)
  );
  const selectionIsExploratory = Boolean(selection) && (
    cp4Badge?.status === 'exploratory'
    || String(selection.actor?.kind ?? '').toLowerCase() === 'agent-exploratory'
    || Boolean(selection.exploratory)
    || String(selection.checkpointStatus ?? '').toLowerCase() === 'exploratory'
  );
  const selectionIsStale = Boolean(cp4Badge?.stale);
  const hasApprovedSelection = hasSelection && !selectionIsStale && !selectionIsExploratory && !selectionIsDraft;

  // Sort selected candidates to the top, then by rank / margin.
  const ordered = [...candidates].sort((a, b) => {
    const aSel = selectedIds.has(a.id) ? 0 : 1;
    const bSel = selectedIds.has(b.id) ? 0 : 1;
    if (aSel !== bSel) return aSel - bSel;
    return (a.rank ?? 999) - (b.rank ?? 999);
  });

  const matchRuns = runs.filter(r => !isSoloReplayRun(r) && !isKickoffPhaseRun(r));
  const splitSoloRuns = (soloRuns.length ? soloRuns : runs.filter(r => isSoloReplayRun(r))).filter(r => !isKickoffPhaseRun(r));
  const topSoloRun = soloCandidates.length && splitSoloRuns.length
    ? (splitSoloRuns.find(r => matchSoloRunCandidates(r, soloCandidates).some(m => m.id === soloCandidates[0].id)) || splitSoloRuns[0])
    : null;
  const topSoloCta = hasReplays && topSoloRun
    ? `<a class="cta secondary" href="${esc(`${replayHrefBase}?run=${encodeURIComponent(topSoloRun.id)}&bot=${encodeURIComponent(focalSlotForRun(topSoloRun, soloCandidates[0]?.id, 'blue'))}`)}">Watch #1 Solo Baseline</a>`
    : '';
  const simCta = hasReplays
    ? `<a class="cta" href="${esc(replayHrefBase)}">Open 3D Match Simulator</a>`
    : '';
  const prelimCta = preliminaryHref
    ? `<a class="cta secondary" id="preliminary-review-cta" href="${esc(preliminaryHref)}">Preliminary Design Review</a>`
    : '';
  const bannerCtaInner = `${topSoloCta}${simCta}${prelimCta}`;
  const bannerCtas = bannerCtaInner ? `<div class="cta-row" style="margin-top:0">${bannerCtaInner}</div>` : '';
  const prelimNote = preliminarySummary
    ? `<p class="muted" id="preliminary-summary" style="margin:.35rem 0 0">${esc(preliminarySummary)}</p>`
    : '';

  const hasKickoff = Boolean(kickoffState?.hasAnyCheckpoints);
  const bannerHtml = hasApprovedSelection
    ? `<section class="status-banner selected" id="selection-status">
        <div>
          <span class="status-pill">SELECTED FOR PRELIMINARY DESIGN</span>
          <p style="margin:.4rem 0 0"><strong>Selected:</strong> ${selectedWithBadges}${selection.reason ? ` — ${esc(selection.reason)}` : ''}</p>
          ${prelimNote}
        </div>
        ${bannerCtas}
      </section>`
    : (hasSelection && selectionIsStale)
      ? `<section class="status-banner" id="selection-status">
          <div>
            <span class="status-pill">SELECTION STALE — NEEDS RE-CONFIRM</span>
            <p style="margin:.4rem 0 0"><strong>Previous selection:</strong> ${selectedWithBadges} — ${esc((cp4Badge?.staleReasons || []).join('; ') || 'upstream study results changed after selection was recorded')}.</p>
            ${prelimNote}
          </div>
          ${bannerCtas}
        </section>`
      : (hasSelection && selectionIsExploratory)
        ? `<section class="status-banner" id="selection-status">
            <div>
              <span class="status-pill">EXPLORATORY SELECTION — NOT APPROVED</span>
              <p style="margin:.4rem 0 0"><strong>Proposed:</strong> ${selectedWithBadges}${selection.reason ? ` — ${esc(selection.reason)}` : ''}</p>
              ${prelimNote}
            </div>
            ${bannerCtas}
          </section>`
        : (hasSelection && selectionIsDraft)
          ? `<section class="status-banner" id="selection-status">
              <div>
                <span class="status-pill">SELECTION PENDING APPROVAL</span>
                <p style="margin:.4rem 0 0"><strong>Proposed:</strong> ${selectedWithBadges}${selection.reason ? ` — ${esc(selection.reason)}` : ''}</p>
                ${prelimNote}
              </div>
              ${bannerCtas}
            </section>`
          : (hasKickoff && ordered.length === 0 && matchRuns.length === 0)
      ? `<section class="status-banner" id="selection-status">
          <div>
            <span class="status-pill">KICKOFF STORYBOARD · IN PROGRESS</span>
            <p style="margin:.4rem 0 0">Progressive student-in-the-loop kickoff record. Complete each checkpoint to unlock downstream studies and tournament selection.</p>
            ${prelimNote}
          </div>
          ${bannerCtas}
        </section>`
      : `<section class="status-banner" id="selection-status">
          <div>
            <span class="status-pill">CANDIDATE POOL · AWAITING TEAM SELECTION</span>
            <p style="margin:.4rem 0 0">Observe each candidate in the local 3D match simulator below, then record the team's selection with <code>npm run concept:select</code>.</p>
            ${prelimNote}
          </div>
          ${bannerCtas}
        </section>`;

  const allRunsForLookup = Array.isArray(allRuns) && allRuns.length ? allRuns : [...matchRuns, ...splitSoloRuns];
  const packedRunIds = new Set(
    allRunsForLookup
      .filter(r => r?.id && r.packed !== false)
      .map(r => String(r.id).trim())
      .filter(Boolean),
  );
  const isRunPacked = runId => Boolean(runId && packedRunIds.has(String(runId).trim()));
  const unpackedPillHtml = '<span class="opp-pill warn" data-unpacked="true">Unpacked (QC failed)</span>';

  const cardsHtml = ordered.map(c => {
    const isSel = hasApprovedSelection && selectedIds.has(c.id);
    const appearances = matchRuns.filter(r => matchPrimaryRunCandidates(r, ordered).some(m => m.id === c.id));
    const matchItems = appearances.map(r => {
      const slot = focalSlotForRun(r, c.id, 'blue');
      const href = `${replayHrefBase}?run=${encodeURIComponent(r.id)}&bot=${encodeURIComponent(slot)}`;
      const label = formatReplayTitle(r);
      const linkPart = isRunPacked(r.id)
        ? `<a class="match-link" href="${esc(href)}"><strong>Watch: ${esc(label)}</strong>${r.why ? `<small>${esc(r.why)}</small>` : ''}</a>`
        : `<div class="match-link"><strong>${esc(label)}</strong> ${unpackedPillHtml}${r.why ? `<small>${esc(r.why)}</small>` : ''}</div>`;
      return `<li>${linkPart}${formatRunFoulBadges(r, {rulesHref})}</li>`;
    }).join('\n');

    const soloFoundationPill = c.soloFoundationStatus === 'pass'
      ? '<div class="opp-pills"><span class="opp-pill">Solo foundation PASS</span></div>'
      : c.soloFoundationStatus === 'fail'
        ? '<div class="opp-pills"><span class="opp-pill bad">Solo foundation FAIL</span></div>'
        : c.soloFoundationStatus === 'missing'
          ? '<div class="opp-pills"><span class="opp-pill warn">Solo foundation MISSING</span></div>'
          : '';

    return `<article class="cand-card${isSel ? ' is-selected' : ''}" data-candidate="${esc(c.id)}"${isSel ? ' data-selected="true"' : ''}>
      <div class="cand-head">
        <div>
          <h3>${esc(c.name || c.id)}${nickBadge(c.id)}</h3>
          <p class="muted" style="margin:2px 0 0"><code>${esc(c.id)}</code>${c.concept && c.concept !== c.id ? ` · ${esc(c.concept)}` : ''}</p>
        </div>
        ${isSel ? '<span class="selected-badge">SELECTED</span>' : (c.rank ? `<span class="rank-badge">RANK #${c.rank}</span>` : '')}
      </div>
      ${soloFoundationPill}
      <dl class="metrics">
        <div><dt>Mean margin</dt><dd>${num(c.meanMargin)}</dd></div>
        <div><dt>Worst margin</dt><dd>${num(c.worstMargin)}</dd></div>
        <div><dt>Hopper</dt><dd>${c.storageCapacity != null ? `${esc(c.storageCapacity)} pcs` : '—'}</dd></div>
        <div><dt>Mass max</dt><dd>${c.massLbMax != null ? num(c.massLbMax) + ' lb' : '—'}</dd></div>
      </dl>
      <div>
        <p class="eyebrow" style="margin-bottom:6px">Consequential matches (${appearances.length})</p>
        ${appearances.length ? `<ul class="match-links">${matchItems}</ul>` : '<p class="muted">No saved replays linked to this candidate yet.</p>'}
      </div>
    </article>`;
  }).join('\n');

  const expRuns = Array.isArray(soloExpectation?.runs) ? soloExpectation.runs : [];
  const soloCardsHtml = soloCandidates.map(c => {
    const appearances = splitSoloRuns.filter(r => matchSoloRunCandidates(r, soloCandidates).some(m => m.id === c.id));
    const expMatch = expRuns.find(er => er.candidateId === c.id && String(er.runId || '').startsWith('solo-')) ||
      expRuns.find(er => er.candidateId === c.id);
    const matchItems = appearances.map(r => {
      const slot = focalSlotForRun(r, c.id, 'blue');
      const href = `${replayHrefBase}?run=${encodeURIComponent(r.id)}&bot=${encodeURIComponent(slot)}`;
      const label = formatReplayTitle(r);
      const linkPart = isRunPacked(r.id)
        ? `<a class="match-link" href="${esc(href)}"><strong>Watch 3D solo: ${esc(label)}</strong>${r.why ? `<small>${esc(r.why)}</small>` : ''}</a>`
        : `<div class="match-link"><strong>${esc(label)}</strong> ${unpackedPillHtml}${r.why ? `<small>${esc(r.why)}</small>` : ''}</div>`;
      return `<li>${linkPart}${formatRunFoulBadges(r, {rulesHref})}</li>`;
    }).join('\n');
    const expStrip = expMatch
      ? (() => {
          const rng = Array.isArray(expMatch.expectedRangePts) && expMatch.expectedRangePts.length === 2
            ? `${num(expMatch.expectedRangePts[0])}–${num(expMatch.expectedRangePts[1])}`
            : num(expMatch.expectedTotalPts);
          const deltaVal = Number(expMatch.deltaPts);
          const deltaTxt = Number.isFinite(deltaVal) ? `${deltaVal >= 0 ? '+' : ''}${num(deltaVal)}` : '—';
          const pathClass = expMatch.pathSmoothnessOk === false ? 'opp-pill bad' : 'opp-pill';
          const pathTxt = expMatch.pathSmoothnessOk === false
            ? `Path FAIL (${expMatch.uncommandedReversals ?? '?'} rev)`
            : `Path PASS (${expMatch.uncommandedReversals ?? 0} rev)`;
          const laneTxt = expMatch.laneSummary || expMatch.primaryLane || '';
          return `<div class="opp-pills" style="margin-top:2px">
            <span class="opp-pill">Exp ${esc(rng)} · Act ${esc(num(expMatch.actualTotalPts))} (${esc(deltaTxt)})</span>
            ${laneTxt ? `<span class="opp-pill">${esc(laneTxt)}</span>` : ''}
            <span class="${pathClass}">${esc(pathTxt)}</span>
          </div>${expMatch.explanation ? `<p class="muted" style="margin:2px 0 0;font-size:.82rem">${esc(expMatch.explanation)}</p>` : ''}`;
        })()
      : '';
    return `<article class="cand-card" data-solo-candidate="${esc(c.id)}">
      <div class="cand-head">
        <div>
          <h3>${esc(c.name || c.id)}${nickBadge(c.id)}</h3>
          <p class="muted" style="margin:2px 0 0"><code>${esc(c.id)}</code></p>
        </div>
        ${c.rank ? `<span class="rank-badge">SOLO #${c.rank}</span>` : '<span class="rank-badge">SOLO</span>'}
      </div>
      <dl class="metrics">
        <div><dt>Mean solo pts</dt><dd>${num(c.meanScore)}</dd></div>
        <div><dt>Worst seed</dt><dd>${num(c.worstScore)}</dd></div>
        <div><dt>Hopper</dt><dd>${c.storageCapacity != null ? `${esc(c.storageCapacity)} pcs` : '—'}</dd></div>
        <div><dt>${Number.isFinite(c.peakPitchDeg) ? 'Peak pitch' : 'Mass max'}</dt><dd>${Number.isFinite(c.peakPitchDeg) ? Number(c.peakPitchDeg).toFixed(1) + '°' : (c.massLbMax != null ? num(c.massLbMax) + ' lb' : '—')}</dd></div>
      </dl>
      ${expStrip}
      <div>
        <p class="eyebrow" style="margin-bottom:6px">3D Solo Replays (${appearances.length})</p>
        ${appearances.length ? `<ul class="match-links">${matchItems}</ul>` : '<p class="muted">No solo 3D replays linked yet.</p>'}
      </div>
    </article>`;
  }).join('\n');

  const expAuditHtml = expRuns.length
    ? (() => {
        const passedN = expRuns.filter(r => r.allChecksPassed).length;
        const rowsHtml = expRuns.map(er => {
          const rng = Array.isArray(er.expectedRangePts) && er.expectedRangePts.length === 2
            ? `${num(er.expectedTotalPts)} (${num(er.expectedRangePts[0])}–${num(er.expectedRangePts[1])})`
            : num(er.expectedTotalPts);
          const dVal = Number(er.deltaPts);
          const dStr = Number.isFinite(dVal) ? `${dVal >= 0 ? '+' : ''}${num(dVal)}` : '—';
          const periodParts = [];
          if (er.autoPts != null) periodParts.push(`A:${num(er.autoPts)}`);
          if (er.teleopPts != null) periodParts.push(`T:${num(er.teleopPts)}`);
          if (er.climbPts != null && Number(er.climbPts) > 0) periodParts.push(`C:${num(er.climbPts)}`);
          if (er.humanPts != null && Number(er.humanPts) > 0) periodParts.push(`H:${num(er.humanPts)}`);
          const lanePath = [
            er.laneSummary || er.primaryLane || '',
            er.pathSmoothnessOk === false ? `Path FAIL (${er.uncommandedReversals ?? '?'} rev)` : `Path PASS (${er.uncommandedReversals ?? 0} rev)`,
          ].filter(Boolean).join(' · ');
          const badge = er.allChecksPassed
            ? '<span class="opp-pill">PASS</span>'
            : '<span class="opp-pill bad">FAIL</span>';
          const hp = er.humanPlayerQc || er.humanPlayers;
          const hpPill = hp && typeof hp === 'object'
            ? `<span class="opp-pill${hp.passed === false ? ' bad' : ''}">HP ${hp.passed === false ? 'FAIL' : 'OK'}</span>`
            : '';
          const href = `${replayHrefBase}?run=${encodeURIComponent(er.runId)}&bot=B1`;
          const replayCell = isRunPacked(er.runId)
            ? `<a href="${esc(href)}">Watch 3D</a>`
            : unpackedPillHtml;
          return `<tr>
            <td><strong>${esc(er.candidateId || er.runId)}</strong>${er.candidateId ? nickBadge(er.candidateId) : ''}${er.contextId ? `<br><small class="muted"><code>${esc(er.studyId ? `${er.studyId}/${er.contextId}` : er.contextId)}</code></small>` : (er.studyId ? `<br><small class="muted"><code>${esc(er.studyId)}</code></small>` : '')}</td>
            <td class="n">${esc(rng)}</td>
            <td class="n"><strong>${esc(num(er.actualTotalPts))}</strong> <small class="muted">(${esc(dStr)})</small></td>
            <td>${esc(periodParts.join(' / ') || '—')}</td>
            <td>${esc(lanePath)}</td>
            <td>${badge} ${hpPill} <small class="muted">${esc(er.explanation || '')}</small></td>
            <td>${replayCell}</td>
          </tr>`;
        }).join('\n');
        return `<div class="opp-card" id="solo-expectation-audit" style="margin-top:16px">
          <div class="cand-head">
            <div>
              <h3>Expected vs. Actual Solo Study Audit (${passedN}/${expRuns.length} PASS)</h3>
              <p class="muted" style="margin:2px 0 0">First-principles cycle expectation compared against 3D physics across all solo runs (serial intake, path smoothness, lane fidelity, climb docking, and route exercise).</p>
            </div>
            <span class="${passedN === expRuns.length ? 'opp-pill' : 'opp-pill warn'}">${passedN}/${expRuns.length} ALL CHECKS</span>
          </div>
          <div style="overflow-x:auto">
            <table class="opp-table">
              <thead><tr><th>Candidate / Study</th><th>Expected (Range)</th><th>Actual 3D (Δ)</th><th>Breakdown</th><th>Lane &amp; Path QC</th><th>Verdict &amp; Explanation</th><th>Replay</th></tr></thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </div>`;
      })()
    : '';

  const soloSectionHtml = (soloCandidates.length || splitSoloRuns.length || soloStudyHref || expAuditHtml)
    ? `<section id="solo-scoring-study" data-cp-subnav="Solo Baseline (${soloCandidates.length || splitSoloRuns.length})">
        <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:10px">
          <h2>Solo Bot Scoring Study</h2>
          ${soloStudyHref ? `<a class="cta secondary" href="${esc(soloStudyHref)}">Open full solo study table</a>` : ''}
        </div>
        <p class="muted" style="margin:0 0 10px">Single-robot capability baseline (isolated from 6-robot alliance margin rankings).</p>
        ${soloCardsHtml ? `<div class="candidate-grid" id="solo-candidates">${soloCardsHtml}</div>` : ''}
        ${expAuditHtml}
      </section>`
    : '';

  const oppCardsHtml = opportunityStudies.map(opp => {
    const matchedRuns = matchOpportunityReplays(opp, allRunsForLookup);
    const displayRows = (opp.cells && opp.cells.length) ? opp.cells : (opp.rows || []);
    const tableRows = displayRows.map(row => {
      const candId = row.role || row.id;
      const ctxId = row.context || null;
      const meanPts = row.score ? row.score[opp.side || 'blue'] : row.meanMargin;
      const linkRun = matchedRuns.find(r => runMatchesOpportunityCell(opp, r, candId, ctxId));
      const slot = linkRun ? focalSlotForRun(linkRun, candId, opp.side || 'blue') : 'B1';
      const replayAnchor = linkRun
        ? `${isRunPacked(linkRun.id) ? `<a href="${esc(`${replayHrefBase}?run=${encodeURIComponent(linkRun.id)}&bot=${encodeURIComponent(slot)}`)}">Watch 3D</a>` : unpackedPillHtml}${formatRunFoulBadges(linkRun, {rulesHref})}`
        : '<span class="muted">—</span>';
      return `<tr>
        <td><strong>${esc(candId)}</strong>${nickBadge(candId)}${ctxId ? `<br><small class="muted"><code>${esc(ctxId)}</code></small>` : ''}</td>
        <td class="n">${num(meanPts)}</td>
        <td class="n">${num(row.meanRp)}</td>
        <td>${formatOppPills(row.bonusRpRates)}</td>
        <td>${formatOppAwards(row.awardMeans)}</td>
        <td>${formatOppRoutes(row.routeMeans)}</td>
        <td>${formatOppClimbs(row.climbMeans)}</td>
        <td>${replayAnchor}</td>
      </tr>`;
    }).join('\n');
    const qcBadge = opp.qcPassed === true ? '<span class="opp-pill">QC PASS</span>' : (opp.qcPassed === false ? '<span class="opp-pill bad">QC FAIL</span>' : '');
    return `<article class="opp-card" data-opportunity-study="${esc(opp.id)}">
      <div class="cand-head">
        <div>
          <h3>${esc(opp.title)}</h3>
          <p class="muted" style="margin:2px 0 0"><code>${esc(opp.id)}</code> · ${esc(opp.mode || 'physics3d')}</p>
        </div>
        <div class="opp-pills">${qcBadge}${opp.pageHref ? `<a class="rank-badge" style="text-decoration:none" href="${esc(opp.pageHref)}">Full table</a>` : ''}</div>
      </div>
      <div style="overflow-x:auto">
        <table class="opp-table">
          <thead><tr><th>Candidate / Context</th><th>Score</th><th>Mean RP</th><th>Bonus RP</th><th>Awards</th><th>Delivery routes &amp; banking</th><th>Climbs</th><th>Replay</th></tr></thead>
          <tbody>${tableRows || '<tr><td colspan="8" class="muted">No cells evaluated.</td></tr>'}</tbody>
        </table>
      </div>
    </article>`;
  }).join('\n');

  const oppSectionHtml = opportunityStudies.length
    ? `<section id="scoring-opportunity-studies" data-cp-subnav="Opportunity Studies (${opportunityStudies.length})">
        <h2>Scoring-Opportunity Studies (${opportunityStudies.length})</h2>
        <p class="muted" style="margin:0 0 12px">Targeted capability studies covering Ranking Point thresholds, staged climbs, and human/robot delivery routes.</p>
        <div class="opp-grid">${oppCardsHtml}</div>
      </section>`
    : '';

  const reelHtml = matchRuns.map(r => {
    const href = `${replayHrefBase}?run=${encodeURIComponent(r.id)}`;
    const scoreTxt = r.score && r.score.blue != null && r.score.red != null ? `Blue ${r.score.blue} – Red ${r.score.red}` : r.mode || 'rehearsal';
    const rpTxt = r.rankingPoints && (r.rankingPoints.blue != null || r.rankingPoints.red != null) ? ` · RP ${r.rankingPoints.blue ?? '—'}–${r.rankingPoints.red ?? '—'}` : '';
    const linkEl = isRunPacked(r.id)
      ? `<a href="${esc(href)}">${esc(r.title)}</a>`
      : `<strong>${esc(r.title)}</strong> ${unpackedPillHtml}`;
    return `<article class="reel-card">
      ${linkEl}
      <span class="muted">${esc(scoreTxt + rpTxt)}</span>
      ${formatRunFoulBadges(r, {rulesHref})}
      ${r.why ? `<p style="margin:0;font-size:.88rem">${esc(r.why)}</p>` : ''}
    </article>`;
  }).join('\n');

  const studiesHtml = studies.length
    ? `<section id="study-reports" data-cp-subnav="Reports (${studies.length})"><h2>Concept study reports</h2><div class="cta-row">${studies.map(s => `<a class="cta secondary" href="${esc(s.href)}">${esc(s.label)}</a>`).join('')}</div></section>`
    : '';

  const hasCp4CandidatesOrMatches = ordered.length > 0 || matchRuns.length > 0 || hasSelection || Boolean(oppSectionHtml) || Boolean(soloSectionHtml) || Boolean(studiesHtml);
  const defaultActiveCp = hasKickoff ? resolveDefaultActiveCheckpoint(kickoffState, {hasCp4Section: hasCp4CandidatesOrMatches}) : null;
  const stepperHtml = hasKickoff ? renderCheckpointStepperHtml(kickoffState, {hasCp4Section: hasCp4CandidatesOrMatches, activeCp: defaultActiveCp}) : '';
  const checkpointSectionsHtml = hasKickoff
    ? renderCheckpointSectionsHtml(kickoffState, {hasReplays, replayHrefPrefix: replayHrefBase, allRuns: allRunsForLookup, activeCp: defaultActiveCp, hasCp4Section: hasCp4CandidatesOrMatches, rulesHref})
    : '';
  const stepperBlockHtml = hasKickoff
    ? `${STEPPER_MARKER_START}${stepperHtml}${STEPPER_MARKER_END}`
    : '';
  const checkpointSectionsBlockHtml = hasKickoff
    ? `${SECTIONS_MARKER_START}${checkpointSectionsHtml}${SECTIONS_MARKER_END}`
    : '';
  const workbenchBootstrapHtml = hasKickoff ? renderKickoffWorkbenchBootstrapHtml() : '';

  // Non-Kickoff standalone showcase keeps its flat section jump bar inside a sticky shelf.
  const standaloneLinks = [];
  if (!hasKickoff) {
    if (soloSectionHtml) standaloneLinks.push(`<a class="cp-subnav-link" href="#solo-scoring-study">Solo Baseline (${soloCandidates.length})</a>`);
    if (ordered.length) standaloneLinks.push(`<a class="cp-subnav-link" href="#candidates">Candidates (${ordered.length})</a>`);
    if (oppSectionHtml) standaloneLinks.push(`<a class="cp-subnav-link" href="#scoring-opportunity-studies">Opportunity Studies (${opportunityStudies.length})</a>`);
    if (studies.length) standaloneLinks.push(`<a class="cp-subnav-link" href="#study-reports">Reports (${studies.length})</a>`);
    if (matchRuns.length) standaloneLinks.push(`<a class="cp-subnav-link" href="#match-reel">Saved Matches (${matchRuns.length})</a>`);
    if (preliminaryHref) standaloneLinks.push(`<a class="cp-subnav-link cp-subnav-link--ext" href="${esc(preliminaryHref)}">Preliminary Review ↗</a>`);
  }
  const standaloneStickyBar = !hasKickoff && standaloneLinks.length >= 2
    ? `<div class="cp-console-sticky" id="cp-console-sticky"><nav class="cp-subnav-shelf" aria-label="Page sections"><span class="cp-subnav-label">Sections</span><div class="cp-subnav-links">${standaloneLinks.join('')}</div></nav></div>`
    : '';

  // Server-render initial Tier-2 sub-nav items strictly for defaultActiveCp so there is no layout shift.
  const initialSubnavItems = [];
  if (hasKickoff && defaultActiveCp === 'cp1') {
    const supplyN = Array.isArray(kickoffState.motionCatalog?.supplyContext) ? kickoffState.motionCatalog.supplyContext.length : 0;
    if (supplyN) initialSubnavItems.push({href: '#cp1-supply', label: `Field Supply (${supplyN})`});
    const mList = kickoffState.motionCatalog?.motions || [];
    const scN = mList.filter(m => m.kind === 'scoring' || m.kind === 'feed_route').length;
    const egN = mList.filter(m => m.kind === 'endgame').length;
    const trN = mList.filter(m => m.kind === 'traversal').length;
    const otN = mList.filter(m => !['scoring', 'feed_route', 'endgame', 'traversal'].includes(m.kind)).length;
    const gCount = [scN, egN, trN, otN].filter(n => n > 0).length;
    if (gCount > 1) {
      if (scN) initialSubnavItems.push({href: '#cp1-group-scoring', label: `Scoring (${scN})`});
      if (egN) initialSubnavItems.push({href: '#cp1-group-endgame', label: `Endgame (${egN})`});
      if (trN) initialSubnavItems.push({href: '#cp1-group-traversal', label: `Traversal (${trN})`});
      if (otN) initialSubnavItems.push({href: '#cp1-group-other', label: `Other (${otN})`});
    } else if (mList.length) {
      initialSubnavItems.push({href: '#cp1-group-all', label: `Motions (${mList.length})`});
    }
  } else if (hasKickoff && defaultActiveCp === 'cp2') {
    const stN = (kickoffState.motionNarratives?.studies || []).length;
    const cbN = (kickoffState.motionNarratives?.routineCombinations || []).length;
    const arN = (kickoffState.archetypes?.archetypes || []).length;
    if (stN) initialSubnavItems.push({href: '#cp2-curves', label: `Sensitivity Curves (${stN})`});
    if (cbN) initialSubnavItems.push({href: '#cp2-routine-combinations', label: `Combinations (${cbN})`});
    if (arN) initialSubnavItems.push({href: '#cp2-archetype-roster', label: `Archetypes (${arN})`});
  } else if (hasKickoff && defaultActiveCp === 'cp3') {
    const prN = (kickoffState.metaReport?.pressures || []).length;
    const plN = (kickoffState.candidatePool?.candidates || []).length;
    if (prN) initialSubnavItems.push({href: '#cp3-meta', label: `Meta Leaderboards (${prN})`});
    if (kickoffState.roleSelection) initialSubnavItems.push({href: '#cp3a-role', label: 'Match Role (CP3a)'});
    if (plN) initialSubnavItems.push({href: '#cp3b-pool', label: `Candidate Pool (${plN})`});
    if (kickoffState.morphologicalCoverage) initialSubnavItems.push({href: '#cp3b-coverage', label: `Coverage (${kickoffState.morphologicalCoverage.conceptCount ?? 0})`});
  } else if (hasKickoff && defaultActiveCp === 'cp4') {
    if (soloSectionHtml) initialSubnavItems.push({href: '#solo-scoring-study', label: `Solo Baseline (${soloCandidates.length || splitSoloRuns.length})`});
    if (ordered.length > 0 || hasSelection) initialSubnavItems.push({href: '#candidates-section', label: `Candidates (${ordered.length})`});
    if (oppSectionHtml) initialSubnavItems.push({href: '#scoring-opportunity-studies', label: `Opportunity Studies (${opportunityStudies.length})`});
    if (studies.length) initialSubnavItems.push({href: '#study-reports', label: `Reports (${studies.length})`});
    if (matchRuns.length) initialSubnavItems.push({href: '#match-reel-section', label: `Saved Matches (${matchRuns.length})`});
  }
  const subnavLabelText = defaultActiveCp ? `${defaultActiveCp.toUpperCase()} Jump` : 'Sections';
  const prelimExtHtml = preliminaryHref
    ? `<a class="cp-subnav-link cp-subnav-link--ext" href="${esc(preliminaryHref)}">Preliminary Review ↗</a>`
    : '';
  const stickyConsoleHtml = hasKickoff
    ? `<div id="cp-console-sentinel" style="height:0;margin:0;padding:0" aria-hidden="true"></div>
    <div class="cp-console-sticky" id="cp-console-sticky">
      ${stepperBlockHtml}
      <nav class="cp-subnav-shelf" id="cp-subnav-shelf" aria-label="Active checkpoint sections">
        <span class="cp-subnav-label" id="cp-subnav-label">${esc(subnavLabelText)}</span>
        <div class="cp-subnav-links" id="cp-subnav-links">${initialSubnavItems.map((it, idx) => `<a class="cp-subnav-link${idx === 0 ? ' is-active' : ''}" href="${esc(it.href)}">${esc(it.label)}</a>`).join('')}</div>
        ${prelimExtHtml}
      </nav>
    </div>`
    : standaloneStickyBar;

  const effectiveTitle = title || (hasApprovedSelection
    ? 'Conceptual Design Showcase'
    : (hasKickoff ? 'Kickoff & Concept Workbench' : 'Conceptual Design Study'));
  const siteContext = hasApprovedSelection
    ? 'Conceptual design · Selected concept showcase'
    : (hasKickoff ? 'Kickoff & conceptual design · In progress' : 'Conceptual design · Candidate study');
  const leadText = hasApprovedSelection
    ? 'Selected conceptual design and candidate pool linked directly to the consequential 3D matches that decided the study.'
    : (hasKickoff && ordered.length === 0 && matchRuns.length === 0
      ? 'Working team notebook for scoping game motions, testing sensitivity curves, choosing an alliance role, and co-designing robot concepts.'
      : 'Candidate pool under evaluation, linked directly to the consequential 3D matches and capability studies.');

  const coLeadersHtml = (Array.isArray(coLeaderStudies) ? coLeaderStudies : []).filter(s => Array.isArray(s?.coLeaders) && s.coLeaders.length).map(s => {
    const rows = s.coLeaders.map(c => `<tr>
      <td><strong>${esc(c.id)}</strong></td>
      <td class="n">${num(c.meanMargin)}</td>
      <td class="n">${num(c.worstMargin)}</td>
      <td class="n">${num(c.meanRp)}</td>
      <td class="n">${c.featureCount != null ? esc(c.featureCount) : '—'}</td>
      <td>${c.turret === true ? 'yes' : c.turret === false ? 'no' : '—'}</td>
      <td class="n">${c.massLbMax != null ? num(c.massLbMax) : '—'}</td>
    </tr>`).join('\n');
    return `<section class="co-leaders-banner" id="pareto-co-leaders" role="alert">
      <h2>UNDECIDED — PARETO CO-LEADERS</h2>
      <p style="margin:.2rem 0 .6rem"><strong>${esc(s.title)}</strong>: top candidate (<code>${esc(s.leader ?? '—')}</code>) is not statistically separated from the runner-up beyond paired seed noise. Compare buildability tie-breakers before selecting:</p>
      <div style="overflow-x:auto">
        <table class="opp-table">
          <thead><tr><th>Candidate</th><th class="n">Mean margin</th><th class="n">Worst margin</th><th class="n">Mean RP</th><th class="n">Features</th><th>Turret</th><th class="n">Mass max (lb)</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </section>`;
  }).join('\n');

  const soloAuditAlertHtml = (() => {
    let summary = selection?.soloAuditSummary && typeof selection.soloAuditSummary === 'object'
      ? selection.soloAuditSummary
      : null;
    if (!summary && expRuns.length) {
      const byCand = new Map();
      for (const er of expRuns) {
        const cid = String(er.candidateId || er.runId || '').trim();
        if (!cid) continue;
        const passed = er.allChecksPassed === true;
        const codes = Array.isArray(er.failureCodes) && er.failureCodes.length
          ? er.failureCodes.map(String)
          : (Array.isArray(er.failures) ? er.failures.map(f => typeof f === 'string' ? f : (f?.code || f?.check || String(f))) : []);
        const prev = byCand.get(cid);
        if (!prev || (!passed && prev.passed)) {
          byCand.set(cid, {
            id: cid,
            actualPts: er.actualTotalPts ?? null,
            expectedRangePts: er.expectedRangePts ?? null,
            passed,
            failureCodes: codes,
          });
        }
      }
      const cands = [...byCand.values()];
      const total = cands.length;
      const passedCount = cands.filter(c => c.passed).length;
      const failedCount = total - passedCount;
      const selEntry = selection?.selected ? cands.find(c => c.id === selection.selected) : null;
      summary = {
        totalCandidates: total,
        passedCount,
        failedCount,
        poolCalibrationFailure: total > 0 && failedCount >= Math.ceil(total / 2),
        selectedPassed: selEntry ? selEntry.passed : null,
        candidates: cands,
      };
    }
    if (!summary || (!summary.poolCalibrationFailure && summary.selectedPassed !== false && !(summary.failedCount > 0))) {
      return '';
    }
    const isCritical = Boolean(summary.poolCalibrationFailure || summary.selectedPassed === false);
    const headline = summary.poolCalibrationFailure
      ? 'SOLO AUDIT — POOL CALIBRATION FAILURE'
      : (summary.selectedPassed === false
        ? 'SOLO AUDIT — SELECTED CANDIDATE FAILED'
        : 'SOLO AUDIT — CALIBRATION WARNING');
    const failedRows = (summary.candidates || []).filter(c => c.passed === false);
    const overrideNote = selection?.soloAuditOverride?.reason
      ? `<p style="margin:.45rem 0 0;font-size:.86rem"><strong>Override recorded:</strong> ${esc(selection.soloAuditOverride.reason)}</p>`
      : '';
    const rowsHtml = failedRows.map(c => {
      const rng = Array.isArray(c.expectedRangePts) && c.expectedRangePts.length === 2
        ? `${num(c.expectedRangePts[0])}–${num(c.expectedRangePts[1])}`
        : '—';
      const codes = Array.isArray(c.failureCodes) && c.failureCodes.length
        ? c.failureCodes.map(code => `<code>${esc(code)}</code>`).join(', ')
        : '<span class="muted">unspecified</span>';
      return `<tr><td><strong>${esc(c.id)}</strong></td><td class="n">${esc(num(c.actualPts))}</td><td class="n">${esc(rng)}</td><td>${codes}</td></tr>`;
    }).join('\n');
    return `<section class="co-leaders-banner solo-audit-alert${isCritical ? '' : ' solo-audit-alert--warn'}" id="solo-audit-alert" role="alert" data-pool-calibration-failure="${summary.poolCalibrationFailure ? 'true' : 'false'}" data-selected-passed="${summary.selectedPassed === null ? 'unknown' : String(summary.selectedPassed)}">
      <h2>${esc(headline)} (${esc(summary.passedCount)}/${esc(summary.totalCandidates)} PASS)</h2>
      <p style="margin:.2rem 0 .55rem">${summary.poolCalibrationFailure
        ? 'Half or more of evaluated candidates failed expected-vs-actual solo checks. Treat rankings as uncalibrated until the root cause is resolved.'
        : (summary.selectedPassed === false
          ? 'The selected candidate failed expected-vs-actual solo verification checks.'
          : 'One or more candidates failed expected-vs-actual solo checks.')}</p>
      ${rowsHtml ? `<div style="overflow-x:auto"><table class="opp-table"><thead><tr><th>Failed Candidate</th><th class="n">Actual Pts</th><th class="n">Expected Range</th><th>Failure Codes</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>` : ''}
      ${overrideNote}
    </section>`;
  })();

  const cp4BodyParts = [
    soloAuditAlertHtml,
    coLeadersHtml,
    soloSectionHtml,
    (ordered.length > 0 || hasSelection)
      ? `<div id="candidates-section" data-cp-subnav="Candidates (${ordered.length})"><h2>Candidate pool</h2>\n    <section class="candidate-grid" id="candidates" data-checkpoint="cp4">${cardsHtml || '<p class="muted">No candidates supplied.</p>'}</section></div>`
      : '',
    oppSectionHtml,
    studiesHtml,
    matchRuns.length > 0
      ? `<div id="match-reel-section" data-cp-subnav="Saved Matches (${matchRuns.length})"><h2>Saved consequential matches (${matchRuns.length})</h2>\n    <section class="reel" id="match-reel">${reelHtml}</section></div>`
      : '',
  ].filter(Boolean);
  const cp4Hidden = Boolean(defaultActiveCp && defaultActiveCp !== 'cp4');
  const tournamentSectionHtml = hasKickoff
    ? (cp4BodyParts.length
        ? `<section class="cp-section cp-panel" id="cp4-tournament" data-checkpoint="cp4" data-cp-panel="cp4" role="tabpanel" aria-labelledby="cp-tab-cp4"${cp4Hidden ? ' hidden' : ''}>
      <div class="cp-section-head">
        <div>
          <p class="eyebrow">Checkpoint 4 · Tournament Evaluation &amp; Concept Selection</p>
          <h2>4. Tournament &amp; Selection</h2>
        </div>
      </div>
      ${renderPhaseGuideDrawer('cp4')}
      ${cp4BodyParts.join('\n      ')}
    </section>`
        : '')
    : `${soloAuditAlertHtml}${coLeadersHtml}${soloSectionHtml}
    <h2>Candidate pool</h2>
    <section class="candidate-grid" id="candidates" data-checkpoint="cp4">${cardsHtml || '<p class="muted">No candidates supplied.</p>'}</section>
    ${oppSectionHtml}
    ${studiesHtml}
    <h2>Saved consequential matches (${matchRuns.length})</h2>
    <section class="reel" id="match-reel">${reelHtml || '<p class="muted">No saved matches found in replays/manifest.json.</p>'}</section>`;

  const cpNavScript = hasKickoff
    ? renderCheckpointConsoleScript({defaultCheckpoint: defaultActiveCp})
    : '';
  const staticPhases = [];
  if (rulesHref) {
    staticPhases.push({
      id: 'rules',
      label: 'Game Rules',
      href: String(rulesHref).replace(/^\.\.\//, '').replace(/^\.\//, ''),
      status: 'effective',
      statusLabel: 'OFFICIAL',
    });
  }
  if (rulesHref || scrimmageHref) {
    const conceptIsNested = String(rulesHref || scrimmageHref).startsWith('../');
    staticPhases.push({
      id: 'concept',
      label: 'Concept',
      href: conceptIsNested ? 'concept/index.html' : 'index.html',
      status: hasApprovedSelection ? 'approved' : 'in-progress',
      statusLabel: hasApprovedSelection ? 'SELECTED' : 'IN PROGRESS',
    });
  }
  if (scrimmageHref) {
    staticPhases.push({
      id: 'scrimmage',
      label: 'Scrimmage',
      href: String(scrimmageHref).replace(/^\.\.\//, '').replace(/^\.\//, ''),
      status: 'effective',
      statusLabel: 'SCRIMMAGE',
    });
  }
  const switcherBase = (rulesHref || scrimmageHref) && !String(rulesHref || scrimmageHref).startsWith('../') ? './' : '../';
  const phaseSwitcherHtml = renderPhaseSwitcherHtml({activePhase: 'concept', phases: staticPhases, basePath: switcherBase});
  const phaseSwitcherScript = renderPhaseSwitcherScript({activePhase: 'concept', phasesUrl: `${switcherBase}phases.json`});

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#0f2447">
  ${BRAND_ICON}
  <title>${esc(effectiveTitle)} · Agent FRC</title>
  <style>${inlineThemeFonts()}${STYLE}${STORYBOARD_STYLE}${hasKickoff ? WORKBENCH_STYLE : ''}</style>
</head>
<body>
  <header class="site-header">
    <div class="site-bar">
      <span class="site-brand">${BRAND_MARK}Agent FRC</span>
      <div class="site-bar-right">
        <span class="site-context">${esc(siteContext)}</span>
        ${preliminaryHref ? `<a class="site-top-link" href="${esc(preliminaryHref)}">Preliminary Review ↗</a>` : ''}
      </div>
    </div>
    ${phaseSwitcherHtml}
  </header>
  <main>
    <p class="eyebrow">${esc(seasonLabel)}</p>
    <h1>${esc(effectiveTitle)}</h1>
    <p class="lead">${esc(leadText)}</p>
    ${bannerHtml}
    ${workbenchBootstrapHtml}
    ${stickyConsoleHtml}
    ${checkpointSectionsBlockHtml}
    ${tournamentSectionHtml}
  </main>
  ${phaseSwitcherScript}
  ${cpNavScript}
</body>
</html>
`;
}

const KICKOFF_SENTINELS = [
  'motions-catalog.json',
  'motion-scope.json',
  'motion-narratives.json',
  'archetype-approval.json',
  'role-selection.json',
  'candidate-pool.json',
  'meta-matrix.json',
  'concept-selection.json',
];

function discoverKickoffDirForShowcase(outDir) {
  let cur = path.resolve(outDir);
  for (let depth = 0; depth < 4; depth++) {
    const candidate = path.join(cur, 'kickoff');
    if (existsSync(candidate) && KICKOFF_SENTINELS.some(name => existsSync(path.join(candidate, name)))) {
      return candidate;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function replaceMarkerBlock(html, startMarker, endMarker, innerHtml) {
  const updated = replaceBetweenComments(html, startMarker, endMarker, innerHtml);
  const found = html.includes(startMarker) && html.includes(endMarker);
  return {found, html: updated};
}

export function refreshShowcaseStoryboardHtml(indexPath, {kickoffDir = null} = {}) {
  const absIndex = path.resolve(indexPath);
  if (!existsSync(absIndex)) {
    return {updated: false, reason: 'missing-index', indexPath: absIndex};
  }
  const existing = readFileSync(absIndex, 'utf8');
  const hasStepper = existing.includes(STEPPER_MARKER_START) && existing.includes(STEPPER_MARKER_END);
  const hasSections = existing.includes(SECTIONS_MARKER_START) && existing.includes(SECTIONS_MARKER_END);
  if (!hasStepper || !hasSections) {
    return {updated: false, reason: 'missing-markers', indexPath: absIndex};
  }

  const outDir = path.dirname(absIndex);
  const resolvedKickoffDir = kickoffDir ? path.resolve(kickoffDir) : discoverKickoffDirForShowcase(outDir);
  if (!resolvedKickoffDir || !existsSync(resolvedKickoffDir)) {
    return {updated: false, reason: 'missing-kickoff-dir', indexPath: absIndex};
  }

  const kickoffState = loadKickoffCheckpoints({kickoffDir: resolvedKickoffDir});
  const replaysIndex = path.join(outDir, 'replays', 'index.html');
  const hasReplays = existsSync(replaysIndex);
  let allRuns = [];
  const manifestPath = path.join(outDir, 'replays', 'manifest.json');
  if (existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (Array.isArray(manifest?.runs)) allRuns = manifest.runs;
    } catch { /* ignore unreadable manifest */ }
  }

  // Preserve whether Section 4 (#candidates) exists outside the marker blocks.
  const withoutSections = replaceMarkerBlock(existing, SECTIONS_MARKER_START, SECTIONS_MARKER_END, '').html;
  const hasCp4Section = /\bid="candidates"/.test(withoutSections);

  const stepperHtml = kickoffState.hasAnyCheckpoints
    ? renderCheckpointStepperHtml(kickoffState, {hasCp4Section})
    : '';
  const sectionsHtml = kickoffState.hasAnyCheckpoints
    ? renderCheckpointSectionsHtml(kickoffState, {hasReplays, replayHrefPrefix: 'replays/index.html', allRuns})
    : '';

  let next = replaceMarkerBlock(existing, STEPPER_MARKER_START, STEPPER_MARKER_END, stepperHtml).html;
  next = replaceMarkerBlock(next, SECTIONS_MARKER_START, SECTIONS_MARKER_END, sectionsHtml).html;
  writeFileSync(absIndex, next, 'utf8');
  return {
    updated: true,
    indexPath: absIndex,
    hasKickoffCheckpoints: kickoffState.hasAnyCheckpoints,
    checkpointStatuses: Object.fromEntries(kickoffState.steps.map(s => [s.id, s.status])),
    stepperHtml,
    sectionsHtml,
  };
}

export function synthesizeSoloExpectation({manifestRuns = [], soloStudies = [], opportunityStudies = []} = {}) {
  const byRunId = new Map();
  for (const r of Array.isArray(manifestRuns) ? manifestRuns : []) {
    if (!r?.soloAudit || typeof r.soloAudit !== 'object') continue;
    const rid = String(r.soloAudit.runId || r.id || '').trim();
    if (!rid) continue;
    byRunId.set(rid, {
      ...r.soloAudit,
      runId: rid,
      studyId: r.soloAudit.studyId ?? r.studyId ?? null,
      contextId: r.soloAudit.contextId ?? r.contextId ?? null,
      candidateId: r.soloAudit.candidateId ?? r.roleId ?? r.candidates?.[0]?.id ?? rid,
    });
  }
  for (const doc of [...(Array.isArray(soloStudies) ? soloStudies : []), ...(Array.isArray(opportunityStudies) ? opportunityStudies : [])]) {
    const runs = doc?.soloExpectation?.runs;
    if (!Array.isArray(runs)) continue;
    for (const er of runs) {
      if (!er || typeof er !== 'object') continue;
      const rid = String(er.runId || `${er.candidateId || 'solo'}-${er.contextId || 'default'}`).trim();
      if (!rid || byRunId.has(rid)) continue;
      byRunId.set(rid, {...er, runId: rid});
    }
  }
  const runs = [...byRunId.values()];
  if (!runs.length) return null;
  const passedCount = runs.filter(r => r.allChecksPassed === true).length;
  const totalCount = runs.length;
  return {
    schema: 'agent-frc/solo-expectation@1',
    passedCount,
    totalCount,
    allPassed: passedCount === totalCount,
    runs,
  };
}

export function buildConceptShowcase({
  replaysDir = null,
  conceptsDir = null,
  kickoffDir = null,
  motionCatalogFile = null,
  motionScopeFile = null,
  motionNarrativesFile = null,
  archetypesFile = null,
  metaReportFile = null,
  roleSelectionFile = null,
  candidatePoolFile = null,
  studyFiles = [],
  soloStudyFiles = [],
  opportunityStudyFiles = [],
  studyPages = [],
  soloStudyPages = [],
  opportunityStudyPages = [],
  soloExpectationFile = null,
  selectionFile = null,
  preliminaryHref = null,
  preliminarySummary = null,
  title = null,
  stageFieldGlb = true,
  rulesBrowser = true,
  outDir,
} = {}) {
  if (!outDir) throw Error('Supply --out <dir> for the conceptual design showcase.');
  const outAbs = path.resolve(outDir);
  mkdirSync(outAbs, {recursive: true});

  let manifest = {seasonLabel: 'Conceptual design', runs: []};
  if (replaysDir) {
    const srcReplays = path.resolve(replaysDir);
    const dstReplays = path.join(outAbs, 'replays');
    if (srcReplays !== dstReplays) {
      cpSync(srcReplays, dstReplays, {recursive: true});
    }
    const mPath = path.join(dstReplays, 'manifest.json');
    if (existsSync(mPath)) {
      manifest = JSON.parse(readFileSync(mPath, 'utf8'));
      const replayTplDir = fileURLToPath(new URL('../templates/concept-replay', import.meta.url));
      for (const asset of ['index.html', 'replay.css', 'replay.js']) {
        const srcAsset = path.join(replayTplDir, asset);
        if (existsSync(srcAsset)) cpSync(srcAsset, path.join(dstReplays, asset));
      }
      if (stageFieldGlb !== false && /^[0-9a-f]{64}$/.test(manifest?.fieldCadSha256 || '')) {
        const sha = manifest.fieldCadSha256;
        const cacheRoot = process.env.FRC_FIELD_CACHE
          ? path.resolve(process.env.FRC_FIELD_CACHE)
          : path.join(os.homedir(), '.cache', 'frc-design-kernel', 'field-cache');
        const cachedGlb = path.join(cacheRoot, sha, 'viewer-field.glb');
        const siteRoot = path.basename(outAbs).toLowerCase() === 'concept' ? path.dirname(outAbs) : outAbs;
        const stagedGz = path.join(siteRoot, 'field-cache', sha, 'viewer-field.glb.gz');
        if (!existsSync(stagedGz) && existsSync(cachedGlb)) {
          mkdirSync(path.dirname(stagedGz), {recursive: true});
          const gz = gzipSync(readFileSync(cachedGlb), {level: 6});
          gz[4] = gz[5] = gz[6] = gz[7] = 0;
          gz[9] = 255;
          writeFileSync(stagedGz, gz);
        }
        if (existsSync(stagedGz)) {
          const relFieldGlb = path.posix.relative(dstReplays.replace(/\\/g, '/'), stagedGz.replace(/\\/g, '/'));
          if (manifest.fieldGlb !== relFieldGlb) {
            manifest.fieldGlb = relFieldGlb;
            writeFileSync(mPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
          }
        }
      }
    }
  }

  const allRuns = manifest.runs || [];
  const allMatchRuns = allRuns.filter(r => !isSoloReplayRun(r));
  const allSoloRuns = allRuns.filter(r => isSoloReplayRun(r));

  const primaryStudyIds = new Set();
  const parsedPrimaryStudies = studyFiles.map(sf => {
    const doc = JSON.parse(readFileSync(path.resolve(sf), 'utf8'));
    const sid = String(doc.comparison?.study || doc.study?.id || path.basename(sf, path.extname(sf))).trim();
    if (sid) primaryStudyIds.add(sid);
    return {file: sf, doc};
  });
  const soloStudyIds = new Set();
  const parsedSoloStudies = soloStudyFiles.map(ssf => {
    const doc = JSON.parse(readFileSync(path.resolve(ssf), 'utf8'));
    const sid = String(doc.comparison?.study || doc.study?.id || path.basename(ssf, path.extname(ssf))).trim();
    if (sid) soloStudyIds.add(sid);
    return {file: ssf, doc};
  });

  const parsedOpportunityStudies = opportunityStudyFiles.map((osf, idx) => {
    const doc = JSON.parse(readFileSync(path.resolve(osf), 'utf8'));
    const fileStem = path.basename(osf, path.extname(osf));
    const studyId = String(doc.comparison?.study || doc.study?.id || fileStem);
    const oppId = studyId.replace(/[^a-zA-Z0-9._-]+/g, '-');
    const oppTitle = String(doc.title || doc.study?.file?.split('/').pop()?.replace(/\.json$/i, '') || fileStem);
    return {
      idx,
      fileStem,
      doc,
      oppObj: {
        id: oppId,
        studyId,
        title: oppTitle,
        mode: doc.native?.mode || 'physics3d',
        side: doc.side || 'blue',
        qcPassed: doc.qcPassed ?? null,
        contexts: doc.contexts || [],
        rows: doc.ranking || [],
        cells: doc.comparison?.cells || [],
        summary: doc.summary || null,
        pageHref: null,
      },
    };
  });
  const oppStudyIds = new Set(parsedOpportunityStudies.flatMap(p => [p.oppObj.studyId, p.oppObj.id].filter(Boolean)));
  const oppMatchedRunIds = new Set(parsedOpportunityStudies.flatMap(p => matchOpportunityReplays(p.oppObj, allRuns).map(r => r.id)));
  const isOpportunityOnlyRun = r => (
    r?.studyId
      ? (oppStudyIds.has(r.studyId) && !primaryStudyIds.has(r.studyId) && !soloStudyIds.has(r.studyId))
      : oppMatchedRunIds.has(r?.id)
  );

  const matchRuns = allMatchRuns.filter(r => !isOpportunityOnlyRun(r) && !isKickoffPhaseRun(r));
  const soloRuns = allSoloRuns.filter(r => !isOpportunityOnlyRun(r) && !isKickoffPhaseRun(r));

  const capacityByConcept = discoverConceptCapacities({
    conceptsDir,
    searchRoots: [
      outAbs,
      replaysDir ? path.resolve(replaysDir) : null,
      studyFiles[0] ? path.dirname(path.resolve(studyFiles[0])) : null,
      soloStudyFiles[0] ? path.dirname(path.resolve(soloStudyFiles[0])) : null,
      selectionFile ? path.dirname(path.resolve(selectionFile)) : null,
    ],
  });
  const resolveCap = (row, cid, conceptId) => (
    extractStorageCapacity(row) ??
    capacityByConcept.get(cid) ??
    (conceptId ? capacityByConcept.get(conceptId) : null) ??
    null
  );

  const candMap = new Map();
  const meanAccum = new Map();
  const soloFoundationRank = {fail: 3, missing: 2, pass: 1};
  const mergeSoloFoundationStatus = (prev, next) => {
    if (!next) return prev ?? null;
    if (!prev) return next;
    return (soloFoundationRank[next] ?? 0) > (soloFoundationRank[prev] ?? 0) ? next : prev;
  };
  const statusInSoloFoundation = (sf, cid) => {
    if (!sf || typeof sf !== 'object') return null;
    if (Array.isArray(sf.failedCandidates) && sf.failedCandidates.includes(cid)) return 'fail';
    if (Array.isArray(sf.missingCandidates) && sf.missingCandidates.includes(cid)) return 'missing';
    if (Array.isArray(sf.coveredCandidates) && sf.coveredCandidates.includes(cid)) return 'pass';
    return 'missing';
  };
  if (parsedPrimaryStudies.length > 0) {
    for (const {doc} of parsedPrimaryStudies) {
      const sf = doc.soloFoundation && typeof doc.soloFoundation === 'object' ? doc.soloFoundation : null;
      for (const row of doc.ranking || []) {
        const sfStatus = statusInSoloFoundation(sf, row.id);
        const existing = candMap.get(row.id);
        if (!existing) {
          candMap.set(row.id, {
            id: row.id,
            name: row.id,
            concept: row.concept ?? row.id,
            rank: row.rank,
            meanMargin: row.meanMargin,
            worstMargin: row.worstMargin,
            massLbMax: row.costSignals?.massLbMax ?? null,
            storageCapacity: resolveCap(row, row.id, row.concept),
            soloFoundationStatus: sfStatus,
          });
          if (Number.isFinite(row.meanMargin)) {
            meanAccum.set(row.id, {sum: row.meanMargin, count: 1});
          }
        } else {
          existing.soloFoundationStatus = mergeSoloFoundationStatus(existing.soloFoundationStatus, sfStatus);
          if (Number.isFinite(row.rank)) {
            existing.rank = Number.isFinite(existing.rank) ? Math.min(existing.rank, row.rank) : row.rank;
          }
          if (Number.isFinite(row.worstMargin)) {
            existing.worstMargin = Number.isFinite(existing.worstMargin)
              ? Math.min(existing.worstMargin, row.worstMargin)
              : row.worstMargin;
          }
          if (Number.isFinite(row.meanMargin)) {
            const acc = meanAccum.get(row.id) ?? {sum: 0, count: 0};
            acc.sum += row.meanMargin;
            acc.count += 1;
            meanAccum.set(row.id, acc);
            existing.meanMargin = acc.sum / acc.count;
          }
          if (existing.massLbMax == null && row.costSignals?.massLbMax != null) {
            existing.massLbMax = row.costSignals.massLbMax;
          }
          if (existing.storageCapacity == null) {
            existing.storageCapacity = resolveCap(row, row.id, row.concept);
          }
        }
      }
    }
    if (studyFiles.length > 1) {
      const sorted = [...candMap.values()].sort((a, b) => {
        const aMean = Number.isFinite(a.meanMargin) ? a.meanMargin : -Infinity;
        const bMean = Number.isFinite(b.meanMargin) ? b.meanMargin : -Infinity;
        if (bMean !== aMean) return bMean - aMean;
        const aWorst = Number.isFinite(a.worstMargin) ? a.worstMargin : -Infinity;
        const bWorst = Number.isFinite(b.worstMargin) ? b.worstMargin : -Infinity;
        if (bWorst !== aWorst) return bWorst - aWorst;
        const aRank = Number.isFinite(a.rank) ? a.rank : Infinity;
        const bRank = Number.isFinite(b.rank) ? b.rank : Infinity;
        if (aRank !== bRank) return aRank - bRank;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      sorted.forEach((cand, idx) => {
        cand.rank = idx + 1;
      });
    }
    for (const run of matchRuns) {
      for (const c of run.candidates || []) {
        const existing = candMap.get(c.id);
        if (existing && existing.name === existing.id && typeof c.name === 'string' && c.name.trim() && c.name.trim() !== c.id) {
          existing.name = c.name.trim();
        }
      }
    }
  } else {
    for (const run of matchRuns) {
      for (const c of run.candidates || []) {
        if (!candMap.has(c.id)) {
          candMap.set(c.id, {id: c.id, name: c.name || c.id, concept: c.id, rank: null, meanMargin: null, worstMargin: null, massLbMax: null, storageCapacity: resolveCap(c, c.id, c.id)});
        }
      }
    }
  }

  const soloCandMap = new Map();
  if (parsedSoloStudies.length > 0) {
    for (const {doc} of parsedSoloStudies) {
      const rows = doc.ranking || doc.candidates || doc.results || [];
      for (const row of rows) {
        const cid = row.id || row.candidateId;
        if (!cid) continue;
        const meanScore = row.meanScore ?? row.meanBluePoints ?? row.meanMargin ?? null;
        const worstScore = row.worstScore ?? row.worstMargin ?? meanScore;
        const existing = soloCandMap.get(cid);
        if (!existing) {
          soloCandMap.set(cid, {
            id: cid,
            name: row.name || cid,
            concept: row.concept ?? cid,
            rank: row.rank ?? null,
            meanScore,
            worstScore,
            massLbMax: row.costSignals?.massLbMax ?? row.massLbMax ?? null,
            storageCapacity: resolveCap(row, cid, row.concept),
            qcPassed: row.qcPassed ?? row.matchQc?.passed ?? null,
            peakPitchDeg: numericPeakPitch(row.peakPitchDeg),
          });
        }
      }
    }
    const studySoloList = [...soloCandMap.values()];
    for (const run of soloRuns) {
      const runPitch = numericPeakPitch(run.peakPitchDeg);
      const matched = matchSoloRunCandidates(run, studySoloList);
      for (const entry of matched) {
        const sameCand = (run.candidates || []).find(c => c.id === entry.id);
        if (sameCand && entry.name === entry.id && typeof sameCand.name === 'string' && sameCand.name.trim() && sameCand.name.trim() !== sameCand.id) {
          entry.name = sameCand.name.trim();
        }
        if (entry.qcPassed == null && run.qcPassed != null) entry.qcPassed = run.qcPassed;
        if (entry.peakPitchDeg == null && runPitch != null) entry.peakPitchDeg = runPitch;
      }
    }
  } else {
    for (const run of soloRuns) {
      const runPitch = numericPeakPitch(run.peakPitchDeg);
      for (const c of run.candidates || []) {
        let entry = soloCandMap.get(c.id);
        if (!entry) {
          const pts = run.score?.blue ?? null;
          entry = {
            id: c.id,
            name: c.name || c.id,
            concept: c.id,
            rank: null,
            meanScore: pts,
            worstScore: pts,
            massLbMax: null,
            storageCapacity: resolveCap(c, c.id, c.id),
            qcPassed: run.qcPassed ?? null,
            peakPitchDeg: runPitch,
          };
          soloCandMap.set(c.id, entry);
        } else {
          if (entry.name === entry.id && typeof c.name === 'string' && c.name.trim() && c.name.trim() !== c.id) {
            entry.name = c.name.trim();
          }
          if (entry.qcPassed == null && run.qcPassed != null) entry.qcPassed = run.qcPassed;
          if (entry.peakPitchDeg == null && runPitch != null) entry.peakPitchDeg = runPitch;
        }
      }
    }
  }
  const soloCandidates = [...soloCandMap.values()].sort((a, b) => {
    const as = Number.isFinite(a.meanScore) ? a.meanScore : -Infinity;
    const bs = Number.isFinite(b.meanScore) ? b.meanScore : -Infinity;
    if (bs !== as) return bs - as;
    return (a.rank ?? 999) - (b.rank ?? 999) || String(a.id).localeCompare(String(b.id));
  });
  soloCandidates.forEach((c, i) => {
    if (c.rank == null) c.rank = i + 1;
  });

  const copiedStudies = [];
  const studiesOut = path.join(outAbs, 'studies');
  if (studyPages.length || soloStudyPages.length || opportunityStudyPages.length || soloStudyFiles.length || opportunityStudyFiles.length || soloRuns.length) {
    mkdirSync(studiesOut, {recursive: true});
  }
  for (const sp of [...studyPages, ...soloStudyPages, ...opportunityStudyPages]) {
    const abs = path.resolve(sp);
    const base = path.basename(abs);
    const outPath = path.join(studiesOut, base);
    const sibJson = abs.replace(/\.html$/i, '.json');
    let rendered = false;
    if (sibJson !== abs && existsSync(sibJson)) {
      try {
        const jsonDoc = JSON.parse(readFileSync(sibJson, 'utf8'));
        if (jsonDoc?.schema === 'agent-frc/concept-results@1') {
          writeFileSync(outPath, resultsPage(jsonDoc, {backHref: '../index.html'}), 'utf8');
          rendered = true;
        }
      } catch { /* fall back to copying the existing HTML page */ }
    }
    if (!rendered) cpSync(abs, outPath);
    copiedStudies.push({label: base.replace(/\.html$/i, ''), href: `studies/${base}`, stem: base.replace(/\.html$/i, '')});
  }

  const opportunityStudies = [];
  for (const {idx, fileStem, oppObj} of parsedOpportunityStudies) {
    const oppId = oppObj.id;
    const oppTitle = oppObj.title;
    const explicitPage = opportunityStudyPages[idx]
      ? `studies/${path.basename(opportunityStudyPages[idx])}`
      : copiedStudies.find(s => s.stem === fileStem || s.stem === oppId || s.stem.includes(fileStem))?.href ?? null;
    if (explicitPage) {
      oppObj.pageHref = explicitPage;
    } else {
      const oppFileName = `opp-${fileStem}.html`;
      writeFileSync(path.join(studiesOut, oppFileName), renderOpportunityStudyPageHtml({
        study: oppObj,
        seasonLabel: manifest.seasonLabel || 'Conceptual design',
        allRuns,
      }), 'utf8');
      oppObj.pageHref = `studies/${oppFileName}`;
      copiedStudies.push({label: oppTitle, href: oppObj.pageHref, stem: `opp-${fileStem}`});
    }
    opportunityStudies.push(oppObj);
  }

  let soloStudyHref = copiedStudies.find(s => /solo/i.test(s.href))?.href ?? null;
  if (!soloStudyHref && (soloStudyFiles.length > 0 || soloRuns.length > 0)) {
    const soloPagePath = path.join(studiesOut, 'solo-scoring.html');
    writeFileSync(soloPagePath, renderSoloStudyPageHtml({
      title: 'Solo Bot Scoring Study',
      seasonLabel: manifest.seasonLabel || 'Conceptual design',
      soloCandidates,
      soloRuns,
    }), 'utf8');
    soloStudyHref = 'studies/solo-scoring.html';
    copiedStudies.push({label: 'solo-scoring', href: soloStudyHref});
  }

  let soloExpectation = null;
  if (soloExpectationFile && existsSync(path.resolve(soloExpectationFile))) {
    soloExpectation = JSON.parse(readFileSync(path.resolve(soloExpectationFile), 'utf8'));
  } else {
    soloExpectation = synthesizeSoloExpectation({
      manifestRuns: allRuns.filter(r => !isKickoffPhaseRun(r)),
      soloStudies: parsedSoloStudies.map(p => p.doc),
      opportunityStudies: parsedOpportunityStudies.map(p => p.doc),
    });
  }

  const kickoffState = loadKickoffCheckpoints({
    kickoffDir,
    motionCatalogFile,
    motionScopeFile,
    motionNarrativesFile,
    archetypesFile,
    metaReportFile,
    roleSelectionFile,
    candidatePoolFile,
    selectionFile,
  });

  let selection = null;
  if (selectionFile && existsSync(path.resolve(selectionFile))) {
    selection = JSON.parse(readFileSync(path.resolve(selectionFile), 'utf8'));
  } else if (kickoffState.selection) {
    selection = kickoffState.selection;
  }

  let resolvedPrelimHref = preliminaryHref;
  let resolvedPrelimSummary = preliminarySummary;
  const localPrelimIndex = path.join(outAbs, 'preliminary-design', 'releases.json');
  if (!resolvedPrelimHref && existsSync(localPrelimIndex)) {
    resolvedPrelimHref = 'preliminary-design/index.html';
    if (!resolvedPrelimSummary) {
      try {
        const pIdx = JSON.parse(readFileSync(localPrelimIndex, 'utf8'));
        const cur = pIdx.current;
        if (cur) {
          const major = String(cur).split('.')[0];
          const arch = pIdx.designs?.[major]?.name;
          const st = pIdx.designStatus?.[cur] ?? 'in-progress';
          resolvedPrelimSummary = `Preliminary design staged: ${arch ? arch + ' ' : ''}${cur} (${st}).`;
        }
      } catch { /* ignore unreadable index */ }
    }
  }

  const hasReplays = kickoffState.hasAnyCheckpoints
    ? Boolean(replaysDir && existsSync(path.join(outAbs, 'replays', 'index.html')))
    : true;
  const rawSeasonLabel = manifest.seasonLabel && !/rough-cut/i.test(manifest.seasonLabel) ? manifest.seasonLabel : null;
  const seasonLabel = (rawSeasonLabel && rawSeasonLabel !== 'Conceptual design')
    ? rawSeasonLabel
    : (kickoffState.motionCatalog?.season ? `Season ${kickoffState.motionCatalog.season}` : (manifest.seasonLabel || 'Conceptual design'));

  const coLeaderStudies = parsedPrimaryStudies
    .filter(({doc}) => doc?.leaderSeparatedFromRunnerUp === false)
    .map(({file, doc}) => ({
      title: doc.title || doc.comparison?.study || doc.study?.id || path.basename(file, path.extname(file)),
      leader: doc.leader ?? null,
      coLeaders: computeCoLeaders(doc),
    }));

  const siteRootForRules = path.basename(outAbs).toLowerCase() === 'concept' ? path.dirname(outAbs) : outAbs;
  const rulesOutDir = path.join(siteRootForRules, 'rules');
  const rulesIndexAbs = path.join(rulesOutDir, 'index.html');
  if (rulesBrowser !== false) {
    const resolvedKickoffDir = kickoffDir ? path.resolve(kickoffDir) : discoverKickoffDirForShowcase(outAbs);
    const gameSelAbs = resolvedKickoffDir ? path.join(resolvedKickoffDir, 'game-selection.json') : null;
    if (gameSelAbs && existsSync(gameSelAbs)) {
      try {
        buildRulesShowcase({
          fromKickoff: gameSelAbs,
          outDir: rulesOutDir,
          cwd: path.dirname(resolvedKickoffDir),
        });
      } catch (err) {
        process.stderr.write(`concept-showcase: skipped Game Rules Browser generation (${err.message})\n`);
      }
    }
  }
  const rulesHref = existsSync(rulesIndexAbs)
    ? path.posix.relative(outAbs.replace(/\\/g, '/'), rulesIndexAbs.replace(/\\/g, '/'))
    : null;
  const scrimmageIndexAbs = path.join(siteRootForRules, 'scrimmage', 'index.html');
  const scrimmageHref = existsSync(scrimmageIndexAbs)
    ? path.posix.relative(outAbs.replace(/\\/g, '/'), scrimmageIndexAbs.replace(/\\/g, '/'))
    : null;

  const html = renderConceptShowcaseHtml({
    title,
    seasonLabel,
    candidates: [...candMap.values()],
    runs: matchRuns,
    soloCandidates,
    soloRuns,
    allRuns,
    soloStudyHref,
    soloExpectation,
    opportunityStudies,
    coLeaderStudies,
    studies: copiedStudies,
    selection,
    preliminaryHref: resolvedPrelimHref,
    preliminarySummary: resolvedPrelimSummary,
    rulesHref,
    scrimmageHref,
    kickoffState,
    hasReplays,
  });
  const indexPath = path.join(outAbs, 'index.html');
  writeFileSync(indexPath, html, 'utf8');
  return {
    outDir: outAbs,
    indexPath,
    candidateCount: candMap.size,
    runCount: matchRuns.length,
    soloCandidateCount: soloCandidates.length,
    soloRunCount: soloRuns.length,
    opportunityStudyCount: opportunityStudies.length,
    hasSelection: Boolean(selection),
    hasKickoffCheckpoints: kickoffState.hasAnyCheckpoints,
    checkpointStatuses: Object.fromEntries(kickoffState.steps.map(s => [s.id, s.status])),
  };
}

function parseArgs(argv) {
  const opts = {studyFiles: [], soloStudyFiles: [], opportunityStudyFiles: [], studyPages: [], soloStudyPages: [], opportunityStudyPages: []};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return {help: true};
    if (a === '--replays') opts.replaysDir = argv[++i];
    else if (a === '--concepts-dir') opts.conceptsDir = argv[++i];
    else if (a === '--kickoff-dir') opts.kickoffDir = argv[++i];
    else if (a === '--motion-catalog') opts.motionCatalogFile = argv[++i];
    else if (a === '--motion-scope') opts.motionScopeFile = argv[++i];
    else if (a === '--motion-narratives') opts.motionNarrativesFile = argv[++i];
    else if (a === '--archetypes') opts.archetypesFile = argv[++i];
    else if (a === '--meta-report') opts.metaReportFile = argv[++i];
    else if (a === '--role-selection') opts.roleSelectionFile = argv[++i];
    else if (a === '--candidate-pool') opts.candidatePoolFile = argv[++i];
    else if (a === '--study') opts.studyFiles.push(argv[++i]);
    else if (a === '--solo-study') opts.soloStudyFiles.push(argv[++i]);
    else if (a === '--opportunity-study') opts.opportunityStudyFiles.push(argv[++i]);
    else if (a === '--study-page') opts.studyPages.push(argv[++i]);
    else if (a === '--solo-study-page') opts.soloStudyPages.push(argv[++i]);
    else if (a === '--opportunity-study-page') opts.opportunityStudyPages.push(argv[++i]);
    else if (a === '--solo-expectation') opts.soloExpectationFile = argv[++i];
    else if (a === '--selection') opts.selectionFile = argv[++i];
    else if (a === '--preliminary-href') opts.preliminaryHref = argv[++i];
    else if (a === '--preliminary-summary') opts.preliminarySummary = argv[++i];
    else if (a === '--title') opts.title = argv[++i];
    else if (a === '--no-stage-field-glb') opts.stageFieldGlb = false;
    else if (a === '--no-rules-browser') opts.rulesBrowser = false;
    else if (a === '--out') opts.outDir = argv[++i];
    else throw Error('Unknown argument: ' + a);
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const usage =
    'Usage: node scripts/concept-showcase.mjs [--replays DIR] [--kickoff-dir DIR] --out DIR [--no-stage-field-glb] [--motion-catalog FILE] [--motion-scope FILE] [--motion-narratives FILE] [--archetypes FILE] [--meta-report FILE] [--role-selection FILE] [--candidate-pool FILE] [--study RESULTS.json]... [--solo-study RESULTS.json]... [--opportunity-study RESULTS.json]... [--study-page RESULTS.html]... [--selection kickoff/concept-selection.json] [--title TEXT]';
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(usage);
      process.exitCode = 0;
    } else {
      const res = buildConceptShowcase(opts);
      console.log(JSON.stringify(res, null, 2));
    }
  } catch (error) {
    console.error('concept-showcase: ' + error.message);
    process.exitCode = 2;
  }
}
