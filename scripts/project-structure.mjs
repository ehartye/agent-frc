/**
 * Where a robot project keeps things, read from templates/project-structure.json: the one definition. Initializing a
 * project creates it, the layout check and the judge list what is missing from it, and the setup skill's tables are
 * generated from it.
 *
 *   node project-structure.mjs VERSION [--full]
 *
 * prints, as JSON, the Git checkout the current folder is in, the release's files and everything prescribed that is
 * missing, misplaced or unreadable. It looks only where the definition says: it never searches for a file.
 */
import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, readdirSync, statSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export const structure = JSON.parse(readFileSync(new URL('../templates/project-structure.json', import.meta.url), 'utf8'));
export const folders = structure.folders.map(row => row.path.replace(/\/$/, ''));
const entry = Object.fromEntries(structure.entries.map(row => [row.id, row]));
const before = (text, mark) => text.split(mark)[0].replace(/\/$/, '');
const releases = before(entry.design.path, '<version>'), dated = before(entry.rules.path, '<yyyy-mm-dd>');
const whens = {always: 'always', used: 'if the design uses it', full: 'for a full judgement', optional: 'optional', written: 'written by the judge'};
/** A release is named by its version. It is a folder name, never a path. */
const releaseName = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const isFile = file => statSync(file, {throwIfNoEntry: false})?.isFile() ?? false;
const isFolder = file => statSync(file, {throwIfNoEntry: false})?.isDirectory() ?? false;
const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
const capital = text => text[0].toUpperCase() + text.slice(1);

/** The top of the Git checkout a folder is in, or null. */
export function checkoutOf(folder) {
  try { return path.resolve(execFileSync('git', ['-C', folder, 'rev-parse', '--show-toplevel'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim()); }
  catch { return null; }
}

/** The releases a project holds, by folder name. */
export function releasesIn(root) {
  const folder = path.join(root, releases);
  return isFolder(folder) ? readdirSync(folder).filter(name => releaseName.test(name) && isFolder(path.join(folder, name))).sort() : [];
}

/** The newest rules folder by name, as a project path, or null. */
export function newestRules(root) {
  const folder = path.join(root, dated);
  const names = isFolder(folder) ? readdirSync(folder).filter(name => /^\d{4}-\d{2}-\d{2}$/.test(name) && isFolder(path.join(folder, name))).sort() : [];
  return names.length ? dated + '/' + names.at(-1) : null;
}

/** What one entry is, where it must be and who writes it, for a message. */
const missing = (row, at) => at + ' is missing: ' + row.holds[0].toLowerCase() + row.holds.slice(1) + ' (' + whens[row.when] + '; written by ' + row.by + ')';

/** The files a design names that the structure gives a place: [{id, file, what}], read from design.json and its subsystem files. */
function namedFiles(folder, design) {
  const found = [], sources = [design], list = value => Array.isArray(value) ? value : [];
  for (const row of list(design?.subsystems)) {
    if (typeof row?.file !== 'string') continue;
    found.push({id: 'subsystems', file: row.file, what: 'subsystem'});
    try { sources.push(readJson(path.join(folder, row.file))); } catch { /* listed below as missing or unreadable */ }
  }
  for (const source of sources) for (const section of ['solids', 'fixtures']) for (const solid of list(source?.[section]))
    if (typeof solid?.part?.file === 'string') found.push({id: 'parts', file: solid.part.file, what: 'part'});
    else if (typeof solid?.part?.field === 'string') found.push({id: 'field', file: solid.part.field, what: 'field part'});
  for (const [name, row] of Object.entries(design?.trials ?? {})) if (typeof row?.file === 'string') found.push({id: 'trials', file: row.file, what: 'trial ' + name});
  for (const name of Object.keys(design?.custom ?? {})) found.push({id: 'custom', file: 'custom/' + name + '.py', what: 'custom ' + name});
  const seen = new Set();
  return found.filter(row => !seen.has(row.id + ' ' + row.file) && seen.add(row.id + ' ' + row.file));
}

/** Every file below a folder, as paths relative to it. */
function filesBelow(folder, prefix = '') {
  return readdirSync(folder, {withFileTypes: true}).flatMap(item => item.isDirectory() ? filesBelow(path.join(folder, item.name), prefix + item.name + '/') : [prefix + item.name]);
}

/** The files of a release the structure does not know, as notes. They stop nothing. */
function unknownFiles(folder, at) {
  const known = structure.entries.filter(row => row.path.includes('<version>')).map(row => row.path.split('<version>/')[1]);
  const knows = name => known.some(pattern => pattern.endsWith('/') ? name.startsWith(pattern)
    : pattern.endsWith('*.json') ? path.posix.dirname(name) === path.posix.dirname(pattern) && name.endsWith('.json') : name === pattern);
  return filesBelow(folder).filter(name => !knows(name)).sort().map(name => at + '/' + name + ' is not a file the structure knows. It is left alone');
}

/**
 * A release as the structure prescribes it: {root, git, release, folder, files, problems, notes}. problems is [{id, path,
 * text}], one for each thing missing, misplaced or unreadable; files gives the path of each thing that is there. Nothing
 * outside the prescribed places is looked at. full adds what a full judgement needs.
 */
export function structureOf(start, release, {full = false} = {}) {
  const top = checkoutOf(start), root = top ?? path.resolve(start), problems = [], notes = [], files = {premises: []};
  const add = (id, at, text) => problems.push({id, path: at, text});
  const readable = (id, at) => {
    if (at.endsWith('.json')) try { readJson(path.join(root, at)); } catch (error) { add(id, at, at + ' is not readable JSON (' + error.message + ')'); return false; }
    return true;
  };
  const there = (id, at) => {
    if (!isFile(path.join(root, at))) { add(id, at, missing(entry[id], at)); return null; }
    if (!readable(id, at)) return null;
    files[id] = at;
    return at;
  };
  if (!top) add('git', '.', 'This is not inside a Git checkout. Run it in the project, where the design lives. A separate workspace is a Git worktree');
  const rules = newestRules(root);
  if (!rules) add('rules', entry.rules.path, missing(entry.rules, entry.rules.path) + '. Case study comes before this step: do it first');
  else if (there('rules', rules + '/rules.json')) files.rulesFolder = rules;
  there('narrative', entry.narrative.path);
  there('criteria', entry.criteria.path);
  if (!releaseName.test(String(release))) {
    add('release', releases, 'Name the release by its version, such as 1.0. It is a folder of ' + releases + ', never a path');
    return {root: root.split(path.sep).join('/'), git: !!top, release: String(release), folder: null, files, problems, notes};
  }
  const folder = releases + '/' + release, full_ = path.join(root, folder), at = id => entry[id].path.replace('<version>', release);
  if (!isFolder(full_)) add('release', folder, folder + ' is missing: the release to judge. This checkout holds ' + (releasesIn(root).join(', ') || 'no release'));
  there('judgement', at('judgement'));
  const source = there('design', at('design'));
  if (source) for (const row of namedFiles(full_, readJson(path.join(root, source)))) {
    const home = entry[row.id].path.replace('<version>', release), place = row.id === 'field' ? home + row.file : path.posix.normalize(folder + '/' + row.file);
    if (!place.startsWith(home) || /[\\:]/.test(row.file) || path.posix.isAbsolute(row.file)) add(row.id, place, 'The ' + row.what + ' file ' + row.file + ' is misplaced: it belongs in ' + home);
    else if (!isFile(path.join(root, place))) add(row.id, place, missing(entry[row.id], place));
    else readable(row.id, place);
  }
  const premises = path.posix.dirname(at('premises'));
  const listed = isFolder(path.join(root, premises)) ? readdirSync(path.join(root, premises)).filter(name => name.endsWith('.json')).sort().map(name => premises + '/' + name) : [];
  files.premises = listed.filter(name => readable('premises', name));
  if (full && !listed.length) add('premises', at('premises'), missing(entry.premises, at('premises')));
  if (isFile(path.join(root, at('page')))) files.page = at('page');
  if (isFolder(full_)) notes.push(...unknownFiles(full_, folder));
  return {root: root.split(path.sep).join('/'), git: !!top, release: String(release), folder, files, problems, notes};
}

/** What the layout check says of a whole project: nothing until it holds a release, then everything prescribed that is missing, each once. */
export function structureProblems(root) {
  return [...new Set(releasesIn(root).flatMap(release => structureOf(root, release).problems.map(row => row.text)))];
}

/** Create the folders of the structure. The files in them are written by the step that owns each. */
export function createStructure(root) {
  for (const name of [...folders, dated, entry.field.path, releases]) mkdirSync(path.join(root, name), {recursive: true});
}

/** The setup skill's two tables: the top-level folders, and every prescribed path. */
export function structureTable() {
  return ['| Folder | What students find there |', '| --- | --- |', ...structure.folders.map(row => '| `' + row.path + '` | ' + row.holds + ' |'), '',
    '| Path | Holds | Written by | Must be there |', '| --- | --- | --- | --- |',
    ...structure.entries.map(row => '| `' + row.path + '` | ' + row.holds + ' | ' + capital(row.by) + ' | ' + capital(whens[row.when]) + ' |')].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [release, flag, ...rest] = process.argv.slice(2);
  if (!release || rest.length || (flag && flag !== '--full')) { console.error('Usage: project-structure.mjs VERSION [--full], in the project'); process.exitCode = 2; }
  else console.log(JSON.stringify(structureOf(process.cwd(), release, {full: flag === '--full'})));
}
