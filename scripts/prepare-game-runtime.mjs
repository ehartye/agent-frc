import {spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {writeFileAtomic} from './atomic-write.mjs';
import {GameRuntimeError, gameRuntimeRoot, inspectGameGeneration, kernelRepository, resolveGameRuntime, runtimeFormat, runtimePython,
  sha256File, validGameNode, validGamePython} from './game-runtime.mjs';

function exec(command, args, {cwd, shell = false} = {}) {
  const child = spawnSync(command, args, {cwd, shell, encoding: 'utf8', windowsHide: true,
    timeout: 5 * 60 * 1000, maxBuffer: 8 * 1024 * 1024});
  if (child.error || child.status !== 0) {
    const detail = String(child.error?.message || child.stderr || child.stdout || `exit ${child.status}`).trim();
    throw Error(`${command} failed while preparing the game runtime: ${detail.slice(-3000)}`);
  }
  return child.stdout.trim();
}

function dependencyFiles(directory, prefix) {
  return readdirSync(path.join(directory, prefix), {withFileTypes: true}).flatMap(entry => {
    const file = `${prefix}/${entry.name}`;
    return entry.isDirectory() ? dependencyFiles(directory, file) : [file];
  });
}

// Installation is explicit. A changed revision gets a clean environment even when the wheel version is unchanged.
// Executables and files stay at their final paths. Only the pointer is replaced, after verification succeeds.
export function prepareGameRuntime({root, python = 'python'} = {}) {
  if (!validGameNode()) throw Error(`Use Node 22+ to prepare the game runtime; found ${process.versions.node}.`);
  if (typeof python !== 'string' || !python.trim() || python.startsWith('-')) throw Error('Choose an executable for Python 3.14 or later.');
  const bootstrap = JSON.parse(exec(python, ['-I', '-B', '-c',
    'import json, os, sys; print(json.dumps(dict(version=sys.version.split()[0], executable=os.path.normcase(os.path.realpath(sys._base_executable)))))']));
  if (!validGamePython(bootstrap.version)) throw Error(`Use Python 3.14 or later to prepare the game runtime; found ${bootstrap.version}.`);
  const runtimeRoot = gameRuntimeRoot(root);
  const main = exec('git', ['ls-remote', '--exit-code', kernelRepository, 'refs/heads/main']);
  const revision = /^([a-f0-9]{40})\s+refs\/heads\/main$/.exec(main)?.[1];
  if (!revision) throw Error('Kernel main did not resolve to one Git revision.');
  try {
    const current = resolveGameRuntime({root: runtimeRoot, expectedRevision: revision});
    if (current.interpreter.baseExecutable === bootstrap.executable) return;
  } catch (error) {
    if (!(error instanceof GameRuntimeError)) throw error;
  }

  mkdirSync(runtimeRoot, {recursive: true});
  const generation = mkdtempSync(path.join(runtimeRoot, 'runtime-'));
  const source = path.join(generation, 'source');
  const env = runtimePython(generation);
  try {
    exec('git', ['init', '--quiet', source]);
    exec('git', ['fetch', '--quiet', '--depth', '1', kernelRepository, revision], {cwd: source});
    exec('git', ['checkout', '--quiet', '--detach', revision], {cwd: source});
    exec(python, ['-I', '-B', '-m', 'venv', path.join(generation, 'python')]);
    const pip = args => exec(env, ['-I', '-B', '-m', 'pip', '--disable-pip-version-check', ...args]);
    pip(['wheel', '--no-deps', source, '--wheel-dir', generation]);
    const wheels = readdirSync(generation).filter(name => name.endsWith('.whl'));
    if (wheels.length !== 1) throw Error('Expected exactly one wheel from the resolved kernel main.');
    const [wheel] = wheels;
    pip(['install', path.join(generation, wheel)]);
    for (const file of ['referee.mjs', 'package.json', 'package-lock.json']) {
      copyFileSync(path.join(source, 'js', 'referee', file), path.join(generation, file));
    }
    // On Windows npm's fixed .cmd entry point needs a command shell. No dynamic arguments are passed to it.
    const windows = process.platform === 'win32';
    if (windows) {
      exec('npm.cmd ci --omit=dev --ignore-scripts --no-audit --no-fund', [], {cwd: generation, shell: true});
    } else {
      exec('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {cwd: generation});
    }
    const assets = [wheel, 'referee.mjs', ...dependencyFiles(generation, 'node_modules')];
    const artifacts = Object.fromEntries(assets.map(file => [file, sha256File(path.join(generation, file))]));
    const receipt = {format: runtimeFormat, revision, wheel, artifacts};
    writeFileSync(path.join(generation, 'runtime.json'), JSON.stringify(receipt, null, 2) + '\n');
    inspectGameGeneration(generation);
    rmSync(source, {recursive: true});
    writeFileAtomic(path.join(runtimeRoot, 'current.json'), JSON.stringify({generation: path.basename(generation)}) + '\n');
  } catch (error) {
    rmSync(generation, {recursive: true, force: true});
    throw error;
  }
}
