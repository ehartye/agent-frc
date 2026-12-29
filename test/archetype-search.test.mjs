/** @lane merge
 * @subject scripts/archetype-search.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  buildRequestFromKickoff,
  normalizeRequest,
  searchArchetypes,
  validateResponse,
} from '../scripts/archetype-search.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'archetype-search.mjs');
const PROVIDER = path.resolve('synthetic-archetypes.py');

const baseRequest = {
  schema: 'archetype-search/v1',
  before: 3000,
  piece: {shape: 'sphere', diameter_mm: 150, mass_kg: 0.25},
  conditions: ['limited-clearance', 'bulk-storage'],
  knees: {drive_m_s: 4.5, unload_s_per_piece: 0.25},
  proposals: [
    {id: 'alpha-combo', mechanisms: ['roller-intake', 'turret-launcher'], targets: {drive_m_s: 4.5}},
    {id: 'beta-basic', patterns: ['single-path'], targets: {hopper_capacity: 6}},
  ],
};

function makeResponse(normalized, patch = () => {}) {
  const result = {
    schema: 'archetype-search/v1',
    request: structuredClone(normalized),
    corpus: {
      robots_considered: 42,
      matching_robots: 12,
      seasons_matched: [2998, 2999],
      exact_shape_matches: 12,
      shape_fallback_used: false,
    },
    families: [
      {
        family_id: 'roller-intake+bulk-hopper+turret-launcher+no-climb-or-park',
        label: 'Roller intake, bulk hopper, turret launcher, no climb',
        signature: {
          acquire: 'roller-intake',
          storage: 'bulk-hopper',
          deliver: 'turret-launcher',
          endgame: 'no-climb-or-park',
        },
        shape_matched: true,
        robot_count: 5,
        seasons: [2998, 2999],
        score: 0.84,
        common_mechanisms: ['roller-intake', 'rotary-turret'],
        common_patterns: ['bulk-hopper'],
        reported_failures: ['jam under load'],
        metric_bands: {
          drive_m_s: {min: 3.8, max: 4.9, count: 4, unit: 'm/s', sources: ['https://example.org/speed']},
          drive_spec_m_s: {min: 4.8, max: 5.5, count: 3, unit: 'm/s', spec_only: true, sources: ['https://example.org/spec']},
        },
        knee_comparisons: {
          drive_m_s: {target: 4.5, status: 'within_band'},
          unload_s_per_piece: {target: 0.25, status: 'unknown_in_family'},
        },
        exemplars: [
          {
            id: '2999-synth-a',
            season: 2999,
            opr_rank: 1,
            mechanisms: ['roller-intake', 'rotary-turret'],
            patterns: ['bulk-hopper'],
            metrics: {drive_m_s: 4.6},
            tradeoffs: {
              bet: [{text: 'Fast pickup', basis: 'observer', sources: ['https://example.org/bet']}],
              gave_up: [{text: 'Climb height', basis: 'inference', sources: ['https://example.org/gave']}],
              fallback: [],
            },
            sources: ['https://example.org/ex'],
          },
        ],
      },
    ],
    proposal_checks: [
      {
        id: 'alpha-combo',
        co_packaging_status: 'split_across_robots',
        single_robot_mechanism_matches: 0,
        warnings: ['Requested mechanisms never co-installed on one robot before 3000.'],
        supporting_robots: [
          {id: '2998-synth-b', season: 2998, sources: ['https://example.org/sup']},
        ],
        missing_metrics: ['drive_m_s'],
        recommended_tests: ['Build a co-packaged cardboard clearance mockup.'],
      },
      {
        id: 'beta-basic',
        co_packaging_status: 'supported_single_robot',
        single_robot_mechanism_matches: 3,
        warnings: [],
        supporting_robots: [
          {id: '2999-synth-c', season: 2999, sources: ['https://example.org/sup2']},
        ],
        missing_metrics: [],
        recommended_tests: ['Measure cycle rate in a loaded test.'],
      },
    ],
    gaps: ['Limited measured unload times in Grade A-C.'],
    tests: ['Verify loaded pickup rate against target knee.'],
  };
  patch(result);
  return result;
}

function mockRunner(patch = () => {}) {
  return (cmd, args, opts) => {
    assert.equal(cmd, 'python');
    assert.deepEqual(args, ['-B', '-X', 'utf8', PROVIDER, 'archetypes', '--json']);
    const parsed = JSON.parse(opts.input);
    const out = makeResponse(parsed, patch);
    return {status: 0, stdout: JSON.stringify(out)};
  };
}

test('valid response returns review status, populates defaults, and rolls up split_across_robots summary', () => {
  // Catches broken default echoing, missing summary fields, or dropped split_across_robots IDs.
  const report = searchArchetypes(baseRequest, PROVIDER, mockRunner());
  assert.equal(report.status, 'review');
  assert.deepEqual(report.request.grades, ['A', 'B', 'C']);
  assert.equal(report.request.limit, 5);
  assert.deepEqual(report.request.knees, {drive_m_s: 4.5, unload_s_per_piece: 0.25});
  assert.deepEqual(report.summary, {
    familiesReturned: 1,
    matchingRobots: 12,
    exactShapeMatches: 12,
    shapeFallbackUsed: false,
    proposalVerdicts: {
      'alpha-combo': 'split_across_robots',
      'beta-basic': 'supported_single_robot',
    },
    splitAcrossRobotsIds: ['alpha-combo'],
  });
  assert.match(report.cautions.join(' '), /private/i);
  assert.match(report.cautions.join(' '), /archetype-approval\.json/);
  assert.match(report.cautions.join(' '), /spec_only/);
  assert.match(report.cautions.join(' '), /cad_component_only/);
});

test('response validation rejects leaked seasons, bad citation URLs, invalid enums, and mismatched requests', () => {
  // Catches future-season leakage, credentialed/non-HTTP URLs, bad status enums, or mutated echoed requests.
  const badMutations = [
    r => { r.request.knees.throughput_per_s = 4; },
    r => { r.families[0].seasons = [3000]; },
    r => { r.families[0].exemplars[0].season = 3000; r.families[0].exemplars[0].id = '3000-leak'; },
    r => { r.families[0].exemplars[0].id = '2998-mismatch'; },
    r => { r.proposal_checks[0].supporting_robots[0].season = 3000; r.proposal_checks[0].supporting_robots[0].id = '3000-leak'; },
    r => { r.corpus.seasons_matched = [3000]; },
    r => { r.families[0].metric_bands.drive_m_s.sources = ['file:///local/path']; },
    r => { r.families[0].exemplars[0].sources = ['https://user:pass@example.org/secret']; },
    r => { r.families[0].exemplars[0].tradeoffs.bet = {text: 'Not array', basis: 'observer', sources: ['https://example.org/bet']}; },
    r => { r.families[0].exemplars[0].tradeoffs.bet[0].sources = ['javascript:alert(1)']; },
    r => { r.proposal_checks[0].supporting_robots[0].sources = []; },
    r => { r.proposal_checks[0].co_packaging_status = 'invented_status'; },
    r => { r.families[0].knee_comparisons.drive_m_s.status = 'invalid_cmp'; },
    r => { r.tests = []; },
    r => { r.families[0].score = Number.NaN; },
  ];
  for (const mutate of badMutations) {
    const report = searchArchetypes(baseRequest, PROVIDER, mockRunner(mutate));
    assert.equal(report.status, 'gap');
    assert.equal(report.result, null);
    assert.ok(report.reason);
  }

  // Control: unmutated response validates cleanly.
  const norm = normalizeRequest(baseRequest);
  assert.equal(validateResponse(makeResponse(norm), norm), true);
});

test('missing, relative, unavailable, or malformed provider returns status gap with exit 0', () => {
  // Catches crashes or false review status when FRC_EXAMPLE_PROVIDER is absent, relative, or fails.
  for (const badProvider of ['', undefined, 'relative/provider.py']) {
    const report = searchArchetypes(baseRequest, badProvider, () => {
      throw Error('Should not spawn provider');
    });
    assert.equal(report.status, 'gap');
    assert.equal(report.result, null);
    assert.ok(report.reason);
  }
  for (const badChild of [{status: 1, stdout: ''}, {error: Error('ENOENT')}, {status: 0, stdout: '{'}]) {
    const report = searchArchetypes(baseRequest, PROVIDER, () => badChild);
    assert.equal(report.status, 'gap');
    assert.equal(report.result, null);
  }

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'arch-search-gap-'));
  try {
    const reqFile = path.join(tmp, 'req.json');
    writeFileSync(reqFile, JSON.stringify(baseRequest), 'utf8');
    const res = spawnSync(process.execPath, [SCRIPT, reqFile], {
      env: {...process.env, FRC_EXAMPLE_PROVIDER: 'relative.py'},
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr);
    const body = JSON.parse(res.stdout);
    assert.equal(body.status, 'gap');
    assert.equal(body.result, null);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

test('malformed requests throw and CLI exits 2 without stack trace', () => {
  // Catches silent acceptance of invalid schema, cutoff, grades, limit, piece, or proposal payloads.
  const invalidPayloads = [
    {...baseRequest, schema: 'wrong/v1'},
    {...baseRequest, before: 999},
    {...baseRequest, limit: 13},
    {...baseRequest, grades: []},
    {...baseRequest, grades: ['Z']},
    {...baseRequest, piece: {}},
    {...baseRequest, piece: {diameter_mm: -1}},
    {...baseRequest, extra: true},
    {...baseRequest, conditions: ['Bad Slug']},
    {...baseRequest, tolerances: {shape: 1}},
    {...baseRequest, knees: {unknown_key: 1}},
    {...baseRequest, proposals: [{id: 'empty'}]},
    {...baseRequest, proposals: [{id: 'dup', patterns: ['a']}, {id: 'dup', patterns: ['b']}]},
  ];
  for (const bad of invalidPayloads) {
    assert.throws(() => normalizeRequest(bad));
  }

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'arch-search-bad-'));
  try {
    const reqFile = path.join(tmp, 'bad.json');
    writeFileSync(reqFile, JSON.stringify({...baseRequest, before: 99}), 'utf8');
    const res = spawnSync(process.execPath, [SCRIPT, reqFile], {encoding: 'utf8'});
    assert.equal(res.status, 2);
    assert.doesNotMatch(res.stderr, /at (?:file:\/\/|Object\.)/);

    const help = spawnSync(process.execPath, [SCRIPT, '--help'], {encoding: 'utf8'});
    assert.equal(help.status, 0);
    assert.match(help.stdout, /usage/i);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

test('--from-kickoff synthesizes normalized request, skips flat_within_noise knees, and writes only --request-out', () => {
  // Catches dropped piece/condition synthesis, leaked flat_within_noise curves, or unwanted kickoff mutations.
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'arch-search-kickoff-'));
  try {
    const catalog = {
      schema: 'agent-frc/kickoff-motions-catalog@1',
      robotLimits: {inPlayHeightM: 1.8},
      pieces: [{id: 'orb', term: 'orb', shape: 'BALL', narrowMm: 140, massKg: null}],
      motions: [
        {
          id: 'score-high',
          kind: 'scoring',
          title: 'Ranged High Cycle',
          supplyCap: 24,
          summary: 'Floor pickup and variable-range bulk hopper cycle.',
        },
        {
          id: 'traverse-under',
          kind: 'traversal',
          title: 'Low Arch Passage',
          clearanceHeightM: 0.65,
          summary: 'Drive under low clearance passage.',
        },
        {
          id: 'endgame-climb',
          kind: 'endgame',
          title: 'Shared Climb',
          summary: 'Shared climb with partner robot.',
        },
      ],
    };
    const narratives = {
      schema: 'agent-frc/kickoff-motion-narratives@1',
      studies: [
        {
          motionId: 'score-high',
          curves: [
            {id: 'lift-rate', pointer: '/outputs/0/place/liftRate/value', kneeValue: 1.3, unit: 'm/s', kneeStatus: 'resolved'},
            {id: 'top-speed', pointer: '/drive/topSpeed/value', kneeValue: 4.4, unit: 'm/s', kneeStatus: 'resolved'},
            {id: 'intake-cadence', pointer: '/inputs/0/secondsPerPiece/value', kneeValue: 0.35, unit: 's'},
            {id: 'noisy-lift', pointer: '/lift/travel/value', kneeValue: 1.2, unit: 'm', kneeStatus: 'flat_within_noise'},
            {id: 'climb-time', pointer: '/endgame/climbTime/value', kneeValue: 6.5, unit: 's', kneeStatus: 'resolved'},
          ],
        },
      ],
    };
    const proposals = {
      archetypes: [
        {
          id: 'low-fast',
          name: 'Low Fast',
          headline: {topSpeedMps: 4.5, capacity: 8, stowedHeightM: 0.58},
          mechanisms: ['roller-intake'],
        },
        {
          id: 'pure-note',
          name: 'Narrative Only',
          headline: {},
        },
      ],
    };

    const catFile = path.join(tmp, 'motions-catalog.json');
    const narFile = path.join(tmp, 'motion-narratives.json');
    const propFile = path.join(tmp, 'cp2-archetypes.json');
    const reqOut = path.join(tmp, 'out', 'request.json');
    writeFileSync(catFile, JSON.stringify(catalog), 'utf8');
    writeFileSync(narFile, JSON.stringify(narratives), 'utf8');
    writeFileSync(propFile, JSON.stringify(proposals), 'utf8');

    const req = buildRequestFromKickoff({
      kickoffDir: tmp,
      before: 3000,
      proposalsFile: propFile,
      limit: 4,
      grades: ['A', 'B'],
    });
    assert.equal(req.schema, 'archetype-search/v1');
    assert.equal(req.before, 3000);
    assert.equal(req.limit, 4);
    assert.deepEqual(req.grades, ['A', 'B']);
    assert.deepEqual(req.piece, {shape: 'sphere', diameter_mm: 140});
    assert.equal(Object.hasOwn(req.piece, 'mass_kg'), false);
    for (const expected of ['limited-clearance', 'bulk-storage', 'variable-range', 'floor', 'driving', 'shared-climb']) {
      assert.ok(req.conditions.includes(expected), `Missing condition ${expected}`);
    }
    assert.deepEqual(req.knees, {
      drive_m_s: 4.4,
      intake_s_per_piece: 0.35,
      climb_s: 6.5,
    });
    assert.equal(Object.hasOwn(req.knees, 'lift_m'), false);
    assert.deepEqual(req.proposals, [
      {id: 'low-fast', mechanisms: ['roller-intake'], targets: {drive_m_s: 4.5, hopper_capacity: 8, max_height_m: 0.58}},
    ]);

    const cli = spawnSync(
      process.execPath,
      [SCRIPT, '--from-kickoff', tmp, '--before', '3000', '--proposals', propFile, '--limit', '4', '--grades', 'A,B', '--request-out', reqOut],
      {env: {...process.env, FRC_EXAMPLE_PROVIDER: ''}, encoding: 'utf8'},
    );
    assert.equal(cli.status, 0, cli.stderr);
    const out = JSON.parse(cli.stdout);
    assert.equal(out.status, 'gap');
    assert.deepEqual(JSON.parse(readFileSync(reqOut, 'utf8')), req);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});
