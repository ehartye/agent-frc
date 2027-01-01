/** @lane merge
 * @subject templates/concept-replay/replay.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { buildConceptShowcase } from '../scripts/concept-showcase.mjs';
import { unlinkedAdvice } from '../scripts/published-content.mjs';
import { resolveKernelCliPython } from '../scripts/game-runtime.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const REPLAY_JS_PATH = path.join(ROOT, 'templates', 'concept-replay', 'replay.js');

/**
 * Synthesize a minimal, spec-compliant glTF 2.0 binary (.glb) ArrayBuffer.
 * Each meshSpec: { name, positions: number[], indices: number[], indexType?: 5123 | 5125, min?: number[], max?: number[] }
 */
function buildSyntheticGlb(meshSpecs) {
  const bufferViews = [];
  const accessors = [];
  const materials = [];
  const meshes = [];
  const nodes = [];
  const chunks = [];
  let binOffset = 0;

  const pad4 = n => (4 - (n % 4)) % 4;

  for (const spec of meshSpecs) {
    // Position buffer view + accessor (VEC3, FLOAT = 5126)
    const posArr = new Float32Array(spec.positions);
    const posBytes = new Uint8Array(posArr.buffer, posArr.byteOffset, posArr.byteLength);
    const posPad = pad4(posBytes.byteLength);
    const posViewIdx = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: binOffset,
      byteLength: posBytes.byteLength,
      target: 34962,
    });
    chunks.push(posBytes);
    if (posPad) chunks.push(new Uint8Array(posPad));
    binOffset += posBytes.byteLength + posPad;

    let min = spec.min;
    let max = spec.max;
    if (!min || !max) {
      min = [Infinity, Infinity, Infinity];
      max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < posArr.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          if (posArr[i + k] < min[k]) min[k] = posArr[i + k];
          if (posArr[i + k] > max[k]) max[k] = posArr[i + k];
        }
      }
    }
    const posAccIdx = accessors.length;
    accessors.push({
      bufferView: posViewIdx,
      componentType: 5126,
      count: posArr.length / 3,
      type: 'VEC3',
      min,
      max,
    });

    // Index buffer view + accessor (SCALAR, UNSIGNED_SHORT = 5123 or UNSIGNED_INT = 5125)
    const idxType = spec.indexType || 5125;
    const idxArr = idxType === 5123 ? new Uint16Array(spec.indices) : new Uint32Array(spec.indices);
    const idxBytes = new Uint8Array(idxArr.buffer, idxArr.byteOffset, idxArr.byteLength);
    const idxPad = pad4(idxBytes.byteLength);
    const idxViewIdx = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: binOffset,
      byteLength: idxBytes.byteLength,
      target: 34963,
    });
    chunks.push(idxBytes);
    if (idxPad) chunks.push(new Uint8Array(idxPad));
    binOffset += idxBytes.byteLength + idxPad;

    const idxAccIdx = accessors.length;
    accessors.push({
      bufferView: idxViewIdx,
      componentType: idxType,
      count: idxArr.length,
      type: 'SCALAR',
    });

    const meshIdx = meshes.length;
    const prim = { attributes: { POSITION: posAccIdx }, indices: idxAccIdx, mode: 4 };
    if (Array.isArray(spec.color)) {
      prim.material = materials.length;
      materials.push({
        pbrMetallicRoughness: {
          baseColorFactor: spec.color.length === 4 ? spec.color : [...spec.color, 1.0],
        },
      });
    }
    meshes.push({
      name: spec.name,
      primitives: [prim],
    });
    nodes.push({ name: spec.name, mesh: meshIdx });
  }

  const gltf = {
    asset: { version: '2.0', extras: { redistributable: false } },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    ...(materials.length ? { materials } : {}),
    accessors,
    bufferViews,
    buffers: [{ byteLength: binOffset }],
  };

  const jsonRaw = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPad = pad4(jsonRaw.byteLength);
  const jsonChunkLen = jsonRaw.byteLength + jsonPad;
  const binChunkLen = binOffset;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binChunkLen;

  const out = new ArrayBuffer(totalLen);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);

  // Header
  view.setUint32(0, 0x46546C67, true); // 'glTF'
  view.setUint32(4, 2, true);          // version 2
  view.setUint32(8, totalLen, true);

  // JSON chunk
  view.setUint32(12, jsonChunkLen, true);
  view.setUint32(16, 0x4E4F534A, true); // 'JSON'
  bytes.set(jsonRaw, 20);
  for (let i = 0; i < jsonPad; i++) bytes[20 + jsonRaw.byteLength + i] = 0x20;

  // BIN chunk
  const binHeaderOff = 20 + jsonChunkLen;
  view.setUint32(binHeaderOff, binChunkLen, true);
  view.setUint32(binHeaderOff + 4, 0x004E4942, true); // 'BIN\0'
  let cursor = binHeaderOff + 8;
  for (const c of chunks) {
    bytes.set(c, cursor);
    cursor += c.byteLength;
  }

  return out;
}

test('WP4 parseFieldGlb merges indexed tint groups, keeps carpet/flat markings with glTF material colors, skips generic flat decals, and preserves non-GLB items', async () => {
  await import('../templates/concept-replay/replay.js');
  const { parseFieldGlb } = globalThis.__conceptReplayHelpers || {};
  assert.equal(typeof parseFieldGlb, 'function', 'parseFieldGlb must be exposed on globalThis.__conceptReplayHelpers');

  const glb = buildSyntheticGlb([
    {
      name: 'thing.goal-structure_blue_1',
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 1.5],
      indices: [0, 1, 2],
      indexType: 5123, // Uint16 -> promoted to Uint32
    },
    {
      name: 'thing.goal-structure_blue_1_trim',
      positions: [1, 0, 0, 2, 0, 0, 1, 1, 1.8],
      indices: [0, 1, 2],
      indexType: 5125, // Uint32 -> offset by baseVertex=3
    },
    {
      name: 'thing.crossing_red_1',
      positions: [-2, 0, 0, -1, 0, 0, -1.5, 1, 0.25],
      indices: [0, 1, 2],
      indexType: 5123,
    },
    {
      name: 'thing.arena.carpet_none_1',
      positions: [-8, -4, 0, 8, -4, 0, 8, 4, 0],
      indices: [0, 1, 2],
      indexType: 5123,
      color: [0.502, 0.502, 0.502, 1.0],
    },
    {
      name: 'thing.carpet-mat_none_1',
      positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0.1],
      indices: [0, 1, 2],
      indexType: 5123,
    },
    {
      name: 'thing.arena.floor_none_1',
      positions: [-1, -1, 0, 1, -1, 0, 1, 1, 0.1],
      indices: [0, 1, 2],
      indexType: 5123,
    },
    {
      name: 'thing.starting-line_blue_1',
      positions: [-3, -4, 0.002, -3, 4, 0.002, -2.9, 4, 0.002],
      indices: [0, 1, 2],
      indexType: 5123,
      color: [1.0, 1.0, 1.0, 1.0],
    },
    {
      name: 'thing.flat-decal_none_1',
      positions: [0, 0, 0.001, 1, 0, 0.001, 0, 1, 0.015],
      indices: [0, 1, 2],
      indexType: 5123,
    },
  ]);

  const viewerMeshes = [
    { body: 'world', name: 'thing.goal-structure blue 1', thing: 'thing.goal-structure', alliance: 'BLUE', targetAlliance: 'BLUE' },
    { body: 'world', name: 'thing.crossing red 1', thing: 'thing.crossing', alliance: 'RED', traversable: true },
    { body: 'world', name: 'thing.authored-fixture none 1', thing: 'thing.authored-fixture', alliance: 'NONE' },
  ];

  const result = parseFieldGlb(glb, viewerMeshes);
  assert.ok(result && typeof result === 'object', 'parseFieldGlb must return an object');
  assert.ok(result.coveredKeys instanceof Set, 'coveredKeys must be a Set');
  assert.equal(result.hasCarpet, true, 'carpet nodes must set hasCarpet=true');
  assert.equal(result.hasFlatMarkings, true, 'starting-line nodes must set hasFlatMarkings=true');

  // targetAlliance: 'BLUE' -> targetBlue, merged from both Uint16 and Uint32 primitives with baseVertex offset
  const tb = result.groups.targetBlue;
  assert.ok(tb, 'scoring structure must inherit targetBlue tint group');
  assert.ok(tb.positions instanceof Float32Array, 'positions must be Float32Array');
  assert.ok(tb.indices instanceof Uint32Array, 'indices must be Uint32Array');
  assert.equal(tb.positions.length, 6 * 3, 'two 3-vertex primitives should merge to 6 indexed vertices');
  assert.equal(tb.count, 6, 'merged index count should be 6');
  assert.deepEqual(Array.from(tb.indices), [0, 1, 2, 3, 4, 5], 'second primitive indices must be offset by baseVertex=3');

  // traversable: true, alliance: 'RED' -> rampRed
  const rr = result.groups.rampRed;
  assert.ok(rr, 'traversable red crossing must inherit rampRed tint group');
  assert.ok(rr.positions instanceof Float32Array);
  assert.ok(rr.indices instanceof Uint32Array);
  assert.equal(rr.positions.length, 3 * 3);
  assert.equal(rr.count, 3);
  assert.deepEqual(Array.from(rr.indices), [0, 1, 2]);

  // Carpet and starting-line primitives with glTF baseColorFactor preserve their actual CAD material colors
  const carpetGroups = Object.values(result.groups).filter(g => g.isCarpet);
  assert.ok(carpetGroups.length >= 1, 'carpet nodes must produce carpet geometry group(s)');
  const styledCarpet = carpetGroups.find(g => g.hasMaterialColor && Array.isArray(g.tint) && Math.abs(g.tint[0] - 0.502) < 0.005);
  assert.ok(styledCarpet, 'carpet with glTF baseColorFactor must preserve its actual STEP color');

  const whiteTape = Object.values(result.groups).find(
    g => !g.isCarpet && g.hasMaterialColor && Array.isArray(g.tint) && g.tint[0] > 0.99 && g.tint[1] > 0.99 && g.tint[2] > 0.99,
  );
  assert.ok(whiteTape, 'starting-line tape with glTF baseColorFactor must preserve its actual white color');

  // Generic flat Z<=0.025 decal must still be skipped from geometry groups, yet tracked in coveredKeys
  assert.equal(result.groups.steel, undefined, 'flat-decal node must not produce a steel geometry group');
  assert.ok(result.coveredKeys.has('thing.goal-structure blue 1'));
  assert.ok(result.coveredKeys.has('thing.crossing red 1'));
  assert.ok(result.coveredKeys.has('thing.arena.carpet none 1'));
  assert.ok(result.coveredKeys.has('thing.carpet-mat none 1'));
  assert.ok(result.coveredKeys.has('thing.arena.floor none 1'));
  assert.ok(result.coveredKeys.has('thing.starting-line blue 1'));
  assert.ok(result.coveredKeys.has('thing.flat-decal none 1'));

  // Authored-only viewerMeshes item must remain outside coveredKeys for hybrid 2.5D fallback
  assert.equal(result.coveredKeys.has('thing.authored-fixture none 1'), false);

  // Per-component parts table coalesces _trim sub-nodes under the same itemKey with unioned bbox & draw spans
  assert.ok(Array.isArray(result.parts), 'parseFieldGlb must emit parts array for field component picking');
  assert.equal(result.parts.find(p => p.itemKey === 'thing.flat-decal none 1'), undefined, 'skipped flat-decal must not appear in parts');
  const carpetPart = result.parts.find(p => p.itemKey === 'thing.arena.carpet none 1');
  assert.ok(carpetPart && carpetPart.isCarpet === true, 'carpet part must be flagged isCarpet=true so floor zone picking stays unobstructed');
  const goalPart = result.parts.find(p => p.itemKey === 'thing.goal-structure blue 1');
  assert.ok(goalPart, 'coalesced goal-structure part must exist');
  assert.equal(goalPart.name, 'thing.goal-structure blue 1');
  assert.equal(goalPart.thing, 'thing.goal-structure');
  assert.equal(goalPart.targetAlliance, 'BLUE');
  assert.equal(goalPart.draws.length, 2, 'base + _trim nodes must coalesce into 2 draw ranges');
  assert.equal(goalPart.draws[0].idxOffsetBytes, 0);
  assert.equal(goalPart.draws[0].idxCount, 3);
  assert.equal(goalPart.draws[1].idxOffsetBytes, 12);
  assert.equal(goalPart.draws[1].idxCount, 3);
  assert.deepEqual(goalPart.bbox.map(v => Number(v.toFixed(3))), [0, 0, 0, 2, 1, 1.8]);
  assert.deepEqual(goalPart.glbNodes, ['thing.goal-structure_blue_1', 'thing.goal-structure_blue_1_trim']);

  const crossingPart = result.parts.find(p => p.itemKey === 'thing.crossing red 1');
  assert.ok(crossingPart, 'crossing part must exist');
  assert.equal(crossingPart.kind, 'ramp');
  assert.equal(crossingPart.draws.length, 1);
});

test('WP4 parseFieldGlb rejects corrupt magic bytes cleanly (failing control)', async () => {
  await import('../templates/concept-replay/replay.js');
  const { parseFieldGlb } = globalThis.__conceptReplayHelpers || {};
  assert.equal(typeof parseFieldGlb, 'function');

  const badBuf = new ArrayBuffer(32);
  const dv = new DataView(badBuf);
  dv.setUint32(0, 0xDEADBEEF, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, 32, true);
  assert.throws(() => parseFieldGlb(badBuf, []), /glTF|magic|header/i);

  const badVersion = new ArrayBuffer(32);
  const dv2 = new DataView(badVersion);
  dv2.setUint32(0, 0x46546C67, true);
  dv2.setUint32(4, 1, true);
  dv2.setUint32(8, 32, true);
  assert.throws(() => parseFieldGlb(badVersion, []), /version|glTF|header/i);
});

test('WP4 replay.js wires indexed WebGL2 dFdx/dFdy shader, fieldGlbCache, and /__field-cache/ silent fallback', () => {
  const src = readFileSync(REPLAY_JS_PATH, 'utf8');
  assert.match(src, /dFdx\s*\(/, 'replay.js must compute flat normals with WebGL2 dFdx');
  assert.match(src, /dFdy\s*\(/, 'replay.js must compute flat normals with WebGL2 dFdy');
  assert.match(src, /drawElements\s*\(\s*gl\.TRIANGLES/, 'replay.js must draw indexed .glb groups with gl.drawElements');
  assert.match(src, /\/__field-cache\//, 'replay.js must fetch hydrated field CAD from /__field-cache/');
  assert.match(src, /fieldCadSha256/, 'replay.js must read fieldCadSha256 from run or manifest');
  assert.match(src, /fieldGlbCache/, 'replay.js must cache uploaded GPU buffers across run switches');
  assert.match(src, /coveredKeys/, 'replay.js must preserve non-covered authored world items in 2.5D fallback');
  assert.match(src, /return\s*\{\s*gpuGroups,\s*groupByKey,\s*coveredKeys:\s*parsed\.coveredKeys,\s*coveredThingSides:\s*parsed\.coveredThingSides,\s*parts:\s*parsed\.parts\s*\|\|\s*\[\],\s*hasCarpet:\s*Boolean\(parsed\.hasCarpet\),\s*hasFlatMarkings:\s*Boolean\(parsed\.hasFlatMarkings\),?\s*\};/, 'uploadFieldGlb must return GPU groups + lightweight pick/carpet metadata without retaining CPU typed arrays');
  assert.doesNotMatch(src, /return\s*\{[^}]*groups:\s*parsed\.groups/, 'uploadFieldGlb must not retain CPU parsed.groups typed arrays after GPU upload');
});

test('interpolatePiece supports dt-scaled ballistic maxJumpM, preserves 1.5m default, and blocks off-field reserve interpolation', async () => {
  await import('../templates/concept-replay/replay.js');
  const { interpolatePiece } = globalThis.__conceptReplayHelpers || {};
  assert.equal(typeof interpolatePiece, 'function', 'interpolatePiece must be exposed on globalThis.__conceptReplayHelpers');

  // Fast ballistic shot (~2.6 m across a frame) interpolates smoothly when maxJumpM is dt-scaled
  assert.deepEqual(
    interpolatePiece([0, 0, 0.5], [2.4, 0, 1.5], 0.5, 4.5),
    [1.2, 0, 1.0],
    'dt-scaled maxJumpM must allow smooth interpolation for fast ballistic shots',
  );

  // Backwards-compatible default maxJumpM = 1.5 still cuts jumps > 1.5 m
  assert.deepEqual(
    interpolatePiece([0, 0, 0.5], [2.4, 0, 1.5], 0.5),
    [0, 0, 0.5],
    'default maxJumpM = 1.5 must still cut large jumps',
  );

  // Off-field reserve piece (z < -0.5) must not linearly interpolate up through the floor
  assert.deepEqual(
    interpolatePiece([0, 0, -5.0], [1.0, 0, 0.1], 0.5, 10.0),
    [0, 0, -5.0],
    'off-field reserve piece (c0 z < -0.5) must not interpolate through the floor',
  );
  assert.deepEqual(
    interpolatePiece([1.0, 0, 0.1], [0, 0, -5.0], 0.5, 10.0),
    [1.0, 0, 0.1],
    'piece returning to off-field reserve (c1 z < -0.5) must not interpolate through the floor',
  );
  assert.deepEqual(
    interpolatePiece([0, 0, -5.0], [1.0, 0, 0.1], 1.0, 10.0),
    [1.0, 0, 0.1],
    'at alpha >= 1, off-field reserve cut should resolve to c1',
  );
});

test('replay.js scales maxJumpM by frameDt in buildInterpolatedFrame and filters z < -0.5 reserves in drawWebGL and drawFallback2D', () => {
  const src = readFileSync(REPLAY_JS_PATH, 'utf8');

  const interpMatch = src.match(/function\s+buildInterpolatedFrame\s*\([^)]*\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(interpMatch, 'buildInterpolatedFrame must exist in replay.js');
  assert.match(interpMatch[0], /frameDt/, 'buildInterpolatedFrame must compute frameDt');
  assert.match(interpMatch[0], /maxJumpM/, 'buildInterpolatedFrame must compute dt-scaled maxJumpM');
  assert.match(interpMatch[0], /interpolatePiece\s*\([^)]*,\s*maxJumpM\s*\)/, 'buildInterpolatedFrame must pass maxJumpM to interpolatePiece');

  const webglMatch = src.match(/\/\/\s*Instanced 3D game pieces[\s\S]*?resetInstancing\s*\(\s*\)\s*;/);
  assert.ok(webglMatch, 'drawWebGL instanced game pieces block must exist');
  assert.match(webglMatch[0], /<\s*-0\.5/, 'drawWebGL must skip off-field reserve pieces with z < -0.5');
  assert.match(webglMatch[0], /visibleCount/, 'drawWebGL must track visibleCount for instanced drawing');
  assert.match(webglMatch[0], /drawArraysInstanced\s*\([^)]*,\s*visibleCount\s*\)/, 'drawWebGL must pass visibleCount to drawArraysInstanced');

  const fallbackMatch = src.match(/function\s+drawFallback2D\s*\([^)]*\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(fallbackMatch, 'drawFallback2D must exist in replay.js');
  assert.match(fallbackMatch[0], /<\s*-0\.5/, 'drawFallback2D must skip off-field reserve pieces with z < -0.5');
});

test('CP1 sketch world dedup skips carpet and bare/NEUTRAL GLB-covered meshes while keeping uncovered fixtures', async () => {
  await import('../templates/concept-replay/replay.js');
  const { parseFieldGlb, shouldSkipWorldMesh, canonicalAllianceToken } = globalThis.__conceptReplayHelpers || {};
  assert.equal(typeof shouldSkipWorldMesh, 'function');
  assert.equal(canonicalAllianceToken('NEUTRAL'), 'none');

  const glb = buildSyntheticGlb([
    {
      name: 'thing.carpet_none_1',
      positions: [-8, -4, 0, 8, -4, 0, 8, 4, 0],
      indices: [0, 1, 2],
      indexType: 5123,
    },
    {
      name: 'thing.tower_blue_1',
      positions: [1, 0, 0, 2, 0, 0, 1.5, 1, 1.5],
      indices: [0, 1, 2],
      indexType: 5123,
    },
    {
      name: 'thing.bridge_none_1',
      positions: [-1, -1, 0, 1, -1, 0, 0, 1, 0.4],
      indices: [0, 1, 2],
      indexType: 5123,
    },
  ]);

  const legacyMeshes = [
    { body: 'world', thing: 'carpet', kind: 'carpet', alliance: 'NEUTRAL' },
    { body: 'world', thing: 'tower', kind: 'structure', alliance: 'BLUE' },
    { body: 'world', thing: 'bridge', kind: 'structure', alliance: 'NEUTRAL' },
  ];
  const parsed = parseFieldGlb(glb, legacyMeshes);
  for (const m of legacyMeshes) {
    assert.equal(shouldSkipWorldMesh(m, parsed.coveredKeys, parsed.coveredThingSides), true, `expected ${m.thing}/${m.alliance} to be skipped`);
  }
  // Even without a field GLB, synthetic carpet slabs must be skipped.
  assert.equal(shouldSkipWorldMesh(legacyMeshes[0], null, null), true, 'synthetic carpet slab must always be skipped');

  // Failing control: an uncovered world fixture must NOT be skipped.
  const uncovered = { body: 'world', thing: 'custom-rig', kind: 'structure', alliance: 'BLUE' };
  assert.equal(shouldSkipWorldMesh(uncovered, parsed.coveredKeys, parsed.coveredThingSides), false, 'uncovered fixture must stay visible');
});

test('_build_sketch_viewer_meshes omits carpet, prefixes thing., and emits NONE for neutral structures', () => {
  const py = process.env.PYTHON ?? resolveKernelCliPython();
  const out = execFileSync(
    py,
    [
      '-c',
      `import json, sys; sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))}); `
      + `from kickoff_motions_traces import _build_sketch_viewer_meshes; `
      + `sketch = {"bounds": {"xMin": -8, "xMax": 8, "yMin": -4, "yMax": 4}, "structures": [`
      + `{"of": "tower", "alliance": "blue", "plan": [[0,0],[1,0],[1,1]], "z0": 0.0, "z1": 1.2},`
      + `{"of": "bridge", "alliance": "neutral", "plan": [[-1,0],[1,0],[0,1]], "z0": 0.0, "z1": 0.4},`
      + `{"of": "zone.pad", "alliance": None, "plan": [[2,0],[3,0],[3,1]], "z0": 0.0, "z1": 0.2}`
      + `]}; print(json.dumps(_build_sketch_viewer_meshes(sketch)))`,
    ],
    { encoding: 'utf8' },
  );
  const meshes = JSON.parse(out);
  assert.equal(meshes.length, 3);
  assert.equal(meshes.some(m => m.kind === 'carpet' || m.thing === 'carpet'), false);
  assert.deepEqual(
    meshes.map(m => [m.thing, m.alliance]),
    [['thing.tower', 'BLUE'], ['thing.bridge', 'NONE'], ['zone.pad', 'NONE']],
  );
});

test('buildConceptShowcase refreshes replays/index.html and replays/replay.js on in-place rebuilds', t => {
  const outDir = mkdtempSync(path.join(tmpdir(), 'cp1-showcase-inplace-'));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const replaysDir = path.join(outDir, 'replays');
  mkdirSync(replaysDir, { recursive: true });
  writeFileSync(path.join(replaysDir, 'manifest.json'), JSON.stringify({ seasonLabel: 'Synthetic', runs: [] }));
  writeFileSync(path.join(replaysDir, 'replay.js'), '// stale replay asset\n');
  writeFileSync(path.join(replaysDir, 'index.html'), '<!-- stale index asset -->\n');

  buildConceptShowcase({ replaysDir, outDir, title: 'Synthetic Showcase' });

  const tplDir = path.join(ROOT, 'templates', 'concept-replay');
  assert.equal(readFileSync(path.join(replaysDir, 'replay.js'), 'utf8'), readFileSync(path.join(tplDir, 'replay.js'), 'utf8'));
  assert.equal(readFileSync(path.join(replaysDir, 'replay.css'), 'utf8'), readFileSync(path.join(tplDir, 'replay.css'), 'utf8'));
  assert.equal(readFileSync(path.join(replaysDir, 'index.html'), 'utf8'), readFileSync(path.join(tplDir, 'index.html'), 'utf8'));
});

test('decodeGlbBytes decompresses gzipped .glb.gz bytes and passes raw .glb bytes unchanged into parseFieldGlb', async () => {
  const { gzipSync } = await import('node:zlib');
  await import('../templates/concept-replay/replay.js');
  const { decodeGlbBytes, parseFieldGlb } = globalThis.__conceptReplayHelpers || {};
  assert.equal(typeof decodeGlbBytes, 'function', 'decodeGlbBytes must be exposed on globalThis.__conceptReplayHelpers');

  const rawAb = buildSyntheticGlb([
    {
      name: 'thing.goal-structure_blue_1',
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 1.5],
      indices: [0, 1, 2],
      indexType: 5123,
    },
  ]);
  const rawU8 = new Uint8Array(rawAb);
  const gzU8 = new Uint8Array(gzipSync(rawU8, { level: 6 }));
  assert.equal(gzU8[0], 0x1f);
  assert.equal(gzU8[1], 0x8b);

  const decodedFromGz = await decodeGlbBytes(gzU8);
  assert.deepEqual(Array.from(decodedFromGz), Array.from(rawU8));
  const parsedGz = parseFieldGlb(decodedFromGz.buffer.slice(decodedFromGz.byteOffset, decodedFromGz.byteOffset + decodedFromGz.byteLength), []);
  assert.ok(parsedGz.coveredKeys.has('thing.goal-structure blue 1'));

  const decodedRaw = await decodeGlbBytes(rawU8);
  assert.equal(decodedRaw, rawU8, 'raw .glb bytes must pass through unchanged');
  const parsedRaw = parseFieldGlb(decodedRaw.buffer.slice(decodedRaw.byteOffset, decodedRaw.byteOffset + decodedRaw.byteLength), []);
  assert.ok(parsedRaw.coveredKeys.has('thing.goal-structure blue 1'));
});

test('buildConceptShowcase stages field-cache/<sha>/viewer-field.glb.gz from FRC_FIELD_CACHE, stamps manifest.fieldGlb, and unlinkedAdvice reports 0 unlinked files', t => {
  const work = mkdtempSync(path.join(tmpdir(), 'showcase-stage-glb-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const sha = 'd'.repeat(64);
  const rawGlb = Buffer.from(buildSyntheticGlb([
    {
      name: 'thing.goal-structure_blue_1',
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 1.5],
      indices: [0, 1, 2],
      indexType: 5123,
    },
  ]));
  const cacheRoot = path.join(work, 'cache');
  mkdirSync(path.join(cacheRoot, sha), { recursive: true });
  writeFileSync(path.join(cacheRoot, sha, 'viewer-field.glb'), rawGlb);

  const srcReplays = path.join(work, 'src-replays');
  mkdirSync(srcReplays, { recursive: true });
  writeFileSync(path.join(srcReplays, 'manifest.json'), JSON.stringify({
    seasonLabel: 'Synthetic',
    fieldCadSha256: sha,
    runs: [],
  }, null, 2));

  const siteDir = path.join(work, 'docs');
  const conceptDir = path.join(siteDir, 'concept');
  mkdirSync(siteDir, { recursive: true });
  writeFileSync(path.join(siteDir, 'index.html'), '<!doctype html><a href="concept/index.html">Concept</a>');

  const prevEnv = process.env.FRC_FIELD_CACHE;
  process.env.FRC_FIELD_CACHE = cacheRoot;
  try {
    buildConceptShowcase({ replaysDir: srcReplays, outDir: conceptDir, title: 'Synthetic Showcase' });
  } finally {
    if (prevEnv === undefined) delete process.env.FRC_FIELD_CACHE;
    else process.env.FRC_FIELD_CACHE = prevEnv;
  }

  const stagedGz = path.join(siteDir, 'field-cache', sha, 'viewer-field.glb.gz');
  assert.equal(existsSync(stagedGz), true, 'viewer-field.glb.gz must be staged under <siteRoot>/field-cache/<sha>/');
  const gzBytes = readFileSync(stagedGz);
  assert.equal(gzBytes[0], 0x1f);
  assert.equal(gzBytes[1], 0x8b);
  assert.equal(gzBytes.readUInt32LE(4), 0, 'gzip mtime must be zeroed for deterministic builds');
  assert.equal(gzBytes[9], 255, 'gzip OS byte must be 255 (unknown)');
  assert.deepEqual(gunzipSync(gzBytes), rawGlb);

  const manifest = JSON.parse(readFileSync(path.join(conceptDir, 'replays', 'manifest.json'), 'utf8'));
  assert.equal(manifest.fieldGlb, `../../field-cache/${sha}/viewer-field.glb.gz`);

  // Verify published-content.mjs follows manifest.fieldGlb -> docs/field-cache/<sha>/viewer-field.glb.gz
  const advice = unlinkedAdvice(work, 'docs');
  assert.deepEqual(advice, []);
});
