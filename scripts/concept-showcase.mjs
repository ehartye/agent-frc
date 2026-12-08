#!/usr/bin/env node
// Standardized, selection-aware Conceptual Design Showcase builder for Agent FRC.
// Displays the top concept candidates with direct ?run=<id>&bot=<slot> links into saved consequential
// 3D match replays, links study result pages, and highlights the team-selected candidate(s) once
// kickoff/concept-selection.json (agent-frc/concept-selection@1) is recorded.
import {cpSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {inlineThemeFonts} from './theme-fonts.mjs';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const num = n => Number.isFinite(n) ? String(Number(n.toFixed(1))) : '—';

const STYLE = `:root{
  --ink:#182e49;--muted:#516677;--paper:#f7faf8;--card:#ffffff;--line:#b7c9d0;
  --navy:#142f63;--blue:#194fb0;--orange:#ffb282;--good:#0f5132;--good-bg:#d4efe3;
  --display:"Barlow Condensed","Franklin Gothic Medium","Arial Narrow",sans-serif;
  --body:"Source Sans 3","Segoe UI",sans-serif;
  --mono:"IBM Plex Mono",ui-monospace,Consolas,monospace;
}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 var(--body)}
header.site-header{background:var(--navy);color:#ffffff;border-bottom:4px solid var(--orange)}
.site-bar{max-width:78rem;margin:0 auto;padding:0 clamp(14px,3vw,40px);min-height:62px;display:flex;align-items:center;justify-content:space-between;gap:14px 24px}
.site-brand{display:inline-flex;align-items:center;gap:.7rem;font:700 21px/1 var(--body);letter-spacing:-.03em;color:#ffffff}
.site-mark{display:flex;align-items:flex-end;gap:2px;transform:skew(-14deg)}
.site-mark i{display:block;width:6px;height:18px;background:var(--orange)}
.site-mark i:nth-child(2){height:25px}.site-mark i:nth-child(3){height:13px}
.site-context{font:500 .8rem var(--mono);color:#dfeaf4}
main{max-width:78rem;margin:0 auto;padding:1.6rem clamp(14px,3vw,40px) 3.2rem}
h1,h2,h3{font-family:var(--display);color:var(--navy);margin:0;line-height:1.08}
h1{font-size:clamp(2.2rem,4vw,3.4rem);letter-spacing:-.02em}
h2{font-size:1.65rem;margin:1.8rem 0 .7rem}
h3{font-size:1.3rem}
.eyebrow{margin:0 0 4px;font:600 .78rem var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.lead{margin:.5rem 0 1.2rem;color:var(--muted);max-width:76ch}
.status-banner{padding:12px 16px;border-left:5px solid var(--blue);background:#eaf2fb;margin:1rem 0 1.4rem;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px}
.status-banner.selected{border-left-color:var(--good);background:var(--good-bg)}
.status-pill{display:inline-block;padding:3px 9px;border-radius:3px;font:700 .74rem var(--mono);letter-spacing:.05em;background:var(--navy);color:#ffffff}
.status-banner.selected .status-pill{background:var(--good)}
.candidate-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr));gap:16px}
.cand-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--navy);padding:14px 16px;display:flex;flex-direction:column;gap:10px}
.cand-card.is-selected{border:2px solid var(--good);border-top:6px solid var(--good);box-shadow:0 6px 20px rgba(15,81,50,.10)}
.cand-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
.rank-badge{font:700 .76rem var(--mono);padding:3px 7px;background:#e8eef3;color:var(--navy);border-radius:3px}
.selected-badge{font:700 .74rem var(--mono);padding:3px 8px;background:var(--good);color:#ffffff;border-radius:3px}
.metrics{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:8px 0;border-top:1px solid #e4ecef;border-bottom:1px solid #e4ecef;font-variant-numeric:tabular-nums}
.metrics div{display:flex;flex-direction:column}
.metrics dt{font:600 .68rem var(--mono);color:var(--muted);text-transform:uppercase}
.metrics dd{margin:2px 0 0;font:700 1.05rem var(--mono);color:var(--ink)}
.match-links{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:7px}
.match-link{display:block;padding:8px 10px;border:1px solid var(--line);background:#f9fbfc;color:var(--ink);text-decoration:none;border-radius:4px}
.match-link:hover{border-color:var(--blue);background:#eef5fc}
.match-link strong{color:var(--blue);font-weight:700}
.match-link small{display:block;color:var(--muted);font-size:.82rem;margin-top:2px}
.cta-row{display:flex;flex-wrap:wrap;gap:10px;margin-top:.8rem}
.cta{display:inline-flex;align-items:center;gap:6px;padding:8px 14px;border-radius:4px;font:700 .9rem var(--body);text-decoration:none;background:var(--orange);color:var(--ink);border:1px solid var(--ink)}
.cta.secondary{background:var(--card);color:var(--navy);border-color:var(--line)}
.reel{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:12px}
.reel-card{background:var(--card);border:1px solid var(--line);padding:12px 14px;display:flex;flex-direction:column;gap:6px}
.reel-card a{color:var(--blue);font-weight:700;text-decoration:none}
.reel-card a:hover{text-decoration:underline}
.muted{color:var(--muted);font-size:.9rem}
`;

export function renderConceptShowcaseHtml({
  title = 'Conceptual Design Showcase',
  seasonLabel = 'Conceptual design',
  candidates = [],
  runs = [],
  studies = [],
  selection = null,
  replayHrefBase = 'replays/index.html',
} = {}) {
  const selectedIds = new Set();
  if (selection) {
    if (selection.selected) selectedIds.add(String(selection.selected));
    if (selection.candidate) selectedIds.add(String(selection.candidate));
    if (selection.role) selectedIds.add(String(selection.role));
    if (Array.isArray(selection.selectedCandidates)) {
      for (const id of selection.selectedCandidates) selectedIds.add(String(id));
    }
  }
  const hasSelection = selectedIds.size > 0;

  // Sort selected candidates to the top, then by rank / margin.
  const ordered = [...candidates].sort((a, b) => {
    const aSel = selectedIds.has(a.id) ? 0 : 1;
    const bSel = selectedIds.has(b.id) ? 0 : 1;
    if (aSel !== bSel) return aSel - bSel;
    return (a.rank ?? 999) - (b.rank ?? 999);
  });

  const bannerHtml = hasSelection
    ? `<section class="status-banner selected" id="selection-status">
        <div>
          <span class="status-pill">SELECTED FOR PRELIMINARY DESIGN</span>
          <p style="margin:.4rem 0 0"><strong>Selected:</strong> ${[...selectedIds].map(esc).join(', ')}${selection.reason ? ` — ${esc(selection.reason)}` : ''}</p>
        </div>
        <a class="cta" href="${esc(replayHrefBase)}">Open 3D Match Simulator</a>
      </section>`
    : `<section class="status-banner" id="selection-status">
        <div>
          <span class="status-pill">CANDIDATE POOL · AWAITING TEAM SELECTION</span>
          <p style="margin:.4rem 0 0">Observe each candidate in the local 3D match simulator below, then record the team's selection with <code>npm run concept:select</code>.</p>
        </div>
        <a class="cta" href="${esc(replayHrefBase)}">Open 3D Match Simulator</a>
      </section>`;

  const cardsHtml = ordered.map(c => {
    const isSel = selectedIds.has(c.id);
    const appearances = runs.filter(r =>
      (r.candidates || []).some(rc => rc.id === c.id || rc.name === c.name) ||
      String(r.id || '').includes(c.id) ||
      String(r.title || '').includes(c.id),
    );
    const matchItems = appearances.map(r => {
      const matchCand = (r.candidates || []).find(rc => rc.id === c.id || rc.name === c.name);
      const slot = matchCand?.slots?.[0] || 'B1';
      const href = `${replayHrefBase}?run=${encodeURIComponent(r.id)}&bot=${encodeURIComponent(slot)}`;
      const hasScore = r.score && r.score.blue != null && r.score.red != null;
      const titleStr = String(r.title || '');
      const scoreInTitle = hasScore && (
        titleStr.includes(`${r.score.blue}-${r.score.red}`) ||
        titleStr.includes(`${r.score.blue}–${r.score.red}`)
      );
      const scoreTxt = hasScore && !scoreInTitle ? ` (${r.score.blue}–${r.score.red})` : '';
      return `<li><a class="match-link" href="${esc(href)}"><strong>Watch: ${esc(r.title)}${esc(scoreTxt)}</strong>${r.why ? `<small>${esc(r.why)}</small>` : ''}</a></li>`;
    }).join('\n');

    return `<article class="cand-card${isSel ? ' is-selected' : ''}" data-candidate="${esc(c.id)}"${isSel ? ' data-selected="true"' : ''}>
      <div class="cand-head">
        <div>
          <h3>${esc(c.name || c.id)}</h3>
          <p class="muted" style="margin:2px 0 0"><code>${esc(c.id)}</code>${c.concept && c.concept !== c.id ? ` · ${esc(c.concept)}` : ''}</p>
        </div>
        ${isSel ? '<span class="selected-badge">SELECTED</span>' : (c.rank ? `<span class="rank-badge">RANK #${c.rank}</span>` : '')}
      </div>
      <dl class="metrics">
        <div><dt>Mean margin</dt><dd>${num(c.meanMargin)}</dd></div>
        <div><dt>Worst margin</dt><dd>${num(c.worstMargin)}</dd></div>
        <div><dt>Mass max</dt><dd>${c.massLbMax != null ? num(c.massLbMax) + ' lb' : '—'}</dd></div>
      </dl>
      <div>
        <p class="eyebrow" style="margin-bottom:6px">Consequential matches (${appearances.length})</p>
        ${appearances.length ? `<ul class="match-links">${matchItems}</ul>` : '<p class="muted">No saved replays linked to this candidate yet.</p>'}
      </div>
    </article>`;
  }).join('\n');

  const reelHtml = runs.map(r => {
    const href = `${replayHrefBase}?run=${encodeURIComponent(r.id)}`;
    const scoreTxt = r.score && r.score.blue != null && r.score.red != null ? `Blue ${r.score.blue} – Red ${r.score.red}` : r.mode || 'rehearsal';
    return `<article class="reel-card">
      <a href="${esc(href)}">${esc(r.title)}</a>
      <span class="muted">${esc(scoreTxt)}</span>
      ${r.why ? `<p style="margin:0;font-size:.88rem">${esc(r.why)}</p>` : ''}
    </article>`;
  }).join('\n');

  const studiesHtml = studies.length
    ? `<section><h2>Concept study reports</h2><div class="cta-row">${studies.map(s => `<a class="cta secondary" href="${esc(s.href)}">${esc(s.label)}</a>`).join('')}</div></section>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#142f63">
  <link rel="icon" href="data:,">
  <title>${esc(title)} · Agent FRC</title>
  <style>${inlineThemeFonts()}${STYLE}</style>
</head>
<body>
  <header class="site-header">
    <div class="site-bar">
      <span class="site-brand"><span class="site-mark" aria-hidden="true"><i></i><i></i><i></i></span>Agent FRC</span>
      <span class="site-context">Conceptual design · Candidate showcase</span>
    </div>
  </header>
  <main>
    <p class="eyebrow">${esc(seasonLabel)}</p>
    <h1>${esc(title)}</h1>
    <p class="lead">Top conceptual design candidates linked directly to the consequential 3D matches that determine the candidate pool.</p>
    ${bannerHtml}
    <h2>Candidate pool</h2>
    <section class="candidate-grid" id="candidates">${cardsHtml || '<p class="muted">No candidates supplied.</p>'}</section>
    ${studiesHtml}
    <h2>Saved consequential matches (${runs.length})</h2>
    <section class="reel" id="match-reel">${reelHtml || '<p class="muted">No saved matches found in replays/manifest.json.</p>'}</section>
  </main>
</body>
</html>
`;
}

export function buildConceptShowcase({
  replaysDir,
  studyFiles = [],
  studyPages = [],
  selectionFile = null,
  title = 'Conceptual Design Showcase',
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
    }
  }

  const candMap = new Map();
  const meanAccum = new Map();
  if (studyFiles.length > 0) {
    for (const sf of studyFiles) {
      const doc = JSON.parse(readFileSync(path.resolve(sf), 'utf8'));
      for (const row of doc.ranking || []) {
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
          });
          if (Number.isFinite(row.meanMargin)) {
            meanAccum.set(row.id, {sum: row.meanMargin, count: 1});
          }
        } else {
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
    for (const run of manifest.runs || []) {
      for (const c of run.candidates || []) {
        const existing = candMap.get(c.id);
        if (existing && existing.name === existing.id && typeof c.name === 'string' && c.name.trim() && c.name.trim() !== c.id) {
          existing.name = c.name.trim();
        }
      }
    }
  } else {
    for (const run of manifest.runs || []) {
      for (const c of run.candidates || []) {
        if (!candMap.has(c.id)) {
          candMap.set(c.id, {id: c.id, name: c.name || c.id, concept: c.id, rank: null, meanMargin: null, worstMargin: null, massLbMax: null});
        }
      }
    }
  }

  const copiedStudies = [];
  if (studyPages.length) {
    const studiesOut = path.join(outAbs, 'studies');
    mkdirSync(studiesOut, {recursive: true});
    for (const sp of studyPages) {
      const abs = path.resolve(sp);
      const base = path.basename(abs);
      cpSync(abs, path.join(studiesOut, base));
      copiedStudies.push({label: base.replace(/\.html$/i, ''), href: `studies/${base}`});
    }
  }

  let selection = null;
  if (selectionFile && existsSync(path.resolve(selectionFile))) {
    selection = JSON.parse(readFileSync(path.resolve(selectionFile), 'utf8'));
  }

  const html = renderConceptShowcaseHtml({
    title,
    seasonLabel: manifest.seasonLabel || 'Conceptual design',
    candidates: [...candMap.values()],
    runs: manifest.runs || [],
    studies: copiedStudies,
    selection,
  });
  const indexPath = path.join(outAbs, 'index.html');
  writeFileSync(indexPath, html, 'utf8');
  return {outDir: outAbs, indexPath, candidateCount: candMap.size, runCount: (manifest.runs || []).length, hasSelection: Boolean(selection)};
}

function parseArgs(argv) {
  const opts = {studyFiles: [], studyPages: []};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return {help: true};
    if (a === '--replays') opts.replaysDir = argv[++i];
    else if (a === '--study') opts.studyFiles.push(argv[++i]);
    else if (a === '--study-page') opts.studyPages.push(argv[++i]);
    else if (a === '--selection') opts.selectionFile = argv[++i];
    else if (a === '--title') opts.title = argv[++i];
    else if (a === '--out') opts.outDir = argv[++i];
    else throw Error('Unknown argument: ' + a);
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const usage =
    'Usage: node scripts/concept-showcase.mjs --replays DIR --out DIR [--study RESULTS.json]... [--study-page RESULTS.html]... [--selection kickoff/concept-selection.json] [--title TEXT]';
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
