/** @lane merge */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {extractGameRuntimeArg, MANUAL_CONVERTER_PINS, pinnedKernelRevision, resolveKernelCliPython, supportedKernelFormats, withPythonImportHint} from '../scripts/game-runtime.mjs';
import {prepareGameRuntime, pruneGameRuntime, readManualConverterPins} from '../scripts/prepare-game-runtime.mjs';
import {inspectEnvironment, parseArgs} from '../scripts/setup-health.mjs';

const command = fileURLToPath(new URL('../scripts/check-environment.mjs', import.meta.url));
const revision = pinnedKernelRevision;
const wheel = 'frc_design_kernel-0.1.0-py3-none-any.whl';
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
  const wheelFile = path.join(generation, wheel);
  mkdirSync(path.dirname(wheelFile), {recursive: true});
  const bytes = `Fixture ${wheel}`;
  writeFileSync(wheelFile, bytes);
  const artifacts = {[wheel]: sha256(bytes)};
  const python = path.join(generation, 'python', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const writeReceipt = changes => writeFileSync(path.join(generation, 'runtime.json'), JSON.stringify({
    format: 'agent-frc/game-runtime@1', revision, wheel, artifacts, ...changes
  }));
  writeFileSync(path.join(root, 'current.json'), JSON.stringify({generation: 'runtime-fixture'}));
  writeReceipt();
  return {root, generation, python, writeReceipt};
}

const output = data => ({status: 0, stdout: JSON.stringify(data)});

function installed(python, {interpreterVersion = '3.14.10', modelVersion = supportedKernelFormats.model, answersVersion = supportedKernelFormats.answers, issue} = {}) {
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
    if (request === 'answers') return output({format: 'game_model answers', model_version: supportedKernelFormats.model, answers_version: supportedKernelFormats.answers,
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
  for (const [options, status, pattern] of [
    [{interpreterVersion: '3.13.12'}, 'wrong-python', /--prepare-game-runtime/],
    [{modelVersion: 27, answersVersion: 2}, 'incompatible-kernel', /--prepare-game-runtime|update Agent FRC/i],
    [{answersVersion: 2}, 'incompatible-kernel', /--prepare-game-runtime|update Agent FRC/i],
    [{issue: 'Installed kernel is from another wheel'}, 'mixed-runtime', /--prepare-game-runtime/]
  ]) {
    const refused = inspect(options);
    assert.equal(refused.ready, false);
    assert.equal(refused.gameModel.status, status);
    assert.equal(refused.nextSteps.length, 1);
    assert.match(refused.nextSteps[0].action, pattern);
  }
  writeFileSync(path.join(generation, wheel), 'another build');
  const mixed = inspect();
  assert.equal(mixed.ready, false);
  assert.equal(mixed.gameModel.status, 'mixed-runtime');
  assert.match(mixed.gameModel.detail, /frc_design_kernel/);
});

test('game lookups preserve native answers, name an absent selection or field, and stay pure CPython',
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
  assert.equal(runtime.loadReferee, undefined);
  assert.equal(runtime.browserAssets, undefined);
});

test('incompatible-kernel diagnostics name the pinned revision and avoid circular recovery',
  {skip: !supportsGame && 'The kernel wrapper requires Node 22+'}, t => {
  const {root, python, writeReceipt} = prepared(t);
  const inspect = (options = {}) => inspectEnvironment({task: 'game-model', gameRuntime: root, run: installed(python, options)});

  writeReceipt({revision: 'a'.repeat(40)});
  const older = inspect({modelVersion: 27, answersVersion: 2});
  assert.equal(older.ready, false);
  assert.equal(older.gameModel.status, 'incompatible-kernel');
  assert.match(older.gameModel.detail, new RegExp(pinnedKernelRevision));
  assert.match(older.nextSteps[0].action, /--prepare-game-runtime/);

  writeReceipt({revision: 'b'.repeat(40)});
  const newer = inspect({modelVersion: supportedKernelFormats.model + 1, answersVersion: supportedKernelFormats.answers});
  assert.equal(newer.ready, false);
  assert.equal(newer.gameModel.status, 'incompatible-kernel');
  assert.match(newer.nextSteps[0].action, /Update Agent FRC/);
  assert.match(newer.nextSteps[0].action, /without --kernel-ref/);
  assert.match(newer.nextSteps[0].action, new RegExp(pinnedKernelRevision));

  writeReceipt({revision: pinnedKernelRevision});
  const sameRevision = inspect({modelVersion: 99, answersVersion: supportedKernelFormats.answers});
  assert.equal(sameRevision.ready, false);
  assert.equal(sameRevision.gameModel.status, 'incompatible-kernel');
  assert.doesNotMatch(sameRevision.nextSteps[0].action, /--prepare-game-runtime/);
  assert.match(sameRevision.nextSteps[0].action, /update Agent FRC/i);
});

test('prepareGameRuntime defaults to pinnedKernelRevision, checks formats before building, and supports --kernel-ref',
  {skip: !supportsGame && 'The kernel wrapper requires Node 22+'}, t => {
  assert.throws(() => parseArgs(['--task', 'game-model', '--kernel-ref', 'main']), /--kernel-ref requires --prepare-game-runtime/);
  assert.deepEqual(
    parseArgs(['--task', 'game-model', '--prepare-game-runtime', '--kernel-ref', 'main']),
    {task: 'game-model', prepareGameRuntime: true, kernelRef: 'main', expected: {}}
  );

  // Default path: uses pinnedKernelRevision directly without git ls-remote, probes formats before venv/pip, and switches current.json.
  const root = directory(t);
  const calls = [];
  const fakeExec = (command, args) => {
    calls.push([command, ...args]);
    if (command === 'fake-python' && args.some(a => a.includes('sys._base_executable'))) {
      return JSON.stringify({version: '3.14.10', executable: 'fake-base-python'});
    }
    if (command === 'git' && args[0] === 'init') {
      mkdirSync(args[2], {recursive: true});
      return '';
    }
    if (command === 'git') return '';
    if (command === 'fake-python' && args.includes('-S')) {
      return JSON.stringify(supportedKernelFormats);
    }
    if (command === 'fake-python' && args.includes('venv')) return '';
    if (args.includes('wheel')) {
      const wheelDir = args[args.indexOf('--wheel-dir') + 1];
      writeFileSync(path.join(wheelDir, wheel), 'built-wheel');
      return '';
    }
    if (args.includes('install')) return '';
    throw Error(`Unexpected command: ${command} ${args.join(' ')}`);
  };

  prepareGameRuntime({
    root,
    python: 'fake-python',
    execRunner: fakeExec,
    generationInspector: () => ({}),
  });
  assert.ok(calls.every(([cmd, arg]) => !(cmd === 'git' && arg === 'ls-remote')), 'default prepare must not run git ls-remote');
  assert.ok(calls.some(call => call[0] === 'git' && call[1] === 'fetch' && call.at(-1) === pinnedKernelRevision));
  const probeIdx = calls.findIndex(([cmd, ...args]) => cmd === 'fake-python' && args.includes('-S'));
  const venvIdx = calls.findIndex(([cmd, ...args]) => cmd === 'fake-python' && args.includes('venv'));
  assert.ok(probeIdx >= 0 && venvIdx > probeIdx, 'format probe must run before venv creation');
  const currentAfterDefault = JSON.parse(readFileSync(path.join(root, 'current.json'), 'utf8'));
  const receipt = JSON.parse(readFileSync(path.join(root, currentAfterDefault.generation, 'runtime.json'), 'utf8'));
  assert.equal(receipt.revision, pinnedKernelRevision);

  // Explicit --kernel-ref main that reports an incompatible format must fail before venv/pip and preserve current.json.
  const mainSha = 'c'.repeat(40);
  const skewCalls = [];
  assert.throws(() => prepareGameRuntime({
    root,
    python: 'fake-python',
    kernelRef: 'main',
    execRunner: (command, args) => {
      skewCalls.push([command, ...args]);
      if (command === 'fake-python' && args.some(a => a.includes('sys._base_executable'))) {
        return JSON.stringify({version: '3.14.10', executable: 'fake-base-python'});
      }
      if (command === 'git' && args[0] === 'ls-remote') {
        return `${mainSha}\trefs/heads/main`;
      }
      if (command === 'git' && args[0] === 'init') {
        mkdirSync(args[2], {recursive: true});
        return '';
      }
      if (command === 'git') return '';
      if (command === 'fake-python' && args.includes('-S')) {
        return JSON.stringify({model: supportedKernelFormats.model + 1, answers: supportedKernelFormats.answers});
      }
      throw Error(`Should not have reached build step: ${command} ${args.join(' ')}`);
    },
  }), new RegExp(`Kernel revision ${mainSha}.*--kernel-ref main.*Omit --kernel-ref`));
  assert.ok(skewCalls.some(([cmd, arg]) => cmd === 'git' && arg === 'ls-remote'));
  assert.ok(skewCalls.every(([, ...args]) => !args.includes('venv') && !args.includes('wheel')));
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'current.json'), 'utf8')), currentAfterDefault);
});

test('resolveKernelCliPython prefers explicit python, then env.PYTHON, then prepared runtime, and annotates missing-module errors', () => {
  const resolver = () => ({python: '/prepared/venv/python'});
  assert.equal(resolveKernelCliPython({python: '/explicit/py', env: {PYTHON: '/env/py'}, runtimeResolver: resolver}), '/explicit/py');
  assert.equal(resolveKernelCliPython({env: {PYTHON: '/env/py'}, runtimeResolver: resolver}), '/env/py');
  assert.equal(resolveKernelCliPython({env: {}, runtimeResolver: resolver}), '/prepared/venv/python');
  assert.equal(
    resolveKernelCliPython({env: {}, runtimeResolver: () => { throw Error('missing'); }}),
    process.platform === 'win32' ? 'python' : 'python3',
  );
  assert.deepEqual(
    extractGameRuntimeArg(['--season', 'example', '--game-runtime', '/custom/rt', '--text']),
    {gameRuntime: '/custom/rt', forwardedArgs: ['--season', 'example', '--text']},
  );
  const hinted = withPythonImportHint({status: 1, stderr: "ModuleNotFoundError: No module named 'game_model'\n"}, '/sys/python');
  assert.match(hinted.stderr, /Python interpreter "\/sys\/python"/);
  assert.match(hinted.stderr, /--prepare-game-runtime/);
  const ocpHinted = withPythonImportHint({status: 1, stderr: "ModuleNotFoundError: No module named 'OCP'\n"}, '/sys/python');
  assert.match(ocpHinted.stderr, /set PYTHON/);
  const ok = withPythonImportHint({status: 0, stderr: ''}, '/sys/python');
  assert.equal(ok.stderr, '');
});

test('prepareGameRuntime installs unified toolchains, upgrades legacy receipts, supports --refresh-runtime, and falls back gracefully',
  {skip: !supportsGame && 'The kernel wrapper requires Node 22+'}, t => {
  // Catches missing toolchain installs, stale non-unified receipts not upgrading, or --refresh-runtime accepted without --prepare-game-runtime.
  assert.throws(() => parseArgs(['--task', 'game-model', '--refresh-runtime']), /--refresh-runtime requires --prepare-game-runtime/);
  assert.deepEqual(
    parseArgs(['--task', 'game-model', '--prepare-game-runtime', '--refresh-runtime']),
    {task: 'game-model', prepareGameRuntime: true, refreshRuntime: true, expected: {}}
  );

  const root = directory(t);
  let wheelBuilds = 0;
  const fakeExec = ({failRobotFull = false} = {}) => (command, args) => {
    if (command === 'fake-python' && args.some(a => a.includes('sys._base_executable'))) {
      return JSON.stringify({version: '3.14.10', executable: 'fake-base-python'});
    }
    if (command === 'git' && args[0] === 'init') {
      const srcDir = args[2];
      mkdirSync(path.join(srcDir, 'skills/season-rules-breakdown/scripts/manualpdf'), {recursive: true});
      writeFileSync(
        path.join(srcDir, 'skills/season-rules-breakdown/scripts/manualpdf/preflight.py'),
        'REQUIRED = {\n    "pdfplumber": "0.11.11",\n    "pdfminer.six": "20260107",\n    "pypdfium2": "5.15.2",\n    "pillow": "13.0.0",\n}\n'
      );
      return '';
    }
    if (command === 'git') return '';
    if (command === 'fake-python' && args.includes('-S')) return JSON.stringify(supportedKernelFormats);
    if (command === 'fake-python' && args.includes('venv')) return '';
    if (args.includes('wheel')) {
      wheelBuilds++;
      writeFileSync(path.join(args[args.indexOf('--wheel-dir') + 1], wheel), `wheel-${wheelBuilds}`);
      return '';
    }
    if (args.includes('install')) {
      if (failRobotFull && args.some(a => a.includes('frc-dev-kernel[robot,nt]'))) {
        throw Error('optional extra wheel unavailable');
      }
      return '';
    }
    throw Error(`Unexpected command: ${command} ${args.join(' ')}`);
  };

  assert.deepEqual(readManualConverterPins(null), MANUAL_CONVERTER_PINS);
  prepareGameRuntime({root, python: 'fake-python', execRunner: fakeExec({failRobotFull: true}), generationInspector: () => ({})});
  const gen1 = JSON.parse(readFileSync(path.join(root, 'current.json'), 'utf8')).generation;
  const r1 = JSON.parse(readFileSync(path.join(root, gen1, 'runtime.json'), 'utf8'));
  assert.deepEqual(r1.toolchains, {mujoco: true, cadRender: true, robotCode: 'core', manualConverter: true});
  assert.equal(wheelBuilds, 1);

  // Control: calling again on a complete unified receipt with the same revision/base skips rebuild.
  const sameResolver = () => ({interpreter: {baseExecutable: 'fake-base-python'}});
  prepareGameRuntime({root, python: 'fake-python', execRunner: fakeExec(), runtimeResolver: sameResolver, generationInspector: () => ({})});
  assert.equal(wheelBuilds, 1);

  // Calling with force: true (--refresh-runtime) forces a rebuild even when receipt is complete.
  prepareGameRuntime({root, python: 'fake-python', force: true, execRunner: fakeExec(), runtimeResolver: sameResolver, generationInspector: () => ({})});
  const gen2 = JSON.parse(readFileSync(path.join(root, 'current.json'), 'utf8')).generation;
  assert.notEqual(gen2, gen1);
  assert.equal(wheelBuilds, 2);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, gen2, 'runtime.json'), 'utf8')).toolchains,
    {mujoco: true, cadRender: true, robotCode: 'full', manualConverter: true});

  // Legacy receipt without toolchains triggers upgrade automatically without --refresh-runtime.
  const r2Path = path.join(root, gen2, 'runtime.json');
  const r2Legacy = JSON.parse(readFileSync(r2Path, 'utf8'));
  delete r2Legacy.toolchains;
  writeFileSync(r2Path, JSON.stringify(r2Legacy));
  prepareGameRuntime({root, python: 'fake-python', execRunner: fakeExec(), runtimeResolver: sameResolver, generationInspector: () => ({})});
  assert.equal(wheelBuilds, 3);
});

test('pruneGameRuntime removes incomplete generations instead of keeping them as fallback', t => {
  // Catches partial/broken runtime-* directories occupying the keep:1 fallback slot.
  // Control: the newest complete superseded generation is still retained.
  const root = directory(t);
  const current = path.join(root, 'runtime-current');
  const validFallback = path.join(root, 'runtime-valid');
  const brokenNoReceipt = path.join(root, 'runtime-broken-a');
  const brokenNoWheel = path.join(root, 'runtime-broken-b');
  for (const dir of [current, validFallback, brokenNoReceipt, brokenNoWheel]) mkdirSync(dir, {recursive: true});
  writeFileSync(path.join(root, 'current.json'), JSON.stringify({generation: 'runtime-current'}));
  writeFileSync(path.join(current, 'runtime.json'), JSON.stringify({wheel}));
  writeFileSync(path.join(current, wheel), 'cur');
  writeFileSync(path.join(validFallback, 'runtime.json'), JSON.stringify({wheel}));
  writeFileSync(path.join(validFallback, wheel), 'fb');
  writeFileSync(path.join(brokenNoWheel, 'runtime.json'), JSON.stringify({wheel}));

  const result = pruneGameRuntime({root, keep: 1, minAgeMs: 0});
  assert.ok(result.pruned.includes('runtime-broken-a'));
  assert.ok(result.pruned.includes('runtime-broken-b'));
  assert.ok(result.skipped.includes('runtime-valid'));
  assert.equal(result.current, 'runtime-current');
});
