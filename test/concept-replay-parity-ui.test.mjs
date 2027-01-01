/** @lane merge
 * @subject templates/concept-replay/index.html
 * @subject templates/concept-replay/replay.css
 * @subject templates/concept-replay/replay.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const REPLAY_DIR = path.join(ROOT, 'templates', 'concept-replay');

const html = readFileSync(path.join(REPLAY_DIR, 'index.html'), 'utf8');
const css = readFileSync(path.join(REPLAY_DIR, 'replay.css'), 'utf8');
const js = readFileSync(path.join(REPLAY_DIR, 'replay.js'), 'utf8');

test('WP2 HTML/CSS contracts preserve Field Lab slicing, required IDs, progressive disclosure and season neutrality', () => {
  // Practice.mjs slicing contract
  assert.match(html, /<main class="wrap replay-shell">[\s\S]*<p id="scope" class="scope" role="status"><\/p>[\s\S]*<\/main>/);

  // Every required existing + new DOM ID
  const requiredIds = [
    'run', 'scope', 'run-why', 'run-candidates', 'viewer-caption', 'field', 'robot-labels', 'component-pin',
    'field-selection', 'field-sel-id', 'field-sel-copy', 'field-sel-clear', 'field-sel-meta',
    'overlay-toggles', 'toggle-ai', 'toggle-zone', 'toggle-rules',
    'orbit', 'top', 'reset-cam', 'maximize', 'max-hud', 'max-run', 'max-blue', 'max-red', 'max-bot', 'max-ai',
    'load-overlay', 'load-eyebrow', 'load-stage', 'load-pct', 'load-track', 'load-fill', 'load-detail',
    'load-error', 'play', 'back', 'next', 'clock', 'speed', 'timeline', 'phases', 'phase',
    'blue', 'red', 'project-scoreboard', 'project-score-label', 'project-score-basis', 'project-blue', 'project-red',
    'concept-panel', 'bot-picker-wrap', 'inspect-bot', 'target-window', 'rule-badge', 'driver-badge', 'fault-badge',
    'concept-summary', 'mode-summary', 'ai-module', 'ai-state', 'ai-held', 'rule-status', 'ai-bottleneck',
    'custom-provenance', 'events', 'focus-heading', 'detail',
    'referee-drawer', 'referee-panel', 'referee-heading', 'referee-complete',
    'referee-credits', 'referee-violations', 'referee-open-heading', 'referee-open',
    'frame-time', 'raw', 'native',
  ];
  for (const id of requiredIds) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing id="${id}"`);
  }

  // Collapsible <details> drawer wrapping #referee-panel below #events and .inspection
  assert.match(html, /<details[^>]*class="referee-drawer"[^>]*id="referee-drawer"[^>]*>[\s\S]*id="referee-panel"[\s\S]*<\/details>/);
  assert.ok(html.indexOf('id="events"') < html.indexOf('id="referee-drawer"'), '#events should appear before #referee-drawer');
  assert.ok(html.indexOf('class="inspection"') < html.indexOf('id="referee-drawer"'), '.inspection should appear before #referee-drawer');

  // CSS preservation contracts for field-lab.html and theme-fonts.test.mjs
  assert.match(css, /^@import url\("fonts\/fonts\.css"\);/);
  assert.ok(css.includes('body:not(.site-embedded)'), 'replay.css must keep body:not(.site-embedded)');
  assert.ok(css.includes('body.site-embedded.site-lab .replay-shell'), 'replay.css must keep site-embedded .replay-shell');
  assert.ok(css.includes('header.site-header.standalone-bar'), 'replay.css must keep standalone-bar');
  assert.ok(css.includes('.referee-drawer'), 'replay.css must style .referee-drawer');
  assert.ok(css.includes('.inspection'), 'replay.css must style .inspection');
  assert.ok(css.includes('.event[aria-pressed="true"]'), 'replay.css must style active .event row');

  // Sketch-mode bottom transport bar contrast regressions
  assert.match(css, /html\.sketch-mode \.transport\s*\{[^}]*color:\s*#eef5fc;[^}]*background:\s*#0d1e3a;[^}]*border-top:\s*1px solid rgba\(255,\s*255,\s*255,\s*0\.14\);/, 'replay.css must give sketch-mode .transport dark background and light text');
  assert.match(css, /html\.sketch-mode #clock\s*\{[^}]*color:\s*#ffffff;/, 'replay.css must set sketch-mode #clock text to #ffffff');
  assert.match(css, /html\.sketch-mode #timeline\s*\{[^}]*accent-color:\s*var\(--replay-orange\);/, 'replay.css must accent sketch-mode #timeline with --replay-orange');

  // JS literal token preservation contracts
  for (const tok of [
    "BASE_URL = new URL('.'",
    'pushExtrudedBox',
    'pushExtrudedPolygon',
    'quatToMat',
    'fieldBoundary',
    'INCOMPLETE:',
    'PAID SCORE COMPLETE',
    'Judge-only / witness checks',
    'URLSearchParams',
  ]) {
    assert.ok(js.includes(tok), `replay.js missing required token: ${tok}`);
  }

  // Season-neutrality check (constructed via split strings so this test file stays 100% season-neutral)
  const forbiddenWords = [
    ['bu', 'mp'], ['hu', 'b'], ['fu', 'el'], ['tow', 'er'], ['tre', 'nch'],
    ['no', 'te'], ['cor', 'al'], ['alg', 'ae'], ['spea', 'ker'], ['re', 'ef'],
    ['bar', 'ge'], ['am', 'p'],
  ].map(parts => parts.join(''));
  const forbiddenYears = ['20' + '22', '20' + '23', '20' + '24', '20' + '25', '20' + '26'];
  for (const [label, text] of [['index.html', html], ['replay.css', css], ['replay.js', js]]) {
    const scrubbed = label === 'index.html' ? text.replace(/&amp;/g, ' ') : text;
    for (const word of forbiddenWords) {
      const re = new RegExp(`\\b${word}\\b`, 'i');
      assert.equal(re.test(scrubbed), false, `${label} must not contain season-specific term`);
    }
    for (const yr of forbiddenYears) {
      assert.equal(text.includes(yr), false, `${label} must not contain season year ${yr}`);
    }
  }
});

test('WP2 replay.js imports cleanly in Node and exposes pure __conceptReplayHelpers', async () => {
  await import('../templates/concept-replay/replay.js');
  const h = globalThis.__conceptReplayHelpers;
  assert.ok(h && typeof h === 'object', 'globalThis.__conceptReplayHelpers must be exposed');
  for (const fn of [
    'buildRampPrismMesh',
    'classifyWorldGroup',
    'lookupScoreTimeline',
    'scoringZoneLines',
    'interpolatePose',
    'interpolatePiece',
    'interpolateHumanPose',
    'computeDeliveryArc',
    'resolvePhaseLimit',
    'polygonArea2D',
    'screenPointToWorldRay',
    'pickFloorZoneAtXY',
    'rayHitsAabb',
  ]) {
    assert.equal(typeof h[fn], 'function', `missing helper ${fn}`);
  }
});

test('WP2 lookupScoreTimeline starts at 0 at t=0 (failing control against static final score) and steps monotonically', async () => {
  await import('../templates/concept-replay/replay.js');
  const { lookupScoreTimeline } = globalThis.__conceptReplayHelpers;
  const timeline = [
    [0.0, 0, 0],
    [12.5, 4, 0],
    [25.0, 4, 8],
    [150.0, 42, 37],
  ];
  const fallback = { blueMatchPoints: 42, redMatchPoints: 37 };

  // Failing control: at t = 0, must NOT return static final score (42, 37)
  assert.deepEqual(lookupScoreTimeline(timeline, 0.0, fallback), { blue: 0, red: 0 });
  assert.deepEqual(lookupScoreTimeline(timeline, 10.0, fallback), { blue: 0, red: 0 });
  assert.deepEqual(lookupScoreTimeline(timeline, 12.5, fallback), { blue: 4, red: 0 });
  assert.deepEqual(lookupScoreTimeline(timeline, 30.0, fallback), { blue: 4, red: 8 });
  assert.deepEqual(lookupScoreTimeline(timeline, 150.0, fallback), { blue: 42, red: 37 });

  // Legacy trace without scoreTimeline falls back to summary
  assert.deepEqual(lookupScoreTimeline(null, 0.0, fallback), { blue: 42, red: 37 });
  assert.deepEqual(lookupScoreTimeline([], 5.0, fallback), { blue: 42, red: 37 });
});

test('WP2 buildRampPrismMesh extrudes symmetric double-sloped 3D ridge with accurate outward unit normals', async () => {
  await import('../templates/concept-replay/replay.js');
  const { buildRampPrismMesh } = globalThis.__conceptReplayHelpers;
  // Ramp: long axis along Y (length 2.4 m), short axis along X (width 1.2 m), height 0 -> 0.18 m, 22 deg slope
  const plan = [
    [-0.6, -1.2],
    [0.6, -1.2],
    [0.6, 1.2],
    [-0.6, 1.2],
  ];
  const out = [];
  buildRampPrismMesh(out, plan, [0.0, 0.18], 22);
  assert.ok(out.length >= 6 * 3 * 6, 'ramp prism must emit multiple 3D triangles');
  assert.equal(out.length % 18, 0, 'output must be stride-6 triangle vertices');

  let minZ = Infinity, maxZ = -Infinity;
  let negXSloped = 0, posXSloped = 0;
  for (let i = 0; i < out.length; i += 6) {
    const z = out[i + 2];
    const nx = out[i + 3], ny = out[i + 4], nz = out[i + 5];
    const len = Math.hypot(nx, ny, nz);
    assert.ok(Math.abs(len - 1) < 1e-4, `normal must be unit length, got ${len}`);
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    // Sloped faces on short axis X have non-zero nx and positive nz
    if (nz > 0.1 && nx < -0.1) negXSloped++;
    if (nz > 0.1 && nx > 0.1) posXSloped++;
  }
  assert.ok(Math.abs(minZ - 0.0) < 1e-5, `expected base z=0, got ${minZ}`);
  assert.ok(Math.abs(maxZ - 0.18) < 1e-5, `expected peak z=0.18, got ${maxZ}`);
  // Failing control: a flat rectangular extrusion has 0 sloped normals; symmetric prism has both +X and -X slopes
  assert.ok(negXSloped >= 6 && posXSloped >= 6, `expected symmetric sloped faces on both sides, got -X:${negXSloped} +X:${posXSloped}`);
  assert.equal(negXSloped, posXSloped, 'opposing ramp slopes must be symmetric');
});

test('WP2 classifyWorldGroup classifies ramps via traversable, targets via targetAlliance, and rejects legacy substring', async () => {
  await import('../templates/concept-replay/replay.js');
  const { classifyWorldGroup } = globalThis.__conceptReplayHelpers;

  assert.equal(classifyWorldGroup({ thing: 'thing.crossing', alliance: 'BLUE', traversable: true }), 'rampBlue');
  assert.equal(classifyWorldGroup({ thing: 'thing.crossing', alliance: 'RED', traversable: true }), 'rampRed');
  assert.equal(classifyWorldGroup({ thing: 'thing.crossing', traversable: true }), 'rampNeutral');
  assert.equal(classifyWorldGroup({ thing: 'thing.goal', targetAlliance: 'BLUE' }), 'targetBlue');
  assert.equal(classifyWorldGroup({ thing: 'thing.goal', targetAlliance: 'RED' }), 'targetRed');
  assert.equal(classifyWorldGroup({ thing: 'thing.perimeter-wall' }), 'wall');
  assert.equal(classifyWorldGroup({ thing: 'thing.supply-chute' }), 'chute');
  assert.equal(classifyWorldGroup({ thing: 'thing.pillar', alliance: 'BLUE' }), 'structBlue');
  assert.equal(classifyWorldGroup({ thing: 'thing.pillar', alliance: 'RED' }), 'structRed');
  assert.equal(classifyWorldGroup({ thing: 'thing.divider' }), 'steel');

  // Failing control: non-traversable mesh with legacy word must NOT be classified as a ramp
  const legacyWord = ['bu', 'mp'].join('');
  assert.equal(classifyWorldGroup({ name: `thing.${legacyWord}`, traversable: false }), 'steel');
});

test('WP2 scoringZoneLines clips arcs and radial spokes to clipPolys and falls back to fieldBoundary', async () => {
  await import('../templates/concept-replay/replay.js');
  const { scoringZoneLines } = globalThis.__conceptReplayHelpers;

  const clipPoly = [
    [-8.0, -4.0],
    [0.0, -4.0],
    [0.0, 4.0],
    [-8.0, 4.0],
  ];
  const ring = {
    centerXY: [-2.0, 0.0],
    minRadiusM: 1.5,
    maxRadiusM: 3.5,
    clipPolys: [clipPoly],
  };
  const verts = scoringZoneLines(ring);
  assert.ok(verts.length > 0, 'clipped scoringZoneLines should emit visible segments');
  assert.equal(verts.length % 12, 0, 'LINES output must be pairs of stride-6 vertices');

  // Failing control: every emitted vertex must lie inside x <= 0 (clipped to left half)
  for (let i = 0; i < verts.length; i += 6) {
    const x = verts[i], y = verts[i + 1];
    assert.ok(x <= 1e-6 && x >= -8.0 - 1e-6, `vertex x=${x} escaped clipPoly`);
    assert.ok(y <= 4.0 + 1e-6 && y >= -4.0 - 1e-6, `vertex y=${y} escaped clipPoly`);
  }

  // Fallback to fieldBoundary when clipPolys is absent
  const fallbackVerts = scoringZoneLines({ centerXY: [-2.0, 0.0], minRadiusM: 1.5, maxRadiusM: 3.5 }, clipPoly);
  assert.ok(fallbackVerts.length > 0, 'fallbackBoundary clipping should emit segments');
  for (let i = 0; i < fallbackVerts.length; i += 6) {
    assert.ok(fallbackVerts[i] <= 1e-6, `fallback vertex x=${fallbackVerts[i]} escaped fieldBoundary`);
  }
});

test('WP2 interpolatePose flips antipodal quaternions and interpolatePiece skips >1.5m teleports', async () => {
  await import('../templates/concept-replay/replay.js');
  const { interpolatePose, interpolatePiece } = globalThis.__conceptReplayHelpers;

  // Failing control: antipodal quaternions [1,0,0,0] and [-1,0,0,0] represent the same rotation
  const p0 = [1.0, 2.0, 0.0, 1, 0, 0, 0];
  const p1 = [3.0, 4.0, 0.0, -1, 0, 0, 0];
  const mid = interpolatePose(p0, p1, 0.5);
  assert.ok(Math.abs(mid[0] - 2.0) < 1e-6 && Math.abs(mid[1] - 3.0) < 1e-6);
  const qNorm = Math.hypot(mid[3], mid[4], mid[5], mid[6]);
  assert.ok(Math.abs(qNorm - 1.0) < 1e-5, `interpolated quaternion must be unit length, got ${qNorm}`);
  assert.ok(Math.abs(Math.abs(mid[3]) - 1.0) < 1e-5, `antipodal midpoint should remain identity rotation, got qw=${mid[3]}`);

  // Smooth piece lerp when dist <= 1.5 m
  const smooth = interpolatePiece([1.0, 0.0, 0.1], [2.0, 0.0, 0.3], 0.5);
  assert.deepEqual(smooth.map(v => Number(v.toFixed(4))), [1.5, 0.0, 0.2]);

  // Failing control: teleport > 1.5 m must NOT lerp across the field
  const teleport = interpolatePiece([0.0, 0.0, 0.1], [5.0, 0.0, 0.1], 0.5);
  assert.deepEqual(teleport, [0.0, 0.0, 0.1]);
});

test('WP2 computeDeliveryArc and resolvePhaseLimit produce valid arc geometry and phase-scoped limits', async () => {
  await import('../templates/concept-replay/replay.js');
  const { computeDeliveryArc, resolvePhaseLimit } = globalThis.__conceptReplayHelpers;

  const arc = computeDeliveryArc([1.0, 0.0, 0.6], [4.0, 0.0], 1.4, 10);
  assert.equal(arc.length, 11);
  assert.deepEqual(arc[0], [1.0, 0.0, 0.6]);
  assert.ok(Math.abs(arc[10][0] - 4.0) < 1e-6 && Math.abs(arc[10][2] - 1.4) < 1e-6);
  assert.ok(arc[5][2] > Math.max(0.6, 1.4), `arc apex ${arc[5][2]} should rise above endpoints`);

  // Front/slanted underside opening (through_z >= -0.5) uses a low line-drive trajectory, never lobbing above target roof
  const lineArc = computeDeliveryArc([5.4, -1.4, 0.55], [8.04, -1.4], 2.04, 10, [0.9703, 0, -0.2419]);
  assert.ok(Math.max(...lineArc.map(p => p[2])) <= 2.12, 'slanted-opening delivery arc must stay a low line drive');

  const limits = [
    { when: ['period.auto'], mostM: 0.762 },
    { when: ['period.teleop'], mostM: 1.219 },
  ];
  assert.equal(resolvePhaseLimit(limits, 'period.auto'), 0.762);
  assert.equal(resolvePhaseLimit(limits, 'period.teleop'), 1.219);
  assert.equal(resolvePhaseLimit([], 'period.auto'), null);
  // Failing control (R1 #3): non-matching phase without WHOLE_MATCH/global returns null instead of limitEntries[0]
  assert.equal(resolvePhaseLimit([{ when: ['period.main'], mostM: 1.219 }], 'period.opening'), null);
  // WHOLE_MATCH acts as global fallback without being shadowed by an earlier phase-specific entry
  const mixedLimits = [
    { when: ['period.main'], mostM: 1.219 },
    { when: ['WHOLE_MATCH'], mostM: 0.762 },
  ];
  assert.equal(resolvePhaseLimit(mixedLimits, 'period.main'), 1.219);
  assert.equal(resolvePhaseLimit(mixedLimits, 'period.opening'), 0.762);
});

test('WP2 polyLines respects closed=false for open multi-segment floor markings and closed=true for polygons', async () => {
  await import('../templates/concept-replay/replay.js');
  const { polyLines } = globalThis.__conceptReplayHelpers;
  assert.equal(typeof polyLines, 'function', 'polyLines helper must be exposed');

  const lShape = [[0, 0], [1, 0], [1, 1]];
  // Failing control (R1 #5): open 3-point polyline must emit 2 segments (24 floats), not a spurious 3rd closing edge
  const openVerts = polyLines(lShape, 0.004, false);
  assert.equal(openVerts.length, 24);
  // Closed polygon emits all 3 edges (36 floats)
  const closedVerts = polyLines(lShape, 0.004, true);
  assert.equal(closedVerts.length, 36);
  // Verify buildSceneGL passes closed=false for native fieldMarkings lines
  assert.match(js, /polyLines\(pl,\s*0\.004,\s*false\)/);
  assert.match(js, /polyLines\(pl,\s*0\.005,\s*false\)/);
});

test('WP2 interpolateHumanPose wraps yaw across +/-pi, tracks carrying flag, and falls back to base pose', async () => {
  await import('../templates/concept-replay/replay.js');
  const { interpolateHumanPose, classifyWorldGroup } = globalThis.__conceptReplayHelpers;

  const base = { id: 'hp_blue_1', pos: [-8.4, 4.2, 0.0], yawRad: -1.0 };
  // Fallback when frame.humanPoses is absent
  assert.deepEqual(interpolateHumanPose(base, {}, {}, 0.5), [-8.4, 4.2, 0.0, -1.0, 0]);

  // Shortest-angle yaw wrap across +/-pi and carry flag propagation
  const f0 = { humanPoses: { hp_blue_1: [-8.4, 4.2, 0.0, 3.04, 1] } };
  const f1 = { humanPoses: { hp_blue_1: [-7.6, 3.8, 0.0, -3.04, 0] } };
  const mid = interpolateHumanPose(base, f0, f1, 0.25);
  assert.ok(Math.abs(mid[0] - (-8.2)) < 1e-6);
  assert.ok(Math.abs(mid[1] - 4.1) < 1e-6);
  // 3.04 -> -3.04 shortest arc goes through +pi (delta ~ +0.2032 rad), so +25% is ~3.091 rad (not near 0)
  assert.ok(Math.abs(mid[3] - 3.090796) < 1e-3, `expected wrapped yaw near 3.091, got ${mid[3]}`);
  assert.equal(mid[4], 1);
  const late = interpolateHumanPose(base, f0, f1, 0.75);
  assert.equal(late[4], 0);

  // Canonical 5-tuple z interpolation
  const f0z = { humanPoses: { hp_blue_1: [-8.4, 4.2, 0.1, 0.5, 1] } };
  const f1z = { humanPoses: { hp_blue_1: [-7.4, 3.2, 0.5, 1.5, 1] } };
  const midZ = interpolateHumanPose(base, f0z, f1z, 0.5);
  assert.ok(Math.abs(midZ[2] - 0.3) < 1e-6, `expected interpolated z=0.3, got ${midZ[2]}`);
  assert.ok(Math.abs(midZ[3] - 1.0) < 1e-6, `expected interpolated yaw=1.0, got ${midZ[3]}`);
  assert.equal(midZ[4], 1);

  // Legacy 4-tuple [x, y, yawRad, carrying] normalization (failing control: z must stay base.pos[2], NEVER become yawRad)
  const elevatedBase = { id: 'hp_blue_2', pos: [-8.4, 4.2, 0.25], yawRad: -1.0 };
  const leg0 = { humanPoses: { hp_blue_2: [-8.4, 4.2, 3.04, 1] } };
  const leg1 = { humanPoses: { hp_blue_2: [-7.6, 3.8, -3.04, 0] } };
  const legMid = interpolateHumanPose(elevatedBase, leg0, leg1, 0.25);
  assert.ok(Math.abs(legMid[0] - (-8.2)) < 1e-6);
  assert.ok(Math.abs(legMid[1] - 4.1) < 1e-6);
  assert.ok(Math.abs(legMid[2] - 0.25) < 1e-6, `4-tuple z must stay base.pos[2]=0.25 (not yawRad), got ${legMid[2]}`);
  assert.ok(Math.abs(legMid[3] - 3.090796) < 1e-3, `4-tuple yaw must wrap across +/-pi to ~3.091, got ${legMid[3]}`);
  assert.equal(legMid[4], 1, '4-tuple carrying flag at alpha=0.25 must be 1');
  const legLate = interpolateHumanPose(elevatedBase, leg0, leg1, 0.75);
  assert.ok(Math.abs(legLate[2] - 0.25) < 1e-6, `4-tuple z at alpha=0.75 must stay 0.25, got ${legLate[2]}`);
  assert.equal(legLate[4], 0, '4-tuple carrying flag at alpha=0.75 must be 0');

  // Alliance-owned chutes and source walls get alliance tints while neutral ones keep neutral groups
  assert.equal(classifyWorldGroup({ thing: 'thing.chute', alliance: 'BLUE' }), 'chuteBlue');
  assert.equal(classifyWorldGroup({ thing: 'thing.chute', alliance: 'RED' }), 'chuteRed');
  assert.equal(classifyWorldGroup({ thing: 'thing.source-wall', alliance: 'RED' }), 'structRed');
  assert.equal(classifyWorldGroup({ thing: 'thing.supply-chute' }), 'chute');
  assert.equal(classifyWorldGroup({ thing: 'thing.perimeter-wall' }), 'wall');

  // WebGL2 carry rendering & 2D fallback carry ring contracts
  assert.ok(js.includes('mm.torsoCarry'), 'drawWebGL must switch to mm.torsoCarry when carrying');
  assert.ok(js.includes('hm.pieceCarryMesh'), 'drawWebGL must render typed per-station hm.pieceCarryMesh when carrying');
  assert.ok(js.includes('hm.pieceKind && pieceMeshesByKind[hm.pieceKind]'), 'mannequins must resolve typed pieceKind mesh from pieceMeshesByKind rather than defaulting to a sphere');
  assert.ok(js.includes('0.34 * Math.cos(pyaw)') && js.includes('pz + 1.24'), 'drawWebGL must place held piece +0.34m along yaw and +1.24m above pz');
  assert.ok(js.includes("ctx2d.strokeStyle = '#facc15'"), 'drawFallback2D must draw yellow carry ring');
});

test('WP2 field component picking helpers invert orthographic viewMatrix and prefer smallest nested floor zone', async () => {
  await import('../templates/concept-replay/replay.js');
  const { screenPointToWorldRay, pickFloorZoneAtXY, rayHitsAabb } = globalThis.__conceptReplayHelpers;

  // Overhead camera centered at (0, 0): screen center with ndcY = -0.04 must hit world (0, 0, 0)
  const cam = { azimuth: -Math.PI / 2, elevation: Math.PI / 2, zoom: 1.0, panX: 0, panY: 0 };
  const bounds = { cx: 0, cy: 0, hx: 8.6, hy: 4.4 };
  const rayCenter = screenPointToWorldRay(0, -0.04, cam, bounds, 1200, 600);
  assert.ok(rayCenter.dir[2] < -0.99, `overhead ray dir.z must point straight down, got ${rayCenter.dir[2]}`);
  const sFloor = -rayCenter.origin[2] / rayCenter.dir[2];
  const wx = rayCenter.origin[0] + sFloor * rayCenter.dir[0];
  const wy = rayCenter.origin[1] + sFloor * rayCenter.dir[1];
  assert.ok(Math.hypot(wx, wy) < 1e-6, `expected center ray to hit (0, 0), got (${wx}, ${wy})`);

  // Tilted 3D ray hits an elevated AABB at (0, 0, 0..2) and misses a far-away AABB (failing control)
  const tiltCam = { azimuth: -1.25, elevation: 0.68, zoom: 1.0, panX: 0, panY: 0 };
  const tiltRay = screenPointToWorldRay(0, -0.04, tiltCam, bounds, 1200, 600);
  assert.ok(rayHitsAabb(tiltRay, [-0.5, -0.5, 0, 0.5, 0.5, 2.0]) !== null, 'tilted center ray must hit origin AABB');
  assert.equal(rayHitsAabb(tiltRay, [5.0, 5.0, 0, 6.0, 6.0, 1.0]), null, 'failing control: center ray must miss far AABB');

  // Floor zone picking selects smallest-area nested zone and returns null outside all zones (failing control)
  const zones = [
    { name: 'zone.outer-area blue 1', alliance: 'BLUE', plan: [[-8, -4], [0, -4], [0, 4], [-8, 4]] },
    { name: 'zone.inner-station blue 1', alliance: 'BLUE', plan: [[-6, -1], [-4, -1], [-4, 1], [-6, 1]] },
  ];
  assert.equal(pickFloorZoneAtXY(-5, 0, zones)?.name, 'zone.inner-station blue 1', 'must prefer smaller nested zone');
  assert.equal(pickFloorZoneAtXY(-2, 0, zones)?.name, 'zone.outer-area blue 1', 'must fall back to outer zone outside inner');
  assert.equal(pickFloorZoneAtXY(4, 0, zones), null, 'failing control: point outside all zones must return null');
});

test('WP2 loading overlay helpers handle raw gzip size hints, indeterminate fallback, and MB formatting', async () => {
  await import('../templates/concept-replay/replay.js');
  const { expectedDecodedBytes, formatTransferProgress } = globalThis.__conceptReplayHelpers;

  // Prefer X-Raw-Content-Length when gzip-encoded so decoded ReadableStream bytes match 100% accurately
  const gzHeaders = new Headers({ 'content-encoding': 'gzip', 'content-length': '2000000', 'x-raw-content-length': '24000000' });
  assert.equal(expectedDecodedBytes(gzHeaders), 24000000);
  // Failing control: compressed stream without raw-length hint must return 0 (indeterminate) instead of overshooting 100%
  const unknownGz = new Headers({ 'content-encoding': 'br', 'content-length': '2000000' });
  assert.equal(expectedDecodedBytes(unknownGz), 0);
  // Plain uncompressed response uses Content-Length directly
  assert.equal(expectedDecodedBytes(new Headers({ 'content-length': '10485760' })), 10485760);

  const det = formatTransferProgress(5 * 1024 * 1024, 10 * 1024 * 1024);
  assert.equal(det.indeterminate, false);
  assert.equal(det.pct, 44);
  assert.equal(det.detail, '5.0 / 10.0 MB streamed');

  const indet = formatTransferProgress(3 * 1024 * 1024, 0);
  assert.equal(indet.indeterminate, true);
  assert.equal(indet.pct, null);
  assert.equal(indet.detail, '3.0 MB streamed');
});

test('M3: scoringZoneLines draws feasiblePolys, formatDiagnosticTelemetry formats pitch/missedShots/QC/soloCycleReport, and __replayReady hook exists', async () => {
  await import('../templates/concept-replay/replay.js');
  const { scoringZoneLines, formatDiagnosticTelemetry } = globalThis.__conceptReplayHelpers;

  // Failing control: without feasiblePolys, a ring with no min/max radius emits 0 vertices; with feasiblePolys it emits polygon edges
  const emptyVerts = scoringZoneLines({ centerXY: [0, 0], minRadiusM: 0, maxRadiusM: 0 });
  assert.equal(emptyVerts.length, 0);
  const polyVerts = scoringZoneLines({
    centerXY: [0, 0],
    minRadiusM: 1.5,
    maxRadiusM: 3.5,
    feasiblePolys: [[[-2, -1], [-1, -1], [-1, 1], [-2, 1]]],
  });
  assert.ok(polyVerts.length >= 48, 'feasiblePolys must emit polygon perimeter segments');
  assert.ok(js.includes('window.__replayReady'));
  assert.ok(html.includes('id="solo-cycle-box"'));
  assert.ok(html.includes('id="shot-telemetry"'));
  assert.ok(html.includes('id="pitch-telemetry"'));
  assert.ok(html.includes('id="qc-summary"'));

  // M2 exact kernel summary schema: missedShots[rid].total = misses, peakPitchDeg = {rid: deg}, areaCoverage = {BLUE: {...}}
  const diagM2 = formatDiagnosticTelemetry({
    peakPitchDeg: { B1: 18.4, B2: 4.1 },
    shotCounts: { B1: 50, B2: 12 },
    placedCounts: { B1: 0, B2: 12 },
    openingPassages: { B1: 46, B2: 0 },
    missedShots: {
      B1: { total: 4, accuracyRollMiss: 3, rimOrWallCollision: 1 },
      B2: { total: 0, accuracyRollMiss: 0, rimOrWallCollision: 0 },
    },
    matchQc: {
      passed: true,
      status: 'PASS',
      failureCount: 0,
      failures: [],
      areaCoverage: {
        BLUE: {
          'zone.mid none 1': { pieces: 14, share: 0.7, policyBots: 1, captured: 10, visited: true },
          'zone.home own 1': { pieces: 6, share: 0.3, policyBots: 1, captured: 4, visited: true },
        },
        RED: {
          'zone.mid none 1': { pieces: 10, share: 1.0, policyBots: 1, captured: 8, visited: true },
        },
      },
    },
    soloCycleReport: {
      botId: 'B1',
      mode: 'physics3d',
      durationS: 166.0,
      passed: false,
      stages: [
        { stage: 'acquire', status: 'ok', count: 10, timeS: 12.5, failureCodes: [], rootHints: [], sampleTimestampsS: [2.0] },
        { stage: 'deliver', status: 'failed', count: 0, timeS: 5.0, failureCodes: ['shot_occluded_by_obstacle'], rootHints: ['Clear obstacle'], sampleTimestampsS: [18.0] },
      ],
      failureCodes: ['shot_occluded_by_obstacle'],
      rootHints: ['Clear obstacle'],
      summary: {},
    },
  }, null, 'B1');
  assert.equal(diagM2.pitchText, '18.4° (18.4° max)');
  assert.equal(diagM2.shotText, '46 / 50 scored (roll 3, rim 1)');
  assert.equal(diagM2.qcPassed, true);
  assert.equal(diagM2.qcText, 'PASS · 2 area(s) tracked');
  assert.equal(diagM2.soloStages.length, 2);
  assert.equal(diagM2.soloStages[1].status, 'failed');

  // Placer robot (B2) with 0 ranged shots and 12 placed still reports "12 placed", never "0 / 0 scored"
  const diagPlacer = formatDiagnosticTelemetry({
    shotCounts: { B2: 12 },
    placedCounts: { B2: 12 },
    openingPassages: { B2: 0 },
    missedShots: { B2: { total: 0, accuracyRollMiss: 0, rimOrWallCollision: 0 } },
  }, null, 'B2');
  assert.equal(diagPlacer.shotText, '12 placed');
});

test('3D replay UI renders Ranking Points, active bonus RP pills, climb badges, delivery routes, and keeps falsy zero liftExtM', () => {
  // Catches missing RP/climb/route DOM hooks or helper breakage in templates/concept-replay.
  for (const id of ['blue-rp', 'red-rp', 'bonus-rp-bar', 'climb-badge', 'climb-row', 'climb-telemetry', 'routes-row', 'routes-telemetry', 'referee-routes-group', 'referee-routes']) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing id="${id}"`);
  }
  // Failing control: falsy 0 liftExtM must NOT fallback via || to 0.20 / 0.35 when hook is retracted.
  assert.match(js, /st\.liftExtM \?\?/);

  new Function(js)();
  const { lookupRankingPointsTimeline, formatClimbBadges, formatDeliveryRoutesSummary } = globalThis.__conceptReplayHelpers;
  const rp = lookupRankingPointsTimeline([
    { t: 0, blueRp: 0, redRp: 0, blueBonusRp: [], redBonusRp: [] },
    { t: 160, blueRp: 4, redRp: 1, blueBonusRp: ['award.bonus-a', 'award.bonus-b'], redBonusRp: [] },
  ], 162, {});
  assert.equal(rp.blueRp, 4);
  assert.equal(rp.redRp, 1);
  assert.deepEqual(rp.blueBonusRp, ['award.bonus-a', 'award.bonus-b']);
  assert.equal(lookupRankingPointsTimeline(null, 10, {}), null);

  assert.deepEqual(formatClimbBadges([
    { period: 'AUTO', levelRank: 1 },
    { period: 'TELEOP', levelRank: 3 },
  ]), ['Auto L1', 'Teleop L3']);
  const routeTxt = formatDeliveryRoutesSummary({
    deliveryRoutes: { ALLOWED: { 'route.feed': 4 }, UNRESOLVED: {}, VIOLATION: {} },
    bankedCounts: { B1: 6 },
    humanShots: 5,
    humanScored: 3,
  }, 'B1');
  assert.match(routeTxt, /ALLOWED: route\.feed \(4\)/);
  assert.match(routeTxt, /banked 6/);
  assert.match(routeTxt, /human 3\/5/);
});

test('3D replay UI groups run selector by study (<optgroup>) and defaults to first Solo Bot Baseline run', () => {
  // Catches flat ungrouped dropdowns and defaulting to an opportunity-study run when ?run= is omitted.
  new Function(js)();
  const { buildRunSelectHtml, pickDefaultRunIndex, formatRunOptionLabel } = globalThis.__conceptReplayHelpers;

  const mixedRuns = [
    { id: 'route-a-s1', studyId: 'feed-routes', solo: true, title: '#1 a [feed] (seed 1, 210-0)', score: { blue: 210, red: 0 } },
    { id: 'win-a-s1', studyId: 'scoring-windows-rp', title: '#1 a [win] (seed 1, 300-200)', score: { blue: 300, red: 200 } },
    { id: 'solo-alpha-s1', studyId: 'solo-scoring', solo: true, title: '#1 alpha [solo] (seed 1, 320-0)', score: { blue: 320, red: 0 } },
    { id: 'alpha-s2', studyId: 'ranking', title: '#1 alpha (seed 2, 250-180)', score: { blue: 265, red: 190 } },
  ];

  const groupedHtml = buildRunSelectHtml(mixedRuns);
  assert.match(groupedHtml, /<optgroup label="Solo Bot Baseline \(1\)">/);
  assert.match(groupedHtml, /<optgroup label="Alliance Tournament \(6-Bot\) \(1\)">/);
  assert.match(groupedHtml, /<optgroup label="Study: Feed Routes \(1\)">/);
  assert.match(groupedHtml, /<optgroup label="Study: Scoring Windows RP \(1\)">/);
  // Solo Bot Baseline appears before Alliance Tournament, which appears before targeted studies
  assert.ok(groupedHtml.indexOf('Solo Bot Baseline') < groupedHtml.indexOf('Alliance Tournament (6-Bot)'));
  assert.ok(groupedHtml.indexOf('Alliance Tournament (6-Bot)') < groupedHtml.indexOf('Study: Feed Routes'));
  // Original manifest indices preserved in option values & stale title scores normalized
  assert.match(groupedHtml, /<option value="2">#1 alpha \[solo\] \(seed 1, 320–0\)<\/option>/);
  assert.match(groupedHtml, /<option value="3">#1 alpha \(seed 2, 265–190\)<\/option>/);
  assert.equal(formatRunOptionLabel(mixedRuns[3]), '#1 alpha (seed 2, 265–190)');

  // Failing control: pickDefaultRunIndex must select index 2 (Solo Bot Baseline), NOT index 0 (feed-routes)
  assert.equal(pickDefaultRunIndex(mixedRuns), 2);
  assert.equal(pickDefaultRunIndex([mixedRuns[0], mixedRuns[3]]), 1);

  // Single-group manifest omits redundant <optgroup>
  const singleGroupHtml = buildRunSelectHtml([mixedRuns[3]]);
  assert.doesNotMatch(singleGroupHtml, /<optgroup/);
  assert.match(singleGroupHtml, /<option value="0">/);
});

test('3D orbit uses 38-deg perspective (converging down-field sidelines), Overhead stays orthographic, and picking ray inverts projection', async () => {
  await import('../templates/concept-replay/replay.js');
  const { buildViewMatrix, projectWorldToScreenPct, screenPointToWorldRay } = globalThis.__conceptReplayHelpers;
  assert.equal(typeof buildViewMatrix, 'function');
  assert.equal(typeof projectWorldToScreenPct, 'function');

  const bounds = { cx: 0, cy: 0, hx: 8.6, hy: 4.4 };
  // Looking over an alliance wall along +X (azimuth = pi => eye at -X looking toward +X)
  const shoulderCam = { azimuth: Math.PI, elevation: 0.25, zoom: 1.0, panX: 0, panY: 0, overhead: false };
  const viewPersp = buildViewMatrix(1200, 600, shoulderCam, bounds);
  const nearL = projectWorldToScreenPct(viewPersp, [-6, -4, 0]);
  const nearR = projectWorldToScreenPct(viewPersp, [-6, 4, 0]);
  const farL = projectWorldToScreenPct(viewPersp, [6, -4, 0]);
  const farR = projectWorldToScreenPct(viewPersp, [6, 4, 0]);
  assert.ok(nearL && nearR && farL && farR, 'all four arena corners must project in front of the camera');
  const nearSpan = Math.abs(nearR[0] - nearL[0]);
  const farSpan = Math.abs(farR[0] - farL[0]);
  assert.ok(farSpan < nearSpan * 0.75, `perspective must converge down-field sidelines (farSpan=${farSpan.toFixed(2)} vs nearSpan=${nearSpan.toFixed(2)})`);

  // Overhead mode stays strictly orthographic: equal width at opposite ends of the field
  const overCam = { azimuth: -Math.PI / 2, elevation: Math.PI / 2, zoom: 1.0, panX: 0, panY: 0, overhead: true };
  const viewOrtho = buildViewMatrix(1200, 600, overCam, bounds);
  const oNearL = projectWorldToScreenPct(viewOrtho, [-6, -4, 0]);
  const oNearR = projectWorldToScreenPct(viewOrtho, [-6, 4, 0]);
  const oFarL = projectWorldToScreenPct(viewOrtho, [6, -4, 0]);
  const oFarR = projectWorldToScreenPct(viewOrtho, [6, 4, 0]);
  assert.ok(Math.abs(Math.abs(oFarR[1] - oFarL[1]) - Math.abs(oNearR[1] - oNearL[1])) < 1e-6, 'overhead view must preserve constant orthographic scale');

  // Off-center perspective picking ray must invert buildViewMatrix exactly
  const ndcX = 0.35, ndcY = -0.22;
  const ray = screenPointToWorldRay(ndcX, ndcY, shoulderCam, bounds, 1200, 600);
  const sFloor = -ray.origin[2] / ray.dir[2];
  assert.ok(sFloor > 0, 'tilted perspective ray must intersect floor in front of eye');
  const hitPt = [ray.origin[0] + sFloor * ray.dir[0], ray.origin[1] + sFloor * ray.dir[1], 0];
  const reproj = projectWorldToScreenPct(viewPersp, hitPt);
  assert.ok(reproj, 'floor hit point must reproject in front of eye');
  assert.ok(Math.abs(reproj[0] - (50 + 50 * ndcX)) < 1e-4, `reprojected X mismatch: ${reproj[0]} vs ${50 + 50 * ndcX}`);
  assert.ok(Math.abs(reproj[1] - (50 - 50 * ndcY)) < 1e-4, `reprojected Y mismatch: ${reproj[1]} vs ${50 - 50 * ndcY}`);
});

test('decodeTraceBytes handles raw gzip, pre-decoded JSON, and rejects corrupt gzip; fetchTraceWithFallback falls back to .trace.json', async () => {
  // Catches double-decompression, missing 0x1f 0x8b sniffing, or broken .trace.json fallback on static hosts.
  const { gzipSync } = await import('node:zlib');
  await import('../templates/concept-replay/replay.js');
  const { decodeTraceBytes, fetchTraceWithFallback } = globalThis.__conceptReplayHelpers;

  const sample = { schema: 'agent-frc/concept-match@2', frames: [{ t: 0, x: 1.5 }], summary: { blueMatchPoints: 42 } };
  const rawBytes = new TextEncoder().encode(JSON.stringify(sample));
  const gzBytes = new Uint8Array(gzipSync(rawBytes, { level: 6 }));
  assert.equal(gzBytes[0], 0x1f);
  assert.equal(gzBytes[1], 0x8b);

  // Raw gzipped bytes (static hosting like GitHub Pages / showcase-serve)
  assert.deepEqual(await decodeTraceBytes(gzBytes), sample);
  // Pre-decoded plain JSON bytes (proxy/server with Content-Encoding: gzip)
  assert.deepEqual(await decodeTraceBytes(rawBytes), sample);
  // Negative control: corrupt gzip bytes must reject cleanly
  await assert.rejects(() => decodeTraceBytes(new Uint8Array([0x1f, 0x8b, 0x00, 0x00])));

  // fetchTraceWithFallback: 404 on .trace.json.gz falls back to plain .trace.json
  const origFetch = globalThis.fetch;
  try {
    const requested = [];
    globalThis.fetch = async url => {
      requested.push(String(url));
      if (String(url).endsWith('run-a.trace.json.gz')) return new Response('missing', { status: 404 });
      if (String(url).endsWith('run-a.trace.json')) return new Response(rawBytes, { status: 200 });
      return new Response('missing', { status: 404 });
    };
    const fb = await fetchTraceWithFallback('run-a.trace.json.gz');
    assert.equal(fb.ok, true);
    assert.equal(fb.path, 'run-a.trace.json');
    assert.deepEqual(await decodeTraceBytes(fb.bytes), sample);
    assert.equal(requested.length, 2);

    // Negative control: both missing returns ok:false status:404
    const miss = await fetchTraceWithFallback('nope.trace.json.gz');
    assert.equal(miss.ok, false);
    assert.equal(miss.status, 404);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('computeTimeScaledSegments and buildCreditWindowSegments scale playhead blocks proportionally to elapsed time', async () => {
  // Catches equal-width CSS phase blocks misaligning with the #timeline playhead or failing to render alternating scoring windows.
  await import('../templates/concept-replay/replay.js');
  const { computeTimeScaledSegments, buildCreditWindowSegments } = globalThis.__conceptReplayHelpers;

  const phases = [
    { id: 'period.opening', label: 'Opening', start: 0, end: 20, control: 'AUTONOMOUS' },
    { id: 'period.pause', label: 'Pause', start: 20, end: 23, control: 'NO_CONTROL' },
    { id: 'period.main', label: 'Main', start: 23, end: 163, control: 'DRIVER_OPERATED' },
    { id: 'period.closing', label: 'Closing', start: 163, end: 166, control: 'ASSESS' },
  ];
  const scaled = computeTimeScaledSegments(phases, 166);
  assert.equal(scaled.length, 4);
  assert.ok(Math.abs(scaled[0].widthPct - (20 / 166) * 100) < 1e-4);
  assert.ok(Math.abs(scaled[1].widthPct - (3 / 166) * 100) < 1e-4);
  assert.ok(Math.abs(scaled[2].widthPct - (140 / 166) * 100) < 1e-4);
  assert.ok(Math.abs(scaled[3].widthPct - (3 / 166) * 100) < 1e-4);
  const sumPct = scaled.reduce((acc, s) => acc + s.widthPct, 0);
  assert.ok(Math.abs(sumPct - 100) < 1e-4, `expected 100% total width, got ${sumPct}`);
  // Failing control: 3s pause/closing slivers must NOT be equal-width 25% blocks and must classify as sliver
  assert.equal(scaled[1].density, 'sliver');
  assert.equal(scaled[2].density, 'full');
  assert.equal(scaled[3].density, 'sliver');
  assert.ok(scaled[2].widthPct > scaled[1].widthPct * 40, 'main phase must scale proportionally wider than 3s pause');

  // Interior gap filling when segments leave an uncovered interval
  const withGap = computeTimeScaledSegments([
    { id: 'a', label: 'A', start: 0, end: 10 },
    { id: 'b', label: 'B', start: 20, end: 40 },
  ], 40);
  assert.equal(withGap.length, 3);
  assert.equal(withGap[1].isGap, true);
  assert.equal(withGap[1].widthPct, 25);

  // Failing control: empty activeCreditWindows (unwindowed game) returns [] so sub-track stays hidden
  assert.deepEqual(buildCreditWindowSegments([], 158), []);

  // Alternating windows produce BOTH / RED / BLUE / GAP segments summing to 100%
  const windows = [
    { period: 'period.opening', alliance: 'BLUE', start: 0, end: 20, eligible: true },
    { period: 'period.opening', alliance: 'RED', start: 0, end: 20, eligible: true },
    { period: 'period.window-1', alliance: 'BLUE', start: 23, end: 48, eligible: false },
    { period: 'period.window-1', alliance: 'RED', start: 23, end: 48, eligible: true },
    { period: 'period.window-2', alliance: 'BLUE', start: 48, end: 73, eligible: true },
    { period: 'period.window-2', alliance: 'RED', start: 48, end: 73, eligible: false },
    { period: 'period.closing', alliance: 'BLUE', start: 73, end: 100, eligible: true },
    { period: 'period.closing', alliance: 'RED', start: 73, end: 100, eligible: true },
  ];
  const wSegs = buildCreditWindowSegments(windows, 103);
  assert.deepEqual(wSegs.map(s => (s.isGap ? 'GAP' : s.activeSide)), ['BOTH', 'GAP', 'RED', 'BLUE', 'BOTH', 'GAP']);
  const wSum = wSegs.reduce((acc, s) => acc + s.widthPct, 0);
  assert.ok(Math.abs(wSum - 100) < 1e-4, `expected 100% total window track width, got ${wSum}`);

  // Template markup & CSS wiring checks
  assert.match(html, /id="credit-windows"[^>]*hidden/);
  assert.match(css, /\.phases,\s*\n?\.credit-windows\s*\{[^}]*display:\s*flex/s);
});
