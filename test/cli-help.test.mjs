/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STACK_RE = /at (?:file:\/\/|Object\.|ModuleJob|[A-Za-z_$][\w$]* \()/;

test('every skill-named script and key CLI prints usage without a stack trace on --help', () => {
  const targets = new Set([
    'scripts/check-environment.mjs',
    'scripts/concept-check.mjs',
    'scripts/concept-tournament.mjs',
    'scripts/field-hydrate.mjs',
    'scripts/project-layout.mjs',
    'scripts/stage-local-plugin.mjs',
    'scripts/bump-version.mjs',
    'scripts/check-version-bump.mjs',
    'scripts/check-version-pins.mjs',
  ]);
  for (const dir of readdirSync(path.join(ROOT, 'skills'))) {
    const skillPath = path.join(ROOT, 'skills', dir, 'SKILL.md');
    const text = readFileSync(skillPath, 'utf8');
    for (const m of text.matchAll(/scripts\/[\w.-]+\.mjs/g)) {
      targets.add(m[0]);
    }
  }
  for (const script of [...targets].sort()) {
    const res = spawnSync(process.execPath, [path.join(ROOT, script), '--help'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
    assert.match(combined, /usage/i, `${script} --help should print usage`);
    assert.equal(STACK_RE.test(combined), false, `${script} --help must not print a stack trace:\n${combined}`);
  }
});

test('check-environment.mjs --help lists supported --task values and exits 0', () => {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts/check-environment.mjs'), '--help'], {
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(res.status, 0);
  for (const task of ['core', 'robot-code', 'physics', 'native-cad', 'cad-physics', 'game-model']) {
    assert.ok(res.stdout.includes(task), `Expected --help to list task ${task}`);
  }
});
