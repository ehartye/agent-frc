/** @lane merge */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {resultsPage} from '../scripts/concept-results-page.mjs';
import {buildConceptShowcase, renderConceptShowcaseHtml} from '../scripts/concept-showcase.mjs';
import {main as tournamentMain, selectConsequentialTrials} from '../scripts/concept-tournament.mjs';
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

test('WP3: buildConceptShowcase excludes partner-only bots when --study is supplied, enriches names, and keeps fallback without --study', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-showcase-partners-'));
  try {
    const replaysDir = path.join(dir, 'replays');
    mkdirSync(replaysDir, {recursive: true});
    writeFileSync(path.join(replaysDir, 'index.html'), '<html></html>\n', 'utf8');
    writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({
      schema: 'agent-frc/concept-replay-manifest@1',
      seasonLabel: 'Synthetic Yard',
      runs: [
        {
          id: 'alpha-clone-s1',
          title: '#1 alpha [partners: clone] (seed 1, 50-30)',
          mode: 'kinematic',
          trace: 'alpha-clone-s1.trace.json',
          native: 'alpha-clone-s1.native.json',
          score: {blue: 50, red: 30},
          why: 'Headline median trial for alpha.',
          candidates: [
            {id: 'alpha', name: 'Alpha Shooter', slots: ['B1']},
            {id: 'partner-def', name: 'Partner Defender', slots: ['B2']},
            {id: 'opp-1', name: 'Opponent One', slots: ['R1']},
          ],
        },
        {
          id: 'beta-clone-s1',
          title: '#2 beta [partners: clone] (seed 1, 35-30)',
          mode: 'kinematic',
          trace: 'beta-clone-s1.trace.json',
          native: 'beta-clone-s1.native.json',
          score: {blue: 35, red: 30},
          why: 'Headline median trial for beta.',
          candidates: [
            {id: 'beta', name: 'Beta Placer', slots: ['B1']},
            {id: 'partner-def', name: 'Partner Defender', slots: ['B2']},
          ],
        },
      ],
    }, null, 2) + '\n', 'utf8');

    const studyFile = path.join(dir, 'study1.json');
    writeFileSync(studyFile, JSON.stringify({
      ranking: [
        {rank: 1, id: 'alpha', meanMargin: 20, worstMargin: 10, costSignals: {massLbMax: 112}},
        {rank: 2, id: 'beta', meanMargin: 5, worstMargin: 2, costSignals: {massLbMax: 104}},
      ],
    }) + '\n', 'utf8');

    // With --study: ONLY study ranking candidates become cards; partner/opponent bots are excluded.
    const withStudy = buildConceptShowcase({replaysDir, studyFiles: [studyFile], outDir: path.join(dir, 'out-with-study')});
    assert.equal(withStudy.candidateCount, 2);
    const htmlWithStudy = readFileSync(withStudy.indexPath, 'utf8');
    assert.match(htmlWithStudy, /data-candidate="alpha"/);
    assert.match(htmlWithStudy, /data-candidate="beta"/);
    assert.match(htmlWithStudy, /<h3>Alpha Shooter(?:<span class="bot-nickname-badge[^"]*"[^>]*><\/span>)?<\/h3>/);
    assert.match(htmlWithStudy, /<h3>Beta Placer(?:<span class="bot-nickname-badge[^"]*"[^>]*><\/span>)?<\/h3>/);
    assert.doesNotMatch(htmlWithStudy, /data-candidate="partner-def"/);
    assert.doesNotMatch(htmlWithStudy, /data-candidate="opp-1"/);

    // Without --study: fallback populates candidate cards from manifest.runs[*].candidates.
    const noStudy = buildConceptShowcase({replaysDir, studyFiles: [], outDir: path.join(dir, 'out-no-study')});
    assert.equal(noStudy.candidateCount, 4);
    const htmlNoStudy = readFileSync(noStudy.indexPath, 'utf8');
    assert.match(htmlNoStudy, /data-candidate="partner-def"/);
    assert.match(htmlNoStudy, /data-candidate="opp-1"/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('WP3: buildConceptShowcase aggregates worstMargin as Math.min, mean of meanMargin, and unique sequential ranks across multiple --study files', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-showcase-multi-'));
  try {
    const study1 = path.join(dir, 'study1.json');
    const study2 = path.join(dir, 'study2.json');
    writeFileSync(study1, JSON.stringify({
      ranking: [
        {rank: 1, id: 'alpha', meanMargin: 24, worstMargin: 12, costSignals: {massLbMax: 110}},
        {rank: 2, id: 'beta', meanMargin: 8, worstMargin: 4, costSignals: {massLbMax: 98}},
      ],
    }) + '\n', 'utf8');
    writeFileSync(study2, JSON.stringify({
      ranking: [
        {rank: 2, id: 'alpha', meanMargin: 16, worstMargin: -5, costSignals: {massLbMax: 110}},
        {rank: 1, id: 'beta', meanMargin: 18, worstMargin: 6, costSignals: {massLbMax: 98}},
      ],
    }) + '\n', 'utf8');

    const res = buildConceptShowcase({studyFiles: [study1, study2], outDir: path.join(dir, 'out')});
    assert.equal(res.candidateCount, 2);
    const html = readFileSync(res.indexPath, 'utf8');

    // Extract each candidate card block
    const alphaCard = html.match(/<article class="cand-card[^"]*" data-candidate="alpha"[\s\S]*?<\/article>/)?.[0] ?? '';
    const betaCard = html.match(/<article class="cand-card[^"]*" data-candidate="beta"[\s\S]*?<\/article>/)?.[0] ?? '';
    assert.ok(alphaCard, 'alpha card missing');
    assert.ok(betaCard, 'beta card missing');

    // alpha: worstMargin = min(12, -5) = -5; meanMargin = mean(24, 16) = 20 -> RANK #1
    assert.match(alphaCard, /<dt>Mean margin<\/dt><dd>20<\/dd>/);
    assert.match(alphaCard, /<dt>Worst margin<\/dt><dd>-5<\/dd>/);
    assert.match(alphaCard, /RANK #1/);

    // beta: worstMargin = min(4, 6) = 4; meanMargin = mean(8, 18) = 13 -> RANK #2 (not a duplicate RANK #1)
    assert.match(betaCard, /<dt>Mean margin<\/dt><dd>13<\/dd>/);
    assert.match(betaCard, /<dt>Worst margin<\/dt><dd>4<\/dd>/);
    assert.match(betaCard, /RANK #2/);
    assert.doesNotMatch(betaCard, /RANK #1/);

    // Failing control: unique sequential display ranks across the page (one RANK #1, one RANK #2)
    assert.equal((html.match(/RANK #1/g) || []).length, 1);
    assert.equal((html.match(/RANK #2/g) || []).length, 1);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('WP3: renderConceptShowcaseHtml deduplicates score text on Watch links when title already includes the score', () => {
  const html = renderConceptShowcaseHtml({
    title: 'Score Dedup Check',
    candidates: [
      {id: 'alpha', name: 'Alpha', rank: 1, meanMargin: -13, worstMargin: -13},
      {id: 'beta', name: 'Beta', rank: 2, meanMargin: 10, worstMargin: 10},
      {id: 'gamma', name: 'Gamma', rank: 3, meanMargin: 15, worstMargin: 15},
    ],
    runs: [
      {
        id: 'alpha-s3',
        title: '#1 alpha (seed 3, 82-95)',
        score: {blue: 82, red: 95},
        candidates: [{id: 'alpha', name: 'Alpha', slots: ['B1']}],
      },
      {
        id: 'beta-s1',
        title: '#2 beta (seed 1, 70–60)',
        score: {blue: 70, red: 60},
        candidates: [{id: 'beta', name: 'Beta', slots: ['B1']}],
      },
      {
        id: 'gamma-s2',
        title: '#3 gamma (seed 2)',
        score: {blue: 55, red: 40},
        candidates: [{id: 'gamma', name: 'Gamma', slots: ['B1']}],
      },
    ],
  });

  // Failing control: title containing (82-95) must NOT produce (82-95) (82–95)
  assert.match(html, /<strong>Watch: #1 alpha \(seed 3, 82-95\)<\/strong>/);
  assert.doesNotMatch(html, /\(82-95\)\s*\(82–95\)/);

  // En-dash score already in title must NOT duplicate
  assert.match(html, /<strong>Watch: #2 beta \(seed 1, 70–60\)<\/strong>/);
  assert.doesNotMatch(html, /\(70–60\)\s*\(70–60\)/);

  // Title without score still gets score appended once
  assert.match(html, /<strong>Watch: #3 gamma \(seed 2\) \(55–40\)<\/strong>/);
});

const PYTHON = process.env.PYTHON || 'python';
function hasKernelRuntime() {
  const probe = spawnSync(PYTHON, ['-c', 'import frc_design_kernel.trials.concept_kinematic, game_model'], {encoding: 'utf8'});
  return probe.status === 0;
}

test('WP3: concept:study --pack-replays forwards @partner:<id> ecosystem, sameAsFocal, rateLimits, --season-label, and logs progress', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !hasKernelRuntime() && 'installed frc_design_kernel + game_model not available',
}, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'agent-frc-wp3-pack-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));

  const prep = spawnSync(PYTHON, ['-c', `
import hashlib, json
from datetime import date
from pathlib import Path
from game_model import (
    Achievement, Actor, Award, Belonging, Blank, CheckedAt, Control, Copy, Count,
    CountedUntil, Coverage, DocKind, Document, Duration, Firmness, Game, InZone,
    Instant, Judge, MatchLevel, Nature, Observed, Period, PeriodKind, Piece,
    Points, Season, Shape, Side, Source, SourceKind, Tape, Tested, Thing,
    ThingKind, Unbounded, Zone, ZoneForm, ZoneTest,
)
from game_model.snapshots import write_snapshot
from game_model.vocab_select import CreditEvent, PartRole

out = Path(${JSON.stringify(root)})
NA = Blank.NOT_APPLICABLE
BOOK = "Synthetic partner-set pack arena: Opening 0-4s, Main 4-12s."
DOC = Document(
    id="doc.pack", label="pack rule book", kind=DocKind.MANUAL, version="1",
    issued=date(2000, 1, 1), location="synthetic", sha256=hashlib.sha256(BOOK.encode()).hexdigest(),
)
SRC = Source(
    id="src.pack", label="pack rule", key="P1", kind=SourceKind.NUMBERED_RULE,
    document=DOC, page=1, quote=BOOK, coverage=Coverage.COVERED,
)
S = (SRC,)
BOTH = (MatchLevel.QUALIFICATION, MatchLevel.PLAYOFF)

def _own(row):
    return Copy(of=row, side=Side.OWN)

game = Game(
    id="game", label="synthetic yard match", sources=S,
    alliances=Count(2), robots_per_alliance=Count(2), teams_per_alliance=Count(2),
    match_end=Instant(12), momentary_under=Duration(3), continuous_over=Duration(10), year=2000,
)
opening = Period(id="period.opening", label="Opening", sources=S, kind=PeriodKind.PHASE, start=Instant(0), end=Instant(4), control=Control.AUTONOMOUS)
main_p = Period(id="period.main", label="Main", sources=S, kind=PeriodKind.PHASE, start=Instant(4), end=Instant(12), control=Control.DRIVER_OPERATED)
fld = Thing(id="thing.field", label="field", sources=S, kind=ThingKind.FIELD, belongs=Belonging.SHARED, copies=Count(1), part_of=())
robot = Thing(id="thing.robot", label="robot", sources=S, kind=ThingKind.ROBOT, belongs=Belonging.EACH_ALLIANCE, copies=Count(2), part_of=())
frame = Thing(id="thing.frame", label="frame", sources=S, kind=ThingKind.ROBOT_PART, belongs=Belonging.EACH_ROBOT, copies=NA, part_of=(robot,), roles=(PartRole.PERIMETER,))
goal = Thing(id="thing.goal", label="goal structure", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(fld,))
mouth = Thing(id="thing.goal-mouth", label="goal mouth", sources=S, kind=ThingKind.FEATURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(goal,))
orb = Piece(id="piece.orb", label="orb", sources=S, shape=Shape.BALL, firmness=Firmness.RIGID, belongs=Belonging.SHARED)
yard = Zone(id="zone.yard", label="yard", sources=S, form=ZoneForm.VOLUME, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), top=Unbounded.UNBOUNDED, tape=Tape.INCLUDED, part_of=(fld,))

in_yard = Achievement(
    id="ach.in-yard", label="in-yard", sources=S, actor=Actor.ROBOT,
    test=Observed(nature=Nature.STATE, judged_by=Judge.OFFICIALS, conditions=(InZone(robot=Tested.ACTOR, part=robot, test=ZoneTest.PARTLY_IN, zones=(_own(yard),)),)),
)
orb_goal = Achievement(
    id="ach.orb-in-goal", label="orb-in-goal", sources=S, actor=Actor.ALLIANCE,
    test=Observed(nature=Nature.EVENT, judged_by=Judge.FIELD_SYSTEM, involves=(orb, _own(goal)), conditions=()),
)
awards = (
    Award(id="award.opening-goal", label="opening-goal", sources=S, achievement=orb_goal, value=Points(2), during=(opening,), assessed=CountedUntil(until=opening.end), levels=BOTH, credit_event=CreditEvent.SENSED),
    Award(id="award.main-goal", label="main-goal", sources=S, achievement=orb_goal, value=Points(1), during=(main_p,), assessed=CountedUntil(until=main_p.end), levels=BOTH, credit_event=CreditEvent.SENSED),
    Award(id="award.yard-finish", label="yard-finish", sources=S, achievement=in_yard, value=Points(2), during=(main_p,), assessed=CheckedAt(at=Instant(12), reached_by=NA), levels=BOTH, credit_event=CreditEvent.CHECKED),
)
season = Season([DOC, SRC, game, opening, main_p, fld, robot, frame, goal, mouth, orb, yard, in_yard, orb_goal, *awards])
write_snapshot(season, out / "snapshot.json")

def rect(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

fdir = out / "field"
fdir.mkdir()
authored = {
    "schema": "game_model/field-authored@1",
    "identity": {"year": 2000, "manuals": [DOC.sha256]},
    "boundary": rect(-4.5, -3.0, 4.5, 3.0),
    "items": [
        {"of": "thing.goal", "alliance": "blue", "copy": 1, "kind": "shape", "source": {"cited": ["src.pack"]}, "pieces": [{"plan": rect(3.1, -0.5, 4.1, 0.5), "band": [0.0, 1.35]}]},
        {"of": "thing.goal-mouth", "alliance": "blue", "copy": 1, "kind": "opening", "source": {"cited": ["src.pack"]}, "outline": [[3.1, -0.4, 1.35], [3.9, -0.4, 1.35], [3.9, 0.4, 1.35], [3.1, 0.4, 1.35]], "through": [0.0, 0.0, -1.0]},
        {"of": "zone.yard", "alliance": "blue", "copy": 1, "kind": "shape", "source": {"cited": ["src.pack"]}, "pieces": [{"plan": rect(0.5, -2.5, 4.2, 2.5), "band": [0.0, 4.0]}]},
        {"of": "thing.goal", "alliance": "red", "copy": 1, "kind": "shape", "source": {"cited": ["src.pack"]}, "pieces": [{"plan": rect(-4.1, -0.5, -3.1, 0.5), "band": [0.0, 1.35]}]},
        {"of": "thing.goal-mouth", "alliance": "red", "copy": 1, "kind": "opening", "source": {"cited": ["src.pack"]}, "outline": [[-3.9, -0.4, 1.35], [-3.1, -0.4, 1.35], [-3.1, 0.4, 1.35], [-3.9, 0.4, 1.35]], "through": [0.0, 0.0, -1.0]},
        {"of": "zone.yard", "alliance": "red", "copy": 1, "kind": "shape", "source": {"cited": ["src.pack"]}, "pieces": [{"plan": rect(-4.2, -2.5, -0.5, 2.5), "band": [0.0, 4.0]}]},
    ],
}
extracted = {
    "schema": "frc-design-kernel/field-geometry@1",
    "units": {"length": "m", "angle": "deg"},
    "items": [],
    "skipped": {"parts": [], "items": []},
}
(fdir / "authored.json").write_text(json.dumps(authored), encoding="utf-8")
(fdir / "extracted.json").write_text(json.dumps(extracted), encoding="utf-8")
(out / "graph.json").write_text(json.dumps({
    "nodes": [{"id": "left", "x_m": -2.0, "y_m": 0.0, "region": "field"}, {"id": "right", "x_m": 2.5, "y_m": 0.0, "region": "field"}],
    "edges": [{"from": "left", "to": "right"}],
}), encoding="utf-8")
(out / "cycler.json").write_text(json.dumps({
    "format": 1, "label": "cycler",
    "arbiter": {"decision_interval_s": 0.25, "commitment_s": 0.4, "confirm_s": 1.0, "recovery_s": 0.8, "cooldown_s": 1.0},
    "stock_selector": {"module": "area-weighted", "areas": {"zone.yard blue 1": {"priority": 2.0, "max_route_m": 10.0}, "zone.yard red 1": {"priority": 2.0, "max_route_m": 10.0}}},
    "behaviors": [{"module": "score_target", "priority": 3.0, "params": {"min_batch": 1}}, {"module": "collect_stock", "priority": 2.0, "params": {"fill_target": 2}}],
}), encoding="utf-8")
`], {encoding: 'utf8'});
  assert.equal(prep.status, 0, prep.stderr);

  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const fastBot = JSON.parse(readFileSync(path.join(ROOT, 'examples/concept-bots/turret-shooter.json'), 'utf8'));
  fastBot.mass = {min: 90, max: 105, unit: 'lb', label: 'assumed', basis: 'Fast shooter estimate.'};
  const slowBot = JSON.parse(readFileSync(path.join(ROOT, 'examples/concept-bots/fixed-shooter.json'), 'utf8'));
  slowBot.mass = {min: 85, max: 100, unit: 'lb', label: 'assumed', basis: 'Fixed shooter estimate.'};
  const idlePartner = JSON.parse(readFileSync(path.join(ROOT, 'examples/concept-bots/front-intake-placer.json'), 'utf8'));
  idlePartner.mass = {min: 80, max: 95, unit: 'lb', label: 'assumed', basis: 'Baseline partner estimate.'};

  const fastBytes = Buffer.from(JSON.stringify(fastBot, null, 2) + '\n');
  const slowBytes = Buffer.from(JSON.stringify(slowBot, null, 2) + '\n');
  const partnerBytes = Buffer.from(JSON.stringify(idlePartner, null, 2) + '\n');
  mkdirSync(path.join(root, 'concepts'), {recursive: true});
  writeFileSync(path.join(root, 'concepts/fast.json'), fastBytes);
  writeFileSync(path.join(root, 'concepts/slow.json'), slowBytes);
  writeFileSync(path.join(root, 'concepts/partner.json'), partnerBytes);

  // Partner-set ecosystem overrides B2's driver while sameAsFocal clones the focal shooter onto B2.
  const ecoBytes = Buffer.from(JSON.stringify({
    schema: 'agent-frc/concept-ecosystem@1',
    id: 'clone-eco',
    slots: {B2: {driver: 'rookie'}},
  }, null, 2) + '\n');
  writeFileSync(path.join(root, 'eco-clone.json'), ecoBytes);

  writeFileSync(path.join(root, 'scenario.json'), JSON.stringify({
    id: 'yard-partner-study', title: 'Yard Partner Study', scope: 'alliance',
    seasonSnapshot: 'snapshot.json', fieldGeometryDir: 'field', corridorGraph: 'graph.json',
    nativeAreas: ['zone.yard blue 1', 'zone.yard red 1'],
    robots: [
      {id: 'B1', alliance: 'BLUE', slot: 1, bot: 'concepts/fast.json', behavior: 'cycler.json', startXY: [1.0, -0.5], startYawRad: 0.0},
      {id: 'B2', alliance: 'BLUE', slot: 2, bot: 'concepts/partner.json', behavior: 'cycler.json', startXY: [1.0, 0.6], startYawRad: 0.0},
      {id: 'R1', alliance: 'RED', slot: 1, bot: 'concepts/partner.json', behavior: 'cycler.json', startXY: [-1.0, -0.5], startYawRad: 3.14159},
      {id: 'R2', alliance: 'RED', slot: 2, bot: 'concepts/slow.json', behavior: 'cycler.json', startXY: [-1.0, 0.6], startYawRad: 3.14159},
    ],
    stock: [
      {id: 'o1', kind: 'piece.orb', at: [1.7, -0.5, 0.08], area: 'zone.yard blue 1'},
      {id: 'o2', kind: 'piece.orb', at: [2.0, -0.5, 0.08], area: 'zone.yard blue 1'},
      {id: 'o3', kind: 'piece.orb', at: [1.7, 0.6, 0.08], area: 'zone.yard blue 1'},
      {id: 'o4', kind: 'piece.orb', at: [2.0, 0.6, 0.08], area: 'zone.yard blue 1'},
      {id: 'o5', kind: 'piece.orb', at: [-1.7, -0.5, 0.08], area: 'zone.yard red 1'},
      {id: 'o6', kind: 'piece.orb', at: [-2.0, -0.5, 0.08], area: 'zone.yard red 1'},
    ],
    scoringTargets: {
      BLUE: {openingKey: 'thing.goal-mouth blue 1', centerXYZ: [3.5, 0.0, 1.35], shootXY: [1.5, 0.0], returnXM: 1.7},
      RED: {openingKey: 'thing.goal-mouth red 1', centerXYZ: [-3.5, 0.0, 1.35], shootXY: [-1.5, 0.0], returnXM: -1.7},
    },
  }));

  const studyFile = path.join(root, 'study.json');
  writeFileSync(studyFile, JSON.stringify({
    schema: 'agent-frc/concept-study@2',
    id: 'yard-partner-study',
    side: 'blue',
    mode: 'kinematic',
    seconds: 12,
    seeds: [1],
    rateLimits: {firePerS: 2.0, intakePerS: 3.0, basis: 'Synthetic rate ceiling.'},
    roles: [
      {id: 'fast', basis: 'Turret candidate.', concept: {file: 'concepts/fast.json', sha256: sha(fastBytes)}},
      {id: 'slow', basis: 'Fixed shooter candidate.', concept: {file: 'concepts/slow.json', sha256: sha(slowBytes)}},
    ],
    contexts: [
      {id: 'open', basis: 'Open yard context.', scenario: 'scenario.json', slot: 1, mirrorSlots: ['B1=R1']},
    ],
    partnerSets: [
      {
        id: 'clone-pair',
        basis: 'Partner cloned from focal bot with custom ecosystem.',
        ecosystem: {file: 'eco-clone.json', sha256: sha(ecoBytes)},
        sameAsFocal: true,
      },
    ],
    conceptSweeps: {defaults: false},
  }, null, 2));

  const resultsFile = path.join(root, 'runs/results.json');
  const replaysDir = path.join(root, 'runs/replays');
  const logs = [], errs = [];
  const code = await tournamentMain([
    studyFile, '--out', resultsFile,
    '--pack-replays', replaysDir,
    '--replay-mode', 'kinematic',
    '--season-label', 'Synthetic Yard Season',
    '--workers', '1',
  ], {
    log: s => logs.push(s),
    error: s => errs.push(s),
  });
  assert.equal(code, 0, errs.join('\n'));
  assert.ok(existsSync(path.join(replaysDir, 'manifest.json')), 'manifest.json must be written');

  const results = JSON.parse(readFileSync(resultsFile, 'utf8'));
  const manifest = JSON.parse(readFileSync(path.join(replaysDir, 'manifest.json'), 'utf8'));

  // --season-label is honored in manifest.json
  assert.equal(manifest.seasonLabel, 'Synthetic Yard Season');
  assert.equal(manifest.runs.length, 2);

  // Per-replay progress log lines are emitted before each pack
  assert.ok(
    logs.some(l => l.includes('[concept:study] Packing replay 1/2:')),
    `Expected packing progress log 1/2, got:\n${logs.join('\n')}`,
  );
  assert.ok(
    logs.some(l => l.includes('[concept:study] Packing replay 2/2:')),
    `Expected packing progress log 2/2, got:\n${logs.join('\n')}`,
  );

  // Each packed replay uses partner-qualified run ID/title and reproduces the exact study cell trial score
  for (const row of results.ranking) {
    const cell = results.comparison.cells.find(c => c.role === row.id && c.context === 'open@partner:clone-pair');
    assert.ok(cell, `Missing study cell for ${row.id}`);
    const expectedScore = cell.trials[0].score;
    const expectedRunId = `${row.id}-clone-pair-s1`;
    const packedRun = manifest.runs.find(r => r.id === expectedRunId);
    assert.ok(packedRun, `Expected packed run ID ${expectedRunId}, got ${manifest.runs.map(r => r.id).join(', ')}`);
    assert.match(packedRun.title, /\[partners: clone-pair\]/);
    assert.deepEqual(packedRun.score, expectedScore, `Packed replay score for ${row.id} must match study cell score`);
  }
});

test('M3: concept:showcase --solo-study isolates solo runs into studies/solo-scoring.html without corrupting 6-bot margins', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-solo-showcase-'));
  try {
    const replaysDir = path.join(dir, 'replays');
    mkdirSync(replaysDir, {recursive: true});
    writeFileSync(path.join(replaysDir, 'index.html'), '<html></html>\n', 'utf8');
    writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({
      schema: 'agent-frc/concept-replay-manifest@1',
      seasonLabel: 'Synthetic Yard',
      runs: [
        {
          id: 'alpha-s3',
          title: '#1 alpha (seed 3, 50-30)',
          mode: 'physics3d',
          trace: 'alpha-s3.trace.json',
          native: 'alpha-s3.native.json',
          score: {blue: 50, red: 30},
          candidates: [{id: 'alpha', name: 'Alpha Shooter', slots: ['B1']}],
        },
        {
          id: 'solo-alpha-s1',
          solo: true,
          title: '#1 alpha [solo] (seed 1, 180-0)',
          mode: 'physics3d',
          trace: 'solo-alpha-s1.trace.json',
          native: 'solo-alpha-s1.native.json',
          score: {blue: 180, red: 0},
          qcPassed: true,
          peakPitchDeg: 14.2,
          candidates: [{id: 'alpha', name: 'Alpha Shooter', slots: ['B1']}],
        },
      ],
    }, null, 2) + '\n', 'utf8');

    const matchStudy = path.join(dir, 'match-study.json');
    writeFileSync(matchStudy, JSON.stringify({
      ranking: [{rank: 1, id: 'alpha', meanMargin: 20, worstMargin: 10, costSignals: {massLbMax: 112}}],
    }) + '\n', 'utf8');

    const soloStudy = path.join(dir, 'solo-study.json');
    writeFileSync(soloStudy, JSON.stringify({
      ranking: [{rank: 1, id: 'alpha', meanMargin: 180, worstMargin: 165, costSignals: {massLbMax: 112}}],
    }) + '\n', 'utf8');

    const outDir = path.join(dir, 'showcase');
    const res = buildConceptShowcase({
      replaysDir,
      studyFiles: [matchStudy],
      soloStudyFiles: [soloStudy],
      outDir,
    });
    assert.equal(res.candidateCount, 1);
    assert.equal(res.runCount, 1);
    assert.equal(res.soloCandidateCount, 1);
    assert.equal(res.soloRunCount, 1);

    const html = readFileSync(res.indexPath, 'utf8');
    // Failing control: 6-bot alpha card must retain meanMargin=20, worstMargin=10 (NOT averaged with 180 solo score!)
    const matchCard = html.match(/<article class="cand-card[^"]*" data-candidate="alpha"[\s\S]*?<\/article>/)?.[0] ?? '';
    assert.match(matchCard, /<dt>Mean margin<\/dt><dd>20<\/dd>/);
    assert.match(matchCard, /<dt>Worst margin<\/dt><dd>10<\/dd>/);
    assert.doesNotMatch(matchCard, /solo-alpha-s1/);

    // Solo section & dedicated studies/solo-scoring.html exist and link solo-alpha-s1
    assert.match(html, /id="solo-scoring-study"/);
    assert.match(html, /studies\/solo-scoring\.html/);
    assert.match(html, /solo-alpha-s1/);
    const soloPage = readFileSync(path.join(outDir, 'studies', 'solo-scoring.html'), 'utf8');
    assert.match(soloPage, /180/);
    assert.match(soloPage, /14\.2°/);
    assert.match(soloPage, /PASS/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('M3: concept-tournament --help advertises --run-id-prefix and --isolate-solo', () => {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'concept-tournament.mjs'), '--help'], {encoding: 'utf8'});
  assert.equal(res.status, 0);
  assert.match(res.stdout, /--run-id-prefix/);
  assert.match(res.stdout, /--isolate-solo/);
});

test('M3: concept:showcase --solo-study keys off study candidates without duplicating internal bot IDs from solo runs', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-solo-dedupe-'));
  try {
    const replaysDir = path.join(dir, 'replays');
    mkdirSync(replaysDir, {recursive: true});
    writeFileSync(path.join(replaysDir, 'index.html'), '<html></html>\n', 'utf8');
    writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({
      schema: 'agent-frc/concept-replay-manifest@1',
      seasonLabel: 'Synthetic Yard',
      runs: [
        {
          id: 'solo-median-reference-s3',
          solo: true,
          title: '#1 median-reference [solo] (seed 3, 140-0)',
          mode: 'physics3d',
          trace: 'solo-median-reference-s3.trace.json',
          native: 'solo-median-reference-s3.native.json',
          score: {blue: 140, red: 0},
          qcPassed: true,
          peakPitchDeg: {B1: 9.8},
          // Bot JSON inside the trace carries internal template id `median-cycler`, distinct from study candidateId `median-reference`.
          candidates: [{id: 'median-cycler', name: 'Median Cycler', slots: ['B1']}],
        },
      ],
    }, null, 2) + '\n', 'utf8');

    const soloStudy = path.join(dir, 'solo-study.json');
    writeFileSync(soloStudy, JSON.stringify({
      ranking: [{rank: 1, id: 'median-reference', meanMargin: 140, worstMargin: 125, costSignals: {massLbMax: 108}}],
    }) + '\n', 'utf8');

    const outDir = path.join(dir, 'showcase');
    const res = buildConceptShowcase({
      replaysDir,
      soloStudyFiles: [soloStudy],
      outDir,
    });
    // Failing control: previously soloCandMap invented a 2nd card for `median-cycler` (soloCandidateCount === 2).
    assert.equal(res.soloCandidateCount, 1);

    const html = readFileSync(res.indexPath, 'utf8');
    assert.match(html, /data-solo-candidate="median-reference"/);
    assert.doesNotMatch(html, /data-solo-candidate="median-cycler"/);
    assert.match(html, /9\.8°/);
    assert.match(html, /solo-median-reference-s3/);

    const soloPage = readFileSync(path.join(outDir, 'studies', 'solo-scoring.html'), 'utf8');
    assert.match(soloPage, /median-reference/);
    assert.doesNotMatch(soloPage, /data-solo-candidate="median-cycler"|<code>median-cycler<\/code>/);
    assert.match(soloPage, /9\.8°/);
    assert.match(soloPage, /PASS/);
    assert.match(soloPage, /solo-median-reference-s3/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('M3: concept-showcase --opportunity-study renders RP, bonus pills, awards, delivery route verdicts, climbs & replay links', () => {
  // Catches dropped --opportunity-study cards/tables or missing replay deep-links.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-opp-showcase-'));
  try {
    const replaysDir = path.join(dir, 'replays');
    mkdirSync(replaysDir, {recursive: true});
    writeFileSync(path.join(replaysDir, 'index.html'), '<html></html>\n', 'utf8');
    writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({
      schema: 'agent-frc/concept-replay-manifest@1',
      seasonLabel: 'Synthetic Arena',
      runs: [
        {
          id: 'opp-climber-l3-ctx-l3-s1',
          title: '#1 climber-l3 [ctx-l3] (seed 1, 90-40)',
          mode: 'physics3d',
          trace: 'opp-climber-l3-ctx-l3-s1.trace.json',
          native: 'opp-climber-l3-ctx-l3-s1.native.json',
          score: {blue: 90, red: 40},
          rankingPoints: {blue: 4, red: 0},
          qcPassed: true,
          candidates: [{id: 'climber-l3', name: 'Climber L3', slots: ['B1']}],
        },
      ],
    }) + '\n', 'utf8');

    const oppStudy = path.join(dir, 'climb-opp.json');
    writeFileSync(oppStudy, JSON.stringify({
      title: 'Staged Climb & Route Study',
      side: 'blue',
      qcPassed: true,
      native: {mode: 'physics3d'},
      contexts: [{id: 'ctx-l3'}],
      ranking: [{
        rank: 1,
        id: 'climber-l3',
        meanMargin: 50,
        meanRp: 4.0,
        bonusRpRates: {'award.bonus-climb': 1.0},
        awardMeans: {'award.climb-3': 30, 'award.climb-1-auto': 15},
        routeMeans: {ALLOWED: {'route.bottom': 3}, UNRESOLVED: {}, VIOLATION: {}, bankedFocalMean: 4, humanShotsMean: 2, humanScoredMean: 1},
        climbMeans: {focalRate: 1.0, focalLevels: {'AUTO:L1': 1.0, 'TELEOP:L3': 1.0}},
      }],
      comparison: {
        cells: [{
          context: 'ctx-l3',
          role: 'climber-l3',
          score: {blue: 90, red: 40},
          meanRp: 4.0,
          bonusRpRates: {'award.bonus-climb': 1.0},
          awardMeans: {'award.climb-3': 30, 'award.climb-1-auto': 15},
          routeMeans: {ALLOWED: {'route.bottom': 3}, UNRESOLVED: {}, VIOLATION: {}, bankedFocalMean: 4, humanShotsMean: 2, humanScoredMean: 1},
          climbMeans: {focalRate: 1.0, focalLevels: {'AUTO:L1': 1.0, 'TELEOP:L3': 1.0}},
        }],
      },
    }) + '\n', 'utf8');

    const outDir = path.join(dir, 'showcase');
    const res = buildConceptShowcase({
      replaysDir,
      opportunityStudyFiles: [oppStudy],
      outDir,
    });
    assert.equal(res.opportunityStudyCount, 1);
    const html = readFileSync(res.indexPath, 'utf8');
    assert.match(html, /id="scoring-opportunity-studies"/);
    assert.match(html, /Staged Climb &amp; Route Study/);
    assert.match(html, /bonus-climb 100%/);
    assert.match(html, /ALLOWED bottom \(3\)/);
    assert.match(html, /banked 4/);
    assert.match(html, /AUTO:L1/);
    assert.match(html, /TELEOP:L3/);
    assert.match(html, /opp-climber-l3-ctx-l3-s1/);

    const oppPage = readFileSync(path.join(outDir, 'studies', 'opp-climb-opp.html'), 'utf8');
    assert.match(oppPage, /id="opportunity-study-table"/);
    assert.match(oppPage, /opp-climber-l3-ctx-l3-s1/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('M3: opportunity showcase avoids substring context collisions (auto-leader vs not-auto-leader) and RED-slot opponent matching', () => {
  // Catches false substring match `-not-auto-leader-` -> `-auto-leader-` and opponent R1 slot candidate collision.
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-opp-exact-'));
  try {
    const replaysDir = path.join(dir, 'replays');
    mkdirSync(replaysDir, {recursive: true});
    writeFileSync(path.join(replaysDir, 'index.html'), '<html></html>\n', 'utf8');
    writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({
      schema: 'agent-frc/concept-replay-manifest@1',
      seasonLabel: 'Synthetic Arena',
      runs: [
        {
          id: 'win-banker-bot-not-auto-leader-s2',
          title: '#1 banker-bot [not-auto-leader] (seed 2, 120-70)',
          mode: 'physics3d',
          trace: 'win-banker-bot-not-auto-leader-s2.trace.json',
          native: 'win-banker-bot-not-auto-leader-s2.native.json',
          score: {blue: 120, red: 70},
          roleId: 'banker-bot',
          contextId: 'not-auto-leader',
          studyId: 'window-study',
          focalSlot: 'B1',
          // `runner-bot` appears ONLY as RED opponent R1 here — must NOT match BLUE focal `runner-bot`!
          candidates: [
            {id: 'banker-bot', name: 'Banker Bot', slots: ['B1']},
            {id: 'runner-bot', name: 'Runner Bot', slots: ['R1']},
          ],
        },
        {
          // Legacy-style entry without roleId/contextId to test boundary fallback regex too.
          id: 'win-alt-bot-not-auto-leader-s3',
          title: '#2 alt-bot (seed 3, 110-80)',
          mode: 'physics3d',
          trace: 'win-alt-bot-not-auto-leader-s3.trace.json',
          native: 'win-alt-bot-not-auto-leader-s3.native.json',
          score: {blue: 110, red: 80},
          candidates: [
            {id: 'alt-bot', name: 'Alt Bot', slots: ['B1']},
            {id: 'runner-bot', name: 'Runner Bot', slots: ['R2']},
          ],
        },
      ],
    }) + '\n', 'utf8');

    const oppStudy = path.join(dir, 'window-study.json');
    writeFileSync(oppStudy, JSON.stringify({
      title: 'Window Split Study',
      side: 'blue',
      comparison: {
        study: 'window-study',
        cells: [
          {context: 'auto-leader', role: 'banker-bot', score: {blue: 100, red: 80}, meanRp: 3.0},
          {context: 'not-auto-leader', role: 'banker-bot', score: {blue: 120, red: 70}, meanRp: 4.0},
          {context: 'auto-leader', role: 'runner-bot', score: {blue: 90, red: 85}, meanRp: 2.0},
          {context: 'not-auto-leader', role: 'alt-bot', score: {blue: 110, red: 80}, meanRp: 3.0},
        ],
      },
      contexts: [{id: 'auto-leader'}, {id: 'not-auto-leader'}],
      ranking: [
        {rank: 1, id: 'banker-bot', meanMargin: 35, meanRp: 3.5},
        {rank: 2, id: 'runner-bot', meanMargin: 5, meanRp: 2.0},
        {rank: 3, id: 'alt-bot', meanMargin: 30, meanRp: 3.0},
      ],
    }) + '\n', 'utf8');

    const outDir = path.join(dir, 'showcase');
    buildConceptShowcase({
      replaysDir,
      opportunityStudyFiles: [oppStudy],
      outDir,
    });
    const oppPage = readFileSync(path.join(outDir, 'studies', 'opp-window-study.html'), 'utf8');
    const rowFor = (ctx, role) => {
      const m = oppPage.match(new RegExp(`<tr>\\s*<td><code>${ctx}</code></td>\\s*<td><strong>${role}</strong></td>[\\s\\S]*?</tr>`));
      assert.ok(m, `missing row for ${ctx} / ${role}`);
      return m[0];
    };
    // Exact match succeeds for not-auto-leader / banker-bot and not-auto-leader / alt-bot
    assert.match(rowFor('not-auto-leader', 'banker-bot'), /win-banker-bot-not-auto-leader-s2/);
    assert.match(rowFor('not-auto-leader', 'alt-bot'), /win-alt-bot-not-auto-leader-s3/);
    // Failing controls: auto-leader / banker-bot must NOT falsely link to not-auto-leader; auto-leader / runner-bot must NOT match RED R1!
    assert.doesNotMatch(rowFor('auto-leader', 'banker-bot'), /win-banker-bot-not-auto-leader-s2/);
    assert.doesNotMatch(rowFor('auto-leader', 'runner-bot'), /win-banker-bot-not-auto-leader-s2|win-alt-bot-not-auto-leader-s3/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Showcase decluttering: scopes primary and solo cards 1-to-1 without prefix or opportunity-study leakage', () => {
  // Catches cross-study replay pollution (opportunity runs leaking onto #candidates/#solo-candidates/#match-reel)
  // and shorter-prefix IDs (`drum` matching `drum-v1`, `hopper` matching `hopper-climb`).
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-declutter-'));
  try {
    const replaysDir = path.join(dir, 'replays');
    mkdirSync(replaysDir, {recursive: true});
    writeFileSync(path.join(replaysDir, 'index.html'), '<html></html>\n', 'utf8');
    writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({
      schema: 'agent-frc/concept-replay-manifest@1',
      seasonLabel: 'Synthetic Yard',
      runs: [
        {
          id: 'route-drum-feed-s1',
          studyId: 'feed-routes',
          roleId: 'drum-cycler',
          contextId: 'feed',
          solo: true,
          title: '#1 drum-cycler [feed] (seed 1, 210-0)',
          mode: 'physics3d',
          trace: 'route-drum-feed-s1.trace.json',
          native: 'route-drum-feed-s1.native.json',
          score: {blue: 210, red: 0},
          candidates: [{id: 'drum', name: 'Drum', slots: ['B1']}],
        },
        {
          id: 'climb-hopper-alliance-s1',
          studyId: 'climb-levels',
          roleId: 'hopper-climb',
          contextId: 'alliance',
          title: '#1 hopper-climb [alliance] (seed 1, 300-150)',
          mode: 'physics3d',
          trace: 'climb-hopper-alliance-s1.trace.json',
          native: 'climb-hopper-alliance-s1.native.json',
          score: {blue: 300, red: 150},
          candidates: [
            {id: 'hopper', name: 'Hopper', slots: ['B1']},
            {id: 'drum', name: 'Drum', slots: ['B2']},
          ],
        },
        {
          id: 'solo-drum-s1',
          studyId: 'solo-scoring',
          roleId: 'drum',
          contextId: 'solo',
          solo: true,
          title: '#1 drum [solo] (seed 1, 200-0)',
          mode: 'physics3d',
          trace: 'solo-drum-s1.trace.json',
          native: 'solo-drum-s1.native.json',
          score: {blue: 200, red: 0},
          candidates: [{id: 'drum', name: 'Drum', slots: ['B1']}],
        },
        {
          id: 'solo-drum-v1-s2',
          studyId: 'solo-scoring',
          roleId: 'drum-v1',
          contextId: 'solo',
          solo: true,
          title: '#2 drum-v1 [solo] (seed 2, 160-0)',
          mode: 'physics3d',
          trace: 'solo-drum-v1-s2.trace.json',
          native: 'solo-drum-v1-s2.native.json',
          score: {blue: 160, red: 0},
          candidates: [{id: 'drum-v1', name: 'Drum v1', slots: ['B1']}],
        },
        {
          id: 'drum-s3',
          studyId: 'ranking',
          roleId: 'drum',
          contextId: 'regional',
          title: '#1 drum (seed 3, 250-180)',
          mode: 'physics3d',
          trace: 'drum-s3.trace.json',
          native: 'drum-s3.native.json',
          score: {blue: 265, red: 190},
          candidates: [{id: 'drum', name: 'Drum', slots: ['B1']}],
        },
        {
          id: 'drum-v1-s4',
          studyId: 'ranking',
          roleId: 'drum-v1',
          contextId: 'regional',
          title: '#2 drum-v1 (seed 4, 210-180)',
          mode: 'physics3d',
          trace: 'drum-v1-s4.trace.json',
          native: 'drum-v1-s4.native.json',
          score: {blue: 215, red: 185},
          candidates: [{id: 'drum-v1', name: 'Drum v1', slots: ['B1']}],
        },
      ],
    }, null, 2) + '\n', 'utf8');

    const rankStudy = path.join(dir, 'ranking.json');
    writeFileSync(rankStudy, JSON.stringify({
      comparison: {study: 'ranking'},
      ranking: [
        {rank: 1, id: 'drum', meanMargin: 75, worstMargin: 60},
        {rank: 2, id: 'drum-v1', meanMargin: 30, worstMargin: 20},
      ],
    }) + '\n', 'utf8');

    const soloStudy = path.join(dir, 'solo-scoring.json');
    writeFileSync(soloStudy, JSON.stringify({
      comparison: {study: 'solo-scoring'},
      ranking: [
        {rank: 1, id: 'drum', meanMargin: 200, worstMargin: 200},
        {rank: 2, id: 'drum-v1', meanMargin: 160, worstMargin: 160},
      ],
    }) + '\n', 'utf8');

    const oppStudy = path.join(dir, 'feed-routes.json');
    writeFileSync(oppStudy, JSON.stringify({
      title: 'Feed Routes',
      side: 'blue',
      comparison: {
        study: 'feed-routes',
        cells: [{context: 'feed', role: 'drum-cycler', score: {blue: 210, red: 0}, meanRp: 4}],
      },
      ranking: [{rank: 1, id: 'drum-cycler', meanMargin: 210}],
    }) + '\n', 'utf8');

    const oppClimb = path.join(dir, 'climb-levels.json');
    writeFileSync(oppClimb, JSON.stringify({
      title: 'Climb Levels',
      side: 'blue',
      comparison: {
        study: 'climb-levels',
        cells: [{context: 'alliance', role: 'hopper-climb', score: {blue: 300, red: 150}, meanRp: 6}],
      },
      ranking: [{rank: 1, id: 'hopper-climb', meanMargin: 150}],
    }) + '\n', 'utf8');

    const outDir = path.join(dir, 'showcase');
    const res = buildConceptShowcase({
      replaysDir,
      studyFiles: [rankStudy],
      soloStudyFiles: [soloStudy],
      opportunityStudyFiles: [oppStudy, oppClimb],
      outDir,
    });
    assert.equal(res.runCount, 2);
    assert.equal(res.soloRunCount, 2);

    const html = readFileSync(res.indexPath, 'utf8');
    const soloDrumCard = html.match(/<article class="cand-card" data-solo-candidate="drum"[\s\S]*?<\/article>/)?.[0] ?? '';
    const rankDrumCard = html.match(/<article class="cand-card[^"]*" data-candidate="drum"[\s\S]*?<\/article>/)?.[0] ?? '';
    const matchReel = html.match(/<section class="reel" id="match-reel"[\s\S]*?<\/section>/)?.[0] ?? '';

    // 1-to-1 links on solo & ranking cards, with normalized score replacing stale study score
    assert.match(soloDrumCard, /3D Solo Replays \(1\)/);
    assert.match(soloDrumCard, /solo-drum-s1/);
    assert.doesNotMatch(soloDrumCard, /solo-drum-v1-s2|route-drum-feed-s1/);
    assert.doesNotMatch(soloDrumCard, /\(\d+\s+solo pts\)/);

    assert.match(rankDrumCard, /Consequential matches \(1\)/);
    assert.match(rankDrumCard, /drum-s3/);
    assert.match(rankDrumCard, /seed 3, 265-190/);
    assert.doesNotMatch(rankDrumCard, /250-180|drum-v1-s4|climb-hopper-alliance-s1/);

    // Match reel excludes opportunity runs; opportunity section still links both opportunity replays
    assert.doesNotMatch(matchReel, /climb-hopper-alliance-s1/);
    assert.match(html, /route-drum-feed-s1/);
    assert.match(html, /climb-hopper-alliance-s1/);
    assert.match(html, /Watch #1 Solo Baseline/);
    // Failing control: without --solo-expectation, #solo-expectation-audit is not rendered
    assert.doesNotMatch(html, /id="solo-expectation-audit"/);

    // Passing case: with --solo-expectation, #solo-expectation-audit renders Expected vs Actual + Path QC + Watch 3D
    const expPath = path.join(dir, 'solo-exp.json');
    writeFileSync(expPath, JSON.stringify({
      runs: [{
        runId: 'solo-drum-s1',
        studyId: 'solo-scoring',
        candidateId: 'drum',
        expectedTotalPts: 200,
        expectedRangePts: [165, 235],
        actualTotalPts: 215,
        deltaPts: 15,
        autoPts: 28,
        teleopPts: 187,
        climbPts: 0,
        primaryLane: 'underpass',
        laneSummary: 'Underpass 92%',
        pathSmoothnessOk: true,
        uncommandedReversals: 1,
        allChecksPassed: true,
        explanation: 'Within expected range; serial intake and flat underpass verified.',
      }],
    }) + '\n', 'utf8');
    const resExp = buildConceptShowcase({
      replaysDir,
      studyFiles: [rankStudy],
      soloStudyFiles: [soloStudy],
      soloExpectationFile: expPath,
      outDir: path.join(dir, 'showcase-exp'),
    });
    const htmlExp = readFileSync(resExp.indexPath, 'utf8');
    assert.match(htmlExp, /id="solo-expectation-audit"/);
    assert.match(htmlExp, /Expected vs\. Actual Solo Study Audit \(1\/1 PASS\)/);
    assert.match(htmlExp, /Path PASS \(1 rev\)/);
    assert.match(htmlExp, /Underpass 92%/);
    assert.match(htmlExp, /replays\/index\.html\?run=solo-drum-s1&amp;bot=B1/);

    // Preliminary design co-hosting: auto-detects ./preliminary-design/releases.json and accepts --preliminary-href / --preliminary-summary
    const coDir = path.join(dir, 'showcase-cohosted');
    mkdirSync(path.join(coDir, 'preliminary-design'), {recursive: true});
    writeFileSync(path.join(coDir, 'preliminary-design', 'releases.json'), JSON.stringify({
      releases: ['1.0'], designs: {1: {name: 'Drum shooter'}}, designStatus: {'1.0': 'in-progress'}, current: '1.0',
    }) + '\n', 'utf8');
    const resCo = buildConceptShowcase({
      replaysDir,
      studyFiles: [rankStudy],
      outDir: coDir,
    });
    const htmlCo = readFileSync(resCo.indexPath, 'utf8');
    assert.match(htmlCo, /id="preliminary-review-cta"/);
    assert.match(htmlCo, /href="preliminary-design\/index\.html"/);
    assert.match(htmlCo, /Preliminary design staged: Drum shooter 1\.0 \(in-progress\)\./);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Study report theming: light palette, .limits-link chips, inline auto-open script, backHref CTA, and .opp-table a styling', async () => {
  const {resultsPage} = await import('../scripts/concept-results-page.mjs');
  const makeScreen = (findingStatus, covStatus) => ({
    basis: {reading: 'Base'},
    reply: {readings: [{reading: 'Base', findings: [{rule: 'R101', label: 'Perimeter', status: findingStatus, detail: 'checked'}]}]},
    coverage: [{reading: 'Base', findings: [{rule: 'R101', status: covStatus}]}],
  });
  const resultsDoc = {
    schema: 'agent-frc/concept-results@1',
    study: {file: 'kickoff/studies/ranking.json'},
    side: 'blue',
    plannedMatches: 6,
    ranking: [
      {rank: 1, id: 'clean-bot', meanMargin: 12, worstMargin: 8, maximumRegret: 0, featureCount: 2, pareto: true},
      {rank: 2, id: 'open-bot', meanMargin: 6, worstMargin: 2, maximumRegret: 6, featureCount: 3, pareto: false},
      {rank: 3, id: 'fail-bot', meanMargin: 1, worstMargin: -2, maximumRegret: 11, featureCount: 4, pareto: false},
    ],
    officialLimits: {
      'clean-bot': makeScreen('PASS', 'covered'),
      'open-bot': makeScreen('PASS', 'open'),
      'fail-bot': makeScreen('FAIL', 'covered'),
    },
  };

  const standalone = resultsPage(resultsDoc);
  // Unified light engineering-sheet palette (no dark-mode override) and preserved header literal
  assert.doesNotMatch(standalone, /prefers-color-scheme:\s*dark/i);
  assert.match(standalone, /header\.site-header\{background:#142f63;color:#ffffff;border-bottom:4px solid #ffb282\}/);
  // Tactile .limits-link chip variants
  assert.match(standalone, /<a class="limits-link is-clean" href="#robot-limits-clean-bot">Screening details<span aria-hidden="true">↓<\/span><\/a>/);
  assert.match(standalone, /<a class="limits-link is-open" href="#robot-limits-open-bot">1 open<span aria-hidden="true">↓<\/span><\/a>/);
  assert.match(standalone, /<a class="limits-link is-fail" href="#robot-limits-fail-bot">1 FAIL<span aria-hidden="true">↓<\/span><\/a>/);
  // Inline auto-open <script> with NO src= attribute
  assert.match(standalone, /<script>[\s\S]*#robot-limits-[\s\S]*\.open=true[\s\S]*<\/script>/);
  assert.doesNotMatch(standalone, /<script[^>]*\bsrc=/i);
  // Failing control: standalone resultsPage without backHref omits Back to Concept Showcase CTA
  assert.doesNotMatch(standalone, /Back to Concept Showcase/);
  assert.match(standalone, /<h1>Ranking<\/h1>/);

  // Showcase build re-renders concept-results@1 JSON siblings with backHref: '../index.html' and preserves .opp-table a link styling
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-study-theme-'));
  try {
    const rankJson = path.join(dir, 'ranking.json');
    const rankHtml = path.join(dir, 'ranking.html');
    const rawHtml = path.join(dir, 'raw-notes.html');
    writeFileSync(rankJson, JSON.stringify(resultsDoc, null, 2) + '\n', 'utf8');
    writeFileSync(rankHtml, '<html><body>stale page</body></html>\n', 'utf8');
    writeFileSync(rawHtml, '<html><body>raw fallback page</body></html>\n', 'utf8');
    const outDir = path.join(dir, 'out');
    const built = buildConceptShowcase({
      studyFiles: [rankJson],
      studyPages: [rankHtml, rawHtml],
      outDir,
    });
    const renderedStudy = readFileSync(path.join(outDir, 'studies', 'ranking.html'), 'utf8');
    assert.match(renderedStudy, /<a class="cta secondary" href="\.\.\/index\.html">← Back to Concept Showcase<\/a>/);
    assert.doesNotMatch(renderedStudy, /stale page/);
    // Failing control: page without a concept-results@1 JSON sibling falls back to cpSync verbatim
    const fallbackStudy = readFileSync(path.join(outDir, 'studies', 'raw-notes.html'), 'utf8');
    assert.match(fallbackStudy, /raw fallback page/);
    const indexHtml = readFileSync(built.indexPath, 'utf8');
    assert.match(indexHtml, /\.opp-table a\{color:var\(--blue\);font-weight:700;text-decoration:none\}/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
