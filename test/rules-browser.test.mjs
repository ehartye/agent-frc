/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildRulesShowcase, renderRulesShowcaseHtml, RULES_MODEL_SCHEMA} from '../scripts/rules-showcase.mjs';
import {buildProjectHub} from '../scripts/project-hub.mjs';
import {formatRuleIdLink} from '../scripts/ui/pit-deck-kit.mjs';
import {renderConceptShowcaseHtml} from '../scripts/concept-showcase.mjs';
import {resolveGameRuntime} from '../scripts/game-runtime.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const EXPORT_PY = path.join(ROOT, 'scripts', 'rules-model-export.py');

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function syntheticModel() {
  return {
    schema: RULES_MODEL_SCHEMA,
    season: '9999',
    game: {
      id: 'game.synth',
      label: 'SYNTHETIC WIDGET CHALLENGE',
      name: 'SYNTHETIC WIDGET CHALLENGE',
      year: 9999,
      alliances: '2 items',
      robotsPerAlliance: '3 items',
      teamsPerAlliance: '3 items',
      matchEnd: '150 s',
      momentaryUnder: '3 s',
      continuousOver: '10 s',
      evidenceCutoff: null,
      crossRefs: {cites: ['src.overview'], usedBy: []},
    },
    documents: [
      {
        id: 'doc.manual',
        label: 'Synthetic Game Manual',
        kind: 'Manual',
        version: 'Rev 2',
        issued: '2099-01-10',
        sha256: 'a'.repeat(64),
        location: 'https://example.invalid/manual/synthetic-game-manual.pdf',
        isPdfUrl: true,
        isHttpUrl: true,
      },
      {
        id: 'doc.local',
        label: 'Local Note File',
        kind: 'Update',
        version: 'Rev 1',
        issued: null,
        sha256: null,
        location: 'notes/local.pdf',
        isPdfUrl: false,
        isHttpUrl: false,
      },
    ],
    clock: [
      {
        id: 'period.auto',
        type: 'period',
        label: 'AUTO',
        kind: 'Phase',
        start: '0 s',
        end: '15 s',
        control: 'Autonomous',
        crossRefs: {cites: ['src.overview'], usedBy: [{id: 'award.dock-auto', label: 'DOCK (AUTO)', field: 'during'}]},
      },
    ],
    scoring: {
      awards: [
        {
          id: 'award.dock-auto',
          type: 'award',
          label: 'DOCK (AUTO)',
          term: 'DOCK',
          achievement: {id: 'ach.dock', label: 'Robot docked'},
          value: '6 match points',
          during: ['AUTO'],
          assessed: '15 s',
          levels: ['qualification', 'playoff'],
          eachBeyond: null,
          creditEvent: 'Checked',
          crossRefs: {cites: ['src.s1'], usedBy: []},
        },
      ],
      achievements: [
        {
          id: 'ach.dock',
          type: 'achievement',
          label: 'Robot docked',
          term: 'DOCK',
          actor: 'Robot',
          test: 'observed',
          crossRefs: {cites: ['src.s1'], usedBy: [{id: 'award.dock-auto', label: 'DOCK (AUTO)', field: 'achievement'}]},
        },
      ],
      caps: [],
    },
    fieldAndPieces: {
      pieces: [{id: 'piece.token', type: 'piece', label: 'Token', shape: 'Disk', firmness: 'Rigid', belongs: 'Shared', crossRefs: {cites: ['src.overview'], usedBy: []}}],
      supplies: [],
      routes: [],
      dimensions: [{id: 'dim.frame', type: 'dimension', label: 'Frame height', of: {id: 'thing.tower', label: 'Tower'}, measure: 'Height', value: {text: '1.5 m'}, reference: null, crossRefs: {cites: ['src.s1'], usedBy: []}}],
      things: [{id: 'thing.tower', type: 'thing', label: 'Tower', kind: 'Structure', belongs: 'Alliance', copies: '2 items', partOf: null, roles: [], crossRefs: {cites: ['src.s1'], usedBy: [{id: 'dim.frame', label: 'Frame height', field: 'of'}]}}],
      zones: [],
      stores: [],
    },
    inspectionAndStartRules: [
      {
        id: 'limit.r101',
        type: 'limit',
        label: 'Robot starting height',
        actor: {id: 'thing.robot', label: 'Robot'},
        when: ['match start'],
        measure: 'Height',
        basis: 'Measured',
        per: ['each robot'],
        bounds: {least: null, most: '1.1 m', text: 'at most 1.1 m'},
        edges: 'allowed',
        conditions: [],
        excludes: [],
        orMeets: [],
        allowance: [],
        consequences: ['Match will not start until remedied'],
        judgedBy: 'Inspectors',
        crossRefs: {cites: ['src.r101'], usedBy: []},
      },
    ],
    matchRulesAndPenalties: {
      limits: [
        {
          id: 'limit.m202',
          type: 'limit',
          label: 'Possession limit',
          actor: {id: 'thing.robot', label: 'Robot'},
          when: ['teleop'],
          measure: 'Count',
          basis: 'Measured',
          per: ['each robot'],
          bounds: {least: null, most: '1 item', text: 'at most 1 item'},
          edges: 'allowed',
          conditions: [],
          excludes: [],
          orMeets: [],
          allowance: [],
          consequences: ['Penalty: FOUL'],
          judgedBy: 'Officials',
          crossRefs: {cites: ['src.m202'], usedBy: []},
        },
      ],
      requirements: [],
      penalties: [
        {
          id: 'pen.foul',
          type: 'penalty',
          label: 'FOUL',
          term: 'FOUL',
          pointsToOpponent: '5 match points',
          effect: 'Points to opponent',
          pointsDeducted: '0 match points',
          crossRefs: {cites: ['src.m202'], usedBy: []},
        },
      ],
    },
    openItems: {
      notStated: [{id: 'ns.mass', type: 'not-stated', label: 'Spare bolt limit', role: 'Inspection', measure: 'Mass', stage: 'Inspection', reason: 'Not printed', piece: null, crossRefs: {cites: ['src.local'], usedBy: []}}],
      gaps: [],
      disputes: [],
    },
    sources: {
      'src.overview': {
        id: 'src.overview', label: 'Section 1', key: '1.1', kind: 'Section',
        documentId: 'doc.manual', documentLabel: 'Synthetic Game Manual', documentVersion: 'Rev 2',
        page: 12, quote: 'The synthetic match lasts 150 seconds.', coverage: 'Modeled',
        pdfUrl: 'https://example.invalid/manual/synthetic-game-manual.pdf#page=12',
      },
      'src.s1': {
        id: 'src.s1', label: 'Scoring table', key: 'Table 4-1', kind: 'Table',
        documentId: 'doc.manual', documentLabel: 'Synthetic Game Manual', documentVersion: 'Rev 2',
        page: 28, quote: 'Docking during AUTO awards 6 match points.', coverage: 'Modeled',
        pdfUrl: 'https://example.invalid/manual/synthetic-game-manual.pdf#page=28',
      },
      'src.r101': {
        id: 'src.r101', label: 'Rule R101', key: 'R101', kind: 'Numbered rule',
        documentId: 'doc.manual', documentLabel: 'Synthetic Game Manual', documentVersion: 'Rev 2',
        page: 41, quote: 'Robots may not exceed 1.1 m at match start.', coverage: 'Modeled',
        pdfUrl: 'https://example.invalid/manual/synthetic-game-manual.pdf#page=41',
      },
      'src.m202': {
        id: 'src.m202', label: 'Rule M202', key: 'M202', kind: 'Numbered rule',
        documentId: 'doc.manual', documentLabel: 'Synthetic Game Manual', documentVersion: 'Rev 2',
        page: null, quote: 'Robots may control at most 1 Token during play.', coverage: 'Modeled',
        pdfUrl: 'https://example.invalid/manual/synthetic-game-manual.pdf',
      },
      'src.local': {
        id: 'src.local', label: 'Local note', key: 'N1', kind: 'Section',
        documentId: 'doc.local', documentLabel: 'Local Note File', documentVersion: 'Rev 1',
        page: 2, quote: 'Local note without HTTP location.', coverage: 'Out event',
        pdfUrl: null,
      },
    },
    counts: {
      documents: 2, sources: 5, clock: 1, awards: 1, achievements: 1, caps: 0,
      inspectionAndStartRules: 1, matchLimits: 1, matchRequirements: 0, penalties: 1,
      pieces: 1, supplies: 0, routes: 0, dimensions: 1, things: 1, zones: 0, stores: 0,
      notStated: 1, gaps: 0, disputes: 0,
    },
  };
}

test('rules-showcase renders all 6 tabs, SHA-256 summary, outbound PDF #page=N links, deep-link JS, and zero embedded PDFs', t => {
  // Failure caught: broken PDF deep links, missing tabs/search/hash navigation, or embedded PDF blobs.
  const dir = makeTempDir(t, 'rules-showcase-');
  const modelPath = path.join(dir, 'in-model.json');
  writeFileSync(modelPath, JSON.stringify(syntheticModel()), 'utf8');
  const out = buildRulesShowcase({modelFile: modelPath, outDir: path.join(dir, 'docs', 'rules'), cwd: dir});
  assert.ok(existsSync(out.indexPath));
  assert.ok(existsSync(out.modelPath));
  const html = readFileSync(out.indexPath, 'utf8');

  // Persistent phase switcher with Game Rules active
  assert.match(html, /data-active-phase="rules"/);
  assert.match(html, /Game Rules/);
  // Document SHA-256 + outbound PDF deep link with noopener noreferrer
  assert.match(html, /SHA-256 aaaaaaaaaaaa/);
  assert.match(html, /https:\/\/example\.invalid\/manual\/synthetic-game-manual\.pdf#page=41/);
  assert.match(html, /Open Official PDF \(p\. 41\) ↗/);
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  // Zero embedded PDF elements
  assert.doesNotMatch(html, /<embed\b|<object\b|<iframe\b|data:application\/pdf/i);
  // All 6 tabs present
  for (const label of ['Overview &amp; Clock', 'Scoring &amp; RPs', 'Robot Limits', 'Match Rules &amp; Fouls', 'Field &amp; Pieces', 'Open Notes']) {
    assert.ok(html.includes(label), `missing tab ${label}`);
  }
  // Deep-link rule IDs & client search/hash navigation
  for (const rid of ['limit.r101', 'award.dock-auto', 'thing.tower', 'limit.m202', 'pen.foul', 'ns.mass']) {
    assert.ok(html.includes(`data-rule-id="${rid}"`), `missing rule card ${rid}`);
  }
  assert.match(html, /function jumpToHash\(/);
  assert.match(html, /url\.searchParams\.set\('q'/);
  assert.match(html, /ev\.key==='\/'/);
  // Deduplicated quote store + collapsible drawer
  assert.match(html, /id="rm-sources-data"/);
  assert.match(html, /class="rm-quote-drawer"/);
  assert.match(html, /Synthet|Robots may not exceed 1\.1 m at match start\./);
});

test('rules-showcase control: rejects wrong schema instead of rendering empty page', t => {
  // Failure caught: silently rendering an invalid or wrong-schema JSON file as an empty rules browser.
  const dir = makeTempDir(t, 'rules-bad-');
  const badPath = path.join(dir, 'bad.json');
  writeFileSync(badPath, JSON.stringify({schema: 'agent-frc/wrong@99'}), 'utf8');
  assert.throws(() => buildRulesShowcase({modelFile: badPath, outDir: path.join(dir, 'out'), cwd: dir}), /agent-frc\/rules-model@1/);
});

test('rules-model-export.py emits clean model JSON with no raw repr and proper #page=N PDF links', t => {
  // Failure caught: Python repr() leaks or missing/malformed outbound PDF page URLs during export.
  let rt;
  try {
    rt = resolveGameRuntime();
  } catch {
    t.skip('No prepared game runtime available in this environment.');
    return;
  }
  const dir = makeTempDir(t, 'rules-export-');
  const outJson = path.join(dir, 'rules-model.json');
  const pyCode = [
    'import importlib.util, json, sys',
    `spec = importlib.util.spec_from_file_location("rm_exp", ${JSON.stringify(EXPORT_PY)})`,
    'mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)',
    'from game_model.base import Document, Source',
    'from game_model.field import Game, Period',
    'from game_model.pieces import Piece',
    'from game_model.quantities import Count, Duration, Instant',
    'from game_model.rules import Limit',
    'from game_model.season import Season',
    'from game_model.vocab import Basis, Belonging, Blank, Control, Edges, Firmness, Judge, Measure, Per, PeriodKind, Shape, Stage, Unbounded',
    'from game_model.vocab_docs import Coverage, DocKind, SourceKind',
    'doc_http = Document(id="doc.http", label="Synthetic Manual", kind=DocKind.MANUAL, version="V1", issued=Blank.NOT_STATED, location="https://example.invalid/synth.pdf", sha256="b"*64)',
    'doc_local = Document(id="doc.local", label="Local Draft", kind=DocKind.TEAM_UPDATE, version="V0", issued=Blank.NOT_STATED, location="draft.pdf", sha256=Blank.NOT_STATED)',
    'src_p = Source(id="src.p", label="Rule S1", key="S1", kind=SourceKind.NUMBERED_RULE, document=doc_http, page=7, quote="Keep height at most 2 items.", coverage=Coverage.COVERED)',
    'src_np = Source(id="src.np", label="No page", key="S2", kind=SourceKind.SECTION, document=doc_http, page=Blank.NOT_STATED, quote="General overview.", coverage=Coverage.COVERED)',
    'src_loc = Source(id="src.loc", label="Local", key="L1", kind=SourceKind.SECTION, document=doc_local, page=3, quote="Local quote.", coverage=Coverage.OUT_EVENT)',
    'g = Game(id="game.s", label="SYNTH", sources=(src_np,), alliances=Count(2), robots_per_alliance=Count(3), teams_per_alliance=Count(3), match_end=Instant(150), momentary_under=Duration(3), continuous_over=Duration(10), evidence_cutoff=Blank.NOT_STATED, year=2099, name="SYNTH")',
    'p = Period(id="period.a", label="AUTO", sources=(src_np,), kind=PeriodKind.PHASE, start=Instant(0), end=Instant(15), control=Control.AUTONOMOUS)',
    'pc = Piece(id="piece.cube", label="Cube", sources=(src_p,), term="CUBE", shape=Shape.CUBE, firmness=Firmness.RIGID, belongs=Belonging.SHARED)',
    'lim = Limit(id="limit.s1", label="Start token count", sources=(src_p,), subject=pc, measure=Measure.COUNT, basis=Basis.MEASURED, per=(Per.EACH_ROBOT,), least=Unbounded.UNBOUNDED, most=Count(1), edges=Edges.ALLOWED, or_meets=(), only=(), reference=Blank.NOT_APPLICABLE, tolerance=Blank.NOT_APPLICABLE, events=(), excludes=(), when=(Stage.MATCH_START,), conditions=(), judged_by=Judge.INSPECTORS, allowance=(), consequences=())',
    's = Season([doc_http, doc_local, src_p, src_np, src_loc, g, p, pc, lim])',
    's.name = "synth"',
    'out = mod.export_rules_model(s)',
    `open(${JSON.stringify(outJson)}, "w", encoding="utf-8").write(json.dumps(out))`,
  ].join('\n');
  const res = spawnSync(rt.python, ['-I', '-B', '-c', pyCode], {encoding: 'utf8', windowsHide: true});
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const raw = readFileSync(outJson, 'utf8');
  assert.doesNotMatch(raw, /\(id='|Blank\.|Measure\.|Stage\.|Source\(|Unbounded\./);
  const model = JSON.parse(raw);
  assert.equal(model.schema, RULES_MODEL_SCHEMA);
  assert.equal(model.sources['src.p'].pdfUrl, 'https://example.invalid/synth.pdf#page=7');
  assert.equal(model.sources['src.np'].pdfUrl, 'https://example.invalid/synth.pdf');
  assert.equal(model.sources['src.loc'].pdfUrl, null);
  assert.equal(model.inspectionAndStartRules[0].id, 'limit.s1');
  assert.equal(model.inspectionAndStartRules[0].bounds.text, 'at most 1 item');
});

test('project-hub includes Game Rules tab and concept-showcase deep-links rule IDs when rulesHref is set', t => {
  // Failure caught: Game Rules browser missing from project hub or rule IDs not deep-linking from concept showcase.
  const dir = makeTempDir(t, 'rules-hub-');
  const docsRules = path.join(dir, 'docs', 'rules');
  mkdirSync(docsRules, {recursive: true});
  writeFileSync(path.join(docsRules, 'rules-model.json'), JSON.stringify(syntheticModel()), 'utf8');
  writeFileSync(path.join(docsRules, 'index.html'), renderRulesShowcaseHtml(syntheticModel()), 'utf8');
  const docsConcept = path.join(dir, 'docs', 'concept');
  mkdirSync(docsConcept, {recursive: true});
  writeFileSync(path.join(docsConcept, 'index.html'), '<html></html>', 'utf8');

  const hub = buildProjectHub({projectRoot: dir, siteDir: path.join(dir, 'docs')});
  const rulesPhase = hub.manifest.phases.find(p => p.id === 'rules');
  assert.ok(rulesPhase, 'expected rules phase in phases.json');
  assert.equal(rulesPhase.href, 'rules/index.html');
  assert.equal(rulesPhase.label, 'Game Rules');
  const hubHtml = readFileSync(hub.indexPath, 'utf8');
  assert.match(hubHtml, /href="\.\/rules\/index\.html"/);

  // formatRuleIdLink with and without rulesHref (control)
  const linked = formatRuleIdLink('limit.r101', {rulesHref: '../rules/index.html'});
  assert.match(linked, /<a [^>]*href="\.\.\/rules\/index\.html#limit\.r101"/);
  const plain = formatRuleIdLink('limit.r101', {rulesHref: null});
  assert.doesNotMatch(plain, /<a /);

  // concept-showcase renders deep-linked foul rule IDs and Game Rules phase tab
  const html = renderConceptShowcaseHtml({
    seasonLabel: 'Synthetic Season',
    rulesHref: '../rules/index.html',
    candidates: [{id: 'bot-a', name: 'Bot A', rank: 1, meanMargin: 5, worstMargin: 2}],
    runs: [{
      id: 'run-1', title: 'Match 1', mode: 'physics3d', score: {blue: 20, red: 10},
      candidates: [{id: 'bot-a', side: 'blue', slot: 'B1'}],
      foulMarkers: [{robotId: 'B1', isFocal: true, rule: 'limit.m202', count: 1, points: 5}],
    }],
  });
  assert.match(html, /href="\.\.\/rules\/index\.html#limit\.m202"/);
  assert.match(html, /data-phase-id="rules"/);
});
