/** Project only cited, earlier evidence. Unknown values never count as agreement. */
const check = ok => { if (!ok) throw Error('Invalid compatibility evidence'); };
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && !!x.trim();
const tag = x => text(x) && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(x);
const count = n => Number.isSafeInteger(n) && n >= 0;
const unique = a => Array.isArray(a) && new Set(a).size === a.length;
const same = (a,b) => unique(a) && a.length === b.length && a.every(x => b.includes(x));
const subtypes = ['continuous-elevator','cascade-elevator'];

const families = {
  intake: ['roller-contact','jaw-gripper','vacuum-gripper','hook-and-loop-gripper','belt-conveyor'],
  elevator: ['guided-elevator',...subtypes,'telescoping-slide'],
  arm: ['pivoting-arm','articulated-arm','four-bar-linkage'],
  climber: ['hook-engagement','winch','climbing-stilt','jaw-gripper','telescoping-slide'],
  drive: ['swerve-drive','differential-drive','mecanum-drive'],
  turret: ['rotary-turret'],
  shooter: ['flywheel-launcher','catapult']
};

const counterTests = {
  intake: 'Compare powered pickup with another grip. Count drops after sudden stops.',
  elevator: 'Guides alone cannot identify rigging. Trace the cable path. Compare cascade and continuous lifts at equal load, stroke and stowed height. Measure skew and cycle time.',
  arm: 'Compare a pivot and an elbow through the same reach and stow path. Measure minimum clearance.',
  climber: 'Compare an open hook and a closing jaw on a supported model. Test retention under slack and side loads.',
  drive: 'Measure heading error and time for two drive layouts on the same loaded course.',
  turret: 'Compare turret and chassis aiming. Measure tracking error and cable travel.',
  shooter: 'Compare spread and recovery on two launch paths at equal feed rate.'
};

export function cited(url) {
  if (!text(url) || !/^https?:\/\//.test(url) || !URL.canParse(url)) return false;
  const parsed = new URL(url);
  return !parsed.username && !parsed.password;
}

function compare(value, target, tolerance, strict) {
  const {actual, score, sources, basis} = value;
  check(value.target === target && Number.isFinite(score) && score >= 0 && score <= 1);
  const result = {actual};
  if (strict || sources !== undefined || basis !== undefined) {
    check(Array.isArray(sources) && sources.length && sources.every(cited));
    check(text(basis) || (Array.isArray(basis) && basis.length && basis.every(text)));
    Object.assign(result,{sources,basis});
  }
  if (text(target)) {
    const choices = Array.isArray(actual) ? actual : [actual];
    check(choices.length && choices.every(text) && value.within === undefined);
    result.within = choices.some(x => x.toLowerCase() === target.trim().toLowerCase());
    check(score === Number(result.within));
  } else {
    const interval = value.interval_only === true;
    check(interval ? Array.isArray(actual) && actual.length === 2 && actual.every(Number.isFinite) &&
      actual[0] <= actual[1] : Number.isFinite(actual));
    tolerance ??= Math.max(.1 * Math.abs(target), .01);
    const nearest = interval ? Math.max(actual[0],Math.min(actual[1],target)) : actual;
    const delta = Math.abs(nearest-target);
    result.within = delta <= tolerance || Math.abs(delta-tolerance) <= 1e-12 * delta;
    if (strict || value.within !== undefined || value.tolerance !== undefined)
      check(value.within === result.within && value.tolerance === tolerance);
    Object.assign(result,{tolerance,intervalOnly:interval});
  }
  return result;
}

function nextCheck(fields) {
  if (!fields.length) return 'Check the source conditions and repeat under load.';
  if (fields.some(k => k.endsWith('_mm') || ['shape','orientation'].includes(k)))
    return 'Try the actual piece at tightest clearance and several approach angles.';
  if (fields.some(k => ['material','contact','compliance'].includes(k)))
    return 'Test grip and release with new and worn pieces.';
  return 'Measure disputed and unknown values over repeated loaded cycles.';
}

export function compatibility({task, tolerances = {}, before, mechanism}, rows,
    {familyCoverage, comparable, guidanceOnly, eligible, rigging = {}, familyExamples = {}, references = []}, vocabulary) {
  const allowed = key => tag(key) && (!vocabulary || vocabulary.includes(key));
  check(Object.hasOwn(counterTests,mechanism) && unique(rows.map(r => r.id)));
  const strict = familyCoverage !== undefined;
  function assess({id,season,sources,types = [],comparisons,missing,outside}) {
    check(Number.isInteger(season) && season >= 1000 && season < before &&
      text(id) && id.startsWith(season+'-') && Array.isArray(sources) && sources.length && sources.every(cited) &&
      unique(types) && types.every(allowed));
    if (!strict && comparisons === undefined) comparisons = {};
    check(object(comparisons));
    const unknown = Object.keys(task).filter(k => !Object.hasOwn(comparisons,k));
    const fields = Object.fromEntries(Object.entries(comparisons).map(([k,v]) => {
      check(Object.hasOwn(task,k));
      return [k, compare(v,task[k],tolerances[k],strict)];
    }));
    const conflicts = Object.keys(fields).filter(k => !fields[k].within);
    if (strict || missing !== undefined) check(same(missing,unknown));
    if (strict || outside !== undefined) check(same(outside,conflicts));
    const specific = types.filter(t => subtypes.includes(t));
    const jobFamilies = families[mechanism].filter(t => types.includes(t) &&
      !(specific.length && t === 'guided-elevator'));
    return {id, season, sources, types, jobFamilies, fields, conflicts, unknown,
      ...(mechanism === 'elevator' && {rigging:specific.length ? specific : 'unknown'}),
      nextCheck:nextCheck([...conflicts,...unknown])};
  }
  const leads = rows.map(assess);
  function alternatives(group,keys) {
    check(object(group));
    return Object.entries(group).map(([type,row]) => {
      check(keys.includes(type) && row.types.includes(type) && familyCoverage?.[type] > 0);
      return {type,...assess(row)};
    });
  }
  const riggingExamples = alternatives(rigging,mechanism === 'elevator' ? subtypes : []);
  const alternativesByFamily = alternatives(familyExamples,families[mechanism]);
  const specification = {
    arm:['angle-travel','deg','degrees'], turret:['angle-travel','deg','degrees'],
    elevator:['lift-travel','in'], climber:['climb-time','s']
  }[mechanism];
  check(Array.isArray(references));
  const reportedOnly = references.map(({id,season,metric,value,unit,text:claim,sources}) => {
    check(specification && specification[0] === metric && specification.slice(1).includes(unit) &&
      Number.isFinite(value) && text(claim) && Number.isInteger(season) && season >= 1000 &&
      season < before && text(id) && id.startsWith(season+'-') &&
      Array.isArray(sources) && sources.length && sources.every(cited));
    return {id,season,metric,value,unit,claim,sources};
  });
  if (eligible !== undefined) check(count(eligible) && eligible >= leads.length);
  const validCount = n => count(n) && (eligible === undefined || n <= eligible);
  if (strict) {
    check(object(familyCoverage) && Object.entries(familyCoverage).every(([type,n]) =>
      allowed(type) && families[mechanism].includes(type) && validCount(n) && n >= leads.filter(r => r.types.includes(type)).length));
  }
  if (guidanceOnly !== undefined) check(mechanism === 'elevator' && validCount(guidanceOnly) &&
    guidanceOnly <= familyCoverage?.['guided-elevator']);
  if (comparable !== undefined) check(validCount(comparable) && comparable >=
    leads.filter(r => !r.conflicts.length && Object.keys(r.fields).length).length);
  const absent = strict ? Object.keys(familyCoverage).filter(t => !familyCoverage[t]) : [];
  return {leads, alternativesByFamily, riggingExamples, reportedOnly, familyCoverage:familyCoverage ?? null, absent, guidanceOnly,
    comparable:comparable ?? null,
    caution:comparable === 0 ? 'Research only. No earlier lead matches even one field without a conflict.'
      : 'Family counts and nominal similarity cannot establish performance. Keep unrepresented alternatives open.',
    counterTest:counterTests[mechanism]};
}
