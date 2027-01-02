#!/usr/bin/env node
// Core Kickoff Checkpoint Engine (CP1 -> CP2 -> CP3a -> CP3b -> CP4) with strict actor authority,
// SHA-256 parent-chain validation, motion-narrative verification, and surgical delta diffing.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {fromSI} from './concept-bot.mjs';
import {extractGameRuntimeArg, resolveGameRuntime, resolveKernelCliPython, withPythonImportHint} from './game-runtime.mjs';
import {installSeasonPacks, runKernelPythonWithAutoSeason} from './prepare-game-runtime.mjs';
import {buildRulesShowcase} from './rules-showcase.mjs';
import {hasHardIncompatibility, runSeasonCompatibility} from './season-compatibility.mjs';
import {analyzeMotionCurve, assertUnmixedCurveModes, normalizeCurveMode, verifyMotionNarrative} from './kickoff-knees.mjs';
import {checkPin, posix, readJson, sha256 as sha256Bytes} from './lib/io-utils.mjs';
import {ROLE_SELECTION_SCHEMA, writeRoleSelection} from './role-select.mjs';
import {classifyConceptSignatureTraits, deriveParetoSignaturesFromNarratives, evaluateCombinationCoverage} from './concept-coverage.mjs';

export const MOTIONS_CATALOG_SCHEMA = 'agent-frc/kickoff-motions-catalog@1';
export const MOTION_SCOPE_SCHEMA = 'agent-frc/kickoff-motion-scope@1';
export const MOTION_NARRATIVES_SCHEMA = 'agent-frc/kickoff-motion-narratives@1';
export const ROUTINE_COMBINATIONS_SCHEMA = 'agent-frc/cp2-routine-combinations@1';
export const ARCHETYPE_APPROVAL_SCHEMA = 'agent-frc/kickoff-archetype-approval@1';
export const CANDIDATE_POOL_SCHEMA = 'agent-frc/kickoff-candidate-pool@1';
export {ROLE_SELECTION_SCHEMA};

const PY_MOTIONS = fileURLToPath(new URL('./kickoff_motions.py', import.meta.url));
const PY_COMBINE_ROUTINES = fileURLToPath(new URL('./combine_routines.py', import.meta.url));
const VALID_ACTOR_KINDS = new Set(['students', 'mentor', 'agent-exploratory']);
const VALID_DISPOSITIONS = new Set(['analyze', 'defer', 'exclude']);
const PLACEHOLDER_WHO = /^(agent|ai|bot|llm|assistant|auto|placeholder|tbd|n\/a|none|unknown|agent-exploratory)$/i;
const CP_ORDER = ['CP1', 'CP2', 'CP3a', 'CP3b', 'CP4'];

const relPosix = (fromDir, targetAbs) => posix(path.relative(fromDir, targetAbs));

function pinFile(absFile, relativeToDir) {
  const resolved = path.resolve(absFile);
  const bytes = readFileSync(resolved);
  return {file: relPosix(relativeToDir, resolved), sha256: sha256Bytes(bytes)};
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

function countNonAutoAnalyzeMotions(scopeDoc, scopeDir) {
  const decisions = Array.isArray(scopeDoc?.decisions) ? scopeDoc.decisions : [];
  const analyzeIds = decisions
    .filter(d => d && d.disposition === 'analyze' && typeof d.motionId === 'string' && d.motionId.trim())
    .map(d => d.motionId.trim());
  if (!analyzeIds.length) return 0;
  let catById = null;
  if (scopeDoc?.catalog?.file && scopeDir) {
    const catAbs = path.isAbsolute(scopeDoc.catalog.file)
      ? path.resolve(scopeDoc.catalog.file)
      : path.resolve(scopeDir, scopeDoc.catalog.file);
    if (existsSync(catAbs)) {
      try {
        const catDoc = readJson(catAbs);
        catById = new Map((catDoc.motions ?? []).filter(m => m?.id).map(m => [String(m.id), m]));
      } catch {
        catById = null;
      }
    }
  }
  return analyzeIds.filter(mid => {
    const m = catById?.get(mid);
    if (m && typeof m.period === 'string') return m.period.trim().toLowerCase() !== 'auto';
    return !/\bauto\b/i.test(mid);
  }).length;
}

export function writeMotionNarratives({
  outPath = 'kickoff/motion-narratives.json',
  motionScopeFile,
  studies = [],
  routineCombinations = [],
  routineCombinationsDoc = null,
  routineCombinationDiscovery = null,
  requireCombinations = false,
  allowManualCombinations = null,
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
  const rawCombosSource = (routineCombinationsDoc?.schema === ROUTINE_COMBINATIONS_SCHEMA && Array.isArray(routineCombinationsDoc.combinations))
    ? routineCombinationsDoc.combinations
    : (Array.isArray(routineCombinations) ? routineCombinations : []);
  const normalizedCombos = rawCombosSource.map(rc => {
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
      ...(rc.capabilitySignature && typeof rc.capabilitySignature === 'object' ? {capabilitySignature: rc.capabilitySignature} : {}),
      ...(typeof rc.paretoUndominated === 'boolean' ? {paretoUndominated: rc.paretoUndominated} : {}),
      ...(Number.isFinite(Number(rc.featureCount)) ? {featureCount: Number(rc.featureCount)} : {}),
      ...(typeof rc.lowClearance === 'boolean' ? {lowClearance: rc.lowClearance} : {}),
    };
  });
  let resolvedDiscovery = null;
  if (routineCombinationsDoc?.schema === ROUTINE_COMBINATIONS_SCHEMA) {
    resolvedDiscovery = {
      autoDiscovered: Boolean(routineCombinationsDoc.autoDiscovered),
      enumeratedCount: Number(routineCombinationsDoc.enumeratedCount ?? 0),
      feasibleCount: Number(routineCombinationsDoc.feasibleCount ?? 0),
      confirmedCount: Number(routineCombinationsDoc.confirmedCount ?? normalizedCombos.length),
      confirmedMode: routineCombinationsDoc.confirmedMode ? normalizeCurveMode(routineCombinationsDoc.confirmedMode) : 'kinematic',
      paretoCapabilitySignatures: Array.isArray(routineCombinationsDoc.paretoCapabilitySignatures)
        ? routineCombinationsDoc.paretoCapabilitySignatures
        : [],
    };
  } else if (routineCombinationDiscovery && typeof routineCombinationDiscovery === 'object') {
    resolvedDiscovery = {...routineCombinationDiscovery};
  }
  const cleanManualOverride = typeof allowManualCombinations === 'string' ? allowManualCombinations.trim() : '';
  let manualCombinationsOverride = null;
  if (requireCombinations && (normalizedCombos.length === 0 || resolvedDiscovery?.autoDiscovered !== true)) {
    if (!cleanManualOverride) {
      throw Error(
        'CP2 motion-scope has >= 2 non-auto "analyze" motions, so motion-narratives.json requires auto-discovered ' +
        'routine combinations (agent-frc/cp2-routine-combinations@1 with autoDiscovered: true). ' +
        'Run `kickoff:combine-routines` and pass `--combinations kickoff/cp2-routine-combinations.json`, ' +
        'or pass `--allow-manual-combinations "<reason>"` to explicitly override.',
      );
    }
    manualCombinationsOverride = {reason: cleanManualOverride, recordedAt: new Date().toISOString()};
  }
  const doc = {
    schema: MOTION_NARRATIVES_SCHEMA,
    upstreamMotionScope: pinFile(scopeAbs, outDir),
    studies: normalizedStudies,
    ...(normalizedCombos.length ? {routineCombinations: normalizedCombos} : {}),
    ...(resolvedDiscovery ? {routineCombinationDiscovery: resolvedDiscovery} : {}),
    ...(manualCombinationsOverride ? {manualCombinationsOverride} : {}),
  };
  mkdirSync(outDir, {recursive: true});
  writeFileSync(outAbs, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  return {outPath: outAbs, document: doc};
}

const DRIVER_TIER_ALIASES = Object.freeze({
  novice: 'rookie',
  standard: 'veteran',
  experienced: 'elite',
});
const VALID_DRIVER_TIERS = new Set(['erratic', 'rookie', 'veteran', 'elite']);
const DISPLAY_ONLY_TWEAK_KEYS = new Set([
  'localZoneOnly',
  'climbLevel',
  'bankPort',
  'turretDeg',
  'firesWhileMoving',
  'roleLabel',
  'archetypeLabel',
  'tierLabel',
  'displayName',
  'note',
  'notes',
  'summary',
  'description',
]);
const DIRECT_DOT_PATH_RE = /^(?:drive\.(?:topSpeed|strafeSpeed|accel|rotation|type)|body\.(?:frameLength|frameWidth|bumper|stowedHeight|maxHeight|maxReach|groundClearance)|mass\.(?:min|max|value)|inputs\.\d+\.(?:secondsPerPiece|width|extension|headingTolerance|requiresStop)|storage\.capacity\.[^.\s]+|storage\.transferTime|outputs\.\d+\.(?:secondsPerPiece|successFraction|requiresStop|place\.(?:liftRate|headingTolerance)|ranged\.(?:launchSpeed|releaseHeight|aimTolerance|elevationSlew|turretSlew|firesWhileMoving\.(?:maxRobotSpeed|successFraction)))|endgame\.(?:climbTime|reachHeight|liftHeight))$/;

const normPieceToken = s => String(s ?? '').trim().toLowerCase().replace(/^piece\./, '').replace(/[^a-z0-9]/g, '');

function getByDotPath(obj, dotPath) {
  let cur = obj;
  for (const part of String(dotPath).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = Array.isArray(cur) ? cur[Number(part)] : cur[part];
  }
  return cur;
}

function parseTweakScalar(rawVal) {
  if (typeof rawVal === 'number' || typeof rawVal === 'boolean') return rawVal;
  const s = String(rawVal ?? '').trim();
  if (s === '') return '';
  if (s.toLowerCase() === 'true') return true;
  if (s.toLowerCase() === 'false') return false;
  const n = Number(s);
  return Number.isFinite(n) ? n : s;
}

function convertSiIfUnit(botDoc, dotPath, fieldKindPath, numVal) {
  if (!botDoc || !Number.isFinite(numVal)) return numVal;
  const node = getByDotPath(botDoc, dotPath);
  const unit = node && typeof node === 'object' ? node.unit : undefined;
  if (typeof unit !== 'string' || !unit) return numVal;
  try {
    return fromSI(numVal, fieldKindPath, unit);
  } catch {
    return numVal;
  }
}

function findPortIndexByPiece(ports, pieceToken, fallbackIdx = null) {
  if (!Array.isArray(ports) || !ports.length) return fallbackIdx;
  const want = normPieceToken(pieceToken);
  if (want) {
    const idx = ports.findIndex(p => Array.isArray(p?.pieces) && p.pieces.some(pc => normPieceToken(pc) === want));
    if (idx >= 0) return idx;
  }
  return fallbackIdx;
}

function findStoragePieceKey(botDoc, pieceToken) {
  const cap = botDoc?.storage?.capacity;
  if (!cap || typeof cap !== 'object') return null;
  const keys = Object.keys(cap);
  if (!keys.length) return null;
  if (pieceToken) {
    const want = normPieceToken(pieceToken);
    const match = keys.find(k => normPieceToken(k) === want);
    if (match) return match;
  }
  return keys[0];
}

export function normalizeDriverTier(rawTier) {
  const key = String(rawTier ?? '').trim().toLowerCase();
  if (!key) return 'veteran';
  if (Object.hasOwn(DRIVER_TIER_ALIASES, key)) return DRIVER_TIER_ALIASES[key];
  if (VALID_DRIVER_TIERS.has(key)) return key;
  return 'veteran';
}

export function resolveArchetypeTweak(botDoc, rawParam, rawVal) {
  const param = String(rawParam ?? '').trim();
  if (!param) return {kind: 'headlineOnly'};
  if (param === 'driverTier') {
    return {kind: 'driverTier', value: normalizeDriverTier(rawVal)};
  }
  if (DISPLAY_ONLY_TWEAK_KEYS.has(param)) {
    return {kind: 'headlineOnly'};
  }

  const parsed = parseTweakScalar(rawVal);
  const numVal = typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : NaN;

  // JSON pointer (e.g. /drive/topSpeed/value -> drive.topSpeed)
  if (param.startsWith('/')) {
    const segs = param.split('/').filter(Boolean);
    if (segs.length > 1 && segs[segs.length - 1] === 'value') segs.pop();
    const dotPath = segs.join('.');
    if (!dotPath) return {kind: 'headlineOnly'};
    if (dotPath.startsWith('storage.capacity.') && Number.isFinite(numVal)) {
      return {kind: 'override', path: dotPath, value: Math.max(1, Math.round(numVal))};
    }
    return {kind: 'override', path: dotPath, value: parsed};
  }

  // Direct concept@1 dot path
  if (DIRECT_DOT_PATH_RE.test(param)) {
    if (param.startsWith('storage.capacity.') && Number.isFinite(numVal)) {
      return {kind: 'override', path: param, value: Math.max(1, Math.round(numVal))};
    }
    return {kind: 'override', path: param, value: parsed};
  }

  // Headline aliases (100% season-neutral: piece-specific names match botDoc dynamically)
  if (param === 'topSpeedMps' || param === 'driveTopSpeedMps') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    return {kind: 'override', path: 'drive.topSpeed', value: convertSiIfUnit(botDoc, 'drive.topSpeed', 'drive.topSpeed', numVal)};
  }
  if (param === 'strafeSpeedMps') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    return {kind: 'override', path: 'drive.strafeSpeed', value: convertSiIfUnit(botDoc, 'drive.strafeSpeed', 'drive.strafeSpeed', numVal)};
  }
  if (param === 'accelMps2') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    return {kind: 'override', path: 'drive.accel', value: convertSiIfUnit(botDoc, 'drive.accel', 'drive.accel', numVal)};
  }
  if (param === 'stowedHeightM') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    return {kind: 'override', path: 'body.stowedHeight', value: convertSiIfUnit(botDoc, 'body.stowedHeight', 'body.stowedHeight', numVal)};
  }
  if (param === 'maxHeightM') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    return {kind: 'override', path: 'body.maxHeight', value: convertSiIfUnit(botDoc, 'body.maxHeight', 'body.maxHeight', numVal)};
  }
  if (param === 'massMinKg') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    return {kind: 'override', path: 'mass.min', value: convertSiIfUnit(botDoc, 'mass', 'mass', numVal)};
  }
  if (param === 'massMaxKg') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    return {kind: 'override', path: 'mass.max', value: convertSiIfUnit(botDoc, 'mass', 'mass', numVal)};
  }
  if (param === 'storageCapacity') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    const pieceKey = findStoragePieceKey(botDoc, null);
    if (!pieceKey) return {kind: 'headlineOnly'};
    return {kind: 'override', path: `storage.capacity.${pieceKey}`, value: Math.max(1, Math.round(numVal))};
  }
  const capMatch = /^([A-Za-z0-9_-]+)Capacity$/.exec(param);
  if (capMatch) {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    const pieceKey = findStoragePieceKey(botDoc, capMatch[1]);
    if (!pieceKey) return {kind: 'headlineOnly'};
    return {kind: 'override', path: `storage.capacity.${pieceKey}`, value: Math.max(1, Math.round(numVal))};
  }
  if (param === 'intakeSecondsPerPiece' || param === 'intakeSecPerPiece' || param === 'intakeCadenceS') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    return {kind: 'override', path: 'inputs.0.secondsPerPiece', value: convertSiIfUnit(botDoc, 'inputs.0.secondsPerPiece', 'inputs[0].secondsPerPiece', numVal)};
  }
  const pieceInMatch = /^([A-Za-z0-9_-]+)IntakeS$/.exec(param);
  if (pieceInMatch) {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    const idx = findPortIndexByPiece(botDoc?.inputs, pieceInMatch[1], null);
    if (idx === null) return {kind: 'headlineOnly'};
    const dotPath = `inputs.${idx}.secondsPerPiece`;
    return {kind: 'override', path: dotPath, value: convertSiIfUnit(botDoc, dotPath, `inputs[${idx}].secondsPerPiece`, numVal)};
  }
  if (param === 'outputSecondsPerPiece' || param === 'fireSecPerPiece') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    return {kind: 'override', path: 'outputs.0.secondsPerPiece', value: convertSiIfUnit(botDoc, 'outputs.0.secondsPerPiece', 'outputs[0].secondsPerPiece', numVal)};
  }
  const pieceOutMatch = /^([A-Za-z0-9_-]+)(?:Out|Place)S$/.exec(param);
  if (pieceOutMatch) {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    const idx = findPortIndexByPiece(botDoc?.outputs, pieceOutMatch[1], null);
    if (idx === null) return {kind: 'headlineOnly'};
    const dotPath = `outputs.${idx}.secondsPerPiece`;
    return {kind: 'override', path: dotPath, value: convertSiIfUnit(botDoc, dotPath, `outputs[${idx}].secondsPerPiece`, numVal)};
  }
  if (param === 'outputSuccessFraction') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    const dotPath = botDoc?.outputs?.[0]?.ranged?.successFraction !== undefined
      ? 'outputs.0.ranged.successFraction'
      : 'outputs.0.successFraction';
    return {kind: 'override', path: dotPath, value: numVal};
  }
  if (param === 'movingAccuracy') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    const dotPath = botDoc?.outputs?.[0]?.ranged?.firesWhileMoving
      ? 'outputs.0.ranged.firesWhileMoving.successFraction'
      : 'outputs.0.successFraction';
    return {kind: 'override', path: dotPath, value: numVal};
  }
  if (param === 'liftRateMps') {
    if (!Number.isFinite(numVal)) return {kind: 'headlineOnly'};
    const outputs = Array.isArray(botDoc?.outputs) ? botDoc.outputs : [];
    const idx = outputs.findIndex(o => o?.kind === 'place' && o?.place);
    if (idx < 0) return {kind: 'headlineOnly'};
    const dotPath = `outputs.${idx}.place.liftRate`;
    return {kind: 'override', path: dotPath, value: convertSiIfUnit(botDoc, dotPath, `outputs[${idx}].place.liftRate`, numVal)};
  }
  if (param === 'climbTimeS') {
    if (!Number.isFinite(numVal) || !botDoc?.endgame) return {kind: 'headlineOnly'};
    return {kind: 'override', path: 'endgame.climbTime', value: convertSiIfUnit(botDoc, 'endgame.climbTime', 'endgame.climbTime', numVal)};
  }
  if (param === 'reachHeightM') {
    if (!Number.isFinite(numVal) || !botDoc?.endgame) return {kind: 'headlineOnly'};
    return {kind: 'override', path: 'endgame.reachHeight', value: convertSiIfUnit(botDoc, 'endgame.reachHeight', 'endgame.reachHeight', numVal)};
  }
  return {kind: 'headlineOnly'};
}

function dedupeTweakList(list) {
  const seen = new Set();
  const out = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const s = String(list[i] ?? '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  out.reverse();
  return out;
}

function loadBotDocSafe(botRef, outDir) {
  try {
    const file = typeof botRef === 'string' ? botRef : botRef?.file;
    if (!file) return null;
    const abs = path.isAbsolute(file) ? path.resolve(file) : path.resolve(outDir, file);
    if (!existsSync(abs)) return null;
    return readJson(abs);
  } catch {
    return null;
  }
}

function applyArchetypeTweaks(archetypes, tweaks = []) {
  const cloned = archetypes.map(a => ({
    ...a,
    driverTier: normalizeDriverTier(a.driverTier),
    headline: a.headline ? {...a.headline} : {},
    overrides: a.overrides && typeof a.overrides === 'object' ? {...a.overrides} : {},
    studentTweaks: dedupeTweakList(Array.isArray(a.studentTweaks) ? a.studentTweaks : []),
  }));
  for (const raw of tweaks) {
    const m = /^([^:]+):([^=]+)=(.+)$/.exec(String(raw).trim());
    if (!m) throw Error(`Invalid --tweak "${raw}": expected <archetype-id>:<param>=<value>.`);
    const [, archId, param, rawVal] = m;
    const cleanArchId = archId.trim();
    const cleanParam = param.trim();
    const cleanVal = rawVal.trim();
    const target = cloned.find(a => a.id === cleanArchId);
    if (!target) throw Error(`--tweak references unknown archetype "${cleanArchId}".`);
    if (cleanParam === 'driverTier') {
      target.driverTier = normalizeDriverTier(cleanVal);
    } else {
      const parsed = parseTweakScalar(cleanVal);
      target.headline[cleanParam] = parsed;
    }
    target.studentTweaks = dedupeTweakList([...target.studentTweaks, `${cleanParam}=${cleanVal}`]);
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
    const botDoc = loadBotDocSafe(a.bot, outDir) ?? loadBotDocSafe(botPin, outDir);
    let driverTier = normalizeDriverTier(a.driverTier);
    const overrides = a.overrides && typeof a.overrides === 'object' ? {...a.overrides} : {};
    for (const stamp of a.studentTweaks ?? []) {
      const eq = String(stamp).indexOf('=');
      if (eq <= 0) continue;
      const p = String(stamp).slice(0, eq).trim();
      const v = String(stamp).slice(eq + 1).trim();
      const res = resolveArchetypeTweak(botDoc, p, v);
      if (res.kind === 'driverTier') driverTier = res.value;
      else if (res.kind === 'override') overrides[res.path] = res.value;
    }
    return {
      id: String(a.id).trim(),
      name: String(a.name ?? a.id).trim(),
      roleSummary: String(a.roleSummary ?? '').trim(),
      bot: botPin,
      behavior: behPin,
      driverTier,
      headline: a.headline ?? {},
      kneeCitations: Array.isArray(a.kneeCitations) ? a.kneeCitations : [],
      ...(Object.keys(overrides).length ? {overrides} : {}),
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
  excludedCombinations = [],
  requireCombinationCoverage = false,
  motionNarrativesFile = null,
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
  const resolvePin = ref => {
    if (typeof ref === 'string') return pinFile(ref, outDir);
    if (ref?.sha256 && /^[a-f0-9]{64}$/.test(ref.sha256) && typeof ref.file === 'string') return {file: ref.file, sha256: ref.sha256};
    return pinFile(ref.file, outDir);
  };
  const normalizedCandidates = candidates.map(c => {
    const conceptPin = resolvePin(c.concept);
    const behaviorPin = c.behavior ? resolvePin(c.behavior) : undefined;
    const allowedBehaviors = Array.isArray(c.allowedBehaviors) && c.allowedBehaviors.length
      ? c.allowedBehaviors.map(resolvePin)
      : undefined;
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
      ...(behaviorPin ? {behavior: behaviorPin} : {}),
      ...(allowedBehaviors ? {allowedBehaviors} : {}),
      ...(c.baselineControl === true ? {baselineControl: true} : {}),
      ...(checkReceipt ? {checkReceipt} : {}),
      betsOn: String(c.betsOn ?? '').trim(),
      givesUp: String(c.givesUp ?? '').trim(),
      ...(Array.isArray(c.kneeCitations) && c.kneeCitations.length ? {kneeCitations: c.kneeCitations} : {}),
    };
  });
  const normalizedExclusions = (Array.isArray(excludedCombinations) ? excludedCombinations : []).map(item => {
    const signatureId = String(item?.signatureId ?? item?.id ?? '').trim();
    const reason = String(item?.reason ?? '').trim();
    if (!signatureId || !reason) {
      throw Error('Every excludedCombination entry requires non-empty signatureId and reason.');
    }
    return {signatureId, reason};
  });
  const excludedIds = new Set(normalizedExclusions.map(e => e.signatureId));

  // Locate motion-narratives.json to check CP2 Pareto capability combination coverage.
  let narDoc = null;
  const narCandidates = [];
  if (motionNarrativesFile) narCandidates.push(path.resolve(motionNarrativesFile));
  narCandidates.push(path.join(outDir, 'motion-narratives.json'));
  if (roleDoc?.upstreamArchetypeApproval?.file) {
    const archAbs = path.resolve(path.dirname(roleAbs), roleDoc.upstreamArchetypeApproval.file);
    if (existsSync(archAbs)) {
      try {
        const archDoc = readJson(archAbs);
        if (archDoc?.motionNarratives?.file) {
          narCandidates.push(path.resolve(path.dirname(archAbs), archDoc.motionNarratives.file));
        }
      } catch { /* ignore unreadable upstream */ }
    }
  }
  const foundNar = narCandidates.find(p => existsSync(p)) ?? null;
  if (foundNar) {
    try {
      const parsedNar = readJson(foundNar);
      if (parsedNar?.schema === MOTION_NARRATIVES_SCHEMA) narDoc = parsedNar;
    } catch {
      narDoc = null;
    }
  }

  let combinationCoverage = null;
  const requiredSigs = narDoc ? deriveParetoSignaturesFromNarratives(narDoc) : [];
  if (requiredSigs.length) {
    const feasibleTraitEntries = [];
    for (const c of normalizedCandidates) {
      if (c.checkReceipt && c.checkReceipt.feasible === false) continue;
      const conceptAbs = path.isAbsolute(c.concept.file) ? c.concept.file : path.resolve(outDir, c.concept.file);
      if (!existsSync(conceptAbs)) continue;
      try {
        const cDoc = readJson(conceptAbs);
        let bDoc = null;
        if (c.behavior?.file) {
          const bAbs = path.isAbsolute(c.behavior.file) ? c.behavior.file : path.resolve(outDir, c.behavior.file);
          if (existsSync(bAbs)) bDoc = readJson(bAbs);
        }
        feasibleTraitEntries.push({
          id: c.id,
          traits: classifyConceptSignatureTraits(cDoc, {behaviorDoc: bDoc}),
        });
      } catch { /* skip unreadable concept */ }
    }
    combinationCoverage = evaluateCombinationCoverage(feasibleTraitEntries, requiredSigs);
    const unresolved = combinationCoverage.uncoveredSignatures.filter(u => !excludedIds.has(u.id));
    if (requireCombinationCoverage && !exploratory && unresolved.length > 0) {
      throw Error(
        `CP3b candidate pool leaves Pareto-undominated CP2 capability signature(s) uncovered: ${unresolved.map(u => u.id).join(', ')}. ` +
        'Add feasible candidate(s) covering those signatures or pass --exclude-combination <sigId>="<reason>" to justify omitting them.',
      );
    }
  }

  const doc = {
    schema: CANDIDATE_POOL_SCHEMA,
    status,
    recordedAt: new Date().toISOString(),
    actor,
    upstreamRoleSelection: pinFile(roleAbs, outDir),
    rationale: String(rationale).trim(),
    candidates: normalizedCandidates,
    ...(combinationCoverage ? {combinationCoverage} : {}),
    ...(normalizedExclusions.length ? {excludedCombinations: normalizedExclusions} : {}),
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

function resolveFileSha(baseDir, ref) {
  if (!ref) return null;
  if (typeof ref === 'object' && typeof ref.sha256 === 'string' && /^[a-f0-9]{64}$/.test(ref.sha256)) {
    return ref.sha256;
  }
  const rel = typeof ref === 'string' ? ref : ref?.file;
  if (!rel || typeof rel !== 'string' || !baseDir) return null;
  const abs = path.isAbsolute(rel) ? path.resolve(rel) : path.resolve(baseDir, rel);
  if (!existsSync(abs)) return null;
  try {
    return sha256Bytes(readFileSync(abs));
  } catch {
    return null;
  }
}

function readOptionalJson(baseDir, ref) {
  const rel = typeof ref === 'string' ? ref : ref?.file;
  if (!rel || typeof rel !== 'string' || !baseDir) return null;
  const abs = path.isAbsolute(rel) ? path.resolve(rel) : path.resolve(baseDir, rel);
  if (!existsSync(abs)) return null;
  try {
    return {doc: readJson(abs), dir: path.dirname(abs)};
  } catch {
    return null;
  }
}

export function inspectStudyArchetypeCoverage({study, studyDir, cp2Doc, cp2Dir = null} = {}) {
  if (!study || !cp2Doc || study.solo === true) {
    return {multiRobotContextCount: 0, archetypeMatchedContextCount: 0, matchedContexts: [], unmatchedContexts: []};
  }
  const cp2Ids = new Set();
  const cp2Pairs = new Set();
  for (const a of cp2Doc.archetypes ?? []) {
    if (typeof a?.id === 'string' && a.id.trim()) cp2Ids.add(a.id.trim());
    const botSha = resolveFileSha(cp2Dir, a?.bot);
    const behSha = resolveFileSha(cp2Dir, a?.behavior);
    if (botSha && behSha) cp2Pairs.add(`${botSha}:${behSha}`);
  }

  const baseDir = studyDir ? path.resolve(studyDir) : process.cwd();
  const partnerSets = Array.isArray(study.partnerSets) && study.partnerSets.length ? study.partnerSets : [null];
  const studySide = typeof study.side === 'string' ? study.side.toUpperCase() : null;
  const matchedContexts = [];
  const unmatchedContexts = [];
  let multiRobotContextCount = 0;

  for (const ctx of study.contexts ?? []) {
    if (!ctx || ctx.solo === true) continue;
    const scenLoaded = readOptionalJson(baseDir, ctx.scenario);
    if (!scenLoaded) continue;
    const robots = Array.isArray(scenLoaded.doc?.robots) ? scenLoaded.doc.robots : [];
    if (robots.length <= 1) continue;

    const mirrorSet = new Set();
    const addMirrorTarget = raw => {
      if (typeof raw !== 'string') return;
      const s = raw.trim();
      if (!s) return;
      const eq = s.indexOf('=');
      const dst = eq >= 0 ? s.slice(eq + 1).trim() : s;
      if (dst) mirrorSet.add(dst);
    };
    if (typeof ctx.mirrorSlot === 'string') addMirrorTarget(ctx.mirrorSlot);
    if (Array.isArray(ctx.mirrorSlots)) {
      for (const m of ctx.mirrorSlots) addMirrorTarget(m);
    } else if (ctx.mirrorSlots && typeof ctx.mirrorSlots === 'object') {
      for (const dst of Object.values(ctx.mirrorSlots)) addMirrorTarget(dst);
    }

    const isFocal = r => {
      if (String(r?.id ?? '') === String(ctx.slot)) return true;
      if (Number.isInteger(ctx.slot) && Number(r?.slot) === ctx.slot) {
        if (!studySide) return true;
        return String(r?.alliance ?? '').toUpperCase() === studySide;
      }
      return false;
    };
    const peers = robots.filter(r => !isFocal(r));

    for (const ps of partnerSets) {
      const ctxLabel = ps ? `${ctx.id}@partner:${ps.id}` : String(ctx.id ?? 'context');
      multiRobotContextCount += 1;
      const sameAsFocal = Boolean(ps?.sameAsFocal || ctx.sameAsFocal);
      if (sameAsFocal) {
        matchedContexts.push(ctxLabel);
        continue;
      }

      const ecoRef = ps?.ecosystem ?? ctx.ecosystem ?? null;
      const blueRef = (studySide === 'BLUE' ? ps?.alliance : null) ?? ps?.blueAlliance ?? ctx.blueAlliance ?? null;
      const redRef = (studySide === 'RED' ? ps?.alliance : null) ?? ps?.redAlliance ?? ctx.redAlliance ?? null;

      const ecoLoaded = ecoRef ? readOptionalJson(baseDir, ecoRef) : null;
      const blueLoaded = blueRef ? readOptionalJson(baseDir, blueRef) : null;
      const redLoaded = redRef ? readOptionalJson(baseDir, redRef) : null;
      const ecoSlots = ecoLoaded?.doc?.slots && typeof ecoLoaded.doc.slots === 'object' ? ecoLoaded.doc.slots : {};
      const bySlot = loaded => {
        const map = new Map();
        for (const m of loaded?.doc?.members ?? []) {
          if (Number.isInteger(m?.slot)) map.set(m.slot, m);
        }
        return map;
      };
      const blueBySlot = bySlot(blueLoaded);
      const redBySlot = bySlot(redLoaded);

      let matched = false;
      for (const r of peers) {
        const rid = String(r?.id ?? '');
        if (mirrorSet.has(rid)) {
          matched = true;
          break;
        }
        const allianceUpper = String(r?.alliance ?? '').toUpperCase();
        const ecoSlot = ecoSlots[rid] ?? ecoSlots['*'] ?? null;
        const alLoaded = allianceUpper === 'BLUE' ? blueLoaded : (allianceUpper === 'RED' ? redLoaded : null);
        const alSlot = (allianceUpper === 'BLUE' ? blueBySlot : (allianceUpper === 'RED' ? redBySlot : null))?.get(Number(r?.slot)) ?? null;

        const sources = [
          {slot: alSlot, dir: alLoaded?.dir ?? null},
          {slot: ecoSlot, dir: ecoLoaded?.dir ?? null},
          {slot: r, dir: scenLoaded.dir},
        ];

        let archId = null;
        let botRef = null;
        let botDir = null;
        let behRef = null;
        let behDir = null;
        for (const s of sources) {
          if (!s.slot || typeof s.slot !== 'object') continue;
          if (!archId && (s.slot.archetype || s.slot.archetypeId)) {
            archId = String(s.slot.archetype ?? s.slot.archetypeId).trim();
          }
          if (!botRef && s.slot.bot) { botRef = s.slot.bot; botDir = s.dir; }
          if (!behRef && s.slot.behavior) { behRef = s.slot.behavior; behDir = s.dir; }
        }
        if (archId && cp2Ids.has(archId)) {
          matched = true;
          break;
        }
        if (botRef && behRef) {
          const botSha = resolveFileSha(botDir, botRef);
          const behSha = resolveFileSha(behDir, behRef);
          if (botSha && behSha && cp2Pairs.has(`${botSha}:${behSha}`)) {
            matched = true;
            break;
          }
        }
      }
      if (matched) matchedContexts.push(ctxLabel);
      else unmatchedContexts.push(ctxLabel);
    }
  }

  return {
    multiRobotContextCount,
    archetypeMatchedContextCount: matchedContexts.length,
    matchedContexts,
    unmatchedContexts,
  };
}

export function validateCheckpointChain({
  dir,
  upTo = 'CP3b',
  allowExploratory = false,
  candidateConcepts = null,
  archetypesPath = null,
  roleSelectionPath = null,
  candidatePoolPath = null,
  studyRoles = null,
  studyContextCheck = null,
  strictArchetypes = false,
} = {}) {
  const maxIdx = CP_ORDER.indexOf(upTo);
  if (maxIdx < 0) throw Error(`Invalid upTo checkpoint "${upTo}": expected one of ${CP_ORDER.join(', ')}.`);
  const baseDir = path.resolve(dir ?? 'kickoff');
  const issues = [];
  const warnings = [];
  const exploratoryCheckpoints = [];
  const staleCheckpoints = [];
  const checkpoints = {};
  let cp2Doc = null;
  let cp2Dir = null;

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
      cp2Doc = readJson(cp2Path);
      cp2Dir = path.dirname(cp2Path);
      if (cp2Doc.schema !== ARCHETYPE_APPROVAL_SCHEMA) issues.push(`CP2 invalid schema: ${cp2Doc.schema}`);
      checkStatusAndActor('CP2', cp2Doc);
      const upScope = checkPin(cp2Dir, cp2Doc.upstreamMotionScope, 'CP2 upstreamMotionScope');
      if (!upScope.ok) {
        issues.push(upScope.reason);
        if (upScope.stale && !staleCheckpoints.includes('CP2')) staleCheckpoints.push('CP2');
      }
      const upNar = checkPin(cp2Dir, cp2Doc.motionNarratives, 'CP2 motionNarratives');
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
      if (Array.isArray(cp3aDoc.evidence)) {
        const cp3aDir = path.dirname(cp3aPath);
        const cp3aRoot = path.dirname(cp3aDir);
        for (const ev of cp3aDoc.evidence) {
          if (ev && typeof ev === 'object' && typeof ev.file === 'string' && typeof ev.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(ev.sha256)) {
            const relDirAbs = path.resolve(cp3aDir, ev.file);
            const relRootAbs = path.resolve(cp3aRoot, ev.file);
            const resolvedBaseDir = existsSync(relDirAbs) ? cp3aDir : (existsSync(relRootAbs) ? cp3aRoot : cp3aDir);
            const evPin = checkPin(resolvedBaseDir, {...ev, sha256: ev.sha256.toLowerCase()}, 'CP3a evidence');
            if (!evPin.ok) {
              issues.push(evPin.reason);
              if (!staleCheckpoints.includes('CP3a')) staleCheckpoints.push('CP3a');
            }
          }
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
      const cp3bDir = path.dirname(cp3bPath);
      const poolDigests = new Map();
      const poolEntries = [];
      for (const c of cp3bDoc.candidates ?? []) {
        const cPin = checkPin(cp3bDir, c.concept, `CP3b candidate "${c.id}" concept`);
        let conceptSha = null;
        if (!cPin.ok) {
          issues.push(cPin.reason);
          if (cPin.stale && !staleCheckpoints.includes('CP3b')) staleCheckpoints.push('CP3b');
        } else {
          conceptSha = cPin.sha256;
          poolDigests.set(c.id, cPin.sha256);
        }
        const pinnedBehShas = new Set();
        let hasBehPin = false;
        if (c.behavior !== undefined && c.behavior !== null) {
          hasBehPin = true;
          const bPin = checkPin(cp3bDir, c.behavior, `CP3b candidate "${c.id}" behavior`);
          if (!bPin.ok) {
            issues.push(bPin.reason);
            if (bPin.stale && !staleCheckpoints.includes('CP3b')) staleCheckpoints.push('CP3b');
          } else {
            pinnedBehShas.add(bPin.sha256);
          }
        }
        if (c.allowedBehaviors !== undefined) {
          if (!Array.isArray(c.allowedBehaviors)) {
            issues.push(`CP3b candidate "${c.id}" allowedBehaviors must be an array of {file, sha256} references.`);
          } else if (c.allowedBehaviors.length) {
            hasBehPin = true;
            for (let bi = 0; bi < c.allowedBehaviors.length; bi++) {
              const bPin = checkPin(cp3bDir, c.allowedBehaviors[bi], `CP3b candidate "${c.id}" allowedBehaviors[${bi}]`);
              if (!bPin.ok) {
                issues.push(bPin.reason);
                if (bPin.stale && !staleCheckpoints.includes('CP3b')) staleCheckpoints.push('CP3b');
              } else {
                pinnedBehShas.add(bPin.sha256);
              }
            }
          }
        }
        poolEntries.push({
          id: c.id,
          conceptSha,
          hasBehPin,
          pinnedBehShas,
          baselineControl: c.baselineControl === true,
        });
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
      if (Array.isArray(studyRoles) && studyRoles.length) {
        for (const sr of studyRoles) {
          const byId = poolEntries.filter(e => e.id === sr.role);
          const matched = byId.length ? byId : poolEntries.filter(e => sr.conceptSha256 && e.conceptSha === sr.conceptSha256);
          for (const entry of matched) {
            if (entry.hasBehPin) {
              if (!sr.behaviorSha256 || !entry.pinnedBehShas.has(sr.behaviorSha256)) {
                issues.push(
                  `Study role "${sr.role}" behavior digest ${sr.behaviorSha256 ?? '(missing)'} does not match pinned behavior(s) for CP3b candidate "${entry.id}".`,
                );
                if (!staleCheckpoints.includes('CP3b')) staleCheckpoints.push('CP3b');
              }
            } else if (cp2Doc && !entry.baselineControl && sr.conceptSha256) {
              const cp2Matches = (cp2Doc.archetypes ?? []).filter(a => resolveFileSha(cp2Dir, a?.bot) === sr.conceptSha256);
              if (cp2Matches.length) {
                const cp2BehShas = new Set(cp2Matches.map(a => resolveFileSha(cp2Dir, a?.behavior)).filter(Boolean));
                if (cp2BehShas.size && (!sr.behaviorSha256 || !cp2BehShas.has(sr.behaviorSha256))) {
                  const msg = `Study role "${sr.role}" behavior digest ${sr.behaviorSha256 ?? '(missing)'} does not match approved CP2 archetype behavior(s) for concept ${sr.conceptSha256.slice(0, 12)}.`;
                  if (strictArchetypes) issues.push(msg);
                  else warnings.push(msg);
                }
              }
            }
          }
        }
      }
      checkpoints.CP3b = {file: cp3bPath, sha256: sha256Bytes(readFileSync(cp3bPath)), status: cp3bDoc.status, actor: cp3bDoc.actor ?? null};
    }
  }

  if (studyContextCheck && studyContextCheck.study && cp2Doc) {
    const cov = inspectStudyArchetypeCoverage({
      study: studyContextCheck.study,
      studyDir: studyContextCheck.studyDir,
      cp2Doc,
      cp2Dir,
    });
    if (cov.multiRobotContextCount > 0 && cov.archetypeMatchedContextCount === 0) {
      const msg = `No multi-robot context in study '${studyContextCheck.study.id}' uses approved CP2 archetypes (e.g. meta:discover --export-ecosystems); all peer slots fell back to unapproved cast bots.`;
      if (strictArchetypes) issues.push(msg);
      else warnings.push(msg);
    }
  }

  const ok = issues.length === 0;
  const status = !ok
    ? (staleCheckpoints.length ? 'stale' : 'blocked')
    : (exploratoryCheckpoints.length ? 'exploratory' : 'approved');
  return {ok, status, checkpoints, issues, warnings, exploratoryCheckpoints, staleCheckpoints};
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

function maybeBuildRulesBrowserFromArgs(forwardedArgs, {gameRuntime, cwd = process.cwd()} = {}) {
  if (forwardedArgs.includes('--no-rules-browser')) return null;
  let season = null;
  let fromKickoff = null;
  let outFile = null;
  for (let i = 0; i < forwardedArgs.length; i++) {
    const a = forwardedArgs[i];
    if (a === '--season' && i + 1 < forwardedArgs.length) season = forwardedArgs[++i];
    else if ((a === '--from-kickoff' || a === '--game-selection') && i + 1 < forwardedArgs.length) fromKickoff = forwardedArgs[++i];
    else if (a === '--out' && i + 1 < forwardedArgs.length) outFile = forwardedArgs[++i];
  }
  const defaultKickoff = path.join(cwd, 'kickoff', 'game-selection.json');
  if (!fromKickoff && existsSync(defaultKickoff)) fromKickoff = defaultKickoff;
  if (!season && !fromKickoff) return null;
  const projectRoot = outFile
    ? path.dirname(path.dirname(path.resolve(cwd, outFile)))
    : cwd;
  const rulesOut = path.join(projectRoot, 'docs', 'rules');
  try {
    return buildRulesShowcase({
      ...(season ? {season} : {fromKickoff}),
      outDir: rulesOut,
      gameRuntime: gameRuntime ?? null,
      cwd,
    });
  } catch (err) {
    process.stderr.write(`kickoff-checkpoints: skipped Game Rules Browser generation (${err.message})\n`);
    return null;
  }
}

function extractCatalogCompatInputs(forwardedArgs, cwd = process.cwd()) {
  let season = null;
  let fieldDir = null;
  let outFile = null;
  for (let i = 0; i < forwardedArgs.length; i++) {
    const a = forwardedArgs[i];
    if (a === '--season' && i + 1 < forwardedArgs.length) season = forwardedArgs[++i];
    else if (a === '--snapshot' && i + 1 < forwardedArgs.length) season = forwardedArgs[++i];
    else if (a === '--field-dir' && i + 1 < forwardedArgs.length) fieldDir = forwardedArgs[++i];
    else if (a === '--out' && i + 1 < forwardedArgs.length) outFile = forwardedArgs[++i];
  }
  const compatOut = outFile
    ? path.join(path.dirname(path.resolve(cwd, outFile)), 'season-compatibility.json')
    : path.resolve(cwd, 'kickoff', 'season-compatibility.json');
  return {season, fieldDir, compatOut};
}

export function runCatalogCli(args, {cwd = process.cwd(), spawn, compatRunner = null, runtimeResolver = resolveGameRuntime, installer = installSeasonPacks} = {}) {
  const {gameRuntime, forwardedArgs} = extractGameRuntimeArg(args);
  const skipRules = forwardedArgs.includes('--no-rules-browser');
  const skipCompat = forwardedArgs.includes('--skip-compat-check');
  const exploratory = forwardedArgs.includes('--exploratory');
  const cleanArgs = forwardedArgs.filter(a => a !== '--no-rules-browser' && a !== '--skip-compat-check' && a !== '--exploratory');
  const exe = resolveKernelCliPython({gameRuntime, runtimeResolver});
  const res = withPythonImportHint(
    runKernelPythonWithAutoSeason({
      exe,
      scriptPath: PY_MOTIONS,
      forwardedArgs: cleanArgs,
      gameRuntime,
      cwd,
      ...(spawn ? {spawn} : {}),
      runtimeResolver,
      installer,
    }),
    exe,
  );
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if ((res.status ?? 1) !== 0) {
    return res.status ?? 1;
  }
  if (!skipCompat && (compatRunner || !spawn)) {
    const {season, fieldDir, compatOut} = extractCatalogCompatInputs(cleanArgs, cwd);
    if (season) {
      const compatArgs = [
        '--season', season,
        ...(fieldDir ? ['--field-dir', fieldDir] : []),
        '--json',
        '--out', compatOut,
        ...(gameRuntime ? ['--game-runtime', gameRuntime] : []),
      ];
      const execCompat = compatRunner ?? ((a, opts) => runSeasonCompatibility(a, opts));
      const compatRes = execCompat(compatArgs, {cwd, runtimeResolver, installer});
      const hardBlocked = (compatRes?.status ?? 0) !== 0 || hasHardIncompatibility(compatRes?.report);
      if (hardBlocked) {
        const msg = `kickoff-checkpoints: season compatibility check reported hard incompatibility (saved to ${compatOut}).`;
        if (exploratory) {
          process.stderr.write(`${msg} Continuing because --exploratory was passed.\n`);
        } else {
          process.stderr.write(`${msg} Pass --exploratory or --skip-compat-check to bypass.\n`);
          return (compatRes?.status && compatRes.status !== 0) ? compatRes.status : 1;
        }
      }
    }
  }
  if (!skipRules && !spawn) {
    maybeBuildRulesBrowserFromArgs(cleanArgs, {gameRuntime, cwd});
  }
  return res.status ?? 1;
}

export function runCombineRoutinesCli(args, {cwd = process.cwd(), spawn, runtimeResolver = resolveGameRuntime, installer = installSeasonPacks} = {}) {
  const {gameRuntime, forwardedArgs} = extractGameRuntimeArg(args);
  const exe = resolveKernelCliPython({gameRuntime, runtimeResolver});
  const res = withPythonImportHint(
    runKernelPythonWithAutoSeason({
      exe,
      scriptPath: PY_COMBINE_ROUTINES,
      forwardedArgs,
      gameRuntime,
      cwd,
      ...(spawn ? {spawn} : {}),
      runtimeResolver,
      installer,
    }),
    exe,
  );
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  return res.status ?? 1;
}

const USAGE = `Usage: node scripts/kickoff-checkpoints.mjs <catalog|combine-routines|motions|narratives|archetypes|role|candidates|status> [options]`;

export function main(argv = process.argv.slice(2)) {
  const [sub, ...rest] = argv;
  if (!sub || sub === '--help' || sub === '-h') {
    console.log(USAGE);
    return 0;
  }
  try {
    if (sub === 'catalog') return runCatalogCli(rest);
    if (sub === 'combine-routines') return runCombineRoutinesCli(rest);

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
      let exploratory = false;
      let allowManualCombinations = null;
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--motion-scope') opts.motionScopeFile = rest[++i];
        else if (a === '--studies' || a === '--input') studiesFile = rest[++i];
        else if (a === '--combinations') combosFile = rest[++i];
        else if (a === '--exploratory') exploratory = true;
        else if (a === '--allow-manual-combinations') allowManualCombinations = rest[++i];
        else if (a === '--out') opts.outPath = rest[++i];
        else throw Error('Unknown argument: ' + a);
      }
      if (!studiesFile) throw Error('narratives requires --studies <json-file>.');
      const loadedStudies = readJson(path.resolve(studiesFile));
      if (loadedStudies && !Array.isArray(loadedStudies) && Array.isArray(loadedStudies.studies)) {
        opts.studies = loadedStudies.studies;
        if (Array.isArray(loadedStudies.routineCombinations)) opts.routineCombinations = loadedStudies.routineCombinations;
        if (loadedStudies.routineCombinationDiscovery && typeof loadedStudies.routineCombinationDiscovery === 'object') {
          opts.routineCombinationDiscovery = loadedStudies.routineCombinationDiscovery;
        }
      } else {
        opts.studies = loadedStudies;
      }
      if (combosFile) {
        const loadedCombos = readJson(path.resolve(combosFile));
        if (loadedCombos?.schema === ROUTINE_COMBINATIONS_SCHEMA) {
          opts.routineCombinationsDoc = loadedCombos;
        } else {
          opts.routineCombinations = Array.isArray(loadedCombos)
            ? loadedCombos
            : (Array.isArray(loadedCombos?.combinations) ? loadedCombos.combinations : (Array.isArray(loadedCombos?.routineCombinations) ? loadedCombos.routineCombinations : []));
        }
      }
      if (opts.motionScopeFile && existsSync(path.resolve(opts.motionScopeFile))) {
        const scopeAbs = path.resolve(opts.motionScopeFile);
        const scopeDoc = readJson(scopeAbs);
        const nonAutoCount = countNonAutoAnalyzeMotions(scopeDoc, path.dirname(scopeAbs));
        opts.requireCombinations = !exploratory && nonAutoCount >= 2;
      }
      if (allowManualCombinations !== null) opts.allowManualCombinations = allowManualCombinations;
      const {outPath, document} = writeMotionNarratives(opts);
      console.log(JSON.stringify({
        outPath,
        schema: document.schema,
        studies: document.studies.length,
        ...(document.routineCombinations ? {routineCombinations: document.routineCombinations.length} : {}),
        ...(document.routineCombinationDiscovery ? {routineCombinationDiscovery: document.routineCombinationDiscovery} : {}),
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
        else if (a === '--allow-manual-alliances') opts.allowManualAlliances = rest[++i];
        else throw Error('Unknown argument: ' + a);
      }
      opts.requireAutoCombinations = Boolean(opts.archetypesFile && !opts.exploratory && !opts.provisional);
      const {outPath, document} = writeRoleSelection(opts);
      console.log(JSON.stringify({outPath, schema: document.schema, role: document.role, status: document.status}, null, 2));
      return 0;
    }

    if (sub === 'candidates') {
      const opts = {outPath: 'kickoff/candidate-pool.json', exploratory: false, excludedCombinations: []};
      let candidatesFile = null;
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--role-selection') opts.roleSelectionFile = rest[++i];
        else if (a === '--actor-kind') opts.actorKind = rest[++i];
        else if (a === '--who') opts.who = rest[++i];
        else if (a === '--exploratory') opts.exploratory = true;
        else if (a === '--rationale') opts.rationale = rest[++i];
        else if (a === '--candidates' || a === '--input') candidatesFile = rest[++i];
        else if (a === '--motion-narratives') opts.motionNarrativesFile = rest[++i];
        else if (a === '--exclude-combination') {
          const raw = String(rest[++i] ?? '');
          const eq = raw.indexOf('=');
          if (eq <= 0 || eq === raw.length - 1) {
            throw Error(`Invalid --exclude-combination "${raw}": expected <sigId>="<reason>".`);
          }
          opts.excludedCombinations.push({signatureId: raw.slice(0, eq).trim(), reason: raw.slice(eq + 1).trim()});
        }
        else if (a === '--out') opts.outPath = rest[++i];
        else throw Error('Unknown argument: ' + a);
      }
      if (!candidatesFile) throw Error('candidates requires --candidates <json-file>.');
      const loadedPool = readJson(path.resolve(candidatesFile));
      if (loadedPool && !Array.isArray(loadedPool) && Array.isArray(loadedPool.candidates)) {
        opts.candidates = loadedPool.candidates;
        if (Array.isArray(loadedPool.excludedCombinations)) {
          opts.excludedCombinations = [...loadedPool.excludedCombinations, ...opts.excludedCombinations];
        }
      } else {
        opts.candidates = loadedPool;
      }
      opts.requireCombinationCoverage = !opts.exploratory;
      const {outPath, document} = writeCandidatePool(opts);
      console.log(JSON.stringify({
        outPath,
        schema: document.schema,
        status: document.status,
        candidates: document.candidates.length,
        ...(document.combinationCoverage ? {combinationCoverage: document.combinationCoverage} : {}),
      }, null, 2));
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
