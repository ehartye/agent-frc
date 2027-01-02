#!/usr/bin/env node
// Multi-branch Concept Scrimmage Arena CLI & Pit Control Deck generator.
// Pulls CP4/CP3b/CP2 robot concepts from Git branches without mutating the working tree,
// namespaces IDs to eliminate collisions, screens legality via concept-check.mjs,
// runs non-mutating matched focal-bot evaluations (sharded with an anchor bot when > 8),
// packs a head-to-head 3v3 Scrimmage Showdown replay, and renders docs/scrimmage/index.html.
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {
  normalizeBotNickname,
  toSI,
  validateConceptBot,
} from './concept-bot.mjs';
import {
  resolveDefaultReplayMode,
  runTournament,
  tCritical95,
} from './concept-tournament.mjs';
import {
  pinnedKernelRevision,
  resolveKernelCliPython,
} from './game-runtime.mjs';
import {
  BRAND_ICON,
  BRAND_MARK,
  esc,
  inlineThemeFonts,
  PIT_BASE_CSS,
  PIT_MODAL_CSS,
  PIT_PHASE_SWITCHER_CSS,
  PIT_PILLS_CSS,
  renderPhaseSwitcherHtml,
  renderPhaseSwitcherScript,
  renderPill,
  renderViewerModalHtml,
  renderViewerModalScript,
} from './ui/pit-deck-kit.mjs';
import {writeJsonAtomicLf} from './ui/workbench-core.mjs';

export const SCRIMMAGE_SCHEMA = 'agent-frc/concept-scrimmage@1';
export const MAX_STUDY_ROLES = 8;

const CONCEPT_CHECK_SCRIPT = fileURLToPath(new URL('./concept-check.mjs', import.meta.url));
const CONCEPT_REHEARSAL_PY = fileURLToPath(new URL('./concept_rehearsal.py', import.meta.url));
const HEX64_RE = /^[a-f0-9]{64}$/;

export const USAGE = [
  'Usage: node scripts/concept-scrimmage.mjs [options]',
  '',
  'Sources (supply at least 2 distinct entries):',
  '  --branch SPEC              [label=]<git-ref>[:<candidateId>] (repeatable)',
  '  --branch-glob PATTERN      Resolve Git refs via git for-each-ref (repeatable)',
  '  --bot SPEC                 <label>=<concept.json>[:<behavior.json>] (repeatable)',
  '',
  'Ingestion & checking:',
  '  --nickname SPEC            <branchOrLabel>=<nickname> (repeatable; <= 60 chars)',
  '  --strict-cp4               Require kickoff/concept-selection.json on Git branches',
  '  --skip-infeasible          Exclude infeasible bots from simulation (default: true)',
  '  --include-infeasible       Attempt simulation even for bots failing concept-check',
  '  --season ID                Override season ID for concept-check',
  '  --snapshot FILE            Override rules snapshot for concept-check',
  '  --event ID                 Event context ID for concept-check (repeatable)',
  '  --reading ID               Modeled reading ID for concept-check',
  '  --kernel-revision SHA      Kernel revision for concept-check (default: pinned)',
  '  --game-runtime DIR         Managed game runtime directory',
  '',
  'Evaluation & replay:',
  '  --project DIR              Host project directory (default: cwd)',
  '  --kickoff-dir DIR          Host kickoff directory (default: <project>/kickoff)',
  '  --scenario FILE            Host scenario JSON (default: kickoff/scenario.json)',
  '  --ecosystems-dir DIR       Host ecosystems dir (default: <kickoff-dir>/ecosystems)',
  '  --seeds LIST               Comma-separated positive integer seeds (default: 1)',
  '  --workers N                Parallel worker processes for evaluation',
  '  --seconds S                Match horizon seconds override',
  '  --max-matches N            Safety ceiling per study batch',
  '  --allow-long               Allow batches exceeding default time guideline',
  '  --matchup SPEC             blue=a,b,c red=d,e,f (or "blue=a,b,c;red=d,e,f")',
  '  --blue LIST                Comma-separated 3 entries for BLUE alliance',
  '  --red LIST                 Comma-separated 3 entries for RED alliance',
  '  --replay-mode MODE         kinematic | physics3d (default: auto)',
  '  --no-replay                Skip 3v3 Scrimmage Showdown replay generation',
  '',
  'Output:',
  '  --out-dir DIR              Artifacts dir (default: <project>/kickoff/scrimmage)',
  '  --site-dir DIR             Showcase dir (default: <project>/docs/scrimmage)',
  '  --title TEXT               Showcase title (default: Concept Scrimmage Arena)',
  '  -h, --help                 Show this help',
].join('\n');

const SCRIMMAGE_CSS = `
.scr-hero{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:14px 24px;margin:.2rem 0 1.1rem}
.scr-hero-stats{display:flex;flex-wrap:wrap;gap:7px;margin-top:.5rem}
.scr-stat{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid var(--line);border-radius:4px;background:var(--card);font:600 .76rem var(--mono);color:var(--navy)}
.scr-stat strong{color:var(--ink)}
.scr-showdown-board{background:linear-gradient(135deg,#0f2447 0%,#16325f 62%,#10223e 100%);color:#f4f8fc;border:1px solid #091833;border-top:4px solid var(--accent);border-radius:6px;padding:14px 18px;margin:.6rem 0 1.4rem;box-shadow:0 12px 28px rgba(9,24,51,.16)}
.scr-showdown-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px 16px;padding-bottom:10px;border-bottom:1px solid rgba(255,255,255,.14);margin-bottom:12px}
.scr-showdown-kicker{margin:0;font:700 .68rem var(--mono);letter-spacing:.12em;text-transform:uppercase;color:#ffb984}
.scr-showdown-title{margin:2px 0 0;font:700 1.5rem var(--display);color:#ffffff;letter-spacing:.01em}
.scr-showdown-grid{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:12px 16px;align-items:center}
.scr-alliance-col{display:grid;gap:6px;min-width:0}
.scr-alliance-label{font:700 .7rem var(--mono);letter-spacing:.1em;text-transform:uppercase;display:flex;justify-content:space-between;align-items:center;padding-bottom:3px;border-bottom:2px solid rgba(255,255,255,.2)}
.scr-alliance-col--blue .scr-alliance-label{border-bottom-color:#60a5fa;color:#bfdbfe}
.scr-alliance-col--red .scr-alliance-label{border-bottom-color:#f87171;color:#fecaca}
.scr-slot{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 9px;border-radius:4px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.12);min-width:0}
.scr-slot-main{min-width:0;overflow:hidden}
.scr-slot-name{display:block;font:700 .88rem var(--body);color:#ffffff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.scr-slot-sub{display:block;font:500 .68rem var(--mono);color:#bfd2e8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.scr-vs-center{text-align:center;padding:8px 14px;border-radius:6px;background:rgba(9,24,51,.55);border:1px solid rgba(255,255,255,.18);min-width:118px}
.scr-vs-score{font:700 2.05rem/1 var(--display);color:#ffffff;font-variant-numeric:tabular-nums;white-space:nowrap}
.scr-vs-score .scr-s-blue{color:#93c5fd}
.scr-vs-score .scr-s-red{color:#fca5a5}
.scr-vs-tag{margin-top:4px;font:600 .66rem var(--mono);letter-spacing:.08em;text-transform:uppercase;color:#ffb984}
.scr-watch-btn{display:inline-flex;align-items:center;gap:6px;padding:8px 15px;border-radius:4px;font:700 .88rem var(--body);text-decoration:none;background:var(--accent);color:var(--ink);border:1px solid #b55414;cursor:pointer;white-space:nowrap;transition:background .12s ease,transform .12s ease}
.scr-watch-btn:hover{background:#ffa364;transform:translateY(-1px)}
.scr-watch-btn:focus-visible{outline:2px solid #ffffff;outline-offset:2px}
.scr-watch-btn.is-secondary{background:rgba(255,255,255,.12);color:#ffffff;border-color:rgba(255,255,255,.35)}
.scr-watch-btn.is-secondary:hover{background:rgba(255,255,255,.22)}
.scr-podium{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;align-items:end;margin:.9rem 0 1.6rem}
.scr-podium-card{background:var(--card);border:1px solid var(--line);border-top:5px solid var(--navy);border-radius:5px;padding:14px 16px;display:flex;flex-direction:column;gap:8px;box-shadow:0 4px 14px rgba(15,36,71,.07);animation:scrRise .36s ease-out both}
.scr-podium-card--1{border-top:6px solid var(--accent);background:linear-gradient(180deg,#fff9f4 0%,#ffffff 48%);min-height:228px;box-shadow:0 12px 30px rgba(255,140,66,.16);animation-delay:.05s}
.scr-podium-card--2{border-top-color:#3b6b94;min-height:198px;animation-delay:.12s}
.scr-podium-card--3{border-top-color:#9b5b2a;min-height:184px;animation-delay:.18s}
@keyframes scrRise{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}
.scr-podium-rank{display:flex;justify-content:space-between;align-items:center;gap:8px}
.scr-rank-num{font:700 2rem/1 var(--display);color:var(--navy);font-variant-numeric:tabular-nums}
.scr-podium-card--1 .scr-rank-num{color:#b54a0e;font-size:2.4rem}
.scr-podium-nick{margin:0;font:700 1.38rem/1.12 var(--display);color:var(--navy)}
.scr-podium-team{margin:0;font:600 .86rem var(--body);color:var(--muted)}
.scr-podium-margin{font:700 1.5rem/1 var(--display);color:var(--good);font-variant-numeric:tabular-nums;margin-top:auto;padding-top:8px;border-top:1px solid #e4ecef;display:flex;justify-content:space-between;align-items:baseline;gap:8px}
.scr-podium-margin.neg{color:#932917}
.scr-podium-margin small{font:500 .72rem var(--mono);color:var(--muted)}
.scr-controls{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:.6rem 0 .85rem}
.scr-filter-group{display:flex;flex-wrap:wrap;gap:5px}
.scr-filter-btn{padding:4px 10px;border-radius:999px;border:1px solid var(--line);background:var(--card);color:var(--navy);font:600 .76rem var(--mono);cursor:pointer;transition:background .12s ease,border-color .12s ease}
.scr-filter-btn:hover{background:#e8eff6;border-color:#98b0c4}
.scr-filter-btn.is-active{background:var(--navy);color:#ffffff;border-color:var(--navy)}
.scr-search{flex:1 1 200px;min-width:170px;max-width:340px;margin-left:auto;padding:5px 10px;border:1px solid var(--line);border-radius:4px;background:var(--card);font:500 .88rem var(--body);color:var(--ink)}
.scr-search:focus{outline:2px solid var(--accent);outline-offset:1px}
.scr-table-wrap{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:5px;box-shadow:0 3px 12px rgba(15,36,71,.05)}
.scr-table{width:100%;border-collapse:collapse;font-size:.87rem;min-width:820px}
.scr-table th{background:var(--navy);color:#eef5fc;font:700 .69rem var(--mono);letter-spacing:.06em;text-transform:uppercase;text-align:left;padding:9px 10px;white-space:nowrap}
.scr-table th.n,.scr-table td.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.scr-table td{padding:10px;border-bottom:1px solid #e4ecef;vertical-align:top}
.scr-table tr:last-child td{border-bottom:0}
.scr-table tbody tr:hover{background:#f5f9fc}
.scr-table tr.is-infeasible{background:#fdf6f5}
.scr-table tr[hidden]{display:none!important}
.scr-nick{font:700 .96rem var(--body);color:var(--navy)}
.scr-bot-id{font:500 .72rem var(--mono);color:var(--muted);overflow-wrap:anywhere}
.scr-team-line{font:600 .86rem var(--body);color:var(--ink)}
.scr-meta-pills{display:flex;flex-wrap:wrap;gap:4px;margin-top:3px;align-items:center}
.scr-sha{font:500 .67rem var(--mono);padding:1px 5px;border-radius:3px;background:#edf3f8;border:1px solid #cfdde8;color:#27425d}
.scr-branch{font:600 .67rem var(--mono);padding:1px 5px;border-radius:3px;background:#eaf2fb;border:1px solid #9fc0e6;color:#14407a}
.scr-specs{font:500 .76rem var(--mono);color:var(--ink);line-height:1.45;white-space:nowrap}
.scr-finding{margin-top:4px;font-size:.76rem;color:#932917;line-height:1.35;max-width:260px}
.scr-margin-val{font:700 .96rem var(--mono);color:var(--good)}
.scr-margin-val.neg{color:#932917}
.scr-ci{display:block;font:500 .68rem var(--mono);color:var(--muted)}
.scr-infeasible-box{margin-top:1.4rem;background:#fff6f4;border:1px solid #e1a79d;border-left:4px solid #b43a24;border-radius:4px;padding:12px 16px}
.scr-infeasible-box h2{margin:0 0 .45rem;font-size:1.2rem;color:#932917}
.scr-infeasible-list{margin:0;padding-left:1.2rem;display:grid;gap:5px;font-size:.88rem}
.scr-footer{margin-top:2rem;padding-top:1rem;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;font:500 .78rem var(--mono);color:var(--muted)}
.scr-footer a{color:var(--navy);font-weight:700;text-decoration:none}
.scr-footer a:hover{text-decoration:underline}
.scr-empty{padding:18px;text-align:center;color:var(--muted);font-size:.9rem}
.scr-empty[hidden]{display:none}
@media (max-width:860px){
  .scr-showdown-grid{grid-template-columns:1fr}
  .scr-podium{grid-template-columns:1fr;align-items:stretch}
  .scr-podium-card--1{order:-1;min-height:0}
  .scr-podium-card--2,.scr-podium-card--3{min-height:0}
}
@media (prefers-reduced-motion:reduce){
  .scr-podium-card{animation:none}
  .scr-watch-btn,.scr-filter-btn{transition:none}
}
`;

const sha256Bytes = bytes => createHash('sha256').update(bytes).digest('hex');
const round3 = n => Number(Number(n).toFixed(3));
const tidy = n => Number(Number(n).toPrecision(12));
const posix = p => String(p).split(path.sep).join('/');
const decodeJson = bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));

export function toSafeSlug(raw, fallback = 'bot') {
  const s = String(raw ?? '')
    .toLowerCase()
    .replace(/^refs\/(?:heads|remotes|tags)\//, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 48);
  return s && /^[a-z0-9]/.test(s) ? s : fallback;
}

export function makeUniqueSlug(raw, usedSlugs, fallback = 'bot') {
  const base = toSafeSlug(raw, fallback);
  if (!usedSlugs.has(base)) {
    usedSlugs.add(base);
    return base;
  }
  let n = 2;
  while (usedSlugs.has(`${base}-${n}`)) n++;
  const unique = `${base}-${n}`;
  usedSlugs.add(unique);
  return unique;
}

export function parseBranchSpec(spec) {
  const s = String(spec ?? '').trim();
  if (!s) throw Error('Empty --branch value.');
  let label = null;
  let rest = s;
  const eq = s.indexOf('=');
  if (eq > 0) {
    label = s.slice(0, eq).trim();
    rest = s.slice(eq + 1).trim();
    if (!label || !rest) throw Error(`Invalid --branch spec "${spec}": expected [label=]<git-ref>[:<candidateId>].`);
  }
  let ref = rest;
  let candidateId = null;
  const colon = rest.indexOf(':');
  if (colon > 0) {
    ref = rest.slice(0, colon).trim();
    candidateId = rest.slice(colon + 1).trim() || null;
  }
  if (!ref) throw Error(`Invalid --branch spec "${spec}": missing git ref.`);
  return {kind: 'branch', raw: s, label: label || ref, ref, candidateId};
}

export function parseBotSpec(spec) {
  const s = String(spec ?? '').trim();
  const eq = s.indexOf('=');
  if (eq <= 0 || eq === s.length - 1) {
    throw Error(`Invalid --bot spec "${spec}": expected <label>=<concept.json>[:<behavior.json>].`);
  }
  const label = s.slice(0, eq).trim();
  const rhs = s.slice(eq + 1).trim();
  if (!label || !rhs) throw Error(`Invalid --bot spec "${spec}": expected <label>=<concept.json>[:<behavior.json>].`);
  let conceptPath = rhs;
  let behaviorPath = null;
  // Support Windows drive prefixes such as C:\path\bot.json:C:\path\beh.json.
  const winSplit = /^([A-Za-z]:[\\/][^:]+):(.+)$/.exec(rhs);
  if (winSplit) {
    conceptPath = winSplit[1].trim();
    behaviorPath = winSplit[2].trim() || null;
  } else if (!/^[A-Za-z]:[\\/]/.test(rhs)) {
    const colon = rhs.indexOf(':');
    if (colon > 0) {
      conceptPath = rhs.slice(0, colon).trim();
      behaviorPath = rhs.slice(colon + 1).trim() || null;
    }
  }
  return {kind: 'file', raw: s, label, conceptPath, behaviorPath};
}

export function parseNicknameSpec(spec) {
  const s = String(spec ?? '').trim();
  const eq = s.indexOf('=');
  if (eq <= 0) throw Error(`Invalid --nickname spec "${spec}": expected <branchOrLabel>=<nickname>.`);
  const key = s.slice(0, eq).trim();
  const nick = normalizeBotNickname(s.slice(eq + 1));
  if (!key) throw Error(`Invalid --nickname spec "${spec}": missing branch or label.`);
  return {key, nickname: nick};
}

export function parseMatchupToken(spec) {
  const out = {};
  const parts = String(spec ?? '').split(/[;\s]+/).map(p => p.trim()).filter(Boolean);
  for (const part of parts) {
    const m = /^(blue|red)=(.+)$/i.exec(part);
    if (!m) throw Error(`Invalid --matchup segment "${part}": expected blue=a,b,c or red=d,e,f.`);
    const side = m[1].toLowerCase();
    const list = m[2].split(',').map(v => v.trim()).filter(Boolean);
    if (list.length !== 3) throw Error(`--matchup ${side} must list exactly 3 entries (got ${list.length}).`);
    out[side] = list;
  }
  return out;
}

function gitRun(projectRoot, args, {encoding = 'utf8', allowFail = false} = {}) {
  try {
    return execFileSync('git', ['-C', projectRoot, ...args], {
      encoding,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    if (allowFail) return null;
    const msg = String(err.stderr || err.message || 'git command failed').trim();
    throw Error(`Git error (${args.join(' ')}): ${msg}`);
  }
}

export function resolveBranchGlob(projectRoot, pattern) {
  const out = gitRun(projectRoot, ['for-each-ref', '--format=%(refname:short)', pattern]);
  const refs = String(out ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!refs.length) {
    throw Error(`--branch-glob "${pattern}" matched zero Git refs.`);
  }
  return refs;
}

function gitShowText(projectRoot, commitSha, repoRelPath) {
  const cleanRel = String(repoRelPath ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!cleanRel || cleanRel.startsWith('/') || cleanRel.split('/').includes('..')) return null;
  const buf = gitRun(projectRoot, ['show', `${commitSha}:${cleanRel}`], {encoding: 'buffer', allowFail: true});
  if (!buf) return null;
  return buf;
}

function readGitJson(projectRoot, commitSha, repoRelPath) {
  const buf = gitShowText(projectRoot, commitSha, repoRelPath);
  if (!buf) return null;
  return {bytes: buf, doc: decodeJson(buf)};
}

function resolveGitPinBytes(projectRoot, commitSha, rawRef, baseSubdir = 'kickoff') {
  const fileStr = typeof rawRef === 'string' ? rawRef : rawRef?.file;
  if (!fileStr || typeof fileStr !== 'string') return null;
  const clean = fileStr.replace(/\\/g, '/').replace(/^\.\//, '');
  const candidates = [];
  if (clean.startsWith(`${baseSubdir}/`)) candidates.push(clean);
  else candidates.push(`${baseSubdir}/${clean}`, clean);
  for (const rel of candidates) {
    const resolved = path.posix.normalize(rel);
    if (resolved.startsWith('..') || path.posix.isAbsolute(resolved)) continue;
    const buf = gitShowText(projectRoot, commitSha, resolved);
    if (buf) return {repoPath: resolved, bytes: buf};
  }
  return null;
}

function resolveNickname({cliNicknames, branchNickMap, origCandidateId, origConceptId, conceptDoc, label, ref}) {
  const cliCandidates = [label, ref, origCandidateId, origConceptId].filter(Boolean);
  for (const k of cliCandidates) {
    if (cliNicknames.has(k)) {
      const val = cliNicknames.get(k);
      if (val) return {nickname: val, nicknameSource: 'cli'};
    }
  }
  if (branchNickMap && typeof branchNickMap === 'object') {
    for (const idKey of [origCandidateId, origConceptId].filter(Boolean)) {
      if (typeof branchNickMap[idKey] === 'string') {
        try {
          const val = normalizeBotNickname(branchNickMap[idKey]);
          if (val) return {nickname: val, nicknameSource: 'bot-nicknames'};
        } catch { /* ignore invalid branch nickname */ }
      }
    }
  }
  if (typeof conceptDoc?.nickname === 'string') {
    try {
      const val = normalizeBotNickname(conceptDoc.nickname);
      if (val) return {nickname: val, nicknameSource: 'concept'};
    } catch { /* ignore invalid concept nickname */ }
  }
  return {nickname: null, nicknameSource: null};
}

export function ingestGitEntry(projectRoot, spec, {strictCp4 = false, cliNicknames = new Map()} = {}) {
  const shaRaw = gitRun(projectRoot, ['rev-parse', '--verify', '--quiet', `${spec.ref}^{commit}`], {allowFail: true});
  const commitSha = shaRaw ? String(shaRaw).trim() : '';
  if (!/^[a-f0-9]{40}$/.test(commitSha)) {
    throw Error(`Unknown Git ref "${spec.ref}" (label "${spec.label}"). Verify the branch, tag, or commit exists.`);
  }
  const shortSha = commitSha.slice(0, 7);

  const selLoaded = readGitJson(projectRoot, commitSha, 'kickoff/concept-selection.json');
  const poolLoaded = readGitJson(projectRoot, commitSha, 'kickoff/candidate-pool.json');
  const archLoaded = readGitJson(projectRoot, commitSha, 'kickoff/archetype-approval.json');
  const nickLoaded = readGitJson(projectRoot, commitSha, 'kickoff/bot-nicknames.json');
  const branchNickMap = nickLoaded?.doc?.nicknames && typeof nickLoaded.doc.nicknames === 'object'
    ? nickLoaded.doc.nicknames
    : {};

  let selectionStage = null;
  let origCandidateId = null;
  let teamName = spec.label;
  let conceptLoaded = null;
  let behaviorLoaded = null;
  let overrides = null;

  // 1. Primary: CP4 concept-selection.json (unless an explicit candidateId requests a specific CP3b/CP2 candidate)
  if (selLoaded?.doc && !spec.candidateId) {
    const sel = selLoaded.doc;
    const chosenId = typeof sel.selected === 'string'
      ? sel.selected.trim()
      : (typeof sel.candidate === 'string' ? sel.candidate.trim() : '');
    if (chosenId) {
      selectionStage = 'CP4-selected';
      origCandidateId = chosenId;
      teamName = sel.actor?.who?.trim() || sel.recordedBy?.trim() || sel.selectedBy?.trim() || spec.label;
      const poolCand = Array.isArray(poolLoaded?.doc?.candidates)
        ? poolLoaded.doc.candidates.find(c => c?.id === chosenId)
        : null;
      if (poolCand?.concept) conceptLoaded = resolveGitPinBytes(projectRoot, commitSha, poolCand.concept);
      if (!conceptLoaded && sel.concept) conceptLoaded = resolveGitPinBytes(projectRoot, commitSha, sel.concept);
      if (!conceptLoaded && sel.conceptRef) conceptLoaded = resolveGitPinBytes(projectRoot, commitSha, sel.conceptRef);
      if (!conceptLoaded) conceptLoaded = resolveGitPinBytes(projectRoot, commitSha, `concepts/${chosenId}.json`);
      if (poolCand?.behavior) behaviorLoaded = resolveGitPinBytes(projectRoot, commitSha, poolCand.behavior);
      if (poolCand?.overrides && typeof poolCand.overrides === 'object') overrides = {...poolCand.overrides};
    }
  }

  // 2. Workshop fallback 1: CP3b candidate-pool.json
  if (!conceptLoaded && !strictCp4 && Array.isArray(poolLoaded?.doc?.candidates) && poolLoaded.doc.candidates.length) {
    const cands = poolLoaded.doc.candidates;
    let cand = null;
    if (spec.candidateId) {
      cand = cands.find(c => c?.id === spec.candidateId);
      if (!cand) {
        throw Error(`Branch "${spec.ref}" candidate-pool.json does not contain candidate "${spec.candidateId}".`);
      }
    } else {
      cand = cands.find(c => c?.baselineControl !== true) ?? cands[0];
    }
    selectionStage = 'CP3b-candidate';
    origCandidateId = String(cand.id || '').trim();
    teamName = poolLoaded.doc.actor?.who?.trim() || spec.label;
    conceptLoaded = resolveGitPinBytes(projectRoot, commitSha, cand.concept);
    if (cand.behavior) behaviorLoaded = resolveGitPinBytes(projectRoot, commitSha, cand.behavior);
    if (cand.overrides && typeof cand.overrides === 'object') overrides = {...cand.overrides};
  }

  // 3. Workshop fallback 2: CP2 archetype-approval.json
  if (!conceptLoaded && !strictCp4 && Array.isArray(archLoaded?.doc?.archetypes) && archLoaded.doc.archetypes.length) {
    const archs = archLoaded.doc.archetypes;
    let arch = null;
    if (spec.candidateId) {
      arch = archs.find(a => a?.id === spec.candidateId);
      if (!arch) {
        throw Error(`Branch "${spec.ref}" archetype-approval.json does not contain archetype "${spec.candidateId}".`);
      }
    } else {
      arch = archs[0];
    }
    selectionStage = 'CP2-archetype';
    origCandidateId = String(arch.id || '').trim();
    teamName = archLoaded.doc.actor?.who?.trim() || spec.label;
    conceptLoaded = resolveGitPinBytes(projectRoot, commitSha, arch.bot);
    if (arch.behavior) behaviorLoaded = resolveGitPinBytes(projectRoot, commitSha, arch.behavior);
    if (arch.overrides && typeof arch.overrides === 'object') overrides = {...arch.overrides};
  }

  if (!conceptLoaded) {
    const remedy = strictCp4
      ? 'Branch has no kickoff/concept-selection.json (--strict-cp4 enabled).'
      : 'Branch has no readable CP4 concept-selection.json, CP3b candidate-pool.json, or CP2 archetype-approval.json with an accessible concept@1 file.';
    throw Error(`Cannot ingest branch "${spec.ref}" (label "${spec.label}"): ${remedy}`);
  }

  const conceptDoc = decodeJson(conceptLoaded.bytes);
  validateConceptBot(conceptDoc);
  const origConceptId = conceptDoc.id;
  const {nickname, nicknameSource} = resolveNickname({
    cliNicknames,
    branchNickMap,
    origCandidateId: origCandidateId || origConceptId,
    origConceptId,
    conceptDoc,
    label: spec.label,
    ref: spec.ref,
  });

  return {
    sourceKind: 'branch',
    label: spec.label,
    ref: spec.ref,
    commitSha,
    shortSha,
    selectionStage,
    teamName,
    origId: origCandidateId || origConceptId,
    origConceptId,
    conceptSourcePath: conceptLoaded.repoPath,
    conceptDoc,
    behaviorSourcePath: behaviorLoaded?.repoPath ?? null,
    behaviorBytes: behaviorLoaded?.bytes ?? null,
    overrides,
    nickname,
    nicknameSource,
  };
}

export function ingestBotFileEntry(baseDir, spec, {cliNicknames = new Map()} = {}) {
  const conceptAbs = path.resolve(baseDir, spec.conceptPath);
  if (!existsSync(conceptAbs)) {
    throw Error(`Concept file not found for --bot "${spec.label}": ${conceptAbs}`);
  }
  const conceptDoc = decodeJson(readFileSync(conceptAbs));
  validateConceptBot(conceptDoc);
  let behaviorBytes = null;
  let behaviorSourcePath = null;
  if (spec.behaviorPath) {
    const behAbs = path.resolve(baseDir, spec.behaviorPath);
    if (!existsSync(behAbs)) {
      throw Error(`Behavior file not found for --bot "${spec.label}": ${behAbs}`);
    }
    behaviorBytes = readFileSync(behAbs);
    behaviorSourcePath = posix(path.relative(baseDir, behAbs));
  }
  const {nickname, nicknameSource} = resolveNickname({
    cliNicknames,
    branchNickMap: {},
    origCandidateId: conceptDoc.id,
    origConceptId: conceptDoc.id,
    conceptDoc,
    label: spec.label,
    ref: null,
  });
  return {
    sourceKind: 'file',
    label: spec.label,
    ref: null,
    commitSha: null,
    shortSha: null,
    selectionStage: 'local-file',
    teamName: spec.label,
    origId: conceptDoc.id,
    origConceptId: conceptDoc.id,
    conceptSourcePath: posix(path.relative(baseDir, conceptAbs)),
    conceptDoc,
    behaviorSourcePath,
    behaviorBytes,
    overrides: null,
    nickname,
    nicknameSource,
  };
}

export function extractConceptSpecs(doc) {
  const drive = doc?.drive?.type || 'swerve';
  let massLb = null;
  if (doc?.mass && typeof doc.mass === 'object') {
    const raw = Number.isFinite(doc.mass.max) ? doc.mass.max : doc.mass.value;
    if (Number.isFinite(raw) && typeof doc.mass.unit === 'string') {
      massLb = Number((toSI(raw, 'mass', doc.mass.unit) / 0.45359237).toFixed(1));
    }
  }
  const capEntries = Object.entries(doc?.storage?.capacity ?? {})
    .map(([piece, q]) => (q && Number.isFinite(q.value) ? `${Math.round(q.value)} ${piece}` : null))
    .filter(Boolean);
  const pieces = capEntries.length ? capEntries.join(', ') : '—';
  let climb = 'none';
  if (doc?.endgame && typeof doc.endgame === 'object') {
    const ct = doc.endgame.climbTime?.value;
    const lvl = doc.endgame.level || doc.endgame.kind || 'climb';
    climb = Number.isFinite(ct) ? `${lvl} (${ct}${doc.endgame.climbTime.unit || 's'})` : String(lvl);
  }
  return {drive, massLb, pieces, climb};
}

export function writeNamespacedEntry(entry, outAbs, usedSlugs) {
  const entrySlug = makeUniqueSlug(entry.label || entry.ref || entry.origId, usedSlugs, 'bot');
  const safeOrig = toSafeSlug(entry.origId || entry.origConceptId, 'concept');
  const namespacedId = `${entrySlug}--${safeOrig}`;
  const botsDir = path.join(outAbs, 'bots');
  const behDir = path.join(outAbs, 'behaviors');
  mkdirSync(botsDir, {recursive: true});

  const cloned = structuredClone(entry.conceptDoc);
  cloned.id = namespacedId;
  // Strip optional UI-only nickname before writing concept@1 JSON so kernel robot-limit checks accept it cleanly.
  delete cloned.nickname;
  validateConceptBot(cloned);

  const conceptText = JSON.stringify(cloned, null, 2) + '\n';
  const conceptBytes = Buffer.from(conceptText, 'utf8');
  const conceptAbs = path.join(botsDir, `${namespacedId}.json`);
  writeFileSync(conceptAbs, conceptBytes);

  let behaviorAbs = null;
  let behaviorSha256 = null;
  if (entry.behaviorBytes) {
    mkdirSync(behDir, {recursive: true});
    const rawBehName = entry.behaviorSourcePath
      ? path.posix.basename(entry.behaviorSourcePath, path.posix.extname(entry.behaviorSourcePath))
      : 'behavior';
    const safeBeh = toSafeSlug(rawBehName, 'behavior');
    behaviorAbs = path.join(behDir, `${entrySlug}--${safeBeh}.json`);
    writeFileSync(behaviorAbs, entry.behaviorBytes);
    behaviorSha256 = sha256Bytes(entry.behaviorBytes);
  }

  return {
    ...entry,
    entrySlug,
    namespacedId,
    conceptFile: conceptAbs,
    conceptSha256: sha256Bytes(conceptBytes),
    behaviorFile: behaviorAbs,
    behaviorSha256,
    specs: extractConceptSpecs(cloned),
  };
}

function resolveHostGameConfig(projectRoot, kickoffDir, scenarioPath, opts = {}) {
  const gsPath = path.join(kickoffDir, 'game-selection.json');
  const gs = existsSync(gsPath) ? decodeJson(readFileSync(gsPath)) : null;
  const scen = scenarioPath && existsSync(scenarioPath) ? decodeJson(readFileSync(scenarioPath)) : null;
  const season = opts.season ?? gs?.season ?? gs?.game?.season ?? scen?.season ?? null;
  let snapshot = opts.snapshot ? path.resolve(projectRoot, opts.snapshot) : null;
  if (!snapshot && gs?.snapshot) snapshot = path.resolve(path.dirname(gsPath), gs.snapshot);
  if (!snapshot && scen?.seasonSnapshot) snapshot = path.resolve(path.dirname(scenarioPath), scen.seasonSnapshot);
  const events = opts.events?.length
    ? opts.events
    : (Array.isArray(gs?.eventContext?.events) ? gs.eventContext.events : (Array.isArray(gs?.events) ? gs.events : []));
  const reading = opts.reading ?? gs?.reading ?? scen?.reading ?? null;
  const kernelRevision = opts.kernelRevision ?? gs?.kernelRevision ?? gs?.kernel?.revision ?? pinnedKernelRevision;
  return {season, snapshot, events, reading, kernelRevision};
}

export function extractFailedFindings(report) {
  const out = [];
  const limits = report?.limits;
  for (const c of limits?.capacityChecks ?? []) {
    if (c?.status === 'fail') out.push(`capacity:${c.piece || 'storage'} (${c.reason || 'fail'})`);
  }
  const selectedReading = limits?.basis?.reading;
  const matchReading = g => selectedReading === undefined || g.reading === selectedReading;
  for (const g of (limits?.designIntent ?? []).filter(matchReading)) {
    for (const f of g?.findings ?? []) {
      if (f?.status === 'FAIL') out.push(`${f.id || f.rule || 'limit'}: ${f.reason || f.detail || 'FAIL'}`);
    }
  }
  for (const g of (limits?.reply?.readings ?? []).filter(matchReading)) {
    for (const f of g?.findings ?? []) {
      if (f?.status === 'FAIL') out.push(`${f.id || f.rule || 'reply'}: ${f.reason || f.detail || 'FAIL'}`);
    }
  }
  if (limits?.launcherClearance?.ok === false) {
    out.push(`launcherClearance: ${limits.launcherClearance.reason || 'self-obstruction'}`);
  }
  if (!out.length && report?.error) out.push(String(report.error));
  return out;
}

export function screenBotWithConceptCheck(entry, gameCfg, {gameRuntime = null, checkRunner = null} = {}) {
  if (typeof checkRunner === 'function') return checkRunner(entry, gameCfg);
  if (!gameCfg.season && !gameCfg.snapshot) {
    return {checked: false, feasible: true, failedFindings: [], note: 'No season/snapshot found for concept-check.'};
  }
  const args = [CONCEPT_CHECK_SCRIPT, entry.conceptFile, '--kernel-revision', gameCfg.kernelRevision];
  if (gameCfg.snapshot) args.push('--snapshot', gameCfg.snapshot);
  else args.push('--season', String(gameCfg.season));
  for (const ev of gameCfg.events ?? []) args.push('--event', String(ev));
  if (gameCfg.reading) args.push('--reading', String(gameCfg.reading));
  if (gameRuntime) args.push('--game-runtime', path.resolve(gameRuntime));
  const res = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  let parsed = null;
  try {
    const out = String(res.stdout ?? '').trim();
    const first = out.indexOf('{');
    const last = out.lastIndexOf('}');
    if (first >= 0 && last > first) parsed = JSON.parse(out.slice(first, last + 1));
  } catch { /* handled below */ }
  if (res.status === 0) {
    return {checked: true, feasible: true, failedFindings: [], note: null};
  }
  if (res.status === 1 && parsed) {
    return {checked: true, feasible: false, failedFindings: extractFailedFindings(parsed), note: null};
  }
  const errMsg = String(parsed?.error || res.stderr || `concept-check exited ${res.status}`).trim();
  return {checked: false, feasible: false, failedFindings: [`check-error: ${errMsg}`], note: errMsg};
}

export function discoverHostScenario(kickoffDir, explicitScenario = null) {
  if (explicitScenario) {
    const abs = path.resolve(explicitScenario);
    if (!existsSync(abs)) throw Error(`Scenario file not found: ${abs}`);
    return abs;
  }
  const primary = path.join(kickoffDir, 'scenario.json');
  if (existsSync(primary)) return primary;
  const subDir = path.join(kickoffDir, 'scenarios');
  if (existsSync(subDir)) {
    const files = readdirSync(subDir).filter(f => f.endsWith('.json')).sort();
    if (files.length) return path.join(subDir, files[0]);
  }
  return null;
}

export function discoverEcosystemFiles(ecosystemsDir) {
  if (!ecosystemsDir || !existsSync(ecosystemsDir)) return [];
  const st = statSync(ecosystemsDir, {throwIfNoEntry: false});
  if (!st || !st.isDirectory()) return [];
  const found = [];
  for (const name of readdirSync(ecosystemsDir).sort()) {
    if (!name.endsWith('.json')) continue;
    const abs = path.join(ecosystemsDir, name);
    try {
      const doc = decodeJson(readFileSync(abs));
      if (doc?.schema === 'agent-frc/concept-ecosystem@1' || Array.isArray(doc?.peers) || Array.isArray(doc?.robots)) {
        found.push(abs);
      }
    } catch { /* skip non-JSON / unreadable files */ }
  }
  return found;
}

export function shardIntoBatches(entries, maxRoles = MAX_STUDY_ROLES) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  if (entries.length <= maxRoles) {
    return [{id: 'batch-1', anchorId: null, entries: [...entries]}];
  }
  const anchor = entries[0];
  const rest = entries.slice(1);
  const chunkSize = maxRoles - 1;
  const batches = [];
  for (let i = 0; i < rest.length; i += chunkSize) {
    batches.push({
      id: `batch-${batches.length + 1}`,
      anchorId: anchor.namespacedId,
      entries: [anchor, ...rest.slice(i, i + chunkSize)],
    });
  }
  return batches;
}

function pairedMarginsForRole(roleId, contextIds, cellMap, side = 'blue') {
  const opp = side === 'blue' ? 'red' : 'blue';
  const out = [];
  for (const ctxId of contextIds) {
    const cell = cellMap.get(`${roleId}\u0000${ctxId}`);
    if (!cell) return null;
    if (Array.isArray(cell.trials) && cell.trials.length && cell.trials.every(t => t?.score && Number.isFinite(t.score[side]) && Number.isFinite(t.score[opp]))) {
      for (const t of cell.trials) out.push(t.score[side] - t.score[opp]);
    } else if (Number.isFinite(cell.margin)) {
      out.push(cell.margin);
    } else {
      return null;
    }
  }
  return out;
}

function sampleSE(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance / values.length);
}

export function mergeShardedStudyResults(batchResults, orderedEntries, side = 'blue') {
  const contextIds = [];
  const contextSeen = new Set();
  const cellMap = new Map();
  const anchorByBatch = [];

  for (const br of batchResults) {
    for (const c of br.results?.contexts ?? []) {
      if (c?.id && !contextSeen.has(c.id)) {
        contextSeen.add(c.id);
        contextIds.push(c.id);
      }
    }
    for (const cell of br.results?.comparison?.cells ?? []) {
      const key = `${cell.role}\u0000${cell.context}`;
      if (!cellMap.has(key)) cellMap.set(key, cell);
    }
    if (br.anchorId) {
      const rRow = (br.results?.ranking ?? []).find(r => r.id === br.anchorId);
      if (rRow) anchorByBatch.push({batchId: br.batchId, meanMargin: rRow.meanMargin});
    }
  }

  let anchorDrift = 0;
  if (anchorByBatch.length >= 2) {
    const vals = anchorByBatch.map(a => a.meanMargin);
    anchorDrift = round3(Math.max(...vals) - Math.min(...vals));
  }

  const rows = [];
  for (const entry of orderedEntries) {
    const id = entry.namespacedId;
    const margins = [];
    const roleCells = [];
    for (const ctxId of contextIds) {
      const cell = cellMap.get(`${id}\u0000${ctxId}`);
      if (!cell) continue;
      roleCells.push(cell);
      if (Number.isFinite(cell.margin)) margins.push(cell.margin);
    }
    if (!margins.length) continue;
    const meanMargin = tidy(margins.reduce((a, b) => a + b, 0) / margins.length);
    const worstMargin = tidy(Math.min(...margins));
    const paired = pairedMarginsForRole(id, contextIds, cellMap, side);
    const pairedSE = paired ? round3(sampleSE(paired)) : 0;
    const tCrit = paired && paired.length >= 2 ? tCritical95(paired.length - 1) : null;
    const marginCI95 = tCrit !== null ? [round3(meanMargin - tCrit * pairedSE), round3(meanMargin + tCrit * pairedSE)] : null;
    const rpCells = roleCells.filter(c => Number.isFinite(c.meanRp));
    const meanRp = rpCells.length ? round3(rpCells.reduce((s, c) => s + c.meanRp, 0) / rpCells.length) : null;
    const bonusCounts = {};
    const awardSums = {};
    for (const c of roleCells) {
      for (const [k, v] of Object.entries(c.bonusRpRates ?? {})) bonusCounts[k] = (bonusCounts[k] ?? 0) + Number(v);
      for (const [k, v] of Object.entries(c.awardMeans ?? {})) awardSums[k] = (awardSums[k] ?? 0) + Number(v);
    }
    const n = Math.max(1, roleCells.length);
    const avgObj = m => Object.fromEntries(Object.entries(m).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, round3(v / n)]));
    rows.push({
      id,
      meanMargin,
      worstMargin,
      pairedSE,
      marginCI95,
      meanRp,
      bonusRpRates: Object.keys(bonusCounts).length ? avgObj(bonusCounts) : {},
      awardMeans: Object.keys(awardSums).length ? avgObj(awardSums) : {},
      margins: Object.fromEntries(contextIds.filter(cid => cellMap.has(`${id}\u0000${cid}`)).map(cid => [cid, tidy(cellMap.get(`${id}\u0000${cid}`).margin)])),
    });
  }

  rows.sort((a, b) => b.meanMargin - a.meanMargin || b.worstMargin - a.worstMargin || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const ranking = rows.map((r, i) => ({rank: i + 1, ...r}));
  return {
    contexts: contextIds,
    batchCount: batchResults.length,
    anchorId: batchResults[0]?.anchorId ?? null,
    anchorDrift,
    ranking,
  };
}

function buildStudyDocument({batchId, batchEntries, scenarioPath, ecosystemPaths, seeds, outDir, gameCfg}) {
  const studyDir = path.join(outDir, 'studies');
  mkdirSync(studyDir, {recursive: true});
  const relToStudy = abs => posix(path.relative(studyDir, abs));
  const contexts = ecosystemPaths.length
    ? ecosystemPaths.map((ecoAbs, idx) => {
        const ecoSlug = toSafeSlug(path.basename(ecoAbs, '.json'), `eco-${idx + 1}`);
        const ecoBytes = readFileSync(ecoAbs);
        return {
          id: ecoSlug,
          basis: `Host ecosystem ${path.basename(ecoAbs)}`,
          scenario: relToStudy(scenarioPath),
          slot: 'B1',
          ecosystem: {file: relToStudy(ecoAbs), sha256: sha256Bytes(ecoBytes)},
        };
      })
    : [{
        id: 'balanced',
        basis: `Synthesized balanced context from ${path.basename(scenarioPath)}`,
        scenario: relToStudy(scenarioPath),
        slot: 'B1',
      }];

  const roles = batchEntries.map(e => ({
    id: e.namespacedId,
    basis: `${e.teamName} (${e.selectionStage}${e.shortSha ? ` @ ${e.shortSha}` : ''})`,
    concept: {file: relToStudy(e.conceptFile), sha256: e.conceptSha256},
    ...(e.behaviorFile ? {behavior: {file: relToStudy(e.behaviorFile), sha256: e.behaviorSha256}} : {}),
    ...(e.overrides && Object.keys(e.overrides).length ? {overrides: e.overrides} : {}),
  }));

  const studyDoc = {
    schema: 'agent-frc/concept-study@2',
    id: `scrimmage-${batchId}`,
    title: `Concept Scrimmage (${batchId})`,
    side: 'blue',
    mode: 'kinematic',
    seeds,
    conceptSweeps: {defaults: false},
    ...(gameCfg.kernelRevision ? {kernelRevision: gameCfg.kernelRevision} : {}),
    roles,
    contexts,
  };
  const studyPath = path.join(studyDir, `${batchId}.json`);
  writeJsonAtomicLf(studyPath, studyDoc);
  return studyPath;
}

function resolveEntryRef(token, entries) {
  const q = String(token ?? '').trim().toLowerCase();
  if (!q) return null;
  const match = entries.find(e =>
    e.namespacedId.toLowerCase() === q
    || e.entrySlug.toLowerCase() === q
    || e.label.toLowerCase() === q
    || (e.ref && e.ref.toLowerCase() === q)
    || e.origId.toLowerCase() === q
    || (e.nickname && e.nickname.toLowerCase() === q),
  );
  return match ?? null;
}

export function selectShowdownMatchup(rankedEntries, {blueTokens = null, redTokens = null} = {}) {
  if (!Array.isArray(rankedEntries) || rankedEntries.length < 2) {
    throw Error('At least 2 feasible entries are required to build a 3v3 scrimmage showdown.');
  }
  if (blueTokens || redTokens) {
    if (!blueTokens || !redTokens || blueTokens.length !== 3 || redTokens.length !== 3) {
      throw Error('Explicit --matchup requires exactly 3 blue and 3 red entries.');
    }
    const resolveSide = (tokens, side) => tokens.map(tok => {
      const hit = resolveEntryRef(tok, rankedEntries);
      if (!hit) throw Error(`Unknown ${side} matchup entry "${tok}".`);
      return hit;
    });
    return {mode: 'explicit', blue: resolveSide(blueTokens, 'blue'), red: resolveSide(redTokens, 'red')};
  }
  if (rankedEntries.length >= 6) {
    return {
      mode: 'top3-vs-next3',
      blue: rankedEntries.slice(0, 3),
      red: rankedEntries.slice(3, 6),
    };
  }
  const slots = [0, 1, 2, 3, 4, 5].map(i => rankedEntries[i % rankedEntries.length]);
  return {
    mode: 'equitable-fill',
    blue: [slots[0], slots[2], slots[4]],
    red: [slots[1], slots[3], slots[5]],
  };
}

export function findStagedFieldGlb(projectRoot, siteAbs, preferredSha = null) {
  const candidates = [
    path.join(path.dirname(siteAbs), 'field-cache'),
    path.join(projectRoot, 'docs', 'field-cache'),
  ];
  const seen = new Set();
  for (const cacheDir of candidates) {
    const abs = path.resolve(cacheDir);
    if (seen.has(abs) || !existsSync(abs)) continue;
    seen.add(abs);
    if (preferredSha && HEX64_RE.test(preferredSha)) {
      const glb = path.join(abs, preferredSha, 'viewer-field.glb.gz');
      if (existsSync(glb)) {
        return {hash: preferredSha, href: `../../field-cache/${preferredSha}/viewer-field.glb.gz`};
      }
    }
    let names = [];
    try { names = readdirSync(abs).sort(); } catch { continue; }
    for (const name of names) {
      if (!HEX64_RE.test(name)) continue;
      const glb = path.join(abs, name, 'viewer-field.glb.gz');
      if (existsSync(glb)) {
        return {hash: name, href: `../../field-cache/${name}/viewer-field.glb.gz`};
      }
    }
  }
  return null;
}

export function linkFieldGlbInManifest(replayDir, projectRoot, siteAbs) {
  const mfPath = path.join(replayDir, 'manifest.json');
  if (!existsSync(mfPath)) return null;
  const mf = decodeJson(readFileSync(mfPath));
  const found = findStagedFieldGlb(projectRoot, siteAbs, mf?.fieldCadSha256 || null);
  if (!found) return null;
  mf.fieldGlb = found.href;
  if (!mf.fieldCadSha256) mf.fieldCadSha256 = found.hash;
  writeJsonAtomicLf(mfPath, mf);
  return found.href;
}

export function buildScrimmageFinalsScenario(hostScenarioPath, matchup, outAbs) {
  const cfg = decodeJson(readFileSync(hostScenarioPath));
  const finalsPath = path.join(outAbs, 'scrimmage-finals.json');
  const scenarioDir = path.dirname(hostScenarioPath);
  const finalsDir = path.dirname(finalsPath);
  const rebasePath = rel => {
    if (!rel || typeof rel !== 'string' || path.isAbsolute(rel)) return rel;
    return posix(path.relative(finalsDir, path.resolve(scenarioDir, rel)));
  };

  if (cfg.seasonSnapshot) cfg.seasonSnapshot = rebasePath(cfg.seasonSnapshot);
  if (cfg.fieldGeometryDir) cfg.fieldGeometryDir = rebasePath(cfg.fieldGeometryDir);
  if (cfg.fieldCadMap) cfg.fieldCadMap = rebasePath(cfg.fieldCadMap);
  if (typeof cfg.corridorGraph === 'string') cfg.corridorGraph = rebasePath(cfg.corridorGraph);
  if (typeof cfg.customBehaviorsDir === 'string') cfg.customBehaviorsDir = rebasePath(cfg.customBehaviorsDir);
  cfg.id = 'scrimmage-finals';

  const robots = Array.isArray(cfg.robots) ? structuredClone(cfg.robots) : [];
  const assignSide = (sideName, entries) => {
    const sideBots = robots
      .filter(r => String(r?.alliance || '').toUpperCase() === sideName.toUpperCase())
      .sort((a, b) => Number(a.slot ?? 0) - Number(b.slot ?? 0));
    for (let i = 0; i < Math.min(3, entries.length); i++) {
      const r = sideBots[i];
      const e = entries[i];
      if (!r) continue;
      r.bot = posix(path.relative(finalsDir, e.conceptFile));
      if (e.behaviorFile) r.behavior = posix(path.relative(finalsDir, e.behaviorFile));
      else if (r.behavior) r.behavior = rebasePath(r.behavior);
    }
  };
  for (const r of robots) {
    if (r?.bot) r.bot = rebasePath(r.bot);
    if (r?.behavior) r.behavior = rebasePath(r.behavior);
    if (typeof r?.driver === 'string' && (r.driver.endsWith('.json') || r.driver.includes('/') || r.driver.includes('\\'))) {
      r.driver = rebasePath(r.driver);
    }
  }
  assignSide('BLUE', matchup.blue);
  assignSide('RED', matchup.red);
  cfg.robots = robots;

  writeJsonAtomicLf(finalsPath, cfg);
  return finalsPath;
}

function packShowdownReplay({
  hostScenarioPath,
  matchup,
  outAbs,
  siteAbs,
  projectRoot,
  replayMode = null,
  gameRuntime = null,
  seconds = null,
  seed = 1,
  title = 'Concept Scrimmage Finals',
}) {
  const finalsPath = buildScrimmageFinalsScenario(hostScenarioPath, matchup, outAbs);
  const replayDir = path.join(siteAbs, 'replays');
  const resolvedMode = resolveDefaultReplayMode({replayMode, studyDoc: {mode: 'kinematic'}, gameRuntime});
  const py = resolveKernelCliPython({gameRuntime});
  const runOnce = mode => {
    const args = [
      '-B', CONCEPT_REHEARSAL_PY, 'match',
      '--scenario', finalsPath,
      '--mode', mode,
      '--seed', String(seed),
      '--pack-viewer', replayDir,
      '--clean-replays',
      '--run-id', 'scrimmage-finals',
      '--run-title', title,
      '--season-label', title,
      '--no-hydrate-field',
    ];
    if (Number.isFinite(seconds) && seconds > 0) args.push('--seconds', String(seconds));
    return spawnSync(py, args, {encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024});
  };

  let activeMode = resolvedMode;
  let fallbackReason = null;
  let res = runOnce(activeMode);
  if (res.status !== 0 && !replayMode && activeMode === 'physics3d') {
    fallbackReason = String(res.stderr || `physics3d exited ${res.status}`).trim().slice(0, 240);
    activeMode = 'kinematic';
    res = runOnce(activeMode);
  }
  if (res.status !== 0) {
    return {
      available: false,
      mode: activeMode,
      error: String(res.stderr || res.stdout || `concept_rehearsal.py exited ${res.status}`).trim().slice(0, 400),
      fallbackReason,
    };
  }

  const fieldGlb = linkFieldGlbInManifest(replayDir, projectRoot, siteAbs);
  const mfPath = path.join(replayDir, 'manifest.json');
  const mf = existsSync(mfPath) ? decodeJson(readFileSync(mfPath)) : null;
  const run = (mf?.runs ?? []).find(r => r.id === 'scrimmage-finals') ?? mf?.runs?.[0] ?? null;

  return {
    available: true,
    mode: run?.mode || activeMode,
    runId: run?.id || 'scrimmage-finals',
    score: run?.score ?? {blue: null, red: null},
    rankingPoints: run?.rankingPoints ?? null,
    href: `./replays/index.html?run=${encodeURIComponent(run?.id || 'scrimmage-finals')}`,
    fieldGlb,
    fallbackReason,
  };
}

function stageBadge(stage) {
  if (stage === 'CP4-selected') return {label: 'CP4', tone: 'approved'};
  if (stage === 'CP3b-candidate') return {label: 'CP3b', tone: 'exploratory'};
  if (stage === 'CP2-archetype') return {label: 'CP2', tone: 'tweak'};
  return {label: 'FILE', tone: 'flat'};
}

function fmtMargin(n) {
  if (!Number.isFinite(n)) return '—';
  const sign = n > 0 ? '+' : '';
  return `${sign}${Number(n.toFixed(1))}`;
}

function fmtDisplayName(row) {
  return row.nickname ? `“${row.nickname}”` : row.origId;
}

function renderShowdownCard(results) {
  const m = results.matchup;
  const r = results.replay;
  if (!m) return '';
  const slotHtml = (slot, side) => {
    const sb = stageBadge(slot.selectionStage);
    return `<div class="scr-slot" data-side="${side}">
      <div class="scr-slot-main">
        <span class="scr-slot-name">${esc(slot.nickname ? `“${slot.nickname}”` : slot.origId)}</span>
        <span class="scr-slot-sub">${esc(slot.teamName)} · ${esc(slot.label)}${slot.shortSha ? ` @ ${esc(slot.shortSha)}` : ''}</span>
      </div>
      ${renderPill(sb.label, sb.tone)}
    </div>`;
  };
  const bluePts = r?.score?.blue;
  const redPts = r?.score?.red;
  const scoreHtml = r?.available && (Number.isFinite(bluePts) || Number.isFinite(redPts))
    ? `<div class="scr-vs-score"><span class="scr-s-blue">${esc(bluePts ?? '—')}</span> – <span class="scr-s-red">${esc(redPts ?? '—')}</span></div>`
    : `<div class="scr-vs-score">VS</div>`;
  const modeTag = r?.available ? `${String(r.mode).toUpperCase()} 3v3` : '3v3 MATCHUP';
  const watchBtn = r?.available
    ? `<a class="scr-watch-btn" href="${esc(r.href)}" data-showdown-title="${esc(`${results.title || 'Scrimmage'} — 3v3 Showdown (${r.mode})`)}">Watch 3D Scrimmage Showdown</a>`
    : (r?.error ? renderPill('Replay unavailable', 'stale', {title: r.error}) : renderPill('Replay skipped', 'upcoming'));
  const fullLink = r?.available
    ? `<a class="scr-watch-btn is-secondary" href="${esc(r.href)}" target="_blank" rel="noopener">Open Full Tab ↗</a>`
    : '';
  return `<section class="scr-showdown-board" id="showdown-board" aria-label="3v3 Scrimmage Showdown">
    <div class="scr-showdown-head">
      <div>
        <p class="scr-showdown-kicker">Head-to-Head Showdown · ${esc(m.mode.replace(/-/g, ' '))}</p>
        <h2 class="scr-showdown-title">3v3 Scrimmage Finals</h2>
      </div>
      <div class="cta-row" style="margin:0">${watchBtn}${fullLink}</div>
    </div>
    <div class="scr-showdown-grid">
      <div class="scr-alliance-col scr-alliance-col--blue">
        <div class="scr-alliance-label"><span>BLUE Alliance</span><span>${m.blue.length} bots</span></div>
        ${m.blue.map(s => slotHtml(s, 'blue')).join('')}
      </div>
      <div class="scr-vs-center">
        ${scoreHtml}
        <div class="scr-vs-tag">${esc(modeTag)}</div>
        ${r?.fieldGlb ? '<div class="scr-vs-tag" style="color:#a7f3d0">Field CAD linked</div>' : ''}
      </div>
      <div class="scr-alliance-col scr-alliance-col--red">
        <div class="scr-alliance-label"><span>RED Alliance</span><span>${m.red.length} bots</span></div>
        ${m.red.map(s => slotHtml(s, 'red')).join('')}
      </div>
    </div>
  </section>`;
}

function renderPodium(ranked) {
  if (!ranked.length) return '';
  const top = ranked.slice(0, 3);
  const order = top.length === 3 ? [top[1], top[0], top[2]] : top;
  const card = row => {
    const sb = stageBadge(row.selectionStage);
    const neg = Number.isFinite(row.meanMargin) && row.meanMargin < 0 ? ' neg' : '';
    const ci = Array.isArray(row.marginCI95) ? `95% CI [${fmtMargin(row.marginCI95[0])}, ${fmtMargin(row.marginCI95[1])}]` : 'single trial';
    return `<article class="scr-podium-card scr-podium-card--${row.rank}" data-rank="${row.rank}">
      <div class="scr-podium-rank">
        <span class="scr-rank-num">#${row.rank}</span>
        <div style="display:flex;gap:5px;flex-wrap:wrap">
          ${renderPill(sb.label, sb.tone)}
          ${row.feasible ? renderPill('Legal', 'approved') : renderPill('Infeasible', 'stale')}
        </div>
      </div>
      <h3 class="scr-podium-nick">${esc(fmtDisplayName(row))}</h3>
      <p class="scr-podium-team">${esc(row.teamName)} · <span class="scr-branch">${esc(row.label)}</span>${row.shortSha ? ` <span class="scr-sha">${esc(row.shortSha)}</span>` : ''}</p>
      <div class="scr-specs">${esc(row.specs?.drive || 'swerve')} · ${esc(row.specs?.pieces || '—')} · ${row.specs?.massLb != null ? `${esc(row.specs.massLb)} lb` : '—'} · ${esc(row.specs?.climb || 'none')}</div>
      <div class="scr-podium-margin${neg}">
        <span>${esc(fmtMargin(row.meanMargin))} pts</span>
        <small>${esc(ci)}</small>
      </div>
    </article>`;
  };
  return `<section aria-label="Scrimmage podium">
    <h2>Podium</h2>
    <div class="scr-podium">${order.map(card).join('')}</div>
  </section>`;
}

export function renderScrimmageShowcaseHtml(results, {
  staticPhases = [],
  basePath = '../',
  resultsJsonHref = './scrimmage-results.json',
} = {}) {
  const title = results.title || 'Concept Scrimmage Arena';
  const roster = Array.isArray(results.roster) ? results.roster : [];
  const ranked = roster.filter(r => Number.isFinite(r.rank)).sort((a, b) => a.rank - b.rank);
  const infeasible = roster.filter(r => !r.feasible);
  const replay = results.replay ?? null;

  const switcherPhases = staticPhases.length ? staticPhases : [
    {id: 'scrimmage', label: 'Scrimmage', href: 'scrimmage/index.html', version: `${roster.length} bots`, status: 'effective', statusLabel: 'SCRIMMAGE'},
  ];
  const switcherHtml = renderPhaseSwitcherHtml({activePhase: 'scrimmage', phases: switcherPhases, basePath});
  const switcherScript = renderPhaseSwitcherScript({activePhase: 'scrimmage', phasesUrl: `${basePath}phases.json`});

  const rowsHtml = roster.map(r => {
    const sb = stageBadge(r.selectionStage);
    const neg = Number.isFinite(r.meanMargin) && r.meanMargin < 0 ? ' neg' : '';
    const ciText = Array.isArray(r.marginCI95) ? `[${fmtMargin(r.marginCI95[0])}, ${fmtMargin(r.marginCI95[1])}]` : '—';
    const stageKey = r.selectionStage === 'CP4-selected' ? 'cp4'
      : r.selectionStage === 'CP3b-candidate' ? 'cp3b'
        : r.selectionStage === 'CP2-archetype' ? 'cp2' : 'file';
    const searchBlob = [r.nickname, r.origId, r.namespacedId, r.teamName, r.label, r.ref, r.shortSha, r.selectionStage, r.specs?.drive].filter(Boolean).join(' ').toLowerCase();
    const legality = r.feasible
      ? renderPill(r.checked ? 'Legal' : 'Unchecked', r.checked ? 'approved' : 'upcoming')
      : `${renderPill('Infeasible', 'stale')}${r.failedFindings?.length ? `<div class="scr-finding">${esc(r.failedFindings.slice(0, 2).join('; '))}</div>` : ''}`;
    const action = r.feasible && replay?.available
      ? `<a class="scr-watch-btn is-secondary" style="padding:4px 8px;font-size:.76rem;background:var(--navy);color:#fff;border-color:var(--navy)" href="${esc(replay.href)}" data-showdown-title="${esc(`${title} — 3v3 Showdown (${replay.mode})`)}">Showdown 3D</a>`
      : '<span class="muted">—</span>';
    return `<tr class="${r.feasible ? '' : 'is-infeasible'}" data-feasible="${r.feasible ? '1' : '0'}" data-stage="${stageKey}" data-search="${esc(searchBlob)}">
      <td class="n"><strong>${r.rank != null ? `#${r.rank}` : '—'}</strong></td>
      <td>
        <div class="scr-nick">${esc(fmtDisplayName(r))}</div>
        <div class="scr-bot-id">${esc(r.namespacedId)}</div>
      </td>
      <td>
        <div class="scr-team-line">${esc(r.teamName)}</div>
        <div class="scr-meta-pills">
          <span class="scr-branch">${esc(r.label)}</span>
          ${r.shortSha ? `<span class="scr-sha" title="${esc(r.commitSha || '')}">${esc(r.shortSha)}</span>` : ''}
          ${renderPill(sb.label, sb.tone)}
        </div>
      </td>
      <td class="scr-specs">
        <div>${esc(r.specs?.drive || 'swerve')} · ${r.specs?.massLb != null ? `${esc(r.specs.massLb)} lb` : '—'}</div>
        <div>${esc(r.specs?.pieces || '—')} · ${esc(r.specs?.climb || 'none')}</div>
      </td>
      <td>${legality}</td>
      <td class="n">${r.rank != null ? `<span class="scr-margin-val${neg}">${esc(fmtMargin(r.meanMargin))}</span><span class="scr-ci">95% CI ${esc(ciText)}</span>` : '<span class="muted">Excluded</span>'}</td>
      <td class="n">${r.rank != null ? esc(fmtMargin(r.worstMargin)) : '—'}</td>
      <td class="n">${r.meanRp != null ? esc(Number(r.meanRp).toFixed(2)) : '—'}</td>
      <td>${action}</td>
    </tr>`;
  }).join('\n');

  const infeasibleHtml = infeasible.length
    ? `<section class="scr-infeasible-box" id="infeasible-roster" aria-label="Infeasible entries">
        <h2>Excluded by concept-check (${infeasible.length})</h2>
        <ul class="scr-infeasible-list">
          ${infeasible.map(r => `<li><strong>${esc(fmtDisplayName(r))}</strong> (${esc(r.teamName)} · <code>${esc(r.label)}</code>): ${esc(r.failedFindings?.join('; ') || 'Failed native robot-limit screen.')}</li>`).join('')}
        </ul>
      </section>`
    : '';

  const modalHtml = renderViewerModalHtml({
    id: 'scr-replay-modal',
    ariaLabel: '3D Scrimmage Showdown Replay',
    defaultTitle: '3D Scrimmage Showdown',
    defaultOpenHref: replay?.available ? replay.href : '',
    openLabel: 'Open Full Tab ↗',
    closeLabel: '✕ Close (Esc)',
  });
  const modalScript = renderViewerModalScript({
    id: 'scr-replay-modal',
    linkSelector: 'a.scr-watch-btn[data-showdown-title]',
    titleDataAttr: 'showdownTitle',
    defaultTitle: '3D Scrimmage Showdown',
    delegatedFlag: '__agentFrcScrimmageModalBound',
    bindGlobal: '__agentFrcBindScrimmageModal',
    sketchBindGlobal: '__agentFrcBindSketchModal',
  });

  const filterScript = `<script>(function(){
  var q=document.getElementById('scr-search');
  var btns=[].slice.call(document.querySelectorAll('.scr-filter-btn'));
  var rows=[].slice.call(document.querySelectorAll('#scr-leaderboard tbody tr'));
  var empty=document.getElementById('scr-empty');
  var activeFilter='all';
  function apply(){
    var term=q?q.value.trim().toLowerCase():'';
    var shown=0;
    rows.forEach(function(tr){
      var f=tr.getAttribute('data-feasible')==='1';
      var st=tr.getAttribute('data-stage')||'';
      var hay=tr.getAttribute('data-search')||'';
      var okFilter=activeFilter==='all'
        ||(activeFilter==='feasible'&&f)
        ||(activeFilter==='infeasible'&&!f)
        ||(activeFilter===st);
      var okTerm=!term||hay.indexOf(term)!==-1;
      var show=okFilter&&okTerm;
      tr.hidden=!show;
      if(show)shown++;
    });
    if(empty)empty.hidden=shown>0;
  }
  btns.forEach(function(b){
    b.addEventListener('click',function(){
      activeFilter=b.getAttribute('data-filter')||'all';
      btns.forEach(function(x){x.classList.toggle('is-active',x===b);});
      apply();
    });
  });
  if(q)q.addEventListener('input',apply);
})();</script>`;

  const evalMeta = results.evaluation ?? {};
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#0f2447">
  ${BRAND_ICON}
  <title>${esc(title)} · Agent FRC</title>
  <style>${inlineThemeFonts()}${PIT_BASE_CSS}${PIT_PILLS_CSS}${PIT_PHASE_SWITCHER_CSS}${PIT_MODAL_CSS}${SCRIMMAGE_CSS}</style>
</head>
<body>
  <header class="site-header">
    <div class="site-bar">
      <span class="site-brand">${BRAND_MARK}Agent FRC</span>
      <div class="site-bar-right">
        <span class="site-context">Pit Control Deck · Concept Scrimmage</span>
      </div>
    </div>
    ${switcherHtml}
  </header>
  <main>
    <div class="scr-hero">
      <div>
        <p class="eyebrow">Multi-Branch Concept Scrimmage</p>
        <h1>${esc(title)}</h1>
        <p class="lead">Read-only leaderboard pulled directly from branch commits without modifying the host kickoff checkpoints. IDs are namespaced per branch so competing teams never collide.</p>
        <div class="scr-hero-stats">
          <span class="scr-stat">Entries <strong>${roster.length}</strong></span>
          <span class="scr-stat">Feasible <strong>${roster.filter(r => r.feasible).length}</strong></span>
          <span class="scr-stat">Mode <strong>${esc(evalMeta.mode || 'kinematic')}</strong></span>
          <span class="scr-stat">Batches <strong>${esc(evalMeta.batchCount ?? 1)}</strong></span>
          <span class="scr-stat">Contexts <strong>${esc((evalMeta.contexts ?? []).length || 1)}</strong></span>
          <span class="scr-stat">Seeds <strong>${esc((evalMeta.seeds ?? [1]).join(','))}</strong></span>
        </div>
      </div>
    </div>
    ${renderShowdownCard(results)}
    ${renderPodium(ranked)}
    <section aria-label="Full scrimmage leaderboard">
      <h2>Scrimmage Roster &amp; Leaderboard</h2>
      <div class="scr-controls">
        <div class="scr-filter-group" role="group" aria-label="Filter scrimmage entries">
          <button type="button" class="scr-filter-btn is-active" data-filter="all">All (${roster.length})</button>
          <button type="button" class="scr-filter-btn" data-filter="feasible">Feasible (${roster.filter(r => r.feasible).length})</button>
          <button type="button" class="scr-filter-btn" data-filter="infeasible">Infeasible (${infeasible.length})</button>
          <button type="button" class="scr-filter-btn" data-filter="cp4">CP4</button>
          <button type="button" class="scr-filter-btn" data-filter="cp3b">CP3b</button>
          <button type="button" class="scr-filter-btn" data-filter="cp2">CP2</button>
        </div>
        <input id="scr-search" class="scr-search" type="search" placeholder="Search nickname, team, branch, SHA..." aria-label="Search scrimmage entries">
      </div>
      <div class="scr-table-wrap">
        <table class="scr-table" id="scr-leaderboard">
          <thead>
            <tr>
              <th class="n">Rank</th>
              <th>Bot Nickname</th>
              <th>Student Team &amp; Branch</th>
              <th>Drive / Pieces / Mass / Climb</th>
              <th>Legality</th>
              <th class="n">Mean Margin (95% CI)</th>
              <th class="n">Worst Margin</th>
              <th class="n">Mean RP</th>
              <th>Replay</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
        <p class="scr-empty" id="scr-empty" hidden>No scrimmage entries match the current filter.</p>
      </div>
    </section>
    ${infeasibleHtml}
    <footer class="scr-footer">
      <span>Agent FRC · Non-mutating multi-branch scrimmage</span>
      <a href="${esc(resultsJsonHref)}">Scrimmage Results (scrimmage-results.json)</a>
    </footer>
  </main>
  ${modalHtml}
  ${switcherScript}
  ${modalScript}
  ${filterScript}
</body>
</html>
`;
}

export function parseCliArgs(argv) {
  const opts = {
    branches: [],
    branchGlobs: [],
    bots: [],
    nicknames: [],
    events: [],
    strictCp4: false,
    skipInfeasible: true,
    noReplay: false,
    allowLong: false,
    projectRoot: process.cwd(),
    seeds: [1],
    title: 'Concept Scrimmage Arena',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw Error(`Missing value for ${a}.\n${USAGE}`);
      return v;
    };
    if (a === '--help' || a === '-h') return {help: true};
    if (a === '--branch') opts.branches.push(next());
    else if (a === '--branch-glob') opts.branchGlobs.push(next());
    else if (a === '--bot') opts.bots.push(next());
    else if (a === '--nickname') opts.nicknames.push(next());
    else if (a === '--strict-cp4') opts.strictCp4 = true;
    else if (a === '--skip-infeasible') opts.skipInfeasible = true;
    else if (a === '--include-infeasible' || a === '--no-skip-infeasible') opts.skipInfeasible = false;
    else if (a === '--season') opts.season = next();
    else if (a === '--snapshot') opts.snapshot = next();
    else if (a === '--event') opts.events.push(next());
    else if (a === '--reading') opts.reading = next();
    else if (a === '--kernel-revision') opts.kernelRevision = next();
    else if (a === '--game-runtime') opts.gameRuntime = next();
    else if (a === '--project') opts.projectRoot = next();
    else if (a === '--kickoff-dir') opts.kickoffDir = next();
    else if (a === '--scenario') opts.scenario = next();
    else if (a === '--ecosystems-dir') opts.ecosystemsDir = next();
    else if (a === '--seeds') {
      const list = next().split(',').map(v => Number(v.trim()));
      if (!list.length || !list.every(n => Number.isSafeInteger(n) && n >= 1)) {
        throw Error('--seeds requires comma-separated positive integers.');
      }
      opts.seeds = list;
    } else if (a === '--workers') {
      const n = Number(next());
      if (!Number.isInteger(n) || n < 1) throw Error('--workers requires a positive integer.');
      opts.workers = n;
    } else if (a === '--seconds') {
      const s = Number(next());
      if (!Number.isFinite(s) || s <= 0) throw Error('--seconds requires a positive number.');
      opts.seconds = s;
    } else if (a === '--max-matches') {
      const n = Number(next());
      if (!Number.isInteger(n) || n < 1) throw Error('--max-matches requires a positive integer.');
      opts.maxMatches = n;
    } else if (a === '--allow-long') opts.allowLong = true;
    else if (a === '--matchup') {
      const parsed = parseMatchupToken(next());
      if (parsed.blue) opts.blue = parsed.blue;
      if (parsed.red) opts.red = parsed.red;
      // Allow separate second token: --matchup blue=a,b,c red=d,e,f
      if (i + 1 < argv.length && /^(blue|red)=/i.test(argv[i + 1])) {
        const parsed2 = parseMatchupToken(next());
        if (parsed2.blue) opts.blue = parsed2.blue;
        if (parsed2.red) opts.red = parsed2.red;
      }
    } else if (a === '--blue') {
      opts.blue = next().split(',').map(v => v.trim()).filter(Boolean);
    } else if (a === '--red') {
      opts.red = next().split(',').map(v => v.trim()).filter(Boolean);
    } else if (a === '--replay-mode') {
      const m = next();
      if (m !== 'kinematic' && m !== 'physics3d') throw Error('--replay-mode must be kinematic or physics3d.');
      opts.replayMode = m;
    } else if (a === '--no-replay') opts.noReplay = true;
    else if (a === '--out-dir') opts.outDir = next();
    else if (a === '--site-dir') opts.siteDir = next();
    else if (a === '--title') opts.title = next();
    else throw Error(`Unknown argument: ${a}\n${USAGE}`);
  }
  return opts;
}

export async function runConceptScrimmage(opts, {
  log = console.log,
  checkRunner = null,
  tournamentRunner = null,
  replayRunner = null,
} = {}) {
  const projectRoot = path.resolve(opts.projectRoot || process.cwd());
  const kickoffDir = path.resolve(projectRoot, opts.kickoffDir || 'kickoff');
  const outAbs = path.resolve(projectRoot, opts.outDir || path.join('kickoff', 'scrimmage'));
  const siteAbs = path.resolve(projectRoot, opts.siteDir || path.join('docs', 'scrimmage'));
  const ecosystemsDir = path.resolve(projectRoot, opts.ecosystemsDir || path.join(kickoffDir, 'ecosystems'));

  const cliNicknames = new Map();
  for (const raw of opts.nicknames ?? []) {
    const parsed = parseNicknameSpec(raw);
    cliNicknames.set(parsed.key, parsed.nickname);
  }

  const branchSpecs = (opts.branches ?? []).map(parseBranchSpec);
  for (const glob of opts.branchGlobs ?? []) {
    for (const ref of resolveBranchGlob(projectRoot, glob)) {
      branchSpecs.push({kind: 'branch', raw: ref, label: ref, ref, candidateId: null});
    }
  }
  const botSpecs = (opts.bots ?? []).map(parseBotSpec);

  // Deduplicate exact (ref, candidateId) branch specs while keeping distinct labels/candidates.
  const dedupedBranches = [];
  const seenBranchKeys = new Set();
  for (const sp of branchSpecs) {
    const k = `${sp.label}\u0000${sp.ref}\u0000${sp.candidateId ?? ''}`;
    if (seenBranchKeys.has(k)) continue;
    seenBranchKeys.add(k);
    dedupedBranches.push(sp);
  }

  const totalInputs = dedupedBranches.length + botSpecs.length;
  if (totalInputs < 2) {
    throw Error(`Concept scrimmage requires at least 2 distinct entries (got ${totalInputs}). Pass --branch, --branch-glob, or --bot.`);
  }

  mkdirSync(outAbs, {recursive: true});
  mkdirSync(siteAbs, {recursive: true});

  const usedSlugs = new Set();
  const ingested = [];
  for (const sp of dedupedBranches) {
    const rawEntry = ingestGitEntry(projectRoot, sp, {strictCp4: Boolean(opts.strictCp4), cliNicknames});
    ingested.push(writeNamespacedEntry(rawEntry, outAbs, usedSlugs));
  }
  for (const sp of botSpecs) {
    const rawEntry = ingestBotFileEntry(projectRoot, sp, {cliNicknames});
    ingested.push(writeNamespacedEntry(rawEntry, outAbs, usedSlugs));
  }

  const hostScenarioPath = discoverHostScenario(kickoffDir, opts.scenario || null);
  const gameCfg = resolveHostGameConfig(projectRoot, kickoffDir, hostScenarioPath, opts);

  // Screen every imported bot through native concept-check.mjs
  const roster = [];
  for (const entry of ingested) {
    const check = screenBotWithConceptCheck(entry, gameCfg, {
      gameRuntime: opts.gameRuntime || null,
      checkRunner,
    });
    roster.push({...entry, ...check});
  }

  const evalPool = opts.skipInfeasible === false
    ? roster
    : roster.filter(r => r.feasible);

  if (!hostScenarioPath) {
    throw Error(`No host scenario found (looked in ${path.join(kickoffDir, 'scenario.json')} and ${path.join(kickoffDir, 'scenarios')}). Pass --scenario FILE.`);
  }

  let merged = {contexts: [], batchCount: 0, anchorId: null, anchorDrift: 0, ranking: []};
  if (evalPool.length > 0) {
    const ecosystemPaths = discoverEcosystemFiles(ecosystemsDir);
    const batches = shardIntoBatches(evalPool, MAX_STUDY_ROLES);
    const resultsDir = path.join(outAbs, 'results');
    mkdirSync(resultsDir, {recursive: true});
    const batchResults = [];
    for (const batch of batches) {
      const studyPath = buildStudyDocument({
        batchId: batch.id,
        batchEntries: batch.entries,
        scenarioPath: hostScenarioPath,
        ecosystemPaths,
        seeds: opts.seeds ?? [1],
        outDir: outAbs,
        gameCfg,
      });
      const outJson = path.join(resultsDir, `${batch.id}.results.json`);
      const run = typeof tournamentRunner === 'function'
        ? await tournamentRunner({studyPath, outJson, batch, gameCfg, opts})
        : await runTournament(studyPath, {
            outPath: outJson,
            outDir: resultsDir,
            gameRuntime: opts.gameRuntime,
            workers: opts.workers,
            maxMatches: opts.maxMatches,
            allowLong: Boolean(opts.allowLong),
            full: true,
            log,
          });
      if (run?.status !== 'ok') {
        throw Error(`Scrimmage evaluation batch ${batch.id} failed (${run?.reason || run?.status || 'unknown'}).`);
      }
      if (!tournamentRunner) writeJsonAtomicLf(outJson, run.results);
      batchResults.push({batchId: batch.id, anchorId: batch.anchorId, results: run.results});
    }
    merged = mergeShardedStudyResults(batchResults, evalPool, 'blue');
  }

  const rankById = new Map(merged.ranking.map(r => [r.id, r]));
  const finalRoster = roster.map(entry => {
    const rr = rankById.get(entry.namespacedId);
    const {bytes, behaviorBytes, conceptDoc, ...publicEntry} = entry;
    void bytes; void behaviorBytes; void conceptDoc;
    return {
      ...publicEntry,
      rank: rr?.rank ?? null,
      meanMargin: rr?.meanMargin ?? null,
      worstMargin: rr?.worstMargin ?? null,
      pairedSE: rr?.pairedSE ?? null,
      marginCI95: rr?.marginCI95 ?? null,
      meanRp: rr?.meanRp ?? null,
      bonusRpRates: rr?.bonusRpRates ?? {},
      awardMeans: rr?.awardMeans ?? {},
      margins: rr?.margins ?? {},
    };
  }).sort((a, b) => {
    if (a.rank != null && b.rank != null) return a.rank - b.rank;
    if (a.rank != null) return -1;
    if (b.rank != null) return 1;
    return a.namespacedId.localeCompare(b.namespacedId);
  });

  const rankedEntries = finalRoster.filter(r => r.rank != null).map(r => {
    const full = ingested.find(e => e.namespacedId === r.namespacedId);
    return {...r, conceptFile: full?.conceptFile, behaviorFile: full?.behaviorFile};
  });

  let matchup = null;
  let replay = {available: false, skipped: true};
  if (rankedEntries.length >= 2) {
    const chosen = selectShowdownMatchup(rankedEntries, {
      blueTokens: opts.blue || null,
      redTokens: opts.red || null,
    });
    const slimSlot = e => ({
      namespacedId: e.namespacedId,
      entrySlug: e.entrySlug,
      label: e.label,
      origId: e.origId,
      nickname: e.nickname,
      teamName: e.teamName,
      shortSha: e.shortSha,
      selectionStage: e.selectionStage,
      rank: e.rank,
    });
    matchup = {
      mode: chosen.mode,
      blue: chosen.blue.map(slimSlot),
      red: chosen.red.map(slimSlot),
    };
    if (!opts.noReplay) {
      replay = typeof replayRunner === 'function'
        ? await replayRunner({hostScenarioPath, matchup: chosen, outAbs, siteAbs, projectRoot, opts})
        : packShowdownReplay({
            hostScenarioPath,
            matchup: chosen,
            outAbs,
            siteAbs,
            projectRoot,
            replayMode: opts.replayMode || null,
            gameRuntime: opts.gameRuntime || null,
            seconds: opts.seconds ?? null,
            seed: (opts.seeds ?? [1])[0],
            title: opts.title || 'Concept Scrimmage Finals',
          });
    }
  }

  const resultsDoc = {
    schema: SCRIMMAGE_SCHEMA,
    title: opts.title || 'Concept Scrimmage Arena',
    generatedAt: new Date().toISOString(),
    game: {
      season: gameCfg.season,
      reading: gameCfg.reading,
      events: gameCfg.events,
      kernelRevision: gameCfg.kernelRevision,
    },
    evaluation: {
      mode: 'kinematic',
      contexts: merged.contexts,
      batchCount: merged.batchCount,
      anchorId: merged.anchorId,
      anchorDrift: merged.anchorDrift,
      seeds: opts.seeds ?? [1],
      skipInfeasible: opts.skipInfeasible !== false,
    },
    matchup,
    replay,
    roster: finalRoster,
  };

  const resultsPath = path.join(outAbs, 'scrimmage-results.json');
  writeJsonAtomicLf(resultsPath, resultsDoc);
  const siteResultsPath = path.join(siteAbs, 'scrimmage-results.json');
  copyFileSync(resultsPath, siteResultsPath);

  const docsRoot = path.dirname(siteAbs);
  const staticPhases = [];
  if (existsSync(path.join(docsRoot, 'rules', 'index.html'))) {
    staticPhases.push({id: 'rules', label: 'Game Rules', href: 'rules/index.html', status: 'effective', statusLabel: 'OFFICIAL'});
  }
  if (existsSync(path.join(docsRoot, 'concept', 'index.html'))) {
    staticPhases.push({id: 'concept', label: 'Concept', href: 'concept/index.html', status: 'in-progress', statusLabel: 'CONCEPT'});
  }
  staticPhases.push({id: 'scrimmage', label: 'Scrimmage', href: 'scrimmage/index.html', version: `${finalRoster.length} bots`, status: 'effective', statusLabel: 'SCRIMMAGE'});
  if (existsSync(path.join(docsRoot, 'preliminary-design', 'index.html'))) {
    staticPhases.push({id: 'preliminary', label: 'Preliminary', href: 'preliminary-design/index.html', status: 'in-progress', statusLabel: 'PRELIM'});
  }
  if (existsSync(path.join(docsRoot, 'detailed-design', 'index.html'))) {
    staticPhases.push({id: 'detailed', label: 'Detailed', href: 'detailed-design/index.html', status: 'in-progress', statusLabel: 'DETAILED'});
  }

  const indexPath = path.join(siteAbs, 'index.html');
  writeFileSync(indexPath, renderScrimmageShowcaseHtml(resultsDoc, {
    staticPhases,
    basePath: '../',
    resultsJsonHref: './scrimmage-results.json',
  }), 'utf8');

  return {outDir: outAbs, siteDir: siteAbs, resultsPath, indexPath, results: resultsDoc};
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(USAGE);
      process.exitCode = 0;
    } else {
      const out = await runConceptScrimmage(opts);
      console.log(JSON.stringify({
        ok: true,
        resultsPath: out.resultsPath,
        indexPath: out.indexPath,
        entries: out.results.roster.length,
        ranked: out.results.roster.filter(r => r.rank != null).length,
        replayAvailable: Boolean(out.results.replay?.available),
      }, null, 2));
    }
  } catch (err) {
    console.error('concept-scrimmage: ' + err.message);
    process.exitCode = 2;
  }
}
