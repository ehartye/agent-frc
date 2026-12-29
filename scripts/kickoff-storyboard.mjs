// Progressive Living Showcase Storyboard renderer for Agent FRC Kickoff Checkpoints (CP1 -> CP4).
// Reads kickoff/*.json artifacts, verifies SHA-256 upstream pointers directly on read, renders
// accessible inline SVG sensitivity curves with deterministic knee callouts, and stamps clean
// data-checkpoint / data-param attributes for future interactive controls.
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const num = (n, digits = 1) => Number.isFinite(Number(n)) ? String(Number(Number(n).toFixed(digits))) : '—';
const shortHash = h => (typeof h === 'string' && h.length >= 8 ? h.slice(0, 8) : '');

export const STORYBOARD_STYLE = `
.cp-stepper{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:10px;margin:1.1rem 0 1.5rem}
.cp-step{display:flex;flex-direction:column;gap:6px;padding:11px 13px;background:var(--card);border:1px solid var(--line);border-top:4px solid var(--line);border-radius:4px;text-decoration:none;color:var(--ink)}
.cp-step:hover{border-color:var(--blue)}
.cp-step[data-status="approved"]{border-top-color:var(--good)}
.cp-step[data-status="exploratory"]{border-top-color:#c96d27}
.cp-step[data-status="stale"]{border-top-color:#b3261e;background:#fff7f6}
.cp-step[data-status="next-up"]{border-top-color:var(--orange);background:#fffdf9;box-shadow:0 3px 10px rgba(20,47,99,.07)}
.cp-step[data-status="upcoming"]{border-top-color:#cad6dc;opacity:.68}
.cp-step-head{display:flex;justify-content:space-between;align-items:center;gap:6px}
.cp-step-num{font:700 .72rem var(--mono);text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
.cp-step-title{font:700 1.02rem var(--display);color:var(--navy);line-height:1.15}
.cp-step-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:auto}
.cp-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:3px;font:700 .71rem var(--mono);letter-spacing:.04em;text-transform:uppercase;border:1px solid transparent}
.cp-pill--approved{background:var(--good-bg);color:var(--good);border-color:#96ccb4}
.cp-pill--exploratory{background:#fae3ce;color:#8a4018;border-color:#d79b68}
.cp-pill--stale{background:#fbe1dc;color:#932917;border-color:#d98b7c}
.cp-pill--next{background:#fff0e0;color:#8a4018;border-color:#e8a870}
.cp-pill--upcoming{background:#edf2f5;color:var(--muted);border-color:#d0dce2}
.cp-pill--tweak{background:#eaf2fb;color:var(--blue);border-color:#9fc0e6}
.cp-supply-box{background:#f3f7fa;border:1px solid #cddbe3;border-left:4px solid var(--blue);padding:11px 14px;border-radius:4px;margin:.7rem 0 1.2rem}
.cp-supply-box h3{font-size:1.02rem;margin:0 0 6px}
.cp-supply-list{margin:0;padding-left:1.15rem;display:grid;gap:4px;font-size:.88rem}
.cp-group-head{margin:1.35rem 0 .6rem;font-size:1.22rem;color:var(--navy);border-bottom:1px solid #dbe5ea;padding-bottom:4px}
.cp-route-bar{display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px;padding:4px 8px;border-radius:3px;background:#eef5fc;color:var(--navy);font:600 .78rem var(--mono);border:1px solid #c9ddf2}
.cp-design-q{margin:0;padding:7px 10px;background:#f7fafc;border-left:3px solid var(--blue);font-size:.85rem;color:var(--ink)}
.cp-anim-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:4px}
.cp-replay-modal{width:min(95vw,1560px);height:88vh;max-width:95vw;max-height:90vh;margin:auto;padding:0;border:2px solid var(--navy);border-radius:6px;background:#0e1b2d;color:#ffffff;box-shadow:0 24px 64px rgba(10,22,40,.5);overflow:hidden}
.cp-replay-modal::backdrop{background:rgba(12,24,44,.7);backdrop-filter:blur(2px)}
.cp-replay-modal-shell{display:flex;flex-direction:column;width:100%;height:100%}
.cp-replay-modal-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 16px;background:var(--navy);border-bottom:3px solid var(--orange);color:#ffffff;flex:0 0 auto}
.cp-replay-modal-title{font:700 1.1rem var(--display);letter-spacing:.01em;color:#ffffff;margin:0}
.cp-replay-modal-actions{display:flex;align-items:center;gap:8px}
.cp-replay-modal-btn{display:inline-flex;align-items:center;gap:5px;padding:5px 11px;border-radius:4px;font:700 .82rem var(--body);cursor:pointer;text-decoration:none;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.12);color:#ffffff}
.cp-replay-modal-btn.close{background:var(--orange);color:var(--ink);border-color:var(--orange)}
.cp-replay-modal-stage{flex:1 1 auto;width:100%;min-height:0;background:#0e1b2d}
.cp-replay-modal-iframe{width:100%;height:100%;border:0;display:block}
.cp-hash{font:500 .72rem var(--mono);color:var(--muted);background:#f0f5f8;padding:1px 5px;border-radius:3px}
.cp-section{margin:1.8rem 0 2.2rem;padding-top:1.2rem;border-top:2px solid #dbe5ea}
.cp-section-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:10px 16px;margin-bottom:.8rem}
.cp-section-head h2{margin:0}
.cp-rationale{background:#f1f6f9;border-left:4px solid var(--navy);padding:10px 14px;margin:.6rem 0 1rem;font-size:.94rem}
.cp-rationale strong{color:var(--navy)}
.cp-stale-alert{background:#fbe1dc;border-left:4px solid #b3261e;color:#7a1f12;padding:9px 13px;margin:.6rem 0 1rem;font-size:.9rem}
.cp-strip{display:flex;flex-wrap:wrap;gap:8px 16px;padding:9px 13px;background:var(--card);border:1px solid var(--line);border-radius:4px;margin:.6rem 0 1rem;font:500 .84rem var(--mono);color:var(--ink)}
.cp-strip span{display:inline-flex;gap:5px;align-items:baseline}
.cp-strip b{color:var(--navy);font-weight:700}
.cp-motion-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr));gap:14px}
.cp-motion-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--blue);padding:13px 15px;display:flex;flex-direction:column;gap:8px}
.cp-motion-card[data-disposition="analyze"]{border-top-color:var(--good)}
.cp-motion-card[data-disposition="defer"]{border-top-color:#c96d27}
.cp-motion-card[data-disposition="exclude"]{border-top-color:#8a99a8;opacity:.82}
.cp-card-top{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.cp-tags{display:flex;flex-wrap:wrap;gap:5px}
.cp-tag{display:inline-block;padding:2px 6px;border-radius:3px;font:600 .71rem var(--mono);background:#edf3f7;color:var(--navy);border:1px solid #d0dde4}
.cp-kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:6px 10px;padding:7px 0;border-top:1px solid #e4ecef;border-bottom:1px solid #e4ecef;font-variant-numeric:tabular-nums}
.cp-kv div{display:flex;flex-direction:column}
.cp-kv dt{font:600 .66rem var(--mono);color:var(--muted);text-transform:uppercase}
.cp-kv dd{margin:2px 0 0;font:700 .92rem var(--mono);color:var(--ink)}
.cp-study-block{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--navy);padding:15px 16px;margin-bottom:16px}
.cp-curve-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr));gap:14px;margin:.8rem 0}
.cp-curve-card{background:#fbfdfd;border:1px solid #d5e2e7;border-radius:4px;padding:10px 12px;display:flex;flex-direction:column;gap:6px}
.cp-curve-svg{width:100%;height:auto;display:block;overflow:visible}
.cp-curve-caption{display:flex;flex-wrap:wrap;gap:6px 12px;font:500 .76rem var(--mono);color:var(--muted)}
.cp-curve-caption strong{color:var(--ink)}
.cp-dr-list{margin:.5rem 0 0;padding-left:1.2rem;display:flex;flex-direction:column;gap:4px;font-size:.92rem}
.cp-archetype-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr));gap:14px;margin-top:.8rem}
.cp-archetype-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--blue);padding:14px 15px;display:flex;flex-direction:column;gap:9px}
.cp-meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,440px),1fr));gap:14px;margin:.8rem 0 1.2rem}
.cp-meta-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--navy);padding:13px 15px}
.cp-role-card{background:#eef7f2;border:1px solid #96ccb4;border-left:5px solid var(--good);padding:14px 16px;margin:1rem 0 1.3rem}
.cp-role-card.exploratory{background:#fdf3e9;border-color:#d79b68;border-left-color:#c96d27}
.cp-role-card.stale{background:#fff5f4;border-color:#d98b7c;border-left-color:#b3261e}
.cp-pool-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,310px),1fr));gap:14px;margin-top:.8rem}
.cp-pool-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--navy);padding:14px 15px;display:flex;flex-direction:column;gap:9px}
.cp-tradeoffs{display:grid;grid-template-columns:1fr;gap:7px;margin-top:2px}
.cp-tradeoff{padding:7px 10px;border-radius:4px;font-size:.88rem;line-height:1.4}
.cp-tradeoff--bets{background:#eef7f2;border-left:3px solid var(--good)}
.cp-tradeoff--gives{background:#fdf3e9;border-left:3px solid #c96d27}
.cp-tradeoff b{display:block;font:700 .7rem var(--mono);text-transform:uppercase;letter-spacing:.06em;margin-bottom:2px}
.cp-tradeoff--bets b{color:var(--good)}
.cp-tradeoff--gives b{color:#8a4018}
`;

function readJsonWithHash(filePath) {
  if (!filePath) return null;
  const abs = path.resolve(filePath);
  if (!existsSync(abs)) return null;
  const raw = readFileSync(abs);
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const doc = JSON.parse(raw.toString('utf8'));
  return {file: abs, sha256, doc};
}

function discoverFile(explicitFile, kickoffDir, candidates) {
  if (explicitFile) return explicitFile;
  if (!kickoffDir) return null;
  const base = path.resolve(kickoffDir);
  for (const name of candidates) {
    const full = path.join(base, name);
    if (existsSync(full)) return full;
  }
  return null;
}

function extractActorWho(doc) {
  if (!doc || typeof doc !== 'object') return '';
  if (typeof doc.actor?.who === 'string' && doc.actor.who.trim()) return doc.actor.who.trim();
  if (typeof doc.recordedBy === 'string' && doc.recordedBy.trim()) return doc.recordedBy.trim();
  if (typeof doc.selectedBy === 'string' && doc.selectedBy.trim()) return doc.selectedBy.trim();
  return '';
}

function isExploratoryDoc(doc) {
  if (!doc || typeof doc !== 'object') return false;
  const st = String(doc.status || '').toLowerCase();
  if (st === 'exploratory' || st === 'provisional') return true;
  if (String(doc.actor?.kind || '').toLowerCase() === 'agent-exploratory') return true;
  if (String(doc.checkpointStatus || '').toLowerCase() === 'exploratory') return true;
  return false;
}

function checkUpstreamHash(refObj, actualEntry, label) {
  if (!refObj || typeof refObj !== 'object' || !refObj.sha256) return null;
  const expected = String(refObj.sha256).trim().toLowerCase();
  if (!expected) return null;
  if (!actualEntry) {
    return `${label} hash (${shortHash(expected)}) cannot be verified because ${label} file is missing`;
  }
  const actual = String(actualEntry.sha256 || '').trim().toLowerCase();
  if (actual !== expected) {
    return `${label} changed (${shortHash(expected)} -> ${shortHash(actual)})`;
  }
  return null;
}

function computeCheckpointBadge(entry, staleReasons = []) {
  if (!entry) {
    return {
      present: false,
      status: 'next-up',
      label: 'NEXT UP',
      who: '',
      sha256: null,
      stale: false,
      staleReasons: [],
    };
  }
  const who = extractActorWho(entry.doc);
  if (staleReasons.length > 0) {
    return {
      present: true,
      status: 'stale',
      label: 'STALE — NEEDS RE-CONFIRM',
      who,
      sha256: entry.sha256,
      stale: true,
      staleReasons,
    };
  }
  if (isExploratoryDoc(entry.doc)) {
    return {
      present: true,
      status: 'exploratory',
      label: who ? `EXPLORATORY · ${who}` : 'EXPLORATORY',
      who,
      sha256: entry.sha256,
      stale: false,
      staleReasons: [],
    };
  }
  return {
    present: true,
    status: 'approved',
    label: who ? `APPROVED · ${who}` : 'APPROVED',
    who,
    sha256: entry.sha256,
    stale: false,
    staleReasons: [],
  };
}

export function loadKickoffCheckpoints({
  kickoffDir = null,
  motionCatalogFile = null,
  motionScopeFile = null,
  motionNarrativesFile = null,
  archetypesFile = null,
  metaReportFile = null,
  roleSelectionFile = null,
  candidatePoolFile = null,
  selectionFile = null,
} = {}) {
  const catalogEntry = readJsonWithHash(discoverFile(motionCatalogFile, kickoffDir, ['motions-catalog.json', 'motion-catalog.json']));
  const scopeEntry = readJsonWithHash(discoverFile(motionScopeFile, kickoffDir, ['motion-scope.json']));
  const narrativesEntry = readJsonWithHash(discoverFile(motionNarrativesFile, kickoffDir, ['motion-narratives.json']));
  const archetypesEntry = readJsonWithHash(discoverFile(archetypesFile, kickoffDir, ['archetype-approval.json', 'archetypes.json']));
  const metaEntry = readJsonWithHash(discoverFile(metaReportFile, kickoffDir, ['meta-matrix.json', 'meta-report.json', 'meta-discovery.json']));
  const roleEntry = readJsonWithHash(discoverFile(roleSelectionFile, kickoffDir, ['role-selection.json']));
  const poolEntry = readJsonWithHash(discoverFile(candidatePoolFile, kickoffDir, ['candidate-pool.json']));
  const selectionEntry = readJsonWithHash(discoverFile(selectionFile, kickoffDir, ['concept-selection.json']));

  // Verify SHA-256 upstream pointers directly on read.
  const cp1Stale = [];
  if (scopeEntry) {
    const m = checkUpstreamHash(scopeEntry.doc.catalog, catalogEntry, 'motions-catalog.json');
    if (m) cp1Stale.push(m);
  }
  const cp1 = computeCheckpointBadge(scopeEntry, cp1Stale);

  const narrativesStale = [];
  if (narrativesEntry) {
    const m = checkUpstreamHash(narrativesEntry.doc.upstreamMotionScope, scopeEntry, 'motion-scope.json');
    if (m) narrativesStale.push(m);
    if (cp1.stale) narrativesStale.push('CP1 motion-scope.json is stale');
  }

  const cp2Stale = [];
  if (archetypesEntry) {
    const m1 = checkUpstreamHash(archetypesEntry.doc.upstreamMotionScope, scopeEntry, 'motion-scope.json');
    if (m1) cp2Stale.push(m1);
    const m2 = checkUpstreamHash(archetypesEntry.doc.motionNarratives, narrativesEntry, 'motion-narratives.json');
    if (m2) cp2Stale.push(m2);
    if (cp1.stale) cp2Stale.push('CP1 motion-scope.json is stale');
    if (narrativesStale.length > 0 && !m2) cp2Stale.push(...narrativesStale);
  }
  const cp2 = computeCheckpointBadge(archetypesEntry, cp2Stale);

  const cp3aStale = [];
  if (roleEntry) {
    const m = checkUpstreamHash(roleEntry.doc.upstreamArchetypeApproval, archetypesEntry, 'archetype-approval.json');
    if (m) cp3aStale.push(m);
    if (cp2.stale) cp3aStale.push('CP2 archetype-approval.json is stale');
  }
  const cp3a = computeCheckpointBadge(roleEntry, cp3aStale);

  const cp3bStale = [];
  if (poolEntry) {
    const m = checkUpstreamHash(poolEntry.doc.upstreamRoleSelection, roleEntry, 'role-selection.json');
    if (m) cp3bStale.push(m);
    if (cp3a.stale) cp3bStale.push('CP3a role-selection.json is stale');
  }
  const cp3b = computeCheckpointBadge(poolEntry, cp3bStale);

  const cp4Stale = [];
  if (selectionEntry) {
    const m = checkUpstreamHash(selectionEntry.doc.upstreamCandidatePool, poolEntry, 'candidate-pool.json');
    if (m) cp4Stale.push(m);
    if (cp3b.stale) cp4Stale.push('CP3b candidate-pool.json is stale');
    else if (cp3a.stale) cp4Stale.push('CP3a role-selection.json is stale');
    else if (cp2.stale) cp4Stale.push('CP2 archetype-approval.json is stale');
    else if (cp1.stale) cp4Stale.push('CP1 motion-scope.json is stale');
  }
  const cp4 = computeCheckpointBadge(selectionEntry, cp4Stale);

  // Combine CP3a + CP3b into Step 3 of the 4-checkpoint progress bar.
  const cp3StaleReasons = [...cp3a.staleReasons, ...cp3b.staleReasons];
  let cp3Step;
  if (cp3StaleReasons.length > 0) {
    cp3Step = {
      status: 'stale',
      label: 'STALE — NEEDS RE-CONFIRM',
      sha256: cp3b.sha256 || cp3a.sha256,
      stale: true,
      staleReasons: cp3StaleReasons,
    };
  } else if (cp3a.present && cp3b.present) {
    if (cp3a.status === 'exploratory' || cp3b.status === 'exploratory') {
      const who = cp3b.who || cp3a.who;
      cp3Step = {status: 'exploratory', label: who ? `EXPLORATORY · ${who}` : 'EXPLORATORY', sha256: cp3b.sha256, stale: false, staleReasons: []};
    } else {
      const who = cp3b.who || cp3a.who;
      cp3Step = {status: 'approved', label: who ? `APPROVED · ${who}` : 'APPROVED', sha256: cp3b.sha256, stale: false, staleReasons: []};
    }
  } else if (cp3a.present || cp3b.present) {
    const active = cp3b.present ? cp3b : cp3a;
    if (active.status === 'exploratory') {
      cp3Step = {status: 'exploratory', label: active.label, sha256: active.sha256, stale: false, staleReasons: []};
    } else {
      cp3Step = {status: 'next-up', label: 'NEXT UP', sha256: active.sha256, stale: false, staleReasons: []};
    }
  } else {
    cp3Step = {status: 'next-up', label: 'NEXT UP', sha256: null, stale: false, staleReasons: []};
  }

  const steps = [
    {
      id: 'cp1',
      number: 1,
      title: '1. Robot Motions & Scope',
      href: '#cp1-motions',
      ...cp1,
      hasInputs: Boolean(catalogEntry),
    },
    {
      id: 'cp2',
      number: 2,
      title: '2. Motion Curves & Archetypes',
      href: '#cp2-archetypes',
      ...cp2,
      hasInputs: Boolean(narrativesEntry),
    },
    {
      id: 'cp3',
      number: 3,
      title: '3. Meta, Role & Candidate Pool',
      href: '#cp3-role-candidates',
      ...cp3Step,
      hasInputs: Boolean(metaEntry || cp3a.present),
      subHashes: [cp3a.sha256 ? `3a:${shortHash(cp3a.sha256)}` : null, cp3b.sha256 ? `3b:${shortHash(cp3b.sha256)}` : null].filter(Boolean),
    },
    {
      id: 'cp4',
      number: 4,
      title: '4. Tournament & Selection',
      href: '#candidates',
      ...cp4,
      hasInputs: false,
    },
  ];

  // Only the first unapproved checkpoint is active ("NEXT UP" / "ACTIVE · IN REVIEW"); later ones are "UPCOMING".
  let foundActive = false;
  for (const step of steps) {
    if (step.status === 'next-up') {
      if (!foundActive) {
        foundActive = true;
        step.label = step.hasInputs ? 'ACTIVE · IN REVIEW' : 'NEXT UP';
      } else {
        step.status = 'upcoming';
        step.label = 'UPCOMING';
      }
    }
  }

  const hasAnyCheckpoints = Boolean(
    catalogEntry || scopeEntry || narrativesEntry || archetypesEntry || metaEntry || roleEntry || poolEntry,
  );

  return {
    hasAnyCheckpoints,
    motionCatalog: catalogEntry?.doc ?? null,
    motionScope: scopeEntry?.doc ?? null,
    motionNarratives: narrativesEntry?.doc ?? null,
    archetypes: archetypesEntry?.doc ?? null,
    metaReport: metaEntry?.doc ?? null,
    roleSelection: roleEntry?.doc ?? null,
    candidatePool: poolEntry?.doc ?? null,
    selection: selectionEntry?.doc ?? null,
    narrativesStaleReasons: narrativesStale,
    files: {
      motionCatalog: catalogEntry?.file ?? null,
      motionScope: scopeEntry?.file ?? null,
      motionNarratives: narrativesEntry?.file ?? null,
      archetypes: archetypesEntry?.file ?? null,
      metaReport: metaEntry?.file ?? null,
      roleSelection: roleEntry?.file ?? null,
      candidatePool: poolEntry?.file ?? null,
      selection: selectionEntry?.file ?? null,
    },
    hashes: {
      motionCatalog: catalogEntry?.sha256 ?? null,
      motionScope: scopeEntry?.sha256 ?? null,
      motionNarratives: narrativesEntry?.sha256 ?? null,
      archetypes: archetypesEntry?.sha256 ?? null,
      metaReport: metaEntry?.sha256 ?? null,
      roleSelection: roleEntry?.sha256 ?? null,
      candidatePool: poolEntry?.sha256 ?? null,
      selection: selectionEntry?.sha256 ?? null,
    },
    checkpoints: {cp1, cp2, cp3a, cp3b, cp4},
    steps,
  };
}

function pillClass(status) {
  if (status === 'approved') return 'cp-pill cp-pill--approved';
  if (status === 'exploratory') return 'cp-pill cp-pill--exploratory';
  if (status === 'stale') return 'cp-pill cp-pill--stale';
  if (status === 'upcoming') return 'cp-pill cp-pill--upcoming';
  return 'cp-pill cp-pill--next';
}

export function renderCurveSvg(curve) {
  if (!curve || typeof curve !== 'object') return '';
  const rawPts = Array.isArray(curve.points)
    ? curve.points.filter(p => p && Number.isFinite(Number(p.value)) && Number.isFinite(Number(p.meanPts)))
    : [];
  const label = curve.label || curve.pointer || curve.id || 'Sensitivity curve';
  const unit = curve.unit ? String(curve.unit) : '';
  const paramKey = curve.pointer || curve.id || '';

  if (rawPts.length === 0) {
    return `<div class="cp-curve-card" data-checkpoint="cp2" data-param="${esc(paramKey)}">
      <strong>${esc(label)}</strong>
      <p class="muted" style="margin:0">No swept curve points recorded.</p>
    </div>`;
  }

  const pts = [...rawPts].sort((a, b) => Number(a.value) - Number(b.value));
  const W = 440;
  const H = 205;
  const padL = 48;
  const padR = 20;
  const padT = 30;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xs = pts.map(p => Number(p.value));
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const xSpan = xMax > xMin ? xMax - xMin : 1;

  const yLows = pts.map(p => Number(p.meanPts) - Math.max(0, Number(p.sePts || 0)));
  const yHighs = pts.map(p => Number(p.meanPts) + Math.max(0, Number(p.sePts || 0)));
  const rawYMin = Math.min(...yLows);
  const rawYMax = Math.max(...yHighs);
  const yPad = Math.max((rawYMax - rawYMin) * 0.14, 1);
  const yMin = rawYMin - yPad;
  const yMax = rawYMax + yPad;
  const ySpan = yMax > yMin ? yMax - yMin : 1;

  const sx = v => padL + (xMax === xMin ? plotW / 2 : ((v - xMin) / xSpan) * plotW);
  const sy = v => padT + plotH - ((v - yMin) / ySpan) * plotH;

  const upperPoly = pts.map(p => `${sx(Number(p.value)).toFixed(1)},${sy(Number(p.meanPts) + Math.max(0, Number(p.sePts || 0))).toFixed(1)}`);
  const lowerPoly = [...pts].reverse().map(p => `${sx(Number(p.value)).toFixed(1)},${sy(Number(p.meanPts) - Math.max(0, Number(p.sePts || 0))).toFixed(1)}`);
  const bandPoints = [...upperPoly, ...lowerPoly].join(' ');
  const linePoints = pts.map(p => `${sx(Number(p.value)).toFixed(1)},${sy(Number(p.meanPts)).toFixed(1)}`).join(' ');

  const kneeVal = Number.isFinite(Number(curve.kneeValue))
    ? Number(curve.kneeValue)
    : (Number.isInteger(curve.kneeIndex) && rawPts[curve.kneeIndex] ? Number(rawPts[curve.kneeIndex].value) : null);
  const kneePt = kneeVal != null
    ? pts.reduce((best, p) => (!best || Math.abs(Number(p.value) - kneeVal) < Math.abs(Number(best.value) - kneeVal) ? p : best), null)
    : null;

  let kneeSvg = '';
  if (kneeVal != null && kneePt) {
    const kx = sx(kneeVal);
    const ky = sy(Number(kneePt.meanPts));
    const pillText = `Knee: ${num(kneeVal, 2)}${unit ? ' ' + unit : ''}`;
    const pillW = Math.min(180, Math.max(82, pillText.length * 6.8 + 16));
    const pillX = Math.max(padL, Math.min(W - padR - pillW, kx - pillW / 2));
    const pillY = 5;
    kneeSvg = `
      <line x1="${kx.toFixed(1)}" y1="${padT}" x2="${kx.toFixed(1)}" y2="${(padT + plotH).toFixed(1)}" stroke="#c96d27" stroke-width="1.8" stroke-dasharray="5 4" data-knee-line="true" />
      <circle cx="${kx.toFixed(1)}" cy="${ky.toFixed(1)}" r="5.5" fill="#ffb282" stroke="#142f63" stroke-width="2" />
      <rect x="${pillX.toFixed(1)}" y="${pillY}" width="${pillW.toFixed(1)}" height="19" rx="3" fill="#142f63" />
      <text x="${(pillX + pillW / 2).toFixed(1)}" y="${pillY + 13}" text-anchor="middle" fill="#ffffff" font-size="10.5" font-weight="700" font-family="IBM Plex Mono,ui-monospace,Consolas,monospace">${esc(pillText)}</text>
    `;
  }

  const gridYs = [0, 0.5, 1].map(t => {
    const val = yMin + t * ySpan;
    const py = sy(val);
    return `<line x1="${padL}" y1="${py.toFixed(1)}" x2="${W - padR}" y2="${py.toFixed(1)}" stroke="#dde7ec" stroke-width="1" />
      <text x="${padL - 6}" y="${(py + 3.5).toFixed(1)}" text-anchor="end" fill="#516677" font-size="10" font-family="IBM Plex Mono,ui-monospace,Consolas,monospace">${esc(num(val, 0))}</text>`;
  }).join('');

  const xTicks = (pts.length <= 5 ? pts : [pts[0], pts[Math.floor(pts.length / 2)], pts[pts.length - 1]]).map(p => {
    const px = sx(Number(p.value));
    return `<text x="${px.toFixed(1)}" y="${H - 15}" text-anchor="middle" fill="#516677" font-size="10" font-family="IBM Plex Mono,ui-monospace,Consolas,monospace">${esc(num(p.value, 2))}</text>`;
  }).join('');

  const dotsSvg = pts.map(p => {
    const cx = sx(Number(p.value)).toFixed(1);
    const cy = sy(Number(p.meanPts)).toFixed(1);
    const se = Number(p.sePts || 0);
    return `<circle cx="${cx}" cy="${cy}" r="3.4" fill="#194fb0" stroke="#ffffff" stroke-width="1.2"><title>${esc(`${num(p.value, 2)}${unit ? ' ' + unit : ''}: ${num(p.meanPts)} pts${se > 0 ? ` ± ${num(se)}` : ''}`)}</title></circle>`;
  }).join('');

  const gainToKnee = Number.isFinite(Number(curve.gainToKneePts)) ? `+${num(curve.gainToKneePts)} pts to knee` : '';
  const marginalBeyond = Number.isFinite(Number(curve.marginalGainBeyondKneePts))
    ? `+${num(curve.marginalGainBeyondKneePts)} pts beyond knee`
    : '';
  const bottleneck = curve.dominantBottleneckAtKnee
    ? `Bottleneck at knee: ${curve.dominantBottleneckAtKnee}${Number.isFinite(Number(curve.dominantBottleneckShare)) ? ` (${Math.round(Number(curve.dominantBottleneckShare) * 100)}%)` : ''}`
    : '';
  const descText = [label, kneeVal != null ? `Knee at ${num(kneeVal, 2)} ${unit}`.trim() : '', marginalBeyond, bottleneck].filter(Boolean).join('. ');

  return `<figure class="cp-curve-card" style="margin:0" data-checkpoint="cp2" data-curve-id="${esc(curve.id || '')}" data-param="${esc(paramKey)}">
    <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px">
      <strong style="font-size:.95rem;color:var(--navy)">${esc(label)}</strong>
      <code class="cp-hash">${esc(paramKey || curve.id || '')}</code>
    </div>
    <svg class="cp-curve-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(descText)}">
      <title>${esc(label)}</title>
      <desc>${esc(descText)}</desc>
      <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#ffffff" stroke="#d0dde4" stroke-width="1" />
      ${gridYs}
      <polygon points="${bandPoints}" fill="#194fb0" fill-opacity="0.16" />
      <polyline points="${linePoints}" fill="none" stroke="#194fb0" stroke-width="2.2" stroke-linejoin="round" />
      ${dotsSvg}
      ${kneeSvg}
      ${xTicks}
      <text x="${padL + plotW / 2}" y="${H - 2}" text-anchor="middle" fill="#182e49" font-size="10.5" font-weight="600" font-family="Source Sans 3,Segoe UI,sans-serif">${esc(unit ? `${label} (${unit})` : label)}</text>
      <text x="13" y="${padT + plotH / 2}" text-anchor="middle" fill="#182e49" font-size="10.5" font-weight="600" font-family="Source Sans 3,Segoe UI,sans-serif" transform="rotate(-90 13 ${padT + plotH / 2})">Mean pts (±SE)</text>
    </svg>
    <figcaption class="cp-curve-caption">
      ${gainToKnee ? `<span><strong>${esc(gainToKnee)}</strong></span>` : ''}
      ${marginalBeyond ? `<span>Marginal: <strong>${esc(marginalBeyond)}</strong></span>` : ''}
      ${bottleneck ? `<span><strong>${esc(bottleneck)}</strong></span>` : ''}
    </figcaption>
  </figure>`;
}

export function renderCheckpointStepperHtml(state) {
  if (!state || !Array.isArray(state.steps)) return '';
  const items = state.steps.map(step => {
    const hashes = step.subHashes?.length
      ? step.subHashes.map(h => `<span class="cp-hash">${esc(h)}</span>`).join('')
      : (step.sha256 ? `<span class="cp-hash">${esc(shortHash(step.sha256))}</span>` : '');
    const staleHint = step.stale && step.staleReasons?.length
      ? `<span class="muted" style="font-size:.76rem;color:#932917">${esc(step.staleReasons[0])}</span>`
      : '';
    return `<a class="cp-step" href="${esc(step.href)}" data-checkpoint="${esc(step.id)}" data-status="${esc(step.status)}">
      <div class="cp-step-head">
        <span class="cp-step-num">Checkpoint ${esc(step.number)}</span>
        ${hashes}
      </div>
      <div class="cp-step-title">${esc(step.title)}</div>
      <div class="cp-step-meta">
        <span class="${pillClass(step.status)}">${esc(step.label)}</span>
      </div>
      ${staleHint}
    </a>`;
  }).join('\n');

  return `<nav class="cp-stepper" aria-label="Kickoff checkpoint progress" data-checkpoint-stepper="true">
    ${items}
  </nav>`;
}

function renderCp1Section(state, {hasReplays, replayHrefPrefix, allRuns = []}) {
  const {motionCatalog, motionScope, checkpoints} = state;
  if (!motionCatalog && !motionScope) return '';
  const cp1 = checkpoints.cp1;
  const runIdSet = new Set((allRuns || []).map(r => r?.id).filter(Boolean));

  const decisionByMotion = new Map();
  for (const d of motionScope?.decisions || []) {
    if (d?.motionId) decisionByMotion.set(d.motionId, d);
  }

  const mergedMotions = [];
  const seenIds = new Set();
  for (const m of motionCatalog?.motions || []) {
    const dec = decisionByMotion.get(m.id) || null;
    mergedMotions.push({motion: m, decision: dec});
    seenIds.add(m.id);
  }
  for (const d of motionScope?.decisions || []) {
    if (!d?.motionId || seenIds.has(d.motionId)) continue;
    mergedMotions.push({
      motion: {id: d.motionId, title: d.motionId, kind: 'scoring', ruleCitations: []},
      decision: d,
    });
  }

  const orderRank = {analyze: 0, defer: 1, exclude: 2};
  mergedMotions.sort((a, b) => {
    const ra = orderRank[a.decision?.disposition] ?? 1;
    const rb = orderRank[b.decision?.disposition] ?? 1;
    if (ra !== rb) return ra - rb;
    return String(a.motion.id).localeCompare(String(b.motion.id));
  });

  const stripParts = [];
  if (motionCatalog?.clock) {
    const c = motionCatalog.clock;
    stripParts.push(`<span><b>Clock:</b> Auto ${esc(c.autoS ?? '—')}s · Teleop ${esc(c.teleopS ?? '—')}s · Endgame ${esc(c.endgameWindowS ?? '—')}s</span>`);
  }
  if (motionCatalog?.robotLimits) {
    const r = motionCatalog.robotLimits;
    if (r.maxMassKg != null) stripParts.push(`<span><b>Max mass:</b> ${esc(num(r.maxMassKg))} kg</span>`);
    if (r.maxPerimeterM != null) stripParts.push(`<span><b>Perimeter:</b> ${esc(num(r.maxPerimeterM, 2))} m</span>`);
    if (r.inPlayHeightM != null) stripParts.push(`<span><b>Max height:</b> ${esc(num(r.inPlayHeightM, 2))} m</span>`);
  }
  if (Array.isArray(motionCatalog?.pieces) && motionCatalog.pieces.length) {
    stripParts.push(`<span><b>Pieces:</b> ${motionCatalog.pieces.map(p => esc(p.term || p.id)).join(', ')}</span>`);
  }

  const supplyItems = Array.isArray(motionCatalog?.supplyContext) ? motionCatalog.supplyContext : [];
  const supplyHtml = supplyItems.length
    ? `<aside class="cp-supply-box">
        <h3>Field Supply &amp; Human Feed Context (Not Robot Mechanisms)</h3>
        <ul class="cp-supply-list">
          ${supplyItems.map(s => `<li><strong>${esc(s.title || `${s.fromLocation} -> ${s.toLocation}`)}:</strong> ${esc(s.summary || '')}</li>`).join('\n')}
        </ul>
      </aside>`
    : '';

  let hasAnyCardReplay = false;
  const renderCard = ({motion: m, decision: d}) => {
    const disp = d?.disposition || 'unscoped';
    const dispBadge = disp === 'analyze'
      ? '<span class="cp-pill cp-pill--approved">ANALYZE</span>'
      : disp === 'defer'
        ? '<span class="cp-pill cp-pill--exploratory">DEFER</span>'
        : disp === 'exclude'
          ? '<span class="cp-pill cp-pill--upcoming">EXCLUDE</span>'
          : '<span class="cp-pill cp-pill--next">NEEDS DECISION</span>';
    const cycleTxt = Array.isArray(m.estCycleRangeS) && m.estCycleRangeS.length === 2
      ? `${num(m.estCycleRangeS[0])}–${num(m.estCycleRangeS[1])} s`
      : '—';
    const cites = Array.isArray(m.ruleCitations) && m.ruleCitations.length
      ? `<div class="cp-tags">${m.ruleCitations.map(c => `<span class="cp-tag">${esc(c)}</span>`).join('')}</div>`
      : '';
    const tweaksHtml = d?.tweaks && typeof d.tweaks === 'object' && Object.keys(d.tweaks).length
      ? `<div class="cp-tags">${Object.entries(d.tweaks).map(([k, v]) => `<span class="cp-pill cp-pill--tweak" data-param="${esc(`${m.id}.${k}`)}">${esc(k)}=${esc(v)}</span>`).join('')}</div>`
      : '';
    const routeBar = (m.fromLocation || m.toLocation)
      ? `<div class="cp-route-bar"><span>${esc(m.fromLocation || 'Start')}</span><span>→</span><span>${esc(m.toLocation || 'Target')}</span></div>`
      : '';
    const bodyText = m.plainDescription || m.summary || '';
    const designQ = m.designQuestion
      ? `<p class="cp-design-q"><strong>CP2 study question:</strong> ${esc(m.designQuestion)}</p>`
      : '';
    const resolvedRunId = m.replayRunId || (runIdSet.has(`cp1-${m.id}`) ? `cp1-${m.id}` : null);
    let animHtml = '';
    if (hasReplays && resolvedRunId) {
      const runHref = `${replayHrefPrefix}?run=${encodeURIComponent(resolvedRunId)}&bot=B1`;
      animHtml = `<div class="cp-anim-actions">
        <a class="cta cp-watch-btn" href="${esc(runHref)}" data-motion-title="${esc(m.title || m.id)}">▶ Watch Rough-Cut 3D Motion</a>
      </div>`;
    }

    return `<article class="cp-motion-card" data-checkpoint="cp1" data-param="${esc(m.id)}" data-disposition="${esc(disp)}">
      <div class="cp-card-top">
        <div>
          <h3>${esc(m.title || m.id)}</h3>
          <p class="muted" style="margin:2px 0 0"><code>${esc(m.id)}</code>${m.period ? ` · ${esc(m.period)}` : ''}</p>
        </div>
        ${dispBadge}
      </div>
      ${routeBar}
      ${bodyText ? `<p style="margin:0;font-size:.93rem;line-height:1.48">${esc(bodyText)}</p>` : ''}
      ${designQ}
      <dl class="cp-kv">
        <div><dt>Points</dt><dd>${esc(m.pointsSummary || (m.points != null ? m.points : '—'))}</dd></div>
        <div><dt>RP</dt><dd>${m.rpContribution ? esc(m.rpContribution) : '—'}</dd></div>
        <div><dt>Clearance</dt><dd>${m.clearanceHeightM != null ? `${esc(num(m.clearanceHeightM, 2))} m` : '—'}</dd></div>
        <div><dt>Est. cycle</dt><dd>${esc(cycleTxt)}</dd></div>
      </dl>
      ${m.windowNote ? `<p class="muted" style="margin:0;font-size:.82rem"><strong>Window / rule note:</strong> ${esc(m.windowNote)}</p>` : ''}
      ${animHtml}
      ${cites}
      ${d?.reason ? `<p style="margin:0;font-size:.86rem"><strong>Team decision:</strong> ${esc(d.reason)}</p>` : ''}
      ${tweaksHtml}
    </article>`;
  };

  const groups = [
    {label: 'Scoring & Piece-Handling Motions', items: mergedMotions.filter(x => x.motion.kind === 'scoring' || x.motion.kind === 'feed_route')},
    {label: 'Endgame & Climb Motions', items: mergedMotions.filter(x => x.motion.kind === 'endgame')},
    {label: 'Midfield Route & Envelope Regimes', items: mergedMotions.filter(x => x.motion.kind === 'traversal')},
    {label: 'Other Motions', items: mergedMotions.filter(x => !['scoring', 'feed_route', 'endgame', 'traversal'].includes(x.motion.kind))},
  ].filter(g => g.items.length > 0);

  const groupedHtml = groups.length > 1
    ? groups.map(g => `<h3 class="cp-group-head">${esc(g.label)} (${g.items.length})</h3><div class="cp-motion-grid">${g.items.map(renderCard).join('\n')}</div>`).join('\n')
    : `<div class="cp-motion-grid">${mergedMotions.map(renderCard).join('\n') || '<p class="muted">No candidate motions listed.</p>'}</div>`;

  const explorerLink = hasReplays
    ? `<a class="cta secondary" href="${esc(replayHrefPrefix)}">Open 3D Field Explorer</a>`
    : '';

  return `<section class="cp-section" id="cp1-motions" data-checkpoint="cp1">
    <div class="cp-section-head">
      <div>
        <p class="eyebrow">Checkpoint 1 · Candidate Robot Motions &amp; Scope</p>
        <h2>1. Candidate Robot Motions &amp; Route Regimes (${mergedMotions.length})</h2>
      </div>
      <div class="cp-tags" style="align-items:center">
        <span class="${pillClass(cp1.status)}">${esc(cp1.label)}</span>
        ${cp1.sha256 ? `<span class="cp-hash">sha256:${esc(shortHash(cp1.sha256))}</span>` : ''}
        ${explorerLink}
      </div>
    </div>
    ${!motionScope ? '<p class="muted" style="margin:.2rem 0 .8rem">Review each physical robot motion and midfield route regime below, then tell your coach/agent which ones to <strong>ANALYZE</strong> (run sensitivity sweeps in CP2), <strong>DEFER</strong> (keep as context), or <strong>EXCLUDE</strong>.</p>' : ''}
    ${cp1.stale ? `<div class="cp-stale-alert"><strong>Stale checkpoint:</strong> ${esc(cp1.staleReasons.join('; '))}</div>` : ''}
    ${motionScope?.rationale ? `<div class="cp-rationale"><strong>Team scope rationale:</strong> ${esc(motionScope.rationale)}</div>` : ''}
    ${stripParts.length ? `<div class="cp-strip">${stripParts.join('')}</div>` : ''}
    ${supplyHtml}
    ${groupedHtml}
  </section>`;
}

function renderCp2Section(state, {hasReplays, replayHrefPrefix}) {
  const {motionNarratives, archetypes, checkpoints, narrativesStaleReasons} = state;
  if (!motionNarratives && !archetypes) return '';
  const cp2 = checkpoints.cp2;

  const studiesHtml = (motionNarratives?.studies || []).map(st => {
    const curvesHtml = (st.curves || []).map(c => renderCurveSvg(c)).join('\n');
    const drItems = (st.narrative?.diminishingReturns || []).map(dr => (
      `<li data-checkpoint="cp2" data-param="${esc(dr.pointer || dr.curveId || '')}"><strong>${esc(dr.pointer || dr.curveId)}</strong> (knee at <code>${esc(num(dr.thresholdValue, 2))}${dr.unit ? ` ${esc(dr.unit)}` : ''}</code>): ${esc(dr.takeaway)}</li>`
    )).join('\n');
    const replayLink = hasReplays && st.replayRunId
      ? `<a class="cta secondary" href="${esc(`${replayHrefPrefix}?run=${encodeURIComponent(st.replayRunId)}`)}">Watch Motion Replay</a>`
      : '';
    return `<article class="cp-study-block" data-checkpoint="cp2" data-param="${esc(st.motionId || '')}">
      <div class="cp-card-top">
        <div>
          <h3>${esc(st.title || st.motionId)}</h3>
          <p class="muted" style="margin:2px 0 0"><code>${esc(st.motionId)}</code></p>
        </div>
        ${replayLink}
      </div>
      ${st.narrative?.summary ? `<p style="margin:.5rem 0 .7rem">${esc(st.narrative.summary)}</p>` : ''}
      ${curvesHtml ? `<div class="cp-curve-grid">${curvesHtml}</div>` : ''}
      ${drItems ? `<h4 style="margin:.6rem 0 .3rem;font-size:.92rem;color:var(--navy)">Diminishing Returns</h4><ul class="cp-dr-list">${drItems}</ul>` : ''}
      ${st.narrative?.archetypeImplications ? `<p class="muted" style="margin:.6rem 0 0"><strong>Archetype implications:</strong> ${esc(st.narrative.archetypeImplications)}</p>` : ''}
    </article>`;
  }).join('\n');

  const archCardsHtml = (archetypes?.archetypes || []).map(arch => {
    const headlineEntries = arch.headline && typeof arch.headline === 'object' ? Object.entries(arch.headline) : [];
    const headlineHtml = headlineEntries.length
      ? `<dl class="cp-kv">${headlineEntries.map(([k, v]) => `<div data-param="${esc(`${arch.id}.${k}`)}"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`
      : '';
    const kneesHtml = Array.isArray(arch.kneeCitations) && arch.kneeCitations.length
      ? `<div class="cp-tags">${arch.kneeCitations.map(kc => {
          const text = typeof kc === 'string'
            ? kc
            : `${kc.motionId || kc.curveId || ''}: ${kc.pointer || ''} @ ${kc.value ?? ''}`;
          return `<span class="cp-tag">${esc(text)}</span>`;
        }).join('')}</div>`
      : '';
    const tweaksHtml = Array.isArray(arch.studentTweaks) && arch.studentTweaks.length
      ? `<div class="cp-tags">${arch.studentTweaks.map(t => `<span class="cp-pill cp-pill--tweak">Tweak: ${esc(t)}</span>`).join('')}</div>`
      : '';
    const replayLink = hasReplays && arch.replayRunId
      ? `<a class="match-link" href="${esc(`${replayHrefPrefix}?run=${encodeURIComponent(arch.replayRunId)}`)}"><strong>Watch 3D Archetype Replay</strong><small>run=${esc(arch.replayRunId)}</small></a>`
      : '';
    return `<article class="cp-archetype-card" data-checkpoint="cp2" data-param="${esc(arch.id)}">
      <div class="cp-card-top">
        <div>
          <h3>${esc(arch.name || arch.id)}</h3>
          <p class="muted" style="margin:2px 0 0"><code>${esc(arch.id)}</code>${arch.driverTier ? ` · driver: ${esc(arch.driverTier)}` : ''}</p>
        </div>
        ${Number.isFinite(Number(arch.soloScorePts)) ? `<span class="rank-badge">${esc(num(arch.soloScorePts))} solo pts</span>` : ''}
      </div>
      ${arch.roleSummary ? `<p style="margin:0;font-size:.9rem">${esc(arch.roleSummary)}</p>` : ''}
      ${headlineHtml}
      ${kneesHtml}
      ${tweaksHtml}
      ${replayLink}
    </article>`;
  }).join('\n');

  const staleMsgs = [...cp2.staleReasons, ...(cp2.present ? [] : narrativesStaleReasons || [])];

  return `<section class="cp-section" id="cp2-archetypes" data-checkpoint="cp2">
    <div class="cp-section-head">
      <div>
        <p class="eyebrow">Checkpoint 2 · Motion Sensitivity &amp; Archetype Cards</p>
        <h2>2. Motion Curves &amp; Archetypes</h2>
      </div>
      <div class="cp-tags" style="align-items:center">
        <span class="${pillClass(cp2.status)}">${esc(cp2.label)}</span>
        ${cp2.sha256 ? `<span class="cp-hash">sha256:${esc(shortHash(cp2.sha256))}</span>` : ''}
      </div>
    </div>
    ${staleMsgs.length ? `<div class="cp-stale-alert"><strong>Stale checkpoint:</strong> ${esc(staleMsgs.join('; '))}</div>` : ''}
    ${archetypes?.rationale ? `<div class="cp-rationale"><strong>Archetype approval rationale:</strong> ${esc(archetypes.rationale)}</div>` : ''}
    ${studiesHtml}
    ${archCardsHtml ? `<h3 style="margin:1.2rem 0 .4rem">Approved Archetype Roster (${archetypes.archetypes.length})</h3><div class="cp-archetype-grid">${archCardsHtml}</div>` : ''}
  </section>`;
}

function renderCp3Section(state) {
  const {metaReport, roleSelection, candidatePool, checkpoints} = state;
  if (!metaReport && !roleSelection && !candidatePool) return '';
  const {cp3a, cp3b} = checkpoints;

  const metaCardsHtml = (metaReport?.pressures || []).map(pr => {
    const rowsHtml = (pr.leaderboard || []).map((row, idx) => {
      const meanVal = row.meanMargin ?? row.meanScore ?? row.score ?? row.margin;
      const seVal = row.meanSe ?? row.se ?? null;
      const seText = Number.isFinite(Number(seVal)) ? ` ± ${num(seVal)}` : '';
      const settledPill = row.settled === true
        ? '<span class="cp-pill cp-pill--approved">SETTLED</span>'
        : row.settled === false
          ? '<span class="cp-pill cp-pill--exploratory">UNSETTLED</span>'
          : '<span class="muted">—</span>';
      const roleClassHtml = row.roleClass ? `<span class="cp-tag">${esc(row.roleClass)}</span>` : '<span class="muted">—</span>';
      return `<tr>
        <td>#${esc(row.rank ?? idx + 1)}</td>
        <td><strong>${esc(row.name || row.role || row.id)}</strong></td>
        <td class="n">${esc(num(meanVal))}${esc(seText)}</td>
        <td>${settledPill}</td>
        <td>${roleClassHtml}</td>
      </tr>`;
    }).join('\n');
    return `<article class="cp-meta-card" data-checkpoint="cp3a" data-param="${esc(pr.id || pr.name || '')}">
      <h3 style="margin-bottom:6px">${esc(pr.title || pr.name || pr.id || 'Pressure scenario')}</h3>
      <div style="overflow-x:auto">
        <table class="opp-table">
          <thead><tr><th>Rank</th><th>Archetype</th><th class="n">Mean (±SE)</th><th>Status</th><th>Class</th></tr></thead>
          <tbody>${rowsHtml || '<tr><td colspan="5" class="muted">No leaderboard entries.</td></tr>'}</tbody>
        </table>
      </div>
    </article>`;
  }).join('\n');

  const roleHtml = roleSelection
    ? `<article class="cp-role-card${cp3a.stale ? ' stale' : (cp3a.status === 'exploratory' ? ' exploratory' : '')}" data-checkpoint="cp3a" data-param="${esc(roleSelection.role || '')}">
        <div class="cp-card-top">
          <div>
            <p class="eyebrow" style="margin-bottom:3px">CP3a · Match Role Selection</p>
            <h3>${esc(roleSelection.title || roleSelection.role)} <code class="cp-hash">${esc(roleSelection.role)}</code></h3>
          </div>
          <div class="cp-tags" style="align-items:center">
            <span class="${pillClass(cp3a.status)}">${esc(cp3a.label)}</span>
            ${cp3a.sha256 ? `<span class="cp-hash">sha256:${esc(shortHash(cp3a.sha256))}</span>` : ''}
          </div>
        </div>
        ${cp3a.stale ? `<p style="margin:.4rem 0 0;color:#932917;font-size:.88rem"><strong>Stale:</strong> ${esc(cp3a.staleReasons.join('; '))}</p>` : ''}
        ${roleSelection.fallbackRole ? `<p style="margin:.45rem 0 0"><strong>Fallback role:</strong> <code>${esc(roleSelection.fallbackRole)}</code></p>` : ''}
        ${roleSelection.patternNarrative ? `<p style="margin:.45rem 0 0"><strong>Meta pattern narrative:</strong> ${esc(roleSelection.patternNarrative)}</p>` : ''}
        ${roleSelection.rationale ? `<p style="margin:.45rem 0 0"><strong>Rationale:</strong> ${esc(roleSelection.rationale)}</p>` : ''}
      </article>`
    : '';

  const poolCardsHtml = (candidatePool?.candidates || []).map(cand => {
    const conceptRef = typeof cand.concept === 'string' ? cand.concept : (cand.concept?.file || '');
    const checkPill = cand.checkReceipt
      ? (cand.checkReceipt.feasible === false
          ? '<span class="cp-pill cp-pill--stale">concept:check FAIL</span>'
          : '<span class="cp-pill cp-pill--approved">concept:check PASS</span>')
      : '<span class="cp-pill cp-pill--next">UNCHECKED</span>';
    const knees = Array.isArray(cand.kneeCitations) && cand.kneeCitations.length
      ? `<div class="cp-tags">${cand.kneeCitations.map(k => `<span class="cp-tag">${esc(typeof k === 'string' ? k : (k.pointer || k.curveId || ''))}</span>`).join('')}</div>`
      : '';
    return `<article class="cp-pool-card" data-checkpoint="cp3b" data-param="${esc(cand.id)}">
      <div class="cp-card-top">
        <div>
          <h3>${esc(cand.name || cand.id)}</h3>
          <p class="muted" style="margin:2px 0 0"><code>${esc(cand.id)}</code>${conceptRef ? ` · ${esc(conceptRef)}` : ''}</p>
        </div>
        ${checkPill}
      </div>
      <div class="cp-tradeoffs">
        ${cand.betsOn ? `<div class="cp-tradeoff cp-tradeoff--bets"><b>Bets On</b>${esc(cand.betsOn)}</div>` : ''}
        ${cand.givesUp ? `<div class="cp-tradeoff cp-tradeoff--gives"><b>Gives Up</b>${esc(cand.givesUp)}</div>` : ''}
      </div>
      ${knees}
    </article>`;
  }).join('\n');

  const poolHtml = candidatePool
    ? `<div data-checkpoint="cp3b" style="margin-top:1.2rem">
        <div class="cp-section-head" style="margin-bottom:.4rem">
          <div>
            <p class="eyebrow">CP3b · Pre-Screened Candidate Concept Pool</p>
            <h3>Candidate Concept Pool (${(candidatePool.candidates || []).length})</h3>
          </div>
          <div class="cp-tags" style="align-items:center">
            <span class="${pillClass(cp3b.status)}">${esc(cp3b.label)}</span>
            ${cp3b.sha256 ? `<span class="cp-hash">sha256:${esc(shortHash(cp3b.sha256))}</span>` : ''}
          </div>
        </div>
        ${cp3b.stale ? `<div class="cp-stale-alert"><strong>Stale checkpoint:</strong> ${esc(cp3b.staleReasons.join('; '))}</div>` : ''}
        ${candidatePool.rationale ? `<div class="cp-rationale"><strong>Candidate pool rationale:</strong> ${esc(candidatePool.rationale)}</div>` : ''}
        <div class="cp-pool-grid">${poolCardsHtml || '<p class="muted">No candidates registered in pool.</p>'}</div>
      </div>`
    : '';

  return `<section class="cp-section" id="cp3-role-candidates" data-checkpoint="cp3">
    <div class="cp-section-head">
      <div>
        <p class="eyebrow">Checkpoint 3 · Meta Discovery, Match Role &amp; Candidate Pool</p>
        <h2>3. Meta, Role &amp; Candidate Pool</h2>
      </div>
    </div>
    ${metaCardsHtml ? `<div class="cp-meta-grid">${metaCardsHtml}</div>` : ''}
    ${roleHtml}
    ${poolHtml}
  </section>`;
}

export function renderCheckpointSectionsHtml(state, {hasReplays = false, replayHrefPrefix = 'replays/index.html', allRuns = []} = {}) {
  if (!state || !state.hasAnyCheckpoints) return '';
  const modalHtml = hasReplays
    ? `<dialog class="cp-replay-modal" id="cp-replay-modal" aria-label="3D motion preview">
        <div class="cp-replay-modal-shell">
          <div class="cp-replay-modal-bar">
            <h3 class="cp-replay-modal-title" id="cp-replay-modal-title">3D Motion Preview</h3>
            <div class="cp-replay-modal-actions">
              <a class="cp-replay-modal-btn" id="cp-replay-modal-open" href="${esc(replayHrefPrefix)}" target="_blank" rel="noopener">Open Full Tab ↗</a>
              <button type="button" class="cp-replay-modal-btn close" id="cp-replay-modal-close">✕ Close (Esc)</button>
            </div>
          </div>
          <div class="cp-replay-modal-stage" id="cp-replay-modal-stage"></div>
        </div>
      </dialog>
      <script>(function(){var dlg=document.getElementById('cp-replay-modal');if(!dlg)return;var titleEl=document.getElementById('cp-replay-modal-title');var openEl=document.getElementById('cp-replay-modal-open');var closeBtn=document.getElementById('cp-replay-modal-close');var stage=document.getElementById('cp-replay-modal-stage');function clearStage(){if(stage)stage.innerHTML='';}dlg.addEventListener('close',clearStage);dlg.addEventListener('click',function(e){if(e.target===dlg)dlg.close();});if(closeBtn)closeBtn.addEventListener('click',function(){dlg.close();});document.querySelectorAll('a.cp-watch-btn').forEach(function(link){link.addEventListener('click',function(e){if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button!==0||typeof dlg.showModal!=='function')return;e.preventDefault();var url=link.getAttribute('href')||'';if(titleEl)titleEl.textContent=link.dataset.motionTitle||'3D Motion Preview';if(openEl)openEl.setAttribute('href',url);if(stage){var f=document.createElement('iframe');f.className='cp-replay-modal-iframe';f.src=url;f.title=link.dataset.motionTitle||'3D motion preview';stage.innerHTML='';stage.appendChild(f);}dlg.showModal();});});})();</script>`
    : '';
  return [
    renderCp1Section(state, {hasReplays, replayHrefPrefix, allRuns}),
    renderCp2Section(state, {hasReplays, replayHrefPrefix}),
    renderCp3Section(state),
    modalHtml,
  ].filter(Boolean).join('\n');
}
