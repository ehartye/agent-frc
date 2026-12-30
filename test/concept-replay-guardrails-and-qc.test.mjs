/**
 * @lane merge
 * @subject templates/concept-replay/replay.js
 * @subject scripts/concept_rehearsal.py
 * @subject scripts/concept_rehearsal_field.py
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPLAY_JS = readFileSync(path.join(ROOT, 'templates', 'concept-replay', 'replay.js'), 'utf8');
const REHEARSAL_PY = readFileSync(path.join(ROOT, 'scripts', 'concept_rehearsal.py'), 'utf8');
const REHEARSAL_FIELD_PY = readFileSync(path.join(ROOT, 'scripts', 'concept_rehearsal_field.py'), 'utf8');

test('replay.js canonicalizes not_applicable alliance tokens to none so neutral 3D CAD barriers are not overwritten', () => {
  assert.match(REPLAY_JS, /function canonicalAllianceToken/);
  assert.match(REPLAY_JS, /tok === 'not_applicable'/);
  assert.match(REPLAY_JS, /coveredThingSides/);
  assert.match(REHEARSAL_FIELD_PY, /al = al_name if al_name in \("BLUE", "RED"\) else "NONE"/);
});

test('replay.js caps stowed robot sub-meshes within stowedH and sizes compliant Rules wireframe to live height', () => {
  assert.match(REPLAY_JS, /const localTopCap = Math\.max\(0\.23, stowedH - 0\.055\)/);
  assert.match(REPLAY_JS, /const curLift = Math\.max\(0, Number\(st\.liftExtM/);
  assert.match(REPLAY_JS, /const boxH = hasViol \? capH : Math\.min\(capH, actualLocalH\)/);
});

test('replay.js builds per-kind piece meshes from pieceShapes and supports pieceQuats 3D rotation', () => {
  assert.match(REPLAY_JS, /pieceMeshesByKind/);
  assert.match(REPLAY_JS, /trace\.pieceShapes/);
  assert.match(REPLAY_JS, /trace\.stockKinds/);
  assert.match(REPLAY_JS, /frame\.pieceQuats/);
});

test('concept_rehearsal.py exposes qc subcommand and --strict-qc flag on match', () => {
  assert.match(REHEARSAL_PY, /sub\.add_parser\("qc"/);
  assert.match(REHEARSAL_PY, /--strict-qc/);
  assert.match(REHEARSAL_PY, /matchQc/);
});
