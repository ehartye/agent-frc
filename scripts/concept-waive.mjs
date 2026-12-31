// Record a deliberate, audited student waiver for an outgrown conceptual premise in judgement.json.
//
// node scripts/concept-waive.mjs JUDGEMENT.json --premise ID --basis "WHY" [--decided-by NAME]
//
// Leaves immutable conceptual premises/*.json untouched; writes only judgement.json's premiseWaivers[].
import path from 'node:path';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';

import {readJson} from './lib/io-utils.mjs';

const USAGE = 'Usage: node "' + fileURLToPath(import.meta.url) + '" JUDGEMENT.json --premise ID --basis "WHY" [--decided-by NAME]';

function writeAtomic(file, text) {
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
}

export function waivePremise({ projectRoot, judgementFile, premiseId, basis, decidedBy }) {
  if (!premiseId || !premiseId.trim()) throw Error('Supply --premise ID.');
  if (!basis || !basis.trim()) throw Error('Supply a non-empty student --basis explaining why this premise is waived.');
  const root = path.resolve(projectRoot);
  const jPath = path.resolve(root, judgementFile);
  const judgement = readJson(jPath);
  if (judgement?.schema !== 'agent-frc/layout-judgement@2') {
    throw Error('Supply an agent-frc/layout-judgement@2 file.');
  }
  const knownIds = new Set();
  for (const ref of judgement.premises ?? []) {
    const pFile = path.resolve(root, ref.file);
    if (existsSync(pFile)) {
      const p = readJson(pFile);
      if (p?.id) knownIds.add(p.id);
    }
  }
  if (judgement.conceptHandoff?.file) {
    const chFile = path.resolve(root, judgement.conceptHandoff.file);
    if (existsSync(chFile)) {
      const ch = readJson(chFile);
      for (const p of ch?.premises ?? []) {
        if (p?.id) knownIds.add(p.id);
      }
    }
  }
  if (!knownIds.has(premiseId)) {
    throw Error(`Unknown premise "${premiseId}". Referenced premises: ${[...knownIds].join(', ') || 'none'}.`);
  }
  const entry = {
    premise: premiseId.trim(),
    basis: basis.trim(),
    ...(decidedBy && decidedBy.trim() ? { decidedBy: decidedBy.trim() } : {}),
    at: new Date().toISOString().slice(0, 10),
  };
  const existing = Array.isArray(judgement.premiseWaivers) ? judgement.premiseWaivers : [];
  const next = [...existing.filter(w => w?.premise !== entry.premise), entry];
  judgement.premiseWaivers = next;
  writeAtomic(jPath, JSON.stringify(judgement, null, 2) + '\n');
  return { judgementPath: jPath, waiver: entry, totalWaivers: next.length };
}

export function main(args, { cwd = process.cwd(), log = console.log, error = console.error } = {}) {
  let judgementFile, premiseId, basis, decidedBy;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i], next = () => { const v = args[++i]; if (v === undefined || v.startsWith('--')) throw Error(USAGE); return v; };
    try {
      if (arg === '--premise') premiseId = next();
      else if (arg === '--basis') basis = next();
      else if (arg === '--decided-by') decidedBy = next();
      else if (!arg.startsWith('--') && judgementFile === undefined) judgementFile = arg;
      else throw Error(USAGE);
    } catch (e) { error(e.message); return 2; }
  }
  if (!judgementFile || !premiseId || !basis) { error(USAGE); return 2; }
  try {
    const res = waivePremise({ projectRoot: cwd, judgementFile, premiseId, basis, decidedBy });
    log(`Recorded waiver for ${res.waiver.premise} in ${judgementFile} (${res.totalWaivers} total waiver${res.totalWaivers === 1 ? '' : 's'}).`);
    log('Upstream premises/*.json files remain immutable.');
    return 0;
  } catch (e) {
    error(e.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
