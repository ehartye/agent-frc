// Season-neutral WebGL2 3D match, AI & native referee replay player for Agent FRC.
// Uses hardware DEPTH_TEST, constant-scale orthographic-tilt projection (elevation >= 0.22 rad
// above the arena floor), articulated 3D concept bots, typed 3D game pieces, and native field meshes.
(() => {
  'use strict';

  const scriptSrc = document.currentScript?.src;
  const BASE_URL = new URL('.', scriptSrc || window.location.href);
  const assetUrl = rel => new URL(rel, BASE_URL).toString();

  const $ = id => document.getElementById(id);
  const canvas = $('field');
  const gl = canvas?.getContext('webgl2', { antialias: true, alpha: false }) || null;
  const ctx2d = !gl ? canvas?.getContext('2d') : null;

  const COLOR = {
    floor: [0.150, 0.205, 0.265],
    marking: [0.66, 0.75, 0.84],
    blueTape: [0.38, 0.68, 0.98],
    redTape: [0.94, 0.42, 0.42],
    steel: [0.44, 0.56, 0.63],
    wall: [0.48, 0.62, 0.68],
    rampBlue: [0.22, 0.44, 0.72],
    rampRed: [0.66, 0.25, 0.27],
    rampNeutral: [0.56, 0.55, 0.44],
    structBlue: [0.26, 0.48, 0.74],
    structRed: [0.60, 0.27, 0.29],
    rimBlue: [0.40, 0.86, 1.0],
    rimRed: [1.0, 0.46, 0.38],
    rimNeutral: [0.95, 0.82, 0.36],
    chassis: [0.34, 0.43, 0.48],
    hopper: [0.23, 0.33, 0.42],
    intake: [0.95, 0.74, 0.24],
    shooter: [0.92, 0.45, 0.18],
    hook: [0.95, 0.66, 0.36],
    red: [0.78, 0.21, 0.20],
    blue: [0.24, 0.56, 0.91],
    pieceDefault: [0.94, 0.72, 0.24],
    pieceRing: [0.96, 0.46, 0.14],
    pieceTube: [0.93, 0.95, 0.98],
    pieceAlt: [0.22, 0.80, 0.68],
    aiPath: [0.30, 0.92, 1.0],
    aiTarget: [1.0, 0.92, 0.28],
    shotArc: [1.0, 0.56, 0.16],
    ruleOk: [0.25, 0.88, 0.64],
    ruleBad: [0.98, 0.22, 0.22],
  };

  const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const camera = { azimuth: -1.25, elevation: 0.68, zoom: 1.0, panX: 0, panY: 0, overhead: false };

  let manifest = null;
  let currentRunIdx = 0;
  let trace = null;
  let nativeData = null;
  let frameIdx = 0;
  let playing = false;
  let lastTs = 0;
  let drag = null;
  let isMaximized = false;
  let arenaBounds = { minX: -8.3, maxX: 8.3, minY: -4.1, maxY: 4.1, cx: 0, cy: 0, hx: 8.6, hy: 4.4 };
  let glState = null;
  let sceneGL = null;
  let robotLabels = {};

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
    gl.useProgram(prog);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    return {
      prog,
      world: gl.getUniformLocation(prog, 'world'),
      view: gl.getUniformLocation(prog, 'view'),
      tint: gl.getUniformLocation(prog, 'tint'),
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

  function pushTri(out, a, b, c) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    out.push(a[0], a[1], a[2], nx, ny, nz, b[0], b[1], b[2], nx, ny, nz, c[0], c[1], c[2], nx, ny, nz);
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

  // Triangulate a 2D polygon (convex or simple concave via ear clipping) and extrude over [z0, z1].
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
    const s = Math.sin(camera.azimuth), c = Math.cos(camera.azimuth);
    const l = Math.sin(camera.elevation), a = Math.cos(camera.elevation);
    const u = [-s, c, 0], v = [-l * c, -l * s, a], d = [-a * c, -a * s, -l];
    const aspect = w / Math.max(1, h);
    const baseScale = 0.92 * camera.zoom / Math.max(arenaBounds.hx, arenaBounds.hy * aspect);
    const x = baseScale, y = baseScale * aspect;
    const depth = 0.032;
    const px = camera.panX + arenaBounds.cx;
    const py = camera.panY + arenaBounds.cy;
    const tx = -x * (u[0] * px + u[1] * py);
    const ty = -y * (v[0] * px + v[1] * py) - 0.04;
    const tz = -depth * (d[0] * px + d[1] * py);
    return new Float32Array([
      x * u[0], y * v[0], depth * d[0], 0,
      x * u[1], y * v[1], depth * d[1], 0,
      x * u[2], y * v[2], depth * d[2], 0,
      tx, ty, tz, 1,
    ]);
  }

  function poseMatrix(x, y, z, qw, qx, qy, qz) {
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

  function polyLines(pts, z) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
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

  function classifyWorldGroup(mesh) {
    const n = String(mesh.name || '').toLowerCase();
    const al = String(mesh.alliance || '').toUpperCase();
    const isBlue = al === 'BLUE' || n.includes('blue');
    const isRed = al === 'RED' || n.includes('red');
    if (mesh.traversable || n.includes('ramp') || n.includes('bump')) {
      return isBlue ? 'rampBlue' : (isRed ? 'rampRed' : 'rampNeutral');
    }
    if (n.includes('wall') || n.includes('perimeter') || n.includes('guard')) return 'wall';
    if (isBlue) return 'structBlue';
    if (isRed) return 'structRed';
    return 'steel';
  }

  function buildSceneGL() {
    if (!gl || !glState || !trace) return null;
    if (sceneGL) {
      for (const b of sceneGL.buffersToFree) if (b) gl.deleteBuffer(b);
    }
    const buffersToFree = [];
    const track = buf => { buffersToFree.push(buf); return buf; };

    // Floor polygon from native fieldBoundary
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
    const midX = (arenaBounds.minX < 0 && arenaBounds.maxX > 0) ? 0 : arenaBounds.cx;
    const whiteLines = [
      ...polyLines(boundary, 0.004),
      midX, arenaBounds.minY + 0.35, 0.004, 0, 0, 1, midX, arenaBounds.maxY - 0.35, 0.004, 0, 0, 1,
    ];
    const blueLines = [], redLines = [];
    for (const z of trace.fieldMarkings?.zones || []) {
      if (!Array.isArray(z.plan) || z.plan.length < 3) continue;
      const dest = z.alliance === 'BLUE' ? blueLines : (z.alliance === 'RED' ? redLines : whiteLines);
      dest.push(...polyLines(z.plan, 0.005));
    }

    // Group world fixture meshes by tint category
    const worldBuckets = {};
    const addTo = (k, fn) => {
      if (!worldBuckets[k]) worldBuckets[k] = [];
      fn(worldBuckets[k]);
    };
    for (const m of trace.viewerMeshes || []) {
      if (m.body !== 'world') continue;
      const key = classifyWorldGroup(m);
      if (Array.isArray(m.plan) && Array.isArray(m.band)) {
        addTo(key, arr => pushExtrudedPolygon(arr, m.plan, m.band));
      } else if (m.pos && m.size) {
        addTo(key, arr => pushExtrudedBox(arr, m.pos[0], m.pos[1], m.pos[2], m.size[0], m.size[1], m.size[2]));
      }
    }
    const worldGroups = Object.entries(worldBuckets).map(([key, verts]) => ({
      tint: COLOR[key] || COLOR.steel,
      buf: track(makeBuf(verts)),
      count: verts.length / 6,
    }));

    // Articulated 3D Concept Bot sub-meshes per robot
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

      const bumperV = [], chassisV = [], hopperV = [], intakeV = [], turretV = [], hookV = [];
      pushExtrudedBox(bumperV, 0, 0, 0.095, hx + bmp, hy + bmp, 0.065);
      pushExtrudedBox(chassisV, 0, 0, 0.12, hx, hy, 0.09);
      const hopH = Math.max(0.10, (stowedH - 0.22) * 0.5);
      pushExtrudedBox(hopperV, -0.02, 0, 0.21 + hopH, hx * 0.82, hy * 0.80, hopH);
      pushExtrudedBox(intakeV, hx + bmp + 0.05, 0, 0.14, 0.055, hy * 0.78, 0.05);
      if (spec.hasRanged !== false) {
        pushExtrudedBox(turretV, 0.02, 0, stowedH * 0.92, hx * 0.42, hy * 0.36, 0.075);
      }
      if (spec.hasEndgame) {
        pushExtrudedBox(hookV, -hx * 0.55, 0, stowedH * 0.88, 0.04, hy * 0.45, 0.09);
      }
      robotMeshes[rid] = {
        alliance,
        hx: hx + bmp,
        hy: hy + bmp,
        stowedH,
        maxH,
        conceptName: spec.name || rid,
        capacity: spec.capacity ?? null,
        parts: [
          { role: 'bumper', tint: alliance === 'RED' ? COLOR.red : COLOR.blue, buf: track(makeBuf(bumperV)), count: bumperV.length / 6 },
          { role: 'chassis', tint: COLOR.chassis, buf: track(makeBuf(chassisV)), count: chassisV.length / 6 },
          { role: 'hopper', tint: COLOR.hopper, buf: track(makeBuf(hopperV)), count: hopperV.length / 6 },
          { role: 'intake', tint: COLOR.intake, buf: track(makeBuf(intakeV)), count: intakeV.length / 6 },
          ...(turretV.length ? [{ role: 'turret', tint: COLOR.shooter, buf: track(makeBuf(turretV)), count: turretV.length / 6 }] : []),
          ...(hookV.length ? [{ role: 'hook', tint: COLOR.hook, buf: track(makeBuf(hookV)), count: hookV.length / 6 }] : []),
        ],
      };
    }

    // Typed 3D game-piece mesh library
    const radius = Number(trace.pieceRadiusM) || 0.075;
    const pieceShape = String(trace.pieceShape || 'sphere').toLowerCase();
    let pieceMesh;
    let pieceTint = COLOR.pieceDefault;
    if (pieceShape === 'ring' || pieceShape === 'torus') {
      pieceMesh = buildRingMesh(Math.max(radius, 0.15), Math.max(0.025, radius * 0.18));
      pieceTint = COLOR.pieceRing;
    } else if (pieceShape === 'cylinder' || pieceShape === 'tube') {
      pieceMesh = buildCylinderMesh(Math.max(0.05, radius * 0.72), Math.max(0.24, radius * 3.2));
      pieceTint = COLOR.pieceTube;
    } else if (pieceShape === 'box' || pieceShape === 'cube') {
      pieceMesh = buildBoxPieceMesh(radius, radius, radius);
      pieceTint = COLOR.pieceAlt;
    } else {
      pieceMesh = buildSphereMesh(radius);
      pieceTint = COLOR.pieceDefault;
    }
    track(pieceMesh.buf);

    return {
      buffersToFree,
      floor: { buf: track(makeBuf(floorTris)), count: floorTris.length / 6 },
      white: { buf: track(makeBuf(whiteLines)), count: whiteLines.length / 6 },
      blue: { buf: track(makeBuf(blueLines)), count: blueLines.length / 6 },
      red: { buf: track(makeBuf(redLines)), count: redLines.length / 6 },
      worldGroups,
      robotMeshes,
      pieceMesh,
      pieceTint,
      instancesBuf: track(gl.createBuffer()),
      overlayBuf: track(gl.createBuffer()),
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
    gl.uniformMatrix4fv(glState.view, false, view);
    resetInstancing();

    // Floor & tape lines
    bindSurface(sceneGL.floor.buf);
    setMat(IDENTITY, COLOR.floor);
    gl.drawArrays(gl.TRIANGLES, 0, sceneGL.floor.count);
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

    // Native 3D field structures
    for (const grp of sceneGL.worldGroups) {
      if (!grp.count) continue;
      bindSurface(grp.buf);
      setMat(IDENTITY, grp.tint);
      gl.drawArrays(gl.TRIANGLES, 0, grp.count);
    }

    // Glowing 3D opening rims
    for (const op of trace.fieldMarkings?.openings || []) {
      if (!Array.isArray(op.outline) || op.outline.length < 3) continue;
      const verts = [];
      for (let i = 0; i < op.outline.length; i++) {
        const a = op.outline[i], b = op.outline[(i + 1) % op.outline.length];
        verts.push(a[0], a[1], a[2] + 0.008, 0, 0, 1, b[0], b[1], b[2] + 0.008, 0, 0, 1);
      }
      const tint = op.alliance === 'BLUE' ? COLOR.rimBlue : (op.alliance === 'RED' ? COLOR.rimRed : COLOR.rimNeutral);
      drawLinesGL(verts, IDENTITY, tint, gl.LINES);
    }

    // Articulated 3D Concept Bots + screen-projected labels
    const selectedBot = $('inspect-bot')?.value || '';
    const showAi = Boolean($('toggle-ai')?.checked);
    const showRules = Boolean($('toggle-rules')?.checked);
    const violNow = (trace.liveViolations || []).filter(v => Number(v.t ?? 0) <= Number(frame.t ?? 0) + 1e-9);

    for (const [rid, pose] of Object.entries(frame.robotPoses || {})) {
      const rm = sceneGL.robotMeshes[rid];
      if (!rm) continue;
      const [px, py, pz = 0, qw = 1, qx = 0, qy = 0, qz = 0] = pose;
      const model = poseMatrix(px, py, pz, qw, qx, qy, qz);
      const st = aiFrame?.robots?.[rid] || {};

      for (const part of rm.parts) {
        let m = model;
        if (part.role === 'intake') {
          const ext = Number(st.intakeExtM || (st.action === 'collect_stock' ? 0.14 : 0));
          m = offsetMat(model, [ext, 0, 0]);
        } else if (part.role === 'turret') {
          const yawT = Number(st.turretYawRad || 0);
          if (Math.abs(yawT) > 1e-4) m = rotateZLocal(model, yawT);
        } else if (part.role === 'hook') {
          const lift = Number(st.liftExtM || (st.latched ? 0.35 : 0));
          m = offsetMat(model, [0, 0, lift]);
        }
        bindSurface(part.buf);
        resetInstancing();
        setMat(m, part.tint);
        gl.drawArrays(gl.TRIANGLES, 0, part.count);
      }

      if (showRules) {
        const hasViol = violNow.some(v => v.robot === rid || v.actor === rid);
        const boxV = wireBoxVerts(rm.hx, rm.hy, 0, rm.maxH);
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
        }
      }

      const lbl = robotLabels[rid];
      if (lbl) {
        const lz = pz + rm.stowedH + 0.22;
        const sx = 50 + 50 * (view[0] * px + view[4] * py + view[8] * lz + view[12]);
        const sy = 50 - 50 * (view[1] * px + view[5] * py + view[9] * lz + view[13]);
        lbl.style.left = `${sx}%`;
        lbl.style.top = `${sy}%`;
        const heldTxt = st.heldCount !== undefined ? ` (${st.heldCount})` : '';
        lbl.textContent = `${rid}${st.action ? ' · ' + st.action : ''}${heldTxt}`;
        lbl.classList.toggle('selected', rid === selectedBot);
        lbl.classList.toggle('fault', Boolean(st.fault));
      }
    }

    // Instanced 3D game pieces
    const centers = frame.centersM || [];
    if (centers.length) {
      const flat = new Float32Array(centers.length * 3);
      for (let i = 0; i < centers.length; i++) {
        flat[i * 3] = centers[i][0];
        flat[i * 3 + 1] = centers[i][1];
        flat[i * 3 + 2] = centers[i][2];
      }
      bindSurface(sceneGL.pieceMesh.buf);
      gl.bindBuffer(gl.ARRAY_BUFFER, sceneGL.instancesBuf);
      gl.bufferData(gl.ARRAY_BUFFER, flat, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 12, 0);
      gl.vertexAttribDivisor(2, 1);
      setMat(IDENTITY, sceneGL.pieceTint);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, sceneGL.pieceMesh.count, centers.length);
      resetInstancing();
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
    ctx2d.fillStyle = '#facc15';
    for (const pt of frame.centersM || []) {
      ctx2d.beginPath();
      ctx2d.arc(px(pt[0]), py(pt[1]), 3, 0, Math.PI * 2);
      ctx2d.fill();
    }
  }

  function draw() {
    if (!trace || !trace.frames?.length) return;
    const frame = trace.frames[Math.min(frameIdx, trace.frames.length - 1)];
    const aiFrame = trace.aiFrames?.[Math.min(frameIdx, (trace.aiFrames?.length || 1) - 1)];
    if (gl && sceneGL) drawWebGL(frame, aiFrame);
    else drawFallback2D(frame);
    updateHud(frame, aiFrame);
  }

  function renderRefereePanel() {
    const rd = nativeData?.nativeOutcome?.readings?.[0];
    const completeEl = $('referee-complete');
    const creditsEl = $('referee-credits');
    const violEl = $('referee-violations');
    const openEl = $('referee-open');
    const openHeading = $('referee-open-heading');
    if (!creditsEl || !violEl || !openEl) return;

    if (!rd) {
      if (completeEl) { completeEl.textContent = 'UNAVAILABLE'; completeEl.className = 'chip neutral'; }
      creditsEl.innerHTML = '<li class="empty">No native referee receipt loaded.</li>';
      violEl.innerHTML = '<li class="empty">No violations recorded.</li>';
      openEl.innerHTML = '<li class="empty">No open checks recorded.</li>';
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
        creditItems.push(`<li><strong>${alliance}</strong> · ${line.label || line.row}: <strong>+${pts}</strong> pts <code>${line.row || ''}</code></li>`);
      }
    }
    if (!creditItems.length && Array.isArray(rd.credits)) {
      for (const c of rd.credits) {
        creditItems.push(`<li><strong>${c.alliance || ''}</strong> · <code>${c.achievement}</code> ×${c.count ?? 1} (${c.period || 'match'})</li>`);
      }
    }
    creditsEl.innerHTML = creditItems.length ? creditItems.join('') : '<li class="empty">No paid match credits recorded.</li>';

    const allViols = [...(trace?.liveViolations || []), ...(rd.violations || [])];
    const seenV = new Set();
    const violItems = [];
    for (const v of allViols) {
      const key = `${v.rule || v.limit || v.id || ''}|${v.robot || v.actor || v.alliance || ''}`;
      if (seenV.has(key)) continue;
      seenV.add(key);
      const tStr = v.t != null ? `t=${Number(v.t).toFixed(1)}s ` : '';
      const who = v.robot || v.actor || v.alliance || 'robot';
      const lbl = v.limit || v.rule || v.reason || v.kind || 'limit exceeded';
      violItems.push(`<li class="viol">${tStr}<strong>${who}</strong> · <code>${lbl}</code></li>`);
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

  function updateHud(frame, aiFrame) {
    const t = Number(frame.t || 0);
    $('clock').textContent = `${t.toFixed(3)} s`;
    $('timeline').value = String(frameIdx);
    const s = trace.summary || {};
    const bPts = String(s.blueMatchPoints ?? 0);
    const rPts = String(s.redMatchPoints ?? 0);
    $('blue').textContent = bPts;
    $('red').textContent = rPts;
    if ($('max-blue')) $('max-blue').textContent = bPts;
    if ($('max-red')) $('max-red').textContent = rPts;
    $('mode-summary').textContent = `${s.mode || 'kinematic'} (${s.elapsedSolverS ?? 0}s solver)`;

    if ($('phase')) {
      const autoCut = (trace.durationS && trace.durationS <= 20) ? 4.0 : 15.0;
      $('phase').textContent = t < autoCut ? 'Opening · Autonomous' : 'Main · Driver-operated';
    }

    const winEl = $('target-window');
    if (winEl) {
      const windows = trace.activeCreditWindows;
      if (Array.isArray(windows) && windows.length) {
        const active = windows.some(w => t >= w.start && t <= w.end);
        winEl.textContent = active ? 'WINDOW OPEN' : 'WINDOW STANDBY';
        winEl.className = `chip ${active ? 'active' : 'warn'}`;
      } else {
        winEl.textContent = 'WINDOW OPEN';
        winEl.className = 'chip active';
      }
    }

    const rid = $('inspect-bot').value;
    if ($('max-bot') && $('max-bot').value !== rid) $('max-bot').value = rid;
    const ai = aiFrame?.robots?.[rid] || {};
    if ($('ai-module')) $('ai-module').textContent = ai.module || '-';
    $('ai-state').textContent = ai.action ? `${ai.action}${ai.goal ? ' -> ' + ai.goal : ''}` : '-';
    $('ai-held').textContent = ai.heldCount !== undefined ? `${ai.heldCount} / ${ai.capacity ?? '?'}` : '-';
    if ($('max-ai')) $('max-ai').textContent = `${rid}: ${ai.action || '-'} (${ai.heldCount ?? 0}/${ai.capacity ?? '?'})`;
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

    const viols = s.violationCount ?? 0;
    const badge = $('rule-badge');
    badge.textContent = viols === 0 ? 'RULES PASS' : `${viols} VIOLATION${viols > 1 ? 'S' : ''}`;
    badge.className = `chip ${viols === 0 ? 'pass' : 'fail'}`;
    $('rule-status').textContent = `peak height ${(s.peakUprightHeightM?.[rid] ?? 0).toFixed(3)} m, ext ${(s.peakExtensionM?.[rid] ?? 0).toFixed(3)} m`;
    $('ai-bottleneck').textContent = s.timeDiagnostics?.[rid]?.bottleneckHint || '-';
    $('frame-time').textContent = `Frame ${frameIdx + 1} / ${trace.frames.length} · ${gl ? 'WebGL2 3D' : '2D fallback'} · model v${trace.modelVersion ?? '?'}`;
  }

  function syncUrlQuery(runId, botId) {
    try {
      const url = new URL(window.location.href);
      if (runId) url.searchParams.set('run', runId);
      if (botId) url.searchParams.set('bot', botId);
      window.history.replaceState(null, '', url.toString());
    } catch {
      // Ignore in sandboxed/file origins.
    }
  }

  async function loadRun(idx, preferredBot = null) {
    const run = manifest.runs[idx];
    if (!run) return;
    currentRunIdx = idx;
    if ($('run')) $('run').value = String(idx);
    if ($('max-run')) $('max-run').value = String(idx);

    const [traceResp, nativeResp] = await Promise.all([
      fetch(assetUrl(run.trace)),
      run.native ? fetch(assetUrl(run.native)).catch(() => null) : Promise.resolve(null),
    ]);
    if (!traceResp.ok) throw Error(`HTTP ${traceResp.status} loading ${run.trace}`);
    trace = await traceResp.json();
    nativeData = nativeResp && nativeResp.ok ? await nativeResp.json() : null;
    computeArenaBounds();
    sceneGL = buildSceneGL();
    frameIdx = 0;
    playing = false;
    $('play').textContent = 'Play';
    $('scope').textContent = `${run.title || trace.title} · ${trace.scope || 'rehearsal'} · mode: ${trace.summary?.mode || run.mode}`;
    $('timeline').max = String(Math.max(0, (trace.frames?.length || 1) - 1));
    $('raw').href = assetUrl(run.trace);
    if (run.native) $('native').href = assetUrl(run.native);

    // Run-level or manifest-level why / caption / project score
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
      const lbl = spec?.name && spec.name !== id ? `${id} · ${spec.name}` : id;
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

    // Candidate chips for this run
    const candWrap = $('run-candidates');
    if (candWrap) {
      const cands = Array.isArray(run.candidates) ? run.candidates : [];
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
              syncUrlQuery(run.id, botSel.value);
              draw();
            }
          });
        }
      } else {
        candWrap.hidden = true;
      }
    }

    const evEl = $('events');
    const shots = Object.entries(trace.summary?.shotCounts || {}).map(([k, v]) => `<li><strong>${k}</strong>: ${v} ranged release${v === 1 ? '' : 's'}</li>`);
    const places = Object.entries(trace.summary?.placedCounts || {}).filter(([, v]) => v > 0).map(([k, v]) => `<li><strong>${k}</strong>: ${v} placement${v === 1 ? '' : 's'}</li>`);
    const evRows = [...shots, ...places];
    evEl.innerHTML = evRows.length ? evRows.join('') : '<li>No scored releases recorded.</li>';

    renderRefereePanel();
    syncUrlQuery(run.id, botSel.value);
    draw();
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

  function tick(ts) {
    if (playing && trace?.frames?.length) {
      const speed = Number($('speed').value || 1);
      const stepMs = (trace.stepS || 0.1) * 1000 / speed;
      if (ts - lastTs >= stepMs) {
        lastTs = ts;
        frameIdx = (frameIdx + 1) % trace.frames.length;
        draw();
      }
    }
    requestAnimationFrame(tick);
  }

  async function init() {
    try {
      if (gl) glState = initWebGL();
      const resp = await fetch(assetUrl('manifest.json'));
      if (!resp.ok) throw Error(`HTTP ${resp.status} loading manifest.json`);
      manifest = await resp.json();
      if (manifest.seasonLabel && $('season-eyebrow')) $('season-eyebrow').textContent = manifest.seasonLabel;

      const sel = $('run');
      const maxSel = $('max-run');
      const runOpts = manifest.runs.map((r, i) => `<option value="${i}">${r.title}</option>`).join('');
      sel.innerHTML = runOpts;
      if (maxSel) maxSel.innerHTML = runOpts;
      sel.addEventListener('change', () => loadRun(Number(sel.value)));
      maxSel?.addEventListener('change', () => loadRun(Number(maxSel.value)));

      $('inspect-bot').addEventListener('change', () => {
        syncUrlQuery(manifest.runs[currentRunIdx]?.id, $('inspect-bot').value);
        draw();
      });
      $('max-bot')?.addEventListener('change', () => {
        $('inspect-bot').value = $('max-bot').value;
        syncUrlQuery(manifest.runs[currentRunIdx]?.id, $('inspect-bot').value);
        draw();
      });
      $('toggle-ai').addEventListener('change', draw);
      $('toggle-rules').addEventListener('change', draw);
      $('play').addEventListener('click', () => {
        playing = !playing;
        $('play').textContent = playing ? 'Pause' : 'Play';
        lastTs = performance.now();
      });
      $('back').addEventListener('click', () => { playing = false; $('play').textContent = 'Play'; frameIdx = Math.max(0, frameIdx - 1); draw(); });
      $('next').addEventListener('click', () => { playing = false; $('play').textContent = 'Play'; frameIdx = Math.min((trace?.frames?.length || 1) - 1, frameIdx + 1); draw(); });
      $('timeline').addEventListener('input', e => { playing = false; $('play').textContent = 'Play'; frameIdx = Number(e.target.value); draw(); });
      $('orbit').addEventListener('click', () => setCameraMode(false, false));
      $('top').addEventListener('click', () => setCameraMode(true, false));
      $('reset-cam').addEventListener('click', () => setCameraMode(false, true));
      $('maximize').addEventListener('click', () => setMaximized(!isMaximized));
      window.addEventListener('keydown', e => {
        if (e.key === 'f' || e.key === 'F') setMaximized(!isMaximized);
        else if (e.key === 'Escape' && isMaximized) setMaximized(false);
      });

      canvas.addEventListener('contextmenu', e => e.preventDefault());
      canvas.addEventListener('pointerdown', e => {
        drag = { x: e.clientX, y: e.clientY, pan: e.shiftKey || e.button === 1 || e.button === 2 };
        canvas.setPointerCapture(e.pointerId);
      });
      canvas.addEventListener('pointermove', e => {
        if (!drag) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        drag.x = e.clientX; drag.y = e.clientY;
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
      for (const ev of ['pointerup', 'pointercancel']) canvas.addEventListener(ev, () => { drag = null; });
      canvas.addEventListener('wheel', e => {
        e.preventDefault();
        camera.zoom = Math.max(0.45, Math.min(6.5, camera.zoom * Math.exp(-e.deltaY * 0.0015)));
        draw();
      }, { passive: false });
      window.addEventListener('resize', draw);

      // Honor ?run=<id|idx>&bot=<slot> deep-links
      const params = new URLSearchParams(window.location.search);
      const reqRun = params.get('run');
      const reqBot = params.get('bot');
      let startIdx = 0;
      if (reqRun) {
        const byId = manifest.runs.findIndex(r => r.id === reqRun);
        if (byId >= 0) startIdx = byId;
        else if (/^\d+$/.test(reqRun) && Number(reqRun) < manifest.runs.length) startIdx = Number(reqRun);
      }
      await loadRun(startIdx, reqBot);
      requestAnimationFrame(tick);
    } catch (err) {
      const el = $('load-error');
      if (el) {
        el.hidden = false;
        el.textContent = `Could not load replay manifest: ${err.message}`;
      }
    }
  }

  init();
})();
