#!/usr/bin/env node
/**
 * Detailed Design checkpoints (DD1-DD3) and Subsystem Work Plan ledger (agent-frc/subsystem-ledger@1).
 *
 * Stores per-design state under `cad/detailed-design/designs/<id>/`:
 *   - subsystem-ledger.json                  (agent-frc/subsystem-ledger@1)
 *   - checkpoints/dd1-anchor.json            (agent-frc/detailed-anchor-checkpoint@1)
 *   - checkpoints/dd2-subsystems-bench.json  (agent-frc/detailed-subsystems-bench-checkpoint@1)
 *   - checkpoints/dd3-readiness-gate.json    (agent-frc/detailed-readiness-gate-checkpoint@1)
 *   - checkpoints/index.json                 (agent-frc/detailed-checkpoints@1)
 *
 * Never used to skip or cache physics, layout, or readiness checks.
 */
import {existsSync, mkdirSync, statSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

import {writeFileAtomic} from './atomic-write.mjs';
import {benchFile, effectiveGate, summary as benchSummary} from './bench-tests.mjs';
import {posix, readJson} from './lib/io-utils.mjs';
import {buildDetailedHandoff, extractDetailedHandoff, validateDetailedHandoff} from './phase-contracts.mjs';
import {PLACEHOLDER_WHO, writeJsonAtomicLf} from './ui/workbench-core.mjs';

export const SUBSYSTEM_LEDGER_SCHEMA = 'agent-frc/subsystem-ledger@1';
export const DETAILED_CHECKPOINTS_SCHEMA = 'agent-frc/detailed-checkpoints@1';
export const DD1_SCHEMA = 'agent-frc/detailed-anchor-checkpoint@1';
export const DD2_SCHEMA = 'agent-frc/detailed-subsystems-bench-checkpoint@1';
export const DD3_SCHEMA = 'agent-frc/detailed-readiness-gate-checkpoint@1';

export const SUBSYSTEM_STATUSES = ['queued', 'detailing', 'checked', 'returned', 'ready'];
export const COTS_STATUSES = ['verified', 'stand-in', 'pending'];
export const WORK_ITEM_KINDS = ['work-item', 'interface', 'risk', 'reservation'];
export const WORK_ITEM_STATUSES = ['open', 'closed', 'returned'];
export const CHECKPOINT_STATUSES = ['exploratory', 'approved'];
export const ACTOR_KINDS = ['students', 'mentor', 'agent-exploratory'];
export const HUMAN_ACTOR_KINDS = ['students', 'mentor'];

const READINESS_SCHEMA = 'agent-frc/mechanical-readiness-result@1';
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = v => typeof v === 'string' && v.trim().length > 0;
const nowIso = () => new Date().toISOString();

function slug(text, fallback = 'item') {
  const cleaned = String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

export function resolveDesignDir({projectRoot, design, designDir, detailedInputs = 'cad/detailed-design/designs'} = {}) {
  if (isStr(designDir)) return path.resolve(designDir);
  if (!isStr(projectRoot) || !isStr(design)) {
    throw Error('Supply projectRoot and design (or designDir).');
  }
  return path.resolve(projectRoot, detailedInputs, design.trim());
}

export function ledgerPath(opts) {
  return path.join(resolveDesignDir(opts), 'subsystem-ledger.json');
}

export function checkpointsDir(opts) {
  return path.join(resolveDesignDir(opts), 'checkpoints');
}

function readJsonOptional(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    return readJson(filePath);
  } catch {
    return null;
  }
}

function normalizeActor(actor, {requireHuman = false, status = 'exploratory', label = 'checkpoint'} = {}) {
  if (!isObj(actor)) throw Error(`${label}: actor must be an object with { kind, who }.`);
  const kind = String(actor.kind ?? '').trim();
  const who = String(actor.who ?? '').trim();
  if (!ACTOR_KINDS.includes(kind)) {
    throw Error(`${label}: actor.kind must be one of ${ACTOR_KINDS.join(', ')}.`);
  }
  if (requireHuman && !HUMAN_ACTOR_KINDS.includes(kind)) {
    throw Error(`${label}: agent-exploratory is refused; actor.kind must be students or mentor.`);
  }
  if (status === 'approved' && !HUMAN_ACTOR_KINDS.includes(kind)) {
    throw Error(`${label}: approved status requires actor.kind to be students or mentor.`);
  }
  if (HUMAN_ACTOR_KINDS.includes(kind)) {
    if (!who || PLACEHOLDER_WHO.test(who)) {
      throw Error(`${label}: actor.who must name the approving student(s) or mentor (placeholder "${who || 'empty'}" refused).`);
    }
  }
  return {kind, who: who || 'agent-exploratory'};
}

function validateStatusAndRationale(status, rationale, label) {
  if (!CHECKPOINT_STATUSES.includes(status)) {
    throw Error(`${label}: status must be one of ${CHECKPOINT_STATUSES.join(', ')}.`);
  }
  if (!isStr(rationale)) {
    throw Error(`${label}: rationale must be a non-empty string.`);
  }
}

// ---------------------------------------------------------------------------
// 1. Subsystem Work Plan Ledger (agent-frc/subsystem-ledger@1)
// ---------------------------------------------------------------------------

export function validateSubsystemLedger(doc) {
  const errors = [];
  if (!isObj(doc)) return {ok: false, errors: ['Subsystem ledger must be a JSON object.']};
  if (doc.schema !== SUBSYSTEM_LEDGER_SCHEMA) errors.push(`schema must be ${SUBSYSTEM_LEDGER_SCHEMA}.`);
  if (!isStr(doc.design)) errors.push('design must be a non-empty string.');
  if (!Array.isArray(doc.subsystems)) {
    errors.push('subsystems must be an array.');
  } else {
    const seen = new Set();
    for (let i = 0; i < doc.subsystems.length; i++) {
      const s = doc.subsystems[i];
      if (!isObj(s) || !isStr(s.id) || !isStr(s.name)) {
        errors.push(`subsystems[${i}] must be an object with non-empty id and name.`);
        continue;
      }
      if (seen.has(s.id)) errors.push(`Duplicate subsystem id "${s.id}".`);
      seen.add(s.id);
      if (!SUBSYSTEM_STATUSES.includes(s.status)) {
        errors.push(`subsystems[${i}] (${s.id}): status must be one of ${SUBSYSTEM_STATUSES.join(', ')}.`);
      }
      if (!COTS_STATUSES.includes(s.cotsStatus)) {
        errors.push(`subsystems[${i}] (${s.id}): cotsStatus must be one of ${COTS_STATUSES.join(', ')}.`);
      }
      if (!Number.isInteger(s.riskRank) || s.riskRank < 1) {
        errors.push(`subsystems[${i}] (${s.id}): riskRank must be a positive integer.`);
      }
      for (const arrKey of ['blockoutSolids', 'replacedSolids', 'openWorkItems', 'openReturnIds']) {
        if (!Array.isArray(s[arrKey])) {
          errors.push(`subsystems[${i}] (${s.id}): ${arrKey} must be an array.`);
        }
      }
    }
  }
  if (!Array.isArray(doc.workItems)) {
    errors.push('workItems must be an array.');
  } else {
    const seenW = new Set();
    for (let i = 0; i < doc.workItems.length; i++) {
      const w = doc.workItems[i];
      if (!isObj(w) || !isStr(w.id)) {
        errors.push(`workItems[${i}] must be an object with a non-empty id.`);
        continue;
      }
      if (seenW.has(w.id)) errors.push(`Duplicate workItem id "${w.id}".`);
      seenW.add(w.id);
      if (!WORK_ITEM_KINDS.includes(w.kind)) {
        errors.push(`workItems[${i}] (${w.id}): kind must be one of ${WORK_ITEM_KINDS.join(', ')}.`);
      }
      if (!WORK_ITEM_STATUSES.includes(w.status)) {
        errors.push(`workItems[${i}] (${w.id}): status must be one of ${WORK_ITEM_STATUSES.join(', ')}.`);
      }
      if (!isStr(w.passCriterion) || !isStr(w.failCriterion)) {
        errors.push(`workItems[${i}] (${w.id}): passCriterion and failCriterion must be non-empty strings.`);
      }
    }
  }
  return {ok: errors.length === 0, errors};
}

export function renderWorkListMarkdown(ledger) {
  const check = validateSubsystemLedger(ledger);
  if (!check.ok) throw Error('Cannot render invalid subsystem ledger: ' + check.errors.join('; '));
  const lines = [
    `# Detailed Design Work List: ${ledger.design}`,
    '',
    '## Subsystems',
    '',
    '| Risk | ID | Subsystem | Owner | Blockout Replaced | COTS | Status | Open Returns |',
    '| ---: | --- | --- | --- | ---: | --- | --- | --- |',
  ];
  const sorted = [...ledger.subsystems].sort((a, b) => a.riskRank - b.riskRank);
  for (const s of sorted) {
    const total = s.blockoutSolids.length;
    const replaced = s.replacedSolids.length;
    const pct = total > 0 ? `${Math.round((Math.min(replaced, total) / total) * 100)}% (${replaced}/${total})` : 'n/a';
    const returns = s.openReturnIds.length ? s.openReturnIds.join(', ') : 'none';
    lines.push(`| ${s.riskRank} | \`${s.id}\` | ${s.name} | ${s.owner || 'unassigned'} | ${pct} | ${s.cotsStatus} | ${s.status} | ${returns} |`);
  }
  lines.push('', '## Work Items', '');
  if (!ledger.workItems.length) {
    lines.push('- No work items seeded yet.');
  } else {
    for (const w of ledger.workItems) {
      lines.push(`- **[${w.status}] \`${w.id}\` (${w.kind}, subsystem \`${w.subsystemId || 'general'}\`)** — Close at: ${w.closingStep || 'DD2'}. Pass: ${w.passCriterion}. Fail: ${w.failCriterion}.${w.evidenceRef ? ` Evidence: \`${w.evidenceRef}\`.` : ''}`);
    }
  }
  return lines.join('\n') + '\n';
}

export function seedSubsystemLedger({
  projectRoot,
  design,
  designDir,
  detailedInputs = 'cad/detailed-design/designs',
  outFile = null,
  writeWorkList = false,
  createdAt = nowIso(),
} = {}) {
  const dir = resolveDesignDir({projectRoot, design, designDir, detailedInputs});
  const designId = isStr(design) ? design.trim() : path.basename(dir);
  const handoffPath = path.join(dir, 'preliminary-handoff.json');
  const designPath = path.join(dir, 'design.json');
  const handoff = readJsonOptional(handoffPath);
  const designDoc = readJsonOptional(designPath);

  if (!handoff && !designDoc) {
    throw Error(`Cannot seed subsystem ledger: neither preliminary-handoff.json nor design.json exists in ${dir}.`);
  }

  const groupMap = isObj(designDoc?.groups)
    ? designDoc.groups
    : isObj(handoff?.reservations?.groups)
      ? handoff.reservations.groups
      : {};
  const solids = Array.isArray(designDoc?.solids) ? designDoc.solids : [];

  const solidsByGroup = new Map();
  const replacedByGroup = new Map();
  for (const solid of solids) {
    if (!isObj(solid) || !isStr(solid.name)) continue;
    const g = isStr(solid.group) ? solid.group.trim() : 'general';
    if (!solidsByGroup.has(g)) solidsByGroup.set(g, []);
    solidsByGroup.get(g).push(solid.name);
    if (isObj(solid.part) && isStr(solid.part.file)) {
      if (!replacedByGroup.has(g)) replacedByGroup.set(g, []);
      replacedByGroup.get(g).push(solid.name);
    }
  }

  const groupNames = [...new Set([...Object.keys(groupMap), ...solidsByGroup.keys()])];
  if (!groupNames.length) groupNames.push('chassis');

  const subsystems = groupNames.map((groupId, idx) => {
    const id = slug(groupId, `sub-${idx + 1}`);
    const blockoutSolids = solidsByGroup.get(groupId) ?? [];
    const replacedSolids = replacedByGroup.get(groupId) ?? [];
    const role = isStr(groupMap[groupId]?.role) ? groupMap[groupId].role : null;
    const label = groupId.replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    return {
      id,
      name: role && role !== groupId ? `${label} (${role})` : label,
      owner: '',
      riskRank: idx + 1,
      blockoutSolids,
      replacedSolids,
      status: replacedSolids.length > 0 ? 'detailing' : 'queued',
      cotsStatus: 'pending',
      openWorkItems: [],
      openReturnIds: [],
      lastCheckedCommit: null,
      lastVerdictSummary: null,
    };
  });

  const defaultSubId = subsystems[0]?.id ?? 'chassis';
  const workItems = [];
  const usedIds = new Set();
  const pushItem = item => {
    let id = slug(item.id, `wi-${workItems.length + 1}`);
    while (usedIds.has(id)) id = `${id}-${workItems.length + 1}`;
    usedIds.add(id);
    const full = {...item, id};
    workItems.push(full);
    const targetSub = subsystems.find(s => s.id === full.subsystemId);
    if (targetSub && full.status === 'open') targetSub.openWorkItems.push(full.id);
  };

  for (const [i, item] of (Array.isArray(handoff?.firstWorkItems) ? handoff.firstWorkItems : []).entries()) {
    const rawId = isObj(item) && isStr(item.id) ? item.id : `handoff-work-${i + 1}`;
    const title = isObj(item) ? (item.title ?? item.id ?? rawId) : String(item);
    const basis = isObj(item) && isStr(item.basis) ? item.basis : title;
    pushItem({
      id: rawId,
      kind: 'work-item',
      handoffRef: handoff?.handoffId ?? 'preliminary-handoff.json',
      subsystemId: defaultSubId,
      closingStep: 'DD2',
      passCriterion: `${title} completed and checked in assembly.`,
      failCriterion: `${basis} remains unresolved or fails layout check.`,
      status: 'open',
      evidenceRef: null,
    });
  }

  for (const t of (Array.isArray(handoff?.benchTests) ? handoff.benchTests : [])) {
    if (!isObj(t) || !isStr(t.id)) continue;
    const unit = isStr(t.unit) ? ` ${t.unit}` : '';
    pushItem({
      id: `risk-bench-${t.id}`,
      kind: 'risk',
      handoffRef: handoff?.handoffId ?? 'preliminary-handoff.json',
      subsystemId: defaultSubId,
      closingStep: t.tag === 'on-robot' ? 'DD3' : 'DD2',
      passCriterion: `${t.measure}: pass >= ${t.pass}${unit}`,
      failCriterion: `${t.measure}: fail <= ${t.fail}${unit}`,
      status: 'open',
      evidenceRef: benchFile,
    });
  }

  const ledger = {
    schema: SUBSYSTEM_LEDGER_SCHEMA,
    design: designId,
    createdAt,
    updatedAt: createdAt,
    sourceHandoffId: handoff?.handoffId ?? null,
    subsystems,
    workItems,
  };

  const check = validateSubsystemLedger(ledger);
  if (!check.ok) throw Error('Invalid seeded subsystem ledger: ' + check.errors.join('; '));

  const targetPath = outFile ? path.resolve(outFile) : path.join(dir, 'subsystem-ledger.json');
  writeJsonAtomicLf(targetPath, ledger);

  let workListPath = null;
  if (writeWorkList) {
    workListPath = path.join(path.dirname(targetPath), 'work-list.md');
    mkdirSync(path.dirname(workListPath), {recursive: true});
    writeFileAtomic(workListPath, renderWorkListMarkdown(ledger));
  }

  return {filePath: targetPath, workListPath, ledger};
}

// ---------------------------------------------------------------------------
// 2. Compiled Checkpoints Index & Readers
// ---------------------------------------------------------------------------

function compileCheckpointsIndex(dir, designId) {
  const cpDir = path.join(dir, 'checkpoints');
  const dd1 = readJsonOptional(path.join(cpDir, 'dd1-anchor.json'));
  const dd2 = readJsonOptional(path.join(cpDir, 'dd2-subsystems-bench.json'));
  const dd3 = readJsonOptional(path.join(cpDir, 'dd3-readiness-gate.json'));
  const ledger = readJsonOptional(path.join(dir, 'subsystem-ledger.json'));

  const summarize = (cp, key, title) => {
    if (!cp) return {id: key, title, status: 'upcoming', actor: null, recordedAt: null, rationale: null};
    return {
      id: key,
      title,
      status: cp.status,
      actor: cp.actor ?? null,
      recordedAt: cp.recordedAt ?? null,
      rationale: cp.rationale ?? null,
    };
  };

  const index = {
    schema: DETAILED_CHECKPOINTS_SCHEMA,
    design: designId,
    updatedAt: nowIso(),
    checkpoints: {
      dd1: summarize(dd1, 'dd1', 'Fusion Anchor & Work Plan'),
      dd2: summarize(dd2, 'dd2', 'Subsystems, Reservations & Bench Closure'),
      dd3: summarize(dd3, 'dd3', '5-Step Mechanical Readiness & Effective Gate'),
    },
    ledgerSummary: ledger && Array.isArray(ledger.subsystems)
      ? {
          total: ledger.subsystems.length,
          ready: ledger.subsystems.filter(s => s.status === 'ready').length,
          checked: ledger.subsystems.filter(s => s.status === 'checked').length,
          returned: ledger.subsystems.filter(s => s.status === 'returned').length,
          openWorkItems: (ledger.workItems ?? []).filter(w => w.status === 'open').length,
        }
      : null,
  };
  const indexPath = path.join(cpDir, 'index.json');
  writeJsonAtomicLf(indexPath, index);
  return {indexPath, index};
}

export function readDetailedCheckpoints({projectRoot, design, designDir, detailedInputs = 'cad/detailed-design/designs'} = {}) {
  const dir = resolveDesignDir({projectRoot, design, designDir, detailedInputs});
  const designId = isStr(design) ? design.trim() : path.basename(dir);
  const cpDir = path.join(dir, 'checkpoints');
  const index = readJsonOptional(path.join(cpDir, 'index.json'));
  const dd1 = readJsonOptional(path.join(cpDir, 'dd1-anchor.json'));
  const dd2 = readJsonOptional(path.join(cpDir, 'dd2-subsystems-bench.json'));
  const dd3 = readJsonOptional(path.join(cpDir, 'dd3-readiness-gate.json'));
  const ledger = readJsonOptional(path.join(dir, 'subsystem-ledger.json'));
  return {
    exists: Boolean(index || dd1 || dd2 || dd3),
    design: designId,
    designDir: dir,
    index,
    dd1,
    dd2,
    dd3,
    ledger,
  };
}

// ---------------------------------------------------------------------------
// 3. DD1, DD2, DD3 Writers
// ---------------------------------------------------------------------------

export function writeDd1({
  projectRoot,
  design,
  designDir,
  detailedInputs = 'cad/detailed-design/designs',
  status = 'exploratory',
  actor,
  rationale,
  preliminaryHandoffFile = null,
  fusionAuthorityRef = null,
  fusionLineageRef = null,
  subsystemLedgerFile = null,
  benchTestsFile = null,
  recordedAt = nowIso(),
} = {}) {
  const dir = resolveDesignDir({projectRoot, design, designDir, detailedInputs});
  const designId = isStr(design) ? design.trim() : path.basename(dir);
  validateStatusAndRationale(status, rationale, 'DD1');
  const normActor = normalizeActor(actor, {requireHuman: false, status, label: 'DD1'});

  const ledgerFile = subsystemLedgerFile ? path.resolve(projectRoot ?? dir, subsystemLedgerFile) : path.join(dir, 'subsystem-ledger.json');
  const handoffFile = preliminaryHandoffFile ? path.resolve(projectRoot ?? dir, preliminaryHandoffFile) : path.join(dir, 'preliminary-handoff.json');
  const benchPath = benchTestsFile ? path.resolve(projectRoot ?? dir, benchTestsFile) : path.join(dir, benchFile);

  const ledger = readJsonOptional(ledgerFile);
  if (status === 'approved') {
    if (!ledger) throw Error('DD1 approval requires subsystem-ledger.json. Run seed-ledger first.');
    const v = validateSubsystemLedger(ledger);
    if (!v.ok) throw Error('DD1 approval refused: invalid subsystem-ledger.json: ' + v.errors.join('; '));
  } else if (ledger) {
    const v = validateSubsystemLedger(ledger);
    if (!v.ok) throw Error('DD1 refused: invalid subsystem-ledger.json: ' + v.errors.join('; '));
  }

  const handoff = readJsonOptional(handoffFile);
  const bench = readJsonOptional(benchPath);
  const rel = abs => (projectRoot && abs ? posix(path.relative(path.resolve(projectRoot), abs)) : abs ? path.basename(abs) : null);

  const doc = {
    schema: DD1_SCHEMA,
    checkpoint: 'dd1',
    design: designId,
    status,
    actor: normActor,
    rationale: rationale.trim(),
    recordedAt,
    locks: {
      preliminaryHandoff: handoff ? {file: rel(handoffFile), handoffId: handoff.handoffId ?? null, mode: handoff.origin?.mode ?? null} : null,
      fusionAuthorityRef: isStr(fusionAuthorityRef) ? fusionAuthorityRef.trim() : null,
      fusionLineageRef: isStr(fusionLineageRef) ? fusionLineageRef.trim() : null,
      subsystemLedger: ledger ? {file: rel(ledgerFile), subsystemsCount: ledger.subsystems.length, workItemsCount: ledger.workItems.length} : null,
      benchTests: bench ? {file: rel(benchPath), summary: benchSummary(bench)} : null,
    },
  };

  const outPath = path.join(dir, 'checkpoints', 'dd1-anchor.json');
  writeJsonAtomicLf(outPath, doc);
  const {indexPath, index} = compileCheckpointsIndex(dir, designId);
  return {filePath: outPath, indexPath, checkpoint: doc, index};
}

export function writeDd2({
  projectRoot,
  design,
  designDir,
  detailedInputs = 'cad/detailed-design/designs',
  preliminary = null,
  status = 'exploratory',
  actor,
  rationale,
  recordedAt = nowIso(),
} = {}) {
  const dir = resolveDesignDir({projectRoot, design, designDir, detailedInputs});
  const designId = isStr(design) ? design.trim() : path.basename(dir);
  validateStatusAndRationale(status, rationale, 'DD2');
  const normActor = normalizeActor(actor, {requireHuman: false, status, label: 'DD2'});

  const ledgerFile = path.join(dir, 'subsystem-ledger.json');
  const ledger = readJsonOptional(ledgerFile);
  if (!ledger) throw Error('DD2 requires subsystem-ledger.json. Run seed-ledger first.');
  const lv = validateSubsystemLedger(ledger);
  if (!lv.ok) throw Error('DD2 refused: invalid subsystem-ledger.json: ' + lv.errors.join('; '));

  const root = projectRoot ? path.resolve(projectRoot) : path.resolve(dir, '../../..');
  const benchPath = path.join(dir, benchFile);
  const benchGate = existsSync(benchPath)
    ? effectiveGate(root, designId, {preliminary, file: benchPath, detailedInputs})
    : {record: null, problems: [], handed: {tests: null}};

  const nonReturned = ledger.subsystems.filter(s => s.status !== 'returned');
  const returned = ledger.subsystems.filter(s => s.status === 'returned');
  const incomplete = nonReturned.filter(s => s.status !== 'checked' && s.status !== 'ready');

  if (status === 'approved') {
    if (incomplete.length) {
      throw Error('DD2 approval refused: non-returned subsystems must be checked or ready (' +
        incomplete.map(s => `${s.id}=${s.status}`).join(', ') + ').');
    }
    if (benchGate.problems.length) {
      throw Error('DD2 approval refused: bench tests have open problems:\n' +
        benchGate.problems.map(p => '  - ' + p).join('\n'));
    }
  }

  const doc = {
    schema: DD2_SCHEMA,
    checkpoint: 'dd2',
    design: designId,
    status,
    actor: normActor,
    rationale: rationale.trim(),
    recordedAt,
    subsystemsSummary: {
      total: ledger.subsystems.length,
      checkedOrReady: ledger.subsystems.filter(s => s.status === 'checked' || s.status === 'ready').length,
      returned: returned.map(s => s.id),
      incomplete: incomplete.map(s => s.id),
    },
    benchGate: {
      ready: benchGate.problems.length === 0,
      problems: benchGate.problems,
      summary: benchGate.record ? benchSummary(benchGate.record) : null,
    },
  };

  const outPath = path.join(dir, 'checkpoints', 'dd2-subsystems-bench.json');
  writeJsonAtomicLf(outPath, doc);
  const {indexPath, index} = compileCheckpointsIndex(dir, designId);
  return {filePath: outPath, indexPath, checkpoint: doc, index};
}

export function writeDd3({
  projectRoot,
  design,
  designDir,
  detailedInputs = 'cad/detailed-design/designs',
  site = 'docs',
  detailed = 'detailed-design',
  status = 'approved',
  actor,
  rationale,
  readinessFile = null,
  emitHandoff = false,
  handoffOptions = {},
  recordedAt = nowIso(),
} = {}) {
  const dir = resolveDesignDir({projectRoot, design, designDir, detailedInputs});
  const designId = isStr(design) ? design.trim() : path.basename(dir);
  validateStatusAndRationale(status, rationale, 'DD3');
  // DD3 hard-refuses agent-exploratory in all cases.
  const normActor = normalizeActor(actor, {requireHuman: true, status, label: 'DD3'});

  const cpDir = path.join(dir, 'checkpoints');
  const dd1 = readJsonOptional(path.join(cpDir, 'dd1-anchor.json'));
  const dd2 = readJsonOptional(path.join(cpDir, 'dd2-subsystems-bench.json'));

  if (!dd1 || dd1.status !== 'approved' || !HUMAN_ACTOR_KINDS.includes(dd1.actor?.kind)) {
    throw Error('DD3 refused: DD1 must be approved by students or mentor first.');
  }
  if (!dd2 || dd2.status !== 'approved' || !HUMAN_ACTOR_KINDS.includes(dd2.actor?.kind)) {
    throw Error('DD3 refused: DD2 must be approved by students or mentor first.');
  }

  const root = projectRoot ? path.resolve(projectRoot) : path.resolve(dir, '../../..');
  const candidates = [
    readinessFile ? path.resolve(root, readinessFile) : null,
    path.join(dir, 'readiness.json'),
    path.join(root, site, detailed, 'designs', designId, 'readiness.json'),
  ].filter(Boolean);
  const resolvedReadinessPath = candidates.find(p => existsSync(p)) ?? null;
  if (!resolvedReadinessPath) {
    throw Error('DD3 refused: authoritative readiness.json is missing.');
  }
  const readiness = readJsonOptional(resolvedReadinessPath);
  if (!readiness || readiness.schema !== READINESS_SCHEMA) {
    throw Error('DD3 refused: readiness.json is not a valid mechanical-readiness-result@1 record.');
  }
  if (readiness.showcaseEligibility !== 'pass') {
    throw Error(`DD3 refused: authoritative readiness.json reports showcaseEligibility="${readiness.showcaseEligibility}" (must be "pass").`);
  }

  let handoffPath = null;
  let handoff = null;
  if (emitHandoff) {
    handoff = handoffOptions && Object.keys(handoffOptions).length
      ? buildDetailedHandoff({
          mode: 'promoted',
          detailedDesign: designId,
          readinessVerdict: readiness.showcaseEligibility,
          ...handoffOptions,
        })
      : extractDetailedHandoff({
          projectRoot: root,
          design: designId,
          inputsDir: dir,
        });
    handoff.origin.readinessVerdict = readiness.showcaseEligibility;
    const hv = validateDetailedHandoff(handoff);
    if (!hv.ok) throw Error('DD3 refused: invalid detailed handoff: ' + hv.errors.join('; '));
    handoffPath = path.join(dir, 'detailed-handoff.json');
    writeJsonAtomicLf(handoffPath, handoff);
  }

  const doc = {
    schema: DD3_SCHEMA,
    checkpoint: 'dd3',
    design: designId,
    status,
    actor: normActor,
    rationale: rationale.trim(),
    recordedAt,
    readiness: {
      file: posix(path.relative(root, resolvedReadinessPath)),
      stepSha256: readiness.stepSha256 ?? null,
      archiveSha256: readiness.archiveSha256 ?? null,
      buildReadiness: readiness.buildReadiness ?? null,
      showcaseEligibility: readiness.showcaseEligibility,
      openFindings: Array.isArray(readiness.findings) ? readiness.findings.filter(f => f?.status !== 'pass').length : 0,
    },
    detailedHandoff: handoff ? {file: posix(path.relative(root, handoffPath)), handoffId: handoff.handoffId} : null,
  };

  const outPath = path.join(cpDir, 'dd3-readiness-gate.json');
  writeJsonAtomicLf(outPath, doc);
  const {indexPath, index} = compileCheckpointsIndex(dir, designId);
  return {filePath: outPath, indexPath, checkpoint: doc, index, handoffPath, handoff};
}

// ---------------------------------------------------------------------------
// 4. Gate Validation
// ---------------------------------------------------------------------------

export function validateDetailedCheckpointGate({
  projectRoot,
  design,
  designDir,
  detailedInputs = 'cad/detailed-design/designs',
  readiness = null,
} = {}) {
  const cp = readDetailedCheckpoints({projectRoot, design, designDir, detailedInputs});
  const errors = [];
  for (const [key, doc] of [['DD1', cp.dd1], ['DD2', cp.dd2], ['DD3', cp.dd3]]) {
    if (!doc) {
      errors.push(`${key} checkpoint is missing.`);
      continue;
    }
    if (doc.status !== 'approved') {
      errors.push(`${key} checkpoint status is "${doc.status}" (must be "approved").`);
    }
    if (!HUMAN_ACTOR_KINDS.includes(doc.actor?.kind)) {
      errors.push(`${key} checkpoint actor.kind is "${doc.actor?.kind}" (must be students or mentor).`);
    }
    if (!isStr(doc.actor?.who) || PLACEHOLDER_WHO.test(doc.actor.who.trim())) {
      errors.push(`${key} checkpoint actor.who is missing or placeholder.`);
    }
  }
  if (cp.dd3) {
    if (cp.dd3.readiness?.showcaseEligibility !== 'pass') {
      errors.push('DD3 checkpoint does not record a passing readiness showcaseEligibility.');
    }
    if (readiness && isStr(readiness.stepSha256) && isStr(cp.dd3.readiness?.stepSha256) &&
        readiness.stepSha256 !== cp.dd3.readiness.stepSha256) {
      errors.push('DD3 checkpoint stepSha256 differs from the readiness review being marked effective.');
    }
  }
  return {ok: errors.length === 0, errors, checkpoints: cp};
}

// ---------------------------------------------------------------------------
// 5. CLI Entrypoint
// ---------------------------------------------------------------------------

function parseArgs(args) {
  const opts = {_: []};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--emit-handoff') { opts.emitHandoff = true; continue; }
    if (arg === '--write-work-list') { opts.writeWorkList = true; continue; }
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
  if (!sub) {
    error('Usage: detailed-checkpoints.mjs <status|seed-ledger|dd1|dd2|dd3> PROJECT --design ID [options]');
    return 2;
  }
  try {
    const opts = parseArgs(rest);
    const projectRoot = path.resolve(opts._[0] ?? opts.project ?? cwd);
    if (!statSync(projectRoot, {throwIfNoEntry: false})?.isDirectory()) {
      throw Error('Supply a valid project directory.');
    }
    const design = opts.design;
    const detailedInputs = opts.detailedInputs ?? 'cad/detailed-design/designs';
    const actor = opts.actorKind || opts.who ? {kind: opts.actorKind ?? 'students', who: opts.who ?? ''} : undefined;

    if (sub === 'status') {
      const state = readDetailedCheckpoints({projectRoot, design, detailedInputs});
      log(JSON.stringify(state, null, 2));
      return 0;
    }
    if (sub === 'seed-ledger') {
      const res = seedSubsystemLedger({
        projectRoot,
        design,
        detailedInputs,
        writeWorkList: Boolean(opts.writeWorkList),
      });
      log(JSON.stringify({file: posix(path.relative(projectRoot, res.filePath)), subsystems: res.ledger.subsystems.length, workItems: res.ledger.workItems.length}, null, 2));
      return 0;
    }
    if (sub === 'dd1') {
      const res = writeDd1({
        projectRoot,
        design,
        detailedInputs,
        status: opts.status ?? 'exploratory',
        actor,
        rationale: opts.rationale,
        preliminaryHandoffFile: opts.preliminaryHandoff ?? null,
        fusionAuthorityRef: opts.fusionAuthority ?? null,
        fusionLineageRef: opts.fusionLineage ?? null,
      });
      log(JSON.stringify(res.checkpoint, null, 2));
      return 0;
    }
    if (sub === 'dd2') {
      const res = writeDd2({
        projectRoot,
        design,
        detailedInputs,
        preliminary: opts.preliminary ?? null,
        status: opts.status ?? 'exploratory',
        actor,
        rationale: opts.rationale,
      });
      log(JSON.stringify(res.checkpoint, null, 2));
      return 0;
    }
    if (sub === 'dd3') {
      const res = writeDd3({
        projectRoot,
        design,
        detailedInputs,
        status: opts.status ?? 'approved',
        actor,
        rationale: opts.rationale,
        readinessFile: opts.readiness ?? null,
        emitHandoff: Boolean(opts.emitHandoff),
      });
      log(JSON.stringify(res.checkpoint, null, 2));
      return 0;
    }
    throw Error(`Unknown subcommand: ${sub}`);
  } catch (err) {
    error(err.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
