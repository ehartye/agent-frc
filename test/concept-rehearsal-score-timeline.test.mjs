/** @lane merge
 * @subject scripts/concept_rehearsal.py
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PYTHON = process.env.PYTHON || 'python';

function mergedPythonPath() {
  return [path.join(ROOT, 'scripts'), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
}

function hasKernelTrials() {
  const probe = spawnSync(
    PYTHON,
    ['-c', 'import frc_design_kernel.trials.concept_stations, game_model'],
    { cwd: ROOT, env: { ...process.env, PYTHONPATH: mergedPythonPath() }, encoding: 'utf8' },
  );
  return probe.status === 0;
}

const KERNEL_OK = hasKernelTrials();

function runPy(code) {
  return execFileSync(PYTHON, ['-c', code], {
    cwd: ROOT,
    env: { ...process.env, PYTHONPATH: mergedPythonPath() },
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
}

test('_build_score_timeline stays monotonic across incomplete endgame dispute states and dict alliances fallback', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !KERNEL_OK && 'installed frc_design_kernel + game_model not available',
}, () => {
  const pyScript = `
import hashlib, json
from datetime import date
from types import SimpleNamespace

from concept_rehearsal import _build_score_timeline
from game_model import (
    Achievement, Actor, Award, Belonging, Blank, CheckedAt, Control, Count,
    CountedUntil, Coverage, Dispute, DocKind, Document, Duration, Game, Instant,
    Judge, MatchLevel, Nature, Observed, Period, PeriodKind, Points, Season,
    Source, SourceKind, Thing, ThingKind, Treatment,
)
from game_model.vocab_select import CreditEvent

NA = Blank.NOT_APPLICABLE
BOOK = "Synthetic timeline test arena: Opening 0-4s, Main 4-12s."
DOC = Document(
    id="doc.tl", label="timeline rule book", kind=DocKind.MANUAL, version="1",
    issued=date(2000, 1, 1), location="synthetic", sha256=hashlib.sha256(BOOK.encode()).hexdigest(),
)
SRC = Source(
    id="src.tl", label="timeline rule", key="T1", kind=SourceKind.NUMBERED_RULE,
    document=DOC, page=1, quote=BOOK, coverage=Coverage.COVERED,
)
SRC2 = Source(
    id="src.tl2", label="timeline update", key="T2", kind=SourceKind.NUMBERED_RULE,
    document=DOC, page=2, quote=BOOK, coverage=Coverage.COVERED,
)
S = (SRC,)
BOTH = (MatchLevel.QUALIFICATION, MatchLevel.PLAYOFF)

game = Game(
    id="game", label="timeline match", sources=S,
    alliances=Count(2), robots_per_alliance=Count(1), teams_per_alliance=Count(1),
    match_end=Instant(12), momentary_under=Duration(3), continuous_over=Duration(10), year=2000,
)
opening = Period(id="period.opening", label="Opening", sources=S, kind=PeriodKind.PHASE, start=Instant(0), end=Instant(4), control=Control.AUTONOMOUS)
main_p = Period(id="period.main", label="Main", sources=S, kind=PeriodKind.PHASE, start=Instant(4), end=Instant(12), control=Control.DRIVER_OPERATED)
fld = Thing(id="thing.field", label="field", sources=S, kind=ThingKind.FIELD, belongs=Belonging.SHARED, copies=Count(1), part_of=())
robot = Thing(id="thing.robot", label="robot", sources=S, kind=ThingKind.ROBOT, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=())

goal_hit = Achievement(
    id="ach.goal-hit", label="goal hit", sources=S, actor=Actor.ROBOT,
    test=Observed(nature=Nature.EVENT, judged_by=Judge.OFFICIALS, conditions=()),
)
perch_disputed = Achievement(
    id="ach.perch-raw", label="perch raw", sources=S, actor=Actor.ROBOT,
    test=Observed(nature=Nature.STATE, judged_by=Judge.OFFICIALS, conditions=()),
)
awd_goal = Award(
    id="awd.goal", label="goal points", sources=S,
    achievement=goal_hit, value=Points(2), during=(opening, main_p),
    assessed=CountedUntil(until=main_p.end), levels=BOTH, credit_event=CreditEvent.SENSED,
)
awd_perch = Award(
    id="awd.perch", label="perch points", sources=S,
    achievement=perch_disputed, value=Points(3), during=(main_p,),
    assessed=CheckedAt(at=Instant(12), reached_by=NA), levels=BOTH, credit_event=CreditEvent.CHECKED,
)
dispute_perch = Dispute(
    id="disp.perch", label="perch dispute", sources=S,
    about=perch_disputed, field_name="label",
    followed=SRC, overruled=SRC2, overruled_says="alternate reading",
    treatment=Treatment.UNRESOLVED,
)

season = Season([
    DOC, SRC, SRC2, game, opening, main_p, fld, robot,
    goal_hit, perch_disputed, awd_goal, awd_perch, dispute_perch,
])

scenario = SimpleNamespace(
    robots=(
        SimpleNamespace(id="B1", alliance="BLUE", slot=1),
        SimpleNamespace(id="R1", alliance="RED", slot=1),
    )
)
phases = [
    {"id": "period.opening", "start": 0.0, "end": 4.0},
    {"id": "period.main", "start": 4.0, "end": 12.0},
]

# Case 1: endgame dispute state enters at t=10.0s before duration_s=12.0s.
# Score must stay at (4.0, 2.0) at t=10.0s and NEVER plunge to (0.0, 0.0).
res = {
    "durationS": 12.0,
    "summary": {"blueMatchPoints": 7.0, "redMatchPoints": 2.0},
    "nativeOutcome": {
        "readings": [{
            "log": {
                "level": "QUALIFICATION",
                "events": [],
                "alliances": [
                    {
                        "alliance": "BLUE",
                        "happened": [
                            {"achievement": "ach.goal-hit", "period": "period.opening", "robot": 1, "count": 1},
                            {"achievement": "ach.goal-hit", "period": "period.main", "robot": 1, "count": 1},
                            {"achievement": "ach.perch-raw", "period": "period.main", "robot": 1, "count": 1},
                        ],
                        "penalties": [],
                    },
                    {
                        "alliance": "RED",
                        "happened": [
                            {"achievement": "ach.goal-hit", "period": "period.main", "robot": 1, "count": 1},
                        ],
                        "penalties": [],
                    },
                ],
            },
            "events": [
                {"at": 2.0, "robot": "B1", "alliance": "BLUE", "credited": ["ach.goal-hit"]},
                {"at": 5.0, "robot": "B1", "alliance": "BLUE", "credited": ["ach.goal-hit"]},
                {"at": 6.0, "robot": "R1", "alliance": "RED", "credited": ["ach.goal-hit"]},
            ],
            "timeline": [
                {"at": 10.0, "change": "BEGIN", "state": "ach.perch-raw", "holder": "B1"},
            ],
            "credits": [],
            "violations": [],
            "score": {
                "alliances": {
                    "BLUE": {"match_points": {"si": 7.0}, "lines": [{"row": "awd.goal", "amount": {"si": 4.0}}, {"row": "awd.perch", "amount": {"si": 3.0}}]},
                    "RED": {"match_points": {"si": 2.0}, "lines": [{"row": "awd.goal", "amount": {"si": 2.0}}]},
                },
            },
        }],
    },
}

tl = _build_score_timeline(res, season, scenario, phases)
print(json.dumps({"timeline": tl}))
`;
  const raw = runPy(pyScript).trim();
  const { timeline } = JSON.parse(raw);
  assert.ok(Array.isArray(timeline) && timeline.length >= 3, `expected >= 3 timeline points, got ${JSON.stringify(timeline)}`);
  assert.deepEqual(timeline[0], [0.0, 0.0, 0.0]);

  // Failing control: neither alliance may ever plunge to 0.0 or decrease during the endgame dispute window
  for (let i = 1; i < timeline.length; i++) {
    const [tPrev, bPrev, rPrev] = timeline[i - 1];
    const [tCur, bCur, rCur] = timeline[i];
    assert.ok(bCur >= bPrev, `BLUE score dropped from ${bPrev} at t=${tPrev} to ${bCur} at t=${tCur}: ${JSON.stringify(timeline)}`);
    assert.ok(rCur >= rPrev, `RED score dropped from ${rPrev} at t=${tPrev} to ${rCur} at t=${tCur}: ${JSON.stringify(timeline)}`);
  }
  const atEnd = timeline[timeline.length - 1];
  assert.deepEqual(atEnd, [12.0, 7.0, 2.0]);
});

test('enrich_replay_trace populates static humanMannequins for kinematic traces via concept_stations and preserves physics3d mannequins', {
  skip: process.env.FRC_TEST_REQUIRE_LIBRARY !== '1' && !KERNEL_OK && 'installed frc_design_kernel + game_model not available',
}, () => {
  const pyScript = `
import hashlib, json, tempfile
from datetime import date
from pathlib import Path
from types import SimpleNamespace

from concept_rehearsal import enrich_replay_trace
from game_model import (
    Belonging, Control, Count, Coverage, DocKind, Document, Duration,
    Game, Instant, Period, PeriodKind, Season, Source, SourceKind, Thing, ThingKind,
)
from game_model.geometry import read_geometry

BOOK = "Synthetic mannequin test arena: Opening 0-4s, Main 4-12s."
DOC = Document(
    id="doc.man", label="mannequin rule book", kind=DocKind.MANUAL, version="1",
    issued=date(2000, 1, 1), location="synthetic", sha256=hashlib.sha256(BOOK.encode()).hexdigest(),
)
SRC = Source(
    id="src.man", label="mannequin rule", key="M1", kind=SourceKind.NUMBERED_RULE,
    document=DOC, page=1, quote=BOOK, coverage=Coverage.COVERED,
)
S = (SRC,)

game = Game(
    id="game", label="mannequin match", sources=S,
    alliances=Count(2), robots_per_alliance=Count(1), teams_per_alliance=Count(1),
    match_end=Instant(12), momentary_under=Duration(3), continuous_over=Duration(10), year=2000,
)
opening = Period(id="period.opening", label="Opening", sources=S, kind=PeriodKind.PHASE, start=Instant(0), end=Instant(4), control=Control.AUTONOMOUS)
main_p = Period(id="period.main", label="Main", sources=S, kind=PeriodKind.PHASE, start=Instant(4), end=Instant(12), control=Control.DRIVER_OPERATED)
fld = Thing(id="thing.field", label="field", sources=S, kind=ThingKind.FIELD, belongs=Belonging.SHARED, copies=Count(1), part_of=())
ds = Thing(id="thing.driver-station", label="driver station", sources=S, kind=ThingKind.FIXED_STRUCTURE, belongs=Belonging.EACH_ALLIANCE, copies=Count(1), part_of=(fld,))

season = Season([DOC, SRC, game, opening, main_p, fld, ds])

def rect(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

with tempfile.TemporaryDirectory() as td:
    fdir = Path(td) / "field"
    fdir.mkdir()
    authored = {
        "schema": "game_model/field-authored@1",
        "identity": {"year": 2000, "manuals": [DOC.sha256]},
        "boundary": rect(-6.0, -3.0, 6.0, 3.0),
        "items": [
            {
                "kind": "shape",
                "of": "thing.driver-station",
                "alliance": "blue",
                "copy": 1,
                "source": {"cited": ["src.man"]},
                "pieces": [{"plan": rect(-6.6, -1.0, -6.0, 1.0), "band": [0.0, 1.2]}],
            },
            {
                "kind": "shape",
                "of": "thing.driver-station",
                "alliance": "red",
                "copy": 1,
                "source": {"cited": ["src.man"]},
                "pieces": [{"plan": rect(6.0, -1.0, 6.6, 1.0), "band": [0.0, 1.2]}],
            },
        ],
    }
    (fdir / "authored.json").write_text(json.dumps(authored), encoding="utf-8")
    (fdir / "extracted.json").write_text(json.dumps({"schema": "frc-design-kernel/field-geometry@1", "units": {"length": "m", "angle": "deg"}, "items": [], "skipped": {"parts": [], "items": []}}), encoding="utf-8")
    field = read_geometry(fdir)

    scenario = SimpleNamespace(
        robots=(
            SimpleNamespace(id="B1", alliance="BLUE", slot=1, spec=None),
            SimpleNamespace(id="R1", alliance="RED", slot=1, spec=None),
        ),
        scoring_targets=(),
        endgame_targets=(),
        stock=(),
        supplies=(),
        piece_radius_m=0.075,
    )

    kin_res = {
        "mode": "kinematic",
        "durationS": 12.0,
        "frames": [{"t": 0.0, "robotPoses": {}, "centersM": []}],
        "summary": {"blueMatchPoints": 0.0, "redMatchPoints": 0.0},
    }
    enrich_replay_trace(kin_res, season, field, scenario)

    solver_mannequins = [{"id": "hp-blue-1", "alliance": "BLUE", "role": "human_player", "pos": [-7.0, 0.0, 0.0], "yawRad": 0.0}]
    phys_res = {
        "mode": "physics3d",
        "durationS": 12.0,
        "frames": [{"t": 0.0, "robotPoses": {}, "centersM": [], "humanPoses": {"hp-blue-1": [-7.0, 0.0, 0.0, 0.0, 0]}}],
        "summary": {"blueMatchPoints": 0.0, "redMatchPoints": 0.0},
        "humanMannequins": list(solver_mannequins),
    }
    enrich_replay_trace(phys_res, season, field, scenario)

    print(json.dumps({
        "kinCount": len(kin_res.get("humanMannequins") or ()),
        "kinAlliances": sorted({m.get("alliance") for m in (kin_res.get("humanMannequins") or ())}),
        "physMannequins": phys_res.get("humanMannequins"),
    }))
`;
  const raw = runPy(pyScript).trim();
  const out = JSON.parse(raw);
  // Failing control: broken concept_human_transport import leaves kinCount === 0
  assert.ok(out.kinCount >= 2, `expected kinematic trace to receive static humanMannequins, got ${out.kinCount}`);
  assert.deepEqual(out.kinAlliances, ['BLUE', 'RED']);
  // physics3d solver-emitted humanMannequins must be preserved untouched
  assert.equal(out.physMannequins.length, 1);
  assert.equal(out.physMannequins[0].id, 'hp-blue-1');

  // Failing control (Hardening R1 Finding 2): extract_human_mannequins fallback must narrow to except ImportError (not broad except Exception)
  const rehearsalSrc = readFileSync(path.join(ROOT, 'scripts', 'concept_rehearsal.py'), 'utf8');
  const rehearsalReplaySrc = readFileSync(path.join(ROOT, 'scripts', 'concept_rehearsal_replay.py'), 'utf8');
  assert.match(
    rehearsalReplaySrc,
    /from frc_design_kernel\.trials\.concept_stations import extract_human_mannequins[\s\S]{0,200}except ImportError:/,
    'extract_human_mannequins fallback must catch ImportError only, not broad Exception',
  );
  // Failing control: --strict-qc failure must skip pack_replay_viewer so failed seeds never pollute manifest.json
  assert.match(
    rehearsalSrc,
    /if args\.pack_viewer is not None and not strict_failed:/,
    'pack_replay_viewer must be gated on not strict_failed',
  );
  // Failing control: RED-side studies must append -red to runId so BLUE and RED partner runs never collide
  const tournamentSrc = readFileSync(path.join(ROOT, 'scripts', 'concept-tournament.mjs'), 'utf8');
  assert.match(
    tournamentSrc,
    /sideSuffix\s*=\s*sideLower\s*===\s*'red'\s*\?\s*'-red'\s*:\s*''/,
    'concept-tournament.mjs must suffix -red for red-side studies',
  );
});
