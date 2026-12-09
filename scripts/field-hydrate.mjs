#!/usr/bin/env node
// Thin CLI wrapper around `python -m frc_design_kernel field-assets <hydrate|viewer-cache>`.
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {extractGameRuntimeArg, resolveKernelCliPython, withPythonImportHint} from './game-runtime.mjs';

export const USAGE =
  'Usage: node scripts/field-hydrate.mjs [hydrate] (--season ID | --map CAD.json) --out DIR ' +
  '[--game-runtime DIR] [--cache-dir DIR] [--cad-file FILE] [--format glb|obj|both] ' +
  '[--linear-mm N] [--angular-rad N] [--item GLOB]... [--extract-geometry FILE] [--combined-only] [--json]\n' +
  '       node scripts/field-hydrate.mjs viewer-cache (--season ID | --map CAD.json) ' +
  '[--game-runtime DIR] [--cache-dir DIR] [--cad-file FILE] ' +
  '[--linear-mm N] [--angular-rad N] [--min-solid-mm N] [--force] [--json]';

export function runFieldHydrate(args = process.argv.slice(2), {python, env = process.env} = {}) {
  if (!args.length || args.includes('--help') || args.includes('-h')) {
    return {status: 0, stdout: USAGE + '\n', stderr: ''};
  }
  const {gameRuntime, forwardedArgs} = extractGameRuntimeArg(args);
  const subcommand = (forwardedArgs[0] === 'viewer-cache' || forwardedArgs[0] === 'hydrate')
    ? forwardedArgs[0]
    : 'hydrate';
  const restArgs = (forwardedArgs[0] === 'viewer-cache' || forwardedArgs[0] === 'hydrate')
    ? forwardedArgs.slice(1)
    : forwardedArgs;
  const py = resolveKernelCliPython({python, gameRuntime, env});
  const res = spawnSync(py, ['-B', '-m', 'frc_design_kernel', 'field-assets', subcommand, ...restArgs], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    env,
  });
  return withPythonImportHint(res, py);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const res = runFieldHydrate(process.argv.slice(2));
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exitCode = res.error ? 2 : (res.status ?? 0);
}
