#!/usr/bin/env node
/**
 * Preliminary Design Checkpoints (PD1-PD3) with human authority validation and display-only provenance.
 *
 * Stores per-release checkpoints under:
 *   cad/preliminary-design/releases/<ver>/checkpoints/{pd1-layout.json, pd2-trials-risks.json, pd3-effective.json, index.json}
 *
 * Checkpoints record human authority (students | mentor | agent-exploratory), rationale, and display-only
 * reviewedRun provenance. layout_check.py never reads checkpoints/*.json to skip or cache checks.
 */
import {execFileSync} from 'node:child_process';
import {existsSync, readdirSync, statSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

import {posix, readJson} from './lib/io-utils.mjs';
import {extractPreliminaryHandoff} from './phase-contracts.mjs';
import {PLACEHOLDER_WHO, writeJsonAtomicLf} from './ui/workbench-core.mjs';

export const PRELIM_CHECKPOINTS_INDEX_SCHEMA = 'agent-frc/prelim-checkpoints@1';
export const PD1_SCHEMA = 'agent-frc/prelim-layout-checkpoint@1';
export const PD2_SCHEMA = 'agent-frc/prelim-trials-risks-checkpoint@1';
export const PD3_SCHEMA = 'agent-frc/prelim-effective-checkpoint@1';

export const CHECKPOINT_FILES = Object.freeze({
  pd1: 'pd1-layout.json',
  pd2: 'pd2-trials-risks.json',
  pd3: 'pd3-effective.json',
  index: 'index.json',
});

const VALID_ACTOR_KINDS = new Set(['students', 'mentor', 'agent-exploratory']);
const HUMAN_ACTOR_KINDS = new Set(['students', 'mentor']);
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = v => typeof v === 'string' && v.trim().length > 0;
const isVal = v => isStr(v) || (typeof v === 'number' && Number.isFinite(v));

function resolveReleaseDir({projectRoot = process.cwd(), release = null, releaseDir = null, prelimBase = 'cad/preliminary-design'} = {}) {
  if (releaseDir) return path.resolve(projectRoot, releaseDir);
  if (!isStr(release)) throw Error('Supply --release VERSION (such as 1.0) or releaseDir.');
  return path.resolve(projectRoot, prelimBase, 'releases', release.trim());
}

function readJsonOptional(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    return readJson(filePath);
  } catch {
    return null;
  }
}

export function validatePrelimActor({actorKind, who, exploratory = false, allowExploratory = true} = {}) {
  const kind = String(actorKind ?? '').trim();
  if (!VALID_ACTOR_KINDS.has(kind)) {
    throw Error(`Invalid actor.kind "${kind}": expected "students", "mentor", or "agent-exploratory".`);
  }
  const cleanWho = typeof who === 'string' ? who.trim() : '';
  if (kind === 'agent-exploratory') {
    if (!allowExploratory) {
      throw Error('PD3 effective gate refuses actor.kind "agent-exploratory": final sign-off must be approved by students or a mentor.');
    }
    if (!exploratory) {
      throw Error('actor.kind "agent-exploratory" requires --exploratory.');
    }
    return {actor: {kind, who: cleanWho || 'agent-exploratory'}, status: 'exploratory'};
  }
  if (!allowExploratory && exploratory) {
    throw Error('PD3 effective gate cannot be recorded as exploratory: final sign-off requires status "approved".');
  }
  if (!cleanWho || PLACEHOLDER_WHO.test(cleanWho)) {
    throw Error(`actor.kind "${kind}" requires a non-empty --who naming the approving students or mentor (not an agent placeholder).`);
  }
  return {actor: {kind, who: cleanWho}, status: exploratory ? 'exploratory' : 'approved'};
}

function gitHeadCommit(projectRoot) {
  try {
    return execFileSync('git', ['-C', path.resolve(projectRoot), 'rev-parse', '--verify', '-q', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || null;
  } catch {
    return null;
  }
}

export function findIssuedVerdict(projectRoot, releaseDir, judgement = null, {siteBase = 'docs/preliminary-design', release = null} = {}) {
  const root = path.resolve(projectRoot);
  const j = judgement ?? readJsonOptional(path.join(releaseDir, 'judgement.json'));
  const recordsDir = j?.records?.folder ? path.resolve(root, j.records.folder) : path.join(releaseDir, 'records');
  if (existsSync(recordsDir)) {
    const idx = readJsonOptional(path.join(recordsDir, 'layout-issue.json'));
    const chosen = isStr(idx?.reviewed) ? idx.reviewed : isStr(idx?.latest) ? idx.latest : null;
    if (chosen) {
      const vf = path.join(recordsDir, chosen, 'layout-verdict.json');
      if (existsSync(vf)) return {file: vf, data: readJson(vf)};
    }
    const found = [];
    for (const name of readdirSync(recordsDir)) {
      const vf = path.join(recordsDir, name, 'layout-verdict.json');
      if (existsSync(vf)) found.push({file: vf, mtime: statSync(vf).mtimeMs});
    }
    found.sort((a, b) => b.mtime - a.mtime);
    if (found.length) return {file: found[0].file, data: readJson(found[0].file)};
  }
  const direct = path.join(releaseDir, 'layout-verdict.json');
  if (existsSync(direct)) return {file: direct, data: readJson(direct)};
  const relId = isStr(release) ? release.trim() : path.basename(releaseDir);
  if (isStr(relId)) {
    const pubVerdict = path.resolve(root, siteBase, 'releases', relId, 'layout-verdict.json');
    if (existsSync(pubVerdict)) {
      const doc = readJsonOptional(pubVerdict);
      if (doc && doc.schema === 'agent-frc/layout-verdict@1' && (!j?.issue || !doc.issue || doc.issue === j.issue)) {
        return {file: pubVerdict, data: doc};
      }
    }
  }
  return null;
}

function buildReviewedRun(projectRoot, judgement, verdict) {
  let minBusV = null;
  const elecMotions = isObj(verdict?.electrical?.motions) ? Object.values(verdict.electrical.motions) : [];
  for (const row of elecMotions) {
    const low = Array.isArray(row?.busV) ? Number(row.busV[0]) : NaN;
    if (Number.isFinite(low)) minBusV = minBusV === null ? low : Math.min(minBusV, low);
  }
  if (minBusV === null && typeof verdict?.electrical?.minBusV === 'number' && Number.isFinite(verdict.electrical.minBusV)) {
    minBusV = verdict.electrical.minBusV;
  }
  return {
    issue: isStr(verdict?.issue) ? verdict.issue : isStr(judgement?.issue) ? judgement.issue : null,
    commit: gitHeadCommit(projectRoot),
    status: isStr(verdict?.status) ? verdict.status : null,
    weightRangeKg: Array.isArray(verdict?.weight?.rangeKg) ? verdict.weight.rangeKg : null,
    minBusV,
  };
}

function isValidBenchTest(b) {
  return isObj(b) && isStr(b.measure) && isVal(b.pass) && isVal(b.fail) && b.pass !== b.fail;
}

function stepSummary(id, title, doc) {
  if (!isObj(doc)) {
    return {id, title, status: 'upcoming', actor: null, recordedAt: null, rationale: null, reviewedRun: null};
  }
  return {
    id,
    title,
    schema: doc.schema ?? null,
    status: doc.status ?? 'upcoming',
    actor: doc.actor ?? null,
    recordedAt: doc.recordedAt ?? null,
    rationale: doc.rationale ?? null,
    reviewedRun: doc.reviewedRun ?? null,
  };
}

export function readPrelimCheckpoints(releaseDir) {
  const dir = path.resolve(releaseDir);
  const cpDir = path.join(dir, 'checkpoints');
  const pd1 = readJsonOptional(path.join(cpDir, CHECKPOINT_FILES.pd1));
  const pd2 = readJsonOptional(path.join(cpDir, CHECKPOINT_FILES.pd2));
  const pd3 = readJsonOptional(path.join(cpDir, CHECKPOINT_FILES.pd3));
  const index = readJsonOptional(path.join(cpDir, CHECKPOINT_FILES.index));
  const steps = [
    stepSummary('pd1', 'Layout, Mass & Power', pd1),
    stepSummary('pd2', 'Deciding Trials & Risks', pd2),
    stepSummary('pd3', 'Effective Gate & Handoff', pd3),
  ];
  return {
    exists: Boolean(index || pd1 || pd2 || pd3),
    dir: cpDir,
    index,
    pd1,
    pd2,
    pd3,
    steps,
  };
}

function compileAndWriteIndex(releaseDir, releaseLabel = null) {
  const dir = path.resolve(releaseDir);
  const cpDir = path.join(dir, 'checkpoints');
  const pd1 = readJsonOptional(path.join(cpDir, CHECKPOINT_FILES.pd1));
  const pd2 = readJsonOptional(path.join(cpDir, CHECKPOINT_FILES.pd2));
  const pd3 = readJsonOptional(path.join(cpDir, CHECKPOINT_FILES.pd3));
  const steps = [
    stepSummary('pd1', 'Layout, Mass & Power', pd1),
    stepSummary('pd2', 'Deciding Trials & Risks', pd2),
    stepSummary('pd3', 'Effective Gate & Handoff', pd3),
  ];
  const doc = {
    schema: PRELIM_CHECKPOINTS_INDEX_SCHEMA,
    release: releaseLabel ?? path.basename(dir),
    updatedAt: new Date().toISOString(),
    steps,
    checkpoints: {pd1: pd1 ?? null, pd2: pd2 ?? null, pd3: pd3 ?? null},
  };
  const outPath = path.join(cpDir, CHECKPOINT_FILES.index);
  writeJsonAtomicLf(outPath, doc);
  return {outPath, index: doc};
}

/**
 * PD1: Layout, Mass & Power checkpoint.
 * Refuses open narrative objectives and unwaived verdict reopen items when status === "approved".
 */
export function writePd1({
  projectRoot = process.cwd(),
  release = null,
  releaseDir = null,
  prelimBase = 'cad/preliminary-design',
  siteBase = 'docs/preliminary-design',
  actorKind,
  who,
  rationale,
  exploratory = false,
} = {}) {
  const root = path.resolve(projectRoot);
  const dir = resolveReleaseDir({projectRoot: root, release, releaseDir, prelimBase});
  const {actor, status} = validatePrelimActor({actorKind, who, exploratory, allowExploratory: true});
  if (!isStr(rationale)) throw Error('PD1 requires a non-empty --rationale.');

  const judgementPath = path.join(dir, 'judgement.json');
  if (!existsSync(judgementPath)) throw Error(`Missing judgement.json in ${posix(path.relative(root, dir)) || '.'}.`);
  const judgement = readJson(judgementPath);
  const verdictEntry = findIssuedVerdict(root, dir, judgement, {siteBase, release});
  const verdict = verdictEntry?.data ?? null;

  const objectives = Array.isArray(judgement?.narrative?.objectives) ? judgement.narrative.objectives : [];
  const openObjectives = objectives.filter(o => isObj(o) && o.disposition === 'open');
  if (status === 'approved' && openObjectives.length > 0) {
    throw Error(
      `PD1 refused for approved sign-off: narrative has ${openObjectives.length} open objective(s) (${openObjectives.map(o => o.objective).join('; ')}). Resolve or defer them before approving PD1.`,
    );
  }

  const waivedIds = new Set(
    (Array.isArray(judgement?.premiseWaivers) ? judgement.premiseWaivers : [])
      .map(w => (isObj(w) && isStr(w.premise) ? w.premise.trim() : null))
      .filter(Boolean),
  );
  const unwaivedReopen = [];
  if (verdict) {
    for (const r of Array.isArray(verdict.reopen) ? verdict.reopen : []) {
      const id = isObj(r) && isStr(r.id) ? r.id.trim() : null;
      if (id && waivedIds.has(id)) continue;
      unwaivedReopen.push(typeof r === 'string' ? r : (r?.reason || r?.id || 'unwaived reopen'));
    }
    for (const p of Array.isArray(verdict.premises) ? verdict.premises : []) {
      if (isObj(p) && p.status === 'reopen' && !waivedIds.has(String(p.id || '').trim())) {
        unwaivedReopen.push(`premise ${p.id}`);
      }
    }
  }
  if (status === 'approved' && unwaivedReopen.length > 0) {
    throw Error(
      `PD1 refused for approved sign-off: issued verdict has unwaived reopen item(s) (${unwaivedReopen.join('; ')}). Waive or resolve them before approving PD1.`,
    );
  }

  const reviewedRun = buildReviewedRun(root, judgement, verdict);
  const doc = {
    schema: PD1_SCHEMA,
    checkpoint: 'PD1',
    status,
    recordedAt: new Date().toISOString(),
    actor,
    rationale: rationale.trim(),
    objectivesCount: objectives.length,
    openObjectivesCount: openObjectives.length,
    unwaivedReopenCount: unwaivedReopen.length,
    reviewedRun,
  };
  const outPath = path.join(dir, 'checkpoints', CHECKPOINT_FILES.pd1);
  writeJsonAtomicLf(outPath, doc);
  const {index} = compileAndWriteIndex(dir, release ?? path.basename(dir));
  return {outPath, document: doc, index};
}

/**
 * PD2: Deciding Trials, Adjustments & Risks checkpoint.
 * Refuses missing interaction dispositions or unclosed risks without valid benchTest when status === "approved".
 */
export function writePd2({
  projectRoot = process.cwd(),
  release = null,
  releaseDir = null,
  prelimBase = 'cad/preliminary-design',
  siteBase = 'docs/preliminary-design',
  actorKind,
  who,
  rationale,
  exploratory = false,
} = {}) {
  const root = path.resolve(projectRoot);
  const dir = resolveReleaseDir({projectRoot: root, release, releaseDir, prelimBase});
  const {actor, status} = validatePrelimActor({actorKind, who, exploratory, allowExploratory: true});
  if (!isStr(rationale)) throw Error('PD2 requires a non-empty --rationale.');

  const judgementPath = path.join(dir, 'judgement.json');
  if (!existsSync(judgementPath)) throw Error(`Missing judgement.json in ${posix(path.relative(root, dir)) || '.'}.`);
  const judgement = readJson(judgementPath);
  const verdictEntry = findIssuedVerdict(root, dir, judgement, {siteBase, release});
  const verdict = verdictEntry?.data ?? null;

  const interactions = Array.isArray(verdict?.interactions)
    ? verdict.interactions
    : Array.isArray(judgement?.interactions)
      ? judgement.interactions
      : [];
  const invalidInteractions = [];
  for (const row of interactions) {
    if (!isObj(row)) continue;
    const id = row.id ?? 'unnamed';
    if (!isStr(row.decides)) invalidInteractions.push(`interaction ${id} missing decides`);
    const hasTrial = isStr(row.trial) || (isObj(row.trial) && isStr(row.trial.name));
    const hasNoTrial = isStr(row.noTrial);
    if (!hasTrial && !hasNoTrial) invalidInteractions.push(`interaction ${id} needs trial or noTrial`);
  }
  if (status === 'approved' && invalidInteractions.length > 0) {
    throw Error(`PD2 refused for approved sign-off: ${invalidInteractions.join('; ')}.`);
  }

  const risksSource = existsSync(path.join(dir, 'missions.json')) ? readJson(path.join(dir, 'missions.json')) : judgement;
  const risks = risksSource?.risks;
  const riskErrors = [];
  let closedCount = 0;
  let benchTestCount = 0;
  if (!Array.isArray(risks)) {
    riskErrors.push('risks must be an array in judgement.json');
  } else {
    const seen = new Set();
    for (const r of risks) {
      if (!isObj(r) || !isStr(r.id) || !isStr(r.risk) || seen.has(r.id)) {
        riskErrors.push('each risk needs a unique non-empty id and risk description');
        continue;
      }
      seen.add(r.id);
      if (isStr(r.closedBy)) {
        closedCount++;
      } else if (isValidBenchTest(r.benchTest)) {
        benchTestCount++;
      } else {
        riskErrors.push(`risk "${r.id}" has neither closedBy nor a valid benchTest {measure, pass, fail}`);
      }
    }
  }
  if (status === 'approved' && riskErrors.length > 0) {
    throw Error(`PD2 refused for approved sign-off: ${riskErrors.join('; ')}.`);
  }

  const missionCases = Array.isArray(judgement?.missionCases)
    ? judgement.missionCases
    : Array.isArray(verdict?.missionCases)
      ? verdict.missionCases
      : [];

  const reviewedRun = buildReviewedRun(root, judgement, verdict);
  const doc = {
    schema: PD2_SCHEMA,
    checkpoint: 'PD2',
    status,
    recordedAt: new Date().toISOString(),
    actor,
    rationale: rationale.trim(),
    interactionsCount: interactions.length,
    missionCasesCount: missionCases.length,
    risksSummary: {
      total: Array.isArray(risks) ? risks.length : 0,
      closedByDesign: closedCount,
      benchTests: benchTestCount,
      open: riskErrors.length,
    },
    reviewedRun,
  };
  const outPath = path.join(dir, 'checkpoints', CHECKPOINT_FILES.pd2);
  writeJsonAtomicLf(outPath, doc);
  const {index} = compileAndWriteIndex(dir, release ?? path.basename(dir));
  return {outPath, document: doc, index};
}

/**
 * PD3: Effective Gate & Handoff checkpoint.
 * Hard-refuses agent-exploratory and requires PD1 & PD2 approved by students or mentor.
 */
export function writePd3({
  projectRoot = process.cwd(),
  release = null,
  releaseDir = null,
  prelimBase = 'cad/preliminary-design',
  siteBase = 'docs/preliminary-design',
  actorKind,
  who,
  rationale,
  exploratory = false,
  emitHandoff = false,
  designName = null,
} = {}) {
  const root = path.resolve(projectRoot);
  const dir = resolveReleaseDir({projectRoot: root, release, releaseDir, prelimBase});
  const {actor, status} = validatePrelimActor({actorKind, who, exploratory, allowExploratory: false});
  if (!isStr(rationale)) throw Error('PD3 requires a non-empty --rationale.');

  const existing = readPrelimCheckpoints(dir);
  for (const [label, cp] of [['PD1', existing.pd1], ['PD2', existing.pd2]]) {
    if (!isObj(cp)) {
      throw Error(`PD3 refused: ${label} checkpoint is missing. Approve ${label} as students or mentor first.`);
    }
    if (cp.status !== 'approved') {
      throw Error(`PD3 refused: ${label} has status "${cp.status}" (must be "approved").`);
    }
    if (!HUMAN_ACTOR_KINDS.has(cp.actor?.kind)) {
      throw Error(`PD3 refused: ${label} was recorded by "${cp.actor?.kind ?? 'unknown'}" (must be students or mentor).`);
    }
  }

  const judgement = readJsonOptional(path.join(dir, 'judgement.json'));
  const verdictEntry = findIssuedVerdict(root, dir, judgement, {siteBase, release});
  const verdict = verdictEntry?.data ?? null;
  const reviewedRun = buildReviewedRun(root, judgement, verdict);

  let handoff = null;
  let handoffPath = null;
  if (emitHandoff) {
    handoff = extractPreliminaryHandoff({
      projectRoot: root,
      release: release ?? path.basename(dir),
      inputsDir: dir,
      designName,
      siteBase,
    });
    handoffPath = path.join(dir, 'preliminary-handoff.json');
    writeJsonAtomicLf(handoffPath, handoff);
  }

  const doc = {
    schema: PD3_SCHEMA,
    checkpoint: 'PD3',
    status,
    recordedAt: new Date().toISOString(),
    actor,
    rationale: rationale.trim(),
    prerequisites: {
      pd1: {status: existing.pd1.status, actor: existing.pd1.actor, recordedAt: existing.pd1.recordedAt},
      pd2: {status: existing.pd2.status, actor: existing.pd2.actor, recordedAt: existing.pd2.recordedAt},
    },
    ...(handoff ? {handoff: {file: 'preliminary-handoff.json', handoffId: handoff.handoffId}} : {}),
    reviewedRun,
  };
  const outPath = path.join(dir, 'checkpoints', CHECKPOINT_FILES.pd3);
  writeJsonAtomicLf(outPath, doc);
  const {index} = compileAndWriteIndex(dir, release ?? path.basename(dir));
  return {outPath, document: doc, index, handoff, handoffPath};
}

/**
 * Validate that PD1, PD2, and PD3 are all present and approved by students or mentor.
 */
export function validatePrelimCheckpointGate(releaseDir) {
  const state = readPrelimCheckpoints(releaseDir);
  const errors = [];
  const specs = [
    ['PD1', state.pd1, PD1_SCHEMA],
    ['PD2', state.pd2, PD2_SCHEMA],
    ['PD3', state.pd3, PD3_SCHEMA],
  ];
  for (const [label, doc, schema] of specs) {
    if (!isObj(doc)) {
      errors.push(`${label} checkpoint is missing`);
      continue;
    }
    if (doc.schema !== schema) errors.push(`${label} schema must be ${schema}`);
    if (doc.status !== 'approved') errors.push(`${label} status is "${doc.status ?? 'missing'}" (must be "approved")`);
    if (!HUMAN_ACTOR_KINDS.has(doc.actor?.kind)) {
      errors.push(`${label} actor.kind is "${doc.actor?.kind ?? 'missing'}" (must be students or mentor)`);
    }
    const who = typeof doc.actor?.who === 'string' ? doc.actor.who.trim() : '';
    if (!who || PLACEHOLDER_WHO.test(who)) {
      errors.push(`${label} actor.who must name the approving students or mentor`);
    }
    if (!isStr(doc.rationale)) {
      errors.push(`${label} rationale is missing`);
    }
  }
  return {ok: errors.length === 0, errors, checkpoints: state};
}

function parseCliArgs(args) {
  const opts = {_: []};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--exploratory') { opts.exploratory = true; continue; }
    if (arg === '--emit-handoff') { opts.emitHandoff = true; continue; }
    if (arg.startsWith('--')) {
      const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      const val = args[++i];
      if (val === undefined) throw Error(`Missing value for ${arg}.`);
      opts[key] = val;
    } else {
      opts._.push(arg);
    }
  }
  return opts;
}

export function main(args, {cwd = process.cwd(), log = console.log, error = console.error} = {}) {
  const [sub, ...rest] = args;
  if (!sub || !['status', 'pd1', 'pd2', 'pd3'].includes(sub)) {
    error('Usage: prelim-checkpoints.mjs <status|pd1|pd2|pd3> --release VER [--project DIR] [--actor-kind students|mentor|agent-exploratory] [--who NAME] [--rationale TEXT] [--exploratory] [--emit-handoff]');
    return 2;
  }
  try {
    const opts = parseCliArgs(rest);
    const projectRoot = path.resolve(opts.project ?? cwd);
    const release = opts.release ?? opts._[0];
    if (sub === 'status') {
      const dir = resolveReleaseDir({projectRoot, release});
      const state = readPrelimCheckpoints(dir);
      const gate = validatePrelimCheckpointGate(dir);
      log(JSON.stringify({release, ...state, gateReady: gate.ok, gateErrors: gate.errors}, null, 2));
      return 0;
    }
    if (sub === 'pd1') {
      const res = writePd1({projectRoot, release, ...(opts.siteBase ? {siteBase: opts.siteBase} : {}), actorKind: opts.actorKind, who: opts.who, rationale: opts.rationale, exploratory: Boolean(opts.exploratory)});
      log(JSON.stringify(res.document, null, 2));
      return 0;
    }
    if (sub === 'pd2') {
      const res = writePd2({projectRoot, release, ...(opts.siteBase ? {siteBase: opts.siteBase} : {}), actorKind: opts.actorKind, who: opts.who, rationale: opts.rationale, exploratory: Boolean(opts.exploratory)});
      log(JSON.stringify(res.document, null, 2));
      return 0;
    }
    const res = writePd3({
      projectRoot,
      release,
      ...(opts.siteBase ? {siteBase: opts.siteBase} : {}),
      actorKind: opts.actorKind,
      who: opts.who,
      rationale: opts.rationale,
      exploratory: Boolean(opts.exploratory),
      emitHandoff: Boolean(opts.emitHandoff),
      designName: opts.designName ?? null,
    });
    log(JSON.stringify({checkpoint: res.document, ...(res.handoff ? {handoffId: res.handoff.handoffId} : {})}, null, 2));
    return 0;
  } catch (e) {
    error(e.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
