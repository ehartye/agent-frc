// Check that PRs modifying skills/, scripts/, docs/, or templates/ bump all plugin version manifests.
// Usage: node scripts/check-version-bump.mjs [--base REF] [--root DIR]
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {VERSION_FILES, parseSemver} from './bump-version.mjs';

export const RELEASE_PREFIXES = ['skills/', 'scripts/', 'docs/', 'templates/'];
export const USAGE = 'Usage: node scripts/check-version-bump.mjs [--base REF] [--root DIR]';

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function evaluateVersionBump({changedFiles, baseVersion, headVersions}) {
  const uniqueHead = [...new Set(Object.values(headVersions))];
  if (uniqueHead.length !== 1) {
    return {
      ok: false,
      reason: `Plugin version manifests disagree: ${JSON.stringify(headVersions)}. Run npm run version:bump.`,
      requiresBump: false,
      baseVersion,
      headVersion: null,
    };
  }
  const headVersion = uniqueHead[0];
  const releaseFiles = changedFiles.filter(f => RELEASE_PREFIXES.some(prefix => f.startsWith(prefix)));
  if (!releaseFiles.length) {
    return {ok: true, requiresBump: false, baseVersion, headVersion, releaseFiles: []};
  }
  if (compareSemver(headVersion, baseVersion) <= 0) {
    return {
      ok: false,
      requiresBump: true,
      baseVersion,
      headVersion,
      releaseFiles,
      reason:
        `Changed ${releaseFiles.length} release-facing file(s) under skills/, scripts/, docs/, or templates/ ` +
        `without bumping plugin version (base ${baseVersion}, head ${headVersion}). ` +
        'Run `npm run version:bump -- patch` (or `minor`) before merging.',
    };
  }
  return {ok: true, requiresBump: true, baseVersion, headVersion, releaseFiles};
}

export function checkVersionBump({
  base = 'origin/main',
  root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
} = {}) {
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
  const basePkg = JSON.parse(git('show', `${base}:package.json`));
  const changedRaw = git('diff', '--name-only', `${base}...HEAD`);
  const changedFiles = changedRaw ? changedRaw.split(/\r?\n/).filter(Boolean) : [];
  const headVersions = {};
  for (const rel of VERSION_FILES) {
    const doc = JSON.parse(readFileSync(path.join(root, rel), 'utf8'));
    headVersions[rel] = doc.version;
  }
  return evaluateVersionBump({changedFiles, baseVersion: basePkg.version, headVersions});
}

export function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  let base = 'origin/main';
  let root;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--base') {
      base = argv[++i];
      if (!base) {
        console.error('Missing value for --base\n' + USAGE);
        return 2;
      }
    } else if (arg === '--root') {
      root = argv[++i];
      if (!root) {
        console.error('Missing value for --root\n' + USAGE);
        return 2;
      }
    } else {
      console.error('Unknown argument: ' + arg + '\n' + USAGE);
      return 2;
    }
  }
  try {
    const res = checkVersionBump({base, ...(root ? {root: path.resolve(root)} : {})});
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) {
      console.error(res.reason);
      return 1;
    }
    return 0;
  } catch (err) {
    console.error(err.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
