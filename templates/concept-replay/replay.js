// Season-neutral 3D/2D extruded match, AI & native referee replay player for Agent FRC.
(() => {
  const scriptSrc = document.currentScript?.src;
  const BASE_URL = new URL('.', scriptSrc || window.location.href);
  const assetUrl = rel => new URL(rel, BASE_URL).toString();

  const $ = id => document.getElementById(id);
  const canvas = $('field');
  const ctx = canvas?.getContext('2d');
  let manifest = null, trace = null, nativeData = null;
  let frameIdx = 0, playing = false, lastTs = 0;
  let viewMode = 'orbit', yaw = -0.68, pitch = 0.62, zoom = 1.0, panX = 0, panY = 0, drag = null;
  let arenaBounds = { minX: -5.2, maxX: 5.2, minY: -3.2, maxY: 3.2 };
  let robotBounds = {};

  function resize() {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(320, Math.round(rect.width * dpr));
    canvas.height = Math.max(200, Math.round(rect.height * dpr));
    draw();
  }

  function computeArenaBounds() {
    if (Array.isArray(trace?.fieldBoundary) && trace.fieldBoundary.length >= 3) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const pt of trace.fieldBoundary) {
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const x = Number(pt[0]), y = Number(pt[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (Number.isFinite(minX) && Number.isFinite(maxX) && maxX > minX && maxY > minY) {
        arenaBounds = { minX: minX - 0.35, maxX: maxX + 0.35, minY: minY - 0.35, maxY: maxY + 0.35 };
        return;
      }
    }
    let minX = -5.0, maxX = 5.0, minY = -3.1, maxY = 3.1;
    const extend = (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };
    if (Array.isArray(trace?.viewerMeshes)) {
      for (const m of trace.viewerMeshes) {
        if (m.body !== 'world') continue;
        if (Array.isArray(m.plan)) {
          for (const pt of m.plan) extend(pt[0], pt[1]);
        } else if (m.pos && m.size) {
          extend(m.pos[0] - m.size[0], m.pos[1] - m.size[1]);
          extend(m.pos[0] + m.size[0], m.pos[1] + m.size[1]);
        }
      }
    }
    const first = trace?.frames?.[0];
    for (const pose of Object.values(first?.robotPoses || {})) extend(pose[0], pose[1]);
    for (const pt of first?.centersM || []) extend(pt[0], pt[1]);
    arenaBounds = { minX: minX - 0.35, maxX: maxX + 0.35, minY: minY - 0.35, maxY: maxY + 0.35 };
  }

  function computeRobotBounds() {
    const out = {};
    for (const m of trace?.viewerMeshes || []) {
      if (!m.body || m.body === 'world' || m.body.startsWith('piece_') || !m.size) continue;
      const cur = out[m.body] || { hx: 0.38, hy: 0.38, topZ: 0.48 };
      if (m.name?.includes('chassis')) {
        cur.hx = Math.max(cur.hx, (m.size[0] || 0.35) + 0.08);
        cur.hy = Math.max(cur.hy, (m.size[1] || 0.35) + 0.08);
      }
      if (m.name?.includes('hopper') && m.pos) {
        cur.topZ = Math.max(cur.topZ, (m.pos[2] || 0.35) + (m.size[2] || 0.14));
      }
      out[m.body] = cur;
    }
    robotBounds = out;
  }

  function project3D(x, y, z) {
    const w = canvas.width, h = canvas.height;
    const spanX = Math.max(6, arenaBounds.maxX - arenaBounds.minX);
    const spanY = Math.max(4, arenaBounds.maxY - arenaBounds.minY);
    const baseScale = Math.min(w / (spanX * 1.18), h / (spanY * 1.32)) * zoom;
    const cx = (arenaBounds.minX + arenaBounds.maxX) * 0.5;
    const cy = (arenaBounds.minY + arenaBounds.maxY) * 0.5;
    const lx = x - cx + panX;
    const ly = y - cy + panY;
    if (viewMode === 'top') {
      return [w * 0.5 + lx * baseScale, h * 0.5 - ly * baseScale, -z];
    }
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch), sinP = Math.sin(pitch);
    const rx = lx * cosY - ly * sinY;
    const ry = lx * sinY + ly * cosY;
    const depthCam = ry * cosP - z * sinP;
    const persp = 28 / Math.max(9, 28 - depthCam);
    const syScreen = ry * sinP + z * cosP;
    return [w * 0.5 + rx * baseScale * persp, h * 0.56 - syScreen * baseScale * persp, depthCam];
  }

  function quatToMat(q) {
    const [w = 1, x = 0, y = 0, z = 0] = q || [];
    const n = Math.hypot(w, x, y, z) || 1;
    const qw = w / n, qx = x / n, qy = y / n, qz = z / n;
    return [
      1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qz * qw), 2 * (qx * qz + qy * qw),
      2 * (qx * qy + qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qx * qw),
      2 * (qx * qz - qy * qw), 2 * (qy * qz + qx * qw), 1 - 2 * (qx * qx + qy * qy),
    ];
  }

  function pushExtrudedBox(queue, cx, cy, cz, hx, hy, hz, quat, palette, lineWidth = 1.2) {
    const m = quatToMat(quat);
    const corners = [
      [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
      [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz],
    ].map(([lx, ly, lz]) => project3D(
      cx + m[0] * lx + m[1] * ly + m[2] * lz,
      cy + m[3] * lx + m[4] * ly + m[5] * lz,
      cz + m[6] * lx + m[7] * ly + m[8] * lz,
    ));
    const faces = [
      { idx: [4, 5, 6, 7], fill: palette.top },
      { idx: [0, 1, 5, 4], fill: palette.sideA },
      { idx: [1, 2, 6, 5], fill: palette.sideB },
      { idx: [2, 3, 7, 6], fill: palette.sideA },
      { idx: [3, 0, 4, 7], fill: palette.sideB },
    ];
    for (const f of faces) {
      const pts = f.idx.map(i => corners[i]);
      const depth = (pts[0][2] + pts[1][2] + pts[2][2] + pts[3][2]) * 0.25;
      queue.push({ kind: 'poly', depth, pts, fill: f.fill, stroke: palette.stroke, lineWidth });
    }
  }

  function pushExtrudedPolygon(queue, plan, band, palette, lineWidth = 1.1) {
    if (!Array.isArray(plan) || plan.length < 3 || !Array.isArray(band) || band.length < 2) return;
    const z0 = Number(band[0]) || 0;
    const z1 = Math.max(z0 + 0.015, Number(band[1]) || 0.05);
    const bot = plan.map(([x, y]) => project3D(x, y, z0));
    const top = plan.map(([x, y]) => project3D(x, y, z1));
    const n = plan.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const pts = [bot[i], bot[j], top[j], top[i]];
      const depth = (pts[0][2] + pts[1][2] + pts[2][2] + pts[3][2]) * 0.25;
      queue.push({ kind: 'poly', depth, pts, fill: i % 2 === 0 ? palette.sideA : palette.sideB, stroke: palette.stroke, lineWidth });
    }
    const topDepth = top.reduce((s, p) => s + p[2], 0) / n;
    queue.push({ kind: 'poly', depth: topDepth + 0.005, pts: top, fill: palette.top, stroke: palette.stroke, lineWidth });
  }

  function drawArenaFloor() {
    const { minX, maxX, minY, maxY } = arenaBounds;
    const hasBoundary = Array.isArray(trace?.fieldBoundary) && trace.fieldBoundary.length >= 3;
    const floorPts = hasBoundary
      ? trace.fieldBoundary.map(([x, y]) => project3D(x, y, 0))
      : [[minX, minY, 0], [maxX, minY, 0], [maxX, maxY, 0], [minX, maxY, 0]].map(p => project3D(...p));
    ctx.fillStyle = '#142038';
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = hasBoundary ? 2.4 : 2;
    ctx.beginPath();
    floorPts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Subtle alliance zone washes (Red left, Blue right)
    const midX = (minX < 0 && maxX > 0) ? 0 : (minX + maxX) * 0.5;
    const zones = [
      { x0: minX + 0.35, x1: midX - 0.6, fill: 'rgba(220, 38, 38, 0.07)' },
      { x0: midX + 0.6, x1: maxX - 0.35, fill: 'rgba(37, 99, 235, 0.07)' },
    ];
    for (const z of zones) {
      if (z.x1 <= z.x0) continue;
      const zPts = [[z.x0, minY + 0.35, 0.002], [z.x1, minY + 0.35, 0.002], [z.x1, maxY - 0.35, 0.002], [z.x0, maxY - 0.35, 0.002]].map(p => project3D(...p));
      ctx.fillStyle = z.fill;
      ctx.beginPath();
      zPts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.closePath();
      ctx.fill();
    }

    // 1-metre tactical carpet grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.13)';
    ctx.lineWidth = 1;
    for (let gx = Math.ceil(minX); gx <= Math.floor(maxX); gx += 1) {
      const [a, b] = [project3D(gx, minY, 0.003), project3D(gx, maxY, 0.003)];
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
    for (let gy = Math.ceil(minY); gy <= Math.floor(maxY); gy += 1) {
      const [a, b] = [project3D(minX, gy, 0.003), project3D(maxX, gy, 0.003)];
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }

    // Centerline
    const [m0, m1] = [project3D(midX, minY, 0.006), project3D(midX, maxY, 0.006)];
    ctx.strokeStyle = 'rgba(226, 232, 240, 0.34)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(m0[0], m0[1]);
    ctx.lineTo(m1[0], m1[1]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function draw() {
    if (!ctx) return;
    const w = canvas.width, h = canvas.height;
    ctx.fillStyle = '#0b1324';
    ctx.fillRect(0, 0, w, h);
    if (!trace || !trace.frames || !trace.frames.length) return;

    const frame = trace.frames[Math.min(frameIdx, trace.frames.length - 1)];
    const aiFrame = trace.aiFrames?.[Math.min(frameIdx, (trace.aiFrames?.length || 1) - 1)];
    const selectedRid = $('inspect-bot')?.value || '';
    const showRules = Boolean($('toggle-rules')?.checked);

    drawArenaFloor();

    // AI planned floor corridors
    if ($('toggle-ai')?.checked && aiFrame?.robots) {
      for (const [rid, info] of Object.entries(aiFrame.robots)) {
        if (!Array.isArray(info.pathXY) || info.pathXY.length < 2) continue;
        const isRed = rid.toUpperCase().startsWith('R');
        ctx.strokeStyle = isRed ? 'rgba(248, 113, 113, 0.8)' : 'rgba(96, 165, 250, 0.8)';
        ctx.lineWidth = rid === selectedRid ? 2.8 : 1.6;
        ctx.setLineDash(rid === selectedRid ? [] : [5, 4]);
        ctx.beginPath();
        info.pathXY.forEach(([x, y], i) => {
          const [sx, sy] = project3D(x, y, 0.03);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Floor drop shadows & airborne stems for 3D game pieces
    for (const pt of frame.centersM || []) {
      const z = pt[2] || 0.08;
      const [gx, gy] = project3D(pt[0], pt[1], 0.005);
      const rShadow = Math.max(2.2, 4.4 * zoom * Math.max(0.45, 1 - z * 0.25));
      ctx.fillStyle = 'rgba(2, 6, 23, 0.55)';
      ctx.beginPath();
      ctx.ellipse(gx, gy, rShadow * 1.2, rShadow * 0.65, 0, 0, Math.PI * 2);
      ctx.fill();
      if (z > 0.22) {
        const [px, py] = project3D(pt[0], pt[1], z);
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(px, py);
        ctx.stroke();
      }
    }

    // Depth-sorted 3D geometry queue
    const queue = [];

    // 1. World static 3D obstacles / goals / ledges (exact polygons when type===7, else boxes)
    for (const m of trace.viewerMeshes || []) {
      if (m.body !== 'world') continue;
      const hz = m.size ? m.size[2] : (Array.isArray(m.band) ? (m.band[1] - m.band[0]) * 0.5 : 0.25);
      const isTall = hz > 0.45;
      const isLow = hz <= 0.16;
      const al = m.alliance;
      const palette = al === 'red'
        ? { top: 'rgba(220, 38, 38, 0.58)', sideA: 'rgba(185, 28, 28, 0.54)', sideB: 'rgba(153, 27, 27, 0.60)', stroke: 'rgba(254, 202, 202, 0.55)' }
        : al === 'blue'
          ? { top: 'rgba(37, 99, 235, 0.58)', sideA: 'rgba(29, 78, 216, 0.54)', sideB: 'rgba(30, 64, 175, 0.60)', stroke: 'rgba(191, 219, 254, 0.55)' }
          : isTall
            ? { top: 'rgba(100, 116, 139, 0.72)', sideA: 'rgba(71, 85, 105, 0.68)', sideB: 'rgba(51, 65, 85, 0.72)', stroke: 'rgba(203, 213, 225, 0.55)' }
            : isLow
              ? { top: 'rgba(45, 212, 191, 0.45)', sideA: 'rgba(20, 184, 166, 0.42)', sideB: 'rgba(13, 148, 136, 0.46)', stroke: 'rgba(153, 246, 228, 0.65)' }
              : { top: 'rgba(148, 163, 184, 0.62)', sideA: 'rgba(100, 116, 139, 0.58)', sideB: 'rgba(71, 85, 105, 0.64)', stroke: 'rgba(226, 232, 240, 0.45)' };
      if (m.type === 7 && Array.isArray(m.plan) && m.plan.length >= 3 && Array.isArray(m.band)) {
        pushExtrudedPolygon(queue, m.plan, m.band, palette, 1.0);
      } else if (m.type === 6 && m.pos && m.size) {
        pushExtrudedBox(queue, m.pos[0], m.pos[1], m.pos[2], m.size[0], m.size[1], m.size[2], null, palette, 1.1);
      } else if ((m.type === 2 || m.type === 5) && m.pos && m.size) {
        const p = project3D(m.pos[0], m.pos[1], m.pos[2]);
        queue.push({ kind: 'orb', depth: p[2], x: p[0], y: p[1], r: Math.max(4, (m.size[0] || 0.1) * 24 * zoom), fill: '#94a3b8', stroke: '#e2e8f0' });
      }
    }

    // 2. 3D oriented robots (bumper prism + chassis/hopper prism + heading nose)
    const labelQueue = [];
    for (const [rid, pose] of Object.entries(frame.robotPoses || {})) {
      const isRed = rid.toUpperCase().startsWith('R');
      const isSelected = rid === selectedRid;
      const ai = aiFrame?.robots?.[rid] || {};
      const dims = robotBounds[rid] || { hx: 0.43, hy: 0.43, topZ: 0.52 };
      const quat = pose.length >= 7 ? [pose[3], pose[4], pose[5], pose[6]] : [1, 0, 0, 0];
      const baseZ = Math.max(0.05, pose[2] || 0.05);
      const hasFault = Boolean(ai.fault);

      const bumperPalette = isRed
        ? { top: '#ef4444', sideA: '#dc2626', sideB: '#b91c1c', stroke: isSelected ? '#fde047' : '#fecaca' }
        : { top: '#3b82f6', sideA: '#2563eb', sideB: '#1d4ed8', stroke: isSelected ? '#fde047' : '#bfdbfe' };
      pushExtrudedBox(queue, pose[0], pose[1], baseZ + 0.055, dims.hx, dims.hy, 0.055, quat, bumperPalette, isSelected ? 2.2 : 1.2);

      const upperHz = Math.max(0.12, (dims.topZ - 0.16) * 0.5);
      const upperPalette = {
        top: isSelected ? '#334155' : '#24344d',
        sideA: '#1e293b',
        sideB: '#0f172a',
        stroke: hasFault && showRules ? '#f59e0b' : (isSelected ? '#fde047' : '#94a3b8'),
      };
      pushExtrudedBox(queue, pose[0], pose[1], baseZ + 0.11 + upperHz, dims.hx * 0.84, dims.hy * 0.84, upperHz, quat, upperPalette, isSelected ? 1.8 : 1.0);

      // Forward +X heading indicator on top of robot
      const m = quatToMat(quat);
      const noseZ = baseZ + 0.11 + upperHz * 2 + 0.02;
      const tail = project3D(pose[0], pose[1], noseZ);
      const tip = project3D(pose[0] + m[0] * dims.hx * 0.72, pose[1] + m[3] * dims.hx * 0.72, noseZ + m[6] * dims.hx * 0.72);
      queue.push({ kind: 'heading', depth: tip[2] + 0.05, a: tail, b: tip, color: isSelected ? '#fde047' : '#f8fafc' });

      const topCenter = project3D(pose[0], pose[1], noseZ + 0.22);
      labelQueue.push({ rid, x: topCenter[0], y: topCenter[1], isRed, isSelected, held: ai.heldCount ?? 0, fault: ai.fault, latched: ai.latched });
    }

    // 3. 3D game pieces (typed by trace.pieceShapes + trace.stockKinds)
    const centers = frame.centersM || [];
    for (let idx = 0; idx < centers.length; idx++) {
      const pt = centers[idx];
      const kind = trace.stockKinds?.[idx];
      const pSpec = (kind && trace.pieceShapes?.[kind]) || null;
      const shape = pSpec?.shape || 'ball';
      const pz = pt[2] || 0.08;
      if (shape === 'ring') {
        const p = project3D(pt[0], pt[1], pz);
        queue.push({ kind: 'ring', depth: p[2], x: p[0], y: p[1], r: Math.max(5.5, 8.2 * zoom), stroke: '#f97316', inner: '#fdba74' });
      } else if (shape === 'cube') {
        const r = pSpec?.radiusM || 0.12;
        pushExtrudedBox(queue, pt[0], pt[1], pz, r, r, r, null, { top: '#a855f7', sideA: '#9333ea', sideB: '#7e22ce', stroke: '#e9d5ff' }, 1.0);
      } else if (shape === 'cylinder') {
        const r = Math.min(0.14, pSpec?.radiusM || 0.06);
        const h = Math.min(0.32, pSpec?.heightM || 0.24);
        pushExtrudedBox(queue, pt[0], pt[1], pz, r, r * 0.55, h * 0.5, null, { top: '#f8fafc', sideA: '#cbd5e1', sideB: '#94a3b8', stroke: '#ffffff' }, 1.0);
      } else if (shape === 'cone') {
        const r = pSpec?.radiusM || 0.11;
        const apex = project3D(pt[0], pt[1], pz + r * 1.4);
        const base = [
          project3D(pt[0] - r, pt[1] - r, Math.max(0.01, pz - r * 0.5)),
          project3D(pt[0] + r, pt[1] - r, Math.max(0.01, pz - r * 0.5)),
          project3D(pt[0] + r, pt[1] + r, Math.max(0.01, pz - r * 0.5)),
          project3D(pt[0] - r, pt[1] + r, Math.max(0.01, pz - r * 0.5)),
        ];
        for (let k = 0; k < 4; k++) {
          const pts = [base[k], base[(k + 1) % 4], apex];
          queue.push({ kind: 'poly', depth: (pts[0][2] + pts[1][2] + pts[2][2]) / 3, pts, fill: k % 2 ? '#eab308' : '#facc15', stroke: '#fef08a', lineWidth: 1.0 });
        }
      } else {
        const p = project3D(pt[0], pt[1], pz);
        queue.push({ kind: 'orb', depth: p[2], x: p[0], y: p[1], r: Math.max(3.6, 5.4 * zoom), fill: '#facc15', stroke: '#fef08a' });
      }
    }

    queue.sort((a, b) => a.depth - b.depth);
    for (const item of queue) {
      if (item.kind === 'poly') {
        ctx.fillStyle = item.fill;
        ctx.strokeStyle = item.stroke;
        ctx.lineWidth = item.lineWidth;
        ctx.beginPath();
        item.pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (item.kind === 'heading') {
        ctx.strokeStyle = item.color;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(item.a[0], item.a[1]);
        ctx.lineTo(item.b[0], item.b[1]);
        ctx.stroke();
      } else if (item.kind === 'ring') {
        ctx.strokeStyle = item.stroke;
        ctx.lineWidth = Math.max(2.6, item.r * 0.42);
        ctx.beginPath();
        ctx.arc(item.x, item.y, item.r * 0.72, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = item.inner;
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.arc(item.x, item.y, item.r * 0.92, 0, Math.PI * 2);
        ctx.stroke();
      } else if (item.kind === 'orb') {
        ctx.fillStyle = item.fill;
        ctx.strokeStyle = item.stroke;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(item.x, item.y, item.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // Crisp robot callout badges on top
    ctx.font = '700 12px "Barlow Condensed", system-ui, sans-serif';
    for (const lbl of labelQueue) {
      const text = `${lbl.rid}${lbl.held ? ` · ${lbl.held}` : ''}${lbl.latched ? ' ★' : ''}${lbl.fault ? ` [${lbl.fault}]` : ''}`;
      const tw = ctx.measureText(text).width + 10;
      const bx = lbl.x - tw * 0.5;
      const by = lbl.y - 16;
      ctx.fillStyle = lbl.isSelected ? 'rgba(250, 204, 21, 0.94)' : (lbl.isRed ? 'rgba(153, 27, 27, 0.88)' : 'rgba(29, 78, 216, 0.88)');
      ctx.fillRect(bx, by, tw, 17);
      ctx.fillStyle = lbl.isSelected ? '#0f172a' : '#ffffff';
      ctx.fillText(text, bx + 5, by + 12.5);
    }

    updateHud(frame, aiFrame);
  }

  function renderRefereePanel() {
    const rd = nativeData?.nativeOutcome?.readings?.[0];
    const completeEl = $('referee-complete');
    const creditsEl = $('referee-credits');
    const violEl = $('referee-violations');
    const openEl = $('referee-open');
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
    const hasOpen = !score.complete || undecided.length > 0 || incomplete.length > 0 || untold.length > 0;
    if (completeEl) {
      completeEl.textContent = hasOpen
        ? (undecided.length > 0 ? `INCOMPLETE: ${undecided.length} UNDECIDED` : 'INCOMPLETE')
        : 'OFFICIAL · COMPLETE';
      completeEl.className = `chip ${hasOpen ? 'warn' : 'pass'}`;
    }

    // Paid match credit lines from score.alliances + rd.credits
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

    // Rule violations from liveViolations + rd.violations
    const allViols = [...(trace?.liveViolations || []), ...(rd.violations || [])];
    const seenV = new Set();
    const violItems = [];
    for (const v of allViols) {
      const key = `${v.rule || v.limit || v.id || ''}|${v.robot || v.actor || v.alliance || ''}`;
      if (seenV.has(key)) continue;
      seenV.add(key);
      const tStr = v.t != null ? `t=${Number(v.t).toFixed(1)}s ` : '';
      const who = v.robot || v.actor || v.alliance || 'robot';
      const label = v.limit || v.rule || v.reason || v.kind || 'limit exceeded';
      violItems.push(`<li class="viol">${tStr}<strong>${who}</strong> · <code>${label}</code></li>`);
    }
    violEl.innerHTML = violItems.length ? violItems.join('') : '<li class="empty">No rule violations cited.</li>';

    // Open & undecided checks
    const openItems = [];
    for (const u of undecided) {
      const id = u.achievement || u.row || u.id || 'check';
      const reason = u.reason || u.status || 'needs downstream witness';
      openItems.push(`<li class="open"><code>${id}</code> · ${reason}</li>`);
    }
    for (const inc of incomplete) {
      openItems.push(`<li class="open">Incomplete: ${typeof inc === 'string' ? inc : JSON.stringify(inc)}</li>`);
    }
    for (const unt of untold) {
      openItems.push(`<li class="open">Untold: ${typeof unt === 'string' ? unt : JSON.stringify(unt)}</li>`);
    }
    openEl.innerHTML = openItems.length
      ? openItems.join('')
      : '<li class="empty">All modeled referee checks resolved on this horizon.</li>';
  }

  function updateHud(frame, aiFrame) {
    const t = Number(frame.t || 0);
    $('clock').textContent = `${t.toFixed(3)} s`;
    $('timeline').value = String(frameIdx);
    const s = trace.summary || {};
    $('blue').textContent = String(s.blueMatchPoints ?? 0);
    $('red').textContent = String(s.redMatchPoints ?? 0);
    $('mode-summary').textContent = `${s.mode || 'kinematic'} (${s.elapsedSolverS ?? 0}s solver)`;

    if ($('phase')) {
      const autoCut = (trace.durationS && trace.durationS <= 20) ? 4.0 : 10.0;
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
    const ai = aiFrame?.robots?.[rid] || {};
    if ($('ai-module')) $('ai-module').textContent = ai.module || '-';
    $('ai-state').textContent = ai.action ? `${ai.action}${ai.goal ? ' -> ' + ai.goal : ''}` : '-';
    $('ai-held').textContent = ai.heldCount !== undefined ? `${ai.heldCount} / ${ai.capacity ?? '?'}` : '-';
    const driverId = ai.driver || s.driverProfiles?.[rid] || 'elite';
    if ($('driver-badge')) $('driver-badge').textContent = `DRIVER: ${String(driverId).toUpperCase()}`;

    const faultEl = $('fault-badge');
    if (faultEl) {
      if (ai.fault) {
        faultEl.hidden = false;
        faultEl.textContent = `[${ai.fault}]`;
      } else {
        faultEl.hidden = true;
      }
    }

    const provEl = $('custom-provenance');
    if (provEl) {
      const cbs = Array.isArray(s.customBehaviors) ? s.customBehaviors : [];
      if (cbs.length) {
        provEl.hidden = false;
        provEl.textContent = cbs
          .map(c => `custom:${c.name} (${String(c.sha256 || '').slice(0, 8)}): ${c.reason} [Limits: ${c.limits}]`)
          .join(' | ');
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
    $('frame-time').textContent = `Frame ${frameIdx + 1} / ${trace.frames.length} · model v${trace.modelVersion ?? '?'}`;
  }

  async function loadRun(idx) {
    const run = manifest.runs[idx];
    if (!run) return;
    const [traceResp, nativeResp] = await Promise.all([
      fetch(assetUrl(run.trace)),
      run.native ? fetch(assetUrl(run.native)).catch(() => null) : Promise.resolve(null),
    ]);
    if (!traceResp.ok) throw Error(`HTTP ${traceResp.status} loading ${run.trace}`);
    trace = await traceResp.json();
    nativeData = nativeResp && nativeResp.ok ? await nativeResp.json() : null;
    computeArenaBounds();
    computeRobotBounds();
    frameIdx = 0;
    playing = false;
    $('play').textContent = 'Play';
    $('scope').textContent = `${trace.title || run.title} · ${trace.scope || 'rehearsal'} · mode: ${trace.summary?.mode || run.mode}`;
    $('timeline').max = String(Math.max(0, (trace.frames?.length || 1) - 1));
    $('raw').href = assetUrl(run.trace);
    if (run.native) $('native').href = assetUrl(run.native);
    const botSel = $('inspect-bot');
    const rids = Object.keys(trace.frames?.[0]?.robotPoses || {});
    botSel.innerHTML = rids.map(id => `<option value="${id}">${id}</option>`).join('');
    const evEl = $('events');
    const shots = Object.entries(trace.summary?.shotCounts || {}).map(([k, v]) => `<li><strong>${k}</strong>: ${v} scored release${v === 1 ? '' : 's'}</li>`);
    evEl.innerHTML = shots.length ? shots.join('') : '<li>No scored releases recorded.</li>';
    renderRefereePanel();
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
      const resp = await fetch(assetUrl('manifest.json'));
      if (!resp.ok) throw Error(`HTTP ${resp.status} loading manifest.json`);
      manifest = await resp.json();
      if (manifest.seasonLabel) $('season-eyebrow').textContent = manifest.seasonLabel;
      const capEl = $('viewer-caption');
      if (capEl) {
        if (manifest.caption) {
          capEl.hidden = false;
          capEl.textContent = String(manifest.caption);
        } else {
          capEl.hidden = true;
        }
      }
      const projBox = $('project-scoreboard');
      if (projBox) {
        if (manifest.projectScore && typeof manifest.projectScore === 'object') {
          projBox.hidden = false;
          if ($('project-score-label')) $('project-score-label').textContent = manifest.projectScore.label || 'Project score';
          if ($('project-score-basis')) $('project-score-basis').textContent = manifest.projectScore.basis || '';
          if ($('project-blue')) $('project-blue').textContent = String(manifest.projectScore.blue ?? 0);
          if ($('project-red')) $('project-red').textContent = String(manifest.projectScore.red ?? 0);
        } else {
          projBox.hidden = true;
        }
      }
      const sel = $('run');
      sel.innerHTML = manifest.runs.map((r, i) => `<option value="${i}">${r.title}</option>`).join('');
      sel.addEventListener('change', () => loadRun(Number(sel.value)));
      $('inspect-bot').addEventListener('change', draw);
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
      $('orbit').addEventListener('click', () => {
        viewMode = 'orbit';
        $('orbit').classList.add('active'); $('orbit').setAttribute('aria-pressed', 'true');
        $('top').classList.remove('active'); $('top').setAttribute('aria-pressed', 'false');
        draw();
      });
      $('top').addEventListener('click', () => {
        viewMode = 'top';
        $('top').classList.add('active'); $('top').setAttribute('aria-pressed', 'true');
        $('orbit').classList.remove('active'); $('orbit').setAttribute('aria-pressed', 'false');
        draw();
      });
      $('reset-cam').addEventListener('click', () => { yaw = -0.68; pitch = 0.62; zoom = 1.0; panX = 0; panY = 0; draw(); });
      $('maximize').addEventListener('click', () => {
        const arena = document.querySelector('.arena');
        const active = arena.classList.toggle('maximized');
        $('maximize').setAttribute('aria-pressed', String(active));
        resize();
      });
      canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, shift: e.shiftKey }; });
      window.addEventListener('pointerup', () => { drag = null; });
      window.addEventListener('pointermove', e => {
        if (!drag) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        drag.x = e.clientX; drag.y = e.clientY;
        if (drag.shift) { panX += dx * 0.015; panY -= dy * 0.015; }
        else { yaw += dx * 0.008; pitch = Math.max(0.15, Math.min(1.45, pitch + dy * 0.008)); }
        draw();
      });
      canvas.addEventListener('wheel', e => { e.preventDefault(); zoom = Math.max(0.4, Math.min(4.0, zoom * (e.deltaY > 0 ? 0.92 : 1.08))); draw(); }, { passive: false });
      window.addEventListener('resize', resize);
      await loadRun(0);
      resize();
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
