// A facilitator owns the report. Reviewers see only the two projected briefs.
import {compatibility, cited} from './compatibility.mjs';
import {readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

const requireThat = (ok, message) => { if (!ok) throw Error(message); };
const text = value => typeof value === 'string' && value.trim().length > 0;
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const year = value => Number.isInteger(value) && value >= 1000 && value <= 9999;
const probability = value => Number.isFinite(value) && value >= 0 && value <= 1;
const distinct = values => Array.isArray(values) && values.length && new Set(values).size === values.length;
const words = new Set('shape compliance material orientation contact'.split(' '));
const quantities = new Set(('mass_kg distance_m rise_m throughput_per_s approach_m_s cycle_s drive_m_s travel_deg ' +
  'lift_m climb_s compression_mm opening_mm diameter_mm outer_diameter_mm inner_diameter_mm length_mm width_mm height_mm thickness_mm').split(' '));

function brief({id, season, before, job, piece, constraint, task, tolerances = {}}) {
  requireThat(/^c[0-9]+$/.test(id) && typeof id === 'string' && year(season) && year(before) &&
    before <= season && [job, piece, constraint].every(text), 'Invalid challenge or cutoff');
  requireThat(record(task) && Object.keys(task).length && Object.entries(task).every(([key, value]) =>
    words.has(key) ? text(value) : quantities.has(key) && Number.isFinite(value)) &&
    record(tolerances) && Object.entries(tolerances).every(([key, value]) =>
      quantities.has(key) && Object.hasOwn(task, key) && Number.isFinite(value) && value > 0), 'Invalid task or tolerance');
  return {id, season, before, job, piece, constraint, task, tolerances};
}

function sourced({id, sources, types}, season, vocabulary) {
  requireThat(year(season) && text(id) && id.startsWith(season + '-') &&
    Array.isArray(sources) && sources.length && sources.every(cited) &&
    Array.isArray(types) && types.every(type => vocabulary.includes(type)), 'Invalid evidence');
  return {id, season, sources, types};
}

function decisions(response, arm, cases, vocabulary) {
  requireThat(response?.arm === arm && Array.isArray(response.decisions) &&
    response.decisions.length === cases.length, 'Submit one decision per case for ' + arm);
  return response.decisions.map(({id, concept, confidence, trade, preliminary}, i) => {
    requireThat(id === cases[i].id && distinct(concept) && concept.length <= 5 &&
      concept.every(type => vocabulary.includes(type)) && probability(confidence) && text(trade), 'Invalid concept or case order');
    requireThat(record(preliminary) && concept.includes(preliminary.type) && probability(preliminary.confidence) &&
      text(preliminary.risk) && text(preliminary.test), 'Choose one concept and specify risk and test');
    return {id, concept, confidence, trade, preliminary};
  });
}

function judge(choice, types) {
  const rank = choice.concept.findIndex(type => types.includes(type)) + 1;
  return {...choice, rank: rank || null, conceptualHit: rank > 0, preliminaryHit: types.includes(choice.preliminary.type)};
}

function compare(rows, stage) {
  const count = rows.length;
  const hit = choice => choice[stage + 'Hit'];
  function metrics(arm) {
    const choices = rows.map(row => row[arm]);
    const confidence = choice => (stage === 'conceptual' ? choice : choice.preliminary).confidence;
    const hits = choices.filter(hit).length;
    return {hits, rate: hits / count,
      brier: choices.reduce((sum, c) => sum + (confidence(c) - Number(hit(c))) ** 2, 0) / count,
      confident: choices.filter(c => confidence(c) >= 0.8).length,
      confidentMisses: choices.filter(c => confidence(c) >= 0.8 && !hit(c)).length};
  }
  const unaided = metrics('unaided'), assisted = metrics('assisted');
  const selection = choice => stage === 'conceptual' ? JSON.stringify(choice.concept) : choice.preliminary.type;
  const changed = rows.filter(r => selection(r.unaided) !== selection(r.assisted)).length;
  return {count, unaided, assisted, changed, rateDelta: assisted.rate - unaided.rate,
    gained: rows.filter(r => !hit(r.unaided) && hit(r.assisted)).length,
    lost: rows.filter(r => hit(r.unaided) && !hit(r.assisted)).length};
}

export function* trial(report) {
  const {schema, cases, mechanismTypes} = report;
  requireThat(schema === 'historical-benchmark/v1' && distinct(mechanismTypes) && mechanismTypes.every(text) &&
    Array.isArray(cases) && distinct(cases.map(c => c.id)), 'Expected historical-benchmark/v1 with distinct cases and families');
  const prompts = cases.map(brief);
  const assisted = prompts.map((prompt, i) => {
    const examples = cases[i].rankings?.piece;
    requireThat(Array.isArray(examples) && examples.length <= 5, 'Invalid piece ranking');
    const checked = examples.map(example => {
      requireThat(example.season < prompt.before, 'Example violates exclusive cutoff');
      requireThat(text(example.name), 'Invalid example name');
      return {...sourced(example, example.season, mechanismTypes), name: example.name};
    });
    return {...prompt, examples:checked, compatibility:compatibility(
      {...prompt,mechanism:prompt.job},examples,cases[i],mechanismTypes)};
  });
  const unaidedChoices = decisions(yield {arm: 'unaided', mechanismTypes, cases: prompts}, 'unaided', cases, mechanismTypes);
  const assistedChoices = decisions(yield {arm: 'assisted', mechanismTypes, cases: assisted}, 'assisted', cases, mechanismTypes);
  const rows = cases.map(({id, season, outcome}, i) => {
    const target = sourced(outcome, season, mechanismTypes);
    requireThat(target.types.length, 'Missing outcome family');
    return {id, outcome: target, unaided: judge(unaidedChoices[i], target.types),
      assisted: judge(assistedChoices[i], target.types)};
  });
  return {schema: 'historical-design-review/v1', conceptual: compare(rows, 'conceptual'),
    preliminary: compare(rows, 'preliminary'), rows};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lines = createInterface({input: process.stdin, terminal: false});
  try {
    requireThat(process.argv.length === 3, 'Usage: node scripts/historical-benchmark.mjs REPORT.json');
    const run = trial(JSON.parse(readFileSync(process.argv[2], 'utf8')));
    const input = lines[Symbol.asyncIterator]();
    let step = run.next();
    while (!step.done) {
      console.log(JSON.stringify(step.value));
      const line = await input.next();
      requireThat(!line.done, 'Incomplete pair');
      step = run.next(JSON.parse(line.value));
    }
    console.log(JSON.stringify(step.value));
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid JSON' : error.message);
    process.exitCode = 1;
  } finally {
    lines.close();
  }
}
