/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  ensureSeasonInstalled,
  extractMissingSeasonFromStderr,
  inferSeasonFromArgs,
  runKernelPythonWithAutoSeason,
} from '../scripts/prepare-game-runtime.mjs';
import {runSeedCast} from '../scripts/seed-cast.mjs';
import {runProposalCheck} from '../scripts/proposal-check.mjs';
import {GameRuntimeError} from '../scripts/game-runtime.mjs';

test('ensureSeasonInstalled auto-installs missing season once and skips when already installed', () => {
  // Failure caught: failing with NotInstalled on a fresh runtime instead of auto-installing the requested season once.
  const installed = new Set(['2099']);
  let installCalls = 0;
  const runtimeResolver = () => ({python: '/fake/python', seasons: [...installed].sort()});
  const installer = ({seasons}) => {
    installCalls++;
    for (const s of seasons) installed.add(s);
    return seasons;
  };

  // Already present -> no install call
  const r1 = ensureSeasonInstalled({root: '/fake/rt', season: '2099', runtimeResolver, installer});
  assert.equal(r1.installed, false);
  assert.equal(installCalls, 0);

  // Missing -> auto-installs once
  const r2 = ensureSeasonInstalled({root: '/fake/rt', season: '2098', runtimeResolver, installer});
  assert.equal(r2.installed, true);
  assert.equal(installCalls, 1);
  assert.ok(r2.runtime.seasons.includes('2098'));

  // Control: if installer does not add the season, throws missing-season instead of silently succeeding
  assert.throws(
    () => ensureSeasonInstalled({
      root: '/fake/rt',
      season: '2097',
      runtimeResolver,
      installer: () => [],
    }),
    err => err instanceof GameRuntimeError && err.code === 'missing-season',
  );
});

test('inferSeasonFromArgs and extractMissingSeasonFromStderr handle CLI flags, kickoff JSON, and Python errors', t => {
  // Failure caught: missing season ID extraction from --from-kickoff or Python NotInstalled stderr.
  const dir = mkdtempSync(path.join(tmpdir(), 'auto-season-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const selPath = path.join(dir, 'game-selection.json');
  writeFileSync(selPath, JSON.stringify({season: '2096'}), 'utf8');

  assert.equal(inferSeasonFromArgs(['--season', '2095']), '2095');
  assert.equal(inferSeasonFromArgs(['--season=2094']), '2094');
  assert.equal(inferSeasonFromArgs(['--from-kickoff', selPath]), '2096');
  assert.equal(extractMissingSeasonFromStderr('game_model.installed.NotInstalled: no season demo-c is installed; installed: none'), 'demo-c');
  assert.equal(extractMissingSeasonFromStderr('unrelated syntax error'), null);
});

test('runKernelPythonWithAutoSeason, seed-cast, and proposal-check retry once after auto-installing missing season', () => {
  // Failure caught: CLI wrappers failing instead of installing a missing season pack once and retrying.
  const installed = new Set();
  const installs = [];
  const spawns = [];
  const runtimeResolver = () => ({python: '/fake/python', seasons: [...installed].sort()});
  const installer = ({seasons}) => {
    installs.push(...seasons);
    for (const s of seasons) installed.add(s);
    return seasons;
  };

  // Pre-install path via --season
  const res1 = runKernelPythonWithAutoSeason({
    exe: '/fake/python',
    scriptPath: '/fake/script.py',
    forwardedArgs: ['--season', '2091'],
    runtimeResolver,
    installer,
    spawn: (_exe, args) => {
      spawns.push(args);
      return {status: 0, stdout: 'ok', stderr: '', error: null};
    },
  });
  assert.equal(res1.status, 0);
  assert.deepEqual(installs, ['2091']);
  assert.equal(spawns.length, 1);

  // Reactive retry path when stderr reports NotInstalled
  let attempt = 0;
  const res2 = runKernelPythonWithAutoSeason({
    exe: '/fake/python',
    scriptPath: '/fake/script.py',
    forwardedArgs: ['--input', 'blob.dat'],
    runtimeResolver,
    installer,
    spawn: () => {
      attempt++;
      if (attempt === 1) return {status: 1, stdout: '', stderr: 'NotInstalled: no season demo-b is installed; installed: demo-a', error: null};
      return {status: 0, stdout: 'retried-ok', stderr: '', error: null};
    },
  });
  assert.equal(res2.status, 0);
  assert.equal(attempt, 2);
  assert.ok(installed.has('demo-b'));

  // seed-cast wrapper triggers auto-install
  const seedRes = runSeedCast(['--season', '2090'], {
    runtimeResolver,
    installer,
    spawn: () => ({status: 0, stdout: 'seeded', stderr: '', error: null}),
  });
  assert.equal(seedRes.status, 0);
  assert.ok(installed.has('2090'));

  // proposal-check wrapper triggers auto-install
  const propRes = runProposalCheck(['--season', '2089'], {
    runtimeResolver,
    installer,
    spawn: () => ({status: 0, stdout: 'checked', stderr: '', error: null}),
  });
  assert.equal(propRes.status, 0);
  assert.ok(installed.has('2089'));
});
