#!/usr/bin/env node
// Core Kickoff Checkpoint Engine (CP1 -> CP2 -> CP3a -> CP3b -> CP4) with strict actor authority,
// SHA-256 parent-chain validation, motion-narrative verification, and surgical delta diffing.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {extractGameRuntimeArg, resolveKernelCliPython, withPythonImportHint} from './game-runtime.mjs';
import {analyzeMotionCurve, assertUnmixedCurveModes, normalizeCurveMode, verifyMotionNarrative} from './kickoff-knees.mjs';
import {ROLE_SELECTION_SCHEMA, writeRoleSelection} from './role-select.mjs';

export const MOTIONS_CATALOG_SCHEMA = 'agent-frc/kickoff-motions-catalog@1';
export const MOTION_SCOPE_SCHEMA = 'agent-frc/kickoff-motion-scope@1';
export const MOTION_NARRATIVES_SCHEMA = 'agent-frc/kickoff-motion-narratives@1';
export const ARCHETYPE_APPROVAL_SCHEMA = 'agent-frc/kickoff-archetype-approval@1';
export const CANDIDATE_POOL_SCHEMA = 'agent-frc/kickoff-candidate-pool@1';
export {ROLE_SELECTION_SCHEMA};

const PY_MOTIONS = fileURLToPath(new URL('./kickoff_motions.py', import.meta.url));
const VALID_ACTOR_KINDS = new Set(['students', 'mentor', 'agent-exploratory']);
const VALID_DISPOSITIONS = new Set(['analyze', 'defer', 'exclude']);
const PLACEHOLDER_WHO = /^(agent|ai|bot|llm|assistant|auto|placeholder|tbd|n\/a|none|unknown|agent-exploratory)$/i;
const CP_ORDER = ['CP1', 'CP2', 'CP3a', 'CP3b', 'CP4'];

const sha256Bytes = bytes => createHash('sha256').update(bytes).digest('hex');
const posix = p => p.split(path.sep).join('/');
const relPosix = (fromDir, targetAbs) => posix(path.relative(fromDir, targetAbs));

function pinFile(absFile, relativeToDir) {
  const resolved = path.resolve(absFile);
  const bytes = readFileSync(resolved);
  return {file: relPosix(relativeToDir, resolved), sha256: sha256Bytes(bytes)};
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function checkPin(baseDir, ref, label) {
  if (!ref || typeof ref !== 'object' || typeof ref.file !== 'string' || !/^[a-f0-9]{64}$/.test(ref.sha256 ?? '')) {
    return {ok: false, reason: `${label} is missing a valid {file, sha256} reference.`};
  }
  const abs = path.resolve(baseDir, ref.file);
  if (!existsSync(abs)) {
    return {ok: false, reason: `${label} file ${ref.file} does not exist.`};
  }
  const actual = sha256Bytes(readFileSync(abs));
  if (actual !== ref.sha256) {
    return {ok: false, stale: true, actual, expected: ref.sha256, abs, reason: `${label} digest mismatch (${ref.file} changed after receipt was signed).`};
  }
  return {ok: true, abs, sha256: actual};
}

export function validateActor({actorKind, who, exploratory = false} = {}) {
  const kind = String(actorKind ?? '').trim();
  if (!VALID_ACTOR_KINDS.has(kind)) {
    throw Error(`Invalid actor.kind "${kind}": expected "students", "mentor", or "agent-exploratory".`);
  }
  const cleanWho = typeof who === 'string' ? who.trim() : '';
  if (kind === 'agent-exploratory') {
    if (!exploratory) {
      throw Error('actor.kind "agent-exploratory" requires --exploratory.');
    }
    return {actor: {kind, who: cleanWho || 'agent-exploratory'}, status: 'exploratory'};
  }
  if (!cleanWho || PLACEHOLDER_WHO.test(cleanWho)) {
    throw Error(`actor.kind "${kind}" requires a non-empty --who naming the approving students or mentor (not an agent placeholder).`);
  }
  return {actor: {kind, who: cleanWho}, status: exploratory ? 'exploratory' : 'approved'};
}

export function writeMotionScope({
  outPath = 'kickoff/motion-scope.json',
  catalogFile,
  actorKind,
  who,
  exploratory = false,
  rationale,
  decisions = [],
  proposalCheckFiles = [],
} = {}) {
  if (!catalogFile) throw Error('writeMotionScope requires --catalog <file>.');
  if (!rationale || !String(rationale).trim()) throw Error('writeMotionScope requires non-empty --rationale.');
  if (!Array.isArray(decisions) || !decisions.length) throw Error('writeMotionScope requires at least one decision.');
  const {actor, status} = validateActor({actorKind, who, exploratory});
  const outAbs = path.resolve(outPath);
  const outDir = path.dirname(outAbs);
  const catAbs = path.resolve(catalogFile);
  const catDoc = readJson(catAbs);
  if (catDoc?.schema !== MOTIONS_CATALOG_SCHEMA) {
    throw Error(`Expected ${MOTIONS_CATALOG_SCHEMA} in ${catalogFile}.`);
  }
  const validMotionIds = new Set((catDoc.motions ?? []).map(m => m.id));
  const normalizedDecisions = decisions.map(d => {
    const motionId = String(d.motionId ?? '').trim();
    const disposition = String(d.disposition ?? '').trim();
    const reason = String(d.reason ?? '').trim();
    if (!motionId || (validMotionIds.size && !validMotionIds.has(motionId))) {
      throw Error(`Unknown motionId "${motionId}" not present in catalog ${catalogFile}.`);
    }
    if (!VALID_DISPOSITIONS.has(disposition)) {
      throw Error(`Invalid disposition "${disposition}" for "${motionId}": expected analyze, defer, or exclude.`);
    }
    if (!reason) throw Error(`Decision for "${motionId}" requires a non-empty reason.`);
    return {
      motionId,
      disposition,
      reason,
      ...(d.tweaks && typeof d.tweaks === 'object' ? {tweaks: d.tweaks} : {}),
    };
  });
  const proposalChecks = (proposalCheckFiles ?? []).map(item => {
    const file = typeof item === 'string' ? item : item.file;
    const pin = pinFile(file, outDir);
    return {...pin, ...(typeof item === 'object' && item.summary ? {summary: item.summary} : {})};
  });
  const doc = {
    schema: MOTION_SCOPE_SCHEMA,
    status,
    recordedAt: new Date().toISOString(),
    actor,
    catalog: pinFile(catAbs, outDir),
    rationale: String(rationale).trim(),
    decisions: normalizedDecisions,
    ...(proposalChecks.length ? {proposalChecks} : {}),
  };
  mkdirSync(outDir, {recursive: true});
  writeFileSync(outAbs, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  return {outPath: outAbs, document: doc};
}

export function writeMotionNarratives({
  outPath = 'kickoff/motion-narratives.json',
  motionScopeFile,
  studies = [],
  routineCombinations = [],
} = {}) {
  if (!motionScopeFile) throw Error('writeMotionNarratives requires --motion-scope <file>.');
  if (!Array.isArray(studies) || !studies.length) throw Error('writeMotionNarratives requires at least one study entry.');
  const outAbs = path.resolve(outPath);
  const outDir = path.dirname(outAbs);
  const scopeAbs = path.resolve(motionScopeFile);
  const scopeDoc = readJson(scopeAbs);
  if (scopeDoc?.schema !== MOTION_SCOPE_SCHEMA) {
    throw Error(`Expected ${MOTION_SCOPE_SCHEMA} in ${motionScopeFile}.`);
  }
  const normalizedStudies = studies.map(st => {
    const curves = (st.curves ?? []).map(c => {
      const resolvedMode = assertUnmixedCurveModes(c?.points, {curveId: c?.id ?? 'curve', declaredMode: c?.mode ?? null});
      if (c?.kneeValue !== undefined && Number.isInteger(c?.kneeIndex)) {
        const pts = Array.isArray(c.points) ? c.points : [];
        let kneeStatus = c.kneeStatus === 'flat_within_noise' || c.kneeStatus === 'resolved' ? c.kneeStatus : null;
        if (!kneeStatus) {
          const firstMean = pts.length ? Number(pts[0]?.meanPts ?? 0) : 0;
          const bestMean = pts.length ? Math.max(...pts.map(p => Number(p?.meanPts ?? 0))) : 0;
          const totalGain = bestMean - firstMean;
          const maxSe = Math.max(0, ...pts.map(p => Number(p?.sePts ?? 0)));
          kneeStatus = pts.length < 2 || totalGain <= 0 || (maxSe > 0 && totalGain <= Math.max(1.5 * maxSe, 1.5))
            ? 'flat_within_noise'
            : 'resolved';
        }
        let kneeBand = Array.isArray(c.kneeBand) && c.kneeBand.length === 2 ? c.kneeBand : undefined;
        if (!kneeBand && pts.length > 0 && c.kneeIndex >= 0 && c.kneeIndex < pts.length) {
          const loIdx = Math.max(0, c.kneeIndex - 1);
          const hiIdx = Math.min(pts.length - 1, c.kneeIndex + 1);
          const vals = [Number(pts[loIdx].value), Number(pts[c.kneeIndex].value), Number(pts[hiIdx].value)].filter(Number.isFinite);
          if (vals.length) kneeBand = [Math.min(...vals), Math.max(...vals)];
        }
        return {
          ...c,
          mode: resolvedMode,
          kneeStatus,
          ...(kneeBand ? {kneeBand} : {}),
        };
      }
      return analyzeMotionCurve({...c, mode: resolvedMode});
    });
    const evidenceFiles = (st.evidenceFiles ?? []).map(ef => {
      if (typeof ef === 'string') return pinFile(ef, outDir);
      if (ef?.file && /^[a-f0-9]{64}$/.test(ef.sha256 ?? '')) return ef;
      return pinFile(ef.file, outDir);
    });
    const entry = {
      motionId: String(st.motionId ?? '').trim(),
      title: String(st.title ?? st.motionId ?? '').trim(),
      evidenceFiles,
      ...(st.replayRunId ? {replayRunId: String(st.replayRunId)} : {}),
      curves,
      narrative: st.narrative,
    };
    const check = verifyMotionNarrative(entry);
    if (!check.ok) {
      throw Error(`Motion narrative verification failed for "${entry.motionId}": ${check.issues.join('; ')}`);
    }
    return entry;
  });
  const normRef = ref => {
    if (!ref) return undefined;
    if (typeof ref === 'string') {
      const abs = path.resolve(ref);
      return existsSync(abs) ? pinFile(abs, outDir) : ref;
    }
    if (ref?.file && /^[a-f0-9]{64}$/.test(ref.sha256 ?? '')) return ref;
    return undefined;
  };
  const normalizedCombos = (Array.isArray(routineCombinations) ? routineCombinations : []).map(rc => {
    const id = String(rc?.id ?? '').trim();
    if (!id) throw Error('Every routineCombination entry requires a non-empty id.');
    const totalSoloPts = Number(rc.totalSoloPts ?? rc.soloScorePts);
    if (!Number.isFinite(totalSoloPts)) {
      throw Error(`routineCombination "${id}" requires finite numeric totalSoloPts.`);
    }
    const rawEnd = rc.endgamePts ?? rc.climbPts;
    const endgamePts = rawEnd != null && Number.isFinite(Number(rawEnd)) ? Number(rawEnd) : undefined;
    const rawCycle = rc.cyclePts ?? rc.fuelPts;
    const cyclePts = rawCycle != null && Number.isFinite(Number(rawCycle))
      ? Number(rawCycle)
      : (endgamePts !== undefined ? totalSoloPts - endgamePts : undefined);
    const bankedOrFerriedCount = Number.isFinite(Number(rc.bankedOrFerriedCount))
      ? Number(rc.bankedOrFerriedCount)
      : (rc.bankedCount != null || rc.ferryCount != null
        ? Number(rc.bankedCount || 0) + Number(rc.ferryCount || 0)
        : undefined);
    const botPin = normRef(rc.bot);
    const behPin = normRef(rc.behavior);
    const rcMode = rc.mode != null && rc.mode !== '' ? normalizeCurveMode(rc.mode) : undefined;
    return {
      id,
      title: String(rc.title ?? id).trim(),
      ...(rcMode !== undefined ? {mode: rcMode} : {}),
      ...(botPin !== undefined ? {bot: botPin} : {}),
      ...(behPin !== undefined ? {behavior: behPin} : {}),
      ...(rc.routineSchedule && typeof rc.routineSchedule === 'object' ? {routineSchedule: rc.routineSchedule} : {}),
      totalSoloPts,
      ...(cyclePts !== undefined ? {cyclePts} : {}),
      ...(endgamePts !== undefined ? {endgamePts} : {}),
      ...(bankedOrFerriedCount !== undefined ? {bankedOrFerriedCount} : {}),
      ...(rc.timeBuckets && typeof rc.timeBuckets === 'object' ? {timeBuckets: rc.timeBuckets} : {}),
      ...(rc.bottleneckHint ? {bottleneckHint: String(rc.bottleneckHint)} : {}),
      ...(rc.replayRunId ? {replayRunId: String(rc.replayRunId)} : {}),
    };
  });
  const doc = {
    schema: MOTION_NARRATIVES_SCHEMA,
    upstreamMotionScope: pinFile(scopeAbs, outDir),
    studies: normalizedStudies,
    ...(normalizedCombos.length ? {routineCombinations: normalizedCombos} : {}),
  };
  mkdirSync(outDir, {recursive: true});
  writeFileSync(outAbs, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  return {outPath: outAbs, document: doc};
}

function applyArchetypeTweaks(archetypes, tweaks = []) {
  if (!tweaks.length) return archetypes;
  const cloned = archetypes.map(a => ({
    ...a,
    headline: a.headline ? {...a.headline} : {},
    studentTweaks: Array.isArray(a.studentTweaks) ? [...a.studentTweaks] : [],
  }));
  for (const raw of tweaks) {
    const m = /^([^:]+):([^=]+)=(.+)$/.exec(String(raw).trim());
    if (!m) throw Error(`Invalid --tweak "${raw}": expected <archetype-id>:<param>=<value>.`);
    const [, archId, param, rawVal] = m;
    const target = cloned.find(a => a.id === archId);
    if (!target) throw Error(`--tweak references unknown archetype "${archId}".`);
    const numVal = Number(rawVal);
    target.headline[param] = Number.isFinite(numVal) ? numVal : rawVal;
    target.studentTweaks.push(`${param}=${rawVal}`);
  }
  return cloned;
}

export function writeArchetypeApproval({
  outPath = 'kickoff/archetype-approval.json',
  motionScopeFile,
  motionNarrativesFile,
  actorKind,
  who,
  exploratory = false,
  rationale,
  archetypes = [],
  tweaks = [],
} = {}) {
  if (!motionScopeFile) throw Error('writeArchetypeApproval requires --motion-scope <file>.');
  if (!motionNarrativesFile) throw Error('writeArchetypeApproval requires --motion-narratives <file>.');
  if (!rationale || !String(rationale).trim()) throw Error('writeArchetypeApproval requires non-empty --rationale.');
  if (!Array.isArray(archetypes) || !archetypes.length) throw Error('writeArchetypeApproval requires at least one archetype.');
  const {actor, status} = validateActor({actorKind, who, exploratory});
  const outAbs = path.resolve(outPath);
  const outDir = path.dirname(outAbs);
  const scopeAbs = path.resolve(motionScopeFile);
  const narAbs = path.resolve(motionNarrativesFile);
  const narDoc = readJson(narAbs);
  if (narDoc?.schema !== MOTION_NARRATIVES_SCHEMA) {
    throw Error(`Expected ${MOTION_NARRATIVES_SCHEMA} in ${motionNarrativesFile}.`);
  }
  for (const st of narDoc.studies ?? []) {
    const v = verifyMotionNarrative(st);
    if (!v.ok) throw Error(`Upstream motion narrative invalid for "${st.motionId}": ${v.issues.join('; ')}`);
  }

  const tweaked = applyArchetypeTweaks(archetypes, tweaks);
  const normalizedArchetypes = tweaked.map(a => {
    const botPin = typeof a.bot === 'string' ? pinFile(a.bot, outDir) : (a.bot?.sha256 ? a.bot : pinFile(a.bot.file, outDir));
    const behPin = typeof a.behavior === 'string' ? pinFile(a.behavior, outDir) : (a.behavior?.sha256 ? a.behavior : pinFile(a.behavior.file, outDir));
    return {
      id: String(a.id).trim(),
      name: String(a.name ?? a.id).trim(),
      roleSummary: String(a.roleSummary ?? '').trim(),
      bot: botPin,
      behavior: behPin,
      driverTier: String(a.driverTier ?? 'veteran'),
      headline: a.headline ?? {},
      kneeCitations: Array.isArray(a.kneeCitations) ? a.kneeCitations : [],
      ...(Number.isFinite(a.soloScorePts) ? {soloScorePts: a.soloScorePts} : {}),
      ...(a.replayRunId ? {replayRunId: a.replayRunId} : {}),
      ...(Array.isArray(a.studentTweaks) && a.studentTweaks.length ? {studentTweaks: a.studentTweaks} : {}),
    };
  });

  const doc = {
    schema: ARCHETYPE_APPROVAL_SCHEMA,
    status,
    recordedAt: new Date().toISOString(),
    actor,
    upstreamMotionScope: pinFile(scopeAbs, outDir),
    motionNarratives: pinFile(narAbs, outDir),
    rationale: String(rationale).trim(),
    archetypes: normalizedArchetypes,
  };
  mkdirSync(outDir, {recursive: true});
  writeFileSync(outAbs, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  return {outPath: outAbs, document: doc};
}

export function writeCandidatePool({
  outPath = 'kickoff/candidate-pool.json',
  roleSelectionFile,
  actorKind,
  who,
  exploratory = false,
  rationale,
  candidates = [],
} = {}) {
  if (!roleSelectionFile) throw Error('writeCandidatePool requires --role-selection <file>.');
  if (!rationale || !String(rationale).trim()) throw Error('writeCandidatePool requires non-empty --rationale.');
  if (!Array.isArray(candidates) || !candidates.length) throw Error('writeCandidatePool requires at least one candidate.');
  const {actor, status} = validateActor({actorKind, who, exploratory});
  const outAbs = path.resolve(outPath);
  const outDir = path.dirname(outAbs);
  const roleAbs = path.resolve(roleSelectionFile);
  const roleDoc = readJson(roleAbs);
  if (roleDoc?.schema !== ROLE_SELECTION_SCHEMA) {
    throw Error(`Expected ${ROLE_SELECTION_SCHEMA} in ${roleSelectionFile}.`);
  }
  const normalizedCandidates = candidates.map(c => {
    const conceptPin = typeof c.concept === 'string'
      ? pinFile(c.concept, outDir)
      : (c.concept?.sha256 ? c.concept : pinFile(c.concept.file, outDir));
    let checkReceipt;
    if (c.checkReceipt) {
      const crFile = typeof c.checkReceipt === 'string' ? c.checkReceipt : c.checkReceipt.file;
      const pin = c.checkReceipt?.sha256 ? {file: c.checkReceipt.file, sha256: c.checkReceipt.sha256} : pinFile(crFile, outDir);
      checkReceipt = {...pin, feasible: Boolean(c.checkReceipt?.feasible ?? true)};
    }
    return {
      id: String(c.id).trim(),
      name: String(c.name ?? c.id).trim(),
      concept: conceptPin,
      ...(checkReceipt ? {checkReceipt} : {}),
      betsOn: String(c.betsOn ?? '').trim(),
      givesUp: String(c.givesUp ?? '').trim(),
      ...(Array.isArray(c.kneeCitations) && c.kneeCitations.length ? {kneeCitations: c.kneeCitations} : {}),
    };
  });
  const doc = {
    schema: CANDIDATE_POOL_SCHEMA,
    status,
    recordedAt: new Date().toISOString(),
    actor,
    upstreamRoleSelection: pinFile(roleAbs, outDir),
    rationale: String(rationale).trim(),
    candidates: normalizedCandidates,
  };
  mkdirSync(outDir, {recursive: true});
  writeFileSync(outAbs, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  return {outPath: outAbs, document: doc};
}

export function discoverKickoffDir(startPath) {
  if (!startPath) return null;
  const resolved = path.resolve(startPath);
  const startDir = existsSync(resolved) && readDirSafe(resolved) ? resolved : path.dirname(resolved);
  const candidates = [
    startDir,
    path.join(startDir, 'kickoff'),
    path.join(path.dirname(startDir), 'kickoff'),
    path.join(path.dirname(path.dirname(startDir)), 'kickoff'),
  ];
  for (const dir of candidates) {
    if (
      existsSync(path.join(dir, 'motion-scope.json')) ||
      existsSync(path.join(dir, 'archetype-approval.json')) ||
      existsSync(path.join(dir, 'candidate-pool.json'))
    ) {
      return dir;
    }
  }
  return null;
}

function readDirSafe(p) {
  try {
    readFileSync(p);
    return false;
  } catch (e) {
    return e?.code === 'EISDIR';
  }
}

export function validateCheckpointChain({
  dir,
  upTo = 'CP3b',
  allowExploratory = false,
  candidateConcepts = null,
  archetypesPath = null,
  roleSelectionPath = null,
  candidatePoolPath = null,
} = {}) {
  const maxIdx = CP_ORDER.indexOf(upTo);
  if (maxIdx < 0) throw Error(`Invalid upTo checkpoint "${upTo}": expected one of ${CP_ORDER.join(', ')}.`);
  const baseDir = path.resolve(dir ?? 'kickoff');
  const issues = [];
  const exploratoryCheckpoints = [];
  const staleCheckpoints = [];
  const checkpoints = {};

  const checkStatusAndActor = (cpId, doc) => {
    const isExp = doc.status === 'exploratory' || doc.status === 'provisional' || doc.actor?.kind === 'agent-exploratory';
    if (isExp) {
      exploratoryCheckpoints.push(cpId);
      if (!allowExploratory) {
        issues.push(`${cpId} is "${doc.status}" (actor: ${doc.actor?.kind ?? 'unspecified'}); student/mentor approval is required.`);
      }
    }
    if (doc.actor) {
      try {
        validateActor({actorKind: doc.actor.kind, who: doc.actor.who, exploratory: isExp});
      } catch (err) {
        issues.push(`${cpId} actor authority error: ${err.message}`);
      }
    }
  };

  // CP1: motion-scope.json
  const cp1Path = path.join(baseDir, 'motion-scope.json');
  let cp1Doc = null;
  if (!existsSync(cp1Path)) {
    issues.push(`CP1 missing: ${cp1Path}`);
  } else {
    cp1Doc = readJson(cp1Path);
    if (cp1Doc.schema !== MOTION_SCOPE_SCHEMA) issues.push(`CP1 invalid schema: ${cp1Doc.schema}`);
    checkStatusAndActor('CP1', cp1Doc);
    const catPin = checkPin(path.dirname(cp1Path), cp1Doc.catalog, 'CP1 catalog');
    if (!catPin.ok) {
      issues.push(catPin.reason);
      if (catPin.stale) staleCheckpoints.push('CP1');
    }
    checkpoints.CP1 = {file: cp1Path, sha256: sha256Bytes(readFileSync(cp1Path)), status: cp1Doc.status, actor: cp1Doc.actor ?? null};
  }

  // CP2: motion-narratives.json + archetype-approval.json
  if (maxIdx >= 1) {
    const narPath = path.join(baseDir, 'motion-narratives.json');
    if (!existsSync(narPath)) {
      issues.push(`CP2 evidence missing: ${narPath}`);
    } else {
      const narDoc = readJson(narPath);
      if (narDoc.schema !== MOTION_NARRATIVES_SCHEMA) issues.push(`CP2 narratives invalid schema: ${narDoc.schema}`);
      const upScope = checkPin(path.dirname(narPath), narDoc.upstreamMotionScope, 'motion-narratives upstreamMotionScope');
      if (!upScope.ok) {
        issues.push(upScope.reason);
        if (upScope.stale) staleCheckpoints.push('CP2');
      }
      for (const st of narDoc.studies ?? []) {
        const v = verifyMotionNarrative(st);
        if (!v.ok) issues.push(`CP2 narrative verification failed (${st.motionId}): ${v.issues.join('; ')}`);
      }
    }

    const cp2Path = archetypesPath ? path.resolve(archetypesPath) : path.join(baseDir, 'archetype-approval.json');
    if (!existsSync(cp2Path)) {
      issues.push(`CP2 missing: ${cp2Path}`);
    } else {
      const cp2Doc = readJson(cp2Path);
      if (cp2Doc.schema !== ARCHETYPE_APPROVAL_SCHEMA) issues.push(`CP2 invalid schema: ${cp2Doc.schema}`);
      checkStatusAndActor('CP2', cp2Doc);
      const upScope = checkPin(path.dirname(cp2Path), cp2Doc.upstreamMotionScope, 'CP2 upstreamMotionScope');
      if (!upScope.ok) {
        issues.push(upScope.reason);
        if (upScope.stale && !staleCheckpoints.includes('CP2')) staleCheckpoints.push('CP2');
      }
      const upNar = checkPin(path.dirname(cp2Path), cp2Doc.motionNarratives, 'CP2 motionNarratives');
      if (!upNar.ok) {
        issues.push(upNar.reason);
        if (upNar.stale && !staleCheckpoints.includes('CP2')) staleCheckpoints.push('CP2');
      }
      checkpoints.CP2 = {file: cp2Path, sha256: sha256Bytes(readFileSync(cp2Path)), status: cp2Doc.status, actor: cp2Doc.actor ?? null};
    }
  }

  // CP3a: role-selection.json
  if (maxIdx >= 2) {
    const cp3aPath = roleSelectionPath ? path.resolve(roleSelectionPath) : path.join(baseDir, 'role-selection.json');
    if (!existsSync(cp3aPath)) {
      issues.push(`CP3a missing: ${cp3aPath}`);
    } else {
      const cp3aDoc = readJson(cp3aPath);
      if (cp3aDoc.schema !== ROLE_SELECTION_SCHEMA) issues.push(`CP3a invalid schema: ${cp3aDoc.schema}`);
      checkStatusAndActor('CP3a', cp3aDoc);
      if (cp3aDoc.upstreamArchetypeApproval) {
        const upArch = checkPin(path.dirname(cp3aPath), cp3aDoc.upstreamArchetypeApproval, 'CP3a upstreamArchetypeApproval');
        if (!upArch.ok) {
          issues.push(upArch.reason);
          if (upArch.stale) staleCheckpoints.push('CP3a');
        }
      }
      checkpoints.CP3a = {file: cp3aPath, sha256: sha256Bytes(readFileSync(cp3aPath)), status: cp3aDoc.status, actor: cp3aDoc.actor ?? null};
    }
  }

  // CP3b: candidate-pool.json
  if (maxIdx >= 3) {
    const cp3bPath = candidatePoolPath ? path.resolve(candidatePoolPath) : path.join(baseDir, 'candidate-pool.json');
    if (!existsSync(cp3bPath)) {
      issues.push(`CP3b missing: ${cp3bPath}`);
    } else {
      const cp3bDoc = readJson(cp3bPath);
      if (cp3bDoc.schema !== CANDIDATE_POOL_SCHEMA) issues.push(`CP3b invalid schema: ${cp3bDoc.schema}`);
      checkStatusAndActor('CP3b', cp3bDoc);
      const upRole = checkPin(path.dirname(cp3bPath), cp3bDoc.upstreamRoleSelection, 'CP3b upstreamRoleSelection');
      if (!upRole.ok) {
        issues.push(upRole.reason);
        if (upRole.stale) staleCheckpoints.push('CP3b');
      }
      const poolDigests = new Map();
      for (const c of cp3bDoc.candidates ?? []) {
        const cPin = checkPin(path.dirname(cp3bPath), c.concept, `CP3b candidate "${c.id}" concept`);
        if (!cPin.ok) {
          issues.push(cPin.reason);
          if (cPin.stale && !staleCheckpoints.includes('CP3b')) staleCheckpoints.push('CP3b');
        } else {
          poolDigests.set(c.id, cPin.sha256);
        }
      }
      if (Array.isArray(candidateConcepts) && candidateConcepts.length) {
        const validShas = new Set(poolDigests.values());
        for (const cc of candidateConcepts) {
          if (!validShas.has(cc.sha256)) {
            issues.push(`Study candidate "${cc.role ?? cc.id}" concept digest ${cc.sha256} is not approved in CP3b candidate-pool.json.`);
            if (!staleCheckpoints.includes('CP3b')) staleCheckpoints.push('CP3b');
          }
        }
      }
      checkpoints.CP3b = {file: cp3bPath, sha256: sha256Bytes(readFileSync(cp3bPath)), status: cp3bDoc.status, actor: cp3bDoc.actor ?? null};
    }
  }

  const ok = issues.length === 0;
  const status = !ok
    ? (staleCheckpoints.length ? 'stale' : 'blocked')
    : (exploratoryCheckpoints.length ? 'exploratory' : 'approved');
  return {ok, status, checkpoints, issues, exploratoryCheckpoints, staleCheckpoints};
}

export function computeCheckpointDelta({dir = 'kickoff'} = {}) {
  const baseDir = path.resolve(dir);
  const changedCheckpoints = [];
  const staleCheckpoints = [];
  const deltaActions = [];

  const cp1Path = path.join(baseDir, 'motion-scope.json');
  const narPath = path.join(baseDir, 'motion-narratives.json');
  const cp2Path = path.join(baseDir, 'archetype-approval.json');
  const cp3aPath = path.join(baseDir, 'role-selection.json');
  const cp3bPath = path.join(baseDir, 'candidate-pool.json');
  const cp4Path = path.join(baseDir, 'concept-selection.json');

  const markChanged = id => { if (!changedCheckpoints.includes(id)) changedCheckpoints.push(id); };
  const markStale = id => { if (!staleCheckpoints.includes(id)) staleCheckpoints.push(id); };

  const exists = {
    CP1: existsSync(cp1Path),
    narratives: existsSync(narPath),
    CP2: existsSync(cp2Path),
    CP3a: existsSync(cp3aPath),
    CP3b: existsSync(cp3bPath),
    CP4: existsSync(cp4Path),
  };

  if (exists.CP1) {
    const doc = readJson(cp1Path);
    const pin = checkPin(path.dirname(cp1Path), doc.catalog, 'CP1 catalog');
    if (!pin.ok && pin.stale) {
      markChanged('catalog');
      markStale('CP1');
    }
  }
  if (exists.narratives) {
    const doc = readJson(narPath);
    const pin = checkPin(path.dirname(narPath), doc.upstreamMotionScope, 'motion-narratives upstreamMotionScope');
    if ((!pin.ok && pin.stale) || staleCheckpoints.includes('CP1')) {
      if (!pin.ok && pin.stale) markChanged('CP1');
      markStale('CP2');
    }
  }
  if (exists.CP2) {
    const doc = readJson(cp2Path);
    const p1 = checkPin(path.dirname(cp2Path), doc.upstreamMotionScope, 'CP2 upstreamMotionScope');
    const p2 = checkPin(path.dirname(cp2Path), doc.motionNarratives, 'CP2 motionNarratives');
    if (!p1.ok && p1.stale) markChanged('CP1');
    if (!p2.ok && p2.stale) markChanged('motion-narratives');
    if ((!p1.ok && p1.stale) || (!p2.ok && p2.stale) || staleCheckpoints.includes('CP1')) {
      markStale('CP2');
    }
  }
  if (exists.CP3a) {
    const doc = readJson(cp3aPath);
    if (doc.upstreamArchetypeApproval) {
      const pin = checkPin(path.dirname(cp3aPath), doc.upstreamArchetypeApproval, 'CP3a upstreamArchetypeApproval');
      if (!pin.ok && pin.stale) markChanged('CP2');
      if ((!pin.ok && pin.stale) || staleCheckpoints.includes('CP2')) markStale('CP3a');
    } else if (staleCheckpoints.includes('CP2')) {
      markStale('CP3a');
    }
  }
  if (exists.CP3b) {
    const doc = readJson(cp3bPath);
    const pin = checkPin(path.dirname(cp3bPath), doc.upstreamRoleSelection, 'CP3b upstreamRoleSelection');
    if (!pin.ok && pin.stale) markChanged('CP3a');
    const conceptStale = (doc.candidates ?? []).some(c => {
      const cp = checkPin(path.dirname(cp3bPath), c.concept, `CP3b candidate ${c.id}`);
      return !cp.ok && cp.stale;
    });
    if (conceptStale) markChanged('CP3b-concepts');
    if ((!pin.ok && pin.stale) || conceptStale || staleCheckpoints.includes('CP3a')) markStale('CP3b');
  }
  if (exists.CP4) {
    if (staleCheckpoints.includes('CP3b')) markStale('CP4');
  }

  const actionFor = {
    CP1: 'Re-approve CP1 motion scope: kickoff:checkpoint motions',
    CP2: 'Re-run affected motion narratives & re-approve CP2 archetypes: kickoff:checkpoint narratives && kickoff:checkpoint archetypes',
    CP3a: 'Re-run meta:discover & re-approve CP3a role selection: meta:discover && role:select',
    CP3b: 'Re-approve CP3b candidate pool: kickoff:checkpoint candidates',
    CP4: 'Re-run concept:study & re-approve CP4 concept selection: concept:study && concept:select',
  };
  for (const cp of CP_ORDER) {
    if (staleCheckpoints.includes(cp)) deltaActions.push(actionFor[cp]);
  }

  const anyExploratory = ['CP1', 'CP2', 'CP3a', 'CP3b'].some(id => {
    const p = {CP1: cp1Path, CP2: cp2Path, CP3a: cp3aPath, CP3b: cp3bPath}[id];
    if (!existsSync(p)) return false;
    const d = readJson(p);
    return d.status === 'exploratory' || d.status === 'provisional' || d.actor?.kind === 'agent-exploratory';
  });

  const status = staleCheckpoints.length
    ? 'stale'
    : (!exists.CP1 ? 'incomplete' : (anyExploratory ? 'exploratory' : 'clean'));
  const diffNarrative = staleCheckpoints.length
    ? `Upstream change in [${changedCheckpoints.join(', ')}] invalidated downstream checkpoint(s): ${staleCheckpoints.join(' -> ')}. Run ${deltaActions.length} surgical delta step(s) to re-sync.`
    : (status === 'incomplete'
      ? 'No CP1 motion-scope.json recorded yet.'
      : (status === 'exploratory'
        ? 'All parent SHA-256 links are current, but one or more checkpoints are exploratory and require student/mentor sign-off before CP4.'
        : 'All recorded checkpoint SHA-256 parent links are clean and current.'));

  return {status, changedCheckpoints, staleCheckpoints, deltaActions, diffNarrative};
}

function runCatalogCli(args) {
  const {gameRuntime, forwardedArgs} = extractGameRuntimeArg(args);
  const exe = resolveKernelCliPython({gameRuntime});
  const res = withPythonImportHint(
    spawnSync(exe, ['-B', PY_MOTIONS, ...forwardedArgs], {encoding: 'utf8', windowsHide: true}),
    exe,
  );
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  return res.status ?? 1;
}

const USAGE = `Usage: node scripts/kickoff-checkpoints.mjs <catalog|motions|narratives|archetypes|role|candidates|status> [options]`;

export function main(argv = process.argv.slice(2)) {
  const [sub, ...rest] = argv;
  if (!sub || sub === '--help' || sub === '-h') {
    console.log(USAGE);
    return 0;
  }
  try {
    if (sub === 'catalog') return runCatalogCli(rest);

    if (sub === 'motions') {
      const opts = {outPath: 'kickoff/motion-scope.json', exploratory: false, proposalCheckFiles: []};
      let decisionsFile = null;
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--catalog') opts.catalogFile = rest[++i];
        else if (a === '--actor-kind') opts.actorKind = rest[++i];
        else if (a === '--who') opts.who = rest[++i];
        else if (a === '--exploratory') opts.exploratory = true;
        else if (a === '--rationale') opts.rationale = rest[++i];
        else if (a === '--decisions' || a === '--input') decisionsFile = rest[++i];
        else if (a === '--proposal-check') opts.proposalCheckFiles.push(rest[++i]);
        else if (a === '--out') opts.outPath = rest[++i];
        else throw Error('Unknown argument: ' + a);
      }
      if (!decisionsFile) throw Error('motions requires --decisions <json-file>.');
      opts.decisions = readJson(path.resolve(decisionsFile));
      const {outPath, document} = writeMotionScope(opts);
      console.log(JSON.stringify({outPath, schema: document.schema, status: document.status, decisions: document.decisions.length}, null, 2));
      return 0;
    }

    if (sub === 'narratives') {
      const opts = {outPath: 'kickoff/motion-narratives.json', routineCombinations: []};
      let studiesFile = null;
      let combosFile = null;
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--motion-scope') opts.motionScopeFile = rest[++i];
        else if (a === '--studies' || a === '--input') studiesFile = rest[++i];
        else if (a === '--combinations') combosFile = rest[++i];
        else if (a === '--out') opts.outPath = rest[++i];
        else throw Error('Unknown argument: ' + a);
      }
      if (!studiesFile) throw Error('narratives requires --studies <json-file>.');
      const loadedStudies = readJson(path.resolve(studiesFile));
      if (loadedStudies && !Array.isArray(loadedStudies) && Array.isArray(loadedStudies.studies)) {
        opts.studies = loadedStudies.studies;
        if (Array.isArray(loadedStudies.routineCombinations)) opts.routineCombinations = loadedStudies.routineCombinations;
      } else {
        opts.studies = loadedStudies;
      }
      if (combosFile) {
        const loadedCombos = readJson(path.resolve(combosFile));
        opts.routineCombinations = Array.isArray(loadedCombos)
          ? loadedCombos
          : (Array.isArray(loadedCombos?.combinations) ? loadedCombos.combinations : (Array.isArray(loadedCombos?.routineCombinations) ? loadedCombos.routineCombinations : []));
      }
      const {outPath, document} = writeMotionNarratives(opts);
      console.log(JSON.stringify({
        outPath,
        schema: document.schema,
        studies: document.studies.length,
        ...(document.routineCombinations ? {routineCombinations: document.routineCombinations.length} : {}),
      }, null, 2));
      return 0;
    }

    if (sub === 'archetypes') {
      const opts = {outPath: 'kickoff/archetype-approval.json', exploratory: false, tweaks: []};
      let archetypesFile = null;
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--motion-scope') opts.motionScopeFile = rest[++i];
        else if (a === '--motion-narratives') opts.motionNarrativesFile = rest[++i];
        else if (a === '--actor-kind') opts.actorKind = rest[++i];
        else if (a === '--who') opts.who = rest[++i];
        else if (a === '--exploratory') opts.exploratory = true;
        else if (a === '--rationale') opts.rationale = rest[++i];
        else if (a === '--archetypes' || a === '--input') archetypesFile = rest[++i];
        else if (a === '--tweak') opts.tweaks.push(rest[++i]);
        else if (a === '--out') opts.outPath = rest[++i];
        else throw Error('Unknown argument: ' + a);
      }
      if (!archetypesFile) throw Error('archetypes requires --archetypes <json-file>.');
      opts.archetypes = readJson(path.resolve(archetypesFile));
      const {outPath, document} = writeArchetypeApproval(opts);
      console.log(JSON.stringify({outPath, schema: document.schema, status: document.status, archetypes: document.archetypes.length}, null, 2));
      return 0;
    }

    if (sub === 'role') {
      const opts = {evidenceFiles: [], outPath: 'kickoff/role-selection.json', provisional: false, exploratory: false};
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--role') opts.role = rest[++i];
        else if (a === '--title') opts.title = rest[++i];
        else if (a === '--rationale') opts.rationale = rest[++i];
        else if (a === '--evidence') opts.evidenceFiles.push(rest[++i]);
        else if (a === '--out') opts.outPath = rest[++i];
        else if (a === '--season') opts.season = rest[++i];
        else if (a === '--recorded-by') opts.recordedBy = rest[++i];
        else if (a === '--provisional') opts.provisional = true;
        else if (a === '--exploratory') opts.exploratory = true;
        else if (a === '--actor-kind') opts.actorKind = rest[++i];
        else if (a === '--who') opts.who = rest[++i];
        else if (a === '--archetypes') opts.archetypesFile = rest[++i];
        else if (a === '--fallback-role') opts.fallbackRole = rest[++i];
        else if (a === '--pattern-narrative') opts.patternNarrative = rest[++i];
        else throw Error('Unknown argument: ' + a);
      }
      const {outPath, document} = writeRoleSelection(opts);
      console.log(JSON.stringify({outPath, schema: document.schema, role: document.role, status: document.status}, null, 2));
      return 0;
    }

    if (sub === 'candidates') {
      const opts = {outPath: 'kickoff/candidate-pool.json', exploratory: false};
      let candidatesFile = null;
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--role-selection') opts.roleSelectionFile = rest[++i];
        else if (a === '--actor-kind') opts.actorKind = rest[++i];
        else if (a === '--who') opts.who = rest[++i];
        else if (a === '--exploratory') opts.exploratory = true;
        else if (a === '--rationale') opts.rationale = rest[++i];
        else if (a === '--candidates' || a === '--input') candidatesFile = rest[++i];
        else if (a === '--out') opts.outPath = rest[++i];
        else throw Error('Unknown argument: ' + a);
      }
      if (!candidatesFile) throw Error('candidates requires --candidates <json-file>.');
      opts.candidates = readJson(path.resolve(candidatesFile));
      const {outPath, document} = writeCandidatePool(opts);
      console.log(JSON.stringify({outPath, schema: document.schema, status: document.status, candidates: document.candidates.length}, null, 2));
      return 0;
    }

    if (sub === 'status') {
      let dir = 'kickoff';
      let diff = false;
      let upTo = 'CP3b';
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--dir') dir = rest[++i];
        else if (a === '--diff') diff = true;
        else if (a === '--up-to') upTo = rest[++i];
        else throw Error('Unknown argument: ' + a);
      }
      if (diff) {
        console.log(JSON.stringify(computeCheckpointDelta({dir}), null, 2));
        return 0;
      }
      const result = validateCheckpointChain({dir, upTo, allowExploratory: true});
      console.log(JSON.stringify(result, null, 2));
      return result.ok ? 0 : 1;
    }

    throw Error(`Unknown subcommand "${sub}". ${USAGE}`);
  } catch (err) {
    console.error('kickoff-checkpoints: ' + err.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
