// Kernel CPython match evaluator & rules-basis verifier for agent-frc/concept-study@2.
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {screenConceptLimits} from './concept-limit-screen.mjs';
import {resolveGameRuntime} from './game-runtime.mjs';
import {studyRows, summarizeComparison} from './strategy-comparison.mjs';
import {label} from './study-evidence.mjs';

export const STUDY_SCHEMA = 'agent-frc/concept-study@2';
export const KERNEL_CONCEPT_SCOPE =
  'Evaluated with the design kernel match solver and native game_model referee across matched contexts and seeds. ' +
  'Official robot-limit findings accompany each base candidate and the team records its selection.';

const evalScript = fileURLToPath(new URL('./concept_study_eval.py', import.meta.url));
const robotScopeScript = fileURLToPath(new URL('./robot-limit-scope.py', import.meta.url));
const supportedSweeps = /^\/(drive\/(topSpeed|strafeSpeed|accel|rotation)|inputs\/\d+\/secondsPerPiece|storage\/(capacity\/[^/]+|transferTime)|outputs\/\d+\/(secondsPerPiece|successFraction|place\/liftRate|ranged\/firesWhileMoving\/successFraction)|endgame\/climbTime)\/value$/;

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function checkPin(baseDir, ref, what) {
  if (!ref || typeof ref !== 'object' || !label(ref.file) || !/^[a-f0-9]{64}$/.test(ref.sha256 ?? '')) {
    throw Error(what + ' must be pinned as {file, sha256}.');
  }
  const file = path.resolve(baseDir, ref.file);
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    throw Error(what + ' file ' + ref.file + ' cannot be read.');
  }
  if (sha256(bytes) !== ref.sha256) {
    throw Error('Evidence digest changed for ' + ref.file + ' (' + what + ').');
  }
  return file;
}

function checkProjectPin(projectRoot, ref, what) {
  if (!ref || typeof ref !== 'object' || !label(ref.path) || !/^[a-f0-9]{64}$/.test(ref.sha256 ?? '')) {
    throw Error('Pin ' + what + ' as {path, sha256} from the project root.');
  }
  const file = path.resolve(projectRoot, ref.path);
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    throw Error(what + ' file ' + ref.path + ' cannot be read.');
  }
  if (sha256(bytes) !== ref.sha256) {
    throw Error('Evidence digest changed for ' + ref.path + ' (' + what + ').');
  }
  return file;
}

function directPythonRuntime(python) {
  const execPy = args => {
    const res = spawnSync(python, ['-B', ...args], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
      maxBuffer: 32 * 1024 * 1024,
    });
    if (res.error || res.status !== 0) {
      throw Error(String(res.stderr || res.error?.message || `Python exited ${res.status}`).trim());
    }
    return JSON.parse(res.stdout);
  };
  return {
    python,
    provenance: {revision: null},
    robot({season, snapshot, events = []}, claimsFile) {
      const game = snapshot === undefined ? ['--season', season] : [path.resolve(snapshot)];
      const ev = events.length ? ['--event', ...events] : [];
      return execPy(['-m', 'game_model', 'robot', ...game, path.resolve(claimsFile), ...ev, '--json']);
    },
    robotScope({season, snapshot, events = [], designIntent}, claimsFile, evidenceFile) {
      const game = snapshot === undefined ? {season} : {snapshot: path.resolve(snapshot)};
      return execPy([robotScopeScript, JSON.stringify({...game, events, ...(designIntent ? {designIntent} : {})}), claimsFile, evidenceFile]);
    },
  };
}

export function resolveStudyRuntime({gameRuntime, expectedRevision, runtimeResolver = resolveGameRuntime} = {}) {
  if (gameRuntime !== undefined || expectedRevision !== undefined) {
    const rt = runtimeResolver({root: gameRuntime, expectedRevision});
    return {
      python: rt.python ?? process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3'),
      runtime: rt,
      revision: rt.provenance?.revision ?? expectedRevision ?? null,
    };
  }
  if (process.env.PYTHON?.trim()) {
    const python = process.env.PYTHON.trim();
    return {python, runtime: directPythonRuntime(python), revision: null};
  }
  try {
    const rt = runtimeResolver({});
    if (rt?.python) {
      return {python: rt.python, runtime: rt, revision: rt.provenance?.revision ?? null};
    }
  } catch {
    // Fall back to system Python when no prepared game runtime is available.
  }
  const python = process.platform === 'win32' ? 'python' : 'python3';
  return {python, runtime: directPythonRuntime(python), revision: null};
}

export function computeEvalTimeoutMs({planned = 1, mode = 'kinematic', budgetSeconds = 300, allowLong = false, workers = 4} = {}) {
  const effWorkers = Math.max(1, Number(workers) || 4);
  const waves = Math.max(1, Math.ceil(Math.max(1, Number(planned) || 1) / effWorkers));
  const perMatchCeilingMs = mode === 'physics3d' ? 240_000 : 180_000;
  const budgetMs = (Math.max(60, Number(budgetSeconds) || 300) + 120) * 1000;
  if (allowLong) {
    return Math.max(budgetMs, 1_800_000, waves * perMatchCeilingMs + 180_000);
  }
  return Math.max(300_000, budgetMs);
}

async function invokeEval(python, cmd, request, {timeoutMs = 300000, planned = 0, mode = 'kinematic', allowLong = false, checkpointPath = null, log = () => {}} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-study-eval-'));
  const reqFile = path.join(dir, 'request.json');
  try {
    writeFileSync(reqFile, JSON.stringify(request));
    const res = await new Promise(resolve => {
      const child = spawn(python, ['-B', evalScript, cmd, '--request', reqFile], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let errBuf = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill(); } catch { /* ignore */ }
      }, timeoutMs);
      child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
      child.stderr.on('data', chunk => {
        const text = chunk.toString('utf8');
        stderr += text;
        errBuf += text;
        let nl;
        while ((nl = errBuf.indexOf('\n')) >= 0) {
          const line = errBuf.slice(0, nl).trim();
          errBuf = errBuf.slice(nl + 1);
          if (line.startsWith('[concept:study]')) log(line);
        }
      });
      child.on('error', error => {
        clearTimeout(timer);
        resolve({status: 1, stdout, stderr, error});
      });
      child.on('close', status => {
        clearTimeout(timer);
        if (errBuf.trim().startsWith('[concept:study]')) log(errBuf.trim());
        resolve({status: status ?? 1, stdout, stderr, error: timedOut ? {code: 'ETIMEDOUT'} : null});
      });
    });
    if (res.error?.code === 'ETIMEDOUT') {
      const advice = allowLong
        ? 'increase --workers or --budget-seconds'
        : 'increase --workers, --budget-seconds, or pass --allow-long';
      const resume = checkpointPath ? ` Completed trials were saved to ${checkpointPath}; rerun to resume.` : '';
      throw Error(
        `concept_study_eval timed out after ${Math.round(timeoutMs / 1000)}s while running ${planned} ${mode} matches (${advice}).${resume}`,
      );
    }
    if (res.error || res.status !== 0) {
      throw Error(String(res.stderr || res.error?.message || `concept_study_eval exited ${res.status}`).trim());
    }
    return JSON.parse(res.stdout);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

export function resolveRoleOverrides(role, studyDir, {kickoffDir = null} = {}) {
  const merged = {};
  if (label(role?.archetype)) {
    const candidates = [];
    if (kickoffDir) candidates.push(path.resolve(kickoffDir));
    if (studyDir) {
      candidates.push(
        path.resolve(studyDir),
        path.join(path.resolve(studyDir), 'kickoff'),
        path.join(path.dirname(path.resolve(studyDir)), 'kickoff'),
      );
    }
    for (const dir of candidates) {
      const cp2Path = path.join(dir, 'archetype-approval.json');
      if (!existsSync(cp2Path)) continue;
      try {
        const cp2Doc = JSON.parse(readFileSync(cp2Path, 'utf8').replace(/^\uFEFF/, ''));
        const arch = (Array.isArray(cp2Doc?.archetypes) ? cp2Doc.archetypes : []).find(a => a?.id === role.archetype);
        if (arch?.overrides && typeof arch.overrides === 'object' && !Array.isArray(arch.overrides)) {
          Object.assign(merged, arch.overrides);
        }
        break;
      } catch {
        // Ignore unreadable archetype-approval.json here; checkpoint validation owns reporting it.
      }
    }
  }
  if (role?.overrides !== undefined) {
    if (!role.overrides || typeof role.overrides !== 'object' || Array.isArray(role.overrides)) {
      throw Error('Candidate ' + (role?.id ?? '') + ' overrides must be a JSON object mapping dot-paths to values.');
    }
    Object.assign(merged, role.overrides);
  }
  return Object.keys(merged).length ? merged : null;
}

function variantOverridesFor(baseOverrides, variantRoleId) {
  if (!baseOverrides || !Object.keys(baseOverrides).length) return null;
  const atIdx = variantRoleId.indexOf('@');
  if (atIdx < 0) return baseOverrides;
  const rest = variantRoleId.slice(atIdx + 1);
  const eqIdx = rest.indexOf('=');
  if (eqIdx < 0) return baseOverrides;
  const sweptDot = rest.slice(0, eqIdx).replace(/^\//, '').replace(/\/value$/, '').split('/').join('.');
  const filtered = Object.fromEntries(Object.entries(baseOverrides).filter(([k]) => k !== sweptDot));
  return Object.keys(filtered).length ? filtered : null;
}

export async function compareKernelConcepts(
  study,
  expansion,
  documents,
  {dir, projectRoot, gameRuntime, maxMatches, allowLong, workers, budgetSeconds, outPath, strictQc, kickoffDir = null, log = () => {}, runtimeResolver = resolveGameRuntime} = {},
) {
  if (study?.schema !== STUDY_SCHEMA || study.profile !== undefined || !label(study.id) || !['blue', 'red'].includes(study.side)) {
    throw Error('Supply an agent-frc/concept-study@2 concept study with an ID and focal side (blue or red).');
  }
  if (study.kernelRevision !== undefined && !/^[a-f0-9]{40}$/.test(study.kernelRevision)) {
    throw Error('kernelRevision must be a 40-character commit SHA when supplied.');
  }
  const mode = study.mode ?? 'kinematic';
  if (!['kinematic', 'physics3d'].includes(mode)) {
    throw Error('study.mode must be kinematic or physics3d.');
  }
  if (study.rateLimits !== undefined && study.rateLimits !== null) {
    const rl = study.rateLimits;
    if (typeof rl !== 'object' || Array.isArray(rl)) {
      throw Error('study.rateLimits must be an object with positive firePerS and/or intakePerS.');
    }
    for (const key of ['firePerS', 'intakePerS']) {
      if (rl[key] !== undefined && rl[key] !== null && (!Number.isFinite(rl[key]) || rl[key] <= 0)) {
        throw Error(`study.rateLimits.${key} must be a positive number.`);
      }
    }
    if (rl.basis !== undefined && typeof rl.basis !== 'string') {
      throw Error('study.rateLimits.basis must be a string.');
    }
  }
  const seeds = study.seeds ?? [1];
  if (!Array.isArray(seeds) || !seeds.length || !seeds.every(s => Number.isSafeInteger(s) && s >= 1)) {
    throw Error('study.seeds must be a nonempty array of positive whole numbers.');
  }
  if (study.seconds !== undefined && (!Number.isFinite(study.seconds) || study.seconds <= 0)) {
    throw Error('study.seconds must be a positive number when supplied.');
  }
  if (study.soloFoundation !== undefined) {
    if (!Array.isArray(study.soloFoundation) || !study.soloFoundation.every(p => label(p))) {
      throw Error('study.soloFoundation must be an array of non-empty file paths.');
    }
  }
  if (study.requireSoloFoundation !== undefined && typeof study.requireSoloFoundation !== 'boolean') {
    throw Error('study.requireSoloFoundation must be a boolean when supplied.');
  }

  const studyCpDir = kickoffDir ?? (
    study.checkpoints?.candidatePool
      ? path.dirname(path.resolve(dir, study.checkpoints.candidatePool))
      : (study.checkpoints?.roleSelection ? path.dirname(path.resolve(dir, study.checkpoints.roleSelection)) : null)
  );
  const behaviorByRole = new Map();
  const overridesByRole = new Map();
  for (const role of studyRows(study.roles, 'candidate', 1, 8)) {
    if (
      !label(role.basis) ||
      Object.keys(role).some(k => !['id', 'basis', 'concept', 'behavior', 'claims', 'limitEvidence', 'archetype', 'overrides'].includes(k))
    ) {
      throw Error('Give candidate ' + role.id + ' a basis and concept pin.');
    }
    if (role.archetype !== undefined && !label(role.archetype)) {
      throw Error('Candidate ' + role.id + ' archetype must be a non-empty string id.');
    }
    const roleOv = resolveRoleOverrides(role, dir, {kickoffDir: studyCpDir});
    if (roleOv) overridesByRole.set(role.id, roleOv);
    if (role.behavior !== undefined) {
      behaviorByRole.set(role.id, checkPin(dir, role.behavior, 'candidate ' + role.id + ' behavior'));
    }
    if (role.claims !== undefined) checkProjectPin(projectRoot, role.claims, 'candidate ' + role.id + ' claims');
    if (role.limitEvidence !== undefined) {
      checkProjectPin(projectRoot, role.limitEvidence, 'candidate ' + role.id + ' limitEvidence');
    }
  }

  const rawContexts = studyRows(study.contexts, 'context', 1, 16);
  const baseContexts = rawContexts.map(ctx => {
    const validSlot = (Number.isSafeInteger(ctx.slot) && ctx.slot >= 1) || label(ctx.slot);
    if (!label(ctx.basis) || !label(ctx.scenario) || path.isAbsolute(ctx.scenario) || !validSlot) {
      throw Error('Give each context a relative concept-rehearsal scenario, focal slot and basis.');
    }
    const ecosystemPath = ctx.ecosystem !== undefined ? checkPin(dir, ctx.ecosystem, 'context ' + ctx.id + ' ecosystem') : null;
    const mirrorSlots = ctx.mirrorSlot ? [ctx.mirrorSlot] : Array.isArray(ctx.mirrorSlots) ? ctx.mirrorSlots : [];
    return {
      id: ctx.id,
      basis: ctx.basis,
      scenarioPath: path.resolve(dir, ctx.scenario),
      slot: ctx.slot,
      ecosystemPath,
      blueAlliancePath: null,
      redAlliancePath: null,
      mirrorSlots,
      sameAsFocal: false,
      corridorSpeedOverrides: null,
      rateLimits: study.rateLimits ?? null,
    };
  });

  // Optional partner-versatility sweep: study.partnerSets (array of {id, basis, ecosystem?, alliance?, sameAsFocal?}).
  const partnerSets = [];
  if (study.partnerSets !== undefined) {
    for (const ps of studyRows(study.partnerSets, 'partnerSet', 1, 12)) {
      if (!label(ps.basis)) throw Error('Give partnerSet ' + ps.id + ' a basis.');
      const ecoPath = ps.ecosystem !== undefined ? checkPin(dir, ps.ecosystem, 'partnerSet ' + ps.id + ' ecosystem') : null;
      const alPath = ps.alliance !== undefined ? checkPin(dir, ps.alliance, 'partnerSet ' + ps.id + ' alliance') : null;
      const sameAsFocal = Boolean(ps.sameAsFocal);
      if (!ecoPath && !alPath && !sameAsFocal) {
        throw Error('Give partnerSet ' + ps.id + ' an ecosystem pin, alliance pin, or sameAsFocal: true.');
      }
      partnerSets.push({id: ps.id, basis: ps.basis, ecosystemPath: ecoPath, alliancePath: alPath, sameAsFocal});
    }
  }
  const referenceCandidate = study.referenceCandidate ?? null;
  if (referenceCandidate !== null && !expansion.baseRoles.some(r => r.id === referenceCandidate)) {
    throw Error('study.referenceCandidate must name one of the study roles (' + referenceCandidate + ' not found).');
  }

  // Optional scenario-level sweep axes (e.g. corridorSpeedFactor, rateLimitFirePerS, rateLimitIntakePerS, staffedSupplyInterval, staffedSupplyCount).
  const SCENARIO_SWEEP_KINDS = new Set([
    'corridorSpeedFactor',
    'rateLimitFirePerS',
    'rateLimitIntakePerS',
    'staffedSupplyInterval',
    'staffedSupplyCount',
  ]);
  const scenarioSweeps = [];
  if (study.scenarioSweeps !== undefined) {
    for (const sw of studyRows(study.scenarioSweeps, 'scenarioSweep', 1, 8)) {
      if (!SCENARIO_SWEEP_KINDS.has(sw.kind)) {
        throw Error('scenarioSweep ' + sw.id + ' kind must be one of: ' + [...SCENARIO_SWEEP_KINDS].join(', ') + '.');
      }
      if (sw.kind === 'corridorSpeedFactor' && !label(sw.target)) {
        throw Error('scenarioSweep ' + sw.id + ' (corridorSpeedFactor) requires a corridor edge id or tag in target.');
      }
      if (!Number.isFinite(sw.base) || sw.base <= 0) {
        throw Error('scenarioSweep ' + sw.id + ' requires a positive numeric base.');
      }
      if (!Array.isArray(sw.values) || !sw.values.length || !sw.values.every(v => Number.isFinite(v) && v > 0)) {
        throw Error('scenarioSweep ' + sw.id + ' requires a nonempty array of positive numeric values.');
      }
      const uniqueValues = [...new Set([sw.base, ...sw.values])].sort((a, b) => a - b);
      scenarioSweeps.push({
        id: sw.id,
        basis: label(sw.basis) ? sw.basis : 'Scenario sweep axis',
        kind: sw.kind,
        target: sw.target ?? null,
        base: sw.base,
        values: uniqueValues,
      });
    }
  }

  const crossSweepVariants = Boolean(study.crossSweepVariants);
  const variantPartnerSet = partnerSets.length
    ? (partnerSets.find(ps => ps.id === 'mid' && !ps.sameAsFocal)?.id ?? partnerSets.find(ps => !ps.sameAsFocal)?.id ?? partnerSets[0].id)
    : null;
  let contexts = [];
  if (partnerSets.length) {
    for (const ctx of baseContexts) {
      for (const ps of partnerSets) {
        contexts.push({
          ...ctx,
          id: `${ctx.id}@partner:${ps.id}`,
          basis: `${ctx.basis} [partners: ${ps.id}]`,
          baseContext: ctx.id,
          partnerSet: ps.id,
          sameAsFocal: ps.sameAsFocal || ctx.sameAsFocal,
          baseOnly: !crossSweepVariants && ps.id !== variantPartnerSet,
          ecosystemPath: ps.ecosystemPath ?? ctx.ecosystemPath,
          blueAlliancePath: study.side === 'blue' ? (ps.alliancePath ?? ctx.blueAlliancePath) : ctx.blueAlliancePath,
          redAlliancePath: study.side === 'red' ? (ps.alliancePath ?? ctx.redAlliancePath) : ctx.redAlliancePath,
        });
      }
    }
  } else {
    contexts = baseContexts.map(ctx => ({...ctx, baseOnly: false}));
  }

  const baseEvalContexts = [...contexts];
  for (const sw of scenarioSweeps) {
    for (const val of sw.values) {
      if (val === sw.base) continue;
      for (const ctx of baseEvalContexts) {
        if (!crossSweepVariants && partnerSets.length && ctx.partnerSet !== variantPartnerSet) continue;
        const next = {
          ...ctx,
          id: `${ctx.id}@scenario:${sw.id}=${val}`,
          basis: `${ctx.basis} [${sw.id}=${val}]`,
          baseContext: ctx.baseContext ?? ctx.id,
          scenarioAxis: sw.id,
          scenarioValue: val,
          baseOnly: !crossSweepVariants,
        };
        if (sw.kind === 'corridorSpeedFactor') {
          next.corridorSpeedOverrides = {...(ctx.corridorSpeedOverrides ?? {}), [sw.target]: val};
        } else if (sw.kind === 'rateLimitFirePerS') {
          next.rateLimits = {...(ctx.rateLimits ?? {}), firePerS: val};
        } else if (sw.kind === 'rateLimitIntakePerS') {
          next.rateLimits = {...(ctx.rateLimits ?? {}), intakePerS: val};
        } else if (sw.kind === 'staffedSupplyInterval') {
          next.staffedSupplyIntervalS = val;
        } else if (sw.kind === 'staffedSupplyCount') {
          next.staffedSupplyCount = Math.max(1, Math.round(val));
        }
        contexts.push(next);
      }
    }
  }

  const axes = expansion.axes.filter(a => supportedSweeps.test(a.pointer));
  const variants = expansion.variants.filter(v => supportedSweeps.test(v.pointer));
  const openAxes = expansion.axes.filter(a => !supportedSweeps.test(a.pointer)).map(({baseRole, pointer}) => ({baseRole, pointer}));
  const baseIdSet = new Set(expansion.baseRoles.map(r => r.id));
  const candidates = [
    ...expansion.baseRoles,
    ...variants.filter(v => v.status === 'ok').map(v => expansion.roles.find(r => r.id === v.id)),
  ];
  const planned = contexts.reduce(
    (sum, ctx) => sum + (ctx.baseOnly ? expansion.baseRoles.length : candidates.length) * seeds.length,
    0,
  );
  const baseOnlyCount = contexts.filter(c => c.baseOnly).length;
  log(
    'Planned ' + planned + ' kernel concept matches (' + mode + ') across ' + contexts.length + ' matched contexts' +
    (baseOnlyCount ? ` (${baseOnlyCount} base-only sweep/partner contexts)` : '') + '.',
  );
  if (planned > maxMatches) {
    log('Stopped before play: ' + planned + ' matches exceed --max-matches ' + maxMatches + '.');
    return {status: 'stopped', reason: 'max-matches', planned};
  }

  const expandedDocs = new Map([
    ...documents,
    ...variants.filter(v => v.status === 'ok').map(v => [v.id, v.document]),
  ]);
  const {python, runtime, revision} = resolveStudyRuntime({
    gameRuntime,
    expectedRevision: study.kernelRevision,
    runtimeResolver,
  });

  // Screen official robot limits BEFORE playing matches so invalid limit/claim inputs fail in <1s.
  const preBasis = await invokeEval(python, 'inspect-basis', {side: study.side, contexts});
  const preRules = {...preBasis.rules, kernelRevision: revision ?? study.kernelRevision ?? null};
  const preGameSelector = preRules.season ? {season: preRules.season} : {snapshot: preBasis.firstSnapshotPath};
  const preSelection = {...preGameSelector, events: preRules.eventContext.events, level: preRules.eventContext.level};
  const officialLimits = Object.fromEntries(
    study.roles.map(role => [
      role.id,
      screenConceptLimits(documents.get(role.id), {
        runtime,
        selection: preSelection,
        edition: preRules.documents,
        reading: preRules.reading ?? undefined,
        root: projectRoot,
        claimInput: role.claims,
        limitEvidence: role.limitEvidence,
      }),
    ]),
  );
  for (const variant of variants) {
    if (variant.status !== 'ok') continue;
    const baseRole = study.roles.find(r => r.id === variant.baseRole);
    const vLimits = screenConceptLimits(variant.document, {
      runtime,
      selection: preSelection,
      edition: preRules.documents,
      reading: preRules.reading ?? undefined,
      root: projectRoot,
      claimInput: baseRole?.claims,
      limitEvidence: baseRole?.limitEvidence,
    });
    officialLimits[variant.id] = vLimits;
    const failedCap = (vLimits.capacityChecks ?? []).filter(c => c.status === 'fail');
    if (failedCap.length) {
      variant.status = 'invalid';
      variant.error = failedCap.map(c => `${c.piece}: ${c.reason}`).join('; ');
    }
  }
  const activeCandidates = [
    ...expansion.baseRoles,
    ...variants.filter(v => v.status === 'ok').map(v => expansion.roles.find(r => r.id === v.id)),
  ];

  const effWorkers = workers ?? study.workers ?? 4;
  const checkpointPath = outPath ? `${outPath}.partial.jsonl` : null;
  const studyKey = createHash('sha256')
    .update(JSON.stringify({id: study.id, revision: preRules.kernelRevision, mode, seconds: study.seconds ?? null, seeds, contexts: contexts.map(c => c.id), candidates: activeCandidates.map(c => c.id)}))
    .digest('hex')
    .slice(0, 16);
  const timeoutMs = computeEvalTimeoutMs({planned, mode, budgetSeconds: budgetSeconds ?? 300, allowLong: Boolean(allowLong), workers: effWorkers});
  const evalOut = await invokeEval(python, 'evaluate', {
    studyId: study.id,
    side: study.side,
    mode,
    seconds: study.seconds ?? null,
    seeds,
    workers: workers ?? study.workers ?? null,
    allowLong: Boolean(allowLong),
    strictQc: Boolean(strictQc ?? study.strictQc ?? false),
    allowViolations: Boolean(study.allowViolations ?? false),
    budgetSeconds: budgetSeconds ?? 300,
    rateLimits: study.rateLimits ?? null,
    checkpointPath,
    studyKey,
    contexts,
    candidates: activeCandidates.map(role => {
      const baseId = role.id.split('@')[0];
      const baseOv = overridesByRole.get(role.id) ?? overridesByRole.get(baseId) ?? null;
      return {
        id: role.id,
        isVariant: !baseIdSet.has(role.id),
        conceptDoc: expandedDocs.get(role.id),
        behaviorPath: behaviorByRole.get(role.id) ?? behaviorByRole.get(baseId) ?? null,
        overrides: overridesByRole.has(role.id) ? baseOv : variantOverridesFor(baseOv, role.id),
      };
    }),
  }, {timeoutMs, planned, mode, allowLong: Boolean(allowLong), checkpointPath, log});

  if (evalOut.status === 'stopped') {
    log('Stopped after probe batch: projected ' + evalOut.projectedSeconds + 's exceeds budget (use --allow-long or --budget-seconds to continue).');
    return {status: 'stopped', reason: evalOut.reason ?? 'time-budget', projectedSeconds: evalOut.projectedSeconds, planned};
  }
  if (checkpointPath) {
    rmSync(checkpointPath, {force: true});
  }

  const rules = {...evalOut.rules, kernelRevision: revision ?? study.kernelRevision ?? null};

  const profile = {game: rules.game, edition: rules.documents};
  const complete = evalOut.status === 'complete';
  const comparison = complete
    ? summarizeComparison({profile, side: study.side, roles: activeCandidates, contexts: evalOut.contexts}, evalOut.cells)
    : {schema: 'agent-frc/alliance-comparison@1', cells: evalOut.cells, contexts: evalOut.contexts, side: study.side};

  return {
    status: 'ok',
    comparison: {
      ...comparison,
      study: study.id,
      status: complete ? 'complete' : 'open',
      ...(complete ? {} : {reason: evalOut.openReason || 'At least one kernel trial has an incomplete match-point score.'}),
      plannedMatches: evalOut.plannedMatches,
      workers: evalOut.workers ?? 1,
      strictQc: Boolean(evalOut.strictQc ?? strictQc ?? study.strictQc ?? false),
      allowViolations: Boolean(evalOut.allowViolations ?? study.allowViolations ?? false),
      qcPassed: evalOut.qcPassed ?? true,
      qcFailureCount: evalOut.qcFailureCount ?? 0,
      totalViolations: evalOut.totalViolations ?? 0,
      ...(evalOut.summary ? {summary: evalOut.summary} : {}),
      ...(evalOut.rateLimitsInEffect ? {rateLimitsInEffect: evalOut.rateLimitsInEffect} : {}),
      ...(evalOut.rateLimitedCandidates?.length ? {rateLimitedCandidates: evalOut.rateLimitedCandidates} : {}),
      scope: 'Paired native match points across matched kernel contexts and seeds.',
    },
    axes,
    variants,
    openAxes,
    partnerSets: partnerSets.map(({id, basis, sameAsFocal}) => ({id, basis, sameAsFocal})),
    referenceCandidate: referenceCandidate ?? expansion.baseRoles[0]?.id ?? null,
    scenarioSweeps,
    openRefereeTests: evalOut.openRefereeTests ?? [],
    incompleteScoreNotes: evalOut.incompleteScoreNotes ?? [],
    rules,
    officialLimits,
  };
}

export async function verifyKernelStudyBasis(
  study,
  expectedRules,
  {dir, projectRoot, gameRuntime, runtimeResolver = resolveGameRuntime, readScenario} = {},
) {
  if (study?.schema !== STUDY_SCHEMA) {
    throw Error('Rerun concept:study with an agent-frc/concept-study@2 study.');
  }
  if ((study.kernelRevision ?? null) !== (expectedRules?.kernelRevision ?? null)) {
    throw Error('Rerun the kernel concept study with the matching kernel revision.');
  }
  for (const role of study.roles ?? []) {
    if (role.behavior !== undefined) checkPin(dir, role.behavior, 'candidate ' + role.id + ' behavior');
    if (role.claims !== undefined) checkProjectPin(projectRoot, role.claims, 'candidate ' + role.id + ' claims');
    if (role.limitEvidence !== undefined) {
      checkProjectPin(projectRoot, role.limitEvidence, 'candidate ' + role.id + ' limitEvidence');
    }
  }
  const contexts = (study.contexts ?? []).map(ctx => {
    if (ctx.ecosystem !== undefined) checkPin(dir, ctx.ecosystem, 'context ' + ctx.id + ' ecosystem');
    return {id: ctx.id, scenarioPath: path.resolve(dir, ctx.scenario), slot: ctx.slot};
  });

  if (readScenario) {
    const rt = expectedRules?.kernelRevision ? runtimeResolver({root: gameRuntime, expectedRevision: expectedRules.kernelRevision}) : {};
    for (const ctx of contexts) {
      const {input} = await readScenario(ctx.scenarioPath, gameRuntime, {kernelRevision: study.kernelRevision}, {runtime: rt});
      const {selection, scenario} = input;
      if (
        (input.provenance?.revision ?? null) !== (expectedRules.kernelRevision ?? null) ||
        (scenario.season ?? null) !== (expectedRules.season ?? null) ||
        !isDeepStrictEqual(input.gameName, expectedRules.game) ||
        !isDeepStrictEqual(input.gameInput, expectedRules.gameInput) ||
        !isDeepStrictEqual(input.edition, expectedRules.documents) ||
        selection.level !== expectedRules.eventContext.level ||
        !isDeepStrictEqual([...selection.events].sort(), [...expectedRules.eventContext.events].sort()) ||
        (scenario.reading !== undefined && scenario.reading !== expectedRules.reading)
      ) {
        throw Error(ctx.id + ': its native game inputs, document edition, event context or modeled reading differ from the study basis.');
      }
    }
    return;
  }

  const {python} = resolveStudyRuntime({
    gameRuntime,
    expectedRevision: expectedRules?.kernelRevision ?? undefined,
    runtimeResolver,
  });
  await invokeEval(python, 'verify-basis', {expectedRules, contexts});
}
