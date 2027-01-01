// Season-neutral WebGL2 3D match, AI & native referee replay player for Agent FRC.
// Uses hardware DEPTH_TEST, 38-deg perspective in 3D orbit and constant-scale orthographic in Overhead
// (elevation >= 0.22 rad above the arena floor), articulated 3D concept bots, typed 3D game pieces, and native field meshes.
(() => {
  'use strict';

  const HAS_DOM = typeof document !== 'undefined' && typeof window !== 'undefined';
  const IS_SKETCH_MODE = HAS_DOM && new URLSearchParams(window.location.search).get('sketch') === '1';
  if (IS_SKETCH_MODE) document.documentElement.classList.add('sketch-mode');
  const scriptSrc = HAS_DOM ? document.currentScript?.src : undefined;
  const BASE_URL = new URL('.', scriptSrc || (HAS_DOM ? window.location.href : 'http://localhost/'));
  const assetUrl = rel => new URL(rel, BASE_URL).toString();

  const $ = id => (HAS_DOM ? document.getElementById(id) : null);
  const canvas = $('field');
  const gl = canvas?.getContext('webgl2', { antialias: true, alpha: false }) || null;
  const ctx2d = !gl ? canvas?.getContext('2d') : null;

  const COLOR = {
    floor: [0.150, 0.205, 0.265],
    marking: [0.66, 0.75, 0.84],
    blueTape: [0.38, 0.68, 0.98],
    redTape: [0.94, 0.42, 0.42],
    steel: [0.42, 0.54, 0.60],
    wall: [0.48, 0.62, 0.68],
    chute: [0.58, 0.57, 0.43],
    chuteBlue: [0.30, 0.54, 0.80],
    chuteRed: [0.70, 0.31, 0.32],
    rampBlue: [0.20, 0.40, 0.67],
    rampRed: [0.62, 0.22, 0.24],
    rampNeutral: [0.56, 0.55, 0.44],
    structBlue: [0.26, 0.48, 0.74],
    structRed: [0.60, 0.27, 0.29],
    targetBlue: [0.26, 0.48, 0.72],
    targetBlueDim: [0.16, 0.24, 0.36],
    targetRed: [0.56, 0.27, 0.29],
    targetRedDim: [0.30, 0.18, 0.20],
    rimBlue: [0.40, 0.86, 1.0],
    rimBlueDim: [0.26, 0.38, 0.50],
    rimRed: [1.0, 0.46, 0.38],
    rimRedDim: [0.46, 0.28, 0.30],
    rimNeutral: [0.95, 0.82, 0.36],
    zoneBlue: [0.36, 0.78, 0.98],
    zoneRed: [0.96, 0.52, 0.46],
    chassis: [0.34, 0.43, 0.48],
    hopper: [0.23, 0.33, 0.42],
    intake: [0.95, 0.74, 0.24],
    shooter: [0.92, 0.45, 0.18],
    hook: [0.95, 0.66, 0.36],
    red: [0.78, 0.21, 0.20],
    blue: [0.24, 0.56, 0.91],
    pieceDefault: [0.91, 0.70, 0.25],
    pieceRing: [0.96, 0.46, 0.14],
    pieceTube: [0.93, 0.95, 0.98],
    pieceAlt: [0.22, 0.80, 0.68],
    selected: [1.0, 0.96, 0.57],
    trail: [1.0, 0.79, 0.33],
    aiPath: [0.30, 0.92, 1.0],
    aiTarget: [1.0, 0.92, 0.28],
    shotArc: [1.0, 0.56, 0.16],
    ruleOk: [0.25, 0.88, 0.64],
    ruleBad: [0.98, 0.22, 0.22],
    mannequinBlue: [0.22, 0.56, 0.94],
    mannequinRed: [0.86, 0.25, 0.24],
    mannequinCrewBlue: [0.28, 0.42, 0.58],
    mannequinCrewRed: [0.56, 0.30, 0.32],
    mannequinSkin: [0.78, 0.82, 0.86],
    mannequinBase: [0.20, 0.26, 0.32],
  };

  const PHASE_LABEL = {
    AUTONOMOUS: 'AUTO',
    NO_CONTROL: 'Drive disabled',
    DRIVER_OPERATED: 'TELEOP',
    ASSESS: 'Assessment',
  };

  const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const camera = { azimuth: -1.25, elevation: 0.68, zoom: 1.0, panX: 0, panY: 0, overhead: false };

  let manifest = null;
  let currentRunIdx = 0;
  let trace = null;
  let nativeData = null;
  let clockS = 0;
  let durationS = 0;
  let playing = false;
  let playOriginMs = 0;
  let playStartS = 0;
  let rafId = 0;
  let selectedEvent = null;
  let selectedComponent = null;
  let stockIndexMap = new Map();
  let drag = null;
  let isMaximized = false;
  let arenaBounds = { minX: -8.3, maxX: 8.3, minY: -4.1, maxY: 4.1, cx: 0, cy: 0, hx: 8.6, hy: 4.4 };
  let glState = null;
  let sceneGL = null;
  const fieldGlbCache = new Map();
  let activeFieldGlb = null;
  let robotLabels = {};
  let activeLoadController = null;
  let activeLoadSeq = 0;

  function expectedDecodedBytes(headers) {
    if (!headers || typeof headers.get !== 'function') return 0;
    const rawLen = Number(headers.get('x-raw-content-length') || 0);
    if (Number.isFinite(rawLen) && rawLen > 0) return rawLen;
    if (headers.get('content-encoding')) return 0;
    const cl = Number(headers.get('content-length') || 0);
    return Number.isFinite(cl) && cl > 0 ? cl : 0;
  }

  function formatTransferProgress(loadedBytes, totalBytes) {
    const loaded = Math.max(0, Number(loadedBytes) || 0);
    const total = Math.max(0, Number(totalBytes) || 0);
    const toMb = b => (b / (1024 * 1024)).toFixed(1);
    if (total > 0) {
      const ratio = Math.min(1, loaded / total);
      return {
        pct: Math.min(88, Math.max(2, Math.round(ratio * 88))),
        indeterminate: false,
        detail: `${toMb(loaded)} / ${toMb(total)} MB streamed`,
      };
    }
    return {
      pct: null,
      indeterminate: true,
      detail: loaded > 0 ? `${toMb(loaded)} MB streamed` : 'Requesting recorded trace & field geometry…',
    };
  }

  function setTransportBusy(busy) {
    for (const id of ['play', 'back', 'next', 'timeline']) {
      const el = $(id);
      if (el) el.disabled = Boolean(busy);
    }
  }

  function updateLoadOverlay({ eyebrow, stage, pct = null, indeterminate = false, detail = '' } = {}) {
    const overlay = $('load-overlay');
    if (overlay) {
      overlay.hidden = false;
      overlay.setAttribute('aria-busy', 'true');
    }
    if (eyebrow !== undefined && $('load-eyebrow')) $('load-eyebrow').textContent = eyebrow;
    if (stage !== undefined && $('load-stage')) $('load-stage').textContent = stage;
    if ($('load-pct')) $('load-pct').textContent = pct != null && !indeterminate ? `${pct}%` : '';
    const track = $('load-track');
    if (track) track.dataset.indeterminate = indeterminate ? 'true' : 'false';
    const fill = $('load-fill');
    if (fill) fill.style.width = pct != null && !indeterminate ? `${Math.max(0, Math.min(100, pct))}%` : '';
    if (detail !== undefined && $('load-detail')) $('load-detail').textContent = detail;
    if ($('frame-time') && stage) $('frame-time').textContent = detail ? `${stage} · ${detail}` : stage;
  }

  function hideLoadOverlay() {
    const overlay = $('load-overlay');
    if (overlay) {
      overlay.hidden = true;
      overlay.setAttribute('aria-busy', 'false');
    }
    setTransportBusy(false);
  }

  function nextPaint() {
    return new Promise(resolve => {
      if (!HAS_DOM || typeof requestAnimationFrame !== 'function') return resolve();
      requestAnimationFrame(() => setTimeout(resolve, 0));
    });
  }

  async function fetchBytesWithProgress(url, { signal, onProgress } = {}) {
    const resp = await fetch(url, { signal });
    if (!resp.ok) return { ok: false, status: resp.status, bytes: null };
    const total = expectedDecodedBytes(resp.headers);
    if (onProgress) onProgress(0, total);
    if (!resp.body || typeof resp.body.getReader !== 'function') {
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (onProgress) onProgress(buf.byteLength, total || buf.byteLength);
      return { ok: true, status: resp.status, bytes: buf };
    }
    const reader = resp.body.getReader();
    const chunks = [];
    let loaded = 0;
    let lastEmit = 0;
    const nowFn = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        chunks.push(value);
        loaded += value.byteLength;
        const now = nowFn();
        if (onProgress && now - lastEmit >= 45) {
          lastEmit = now;
          onProgress(loaded, total);
        }
      }
    }
    if (onProgress) onProgress(loaded, total || loaded);
    const out = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, status: resp.status, bytes: out };
  }

  async function decodeTraceBytes(bytes) {
    let raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (raw.byteLength >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') {
        throw Error('This browser cannot decompress gzipped replay traces');
      }
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'));
      raw = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    return JSON.parse(new TextDecoder().decode(raw));
  }

  async function decodeGlbBytes(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') throw Error('Browser lacks DecompressionStream for .glb.gz');
      const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    return u8;
  }

  async function fetchFieldGlbWithFallback(run, manifest, validCadSha, { signal, onProgress } = {}) {
    const candidates = [
      run?.fieldGlb ? assetUrl(run.fieldGlb) : (manifest?.fieldGlb ? assetUrl(manifest.fieldGlb) : null),
      validCadSha ? '../../field-cache/' + validCadSha + '/viewer-field.glb.gz' : null,
      validCadSha ? './field-cache/' + validCadSha + '/viewer-field.glb.gz' : null,
      validCadSha ? '/__field-cache/' + validCadSha + '/viewer-field.glb' : null,
    ].filter(Boolean);
    const urls = [...new Set(candidates)];
    for (const url of urls) {
      try {
        const res = await fetchBytesWithProgress(url, { signal, onProgress });
        if (res && res.ok && res.bytes && res.bytes.length >= 20) return res;
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
      }
    }
    return null;
  }

  async function fetchTraceWithFallback(tracePath, { signal, onProgress } = {}) {
    const primary = await fetchBytesWithProgress(assetUrl(tracePath), { signal, onProgress });
    if (primary.ok || !String(tracePath || '').endsWith('.trace.json.gz')) {
      return { ...primary, path: tracePath };
    }
    const fallbackPath = String(tracePath).slice(0, -3);
    const fallback = await fetchBytesWithProgress(assetUrl(fallbackPath), { signal, onProgress });
    return fallback.ok ? { ...fallback, path: fallbackPath } : { ...primary, path: tracePath };
  }

  // ---- Pure geometry, interpolation & timeline helpers (also exported for Node tests) ----

  function pushTri(out, a, b, c) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    out.push(a[0], a[1], a[2], nx, ny, nz, b[0], b[1], b[2], nx, ny, nz, c[0], c[1], c[2], nx, ny, nz);
  }

  function buildHopperPanelGeometry(spec = {}, hx = 0.34, hy = 0.34, stowedH = 0.50) {
    const hopperV = [];
    const hb = spec.hopperBoundsM && Array.isArray(spec.hopperBoundsM.fromM) && Array.isArray(spec.hopperBoundsM.toM)
      ? spec.hopperBoundsM : null;
    const rawPanels = Array.isArray(spec.hopperPanelsM) && spec.hopperPanelsM.length
      ? spec.hopperPanelsM
      : (Array.isArray(hb?.hopperPanelsM) && hb.hopperPanelsM.length ? hb.hopperPanelsM : null);
    const hz1 = hb ? Number(hb.toM[2]) : Math.max(0.24, stowedH - 0.012);
    if (rawPanels) {
      let panelCount = 0;
      for (const p of rawPanels) {
        if (!p || !Array.isArray(p.centerM) || p.centerM.length < 3 || !Array.isArray(p.halfSizeM) || p.halfSizeM.length < 3) continue;
        const cx = Number(p.centerM[0]), cy = Number(p.centerM[1]), cz = Number(p.centerM[2]);
        const px = Number(p.halfSizeM[0]), py = Number(p.halfSizeM[1]), pz = Number(p.halfSizeM[2]);
        if (![cx, cy, cz, px, py, pz].every(Number.isFinite) || px <= 0 || py <= 0 || pz <= 0) continue;
        pushExtrudedBox(hopperV, cx, cy, cz, px, py, pz);
        panelCount++;
      }
      if (panelCount > 0) return { verts: hopperV, panelCount, mode: 'panels', hz1 };
    }
    const hx0 = hb ? Number(hb.fromM[0]) : -hx * 0.84;
    const hy0 = hb ? Number(hb.fromM[1]) : -hy * 0.82;
    const hz0 = hb ? Number(hb.fromM[2]) : 0.14;
    const hx1 = hb ? Number(hb.toM[0]) : hx * 0.84;
    const hy1 = hb ? Number(hb.toM[1]) : hy * 0.82;
    const wt = Math.max(0.008, Math.min(0.03, Number(hb?.wallThicknessM) || 0.014));
    const wtH = wt * 0.5;
    const hCx = (hx0 + hx1) * 0.5, hCy = (hy0 + hy1) * 0.5;
    const hHalfX = Math.max(0.06, (hx1 - hx0) * 0.5);
    const hHalfY = Math.max(0.06, (hy1 - hy0) * 0.5);
    const floorHz = Math.max(0.006, wtH);
    const wallZ0 = hz0 + floorHz * 2;
    const wallH = Math.max(0.04, hz1 - wallZ0);
    const wallCz = wallZ0 + wallH * 0.5;
    const wallHz = wallH * 0.5;
    // Floor plate
    pushExtrudedBox(hopperV, hCx, hCy, hz0 + floorHz, hHalfX, hHalfY, floorHz);
    // +X front wall and -X rear wall
    pushExtrudedBox(hopperV, hx1 - wtH, hCy, wallCz, wtH, hHalfY, wallHz);
    pushExtrudedBox(hopperV, hx0 + wtH, hCy, wallCz, wtH, hHalfY, wallHz);
    // +Y left wall and -Y right wall
    const innerHalfX = Math.max(0.01, hHalfX - wt);
    pushExtrudedBox(hopperV, hCx, hy1 - wtH, wallCz, innerHalfX, wtH, wallHz);
    pushExtrudedBox(hopperV, hCx, hy0 + wtH, wallCz, innerHalfX, wtH, wallHz);
    return { verts: hopperV, panelCount: 5, mode: 'legacy', hz1 };
  }

  function buildTurretMountGeometry(spec = {}, hx = 0.34, hy = 0.34, stowedH = 0.50, localTopCap = 0.445, hz1 = 0.488) {
    const turretV = [];
    const hb = spec.hopperBoundsM && Array.isArray(spec.hopperBoundsM.fromM) && Array.isArray(spec.hopperBoundsM.toM)
      ? spec.hopperBoundsM : null;
    const tm = (spec.turretMountM && Array.isArray(spec.turretMountM.pivotM) && spec.turretMountM.pivotM.length >= 3)
      ? spec.turretMountM
      : ((hb?.turretMountM && Array.isArray(hb.turretMountM.pivotM) && hb.turretMountM.pivotM.length >= 3) ? hb.turretMountM : null);
    const hasPivot = Array.isArray(spec.turretPivotM) && spec.turretPivotM.length >= 3;
    const pkt = hb?.launcherPocketM && Array.isArray(hb.launcherPocketM.fromM) && Array.isArray(hb.launcherPocketM.toM)
      ? hb.launcherPocketM : null;
    const rangedOut = Array.isArray(spec.outputs)
      ? (spec.outputs.find(o => o && (o.hasTurret || o.kind === 'ranged')) || spec.outputs[0] || null)
      : null;
    const releaseH = Number(tm?.releaseHeightM ?? rangedOut?.releaseHeightM);
    let pivot = null;
    if (tm) {
      const px = Number(tm.pivotM[0]) || 0;
      const py = Number(tm.pivotM[1]) || 0;
      const pz = Number(tm.pivotM[2]) || (Number.isFinite(releaseH) ? releaseH - 0.05 : localTopCap - 0.048);
      const ox = Array.isArray(tm.bodyOffsetM) ? (Number(tm.bodyOffsetM[0]) || 0) : 0.03;
      const oy = Array.isArray(tm.bodyOffsetM) ? (Number(tm.bodyOffsetM[1]) || 0) : 0;
      const oz = Array.isArray(tm.bodyOffsetM) ? (Number(tm.bodyOffsetM[2]) || 0) : 0;
      const tHx = Array.isArray(tm.bodyHalfSizeM) ? Math.max(0.02, Number(tm.bodyHalfSizeM[0]) || 0.11) : Math.min(0.11, hx * 0.28);
      const tHy = Array.isArray(tm.bodyHalfSizeM) ? Math.max(0.02, Number(tm.bodyHalfSizeM[1]) || 0.10) : Math.min(0.10, hy * 0.26);
      const tHz = Array.isArray(tm.bodyHalfSizeM) ? Math.max(0.02, Number(tm.bodyHalfSizeM[2]) || 0.048) : 0.048;
      if (tm.kind === 'turret' || hasPivot) {
        pushExtrudedBox(turretV, ox, oy, oz, tHx, tHy, tHz);
        pivot = [px, py, pz];
      } else {
        pushExtrudedBox(turretV, px + ox, py + oy, pz + oz, tHx, tHy, tHz);
      }
      return { verts: turretV, pivot, mode: 'turretMount' };
    }
    const turretHz = 0.048;
    const tHx = Math.min(0.11, hx * 0.28);
    const tHy = Math.min(0.10, hy * 0.26);
    if (hasPivot) {
      pushExtrudedBox(turretV, 0.03, 0, 0, tHx, tHy, turretHz);
      const px = pkt ? (Number(pkt.fromM[0]) + Number(pkt.toM[0])) * 0.5 : Number(spec.turretPivotM[0]) || -hx * 0.45;
      const py = pkt ? (Number(pkt.fromM[1]) + Number(pkt.toM[1])) * 0.5 : Number(spec.turretPivotM[1]) || 0;
      const rawPz = Number(spec.turretPivotM[2]) || (Number.isFinite(releaseH) ? releaseH - turretHz : (hz1 - turretHz));
      const pz = Math.max(0.20, Math.min(rawPz, Math.max(localTopCap, Number.isFinite(releaseH) ? releaseH : localTopCap) - turretHz));
      pivot = [px, py, pz];
    } else {
      const px = pkt ? (Number(pkt.fromM[0]) + Number(pkt.toM[0])) * 0.5 : -hx * 0.48;
      const py = pkt ? (Number(pkt.fromM[1]) + Number(pkt.toM[1])) * 0.5 : 0;
      const fallbackZ = Number.isFinite(releaseH) ? releaseH - turretHz : stowedH * 0.78;
      const tz = Math.max(0.22, Math.min(Math.max(localTopCap, Number.isFinite(releaseH) ? releaseH : localTopCap) - turretHz, fallbackZ));
      pushExtrudedBox(turretV, px, py, tz, tHx, tHy, turretHz);
    }
    return { verts: turretV, pivot, mode: 'legacy' };
  }

  function pushExtrudedBox(out, cx, cy, cz, hx, hy, hz) {
    const x0 = cx - hx, x1 = cx + hx, y0 = cy - hy, y1 = cy + hy, z0 = cz - hz, z1 = cz + hz;
    const v = [
      [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
    ];
    const quads = [
      [4, 5, 6, 7], [3, 2, 1, 0],
      [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
    ];
    for (const [a, b, c, d] of quads) {
      pushTri(out, v[a], v[b], v[c]);
      pushTri(out, v[a], v[c], v[d]);
    }
  }

  function polygonArea2D(pts) {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
      s += x0 * y1 - x1 * y0;
    }
    return 0.5 * s;
  }

  function earClip2D(rawPts) {
    const pts = rawPts.map(p => [Number(p[0]), Number(p[1])]);
    if (pts.length < 3) return [];
    if (polygonArea2D(pts) < 0) pts.reverse();
    const idx = pts.map((_, i) => i);
    const tris = [];
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const inTri = (p, a, b, c) => cross(a, b, p) >= -1e-7 && cross(b, c, p) >= -1e-7 && cross(c, a, p) >= -1e-7;
    let guard = 0;
    while (idx.length > 3 && guard++ < pts.length * pts.length) {
      let clipped = false;
      for (let i = 0; i < idx.length; i++) {
        const ia = idx[(i - 1 + idx.length) % idx.length];
        const ib = idx[i];
        const ic = idx[(i + 1) % idx.length];
        if (cross(pts[ia], pts[ib], pts[ic]) <= 1e-7) continue;
        let contains = false;
        for (const k of idx) {
          if (k === ia || k === ib || k === ic) continue;
          if (inTri(pts[k], pts[ia], pts[ib], pts[ic])) { contains = true; break; }
        }
        if (!contains) {
          tris.push([pts[ia], pts[ib], pts[ic]]);
          idx.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (!clipped) break;
    }
    if (idx.length === 3) tris.push([pts[idx[0]], pts[idx[1]], pts[idx[2]]]);
    if (!tris.length) {
      for (let i = 1; i < pts.length - 1; i++) tris.push([pts[0], pts[i], pts[i + 1]]);
    }
    return tris;
  }

  function pushExtrudedPolygon(out, plan, band) {
    if (!Array.isArray(plan) || plan.length < 3 || !Array.isArray(band) || band.length < 2) return;
    const pts = plan.map(p => [Number(p[0]), Number(p[1])]);
    if (polygonArea2D(pts) < 0) pts.reverse();
    const z0 = Number(band[0]) || 0;
    const z1 = Math.max(z0 + 0.015, Number(band[1]) || 0.05);
    const tris = earClip2D(pts);
    for (const [a, b, c] of tris) {
      pushTri(out, [a[0], a[1], z1], [b[0], b[1], z1], [c[0], c[1], z1]);
      pushTri(out, [a[0], a[1], z0], [c[0], c[1], z0], [b[0], b[1], z0]);
    }
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      pushTri(out, [a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1]);
      pushTri(out, [a[0], a[1], z0], [b[0], b[1], z1], [a[0], a[1], z1]);
    }
  }

  // Extrude a traversable ramp as a symmetric double-sloped 3D ridge / trapezoidal prism
  // rising at slopeDeg from both opposing long edges along the shorter plan axis up to band[1].
  function buildRampPrismMesh(out, plan, band, slopeDeg = 20) {
    if (!Array.isArray(plan) || plan.length < 3 || !Array.isArray(band) || band.length < 2) return;
    const pts = plan.map(p => [Number(p[0]), Number(p[1])]);
    // Find longest edge to establish principal axis
    let lx = 1, ly = 0, bestLen = -1;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (len > bestLen) {
        bestLen = len;
        lx = dx / (len || 1);
        ly = dy / (len || 1);
      }
    }
    let sx = -ly, sy = lx;
    const project = (ax, ay) => {
      let lo = Infinity, hi = -Infinity;
      for (const p of pts) {
        const v = p[0] * ax + p[1] * ay;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      return [lo, hi];
    };
    let [uMin, uMax] = project(lx, ly);
    let [vMin, vMax] = project(sx, sy);
    if ((vMax - vMin) > (uMax - uMin)) {
      // Ensure u is the longer axis and v is the shorter axis, keeping right-handed basis (l x s = +z)
      const tlx = lx, tly = ly;
      lx = sx; ly = sy;
      sx = -tlx; sy = -tly;
      [uMin, uMax] = project(lx, ly);
      [vMin, vMax] = project(sx, sy);
    }

    const z0 = Number(band[0]) || 0;
    const z1 = Math.max(z0 + 0.015, Number(band[1]) || 0.15);
    const dz = z1 - z0;
    const rad = Math.max(5, Math.min(85, Number(slopeDeg) || 20)) * Math.PI / 180;
    const halfV = Math.max(1e-4, (vMax - vMin) * 0.5);
    const vMid = (vMin + vMax) * 0.5;
    const run = Math.min(halfV, dz / Math.tan(rad));
    const vTop0 = vMin + run;
    const vTop1 = vMax - run;
    const hasTop = (vTop1 - vTop0) > 1e-5;

    const pt = (u, v, z) => [u * lx + v * sx, u * ly + v * sy, z];

    // Base quad (normal 0, 0, -1)
    const b00 = pt(uMin, vMin, z0), b10 = pt(uMax, vMin, z0);
    const b11 = pt(uMax, vMax, z0), b01 = pt(uMin, vMax, z0);
    pushTri(out, b00, b01, b11);
    pushTri(out, b00, b11, b10);

    // Top ridge / plateau vertices
    const t00 = pt(uMin, hasTop ? vTop0 : vMid, z1);
    const t10 = pt(uMax, hasTop ? vTop0 : vMid, z1);
    const t11 = pt(uMax, hasTop ? vTop1 : vMid, z1);
    const t01 = pt(uMin, hasTop ? vTop1 : vMid, z1);

    // Slope 1: vMin -> vTop0 (outward normal in -s, +z)
    pushTri(out, b00, b10, t10);
    pushTri(out, b00, t10, t00);

    // Flat top plateau (normal 0, 0, +1)
    if (hasTop) {
      pushTri(out, t00, t10, t11);
      pushTri(out, t00, t11, t01);
    }

    // Slope 2: vTop1 -> vMax (outward normal in +s, +z)
    pushTri(out, t01, t11, b11);
    pushTri(out, t01, b11, b01);

    // End cap at uMin (normal -l, 0, 0)
    if (hasTop) {
      pushTri(out, b00, t00, t01);
      pushTri(out, b00, t01, b01);
    } else {
      pushTri(out, b00, t00, b01);
    }

    // End cap at uMax (normal +l, 0, 0)
    if (hasTop) {
      pushTri(out, b10, b11, t11);
      pushTri(out, b10, t11, t10);
    } else {
      pushTri(out, b10, b11, t10);
    }
  }

  function classifyWorldGroup(mesh) {
    const n = String(mesh?.thing || mesh?.name || '').toLowerCase();
    const al = String(mesh?.alliance || '').toUpperCase();
    const tAl = String(mesh?.targetAlliance || '').toUpperCase();
    const isBlue = al === 'BLUE' || n.includes('blue');
    const isRed = al === 'RED' || n.includes('red');
    if (Boolean(mesh?.traversable) || n.includes('ramp')) {
      return isBlue ? 'rampBlue' : (isRed ? 'rampRed' : 'rampNeutral');
    }
    if (tAl === 'BLUE') return 'targetBlue';
    if (tAl === 'RED') return 'targetRed';
    if (n.includes('chute') || n.includes('outpost') || n.includes('station') || n.includes('depot')) {
      return isBlue ? 'chuteBlue' : (isRed ? 'chuteRed' : 'chute');
    }
    if (n.includes('wall') || n.includes('perimeter') || n.includes('guard') || n.includes('barrier')) {
      if ((isBlue || isRed) && !n.includes('perimeter') && !n.includes('guard') && !n.includes('barrier')) {
        return isBlue ? 'structBlue' : 'structRed';
      }
      return 'wall';
    }
    if (isBlue) return 'structBlue';
    if (isRed) return 'structRed';
    return 'steel';
  }

  function canonicalAllianceToken(raw) {
    const tok = String(raw ?? '').trim().toLowerCase();
    if (!tok || tok === 'neutral' || tok === 'not_applicable' || tok === 'na' || tok === 'null' || tok === 'undefined') return 'none';
    return tok;
  }

  function bareWorldThing(raw) {
    return String(raw ?? '').trim().toLowerCase().replace(/^(?:thing|zone)\./, '');
  }

  function shouldSkipWorldMesh(m, coveredKeys, coveredThingSides) {
    if (m?.body !== 'world') return true;
    const bareThing = bareWorldThing(m?.thing || m?.name);
    if (String(m?.kind || '').toLowerCase() === 'carpet' || bareThing === 'carpet') return true;
    const alTok = canonicalAllianceToken(m?.alliance);
    const hasSpaceName = String(m?.name || '').includes(' ');
    if (coveredKeys && (coveredKeys.has(normalizeWorldItemKey(m)) || (bareThing && !hasSpaceName && coveredKeys.has(`${bareThing} ${alTok} 1`)))) return true;
    if (coveredThingSides && !hasSpaceName && (coveredThingSides.has(normalizeWorldThingSide(m)) || (bareThing && coveredThingSides.has(`${bareThing} ${alTok}`)))) return true;
    return false;
  }

  function normalizeWorldItemKey(m) {
    const rawName = String(m?.name || '').trim();
    const parts = rawName ? rawName.split(/\s+/) : [];
    if (parts.length === 3) {
      return `${parts[0].toLowerCase()} ${canonicalAllianceToken(parts[1])} ${parts[2]}`;
    }
    return `${String(m?.thing || rawName || '').toLowerCase()} ${canonicalAllianceToken(m?.alliance)} 1`;
  }

  function normalizeWorldThingSide(m) {
    const rawName = String(m?.name || '').trim();
    const parts = rawName ? rawName.split(/\s+/) : [];
    if (parts.length === 3) {
      return `${parts[0].toLowerCase()} ${canonicalAllianceToken(parts[1])}`;
    }
    return `${String(m?.thing || rawName || '').toLowerCase()} ${canonicalAllianceToken(m?.alliance)}`;
  }

  function parseFieldGlb(arrayBuffer, viewerMeshes = []) {
    const buf = ArrayBuffer.isView(arrayBuffer) ? arrayBuffer.buffer : arrayBuffer;
    const baseOff = ArrayBuffer.isView(arrayBuffer) ? arrayBuffer.byteOffset : 0;
    const totalBytes = ArrayBuffer.isView(arrayBuffer) ? arrayBuffer.byteLength : (buf?.byteLength || 0);
    if (!(buf instanceof ArrayBuffer) || totalBytes < 20) {
      throw Error('Invalid glTF 2.0 binary header: buffer too small');
    }
    const dv = new DataView(buf, baseOff, totalBytes);
    const magic = dv.getUint32(0, true);
    const version = dv.getUint32(4, true);
    const declaredLen = dv.getUint32(8, true);
    if (magic !== 0x46546C67) throw Error(`Invalid glTF 2.0 magic: 0x${magic.toString(16)}`);
    if (version !== 2) throw Error(`Unsupported glTF version: ${version}`);
    const endOff = Math.min(totalBytes, declaredLen || totalBytes);

    let gltf = null;
    let binByteOffset = -1;
    let binByteLength = 0;
    let cursor = 12;
    while (cursor + 8 <= endOff) {
      const chunkLen = dv.getUint32(cursor, true);
      const chunkType = dv.getUint32(cursor + 4, true);
      const dataOff = cursor + 8;
      if (dataOff + chunkLen > endOff) throw Error('Truncated glTF 2.0 chunk');
      if (chunkType === 0x4E4F534A && !gltf) {
        const jsonBytes = new Uint8Array(buf, baseOff + dataOff, chunkLen);
        gltf = JSON.parse(new TextDecoder('utf-8').decode(jsonBytes));
      } else if (chunkType === 0x004E4942 && binByteOffset < 0) {
        binByteOffset = baseOff + dataOff;
        binByteLength = chunkLen;
      }
      cursor = dataOff + chunkLen;
    }
    if (!gltf || typeof gltf !== 'object') throw Error('Missing glTF 2.0 JSON chunk');
    if (binByteOffset < 0) throw Error('Missing glTF 2.0 BIN chunk');

    const metaByKey = new Map();
    for (const m of viewerMeshes || []) {
      if (m?.body !== 'world') continue;
      metaByKey.set(normalizeWorldItemKey(m), m);
    }

    const coveredKeys = new Set();
    const coveredThingSides = new Set();
    const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];
    const bufferViews = Array.isArray(gltf.bufferViews) ? gltf.bufferViews : [];
    const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : [];
    const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];

    const NODE_RE = /^(.+)_(blue|red|none)_(\d+)(?:_(.+))?$/i;
    const FLAT_NAME_RE = /(?:^|[.-])(?:tape|mark|starting-line|center-line)(?:$|[.-])/i;

    const primJobs = [];
    const groupTotals = new Map();
    const materials = Array.isArray(gltf.materials) ? gltf.materials : [];
    let hasCarpet = false;
    let hasFlatMarkings = false;

    // Pass 1: classify nodes, record coveredKeys, resolve glTF material colors, sum vertex & index counts
    for (const node of nodes) {
      if (node?.mesh == null) continue;
      const mesh = meshes[node.mesh];
      if (!mesh || !Array.isArray(mesh.primitives)) continue;
      const rawName = String(node.name || mesh.name || '');
      const m = NODE_RE.exec(rawName);
      let ofName = rawName;
      let al = 'none';
      let itemKey = null;
      if (m) {
        ofName = m[1];
        al = canonicalAllianceToken(m[2]);
        const copy = m[3];
        const ofLower = ofName.toLowerCase();
        const bareOf = bareWorldThing(ofLower);
        itemKey = `${ofLower} ${al} ${copy}`;
        coveredKeys.add(itemKey);
        coveredKeys.add(`${bareOf} ${al} ${copy}`);
        coveredThingSides.add(`${ofLower} ${al}`);
        coveredThingSides.add(`${bareOf} ${al}`);
      }
      const ofLower = ofName.toLowerCase();
      const isCarpet = ofLower.includes('carpet') || ofLower.endsWith('.floor');
      const isFlatMarking = !isCarpet && FLAT_NAME_RE.test(ofName);

      const meta = itemKey ? metaByKey.get(itemKey) : null;
      const roleKey = isCarpet
        ? 'carpet'
        : isFlatMarking
          ? (al === 'blue' ? 'blueTape' : al === 'red' ? 'redTape' : 'marking')
          : classifyWorldGroup(meta || { thing: ofName, alliance: al.toUpperCase() });
      const fallbackTint = isCarpet
        ? [0.502, 0.502, 0.502]
        : (COLOR[roleKey] || COLOR.steel);

      for (const prim of mesh.primitives) {
        if (prim?.mode != null && prim.mode !== 4) continue;
        const posIdx = prim?.attributes?.POSITION;
        const idxIdx = prim?.indices;
        if (posIdx == null || idxIdx == null) continue;
        const posAcc = accessors[posIdx];
        const idxAcc = accessors[idxIdx];
        if (!posAcc || !idxAcc) continue;
        if (posAcc.componentType !== 5126 || posAcc.type !== 'VEC3') continue;
        if ((idxAcc.componentType !== 5125 && idxAcc.componentType !== 5123) || idxAcc.type !== 'SCALAR') continue;

        if (!isCarpet && !isFlatMarking && Array.isArray(posAcc.min) && posAcc.min.length >= 3 && Array.isArray(posAcc.max) && posAcc.max.length >= 3) {
          const minZ = Number(posAcc.min[2]);
          const maxZ = Number(posAcc.max[2]);
          if (Number.isFinite(minZ) && Number.isFinite(maxZ) && maxZ <= 0.025 && (maxZ - minZ) <= 0.02) {
            continue;
          }
        }

        const posView = bufferViews[posAcc.bufferView];
        const idxView = bufferViews[idxAcc.bufferView];
        if (!posView || !idxView) continue;

        const vertCount = Number(posAcc.count) || 0;
        const idxCount = Number(idxAcc.count) || 0;
        if (vertCount <= 0 || idxCount <= 0) continue;

        const posOff = binByteOffset + (posView.byteOffset || 0) + (posAcc.byteOffset || 0);
        const posStride = posView.byteStride || 12;
        const idxElemBytes = idxAcc.componentType === 5125 ? 4 : 2;
        const idxOff = binByteOffset + (idxView.byteOffset || 0) + (idxAcc.byteOffset || 0);
        if (posOff + (vertCount - 1) * posStride + 12 > binByteOffset + binByteLength) continue;
        if (idxOff + idxCount * idxElemBytes > binByteOffset + binByteLength) continue;

        const matObj = Number.isInteger(prim.material) ? materials[prim.material] : null;
        const bcf = matObj?.pbrMetallicRoughness?.baseColorFactor;
        const hasMaterialColor = Array.isArray(bcf) && bcf.length >= 3 && bcf.slice(0, 3).every(Number.isFinite);
        const tint = hasMaterialColor ? [Number(bcf[0]), Number(bcf[1]), Number(bcf[2])] : fallbackTint;
        const colorSig = hasMaterialColor
          ? `${Math.round(tint[0] * 1000)}_${Math.round(tint[1] * 1000)}_${Math.round(tint[2] * 1000)}`
          : 'fallback';
        const groupKey = hasMaterialColor ? `${roleKey}@${colorSig}` : roleKey;
        if (isCarpet) hasCarpet = true;
        if (isFlatMarking) hasFlatMarkings = true;

        primJobs.push({
          groupKey,
          roleKey,
          tint,
          hasMaterialColor,
          isCarpet,
          isFlatMarking,
          partKey: itemKey || rawName || 'field_part',
          itemKey,
          rawName,
          ofName,
          al,
          meta,
          posMin: Array.isArray(posAcc.min) && posAcc.min.length >= 3 ? posAcc.min.map(Number) : null,
          posMax: Array.isArray(posAcc.max) && posAcc.max.length >= 3 ? posAcc.max.map(Number) : null,
          posOff,
          posStride,
          vertCount,
          idxOff,
          idxCount,
          idxType: idxAcc.componentType,
        });

        const tot = groupTotals.get(groupKey) || {
          vertCount: 0,
          idxCount: 0,
          roleKey,
          tint,
          hasMaterialColor,
          isCarpet,
          isFlatMarking,
        };
        tot.vertCount += vertCount;
        tot.idxCount += idxCount;
        groupTotals.set(groupKey, tot);
      }
    }

    // Allocate typed arrays per tint group
    const groups = {};
    const cursors = new Map();
    for (const [groupKey, tot] of groupTotals.entries()) {
      groups[groupKey] = {
        positions: new Float32Array(tot.vertCount * 3),
        indices: new Uint32Array(tot.idxCount),
        count: tot.idxCount,
        roleKey: tot.roleKey,
        tint: tot.tint,
        hasMaterialColor: tot.hasMaterialColor,
        isCarpet: tot.isCarpet,
        isFlatMarking: tot.isFlatMarking,
      };
      cursors.set(groupKey, { baseVertex: 0, idxCursor: 0 });
    }

    // Pass 2: copy positions and offset indices directly into pre-allocated typed arrays
    const partsByKey = new Map();
    for (const job of primJobs) {
      const grp = groups[job.groupKey];
      const cur = cursors.get(job.groupKey);
      const dstPos = grp.positions;
      const baseVert = cur.baseVertex;
      const idxStart = cur.idxCursor;

      if (job.posStride === 12 && (job.posOff % 4) === 0) {
        dstPos.set(new Float32Array(buf, job.posOff, job.vertCount * 3), baseVert * 3);
      } else {
        const pView = new DataView(buf);
        let dst = baseVert * 3;
        for (let v = 0; v < job.vertCount; v++) {
          const p = job.posOff + v * job.posStride;
          dstPos[dst++] = pView.getFloat32(p, true);
          dstPos[dst++] = pView.getFloat32(p + 4, true);
          dstPos[dst++] = pView.getFloat32(p + 8, true);
        }
      }

      const dstIdx = grp.indices;
      let outI = cur.idxCursor;
      if (job.idxType === 5125 && (job.idxOff % 4) === 0) {
        const srcIdx = new Uint32Array(buf, job.idxOff, job.idxCount);
        for (let i = 0; i < job.idxCount; i++) dstIdx[outI++] = srcIdx[i] + baseVert;
      } else if (job.idxType === 5123 && (job.idxOff % 2) === 0) {
        const srcIdx = new Uint16Array(buf, job.idxOff, job.idxCount);
        for (let i = 0; i < job.idxCount; i++) dstIdx[outI++] = srcIdx[i] + baseVert;
      } else {
        const iView = new DataView(buf);
        const step = job.idxType === 5125 ? 4 : 2;
        for (let i = 0; i < job.idxCount; i++) {
          const val = step === 4 ? iView.getUint32(job.idxOff + i * 4, true) : iView.getUint16(job.idxOff + i * 2, true);
          dstIdx[outI++] = val + baseVert;
        }
      }

      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      if (job.posMin && job.posMax && job.posMin.every(Number.isFinite) && job.posMax.every(Number.isFinite)) {
        [minX, minY, minZ] = job.posMin;
        [maxX, maxY, maxZ] = job.posMax;
      } else {
        const startF = baseVert * 3;
        const endF = startF + job.vertCount * 3;
        for (let f = startF; f < endF; f += 3) {
          const vx = dstPos[f], vy = dstPos[f + 1], vz = dstPos[f + 2];
          if (vx < minX) minX = vx;
          if (vy < minY) minY = vy;
          if (vz < minZ) minZ = vz;
          if (vx > maxX) maxX = vx;
          if (vy > maxY) maxY = vy;
          if (vz > maxZ) maxZ = vz;
        }
      }
      let part = partsByKey.get(job.partKey);
      if (!part) {
        part = {
          itemKey: job.partKey,
          name: job.meta?.name || job.itemKey || job.rawName || job.ofName,
          thing: job.meta?.thing || job.ofName || null,
          glbNodes: job.rawName ? [job.rawName] : [],
          kind: job.isCarpet ? 'carpet' : (job.meta?.traversable ? 'ramp' : 'fixture'),
          isCarpet: Boolean(job.isCarpet),
          alliance: job.meta?.alliance || (job.al && job.al !== 'none' ? job.al.toUpperCase() : null),
          targetAlliance: job.meta?.targetAlliance || null,
          band: Array.isArray(job.meta?.band) ? job.meta.band : null,
          draws: [],
          bbox: [minX, minY, minZ, maxX, maxY, maxZ],
        };
        partsByKey.set(job.partKey, part);
      } else {
        if (job.rawName && !part.glbNodes.includes(job.rawName)) part.glbNodes.push(job.rawName);
        if (minX < part.bbox[0]) part.bbox[0] = minX;
        if (minY < part.bbox[1]) part.bbox[1] = minY;
        if (minZ < part.bbox[2]) part.bbox[2] = minZ;
        if (maxX > part.bbox[3]) part.bbox[3] = maxX;
        if (maxY > part.bbox[4]) part.bbox[4] = maxY;
        if (maxZ > part.bbox[5]) part.bbox[5] = maxZ;
      }
      part.draws.push({ groupKey: job.groupKey, idxOffsetBytes: idxStart * 4, idxCount: job.idxCount });

      cur.baseVertex += job.vertCount;
      cur.idxCursor = outI;
    }

    const parts = Array.from(partsByKey.values()).map(p => ({
      ...p,
      glbNode: p.glbNodes[0] || null,
      center: [
        (p.bbox[0] + p.bbox[3]) * 0.5,
        (p.bbox[1] + p.bbox[4]) * 0.5,
        (p.bbox[2] + p.bbox[5]) * 0.5,
      ],
    }));

    return { groups, coveredKeys, coveredThingSides, parts, hasCarpet, hasFlatMarkings };
  }

  function lookupScoreTimeline(scoreTimeline, t, fallbackSummary) {
    if (Array.isArray(scoreTimeline) && scoreTimeline.length > 0) {
      const targetT = Number(t) || 0;
      let lo = 0, hi = scoreTimeline.length - 1;
      if (targetT < Number(scoreTimeline[0][0]) - 1e-9) {
        return { blue: Number(scoreTimeline[0][1]) || 0, red: Number(scoreTimeline[0][2]) || 0 };
      }
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (Number(scoreTimeline[mid][0]) <= targetT + 1e-9) lo = mid;
        else hi = mid - 1;
      }
      const entry = scoreTimeline[lo];
      return { blue: Number(entry[1]) || 0, red: Number(entry[2]) || 0 };
    }
    return {
      blue: Number(fallbackSummary?.blueMatchPoints ?? 0),
      red: Number(fallbackSummary?.redMatchPoints ?? 0),
    };
  }

  function lookupRankingPointsTimeline(rpTimeline, t, fallbackSummary) {
    if (Array.isArray(rpTimeline) && rpTimeline.length > 0) {
      const targetT = Number(t) || 0;
      let lo = 0, hi = rpTimeline.length - 1;
      if (targetT < Number(rpTimeline[0]?.t ?? 0) - 1e-9) {
        const e0 = rpTimeline[0] || {};
        return {
          blueRp: Number(e0.blueRp ?? 0),
          redRp: Number(e0.redRp ?? 0),
          blueBonusRp: Array.isArray(e0.blueBonusRp) ? e0.blueBonusRp : [],
          redBonusRp: Array.isArray(e0.redBonusRp) ? e0.redBonusRp : [],
        };
      }
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (Number(rpTimeline[mid]?.t ?? 0) <= targetT + 1e-9) lo = mid;
        else hi = mid - 1;
      }
      const entry = rpTimeline[lo] || {};
      return {
        blueRp: Number(entry.blueRp ?? 0),
        redRp: Number(entry.redRp ?? 0),
        blueBonusRp: Array.isArray(entry.blueBonusRp) ? entry.blueBonusRp : [],
        redBonusRp: Array.isArray(entry.redBonusRp) ? entry.redBonusRp : [],
      };
    }
    const hasRp = fallbackSummary?.blueRankingPoints != null || fallbackSummary?.redRankingPoints != null;
    if (!hasRp) return null;
    const bonus = fallbackSummary?.bonusRankingPoints || {};
    return {
      blueRp: Number(fallbackSummary?.blueRankingPoints ?? 0),
      redRp: Number(fallbackSummary?.redRankingPoints ?? 0),
      blueBonusRp: Array.isArray(bonus.BLUE) ? bonus.BLUE : [],
      redBonusRp: Array.isArray(bonus.RED) ? bonus.RED : [],
    };
  }

  function formatClimbBadges(climbsList) {
    if (!Array.isArray(climbsList) || !climbsList.length) return [];
    const labels = [];
    for (const cl of climbsList) {
      const p = String(cl?.period || 'TELEOP').toUpperCase() === 'AUTO' ? 'Auto' : 'Teleop';
      const rank = Number(cl?.levelRank ?? 1) || 1;
      const lbl = `${p} L${rank}`;
      if (!labels.includes(lbl)) labels.push(lbl);
    }
    return labels;
  }

  function formatDeliveryRoutesSummary(summary = {}, rid = '') {
    const s = summary || {};
    const parts = [];
    const routes = s.deliveryRoutes || {};
    for (const status of ['ALLOWED', 'UNRESOLVED', 'VIOLATION']) {
      for (const [rId, cnt] of Object.entries(routes[status] || {})) {
        if (Number(cnt) > 0) parts.push(`${status}: ${rId} (${cnt})`);
      }
    }
    const banked = rid ? Number(s.bankedCounts?.[rid] ?? 0) : Object.values(s.bankedCounts || {}).reduce((a, b) => a + Number(b || 0), 0);
    if (banked > 0) parts.push(`banked ${banked}`);
    const hShots = Number(s.humanShots ?? 0);
    const hScored = Number(s.humanScored ?? 0);
    if (hShots > 0) parts.push(`human ${hScored}/${hShots}`);
    return parts.join(' · ');
  }

  function pointInPoly2D(x, y, poly) {
    if (!Array.isArray(poly) || poly.length < 3) return false;
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = Number(poly[i][0]), yi = Number(poly[i][1]);
      const xj = Number(poly[j][0]), yj = Number(poly[j][1]);
      const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  const PERSPECTIVE_FOV_RAD = 38 * Math.PI / 180;
  const PERSPECTIVE_FOCAL = 1 / Math.tan(PERSPECTIVE_FOV_RAD * 0.5);

  function isOrthoCamera(cam = camera) {
    return Boolean(cam?.overhead) || Math.abs((Number(cam?.elevation) || 0) - Math.PI / 2) < 1e-4;
  }

  function buildViewMatrix(w, h, cam = camera, bounds = arenaBounds) {
    const s = Math.sin(cam.azimuth), c = Math.cos(cam.azimuth);
    const l = Math.sin(cam.elevation), a = Math.cos(cam.elevation);
    const u = [-s, c, 0], v = [-l * c, -l * s, a], d = [-a * c, -a * s, -l];
    const aspect = Math.max(1, Number(w) || 1) / Math.max(1, Number(h) || 1);
    const baseScale = 0.92 * (Number(cam.zoom) || 1) / Math.max(bounds.hx, bounds.hy * aspect);
    const sx = baseScale, sy = baseScale * aspect;
    const px = (Number(cam.panX) || 0) + (Number(bounds.cx) || 0);
    const py = (Number(cam.panY) || 0) + (Number(bounds.cy) || 0);
    if (isOrthoCamera(cam)) {
      const depth = 0.032;
      const tx = -sx * (u[0] * px + u[1] * py);
      const ty = -sy * (v[0] * px + v[1] * py) - 0.04;
      const tz = -depth * (d[0] * px + d[1] * py);
      return new Float32Array([
        sx * u[0], sy * v[0], depth * d[0], 0,
        sx * u[1], sy * v[1], depth * d[1], 0,
        sx * u[2], sy * v[2], depth * d[2], 0,
        tx, ty, tz, 1,
      ]);
    }
    const dist = PERSPECTIVE_FOCAL / Math.max(1e-6, sy);
    const ex = px - dist * d[0], ey = py - dist * d[1], ez = -dist * d[2];
    const sceneRadius = Math.hypot(bounds.hx, bounds.hy, 3.0) + 6.0;
    const near = Math.max(0.35, dist - sceneRadius);
    const far = Math.max(near + 5.0, dist + sceneRadius + 10.0);
    const fx = sx * dist, fy = sy * dist;
    const A = (far + near) / (far - near);
    const B = (-2 * far * near) / (far - near);
    const uE = u[0] * ex + u[1] * ey + u[2] * ez;
    const vE = v[0] * ex + v[1] * ey + v[2] * ez;
    const dE = d[0] * ex + d[1] * ey + d[2] * ez;
    const y0 = fy * v[0] - 0.04 * d[0];
    const y1 = fy * v[1] - 0.04 * d[1];
    const y2 = fy * v[2] - 0.04 * d[2];
    return new Float32Array([
      fx * u[0], y0, A * d[0], d[0],
      fx * u[1], y1, A * d[1], d[1],
      fx * u[2], y2, A * d[2], d[2],
      -fx * uE, -(fy * vE - 0.04 * dE), B - A * dE, -dE,
    ]);
  }

  function projectWorldToScreenPct(view, pt) {
    if (!view || !Array.isArray(pt) || pt.length < 3) return null;
    const x = Number(pt[0]) || 0, y = Number(pt[1]) || 0, z = Number(pt[2]) || 0;
    const cw = view[3] * x + view[7] * y + view[11] * z + view[15];
    if (!Number.isFinite(cw) || cw <= 1e-5) return null;
    const cx = (view[0] * x + view[4] * y + view[8] * z + view[12]) / cw;
    const cy = (view[1] * x + view[5] * y + view[9] * z + view[13]) / cw;
    return [50 + 50 * cx, 50 - 50 * cy];
  }

  function screenPointToWorldRay(ndcX, ndcY, cam = camera, bounds = arenaBounds, w = 1, h = 1) {
    const s = Math.sin(cam.azimuth), c = Math.cos(cam.azimuth);
    const l = Math.sin(cam.elevation), a = Math.cos(cam.elevation);
    const u = [-s, c, 0];
    const v = [-l * c, -l * s, a];
    const d = [-a * c, -a * s, -l];
    const aspect = Math.max(1, Number(w) || 1) / Math.max(1, Number(h) || 1);
    const baseScale = 0.92 * (Number(cam.zoom) || 1) / Math.max(bounds.hx, bounds.hy * aspect);
    const sx = baseScale, sy = baseScale * aspect;
    const px = (Number(cam.panX) || 0) + (Number(bounds.cx) || 0);
    const py = (Number(cam.panY) || 0) + (Number(bounds.cy) || 0);
    if (isOrthoCamera(cam)) {
      const uCoord = (Number(ndcX) || 0) / sx + (u[0] * px + u[1] * py);
      const vCoord = ((Number(ndcY) || 0) + 0.04) / sy + (v[0] * px + v[1] * py);
      const bx = uCoord * u[0] + vCoord * v[0];
      const by = uCoord * u[1] + vCoord * v[1];
      const bz = uCoord * u[2] + vCoord * v[2];
      return {
        origin: [bx - 50 * d[0], by - 50 * d[1], bz - 50 * d[2]],
        dir: [d[0], d[1], d[2]],
      };
    }
    const dist = PERSPECTIVE_FOCAL / Math.max(1e-6, sy);
    const origin = [px - dist * d[0], py - dist * d[1], -dist * d[2]];
    const fx = sx * dist, fy = sy * dist;
    const ku = (Number(ndcX) || 0) / fx;
    const kv = ((Number(ndcY) || 0) + 0.04) / fy;
    const rx = d[0] + ku * u[0] + kv * v[0];
    const ry = d[1] + ku * u[1] + kv * v[1];
    const rz = d[2] + ku * u[2] + kv * v[2];
    const len = Math.hypot(rx, ry, rz) || 1;
    return {
      origin,
      dir: [rx / len, ry / len, rz / len],
    };
  }

  function pickFloorZoneAtXY(x, y, zones) {
    if (!Array.isArray(zones) || !zones.length) return null;
    let best = null;
    let bestArea = Infinity;
    for (const z of zones) {
      if (!Array.isArray(z?.plan) || z.plan.length < 3) continue;
      if (!pointInPoly2D(x, y, z.plan)) continue;
      const area = Math.abs(polygonArea2D(z.plan));
      if (area < bestArea) {
        bestArea = area;
        best = z;
      }
    }
    return best;
  }

  function rayHitsAabb(ray, bbox) {
    if (!ray?.origin || !ray?.dir || !Array.isArray(bbox) || bbox.length < 6) return null;
    let tmin = -Infinity, tmax = Infinity;
    for (let i = 0; i < 3; i++) {
      const o = ray.origin[i], d = ray.dir[i];
      const lo = bbox[i], hi = bbox[i + 3];
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hi) return null;
      } else {
        let t1 = (lo - o) / d;
        let t2 = (hi - o) / d;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return null;
      }
    }
    if (tmax < 0) return null;
    return { t: tmin >= 0 ? tmin : tmax };
  }

  function circleLines(cx, cy, r, z, n = 48, predicate = null) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const a0 = 2 * Math.PI * i / n, a1 = 2 * Math.PI * (i + 1) / n;
      const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0);
      const x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
      if (!predicate || (predicate(x0, y0) && predicate(x1, y1))) {
        out.push(x0, y0, z, 0, 0, 1, x1, y1, z, 0, 0, 1);
      }
    }
    return out;
  }

  function scoringZoneLines(ring, fallbackBoundary = null) {
    if (!ring) return [];
    const out = [];
    if (Array.isArray(ring.centerXY)) {
      const [cx, cy] = ring.centerXY;
      const minR = Number(ring.minRadiusM) || 0;
      const maxR = Number(ring.maxRadiusM) || 0;
      if (maxR > 0 && maxR >= minR) {
        const hasClip = Array.isArray(ring.clipPolys) && ring.clipPolys.length > 0;
        const hasBoundary = Array.isArray(fallbackBoundary) && fallbackBoundary.length >= 3;
        const inZone = (x, y) => {
          if (hasBoundary && !pointInPoly2D(x, y, fallbackBoundary)) return false;
          if (hasClip) return ring.clipPolys.some(poly => pointInPoly2D(x, y, poly));
          return true;
        };
        out.push(
          ...circleLines(cx, cy, minR, 0.009, 96, inZone),
          ...circleLines(cx, cy, maxR, 0.009, 96, inZone),
          ...circleLines(cx, cy, (minR + maxR) * 0.5, 0.008, 72, inZone),
        );
        for (let i = 0; i < 24; i++) {
          const ang = 2 * Math.PI * i / 24;
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const x0 = cx + minR * ca, y0 = cy + minR * sa;
          const x1 = cx + maxR * ca, y1 = cy + maxR * sa;
          const xm = (x0 + x1) * 0.5, ym = (y0 + y1) * 0.5;
          if (inZone(x0, y0) && inZone(xm, ym) && inZone(x1, y1)) {
            out.push(x0, y0, 0.008, 0, 0, 1, x1, y1, 0.008, 0, 0, 1);
          }
        }
      }
    }
    if (Array.isArray(ring.feasiblePolys)) {
      for (const poly of ring.feasiblePolys) {
        if (Array.isArray(poly) && poly.length >= 3) {
          out.push(...polyLines(poly, 0.011, true));
        }
      }
    }
    return out;
  }

  function interpolatePose(p0, p1, alpha) {
    if (!p0 && !p1) return [0, 0, 0, 1, 0, 0, 0];
    const a = Math.max(0, Math.min(1, Number(alpha) || 0));
    if (!p1 || a <= 0) return [p0[0], p0[1], p0[2] ?? 0, p0[3] ?? 1, p0[4] ?? 0, p0[5] ?? 0, p0[6] ?? 0];
    if (!p0 || a >= 1) return [p1[0], p1[1], p1[2] ?? 0, p1[3] ?? 1, p1[4] ?? 0, p1[5] ?? 0, p1[6] ?? 0];
    const x = p0[0] + (p1[0] - p0[0]) * a;
    const y = p0[1] + (p1[1] - p0[1]) * a;
    const z = (p0[2] ?? 0) + ((p1[2] ?? 0) - (p0[2] ?? 0)) * a;
    const qw0 = p0[3] ?? 1, qx0 = p0[4] ?? 0, qy0 = p0[5] ?? 0, qz0 = p0[6] ?? 0;
    let qw1 = p1[3] ?? 1, qx1 = p1[4] ?? 0, qy1 = p1[5] ?? 0, qz1 = p1[6] ?? 0;
    if (qw0 * qw1 + qx0 * qx1 + qy0 * qy1 + qz0 * qz1 < 0) {
      qw1 = -qw1; qx1 = -qx1; qy1 = -qy1; qz1 = -qz1;
    }
    let qw = qw0 + (qw1 - qw0) * a;
    let qx = qx0 + (qx1 - qx0) * a;
    let qy = qy0 + (qy1 - qy0) * a;
    let qz = qz0 + (qz1 - qz0) * a;
    const norm = Math.hypot(qw, qx, qy, qz) || 1;
    return [x, y, z, qw / norm, qx / norm, qy / norm, qz / norm];
  }

  function interpolatePiece(c0, c1, alpha, maxJumpM = 1.5) {
    if (!c0 && !c1) return [0, 0, 0];
    const a = Math.max(0, Math.min(1, Number(alpha) || 0));
    if (!c1 || a <= 0) return [c0[0], c0[1], c0[2]];
    if (!c0 || a >= 1) return [c1[0], c1[1], c1[2]];
    if (c0[2] < -0.5 || c1[2] < -0.5) return [c0[0], c0[1], c0[2]];
    const dx = c1[0] - c0[0], dy = c1[1] - c0[1], dz = c1[2] - c0[2];
    if (Math.hypot(dx, dy, dz) > maxJumpM) return [c0[0], c0[1], c0[2]];
    return [c0[0] + dx * a, c0[1] + dy * a, c0[2] + dz * a];
  }

  function computeDeliveryArc(startXYZ, targetXY, targetZ = 1.35, steps = 14, openingThrough = null) {
    if (!Array.isArray(startXYZ) || !Array.isArray(targetXY)) return [];
    const x0 = Number(startXYZ[0]) || 0, y0 = Number(startXYZ[1]) || 0, z0 = Number(startXYZ[2]) || 0.5;
    const tx = Number(targetXY[0]) || 0, ty = Number(targetXY[1]) || 0, tz = Number(targetZ) || 1.35;
    const distXY = Math.hypot(tx - x0, ty - y0);
    const isFront = Array.isArray(openingThrough) && openingThrough.length >= 3 && Number(openingThrough[2]) >= -0.5;
    const apexZ = isFront
      ? Math.max(z0, tz) + Math.min(0.06, distXY * 0.02)
      : Math.max(z0, tz) + Math.max(0.35, Math.min(1.6, distXY * 0.28));
    const n = Math.max(4, Math.round(steps));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const s = i / n;
      const x = x0 + (tx - x0) * s;
      const y = y0 + (ty - y0) * s;
      const z = isFront
        ? (1 - s) * z0 + s * tz + 4 * s * (1 - s) * Math.min(0.10, distXY * 0.025)
        : (1 - s) * z0 + s * tz + 4 * s * (1 - s) * (apexZ - 0.5 * (z0 + tz));
      pts.push([x, y, z]);
    }
    return pts;
  }

  function resolvePhaseLimit(limitEntries, currentPhaseId) {
    if (!Array.isArray(limitEntries) || !limitEntries.length) return null;
    if (currentPhaseId) {
      const matched = limitEntries.find(e => Array.isArray(e?.when) && e.when.includes(currentPhaseId));
      if (matched && Number.isFinite(Number(matched.mostM))) return Number(matched.mostM);
    }
    const globalEntry = limitEntries.find(
      e => !Array.isArray(e?.when) || e.when.length === 0 || e.when.includes('WHOLE_MATCH'),
    );
    if (globalEntry && Number.isFinite(Number(globalEntry.mostM))) return Number(globalEntry.mostM);
    if (!currentPhaseId) {
      const first = limitEntries[0];
      return first && Number.isFinite(Number(first.mostM)) ? Number(first.mostM) : null;
    }
    return null;
  }

  // ---- WebGL2 helpers ----

  function compileShader(kind, src) {
    const h = gl.createShader(kind);
    gl.shaderSource(h, src);
    gl.compileShader(h);
    if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(h));
    return h;
  }

  function initWebGL() {
    if (!gl) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, compileShader(gl.VERTEX_SHADER, `#version 300 es
      layout(location=0) in vec3 vertex;
      layout(location=1) in vec3 normal;
      layout(location=2) in vec3 offset;
      uniform mat4 world;
      uniform mat4 view;
      uniform vec3 tint;
      out vec3 shade;
      void main() {
        vec3 n = normalize(mat3(world) * normal);
        float light = 0.66 + 0.34 * max(0.0, dot(n, normalize(vec3(0.55, -0.58, 1.0))));
        shade = tint * light;
        gl_Position = view * (world * vec4(vertex, 1.0) + vec4(offset, 0.0));
      }`));
    gl.attachShader(prog, compileShader(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float;
      in vec3 shade;
      out vec4 outColor;
      void main() { outColor = vec4(shade, 1.0); }`));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(prog));

    const fieldProg = gl.createProgram();
    gl.attachShader(fieldProg, compileShader(gl.VERTEX_SHADER, `#version 300 es
      layout(location=0) in vec3 aPos;
      uniform mat4 uView;
      out vec3 vWorldPos;
      void main() {
        vWorldPos = aPos;
        gl_Position = uView * vec4(aPos, 1.0);
      }`));
    gl.attachShader(fieldProg, compileShader(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float;
      in vec3 vWorldPos;
      uniform vec3 uColor;
      out vec4 outColor;
      void main() {
        vec3 g = cross(dFdx(vWorldPos), dFdy(vWorldPos));
        vec3 n = length(g) > 1e-12 ? normalize(g) : vec3(0.0, 0.0, 1.0);
        float light = 0.66 + 0.34 * max(0.0, dot(n, normalize(vec3(0.55, -0.58, 1.0))));
        outColor = vec4(uColor * light, 1.0);
      }`));
    gl.linkProgram(fieldProg);
    if (!gl.getProgramParameter(fieldProg, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(fieldProg));

    const pickProg = gl.createProgram();
    gl.attachShader(pickProg, compileShader(gl.VERTEX_SHADER, `#version 300 es
      layout(location=0) in vec3 aPos;
      uniform mat4 uView;
      uniform mat4 uWorld;
      void main() {
        gl_Position = uView * uWorld * vec4(aPos, 1.0);
      }`));
    gl.attachShader(pickProg, compileShader(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float;
      uniform vec4 uPickColor;
      out vec4 outColor;
      void main() { outColor = uPickColor; }`));
    gl.linkProgram(pickProg);
    if (!gl.getProgramParameter(pickProg, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(pickProg));

    gl.useProgram(prog);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    return {
      prog,
      world: gl.getUniformLocation(prog, 'world'),
      view: gl.getUniformLocation(prog, 'view'),
      tint: gl.getUniformLocation(prog, 'tint'),
      fieldProg,
      fieldView: gl.getUniformLocation(fieldProg, 'uView'),
      fieldColor: gl.getUniformLocation(fieldProg, 'uColor'),
      pickProg,
      pickView: gl.getUniformLocation(pickProg, 'uView'),
      pickWorld: gl.getUniformLocation(pickProg, 'uWorld'),
      pickColor: gl.getUniformLocation(pickProg, 'uPickColor'),
      pickFbo: null,
      pickTex: null,
      pickDepth: null,
      pickW: 0,
      pickH: 0,
    };
  }

  function ensurePickFbo(w, h) {
    if (!gl || !glState) return false;
    if (glState.pickFbo && glState.pickW === w && glState.pickH === h) return true;
    if (glState.pickFbo) gl.deleteFramebuffer(glState.pickFbo);
    if (glState.pickTex) gl.deleteTexture(glState.pickTex);
    if (glState.pickDepth) gl.deleteRenderbuffer(glState.pickDepth);
    const fbo = gl.createFramebuffer();
    const tex = gl.createTexture();
    const depth = gl.createRenderbuffer();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    glState.pickFbo = fbo;
    glState.pickTex = tex;
    glState.pickDepth = depth;
    glState.pickW = w;
    glState.pickH = h;
    return true;
  }

  function encodePickId(id) {
    return [(id & 255) / 255, ((id >> 8) & 255) / 255, ((id >> 16) & 255) / 255, 1.0];
  }

  function decodePickPixel(px) {
    return px[0] | (px[1] << 8) | (px[2] << 16);
  }

  function uploadFieldGlb(parsed) {
    const gpuGroups = [];
    const groupByKey = {};
    if (gl && parsed?.groups) {
      for (const [key, g] of Object.entries(parsed.groups)) {
        if (!g.count) continue;
        const vbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, g.positions, gl.STATIC_DRAW);
        const ibo = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, g.indices, gl.STATIC_DRAW);
        const entry = {
          key,
          roleKey: g.roleKey || key,
          tint: g.tint || COLOR[g.roleKey || key] || COLOR.steel,
          hasMaterialColor: Boolean(g.hasMaterialColor),
          isCarpet: Boolean(g.isCarpet),
          isFlatMarking: Boolean(g.isFlatMarking),
          vbo,
          ibo,
          count: g.count,
        };
        gpuGroups.push(entry);
        groupByKey[key] = entry;
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    }
    return {
      gpuGroups,
      groupByKey,
      coveredKeys: parsed.coveredKeys,
      coveredThingSides: parsed.coveredThingSides,
      parts: parsed.parts || [],
      hasCarpet: Boolean(parsed.hasCarpet),
      hasFlatMarkings: Boolean(parsed.hasFlatMarkings),
    };
  }

  function makeBuf(data, usage = gl.STATIC_DRAW) {
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), usage);
    return buf;
  }

  function bindSurface(buf) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
  }

  function resetInstancing() {
    gl.vertexAttribDivisor(2, 0);
    gl.disableVertexAttribArray(2);
    gl.vertexAttrib3f(2, 0, 0, 0);
  }

  function setMat(model, tint) {
    gl.uniformMatrix4fv(glState.world, false, model);
    gl.uniform3fv(glState.tint, tint);
  }

  function buildSphereMesh(radius) {
    const pt = (r, c) => {
      const el = Math.PI * r / 6 - Math.PI / 2, az = 2 * Math.PI * c / 12;
      return [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)];
    };
    const data = [];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 12; j++) {
      const a = pt(i, j), b = pt(i, j + 1), c = pt(i + 1, j + 1), d = pt(i + 1, j);
      for (const n of [a, b, c, a, c, d]) data.push(n[0] * radius, n[1] * radius, n[2] * radius, n[0], n[1], n[2]);
    }
    return { buf: makeBuf(data), count: data.length / 6 };
  }

  function buildRingMesh(outerR, tubeR) {
    const major = Math.max(0.04, outerR - tubeR), minor = Math.max(0.012, tubeR);
    const segU = 16, segV = 8, data = [];
    const sample = (u, v) => {
      const cu = Math.cos(u), su = Math.sin(u), cv = Math.cos(v), sv = Math.sin(v);
      const r = major + minor * cv;
      return { p: [r * cu, r * su, minor * sv], n: [cv * cu, cv * su, sv] };
    };
    for (let i = 0; i < segU; i++) for (let j = 0; j < segV; j++) {
      const u0 = 2 * Math.PI * i / segU, u1 = 2 * Math.PI * (i + 1) / segU;
      const v0 = 2 * Math.PI * j / segV, v1 = 2 * Math.PI * (j + 1) / segV;
      const a = sample(u0, v0), b = sample(u1, v0), c = sample(u1, v1), d = sample(u0, v1);
      for (const q of [a, b, c, a, c, d]) data.push(...q.p, ...q.n);
    }
    return { buf: makeBuf(data), count: data.length / 6 };
  }

  function buildCylinderMesh(radius, height) {
    const segs = 12, hz = height * 0.5, data = [];
    for (let i = 0; i < segs; i++) {
      const a0 = 2 * Math.PI * i / segs, a1 = 2 * Math.PI * (i + 1) / segs;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      const b0 = [radius * c0, radius * s0, -hz], b1 = [radius * c1, radius * s1, -hz];
      const t0 = [radius * c0, radius * s0, hz], t1 = [radius * c1, radius * s1, hz];
      pushTri(data, b0, b1, t1);
      pushTri(data, b0, t1, t0);
      pushTri(data, [0, 0, hz], t0, t1);
      pushTri(data, [0, 0, -hz], b1, b0);
    }
    return { buf: makeBuf(data), count: data.length / 6 };
  }

  function buildBoxPieceMesh(hx, hy, hz) {
    const data = [];
    pushExtrudedBox(data, 0, 0, 0, hx, hy, hz);
    return { buf: makeBuf(data), count: data.length / 6 };
  }

  function viewMatrix(w, h) {
    return buildViewMatrix(w, h, camera, arenaBounds);
  }

  function quatToMat(x, y, z, qw, qx, qy, qz) {
    const n = Math.hypot(qw, qx, qy, qz) || 1;
    const w = qw / n, i = qx / n, j = qy / n, k = qz / n;
    return new Float32Array([
      1 - 2 * (j * j + k * k), 2 * (i * j + k * w), 2 * (i * k - j * w), 0,
      2 * (i * j - k * w), 1 - 2 * (i * i + k * k), 2 * (j * k + i * w), 0,
      2 * (i * k + j * w), 2 * (j * k - i * w), 1 - 2 * (i * i + j * j), 0,
      x, y, z, 1,
    ]);
  }

  function offsetMat(base, off) {
    const m = new Float32Array(base);
    m[12] += base[0] * off[0] + base[4] * off[1] + base[8] * off[2];
    m[13] += base[1] * off[0] + base[5] * off[1] + base[9] * off[2];
    m[14] += base[2] * off[0] + base[6] * off[1] + base[10] * off[2];
    return m;
  }

  function rotateZLocal(base, yawRad) {
    const m = new Float32Array(base);
    const c = Math.cos(yawRad), s = Math.sin(yawRad);
    for (let r = 0; r < 3; r++) {
      const a0 = base[r], a1 = base[4 + r];
      m[r] = a0 * c + a1 * s;
      m[4 + r] = -a0 * s + a1 * c;
    }
    return m;
  }

  function wireBoxVerts(hx, hy, z0, z1) {
    const c = [
      [-hx, -hy, z0], [hx, -hy, z0], [hx, hy, z0], [-hx, hy, z0],
      [-hx, -hy, z1], [hx, -hy, z1], [hx, hy, z1], [-hx, hy, z1],
    ];
    const edges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
    const out = [];
    for (const [a, b] of edges) out.push(...c[a], 0, 0, 1, ...c[b], 0, 0, 1);
    return out;
  }

  function polyLines(pts, z, closed = true) {
    const out = [];
    if (!Array.isArray(pts) || pts.length < 2) return out;
    const count = (closed && pts.length >= 3) ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) continue;
      out.push(a[0], a[1], z, 0, 0, 1, b[0], b[1], z, 0, 0, 1);
    }
    return out;
  }

  function computeArenaBounds() {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const extend = (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };
    if (Array.isArray(trace?.fieldBoundary) && trace.fieldBoundary.length >= 3) {
      for (const pt of trace.fieldBoundary) extend(Number(pt[0]), Number(pt[1]));
    }
    if (!Number.isFinite(minX)) {
      for (const m of trace?.viewerMeshes || []) {
        if (m.body !== 'world') continue;
        if (Array.isArray(m.plan)) for (const pt of m.plan) extend(Number(pt[0]), Number(pt[1]));
        else if (m.pos && m.size) {
          extend(m.pos[0] - m.size[0], m.pos[1] - m.size[1]);
          extend(m.pos[0] + m.size[0], m.pos[1] + m.size[1]);
        }
      }
      const first = trace?.frames?.[0];
      for (const pose of Object.values(first?.robotPoses || {})) extend(pose[0], pose[1]);
      for (const pt of first?.centersM || []) extend(pt[0], pt[1]);
    }
    if (!Number.isFinite(minX)) { minX = -8.2; maxX = 8.2; minY = -4.0; maxY = 4.0; }
    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5;
    arenaBounds = {
      minX: minX - 0.35, maxX: maxX + 0.35, minY: minY - 0.35, maxY: maxY + 0.35,
      cx, cy, hx: Math.max(4.5, (maxX - minX) * 0.56), hy: Math.max(3.2, (maxY - minY) * 0.62),
    };
  }

  function buildSceneGL() {
    if (!gl || !glState || !trace) return null;
    if (sceneGL) {
      for (const b of sceneGL.buffersToFree) if (b) gl.deleteBuffer(b);
    }
    const buffersToFree = [];
    const track = buf => { buffersToFree.push(buf); return buf; };

    const boundary = (Array.isArray(trace.fieldBoundary) && trace.fieldBoundary.length >= 3)
      ? trace.fieldBoundary.map(p => [Number(p[0]), Number(p[1])])
      : [
          [arenaBounds.minX + 0.35, arenaBounds.minY + 0.35],
          [arenaBounds.maxX - 0.35, arenaBounds.minY + 0.35],
          [arenaBounds.maxX - 0.35, arenaBounds.maxY - 0.35],
          [arenaBounds.minX + 0.35, arenaBounds.maxY - 0.35],
        ];
    const floorTris = [];
    for (const [a, b, c] of earClip2D(boundary)) {
      pushTri(floorTris, [a[0], a[1], -0.002], [b[0], b[1], -0.002], [c[0], c[1], -0.002]);
    }

    const fm = trace.fieldMarkings || {};
    const hasNativeLines = Array.isArray(fm.whiteLines) || Array.isArray(fm.blueLines) || Array.isArray(fm.redLines);
    const whiteLines = [], blueLines = [], redLines = [];
    if (hasNativeLines) {
      for (const pl of fm.whiteLines || []) whiteLines.push(...polyLines(pl, 0.004, false));
      for (const pl of fm.blueLines || []) blueLines.push(...polyLines(pl, 0.005, false));
      for (const pl of fm.redLines || []) redLines.push(...polyLines(pl, 0.005, false));
    } else {
      const midX = (arenaBounds.minX < 0 && arenaBounds.maxX > 0) ? 0 : arenaBounds.cx;
      whiteLines.push(
        ...polyLines(boundary, 0.004, true),
        midX, arenaBounds.minY + 0.35, 0.004, 0, 0, 1, midX, arenaBounds.maxY - 0.35, 0.004, 0, 0, 1,
      );
      for (const z of fm.zones || []) {
        if (!Array.isArray(z.plan) || z.plan.length < 3) continue;
        const dest = z.alliance === 'BLUE' ? blueLines : (z.alliance === 'RED' ? redLines : whiteLines);
        dest.push(...polyLines(z.plan, 0.005, true));
      }
    }

    // Group world fixture meshes by tint category; extrude traversable ramps as symmetric 3D ridges
    // Skip items already covered by a hydrated 3D field .glb so hybrid authored-only fixtures remain visible.
    const worldBuckets = {};
    const worldItems = [];
    const addTo = (k, fn) => {
      if (!worldBuckets[k]) worldBuckets[k] = [];
      const arr = worldBuckets[k];
      const startVert = arr.length / 6;
      fn(arr);
      return { startVert, vertCount: arr.length / 6 - startVert };
    };
    const computeMeshBbox = m => {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      if (Array.isArray(m.plan) && m.plan.length >= 3 && Array.isArray(m.band)) {
        for (const p of m.plan) {
          const x = Number(p[0]), y = Number(p[1]);
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
        minZ = Number(m.band[0]) || 0;
        maxZ = Math.max(minZ + 0.015, Number(m.band[1]) || 0.05);
      } else if (m.pos && m.size) {
        minX = m.pos[0] - m.size[0]; maxX = m.pos[0] + m.size[0];
        minY = m.pos[1] - m.size[1]; maxY = m.pos[1] + m.size[1];
        minZ = m.pos[2] - m.size[2]; maxZ = m.pos[2] + m.size[2];
      }
      return Number.isFinite(minX) ? [minX, minY, minZ, maxX, maxY, maxZ] : null;
    };
    const coveredKeys = activeFieldGlb?.coveredKeys || null;
    const coveredThingSides = activeFieldGlb?.coveredThingSides || null;
    for (const m of trace.viewerMeshes || []) {
      if (shouldSkipWorldMesh(m, coveredKeys, coveredThingSides)) continue;
      const key = classifyWorldGroup(m);
      let span = null;
      if (Boolean(m.traversable) && Array.isArray(m.plan) && Array.isArray(m.band)) {
        span = addTo(key, arr => buildRampPrismMesh(arr, m.plan, m.band, m.slopeDeg));
      } else if (Array.isArray(m.plan) && Array.isArray(m.band)) {
        span = addTo(key, arr => pushExtrudedPolygon(arr, m.plan, m.band));
      } else if (m.pos && m.size) {
        span = addTo(key, arr => pushExtrudedBox(arr, m.pos[0], m.pos[1], m.pos[2], m.size[0], m.size[1], m.size[2]));
      }
      if (span && span.vertCount > 0) {
        const bbox = computeMeshBbox(m);
        worldItems.push({
          source: 'world2d',
          groupKey: key,
          vertStart: span.startVert,
          vertCount: span.vertCount,
          itemKey: normalizeWorldItemKey(m),
          name: m.name || m.thing || 'fixture',
          thing: m.thing || null,
          kind: m.traversable ? 'ramp' : 'fixture',
          alliance: m.alliance || null,
          targetAlliance: m.targetAlliance || null,
          band: Array.isArray(m.band) ? m.band : null,
          bbox,
          center: bbox ? [(bbox[0] + bbox[3]) * 0.5, (bbox[1] + bbox[4]) * 0.5, (bbox[2] + bbox[5]) * 0.5] : (m.pos || [0, 0, 0]),
        });
      }
    }
    const worldGroupByKey = {};
    const worldGroups = Object.entries(worldBuckets).map(([key, verts]) => {
      const grp = {
        key,
        tint: COLOR[key] || COLOR.steel,
        buf: track(makeBuf(verts)),
        count: verts.length / 6,
      };
      worldGroupByKey[key] = grp;
      return grp;
    });

    // Pickable triangles for scoring openings (outline polygon or 0.48 m disc around center)
    const openingsPickVerts = [];
    const openingItems = [];
    for (const op of trace.fieldMarkings?.openings || []) {
      const vertStart = openingsPickVerts.length / 6;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      const extPt = p => {
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[2] < minZ) minZ = p[2];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
        if (p[2] > maxZ) maxZ = p[2];
      };
      if (Array.isArray(op.outline) && op.outline.length >= 3) {
        const pts = op.outline.map(p => [Number(p[0]) || 0, Number(p[1]) || 0, (Number(p[2]) || 0) + 0.008]);
        for (const p of pts) extPt(p);
        for (let i = 1; i < pts.length - 1; i++) {
          pushTri(openingsPickVerts, pts[0], pts[i], pts[i + 1]);
          pushTri(openingsPickVerts, pts[0], pts[i + 1], pts[i]);
        }
      } else if (Array.isArray(op.center) && op.center.length >= 3) {
        const cx = Number(op.center[0]) || 0, cy = Number(op.center[1]) || 0, cz = (Number(op.center[2]) || 0) + 0.01;
        const r = 0.48, segs = 16;
        extPt([cx - r, cy - r, cz]); extPt([cx + r, cy + r, cz]);
        for (let i = 0; i < segs; i++) {
          const a0 = 2 * Math.PI * i / segs, a1 = 2 * Math.PI * (i + 1) / segs;
          const p1 = [cx + r * Math.cos(a0), cy + r * Math.sin(a0), cz];
          const p2 = [cx + r * Math.cos(a1), cy + r * Math.sin(a1), cz];
          pushTri(openingsPickVerts, [cx, cy, cz], p1, p2);
          pushTri(openingsPickVerts, [cx, cy, cz], p2, p1);
        }
      }
      const vertCount = openingsPickVerts.length / 6 - vertStart;
      if (vertCount > 0) {
        const bbox = Number.isFinite(minX) ? [minX, minY, minZ, maxX, maxY, maxZ] : null;
        const opName = op.name || 'opening';
        openingItems.push({
          source: 'opening',
          vertStart,
          vertCount,
          name: opName,
          thing: opName.split(/\s+/)[0] || 'opening',
          kind: 'opening',
          alliance: op.alliance || null,
          targetAlliance: op.targetAlliance || null,
          outline: op.outline || null,
          center: Array.isArray(op.center) && op.center.length >= 3
            ? op.center.map(Number)
            : (bbox ? [(bbox[0] + bbox[3]) * 0.5, (bbox[1] + bbox[4]) * 0.5, (bbox[2] + bbox[5]) * 0.5] : [0, 0, 0]),
          bbox,
        });
      }
    }
    const openingsPickBuf = openingsPickVerts.length ? track(makeBuf(openingsPickVerts)) : null;

    // Articulated 3D Concept Bot sub-meshes per robot (multi-face intake, turret pivot, 2-axis hook)
    const firstPoses = trace.frames?.[0]?.robotPoses || {};
    const robotMeshes = {};
    for (const rid of Object.keys(firstPoses)) {
      const spec = trace.robotSpecs?.[rid] || {};
      const hx = Math.max(0.24, Number(spec.frameHalfXM) || 0.34);
      const hy = Math.max(0.24, Number(spec.frameHalfYM) || 0.34);
      const bmp = Math.max(0.04, Number(spec.bumperM) || 0.08);
      const stowedH = Math.max(0.28, Number(spec.stowedHeightM) || 0.50);
      const maxH = Math.max(stowedH, Number(spec.maxHeightM) || stowedH);
      const alliance = String(spec.alliance || (rid.startsWith('R') ? 'RED' : 'BLUE')).toUpperCase();

      const localTopCap = Math.max(0.23, stowedH - 0.055);
      const bumperV = [], chassisV = [];
      pushExtrudedBox(bumperV, 0, 0, 0.095, hx + bmp, hy + bmp, 0.065);
      pushExtrudedBox(chassisV, 0, 0, 0.12, hx, hy, 0.09);

      // Partitioned/stepped open-top walled hopper panels (hopperPanelsM) with 5-panel hopperBoundsM fallback.
      const hopperGeom = buildHopperPanelGeometry(spec, hx, hy, stowedH);
      const hopperV = hopperGeom.verts;
      const hz1 = hopperGeom.hz1;

      const parts = [
        { role: 'bumper', tint: alliance === 'RED' ? COLOR.red : COLOR.blue, buf: track(makeBuf(bumperV)), count: bumperV.length / 6 },
        { role: 'chassis', tint: COLOR.chassis, buf: track(makeBuf(chassisV)), count: chassisV.length / 6 },
        { role: 'hopper', tint: COLOR.hopper, buf: track(makeBuf(hopperV)), count: hopperV.length / 6 },
      ];

      // Multi-face intake ports (omitted for Day-1 rough-cut placeholder boxes)
      if (!spec.roughBoxOnly) {
        const inputs = Array.isArray(spec.inputs) && spec.inputs.length ? spec.inputs : [{ axis: [1, 0, 0], widthM: hy * 1.5 }];
        inputs.forEach((inp, idx) => {
          const rawAx = Array.isArray(inp.axis) ? inp.axis : [1, 0, 0];
          const mag = Math.hypot(rawAx[0] || 0, rawAx[1] || 0) || 1;
          const nx = (rawAx[0] || 0) / mag, ny = (rawAx[1] || 0) / mag;
          const intakeV = [];
          if (Math.abs(nx) >= Math.abs(ny)) {
            const sign = nx < 0 ? -1 : 1;
            const halfW = Math.min(hy * 0.88, Math.max(0.14, (Number(inp.widthM) || hy * 1.5) * 0.5));
            pushExtrudedBox(intakeV, sign * (hx + bmp + 0.05), 0, 0.14, 0.05, halfW, 0.05);
          } else {
            const sign = ny < 0 ? -1 : 1;
            const halfW = Math.min(hx * 0.88, Math.max(0.14, (Number(inp.widthM) || hx * 1.5) * 0.5));
            pushExtrudedBox(intakeV, 0, sign * (hy + bmp + 0.05), 0.14, halfW, 0.05, 0.05);
          }
          parts.push({
            role: 'intake',
            index: idx,
            axis: [nx, ny, 0],
            tint: COLOR.intake,
            buf: track(makeBuf(intakeV)),
            count: intakeV.length / 6,
          });
        });
      }

      // Compact turret or fixed ranged launcher using exact turretMountM / releaseHeightM
      if (spec.hasRanged !== false) {
        const turretGeom = buildTurretMountGeometry(spec, hx, hy, stowedH, localTopCap, hz1);
        parts.push({
          role: 'turret',
          pivot: turretGeom.pivot,
          tint: COLOR.shooter,
          buf: track(makeBuf(turretGeom.verts)),
          count: turretGeom.verts.length / 6,
        });
      }

      // 2-axis endgame hook (stowed strictly within localTopCap)
      if (spec.hasEndgame || spec.hook) {
        const hookV = [];
        const hookHz = 0.075;
        const rawHook = spec.hook && Array.isArray(spec.hook.homeM) ? spec.hook : null;
        const hookSpec = rawHook ? {
          ...rawHook,
          homeM: [
            Number(rawHook.homeM[0]) || 0,
            Number(rawHook.homeM[1]) || 0,
            Math.max(0.20, Math.min(Number(rawHook.homeM[2]) || 0.35, localTopCap - hookHz)),
          ],
        } : null;
        if (hookSpec) {
          pushExtrudedBox(hookV, 0, 0, 0, 0.045, hy * 0.38, hookHz);
        } else {
          const hz = Math.max(0.22, Math.min(localTopCap - hookHz, stowedH * 0.76));
          pushExtrudedBox(hookV, -hx * 0.55, 0, hz, 0.04, hy * 0.45, hookHz);
        }
        parts.push({
          role: 'hook',
          hookSpec,
          tint: COLOR.hook,
          buf: track(makeBuf(hookV)),
          count: hookV.length / 6,
        });
      }

      robotMeshes[rid] = {
        alliance,
        hx: hx + bmp,
        hy: hy + bmp,
        stowedH,
        maxH,
        conceptName: spec.name || rid,
        capacity: spec.capacity ?? null,
        parts,
      };
    }

    // Typed per-kind 3D game-piece mesh library (supports multi-piece seasons via trace.pieceShapes + trace.stockKinds)
    const buildPieceKindEntry = (shapeRaw, rRaw, hRaw, multiKind) => {
      const sh = String(shapeRaw || 'sphere').toLowerCase();
      const r = Math.max(0.03, Number(rRaw) || 0.075);
      const h = Math.max(0.04, Number(hRaw) || (sh === 'ring' ? 0.05 : 2 * r));
      let meshObj;
      let tint = COLOR.pieceDefault;
      if (sh === 'ring' || sh === 'torus') {
        meshObj = buildRingMesh(Math.max(r, 0.15), Math.max(0.022, h * 0.48));
        tint = COLOR.pieceRing;
      } else if (sh === 'cylinder' || sh === 'tube' || sh === 'cone') {
        meshObj = buildCylinderMesh(Math.max(0.04, r), Math.max(0.18, h));
        tint = COLOR.pieceTube;
      } else if (sh === 'box' || sh === 'cube') {
        meshObj = buildBoxPieceMesh(r, r, h * 0.5);
        tint = COLOR.pieceAlt;
      } else {
        meshObj = buildSphereMesh(r);
        tint = (multiKind && r >= 0.14) ? [0.16, 0.80, 0.68] : COLOR.pieceDefault;
      }
      track(meshObj.buf);
      return { mesh: meshObj, tint, shape: sh };
    };
    const rawShapes = (trace.pieceShapes && typeof trace.pieceShapes === 'object') ? trace.pieceShapes : {};
    const shapeKeys = Object.keys(rawShapes);
    const multiKind = shapeKeys.length > 1;
    const pieceMeshesByKind = {};
    for (const k of shapeKeys) {
      const info = rawShapes[k] || {};
      pieceMeshesByKind[k] = buildPieceKindEntry(info.shape, info.radiusM, info.heightM, multiKind);
    }
    const rawShapeFallback = buildPieceKindEntry(trace.pieceShape || 'sphere', trace.pieceRadiusM || 0.075, null, false);
    const preferTypedDefault = shapeKeys.length > 0 && (
      !trace.pieceShape
      || (String(trace.pieceShape).toLowerCase() === 'sphere' && shapeKeys.every(k => String(rawShapes[k]?.shape || '').toLowerCase() !== 'sphere'))
    );
    const defaultPieceEntry = preferTypedDefault ? pieceMeshesByKind[shapeKeys[0]] : rawShapeFallback;
    pieceMeshesByKind.__default__ = defaultPieceEntry;
    const pieceMesh = defaultPieceEntry.mesh;
    const pieceTint = defaultPieceEntry.tint;

    // Rule-counted Drive Team & Human Player mannequins (1.72 m ergonomic silhouette, animated via frame.humanPoses)
    const manLegsV = [], manTorsoHpV = [], manTorsoCarryV = [], manTorsoCrewV = [], manHeadV = [];
    pushExtrudedBox(manLegsV, 0, -0.09, 0.43, 0.065, 0.065, 0.43);
    pushExtrudedBox(manLegsV, 0, 0.09, 0.43, 0.065, 0.065, 0.43);
    pushExtrudedBox(manTorsoHpV, 0, 0, 1.15, 0.10, 0.20, 0.29);
    pushExtrudedBox(manTorsoHpV, 0.16, -0.23, 1.18, 0.15, 0.045, 0.045);
    pushExtrudedBox(manTorsoHpV, 0.16, 0.23, 1.18, 0.15, 0.045, 0.045);
    pushExtrudedBox(manTorsoCarryV, 0, 0, 1.15, 0.10, 0.20, 0.29);
    pushExtrudedBox(manTorsoCarryV, 0.22, -0.22, 1.28, 0.18, 0.048, 0.048);
    pushExtrudedBox(manTorsoCarryV, 0.22, 0.22, 1.28, 0.18, 0.048, 0.048);
    pushExtrudedBox(manTorsoCrewV, 0, 0, 1.15, 0.10, 0.20, 0.29);
    pushExtrudedBox(manTorsoCrewV, 0.07, -0.23, 1.06, 0.07, 0.045, 0.18);
    pushExtrudedBox(manTorsoCrewV, 0.07, 0.23, 1.06, 0.07, 0.045, 0.18);
    pushExtrudedBox(manHeadV, 0, 0, 1.57, 0.095, 0.095, 0.105);
    const mannequinMeshes = {
      legs: { buf: track(makeBuf(manLegsV)), count: manLegsV.length / 6 },
      torsoHp: { buf: track(makeBuf(manTorsoHpV)), count: manTorsoHpV.length / 6 },
      torsoCarry: { buf: track(makeBuf(manTorsoCarryV)), count: manTorsoCarryV.length / 6 },
      torsoCrew: { buf: track(makeBuf(manTorsoCrewV)), count: manTorsoCrewV.length / 6 },
      head: { buf: track(makeBuf(manHeadV)), count: manHeadV.length / 6 },
    };
    const mannequins = [];
    for (const hm of trace.humanMannequins || []) {
      if (!Array.isArray(hm?.pos) || hm.pos.length < 2) continue;
      const yaw = Number(hm.yawRad) || 0;
      const c = Math.cos(yaw * 0.5), s = Math.sin(yaw * 0.5);
      const al = String(hm.alliance || 'BLUE').toUpperCase();
      const isHp = String(hm.role || '') === 'human_player';
      const carryEntry = (hm.pieceKind && pieceMeshesByKind[hm.pieceKind]) || defaultPieceEntry;
      mannequins.push({
        id: hm.id || null,
        alliance: al,
        role: hm.role || null,
        station: hm.station || null,
        pieceKind: hm.pieceKind || null,
        heightM: Number(hm.heightM) || 1.72,
        basePos: [Number(hm.pos[0]) || 0, Number(hm.pos[1]) || 0, Number(hm.pos[2]) || 0],
        baseYaw: yaw,
        model: quatToMat(Number(hm.pos[0]) || 0, Number(hm.pos[1]) || 0, Number(hm.pos[2]) || 0, c, 0, 0, s),
        isHp,
        torsoTint: isHp
          ? (al === 'RED' ? COLOR.mannequinRed : COLOR.mannequinBlue)
          : (al === 'RED' ? COLOR.mannequinCrewRed : COLOR.mannequinCrewBlue),
        pieceCarryMesh: carryEntry.mesh,
        pieceCarryTint: carryEntry.tint,
      });
    }

    const pickTable = [null];
    for (const part of activeFieldGlb?.parts || []) {
      pickTable.push({ source: 'glb', ...part });
    }
    for (const item of worldItems) {
      pickTable.push(item);
    }
    for (const item of openingItems) {
      pickTable.push(item);
    }
    mannequins.forEach((hm, idx) => {
      pickTable.push({
        source: 'mannequin',
        mannequinIdx: idx,
        id: hm.id,
        name: hm.id || `mannequin ${idx + 1}`,
        thing: hm.role || 'mannequin',
        kind: 'mannequin',
        alliance: hm.alliance,
        role: hm.role,
        station: hm.station,
        center: [hm.basePos[0], hm.basePos[1], hm.basePos[2] + hm.heightM],
      });
    });

    return {
      buffersToFree,
      floor: { buf: track(makeBuf(floorTris)), count: floorTris.length / 6 },
      white: { buf: track(makeBuf(whiteLines)), count: whiteLines.length / 6 },
      blue: { buf: track(makeBuf(blueLines)), count: blueLines.length / 6 },
      red: { buf: track(makeBuf(redLines)), count: redLines.length / 6 },
      worldGroups,
      worldGroupByKey,
      openingsPickBuf,
      pickTable,
      robotMeshes,
      mannequinMeshes,
      mannequins,
      pieceMesh,
      pieceTint,
      pieceMeshesByKind,
      instancesBuf: track(gl.createBuffer()),
      overlayBuf: track(gl.createBuffer()),
      trailBuf: track(gl.createBuffer()),
    };
  }

  function drawLinesGL(verts, model, tint, mode = gl.LINES) {
    if (!verts.length) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, sceneGL.overlayBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.DYNAMIC_DRAW);
    bindSurface(sceneGL.overlayBuf);
    resetInstancing();
    setMat(model, tint);
    gl.drawArrays(mode, 0, verts.length / 6);
  }

  // ---- Frame lookup & interpolation ----

  function findFrameBracket(t) {
    const frames = trace?.frames || [];
    if (!frames.length) return { i0: 0, i1: 0, alpha: 0 };
    if (frames.length === 1 || t <= Number(frames[0].t || 0)) return { i0: 0, i1: 0, alpha: 0 };
    const lastIdx = frames.length - 1;
    if (t >= Number(frames[lastIdx].t || 0)) return { i0: lastIdx, i1: lastIdx, alpha: 0 };
    let lo = 0, hi = lastIdx;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (Number(frames[mid].t || 0) <= t + 1e-9) lo = mid;
      else hi = mid - 1;
    }
    const i0 = lo;
    const i1 = Math.min(lastIdx, i0 + 1);
    const t0 = Number(frames[i0].t || 0);
    const t1 = Number(frames[i1].t || t0);
    const alpha = t1 > t0 + 1e-9 ? Math.max(0, Math.min(1, (t - t0) / (t1 - t0))) : 0;
    return { i0, i1, alpha };
  }

  function interpolateHumanPose(baseMan, f0, f1, alpha) {
    const bp = Array.isArray(baseMan?.pos) ? baseMan.pos : [0, 0, 0];
    const baseZ = Number(bp[2]) || 0;
    const byaw = Number(baseMan?.yawRad) || 0;
    const id = baseMan?.id;
    const p0 = id ? f0?.humanPoses?.[id] : null;
    const p1 = id ? f1?.humanPoses?.[id] : null;
    if (!Array.isArray(p0) && !Array.isArray(p1)) {
      return [Number(bp[0]) || 0, Number(bp[1]) || 0, baseZ, byaw, 0];
    }
    const norm = (p) => {
      if (p.length >= 5) {
        return [Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0, Number(p[3]) || 0, Number(p[4]) || 0];
      }
      if (p.length === 4) {
        return [Number(p[0]) || 0, Number(p[1]) || 0, baseZ, Number(p[2]) || 0, Number(p[3]) || 0];
      }
      return [Number(p[0]) || 0, Number(p[1]) || 0, baseZ, byaw, 0];
    };
    const a = norm(Array.isArray(p0) ? p0 : p1);
    const b = Array.isArray(p1) ? norm(p1) : a;
    const t = Math.max(0, Math.min(1, Number(alpha) || 0));
    const x = a[0] + (b[0] - a[0]) * t;
    const y = a[1] + (b[1] - a[1]) * t;
    const z = a[2] + (b[2] - a[2]) * t;
    const y0 = a[3];
    const y1 = b[3];
    const dy = Math.atan2(Math.sin(y1 - y0), Math.cos(y1 - y0));
    const yaw = y0 + dy * t;
    const carrying = (t < 0.5 ? a : b)[4];
    return [x, y, z, yaw, carrying];
  }

  function buildInterpolatedFrame(t) {
    const { i0, i1, alpha } = findFrameBracket(t);
    const f0 = trace.frames[i0];
    const f1 = trace.frames[i1];
    const aiFrame = trace.aiFrames?.[Math.min(i0, (trace.aiFrames?.length || 1) - 1)] || null;
    const buildHumans = (a) => {
      if (!trace.humanMannequins?.length) return undefined;
      const out = {};
      for (const hm of trace.humanMannequins) {
        if (hm?.id) out[hm.id] = interpolateHumanPose(hm, f0, f1, a);
      }
      return out;
    };
    if (i0 === i1 || alpha <= 1e-5) {
      const humanPoses = buildHumans(0);
      return { frame: humanPoses ? { ...f0, t, humanPoses } : { ...f0, t }, aiFrame, i0 };
    }
    const robotPoses = {};
    for (const [rid, p0] of Object.entries(f0.robotPoses || {})) {
      robotPoses[rid] = interpolatePose(p0, f1.robotPoses?.[rid], alpha);
    }
    const frameDt = Math.max(0.04, (Number(f1?.t) || 0) - (Number(f0?.t) || 0));
    const maxJumpM = Math.max(1.8, 18.0 * frameDt);
    const c0s = f0.centersM || [];
    const c1s = f1.centersM || [];
    const centersM = new Array(c0s.length);
    for (let i = 0; i < c0s.length; i++) {
      centersM[i] = interpolatePiece(c0s[i], c1s[i], alpha, maxJumpM);
    }
    let pieceQuats = null;
    if (f0.pieceQuats || f1.pieceQuats) {
      pieceQuats = {};
      const q0Map = f0.pieceQuats || {};
      const q1Map = f1.pieceQuats || {};
      for (const key of Object.keys(q0Map)) {
        const qa = q0Map[key], qb = q1Map[key];
        if (qa && qb) {
          const dot = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
          const sg = dot < 0 ? -1 : 1;
          const qw = qa[0] + (sg * qb[0] - qa[0]) * alpha;
          const qx = qa[1] + (sg * qb[1] - qa[1]) * alpha;
          const qy = qa[2] + (sg * qb[2] - qa[2]) * alpha;
          const qz = qa[3] + (sg * qb[3] - qa[3]) * alpha;
          const n = Math.hypot(qw, qx, qy, qz) || 1;
          pieceQuats[key] = [qw / n, qx / n, qy / n, qz / n];
        } else if (qa) {
          pieceQuats[key] = qa;
        }
      }
    }
    const humanPoses = buildHumans(alpha);
    const outFrame = pieceQuats ? { t, robotPoses, centersM, pieceQuats } : { t, robotPoses, centersM };
    if (humanPoses) outFrame.humanPoses = humanPoses;
    return { frame: outFrame, aiFrame, i0 };
  }

  function sideOpen(side, aiFrame, t) {
    const normSide = String(side || '').toUpperCase();
    if (aiFrame?.robots) {
      for (const [rid, st] of Object.entries(aiFrame.robots)) {
        const al = String(trace.robotSpecs?.[rid]?.alliance || (rid.startsWith('R') ? 'RED' : 'BLUE')).toUpperCase();
        if (al === normSide && typeof st.windowOpen === 'boolean') return st.windowOpen;
      }
    }
    const windows = trace?.activeCreditWindows;
    if (Array.isArray(windows) && windows.length) {
      const matching = windows.filter(w => !w.alliance || String(w.alliance).toUpperCase() === normSide);
      if (matching.length) return matching.some(w => t >= w.start && t <= w.end);
    }
    return true;
  }

  function currentPhaseAt(t) {
    const phases = Array.isArray(trace?.phases) ? trace.phases : [];
    if (!phases.length) return null;
    return phases.find(p => t >= Number(p.start) - 1e-9 && t < Number(p.end)) || phases[phases.length - 1];
  }

  function drawSelectedTrail(stockIdx, currentPos, t) {
    if (stockIdx == null || stockIdx < 0 || !trace?.frames?.length) return;
    const startT = selectedEvent?.captureAt ?? selectedEvent?.releaseAt ?? selectedEvent?.at ?? t;
    const { i0: startIdx } = findFrameBracket(startT);
    const { i0: endIdx } = findFrameBracket(t);
    if (endIdx < startIdx) return;

    let strip = [];
    let prev = null;
    const flush = () => {
      if (strip.length >= 12) {
        gl.bindBuffer(gl.ARRAY_BUFFER, sceneGL.trailBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(strip), gl.DYNAMIC_DRAW);
        bindSurface(sceneGL.trailBuf);
        resetInstancing();
        setMat(IDENTITY, COLOR.trail);
        gl.drawArrays(gl.LINE_STRIP, 0, strip.length / 6);
      }
      strip = [];
    };
    const pushPt = p => {
      if (!p) return;
      if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]) > 1.5) {
        flush();
      }
      strip.push(p[0], p[1], p[2] + 0.008, 0, 0, 1);
      prev = p;
    };
    for (let k = startIdx; k <= endIdx; k++) {
      pushPt(trace.frames[k]?.centersM?.[stockIdx]);
    }
    if (currentPos) pushPt(currentPos);
    flush();
  }

  function drawWebGL(frame, aiFrame) {
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const view = viewMatrix(w, h);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0.078, 0.153, 0.275, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(glState.prog);
    gl.uniformMatrix4fv(glState.view, false, view);
    resetInstancing();

    const t = Number(frame.t || 0);
    const blueOpen = sideOpen('BLUE', aiFrame, t);
    const redOpen = sideOpen('RED', aiFrame, t);

    // Floor & tape lines (use official GLB carpet when present; keep synthetic floor as fallback)
    if (!activeFieldGlb?.hasCarpet) {
      bindSurface(sceneGL.floor.buf);
      setMat(IDENTITY, COLOR.floor);
      gl.drawArrays(gl.TRIANGLES, 0, sceneGL.floor.count);
    }
    for (const [layer, tint] of [
      [sceneGL.white, COLOR.marking],
      [sceneGL.blue, COLOR.blueTape],
      [sceneGL.red, COLOR.redTape],
    ]) {
      if (!layer.count) continue;
      bindSurface(layer.buf);
      setMat(IDENTITY, tint);
      gl.drawArrays(gl.LINES, 0, layer.count);
    }

    // Hydrated indexed 3D field CAD groups with GPU dFdx/dFdy flat normals and live target dimming
    if (activeFieldGlb?.gpuGroups?.length) {
      gl.useProgram(glState.fieldProg);
      gl.uniformMatrix4fv(glState.fieldView, false, view);
      gl.disableVertexAttribArray(1);
      gl.disableVertexAttribArray(2);
      gl.enableVertexAttribArray(0);
      const drawFieldGroup = grp => {
        if (!grp.count) return;
        let tint = grp.tint;
        const rk = grp.roleKey || grp.key;
        if (rk === 'targetBlue' && !blueOpen) {
          tint = grp.hasMaterialColor ? [tint[0] * 0.55, tint[1] * 0.55, tint[2] * 0.55] : COLOR.targetBlueDim;
        }
        if (rk === 'targetRed' && !redOpen) {
          tint = grp.hasMaterialColor ? [tint[0] * 0.55, tint[1] * 0.55, tint[2] * 0.55] : COLOR.targetRedDim;
        }
        gl.uniform3fv(glState.fieldColor, tint);
        gl.bindBuffer(gl.ARRAY_BUFFER, grp.vbo);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, grp.ibo);
        gl.drawElements(gl.TRIANGLES, grp.count, gl.UNSIGNED_INT, 0);
      };
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1.5, 1.5);
      for (const grp of activeFieldGlb.gpuGroups) if (grp.isCarpet) drawFieldGroup(grp);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      for (const grp of activeFieldGlb.gpuGroups) if (!grp.isCarpet) drawFieldGroup(grp);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
      gl.useProgram(glState.prog);
      gl.uniformMatrix4fv(glState.view, false, view);
      resetInstancing();
    }

    // Native 3D field structures with live target dimming (or hybrid 2.5D items not in field .glb)
    for (const grp of sceneGL.worldGroups) {
      if (!grp.count) continue;
      let tint = grp.tint;
      if (grp.key === 'targetBlue' && !blueOpen) tint = COLOR.targetBlueDim;
      if (grp.key === 'targetRed' && !redOpen) tint = COLOR.targetRedDim;
      bindSurface(grp.buf);
      setMat(IDENTITY, tint);
      gl.drawArrays(gl.TRIANGLES, 0, grp.count);
    }

    // Rule-counted Drive Team & Human Player mannequins (animated per frame via frame.humanPoses)
    if (sceneGL.mannequins?.length && sceneGL.mannequinMeshes) {
      resetInstancing();
      const mm = sceneGL.mannequinMeshes;
      for (const hm of sceneGL.mannequins) {
        const hp = hm.id ? frame.humanPoses?.[hm.id] : null;
        let model = hm.model;
        let carrying = false;
        let px = hm.basePos[0], py = hm.basePos[1], pz = hm.basePos[2], pyaw = hm.baseYaw;
        if (Array.isArray(hp) && hp.length >= 4) {
          px = Number(hp[0]) || 0;
          py = Number(hp[1]) || 0;
          if (hp.length >= 5) {
            pz = Number(hp[2]) || 0;
            pyaw = Number(hp[3]) || 0;
            carrying = (Number(hp[4]) || 0) >= 0.5;
          } else {
            pyaw = Number(hp[2]) || 0;
            carrying = (Number(hp[3]) || 0) >= 0.5;
          }
          model = quatToMat(px, py, pz, Math.cos(pyaw * 0.5), 0, 0, Math.sin(pyaw * 0.5));
        }
        bindSurface(mm.legs.buf);
        setMat(model, COLOR.mannequinBase);
        gl.drawArrays(gl.TRIANGLES, 0, mm.legs.count);
        const tb = carrying ? mm.torsoCarry : (hm.isHp ? mm.torsoHp : mm.torsoCrew);
        bindSurface(tb.buf);
        setMat(model, hm.torsoTint);
        gl.drawArrays(gl.TRIANGLES, 0, tb.count);
        bindSurface(mm.head.buf);
        setMat(model, COLOR.mannequinSkin);
        gl.drawArrays(gl.TRIANGLES, 0, mm.head.count);
        const carryMesh = hm.pieceCarryMesh || sceneGL.pieceMesh;
        if (carrying && carryMesh) {
          const hx = px + 0.34 * Math.cos(pyaw);
          const hy = py + 0.34 * Math.sin(pyaw);
          const hz = pz + 1.24;
          const pm = quatToMat(hx, hy, hz, Math.cos(pyaw * 0.5), 0, 0, Math.sin(pyaw * 0.5));
          bindSurface(carryMesh.buf);
          setMat(pm, hm.pieceCarryTint || sceneGL.pieceTint);
          gl.drawArrays(gl.TRIANGLES, 0, carryMesh.count);
        }
      }
    }

    // Elevated 3D opening rims + target circles dimming with sideOpen(side)
    for (const op of trace.fieldMarkings?.openings || []) {
      const opSide = String(op.targetAlliance || op.alliance || '').toUpperCase();
      const open = opSide === 'BLUE' ? blueOpen : (opSide === 'RED' ? redOpen : true);
      const tint = opSide === 'BLUE'
        ? (open ? COLOR.rimBlue : COLOR.rimBlueDim)
        : (opSide === 'RED' ? (open ? COLOR.rimRed : COLOR.rimRedDim) : COLOR.rimNeutral);
      const verts = [];
      if (Array.isArray(op.outline) && op.outline.length >= 3) {
        for (let i = 0; i < op.outline.length; i++) {
          const a = op.outline[i], b = op.outline[(i + 1) % op.outline.length];
          verts.push(a[0], a[1], a[2] + 0.008, 0, 0, 1, b[0], b[1], b[2] + 0.008, 0, 0, 1);
        }
      }
      if (Array.isArray(op.center) && op.center.length >= 3) {
        verts.push(...circleLines(op.center[0], op.center[1], 0.48, op.center[2] + 0.01, 36));
      }
      if (verts.length) drawLinesGL(verts, IDENTITY, tint, gl.LINES);
    }

    // Selected field component 3D highlight & projected pin label
    const pinEl = $('component-pin');
    if (selectedComponent) {
      let pinPos = selectedComponent.center || null;
      if (selectedComponent.source === 'glb' && activeFieldGlb?.groupByKey) {
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(-1.5, -1.5);
        gl.useProgram(glState.fieldProg);
        gl.uniformMatrix4fv(glState.fieldView, false, view);
        gl.uniform3fv(glState.fieldColor, COLOR.selected);
        gl.disableVertexAttribArray(1);
        gl.disableVertexAttribArray(2);
        gl.enableVertexAttribArray(0);
        for (const d of selectedComponent.draws || []) {
          const grp = activeFieldGlb.groupByKey[d.groupKey];
          if (!grp) continue;
          gl.bindBuffer(gl.ARRAY_BUFFER, grp.vbo);
          gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, grp.ibo);
          gl.drawElements(gl.TRIANGLES, d.idxCount, gl.UNSIGNED_INT, d.idxOffsetBytes);
        }
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
        gl.disable(gl.POLYGON_OFFSET_FILL);
        gl.useProgram(glState.prog);
        gl.uniformMatrix4fv(glState.view, false, view);
        resetInstancing();
        if (selectedComponent.bbox) {
          const [x0, y0, z0, x1, y1, z1] = selectedComponent.bbox;
          const cx = (x0 + x1) * 0.5, cy = (y0 + y1) * 0.5;
          const wire = wireBoxVerts((x1 - x0) * 0.5 + 0.015, (y1 - y0) * 0.5 + 0.015, z0, z1 + 0.015);
          drawLinesGL(wire, quatToMat(cx, cy, 0, 1, 0, 0, 0), COLOR.selected, gl.LINES);
          pinPos = [cx, cy, z1 + 0.14];
        }
      } else if (selectedComponent.source === 'world2d') {
        const grp = sceneGL.worldGroupByKey?.[selectedComponent.groupKey];
        if (grp) {
          gl.enable(gl.POLYGON_OFFSET_FILL);
          gl.polygonOffset(-1.5, -1.5);
          bindSurface(grp.buf);
          resetInstancing();
          setMat(IDENTITY, COLOR.selected);
          gl.drawArrays(gl.TRIANGLES, selectedComponent.vertStart, selectedComponent.vertCount);
          gl.disable(gl.POLYGON_OFFSET_FILL);
        }
        if (selectedComponent.bbox) {
          const [x0, y0, z0, x1, y1, z1] = selectedComponent.bbox;
          const cx = (x0 + x1) * 0.5, cy = (y0 + y1) * 0.5;
          const wire = wireBoxVerts((x1 - x0) * 0.5 + 0.015, (y1 - y0) * 0.5 + 0.015, z0, z1 + 0.015);
          drawLinesGL(wire, quatToMat(cx, cy, 0, 1, 0, 0, 0), COLOR.selected, gl.LINES);
          pinPos = [cx, cy, z1 + 0.14];
        }
      } else if (selectedComponent.source === 'opening') {
        const verts = [];
        if (Array.isArray(selectedComponent.outline) && selectedComponent.outline.length >= 3) {
          for (let i = 0; i < selectedComponent.outline.length; i++) {
            const a = selectedComponent.outline[i], b = selectedComponent.outline[(i + 1) % selectedComponent.outline.length];
            verts.push(a[0], a[1], a[2] + 0.018, 0, 0, 1, b[0], b[1], b[2] + 0.018, 0, 0, 1);
          }
        }
        if (Array.isArray(selectedComponent.center) && selectedComponent.center.length >= 3) {
          verts.push(...circleLines(selectedComponent.center[0], selectedComponent.center[1], 0.52, selectedComponent.center[2] + 0.02, 48));
          pinPos = [selectedComponent.center[0], selectedComponent.center[1], selectedComponent.center[2] + 0.18];
        }
        if (verts.length) drawLinesGL(verts, IDENTITY, COLOR.selected, gl.LINES);
      } else if (selectedComponent.source === 'mannequin') {
        const hm = sceneGL.mannequins?.[selectedComponent.mannequinIdx];
        const mm = sceneGL.mannequinMeshes;
        if (hm && mm) {
          const hp = hm.id ? frame.humanPoses?.[hm.id] : null;
          let px = hm.basePos[0], py = hm.basePos[1], pz = hm.basePos[2], pyaw = hm.baseYaw;
          let carrying = false;
          if (Array.isArray(hp) && hp.length >= 4) {
            px = Number(hp[0]) || 0; py = Number(hp[1]) || 0;
            if (hp.length >= 5) { pz = Number(hp[2]) || 0; pyaw = Number(hp[3]) || 0; carrying = (Number(hp[4]) || 0) >= 0.5; }
            else { pyaw = Number(hp[2]) || 0; carrying = (Number(hp[3]) || 0) >= 0.5; }
          }
          const model = quatToMat(px, py, pz, Math.cos(pyaw * 0.5), 0, 0, Math.sin(pyaw * 0.5));
          gl.enable(gl.POLYGON_OFFSET_FILL);
          gl.polygonOffset(-1.5, -1.5);
          resetInstancing();
          const tb = carrying ? mm.torsoCarry : (hm.isHp ? mm.torsoHp : mm.torsoCrew);
          for (const part of [mm.legs, tb, mm.head]) {
            bindSurface(part.buf);
            setMat(model, COLOR.selected);
            gl.drawArrays(gl.TRIANGLES, 0, part.count);
          }
          gl.disable(gl.POLYGON_OFFSET_FILL);
          pinPos = [px, py, pz + (hm.heightM || 1.72) + 0.16];
        }
      } else if (selectedComponent.source === 'zone' && Array.isArray(selectedComponent.plan)) {
        drawLinesGL([
          ...polyLines(selectedComponent.plan, 0.016, true),
          ...polyLines(selectedComponent.plan, 0.036, true),
        ], IDENTITY, COLOR.selected, gl.LINES);
      }
      if (pinEl && Array.isArray(pinPos) && pinPos.length >= 3) {
        const proj = projectWorldToScreenPct(view, pinPos);
        if (proj) {
          pinEl.hidden = false;
          pinEl.style.left = `${Math.max(6, Math.min(94, proj[0]))}%`;
          pinEl.style.top = `${Math.max(8, Math.min(92, proj[1]))}%`;
          pinEl.textContent = selectedComponent.name;
        } else {
          pinEl.hidden = true;
        }
      } else if (pinEl) {
        pinEl.hidden = true;
      }
    } else if (pinEl) {
      pinEl.hidden = true;
    }

    // Ballistic scoring zone overlay for inspected robot
    const selectedBot = $('inspect-bot')?.value || '';
    const zoneEl = $('toggle-zone');
    if (zoneEl && zoneEl.checked && !zoneEl.disabled) {
      const spec = trace.robotSpecs?.[selectedBot];
      if (spec?.scoringRing) {
        const zTint = String(spec.alliance || (selectedBot.startsWith('R') ? 'RED' : 'BLUE')).toUpperCase() === 'BLUE'
          ? COLOR.zoneBlue
          : COLOR.zoneRed;
        drawLinesGL(scoringZoneLines(spec.scoringRing, trace.fieldBoundary), IDENTITY, zTint, gl.LINES);
      }
    }

    // Articulated 3D Concept Bots + screen-projected labels
    const showAi = Boolean($('toggle-ai')?.checked);
    const showRules = Boolean($('toggle-rules')?.checked);
    const rids = Object.keys(frame.robotPoses || {});
    const violNow = (trace.liveViolations || []).filter(v => Number(v.t ?? 0) <= t + 1e-9);
    const phase = currentPhaseAt(t);
    const phaseMaxH = resolvePhaseLimit(trace.seasonLimits?.maxHeightM, phase?.id);

    for (const [rid, pose] of Object.entries(frame.robotPoses || {})) {
      const rm = sceneGL.robotMeshes[rid];
      if (!rm) continue;
      const spec = trace.robotSpecs?.[rid] || {};
      const [px, py, pz = 0, qw = 1, qx = 0, qy = 0, qz = 0] = pose;
      const model = quatToMat(px, py, pz, qw, qx, qy, qz);
      const st = aiFrame?.robots?.[rid] || {};
      const exts = Array.isArray(st.intakeExtsM)
        ? st.intakeExtsM
        : [Number(st.intakeExtM || ((st.action === 'collect_stock' || st.action === 'collect') ? 0.14 : 0))];

      for (const part of rm.parts) {
        let m = model;
        if (part.role === 'intake') {
          const ext = Number(exts[part.index] ?? 0);
          if (Math.abs(ext) > 1e-4) {
            m = offsetMat(model, [part.axis[0] * ext, part.axis[1] * ext, part.axis[2] * ext]);
          }
        } else if (part.role === 'turret') {
          const yawT = Number(st.turretYawRad || 0);
          const baseM = part.pivot ? offsetMat(model, part.pivot) : model;
          m = Math.abs(yawT) > 1e-4 ? rotateZLocal(baseM, yawT) : baseM;
        } else if (part.role === 'hook') {
          if (part.hookSpec) {
            const { homeM, extensionAxis = [0, 0, 1], reachAxis = [1, 0, 0] } = part.hookSpec;
            const ext = Number(st.liftExtM || 0);
            const rch = Number(st.hookReachM || 0);
            m = offsetMat(model, [
              homeM[0] + extensionAxis[0] * ext + reachAxis[0] * rch,
              homeM[1] + extensionAxis[1] * ext + reachAxis[1] * rch,
              homeM[2] + extensionAxis[2] * ext + reachAxis[2] * rch,
            ]);
          } else {
            const lift = Number(st.liftExtM ?? (st.latched ? 0.35 : 0));
            m = offsetMat(model, [0, 0, lift]);
          }
        }
        bindSurface(part.buf);
        resetInstancing();
        setMat(m, part.tint);
        gl.drawArrays(gl.TRIANGLES, 0, part.count);
      }

      // Rule limit wireframe strictly driven by native liveViolations (sized to actual robot height when compliant)
      const hasViol = violNow.some(v => v.robot === rid || v.actor === rid || (!v.robot && !v.actor && rids.length === 1));
      if (showRules) {
        const curLift = Math.max(0, Number(st.liftExtM ?? (st.latched ? 0.20 : 0)));
        const actualLocalH = Math.max(0.23, rm.stowedH - 0.05) + curLift;
        const capH = phaseMaxH ?? rm.maxH;
        const boxH = hasViol ? capH : Math.min(capH, actualLocalH);
        const boxV = wireBoxVerts(rm.hx, rm.hy, 0, boxH);
        drawLinesGL(boxV, model, hasViol ? COLOR.ruleBad : COLOR.ruleOk, gl.LINES);
      }
      if (showAi) {
        if (Array.isArray(st.pathXY) && st.pathXY.length) {
          const pVerts = [px, py, 0.035, 0, 0, 1];
          for (const pt of st.pathXY) pVerts.push(pt[0], pt[1], 0.035, 0, 0, 1);
          drawLinesGL(pVerts, IDENTITY, COLOR.aiPath, gl.LINE_STRIP);
        }
        if (Array.isArray(st.targetXY)) {
          const [tx, ty] = st.targetXY, r = 0.22;
          drawLinesGL([
            tx + r, ty, 0.04, 0, 0, 1, tx, ty + r, 0.04, 0, 0, 1,
            tx, ty + r, 0.04, 0, 0, 1, tx - r, ty, 0.04, 0, 0, 1,
            tx - r, ty, 0.04, 0, 0, 1, tx, ty - r, 0.04, 0, 0, 1,
            tx, ty - r, 0.04, 0, 0, 1, tx + r, ty, 0.04, 0, 0, 1,
          ], IDENTITY, COLOR.aiTarget, gl.LINES);
        }
        if (Array.isArray(st.shotArcXYZ) && st.shotArcXYZ.length > 1) {
          const arcV = [];
          for (const pt of st.shotArcXYZ) arcV.push(pt[0], pt[1], pt[2], 0, 0, 1);
          drawLinesGL(arcV, IDENTITY, COLOR.shotArc, gl.LINE_STRIP);
        } else if (st.action === 'deliver' && Array.isArray(st.targetXY)) {
          const relZ = Number(spec.outputs?.[0]?.releaseHeightM) || rm.stowedH;
          const op = (trace.fieldMarkings?.openings || []).find(o => String(o.targetAlliance || o.alliance || '').toUpperCase() === rm.alliance);
          const targetZ = Number(op?.center?.[2]) || 1.35;
          const arcPts = computeDeliveryArc([px, py, pz + relZ], st.targetXY, targetZ, 14, op?.through || null);
          const arcV = [];
          for (const pt of arcPts) arcV.push(pt[0], pt[1], pt[2], 0, 0, 1);
          drawLinesGL(arcV, IDENTITY, COLOR.shotArc, gl.LINE_STRIP);
        }
      }

      const lbl = robotLabels[rid];
      if (lbl) {
        const lz = pz + rm.stowedH + 0.22;
        const proj = projectWorldToScreenPct(view, [px, py, lz]);
        lbl.hidden = !proj;
        if (proj) {
          lbl.style.left = `${proj[0]}%`;
          lbl.style.top = `${proj[1]}%`;
        }
        const heldTxt = st.heldCount !== undefined ? ` (${st.heldCount})` : '';
        lbl.textContent = `${rid}${st.action ? ' · ' + st.action : ''}${heldTxt}`;
        lbl.classList.toggle('selected', rid === selectedBot);
        lbl.classList.toggle('fault', Boolean(st.fault) || hasViol);
      }
    }

    // Human throw ballistic arcs & robot banking event markers from replayEvents
    if (showAi && Array.isArray(trace.replayEvents)) {
      for (const ev of trace.replayEvents) {
        if (!ev) continue;
        const isSel = selectedEvent && selectedEvent === ev;
        const evAt = Number(ev.at ?? ev.t ?? -999);
        const nearClock = Math.abs(t - evAt) <= 1.6;
        if (!isSel && !nearClock) continue;
        if ((ev.kind === 'human_throw' || ev.kind === 'human_delivery') && Array.isArray(ev.arc) && ev.arc.length > 1) {
          const arcV = [];
          for (const pt of ev.arc) arcV.push(Number(pt[0]) || 0, Number(pt[1]) || 0, Number(pt[2]) || 0, 0, 0, 1);
          drawLinesGL(arcV, IDENTITY, isSel ? COLOR.selected : COLOR.shotArc, gl.LINE_STRIP);
        } else if (ev.kind === 'robot_bank' && ev.robot && frame.robotPoses?.[ev.robot]) {
          const rp = frame.robotPoses[ev.robot];
          const bx = Number(rp[0]) || 0, by = Number(rp[1]) || 0, r = 0.26;
          drawLinesGL([
            bx + r, by, 0.06, 0, 0, 1, bx, by + r, 0.06, 0, 0, 1,
            bx, by + r, 0.06, 0, 0, 1, bx - r, by, 0.06, 0, 0, 1,
            bx - r, by, 0.06, 0, 0, 1, bx, by - r, 0.06, 0, 0, 1,
            bx, by - r, 0.06, 0, 0, 1, bx + r, by, 0.06, 0, 0, 1,
          ], IDENTITY, COLOR.ruleOk, gl.LINES);
        }
      }
    }

    // Instanced 3D game pieces (grouped per kind; quaternion-oriented for tumbling non-spheres)
    const centers = frame.centersM || [];
    if (centers.length) {
      const stockKinds = Array.isArray(trace.stockKinds) ? trace.stockKinds : [];
      const pQuats = frame.pieceQuats || null;
      const byKind = new Map();
      const oriented = [];
      for (let i = 0; i < centers.length; i++) {
        const pt = centers[i];
        if (!pt || pt[2] < -0.5) continue;
        const k = (stockKinds[i] && sceneGL.pieceMeshesByKind?.[stockKinds[i]]) ? stockKinds[i] : '__default__';
        const q = pQuats ? pQuats[String(i)] : null;
        if (q && q.length >= 4) {
          oriented.push([k, pt, q]);
        } else {
          let arr = byKind.get(k);
          if (!arr) { arr = []; byKind.set(k, arr); }
          arr.push(pt[0], pt[1], pt[2]);
        }
      }
      for (const [k, coords] of byKind.entries()) {
        const visibleCount = coords.length / 3;
        if (!visibleCount) continue;
        const entry = sceneGL.pieceMeshesByKind?.[k] || { mesh: sceneGL.pieceMesh, tint: sceneGL.pieceTint };
        bindSurface(entry.mesh.buf);
        gl.bindBuffer(gl.ARRAY_BUFFER, sceneGL.instancesBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(coords), gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 12, 0);
        gl.vertexAttribDivisor(2, 1);
        setMat(IDENTITY, entry.tint);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, entry.mesh.count, visibleCount);
        resetInstancing();
      }
      if (oriented.length) {
        resetInstancing();
        for (const [k, pt, q] of oriented) {
          const entry = sceneGL.pieceMeshesByKind?.[k] || { mesh: sceneGL.pieceMesh, tint: sceneGL.pieceTint };
          bindSurface(entry.mesh.buf);
          setMat(quatToMat(pt[0], pt[1], pt[2], q[0], q[1], q[2], q[3]), entry.tint);
          gl.drawArrays(gl.TRIANGLES, 0, entry.mesh.count);
        }
      }

      // Highlight selected event piece at 1.28x in highlight yellow + 3D LINE_STRIP trail
      if (selectedEvent) {
        const idx = selectedEvent.stockIndex ?? (selectedEvent.piece ? stockIndexMap.get(selectedEvent.piece) : null);
        if (idx != null && idx >= 0 && idx < centers.length) {
          const p = centers[idx];
          if (p && p[2] >= -0.5) {
            const k = (stockKinds[idx] && sceneGL.pieceMeshesByKind?.[stockKinds[idx]]) ? stockKinds[idx] : '__default__';
            const entry = sceneGL.pieceMeshesByKind?.[k] || { mesh: sceneGL.pieceMesh, tint: sceneGL.pieceTint };
            const q = pQuats ? pQuats[String(idx)] : null;
            const hlModel = q && q.length >= 4
              ? quatToMat(p[0], p[1], p[2], q[0], q[1], q[2], q[3])
              : quatToMat(p[0], p[1], p[2], 1, 0, 0, 0);
            for (const j of [0, 1, 2, 4, 5, 6, 8, 9, 10]) hlModel[j] *= 1.28;
            bindSurface(entry.mesh.buf);
            setMat(hlModel, COLOR.selected);
            gl.drawArrays(gl.TRIANGLES, 0, entry.mesh.count);
            drawSelectedTrail(idx, p, t);
          }
        }
      }
    }
  }

  function drawFallback2D(frame) {
    if (!ctx2d || !trace) return;
    const w = canvas.width, h = canvas.height;
    ctx2d.fillStyle = '#142038';
    ctx2d.fillRect(0, 0, w, h);
    const spanX = Math.max(6, arenaBounds.maxX - arenaBounds.minX);
    const spanY = Math.max(4, arenaBounds.maxY - arenaBounds.minY);
    const scale = Math.min(w / (spanX * 1.12), h / (spanY * 1.16)) * camera.zoom;
    const px = x => w * 0.5 + (x - arenaBounds.cx - camera.panX) * scale;
    const py = y => h * 0.5 - (y - arenaBounds.cy - camera.panY) * scale;
    for (const m of trace.viewerMeshes || []) {
      if (m.body !== 'world' || !Array.isArray(m.plan) || m.plan.length < 3) continue;
      ctx2d.fillStyle = '#334e68';
      ctx2d.beginPath();
      m.plan.forEach(([x, y], i) => (i === 0 ? ctx2d.moveTo(px(x), py(y)) : ctx2d.lineTo(px(x), py(y))));
      ctx2d.closePath();
      ctx2d.fill();
    }
    for (const [rid, pose] of Object.entries(frame.robotPoses || {})) {
      ctx2d.fillStyle = rid.startsWith('R') ? '#c73636' : '#1d5fd1';
      ctx2d.fillRect(px(pose[0]) - 10, py(pose[1]) - 10, 20, 20);
    }
    for (const hm of trace.humanMannequins || []) {
      if (!Array.isArray(hm?.pos)) continue;
      const hp = hm.id ? frame.humanPoses?.[hm.id] : null;
      const mx = Array.isArray(hp) ? hp[0] : hm.pos[0];
      const my = Array.isArray(hp) ? hp[1] : hm.pos[1];
      const carrying = Array.isArray(hp) && (Number(hp.length >= 5 ? hp[4] : (hp.length === 4 ? hp[3] : 0)) || 0) >= 0.5;
      ctx2d.fillStyle = String(hm.alliance || '').toUpperCase() === 'RED' ? '#d94848' : '#3b82f6';
      ctx2d.beginPath();
      ctx2d.arc(px(mx), py(my), hm.role === 'human_player' ? 4 : 3, 0, Math.PI * 2);
      ctx2d.fill();
      if (carrying) {
        ctx2d.strokeStyle = '#facc15';
        ctx2d.lineWidth = 1.5;
        ctx2d.stroke();
      }
    }
    ctx2d.fillStyle = '#facc15';
    for (const pt of frame.centersM || []) {
      if (!pt || pt[2] < -0.5) continue;
      ctx2d.beginPath();
      ctx2d.arc(px(pt[0]), py(pt[1]), 3, 0, Math.PI * 2);
      ctx2d.fill();
    }
  }

  function draw() {
    if (!trace || !trace.frames?.length) return;
    const { frame, aiFrame, i0 } = buildInterpolatedFrame(clockS);
    if (gl && sceneGL) drawWebGL(frame, aiFrame);
    else drawFallback2D(frame);
    updateHud(frame, aiFrame, i0);
  }

  function updateZoneToggleState(rid) {
    const zoneEl = $('toggle-zone');
    const wrap = $('toggle-zone-wrap') || zoneEl?.parentElement;
    if (!zoneEl) return;
    const hasRing = Boolean(trace?.robotSpecs?.[rid]?.scoringRing);
    zoneEl.disabled = !hasRing;
    if (wrap) {
      wrap.classList.toggle('is-disabled', !hasRing);
      wrap.title = hasRing ? 'Toggle feasible ranged scoring zone' : 'No ranged scoring zone for this robot';
    }
  }

  function renderRefereePanel() {
    const rd = nativeData?.nativeOutcome?.readings?.[0];
    const completeEl = $('referee-complete');
    const creditsEl = $('referee-credits');
    const violEl = $('referee-violations');
    const openEl = $('referee-open');
    const openHeading = $('referee-open-heading');
    const routesGroup = $('referee-routes-group');
    const routesEl = $('referee-routes');
    if (!creditsEl || !violEl || !openEl) return;

    const renderRoutesAndClimbs = () => {
      if (!routesGroup || !routesEl) return;
      const items = [];
      const verdicts = Array.isArray(rd?.delivery_verdicts) ? rd.delivery_verdicts : [];
      if (verdicts.length) {
        const grouped = new Map();
        for (const v of verdicts) {
          const key = `${String(v.status || 'UNRESOLVED').toUpperCase()}|${v.route || v.rule || 'route'}`;
          grouped.set(key, (grouped.get(key) || 0) + 1);
        }
        for (const [k, cnt] of grouped.entries()) {
          const [status, rId] = k.split('|');
          const cls = status === 'VIOLATION' ? 'viol' : (status === 'UNRESOLVED' ? 'open' : '');
          items.push(`<li class="${cls}"><strong>${status}</strong> · <code>${rId}</code> ×${cnt}</li>`);
        }
      } else {
        const dr = trace?.summary?.deliveryRoutes || {};
        for (const status of ['ALLOWED', 'UNRESOLVED', 'VIOLATION']) {
          const cls = status === 'VIOLATION' ? 'viol' : (status === 'UNRESOLVED' ? 'open' : '');
          for (const [rId, cnt] of Object.entries(dr[status] || {})) {
            if (Number(cnt) > 0) items.push(`<li class="${cls}"><strong>${status}</strong> · <code>${rId}</code> ×${cnt}</li>`);
          }
        }
      }
      for (const [rid, cnt] of Object.entries(trace?.summary?.bankedCounts || {})) {
        if (Number(cnt) > 0) items.push(`<li><strong>${rid}</strong> · banked ${cnt} piece${cnt === 1 ? '' : 's'}</li>`);
      }
      if (Number(trace?.summary?.humanShots || 0) > 0) {
        items.push(`<li><strong>Human throw</strong> · ${trace.summary.humanScored || 0}/${trace.summary.humanShots} scored</li>`);
      }
      for (const [rid, cList] of Object.entries(trace?.summary?.climbs || {})) {
        const badges = formatClimbBadges(cList);
        if (badges.length) items.push(`<li><strong>${rid}</strong> · climb ${badges.join(', ')}</li>`);
      }
      if (items.length) {
        routesGroup.hidden = false;
        routesEl.innerHTML = items.join('');
      } else {
        routesGroup.hidden = true;
        routesEl.replaceChildren();
      }
    };

    if (!rd) {
      if (completeEl) { completeEl.textContent = 'UNAVAILABLE'; completeEl.className = 'chip neutral'; }
      creditsEl.innerHTML = '<li class="empty">No native referee receipt loaded.</li>';
      violEl.innerHTML = '<li class="empty">No violations recorded.</li>';
      openEl.innerHTML = '<li class="empty">No open checks recorded.</li>';
      renderRoutesAndClimbs();
      return;
    }

    const score = rd.score || {};
    const undecided = Array.isArray(rd.undecided) ? rd.undecided : [];
    const incomplete = Array.isArray(score.incomplete) ? score.incomplete : [];
    const untold = Array.isArray(score.untold) ? score.untold : [];
    const blueSi = score.alliances?.BLUE?.match_points?.si;
    const redSi = score.alliances?.RED?.match_points?.si;
    const paidComplete = (score.complete === true || (blueSi != null && redSi != null)) && !score.error;

    if (completeEl) {
      if (paidComplete) {
        completeEl.textContent = 'PAID SCORE COMPLETE';
        completeEl.className = 'chip pass';
      } else {
        completeEl.textContent = undecided.length > 0 ? `INCOMPLETE: ${undecided.length} UNDECIDED` : 'INCOMPLETE';
        completeEl.className = 'chip warn';
      }
    }
    if (openHeading) {
      openHeading.textContent = undecided.length > 0
        ? `Judge-only / witness checks (${undecided.length})`
        : 'Judge-only & witness checks';
    }

    const creditItems = [];
    for (const alliance of ['BLUE', 'RED']) {
      const a = score.alliances?.[alliance];
      for (const line of a?.lines || []) {
        const pts = line.amount?.si ?? line.amount?.num ?? 0;
        const unitLbl = line.amount?.q === 'RankingPoints' ? 'RP' : 'pts';
        creditItems.push(`<li><strong>${alliance}</strong> · ${line.label || line.row}: <strong>+${pts}</strong> ${unitLbl} <code>${line.row || ''}</code></li>`);
      }
    }
    if (!creditItems.length && Array.isArray(rd.credits)) {
      for (const c of rd.credits) {
        creditItems.push(`<li><strong>${c.alliance || ''}</strong> · <code>${c.achievement}</code> ×${c.count ?? 1} (${c.period || 'match'})</li>`);
      }
    }
    creditsEl.innerHTML = creditItems.length ? creditItems.join('') : '<li class="empty">No paid match credits recorded.</li>';
    renderRoutesAndClimbs();

    const allViols = [...(trace?.liveViolations || []), ...(rd.violations || [])];
    const seenV = new Set();
    const violItems = [];
    const activeRid = $('inspect-bot')?.value || manifest?.runs?.[currentRunIdx]?.focalSlot || '';
    for (const v of allViols) {
      const who = v.robot || v.person || v.actor || v.alliance || 'robot';
      const lbl = v.limit || v.rule || v.reason || v.kind || 'limit exceeded';
      const key = `${lbl}|${who}`;
      if (seenV.has(key)) continue;
      seenV.add(key);
      const tRaw = v.begin != null ? v.begin : v.t;
      const tStr = tRaw != null ? `t=${Number(tRaw).toFixed(1)}s ` : '';
      const scope = activeRid && v.robot ? (v.robot === activeRid ? 'focal' : 'off-focal') : 'off-focal';
      violItems.push(`<li class="viol">${tStr}<strong>${who}</strong> <span class="chip ${scope === 'focal' ? 'fail' : 'warn'}">${scope}</span> · <code>${lbl}</code></li>`);
    }
    violEl.innerHTML = violItems.length ? violItems.join('') : '<li class="empty">No rule violations cited.</li>';

    const openItems = [];
    for (const u of undecided.slice(0, 60)) {
      const id = u.achievement || u.row || u.test || u.id || 'check';
      const reason = u.reason || u.missing || u.status || 'judge-only / downstream witness';
      openItems.push(`<li class="open"><code>${id}</code> · ${reason}</li>`);
    }
    if (undecided.length > 60) {
      openItems.push(`<li class="open">…and ${undecided.length - 60} more judge-only / witness checks.</li>`);
    }
    for (const inc of incomplete) openItems.push(`<li class="open">Incomplete: ${typeof inc === 'string' ? inc : JSON.stringify(inc)}</li>`);
    for (const unt of untold) openItems.push(`<li class="open">Untold: ${typeof unt === 'string' ? unt : JSON.stringify(unt)}</li>`);
    openEl.innerHTML = openItems.length ? openItems.join('') : '<li class="empty">All modeled referee checks resolved on this horizon.</li>';
  }

  function computeTimeScaledSegments(rawItems, totalDurationS) {
    const items = (Array.isArray(rawItems) ? rawItems : [])
      .map((item, idx) => {
        const start = Number(item?.start);
        const end = Number(item?.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
        return { ...item, start, end, _order: idx };
      })
      .filter(Boolean)
      .sort((a, b) => (a.start !== b.start ? a.start - b.start : a._order - b._order));
    const maxEnd = Math.max(
      Number(totalDurationS) || 0,
      ...items.map(it => it.end),
      0.001,
    );
    const out = [];
    let cursor = 0;
    let gapIdx = 0;
    const pushSeg = seg => {
      const dur = seg.end - seg.start;
      if (dur <= 1e-6) return;
      const widthPct = (dur / maxEnd) * 100;
      const density = widthPct < 4.5 ? 'sliver' : (widthPct < 11 ? 'compact' : 'full');
      out.push({ ...seg, durationS: dur, widthPct, density });
    };
    for (const item of items) {
      const s = Math.max(cursor, Math.max(0, Math.min(maxEnd, item.start)));
      const e = Math.max(s, Math.min(maxEnd, item.end));
      if (s - cursor > 0.05) {
        pushSeg({
          id: `gap-${gapIdx++}`,
          label: 'Gap',
          start: cursor,
          end: s,
          control: 'GAP',
          activeSide: 'NONE',
          isGap: true,
        });
      }
      if (e - s > 1e-6) {
        const { _order, ...rest } = item;
        pushSeg({ ...rest, start: s, end: e, isGap: Boolean(item.isGap) });
        cursor = e;
      }
    }
    if (maxEnd - cursor > 0.05) {
      pushSeg({
        id: `gap-${gapIdx++}`,
        label: 'Gap',
        start: cursor,
        end: maxEnd,
        control: 'GAP',
        activeSide: 'NONE',
        isGap: true,
      });
    }
    return out;
  }

  function humanizePeriodId(periodId) {
    const raw = String(periodId || '').replace(/^period\./i, '').replace(/[-_]+/g, ' ').trim();
    if (!raw) return '';
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  function buildCreditWindowSegments(activeCreditWindows, totalDurationS) {
    const valid = (Array.isArray(activeCreditWindows) ? activeCreditWindows : [])
      .map(w => {
        const start = Number(w?.start);
        const end = Number(w?.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
        return {
          period: String(w?.period || ''),
          alliance: String(w?.alliance || '').toUpperCase(),
          eligible: w?.eligible !== false,
          start,
          end,
        };
      })
      .filter(Boolean);
    if (valid.length < 2) return [];

    const ptsSet = new Set();
    for (const w of valid) {
      ptsSet.add(w.start);
      ptsSet.add(w.end);
    }
    const pts = [...ptsSet].sort((a, b) => a - b);
    const merged = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (b - a <= 1e-6) continue;
      const mid = (a + b) * 0.5;
      const covering = valid.filter(w => w.start <= mid && mid < w.end);
      if (!covering.length) continue;
      const blueOpen = covering.some(w => w.alliance === 'BLUE' && w.eligible);
      const redOpen = covering.some(w => w.alliance === 'RED' && w.eligible);
      const activeSide = (blueOpen && redOpen) ? 'BOTH' : (blueOpen ? 'BLUE' : (redOpen ? 'RED' : 'NONE'));
      const period = covering.find(w => w.period)?.period || '';
      const prev = merged[merged.length - 1];
      if (prev && Math.abs(prev.end - a) < 1e-6 && prev.period === period && prev.activeSide === activeSide) {
        prev.end = b;
      } else {
        merged.push({ id: `win-${merged.length}`, period, activeSide, start: a, end: b, isGap: false });
      }
    }
    if (merged.length < 2) return [];

    const total = Math.max(Number(totalDurationS) || 0, ...merged.map(m => m.end), 0.001);
    const enriched = merged.map(m => {
      const stem = humanizePeriodId(m.period);
      const sideShort = m.activeSide === 'BOTH' ? 'Both' : (m.activeSide === 'BLUE' ? 'Blue' : (m.activeSide === 'RED' ? 'Red' : 'Standby'));
      const sideLong = m.activeSide === 'BOTH' ? 'Both active' : (m.activeSide === 'BLUE' ? 'Blue active' : (m.activeSide === 'RED' ? 'Red active' : 'Standby'));
      const widthPct = ((m.end - m.start) / total) * 100;
      const label = (stem && widthPct >= 13) ? `${stem} · ${sideShort}` : sideShort;
      const rangeText = `${m.start.toFixed(0)}–${m.end.toFixed(0)} s`;
      const fullTitle = `${stem ? `${stem} · ` : ''}${sideLong} (${rangeText})`;
      return { ...m, label, fullTitle };
    });
    return computeTimeScaledSegments(enriched, total);
  }

  function renderPhasesBar() {
    const phasesEl = $('phases');
    if (!phasesEl) return;
    phasesEl.replaceChildren();
    const phases = Array.isArray(trace?.phases) && trace.phases.length
      ? trace.phases
      : [
          { id: 'opening', label: 'AUTO', start: 0, end: (durationS <= 20 ? 4 : 15), control: 'AUTONOMOUS' },
          { id: 'main', label: 'TELEOP', start: (durationS <= 20 ? 4 : 15), end: Math.max(durationS, 15), control: 'DRIVER_OPERATED' },
        ];
    const totalSpan = Math.max(Number(durationS) || 0, ...phases.map(p => Number(p?.end) || 0), 1);
    for (const seg of computeTimeScaledSegments(phases, totalSpan)) {
      const el = document.createElement(seg.isGap ? 'span' : 'button');
      if (!seg.isGap) el.type = 'button';
      el.className = 'phase-segment';
      el.style.flex = `${seg.durationS.toFixed(4)} 0 0%`;
      el.dataset.control = seg.control || 'DRIVER_OPERATED';
      el.dataset.density = seg.density;
      el.dataset.start = String(seg.start);
      el.dataset.end = String(seg.end);
      el.dataset.id = seg.id || '';
      if (seg.isGap) el.dataset.isGap = 'true';
      const labelText = seg.label || PHASE_LABEL[seg.control] || 'Phase';
      const rangeText = `${seg.start.toFixed(0)}–${seg.end.toFixed(0)} s`;
      el.title = `${labelText} (${rangeText})`;
      el.setAttribute('aria-label', `${labelText}, ${seg.start.toFixed(0)} to ${seg.end.toFixed(0)} seconds`);
      const lbl = document.createElement('span');
      lbl.className = 'seg-label';
      lbl.textContent = labelText;
      const range = document.createElement('small');
      range.textContent = rangeText;
      el.append(lbl, range);
      if (!seg.isGap) {
        el.addEventListener('click', () => {
          pause();
          seekTo(seg.start);
        });
      }
      phasesEl.append(el);
    }

    const winEl = $('credit-windows');
    if (!winEl) return;
    winEl.replaceChildren();
    const winSegs = buildCreditWindowSegments(trace?.activeCreditWindows, totalSpan);
    if (!winSegs.length) {
      winEl.hidden = true;
      return;
    }
    winEl.hidden = false;
    for (const seg of winSegs) {
      const el = document.createElement(seg.isGap ? 'span' : 'button');
      if (!seg.isGap) el.type = 'button';
      el.className = 'window-segment';
      el.style.flex = `${seg.durationS.toFixed(4)} 0 0%`;
      el.dataset.activeSide = seg.activeSide || 'NONE';
      el.dataset.density = seg.density;
      el.dataset.start = String(seg.start);
      el.dataset.end = String(seg.end);
      if (seg.isGap) {
        el.dataset.control = 'GAP';
        el.dataset.isGap = 'true';
      }
      const rangeText = `${seg.start.toFixed(0)}–${seg.end.toFixed(0)} s`;
      const fullTitle = seg.fullTitle || `${seg.label || 'Standby'} (${rangeText})`;
      el.title = fullTitle;
      el.setAttribute('aria-label', fullTitle);
      const lbl = document.createElement('span');
      lbl.className = 'seg-label';
      lbl.textContent = seg.isGap ? '' : (seg.label || '');
      const range = document.createElement('small');
      range.textContent = seg.isGap ? '' : rangeText;
      el.append(lbl, range);
      if (!seg.isGap) {
        el.addEventListener('click', () => {
          pause();
          seekTo(seg.start);
        });
      }
      winEl.append(el);
    }
  }

  function formatComponentMeta(comp) {
    if (!comp) return '';
    const bits = [];
    if (comp.kind) bits.push(comp.kind);
    if (comp.thing && comp.thing !== comp.name) bits.push(`thing: ${comp.thing}`);
    if (comp.alliance && String(comp.alliance).toLowerCase() !== 'none') bits.push(String(comp.alliance).toUpperCase());
    if (comp.targetAlliance) bits.push(`target: ${String(comp.targetAlliance).toUpperCase()}`);
    if (comp.station) bits.push(`station: ${comp.station}`);
    if (Array.isArray(comp.band) && comp.band.length >= 2) {
      bits.push(`Z ${Number(comp.band[0]).toFixed(2)}–${Number(comp.band[1]).toFixed(2)} m`);
    } else if (Array.isArray(comp.bbox) && comp.bbox.length >= 6) {
      bits.push(`Z ${comp.bbox[2].toFixed(2)}–${comp.bbox[5].toFixed(2)} m`);
    }
    if (comp.glbNode && comp.glbNode !== comp.name) bits.push(`mesh: ${comp.glbNode}`);
    return bits.join(' · ');
  }

  function selectFieldComponent(comp) {
    selectedComponent = comp || null;
    const box = $('field-selection');
    const idEl = $('field-sel-id');
    const metaEl = $('field-sel-meta');
    const pinEl = $('component-pin');
    const headingEl = $('focus-heading');
    const detailEl = $('detail');
    if (!selectedComponent) {
      if (box) box.hidden = true;
      if (pinEl) pinEl.hidden = true;
      if (!selectedEvent) {
        if (headingEl) headingEl.textContent = 'Inspect an event';
        if (detailEl) detailEl.textContent = 'Select a shot, placement, or violation to follow the recorded piece.';
      }
      draw();
      return;
    }
    const metaText = formatComponentMeta(selectedComponent);
    if (box) box.hidden = false;
    if (idEl) idEl.textContent = selectedComponent.name;
    if (metaEl) metaEl.textContent = metaText || selectedComponent.source;
    if (headingEl) headingEl.textContent = `Field component · ${selectedComponent.kind || 'field'}`;
    if (detailEl) detailEl.textContent = metaText ? `${selectedComponent.name} — ${metaText}` : selectedComponent.name;
    draw();
  }

  function pickFieldComponentAt(clientX, clientY) {
    if (!canvas || !trace) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width), h = Math.max(1, rect.height);
    const cx = clientX - rect.left, cy = clientY - rect.top;
    if (cx < 0 || cy < 0 || cx > w || cy > h) return;
    const ndcX = (cx / w) * 2 - 1;
    const ndcY = 1 - (cy / h) * 2;

    if (gl && glState && sceneGL && sceneGL.pickTable?.length > 1) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const fbW = Math.max(1, Math.round(w * dpr));
      const fbH = Math.max(1, Math.round(h * dpr));
      if (canvas.width !== fbW || canvas.height !== fbH) {
        canvas.width = fbW;
        canvas.height = fbH;
      }
      if (ensurePickFbo(fbW, fbH)) {
        const px = Math.max(0, Math.min(fbW - 1, Math.floor(cx * dpr)));
        const py = Math.max(0, Math.min(fbH - 1, fbH - 1 - Math.floor(cy * dpr)));
        const view = viewMatrix(w, h);
        const { frame } = buildInterpolatedFrame(clockS);

        gl.bindFramebuffer(gl.FRAMEBUFFER, glState.pickFbo);
        gl.viewport(0, 0, fbW, fbH);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(px, py, 1, 1);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(glState.pickProg);
        gl.uniformMatrix4fv(glState.pickView, false, view);
        gl.uniformMatrix4fv(glState.pickWorld, false, IDENTITY);
        gl.disableVertexAttribArray(1);
        gl.disableVertexAttribArray(2);
        gl.enableVertexAttribArray(0);

        const mm = sceneGL.mannequinMeshes;
        for (let id = 1; id < sceneGL.pickTable.length; id++) {
          const item = sceneGL.pickTable[id];
          if (!item || item.isCarpet) continue;
          gl.uniform4fv(glState.pickColor, encodePickId(id));
          if (item.source === 'glb' && activeFieldGlb?.groupByKey) {
            for (const d of item.draws || []) {
              const grp = activeFieldGlb.groupByKey[d.groupKey];
              if (!grp) continue;
              gl.bindBuffer(gl.ARRAY_BUFFER, grp.vbo);
              gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
              gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, grp.ibo);
              gl.drawElements(gl.TRIANGLES, d.idxCount, gl.UNSIGNED_INT, d.idxOffsetBytes);
            }
          } else if (item.source === 'world2d') {
            const grp = sceneGL.worldGroupByKey?.[item.groupKey];
            if (!grp) continue;
            gl.bindBuffer(gl.ARRAY_BUFFER, grp.buf);
            gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
            gl.drawArrays(gl.TRIANGLES, item.vertStart, item.vertCount);
          } else if (item.source === 'opening' && sceneGL.openingsPickBuf) {
            gl.bindBuffer(gl.ARRAY_BUFFER, sceneGL.openingsPickBuf);
            gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
            gl.drawArrays(gl.TRIANGLES, item.vertStart, item.vertCount);
          } else if (item.source === 'mannequin' && mm) {
            const hm = sceneGL.mannequins?.[item.mannequinIdx];
            if (!hm) continue;
            const hp = hm.id ? frame.humanPoses?.[hm.id] : null;
            let mx = hm.basePos[0], my = hm.basePos[1], mz = hm.basePos[2], myaw = hm.baseYaw;
            let carrying = false;
            if (Array.isArray(hp) && hp.length >= 4) {
              mx = Number(hp[0]) || 0; my = Number(hp[1]) || 0;
              if (hp.length >= 5) { mz = Number(hp[2]) || 0; myaw = Number(hp[3]) || 0; carrying = (Number(hp[4]) || 0) >= 0.5; }
              else { myaw = Number(hp[2]) || 0; carrying = (Number(hp[3]) || 0) >= 0.5; }
            }
            const model = quatToMat(mx, my, mz, Math.cos(myaw * 0.5), 0, 0, Math.sin(myaw * 0.5));
            gl.uniformMatrix4fv(glState.pickWorld, false, model);
            const tb = carrying ? mm.torsoCarry : (hm.isHp ? mm.torsoHp : mm.torsoCrew);
            for (const part of [mm.legs, tb, mm.head]) {
              gl.bindBuffer(gl.ARRAY_BUFFER, part.buf);
              gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
              gl.drawArrays(gl.TRIANGLES, 0, part.count);
            }
            gl.uniformMatrix4fv(glState.pickWorld, false, IDENTITY);
          }
        }

        const pixel = new Uint8Array(4);
        gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        gl.disable(gl.SCISSOR_TEST);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);

        const pickedId = decodePickPixel(pixel);
        if (pickedId > 0 && sceneGL.pickTable[pickedId]) {
          selectFieldComponent(sceneGL.pickTable[pickedId]);
          return;
        }
      }
    }

    // Ray fallback: floor zone picking (or AABB picking when WebGL2 is unavailable)
    const ray = screenPointToWorldRay(ndcX, ndcY, camera, arenaBounds, w, h);
    if (!gl) {
      let bestHit = null, bestT = Infinity;
      for (const m of trace.viewerMeshes || []) {
        if (m.body !== 'world') continue;
        let bbox = null;
        if (Array.isArray(m.plan) && m.plan.length >= 3 && Array.isArray(m.band)) {
          const xs = m.plan.map(p => Number(p[0])), ys = m.plan.map(p => Number(p[1]));
          bbox = [Math.min(...xs), Math.min(...ys), Number(m.band[0]) || 0, Math.max(...xs), Math.max(...ys), Number(m.band[1]) || 0.05];
        } else if (m.pos && m.size) {
          bbox = [m.pos[0] - m.size[0], m.pos[1] - m.size[1], m.pos[2] - m.size[2], m.pos[0] + m.size[0], m.pos[1] + m.size[1], m.pos[2] + m.size[2]];
        }
        const hit = bbox ? rayHitsAabb(ray, bbox) : null;
        if (hit && hit.t < bestT) {
          bestT = hit.t;
          bestHit = {
            source: 'world2d',
            name: m.name || m.thing || 'fixture',
            thing: m.thing || null,
            kind: m.traversable ? 'ramp' : 'fixture',
            alliance: m.alliance || null,
            targetAlliance: m.targetAlliance || null,
            band: m.band || null,
            bbox,
            center: [(bbox[0] + bbox[3]) * 0.5, (bbox[1] + bbox[4]) * 0.5, (bbox[2] + bbox[5]) * 0.5],
          };
        }
      }
      if (bestHit) {
        selectFieldComponent(bestHit);
        return;
      }
    }

    if (Math.abs(ray.dir[2]) > 1e-6) {
      const sFloor = -ray.origin[2] / ray.dir[2];
      if (sFloor >= 0) {
        const wx = ray.origin[0] + sFloor * ray.dir[0];
        const wy = ray.origin[1] + sFloor * ray.dir[1];
        const zone = pickFloorZoneAtXY(wx, wy, trace.fieldMarkings?.zones);
        if (zone) {
          const zName = zone.name || 'zone';
          selectFieldComponent({
            source: 'zone',
            name: zName,
            thing: zName.split(/\s+/)[0] || 'zone',
            kind: 'zone',
            alliance: zone.alliance || null,
            plan: zone.plan,
            center: [wx, wy, 0.04],
          });
          return;
        }
      }
    }
    selectFieldComponent(null);
  }

  function selectEvent(ev, btnEl) {
    selectedEvent = ev;
    pause();
    const evEl = $('events');
    if (evEl) {
      for (const b of evEl.querySelectorAll('button.event')) {
        b.setAttribute('aria-pressed', String(b === btnEl));
      }
    }
    const headingEl = $('focus-heading');
    const detailEl = $('detail');
    if (ev.kind === 'violation') {
      if (headingEl) headingEl.textContent = `Rule violation · ${ev.robot || ev.alliance || 'Match'}`;
      if (detailEl) detailEl.textContent = `${ev.label || ev.rule || 'Limit exceeded'} at ${Number(ev.at || 0).toFixed(3)} s.`;
    } else if (ev.kind === 'human_throw' || ev.kind === 'human_delivery') {
      if (headingEl) headingEl.textContent = `${ev.label || 'Human route'} · ${ev.alliance || 'ALLIANCE'}`;
      const info = [];
      if (ev.routeId) info.push(`Route: ${ev.routeId}`);
      if (ev.direction) info.push(`Direction: ${ev.direction}`);
      if (ev.scored !== undefined) info.push(ev.scored ? 'Scored on target.' : 'Delivered to field.');
      info.push(`Recorded at ${Number(ev.at || 0).toFixed(3)} s.`);
      if (detailEl) detailEl.textContent = info.join(' ');
    } else if (ev.kind === 'robot_bank') {
      if (headingEl) headingEl.textContent = `${ev.robot || 'Robot'} banked piece`;
      if (detailEl) detailEl.textContent = `Route ${ev.routeId || 'buffer'} (${ev.targetKey || 'off-field'}) at ${Number(ev.at || 0).toFixed(3)} s.`;
    } else if (ev.kind === 'climb_latch' || ev.kind === 'climb_unlatch') {
      if (headingEl) headingEl.textContent = `${ev.robot || 'Robot'} · ${ev.label || ev.kind}`;
      if (detailEl) detailEl.textContent = `${ev.targetKey || 'support'} (${ev.period || 'TELEOP'}) at ${Number(ev.at || 0).toFixed(3)} s.`;
    } else {
      if (headingEl) headingEl.textContent = `Follow ${ev.robot || 'robot'}’s piece`;
      const parts = [];
      if (ev.captureAt != null) parts.push(`Captured at ${Number(ev.captureAt).toFixed(3)} s.`);
      if (ev.releaseAt != null) parts.push(`Released at ${Number(ev.releaseAt).toFixed(3)} s.`);
      if (ev.entryAt != null) parts.push(`Entered at ${Number(ev.entryAt).toFixed(3)} s.`);
      parts.push(`Recorded at ${Number(ev.at || 0).toFixed(3)} s.`);
      if (ev.points > 0) parts.push(`+${ev.points} pts credited.`);
      else if (Array.isArray(ev.credited) && ev.credited.length) parts.push(`Credited: ${ev.credited.join(', ')}.`);
      else if (ev.kind === 'detection') parts.push('No native credit recorded for this detection.');
      if (detailEl) detailEl.textContent = parts.join(' ');
    }
    seekTo(Number(ev.at) || 0);
  }

  function renderEventsList() {
    const evEl = $('events');
    if (!evEl) return;
    evEl.replaceChildren();
    const events = Array.isArray(trace?.replayEvents) ? trace.replayEvents.slice().sort((a, b) => Number(a.at || 0) - Number(b.at || 0)) : [];
    if (events.length) {
      for (const ev of events) {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'event' + (ev.kind === 'violation' ? ' is-violation' : '');
        btn.setAttribute('aria-pressed', 'false');
        if (ev.piece) btn.dataset.piece = ev.piece;
        btn.dataset.at = String(ev.at ?? 0);
        const title = document.createElement('strong');
        const ptsText = ev.points > 0 ? ` · +${ev.points}` : '';
        title.textContent = ev.label || `${ev.robot || ev.alliance || 'Event'}${ptsText}`;
        const tm = document.createElement('time');
        tm.textContent = `${Number(ev.at || 0).toFixed(3)} s`;
        const sub = document.createElement('span');
        sub.className = 'piece';
        sub.textContent = ev.piece || ev.routeId || ev.targetKey || ev.rule || ev.kind || '';
        btn.append(title, tm, sub);
        btn.addEventListener('click', () => selectEvent(ev, btn));
        li.append(btn);
        evEl.append(li);
      }
    } else {
      const shots = Object.entries(trace?.summary?.shotCounts || {}).map(([k, v]) => `<li class="empty-events"><strong>${k}</strong>: ${v} ranged release${v === 1 ? '' : 's'}</li>`);
      const places = Object.entries(trace?.summary?.placedCounts || {}).filter(([, v]) => v > 0).map(([k, v]) => `<li class="empty-events"><strong>${k}</strong>: ${v} placement${v === 1 ? '' : 's'}</li>`);
      const evRows = [...shots, ...places];
      evEl.innerHTML = evRows.length ? evRows.join('') : '<li class="empty-events">No scored releases recorded.</li>';
    }
    if ($('focus-heading')) $('focus-heading').textContent = 'Inspect an event';
    if ($('detail')) $('detail').textContent = 'Select a shot, placement, or violation to follow the recorded piece.';
  }

  function formatDiagnosticTelemetry(summary = {}, traceObj = null, rid = '') {
    const s = summary || {};
    const qc = s.matchQc || null;
    const rawPitch = s.peakPitchDeg ?? qc?.peakPitchDeg ?? null;
    let pitchText = '—';
    if (typeof rawPitch === 'number' && Number.isFinite(rawPitch)) {
      pitchText = `${rawPitch.toFixed(1)}° peak`;
    } else if (rawPitch && typeof rawPitch === 'object') {
      const botPitch = rid && Number.isFinite(Number(rawPitch[rid])) ? Number(rawPitch[rid]) : null;
      const vals = Object.values(rawPitch).map(Number).filter(Number.isFinite);
      const maxPitch = vals.length ? Math.max(...vals) : null;
      if (botPitch != null && maxPitch != null) {
        pitchText = `${botPitch.toFixed(1)}° (${maxPitch.toFixed(1)}° max)`;
      } else if (maxPitch != null) {
        pitchText = `${maxPitch.toFixed(1)}° peak`;
      }
    }

    const rawMiss = s.missedShots ?? qc?.missedShots ?? null;
    const isPerBotMiss = Boolean(
      rawMiss && typeof rawMiss === 'object' && Object.values(rawMiss).some(v => v && typeof v === 'object'),
    );
    const botMiss = (rawMiss && typeof rawMiss === 'object' && rid && rawMiss[rid] && typeof rawMiss[rid] === 'object')
      ? rawMiss[rid]
      : (!isPerBotMiss && rawMiss && typeof rawMiss === 'object' ? rawMiss : null);
    const rollMiss = Number(botMiss?.accuracyRollMiss ?? 0);
    const rimMiss = Number(botMiss?.rimOrWallCollision ?? 0);
    const totalMiss = Number(
      botMiss?.missed ?? (botMiss?.shots == null && botMiss?.total != null ? botMiss.total : (rollMiss + rimMiss)),
    );
    const rangedShots = rid && s.shotCounts?.[rid] != null
      ? Math.max(0, Number(s.shotCounts[rid]) - Number(s.placedCounts?.[rid] ?? 0))
      : 0;
    const openingHits = rid && s.openingPassages?.[rid] != null ? Number(s.openingPassages[rid]) : null;
    const botShots = Number(
      botMiss?.shots ?? (rangedShots > 0 ? rangedShots : (openingHits != null ? openingHits + totalMiss : 0)),
    );
    const scoredShots = Number(
      botMiss?.scored ?? (openingHits != null ? openingHits : Math.max(0, botShots - totalMiss)),
    );
    let shotText = '—';
    if (botShots > 0) {
      const missParts = [];
      if (rollMiss > 0) missParts.push(`roll ${rollMiss}`);
      if (rimMiss > 0) missParts.push(`rim ${rimMiss}`);
      shotText = `${scoredShots} / ${botShots} scored${missParts.length ? ` (${missParts.join(', ')})` : ''}`;
    } else if (Number(s.placedCounts?.[rid] || 0) > 0) {
      shotText = `${s.placedCounts[rid]} placed`;
    }

    let qcText = '—';
    let qcPassed = null;
    let qcBadgeText = 'QC';
    if (qc && typeof qc === 'object') {
      qcPassed = Boolean(qc.passed !== false);
      const fails = Array.isArray(qc.failures) ? qc.failures : [];
      qcBadgeText = qcPassed ? 'QC PASS' : `QC FAIL (${fails.length || qc.failureCount || 1})`;
      if (qcPassed) {
        const cov = s.areaCoverage ?? qc.areaCoverage;
        let covCount = 0;
        if (cov && typeof cov === 'object') {
          const vals = Object.values(cov);
          const nestedAlliances = vals.length > 0 && vals.every(v => v && typeof v === 'object' && !('pieces' in v) && !('visited' in v));
          if (nestedAlliances) {
            const areaKeys = new Set();
            for (const alCov of vals) {
              for (const ak of Object.keys(alCov)) areaKeys.add(ak);
            }
            covCount = areaKeys.size;
          } else {
            covCount = Object.keys(cov).length;
          }
        }
        qcText = covCount > 0 ? `PASS · ${covCount} area(s) tracked` : 'PASS';
      } else {
        const first = fails[0];
        qcText = first ? `FAIL: ${first.code || 'qc'} — ${first.detail || ''}` : 'FAIL';
      }
      if (qc.humanPlayers && typeof qc.humanPlayers === 'object') {
        const hpParts = Object.entries(qc.humanPlayers).map(([al, info]) => {
          if (!info || typeof info !== 'object') return `${al}`;
          const facing = info.facing ? ` (${info.facing})` : '';
          const ok = info.passed === false ? ' FAIL' : '';
          return `${al}${facing}${ok}`;
        });
        if (hpParts.length) qcText += ` · HP ${hpParts.join(', ')}`;
      }
    }

    const soloAudit = s.soloAudit || qc?.soloAudit || traceObj?.soloAudit || null;
    if (soloAudit && typeof soloAudit === 'object') {
      const aOk = soloAudit.allChecksPassed !== false;
      const act = soloAudit.actualTotalPts != null ? Number(soloAudit.actualTotalPts).toFixed(1) : '?';
      const exp = soloAudit.expectedTotalPts != null ? Number(soloAudit.expectedTotalPts).toFixed(1) : '?';
      qcText = `${qcText === '—' ? '' : qcText + ' · '}Solo ${aOk ? 'PASS' : 'FAIL'} (${act} vs ${exp})`;
    }

    const rawSolo = s.soloCycleReport ?? qc?.soloCycleReport ?? traceObj?.soloCycleReport ?? null;
    let soloStages = [];
    if (rawSolo && typeof rawSolo === 'object') {
      if (Array.isArray(rawSolo.stages)) {
        soloStages = rawSolo.stages;
      } else {
        for (const k of ['acquire', 'transit_out', 'window_wait', 'aim_solve', 'deliver', 'transit_back', 'endgame']) {
          if (rawSolo[k] && typeof rawSolo[k] === 'object') soloStages.push({ stage: k, ...rawSolo[k] });
        }
      }
    }
    return { pitchText, shotText, qcText, qcPassed, qcBadgeText, soloStages };
  }

  function updateHud(frame, aiFrame, frameIdx) {
    const t = Number(frame.t || 0);
    if ($('clock')) $('clock').textContent = `${t.toFixed(3)} s`;
    const tl = $('timeline');
    if (tl) {
      tl.value = String(Math.round(t * 1000));
      tl.setAttribute('aria-valuetext', `${t.toFixed(3)} elapsed seconds`);
    }

    const s = trace.summary || {};
    const liveScores = lookupScoreTimeline(trace.scoreTimeline, t, s);
    const bPts = String(liveScores.blue);
    const rPts = String(liveScores.red);
    if ($('blue')) $('blue').textContent = bPts;
    if ($('red')) $('red').textContent = rPts;
    if ($('max-blue')) $('max-blue').textContent = bPts;
    if ($('max-red')) $('max-red').textContent = rPts;
    const rpInfo = lookupRankingPointsTimeline(s.rankingPointsTimeline, t, s);
    if ($('blue-rp')) {
      if (rpInfo) { $('blue-rp').hidden = false; $('blue-rp').textContent = `${rpInfo.blueRp} RP`; }
      else { $('blue-rp').hidden = true; }
    }
    if ($('red-rp')) {
      if (rpInfo) { $('red-rp').hidden = false; $('red-rp').textContent = `${rpInfo.redRp} RP`; }
      else { $('red-rp').hidden = true; }
    }
    const bonusBar = $('bonus-rp-bar');
    if (bonusBar) {
      const pills = [];
      for (const bId of rpInfo?.blueBonusRp || []) {
        const clean = String(bId).replace(/^award\./, '').replace(/-/g, ' ').toUpperCase();
        pills.push(`<span class="bonus-rp-pill blue">BLUE · ${clean}</span>`);
      }
      for (const rId of rpInfo?.redBonusRp || []) {
        const clean = String(rId).replace(/^award\./, '').replace(/-/g, ' ').toUpperCase();
        pills.push(`<span class="bonus-rp-pill red">RED · ${clean}</span>`);
      }
      if (pills.length) { bonusBar.hidden = false; bonusBar.innerHTML = pills.join(''); }
      else { bonusBar.hidden = true; bonusBar.replaceChildren(); }
    }
    if ($('mode-summary')) $('mode-summary').textContent = `${s.mode || 'kinematic'} (${s.elapsedSolverS ?? 0}s solver)`;

    const curPhase = currentPhaseAt(t);
    if ($('phase')) {
      if (curPhase) {
        $('phase').textContent = `${curPhase.label || PHASE_LABEL[curPhase.control] || curPhase.control}`;
      } else {
        const autoCut = (durationS && durationS <= 20) ? 4.0 : 15.0;
        $('phase').textContent = t < autoCut ? 'Opening · Autonomous' : 'Main · Driver-operated';
      }
    }
    const syncTrackCurrent = trackEl => {
      if (!trackEl) return;
      for (const b of trackEl.children) {
        if (b.dataset.isGap === 'true') {
          b.removeAttribute('aria-current');
          continue;
        }
        const pStart = Number(b.dataset.start);
        const pEnd = Number(b.dataset.end);
        const throughEnd = Math.abs(pEnd - durationS) < 1e-3 && t >= durationS - 1e-3;
        b.setAttribute('aria-current', String(pStart <= t + 1e-6 && (t < pEnd || throughEnd)));
      }
    };
    syncTrackCurrent($('phases'));
    syncTrackCurrent($('credit-windows'));

    const rid = $('inspect-bot')?.value || Object.keys(frame.robotPoses || {})[0] || '';
    if ($('max-bot') && $('max-bot').value !== rid) $('max-bot').value = rid;
    const spec = trace.robotSpecs?.[rid] || {};
    const alliance = String(spec.alliance || (rid.startsWith('R') ? 'RED' : 'BLUE')).toUpperCase();
    const ai = aiFrame?.robots?.[rid] || {};

    const winEl = $('target-window');
    const isWinOpen = sideOpen(alliance, aiFrame, t);
    if (winEl) {
      winEl.textContent = isWinOpen ? 'WINDOW OPEN' : 'WINDOW STANDBY';
      winEl.className = `chip ${isWinOpen ? 'active' : 'warn'}`;
    }

    if ($('concept-summary')) {
      const cName = spec.name || rid || '—';
      const hStr = spec.stowedHeightM != null ? `${Number(spec.stowedHeightM).toFixed(2)} m` : '';
      const capStr = spec.capacity != null ? `cap ${spec.capacity}` : '';
      const metaParts = [hStr, capStr].filter(Boolean).join(' · ');
      $('concept-summary').textContent = metaParts ? `${cName} (${metaParts})` : cName;
    }

    if ($('ai-module')) $('ai-module').textContent = ai.module || '—';
    if ($('ai-state')) $('ai-state').textContent = ai.action ? `${ai.action}${ai.goal ? ' -> ' + ai.goal : ''}` : '—';
    if ($('ai-held')) {
      const cap = ai.capacity ?? spec.capacity ?? '?';
      $('ai-held').textContent = ai.heldCount !== undefined
        ? `${ai.heldCount} / ${cap}${ai.latched ? ' · LATCHED' : ''}`
        : '—';
    }
    if ($('max-ai')) {
      $('max-ai').textContent = `${rid}: ${ai.action || '-'} (${ai.heldCount ?? 0}/${ai.capacity ?? spec.capacity ?? '?'}) · ${isWinOpen ? 'OPEN' : 'STANDBY'}`;
    }
    const driverId = ai.driver || s.driverProfiles?.[rid] || 'elite';
    if ($('driver-badge')) $('driver-badge').textContent = `DRIVER: ${String(driverId).toUpperCase()}`;

    const faultEl = $('fault-badge');
    if (faultEl) {
      if (ai.fault) { faultEl.hidden = false; faultEl.textContent = `[${ai.fault}]`; }
      else { faultEl.hidden = true; }
    }

    const provEl = $('custom-provenance');
    if (provEl) {
      const cbs = Array.isArray(s.customBehaviors) ? s.customBehaviors : [];
      if (cbs.length) {
        provEl.hidden = false;
        provEl.textContent = cbs.map(c => `custom:${c.name} (${String(c.sha256 || '').slice(0, 8)}): ${c.reason}`).join(' | ');
      } else {
        provEl.hidden = true;
      }
    }

    // Rule badge driven strictly by native liveViolations
    const violNow = (trace.liveViolations || []).filter(v => Number(v.t ?? 0) <= t + 1e-9);
    const badge = $('rule-badge');
    if (badge) {
      badge.textContent = violNow.length === 0 ? 'RULES PASS' : `${violNow.length} VIOLATION${violNow.length > 1 ? 'S' : ''}`;
      badge.className = `chip ${violNow.length === 0 ? 'pass' : 'fail'}`;
    }

    // Display-only H / Ext telemetry against phase-scoped seasonLimits
    if ($('rule-status')) {
      const limH = resolvePhaseLimit(trace.seasonLimits?.maxHeightM, curPhase?.id);
      const limExt = resolvePhaseLimit(trace.seasonLimits?.maxExtensionM, curPhase?.id);
      if (ai.uprightHeightM != null || ai.maxExtensionM != null) {
        const hVal = Number(ai.uprightHeightM ?? spec.stowedHeightM ?? 0).toFixed(3);
        const eVal = Number(ai.maxExtensionM ?? 0).toFixed(3);
        const hLim = limH != null ? `/${limH.toFixed(3)}m` : 'm';
        const eLim = limExt != null ? `/${limExt.toFixed(3)}m` : 'm';
        $('rule-status').textContent = `H ${hVal}${hLim} · Ext ${eVal}${eLim}`;
      } else {
        $('rule-status').textContent = `peak height ${(s.peakUprightHeightM?.[rid] ?? 0).toFixed(3)} m, ext ${(s.peakExtensionM?.[rid] ?? 0).toFixed(3)} m`;
      }
    }
    if ($('ai-bottleneck')) $('ai-bottleneck').textContent = s.timeDiagnostics?.[rid]?.bottleneckHint || '—';
    const diag = formatDiagnosticTelemetry(s, trace, rid);
    if ($('shot-telemetry')) $('shot-telemetry').textContent = diag.shotText;
    const climbBadges = formatClimbBadges(s.climbs?.[rid]);
    const climbChip = $('climb-badge');
    if (climbChip) {
      if (climbBadges.length) { climbChip.hidden = false; climbChip.textContent = climbBadges.join(' + '); }
      else { climbChip.hidden = true; }
    }
    if ($('climb-row') && $('climb-telemetry')) {
      if (climbBadges.length) { $('climb-row').hidden = false; $('climb-telemetry').textContent = climbBadges.join(', '); }
      else { $('climb-row').hidden = true; }
    }
    const routeTxt = formatDeliveryRoutesSummary(s, rid);
    if ($('routes-row') && $('routes-telemetry')) {
      if (routeTxt) { $('routes-row').hidden = false; $('routes-telemetry').textContent = routeTxt; }
      else { $('routes-row').hidden = true; }
    }
    if ($('pitch-telemetry')) $('pitch-telemetry').textContent = diag.pitchText;
    if ($('qc-summary')) $('qc-summary').textContent = diag.qcText;
    const qcBadge = $('qc-badge');
    if (qcBadge) {
      if (diag.qcPassed === null) {
        qcBadge.hidden = true;
      } else {
        qcBadge.hidden = false;
        qcBadge.textContent = diag.qcBadgeText;
        qcBadge.className = `chip ${diag.qcPassed ? 'pass' : 'fail'}`;
      }
    }
    const foulBadge = $('foul-badge');
    if (foulBadge) {
      const runMeta = manifest?.runs?.[currentRunIdx];
      const rawMarkers = Array.isArray(runMeta?.foulMarkers) ? runMeta.foulMarkers : [];
      if (rawMarkers.length) {
        const hasFocal = rawMarkers.some(m => m && m.isFocal);
        const first = rawMarkers.find(m => m && m.isFocal) || rawMarkers[0];
        const scope = first.isFocal ? 'focal' : 'off-focal';
        const extra = rawMarkers.length > 1 ? ` +${rawMarkers.length - 1}` : '';
        foulBadge.hidden = false;
        foulBadge.textContent = `Foul · ${first.robotId || first.side || 'bot'} (${scope})${extra}`;
        foulBadge.className = `chip ${hasFocal ? 'fail' : 'warn'}`;
        foulBadge.title = rawMarkers.map(m => `${m.robotId || m.side} (${m.isFocal ? 'focal' : 'off-focal'}): ${m.rule} ×${m.count || 1}`).join('\n');
      } else {
        foulBadge.hidden = true;
      }
    }
    const soloBox = $('solo-cycle-box');
    const soloList = $('solo-cycle-stages');
    if (soloBox && soloList) {
      if (diag.soloStages.length) {
        soloBox.hidden = false;
        soloList.replaceChildren();
        for (const st of diag.soloStages) {
          const li = document.createElement('li');
          const status = String(st.status || 'ok').toUpperCase();
          if (status === 'FAILED') li.className = 'viol';
          const codes = Array.isArray(st.failureCodes) && st.failureCodes.length ? ` · ${st.failureCodes.join(', ')}` : '';
          const hints = Array.isArray(st.rootHints) && st.rootHints.length ? ` — ${st.rootHints[0]}` : '';
          const tVal = Number.isFinite(Number(st.timeS)) ? `${Number(st.timeS).toFixed(1)}s` : '0.0s';
          li.textContent = `${st.stage || 'stage'} [${status}] · ${st.count ?? 0} (${tVal})${codes}${hints}`;
          soloList.append(li);
        }
      } else {
        soloBox.hidden = true;
        soloList.replaceChildren();
      }
    }
    if ($('frame-time')) {
      const stockN = (trace.orderedStock?.length ?? frame.centersM?.length ?? 0);
      $('frame-time').textContent = `Frame ${frameIdx + 1} / ${trace.frames.length} · ${stockN} pieces · ${gl ? 'WebGL2 3D' : '2D fallback'} · model v${trace.modelVersion ?? '?'}`;
    }
  }

  function syncUrlQuery(runId, botId) {
    if (!HAS_DOM) return;
    try {
      const url = new URL(window.location.href);
      if (runId) url.searchParams.set('run', runId);
      if (botId) url.searchParams.set('bot', botId);
      if (IS_SKETCH_MODE) url.searchParams.set('sketch', '1');
      window.history.replaceState(null, '', url.toString());
    } catch {
      // Ignore in sandboxed/file origins.
    }
  }

  function pause() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    playing = false;
    if ($('play')) $('play').textContent = 'Play';
  }

  function seekTo(tSec) {
    clockS = Math.max(0, Math.min(durationS, Number(tSec) || 0));
    draw();
  }

  function animate(now) {
    if (!playing || !trace?.frames?.length) return;
    if (!playOriginMs) playOriginMs = now;
    const speed = Number($('speed')?.value || 1);
    const nextS = playStartS + ((now - playOriginMs) / 1000) * speed;
    if (nextS >= durationS) {
      if (IS_SKETCH_MODE && durationS > 0) {
        clockS = 0;
        playStartS = 0;
        playOriginMs = now;
        draw();
        rafId = requestAnimationFrame(animate);
        return;
      }
      clockS = durationS;
      draw();
      pause();
      return;
    }
    clockS = nextS;
    draw();
    rafId = requestAnimationFrame(animate);
  }

  function togglePlay() {
    if (!trace?.frames?.length) return;
    if (playing) return pause();
    if (clockS >= durationS - 1e-4) clockS = 0;
    playStartS = clockS;
    playOriginMs = 0;
    playing = true;
    if ($('play')) $('play').textContent = 'Pause';
    rafId = requestAnimationFrame(animate);
  }

  async function loadRun(idx, preferredBot = null) {
    const run = manifest.runs[idx];
    if (!run) return;
    if (HAS_DOM) window.__replayReady = false;
    pause();
    if (activeLoadController) {
      try { activeLoadController.abort(); } catch {}
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeLoadController = controller;
    const seq = ++activeLoadSeq;
    const signal = controller?.signal;

    currentRunIdx = idx;
    if ($('run')) $('run').value = String(idx);
    if ($('max-run')) $('max-run').value = String(idx);
    if ($('load-error')) $('load-error').hidden = true;
    setTransportBusy(true);

    const modeEyebrow = run.mode === 'physics3d' ? '3D physics simulation' : 'Kinematic simulation';
    const runLabel = run.title || run.id || 'Loading simulation…';
    updateLoadOverlay({
      eyebrow: modeEyebrow,
      stage: runLabel,
      pct: null,
      indeterminate: true,
      detail: 'Requesting recorded trace & field geometry…',
    });

    try {
      const cadSha = run.fieldCadSha256 || manifest?.fieldCadSha256 || null;
      const validCadSha = /^[0-9a-f]{64}$/.test(cadSha || '') ? cadSha : null;
      const needGlbFetch = Boolean(gl && validCadSha && !fieldGlbCache.has(validCadSha));

      const loaded = [0, 0, 0];
      const totals = [0, 0, 0];
      const reportStream = slot => (bytesLoaded, bytesTotal) => {
        if (seq !== activeLoadSeq) return;
        loaded[slot] = bytesLoaded;
        if (bytesTotal > 0) totals[slot] = bytesTotal;
        const sumLoaded = loaded[0] + loaded[1] + loaded[2];
        const sumTotal = totals[0] > 0 ? totals[0] + totals[1] + totals[2] : 0;
        const prog = formatTransferProgress(sumLoaded, sumTotal);
        updateLoadOverlay({ eyebrow: modeEyebrow, stage: runLabel, ...prog });
      };

      const [traceRes, nativeRes, glbRes] = await Promise.all([
        fetchTraceWithFallback(run.trace, { signal, onProgress: reportStream(0) }),
        run.native ? fetchBytesWithProgress(assetUrl(run.native), { signal, onProgress: reportStream(1) }).catch(err => {
          if (err?.name === 'AbortError') throw err;
          return null;
        }) : Promise.resolve(null),
        needGlbFetch ? fetchFieldGlbWithFallback(run, manifest, validCadSha, { signal, onProgress: reportStream(2) }) : Promise.resolve(null),
      ]);
      if (seq !== activeLoadSeq || signal?.aborted) return;
      if (!traceRes.ok) throw Error(`HTTP ${traceRes.status} loading ${run.trace}`);

      updateLoadOverlay({
        eyebrow: modeEyebrow,
        stage: 'Unpacking recorded frames & referee ledger…',
        pct: 92,
        indeterminate: false,
        detail: runLabel,
      });
      await nextPaint();
      if (seq !== activeLoadSeq || signal?.aborted) return;

      const decoder = new TextDecoder();
      trace = await decodeTraceBytes(traceRes.bytes);
      nativeData = nativeRes && nativeRes.ok && nativeRes.bytes ? JSON.parse(decoder.decode(nativeRes.bytes)) : null;

      updateLoadOverlay({
        eyebrow: modeEyebrow,
        stage: 'Building 3D arena & robot meshes…',
        pct: 97,
        indeterminate: false,
        detail: `${trace.frames?.length || 0} frames ready`,
      });
      await nextPaint();
      if (seq !== activeLoadSeq || signal?.aborted) return;

      if (gl && validCadSha) {
        if (fieldGlbCache.has(validCadSha)) {
          activeFieldGlb = fieldGlbCache.get(validCadSha);
        } else if (glbRes && glbRes.ok && glbRes.bytes) {
          try {
            const rawGlb = await decodeGlbBytes(glbRes.bytes);
            const ab = rawGlb.buffer.slice(rawGlb.byteOffset, rawGlb.byteOffset + rawGlb.byteLength);
            const parsed = parseFieldGlb(ab, trace.viewerMeshes);
            activeFieldGlb = uploadFieldGlb(parsed);
            fieldGlbCache.set(validCadSha, activeFieldGlb);
          } catch {
            activeFieldGlb = null;
            fieldGlbCache.set(validCadSha, null);
          }
        } else {
          activeFieldGlb = null;
          fieldGlbCache.set(validCadSha, null);
        }
      } else {
        activeFieldGlb = null;
      }
      computeArenaBounds();
      sceneGL = buildSceneGL();
      selectedEvent = null;
      selectedComponent = null;
      if ($('field-selection')) $('field-selection').hidden = true;
      if ($('component-pin')) $('component-pin').hidden = true;
      stockIndexMap = new Map((trace.orderedStock || []).map((id, i) => [id, i]));
      const lastFrameT = Number(trace.frames?.[trace.frames.length - 1]?.t || 0);
      durationS = Math.max(Number(trace.durationS || 0), lastFrameT);
      clockS = 0;

      if ($('scope')) $('scope').textContent = `${run.title || trace.title} · ${trace.scope || 'rehearsal'} · mode: ${trace.summary?.mode || run.mode}`;
      if ($('timeline')) {
        $('timeline').min = '0';
        $('timeline').max = String(Math.max(1, Math.round(durationS * 1000)));
        $('timeline').value = '0';
      }
      if ($('raw')) $('raw').href = assetUrl(traceRes.path || run.trace);
      if (run.native && $('native')) $('native').href = assetUrl(run.native);

      const whyEl = $('run-why');
      if (whyEl) {
        if (run.why) { whyEl.hidden = false; whyEl.textContent = `Why this match matters: ${run.why}`; }
        else { whyEl.hidden = true; }
      }
      const capText = run.caption || manifest.caption;
      const capEl = $('viewer-caption');
      if (capEl) {
        if (capText) { capEl.hidden = false; capEl.textContent = String(capText); }
        else { capEl.hidden = true; }
      }
      const proj = run.projectScore || manifest.projectScore;
      const projBox = $('project-scoreboard');
      if (projBox) {
        if (proj && typeof proj === 'object') {
          projBox.hidden = false;
          if ($('project-score-label')) $('project-score-label').textContent = proj.label || 'Project score';
          if ($('project-score-basis')) $('project-score-basis').textContent = proj.basis || '';
          if ($('project-blue')) $('project-blue').textContent = String(proj.blue ?? 0);
          if ($('project-red')) $('project-red').textContent = String(proj.red ?? 0);
        } else {
          projBox.hidden = true;
        }
      }

      // Robot labels & selector
      const botSel = $('inspect-bot');
      const maxBotSel = $('max-bot');
      const labelsWrap = $('robot-labels');
      const rids = Object.keys(trace.frames?.[0]?.robotPoses || {});
      labelsWrap.replaceChildren();
      robotLabels = {};
      const optHtml = rids.map(id => {
        const spec = trace.robotSpecs?.[id];
        const roleSuffix = spec?.roleLabel ? ` (${spec.roleLabel})` : '';
        const lbl = spec?.name && spec.name !== id ? `${id} · ${spec.name}${roleSuffix}` : id;
        return `<option value="${id}">${lbl}</option>`;
      }).join('');
      botSel.innerHTML = optHtml;
      if (maxBotSel) maxBotSel.innerHTML = optHtml;
      for (const id of rids) {
        const el = document.createElement('span');
        el.className = 'robot-label ' + (id.startsWith('R') ? 'red' : 'blue');
        el.textContent = id;
        labelsWrap.append(el);
        robotLabels[id] = el;
      }
      if (preferredBot && rids.includes(preferredBot)) {
        botSel.value = preferredBot;
        if (maxBotSel) maxBotSel.value = preferredBot;
      }
      updateZoneToggleState(botSel.value);

      // Candidate chips for this run
      const candWrap = $('run-candidates');
      if (candWrap) {
        const cands = Array.isArray(run.candidates) ? run.candidates : (Array.isArray(trace.candidates) ? trace.candidates : []);
        if (cands.length) {
          candWrap.hidden = false;
          candWrap.innerHTML = cands.map(c => {
            const slots = Array.isArray(c.slots) ? c.slots : [];
            const primarySlot = slots[0] || '';
            const active = primarySlot && botSel.value === primarySlot;
            return `<button type="button" class="cand-chip${active ? ' active' : ''}" data-slot="${primarySlot}">${c.name || c.id} (${slots.join(', ')})</button>`;
          }).join('');
          for (const btn of candWrap.querySelectorAll('button[data-slot]')) {
            btn.addEventListener('click', () => {
              if (btn.dataset.slot && rids.includes(btn.dataset.slot)) {
                botSel.value = btn.dataset.slot;
                updateZoneToggleState(botSel.value);
                syncUrlQuery(run.id, botSel.value);
                draw();
              }
            });
          }
        } else {
          candWrap.hidden = true;
        }
      }

      renderPhasesBar();
      renderEventsList();
      renderRefereePanel();
      syncUrlQuery(run.id, botSel.value);
      draw();
      if (seq === activeLoadSeq) {
        hideLoadOverlay();
        if (HAS_DOM) window.__replayReady = true;
        if (IS_SKETCH_MODE && !playing && durationS > 0) togglePlay();
      }
    } catch (err) {
      if (err?.name === 'AbortError' || seq !== activeLoadSeq) return;
      if (HAS_DOM) window.__replayReady = false;
      hideLoadOverlay();
      const el = $('load-error');
      if (el) {
        el.hidden = false;
        el.textContent = `Could not load simulation: ${err.message}`;
      }
    }
  }

  function setCameraMode(overhead, reset = false) {
    camera.overhead = overhead;
    camera.azimuth = overhead ? -Math.PI / 2 : -1.25;
    camera.elevation = overhead ? Math.PI / 2 : 0.68;
    if (reset) { camera.zoom = 1.0; camera.panX = 0; camera.panY = 0; }
    $('orbit')?.classList.toggle('active', !overhead);
    $('orbit')?.setAttribute('aria-pressed', String(!overhead));
    $('top')?.classList.toggle('active', overhead);
    $('top')?.setAttribute('aria-pressed', String(overhead));
    draw();
  }

  function setMaximized(active) {
    isMaximized = active;
    document.body.classList.toggle('is-maximized', active);
    $('maximize')?.classList.toggle('active', active);
    $('maximize')?.setAttribute('aria-pressed', String(active));
    if ($('maximize')) $('maximize').textContent = active ? 'Exit full view' : 'Maximize';
    if ($('max-hud')) $('max-hud').hidden = !active;
    draw();
  }

  function escOptionText(text) {
    return String(text ?? '').replace(/[&<>"']/g, ch => ({ '&': '&#38;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function humanizeStudyId(studyId) {
    return String(studyId || '')
      .split(/[-_]+/)
      .filter(Boolean)
      .map(w => {
        const low = w.toLowerCase();
        if (low === 'rp') return 'RP';
        if (low === '3d') return '3D';
        return w.charAt(0).toUpperCase() + w.slice(1);
      })
      .join(' ');
  }

  function classifyReplayGroup(run) {
    const sid = String(run?.studyId || '').trim();
    const isSolo = Boolean(run?.solo === true || String(run?.id || '').startsWith('solo-'));
    if (sid === 'solo-scoring' || (!sid && isSolo)) {
      return { key: 'solo-baseline', label: 'Solo Bot Baseline', order: 0 };
    }
    if (sid === 'ranking' || (!sid && !isSolo)) {
      return { key: 'alliance-ranking', label: 'Alliance Tournament (6-Bot)', order: 1 };
    }
    return { key: `study:${sid}`, label: `Study: ${humanizeStudyId(sid)}`, order: 2 };
  }

  function formatRunOptionLabel(run) {
    const titleStr = String(run?.title || run?.id || '');
    const hasScore = run?.score && run.score.blue != null && run.score.red != null;
    if (!hasScore) return titleStr;
    const scorePair = `${run.score.blue}–${run.score.red}`;
    if (/\(seed\s+\d+,\s*-?\d+(?:\.\d+)?\s*[-–]\s*-?\d+(?:\.\d+)?\)/i.test(titleStr)) {
      return titleStr.replace(
        /(\(seed\s+\d+,\s*)-?\d+(?:\.\d+)?\s*[-–]\s*-?\d+(?:\.\d+)?(\))/i,
        `$1${scorePair}$2`,
      );
    }
    return titleStr;
  }

  function buildRunSelectHtml(runs) {
    const list = Array.isArray(runs) ? runs : [];
    const groups = new Map();
    list.forEach((r, i) => {
      const g = classifyReplayGroup(r);
      if (!groups.has(g.key)) groups.set(g.key, { ...g, seen: groups.size, items: [] });
      groups.get(g.key).items.push({ run: r, idx: i });
    });
    const ordered = [...groups.values()].sort((a, b) => (a.order - b.order) || (a.seen - b.seen));
    if (ordered.length <= 1) {
      return list.map((r, i) => `<option value="${i}">${escOptionText(formatRunOptionLabel(r))}</option>`).join('');
    }
    return ordered
      .map(g => `<optgroup label="${escOptionText(`${g.label} (${g.items.length})`)}">${
        g.items.map(({ run, idx }) => `<option value="${idx}">${escOptionText(formatRunOptionLabel(run))}</option>`).join('')
      }</optgroup>`)
      .join('');
  }

  function pickDefaultRunIndex(runs) {
    const list = Array.isArray(runs) ? runs : [];
    if (!list.length) return 0;
    const soloIdx = list.findIndex(r => classifyReplayGroup(r).order === 0);
    if (soloIdx >= 0) return soloIdx;
    const rankIdx = list.findIndex(r => classifyReplayGroup(r).order === 1);
    if (rankIdx >= 0) return rankIdx;
    return 0;
  }

  async function init() {
    try {
      if (HAS_DOM) window.__replayReady = false;
      updateLoadOverlay({
        eyebrow: 'Simulation stream',
        stage: 'Loading match manifest…',
        pct: null,
        indeterminate: true,
        detail: 'Connecting to replay archive…',
      });
      if ($('load-error')) $('load-error').hidden = true;
      setTransportBusy(true);
      if (gl) glState = initWebGL();
      const resp = await fetch(assetUrl('manifest.json'));
      if (!resp.ok) throw Error(`HTTP ${resp.status} loading manifest.json`);
      manifest = await resp.json();
      if (manifest.seasonLabel && $('season-eyebrow')) $('season-eyebrow').textContent = manifest.seasonLabel;

      const sel = $('run');
      const maxSel = $('max-run');
      const runOpts = buildRunSelectHtml(manifest.runs);
      sel.innerHTML = runOpts;
      if (maxSel) maxSel.innerHTML = runOpts;
      sel.addEventListener('change', () => loadRun(Number(sel.value)));
      maxSel?.addEventListener('change', () => loadRun(Number(maxSel.value)));

      const onBotChange = val => {
        if ($('inspect-bot')) $('inspect-bot').value = val;
        if ($('max-bot')) $('max-bot').value = val;
        updateZoneToggleState(val);
        syncUrlQuery(manifest.runs[currentRunIdx]?.id, val);
        draw();
      };
      $('inspect-bot')?.addEventListener('change', () => onBotChange($('inspect-bot').value));
      $('max-bot')?.addEventListener('change', () => onBotChange($('max-bot').value));
      $('toggle-ai')?.addEventListener('change', draw);
      $('toggle-zone')?.addEventListener('change', draw);
      $('toggle-rules')?.addEventListener('change', draw);
      $('play')?.addEventListener('click', togglePlay);
      $('back')?.addEventListener('click', () => {
        if (!trace?.frames?.length) return;
        pause();
        const { i0 } = findFrameBracket(clockS);
        seekTo(Number(trace.frames[Math.max(0, i0 - 1)].t || 0));
      });
      $('next')?.addEventListener('click', () => {
        if (!trace?.frames?.length) return;
        pause();
        const { i0 } = findFrameBracket(clockS);
        seekTo(Number(trace.frames[Math.min(trace.frames.length - 1, i0 + 1)].t || 0));
      });
      $('timeline')?.addEventListener('input', e => {
        pause();
        seekTo(Number(e.target.value) / 1000);
      });
      $('speed')?.addEventListener('change', () => {
        if (playing) {
          playStartS = clockS;
          playOriginMs = 0;
        }
      });
      $('orbit')?.addEventListener('click', () => setCameraMode(false, false));
      $('top')?.addEventListener('click', () => setCameraMode(true, false));
      $('reset-cam')?.addEventListener('click', () => setCameraMode(camera.overhead, true));
      $('maximize')?.addEventListener('click', () => setMaximized(!isMaximized));
      $('field-sel-clear')?.addEventListener('click', () => selectFieldComponent(null));
      $('field-sel-copy')?.addEventListener('click', async () => {
        if (!selectedComponent?.name) return;
        const btn = $('field-sel-copy');
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(selectedComponent.name);
          }
          if (btn) {
            btn.textContent = 'Copied';
            setTimeout(() => { if (btn) btn.textContent = 'Copy ID'; }, 1200);
          }
        } catch {
          if (btn) btn.textContent = 'Copy ID';
        }
      });
      window.addEventListener('keydown', e => {
        if (e.target && e.target.matches && e.target.matches('input,select,textarea')) return;
        if (e.key === 'f' || e.key === 'F') setMaximized(!isMaximized);
        else if (e.key === 'Escape') {
          if (selectedComponent) selectFieldComponent(null);
          else if (isMaximized) setMaximized(false);
        }
      });

      canvas.addEventListener('contextmenu', e => e.preventDefault());
      canvas.addEventListener('pointerdown', e => {
        drag = {
          x: e.clientX,
          y: e.clientY,
          startX: e.clientX,
          startY: e.clientY,
          button: e.button,
          moved: false,
          pan: e.shiftKey || e.button === 1 || e.button === 2,
        };
        canvas.setPointerCapture(e.pointerId);
      });
      canvas.addEventListener('pointermove', e => {
        if (!drag) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        drag.x = e.clientX; drag.y = e.clientY;
        if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 5) {
          drag.moved = true;
        }
        if (drag.pan) {
          const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
          const aspect = w / h;
          const baseScale = 0.92 * camera.zoom / Math.max(arenaBounds.hx, arenaBounds.hy * aspect);
          const worldPerPx = 2 / (w * baseScale);
          const s = Math.sin(camera.azimuth), c = Math.cos(camera.azimuth);
          const ux = -s, uy = c, vx = -c, vy = -s;
          camera.panX = Math.max(-arenaBounds.hx, Math.min(arenaBounds.hx, camera.panX - (dx * ux - dy * vx) * worldPerPx));
          camera.panY = Math.max(-arenaBounds.hy, Math.min(arenaBounds.hy, camera.panY - (dx * uy - dy * vy) * worldPerPx));
        } else {
          camera.azimuth -= dx * 0.012;
          camera.elevation = Math.max(0.22, Math.min(Math.PI / 2, camera.elevation + dy * 0.008));
        }
        draw();
      });
      canvas.addEventListener('pointerup', e => {
        const wasClick = drag && !drag.moved && drag.button === 0 && !e.shiftKey;
        drag = null;
        if (wasClick) pickFieldComponentAt(e.clientX, e.clientY);
      });
      canvas.addEventListener('pointercancel', () => { drag = null; });
      canvas.addEventListener('wheel', e => {
        e.preventDefault();
        camera.zoom = Math.max(0.45, Math.min(6.5, camera.zoom * Math.exp(-e.deltaY * 0.0015)));
        draw();
      }, { passive: false });
      canvas.addEventListener('keydown', e => {
        if (!(e.key in { ArrowLeft: 1, ArrowRight: 1, ArrowUp: 1, ArrowDown: 1 })) return;
        e.preventDefault();
        if (e.key === 'ArrowLeft') camera.azimuth -= 0.12;
        if (e.key === 'ArrowRight') camera.azimuth += 0.12;
        if (e.key === 'ArrowUp') camera.elevation = Math.min(Math.PI / 2, camera.elevation + 0.10);
        if (e.key === 'ArrowDown') camera.elevation = Math.max(0.22, camera.elevation - 0.10);
        draw();
      });
      window.addEventListener('resize', draw);

      // Honor ?run=<id|idx>&bot=<slot> deep-links
      if (IS_SKETCH_MODE) {
        if ($('toggle-ai')) $('toggle-ai').checked = true;
        if ($('toggle-zone')) $('toggle-zone').checked = false;
        if ($('toggle-rules')) $('toggle-rules').checked = false;
      }
      const params = new URLSearchParams(window.location.search);
      const reqRun = params.get('run');
      const reqBot = params.get('bot');
      let startIdx = pickDefaultRunIndex(manifest.runs);
      if (reqRun) {
        const byId = manifest.runs.findIndex(r => r.id === reqRun);
        if (byId >= 0) startIdx = byId;
        else if (/^\d+$/.test(reqRun) && Number(reqRun) < manifest.runs.length) startIdx = Number(reqRun);
      }
      await loadRun(startIdx, reqBot);
    } catch (err) {
      if (HAS_DOM) window.__replayReady = false;
      hideLoadOverlay();
      const el = $('load-error');
      if (el) {
        el.hidden = false;
        el.textContent = `Could not load replay manifest: ${err.message}`;
      }
    }
  }

  globalThis.__conceptReplayHelpers = {
    buildHopperPanelGeometry,
    buildTurretMountGeometry,
    buildRampPrismMesh,
    classifyWorldGroup,
    parseFieldGlb,
    canonicalAllianceToken,
    bareWorldThing,
    shouldSkipWorldMesh,
    lookupScoreTimeline,
    lookupRankingPointsTimeline,
    formatClimbBadges,
    formatDeliveryRoutesSummary,
    scoringZoneLines,
    formatDiagnosticTelemetry,
    interpolatePose,
    interpolatePiece,
    interpolateHumanPose,
    computeDeliveryArc,
    resolvePhaseLimit,
    polyLines,
    polygonArea2D,
    buildViewMatrix,
    projectWorldToScreenPct,
    screenPointToWorldRay,
    pickFloorZoneAtXY,
    rayHitsAabb,
    expectedDecodedBytes,
    decodeTraceBytes,
    decodeGlbBytes,
    fetchFieldGlbWithFallback,
    fetchTraceWithFallback,
    formatTransferProgress,
    humanizeStudyId,
    classifyReplayGroup,
    formatRunOptionLabel,
    buildRunSelectHtml,
    pickDefaultRunIndex,
    computeTimeScaledSegments,
    buildCreditWindowSegments,
  };

  if (HAS_DOM) init();
})();
