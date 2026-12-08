// Day-1 Kickoff reference cast and starter alliance folder seeder CLI wrapper.
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { extractGameRuntimeArg, resolveKernelCliPython, withPythonImportHint } from './game-runtime.mjs';

const PY_SCRIPT = fileURLToPath(new URL('./seed_cast.py', import.meta.url));

export function runSeedCast(args, { python, gameRuntime, env = process.env } = {}) {
  const { gameRuntime: cliRuntime, forwardedArgs } = extractGameRuntimeArg(args);
  const exe = resolveKernelCliPython({ python, gameRuntime: gameRuntime ?? cliRuntime, env });
  const res = spawnSync(exe, ['-B', PY_SCRIPT, ...forwardedArgs], { encoding: 'utf8', env, windowsHide: true });
  return withPythonImportHint(res, exe);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const res = runSeedCast(process.argv.slice(2));
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exitCode = res.status ?? 1;
}
