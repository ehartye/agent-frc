// A stand-in for the layout check at the stage gate, for tests of the staging commands on invented releases that hold
// no solid to check. It returns the published receipt of the release as a physics-only rerun would: the gate then
// finds the check reproduced. Tests of the gate itself use the real check or a stand-in that fails.
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';

export default function reproduces({project, plan}) {
  const relDir = !plan || path.dirname(plan) === '.' ? project : path.resolve(project, path.dirname(plan));
  const root = path.dirname(path.dirname(path.dirname(path.dirname(relDir))));
  const id = path.basename(relDir), phase = path.basename(path.dirname(path.dirname(relDir)));
  const dir = path.join(root, 'docs', phase, phase === 'detailed-design' ? 'designs' : 'releases', id);
  const verdictPath = path.join(dir, 'layout-verdict.json');
  if (existsSync(verdictPath)) return JSON.parse(readFileSync(verdictPath, 'utf8'));
  return {...JSON.parse(readFileSync(path.join(dir, 'receipt.json'), 'utf8')), physicsOnly: true};
}
