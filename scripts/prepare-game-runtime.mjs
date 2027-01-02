import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {writeFileAtomic} from './atomic-write.mjs';
import {GameRuntimeError, MANUAL_CONVERTER_PINS, gameRuntimeRoot, inspectGameGeneration, kernelRepository, pinnedKernelRevision,
  resolveGameRuntime, robotCodeRepository, runtimeFormat, runtimePython, sha256File, supportedKernelFormats, validGameNode,
  validGamePython} from './game-runtime.mjs';

export function readManualConverterPins(source) {
  if (!source) return {...MANUAL_CONVERTER_PINS};
  const preflight = path.join(source, 'skills', 'season-rules-breakdown', 'scripts', 'manualpdf', 'preflight.py');
  if (!existsSync(preflight)) return {...MANUAL_CONVERTER_PINS};
  try {
    const text = readFileSync(preflight, 'utf8');
    const block = /REQUIRED\s*=\s*\{([\s\S]*?)\}/.exec(text);
    if (!block) return {...MANUAL_CONVERTER_PINS};
    const parsed = {};
    for (const match of block[1].matchAll(/['"]([^'"]+)['"]\s*:\s*['"]([^'"]+)['"]/g)) {
      parsed[match[1]] = match[2];
    }
    return Object.keys(parsed).length ? parsed : {...MANUAL_CONVERTER_PINS};
  } catch {
    return {...MANUAL_CONVERTER_PINS};
  }
}

function exec(command, args, {cwd, shell = false} = {}) {
  const child = spawnSync(command, args, {cwd, shell, encoding: 'utf8', windowsHide: true,
    timeout: 5 * 60 * 1000, maxBuffer: 8 * 1024 * 1024});
  if (child.error || child.status !== 0) {
    const detail = String(child.error?.message || child.stderr || child.stdout || `exit ${child.status}`).trim();
    throw Error(`${command} failed while preparing the game runtime: ${detail.slice(-3000)}`);
  }
  return child.stdout.trim();
}

export function resolveKernelRevision(kernelRef, runExec = exec) {
  if (kernelRef === undefined) return pinnedKernelRevision;
  if (typeof kernelRef !== 'string' || !kernelRef.trim() || kernelRef.startsWith('-') ||
      kernelRef.includes('..') || !/^[\w./-]+$/.test(kernelRef)) {
    throw Error('Supply a commit SHA or branch ref such as main for --kernel-ref.');
  }
  if (/^[a-f0-9]{40}$/.test(kernelRef)) return kernelRef;
  const target = kernelRef === 'main' ? 'refs/heads/main' : kernelRef;
  const resolved = runExec('git', ['ls-remote', '--exit-code', kernelRepository, target]);
  const lines = resolved.split(/\r?\n/).filter(Boolean);
  const match = lines.length === 1 ? /^([a-f0-9]{40})\s+/.exec(lines[0]) : null;
  if (!match) throw Error(`Kernel ref ${kernelRef} did not resolve to one Git revision.`);
  return match[1];
}

export function probeSourceFormats(python, source, {revision, kernelRef, runExec = exec} = {}) {
  const raw = runExec(python, ['-I', '-B', '-S', '-c',
    'import json, sys; sys.path.insert(0, sys.argv[1]); from game_model import MODEL_VERSION; from game_model.answers import ANSWERS_VERSION; print(json.dumps(dict(model=MODEL_VERSION, answers=ANSWERS_VERSION)))',
    source]);
  let formats;
  try {
    formats = JSON.parse(raw);
  } catch {
    throw Error(`Could not read native format versions from kernel revision ${revision}.`);
  }
  const {model, answers} = formats ?? {};
  if (model !== supportedKernelFormats.model || answers !== supportedKernelFormats.answers) {
    if (kernelRef !== undefined && revision !== pinnedKernelRevision) {
      throw Error(`Kernel revision ${revision} (--kernel-ref ${kernelRef}) reports native game model ${model ?? 'unknown'} and answers ${answers ?? 'unknown'}; this plugin supports pinned kernel revision ${pinnedKernelRevision} (native game model ${supportedKernelFormats.model} and answers ${supportedKernelFormats.answers}). Omit --kernel-ref to prepare the supported revision, or update Agent FRC.`);
    }
    throw Error(`Pinned kernel revision ${revision} reports native game model ${model ?? 'unknown'} and answers ${answers ?? 'unknown'}, but this plugin expects ${supportedKernelFormats.model} and ${supportedKernelFormats.answers}. Update Agent FRC or inspect the plugin checkout.`);
  }
  return formats;
}

const SEASON_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const LOCK_STALE_MS = 10 * 60 * 1000;

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function withRuntimeLock(runtimeRoot, fn) {
  mkdirSync(runtimeRoot, {recursive: true});
  const lockPath = path.join(runtimeRoot, 'prepare.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lockPath, JSON.stringify({pid: process.pid, at: Date.now()}) + '\n', {flag: 'wx'});
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let stale = false;
      try {
        const info = JSON.parse(readFileSync(lockPath, 'utf8'));
        stale = !isPidAlive(info?.pid) || (Date.now() - Number(info?.at || 0)) > LOCK_STALE_MS;
      } catch {
        stale = true;
      }
      if (stale && attempt === 0) {
        rmSync(lockPath, {force: true});
        continue;
      }
      throw Error(`Another game runtime preparation is already in progress in ${runtimeRoot} (${lockPath}). Wait for it to finish or pass --game-runtime DIRECTORY / FRC_GAME_RUNTIME.`);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lockPath, {force: true});
  }
}

export function installedSeasonsOnDisk(runtimeRoot) {
  try {
    const {generation} = JSON.parse(readFileSync(path.join(runtimeRoot, 'current.json'), 'utf8'));
    if (!/^runtime-[\w-]+$/.test(generation)) return [];
    const genDir = path.join(runtimeRoot, generation);
    const found = new Set();
    try {
      const receipt = JSON.parse(readFileSync(path.join(genDir, 'runtime.json'), 'utf8'));
      for (const s of Object.keys(receipt?.seasonPacks ?? {})) {
        if (SEASON_ID.test(s)) found.add(s);
      }
    } catch { /* ignore */ }
    for (const rel of [path.join('python', 'share', 'game_model', 'seasons'), path.join('share', 'game_model', 'seasons')]) {
      const dir = path.join(genDir, rel);
      if (!existsSync(dir)) continue;
      for (const entry of readdirSync(dir, {withFileTypes: true})) {
        if (entry.isDirectory() && SEASON_ID.test(entry.name) && existsSync(path.join(dir, entry.name, 'snapshot.json'))) {
          found.add(entry.name);
        }
      }
    }
    return [...found].sort();
  } catch {
    return [];
  }
}

export function listRuntimeGenerations(runtimeRoot) {
  if (!existsSync(runtimeRoot)) return {current: null, generations: []};
  let current = null;
  try {
    const parsed = JSON.parse(readFileSync(path.join(runtimeRoot, 'current.json'), 'utf8'));
    if (typeof parsed?.generation === 'string' && /^runtime-[\w-]+$/.test(parsed.generation)) {
      current = parsed.generation;
    }
  } catch { /* ignore */ }
  const generations = readdirSync(runtimeRoot, {withFileTypes: true})
    .filter(e => e.isDirectory() && /^runtime-[\w-]+$/.test(e.name))
    .map(e => {
      const full = path.join(runtimeRoot, e.name);
      let mtimeMs = 0;
      try { mtimeMs = statSync(full).mtimeMs; } catch { /* ignore */ }
      return {name: e.name, path: full, mtimeMs, current: e.name === current};
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return {current, generations};
}

function isCompleteGeneration(genPath) {
  try {
    const receiptPath = path.join(genPath, 'runtime.json');
    if (!existsSync(receiptPath)) return false;
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    return typeof receipt?.wheel === 'string' && receipt.wheel.length > 0 && existsSync(path.join(genPath, receipt.wheel));
  } catch {
    return false;
  }
}

export function pruneGameRuntime({root, keep = 1, minAgeMs = 15 * 60 * 1000} = {}) {
  const runtimeRoot = gameRuntimeRoot(root);
  const {current, generations} = listRuntimeGenerations(runtimeRoot);
  const now = Date.now();
  const superseded = generations.filter(g => g.name !== current);
  const completeSuperseded = superseded.filter(g => isCompleteGeneration(g.path));
  const keepSet = new Set(completeSuperseded.slice(0, Math.max(0, keep)).map(g => g.name));
  const pruned = [];
  const skipped = [];
  const retained = [];
  for (const gen of superseded) {
    if (keepSet.has(gen.name)) {
      skipped.push(gen.name);
      retained.push({generation: gen.name, reason: 'retained-fallback: newest superseded generation kept for active readers'});
      continue;
    }
    if (minAgeMs > 0 && now - gen.mtimeMs < minAgeMs) {
      skipped.push(gen.name);
      retained.push({generation: gen.name, reason: 'recent-generation: younger than minimum retention age'});
      continue;
    }
    try {
      rmSync(gen.path, {recursive: true, force: true});
      pruned.push(gen.name);
    } catch (err) {
      skipped.push(gen.name);
      retained.push({generation: gen.name, reason: `delete-failed: ${err?.code || err?.message || 'in-use'}`});
    }
  }
  return {directory: runtimeRoot, current, pruned, skipped, retained};
}

export function installSeasonPacks({
  root,
  seasons = [],
  packPaths = [],
  kernelRef,
  execRunner = exec,
  runtimeResolver = resolveGameRuntime,
  _locked = false,
} = {}) {
  const wantedSeasons = [...new Set(seasons.map(s => String(s ?? '').trim()).filter(Boolean))];
  const wantedPaths = [...new Set(packPaths.map(p => String(p ?? '').trim()).filter(Boolean))];
  if (!wantedSeasons.length && !wantedPaths.length) return [];
  for (const s of wantedSeasons) {
    if (!SEASON_ID.test(s) || s.includes('..')) {
      throw Error(`Invalid season pack ID ${JSON.stringify(s)}; use letters, digits, dots, hyphens or underscores.`);
    }
  }
  const runtimeRoot = gameRuntimeRoot(root);
  const runBody = () => {
    const rt = runtimeResolver({root: runtimeRoot});
    const installed = [];
    for (const p of wantedPaths) {
      const raw = execRunner(rt.python, ['-I', '-B', '-m', 'frc_design_kernel', 'season-pack', 'install', path.resolve(p), '--json']);
      installed.push(JSON.parse(raw));
    }
    if (wantedSeasons.length) {
      const revision = kernelRef !== undefined ? resolveKernelRevision(kernelRef, execRunner) : rt.provenance.revision;
      const tmp = mkdtempSync(path.join(tmpdir(), 'agent-frc-season-fetch-'));
      const srcDir = path.join(tmp, 'source');
      const outDir = path.join(tmp, 'packs');
      try {
        execRunner('git', ['init', '--quiet', srcDir]);
        execRunner('git', ['sparse-checkout', 'init', '--no-cone'], {cwd: srcDir});
        execRunner(
          'git',
          ['sparse-checkout', 'set', '--no-cone', ...wantedSeasons.flatMap(s => [`/seasons/${s}/snapshot.json`, `/seasons/${s}/field/*.json`])],
          {cwd: srcDir},
        );
        execRunner('git', ['fetch', '--quiet', '--depth', '1', '--filter=blob:none', kernelRepository, revision], {cwd: srcDir});
        execRunner('git', ['checkout', '--quiet', '--detach', 'FETCH_HEAD'], {cwd: srcDir});
        const builtRaw = execRunner(rt.python, [
          '-I', '-B', '-m', 'frc_design_kernel', 'season-pack', 'build',
          '--seasons-dir', path.join(srcDir, 'seasons'),
          ...wantedSeasons.flatMap(s => ['--season', s]),
          '--out', outDir, '--json',
        ]);
        const built = JSON.parse(builtRaw);
        for (const pack of built.packs ?? []) {
          const resRaw = execRunner(rt.python, [
            '-I', '-B', '-m', 'frc_design_kernel', 'season-pack', 'install',
            path.join(outDir, pack.archive), '--sha256', pack.sha256, '--json',
          ]);
          installed.push({...JSON.parse(resRaw), sha256: pack.sha256, revision});
        }
      } finally {
        rmSync(tmp, {recursive: true, force: true});
      }
    }
    // Record installed season packs in the generation receipt if present.
    try {
      const current = JSON.parse(readFileSync(path.join(runtimeRoot, 'current.json'), 'utf8'));
      const receiptPath = path.join(runtimeRoot, current.generation, 'runtime.json');
      if (existsSync(receiptPath)) {
        const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
        const map = {...(receipt.seasonPacks ?? {})};
        for (const item of installed) {
          map[item.season] = {sha256: item.sha256 ?? null, revision: item.revision ?? rt.provenance.revision};
        }
        receipt.seasonPacks = map;
        writeFileAtomic(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
      }
    } catch {
      // Non-fatal when called with a mocked runtime in tests.
    }
    return installed;
  };
  return _locked ? runBody() : withRuntimeLock(runtimeRoot, runBody);
}

// Installation is explicit. A changed revision gets a clean environment even when the wheel version is unchanged.
// Executables and files stay at their final paths. Only the pointer is replaced, after verification succeeds.
export function prepareGameRuntime({root, python = 'python', kernelRef, seasons = [], packPaths = [], carrySeasons = true, force = false, execRunner = exec,
  runtimeResolver = resolveGameRuntime, generationInspector = inspectGameGeneration} = {}) {
  if (!validGameNode()) throw Error(`Use Node 22+ to prepare the game runtime; found ${process.versions.node}.`);
  if (typeof python !== 'string' || !python.trim() || python.startsWith('-')) throw Error('Choose an executable for Python 3.14 or later.');
  const bootstrap = JSON.parse(execRunner(python, ['-I', '-B', '-c',
    'import json, os, sys; print(json.dumps(dict(version=sys.version.split()[0], executable=os.path.normcase(os.path.realpath(sys._base_executable)))))']));
  if (!validGamePython(bootstrap.version)) throw Error(`Use Python 3.14 or later to prepare the game runtime; found ${bootstrap.version}.`);
  const runtimeRoot = gameRuntimeRoot(root);
  const revision = resolveKernelRevision(kernelRef, execRunner);
  return withRuntimeLock(runtimeRoot, () => {
    try {
      const current = runtimeResolver({root: runtimeRoot, expectedRevision: revision});
      if (!force && current.interpreter.baseExecutable === bootstrap.executable) {
        const currentFile = path.join(runtimeRoot, 'current.json');
        let hasUnifiedReceipt = true;
        if (existsSync(currentFile)) {
          try {
            const {generation} = JSON.parse(readFileSync(currentFile, 'utf8'));
            const receiptPath = /^runtime-[\w-]+$/.test(generation) ? path.join(runtimeRoot, generation, 'runtime.json') : null;
            if (receiptPath && existsSync(receiptPath)) {
              const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
              hasUnifiedReceipt = Boolean(
                receipt?.toolchains &&
                typeof receipt.toolchains === 'object' &&
                receipt.toolchains.robotCode &&
                receipt.toolchains.manualConverter === true,
              );
            }
          } catch {
            hasUnifiedReceipt = false;
          }
        }
        if (hasUnifiedReceipt) return;
      }
    } catch (error) {
      if (!(error instanceof GameRuntimeError)) throw error;
    }

    const priorSeasons = carrySeasons ? installedSeasonsOnDisk(runtimeRoot) : [];
    const targetSeasons = [...new Set([...priorSeasons, ...seasons])];

    mkdirSync(runtimeRoot, {recursive: true});
    const generation = mkdtempSync(path.join(runtimeRoot, 'runtime-'));
    const source = path.join(generation, 'source');
    const env = runtimePython(generation);
    try {
      execRunner('git', ['init', '--quiet', source]);
      execRunner('git', ['fetch', '--quiet', '--depth', '1', kernelRepository, revision], {cwd: source});
      execRunner('git', ['checkout', '--quiet', '--detach', revision], {cwd: source});
      probeSourceFormats(python, source, {revision, kernelRef, runExec: execRunner});
      execRunner(python, ['-I', '-B', '-m', 'venv', path.join(generation, 'python')]);
      const pip = args => execRunner(env, ['-I', '-B', '-m', 'pip', '--disable-pip-version-check', ...args]);
      pip(['wheel', '--no-deps', source, '--wheel-dir', generation]);
      const wheels = readdirSync(generation).filter(name => name.endsWith('.whl'));
      if (wheels.length !== 1) throw Error('Expected exactly one wheel from the fetched kernel source.');
      const [wheel] = wheels;
      let mujoco = true;
      try {
        pip(['install', `${path.join(generation, wheel)}[mujoco]`]);
      } catch {
        mujoco = false;
        pip(['install', path.join(generation, wheel)]);
      }
      let cadRender = true;
      try {
        pip(['install', 'vtk', 'matplotlib']);
      } catch {
        cadRender = false;
      }
      let robotCode = 'full';
      try {
        pip(['install', '--upgrade', `frc-dev-kernel[robot,nt] @ git+${robotCodeRepository}`]);
      } catch {
        try {
          pip(['install', '--upgrade', `frc-dev-kernel @ git+${robotCodeRepository}`]);
          robotCode = 'core';
        } catch {
          robotCode = false;
        }
      }
      const converterPins = readManualConverterPins(source);
      let manualConverter = true;
      try {
        pip(['install', ...Object.entries(converterPins).map(([pkg, ver]) => `${pkg}==${ver}`)]);
      } catch {
        manualConverter = false;
      }
      const toolchains = {mujoco, cadRender, robotCode, manualConverter};
      const artifacts = {[wheel]: sha256File(path.join(generation, wheel))};
      const receipt = {format: runtimeFormat, revision, wheel, mujoco, toolchains, artifacts};
      writeFileSync(path.join(generation, 'runtime.json'), JSON.stringify(receipt, null, 2) + '\n');
      generationInspector(generation);
      rmSync(source, {recursive: true});
      writeFileAtomic(path.join(runtimeRoot, 'current.json'), JSON.stringify({generation: path.basename(generation)}) + '\n');
      if (targetSeasons.length || packPaths.length) {
        installSeasonPacks({root: runtimeRoot, seasons: targetSeasons, packPaths, kernelRef: revision, execRunner, runtimeResolver, _locked: true});
      }
      pruneGameRuntime({root: runtimeRoot, keep: 1, minAgeMs: 15 * 60 * 1000});
    } catch (error) {
      rmSync(generation, {recursive: true, force: true});
      throw error;
    }
  });
}

// Ensure a requested season pack is installed in the prepared game runtime.
// Calls installSeasonPacks at most once when the runtime is healthy and the season is absent.
export function ensureSeasonInstalled({
  root,
  season,
  kernelRef,
  execRunner = exec,
  runtimeResolver = resolveGameRuntime,
  installer = installSeasonPacks,
} = {}) {
  const wanted = typeof season === 'string' ? season.trim() : '';
  const runtimeRoot = gameRuntimeRoot(root);
  const rt = runtimeResolver({root: runtimeRoot});
  if (!wanted) return {runtime: rt, installed: false};
  if (!SEASON_ID.test(wanted) || wanted.includes('..')) {
    throw Error(`Invalid season pack ID ${JSON.stringify(wanted)}; use letters, digits, dots, hyphens or underscores.`);
  }
  if (Array.isArray(rt?.seasons) && rt.seasons.includes(wanted)) {
    return {runtime: rt, installed: false};
  }
  installer({
    root: runtimeRoot,
    seasons: [wanted],
    ...(kernelRef !== undefined ? {kernelRef} : {}),
    execRunner,
    runtimeResolver,
  });
  const refreshed = runtimeResolver({root: runtimeRoot});
  if (!Array.isArray(refreshed?.seasons) || !refreshed.seasons.includes(wanted)) {
    throw new GameRuntimeError(
      'missing-season',
      `Season pack ${JSON.stringify(wanted)} could not be installed into ${runtimeRoot}. Available: ${(refreshed?.seasons ?? []).join(', ') || 'none'}.`,
    );
  }
  return {runtime: refreshed, installed: true};
}

export function inferSeasonFromArgs(args = [], {cwd = process.cwd()} = {}) {
  const readSeasonField = filePath => {
    try {
      const abs = path.resolve(cwd, filePath);
      if (!existsSync(abs)) return null;
      const doc = JSON.parse(readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''));
      const candidate = doc?.season ?? doc?.game?.season ?? doc?.rules?.season ?? null;
      if (candidate !== null && candidate !== undefined) {
        const str = String(candidate).trim();
        if (SEASON_ID.test(str) && !str.includes('..')) return str;
      }
    } catch {
      // Ignore unreadable or non-JSON arguments.
    }
    return null;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--season' && i + 1 < args.length) {
      const val = String(args[i + 1] ?? '').trim();
      if (SEASON_ID.test(val) && !val.includes('..')) return val;
    } else if (arg.startsWith('--season=')) {
      const val = arg.slice('--season='.length).trim();
      if (SEASON_ID.test(val) && !val.includes('..')) return val;
    } else if ((arg === '--from-kickoff' || arg === '--game-selection') && i + 1 < args.length) {
      const found = readSeasonField(args[i + 1]);
      if (found) return found;
    }
  }
  for (const arg of args) {
    if (typeof arg === 'string' && !arg.startsWith('-') && arg.endsWith('.json')) {
      const found = readSeasonField(arg);
      if (found) return found;
    }
  }
  return null;
}

export function extractMissingSeasonFromStderr(stderr) {
  const text = String(stderr ?? '');
  const m = /no season ['"]?([A-Za-z0-9][A-Za-z0-9._-]{0,31})['"]? is installed/i.exec(text)
    || /season ['"]?([A-Za-z0-9][A-Za-z0-9._-]{0,31})['"]? is (?:unavailable|not installed)/i.exec(text);
  return m && !m[1].includes('..') ? m[1] : null;
}

export function runKernelPythonWithAutoSeason({
  exe,
  scriptPath,
  forwardedArgs = [],
  gameRuntime,
  env = process.env,
  cwd = process.cwd(),
  spawn = spawnSync,
  runtimeResolver = resolveGameRuntime,
  installer = installSeasonPacks,
  allowAutoInstall = true,
} = {}) {
  const runtimeRoot = gameRuntime ?? env?.FRC_GAME_RUNTIME;
  let effectiveExe = exe;
  let attemptedSeason = null;
  if (allowAutoInstall) {
    const inferred = inferSeasonFromArgs(forwardedArgs, {cwd});
    if (inferred) {
      try {
        const {runtime} = ensureSeasonInstalled({
          root: runtimeRoot,
          season: inferred,
          runtimeResolver,
          installer,
        });
        attemptedSeason = inferred;
        if (runtime?.python) effectiveExe = runtime.python;
      } catch (err) {
        if (!(err instanceof GameRuntimeError && err.code === 'missing-runtime')) {
          // Leave final failure handling to the subprocess unless install explicitly failed with a season error.
          if (err instanceof GameRuntimeError && err.code === 'missing-season') {
            return {status: 2, stdout: '', stderr: err.message + '\n', error: null};
          }
        }
      }
    }
  }
  let res = spawn(effectiveExe, ['-B', scriptPath, ...forwardedArgs], {cwd, encoding: 'utf8', env, windowsHide: true});
  if (allowAutoInstall && res && res.status !== 0 && !res.error) {
    const missing = extractMissingSeasonFromStderr(res.stderr);
    if (missing && missing !== attemptedSeason) {
      try {
        const {runtime} = ensureSeasonInstalled({
          root: runtimeRoot,
          season: missing,
          runtimeResolver,
          installer,
        });
        if (runtime?.python) effectiveExe = runtime.python;
        res = spawn(effectiveExe, ['-B', scriptPath, ...forwardedArgs], {cwd, encoding: 'utf8', env, windowsHide: true});
      } catch {
        // Return original subprocess failure if auto-install cannot complete.
      }
    }
  }
  return res;
}
