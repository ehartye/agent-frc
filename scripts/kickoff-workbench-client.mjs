// Progressive-enhancement browser client for the Kickoff & Concept Workbench.
// Static builds (GitHub Pages, file://, --read-only) stay 100% inert and read-only.
// Only when GET ./__kickoff/state responds 200 with { editable: true } do live controls mount.

export const STEPPER_MARKER_START = '<!--agent-frc:cp-stepper-->';
export const STEPPER_MARKER_END = '<!--/agent-frc:cp-stepper-->';
export const SECTIONS_MARKER_START = '<!--agent-frc:cp-sections-->';
export const SECTIONS_MARKER_END = '<!--/agent-frc:cp-sections-->';

export const WORKBENCH_STYLE = `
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
.cp-wb-seg{display:inline-flex;border:1px solid var(--line);border-radius:4px;overflow:hidden;background:#f0f5f8;width:100%}
.cp-wb-seg button{flex:1 1 0;padding:5px 8px;border:0;border-right:1px solid var(--line);background:transparent;color:var(--muted);font:700 .74rem var(--mono);text-transform:uppercase;letter-spacing:.03em;cursor:pointer}
.cp-wb-seg button:last-child{border-right:0}
.cp-wb-seg button:focus-visible{outline:2px solid var(--blue);outline-offset:-2px;z-index:1}
.cp-wb-seg button[data-disp="analyze"][aria-pressed="true"]{background:var(--good);color:#ffffff}
.cp-wb-seg button[data-disp="defer"][aria-pressed="true"]{background:#c96d27;color:#ffffff}
.cp-wb-seg button[data-disp="exclude"][aria-pressed="true"]{background:#4a5a6a;color:#ffffff}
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
.cp-wb-snap-btn{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:3px;background:#fff0e0;color:#8a4018;border:1px solid #e8a870;font:700 .7rem var(--mono);cursor:pointer}
.cp-wb-snap-btn:hover{background:#ffe0c2}
.cp-wb-snap-btn:focus-visible{outline:2px solid var(--blue);outline-offset:1px}
.cp-wb-scrubber{margin-top:6px;padding:8px 10px;border-top:1px solid #e0e9ee;background:#f4f8fb;border-radius:0 0 3px 3px;display:grid;gap:6px}
.cp-wb-scrub-row{display:flex;align-items:center;gap:8px}
.cp-wb-scrub-row input[type="range"]{flex:1 1 auto;accent-color:var(--blue);cursor:pointer;min-width:100px}
.cp-wb-scrub-meta{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;font:600 .74rem var(--mono);font-variant-numeric:tabular-nums;color:var(--ink)}
.cp-wb-zone{display:inline-flex;align-items:center;padding:1px 6px;border-radius:3px;font:700 .68rem var(--mono);text-transform:uppercase;letter-spacing:.04em}
.cp-wb-zone--below{background:#eaf2fb;color:var(--blue);border:1px solid #9fc0e6}
.cp-wb-zone--knee{background:var(--good-bg);color:var(--good);border:1px solid #96ccb4}
.cp-wb-zone--past{background:#fae3ce;color:#8a4018;border:1px solid #d79b68}
.cp-wb-check{display:inline-flex;align-items:center;gap:7px;font-size:.84rem;font-weight:600;color:var(--navy);cursor:pointer}
.cp-wb-check input{accent-color:var(--blue);width:15px;height:15px}
.cp-wb-note{margin:0;font-size:.78rem;color:var(--muted)}
@media (prefers-reduced-motion:reduce){.cp-wb-btn{transition:none}}
`;

function kickoffWorkbenchClientMain() {
  if (typeof window === 'undefined' || window.location.protocol === 'file:') return;

  var PLACEHOLDER_WHO = /^(agent|ai|bot|llm|assistant|auto|placeholder|tbd|n\/a|none|unknown|agent-exploratory)$/i;
  var CONCEPT_FIELDS = [
    ['topSpeedMps', 'Top speed (m/s)', '0.1'],
    ['storageCapacity', 'Hopper cap (pcs)', '1'],
    ['intakeSecondsPerPiece', 'Intake (s/pc)', '0.05'],
    ['outputSecondsPerPiece', 'Output (s/pc)', '0.05'],
    ['stowedHeightM', 'Stowed height (m)', '0.02'],
    ['massMaxKg', 'Max mass (kg)', '0.5'],
  ];
  var DRIVER_TIERS = ['erratic', 'rookie', 'veteran', 'elite'];
  var live = null;
  var actorDraft = {kind: 'students', who: ''};
  var toastState = {msg: 'Ready — changes write directly to kickoff/*.json', tone: ''};
  var mounted = false;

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

  function svgEl(tag, attrs) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (attrs[k] != null) node.setAttribute(k, String(attrs[k]));
      });
    }
    return node;
  }

  function fmt(n, d) {
    var v = Number(n);
    if (!Number.isFinite(v)) return '—';
    return String(Number(v.toFixed(d == null ? 2 : d)));
  }

  function setToast(msg, tone) {
    toastState = {msg: String(msg || ''), tone: tone || ''};
    var node = document.getElementById('cp-wb-toast');
    if (!node) return;
    node.textContent = toastState.msg;
    if (toastState.tone) node.setAttribute('data-tone', toastState.tone);
    else node.removeAttribute('data-tone');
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
    if (!actor.who || PLACEHOLDER_WHO.test(actor.who)) {
      setToast('Enter approving student or mentor name in "Approved by" first.', 'error');
      var whoEl = document.getElementById('cp-wb-actor-who');
      if (whoEl) whoEl.focus();
      return null;
    }
    return actor;
  }

  function buildRerunPrompt(delta) {
    var stale = Array.isArray(delta && delta.staleCheckpoints) ? delta.staleCheckpoints : [];
    var actions = Array.isArray(delta && delta.deltaActions) ? delta.deltaActions : [];
    var lines = [
      'Kickoff checkpoint state has upstream changes needing surgical re-sync.',
      stale.length ? ('Stale checkpoints: ' + stale.join(' -> ')) : '',
      delta && delta.diffNarrative ? ('Summary: ' + delta.diffNarrative) : '',
      actions.length ? 'Please run only these minimal delta steps:' : '',
    ].filter(Boolean);
    actions.forEach(function (a, i) { lines.push((i + 1) + '. ' + a); });
    lines.push('Then rebuild docs/concept/index.html without re-running unaffected studies.');
    return lines.join('\n');
  }

  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).catch(function () { return fallbackCopy(text); });
    }
    return fallbackCopy(text);
  }

  function fallbackCopy(text) {
    return new Promise(function (resolve) {
      var ta = el('textarea', {value: text});
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (_e) { /* ignore */ }
      ta.remove();
      resolve();
    });
  }

  function findCommentPair(startText, endText) {
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_COMMENT, null);
    var startNode = null;
    var endNode = null;
    var cur;
    while ((cur = walker.nextNode())) {
      var val = (cur.nodeValue || '').trim();
      if (!startNode && val === startText) startNode = cur;
      else if (startNode && val === endText) { endNode = cur; break; }
    }
    return startNode && endNode ? {startNode: startNode, endNode: endNode} : null;
  }

  function replaceBetweenComments(startText, endText, html) {
    var pair = findCommentPair(startText, endText);
    if (!pair) return false;
    var range = document.createRange();
    range.setStartAfter(pair.startNode);
    range.setEndBefore(pair.endNode);
    range.deleteContents();
    var frag = range.createContextualFragment(html || '');
    pair.startNode.parentNode.insertBefore(frag, pair.endNode);
    return true;
  }

  function postCheckpoint(endpoint, payload, btn) {
    var savedY = window.scrollY;
    if (btn) btn.disabled = true;
    setToast('Saving ' + endpoint.replace('./__kickoff/', '').toUpperCase() + '…', 'busy');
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
        live = body;
        var prevActiveCp = typeof window.__agentFrcGetActiveCheckpoint === 'function' ? window.__agentFrcGetActiveCheckpoint() : null;
        if (typeof body.stepperHtml === 'string') {
          if (!replaceBetweenComments('agent-frc:cp-stepper', '/agent-frc:cp-stepper', body.stepperHtml)) {
            var oldStepper = document.querySelector('[data-checkpoint-stepper="true"]');
            if (oldStepper) {
              var tmp = el('div');
              tmp.innerHTML = body.stepperHtml;
              if (tmp.firstElementChild) oldStepper.replaceWith(tmp.firstElementChild);
            }
          }
        }
        if (typeof body.sectionsHtml === 'string') {
          replaceBetweenComments('agent-frc:cp-sections', '/agent-frc:cp-sections', body.sectionsHtml);
        }
        if (typeof window.__agentFrcBindModals === 'function') window.__agentFrcBindModals();
        var savedLabel = body.saved ? ('Saved ' + body.saved) : 'Saved';
        var staleCount = body.delta && Array.isArray(body.delta.staleCheckpoints) ? body.delta.staleCheckpoints.length : 0;
        setToast(staleCount > 0 ? (savedLabel + ' · ' + staleCount + ' downstream stale') : savedLabel, 'ok');
        mountAll();
        if (typeof window.__agentFrcSyncCheckpointNav === 'function') window.__agentFrcSyncCheckpointNav(prevActiveCp);
        window.scrollTo({top: savedY, behavior: 'instant'});
      })
      .catch(function (err) {
        setToast(err && err.message ? err.message : 'Save failed', 'error');
      })
      .finally(function () {
        if (btn && document.contains(btn)) btn.disabled = false;
      });
  }

  function renderWorkbenchBar() {
    var bar = document.getElementById('cp-workbench-bar');
    if (!bar) return;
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
      placeholder: 'e.g. Strategy Subteam',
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
        el('span', {className: 'cp-wb-badge', textContent: 'LIVE WORKBENCH'}),
        el('div', {className: 'cp-wb-actor'}, [
          el('label', {}, ['Role ', kindSelect]),
          el('label', {}, ['Approved by ', whoInput]),
        ]),
      ]),
      toast,
    ]));

    var delta = live && live.delta;
    var stale = delta && Array.isArray(delta.staleCheckpoints) ? delta.staleCheckpoints : [];
    if (stale.length > 0) {
      var copyBtn = el('button', {
        type: 'button',
        className: 'cp-wb-btn cp-wb-btn--primary cp-wb-btn--small',
        textContent: 'Copy Rerun Prompt for Agent',
        onclick: function () {
          var prompt = buildRerunPrompt(delta);
          copyText(prompt).then(function () {
            copyBtn.textContent = 'Copied Rerun Prompt';
            setToast('Copied surgical rerun prompt to clipboard', 'ok');
            setTimeout(function () {
              if (document.contains(copyBtn)) copyBtn.textContent = 'Copy Rerun Prompt for Agent';
            }, 2400);
          });
        },
      });
      var actions = Array.isArray(delta.deltaActions) ? delta.deltaActions : [];
      var details = el('details', {className: 'cp-wb-delta', open: true}, [
        el('summary', {}, [
          el('span', {className: 'cp-wb-delta-summary-left'}, [
            el('strong', {textContent: 'Surgical Delta Required:'}),
            el('span', {style: 'display:inline-flex;flex-wrap:wrap;gap:5px'}, stale.map(function (id) {
              return el('span', {className: 'cp-pill cp-pill--stale', textContent: id});
            })),
          ]),
          el('span', {style: 'font:600 .72rem var(--mono)', textContent: 'Toggle details'}),
        ]),
        el('div', {className: 'cp-wb-delta-body'}, [
          delta.diffNarrative ? el('p', {textContent: delta.diffNarrative}) : null,
          actions.length ? el('ol', {className: 'cp-wb-delta-list'}, actions.map(function (a) {
            return el('li', {textContent: a});
          })) : null,
          el('div', {className: 'cp-wb-delta-actions'}, [copyBtn]),
        ]),
      ]);
      bar.appendChild(details);
    }
  }

  function parseScalar(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    var n = Number(s);
    return Number.isFinite(n) && s !== '' ? n : s;
  }

  function cpNeedsApproval(key) {
    var st = (live && live.state) || {};
    var cp = st.checkpoints && st.checkpoints[key];
    if (!cp) return true;
    return Boolean(cp.stale || !cp.present || cp.status !== 'approved');
  }

  function mountCp1() {
    var section = document.getElementById('cp1-motions');
    if (!section) return;
    var scope = (live && live.state && live.state.motionScope) || {};
    var existingById = {};
    (scope.decisions || []).forEach(function (d) {
      if (d && d.motionId) existingById[d.motionId] = d;
    });

    var cardState = {};
    var cards = section.querySelectorAll('article.cp-motion-card[data-param]');
    cards.forEach(function (card) {
      var motionId = card.getAttribute('data-param');
      if (!motionId) return;
      var prev = existingById[motionId] || {};
      var disp = prev.disposition || card.getAttribute('data-disposition') || '';
      if (disp === 'unscoped') disp = '';
      var tweaksObj = prev.tweaks && typeof prev.tweaks === 'object' ? Object.assign({}, prev.tweaks) : {};
      cardState[motionId] = {disposition: disp, reason: prev.reason || '', tweaks: tweaksObj};

      var segBtns = [];
      function syncSeg() {
        var cur = cardState[motionId].disposition;
        if (cur) card.setAttribute('data-disposition', cur);
        segBtns.forEach(function (b) {
          b.setAttribute('aria-pressed', b.getAttribute('data-disp') === cur ? 'true' : 'false');
        });
      }
      var seg = el('div', {className: 'cp-wb-seg', role: 'group', 'aria-label': 'Disposition for ' + motionId});
      [['analyze', 'Analyze'], ['defer', 'Defer'], ['exclude', 'Exclude']].forEach(function (pair) {
        var b = el('button', {
          type: 'button',
          'data-disp': pair[0],
          'aria-pressed': cardState[motionId].disposition === pair[0] ? 'true' : 'false',
          textContent: pair[1],
          onclick: function () {
            cardState[motionId].disposition = pair[0];
            syncSeg();
          },
        });
        segBtns.push(b);
        seg.appendChild(b);
      });

      var reasonInput = el('input', {
        type: 'text',
        className: 'cp-wb-input',
        placeholder: 'Why analyze, defer, or exclude?',
        'aria-label': 'Reason for ' + motionId,
        value: cardState[motionId].reason,
        oninput: function () { cardState[motionId].reason = reasonInput.value; },
      });

      var chipsWrap = el('div', {className: 'cp-wb-chips'});
      function renderChips() {
        chipsWrap.innerHTML = '';
        Object.keys(cardState[motionId].tweaks).forEach(function (k) {
          var v = cardState[motionId].tweaks[k];
          chipsWrap.appendChild(el('span', {className: 'cp-wb-chip'}, [
            k + '=' + v,
            el('button', {
              type: 'button',
              'aria-label': 'Remove tweak ' + k,
              textContent: '×',
              onclick: function () {
                delete cardState[motionId].tweaks[k];
                renderChips();
              },
            }),
          ]));
        });
      }
      renderChips();

      var tweakInput = el('input', {
        type: 'text',
        className: 'cp-wb-input cp-wb-input--mono',
        placeholder: 'param=val (e.g. maxRangeM=4.5)',
        'aria-label': 'Add tweak for ' + motionId,
      });
      function addTweak() {
        var raw = tweakInput.value.trim();
        var eq = raw.indexOf('=');
        if (eq <= 0 || eq === raw.length - 1) {
          setToast('Use param=val format (for example: maxRangeM=4.5).', 'error');
          return;
        }
        var k = raw.slice(0, eq).trim();
        var v = parseScalar(raw.slice(eq + 1));
        if (!k) return;
        cardState[motionId].tweaks[k] = v;
        tweakInput.value = '';
        renderChips();
      }
      tweakInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); addTweak(); }
      });

      card.appendChild(el('div', {className: 'cp-wb-inline-edit', 'data-wb-only': 'true'}, [
        seg,
        el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'Decision reason'}), reasonInput]),
        el('div', {className: 'cp-wb-field'}, [
          el('label', {textContent: 'Parameter tweaks'}),
          chipsWrap,
          el('div', {className: 'cp-wb-add-row'}, [
            tweakInput,
            el('button', {type: 'button', className: 'cp-wb-btn cp-wb-btn--secondary cp-wb-btn--small', textContent: '+ Add', onclick: addTweak}),
          ]),
        ]),
      ]));
      syncSeg();
    });

    if (!cards.length) return;
    var rationaleEl = el('textarea', {
      className: 'cp-wb-textarea',
      placeholder: 'Summarize the team scope rationale for CP1...',
      'aria-label': 'CP1 rationale',
      value: scope.rationale || '',
    });
    var saveBtn = el('button', {
      type: 'button',
      className: 'cp-wb-btn cp-wb-btn--primary',
      textContent: 'Save & Approve CP1',
      onclick: function () {
        var actor = requireValidActor();
        if (!actor) return;
        var rationale = rationaleEl.value.trim();
        if (!rationale) {
          setToast('Enter a CP1 rationale before saving.', 'error');
          rationaleEl.focus();
          return;
        }
        var decisions = [];
        var ids = Object.keys(cardState);
        for (var i = 0; i < ids.length; i++) {
          var id = ids[i];
          var st = cardState[id];
          if (!st.disposition) {
            setToast('Select Analyze, Defer, or Exclude for ' + id + '.', 'error');
            return;
          }
          if (!st.reason.trim()) {
            setToast('Enter a decision reason for ' + id + '.', 'error');
            return;
          }
          var entry = {motionId: id, disposition: st.disposition, reason: st.reason.trim()};
          if (Object.keys(st.tweaks).length > 0) entry.tweaks = st.tweaks;
          decisions.push(entry);
        }
        postCheckpoint('./__kickoff/cp1', {
          actorKind: actor.kind,
          who: actor.who,
          rationale: rationale,
          decisions: decisions,
        }, saveBtn);
      },
    });
    var cp1Open = cpNeedsApproval('cp1');
    section.appendChild(el('details', {className: 'cp-wb-drawer', 'data-wb-only': 'true', open: cp1Open}, [
      el('summary', {textContent: cp1Open ? 'Approve Scope (CP1)' : 'Edit / Re-Confirm Scope (CP1)'}),
      el('div', {className: 'cp-wb-drawer-body'}, [
        el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'CP1 scope rationale'}), rationaleEl]),
        el('div', {className: 'cp-wb-panel-row'}, [
          el('span', {className: 'cp-wb-note', textContent: 'Writes kickoff/motion-scope.json and flags downstream checkpoints stale if changed.'}),
          saveBtn,
        ]),
      ]),
    ]));
  }

  function interpolateCurve(points, xVal) {
    if (!points.length) return {value: xVal, meanPts: 0, sePts: 0};
    if (xVal <= points[0].value) return points[0];
    if (xVal >= points[points.length - 1].value) return points[points.length - 1];
    for (var i = 0; i < points.length - 1; i++) {
      var a = points[i];
      var b = points[i + 1];
      if (xVal >= a.value && xVal <= b.value) {
        var span = b.value - a.value;
        var t = span > 0 ? (xVal - a.value) / span : 0;
        return {
          value: xVal,
          meanPts: a.meanPts + (b.meanPts - a.meanPts) * t,
          sePts: a.sePts + (b.sePts - a.sePts) * t,
        };
      }
    }
    return points[points.length - 1];
  }

  function mountCurveScrubbers(section) {
    var figs = section.querySelectorAll('figure.cp-curve-card[data-curve-points]');
    figs.forEach(function (fig) {
      var raw = fig.getAttribute('data-curve-points');
      var svg = fig.querySelector('svg.cp-curve-svg');
      if (!raw || !svg) return;
      var data;
      try { data = JSON.parse(raw); } catch (_e) { return; }
      var pts = Array.isArray(data.points) ? data.points.slice().sort(function (a, b) { return a.value - b.value; }) : [];
      if (pts.length < 2) return;

      var plot = data.plot || {};
      var W = plot.W || 440, H = plot.H || 205;
      var padL = plot.padL || 48, padR = plot.padR || 20, padT = plot.padT || 30, padB = plot.padB || 34;
      var plotW = W - padL - padR, plotH = H - padT - padB;
      var xMin = pts[0].value, xMax = pts[pts.length - 1].value;
      var xSpan = xMax > xMin ? xMax - xMin : 1;
      var yMin = Number.isFinite(plot.yMin) ? plot.yMin : Math.min.apply(null, pts.map(function (p) { return p.meanPts - p.sePts; }));
      var yMax = Number.isFinite(plot.yMax) ? plot.yMax : Math.max.apply(null, pts.map(function (p) { return p.meanPts + p.sePts; }));
      var ySpan = yMax > yMin ? yMax - yMin : 1;
      var sx = function (v) { return padL + ((v - xMin) / xSpan) * plotW; };
      var sy = function (v) { return padT + plotH - ((v - yMin) / ySpan) * plotH; };
      var kneeVal = Number.isFinite(Number(data.kneeValue)) ? Number(data.kneeValue) : null;
      var kneeTol = Math.max(xSpan * 0.055, 1e-6);
      var unitSuffix = data.unit ? (' ' + data.unit) : '';

      var overlay = svgEl('g', {class: 'cp-scrub-overlay', 'pointer-events': 'none'});
      var guideLine = svgEl('line', {y1: padT, y2: padT + plotH, stroke: '#194fb0', 'stroke-width': 1.5, 'stroke-dasharray': '3 3', opacity: '0.85'});
      var halo = svgEl('circle', {r: 9, fill: '#194fb0', 'fill-opacity': '0.18'});
      var dot = svgEl('circle', {r: 5, fill: '#194fb0', stroke: '#ffffff', 'stroke-width': 2});
      overlay.appendChild(guideLine);
      overlay.appendChild(halo);
      overlay.appendChild(dot);
      svg.appendChild(overlay);

      var step = xSpan / 100;
      var startVal = kneeVal != null ? Math.max(xMin, Math.min(xMax, kneeVal)) : (xMin + xSpan / 2);
      var range = el('input', {
        type: 'range',
        min: String(xMin),
        max: String(xMax),
        step: String(step),
        value: String(startVal),
        'aria-label': 'Scrub ' + (data.label || data.pointer || 'curve'),
      });
      var readout = el('span', {className: 'cp-wb-scrub-val'});
      var zoneBadge = el('span', {className: 'cp-wb-zone'});

      function update(rawV) {
        var v = Math.max(xMin, Math.min(xMax, Number(rawV)));
        var pt = interpolateCurve(pts, v);
        var cx = sx(v);
        var cy = sy(pt.meanPts);
        guideLine.setAttribute('x1', cx.toFixed(1));
        guideLine.setAttribute('x2', cx.toFixed(1));
        halo.setAttribute('cx', cx.toFixed(1));
        halo.setAttribute('cy', cy.toFixed(1));
        dot.setAttribute('cx', cx.toFixed(1));
        dot.setAttribute('cy', cy.toFixed(1));

        var col = '#194fb0';
        var zClass = 'cp-wb-zone cp-wb-zone--below';
        var zText = 'Explore';
        if (kneeVal != null) {
          var diff = v - kneeVal;
          if (Math.abs(diff) <= kneeTol) {
            col = '#0f5132';
            zClass = 'cp-wb-zone cp-wb-zone--knee';
            zText = 'At knee sweet spot';
          } else if (diff < 0) {
            col = '#194fb0';
            zClass = 'cp-wb-zone cp-wb-zone--below';
            zText = 'Below knee';
          } else {
            col = '#c96d27';
            zClass = 'cp-wb-zone cp-wb-zone--past';
            zText = 'Past knee (diminishing returns)';
          }
        }
        dot.setAttribute('fill', col);
        halo.setAttribute('fill', col);
        guideLine.setAttribute('stroke', col);
        zoneBadge.className = zClass;
        zoneBadge.textContent = zText;
        readout.textContent = fmt(v, 2) + unitSuffix + ' → ' + fmt(pt.meanPts, 1) + ' pts' + (pt.sePts > 0 ? (' ± ' + fmt(pt.sePts, 1)) : '');
      }

      range.addEventListener('input', function () { update(range.value); });
      var snapBtn = kneeVal != null
        ? el('button', {
            type: 'button',
            className: 'cp-wb-snap-btn',
            textContent: 'Knee',
            onclick: function () { range.value = String(kneeVal); update(kneeVal); },
          })
        : null;

      fig.appendChild(el('div', {className: 'cp-wb-scrubber', 'data-wb-only': 'true'}, [
        el('div', {className: 'cp-wb-scrub-row'}, [range, snapBtn]),
        el('div', {className: 'cp-wb-scrub-meta'}, [readout, zoneBadge]),
      ]));
      update(startVal);
    });
  }

  function leafParamKey(pointer) {
    var parts = String(pointer || '').split(/[./]/).filter(Boolean);
    while (parts.length > 1 && (parts[parts.length - 1] === 'value' || parts[parts.length - 1] === 'min' || parts[parts.length - 1] === 'max')) {
      parts.pop();
    }
    return parts.length ? parts[parts.length - 1] : String(pointer || '');
  }

  function mountCp2() {
    var section = document.getElementById('cp2-archetypes');
    if (!section) return;
    mountCurveScrubbers(section);

    var approval = (live && live.state && live.state.archetypes) || {};
    var baseList = Array.isArray(approval.archetypes) ? approval.archetypes : [];
    if (!baseList.length) return;

    var drafts = {};
    baseList.forEach(function (a) {
      drafts[a.id] = {
        id: a.id,
        name: a.name || a.id,
        roleSummary: a.roleSummary || '',
        driverTier: a.driverTier || 'veteran',
        headline: Object.assign({}, a.headline || {}),
        origHeadline: Object.assign({}, a.headline || {}),
        studentTweaks: Array.isArray(a.studentTweaks) ? a.studentTweaks.slice() : [],
      };
    });

    section.querySelectorAll('article.cp-archetype-card[data-param]').forEach(function (card) {
      var id = card.getAttribute('data-param');
      var draft = drafts[id];
      var base = baseList.find(function (a) { return a.id === id; });
      if (!draft || !base) return;

      var tierOptions = DRIVER_TIERS.slice();
      if (draft.driverTier && tierOptions.indexOf(draft.driverTier) === -1) tierOptions.push(draft.driverTier);
      var tierSel = el('select', {
        className: 'cp-wb-select',
        'aria-label': 'Driver tier for ' + id,
        onchange: function () { draft.driverTier = tierSel.value; },
      }, tierOptions.map(function (t) { return el('option', {value: t, textContent: t}); }));
      tierSel.value = draft.driverTier;

      var summaryTa = el('textarea', {
        className: 'cp-wb-textarea',
        'aria-label': 'Role summary for ' + id,
        value: draft.roleSummary,
        oninput: function () { draft.roleSummary = summaryTa.value; },
      });

      var headlineWrap = el('div', {className: 'cp-wb-kv-grid'});
      function renderHeadlineInputs() {
        headlineWrap.innerHTML = '';
        Object.keys(draft.headline).forEach(function (k) {
          var inp = el('input', {
            type: 'text',
            className: 'cp-wb-input cp-wb-input--mono',
            'aria-label': id + ' ' + k,
            value: String(draft.headline[k]),
            oninput: function () { draft.headline[k] = parseScalar(inp.value); },
          });
          headlineWrap.appendChild(el('div', {className: 'cp-wb-field'}, [el('label', {textContent: k}), inp]));
        });
      }
      renderHeadlineInputs();

      var kneeCitations = Array.isArray(base.kneeCitations) ? base.kneeCitations : [];
      var snapChips = kneeCitations.filter(function (kc) {
        if (!kc || typeof kc !== 'object') return false;
        var rawKv = kc.value != null ? kc.value : kc.thresholdValue;
        return rawKv != null && rawKv !== '' && Number.isFinite(Number(rawKv));
      }).map(function (kc) {
        var rawKv = kc.value != null ? kc.value : kc.thresholdValue;
        var snapVal = Number(rawKv);
        var leaf = leafParamKey(kc.pointer || kc.curveId);
        var leafLow = leaf.toLowerCase();
        var matchKey = Object.keys(draft.headline).find(function (hk) {
          var hkLow = hk.toLowerCase();
          return hkLow === leafLow
            || (leafLow.length >= 4 && hkLow.indexOf(leafLow) >= 0)
            || (kc.pointer && kc.pointer.toLowerCase().indexOf(hkLow) >= 0);
        }) || leaf;
        return el('button', {
          type: 'button',
          className: 'cp-wb-snap-btn',
          textContent: 'Snap to Knee: ' + matchKey + '=' + fmt(snapVal, 2),
          onclick: function () {
            draft.headline[matchKey] = snapVal;
            renderHeadlineInputs();
            setToast('Snapped ' + id + '.' + matchKey + ' to ' + fmt(snapVal, 2) + ' (save CP2 to commit)', '');
          },
        });
      });

      var addKey = el('input', {type: 'text', className: 'cp-wb-input cp-wb-input--mono', placeholder: 'param key', 'aria-label': 'New headline key'});
      var addVal = el('input', {type: 'text', className: 'cp-wb-input cp-wb-input--mono', placeholder: 'value', 'aria-label': 'New headline value'});
      var addBtn = el('button', {
        type: 'button',
        className: 'cp-wb-btn cp-wb-btn--secondary cp-wb-btn--small',
        textContent: '+ Add',
        onclick: function () {
          var k = addKey.value.trim();
          var v = addVal.value.trim();
          if (!k || !v) return;
          draft.headline[k] = parseScalar(v);
          addKey.value = '';
          addVal.value = '';
          renderHeadlineInputs();
        },
      });

      var drawer = el('details', {className: 'cp-wb-drawer', 'data-wb-only': 'true'}, [
        el('summary', {textContent: 'Tweak Parameters'}),
        el('div', {className: 'cp-wb-drawer-body'}, [
          el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'Driver tier'}), tierSel]),
          el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'Role summary'}), summaryTa]),
          snapChips.length ? el('div', {className: 'cp-wb-chips'}, snapChips) : null,
          el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'Headline parameters'}), headlineWrap]),
          el('div', {className: 'cp-wb-add-row'}, [addKey, addVal, addBtn]),
        ]),
      ]);
      card.appendChild(drawer);
    });

    var rationaleEl = el('textarea', {
      className: 'cp-wb-textarea',
      placeholder: 'Summarize the approved archetype roster rationale...',
      'aria-label': 'CP2 rationale',
      value: approval.rationale || '',
    });
    var saveBtn = el('button', {
      type: 'button',
      className: 'cp-wb-btn cp-wb-btn--primary',
      textContent: 'Save & Approve CP2',
      onclick: function () {
        var actor = requireValidActor();
        if (!actor) return;
        var rationale = rationaleEl.value.trim();
        if (!rationale) {
          setToast('Enter a CP2 rationale before saving.', 'error');
          rationaleEl.focus();
          return;
        }
        var cp2Tweaks = [];
        var payloadArchs = baseList.map(function (a) {
          var d = drafts[a.id];
          var tweaks = d.studentTweaks.slice();
          Object.keys(d.headline).forEach(function (k) {
            if (String(d.headline[k]) !== String(d.origHeadline[k])) {
              var stamp = k + '=' + d.headline[k];
              if (tweaks.indexOf(stamp) === -1) tweaks.push(stamp);
              cp2Tweaks.push(d.id + ':' + stamp);
            }
          });
          if (d.driverTier !== (a.driverTier || 'veteran')) {
            cp2Tweaks.push(d.id + ':driverTier=' + d.driverTier);
          }
          return {
            id: d.id,
            name: d.name,
            roleSummary: d.roleSummary.trim(),
            driverTier: d.driverTier,
            headline: d.headline,
            studentTweaks: tweaks,
          };
        });
        postCheckpoint('./__kickoff/cp2', {
          actorKind: actor.kind,
          who: actor.who,
          rationale: rationale,
          archetypes: payloadArchs,
          tweaks: cp2Tweaks,
        }, saveBtn);
      },
    });
    var cp2Open = cpNeedsApproval('cp2');
    section.appendChild(el('details', {className: 'cp-wb-drawer', 'data-wb-only': 'true', open: cp2Open}, [
      el('summary', {textContent: cp2Open ? 'Approve Archetypes (CP2)' : 'Edit / Re-Confirm Archetypes (CP2)'}),
      el('div', {className: 'cp-wb-drawer-body'}, [
        el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'CP2 archetype rationale'}), rationaleEl]),
        el('div', {className: 'cp-wb-panel-row'}, [
          el('span', {className: 'cp-wb-note', textContent: 'Writes kickoff/archetype-approval.json with tweak provenance and checks downstream staleness.'}),
          saveBtn,
        ]),
      ]),
    ]));
  }

  function mountCp3a(section) {
    var st = (live && live.state) || {};
    var roleSel = st.roleSelection || {};
    var meta = st.metaReport || {};
    var archs = (st.archetypes && Array.isArray(st.archetypes.archetypes)) ? st.archetypes.archetypes : [];
    var cp3aStale = Boolean(st.checkpoints && st.checkpoints.cp3a && st.checkpoints.cp3a.stale);

    var suggestions = {};
    function addSug(val) {
      var s = String(val || '').trim();
      if (s) suggestions[s] = true;
    }
    addSug(roleSel.role);
    addSug(roleSel.fallbackRole);
    (meta.pressures || []).forEach(function (pr) {
      (pr.leaderboard || []).forEach(function (row) {
        addSug(row.id);
        addSug(row.roleClass);
      });
    });
    archs.forEach(function (a) { addSug(a.id); });

    var dlId = 'cp-wb-role-suggestions';
    var datalist = el('datalist', {id: dlId}, Object.keys(suggestions).map(function (s) {
      return el('option', {value: s});
    }));

    var roleInput = el('input', {type: 'text', className: 'cp-wb-input cp-wb-input--mono', list: dlId, value: roleSel.role || '', placeholder: 'e.g. primary-orb-cycler', 'aria-label': 'Match role ID'});
    var titleInput = el('input', {type: 'text', className: 'cp-wb-input', value: roleSel.title || '', placeholder: 'e.g. Primary High-Goal Cycler', 'aria-label': 'Role title'});
    var fallbackInput = el('input', {type: 'text', className: 'cp-wb-input cp-wb-input--mono', list: dlId, value: roleSel.fallbackRole || '', placeholder: 'e.g. under-arch-support', 'aria-label': 'Fallback role'});
    var patternTa = el('textarea', {className: 'cp-wb-textarea', value: roleSel.patternNarrative || '', placeholder: 'What meta pattern held across pressures?', 'aria-label': 'Meta pattern narrative'});
    var rationaleTa = el('textarea', {className: 'cp-wb-textarea', value: roleSel.rationale || '', placeholder: 'Why commit to this match role?', 'aria-label': 'CP3a rationale'});

    var saveBtn = el('button', {
      type: 'button',
      className: 'cp-wb-btn cp-wb-btn--primary',
      textContent: 'Save & Approve CP3a',
      onclick: function () {
        var actor = requireValidActor();
        if (!actor) return;
        if (!roleInput.value.trim()) {
          setToast('Enter a role ID before saving CP3a.', 'error');
          roleInput.focus();
          return;
        }
        if (!rationaleTa.value.trim()) {
          setToast('Enter a rationale before saving CP3a.', 'error');
          rationaleTa.focus();
          return;
        }
        postCheckpoint('./__kickoff/cp3a', {
          actorKind: actor.kind,
          who: actor.who,
          role: roleInput.value.trim(),
          title: titleInput.value.trim(),
          fallbackRole: fallbackInput.value.trim(),
          patternNarrative: patternTa.value.trim(),
          rationale: rationaleTa.value.trim(),
        }, saveBtn);
      },
    });

    var drawer = el('details', {className: 'cp-wb-drawer', 'data-wb-only': 'true', open: cp3aStale || !st.roleSelection}, [
      el('summary', {textContent: 'Edit / Re-Confirm Match Role'}),
      el('div', {className: 'cp-wb-drawer-body'}, [
        datalist,
        el('div', {className: 'cp-wb-kv-grid'}, [
          el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'Role ID'}), roleInput]),
          el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'Display title'}), titleInput]),
          el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'Fallback role'}), fallbackInput]),
        ]),
        el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'Meta pattern narrative'}), patternTa]),
        el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'Role selection rationale'}), rationaleTa]),
        el('div', {className: 'cp-wb-panel-row'}, [
          el('span', {className: 'cp-wb-note', textContent: 'Writes kickoff/role-selection.json pinned to current CP2 approval.'}),
          saveBtn,
        ]),
      ]),
    ]);

    var roleCard = section.querySelector('.cp-role-card');
    var metaGrid = section.querySelector('.cp-meta-grid');
    if (roleCard && roleCard.nextSibling) roleCard.parentNode.insertBefore(drawer, roleCard.nextSibling);
    else if (roleCard) roleCard.parentNode.appendChild(drawer);
    else if (metaGrid && metaGrid.nextSibling) metaGrid.parentNode.insertBefore(drawer, metaGrid.nextSibling);
    else section.appendChild(drawer);
  }

  function mountCp3b(section) {
    var poolWrap = section.querySelector('[data-checkpoint="cp3b"]');
    var pool = (live && live.state && live.state.candidatePool) || null;
    if (!poolWrap || !pool || !Array.isArray(pool.candidates) || !pool.candidates.length) return;
    var concepts = (live && live.concepts) || {};
    var drafts = {};

    pool.candidates.forEach(function (cand) {
      var cMeta = concepts[cand.id] || null;
      var origParams = (cMeta && cMeta.params) || {};
      drafts[cand.id] = {
        id: cand.id,
        name: cand.name || cand.id,
        betsOn: cand.betsOn || '',
        givesUp: cand.givesUp || '',
        kneeCitations: Array.isArray(cand.kneeCitations) ? cand.kneeCitations.slice() : [],
        origParams: Object.assign({}, origParams),
        conceptParams: Object.assign({}, origParams),
        editableConcept: Boolean(cMeta && cMeta.editable),
      };
    });

    poolWrap.querySelectorAll('article.cp-pool-card[data-param]').forEach(function (card) {
      var id = card.getAttribute('data-param');
      var draft = drafts[id];
      if (!draft) return;
      var cMeta = concepts[id] || null;

      var betsTa = el('textarea', {
        className: 'cp-wb-textarea',
        'aria-label': 'Bets on for ' + id,
        value: draft.betsOn,
        oninput: function () { draft.betsOn = betsTa.value; },
      });
      var givesTa = el('textarea', {
        className: 'cp-wb-textarea',
        'aria-label': 'Gives up for ' + id,
        value: draft.givesUp,
        oninput: function () { draft.givesUp = givesTa.value; },
      });

      var paramBlock = null;
      if (draft.editableConcept) {
        var grid = el('div', {className: 'cp-wb-kv-grid'});
        CONCEPT_FIELDS.forEach(function (spec) {
          var key = spec[0], label = spec[1], step = spec[2];
          var curVal = draft.origParams[key];
          var inp = el('input', {
            type: 'number',
            step: step,
            className: 'cp-wb-input cp-wb-input--mono',
            'aria-label': id + ' ' + key,
            value: curVal != null && Number.isFinite(Number(curVal)) ? String(curVal) : '',
            oninput: function () {
              if (inp.value === '') delete draft.conceptParams[key];
              else draft.conceptParams[key] = Number(inp.value);
            },
          });
          grid.appendChild(el('div', {className: 'cp-wb-field'}, [el('label', {textContent: label}), inp]));
        });
        paramBlock = el('div', {className: 'cp-wb-field'}, [
          el('label', {textContent: 'Concept parameters (' + (cMeta && cMeta.file ? cMeta.file : 'editable') + ')'}),
          grid,
        ]);
      } else if (cMeta && cMeta.file) {
        paramBlock = el('p', {className: 'cp-wb-note', textContent: 'Read-only concept file (' + cMeta.file + ') — edit tradeoffs only.'});
      }

      card.appendChild(el('details', {className: 'cp-wb-drawer', 'data-wb-only': 'true'}, [
        el('summary', {textContent: 'Edit Allocation & Tradeoffs'}),
        el('div', {className: 'cp-wb-drawer-body'}, [
          el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'Bets on'}), betsTa]),
          el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'Gives up'}), givesTa]),
          paramBlock,
        ]),
      ]));
    });

    var rerunCheck = el('input', {type: 'checkbox', checked: false});
    var rationaleEl = el('textarea', {
      className: 'cp-wb-textarea',
      placeholder: 'Summarize why these concepts belong in the candidate pool...',
      'aria-label': 'CP3b rationale',
      value: pool.rationale || '',
    });
    var saveBtn = el('button', {
      type: 'button',
      className: 'cp-wb-btn cp-wb-btn--primary',
      textContent: 'Save & Approve CP3b',
      onclick: function () {
        var actor = requireValidActor();
        if (!actor) return;
        var rationale = rationaleEl.value.trim();
        if (!rationale) {
          setToast('Enter a CP3b rationale before saving.', 'error');
          rationaleEl.focus();
          return;
        }
        var candidates = pool.candidates.map(function (c) {
          var d = drafts[c.id];
          var item = {
            id: d.id,
            name: d.name,
            betsOn: d.betsOn.trim(),
            givesUp: d.givesUp.trim(),
            kneeCitations: d.kneeCitations,
          };
          if (d.editableConcept) {
            var changed = {};
            CONCEPT_FIELDS.forEach(function (spec) {
              var key = spec[0];
              var nextVal = d.conceptParams[key];
              var prevVal = d.origParams[key];
              if (Number.isFinite(Number(nextVal)) && Number(nextVal) !== Number(prevVal)) {
                changed[key] = Number(nextVal);
              }
            });
            if (Object.keys(changed).length > 0) item.conceptParams = changed;
          }
          return item;
        });
        postCheckpoint('./__kickoff/cp3b', {
          actorKind: actor.kind,
          who: actor.who,
          rationale: rationale,
          runConceptCheck: rerunCheck.checked,
          candidates: candidates,
        }, saveBtn);
      },
    });
    var cp3bOpen = cpNeedsApproval('cp3b');
    poolWrap.appendChild(el('details', {className: 'cp-wb-drawer', 'data-wb-only': 'true', open: cp3bOpen}, [
      el('summary', {textContent: cp3bOpen ? 'Approve Candidate Pool (CP3b)' : 'Edit / Re-Confirm Candidate Pool (CP3b)'}),
      el('div', {className: 'cp-wb-drawer-body'}, [
        el('div', {className: 'cp-wb-field'}, [el('label', {textContent: 'CP3b candidate pool rationale'}), rationaleEl]),
        el('div', {className: 'cp-wb-panel-row'}, [
          el('label', {className: 'cp-wb-check'}, [rerunCheck, 'Re-run concept:check on save']),
          saveBtn,
        ]),
      ]),
    ]));
  }

  function mountAll() {
    renderWorkbenchBar();
    mountCp1();
    mountCp2();
    var cp3 = document.getElementById('cp3-role-candidates');
    if (cp3) {
      mountCp3a(cp3);
      mountCp3b(cp3);
    }
    mounted = true;
  }

  function probe() {
    if (mounted) return;
    try {
      fetch('./__kickoff/state', {cache: 'no-store'})
        .then(function (res) {
          if (!res || !res.ok) return null;
          return res.json().catch(function () { return null; });
        })
        .then(function (data) {
          if (!data || data.editable !== true) return;
          live = data;
          actorDraft = {
            kind: (data.defaultActor && data.defaultActor.kind) === 'mentor' ? 'mentor' : 'students',
            who: (data.defaultActor && data.defaultActor.who) || '',
          };
          mountAll();
        })
        .catch(function () { /* Static host or read-only server: remain silently inert. */ });
    } catch (_e) { /* Ignore cleanly. */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', probe, {once: true});
  } else {
    probe();
  }
}

export function renderKickoffWorkbenchBootstrapHtml() {
  const inlineCode = `(${kickoffWorkbenchClientMain.toString()})();`.replace(/<\/script/gi, '<\\/script');
  return `<div id="cp-workbench-bar" class="cp-wb-only" data-wb-only="true" hidden></div>
<script>${inlineCode}</script>`;
}
