// Promote a selected frc-design-kernel/concept@1 into a runnable Preliminary Design release folder.
//
// node scripts/concept-promote.mjs SELECTION.json --release 1.0 [--design-name NAME]
//   [--out-dir cad/preliminary-design] [--requirements FILE]
//
// Lowers the pinned concept@1 via frc_design_kernel.lower_concept_to_design into releases/<release>/design.json,
// writes narrative.md, page.json and judgement.json referencing the immutable conceptual premises directly,
// and binds cycle durations & interface groups in judgement.json's premiseBindings.
import path from 'node:path';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { toSI } from './concept-bot.mjs';
import { CONCEPT_HANDOFF_SCHEMA, buildConceptHandoff, validateConceptHandoff } from './phase-contracts.mjs';
import { resolveKernelCliPython } from './game-runtime.mjs';

import {readJson, posix} from './lib/io-utils.mjs';

const PHASES = ['acquire', 'retain', 'transfer', 'deliver', 'reset', 'endgame', 'park', 'service'];
const USAGE = 'Usage: node "' + fileURLToPath(import.meta.url) + '" SELECTION.json --release MAJOR.MINOR [--design-name NAME] [--out-dir DIR] [--requirements FILE]';

function resolvePinned(projectRoot, baseDir, ref) {
  const rel = typeof ref === 'string' ? ref : ref?.file;
  if (!rel) throw Error('Missing file reference in selection record.');
  const fromBase = path.resolve(baseDir, rel);
  if (existsSync(fromBase)) return fromBase;
  const fromRoot = path.resolve(projectRoot, rel);
  if (existsSync(fromRoot)) return fromRoot;
  throw Error('Referenced file not found: ' + rel);
}

function findGameSelection(root, requirementsFile) {
  const candidates = [];
  if (requirementsFile) {
    const reqPath = path.resolve(root, requirementsFile);
    if (existsSync(reqPath)) {
      try {
        const req = readJson(reqPath);
        if (req?.game?.file) candidates.push(path.resolve(root, req.game.file));
      } catch { /* ignore */ }
    }
  }
  candidates.push(path.join(root, 'kickoff/game-selection.json'));
  const kickoffDir = path.join(root, 'kickoff');
  if (existsSync(kickoffDir)) {
    for (const f of readdirSync(kickoffDir)) {
      if (f.endsWith('-selection.json')) candidates.push(path.join(kickoffDir, f));
    }
  }
  return candidates.find(p => existsSync(p)) ?? null;
}

function lowerViaKernel(conceptPath, pythonExe, gameSelectionPath) {
  const py = resolveKernelCliPython({ python: pythonExe });
  const code = `
import json, sys
from pathlib import Path
import frc_design_kernel as k
concept = k.load_concept(sys.argv[1])
metrics = None
sel_arg = sys.argv[2] if len(sys.argv) > 2 else ""
if sel_arg:
    try:
        from game_model.answers import answers as gm_answers
        from game_model.installed import load_installed
        from game_model.snapshots import read_snapshot
        from frc_design_kernel.measure.piece_geometry import pieces_metrics_from_answers
        sel_path = Path(sel_arg)
        sel = json.loads(sel_path.read_text(encoding="utf-8"))
        season_obj = None
        if sel.get("season"):
            season_obj = load_installed(sel["season"])
        elif sel.get("snapshot"):
            snap = (sel_path.parent / sel["snapshot"]).resolve()
            if snap.is_file():
                season_obj = read_snapshot(snap)
        elif sel.get("seasonPack"):
            snap = (sel_path.parent / sel["seasonPack"] / "snapshot.json").resolve()
            if snap.is_file():
                season_obj = read_snapshot(snap)
        if season_obj is not None:
            metrics = pieces_metrics_from_answers(gm_answers(season_obj)) or None
    except Exception:
        metrics = None
print(json.dumps(k.lower_concept_to_design(concept, piece_metrics=metrics)))
`.trim();
  const stdout = execFileSync(py, ['-B', '-c', code, conceptPath, gameSelectionPath ?? ''], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(stdout);
}

export function shapeCenter(s) {
  if (!s || typeof s !== 'object') return [0, 0, 0];
  if (Array.isArray(s.fromMm) && Array.isArray(s.toMm)) return [0, 1, 2].map(i => 0.5 * (s.fromMm[i] + s.toMm[i]));
  if (Array.isArray(s.centerMm) && s.centerMm.length >= 3) return s.centerMm.slice(0, 3);
  if (s.kind === 'prism' && Array.isArray(s.outlineMm) && s.outlineMm.length && typeof s.fromMm === 'number' && typeof s.toMm === 'number') {
    const u = s.outlineMm.reduce((acc, p) => acc + p[0], 0) / s.outlineMm.length;
    const v = s.outlineMm.reduce((acc, p) => acc + p[1], 0) / s.outlineMm.length;
    const w = 0.5 * (s.fromMm + s.toMm);
    if (s.plane === 'xz') return [u, w, v];
    if (s.plane === 'yz') return [w, u, v];
    return [u, v, w];
  }
  if ((s.kind === 'union' || s.kind === 'intersection') && Array.isArray(s.of) && s.of.length) {
    const centers = s.of.map(shapeCenter);
    return [0, 1, 2].map(i => centers.reduce((a, c) => a + c[i], 0) / centers.length);
  }
  if (s.kind === 'difference' && s.from) return shapeCenter(s.from);
  return [0, 0, 0];
}

function boxCenter(solid) {
  return shapeCenter(solid?.shape);
}

function computeControl(design) {
  const solids = design.solids ?? [];
  const drives = design.drives ?? {};
  const motions = design.motions ?? {};
  for (const [motionId, entry] of Object.entries(motions)) {
    const moved = new Set(Object.keys(entry?.moves ?? {}));
    for (const dName of Object.keys(entry?.drive ?? {})) {
      const g = drives[dName]?.joint?.group;
      if (g) moved.add(g);
    }
    if (!moved.size) continue;
    const moving = solids.find(s => moved.has(s.group));
    const fixed = solids.find(s => s.name === 'storage_bay' && !moved.has(s.group))
      ?? solids.find(s => !moved.has(s.group) && design.groups?.[s.group]?.role !== 'payload');
    if (!moving || !fixed) continue;
    const mc = boxCenter(moving), fc = boxCenter(fixed);
    let offsetMm = [0, 1, 2].map(i => Number((mc[i] - fc[i]).toFixed(2)));
    if (!offsetMm.some(Boolean)) offsetMm = [50, 0, 0];
    return {
      motion: motionId,
      displaced: fixed.name,
      moving: moving.name,
      offsetMm,
      basis: `Shift fixed ${fixed.name} into ${moving.name} during ${motionId} to verify clearance rejection.`,
    };
  }
  throw Error('Lowered design needs at least one moving and one stationary solid for displaced control.');
}

function starterMotorsAndDrives(conceptDoc, design) {
  const hasMotors = Object.keys(design.motors ?? {}).length > 0;
  const hasDrives = Object.keys(design.drives ?? {}).length > 0;
  if (hasMotors && hasDrives) return;
  const driveSolid = (design.solids ?? []).find(s => design.groups?.[s.group]?.role === 'drive');
  if (!driveSolid) return;
  let motorName = Object.keys(design.motors ?? {})[0];
  if (!hasMotors) {
    motorName = 'starter motor';
    design.motors = {
      [motorName]: {
        note: 'Starter brushless motor figures aligned with promoted concept.',
        ktNmPerA: { value: 0.018, assumed: [0.017, 0.019] },
        ohm: { value: 0.05, assumed: [0.045, 0.06] },
        keVsPerRad: { value: 0.018, assumed: [0.017, 0.019] },
      },
    };
  }
  if (!hasDrives) {
    const wheelD = conceptDoc.drive?.wheelDiameter;
    const radiusMm = wheelD ? Number((toSI(wheelD.value, 'drive.wheelDiameter', wheelD.unit) * 500).toFixed(1)) : 50.8;
    const m = conceptDoc.mass;
    const toKg = v => Number(toSI(v, 'mass', m?.unit ?? 'kg').toFixed(2));
    const movingKg = m ? { value: Number(((toKg(m.min) + toKg(m.max)) / 2).toFixed(2)), assumed: [toKg(m.min), toKg(m.max)] } : { value: 45, assumed: [40, 50] };
    design.drives = {
      drivetrain: {
        motor: motorName,
        motorSolid: driveSolid.name,
        count: conceptDoc.drive?.modules ?? 4,
        gear: 6.75,
        efficiency: { value: 0.85, assumed: [0.75, 0.92] },
        supplyLimitA: 40,
        radiusMm,
        movingKg,
        note: `Starter drivetrain aligned with ${conceptDoc.id}.`,
      },
    };
  }
}

function scaffoldRequirements(root, reqRel, design) {
  const reqPath = path.resolve(root, reqRel);
  if (existsSync(reqPath)) return false;
  mkdirSync(path.dirname(reqPath), { recursive: true });
  const kickoffDir = path.join(root, 'kickoff');
  let gameRel = 'kickoff/game-selection.json';
  if (existsSync(kickoffDir) && !existsSync(path.join(kickoffDir, 'game-selection.json'))) {
    const found = readdirSync(kickoffDir).find(f => f.endsWith('-selection.json'));
    if (found) gameRel = 'kickoff/' + found;
  }
  const massAccounting = {};
  if (design.groups?.battery) massAccounting.BATTERY = { groups: ['battery'], basis: 'Starter battery group from promoted concept.' };
  if (design.groups?.bumper) massAccounting.BUMPERS = { groups: ['bumper'], basis: 'Starter bumper group from promoted concept.' };
  writeFileSync(reqPath, JSON.stringify({
    schema: 'agent-frc/design-criteria@1',
    basis: 'Starter design criteria scaffolded from concept promotion; verify against kickoff game limits.',
    minBusV: 9,
    game: { file: gameRel },
    massAccounting,
  }, null, 2) + '\n', 'utf8');
  return true;
}

function syncLoadedDriveMass(design) {
  const cargo = design?.cargo;
  const groups = design?.groups ?? {};
  const drives = design?.drives ?? {};
  if (!cargo || !Object.keys(drives).length) return;
  const excluded = new Set(['payload', 'service', 'fixture']);
  let dryVal = 0;
  let dryMin = 0;
  let dryMax = 0;
  for (const g of Object.values(groups)) {
    if (excluded.has(g?.role)) continue;
    const mk = g?.massKg;
    if (typeof mk?.value !== 'number') continue;
    dryVal += mk.value;
    dryMin += mk.assumed?.[0] ?? mk.value;
    dryMax += mk.assumed?.[1] ?? mk.value;
  }
  const pMass = groups[cargo.group ?? 'payload']?.massKg;
  const payVal = typeof pMass?.value === 'number' ? pMass.value : 0;
  const payMin = pMass?.assumed?.[0] ?? payVal;
  const payMax = pMass?.assumed?.[1] ?? payVal;
  if (dryVal <= 0 || payVal <= 0) return;
  const totalVal = Number((dryVal + payVal).toFixed(2));
  for (const drive of Object.values(drives)) {
    const mk = drive?.movingKg;
    if (!mk || typeof mk.value !== 'number') continue;
    if (mk.value >= 0.5 * dryVal && mk.value < totalVal) {
      const lo = Number(Math.min(mk.assumed?.[0] ?? totalVal, dryMin + payMin).toFixed(2));
      const hi = Number(Math.max(mk.assumed?.[1] ?? totalVal, dryMax + payMax, totalVal).toFixed(2));
      drive.movingKg = { value: totalVal, assumed: [lo, hi > lo ? hi : Number((lo + 0.01).toFixed(2))] };
    }
  }
}

function buildBindingsFromPremises(premiseDocs, conceptDoc, design) {
  const groupNames = new Set(Object.keys(design.groups));
  const inputIds = new Set((conceptDoc.inputs ?? []).map(p => p.id));
  const outputIds = new Set((conceptDoc.outputs ?? []).map(p => p.id));
  const bindings = {};
  for (const p of premiseDocs ?? []) {
    if (!p || typeof p !== 'object' || !p.id) continue;
    const entry = {};
    if (!p.observes && p.pointer) {
      if (p.pointer === '/inputs/0/secondsPerPiece/value') entry.observes = 'motions.acquire.durationS';
      else if (p.pointer === '/storage/transferTime/value') entry.observes = 'motions.transfer.durationS';
      else if (p.pointer === '/outputs/0/secondsPerPiece/value') entry.observes = 'motions.deliver.durationS';
      else {
        const capMatch = /^\/storage\/capacity\/([^/]+)\/value$/.exec(p.pointer);
        if (capMatch) {
          const piece = capMatch[1].replace(/~1/g, '/').replace(/~0/g, '~');
          entry.observes = 'storage.capacity.' + piece;
        }
      }
    }
    const mapped = (p.interfaces ?? ['robot']).map(name => {
      if (name === 'robot' || groupNames.has(name)) return name;
      if (inputIds.has(name)) return groupNames.has('intake') ? 'intake' : 'robot';
      if (outputIds.has(name)) return groupNames.has('output') ? 'output' : 'robot';
      return 'robot';
    });
    const dedup = [...new Set(mapped)];
    if (JSON.stringify(dedup) !== JSON.stringify(p.interfaces)) entry.interfaces = dedup;
    if (Object.keys(entry).length) bindings[p.id] = entry;
  }
  return bindings;
}

export function promoteConcept({ projectRoot, selectionFile, release, designName, outDir = 'cad/preliminary-design', requirementsFile, pythonExe }) {
  if (!/^[1-9][0-9]{0,3}\.(0|[1-9][0-9]{0,3})$/.test(release)) {
    throw Error('Use MAJOR.MINOR as the release version, such as 1.0.');
  }
  const root = path.resolve(projectRoot);
  const selPath = path.resolve(root, selectionFile);
  const selDir = path.dirname(selPath);
  const inputDoc = readJson(selPath);
  let handoff, conceptDoc, conceptPath = null, tempConceptFile = null;
  const baseDir = path.resolve(root, outDir);
  const reqRel = requirementsFile
    ? posix(path.relative(root, path.resolve(root, requirementsFile)))
    : posix(path.relative(root, path.join(baseDir, 'requirements.json')));
  const gameSelectionPath = findGameSelection(root, path.resolve(root, reqRel));

  if (inputDoc?.schema === CONCEPT_HANDOFF_SCHEMA) {
    const v = validateConceptHandoff(inputDoc);
    if (!v.ok) throw Error('Invalid concept handoff: ' + v.errors.join('; '));
    if (!inputDoc.conceptSnapshot || typeof inputDoc.conceptSnapshot !== 'object') {
      throw Error('Concept handoff must inline conceptSnapshot to promote into preliminary design.');
    }
    handoff = inputDoc;
    conceptDoc = inputDoc.conceptSnapshot;
    tempConceptFile = path.join(tmpdir(), `concept-promote-${process.pid}-${Date.now()}.json`);
    writeFileSync(tempConceptFile, JSON.stringify(conceptDoc, null, 2) + '\n', 'utf8');
    conceptPath = tempConceptFile;
  } else if (inputDoc?.schema === 'agent-frc/concept-selection@1') {
    conceptPath = resolvePinned(root, selDir, inputDoc.concept);
    conceptDoc = readJson(conceptPath);
    const premiseDocs = [];
    for (const ref of inputDoc.premises ?? []) {
      const pf = path.resolve(root, ref.file);
      if (existsSync(pf)) premiseDocs.push(readJson(pf));
    }
    handoff = buildConceptHandoff({
      mode: 'promoted',
      selectionFile: posix(path.relative(root, selPath)),
      studyId: inputDoc.scenarioId ?? null,
      candidateId: inputDoc.selected ?? conceptDoc.id,
      architectureName: designName ?? conceptDoc.name ?? inputDoc.selected,
      basis: inputDoc.basis ?? 'Promoted from concept selection.',
      actor: inputDoc.actor ?? null,
      gameRef: {
        selectionFile: gameSelectionPath ? posix(path.relative(root, gameSelectionPath)) : null,
        season: inputDoc.native?.rules?.season ?? null,
        snapshot: null,
      },
      conceptSnapshot: conceptDoc,
      premises: premiseDocs,
    });
  } else {
    throw Error('Supply an agent-frc/concept-handoff@1 or agent-frc/concept-selection@1 file.');
  }

  let design;
  try {
    design = lowerViaKernel(conceptPath, pythonExe, gameSelectionPath);
  } finally {
    if (tempConceptFile) rmSync(tempConceptFile, { force: true });
  }
  const title = designName ?? handoff.origin.architectureName ?? conceptDoc.name;
  design.name = title + ' ' + release;
  starterMotorsAndDrives(conceptDoc, design);
  syncLoadedDriveMass(design);

  const releaseDir = path.join(baseDir, 'releases', release);
  mkdirSync(releaseDir, { recursive: true });
  const prefix = posix(path.relative(root, releaseDir)) + '/';
  const write = (name, obj) => {
    const file = path.join(releaseDir, name);
    writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    return { file: prefix + name };
  };

  const conceptHandoffRef = write('concept-handoff.json', handoff);
  const source = write('design.json', design);
  const narrativePath = path.join(releaseDir, 'narrative.md');
  if (!existsSync(narrativePath)) {
    writeFileSync(
      narrativePath,
      `# ${title} (${release})\n\nPromoted from conceptual candidate \`${handoff.origin.candidateId ?? conceptDoc.id}\` (${conceptDoc.name}).\n\n` +
        `Selection basis: ${handoff.origin.basis}\n`,
      'utf8',
    );
  }
  const scaffoldedRequirements = scaffoldRequirements(root, reqRel, design);
  const pageObj = {
    schema: 'agent-frc/review-page@1',
    title: `${title} ${release}`,
    context: `Promoted from conceptual study ${handoff.origin.studyId ?? 'handoff'} (${handoff.origin.candidateId ?? conceptDoc.id})`,
    architecture: conceptDoc.basis,
    focus: 'Verify the preliminary blockout stays inside the conceptual envelope, mass and capability North Star.',
    notes: [
      `Lowered deterministically from ${posix(path.relative(root, selPath))} via frc_design_kernel.lower_concept_to_design.`,
    ],
  };
  const page = write('page.json', pageObj);
  const listed = { acquire: ['acquire'], transfer: ['transfer'], deliver: ['deliver'], park: ['park'], service: ['service_output'] };
  const cycle = PHASES.map(phase => (listed[phase]
    ? { phase, motions: listed[phase] }
    : { phase, notApplicable: `Starter blockout promoted from ${conceptDoc.id} has no separate ${phase} motion.` }));

  const premiseBindings = buildBindingsFromPremises(handoff.premises, conceptDoc, design);
  const judgement = {
    schema: 'agent-frc/layout-judgement@2',
    issue: `${conceptDoc.id}-${release}`,
    source,
    records: { folder: prefix + 'records' },
    requirements: { file: reqRel },
    narrative: {
      file: prefix + 'narrative.md',
      objectives: [
        { objective: 'Acquire, transfer, deliver and park inside conceptual bounds', disposition: 'represented',
          basis: `Promoted from concept handoff ${conceptHandoffRef.file}.` },
      ],
    },
    conceptHandoff: conceptHandoffRef,
    premises: [],
    ...(Object.keys(premiseBindings).length ? { premiseBindings } : {}),
    rules: { minGapMm: 1, depth: 9, allowanceBasis: 'Starter 1 mm packaging reserve for promoted blockout', pathToleranceMm: 40 },
    purposes: { park: ['park'], service: { service_output: { extract: true } } },
    cycle,
    control: computeControl(design),
    missionCases: Object.keys(design.trials ?? {}).length
      ? [{ name: 'deliver', trial: Object.keys(design.trials)[0], accomplishes: 'delivered', objective: 'Acquire, transfer, deliver and park inside conceptual bounds' }]
      : [],
    risks: Object.keys(design.trials ?? {}).length
      ? []
      : [{ id: 'starter-trials-needed', risk: 'Promoted starter blockout has no physical trials authored yet.',
           closedBy: 'Author physical trials under design.trials and declare missionCases in judgement.json before marking effective.' }],
    page,
  };
  const judgementRef = write('judgement.json', judgement);
  return { releaseDir, conceptHandoffFile: conceptHandoffRef.file, designFile: source.file, judgementFile: judgementRef.file, pageFile: page.file, requirementsFile: reqRel, scaffoldedRequirements, premiseCount: (handoff.premises ?? []).length };
}

export function main(args, { cwd = process.cwd(), log = console.log, error = console.error } = {}) {
  let selectionFile, release, designName, outDir = 'cad/preliminary-design', requirementsFile;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i], next = () => { const v = args[++i]; if (v === undefined || v.startsWith('--')) throw Error(USAGE); return v; };
    try {
      if (arg === '--release') release = next();
      else if (arg === '--design-name') designName = next();
      else if (arg === '--out-dir') outDir = next();
      else if (arg === '--requirements') requirementsFile = next();
      else if (!arg.startsWith('--') && selectionFile === undefined) selectionFile = arg;
      else throw Error(USAGE);
    } catch (e) { error(e.message); return 2; }
  }
  if (!selectionFile || !release) { error(USAGE); return 2; }
  try {
    const res = promoteConcept({ projectRoot: cwd, selectionFile, release, designName, outDir, requirementsFile });
    log(`Promoted concept into ${posix(path.relative(cwd, res.releaseDir))}`);
    log(`  Design:    ${res.designFile}`);
    log(`  Judgement: ${res.judgementFile} (${res.premiseCount} conceptual premises linked)`);
    return 0;
  } catch (e) {
    error(e.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
