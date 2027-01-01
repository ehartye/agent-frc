/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {gameRuntimeRoot, pinnedKernelRevision, runtimeFormat, supportedKernelFormats} from '../scripts/game-runtime.mjs';
import {installedSeasonsOnDisk, pruneGameRuntime, withRuntimeLock} from '../scripts/prepare-game-runtime.mjs';
import {inspectEnvironment, inspectPluginCleanliness} from '../scripts/setup-health.mjs';
import {activeRuntime} from '../scripts/resolve-plugin-runtime.mjs';
import {designChecksBlock, inspect} from '../scripts/project-layout.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

test('gameRuntimeRoot reads optional gameRuntime from project-layout.json when env and arg are unset', () => {
  const dir = makeTempDir('agent-frc-rt-root-');
  const prevEnv = process.env.FRC_GAME_RUNTIME;
  const prevCwd = process.cwd();
  try {
    delete process.env.FRC_GAME_RUNTIME;
    writeFileSync(path.join(dir, 'project-layout.json'), JSON.stringify({gameRuntime: '.cache/game-runtime'}, null, 2));
    process.chdir(dir);
    assert.equal(gameRuntimeRoot(), path.resolve(dir, '.cache/game-runtime'));
    assert.equal(gameRuntimeRoot(path.join(dir, 'explicit')), path.resolve(dir, 'explicit'));
  } finally {
    process.chdir(prevCwd);
    if (prevEnv !== undefined) process.env.FRC_GAME_RUNTIME = prevEnv;
    rmSync(dir, {recursive: true, force: true});
  }
});

test('withRuntimeLock blocks concurrent preparation and cleans up stale dead-PID lock', () => {
  const dir = makeTempDir('agent-frc-lock-');
  try {
    let innerRan = false;
    withRuntimeLock(dir, () => {
      innerRan = true;
      assert.throws(() => withRuntimeLock(dir, () => {}), /already in progress/);
    });
    assert.equal(innerRan, true);

    // Dead PID lock is automatically cleared.
    writeFileSync(path.join(dir, 'prepare.lock'), JSON.stringify({pid: 99999999, at: 0}) + '\n');
    let recovered = false;
    withRuntimeLock(dir, () => { recovered = true; });
    assert.equal(recovered, true);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('installedSeasonsOnDisk and pruneGameRuntime preserve active and newest fallback generation', () => {
  const dir = makeTempDir('agent-frc-prune-');
  try {
    const gen1 = path.join(dir, 'runtime-001');
    const gen2 = path.join(dir, 'runtime-002');
    const gen3 = path.join(dir, 'runtime-003');
    for (const g of [gen1, gen2, gen3]) mkdirSync(g, {recursive: true});
    for (const g of [gen1, gen2]) {
      writeFileSync(path.join(g, 'runtime.json'), JSON.stringify({wheel: 'frc_design_kernel-0.1.0-py3-none-any.whl'}));
      writeFileSync(path.join(g, 'frc_design_kernel-0.1.0-py3-none-any.whl'), 'fixture');
    }

    const oldTime = new Date(Date.now() - 60 * 60 * 1000);
    const midTime = new Date(Date.now() - 30 * 60 * 1000);
    utimesSync(gen1, oldTime, oldTime);
    utimesSync(gen2, midTime, midTime);

    writeFileSync(path.join(gen3, 'runtime.json'), JSON.stringify({
      seasonPacks: {'alpha-pack': {installedAt: 'now'}}
    }));
    const diskSeason = path.join(gen3, 'python', 'share', 'game_model', 'seasons', 'beta-pack');
    mkdirSync(diskSeason, {recursive: true});
    writeFileSync(path.join(diskSeason, 'snapshot.json'), '{}');
    writeFileSync(path.join(dir, 'current.json'), JSON.stringify({generation: 'runtime-003'}));

    assert.deepEqual(installedSeasonsOnDisk(dir), ['alpha-pack', 'beta-pack']);

    const result = pruneGameRuntime({root: dir, keep: 1, minAgeMs: 15 * 60 * 1000});
    assert.deepEqual(result.pruned, ['runtime-001']);
    assert.equal(result.current, 'runtime-003');
    assert.deepEqual(result.skipped, ['runtime-002']);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('inspectEnvironment reports stale-kernel when prepared revision differs from pinnedKernelRevision', () => {
  const dir = makeTempDir('agent-frc-stale-');
  try {
    const gen = path.join(dir, 'runtime-old');
    const binDir = path.join(gen, 'python', process.platform === 'win32' ? 'Scripts' : 'bin');
    mkdirSync(binDir, {recursive: true});
    const py = path.join(binDir, process.platform === 'win32' ? 'python.exe' : 'python');
    writeFileSync(py, '');
    const wheel = 'frc_design_kernel-0.0.1-py3-none-any.whl';
    writeFileSync(path.join(gen, wheel), 'wheel-bytes');
    const oldRev = '0'.repeat(40);
    writeFileSync(path.join(gen, 'runtime.json'), JSON.stringify({
      format: 2,
      revision: oldRev,
      wheel,
      mujoco: false,
      artifacts: {[wheel]: 'ignored-by-mock'}
    }));
    writeFileSync(path.join(dir, 'current.json'), JSON.stringify({generation: 'runtime-old'}));

    const fakeRun = (cmd, args) => {
      if (args.includes('--game-runtime')) {
        return {
          status: 0,
          stdout: JSON.stringify({
            interpreter: {version: '3.14.0', baseExecutable: py, virtualEnvironment: true},
            kernel: {
              distributionVersion: '0.0.1',
              modelVersion: supportedKernelFormats.model,
              answersVersion: supportedKernelFormats.answers
            }
          }),
          stderr: ''
        };
      }
      if (args.includes('seasons')) {
        return {status: 0, stdout: '', stderr: ''};
      }
      return {status: 1, stdout: '', stderr: ''};
    };

    const sha256 = execFileSync(process.execPath, ['-e', `
      const crypto = require('node:crypto'), fs = require('node:fs');
      process.stdout.write(crypto.createHash('sha256').update(fs.readFileSync(process.argv[1])).digest('hex'));
    `, path.join(gen, wheel)], {encoding: 'utf8'});
    writeFileSync(path.join(gen, 'runtime.json'), JSON.stringify({
      format: runtimeFormat,
      revision: oldRev,
      wheel,
      mujoco: false,
      artifacts: {[wheel]: sha256}
    }));

    const report = inspectEnvironment({task: 'game-model', gameRuntime: dir, run: fakeRun});
    assert.equal(report.ready, false);
    assert.equal(report.gameModel.status, 'stale-kernel');
    assert.equal(report.gameModel.pinnedRevision, pinnedKernelRevision);
    assert.equal(report.gameModel.generations, 1);
    assert.ok(report.nextSteps.some(step => step.required === true && step.action.includes(pinnedKernelRevision)));
    assert.ok(report.nextSteps.some(step => step.action.includes('--install-season')));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('inspectPluginCleanliness and activeRuntime warn when cache contains node_modules, .git, or local artifacts', () => {
  const dir = makeTempDir('agent-frc-cache-');
  try {
    const cacheDir = path.join(dir, 'cache');
    const pluginDir = path.join(cacheDir, 'local-market', 'agent-frc', '0.170.0');
    mkdirSync(path.join(pluginDir, '.codex-plugin'), {recursive: true});
    mkdirSync(path.join(pluginDir, '.git'), {recursive: true});
    mkdirSync(path.join(pluginDir, 'node_modules'), {recursive: true});
    mkdirSync(path.join(pluginDir, 'artifacts', 'scratch'), {recursive: true});
    writeFileSync(path.join(pluginDir, '.codex-plugin', 'plugin.json'), JSON.stringify({name: 'agent-frc', version: '0.170.0'}));

    const cleanWarnings = inspectPluginCleanliness(pluginDir);
    assert.equal(cleanWarnings.length, 2);

    const inventory = {
      installed: [{pluginId: 'agent-frc@local-market', name: 'agent-frc', marketplaceName: 'local-market', version: '0.170.0', installed: true, enabled: true}]
    };
    const resolved = activeRuntime(inventory, 'local-market', cacheDir);
    assert.equal(resolved.warnings.length, 3);
    assert.ok(resolved.warnings.some(w => w.includes('.git/')));
    assert.ok(resolved.warnings.some(w => w.includes('node_modules/')));
    assert.ok(resolved.warnings.some(w => w.includes('artifacts/')));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('project-layout init adds .wiki-master.json to .gitignore and flags uncommitted workflow and tracked artifacts guidance', () => {
  const dir = makeTempDir('agent-frc-proj-');
  try {
    execFileSync('git', ['init', '--quiet', dir]);
    const stdout = execFileSync(process.execPath, [path.join(REPO, 'scripts', 'project-layout.mjs'), 'init', dir], {encoding: 'utf8'});
    const gitignore = readFileSync(path.join(dir, '.gitignore'), 'utf8');
    assert.ok(gitignore.includes('/.wiki-master.json'));
    assert.ok(stdout.includes('git add -A && git commit'));
    assert.ok(stdout.includes('Optional CI'));

    const issues = inspect(dir);
    assert.ok(issues.some(i => i.includes('docs/workflow.md')));
    assert.ok(designChecksBlock.includes('When the project has CI configured'));

    // Staging a file under artifacts/ triggers guidance referencing evidenceFolders
    writeFileSync(path.join(dir, 'artifacts', 'sample.txt'), 'hi\n');
    execFileSync('git', ['-C', dir, 'add', '-f', 'artifacts/sample.txt']);
    const afterStage = inspect(dir);
    assert.ok(afterStage.some(i => i.includes('evidenceFolders')));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('repository workflow action SHAs stay aligned with templates/project-ci/ci.yml', () => {
  const templateCi = readFileSync(path.join(REPO, 'templates', 'project-ci', 'ci.yml'), 'utf8');
  const checkoutPin = /uses:\s+(actions\/checkout@[a-f0-9]{40})/.exec(templateCi)?.[1];
  const nodePin = /uses:\s+(actions\/setup-node@[a-f0-9]{40})/.exec(templateCi)?.[1];
  const uploadPagesPin = /uses:\s+(actions\/upload-pages-artifact@[a-f0-9]{40})/.exec(templateCi)?.[1];
  const deployPagesPin = /uses:\s+(actions\/deploy-pages@[a-f0-9]{40})/.exec(templateCi)?.[1];
  assert.ok(checkoutPin && nodePin && uploadPagesPin && deployPagesPin);

  for (const wf of ['workflow-guide.yml', 'branch-scan.yml', 'release-tag.yml']) {
    const text = readFileSync(path.join(REPO, '.github', 'workflows', wf), 'utf8');
    for (const match of text.matchAll(/uses:\s+(actions\/(?:checkout|setup-node|upload-pages-artifact|deploy-pages)@[a-f0-9]{40})/g)) {
      const ref = match[1];
      if (ref.startsWith('actions/checkout@')) assert.equal(ref, checkoutPin, `${wf} checkout pin drift`);
      if (ref.startsWith('actions/setup-node@')) assert.equal(ref, nodePin, `${wf} setup-node pin drift`);
      if (ref.startsWith('actions/upload-pages-artifact@')) assert.equal(ref, uploadPagesPin, `${wf} upload-pages-artifact pin drift`);
      if (ref.startsWith('actions/deploy-pages@')) assert.equal(ref, deployPagesPin, `${wf} deploy-pages pin drift`);
    }
  }
});
