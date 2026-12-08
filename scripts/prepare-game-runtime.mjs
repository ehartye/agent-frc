import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {writeFileAtomic} from './atomic-write.mjs';
import {GameRuntimeError, gameRuntimeRoot, inspectGameGeneration, kernelRepository, pinnedKernelRevision,
  resolveGameRuntime, runtimeFormat, runtimePython, sha256File, supportedKernelFormats, validGameNode,
  validGamePython} from './game-runtime.mjs';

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

export function installSeasonPacks({
  root,
  seasons = [],
  packPaths = [],
  kernelRef,
  execRunner = exec,
  runtimeResolver = resolveGameRuntime,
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
}

// Installation is explicit. A changed revision gets a clean environment even when the wheel version is unchanged.
// Executables and files stay at their final paths. Only the pointer is replaced, after verification succeeds.
export function prepareGameRuntime({root, python = 'python', kernelRef, seasons = [], packPaths = [], execRunner = exec,
  runtimeResolver = resolveGameRuntime, generationInspector = inspectGameGeneration} = {}) {
  if (!validGameNode()) throw Error(`Use Node 22+ to prepare the game runtime; found ${process.versions.node}.`);
  if (typeof python !== 'string' || !python.trim() || python.startsWith('-')) throw Error('Choose an executable for Python 3.14 or later.');
  const bootstrap = JSON.parse(execRunner(python, ['-I', '-B', '-c',
    'import json, os, sys; print(json.dumps(dict(version=sys.version.split()[0], executable=os.path.normcase(os.path.realpath(sys._base_executable)))))']));
  if (!validGamePython(bootstrap.version)) throw Error(`Use Python 3.14 or later to prepare the game runtime; found ${bootstrap.version}.`);
  const runtimeRoot = gameRuntimeRoot(root);
  const revision = resolveKernelRevision(kernelRef, execRunner);
  try {
    const current = runtimeResolver({root: runtimeRoot, expectedRevision: revision});
    if (current.interpreter.baseExecutable === bootstrap.executable) return;
  } catch (error) {
    if (!(error instanceof GameRuntimeError)) throw error;
  }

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
    const artifacts = {[wheel]: sha256File(path.join(generation, wheel))};
    const receipt = {format: runtimeFormat, revision, wheel, mujoco, artifacts};
    writeFileSync(path.join(generation, 'runtime.json'), JSON.stringify(receipt, null, 2) + '\n');
    generationInspector(generation);
    rmSync(source, {recursive: true});
    writeFileAtomic(path.join(runtimeRoot, 'current.json'), JSON.stringify({generation: path.basename(generation)}) + '\n');
    if (seasons.length || packPaths.length) {
      installSeasonPacks({root: runtimeRoot, seasons, packPaths, kernelRef: revision, execRunner, runtimeResolver});
    }
  } catch (error) {
    rmSync(generation, {recursive: true, force: true});
    throw error;
  }
}
