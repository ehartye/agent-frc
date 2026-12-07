// Season-neutral 3D/2D WebGL2 & Canvas2D match replay player for Agent FRC conceptual design.
(() => {
  const $ = id => document.getElementById(id);
  const canvas = $('field');
  const ctx = canvas.getContext('2d');
  let manifest = null, trace = null, frameIdx = 0, playing = false, lastTs = 0;
  let viewMode = 'orbit', yaw = -0.65, pitch = 0.62, zoom = 1.0, panX = 0, panY = 0, drag = null;

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(320, Math.round(rect.width * dpr));
    canvas.height = Math.max(200, Math.round(rect.height * dpr));
    draw();
  }

  function project(x, y, z) {
    const w = canvas.width, h = canvas.height;
    const scale = Math.min(w / 18, h / 11) * zoom;
    if (viewMode === 'top') {
      return [w * 0.5 + (x + panX) * scale, h * 0.5 - (y + panY) * scale];
    }
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const rx = (x + panX) * cy - (y + panY) * sy;
    const ry = (x + panX) * sy + (y + panY) * cy;
    const sx = rx;
    const syScreen = ry * sp + z * cp;
    return [w * 0.5 + sx * scale, h * 0.58 - syScreen * scale];
  }

  function draw() {
    if (!ctx) return;
    const w = canvas.width, h = canvas.height;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, w, h);
    if (!trace || !trace.frames || !trace.frames.length) return;
    const frame = trace.frames[Math.min(frameIdx, trace.frames.length - 1)];
    const aiFrame = trace.aiFrames?.[Math.min(frameIdx, (trace.aiFrames?.length || 1) - 1)];

    // Field floor rectangle
    const corners = [[-8, -4, 0], [8, -4, 0], [8, 4, 0], [-8, 4, 0]].map(p => project(...p));
    ctx.fillStyle = '#1e293b';
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 2;
    ctx.beginPath();
    corners.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Center line
    const [m0, m1] = [project(0, -4, 0.01), project(0, 4, 0.01)];
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.beginPath();
    ctx.moveTo(...m0);
    ctx.lineTo(...m1);
    ctx.stroke();

    // Static meshes if present
    if (Array.isArray(trace.viewerMeshes)) {
      ctx.fillStyle = 'rgba(148,163,184,0.35)';
      for (const m of trace.viewerMeshes) {
        if (m.body !== 'world' || !m.pos || !m.size) continue;
        const [px, py] = project(m.pos[0], m.pos[1], m.pos[2]);
        ctx.fillRect(px - 4, py - 4, 8, 8);
      }
    }

    // AI planned paths
    if ($('toggle-ai')?.checked && aiFrame?.robots) {
      for (const [rid, info] of Object.entries(aiFrame.robots)) {
        if (!Array.isArray(info.pathXY) || info.pathXY.length < 2) continue;
        ctx.strokeStyle = rid.startsWith('R') ? 'rgba(248,113,113,0.75)' : 'rgba(96,165,250,0.75)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        info.pathXY.forEach(([x, y], i) => {
          const [sx, sy] = project(x, y, 0.05);
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.stroke();
      }
    }

    // Game pieces
    if (Array.isArray(frame.centersM)) {
      ctx.fillStyle = '#facc15';
      for (const pt of frame.centersM) {
        const [sx, sy] = project(pt[0], pt[1], pt[2] || 0.08);
        ctx.beginPath();
        ctx.arc(sx, sy, Math.max(3, 4.5 * zoom), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Robots
    for (const [rid, pose] of Object.entries(frame.robotPoses || {})) {
      const [sx, sy] = project(pose[0], pose[1], pose[2] || 0.15);
      const isRed = rid.toUpperCase().startsWith('R');
      ctx.fillStyle = isRed ? '#ef4444' : '#3b82f6';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      const r = Math.max(8, 13 * zoom);
      ctx.fillRect(sx - r, sy - r, r * 2, r * 2);
      ctx.strokeRect(sx - r, sy - r, r * 2, r * 2);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.fillText(rid, sx - r + 2, sy - r - 4);
    }
    updateHud(frame, aiFrame);
  }

  function updateHud(frame, aiFrame) {
    $('clock').textContent = `${Number(frame.t || 0).toFixed(3)} s`;
    $('timeline').value = String(frameIdx);
    const s = trace.summary || {};
    $('blue').textContent = String(s.blueMatchPoints ?? 0);
    $('red').textContent = String(s.redMatchPoints ?? 0);
    $('mode-summary').textContent = `${s.mode || 'kinematic'} (${s.elapsedSolverS ?? 0}s solver)`;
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
    const resp = await fetch(run.trace);
    trace = await resp.json();
    frameIdx = 0;
    playing = false;
    $('play').textContent = 'Play';
    $('scope').textContent = `${trace.title || run.title} · ${trace.scope || 'rehearsal'} · mode: ${trace.summary?.mode || run.mode}`;
    $('timeline').max = String(Math.max(0, (trace.frames?.length || 1) - 1));
    $('raw').href = run.trace;
    $('native').href = run.native;
    const botSel = $('inspect-bot');
    const rids = Object.keys(trace.frames?.[0]?.robotPoses || {});
    botSel.innerHTML = rids.map(id => `<option value="${id}">${id}</option>`).join('');
    const evEl = $('events');
    const shots = Object.entries(trace.summary?.shotCounts || {}).map(([k, v]) => `<li>${k}: ${v} scored releases</li>`);
    evEl.innerHTML = shots.length ? shots.join('') : '<li>No scored releases recorded.</li>';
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
      const resp = await fetch('manifest.json');
      manifest = await resp.json();
      if (manifest.seasonLabel) $('season-eyebrow').textContent = manifest.seasonLabel;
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
      $('orbit').addEventListener('click', () => { viewMode = 'orbit'; $('orbit').classList.add('active'); $('top').classList.remove('active'); draw(); });
      $('top').addEventListener('click', () => { viewMode = 'top'; $('top').classList.add('active'); $('orbit').classList.remove('active'); draw(); });
      $('reset-cam').addEventListener('click', () => { yaw = -0.65; pitch = 0.62; zoom = 1.0; panX = 0; panY = 0; draw(); });
      $('maximize').addEventListener('click', () => { document.querySelector('.arena').classList.toggle('maximized'); resize(); });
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
      el.hidden = false;
      el.textContent = `Could not load replay manifest: ${err.message}`;
    }
  }
  init();
})();
