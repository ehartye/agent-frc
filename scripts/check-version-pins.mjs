// Validate every version and commit pin across the plugin repository.
// Offline mode runs inside `npm run validate`; `--release` adds remote kernel reachability,
// prepared runtime format verification, and AST Python kernel import checks.
import {execFileSync, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

export const USAGE = 'Usage: node scripts/check-version-pins.mjs [--root DIR] [--release] [--json]';

const SEMVER = /^\d+\.\d+\.\d+$/;
const SHA40 = /^[a-f0-9]{40}$/;
const SHA64 = /^[a-f0-9]{64}$/;
const CORE_MANIFESTS = [
  'plugin.json',
  'package.json',
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
];
const MARKETPLACE_MANIFESTS = [
  '.claude-plugin/marketplace.json',
  '.agents/plugins/marketplace.json',
];

const posix = file => file.split(path.sep).join('/');

function walkFiles(dir, root, filter, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__pycache__' || entry.name === 'node_modules' || entry.name === '.git') continue;
      walkFiles(full, root, filter, out);
    } else {
      const rel = posix(path.relative(root, full));
      if (filter(rel)) out.push(rel);
    }
  }
  return out;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function parseKernelPinSpec(root) {
  const rel = 'scripts/game-runtime.mjs';
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) return {present: false, revision: null, repository: null, formats: null};
  const text = fs.readFileSync(full, 'utf8');
  const revMatch = /export\s+const\s+pinnedKernelRevision\s*=\s*['"]([^'"]+)['"]/.exec(text);
  const repoMatch = /export\s+const\s+kernelRepository\s*=\s*['"]([^'"]+)['"]/.exec(text);
  const fmtMatch = /export\s+const\s+supportedKernelFormats\s*=\s*Object\.freeze\(\{\s*model\s*:\s*(\d+)\s*,\s*answers\s*:\s*(\d+)\s*\}\)/.exec(text);
  return {
    present: true,
    revision: revMatch ? revMatch[1] : null,
    repository: repoMatch ? repoMatch[1] : 'https://github.com/ehartye/frc-design-kernel.git',
    formats: fmtMatch ? {model: Number(fmtMatch[1]), answers: Number(fmtMatch[2])} : null,
  };
}

function tokenizeShellArgs(text) {
  const tokens = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) { tokens.push(current); current = ''; }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

function checkManifestPins(root, issue) {
  const versions = {};
  for (const rel of CORE_MANIFESTS) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) continue;
    try {
      const doc = JSON.parse(fs.readFileSync(full, 'utf8'));
      versions[rel] = doc?.version;
      if (!SEMVER.test(String(doc?.version ?? ''))) {
        issue(rel, 'invalid-version-pin', `Expected MAJOR.MINOR.PATCH version, found "${doc?.version ?? ''}".`);
      }
    } catch {
      issue(rel, 'malformed-json', 'Expected a valid JSON object.');
    }
  }
  const refVersion = versions['plugin.json'] ?? versions['package.json'];
  if (refVersion && SEMVER.test(refVersion)) {
    for (const [rel, ver] of Object.entries(versions)) {
      if (ver !== refVersion) {
        issue(rel, 'version-pin-mismatch', `Version ${ver} does not match reference version ${refVersion}.`);
      }
    }
    for (const rel of MARKETPLACE_MANIFESTS) {
      const full = path.join(root, rel);
      if (!fs.existsSync(full)) continue;
      try {
        const doc = JSON.parse(fs.readFileSync(full, 'utf8'));
        const entry = Array.isArray(doc?.plugins) ? doc.plugins[0] : null;
        if (entry && 'version' in entry && entry.version !== refVersion) {
          issue(rel, 'version-pin-mismatch', `Marketplace entry version ${entry.version} does not match ${refVersion}.`);
        }
      } catch {
        issue(rel, 'malformed-json', 'Expected a valid JSON object.');
      }
    }
  }
  return refVersion ?? null;
}

function checkKernelRefsInTree(root, pinnedRevision, issue) {
  const workflowFiles = walkFiles(path.join(root, '.github', 'workflows'), root, rel => rel.endsWith('.yml') || rel.endsWith('.yaml')).sort();
  const scriptFiles = walkFiles(path.join(root, 'scripts'), root, rel => rel.endsWith('.mjs') || rel.endsWith('.py')).sort();
  const kernelUrlRe = /git\+https:\/\/github\.com\/ehartye\/frc-design-kernel(?:\.git)?(?:@([^\s"'`\\]+))?/g;
  let checkedRefs = 0;

  for (const rel of [...workflowFiles, ...scriptFiles]) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const match of text.matchAll(kernelUrlRe)) {
      const ref = match[1];
      const line = lineNumberAt(text, match.index);
      if (!ref) {
        issue(`${rel}:${line}`, 'unpinned-kernel-ref', 'Pin frc-design-kernel git+https install URL to @<40-char SHA>.');
        continue;
      }
      if (rel.startsWith('scripts/') && ref.includes('${')) continue;
      checkedRefs++;
      if (!SHA40.test(ref)) {
        issue(`${rel}:${line}`, 'unpinned-kernel-ref', `Kernel ref "${ref}" must be a 40-character commit SHA.`);
      } else if (ref !== pinnedRevision) {
        issue(`${rel}:${line}`, 'kernel-pin-mismatch', `Kernel ref ${ref} does not match pinnedKernelRevision ${pinnedRevision}.`);
      }
    }
  }

  for (const rel of workflowFiles) {
    const rawText = fs.readFileSync(path.join(root, rel), 'utf8');
    const fetchRe = /\bfetch\b[^\n]*https:\/\/github\.com\/ehartye\/frc-design-kernel(?:\.git)?(?:\s+([^\s"'`\\]+))?/g;
    for (const fm of rawText.matchAll(fetchRe)) {
      const ref = fm[1];
      const line = lineNumberAt(rawText, fm.index);
      if (!ref) {
        issue(`${rel}:${line}`, 'unpinned-kernel-ref', 'Git fetch of frc-design-kernel must specify a 40-character commit SHA.');
      } else {
        checkedRefs++;
        if (!SHA40.test(ref)) {
          issue(`${rel}:${line}`, 'unpinned-kernel-ref', `Kernel fetch ref "${ref}" must be a 40-character commit SHA.`);
        } else if (ref !== pinnedRevision) {
          issue(`${rel}:${line}`, 'kernel-pin-mismatch', `Kernel fetch ref ${ref} does not match pinnedKernelRevision ${pinnedRevision}.`);
        }
      }
    }
    const lines = rawText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = /^(\s*)repository:\s*['"]?ehartye\/frc-design-kernel['"]?\s*(?:#.*)?$/.exec(lines[i]);
      if (!m) continue;
      const indent = m[1].length;
      let refLine = -1;
      let refValue = null;
      for (let j = i + 1; j < lines.length; j++) {
        const line = lines[j];
        if (!line.trim() || /^\s*#/.test(line)) continue;
        const curIndent = /^(\s*)/.exec(line)[1].length;
        if (curIndent < indent || (curIndent === indent && line.trimStart().startsWith('- '))) break;
        const rm = /^\s*ref:\s*['"]?([^\s'"#]+)['"]?/.exec(line);
        if (rm) { refLine = j + 1; refValue = rm[1]; break; }
      }
      if (!refValue) {
        issue(`${rel}:${i + 1}`, 'unpinned-kernel-ref', 'Checkout of ehartye/frc-design-kernel must specify a pinned commit SHA ref.');
      } else {
        checkedRefs++;
        if (!SHA40.test(refValue)) {
          issue(`${rel}:${refLine}`, 'unpinned-kernel-ref', `Kernel checkout ref "${refValue}" must be a 40-character commit SHA.`);
        } else if (refValue !== pinnedRevision) {
          issue(`${rel}:${refLine}`, 'kernel-pin-mismatch', `Kernel checkout ref ${refValue} does not match pinnedKernelRevision ${pinnedRevision}.`);
        }
      }
    }
  }
  return checkedRefs;
}

function checkWorkflowPins(root, issue) {
  const workflowFiles = walkFiles(path.join(root, '.github', 'workflows'), root, rel => rel.endsWith('.yml') || rel.endsWith('.yaml')).sort();
  const templateWorkflows = walkFiles(path.join(root, 'templates', 'project-ci'), root, rel => rel.endsWith('.yml') || rel.endsWith('.yaml')).sort();
  const actionOwners = new Map();
  const pipVersions = new Map();

  for (const rel of [...workflowFiles, ...templateWorkflows]) {
    const lines = fs.readFileSync(path.join(root, rel), 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*#/.test(line)) continue;
      const usesMatch = /^\s*(?:-\s*)?uses:\s*['"]?([^\s'"#]+)['"]?/.exec(line);
      if (usesMatch) {
        const spec = usesMatch[1];
        if (!spec.startsWith('./') && !spec.startsWith('docker://')) {
          const at = spec.lastIndexOf('@');
          const action = at > 0 ? spec.slice(0, at) : spec;
          const ref = at > 0 ? spec.slice(at + 1) : '';
          if (!SHA40.test(ref)) {
            issue(`${rel}:${i + 1}`, 'unpinned-action', `Action "${spec}" must be pinned to a full 40-character commit SHA.`);
          } else {
            const first = actionOwners.get(action);
            if (!first) actionOwners.set(action, {ref, location: `${rel}:${i + 1}`});
            else if (first.ref !== ref) {
              issue(`${rel}:${i + 1}`, 'action-pin-drift', `Action ${action}@${ref} drifts from ${first.ref} (${first.location}).`);
            }
          }
        }
      }
    }
  }

  for (const rel of workflowFiles) {
    const lines = fs.readFileSync(path.join(root, rel), 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*#/.test(line)) continue;
      const pyMatch = /^\s*(?:-\s*)?python-version:\s*['"]?(\d+)\.(\d+)(?:\.\d+)?['"]?/.exec(line);
      if (pyMatch) {
        const major = Number(pyMatch[1]);
        const minor = Number(pyMatch[2]);
        if (major < 3 || (major === 3 && minor < 14)) {
          issue(`${rel}:${i + 1}`, 'unsupported-python-pin', `Python ${major}.${minor} is below the minimum supported version 3.14.`);
        }
      }
      const shaMatch = /^\s*ARCHIVE_SHA256:\s*['"]?([^\s'"#]+)['"]?/.exec(line);
      if (shaMatch && !SHA64.test(shaMatch[1])) {
        issue(`${rel}:${i + 1}`, 'invalid-archive-sha256', `ARCHIVE_SHA256 "${shaMatch[1]}" must be a 64-character lowercase hex digest.`);
      }
      const pipMatch = /\bpip\s+install\s+(.+)$/.exec(line);
      if (pipMatch) {
        const rawArgs = pipMatch[1].replace(/\s+#.*$/, '').trim();
        const tokens = tokenizeShellArgs(rawArgs);
        for (let t = 0; t < tokens.length; t++) {
          const tok = tokens[t];
          if (tok.startsWith('-')) {
            if (['-r', '--requirement', '-c', '--constraint', '-e', '--editable'].includes(tok)) t++;
            continue;
          }
          if (/^git\+https?:\/\//.test(tok)) {
            const at = tok.lastIndexOf('@');
            const ref = at > 0 ? tok.slice(at + 1) : '';
            if (!SHA40.test(ref)) {
              issue(`${rel}:${i + 1}`, 'unpinned-pip-dependency', `Git pip requirement "${tok}" must pin a 40-character commit SHA.`);
            }
            continue;
          }
          const eq = /^([A-Za-z0-9_.-]+)==([A-Za-z0-9_.*+-]+)$/.exec(tok);
          if (!eq) {
            issue(`${rel}:${i + 1}`, 'unpinned-pip-dependency', `Pip requirement "${tok}" must use an exact == version pin.`);
          } else {
            const pkg = eq[1].toLowerCase();
            const ver = eq[2];
            const first = pipVersions.get(pkg);
            if (!first) pipVersions.set(pkg, {ver, location: `${rel}:${i + 1}`});
            else if (first.ver !== ver) {
              issue(`${rel}:${i + 1}`, 'pip-pin-drift', `Pip package ${eq[1]}==${ver} drifts from ${first.ver} (${first.location}).`);
            }
          }
        }
      }
    }
  }
  return {actions: actionOwners.size, pipPackages: pipVersions.size};
}

export function verifyPythonKernelImports(root, pythonExecutable) {
  const pyCode = [
    'import ast, importlib, json, pathlib, sys',
    'root = pathlib.Path(sys.argv[1])',
    'issues = []',
    'checked = 0',
    'targets = []',
    'for rel in ("scripts", ".github/pages"):',
    '    base = root / rel',
    '    if base.exists():',
    '        targets.extend(sorted(base.rglob("*.py")))',
    'for p in targets:',
    '    rel = p.relative_to(root).as_posix()',
    '    tree = ast.parse(p.read_text(encoding="utf-8"), filename=str(p))',
    '    for node in ast.walk(tree):',
    '        if isinstance(node, ast.Import):',
    '            for alias in node.names:',
    '                if alias.name.split(".")[0] in ("frc_design_kernel", "game_model"):',
    '                    checked += 1',
    '                    try:',
    '                        importlib.import_module(alias.name)',
    '                    except Exception as exc:',
    '                        issues.append({"path": f"{rel}:{node.lineno}", "code": "broken-kernel-import", "reason": f"import {alias.name}: {exc}"})',
    '        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module and node.module.split(".")[0] in ("frc_design_kernel", "game_model"):',
    '            checked += 1',
    '            try:',
    '                mod = importlib.import_module(node.module)',
    '            except Exception as exc:',
    '                issues.append({"path": f"{rel}:{node.lineno}", "code": "broken-kernel-import", "reason": f"from {node.module} import ...: {exc}"})',
    '                continue',
    '            for alias in node.names:',
    '                if alias.name == "*":',
    '                    continue',
    '                if not hasattr(mod, alias.name):',
    '                    try:',
    '                        importlib.import_module(f"{node.module}.{alias.name}")',
    '                    except Exception:',
    '                        issues.append({"path": f"{rel}:{node.lineno}", "code": "broken-kernel-import", "reason": f"from {node.module} import {alias.name}: symbol not found"})',
    'print(json.dumps({"checked": checked, "issues": issues}))',
  ].join('\n');

  const res = spawnSync(pythonExecutable, ['-c', pyCode, root], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
  });
  if (res.status !== 0) {
    return {
      checked: 0,
      issues: [{
        path: 'scripts/',
        code: 'broken-kernel-import',
        reason: `Python kernel import check failed: ${(res.stderr || res.stdout || '').trim() || `exit ${res.status}`}`,
      }],
    };
  }
  return JSON.parse(res.stdout.trim());
}

function defaultExecGit(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    timeout: 30000,
  });
}

function checkRemoteKernelReachable(repository, revision, execGit, issue) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-frc-pin-remote-'));
  try {
    execGit(['init', '--bare', '-q'], dir);
    execGit(['fetch', '--quiet', '--depth=1', repository, revision], dir);
    return true;
  } catch (err) {
    const detail = (err?.stderr ? String(err.stderr).trim() : '') || err?.message || String(err);
    issue('scripts/game-runtime.mjs', 'unreachable-kernel-pin', `Pinned kernel revision ${revision} could not be fetched from ${repository}: ${detail}`);
    return false;
  } finally {
    try {
      fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
    } catch { /* Windows git packfiles can briefly hold handles after fetch */ }
  }
}

export function checkVersionPins(root, {release = false, execGit = defaultExecGit, runtimeResolver = null} = {}) {
  const issues = [];
  const issue = (file, code, reason) => issues.push({path: file, code, reason});

  const version = checkManifestPins(root, issue);
  const kernel = parseKernelPinSpec(root);
  let kernelRefs = 0;

  if (kernel.present) {
    if (!SHA40.test(kernel.revision ?? '')) {
      issue('scripts/game-runtime.mjs', 'invalid-kernel-pin', `pinnedKernelRevision "${kernel.revision ?? ''}" must be a 40-character lowercase hex SHA.`);
    }
    if (!kernel.formats || !Number.isInteger(kernel.formats.model) || kernel.formats.model <= 0 || !Number.isInteger(kernel.formats.answers) || kernel.formats.answers <= 0) {
      issue('scripts/game-runtime.mjs', 'invalid-kernel-formats', 'supportedKernelFormats must define positive integer model and answers versions.');
    }
    if (SHA40.test(kernel.revision ?? '')) {
      kernelRefs = checkKernelRefsInTree(root, kernel.revision, issue);
    }
  }

  const workflows = checkWorkflowPins(root, issue);
  const summary = {
    version,
    pinnedKernelRevision: kernel.revision,
    supportedKernelFormats: kernel.formats,
    kernelRefsChecked: kernelRefs,
    actionsChecked: workflows.actions,
    pipPackagesChecked: workflows.pipPackages,
    releaseChecked: false,
    remoteKernelReachable: null,
    pythonKernelImportsChecked: null,
    issues,
  };

  if (!release) return summary;

  summary.releaseChecked = true;
  if (!kernel.present || !SHA40.test(kernel.revision ?? '')) {
    issue('scripts/game-runtime.mjs', 'invalid-kernel-pin', 'Release pin check requires a valid pinnedKernelRevision in scripts/game-runtime.mjs.');
    return summary;
  }

  summary.remoteKernelReachable = checkRemoteKernelReachable(kernel.repository, kernel.revision, execGit, issue);

  let runtime = null;
  try {
    if (!runtimeResolver) {
      throw Error('Release check requires a runtimeResolver when called synchronously; use checkVersionPinsAsync or the CLI.');
    }
    runtime = runtimeResolver();
  } catch (err) {
    issue('scripts/game-runtime.mjs', 'unprepared-kernel-runtime', err?.detail || err?.message || String(err));
    return summary;
  }

  const prov = runtime?.provenance ?? {};
  if (prov.revision !== kernel.revision) {
    issue('scripts/game-runtime.mjs', 'stale-kernel-runtime', `Prepared game runtime is at ${prov.revision ?? 'unknown'}, expected pinnedKernelRevision ${kernel.revision}.`);
  }
  if (kernel.formats && (prov.modelVersion !== kernel.formats.model || prov.answersVersion !== kernel.formats.answers)) {
    issue('scripts/game-runtime.mjs', 'kernel-format-mismatch', `Prepared game runtime reports model=${prov.modelVersion ?? 'unknown'}, answers=${prov.answersVersion ?? 'unknown'}; expected model=${kernel.formats.model}, answers=${kernel.formats.answers}.`);
  }
  if (runtime?.python) {
    const pyResult = verifyPythonKernelImports(root, runtime.python);
    summary.pythonKernelImportsChecked = pyResult.checked;
    issues.push(...pyResult.issues);
  }
  return summary;
}

export async function checkVersionPinsAsync(root, options = {}) {
  let {runtimeResolver = null} = options;
  if (options.release && !runtimeResolver) {
    const mod = await import('./game-runtime.mjs');
    runtimeResolver = () => mod.resolveGameRuntime();
  }
  return checkVersionPins(root, {...options, runtimeResolver});
}

export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    return 0;
  }
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let release = false;
  let jsonOut = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') {
      const val = argv[++i];
      if (!val) { console.error('Missing value for --root\n' + USAGE); return 2; }
      root = path.resolve(val);
    } else if (arg === '--release') {
      release = true;
    } else if (arg === '--json') {
      jsonOut = true;
    } else {
      console.error(`Unknown argument: ${arg}\n${USAGE}`);
      return 2;
    }
  }
  const result = await checkVersionPinsAsync(root, {release});
  if (jsonOut) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.issues.length) {
    for (const item of result.issues) {
      console.error(`${item.path}: ${item.code}: ${item.reason}`);
    }
  } else {
    console.log(JSON.stringify({
      versionPins: 'valid',
      version: result.version,
      pinnedKernelRevision: result.pinnedKernelRevision,
      kernelRefsChecked: result.kernelRefsChecked,
      actionsChecked: result.actionsChecked,
      pipPackagesChecked: result.pipPackagesChecked,
      releaseChecked: result.releaseChecked,
      remoteKernelReachable: result.remoteKernelReachable,
      pythonKernelImportsChecked: result.pythonKernelImportsChecked,
    }));
  }
  return result.issues.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
