/** @lane merge */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { compileConceptBot, validateConceptBot } from '../scripts/concept-bot.mjs';
import { betterDirection } from '../scripts/concept-tournament.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makePlaceConcept(liftRate) {
  return {
    schema: 'frc-design-kernel/concept@1',
    id: 'placer-lift-test',
    name: 'Placer Lift Test',
    basis: 'Synthetic unit test concept for optional place.liftRate',
    body: {
      frameLength: { value: 28, unit: 'in', label: 'assumed', basis: 'test' },
      frameWidth: { value: 28, unit: 'in', label: 'assumed', basis: 'test' },
      bumper: { value: 3.25, unit: 'in', label: 'assumed', basis: 'test' },
      stowedHeight: { value: 22, unit: 'in', label: 'assumed', basis: 'test' },
      maxHeight: { value: 78, unit: 'in', label: 'assumed', basis: 'test' },
      maxReach: { value: 12, unit: 'in', label: 'assumed', basis: 'test' },
    },
    drive: {
      type: 'swerve',
      topSpeed: { value: 4.5, unit: 'm/s', label: 'assumed', basis: 'test' },
      accel: { value: 4.0, unit: 'm/s2', label: 'assumed', basis: 'test' },
      rotation: { value: 360, unit: 'deg/s', label: 'assumed', basis: 'test' },
    },
    inputs: [{
      id: 'in-front', face: 'front', pieces: ['orb'],
      width: { value: 0.5, unit: 'm', label: 'assumed', basis: 'test' },
      extension: { value: 0.1, unit: 'm', label: 'assumed', basis: 'test' },
      headingTolerance: { value: 30, unit: 'deg', label: 'assumed', basis: 'test' },
      acquireHeight: { min: 0.0, max: 0.3, unit: 'm', label: 'assumed', basis: 'test' },
      secondsPerPiece: { value: 0.4, unit: 's', label: 'assumed', basis: 'test' },
      requiresStop: false,
    }],
    storage: {
      capacity: { orb: { value: 1, unit: 'pieces', label: 'assumed', basis: 'test' } },
      transferTime: { value: 0.1, unit: 's', label: 'assumed', basis: 'test' },
    },
    outputs: [{
      id: 'out-place', face: 'front', kind: 'place', pieces: ['orb'],
      secondsPerPiece: { value: 0.5, unit: 's', label: 'assumed', basis: 'test' },
      requiresStop: true,
      successFraction: { value: 0.95, unit: '1', label: 'assumed', basis: 'test' },
      place: {
        standOff: { min: 0.05, max: 0.25, unit: 'm', label: 'assumed', basis: 'test' },
        headingTolerance: { value: 20, unit: 'deg', label: 'assumed', basis: 'test' },
        releaseHeight: { min: 0.3, max: 1.9, unit: 'm', label: 'assumed', basis: 'test' },
        ...(liftRate !== undefined ? { liftRate } : {}),
      },
    }],
    concurrency: { intakeWhileScoring: false },
  };
}

test('place.liftRate validates as speed quantity, compiles to SI m/s, and sweeps higher-is-better', () => {
  const withoutRate = compileConceptBot(validateConceptBot(makePlaceConcept(undefined)));
  assert.equal(withoutRate.concept.outputs[0].place.liftRate, undefined);

  const withRate = compileConceptBot(validateConceptBot(makePlaceConcept({ value: 50, unit: 'in/s', label: 'assumed', basis: 'test' })));
  assert.ok(Math.abs(withRate.concept.outputs[0].place.liftRate - 1.27) < 1e-6);
  assert.equal(betterDirection('/outputs/0/place/liftRate/value'), 'higher');

  assert.throws(
    () => validateConceptBot(makePlaceConcept({ value: 2, unit: 'kg', label: 'assumed', basis: 'bad unit' })),
    /not a speed unit/i,
  );
});

test('seed_cast emits B2/B3-only partner ecosystems, matched primary output mode, and 28 m route ceiling', () => {
  const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
from seed_cast import seed_cast_from_answers

answers_doc = {
    "clock": {"robots_per_alliance": 3},
    "limits": {"mass": [], "envelope": [], "piece_counts": []},
    "supply": {"pieces": [{"term": "alpha", "sizes": []}, {"term": "beta", "sizes": []}]},
    "scoring": {"awards": [{"pieces": [{"term": "alpha"}]}, {"pieces": [{"term": "beta"}]}]},
    "field": {"zones": [{"term": "midfield"}]},
}
files = seed_cast_from_answers(answers_doc)
out = {
    "kitKind": files["bots/kit-workhorse.json"]["outputs"][0]["kind"],
    "medianKind": files["bots/median-cycler.json"]["outputs"][0]["kind"],
    "strongInputs": len(files["bots/strong-cycler.json"]["inputs"]),
    "weakSlots": sorted(files["partners/weak.json"]["slots"].keys()),
    "midSlots": sorted(files["partners/mid.json"]["slots"].keys()),
    "maxRoute": files["behaviors/independent-cycler.json"]["stock_selector"]["areas"]["zone.midfield"]["max_route_m"],
}
print(json.dumps(out))
`;
  const res = spawnSync('python', ['-c', pyCode], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  const data = JSON.parse(res.stdout);
  assert.equal(data.kitKind, data.medianKind);
  assert.equal(data.strongInputs, 2);
  assert.deepEqual(data.weakSlots, ['B2', 'B3']);
  assert.deepEqual(data.midSlots, ['B2', 'B3']);
  assert.equal(data.maxRoute, 28.0);
});
