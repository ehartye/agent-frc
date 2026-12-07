import {execFileSync} from 'node:child_process';
import {access, copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {pinnedKernelRevision, validGameNode, validGamePython} from '../../scripts/game-runtime.mjs';

const assetFolder = 'field-lab';
const generatorScript = fileURLToPath(new URL('./build_field_lab_replays.py', import.meta.url));
const replayTemplate = fileURLToPath(new URL('../../templates/concept-replay/index.html', import.meta.url));

function run(command, args, {cwd, env} = {}) {
  return execFileSync(command, args, {
    cwd,
    env: env || process.env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 180000,
    maxBuffer: 8 * 1024 * 1024,
  }).trim();
}

export async function assertKernelSource(source) {
  if (!source) throw Error('Supply --kernel-source for the public 3D Field Lab.');
  const required = [
    path.join(source, 'frc_design_kernel', 'trials', 'concept_mujoco.py'),
    path.join(source, 'game_model', 'referee.py'),
    path.join(source, 'LICENSE'),
  ];
  for (const file of required) {
    try {
      await access(file);
    } catch {
      throw Error('The kernel source checkout must contain frc_design_kernel/trials/concept_mujoco.py, game_model/referee.py and LICENSE.');
    }
  }
}

export async function renderFieldLabPage({revision, standaloneTemplate} = {}) {
  const tpl = standaloneTemplate ?? await readFile(replayTemplate, 'utf8');
  const mainMatch = tpl.match(/<main[^>]*>([\s\S]*?)<\/main>/);
  if (!mainMatch) throw Error('Expected <main> inside templates/concept-replay/index.html.');
  const scopeIdx = mainMatch[1].indexOf('<p id="scope"');
  if (scopeIdx < 0) throw Error('Expected #scope inside templates/concept-replay/index.html.');
  const mainBody = mainMatch[1].slice(scopeIdx).trim();
  const picker = `<div class="heading">
      <div>
        <p class="eyebrow" id="season-eyebrow">Public 3D rehearsal · Synthetic corridor arena</p>
        <h2>Inspect 3D physics, AI &amp; referee receipts</h2>
      </div>
      <label class="case-picker">Recorded run
        <select id="run"></select>
      </label>
    </div>`;
  const provenance = revision
    ? `<p class="replay-provenance">Solved live in 3D MuJoCo with <a href="https://github.com/ehartye/frc-design-kernel/tree/${revision}">frc-design-kernel</a> (<a href="./${assetFolder}/KERNEL-LICENSE.txt">MIT notice</a>). All four runs use an invented, season-neutral corridor arena.</p>`
    : '';
  return `<!doctype html>
<html lang="en">
<head>
  <title>3D Field Lab</title>
  <link rel="stylesheet" href="./${assetFolder}/replay.css">
  <script src="./${assetFolder}/replay.js" defer></script>
</head>
<body>
<header>
  <p class="eyebrow">Conceptual design &amp; strategy</p>
  <h1>3D Field Lab</h1>
  <p class="lead">Compare four continuous 3D MuJoCo matches on a season-neutral corridor arena: baseline cyclers, choke-point defense, erratic partner faults with a native height foul, and an AST-sandboxed custom behavior with official referee receipts.</p>
</header>
<main>
  <div class="replay-shell">
    ${picker}
    ${mainBody}
    ${provenance}
  </div>
</main>
</body>
</html>
`;
}

export function checkedRevision(checkout, expected = pinnedKernelRevision, label = 'kernel') {
  const revision = run('git', ['rev-parse', 'HEAD'], {cwd: checkout});
  if (revision !== expected || run('git', ['status', '--short'], {cwd: checkout})) {
    throw Error(`Use a clean ${label} checkout at ${expected} for the public 3D Field Lab.`);
  }
  return revision;
}

export async function buildPractice(output, {source, python = process.env.PYTHON ?? 'python', seconds, allowUnpinned = false} = {}) {
  await assertKernelSource(source);
  if (!validGameNode()) throw Error('The public 3D Field Lab build needs Node 22+.');
  const version = run(python, ['-I', '-B', '-c', 'import sys; print(sys.version.split()[0])']);
  if (!validGamePython(version)) throw Error('The public 3D Field Lab build needs Python 3.14 or later.');

  const revision = allowUnpinned
    ? run('git', ['rev-parse', 'HEAD'], {cwd: source})
    : checkedRevision(source, pinnedKernelRevision, 'kernel');

  const release = path.join(output, assetFolder);
  await mkdir(release, {recursive: true});
  const pyPath = [source, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
  const args = ['-B', generatorScript, '--out', release];
  if (seconds != null) args.push('--seconds', String(seconds));
  const raw = run(python, args, {
    cwd: path.dirname(generatorScript),
    env: {...process.env, PYTHONPATH: pyPath},
  });
  await copyFile(path.join(source, 'LICENSE'), path.join(release, 'KERNEL-LICENSE.txt'));
  const html = await renderFieldLabPage({revision});
  await writeFile(path.join(output, 'field-lab.html'), html);
  return JSON.parse(raw);
}
