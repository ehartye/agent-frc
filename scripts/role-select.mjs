#!/usr/bin/env node
// Headless CLI writer for agent-frc/role-selection@1 (kickoff/role-selection.json).
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

import {posix, sha256} from './lib/io-utils.mjs';

export const ROLE_SELECTION_SCHEMA = 'agent-frc/role-selection@1';

const VALID_ACTOR_KINDS = new Set(['students', 'mentor', 'agent-exploratory']);
const AGENT_PLACEHOLDER = /^(agent|ai|bot|llm|assistant|auto|placeholder|tbd|n\/a|none|unknown|agent-exploratory)$/i;

function resolveRoleActor({actorKind, who, exploratory}) {
  if (!actorKind) return null;
  const kind = String(actorKind).trim();
  if (!VALID_ACTOR_KINDS.has(kind)) {
    throw Error(`Invalid --actor-kind "${kind}": expected "students", "mentor", or "agent-exploratory".`);
  }
  const cleanWho = typeof who === 'string' ? who.trim() : '';
  if (kind === 'agent-exploratory') {
    if (!exploratory) {
      throw Error('--actor-kind agent-exploratory requires --exploratory.');
    }
    return {kind, who: cleanWho || 'agent-exploratory'};
  }
  if (!cleanWho || AGENT_PLACEHOLDER.test(cleanWho)) {
    throw Error(`--actor-kind ${kind} requires a real non-empty --who naming the approving person or group.`);
  }
  return {kind, who: cleanWho};
}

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
  exploratory = false,
  actorKind = null,
  who = null,
  archetypesFile = null,
  fallbackRole = null,
  patternNarrative = null,
  requireAutoCombinations = false,
  allowManualAlliances = null,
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
  const actor = resolveRoleActor({actorKind, who, exploratory});
  const outDir = path.dirname(path.resolve(outPath));
  let manualAlliancesOverride = null;
  const cleanOverride = typeof allowManualAlliances === 'string' ? allowManualAlliances.trim() : '';
  const evidence = evidenceFiles.map(file => {
    const abs = path.resolve(file);
    const bytes = readFileSync(abs);
    if (requireAutoCombinations && !exploratory && !provisional) {
      let parsed = null;
      try {
        parsed = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
      } catch {
        parsed = null;
      }
      const isMetaReport = Boolean(
        parsed && typeof parsed === 'object' && (
          parsed.schema === 'agent-frc/meta-discovery-report@1' ||
          Array.isArray(parsed.leaderboard) ||
          Array.isArray(parsed.pressures)
        ),
      );
      if (isMetaReport && parsed.autoCombinationDiscovery?.enabled !== true) {
        if (!cleanOverride) {
          throw Error(
            `Meta discovery report "${path.basename(abs)}" does not have autoCombinationDiscovery.enabled === true. ` +
            'Re-run meta:discover with --archetypes (without --no-auto-combinations) to screen all C(A+R-1, R) combinations, ' +
            'or pass --allow-manual-alliances "<reason>" to explicitly override.',
          );
        }
        manualAlliancesOverride = {reason: cleanOverride, recordedAt: new Date().toISOString()};
      }
    }
    return {
      file: posix(path.relative(outDir, abs)),
      sha256: sha256(bytes),
    };
  });
  let upstreamArchetypeApproval = null;
  if (archetypesFile) {
    const absArch = path.resolve(archetypesFile);
    const bytes = readFileSync(absArch);
    upstreamArchetypeApproval = {
      file: posix(path.relative(outDir, absArch)),
      sha256: sha256(bytes),
    };
  }
  const effectiveStatus = exploratory || actor?.kind === 'agent-exploratory'
    ? 'exploratory'
    : (provisional ? 'provisional' : status);
  const effectiveRecordedBy = (recordedBy && recordedBy !== 'team' ? recordedBy : (actor?.who || recordedBy || 'team')).trim() || 'team';
  return {
    schema: ROLE_SELECTION_SCHEMA,
    role: role.trim(),
    title: (title && title.trim()) || role.trim(),
    status: effectiveStatus,
    recordedAt: new Date().toISOString(),
    recordedBy: effectiveRecordedBy,
    ...(actor ? {actor} : {}),
    ...(upstreamArchetypeApproval ? {upstreamArchetypeApproval} : {}),
    ...(fallbackRole && String(fallbackRole).trim() ? {fallbackRole: String(fallbackRole).trim()} : {}),
    ...(patternNarrative && String(patternNarrative).trim() ? {patternNarrative: String(patternNarrative).trim()} : {}),
    ...(manualAlliancesOverride ? {manualAlliancesOverride} : {}),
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
  const opts = {evidenceFiles: [], outPath: 'kickoff/role-selection.json', provisional: false, exploratory: false};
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
    else if (a === '--exploratory') opts.exploratory = true;
    else if (a === '--actor-kind') opts.actorKind = argv[++i];
    else if (a === '--who') opts.who = argv[++i];
    else if (a === '--archetypes') opts.archetypesFile = argv[++i];
    else if (a === '--fallback-role') opts.fallbackRole = argv[++i];
    else if (a === '--pattern-narrative') opts.patternNarrative = argv[++i];
    else if (a === '--allow-manual-alliances') opts.allowManualAlliances = argv[++i];
    else throw Error('Unknown argument: ' + a);
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const usage =
    'Usage: node scripts/role-select.mjs --role <id> --rationale "<why>" --evidence <file> [--evidence <file>...] [--title "<title>"] [--season <id>] [--recorded-by "<who>"] [--actor-kind students|mentor|agent-exploratory] [--who "<name>"] [--archetypes <file>] [--fallback-role <id>] [--pattern-narrative "<text>"] [--allow-manual-alliances "<reason>"] [--provisional] [--exploratory] [--out kickoff/role-selection.json]';
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(usage);
      process.exitCode = 0;
    } else {
      const requireAuto = Boolean(opts.archetypesFile && !opts.exploratory && !opts.provisional);
      const {outPath, document} = writeRoleSelection({...opts, requireAutoCombinations: requireAuto});
      console.log(JSON.stringify({outPath, role: document.role, status: document.status, evidenceCount: document.evidence.length}, null, 2));
    }
  } catch (error) {
    console.error('role-select: ' + error.message);
    process.exitCode = 2;
  }
}
