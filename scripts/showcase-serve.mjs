#!/usr/bin/env node
// Zero-dependency local / LAN static HTTP server for Conceptual Design Showcases and 3D Match Replays.
import {createReadStream, statSync} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {constants as zlibConstants, createGzip} from 'node:zlib';
import {createKickoffLiveHandler} from './kickoff-live-api.mjs';
import {createPrelimLiveHandler} from './prelim-live-api.mjs';
import {createDetailedLiveHandler} from './detailed-live-api.mjs';
import {sendJson} from './ui/workbench-core.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.gz': 'application/gzip',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bin': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const FIELD_CACHE_ROUTE = /^\/__field-cache\/([0-9a-f]{64})\/viewer-field\.glb$/;
const SERVICE_ROUTE_RE = /^\/(?:(.+?)\/)?(__kickoff|__prelim|__detailed|__field-cache)(\/.*)?$/;

function isDir(dirPath) {
  const st = statSync(dirPath, {throwIfNoEntry: false});
  return Boolean(st && st.isDirectory());
}

/**
 * Auto-discover kickoff/, cad/preliminary-design/, and cad/detailed-design/
 * by walking up to 3 parent folders from rootDir.
 */
export function discoverPhaseDirs(rootDir, {kickoffDir = null, prelimDir = null, detailedDir = null} = {}) {
  const found = {
    kickoffDir: kickoffDir ? (isDir(path.resolve(kickoffDir)) ? path.resolve(kickoffDir) : null) : null,
    prelimDir: prelimDir ? (isDir(path.resolve(prelimDir)) ? path.resolve(prelimDir) : null) : null,
    detailedDir: detailedDir ? (isDir(path.resolve(detailedDir)) ? path.resolve(detailedDir) : null) : null,
  };
  let cur = path.resolve(rootDir);
  for (let depth = 0; depth <= 3; depth++) {
    if (!found.kickoffDir) {
      const cand = path.join(cur, 'kickoff');
      if (isDir(cand)) found.kickoffDir = cand;
    }
    if (!found.prelimDir) {
      const cand = path.join(cur, 'cad', 'preliminary-design');
      if (isDir(cand)) found.prelimDir = cand;
    }
    if (!found.detailedDir) {
      const cand = path.join(cur, 'cad', 'detailed-design');
      if (isDir(cand)) found.detailedDir = cand;
    }
    if (found.kickoffDir && found.prelimDir && found.detailedDir) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return found;
}

export function extractServiceRoute(decodedPath) {
  const m = SERVICE_ROUTE_RE.exec(decodedPath);
  if (!m) return null;
  const phasePrefix = m[1] || null;
  if (phasePrefix && phasePrefix.split('/').some(seg => !seg || seg === '.' || seg === '..')) return null;
  const namespace = m[2];
  const suffix = m[3] || '';
  return {
    phasePrefix,
    namespace,
    normalizedPath: `/${namespace}${suffix}`,
  };
}

function invokeLiveHandler(handler, req, res, normalizedPath) {
  if (typeof handler === 'function') return handler(req, res, normalizedPath);
  if (handler && typeof handler.handleRequest === 'function') return handler.handleRequest(req, res, normalizedPath);
  return null;
}

function isRfc1918Ipv4(ip) {
  const parts = String(ip).split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  if (parts[0] === 10) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  return false;
}

export function lanAddresses(ifaces = os.networkInterfaces()) {
  const seen = new Set();
  const rfc1918 = [];
  for (const entries of Object.values(ifaces || {})) {
    for (const iface of entries || []) {
      const isV4 = iface.family === 'IPv4' || iface.family === 4;
      if (!isV4 || iface.internal) continue;
      if (!isRfc1918Ipv4(iface.address) || seen.has(iface.address)) continue;
      seen.add(iface.address);
      rfc1918.push(iface.address);
    }
  }
  const nonIcs = rfc1918.filter(ip => ip !== '192.168.137.1');
  return nonIcs.length > 0 ? nonIcs : rfc1918;
}

export function formatServerUrls(host, port, ifaces = os.networkInterfaces()) {
  if (host === '0.0.0.0' || host === '::') {
    const lan = lanAddresses(ifaces);
    const lines = [
      `Local: http://127.0.0.1:${port}/`,
      ...lan.map(ip => `LAN:   http://${ip}:${port}/`),
    ];
    return {lines, lan};
  }
  const displayHost = host.includes(':') ? `[${host}]` : host;
  return {
    lines: [`Bound: http://${displayHost}:${port}/`],
    lan: [],
  };
}

export function resolveFieldCacheDir(fieldCacheDir, env = process.env) {
  const explicit = typeof fieldCacheDir === 'string' ? fieldCacheDir.trim() : '';
  const fromEnv = typeof env?.FRC_FIELD_CACHE === 'string' ? env.FRC_FIELD_CACHE.trim() : '';
  return path.resolve(explicit || fromEnv || path.join(os.homedir(), '.cache', 'frc-design-kernel', 'field-cache'));
}

function streamFile(target, res) {
  const stream = createReadStream(target);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
}

function streamGzipFile(target, stat, contentType, cacheControl, res) {
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Encoding': 'gzip',
    'Vary': 'Accept-Encoding',
    'X-Raw-Content-Length': String(stat.size),
    'Cache-Control': cacheControl,
  });
  const raw = createReadStream(target);
  const gz = createGzip({level: zlibConstants.Z_BEST_SPEED});
  const abort = () => {
    if (!raw.destroyed) raw.destroy();
    if (!gz.destroyed) gz.destroy();
  };
  raw.on('error', () => {
    abort();
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  gz.on('error', () => {
    abort();
    res.end();
  });
  res.on('close', abort);
  raw.pipe(gz).pipe(res);
}

function acceptsGzip(req) {
  return /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
}

export function createShowcaseServer(
  rootDir,
  {
    fieldCacheDir,
    kickoffDir,
    prelimDir,
    detailedDir,
    prelimLiveHandler = null,
    detailedLiveHandler = null,
    readOnly = false,
    log = console.log,
  } = {},
) {
  const root = path.resolve(rootDir);
  const cacheRoot = resolveFieldCacheDir(fieldCacheDir);
  const phaseDirs = discoverPhaseDirs(root, {kickoffDir, prelimDir, detailedDir});
  const kickoffLive = createKickoffLiveHandler({rootDir: root, kickoffDir: kickoffDir || phaseDirs.kickoffDir, readOnly});
  const activePrelimLive =
    readOnly === true
      ? null
      : (prelimLiveHandler ?? createPrelimLiveHandler({rootDir: root, prelimDir: prelimDir || phaseDirs.prelimDir, readOnly}));
  const activeDetailedLive =
    readOnly === true
      ? null
      : (detailedLiveHandler ?? createDetailedLiveHandler({rootDir: root, detailedDir: detailedDir || phaseDirs.detailedDir, readOnly}));
  const warnedShas = new Set();

  return http.createServer((req, res) => {
    const isHead = req.method === 'HEAD';
    const rawUrl = (req.url || '/').split('?')[0];
    let decoded;
    try {
      decoded = decodeURIComponent(rawUrl);
    } catch {
      res.writeHead(400);
      res.end(isHead ? undefined : 'Bad request');
      return;
    }

    const svc = extractServiceRoute(decoded);
    if (svc?.namespace === '__kickoff') {
      if (!kickoffLive) {
        if (isHead) {
          res.writeHead(404, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
          res.end();
        } else {
          sendJson(res, 404, {ok: false, error: 'Live kickoff workbench disabled'});
        }
        return;
      }
      kickoffLive.handleRequest(req, res, svc.normalizedPath);
      return;
    }

    if (svc?.namespace === '__prelim') {
      if (!activePrelimLive) {
        if (isHead) {
          res.writeHead(404, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
          res.end();
        } else {
          sendJson(res, 404, {ok: false, error: 'Live preliminary workbench disabled'});
        }
        return;
      }
      invokeLiveHandler(activePrelimLive, req, res, svc.normalizedPath);
      return;
    }

    if (svc?.namespace === '__detailed') {
      if (!activeDetailedLive) {
        if (isHead) {
          res.writeHead(404, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
          res.end();
        } else {
          sendJson(res, 404, {ok: false, error: 'Live detailed workbench disabled'});
        }
        return;
      }
      invokeLiveHandler(activeDetailedLive, req, res, svc.normalizedPath);
      return;
    }

    if (svc?.namespace === '__field-cache') {
      if (req.method !== 'GET' && !isHead) {
        res.writeHead(405);
        res.end();
        return;
      }
      const match = FIELD_CACHE_ROUTE.exec(svc.normalizedPath);
      if (!match) {
        res.writeHead(403);
        res.end(isHead ? undefined : 'Forbidden');
        return;
      }
      const sha = match[1];
      const target = path.join(cacheRoot, sha, 'viewer-field.glb');
      const stat = statSync(target, {throwIfNoEntry: false});
      if (!stat || !stat.isFile()) {
        if (!warnedShas.has(sha)) {
          warnedShas.add(sha);
          log(
            `[showcase:serve] Hydrated 3D field mesh ${sha.slice(0, 12)} not in local cache; viewer will use 2.5D fallback (run field:hydrate or concept:rehearse --pack-viewer to populate).`,
          );
        }
        res.writeHead(404);
        res.end(isHead ? undefined : 'Not found');
        return;
      }
      if (!isHead && stat.size >= 4096 && acceptsGzip(req)) {
        streamGzipFile(target, stat, 'model/gltf-binary', 'public, max-age=3600', res);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'model/gltf-binary',
        'Content-Length': stat.size,
        'Cache-Control': 'public, max-age=3600',
      });
      if (isHead) {
        res.end();
        return;
      }
      streamFile(target, res);
      return;
    }

    const rel = decoded.replace(/^\/+/, '');
    let target = path.resolve(root, rel);
    if (target !== root && !target.startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end(isHead ? undefined : 'Forbidden');
      return;
    }
    let stat = statSync(target, {throwIfNoEntry: false});
    if (stat && stat.isDirectory()) {
      target = path.join(target, 'index.html');
      stat = statSync(target, {throwIfNoEntry: false});
    }
    if (!stat || !stat.isFile()) {
      res.writeHead(404);
      res.end(isHead ? undefined : 'Not found');
      return;
    }
    const ext = path.extname(target).toLowerCase();
    if (!isHead && (ext === '.json' || ext === '.glb') && stat.size >= 4096 && acceptsGzip(req)) {
      streamGzipFile(target, stat, MIME[ext], 'no-cache', res);
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });
    if (isHead) {
      res.end();
      return;
    }
    streamFile(target, res);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(
      'Usage: node scripts/showcase-serve.mjs --dir DIR [--port 8080] [--host 0.0.0.0] [--lan] [--field-cache DIR] [--kickoff-dir DIR] [--read-only]',
    );
    process.exit(0);
  }
  let dir = '.', port = 8080, host = '0.0.0.0', fieldCacheDir, kickoffDir, readOnly = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir') dir = argv[++i];
    else if (argv[i] === '--port') port = Number(argv[++i]);
    else if (argv[i] === '--host') host = argv[++i];
    else if (argv[i] === '--lan') host = '0.0.0.0';
    else if (argv[i] === '--field-cache') fieldCacheDir = argv[++i];
    else if (argv[i] === '--kickoff-dir') kickoffDir = argv[++i];
    else if (argv[i] === '--read-only') readOnly = true;
  }
  const server = createShowcaseServer(dir, {fieldCacheDir, kickoffDir, readOnly});
  server.listen(port, host, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`Serving ${path.resolve(dir)}`);
    for (const line of formatServerUrls(host, actualPort).lines) {
      console.log(`  ${line}`);
    }
  });
}
