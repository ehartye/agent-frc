import {starterFrameProfile} from './frame-profile.mjs';
import {publicFusionHandoff} from './public-fusion-handoff.mjs';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, realpathSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export const folders = ['kickoff','cad','controls','sim','experiments','tests','scripts','docs','artifacts'];
// .branch-scan.json is the ignore list of the path and secret scan. .project-ci-audit.json and .design-audit.json list the folders each audit skips and its declared exceptions.
const files = new Set(['README.md','LICENSE','LICENSE.md','AGENTS.md','.gitattributes','.gitignore','.branch-scan.json','.project-ci-audit.json','.design-audit.json','.wiki-master.json',
  'run.ps1','cad-showcase.json','highlights.json','project-layout.json','package.json','package-lock.json','pyproject.toml',
  'requirements.txt','pytest.ini','settings.gradle','build.gradle','gradlew','gradlew.bat']);
const toolFolders = new Set(['iterations','.github','.vscode','.wpilib','src','gradle','vendordeps']);

const indexPath = 'docs/workflow.md';
const indexTemplate = '# Project workflow\n\n| Agent FRC skill | Project output | Supporting evidence |\n| --- | --- | --- |\n';
export function workflowRows(root, ref) {
  const listing = ref ? ['ls-tree','-r','--name-only','-z',ref] : ['ls-files','-z'];
  const tracked = new Set(execFileSync('git',['-C',root,...listing],{encoding:'utf8',maxBuffer:64*1024*1024}).split('\0'));
  const read = relative => ref ? execFileSync('git',['-C',root,'show',ref+':'+relative],{encoding:'utf8'}) :
    readFileSync(path.join(root,relative),'utf8');
  if (!tracked.has(indexPath)) {
    if (!ref && existsSync(path.join(root, indexPath))) {
      throw Error('Commit the uncommitted project workflow index at ' + indexPath + ' (git add && git commit)');
    }
    throw Error('Track the project workflow index at ' + indexPath);
  }
  const links = (cell, required, rowLabel = '') => {
    if (!required && ['—','-',''].includes(cell)) return [];
    const parsed = [...cell.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)];
    if (!parsed.length && required) {
      throw Error('Expected a project document link in ' + indexPath + (rowLabel ? ` (row: ${rowLabel})` : ''));
    }
    const items=parsed.map(([,label,href]) => {
      if (/^https:\/\//i.test(href)) {
        const url=new URL(href);
        if(url.username || url.password)throw Error('Expected public supporting URL');
        return {label,url:url.href};
      }
      const [rawTarget, fragment] = href.split('#', 2);
      if (!rawTarget || /[\\:?]/.test(rawTarget) || rawTarget.startsWith('/')) {
        throw Error('Expected a local workflow document: '+href);
      }
      const normalized = path.posix.normalize(path.posix.join('docs', rawTarget));
      const file = normalized.replace(/\/+$/, '');
      if (file.startsWith('../') || file.startsWith('artifacts/') || file === 'artifacts')
        throw Error('Workflow document is unavailable in this checkout: '+normalized);
      const isTrackedDir = [...tracked].some(t => t.startsWith(file + '/'));
      if (!tracked.has(file) && !isTrackedDir) {
        if (!ref && existsSync(path.join(root, file))) {
          throw Error('Workflow document exists on disk but is uncommitted: ' + normalized);
        }
        throw Error('Workflow document is unavailable in this checkout: '+normalized);
      }
      if (!ref && path.relative(realpathSync(root),realpathSync(path.join(root,file))).startsWith('..'))
        throw Error('Workflow link leaves the project: '+normalized);
      return {label,file,...(fragment?{anchor:fragment}:{})};
    });
    if(required && !items.some(item=>item.file)) {
      throw Error('Expected a committed project output in ' + indexPath + (rowLabel ? ` (row: ${rowLabel})` : ''));
    }
    return items;
  };
  const rows = [];
  let columns, found=false;
  for(const raw of read(indexPath).split(/\r?\n/)) {
    const line=raw.trim();
    if (!line.startsWith('|')) {columns=undefined;continue;}
    const cells=line.slice(1,-1).split('|').map(c=>c.trim());
    if (!columns) {
      const positions=[/skill/i,/project.*(?:output|document|artifact)/i,/evidence|what to check/i].map(re=>cells.findIndex(c=>re.test(c)));
      if(positions.every(i=>i>=0)){columns=positions;found=true;}
      continue;
    }
    if (/^\|[ :|\-]+$/.test(line)) continue;
    if (columns.some(i=>i>=cells.length)) throw Error('Invalid project workflow row: '+line);
    const [skillCell,output,evidence]=columns.map(i=>cells[i]);
    const names=[...new Set(skillCell.match(/\bfrc-[a-z]+(?:-[a-z]+)*\b/g))];
    const description=/^Agent FRC (.+)$/i.exec(skillCell);
    if (!names.length && description) for(const part of description[1].toLowerCase().split(' and ')) names.push('frc-'+part.trim().replaceAll(' ','-'));
    if (!names.length) throw Error('Name the skill in the project workflow row: '+line);
    const supporting=links(evidence,false,skillCell);
    rows.push({skill:names.join(', '),output:links(output,true,skillCell),evidence:supporting,
      evidenceNote:supporting.length || ['—','-'].includes(evidence) ? '' : evidence});
  }
  if(!found) throw Error('Missing project workflow table in '+indexPath);
  return rows;
}

const blockStart = '<!-- design-checks:start -->', blockEnd = '<!-- design-checks:end -->';
/**
 * The standing instruction an agent in a robot project reads before any skill loads: what to run for which change.
 * It condenses the plugin's docs/testing-methodology.md, stands without a link to it and names no season, game, team or plugin.
 */
export const designChecksBlock = [blockStart,
  '## Design checks',
  '',
  'What a coding agent runs for which change to a design. The agent\'s design tool wrote this block and keeps it current; write the project\'s own instructions outside it. The block is instruction only: the project runs none of it.',
  '',
  '| The change touches | What the agent runs |',
  '| --- | --- |',
  '| Geometry, a motion or a fixture in the design source | Regenerate the solids with the design library, then the layout check |',
  '| A tolerance or reserve, a trial, a mass or voltage budget | The layout check |',
  '| The review page, a title, a colour, a name, a version label, a status word, a document | A view-only rebuild when the page shows it, then the publication check. Never the layout check |',
  '| A draft being published | Run the layout check on the design, build the review from its issued evidence, then run the publication check |',
  '| A design being marked effective | The command that marks it effective. It runs the stage gate itself: the full layout check on the committed design, once. Commit the design\'s inputs first |',
  '| The physics of an effective design | Do not edit it in place. Open the next minor version as a draft |',
  '',
  '- The design tool belongs to the agent. The project never runs it: the project\'s CI is the project\'s own files, and a push only publishes.',
  '- When the project has CI configured, it scans for personal paths and secrets, checks that the published site is whole and publishes it. It runs no design check.',
  '- Run the publication check before every push. It never runs the layout check.',
  '- Time guidelines: about 1 minute while editing, 5 before merging, 15 at a stage gate.',
  '- When a run is heading past its guideline, stop and tell the owner what is slow and why. Agree a budget before going on.',
  '- Do not repeat a run whose inputs have not changed.',
  '- Read what each command prints: it says what ran, what did not and what a push will do.',
  blockEnd].join('\n');
/** Write the block into the project's AGENTS.md, or replace the one it holds. Returns 'written', 'updated' or 'current'. */
export function writeDesignChecks(root) {
  const file = path.join(root, 'AGENTS.md'), held = existsSync(file) ? readFileSync(file, 'utf8') : null;
  const start = blockStart, end = blockEnd;
  const from = held?.indexOf(start) ?? -1, to = held?.indexOf(end) ?? -1;
  if (from >= 0 && to < from) throw Error('AGENTS.md holds an unfinished Design checks block: restore both marker lines, or delete the block');
  const next = held === null ? '# Agent instructions\n\n' + designChecksBlock + '\n'
    : from >= 0 ? held.slice(0, from) + designChecksBlock + held.slice(to + end.length)
    : held.replace(/\s*$/, '') + '\n\n' + designChecksBlock + '\n';
  if (next === held) return 'current';
  writeFileSync(file, next);
  return from >= 0 ? 'updated' : 'written';
}

export function inspect(root) {
  const configFile = path.join(root,'project-layout.json');
  const config = existsSync(configFile) ? JSON.parse(readFileSync(configFile,'utf8')) : {};
  // Permit individual toolchain paths. New top-level experiment folders require migration.
  const exceptions = new Set(config.toolchainFiles ?? []);
  // Recorded evidence a design is checked from (trial inputs, traces, field models) may keep its own top-level
  // folders, so the files stay at the paths their records pin.
  const evidenceFolders = config.evidenceFolders ?? [];
  if (!Array.isArray(evidenceFolders) || evidenceFolders.some(name => typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)
    || folders.includes(name) || toolFolders.has(name)))
    throw Error('project-layout.json evidenceFolders must list new top-level folder names');
  const evidence = new Set(evidenceFolders);
  const paths = execFileSync('git',['-C',root,'ls-files','-co','--exclude-standard','-z'],
    {encoding:'utf8', maxBuffer:64*1024*1024}).split('\0').filter(Boolean);
  const problems = new Set();
  for (const file of paths) {
    const [first] = file.split('/');
    if (first === 'artifacts') {
      if (file !== 'artifacts/.gitkeep') {
        problems.add('Generated artifact in project inventory: ' + file + ' (keep artifacts/ ignored; commit durable evidence under docs/, experiments/<study>/, or a top-level folder listed in project-layout.json evidenceFolders)');
      }
    } else if (file.includes('/') ? !folders.includes(first) && !toolFolders.has(first) && !evidence.has(first) && !exceptions.has(file)
      : !files.has(file) && !exceptions.has(file)) problems.add('Unexpected root entry: ' + first);
  }
  if (existsSync(path.join(root,indexPath))) {
    try {workflowRows(root);} catch (error) {problems.add(error.message);}
  }
  try {publicFusionHandoff(root);} catch (error) {problems.add(error.message);}
  return [...problems].sort();
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const usage = 'Usage: node scripts/project-layout.mjs init|check|agents PROJECT';
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage);
    process.exitCode = 0;
  } else {
    try {
      const [mode, directory] = args;
      if (!['init','check','agents'].includes(mode) || !directory) throw Error(usage);
      const root = path.resolve(directory);
      const checkout = execFileSync('git',['-C',root,'rev-parse','--show-toplevel'],{encoding:'utf8'}).trim();
      if (path.relative(root,checkout) || !statSync(root).isDirectory()) throw Error('Select the project checkout root');
      if (mode === 'init') {
        for (const name of folders) mkdirSync(path.join(root,name),{recursive:true});
        // Existing design and kickoff evidence keeps its explicitly chosen or historical outline.
        const newRobot=['cad','kickoff'].every(folder=>readdirSync(path.join(root,folder)).every(n=>n==='.gitkeep'));
        if(newRobot && !existsSync(path.join(root,'cad','frame-profile.json')))
          writeFileSync(path.join(root,'cad','frame-profile.json'),JSON.stringify(starterFrameProfile(),null,2)+'\n',{flag:'wx'});
        if (!existsSync(path.join(root,indexPath))) writeFileSync(path.join(root,indexPath),indexTemplate,{flag:'wx'});
        for (const name of folders) {
          const dir = path.join(root, name);
          if (readdirSync(dir).length === 0) writeFileSync(path.join(dir, '.gitkeep'), '', {flag: 'wx'});
        }
        if (!existsSync(path.join(root, 'project-layout.json')))
          writeFileSync(path.join(root, 'project-layout.json'), JSON.stringify({toolchainFiles: [], evidenceFolders: []}, null, 2) + '\n', {flag: 'wx'});
        if (!existsSync(path.join(root, '.gitattributes')))
          writeFileSync(path.join(root, '.gitattributes'), '* text=auto eol=lf\n', {flag: 'wx'});
        if (!existsSync(path.join(root, '.gitignore'))) {
          const ignoreLines = ['/artifacts/*', '!/artifacts/.gitkeep'];
          if (!existsSync(path.join(root, '.wiki-master.json'))) ignoreLines.push('/.wiki-master.json');
          writeFileSync(path.join(root, '.gitignore'), ignoreLines.join('\n') + '\n', {flag: 'wx'});
        }
        if (!existsSync(path.join(root, 'README.md')) && !existsSync(path.join(root, 'readme.md')))
          writeFileSync(path.join(root, 'README.md'), '# Robot Project\n\nSee [Project workflow](docs/workflow.md).\n', {flag: 'wx'});
      }
      // The project's standing instruction on what to run for which change, kept current by init and by agents.
      if (mode !== 'check') console.log('Design checks block in AGENTS.md: ' + writeDesignChecks(root) + '.');
      const uncommittedIndexMsg = 'Commit the uncommitted project workflow index at ' + indexPath + ' (git add && git commit)';
      const issues = mode === 'agents' ? [] : inspect(root).filter(issue => mode !== 'init' || (issue !== 'Track the project workflow index at '+indexPath && issue !== uncommittedIndexMsg));
      if (issues.length) {
        console.error(issues.join('\n'));
        if (issues.some(line => line.startsWith('Unexpected root entry: '))) {
          console.error('Hint: list permitted root toolchain files in project-layout.json toolchainFiles, or top-level evidence folders in evidenceFolders.');
        }
        process.exitCode = 1;
      } else if (mode !== 'agents') {
        console.log('Project layout passed.');
        if (mode === 'init') {
          console.log('Next: commit the initialized scaffold (git add -A && git commit) before running project-layout.mjs check.');
          if (!existsSync(path.join(root, '.github', 'workflows'))) {
            console.log('Optional CI: copy templates/project-ci/ci.yml (see the frc-project-ci skill) when the repository uses GitHub Actions.');
          }
        }
      }
    } catch (error) {
      console.error(error.message);
      process.exitCode = 2;
    }
  }
}
