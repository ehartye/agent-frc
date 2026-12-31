// Re-run the Conceptual Study with Preliminary Design's measured envelope, mass and timings as a new candidate.
//
// node scripts/concept-retest.mjs SELECTION.json --judgement JUDGEMENT.json [--out DIR] [--game-runtime DIRECTORY]
//
// Derives <id>-prelim-measured.json (frc-design-kernel/concept@1 with label: "observed") from the latest
// issued preliminary verdict, adds it to a cloned study beside the original candidates, runs concept-tournament,
// and reports whether the measured preliminary robot still leads or flips the leader.
import path from 'node:path';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { fromSI } from './concept-bot.mjs';
import { runTournament } from './concept-tournament.mjs';

import {readJson, posix, sha256 as hash} from './lib/io-utils.mjs';

const USAGE = 'Usage: node "' + fileURLToPath(import.meta.url) + '" SELECTION.json --judgement JUDGEMENT.json [--out DIR] [--game-runtime DIRECTORY]';

function findLatestVerdict(recordsDir) {
  if (!existsSync(recordsDir)) throw Error('Records folder does not exist: ' + recordsDir);
  const indexFile = path.join(recordsDir, 'layout-issue.json');
  if (existsSync(indexFile)) {
    const index = readJson(indexFile);
    const vf = path.join(recordsDir, index.latest, 'layout-verdict.json');
    if (existsSync(vf)) return readJson(vf);
  }
  const candidates = [];
  for (const name of readdirSync(recordsDir)) {
    for (const vName of ['layout-verdict.json', 'verdict.json']) {
      const vf = path.join(recordsDir, name, vName);
      if (existsSync(vf)) candidates.push({ file: vf, mtime: statSync(vf).mtimeMs });
    }
  }
  if (!candidates.length) throw Error('No issued layout-verdict.json found under ' + recordsDir + '. Run preliminary-check first.');
  candidates.sort((a, b) => b.mtime - a.mtime);
  return readJson(candidates[0].file);
}

function setObserved(q, field, siVal, note) {
  const unit = q.unit;
  const val = Number(fromSI(siVal, field, unit).toFixed(4));
  const out = { ...q, label: 'observed', basis: note };
  if ('value' in out) out.value = val;
  if ('min' in out && 'max' in out) { out.min = val; out.max = val; }
  return out;
}

export function deriveMeasuredConcept(conceptDoc, verdict, issueName) {
  const measured = structuredClone(conceptDoc);
  measured.id = `${conceptDoc.id}-prelim-measured`;
  measured.name = `${conceptDoc.name} (prelim measured)`;
  measured.basis = `Observed bounds from preliminary layout ${issueName} (${verdict.design}).`;
  const env = verdict.envelope;
  if (env) {
    const map = [
      ['frameLength', env.frameLengthMm],
      ['frameWidth', env.frameWidthMm],
      ['stowedHeight', env.stowedHeightMm],
      ['maxHeight', env.maxHeightMm],
      ['maxReach', env.maxReachMm],
    ];
    for (const [field, mm] of map) {
      if (Number.isFinite(mm) && measured.body?.[field]) {
        measured.body[field] = setObserved(measured.body[field], `body.${field}`, mm / 1000, `Measured 3D OCP ${field} (${mm} mm) in ${issueName}.`);
      }
    }
    if (measured.body.maxHeight.value < measured.body.stowedHeight.value) {
      measured.body.maxHeight.value = measured.body.stowedHeight.value;
    }
  }
  const rangeKg = verdict.weight?.rangeKg;
  if (Array.isArray(rangeKg) && rangeKg.length === 2) {
    const unit = measured.mass?.unit ?? 'kg';
    measured.mass = {
      min: Number(fromSI(rangeKg[0], 'mass', unit).toFixed(4)),
      max: Number(fromSI(rangeKg[1], 'mass', unit).toFixed(4)),
      unit,
      label: 'observed',
      basis: `Measured 3D mass range [${rangeKg[0].toFixed(2)}, ${rangeKg[1].toFixed(2)}] kg in ${issueName}.`,
    };
  }
  for (const p of verdict.premises ?? []) {
    if (!p.pointer || p.value == null) continue;
    const obsVal = Array.isArray(p.value) ? p.value[1] : p.value;
    if (!Number.isFinite(obsVal)) continue;
    if (p.pointer === '/inputs/0/secondsPerPiece/value' && measured.inputs?.[0]?.secondsPerPiece) {
      measured.inputs[0].secondsPerPiece = setObserved(measured.inputs[0].secondsPerPiece, 'inputs[].secondsPerPiece', obsVal, `Observed in ${issueName}.`);
    } else if (p.pointer === '/storage/transferTime/value' && measured.storage?.transferTime) {
      measured.storage.transferTime = setObserved(measured.storage.transferTime, 'storage.transferTime', obsVal, `Observed in ${issueName}.`);
    } else if (p.pointer === '/outputs/0/secondsPerPiece/value' && measured.outputs?.[0]?.secondsPerPiece) {
      measured.outputs[0].secondsPerPiece = setObserved(measured.outputs[0].secondsPerPiece, 'outputs[].secondsPerPiece', obsVal, `Observed in ${issueName}.`);
    } else {
      const capMatch = /^\/storage\/capacity\/([^/]+)\/value$/.exec(p.pointer);
      const pieceKey = capMatch?.[1]?.replace(/~1/g, '/').replace(/~0/g, '~');
      if (pieceKey && measured.storage?.capacity?.[pieceKey]) {
        measured.storage.capacity[pieceKey] = setObserved(
          measured.storage.capacity[pieceKey],
          'storage.capacity.*',
          Math.max(1, Math.round(obsVal)),
          `Observed in ${issueName}.`,
        );
      }
    }
  }
  return measured;
}

export async function retestConcept({ projectRoot, selectionFile, judgementFile, outDir, gameRuntime, log = () => {} }) {
  const root = path.resolve(projectRoot);
  const selPath = path.resolve(root, selectionFile);
  const selDir = path.dirname(selPath);
  const selection = readJson(selPath);
  const jPath = path.resolve(root, judgementFile);
  const judgement = readJson(jPath);
  const recordsDir = path.resolve(root, judgement.records.folder);
  const verdict = findLatestVerdict(recordsDir);

  const resolveRef = (ref, label) => {
    const rel = typeof ref === 'string' ? ref : ref?.file;
    if (!rel) throw Error(`Missing ${label} file reference in selection record.`);
    const fromRoot = path.resolve(root, rel);
    if (existsSync(fromRoot)) return fromRoot;
    const fromSel = path.resolve(selDir, rel);
    if (existsSync(fromSel)) return fromSel;
    throw Error(`Referenced ${label} file not found: ${rel}`);
  };
  const resultsPath = resolveRef(selection.results, 'results');
  const resultsDir = path.dirname(resultsPath);
  const results = readJson(resultsPath);
  const studyPath = path.resolve(resultsDir, results.study.file);
  const studyDir = path.dirname(studyPath);
  const study = readJson(studyPath);
  let conceptDoc = null;
  if (judgement.conceptHandoff?.file) {
    const chPath = path.resolve(root, judgement.conceptHandoff.file);
    if (existsSync(chPath)) {
      const ch = readJson(chPath);
      if (ch?.conceptSnapshot && typeof ch.conceptSnapshot === 'object') {
        conceptDoc = ch.conceptSnapshot;
      }
    }
  }
  if (!conceptDoc) {
    const conceptPath = resolveRef(selection.concept, 'concept');
    conceptDoc = readJson(conceptPath);
  }

  const dest = path.resolve(root, outDir ?? path.join(path.relative(root, selDir), 'retest'));
  mkdirSync(dest, { recursive: true });
  const measuredDoc = deriveMeasuredConcept(conceptDoc, verdict, judgement.issue);
  const measuredFile = path.join(dest, `${measuredDoc.id}.json`);
  const measuredBytes = Buffer.from(JSON.stringify(measuredDoc, null, 2) + '\n', 'utf8');
  writeFileSync(measuredFile, measuredBytes);

  const retestStudy = structuredClone(study);
  retestStudy.id = `${study.id}-prelim-retest`;
  retestStudy.conceptSweeps = { defaults: false, axes: {} };
  retestStudy.contexts = (study.contexts ?? []).map(ctx => ({
    ...ctx,
    scenario: posix(path.relative(dest, path.resolve(studyDir, ctx.scenario))),
    ...(ctx.ecosystem ? { ecosystem: { file: posix(path.relative(dest, path.resolve(studyDir, ctx.ecosystem.file))), sha256: ctx.ecosystem.sha256 } } : {}),
  }));
  retestStudy.roles = (study.roles ?? []).map(role => ({
    ...role,
    ...(role.concept ? { concept: { file: posix(path.relative(dest, path.resolve(studyDir, role.concept.file))), sha256: role.concept.sha256 } } : {}),
    ...(role.behavior ? { behavior: { file: posix(path.relative(dest, path.resolve(studyDir, role.behavior.file))), sha256: role.behavior.sha256 } } : {}),
  }));
  const baseRole = retestStudy.roles.find(r => r.id === selection.selected) ?? retestStudy.roles[0];
  const measuredRoleId = `${selection.selected}-prelim-measured`;
  retestStudy.roles.push({
    ...baseRole,
    id: measuredRoleId,
    basis: `Preliminary measured bounds from ${judgement.issue}.`,
    concept: { file: posix(path.relative(dest, measuredFile)), sha256: hash(measuredBytes) },
  });

  const retestStudyFile = path.join(dest, 'retest-study.json');
  writeFileSync(retestStudyFile, JSON.stringify(retestStudy, null, 2) + '\n', 'utf8');
  const run = await runTournament(retestStudyFile, { projectRoot: root, gameRuntime, outDir: dest, log });
  if (run.status !== 'ok') throw Error('Retest tournament did not complete: ' + run.reason);
  const outResults = path.join(dest, 'retest-results.json');
  writeFileSync(outResults, JSON.stringify(run.results, null, 2) + '\n', 'utf8');

  const measuredRank = run.results.ranking.find(r => r.id === measuredRoleId);
  const leaderRow = run.results.ranking[0];
  const stillLeads = run.results.leader === measuredRoleId || run.results.leader === selection.selected;
  const delta = measuredRank && leaderRow ? Number((measuredRank.meanMargin - leaderRow.meanMargin).toFixed(3)) : null;
  return {
    measuredConceptFile: measuredFile,
    retestStudyFile,
    retestResultsFile: outResults,
    measuredRoleId,
    leader: run.results.leader,
    stillLeads,
    deltaFromLeader: delta,
    ranking: run.results.ranking,
  };
}

export async function main(args, { cwd = process.cwd(), log = console.log, error = console.error } = {}) {
  let selectionFile, judgementFile, outDir, gameRuntime;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i], next = () => { const v = args[++i]; if (v === undefined || v.startsWith('--')) throw Error(USAGE); return v; };
    try {
      if (arg === '--judgement') judgementFile = next();
      else if (arg === '--out') outDir = next();
      else if (arg === '--game-runtime') gameRuntime = next();
      else if (!arg.startsWith('--') && selectionFile === undefined) selectionFile = arg;
      else throw Error(USAGE);
    } catch (e) { error(e.message); return 2; }
  }
  if (!selectionFile || !judgementFile) { error(USAGE); return 2; }
  try {
    const res = await retestConcept({ projectRoot: cwd, selectionFile, judgementFile, outDir, gameRuntime, log });
    log(`Measured concept: ${res.measuredConceptFile}`);
    log(`Retest results:   ${res.retestResultsFile}`);
    log(res.stillLeads
      ? `Verdict: ${res.measuredRoleId} STILL LEADS (leader: ${res.leader}).`
      : `Verdict: LEADER FLIPPED to ${res.leader} (${res.measuredRoleId} trails by ${Math.abs(res.deltaFromLeader ?? 0)} pts).`);
    return 0;
  } catch (e) {
    error(e.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
