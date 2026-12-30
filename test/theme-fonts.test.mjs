/**
 * @lane scheduled
 * @subject scripts/launch-training.mjs
 * @subject scripts/workflow-frame.mjs
 * @subject templates/training/content.html
 * @subject templates/workflow-guide/frame.html
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHighlights } from '../scripts/robot-highlights.mjs';
import { browser, probePage } from './headless-browser.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fonts = path.join(root, 'templates', 'preliminary-review-fonts');
const woff2 = readdirSync(fonts).filter(n => n.endsWith('.woff2'));

// Read the computed families and the faces the page actually loaded; document.fonts.check() alone proves nothing.
const fontProbe = selectors => `const out={loaded:[...document.fonts].filter(f=>f.status==='loaded').map(f=>f.family.replace(/"/g,'')+' '+f.weight),families:{}};
 for(const s of ${JSON.stringify(selectors)}){const el=document.querySelector(s);out.families[s]=el?getComputedStyle(el).fontFamily:null}
 return out;`;
const renderedFonts = (folder, page, selectors) => probePage(folder, page, fontProbe(selectors));

function assertThemed(result, display, body) {
  const loaded = result.loaded.join(', ');
  if (display) {
    assert.match(result.families[display], /^"?Barlow Condensed/, display + ' uses Barlow Condensed');
    assert.ok(result.loaded.some(f => f.startsWith('Barlow Condensed')), 'a Barlow Condensed face loaded: ' + loaded);
  }
  assert.match(result.families[body], /^"?Source Sans 3/, body + ' uses Source Sans 3');
  assert.ok(result.loaded.some(f => f.startsWith('Source Sans 3')), 'a Source Sans 3 face loaded: ' + loaded);
}

/** Every embedded face decodes to a bundled file, byte for byte, and the OFL notices travel with the page. */
function assertEmbedded(html, families = ['Barlow Condensed', 'Source Sans 3']) {
  const faces = [...html.matchAll(/url\("data:font\/woff2;base64,([A-Za-z0-9+/=]+)"\)/g)].map(m => Buffer.from(m[1], 'base64'));
  const wanted = woff2.filter(n => families.some(f => n.startsWith(f.toLowerCase().replace(/ /g, '-'))));
  assert.equal(faces.length, wanted.length, 'each used bundled face is embedded once');
  for (const name of wanted) assert.ok(faces.some(f => f.equals(readFileSync(path.join(fonts, name)))), name + ' embedded unmodified');
  assert.match(html, /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(html, /Copyright 2017 The Barlow Project Authors/);
  assert.match(html, /Copyright 2010-2020 Adobe/);
}

test('robot highlights embed the bundled OFL theme fonts', async t => {
  const out = mkdtempSync(path.join(tmpdir(), 'theme-fonts-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  await buildHighlights(path.join(root, 'examples/highlights/project.json'), path.join(out, 'robot'));
  assertEmbedded(readFileSync(path.join(out, 'robot', 'index.html'), 'utf8'), ['Source Sans 3']);
  const guide = path.join(out, 'guide');
  const built = spawnSync(process.execPath, [path.join(root, '.github/pages/build.mjs'), guide, '--guide-only'], { encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  const exercises=readFileSync(path.join(guide, 'exercises.html'), 'utf8');
  assert.match(exercises,/href="field-lab.html".*Open Field Lab/);
  assert.doesNotMatch(exercises,/id="fieldModel"|id="pitch"/);
  for (const name of woff2) assert.ok(readFileSync(path.join(guide, 'fonts', name)).equals(readFileSync(path.join(fonts, name))));
  for (const name of ['OFL-BarlowCondensed.txt', 'OFL-SourceSans3.txt', 'NOTICE.md', 'fonts.css']) assert.ok(existsSync(path.join(guide, 'fonts', name)), name);
  assert.match(readFileSync(path.join(guide, 'site.css'), 'utf8'), /^@import url\("fonts\/fonts.css"\);/);
  const mainPages = ['index.html', 'training.html', 'field-lab.html', 'exercises.html', 'reference.html'];
  for (const page of [...mainPages, 'role-design.html', 'alliance-completion.html', 'robot/index.html', 'stroke/index.html']) {
    const html = readFileSync(path.join(guide, page), 'utf8');
    const prefix = page.includes('/') ? '../' : './';
    const nav = html.match(/<nav class="site-nav" aria-label="Main">([\s\S]*?)<\/nav>/)?.[1];
    assert.ok(nav, page + ' has the shared navigation');
    assert.ok(html.includes('href="' + prefix + 'site.css"'), page + ' uses the shared stylesheet');
    assert.ok(html.includes('class="site-footer"'), page + ' has the shared footer');
    assert.ok(html.includes('href="#main"') && html.includes('id="main"'), page + ' has a skip link target');
    for (const target of mainPages) {
      const expected = 'href="' + prefix + target + '"' + (target === page ? ' aria-current="page"' : '') + '>';
      assert.ok(nav.includes(expected), page + ' navigation to ' + target);
    }
  }
  const launched = spawnSync(process.execPath, [path.join(root, 'scripts/launch-training.mjs'), '--no-open'], {
    encoding: 'utf8', env: {...process.env, TMPDIR: out, TEMP: out, TMP: out},
  });
  assert.equal(launched.status, 0, launched.stderr);
  const {lesson, entry, opened} = JSON.parse(launched.stdout);
  assert.equal(lesson, 'robot-code');
  assert.equal(opened, false);
  const workshop = filename => readFileSync(filename, 'utf8').match(/<main id="main" class="training"[\s\S]*<\/main>/)?.[0];
  const local = workshop(entry);
  assert.ok(local, 'local launch has the workshop');
  assert.equal(local, workshop(path.join(guide, 'training.html')), 'Pages and local launch use the same workshop');
  for (const file of ['training.js', 'training.css']) {
    assert.equal(readFileSync(path.join(path.dirname(entry), file), 'utf8'), readFileSync(path.join(guide, file), 'utf8'));
  }
  const downloads = [...local.matchAll(/href="data:text\/plain;charset=utf-8;base64,([^"]+)" download="([^"]+)"/g)];
  assert.deepEqual(downloads.map(([, , name]) => name), ['OutputLimit.java', 'OutputLimitTest.java']);
  for (const [, payload, name] of downloads) {
    assert.ok(Buffer.from(payload, 'base64').equals(readFileSync(path.join(root, 'templates/training/java', name))));
  }
});

test('public 3D Field Lab validates the kernel source and renders relative replay assets', async t => {
  const {assertKernelSource, checkedRevision, renderFieldLabPage}=await import('../.github/pages/practice.mjs');
  const {pinnedKernelRevision}=await import('../scripts/game-runtime.mjs');
  const source=mkdtempSync(path.join(tmpdir(),'kernel-source-check-'));
  t.after(()=>rmSync(source,{recursive:true,force:true}));
  await assert.rejects(()=>assertKernelSource(source),/concept_mujoco\.py/);
  spawnSync('git',['init','-q',source],{encoding:'utf8'});
  spawnSync('git',['-C',source,'config','user.email','fixture@example.invalid'],{encoding:'utf8'});
  spawnSync('git',['-C',source,'config','user.name','Fixture'],{encoding:'utf8'});
  writeFileSync(path.join(source,'LICENSE'),'MIT\n');
  spawnSync('git',['-C',source,'add','LICENSE'],{encoding:'utf8'});
  spawnSync('git',['-C',source,'commit','-qm','fixture'],{encoding:'utf8'});
  assert.throws(()=>checkedRevision(source,pinnedKernelRevision,'kernel'),new RegExp(`Use a clean kernel checkout at ${pinnedKernelRevision}`));
  const head=spawnSync('git',['-C',source,'rev-parse','HEAD'],{encoding:'utf8'}).stdout.trim();
  assert.equal(checkedRevision(source,head,'kernel'),head);
  writeFileSync(path.join(source,'dirty.txt'),'dirty\n');
  assert.throws(()=>checkedRevision(source,head,'kernel'),new RegExp(`Use a clean kernel checkout at ${head}`));
  const html=await renderFieldLabPage({revision:'abc1234'});
  assert.match(html,/href="\.\/field-lab\/replay\.css"/);
  assert.match(html,/src="\.\/field-lab\/replay\.js"/);
  assert.match(html,/<header>[\s\S]*<h1>3D Field Lab<\/h1>[\s\S]*<\/header>\s*<main>[\s\S]*id="scope"[\s\S]*id="field"[\s\S]*id="play"[\s\S]*id="timeline"[\s\S]*id="referee-panel"[\s\S]*<\/main>/);
});

test('themed pages render Barlow Condensed and Source Sans 3 from loaded faces', {skip: !browser() && 'No Chrome or Edge found; set CHROME_PATH'}, async t => {
  const out = mkdtempSync(path.join(tmpdir(), 'theme-render-'));
  t.after(() => rmSync(out, { recursive: true, force: true, maxRetries: 3 }));
  await buildHighlights(path.join(root, 'examples/highlights/project.json'), path.join(out, 'robot'));
  assertThemed(await renderedFonts(path.join(out, 'robot'), 'index.html', ['body']), null, 'body');
  const guide = path.join(out, 'guide');
  const built = spawnSync(process.execPath, [path.join(root, '.github/pages/build.mjs'), guide, '--guide-only'], { encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  assertThemed(await renderedFonts(guide, 'index.html', ['h1', 'body']), 'h1', 'body');
});
