// Kernel CPython match evaluator & rules-basis verifier for agent-frc/concept-study@2.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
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
const supportedSweeps = /^\/(drive\/(topSpeed|accel|rotation)|inputs\/\d+\/secondsPerPiece|storage\/(capacity\/[^/]+|transferTime)|outputs\/\d+\/(secondsPerPiece|successFraction|ranged\/firesWhileMoving\/successFraction)|endgame\/climbTime)\/value$/;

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
    robotScope({season, snapshot, events = []}, claimsFile, evidenceFile) {
      const game = snapshot === undefined ? {season} : {snapshot: path.resolve(snapshot)};
      return execPy([robotScopeScript, JSON.stringify({...game, events}), claimsFile, evidenceFile]);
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

export function computeEvalTimeoutMs({planned = 1, mode = 'kinematic', budgetSeconds = 300, allowLong = false} = {}) {
  const budgetMs = (Math.max(60, Number(budgetSeconds) || 300) + 120) * 1000;
  const perMatchMs = mode === 'physics3d' ? 15000 : 4000;
  const longMs = allowLong ? Math.max(900000, Math.max(1, Number(planned) || 1) * perMatchMs) : 300000;
  return Math.max(300000, budgetMs, longMs);
}

function invokeEval(python, cmd, request, {timeoutMs = 300000, planned = 0, mode = 'kinematic'} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'agent-frc-study-eval-'));
  const reqFile = path.join(dir, 'request.json');
  try {
    writeFileSync(reqFile, JSON.stringify(request));
    const res = spawnSync(python, ['-B', evalScript, cmd, '--request', reqFile], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
    });
    if (res.error?.code === 'ETIMEDOUT') {
      throw Error(
        `concept_study_eval timed out after ${Math.round(timeoutMs / 1000)}s while running ${planned} ${mode} matches ` +
        '(increase --workers, --budget-seconds, or pass --allow-long).',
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

export async function compareKernelConcepts(
  study,
  expansion,
  documents,
  {dir, projectRoot, gameRuntime, maxMatches, allowLong, workers, budgetSeconds, log = () => {}, runtimeResolver = resolveGameRuntime} = {},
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

  const behaviorByRole = new Map();
  for (const role of studyRows(study.roles, 'candidate', 2, 8)) {
    if (
      !label(role.basis) ||
      Object.keys(role).some(k => !['id', 'basis', 'concept', 'behavior', 'claims', 'limitEvidence'].includes(k))
    ) {
      throw Error('Give candidate ' + role.id + ' a basis and concept pin.');
    }
    if (role.behavior !== undefined) {
      behaviorByRole.set(role.id, checkPin(dir, role.behavior, 'candidate ' + role.id + ' behavior'));
    }
    if (role.claims !== undefined) checkProjectPin(projectRoot, role.claims, 'candidate ' + role.id + ' claims');
    if (role.limitEvidence !== undefined) {
      checkProjectPin(projectRoot, role.limitEvidence, 'candidate ' + role.id + ' limitEvidence');
    }
  }

  const rawContexts = studyRows(study.contexts, 'context', 1, 16);
  const contexts = rawContexts.map(ctx => {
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
      mirrorSlots,
    };
  });

  const axes = expansion.axes.filter(a => supportedSweeps.test(a.pointer));
  const variants = expansion.variants.filter(v => supportedSweeps.test(v.pointer));
  const openAxes = expansion.axes.filter(a => !supportedSweeps.test(a.pointer)).map(({baseRole, pointer}) => ({baseRole, pointer}));
  const candidates = [
    ...expansion.baseRoles,
    ...variants.filter(v => v.status === 'ok').map(v => expansion.roles.find(r => r.id === v.id)),
  ];
  const planned = candidates.length * contexts.length * seeds.length;
  log('Planned ' + planned + ' kernel concept matches (' + mode + ') across ' + contexts.length + ' matched contexts.');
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

  const timeoutMs = computeEvalTimeoutMs({planned, mode, budgetSeconds: budgetSeconds ?? 300, allowLong: Boolean(allowLong)});
  const evalOut = invokeEval(python, 'evaluate', {
    studyId: study.id,
    side: study.side,
    mode,
    seconds: study.seconds ?? null,
    seeds,
    workers: workers ?? study.workers ?? null,
    allowLong: Boolean(allowLong),
    budgetSeconds: budgetSeconds ?? 300,
    rateLimits: study.rateLimits ?? null,
    contexts,
    candidates: candidates.map(role => ({
      id: role.id,
      conceptDoc: expandedDocs.get(role.id),
      behaviorPath: behaviorByRole.get(role.id) ?? behaviorByRole.get(role.id.split('@')[0]) ?? null,
    })),
  }, {timeoutMs, planned, mode});

  if (evalOut.status === 'stopped') {
    log('Stopped after probe batch: projected ' + evalOut.projectedSeconds + 's exceeds budget (use --allow-long to continue).');
    return {status: 'stopped', reason: evalOut.reason ?? 'time-budget', projectedSeconds: evalOut.projectedSeconds, planned};
  }

  const rules = {...evalOut.rules, kernelRevision: revision ?? study.kernelRevision ?? null};
  const gameSelector = rules.season ? {season: rules.season} : {snapshot: evalOut.firstSnapshotPath};
  const selection = {...gameSelector, events: rules.eventContext.events, level: rules.eventContext.level};
  const officialLimits = Object.fromEntries(
    study.roles.map(role => [
      role.id,
      screenConceptLimits(documents.get(role.id), {
        runtime,
        selection,
        edition: rules.documents,
        reading: rules.reading ?? undefined,
        root: projectRoot,
        claimInput: role.claims,
        limitEvidence: role.limitEvidence,
      }),
    ]),
  );

  const profile = {game: rules.game, edition: rules.documents};
  const complete = evalOut.status === 'complete';
  const comparison = complete
    ? summarizeComparison({profile, side: study.side, roles: candidates, contexts: evalOut.contexts}, evalOut.cells)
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
      ...(evalOut.rateLimitsInEffect ? {rateLimitsInEffect: evalOut.rateLimitsInEffect} : {}),
      ...(evalOut.rateLimitedCandidates?.length ? {rateLimitedCandidates: evalOut.rateLimitedCandidates} : {}),
      scope: 'Paired native match points across matched kernel contexts and seeds.',
    },
    axes,
    variants,
    openAxes,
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
  invokeEval(python, 'verify-basis', {expectedRules, contexts});
}
