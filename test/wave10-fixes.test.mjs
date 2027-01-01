/** @lane merge */
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {expandConceptStudy, sweepableQuantities} from '../scripts/concept-study.mjs';
import {pruneGameRuntime} from '../scripts/prepare-game-runtime.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

function hasKernel() {
  const probe = spawnSync(PYTHON, ['-c', 'import frc_design_kernel.trials.concept_kinematic, game_model.score'], {encoding: 'utf8'});
  return probe.status === 0;
}

test('Wave 10: /outputs/<i>/place/liftRate/value is sweepable in concept-study and supportedSweeps', () => {
  const baseBot = JSON.parse(readFileSync(path.join(REPO, 'examples', 'concept-bots', 'front-intake-placer.json'), 'utf8'));
  baseBot.outputs[0].place.liftRate = {value: 1.2, unit: 'm/s', label: 'assumed', basis: 'Assumed elevator lift rate'};
  const quantities = sweepableQuantities(baseBot);
  assert.ok(quantities.some(q => q.pointer === '/outputs/0/place/liftRate/value'));

  const study = {
    schema: 'agent-frc/concept-study@2',
    id: 'lift-rate-sweep',
    roles: [
      {id: 'placer', basis: 'base placer', concept: {file: 'placer.json'}},
      {id: 'other', basis: 'peer bot', concept: {file: 'other.json'}},
    ],
    conceptSweeps: {
      defaults: false,
      axes: {
        placer: [{pointer: '/outputs/0/place/liftRate/value', values: [0.8, 1.2, 1.8]}],
      },
    },
  };
  const otherBot = structuredClone(baseBot);
  otherBot.id = 'other-placer';
  otherBot.name = 'Other Placer';
  const expanded = expandConceptStudy(study, {placer: baseBot, other: otherBot});
  assert.equal(expanded.axes.length, 1);
  assert.equal(expanded.axes[0].pointer, '/outputs/0/place/liftRate/value');
  assert.equal(expanded.variants.filter(v => v.status === 'ok').length, 2);

  // Failing control: invalid non-positive liftRate produces an invalid variant.
  const badStudy = structuredClone(study);
  badStudy.conceptSweeps.axes.placer = [{pointer: '/outputs/0/place/liftRate/value', values: [0, 1.2]}];
  const badExpanded = expandConceptStudy(badStudy, {placer: baseBot, other: otherBot});
  assert.equal(badExpanded.variants[0].status, 'invalid');
});

test('Wave 10: pruneGameRuntime reports retained fallback reasons clearly', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-prune-w10-'));
  try {
    const gen1 = path.join(dir, 'runtime-old');
    const gen2 = path.join(dir, 'runtime-cur');
    mkdirSync(gen1, {recursive: true});
    mkdirSync(gen2, {recursive: true});
    writeFileSync(path.join(gen1, 'runtime.json'), JSON.stringify({wheel: 'frc_design_kernel-0.1.0-py3-none-any.whl'}));
    writeFileSync(path.join(gen1, 'frc_design_kernel-0.1.0-py3-none-any.whl'), 'fixture');
    const oldTime = new Date(Date.now() - 3600_000);
    utimesSync(gen1, oldTime, oldTime);
    writeFileSync(path.join(dir, 'current.json'), JSON.stringify({generation: 'runtime-cur'}));
    const res = pruneGameRuntime({root: dir, keep: 1, minAgeMs: 0});
    assert.deepEqual(res.pruned, []);
    assert.equal(res.retained.length, 1);
    assert.equal(res.retained[0].generation, 'runtime-old');
    assert.match(res.retained[0].reason, /retained-fallback/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Wave 10: project-layout init omits /.wiki-master.json from .gitignore when .wiki-master.json exists', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-init-wiki-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    writeFileSync(path.join(dir, '.wiki-master.json'), '{"vault":"local"}\n', 'utf8');
    execFileSync(process.execPath, [path.join(REPO, 'scripts', 'project-layout.mjs'), 'init', dir], {encoding: 'utf8'});
    const gi = readFileSync(path.join(dir, '.gitignore'), 'utf8');
    assert.equal(gi.includes('/.wiki-master.json'), false, '.gitignore must not ignore an existing .wiki-master.json');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('Wave 10: concept_rehearsal _infer_decline_reasons reads target.mode and policy.areas', () => {
  const script = `
import sys
from types import SimpleNamespace
sys.path.insert(0, ${JSON.stringify(path.join(REPO, 'scripts'))})
from concept_rehearsal import _infer_decline_reasons

bot = SimpleNamespace(
    id="B1",
    alliance="BLUE",
    spec=SimpleNamespace(outputs=[SimpleNamespace(kind="place")]),
    policy=SimpleNamespace(areas={"zone.wrong": object()}),
)
scoring = {"BLUE": (SimpleNamespace(mode="place"),)}
stock = [SimpleNamespace(area="zone.right blue 1")]
reasons = _infer_decline_reasons([bot], scoring, stock, ())
assert "B1" in reasons, reasons
assert not any("do not match" in r for r in reasons["B1"]), reasons["B1"]
assert any("0 pieces in policy areas" in r and "zone.right blue 1" in r for r in reasons["B1"]), reasons["B1"]
print("DECLINE_REASONS_OK")
`;
  const run = spawnSync(PYTHON, ['-c', script], {encoding: 'utf8', windowsHide: true});
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /DECLINE_REASONS_OK/);
});

test('Wave 10: ProcessPoolExecutor workers=2 and proposal_check real-Season scoring work against pinned kernel', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !hasKernel() && 'installed frc_design_kernel / game_model not available',
}, () => {
  const script = `
import inspect, sys
sys.path.insert(0, ${JSON.stringify(path.join(REPO, 'scripts'))})
import meta_discover, concept_study_eval, proposal_check

assert "imap_unordered" not in inspect.getsource(meta_discover), "meta_discover must not call imap_unordered on ProcessPoolExecutor"
assert "imap_unordered" not in inspect.getsource(concept_study_eval), "concept_study_eval must not call imap_unordered on ProcessPoolExecutor"
assert "game_model.terms" not in inspect.getsource(proposal_check), "proposal_check must not import nonexistent game_model.terms"

# Verify real example season scoring & period map via _analyze_season_scoring.
from game_model.cli import load
from game_model.answers import answers
s = load("example")
ans = answers(s)
idx = proposal_check._analyze_season_scoring(s, ans)
assert isinstance(idx["paidPeriods"], dict) and len(idx["paidPeriods"]) > 0
print("KERNEL_W10_OK")
`;
  const run = spawnSync(PYTHON, ['-c', script], {encoding: 'utf8', windowsHide: true});
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /KERNEL_W10_OK/);
});
