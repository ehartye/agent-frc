/**
 * @lane merge
 * @subject scripts/concept-promote.mjs
 * @subject scripts/concept-waive.mjs
 * @subject scripts/concept-retest.mjs
 * @subject scripts/kernel_layout/premises.py
 * @subject scripts/kernel_layout/verdict.py
 * @subject scripts/package_view.py
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { conceptSelection } from '../scripts/concept-select.mjs';
import { promoteConcept } from '../scripts/concept-promote.mjs';
import { deriveMeasuredConcept } from '../scripts/concept-retest.mjs';
import { waivePremise } from '../scripts/concept-waive.mjs';
import { validateConceptBot } from '../scripts/concept-bot.mjs';

const PLUGIN = fileURLToPath(new URL('..', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function findLatestVerdict(recordsDir) {
  const index = JSON.parse(readFileSync(path.join(recordsDir, 'layout-issue.json'), 'utf8'));
  return JSON.parse(readFileSync(path.join(recordsDir, index.latest, 'layout-verdict.json'), 'utf8'));
}

test('full Conceptual North Star loop: select -> promote -> layout-checked -> breach (reopen) -> retest -> waive -> layout-checked + review-scene',
  { skip: process.env.FRC_TEST_PROFILE === 'portable' && 'Run the CAD kernel checks at the qualified station' }, t => {
    const py = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
    const root = mkdtempSync(path.join(tmpdir(), 'concept-north-star-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));

    // 1. Seed invented native kickoff game (60 kg inspection limit) and requirements.json.
    const seedPy = `
import json
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
import sys
from game_model import Band, Belonging, Blank, Choice, Count, Dimension, Exactness, Firmness, Length, Mass, Measure, Piece, Season, Shape, Supply
from game_model.example_season import BATTERY, BOOK, BUMPERS, FIELD, MASS, ROBOT, X110
from game_model.snapshots import write_snapshot

project = Path(sys.argv[1])
first = "The robot at inspection must weigh at most 55 kg without its battery or bumpers."
second = "The robot at inspection must weigh at most 65 kg with its battery and bumpers."
book = replace(BOOK, id="doc.northstar-brief", label="Invented brief", location=Blank.NOT_APPLICABLE,
               sha256=sha256((first + "\\n" + second).encode()).hexdigest())
s1 = replace(X110, id="src.ns-1", key="N101", label="rule N101", document=book, quote=first)
s2 = replace(X110, id="src.ns-2", key="N102", label="rule N102", document=book, quote=second)
robot = replace(ROBOT, sources=(s1, s2))
battery, bumpers = (replace(p, part_of=(robot,), sources=(s1,)) for p in (BATTERY, BUMPERS))
light = replace(MASS, label="inspection", sources=(s1,), subject=robot, most=Mass(55), excludes=(bumpers, battery))
full = replace(MASS, id="limit.mass-equipped", label="with bumpers and battery", sources=(s2,), subject=robot, most=Mass(65), excludes=())
tile = Piece(id="piece.tile", label="tile", term="tile", sources=(s1,), shape=Shape.BALL, firmness=Firmness.RIGID, belongs=Belonging.EACH_ALLIANCE)
tile_side = Dimension(id="dim.tile-side", label="tile", sources=(s1,), of=tile, measure=Measure.DIAMETER,
                      value=Band(nominal=Length(150, "mm"), least=Length(148, "mm"), most=Length(152, "mm"), exactness=Exactness.NOMINAL), reference=Blank.NOT_APPLICABLE)
tile_mass = Dimension(id="dim.tile-mass", label="tile", sources=(s1,), of=tile, measure=Measure.MASS,
                      value=Band(nominal=Mass(150, "g"), least=Mass(140, "g"), most=Mass(160, "g"), exactness=Exactness.NOMINAL), reference=Blank.NOT_APPLICABLE)
tile_supply = Supply(id="supply.tiles", label="tiles", sources=(s1,), piece=tile, at=FIELD,
                     whose=Belonging.EACH_ALLIANCE, least=Count(12), most=Count(12), chosen=Choice.FIXED, share_of=())
folder = project / "kickoff"
write_snapshot(Season([light, full, tile, tile_side, tile_mass, tile_supply]), folder / "game-snapshot.json")
(folder / "game-selection.json").write_text(json.dumps({"snapshot": "game-snapshot.json", "events": []}, indent=2) + "\\n", encoding="utf-8")
req_dir = project / "cad" / "preliminary-design"
req_dir.mkdir(parents=True, exist_ok=True)
(req_dir / "requirements.json").write_text(json.dumps({
    "schema": "agent-frc/design-criteria@1",
    "basis": "Invented north-star integration criteria",
    "minBusV": 9,
    "game": {"file": "kickoff/game-selection.json"},
    "massAccounting": {
        "BATTERY": {"groups": ["battery"], "basis": "Battery group holds the pack."},
        "BUMPERS": {"groups": ["bumper"], "basis": "Bumper group holds the bumpers."},
    },
}, indent=2) + "\\n", encoding="utf-8")
`;
    execFileSync(py, ['-B', '-c', seedPy, root], { stdio: 'pipe' });

    // 2. Write concept@1 and run conceptSelection to emit immutable SI North Star premises.
    const conceptDoc = JSON.parse(readFileSync(new URL('../examples/concept-bots/turret-shooter.json', import.meta.url), 'utf8'));
    conceptDoc.mass = { min: 90, max: 110, unit: 'lb', label: 'assumed', basis: 'Invented mass budget.' };
    mkdirSync(path.join(root, 'concepts'), { recursive: true });
    const conceptBytes = Buffer.from(JSON.stringify(conceptDoc, null, 2) + '\n', 'utf8');
    writeFileSync(path.join(root, 'concepts/turret.json'), conceptBytes);

    const clear = { basis: { reading: null }, reply: { readings: [{ reading: null, findings: [] }] }, coverage: [{ reading: null, findings: [] }] };
    const results = {
      schema: 'agent-frc/concept-results@1',
      status: 'complete',
      native: { rules: {}, role: {}, evidence: {} },
      officialLimits: { turret: clear },
      side: 'blue',
      contexts: [{ id: 'open', basis: 'Open lane.' }],
      leader: 'turret',
      leaderDecidedBy: 'meanMargin',
      ranking: [{
        rank: 1, id: 'turret', concept: 'turret-shooter', meanMargin: 5, worstMargin: 3, maximumRegret: 0,
        pareto: true, massLb: { min: 90, max: 110, minKg: 40.823, maxKg: 49.895, authoredUnit: 'lb', authoredMin: 90, authoredMax: 110, label: 'assumed', basis: 'Invented mass budget.' },
      }],
      fragility: { fragile: false, flips: [] },
      competitiveRanges: [{
        role: 'turret', pointer: '/inputs/0/secondsPerPiece/value', label: 'assumed', base: 0.5,
        runnerUp: 'placer', runnerUpMeanMargin: 4, competitiveAtBase: true, range: [0.25, 0.625],
        breakEven: { low: null, high: 0.75 },
      }],
      scope: 'Invented.',
    };
    const { selection, premises } = conceptSelection({
      results,
      resultsRef: { file: 'runs/results.json', sha256: 'a'.repeat(64) },
      conceptRef: { id: conceptDoc.id, file: 'concepts/turret.json', sha256: sha(conceptBytes) },
      document: conceptDoc,
      study: { id: 'ns-study' },
      studyFile: 'study.json',
      candidate: 'turret',
      basis: 'Leads on mean margin with ample headroom.',
      selectionFile: 'sel/concept-selection.json',
    });
    mkdirSync(path.join(root, 'sel/premises'), { recursive: true });
    writeFileSync(path.join(root, 'sel/concept-selection.json'), JSON.stringify(selection, null, 2) + '\n');
    const premiseHashes = new Map();
    for (const p of premises) {
      const pFile = path.join(root, 'sel/premises', `${p.id}.json`);
      const bytes = Buffer.from(JSON.stringify(p, null, 2) + '\n', 'utf8');
      writeFileSync(pFile, bytes);
      premiseHashes.set(pFile, sha(bytes));
    }

    // 3. Promote to Preliminary Design release 1.0, build, and run preliminary-check --require-checked!
    const promoted = promoteConcept({
      projectRoot: root,
      selectionFile: 'sel/concept-selection.json',
      release: '1.0',
      pythonExe: py,
    });
    execFileSync(py, ['-B', '-m', 'frc_design_kernel', 'build', promoted.designFile, '--out', 'cad/preliminary-design/releases/1.0/generated'], { cwd: root, stdio: 'pipe' });
    const checkOut = execFileSync(process.execPath, [path.join(PLUGIN, 'scripts/design.mjs'), 'preliminary-check', '.', promoted.judgementFile, '--require-checked'], {
      cwd: root, env: { ...process.env, PYTHON: py }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const recordsDir = path.join(root, 'cad/preliminary-design/releases/1.0/records');
    const v1 = findLatestVerdict(recordsDir);
    assert.equal(v1.status, 'layout-checked', `expected layout-checked, got ${v1.status}: ${JSON.stringify(v1.unmet)}`);
    assert.ok(v1.envelope && v1.envelope.stowedHeightMm > 600);
    assert.ok(v1.cargo && v1.cargo.status === 'pass', 'cargo check should pass for promoted blockout');
    assert.ok(v1.premises.every(p => p.status === 'within'), 'all promoted North Star premises should start within');

    // 4. Scenario 1 Breach: grow output_carriage Z by +250 mm -> exceeds stowedHeight & maxHeight -> status becomes reopen!
    const designPath = path.join(root, promoted.designFile);
    const grown = JSON.parse(readFileSync(designPath, 'utf8'));
    for (const s of grown.solids) {
      if (s.name === 'output_carriage') s.shape.toMm[2] += 250;
    }
    writeFileSync(designPath, JSON.stringify(grown, null, 2) + '\n');
    execFileSync(py, ['-B', '-m', 'frc_design_kernel', 'build', promoted.designFile, '--out', 'cad/preliminary-design/releases/1.0/generated'], { cwd: root, stdio: 'pipe' });
    execFileSync(process.execPath, [path.join(PLUGIN, 'scripts/design.mjs'), 'preliminary-check', '.', promoted.judgementFile], {
      cwd: root, env: { ...process.env, PYTHON: py }, stdio: 'pipe',
    });
    const v2 = findLatestVerdict(recordsDir);
    assert.equal(v2.status, 'reopen');
    const breached = v2.premises.filter(p => p.status === 'reopen');
    assert.ok(breached.length >= 2, 'expected stowedHeight and maxHeight to reopen');

    // 5. Scenario 1 Path A: derive measured concept@1 and verify it validates in JS and Python kernel!
    const measured = deriveMeasuredConcept(conceptDoc, v2, 'turret-shooter-1.0');
    assert.equal(validateConceptBot(measured), measured);
    const measuredPath = path.join(root, 'concepts/turret-prelim-measured.json');
    writeFileSync(measuredPath, JSON.stringify(measured, null, 2) + '\n');
    execFileSync(py, ['-B', '-c', 'import sys, frc_design_kernel as k; c = k.load_concept(sys.argv[1]); assert c.id == "turret-shooter-prelim-measured"', measuredPath], { stdio: 'pipe' });

    // 6. Scenario 1 Path B: waive the breached premises -> status returns to layout-checked & premises/*.json stay immutable!
    for (const row of breached) {
      waivePremise({
        projectRoot: root,
        judgementFile: promoted.judgementFile,
        premiseId: row.id,
        basis: 'Student team accepts taller hood for steeper launch arc.',
        decidedBy: 'Mechanical Lead',
      });
    }
    for (const [pFile, oldSha] of premiseHashes) {
      assert.equal(sha(readFileSync(pFile)), oldSha, 'premises/*.json must stay immutable after waive');
    }
    execFileSync(process.execPath, [path.join(PLUGIN, 'scripts/design.mjs'), 'preliminary-check', '.', promoted.judgementFile, '--require-checked'], {
      cwd: root, env: { ...process.env, PYTHON: py }, stdio: 'pipe',
    });
    const v3 = findLatestVerdict(recordsDir);
    assert.equal(v3.status, 'layout-checked');
    assert.equal(v3.premises.filter(p => p.status === 'waived').length, breached.length);

    // 7. Scenario 2 Review UI: preliminary-page builds review-scene.json.gz with northStar scorecard & envelopeBoxMm!
    execFileSync(process.execPath, [path.join(PLUGIN, 'scripts/design.mjs'), 'preliminary-page', '.', promoted.judgementFile, '--quiet'], {
      cwd: root, env: { ...process.env, PYTHON: py }, stdio: 'pipe',
    });
    const sceneGz = path.join(root, 'cad/preliminary-design/releases/1.0/review-scene.json.gz');
    assert.ok(existsSync(sceneGz));
    assert.ok(existsSync(path.join(root, 'cad/preliminary-design/releases/1.0/review.html')));
    const scene = JSON.parse(gunzipSync(readFileSync(sceneGz)).toString('utf8'));
    assert.ok(scene.northStar, 'scene.northStar should be populated');
    assert.equal(scene.northStar.waivedCount, breached.length);
    assert.equal(scene.northStar.reopenCount, 0);
    assert.ok(scene.northStar.envelopeBoxMm.stowedHeightMm > 600);
    assert.ok(scene.northStar.envelopeBoxMm.maxHeightMm > 700);
  });
