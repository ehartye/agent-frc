/** @lane merge
 * @subject scripts/showcase-serve.mjs templates/project-ci/scan.mjs
 */
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import os, {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {createShowcaseServer, formatServerUrls, resolveFieldCacheDir} from '../scripts/showcase-serve.mjs';
import {readGlbHeader, scanBinaryGlb, scanTree} from '../templates/project-ci/scan.mjs';

const scanScript = fileURLToPath(new URL('../templates/project-ci/scan.mjs', import.meta.url));
const serveScript = fileURLToPath(new URL('../scripts/showcase-serve.mjs', import.meta.url));

function makeGlb(jsonObj, binPayload = Buffer.from([0, 1, 2, 3])) {
  let jsonBuf = Buffer.from(JSON.stringify(jsonObj), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);

  let binBuf = Buffer.from(binPayload);
  const binPad = (4 - (binBuf.length % 4)) % 4;
  if (binPad) binBuf = Buffer.concat([binBuf, Buffer.alloc(binPad, 0x00)]);

  const totalLen = 12 + 8 + jsonBuf.length + 8 + binBuf.length;
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 4, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);

  const jsonChunkHdr = Buffer.alloc(8);
  jsonChunkHdr.writeUInt32LE(jsonBuf.length, 0);
  jsonChunkHdr.writeUInt32LE(0x4E4F534A, 4);

  const binChunkHdr = Buffer.alloc(8);
  binChunkHdr.writeUInt32LE(binBuf.length, 0);
  binChunkHdr.writeUInt32LE(0x004E4942, 4);

  return Buffer.concat([header, jsonChunkHdr, jsonBuf, binChunkHdr, binBuf]);
}

function request(port, method, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({host: '127.0.0.1', port, method, path: reqPath}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

function repository(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'hydrated-scan-'));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), {recursive: true});
    writeFileSync(path.join(root, name), body);
  }
  const git = (...args) => execFileSync('git', ['-C', root, ...args], {stdio: 'ignore'});
  git('init', '-q');
  git('add', '-A');
  return root;
}

test('showcase-serve streams GET and HEAD /__field-cache/<64-hex>/viewer-field.glb, logs hint on 404, and rejects traversal/bad hex with 403', async t => {
  const work = mkdtempSync(path.join(tmpdir(), 'showcase-serve-'));
  t.after(() => rmSync(work, {recursive: true, force: true}));

  const siteDir = path.join(work, 'site');
  const cacheDir = path.join(work, 'field-cache');
  const validSha = 'a'.repeat(64);
  const missingSha = 'b'.repeat(64);
  const glbBytes = makeGlb({asset: {version: '2.0', extras: {redistributable: false}}});

  mkdirSync(siteDir, {recursive: true});
  writeFileSync(path.join(siteDir, 'index.html'), '<!doctype html><title>Test</title>');
  mkdirSync(path.join(cacheDir, validSha), {recursive: true});
  writeFileSync(path.join(cacheDir, validSha, 'viewer-field.glb'), glbBytes);
  writeFileSync(path.join(cacheDir, 'secret.txt'), 'private');

  const logs = [];
  const server = createShowcaseServer(siteDir, {
    fieldCacheDir: cacheDir,
    log: msg => logs.push(msg),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const {port} = server.address();

  // GET valid cached GLB
  const getOk = await request(port, 'GET', `/__field-cache/${validSha}/viewer-field.glb`);
  assert.equal(getOk.status, 200);
  assert.equal(getOk.headers['content-type'], 'model/gltf-binary');
  assert.equal(Number(getOk.headers['content-length']), glbBytes.length);
  assert.equal(getOk.headers['cache-control'], 'public, max-age=3600');
  assert.deepEqual(getOk.body, glbBytes);

  // HEAD valid cached GLB
  const headOk = await request(port, 'HEAD', `/__field-cache/${validSha}/viewer-field.glb`);
  assert.equal(headOk.status, 200);
  assert.equal(headOk.headers['content-type'], 'model/gltf-binary');
  assert.equal(Number(headOk.headers['content-length']), glbBytes.length);
  assert.equal(headOk.body.length, 0);

  // HEAD normal static file
  const headStatic = await request(port, 'HEAD', '/index.html');
  assert.equal(headStatic.status, 200);
  assert.equal(headStatic.body.length, 0);

  // 404 when uncached, logging hint once per sha
  const miss1 = await request(port, 'GET', `/__field-cache/${missingSha}/viewer-field.glb`);
  const miss2 = await request(port, 'HEAD', `/__field-cache/${missingSha}/viewer-field.glb`);
  assert.equal(miss1.status, 404);
  assert.equal(miss2.status, 404);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /field:hydrate/);
  assert.match(logs[0], new RegExp(missingSha.slice(0, 12)));

  // 403 on traversal, invalid hex, uppercase hex, or wrong filename
  for (const badPath of [
    '/__field-cache/../secret.txt',
    '/__field-cache/%2e%2e/secret.txt',
    '/__field-cache/not-a-hex/viewer-field.glb',
    `/__field-cache/${'A'.repeat(64)}/viewer-field.glb`,
    `/__field-cache/${validSha}/other.glb`,
    `/__field-cache/${'a'.repeat(63)}/viewer-field.glb`,
  ]) {
    const res = await request(port, 'GET', badPath);
    assert.equal(res.status, 403, `expected 403 for ${badPath}, got ${res.status}`);
  }
});

test('formatServerUrls reports bound host without 127.0.0.1 and filters VPN/ICS from wildcard LAN URLs', () => {
  const bound = formatServerUrls('192.168.1.93', 8080);
  assert.ok(bound.lines.some(line => line.includes('http://192.168.1.93:8080/')));
  assert.ok(!bound.lines.some(line => line.includes('127.0.0.1')));

  const mockIfaces = {
    lo: [{family: 'IPv4', internal: true, address: '127.0.0.1'}],
    tailscale: [{family: 'IPv4', internal: false, address: '100.64.12.34'}],
    vpn2: [{family: 'IPv4', internal: false, address: '100.120.5.6'}],
    hotspot: [{family: 'IPv4', internal: false, address: '192.168.137.1'}],
    wifi: [
      {family: 'IPv4', internal: false, address: '192.168.1.93'},
      {family: 'IPv6', internal: false, address: 'fe80::1'},
    ],
    corp: [{family: 'IPv4', internal: false, address: '10.0.5.12'}],
    lab: [{family: 'IPv4', internal: false, address: '172.16.4.8'}],
    publicWan: [{family: 'IPv4', internal: false, address: '198.51.100.7'}],
  };
  const wild = formatServerUrls('0.0.0.0', 8080, mockIfaces);
  assert.ok(wild.lines.some(line => line.includes('Local: http://127.0.0.1:8080/')));
  assert.deepEqual(wild.lan, ['192.168.1.93', '10.0.5.12', '172.16.4.8']);
  for (const ip of ['192.168.1.93', '10.0.5.12', '172.16.4.8']) {
    assert.ok(wild.lines.some(line => line.includes(`LAN:   http://${ip}:8080/`)));
  }
  for (const excluded of ['100.64.12.34', '100.120.5.6', '192.168.137.1', '198.51.100.7']) {
    assert.ok(!wild.lines.some(line => line.includes(excluded)), `should exclude ${excluded}`);
  }

  // Help mentions --lan and --field-cache
  const help = spawnSync(process.execPath, [serveScript, '--help'], {encoding: 'utf8'});
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--lan/);
  assert.match(help.stdout, /--field-cache/);
});

test('scanTree flags non-redistributable GLB, OBJ, and field-visual-assets manifest while allowing first-party robot GLB', t => {
  const nonRedistGlb = makeGlb({asset: {version: '2.0', extras: {redistributable: false}}});
  const robotGlb = makeGlb({asset: {version: '2.0', generator: 'cad-export'}});
  const nonRedistObj = '# redistributable: false\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
  const normalObj = '# first-party robot bracket\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
  const nonRedistManifest = JSON.stringify({
    schema: 'example-field-visual-assets@1',
    redistributable: false,
    items: [],
  }, null, 2);

  // Direct scanBinaryGlb checks
  assert.equal(scanBinaryGlb(nonRedistGlb).length, 1);
  assert.equal(scanBinaryGlb(nonRedistGlb)[0].kind, 'non-redistributable-cad');
  assert.deepEqual(scanBinaryGlb(robotGlb), []);

  const root = repository({
    'assets/field.glb': nonRedistGlb,
    'assets/robot.glb': robotGlb,
    'assets/field.obj': nonRedistObj,
    'assets/bracket.obj': normalObj,
    'assets/manifest.json': nonRedistManifest,
  });
  t.after(() => rmSync(root, {recursive: true, force: true}));

  const result = scanTree(root);
  assert.deepEqual(
    result.findings.map(f => [f.file, f.kind]),
    [
      ['assets/field.glb', 'non-redistributable-cad'],
      ['assets/field.obj', 'non-redistributable-cad'],
      ['assets/manifest.json', 'non-redistributable-cad'],
    ],
  );
  assert.equal(result.skippedBinary, 2);

  // Clean repo with only a first-party robot GLB passes with 0 findings
  const cleanRoot = repository({
    'assets/robot.glb': robotGlb,
    'assets/bracket.obj': normalObj,
  });
  t.after(() => rmSync(cleanRoot, {recursive: true, force: true}));
  const cleanResult = scanTree(cleanRoot);
  assert.deepEqual(cleanResult.findings, []);
  assert.equal(cleanResult.skippedBinary, 1);

  // GitHub Actions annotation uses non-redistributable-cad message (not credential message)
  const run = spawnSync(process.execPath, [scanScript, root], {
    encoding: 'utf8',
    env: {...process.env, GITHUB_ACTIONS: 'true'},
  });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /::error file=assets\/field\.glb,line=1,title=non-redistributable-cad::/);
  assert.doesNotMatch(run.stdout, /credential and rotate it/);
});

test('resolveFieldCacheDir trims FRC_FIELD_CACHE and falls back to default when whitespace-only', () => {
  const defaultDir = path.resolve(os.homedir(), '.cache', 'frc-design-kernel', 'field-cache');
  assert.equal(resolveFieldCacheDir(undefined, {FRC_FIELD_CACHE: '   \t\n '}), defaultDir);
  assert.equal(resolveFieldCacheDir('   ', {FRC_FIELD_CACHE: '  '}), defaultDir);
  assert.equal(
    resolveFieldCacheDir(undefined, {FRC_FIELD_CACHE: '  custom-cache-dir  '}),
    path.resolve('custom-cache-dir'),
  );
});

test('readGlbHeader reads only header + JSON chunk on large GLB files', t => {
  const work = mkdtempSync(path.join(tmpdir(), 'glb-header-'));
  t.after(() => rmSync(work, {recursive: true, force: true}));

  const largeBin = Buffer.alloc(2 * 1024 * 1024, 0x55);
  const largeGlb = makeGlb({asset: {version: '2.0', extras: {redistributable: false}}}, largeBin);
  const glbPath = path.join(work, 'large-field.glb');
  writeFileSync(glbPath, largeGlb);

  const headerBuf = readGlbHeader(glbPath);
  const jsonLen = largeGlb.readUInt32LE(12);
  assert.equal(headerBuf.length, 20 + jsonLen);
  assert.ok(headerBuf.length < 1024, 'should not read the 2 MB BIN payload');
  assert.equal(scanBinaryGlb(headerBuf).length, 1);
  assert.equal(scanBinaryGlb(headerBuf)[0].kind, 'non-redistributable-cad');

  const scanRes = scanTree(work);
  assert.deepEqual(
    scanRes.findings.map(f => [f.file, f.kind]),
    [['large-field.glb', 'non-redistributable-cad']],
  );
  assert.equal(scanRes.skippedBinary, 1);
});

test('showcase-serve gzips large JSON with X-Raw-Content-Length when client accepts gzip and leaves plain requests uncompressed', async t => {
  const {gunzipSync} = await import('node:zlib');
  const work = mkdtempSync(path.join(tmpdir(), 'showcase-gzip-'));
  t.after(() => rmSync(work, {recursive: true, force: true}));

  const payload = JSON.stringify({frames: Array.from({length: 400}, (_, i) => ({t: i * 0.1, x: i}))});
  const rawBytes = Buffer.from(payload, 'utf8');
  assert.ok(rawBytes.length >= 4096);
  writeFileSync(path.join(work, 'sample.trace.json'), rawBytes);

  const server = createShowcaseServer(work);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const {port} = server.address();

  const gzRes = await new Promise((resolve, reject) => {
    const req = http.request({host: '127.0.0.1', port, path: '/sample.trace.json', headers: {'Accept-Encoding': 'gzip'}}, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(gzRes.status, 200);
  assert.equal(gzRes.headers['content-encoding'], 'gzip');
  assert.equal(Number(gzRes.headers['x-raw-content-length']), rawBytes.length);
  assert.ok(gzRes.body.length < rawBytes.length, 'gzipped JSON payload must be smaller than raw bytes');
  assert.deepEqual(gunzipSync(gzRes.body), rawBytes);

  // Control: without Accept-Encoding: gzip, serves uncompressed with exact Content-Length
  const rawRes = await request(port, 'GET', '/sample.trace.json');
  assert.equal(rawRes.status, 200);
  assert.equal(rawRes.headers['content-encoding'], undefined);
  assert.equal(Number(rawRes.headers['content-length']), rawBytes.length);
  assert.deepEqual(rawRes.body, rawBytes);
});

test('showcase-serve gzips large .glb responses from /__field-cache and static dir when Accept-Encoding: gzip is sent', async t => {
  const {gunzipSync} = await import('node:zlib');
  const work = mkdtempSync(path.join(tmpdir(), 'showcase-glb-gzip-'));
  t.after(() => rmSync(work, {recursive: true, force: true}));

  const siteDir = path.join(work, 'site');
  const cacheDir = path.join(work, 'field-cache');
  const validSha = 'c'.repeat(64);
  const bigBin = Buffer.alloc(16384, 0x41);
  const largeGlb = makeGlb({asset: {version: '2.0'}}, bigBin);
  assert.ok(largeGlb.length >= 4096);

  mkdirSync(siteDir, {recursive: true});
  mkdirSync(path.join(cacheDir, validSha), {recursive: true});
  writeFileSync(path.join(cacheDir, validSha, 'viewer-field.glb'), largeGlb);
  writeFileSync(path.join(siteDir, 'model.glb'), largeGlb);

  const server = createShowcaseServer(siteDir, {fieldCacheDir: cacheDir});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const {port} = server.address();

  const getGz = reqPath => new Promise((resolve, reject) => {
    const req = http.request({host: '127.0.0.1', port, path: reqPath, headers: {'Accept-Encoding': 'gzip'}}, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}));
    });
    req.on('error', reject);
    req.end();
  });

  for (const reqPath of [`/__field-cache/${validSha}/viewer-field.glb`, '/model.glb']) {
    const gzRes = await getGz(reqPath);
    assert.equal(gzRes.status, 200);
    assert.equal(gzRes.headers['content-type'], 'model/gltf-binary');
    assert.equal(gzRes.headers['content-encoding'], 'gzip');
    assert.equal(gzRes.headers['vary'], 'Accept-Encoding');
    assert.equal(Number(gzRes.headers['x-raw-content-length']), largeGlb.length);
    assert.ok(gzRes.body.length < largeGlb.length, `${reqPath} gzipped body must be smaller than raw GLB`);
    assert.deepEqual(gunzipSync(gzRes.body), largeGlb);

    // Control: without Accept-Encoding: gzip, serves uncompressed
    const rawRes = await request(port, 'GET', reqPath);
    assert.equal(rawRes.status, 200);
    assert.equal(rawRes.headers['content-encoding'], undefined);
    assert.equal(Number(rawRes.headers['content-length']), largeGlb.length);
    assert.deepEqual(rawRes.body, largeGlb);
  }
});

test('showcase-serve streams .trace.json.gz raw without double-encoding and scanTree skips it as binary', async t => {
  // Catches double-gzipping or missing application/gzip MIME on pre-compressed .trace.json.gz files, or scanTree choking on .gz.
  const {gzipSync, gunzipSync} = await import('node:zlib');
  const work = mkdtempSync(path.join(tmpdir(), 'showcase-trace-gz-'));
  t.after(() => rmSync(work, {recursive: true, force: true}));

  const payload = JSON.stringify({frames: Array.from({length: 400}, (_, i) => ({t: i * 0.1, x: i}))});
  const rawBytes = Buffer.from(payload, 'utf8');
  const gzBytes = gzipSync(rawBytes, {level: 6});
  assert.ok(gzBytes.length > 0 && gzBytes[0] === 0x1f && gzBytes[1] === 0x8b);
  writeFileSync(path.join(work, 'sample.trace.json.gz'), gzBytes);
  writeFileSync(path.join(work, 'sample.trace.json'), rawBytes);

  const server = createShowcaseServer(work);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const {port} = server.address();

  const getWithGz = reqPath => new Promise((resolve, reject) => {
    const req = http.request({host: '127.0.0.1', port, path: reqPath, headers: {'Accept-Encoding': 'gzip'}}, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}));
    });
    req.on('error', reject);
    req.end();
  });

  const preGzRes = await getWithGz('/sample.trace.json.gz');
  assert.equal(preGzRes.status, 200);
  assert.equal(preGzRes.headers['content-type'], 'application/gzip');
  assert.equal(preGzRes.headers['content-encoding'], undefined, 'must NOT double-gzip .trace.json.gz');
  assert.equal(Number(preGzRes.headers['content-length']), gzBytes.length);
  assert.equal(preGzRes.headers['x-raw-content-length'], undefined);
  assert.deepEqual(preGzRes.body, gzBytes);
  assert.deepEqual(gunzipSync(preGzRes.body), rawBytes);

  // Negative control: plain .trace.json >= 4 KB IS compressed on the fly with Content-Encoding: gzip
  const plainRes = await getWithGz('/sample.trace.json');
  assert.equal(plainRes.status, 200);
  assert.equal(plainRes.headers['content-encoding'], 'gzip');
  assert.deepEqual(gunzipSync(plainRes.body), rawBytes);

  // scanTree cleanly skips .trace.json.gz as binary
  const scanRes = scanTree(work);
  assert.equal(scanRes.findings.length, 0);
  assert.equal(scanRes.skippedBinary, 1);
});
