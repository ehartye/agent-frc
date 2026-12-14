/**
 * @lane merge
 * @subject scripts/stage_preliminary_review.py
 * @subject scripts/stage-gate.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verdictReleaseFixture } from './fixtures/preliminary-release.mjs';

const stagingCommand = fileURLToPath(new URL('../scripts/stage_preliminary_review.py', import.meta.url));
const gateCheck = fileURLToPath(new URL('./fixtures/gate-reproduces.mjs', import.meta.url));
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

async function season(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'design-versions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const author = path.join(root, 'cad', 'preliminary-design'), site = path.join(root, 'docs', 'preliminary-design');
  await mkdir(author, { recursive: true });
  const fixture = (id, {page = '<html>Review of ' + id + '</html>', step = 'step of ' + id} = {}) =>
    verdictReleaseFixture(root, id, {page, stepContent: step}).dir;
  const stage = (...args) => spawnSync(python, [stagingCommand, '--base', author, ...args, ...(args.includes('effective') ? ['--gate-check', gateCheck] : [])], {encoding: 'utf8'});
  const listing = path.join(site, 'releases.json');
  const index = async () => JSON.parse((await readFile(listing, 'utf8')).replace(/"\d{4}-\d{2}-\d{2}"/g, '"DATE"'));
  const edit = async change => writeFile(listing, JSON.stringify(change(JSON.parse(await readFile(listing, 'utf8')))));
  const ok = run => { assert.equal(run.status, 0, run.stderr); return run.stdout; };
  return {root, author, site, fixture, stage, index, edit, ok};
}
const rev = number => ({number, date: 'DATE'});

test('a version is staged under MAJOR.MINOR and its architecture is named once', async t => {
  const s = await season(t);
  s.fixture('1.0');
  assert.match(s.stage('1.0').stderr, /Name design 1 with --design-name "NAME": a short name in words for the architecture/);
  assert.match(s.stage('1.0', '--design-name', ' ').stderr, /Give the design a short name in words/);
  assert.ok(!existsSync(path.join(s.site, 'releases')), 'an unnamed design publishes nothing');
  assert.match(s.ok(s.stage('1.0', '--design-name', 'Tilting  carriage')), /^Staged preliminary design Tilting carriage 1\.0 \(draft 1, in progress\)\r?\nBefore pushing, run the publication check: node PLUGIN\/scripts\/design-publication\.mjs check \.\r?\nOn push: the project's workflow publishes the page\. Nothing is rerun\.\r?\n$/);
  assert.deepEqual(await s.index(), {releases: ['1.0'], designs: {1: {name: 'Tilting carriage'}}, revision: {'1.0': rev(1)},
    designStatus: {'1.0': 'in-progress'}, current: '1.0'});
  const record = JSON.parse(await readFile(path.join(s.site, 'releases', '1.0', 'release.json')));
  assert.deepEqual([record.release, record.check], ['1.0', {project: 'cad/preliminary-design/releases/1.0'}]);

  s.fixture('1.0', {page: '<html>Second draft</html>'});
  assert.match(s.ok(s.stage('1.0')), /Revised preliminary design Tilting carriage 1\.0 in place \(draft 2, in progress\)/);
  assert.match(s.ok(s.stage('1.0', '--design-name', 'Tilting carriage')), /Preliminary design Tilting carriage 1\.0 is unchanged \(draft 2\)/);
  assert.deepEqual((await s.index()).revision, {'1.0': rev(2)});
  assert.match(s.stage('1.0', '--design-name', 'Swinging arm').stderr, /Design 1 is named "Tilting carriage"\. A name stays with its architecture/);
  for (const id of ['1.0.1', '01.0', '1.00', 'One.0']) assert.match(s.stage(id).stderr, /Use a version as the release ID: MAJOR\.MINOR, such as 1\.0/, id);
  assert.match(s.stage('--set-status', '1.0', 'effective', '--design-name', 'x').stderr, /--design-name goes with staging a version/);
});

test('drafts take no number: one in-progress version per architecture, and a new effective minor supersedes the last', async t => {
  const s = await season(t);
  s.fixture('1.0');
  s.ok(s.stage('1.0', '--design-name', 'Tilting carriage'));
  s.fixture('1.1');
  assert.match(s.stage('1.1').stderr, /Tilting carriage 1\.0 is already in progress \(draft 1\)\. Revise it in place: stage 1\.0 again\. A draft takes no number; a new number is for a new effective baseline or a new architecture/);
  assert.ok(!existsSync(path.join(s.site, 'releases', '1.1')));
  assert.deepEqual((await s.index()).releases, ['1.0']);

  const accepted = s.ok(s.stage('--set-status', '1.0', 'effective'));
  assert.match(accepted, /Preliminary design Tilting carriage 1\.0 is effective; the site opens 1\.0/);
  assert.match(accepted, /Work toward the next baseline of Tilting carriage is 1\.1, staged as drafts until it is accepted\. A different architecture is 2\.0 with its own name\./);
  assert.match(accepted, /Effective-readiness report for Tilting carriage 1\.0 \(/);
  assert.match(accepted, /^\[gate\] Preliminary design Tilting carriage 1\.0: the full layout check ran on the committed design and reproduced the published verdict in \d+ s \(guideline: about 15 minutes at a stage gate\)\.$/m);
  assert.match(accepted, /On push: the project's workflow publishes the page\. Nothing is rerun\.\r?\n$/);
  s.fixture('1.0', {page: '<html>Edited after acceptance</html>'});
  assert.match(s.stage('1.0').stderr, /Tilting carriage 1\.0 is effective and no longer changes\. Work toward its next baseline is 1\.1, staged as a draft/);

  assert.match(s.ok(s.stage('1.1')), /^Staged preliminary design Tilting carriage 1\.1 \(draft 1, in progress\)\r?\nBefore pushing, run the publication check: node PLUGIN\/scripts\/design-publication\.mjs check \.\r?\nOn push: the project's workflow publishes the page\. Nothing is rerun\.\r?\n$/);
  s.fixture('1.1', {page: '<html>Second draft of 1.1</html>'});
  assert.match(s.ok(s.stage('1.1')), /\(draft 2, in progress\)/);
  assert.deepEqual([(await s.index()).designStatus, (await s.index()).current], [{'1.0': 'effective', '1.1': 'in-progress'}, '1.0']);
  s.ok(s.stage('--set-status', '1.1', 'effective'));
  assert.deepEqual(await s.index(), {releases: ['1.0', '1.1'], designs: {1: {name: 'Tilting carriage'}}, revision: {'1.0': rev(1), '1.1': rev(2)},
    designStatus: {'1.0': 'superseded', '1.1': 'effective'}, accepted: {'1.0': 'DATE', '1.1': 'DATE'}, current: '1.1'});

  s.fixture('1.3');
  assert.match(s.ok(s.stage('1.3')), /Note: the version after 1\.1 is 1\.2; 1\.3 skips a number\./);
  s.fixture('1.2');
  s.ok(s.stage('--set-status', '1.3', 'effective'));
  assert.match(s.stage('1.2').stderr, /Version 1\.2 comes before 1\.3, which is already listed\. The next version of Tilting carriage is 1\.4/);
  s.fixture('1.4');
  s.ok(s.stage('1.4'));
  assert.match(s.stage('--set-status', '1.1', 'in-progress').stderr, /Tilting carriage 1\.4 is already in progress\. One architecture has one in-progress version/);

  s.fixture('2.0');
  assert.match(s.stage('2.0').stderr, /Name design 2 with --design-name/);
  const restarted = s.ok(s.stage('2.0', '--design-name', 'Swinging arm'));
  assert.match(restarted, /Staged preliminary design Swinging arm 2\.0 \(draft 1, in progress\)/);
  assert.match(restarted, /Note: Tilting carriage 1\.4 is still in progress\. If the team has left that architecture, mark it superseded or withdraw it\./);
  assert.deepEqual((await s.index()).designs, {1: {name: 'Tilting carriage'}, 2: {name: 'Swinging arm'}});
  s.fixture('4.1');
  const skipped = s.ok(s.stage('4.1', '--design-name', 'Swinging arm'));
  assert.match(skipped, /Note: design 2 is also named "Swinging arm"/);
  assert.match(skipped, /Note: the first version of an architecture is 4\.0/);
  assert.match(skipped, /Note: the next architecture after design 2 is 3\.0; 4\.1 skips a number\./);
});

test('a release is removed after its design is staged under another ID, with no redirect', async t => {
  const s = await season(t);
  s.fixture('1.0', {step: 'the carriage'});
  s.ok(s.stage('1.0', '--design-name', 'Tilting carriage'));
  s.fixture('2.0', {step: 'the carriage'});
  s.ok(s.stage('2.0', '--design-name', 'Swinging arm'));
  assert.match(s.stage('--remove', '9.0').stderr, /Unknown release: 9\.0/);
  assert.match(s.stage('--remove', '1.0', '--replaced-by', '1.0').stderr, /--replaced-by names a listed release other than the one removed/);
  assert.match(s.stage('2.0', '--replaced-by', '1.0').stderr, /--replaced-by goes with --remove/);
  const removed = s.ok(s.stage('--remove', '1.0'));
  assert.match(removed, /Removed preliminary design Tilting carriage 1\.0\. Its folders docs\/preliminary-design\/releases\/1\.0 and cad\/preliminary-design\/releases\/1\.0 are deleted and no redirect is left/);
  assert.ok(!existsSync(path.join(s.site, 'releases', '1.0')) && !existsSync(path.join(s.author, 'releases', '1.0')));
  assert.deepEqual(await s.index(), {releases: ['2.0'], designs: {2: {name: 'Swinging arm'}}, revision: {'2.0': rev(1)},
    designStatus: {'2.0': 'in-progress'}, current: '2.0'});
  s.ok(s.stage('--remove', '2.0'));
  assert.deepEqual(await s.index(), {releases: []});

  s.fixture('1.0', {step: 'the carriage'});
  s.ok(s.stage('1.0', '--design-name', 'Tilting carriage'));
  s.ok(s.stage('--set-status', '1.0', 'effective'));
  await s.edit(i => ({...i, accepted: {'1.0': '2001-02-03'}}));
  assert.match(s.stage('--remove', '1.0').stderr, /Preliminary design Tilting carriage 1\.0 is or was the effective design\. Remove it only to rename it/);
  s.fixture('2.0', {step: 'a changed carriage'});
  s.ok(s.stage('2.0', '--design-name', 'Swinging arm'));
  assert.match(s.stage('--remove', '1.0', '--replaced-by', '2.0').stderr, /Release 2\.0 is in-progress\. Mark it effective before it replaces 1\.0/);
  s.ok(s.stage('--set-status', '2.0', 'effective'));
  assert.equal((await s.index()).designStatus['1.0'], 'superseded');
  assert.match(s.stage('--remove', '1.0').stderr, /is or was the effective design/, 'a superseded baseline that was accepted is guarded too');
  assert.match(s.stage('--remove', '1.0', '--replaced-by', '2.0').stderr, /checked on different STEP files/);
  assert.ok(existsSync(path.join(s.site, 'releases', '1.0', 'layout-verdict.json')), 'a refused removal deletes nothing');
});

test('an effective release is removed once the same STEP is effective under its new ID', async t => {
  const s = await season(t);
  s.fixture('1.0', {step: 'the carriage'});
  s.ok(s.stage('1.0', '--design-name', 'Tilting carriage'));
  s.ok(s.stage('--set-status', '1.0', 'effective'));
  await s.edit(i => ({...i, accepted: {'1.0': '2001-02-03'}}));
  s.fixture('2.0', {step: 'the carriage'});
  s.ok(s.stage('2.0', '--design-name', 'Swinging arm'));
  s.ok(s.stage('--set-status', '2.0', 'effective'));
  await mkdir(path.join(s.root, 'docs', 'detailed-design'), {recursive: true});
  await writeFile(path.join(s.root, 'docs', 'detailed-design', 'designs.json'), JSON.stringify({preliminary: {'1.0': '1.0'}}));
  const renamed = s.ok(s.stage('--remove', '1.0', '--replaced-by', '2.0'));
  assert.match(renamed, /Removed preliminary design Tilting carriage 1\.0, replaced by preliminary design Swinging arm 2\.0\./);
  assert.match(renamed, /Note: detailed design 1\.0 names preliminary release 1\.0\. Stage it again with --preliminary 2\.0\./);
  const after = JSON.parse(await readFile(path.join(s.site, 'releases.json'), 'utf8'));
  assert.deepEqual(after, {releases: ['2.0'], designs: {2: {name: 'Swinging arm'}}, revision: after.revision,
    designStatus: {'2.0': 'effective'}, accepted: {'2.0': '2001-02-03'}, current: '2.0'});
  assert.deepEqual(Object.keys(after.revision), ['2.0'], 'the index keeps no entry of the removed release');
  assert.ok(!existsSync(path.join(s.site, 'releases', '1.0')) && !existsSync(path.join(s.author, 'releases', '1.0')));
});

test('the inputs of a release are copied to a new release folder with their path references rewritten', async t => {
  const s = await season(t), sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const old = 'cad/preliminary-design/releases/1.0/', dir = path.join(s.root, old);
  await mkdir(path.join(dir, 'notes'), {recursive: true});
  await mkdir(path.join(dir, 'records'), {recursive: true});
  const put = async (name, content) => { await writeFile(path.join(dir, name), content); return {file: old + name, sha256: sha(content)}; };
  const step = await put('design.step', 'invented solid');
  const motion = await put('design.json', JSON.stringify({step, cases: []}));
  await put('notes/lane.md', 'Invented lane note');
  await put('requirements.json', JSON.stringify({schema: 'agent-frc/design-criteria@1', game: {file: old + 'game.json'}}));
  await put('game.json', JSON.stringify({name: 'Invented game'}));
  await put('judgement.json', JSON.stringify({schema: 'agent-frc/layout-judgement@2', source: {file: old + 'design.json'},
    records: {folder: old + 'records'}, requirements: {file: old + 'requirements.json'}, outside: {file: 'README.md', sha256: 'f'.repeat(64)}}));
  for (const name of ['review.html', 'review-scene.json.gz', 'records/layout-issue.json']) await put(name, 'written for old');

  const copied = s.ok(s.stage('--copy-inputs', '1.0', '1.1'));
  assert.match(copied, /Copied the inputs of release 1.0 to cad\/preliminary-design\/releases\/1\.1 and wrote \d+ files for the new paths\./);
  assert.match(copied, /preliminary-check \. cad\/preliminary-design\/releases\/1\.1\/judgement\.json --require-checked/);
  assert.match(copied, /preliminary-page \. cad\/preliminary-design\/releases\/1\.1\/judgement\.json/);
  const fresh = 'cad/preliminary-design/releases/1.1/', at = name => path.join(s.root, fresh, name), json = async name => JSON.parse(await readFile(at(name), 'utf8'));
  for (const name of ['review.html', 'review-scene.json.gz', 'records']) assert.ok(!existsSync(at(name)), name + ' is left for the layout check and page build');
  assert.equal(await readFile(at('design.step'), 'utf8'), 'invented solid');
  assert.equal(await readFile(at('notes/lane.md'), 'utf8'), 'Invented lane note', 'a file in a subfolder is copied');
  const plan = await json('judgement.json'), paths = await json('design.json');
  assert.deepEqual(paths.step, {file: fresh + 'design.step', sha256: step.sha256});
  assert.deepEqual(plan.source, {file: fresh + 'design.json'});
  assert.deepEqual(plan.records, {folder: fresh + 'records'});
  assert.deepEqual(plan.requirements, {file: fresh + 'requirements.json'});
  assert.deepEqual(plan.outside, {file: 'README.md', sha256: 'f'.repeat(64)});
  assert.ok(existsSync(path.join(dir, 'records/layout-issue.json')), 'the source release is untouched');

  assert.match(s.stage('--copy-inputs', '1.0', '1.1').stderr, /cad\/preliminary-design\/releases\/1\.1 already exists/);
  await writeFile(path.join(dir, 'design.step'), 'a changed solid');
  assert.match(s.stage('--copy-inputs', '1.0', '2.0').stderr, /pins cad\/preliminary-design\/releases\/1\.0\/design\.step, which is missing or differs from its pinned SHA-256\. Resolve it in release 1.0 before copying/);
  assert.ok(!existsSync(path.join(s.author, 'releases', '2.0')), 'a refused copy leaves no folder');
  assert.match(s.stage('--copy-inputs', '9.0', '2.0').stderr, /No judgement file at cad\/preliminary-design\/releases\/9\.0/);
});

test('the view of an effective release is republished while its verdict records the same physics', async t => {
  const s = await season(t), published = name => readFile(path.join(s.site, 'releases', '1.0', name), 'utf8');
  s.fixture('1.0');
  s.ok(s.stage('1.0', '--design-name', 'Tilting carriage'));
  assert.match(s.stage('--refresh-view', '1.0').stderr, /--refresh-view republishes the view of the effective release\. Preliminary design Tilting carriage 1\.0 is in-progress; stage it to publish or revise it: stage_preliminary_review\.py 1\.0/);
  s.ok(s.stage('--set-status', '1.0', 'effective'));
  const before = await s.index();
  s.fixture('1.0', {page: '<html>Rebuilt review of 1.0</html>'});
  assert.match(s.stage('1.0').stderr, /Tilting carriage 1\.0 is effective and no longer changes/);
  assert.match(s.ok(s.stage('--refresh-view', '1.0')), /^Refreshed the view of preliminary design Tilting carriage 1\.0 \(effective\)\. Its physics, status, accepted date and draft count are unchanged\r?\nBefore pushing, run the publication check: node PLUGIN\/scripts\/design-publication\.mjs check \.\r?\nOn push: the project's workflow publishes the page\. Nothing is rerun\.\r?\n$/);
  assert.equal(await published('index.html'), '<html>Rebuilt review of 1.0</html>');
  const refreshed = {...before, refreshed: {'1.0': {date: 'DATE'}}};
  assert.ok(existsSync(path.join(s.site, 'releases', '1.0', 'gate.json')), 'the record of the stage gate stays with the effective release');
  assert.deepEqual([before.designStatus, before.accepted, before.revision], [{'1.0': 'effective'}, {'1.0': 'DATE'}, {'1.0': rev(1)}]);
  assert.deepEqual(await s.index(), refreshed);
  assert.match(s.ok(s.stage('--refresh-view', '1.0')), /Preliminary design Tilting carriage 1\.0 is unchanged \(effective\)/);
  s.fixture('1.0', {page: '<html>Review of a changed design</html>', step: 'a changed step'});
  assert.match(s.stage('--refresh-view', '1.0').stderr,
    /Tilting carriage 1\.0 is effective and this verdict differs from the published one in the generated solids\. A view refresh keeps the physics\. Work that changes it belongs to 1\.1, staged as a draft/);
  assert.equal(await published('index.html'), '<html>Rebuilt review of 1.0</html>');
  assert.deepEqual(await s.index(), refreshed);
  assert.match(s.stage('--refresh-view', '1.0', '--design-name', 'Another name').stderr, /a view refresh changes no name/);
});
