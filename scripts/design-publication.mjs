#!/usr/bin/env node
/**
 * Check what a project publishes about its designs. The coding agent runs this before pushing; it is a tool of the
 * agent and no part of the project's CI. It never runs the layout check:
 *
 *   1. Every in-progress or effective design carries a layout-checked receipt of its committed layout plan, and the
 *      files that receipt names are the committed ones.
 *   2. The numbers the review scene shows equal the receipt.
 *   3. A mission case plays a represented objective on a passing operating case.
 *   4. An in-progress detailed design names an effective preliminary release and its receipt is on the Fusion export.
 *   5. An effective detailed design carries its bench-test record: every before-build test has a passing result and
 *      every on-robot test has an owner and a plan.
 *   6. One status index per phase, with at most one effective design and the primary view computed from it. A
 *      design whose ID is a version, MAJOR.MINOR, belongs to an architecture the index names, and a detailed version
 *      keeps the major number of the preliminary design it is built on.
 *   7. A design that was effective on the default branch of the remote keeps its physics: a rename, a status or
 *      wording change and a rebuilt view pass, and a change to what the layout check read or found is refused,
 *      because that work belongs to the next minor version, opened as a draft.
 *   8. A design this change makes effective carries the record of its stage gate (stage-gate.mjs), which the command
 *      that marks it effective writes after running the full layout check on the committed design, and its
 *      effective-readiness report meets every criterion.
 *   9. No tracked file holds a personal machine path or a credential, and the project carries no plugin file.
 *
 * Only the preliminary releases the change touches are checked against 1 to 8. A release is touched when a file in its
 * own published or input folder changed since the base commit, or when the change makes it effective. A change to its
 * index entry alone, such as superseding it, does not touch it: it stands on its published files, as it was accepted.
 * Without a base commit every release is checked.
 *
 * It also lists, as advice that blocks nothing, the published files that no page, index or listed design leads to:
 * publishing the folder puts them online with the rest.
 *
 * A detailed design whose mechanical-readiness review does not pass cannot be effective. A withdrawn design is a
 * status with a reason; its files may leave the site. The check reads data only: it never inspects page markup.
 */
import {createHash} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {architectureName, currentFor, designName, designStatuses, designTitle, detailedTitle, releaseId, stateOf, statusOf, versionOf} from './design-status.mjs';
import {effectiveReadiness, passingResults, readinessText} from './effective-readiness.mjs';
import {compareWithReceipt, compareWithVerdict, readScene} from './review-scene.mjs';
import {contentSha, identityDifferences, physicsIdentity, receiptIdentity, textPinMatches, verdictIdentity} from './physics-identity.mjs';
import {scanTree} from '../templates/project-ci/scan.mjs';
import {unlinkedAdvice} from './published-content.mjs';
import {benchFile, effectiveProblems, handedOver, summary as benchSummary, summaryText as benchText} from './bench-tests.mjs';
import {resolveKernelCliPython} from './game-runtime.mjs';

const receiptSchema = 'agent-frc/preliminary-layout-result@1', verdictSchema = 'agent-frc/layout-verdict@1';
const verdictFile = 'layout-verdict.json', judgementFile = 'judgement.json';
const readinessSchema = 'agent-frc/mechanical-readiness-result@1';
const accomplishments = ['acquired', 'delivered', 'scored', 'climb-held'];
const verdictAccomplishments = ['acquired', 'delivered', 'scored', 'climbed', 'climb-held'];
const kinds = ['operating-case'];
const sceneFile = 'review-scene.json.gz';
export const pluginVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const isVerdict = doc => doc?.schema === verdictSchema;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const named = v => typeof v === 'string' && v.trim().length > 0;
const list = v => Array.isArray(v) ? v : [];
function check(ok, message) { if (!ok) throw Error(message); }
function parse(bytes, what) {
  try { return JSON.parse(bytes.toString('utf8').replace(/^﻿/, '')); } catch { throw Error('Unreadable ' + what); }
}

/** The physics a verdict or receipt must record: layout-checked, every motion, weight, voltage case passing, displaced control rejected. */
export function checkPhysics(evidence, where, {rerun = false} = {}) {
  if (isVerdict(evidence)) {
    check(named(evidence.issue), where + ' needs an Agent FRC preliminary-check verdict');
    check(evidence.status === 'layout-checked', where + ' needs a layout-checked verdict; found ' + evidence.status);
    check(list(evidence.reopen).length === 0, where + ' holds a reopened premise');
    const motions = object(evidence.motions) ? Object.entries(evidence.motions) : [];
    check(motions.length && motions.every(([id, m]) => named(id) && object(m) && m.status === 'pass'), where + ' needs every motion clearance to pass');
    check(object(evidence.control) && evidence.control.rejected === true, where + ' needs the displaced control to be rejected');
    const limits = list(evidence.weight?.limits);
    check(limits.length && limits.every(l => ['pass', 'not applicable'].includes(l?.status)), where + ' needs every weight limit to pass');
    const elec = object(evidence.electrical?.motions) ? Object.entries(evidence.electrical.motions) : [];
    check(elec.every(([, r]) => r?.status === 'pass'), where + ' needs every powered-motion electrical check to pass');
    if (evidence.cargo) check(evidence.cargo.status === 'pass', where + ' needs cargo storage and clearance checks to pass');
    check(!list(evidence.attachment?.floating).length, where + ' has floating robot solids');
    return;
  }
  const receipt = evidence;
  check(receipt?.schema === receiptSchema && named(receipt.issue), where + ' needs an Agent FRC preliminary-check receipt');
  check(receipt.status === 'layout-checked', where + ' needs a layout-checked receipt; found ' + receipt.status);
  check(receipt.partial !== true, where + ': a partial receipt is not a checked layout');
  check(rerun || receipt.physicsOnly !== true, where + ': publish the receipt of a full check, not a --physics-only rerun');
  check(list(receipt.missingInputs).length === 0, where + ' lists missing inputs');
  check(list(receipt.reopen).length === 0, where + ' holds a reopened premise');
  const cases = list(receipt.cases);
  check(cases.length && cases.every(c => object(c) && named(c.case) && c.status === 'pass'), where + ' needs every clearance case to pass');
  check(object(receipt.control?.witness) && receipt.control.witness.status === 'fail', where + ' needs the displaced control to be rejected');
  check(receipt.budgets?.massStatus === 'pass', where + ' needs a passing inspection mass budget');
  const duties = list(receipt.budgets.electricalCases);
  check(duties.length && duties.every(r => r?.status === 'pass'), where + ' needs every loaded-voltage case to pass');
}

/** The trials a stage binds its payload paths to, by name: a contact transport, a free path or a path a field fixture supports. */
const stageTrials = stage => [...Object.values(stage?.transportedBy ?? {}), ...Object.values(stage?.freePath ?? {}), ...Object.values(stage?.supportedBy ?? {})].map(x => x?.trial).filter(Boolean);

/** What a rerun must reproduce: the inputs by digest and every verdict. Measured values and ephemeral run fields are left out. */
export function verdict(evidence) {
  if (isVerdict(evidence)) {
    const inp = evidence.inputs ?? {};
    return {
      issue: evidence.issue, status: evidence.status,
      planSha256: inp.planSha256 ?? null,
      source: inp.source ?? null, requirements: inp.requirements ?? null, narrative: inp.narrative ?? null, game: inp.game ?? null,
      generated: inp.generated ?? null, parts: list(inp.parts), premises: list(inp.premises),
      ...(inp.conceptHandoff ? {conceptHandoff: inp.conceptHandoff} : {}),
      trials: inp.trials ?? null, adjustments: inp.adjustments ?? null,
      jobs: list(evidence.records?.jobs).map(j => [j?.id ?? null, j?.kind ?? null]).sort(),
      cycle: list(evidence.cycle),
      motions: Object.entries(evidence.motions ?? {}).map(([m, r]) => [m, r?.status ?? null, r?.allowanceMm ?? null]).sort(),
      control: evidence.control ? [evidence.control.motion ?? null, evidence.control.displaced ?? null, evidence.control.moving ?? null, evidence.control.offsetMm ?? null, evidence.control.rejected ?? null] : null,
      weight: list(evidence.weight?.limits).map(l => [l?.rule ?? l?.name ?? null, l?.status ?? null]).sort(),
      electrical: Object.entries(evidence.electrical?.motions ?? {}).map(([m, r]) => [m, r?.status ?? null]).sort(),
      objectives: list(evidence.narrative?.objectives).map(o => [o?.objective ?? null, o?.disposition ?? null]).sort(),
      premisesStatus: list(evidence.premises).map(p => [p?.id ?? null, p?.status ?? null]).sort(),
      interactions: list(evidence.interactions).map(i => [i?.id ?? null, i?.verdict ?? null, i?.trial?.result ?? null, i?.trial?.state ?? null]).sort(),
      adjustmentsFound: list(evidence.adjustments).map(a => [a?.name ?? null, a?.kind ?? null, a?.measured ?? null, list(a?.findings).map(f => [f?.kind ?? null, f?.status ?? null]).sort()]).sort(),
      missionCases: list(evidence.missionCases).map(m => [m?.name ?? null, m?.trial ?? null, m?.accomplishes ?? null, m?.objective ?? null, m?.state ?? null, m?.result ?? null]).sort(),
      cargo: evidence.cargo ? [evidence.cargo.status ?? null, evidence.cargo.capacity ?? null, evidence.cargo.packedCapacityEstimate ?? null, evidence.cargo.passagesOk ?? null, evidence.cargo.payloadMassOk ?? null] : null
    };
  }
  const receipt = evidence;
  return {
    issue: receipt.issue, status: receipt.status, planSha256: receipt.planSha256, stepSha256: receipt.step?.sha256, designSha256: receipt.design?.sha256,
    cycle: list(receipt.cycle), cases: list(receipt.cases).map(c => [c.case, c.status]).sort(),
    stages: Object.entries(receipt.stages ?? {}).map(([name, stage]) => [name, stage?.purpose, stageTrials(stage).sort()]).sort(),
    objectives: list(receipt.narrativeReview?.objectives).map(o => [o?.objective, o?.disposition]).sort(),
    control: [receipt.control?.case, receipt.control?.displaced, receipt.control?.witness?.status],
    massStatus: receipt.budgets?.massStatus, budgetsSha256: receipt.budgets?.source?.sha256, limitsSha256: receipt.budgets?.limits?.sha256,
    electricalCases: list(receipt.budgets?.electricalCases).map(r => [r.case, r.status]).sort(),
    trialsSha256: receipt.trials?.sha256, measurementsSha256: receipt.measurements?.sha256,
    interactions: list(receipt.interactions).map(i => [i?.id, i?.verdict, i?.trial?.result ?? null, i?.trial?.state ?? null]).sort()
  };
}
/** The fields in which a rerun's verdict differs from the committed verdict or receipt. */
export function compareVerdicts(committed, rerun) {
  const a = verdict(committed), b = verdict(rerun);
  return Object.keys(a).filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

/**
 * The evidence in one published directory, given as a map of file name to bytes: the verdict's (or receipt's) physics,
 * the scene's numbers against it, and the record's mission cases. Returns the parsed verdict or receipt.
 */
export function checkEvidence(where, files, record) {
  if (files.has(verdictFile)) {
    const v = parse(files.get(verdictFile), 'verdict of ' + where);
    checkPhysics(v, where);
    check(record.issue === undefined || record.issue === v.issue, where + ': the record and the verdict name different issues');
    check(files.has(sceneFile), where + ' has no ' + sceneFile + '; regenerate the review with preliminary-page');
    let read;
    try { read = readScene(files.get(sceneFile)); } catch { throw Error(where + ': unreadable ' + sceneFile); }
    const differ = compareWithVerdict(read.scene, v);
    check(!differ.length, where + ': the review scene shows results that differ from the verdict: ' + differ.join('; '));
    const represented = new Set(list(v.narrative?.objectives).filter(o => o?.disposition === 'represented').map(o => o.objective));
    const animations = read.scene.animations;
    check(Array.isArray(animations), where + ': the review scene lists no animations, so the page cannot play it. Regenerate the review with preliminary-page');
    const missions = record.missionCases;
    check(Array.isArray(missions) && missions.length, where + ' declares no mission case');
    const judgedMissions = new Map(list(v.missionCases).map(m => [m?.name, m]));
    for (const m of missions) {
      check(object(m) && named(m.name) && named(m.trial) && verdictAccomplishments.includes(m.accomplishes) && named(m.objective),
        where + ': each mission case needs a name, trial, accomplishment (' + verdictAccomplishments.join(', ') + ') and objective');
      const mission = where + ' mission case ' + m.name;
      check(represented.has(m.objective), mission + ' must accomplish a represented narrative objective');
      const vm = judgedMissions.get(m.name);
      check(vm && vm.trial === m.trial && vm.accomplishes === m.accomplishes && vm.objective === m.objective,
        mission + ' must match a checked mission case in the verdict');
      check(passingResults.includes(vm.result), mission + ' needs a passing trial in the verdict (found ' + vm.result + ')');
      check(animations.some(a => a?.mission === true && list(a.cases).length),
        mission + ' has no mission animation in the review');
    }
    return v;
  }
  check(files.has('receipt.json'), where + ' has no ' + verdictFile + ' or receipt.json');
  const receipt = parse(files.get('receipt.json'), 'receipt of ' + where);
  checkPhysics(receipt, where);
  check(record.issue === undefined || record.issue === receipt.issue, where + ': the record and the receipt name different issues');
  check(files.has(sceneFile), where + ' has no ' + sceneFile + '; regenerate the review with --write-view');
  let read;
  try { read = readScene(files.get(sceneFile)); } catch { throw Error(where + ': unreadable ' + sceneFile); }
  const differ = compareWithReceipt(read, receipt);
  check(!differ.length, where + ': the review scene shows results that differ from the receipt: ' + differ.join('; '));
  const shown = new Map(list(read.scene.cases).map(c => [c.id, c.status]));
  const represented = new Set(list(receipt.narrativeReview?.objectives).filter(o => o?.disposition === 'represented').map(o => o.objective));
  const animations = read.scene.animations;
  check(Array.isArray(animations), where + ': the review scene lists no animations, so the page cannot play it. Regenerate the review with --write-view');
  const missions = record.missionCases;
  check(Array.isArray(missions) && missions.length, where + ' declares no mission case');
  for (const m of missions) {
    check(object(m) && named(m.case) && kinds.includes(m.kind) && accomplishments.includes(m.accomplishes) && named(m.objective),
      where + ': each mission case needs a case, kind (' + kinds.join(', ') + '), accomplishment (' + accomplishments.join(', ') + ') and objective');
    const mission = where + ' mission case ' + m.case;
    check(represented.has(m.objective), mission + ' must accomplish a represented narrative objective');
    check(receipt.stages?.[m.case]?.purpose === 'operating' && list(receipt.cycle).includes(m.case), mission + ' must be an operating case in the checked cycle');
    check(receipt.cases.some(c => c.case === m.case && c.status === 'pass') && shown.get(m.case) === 'pass', mission + ' needs passing evidence played in the review');
    // An animation shows a mission phase; a case is one checked segment of it.
    check(animations.some(a => a?.mission === true && list(a.cases).includes(m.case)),
      mission + ' is not played by a mission animation of the review. Its phase is marked "headline": false under presentation.phases; name a case of a headline phase');
  }
  return receipt;
}

/**
 * The effective-readiness report of a preliminary release: its committed judgement file and published layout verdict,
 * which the stage gate reproduces. `inputs` and `published` are folders; `design` titles the report.
 */
export function releaseReadiness(root, inputs, published, design) {
  const rel = full => path.relative(root, full).split(path.sep).join('/');
  const verdictPath = path.join(published, verdictFile);
  const verdictObj = existsSync(verdictPath)
    ? parse(readFileSync(verdictPath), 'verdict of ' + rel(published))
    : {reason: existsSync(path.join(published, 'receipt.json'))
      ? 'Published release at ' + rel(published) + ' uses legacy receipt.json; rerun preliminary-check with layout-judgement@2 and stage layout-verdict.json'
      : 'Missing published ' + verdictFile + ' at ' + rel(published)};
  return effectiveReadiness(root, {plan: rel(path.join(inputs, judgementFile)), verdict: verdictObj, design});
}

/** The criteria a readiness report does not meet, each with its reasons, in one sentence; empty when it meets them all. */
export const unmetCriteria = report => report.criteria.filter(c => !c.met).map(c => c.title + ' (' + c.reasons.join('; ') + ')').join('; ');

/**
 * The files a change touches, by project-relative path: changed since the base commit, staged or not, and untracked.
 * Null without a usable base: then every release counts as touched.
 */
function changedSince(root, base) {
  try {
    const git = (...args) => execFileSync('git', ['-C', root, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1024 * 1024 * 1024});
    return [...git('diff', '--name-only', '--no-renames', '--relative', '-z', base, '--').split('\0'),
      ...git('ls-files', '--others', '--exclude-standard', '-z').split('\0')].filter(Boolean);
  } catch { return null; }
}

/** What a reviewer needs from a mechanical-readiness review result: its verdicts and the findings that do not pass. */
export function readinessSummary(review) {
  const open = list(review.findings).filter(f => f?.status !== 'pass' && f?.status !== 'closed');
  return ['Mechanical-readiness review of ' + (review.configuration ?? 'the design'), 'Build readiness: ' + review.buildReadiness,
    'Showcase eligibility: ' + review.showcaseEligibility, 'Findings not passing: ' + open.length,
    ...open.slice(0, 20).map(f => '  - ' + [f.domain, f.subject, f.status, f.reason].filter(named).join(': '))].join('\n') + '\n';
}

/** How the check names a detailed design in its messages: by name and version. */
export const detailedWhere = (index, id) => 'Detailed design ' + detailedTitle(index, id);

/** The primary view of the detailed designs: the effective design, else the newest in-progress one, which otherwise shows beside it. */
export function primaryView(index) {
  const of = status => index.designs.filter(id => index.designStatus[id] === status).at(-1) ?? null;
  const effective = of('effective'), progress = of('in-progress');
  return {current: effective ?? progress, beside: effective ? progress : null};
}

function namesUnder(dir) {
  const names = [];
  if (!existsSync(dir)) return names;
  (function walk(folder, prefix) {
    for (const item of readdirSync(folder, {withFileTypes: true})) {
      if (item.isDirectory()) walk(path.join(folder, item.name), prefix + item.name + '/');
      else if (item.isFile()) names.push(prefix + item.name);
    }
  })(dir, '');
  return names.sort();
}
const filesUnder = dir => new Map(namesUnder(dir).map(name => [name, readFileSync(path.join(dir, name))]));
const folders = dir => existsSync(dir) ? readdirSync(dir, {withFileTypes: true}).filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => d.name) : [];
function inside(root, name, what) {
  check(named(name) && !path.isAbsolute(name), what + ' must be a project-relative path');
  const full = path.resolve(root, name), rel = path.relative(root, full);
  check(!rel.startsWith('..') && !path.isAbsolute(rel), what + ' must stay inside the project');
  return full;
}

/** Run the layout check on committed inputs in an isolated temporary records folder and return its layout-verdict@1 JSON. */
export function runLayoutCheck({project, plan, budgetMinutes = 45, workers, python = resolveKernelCliPython()}) {
  const script = fileURLToPath(new URL('./layout_check.py', import.meta.url));
  const recordsDir = mkdtempSync(path.join(os.tmpdir(), 'frc-gate-records-'));
  try {
    const args = ['-B', script, project, plan, '--require-checked', '--json', '--records-dir', recordsDir,
      ...(workers === undefined ? [] : ['--workers', String(workers)])];
    const run = spawnSync(python, args, {stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1024 * 1024 * 1024, timeout: budgetMinutes * 60000});
    if (run.error?.code === 'ETIMEDOUT') throw Error('the layout check exceeded its ' + budgetMinutes + ' minute budget');
    if (run.error) throw Error('the layout check could not start (' + python + '): ' + run.error.message);
    if (run.status === 0 || (run.status === 1 && run.stdout.toString('utf8').trim())) {
      try { return parse(run.stdout, 'rerun verdict'); } catch { /* fall through to exit status error */ }
    }
    throw Error('the layout check ended with an error (exit ' + run.status + '); see the log above');
  } finally {
    rmSync(recordsDir, {recursive: true, force: true});
  }
}

/** The files a receipt records by digest, each with the name a message gives it. */
const receiptPins = receipt => [['generated STEP', receipt.step], ['design source', receipt.design],
  ['budget ledger', receipt.budgets?.source], ['limits', receipt.budgets?.limits], ['trial campaign', receipt.trials], ['measurements', receipt.measurements]].filter(([, pin]) => named(pin?.file) && named(pin?.sha256));

/** The files a layout-verdict@1 records by digest under `inputs`, each with the name a message gives it. */
function verdictPins(v) {
  const inp = v.inputs ?? {}, out = [
    ['design source', inp.source], ['requirements', inp.requirements], ['narrative', inp.narrative], ['kickoff game selection', inp.game],
    ['generated manifest', inp.generated?.manifest], ['trial campaign', inp.trials], ['adjustments record', inp.adjustments]
  ];
  if (named(inp.generated?.manifest?.file) && named(inp.generated?.designStepSha256)) {
    out.push(['generated STEP', {file: path.posix.join(path.posix.dirname(inp.generated.manifest.file), 'design.step'), sha256: inp.generated.designStepSha256}]);
  }
  for (const part of list(inp.parts)) out.push(['part file', part]);
  for (const premise of list(inp.premises)) out.push(['premise', premise]);
  if (inp.conceptHandoff) out.push(['concept handoff', inp.conceptHandoff]);
  return out.filter(([, pin]) => named(pin?.file) && named(pin?.sha256));
}

/**
 * Whether a design was checked from the project root.
 */
export function checkedFromRoot(root, project, evidence) {
  if (isVerdict(evidence)) return evidence.inputs?.checkedFromRoot !== false;
  const recorded = [evidence?.view?.file, evidence?.step?.file].find(named);
  const pinnedFile = recorded ? path.resolve(root, recorded) : null, into = pinnedFile && path.relative(project, pinnedFile);
  return project !== root && !!into && into !== '..' && !into.startsWith('..' + path.sep) && !path.isAbsolute(into) && existsSync(pinnedFile);
}

/**
 * A verdict or receipt belongs to the committed files: it is of the layout plan in `project`, and each file it names
 * by digest is that file. Throws on a stale record. Returns {fromRoot, absent}: the files it names that are not there.
 */
export function committedReceipt(root, project, planName, evidence, where) {
  const rel = full => path.relative(root, full).split(path.sep).join('/'), planFile = path.join(project, planName);
  if (isVerdict(evidence)) {
    check(existsSync(planFile), where + ': commit its check inputs at ' + rel(project) + ' (' + planName + ' and every file it names)');
    check(textPinMatches(readFileSync(planFile), evidence.inputs?.planSha256, planName), where + ': the published verdict is of a different layout plan than ' + rel(planFile) + '; run the layout check and stage its verdict');
    const fromRoot = evidence.inputs?.checkedFromRoot !== false, absent = [];
    for (const [label, pin] of verdictPins(evidence)) {
      const full = path.resolve(fromRoot ? root : project, pin.file);
      if (!statSync(full, {throwIfNoEntry: false})?.isFile()) { absent.push(pin.file); continue; }
      check(textPinMatches(readFileSync(full), pin.sha256, pin.file), where + ': the committed ' + label + ' (' + rel(full) + ') is not the file its verdict checked. Run the layout check on the committed files and publish its verdict');
    }
    return {fromRoot, absent};
  }
  const receipt = evidence;
  check(existsSync(planFile), where + ': commit its check inputs at ' + rel(project) + ' (' + planName + ' and every file it names)');
  check(textPinMatches(readFileSync(planFile), receipt.planSha256, planName), where + ': the published receipt is of a different layout plan than ' + rel(planFile) + '; run the layout check and publish its receipt');
  const fromRoot = checkedFromRoot(root, project, receipt), absent = [];
  for (const [label, pin] of receiptPins(receipt)) {
    const full = path.resolve(fromRoot ? root : project, pin.file);
    if (!statSync(full, {throwIfNoEntry: false})?.isFile()) { absent.push(pin.file); continue; }
    check(textPinMatches(readFileSync(full), pin.sha256, pin.file), where + ': the committed ' + label + ' (' + rel(full) + ') is not the file its receipt checked. Run the layout check on the committed files and publish its receipt');
  }
  return {fromRoot, absent};
}
export const committedVerdict = committedReceipt;

/**
 * Check a project. Options: site, preliminary, detailed (site folders), inputs, detailedInputs (folders of committed
 * check inputs, one per design ID), base (the commit to compare with; by default where this branch left the default
 * branch of the remote, as last fetched), scan (false skips the path and secret scan), log (progress lines).
 * Returns {preliminary, detailed, designs, comparedWith, warnings, reports, errors}; errors is empty when the project
 * passes. designs says in words what was checked for each live design.
 */
export function checkProject(root, options = {}) {
  const o = {site: 'docs', preliminary: 'preliminary-design', detailed: 'detailed-design', inputs: 'cad/preliminary-design/releases',
    detailedInputs: 'cad/detailed-design/designs', scan: true, log: line => console.error(line), ...options};
  const errors = [], warnings = [], reports = [], pending = [], designs = [];
  const attempt = (what, body) => { try { return body(); } catch (error) { errors.push(error.message); return undefined; } };
  const compared = o.base === undefined ? remoteBase(root) : o.base ? {commit: o.base, name: o.base} : null, base = baseReader(root, compared?.commit);
  const rel = full => path.relative(root, full).split(path.sep).join('/');
  // A release is touched when a file in one of its own folders changed. Its index entry is not one of them.
  const changed = base ? changedSince(root, compared.commit) : null;
  const touches = (...dirs) => changed === null || changed.some(file => dirs.some(dir => file === dir || file.startsWith(dir + '/')));
  // A project file as it was at the base commit, parsed; null when it was not there.
  const before = name => { try { return parse(base.at(name), name + ' at the base commit'); } catch { return null; } };
  // What an index said at the base commit: the design that was effective there.
  const earlier = indexFile => {
    const index = base && before(rel(indexFile));
    return {effective: Object.entries(index?.designStatus ?? {}).find(([, status]) => status === 'effective')?.[0] ?? null};
  };
  // The physics identity of a design from its verdict (or receipt), record and inputs folder, read through `read` by project-relative path.
  const identityOf = ({receipt: evidence, record, inputs, read}) => {
    if (isVerdict(evidence)) {
      const planName = judgementFile, fromRoot = !!inputs && evidence.inputs?.checkedFromRoot !== false, within = name => inputs ? inputs + '/' + name : name;
      return physicsIdentity({verdict: evidence, plan: fromRoot ? within(planName) : planName, folder: fromRoot ? inputs : '', read: fromRoot ? read : name => read(within(name)), extra: ['missions.json']});
    }
    const planName = judgementFile, recorded = [evidence?.view?.file, evidence?.step?.file].find(named);
    // A plan checked from the project root writes its paths from there; one checked in its own folder writes bare names.
    const fromRoot = !!inputs && named(recorded) && recorded.startsWith(inputs + '/'), within = name => inputs ? inputs + '/' + name : name;
    return physicsIdentity({receipt: evidence, plan: fromRoot ? within(planName) : planName, folder: fromRoot ? inputs : '', read: fromRoot ? read : name => read(within(name)), extra: ['missions.json']});
  };
  const onDisk = name => { const full = path.resolve(root, name); return statSync(full, {throwIfNoEntry: false})?.isFile() ? readFileSync(full) : null; };
  const atBase = name => { try { return base.at(name); } catch { return null; } };
  // A detailed design made effective on its readiness review alone has no receipt; its STEP is its physics.
  const standIn = record => ({step: {sha256: record?.fusion?.stepSha256 ?? null}});
  const identityNow = item => identityOf({receipt: item.receipt ?? standIn(item.record), record: item.record, inputs: rel(item.inputs), read: onDisk});
  const identityBefore = (item, id) => {
    const dir = rel(path.join(item.tree, id)), record = before(dir + '/' + item.recordName);
    if (!record) return null;
    return identityOf({receipt: before(dir + '/' + verdictFile) ?? before(dir + '/receipt.json') ?? standIn(record), record, inputs: record.check?.project ?? item.fallback(id), read: atBase});
  };
  // A withdrawn design keeps its reason in the index. Its files may be gone; Git has them at the recorded commit.
  const withdrawnNote = (where, index, id) => { if (!named(index.reason?.[id])) warnings.push(where + ' is withdrawn without a reason in the index'); };
  // Where a design's check inputs are committed: the folder its record names under check.project, else the folder for its ID.
  const inputsOf = (where, record, fallback) => inside(root, record.check?.project ?? fallback, where + ': check.project');

  // Preliminary design releases.
  const prelimTree = path.join(root, o.site, o.preliminary), prelimIndexFile = path.join(prelimTree, 'releases.json');
  let preliminary = null, prelimStatus = () => null;
  if (existsSync(prelimIndexFile)) attempt('preliminary index', () => {
    const index = parse(readFileSync(prelimIndexFile), 'preliminary release index'), ids = index?.releases;
    check(object(index) && Array.isArray(ids) && ids.every(i => releaseId.test(i ?? '')) && new Set(ids).size === ids.length,
      'The preliminary release index needs a list of unique release IDs, each a version MAJOR.MINOR');
    // The architecture each major number stands for. A version whose architecture has no name cannot be titled.
    check(index.designs === undefined || object(index.designs) && Object.entries(index.designs).every(([major, d]) => /^[1-9][0-9]{0,3}$/.test(major) && object(d) && named(d.name)),
      'designs maps each major number to its architecture name, as in {"1": {"name": "NAME"}}');
    for (const major of new Set(ids.map(i => versionOf(i).major)))
      check(named(index.designs?.[major]?.name), 'Design ' + major + ' has no name: add designs.' + major + '.name to the preliminary release index, or stage a version with --design-name');
    const map = index.designStatus;
    check(map === undefined || object(map) && Object.entries(map).every(([id, v]) => ids.includes(id) && designStatuses.includes(v)),
      'designStatus maps listed release IDs to ' + designStatuses.join(', '));
    const dirs = folders(path.join(prelimTree, 'releases'));
    const records = new Map(dirs.map(id => [id, path.join(prelimTree, 'releases', id, 'release.json')]).filter(([, f]) => existsSync(f))
      .map(([id, f]) => [id, attempt(id, () => parse(readFileSync(f), 'release record: ' + id)) ?? {}]));
    const historical = new Set([...records].filter(([, r]) => r.status === 'historical-review').map(([id]) => id));
    const status = id => statusOf(index, id, historical);
    prelimStatus = id => ids.includes(id) ? status(id) : null;
    check(ids.filter(i => status(i) === 'effective').length <= 1, 'At most one preliminary design release is effective');
    const current = ids.length ? currentFor(index, historical) : undefined;
    check(index.current === current, 'The preliminary index must open the effective release, else the newest in-progress one: set current to ' + current);
    for (const id of dirs) attempt(id, () => check(ids.includes(id), 'Release directory ' + id + ' is not in the preliminary release index'));
    // A draft takes no number, so one architecture holds one in-progress version.
    const drafting = new Map();
    for (const id of ids.filter(i => status(i) === 'in-progress')) drafting.set(versionOf(id).major, [...(drafting.get(versionOf(id).major) ?? []), id]);
    for (const [major, several] of drafting) if (several.length > 1)
      warnings.push(index.designs[major].name + ' has ' + several.length + ' in-progress versions (' + several.join(', ') + '). A draft takes no number: keep one, revise it in place and mark the others superseded.');
    preliminary = {current: index.current, releases: []};
    for (const id of ids) {
      const entry = {release: id, ...(designName(index, id) ? {design: designTitle(index, id)} : {}), status: status(id)};
      preliminary.releases.push(entry);
      if (!['in-progress', 'effective'].includes(entry.status)) {
        attempt(id, () => check(entry.status === 'withdrawn' || dirs.includes(id), 'Release ' + id + ' is listed but has no directory'));
        if (entry.status === 'withdrawn') withdrawnNote('Preliminary release ' + designTitle(index, id), index, id);
        continue;
      }
      attempt(id, () => {
        const where = 'Preliminary design ' + designTitle(index, id), dir = path.join(prelimTree, 'releases', id), record = records.get(id);
        // A release the change leaves alone stands on its published files: none is read again, in whatever format it was published.
        const becoming = entry.status === 'effective' && earlier(prelimIndexFile).effective !== id;
        if (!becoming && !touches(rel(dir), rel(path.resolve(root, record?.check?.project ?? path.join(o.inputs, id))))) {
          pending.push({where, entry, id, untouched: true});
          return;
        }
        check(record?.schema === 'agent-frc/preliminary-release@1' && record.release === id, where + ' needs its release record (release.json)');
        const receipt = checkEvidence(where, filesUnder(dir), record);
        const inputs = inputsOf(where, record, path.join(o.inputs, id));
        pending.push({where, entry, id, receipt, record, inputs, required: true, tree: path.join(prelimTree, 'releases'), recordName: 'release.json',
          fallback: other => rel(path.join(root, o.inputs, other)), was: earlier(prelimIndexFile), ids,
          command: release => 'python PLUGIN/scripts/stage_preliminary_review.py --set-status ' + release + ' effective'});
        // The stage gate marked this design effective only on a report that met every criterion. It is printed for the reviewer.
        if (entry.status === 'effective') {
          const report = existsSync(inputs) ? releaseReadiness(root, inputs, dir, entry.design) : null;
          reports.push({title: where + ' (effective)', text: report ? readinessText(report) : 'No readiness report: the check inputs are not committed.\n'});
          pending.at(-1).readiness = report;
        }
      });
    }
  });

  // Detailed designs.
  const detailTree = path.join(root, o.site, o.detailed), detailIndexFile = path.join(detailTree, 'designs.json');
  let detailed = null;
  if (existsSync(detailIndexFile)) attempt('detailed index', () => {
    const index = parse(readFileSync(detailIndexFile), 'detailed design index'), ids = index?.designs;
    check(object(index) && index.schema === 'agent-frc/detailed-design-index@1' && Array.isArray(ids) && ids.every(i => releaseId.test(i ?? '')) &&
      new Set(ids).size === ids.length && object(index.designStatus) && ids.every(i => designStatuses.includes(index.designStatus[i])),
      'The detailed design index needs unique design IDs (each a version MAJOR.MINOR), each with a designStatus (' + designStatuses.join(', ') + ')');
    // The architecture each major number stands for: the same name as its preliminary design.
    check(index.architectures === undefined || object(index.architectures) && Object.entries(index.architectures).every(([major, d]) => /^[1-9][0-9]{0,3}$/.test(major) && object(d) && named(d.name)),
      'architectures maps each major number to its architecture name, as in {"1": {"name": "NAME"}}');
    for (const major of new Set(ids.map(i => versionOf(i).major)))
      check(named(index.architectures?.[major]?.name), 'Detailed design ' + major + ' has no name: add architectures.' + major + '.name to the detailed design index, or stage a version with --design-name');
    check(ids.filter(i => index.designStatus[i] === 'effective').length <= 1, 'At most one detailed design is effective');
    // A draft takes no number, so one architecture holds one in-progress version.
    const drafting = new Map();
    for (const id of ids.filter(i => index.designStatus[i] === 'in-progress')) drafting.set(versionOf(id).major, [...(drafting.get(versionOf(id).major) ?? []), id]);
    for (const [major, several] of drafting) if (several.length > 1)
      warnings.push('Detailed design ' + index.architectures[major].name + ' has ' + several.length + ' in-progress versions (' + several.join(', ') + '). A draft takes no number: keep one, revise it in place and mark the others superseded.');
    const view = primaryView(index);
    check((index.current ?? null) === view.current && (index.beside ?? null) === view.beside,
      'The primary view is the effective detailed design, else the newest in-progress one: set current to ' + view.current + ' and beside to ' + view.beside);
    detailed = {...view, designs: []};
    const held = (where, entry, id, record) => ({where, entry, id, record, inputs: inputsOf(where, record, path.join(o.detailedInputs, id)), required: false,
      tree: path.join(detailTree, 'designs'), recordName: 'design.json', fallback: other => rel(path.join(root, o.detailedInputs, other)), was: earlier(detailIndexFile), ids,
      command: design => 'node PLUGIN/scripts/detailed-design-release.mjs effective . --design ' + design + ' --readiness REVIEW_RESULT.json'});
    for (const id of ids) {
      const entry = {design: id, ...(architectureName(index, id) ? {title: detailedTitle(index, id), state: stateOf(index, id)} : {}), status: index.designStatus[id]};
      detailed.designs.push(entry);
      if (entry.status === 'withdrawn') withdrawnNote(detailedWhere(index, id), index, id);
      if (!['in-progress', 'effective'].includes(entry.status)) continue;
      attempt(id, () => {
        const where = detailedWhere(index, id), dir = path.join(detailTree, 'designs', id), files = filesUnder(dir);
        check(files.has('design.json'), where + ' needs its design record (designs/' + id + '/design.json)');
        const record = parse(files.get('design.json'), 'design record: ' + id);
        check(record?.schema === 'agent-frc/detailed-design@1' && record.design === id, where + ': the design record names a different schema or design');
        if (entry.status === 'effective') {
          // Effective is the project's decision in a reviewed pull request. The readiness review is the evidence it
          // carries, and a review that does not pass cannot carry it.
          check(files.has('readiness.json'), where + ' is effective: commit its mechanical-readiness review result as designs/' + id + '/readiness.json');
          const review = parse(files.get('readiness.json'), 'readiness review: ' + id);
          check(review?.schema === readinessSchema && named(review.stepSha256), where + ': readiness.json is not a mechanical-readiness review result');
          check(review.stepSha256 === record.fusion?.stepSha256, where + ': the readiness review is of a different STEP than the design record names');
          // Bench tests as records. The preliminary design's risk register or local handoff says which tests were handed over.
          const link = record.preliminary?.mode === 'standalone' ? 'standalone' : (record.preliminary?.release ?? index.preliminary?.[id]);
          const handed = handedOver(root, link, {site: o.site, preliminaryTree: o.preliminary, inputs: o.inputs, detailedInputs: o.detailedInputs, design: id}).tests;
          const bench = files.has(benchFile) ? parse(files.get(benchFile), 'bench-test record: ' + id) : null;
          reports.push({title: where + ' (effective)', text: readinessSummary(review) + (bench ? 'Bench tests: ' + benchText(benchSummary(bench)) + '\n' : '')});
          const unresolved = bench ? effectiveProblems(bench, handed) : handed?.length ? ['its preliminary design ' + link + ' hands over ' + handed.length +
            ' bench test' + (handed.length === 1 ? '' : 's') + ' and the design publishes no record (designs/' + id + '/' + benchFile + ')'] : [];
          check(!unresolved.length, where + ' cannot be effective until its bench tests are resolved: ' + unresolved.join('; '));
          check(review.showcaseEligibility === 'pass', where + ' cannot be effective: its mechanical-readiness review reports ' + review.showcaseEligibility +
            '. Resolve the findings and commit the passing review, or keep the design in progress.');
          if (!files.has(verdictFile) && !files.has('receipt.json')) { pending.push({...held(where, entry, id, record), receipt: null}); return; }
        }
        const receipt = checkEvidence(where, files, record);
        const parts = isVerdict(receipt) ? receipt.inputs?.parts : receipt.parts;
        check(list(parts).some(part => part?.sha256 === record.fusion?.stepSha256), where + ': the checked design source places no solid from the Fusion export the record names');
        if (entry.status === 'in-progress') {
          const flatCycle = doc => list(doc.cycle).flatMap(c => object(c) ? list(c.motions) : [c]);
          const mine = new Set(isVerdict(receipt) ? Object.keys(receipt.motions ?? {}) : receipt.cases.map(c => c.case));
          const myCycle = flatCycle(receipt);
          const myControlMotion = isVerdict(receipt) ? receipt.control?.motion : receipt.control?.case;
          const myControlDisplaced = receipt.control?.displaced;
          if (record.preliminary?.mode === 'standalone') {
            const handoffName = record.preliminary.handoff ?? 'preliminary-handoff.json';
            const handoffBytes = files.get(handoffName) ?? (() => {
              const inInputs = path.join(inputsOf(where, record, path.join(o.detailedInputs, id)), handoffName);
              return existsSync(inInputs) ? readFileSync(inInputs) : null;
            })();
            check(handoffBytes, where + ' is standalone and requires ' + handoffName);
            const handoff = parse(handoffBytes, 'preliminary handoff of ' + where);
            check(handoff?.schema === 'agent-frc/preliminary-handoff@1' && handoff?.origin?.mode === 'standalone',
              where + ': ' + handoffName + ' must be an agent-frc/preliminary-handoff@1 with origin.mode "standalone"');
            const mc = handoff.motionContract ?? {};
            const expectedMotions = Object.keys(mc.motions ?? {});
            if (expectedMotions.length) {
              check(expectedMotions.every(m => mine.has(m)),
                where + ': its layout check must run the motion cases declared in ' + handoffName);
            }
            if (mc.control?.motion && mc.control?.displaced) {
              check(mc.control.motion === myControlMotion && mc.control.displaced === myControlDisplaced,
                where + ': its layout check must run the displaced control declared in ' + handoffName);
            }
          } else {
            const link = record.preliminary?.release, linked = prelimStatus(link);
            check(named(link) && ['effective', 'superseded'].includes(linked), where + ' must name an effective preliminary release; ' + link + ' is ' + linked);
            check(versionOf(id).major === versionOf(link)?.major,
              where + ' names preliminary design ' + link + ', a different architecture. The major number is the architecture: a detailed design keeps the major number of its preliminary design');
            if (linked === 'superseded') warnings.push(where + ' names preliminary release ' + link + ', which is now superseded. Re-link it to the effective preliminary release: detailed-design-release.mjs relink PROJECT --design ' + id + ' --preliminary RELEASE.');
            const verdictBasisFile = path.join(prelimTree, 'releases', link, verdictFile);
            const basisFile = path.join(prelimTree, 'releases', link, 'receipt.json');
            if (existsSync(verdictBasisFile)) {
              const basis = parse(readFileSync(verdictBasisFile), 'verdict of preliminary release ' + link);
              check(Object.keys(basis.motions ?? {}).every(m => mine.has(m)) && JSON.stringify(flatCycle(basis)) === JSON.stringify(myCycle) &&
                basis.control?.motion === myControlMotion && basis.control?.displaced === myControlDisplaced,
                where + ': its layout check must run the motion cases, cycle and displaced control of preliminary release ' + link);
            } else if (existsSync(basisFile)) {
              const basis = parse(readFileSync(basisFile), 'receipt of preliminary release ' + link);
              check(list(basis.cases).every(c => mine.has(c.case)) && JSON.stringify(list(basis.cycle)) === JSON.stringify(myCycle) &&
                basis.control?.case === myControlMotion && basis.control?.displaced === myControlDisplaced,
                where + ': its layout check must run the motion cases, cycle and displaced control of preliminary release ' + link);
            }
          }
        }
        pending.push({...held(where, entry, id, record), receipt});
      });
    }
  });

  // Say for each live design what was checked, and hold an effective design to its physics and its gate.
  const since = compared?.name;
  for (const item of pending) attempt(item.where, () => {
    const {where, entry, id, receipt, record, was} = item, project = item.inputs, effective = entry.status === 'effective';
    const note = text => { designs.push({design: where, status: entry.status, note: text}); o.log('[publication] ' + where + ': ' + text); };
    // An untouched effective release is the one the base commit accepted: its physics is unchanged since then.
    if (item.untouched) return note(effective ? 'effective, physics unchanged since ' + since + '.' : 'draft, untouched by this change. The layout check is not run here.');
    let becoming = false, said;
    if (!effective) said = 'draft, published on its local layout check. The layout check is not run here.';
    else if (!base) said = 'effective. No default branch of the remote to compare with, so its physics was not compared.';
    else if (was.effective === id) {
      // Already effective: the reviewed physics stands. Labels and the view may change.
      const then = identityBefore(item, id), differ = then ? identityDifferences(identityNow(item), then) : [];
      const version = versionOf(id);
      check(!differ.length, where + ' is effective, and this change alters its physics: ' + differ.join(', ') + '. An effective design does not change in place. ' +
        'Open ' + version.major + '.' + (version.minor + 1) + ' as a draft and make the change there.' +
        ' A rename, a status or wording change and a rebuilt view pass, because they leave these files and results as they were.');
      said = 'effective, physics unchanged since ' + since + '.';
    } else {
      // A rename keeps the design: the effective design of the base commit is gone from the index and this one carries its physics.
      const from = was.effective && !item.ids.includes(was.effective) ? was.effective : null, then = from && identityBefore(item, from);
      if (then && !identityDifferences(identityNow(item), then).length) said = 'effective, the same physics as ' + from + ' under a new ID.';
      else { becoming = true; said = 'becoming effective. Its stage gate record matches the committed ' + (isVerdict(receipt) ? 'verdict.' : 'receipt.'); }
    }
    if (!receipt) return note(said);
    const planName = judgementFile;
    // An effective design this change leaves as it was stands on its published files: the stage gate ran when it became effective.
    const stands = effective && base && was.effective === id;
    if (!existsSync(path.join(project, planName)) && stands) return note(said + ' Its published files stand; it needs no committed inputs until a change alters it.');
    if (!existsSync(path.join(project, planName))) {
      check(!item.required, where + ': commit its check inputs at ' + rel(project) + ' (' + planName + ' and every file it names). The stage gate runs on them');
      warnings.push(where + ': its inputs are not committed at ' + rel(project) + ', so its receipt was not compared with them');
      return note(said);
    }
    // The receipt names the files it read by digest. The committed ones must be those files.
    const {absent} = committedReceipt(root, project, planName, receipt, where);
    if (absent.length) warnings.push(where + ': its receipt names files that are not committed (' + absent.join(', ') + '). The stage gate cannot run without them.');
    // The command that marks a design effective runs the gate and writes its record. A status set by hand has none.
    const gatePath = path.join(item.tree, id, 'gate.json'), gate = existsSync(gatePath) ? parse(readFileSync(gatePath), 'gate record of ' + where) : null;
    const physics = sha(JSON.stringify(isVerdict(receipt) ? verdictIdentity(receipt) : receiptIdentity(receipt)));
    if (becoming) check(gate?.schema === 'agent-frc/stage-gate@1' && gate.verdict === 'pass' && gate.physics === physics, where + ' is marked effective without a stage gate of this design. ' +
      'Mark it effective with the plugin\'s command, which runs the full layout check on the committed design and writes ' + rel(gatePath) + ': ' + item.command(id));
    if (becoming && item.readiness) check(item.readiness.met === item.readiness.of, where + ' cannot be effective: its effective-readiness report meets ' +
      item.readiness.met + ' of ' + item.readiness.of + ' criteria. Not met: ' + unmetCriteria(item.readiness));
    note(said);
  });
  // A personal machine path or a credential is public as soon as the branch is pushed.
  if (o.scan) attempt('scan', () => {
    let scan;
    try { scan = scanTree(root); } catch (error) { if (/git/i.test(error.message)) return; throw error; }
    for (const f of scan.findings) errors.push(f.file + ':' + f.line + ': ' + (f.kind === 'machine-path' ? 'a personal machine path; write paths relative to the repository' : 'a credential; remove it and rotate it') + ': ' + f.text);
  });
  // Publishing the folder publishes everything in it, linked or not.
  const advice = attempt('published content', () => unlinkedAdvice(root, o.site)) ?? [];
  return {plugin: pluginVersion, preliminary, detailed, designs, comparedWith: since ?? null, advice, warnings, reports, errors};
}

/** Where this branch left the default branch of the remote, as last fetched: {commit, name}, or null without one. */
function remoteBase(root) {
  const git = (...args) => execFileSync('git', ['-C', root, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
  let names = [];
  try { names = [git('symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD')]; } catch { /* the remote names no default branch */ }
  for (const name of [...names, 'origin/main', 'origin/master']) try { return {commit: git('merge-base', name, 'HEAD'), name}; } catch { /* try the next */ }
  return null;
}

/** Reads project files as they were at a base commit, or null when there is no usable base. */
function baseReader(root, base) {
  if (!base) return null;
  try {
    const git = (encoding, ...args) => execFileSync('git', ['-C', root, ...args], {...(encoding ? {encoding} : {}), stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1024 * 1024 * 1024});
    const commit = git('utf8', 'rev-parse', '--verify', '-q', base + '^{commit}').trim(), prefix = git('utf8', 'rev-parse', '--show-prefix').trim();
    return {at: name => git(null, 'cat-file', 'blob', commit + ':' + prefix + name)};
  } catch { return null; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const usage = 'Usage: design-publication.mjs check PROJECT [--base COMMIT] [--site docs] [--preliminary preliminary-design] [--detailed detailed-design] ' +
    '[--inputs cad/preliminary-design/releases] [--detailed-inputs cad/detailed-design/designs]';
  try {
    const [mode, project, ...rest] = process.argv.slice(2), options = {};
    check(mode === 'check' && project && statSync(project, {throwIfNoEntry: false})?.isDirectory(), usage);
    for (let i = 0; i < rest.length; i++) {
      const name = {'--site': 'site', '--preliminary': 'preliminary', '--detailed': 'detailed', '--inputs': 'inputs', '--detailed-inputs': 'detailedInputs', '--base': 'base'}[rest[i]];
      check(name && rest[i + 1] !== undefined, usage);
      options[name] = rest[++i];
    }
    const result = checkProject(path.resolve(project), options);
    for (const report of result.reports) console.log('== ' + report.title + ' ==\n' + report.text);
    for (const warning of result.warnings) console.error('Warning: ' + warning);
    if (result.advice.length) console.error('Advice: ' + result.advice.join('\n'));
    for (const error of result.errors) console.error('Error: ' + error);
    const {reports, ...summary} = result;
    console.log(JSON.stringify(summary, null, 2));
    // The last line an agent reads: what a push will do.
    console.error(result.errors.length ? 'Not ready to push: fix the ' + result.errors.length + ' error' + (result.errors.length === 1 ? '' : 's') + ' above.'
      : 'Ready to push. On push: the project\'s workflow publishes the page. Nothing is rerun.');
    if (result.errors.length) process.exitCode = 1;
  } catch (error) { console.error(error.message); process.exitCode = 2; }
}
