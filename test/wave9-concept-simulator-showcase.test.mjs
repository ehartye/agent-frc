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
    assert.match(htmlWithStudy, /<h3>Alpha Shooter<\/h3>/);
    assert.match(htmlWithStudy, /<h3>Beta Placer<\/h3>/);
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
  skip: !hasKernelRuntime() && 'installed frc_design_kernel + game_model not available',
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
