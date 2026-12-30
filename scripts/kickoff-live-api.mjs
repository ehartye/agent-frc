// Live local Kickoff Workbench JSON API for showcase-serve.mjs.
// Serves /__kickoff/state and POST /__kickoff/{cp1,cp2,cp3a,cp3b} with strict CSRF,
// payload, path-confinement, and actor-authority checks. Disabled when readOnly is true
// or no kickoff/ folder is present (static GitHub Pages stays 100% read-only).
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {compileConceptBot, fromSI, validateConceptBot} from './concept-bot.mjs';
import {pinnedKernelRevision} from './game-runtime.mjs';
import {
  computeCheckpointDelta,
  normalizeDriverTier,
  writeArchetypeApproval,
  writeCandidatePool,
  writeMotionScope,
} from './kickoff-checkpoints.mjs';
import {
  loadKickoffCheckpoints,
  renderCheckpointSectionsHtml,
  renderCheckpointStepperHtml,
} from './kickoff-storyboard.mjs';
import {posix, sha256 as sha256Bytes} from './lib/io-utils.mjs';
import {writeRoleSelection} from './role-select.mjs';

export const KICKOFF_LIVE_STATE_SCHEMA = 'agent-frc/kickoff-live-state@1';
export const MAX_JSON_BODY_BYTES = 262144;

const KICKOFF_MARKER_FILES = [
  'motions-catalog.json',
  'motion-scope.json',
  'motion-narratives.json',
  'archetype-approval.json',
  'role-selection.json',
  'candidate-pool.json',
];

const STEPPER_MARKER_RE = /<!--agent-frc:cp-stepper-->[\s\S]*?<!--\/agent-frc:cp-stepper-->/;
const SECTIONS_MARKER_RE = /<!--agent-frc:cp-sections-->[\s\S]*?<!--\/agent-frc:cp-sections-->/;
const CONCEPT_CHECK_SCRIPT = fileURLToPath(new URL('./concept-check.mjs', import.meta.url));
const PLACEHOLDER_WHO = /^(agent|ai|bot|llm|assistant|auto|placeholder|tbd|n\/a|none|unknown|agent-exploratory)$/i;
const WINDOWS_ABS_RE = /^[A-Za-z]:[\\/]/;
const CONCEPT_NUMERIC_KEYS = [
  'topSpeedMps',
  'accelMps2',
  'stowedHeightM',
  'maxHeightM',
  'massMinKg',
  'massMaxKg',
  'storageCapacity',
  'intakeSecondsPerPiece',
  'outputSecondsPerPiece',
  'outputSuccessFraction',
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function normForCompare(absPath) {
  const resolved = path.resolve(absPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideDir(targetAbs, dirAbs) {
  const t = normForCompare(targetAbs);
  const d = normForCompare(dirAbs);
  return t === d || t.startsWith(d + path.sep);
}

function realOrResolved(p) {
  const resolved = path.resolve(p);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function assertConfined(targetAbs, baseDir, label = 'path') {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetAbs);
  if (!isInsideDir(resolvedTarget, resolvedBase)) {
    throw new HttpError(403, `Forbidden ${label}: resolves outside allowed project directory.`);
  }
  if (existsSync(resolvedTarget) && existsSync(resolvedBase)) {
    const realBase = realOrResolved(resolvedBase);
    const realTarget = realOrResolved(resolvedTarget);
    if (!isInsideDir(realTarget, realBase)) {
      throw new HttpError(403, `Forbidden ${label}: symlink escapes allowed project directory.`);
    }
  }
  return resolvedTarget;
}

function assertSafeId(rawId, label = 'id') {
  const id = String(rawId ?? '').trim();
  if (!id) throw new HttpError(400, `Missing required ${label}.`);
  if (id.includes('\0') || id.includes('..') || id.includes('/') || id.includes('\\') || WINDOWS_ABS_RE.test(id)) {
    throw new HttpError(403, `Forbidden ${label}: path traversal characters are not allowed.`);
  }
  return id;
}

function resolveRefInside(baseDir, projectRoot, rawRef, label) {
  if (typeof rawRef !== 'string' || !rawRef.trim()) {
    throw new HttpError(400, `Missing required file reference for ${label}.`);
  }
  if (rawRef.includes('\0')) {
    throw new HttpError(403, `Forbidden ${label}: invalid null byte in path.`);
  }
  const abs = path.isAbsolute(rawRef) ? path.resolve(rawRef) : path.resolve(baseDir, rawRef);
  return assertConfined(abs, projectRoot, label);
}

function toProjectRel(projectRoot, absPath) {
  if (!absPath) return null;
  const resolved = path.resolve(absPath);
  if (!isInsideDir(resolved, projectRoot)) {
    return path.basename(resolved);
  }
  return posix(path.relative(projectRoot, resolved)) || '.';
}

function sanitizeMessage(message, projectRoot, kickoffAbs) {
  let out = String(message ?? 'Request failed');
  for (const root of [kickoffAbs, projectRoot]) {
    if (!root) continue;
    const forms = [root, posix(root)];
    for (const form of forms) {
      if (form && out.includes(form)) {
        const replacement = form === kickoffAbs || form === posix(kickoffAbs)
          ? (toProjectRel(projectRoot, kickoffAbs) || 'kickoff')
          : '.';
        out = out.split(form).join(replacement);
      }
    }
  }
  // Redact any residual absolute OS path or plugin directory path from error messages.
  out = out.replace(/[A-Za-z]:\\(?:[^\s"'`,;()]+\\)+([^\s"'`,;()\\]+)/g, '$1');
  out = out.replace(/(?:^|[\s"'`(])\/(?:Users|home|tmp|var|opt)\/(?:[^\s"'`,;()]+\/)+([^\s"'`,;()/]+)/g, m => {
    const lead = m[0] === '/' ? '' : m[0];
    const base = path.posix.basename(m.trim());
    return `${lead}${base}`;
  });
  return out;
}

function sanitizeDelta(delta, projectRoot, kickoffAbs) {
  if (!delta || typeof delta !== 'object') return delta;
  const cleanStr = s => sanitizeMessage(s, projectRoot, kickoffAbs);
  return {
    ...delta,
    changedCheckpoints: Array.isArray(delta.changedCheckpoints) ? delta.changedCheckpoints.map(cleanStr) : [],
    staleCheckpoints: Array.isArray(delta.staleCheckpoints) ? delta.staleCheckpoints.map(cleanStr) : [],
    deltaActions: Array.isArray(delta.deltaActions) ? delta.deltaActions.map(cleanStr) : [],
    diffNarrative: typeof delta.diffNarrative === 'string' ? cleanStr(delta.diffNarrative) : '',
  };
}

function sanitizeStateForClient(rawState, projectRoot, kickoffAbs) {
  const files = {};
  for (const [k, v] of Object.entries(rawState.files || {})) {
    files[k] = v ? toProjectRel(projectRoot, v) : null;
  }
  return {
    ...rawState,
    files,
    narrativesStaleReasons: (rawState.narrativesStaleReasons || []).map(r => sanitizeMessage(r, projectRoot, kickoffAbs)),
    steps: (rawState.steps || []).map(step => ({
      ...step,
      staleReasons: (step.staleReasons || []).map(r => sanitizeMessage(r, projectRoot, kickoffAbs)),
    })),
    checkpoints: Object.fromEntries(
      Object.entries(rawState.checkpoints || {}).map(([k, cp]) => [
        k,
        {
          ...cp,
          staleReasons: (cp.staleReasons || []).map(r => sanitizeMessage(r, projectRoot, kickoffAbs)),
        },
      ]),
    ),
  };
}

function isKickoffDir(dirPath) {
  const st = statSync(dirPath, {throwIfNoEntry: false});
  if (!st || !st.isDirectory()) return false;
  return KICKOFF_MARKER_FILES.some(name => existsSync(path.join(dirPath, name)));
}

export function discoverLiveKickoffDir(rootDir, explicitKickoffDir = null) {
  if (explicitKickoffDir) {
    const abs = path.resolve(explicitKickoffDir);
    const st = statSync(abs, {throwIfNoEntry: false});
    return st && st.isDirectory() ? abs : null;
  }
  let cur = path.resolve(rootDir);
  for (let depth = 0; depth <= 3; depth++) {
    const candidate = path.join(cur, 'kickoff');
    if (isKickoffDir(candidate)) return candidate;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function findFirstExisting(dir, names) {
  for (const name of names) {
    const full = path.join(dir, name);
    if (existsSync(full)) return full;
  }
  return null;
}

function readJsonFile(absPath) {
  return JSON.parse(readFileSync(absPath, 'utf8').replace(/^\uFEFF/, ''));
}

function isEditableConceptFile(absPath, kickoffAbs) {
  const conceptsDir = path.join(kickoffAbs, 'concepts');
  const realConcepts = realOrResolved(conceptsDir);
  const realTarget = realOrResolved(absPath);
  if (!isInsideDir(realTarget, realConcepts)) return false;
  const relParts = posix(path.relative(realConcepts, realTarget)).split('/');
  if (relParts.includes('seeded-cast')) return false;
  return relParts.length >= 1 && realTarget.toLowerCase().endsWith('.json');
}

function extractConceptParams(doc) {
  const compiled = compileConceptBot(doc);
  const c = compiled.concept;
  const capEntries = Object.entries(c.storage?.capacity || {});
  const storagePiece = capEntries[0]?.[0] ?? null;
  const storageCapacity = capEntries[0]?.[1] ?? null;
  return {
    topSpeedMps: c.drive?.topSpeed ?? null,
    accelMps2: c.drive?.accel ?? null,
    stowedHeightM: c.body?.stowedHeight ?? null,
    maxHeightM: c.body?.maxHeight ?? null,
    massMinKg: c.mass?.min ?? c.mass?.value ?? null,
    massMaxKg: c.mass?.max ?? c.mass?.value ?? null,
    storagePiece,
    storageCapacity,
    intakeSecondsPerPiece: c.inputs?.[0]?.secondsPerPiece ?? null,
    outputSecondsPerPiece: c.outputs?.[0]?.secondsPerPiece ?? null,
    outputSuccessFraction: c.outputs?.[0]?.successFraction ?? null,
  };
}

function readConceptEntry(id, absPath, projectRoot, kickoffAbs) {
  try {
    if (!isInsideDir(absPath, projectRoot)) return null;
    if (!existsSync(absPath)) return null;
    const doc = readJsonFile(absPath);
    const params = extractConceptParams(doc);
    return {
      id: id || doc.id || path.basename(absPath, '.json'),
      file: toProjectRel(projectRoot, absPath),
      editable: isEditableConceptFile(absPath, kickoffAbs),
      params,
    };
  } catch (err) {
    if (err?.code === 'ENOENT' || err instanceof SyntaxError) {
      return null;
    }
    throw err;
  }
}

export function collectConceptEntries({kickoffAbs, projectRoot, rawState}) {
  const concepts = {};
  for (const cand of rawState?.candidatePool?.candidates || []) {
    if (!cand?.id) continue;
    const refFile = typeof cand.concept === 'string' ? cand.concept : cand.concept?.file;
    if (!refFile) continue;
    const abs = path.isAbsolute(refFile) ? path.resolve(refFile) : path.resolve(kickoffAbs, refFile);
    if (!isInsideDir(abs, projectRoot)) continue;
    const entry = readConceptEntry(cand.id, abs, projectRoot, kickoffAbs);
    if (entry) concepts[cand.id] = entry;
  }
  const conceptsDir = path.join(kickoffAbs, 'concepts');
  const st = statSync(conceptsDir, {throwIfNoEntry: false});
  if (st && st.isDirectory()) {
    let entries = [];
    try {
      entries = readdirSync(conceptsDir, {withFileTypes: true});
    } catch {
      entries = [];
    }
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      if (ent.name.endsWith('.check.json')) continue;
      const abs = path.join(conceptsDir, ent.name);
      if (!isInsideDir(abs, projectRoot)) continue;
      const stem = ent.name.slice(0, -5);
      const entry = readConceptEntry(null, abs, projectRoot, kickoffAbs);
      if (!entry) continue;
      if (!concepts[entry.id]) concepts[entry.id] = entry;
      if (!concepts[stem]) concepts[stem] = {...entry, id: entry.id || stem};
    }
  }
  return concepts;
}

function deriveDefaultActor(rawState) {
  const docs = [
    rawState?.candidatePool,
    rawState?.roleSelection,
    rawState?.archetypes,
    rawState?.motionScope,
  ];
  for (const doc of docs) {
    const kind = doc?.actor?.kind;
    const who = typeof doc?.actor?.who === 'string' ? doc.actor.who.trim() : '';
    if ((kind === 'students' || kind === 'mentor') && who && !PLACEHOLDER_WHO.test(who)) {
      return {kind, who};
    }
  }
  return {kind: 'students', who: ''};
}

function loadReplayMetadata(rootDir) {
  const replaysIndex = path.join(rootDir, 'replays', 'index.html');
  const manifestPath = path.join(rootDir, 'replays', 'manifest.json');
  const hasReplays = existsSync(replaysIndex);
  let allRuns = [];
  if (existsSync(manifestPath)) {
    try {
      const manifest = readJsonFile(manifestPath);
      if (Array.isArray(manifest?.runs)) allRuns = manifest.runs;
    } catch {
      allRuns = [];
    }
  }
  return {hasReplays, allRuns};
}

function refreshIndexMarkers(rootDir, rawState) {
  const indexPath = assertConfined(path.join(rootDir, 'index.html'), rootDir, 'index.html');
  const existingHtml = existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : '';
  const hasCp4Section = /\bid\s*=\s*["']candidates["']/i.test(existingHtml);
  const {hasReplays, allRuns} = loadReplayMetadata(rootDir);
  const stepperHtml = renderCheckpointStepperHtml(rawState, {hasCp4Section});
  const sectionsHtml = renderCheckpointSectionsHtml(rawState, {
    hasReplays,
    replayHrefPrefix: 'replays/index.html',
    allRuns,
  });

  if (existingHtml) {
    let updated = existingHtml;
    let changed = false;
    if (STEPPER_MARKER_RE.test(updated)) {
      updated = updated.replace(
        STEPPER_MARKER_RE,
        () => `<!--agent-frc:cp-stepper-->\n${stepperHtml}\n<!--/agent-frc:cp-stepper-->`,
      );
      changed = true;
    }
    if (SECTIONS_MARKER_RE.test(updated)) {
      updated = updated.replace(
        SECTIONS_MARKER_RE,
        () => `<!--agent-frc:cp-sections-->\n${sectionsHtml}\n<!--/agent-frc:cp-sections-->`,
      );
      changed = true;
    }
    if (changed) writeFileSync(indexPath, updated, 'utf8');
  }

  return {stepperHtml, sectionsHtml};
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function checkSameOrigin(req) {
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let parsed;
    try {
      parsed = new URL(String(origin));
    } catch {
      throw new HttpError(403, 'Forbidden: invalid Origin header.');
    }
    const host = String(req.headers.host || '').trim().toLowerCase();
    if (!host || parsed.host.toLowerCase() !== host) {
      throw new HttpError(403, 'Forbidden: cross-origin POST rejected.');
    }
  }
  const secFetchSite = req.headers['sec-fetch-site'];
  if (secFetchSite !== undefined) {
    const val = String(secFetchSite).trim().toLowerCase();
    if (val !== 'same-origin' && val !== 'none') {
      throw new HttpError(403, `Forbidden: Sec-Fetch-Site "${val}" rejected.`);
    }
  }
}

function readJsonBody(req) {
  const contentType = String(req.headers['content-type'] || '').trim().toLowerCase();
  if (!contentType.startsWith('application/json')) {
    throw new HttpError(415, 'Unsupported Media Type: Content-Type must start with application/json.');
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };
    req.on('data', chunk => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        req.pause();
        finish(reject, new HttpError(413, `Payload Too Large: body exceeds ${MAX_JSON_BODY_BYTES} bytes.`));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        finish(reject, new HttpError(400, `Invalid JSON body: ${err.message}`));
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        finish(reject, new HttpError(400, 'Request body must be a JSON object.'));
        return;
      }
      finish(resolve, parsed);
    });
    req.on('error', err => finish(reject, new HttpError(400, err.message)));
  });
}

function applyQuantitySI(qty, fieldPath, siVal) {
  const nextAuthored = fromSI(siVal, fieldPath, qty.unit);
  const prevAuthored = qty.value;
  if (Number.isFinite(prevAuthored) && Math.abs(nextAuthored - prevAuthored) <= 1e-9) {
    return false;
  }
  qty.value = nextAuthored;
  if (qty.min !== undefined && nextAuthored < qty.min) qty.min = nextAuthored;
  if (qty.max !== undefined && nextAuthored > qty.max) qty.max = nextAuthored;
  return true;
}

function applyConceptParams(doc, conceptParams) {
  const nextDoc = structuredClone(doc);
  let changed = false;

  const numParam = key => {
    if (!Object.hasOwn(conceptParams, key) || conceptParams[key] == null || conceptParams[key] === '') return null;
    const v = Number(conceptParams[key]);
    if (!Number.isFinite(v)) throw new HttpError(400, `conceptParams.${key} must be a finite number.`);
    return v;
  };

  const topSpeed = numParam('topSpeedMps');
  if (topSpeed !== null && nextDoc.drive?.topSpeed) {
    changed = applyQuantitySI(nextDoc.drive.topSpeed, 'drive.topSpeed', topSpeed) || changed;
  }
  const accel = numParam('accelMps2');
  if (accel !== null && nextDoc.drive?.accel) {
    changed = applyQuantitySI(nextDoc.drive.accel, 'drive.accel', accel) || changed;
  }
  const stowedH = numParam('stowedHeightM');
  if (stowedH !== null && nextDoc.body?.stowedHeight) {
    changed = applyQuantitySI(nextDoc.body.stowedHeight, 'body.stowedHeight', stowedH) || changed;
  }
  const maxH = numParam('maxHeightM');
  if (maxH !== null && nextDoc.body?.maxHeight) {
    changed = applyQuantitySI(nextDoc.body.maxHeight, 'body.maxHeight', maxH) || changed;
  }

  const massMin = numParam('massMinKg');
  const massMax = numParam('massMaxKg');
  if ((massMin !== null || massMax !== null) && nextDoc.mass) {
    const unit = nextDoc.mass.unit;
    if (massMin !== null) {
      const nextMin = fromSI(massMin, 'mass', unit);
      if (nextDoc.mass.min !== undefined) {
        if (Math.abs(nextMin - nextDoc.mass.min) > 1e-9) {
          nextDoc.mass.min = nextMin;
          changed = true;
        }
      } else if (nextDoc.mass.value !== undefined && Math.abs(nextMin - nextDoc.mass.value) > 1e-9) {
        nextDoc.mass.value = nextMin;
        changed = true;
      }
    }
    if (massMax !== null) {
      const nextMax = fromSI(massMax, 'mass', unit);
      if (nextDoc.mass.max !== undefined) {
        if (Math.abs(nextMax - nextDoc.mass.max) > 1e-9) {
          nextDoc.mass.max = nextMax;
          changed = true;
        }
      } else if (nextDoc.mass.value !== undefined && Math.abs(nextMax - nextDoc.mass.value) > 1e-9) {
        nextDoc.mass.value = nextMax;
        changed = true;
      }
    }
    if (nextDoc.mass.min !== undefined && nextDoc.mass.max !== undefined && nextDoc.mass.value !== undefined) {
      const clamped = Math.min(nextDoc.mass.max, Math.max(nextDoc.mass.min, nextDoc.mass.value));
      if (Math.abs(clamped - nextDoc.mass.value) > 1e-9) nextDoc.mass.value = clamped;
    }
  }

  const storageCap = numParam('storageCapacity');
  if (storageCap !== null && nextDoc.storage?.capacity && typeof nextDoc.storage.capacity === 'object') {
    const firstKey = Object.keys(nextDoc.storage.capacity)[0];
    if (firstKey) {
      const qty = nextDoc.storage.capacity[firstKey];
      const nextInt = Math.round(storageCap);
      if (qty.value !== nextInt) {
        qty.value = nextInt;
        if (qty.min !== undefined && nextInt < qty.min) qty.min = nextInt;
        if (qty.max !== undefined && nextInt > qty.max) qty.max = nextInt;
        changed = true;
      }
    }
  }

  const intakeS = numParam('intakeSecondsPerPiece');
  if (intakeS !== null && nextDoc.inputs?.[0]?.secondsPerPiece) {
    changed = applyQuantitySI(nextDoc.inputs[0].secondsPerPiece, 'inputs[0].secondsPerPiece', intakeS) || changed;
  }
  const outputS = numParam('outputSecondsPerPiece');
  if (outputS !== null && nextDoc.outputs?.[0]?.secondsPerPiece) {
    changed = applyQuantitySI(nextDoc.outputs[0].secondsPerPiece, 'outputs[0].secondsPerPiece', outputS) || changed;
  }
  const successFrac = numParam('outputSuccessFraction');
  if (successFrac !== null && nextDoc.outputs?.[0]?.successFraction) {
    changed = applyQuantitySI(nextDoc.outputs[0].successFraction, 'outputs[0].successFraction', successFrac) || changed;
  }

  return {nextDoc, changed};
}

function dedupeStrings(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const s = String(raw ?? '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function runConceptCheckIfAvailable({conceptAbs, kickoffAbs, projectRoot, candId, existingReceipt, rawState}) {
  if (!existsSync(CONCEPT_CHECK_SCRIPT)) return null;
  const season = rawState?.roleSelection?.season ?? rawState?.motionCatalog?.season ?? null;
  if (!season) return null;
  const res = spawnSync(
    process.execPath,
    [CONCEPT_CHECK_SCRIPT, conceptAbs, '--season', String(season), '--kernel-revision', pinnedKernelRevision],
    {encoding: 'utf8', cwd: projectRoot, windowsHide: true, timeout: 60000},
  );
  if (res.status !== 0 && res.status !== 1) return null;
  let report;
  try {
    report = JSON.parse(String(res.stdout || '').trim());
  } catch (err) {
    if (err instanceof SyntaxError) {
      return null;
    }
    throw err;
  }
  if (!report || report.valid !== true || typeof report.feasible !== 'boolean') return null;

  let receiptAbs = path.join(kickoffAbs, 'concepts', `${candId}.check.json`);
  if (existingReceipt && typeof existingReceipt.file === 'string' && existingReceipt.file.trim()) {
    const candAbs = path.resolve(kickoffAbs, existingReceipt.file);
    if (isInsideDir(candAbs, kickoffAbs)) receiptAbs = candAbs;
  }
  mkdirSync(path.dirname(receiptAbs), {recursive: true});
  const bytes = Buffer.from(JSON.stringify(report, null, 2) + '\n', 'utf8');
  writeFileSync(receiptAbs, bytes);
  return {
    file: posix(path.relative(kickoffAbs, receiptAbs)),
    sha256: sha256Bytes(bytes),
    feasible: Boolean(report.feasible),
  };
}

export function createKickoffLiveHandler({rootDir, kickoffDir = null, readOnly = false} = {}) {
  if (readOnly === true) return null;
  const resolvedRoot = path.resolve(rootDir);
  const kickoffAbs = discoverLiveKickoffDir(resolvedRoot, kickoffDir);
  if (!kickoffAbs) return null;
  const projectRoot = path.dirname(kickoffAbs);
  const kickoffRelDir = toProjectRel(projectRoot, kickoffAbs) || 'kickoff';

  function buildLiveState() {
    const rawState = loadKickoffCheckpoints({kickoffDir: kickoffAbs});
    const delta = sanitizeDelta(computeCheckpointDelta({dir: kickoffAbs}), projectRoot, kickoffAbs);
    const concepts = collectConceptEntries({kickoffAbs, projectRoot, rawState});
    const defaultActor = deriveDefaultActor(rawState);
    const state = sanitizeStateForClient(rawState, projectRoot, kickoffAbs);
    return {
      rawState,
      payload: {
        schema: KICKOFF_LIVE_STATE_SCHEMA,
        editable: true,
        kickoffRelDir,
        defaultActor,
        state,
        delta,
        concepts,
      },
    };
  }

  function handleCp1(body) {
    const catalogFile = findFirstExisting(kickoffAbs, ['motions-catalog.json', 'motion-catalog.json']);
    if (!catalogFile) {
      throw new HttpError(400, 'Missing upstream motions-catalog.json in kickoff/.');
    }
    const existingScopePath = path.join(kickoffAbs, 'motion-scope.json');
    const existingScope = existsSync(existingScopePath) ? readJsonFile(existingScopePath) : null;
    const proposalCheckFiles = [];
    for (const item of existingScope?.proposalChecks || []) {
      const refFile = typeof item === 'string' ? item : item?.file;
      if (!refFile) continue;
      const abs = path.isAbsolute(refFile) ? path.resolve(refFile) : path.resolve(kickoffAbs, refFile);
      if (isInsideDir(abs, projectRoot) && existsSync(abs)) {
        proposalCheckFiles.push(
          typeof item === 'object' && item.summary
            ? {file: abs, summary: item.summary}
            : abs,
        );
      }
    }
    const {outPath} = writeMotionScope({
      outPath: existingScopePath,
      catalogFile,
      actorKind: body.actorKind,
      who: body.who,
      rationale: body.rationale,
      decisions: body.decisions,
      proposalCheckFiles,
    });
    const {rawState, payload} = buildLiveState();
    const {stepperHtml, sectionsHtml} = refreshIndexMarkers(resolvedRoot, rawState);
    return {ok: true, saved: toProjectRel(projectRoot, outPath), ...payload, stepperHtml, sectionsHtml};
  }

  function handleCp2(body) {
    const scopeFile = path.join(kickoffAbs, 'motion-scope.json');
    const narFile = path.join(kickoffAbs, 'motion-narratives.json');
    if (!existsSync(scopeFile)) throw new HttpError(400, 'Missing upstream motion-scope.json in kickoff/.');
    if (!existsSync(narFile)) throw new HttpError(400, 'Missing upstream motion-narratives.json in kickoff/.');

    const existingArchPath = findFirstExisting(kickoffAbs, ['archetype-approval.json', 'archetypes.json']);
    const existingArchDoc = existingArchPath ? readJsonFile(existingArchPath) : null;
    const baseList = Array.isArray(existingArchDoc?.archetypes) ? structuredClone(existingArchDoc.archetypes) : [];
    const origById = new Map(baseList.map(a => [a.id, a]));
    const forwardedTweaks = [];

    let merged;
    if (Array.isArray(body.archetypes) && body.archetypes.length > 0) {
      if (baseList.length === 0) {
        merged = body.archetypes.map(inc => {
          const id = assertSafeId(inc?.id, 'archetype id');
          const botRef = typeof inc.bot === 'string' ? inc.bot : inc.bot?.file;
          const behRef = typeof inc.behavior === 'string' ? inc.behavior : inc.behavior?.file;
          const botAbs = resolveRefInside(kickoffAbs, projectRoot, botRef, `archetype "${id}" bot`);
          const behAbs = resolveRefInside(kickoffAbs, projectRoot, behRef, `archetype "${id}" behavior`);
          return {
            ...inc,
            id,
            bot: botAbs,
            behavior: behAbs,
            ...(inc.driverTier !== undefined ? {driverTier: normalizeDriverTier(inc.driverTier)} : {}),
            headline: inc.headline && typeof inc.headline === 'object' ? {...inc.headline} : {},
            studentTweaks: dedupeStrings(Array.isArray(inc.studentTweaks) ? inc.studentTweaks : []),
          };
        });
      } else {
        merged = baseList.map(a => ({
          ...a,
          headline: a.headline && typeof a.headline === 'object' ? {...a.headline} : {},
          overrides: a.overrides && typeof a.overrides === 'object' ? {...a.overrides} : undefined,
          studentTweaks: Array.isArray(a.studentTweaks) ? [...a.studentTweaks] : [],
        }));
        for (const inc of body.archetypes) {
          const id = assertSafeId(inc?.id, 'archetype id');
          const idx = merged.findIndex(a => a.id === id);
          if (idx >= 0) {
            const target = merged[idx];
            const orig = origById.get(id);
            if (inc.name !== undefined) target.name = String(inc.name).trim();
            if (inc.roleSummary !== undefined) target.roleSummary = String(inc.roleSummary).trim();
            if (inc.driverTier !== undefined) {
              const normTier = normalizeDriverTier(inc.driverTier);
              const prevTier = normalizeDriverTier(orig?.driverTier);
              if (normTier !== prevTier) {
                forwardedTweaks.push(`${id}:driverTier=${normTier}`);
              }
              target.driverTier = normTier;
            }
            if (inc.headline && typeof inc.headline === 'object') {
              const origHl = orig?.headline && typeof orig.headline === 'object' ? orig.headline : {};
              for (const [k, v] of Object.entries(inc.headline)) {
                if (String(v) !== String(origHl[k])) {
                  forwardedTweaks.push(`${id}:${k}=${v}`);
                }
              }
              target.headline = {...target.headline, ...inc.headline};
            }
            if (inc.overrides && typeof inc.overrides === 'object') {
              target.overrides = {...(target.overrides || {}), ...inc.overrides};
            }
            if (Array.isArray(inc.studentTweaks)) {
              target.studentTweaks = dedupeStrings([...target.studentTweaks, ...inc.studentTweaks]);
            }
          } else {
            const botRef = typeof inc.bot === 'string' ? inc.bot : inc.bot?.file;
            const behRef = typeof inc.behavior === 'string' ? inc.behavior : inc.behavior?.file;
            if (!botRef || !behRef) {
              throw new HttpError(400, `Unknown archetype "${id}" and no bot/behavior refs provided.`);
            }
            const botAbs = resolveRefInside(kickoffAbs, projectRoot, botRef, `archetype "${id}" bot`);
            const behAbs = resolveRefInside(kickoffAbs, projectRoot, behRef, `archetype "${id}" behavior`);
            merged.push({
              ...inc,
              id,
              bot: botAbs,
              behavior: behAbs,
              ...(inc.driverTier !== undefined ? {driverTier: normalizeDriverTier(inc.driverTier)} : {}),
              headline: inc.headline && typeof inc.headline === 'object' ? {...inc.headline} : {},
              studentTweaks: dedupeStrings(Array.isArray(inc.studentTweaks) ? inc.studentTweaks : []),
            });
          }
        }
      }
    } else {
      merged = baseList.map(a => ({
        ...a,
        headline: a.headline && typeof a.headline === 'object' ? {...a.headline} : {},
        overrides: a.overrides && typeof a.overrides === 'object' ? {...a.overrides} : undefined,
        studentTweaks: dedupeStrings(Array.isArray(a.studentTweaks) ? a.studentTweaks : []),
      }));
    }

    if (!merged.length) {
      throw new HttpError(400, 'CP2 requires at least one archetype.');
    }

    // Validate explicit tweak strings and forward them plus headline/driverTier diffs to writeArchetypeApproval.
    const tweaks = Array.isArray(body.tweaks) ? body.tweaks : [];
    for (const raw of tweaks) {
      const m = /^([^:]+):([^=]+)=(.+)$/.exec(String(raw ?? '').trim());
      if (!m) throw new HttpError(400, `Invalid tweak "${raw}": expected <archetype-id>:<param>=<value>.`);
      const [, archId] = m;
      if (!merged.find(a => a.id === archId.trim())) {
        throw new HttpError(400, `Tweak references unknown archetype "${archId}".`);
      }
      forwardedTweaks.push(String(raw).trim());
    }

    const outPathTarget = path.join(kickoffAbs, 'archetype-approval.json');
    const {outPath} = writeArchetypeApproval({
      outPath: outPathTarget,
      motionScopeFile: scopeFile,
      motionNarrativesFile: narFile,
      actorKind: body.actorKind,
      who: body.who,
      rationale: body.rationale,
      archetypes: merged,
      tweaks: dedupeStrings(forwardedTweaks),
    });
    const {rawState, payload} = buildLiveState();
    const {stepperHtml, sectionsHtml} = refreshIndexMarkers(resolvedRoot, rawState);
    return {ok: true, saved: toProjectRel(projectRoot, outPath), ...payload, stepperHtml, sectionsHtml};
  }

  function handleCp3a(body) {
    const existingRolePath = path.join(kickoffAbs, 'role-selection.json');
    const existingRole = existsSync(existingRolePath) ? readJsonFile(existingRolePath) : null;
    const evidenceFiles = [];
    for (const ev of existingRole?.evidence || []) {
      const refFile = typeof ev === 'string' ? ev : ev?.file;
      if (!refFile) continue;
      const abs = resolveRefInside(kickoffAbs, projectRoot, refFile, 'role-selection evidence');
      if (existsSync(abs)) evidenceFiles.push(abs);
    }
    if (evidenceFiles.length === 0) {
      const metaFallback = findFirstExisting(kickoffAbs, ['meta-matrix.json', 'meta-report.json', 'meta-discovery.json']);
      if (metaFallback) evidenceFiles.push(metaFallback);
    }
    if (evidenceFiles.length === 0) {
      throw new HttpError(400, 'Missing evidence file: provide existing role-selection.json evidence or kickoff/meta-matrix.json.');
    }
    const archetypesFile = findFirstExisting(kickoffAbs, ['archetype-approval.json', 'archetypes.json']);
    const season = existingRole?.season ?? null;
    const {outPath} = writeRoleSelection({
      outPath: existingRolePath,
      role: body.role,
      title: body.title,
      fallbackRole: body.fallbackRole,
      patternNarrative: body.patternNarrative,
      rationale: body.rationale,
      actorKind: body.actorKind,
      who: body.who,
      recordedBy: body.who,
      season,
      evidenceFiles,
      archetypesFile: archetypesFile || null,
    });
    const {rawState, payload} = buildLiveState();
    const {stepperHtml, sectionsHtml} = refreshIndexMarkers(resolvedRoot, rawState);
    return {ok: true, saved: toProjectRel(projectRoot, outPath), ...payload, stepperHtml, sectionsHtml};
  }

  function handleCp3b(body) {
    const roleFile = path.join(kickoffAbs, 'role-selection.json');
    if (!existsSync(roleFile)) throw new HttpError(400, 'Missing upstream role-selection.json in kickoff/.');
    if (!Array.isArray(body.candidates) || body.candidates.length === 0) {
      throw new HttpError(400, 'CP3b requires at least one candidate entry.');
    }
    const rawBefore = loadKickoffCheckpoints({kickoffDir: kickoffAbs});
    const existingPoolPath = path.join(kickoffAbs, 'candidate-pool.json');
    const existingPool = existsSync(existingPoolPath) ? readJsonFile(existingPoolPath) : null;
    const existingById = new Map((existingPool?.candidates || []).map(c => [c.id, c]));
    const modifiedConcepts = [];
    const nextById = new Map();

    // Seed with existing candidates (re-pinned against current concept/behavior files on disk).
    const resolveOptionalRef = (ref, label) => {
      if (!ref) return undefined;
      const rel = typeof ref === 'string' ? ref : ref?.file;
      return rel ? resolveRefInside(kickoffAbs, projectRoot, rel, label) : undefined;
    };
    for (const prev of existingPool?.candidates || []) {
      const conceptAbs = resolveOptionalRef(prev.concept, `candidate "${prev.id}" concept`);
      const behaviorAbs = resolveOptionalRef(prev.behavior, `candidate "${prev.id}" behavior`);
      const allowedBehAbs = Array.isArray(prev.allowedBehaviors) && prev.allowedBehaviors.length
        ? prev.allowedBehaviors.map((b, i) => resolveOptionalRef(b, `candidate "${prev.id}" allowedBehaviors[${i}]`)).filter(Boolean)
        : undefined;
      nextById.set(prev.id, {
        ...prev,
        concept: conceptAbs || prev.concept,
        ...(behaviorAbs ? {behavior: behaviorAbs} : {}),
        ...(allowedBehAbs?.length ? {allowedBehaviors: allowedBehAbs} : {}),
        ...(prev.baselineControl === true ? {baselineControl: true} : {}),
      });
    }

    for (const inc of body.candidates) {
      const id = assertSafeId(inc?.id, 'candidate id');
      const prev = existingById.get(id) || null;
      let conceptAbs;
      if (prev?.concept) {
        const refFile = typeof prev.concept === 'string' ? prev.concept : prev.concept?.file;
        conceptAbs = resolveRefInside(kickoffAbs, projectRoot, refFile, `candidate "${id}" concept`);
      } else if (inc.concept) {
        const refFile = typeof inc.concept === 'string' ? inc.concept : inc.concept?.file;
        conceptAbs = resolveRefInside(kickoffAbs, projectRoot, refFile, `candidate "${id}" concept`);
      } else {
        conceptAbs = assertConfined(path.join(kickoffAbs, 'concepts', `${id}.json`), projectRoot, `candidate "${id}" concept`);
      }
      if (!existsSync(conceptAbs)) {
        throw new HttpError(400, `Concept file not found for candidate "${id}".`);
      }

      const editable = isEditableConceptFile(conceptAbs, kickoffAbs);
      let conceptChanged = false;
      let checkReceipt = prev?.checkReceipt ? {...prev.checkReceipt} : undefined;

      if (inc.conceptParams && typeof inc.conceptParams === 'object') {
        const hasAnyKey = CONCEPT_NUMERIC_KEYS.some(k => Object.hasOwn(inc.conceptParams, k) && inc.conceptParams[k] != null && inc.conceptParams[k] !== '');
        if (hasAnyKey) {
          const doc = readJsonFile(conceptAbs);
          const {nextDoc, changed} = applyConceptParams(doc, inc.conceptParams);
          if (changed) {
            if (!editable) {
              throw new HttpError(403, `Concept file for "${id}" is not editable (only files under kickoff/concepts/ may be modified).`);
            }
            validateConceptBot(nextDoc);
            writeFileSync(conceptAbs, JSON.stringify(nextDoc, null, 2) + '\n', 'utf8');
            modifiedConcepts.push(toProjectRel(projectRoot, conceptAbs));
            conceptChanged = true;
          }
        }
      }

      if (conceptChanged) {
        if (body.runConceptCheck === true) {
          const refreshed = runConceptCheckIfAvailable({
            conceptAbs,
            kickoffAbs,
            projectRoot,
            candId: id,
            existingReceipt: prev?.checkReceipt,
            rawState: rawBefore,
          });
          checkReceipt = refreshed || undefined;
        } else {
          // Clear stale check receipt so the card honestly shows UNCHECKED instead of a stale PASS.
          checkReceipt = undefined;
        }
      }

      const behaviorRef = inc.behavior !== undefined ? inc.behavior : prev?.behavior;
      const behaviorAbs = behaviorRef
        ? resolveOptionalRef(behaviorRef, `candidate "${id}" behavior`)
        : undefined;
      const allowedBehSource = inc.allowedBehaviors !== undefined ? inc.allowedBehaviors : prev?.allowedBehaviors;
      const allowedBehAbs = Array.isArray(allowedBehSource) && allowedBehSource.length
        ? allowedBehSource.map((b, i) => resolveOptionalRef(b, `candidate "${id}" allowedBehaviors[${i}]`)).filter(Boolean)
        : undefined;
      const baselineControl = inc.baselineControl !== undefined
        ? inc.baselineControl === true
        : prev?.baselineControl === true;

      nextById.set(id, {
        id,
        name: inc.name !== undefined ? String(inc.name).trim() : (prev?.name ?? id),
        concept: conceptAbs,
        ...(behaviorAbs ? {behavior: behaviorAbs} : {}),
        ...(allowedBehAbs?.length ? {allowedBehaviors: allowedBehAbs} : {}),
        ...(baselineControl ? {baselineControl: true} : {}),
        ...(checkReceipt ? {checkReceipt} : {}),
        betsOn: inc.betsOn !== undefined ? String(inc.betsOn).trim() : (prev?.betsOn ?? ''),
        givesUp: inc.givesUp !== undefined ? String(inc.givesUp).trim() : (prev?.givesUp ?? ''),
        ...(Array.isArray(inc.kneeCitations)
          ? {kneeCitations: inc.kneeCitations}
          : (Array.isArray(prev?.kneeCitations) ? {kneeCitations: prev.kneeCitations} : {})),
      });
    }

    const {outPath} = writeCandidatePool({
      outPath: existingPoolPath,
      roleSelectionFile: roleFile,
      actorKind: body.actorKind,
      who: body.who,
      rationale: body.rationale,
      candidates: [...nextById.values()],
    });
    const {rawState, payload} = buildLiveState();
    const {stepperHtml, sectionsHtml} = refreshIndexMarkers(resolvedRoot, rawState);
    return {
      ok: true,
      saved: toProjectRel(projectRoot, outPath),
      modifiedConcepts,
      ...payload,
      stepperHtml,
      sectionsHtml,
    };
  }

  async function handleRequest(req, res, decodedPath) {
    try {
      if (decodedPath === '/__kickoff/state') {
        if (req.method !== 'GET') {
          sendJson(res, 405, {ok: false, error: 'Method not allowed; use GET.'}, {Allow: 'GET'});
          return;
        }
        const {payload} = buildLiveState();
        sendJson(res, 200, payload);
        return;
      }

      const routes = {
        '/__kickoff/cp1': handleCp1,
        '/__kickoff/cp2': handleCp2,
        '/__kickoff/cp3a': handleCp3a,
        '/__kickoff/cp3b': handleCp3b,
      };
      const handler = Object.hasOwn(routes, decodedPath) ? routes[decodedPath] : null;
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
      const result = handler(body);
      sendJson(res, 200, result);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 400;
      const safeErr = sanitizeMessage(err?.message || 'Request failed', projectRoot, kickoffAbs);
      sendJson(res, status, {ok: false, error: safeErr});
    }
  }

  return {
    kickoffAbs,
    projectRoot,
    kickoffRelDir,
    handleRequest,
  };
}
