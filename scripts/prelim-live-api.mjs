// Live local Preliminary Design Workbench JSON API (/__prelim/*).
// Serves GET /__prelim/state and POST /__prelim/{pd1,pd2,pd3,waive,risk,return}
// with strict CSRF, payload, path-confinement, and actor-authority checks.
// Returns null when readOnly is true (static GitHub Pages stays 100% read-only).
import {existsSync, readdirSync, statSync} from 'node:fs';
import path from 'node:path';

import {benchTags} from './bench-tests.mjs';
import {waivePremise} from './concept-waive.mjs';
import {effectiveReadiness} from './effective-readiness.mjs';
import {posix, readJson} from './lib/io-utils.mjs';
import {computeHandoffStatus, openPhaseReturn} from './phase-contracts.mjs';
import {
  findIssuedVerdict,
  readPrelimCheckpoints,
  validatePrelimCheckpointGate,
  writePd1,
  writePd2,
  writePd3,
} from './prelim-checkpoints.mjs';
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
export const PRELIM_LIVE_STATE_SCHEMA = 'agent-frc/prelim-live-state@1';

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = v => typeof v === 'string' && v.trim().length > 0;
const isVal = v => isStr(v) || (typeof v === 'number' && Number.isFinite(v));

function readJsonOptional(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    return readJson(filePath);
  } catch {
    return null;
  }
}

function listReleases(releasesRoot) {
  if (!existsSync(releasesRoot)) return [];
  try {
    return readdirSync(releasesRoot, {withFileTypes: true})
      .filter(ent => ent.isDirectory() && existsSync(path.join(releasesRoot, ent.name, 'judgement.json')))
      .map(ent => ent.name)
      .sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
  } catch {
    return [];
  }
}

function deriveDefaultActor(checkpoints) {
  for (const doc of [checkpoints?.pd3, checkpoints?.pd2, checkpoints?.pd1]) {
    const kind = doc?.actor?.kind;
    const who = typeof doc?.actor?.who === 'string' ? doc.actor.who.trim() : '';
    if ((kind === 'students' || kind === 'mentor') && who && !PLACEHOLDER_WHO.test(who)) {
      return {kind, who};
    }
  }
  return {kind: 'students', who: ''};
}

function discoverProjectRoot(rootDir, explicitProjectRoot = null) {
  if (explicitProjectRoot) return path.resolve(explicitProjectRoot);
  let cur = path.resolve(rootDir);
  for (let depth = 0; depth <= 4; depth++) {
    if (existsSync(path.join(cur, 'cad', 'preliminary-design', 'releases'))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.resolve(rootDir);
}

/**
 * Create a live workbench handler for Preliminary Design (/__prelim/*).
 * Returns null when readOnly is true or no preliminary releases directory exists.
 */
export function createPrelimLiveHandler({
  rootDir = process.cwd(),
  projectRoot: explicitProjectRoot = null,
  release: defaultRelease = null,
  readOnly = false,
  prelimBase = 'cad/preliminary-design',
  siteBase = 'docs/preliminary-design',
} = {}) {
  if (readOnly) return null;
  const projectRoot = discoverProjectRoot(rootDir, explicitProjectRoot);
  const prelimAbs = assertConfined(path.resolve(projectRoot, prelimBase), projectRoot, 'preliminary directory');
  const releasesRoot = path.join(prelimAbs, 'releases');
  const st = statSync(releasesRoot, {throwIfNoEntry: false});
  if (!st || !st.isDirectory()) return null;

  function resolveRelease(requestedRelease) {
    const releases = listReleases(releasesRoot);
    let chosen = isStr(requestedRelease) ? requestedRelease.trim() : (isStr(defaultRelease) ? defaultRelease.trim() : null);
    if (!chosen) chosen = releases.at(-1) ?? null;
    if (!chosen) throw new HttpError(404, 'No preliminary design releases found.');
    assertSafeId(chosen, 'release');
    const releaseDir = assertConfined(path.join(releasesRoot, chosen), releasesRoot, 'release');
    if (!existsSync(path.join(releaseDir, 'judgement.json'))) {
      throw new HttpError(404, `Preliminary release "${chosen}" has no judgement.json.`);
    }
    return {release: chosen, releases, releaseDir};
  }

  function mirrorPublishedArtifacts(release, releaseDir) {
    const pubDir = path.resolve(projectRoot, siteBase, 'releases', release);
    if (!existsSync(pubDir)) return;
    assertConfined(pubDir, projectRoot, 'published release');
    const cpIdx = readJsonOptional(path.join(releaseDir, 'checkpoints', 'index.json'));
    if (cpIdx) writeJsonAtomicLf(path.join(pubDir, 'checkpoints.json'), cpIdx);
    const handoff = readJsonOptional(path.join(releaseDir, 'preliminary-handoff.json'));
    if (handoff) writeJsonAtomicLf(path.join(pubDir, 'preliminary-handoff.json'), handoff);
    const judgement = readJsonOptional(path.join(releaseDir, 'judgement.json'));
    if (judgement) writeJsonAtomicLf(path.join(pubDir, 'judgement.json'), judgement);
  }

  function buildState(requestedRelease = null) {
    const {release, releases, releaseDir} = resolveRelease(requestedRelease);
    const judgement = readJsonOptional(path.join(releaseDir, 'judgement.json'));
    const verdictEntry = findIssuedVerdict(projectRoot, releaseDir, judgement, {siteBase, release});
    const verdict = verdictEntry?.data ?? null;
    const stageGate = readJsonOptional(path.resolve(projectRoot, siteBase, 'releases', release, 'gate.json'));
    const cpState = readPrelimCheckpoints(releaseDir);
    const gate = validatePrelimCheckpointGate(releaseDir);
    const handoff = readJsonOptional(path.join(releaseDir, 'preliminary-handoff.json'));
    const relFromRoot = posix(path.relative(projectRoot, releaseDir));
    let readiness = null;
    if (judgement) {
      readiness = effectiveReadiness(projectRoot, {
        release: relFromRoot,
        verdict: verdict ?? {reason: 'No issued layout verdict yet'},
      });
    }
    let sync = null;
    try {
      sync = computeHandoffStatus(projectRoot);
    } catch {
      sync = null;
    }
    return {
      schema: PRELIM_LIVE_STATE_SCHEMA,
      ok: true,
      editable: true,
      release,
      releases,
      defaultActor: deriveDefaultActor(cpState),
      checkpoints: {
        exists: cpState.exists,
        steps: cpState.steps,
        pd1: cpState.pd1,
        pd2: cpState.pd2,
        pd3: cpState.pd3,
        gateReady: gate.ok,
        gateErrors: gate.errors,
      },
      judgement,
      verdict,
      stageGate,
      readiness,
      handoff,
      sync,
    };
  }

  function handlePd1(body) {
    const {release, releaseDir} = resolveRelease(body.release);
    const res = writePd1({
      projectRoot,
      release,
      releaseDir,
      prelimBase,
      siteBase,
      actorKind: body.actorKind,
      who: body.who,
      rationale: body.rationale,
      exploratory: Boolean(body.exploratory),
    });
    mirrorPublishedArtifacts(release, releaseDir);
    return {ok: true, saved: toProjectRel(projectRoot, res.outPath), checkpoint: res.document, ...buildState(release)};
  }

  function handlePd2(body) {
    const {release, releaseDir} = resolveRelease(body.release);
    const res = writePd2({
      projectRoot,
      release,
      releaseDir,
      prelimBase,
      siteBase,
      actorKind: body.actorKind,
      who: body.who,
      rationale: body.rationale,
      exploratory: Boolean(body.exploratory),
    });
    mirrorPublishedArtifacts(release, releaseDir);
    return {ok: true, saved: toProjectRel(projectRoot, res.outPath), checkpoint: res.document, ...buildState(release)};
  }

  function handlePd3(body) {
    const {release, releaseDir} = resolveRelease(body.release);
    const res = writePd3({
      projectRoot,
      release,
      releaseDir,
      prelimBase,
      siteBase,
      actorKind: body.actorKind,
      who: body.who,
      rationale: body.rationale,
      exploratory: Boolean(body.exploratory),
      emitHandoff: body.emitHandoff !== false,
      designName: isStr(body.designName) ? body.designName.trim() : null,
    });
    mirrorPublishedArtifacts(release, releaseDir);
    return {
      ok: true,
      saved: toProjectRel(projectRoot, res.outPath),
      checkpoint: res.document,
      ...(res.handoffPath ? {handoffFile: toProjectRel(projectRoot, res.handoffPath)} : {}),
      ...buildState(release),
    };
  }

  function handleWaive(body) {
    const {release, releaseDir} = resolveRelease(body.release);
    const judgementRel = posix(path.relative(projectRoot, path.join(releaseDir, 'judgement.json')));
    const res = waivePremise({
      projectRoot,
      judgementFile: judgementRel,
      premiseId: body.premiseId ?? body.premise,
      basis: body.basis,
      decidedBy: body.decidedBy ?? body.who,
    });
    mirrorPublishedArtifacts(release, releaseDir);
    return {ok: true, waiver: res.waiver, totalWaivers: res.totalWaivers, ...buildState(release)};
  }

  function handleRisk(body) {
    const {release, releaseDir} = resolveRelease(body.release);
    const jPath = assertConfined(path.join(releaseDir, 'judgement.json'), releaseDir, 'judgement.json');
    const judgement = readJson(jPath);
    const id = assertSafeId(body.id, 'risk id');
    const riskText = isStr(body.risk) ? body.risk.trim() : '';
    if (!riskText) throw new HttpError(400, 'Risk description ("risk") must be a non-empty string.');

    const entry = {id, risk: riskText};
    if (isStr(body.closedBy)) {
      entry.closedBy = body.closedBy.trim();
    } else if (isObj(body.benchTest)) {
      const b = body.benchTest;
      if (!isStr(b.measure) || !isVal(b.pass) || !isVal(b.fail) || b.pass === b.fail) {
        throw new HttpError(400, 'benchTest requires non-empty measure and distinct pass/fail values.');
      }
      entry.benchTest = {
        measure: b.measure.trim(),
        pass: typeof b.pass === 'number' ? b.pass : b.pass.trim(),
        fail: typeof b.fail === 'number' ? b.fail : b.fail.trim(),
        ...(isStr(b.unit) ? {unit: b.unit.trim()} : {}),
        ...(isStr(b.tag) && benchTags.includes(b.tag.trim()) ? {tag: b.tag.trim()} : {}),
      };
    } else if (body.allowOpen !== true) {
      throw new HttpError(400, 'Supply either closedBy or a valid benchTest {measure, pass, fail}.');
    }

    const existing = Array.isArray(judgement.risks) ? judgement.risks : [];
    const idx = existing.findIndex(r => isObj(r) && r.id === id);
    if (idx >= 0) existing[idx] = entry;
    else existing.push(entry);
    judgement.risks = existing;
    writeJsonAtomicLf(jPath, judgement);
    mirrorPublishedArtifacts(release, releaseDir);
    return {ok: true, risk: entry, ...buildState(release)};
  }

  function handleReturn(body) {
    const {release, releaseDir} = resolveRelease(body.release);
    const toPhase = isStr(body.toPhase) ? body.toPhase.trim() : 'conceptual-design';
    const fromArtifact = isStr(body.fromArtifact)
      ? body.fromArtifact.trim()
      : posix(path.relative(projectRoot, path.join(releaseDir, 'judgement.json')));
    const doc = openPhaseReturn({
      fromPhase: 'preliminary-design',
      toPhase,
      fromArtifact,
      reason: body.reason,
      evidence: Array.isArray(body.evidence) ? body.evidence : [],
      requestedAction: body.requestedAction,
    });
    const outPath = assertConfined(
      path.join(projectRoot, 'returns', `${doc.returnId}.phase-return.json`),
      projectRoot,
      'phase return',
    );
    writeJsonAtomicLf(outPath, doc);
    return {
      ok: true,
      file: toProjectRel(projectRoot, outPath),
      phaseReturn: doc,
      ...buildState(release),
    };
  }

  async function handleRequest(req, res, decodedPath = null) {
    const urlObj = new URL(req.url || '/', 'http://localhost');
    const rawPathname = decodeURIComponent(urlObj.pathname);
    const pathMatch = /\/releases\/([^/]+)\/__prelim(?:\/|$)/.exec(rawPathname);
    const pathRelease = pathMatch ? pathMatch[1] : null;
    const routePath = decodedPath ?? rawPathname;
    try {
      if (routePath === '/__prelim/state') {
        if (req.method !== 'GET') {
          sendJson(res, 405, {ok: false, error: 'Method not allowed; use GET.'}, {Allow: 'GET'});
          return;
        }
        const relParam = urlObj.searchParams.get('release') ?? pathRelease;
        sendJson(res, 200, buildState(relParam));
        return;
      }

      const routes = {
        '/__prelim/pd1': handlePd1,
        '/__prelim/pd2': handlePd2,
        '/__prelim/pd3': handlePd3,
        '/__prelim/waive': handleWaive,
        '/__prelim/risk': handleRisk,
        '/__prelim/return': handleReturn,
      };
      const handler = Object.hasOwn(routes, routePath) ? routes[routePath] : null;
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
      if (!isStr(body.release) && pathRelease) body.release = pathRelease;
      const result = handler(body);
      sendJson(res, 200, result);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const safeErr = sanitizeMessage(err?.message || 'Request failed', projectRoot, prelimAbs);
      sendJson(res, status, {ok: false, error: safeErr});
    }
  }

  return {
    projectRoot,
    prelimAbs,
    handleRequest,
  };
}
