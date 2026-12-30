/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {computeEvalTimeoutMs} from '../scripts/concept-study-kernel.mjs';
import {main as tournamentMain} from '../scripts/concept-tournament.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('computeEvalTimeoutMs scales with allowLong and workers rather than capping at 900s', () => {
  const shortMs = computeEvalTimeoutMs({planned: 60, mode: 'kinematic', budgetSeconds: 300, allowLong: false, workers: 6});
  assert.equal(shortMs, 420_000);

  const longMs = computeEvalTimeoutMs({planned: 72, mode: 'kinematic', budgetSeconds: 300, allowLong: true, workers: 6});
  // 12 waves * 180s + 180s = 2340s > 900s
  assert.ok(longMs >= 2_340_000, `expected >= 2340s, got ${longMs}ms`);

  const customBudgetMs = computeEvalTimeoutMs({planned: 10, mode: 'kinematic', budgetSeconds: 7200, allowLong: false, workers: 4});
  assert.equal(customBudgetMs, 7_320_000);
});

test('concept-tournament CLI advertises and validates --budget-seconds', async () => {
  const logs = [];
  const errs = [];
  const rcHelp = await tournamentMain(['--help'], {log: m => logs.push(m), error: m => errs.push(m)});
  assert.equal(rcHelp, 0);
  assert.ok(logs.join('\n').includes('--budget-seconds'));

  const rcBad = await tournamentMain(['study.json', '--out', 'out.json', '--budget-seconds', '-5'], {
    log: m => logs.push(m),
    error: m => errs.push(m),
  });
  assert.equal(rcBad, 2);
  assert.ok(errs.join('\n').includes('--budget-seconds'));
});

test('meta_discover.py and concept_rehearsal.py write LF-only files and declare parallel/budget flags', () => {
  const metaSrc = readFileSync(path.join(REPO, 'scripts', 'meta_discover.py'), 'utf8');
  assert.ok(metaSrc.includes('--workers'));
  assert.ok(metaSrc.includes('--max-matches'));
  assert.ok(metaSrc.includes('--budget-seconds'));
  assert.ok(metaSrc.includes('--allow-long'));
  assert.ok(metaSrc.includes('ProcessPoolExecutor'));
  assert.ok(metaSrc.includes('newline="\\n"'));
  const writes = [...metaSrc.matchAll(/write_text\([^\n]+\)/g)].map(m => m[0]);
  assert.ok(writes.length >= 3);
  for (const call of writes) {
    assert.ok(call.includes('newline="\\n"'), `missing newline="\\n" in ${call}`);
  }

  const rehSrc = readFileSync(path.join(REPO, 'scripts', 'concept_rehearsal.py'), 'utf8');
  assert.ok(rehSrc.includes('can_hold_piece'));
  assert.ok(rehSrc.includes('can_output_piece'));
});

test('robot-limit-scope.py normalizes dict excludes and derives extension/mass claims from native rules', () => {
  const scopeSrc = readFileSync(path.join(REPO, 'scripts', 'robot-limit-scope.py'), 'utf8');
  assert.ok(scopeSrc.includes('def _claim_name'));
  assert.ok(scopeSrc.includes('ThingKind.ROBOT'));
  assert.ok(scopeSrc.includes('target_rule_ids'));
  assert.ok(scopeSrc.includes('e["ref"] if isinstance(e, dict)'));
});

test('concept_study_eval.py supports inspect-basis and removes partial checkpoint resume', () => {
  const evalSrc = readFileSync(path.join(REPO, 'scripts', 'concept_study_eval.py'), 'utf8');
  assert.ok(evalSrc.includes('inspect-basis'));
  assert.ok(!evalSrc.includes('checkpointPath'));
  assert.ok(!evalSrc.includes('studyKey'));
  assert.ok(!evalSrc.includes('.partial.jsonl'));
  assert.ok(evalSrc.includes('as_completed'));
  assert.ok(!evalSrc.includes('imap_unordered'));
});
