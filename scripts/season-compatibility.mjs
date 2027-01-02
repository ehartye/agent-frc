#!/usr/bin/env node
// Season simulation-compatibility gate wrapper.
// Invokes `python -m frc_design_kernel.trials.season_compatibility` via the prepared game runtime
// (with one-shot missing season-pack auto-install), optionally saving JSON to --out.
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  extractGameRuntimeArg,
  resolveGameRuntime,
  resolveKernelCliPython,
  withPythonImportHint,
} from './game-runtime.mjs';
import {ensureSeasonInstalled, installSeasonPacks, runKernelPythonWithAutoSeason} from './prepare-game-runtime.mjs';

export const SEASON_COMPAT_MODULE = 'frc_design_kernel.trials.season_compatibility';
export const USAGE =
  'Usage: node scripts/season-compatibility.mjs --season <id|file> [--field-dir DIR] [--no-smoke] [--json] [--strict] [--out kickoff/season-compatibility.json] [--game-runtime DIR]';

export function parseCompatArgs(args = []) {
  const pythonArgs = [];
  let outPath = null;
  let wantJson = false;
  let strict = false;
  let season = null;
  let fieldDir = null;
  let noSmoke = false;
  let help = false;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--help' || a === '-h') {
      help = true;
    } else if (a === '--out') {
      const val = args[++i];
      if (!val) throw Error('Missing value for --out. ' + USAGE);
      outPath = val;
    } else if (a.startsWith('--out=')) {
      const val = a.slice('--out='.length);
      if (!val) throw Error('Missing value for --out. ' + USAGE);
      outPath = val;
    } else if (a === '--json') {
      wantJson = true;
      pythonArgs.push(a);
    } else if (a === '--strict') {
      strict = true;
      pythonArgs.push(a);
    } else if (a === '--no-smoke') {
      noSmoke = true;
      pythonArgs.push(a);
    } else if (a === '--season') {
      const val = args[++i];
      if (!val) throw Error('Missing value for --season. ' + USAGE);
      season = val;
    } else if (a.startsWith('--season=')) {
      const val = a.slice('--season='.length);
      if (!val) throw Error('Missing value for --season. ' + USAGE);
      season = val;
    } else if (a === '--field-dir') {
      const val = args[++i];
      if (!val) throw Error('Missing value for --field-dir. ' + USAGE);
      fieldDir = val;
      pythonArgs.push('--field-dir', val);
    } else if (a.startsWith('--field-dir=')) {
      const val = a.slice('--field-dir='.length);
      if (!val) throw Error('Missing value for --field-dir. ' + USAGE);
      fieldDir = val;
      pythonArgs.push('--field-dir', val);
    } else {
      throw Error(`Unknown argument "${a}". ${USAGE}`);
    }
  }

  if (outPath && !wantJson) {
    pythonArgs.push('--json');
  }
  const moduleArgs = season ? [season, ...pythonArgs] : pythonArgs;

  return {pythonArgs: moduleArgs, outPath, wantJson, strict, season, fieldDir, noSmoke, help};
}

export function hasHardIncompatibility(report) {
  if (!report || typeof report !== 'object') return false;
  if (report.compatible === false) return true;
  if (report.status === 'fail') return true;
  if (Array.isArray(report.blockingIssues) && report.blockingIssues.length > 0) return true;
  return false;
}

export function runSeasonCompatibility(args, {
  python,
  gameRuntime,
  env = process.env,
  cwd = process.cwd(),
  spawn,
  runtimeResolver = resolveGameRuntime,
  installer = installSeasonPacks,
} = {}) {
  const {gameRuntime: cliRuntime, forwardedArgs} = extractGameRuntimeArg(args);
  const parsed = parseCompatArgs(forwardedArgs);
  if (parsed.help) {
    return {status: 0, stdout: USAGE + '\n', stderr: '', report: null, outPath: null};
  }
  if (!parsed.season) {
    throw Error('season-compatibility requires --season <id|file>. ' + USAGE);
  }
  const chosenRuntime = gameRuntime ?? cliRuntime;
  let exe = resolveKernelCliPython({python, gameRuntime: chosenRuntime, env, runtimeResolver});
  const looksLikeSeasonId = !python && /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(parsed.season) && !parsed.season.endsWith('.json') && !parsed.season.includes('/');
  if (looksLikeSeasonId) {
    try {
      const {runtime} = ensureSeasonInstalled({
        root: chosenRuntime ?? env?.FRC_GAME_RUNTIME,
        season: parsed.season,
        runtimeResolver,
        installer,
      });
      if (runtime?.python) exe = runtime.python;
    } catch (err) {
      if (err?.code === 'missing-season') {
        return {status: 2, stdout: '', stderr: err.message + '\n', error: null, report: null, outPath: null};
      }
      // Defer non-season runtime setup issues to subprocess / import hint.
    }
  }
  const res = withPythonImportHint(
    runKernelPythonWithAutoSeason({
      exe,
      scriptPath: '-m',
      forwardedArgs: [SEASON_COMPAT_MODULE, ...parsed.pythonArgs],
      gameRuntime: chosenRuntime,
      env,
      cwd,
      ...(spawn ? {spawn} : {}),
      runtimeResolver,
      installer,
      allowAutoInstall: !python,
    }),
    exe,
  );

  let report = null;
  const rawOut = String(res.stdout ?? '').trim();
  if (rawOut && (parsed.wantJson || parsed.outPath)) {
    try {
      report = JSON.parse(rawOut);
    } catch {
      report = null;
    }
  }

  let savedOutPath = null;
  if (parsed.outPath && rawOut) {
    savedOutPath = path.resolve(cwd, parsed.outPath);
    mkdirSync(path.dirname(savedOutPath), {recursive: true});
    const textToWrite = report !== null ? JSON.stringify(report, null, 2) + '\n' : rawOut + '\n';
    writeFileSync(savedOutPath, textToWrite, 'utf8');
  }

  let status = res.status ?? 1;
  if (status === 0 && parsed.strict && hasHardIncompatibility(report)) {
    status = 1;
  }

  return {
    status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error ?? null,
    report,
    outPath: savedOutPath,
  };
}

export function main(argv = process.argv.slice(2)) {
  try {
    const res = runSeasonCompatibility(argv);
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    return res.status;
  } catch (err) {
    process.stderr.write(`season-compatibility: ${err.message}\n`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
