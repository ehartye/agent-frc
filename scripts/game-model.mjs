// The gameModel section of a rules model: the manual's description of the game pieces and scoring targets, in millimetres,
// seconds, kilograms and degrees, in the rehearsal field frame. The design library measures the shapes; this module
// checks the rest and emits the plain numbers the delivery envelope reads.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findLibrary } from './design-audit/generated.mjs';
import { fieldGeometry } from './field-rehearsal-geometry.mjs';
import { designLibrary } from './setup-health.mjs';

const IN_MM = 25.4;
const shapeRoles = {restIn: 'volume', supportedBy: 'surface', contains: 'element'};
const provenance = ['factId', 'label', 'basis'];

const fail = message => { throw Error(message); };
const text = value => typeof value === 'string' && value.trim().length > 0;
const positive = n => Number.isFinite(n) && n > 0;
const isObject = o => o !== null && typeof o === 'object' && !Array.isArray(o);
const isVector = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
const isDirection = v => isVector(v, 3) && Math.hypot(...v) > 1e-9;

// --- Format ---------------------------------------------------------------------------------------------------------

/** An object with every required key, no key outside the two lists, and valid provenance if it carries any. */
function fields(o, at, required, optional = []) {
  if (!isObject(o)) fail(at + ' must be an object with ' + required.join(', ') + '.');
  for (const key of required) if (o[key] === undefined) fail(at + '.' + key + ' is missing.');
  for (const key of Object.keys(o)) if (![...required, ...optional, ...provenance].includes(key)) fail(at + ' has an unknown field ' + JSON.stringify(key) + '.');
  if (provenance.some(key => o[key] !== undefined)) sourced(o, at);
}

/** A value is either read from the manual (factId) or assumed (label and basis), never both. */
function sourced(o, at) {
  const fact = text(o.factId) && o.label === undefined && o.basis === undefined;
  const assumption = o.factId === undefined && o.label === 'assumed' && text(o.basis);
  if (!fact && !assumption) fail(at + ' needs a factId, or label "assumed" with a basis, and not both.');
}

function entries(o, at) {
  if (!isObject(o)) fail(at + ' must be an object keyed by ID.');
  for (const id of Object.keys(o)) if (!text(id) || id !== id.trim() || /[/\u0000-\u001f\u007f]/u.test(id)) {
    fail(at + ' has the ID ' + JSON.stringify(id) + '. Use a name with no slash, control character or space at its ends.');
  }
  return Object.entries(o);
}

/** A shape in the library's grammar. The library checks everything but that it is one. */
function checkShape(shape, at) {
  if (!isObject(shape) || !text(shape.kind)) fail(at + ' needs a shape with a kind, in the design library\'s grammar.');
  if (provenance.some(key => shape[key] !== undefined)) sourced(shape, at);
}

/** A simple polygon: three or more distinct corners, an area, and no two edges that meet except at a shared corner. */
function checkPolygon(points, at) {
  if (!Array.isArray(points) || points.length < 3 || !points.every(p => isVector(p, 2))) fail(at + ' needs three or more [x, y] corners in mm.');
  const n = points.length, turn = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const within = (a, b, p) => Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
  const meet = (a, b, c, d) => {
    const s = [turn(a, b, c), turn(a, b, d), turn(c, d, a), turn(c, d, b)];
    return s[0] !== s[1] && s[2] !== s[3] || !s[0] && within(a, b, c) || !s[1] && within(a, b, d) || !s[2] && within(c, d, a) || !s[3] && within(c, d, b);
  };
  const area = points.reduce((sum, p, i) => { const q = points[(i + 1) % n]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
  if (!(Math.abs(area) > 1e-6)) fail(at + ' encloses no area.');
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n], c = points[(i + 2) % n];
    // Neighbouring edges share a corner; they may not repeat it or fold back on each other.
    const back = !turn(a, b, c) && (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0;
    if (a[0] === b[0] && a[1] === b[1] || back) fail(at + ' repeats a corner or folds back at corner ' + (i + 1) + '.');
    for (let j = i + 2; j < n; j++) if ((j + 1) % n !== i && meet(a, b, points[j], points[(j + 1) % n])) {
      fail(at + ' has edges that cross or touch. List the corners in order around the outline.');
    }
  }
}

function checkPiece(piece, at) {
  fields(piece, at, ['shape', 'sizeToleranceMm', 'massKg', 'material', 'rolls', 'allowedOrientations'], ['wear', 'dragCd', 'referenceAreaMm2']);
  checkShape(piece.shape, at + '.shape');
  sourced(piece.shape, at + '.shape');
  const part = (key, keys, good, needs) => {
    fields(piece[key], at + '.' + key, keys);
    sourced(piece[key], at + '.' + key);
    if (!good(piece[key])) fail(at + '.' + key + ' needs ' + needs + '.');
  };
  const range = o => positive(o.min) && Number.isFinite(o.max) && o.max >= o.min;
  part('sizeToleranceMm', ['minus', 'plus'], o => [o.minus, o.plus].every(v => Number.isFinite(v) && v >= 0), 'minus and plus of zero or more');
  part('massKg', ['min', 'max'], range, '0 < min <= max');
  part('material', ['text', 'deformable'], o => text(o.text) && typeof o.deformable === 'boolean', 'a text and deformable true or false');
  if (piece.wear !== undefined) part('wear', ['text'], o => text(o.text), 'a text');
  if (typeof piece.rolls !== 'boolean') fail(at + '.rolls must be true or false.');
  // In flight axisBody is held vertical, then leaned by tiltDeg (0 when absent) in the vertical plane of flight: fixed in
  // flight, positive nose up.
  const list = piece.allowedOrientations;
  if (!Array.isArray(list) || !list.length || !list.every(o => isObject(o) && text(o.name) && isDirection(o.axisBody) && Object.keys(o).every(key => ['name', 'axisBody', 'tiltDeg'].includes(key))) ||
      new Set(list.map(o => o.name)).size !== list.length) {
    fail(at + '.allowedOrientations needs one or more {name, axisBody: [x, y, z], tiltDeg?} with distinct names and nonzero axes.');
  }
  list.forEach(({tiltDeg}, i) => {
    if (tiltDeg !== undefined && !(Number.isFinite(tiltDeg) && Math.abs(tiltDeg) <= 90)) fail(at + '.allowedOrientations[' + i + '].tiltDeg must be a number of degrees from -90 to 90.');
  });
  if (piece.dragCd !== undefined) {
    part('dragCd', ['min', 'max'], o => Number.isFinite(o.min) && o.min >= 0 && Number.isFinite(o.max) && o.max >= o.min, '0 <= min <= max');
    if (piece.dragCd.label !== 'assumed') fail(at + '.dragCd is always assumed: give it label "assumed" and a basis. A manual states no drag.');
  }
  if ((piece.dragCd === undefined) !== (piece.referenceAreaMm2 === undefined) || piece.referenceAreaMm2 !== undefined && !positive(piece.referenceAreaMm2)) {
    fail(at + '.referenceAreaMm2 must be a positive area given together with dragCd.');
  }
}

function checkCondition(condition, at) {
  const kinds = isObject(condition) ? Object.keys(condition).filter(key => !provenance.includes(key)) : [];
  if (kinds.length !== 1 || kinds[0] !== 'passThrough' && !Object.hasOwn(shapeRoles, kinds[0])) fail(at + ' needs exactly one of passThrough, restIn, supportedBy or contains.');
  fields(condition, at, kinds);
  const [kind] = kinds, body = condition[kind], here = at + '.' + kind;
  if (kind !== 'passThrough') {
    fields(body, here, [shapeRoles[kind]]);
    checkShape(body[shapeRoles[kind]], here + '.' + shapeRoles[kind]);
    return;
  }
  fields(body, here, ['opening', 'direction'], ['then']);
  if (!['with-normal', 'against-normal'].includes(body.direction)) fail(here + '.direction must be "with-normal" or "against-normal".');
  const {opening} = body, hole = here + '.opening';
  fields(opening, hole, ['plane', 'outline'], ['lipMm']);
  fields(opening.plane, hole + '.plane', ['originMm', 'normal']);
  if (!isVector(opening.plane.originMm, 3) || !isDirection(opening.plane.normal)) fail(hole + '.plane needs originMm [x, y, z] and a nonzero normal [x, y, z].');
  const {outline} = opening;
  if (!isObject(outline) || Object.keys(outline).length !== 1) fail(hole + '.outline needs exactly one of polygon or circle.');
  if (outline.polygon !== undefined) checkPolygon(outline.polygon, hole + '.outline.polygon');
  else if (!isObject(outline.circle) || !positive(outline.circle.radiusMm) || Object.keys(outline.circle).length !== 1) {
    fail(hole + '.outline needs a polygon of [u, v] corners, or a circle with a positive radiusMm.');
  }
  if (opening.lipMm !== undefined && !(Number.isFinite(opening.lipMm) && opening.lipMm >= 0)) fail(hole + '.lipMm must be zero or more.');
  if (body.then !== undefined) checkCondition(body.then, here + '.then');
}

function checkTarget(target, at, pieces) {
  fields(target, at, ['pieces', 'pose', 'condition'], ['orientation', 'maxEntrySpeedMps', 'noRobotContact', 'slots']);
  // The target's own source covers everything in it; a value inside may name a closer one.
  sourced(target, at);
  const names = list => Array.isArray(list) && list.length > 0 && list.every(text) && new Set(list).size === list.length;
  if (!names(target.pieces)) fail(at + '.pieces needs a list of distinct piece IDs.');
  for (const id of target.pieces) if (!Object.hasOwn(pieces, id)) fail(at + '.pieces names ' + JSON.stringify(id) + ', which is not in gameModel.pieces.');
  const {pose} = target;
  fields(pose, at + '.pose', ['positionMm'], ['yawDeg', 'pitchDeg', 'rollDeg']);
  if (!isVector(pose.positionMm, 3) || !['yawDeg', 'pitchDeg', 'rollDeg'].every(key => pose[key] === undefined || Number.isFinite(pose[key]))) {
    fail(at + '.pose needs positionMm [x, y, z] on the field and finite yawDeg, pitchDeg and rollDeg where given.');
  }
  checkCondition(target.condition, at + '.condition');
  if (target.orientation !== undefined) {
    if (!names(target.orientation)) fail(at + '.orientation needs a list of distinct orientation names.');
    const known = new Set(target.pieces.flatMap(id => pieces[id].allowedOrientations.map(o => o.name)));
    for (const name of target.orientation) if (!known.has(name)) fail(at + '.orientation names ' + JSON.stringify(name) + ', which none of its pieces allows.');
  }
  if (target.maxEntrySpeedMps !== undefined) {
    fields(target.maxEntrySpeedMps, at + '.maxEntrySpeedMps', ['value']);
    sourced(target.maxEntrySpeedMps, at + '.maxEntrySpeedMps');
    if (!positive(target.maxEntrySpeedMps.value)) fail(at + '.maxEntrySpeedMps needs a positive value.');
  }
  if (target.noRobotContact !== undefined && typeof target.noRobotContact !== 'boolean') fail(at + '.noRobotContact must be true or false.');
  if (target.slots !== undefined) {
    fields(target.slots, at + '.slots', ['count', 'perSlot']);
    if (![target.slots.count, target.slots.perSlot].every(n => Number.isSafeInteger(n) && n > 0)) fail(at + '.slots needs a count and perSlot of one or more.');
  }
}

function checkZone(zone, at, targets, {fieldMm, phases}) {
  fields(zone, at, ['polygonMm', 'targets'], ['phases']);
  sourced(zone, at);
  checkPolygon(zone.polygonMm, at + '.polygonMm');
  if (fieldMm && !zone.polygonMm.every(p => p.every((v, i) => v >= -1e-6 && v <= fieldMm[i] + 1e-6))) fail(at + '.polygonMm leaves the field.');
  if (zone.targets !== 'all') {
    if (!Array.isArray(zone.targets) || !zone.targets.length) fail(at + '.targets needs a list of target IDs, or "all".');
    for (const id of zone.targets) if (!Object.hasOwn(targets, id)) fail(at + '.targets names ' + JSON.stringify(id) + ', which is not in gameModel.targets.');
  }
  if (zone.phases !== undefined) {
    if (!Array.isArray(zone.phases) || !zone.phases.length || !zone.phases.every(text)) fail(at + '.phases needs a list of phase names.');
    for (const name of zone.phases) if (phases && !phases.includes(name)) fail(at + '.phases names ' + JSON.stringify(name) + ', which is not a scoring phase or period.');
  }
}

/**
 * Check the format of a gameModel and return it. The shapes themselves are the library's to check.
 * context {fieldMm: [length, width], phases: [names]} adds the checks that need the rest of the profile.
 */
export function validateGameModel(game, context = {}) {
  fields(game, 'gameModel', ['units', 'pieces', 'targets', 'releaseZones'], ['geometry']);
  if (game.units !== 'mm') fail('gameModel.units must be "mm".');
  const pieces = entries(game.pieces, 'gameModel.pieces');
  if (!pieces.length) fail('gameModel.pieces needs at least one piece.');
  for (const [id, piece] of pieces) checkPiece(piece, 'gameModel.pieces.' + id);
  for (const [id, target] of entries(game.targets, 'gameModel.targets')) checkTarget(target, 'gameModel.targets.' + id, game.pieces);
  for (const [id, zone] of entries(game.releaseZones, 'gameModel.releaseZones')) checkZone(zone, 'gameModel.releaseZones.' + id, game.targets, context);
  if (game.geometry !== undefined) {
    const {libraryVersion, meshing, shapes} = isObject(game.geometry) ? game.geometry : {};
    const good = text(libraryVersion) && isObject(meshing) && isObject(shapes) && Object.values(shapes).every(s => isObject(s) && isObject(s.identity) &&
      isVector(s.centreMm, 3) && Array.isArray(s.hullMm) && s.hullMm.every(p => isVector(p, 3)));
    if (!good) fail('gameModel.geometry is not a geometry record. It is written by rules compile; remove it and compile again.');
  }
  return game;
}

/** Every factId in a profile's gameModel must name a fact in the register. */
export function verifyGameFacts(register, profile) {
  const known = new Set(register.facts.map(fact => fact.id));
  const walk = (value, at) => {
    if (value === null || typeof value !== 'object') return;
    if (text(value.factId) && !known.has(value.factId)) fail(at + ' names fact ' + JSON.stringify(value.factId) + ', which the register does not hold.');
    for (const [key, item] of Object.entries(value)) walk(item, at + '.' + key);
  };
  const {geometry, ...game} = isObject(profile.gameModel) ? profile.gameModel : {};
  walk(game, 'gameModel');
}

// --- Geometry from the design library -------------------------------------------------------------------------------

/** Every shape of the game as [{name, at, shape}]: pieces under their own ID, target shapes under a generated name. */
function gameShapes(game) {
  const plain = ({factId, label, basis, ...shape}) => shape;
  const rows = Object.entries(game.pieces).map(([id, piece]) => ({name: id, at: 'gameModel.pieces.' + id + '.shape', shape: plain(piece.shape)}));
  const add = (condition, name, at) => {
    for (const [kind, role] of Object.entries(shapeRoles)) if (condition[kind]) {
      rows.push({name: name + '/' + role, at: at + '.' + kind + '.' + role, shape: plain(condition[kind][role])});
    }
    if (condition.passThrough?.then) add(condition.passThrough.then, name + '/then', at + '.passThrough.then');
  };
  for (const [id, target] of Object.entries(game.targets)) add(target.condition, 'target/' + id, 'gameModel.targets.' + id + '.condition');
  return rows;
}

const measured = new Map();
const needsLibrary = reason => Error('A gameModel needs the design library, and ' + reason + '. Install or update it in the selected Python, once the owner agrees: ' +
  designLibrary.install + '. PYTHON selects the interpreter; setup:check --task preliminary-design reports what is installed.');

/**
 * Ask the design library for the geometry of every shape in a checked gameModel. Returns the record stored as
 * gameModel.geometry: {libraryVersion, meshing, shapes: {name: numbers}}. The same shapes are measured once per process.
 */
export function computeGameGeometry(game, {python} = {}) {
  const rows = gameShapes(game), block = JSON.stringify({pieces: Object.fromEntries(rows.map(row => [row.name, {shape: row.shape}]))});
  const key = JSON.stringify([python ?? process.env.PYTHON ?? null, block]);
  if (!measured.has(key)) measured.set(key, measure(rows, block, python));
  return structuredClone(measured.get(key));
}

function measure(rows, block, python) {
  const found = findLibrary(python);
  if (!found.python) throw needsLibrary(found.reason);
  const folder = mkdtempSync(path.join(tmpdir(), 'game-geometry-'));
  try {
    const input = path.join(folder, 'pieces.json'), output = path.join(folder, 'geometry.json');
    writeFileSync(input, block, 'utf8');
    const done = spawnSync(found.python, ['-B', '-m', designLibrary.module, 'piece-geometry', input, '--out', output],
      {encoding: 'utf8', timeout: 600000, maxBuffer: 1 << 26, windowsHide: true, env: {...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8'}});
    if (done.status === 2) throw needsLibrary('the one installed is too old: it has no piece-geometry command');
    let record;
    try { record = JSON.parse(readFileSync(output, 'utf8')); } catch {
      fail('The design library wrote no piece geometry (' + (done.error?.message ?? (done.stderr ?? '').trim().split('\n').pop()) + ').');
    }
    const refused = rows.filter(row => record.shapes?.[row.name]?.ok !== true).map(row => {
      const error = record.shapes?.[row.name]?.error;
      return row.at + ' was refused: ' + (error ? error.where + ': ' + error.problem + '. Fix: ' + error.fix : 'the design library reported nothing for it') + '.';
    });
    if (refused.length) fail(refused.join('\n'));
    return {libraryVersion: record.used.library, meshing: record.used.meshing,
      shapes: Object.fromEntries(rows.map(({name}) => { const {ok, ...numbers} = record.shapes[name]; return [name, numbers]; }))};
  } finally { rmSync(folder, {recursive: true, force: true}); }
}

/** Two records of one solid: the same kind, volume and bounds, within the last digits of those figures. */
function sameSolid(a, b) {
  const boxes = [a.boundsMm?.flat(), b.boundsMm.flat()];
  return a.kind === b.kind && Math.abs(a.volumeMm3 - b.volumeMm3) <= Math.max(.002, 1e-6 * b.volumeMm3) &&
    boxes[0]?.length === 6 && boxes[1].every((v, i) => Math.abs(v - boxes[0][i]) <= .0002);
}

/**
 * Check the gameModel of a profile: its format, then its shapes through the library. Stored geometry must be of
 * the shapes as they are now, told by each solid's identity. Returns the geometry: the stored one when it is current.
 *
 * Two limits. Staleness cannot be seen without the library, because the identity is read from the solid the library
 * builds. And the identity is the kind, volume and bounds only, so a change inside them, such as a hole moved within
 * the same solid, is not seen; compiling again always measures the shapes as they are.
 */
export function checkedGeometry(profile) {
  const game = profile.gameModel;
  const phases = [...(profile.scoring?.phases ?? []), ...(profile.rehearsal?.periods ?? [])].map(phase => phase.name);
  validateGameModel(game, {fieldMm: [profile.field.length * IN_MM, profile.field.width * IN_MM], ...(phases.length && {phases})});
  const fresh = computeGameGeometry(game), stored = game.geometry;
  if (!stored) return fresh;
  const stale = [...gameShapes(game).filter(({name}) => !stored.shapes[name] || !sameSolid(stored.shapes[name].identity, fresh.shapes[name].identity)).map(row => row.at),
    ...Object.keys(stored.shapes).filter(name => !fresh.shapes[name])];
  if (stale.length) fail('gameModel.geometry is stale: these shapes are not the ones it was computed from: ' + stale.join(', ') + '. Run rules compile again, or remove game.geometry.');
  return stored;
}

// --- The envelope engine's input ------------------------------------------------------------------------------------

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = v => { const size = Math.hypot(...v); return v.map(x => x / size); };

/** A pose as functions: direction() turns a vector, point() turns and moves one. Roll, then pitch, then yaw, about the field axes. */
function placed({positionMm, yawDeg = 0, pitchDeg = 0, rollDeg = 0}) {
  const [[cy, sy], [cp, sp], [cr, sr]] = [yawDeg, pitchDeg, rollDeg].map(d => [Math.cos(d * Math.PI / 180), Math.sin(d * Math.PI / 180)]);
  const rows = [[cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr], [sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr], [-sp, cp * sr, cp * cr]];
  const direction = v => rows.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
  return {direction, point: p => direction(p).map((v, i) => v + positionMm[i])};
}

/** An opening's in-plane axes in its target's frame: u = z cross normal (x when the normal is vertical), v = normal cross u. */
function planeAxes(normal) {
  const n = unit(normal), level = cross([0, 0, 1], n), uAxis = Math.hypot(...level) > 1e-9 ? unit(level) : [1, 0, 0];
  return {normal: n, uAxis, vAxis: cross(n, uAxis)};
}

/**
 * The numbers the delivery envelope reads, from a compiled profile: pieces about their centre of volume in the body
 * frame, target conditions in the field frame with the pose applied, release zones, the field and the robot limits.
 */
export function normalizeGame(profile) {
  const game = profile.gameModel;
  if (!game) fail('This profile has no gameModel to normalize.');
  if (!game.geometry) fail('This gameModel has no geometry. Compile it first with rules compile.');
  const {shapes} = game.geometry;
  const record = name => shapes[name] ?? fail('gameModel.geometry holds no shape ' + JSON.stringify(name) + '. Run rules compile again.');
  // How far the library grew the hull outward so that it holds the solid.
  const margin = ({hullToleranceMm}) => Number.isFinite(hullToleranceMm) ? {hullToleranceMm} : {};

  const pieces = Object.fromEntries(Object.entries(game.pieces).map(([id, piece]) => {
    const shape = record(id), {min, max} = piece.massKg, {minus, plus} = piece.sizeToleranceMm;
    return [id, {
      orientations: piece.allowedOrientations.map(({name, axisBody, tiltDeg}) => ({name, axisBody: unit(axisBody), ...(tiltDeg !== undefined && {tiltDeg})})),
      // About the centre of volume; bodyOffsetMm is the shift that was removed. Axes are directions, so it leaves them as they are.
      hullMm: shape.hullMm.map(p => p.map((v, i) => v - shape.centreMm[i])), bodyOffsetMm: shape.centreMm, ...margin(shape),
      ...(shape.bore && {bore: {diameterMm: shape.bore.diameterMm, axisBody: shape.bore.axis}}),
      massKg: {min, max}, ...(piece.dragCd && {dragCd: piece.dragCd, referenceAreaMm2: piece.referenceAreaMm2}),
      deformable: piece.material.deformable, sizeToleranceMm: {minus, plus}
    }];
  }));

  const inField = (condition, name, pose) => {
    if (condition.passThrough) {
      const {opening, direction, then} = condition.passThrough, axes = planeAxes(opening.plane.normal);
      const plane = {originMm: pose.point(opening.plane.originMm), normal: pose.direction(axes.normal), uAxis: pose.direction(axes.uAxis), vAxis: pose.direction(axes.vAxis)};
      return {passThrough: {opening: {plane, outline: opening.outline, ...(opening.lipMm !== undefined && {lipMm: opening.lipMm})}, direction,
        ...(then && {then: inField(then, name + '/then', pose)})}};
    }
    const kind = Object.keys(shapeRoles).find(key => condition[key]), role = shapeRoles[kind], shape = record(name + '/' + role);
    return {[kind]: {[role]: condition[kind][role], hullMm: shape.hullMm.map(pose.point), ...margin(shape),
      ...(shape.bore && {bore: {diameterMm: shape.bore.diameterMm, axis: pose.direction(shape.bore.axis), centreMm: pose.point(shape.bore.centreMm)}})}};
  };
  const targets = Object.fromEntries(Object.entries(game.targets).map(([id, target]) => {
    const kept = ['orientation', 'maxEntrySpeedMps', 'noRobotContact', 'slots'].filter(key => target[key] !== undefined).map(key => [key, target[key]]);
    return [id, {pieces: target.pieces, condition: inField(target.condition, 'target/' + id, placed(target.pose)), ...Object.fromEntries(kept)}];
  }));

  const releaseZones = Object.entries(game.releaseZones).map(([id, zone]) => ({id, polygonMm: zone.polygonMm, targets: zone.targets, ...(zone.phases && {phases: zone.phases})}));
  const geometry = fieldGeometry(profile), mm = polygon => polygon.map(p => p.map(v => v * IN_MM));
  // The height under an obstacle can depend on the setup; the lowest is kept.
  const perSetup = (profile.rehearsal?.setups ?? [undefined]).map(setup => geometry.obstacles(setup));
  const obstaclesMm = perSetup[0].map(({name, poly}, i) => ({name, polygonMm: mm(poly), lowerMm: Math.min(...perSetup.map(list => list[i].low)) * IN_MM}));
  const limit = key => { const known = profile.rehearsal?.robotLimits?.[key]; return known ? known.value * IN_MM : null; };
  return {pieces, targets, releaseZones, field: {boundaryMm: mm(geometry.boundary), obstaclesMm}, limits: {maxHeightMm: limit('maxHeightIn'), maxExtensionMm: limit('maxExtensionIn')}};
}
