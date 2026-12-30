/**
 * @lane merge
 * @subject scripts/brand-mark.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {BRAND_ICON, BRAND_MARK} from '../scripts/brand-mark.mjs';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const header = ['templates/concept-replay/index.html', 'templates/workflow-guide/frame.html'];
const icon = [...header, 'templates/preliminary-review-index.html', 'templates/preliminary-review/review.html'];
const missing = (html, part) => !html.includes(part);

// Catches a page template left with an old or blank logo when the mark in scripts/brand-mark.mjs changes.
test('every page template carries the current mark and tab icon', () => {
  assert.deepEqual(header.filter(file => missing(read(file), BRAND_MARK)), []);
  assert.deepEqual(icon.filter(file => missing(read(file), BRAND_ICON)), []);
  assert.equal(missing(read(header[0]).replace(BRAND_ICON, '<link rel="icon" href="data:,">'), BRAND_ICON), true);
});
