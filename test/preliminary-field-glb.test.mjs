/**
 * @lane merge
 * @subject templates/preliminary-review/review.html
 * @subject templates/preliminary-review/scene.schema.json
 * @subject scripts/review-scene.mjs
 * @subject scripts/kernel_layout/field_cad.py
 * @subject scripts/package_view.py
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { reviewScene } from './fixtures/review-scene.mjs';
import { validateScene, compareWithVerdict } from '../scripts/review-scene.mjs';

const PLUGIN = fileURLToPath(new URL('..', import.meta.url));
const REVIEW_HTML = path.join(PLUGIN, 'templates/preliminary-review/review.html');

function loadReviewLogic() {
  const html = readFileSync(REVIEW_HTML, 'utf8');
  const m = /<script id="review-logic">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'review.html must contain <script id="review-logic">');
  const ctx = { globalThis: {}, TextDecoder };
  vm.runInNewContext(m[1], ctx);
  return ctx.globalThis.__preliminaryReviewHelpers;
}

function buildSyntheticGlb(meshSpecs) {
  const bufferViews = [], accessors = [], meshes = [], nodes = [], chunks = [], materials = [];
  let binOffset = 0;
  const pad4 = n => (4 - (n % 4)) % 4;
  for (const spec of meshSpecs) {
    const posArr = new Float32Array(spec.positions);
    const posBytes = new Uint8Array(posArr.buffer, posArr.byteOffset, posArr.byteLength);
    const posPad = pad4(posBytes.byteLength);
    const posViewIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: binOffset, byteLength: posBytes.byteLength, target: 34962 });
    chunks.push(posBytes);
    if (posPad) chunks.push(new Uint8Array(posPad));
    binOffset += posBytes.byteLength + posPad;
    const posAccIdx = accessors.length;
    accessors.push({ bufferView: posViewIdx, componentType: 5126, count: posArr.length / 3, type: 'VEC3' });

    const idxType = spec.indexType || 5125;
    const idxArr = idxType === 5123 ? new Uint16Array(spec.indices) : new Uint32Array(spec.indices);
    const idxBytes = new Uint8Array(idxArr.buffer, idxArr.byteOffset, idxArr.byteLength);
    const idxPad = pad4(idxBytes.byteLength);
    const idxViewIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: binOffset, byteLength: idxBytes.byteLength, target: 34963 });
    chunks.push(idxBytes);
    if (idxPad) chunks.push(new Uint8Array(idxPad));
    binOffset += idxBytes.byteLength + idxPad;
    const idxAccIdx = accessors.length;
    accessors.push({ bufferView: idxViewIdx, componentType: idxType, count: idxArr.length, type: 'SCALAR' });

    const prim = { attributes: { POSITION: posAccIdx }, indices: idxAccIdx, mode: 4 };
    if (Array.isArray(spec.color) && spec.color.length >= 3) {
      prim.material = materials.length;
      materials.push({ pbrMetallicRoughness: { baseColorFactor: [spec.color[0], spec.color[1], spec.color[2], 1] } });
    }
    const meshIdx = meshes.length;
    meshes.push({ name: spec.name, primitives: [prim] });
    nodes.push({ name: spec.name, mesh: meshIdx });
  }
  const gltf = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, accessors, bufferViews, buffers: [{ byteLength: binOffset }], ...(materials.length ? { materials } : {}) };
  const jsonRaw = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPad = pad4(jsonRaw.byteLength);
  const jsonChunkLen = jsonRaw.byteLength + jsonPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binOffset;
  const out = new ArrayBuffer(totalLen);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);
  view.setUint32(0, 0x46546C67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, jsonChunkLen, true);
  view.setUint32(16, 0x4E4F534A, true);
  bytes.set(jsonRaw, 20);
  for (let i = 0; i < jsonPad; i++) bytes[20 + jsonRaw.byteLength + i] = 0x20;
  const binOff = 20 + jsonChunkLen;
  view.setUint32(binOff, binOffset, true);
  view.setUint32(binOff + 4, 0x004E4942, true);
  let cur = binOff + 8;
  for (const c of chunks) { bytes.set(c, cur); cur += c.byteLength; }
  return out;
}

test('review.html #review-logic de-indexes Uint16 and Uint32 GLB meshes into 24-byte/vertex triangle soup and computes field transforms', () => {
  const helpers = loadReviewLogic();
  assert.equal(typeof helpers?.parseFieldGlb, 'function');
  const glb = buildSyntheticGlb([
    { name: 'thing.goal_blue_1', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], indexType: 5123 },
    { name: 'thing.wall_red_1', positions: [2, 0, 0, 3, 0, 0, 2, 0, 2], indices: [0, 1, 2], indexType: 5125 },
  ]);
  const parsed = helpers.parseFieldGlb(glb);
  assert.ok(parsed);
  assert.equal(parsed.triangleCount, 2);
  assert.equal(parsed.groups.length, 2);
  // 1 triangle = 3 vertices * 6 floats (px,py,pz,nx,ny,nz) = 18 floats = 72 bytes.
  assert.equal(parsed.groups[0].data.length, 18);
  assert.equal(parsed.groups[0].count, 3);
  assert.deepEqual(Array.from(parsed.groups[0].data.slice(3, 6)), [0, 0, 1]);
  assert.deepEqual(JSON.parse(JSON.stringify(parsed.bounds)), [[0, 0, 0], [3, 1, 2]]);

  const mat = helpers.fieldMatrix4({ fieldXform: [1000, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 1000, 0, 500, -250, 0, 1] }, {});
  assert.deepEqual(Array.from(helpers.transformPoint16(mat, [1, 2, 0.5])), [1500, 1750, 500]);
  assert.equal(helpers.fieldFitState(['frame'], { bodies: { frame: { fixture: false } } }, true).enabled, true);
});

test('scene.schema.json and review-scene.mjs validate fieldCadSha256, fieldTransformMm, fieldXform, and cargo verdict parity', () => {
  const sha = 'a'.repeat(64);
  const scene = reviewScene();
  scene.fieldCadSha256 = sha;
  scene.fieldTransformMm = [1000, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 1];
  scene.bodies.target.overlayHiddenWhenFieldGlb = true;
  scene.cases[0].fieldXform = [1000, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 1000, 0, 100, 0, 0, 1];
  scene.cargo = { status: 'pass', capacity: 3, packedCapacityEstimate: 12, passagesOk: true, payloadMassOk: true };
  const res = validateScene(scene);
  assert.deepEqual(res.errors, []);

  const verdict = {
    issue: scene.issue,
    status: scene.decision.status,
    firstUnmet: scene.decision.firstUnmet,
    motions: { raise: { status: 'pass' } },
    control: { rejected: true },
    weight: {
      totalKg: scene.weight.totalKg,
      rangeKg: scene.weight.rangeKg,
      notRobotWeight: scene.weight.notRobotWeight,
      limits: scene.weight.limits,
      authority: scene.weight.authority,
    },
    electrical: {
      minBusV: scene.power.minBusV,
      motions: Object.fromEntries(scene.power.motions.map(m => [m.motion, m])),
    },
    attachment: scene.attachment,
    interactions: scene.interactions,
    adjustments: scene.adjustments,
    narrative: { objectives: scene.narrativeReview.objectives },
    records: { folder: scene.records.folder, jobs: scene.records.jobs },
    cargo: { status: 'pass', capacity: 3, packedCapacityEstimate: 12, passagesOk: true, payloadMassOk: true },
  };
  assert.deepEqual(compareWithVerdict(scene, verdict), []);
  verdict.cargo.packedCapacityEstimate = 1;
  const mismatch = compareWithVerdict(scene, verdict);
  assert.ok(mismatch.some(e => /cargo/.test(e)));
});

test('kernel_layout.field_cad resolves deterministic fieldCadSha256 from seasonPack cad.json without local GLB cache on disk', () => {
  const py = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  const root = mkdtempSync(path.join(tmpdir(), 'field-cad-sha-'));
  try {
    const fakeSha = 'b'.repeat(64);
    mkdirSync(path.join(root, 'kickoff/pack/field'), { recursive: true });
    writeFileSync(path.join(root, 'kickoff/game-selection.json'), JSON.stringify({ seasonPack: 'pack', events: [] }) + '\n');
    writeFileSync(path.join(root, 'kickoff/pack/field/cad.json'), JSON.stringify({ cad: { sha256: fakeSha, file: 'field.step' } }) + '\n');
    const out = execFileSync(py, [
      '-B', '-c',
      'import json, sys; sys.path.insert(0, sys.argv[1]); from pathlib import Path; from kernel_layout import field_cad; sha, mp, sn = field_cad.resolve_field_cad_from_selection(Path(sys.argv[2])); print(json.dumps({"sha": sha, "hasMap": bool(mp), "sn": sn}))',
      path.join(PLUGIN, 'scripts'),
      path.join(root, 'kickoff/game-selection.json'),
    ], { encoding: 'utf8' });
    const parsed = JSON.parse(out);
    assert.equal(parsed.sha, fakeSha);
    assert.equal(parsed.hasMap, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('package_view.py applies page.json fieldTransformMm, fieldXform, and overlayHiddenWhenFieldGlb and passes --check without local GLB cache', () => {
  const py = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  const root = mkdtempSync(path.join(tmpdir(), 'package-view-glb-'));
  try {
    const fakeSha = 'd'.repeat(64);
    const rel = 'cad/preliminary-design/releases/1.0';
    const recRun = path.join(root, rel, 'records/layout-test01');
    mkdirSync(recRun, { recursive: true });
    mkdirSync(path.join(root, 'kickoff/pack/field'), { recursive: true });
    writeFileSync(path.join(root, 'kickoff/game-selection.json'), JSON.stringify({ seasonPack: 'pack', events: [] }) + '\n');
    writeFileSync(path.join(root, 'kickoff/pack/field/cad.json'), JSON.stringify({ cad: { sha256: fakeSha, file: 'field.step' } }) + '\n');
    writeFileSync(path.join(root, 'cad/preliminary-design/requirements.json'), JSON.stringify({
      schema: 'agent-frc/design-criteria@1',
      basis: 'Invented criteria',
      minBusV: 9,
      game: { file: 'kickoff/game-selection.json' },
      massAccounting: {},
    }) + '\n');

    const customSceneXform = [1000, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 1000, 0, 250, -125, 0, 1];
    const customRaiseXform = [1000, 0, 0, 0, 0, 1000, 0, 0, 0, 0, 1000, 0, -400, 300, 0, 1];
    const scene = reviewScene();
    scene.sources.page = null;
    delete scene.fieldCadSha256;
    delete scene.fieldTransformMm;
    const capture = {
      scene,
      solids: Object.keys(scene.bodies),
      fixtures: Object.entries(scene.bodies).filter(([, b]) => b.fixture).map(([k]) => k),
    };
    writeFileSync(path.join(recRun, 'playback.json.gz'), gzipSync(Buffer.from(JSON.stringify(capture))));

    const verdict = {
      schema: 'agent-frc/layout-verdict@1',
      issue: scene.issue,
      design: scene.design,
      status: scene.decision.status,
      firstUnmet: scene.decision.firstUnmet,
      motions: { raise: { status: 'pass' } },
      control: { rejected: true },
      weight: {
        totalKg: scene.weight.totalKg,
        rangeKg: scene.weight.rangeKg,
        notRobotWeight: scene.weight.notRobotWeight,
        limits: scene.weight.limits,
        authority: scene.weight.authority,
      },
      electrical: {
        minBusV: scene.power.minBusV,
        motions: Object.fromEntries(scene.power.motions.map(m => [m.motion, m])),
      },
      cycle: [{ phase: 'transfer', motions: ['raise'] }],
      attachment: scene.attachment,
      interactions: scene.interactions,
      adjustments: scene.adjustments,
      narrative: { objectives: scene.narrativeReview.objectives },
      records: { folder: scene.records.folder, jobs: scene.records.jobs },
    };
    writeFileSync(path.join(recRun, 'layout-verdict.json'), JSON.stringify(verdict, null, 2) + '\n');
    writeFileSync(path.join(root, rel, 'records/layout-issue.json'), JSON.stringify({
      schema: 'agent-frc/layout-issue@1',
      latest: 'layout-test01',
      reviewed: 'layout-test01',
    }) + '\n');
    writeFileSync(path.join(root, rel, 'page.json'), JSON.stringify({
      schema: 'agent-frc/review-page@1',
      title: scene.title,
      fieldTransformMm: customSceneXform,
      fieldXform: { raise: customRaiseXform },
      solids: { target: { overlayHiddenWhenFieldGlb: true } },
    }, null, 2) + '\n');
    writeFileSync(path.join(root, rel, 'judgement.json'), JSON.stringify({
      schema: 'agent-frc/layout-judgement@2',
      issue: scene.issue,
      records: { folder: rel + '/records' },
      requirements: { file: 'cad/preliminary-design/requirements.json' },
      page: { file: rel + '/page.json' },
    }) + '\n');

    const missingCache = path.join(root, 'nonexistent-field-cache');
    const env = { ...process.env, FRC_FIELD_CACHE: missingCache };
    const pkgScript = path.join(PLUGIN, 'scripts/package_view.py');
    const buildRes = spawnSync(py, ['-B', pkgScript, root, rel + '/judgement.json'], { env, encoding: 'utf8' });
    assert.equal(buildRes.status, 0, buildRes.stderr);

    const outScene = JSON.parse(gunzipSync(readFileSync(path.join(root, rel, 'review-scene.json.gz'))).toString('utf8'));
    assert.equal(outScene.fieldCadSha256, fakeSha);
    assert.deepEqual(outScene.fieldTransformMm, customSceneXform);
    assert.deepEqual(outScene.cases.find(c => c.id === 'raise')?.fieldXform, customRaiseXform);
    assert.equal(outScene.bodies.target.overlayHiddenWhenFieldGlb, true);

    // --check must succeed cleanly without touching or requiring FRC_FIELD_CACHE on disk.
    const checkRes = spawnSync(py, ['-B', pkgScript, root, rel + '/judgement.json', '--check'], { env, encoding: 'utf8' });
    assert.equal(checkRes.status, 0, checkRes.stdout + checkRes.stderr);

    // Failing control: invalid fieldTransformMm length in page.json is refused cleanly.
    writeFileSync(path.join(root, rel, 'page.json'), JSON.stringify({
      schema: 'agent-frc/review-page@1',
      title: scene.title,
      fieldTransformMm: [1, 2, 3],
    }) + '\n');
    const badRes = spawnSync(py, ['-B', pkgScript, root, rel + '/judgement.json', '--check'], { env, encoding: 'utf8' });
    assert.equal(badRes.status, 2);
    assert.match(badRes.stderr, /fieldTransformMm/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('review.html #review-logic preserves per-node metadata, frames local field nodes within 2800 mm, and prevents Z-clipping via fieldDepthMm', () => {
  const helpers = loadReviewLogic();
  assert.equal(typeof helpers?.localFieldSamplePoints, 'function');
  assert.equal(typeof helpers?.fieldDepthMm, 'function');

  // Node 1 is right beside the robot (0..1 m -> 0..1000 mm); Node 2 is across the arena (15..16 m -> 15000..16000 mm).
  const glb = buildSyntheticGlb([
    { name: 'thing.station_blue_1', positions: [0.5, 0, 0, 1.0, 0, 0, 0.5, 1.0, 1.0], indices: [0, 1, 2], indexType: 5123 },
    { name: 'thing.station_red_1', positions: [15.0, 0, 0, 16.0, 0, 0, 15.0, 1.0, 1.0], indices: [0, 1, 2], indexType: 5125 },
  ]);
  const parsed = helpers.parseFieldGlb(glb);
  assert.ok(parsed);
  assert.equal(parsed.nodes.length, 2);
  assert.equal(parsed.nodes[0].name, 'thing.station_blue_1');
  assert.equal(parsed.nodes[0].tris.length, 9);
  assert.deepEqual(JSON.parse(JSON.stringify(parsed.nodes[0].bounds)), [[0.5, 0, 0], [1, 1, 1]]);

  const cs = { fieldXform: helpers.DEFAULT_FIELD_XFORM };
  const localPts = helpers.localFieldSamplePoints(cs, {}, parsed, 2800, [[0, 0, 0], [500, 500, 400]]);
  assert.equal(localPts.length, 8, 'only the single nearby node (8 AABB corners) should be selected');
  assert.ok(localPts.every(p => p[0] <= 1000.1), 'far opposite-end node at 15000 mm must be excluded from local interaction framing');

  // Depth check: activeFieldGlb guarantees >= 2.2 * fieldDiagMm and >= 60000 mm
  const depthActive = helpers.fieldDepthMm(cs, {}, parsed, 8000);
  assert.ok(depthActive >= 60000, `expected >= 60000 mm, got ${depthActive}`);
  // Failing control: without activeFieldGlb, fieldDepthMm returns baseDepth untouched
  assert.equal(helpers.fieldDepthMm(cs, {}, null, 8000), 8000);

  // Verify review.html exposes Fit whole field button, loading status text, and field node inspector
  const html = readFileSync(REVIEW_HTML, 'utf8');
  assert.match(html, /id="wholeField"/);
  assert.match(html, /Loading official field CAD…/);
  assert.match(html, /function inspectFieldNode/);
});

test('review.html #review-logic preserves glTF baseColorFactor material colors and excludes carpet from local interaction framing', () => {
  const helpers = loadReviewLogic();
  const glb = buildSyntheticGlb([
    { name: 'thing.carpet_none_1', positions: [-10, -4, 0, 10, -4, 0, 10, 4, 0], indices: [0, 1, 2], indexType: 5123, color: [0.502, 0.502, 0.502] },
    { name: 'thing.center-line_none_1', positions: [0, -4, 0.001, 0.05, -4, 0.001, 0, 4, 0.001], indices: [0, 1, 2], indexType: 5123, color: [1, 1, 1] },
    { name: 'thing.station_blue_1', positions: [0.5, 0, 0, 1.0, 0, 0, 0.5, 1.0, 1.0], indices: [0, 1, 2], indexType: 5123, color: [0.9804, 0.7137, 0.0039] },
  ]);
  const parsed = helpers.parseFieldGlb(glb);
  assert.ok(parsed);
  assert.equal(parsed.hasCarpet, true);
  const carpetGroup = parsed.groups.find(g => g.isCarpet);
  assert.ok(carpetGroup, 'carpet group must be tagged isCarpet');
  assert.deepEqual(Array.from(carpetGroup.color), [0.502, 0.502, 0.502]);
  const goldGroup = parsed.groups.find(g => !g.isCarpet && Math.abs(g.color[0] - 0.9804) < 1e-4);
  assert.ok(goldGroup, 'non-carpet primitive must use its glTF material baseColorFactor');

  // Local framing around robot (0..500 mm) must ignore the 20 m carpet slab.
  const cs = { fieldXform: helpers.DEFAULT_FIELD_XFORM };
  const localPts = helpers.localFieldSamplePoints(cs, {}, parsed, 2800, [[0, 0, 0], [500, 500, 400]]);
  assert.ok(localPts.every(p => p[0] >= -100 && p[0] <= 1100), 'carpet spanning -10000..10000 mm must not widen local interaction framing');
});

test('review.html #review-logic cameraProjection keeps orthographic parity by default and converges in perspective mode', () => {
  const helpers = loadReviewLogic();
  assert.equal(typeof helpers.cameraProjection, 'function');
  const cam = { az: Math.PI, el: 0.28, x: 0, y: 0, scale: 0.045 };
  const center = [0, 0, 0];

  const ortho = helpers.cameraProjection(cam, center, 1200, 700, 0, 60000, false);
  const oNearSpan = Math.abs(ortho.project([-6000, 4000, 0])[0] - ortho.project([-6000, -4000, 0])[0]);
  const oFarSpan = Math.abs(ortho.project([6000, 4000, 0])[0] - ortho.project([6000, -4000, 0])[0]);
  assert.ok(Math.abs(oNearSpan - oFarSpan) < 1e-6, 'orthographic projection must keep equal width across depth');
  assert.equal(ortho.project([0, 0, 0])[3], 1, 'orthographic w must remain 1');

  const persp = helpers.cameraProjection(cam, center, 1200, 700, 0, 60000, true);
  const pNearL = persp.project([-6000, -4000, 0]);
  const pNearR = persp.project([-6000, 4000, 0]);
  const pFarL = persp.project([6000, -4000, 0]);
  const pFarR = persp.project([6000, 4000, 0]);
  const pNearSpan = Math.abs(pNearR[0] - pNearL[0]);
  const pFarSpan = Math.abs(pFarR[0] - pFarL[0]);
  assert.ok(pNearL[3] > 0 && pFarL[3] > pNearL[3], 'far point must have larger homogeneous eye depth w');
  assert.ok(pFarSpan < pNearSpan * 0.75, `perspective mode must converge with distance (far=${pFarSpan.toFixed(3)} vs near=${pNearSpan.toFixed(3)})`);

  // Verify review.html exposes Perspective checkbox unchecked by default
  const html = readFileSync(REVIEW_HTML, 'utf8');
  assert.match(html, /<input id="perspective" type="checkbox">\s*Perspective/);
});
