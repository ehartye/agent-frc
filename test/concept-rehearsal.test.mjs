/** @lane merge
 * @subject scripts/concept_rehearsal.py
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  bottleneckHintFromBuckets,
  parseOverrideArg,
  parseSweepArg,
  runConceptRehearsal,
} from '../scripts/concept-rehearsal.mjs';

test('override and sweep CLI parsers handle valid specs and reject malformed inputs', () => {
  assert.deepEqual(parseOverrideArg('cycler:storage.capacity.tile=12'), {
    targetId: 'cycler', dotPath: 'storage.capacity.tile', value: 12,
  });
  assert.deepEqual(parseOverrideArg('*:endgame.enabled=true'), {
    targetId: '*', dotPath: 'endgame.enabled', value: true,
  });
  assert.deepEqual(parseSweepArg('cycler:drive.topSpeedInS=120,160,200'), {
    targetId: 'cycler', dotPath: 'drive.topSpeedInS', values: [120, 160, 200],
  });
  // Failing controls
  assert.throws(() => parseOverrideArg('missing-colon=12'), /Invalid --set/);
  assert.throws(() => parseSweepArg('cycler:drive.topSpeedInS=120'), /at least 2/);
});

test('bottleneckHintFromBuckets maps numeric time buckets to season-neutral coaching hints', () => {
  assert.match(bottleneckHintFromBuckets({ windowWaitS: 22, deliverS: 15 }), /Window-wait bound/);
  assert.match(bottleneckHintFromBuckets({ travelEmptyS: 45, travelLoadedS: 15 }), /Empty-travel bound/);
  assert.match(bottleneckHintFromBuckets({ travelLoadedS: 38 }), /Loaded-return bound/);
  assert.match(bottleneckHintFromBuckets({ acquireS: 28 }), /Acquisition bound/);
  assert.match(bottleneckHintFromBuckets({ endgameS: 14 }, null), /Endgame approach missed latch/);
  assert.match(bottleneckHintFromBuckets({ endgameS: 14, deliverS: 20 }, 155.0), /Balanced loop/);
});

test('concept_rehearsal.py help exits 0 and packs viewer templates cleanly', () => {
  const help = runConceptRehearsal(['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /concept-rehearsal/);

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'concept-replay-test-'));
  try {
    const pyCheck = runConceptRehearsal(['match', '--help']);
    assert.equal(pyCheck.status, 0, pyCheck.stderr);
    assert.match(pyCheck.stdout, /--pack-viewer/);
    const tpl = new URL('../templates/concept-replay/index.html', import.meta.url);
    assert.ok(existsSync(tpl));
    assert.match(readFileSync(tpl, 'utf8'), /3D match replay/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
