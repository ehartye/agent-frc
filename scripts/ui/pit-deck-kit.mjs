// Shared Pit Control Deck UI Kit for Agent FRC multi-phase showcases and workbenches.
// Exports theme tokens, base chrome, Top Phase Switcher, sticky two-tier checkpoint console,
// collapsible "About this phase" drawer, status/authority/sync pills, and 3D viewer modal.
import {BRAND_ICON, BRAND_MARK} from '../brand-mark.mjs';
import {inlineThemeFonts} from '../theme-fonts.mjs';

export {BRAND_ICON, BRAND_MARK, inlineThemeFonts};

export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[c]));

// Render a rule identifier as a clickable deep link into the Game Rules Browser when rulesHref is available.
export function formatRuleIdLink(ruleId, {rulesHref = null, className = 'rule-ref-link', title = null} = {}) {
  const id = String(ruleId ?? '').trim();
  if (!id) return '';
  const safeClass = esc(className || 'rule-ref-link');
  const titleAttr = title ? ` title="${esc(title)}"` : '';
  if (!rulesHref) return `<span class="${safeClass}"${titleAttr}>${esc(id)}</span>`;
  const cleanHref = String(rulesHref).split('#')[0];
  return `<a class="${safeClass}" href="${esc(`${cleanHref}#${encodeURIComponent(id)}`)}" data-rule-ref="${esc(id)}"${titleAttr}>${esc(id)}</a>`;
}

// Render a bot nickname badge placeholder updated in-place by the live workbench and static HTML sync.
export function renderBotNicknameBadge(botId, nickname = null, {extraClass = ''} = {}) {
  const id = String(botId ?? '').trim();
  if (!id) return '';
  const clean = typeof nickname === 'string' ? nickname.trim() : '';
  const cls = `bot-nickname-badge${clean ? ' has-nickname' : ''}${extraClass ? ` ${extraClass}` : ''}`;
  return `<span class="${esc(cls)}" data-bot-nickname="${esc(id)}" data-nickname-value="${esc(clean)}"${clean ? '' : ' hidden'}>${clean ? `“${esc(clean)}”` : ''}</span>`;
}

// Update all rendered [data-bot-nickname="<id>"] badges in an HTML string without mutating unrelated markup.
export function applyNicknamesToHtml(html, nicknames = {}) {
  if (typeof html !== 'string' || !html.includes('data-bot-nickname=')) return html;
  return html.replace(
    /<span class="([^"]*bot-nickname-badge[^"]*)" data-bot-nickname="([^"]+)" data-nickname-value="[^"]*"(?: hidden)?>([\s\S]*?)<\/span>/g,
    (full, clsRaw, encodedId) => {
      const id = encodedId
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
      if (!Object.hasOwn(nicknames, id)) return full;
      const clean = typeof nicknames[id] === 'string' ? nicknames[id].trim() : '';
      const baseCls = clsRaw.replace(/\s*has-nickname\b/g, '').trim();
      const nextCls = clean ? `${baseCls} has-nickname` : baseCls;
      return `<span class="${nextCls}" data-bot-nickname="${encodedId}" data-nickname-value="${esc(clean)}"${clean ? '' : ' hidden'}>${clean ? `“${esc(clean)}”` : ''}</span>`;
    },
  );
}

export const PIT_BASE_CSS = `:root{
  --ink:#13263e;--muted:#4c6278;--paper:#f2f6f9;--card:#ffffff;--line:#c2d1dc;
  --navy:#0f2447;--rail-bg:rgba(15,36,71,.96);--subnav-bg:#e8eff6;
  --blue:#1850b5;--accent:#ff8c42;--orange:#ff9d5c;--good:#0e6245;--good-bg:#dcf3ea;
  --display:"Barlow Condensed","Franklin Gothic Medium","Arial Narrow",sans-serif;
  --body:"Source Sans 3","Segoe UI",sans-serif;
  --mono:"IBM Plex Mono",ui-monospace,Consolas,monospace;
}
*{box-sizing:border-box}
body{margin:0;background-color:var(--paper);background-image:radial-gradient(rgba(15,36,71,.06) 1px,transparent 1px);background-size:24px 24px;color:var(--ink);font:16px/1.5 var(--body)}
a{color:var(--blue)}
header.site-header{background:var(--navy);color:#ffffff;border-bottom:1px solid rgba(255,255,255,.12)}
.site-bar{max-width:78rem;margin:0 auto;padding:0 clamp(14px,3vw,40px);min-height:48px;display:flex;align-items:center;justify-content:space-between;gap:10px 20px;flex-wrap:wrap}
.site-brand{display:inline-flex;white-space:nowrap;align-items:center;gap:.65rem;font:700 18px/1 var(--body);letter-spacing:-.025em;color:#ffffff;text-decoration:none}
.site-mark{display:block;flex:none;width:32px;height:32px}
.site-bar-right{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.site-context{font:500 .74rem var(--mono);color:#c6d8ec;letter-spacing:.02em}
.site-top-link{display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:3px;border:1px solid rgba(255,255,255,.28);background:rgba(255,255,255,.08);color:#ffffff;text-decoration:none;font:600 .74rem var(--mono)}
.site-top-link:hover{background:rgba(255,140,66,.22);border-color:var(--accent);color:#ffffff}
main{max-width:78rem;margin:0 auto;padding:1.25rem clamp(14px,3vw,40px) 3.6rem}
h1,h2,h3{font-family:var(--display);color:var(--navy);margin:0;line-height:1.08}
h1{font-size:clamp(2.05rem,3.6vw,3.05rem);letter-spacing:-.02em}
h2{font-size:1.65rem;margin:1.6rem 0 .65rem}
h3{font-size:1.28rem}
.eyebrow{margin:0 0 3px;font:600 .74rem var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.lead{margin:.35rem 0 .95rem;color:var(--muted);max-width:76ch;font-size:.98rem}
.status-banner{padding:11px 15px;border:1px solid #bfd3e7;border-left:4px solid var(--blue);border-radius:4px;background:#eef5fc;margin:.6rem 0 1.05rem;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px}
.status-banner.selected{border-color:#96ccb4;border-left-color:var(--good);background:var(--good-bg)}
.status-pill{display:inline-block;padding:2px 8px;border-radius:3px;font:700 .7rem var(--mono);letter-spacing:.06em;background:var(--navy);color:#ffffff}
.status-banner.selected .status-pill{background:var(--good)}
.cta-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:.65rem}
.cta{display:inline-flex;align-items:center;gap:6px;padding:7px 13px;border-radius:4px;font:700 .88rem var(--body);text-decoration:none;background:var(--accent);color:var(--ink);border:1px solid #b55414;cursor:pointer;transition:background .12s ease,border-color .12s ease}
.cta:hover{background:#ff9f5e;border-color:var(--ink)}
.cta.secondary{background:var(--card);color:var(--navy);border-color:var(--line)}
.cta.secondary:hover{background:#eef5fc;border-color:var(--blue);color:var(--blue)}
.muted{color:var(--muted);font-size:.9rem}
`;

export const PIT_PILLS_CSS = `
.cp-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:3px;font:700 .71rem var(--mono);letter-spacing:.04em;text-transform:uppercase;border:1px solid transparent;white-space:nowrap}
.cp-pill--approved,.cp-pill--effective,.cp-pill--synced{background:var(--good-bg);color:var(--good);border-color:#96ccb4}
.cp-pill--exploratory,.cp-pill--in-progress,.cp-pill--upstream-advanced{background:#fae3ce;color:#8a4018;border-color:#d79b68}
.cp-pill--stale,.cp-pill--return-open,.cp-pill--withdrawn{background:#fbe1dc;color:#932917;border-color:#d98b7c}
.cp-pill--next{background:#fff0e0;color:#8a4018;border-color:#e8a870}
.cp-pill--upcoming,.cp-pill--standalone,.cp-pill--superseded{background:#edf2f5;color:var(--muted);border-color:#d0dce2}
.cp-pill--tweak,.cp-pill--students,.cp-pill--mentor{background:#eaf2fb;color:var(--blue);border-color:#9fc0e6}
.cp-pill--flat,.cp-pill--agent{background:#edf2f5;color:#3d5163;border-color:#c2d0da}
.bot-nickname-badge{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;margin-left:6px;border-radius:999px;font:700 .78rem var(--body);font-style:italic;color:#7c3409;background:#fff0e0;border:1px solid #e8a870;vertical-align:middle;white-space:nowrap}
.bot-nickname-badge[hidden]{display:none}
`;

export const PIT_PHASE_SWITCHER_CSS = `
.pit-phase-switcher{background:#091833;border-top:1px solid rgba(255,255,255,.1);color:#dbe6f4}
.pit-phase-switcher[hidden]{display:none!important}
.pit-phase-bar{max-width:78rem;margin:0 auto;padding:6px clamp(14px,3vw,40px);display:flex;align-items:center;gap:8px;overflow-x:auto;scrollbar-width:thin}
.pit-phase-hub{display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:3px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.06);color:#dbe6f4;text-decoration:none;font:700 .7rem var(--mono);text-transform:uppercase;letter-spacing:.06em;white-space:nowrap}
.pit-phase-hub:hover,.pit-phase-hub[aria-current="page"]{background:rgba(255,140,66,.2);border-color:var(--accent);color:#ffffff}
.pit-phase-list{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0}
.pit-phase-item{display:inline-flex;align-items:center;gap:7px;padding:4px 10px;border-radius:3px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.05);color:#dbe6f4;text-decoration:none;white-space:nowrap;transition:background .12s ease,border-color .12s ease}
.pit-phase-item:hover{background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.32);color:#ffffff}
.pit-phase-item[aria-current="page"],.pit-phase-item.is-active{background:rgba(255,255,255,.15);border-color:var(--accent);color:#ffffff}
.pit-phase-name{font:700 .8rem var(--body)}
.pit-phase-ver{font:500 .68rem var(--mono);color:#a9bfd8}
.pit-phase-switcher .cp-pill{padding:1px 6px;font-size:.62rem}
.pit-phase-switcher .cp-pill--synced,.pit-phase-switcher .cp-pill--approved,.pit-phase-switcher .cp-pill--effective{background:rgba(52,211,153,.18);color:#a7f3d0;border-color:rgba(52,211,153,.42)}
.pit-phase-switcher .cp-pill--upstream-advanced,.pit-phase-switcher .cp-pill--in-progress,.pit-phase-switcher .cp-pill--exploratory{background:rgba(251,191,36,.18);color:#fde68a;border-color:rgba(251,191,36,.42)}
.pit-phase-switcher .cp-pill--return-open,.pit-phase-switcher .cp-pill--stale{background:rgba(248,113,113,.22);color:#fecaca;border-color:rgba(248,113,113,.5)}
.pit-phase-switcher .cp-pill--standalone,.pit-phase-switcher .cp-pill--upcoming{background:rgba(255,255,255,.08);color:#cbd5e1;border-color:rgba(255,255,255,.18)}
@media (prefers-reduced-motion:reduce){.pit-phase-item{transition:none}}
`;

export const PIT_CONSOLE_CSS = `
.cp-console-sticky{position:sticky;top:0;z-index:40;margin:0 calc(clamp(14px,3vw,40px) * -1) 1.4rem;padding:0;background:var(--rail-bg,rgba(15,36,71,.96));backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border:1px solid #091833;border-bottom:1px solid #c2d1dc;box-shadow:0 10px 26px rgba(9,24,51,.14)}
.cp-stepper{display:grid;grid-template-columns:repeat(4,minmax(160px,1fr));gap:0;overflow-x:auto;scrollbar-width:thin;padding:0;margin:0;border-bottom:1px solid rgba(255,255,255,.12)}
.cp-step{position:relative;display:flex;flex-direction:column;gap:4px;padding:10px 14px 11px;min-width:0;overflow:hidden;background:transparent;border:0;border-right:1px solid rgba(255,255,255,.09);border-bottom:3px solid transparent;text-decoration:none;color:#dbe6f4;transition:background .14s ease,border-color .14s ease,color .14s ease}
.cp-step:last-child{border-right:0}
a.cp-step{cursor:pointer}
a.cp-step:hover{background:rgba(255,255,255,.07);color:#ffffff}
a.cp-step:focus-visible{outline:2px solid var(--accent,#ff8c42);outline-offset:-2px;z-index:2}
.cp-step[aria-selected="true"],.cp-step.is-active{background:rgba(255,255,255,.11);border-bottom-color:var(--accent,#ff8c42);color:#ffffff;box-shadow:inset 0 -10px 20px -14px rgba(255,140,66,.45)}
.cp-step[data-status="upcoming"],.cp-step[aria-disabled="true"]{opacity:.56;cursor:default}
.cp-step-head{display:flex;justify-content:space-between;align-items:center;gap:6px;min-width:0}
.cp-step-num{display:inline-flex;align-items:center;gap:6px;font:700 .66rem var(--mono);text-transform:uppercase;letter-spacing:.09em;color:#a9bfd8;white-space:nowrap}
.cp-step[aria-selected="true"] .cp-step-num,.cp-step.is-active .cp-step-num{color:var(--accent,#ff8c42)}
.cp-step-dot{display:inline-block;width:7px;height:7px;border-radius:50%;flex:0 0 auto;background:#6d849f}
.cp-step[data-status="approved"] .cp-step-dot{background:#34d399;box-shadow:0 0 0 2px rgba(52,211,153,.24)}
.cp-step[data-status="exploratory"] .cp-step-dot{background:#fbbf24;box-shadow:0 0 0 2px rgba(251,191,36,.24)}
.cp-step[data-status="stale"] .cp-step-dot{background:#f87171;box-shadow:0 0 0 2px rgba(248,113,113,.28)}
.cp-step[data-status="next-up"] .cp-step-dot{background:var(--accent,#ff8c42);box-shadow:0 0 0 2px rgba(255,140,66,.3)}
.cp-step-title{font:700 1.02rem var(--display);letter-spacing:.01em;color:inherit;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cp-step-meta{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:nowrap;overflow:hidden}
.cp-step-hash{font:500 .63rem var(--mono);color:#9eb5cf;background:rgba(255,255,255,.08);padding:1px 5px;border-radius:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.cp-step-hashes{display:flex;gap:4px;min-width:0;overflow:hidden;flex:0 1 auto}
.cp-step-stale-hint{font:600 .66rem var(--mono);color:#fecaca;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cp-step .cp-pill{padding:1px 6px;font-size:.63rem;letter-spacing:.04em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.cp-step .cp-pill--approved{background:rgba(52,211,153,.18);color:#a7f3d0;border-color:rgba(52,211,153,.42)}
.cp-step .cp-pill--exploratory{background:rgba(251,191,36,.18);color:#fde68a;border-color:rgba(251,191,36,.42)}
.cp-step .cp-pill--stale{background:rgba(248,113,113,.22);color:#fecaca;border-color:rgba(248,113,113,.5)}
.cp-step .cp-pill--next{background:rgba(255,140,66,.22);color:#ffd5b5;border-color:rgba(255,140,66,.5)}
.cp-step .cp-pill--upcoming{background:rgba(255,255,255,.08);color:#cbd5e1;border-color:rgba(255,255,255,.16)}
.cp-subnav-shelf{margin:0;padding:7px 14px;background:var(--subnav-bg,#e8eff6);border-top:0;border-bottom:0;display:flex;align-items:center;gap:6px;overflow-x:auto;scrollbar-width:thin;min-height:42px}
.cp-subnav-label{font:700 .66rem var(--mono);text-transform:uppercase;letter-spacing:.09em;color:#4a6075;white-space:nowrap;padding-right:6px;margin-right:2px;border-right:1px solid #c2d1dc;flex:0 0 auto}
.cp-subnav-links{display:flex;align-items:center;gap:5px;flex:1 1 auto;min-width:0}
.cp-subnav-link{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:999px;font:600 .78rem var(--body);color:#203956;text-decoration:none;white-space:nowrap;border:1px solid transparent;transition:background .12s ease,border-color .12s ease,color .12s ease}
.cp-subnav-link:hover{background:#dce7f2;border-color:#b2c6d8;color:var(--navy)}
.cp-subnav-link:focus-visible{outline:2px solid var(--blue);outline-offset:1px}
.cp-subnav-link.is-active{background:var(--navy);color:#ffffff;border-color:var(--navy)}
.cp-subnav-link--ext{margin-left:auto;background:#ffffff;border-color:#b8c8d6;color:var(--navy);font-weight:700}
.cp-subnav-link--ext:hover{background:#fff3ea;border-color:var(--accent,#ff8c42);color:#7c3409}
.cp-panel[hidden]{display:none!important}
.cp-panel{animation:cpPanelReveal .16s ease-out}
@keyframes cpPanelReveal{from{opacity:.35;transform:translateY(4px)}to{opacity:1;transform:translateY(0)}}
[data-cp-subnav],.cp-section,#solo-scoring-study,#candidates,#scoring-opportunity-studies,#match-reel{scroll-margin-top:138px}
@media (max-width:760px){.cp-console-sticky{margin:0 -14px 1.1rem;border-left:0;border-right:0}.cp-stepper{grid-template-columns:repeat(4,minmax(160px,1fr))}.cp-step{padding:8px 11px 9px}.cp-step-hashes{display:none}.cp-subnav-shelf{padding:6px 12px}}
@media (prefers-reduced-motion:reduce){.cp-step,.cp-subnav-link{transition:none}.cp-panel{animation:none}}
`;

export const PIT_ABOUT_PHASE_CSS = `
.cp-about-phase{margin:.35rem 0 1rem;border:1px solid #c2d1dc;border-left:3px solid var(--navy);border-radius:4px;background:#ffffff;overflow:hidden}
.cp-about-phase>summary{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:9px 13px;background:#eaeff5;cursor:pointer;list-style:none;user-select:none;transition:background .12s ease,border-color .12s ease}
.cp-about-phase>summary::-webkit-details-marker{display:none}
.cp-about-phase>summary:hover{background:#e1eaf3}
.cp-about-phase:has(>summary:hover){border-left-color:var(--accent)}
.cp-about-tag{display:inline-block;padding:2px 6px;border-radius:3px;font:700 .66rem var(--mono);letter-spacing:.06em;text-transform:uppercase;background:var(--navy);color:#fff}
.cp-about-title{font-weight:700;font-size:.92rem;color:var(--ink)}
.cp-about-sub{font-size:.82rem;color:var(--muted);flex:1 1 200px}
.cp-about-chevron{margin-left:auto;font:700 .88rem var(--mono);color:var(--navy)}
.cp-about-chevron::before{content:"▸"}
.cp-about-phase[open]>summary{border-bottom:1px solid #c2d1dc;background:#e1eaf3}
.cp-about-phase[open]>summary .cp-about-chevron::before{content:"▾"}
.cp-about-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:1px;background:#d6e1e9}
.cp-about-cell{background:#ffffff;padding:11px 14px}
.cp-about-eyebrow{margin:0 0 6px;font:700 .68rem var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--navy)}
.cp-about-cell ul{margin:0;padding-left:1.05rem;display:grid;gap:5px;font-size:.85rem;line-height:1.42;color:var(--ink)}
`;

export const PIT_MODAL_CSS = `
.cp-replay-modal{width:min(95vw,1560px);height:88vh;max-width:95vw;max-height:90vh;margin:auto;padding:0;border:2px solid var(--navy);border-radius:6px;background:#0e1b2d;color:#ffffff;box-shadow:0 24px 64px rgba(10,22,40,.5);overflow:hidden}
.cp-replay-modal::backdrop{background:rgba(12,24,44,.7);backdrop-filter:blur(2px)}
.cp-replay-modal-shell{display:flex;flex-direction:column;width:100%;height:100%}
.cp-replay-modal-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 16px;background:var(--navy);border-bottom:3px solid var(--orange);color:#ffffff;flex:0 0 auto}
.cp-replay-modal-title{font:700 1.1rem var(--display);letter-spacing:.01em;color:#ffffff;margin:0}
.cp-replay-modal-actions{display:flex;align-items:center;gap:8px}
.cp-replay-modal-btn{display:inline-flex;align-items:center;gap:5px;padding:5px 11px;border-radius:4px;font:700 .82rem var(--body);cursor:pointer;text-decoration:none;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.12);color:#ffffff}
.cp-replay-modal-btn.close{background:var(--orange);color:var(--ink);border-color:var(--orange)}
.cp-replay-modal-stage{flex:1 1 auto;width:100%;min-height:0;background:#0e1b2d;position:relative;display:flex;flex-direction:column}
.cp-replay-modal-iframe{width:100%;height:100%;border:0;display:block}
`;

export function renderPill(label, tone = 'flat', attrs = {}) {
  const safeTone = String(tone || 'flat').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'flat';
  const extra = Object.entries(attrs || {})
    .filter(([, v]) => v !== null && v !== undefined && v !== false)
    .map(([k, v]) => (v === true ? ` ${esc(k)}` : ` ${esc(k)}="${esc(v)}"`))
    .join('');
  return `<span class="cp-pill cp-pill--${esc(safeTone)}"${extra}>${esc(label)}</span>`;
}

function normalizeSyncTone(syncState) {
  const raw = String(syncState || '').trim().toLowerCase();
  if (raw === 'synced') return 'synced';
  if (raw === 'upstream advanced' || raw === 'upstream-advanced') return 'upstream-advanced';
  if (raw === 'return open' || raw === 'return-open') return 'return-open';
  return 'standalone';
}

function normalizeStatusTone(status) {
  const raw = String(status || '').trim().toLowerCase();
  if (raw === 'approved' || raw === 'effective') return raw;
  if (raw === 'in-progress' || raw === 'exploratory') return raw;
  if (raw === 'stale' || raw === 'withdrawn') return raw;
  if (raw === 'superseded') return 'superseded';
  if (raw === 'next-up' || raw === 'next') return 'next';
  return 'upcoming';
}

function joinBasePath(basePath, href) {
  const cleanHref = String(href || '').replace(/^\.\//, '');
  if (!basePath || basePath === './') return `./${cleanHref}`;
  const prefix = basePath.endsWith('/') ? basePath : `${basePath}/`;
  return `${prefix}${cleanHref}`;
}

export function renderPhaseSwitcherHtml({
  activePhase = null,
  phases = [],
  basePath = '../',
  alwaysShow = false,
} = {}) {
  const present = (Array.isArray(phases) ? phases : []).filter(p => p && p.present !== false && p.href);
  const visible = alwaysShow ? present.length > 0 : present.length >= 2;
  if (!visible) {
    return `<nav class="pit-phase-switcher" id="pit-phase-switcher" aria-label="Project phases" data-active-phase="${esc(activePhase || '')}" data-base-path="${esc(basePath)}" hidden>
    <div class="pit-phase-bar">
      <div class="pit-phase-list" id="pit-phase-list"></div>
    </div>
  </nav>`;
  }
  const hubHref = !basePath || basePath === './' ? './index.html' : `${basePath.endsWith('/') ? basePath : `${basePath}/`}index.html`;
  const itemsHtml = present.map(p => {
    const isAct = activePhase && String(p.id).toLowerCase() === String(activePhase).toLowerCase();
    const href = joinBasePath(basePath, p.href);
    const statusHtml = p.status ? renderPill(p.statusLabel || p.status, normalizeStatusTone(p.status)) : '';
    const syncLabel = p.syncState || p.contractSync || '';
    const syncHtml = syncLabel ? renderPill(syncLabel, normalizeSyncTone(syncLabel), {'data-sync-badge': 'true'}) : '';
    return `<a class="pit-phase-item${isAct ? ' is-active' : ''}" href="${esc(href)}" data-phase-id="${esc(p.id)}"${isAct ? ' aria-current="page"' : ''}>
      <span class="pit-phase-name">${esc(p.label || p.id)}</span>
      ${p.version ? `<span class="pit-phase-ver">${esc(p.version)}</span>` : ''}
      ${statusHtml}
      ${syncHtml}
    </a>`;
  }).join('');

  return `<nav class="pit-phase-switcher" id="pit-phase-switcher" aria-label="Project phases" data-active-phase="${esc(activePhase || '')}" data-base-path="${esc(basePath)}">
    <div class="pit-phase-bar">
      <a class="pit-phase-hub" href="${esc(hubHref)}"${activePhase === 'hub' ? ' aria-current="page"' : ''}>Project Hub</a>
      <div class="pit-phase-list" id="pit-phase-list">${itemsHtml}</div>
    </div>
  </nav>`;
}

export function renderPhaseSwitcherScript({
  activePhase = '',
  phasesUrl = '../phases.json',
} = {}) {
  const cfg = JSON.stringify({
    activePhase: String(activePhase || ''),
    phasesUrl: String(phasesUrl || '../phases.json'),
  }).replace(/<\/script/gi, '<\\/script');
  return `<script>(function(){
  if(typeof window==='undefined'||window.location.protocol==='file:')return;
  var cfg=${cfg};
  var nav=document.getElementById('pit-phase-switcher');
  var list=document.getElementById('pit-phase-list');
  if(!nav||!list)return;
  var basePath=nav.getAttribute('data-base-path')||'../';
  function joinBase(href){
    var clean=String(href||'').replace(/^\\.\\//,'');
    if(!basePath||basePath==='./')return './'+clean;
    return (basePath.slice(-1)==='/'?basePath:basePath+'/')+clean;
  }
  function toneFor(raw){
    var s=String(raw||'').trim().toLowerCase();
    if(s==='synced'||s==='approved'||s==='effective')return s;
    if(s==='upstream advanced'||s==='upstream-advanced')return 'upstream-advanced';
    if(s==='return open'||s==='return-open')return 'return-open';
    if(s==='in-progress'||s==='exploratory'||s==='stale'||s==='superseded'||s==='withdrawn')return s;
    return 'standalone';
  }
  function pill(text,tone){
    var sp=document.createElement('span');
    sp.className='cp-pill cp-pill--'+toneFor(tone);
    sp.textContent=String(text||'');
    return sp;
  }
  fetch(cfg.phasesUrl,{cache:'no-store'}).then(function(r){
    return r&&r.ok?r.json().catch(function(){return null;}):null;
  }).then(function(doc){
    if(!doc||!Array.isArray(doc.phases))return;
    var present=doc.phases.filter(function(p){return p&&p.present!==false&&p.href;});
    if(present.length<2){nav.hidden=true;return;}
    var bar=nav.querySelector('.pit-phase-bar');
    if(bar&&!bar.querySelector('.pit-phase-hub')){
      var hub=document.createElement('a');
      hub.className='pit-phase-hub';
      hub.href=joinBase('index.html');
      hub.textContent='Project Hub';
      if(cfg.activePhase==='hub')hub.setAttribute('aria-current','page');
      bar.insertBefore(hub,list);
    }
    list.innerHTML='';
    present.forEach(function(p){
      var isAct=cfg.activePhase&&String(p.id).toLowerCase()===cfg.activePhase.toLowerCase();
      var a=document.createElement('a');
      a.className='pit-phase-item'+(isAct?' is-active':'');
      a.href=joinBase(p.href);
      a.setAttribute('data-phase-id',String(p.id||''));
      if(isAct)a.setAttribute('aria-current','page');
      var name=document.createElement('span');
      name.className='pit-phase-name';
      name.textContent=String(p.label||p.id||'');
      a.appendChild(name);
      if(p.version){
        var ver=document.createElement('span');
        ver.className='pit-phase-ver';
        ver.textContent=String(p.version);
        a.appendChild(ver);
      }
      if(p.status)a.appendChild(pill(p.statusLabel||p.status,p.status));
      var sync=p.syncState||p.contractSync||'';
      if(sync){
        var sp=pill(sync,sync);
        sp.setAttribute('data-sync-badge','true');
        a.appendChild(sp);
      }
      list.appendChild(a);
    });
    nav.hidden=false;
  }).catch(function(){});
})();</script>`;
}

export function renderPhaseGuideDrawer(phaseId, copyMap) {
  const key = String(phaseId || '').trim().toLowerCase();
  const copy = copyMap && typeof copyMap === 'object' ? copyMap[key] : null;
  if (!copy) return '';
  const listHtml = items => (Array.isArray(items) ? items : []).map(item => `<li>${item}</li>`).join('');
  const tag = copy.tag || 'PHASE GUIDE';
  const title = copy.title || 'About this phase';
  const subtitle = copy.subtitle || 'Objectives, engineering considerations &amp; things to explore';
  return `<details class="cp-about-phase" data-about-phase="${esc(key)}">
      <summary class="cp-about-summary">
        <span class="cp-about-tag">${esc(tag)}</span>
        <span class="cp-about-title">${esc(title)}</span>
        <span class="cp-about-sub">${subtitle}</span>
        <span class="cp-about-chevron" aria-hidden="true"></span>
      </summary>
      <div class="cp-about-grid">
        <div class="cp-about-cell">
          <p class="cp-about-eyebrow">01 · OBJECTIVES</p>
          <ul>${listHtml(copy.objectives)}</ul>
        </div>
        <div class="cp-about-cell">
          <p class="cp-about-eyebrow">02 · CONSIDERATIONS</p>
          <ul>${listHtml(copy.considerations)}</ul>
        </div>
        <div class="cp-about-cell">
          <p class="cp-about-eyebrow">03 · THINGS TO EXPLORE</p>
          <ul>${listHtml(copy.explore)}</ul>
        </div>
      </div>
    </details>`;
}

export function renderCheckpointConsoleScript({
  defaultCheckpoint = null,
  storageKey = null,
} = {}) {
  const cfg = JSON.stringify({
    defaultCheckpoint: defaultCheckpoint ? String(defaultCheckpoint) : null,
    storageKey: storageKey ? String(storageKey) : null,
  }).replace(/<\/script/gi, '<\\/script');
  return `<script>(function(){
      var CFG=${cfg};
      var STORAGE_KEY=CFG.storageKey||('agent-frc:active-cp:'+(window.location.pathname||''));
      var activeCp=null,spy=null;
      function tabs(){return Array.prototype.slice.call(document.querySelectorAll('.cp-stepper a.cp-step[data-checkpoint]'));}
      function panels(){return Array.prototype.slice.call(document.querySelectorAll('[data-cp-panel]'));}
      function cpForHash(raw){
        var id=String(raw||'').replace(/^#/,'');
        if(!id)return null;
        var ts=tabs();
        if(ts.some(function(t){return t.getAttribute('data-checkpoint')===id;}))return id;
        var el=document.getElementById(id);
        if(!el)return null;
        var p=el.closest('[data-cp-panel]');
        return p?p.getAttribute('data-cp-panel'):null;
      }
      function readSaved(){try{return sessionStorage.getItem(STORAGE_KEY);}catch(_e){return null;}}
      function writeSaved(cp){try{sessionStorage.setItem(STORAGE_KEY,cp);}catch(_e){}}
      function updateSubnav(panel,cp){
        var linksEl=document.getElementById('cp-subnav-links');
        var labelEl=document.getElementById('cp-subnav-label');
        var shelf=document.getElementById('cp-subnav-shelf');
        if(!linksEl)return;
        if(labelEl)labelEl.textContent=(cp?cp.toUpperCase():'CP')+' Jump';
        if(spy){spy.disconnect();spy=null;}
        linksEl.innerHTML='';
        var items=panel?Array.prototype.slice.call(panel.querySelectorAll('[data-cp-subnav][id]')):[];
        items.forEach(function(node,idx){
          var a=document.createElement('a');
          a.className='cp-subnav-link'+(idx===0?' is-active':'');
          a.href='#'+node.id;
          a.textContent=node.getAttribute('data-cp-subnav')||node.id;
          a.addEventListener('click',function(ev){
            ev.preventDefault();
            var target=document.getElementById(node.id);
            if(target)target.scrollIntoView({behavior:'smooth',block:'start'});
            try{history.replaceState(null,'','#'+node.id);}catch(_e){}
            setActiveSubLink(node.id);
          });
          linksEl.appendChild(a);
        });
        if(shelf){
          var hasExt=Boolean(shelf.querySelector('.cp-subnav-link--ext'));
          shelf.hidden=(items.length===0&&!hasExt);
        }
        if(items.length>1&&typeof IntersectionObserver==='function'){
          spy=new IntersectionObserver(function(entries){
            var best=null;
            for(var i=0;i<entries.length;i++){
              var en=entries[i];
              if(en.isIntersecting&&(!best||en.boundingClientRect.top<best.boundingClientRect.top))best=en;
            }
            if(best&&best.target&&best.target.id)setActiveSubLink(best.target.id);
          },{rootMargin:'-140px 0px -65% 0px',threshold:[0,0.05]});
          items.forEach(function(n){spy.observe(n);});
        }
      }
      function setActiveSubLink(id){
        var linksEl=document.getElementById('cp-subnav-links');
        if(!linksEl)return;
        var all=linksEl.querySelectorAll('a.cp-subnav-link');
        for(var i=0;i<all.length;i++){
          all[i].classList.toggle('is-active',all[i].getAttribute('href')==='#'+id);
        }
      }
      function pickDefault(){
        var ts=tabs();
        if(!ts.length)return null;
        var fromHash=cpForHash(window.location.hash);
        if(fromHash&&ts.some(function(t){return t.getAttribute('data-checkpoint')===fromHash;}))return fromHash;
        var saved=readSaved();
        if(saved&&ts.some(function(t){return t.getAttribute('data-checkpoint')===saved;}))return saved;
        if(CFG.defaultCheckpoint&&ts.some(function(t){return t.getAttribute('data-checkpoint')===CFG.defaultCheckpoint;}))return CFG.defaultCheckpoint;
        var ssr=ts.find(function(t){return t.getAttribute('aria-selected')==='true';});
        if(ssr)return ssr.getAttribute('data-checkpoint');
        return ts[ts.length-1].getAttribute('data-checkpoint');
      }
      function activate(cp,opts){
        opts=opts||{};
        var ts=tabs();
        var ps=panels();
        if(!ts.length)return;
        var target=cp&&ts.some(function(t){return t.getAttribute('data-checkpoint')===cp;})?cp:pickDefault();
        activeCp=target;
        writeSaved(target);
        ts.forEach(function(t){
          var isAct=t.getAttribute('data-checkpoint')===target;
          t.setAttribute('aria-selected',isAct?'true':'false');
          t.classList.toggle('is-active',isAct);
          t.setAttribute('tabindex',isAct?'0':'-1');
        });
        var activePanel=null;
        ps.forEach(function(p){
          var isAct=p.getAttribute('data-cp-panel')===target;
          p.hidden=!isAct;
          if(isAct)activePanel=p;
        });
        updateSubnav(activePanel,target);
        if(opts.scrollTo){
          var node=document.getElementById(opts.scrollTo);
          if(node)node.scrollIntoView({behavior:'auto',block:'start'});
          else window.scrollTo({top:0,behavior:'auto'});
        }else if(opts.scrollTop){
          var sentinel=document.getElementById('cp-console-sentinel')||document.getElementById('cp-console-sticky');
          var topY=sentinel?Math.max(0,sentinel.getBoundingClientRect().top+window.scrollY):0;
          if(window.scrollY>topY+2)window.scrollTo({top:topY,behavior:'instant'});
        }
      }
      function bindTabs(){
        var ts=tabs();
        ts.forEach(function(tab){
          if(tab.dataset.cpBound==='1')return;
          tab.dataset.cpBound='1';
          tab.addEventListener('click',function(ev){
            if(ev.metaKey||ev.ctrlKey||ev.shiftKey||ev.altKey||ev.button!==0)return;
            ev.preventDefault();
            var nextCp=tab.getAttribute('data-checkpoint');
            activate(nextCp,{scrollTop:true});
            try{history.replaceState(null,'','#'+nextCp);}catch(_e){}
          });
          tab.addEventListener('keydown',function(ev){
            var curTabs=tabs();
            var pos=curTabs.indexOf(tab);
            var move=null;
            if(ev.key==='ArrowRight')move=(pos+1)%curTabs.length;
            else if(ev.key==='ArrowLeft')move=(pos-1+curTabs.length)%curTabs.length;
            else if(ev.key==='Home')move=0;
            else if(ev.key==='End')move=curTabs.length-1;
            if(move!=null){
              ev.preventDefault();
              var nextTab=curTabs[move];
              nextTab.focus();
              var nextCp=nextTab.getAttribute('data-checkpoint');
              activate(nextCp,{scrollTop:true});
              try{history.replaceState(null,'','#'+nextCp);}catch(_e){}
            }
          });
        });
      }
      function sync(preferredCp){
        bindTabs();
        activate(preferredCp||activeCp||pickDefault());
      }
      window.__agentFrcGetActiveCheckpoint=function(){return activeCp;};
      window.__agentFrcSyncCheckpointNav=sync;
      window.addEventListener('hashchange',function(){
        var h=String(window.location.hash||'').replace(/^#/,'');
        var cp=cpForHash(h);
        if(cp)activate(cp,{scrollTo:(h&&h!==cp)?h:null});
      });
      var initHash=String(window.location.hash||'').replace(/^#/,'');
      var initCp=pickDefault();
      bindTabs();
      activate(initCp,{scrollTo:(initHash&&cpForHash(initHash)===initCp&&initHash!==initCp)?initHash:null});
    })();</script>`;
}

export function renderViewerModalHtml({
  id = 'cp-replay-modal',
  ariaLabel = '3D motion preview',
  defaultTitle = '3D Motion Preview',
  defaultOpenHref = '',
  openLabel = 'Open Full Tab ↗',
  closeLabel = '✕ Close (Esc)',
} = {}) {
  const safeId = esc(id);
  return `<dialog class="cp-replay-modal" id="${safeId}" aria-label="${esc(ariaLabel)}">
        <div class="cp-replay-modal-shell">
          <div class="cp-replay-modal-bar">
            <h3 class="cp-replay-modal-title" id="${safeId}-title">${esc(defaultTitle)}</h3>
            <div class="cp-replay-modal-actions">
              <a class="cp-replay-modal-btn" id="${safeId}-open" href="${esc(defaultOpenHref)}" target="_blank" rel="noopener">${esc(openLabel)}</a>
              <button type="button" class="cp-replay-modal-btn close" id="${safeId}-close">${esc(closeLabel)}</button>
            </div>
          </div>
          <div class="cp-replay-modal-stage" id="${safeId}-stage"></div>
        </div>
      </dialog>`;
}

export function renderViewerModalScript({
  id = 'cp-replay-modal',
  linkSelector = 'a.cp-watch-btn',
  titleDataAttr = 'motionTitle',
  defaultTitle = '3D Motion Preview',
  delegatedFlag = '__agentFrcReplayDelegated',
  bindGlobal = '__agentFrcBindReplayModal',
  sketchBindGlobal = '__agentFrcBindSketchModal',
} = {}) {
  const cfg = JSON.stringify({
    id,
    linkSelector,
    titleDataAttr,
    defaultTitle,
    delegatedFlag,
    bindGlobal,
    sketchBindGlobal,
  }).replace(/<\/script/gi, '<\\/script');
  return `<script>(function(){var C=${cfg};function bindModal(){var dlg=document.getElementById(C.id);if(!dlg||dlg.dataset.bound==='1')return;dlg.dataset.bound='1';var closeBtn=document.getElementById(C.id+'-close');function clearStage(){var st=document.getElementById(C.id+'-stage');if(st)st.innerHTML='';}dlg.addEventListener('close',clearStage);dlg.addEventListener('click',function(e){if(e.target===dlg)dlg.close();});if(closeBtn)closeBtn.addEventListener('click',function(){dlg.close();});}bindModal();if(!window[C.delegatedFlag]){window[C.delegatedFlag]=true;document.addEventListener('click',function(e){var link=e.target&&e.target.closest?e.target.closest(C.linkSelector):null;if(!link||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button!==0)return;var dlg=document.getElementById(C.id);if(!dlg||typeof dlg.showModal!=='function')return;bindModal();e.preventDefault();var url=link.getAttribute('href')||'';var titleEl=document.getElementById(C.id+'-title');var openEl=document.getElementById(C.id+'-open');var stage=document.getElementById(C.id+'-stage');var ttl=(link.dataset&&link.dataset[C.titleDataAttr])||C.defaultTitle;if(titleEl)titleEl.textContent=ttl;if(openEl)openEl.setAttribute('href',url);if(stage){var f=document.createElement('iframe');f.className='cp-replay-modal-iframe';f.src=url;f.title=ttl;stage.innerHTML='';stage.appendChild(f);}dlg.showModal();});}window[C.bindGlobal]=bindModal;window.__agentFrcBindModals=function(){if(typeof window[C.sketchBindGlobal]==='function')window[C.sketchBindGlobal]();bindModal();};})();</script>`;
}
