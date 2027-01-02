import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const kernelRepository = 'https://github.com/ehartye/frc-design-kernel.git';
export const robotCodeRepository = 'https://github.com/ehartye/frc-dev-kernel';
export const MANUAL_CONVERTER_PINS = Object.freeze({
  'pdfplumber': '0.11.11',
  'pdfminer.six': '20260107',
  'pypdfium2': '5.15.2',
  'pillow': '13.0.0',
});
export const pinnedKernelRevision = 'af5245542933f2e571d5b4fa98b4434468447919';
export const supportedKernelFormats = Object.freeze({model: 34, answers: 3});
export const runtimeFormat = 'agent-frc/game-runtime@1';
// Assemble the CLI filename so test-selection does not add a reverse edge from game-runtime into check-environment/prepare-game-runtime.
const checkEnvCli = ['scripts/check-environment', 'mjs'].join('.');
export const recovery = `Run node ${checkEnvCli} --task game-model --prepare-game-runtime with Node 22+. Use --python PYTHON_EXECUTABLE for a Python 3.14 or later bootstrap and reuse --game-runtime DIRECTORY if supplied.`;

const probe = fileURLToPath(new URL('./python-health.py', import.meta.url));
const selectionCheck = fileURLToPath(new URL('./game-model-input.py', import.meta.url));
const robotScopeCheck = fileURLToPath(new URL('./robot-limit-scope.py', import.meta.url));
// These are the native formats this client understands, paired with pinnedKernelRevision.
const supported = supportedKernelFormats;

function projectConfiguredRuntime(cwd = process.cwd()) {
  try {
    const file = path.join(cwd, 'project-layout.json');
    if (!existsSync(file)) return undefined;
    const configured = JSON.parse(readFileSync(file, 'utf8'))?.gameRuntime;
    if (typeof configured === 'string' && configured.trim()) {
      return path.resolve(cwd, configured.trim());
    }
  } catch {
    // Ignore malformed or unreadable layout files when resolving the default runtime root.
  }
  return undefined;
}

export function gameRuntimeRoot(root) {
  const chosen = root ?? (process.env.FRC_GAME_RUNTIME || projectConfiguredRuntime() || path.join(homedir(), '.agent-frc', 'game-runtime'));
  if (typeof chosen !== 'string' || !chosen.trim()) throw Error('Choose a game runtime directory');
  return path.resolve(chosen);
}

export const validGameNode = (version = process.versions.node) => Number(version.split('.')[0]) >= 22;
export function validGamePython(version) {
  const match = /^(\d+)\.(\d+)(?:\.|$)/.exec(version ?? '');
  if (!match) return false;
  const major = Number(match[1]), minor = Number(match[2]);
  return major > 3 || (major === 3 && minor >= 14);
}
export const sha256File = file => createHash('sha256').update(readFileSync(file)).digest('hex');
export const runtimePython = generation => path.join(generation, 'python', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

export class GameRuntimeError extends Error {
  constructor(code, detail, {setup = false, result, recovery: customRecovery} = {}) {
    const nextStep = customRecovery ?? recovery;
    super(setup ? `${detail} ${nextStep}` : detail);
    this.name = 'GameRuntimeError';
    this.code = code;
    this.detail = detail;
    this.recovery = nextStep;
    if (result !== undefined) this.result = result;
  }
}

function setupError(code, detail, customRecovery) {
  return new GameRuntimeError(code, detail, {setup: true, recovery: customRecovery});
}

function currentGeneration(root) {
  try {
    const {generation} = JSON.parse(readFileSync(path.join(root, 'current.json'), 'utf8'));
    if (/^runtime-[\w-]+$/.test(generation)) return path.join(root, generation);
  } catch (error) {
    if (error.code === 'ENOENT') throw setupError('missing-runtime', `No prepared game runtime in ${root}.`);
  }
  throw setupError('mixed-runtime', `Invalid game runtime selection in ${root}.`);
}

function receiptFor(generation) {
  let receipt;
  try {
    receipt = JSON.parse(readFileSync(path.join(generation, 'runtime.json'), 'utf8'));
  } catch {
    throw setupError('mixed-runtime', `Cannot read the game runtime receipt in ${generation}.`);
  }
  const {revision, wheel, artifacts} = receipt ?? {};
  if (receipt?.format !== runtimeFormat || !/^[a-f0-9]{40}$/.test(revision) ||
      !/^frc_design_kernel-[\w.]+-py3-none-any\.whl$/.test(wheel) || !artifacts ||
      !Object.hasOwn(artifacts, wheel)) {
    throw setupError('mixed-runtime', 'The game runtime receipt has incomplete kernel provenance.');
  }
  for (const [name, sha] of Object.entries(artifacts)) {
    const known = name === wheel || /^node_modules\/(?:[\w@.-]+\/)*[\w.-]+$/.test(name) || /^[\w.-]+$/.test(name);
    if (!known || name.split('/').some(part => part === '..' || part === '.')) {
      throw setupError('mixed-runtime', `Invalid artifact path in the game runtime receipt: ${name}.`);
    }
    try {
      if (sha256File(path.join(generation, name)) === sha) continue;
    } catch (error) {
      if (error.code !== 'ENOENT') throw setupError('mixed-runtime', `Cannot read game runtime artifact ${name}: ${error.code}.`);
    }
    throw setupError('mixed-runtime', `Game runtime artifact ${name} differs from the prepared build.`);
  }
  return receipt;
}

function invoke(python, args, run) {
  return run(python, ['-I', '-B', ...args], {encoding: 'utf8', timeout: 20000,
    maxBuffer: 32 * 1024 * 1024, windowsHide: true, shell: false});
}

function failure(child) {
  return String(child.stderr || child.error?.message || `exit ${child.status}`).trim().slice(0, 2000);
}

function json(child, command) {
  try {
    return JSON.parse(child.stdout);
  } catch {
    throw setupError('incompatible-kernel', `The kernel returned invalid JSON for ${command}.`);
  }
}

export function resolveGameRuntime({root, python, expectedRevision, run = spawnSync} = {}) {
  if (!validGameNode()) throw setupError('wrong-node', `The game tools require Node 22+, found ${process.versions.node}.`);
  return inspectGameGeneration(currentGeneration(gameRuntimeRoot(root)), {python, expectedRevision, run});
}

export function extractGameRuntimeArg(args = []) {
  const forwardedArgs = [];
  let gameRuntime;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--game-runtime' && i + 1 < args.length) {
      gameRuntime = args[++i];
      continue;
    }
    forwardedArgs.push(args[i]);
  }
  return {gameRuntime, forwardedArgs};
}

export function resolveKernelCliPython({python, gameRuntime, env = process.env, runtimeResolver = resolveGameRuntime} = {}) {
  if (typeof python === 'string' && python.trim()) return python.trim();
  if (typeof env?.PYTHON === 'string' && env.PYTHON.trim()) return env.PYTHON.trim();
  try {
    const rt = runtimeResolver({root: gameRuntime ?? env?.FRC_GAME_RUNTIME});
    if (rt?.python) return rt.python;
  } catch {
    // Fall back to system Python when no prepared game runtime is available yet.
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

export function withPythonImportHint(result, python) {
  if (!result || (result.status === 0 && !result.error)) return result;
  const stderr = String(result.stderr ?? '');
  if (!/No module named ['"](?:game_model|frc_design_kernel|OCP|frc_dev|mujoco|numpy|vtk|pdfplumber|pdfminer|pypdfium2|PIL)['"]/.test(stderr)) return result;
  const hint = `\nPython interpreter "${python}" could not import the required kernel/CAD module. Prepare the game runtime with:\n  ${recovery}\nor set PYTHON to an interpreter with the required packages installed.\n`;
  return {...result, stderr: stderr + hint};
}

export function inspectGameGeneration(generation, {python: expectedPython, expectedRevision, run = spawnSync} = {}) {
  const python = runtimePython(generation);
  const receipt = receiptFor(generation);
  if (expectedRevision !== undefined && receipt.revision !== expectedRevision) {
    throw new GameRuntimeError('wrong-revision',
      `This replay requires kernel revision ${expectedRevision}, but the prepared build is ${receipt.revision}. ` +
      'If the prepared build is current, retain the saved run as evidence and create a new rehearsal or study for the current revision. ' +
      'Record the team’s acceptance of that rules basis. If the build needs updating, use the prescribed setup. ' + recovery);
  }
  if (expectedPython !== undefined) {
    // Compare the venv entry point, since POSIX venv binaries can share the same symlink target.
    const chosen = path.resolve(expectedPython);
    if (chosen !== python) throw setupError('mixed-runtime', `The prepared game runtime uses ${python}.`);
  }
  const wheel = path.join(generation, receipt.wheel);
  const wheelSha256 = receipt.artifacts[receipt.wheel];
  const child = invoke(python, [probe, '--game-runtime', wheel, wheelSha256], run);
  if (child.status !== 0 || child.error) {
    throw setupError('mixed-runtime', `Cannot inspect the game runtime Python installation: ${failure(child)}.`);
  }
  const {interpreter, kernel} = json(child, 'the game runtime probe');
  if (!validGamePython(interpreter?.version)) {
    throw setupError('wrong-python', `The game tools require Python 3.14 or later, found ${interpreter?.version ?? 'an unknown version'}.`);
  }
  if (!interpreter.virtualEnvironment || kernel?.error) {
    throw setupError('mixed-runtime', kernel?.error || 'The game runtime Python is outside the prepared environment.');
  }
  if (kernel?.modelVersion !== supported.model || kernel.answersVersion !== supported.answers) {
    const detail = `This plugin supports kernel revision ${pinnedKernelRevision} (native game model ${supported.model} and answers ${supported.answers}); the prepared build (${receipt.revision}) reports ${kernel?.modelVersion ?? 'unknown'} and ${kernel?.answersVersion ?? 'unknown'}.`;
    const isNewer = (typeof kernel?.modelVersion === 'number' && kernel.modelVersion > supported.model) ||
      (kernel?.modelVersion === supported.model && typeof kernel?.answersVersion === 'number' && kernel.answersVersion > supported.answers);
    const customRecovery = receipt.revision === pinnedKernelRevision
      ? 'The prepared build is already at this plugin’s pinned kernel revision; update Agent FRC or inspect the plugin checkout instead of rerunning the prepare command.'
      : isNewer
        ? `Update Agent FRC to a release that supports native game model ${kernel.modelVersion} and answers ${kernel.answersVersion}, or run ${recovery.replace(/^Run /, '')} without --kernel-ref to switch back to pinned revision ${pinnedKernelRevision}.`
        : undefined;
    throw setupError('incompatible-kernel', detail, customRecovery);
  }
  const seasonsResult = invoke(python, ['-m', 'game_model', 'seasons'], run);
  const seasons = String(seasonsResult.stdout ?? '').trim().split(/\r?\n/).filter(Boolean);
  if (seasonsResult.status !== 0 || seasonsResult.error) {
    throw setupError('incompatible-kernel', `Could not list kernel season packs: ${failure(seasonsResult)}.`);
  }
  const provenance = Object.freeze({repository: kernelRepository, revision: receipt.revision, wheelSha256,
    distributionVersion: kernel.distributionVersion, modelVersion: kernel.modelVersion, answersVersion: kernel.answersVersion});
  return new GameRuntime({generation, wheel, python, interpreter, provenance, seasons, run});
}

function nativeSnapshot(file) {
  if (typeof file !== 'string' || path.extname(file) !== '.json') {
    throw new GameRuntimeError('invalid-selection', 'Supply a native kernel snapshot ending in .json.');
  }
  return path.resolve(file);
}

class GameRuntime {
  #generation;
  #wheel;
  #run;

  constructor({generation, wheel, python, interpreter, provenance, seasons, run}) {
    this.#generation = generation;
    this.#wheel = wheel;
    this.#run = run;
    this.python = python;
    this.interpreter = Object.freeze(interpreter);
    this.provenance = provenance;
    this.seasons = Object.freeze(seasons);
    Object.freeze(this);
  }

  #requireSeason(season) {
    if (!this.seasons.includes(season)) {
      throw new GameRuntimeError(
        'missing-season',
        `Choose an installed kernel season; ${JSON.stringify(season) ?? 'no season'} is unavailable. ` +
        `Available: ${this.seasons.join(', ') || 'none'}. ` +
        `Install a season pack on demand with: node ${checkEnvCli} --task game-model --install-season <ID>`,
      );
    }
  }

  #query(command, season, args = [], snapshot) {
    if (snapshot === undefined) this.#requireSeason(season);
    const game = snapshot === undefined ? ['--season', season] : [nativeSnapshot(snapshot)];
    const name=snapshot===undefined?`season ${season}`:'the native snapshot';
    const child = invoke(this.python, ['-m', 'game_model', command, ...game, ...args, '--json'], this.#run);
    if (command === 'geometry' && child.status === 2 && !child.stdout?.trim()) {
      throw new GameRuntimeError('missing-geometry', `Kernel season ${season}: ${failure(child)}. Field geometry is required for this workflow.`);
    }
    if (command === 'geometry' && child.status === 3) {
      throw new GameRuntimeError('invalid-geometry', `Kernel season ${season} failed its field geometry checks: ${failure(child)}.`, {result: json(child, command)});
    }
    if (child.status !== 0 || child.error) {
      throw new GameRuntimeError('kernel-query-failed', `Kernel ${command} for ${name}: ${failure(child)}.`);
    }
    const document = json(child, command);
    if (document?.format !== `game_model ${command}` || document.model_version !== supported.model ||
        (command === 'answers' && (document.answers_version !== supported.answers || document.identity?.season !== (snapshot === undefined ? season : null))) ||
        (command === 'geometry' && (!document.passed || !document.geometry))) {
      throw setupError('incompatible-kernel', `The kernel returned an incompatible ${command} document for ${name}.`);
    }
    return document;
  }

  answers(season) { return this.#query('answers', season); }

  geometry(season) { return this.#query('geometry', season); }

  gameAnswers({season, snapshot}) { return this.#query('answers', season, [], snapshot); }

  // Native Claim inputs remain project-owned. The result is the kernel's native report, including open findings.
  robot({season, snapshot, events = [], level}, claimsFile) {
    const selection = this.select({season, snapshot, events, level});
    const eventArgs = selection.events.length ? ['--event', ...selection.events] : [];
    return this.#query('robot', season, [path.resolve(claimsFile), ...eventArgs], snapshot);
  }

  robotScope({season, snapshot, events = [], designIntent, conceptFile}, claimsFile, evidenceFile) {
    const game = snapshot === undefined ? {season} : {snapshot:nativeSnapshot(snapshot)};
    const payload = {
      ...game,
      events,
      ...(designIntent ? {designIntent} : {}),
      ...(conceptFile ? {conceptFile: path.resolve(conceptFile)} : {}),
    };
    const child = invoke(this.python, [robotScopeCheck, JSON.stringify(payload), claimsFile, evidenceFile], this.#run);
    if (child.status !== 0 || child.error) throw new GameRuntimeError('kernel-query-failed', failure(child));
    return json(child, 'robot rule scope');
  }

  // Accept the kernel wrapper's selector and match context alongside the caller's existing project inputs.
  select({season, snapshot, events = [], level = 'QUALIFICATION'} = {}) {
    if (snapshot === undefined) this.#requireSeason(season);
    else if (season !== undefined) throw new GameRuntimeError('invalid-selection', 'Choose one installed season or one native snapshot.');
    const game = snapshot === undefined ? {season} : {snapshot:nativeSnapshot(snapshot)};
    const selection = {...game, events, level};
    const child = invoke(this.python, [selectionCheck, JSON.stringify(selection)], this.#run);
    if (child.status !== 0 || child.error) throw new GameRuntimeError('invalid-selection', failure(child));
    return selection;
  }
}
