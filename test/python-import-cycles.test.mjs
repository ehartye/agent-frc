/**
 * @lane edit
 * @subject scripts/evidence_io.py
 * @subject scripts/solid_primitives.py
 * @subject scripts/kinematic_math.py
 * @subject scripts/stock_section_measure.py
 * @subject scripts/mechanical_readiness.py
 */
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const SCRIPTS_DIR = fileURLToPath(new URL('../scripts', import.meta.url));
const PYTHON_CANDIDATES = process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];

function findPython() {
  for (const bin of PYTHON_CANDIDATES) {
    const res = spawnSync(bin, ['--version'], {encoding: 'utf8'});
    if (res.status === 0) return bin;
  }
  throw new Error('No Python interpreter found');
}

const FIND_CYCLES_PY = `
import ast, collections, json, pathlib, sys

root = pathlib.Path(sys.argv[1])
py_files = sorted(root.glob("*.py"))
names = {p.stem for p in py_files}
edges = collections.defaultdict(set)
for p in py_files:
    tree = ast.parse(p.read_text(encoding="utf-8-sig"), filename=str(p))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                top = alias.name.split(".")[0]
                if top in names and top != p.stem:
                    edges[p.stem].add(top)
        elif isinstance(node, ast.ImportFrom):
            if node.module and node.level == 0:
                top = node.module.split(".")[0]
                if top in names and top != p.stem:
                    edges[p.stem].add(top)

index = [0]
indices, low, stack, on_stack, sccs = {}, {}, [], set(), []
def strong(v):
    indices[v] = low[v] = index[0]
    index[0] += 1
    stack.append(v)
    on_stack.add(v)
    for w in sorted(edges.get(v, ())):
        if w not in indices:
            strong(w)
            low[v] = min(low[v], low[w])
        elif w in on_stack:
            low[v] = min(low[v], indices[w])
    if low[v] == indices[v]:
        comp = []
        while True:
            w = stack.pop()
            on_stack.remove(w)
            comp.append(w)
            if w == v:
                break
        if len(comp) > 1:
            sccs.append(sorted(comp))

for n in sorted(names):
    if n not in indices:
        strong(n)
print(json.dumps({"count": len(py_files), "sccs": sccs}))
`;

function detectCycles(dir) {
  const py = findPython();
  const res = spawnSync(py, ['-c', FIND_CYCLES_PY, dir], {encoding: 'utf8'});
  assert.equal(res.status, 0, `Cycle scanner failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

test('AST cycle scanner detects mutual imports across scripts (negative control)', () => {
  // Failure caught: a regression in the SCC cycle detector that misses mutual or transitive cycles.
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'py-scc-ctrl-'));
  try {
    writeFileSync(path.join(tmp, 'mod_a.py'), 'def f():\n    import mod_b\n');
    writeFileSync(path.join(tmp, 'mod_b.py'), 'from mod_c import g\n');
    writeFileSync(path.join(tmp, 'mod_c.py'), 'from mod_a import f\n');
    writeFileSync(path.join(tmp, 'leaf.py'), 'VALUE = 1\n');
    const found = detectCycles(tmp);
    assert.deepEqual(found.sccs, [['mod_a', 'mod_b', 'mod_c']]);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

test('scripts/*.py has zero Python SCC mutual-import cycles', () => {
  // Failure caught: a new mutual import cycle (including function-local imports) across scripts/*.py.
  const found = detectCycles(SCRIPTS_DIR);
  assert.ok(found.count > 50, `Expected >50 scripts, got ${found.count}`);
  assert.deepEqual(found.sccs, [], `Found mutual-import cycles: ${JSON.stringify(found.sccs)}`);
});
