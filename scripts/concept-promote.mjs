// Promote a selected frc-design-kernel/concept@1 into a runnable Preliminary Design release folder.
//
// node scripts/concept-promote.mjs SELECTION.json --release 1.0 [--design-name NAME]
//   [--out-dir cad/preliminary-design] [--requirements FILE]
//
// Lowers the pinned concept@1 via frc_design_kernel.lower_concept_to_design into releases/<release>/design.json,
// writes narrative.md, page.json and judgement.json referencing the immutable conceptual premises directly,
// and binds cycle durations & interface groups in judgement.json's premiseBindings.
import path from 'node:path';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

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

function boxCenter(solid) {
  const s = solid.shape;
  if (s.kind === 'box') return [0, 1, 2].map(i => 0.5 * (s.fromMm[i] + s.toMm[i]));
  return [0, 0, 0];
}

function computeControl(design) {
  const byName = new Map(design.solids.map(s => [s.name, s]));
  const moving = byName.get('intake_roller');
  const fixed = byName.get('storage_bay');
  if (!moving || !fixed) throw Error('Lowered design is missing intake_roller or storage_bay for displaced control.');
  const mc = boxCenter(moving), fc = boxCenter(fixed);
  const offsetMm = [0, 1, 2].map(i => Number((mc[i] - fc[i]).toFixed(2)));
  return {
    motion: 'acquire',
    displaced: 'storage_bay',
    moving: 'intake_roller',
    offsetMm,
    basis: 'Shift fixed storage_bay into intake_roller during acquire to verify clearance rejection.',
  };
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
  writeFileSync(
    narrativePath,
    `# ${title} (${release})\n\nPromoted from conceptual candidate \`${selection.selected}\` (${conceptDoc.name}).\n\n` +
      `Selection basis: ${selection.basis}\n`,
    'utf8',
  );
  const reqRel = requirementsFile
    ? posix(path.relative(root, path.resolve(root, requirementsFile)))
    : posix(path.relative(root, path.join(baseDir, 'requirements.json')));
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
    risks: [],
    page,
  };
  const judgementRef = write('judgement.json', judgement);
  return { releaseDir, designFile: source.file, judgementFile: judgementRef.file, pageFile: page.file, premiseCount: judgement.premises.length };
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
