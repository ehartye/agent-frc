#!/usr/bin/env node
// Kickoff Blind-Seal (agent-frc/kickoff-blind-seal@1).
// Seals SHA-256 hashes of the kickoff selection, handoffs, concepts, study, ranking, and coverage
// report alongside the unified exclusive historical cutoff (compendiumCutoffBefore <= season,
// meaning strictly < compendiumCutoffBefore) and optional transcript isolation audit.
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {pinnedKernelRevision} from './game-runtime.mjs';

export const BLIND_SEAL_SCHEMA = 'agent-frc/kickoff-blind-seal@1';
export const CUTOFF_MODE = 'exclusive-before';

const SHARED_BOARD_TOOLS = new Set(['read_board', 'post_message', 'swarm', 'swarm_wait']);
const EXTERNAL_WEB_TOOLS = new Set(['search_web', 'websearch', 'webfetch', 'browser_navigate']);
const SHELL_WEB_RE = /\b(?:curl(?:\.exe)?|invoke-webrequest|iwr|wget(?:\.exe)?)\b/i;
const HTTP_URL_RE = /https?:\/\//i;
const DIST_DATA_RE = /dist[/\\]data[/\\](\d{4})\.json/gi;
const POC_REPO_RE = /agent-frc-(\d{4})-poc/gi;
const CUTOFF_CLI_RE =
  /(?:^|[\s"'`])(?:node(?:\.exe)?\s+(?:[^\s"'`]*[/\\])?(concept-examples|archetype-search|concept-coverage)(?:\.mjs)?|npm(?:\.cmd)?\s+run\s+(concept:examples|archetype:search|concept:coverage))(?=$|[\s"'`])/i;
const BEFORE_FLAG_RE = /--before(?:=|\s+)["']?(\d{4})["']?(?=$|[\s"'`])/i;
const HELP_FLAG_RE = /(?:^|\s)(?:--help|-h)(?=$|\s)/;
const INVOCATION_TYPES = new Set(['tool_use', 'function_call', 'custom_tool_call', 'tool_call', 'mcp_tool_call']);
const COMMAND_KEYS = ['CommandLine', 'command', 'cmd', 'script'];

const sha256Buffer = buf => createHash('sha256').update(buf).digest('hex');
const sha256File = abs => sha256Buffer(readFileSync(abs));
const posix = p => p.split(path.sep).join('/');

function readPluginVersion() {
  try {
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url));
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

function validateYears(season, before) {
  if (!Number.isInteger(season) || season < 1992 || season > 9999) {
    throw Error(`--season must be a valid 4-digit year (got ${season}).`);
  }
  if (!Number.isInteger(before) || before < 1992 || before > 9999) {
    throw Error(`--before must be a valid 4-digit year (got ${before}).`);
  }
  if (before > season) {
    throw Error(`Blind-seal refused: compendiumCutoffBefore (${before}) must be <= season (${season}) under exclusive --before semantics (< ${before}).`);
  }
}

function normalizeToolName(name) {
  if (typeof name !== 'string' || !name.trim()) return '';
  const raw = name.trim();
  const tail = raw.includes(':') ? raw.split(':').at(-1) : raw;
  return tail.toLowerCase();
}

function parseMaybeJson(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function extractCommandStrings(args) {
  const out = [];
  if (typeof args === 'string') {
    out.push(args);
    return out;
  }
  if (!args || typeof args !== 'object') return out;
  for (const key of COMMAND_KEYS) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) out.push(val);
    else if (Array.isArray(val) && val.every(v => typeof v === 'string')) out.push(val.join(' '));
  }
  return out;
}

function extractToolInvocations(record) {
  const invocations = [];
  const seen = new WeakSet();

  const pushInv = (name, rawArgs) => {
    const parsedArgs = parseMaybeJson(rawArgs);
    const inputText =
      typeof parsedArgs === 'string'
        ? parsedArgs
        : parsedArgs !== undefined
          ? JSON.stringify(parsedArgs)
          : '';
    invocations.push({
      name: typeof name === 'string' ? name : '',
      normName: normalizeToolName(name),
      inputText,
      commands: extractCommandStrings(parsedArgs),
    });
  };

  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }

    const type = typeof node.type === 'string' ? node.type : '';
    const fnObj = node.function && typeof node.function === 'object' ? node.function : null;
    if (type === 'command_execution' && (node.command !== undefined || node.cmd !== undefined)) {
      pushInv('shell', {command: node.command ?? node.cmd});
    } else if (INVOCATION_TYPES.has(type) && (typeof node.name === 'string' || typeof node.tool === 'string')) {
      pushInv(node.name ?? node.tool, node.input ?? node.arguments ?? node.args ?? node.parameters);
    } else if (fnObj && typeof fnObj.name === 'string') {
      pushInv(fnObj.name, fnObj.arguments ?? fnObj.args ?? fnObj.input ?? fnObj.parameters);
    }

    for (const arrKey of ['tool_calls', 'toolCalls', 'calls']) {
      if (Array.isArray(node[arrKey])) {
        for (const call of node[arrKey]) {
          if (call && typeof call === 'object') {
            if (call.function && typeof call.function === 'object' && typeof call.function.name === 'string') {
              pushInv(call.function.name, call.function.arguments ?? call.function.args ?? call.function.input);
              seen.add(call);
              seen.add(call.function);
            } else if (typeof call.name === 'string' || typeof call.tool === 'string') {
              pushInv(call.name ?? call.tool, call.args ?? call.arguments ?? call.input ?? call.parameters);
              seen.add(call);
              if (call.function && typeof call.function === 'object') seen.add(call.function);
            }
          }
          walk(call);
        }
      }
    }

    for (const key of ['message', 'payload', 'item', 'data', 'content', 'delta']) {
      if (node[key] && typeof node[key] === 'object') walk(node[key]);
    }
  };

  walk(record);
  return invocations;
}

function splitCommandSegments(cmdText) {
  return String(cmdText)
    .split(/(?:&&|\|\||[;\r\n|])+/)
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * Audit a JSONL agent transcript for blind-isolation violations.
 * Supports Antigravity transcript.jsonl, Claude Code .jsonl, and Codex .jsonl formats.
 * Never embeds raw machine file paths in returned records.
 */
export function auditTranscriptIsolation(transcriptPath, {season, before} = {}) {
  if (!transcriptPath) throw Error('auditTranscriptIsolation requires transcriptPath.');
  validateYears(season, before);
  const abs = path.resolve(transcriptPath);
  if (!existsSync(abs)) throw Error('Transcript file not found.');
  const buf = readFileSync(abs);
  const transcriptSha256 = sha256Buffer(buf);
  const lines = buf.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  const issues = [];
  let lineCount = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx].trim();
    if (!rawLine) continue;
    lineCount += 1;
    const lineNo = idx + 1;
    let record;
    try {
      record = JSON.parse(rawLine);
    } catch {
      issues.push({rule: 'invalid-jsonl', line: lineNo, tool: null, detail: 'Malformed JSONL record'});
      continue;
    }

    const invocations = extractToolInvocations(record);
    for (const inv of invocations) {
      if (SHARED_BOARD_TOOLS.has(inv.normName)) {
        issues.push({
          rule: 'shared-board-exposure',
          line: lineNo,
          tool: inv.normName,
          detail: `Shared swarm board tool invoked: ${inv.normName}`,
        });
      }
      if (EXTERNAL_WEB_TOOLS.has(inv.normName)) {
        issues.push({
          rule: 'external-web-access',
          line: lineNo,
          tool: inv.normName,
          detail: `External web/browser tool invoked: ${inv.normName}`,
        });
      }
      for (const cmd of inv.commands) {
        for (const seg of splitCommandSegments(cmd)) {
          if (SHELL_WEB_RE.test(seg) && HTTP_URL_RE.test(seg)) {
            const m = seg.match(SHELL_WEB_RE);
            issues.push({
              rule: 'external-web-access',
              line: lineNo,
              tool: inv.normName || 'shell',
              detail: `Shell HTTP fetch via ${m[0].toLowerCase()}`,
            });
          }
          const cliMatch = seg.match(CUTOFF_CLI_RE);
          if (cliMatch && !HELP_FLAG_RE.test(seg)) {
            const scriptLabel = (cliMatch[1] || cliMatch[2]).toLowerCase();
            const beforeMatch = seg.match(BEFORE_FLAG_RE);
            if (!beforeMatch) {
              issues.push({
                rule: 'post-cutoff-data-access',
                line: lineNo,
                tool: inv.normName || 'shell',
                detail: `${scriptLabel} invoked without --before cutoff`,
              });
            } else {
              const passed = Number(beforeMatch[1]);
              if (passed > before) {
                issues.push({
                  rule: 'post-cutoff-data-access',
                  line: lineNo,
                  tool: inv.normName || 'shell',
                  detail: `${scriptLabel} invoked with --before ${passed} > seal cutoff ${before}`,
                });
              }
            }
          }
        }
      }

      if (inv.inputText) {
        DIST_DATA_RE.lastIndex = 0;
        for (const m of inv.inputText.matchAll(DIST_DATA_RE)) {
          const yr = Number(m[1]);
          if (yr >= before) {
            issues.push({
              rule: 'post-cutoff-data-access',
              line: lineNo,
              tool: inv.normName || null,
              detail: `Referenced post-cutoff data dist/data/${yr}.json (cutoff < ${before})`,
            });
          }
        }
        POC_REPO_RE.lastIndex = 0;
        for (const m of inv.inputText.matchAll(POC_REPO_RE)) {
          const yr = Number(m[1]);
          if (yr >= before) {
            issues.push({
              rule: 'post-cutoff-data-access',
              line: lineNo,
              tool: inv.normName || null,
              detail: `Referenced post-cutoff project agent-frc-${yr}-poc (cutoff < ${before})`,
            });
          }
        }
      }
    }
  }

  return {
    verified: issues.length === 0,
    transcriptSha256,
    lineCount,
    issues,
  };
}

function collectSealTargets(kickoffAbs) {
  const files = {};
  const addFile = (relPath, required = false) => {
    const abs = path.join(kickoffAbs, relPath);
    if (!existsSync(abs)) {
      if (required) throw Error(`Required kickoff file missing for blind-seal: ${relPath}`);
      return;
    }
    files[posix(relPath)] = sha256File(abs);
  };

  addFile('concept-selection.json', true);
  addFile('study.json', false);
  addFile('ranking.json', false);
  addFile('morphological-coverage.json', false);

  const conceptsDir = path.join(kickoffAbs, 'concepts');
  if (existsSync(conceptsDir)) {
    for (const name of readdirSync(conceptsDir).filter(f => f.endsWith('.json')).sort()) {
      addFile(path.join('concepts', name), false);
    }
  }
  const handoffsDir = path.join(kickoffAbs, 'handoffs');
  if (existsSync(handoffsDir)) {
    for (const name of readdirSync(handoffsDir).filter(f => f.endsWith('.concept-handoff.json')).sort()) {
      addFile(path.join('handoffs', name), false);
    }
  }
  return files;
}

export function sealKickoff({
  dir,
  season,
  before,
  out = null,
  transcript = null,
  requireIsolation = false,
  kernelRevision = pinnedKernelRevision,
  pluginVersion = readPluginVersion(),
} = {}) {
  if (!dir) throw Error('sealKickoff requires dir.');
  validateYears(season, before);
  const kickoffAbs = path.resolve(dir);
  if (!existsSync(kickoffAbs)) throw Error(`Kickoff directory not found: ${kickoffAbs}`);

  const isolation = transcript
    ? auditTranscriptIsolation(transcript, {season, before})
    : {verified: false, reason: 'no-transcript-supplied'};

  if (requireIsolation && isolation.verified !== true) {
    const detail = isolation.reason
      ? isolation.reason
      : isolation.issues.map(i => `${i.rule} (line ${i.line}): ${i.detail}`).join('; ');
    const err = Error(`Blind-seal isolation required but failed: ${detail}`);
    err.isolation = isolation;
    err.exitCode = 1;
    throw err;
  }

  const files = collectSealTargets(kickoffAbs);
  const seal = {
    schema: BLIND_SEAL_SCHEMA,
    season,
    compendiumCutoffBefore: before,
    cutoffMode: CUTOFF_MODE,
    kernelRevision,
    pluginVersion,
    sealedAtUtc: new Date().toISOString(),
    isolation,
    files,
  };
  const outPath = out ? path.resolve(out) : path.join(kickoffAbs, 'blind-seal.json');
  mkdirSync(path.dirname(outPath), {recursive: true});
  writeFileSync(outPath, JSON.stringify(seal, null, 2) + '\n', 'utf8');
  return {outPath, seal};
}

export function verifyKickoffSeal({dir, file = null, transcript = null, requireIsolation = false} = {}) {
  if (!dir) throw Error('verifyKickoffSeal requires dir.');
  const kickoffAbs = path.resolve(dir);
  const sealPath = file ? path.resolve(file) : path.join(kickoffAbs, 'blind-seal.json');
  if (!existsSync(sealPath)) {
    return {ok: false, issues: [`Blind-seal file missing: ${sealPath}`], sealPath};
  }
  let seal;
  try {
    seal = JSON.parse(readFileSync(sealPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    return {ok: false, issues: [`Blind-seal file is invalid JSON: ${err.message}`], sealPath};
  }
  const issues = [];
  if (seal?.schema !== BLIND_SEAL_SCHEMA) {
    issues.push(`Invalid blind-seal schema "${seal?.schema ?? '(missing)'}": expected ${BLIND_SEAL_SCHEMA}.`);
  }
  const yearsValid = Number.isInteger(seal?.season) && Number.isInteger(seal?.compendiumCutoffBefore);
  if (!yearsValid) {
    issues.push('Blind-seal must record integer season and compendiumCutoffBefore.');
  } else if (seal.compendiumCutoffBefore > seal.season) {
    issues.push(
      `compendiumCutoffBefore (${seal.compendiumCutoffBefore}) must be <= season (${seal.season}) under exclusive --before semantics.`,
    );
  }
  if (!seal?.files || typeof seal.files !== 'object' || Array.isArray(seal.files) || !Object.keys(seal.files).length) {
    issues.push('Blind-seal contains no hashed file records.');
  } else {
    for (const [rel, expectedSha] of Object.entries(seal.files)) {
      const abs = path.join(kickoffAbs, rel);
      if (!existsSync(abs)) {
        issues.push(`Missing sealed file: ${rel}`);
        continue;
      }
      const actualSha = sha256File(abs);
      if (actualSha !== expectedSha) {
        issues.push(`Hash mismatch for ${rel}: expected ${String(expectedSha).slice(0, 12)}, got ${actualSha.slice(0, 12)}.`);
      }
    }
  }

  let isolation = seal?.isolation ?? {verified: false, reason: 'no-transcript-supplied'};
  if (transcript && yearsValid && seal.compendiumCutoffBefore <= seal.season) {
    const audit = auditTranscriptIsolation(transcript, {
      season: seal.season,
      before: seal.compendiumCutoffBefore,
    });
    if (seal?.isolation?.transcriptSha256 && seal.isolation.transcriptSha256 !== audit.transcriptSha256) {
      issues.push(
        `Transcript SHA-256 mismatch: sealed ${String(seal.isolation.transcriptSha256).slice(0, 12)}, got ${audit.transcriptSha256.slice(0, 12)}.`,
      );
    }
    if (!audit.verified) {
      for (const it of audit.issues) {
        issues.push(`Isolation violation [${it.rule}] line ${it.line}: ${it.detail}`);
      }
    }
    isolation = audit;
  }

  if (requireIsolation && isolation?.verified !== true) {
    const reason = isolation?.reason
      ? `(${isolation.reason})`
      : Array.isArray(isolation?.issues) && isolation.issues.length
        ? `(${isolation.issues.length} violation(s))`
        : '(isolation not verified)';
    issues.push(`Transcript isolation required but not verified ${reason}.`);
  }

  return {
    ok: issues.length === 0,
    issues,
    sealPath,
    season: seal?.season ?? null,
    compendiumCutoffBefore: seal?.compendiumCutoffBefore ?? null,
    cutoffMode: seal?.cutoffMode ?? null,
    isolation,
    fileCount: seal?.files && typeof seal.files === 'object' ? Object.keys(seal.files).length : 0,
  };
}

const USAGE =
  `Usage:\n` +
  `  node "${fileURLToPath(import.meta.url)}" seal --dir KICKOFF_DIR --season YYYY --before YYYY [--out kickoff/blind-seal.json] [--transcript PATH.jsonl] [--require-isolation]\n` +
  `  node "${fileURLToPath(import.meta.url)}" verify --dir KICKOFF_DIR [--file kickoff/blind-seal.json] [--transcript PATH.jsonl] [--require-isolation]`;

export function main(args = process.argv.slice(2), {cwd = process.cwd(), log = console.log, error = console.error} = {}) {
  if (!args.length || args.includes('--help') || args.includes('-h')) {
    log(USAGE);
    return args.length ? 0 : 2;
  }
  const cmd = args[0];
  let dir = null;
  let season = null;
  let before = null;
  let out = null;
  let file = null;
  let transcript = null;
  let requireIsolation = false;
  try {
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      const next = () => {
        const v = args[++i];
        if (v === undefined || v.startsWith('--')) throw Error(USAGE);
        return v;
      };
      if (arg === '--dir' && dir === null) dir = next();
      else if (arg === '--season' && season === null) season = Number(next());
      else if (arg === '--before' && before === null) before = Number(next());
      else if (arg === '--out' && out === null) out = next();
      else if (arg === '--file' && file === null) file = next();
      else if (arg === '--transcript' && transcript === null) transcript = next();
      else if (arg === '--require-isolation') requireIsolation = true;
      else throw Error(USAGE);
    }
    if (!dir) throw Error(USAGE);
    const kickoffAbs = path.resolve(cwd, dir);
    const transcriptAbs = transcript ? path.resolve(cwd, transcript) : null;
    if (cmd === 'seal') {
      if (season === null || before === null) throw Error(USAGE);
      const {outPath, seal} = sealKickoff({
        dir: kickoffAbs,
        season,
        before,
        out: out ? path.resolve(cwd, out) : null,
        transcript: transcriptAbs,
        requireIsolation,
      });
      const isoLabel = seal.isolation.verified ? 'isolation=verified' : `isolation=${seal.isolation.reason ?? 'failed'}`;
      log(`Blind-seal written (${Object.keys(seal.files).length} files, season ${seal.season}, before < ${seal.compendiumCutoffBefore}, ${isoLabel}): ${outPath}`);
      return 0;
    }
    if (cmd === 'verify') {
      const res = verifyKickoffSeal({
        dir: kickoffAbs,
        file: file ? path.resolve(cwd, file) : null,
        transcript: transcriptAbs,
        requireIsolation,
      });
      if (!res.ok) {
        error(`Blind-seal verification FAILED:\n- ${res.issues.join('\n- ')}`);
        return 1;
      }
      const isoLabel = res.isolation?.verified ? 'isolation=verified' : `isolation=${res.isolation?.reason ?? 'unverified'}`;
      log(`Blind-seal verified OK (${res.fileCount} files, season ${res.season}, before < ${res.compendiumCutoffBefore}, ${isoLabel}): ${res.sealPath}`);
      return 0;
    }
    throw Error(USAGE);
  } catch (err) {
    error('kickoff-blind-seal: ' + err.message);
    return err.exitCode ?? 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
