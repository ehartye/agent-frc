// Folder-driven Empirical Meta Matrix and Kickoff Student-Pod Alliance Tournament CLI wrapper.
import { spawnSync } from 'node:child_process';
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

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const res = runMetaDiscover(process.argv.slice(2));
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exitCode = res.status ?? 1;
}
