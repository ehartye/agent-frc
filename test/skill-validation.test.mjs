/**
 * @lane merge
 * @subject scripts/branch-scan.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { validateSkills } from '../scripts/skill-validation.mjs';

const root = path.resolve(import.meta.dirname, '..');
const valid = '---\nname: example\ndescription: "A useful skill."\n---\n# Example\n';
const entry = (body = valid, folder = 'example') => ({ path: `skills/${folder}/SKILL.md`, folder, body });
const codes = (body) => validateSkills([entry(body)]).issues.map(issue => issue.code);

test('LF and CRLF metadata produce identical results without changing input', () => {
  const lf = entry();
  const crlf = entry(valid.replaceAll('\n', '\r\n'));
  const original = structuredClone([lf, crlf]);
  assert.deepEqual(validateSkills([lf]), validateSkills([crlf]));
  assert.deepEqual(validateSkills([lf]).issues, []);
  assert.equal(validateSkills([lf]).skills[0].name, 'example');
  assert.deepEqual([lf, crlf], original);
});

test('missing and malformed frontmatter have specific diagnostics', () => {
  assert.deepEqual(codes('# No metadata'), ['missing-frontmatter']);
  assert.deepEqual(codes(valid.replace('\n---\n#', '\n#')), ['invalid-frontmatter']);
  assert.deepEqual(codes(valid.replace('name: example\ndescription: "A useful skill."', 'description: "A useful skill."\nname: example')), ['invalid-frontmatter']);
  assert.deepEqual(codes(valid.replace('\n---\n#', '\nextra: true\n---\n#')), ['invalid-frontmatter']);
  assert.deepEqual(codes(valid.replaceAll('\n', '\r')), ['invalid-frontmatter']);
});

test('metadata validation does not interpret the Markdown body', () => {
  assert.deepEqual(codes(valid + 'arbitrary\rbody\nname: ignored\n---'), []);
});

test('missing, invalid and folder-mismatched names are distinguishable', () => {
  assert.deepEqual(codes(valid.replace('name: example\n', '')), ['missing-name']);
  assert.deepEqual(codes(valid.replace('name: example', 'name: ')), ['missing-name']);
  assert.deepEqual(codes(valid.replace('name: example', 'name: Example!')), ['invalid-name']);
  assert.deepEqual(codes(valid.replace('name: example', 'name: another')), ['name-folder-mismatch']);
});

test('description diagnostics distinguish missing data from invalid JSON', () => {
  assert.deepEqual(codes(valid.replace('description: "A useful skill."\n', '')), ['missing-description']);
  assert.deepEqual(codes(valid.replace('description: "A useful skill."', 'description: ')), ['missing-description']);
  assert.deepEqual(codes(valid.replace('"A useful skill."', 'not-json')), ['invalid-description']);
});

test('duplicate names identify both relative paths and are deterministic', () => {
  const a = entry();
  const b = entry(valid, 'other');
  const result = validateSkills([b, a]);
  assert.deepEqual(result, validateSkills([a, b]));
  const duplicate = result.issues.find(issue => issue.code === 'duplicate-name');
  assert.equal(duplicate.path, 'skills/other/SKILL.md');
  assert.match(duplicate.reason, /skills\/example\/SKILL\.md/);
  for (const issue of result.issues) {
    assert.ok(issue.path.startsWith('skills/'));
    assert.ok(issue.reason.length > 0);
  }
});

function fixture(t) {
  const base = path.resolve(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(base, 'agent-frc-skills-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(dir)), base);
    assert.ok(path.basename(dir).startsWith('agent-frc-skills-'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const file of ['scripts/validate.mjs', 'scripts/skill-validation.mjs', 'scripts/check-design-references.mjs', 'scripts/install-manifests.mjs', 'scripts/check-version-pins.mjs', 'scripts/lib/io-utils.mjs', 'scripts/season-terms.mjs', 'scripts/season-terms.json', 'scripts/branch-scan.mjs', 'templates/project-ci/scan.mjs', 'scripts/mojibake.mjs', 'package.json', 'plugin.json',
    '.claude-plugin/plugin.json', '.codex-plugin/plugin.json', '.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json']) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(dir, file));
  }
  for (const name of ['docs','examples','references','templates','worksheets']) fs.mkdirSync(path.join(dir,name),{recursive:true});
  fs.writeFileSync(path.join(dir,'README.md'),'# Test plugin');
  fs.writeFileSync(path.join(dir,'references/public-sources.json'),JSON.stringify({sources:[]}));
  fs.mkdirSync(path.join(dir, 'skills/example'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills/example/SKILL.md'), valid.replaceAll('\n', '\r\n'));
  return { dir, run: () => spawnSync(process.execPath, ['scripts/validate.mjs'], { cwd: dir, encoding: 'utf8' }) };
}

test('CLI accepts CRLF and rejects malformed metadata without rewriting files', t => {
  const { dir, run } = fixture(t);
  const file = path.join(dir, 'skills/example/SKILL.md');
  const before = fs.readFileSync(file);
  const good = run();
  assert.equal(good.status, 0, good.stderr);
  assert.equal(JSON.parse(good.stdout).skills, 1);
  assert.deepEqual(fs.readFileSync(file), before);
  fs.writeFileSync(file, valid.replace('"A useful skill."', 'bad-json'));
  const badBefore = fs.readFileSync(file);
  const bad = run();
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /skills\/example\/SKILL\.md: invalid-description:/);
  assert.doesNotMatch(bad.stderr, /Invalid skill|SyntaxError/);
  assert.deepEqual(fs.readFileSync(file), badBefore);
});

test('CLI retains manifest schema, subtitle and compatibility checks', t => {
  const { dir, run } = fixture(t);
  const file = path.join(dir, 'plugin.json');
  const original = fs.readFileSync(file, 'utf8');
  const manifest = JSON.parse(original);
  fs.writeFileSync(file, JSON.stringify({ ...manifest, $schema: 'invalid' }));
  assert.match(run().stderr, /manifest schema/);
  fs.writeFileSync(file, JSON.stringify({ ...manifest, extensions: { 'com.openai': { interface: { shortDescription: 'x'.repeat(31) } } } }));
  assert.match(run().stderr, /Subtitle exceeds 30 characters/);
  fs.writeFileSync(file, original);
  const compat = path.join(dir, '.codex-plugin/plugin.json');
  const originalCompat = JSON.parse(fs.readFileSync(compat, 'utf8'));
  fs.writeFileSync(compat, JSON.stringify({ ...originalCompat, version: '99.0.0' }));
  assert.match(run().stderr, /\.codex-plugin\/plugin\.json: version-mismatch/);
});

test('oversized SKILL.md body is rejected for cross-host truncation safety', () => {
  const oversized = valid + 'x'.repeat(24001);
  assert.deepEqual(codes(oversized), ['body-too-large']);
  const exact = valid + 'x'.repeat(24000 - Buffer.byteLength('# Example\n', 'utf8'));
  assert.deepEqual(codes(exact), []);
});

test('packaged SKILL.md files pass metadata, description-budget, and substitution checks; conceptual skill links storage-regime guidance', () => {
  const skillsDir = path.join(root, 'skills');
  const entries = fs.readdirSync(skillsDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => ({
      path: `skills/${d.name}/SKILL.md`,
      folder: d.name,
      body: fs.readFileSync(path.join(skillsDir, d.name, 'SKILL.md'), 'utf8'),
    }));
  const { skills, issues } = validateSkills(entries);
  assert.deepEqual(issues, [], `unexpected skill validation issues: ${JSON.stringify(issues)}`);
  assert.ok(skills.length > 0, 'expected packaged skills');
  for (const skill of skills) {
    assert.ok(
      skill.description.length <= 1024,
      `${skill.path}: description length ${skill.description.length} exceeds 1024`,
    );
  }
  for (const item of entries) {
    assert.doesNotMatch(
      item.body,
      /\$[0-9]|\$ARG/,
      `${item.path}: must not contain positional argument substitution tokens`,
    );
  }
  const conceptSkill = entries.find(e => e.folder === 'frc-conceptual-design');
  assert.ok(conceptSkill, 'frc-conceptual-design skill must exist');
  assert.match(conceptSkill.body, /bulk hopper/i);
  assert.match(
    conceptSkill.body,
    /\.\.\/\.\.\/docs\/concept-bots\.md#choose-serial-indexing-vs-a-bulk-hopper/,
  );
  const conceptBotsDoc = fs.readFileSync(path.join(root, 'docs/concept-bots.md'), 'utf8');
  assert.match(conceptBotsDoc, /^## Choose serial indexing vs\. a bulk hopper$/m);
});
