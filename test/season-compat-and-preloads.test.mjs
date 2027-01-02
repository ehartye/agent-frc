/** @lane merge
 * @subject scripts/season-compatibility.mjs
 * @subject scripts/kickoff-checkpoints.mjs
 * @subject scripts/concept_rehearsal.py
 * @subject scripts/combine_routines.py
 * @subject scripts/seed_cast.py
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  SEASON_COMPAT_MODULE,
  hasHardIncompatibility,
  parseCompatArgs,
  runSeasonCompatibility,
} from '../scripts/season-compatibility.mjs';
import {runCatalogCli} from '../scripts/kickoff-checkpoints.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PYTHON = process.env.PYTHON || 'python';

test('season-compatibility.mjs parses CLI flags, rejects bad input, and saves JSON via --out with auto-season install', t => {
  // Failure caught: broken CLI flag forwarding, missing --out JSON capture, or skipped auto-season install.
  const dir = mkdtempSync(path.join(tmpdir(), 'season-compat-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  const helpRes = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/season-compatibility.mjs'), '--help'], {
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(helpRes.status, 0, `stdout=${helpRes.stdout} stderr=${helpRes.stderr}`);
  assert.match(helpRes.stdout, /usage/i);

  const outFile = path.join(dir, 'kickoff', 'season-compatibility.json');
  const parsed = parseCompatArgs(['--season', '2099', '--field-dir', 'field', '--no-smoke', '--strict', '--out', outFile]);
  assert.deepEqual(parsed.pythonArgs, ['2099', '--field-dir', 'field', '--no-smoke', '--strict', '--json']);
  assert.equal(parsed.outPath, outFile);
  assert.equal(parsed.strict, true);

  // Negative controls for invalid CLI input
  assert.throws(() => parseCompatArgs(['--bogus']), /Unknown argument/);
  assert.throws(() => parseCompatArgs(['--out']), /Missing value for --out/);
  assert.throws(() => runSeasonCompatibility(['--json']), /requires --season/);

  const installed = new Set();
  const calls = [];
  const runtimeResolver = () => ({python: '/fake/python', seasons: [...installed].sort()});
  const installer = ({seasons}) => {
    for (const s of seasons) installed.add(s);
    return seasons;
  };
  const compatReport = {
    schema: 'frc-design-kernel/season-compatibility@1',
    season: '2098',
    compatible: true,
    strictReady: true,
    status: 'pass',
    blockingIssues: [],
    warnings: [],
  };
  const res = runSeasonCompatibility(['--season', '2098', '--no-smoke', '--strict', '--out', outFile], {
    runtimeResolver,
    installer,
    spawn: (_exe, args) => {
      calls.push(args);
      return {status: 0, stdout: JSON.stringify(compatReport) + '\n', stderr: '', error: null};
    },
  });
  assert.equal(res.status, 0);
  assert.deepEqual(calls[0].slice(0, 4), ['-B', '-m', SEASON_COMPAT_MODULE, '2098']);
  assert.ok(installed.has('2098'));
  assert.ok(existsSync(outFile));
  assert.deepEqual(JSON.parse(readFileSync(outFile, 'utf8')), compatReport);

  // Negative control: --strict fails on hard incompatibility even if subprocess exited 0
  const badReport = {
    schema: 'frc-design-kernel/season-compatibility@1',
    season: '2098',
    compatible: false,
    strictReady: false,
    status: 'fail',
    blockingIssues: [{domain: 'pieceGeometry', code: 'missing_piece', message: 'No pieces'}],
    warnings: [],
  };
  assert.equal(hasHardIncompatibility(compatReport), false);
  assert.equal(hasHardIncompatibility({compatible: true, status: 'warn', blockingIssues: [], warnings: [{domain: 'd', code: 'w', message: 'warn'}]}), false);
  assert.equal(hasHardIncompatibility(badReport), true);
  assert.equal(hasHardIncompatibility({compatible: true, status: 'pass', blockingIssues: [{domain: 'x', code: 'y', message: 'z'}]}), true);

  const strictFail = runSeasonCompatibility(['--season', '2098', '--strict', '--json'], {
    runtimeResolver,
    installer,
    spawn: () => ({status: 0, stdout: JSON.stringify(badReport), stderr: '', error: null}),
  });
  assert.equal(strictFail.status, 1);
});

test('kickoff-checkpoints catalog runs season-compatibility gate and honors --exploratory and --skip-compat-check', t => {
  // Failure caught: catalog silently succeeding on an incompatible season or failing to honor bypass flags.
  const dir = mkdtempSync(path.join(tmpdir(), 'catalog-compat-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const catOut = path.join(dir, 'kickoff', 'motions-catalog.json');
  const expectedCompatOut = path.join(dir, 'kickoff', 'season-compatibility.json');
  const runtimeResolver = () => ({python: '/fake/python', seasons: ['2099']});
  const okSpawn = () => ({status: 0, stdout: '', stderr: '', error: null});
  const installer = () => [];

  // Control 1: compatible -> exit 0 and passes --out next to motions-catalog.json
  let seenCompatArgs = null;
  const okStatus = runCatalogCli(
    ['--season', '2099', '--no-rules-browser', '--out', catOut],
    {
      cwd: dir,
      spawn: okSpawn,
      runtimeResolver,
      installer,
      compatRunner: args => {
        seenCompatArgs = args;
        return {status: 0, report: {compatible: true, status: 'compatible'}};
      },
    },
  );
  assert.equal(okStatus, 0);
  assert.ok(seenCompatArgs.includes('--out'));
  assert.equal(seenCompatArgs[seenCompatArgs.indexOf('--out') + 1], expectedCompatOut);

  // Control 2 (negative): hard incompatibility blocks catalog by default
  const blockedStatus = runCatalogCli(
    ['--season', '2099', '--no-rules-browser', '--out', catOut],
    {
      cwd: dir,
      spawn: okSpawn,
      runtimeResolver,
      installer,
      compatRunner: () => ({status: 1, report: {compatible: false, status: 'incompatible'}}),
    },
  );
  assert.notEqual(blockedStatus, 0);

  // Control 3: --exploratory warns and proceeds even on hard incompatibility
  let strippedExploratory = false;
  const expStatus = runCatalogCli(
    ['--season', '2099', '--no-rules-browser', '--exploratory', '--out', catOut],
    {
      cwd: dir,
      spawn: (_exe, args) => {
        strippedExploratory = !args.includes('--exploratory');
        return {status: 0, stdout: '', stderr: '', error: null};
      },
      runtimeResolver,
      installer,
      compatRunner: () => ({status: 1, report: {compatible: false, status: 'incompatible'}}),
    },
  );
  assert.equal(expStatus, 0);
  assert.equal(strippedExploratory, true);

  // Control 4: --skip-compat-check skips compatRunner completely
  let compatCalled = false;
  const skipStatus = runCatalogCli(
    ['--season', '2099', '--no-rules-browser', '--skip-compat-check', '--out', catOut],
    {
      cwd: dir,
      spawn: okSpawn,
      runtimeResolver,
      installer,
      compatRunner: () => {
        compatCalled = true;
        return {status: 1, report: {compatible: false}};
      },
    },
  );
  assert.equal(skipStatus, 0);
  assert.equal(compatCalled, false);
});

test('concept_rehearsal supports multi-piece per-robot preloads, explicit preload maps, preloadIds preservation, and initialPlacements', t => {
  // Failure caught: mixed alliances all receiving the first preload option, dropped explicit preload maps, overwritten preloadIds, or broken initialPlacements parsing.
  const dir = mkdtempSync(path.join(tmpdir(), 'preload-py-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scriptPath = path.join(dir, 'check_preloads.py');
  writeFileSync(scriptPath, `
import json, sys, types
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts'))})
import concept_rehearsal as cr

def _norm(s):
    return "-".join(str(s).strip().lower().removeprefix("piece.").replace("_", " ").split())

@dataclass(frozen=True)
class FakeOut:
    pieces: tuple[str, ...]

@dataclass(frozen=True)
class FakeSpec:
    capacity: int
    outputs: tuple[FakeOut, ...]
    holdable: tuple[str, ...]
    outputable: tuple[str, ...]
    per_piece_cap: dict[str, int] | None = None

    def can_hold_piece(self, kind, held):
        if len(held) >= self.capacity:
            return False
        tok = _norm(kind)
        if tok not in {_norm(x) for x in self.holdable}:
            return False
        if self.per_piece_cap is not None:
            cap = self.per_piece_cap.get(tok, 0)
            if sum(1 for h in held if _norm(h) == tok) >= cap:
                return False
        return True

    def can_output_piece(self, kind):
        return _norm(kind) in {_norm(x) for x in self.outputable}

@dataclass(frozen=True)
class FakeStock:
    piece_id: str
    kind: str
    at_xyz: tuple[float, float, float]
    area: str

@dataclass(frozen=True)
class FakeRobot:
    id: str
    alliance: str
    slot: int
    spec: FakeSpec
    policy: object
    start_xy: tuple[float, float]
    start_yaw_rad: float
    driver: object
    preload_ids: tuple[str, ...] = ()

# 1. Mixed alliance with preload_options + preload_cap
robots = [
    FakeRobot("B1", "BLUE", 1, FakeSpec(2, (FakeOut(("token-b",)),), ("token-b",), ("token-b",)), None, (0.0, 0.0), 0.0, None),
    FakeRobot("B2", "BLUE", 2, FakeSpec(1, (FakeOut(("token-a",)),), ("token-a",), ("token-a",)), None, (1.0, 0.0), 0.0, None),
    FakeRobot("B3", "BLUE", 3, FakeSpec(2, (FakeOut(("token-b", "token-a")),), ("token-a", "token-b"), ("token-a", "token-b")), None, (2.0, 0.0), 0.0, None),
    FakeRobot("R1", "RED", 1, FakeSpec(2, (FakeOut(("token-a",)),), ("token-a",), ("token-a",)), None, (3.0, 0.0), 0.0, None, preload_ids=("manual-1",)),
    FakeRobot("R2", "RED", 2, FakeSpec(1, (FakeOut(("token-z",)),), ("token-z",), ("token-z",)), None, (4.0, 0.0), 0.0, None),
]
stock = []
season_sup = {"preload_options": (("piece.token-a", 2), ("piece.token-b", 2)), "preload_cap": 2}
res = cr._apply_per_robot_preloads(robots, stock, {"preload": "season"}, {}, season_sup, FakeStock, FakeRobot)
by_id = {r.id: r for r in res}
stock_by_id = {s.piece_id: s.kind for s in stock}
assert [stock_by_id[p] for p in by_id["B1"].preload_ids] == ["piece.token-b", "piece.token-b"], by_id["B1"].preload_ids
assert [stock_by_id[p] for p in by_id["B2"].preload_ids] == ["piece.token-a"], by_id["B2"].preload_ids
assert [stock_by_id[p] for p in by_id["B3"].preload_ids] == ["piece.token-b", "piece.token-b"], by_id["B3"].preload_ids
assert by_id["R1"].preload_ids == ("manual-1",)
assert by_id["R2"].preload_ids == ()

# 2. Legacy fallback (preload tuple only, no preload_options)
stock_leg = []
res_leg = cr._apply_per_robot_preloads(
    [FakeRobot("B1", "BLUE", 1, FakeSpec(3, (FakeOut(("token-a",)),), ("token-a",), ("token-a",)), None, (0.0, 0.0), 0.0, None)],
    stock_leg, {"preload": "season"}, {}, {"preload": ("piece.token-a", 2)}, FakeStock, FakeRobot,
)
assert len(res_leg[0].preload_ids) == 2
assert {s.kind for s in stock_leg} == {"piece.token-a"}

# 3. Explicit preload map + robots[].preload override + wildcard "*"
assert cr._uses_season_preload({"preload": {"B1": "piece.token-a", "*": "season"}}) is True
assert cr._uses_season_preload({"preload": {"B1": "piece.token-a"}, "robots": []}) is False
stock_map = []
robots_map = [
    FakeRobot("B1", "BLUE", 1, FakeSpec(2, (FakeOut(("token-a", "token-b")),), ("token-a", "token-b"), ("token-a", "token-b")), None, (0.0, 0.0), 0.0, None),
    FakeRobot("B2", "BLUE", 2, FakeSpec(2, (FakeOut(("token-a", "token-b")),), ("token-a", "token-b"), ("token-a", "token-b")), None, (1.0, 0.0), 0.0, None),
    FakeRobot("B3", "BLUE", 3, FakeSpec(1, (FakeOut(("token-b",)),), ("token-b",), ("token-b",)), None, (2.0, 0.0), 0.0, None),
]
res_map = cr._apply_per_robot_preloads(
    robots_map,
    stock_map,
    {"preload": {"B1": "piece.token-a", "B2": ["piece.token-a", "piece.token-b"], "*": "season"}},
    {"B2": ["piece.token-b"]},
    season_sup,
    FakeStock,
    FakeRobot,
)
map_by_id = {r.id: r for r in res_map}
map_stock = {s.piece_id: s.kind for s in stock_map}
assert [map_stock[p] for p in map_by_id["B1"].preload_ids] == ["piece.token-a"]
assert [map_stock[p] for p in map_by_id["B2"].preload_ids] == ["piece.token-b"]
assert [map_stock[p] for p in map_by_id["B3"].preload_ids] == ["piece.token-b"]

# Negative control: explicit incompatible preload raises ScenarioConfigError
try:
    cr._apply_per_robot_preloads(
        [FakeRobot("B1", "BLUE", 1, FakeSpec(1, (FakeOut(("token-a",)),), ("token-a",), ("token-a",)), None, (0.0, 0.0), 0.0, None)],
        [], {"preload": {"B1": "piece.token-z"}}, {}, season_sup, FakeStock, FakeRobot,
    )
    raise AssertionError("Expected ScenarioConfigError for incompatible explicit preload")
except cr.ScenarioConfigError:
    pass

# 4. initialPlacements explicit array parsing + invalid type negative control
@dataclass(frozen=True, slots=True)
class FakeInitialPlacement:
    alliance: str
    support_key: str
    piece_kind: str = ""
    count: int = 1
    scored: bool = True
    state_id: str = ""
    state_holds: bool = True

fake_mod = types.ModuleType("frc_design_kernel.trials.concept_preloads")
fake_mod.InitialPlacementSpec = FakeInitialPlacement
fake_mod.extract_season_initial_placements = lambda season, field=None: (
    FakeInitialPlacement("BLUE", "thing.bay blue 1", "piece.token-a", 1, True, f"state.{season}", True),
)
fake_trials = types.ModuleType("frc_design_kernel.trials")
fake_trials.concept_preloads = fake_mod
fake_root = types.ModuleType("frc_design_kernel")
fake_root.trials = fake_trials
sys.modules["frc_design_kernel"] = fake_root
sys.modules["frc_design_kernel.trials"] = fake_trials
sys.modules["frc_design_kernel.trials.concept_preloads"] = fake_mod

ips = cr._parse_initial_placements({
    "initialPlacements": [{
        "alliance": "blue",
        "supportKey": "thing.bay blue 1",
        "pieceKind": "piece.token-a",
        "count": 2,
        "scored": True,
        "stateId": "state.preloaded",
        "stateHolds": True,
    }]
}, None, None, Path("scenario.json"))
assert len(ips) == 1
assert ips[0] == FakeInitialPlacement(
    alliance="BLUE",
    support_key="thing.bay blue 1",
    piece_kind="piece.token-a",
    count=2,
    scored=True,
    state_id="state.preloaded",
    state_holds=True,
)

# "season" mode uses season_sup["initial_placements"] when present, else calls extract_season_initial_placements
ips_from_sup = cr._parse_initial_placements(
    {"initialPlacements": "season"}, "S", "F", Path("scenario.json"),
    season_sup={"initial_placements": (FakeInitialPlacement("RED", "thing.bay red 1", "piece.token-b"),)},
)
assert ips_from_sup == (FakeInitialPlacement("RED", "thing.bay red 1", "piece.token-b"),)

ips_season = cr._parse_initial_placements({"initialPlacements": "season"}, "S", "F", Path("scenario.json"))
assert ips_season == (FakeInitialPlacement("BLUE", "thing.bay blue 1", "piece.token-a", 1, True, "state.S", True),)

try:
    cr._parse_initial_placements({"initialPlacements": {"bad": True}}, None, None, Path("scenario.json"))
    raise AssertionError("Expected ScenarioConfigError for non-list initialPlacements")
except cr.ScenarioConfigError:
    pass

# 5. seed_cast emits both preload="season" and initialPlacements="season"
seed_src = Path(${JSON.stringify(path.join(REPO_ROOT, 'scripts', 'seed_cast.py'))}).read_text(encoding="utf-8")
assert '"preload": "season"' in seed_src
assert '"initialPlacements": "season"' in seed_src

# 6. combine_routines._scenario_uses_preload treats "none"/"false" (case-insensitive) as disabled
import combine_routines as cbr
for disabled in (None, False, "", "   ", "none", "NONE", "None", "false", "FALSE", " False ", {}, []):
    assert cbr._scenario_uses_preload({"preload": disabled}) is False, f"expected False for {disabled!r}"
for enabled in (True, "season", "SEASON", {"B1": "piece.token-a"}):
    assert cbr._scenario_uses_preload({"preload": enabled}) is True, f"expected True for {enabled!r}"
assert cbr._scenario_uses_preload({}) is False

print(json.dumps({"ok": True}))
`, 'utf8');

  const pyRes = spawnSync(PYTHON, ['-B', scriptPath], {encoding: 'utf8', timeout: 10000});
  assert.equal(pyRes.status, 0, `Python preload test failed:\nSTDOUT:\n${pyRes.stdout}\nSTDERR:\n${pyRes.stderr}`);
  assert.deepEqual(JSON.parse(pyRes.stdout.trim()), {ok: true});
});
