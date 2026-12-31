/**
 * The physics identity of a checked design: what the layout check read and what it found, with the labels left out.
 *
 * Two commits of one design have the same identity when a rerun of the layout check could not tell them apart: the
 * same generated solids, design source, stages, groups, mounts, displaced control, trials, fixtures, budgets and
 * limits, and the same verdicts. A rename, a moved folder, a reworded title and a rebuilt view leave it unchanged.
 *
 * Left out as labels: every `issue` field, the plan's `presentation`, `view` and `attachment` blocks, the `phase` a
 * stage plays in, and the folder part of each path. A record that embeds the issue name is digested without it, so a
 * rename does not change its digest here.
 */
import {createHash} from 'node:crypto';

const receiptSchema = 'agent-frc/preliminary-layout-result@1';
const verdictSchema = 'agent-frc/layout-verdict@1';
const judgementV2Schema = 'agent-frc/layout-judgement@2';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const named = v => typeof v === 'string' && v.trim().length > 0;
const list = v => Array.isArray(v) ? v : [];
const canonical = v => Array.isArray(v) ? v.map(canonical) : object(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
const lfsPointer = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\r?\n(?:.*\r?\n)*?oid sha256:([0-9a-f]{64})\r?\n/;

/** The SHA-256 of a file's content. A Git LFS pointer names the digest of the file it stands for. */
export function contentSha(bytes) {
  const pointer = bytes.length < 1024 ? lfsPointer.exec(bytes.toString('utf8')) : null;
  return pointer ? pointer[1] : sha(bytes);
}

const textPinExt = /\.(json|md|txt|ya?ml)$/i;

/**
 * Whether `bytes` match `expectedSha` as a pin for `filePath`. Binary files require an exact SHA-256
 * (or Git LFS pointer OID) match. Plain-text files (.json, .md, .txt, .yml, .yaml) also accept
 * LF- or CRLF-normalized UTF-8 digests so cross-platform Git line-ending conversion does not
 * invalidate a pin recorded on another OS.
 */
export function textPinMatches(bytes, expectedSha, filePath = '') {
  if (typeof expectedSha !== 'string' || !expectedSha) return false;
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (contentSha(buf) === expectedSha) return true;
  if (!textPinExt.test(String(filePath ?? ''))) return false;
  const text = buf.toString('utf8');
  const lf = text.replace(/\r\n/g, '\n');
  if (lf !== text && sha(Buffer.from(lf, 'utf8')) === expectedSha) return true;
  const crlf = lf.replace(/\n/g, '\r\n');
  return crlf !== text && sha(Buffer.from(crlf, 'utf8')) === expectedSha;
}

/** A stage without the phase it is shown in and without the folder of each trial it names. */
const stageOf = stage => canonical((function walk(node) {
  if (Array.isArray(node)) return node.map(walk);
  if (!object(node)) return node;
  return Object.fromEntries(Object.entries(node).filter(([k]) => k !== 'file' && k !== 'phase').map(([k, v]) => [k, walk(v)]));
})(stage ?? null));

/** What the check found, by verdict. Measured values are left out; a kernel on another system may round them differently. */
function results(receipt) {
  const r = receipt ?? {};
  return {
    status: r.status ?? null, cycle: list(r.cycle), cases: list(r.cases).map(c => [c?.case, c?.status]).sort(),
    control: [r.control?.case ?? null, r.control?.displaced ?? null, r.control?.offsetMm ?? null, r.control?.witness?.status ?? null],
    massStatus: r.budgets?.massStatus ?? null, electricalCases: list(r.budgets?.electricalCases).map(c => [c?.case, c?.status]).sort(),
    objectives: list(r.narrativeReview?.objectives).map(o => [o?.objective, o?.disposition]).sort(),
    interactions: list(r.interactions).map(i => [i?.id, i?.verdict, i?.trial?.result ?? null]).sort()
  };
}

/**
 * The identity a receipt carries on its own: the digests it recorded and the plan it repeats. It sees a change to the
 * generated solids, the design source, the budgets, the stages or the control. The budget ledger and the premise records embed the
 * issue name, so this form also changes on a rename; it is the one to use when the issue name stays, as in a view
 * refresh, and the fallback when the layout plan is not committed. scripts/stage_preliminary_review.py repeats it.
 */
export function receiptIdentity(receipt) {
  const r = receipt ?? {};
  return canonical({
    ...results(r), step: r.step?.sha256 ?? null, design: r.design?.sha256 ?? null,
    budgets: r.budgets?.source?.sha256 ?? null, limits: r.budgets?.limits?.sha256 ?? null,
    trials: r.trials?.sha256 ?? null, measurements: r.measurements?.sha256 ?? null,
    stages: Object.fromEntries(Object.entries(r.stages ?? {}).map(([name, stage]) => [name, stageOf(stage)])),
    groups: r.groups ?? null, mounts: r.mounts ?? null, datum: r.datum ?? null
  });
}

/** What a layout-verdict@1 found, by verdict. Measured values and ephemeral folder/seconds are left out. */
function verdictResults(v) {
  const d = v ?? {};
  return {
    status: d.status ?? null,
    motions: Object.entries(d.motions ?? {}).map(([m, r]) => [m, r?.status ?? null, r?.allowanceMm ?? null]).sort(),
    cycle: list(d.cycle),
    control: d.control ? [d.control.motion ?? null, d.control.displaced ?? null, d.control.moving ?? null, d.control.offsetMm ?? null, d.control.rejected ?? null] : null,
    weight: list(d.weight?.limits).map(l => [l?.rule ?? l?.name ?? null, l?.status ?? null]).sort(),
    electrical: Object.entries(d.electrical?.motions ?? {}).map(([m, r]) => [m, r?.status ?? null]).sort(),
    objectives: list(d.narrative?.objectives).map(o => [o?.objective ?? null, o?.disposition ?? null]).sort(),
    premises: list(d.premises).map(p => [p?.id ?? null, p?.status ?? null]).sort(),
    interactions: list(d.interactions).map(i => [i?.id ?? null, i?.verdict ?? null, i?.trial?.result ?? null, i?.trial?.state ?? null]).sort(),
    adjustments: list(d.adjustments).map(a => [a?.name ?? null, a?.kind ?? null, a?.measured ?? null, list(a?.findings).map(f => [f?.kind ?? null, f?.status ?? null]).sort()]).sort(),
    missionCases: list(d.missionCases).map(m => [m?.name ?? null, m?.trial ?? null, m?.accomplishes ?? null, m?.objective ?? null, m?.state ?? null, m?.result ?? null]).sort(),
    cargo: d.cargo ? [d.cargo.status ?? null, d.cargo.capacity ?? null, d.cargo.packedCapacityEstimate ?? null, d.cargo.passagesOk ?? null, d.cargo.payloadMassOk ?? null] : null
  };
}

/**
 * The label-free physics identity carried by a layout-verdict@1 on its own (omitting issue, page, seconds,
 * records.folder, measured values and folder prefixes). Used by stage-gate.mjs, design-publication.mjs and view refreshes.
 */
export function verdictIdentity(verdict) {
  const v = verdict ?? {};
  const inp = v.inputs ?? {};
  const baseName = file => typeof file === 'string' ? file.split('/').pop() : null;
  return canonical({
    ...verdictResults(v),
    inputs: {
      source: inp.source?.sha256 ?? null,
      requirements: inp.requirements?.sha256 ?? null,
      narrative: inp.narrative?.sha256 ?? null,
      game: inp.game?.sha256 ?? null,
      generated: inp.generated ? {
        manifest: inp.generated.manifest?.sha256 ?? null,
        designStepSha256: inp.generated.designStepSha256 ?? null,
        fixturesStepSha256: inp.generated.fixturesStepSha256 ?? null
      } : null,
      parts: list(inp.parts).map(p => [baseName(p?.file), p?.sha256 ?? null]).sort(),
      premises: list(inp.premises).map(p => [baseName(p?.file), p?.sha256 ?? null]).sort(),
      ...(inp.conceptHandoff ? {conceptHandoff: inp.conceptHandoff.sha256 ?? null} : {}),
      trials: inp.trials?.sha256 ?? null,
      adjustments: inp.adjustments?.sha256 ?? null,
      jobs: list(v.records?.jobs).map(j => [j?.id ?? null, j?.kind ?? null]).sort()
    },
    groups: v.groups ?? null
  });
}

/** The plan without its labels. */
function planPhysics(plan) {
  if (plan?.schema === judgementV2Schema) {
    const {issue, records, page, attachment, scopeGuidelines, ...rest} = plan;
    return rest;
  }
  const {issue, presentation, view, attachment, stages, ...rest} = plan;
  return {...rest, ...(object(stages) ? {stages: Object.fromEntries(Object.entries(stages).map(([name, stage]) => {
    if (!object(stage)) return [name, stage];
    const {phase, ...physics} = stage;
    return [name, physics];
  }))} : {})};
}

/**
 * The identity of one design.
 *   verdict  its parsed layout-verdict@1 (or legacy receipt via `receipt`)
 *   read     path => bytes or null, for a path as the plan writes it (relative to the folder the check ran in)
 *   plan     the plan's path in that form, or undefined when the inputs are not committed
 *   folder   the design's inputs folder in that form, '' when the check ran inside it
 *   extra    further records to follow from the same folder, such as missions.json
 * Returns {files, results, recorded}. `files` maps each file the plan reaches to a label-free digest and is null when
 * the plan cannot be read. A file that cannot be read is recorded as 'missing'.
 */
export function physicsIdentity({verdict, receipt, read, plan, folder = '', extra = []}) {
  const evidence = verdict ?? receipt;
  const isVerdict = evidence?.schema === verdictSchema;
  const identity = isVerdict
    ? {files: null, results: verdictResults(evidence), recorded: verdictIdentity(evidence)}
    : {files: null, results: results(evidence), recorded: receiptIdentity(evidence)};
  const planBytes = named(plan) ? read(plan) : null;
  if (!planBytes) return identity;
  const prefix = folder ? folder.replace(/\/+$/, '') + '/' : '';
  const local = text => prefix && text.startsWith(prefix) ? text.slice(prefix.length) : text;
  // The STEP is large and has no label in it: the digest recorded stands for its content when not read from bytes.
  const known = new Map([evidence?.step].filter(p => named(p?.file) && named(p?.sha256) && !p.file.endsWith('.json')).map(p => [p.file, p.sha256]));
  const files = {};
  const visit = (file, {strip, typed, bytes} = {}) => {
    const key = local(file);
    if (key in files) return key;
    files[key] = 'pending';
    const json = file.endsWith('.json');
    if (!json && known.has(file)) { files[key] = known.get(file); return key; }
    bytes ??= read(file) ?? (prefix && !file.startsWith(prefix) ? read(prefix + file) : null);
    if (!bytes) { files[key] = !json && named(typed) ? typed : 'missing'; return key; }
    let data;
    if (json) try { data = JSON.parse(bytes.toString('utf8').replace(/^﻿/, '')); } catch { /* digested as bytes */ }
    // A receipt or verdict named as evidence is compared whole.
    if (!object(data) && !Array.isArray(data) || data?.schema === receiptSchema || data?.schema === verdictSchema) { files[key] = contentSha(bytes); return key; }
    files[key] = sha(JSON.stringify(canonical(walk(strip ? strip(data) : data))));
    return key;
  };
  const walk = node => {
    if (Array.isArray(node)) return node.map(walk);
    if (typeof node === 'string') return local(node);
    if (!object(node)) return node;
    const pinned = typeof node.file === 'string', out = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === 'issue' || pinned && key === 'sha256') continue;
      if (pinned && key === 'file') out.pin = visit(value, {typed: node.sha256});
      else out[key] = walk(value);
    }
    return out;
  };
  visit(plan, {strip: data => object(data) ? planPhysics(data) : data, bytes: planBytes});
  if (isVerdict) {
    const inp = evidence.inputs ?? {};
    for (const ref of [inp.generated?.manifest, inp.conceptHandoff, inp.trials, inp.adjustments, ...list(inp.parts)]) {
      if (named(ref?.file)) visit(ref.file, {typed: ref.sha256});
    }
  }
  for (const name of extra) if (read(prefix + name)) visit(prefix + name);
  identity.files = files;
  return identity;
}

/** What differs between two identities, in words a designer can act on. Empty when the physics is the same. */
export function identityDifferences(a, b) {
  const differs = (x, y) => JSON.stringify(x) !== JSON.stringify(y);
  const found = Object.keys(a.results).filter(key => differs(a.results[key], b.results[key])).map(key => 'the ' + key + ' result');
  if (a.files && b.files) {
    for (const name of [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].sort())
      if (a.files[name] !== b.files[name]) found.push(name + (a.files[name] === undefined ? ' (no longer read)' : b.files[name] === undefined ? ' (newly read)' : ''));
    return found;
  }
  // Without a committed plan on both sides, compare what the receipts recorded.
  for (const key of Object.keys(a.recorded)) if (!(key in a.results) && differs(a.recorded[key], b.recorded[key])) found.push('the recorded ' + key);
  return found;
}
