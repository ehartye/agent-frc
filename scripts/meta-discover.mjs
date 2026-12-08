// Folder-driven Empirical Meta Matrix and Kickoff Student-Pod Alliance Tournament CLI wrapper.
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { extractGameRuntimeArg, resolveKernelCliPython, withPythonImportHint } from './game-runtime.mjs';

const PY_SCRIPT = fileURLToPath(new URL('./meta_discover.py', import.meta.url));

export function runMetaDiscover(args, { python, gameRuntime, env = process.env } = {}) {
  const { gameRuntime: cliRuntime, forwardedArgs } = extractGameRuntimeArg(args);
  const exe = resolveKernelCliPython({ python, gameRuntime: gameRuntime ?? cliRuntime, env });
  const res = spawnSync(exe, ['-B', PY_SCRIPT, ...forwardedArgs], { encoding: 'utf8', env, windowsHide: true });
  return withPythonImportHint(res, exe);
}

export function runMetaDiscoverCli(args, { python, gameRuntime, env = process.env } = {}) {
  const { gameRuntime: cliRuntime, forwardedArgs } = extractGameRuntimeArg(args);
  const exe = resolveKernelCliPython({ python, gameRuntime: gameRuntime ?? cliRuntime, env });
  return new Promise(resolve => {
    const child = spawn(exe, ['-B', PY_SCRIPT, ...forwardedArgs], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', chunk => {
      const text = chunk.toString('utf8');
      stderr += text;
      process.stderr.write(text);
    });
    child.on('error', error => {
      const hinted = withPythonImportHint({ status: 1, stdout, stderr, error }, exe);
      if (hinted.stderr && hinted.stderr !== stderr) process.stderr.write(hinted.stderr.slice(stderr.length));
      resolve(hinted);
    });
    child.on('close', code => {
      const hinted = withPythonImportHint({ status: code ?? 1, stdout, stderr }, exe);
      if (hinted.stderr && hinted.stderr !== stderr) process.stderr.write(hinted.stderr.slice(stderr.length));
      resolve(hinted);
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const res = await runMetaDiscoverCli(process.argv.slice(2));
  if (res.stdout) process.stdout.write(res.stdout);
  process.exitCode = res.status ?? 1;
}
