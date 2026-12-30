/** @lane merge
 * @subject scripts/concept_rehearsal.py scripts/concept-rehearsal.mjs scripts/concept-tournament.mjs scripts/field-hydrate.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runConceptRehearsal } from '../scripts/concept-rehearsal.mjs';
import { main as runTournamentMain } from '../scripts/concept-tournament.mjs';
import { runFieldHydrate, USAGE as FIELD_HYDRATE_USAGE } from '../scripts/field-hydrate.mjs';
import { resolveKernelCliPython } from '../scripts/game-runtime.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PYTHON = resolveKernelCliPython();

function mergedPythonPath() {
  return [path.join(ROOT, 'scripts'), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
}

function probeRuntime() {
  const probe = spawnSync(
    PYTHON,
    [
      '-c',
      'import frc_design_kernel.trials.concept_kinematic, frc_design_kernel.measure.field_assets, game_model, OCP; '
      + 'assert hasattr(frc_design_kernel.measure.field_assets, "ensure_cached_viewer_glb")',
    ],
    { cwd: ROOT, env: { ...process.env, PYTHONPATH: mergedPythonPath() }, encoding: 'utf8' },
  );
  return probe.status === 0;
}

const RUNTIME_OK = probeRuntime();

function findFilesByExt(dir, ext) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findFilesByExt(full, ext));
    else if (entry.name.toLowerCase().endsWith(ext)) out.push(full);
  }
  return out;
}

/**
 * Create a season-neutral synthetic season pack + STEP file + scenario + bot + behavior
 * in a temporary directory, using only invented names and year 2000.
 */
function buildSyntheticFixture(tmpDir, { cadUrl = null, includeCadJson = true } = {}) {
  const script = `
import hashlib, json, sys
from datetime import date
from pathlib import Path
from OCP.IFSelect import IFSelect_RetDone
from OCP.Interface import Interface_Static
from OCP.STEPCAFControl import STEPCAFControl_Writer
from OCP.STEPControl import STEPControl_AsIs
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDocStd import TDocStd_Document
from OCP.TopLoc import TopLoc_Location
from OCP.XCAFDoc import XCAFDoc_DocumentTool
from frc_design_kernel.kernel import shapes
from frc_design_kernel.kernel.quiet import quiet
from frc_design_kernel.measure import field_geometry
from game_model import (
    Achievement, Actor, Award, Belonging, Blank, CheckedAt, Control, Copy, Count,
    CountedUntil, Coverage, DocKind, Document, Duration, Firmness, Game, Instant,
    Judge, MatchLevel, Nature, Observed, Period, PeriodKind, Piece, Points, Season,
    Shape, Side, Source, SourceKind, Tape, Thing, ThingKind, Unbounded, Zone, ZoneForm,
)
from game_model.snapshots import write_snapshot
from game_model.vocab_select import CreditEvent, PartRole

root = Path(sys.argv[1])
cad_url = sys.argv[2]
include_cad = sys.argv[3] == "1"

pack_dir = root / "season-alpha"
field_dir = pack_dir / "field"
field_dir.mkdir(parents=True, exist_ok=True)

NA = Blank.NOT_APPLICABLE
BOOK = "Synthetic alpha arena: Opening 0-2s, Main 2-6s."
DOC = Document(
    id="doc.alpha", label="alpha rule book", kind=DocKind.MANUAL, version="1",
    issued=date(2000, 1, 1), location="synthetic", sha256=hashlib.sha256(BOOK.encode()).hexdigest(),
)
SRC = Source(
    id="src.alpha", label="alpha rule", key="A1", kind=SourceKind.NUMBERED_RULE,
    document=DOC, page=1, quote=BOOK, coverage=Coverage.COVERED,
)
S = (SRC,)
BOTH = (MatchLevel.QUALIFICATION, MatchLevel.PLAYOFF)

def _own(row):
    return Copy(of=row, side=Side.OWN)

game = Game(
    id="game", label="alpha match", sources=S,
    alliances=Count(2), robots_per_alliance=Count(1), teams_per_alliance=Count(1),
    match_end=Instant(6), momentary_under=Duration(3), continuous_over=Duration(10), year=2000,
)
opening = Period(id="period.opening", label="Opening", sources=S, kind=PeriodKind.PHASE, start=Instant(0), end=Instant(2), control=Control.AUTONOMOUS)
main_p = Period(id="period.main", label="Main", sources=S, kind=PeriodKind.PHASE, start=Instant(2), end=Instant(6), control=Control.DRIVER_OPERATED)
fld = Thing(id="thing.field", label="field", sources=S, kind=ThingKind.FIELD, belongs=Belonging.SHARED, copies=Count(1), part_of=())
robot = Thing(id="thing.robot", label="robot", sources=S, kind=ThingKind.ROBOT, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=())
bumpers = Thing(id="thing.bumpers", label="bumpers", sources=S, kind=ThingKind.ROBOT_PART, belongs=Belonging.EACH_ROBOT, copies=NA, part_of=(robot,), roles=(PartRole.BUMPERS,))
spine = Thing(id="thing.spine", label="center divider", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.SHARED, copies=Count(1), part_of=(fld,))
goal = Thing(id="thing.goal", label="goal structure", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(fld,))
mouth = Thing(id="thing.goal-mouth", label="goal mouth", sources=S, kind=ThingKind.FEATURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(goal,))
orb = Piece(id="piece.orb", label="orb", sources=S, shape=Shape.BALL, firmness=Firmness.RIGID, belongs=Belonging.SHARED)
yard = Zone(id="zone.yard", label="yard", sources=S, form=ZoneForm.VOLUME, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), top=Unbounded.UNBOUNDED, tape=Tape.INCLUDED, part_of=(fld,))
orb_goal = Achievement(
    id="ach.orb-in-goal", label="orb-in-goal", sources=S, actor=Actor.ALLIANCE,
    test=Observed(nature=Nature.EVENT, judged_by=Judge.FIELD_SYSTEM, involves=(orb, _own(goal)), conditions=()),
)
awards = (
    Award(id="award.opening-goal", label="opening-goal", sources=S, achievement=orb_goal, value=Points(2), during=(opening,), assessed=CountedUntil(until=opening.end), levels=BOTH, credit_event=CreditEvent.SENSED),
    Award(id="award.main-goal", label="main-goal", sources=S, achievement=orb_goal, value=Points(1), during=(main_p,), assessed=CountedUntil(until=main_p.end), levels=BOTH, credit_event=CreditEvent.SENSED),
)
season = Season([DOC, SRC, game, opening, main_p, fld, robot, bumpers, spine, goal, mouth, orb, yard, orb_goal, *awards])
write_snapshot(season, pack_dir / "snapshot.json")

def rect(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

authored = {
    "schema": "game_model/field-authored@1",
    "identity": {"year": 2000, "manuals": [DOC.sha256]},
    "boundary": rect(-4.5, -2.8, 4.5, 2.8),
    "items": [
        {"of": "thing.spine", "alliance": "none", "copy": 1, "kind": "shape", "source": {"cited": ["src.alpha"]}, "pieces": [{"plan": rect(-0.2, -0.6, 0.2, 0.6), "band": [0.0, 0.6]}]},
        {"of": "thing.goal", "alliance": "blue", "copy": 1, "kind": "shape", "source": {"cited": ["src.alpha"]}, "pieces": [{"plan": rect(3.6, -0.4, 4.2, 0.4), "band": [0.0, 1.3]}]},
        {"of": "thing.goal", "alliance": "red", "copy": 1, "kind": "shape", "source": {"cited": ["src.alpha"]}, "pieces": [{"plan": rect(-4.2, -0.4, -3.6, 0.4), "band": [0.0, 1.3]}]},
        {"of": "thing.goal-mouth", "alliance": "blue", "copy": 1, "kind": "opening", "source": {"cited": ["src.alpha"]}, "outline": [[3.5, -0.35, 1.2], [4.1, -0.35, 1.2], [4.1, 0.35, 1.2], [3.5, 0.35, 1.2]], "through": [0.0, 0.0, -1.0]},
        {"of": "thing.goal-mouth", "alliance": "red", "copy": 1, "kind": "opening", "source": {"cited": ["src.alpha"]}, "outline": [[-4.1, -0.35, 1.2], [-3.5, -0.35, 1.2], [-3.5, 0.35, 1.2], [-4.1, 0.35, 1.2]], "through": [0.0, 0.0, -1.0]},
        {"of": "zone.yard", "alliance": "blue", "copy": 1, "kind": "shape", "source": {"cited": ["src.alpha"]}, "pieces": [{"plan": rect(0.8, -2.2, 4.2, 2.2), "band": [0.0, 2.5]}]},
        {"of": "zone.yard", "alliance": "red", "copy": 1, "kind": "shape", "source": {"cited": ["src.alpha"]}, "pieces": [{"plan": rect(-4.2, -2.2, -0.8, 2.2), "band": [0.0, 2.5]}]},
    ],
}
(field_dir / "authored.json").write_text(json.dumps(authored, indent=2), encoding="utf-8")
(field_dir / "extracted.json").write_text(json.dumps({
    "schema": "frc-design-kernel/field-geometry@1",
    "units": {"length": "m", "angle": "deg"},
    "items": [],
    "skipped": {"parts": [], "items": []},
}), encoding="utf-8")

step_path = root / "alpha-field.step"
quiet()
doc = TDocStd_Document(TCollection_ExtendedString("AlphaXCAF"))
tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
root_lbl = tool.NewShape()
TDataStd_Name.Set_s(root_lbl, TCollection_ExtendedString("AlphaArena"))
spine_lbl = tool.AddShape(shapes.box((-200, -600, 0), (200, 600, 600)), False)
TDataStd_Name.Set_s(spine_lbl, TCollection_ExtendedString("SpineBox"))
tool.AddComponent(root_lbl, spine_lbl, TopLoc_Location())
tool.UpdateAssemblies()
Interface_Static.SetCVal_s("write.step.unit", "MM")
writer = STEPCAFControl_Writer()
assert writer.Transfer(doc, STEPControl_AsIs) and writer.Write(str(step_path)) == IFSelect_RetDone
sha = field_geometry.digest(step_path).lower()

if include_cad:
    cad_map = {
        "schema": "frc-design-kernel/field-cad-map@1",
        "cad": {
            "url": cad_url or step_path.as_uri(),
            "file": step_path.name,
            "sha256": sha,
            "variant": "synthetic",
            "units": "mm",
            "axes": "Z up",
            "apVersion": None,
            "limits": ["synthetic alpha arena"],
        },
        "transform": {"axes": ["+X", "+Y", "+Z"], "offsetMm": [0, 0, 0]},
        "items": [
            {"of": "thing.spine", "alliance": "none", "copy": 1, "shape": {"parts": ["*/SpineBox"]}},
        ],
    }
    (field_dir / "cad.json").write_text(json.dumps(cad_map, indent=2), encoding="utf-8")

print(json.dumps({
    "packDir": str(pack_dir),
    "fieldDir": str(field_dir),
    "snapshotPath": str(pack_dir / "snapshot.json"),
    "cadJsonPath": str(field_dir / "cad.json") if include_cad else None,
    "stepPath": str(step_path),
    "sha256": sha,
}))
`;
  const raw = execFileSync(
    PYTHON,
    ['-c', script, tmpDir, cadUrl ?? '', includeCadJson ? '1' : '0'],
    { cwd: ROOT, env: { ...process.env, PYTHONPATH: mergedPythonPath() }, encoding: 'utf8' },
  );
  const info = JSON.parse(raw.trim());

  const graphPath = path.join(tmpDir, 'corridor-graph.json');
  writeFileSync(graphPath, JSON.stringify({
    nodes: [
      { id: 'red_goal', x_m: -2.2, y_m: 0.0, tag: 'red' },
      { id: 'mid_n', x_m: 0.0, y_m: 1.6, tag: 'mid' },
      { id: 'blue_goal', x_m: 2.2, y_m: 0.0, tag: 'blue' },
    ],
    edges: [
      { from: 'red_goal', to: 'mid_n' },
      { from: 'mid_n', to: 'blue_goal' },
    ],
  }, null, 2));

  const botPath = path.join(tmpDir, 'alpha-bot.json');
  writeFileSync(botPath, JSON.stringify({
    schema: 'frc-design-kernel/concept@1',
    id: 'alpha-bot',
    name: 'Alpha Bot',
    basis: 'Synthetic alpha bot for hydrated field rehearsal tests.',
    body: {
      frameLength: { value: 28, unit: 'in', label: 'assumed', basis: 'synthetic' },
      frameWidth: { value: 28, unit: 'in', label: 'assumed', basis: 'synthetic' },
      bumper: { value: 3, unit: 'in', label: 'assumed', basis: 'synthetic' },
      stowedHeight: { value: 20, unit: 'in', label: 'assumed', basis: 'synthetic' },
      maxHeight: { value: 42, unit: 'in', label: 'assumed', basis: 'synthetic' },
      maxReach: { value: 8, unit: 'in', label: 'assumed', basis: 'synthetic' },
    },
    mass: { min: 95, max: 110, unit: 'lb', label: 'assumed', basis: 'synthetic' },
    drive: {
      type: 'swerve',
      topSpeed: { value: 150, unit: 'in/s', label: 'assumed', basis: 'synthetic' },
      accel: { value: 250, unit: 'in/s2', label: 'assumed', basis: 'synthetic' },
      rotation: { value: 270, unit: 'deg/s', label: 'assumed', basis: 'synthetic' },
    },
    storage: {
      capacity: { 'piece.orb': { value: 2, unit: 'pieces', label: 'assumed', basis: 'synthetic' } },
      transferTime: { value: 0.25, unit: 's', label: 'assumed', basis: 'synthetic' },
    },
    inputs: [{
      id: 'in-front',
      face: 'front',
      width: { value: 18, unit: 'in', label: 'assumed', basis: 'synthetic' },
      extension: { value: 4, unit: 'in', label: 'assumed', basis: 'synthetic' },
      pieces: ['piece.orb'],
      headingTolerance: { value: 12, unit: 'deg', label: 'assumed', basis: 'synthetic' },
      acquireHeight: { min: 0, max: 4, unit: 'in', label: 'assumed', basis: 'synthetic' },
      secondsPerPiece: { value: 0.4, unit: 's', label: 'assumed', basis: 'synthetic' },
      requiresStop: false,
    }],
    outputs: [{
      id: 'out-place',
      face: 'front',
      kind: 'place',
      pieces: ['piece.orb'],
      secondsPerPiece: { value: 0.5, unit: 's', label: 'assumed', basis: 'synthetic' },
      requiresStop: true,
      successFraction: { value: 0.9, unit: '1', label: 'assumed', basis: 'synthetic' },
      place: {
        standOff: { min: 2, max: 8, unit: 'in', label: 'assumed', basis: 'synthetic' },
        headingTolerance: { value: 10, unit: 'deg', label: 'assumed', basis: 'synthetic' },
        releaseHeight: { min: 10, max: 48, unit: 'in', label: 'assumed', basis: 'synthetic' },
      },
    }],
    concurrency: { intakeWhileScoring: false },
  }, null, 2));

  const behPath = path.join(tmpDir, 'alpha-behavior.json');
  writeFileSync(behPath, JSON.stringify({
    format: 1,
    label: 'Alpha Scorer',
    arbiter: { decision_interval_s: 0.25, commitment_s: 0.4, confirm_s: 1.0, recovery_s: 0.8, cooldown_s: 1.0 },
    stock_selector: { module: 'area-weighted', areas: { 'zone.yard blue 1': { priority: 2.0, max_route_m: 10.0 } } },
    behaviors: [
      { module: 'score_target', priority: 80, params: { min_batch: 1, when_closed: 'stage' } },
      { module: 'collect_stock', priority: 60, params: { fill_target: 2 } },
    ],
  }, null, 2));

  const scenarioPath = path.join(tmpDir, 'scenario.json');
  const scenarioDoc = {
    id: 'alpha-rehearsal',
    title: 'Alpha Rehearsal',
    ...(includeCadJson
      ? { season: './season-alpha' }
      : { seasonSnapshot: './season-alpha/snapshot.json', fieldGeometryDir: './season-alpha/field' }),
    corridorGraph: './corridor-graph.json',
    nativeAreas: ['zone.yard blue 1', 'zone.yard red 1'],
    robots: [
      { id: 'B1', alliance: 'BLUE', slot: 1, bot: './alpha-bot.json', behavior: './alpha-behavior.json', startXY: [2.0, 0.0], preloadIds: ['orb-b1'] },
      { id: 'R1', alliance: 'RED', slot: 1, bot: './alpha-bot.json', behavior: './alpha-behavior.json', startXY: [-2.0, 0.0], preloadIds: ['orb-r1'] },
    ],
    stock: [
      { id: 'orb-b1', kind: 'piece.orb', at: [2.0, 0.4, 0.08], area: 'zone.yard blue 1' },
      { id: 'orb-r1', kind: 'piece.orb', at: [-2.0, -0.4, 0.08], area: 'zone.yard red 1' },
    ],
    scoringTargets: {
      BLUE: { openingKey: 'thing.goal-mouth blue 1', centerXYZ: [3.8, 0.0, 1.2], shootXY: [2.2, 0.0], mode: 'place' },
      RED: { openingKey: 'thing.goal-mouth red 1', centerXYZ: [-3.8, 0.0, 1.2], shootXY: [-2.2, 0.0], mode: 'place' },
    },
  };
  writeFileSync(scenarioPath, JSON.stringify(scenarioDoc, null, 2));

  return { ...info, scenarioPath, botPath, behPath };
}

test('match --pack-viewer stamps fieldCadSha256, writes 0 GLBs in replay dir, hydrates cache, and honors skip flags', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !RUNTIME_OK && 'WP1 kernel runtime with ensure_cached_viewer_glb and OCP not available',
}, () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hydrated-field-rehearsal-'));
  try {
    const stageDir = path.join(tmp, 'fixture');
    mkdirSync(stageDir, { recursive: true });
    // Default cadUrl uses step_path.as_uri() (file://), exercising urllib download + SHA verify + OCP tessellation without blocking Node's event loop.
    const fx = buildSyntheticFixture(stageDir, { includeCadJson: true });

    // 1. Default hydration enabled -> stamps fieldCadSha256, writes 0 GLBs in outDir, hydrates FRC_FIELD_CACHE
    const out1 = path.join(tmp, 'replays-hydrated');
    const cache1 = path.join(tmp, 'cache-1');
    const env1 = { ...process.env, PYTHONPATH: mergedPythonPath(), FRC_FIELD_CACHE: cache1 };
    delete env1.FRC_SKIP_FIELD_HYDRATE;
    const res1 = runConceptRehearsal(
      ['match', '--scenario', fx.scenarioPath, '--seconds', '2', '--pack-viewer', out1],
      { python: PYTHON, env: env1 },
    );
    assert.equal(res1.status, 0, res1.stderr);
    const manifest1 = JSON.parse(readFileSync(path.join(out1, 'manifest.json'), 'utf8'));
    assert.equal(manifest1.fieldCadSha256, fx.sha256);
    assert.deepEqual(findFilesByExt(out1, '.glb'), [], 'packed replay directory must contain 0 .glb files');
    const cachedGlb = path.join(cache1, fx.sha256, 'viewer-field.glb');
    assert.ok(existsSync(cachedGlb), 'viewer-field.glb must be hydrated into FRC_FIELD_CACHE');
    assert.equal(readFileSync(cachedGlb).subarray(0, 4).toString('ascii'), 'glTF');

    // 2. --no-hydrate-field skips hydration while still stamping fieldCadSha256
    const out2 = path.join(tmp, 'replays-no-flag');
    const cache2 = path.join(tmp, 'cache-2');
    const env2 = { ...process.env, PYTHONPATH: mergedPythonPath(), FRC_FIELD_CACHE: cache2 };
    delete env2.FRC_SKIP_FIELD_HYDRATE;
    const res2 = runConceptRehearsal(
      ['match', '--scenario', fx.scenarioPath, '--seconds', '2', '--pack-viewer', out2, '--no-hydrate-field'],
      { python: PYTHON, env: env2 },
    );
    assert.equal(res2.status, 0, res2.stderr);
    const manifest2 = JSON.parse(readFileSync(path.join(out2, 'manifest.json'), 'utf8'));
    assert.equal(manifest2.fieldCadSha256, fx.sha256);
    assert.deepEqual(findFilesByExt(out2, '.glb'), []);
    assert.ok(!existsSync(path.join(cache2, fx.sha256, 'viewer-field.glb')), '--no-hydrate-field must skip cache hydration');

    // 3. FRC_SKIP_FIELD_HYDRATE=1 skips hydration while still stamping fieldCadSha256
    const out3 = path.join(tmp, 'replays-skip-env');
    const cache3 = path.join(tmp, 'cache-3');
    const env3 = {
      ...process.env,
      PYTHONPATH: mergedPythonPath(),
      FRC_FIELD_CACHE: cache3,
      FRC_SKIP_FIELD_HYDRATE: '1',
    };
    const res3 = runConceptRehearsal(
      ['match', '--scenario', fx.scenarioPath, '--seconds', '2', '--pack-viewer', out3],
      { python: PYTHON, env: env3 },
    );
    assert.equal(res3.status, 0, res3.stderr);
    const manifest3 = JSON.parse(readFileSync(path.join(out3, 'manifest.json'), 'utf8'));
    assert.equal(manifest3.fieldCadSha256, fx.sha256);
    assert.ok(!existsSync(path.join(cache3, fx.sha256, 'viewer-field.glb')), 'FRC_SKIP_FIELD_HYDRATE=1 must skip cache hydration');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('match --pack-viewer degrades gracefully on offline CAD URL and omits fieldCadSha256 without cad.json', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !RUNTIME_OK && 'WP1 kernel runtime with ensure_cached_viewer_glb and OCP not available',
}, () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hydrated-field-offline-'));
  try {
    // 1. Offline / unreachable URL: emits single-line warning to stderr, exits 0, stamps fieldCadSha256
    const offlineDir = path.join(tmp, 'offline-fx');
    mkdirSync(offlineDir, { recursive: true });
    const fxOff = buildSyntheticFixture(offlineDir, {
      cadUrl: 'http://127.0.0.1:1/unreachable-field.step',
      includeCadJson: true,
    });
    const outOff = path.join(tmp, 'replays-offline');
    const cacheOff = path.join(tmp, 'cache-offline');
    const envOff = { ...process.env, PYTHONPATH: mergedPythonPath(), FRC_FIELD_CACHE: cacheOff };
    delete envOff.FRC_SKIP_FIELD_HYDRATE;
    const resOff = runConceptRehearsal(
      ['match', '--scenario', fxOff.scenarioPath, '--seconds', '2', '--pack-viewer', outOff],
      { python: PYTHON, env: envOff },
    );
    assert.equal(resOff.status, 0, `offline hydration must never fail match packing: ${resOff.stderr}`);
    const warnLines = resOff.stderr.trim().split(/\r?\n/).filter(Boolean);
    assert.ok(warnLines.length >= 1, 'expected a warning line on stderr when hydration fails');
    assert.match(resOff.stderr, /warning:.*hydrat/i);
    const manifestOff = JSON.parse(readFileSync(path.join(outOff, 'manifest.json'), 'utf8'));
    assert.equal(manifestOff.fieldCadSha256, fxOff.sha256);
    assert.deepEqual(findFilesByExt(outOff, '.glb'), []);

    // 2. Synthetic arena without cad.json: omits fieldCadSha256 from manifest.json
    const noCadDir = path.join(tmp, 'nocad-fx');
    mkdirSync(noCadDir, { recursive: true });
    const fxNoCad = buildSyntheticFixture(noCadDir, { includeCadJson: false });
    const outNoCad = path.join(tmp, 'replays-nocad');
    const resNoCad = runConceptRehearsal(
      ['match', '--scenario', fxNoCad.scenarioPath, '--seconds', '2', '--pack-viewer', outNoCad],
      { python: PYTHON, env: { ...process.env, PYTHONPATH: mergedPythonPath() } },
    );
    assert.equal(resNoCad.status, 0, resNoCad.stderr);
    const manifestNoCad = JSON.parse(readFileSync(path.join(outNoCad, 'manifest.json'), 'utf8'));
    assert.ok(!Object.hasOwn(manifestNoCad, 'fieldCadSha256'), 'synthetic arena without cad.json must omit fieldCadSha256');
    assert.deepEqual(findFilesByExt(outNoCad, '.glb'), []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('refresh-viewer updates viewer assets and stamps fieldCadSha256 without touching traces, and rejects missing manifest', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !RUNTIME_OK && 'WP1 kernel runtime with ensure_cached_viewer_glb and OCP not available',
}, () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hydrated-field-refresh-'));
  try {
    const fxDir = path.join(tmp, 'fx');
    mkdirSync(fxDir, { recursive: true });
    const fx = buildSyntheticFixture(fxDir, { includeCadJson: true });
    const replaysDir = path.join(tmp, 'replays');
    const env = { ...process.env, PYTHONPATH: mergedPythonPath(), FRC_FIELD_CACHE: path.join(tmp, 'cache') };
    delete env.FRC_SKIP_FIELD_HYDRATE;

    // Pack an initial replay with --no-hydrate-field, then tamper viewer files and strip fieldCadSha256.
    const packRes = runConceptRehearsal(
      ['match', '--scenario', fx.scenarioPath, '--seconds', '2', '--pack-viewer', replaysDir, '--no-hydrate-field'],
      { python: PYTHON, env },
    );
    assert.equal(packRes.status, 0, packRes.stderr);

    const manifestPath = path.join(replaysDir, 'manifest.json');
    const beforeManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    delete beforeManifest.fieldCadSha256;
    beforeManifest.customNote = 'preserve-me';
    writeFileSync(manifestPath, JSON.stringify(beforeManifest, null, 2) + '\n');

    writeFileSync(path.join(replaysDir, 'index.html'), '<!-- stale-html -->\n');
    writeFileSync(path.join(replaysDir, 'replay.js'), '// stale-js\n');

    const traceFiles = readdirSync(replaysDir).filter(f => f.endsWith('.trace.json.gz') || f.endsWith('.trace.json') || f.endsWith('.native.json'));
    assert.ok(traceFiles.length >= 2, 'expected trace and native JSON files');
    const beforeTraces = new Map(traceFiles.map(f => [f, readFileSync(path.join(replaysDir, f))]));
    const beforeMtimes = new Map(traceFiles.map(f => [f, statSync(path.join(replaysDir, f)).mtimeMs]));

    const refRes = runConceptRehearsal(
      ['refresh-viewer', '--dir', replaysDir, '--season', fx.packDir, '--no-hydrate-field'],
      { python: PYTHON, env },
    );
    assert.equal(refRes.status, 0, refRes.stderr);
    const summary = JSON.parse(refRes.stdout);
    assert.equal(summary.ok, true);
    assert.equal(summary.fieldCadSha256, fx.sha256);
    assert.equal(summary.hydrated, false);

    // Assets refreshed from templates/concept-replay/
    const tplHtml = readFileSync(path.join(ROOT, 'templates', 'concept-replay', 'index.html'), 'utf8');
    const tplJs = readFileSync(path.join(ROOT, 'templates', 'concept-replay', 'replay.js'), 'utf8');
    assert.equal(readFileSync(path.join(replaysDir, 'index.html'), 'utf8'), tplHtml);
    assert.equal(readFileSync(path.join(replaysDir, 'replay.js'), 'utf8'), tplJs);

    // Manifest stamped & existing fields preserved
    const afterManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(afterManifest.fieldCadSha256, fx.sha256);
    assert.equal(afterManifest.customNote, 'preserve-me');
    assert.deepEqual(afterManifest.runs, beforeManifest.runs);

    // Existing trace JSON files completely untouched
    for (const f of traceFiles) {
      assert.deepEqual(readFileSync(path.join(replaysDir, f)), beforeTraces.get(f));
      assert.equal(statSync(path.join(replaysDir, f)).mtimeMs, beforeMtimes.get(f));
    }

    // Failing control 1: missing manifest.json must fail non-zero
    const emptyDir = path.join(tmp, 'empty-dir');
    mkdirSync(emptyDir, { recursive: true });
    const badRes = runConceptRehearsal(
      ['refresh-viewer', '--dir', emptyDir, '--season', fx.packDir, '--no-hydrate-field'],
      { python: PYTHON, env },
    );
    assert.notEqual(badRes.status, 0, 'refresh-viewer must fail when manifest.json is missing');

    // Failing control 2: unknown --season must fail non-zero with clear stderr error
    const badSeasonRes = runConceptRehearsal(
      ['refresh-viewer', '--dir', replaysDir, '--season', 'nonexistent-season-pack', '--no-hydrate-field'],
      { python: PYTHON, env },
    );
    assert.notEqual(badSeasonRes.status, 0, 'refresh-viewer must fail non-zero on unknown --season');
    assert.match(badSeasonRes.stderr, /nonexistent-season-pack/i);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('concept-tournament.mjs exposes --no-hydrate-field and field-hydrate.mjs forwards viewer-cache and --combined-only', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !RUNTIME_OK && 'WP1 kernel runtime with ensure_cached_viewer_glb and OCP not available',
}, async () => {
  // 1. concept-tournament.mjs accepts and documents --no-hydrate-field
  const logs = [];
  const errs = [];
  const helpCode = await runTournamentMain(['--help'], { log: s => logs.push(s), error: s => errs.push(s) });
  assert.equal(helpCode, 0);
  assert.match(logs.join('\n'), /--no-hydrate-field/);

  // 2. field-hydrate.mjs documents viewer-cache and forwards both viewer-cache and hydrate --combined-only
  assert.match(FIELD_HYDRATE_USAGE, /viewer-cache/);
  assert.match(FIELD_HYDRATE_USAGE, /--combined-only/);

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hydrated-field-cli-'));
  try {
    const fxDir = path.join(tmp, 'fx');
    mkdirSync(fxDir, { recursive: true });
    const fx = buildSyntheticFixture(fxDir, { includeCadJson: true });
    const cacheDir = path.join(tmp, 'cache');
    const env = { ...process.env, PYTHONPATH: mergedPythonPath() };

    // viewer-cache miss -> creates viewer-field.glb
    const vc1 = runFieldHydrate(
      [
        'viewer-cache',
        '--map', fx.cadJsonPath,
        '--cache-dir', cacheDir,
        '--cad-file', fx.stepPath,
        '--linear-mm', '12',
        '--angular-rad', '0.65',
        '--min-solid-mm', '15',
        '--force',
        '--json',
      ],
      { python: PYTHON, env },
    );
    assert.equal(vc1.status, 0, vc1.stderr);
    const vc1Json = JSON.parse(vc1.stdout);
    assert.equal(vc1Json.cadSha256, fx.sha256);
    assert.equal(vc1Json.glbCacheHit, false);
    assert.ok(existsSync(vc1Json.glbPath));

    // viewer-cache hit -> glbCacheHit: true (itemCount optional)
    const vc2 = runFieldHydrate(
      ['viewer-cache', '--map', fx.cadJsonPath, '--cache-dir', cacheDir, '--json'],
      { python: PYTHON, env },
    );
    assert.equal(vc2.status, 0, vc2.stderr);
    const vc2Json = JSON.parse(vc2.stdout);
    assert.equal(vc2Json.cadSha256, fx.sha256);
    assert.equal(vc2Json.glbCacheHit, true);

    // Backwards-compatible default hydrate with --combined-only
    const hydrateOut = path.join(tmp, 'hydrate-out');
    const hyd = runFieldHydrate(
      ['--map', fx.cadJsonPath, '--out', hydrateOut, '--cache-dir', cacheDir, '--cad-file', fx.stepPath, '--combined-only', '--json'],
      { python: PYTHON, env },
    );
    assert.equal(hyd.status, 0, hyd.stderr);
    const hydJson = JSON.parse(hyd.stdout);
    assert.equal(hydJson.combined.glb, 'field-meshes.glb');
    assert.ok(existsSync(path.join(hydrateOut, 'field-meshes.glb')));
    assert.ok(!existsSync(path.join(hydrateOut, 'meshes')), '--combined-only must not create per-item meshes directory');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
