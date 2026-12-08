/** @lane merge */
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {checkVersionPins} from '../scripts/check-version-pins.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ACT_A = '1111111111111111111111111111111111111111';
const ACT_B = '2222222222222222222222222222222222222222';
const SHA256_OK = 'c'.repeat(64);

function makeFixture(t, overrides = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'agent-frc-pins-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const files = {
    'plugin.json': JSON.stringify({name: 'agent-frc', version: '1.2.3'}),
    'package.json': JSON.stringify({name: 'agent-frc', version: '1.2.3'}),
    '.claude-plugin/plugin.json': JSON.stringify({name: 'agent-frc', version: '1.2.3'}),
    '.codex-plugin/plugin.json': JSON.stringify({name: 'agent-frc', version: '1.2.3'}),
    '.claude-plugin/marketplace.json': JSON.stringify({name: 'agent-frc-marketplace', plugins: [{name: 'agent-frc'}]}),
    '.agents/plugins/marketplace.json': JSON.stringify({name: 'agent-frc-marketplace', plugins: [{name: 'agent-frc'}]}),
    'scripts/game-runtime.mjs': [
      `export const kernelRepository = 'https://github.com/ehartye/frc-design-kernel.git';`,
      `export const pinnedKernelRevision = '${SHA_A}';`,
      `export const supportedKernelFormats = Object.freeze({model: 33, answers: 3});`,
    ].join('\n') + '\n',
    'scripts/kernel_layout/inputs.py': `INSTALL = "pip install --upgrade git+https://github.com/ehartye/frc-design-kernel@${SHA_A}"\n`,
    '.github/workflows/ci.yml': [
      'jobs:',
      '  check:',
      '    steps:',
      `      - uses: actions/checkout@${ACT_A}`,
      `      - uses: actions/setup-python@${ACT_A}`,
      '        with:',
      "          python-version: '3.14'",
      '      - run: python -m pip install Pillow==11.3.0 numpy==2.5.3',
      `      - run: python -m pip install "git+https://github.com/ehartye/frc-design-kernel@${SHA_A}"`,
      '      - name: Tool',
      '        env:',
      `          ARCHIVE_SHA256: ${SHA256_OK}`,
      '        run: echo ok',
      `      - uses: actions/checkout@${ACT_A}`,
      '        with:',
      '          repository: ehartye/frc-design-kernel',
      `          ref: ${SHA_A}`,
    ].join('\n') + '\n',
    'templates/project-ci/ci.yml': [
      'jobs:',
      '  check:',
      '    steps:',
      `      - uses: actions/checkout@${ACT_A}`,
    ].join('\n') + '\n',
    ...overrides,
  };
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), {recursive: true});
    writeFileSync(full, content, 'utf8');
  }
  return root;
}

test('checkVersionPins passes on the real repository with zero pin issues', () => {
  const result = checkVersionPins(REPO);
  assert.deepEqual(result.issues, []);
  assert.match(result.pinnedKernelRevision, /^[a-f0-9]{40}$/);
  assert.ok(result.kernelRefsChecked >= 3);
  assert.ok(result.actionsChecked >= 4);
  assert.ok(result.pipPackagesChecked >= 3);
});

test('checkVersionPins catches manifest skew, kernel pin mismatch, and unpinned workflow refs', t => {
  // Control 1: manifest version mismatch
  const r1 = makeFixture(t, {'package.json': JSON.stringify({name: 'agent-frc', version: '1.2.2'})});
  assert.ok(checkVersionPins(r1).issues.some(i => i.code === 'version-pin-mismatch'));

  // Control 2: stale kernel SHA in scripts/kernel_layout/inputs.py
  const r2 = makeFixture(t, {
    'scripts/kernel_layout/inputs.py': `INSTALL = "pip install --upgrade git+https://github.com/ehartye/frc-design-kernel@${SHA_B}"\n`,
  });
  assert.ok(checkVersionPins(r2).issues.some(i => i.code === 'kernel-pin-mismatch' && i.path.startsWith('scripts/kernel_layout/inputs.py:')));

  // Control 3: unpinned kernel install URL and mismatched git fetch SHA in workflow
  const r3 = makeFixture(t, {
    '.github/workflows/ci.yml': `steps:\n  - run: python -m pip install "git+https://github.com/ehartye/frc-design-kernel"\n  - run: git fetch --depth=1 https://github.com/ehartye/frc-design-kernel.git ${SHA_B}\n`,
  });
  const c3 = checkVersionPins(r3).issues.map(i => i.code);
  assert.ok(c3.includes('unpinned-kernel-ref'));
  assert.ok(c3.includes('kernel-pin-mismatch'));

  // Control 4: unpinned GitHub Action tag and cross-file action drift
  const r4 = makeFixture(t, {
    '.github/workflows/ci.yml': `steps:\n  - uses: actions/checkout@v7\n  - uses: actions/setup-node@${ACT_B}\n`,
    'templates/project-ci/ci.yml': `steps:\n  - uses: actions/setup-node@${ACT_A}\n`,
  });
  const c4 = checkVersionPins(r4).issues.map(i => i.code);
  assert.ok(c4.includes('unpinned-action'));
  assert.ok(c4.includes('action-pin-drift'));

  // Control 5: unpinned pip package, pip drift, unsupported Python < 3.14, and bad archive SHA
  const r5 = makeFixture(t, {
    '.github/workflows/ci.yml': [
      'steps:',
      "  - python-version: '3.13'",
      '  - run: python -m pip install Pillow numpy==2.5.3',
      '  - run: python -m pip install numpy==2.5.2',
      '  - env:',
      '      ARCHIVE_SHA256: not-a-sha',
    ].join('\n') + '\n',
  });
  const c5 = checkVersionPins(r5).issues.map(i => i.code);
  assert.ok(c5.includes('unsupported-python-pin'));
  assert.ok(c5.includes('unpinned-pip-dependency'));
  assert.ok(c5.includes('pip-pin-drift'));
  assert.ok(c5.includes('invalid-archive-sha256'));
});

test('checkVersionPins --release catches stale prepared runtime and broken Python kernel imports', t => {
  const py = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const root = makeFixture(t, {
    'scripts/bad_import.py': 'def run():\n    from game_model.nonexistent_submod import MissingSymbol\n',
  });
  const res = checkVersionPins(root, {
    release: true,
    execGit: () => '',
    runtimeResolver: () => ({
      python: py,
      provenance: {revision: SHA_B, modelVersion: 32, answersVersion: 3},
    }),
  });
  const codes = res.issues.map(i => i.code);
  assert.ok(codes.includes('stale-kernel-runtime'), `expected stale-kernel-runtime in ${codes}`);
  assert.ok(codes.includes('kernel-format-mismatch'), `expected kernel-format-mismatch in ${codes}`);
  assert.ok(codes.includes('broken-kernel-import'), `expected broken-kernel-import in ${codes}`);
});
