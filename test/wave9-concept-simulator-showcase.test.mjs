/** @lane merge */
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {resultsPage} from '../scripts/concept-results-page.mjs';
import {buildConceptShowcase, renderConceptShowcaseHtml} from '../scripts/concept-showcase.mjs';
import {selectConsequentialTrials} from '../scripts/concept-tournament.mjs';
import {createShowcaseServer} from '../scripts/showcase-serve.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

test('Wave 9: standardized WebGL2 3D replay template enforces above-floor elevation, official branding, and PAID SCORE COMPLETE badge', () => {
  const css = readFileSync(path.join(ROOT, 'templates', 'concept-replay', 'replay.css'), 'utf8');
  const js = readFileSync(path.join(ROOT, 'templates', 'concept-replay', 'replay.js'), 'utf8');
  const html = readFileSync(path.join(ROOT, 'templates', 'concept-replay', 'index.html'), 'utf8');

  // Official Agent FRC header branding (#142f63 + 4px #ffb282 + skewed 3-bar mark)
  assert.match(css, /--replay-navy:\s*#142f63/i);
  assert.match(css, /--replay-orange:\s*#ffb282/i);
  assert.match(css, /border-bottom:\s*4px solid var\(--replay-orange\)/);
  assert.match(css, /transform:\s*skew\(-14deg\)/);

  // Real WebGL2 3D engine with DEPTH_TEST and elevation clamped above floor (>= 0.22 rad)
  assert.match(js, /getContext\('webgl2'/);
  assert.match(js, /gl\.enable\(gl\.DEPTH_TEST\)/);
  assert.match(js, /Math\.max\(0\.22/);
  assert.match(js, /PAID SCORE COMPLETE/);
  assert.match(js, /Judge-only \/ witness checks/);
  assert.match(js, /URLSearchParams/);
  assert.match(html, /id="run-why"/);
  assert.match(html, /id="run-candidates"/);
});

test('Wave 9: selectConsequentialTrials picks each candidate median-margin trial', () => {
  const results = {
    side: 'blue',
    contexts: [{id: 'regional'}],
    ranking: [
      {rank: 1, id: 'alpha', meanMargin: 20},
      {rank: 2, id: 'beta', meanMargin: 5},
    ],
    comparison: {
      cells: [
        {role: 'alpha', context: 'regional', focal: {robotId: 'B1'}, trials: [
          {seed: 1, score: {blue: 40, red: 30}},
          {seed: 2, score: {blue: 60, red: 30}},
          {seed: 3, score: {blue: 50, red: 30}},
        ]},
        {role: 'beta', context: 'regional', focal: {robotId: 'B1'}, trials: [
          {seed: 1, score: {blue: 35, red: 30}},
        ]},
      ],
    },
  };
  const picks = selectConsequentialTrials(results);
  assert.equal(picks.length, 2);
  // Alpha margins: +10 (seed 1), +20 (seed 3), +30 (seed 2) -> median is seed 3 (+20)
  assert.equal(picks[0].candidateId, 'alpha');
  assert.equal(picks[0].seed, 3);
  assert.equal(picks[0].margin, 20);
  assert.match(picks[0].why, /Rank #1 \(alpha\) median-margin trial/);
});

test('Wave 9: concept:showcase links candidates to ?run=&bot= matches and highlights team selection', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-showcase-'));
  try {
    const replaysDir = path.join(dir, 'packed-replays');
    mkdirSync(replaysDir, {recursive: true});
    writeFileSync(path.join(replaysDir, 'index.html'), '<html></html>\n', 'utf8');
    writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({
      schema: 'agent-frc/concept-replay-manifest@1',
      seasonLabel: 'Yard Season',
      runs: [
        {
          id: 'alpha-s3',
          title: '#1 alpha (seed 3, 50-30)',
          mode: 'kinematic',
          trace: 'alpha-s3.trace.json',
          native: 'alpha-s3.native.json',
          score: {blue: 50, red: 30},
          why: 'Headline median trial for alpha.',
          candidates: [{id: 'alpha', name: 'Alpha Bot', slots: ['B1']}],
        },
        {
          id: 'beta-s1',
          title: '#2 beta (seed 1, 35-30)',
          mode: 'kinematic',
          trace: 'beta-s1.trace.json',
          native: 'beta-s1.native.json',
          score: {blue: 35, red: 30},
          why: 'Headline median trial for beta.',
          candidates: [{id: 'beta', name: 'Beta Bot', slots: ['B2']}],
        },
      ],
    }, null, 2) + '\n', 'utf8');

    const studyFile = path.join(dir, 'results.json');
    writeFileSync(studyFile, JSON.stringify({
      ranking: [
        {rank: 1, id: 'alpha', meanMargin: 20, worstMargin: 10, costSignals: {massLbMax: 112}},
        {rank: 2, id: 'beta', meanMargin: 5, worstMargin: 2, costSignals: {massLbMax: 104}},
      ],
    }) + '\n', 'utf8');

    // Pre-selection build
    const outPre = path.join(dir, 'showcase-pre');
    const pre = buildConceptShowcase({replaysDir, studyFiles: [studyFile], outDir: outPre});
    assert.equal(pre.hasSelection, false);
    const htmlPre = readFileSync(pre.indexPath, 'utf8');
    assert.match(htmlPre, /CANDIDATE POOL/);
    assert.match(htmlPre, /replays\/index\.html\?run=alpha-s3&amp;bot=B1/);
    assert.match(htmlPre, /replays\/index\.html\?run=beta-s1&amp;bot=B2/);

    // Post-selection build highlighting beta
    const selFile = path.join(dir, 'concept-selection.json');
    writeFileSync(selFile, JSON.stringify({
      schema: 'agent-frc/concept-selection@1',
      selected: 'beta',
      reason: 'Simpler single-stage intake fits team shop schedule.',
    }) + '\n', 'utf8');
    const outPost = path.join(dir, 'showcase-post');
    const post = buildConceptShowcase({replaysDir, studyFiles: [studyFile], selectionFile: selFile, outDir: outPost});
    assert.equal(post.hasSelection, true);
    const htmlPost = readFileSync(post.indexPath, 'utf8');
    assert.match(htmlPost, /SELECTED FOR PRELIMINARY DESIGN/);
    assert.match(htmlPost, /data-candidate="beta" data-selected="true"/);
    assert.match(htmlPost, /Simpler single-stage intake/);
    // Selected candidate card is promoted ahead of unselected candidates
    assert.ok(htmlPost.indexOf('data-candidate="beta"') < htmlPost.indexOf('data-candidate="alpha"'));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Wave 9: concept-results-page includes official Agent FRC .site-header and showcase-serve serves static assets', async () => {
  const pageHtml = resultsPage({
    study: {file: 'study.json'},
    side: 'blue',
    ranking: [{rank: 1, id: 'alpha', meanMargin: 12, worstMargin: 8, maximumRegret: 0, margins: {c1: 12}}],
    contexts: [{id: 'c1', basis: 'base'}],
    competitiveRanges: [],
    fragility: {fragile: false, flips: []},
  });
  assert.match(pageHtml, /<header class="site-header">/);
  assert.match(pageHtml, /border-bottom:4px solid #ffb282/);

  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-serve-'));
  const server = createShowcaseServer(dir);
  try {
    writeFileSync(path.join(dir, 'index.html'), '<h1>Showcase OK</h1>\n', 'utf8');
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const {port} = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
    assert.match(await res.text(), /Showcase OK/);
    const missing = await fetch(`http://127.0.0.1:${port}/does-not-exist.json`);
    assert.equal(missing.status, 404);
  } finally {
    server.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
