// Two-tier conceptual rehearsal CLI wrapper & student-coaching bottleneck helper.
// Delegates Tier-1 kinematic sweeps and Tier-2 3D MuJoCo physics matches to scripts/concept_rehearsal.py.
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { extractGameRuntimeArg, resolveKernelCliPython, withPythonImportHint } from './game-runtime.mjs';

const PY_SCRIPT = fileURLToPath(new URL('./concept_rehearsal.py', import.meta.url));

export function parseScalar(text) {
  const s = String(text).trim();
  const low = s.toLowerCase();
  if (low === 'true') return true;
  if (low === 'false') return false;
  if (s !== '' && Number.isFinite(Number(s))) return Number(s);
  return s;
}

export function parseOverrideArg(spec) {
  const eq = String(spec).indexOf('=');
  if (eq <= 0) throw Error(`Invalid --set override "${spec}": expected <botId|*>:<dot.path>=<value>.`);
  const lhs = spec.slice(0, eq), rawVal = spec.slice(eq + 1);
  const colon = lhs.indexOf(':');
  if (colon <= 0 || colon === lhs.length - 1)
    throw Error(`Invalid --set override "${spec}": expected <botId|*>:<dot.path>=<value>.`);
  return { targetId: lhs.slice(0, colon), dotPath: lhs.slice(colon + 1), value: parseScalar(rawVal) };
}

export function parseSweepArg(spec) {
  const eq = String(spec).indexOf('=');
  if (eq <= 0) throw Error(`Invalid --sweep spec "${spec}": expected <botId|*>:<dot.path>=v1,v2,...`);
  const lhs = spec.slice(0, eq), rhs = spec.slice(eq + 1);
  const colon = lhs.indexOf(':');
  if (colon <= 0 || colon === lhs.length - 1)
    throw Error(`Invalid --sweep spec "${spec}": expected <botId|*>:<dot.path>=v1,v2,...`);
  const values = rhs.split(',').map(v => v.trim()).filter(Boolean).map(parseScalar);
  if (values.length < 2) throw Error(`Invalid --sweep spec "${spec}": provide at least 2 comma-separated values.`);
  return { targetId: lhs.slice(0, colon), dotPath: lhs.slice(colon + 1), values };
}

export function parseSlotSwapArg(spec) {
  const eq = String(spec).indexOf('=');
  if (eq <= 0 || eq === String(spec).length - 1)
    throw Error(`Invalid slot swap "${spec}": expected <robotId|*>=<value>.`);
  return { slot: spec.slice(0, eq).trim(), value: spec.slice(eq + 1).trim() };
}

export function bottleneckHintFromBuckets(buckets = {}, latchedAtS = null, { refusedCorridors = null, rateLimited = null } = {}) {
  const noSol = Number(buckets.noSolutions ?? 0);
  const selfHits = Number(buckets.selfHitCount ?? 0);
  const lzRef = Number(buckets.launchZoneRefusals ?? 0);
  const rlBlk = Number(buckets.routeLimitBlocks ?? 0);
  const obsOv = Number(buckets.obstacleOverlapFrames ?? 0);
  const robOv = Number(buckets.robotOverlapFrames ?? 0);
  if (selfHits > 0)
    return `Launcher self-obstruction (${selfHits} self-hits): launched pieces collided with the robot's own hopper/mast; lower firing-sector hopper wall or raise releaseHeight`;
  if (noSol >= 3)
    return `Ballistic launch unsolvable (${noSol} ticks): check releaseHeight, launchSpeed band, elevation limits, or shooting poses`;
  if (lzRef >= 3)
    return `Launch-zone refusal (${lzRef} ticks): robot attempted to fire outside an allowed launch zone; move shootPosesXY inside the zone`;
  if (rlBlk >= 3)
    return `Route-budget idle (${rlBlk} ticks): every reachable stock target exceeded max_route_m/max_route_s; raise route limit or add a nearer supply`;
  if (obsOv >= 3)
    return `Field obstacle overlap (${obsOv} frames): robot footprint intersected a field solid; adjust approach poses or corridor nodes`;
  if (robOv >= 3)
    return `Robot-to-robot overlap (${robOv} frames): robots wedged in a tight choke; stagger approach poses or widen corridor clearance`;
  if (Array.isArray(refusedCorridors) && refusedCorridors.length) {
    const f = refusedCorridors[0];
    if (['height_blocked', 'ceiling_zone_blocked', 'width_blocked'].includes(f.reason))
      return `Corridor refused (${f.tag || f.id || 'corridor'}: ${f.reason}, ${Number(f.robotM || 0).toFixed(3)} + ${Number(f.marginM || 0).toFixed(3)} > ${Number(f.limitM || 0).toFixed(3)} m): lower stowed envelope or review clearanceMarginM`;
  }
  const dCommits = Number(buckets.doubleCommits ?? 0);
  const cBlocks = Number(buckets.corridorBlocks ?? 0);
  const hesitations = Number(buckets.hesitations ?? 0);
  if (dCommits >= 3)
    return `Partner coordination loss (${dCommits} double-commits): test separate area assignments or lower reliance on shared stock`;
  if (cBlocks >= 3)
    return `Choke-point denial (${cBlocks} corridor blocks): test alternate passage envelope, ferrying over traffic, or ranged output`;
  if (hesitations >= 5)
    return `Driver hesitation loss (${hesitations} mode-switch stalls): simplify behavior stack or increase arbiter commitment_s`;
  const wWait = Number(buckets.windowWaitS ?? 0);
  const tEmpty = Number(buckets.travelEmptyS ?? 0);
  const tLoaded = Number(buckets.travelLoadedS ?? 0);
  const tAcq = Number(buckets.acquireS ?? 0);
  const tDel = Number(buckets.deliverS ?? 0);
  const tEnd = Number(buckets.endgameS ?? 0);
  if (Array.isArray(rateLimited) && rateLimited.length)
    return `Capped by scenario rateLimits (${rateLimited.join('/')}): robot port rate exceeds the active study/scenario ceiling`;
  if (wWait >= 18) return `Window-wait bound (${wWait.toFixed(0)}s sitting full): test larger capacity or ferry_stock`;
  if (tEmpty > tLoaded + 18 && tEmpty >= 30)
    return `Empty-travel bound (${tEmpty.toFixed(0)}s): test dual-face intake or higher drive.topSpeed`;
  if (tLoaded >= 32)
    return `Loaded-return bound (${tLoaded.toFixed(0)}s): test low-clearance corridor envelope or shoot-on-the-move`;
  if (tAcq >= 24) return `Acquisition bound (${tAcq.toFixed(0)}s): test wider intake or faster secondsPerPiece`;
  if (tEnd >= 12 && latchedAtS == null)
    return `Endgame approach missed latch (${tEnd.toFixed(0)}s): start endgame earlier or widen approach`;
  return `Balanced loop (${tDel.toFixed(0)}s scoring, ${(tEmpty + tLoaded).toFixed(0)}s travel, ${wWait.toFixed(0)}s window-wait)`;
}

export function runConceptRehearsal(args, { python, gameRuntime, env = process.env } = {}) {
  const { gameRuntime: cliRuntime, forwardedArgs } = extractGameRuntimeArg(args);
  const exe = resolveKernelCliPython({ python, gameRuntime: gameRuntime ?? cliRuntime, env });
  const res = spawnSync(exe, ['-B', PY_SCRIPT, ...forwardedArgs], { encoding: 'utf8', env, windowsHide: true });
  return withPythonImportHint(res, exe);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const res = runConceptRehearsal(process.argv.slice(2));
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exitCode = res.status ?? 1;
}
