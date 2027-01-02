// Zero-bot Kickoff whiteboard proposal validator CLI wrapper.
// Delegates native rules scoring + supply/clock conservation to scripts/proposal_check.py
// and exposes analyzeWindow from scripts/kickoff-window.mjs for burst-window checks.
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { extractGameRuntimeArg, resolveGameRuntime, resolveKernelCliPython, withPythonImportHint } from './game-runtime.mjs';
import { installSeasonPacks, runKernelPythonWithAutoSeason } from './prepare-game-runtime.mjs';
import { analyzeWindow } from './kickoff-window.mjs';

const PY_SCRIPT = fileURLToPath(new URL('./proposal_check.py', import.meta.url));

export function checkWindowProposals(windows = []) {
  return windows.map((w, idx) => ({
    id: w.id || `window-${idx + 1}`,
    ...analyzeWindow(w),
  }));
}

export function runProposalCheck(args, {
  python,
  gameRuntime,
  env = process.env,
  cwd = process.cwd(),
  spawn = spawnSync,
  runtimeResolver = resolveGameRuntime,
  installer = installSeasonPacks,
} = {}) {
  const { gameRuntime: cliRuntime, forwardedArgs } = extractGameRuntimeArg(args);
  const chosenRuntime = gameRuntime ?? cliRuntime;
  const exe = resolveKernelCliPython({ python, gameRuntime: chosenRuntime, env, runtimeResolver });
  const res = runKernelPythonWithAutoSeason({
    exe,
    scriptPath: PY_SCRIPT,
    forwardedArgs,
    gameRuntime: chosenRuntime,
    env,
    cwd,
    spawn,
    runtimeResolver,
    installer,
    allowAutoInstall: !python,
  });
  return withPythonImportHint(res, exe);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const res = runProposalCheck(process.argv.slice(2));
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exitCode = res.status ?? 1;
}
