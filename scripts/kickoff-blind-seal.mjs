#!/usr/bin/env node
// Kickoff Blind-Seal (agent-frc/kickoff-blind-seal@1).
// Seals SHA-256 hashes of the kickoff selection, handoffs, concepts, study, ranking, and coverage
// report alongside the strict historical cutoff (compendiumCutoffBefore < season).
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {pinnedKernelRevision} from './game-runtime.mjs';

export const BLIND_SEAL_SCHEMA = 'agent-frc/kickoff-blind-seal@1';

const sha256File = abs => createHash('sha256').update(readFileSync(abs)).digest('hex');
const posix = p => p.split(path.sep).join('/');

function readPluginVersion() {
  try {
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url));
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

function validateYears(season, before) {
  if (!Number.isInteger(season) || season < 1992 || season > 9999) {
    throw Error(`--season must be a valid 4-digit year (got ${season}).`);
  }
  if (!Number.isInteger(before) || before < 1992 || before > 9999) {
    throw Error(`--before must be a valid 4-digit year (got ${before}).`);
  }
  if (before >= season) {
    throw Error(`Blind-seal refused: compendiumCutoffBefore (${before}) must be strictly less than season (${season}).`);
  }
}

function collectSealTargets(kickoffAbs) {
  const files = {};
  const addFile = (relPath, required = false) => {
    const abs = path.join(kickoffAbs, relPath);
    if (!existsSync(abs)) {
      if (required) throw Error(`Required kickoff file missing for blind-seal: ${relPath}`);
      return;
    }
    files[posix(relPath)] = sha256File(abs);
  };

  addFile('concept-selection.json', true);
  addFile('study.json', false);
  addFile('ranking.json', false);
  addFile('morphological-coverage.json', false);

  const conceptsDir = path.join(kickoffAbs, 'concepts');
  if (existsSync(conceptsDir)) {
    for (const name of readdirSync(conceptsDir).filter(f => f.endsWith('.json')).sort()) {
      addFile(path.join('concepts', name), false);
    }
  }
  const handoffsDir = path.join(kickoffAbs, 'handoffs');
  if (existsSync(handoffsDir)) {
    for (const name of readdirSync(handoffsDir).filter(f => f.endsWith('.concept-handoff.json')).sort()) {
      addFile(path.join('handoffs', name), false);
    }
  }
  return files;
}

export function sealKickoff({
  dir,
  season,
  before,
  out = null,
  kernelRevision = pinnedKernelRevision,
  pluginVersion = readPluginVersion(),
} = {}) {
  if (!dir) throw Error('sealKickoff requires dir.');
  validateYears(season, before);
  const kickoffAbs = path.resolve(dir);
  if (!existsSync(kickoffAbs)) throw Error(`Kickoff directory not found: ${kickoffAbs}`);

  const files = collectSealTargets(kickoffAbs);
  const seal = {
    schema: BLIND_SEAL_SCHEMA,
    season,
    compendiumCutoffBefore: before,
    kernelRevision,
    pluginVersion,
    sealedAtUtc: new Date().toISOString(),
    files,
  };
  const outPath = out ? path.resolve(out) : path.join(kickoffAbs, 'blind-seal.json');
  mkdirSync(path.dirname(outPath), {recursive: true});
  writeFileSync(outPath, JSON.stringify(seal, null, 2) + '\n', 'utf8');
  return {outPath, seal};
}

export function verifyKickoffSeal({dir, file = null} = {}) {
  if (!dir) throw Error('verifyKickoffSeal requires dir.');
  const kickoffAbs = path.resolve(dir);
  const sealPath = file ? path.resolve(file) : path.join(kickoffAbs, 'blind-seal.json');
  if (!existsSync(sealPath)) {
    return {ok: false, issues: [`Blind-seal file missing: ${sealPath}`], sealPath};
  }
  let seal;
  try {
    seal = JSON.parse(readFileSync(sealPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    return {ok: false, issues: [`Blind-seal file is invalid JSON: ${err.message}`], sealPath};
  }
  const issues = [];
  if (seal?.schema !== BLIND_SEAL_SCHEMA) {
    issues.push(`Invalid blind-seal schema "${seal?.schema ?? '(missing)'}": expected ${BLIND_SEAL_SCHEMA}.`);
  }
  if (!Number.isInteger(seal?.season) || !Number.isInteger(seal?.compendiumCutoffBefore)) {
    issues.push('Blind-seal must record integer season and compendiumCutoffBefore.');
  } else if (seal.compendiumCutoffBefore >= seal.season) {
    issues.push(`compendiumCutoffBefore (${seal.compendiumCutoffBefore}) must be strictly less than season (${seal.season}).`);
  }
  if (!seal?.files || typeof seal.files !== 'object' || Array.isArray(seal.files) || !Object.keys(seal.files).length) {
    issues.push('Blind-seal contains no hashed file records.');
  } else {
    for (const [rel, expectedSha] of Object.entries(seal.files)) {
      const abs = path.join(kickoffAbs, rel);
      if (!existsSync(abs)) {
        issues.push(`Missing sealed file: ${rel}`);
        continue;
      }
      const actualSha = sha256File(abs);
      if (actualSha !== expectedSha) {
        issues.push(`Hash mismatch for ${rel}: expected ${String(expectedSha).slice(0, 12)}, got ${actualSha.slice(0, 12)}.`);
      }
    }
  }
  return {
    ok: issues.length === 0,
    issues,
    sealPath,
    season: seal?.season ?? null,
    compendiumCutoffBefore: seal?.compendiumCutoffBefore ?? null,
    fileCount: seal?.files && typeof seal.files === 'object' ? Object.keys(seal.files).length : 0,
  };
}

const USAGE =
  `Usage:\n` +
  `  node "${fileURLToPath(import.meta.url)}" seal --dir KICKOFF_DIR --season YYYY --before YYYY [--out kickoff/blind-seal.json]\n` +
  `  node "${fileURLToPath(import.meta.url)}" verify --dir KICKOFF_DIR [--file kickoff/blind-seal.json]`;

export function main(args = process.argv.slice(2), {cwd = process.cwd(), log = console.log, error = console.error} = {}) {
  if (!args.length || args.includes('--help') || args.includes('-h')) {
    log(USAGE);
    return args.length ? 0 : 2;
  }
  const cmd = args[0];
  let dir = null;
  let season = null;
  let before = null;
  let out = null;
  let file = null;
  try {
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      const next = () => {
        const v = args[++i];
        if (v === undefined || v.startsWith('--')) throw Error(USAGE);
        return v;
      };
      if (arg === '--dir' && dir === null) dir = next();
      else if (arg === '--season' && season === null) season = Number(next());
      else if (arg === '--before' && before === null) before = Number(next());
      else if (arg === '--out' && out === null) out = next();
      else if (arg === '--file' && file === null) file = next();
      else throw Error(USAGE);
    }
    if (!dir) throw Error(USAGE);
    const kickoffAbs = path.resolve(cwd, dir);
    if (cmd === 'seal') {
      if (season === null || before === null) throw Error(USAGE);
      const {outPath, seal} = sealKickoff({
        dir: kickoffAbs,
        season,
        before,
        out: out ? path.resolve(cwd, out) : null,
      });
      log(`Blind-seal written (${Object.keys(seal.files).length} files, season ${seal.season}, before ${seal.compendiumCutoffBefore}): ${outPath}`);
      return 0;
    }
    if (cmd === 'verify') {
      const res = verifyKickoffSeal({
        dir: kickoffAbs,
        file: file ? path.resolve(cwd, file) : null,
      });
      if (!res.ok) {
        error(`Blind-seal verification FAILED:\n- ${res.issues.join('\n- ')}`);
        return 1;
      }
      log(`Blind-seal verified OK (${res.fileCount} files, season ${res.season}, before ${res.compendiumCutoffBefore}): ${res.sealPath}`);
      return 0;
    }
    throw Error(USAGE);
  } catch (err) {
    error('kickoff-blind-seal: ' + err.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
