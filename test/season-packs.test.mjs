/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pinnedKernelRevision, resolveGameRuntime, supportedKernelFormats} from '../scripts/game-runtime.mjs';
import {installSeasonPacks} from '../scripts/prepare-game-runtime.mjs';
import {inspectEnvironment, parseArgs} from '../scripts/setup-health.mjs';
import {runFieldHydrate} from '../scripts/field-hydrate.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function makePreparedRuntime(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'season-pack-rt-')));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const gen = path.join(root, 'runtime-fixture');
  const wheel = 'frc_design_kernel-0.1.0-py3-none-any.whl';
  mkdirSync(gen, {recursive: true});
  const bytes = 'core-wheel-without-seasons';
  writeFileSync(path.join(gen, wheel), bytes);
  writeFileSync(path.join(gen, 'runtime.json'), JSON.stringify({
    format: 'agent-frc/game-runtime@1',
    revision: pinnedKernelRevision,
    wheel,
    artifacts: {[wheel]: sha256(bytes)},
  }));
  writeFileSync(path.join(root, 'current.json'), JSON.stringify({generation: 'runtime-fixture'}));
  const python = path.join(gen, 'python', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  return {root, python};
}

test('bare decoupled core runtime with zero installed seasons reports ready and guides on-demand install', t => {
  const {root, python} = makePreparedRuntime(t);
  const run = (_exe, args) => {
    if (args[2]?.endsWith('python-health.py')) {
      return {
        status: 0,
        stdout: JSON.stringify({
          interpreter: {executable: python, version: '3.14.10', virtualEnvironment: true},
          kernel: {modelVersion: supportedKernelFormats.model, answersVersion: supportedKernelFormats.answers, distributionVersion: '0.1.0'},
        }),
      };
    }
    if (args[4] === 'seasons') return {status: 0, stdout: ''};
    throw Error(`Unexpected call: ${args.join(' ')}`);
  };

  const report = inspectEnvironment({task: 'game-model', gameRuntime: root, run});
  assert.equal(report.ready, true);
  assert.deepEqual(report.gameModel.seasons, []);

  const rt = resolveGameRuntime({root, run});
  assert.throws(
    () => rt.answers('practice'),
    {code: 'missing-season', message: /Available: none\..*--install-season/},
  );
});

test('parseArgs and installSeasonPacks validate options, reject traversal IDs, and install local/upstream packs', t => {
  const parsed = parseArgs(['--task', 'game-model', '--install-season', 'alpha', '--season-pack', 'pack.zip']);
  assert.deepEqual(parsed.installSeasons, ['alpha']);
  assert.deepEqual(parsed.seasonPacks, ['pack.zip']);
  assert.throws(() => parseArgs(['--task', 'core', '--install-season', 'alpha']), /require --task game-model/);

  // Control: reject path-traversal or leading-dash season IDs before touching git or Python.
  for (const bad of ['../evil', '-bad', 'a/b']) {
    assert.throws(() => installSeasonPacks({seasons: [bad], runtimeResolver: () => assert.fail('must not resolve')}), /Invalid season pack ID/);
  }

  const {root, python} = makePreparedRuntime(t);
  const calls = [];
  const fakeExec = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git') return '';
    if (args.includes('build')) {
      return JSON.stringify({packs: [{season: 'alpha', archive: 'alpha-model33.pack.zip', sha256: 'b'.repeat(64)}]});
    }
    if (args.includes('install')) {
      return JSON.stringify({season: 'alpha', directory: '/tmp/alpha'});
    }
    throw Error(`Unexpected exec: ${cmd} ${args.join(' ')}`);
  };
  const installed = installSeasonPacks({
    root,
    seasons: ['alpha'],
    packPaths: ['local-pack.zip'],
    execRunner: fakeExec,
    runtimeResolver: () => ({python, provenance: {revision: 'a'.repeat(40)}}),
  });
  assert.equal(installed.length, 2);
  assert.ok(calls.some(c => c[0] === 'git' && c[1] === 'sparse-checkout' && c[2] === 'set'));
  assert.ok(calls.some(c => c[0] === 'git' && c[1] === 'fetch' && c.includes('--filter=blob:none')));
});

test('field-hydrate.mjs --help prints clean usage without a stack trace', () => {
  const res = runFieldHydrate(['--help']);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Usage: node scripts\/field-hydrate\.mjs/);
  assert.equal(res.stderr, '');
});
