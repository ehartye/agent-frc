/**
 * @lane merge
 * @subject scripts/stage_preliminary_review.py
 * @subject scripts/stage-gate.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verdictReleaseFixture } from './fixtures/preliminary-release.mjs';

const stagingCommand = fileURLToPath(new URL('../scripts/stage_preliminary_review.py', import.meta.url));
const gateCheck = fileURLToPath(new URL('./fixtures/gate-reproduces.mjs', import.meta.url));
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

test('the season script publishes a checked release, records where its inputs are and sets design statuses', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'preliminary-releases-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const author = path.join(root, 'cad', 'preliminary-design');
  const site = path.join(root, 'docs', 'preliminary-design');
  await mkdir(author, { recursive: true });
  const fixture = (id, opts) => verdictReleaseFixture(root, id, opts);
  const stage = (...args) => spawnSync(python, [stagingCommand, '--base', author, ...args, ...(args.includes('effective') ? ['--gate-check', gateCheck] : [])], {encoding: 'utf8'});
  const listing = path.join(site, 'releases.json'), index = async () => JSON.parse((await readFile(listing, 'utf8')).replace(/"\d{4}-\d{2}-\d{2}"/g, '"DATE"'));
  const rev = number => ({number, date: 'DATE'});
  const designs = {1: {name: 'Tilting carriage'}, 2: {name: 'Swinging arm'}};

  // Staging refuses missing or unreviewed verdicts, stale verdicts, missing review scene and invalid scenes.
  const a = fixture('1.0');
  await rm(path.join(a.dir, 'records/layout-issue.json'));
  assert.match(stage('1.0').stderr, /No issued layout verdict/);
  fixture('1.0', {status: 'provisional'});
  assert.match(stage('1.0').stderr, /needs a layout-checked verdict/);
  fixture('1.0', {editVerdict: v => ({...v, inputs: {...v.inputs, planSha256: 'f'.repeat(64)}})});
  assert.match(stage('1.0').stderr, /verdict belongs to a different layout/);
  fixture('1.0');
  await rm(path.join(a.dir, 'review-scene.json.gz'));
  assert.match(stage('1.0').stderr, /Generate the review with preliminary-page/);
  fixture('1.0', {editVerdict: v => ({...v, weight: {...v.weight, rangeKg: [0, 1]}})});
  assert.match(stage('1.0', '--design-name', 'Tilting carriage').stderr, /Invalid review scene/);
  assert.ok(!existsSync(path.join(site, 'releases', '1.0')), 'a refused release publishes nothing');

  // A project's own review page is published with layout-verdict.json and inputs.
  fixture('1.0', {page: '<html>Our own review page</html>'});
  const staged = stage('1.0', '--design-name', 'Tilting carriage');
  assert.equal(staged.status, 0, staged.stderr);
  assert.match(staged.stdout, /Staged preliminary design Tilting carriage 1\.0 \(draft 1, in progress\)/);
  assert.equal(await readFile(path.join(site, 'releases', '1.0', 'index.html'), 'utf8'), '<html>Our own review page</html>');
  assert.deepEqual(JSON.parse(await readFile(path.join(site, 'releases', '1.0', 'release.json'))), {
    schema: 'agent-frc/preliminary-release@1', release: '1.0', issue: 'synthetic-1.0', phase: 'preliminary-design',
    check: {project: 'cad/preliminary-design/releases/1.0'},
    missionCases: [{name: 'deliver', trial: 'invented pull-in', accomplishes: 'delivered', objective: 'Raise the invented article'}]});
  for (const name of ['layout-verdict.json', 'review-scene.json.gz', 'design.json', 'judgement.json', 'requirements.json'])
    assert.ok(existsSync(path.join(site, 'releases', '1.0', name)), name);
  assert.deepEqual(await index(), {releases: ['1.0'], designs: {1: designs[1]}, revision: {'1.0': rev(1)}, designStatus: {'1.0': 'in-progress'}, current: '1.0'});

  // A second architecture takes the next major number and its own name.
  fixture('2.0');
  assert.equal(stage('2.0', '--design-name', 'Swinging arm').status, 0);
  assert.deepEqual(await index(), {releases: ['1.0', '2.0'], designs, revision: {'1.0': rev(1), '2.0': rev(1)}, designStatus: {'1.0': 'in-progress', '2.0': 'in-progress'}, current: '2.0'});

  // An in-progress release is revised in place: the same ID, no new entry, and a revision counted in the index.
  fixture('1.0', {page: '<html>Corrected page</html>'});
  assert.match(stage('1.0').stdout, /Revised preliminary design Tilting carriage 1\.0 in place \(draft 2, in progress\)/);
  assert.equal(await readFile(path.join(site, 'releases', '1.0', 'index.html'), 'utf8'), '<html>Corrected page</html>');
  assert.deepEqual((await index()).releases, ['1.0', '2.0']);
  assert.deepEqual((await index()).revision, {'1.0': rev(2), '2.0': rev(1)});
  const before = await readFile(listing, 'utf8');
  assert.match(stage('1.0').stdout, /Preliminary design Tilting carriage 1\.0 is unchanged \(draft 2\)/);
  assert.equal(await readFile(listing, 'utf8'), before);

  // Status changes edit the index only after the stage gate passes. An effective release supersedes the one that was.
  assert.equal(stage('--set-status', '1.0', 'effective').status, 0);
  const counted = {'1.0': rev(2), '2.0': rev(1)};
  assert.deepEqual(await index(), {releases: ['1.0', '2.0'], designs, revision: counted, designStatus: {'1.0': 'effective', '2.0': 'in-progress'}, accepted: {'1.0': 'DATE'}, current: '1.0'});
  fixture('1.0', {page: '<html>Edited after acceptance</html>'});
  assert.match(stage('1.0').stderr, /Tilting carriage 1\.0 is effective and no longer changes\. Work toward its next baseline is 1\.1, staged as a draft/);
  assert.equal(await readFile(path.join(site, 'releases', '1.0', 'index.html'), 'utf8'), '<html>Corrected page</html>');
  const promoted = stage('--set-status', '2.0', 'effective');
  assert.equal(promoted.status, 0, promoted.stderr);
  assert.match(promoted.stdout, /Preliminary design Swinging arm 2\.0 is effective; the site opens 2\.0/);
  assert.match(promoted.stdout, /Effective-readiness report for Swinging arm 2\.0 \(synthetic-2\.0\)/);
  assert.match(promoted.stdout, /^\[gate\] Preliminary design Swinging arm 2\.0: the full layout check ran on the committed design and reproduced the published verdict in \d+ s/m);
  assert.match(promoted.stdout, /On push: the project's workflow publishes the page\. Nothing is rerun\.\r?\n$/);
  assert.deepEqual(await index(), {releases: ['1.0', '2.0'], designs, revision: counted, designStatus: {'1.0': 'superseded', '2.0': 'effective'}, accepted: {'1.0': 'DATE', '2.0': 'DATE'}, current: '2.0'});
  assert.ok(existsSync(path.join(site, 'releases', '1.0', 'layout-verdict.json')), 'superseding a release keeps its published files');
  assert.match(stage('--set-status', '2.0', 'paused').stderr, /in-progress, effective, superseded, withdrawn/);
  assert.match(stage('--set-status', '9.0', 'effective').stderr, /Unknown release/);

  // Custom --site and --preliminary publish cleanly beside a showcase folder and wire up index.html + fonts.
  const custom = stage('2.0', '--design-name', 'Swinging arm', '--site', 'artifacts/showcase', '--preliminary', 'preliminary-design');
  assert.equal(custom.status, 0, custom.stderr);
  assert.ok(existsSync(path.join(root, 'artifacts/showcase/preliminary-design/index.html')));
  assert.ok(existsSync(path.join(root, 'artifacts/showcase/preliminary-design/fonts/fonts.css')));
  assert.ok(existsSync(path.join(root, 'artifacts/showcase/preliminary-design/releases/2.0/layout-verdict.json')));

  // A withdrawal is a status change with a reason. The index keeps the last commit that held the published files.
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'publish');
  const published = git('rev-parse', 'HEAD');
  assert.match(stage('--set-status', '2.0', 'withdrawn').stderr, /Give the reason for a withdrawal with --reason/);
  assert.match(stage('--set-status', '1.0', 'effective', '--reason', 'x').stderr, /--reason applies to a withdrawal/);
  const withdrawn = stage('--set-status', '2.0', 'withdrawn', '--reason', 'Invented reason: the lane moved.');
  assert.equal(withdrawn.status, 0, withdrawn.stderr);
  assert.deepEqual(await index(), {releases: ['1.0', '2.0'], designs, revision: counted, designStatus: {'1.0': 'superseded', '2.0': 'withdrawn'}, accepted: {'1.0': 'DATE', '2.0': 'DATE'},
    reason: {'2.0': 'Invented reason: the lane moved.'}, lastCommit: {'2.0': published}, current: '1.0'});
  assert.ok(!existsSync(path.join(site, 'releases', '2.0')), 'the published files leave the site; nothing is archived there');
  assert.ok(existsSync(path.join(author, 'releases', '2.0', 'judgement.json')), 'the checked inputs stay');
  assert.match(stage('2.0').stderr, /Swinging arm 2\.0 is withdrawn and no longer changes/);
  assert.match(stage('1.0').stderr, /Tilting carriage 1\.0 is superseded and no longer changes/);

  fixture('3.0');
  fixture('4.0');
  assert.equal(stage('3.0', '--design-name', 'Sliding gate').status, 0);
  assert.deepEqual((await index()).revision['3.0'], {number: 1, date: 'DATE', commit: published});
  assert.equal(stage('4.0', '--design-name', 'Rolling cradle').status, 0);
  assert.equal(stage('--set-status', '3.0', 'superseded').status, 0);
  assert.deepEqual([(await index()).designStatus['3.0'], (await index()).designStatus['4.0'], (await index()).current], ['superseded', 'in-progress', '4.0']);
  assert.ok(existsSync(path.join(site, 'releases', '3.0', 'layout-verdict.json')));
});
