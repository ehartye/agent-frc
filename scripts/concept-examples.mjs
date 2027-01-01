/** Read optional historical evidence before candidate selection. No project writes. */
import {checkEvidence,kinds} from './value-evidence.mjs';
import {spawnSync} from 'node:child_process';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {resolveKernelCliPython} from './game-runtime.mjs';

const jobs = 'drive acquire retain transfer position deliver endgame sense structure'.split(' ');
const text = value => typeof value === 'string' && value.trim().length > 0;

function source(link) {
  if (!text(link) || !URL.canParse(link)) return false;
  const url = new URL(link);
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
}

function example(row, query) {
  const {id, season, name, claims, engineering, pieces, match} = row;
  if (!Number.isInteger(season) || season >= query.before || !text(id) ||
      !id.startsWith(season + '-') || !text(name) ||
      !Array.isArray(row.functions) || !row.functions.includes(query.job) ||
      (query.shape && (!Array.isArray(pieces) || !pieces.some(p => p.physical?.shape === query.shape))) ||
      !Array.isArray(claims) || !claims.length ||
      !claims.every(c => text(c.part) && text(c.text) && text(c.basis) &&
        Array.isArray(c.sources) && c.sources.length && c.sources.every(source))) {
    throw Error('Invalid or out-of-scope evidence');
  }
  if (query.evidence) {
    const facts = claims.filter(c => c.part === 'fact');
    if (!Array.isArray(row.value_evidence) || !row.value_evidence.length ||
        !row.value_evidence.every(({id,fact,evidence}) =>
          text(id) && (!query.metric || id === query.metric) && evidence === query.evidence &&
          Number.isInteger(fact) && Number.isFinite(facts[fact]?.value)))
      throw Error('Missing matching value evidence');
  }
  return {id, season, name, ...(query.evidence && {valueEvidence:row.value_evidence}), type: row.type, typeIds: row.type_ids, pieces, evidence: engineering?.evidence ?? null,
    failures: engineering?.failures ?? [], claims,
    retrieval: match?.mode ?? 'unknown', fallback: match?.fallback};
}

export function lookup(query, provider = process.env.FRC_EXAMPLE_PROVIDER, run = spawnSync) {
  checkEvidence(query);
  if (query.metric !== undefined && (!text(query.metric) || !/^[a-z0-9-]+$/.test(query.metric) || query.metric.startsWith('-')))
    throw Error('Supply a metric ID.');
  if (!jobs.includes(query.job) || ![query.task, query.piece, query.constraint].every(text) ||
      !Number.isInteger(query.before) || query.before < 1000 || query.before > 9999) {
    throw Error('Supply --before YYYY --job (' + jobs.join('|') + ') --task TEXT --piece TEXT --constraint TEXT');
  }
  const gap = reason => ({query, status: 'gap', reason, examples: []});
  if (!provider) return gap('No FRC_EXAMPLE_PROVIDER configured');
  if (!isAbsolute(provider)) return gap('Provider must be an absolute path');
  const words = [query.task, query.piece, query.constraint].join(' ');
  const pythonExe = run === spawnSync ? resolveKernelCliPython() : 'python';
  const result = run(pythonExe, ['-B', '-X', 'utf8', provider, 'find', '--hybrid', '--historical',
    '--function', query.job, '--before', String(query.before), '--text', words, ...(query.shape ? ['--shape', query.shape] : []),
    ...(query.metric ? ['--metric', query.metric] : []), ...(query.evidence ? ['--evidence', query.evidence] : []), '--limit', '5'],
    {encoding: 'utf8', timeout: 45000, windowsHide: true});
  if (result.error || result.status !== 0) return gap('Provider unavailable. Check Python, provider and local index.');
  if (!result.stdout.trim()) return gap('No examples returned');
  try {
    const examples = result.stdout.trim().split(/\r?\n/).map(line => example(JSON.parse(line), query));
    return {query, status: 'review', examples};
  } catch {
    return gap('Invalid response, missing citations or out-of-scope example');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const usage = 'Usage: node scripts/concept-examples.mjs --before YYYY --job JOB --task TEXT --piece TEXT --constraint TEXT [--shape SHAPE] [--metric ID] [--evidence ' + kinds.join('|') + ']';
  if (process.argv.slice(2).includes('--help')) {
    console.log(usage + '\nJobs: ' + jobs.join(', ') + '\nSet FRC_EXAMPLE_PROVIDER to an absolute path to a trusted Python script.');
  } else {
    try {
      const options = Object.fromEntries(['job', 'task', 'piece', 'constraint', 'shape', 'before', 'metric', 'evidence'].map(k => [k, {type: 'string'}]));
      const {values} = parseArgs({options});
      console.log(JSON.stringify(lookup({...values, before: Number(values.before)}), null, 2));
    } catch (error) {
      console.error(error.message + '\n' + usage);
      process.exitCode = 2;
    }
  }
}
