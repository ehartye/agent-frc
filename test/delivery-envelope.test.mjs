/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEnvelopeModel } from '../scripts/delivery-envelope.mjs';

// Every fixture here is invented. mm, kg, seconds and degrees; z up; gravity 9.80665 m/s². Speeds are m/s, energy J.
// Every test runs the engine as a page does: rebuilt from its text alone, with no module scope.
const model = new Function('return ' + createEnvelopeModel.toString())()();
const rad = d => d * Math.PI / 180;
const close = (actual, expected, tolerance, what) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} differs from ${expected} by more than ${tolerance}`);

// Hulls: rings of points about the body z axis, [radius, height] per ring.
const revolve = (rings, n = 72) => rings.flatMap(([r, h]) => Array.from({length:n}, (_, i) =>
  [r * Math.cos(2 * Math.PI * i / n), r * Math.sin(2 * Math.PI * i / n), h]));
const sphereHull = r => [[0, 0, r], [0, 0, -r], ...revolve(Array.from({length:35}, (_, i) =>
  [r * Math.sin(Math.PI * (i + 1) / 36), r * Math.cos(Math.PI * (i + 1) / 36)]), 24)];
const cylinderHull = (r, height) => revolve([[r, height / 2], [r, -height / 2]]);
const torusHull = (outer, tube) => revolve(Array.from({length:24}, (_, i) =>
  [outer - tube + tube * Math.cos(2 * Math.PI * i / 24), tube * Math.sin(2 * Math.PI * i / 24)]));
const boxAt = (lo, hi) => [lo[0], hi[0]].flatMap(x => [lo[1], hi[1]].flatMap(y => [lo[2], hi[2]].map(z => [x, y, z])));
const boxHull = (x, y, z) => boxAt([-x / 2, -y / 2, -z / 2], [x / 2, y / 2, z / 2]);

const upright = [{name:'upright', axisBody:[0, 0, 1]}];
const piece = (hullMm, more = {}) => ({orientations:upright, hullMm, massKg:{min:0.2, max:0.25}, deformable:false,
  sizeToleranceMm:{minus:0, plus:0}, ...more});
const ball = (r, more) => piece(sphereHull(r), more);
const rectangle = (w, h) => ({polygon:[[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]});
// The in-plane axes arrive with the plane: u level and v rising for a wall, u along field x for a level opening.
const plane = (originMm, [a, b, c]) => {
  const flat = Math.hypot(a, b), [x, y] = flat ? [-b / flat, a / flat] : [1, 0];
  return {originMm, normal:[a, b, c], uAxis:[x, y, 0], vAxis:[-c * y, c * x, a * y - b * x]};
};
// A wall opening a piece enters travelling along +x, centred at [6000, 3000, z].
const wall = (z, outline, more = {}) => ({passThrough:{opening:{plane:plane([6000, 3000, z], [1, 0, 0]), outline, ...more},
  direction:'with-normal'}});
// A level opening a piece falls through.
const level = (z, outline, more = {}) => ({passThrough:{opening:{plane:plane([4000, 3000, z], [0, 0, 1]), outline, ...more},
  direction:'against-normal'}});
const block = (x0, x1, y0 = 0, y1 = 6000) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const game = (p, condition, {target = {}, zones = [], limits = {}, obstacles = []} = {}) => ({
  pieces:{p}, targets:{t:{pieces:['p'], condition, ...target}},
  releaseZones:zones.map((polygonMm, i) => ({id:'z' + i, polygonMm, targets:'all'})),
  field:{boundaryMm:block(0, 8000), obstaclesMm:obstacles}, limits:{maxHeightMm:1200, maxExtensionMm:300, ...limits}});
// The engine is a pure function of its input, so an input several tests share is computed once.
const computed = new Map();
const run = (...args) => {
  const g = game(...args), key = JSON.stringify(g);
  if (!computed.has(key)) computed.set(key, model.envelope(g));
  return computed.get(key);
};
const only = (...args) => { const r = run(...args).results; assert.equal(r.length, 1); return r[0]; };
const at = (bands, bearing) => bands.find(b => b.bearingDeg === bearing);

test('placeable: the height limit applies to the piece centre, less the piece extent below it', () => {
  // Catches: a target out of reach called placeable, or the piece extent ignored. A 60 mm tall cylinder sits
  // 30 mm below its centre, so a release at a 1200 mm limit has its centre at 1170 mm or lower.
  const p = piece(cylinderHull(100, 60)), above = bottom => wall(bottom + 100, rectangle(500, 200));
  assert.equal(only(p, above(800)).placeable.value, true);
  // The lowest centre in an opening is its lower edge + 30 mm.
  assert.equal(only(p, above(1139)).placeable.value, true);   // 1169 mm
  const high = only(p, above(1141)).placeable;                // 1171 mm: above 1170 but below 1200, so the extent decides
  assert.equal(high.value, false);
  assert.match(high.reason, /height/);
  close(only(p, above(1139)).releaseHeightMm.place.minMm, 1169, 0.01, 'band');
  assert.equal(only(p, above(1139)).releaseHeightMm.place.maxMm, 1170);
  // The centre is the body origin: a hull 20 mm higher about it reaches 10 mm below.
  assert.equal(only(piece(cylinderHull(100, 60).map(([x, y, z]) => [x, y, z + 20])), above(800)).extentBelowMm, 10);
});

test('placeable: reach is the zone edge plus the extension limit', () => {
  // Catches: reach measured from the field or the robot centre instead of the zone edge.
  const p = piece(cylinderHull(100, 60)), c = wall(900, rectangle(500, 200)), zones = [block(1000, 5600)]; // 400 mm short
  const value = limits => only(p, c, {zones, limits}).placeable.value;
  assert.equal(value({maxExtensionMm:401}), true);
  assert.equal(value({maxExtensionMm:399}), false);
  assert.match(only(p, c, {zones, limits:{maxExtensionMm:399}}).placeable.reason, /reach|extension/);
  // Controls: no zone lets the robot stand anywhere on the field, and an obstacle pushes it back.
  assert.equal(only(p, c, {limits:{maxExtensionMm:1}}).placeable.value, true);
  const obstacles = [{polygonMm:block(5500, 6500, 2000, 4000)}];
  assert.equal(only(p, c, {obstacles, limits:{maxExtensionMm:499}}).placeable.value, false);
  // The opening's plan line is 500 mm inside the obstacle's near face.
  assert.equal(only(p, c, {obstacles, limits:{maxExtensionMm:501}}).placeable.value, true);
  assert.equal(only(p, c, {obstacles:[{...obstacles[0], lowerMm:600}], limits:{maxExtensionMm:1}}).placeable.value, true);
  // A zone for another target does not count.
  const g = game(p, c, {limits:{maxExtensionMm:1}});
  g.releaseZones = [{id:'other', polygonMm:block(0, 100), targets:['elsewhere']}];
  assert.equal(model.envelope(g).results[0].placeable.value, true);
});

test('null limits are unresolved with a reason, and only where the answer depends on them', () => {
  // Catches: a missing limit read as zero or as no limit, and a computable answer hedged.
  const p = piece(cylinderHull(100, 60)), c = wall(900, rectangle(500, 200)), zones = [block(1000, 5600)];
  const noHeight = only(p, c, {zones, limits:{maxHeightMm:null, maxExtensionMm:500}});
  assert.equal(noHeight.placeable.value, 'unresolved');
  assert.match(noHeight.placeable.reason, /maxHeightMm/);
  assert.equal(noHeight.standOff.status, 'unresolved');
  assert.match(noHeight.standOff.reason, /maxHeightMm/);
  assert.equal(noHeight.curves.status, 'unresolved');
  const noReach = only(p, c, {zones, limits:{maxExtensionMm:null}});
  assert.equal(noReach.placeable.value, 'unresolved');
  assert.match(noReach.placeable.reason, /maxExtensionMm/);
  assert.equal(noReach.standOff.status, 'unresolved');
  // Controls: the answer does not need the missing limit.
  assert.equal(only(p, c, {zones, limits:{maxHeightMm:null, maxExtensionMm:399}}).placeable.value, false); // out of reach at any height
  assert.equal(only(p, wall(2000, rectangle(500, 200)), {zones, limits:{maxExtensionMm:null}}).placeable.value, false); // too high at any reach
  assert.equal(only(p, c, {limits:{maxExtensionMm:null}}).placeable.value, true); // the robot can stand right there
  assert.equal(noHeight.entryAngle.status, 'admitted'); // the window needs no limit
  const noCap = only(p, c, {target:{maxEntrySpeedMps:{value:null}}});
  assert.equal(noCap.standOff.status, 'unresolved');
  assert.match(noCap.standOff.reason, /maxEntrySpeedMps/);
});

test('an opening tilted 14° under a roof caps the descent near 14°', () => {
  // Catches: a window that ignores the plane tilt. Along +x the plane falls 14°, and a piece enters from below it.
  const tilted = deg => ({passThrough:{direction:'with-normal', opening:{outline:rectangle(2000, 2000),
    plane:plane([6000, 3000, 1800], [Math.sin(rad(deg)), 0, Math.cos(rad(deg))])}}});
  const window = only(ball(10), tilted(14)).entryAngle;
  // The sphere's shadow on the plane is 20 mm / sin(14° - descent) long and must fit in 2000 mm: 13.43°.
  close(window.straightOn.maxDeg, 14 - Math.asin(20 / 2000) * 180 / Math.PI, 0.05, 'descent cap');
  assert.equal(window.straightOn.bearingDeg, 0);
  assert.ok(window.minDeg < -60, 'steep ascending entries are admitted');
  // Controls: tilting the opening further raises the cap, and a bigger piece is capped lower.
  assert.ok(only(ball(10), tilted(24)).entryAngle.straightOn.maxDeg > 23);
  close(only(ball(100), tilted(14)).entryAngle.straightOn.maxDeg, 14 - Math.asin(200 / 2000) * 180 / Math.PI, 0.05, 'bigger piece');
});

test('a top-entry opening requires descent, and a release cannot rise through it from below', () => {
  // Catches: the crossing direction ignored, and an arc that passes up through the opening it must fall into.
  const p = ball(100), r = only(p, level(1500, {circle:{radiusMm:500}}));
  close(r.entryAngle.minDeg, Math.asin(100 / 500) * 180 / Math.PI, 0.1, 'shallowest descent'); // the shadow is 100/sin(descent) long
  assert.equal(r.entryAngle.maxDeg, 90);
  assert.ok(r.standOff.minMm >= 600, 'the piece rises clear of the rim: ' + r.standOff.minMm);
  // Controls: the same opening entered from below needs ascent; a release above the rim may stand closer.
  const up = level(1500, {circle:{radiusMm:500}});
  up.passThrough.direction = 'with-normal';
  assert.ok(only(p, up).entryAngle.maxDeg < 0);
  assert.ok(only(p, level(800, {circle:{radiusMm:500}})).standOff.minMm < 600);
});

test('a torus passes edge-on where it cannot pass flat', () => {
  // Catches: orientation dropped, so a piece is a ball of its largest radius. The slot is 500 wide and 120 high.
  const ring = {...piece(torusHull(180, 25)), orientations:[{name:'edge-on', axisBody:[0, 0, 1]}, {name:'flat', axisBody:[1, 0, 0]}]};
  const find = (r, name) => r.results.find(x => x.orientation === name);
  const slot = run(ring, wall(900, rectangle(500, 120)));
  assert.equal(find(slot, 'edge-on').entryAngle.status, 'admitted');
  assert.equal(find(slot, 'flat').entryAngle.status, 'none');
  assert.equal(find(slot, 'flat').delivery, 'infeasible');
  assert.match(find(slot, 'flat').entryAngle.reason, /fit/);
  // Control: an opening bigger than the ring admits it flat.
  assert.equal(find(run(ring, wall(900, rectangle(500, 500))), 'flat').entryAngle.status, 'admitted');
  // The target's orientation modifier drops the others.
  assert.deepEqual(run(ring, wall(900, rectangle(500, 500)), {target:{orientation:['edge-on']}}).results.map(r => r.orientation), ['edge-on']);
});

test('the roll about the vertical is free: the worst roll decides', () => {
  // Catches: a long piece passed because it happens to be drawn end-on.
  const bar = {...piece(boxHull(300, 60, 60)), orientations:[{name:'lying', axisBody:[0, 0, 1]}, {name:'standing', axisBody:[1, 0, 0]}]};
  const slot = run(bar, wall(900, rectangle(200, 100))).results;
  assert.equal(slot.find(r => r.orientation === 'lying').entryAngle.status, 'none'); // 60 wide end-on, 306 at the worst roll
  close(slot.find(r => r.orientation === 'lying').roll.growthMm, Math.hypot(150, 30) - 30, 0.1, 'what the roll adds to the half width');
  // Controls: the same bar fits a wider slot, and an axisymmetric piece gains nothing.
  assert.equal(run(bar, wall(900, rectangle(400, 100))).results.find(r => r.orientation === 'lying').entryAngle.status, 'admitted');
  assert.ok(only(piece(cylinderHull(100, 60)), wall(900, rectangle(500, 200))).roll.growthMm < 1);
});

test('the lowest hull point, not the centre, must clear the lip', () => {
  // Catches: a centre that clears while the lower edge hits. The opening is 400 high and the ball 200 across.
  const r = lipMm => only(ball(100), wall(900, rectangle(800, 400), {lipMm})).entryAngle;
  assert.equal(r(250).status, 'none');      // 150 mm above the lip: a centre clears it by up to 150, its lowest point cannot
  assert.equal(r(150).status, 'admitted');  // 250 mm above the lip
  // Control: a point-sized piece, which is the centre alone, clears the same lip.
  assert.equal(only(ball(1), wall(900, rectangle(800, 400), {lipMm:250})).entryAngle.status, 'admitted');
  // The lip raises the lowest admitted centre: lower edge 700 + lip 150 + radius 100.
  close(only(ball(100), wall(900, rectangle(800, 400), {lipMm:150})).placeable.lowestCentreMm, 950, 0.5, 'lowest centre');
  // A level rim is cleared all the way round: an arc through it must be steeper.
  const rim = lipMm => only(ball(100), level(900, {circle:{radiusMm:300}}, {lipMm})).entryAngle.minDeg;
  assert.ok(rim(300) > rim(0) + 5, `${rim(300)} vs ${rim(0)}`);
});

test('tolerances: plus through an opening, minus for a bore over a post', () => {
  // Catches: the nominal size, or the favourable end of the tolerance, used for clearance.
  const open = tolerance => only(ball(100, {sizeToleranceMm:tolerance}), wall(900, {circle:{radiusMm:105}})).entryAngle.status;
  assert.equal(open({minus:0, plus:8}), 'admitted');   // 208 in 210
  assert.equal(open({minus:0, plus:12}), 'none');      // 212 in 210
  assert.equal(open({minus:12, plus:8}), 'admitted');  // control: the minus side does not matter here
  const ring = tolerance => only(piece(torusHull(150, 50), {bore:{diameterMm:100, axisBody:[0, 0, 1]}, sizeToleranceMm:tolerance}),
    {contains:{element:{}, hullMm:revolve([[47, 0], [47, 500]]).map(([x, y, z]) => [x + 4000, y + 3000, z])}});
  assert.equal(ring({minus:4, plus:0}).placeable.value, true);   // 96 over 94
  assert.equal(ring({minus:8, plus:0}).placeable.value, false);  // 92 over 94
  assert.equal(ring({minus:8, plus:0}).delivery, 'infeasible');
  assert.equal(ring({minus:4, plus:40}).placeable.value, true);  // control: the plus side does not matter here
});

test('a deformable piece is never infeasible: it carries assumesRigid', () => {
  // Catches: a foam piece ruled out because its rigid outline is too big.
  const tight = deformable => only(ball(100, {deformable}), wall(900, {circle:{radiusMm:95}}));
  const soft = tight(true), hard = tight(false);
  assert.equal(soft.assumesRigid, true);
  assert.equal(soft.delivery, 'unresolved');
  assert.equal(soft.entryAngle.status, 'unresolved');
  assert.equal(soft.placeable.value, 'unresolved');
  assert.equal(soft.standOff.status, 'unresolved');
  assert.match(soft.entryAngle.reason, /deformable/);
  assert.equal(JSON.stringify(soft).includes('infeasible'), false);
  // Controls: a rigid piece of that size is infeasible; a soft piece that fits still says what was assumed.
  assert.equal(hard.assumesRigid, undefined);
  assert.equal(hard.delivery, 'infeasible');
  const fits = only(ball(90, {deformable:true}), wall(900, {circle:{radiusMm:95}}));
  assert.equal(fits.assumesRigid, true);
  assert.equal(fits.entryAngle.status, 'admitted');
  // A bore too small for the post.
  const ring = only(piece(torusHull(150, 50), {deformable:true, bore:{diameterMm:100, axisBody:[0, 0, 1]}}),
    {contains:{element:{}, hullMm:revolve([[60, 0], [60, 500]]).map(([x, y, z]) => [x + 4000, y + 3000, z])}});
  assert.equal(ring.delivery, 'unresolved');
  assert.equal(ring.assumesRigid, true);
});

// The piece can be released only with its centre at 100 mm: its extent below the centre, and the 200 mm limit less it.
const floorOnly = {limits:{maxHeightMm:200, maxExtensionMm:0}, zones:[block(0, 5950)]};
const cell = (curves, entryDeg, distanceMm, series) => {
  const e = curves.entries.find(x => x.entryDeg === entryDeg), i = e ? e.distancesMm.indexOf(distanceMm) : -1;
  assert.ok(i >= 0, `no cell at ${entryDeg}° and ${distanceMm} mm`);
  return Object.fromEntries(Object.entries(series(e)).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v[i]]));
};

test('a hand-computed drag-free point, with ½mv² at both mass bounds', () => {
  // Catches: wrong gravity, a wrong arc or a wrong unit. Entering level (0°) at 1100 mm from a centre at 100 mm, 3000 mm
  // away: the piece rises 1 m, so vx² = g·3²/(2·1) = 44.129925; exit slope 2·1/3; v² = 44.129925·13/9 = 63.743225.
  const r = only(ball(100), wall(1100, rectangle(220, 220)), floorOnly), c = cell(r.curves, 0, 3000, e => e.dragFree);
  close(c.exitMps, 7.98394, 0.0005, 'exit speed');
  close(c.entryMps, 6.64304, 0.0005, 'entry speed');
  close(c.exitDeg, Math.atan(2 / 3) * 180 / Math.PI, 0.01, 'exit elevation');
  close(c.energyMinJ, 6.37432, 0.001, 'energy of the lightest piece');
  close(c.energyMaxJ, 7.96790, 0.001, 'energy of the heaviest piece');
  assert.equal(c.releaseMm, 100);
  close(c.minApexMm, 1100, 0.5, 'apex');
  // Control: another distance does not give the same numbers.
  assert.ok(Math.abs(cell(r.curves, 0, 2000, e => e.dragFree).exitMps - 7.98394) > 0.1);
});

test('the required speed is the least over the release heights, and the apex the lowest', () => {
  // Catches: one fixed release height presented as the requirement. Sweep the heights independently.
  const r = only(ball(100), wall(1100, rectangle(220, 220)), {zones:[block(0, 5950)], limits:{maxExtensionMm:0}});
  const c = cell(r.curves, 20, 3000, e => e.dragFree), T = Math.tan(rad(20));
  let best = Infinity, apex = Infinity;
  for (let z = 0.1; z <= 1.1 + 1e-9; z += 0.001) { // metres; centre heights 100 mm to 1200 - 100 mm
    const y = 3 * T + 1.1 - z, vx2 = 9.80665 * 9 / (2 * y), slope = 2 * y / 3 - T;
    best = Math.min(best, Math.sqrt(vx2 * (1 + slope * slope)));
    apex = Math.min(apex, slope > 0 ? z + vx2 * slope * slope / (2 * 9.80665) : z);
  }
  close(c.exitMps, best, 0.001, 'least exit speed');
  close(c.minApexMm, apex * 1000, 2, 'lowest apex');
  assert.ok(best < cell(only(ball(100), wall(1100, rectangle(220, 220)), floorOnly).curves, 20, 3000, e => e.dragFree).exitMps - 0.1);
});

test('drag: Cd 0 equals drag-free, a bracket raises the speed, and a flown arc arrives where it says', () => {
  // Catches: a drag term with the wrong sign, size or units, and an unconverged integration.
  const light = ball(100, {massKg:{min:0.2, max:0.25}, dragCd:{min:0, max:0.5}, referenceAreaMm2:Math.PI * 1e4});
  const r = only(light, wall(1100, rectangle(220, 220)), floorOnly), [none, half] = [0, 1];
  const free = cell(r.curves, 10, 4000, e => e.dragFree);
  const zero = cell(r.curves, 10, 4000, e => e.drag[none]);
  for (const key of ['exitMinMps', 'exitMaxMps']) close(zero[key], free.exitMps, 1e-3, key);
  const dragged = cell(r.curves, 10, 4000, e => e.drag[half]);
  assert.equal(r.curves.entries[0].drag[half].cd, 0.5);
  assert.ok(dragged.exitMinMps > free.exitMps * 1.05, `${dragged.exitMinMps} vs ${free.exitMps}`);
  assert.ok(dragged.exitMaxMps > dragged.exitMinMps, 'the lighter piece needs more speed');
  close(dragged.energyMinJ, Math.min(0.5 * 0.2 * dragged.exitMaxMps ** 2, 0.5 * 0.25 * dragged.exitMinMps ** 2), 0.005, 'energy');
  close(dragged.energyMaxJ, Math.max(0.5 * 0.2 * dragged.exitMaxMps ** 2, 0.5 * 0.25 * dragged.exitMinMps ** 2), 0.005, 'energy');
  // Fly the answer forward in time with an independent integrator.
  const fly = (speed, elevationDeg, cd, mass) => {
    const k = 0.5 * 1.225 * cd * Math.PI * 0.01 / mass, dt = 1e-4;
    let x = 0, z = free.releaseMm / 1000, vx = speed * Math.cos(rad(elevationDeg)), vz = speed * Math.sin(rad(elevationDeg));
    const a = (u, w) => { const v = Math.hypot(u, w); return [-k * v * u, -9.80665 - k * v * w]; };
    while (x < 4) {
      const [ax, az] = a(vx, vz), [bx, bz] = a(vx + ax * dt / 2, vz + az * dt / 2);
      x += (vx + ax * dt / 2) * dt; z += (vz + az * dt / 2) * dt; vx += bx * dt; vz += bz * dt;
    }
    return {z, descent:Math.atan2(-vz, vx) * 180 / Math.PI};
  };
  const arrived = fly(dragged.exitMaxMps, dragged.exitMaxDeg, 0.5, 0.2);
  close(arrived.z * 1000, 1100, 3, 'arrival height');
  close(arrived.descent, 10, 0.2, 'arrival descent');
  // Control: the drag-free answer, flown with drag, falls short.
  assert.ok(fly(free.exitMps, free.exitDeg, 0.5, 0.2).z < 1.05);
  assert.ok(r.curves.dragIntegration.maxStepMm <= 250);
  assert.ok(r.curves.dragIntegration.exitSpeedErrorMps < 0.001);
  // Without a bracket there is no drag curve; with one but no reference area it says why.
  assert.equal(only(ball(100), wall(1100, rectangle(220, 220)), floorOnly).curves.entries[0].drag, undefined);
  assert.match(only(ball(100, {dragCd:{min:0.4, max:0.6}}), wall(1100, rectangle(220, 220)), floorOnly).curves.dragUnresolved, /referenceAreaMm2/);
});

test('the stand-off range is bounded by the release zone plus reach, and by the field', () => {
  // Catches: distances a robot may not release from. The zone spans x 1000–3000 and the reach is 300.
  const p = ball(100), c = wall(1100, rectangle(400, 400));
  const r = only(p, c, {zones:[block(1000, 3000)]}).standOff;
  const [ahead] = at(r.byBearing, 0).rangesMm;
  close(ahead[0], 6000 - 3300, 1, 'nearest');
  close(ahead[1], 6000 - 700, 1, 'farthest');
  assert.equal(r.boundedBy.min, 'legal release area');
  // Controls: without the zone the field bounds it, and a zone to one side leaves no straight-on release.
  close(at(only(p, c).standOff.byBearing, 0).rangesMm.at(-1)[1], 6000, 1, 'field end');
  const side = only(p, c, {zones:[block(1000, 3000, 5000, 6000)]}).standOff;
  assert.equal(at(side.byBearing, 0), undefined);
  assert.ok(side.byBearing.length > 0 && side.byBearing.every(b => b.bearingDeg < 0));
});

test('the entry angles and whole-piece clearance bound the nearest stand-off', () => {
  // Catches: a steep lob through a narrow slot, where the piece is still below the opening as its leading edge arrives.
  // Centre 100 → 1100 mm, ball radius 100 in a 240 mm slot: with drop κs² over s = 100 mm and e = 240 - 200/cos, the
  // nearest D solves e·D²/100² = D·tan + 1000 + e/2, least at 5° of ascent: 498.7 mm.
  const nearest = h => only(ball(100), wall(1100, rectangle(800, h)), floorOnly).standOff;
  close(at(nearest(240).byBearing, 0).rangesMm[0][0], 498.7, 5, 'nearest straight on');
  assert.equal(nearest(240).boundedBy.min, 'entry angles and clearance');
  // Control: a taller slot lets the robot stand closer.
  assert.ok(at(nearest(600).byBearing, 0).rangesMm[0][0] < 300);
});

test('maxEntrySpeedMps caps the arrival speed and so the farthest stand-off', () => {
  // Catches: a target that bounces pieces out reported reachable from any distance. The least arrival speed to a point
  // b = 1 m above the release is v² = g(√(b²+D²) - b); at 6 m/s D = √((36/g + 1)² - 1) = 4.563 m.
  const target = {maxEntrySpeedMps:{value:6, label:'assumed', basis:'invented'}};
  const c = wall(1100, {circle:{radiusMm:131}}), capped = only(ball(100), c, {...floorOnly, target});
  close(at(capped.standOff.byBearing, 0).rangesMm.at(-1)[1], 4563, 60, 'farthest');
  assert.equal(capped.standOff.boundedBy.max, 'entry speed cap');
  const speeds = capped.curves.entries.flatMap(e => e.dragFree.entryMps).filter(v => v !== null);
  assert.ok(speeds.length > 100 && speeds.every(v => v <= 6.0005));
  // Control: without the cap the zone bounds it.
  const free = only(ball(100), c, floorOnly);
  close(at(free.standOff.byBearing, 0).rangesMm.at(-1)[1], 6000, 1, 'uncapped');
  assert.ok(free.curves.entries.flatMap(e => e.dragFree.entryMps).some(v => v > 6.1));
});

test('restIn: placeable, a height band and a falling-entry window', () => {
  // Catches: a bin reported by its floor instead of the rim a piece must pass over.
  const bin = top => ({restIn:{volume:{}, hullMm:boxAt([3600, 2600, 0], [4400, 3400, top])}});
  const r = only(ball(100), bin(1000));
  assert.equal(r.placeable.value, true);
  assert.equal(r.releaseHeightMm.place.minMm, 1000);
  assert.equal(r.releaseHeightMm.place.maxMm, 1100);
  assert.ok(r.entryAngle.minDeg > 0);
  assert.equal(r.standOff.status, 'bounded');
  // Controls: a rim over the limit is not placeable but can be launched into; a narrow bin admits nothing.
  assert.equal(only(ball(100), bin(1500)).placeable.value, false);
  assert.equal(only(ball(100), bin(1500)).delivery, 'launch');
  assert.equal(only(ball(100), {restIn:{volume:{}, hullMm:boxAt([3950, 2600, 0], [4050, 3400, 500])}}).delivery, 'infeasible');
  // The library grows a hull outward; the growth must not let a piece in. The ball is 200 mm and the hull 201 mm wide.
  const snug = grown => only(ball(100), {restIn:{volume:{}, hullMm:boxAt([3899.5, 2600, 0], [4100.5, 3400, 500]), hullToleranceMm:grown}});
  assert.equal(snug(0).delivery, 'place');
  assert.equal(snug(1).delivery, 'infeasible');
});

test('supportedBy: placeable and a height band from the surface', () => {
  // Catches: the surface height used for the piece centre. The centre rests 30 mm above the surface.
  const shelf = top => ({supportedBy:{surface:{}, hullMm:boxAt([3600, 2600, top - 20], [4400, 3400, top])}});
  const r = only(piece(cylinderHull(100, 60)), shelf(1100));
  assert.equal(r.placeable.value, true);           // 1130 ≤ 1170
  assert.equal(r.releaseHeightMm.place.minMm, 1130);
  assert.ok(r.entryAngle.minDeg > 0, 'it must be falling to land');
  assert.equal(only(piece(cylinderHull(100, 60)), shelf(1145)).placeable.value, false); // control: 1175 > 1170
});

test('contains: the bore goes over the element, aligned to it, with a falling-entry window', () => {
  // Catches: a ring called placed on a post its bore is not facing, and a shallow arc that clips the post.
  const post = hull => ({contains:{element:{}, hullMm:hull.map(([x, y, z]) => [x + 4000, y + 3000, z])}});
  const ring = axisBody => ({...piece(torusHull(180, 30), {bore:{diameterMm:240, axisBody:[0, 0, 1]}}), orientations:[{name:'o', axisBody}]});
  const upright = post(revolve([[20, 0], [20, 800]])), r = only(ring([0, 0, 1]), upright);
  assert.equal(r.placeable.value, true);
  // The post top stays inside the bore while a 60 mm thick ring falls past it: tan(descent) ≥ 60/(240 - 40).
  close(r.entryAngle.minDeg, Math.atan(60 / 200) * 180 / Math.PI, 0.1, 'shallowest descent');
  // A horizontal peg takes the ring with its bore level, and not the other way round.
  const peg = post(revolve([[20, -200], [20, 200]]).map(([x, y, z]) => [z, x, y + 800]));
  assert.equal(only(ring([1, 0, 0]), peg).placeable.value, true);
  assert.equal(only(ring([1, 0, 0]), peg).entryAngle.status, 'unresolved');
  assert.equal(only(ring([0, 0, 1]), peg).placeable.value, false);
  // Control: a piece with no bore cannot contain anything.
  assert.equal(only(ball(100), upright).delivery, 'infeasible');
});

test('a condition that cannot be assessed is unresolved, with a reason', () => {
  // Catches: a silent false, or a throw that loses the rest of the report.
  const p = ball(100);
  const pointed = only(p, {restIn:{volume:{}, hullMm:[[3500, 3000, 0], [4500, 2500, 0], [4500, 3500, 0], [4000, 3000, 900]]}});
  const concave = only(p, wall(900, {polygon:[[-400, -400], [400, -400], [400, 400], [0, 0], [-400, 400]]}));
  const unknown = only(p, {balancedOn:{}});
  for (const r of [pointed, concave, unknown]) {
    assert.equal(r.delivery, 'unresolved');
    assert.equal(r.placeable.value, 'unresolved');
    assert.equal(r.standOff.status, 'unresolved');
    assert.ok(r.placeable.reason.length > 10);
  }
  assert.match(pointed.placeable.reason, /level top/);
  assert.match(concave.placeable.reason, /convex/);
  const none = run(p, wall(900, rectangle(500, 500)), {target:{orientation:['sideways']}}).results;
  assert.equal(none.length, 1);
  assert.match(none[0].placeable.reason, /orientation/);
  // Control: a malformed input is an error, not an unresolved result.
  assert.throws(() => run({...p, hullMm:[]}, wall(900, rectangle(500, 500))), /hullMm/);
  assert.throws(() => run(p, wall(900, rectangle(500, 500)), {target:{pieces:['ghost']}}), /ghost/);
});

test('the report names its schema, grids, roll treatment and stated limits, and is plain JSON', () => {
  // Catches: a report that hides what it leaves out.
  const report = run(ball(100), wall(1100, rectangle(400, 400)));
  assert.equal(report.schema, 'agent-frc/delivery-envelope@1');
  const limits = report.statedLimits.join(' ');
  for (const phrase of [/no spin/i, /no lift/i, /no accuracy/i, /collision/i, /assumed drag/i, /roll/i, /restIn target is judged by its level top.*filled from the side is not represented/i,
    /exit speeds are not capped.*beyond any real launcher/i, /stand-off range is drag-free/i, /concave opening and a condition after passThrough are not assessed/i,
    /a piece's tilt is fixed in flight and doesn't follow its path/i,
    /at tilt 0 a bore slanted to its named axis is judged over a post's middle.*a tall slanted post can read placeable too easily/i]) assert.match(limits, phrase);
  assert.deepEqual(Object.keys(report.grid), ['entryStepDeg', 'distanceStepMm', 'bearingStepDeg', 'releaseHeight', 'curveEntryStepDeg', 'curveDistanceStepMm']);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report); // no NaN, Infinity or undefined
});

test('entry(): the same geometry answers one arrival, for consumers with their own arcs', () => {
  // Catches: a consumer that must guess at the window. The slot is 240 mm for a 200 mm ball.
  const e = model.entry(game(ball(100), wall(1100, rectangle(800, 240))), 't', 'p', 'upright');
  const [aim] = e.admits(0, 0, 6);
  aim.pointMm.forEach((v, i) => close(v, [6000, 3000, 1100][i], 0.01, 'aim'));
  assert.deepEqual(e.admits(0, 45, 6), []);   // too steep
  assert.deepEqual(e.admits(0, 0, 0.5), []);  // the path curves too much over the ball
  assert.deepEqual(e.admits(180, 0, 6), []);  // from behind
});

test('every admitted arrival, flown along its parabola at every roll, stays inside a tilted opening', () => {
  // Catches: any error in the shadow, the aim, the curvature or the roll that lets part of a piece hit the opening.
  // An irregular piece, an irregular five-sided opening that leans back 35°, and a check that shares none of the code.
  const hull = [[90, 10, -20], [-60, 70, 35], [-80, -30, -55], [20, -85, 15], [35, 60, 60], [-10, -20, 75], [5, 25, -80]];
  const lean = rad(35), n = [Math.cos(lean), 0, Math.sin(lean)], u = [0, 1, 0], v = [-Math.sin(lean), 0, Math.cos(lean)];
  const outline = [[-260, -180], [230, -200], [290, 60], [40, 260], [-250, 130]];
  const open = {passThrough:{opening:{plane:plane([6000, 3000, 1500], n), outline:{polygon:outline}}, direction:'with-normal'}};
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  // How far any hull point crosses outside the outline when the centre crosses at aim (positive is outside).
  const breach = (aim, bearing, entry, mps, tilt = 0) => {
    const c = Math.cos(rad(bearing)), s = Math.sin(rad(bearing)), T = Math.tan(rad(entry)), k = 9806.65 / (2 * (mps * 1000) ** 2);
    // The body axis leans back by the tilt in the plane of flight; fore is the body's own way forward, across is level.
    const lc = Math.cos(rad(tilt)), ls = Math.sin(rad(tilt)), fore = [c * lc, s * lc, ls], across = [-s, c, 0], axis = [-c * ls, -s * ls, lc];
    let worst = -Infinity;
    for (let roll = 0; roll < 360; roll += 15) for (const [x, y, z] of hull) {
      const f = x * Math.cos(rad(roll)) - y * Math.sin(rad(roll)), l = x * Math.sin(rad(roll)) + y * Math.cos(rad(roll));
      const o = [0, 1, 2].map(i => f * fore[i] + l * across[i] + z * axis[i]);
      // Distance from the plane after a horizontal run q past the aim: a + b·q - κ·n_z·q².
      const a = dot(o, n), b = c * n[0] + s * n[1] - T * n[2], d = -k * n[2], root = Math.sqrt(b * b - 4 * a * d);
      const q = -2 * a / (b + Math.sign(b) * root); // the crossing nearest the aim
      const at = [aim[0] + o[0] + q * c - 6000, aim[1] + o[1] + q * s - 3000, aim[2] + o[2] - T * q - k * q * q - 1500];
      const p = [dot(at, u), dot(at, v)];
      outline.forEach((f, i) => {
        const g = outline[(i + 1) % outline.length], l = Math.hypot(g[0] - f[0], g[1] - f[1]);
        worst = Math.max(worst, ((g[1] - f[1]) * (p[0] - f[0]) - (g[0] - f[0]) * (p[1] - f[1])) / l);
      });
    }
    return worst;
  };
  let flown = 0, nearest = -Infinity;
  for (const tiltDeg of [0, 25, -50]) {
    const e = model.entry(game({...piece(hull), orientations:[{name:'o', axisBody:[0, 0, 1], tiltDeg}]}, open), 't', 'p', 'o');
    for (let bearing = -60; bearing <= 60; bearing += 10) for (let entry = -80; entry <= 50; entry += 5) for (const mps of [0.8, 1.5, 3, 8]) {
      for (const {pointMm} of e.admits(bearing, entry, mps)) { flown++; nearest = Math.max(nearest, breach(pointMm, bearing, entry, mps, tiltDeg)); }
    }
  }
  assert.ok(flown > 1500, 'arrivals flown: ' + flown);
  assert.ok(nearest <= 0.01, 'a point crosses outside by ' + nearest);
  assert.ok(nearest > -5, 'the clearance is not merely generous: ' + nearest);
  // Control: the same check sees an arrival that does hit.
  assert.ok(breach([6000, 3000 + 250, 1500], 0, 0, 8) > 20);
});

const margin = (answer, limit, value, tolerance, unit = 'mm') => {
  assert.equal(answer.margin?.limit, limit);
  assert.equal(answer.margin.unit, unit);
  close(answer.margin.value, value, tolerance, limit + ' margin');
};

test('placeable carries the signed margin to the nearest limit: height, extension or fit', () => {
  // Catches: a margin with the wrong sign, from a limit that did not decide, or given for an unknown limit.
  // A 60 mm high cylinder 200 across; its centre may rise to 1170 mm; the lowest centre is the lower edge + 30 mm.
  const p = piece(cylinderHull(100, 60)), far = {maxExtensionMm:5000}, zones = [block(1000, 5600)]; // the zone ends 400 mm short
  const above = bottom => wall(bottom + 400, rectangle(1600, 800));                                 // 370 mm to spare each way
  margin(only(p, above(1100), {limits:far}).placeable, 'height', 40, 0.1);
  margin(only(p, above(1145), {limits:far}).placeable, 'height', -5, 0.1);
  margin(only(p, above(300), {zones, limits:{maxExtensionMm:420}}).placeable, 'extension', 20, 0.1);
  margin(only(p, above(300), {zones, limits:{maxExtensionMm:370}}).placeable, 'extension', -30, 0.1);
  margin(only(p, wall(700, rectangle(500, 100)), {limits:far}).placeable, 'fit', 20, 0.1); // 60 in 100: 20 each side
  margin(only(p, wall(700, rectangle(500, 50)), {limits:far}).placeable, 'fit', -5, 0.1);  // 60 in 50
  // Both limits broken: the one furthest out decides.
  const both = only(p, above(1145), {zones, limits:{maxExtensionMm:370}}).placeable;
  margin(both, 'extension', -30, 0.1);
  assert.match(both.reason, /400 mm from a legal stand/);
  assert.match(both.reason, /height limit/);
  assert.doesNotMatch(only(p, above(1100), {zones, limits:{maxExtensionMm:370}}).placeable.reason, /height limit/);
  // Controls: an unknown limit has no margin, and a known one beside it still does.
  assert.equal(only(p, above(300), {limits:{maxHeightMm:null}}).placeable.margin, null);
  margin(only(p, above(1100), {limits:{maxExtensionMm:null}}).placeable, 'height', 40, 0.1);
  margin(only(p, above(300), {zones, limits:{maxHeightMm:null, maxExtensionMm:370}}).placeable, 'extension', -30, 0.1);
});

test('the entry window carries the signed fit margin of the best way in', () => {
  // Catches: a yes by a hair and a no by a hair that look like any other. Each side of the piece, tolerance included.
  const round = plus => only(ball(100, {sizeToleranceMm:{minus:0, plus}}), wall(900, {circle:{radiusMm:105}})).entryAngle;
  margin(round(8), 'fit', 1, 0.1);    // 208 in 210
  margin(round(12), 'fit', -1, 0.1);  // 212 in 210
  const ring = minus => only(piece(torusHull(150, 50), {bore:{diameterMm:100, axisBody:[0, 0, 1]}, sizeToleranceMm:{minus, plus:0}}),
    {contains:{element:{}, hullMm:revolve([[47, 0], [47, 500]]).map(([x, y, z]) => [x + 4000, y + 3000, z])}});
  margin(ring(4).entryAngle, 'fit', 1, 0.1);   // 96 over 94
  margin(ring(8).entryAngle, 'fit', -1, 0.1);  // 92 over 94
  margin(ring(8).placeable, 'fit', -1, 0.1);
  // Controls: an answer that is not yes or no has no margin, and neither has a piece with no bore at all.
  const soft = only(ball(100, {deformable:true}), wall(900, {circle:{radiusMm:95}}));
  assert.deepEqual([soft.entryAngle.margin, soft.placeable.margin, soft.standOff.margin], [null, null, null]);
  assert.equal(only(ball(100), {balancedOn:{}}).entryAngle.margin, null);
  assert.equal(only(ball(100), {contains:{element:{}, hullMm:boxAt([0, 0, 0], [20, 20, 20])}}).entryAngle.margin, null);
});

test('a window narrower than one entry step is found, not dropped', () => {
  // Catches: a fit that lies between the grid angles reported as no fit. A flattened ball through a snug leaning slot
  // passes best at an angle that is neither on the grid nor along the normal; find it here by brute force.
  const lean = rad(33.8), n = [Math.cos(lean), 0, Math.sin(lean)], v = [-Math.sin(lean), 0, Math.cos(lean)];
  let least = Infinity, best;
  for (let a = -80; a <= 50; a += 0.001) {
    const d = [Math.cos(rad(a)), 0, -Math.sin(rad(a))], dn = n[0] * d[0] + n[2] * d[2], k = (v[0] * d[0] + v[2] * d[2]) / dn;
    if (dn < 0.05) continue;
    const size = 2 * Math.hypot(60 * (v[2] - k * n[2]), 120 * (v[0] - k * n[0])); // half height 60, radius 120
    if (size < least) { least = size; best = a; }
  }
  assert.ok(Math.abs(best - Math.round(best)) > 0.4 && Math.abs(best + 33.8) > 1, 'the fixture is off the grid and the normal: ' + best);
  const slot = h => ({passThrough:{direction:'with-normal', opening:{plane:plane([6000, 3000, 1500], n), outline:rectangle(240.02, h)}}});
  const p = piece(revolve(Array.from({length:721}, (_, i) => [120 * Math.sin(Math.PI * i / 720), 60 * Math.cos(Math.PI * i / 720)]), 4));
  const narrow = only(p, slot(least + 0.01)).entryAngle;
  assert.equal(narrow.status, 'admitted');
  assert.ok(narrow.maxDeg - narrow.minDeg < 1 && Math.floor(narrow.minDeg) === Math.floor(narrow.maxDeg), `between grid angles: ${narrow.minDeg} to ${narrow.maxDeg}`);
  close((narrow.minDeg + narrow.maxDeg) / 2, best, 0.2, 'where it passes');
  margin(narrow, 'fit', 0.005, 0.002);
  // Controls: a slot that is too small by as little is not, and a bigger one is wide.
  assert.equal(only(p, slot(least - 0.02)).entryAngle.status, 'none');
  margin(only(p, slot(least - 0.02)).entryAngle, 'fit', -0.01, 0.002);
  const wide = only(p, slot(least + 40)).entryAngle;
  assert.ok(wide.maxDeg - wide.minDeg > 5);
});

test('the stand-off answer carries the signed margin to the limit that decided it', () => {
  // Catches: a no with no measure of how far off, and a speed margin given as a distance.
  const c = wall(1100, rectangle(262, 262)), flat = {maxHeightMm:200, maxExtensionMm:0};
  // Released at 100 mm from 5000 mm or more, the least arrival speed 1 m up is √(g(√26 - 1)) = 6.3402 m/s.
  const capped = value => only(ball(100), c, {limits:flat, zones:[block(0, 1000)], target:{maxEntrySpeedMps:{value}}}).standOff;
  assert.equal(capped(6).status, 'none');
  margin(capped(6), 'entry speed cap', 6 - 6.3402, 0.005, 'm/s');
  assert.equal(capped(7).status, 'bounded');
  margin(capped(7), 'entry speed cap', 7 - 6.3402, 0.005, 'm/s');
  // One narrow strip straight ahead: the release area could lose its 200 mm before nothing is left.
  margin(only(ball(100), c, {limits:flat, zones:[block(1000, 1200, 2990, 3010)]}).standOff, 'legal release area', 200, 2);
  // A zone behind the wall: 700 mm past the reach, and further by the nearest stand-off.
  const behind = only(ball(100), wall(1100, rectangle(800, 600)), {limits:{maxHeightMm:200}, zones:[block(7000, 8000)]}).standOff;
  assert.equal(behind.status, 'none');
  assert.equal(behind.margin.limit, 'legal release area');
  assert.ok(behind.margin.value < -700 && behind.margin.value > -1100, 'behind: ' + behind.margin.value);
  // A piece that does not fit under the height limit: its centre may rise to 50 mm and cannot be lower than 100.
  margin(only(ball(100), c, {limits:{maxHeightMm:150}}).standOff, 'height', -50, 0.1);
  // An opening entered from below, 50 mm under the lowest a centre can be.
  const low = level(50, rectangle(1000, 1000));
  low.passThrough.direction = 'with-normal';
  margin(only(ball(100), low).standOff, 'entry angles and clearance', -50, 1);
  // Control: an unresolved stand-off has none.
  assert.equal(only(ball(100), c, {limits:{maxHeightMm:null}}).standOff.margin, null);
  assert.equal(only(ball(100, {deformable:true}), c, {limits:{maxHeightMm:150}}).standOff.margin, null);
});

test('entry().margin: how far one arrival is inside or outside the opening', () => {
  // Catches: a consumer that can tell only yes from no, so a hair too tight looks like a wall.
  const e = model.entry(game(ball(100), wall(1100, rectangle(800, 240))), 't', 'p', 'upright');
  close(e.margin(0, 0, 50), 20, 0.1, 'straight in');                     // 200 in 240, nearly straight
  close(e.margin(0, 45, 50), 120 - 100 * Math.SQRT2, 0.1, 'too steep');  // the shadow is 100/cos45 high
  // At 0.5 m/s the path drops κ·100² = 196 mm over the ball's radius; half of it comes off each side.
  close(e.margin(0, 0, 0.5), 20 - 9806.65 / (2 * 500 ** 2) * 1e4 / 2, 0.5, 'too slow');
  assert.equal(e.margin(180, 0, 50), null); // from behind there is no distance to give
  for (const [b, a, mps] of [[0, 0, 6], [0, 30, 6], [0, 45, 6], [0, 0, 0.5], [40, 10, 2], [60, -20, 3]]) {
    assert.equal(e.admits(b, a, mps).length > 0, e.margin(b, a, mps) >= 0, 'the margin agrees with admits at ' + [b, a, mps]);
  }
});

test('a cut field corner bounds where the robot may stand and release', () => {
  // Catches: the field read as its bounding rectangle, so a robot stands in a corner that is not there. The corner at
  // [8000, 6000] is cut from [7000, 6000] to [8000, 5000]; the target faces it from 282.8 mm (400/√2) past the cut.
  const cut = [[0, 0], [8000, 0], [8000, 5000], [7000, 6000], [0, 6000]];
  const c = {passThrough:{direction:'with-normal', opening:{plane:plane([7700, 5700, 900], [Math.SQRT1_2, Math.SQRT1_2, 0]), outline:rectangle(600, 600)}}};
  const on = (boundaryMm, maxExtensionMm) => {
    const g = game(ball(100), c, {limits:{maxExtensionMm}});
    g.field.boundaryMm = boundaryMm;
    return model.envelope(g).results[0];
  };
  const past = 400 * Math.SQRT1_2;
  assert.equal(on(cut, 100).placeable.value, false);
  margin(on(cut, 100).placeable, 'extension', 100 - past, 0.1);
  close(at(on(cut, 300).standOff.byBearing, 45).rangesMm[0][0], past, 1, 'nearest release');
  // Controls: on the plain rectangle the robot stands right there; a longer reach crosses the cut.
  assert.equal(on(block(0, 8000), 100).placeable.value, true);
  assert.ok(at(on(block(0, 8000), 300).standOff.byBearing, 45).rangesMm[0][0] < past - 20);
  assert.equal(on(cut, past + 1).placeable.value, true);
});

test('the curves are thinned for output; their ends, the windows, the stand-offs and the margins are not', () => {
  // Catches: a thinned report that drops where a curve ends, changes a value, or takes a range from the output grid.
  // The speed cap ends each entry angle's curve somewhere else, and the zone's edges are on neither grid.
  const g = game(ball(100, {dragCd:{min:0.4, max:0.6}, referenceAreaMm2:31416}), wall(1100, rectangle(262, 262)),
    {zones:[block(130, 5930)], limits:{maxExtensionMm:0}, target:{maxEntrySpeedMps:{value:7}}});
  const full = model.envelope(g, {output:{entryDeg:1, distanceMm:100}}).results[0];
  const ends = list => [list[0], list.at(-1)], cells = r => r.curves.entries.reduce((n, e) => n + e.distancesMm.length, 0);
  const compare = (thin, entryDeg, distanceMm) => {
    const {curves:a, ...rest} = thin, {curves:b, ...all} = full;
    assert.deepEqual(rest, all); // windows, heights, stand-offs, margins
    assert.deepEqual(ends(a.entries.map(e => e.entryDeg)), ends(b.entries.map(e => e.entryDeg)));
    for (const e of a.entries.slice(1, -1)) assert.equal(Math.abs(e.entryDeg % entryDeg), 0);
    for (const e of a.entries) {
      const whole = b.entries.find(x => x.entryDeg === e.entryDeg);
      assert.deepEqual(ends(e.distancesMm), ends(whole.distancesMm), 'ends at ' + e.entryDeg);
      for (const d of e.distancesMm.slice(1, -1)) assert.equal(d % distanceMm, 0);
      for (const series of [x => x.dragFree, x => x.drag[1]]) for (const key of Object.keys(series(whole)).filter(k => k !== 'cd')) {
        assert.equal(series(e)[key].length, e.distancesMm.length);
        e.distancesMm.forEach((d, i) => { const j = whole.distancesMm.indexOf(d); if (j >= 0) assert.equal(series(e)[key][i], series(whole)[key][j]); });
      }
    }
  };
  const thin = model.envelope(g).results[0];
  compare(thin, 5, 250);
  compare(model.envelope(g, {output:{entryDeg:30, distanceMm:2000}}).results[0], 30, 2000); // a control: coarser still
  // Controls: it is thinner, the full one is not, and the ends really are off both grids and differ between angles.
  assert.ok(cells(thin) * 8 < cells(full), `${cells(thin)} of ${cells(full)}`);
  assert.ok(full.curves.entries.slice(1, -1).some(e => e.entryDeg % 5 !== 0));
  assert.ok(new Set(full.curves.entries.map(e => e.distancesMm.at(-1))).size > 5);
  assert.ok(thin.curves.entries.some(e => e.distancesMm[0] % 250 !== 0 && e.distancesMm.at(-1) % 250 !== 0));
});

const tilted = (p, tiltDeg) => ({...p, orientations:[{name:'o', axisBody:[0, 0, 1], ...(tiltDeg === undefined ? {} : {tiltDeg})}]});

test('no tilt is tilt 0, for every kind of condition', () => {
  // Catches: a default other than 0, or a tilt path that shifts the answers already relied on.
  const ring = piece(torusHull(150, 25), {bore:{diameterMm:250, axisBody:[0, 0, 1]}});
  const bin = boxAt([3600, 2600, 0], [4400, 3400, 700]), post = revolve([[20, 0], [20, 800]]).map(([x, y, z]) => [x + 4000, y + 3000, z]);
  const circle = level(900, {circle:{radiusMm:400}}); // at a tilt: 'the tilt turns with the bearing'
  assert.deepEqual(only(tilted(ring, 0), circle), only(tilted(ring), circle));
  for (const c of [wall(1100, rectangle(600, 400), {lipMm:30}), level(900, rectangle(800, 800)), {restIn:{volume:{}, hullMm:bin}},
    {supportedBy:{surface:{}, hullMm:bin}}, {contains:{element:{}, hullMm:post}}]) {
    assert.deepEqual(only(tilted(ring, 0), c), only(tilted(ring), c));
    assert.equal(only(tilted(ring), c).tiltDeg, 0);
    assert.notDeepEqual(only(tilted(ring, 10), c), {...only(tilted(ring), c), tiltDeg:10}); // control: a tilt changes them
  }
  for (const bad of [91, -91, NaN, '5']) assert.throws(() => only(tilted(ring, bad), wall(1100, rectangle(600, 400))), /tiltDeg/);
});

test('a flat ring fits a low slot sloped like its plane at the matching tilt, and not at the opposite one', () => {
  // Catches: a tilt ignored, or leaned the wrong way. The slot is square to a path rising 30° and 54 mm high; the ring is
  // 50 thick. Level, its shadow on the slot is 50/cos30 = 57.7 high; nose up 30° it is 50; nose down 30° it is 100.
  const ring = piece(torusHull(180, 25)), n = [Math.cos(rad(30)), 0, Math.sin(rad(30))];
  const slot = (h, normal = n) => ({passThrough:{direction:'with-normal', opening:{plane:plane([6000, 3000, 1500], normal), outline:rectangle(500, h)}}});
  const entry = (tiltDeg, h = 54) => only(tilted(ring, tiltDeg), slot(h)).entryAngle;
  assert.equal(entry(0).status, 'none');
  margin(entry(0), 'fit', (54 - 50 / Math.cos(rad(30))) / 2, 0.1);
  assert.equal(entry(30).status, 'admitted');
  margin(entry(30), 'fit', 2, 0.1);
  assert.ok(entry(30).straightOn.minDeg < -30 && entry(30).straightOn.maxDeg > -30, 'it rises along its own plane');
  assert.equal(entry(-30).status, 'none');
  margin(entry(-30), 'fit', (54 - 100) / 2, 0.2);
  assert.equal(entry(0, 60).status, 'admitted'); // control: a slot higher than the level ring's shadow takes it level
});

test('the tilt turns with the bearing', () => {
  // Catches: a tilt fixed to a field direction. The same slot turned 90° takes the same ring, arriving along +y.
  const ring = piece(torusHull(180, 25)), c = Math.cos(rad(30)), s = Math.sin(rad(30));
  const entry = (normal, tiltDeg) => only(tilted(ring, tiltDeg), {passThrough:{direction:'with-normal',
    opening:{plane:plane([4000, 4500, 1500], normal), outline:rectangle(500, 54)}}}).entryAngle;
  const [x, y, back] = [entry([c, 0, s], 30), entry([0, c, s], 30), entry([-c, 0, s], 30)];
  assert.deepEqual([x, y, back].map(e => e.straightOn?.bearingDeg), [0, 90, 180]);
  for (const e of [y, back]) for (const key of ['minDeg', 'maxDeg']) close(e.straightOn[key], x.straightOn[key], 0.02, key);
  // A long piece held off its middle and leaned hangs to one side of its aim, whichever way it comes from. Dropped straight
  // down, its shadow is 2·(200·sin45 + 50·cos45) long with its middle 180·sin45 off, so the centre may be as far as
  // 250 - 176.8 + 127.3 = 200.5 mm to the side of the hole's middle, 799.5 mm from a robot 1000 mm away on that side.
  const off = tilted(piece(cylinderHull(50, 400).map(([x, y, z]) => [x, y, z + 180])), 45);
  const reach = zone => only(off, level(700, {circle:{radiusMm:250}}), {zones:[zone]}).placeable.reachNeededMm;
  close(reach(block(0, 3000)), 799.5, 15, 'reach to the near side');
  // Control: the opposite lean misses in every direction.
  for (const n of [[c, 0, s], [0, c, s], [-c, 0, s]]) assert.equal(entry(n, -30).status, 'none');
});

test('the extent below and above grows with the tilt, and the height limit follows it', () => {
  // Catches: a height limit on the level piece. A cylinder of radius 100 whose ends are 10 below and 50 above its centre
  // leans to 10·cos + 100·sin below and 50·cos + 100·sin above, either way.
  const p = piece(cylinderHull(100, 60).map(([x, y, z]) => [x, y, z + 20])), c = Math.cos(rad(20)), s = Math.sin(rad(20));
  for (const tiltDeg of [20, -20]) {
    const r = only(tilted(p, tiltDeg), wall(700, rectangle(800, 800)));
    close(r.extentBelowMm, 10 * c + 100 * s, 0.01, 'below'); // 43.60
    close(r.extentAboveMm, 50 * c + 100 * s, 0.01, 'above'); // 81.19
    close(r.placeable.centreLimitMm, 1200 - 10 * c - 100 * s, 0.01, 'limit');
    close(r.releaseHeightMm.launch.minMm, 10 * c + 100 * s, 0.01, 'lowest release');
  }
  assert.equal(only(tilted(p, 0), wall(700, rectangle(800, 800))).extentBelowMm, 10); // control
});

test('a leaned piece is as deep along its path as it is leaned', () => {
  // Catches: the level piece's depth used for how far a slow path drops while the piece crosses. A disc 360 across and
  // 50 thick stood on edge, face forward, is 25 half deep; level it is 180. At 0.5 m/s κ is 0.01961 per mm.
  const disc = piece(cylinderHull(180, 50)), k = 9806.65 / (2 * 500 ** 2);
  const spare = tiltDeg => model.entry(game(tilted(disc, tiltDeg), wall(1100, rectangle(800, 800))), 't', 'p', 'o').margin(0, 0, 0.5);
  close(spare(90), 220 - k * 25 ** 2 / 2, 0.5, 'face forward');          // 360 in 800, less half the drop
  close(spare(0), (800 - 50 - k * 180 ** 2) / 2, 0.5, 'level');          // control
});

test('a leaned piece drops into a bin it spans level', () => {
  // Catches: the level shadow used for a drop-in. A disc 360 across and 50 thick leaned 60° is 223 long in plan along its
  // flight, so it drops into a bin 250 wide from the side that leans that way; level it spans it.
  const disc = piece(cylinderHull(180, 50)), bin = {restIn:{volume:{}, hullMm:boxAt([3875, 2700, 0], [4125, 3300, 600])}};
  const leaned = only(tilted(disc, 60), bin);
  assert.equal(leaned.placeable.value, true);
  const bearings = leaned.entryAngle.byBearing.map(b => b.bearingDeg);
  assert.ok(bearings.includes(0) && bearings.includes(180) && !bearings.includes(90), 'along the short side only: ' + bearings);
  assert.equal(only(tilted(disc, 0), bin).delivery, 'infeasible'); // control
});

test('what cannot be assessed at a tilt is unresolved, with a reason', () => {
  // Catches: a guess about a piece that tips or rights itself on contact.
  const ring = piece(torusHull(150, 25), {bore:{diameterMm:250, axisBody:[0, 0, 1]}});
  const shelf = {supportedBy:{surface:{}, hullMm:boxAt([3600, 2600, 680], [4400, 3400, 700])}};
  const rod = lean => ({contains:{element:{}, hullMm:revolve([[20, 0], [20, 800]]).map(([x, y, z]) =>
    [x * Math.cos(rad(lean)) - z * Math.sin(rad(lean)) + 4000, y + 3000, x * Math.sin(rad(lean)) + z * Math.cos(rad(lean))])}});
  for (const c of [shelf, rod(0)]) {
    const r = only(tilted(ring, 35), c);
    assert.deepEqual([r.delivery, r.placeable.value, r.entryAngle.status, r.standOff.status], Array(4).fill('unresolved'));
    assert.match(r.placeable.reason, /tilt/);
  }
  // A bore that the lean stands upright fits the post, but the piece around it is leaned, so only placing is answered.
  const askew = {...piece(torusHull(150, 25), {bore:{diameterMm:250, axisBody:[0, 0, 1]}}),
    orientations:[{name:'o', axisBody:[Math.sin(rad(5)), 0, Math.cos(rad(5))], tiltDeg:5}]};
  const stood = only(askew, rod(0));
  assert.deepEqual([stood.placeable.value, stood.entryAngle.status], [true, 'unresolved']);
  assert.match(stood.entryAngle.reason, /tilt/);
  // Controls: level, both are answered; and a ring leaned like a leaning peg slides straight onto it, over its upper end.
  assert.equal(only(tilted(ring, 0), shelf).placeable.value, true);
  assert.equal(only(tilted(ring, 0), rod(0)).placeable.value, true);
  assert.equal(only(tilted(ring, 35), rod(35)).placeable.value, true);
  close(only(tilted(ring, 35), rod(35)).placeable.lowestCentreMm, 800 * Math.cos(rad(35)), 1, 'the upper end');
  assert.equal(only(tilted(ring, 0), rod(35)).placeable.value, false);
});
