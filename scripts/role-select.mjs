#!/usr/bin/env node
// Headless CLI writer for agent-frc/role-selection@1 (kickoff/role-selection.json).
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export const ROLE_SELECTION_SCHEMA = 'agent-frc/role-selection@1';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const posix = file => file.split(path.sep).join('/');

export function buildRoleSelection({
  role,
  title,
  rationale,
  evidenceFiles = [],
  outPath,
  season = null,
  recordedBy = 'team',
  status = 'selected',
  provisional = false,
} = {}) {
  if (!role || typeof role !== 'string' || !role.trim()) {
    throw Error('Supply --role <id> naming the chosen match role.');
  }
  if (!rationale || typeof rationale !== 'string' || !rationale.trim()) {
    throw Error('Supply --rationale <text> recording why the team chose this role.');
  }
  if (!Array.isArray(evidenceFiles) || !evidenceFiles.length) {
    throw Error('Supply at least one --evidence <file> (meta:discover results, proposal:check report, or rehearsal receipt).');
  }
  const outDir = path.dirname(path.resolve(outPath));
  const evidence = evidenceFiles.map(file => {
    const abs = path.resolve(file);
    const bytes = readFileSync(abs);
    return {
      file: posix(path.relative(outDir, abs)),
      sha256: sha256(bytes),
    };
  });
  return {
    schema: ROLE_SELECTION_SCHEMA,
    role: role.trim(),
    title: (title && title.trim()) || role.trim(),
    status: provisional ? 'provisional' : status,
    recordedAt: new Date().toISOString(),
    recordedBy: recordedBy.trim() || 'team',
    ...(season ? {season: String(season)} : {}),
    rationale: rationale.trim(),
    evidence,
  };
}

export function writeRoleSelection(opts) {
  const outAbs = path.resolve(opts.outPath);
  const doc = buildRoleSelection({...opts, outPath: outAbs});
  mkdirSync(path.dirname(outAbs), {recursive: true});
  writeFileSync(outAbs, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  return {outPath: outAbs, document: doc};
}

function parseArgs(argv) {
  const opts = {evidenceFiles: [], outPath: 'kickoff/role-selection.json', provisional: false};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return {help: true};
    if (a === '--role') opts.role = argv[++i];
    else if (a === '--title') opts.title = argv[++i];
    else if (a === '--rationale') opts.rationale = argv[++i];
    else if (a === '--evidence') opts.evidenceFiles.push(argv[++i]);
    else if (a === '--out') opts.outPath = argv[++i];
    else if (a === '--season') opts.season = argv[++i];
    else if (a === '--recorded-by') opts.recordedBy = argv[++i];
    else if (a === '--provisional') opts.provisional = true;
    else throw Error('Unknown argument: ' + a);
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const usage =
    'Usage: node scripts/role-select.mjs --role <id> --rationale "<why>" --evidence <file> [--evidence <file>...] [--title "<title>"] [--season <id>] [--recorded-by "<who>"] [--provisional] [--out kickoff/role-selection.json]';
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(usage);
      process.exitCode = 0;
    } else {
      const {outPath, document} = writeRoleSelection(opts);
      console.log(JSON.stringify({outPath, role: document.role, status: document.status, evidenceCount: document.evidence.length}, null, 2));
    }
  } catch (error) {
    console.error('role-select: ' + error.message);
    process.exitCode = 2;
  }
}
