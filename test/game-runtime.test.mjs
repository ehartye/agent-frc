/** @lane merge */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {inspectEnvironment} from '../scripts/setup-health.mjs';

const command = fileURLToPath(new URL('../scripts/check-environment.mjs', import.meta.url));
const revision = 'a'.repeat(40);
const wrapper = 'referee.mjs';
const wheel = 'frc_design_kernel-0.1.0-py3-none-any.whl';
const pyodide = 'node_modules/pyodide';
const supportsGame = Number(process.versions.node.split('.')[0]) >= 22;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function directory(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'game-runtime-')));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return root;
}

function prepared(t) {
  const root = directory(t);
  const generation = path.join(root, 'runtime-fixture');
  const artifacts = Object.fromEntries([wrapper, wheel, `${pyodide}/package.json`, `${pyodide}/pyodide.mjs`,
    `${pyodide}/pyodide.asm.wasm`, `${pyodide}/pyodide.asm.mjs`, `${pyodide}/pyodide-lock.json`,
    `${pyodide}/python_stdlib.zip`, 'node_modules/ws/index.js'].map(name => {
    const file = path.join(generation, name);
    mkdirSync(path.dirname(file), {recursive: true});
    const bytes = name === `${pyodide}/package.json` ? '{"version":"314.0.8"}' : `Fixture ${name}`;
    writeFileSync(file, bytes);
    return [name, sha256(bytes)];
  }));
  const python = path.join(generation, 'python', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const writeReceipt = changes => writeFileSync(path.join(generation, 'runtime.json'), JSON.stringify({
    format: 'agent-frc/game-runtime@1', revision, wheel, artifacts, ...changes
  }));
  writeFileSync(path.join(root, 'current.json'), JSON.stringify({generation: 'runtime-fixture'}));
  writeReceipt();
  return {root, generation, python, writeReceipt};
}

const output = data => ({status: 0, stdout: JSON.stringify(data)});

function installed(python, {interpreterVersion = '3.14.10', modelVersion = 28, answersVersion = 3, issue} = {}) {
  return (exe, args) => {
    assert.equal(exe, python);
    assert.deepEqual(args.slice(0, 2), ['-I', '-B']);
    if (args[2]?.endsWith('python-health.py')) return output({
      interpreter: {executable: python, version: interpreterVersion, virtualEnvironment: true},
      kernel: issue ? {error: issue} : {modelVersion, answersVersion, distributionVersion: '0.1.0'}
    });
    assert.deepEqual(args.slice(2, 4), ['-m', 'game_model']);
    const [request, ...options] = args.slice(4);
    if (request === 'seasons') return {status: 0, stdout: 'practice\n'};
    assert.deepEqual(options, ['--season', 'practice', '--json']);
    if (request === 'answers') return output({format: 'game_model answers', model_version: 28, answers_version: 3,
      identity: {season: 'practice'}, unsettled: ['DISPUTE']});
    assert.equal(request, 'geometry');
    return {status: 2, stderr: 'no field geometry for this season yet'};
  };
}

test('normal environment check diagnoses a missing game runtime without writing a project rules file', t => {
  const root = directory(t);
  const missing = path.join(root, 'unprepared');
  const child = spawnSync(process.execPath, [command, '--task', 'game-model', '--game-runtime', missing],
    {cwd: root, encoding: 'utf8'});
  assert.equal(child.status, 2, child.stderr);
  const report = JSON.parse(child.stdout);
  assert.equal(report.ready, false);
  assert.equal(report.gameModel.status, supportsGame ? 'missing-runtime' : 'wrong-node');
  assert.equal(report.nextSteps.length, 1);
  assert.match(report.nextSteps[0].action, /--prepare-game-runtime/);
  assert.deepEqual(readdirSync(root), []);
});

test('setup accepts the resolved build and diagnoses version, installation and asset mismatches',
  {skip: !supportsGame && 'The kernel wrapper requires Node 22+'}, t => {
  const {root, generation, python} = prepared(t);
  const inspect = (options = {}) => inspectEnvironment({task: 'game-model', gameRuntime: root, run: installed(python, options)});
  const ready = inspect();
  assert.equal(ready.ready, true);
  assert.equal(ready.gameModel.provenance.revision, revision);
  assert.equal(ready.gameModel.provenance.distributionVersion, '0.1.0');
  assert.deepEqual(ready.gameModel.seasons, ['practice']);
  for (const interpreterVersion of ['3.15.1', '4.0.0']) {
    assert.equal(inspect({interpreterVersion}).ready, true, interpreterVersion);
  }
  for (const [options, status] of [
    [{interpreterVersion: '3.13.12'}, 'wrong-python'],
    [{modelVersion: 27, answersVersion: 2}, 'incompatible-kernel'],
    [{answersVersion: 2}, 'incompatible-kernel'],
    [{issue: 'Installed kernel is from another wheel'}, 'mixed-runtime']
  ]) {
    const refused = inspect(options);
    assert.equal(refused.ready, false);
    assert.equal(refused.gameModel.status, status);
    assert.equal(refused.nextSteps.length, 1);
    assert.match(refused.nextSteps[0].action, /--prepare-game-runtime/);
  }
  writeFileSync(path.join(generation, wrapper), 'another build');
  const mixed = inspect();
  assert.equal(mixed.ready, false);
  assert.equal(mixed.gameModel.status, 'mixed-runtime');
  assert.match(mixed.gameModel.detail, /referee\.mjs/);
});

test('game lookups preserve native answers, name an absent selection or field, and expose only browser assets',
  {skip: !supportsGame && 'The kernel wrapper requires Node 22+'}, async t => {
  const {root, python} = prepared(t);
  const {resolveGameRuntime} = await import('../scripts/game-runtime.mjs');
  const runtime = resolveGameRuntime({root, run: installed(python)});
  assert.deepEqual(runtime.seasons, ['practice']);
  assert.deepEqual(runtime.answers('practice').unsettled, ['DISPUTE']);
  assert.throws(() => runtime.answers('elsewhere'), {code: 'missing-season', message: /elsewhere.*practice/});
  assert.throws(() => runtime.geometry('practice'), {code: 'missing-geometry', message: /practice.*no field geometry/});
  assert.throws(() => resolveGameRuntime({root, run: installed(python), expectedRevision: 'b'.repeat(40)}),
    {code: 'wrong-revision', message: /If the prepared build is current.*new rehearsal or study.*acceptance.*If the build needs updating.*Run node .*--prepare-game-runtime/});
  const web = runtime.browserAssets();
  assert.ok(web.has(wrapper));
  assert.ok(web.has(wheel));
  assert.ok(web.has('pyodide/pyodide.asm.wasm'));
  assert.ok([...web.keys()].every(name => !name.includes('node_modules') && !name.startsWith('python/')));
});
