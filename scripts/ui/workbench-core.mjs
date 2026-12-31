// Shared live workbench core (server security/IO helpers + browser client factory)
// for Agent FRC local workbenches (Concept, Preliminary, Detailed).
// Static builds (GitHub Pages, file://, --read-only) stay 100% inert and read-only.
import {randomBytes} from 'node:crypto';
import {existsSync, mkdirSync, realpathSync, renameSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {posix} from '../lib/io-utils.mjs';

export const MAX_JSON_BODY_BYTES = 262144;
export const PLACEHOLDER_WHO = /^(agent|ai|bot|llm|assistant|auto|placeholder|tbd|n\/a|none|unknown|agent-exploratory)$/i;

const WINDOWS_ABS_RE = /^[A-Za-z]:[\\/]/;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function normForCompare(absPath) {
  const resolved = path.resolve(absPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function isInsideDir(targetAbs, dirAbs) {
  const t = normForCompare(targetAbs);
  const d = normForCompare(dirAbs);
  return t === d || t.startsWith(d + path.sep);
}

export function realOrResolved(p) {
  const resolved = path.resolve(p);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function assertConfined(targetAbs, baseDir, label = 'path') {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetAbs);
  if (!isInsideDir(resolvedTarget, resolvedBase)) {
    throw new HttpError(403, `Forbidden ${label}: resolves outside allowed project directory.`);
  }
  if (existsSync(resolvedTarget) && existsSync(resolvedBase)) {
    const realBase = realOrResolved(resolvedBase);
    const realTarget = realOrResolved(resolvedTarget);
    if (!isInsideDir(realTarget, realBase)) {
      throw new HttpError(403, `Forbidden ${label}: symlink escapes allowed project directory.`);
    }
  }
  return resolvedTarget;
}

export function assertSafeId(rawId, label = 'id') {
  const id = String(rawId ?? '').trim();
  if (!id) throw new HttpError(400, `Missing required ${label}.`);
  if (id.includes('\0') || id.includes('..') || id.includes('/') || id.includes('\\') || WINDOWS_ABS_RE.test(id)) {
    throw new HttpError(403, `Forbidden ${label}: path traversal characters are not allowed.`);
  }
  return id;
}

export function resolveRefInside(baseDir, projectRoot, rawRef, label) {
  if (typeof rawRef !== 'string' || !rawRef.trim()) {
    throw new HttpError(400, `Missing required file reference for ${label}.`);
  }
  if (rawRef.includes('\0')) {
    throw new HttpError(403, `Forbidden ${label}: invalid null byte in path.`);
  }
  const abs = path.isAbsolute(rawRef) ? path.resolve(rawRef) : path.resolve(baseDir, rawRef);
  return assertConfined(abs, projectRoot, label);
}

export function toProjectRel(projectRoot, absPath) {
  if (!absPath) return null;
  const resolved = path.resolve(absPath);
  if (!isInsideDir(resolved, projectRoot)) {
    return path.basename(resolved);
  }
  return posix(path.relative(projectRoot, resolved)) || '.';
}

export function sanitizeMessage(message, projectRoot, phaseDirAbs = null) {
  let out = String(message ?? 'Request failed');
  for (const root of [phaseDirAbs, projectRoot]) {
    if (!root) continue;
    const forms = [root, posix(root)];
    for (const form of forms) {
      if (form && out.includes(form)) {
        const replacement = form === phaseDirAbs || form === posix(phaseDirAbs)
          ? (toProjectRel(projectRoot, phaseDirAbs) || path.basename(phaseDirAbs))
          : '.';
        out = out.split(form).join(replacement);
      }
    }
  }
  // Redact any residual absolute OS path or plugin directory path from error messages.
  out = out.replace(/[A-Za-z]:\\(?:[^\s"'`,;()]+\\)+([^\s"'`,;()\\]+)/g, '$1');
  out = out.replace(/(?:^|[\s"'`(])\/(?:Users|home|tmp|var|opt)\/(?:[^\s"'`,;()]+\/)+([^\s"'`,;()/]+)/g, m => {
    const lead = m[0] === '/' ? '' : m[0];
    const base = path.posix.basename(m.trim());
    return `${lead}${base}`;
  });
  return out;
}

export function checkSameOrigin(req) {
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let parsed;
    try {
      parsed = new URL(String(origin));
    } catch {
      throw new HttpError(403, 'Forbidden: invalid Origin header.');
    }
    const host = String(req.headers.host || '').trim().toLowerCase();
    if (!host || parsed.host.toLowerCase() !== host) {
      throw new HttpError(403, 'Forbidden: cross-origin POST rejected.');
    }
  }
  const secFetchSite = req.headers['sec-fetch-site'];
  if (secFetchSite !== undefined) {
    const val = String(secFetchSite).trim().toLowerCase();
    if (val !== 'same-origin' && val !== 'none') {
      throw new HttpError(403, `Forbidden: Sec-Fetch-Site "${val}" rejected.`);
    }
  }
}

export function readJsonBody(req, {maxBytes = MAX_JSON_BODY_BYTES} = {}) {
  const contentType = String(req.headers['content-type'] || '').trim().toLowerCase();
  if (!contentType.startsWith('application/json')) {
    throw new HttpError(415, 'Unsupported Media Type: Content-Type must start with application/json.');
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };
    req.on('data', chunk => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        req.pause();
        finish(reject, new HttpError(413, `Payload Too Large: body exceeds ${maxBytes} bytes.`));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        finish(reject, new HttpError(400, `Invalid JSON body: ${err.message}`));
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        finish(reject, new HttpError(400, 'Request body must be a JSON object.'));
        return;
      }
      finish(resolve, parsed);
    });
    req.on('error', err => finish(reject, new HttpError(400, err.message)));
  });
}

export function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

/**
 * Atomically write a JSON object with LF-only line endings and a trailing newline.
 */
export function writeJsonAtomicLf(filePath, obj) {
  const abs = path.resolve(filePath);
  const dir = path.dirname(abs);
  mkdirSync(dir, {recursive: true});
  const text = JSON.stringify(obj, null, 2).replace(/\r\n/g, '\n') + '\n';
  const tmpName = `.${path.basename(abs)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  writeFileSync(tmpPath, text, 'utf8');
  renameSync(tmpPath, abs);
  return {filePath: abs, bytes: Buffer.byteLength(text, 'utf8')};
}

/**
 * Replace content between startMarker and endMarker (keeping both markers intact).
 * Returns the original html unchanged if either marker is missing.
 */
export function replaceBetweenComments(html, startMarker, endMarker, replacement) {
  const src = String(html ?? '');
  const startIdx = src.indexOf(startMarker);
  if (startIdx < 0) return src;
  const endIdx = src.indexOf(endMarker, startIdx + startMarker.length);
  if (endIdx < 0) return src;
  return src.slice(0, startIdx + startMarker.length) + String(replacement ?? '') + src.slice(endIdx);
}

export const WORKBENCH_CORE_STYLE = `
.cp-wb-only[hidden]{display:none!important}
.cp-wb-bar{margin:0 0 1rem;background:var(--navy);color:#ffffff;border:1px solid #0d2147;border-left:5px solid var(--orange);border-radius:4px;overflow:hidden;box-shadow:0 6px 18px rgba(20,47,99,.12)}
.cp-wb-bar-main{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 16px;padding:10px 14px}
.cp-wb-bar-left{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px}
.cp-wb-badge{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:3px;background:rgba(255,178,130,.16);border:1px solid var(--orange);color:var(--orange);font:700 .72rem var(--mono);letter-spacing:.08em;text-transform:uppercase;white-space:nowrap}
.cp-wb-badge::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--orange);display:inline-block}
.cp-wb-actor{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:.86rem}
.cp-wb-actor label{display:inline-flex;align-items:center;gap:6px;color:#dbe7f4;font:600 .74rem var(--mono);text-transform:uppercase;letter-spacing:.04em}
.cp-wb-actor select,.cp-wb-actor input{padding:4px 8px;border-radius:3px;border:1px solid rgba(255,255,255,.32);background:#0f244c;color:#ffffff;font:500 .86rem var(--body);min-width:110px}
.cp-wb-actor input{min-width:170px}
.cp-wb-actor select:focus-visible,.cp-wb-actor input:focus-visible{outline:2px solid var(--orange);outline-offset:1px}
.cp-wb-toast{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:3px;font:600 .78rem var(--mono);background:rgba(255,255,255,.1);color:#e6eef7;border:1px solid rgba(255,255,255,.22);min-height:26px}
.cp-wb-toast[data-tone="ok"]{background:#d4efe3;color:#0f5132;border-color:#7cc1a1}
.cp-wb-toast[data-tone="error"]{background:#fbe1dc;color:#932917;border-color:#e08a7a}
.cp-wb-toast[data-tone="busy"]{background:#fff0e0;color:#8a4018;border-color:#e8a870}
.cp-wb-delta{border-top:1px solid rgba(255,255,255,.16);background:#fff5f4;color:var(--ink)}
.cp-wb-delta summary{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:9px 14px;cursor:pointer;list-style:none;font:700 .84rem var(--body);color:#7a1f12;background:#fbe1dc}
.cp-wb-delta summary::-webkit-details-marker{display:none}
.cp-wb-delta-summary-left{display:flex;flex-wrap:wrap;align-items:center;gap:7px}
.cp-wb-delta-body{padding:11px 14px 13px;border-top:1px solid #e6b8b0;display:grid;gap:8px;font-size:.88rem}
.cp-wb-delta-body p{margin:0;color:var(--ink)}
.cp-wb-delta-list{margin:0;padding-left:1.2rem;display:grid;gap:4px;font:500 .8rem var(--mono);color:#5c2017}
.cp-wb-delta-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:2px}
.cp-wb-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:6px 12px;border-radius:4px;font:700 .84rem var(--body);cursor:pointer;border:1px solid var(--navy);background:var(--navy);color:#ffffff;transition:background .12s ease,border-color .12s ease}
.cp-wb-btn:hover:not(:disabled){background:var(--blue);border-color:var(--blue)}
.cp-wb-btn:disabled{opacity:.55;cursor:not-allowed}
.cp-wb-btn:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.cp-wb-btn--primary{background:var(--orange);color:var(--ink);border-color:var(--ink)}
.cp-wb-btn--primary:hover:not(:disabled){background:#ffa166;color:var(--ink);border-color:var(--ink)}
.cp-wb-btn--secondary{background:var(--card);color:var(--navy);border-color:var(--line)}
.cp-wb-btn--secondary:hover:not(:disabled){background:#eef5fc;border-color:var(--blue);color:var(--blue)}
.cp-wb-btn--small{padding:3px 8px;font-size:.76rem;font-family:var(--mono)}
.cp-wb-panel{margin-top:12px;padding:12px 14px;background:#f3f7fa;border:1px solid #c6d7e0;border-left:4px solid var(--blue);border-radius:4px;display:grid;gap:9px}
.cp-wb-panel-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}
.cp-wb-field{display:grid;gap:4px}
.cp-wb-field label{font:700 .7rem var(--mono);text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
.cp-wb-input,.cp-wb-textarea,.cp-wb-select{width:100%;padding:6px 9px;border:1px solid var(--line);border-radius:3px;background:#ffffff;color:var(--ink);font:400 .88rem var(--body)}
.cp-wb-textarea{min-height:54px;resize:vertical;line-height:1.4}
.cp-wb-input--mono{font-family:var(--mono);font-size:.82rem}
.cp-wb-input:focus-visible,.cp-wb-textarea:focus-visible,.cp-wb-select:focus-visible{outline:2px solid var(--blue);outline-offset:1px;border-color:var(--blue)}
.cp-wb-inline-edit{margin-top:4px;padding-top:8px;border-top:1px dashed #cddbe3;display:grid;gap:7px}
.cp-wb-chips{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.cp-wb-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:3px;background:#eaf2fb;color:var(--blue);border:1px solid #9fc0e6;font:600 .72rem var(--mono)}
.cp-wb-chip button{border:0;background:transparent;color:var(--navy);cursor:pointer;font-weight:700;padding:0 2px;line-height:1}
.cp-wb-add-row{display:flex;gap:6px;align-items:center}
.cp-wb-add-row input{flex:1 1 auto;min-width:0}
.cp-wb-drawer{margin-top:4px;border:1px solid #c6d7e0;border-radius:4px;background:#f8fbfd}
.cp-wb-drawer>summary{padding:6px 10px;cursor:pointer;font:700 .78rem var(--mono);color:var(--blue);letter-spacing:.03em;list-style:none;display:flex;align-items:center;justify-content:space-between;gap:6px}
.cp-wb-drawer>summary::-webkit-details-marker{display:none}
.cp-wb-drawer>summary::after{content:"▸";color:var(--muted);font-size:.78rem}
.cp-wb-drawer[open]>summary::after{content:"▾"}
.cp-wb-drawer[open]>summary{border-bottom:1px solid #d5e2e7;background:#eef5fc}
.cp-wb-drawer-body{padding:10px;display:grid;gap:8px}
.cp-wb-kv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:7px}
.cp-wb-check{display:inline-flex;align-items:center;gap:7px;font-size:.84rem;font-weight:600;color:var(--navy);cursor:pointer}
.cp-wb-check input{accent-color:var(--blue);width:15px;height:15px}
.cp-wb-note{margin:0;font-size:.78rem;color:var(--muted)}
@media (prefers-reduced-motion:reduce){.cp-wb-btn{transition:none}}
`;

function workbenchCoreClientFactory(cfg) {
  if (typeof window === 'undefined' || window.location.protocol === 'file:') return null;

  var PLACEHOLDER = /^(agent|ai|bot|llm|assistant|auto|placeholder|tbd|n\/a|none|unknown|agent-exploratory)$/i;
  var barId = (cfg && cfg.barId) || 'cp-workbench-bar';
  var badgeLabel = (cfg && cfg.badgeLabel) || 'LIVE WORKBENCH';
  var actorPlaceholder = (cfg && cfg.actorPlaceholder) || 'e.g. Strategy Subteam';
  var stateUrl = (cfg && cfg.stateUrl) || './__kickoff/state';
  var actorDraft = {kind: 'students', who: ''};
  var toastState = {msg: (cfg && cfg.readyMessage) || 'Ready', tone: ''};

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === 'className') node.className = String(v);
        else if (k === 'textContent') node.textContent = String(v);
        else if (k === 'value') node.value = String(v);
        else if (k === 'checked') node.checked = Boolean(v);
        else if (k === 'disabled') node.disabled = Boolean(v);
        else if (k === 'open') node.open = Boolean(v);
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? '' : String(v));
      });
    }
    if (Array.isArray(children)) {
      children.forEach(function (c) {
        if (c == null || c === false) return;
        node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      });
    }
    return node;
  }

  function setToast(msg, tone) {
    toastState = {msg: String(msg || ''), tone: tone || ''};
    var node = document.getElementById('cp-wb-toast');
    if (!node) return;
    node.textContent = toastState.msg;
    if (toastState.tone) node.setAttribute('data-tone', toastState.tone);
    else node.removeAttribute('data-tone');
  }

  function setActorDraft(next) {
    if (!next || typeof next !== 'object') return;
    actorDraft = {
      kind: next.kind === 'mentor' ? 'mentor' : 'students',
      who: String(next.who || ''),
    };
  }

  function getActor() {
    var kindEl = document.getElementById('cp-wb-actor-kind');
    var whoEl = document.getElementById('cp-wb-actor-who');
    var kind = kindEl ? kindEl.value : actorDraft.kind;
    var who = (whoEl ? whoEl.value : actorDraft.who).trim();
    actorDraft = {kind: kind || 'students', who: who};
    return actorDraft;
  }

  function requireValidActor() {
    var actor = getActor();
    if (!actor.who || PLACEHOLDER.test(actor.who)) {
      setToast('Enter approving student or mentor name in "Approved by" first.', 'error');
      var whoEl = document.getElementById('cp-wb-actor-who');
      if (whoEl) whoEl.focus();
      return null;
    }
    return actor;
  }

  function renderActorBar(extraChildren) {
    var bar = document.getElementById(barId);
    if (!bar) return null;
    bar.removeAttribute('hidden');
    bar.className = 'cp-wb-bar cp-wb-only';
    bar.innerHTML = '';

    var kindSelect = el('select', {
      id: 'cp-wb-actor-kind',
      'aria-label': 'Reviewer role',
      onchange: function () { actorDraft.kind = kindSelect.value; },
    }, [
      el('option', {value: 'students', textContent: 'Students'}),
      el('option', {value: 'mentor', textContent: 'Mentor'}),
    ]);
    kindSelect.value = actorDraft.kind === 'mentor' ? 'mentor' : 'students';

    var whoInput = el('input', {
      id: 'cp-wb-actor-who',
      type: 'text',
      placeholder: actorPlaceholder,
      'aria-label': 'Approved by name',
      value: actorDraft.who,
      oninput: function () { actorDraft.who = whoInput.value; },
    });

    var toast = el('span', {
      id: 'cp-wb-toast',
      className: 'cp-wb-toast',
      role: 'status',
      'aria-live': 'polite',
      textContent: toastState.msg,
    });
    if (toastState.tone) toast.setAttribute('data-tone', toastState.tone);

    bar.appendChild(el('div', {className: 'cp-wb-bar-main'}, [
      el('div', {className: 'cp-wb-bar-left'}, [
        el('span', {className: 'cp-wb-badge', textContent: badgeLabel}),
        el('div', {className: 'cp-wb-actor'}, [
          el('label', {}, ['Role ', kindSelect]),
          el('label', {}, ['Approved by ', whoInput]),
        ]),
      ]),
      toast,
    ]));

    if (Array.isArray(extraChildren)) {
      extraChildren.forEach(function (child) {
        if (child) bar.appendChild(child);
      });
    }
    return bar;
  }

  function postJson(endpoint, payload, opts) {
    opts = opts || {};
    var savedY = window.scrollY;
    var btn = opts.btn || null;
    if (btn) btn.disabled = true;
    if (opts.busyLabel) setToast(opts.busyLabel, 'busy');
    return fetch(endpoint, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      cache: 'no-store',
      body: JSON.stringify(payload),
    })
      .then(function (res) {
        return res.json().catch(function () { return {ok: false, error: 'HTTP ' + res.status}; }).then(function (body) {
          if (!res.ok || !body || body.ok === false) {
            throw new Error((body && body.error) || ('Request failed (HTTP ' + res.status + ')'));
          }
          return body;
        });
      })
      .then(function (body) {
        if (typeof opts.onSuccess === 'function') opts.onSuccess(body);
        if (opts.preserveScroll !== false) window.scrollTo({top: savedY, behavior: 'instant'});
        return body;
      })
      .catch(function (err) {
        setToast(err && err.message ? err.message : 'Save failed', 'error');
        if (typeof opts.onError === 'function') opts.onError(err);
      })
      .finally(function () {
        if (btn && document.contains(btn)) btn.disabled = false;
      });
  }

  function probe(onEditable) {
    try {
      return fetch(stateUrl, {cache: 'no-store'})
        .then(function (res) {
          if (!res || !res.ok) return null;
          return res.json().catch(function () { return null; });
        })
        .then(function (data) {
          if (!data || data.editable !== true) return null;
          if (data.defaultActor) setActorDraft(data.defaultActor);
          if (typeof onEditable === 'function') onEditable(data);
          return data;
        })
        .catch(function () { return null; });
    } catch (_e) {
      return Promise.resolve(null);
    }
  }

  return {
    el: el,
    setToast: setToast,
    setActorDraft: setActorDraft,
    getActor: getActor,
    requireValidActor: requireValidActor,
    renderActorBar: renderActorBar,
    postJson: postJson,
    probe: probe,
  };
}

export function renderWorkbenchCoreClientScript(options = {}) {
  const globalName = String(options.globalName || '__agentFrcCreateWorkbenchCore');
  const fnSource = workbenchCoreClientFactory.toString().replace(/<\/script/gi, '<\\/script');
  return `<script>window[${JSON.stringify(globalName)}]=${fnSource};</script>`;
}
