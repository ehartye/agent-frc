// Folder-driven Empirical Meta Matrix and Kickoff Student-Pod Alliance Tournament CLI wrapper.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { extractGameRuntimeArg, resolveKernelCliPython, withPythonImportHint } from './game-runtime.mjs';
import { discoverKickoffDir, validateCheckpointChain } from './kickoff-checkpoints.mjs';

const PY_SCRIPT = fileURLToPath(new URL('./meta_discover.py', import.meta.url));

function checkMetaCheckpoints(args) {
  if (args.includes('--help') || args.includes('-h')) return { ok: true, forwardedArgs: args };
  let scenarioPath = null;
  let archetypesPath = null;
  let requireCheckpoints = false;
  let exploratory = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--scenario' && i + 1 < args.length) scenarioPath = args[++i];
    else if (a === '--archetypes' && i + 1 < args.length) archetypesPath = args[++i];
    else if (a === '--require-checkpoints') requireCheckpoints = true;
    else if (a === '--exploratory') exploratory = true;
  }

  let kickoffDir = null;
  if (archetypesPath) {
    kickoffDir = path.dirname(path.resolve(archetypesPath));
  } else if (scenarioPath) {
    const scDir = path.dirname(path.resolve(scenarioPath));
    for (const cand of [scDir, path.join(scDir, 'kickoff'), path.join(path.dirname(scDir), 'kickoff')]) {
      if (existsSync(path.join(cand, 'motion-scope.json')) || existsSync(path.join(cand, 'archetype-approval.json'))) {
        kickoffDir = cand;
        break;
      }
    }
    if (!kickoffDir && requireCheckpoints) {
      kickoffDir = discoverKickoffDir(scenarioPath) ?? path.join(scDir, 'kickoff');
    }
  }

  const shouldEnforce = requireCheckpoints || Boolean(archetypesPath) || Boolean(kickoffDir);
  if (!shouldEnforce) {
    return {
      ok: true,
      forwardedArgs: exploratory ? [...args, '--checkpoint-status', 'exploratory'] : args,
    };
  }

  const check = validateCheckpointChain({
    dir: kickoffDir ?? 'kickoff',
    upTo: 'CP2',
    allowExploratory: exploratory,
    archetypesPath,
  });

  if (!check.ok) {
    const msg =
      `meta:discover blocked by CP1->CP2 checkpoint gate (${check.status}):\n` +
      check.issues.map(i => `  - ${i}`).join('\n') +
      '\nPass --exploratory to run an exploratory matrix, or approve/re-sync CP1 and CP2 first.\n';
    return { ok: false, status: 1, stderr: msg };
  }

  const stamped = (exploratory || check.status === 'exploratory') ? 'exploratory' : 'approved';
  const resolvedCp2Path = archetypesPath
    ? path.resolve(archetypesPath)
    : (kickoffDir ? path.join(kickoffDir, 'archetype-approval.json') : null);
  const hasArchetypesArg = args.some(a => a === '--archetypes' || a.startsWith('--archetypes='));
  const forwardedArgs = (resolvedCp2Path && existsSync(resolvedCp2Path) && !hasArchetypesArg)
    ? [...args, '--archetypes', resolvedCp2Path, '--checkpoint-status', stamped]
    : [...args, '--checkpoint-status', stamped];
  return {
    ok: true,
    forwardedArgs,
  };
}

export function runMetaDiscover(args, { python, gameRuntime, env = process.env } = {}) {
  const { gameRuntime: cliRuntime, forwardedArgs } = extractGameRuntimeArg(args);
  const gate = checkMetaCheckpoints(forwardedArgs);
  if (!gate.ok) {
    return { status: gate.status, stdout: '', stderr: gate.stderr };
  }
  const exe = resolveKernelCliPython({ python, gameRuntime: gameRuntime ?? cliRuntime, env });
  const res = spawnSync(exe, ['-B', PY_SCRIPT, ...gate.forwardedArgs], { encoding: 'utf8', env, windowsHide: true });
  return withPythonImportHint(res, exe);
}

export function runMetaDiscoverCli(args, { python, gameRuntime, env = process.env } = {}) {
  const { gameRuntime: cliRuntime, forwardedArgs } = extractGameRuntimeArg(args);
  const gate = checkMetaCheckpoints(forwardedArgs);
  if (!gate.ok) {
    process.stderr.write(gate.stderr);
    return Promise.resolve({ status: gate.status, stdout: '', stderr: gate.stderr });
  }
  const exe = resolveKernelCliPython({ python, gameRuntime: gameRuntime ?? cliRuntime, env });
  return new Promise(resolve => {
    const child = spawn(exe, ['-B', PY_SCRIPT, ...gate.forwardedArgs], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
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
