// Live local Detailed Design Workbench JSON API for showcase-serve.mjs.
// Serves GET /__detailed/state and POST /__detailed/{dd1,dd2,dd3,ledger,bench-result,return,refresh-view}
// with strict CSRF, 256 KB body cap, path confinement, and actor-authority checks.
// Returns null when readOnly is true so static builds / --read-only return 404.
import {existsSync, readdirSync, statSync} from 'node:fs';
import path from 'node:path';

import {benchFile, benchTags, effectiveGate, recordResult, summary as benchSummary} from './bench-tests.mjs';
import {
  COTS_STATUSES,
  SUBSYSTEM_STATUSES,
  WORK_ITEM_STATUSES,
  readDetailedCheckpoints,
  seedSubsystemLedger,
  validateSubsystemLedger,
  writeDd1,
  writeDd2,
  writeDd3,
} from './detailed-checkpoints.mjs';
import {refreshView} from './detailed-design-release.mjs';
import {readJson} from './lib/io-utils.mjs';
import {computeHandoffStatus, openPhaseReturn} from './phase-contracts.mjs';
import {
  HttpError,
  MAX_JSON_BODY_BYTES,
  PLACEHOLDER_WHO,
  assertConfined,
  assertSafeId,
  checkSameOrigin,
  readJsonBody,
  sanitizeMessage,
  sendJson,
  toProjectRel,
  writeJsonAtomicLf,
} from './ui/workbench-core.mjs';

export {MAX_JSON_BODY_BYTES};
export const DETAILED_LIVE_STATE_SCHEMA = 'agent-frc/detailed-live-state@1';

const VERSION_RE = /^[1-9][0-9]{0,3}\.(0|[1-9][0-9]{0,3})$/;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = v => typeof v === 'string' && v.trim().length > 0;

function readJsonSafe(absPath) {
  if (!absPath || !existsSync(absPath)) return null;
  try {
    return readJson(absPath);
  } catch {
    return null;
  }
}

function listDesignIds(detailedInputsAbs) {
  if (!existsSync(detailedInputsAbs)) return [];
  const entries = readdirSync(detailedInputsAbs, {withFileTypes: true})
    .filter(d => d.isDirectory())
    .map(d => d.name);
  return entries.sort((a, b) => {
    const aVer = VERSION_RE.test(a);
    const bVer = VERSION_RE.test(b);
    if (aVer && bVer) {
      const [am, an] = a.split('.').map(Number);
      const [bm, bn] = b.split('.').map(Number);
      return am !== bm ? am - bm : an - bn;
    }
    return a.localeCompare(b);
  });
}

function parseActorFromBody(body) {
  if (isObj(body?.actor)) {
    return {
      kind: String(body.actor.kind ?? '').trim(),
      who: String(body.actor.who ?? '').trim(),
    };
  }
  return {
    kind: String(body?.actorKind ?? '').trim(),
    who: String(body?.who ?? '').trim(),
  };
}

export function discoverLiveDetailedDir(rootDir, explicitDetailedInputs = null) {
  if (explicitDetailedInputs) {
    const abs = path.resolve(explicitDetailedInputs);
    const st = statSync(abs, {throwIfNoEntry: false});
    return st && st.isDirectory() ? abs : null;
  }
  let cur = path.resolve(rootDir);
  for (let depth = 0; depth <= 3; depth++) {
    const candidate = path.join(cur, 'cad', 'detailed-design', 'designs');
    const st = statSync(candidate, {throwIfNoEntry: false});
    if (st && st.isDirectory()) return candidate;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

export function createDetailedLiveHandler({
  projectRoot = null,
  rootDir = null,
  detailedDir = null,
  detailedInputs = 'cad/detailed-design/designs',
  site = 'docs',
  detailed = 'detailed-design',
  readOnly = false,
} = {}) {
  if (readOnly) return null;
  let resolvedRoot = null;
  if (isStr(projectRoot)) {
    resolvedRoot = path.resolve(projectRoot);
  } else if (isStr(detailedDir)) {
    resolvedRoot = path.dirname(path.dirname(path.resolve(detailedDir)));
  } else if (isStr(rootDir)) {
    const found = discoverLiveDetailedDir(rootDir);
    resolvedRoot = found ? path.dirname(path.dirname(path.dirname(found))) : null;
  }
  if (!resolvedRoot) return null;

  const detailedInputsAbs = path.resolve(resolvedRoot, detailedInputs);
  if (!isStr(projectRoot) && (!existsSync(detailedInputsAbs) || !statSync(detailedInputsAbs).isDirectory())) {
    return null;
  }
  const publishedTreeAbs = path.resolve(resolvedRoot, site, detailed);
  const returnsDirAbs = path.resolve(resolvedRoot, 'returns');

  function resolveTargetDesign(rawId) {
    const designs = listDesignIds(detailedInputsAbs);
    let id = isStr(rawId) ? assertSafeId(rawId, 'design') : null;
    if (!id) {
      id = designs.at(-1) ?? null;
    }
    if (!id) {
      throw new HttpError(404, 'No detailed design directory found under cad/detailed-design/designs/.');
    }
    const designDir = assertConfined(path.join(detailedInputsAbs, id), detailedInputsAbs, 'design directory');
    if (!existsSync(designDir) || !statSync(designDir).isDirectory()) {
      throw new HttpError(404, `Detailed design "${id}" does not exist.`);
    }
    return {id, designDir, designs};
  }

  function findReadiness(designId, designDir) {
    const candidates = [
      path.join(publishedTreeAbs, 'designs', designId, 'readiness.json'),
      path.join(designDir, 'readiness.json'),
      path.join(resolvedRoot, 'cad', 'detailed-design', 'readiness-result.json'),
    ];
    for (const file of candidates) {
      const doc = readJsonSafe(file);
      if (doc && doc.schema === 'agent-frc/mechanical-readiness-result@1') {
        return {file: toProjectRel(resolvedRoot, file), data: doc};
      }
    }
    return {file: null, data: null};
  }

  function buildStatePayload(rawDesignId = null) {
    const designs = listDesignIds(detailedInputsAbs);
    let designId = isStr(rawDesignId) ? assertSafeId(rawDesignId, 'design') : (designs.at(-1) ?? null);
    if (designId && !existsSync(path.join(detailedInputsAbs, designId))) {
      throw new HttpError(404, `Detailed design "${designId}" does not exist.`);
    }
    const sync = computeHandoffStatus(resolvedRoot);
    if (!designId) {
      return {
        schema: DETAILED_LIVE_STATE_SCHEMA,
        ok: true,
        editable: true,
        design: null,
        designs,
        checkpoints: null,
        ledger: null,
        benchTests: null,
        readiness: null,
        handoff: null,
        openReturns: sync.openReturns ?? [],
        sync,
      };
    }

    const designDir = assertConfined(path.join(detailedInputsAbs, designId), detailedInputsAbs, 'design directory');
    const cp = readDetailedCheckpoints({projectRoot: resolvedRoot, design: designId, detailedInputs});
    const benchPath = path.join(designDir, benchFile);
    const benchGate = existsSync(benchPath)
      ? effectiveGate(resolvedRoot, designId, {file: benchPath, site, detailed, detailedInputs})
      : {record: null, problems: [], handed: {tests: null}};
    const readinessFound = findReadiness(designId, designDir);
    const handoffDoc = readJsonSafe(path.join(designDir, 'preliminary-handoff.json'));
    const detailedHandoffDoc = readJsonSafe(path.join(designDir, 'detailed-handoff.json'));

    return {
      schema: DETAILED_LIVE_STATE_SCHEMA,
      ok: true,
      editable: true,
      design: designId,
      designs,
      checkpoints: {
        exists: cp.exists,
        index: cp.index,
        dd1: cp.dd1,
        dd2: cp.dd2,
        dd3: cp.dd3,
      },
      ledger: cp.ledger,
      benchTests: benchGate.record
        ? {
            file: toProjectRel(resolvedRoot, benchPath),
            record: benchGate.record,
            summary: benchSummary(benchGate.record),
            problems: benchGate.problems,
            ready: benchGate.problems.length === 0,
          }
        : null,
      readiness: readinessFound.data
        ? {file: readinessFound.file, ...readinessFound.data}
        : null,
      handoff: {
        preliminary: handoffDoc,
        detailed: detailedHandoffDoc,
      },
      openReturns: sync.openReturns ?? [],
      sync,
    };
  }

  function handleDd1(body) {
    const {id} = resolveTargetDesign(body.design);
    const actor = parseActorFromBody(body);
    const res = writeDd1({
      projectRoot: resolvedRoot,
      design: id,
      detailedInputs,
      status: body.status ?? 'exploratory',
      actor,
      rationale: body.rationale,
      preliminaryHandoffFile: body.preliminaryHandoffFile ?? null,
      fusionAuthorityRef: body.fusionAuthorityRef ?? null,
      fusionLineageRef: body.fusionLineageRef ?? null,
      subsystemLedgerFile: body.subsystemLedgerFile ?? null,
      benchTestsFile: body.benchTestsFile ?? null,
    });
    return {
      ...buildStatePayload(id),
      saved: toProjectRel(resolvedRoot, res.filePath),
    };
  }

  function handleDd2(body) {
    const {id} = resolveTargetDesign(body.design);
    const actor = parseActorFromBody(body);
    const res = writeDd2({
      projectRoot: resolvedRoot,
      design: id,
      detailedInputs,
      preliminary: body.preliminary ?? null,
      status: body.status ?? 'exploratory',
      actor,
      rationale: body.rationale,
    });
    return {
      ...buildStatePayload(id),
      saved: toProjectRel(resolvedRoot, res.filePath),
    };
  }

  function handleDd3(body) {
    const {id} = resolveTargetDesign(body.design);
    const actor = parseActorFromBody(body);
    let readinessFile = null;
    if (isStr(body.readinessFile)) {
      const resolved = assertConfined(path.resolve(resolvedRoot, body.readinessFile), resolvedRoot, 'readinessFile');
      readinessFile = toProjectRel(resolvedRoot, resolved);
    }
    const res = writeDd3({
      projectRoot: resolvedRoot,
      design: id,
      detailedInputs,
      site,
      detailed,
      status: body.status ?? 'approved',
      actor,
      rationale: body.rationale,
      readinessFile,
      emitHandoff: Boolean(body.emitHandoff),
      handoffOptions: isObj(body.handoffOptions) ? body.handoffOptions : {},
    });
    return {
      ...buildStatePayload(id),
      saved: toProjectRel(resolvedRoot, res.filePath),
      handoffFile: res.handoffPath ? toProjectRel(resolvedRoot, res.handoffPath) : null,
    };
  }

  function handleLedger(body) {
    const {id, designDir} = resolveTargetDesign(body.design);
    const ledgerFile = assertConfined(path.join(designDir, 'subsystem-ledger.json'), designDir, 'subsystem-ledger.json');
    let ledger = readJsonSafe(ledgerFile);
    if (!ledger) {
      if (body.seedIfMissing) {
        ledger = seedSubsystemLedger({projectRoot: resolvedRoot, design: id, detailedInputs}).ledger;
      } else {
        throw new HttpError(404, 'subsystem-ledger.json does not exist for this design.');
      }
    }

    if (isStr(body.subsystemId)) {
      const sub = (ledger.subsystems ?? []).find(s => s.id === body.subsystemId.trim());
      if (!sub) throw new HttpError(404, `Unknown subsystem "${body.subsystemId}".`);
      if (body.status !== undefined) {
        if (!SUBSYSTEM_STATUSES.includes(body.status)) {
          throw new HttpError(400, `Invalid subsystem status "${body.status}". Must be one of ${SUBSYSTEM_STATUSES.join(', ')}.`);
        }
        sub.status = body.status;
      }
      if (body.owner !== undefined) sub.owner = String(body.owner ?? '').trim();
      if (body.cotsStatus !== undefined) {
        if (!COTS_STATUSES.includes(body.cotsStatus)) {
          throw new HttpError(400, `Invalid cotsStatus "${body.cotsStatus}". Must be one of ${COTS_STATUSES.join(', ')}.`);
        }
        sub.cotsStatus = body.cotsStatus;
      }
      if (Array.isArray(body.replacedSolids)) {
        sub.replacedSolids = body.replacedSolids.map(s => String(s ?? '').trim()).filter(Boolean);
      }
      if (body.lastVerdictSummary !== undefined) {
        sub.lastVerdictSummary = body.lastVerdictSummary === null ? null : String(body.lastVerdictSummary).trim();
      }
      if (body.lastCheckedCommit !== undefined) {
        sub.lastCheckedCommit = body.lastCheckedCommit === null ? null : String(body.lastCheckedCommit).trim();
      }
    }

    if (isStr(body.workItemId)) {
      const item = (ledger.workItems ?? []).find(w => w.id === body.workItemId.trim());
      if (!item) throw new HttpError(404, `Unknown workItem "${body.workItemId}".`);
      if (body.workItemStatus !== undefined) {
        if (!WORK_ITEM_STATUSES.includes(body.workItemStatus)) {
          throw new HttpError(400, `Invalid workItemStatus "${body.workItemStatus}".`);
        }
        item.status = body.workItemStatus;
      }
      if (body.evidenceRef !== undefined) {
        item.evidenceRef = body.evidenceRef === null ? null : String(body.evidenceRef).trim();
      }
    }

    ledger.updatedAt = new Date().toISOString();
    const valid = validateSubsystemLedger(ledger);
    if (!valid.ok) throw new HttpError(400, 'Invalid subsystem ledger: ' + valid.errors.join('; '));
    writeJsonAtomicLf(ledgerFile, ledger);
    return {
      ...buildStatePayload(id),
      saved: toProjectRel(resolvedRoot, ledgerFile),
    };
  }

  function handleBenchResult(body) {
    const {id, designDir} = resolveTargetDesign(body.design);
    const testId = isStr(body.test) ? body.test.trim() : isStr(body.id) ? body.id.trim() : '';
    if (!testId) throw new HttpError(400, 'Missing required bench test id ("test").');

    const file = assertConfined(path.join(designDir, benchFile), designDir, benchFile);
    if (!existsSync(file)) throw new HttpError(404, `No ${benchFile} found for design ${id}.`);

    const hasMetadataUpdate = body.tag !== undefined || body.owner !== undefined || body.plan !== undefined;
    if (hasMetadataUpdate) {
      const record = readJson(file);
      const row = (record.tests ?? []).find(t => t?.id === testId);
      if (!row) throw new HttpError(404, `No bench test "${testId}" in ${benchFile}.`);
      if (body.tag !== undefined) {
        if (body.tag !== null && !benchTags.includes(body.tag)) {
          throw new HttpError(400, `Invalid bench test tag "${body.tag}". Use ${benchTags.join(' or ')}.`);
        }
        row.tag = body.tag;
      }
      if (body.owner !== undefined) row.owner = String(body.owner ?? '').trim();
      if (body.plan !== undefined) row.plan = String(body.plan ?? '').trim();
      writeJsonAtomicLf(file, record);
      const publishedBench = path.join(publishedTreeAbs, 'designs', id, benchFile);
      if (existsSync(publishedBench)) {
        writeJsonAtomicLf(assertConfined(publishedBench, publishedTreeAbs, 'published bench-tests.json'), record);
      }
    }

    const hasResult = body.value !== undefined || body.passed !== undefined;
    if (hasResult) {
      recordResult({
        project: resolvedRoot,
        design: id,
        test: testId,
        value: body.value,
        passed: body.passed,
        note: body.note,
        ...(isStr(body.date) ? {date: body.date.trim()} : {}),
        site,
        detailed,
        detailedInputs,
      });
    } else if (!hasMetadataUpdate) {
      throw new HttpError(400, 'Provide value/passed or tag/owner/plan to update a bench test.');
    }

    return {
      ...buildStatePayload(id),
      saved: toProjectRel(resolvedRoot, file),
    };
  }

  function handleReturn(body) {
    const {id, designDir} = resolveTargetDesign(body.design);
    const toPhase = isStr(body.toPhase) ? body.toPhase.trim() : 'preliminary-design';
    const reason = isStr(body.reason) ? body.reason.trim() : '';
    const requestedAction = isStr(body.requestedAction) ? body.requestedAction.trim() : '';
    if (!reason || !requestedAction) {
      throw new HttpError(400, 'phase-return requires non-empty reason and requestedAction.');
    }
    const actor = parseActorFromBody(body);
    if (actor.who && PLACEHOLDER_WHO.test(actor.who)) {
      throw new HttpError(400, `Placeholder reviewer name "${actor.who}" is not allowed.`);
    }

    const fromArtifact = isStr(body.fromArtifact)
      ? body.fromArtifact.trim()
      : toProjectRel(resolvedRoot, designDir);
    const evidence = Array.isArray(body.evidence) ? body.evidence.map(e => String(e ?? '').trim()).filter(Boolean) : [];
    const doc = openPhaseReturn({
      returnId: isStr(body.returnId) ? assertSafeId(body.returnId, 'returnId') : undefined,
      fromPhase: 'detailed-design',
      toPhase,
      fromArtifact,
      reason,
      evidence,
      requestedAction,
    });

    const outPath = assertConfined(
      path.join(returnsDirAbs, `${doc.returnId}.phase-return.json`),
      returnsDirAbs,
      'phase-return file',
    );
    writeJsonAtomicLf(outPath, doc);

    // Mark affected subsystem returned in subsystem-ledger.json if present.
    const ledgerFile = assertConfined(path.join(designDir, 'subsystem-ledger.json'), designDir, 'subsystem-ledger.json');
    if (isStr(body.subsystemId) && existsSync(ledgerFile)) {
      const ledger = readJson(ledgerFile);
      const sub = (ledger.subsystems ?? []).find(s => s.id === body.subsystemId.trim());
      if (sub) {
        sub.status = 'returned';
        if (!Array.isArray(sub.openReturnIds)) sub.openReturnIds = [];
        if (!sub.openReturnIds.includes(doc.returnId)) sub.openReturnIds.push(doc.returnId);
        ledger.updatedAt = new Date().toISOString();
        writeJsonAtomicLf(ledgerFile, ledger);
      }
    }

    return {
      ...buildStatePayload(id),
      returnRecord: doc,
      returnFile: toProjectRel(resolvedRoot, outPath),
    };
  }

  function handleRefreshView(body) {
    const {id} = resolveTargetDesign(body.design);
    const result = refreshView({
      project: resolvedRoot,
      design: id,
      site,
      detailed,
      detailedInputs,
    });
    return {
      ...buildStatePayload(id),
      refreshed: true,
      report: result.report ?? '',
    };
  }

  async function handleRequest(req, res, decodedPath) {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const rawPathname = decodeURIComponent(reqUrl.pathname);
    const pathMatch = /\/designs\/([^/]+)\/__detailed(?:\/|$)/.exec(rawPathname);
    const pathDesign = pathMatch ? pathMatch[1] : null;
    const pathname = decodedPath || rawPathname;
    try {
      if (pathname === '/__detailed/state') {
        if (req.method !== 'GET') {
          sendJson(res, 405, {ok: false, error: 'Method not allowed; use GET.'}, {Allow: 'GET'});
          return;
        }
        const designParam = reqUrl.searchParams.get('design') ?? pathDesign;
        const payload = buildStatePayload(designParam);
        sendJson(res, 200, payload);
        return;
      }

      const routes = {
        '/__detailed/dd1': handleDd1,
        '/__detailed/dd2': handleDd2,
        '/__detailed/dd3': handleDd3,
        '/__detailed/ledger': handleLedger,
        '/__detailed/bench-result': handleBenchResult,
        '/__detailed/return': handleReturn,
        '/__detailed/refresh-view': handleRefreshView,
      };
      const handler = Object.hasOwn(routes, pathname) ? routes[pathname] : null;
      if (!handler) {
        sendJson(res, 404, {ok: false, error: 'Not found'});
        return;
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, {ok: false, error: 'Method not allowed; use POST.'}, {Allow: 'POST'});
        return;
      }
      checkSameOrigin(req);
      const body = await readJsonBody(req);
      if (!isStr(body.design) && pathDesign) body.design = pathDesign;
      const result = handler(body);
      sendJson(res, 200, result);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const safeErr = sanitizeMessage(err?.message || 'Request failed', resolvedRoot, detailedInputsAbs);
      sendJson(res, status, {ok: false, error: safeErr});
    }
  }

  return {
    projectRoot: resolvedRoot,
    detailedInputsAbs,
    handleRequest,
  };
}
