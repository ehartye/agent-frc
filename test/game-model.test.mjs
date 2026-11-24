/** @lane merge */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findLibrary } from '../scripts/design-audit/generated.mjs';
import { computeGameGeometry, normalizeGame, validateGameModel } from '../scripts/game-model.mjs';
import { rulesModel, validateProfile } from '../scripts/kickoff.mjs';
import { compileRules, newRegister, reviewRegister } from '../scripts/rules.mjs';
import { designLibrary } from '../scripts/setup-health.mjs';

// The tests marked `library` need the design library in the selected Python (the PYTHON variable). They skip, saying
// so, where it is absent; the hosted job that installs it sets FRC_TEST_REQUIRE_LIBRARY, where a skip would hide a failure.
const found = findLibrary();
const library = {skip: !found.python && process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' &&
  'The design library is not importable here (' + found.reason + ')'};
const rulesCli = fileURLToPath(new URL('../scripts/rules.mjs', import.meta.url));
const kickoffCli = fileURLToPath(new URL('../scripts/kickoff.mjs', import.meta.url));
// The title stays text; any section the example carries is left out, so these tests bring their own.
const {gameModel: ignored, ...base} = JSON.parse(readFileSync(new URL('../examples/kickoff/training-field.json', import.meta.url)));
// Node is a program that starts but is not a Python with the library: the missing-library case, on any machine.
const noLibrary = process.execPath;

const assumed = {label: 'assumed', basis: 'Invented for this exercise.'};
/** An invented game with every shape role, condition and modifier. No relation to any season. */
const invented = () => ({
  units: 'mm',
  pieces: {
    loop: {
      shape: {kind: 'torus', centerMm: [10, -5, 30], axis: [0, 0, 1], majorRadiusMm: 150, minorRadiusMm: 25, factId: 'loop-shape'},
      sizeToleranceMm: {minus: 3, plus: 6, factId: 'loop-size'}, massKg: {min: .2, max: .24, factId: 'loop-mass'},
      material: {text: 'Closed-cell foam', deformable: true, factId: 'loop-shape'}, wear: {text: 'May scuff.', factId: 'loop-size'},
      rolls: true, allowedOrientations: [{name: 'flat', axisBody: [0, 0, 2]}, {name: 'edge', axisBody: [3, 0, 0]}],
      dragCd: {min: .5, max: .9, ...assumed}, referenceAreaMm2: 92000
    },
    // A name outside ASCII travels to the library's process and back.
    'bója': {
      shape: {kind: 'cylinder', fromMm: [0, 0, 0], toMm: [0, 0, 200], radiusMm: 40, factId: 'peg-shape'},
      sizeToleranceMm: {minus: 1, plus: 1, ...assumed}, massKg: {min: .5, max: .5, factId: 'peg-mass'},
      material: {text: 'Plastic', deformable: false, ...assumed}, rolls: false, allowedOrientations: [{name: 'upright', axisBody: [0, 0, 1]}]
    }
  },
  targets: {
    window: {
      pieces: ['loop'], factId: 'window-drawing', pose: {positionMm: [4000, 3000, 900], yawDeg: 90, pitchDeg: 0},
      condition: {passThrough: {
        opening: {plane: {originMm: [0, 0, 0], normal: [2, 0, 0]}, outline: {polygon: [[300, 0], [150, 260], [-150, 260], [-300, 0], [-150, -260], [150, -260]]}, lipMm: 40},
        direction: 'against-normal',
        then: {restIn: {volume: {kind: 'box', fromMm: [-600, -300, -400], toMm: [0, 300, 400]}}}
      }},
      orientation: ['edge'], maxEntrySpeedMps: {value: 9, ...assumed}, noRobotContact: true
    },
    bin: {pieces: ['loop', 'bója'], factId: 'bin-drawing', pose: {positionMm: [6000, 2000, 0]},
      condition: {restIn: {volume: {kind: 'box', fromMm: [-250, -250, 0], toMm: [250, 250, 300]}}}, slots: {count: 3, perSlot: 1}},
    shelf: {pieces: ['bója'], factId: 'bin-drawing', pose: {positionMm: [7000, 2000, 0], ...assumed},
      condition: {supportedBy: {surface: {kind: 'box', fromMm: [-200, -200, 500], toMm: [200, 200, 510], factId: 'bin-drawing'}}}},
    post: {pieces: ['loop'], factId: 'post-drawing', pose: {positionMm: [1000, 1500, 0]},
      condition: {contains: {element: {kind: 'tube', section: 'round', fromMm: [0, 0, 0], toMm: [0, 0, 400], outerDiameterMm: 60, wallMm: 5}}}},
    hoop: {pieces: ['bója'], factId: 'post-drawing', pose: {positionMm: [1000, 5000, 2000]},
      condition: {passThrough: {opening: {plane: {originMm: [0, 0, 10], normal: [0, 0, 1]}, outline: {circle: {radiusMm: 300}}}, direction: 'against-normal'}}}
  },
  releaseZones: {
    'blue half': {polygonMm: [[0, 0], [3000, 0], [3000, 6000], [0, 6000]], targets: ['window'], phases: ['Opening'], factId: 'zone'},
    anywhere: {polygonMm: [[0, 0], [12000, 0], [12000, 6000]], targets: 'all', ...assumed}
  }
});
const withGame = (edit = () => {}) => {
  const profile = structuredClone(base), game = invented();
  edit(game, profile);
  return {...profile, gameModel: game};
};
const factIds = ['loop-shape', 'loop-size', 'loop-mass', 'peg-shape', 'peg-mass', 'window-drawing', 'bin-drawing', 'post-drawing', 'zone'];
const registerFor = (drop = []) => ({
  ...newRegister(), edition: base.edition, cutoff: 'release packet',
  sources: [{id: 'handout', title: 'Invented classroom exercise', edition: base.edition, location: base.manual}],
  facts: factIds.filter(id => !drop.includes(id)).map(id => id === 'loop-mass' ?
    {id, sourceId: 'handout', locator: 'Piece table', topic: 'pieces', statement: 'Loop mass', status: 'modeled', pointer: '/gameModel/pieces/loop/massKg/max', value: .24} :
    {id, sourceId: 'handout', locator: 'Drawing', topic: 'pieces', statement: id, status: 'unmodeled', reason: 'Read into the game section.'})
});
const folder = t => {
  const at = mkdtempSync(path.join(tmpdir(), 'game-model-'));
  t.after(() => rmSync(at, {recursive: true, force: true}));
  return at;
};
const run = (cli, args, env = {}) => spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8', env: {...process.env, ...env}});
const compileIn = (at, register, profile, env) => {
  writeFileSync(path.join(at, 'register.json'), JSON.stringify(register));
  writeFileSync(path.join(at, 'profile.json'), JSON.stringify(profile));
  return run(rulesCli, ['compile', 'register.json', 'profile.json', 'model.json'].map((name, i) => i ? path.join(at, name) : name), env);
};
const withPython = (python, action) => {
  const before = process.env.PYTHON;
  process.env.PYTHON = python;
  try { return action(); } finally { if (before === undefined) delete process.env.PYTHON; else process.env.PYTHON = before; }
};
const near = (actual, expected, text) => actual.flat(9).forEach((v, i) => assert.ok(Math.abs(v - expected.flat(9)[i]) < 1e-9, (text ?? '') + JSON.stringify(actual)));

test('a register must answer for the pieces and the targets only when the profile has a gameModel', () => {
  // Catches: a section compiled from a register that never read the piece or target provisions, and an existing register
  // of a profile with no section refused for topics that profile does not use.
  const profile = withGame(), missing = (...dropped) => {
    const register = registerFor();
    register.facts.forEach(fact => { fact.topic = 'novel'; });
    return {...register, openQuestions: register.openQuestions.filter(q => !dropped.includes(q.topic))};
  };
  const five = missing('pieces', 'targets');
  assert.deepEqual(five.openQuestions.map(q => q.topic), ['field', 'inventory', 'timing', 'scoring', 'restrictions']);
  // Without a section: the register alone, with its profile, compiled, and reopened.
  assert.doesNotThrow(() => reviewRegister(five));
  assert.doesNotThrow(() => reviewRegister(five, base));
  const plain = {...five, facts: five.facts.filter(fact => fact.status === 'unmodeled')};
  withPython(noLibrary, () => assert.doesNotThrow(() => validateProfile(compileRules(plain, structuredClone(base)))));
  // Controls: with a section either topic alone is missed, by review, compile and a saved model; with both it is complete.
  for (const topic of ['pieces', 'targets']) {
    const register = missing(topic), refused = new RegExp('Record a provision or open question for ' + topic);
    assert.throws(() => reviewRegister(register, profile), refused);
    assert.throws(() => compileRules(register, profile), refused);
    assert.throws(() => validateProfile({...profile, ruleRegister: register}), refused);
    assert.ok(newRegister().openQuestions.some(q => q.topic === topic), 'a new register asks about ' + topic);
  }
  assert.doesNotThrow(() => reviewRegister(missing(), profile));
  // The original topics are required either way.
  for (const args of [[], [base], [profile]]) assert.throws(() => reviewRegister(missing('inventory'), ...args), /inventory/);
});

test('the game format accepts every declared form and refuses a malformed one by its path', () => {
  for (const wrong of ['title', [], null]) assert.throws(() => validateProfile({...structuredClone(base), gameModel: wrong}), /gameModel must be an object/, JSON.stringify(wrong));
  // Catches: a malformed or unsourced value reaching the envelope as if the manual gave it. The control is the accepted game.
  const context = {fieldMm: [480 * 25.4, 264 * 25.4], phases: ['Opening', 'Main play']};
  assert.doesNotThrow(() => validateGameModel(invented(), context));
  const bad = [
    ['units', g => { g.units = 'in'; }, /gameModel\.units/],
    ['unknown key', g => { g.robots = {}; }, /gameModel.*robots/],
    ['no pieces', g => { g.pieces = {}; }, /gameModel\.pieces/],
    ['piece ID', g => { g.pieces['a/b'] = g.pieces.loop; }, /a\/b/],
    ['no shape', g => { delete g.pieces.loop.shape; }, /gameModel\.pieces\.loop\.shape/],
    ['unsourced shape', g => { delete g.pieces.loop.shape.factId; }, /gameModel\.pieces\.loop\.shape.*factId/],
    ['both sourced and assumed', g => { Object.assign(g.pieces.loop.massKg, assumed); }, /gameModel\.pieces\.loop\.massKg.*factId/],
    ['assumed with no basis', g => { g.pieces['bója'].material = {text: 'x', deformable: false, label: 'assumed'}; }, /material.*basis/],
    ['another label', g => { g.pieces['bója'].material.label = 'measured'; }, /material.*assumed/],
    ['mass order', g => { g.pieces.loop.massKg.min = 1; }, /massKg/],
    ['zero mass', g => { g.pieces.loop.massKg.min = 0; }, /massKg/],
    ['negative tolerance', g => { g.pieces.loop.sizeToleranceMm.minus = -1; }, /sizeToleranceMm/],
    ['deformable text', g => { g.pieces.loop.material.deformable = 'yes'; }, /material/],
    ['rolls', g => { delete g.pieces.loop.rolls; }, /rolls/],
    ['zero axis', g => { g.pieces.loop.allowedOrientations[0].axisBody = [0, 0, 0]; }, /allowedOrientations/],
    ['repeated orientation', g => { g.pieces.loop.allowedOrientations[1].name = 'flat'; }, /allowedOrientations/],
    ['a sourced drag', g => { g.pieces.loop.dragCd = {min: .5, max: .9, factId: 'loop-mass'}; }, /dragCd/],
    ['drag with no area', g => { delete g.pieces.loop.referenceAreaMm2; }, /referenceAreaMm2/],
    ['unsourced target', g => { delete g.targets.bin.factId; }, /gameModel\.targets\.bin.*factId/],
    ['unknown piece', g => { g.targets.bin.pieces = ['cube']; }, /gameModel\.targets\.bin\.pieces.*cube/],
    ['no pose', g => { delete g.targets.bin.pose; }, /gameModel\.targets\.bin\.pose/],
    ['two conditions', g => { g.targets.bin.condition.contains = {element: {kind: 'box'}}; }, /gameModel\.targets\.bin\.condition/],
    ['wrong shape role', g => { g.targets.bin.condition = {restIn: {surface: {kind: 'box'}}}; }, /gameModel\.targets\.bin\.condition\.restIn/],
    ['a malformed nested condition', g => { g.targets.window.condition.passThrough.then = {restIn: {}}; }, /window\.condition\.passThrough\.then\.restIn/],
    ['direction', g => { g.targets.hoop.condition.passThrough.direction = 'down'; }, /direction/],
    ['zero normal', g => { g.targets.hoop.condition.passThrough.opening.plane.normal = [0, 0, 0]; }, /plane/],
    ['negative lip', g => { g.targets.hoop.condition.passThrough.opening.lipMm = -1; }, /lipMm/],
    ['two outlines', g => { g.targets.hoop.condition.passThrough.opening.outline.polygon = [[0, 0], [1, 0], [0, 1]]; }, /outline/],
    ['zero circle', g => { g.targets.hoop.condition.passThrough.opening.outline.circle.radiusMm = 0; }, /outline.*circle/],
    ['unknown orientation', g => { g.targets.window.orientation = ['sideways']; }, /orientation.*sideways/],
    ['bare entry speed', g => { g.targets.window.maxEntrySpeedMps = 9; }, /maxEntrySpeedMps/],
    ['slots', g => { g.targets.bin.slots.count = 0; }, /slots/],
    ['zone target', g => { g.releaseZones['blue half'].targets = ['roof']; }, /releaseZones\.blue half.*roof/],
    ['zone phase', g => { g.releaseZones['blue half'].phases = ['Overtime']; }, /releaseZones\.blue half.*Overtime/],
    ['unsourced zone', g => { delete g.releaseZones['blue half'].factId; }, /releaseZones\.blue half.*factId/],
    ['zone off the field', g => { g.releaseZones.anywhere.polygonMm[1] = [99999, 0]; }, /releaseZones\.anywhere\.polygonMm.*field/],
    ['a stored geometry', g => { g.geometry = {}; }, /^Error: gameModel\.geometry [^\n]*[Rr]emove[^\n]*$/]
  ];
  for (const [name, edit, message] of bad) {
    const game = invented();
    edit(game);
    assert.throws(() => validateGameModel(game, context), message, name);
  }
});

test('a profile with a gameModel keeps its title as text', () => {
  // Catches: the section taking the title's place, which breaks every reader of the title (the lab page, the comparison).
  withPython(noLibrary, () => {
    // Past the title check, the profile reaches the library check, which comes last.
    assert.throws(() => validateProfile(withGame()), error => error.message.includes(designLibrary.install));
    // Controls: no title, or a section in its place, is refused as before, with and without a gameModel.
    for (const game of [undefined, '', invented(), {name: base.game}]) {
      for (const profile of [{...withGame(), game}, {...structuredClone(base), game}]) assert.throws(() => validateProfile(profile), /Specify a game/);
    }
  });
  assert.throws(() => validateGameModel({...invented(), name: base.game}), /gameModel has an unknown field "name"/);
});

test('an opening polygon is checked by the plugin: three or more corners, an area, and no crossing edges', () => {
  // Catches: a bow-tie or collapsed outline giving an opening that admits everything or nothing. Control: both accepted polygons.
  const outlined = polygon => { const game = invented(); game.targets.window.condition.passThrough.opening.outline = {polygon}; return game; };
  for (const good of [[[0, 0], [100, 0], [0, 100]], [[0, 0], [100, 0], [100, 100], [50, 20], [0, 100]]]) assert.doesNotThrow(() => validateGameModel(outlined(good)));
  for (const bad of [[[0, 0], [100, 0]], [[0, 0], [100, 100], [100, 0], [0, 50]], [[0, 0], [50, 0], [100, 0]], [[0, 0], [100, 0], [100, 0], [0, 100]],
    [[0, 0], [100, 0], [0, null]], [[0, 0], [100, 0], [0, 100, 5]], 'hexagon']) {
    assert.throws(() => validateGameModel(outlined(bad)), /gameModel\.targets\.window\.condition\.passThrough\.opening\.outline\.polygon/, JSON.stringify(bad));
  }
  // The same check holds a release zone.
  const zone = invented();
  zone.releaseZones.anywhere.polygonMm = [[0, 0], [100, 100], [100, 0], [0, 100]];
  assert.throws(() => validateGameModel(zone), /releaseZones\.anywhere\.polygonMm/);
});

test('rules review and compilation refuse a factId the register does not hold', t => {
  // Catches: a value presented as sourced when no fact supports it.
  const profile = withGame(), register = registerFor(['post-drawing']);
  assert.throws(() => reviewRegister(register, profile), /gameModel\.targets\.post.*post-drawing/);
  assert.throws(() => compileRules(register, profile), /gameModel\.targets\.post.*post-drawing/);
  assert.doesNotThrow(() => reviewRegister(registerFor(), profile), 'control: every fact present');
  assert.doesNotThrow(() => reviewRegister(register), 'control: the register alone is complete');
  // A fact inside a nested value counts too.
  assert.throws(() => reviewRegister(registerFor(['loop-mass']), profile), /gameModel\.pieces\.loop\.massKg.*loop-mass/);
  const at = folder(t), write = (name, value) => { writeFileSync(path.join(at, name), JSON.stringify(value)); return path.join(at, name); };
  const profileFile = write('profile.json', profile);
  const refused = run(rulesCli, ['review', write('short.json', register), profileFile]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /post-drawing/);
  const passed = run(rulesCli, ['review', write('full.json', registerFor()), profileFile]);
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(JSON.parse(passed.stdout).facts, factIds.length);
});

test('without the library, a gameModel fails compile and kickoff with the install line, and a profile without one needs no Python', t => {
  // Catches: a launch check run on guessed geometry, or a piece-free profile made to depend on Python.
  const install = text => assert.ok(text.includes(designLibrary.install) && text.includes('setup:check'), text);
  for (const python of [noLibrary, path.join(tmpdir(), 'no-such-python')]) withPython(python, () => {
    for (const refused of [() => compileRules(registerFor(), withGame()), () => validateProfile(withGame()), () => computeGameGeometry(invented())])
      assert.throws(refused, error => { install(error.message); return true; });
    const plain = {...registerFor(), facts: registerFor().facts.filter(fact => fact.status === 'unmodeled')};
    assert.ok(!Object.hasOwn(compileRules(plain, structuredClone(base)), 'gameModel'), 'control');
  });
  const at = folder(t), failed = compileIn(at, registerFor(), withGame(), {PYTHON: noLibrary});
  assert.equal(failed.status, 1);
  install(failed.stderr);
  assert.ok(!existsSync(path.join(at, 'model.json')));
  const lab = run(kickoffCli, ['--profile', path.join(at, 'profile.json'), '--output', path.join(at, 'lab.html')], {PYTHON: noLibrary});
  assert.equal(lab.status, 1);
  install(lab.stderr);
});

test('a library with no piece-geometry command asks for an update instead of showing a usage text', t => {
  // Catches: an older installed library failing with an argparse usage dump. A stand-in package needs only a Python.
  const python = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  if (spawnSync(python, ['-c', 'pass'], {timeout: 20000}).status !== 0) return t.skip('No Python here to run the stand-in library');
  const at = folder(t), before = process.env.PYTHONPATH;
  mkdirSync(path.join(at, 'frc_design_kernel'));
  writeFileSync(path.join(at, 'frc_design_kernel', '__init__.py'), 'def generator():\n    return {"version": "0.0.1", "commit": None}\n');
  writeFileSync(path.join(at, 'frc_design_kernel', '__main__.py'), 'import sys\nprint("usage: stand-in", file=sys.stderr)\nsys.exit(2)\n');
  process.env.PYTHONPATH = at;
  try {
    assert.throws(() => computeGameGeometry(invented(), {python}), error => /too old/.test(error.message) && error.message.includes(designLibrary.install) && !/usage/.test(error.message));
  } finally { if (before === undefined) delete process.env.PYTHONPATH; else process.env.PYTHONPATH = before; }
});

test('rules compile writes no geometry, and normalizeGame computes it from the shapes as they are', library, t => {
  // Catches: a hull kept in the model, where it can be of another shape; geometry reduced to a box; a model that names the library.
  const at = folder(t), done = compileIn(at, registerFor(), withGame(), {PYTHONIOENCODING: 'ascii', PYTHONUTF8: '0'});
  assert.equal(done.status, 0, done.stderr);
  const model = JSON.parse(readFileSync(path.join(at, 'model.json'), 'utf8'));
  assert.deepEqual(model.gameModel, withGame().gameModel, 'the section as it was written, and nothing more');
  assert.doesNotMatch(JSON.stringify(model), /hullMm|libraryVersion|"identity"/);
  assert.doesNotMatch(JSON.stringify(model.gameModel), /design.?kernel/i);
  assert.equal(typeof base.game, 'string');
  assert.equal(model.game, base.game);
  // Compiling again, from the profile or from its own model, changes nothing.
  const first = compileRules(registerFor(), withGame());
  assert.deepEqual(compileRules(registerFor(), withGame()), first);
  assert.deepEqual(compileRules(registerFor(), first), first);
  assert.deepEqual(rulesModel(model), model);
  // Control: a model with a hull planted in it is refused.
  const planted = {...model, gameModel: {...model.gameModel, geometry: computeGameGeometry(model.gameModel)}};
  for (const refused of [() => validateProfile(planted), () => rulesModel(planted), () => compileRules(registerFor(), planted)]) assert.throws(refused, /^Error: gameModel\.geometry [^\n]*[Rr]emove/);

  const geometry = computeGameGeometry(model.gameModel), {loop, 'bója': peg, 'target/post/element': post} = geometry;
  assert.deepEqual(Object.keys(geometry).sort(), ['bója', 'loop', 'target/bin/volume', 'target/post/element', 'target/shelf/surface', 'target/window/then/volume']);
  assert.deepEqual(loop.bore, {diameterMm: 250, axis: [0, 0, 1], centreMm: [10, -5, 30]});
  assert.equal(peg.bore, null);
  assert.equal(post.bore.diameterMm, 50);
  // The hull holds the solid: at least as wide as the true ring in every direction, and not a square box about it.
  const reach = direction => Math.max(...loop.hullMm.map(([x, y]) => (x - 10) * direction[0] + (y + 5) * direction[1]));
  for (const turn of [0, 30, 45, 73]) {
    const a = turn * Math.PI / 180, span = reach([Math.cos(a), Math.sin(a)]);
    assert.ok(span >= 175 - 1e-6 && span < 177, turn + ' degrees: ' + span);
  }
  // A changed shape gives its own numbers at once.
  assert.equal(normalizeGame(model).pieces.loop.bore.diameterMm, 250);
  const wider = structuredClone(model);
  wider.gameModel.pieces.loop.shape.majorRadiusMm = 151;
  assert.equal(normalizeGame(wider).pieces.loop.bore.diameterMm, 252);
  // Numbers passed in need no Python. Without them the library is needed, even after these shapes were measured with another Python.
  const numbers = normalizeGame(model);
  withPython(noLibrary, () => {
    assert.deepEqual(normalizeGame(model, geometry), numbers);
    for (const refused of [() => normalizeGame(model), () => validateProfile(model)]) assert.throws(refused, error => error.message.includes(designLibrary.install));
  });
});

test('a malformed shape is refused with the library\'s message at the game path', library, () => {
  // Catches: a shape the library cannot build becoming a compiled piece or target. Control: the accepted game, above.
  const fat = withGame(game => { game.pieces.loop.shape.minorRadiusMm = 200; });
  assert.throws(() => compileRules(registerFor(), fat), error => /gameModel\.pieces\.loop\.shape/.test(error.message) && /minorRadiusMm must be smaller than majorRadiusMm/.test(error.message));
  assert.throws(() => validateProfile(fat), /minorRadiusMm must be smaller/);
  // Every bad shape is reported at once, a target's under its own path, and a name outside ASCII as written.
  const several = withGame(game => {
    game.pieces['bója'].shape.radiusMm = -1;
    game.targets.bin.condition.restIn.volume = {kind: 'blob'};
    game.targets.window.condition.passThrough.then.restIn.volume.toMm = [-600, 0, 0];
  });
  assert.throws(() => validateProfile(several), error => /gameModel\.pieces\.bója\.shape/.test(error.message) &&
    /gameModel\.targets\.bin\.condition\.restIn\.volume/.test(error.message) && /gameModel\.targets\.window\.condition\.passThrough\.then\.restIn\.volume/.test(error.message));
  // A project's custom code is not a piece shape.
  assert.throws(() => validateProfile(withGame(game => { game.pieces.loop.shape = {kind: 'custom', use: 'knob', factId: 'loop-shape'}; })), /custom shape/);
});

test('the same shapes are measured once per process, and a changed one again', t => {
  // Catches: every validation paying for the library, or one shape's numbers given for another. A stand-in package counts its runs.
  const python = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  if (spawnSync(python, ['-c', 'pass'], {timeout: 20000}).status !== 0) return t.skip('No Python here to run the stand-in library');
  const at = folder(t), before = process.env.PYTHONPATH, log = path.join(at, 'runs.txt');
  mkdirSync(path.join(at, 'frc_design_kernel'));
  writeFileSync(path.join(at, 'frc_design_kernel', '__init__.py'), 'def generator():\n    return {"version": "0.0.1", "commit": None}\n');
  writeFileSync(path.join(at, 'frc_design_kernel', '__main__.py'), ['import json, os, sys', 'pieces = json.load(open(sys.argv[2], encoding="utf-8"))["pieces"]',
    'open(os.path.join(os.path.dirname(os.path.dirname(__file__)), "runs.txt"), "a").write("run\\n")',
    'found = {name: {"ok": True, "centreMm": [0, 0, 0], "hullMm": [[piece["shape"].get("majorRadiusMm", 0), 0, 0]], "bore": None, "later": 1} for name, piece in pieces.items()}',
    'json.dump({"shapes": found}, open(sys.argv[4], "w", encoding="utf-8"))'].join('\n') + '\n');
  process.env.PYTHONPATH = at;
  try {
    const runs = () => readFileSync(log, 'utf8').trim().split('\n').length, game = invented();
    const hull = () => computeGameGeometry(game, {python}).loop.hullMm;
    game.pieces.loop.shape.majorRadiusMm = 1234;
    assert.deepEqual(hull(), [[1234, 0, 0]]);
    // A caller that changes what it was given changes only its own copy.
    hull()[0][0] = 5;
    game.pieces.loop.wear.text = 'A note is not a shape.';
    assert.deepEqual(hull(), [[1234, 0, 0]]);
    assert.equal(runs(), 1);
    game.pieces.loop.shape.majorRadiusMm = 1235; // control
    assert.deepEqual(hull(), [[1235, 0, 0]]);
    assert.equal(runs(), 2);
  } finally { if (before === undefined) delete process.env.PYTHONPATH; else process.env.PYTHONPATH = before; }
});

// The engine's input, from geometry passed in: these need no library.
const cube = (low, high) => [0, 1, 2, 3, 4, 5, 6, 7].map(i => [0, 1, 2].map(k => i >> k & 1 ? high[k] : low[k]));
const record = (low, high, more = {}) => ({centreMm: low.map((v, k) => (v + high[k]) / 2), hullMm: cube(low, high), hullToleranceMm: .002, bore: null, ...more});
const numbers = () => ({
  loop: record([-165, -180, 5], [185, 170, 55], {bore: {diameterMm: 250, axis: [0, 0, 1], centreMm: [10, -5, 30]}, hullToleranceMm: .228, later: 'unknown'}),
  'bója': record([-40, -40, 0], [40, 40, 200]),
  'target/window/then/volume': record([-600, -300, -400], [0, 300, 400]),
  'target/bin/volume': record([-250, -250, 0], [250, 250, 300]),
  'target/shelf/surface': record([-200, -200, 500], [200, 200, 510]),
  'target/post/element': record([-30, -30, 0], [30, 30, 400], {bore: {diameterMm: 50, axis: [0, 0, 1], centreMm: [0, 0, 200]}})
});
const normalized = (profile = withGame()) => normalizeGame(profile, numbers());

test('normalizeGame emits pieces about their centre, in plain numbers', () => {
  // Catches: a hull left about the drawing's origin, so a release height measured from the centre is wrong.
  const {pieces} = normalized();
  assert.deepEqual(Object.keys(pieces), ['loop', 'bója']);
  near(pieces.loop.hullMm, cube([-175, -175, -25], [175, 175, 25]));
  near(pieces['bója'].hullMm, cube([-40, -40, -100], [40, 40, 100]));
  assert.deepEqual(pieces.loop.orientations, [{name: 'flat', axisBody: [0, 0, 1]}, {name: 'edge', axisBody: [1, 0, 0]}]);
  assert.deepEqual(pieces.loop.bore, {diameterMm: 250, axisBody: [0, 0, 1]});
  assert.ok(!Object.hasOwn(pieces['bója'], 'bore'));
  assert.deepEqual(pieces.loop.massKg, {min: .2, max: .24});
  assert.deepEqual(pieces.loop.sizeToleranceMm, {minus: 3, plus: 6});
  assert.equal(pieces.loop.deformable, true);
  assert.deepEqual([pieces.loop.dragCd.min, pieces.loop.dragCd.max, pieces.loop.referenceAreaMm2], [.5, .9, 92000]);
  assert.ok(!Object.hasOwn(pieces['bója'], 'dragCd') && !Object.hasOwn(pieces['bója'], 'referenceAreaMm2'));
  assert.equal(pieces.loop.hullToleranceMm, .228);
  // The shift that was removed: adding it to a corner gives the corner as the piece is drawn.
  assert.deepEqual([pieces.loop.bodyOffsetMm, pieces['bója'].bodyOffsetMm], [[10, -5, 30], [0, 0, 100]]);
  near(pieces.loop.hullMm.map(p => p.map((v, i) => v + pieces.loop.bodyOffsetMm[i])), numbers().loop.hullMm);
});

test('normalizeGame puts each target condition in the field frame', () => {
  // Catches: an opening or support left in its own frame, or turned the wrong way. Expected values are worked out by hand.
  const {targets} = normalized(), window = targets.window.condition.passThrough;
  // Yaw 90 turns the target's +x to the field's +y: a target-frame (x, y, z) is at (4000 - y, 3000 + x, 900 + z).
  near(window.opening.plane.originMm, [4000, 3000, 900]);
  near(window.opening.plane.normal, [0, 1, 0]);
  near(window.opening.plane.uAxis, [-1, 0, 0]); // the target's own u is z cross n = +y
  near(window.opening.plane.vAxis, [0, 0, 1]);
  assert.deepEqual(window.opening.outline, invented().targets.window.condition.passThrough.opening.outline);
  assert.deepEqual([window.opening.lipMm, window.direction], [40, 'against-normal']);
  const turned = cube([-600, -300, -400], [0, 300, 400]).map(([x, y, z]) => [4000 - y, 3000 + x, 900 + z]);
  near(window.then.restIn.hullMm, turned);
  assert.equal(window.then.restIn.volume.kind, 'box');
  assert.deepEqual(targets.window.orientation, ['edge']);
  assert.equal(targets.window.maxEntrySpeedMps.value, 9);
  assert.equal(targets.window.noRobotContact, true);
  assert.deepEqual(targets.bin.slots, {count: 3, perSlot: 1});
  assert.ok(!Object.hasOwn(targets.window, 'pose'), 'already applied, so nothing can apply it twice');
  near(targets.bin.condition.restIn.hullMm, cube([5750, 1750, 0], [6250, 2250, 300]));
  near(targets.shelf.condition.supportedBy.hullMm, cube([6800, 1800, 500], [7200, 2200, 510]));
  const post = targets.post.condition.contains;
  near([post.bore.diameterMm, post.bore.axis, post.bore.centreMm], [50, [0, 0, 1], [1000, 1500, 200]]);
  assert.ok(!Object.hasOwn(targets.bin.condition.restIn, 'bore'));
  // A level opening: u is the target's x and v its y.
  const hoop = targets.hoop.condition.passThrough.opening.plane;
  near([hoop.originMm, hoop.normal, hoop.uAxis, hoop.vAxis], [[1000, 5000, 2010], [0, 0, 1], [1, 0, 0], [0, 1, 0]]);
});

test('a level opening has in-plane axes: u is the target\'s x, turned by its yaw, whichever way the normal points', () => {
  // Catches: a zero or undefined axis from z cross a vertical normal, or a level polygon that does not turn with its target.
  const level = (normal, yawDeg) => {
    const profile = withGame(), {hoop} = profile.gameModel.targets;
    hoop.condition.passThrough.opening.plane.normal = normal;
    hoop.pose.yawDeg = yawDeg;
    return normalized(profile).targets.hoop.condition.passThrough.opening.plane;
  };
  const axes = plane => [plane.normal, plane.uAxis, plane.vAxis];
  near(axes(level([0, 0, 5], 0)), [[0, 0, 1], [1, 0, 0], [0, 1, 0]]);
  near(axes(level([0, 0, -1], 0)), [[0, 0, -1], [1, 0, 0], [0, -1, 0]]);
  near(axes(level([0, 0, 1], 90)), [[0, 0, 1], [0, 1, 0], [-1, 0, 0]]);
  // Control: a tenth of a degree off level, u is level and across the tilt, not the target's x.
  const tilt = .1 * Math.PI / 180;
  near(level([Math.sin(tilt), 0, Math.cos(tilt)], 0).uAxis, [0, 1, 0]);
  // A piece whose body axis is vertical is unchanged by the target it is meant for.
  near(normalized().pieces['bója'].orientations[0].axisBody, [0, 0, 1]);
});

test('a piece orientation may state a tilt, passed on only when given', () => {
  // Catches: a tilt dropped on the way to the engine, so a piece flown nose-up is checked level; and a malformed one let through.
  const tilted = tiltDeg => { const game = invented(); game.pieces.loop.allowedOrientations[1].tiltDeg = tiltDeg; return game; };
  for (const tiltDeg of [-90, -12.5, 0, 90]) {
    assert.doesNotThrow(() => validateGameModel(tilted(tiltDeg)), String(tiltDeg)); // control
    assert.deepEqual(normalized({...withGame(), gameModel: tilted(tiltDeg)}).pieces.loop.orientations,
      [{name: 'flat', axisBody: [0, 0, 1]}, {name: 'edge', axisBody: [1, 0, 0], tiltDeg}]);
  }
  for (const tiltDeg of [90.1, -91, '12', null, Number.NaN, Infinity, [12]]) {
    assert.throws(() => validateGameModel(tilted(tiltDeg)), error => error.message.startsWith('gameModel.pieces.loop.allowedOrientations[1].tiltDeg must'), String(tiltDeg));
  }
  // Still no other key beside it.
  const other = tilted(5);
  other.pieces.loop.allowedOrientations[1].tilt = 5;
  assert.throws(() => validateGameModel(other), error => error.message.startsWith('gameModel.pieces.loop.allowedOrientations needs'));
});

test('a target pose turns by roll, then pitch, then yaw, about the field axes', () => {
  // Catches: a tilted opening facing the wrong way. Pitch 90 alone takes +x to -z; roll 90 takes +y to +z.
  const facing = pose => {
    const profile = withGame();
    Object.assign(profile.gameModel.targets.window.pose, {positionMm: [0, 0, 0], yawDeg: 0, pitchDeg: 0, ...pose});
    return normalized(profile).targets.window.condition.passThrough.opening.plane;
  };
  near(facing({}).normal, [1, 0, 0]);
  near(facing({pitchDeg: 90}).normal, [0, 0, -1]);
  near(facing({pitchDeg: -14, yawDeg: 180}).normal, [-Math.cos(14 * Math.PI / 180), 0, Math.sin(14 * Math.PI / 180)]);
  near(facing({rollDeg: 90}).uAxis, [0, 0, 1]);
});

test('normalizeGame gives zones, the field and the limits in millimetres', () => {
  // Catches: inches reaching the engine, or an unknown limit read as zero instead of unresolved.
  const out = normalized();
  assert.deepEqual(out.releaseZones, [
    {id: 'blue half', polygonMm: invented().releaseZones['blue half'].polygonMm, targets: ['window'], phases: ['Opening']},
    {id: 'anywhere', polygonMm: invented().releaseZones.anywhere.polygonMm, targets: 'all'}]);
  // Two corner faces at 45 degrees cut the field, each 40 in from its corner along both walls.
  near(out.field.boundaryMm, [[40, 0], [480, 0], [480, 224], [440, 264], [0, 264], [0, 40]].map(p => p.map(v => v * 25.4)));
  const square = withGame();
  square.rehearsal.planes = [];
  near(normalized(square).field.boundaryMm, [[0, 0], [480, 0], [480, 264], [0, 264]].map(p => p.map(v => v * 25.4)));
  assert.deepEqual(out.field.obstaclesMm.map(o => [o.name, o.polygonMm.length, o.lowerMm]),
    [['West pedestal', 6, 0], ['East pedestal', 6, 0], ['Gate rail south', 4, 3 * 25.4], ['Gate rail north', 4, 3 * 25.4]]);
  near(out.field.obstaclesMm[2].polygonMm[0], [226 * 25.4, 122 * 25.4]);
  near([out.limits.maxHeightMm, out.limits.maxExtensionMm], [60 * 25.4, 12 * 25.4]);
  const unknown = withGame();
  unknown.rehearsal.robotLimits.maxExtensionIn = null;
  assert.equal(normalized(unknown).limits.maxExtensionMm, null);
  delete unknown.rehearsal;
  assert.deepEqual(normalized(unknown).limits, {maxHeightMm: null, maxExtensionMm: null});
  // Nothing is guessed: a shape with no numbers, or without its hull, is refused by name.
  const {loop, ...rest} = numbers();
  assert.throws(() => normalizeGame(withGame(), rest), /"loop"/);
  assert.throws(() => normalizeGame(withGame(), {...rest, loop: {...loop, hullMm: []}}), /"loop"/);
  for (const args of [[base], [base, numbers()]]) assert.throws(() => normalizeGame(...args), /no gameModel/);
});
