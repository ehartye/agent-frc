#!/usr/bin/env node
/**
 * Decoupled inter-phase handoff contracts, standalone phase seeders, structured return records, and advisory status.
 *
 * Schemas:
 *   - agent-frc/concept-handoff@1
 *   - agent-frc/preliminary-handoff@1
 *   - agent-frc/detailed-handoff@1
 *   - agent-frc/phase-return@1
 *
 * Advisory status (`status`) reports `standalone | synced | upstream-advanced | return-open` per phase plus Git
 * tracking state for contract inputs. It NEVER skips or caches physics or layout checks.
 */
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {writeFileAtomic} from './atomic-write.mjs';
import {benchFile, benchSchema, benchTags} from './bench-tests.mjs';
import {posix, readJson, sha256} from './lib/io-utils.mjs';

export const CONCEPT_HANDOFF_SCHEMA = 'agent-frc/concept-handoff@1';
export const PRELIMINARY_HANDOFF_SCHEMA = 'agent-frc/preliminary-handoff@1';
export const DETAILED_HANDOFF_SCHEMA = 'agent-frc/detailed-handoff@1';
export const PHASE_RETURN_SCHEMA = 'agent-frc/phase-return@1';

export const HANDOFF_MODES = ['promoted', 'standalone'];
export const RETURN_STATUSES = ['open', 'resolved', 'superseded'];
export const DRIVETRAIN_TYPES = ['swerve', 'differential', 'mecanum'];
export const PHASES = ['conceptual-design', 'preliminary-design', 'detailed-design', 'robot-code'];

const VERSION_RE = /^[1-9][0-9]{0,3}\.(0|[1-9][0-9]{0,3})$/;
const CYCLE_PHASES = ['acquire', 'retain', 'transfer', 'deliver', 'reset', 'endgame', 'park', 'service'];

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = v => typeof v === 'string' && v.trim().length > 0;
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const isVal = v => isStr(v) || isNum(v);
const nowIso = () => new Date().toISOString();

function writeJson(file, data) {
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileAtomic(file, JSON.stringify(data, null, 2).replace(/\r\n/g, '\n') + '\n');
}

function writeText(file, text) {
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileAtomic(file, String(text).replace(/\r\n/g, '\n'));
}

function slug(text, fallback = 'item') {
  const cleaned = String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

function shortHash(value) {
  return sha256(Buffer.from(JSON.stringify(value), 'utf8')).slice(0, 10);
}

function parseFrameMm(spec) {
  if (!spec) return [711.2, 711.2];
  const m = /^\s*(\d+(?:\.\d+)?)\s*[xX,]\s*(\d+(?:\.\d+)?)\s*$/.exec(String(spec));
  if (!m) throw Error('Use --frame-mm LxW in millimetres, such as 711x711.');
  const l = Number(m[1]), w = Number(m[2]);
  if (!(l > 100 && w > 100 && l < 2000 && w < 2000)) throw Error('Frame dimensions must be between 100 and 2000 mm.');
  return [l, w];
}

function findGameSelectionRel(root) {
  const def = 'kickoff/game-selection.json';
  if (existsSync(path.join(root, def))) return def;
  const kickoffDir = path.join(root, 'kickoff');
  if (existsSync(kickoffDir)) {
    const found = readdirSync(kickoffDir).sort().find(f => f.endsWith('-selection.json'));
    if (found) return 'kickoff/' + found;
  }
  return def;
}

function readGameRef(root, selectionRel) {
  const rel = selectionRel ?? findGameSelectionRel(root);
  const full = path.resolve(root, rel);
  if (!existsSync(full)) return {selectionFile: rel, season: null, snapshot: null};
  try {
    const doc = readJson(full);
    return {
      selectionFile: rel,
      season: isStr(doc?.season) ? doc.season : null,
      snapshot: isStr(doc?.snapshot) ? doc.snapshot : null,
    };
  } catch {
    return {selectionFile: rel, season: null, snapshot: null};
  }
}

function findLatestVerdict(recordsDir) {
  if (!recordsDir || !existsSync(recordsDir)) return null;
  const idx = path.join(recordsDir, 'layout-issue.json');
  if (existsSync(idx)) {
    try {
      const state = readJson(idx);
      const chosen = state?.reviewed ?? state?.latest;
      if (isStr(chosen)) {
        const vf = path.join(recordsDir, chosen, 'layout-verdict.json');
        if (existsSync(vf)) return {file: vf, data: readJson(vf)};
      }
    } catch { /* ignore */ }
  }
  const found = [];
  for (const name of readdirSync(recordsDir)) {
    const vf = path.join(recordsDir, name, 'layout-verdict.json');
    if (existsSync(vf)) found.push({file: vf, mtime: statSync(vf).mtimeMs});
  }
  found.sort((a, b) => b.mtime - a.mtime);
  return found.length ? {file: found[0].file, data: readJson(found[0].file)} : null;
}

function findPreliminaryVerdict({root, dir, judgement = null, siteBase = 'docs/preliminary-design', release = null}) {
  const recordsDir = judgement?.records?.folder ? path.resolve(root, judgement.records.folder) : path.join(dir, 'records');
  const fromRecords = findLatestVerdict(recordsDir);
  if (fromRecords) return fromRecords;
  const direct = path.join(dir, 'layout-verdict.json');
  if (existsSync(direct)) {
    try {
      return {file: direct, data: readJson(direct)};
    } catch { /* ignore unreadable */ }
  }
  const relId = isStr(release) ? release.trim() : path.basename(dir);
  if (isStr(relId)) {
    const pubVerdict = path.resolve(root, siteBase, 'releases', relId, 'layout-verdict.json');
    if (existsSync(pubVerdict)) {
      try {
        const doc = readJson(pubVerdict);
        if (doc?.schema === 'agent-frc/layout-verdict@1' && (!judgement?.issue || !doc.issue || doc.issue === judgement.issue)) {
          return {file: pubVerdict, data: doc};
        }
      } catch { /* ignore unreadable */ }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Concept Handoff (agent-frc/concept-handoff@1)
// ---------------------------------------------------------------------------

export function buildConceptHandoff({
  handoffId,
  createdAt = nowIso(),
  mode = 'promoted',
  selectionFile = null,
  studyId = null,
  candidateId = null,
  architectureName = 'Standalone Architecture',
  basis = 'Standalone conceptual handoff baseline.',
  actor = null,
  gameRef = {selectionFile: null, season: null, snapshot: null},
  conceptSnapshot = null,
  premises = [],
  designCriteriaDefaults = {minBusV: 9, massAccountingHints: {}},
} = {}) {
  const origin = {
    mode,
    selectionFile: selectionFile ?? null,
    studyId: studyId ?? null,
    candidateId: candidateId ?? null,
    architectureName: String(architectureName ?? '').trim(),
    basis: String(basis ?? '').trim(),
    actor: actor ?? null,
  };
  const resolvedGameRef = {
    selectionFile: gameRef?.selectionFile ?? null,
    season: gameRef?.season ?? null,
    snapshot: gameRef?.snapshot ?? null,
  };
  const resolvedDefaults = {
    minBusV: isNum(designCriteriaDefaults?.minBusV) ? designCriteriaDefaults.minBusV : 9,
    massAccountingHints: isObj(designCriteriaDefaults?.massAccountingHints) ? designCriteriaDefaults.massAccountingHints : {},
  };
  const idSeed = {mode, studyId, candidateId, architectureName: origin.architectureName, premisesCount: (premises ?? []).length};
  const doc = {
    schema: CONCEPT_HANDOFF_SCHEMA,
    handoffId: isStr(handoffId) ? handoffId.trim() : `ch-${slug(candidateId ?? architectureName, 'concept')}-${shortHash(idSeed)}`,
    createdAt,
    origin,
    gameRef: resolvedGameRef,
    conceptSnapshot: conceptSnapshot ?? null,
    premises: Array.isArray(premises) ? premises : [],
    designCriteriaDefaults: resolvedDefaults,
  };
  const check = validateConceptHandoff(doc);
  if (!check.ok) throw Error('Invalid concept handoff: ' + check.errors.join('; '));
  return doc;
}

export function validateConceptHandoff(doc) {
  const errors = [];
  if (!isObj(doc)) return {ok: false, errors: ['Concept handoff must be a JSON object.']};
  if (doc.schema !== CONCEPT_HANDOFF_SCHEMA) errors.push(`schema must be ${CONCEPT_HANDOFF_SCHEMA}.`);
  if (!isStr(doc.handoffId)) errors.push('handoffId must be a non-empty string.');
  if (!isStr(doc.createdAt)) errors.push('createdAt must be a non-empty ISO timestamp string.');
  if (!isObj(doc.origin)) {
    errors.push('origin must be an object.');
  } else {
    if (!HANDOFF_MODES.includes(doc.origin.mode)) errors.push(`origin.mode must be one of ${HANDOFF_MODES.join(', ')}.`);
    if (!isStr(doc.origin.architectureName)) errors.push('origin.architectureName must be a non-empty string.');
    if (!isStr(doc.origin.basis)) errors.push('origin.basis must be a non-empty string.');
    if (doc.origin.mode === 'promoted') {
      if (!isStr(doc.origin.candidateId)) errors.push('promoted concept handoff requires origin.candidateId.');
      if (!isObj(doc.conceptSnapshot)) errors.push('promoted concept handoff requires conceptSnapshot.');
    }
  }
  if (!isObj(doc.gameRef)) errors.push('gameRef must be an object.');
  if (doc.conceptSnapshot !== null && doc.conceptSnapshot !== undefined && !isObj(doc.conceptSnapshot)) {
    errors.push('conceptSnapshot must be an object or null.');
  }
  if (!Array.isArray(doc.premises)) {
    errors.push('premises must be an array.');
  } else {
    const seen = new Set();
    for (let i = 0; i < doc.premises.length; i++) {
      const p = doc.premises[i];
      if (!isObj(p) || !isStr(p.id)) {
        errors.push(`premises[${i}] must be an object with a non-empty id.`);
        continue;
      }
      if (seen.has(p.id)) errors.push(`Duplicate premise id "${p.id}" in concept handoff.`);
      seen.add(p.id);
    }
  }
  if (!isObj(doc.designCriteriaDefaults) || !isNum(doc.designCriteriaDefaults.minBusV) || doc.designCriteriaDefaults.minBusV <= 0) {
    errors.push('designCriteriaDefaults.minBusV must be a positive number.');
  }
  return {ok: errors.length === 0, errors};
}

// ---------------------------------------------------------------------------
// 2. Preliminary Handoff (agent-frc/preliminary-handoff@1)
// ---------------------------------------------------------------------------

export function buildPreliminaryHandoff({
  handoffId,
  createdAt = nowIso(),
  mode = 'promoted',
  preliminaryRelease = null,
  architectureName = 'Standalone Architecture',
  issue = null,
  gateVerdict = null,
  upstreamConceptHandoffId = null,
  frameAndDatums = {},
  envelopesMm = {},
  budgets = {},
  reservations = {},
  motionContract = {cycle: [], motions: {}, control: null, missionCases: []},
  blockout = {},
  benchTests = [],
  firstWorkItems = [],
} = {}) {
  const origin = {
    mode,
    preliminaryRelease: preliminaryRelease ?? null,
    architectureName: String(architectureName ?? '').trim(),
    issue: issue ?? null,
    gateVerdict: gateVerdict ?? null,
    upstreamConceptHandoffId: upstreamConceptHandoffId ?? null,
  };
  const resolvedMotion = {
    cycle: Array.isArray(motionContract?.cycle) ? motionContract.cycle : [],
    motions: isObj(motionContract?.motions) ? motionContract.motions : {},
    control: motionContract?.control ?? null,
    missionCases: Array.isArray(motionContract?.missionCases) ? motionContract.missionCases : [],
  };
  const idSeed = {mode, preliminaryRelease, issue, architectureName: origin.architectureName};
  const doc = {
    schema: PRELIMINARY_HANDOFF_SCHEMA,
    handoffId: isStr(handoffId) ? handoffId.trim() : `ph-${slug(preliminaryRelease ?? architectureName, 'prelim')}-${shortHash(idSeed)}`,
    createdAt,
    origin,
    frameAndDatums: isObj(frameAndDatums) ? frameAndDatums : {},
    envelopesMm: isObj(envelopesMm) ? envelopesMm : {},
    budgets: isObj(budgets) ? budgets : {},
    reservations: isObj(reservations) ? reservations : {},
    motionContract: resolvedMotion,
    blockout: isObj(blockout) ? blockout : {},
    benchTests: Array.isArray(benchTests) ? benchTests : [],
    firstWorkItems: Array.isArray(firstWorkItems) ? firstWorkItems : [],
  };
  const check = validatePreliminaryHandoff(doc);
  if (!check.ok) throw Error('Invalid preliminary handoff: ' + check.errors.join('; '));
  return doc;
}

export function validatePreliminaryHandoff(doc) {
  const errors = [];
  if (!isObj(doc)) return {ok: false, errors: ['Preliminary handoff must be a JSON object.']};
  if (doc.schema !== PRELIMINARY_HANDOFF_SCHEMA) errors.push(`schema must be ${PRELIMINARY_HANDOFF_SCHEMA}.`);
  if (!isStr(doc.handoffId)) errors.push('handoffId must be a non-empty string.');
  if (!isStr(doc.createdAt)) errors.push('createdAt must be a non-empty ISO timestamp string.');
  if (!isObj(doc.origin)) {
    errors.push('origin must be an object.');
  } else {
    if (!HANDOFF_MODES.includes(doc.origin.mode)) errors.push(`origin.mode must be one of ${HANDOFF_MODES.join(', ')}.`);
    if (!isStr(doc.origin.architectureName)) errors.push('origin.architectureName must be a non-empty string.');
    if (doc.origin.mode === 'promoted' && !isStr(doc.origin.preliminaryRelease)) {
      errors.push('promoted preliminary handoff requires origin.preliminaryRelease.');
    }
  }
  for (const key of ['frameAndDatums', 'envelopesMm', 'budgets', 'reservations', 'blockout']) {
    if (!isObj(doc[key])) errors.push(`${key} must be an object.`);
  }
  if (!isObj(doc.motionContract)) {
    errors.push('motionContract must be an object.');
  } else {
    if (!Array.isArray(doc.motionContract.cycle)) errors.push('motionContract.cycle must be an array.');
    if (!isObj(doc.motionContract.motions)) errors.push('motionContract.motions must be an object.');
    if (!Array.isArray(doc.motionContract.missionCases)) errors.push('motionContract.missionCases must be an array.');
  }
  if (!Array.isArray(doc.benchTests)) {
    errors.push('benchTests must be an array.');
  } else {
    const seen = new Set();
    for (let i = 0; i < doc.benchTests.length; i++) {
      const t = doc.benchTests[i];
      if (!isObj(t) || !isStr(t.id) || !isStr(t.measure) || !isVal(t.pass) || !isVal(t.fail) || t.pass === t.fail) {
        errors.push(`benchTests[${i}] must include id, measure, and distinct pass/fail values.`);
        continue;
      }
      if (seen.has(t.id)) errors.push(`Duplicate bench test id "${t.id}".`);
      seen.add(t.id);
    }
  }
  if (!Array.isArray(doc.firstWorkItems)) errors.push('firstWorkItems must be an array.');
  return {ok: errors.length === 0, errors};
}

export function renderPreliminaryHandoffMarkdown(handoff) {
  const check = validatePreliminaryHandoff(handoff);
  if (!check.ok) throw Error('Cannot render invalid preliminary handoff: ' + check.errors.join('; '));
  const lines = [
    `# Preliminary Design Handoff: ${handoff.origin.architectureName}`,
    '',
    `- **Handoff ID:** \`${handoff.handoffId}\``,
    `- **Mode:** \`${handoff.origin.mode}\``,
    ...(handoff.origin.preliminaryRelease ? [`- **Preliminary Release:** \`${handoff.origin.preliminaryRelease}\``] : []),
    ...(handoff.origin.issue ? [`- **Issue:** \`${handoff.origin.issue}\``] : []),
    ...(handoff.origin.gateVerdict ? [`- **Gate Verdict:** \`${handoff.origin.gateVerdict}\``] : []),
    ...(handoff.origin.upstreamConceptHandoffId ? [`- **Upstream Concept Handoff:** \`${handoff.origin.upstreamConceptHandoffId}\``] : []),
    '',
    '## Envelope & Datums (mm)',
  ];
  const envEntries = Object.entries(handoff.envelopesMm ?? {});
  if (envEntries.length) {
    for (const [k, v] of envEntries) lines.push(`- ${k}: ${v}`);
  } else {
    lines.push('- Not yet measured.');
  }
  lines.push('', '## Motion Contract');
  const motionIds = Object.keys(handoff.motionContract.motions ?? {});
  lines.push(`- Motions (${motionIds.length}): ${motionIds.join(', ') || 'none'}`);
  lines.push(`- Mission Cases: ${handoff.motionContract.missionCases.length}`);
  if (handoff.motionContract.control) {
    lines.push(`- Displaced Control: ${handoff.motionContract.control.displaced} vs ${handoff.motionContract.control.moving} during ${handoff.motionContract.control.motion}`);
  }
  lines.push('', '## Bench Tests');
  if (handoff.benchTests.length) {
    for (const t of handoff.benchTests) {
      lines.push(`- **${t.id}**: ${t.measure} (pass ${t.pass}, fail ${t.fail}${t.unit ? ' ' + t.unit : ''}${t.tag ? ', ' + t.tag : ''})`);
    }
  } else {
    lines.push('- None handed over.');
  }
  lines.push('', '## First Work Items');
  if (handoff.firstWorkItems.length) {
    for (const item of handoff.firstWorkItems) {
      lines.push(typeof item === 'string' ? `- ${item}` : `- **${item.title ?? item.id ?? 'Work item'}**${item.basis ? ': ' + item.basis : ''}`);
    }
  } else {
    lines.push('- Begin Fusion assembly packaging inside the reserved volumes.');
  }
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// 3. Detailed Handoff (agent-frc/detailed-handoff@1)
// ---------------------------------------------------------------------------

export function buildDetailedHandoff({
  handoffId,
  createdAt = nowIso(),
  mode = 'promoted',
  detailedDesign = null,
  architectureName = 'Standalone Architecture',
  fusion = null,
  readinessVerdict = null,
  coordinateFrame = {origin: 'frame-center-floor', axes: {x: 'forward', y: 'left', z: 'up'}, units: 'mm'},
  drivetrain = {type: 'swerve', modules: 4, devices: []},
  mechanisms = [],
  sensors = [],
  electrical = {minBusV: 9, branches: []},
  fabricationManifest = {processes: [], stockMaterials: []},
  verificationCases = [],
} = {}) {
  const origin = {
    mode,
    detailedDesign: detailedDesign ?? null,
    architectureName: String(architectureName ?? '').trim(),
    fusion: fusion ?? null,
    readinessVerdict: readinessVerdict ?? null,
  };
  const idSeed = {mode, detailedDesign, architectureName: origin.architectureName, drivetrainType: drivetrain?.type};
  const doc = {
    schema: DETAILED_HANDOFF_SCHEMA,
    handoffId: isStr(handoffId) ? handoffId.trim() : `dh-${slug(detailedDesign ?? architectureName, 'detailed')}-${shortHash(idSeed)}`,
    createdAt,
    origin,
    coordinateFrame: isObj(coordinateFrame) ? coordinateFrame : {},
    drivetrain: isObj(drivetrain) ? drivetrain : {},
    mechanisms: Array.isArray(mechanisms) ? mechanisms : [],
    sensors: Array.isArray(sensors) ? sensors : [],
    electrical: isObj(electrical) ? electrical : {},
    fabricationManifest: isObj(fabricationManifest) ? fabricationManifest : {},
    verificationCases: Array.isArray(verificationCases) ? verificationCases : [],
  };
  const check = validateDetailedHandoff(doc);
  if (!check.ok) throw Error('Invalid detailed handoff: ' + check.errors.join('; '));
  return doc;
}

function collectCanDevices(doc) {
  const entries = [];
  const pushIfCan = (node, label, defaultBus = 'rio') => {
    if (!isObj(node)) return;
    if (node.canId !== undefined && node.canId !== null) {
      const bus = isStr(node.canBus) ? node.canBus.trim() : isStr(node.bus) ? node.bus.trim() : defaultBus;
      entries.push({bus, canId: node.canId, label});
    }
  };
  const dtBus = isStr(doc.drivetrain?.canBus) ? doc.drivetrain.canBus.trim() : 'rio';
  pushIfCan(doc.drivetrain, 'drivetrain', dtBus);
  for (const [i, d] of (Array.isArray(doc.drivetrain?.devices) ? doc.drivetrain.devices : []).entries()) {
    pushIfCan(d, `drivetrain.devices[${i}] (${d?.name ?? 'unnamed'})`, dtBus);
  }
  for (const [i, m] of (Array.isArray(doc.drivetrain?.modulesList) ? doc.drivetrain.modulesList : []).entries()) {
    pushIfCan(m, `drivetrain.modulesList[${i}]`, dtBus);
    if (isObj(m?.driveMotor)) pushIfCan(m.driveMotor, `drivetrain.modulesList[${i}].driveMotor`, dtBus);
    if (isObj(m?.steerMotor)) pushIfCan(m.steerMotor, `drivetrain.modulesList[${i}].steerMotor`, dtBus);
    if (isObj(m?.encoder)) pushIfCan(m.encoder, `drivetrain.modulesList[${i}].encoder`, dtBus);
  }
  for (const [i, mech] of (Array.isArray(doc.mechanisms) ? doc.mechanisms : []).entries()) {
    const mName = mech?.name ?? mech?.id ?? `mechanisms[${i}]`;
    const mBus = isStr(mech?.canBus) ? mech.canBus.trim() : 'rio';
    pushIfCan(mech, mName, mBus);
    for (const [j, motor] of (Array.isArray(mech?.motors) ? mech.motors : []).entries()) {
      pushIfCan(motor, `${mName}.motors[${j}] (${motor?.name ?? 'motor'})`, mBus);
    }
    for (const [j, enc] of (Array.isArray(mech?.encoders) ? mech.encoders : []).entries()) {
      pushIfCan(enc, `${mName}.encoders[${j}] (${enc?.name ?? 'encoder'})`, mBus);
    }
  }
  for (const [i, s] of (Array.isArray(doc.sensors) ? doc.sensors : []).entries()) {
    pushIfCan(s, `sensors[${i}] (${s?.name ?? 'sensor'})`, 'rio');
  }
  const elecBus = isStr(doc.electrical?.canBus) ? doc.electrical.canBus.trim() : 'rio';
  if (doc.electrical?.pdpCanId !== undefined && doc.electrical?.pdpCanId !== null) {
    entries.push({bus: elecBus, canId: doc.electrical.pdpCanId, label: 'electrical.pdpCanId'});
  }
  for (const [i, b] of (Array.isArray(doc.electrical?.branches) ? doc.electrical.branches : []).entries()) {
    pushIfCan(b, `electrical.branches[${i}] (${b?.name ?? 'branch'})`, elecBus);
  }
  return entries;
}

function checkLimitsBlock(limits, label, errors) {
  if (!isObj(limits)) return;
  const {hardStopMin, softLimitMin, softLimitMax, hardStopMax} = limits;
  const fields = [
    ['hardStopMin', hardStopMin],
    ['softLimitMin', softLimitMin],
    ['softLimitMax', softLimitMax],
    ['hardStopMax', hardStopMax],
  ];
  for (const [k, v] of fields) {
    if (v !== undefined && v !== null && !isNum(v)) {
      errors.push(`${label}.${k} must be a finite number.`);
      return;
    }
  }
  if (isNum(hardStopMin) && isNum(softLimitMin) && hardStopMin > softLimitMin) {
    errors.push(`${label}: hardStopMin (${hardStopMin}) must be <= softLimitMin (${softLimitMin}).`);
  }
  if (isNum(softLimitMin) && isNum(softLimitMax) && softLimitMin > softLimitMax) {
    errors.push(`${label}: softLimitMin (${softLimitMin}) must be <= softLimitMax (${softLimitMax}).`);
  }
  if (isNum(softLimitMax) && isNum(hardStopMax) && softLimitMax > hardStopMax) {
    errors.push(`${label}: softLimitMax (${softLimitMax}) must be <= hardStopMax (${hardStopMax}).`);
  }
  if (isNum(hardStopMin) && isNum(hardStopMax) && hardStopMin > hardStopMax) {
    errors.push(`${label}: hardStopMin (${hardStopMin}) must be <= hardStopMax (${hardStopMax}).`);
  }
  if (isNum(hardStopMin) && isNum(softLimitMax) && hardStopMin > softLimitMax) {
    errors.push(`${label}: hardStopMin (${hardStopMin}) must be <= softLimitMax (${softLimitMax}).`);
  }
  if (isNum(softLimitMin) && isNum(hardStopMax) && softLimitMin > hardStopMax) {
    errors.push(`${label}: softLimitMin (${softLimitMin}) must be <= hardStopMax (${hardStopMax}).`);
  }
}

export function validateDetailedHandoff(doc) {
  const errors = [];
  if (!isObj(doc)) return {ok: false, errors: ['Detailed handoff must be a JSON object.']};
  if (doc.schema !== DETAILED_HANDOFF_SCHEMA) errors.push(`schema must be ${DETAILED_HANDOFF_SCHEMA}.`);
  if (!isStr(doc.handoffId)) errors.push('handoffId must be a non-empty string.');
  if (!isStr(doc.createdAt)) errors.push('createdAt must be a non-empty ISO timestamp string.');
  if (!isObj(doc.origin)) {
    errors.push('origin must be an object.');
  } else {
    if (!HANDOFF_MODES.includes(doc.origin.mode)) errors.push(`origin.mode must be one of ${HANDOFF_MODES.join(', ')}.`);
    if (!isStr(doc.origin.architectureName)) errors.push('origin.architectureName must be a non-empty string.');
    if (doc.origin.mode === 'promoted' && !isStr(doc.origin.detailedDesign)) {
      errors.push('promoted detailed handoff requires origin.detailedDesign.');
    }
  }
  for (const key of ['coordinateFrame', 'drivetrain', 'electrical', 'fabricationManifest']) {
    if (!isObj(doc[key])) errors.push(`${key} must be an object.`);
  }
  if (isObj(doc.drivetrain) && doc.drivetrain.type !== undefined && !DRIVETRAIN_TYPES.includes(doc.drivetrain.type)) {
    errors.push(`drivetrain.type must be one of ${DRIVETRAIN_TYPES.join(', ')}.`);
  }
  for (const key of ['mechanisms', 'sensors', 'verificationCases']) {
    if (!Array.isArray(doc[key])) errors.push(`${key} must be an array.`);
  }
  // Check CAN IDs: must be non-negative integers and unique per bus.
  const canMap = new Map();
  for (const entry of collectCanDevices(doc)) {
    if (!Number.isInteger(entry.canId) || entry.canId < 0 || entry.canId > 62) {
      errors.push(`Invalid CAN ID ${entry.canId} on ${entry.label}: must be an integer 0..62.`);
      continue;
    }
    const key = `${entry.bus}:${entry.canId}`;
    if (canMap.has(key)) {
      errors.push(`Duplicate CAN ID ${entry.canId} on bus "${entry.bus}": ${canMap.get(key)} and ${entry.label}.`);
    } else {
      canMap.set(key, entry.label);
    }
  }
  // Check hard/soft limit ordering on every mechanism (either on mech.limits or directly on mech).
  for (const [i, mech] of (Array.isArray(doc.mechanisms) ? doc.mechanisms : []).entries()) {
    const label = mech?.name ?? mech?.id ?? `mechanisms[${i}]`;
    if (isObj(mech?.limits)) checkLimitsBlock(mech.limits, `${label}.limits`, errors);
    checkLimitsBlock(mech, label, errors);
  }
  return {ok: errors.length === 0, errors};
}

// ---------------------------------------------------------------------------
// 4. Phase Return (agent-frc/phase-return@1)
// ---------------------------------------------------------------------------

export function validatePhaseReturn(doc) {
  const errors = [];
  if (!isObj(doc)) return {ok: false, errors: ['Phase return must be a JSON object.']};
  if (doc.schema !== PHASE_RETURN_SCHEMA) errors.push(`schema must be ${PHASE_RETURN_SCHEMA}.`);
  if (!isStr(doc.returnId)) errors.push('returnId must be a non-empty string.');
  if (!isStr(doc.createdAt)) errors.push('createdAt must be a non-empty ISO timestamp string.');
  if (!RETURN_STATUSES.includes(doc.status)) errors.push(`status must be one of ${RETURN_STATUSES.join(', ')}.`);
  if (!isStr(doc.fromPhase)) errors.push('fromPhase must be a non-empty string.');
  if (!isStr(doc.toPhase)) errors.push('toPhase must be a non-empty string.');
  if (isStr(doc.fromPhase) && isStr(doc.toPhase) && doc.fromPhase === doc.toPhase) {
    errors.push('fromPhase and toPhase must differ.');
  }
  if (!isStr(doc.fromArtifact)) errors.push('fromArtifact must be a non-empty string.');
  if (!isStr(doc.reason)) errors.push('reason must be a non-empty string.');
  if (!Array.isArray(doc.evidence)) errors.push('evidence must be an array.');
  if (!isStr(doc.requestedAction)) errors.push('requestedAction must be a non-empty string.');
  if (doc.status === 'open' && doc.resolution !== null && doc.resolution !== undefined) {
    errors.push('open phase return must have resolution: null.');
  }
  if ((doc.status === 'resolved' || doc.status === 'superseded') && (!isObj(doc.resolution) || !isStr(doc.resolution.summary))) {
    errors.push(`${doc.status} phase return requires resolution.summary.`);
  }
  return {ok: errors.length === 0, errors};
}

export function openPhaseReturn({
  returnId,
  createdAt = nowIso(),
  fromPhase,
  toPhase,
  fromArtifact,
  reason,
  evidence = [],
  requestedAction,
  outFile = null,
} = {}) {
  const idSeed = {fromPhase, toPhase, fromArtifact, reason, createdAt};
  const doc = {
    schema: PHASE_RETURN_SCHEMA,
    returnId: isStr(returnId) ? returnId.trim() : `ret-${slug(fromPhase, 'from')}-to-${slug(toPhase, 'to')}-${shortHash(idSeed)}`,
    createdAt,
    status: 'open',
    fromPhase: String(fromPhase ?? '').trim(),
    toPhase: String(toPhase ?? '').trim(),
    fromArtifact: String(fromArtifact ?? '').trim(),
    reason: String(reason ?? '').trim(),
    evidence: Array.isArray(evidence) ? evidence : [],
    requestedAction: String(requestedAction ?? '').trim(),
    resolution: null,
  };
  const check = validatePhaseReturn(doc);
  if (!check.ok) throw Error('Invalid phase return: ' + check.errors.join('; '));
  if (outFile) writeJson(outFile, doc);
  return doc;
}

export function resolvePhaseReturn(recordOrFile, {
  status = 'resolved',
  summary,
  resolvedBy = null,
  artifact = null,
  resolvedAt = nowIso(),
} = {}) {
  if (!['resolved', 'superseded'].includes(status)) {
    throw Error('Resolution status must be "resolved" or "superseded".');
  }
  const isPath = typeof recordOrFile === 'string';
  const doc = isPath ? readJson(recordOrFile) : structuredClone(recordOrFile);
  const before = validatePhaseReturn(doc);
  if (!before.ok) throw Error('Invalid phase return: ' + before.errors.join('; '));
  doc.status = status;
  doc.resolution = {
    resolvedAt,
    ...(isStr(resolvedBy) ? {resolvedBy: resolvedBy.trim()} : {}),
    summary: String(summary ?? '').trim(),
    ...(isStr(artifact) ? {artifact: artifact.trim()} : {}),
  };
  const after = validatePhaseReturn(doc);
  if (!after.ok) throw Error('Invalid resolved phase return: ' + after.errors.join('; '));
  if (isPath) writeJson(recordOrFile, doc);
  return doc;
}

// ---------------------------------------------------------------------------
// Starter Design Builder & Standalone Seeders
// ---------------------------------------------------------------------------

function buildStarterDesign({name, frameLengthMm = 711.2, frameWidthMm = 711.2}) {
  const halfL = Number((frameLengthMm / 2).toFixed(2));
  const halfW = Number((frameWidthMm / 2).toFixed(2));
  return {
    schema: 'frc-design-kernel/design@1',
    name,
    datum: {origin: 'frame-center-floor', axes: {x: 'forward', y: 'left', z: 'up'}},
    groups: {
      chassis: {role: 'structure', massKg: {value: 12, assumed: [10, 14]}},
      bumper: {role: 'bumper', massKg: {value: 6, assumed: [5, 7]}},
      drive: {role: 'drive', massKg: {value: 10, assumed: [9, 11]}},
      battery: {role: 'battery', massKg: {value: 6.2, assumed: [5.9, 6.5]}},
      mechanism: {role: 'mechanism', massKg: {value: 8, assumed: [6, 10]}},
      payload: {role: 'payload', massKg: {value: 0.5, assumed: [0.4, 0.6]}},
    },
    mounts: [
      {group: 'mechanism', on: 'chassis', atMm: [0, 0, 120], note: 'Starter mechanism mount on chassis.'},
    ],
    solids: [
      {name: 'frame_rails', group: 'chassis', shape: {kind: 'box', fromMm: [-halfL, -halfW, 40], toMm: [halfL, halfW, 120]}},
      {name: 'bumper_shell', group: 'bumper', shape: {kind: 'box', fromMm: [-(halfL + 82), -(halfW + 82), 30], toMm: [halfL + 82, halfW + 82, 160]}},
      {name: 'drive_pod', group: 'drive', shape: {kind: 'box', fromMm: [-halfL + 50, -halfW + 50, 0], toMm: [halfL - 50, halfW - 50, 90]}},
      {name: 'battery_pack', group: 'battery', shape: {kind: 'box', fromMm: [-100, -90, 120], toMm: [100, 90, 260]}},
      {name: 'intake_arm', group: 'mechanism', shape: {kind: 'box', fromMm: [halfL - 120, -180, 130], toMm: [halfL - 20, 180, 260]}},
      {name: 'game_piece', group: 'payload', shape: {kind: 'box', fromMm: [halfL + 20, -80, 130], toMm: [halfL + 160, 80, 270]}},
    ],
    fixtures: [],
    battery: {nominalV: 12.6, internalOhm: {value: 0.018, assumed: [0.015, 0.025]}},
    motors: {
      starter_motor: {
        note: 'Starter brushless motor.',
        ktNmPerA: {value: 0.018, assumed: [0.017, 0.019]},
        ohm: {value: 0.05, assumed: [0.045, 0.06]},
        keVsPerRad: {value: 0.018, assumed: [0.017, 0.019]},
      },
    },
    drives: {
      drivetrain: {
        motor: 'starter_motor',
        motorSolid: 'drive_pod',
        count: 4,
        gear: 6.75,
        efficiency: {value: 0.85, assumed: [0.75, 0.92]},
        supplyLimitA: 40,
        radiusMm: 50.8,
        movingKg: {value: 42.7, assumed: [36.3, 49.1]},
      },
    },
    poses: {
      stowed: {},
      deployed: {mechanism: {translateMm: [120, 0, 0]}},
    },
    motions: {
      acquire: {from: 'stowed', to: 'deployed', durationS: 0.5, moves: {mechanism: {translateMm: [120, 0, 0]}}},
      park: {from: 'stowed', to: 'stowed', durationS: 0.2, moves: {}},
    },
  };
}

function buildStarterRequirements(root, reqPath, gameRel) {
  if (existsSync(reqPath)) return false;
  writeJson(reqPath, {
    schema: 'agent-frc/design-criteria@1',
    basis: 'Starter design criteria scaffolded standalone; verify against kickoff game limits.',
    minBusV: 9,
    game: {file: gameRel},
    massAccounting: {
      BATTERY: {groups: ['battery'], basis: 'Starter battery group.'},
      BUMPERS: {groups: ['bumper'], basis: 'Starter bumper group.'},
    },
  });
  return true;
}

export function seedPreliminary({
  projectRoot,
  release,
  designName,
  frameMm = null,
  outDir = 'cad/preliminary-design',
  requirementsFile = null,
}) {
  if (!VERSION_RE.test(release ?? '')) throw Error('Use MAJOR.MINOR as the release version, such as 1.0.');
  if (!isStr(designName)) throw Error('Supply --design-name "NAME" for standalone preliminary seed.');
  const root = path.resolve(projectRoot);
  const [frameLengthMm, frameWidthMm] = parseFrameMm(frameMm);
  const baseDir = path.resolve(root, outDir);
  const releaseDir = path.join(baseDir, 'releases', release);
  mkdirSync(releaseDir, {recursive: true});
  const prefix = posix(path.relative(root, releaseDir)) + '/';
  const gameRel = findGameSelectionRel(root);
  const gameRef = readGameRef(root, gameRel);
  const reqPath = requirementsFile ? path.resolve(root, requirementsFile) : path.join(baseDir, 'requirements.json');
  const reqRel = posix(path.relative(root, reqPath));

  const handoff = buildConceptHandoff({
    mode: 'standalone',
    architectureName: designName.trim(),
    basis: `Standalone preliminary design baseline for ${designName.trim()} (${release}).`,
    gameRef,
    conceptSnapshot: null,
    premises: [],
    designCriteriaDefaults: {minBusV: 9, massAccountingHints: {BATTERY: ['battery'], BUMPERS: ['bumper']}},
  });
  writeJson(path.join(releaseDir, 'concept-handoff.json'), handoff);

  const design = buildStarterDesign({name: `${designName.trim()} ${release}`, frameLengthMm, frameWidthMm});
  writeJson(path.join(releaseDir, 'design.json'), design);
  const scaffoldedRequirements = buildStarterRequirements(root, reqPath, gameRel);

  writeText(
    path.join(releaseDir, 'narrative.md'),
    `# ${designName.trim()} (${release})\n\nStandalone preliminary design seeded without an upstream concept study.\n`,
  );
  writeJson(path.join(releaseDir, 'page.json'), {
    schema: 'agent-frc/review-page@1',
    title: `${designName.trim()} ${release}`,
    context: 'Standalone preliminary design baseline',
    architecture: `${designName.trim()} (${frameLengthMm} mm x ${frameWidthMm} mm frame)`,
    focus: 'Verify clearances, mass, power, and mission cases before marking effective.',
    notes: ['Seeded standalone via phase-contracts.mjs prelim-seed.'],
  });
  const cycle = CYCLE_PHASES.map(phase => (phase === 'acquire' || phase === 'park'
    ? {phase, motions: [phase]}
    : {phase, notApplicable: `Standalone starter blockout has no separate ${phase} motion yet.`}));
  const judgement = {
    schema: 'agent-frc/layout-judgement@2',
    issue: `${slug(designName, 'prelim')}-${release}`,
    source: {file: prefix + 'design.json'},
    records: {folder: prefix + 'records'},
    requirements: {file: reqRel},
    narrative: {
      file: prefix + 'narrative.md',
      objectives: [
        {
          objective: 'Acquire and park inside frame and mass bounds',
          disposition: 'represented',
          basis: 'Standalone preliminary seed objective.',
        },
      ],
    },
    conceptHandoff: {file: prefix + 'concept-handoff.json'},
    premises: [],
    rules: {minGapMm: 1, depth: 9, allowanceBasis: 'Starter 1 mm packaging reserve for standalone blockout', pathToleranceMm: 40},
    purposes: {park: ['park']},
    cycle,
    control: {
      motion: 'acquire',
      displaced: 'frame_rails',
      moving: 'intake_arm',
      offsetMm: [120, 0, 120],
      basis: 'Shift fixed frame_rails into intake_arm during acquire to verify clearance rejection.',
    },
    missionCases: [],
    risks: [
      {
        id: 'starter-trials-needed',
        risk: 'Standalone starter blockout has no physical trials authored yet.',
        closedBy: 'Author physical trials under design.trials and declare missionCases in judgement.json before marking effective.',
      },
    ],
    page: {file: prefix + 'page.json'},
  };
  writeJson(path.join(releaseDir, 'judgement.json'), judgement);
  return {
    releaseDir,
    handoffFile: prefix + 'concept-handoff.json',
    designFile: prefix + 'design.json',
    judgementFile: prefix + 'judgement.json',
    requirementsFile: reqRel,
    scaffoldedRequirements,
    handoff,
  };
}

export function extractPreliminaryHandoff({projectRoot, release, inputsDir, designName, siteBase = 'docs/preliminary-design'}) {
  const root = path.resolve(projectRoot);
  const dir = inputsDir ? path.resolve(root, inputsDir) : path.join(root, 'cad/preliminary-design/releases', release);
  if (!existsSync(path.join(dir, 'judgement.json'))) {
    throw Error('No judgement.json found in ' + posix(path.relative(root, dir)));
  }
  const judgement = readJson(path.join(dir, 'judgement.json'));
  const designPath = path.resolve(root, judgement.source?.file ?? posix(path.relative(root, path.join(dir, 'design.json'))));
  const design = existsSync(designPath) ? readJson(designPath) : {};
  const latestVerdict = findPreliminaryVerdict({root, dir, judgement, siteBase, release});
  const verdict = latestVerdict?.data ?? null;
  let upstreamConceptHandoffId = null;
  if (judgement.conceptHandoff?.file) {
    const chPath = path.resolve(root, judgement.conceptHandoff.file);
    if (existsSync(chPath)) {
      try { upstreamConceptHandoffId = readJson(chPath)?.handoffId ?? null; } catch { /* ignore */ }
    }
  }
  const risksFile = existsSync(path.join(dir, 'missions.json')) ? path.join(dir, 'missions.json') : path.join(dir, 'judgement.json');
  const risks = readJson(risksFile)?.risks ?? [];
  const benchTests = (Array.isArray(risks) ? risks : [])
    .filter(r => isObj(r) && isStr(r.id) && !isStr(r.closedBy) && isObj(r.benchTest) &&
      isStr(r.benchTest.measure) && isVal(r.benchTest.pass) && isVal(r.benchTest.fail) && r.benchTest.pass !== r.benchTest.fail)
    .map(r => ({
      id: r.id,
      ...(isStr(r.risk) ? {risk: r.risk} : {}),
      measure: r.benchTest.measure,
      pass: r.benchTest.pass,
      fail: r.benchTest.fail,
      ...(isStr(r.benchTest.unit) ? {unit: r.benchTest.unit} : {}),
      ...(benchTags.includes(r.benchTest.tag) ? {tag: r.benchTest.tag} : {}),
    }));

  const envelopesMm = isObj(verdict?.envelope) ? {...verdict.envelope} : {};
  const archName = designName ?? (isStr(design?.name) ? design.name.replace(/\s+\d+\.\d+$/, '') : judgement.issue ?? 'Preliminary Architecture');
  const reqPath = judgement.requirements?.file ? path.resolve(root, judgement.requirements.file) : null;
  const reqDoc = reqPath && existsSync(reqPath) ? readJson(reqPath) : null;

  return buildPreliminaryHandoff({
    mode: 'promoted',
    preliminaryRelease: release ?? path.basename(dir),
    architectureName: archName,
    issue: judgement.issue ?? null,
    gateVerdict: verdict?.status ?? null,
    upstreamConceptHandoffId,
    frameAndDatums: {
      datum: design?.datum ?? null,
      mounts: Array.isArray(design?.mounts) ? design.mounts : [],
      ...envelopesMm,
    },
    envelopesMm,
    budgets: {
      minBusV: reqDoc?.minBusV ?? 9,
      massRangeKg: verdict?.weight?.rangeKg ?? null,
      massLimits: Array.isArray(verdict?.weight?.limits) ? verdict.weight.limits : [],
      massAccounting: reqDoc?.massAccounting ?? {},
    },
    reservations: {
      groups: design?.groups ?? {},
      solidsCount: Array.isArray(design?.solids) ? design.solids.length : 0,
    },
    motionContract: {
      cycle: Array.isArray(judgement.cycle) ? judgement.cycle : [],
      motions: design?.motions ?? {},
      control: judgement.control ?? null,
      missionCases: Array.isArray(judgement.missionCases) ? judgement.missionCases : [],
    },
    blockout: {
      designFile: judgement.source?.file ?? null,
      judgementFile: posix(path.relative(root, path.join(dir, 'judgement.json'))),
      verdictFile: latestVerdict ? posix(path.relative(root, latestVerdict.file)) : null,
    },
    benchTests,
    firstWorkItems: benchTests.map(t => ({
      id: `bench-${t.id}`,
      title: `Plan and run bench test: ${t.id}`,
      basis: `${t.measure} (pass ${t.pass}, fail ${t.fail}${t.unit ? ' ' + t.unit : ''})`,
    })),
  });
}

export function seedDetailed({
  projectRoot,
  design,
  fromPreliminary = null,
  standalone = false,
  designName = null,
  frameMm = null,
  outDir = 'cad/detailed-design/designs',
}) {
  if (!VERSION_RE.test(design ?? '')) throw Error('Use MAJOR.MINOR as the detailed design ID, such as 1.0.');
  if (!standalone && !isStr(fromPreliminary)) {
    throw Error('Supply either --from-preliminary <HANDOFF.json|RELEASE> or --standalone.');
  }
  const root = path.resolve(projectRoot);
  const destDir = path.resolve(root, outDir, design);
  mkdirSync(destDir, {recursive: true});
  const prefix = posix(path.relative(root, destDir)) + '/';
  const gameRel = findGameSelectionRel(root);

  let handoff;
  let sourceDesignObj = null;
  let sourceJudgement = null;
  let sourceReqDoc = null;

  if (standalone) {
    if (!isStr(designName)) throw Error('Supply --design-name "NAME" with --standalone.');
    const [frameLengthMm, frameWidthMm] = parseFrameMm(frameMm);
    sourceDesignObj = buildStarterDesign({name: `${designName.trim()} ${design}`, frameLengthMm, frameWidthMm});
    handoff = buildPreliminaryHandoff({
      mode: 'standalone',
      preliminaryRelease: null,
      architectureName: designName.trim(),
      issue: `${slug(designName, 'detailed')}-${design}`,
      gateVerdict: null,
      upstreamConceptHandoffId: null,
      frameAndDatums: {datum: sourceDesignObj.datum, mounts: sourceDesignObj.mounts, frameLengthMm, frameWidthMm},
      envelopesMm: {frameLengthMm, frameWidthMm},
      budgets: {minBusV: 9, massRangeKg: null, massLimits: [], massAccounting: {}},
      reservations: {groups: sourceDesignObj.groups, solidsCount: sourceDesignObj.solids.length},
      motionContract: {
        cycle: CYCLE_PHASES.map(phase => (phase === 'acquire' || phase === 'park'
          ? {phase, motions: [phase]}
          : {phase, notApplicable: `Standalone detailed starter has no separate ${phase} motion yet.`})),
        motions: sourceDesignObj.motions,
        control: {
          motion: 'acquire',
          displaced: 'frame_rails',
          moving: 'intake_arm',
          offsetMm: [120, 0, 120],
          basis: 'Shift fixed frame_rails into intake_arm during acquire to verify clearance rejection.',
        },
        missionCases: [],
      },
      blockout: {},
      benchTests: [],
      firstWorkItems: [{id: 'fusion-export', title: 'Register Fusion authority archive and export STEP', basis: 'Standalone detailed design start.'}],
    });
  } else {
    const candidatePath = path.resolve(root, fromPreliminary);
    if (existsSync(candidatePath) && statSync(candidatePath).isFile()) {
      handoff = readJson(candidatePath);
      const v = validatePreliminaryHandoff(handoff);
      if (!v.ok) throw Error('Invalid preliminary handoff file: ' + v.errors.join('; '));
    } else if (VERSION_RE.test(fromPreliminary)) {
      const prelimDir = path.join(root, 'cad/preliminary-design/releases', fromPreliminary);
      const existingHandoff = path.join(prelimDir, 'preliminary-handoff.json');
      if (existsSync(existingHandoff)) {
        handoff = readJson(existingHandoff);
        const v = validatePreliminaryHandoff(handoff);
        if (!v.ok) throw Error('Invalid preliminary handoff file: ' + v.errors.join('; '));
      } else {
        handoff = extractPreliminaryHandoff({projectRoot: root, release: fromPreliminary, designName});
      }
    } else {
      throw Error(`Cannot resolve --from-preliminary "${fromPreliminary}" as a handoff JSON file or preliminary release version.`);
    }
    if (handoff.blockout?.designFile) {
      const p = path.resolve(root, handoff.blockout.designFile);
      if (existsSync(p)) sourceDesignObj = readJson(p);
    }
    if (handoff.blockout?.judgementFile) {
      const p = path.resolve(root, handoff.blockout.judgementFile);
      if (existsSync(p)) sourceJudgement = readJson(p);
    }
    if (sourceJudgement?.requirements?.file) {
      const p = path.resolve(root, sourceJudgement.requirements.file);
      if (existsSync(p)) sourceReqDoc = readJson(p);
    }
  }

  const title = designName?.trim() || handoff.origin.architectureName;
  const designObj = sourceDesignObj
    ? {...structuredClone(sourceDesignObj), name: `${title} ${design}`}
    : buildStarterDesign({
        name: `${title} ${design}`,
        frameLengthMm: handoff.envelopesMm?.frameLengthMm ?? 711.2,
        frameWidthMm: handoff.envelopesMm?.frameWidthMm ?? 711.2,
      });

  writeJson(path.join(destDir, 'preliminary-handoff.json'), handoff);
  writeJson(path.join(destDir, 'design.json'), designObj);

  const reqPath = path.join(destDir, 'requirements.json');
  if (sourceReqDoc) {
    writeJson(reqPath, sourceReqDoc);
  } else {
    buildStarterRequirements(root, reqPath, gameRel);
  }

  writeText(
    path.join(destDir, 'narrative.md'),
    `# ${title} (${design})\n\nDetailed design seeded ${handoff.origin.mode === 'standalone' ? 'standalone' : `from preliminary release \`${handoff.origin.preliminaryRelease}\``}.\n`,
  );
  writeJson(path.join(destDir, 'page.json'), {
    schema: 'agent-frc/review-page@1',
    title: `${title} ${design}`,
    context: handoff.origin.mode === 'standalone'
      ? 'Standalone detailed design'
      : `Detailed design built from preliminary release ${handoff.origin.preliminaryRelease}`,
    architecture: title,
    focus: 'Verify Fusion assembly solids, clearances, bench tests, and mechanical readiness.',
    notes: [`Seeded via phase-contracts.mjs detailed-seed (${handoff.origin.mode}).`],
  });

  const cycle = handoff.motionContract?.cycle?.length
    ? handoff.motionContract.cycle
    : CYCLE_PHASES.map(phase => (phase === 'acquire' || phase === 'park'
      ? {phase, motions: [phase]}
      : {phase, notApplicable: `No separate ${phase} motion.`}));
  const control = handoff.motionContract?.control ?? {
    motion: 'acquire',
    displaced: 'frame_rails',
    moving: 'intake_arm',
    offsetMm: [120, 0, 120],
    basis: 'Displaced control for detailed layout verification.',
  };

  const judgement = {
    schema: 'agent-frc/layout-judgement@2',
    issue: `${slug(title, 'detailed')}-detailed-${design}`,
    source: {file: prefix + 'design.json'},
    records: {folder: prefix + 'records'},
    requirements: {file: prefix + 'requirements.json'},
    narrative: {
      file: prefix + 'narrative.md',
      objectives: sourceJudgement?.narrative?.objectives?.length
        ? sourceJudgement.narrative.objectives
        : [{objective: 'Meet mechanical readiness and layout bounds', disposition: 'represented', basis: 'Detailed design objective.'}],
    },
    premises: [],
    rules: sourceJudgement?.rules ?? {minGapMm: 1, depth: 9, allowanceBasis: 'Detailed design clearance reserve', pathToleranceMm: 40},
    purposes: sourceJudgement?.purposes ?? {park: ['park']},
    cycle,
    control,
    missionCases: Array.isArray(handoff.motionContract?.missionCases) ? handoff.motionContract.missionCases : [],
    risks: [],
    page: {file: prefix + 'page.json'},
  };
  writeJson(path.join(destDir, 'judgement.json'), judgement);

  const benchRecord = {
    schema: benchSchema,
    design,
    preliminary: handoff.origin.mode === 'standalone' ? 'standalone' : handoff.origin.preliminaryRelease,
    source: prefix + 'preliminary-handoff.json',
    tests: (handoff.benchTests ?? []).map(t => ({
      id: t.id,
      ...(isStr(t.risk) ? {risk: t.risk} : {}),
      measure: t.measure,
      pass: t.pass,
      fail: t.fail,
      ...(isStr(t.unit) ? {unit: t.unit} : {}),
      tag: benchTags.includes(t.tag) ? t.tag : null,
      owner: '',
      plan: '',
      result: null,
    })),
  };
  writeJson(path.join(destDir, benchFile), benchRecord);

  return {
    destDir,
    handoffFile: prefix + 'preliminary-handoff.json',
    designFile: prefix + 'design.json',
    judgementFile: prefix + 'judgement.json',
    benchTestsFile: prefix + benchFile,
    handoff,
  };
}

export function extractDetailedHandoff({projectRoot, design, inputsDir, designName, drivetrainType = 'swerve'}) {
  const root = path.resolve(projectRoot);
  const dir = inputsDir ? path.resolve(root, inputsDir) : path.join(root, 'cad/detailed-design/designs', design);
  const pubDir = design ? path.join(root, 'docs/detailed-design/designs', design) : null;
  const designRecord = pubDir && existsSync(path.join(pubDir, 'design.json')) ? readJson(path.join(pubDir, 'design.json')) : null;
  const readiness = pubDir && existsSync(path.join(pubDir, 'readiness.json')) ? readJson(path.join(pubDir, 'readiness.json')) : null;
  const sourceDesign = existsSync(path.join(dir, 'design.json')) ? readJson(path.join(dir, 'design.json')) : {};
  const bench = existsSync(path.join(dir, benchFile)) ? readJson(path.join(dir, benchFile)) : null;

  const archName = designName ?? (isStr(sourceDesign?.name) ? sourceDesign.name.replace(/\s+\d+\.\d+$/, '') : design ?? 'Detailed Architecture');
  const mechanisms = Object.entries(sourceDesign?.groups ?? {})
    .filter(([, g]) => g?.role === 'mechanism')
    .map(([name]) => ({name, motors: [], limits: null}));

  const verificationCases = (bench?.tests ?? []).map(t => ({
    id: t.id,
    name: t.measure,
    kind: t.tag ?? 'bench-test',
    criterion: `pass ${t.pass}, fail ${t.fail}${t.unit ? ' ' + t.unit : ''}`,
  }));

  return buildDetailedHandoff({
    mode: 'promoted',
    detailedDesign: design ?? path.basename(dir),
    architectureName: archName,
    fusion: designRecord?.fusion ?? null,
    readinessVerdict: readiness?.showcaseEligibility ?? null,
    coordinateFrame: sourceDesign?.datum ?? {origin: 'frame-center-floor', axes: {x: 'forward', y: 'left', z: 'up'}, units: 'mm'},
    drivetrain: {type: drivetrainType, modules: drivetrainType === 'swerve' ? 4 : 2, devices: []},
    mechanisms,
    sensors: [],
    electrical: {minBusV: 9, branches: []},
    fabricationManifest: {processes: [], stockMaterials: []},
    verificationCases,
  });
}

export function seedRobotCode({
  projectRoot,
  fromDetailed = null,
  standalone = false,
  drivetrain = 'swerve',
  designName = 'Standalone Robot',
  outFile = 'robot-code/detailed-handoff.json',
}) {
  if (!standalone && !isStr(fromDetailed)) {
    throw Error('Supply either --from-detailed <HANDOFF.json|DESIGN_ID> or --standalone.');
  }
  if (!DRIVETRAIN_TYPES.includes(drivetrain)) {
    throw Error(`--drivetrain must be one of ${DRIVETRAIN_TYPES.join(', ')}.`);
  }
  const root = path.resolve(projectRoot);
  let handoff;
  if (standalone) {
    const dtDevices = drivetrain === 'swerve'
      ? [
          {name: 'fl_drive', canId: 1}, {name: 'fl_steer', canId: 2},
          {name: 'fr_drive', canId: 3}, {name: 'fr_steer', canId: 4},
          {name: 'bl_drive', canId: 5}, {name: 'bl_steer', canId: 6},
          {name: 'br_drive', canId: 7}, {name: 'br_steer', canId: 8},
        ]
      : drivetrain === 'mecanum'
        ? [{name: 'fl', canId: 1}, {name: 'fr', canId: 2}, {name: 'bl', canId: 3}, {name: 'br', canId: 4}]
        : [{name: 'left_leader', canId: 1}, {name: 'right_leader', canId: 2}];
    handoff = buildDetailedHandoff({
      mode: 'standalone',
      detailedDesign: null,
      architectureName: designName.trim(),
      fusion: null,
      readinessVerdict: null,
      coordinateFrame: {origin: 'frame-center-floor', axes: {x: 'forward', y: 'left', z: 'up'}, units: 'mm'},
      drivetrain: {type: drivetrain, modules: drivetrain === 'differential' ? 2 : 4, devices: dtDevices},
      mechanisms: [],
      sensors: [],
      electrical: {pdpCanId: 0, minBusV: 9, branches: []},
      fabricationManifest: {processes: [], stockMaterials: []},
      verificationCases: [],
    });
  } else {
    const candidatePath = path.resolve(root, fromDetailed);
    if (existsSync(candidatePath) && statSync(candidatePath).isFile()) {
      handoff = readJson(candidatePath);
      const v = validateDetailedHandoff(handoff);
      if (!v.ok) throw Error('Invalid detailed handoff: ' + v.errors.join('; '));
    } else if (VERSION_RE.test(fromDetailed)) {
      const detDir = path.join(root, 'cad/detailed-design/designs', fromDetailed);
      const existing = path.join(detDir, 'detailed-handoff.json');
      if (existsSync(existing)) {
        handoff = readJson(existing);
        const v = validateDetailedHandoff(handoff);
        if (!v.ok) throw Error('Invalid detailed handoff: ' + v.errors.join('; '));
      } else {
        handoff = extractDetailedHandoff({projectRoot: root, design: fromDetailed, designName, drivetrainType: drivetrain});
      }
    } else {
      throw Error(`Cannot resolve --from-detailed "${fromDetailed}" as a handoff JSON file or detailed design ID.`);
    }
  }
  const check = validateDetailedHandoff(handoff);
  if (!check.ok) throw Error('Invalid detailed handoff: ' + check.errors.join('; '));
  const dest = path.resolve(root, outFile);
  writeJson(dest, handoff);
  return {file: posix(path.relative(root, dest)), handoff};
}

// ---------------------------------------------------------------------------
// 5. Advisory Handoff Status (NEVER skips or caches checks)
// ---------------------------------------------------------------------------

function gitTrackState(root, relPath) {
  const full = path.resolve(root, relPath);
  if (!existsSync(full)) return 'missing';
  try {
    const tracked = execFileSync('git', ['-C', root, 'ls-files', '--error-unmatch', '--', relPath],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
    if (tracked) return 'tracked';
  } catch { /* not tracked */ }
  try {
    execFileSync('git', ['-C', root, 'check-ignore', '-q', '--', relPath],
      {encoding: 'utf8', stdio: ['ignore', 'ignore', 'ignore']});
    return 'ignored';
  } catch { /* not ignored */ }
  return 'untracked';
}

function listReturnFiles(root) {
  const returns = [];
  const searchDirs = [path.join(root, 'returns'), path.join(root, 'kickoff/returns'), path.join(root, 'cad/returns')];
  for (const dir of searchDirs) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith('.json')) continue;
      const full = path.join(dir, name);
      try {
        const doc = readJson(full);
        if (doc?.schema === PHASE_RETURN_SCHEMA) {
          returns.push({file: posix(path.relative(root, full)), doc});
        }
      } catch { /* ignore unreadable */ }
    }
  }
  return returns;
}

function latestSubdir(baseDir) {
  if (!existsSync(baseDir)) return null;
  const dirs = readdirSync(baseDir, {withFileTypes: true})
    .filter(d => d.isDirectory() && VERSION_RE.test(d.name))
    .map(d => d.name)
    .sort((a, b) => {
      const [am, an] = a.split('.').map(Number);
      const [bm, bn] = b.split('.').map(Number);
      return am !== bm ? am - bm : an - bn;
    });
  return dirs.at(-1) ?? null;
}

export function computeHandoffStatus(projectRoot) {
  const root = path.resolve(projectRoot);
  const returns = listReturnFiles(root);
  const openReturnsFor = phase => returns.filter(r => r.doc.status === 'open' && (r.doc.toPhase === phase || r.doc.fromPhase === phase));

  const gitTracking = {};
  const track = rel => { if (rel) gitTracking[rel] = gitTrackState(root, rel); };

  // Conceptual phase: latest handoff under kickoff/handoffs/
  const kickoffHandoffsDir = path.join(root, 'kickoff/handoffs');
  const conceptHandoffs = [];
  if (existsSync(kickoffHandoffsDir)) {
    for (const name of readdirSync(kickoffHandoffsDir).sort()) {
      if (!name.endsWith('.json')) continue;
      const full = path.join(kickoffHandoffsDir, name);
      const rel = posix(path.relative(root, full));
      track(rel);
      try {
        const doc = readJson(full);
        if (doc?.schema === CONCEPT_HANDOFF_SCHEMA) conceptHandoffs.push({file: rel, doc});
      } catch { /* ignore */ }
    }
  }
  const latestConcept = conceptHandoffs.sort((a, b) => String(a.doc.createdAt).localeCompare(String(b.doc.createdAt))).at(-1) ?? null;

  // Preliminary phase: latest release under cad/preliminary-design/releases/
  const prelimReleasesDir = path.join(root, 'cad/preliminary-design/releases');
  const latestPrelimId = latestSubdir(prelimReleasesDir);
  let prelimStatus = 'not-started';
  let prelimConceptHandoff = null;
  let prelimHandoff = null;
  if (latestPrelimId) {
    const pDir = path.join(prelimReleasesDir, latestPrelimId);
    const chRel = posix(path.relative(root, path.join(pDir, 'concept-handoff.json')));
    const phRel = posix(path.relative(root, path.join(pDir, 'preliminary-handoff.json')));
    if (existsSync(path.join(pDir, 'concept-handoff.json'))) {
      track(chRel);
      try { prelimConceptHandoff = readJson(path.join(pDir, 'concept-handoff.json')); } catch { /* ignore */ }
    }
    if (existsSync(path.join(pDir, 'preliminary-handoff.json'))) {
      track(phRel);
      try { prelimHandoff = readJson(path.join(pDir, 'preliminary-handoff.json')); } catch { /* ignore */ }
    }
    if (openReturnsFor('preliminary-design').length) {
      prelimStatus = 'return-open';
    } else if (prelimConceptHandoff?.origin?.mode === 'standalone') {
      prelimStatus = 'standalone';
    } else if (latestConcept && prelimConceptHandoff && latestConcept.doc.handoffId !== prelimConceptHandoff.handoffId) {
      prelimStatus = 'upstream-advanced';
    } else {
      prelimStatus = 'synced';
    }
  }

  // Detailed phase: latest design under cad/detailed-design/designs/
  const detailedDir = path.join(root, 'cad/detailed-design/designs');
  const latestDetailedId = latestSubdir(detailedDir);
  let detailedStatus = 'not-started';
  let detailedPrelimHandoff = null;
  let detailedHandoff = null;
  if (latestDetailedId) {
    const dDir = path.join(detailedDir, latestDetailedId);
    const phRel = posix(path.relative(root, path.join(dDir, 'preliminary-handoff.json')));
    const dhRel = posix(path.relative(root, path.join(dDir, 'detailed-handoff.json')));
    if (existsSync(path.join(dDir, 'preliminary-handoff.json'))) {
      track(phRel);
      try { detailedPrelimHandoff = readJson(path.join(dDir, 'preliminary-handoff.json')); } catch { /* ignore */ }
    }
    if (existsSync(path.join(dDir, 'detailed-handoff.json'))) {
      track(dhRel);
      try { detailedHandoff = readJson(path.join(dDir, 'detailed-handoff.json')); } catch { /* ignore */ }
    }
    if (openReturnsFor('detailed-design').length) {
      detailedStatus = 'return-open';
    } else if (detailedPrelimHandoff?.origin?.mode === 'standalone') {
      detailedStatus = 'standalone';
    } else if (prelimHandoff && detailedPrelimHandoff && prelimHandoff.handoffId !== detailedPrelimHandoff.handoffId) {
      detailedStatus = 'upstream-advanced';
    } else if (latestPrelimId && detailedPrelimHandoff?.origin?.preliminaryRelease && latestPrelimId !== detailedPrelimHandoff.origin.preliminaryRelease) {
      detailedStatus = 'upstream-advanced';
    } else {
      detailedStatus = 'synced';
    }
  }

  // Robot-code phase: robot-code/detailed-handoff.json
  const rcRel = 'robot-code/detailed-handoff.json';
  const rcPath = path.join(root, rcRel);
  let robotCodeStatus = 'not-started';
  let rcHandoff = null;
  if (existsSync(rcPath)) {
    track(rcRel);
    try { rcHandoff = readJson(rcPath); } catch { /* ignore */ }
    if (openReturnsFor('robot-code').length) {
      robotCodeStatus = 'return-open';
    } else if (rcHandoff?.origin?.mode === 'standalone') {
      robotCodeStatus = 'standalone';
    } else if (detailedHandoff && rcHandoff && detailedHandoff.handoffId !== rcHandoff.handoffId) {
      robotCodeStatus = 'upstream-advanced';
    } else if (latestDetailedId && rcHandoff?.origin?.detailedDesign && latestDetailedId !== rcHandoff.origin.detailedDesign) {
      robotCodeStatus = 'upstream-advanced';
    } else {
      robotCodeStatus = 'synced';
    }
  }

  const conceptualStatus = openReturnsFor('conceptual-design').length
    ? 'return-open'
    : latestConcept ? 'synced' : 'not-started';

  for (const r of returns) track(r.file);

  return {
    advisory: true,
    phases: {
      'conceptual-design': {status: conceptualStatus, latestHandoffId: latestConcept?.doc.handoffId ?? null, latestFile: latestConcept?.file ?? null},
      'preliminary-design': {status: prelimStatus, latestRelease: latestPrelimId, handoffId: prelimHandoff?.handoffId ?? null, upstreamConceptHandoffId: prelimConceptHandoff?.handoffId ?? null},
      'detailed-design': {status: detailedStatus, latestDesign: latestDetailedId, handoffId: detailedHandoff?.handoffId ?? null, upstreamPreliminaryHandoffId: detailedPrelimHandoff?.handoffId ?? null},
      'robot-code': {status: robotCodeStatus, handoffId: rcHandoff?.handoffId ?? null, file: existsSync(rcPath) ? rcRel : null},
    },
    openReturns: returns.filter(r => r.doc.status === 'open').map(r => ({
      returnId: r.doc.returnId,
      fromPhase: r.doc.fromPhase,
      toPhase: r.doc.toPhase,
      reason: r.doc.reason,
      file: r.file,
    })),
    gitTracking,
  };
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

function parseArgs(args) {
  const opts = {_: [], evidence: []};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--standalone') { opts.standalone = true; continue; }
    if (arg.startsWith('--')) {
      const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      const val = args[++i];
      if (val === undefined) throw Error(`Missing value for ${arg}.`);
      if (key === 'evidence') opts.evidence.push(val);
      else opts[key] = val;
    } else {
      opts._.push(arg);
    }
  }
  return opts;
}

export function main(args, {cwd = process.cwd(), log = console.log, error = console.error} = {}) {
  const [sub, ...rest] = args;
  if (!sub) {
    error('Usage: phase-contracts.mjs <concept-handoff|prelim-seed|prelim-handoff|detailed-seed|detailed-handoff|robot-code-seed|return|return-resolve|status> [options]');
    return 2;
  }
  try {
    const opts = parseArgs(rest);
    const root = path.resolve(opts.project ?? cwd);
    if (sub === 'concept-handoff') {
      let handoff;
      if (opts.selection) {
        const selPath = path.resolve(root, opts.selection);
        const sel = readJson(selPath);
        const conceptPath = path.resolve(root, sel.concept?.file ?? '');
        const conceptSnapshot = existsSync(conceptPath) ? readJson(conceptPath) : null;
        const premises = (sel.premises ?? []).map(p => {
          const pf = path.resolve(root, p.file);
          return existsSync(pf) ? readJson(pf) : null;
        }).filter(Boolean);
        handoff = buildConceptHandoff({
          mode: 'promoted',
          selectionFile: posix(path.relative(root, selPath)),
          studyId: sel.scenarioId ?? null,
          candidateId: sel.selected ?? null,
          architectureName: opts.designName ?? conceptSnapshot?.name ?? sel.selected,
          basis: sel.basis ?? 'Selected concept',
          actor: sel.actor ?? null,
          gameRef: readGameRef(root),
          conceptSnapshot,
          premises,
        });
      } else {
        handoff = buildConceptHandoff({
          mode: 'standalone',
          architectureName: opts.designName ?? 'Standalone Architecture',
          basis: opts.basis ?? 'Standalone concept handoff.',
          gameRef: readGameRef(root),
        });
      }
      if (opts.out) writeJson(path.resolve(root, opts.out), handoff);
      log(JSON.stringify(handoff, null, 2));
      return 0;
    }
    if (sub === 'prelim-seed') {
      const res = seedPreliminary({
        projectRoot: root,
        release: opts.release,
        designName: opts.designName,
        frameMm: opts.frameMm ?? null,
        outDir: opts.outDir ?? 'cad/preliminary-design',
        requirementsFile: opts.requirements ?? null,
      });
      log(JSON.stringify({release: opts.release, handoffFile: res.handoffFile, designFile: res.designFile, judgementFile: res.judgementFile, requirementsFile: res.requirementsFile}, null, 2));
      return 0;
    }
    if (sub === 'prelim-handoff') {
      const handoff = extractPreliminaryHandoff({
        projectRoot: root,
        release: opts.release ?? null,
        inputsDir: opts.inputs ?? null,
        designName: opts.designName ?? null,
      });
      const outPath = opts.out
        ? path.resolve(root, opts.out)
        : path.join(root, 'cad/preliminary-design/releases', handoff.origin.preliminaryRelease, 'preliminary-handoff.json');
      writeJson(outPath, handoff);
      if (opts.markdown) writeText(path.resolve(root, opts.markdown), renderPreliminaryHandoffMarkdown(handoff));
      log(JSON.stringify(handoff, null, 2));
      return 0;
    }
    if (sub === 'detailed-seed') {
      const res = seedDetailed({
        projectRoot: root,
        design: opts.design,
        fromPreliminary: opts.fromPreliminary ?? null,
        standalone: Boolean(opts.standalone),
        designName: opts.designName ?? null,
        frameMm: opts.frameMm ?? null,
        outDir: opts.outDir ?? 'cad/detailed-design/designs',
      });
      log(JSON.stringify({design: opts.design, handoffFile: res.handoffFile, designFile: res.designFile, judgementFile: res.judgementFile, benchTestsFile: res.benchTestsFile}, null, 2));
      return 0;
    }
    if (sub === 'detailed-handoff') {
      const handoff = extractDetailedHandoff({
        projectRoot: root,
        design: opts.design ?? null,
        inputsDir: opts.inputs ?? null,
        designName: opts.designName ?? null,
        drivetrainType: opts.drivetrain ?? 'swerve',
      });
      const outPath = opts.out
        ? path.resolve(root, opts.out)
        : path.join(root, 'cad/detailed-design/designs', handoff.origin.detailedDesign, 'detailed-handoff.json');
      writeJson(outPath, handoff);
      log(JSON.stringify(handoff, null, 2));
      return 0;
    }
    if (sub === 'robot-code-seed') {
      const res = seedRobotCode({
        projectRoot: root,
        fromDetailed: opts.fromDetailed ?? null,
        standalone: Boolean(opts.standalone),
        drivetrain: opts.drivetrain ?? 'swerve',
        designName: opts.designName ?? 'Standalone Robot',
        outFile: opts.out ?? 'robot-code/detailed-handoff.json',
      });
      log(JSON.stringify({file: res.file, handoffId: res.handoff.handoffId, mode: res.handoff.origin.mode}, null, 2));
      return 0;
    }
    if (sub === 'return') {
      const doc = openPhaseReturn({
        returnId: opts.returnId,
        fromPhase: opts.fromPhase,
        toPhase: opts.toPhase,
        fromArtifact: opts.fromArtifact,
        reason: opts.reason,
        evidence: opts.evidence,
        requestedAction: opts.requestedAction,
      });
      const outPath = opts.out
        ? path.resolve(root, opts.out)
        : path.join(root, 'returns', `${doc.returnId}.phase-return.json`);
      writeJson(outPath, doc);
      log(JSON.stringify({file: posix(path.relative(root, outPath)), return: doc}, null, 2));
      return 0;
    }
    if (sub === 'return-resolve') {
      const file = opts.file ?? opts._[0];
      if (!isStr(file)) throw Error('Supply --file PATH to the phase-return JSON file.');
      const doc = resolvePhaseReturn(path.resolve(root, file), {
        status: opts.status ?? 'resolved',
        summary: opts.summary,
        resolvedBy: opts.resolvedBy ?? null,
        artifact: opts.artifact ?? null,
      });
      log(JSON.stringify(doc, null, 2));
      return 0;
    }
    if (sub === 'status') {
      const target = opts._[0] ? path.resolve(cwd, opts._[0]) : root;
      log(JSON.stringify(computeHandoffStatus(target), null, 2));
      return 0;
    }
    throw Error(`Unknown subcommand: ${sub}`);
  } catch (e) {
    error(e.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
