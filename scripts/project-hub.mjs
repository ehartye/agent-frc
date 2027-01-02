#!/usr/bin/env node
// Multi-phase Project Hub generator for Agent FRC.
// Inspects present published phases under siteDir (concept, preliminary-design, detailed-design),
// reads optional kickoff/contract/return metadata without requiring phase-contracts.mjs,
// writes <siteDir>/phases.json (agent-frc/project-phases@1), and renders <siteDir>/index.html
// using the shared Pit Control Deck UI Kit so published-content.mjs reports 0 unlinked files.
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  BRAND_ICON,
  BRAND_MARK,
  esc,
  inlineThemeFonts,
  PIT_BASE_CSS,
  PIT_PHASE_SWITCHER_CSS,
  PIT_PILLS_CSS,
  renderBotNicknameBadge,
  renderPhaseSwitcherHtml,
  renderPill,
} from './ui/pit-deck-kit.mjs';
import {writeJsonAtomicLf} from './ui/workbench-core.mjs';

export const PROJECT_PHASES_SCHEMA = 'agent-frc/project-phases@1';

const HUB_STYLE = `
.hub-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr));gap:16px;margin-top:1rem}
.hub-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--navy);border-radius:4px;padding:16px 18px;display:flex;flex-direction:column;gap:10px;box-shadow:0 2px 10px rgba(15,36,71,.05)}
.hub-card[data-phase="concept"]{border-top-color:var(--blue)}
.hub-card[data-phase="scrimmage"]{border-top-color:#c96d27}
.hub-card[data-phase="rules"]{border-top-color:#3b6b94}
.hub-card[data-phase="preliminary"]{border-top-color:var(--accent)}
.hub-card[data-phase="detailed"]{border-top-color:var(--good)}
.hub-card-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
.hub-card-pills{display:flex;flex-wrap:wrap;gap:6px}
.hub-meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:8px;padding:8px 0;border-top:1px solid #e4ecef;border-bottom:1px solid #e4ecef;margin:0}
.hub-meta div{display:flex;flex-direction:column}
.hub-meta dt{font:600 .66rem var(--mono);color:var(--muted);text-transform:uppercase}
.hub-meta dd{margin:2px 0 0;font:700 .94rem var(--mono);color:var(--ink)}
.hub-footer{margin-top:2rem;padding-top:1rem;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;font:500 .8rem var(--mono);color:var(--muted)}
.hub-footer a{color:var(--navy);font-weight:700;text-decoration:none}
.hub-footer a:hover{text-decoration:underline}
`;

function safeReadJson(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    const raw = readFileSync(filePath);
    const sha256 = createHash('sha256').update(raw).digest('hex');
    const doc = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
    return {file: filePath, sha256, doc};
  } catch {
    return null;
  }
}

function findFirstJson(projectRoot, relPaths) {
  for (const rel of relPaths) {
    const abs = path.join(projectRoot, rel);
    const loaded = safeReadJson(abs);
    if (loaded) return loaded;
  }
  return null;
}

function loadReturns(projectRoot) {
  const dirs = [
    path.join(projectRoot, 'contracts', 'returns'),
    path.join(projectRoot, 'returns'),
  ];
  const returns = [];
  for (const dir of dirs) {
    const st = statSync(dir, {throwIfNoEntry: false});
    if (!st || !st.isDirectory()) continue;
    let entries = [];
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      const loaded = safeReadJson(path.join(dir, ent.name));
      if (loaded?.doc && typeof loaded.doc === 'object') {
        returns.push(loaded.doc);
      }
    }
  }
  return returns;
}

function hasOpenReturnFor(returns, phaseId) {
  const aliases = {
    concept: ['concept', 'kickoff', 'conceptual'],
    preliminary: ['preliminary', 'preliminary-design', 'prelim'],
    detailed: ['detailed', 'detailed-design'],
  }[phaseId] || [phaseId];
  return returns.some(r => {
    const status = String(r.status || 'open').trim().toLowerCase();
    if (status === 'closed' || status === 'resolved' || status === 'withdrawn') return false;
    const targets = [r.targetPhase, r.toPhase, r.fromPhase, r.phase].map(v => String(v || '').trim().toLowerCase());
    return targets.some(t => aliases.includes(t));
  });
}

function extractHashRef(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (typeof obj.sha256 === 'string' && obj.sha256.trim()) return obj.sha256.trim().toLowerCase();
  if (typeof obj.handoffSha256 === 'string' && obj.handoffSha256.trim()) return obj.handoffSha256.trim().toLowerCase();
  if (typeof obj.upstreamSha256 === 'string' && obj.upstreamSha256.trim()) return obj.upstreamSha256.trim().toLowerCase();
  return null;
}

function findLatestConceptHandoff(projectRoot) {
  const direct = findFirstJson(projectRoot, [
    'contracts/concept-handoff.json',
    'kickoff/concept-handoff.json',
  ]);
  if (direct) return direct;
  const handoffsDir = path.join(projectRoot, 'kickoff', 'handoffs');
  const st = statSync(handoffsDir, {throwIfNoEntry: false});
  if (!st || !st.isDirectory()) return null;
  const selection = safeReadJson(path.join(projectRoot, 'kickoff', 'concept-selection.json'));
  const selectedId = typeof selection?.doc?.selected === 'string' ? selection.doc.selected.trim() : null;
  const entries = [];
  let names = [];
  try { names = readdirSync(handoffsDir).sort(); } catch { return null; }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const loaded = safeReadJson(path.join(handoffsDir, name));
    if (loaded?.doc?.schema === 'agent-frc/concept-handoff@1') entries.push(loaded);
  }
  if (!entries.length) return null;
  if (selectedId) {
    const matched = entries
      .filter(e => e.doc?.origin?.candidateId === selectedId)
      .sort((a, b) => String(b.doc?.createdAt || '').localeCompare(String(a.doc?.createdAt || '')));
    if (matched.length) return matched[0];
  }
  return entries.sort((a, b) => String(b.doc?.createdAt || '').localeCompare(String(a.doc?.createdAt || '')))[0];
}

function findActivePreliminaryHandoffs(projectRoot, siteAbs) {
  const directPrelim = findFirstJson(projectRoot, [
    'contracts/preliminary-handoff.json',
    'cad/preliminary-design/preliminary-handoff.json',
  ]);
  const releases = safeReadJson(path.join(siteAbs, 'preliminary-design', 'releases.json'));
  const info = summarizeDesignIndex(releases?.doc, 'releases');
  let activeId = info.activeId;
  if (!activeId) {
    const relDir = path.join(projectRoot, 'cad', 'preliminary-design', 'releases');
    if (existsSync(relDir)) {
      const dirs = readdirSync(relDir, {withFileTypes: true})
        .filter(d => d.isDirectory())
        .map(d => d.name)
        .sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
      activeId = dirs.at(-1) ?? null;
    }
  }
  const prelimHandoff = directPrelim ?? (activeId
    ? findFirstJson(projectRoot, [
        path.join('cad', 'preliminary-design', 'releases', activeId, 'preliminary-handoff.json'),
        path.join(path.relative(projectRoot, siteAbs), 'preliminary-design', 'releases', activeId, 'preliminary-handoff.json'),
      ])
    : null);
  const prelimConceptHandoff = activeId
    ? findFirstJson(projectRoot, [
        path.join('cad', 'preliminary-design', 'releases', activeId, 'concept-handoff.json'),
        path.join(path.relative(projectRoot, siteAbs), 'preliminary-design', 'releases', activeId, 'concept-handoff.json'),
      ])
    : null;
  return {prelimHandoff, prelimConceptHandoff};
}

function findActiveDetailedHandoffs(projectRoot, siteAbs) {
  const designs = safeReadJson(path.join(siteAbs, 'detailed-design', 'designs.json'));
  const info = summarizeDesignIndex(designs?.doc, 'designs');
  let activeId = info.activeId;
  if (!activeId) {
    const detDir = path.join(projectRoot, 'cad', 'detailed-design', 'designs');
    if (existsSync(detDir)) {
      const dirs = readdirSync(detDir, {withFileTypes: true})
        .filter(d => d.isDirectory())
        .map(d => d.name)
        .sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
      activeId = dirs.at(-1) ?? null;
    }
  }
  const detailedPrelimHandoff = activeId
    ? findFirstJson(projectRoot, [
        path.join('cad', 'detailed-design', 'designs', activeId, 'preliminary-handoff.json'),
        path.join(path.relative(projectRoot, siteAbs), 'detailed-design', 'designs', activeId, 'preliminary-handoff.json'),
      ])
    : null;
  return {detailedPrelimHandoff};
}

function inspectScrimmagePhase(projectRoot, siteAbs) {
  const indexAbs = path.join(siteAbs, 'scrimmage', 'index.html');
  if (!existsSync(indexAbs)) return null;
  const results = (
    safeReadJson(path.join(projectRoot, 'kickoff', 'scrimmage', 'scrimmage-results.json'))
    ?? safeReadJson(path.join(siteAbs, 'scrimmage', 'scrimmage-results.json'))
  )?.doc ?? null;
  const roster = Array.isArray(results?.roster) ? results.roster : [];
  const ranked = roster.filter(r => Number.isFinite(r?.rank)).sort((a, b) => a.rank - b.rank);
  const leader = ranked[0] ?? null;
  const count = roster.length;
  const replayMode = results?.replay?.available ? String(results.replay.mode || 'replay') : null;
  const summary = leader
    ? `Leader: ${leader.nickname ? `“${leader.nickname}”` : leader.origId} (${leader.teamName || leader.label}) across ${count} competing bot${count === 1 ? '' : 's'}${replayMode ? ` · 3v3 ${replayMode} showdown ready` : ''}.`
    : `${count ? `${count} competing bot${count === 1 ? '' : 's'}` : 'Multi-branch concept scrimmage leaderboard'} and 3v3 showdown viewer.`;
  return {
    id: 'scrimmage',
    label: 'Scrimmage',
    title: 'Concept Scrimmage',
    href: 'scrimmage/index.html',
    present: true,
    version: count > 0 ? `${count} bots` : 'Arena',
    status: 'effective',
    statusLabel: 'SCRIMMAGE',
    syncState: 'Standalone',
    summary,
    ...(leader?.namespacedId ? {selectedId: leader.namespacedId} : {}),
    ...(leader?.nickname ? {selectedNickname: leader.nickname} : {}),
  };
}

function inspectRulesPhase(siteAbs) {
  const indexAbs = path.join(siteAbs, 'rules', 'index.html');
  if (!existsSync(indexAbs)) return null;
  const modelDoc = safeReadJson(path.join(siteAbs, 'rules', 'rules-model.json'))?.doc ?? null;
  const year = modelDoc?.game?.year ?? modelDoc?.season ?? null;
  const docsN = Array.isArray(modelDoc?.documents) ? modelDoc.documents.length : 0;
  const entryCount = modelDoc?.counts
    ? Object.entries(modelDoc.counts)
        .filter(([k]) => !['documents', 'sources'].includes(k))
        .reduce((acc, [, v]) => acc + (Number.isFinite(Number(v)) ? Number(v) : 0), 0)
    : null;
  const summary = modelDoc
    ? `${entryCount ?? 'Structured'} rule entries across ${docsN} official document${docsN === 1 ? '' : 's'} with verbatim quotes and outbound PDF links.`
    : 'Searchable model-native official rules reference with deep links and PDF citations.';
  return {
    id: 'rules',
    label: 'Game Rules',
    title: 'Game Rules Browser',
    href: 'rules/index.html',
    present: true,
    version: year ? String(year) : 'Rules',
    status: 'effective',
    statusLabel: 'OFFICIAL',
    syncState: 'Standalone',
    summary,
  };
}

function inspectConceptPhase(projectRoot, siteAbs, returns, conceptHandoff) {
  const indexAbs = path.join(siteAbs, 'concept', 'index.html');
  const present = existsSync(indexAbs);
  if (!present) return null;

  const kickoffDir = path.join(projectRoot, 'kickoff');
  const selection = safeReadJson(path.join(kickoffDir, 'concept-selection.json'));
  const nicknamesDoc = safeReadJson(path.join(kickoffDir, 'bot-nicknames.json'))?.doc;
  const nicknameMap = nicknamesDoc?.nicknames && typeof nicknamesDoc.nicknames === 'object' ? nicknamesDoc.nicknames : {};
  const pool = safeReadJson(path.join(kickoffDir, 'candidate-pool.json'));
  const role = safeReadJson(path.join(kickoffDir, 'role-selection.json'));
  const archetypes = safeReadJson(path.join(kickoffDir, 'archetype-approval.json'));
  const scope = safeReadJson(path.join(kickoffDir, 'motion-scope.json'));
  const catalog = safeReadJson(path.join(kickoffDir, 'motions-catalog.json'));

  let version = 'CP1';
  let status = 'in-progress';
  let statusLabel = 'IN PROGRESS';
  let summary = 'Kickoff motion scoping and concept exploration.';

  let selectedId = null;
  let selectedNickname = null;
  if (selection?.doc) {
    version = 'CP4';
    const selStatus = String(selection.doc.status || 'approved').toLowerCase();
    status = selStatus === 'approved' ? 'approved' : 'in-progress';
    statusLabel = status === 'approved' ? 'SELECTED' : 'IN REVIEW';
    const chosen = selection.doc.selected || selection.doc.candidate || selection.doc.role || '';
    selectedId = chosen ? String(chosen).trim() : null;
    if (selectedId && typeof nicknameMap[selectedId] === 'string' && nicknameMap[selectedId].trim()) {
      selectedNickname = nicknameMap[selectedId].trim();
    }
    summary = chosen
      ? `Selected concept: ${chosen}.`
      : 'Tournament complete and concept selection recorded.';
  } else if (pool?.doc) {
    version = 'CP3b';
    const n = Array.isArray(pool.doc.candidates) ? pool.doc.candidates.length : 0;
    summary = `${n} candidate concept${n === 1 ? '' : 's'} screened for tournament evaluation.`;
  } else if (role?.doc) {
    version = 'CP3a';
    summary = `Primary alliance role committed: ${role.doc.role || role.doc.title || 'recorded'}.`;
  } else if (archetypes?.doc) {
    version = 'CP2';
    summary = 'Motion sensitivity curves and simulation archetype roster active.';
  } else if (scope?.doc || catalog?.doc) {
    version = 'CP1';
    summary = 'Rules motion catalog and scoping decisions active.';
  }

  let syncState = 'Standalone';
  if (hasOpenReturnFor(returns, 'concept')) {
    syncState = 'Return Open';
  } else if (conceptHandoff?.doc) {
    const mode = String(conceptHandoff.doc?.origin?.mode || '').toLowerCase();
    const handoffSrcSha = extractHashRef(conceptHandoff.doc.sourceSelection) || extractHashRef(conceptHandoff.doc.upstream);
    if (mode === 'standalone') {
      syncState = 'Standalone';
    } else if (handoffSrcSha && selection?.sha256 && handoffSrcSha !== selection.sha256) {
      syncState = 'Upstream Advanced';
    } else {
      syncState = 'Synced';
    }
  }

  return {
    id: 'concept',
    label: 'Concept',
    title: 'Conceptual Design',
    href: 'concept/index.html',
    present: true,
    version,
    status,
    statusLabel,
    syncState,
    summary,
    ...(selectedId ? {selectedId} : {}),
    ...(selectedNickname ? {selectedNickname} : {}),
  };
}

function summarizeDesignIndex(doc, listKey) {
  const ids = Array.isArray(doc?.[listKey]) ? doc[listKey].filter(v => typeof v === 'string') : [];
  const statusMap = (doc?.designStatus && typeof doc.designStatus === 'object') ? doc.designStatus : {};
  const activeIds = ids.filter(id => statusMap[id] !== 'withdrawn');
  const effectiveIds = activeIds.filter(id => statusMap[id] === 'effective');
  const latestEffective = effectiveIds.length ? effectiveIds[effectiveIds.length - 1] : null;
  const latestActive = activeIds.length ? activeIds[activeIds.length - 1] : (ids[ids.length - 1] || null);
  const activeId = latestEffective || latestActive || null;
  const status = latestEffective ? 'effective' : (activeId ? String(statusMap[activeId] || 'in-progress') : 'in-progress');
  return {ids, activeIds, effectiveIds, activeId, status};
}

function inspectPreliminaryPhase(projectRoot, siteAbs, returns, conceptHandoff, prelimHandoff, prelimConceptHandoff = null) {
  const indexAbs = path.join(siteAbs, 'preliminary-design', 'index.html');
  const releasesAbs = path.join(siteAbs, 'preliminary-design', 'releases.json');
  const releases = safeReadJson(releasesAbs);
  if (!existsSync(indexAbs) && !releases) return null;

  const info = summarizeDesignIndex(releases?.doc, 'releases');
  const version = info.activeId || 'Draft';
  const status = info.status;
  const statusLabel = status.toUpperCase();
  const count = info.activeIds.length;
  const summary = count > 0
    ? `${count} published preliminary release${count === 1 ? '' : 's'} (active: ${version}).`
    : 'Preliminary layout, packaging, and physics review workbench.';

  let syncState = 'Standalone';
  const isStandalone = String(prelimConceptHandoff?.doc?.origin?.mode || '').toLowerCase() === 'standalone'
    || String(prelimHandoff?.doc?.origin?.mode || '').toLowerCase() === 'standalone';
  if (hasOpenReturnFor(returns, 'preliminary')) {
    syncState = 'Return Open';
  } else if (isStandalone) {
    syncState = 'Standalone';
  } else if (conceptHandoff) {
    const pinnedSha =
      extractHashRef(prelimHandoff?.doc?.upstreamConceptHandoff) ||
      extractHashRef(prelimHandoff?.doc?.upstream) ||
      extractHashRef(releases?.doc?.conceptHandoff);
    const pinnedId =
      (typeof prelimHandoff?.doc?.origin?.upstreamConceptHandoffId === 'string' && prelimHandoff.doc.origin.upstreamConceptHandoffId.trim()) ||
      (typeof prelimConceptHandoff?.doc?.handoffId === 'string' && prelimConceptHandoff.doc.handoffId.trim()) ||
      null;
    const latestId = typeof conceptHandoff.doc?.handoffId === 'string' ? conceptHandoff.doc.handoffId.trim() : null;
    if (pinnedSha) {
      syncState = pinnedSha !== conceptHandoff.sha256 ? 'Upstream Advanced' : 'Synced';
    } else if (pinnedId && latestId) {
      syncState = pinnedId !== latestId ? 'Upstream Advanced' : 'Synced';
    } else if (prelimHandoff) {
      syncState = 'Synced';
    }
  }

  return {
    id: 'preliminary',
    label: 'Preliminary',
    title: 'Preliminary Design',
    href: existsSync(indexAbs) ? 'preliminary-design/index.html' : 'preliminary-design/releases.json',
    present: true,
    version,
    status,
    statusLabel,
    syncState,
    summary,
    count,
  };
}

function inspectDetailedPhase(projectRoot, siteAbs, returns, prelimHandoff, detailedPrelimHandoff = null) {
  const indexAbs = path.join(siteAbs, 'detailed-design', 'index.html');
  const designsAbs = path.join(siteAbs, 'detailed-design', 'designs.json');
  const designs = safeReadJson(designsAbs);
  if (!existsSync(indexAbs) && !designs) return null;

  const info = summarizeDesignIndex(designs?.doc, 'designs');
  const version = info.activeId || 'Draft';
  const status = info.status;
  const statusLabel = status.toUpperCase();
  const count = info.activeIds.length;
  const summary = count > 0
    ? `${count} published detailed design${count === 1 ? '' : 's'} (active: ${version}).`
    : 'Detailed CAD assembly, mechanical-readiness, and release workbench.';

  let syncState = 'Standalone';
  if (hasOpenReturnFor(returns, 'detailed')) {
    syncState = 'Return Open';
  } else if (String(detailedPrelimHandoff?.doc?.origin?.mode || '').toLowerCase() === 'standalone') {
    syncState = 'Standalone';
  } else if (prelimHandoff) {
    const pinnedSha =
      extractHashRef(designs?.doc?.preliminaryHandoff) ||
      extractHashRef(designs?.doc?.upstream);
    const pinnedId = typeof detailedPrelimHandoff?.doc?.handoffId === 'string' ? detailedPrelimHandoff.doc.handoffId.trim() : null;
    const latestId = typeof prelimHandoff.doc?.handoffId === 'string' ? prelimHandoff.doc.handoffId.trim() : null;
    if (pinnedSha) {
      syncState = pinnedSha !== prelimHandoff.sha256 ? 'Upstream Advanced' : 'Synced';
    } else if (pinnedId && latestId) {
      syncState = pinnedId !== latestId ? 'Upstream Advanced' : 'Synced';
    } else {
      syncState = 'Synced';
    }
  }

  return {
    id: 'detailed',
    label: 'Detailed',
    title: 'Detailed Design',
    href: existsSync(indexAbs) ? 'detailed-design/index.html' : 'detailed-design/designs.json',
    present: true,
    version,
    status,
    statusLabel,
    syncState,
    summary,
    count,
  };
}

function syncTone(syncState) {
  const s = String(syncState || '').trim().toLowerCase();
  if (s === 'synced') return 'synced';
  if (s === 'upstream advanced') return 'upstream-advanced';
  if (s === 'return open') return 'return-open';
  return 'standalone';
}

function statusTone(status) {
  const s = String(status || '').trim().toLowerCase();
  if (s === 'approved' || s === 'effective') return s;
  if (s === 'in-progress' || s === 'exploratory') return s;
  if (s === 'stale' || s === 'withdrawn') return s;
  if (s === 'superseded') return 'superseded';
  return 'upcoming';
}

export function renderProjectHubHtml({
  title = 'Robot Engineering Hub',
  subtitle = 'Unified Pit Control Deck linking published Conceptual, Preliminary, and Detailed design phases.',
  phases = [],
  phasesJsonHref = './phases.json',
} = {}) {
  const present = phases.filter(p => p && p.present !== false);
  const switcherHtml = renderPhaseSwitcherHtml({
    activePhase: 'hub',
    phases: present,
    basePath: './',
    alwaysShow: present.length >= 2,
  });

  const cardsHtml = present.length
    ? present.map(p => `<article class="hub-card" data-phase="${esc(p.id)}">
        <div class="hub-card-head">
          <div>
            <p class="eyebrow">${esc(p.label)} Phase</p>
            <h3>${esc(p.title || p.label)}</h3>
          </div>
          <div class="hub-card-pills">
            ${renderPill(p.statusLabel || p.status || 'ACTIVE', statusTone(p.status))}
            ${renderPill(p.syncState || 'Standalone', syncTone(p.syncState), {'data-sync-badge': 'true'})}
          </div>
        </div>
        <p class="muted" style="margin:0">${esc(p.summary || '')}${p.selectedId ? renderBotNicknameBadge(p.selectedId, p.selectedNickname || null) : ''}</p>
        <dl class="hub-meta">
          <div><dt>Active</dt><dd>${esc(p.version || '—')}</dd></div>
          <div><dt>Contract Sync</dt><dd>${esc(p.syncState || 'Standalone')}</dd></div>
        </dl>
        <div class="cta-row" style="margin-top:auto">
          <a class="cta" href="${esc(`./${p.href.replace(/^\.\//, '')}`)}">Open ${esc(p.title || p.label)}</a>
        </div>
      </article>`).join('\n')
    : `<section class="status-banner">
        <div>
          <span class="status-pill">NO PUBLISHED PHASES YET</span>
          <p style="margin:.4rem 0 0">Build a conceptual showcase, preliminary release, or detailed design showcase under this site directory to populate the Project Hub.</p>
        </div>
      </section>`;

  const bannerText = present.length === 1
    ? `Standalone ${present[0].title} publication active.`
    : present.length > 1
      ? `${present.length} engineering phases published with non-blocking contract sync visibility.`
      : 'Awaiting first published engineering phase.';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#0f2447">
  ${BRAND_ICON}
  <title>${esc(title)} · Agent FRC</title>
  <style>${inlineThemeFonts()}${PIT_BASE_CSS}${PIT_PILLS_CSS}${PIT_PHASE_SWITCHER_CSS}${HUB_STYLE}</style>
</head>
<body>
  <header class="site-header">
    <div class="site-bar">
      <span class="site-brand">${BRAND_MARK}Agent FRC</span>
      <div class="site-bar-right">
        <span class="site-context">Pit Control Deck · Project Hub</span>
      </div>
    </div>
    ${switcherHtml}
  </header>
  <main>
    <p class="eyebrow">Multi-Phase Engineering Workbench</p>
    <h1>${esc(title)}</h1>
    <p class="lead">${esc(subtitle)}</p>
    <section class="status-banner" id="hub-status">
      <div>
        <span class="status-pill">${present.length} PHASE${present.length === 1 ? '' : 'S'} PUBLISHED</span>
        <p style="margin:.4rem 0 0">${esc(bannerText)}</p>
      </div>
    </section>
    <section class="hub-grid" id="hub-phases" aria-label="Published engineering phases">
      ${cardsHtml}
    </section>
    <footer class="hub-footer">
      <span>Agent FRC Pit Control Deck</span>
      <a href="${esc(phasesJsonHref)}">Phase Manifest (phases.json)</a>
    </footer>
  </main>
</body>
</html>
`;
}

export function buildProjectHub({
  projectRoot = process.cwd(),
  siteDir = 'docs',
  title = 'Robot Engineering Hub',
  subtitle = 'Unified Pit Control Deck linking published Conceptual, Preliminary, and Detailed design phases.',
} = {}) {
  const rootAbs = path.resolve(projectRoot);
  const siteAbs = path.isAbsolute(siteDir) ? path.resolve(siteDir) : path.resolve(rootAbs, siteDir);
  mkdirSync(siteAbs, {recursive: true});

  const conceptHandoff = findLatestConceptHandoff(rootAbs);
  const {prelimHandoff, prelimConceptHandoff} = findActivePreliminaryHandoffs(rootAbs, siteAbs);
  const {detailedPrelimHandoff} = findActiveDetailedHandoffs(rootAbs, siteAbs);
  const returns = loadReturns(rootAbs);

  const phases = [
    inspectRulesPhase(siteAbs),
    inspectConceptPhase(rootAbs, siteAbs, returns, conceptHandoff),
    inspectScrimmagePhase(rootAbs, siteAbs),
    inspectPreliminaryPhase(rootAbs, siteAbs, returns, conceptHandoff, prelimHandoff, prelimConceptHandoff),
    inspectDetailedPhase(rootAbs, siteAbs, returns, prelimHandoff, detailedPrelimHandoff),
  ].filter(Boolean);

  const manifest = {
    schema: PROJECT_PHASES_SCHEMA,
    title,
    subtitle,
    standalone: phases.length <= 1,
    contracts: {
      conceptHandoff: Boolean(conceptHandoff),
      preliminaryHandoff: Boolean(prelimHandoff),
      openReturns: returns.filter(r => {
        const st = String(r.status || 'open').toLowerCase();
        return st !== 'closed' && st !== 'resolved' && st !== 'withdrawn';
      }).length,
    },
    phases,
  };

  const phasesJsonPath = path.join(siteAbs, 'phases.json');
  writeJsonAtomicLf(phasesJsonPath, manifest);

  const indexHtml = renderProjectHubHtml({
    title,
    subtitle,
    phases,
    phasesJsonHref: './phases.json',
  });
  const indexPath = path.join(siteAbs, 'index.html');
  writeFileSync(indexPath, indexHtml, 'utf8');

  return {
    indexPath,
    phasesJsonPath,
    manifest,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Usage: node scripts/project-hub.mjs [--project DIR] [--site docs] [--title TITLE] [--subtitle SUBTITLE]');
    process.exit(0);
  }
  let projectRoot = process.cwd();
  let siteDir = 'docs';
  let title;
  let subtitle;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--project') projectRoot = argv[++i];
    else if (argv[i] === '--site') siteDir = argv[++i];
    else if (argv[i] === '--title') title = argv[++i];
    else if (argv[i] === '--subtitle') subtitle = argv[++i];
  }
  const out = buildProjectHub({projectRoot, siteDir, ...(title ? {title} : {}), ...(subtitle ? {subtitle} : {})});
  console.log(`Built Project Hub: ${out.indexPath} (${out.manifest.phases.length} phase(s))`);
}
