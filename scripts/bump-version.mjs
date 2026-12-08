// Bump all Agent FRC plugin version manifests together.
// Usage: node scripts/bump-version.mjs <patch|minor|major|X.Y.Z> [--root DIR]
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

export const VERSION_FILES = [
  'package.json',
  'plugin.json',
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
];

export const USAGE = 'Usage: node scripts/bump-version.mjs <patch|minor|major|X.Y.Z> [--root DIR]';
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

export function parseSemver(version) {
  const m = SEMVER.exec(String(version ?? '').trim());
  if (!m) throw Error(`Invalid semver version "${version}"; expected X.Y.Z.`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function nextVersion(current, spec) {
  const [maj, min, pat] = parseSemver(current);
  if (spec === 'patch') return `${maj}.${min}.${pat + 1}`;
  if (spec === 'minor') return `${maj}.${min + 1}.0`;
  if (spec === 'major') return `${maj + 1}.0.0`;
  parseSemver(spec);
  return spec;
}

export function bumpVersion(spec, {root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')} = {}) {
  const pkgPath = path.join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const previous = pkg.version;
  const target = nextVersion(previous, spec);
  const updated = [];
  for (const rel of VERSION_FILES) {
    const file = path.join(root, rel);
    const raw = readFileSync(file, 'utf8');
    const doc = JSON.parse(raw);
    if (typeof doc.version !== 'string') throw Error(`${rel} is missing a string "version" field.`);
    const replaced = raw.replace(
      /("version"\s*:\s*)"[^"]+"/,
      `$1"${target}"`,
    );
    if (JSON.parse(replaced).version !== target) {
      throw Error(`Failed to update version in ${rel}.`);
    }
    writeFileSync(file, replaced, 'utf8');
    updated.push(rel);
  }
  return {previous, version: target, files: updated};
}

export function main(argv = process.argv.slice(2)) {
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  let spec;
  let root;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') {
      root = argv[++i];
      if (!root) {
        console.error('Missing value for --root\n' + USAGE);
        return 2;
      }
    } else if (!arg.startsWith('-') && spec === undefined) {
      spec = arg;
    } else {
      console.error('Unknown argument: ' + arg + '\n' + USAGE);
      return 2;
    }
  }
  if (!spec) {
    console.error(USAGE);
    return 2;
  }
  try {
    const res = bumpVersion(spec, root ? {root: path.resolve(root)} : {});
    console.log(JSON.stringify(res, null, 2));
    return 0;
  } catch (err) {
    console.error(err.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
