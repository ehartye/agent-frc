// Promote a selected frc-design-kernel/concept@1 into a runnable Preliminary Design release folder.
//
// node scripts/concept-promote.mjs SELECTION.json --release 1.0 [--design-name NAME]
//   [--out-dir cad/preliminary-design] [--requirements FILE]
//
// Lowers the pinned concept@1 via frc_design_kernel.lower_concept_to_design into releases/<release>/design.json,
// writes narrative.md, page.json and judgement.json referencing the immutable conceptual premises directly,
// and binds cycle durations & interface groups in judgement.json's premiseBindings.
import path from 'node:path';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { toSI } from './concept-bot.mjs';

const PHASES = ['acquire', 'retain', 'transfer', 'deliver', 'reset', 'endgame', 'park', 'service'];
const USAGE = 'Usage: node "' + fileURLToPath(import.meta.url) + '" SELECTION.json --release MAJOR.MINOR [--design-name NAME] [--out-dir DIR] [--requirements FILE]';
const posix = file => file.split(path.sep).join('/');
const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

function resolvePinned(projectRoot, baseDir, ref) {
  const rel = typeof ref === 'string' ? ref : ref?.file;
  if (!rel) throw Error('Missing file reference in selection record.');
  const fromBase = path.resolve(baseDir, rel);
  if (existsSync(fromBase)) return fromBase;
  const fromRoot = path.resolve(projectRoot, rel);
  if (existsSync(fromRoot)) return fromRoot;
  throw Error('Referenced file not found: ' + rel);
}

function lowerViaKernel(conceptPath, pythonExe) {
  const py = pythonExe ?? process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  const code = 'import json, sys, frc_design_kernel as k; print(json.dumps(k.lower_concept_to_design(k.load_concept(sys.argv[1]))))';
  const stdout = execFileSync(py, ['-B', '-c', code, conceptPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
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

function buildBindings(projectRoot, selection, conceptDoc, design) {
  const groupNames = new Set(Object.keys(design.groups));
  const inputIds = new Set((conceptDoc.inputs ?? []).map(p => p.id));
  const outputIds = new Set((conceptDoc.outputs ?? []).map(p => p.id));
  const bindings = {};
  for (const ref of selection.premises ?? []) {
    const file = path.resolve(projectRoot, ref.file);
    if (!existsSync(file)) continue;
    const p = readJson(file);
    const entry = {};
    if (!p.observes && p.pointer) {
      if (p.pointer === '/inputs/0/secondsPerPiece/value') entry.observes = 'motions.acquire.durationS';
      else if (p.pointer === '/storage/transferTime/value') entry.observes = 'motions.transfer.durationS';
      else if (p.pointer === '/outputs/0/secondsPerPiece/value') entry.observes = 'motions.deliver.durationS';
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
  const selection = readJson(selPath);
  if (selection?.schema !== 'agent-frc/concept-selection@1') {
    throw Error('Supply an agent-frc/concept-selection@1 file.');
  }
  const conceptPath = resolvePinned(root, selDir, selection.concept);
  const conceptDoc = readJson(conceptPath);
  const design = lowerViaKernel(conceptPath, pythonExe);
  const title = designName ?? conceptDoc.name;
  design.name = title + ' ' + release;
  starterMotorsAndDrives(conceptDoc, design);

  const baseDir = path.resolve(root, outDir);
  const releaseDir = path.join(baseDir, 'releases', release);
  mkdirSync(releaseDir, { recursive: true });
  const prefix = posix(path.relative(root, releaseDir)) + '/';
  const write = (name, obj) => {
    const file = path.join(releaseDir, name);
    writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    return { file: prefix + name };
  };

  const source = write('design.json', design);
  const narrativePath = path.join(releaseDir, 'narrative.md');
  if (!existsSync(narrativePath)) {
    writeFileSync(
      narrativePath,
      `# ${title} (${release})\n\nPromoted from conceptual candidate \`${selection.selected}\` (${conceptDoc.name}).\n\n` +
        `Selection basis: ${selection.basis}\n`,
      'utf8',
    );
  }
  const reqRel = requirementsFile
    ? posix(path.relative(root, path.resolve(root, requirementsFile)))
    : posix(path.relative(root, path.join(baseDir, 'requirements.json')));
  const scaffoldedRequirements = scaffoldRequirements(root, reqRel, design);
  const pageObj = {
    schema: 'agent-frc/review-page@1',
    title: `${title} ${release}`,
    context: `Promoted from conceptual study ${selection.scenarioId} (${selection.selected})`,
    architecture: conceptDoc.basis,
    focus: 'Verify the preliminary blockout stays inside the conceptual envelope, mass and capability North Star.',
    notes: [
      `Lowered deterministically from ${posix(path.relative(root, conceptPath))} via frc_design_kernel.lower_concept_to_design.`,
    ],
  };
  const page = write('page.json', pageObj);
  const listed = { acquire: ['acquire'], transfer: ['transfer'], deliver: ['deliver'], park: ['park'], service: ['service_output'] };
  const cycle = PHASES.map(phase => (listed[phase]
    ? { phase, motions: listed[phase] }
    : { phase, notApplicable: `Starter blockout promoted from ${conceptDoc.id} has no separate ${phase} motion.` }));

  const premiseBindings = buildBindings(root, selection, conceptDoc, design);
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
          basis: `Promoted from concept selection ${posix(path.relative(root, selPath))}.` },
      ],
    },
    premises: (selection.premises ?? []).map(p => ({ file: p.file })),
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
  return { releaseDir, designFile: source.file, judgementFile: judgementRef.file, pageFile: page.file, requirementsFile: reqRel, scaffoldedRequirements, premiseCount: judgement.premises.length };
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
