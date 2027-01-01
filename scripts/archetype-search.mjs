/** Optional, read-only CP2 whole-robot archetype search and co-packaging check. */
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual, parseArgs} from 'node:util';
import {readJson as readJsonFile} from './lib/io-utils.mjs';
import {resolveKernelCliPython} from './game-runtime.mjs';

const SCHEMA = 'archetype-search/v1';
const REQUEST_KEYS = ['schema', 'before', 'grades', 'limit', 'piece', 'tolerances', 'conditions', 'knees', 'proposals'];
const PIECE_TEXT_KEYS = ['shape', 'compliance', 'material'];
const PIECE_NUM_KEYS = [
  'diameter_mm',
  'outer_diameter_mm',
  'inner_diameter_mm',
  'length_mm',
  'width_mm',
  'height_mm',
  'thickness_mm',
  'mass_kg',
];
const PIECE_KEYS = [...PIECE_TEXT_KEYS, ...PIECE_NUM_KEYS];
const KNEE_KEYS = [
  'drive_m_s',
  'throughput_per_s',
  'intake_s_per_piece',
  'unload_s_per_piece',
  'hopper_capacity',
  'climb_s',
  'lift_m',
  'max_height_m',
  'mass_kg',
];
const PROPOSAL_KEYS = ['id', 'mechanisms', 'patterns', 'targets'];
const CO_PACKAGING_STATUSES = [
  'supported_single_robot',
  'split_across_robots',
  'exceeds_historical_band',
  'insufficient_historical_metrics',
];
const KNEE_COMPARISON_STATUSES = [
  'within_band',
  'more_demanding_than_band',
  'less_demanding_than_band',
  'unknown_in_family',
];
const GRADE_RE = /^[A-E]$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const LB_TO_KG = 0.45359237;
const IN_TO_MM = 25.4;
const FT_TO_M = 0.3048;

const CAUTIONS = [
  'Keep raw provider output and citations private; never copy team names, robot IDs, or private URLs into kickoff/archetype-approval.json.',
  'Treat spec_only and cad_component_only bounds as distinct from reported or measured loaded operation.',
  'Historical similarity and co-packaging verdicts are leads only; verify current game rules, clearance limits, and tolerances independently.',
  'Compare contrasting archetype families and test limiting interactions directly in simulation or bench prototypes.',
];
const ACTION =
  'Use contrasting families and proposal co-packaging warnings to ground CP2 archetype cards before committing them to kickoff/archetype-approval.json.';

const SHAPE_ALIASES = {
  ball: 'sphere',
  sphere: 'sphere',
  ring: 'torus',
  torus: 'torus',
  donut: 'torus',
  tube: 'tube',
  pipe: 'tube',
  box: 'box',
  rectangular_prism: 'box',
  'rectangular-prism': 'box',
  cube: 'cube',
  cylinder: 'cylinder',
  disc: 'cylinder',
  disk: 'cylinder',
  cone: 'cone',
};

const HEADLINE_KEY_MAP = {
  drive_m_s: 'drive_m_s',
  topSpeedMps: 'drive_m_s',
  driveSpeedMps: 'drive_m_s',
  driveMps: 'drive_m_s',
  speedMps: 'drive_m_s',
  throughput_per_s: 'throughput_per_s',
  throughputPerS: 'throughput_per_s',
  shotRatePerS: 'throughput_per_s',
  shotsPerS: 'throughput_per_s',
  piecesPerS: 'throughput_per_s',
  intake_s_per_piece: 'intake_s_per_piece',
  intakeSPerPiece: 'intake_s_per_piece',
  intakeSeconds: 'intake_s_per_piece',
  intakeS: 'intake_s_per_piece',
  unload_s_per_piece: 'unload_s_per_piece',
  unloadSPerPiece: 'unload_s_per_piece',
  unloadSeconds: 'unload_s_per_piece',
  unloadS: 'unload_s_per_piece',
  shotGapS: 'unload_s_per_piece',
  hopper_capacity: 'hopper_capacity',
  hopperCapacity: 'hopper_capacity',
  capacity: 'hopper_capacity',
  maxPieces: 'hopper_capacity',
  storageCapacity: 'hopper_capacity',
  climb_s: 'climb_s',
  climbS: 'climb_s',
  climbTimeS: 'climb_s',
  climbSeconds: 'climb_s',
  lift_m: 'lift_m',
  liftM: 'lift_m',
  liftTravelM: 'lift_m',
  elevatorTravelM: 'lift_m',
  max_height_m: 'max_height_m',
  maxHeightM: 'max_height_m',
  stowedHeightM: 'max_height_m',
  mass_kg: 'mass_kg',
  massKg: 'mass_kg',
  weightKg: 'mass_kg',
  robotMassKg: 'mass_kg',
};

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPopulated = v => isObject(v) && Object.keys(v).length > 0;
const isText = v => typeof v === 'string' && v.trim().length > 0;
const isStrings = v => Array.isArray(v) && v.every(isText);
const isSlug = v => typeof v === 'string' && SLUG_RE.test(v);
const isPositive = v => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isNonNegInt = v => Number.isInteger(v) && v >= 0;

function allFinite(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (value === null || typeof value !== 'object') return true;
  if (Array.isArray(value)) return value.every(allFinite);
  return Object.values(value).every(allFinite);
}

function isValidCitation(link) {
  if (!isText(link) || !URL.canParse(link)) return false;
  const url = new URL(link);
  return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
}

function hasValidSources(sources) {
  return Array.isArray(sources) && sources.length > 0 && sources.every(isValidCitation);
}

function validSourcesTree(value) {
  if (value === null || typeof value !== 'object') return true;
  if (Array.isArray(value)) return value.every(validSourcesTree);
  return Object.entries(value).every(([key, val]) =>
    key === 'sources' ? hasValidSources(val) : validSourcesTree(val));
}

function validRobotRef(id, season, before) {
  return Number.isInteger(season) && season >= 1000 && season < before &&
    isText(id) && id.startsWith(`${season}-`);
}

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function toSlug(raw) {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function readJson(file) {
  return readJsonFile(file, {maxBytes: MAX_FILE_BYTES});
}

function checkUnknownKeys(obj, allowed, label) {
  const unknown = Object.keys(obj).filter(k => !allowed.includes(k));
  if (unknown.length) throw Error(`Unexpected ${label} key(s): ${unknown.join(', ')}.`);
}

function normalizeProposals(rawProposals) {
  if (!Array.isArray(rawProposals) || rawProposals.length > 10) {
    throw Error('proposals must be an array of at most 10 entries.');
  }
  const seenIds = new Set();
  return rawProposals.map(item => {
    if (!isObject(item)) throw Error('Each proposal must be an object.');
    checkUnknownKeys(item, PROPOSAL_KEYS, 'proposal');
    if (!isText(item.id)) throw Error('Each proposal requires a nonblank id.');
    const id = item.id.trim();
    if (seenIds.has(id)) throw Error(`Duplicate proposal id: ${id}.`);
    seenIds.add(id);

    const out = {id};
    let hasContent = false;
    for (const key of ['mechanisms', 'patterns']) {
      if (item[key] !== undefined) {
        if (!Array.isArray(item[key]) || !item[key].every(isSlug)) {
          throw Error(`proposal.${key} for "${id}" must contain lowercase hyphenated slugs.`);
        }
        out[key] = [...item[key]];
        if (out[key].length) hasContent = true;
      }
    }
    if (item.targets !== undefined) {
      if (!isObject(item.targets)) throw Error(`proposal.targets for "${id}" must be an object.`);
      const targets = {};
      for (const [k, v] of Object.entries(item.targets)) {
        if (!KNEE_KEYS.includes(k) || !isPositive(v)) {
          throw Error(`proposal.targets.${k} for "${id}" must be a known knee key with a finite positive value.`);
        }
        targets[k] = v;
      }
      out.targets = targets;
      if (Object.keys(targets).length) hasContent = true;
    }
    if (!hasContent) {
      throw Error(`proposal "${id}" must include at least one nonempty mechanisms, patterns, or targets entry.`);
    }
    return out;
  });
}

export function normalizeRequest(rawRequest) {
  if (!isObject(rawRequest)) throw Error('Request must be a JSON object.');
  checkUnknownKeys(rawRequest, REQUEST_KEYS, 'request');
  if (rawRequest.schema !== SCHEMA) {
    throw Error(`Request schema must be "${SCHEMA}".`);
  }
  const {before} = rawRequest;
  if (!Number.isInteger(before) || before < 1000 || before > 9999) {
    throw Error('before must be an integer year between 1000 and 9999.');
  }
  const grades = rawRequest.grades === undefined ? ['A', 'B', 'C'] : rawRequest.grades;
  if (!isStrings(grades) || !grades.length || !grades.every(g => GRADE_RE.test(g))) {
    throw Error('grades must be a nonempty array of values in A–E.');
  }
  const limit = rawRequest.limit === undefined ? 5 : rawRequest.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 12) {
    throw Error('limit must be an integer between 1 and 12.');
  }
  const {piece} = rawRequest;
  if (!isPopulated(piece)) {
    throw Error('piece must be a nonempty object.');
  }
  checkUnknownKeys(piece, PIECE_KEYS, 'piece');
  const normPiece = {};
  for (const [k, v] of Object.entries(piece)) {
    if (PIECE_TEXT_KEYS.includes(k)) {
      if (!isText(v)) throw Error(`piece.${k} must be a nonblank string.`);
      normPiece[k] = v;
    } else {
      if (!isPositive(v)) throw Error(`piece.${k} must be a finite number greater than 0.`);
      normPiece[k] = v;
    }
  }

  const normalized = {
    schema: SCHEMA,
    before,
    grades: [...grades],
    limit,
    piece: normPiece,
  };

  if (rawRequest.tolerances !== undefined) {
    if (!isObject(rawRequest.tolerances)) throw Error('tolerances must be an object.');
    const tolerances = {};
    for (const [k, v] of Object.entries(rawRequest.tolerances)) {
      if (!PIECE_NUM_KEYS.includes(k) || !Object.hasOwn(normPiece, k) || !isPositive(v)) {
        throw Error(`tolerances.${k} must match a numeric piece key with a finite positive value.`);
      }
      tolerances[k] = v;
    }
    normalized.tolerances = tolerances;
  }

  if (rawRequest.conditions !== undefined) {
    if (!Array.isArray(rawRequest.conditions) || rawRequest.conditions.length > 16 ||
        !rawRequest.conditions.every(isSlug)) {
      throw Error('conditions must be an array of at most 16 lowercase hyphenated slugs.');
    }
    normalized.conditions = [...rawRequest.conditions];
  }

  if (rawRequest.knees !== undefined) {
    if (!isObject(rawRequest.knees)) throw Error('knees must be an object.');
    const knees = {};
    for (const [k, v] of Object.entries(rawRequest.knees)) {
      if (!KNEE_KEYS.includes(k) || !isPositive(v)) {
        throw Error(`knees.${k} must be a known knee key with a finite positive value.`);
      }
      knees[k] = v;
    }
    normalized.knees = knees;
  }

  if (rawRequest.proposals !== undefined) {
    normalized.proposals = normalizeProposals(rawRequest.proposals);
  }

  return normalized;
}

function validBand(band) {
  return isObject(band) &&
    Number.isFinite(band.min) &&
    Number.isFinite(band.max) &&
    band.min <= band.max &&
    Number.isInteger(band.count) &&
    band.count >= 1 &&
    isText(band.unit) &&
    (band.spec_only === undefined || typeof band.spec_only === 'boolean') &&
    (band.cad_component_only === undefined || typeof band.cad_component_only === 'boolean') &&
    hasValidSources(band.sources);
}

function validExemplar(ex, before) {
  if (!isObject(ex) || !validRobotRef(ex.id, ex.season, before) || !hasValidSources(ex.sources)) {
    return false;
  }
  if (ex.tradeoffs !== undefined) {
    if (!isObject(ex.tradeoffs)) return false;
    for (const entries of Object.values(ex.tradeoffs)) {
      if (!Array.isArray(entries)) return false;
      for (const item of entries) {
        if (!isObject(item) || !isText(item.text) || !isText(item.basis) || !hasValidSources(item.sources)) {
          return false;
        }
      }
    }
  }
  return true;
}

function validFamily(family, before) {
  if (!isObject(family)) return false;
  if (!isText(family.family_id) || !isText(family.label)) return false;
  const sig = family.signature;
  if (!isObject(sig) || !['acquire', 'storage', 'deliver', 'endgame'].every(slot => isText(sig[slot]))) {
    return false;
  }
  if (typeof family.shape_matched !== 'boolean') return false;
  if (!Number.isInteger(family.robot_count) || family.robot_count < 1) return false;
  if (!Array.isArray(family.seasons) ||
      !family.seasons.every(s => Number.isInteger(s) && s >= 1000 && s < before)) {
    return false;
  }
  if (typeof family.score !== 'number' || !Number.isFinite(family.score) ||
      family.score < 0 || family.score > 1) {
    return false;
  }
  if (!isObject(family.metric_bands) || !Object.values(family.metric_bands).every(validBand)) {
    return false;
  }
  if (!isObject(family.knee_comparisons) ||
      !Object.entries(family.knee_comparisons).every(([k, cmp]) =>
        KNEE_KEYS.includes(k) && isObject(cmp) &&
        Number.isFinite(cmp.target) && KNEE_COMPARISON_STATUSES.includes(cmp.status))) {
    return false;
  }
  if (!Array.isArray(family.exemplars) || !family.exemplars.every(ex => validExemplar(ex, before))) {
    return false;
  }
  return true;
}

function validProposalCheck(pc, before, requestedIds) {
  if (!isObject(pc) || !isText(pc.id)) return false;
  if (requestedIds && !requestedIds.has(pc.id)) return false;
  if (!CO_PACKAGING_STATUSES.includes(pc.co_packaging_status)) return false;
  if (!isNonNegInt(pc.single_robot_mechanism_matches)) return false;
  if (!isStrings(pc.warnings) || !isStrings(pc.missing_metrics) || !isStrings(pc.recommended_tests)) {
    return false;
  }
  if (!Array.isArray(pc.supporting_robots) ||
      !pc.supporting_robots.every(r =>
        isObject(r) && validRobotRef(r.id, r.season, before) && hasValidSources(r.sources))) {
    return false;
  }
  return true;
}

export function validateResponse(result, normalizedRequest) {
  if (!isObject(result) || result.schema !== SCHEMA || !allFinite(result)) return false;
  if (!isDeepStrictEqual(result.request, normalizedRequest)) return false;
  if (!validSourcesTree(result)) return false;

  const {corpus, families, proposal_checks: checks, gaps, tests} = result;
  if (!isObject(corpus) ||
      !isNonNegInt(corpus.robots_considered) ||
      !isNonNegInt(corpus.matching_robots) ||
      corpus.matching_robots > corpus.robots_considered ||
      !isNonNegInt(corpus.exact_shape_matches) ||
      corpus.exact_shape_matches > corpus.robots_considered ||
      typeof corpus.shape_fallback_used !== 'boolean' ||
      !Array.isArray(corpus.seasons_matched) ||
      !corpus.seasons_matched.every(s => Number.isInteger(s) && s >= 1000 && s < normalizedRequest.before)) {
    return false;
  }
  if (!Array.isArray(families) || families.length > normalizedRequest.limit ||
      !families.every(f => validFamily(f, normalizedRequest.before))) {
    return false;
  }
  if (corpus.matching_robots === 0 && families.length > 0) return false;

  const requestedIds = normalizedRequest.proposals
    ? new Set(normalizedRequest.proposals.map(p => p.id))
    : null;
  if (!Array.isArray(checks) || !checks.every(pc => validProposalCheck(pc, normalizedRequest.before, requestedIds))) {
    return false;
  }
  if (requestedIds ? checks.length !== requestedIds.size : checks.length > 0) return false;
  if (!isStrings(gaps) || !isStrings(tests) || !tests.length) return false;
  return true;
}

function summarizeResponse(result) {
  const proposalVerdicts = {};
  const splitAcrossRobotsIds = [];
  for (const pc of result.proposal_checks) {
    proposalVerdicts[pc.id] = pc.co_packaging_status;
    if (pc.co_packaging_status === 'split_across_robots') {
      splitAcrossRobotsIds.push(pc.id);
    }
  }
  return {
    familiesReturned: result.families.length,
    matchingRobots: result.corpus.matching_robots,
    exactShapeMatches: result.corpus.exact_shape_matches,
    shapeFallbackUsed: result.corpus.shape_fallback_used,
    proposalVerdicts,
    splitAcrossRobotsIds,
  };
}

export function searchArchetypes(rawRequest, provider = process.env.FRC_EXAMPLE_PROVIDER, run = spawnSync) {
  const request = normalizeRequest(rawRequest);
  const base = {request, cautions: [...CAUTIONS], action: ACTION};
  const gap = reason => ({status: 'gap', reason, ...base, result: null});
  if (!provider || !isAbsolute(provider)) {
    return gap('Set FRC_EXAMPLE_PROVIDER to a trusted absolute script path or continue from first principles.');
  }
  const pythonExe = run === spawnSync ? resolveKernelCliPython() : 'python';
  const child = run(pythonExe, ['-B', '-X', 'utf8', provider, 'archetypes', '--json'], {
    input: JSON.stringify(request),
    encoding: 'utf8',
    timeout: 45000,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (child.error || child.status !== 0) {
    return gap('Provider unavailable or request rejected. Check Python, archetypes support and input units.');
  }
  try {
    const result = JSON.parse(child.stdout);
    if (!validateResponse(result, request)) throw Error();
    return {status: 'review', ...base, summary: summarizeResponse(result), result};
  } catch {
    return gap('Invalid provider response. Check request identity, cutoff scope, enums and citations.');
  }
}

function normalizePieceFromCatalog(catalog) {
  const pieces = Array.isArray(catalog?.pieces) ? catalog.pieces.filter(isObject) : [];
  if (!pieces.length) {
    throw Error('motions-catalog.json must contain at least one piece entry.');
  }
  const raw = pieces.find(p => p.active !== false) ?? pieces[0];
  const piece = {};

  let shape = null;
  if (isText(raw.shape)) {
    const lowered = raw.shape.trim().toLowerCase();
    if (!['unknown', 'other', 'none', 'n/a'].includes(lowered)) {
      shape = SHAPE_ALIASES[lowered] ?? toSlug(lowered);
      if (shape) piece.shape = shape;
    }
  }
  for (const key of ['compliance', 'material']) {
    if (isText(raw[key])) piece[key] = raw[key].trim().toLowerCase();
  }

  const mmSpecs = [
    ['diameter_mm', ['diameter_mm', 'diameterMm'], ['diameter_m', 'diameterM'], ['diameter_in', 'diameterIn']],
    ['outer_diameter_mm', ['outer_diameter_mm', 'outerDiameterMm'], ['outer_diameter_m', 'outerDiameterM'], ['outer_diameter_in', 'outerDiameterIn']],
    ['inner_diameter_mm', ['inner_diameter_mm', 'innerDiameterMm'], ['inner_diameter_m', 'innerDiameterM'], ['inner_diameter_in', 'innerDiameterIn']],
    ['length_mm', ['length_mm', 'lengthMm'], ['length_m', 'lengthM'], ['length_in', 'lengthIn']],
    ['width_mm', ['width_mm', 'widthMm'], ['width_m', 'widthM'], ['width_in', 'widthIn']],
    ['height_mm', ['height_mm', 'heightMm'], ['height_m', 'heightM'], ['height_in', 'heightIn']],
    ['thickness_mm', ['thickness_mm', 'thicknessMm'], ['thickness_m', 'thicknessM'], ['thickness_in', 'thicknessIn']],
  ];
  for (const [target, mmKeys, mKeys, inKeys] of mmSpecs) {
    const mmVal = mmKeys.map(k => raw[k]).find(isPositive);
    const mVal = mKeys.map(k => raw[k]).find(isPositive);
    const inVal = inKeys.map(k => raw[k]).find(isPositive);
    if (mmVal !== undefined) piece[target] = roundTo(mmVal, 3);
    else if (mVal !== undefined) piece[target] = roundTo(mVal * 1000, 3);
    else if (inVal !== undefined) piece[target] = roundTo(inVal * IN_TO_MM, 3);
  }

  const hasLinearDim = PIECE_NUM_KEYS.some(k => k !== 'mass_kg' && Object.hasOwn(piece, k));
  if (!hasLinearDim && isPositive(raw.narrowMm)) {
    let dimKey = 'diameter_mm';
    if (shape === 'torus') dimKey = 'thickness_mm';
    else if (shape === 'tube') dimKey = 'outer_diameter_mm';
    else if (shape === 'box' || shape === 'cube') dimKey = 'width_mm';
    piece[dimKey] = roundTo(raw.narrowMm, 3);
  }

  const kgVal = ['mass_kg', 'massKg'].map(k => raw[k]).find(isPositive);
  const lbVal = ['mass_lb', 'massLb', 'mass_lbs', 'massLbs'].map(k => raw[k]).find(isPositive);
  if (kgVal !== undefined) piece.mass_kg = roundTo(kgVal, 4);
  else if (lbVal !== undefined) piece.mass_kg = roundTo(lbVal * LB_TO_KG, 4);

  if (!Object.keys(piece).length) {
    throw Error('First active piece in motions-catalog.json had no usable shape or dimension fields.');
  }
  return piece;
}

function inferConditionsFromCatalog(catalog) {
  const motions = Array.isArray(catalog?.motions) ? catalog.motions.filter(isObject) : [];
  const inPlayHeight = isPositive(catalog?.robotLimits?.inPlayHeightM) ? catalog.robotLimits.inPlayHeightM : null;
  const conditions = new Set();

  const textParts = [];
  for (const m of motions) {
    const line = [m.id, m.kind, m.title, m.windowNote, m.targetKey, m.summary, m.route]
      .filter(isText)
      .join(' ')
      .toLowerCase();
    textParts.push(line);
    if (m.kind === 'traversal' && isPositive(m.clearanceHeightM) &&
        (m.clearanceHeightM < 1.2 || (inPlayHeight !== null && m.clearanceHeightM < inPlayHeight))) {
      conditions.add('limited-clearance');
    }
    if (Number.isFinite(m.supplyCap) && m.supplyCap >= 15) {
      conditions.add('bulk-storage');
    }
    if (m.kind === 'endgame' && /\b(?:climb|perch|hang|lift|pull[\s_-]?up|rung|tower|bar|chain|platform)\b/.test(line)) {
      conditions.add('endgame-climb');
    }
  }
  const allText = textParts.join('\n');
  if (/\b(?:under|tunnel|trench|low[\s_-]?ceiling|low[\s_-]?clearance|arch|bridge|passage|clearance)\b/.test(allText)) {
    conditions.add('limited-clearance');
  }
  if (/\b(?:bulk|hopper|batch|burst|multiple\s+pieces|multi[\s_-]?piece|cluster|pile)\b/.test(allText)) {
    conditions.add('bulk-storage');
  }
  if (/\b(?:variable[\s_-]?range|ranged|arc|ballistic|launcher|shooter|distance|turret|trajectory|throw|lob|shoot)\b/.test(allText)) {
    conditions.add('variable-range');
  }
  if (/\b(?:floor|ground|carpet|field[\s_-]?pickup|loose[\s_-]?piece)\b/.test(allText)) {
    conditions.add('floor');
  }
  if (/\b(?:drive|driving|transit|travel|traverse|shuttle|ferry|corridor|ramp|bump|ridge|cycle)\b/.test(allText)) {
    conditions.add('driving');
  }
  if (/\b(?:shared[\s_-]?climb|buddy|partner|harmony|multiple\s+robots|co[\s_-]?op|two\s+robots|three\s+robots)\b/.test(allText)) {
    conditions.add('shared-climb');
  }
  if (/\b(?:ramp|bump|ridge|slope|incline|bridge|platform[\s_-]?drive)\b/.test(allText)) {
    conditions.add('ramp-traversal');
  }
  return [...conditions].slice(0, 16);
}

function mapCurveToKneeKey(curve) {
  const hint = [curve.pointer, curve.id, curve.label].filter(isText).join(' ').toLowerCase();
  const unit = isText(curve.unit) ? curve.unit.trim().toLowerCase() : '';

  if (/\/inputs\/\d+\/secondsperpiece|intake.*(?:sec|time|cadence|per[\s_-]?piece)|acquire.*(?:sec|time|cadence)|pickup.*(?:sec|time)/.test(hint)) {
    return 'intake_s_per_piece';
  }
  if (/\/outputs\/\d+\/secondsperpiece|(?:unload|eject|score|shoot|fire|output|deposit|place).*(?:sec|time|cadence|per[\s_-]?piece)|(?:shot|cycle)[\s_-]?gap/.test(hint)) {
    return 'unload_s_per_piece';
  }
  if (/throughput|shot[\s_-]?rate|fire[\s_-]?rate|pieces?[\s_-]?per[\s_-]?s|rate[\s_-]?per[\s_-]?s|\bpps\b/.test(hint) ||
      ['pieces/s', 'shots/s', '1/s', '/s'].includes(unit)) {
    return 'throughput_per_s';
  }
  if (/\/storage\/(?:.*\/)?capacity|hopper|capacity|storage[\s_/-]?cap|max[\s_/-]?pieces|hold[\s_/-]?count|piece[\s_/-]?count/.test(hint)) {
    return 'hopper_capacity';
  }
  if (/\/endgame\/climbtime|climb.*(?:sec|time)|endgame.*(?:sec|time)|hang.*(?:sec|time)/.test(hint)) {
    return 'climb_s';
  }
  if (/lift[\s_/-]?(?:travel|height|stroke)|elevator[\s_/-]?(?:travel|height|stroke)|extension[\s_/-]?m/.test(hint)) {
    return 'lift_m';
  }
  if (/max[\s_/-]?height|stowed[\s_/-]?height|clearance[\s_/-]?height|height[\s_/-]?limit/.test(hint)) {
    return 'max_height_m';
  }
  if (/mass|weight|robot[\s_-]?kg/.test(hint)) {
    return 'mass_kg';
  }
  const isExplicitDrive = /\/drive\/topspeed|drive.*speed|top[\s_-]?speed|max[\s_-]?speed|cruise[\s_-]?speed|chassis[\s_-]?speed|linear[\s_-]?speed/.test(hint);
  const isNonDriveVelocity = /\/(?:outputs|inputs|place)\/|\bliftrate\b|lift[\s_/-]*rate|elevator|shooter|flywheel|roller|surface/.test(hint);
  if (isExplicitDrive || (!isNonDriveVelocity && ['m/s', 'ft/s', 'fps'].includes(unit))) {
    return 'drive_m_s';
  }
  return null;
}

function convertKneeValue(key, rawVal, rawUnit) {
  const unit = isText(rawUnit) ? rawUnit.trim().toLowerCase() : '';
  if (key === 'drive_m_s' && (unit === 'ft/s' || unit === 'fps')) {
    return roundTo(rawVal * FT_TO_M, 4);
  }
  if (key === 'mass_kg' && (unit === 'lb' || unit === 'lbs')) {
    return roundTo(rawVal * LB_TO_KG, 4);
  }
  if (key === 'lift_m' || key === 'max_height_m') {
    if (unit === 'mm') return roundTo(rawVal / 1000, 4);
    if (unit === 'cm') return roundTo(rawVal / 100, 4);
    if (unit === 'in' || unit === 'inch' || unit === 'inches') return roundTo(rawVal * IN_TO_MM / 1000, 4);
    if (unit === 'ft' || unit === 'feet') return roundTo(rawVal * FT_TO_M, 4);
  }
  return roundTo(rawVal, 4);
}

function extractKneesFromNarratives(narratives) {
  const knees = {};
  const modes = {};
  const studies = Array.isArray(narratives?.studies) ? narratives.studies.filter(isObject) : [];
  for (const study of studies) {
    const curves = Array.isArray(study.curves) ? study.curves.filter(isObject) : [];
    for (const curve of curves) {
      if (curve.kneeStatus === 'flat_within_noise') continue;
      if (!isPositive(curve.kneeValue)) continue;
      const key = mapCurveToKneeKey(curve);
      if (!key) continue;
      const mode = curve.mode === 'physics3d' ? 'physics3d' : 'other';
      if (Object.hasOwn(knees, key) && !(modes[key] !== 'physics3d' && mode === 'physics3d')) {
        continue;
      }
      knees[key] = convertKneeValue(key, curve.kneeValue, curve.unit);
      modes[key] = mode;
    }
  }
  return knees;
}

function extractProposalsFromFile(proposalsFile) {
  const doc = readJson(proposalsFile);
  const cards = Array.isArray(doc) ? doc : (Array.isArray(doc?.archetypes) ? doc.archetypes : null);
  if (!cards) {
    throw Error('Proposals file must be an array or an object with an archetypes array.');
  }
  if (cards.length > 10) {
    throw Error('Proposals file contains more than 10 archetype cards.');
  }
  const proposals = [];
  for (const card of cards) {
    if (!isObject(card) || !isText(card.id)) {
      throw Error('Every proposal card must be an object with a nonblank id.');
    }
    const proposal = {id: card.id.trim()};
    let hasContent = false;

    for (const key of ['mechanisms', 'patterns']) {
      if (card[key] !== undefined) {
        if (!Array.isArray(card[key]) || !card[key].every(isSlug)) {
          throw Error(`Proposal card "${proposal.id}" ${key} must contain lowercase hyphenated slugs.`);
        }
        if (card[key].length) {
          proposal[key] = [...card[key]];
          hasContent = true;
        }
      }
    }

    const targets = {};
    for (const source of [card.headline, card.targets]) {
      if (!isObject(source)) continue;
      for (const [rawKey, rawVal] of Object.entries(source)) {
        const mapped = HEADLINE_KEY_MAP[rawKey];
        if (mapped && isPositive(rawVal)) targets[mapped] = rawVal;
      }
    }
    if (Object.keys(targets).length) {
      proposal.targets = targets;
      hasContent = true;
    }
    if (hasContent) proposals.push(proposal);
  }
  return proposals;
}

export function buildRequestFromKickoff({
  kickoffDir,
  before,
  proposalsFile,
  limit = 5,
  grades = ['A', 'B', 'C'],
} = {}) {
  if (!isText(kickoffDir)) throw Error('--from-kickoff requires a kickoff directory path.');
  const catalogPath = join(kickoffDir, 'motions-catalog.json');
  if (!existsSync(catalogPath)) {
    throw Error(`Missing motions-catalog.json in ${kickoffDir}.`);
  }
  const catalog = readJson(catalogPath);
  const piece = normalizePieceFromCatalog(catalog);
  const conditions = inferConditionsFromCatalog(catalog);

  const raw = {
    schema: SCHEMA,
    before,
    grades,
    limit,
    piece,
  };
  if (conditions.length) raw.conditions = conditions;

  const narrativesPath = join(kickoffDir, 'motion-narratives.json');
  if (existsSync(narrativesPath)) {
    const knees = extractKneesFromNarratives(readJson(narrativesPath));
    if (Object.keys(knees).length) raw.knees = knees;
  }

  if (proposalsFile !== undefined) {
    const proposals = extractProposalsFromFile(proposalsFile);
    if (proposals.length) raw.proposals = proposals;
  }

  return normalizeRequest(raw);
}

const USAGE = [
  'Usage:',
  '  node scripts/archetype-search.mjs <request.json>',
  '  node scripts/archetype-search.mjs --from-kickoff <kickoff-dir> --before <YYYY> [--proposals <cp2-archetypes.json>] [--limit <1-12>] [--grades A,B,C] [--request-out <file>]',
  '',
  'Set FRC_EXAMPLE_PROVIDER to an absolute path to a trusted Python script.',
].join('\n');

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const {values, positionals} = parseArgs({
      allowPositionals: true,
      strict: true,
      options: {
        help: {type: 'boolean'},
        'from-kickoff': {type: 'string'},
        before: {type: 'string'},
        proposals: {type: 'string'},
        limit: {type: 'string'},
        grades: {type: 'string'},
        'request-out': {type: 'string'},
      },
    });
    if (values.help) {
      console.log(USAGE);
    } else {
      const kickoffDir = values['from-kickoff'];
      let rawRequest;
      if (kickoffDir !== undefined) {
        if (positionals.length) throw Error('Do not pass a request file alongside --from-kickoff.\n' + USAGE);
        if (values.before === undefined) throw Error('--from-kickoff requires --before <YYYY>.\n' + USAGE);
        const beforeNum = Number(values.before);
        const limitNum = values.limit === undefined ? 5 : Number(values.limit);
        const gradesList = values.grades === undefined
          ? ['A', 'B', 'C']
          : values.grades.split(',').map(s => s.trim()).filter(Boolean);
        rawRequest = buildRequestFromKickoff({
          kickoffDir,
          before: beforeNum,
          proposalsFile: values.proposals,
          limit: limitNum,
          grades: gradesList,
        });
        if (values['request-out'] !== undefined) {
          mkdirSync(dirname(values['request-out']), {recursive: true});
          writeFileSync(values['request-out'], JSON.stringify(rawRequest, null, 2) + '\n', 'utf8');
        }
      } else {
        if (positionals.length !== 1 ||
            ['before', 'proposals', 'limit', 'grades', 'request-out'].some(k => values[k] !== undefined)) {
          throw Error(USAGE);
        }
        rawRequest = readJson(positionals[0]);
      }
      console.log(JSON.stringify(searchArchetypes(rawRequest), null, 2));
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
