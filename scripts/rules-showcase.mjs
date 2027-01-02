#!/usr/bin/env node
// Model-Native Game Rules Browser generator for Agent FRC.
// Exports (or reads) agent-frc/rules-model@1 JSON and renders docs/rules/index.html
// using the shared Pit Control Deck UI Kit. Zero PDF embedding/bundling.
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {
  extractGameRuntimeArg,
  resolveGameRuntime,
  resolveKernelCliPython,
  withPythonImportHint,
} from './game-runtime.mjs';
import {installSeasonPacks, runKernelPythonWithAutoSeason} from './prepare-game-runtime.mjs';
import {
  BRAND_ICON,
  BRAND_MARK,
  esc,
  inlineThemeFonts,
  PIT_BASE_CSS,
  PIT_PHASE_SWITCHER_CSS,
  PIT_PILLS_CSS,
  renderPhaseSwitcherHtml,
  renderPhaseSwitcherScript,
  renderPill,
} from './ui/pit-deck-kit.mjs';

export const RULES_MODEL_SCHEMA = 'agent-frc/rules-model@1';
const PY_EXPORT = fileURLToPath(new URL('./rules-model-export.py', import.meta.url));

const RULES_CSS = `
.rm-hero{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:14px 24px;margin:.2rem 0 1rem}
.rm-hero-meta{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.rm-stat-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid var(--line);border-radius:4px;background:var(--card);font:600 .78rem var(--mono);color:var(--navy)}
.rm-stat-chip strong{color:var(--ink)}
.rm-docs-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:10px;margin:0 0 1.15rem}
.rm-doc-card{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--navy);border-radius:4px;padding:10px 13px;display:flex;flex-direction:column;gap:5px}
.rm-doc-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.rm-doc-title{font:700 .96rem var(--body);color:var(--navy);line-height:1.25}
.rm-doc-meta{display:flex;flex-wrap:wrap;gap:4px 10px;font:500 .74rem var(--mono);color:var(--muted)}
.rm-sha{font:500 .7rem var(--mono);color:#2c4259;background:#edf3f8;border:1px solid #d1dde7;border-radius:3px;padding:1px 5px;word-break:break-all}
.rm-pdf-link{display:inline-flex;align-items:center;gap:4px;font:700 .78rem var(--body);color:var(--blue);text-decoration:none}
.rm-pdf-link:hover{text-decoration:underline;color:#0e3d91}
.rm-console{position:sticky;top:0;z-index:35;margin:0 calc(clamp(14px,3vw,40px) * -1) 1.25rem;background:rgba(15,36,71,.96);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border-bottom:1px solid var(--line);box-shadow:0 8px 20px rgba(9,24,51,.14)}
.rm-search-row{max-width:78rem;margin:0 auto;padding:9px clamp(14px,3vw,40px);display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
.rm-search-wrap{position:relative;flex:1 1 260px;min-width:190px;display:flex;align-items:center}
.rm-search-input{width:100%;padding:7px 66px 7px 12px;border-radius:4px;border:1px solid rgba(255,255,255,.28);background:rgba(255,255,255,.12);color:#fff;font:500 .9rem var(--body);outline:none;transition:background .12s ease,border-color .12s ease}
.rm-search-input::placeholder{color:#b8cde2}
.rm-search-input:focus{background:rgba(255,255,255,.18);border-color:var(--accent);box-shadow:0 0 0 2px rgba(255,140,66,.35)}
.rm-search-kbd{position:absolute;right:8px;padding:1px 6px;border-radius:3px;border:1px solid rgba(255,255,255,.32);background:rgba(9,24,51,.5);color:#cfe0f2;font:600 .68rem var(--mono);pointer-events:none}
.rm-search-clear{position:absolute;right:8px;padding:2px 7px;border-radius:3px;border:1px solid rgba(255,255,255,.32);background:rgba(255,255,255,.16);color:#fff;font:600 .7rem var(--mono);cursor:pointer}
.rm-search-clear[hidden]{display:none}
.rm-search-count{font:600 .76rem var(--mono);color:#c8dcef;white-space:nowrap}
.rm-tabs{max-width:78rem;margin:0 auto;padding:0 clamp(14px,3vw,40px);background:#e8eff6;border-top:1px solid rgba(255,255,255,.1);display:flex;align-items:center;gap:4px;overflow-x:auto;scrollbar-width:thin}
.rm-tab{display:inline-flex;align-items:center;gap:6px;padding:9px 13px;border:0;border-bottom:3px solid transparent;background:transparent;color:#223a57;font:700 .84rem var(--body);cursor:pointer;white-space:nowrap;transition:background .12s ease,border-color .12s ease,color .12s ease}
.rm-tab:hover{background:#dce7f2;color:var(--navy)}
.rm-tab:focus-visible{outline:2px solid var(--blue);outline-offset:-2px}
.rm-tab[aria-selected="true"]{color:var(--navy);border-bottom-color:var(--accent);background:#f7fafc}
.rm-tab-badge{display:inline-block;padding:1px 6px;border-radius:999px;background:#cfdde9;color:#1b3554;font:700 .68rem var(--mono);font-variant-numeric:tabular-nums}
.rm-tab[aria-selected="true"] .rm-tab-badge{background:var(--navy);color:#fff}
.rm-panel[hidden]{display:none!important}
.rm-group{margin:1.35rem 0}
.rm-group:first-child{margin-top:.2rem}
.rm-group-head{display:flex;justify-content:space-between;align-items:baseline;gap:10px;border-bottom:2px solid var(--line);padding-bottom:4px;margin-bottom:10px}
.rm-group-head h2{margin:0;font-size:1.38rem;color:var(--navy)}
.rm-group-count{font:600 .74rem var(--mono);color:var(--muted)}
.rm-card-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,460px),1fr));gap:11px}
.rm-card{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--blue);border-radius:4px;padding:12px 14px;display:flex;flex-direction:column;gap:8px;scroll-margin-top:130px;transition:box-shadow .16s ease,border-color .16s ease}
.rm-card[data-kind="limit"]{border-left-color:#1850b5}
.rm-card[data-kind="requirement"]{border-left-color:#0f2447}
.rm-card[data-kind="penalty"],.rm-card[data-kind="cost-on-rules"],.rm-card[data-kind="adds-up"]{border-left-color:#b43a24}
.rm-card[data-kind="award"],.rm-card[data-kind="achievement"]{border-left-color:#0e6245}
.rm-card[data-kind="gap"],.rm-card[data-kind="dispute"],.rm-card[data-kind="not-stated"]{border-left-color:#b06214}
.rm-card[data-kind="piece"],.rm-card[data-kind="supply"],.rm-card[data-kind="route"],.rm-card[data-kind="dimension"],.rm-card[data-kind="thing"],.rm-card[data-kind="zone"],.rm-card[data-kind="store"]{border-left-color:#3b6b94}
.rm-card[hidden]{display:none!important}
.rm-card.is-targeted{border-color:var(--accent);border-left-color:var(--accent);box-shadow:0 0 0 3px rgba(255,140,66,.35),0 8px 24px rgba(15,36,71,.12);animation:rmPulse 1.4s ease-out}
@keyframes rmPulse{0%{background:#fff3e6}100%{background:var(--card)}}
.rm-card-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.rm-card-id-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.rm-id{font:700 .76rem var(--mono);color:var(--navy);background:#eaf1f7;border:1px solid #cbd9e6;border-radius:3px;padding:1px 6px;text-decoration:none}
.rm-id:hover{background:#dce8f3;border-color:var(--blue)}
.rm-card-title{margin:3px 0 0;font:700 1.06rem var(--body);color:var(--ink);line-height:1.28}
.rm-kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:6px 12px;margin:0;padding:7px 9px;background:#f7fafc;border:1px solid #e1ebf2;border-radius:3px}
.rm-kv>div{min-width:0}
.rm-kv dt{font:700 .64rem var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.rm-kv dd{margin:1px 0 0;font:500 .84rem var(--body);color:var(--ink);word-break:break-word}
.rm-list-block{font-size:.86rem;line-height:1.42;color:var(--ink)}
.rm-list-block strong{font:700 .72rem var(--mono);text-transform:uppercase;letter-spacing:.04em;color:var(--navy);margin-right:4px}
.rm-xrefs{display:flex;flex-wrap:wrap;align-items:center;gap:5px;font-size:.78rem}
.rm-xref-label{font:700 .66rem var(--mono);text-transform:uppercase;color:var(--muted)}
.rm-xref-chip{display:inline-flex;align-items:center;padding:1px 6px;border-radius:3px;border:1px solid #c7d6e2;background:#f2f6f9;color:var(--blue);font:600 .71rem var(--mono);text-decoration:none}
.rm-xref-chip:hover{background:#e4eef8;border-color:var(--blue)}
.rm-quote-drawer{border-top:1px solid #e2ecf3;padding-top:6px}
.rm-quote-drawer>summary{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;cursor:pointer;list-style:none;font:600 .76rem var(--mono);color:#214164;user-select:none}
.rm-quote-drawer>summary::-webkit-details-marker{display:none}
.rm-quote-drawer>summary:hover{color:var(--blue)}
.rm-quote-body{margin-top:7px;display:grid;gap:8px}
.rm-source-item{background:#f7fafc;border:1px solid #d5e2ec;border-left:3px solid #6c88a4;border-radius:3px;padding:8px 10px}
.rm-source-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:6px 10px;margin-bottom:4px;font:600 .74rem var(--mono);color:var(--navy)}
.rm-source-quote{margin:0;padding:6px 9px;border-left:2px solid #b5c8d9;background:#fff;font:400 .85rem/1.45 var(--body);color:#1f334a;white-space:pre-wrap}
.rm-clock-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-bottom:14px}
.rm-overview-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px}
.rm-kpi{background:var(--card);border:1px solid var(--line);border-radius:4px;padding:10px 12px}
.rm-kpi dt{font:700 .66rem var(--mono);text-transform:uppercase;color:var(--muted)}
.rm-kpi dd{margin:2px 0 0;font:700 1.25rem var(--display);color:var(--navy)}
.rm-empty{padding:18px;border:1px dashed var(--line);border-radius:4px;background:#f7fafc;color:var(--muted);text-align:center;font-size:.92rem}
.rm-empty[hidden]{display:none}
.rm-footer{margin-top:2rem;padding-top:1rem;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;font:500 .78rem var(--mono);color:var(--muted)}
.rm-footer a{color:var(--navy);font-weight:700;text-decoration:none}
.rm-footer a:hover{text-decoration:underline}
@media (max-width:720px){.rm-console{margin:0 -14px 1rem}.rm-search-row,.rm-tabs{padding-left:14px;padding-right:14px}.rm-card-grid{grid-template-columns:1fr}}
@media (prefers-reduced-motion:reduce){.rm-tab,.rm-card,.rm-search-input{transition:none}.rm-card.is-targeted{animation:none}}
`;

const TABS = [
  {id: 'overview', label: 'Overview & Clock'},
  {id: 'scoring', label: 'Scoring & RPs'},
  {id: 'limits', label: 'Robot Limits'},
  {id: 'match', label: 'Match Rules & Fouls'},
  {id: 'field', label: 'Field & Pieces'},
  {id: 'open', label: 'Open Notes'},
];

function isSafeHttpUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function pdfButtonHtml(src) {
  const url = src?.pdfUrl;
  if (!isSafeHttpUrl(url)) return '';
  const hasPage = Number.isInteger(src?.page) && src.page >= 1;
  const label = hasPage ? `Open Official PDF (p. ${src.page}) ↗` : 'Open Official PDF ↗';
  return `<a class="rm-pdf-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
}

function renderSourcesDrawer(citeIds, sourcesMap) {
  const list = (Array.isArray(citeIds) ? citeIds : []).map(id => sourcesMap[id]).filter(Boolean);
  if (!list.length) return '';
  const firstPdf = list.find(s => isSafeHttpUrl(s.pdfUrl));
  const summaryKeys = list.map(s => s.key || s.id).join(', ');
  const pageHint = list.length === 1 && Number.isInteger(list[0].page) ? ` · p. ${list[0].page}` : '';
  const citeAttr = list.map(s => s.id).join(',');
  return `<details class="rm-quote-drawer" data-cites="${esc(citeAttr)}">
    <summary><span>▸ Sources (${list.length}): ${esc(summaryKeys)}${esc(pageHint)}</span>${firstPdf ? pdfButtonHtml(firstPdf) : ''}</summary>
    <div class="rm-quote-body" data-hydrated="0"></div>
  </details>`;
}

function renderCrossRefs(crossRefs) {
  const usedBy = Array.isArray(crossRefs?.usedBy) ? crossRefs.usedBy : [];
  if (!usedBy.length) return '';
  const shown = usedBy.slice(0, 8);
  const more = usedBy.length - shown.length;
  return `<div class="rm-xrefs">
    <span class="rm-xref-label">Used by</span>
    ${shown.map(u => `<a class="rm-xref-chip" href="#${esc(encodeURIComponent(u.id))}" data-jump-rule="${esc(u.id)}" title="${esc(`${u.label} (${u.field})`)}">${esc(u.id)}</a>`).join('')}
    ${more > 0 ? `<span class="muted">+${more} more</span>` : ''}
  </div>`;
}

function formatRefValue(v) {
  if (!v) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'object' && v.label) return v.id ? `${v.label} (${v.id})` : v.label;
  return null;
}

function renderRuleCard(item, {tabId, kindLabel, kv = [], lists = [], sourcesMap = {}, tone = 'flat'}) {
  const id = String(item.id || '');
  const kvPairs = kv.filter(([, val]) => val !== null && val !== undefined && String(val).trim() !== '');
  const listRows = lists.filter(([, val]) => Array.isArray(val) ? val.length > 0 : Boolean(val && String(val).trim()));
  const citeIds = (item.crossRefs?.cites || []).filter(cid => Boolean(sourcesMap[cid]));
  const searchTokens = [
    id,
    item.label,
    kindLabel,
    ...kvPairs.map(([, v]) => String(v)),
    ...listRows.map(([, v]) => Array.isArray(v) ? v.join(' ') : String(v)),
    ...citeIds.map(cid => {
      const s = sourcesMap[cid];
      return s ? `${s.key} ${s.label}` : cid;
    }),
  ].join(' ').toLowerCase();

  return `<article class="rm-card" id="${esc(id)}" data-rule-id="${esc(id)}" data-tab="${esc(tabId)}" data-kind="${esc(item.type || 'rule')}" data-cites="${esc(citeIds.join(','))}" data-search="${esc(searchTokens)}">
    <div class="rm-card-head">
      <div>
        <div class="rm-card-id-row">
          <a class="rm-id" href="#${esc(encodeURIComponent(id))}">${esc(id)}</a>
          ${renderPill(kindLabel, tone)}
        </div>
        <h3 class="rm-card-title">${esc(item.label || id)}</h3>
      </div>
    </div>
    ${kvPairs.length ? `<dl class="rm-kv">${kvPairs.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
    ${listRows.map(([k, v]) => `<div class="rm-list-block"><strong>${esc(k)}:</strong> ${esc(Array.isArray(v) ? v.join('; ') : v)}</div>`).join('')}
    ${renderCrossRefs(item.crossRefs)}
    ${renderSourcesDrawer(item.crossRefs?.cites, sourcesMap)}
  </article>`;
}

function renderGroup(groupId, heading, cards) {
  if (!cards.length) return '';
  return `<section class="rm-group" data-group="${esc(groupId)}">
    <div class="rm-group-head">
      <h2>${esc(heading)}</h2>
      <span class="rm-group-count" data-group-count="${esc(groupId)}">${cards.length}</span>
    </div>
    <div class="rm-card-grid">${cards.join('\n')}</div>
  </section>`;
}

function renderDocumentsStrip(docs) {
  if (!docs.length) return '';
  return `<section class="rm-docs-strip" aria-label="Official source documents">
    ${docs.map(d => {
      const shaShort = d.sha256 ? `${d.sha256.slice(0, 12)}…${d.sha256.slice(-8)}` : null;
      const openLink = isSafeHttpUrl(d.location)
        ? `<a class="rm-pdf-link" href="${esc(d.location)}" target="_blank" rel="noopener noreferrer">${d.isPdfUrl ? 'Open Official PDF ↗' : 'Open Official Source ↗'}</a>`
        : (d.location ? `<span class="rm-doc-meta"><code>${esc(d.location)}</code></span>` : '');
      return `<article class="rm-doc-card">
        <div class="rm-doc-head">
          <div class="rm-doc-title">${esc(d.label || d.id)}</div>
          ${renderPill(d.kind || 'Document', 'flat')}
        </div>
        <div class="rm-doc-meta">
          <span>Edition: <strong>${esc(d.version || 'not stated')}</strong></span>
          ${d.issued ? `<span>Issued: <strong>${esc(d.issued)}</strong></span>` : ''}
        </div>
        ${shaShort ? `<div><span class="rm-sha" title="SHA-256: ${esc(d.sha256)}">SHA-256 ${esc(shaShort)}</span></div>` : ''}
        ${openLink ? `<div>${openLink}</div>` : ''}
      </article>`;
    }).join('\n')}
  </section>`;
}

function renderRulesBrowserClientScript(sourcesMap = {}) {
  const compactSources = {};
  for (const [sid, s] of Object.entries(sourcesMap || {})) {
    if (!s || typeof s !== 'object') continue;
    compactSources[sid] = {
      key: s.key || sid,
      kind: s.kind || '',
      doc: s.documentLabel ? `${s.documentLabel}${s.documentVersion ? ` (${s.documentVersion})` : ''}` : '',
      page: Number.isInteger(s.page) && s.page >= 1 ? s.page : null,
      cov: s.coverage || '',
      quote: s.quote || '',
      pdf: isSafeHttpUrl(s.pdfUrl) ? s.pdfUrl : null,
    };
  }
  const sourcesJson = JSON.stringify(compactSources).replace(/<\/script/gi, '<\\/script');
  return `<script type="application/json" id="rm-sources-data">${sourcesJson}</script>
  <script>(function(){
  var SOURCES={};
  try{SOURCES=JSON.parse((document.getElementById('rm-sources-data')||{}).textContent||'{}');}catch(_e){}
  var sourceQuoteCache={};
  Object.keys(SOURCES).forEach(function(k){sourceQuoteCache[k]=String(SOURCES[k].quote||'').toLowerCase();});
  function escHtml(v){return String(v||'').replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function hydrateDrawer(drawer){
    var body=drawer.querySelector('.rm-quote-body');
    if(!body||body.getAttribute('data-hydrated')==='1')return;
    var cites=(drawer.getAttribute('data-cites')||'').split(',').filter(Boolean);
    var html=cites.map(function(cid){
      var s=SOURCES[cid];
      if(!s)return '';
      var meta=[s.kind,s.doc,s.page?('p. '+s.page):null,s.cov?('Coverage: '+s.cov):null].filter(Boolean).join(' · ');
      var pdfBtn=s.pdf?'<a class="rm-pdf-link" href="'+escHtml(s.pdf)+'" target="_blank" rel="noopener noreferrer">'+(s.page?('Open Official PDF (p. '+s.page+') ↗'):'Open Official PDF ↗')+'</a>':'';
      return '<div class="rm-source-item"><div class="rm-source-head"><span>'+escHtml(s.key)+(meta?' — '+escHtml(meta):'')+'</span>'+pdfBtn+'</div><blockquote class="rm-source-quote">'+escHtml(s.quote)+'</blockquote></div>';
    }).join('');
    body.innerHTML=html;
    body.setAttribute('data-hydrated','1');
  }
  document.addEventListener('toggle',function(ev){
    var d=ev.target;
    if(d&&d.classList&&d.classList.contains('rm-quote-drawer')&&d.open)hydrateDrawer(d);
  },true);
  var input=document.getElementById('rm-search');
  var clearBtn=document.getElementById('rm-search-clear');
  var kbd=document.getElementById('rm-search-kbd');
  var countEl=document.getElementById('rm-search-count');
  var tabs=Array.prototype.slice.call(document.querySelectorAll('.rm-tab[data-tab-target]'));
  var panels=Array.prototype.slice.call(document.querySelectorAll('.rm-panel[data-panel]'));
  var cards=Array.prototype.slice.call(document.querySelectorAll('.rm-card[data-rule-id]'));
  var groups=Array.prototype.slice.call(document.querySelectorAll('.rm-group[data-group]'));
  var activeTab=tabs[0]?tabs[0].getAttribute('data-tab-target'):'overview';

  function activateTab(tabId,opts){
    opts=opts||{};
    if(!tabs.some(function(t){return t.getAttribute('data-tab-target')===tabId;}))return;
    activeTab=tabId;
    tabs.forEach(function(t){
      var on=t.getAttribute('data-tab-target')===tabId;
      t.setAttribute('aria-selected',on?'true':'false');
      t.setAttribute('tabindex',on?'0':'-1');
    });
    panels.forEach(function(p){
      p.hidden=(p.getAttribute('data-panel')!==tabId);
    });
    if(opts.scrollTop)window.scrollTo({top:0,behavior:'auto'});
  }

  function applyFilter(query,opts){
    opts=opts||{};
    var q=String(query||'').trim().toLowerCase();
    var terms=q?q.split(/\\s+/).filter(Boolean):[];
    if(clearBtn)clearBtn.hidden=!q;
    if(kbd)kbd.hidden=Boolean(q);
    var tabCounts={};
    tabs.forEach(function(t){tabCounts[t.getAttribute('data-tab-target')]=0;});
    var totalShown=0;
    cards.forEach(function(c){
      var hay=c.getAttribute('data-search')||'';
      var citeHay=null;
      var hit=!terms.length||terms.every(function(term){
        if(hay.indexOf(term)!==-1)return true;
        if(citeHay===null){
          var cites=(c.getAttribute('data-cites')||'').split(',').filter(Boolean);
          citeHay=cites.map(function(cid){return sourceQuoteCache[cid]||'';}).join(' ');
        }
        return citeHay.indexOf(term)!==-1;
      });
      c.hidden=!hit;
      if(hit){
        totalShown++;
        var tid=c.getAttribute('data-tab');
        if(tid in tabCounts)tabCounts[tid]++;
      }
    });
    groups.forEach(function(g){
      var visible=g.querySelectorAll('.rm-card:not([hidden])').length;
      g.hidden=(visible===0);
      var cnt=g.querySelector('[data-group-count]');
      if(cnt)cnt.textContent=String(visible);
    });
    panels.forEach(function(p){
      var emp=p.querySelector('.rm-empty');
      if(emp){
        var vis=p.querySelectorAll('.rm-card:not([hidden])').length;
        emp.hidden=!(terms.length>0&&vis===0);
      }
    });
    tabs.forEach(function(t){
      var tid=t.getAttribute('data-tab-target');
      var badge=t.querySelector('.rm-tab-badge');
      if(badge)badge.textContent=String(tabCounts[tid]||0);
    });
    if(countEl){
      countEl.textContent=q?(totalShown+' match'+(totalShown===1?'':'es')+' of '+cards.length):(cards.length+' entries');
    }
    if(opts.syncUrl!==false){
      try{
        var url=new URL(window.location.href);
        if(q)url.searchParams.set('q',query.trim());
        else url.searchParams.delete('q');
        history.replaceState(null,'',url.pathname+url.search+url.hash);
      }catch(_e){}
    }
  }

  function jumpToHash(rawHash){
    var targetId=decodeURIComponent(String(rawHash||'').replace(/^#/,'')).trim();
    if(!targetId)return false;
    var el=cards.find(function(c){return c.getAttribute('data-rule-id')===targetId;});
    if(!el)return false;
    if(el.hidden&&input){
      input.value='';
      applyFilter('',{syncUrl:true});
    }
    var tid=el.getAttribute('data-tab');
    if(tid)activateTab(tid);
    cards.forEach(function(c){c.classList.remove('is-targeted');});
    el.classList.add('is-targeted');
    requestAnimationFrame(function(){
      el.scrollIntoView({behavior:'smooth',block:'center'});
    });
    return true;
  }

  tabs.forEach(function(t,idx){
    t.addEventListener('click',function(){
      activateTab(t.getAttribute('data-tab-target'));
    });
    t.addEventListener('keydown',function(ev){
      var next=null;
      if(ev.key==='ArrowRight')next=(idx+1)%tabs.length;
      else if(ev.key==='ArrowLeft')next=(idx-1+tabs.length)%tabs.length;
      else if(ev.key==='Home')next=0;
      else if(ev.key==='End')next=tabs.length-1;
      if(next!=null){
        ev.preventDefault();
        tabs[next].focus();
        activateTab(tabs[next].getAttribute('data-tab-target'));
      }
    });
  });

  if(input){
    input.addEventListener('input',function(){applyFilter(input.value);});
    input.addEventListener('keydown',function(ev){
      if(ev.key==='Escape'){
        input.value='';
        applyFilter('');
        input.blur();
      }
    });
  }
  if(clearBtn){
    clearBtn.addEventListener('click',function(){
      if(input){input.value='';input.focus();}
      applyFilter('');
    });
  }

  document.addEventListener('keydown',function(ev){
    if(ev.key==='/'&&!ev.ctrlKey&&!ev.metaKey&&!ev.altKey){
      var tag=(ev.target&&ev.target.tagName||'').toLowerCase();
      if(tag!=='input'&&tag!=='textarea'&&tag!=='select'){
        ev.preventDefault();
        if(input)input.focus();
      }
    }
  });

  document.addEventListener('click',function(ev){
    var jump=ev.target&&ev.target.closest?ev.target.closest('a[data-jump-rule], a.rm-id'):null;
    if(!jump)return;
    var href=jump.getAttribute('href')||'';
    if(href.charAt(0)==='#'){
      ev.preventDefault();
      try{history.replaceState(null,'',window.location.pathname+window.location.search+href);}catch(_e){}
      jumpToHash(href);
    }
  });

  window.addEventListener('hashchange',function(){jumpToHash(window.location.hash);});

  try{
    var params=new URLSearchParams(window.location.search);
    var initQ=params.get('q')||'';
    if(input&&initQ)input.value=initQ;
    applyFilter(initQ,{syncUrl:false});
  }catch(_e){applyFilter('',{syncUrl:false});}

  if(!jumpToHash(window.location.hash)){
    activateTab(activeTab);
  }
})();</script>`;
}

export function renderRulesShowcaseHtml(model, {title = null, modelJsonHref = './rules-model.json'} = {}) {
  const game = model?.game || {};
  const docs = Array.isArray(model?.documents) ? model.documents : [];
  const sources = model?.sources && typeof model.sources === 'object' ? model.sources : {};
  const clock = Array.isArray(model?.clock) ? model.clock : [];
  const scoring = model?.scoring || {};
  const field = model?.fieldAndPieces || {};
  const startRules = Array.isArray(model?.inspectionAndStartRules) ? model.inspectionAndStartRules : [];
  const matchRules = model?.matchRulesAndPenalties || {};
  const openItems = model?.openItems || {};

  const gameTitle = title || `${game.name || model?.season || 'Game Rules'} — Rules Reference`;

  // Tab 1: Overview & Clock
  const clockCards = clock.map(p => renderRuleCard(p, {
    tabId: 'overview',
    kindLabel: p.kind || 'Period',
    tone: 'tweak',
    kv: [['Start', p.start], ['End', p.end], ['Control', p.control]],
    sourcesMap: sources,
  }));
  const overviewKpis = [
    ['Match end', game.matchEnd || '—'],
    ['Alliances', game.alliances || '—'],
    ['Robots / alliance', game.robotsPerAlliance || '—'],
    ['Momentary under', game.momentaryUnder || '—'],
    ['Continuous over', game.continuousOver || '—'],
    ['Source docs', String(docs.length)],
  ].map(([k, v]) => `<div class="rm-kpi"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');

  // Tab 2: Scoring & RPs
  const awardCards = (scoring.awards || []).map(a => renderRuleCard(a, {
    tabId: 'scoring',
    kindLabel: 'Award',
    tone: 'approved',
    kv: [
      ['Value', a.value],
      ['Achievement', formatRefValue(a.achievement)],
      ['During', (a.during || []).join(', ')],
      ['Assessed', a.assessed],
      ['Levels', (a.levels || []).join(', ')],
      ['Credit event', a.creditEvent],
    ],
    lists: [['Each beyond', a.eachBeyond]],
    sourcesMap: sources,
  }));
  const achCards = (scoring.achievements || []).map(a => renderRuleCard(a, {
    tabId: 'scoring',
    kindLabel: 'Achievement',
    tone: 'approved',
    kv: [['Actor', a.actor], ['Term', a.term]],
    lists: [['Test', a.test]],
    sourcesMap: sources,
  }));
  const capCards = (scoring.caps || []).map(c => renderRuleCard(c, {
    tabId: 'scoring',
    kindLabel: c.type === 'adds-up' ? 'Escalation' : (c.type === 'exclusive' ? 'Exclusive' : 'Cost rule'),
    tone: 'exploratory',
    kv: [
      ['Count', c.count],
      ['Penalty', formatRefValue(c.penalty)],
      ['Becomes', formatRefValue(c.becomes)],
      ['Per', c.per],
      ['Levels', (c.levels || []).join(', ')],
    ],
    lists: [
      ['Applies to', (c.rules || []).map(formatRefValue).filter(Boolean)],
      ['Consequences', c.consequences],
    ],
    sourcesMap: sources,
  }));

  // Tab 3: Robot Limits (inspection & match start)
  const formatLimitReq = (item, tabId) => item.type === 'limit'
    ? renderRuleCard(item, {
        tabId,
        kindLabel: 'Limit',
        tone: 'tweak',
        kv: [
          ['Actor', formatRefValue(item.actor)],
          ['When', (item.when || []).join(', ')],
          ['Measure', item.measure],
          ['Bounds', item.bounds?.text],
          ['Basis', item.basis],
          ['Per', (item.per || []).join(', ')],
          ['Judged by', item.judgedBy],
        ],
        lists: [
          ['Conditions', item.conditions],
          ['Excludes', item.excludes],
          ['Or meets', item.orMeets],
          ['Allowance', item.allowance],
          ['Consequences', item.consequences],
        ],
        sourcesMap: sources,
      })
    : renderRuleCard(item, {
        tabId,
        kindLabel: 'Requirement',
        tone: 'flat',
        kv: [
          ['Actor', formatRefValue(item.actor)],
          ['When', (item.when || []).join(', ')],
          ['Must', item.must],
          ['Judged by', item.judgedBy],
        ],
        lists: [
          ['Among', item.among],
          ['Involves', item.involves],
          ['Demands', item.demands],
          ['Conditions', item.conditions],
          ['Excludes', item.excludes],
          ['Allowance', item.allowance],
          ['Consequences', item.consequences],
        ],
        sourcesMap: sources,
      });

  const startCards = startRules.map(r => formatLimitReq(r, 'limits'));

  // Tab 4: Match Rules & Fouls
  const matchLimitCards = (matchRules.limits || []).map(r => formatLimitReq(r, 'match'));
  const matchReqCards = (matchRules.requirements || []).map(r => formatLimitReq(r, 'match'));
  const penaltyCards = (matchRules.penalties || []).map(p => renderRuleCard(p, {
    tabId: 'match',
    kindLabel: 'Penalty',
    tone: 'stale',
    kv: [
      ['Effect', p.effect],
      ['Points to opponent', p.pointsToOpponent],
      ['Points deducted', p.pointsDeducted],
    ],
    sourcesMap: sources,
  }));

  // Tab 5: Field & Pieces
  const pieceCards = (field.pieces || []).map(p => renderRuleCard(p, {
    tabId: 'field', kindLabel: 'Piece', tone: 'tweak',
    kv: [['Shape', p.shape], ['Firmness', p.firmness], ['Belongs', p.belongs]], sourcesMap: sources,
  }));
  const supplyCards = (field.supplies || []).map(s => renderRuleCard(s, {
    tabId: 'field', kindLabel: 'Supply', tone: 'tweak',
    kv: [['Piece', formatRefValue(s.piece)], ['At', formatRefValue(s.at)], ['Whose', s.whose], ['Count', s.bounds?.text], ['Chosen', s.chosen]],
    lists: [['Share of', (s.shareOf || []).map(formatRefValue).filter(Boolean)]], sourcesMap: sources,
  }));
  const routeCards = (field.routes || []).map(r => renderRuleCard(r, {
    tabId: 'field', kindLabel: 'Route', tone: 'tweak',
    kv: [['From', r.fromPlace], ['To', r.toPlace], ['Moved by', formatRefValue(r.movedBy)], ['During', (r.during || []).join(', ')], ['Takes', r.takes]],
    lists: [['Pieces', (r.pieces || []).map(formatRefValue).filter(Boolean)], ['Through', r.through]], sourcesMap: sources,
  }));
  const dimCards = (field.dimensions || []).map(d => renderRuleCard(d, {
    tabId: 'field', kindLabel: 'Dimension', tone: 'flat',
    kv: [['Of', formatRefValue(d.of)], ['Measure', d.measure], ['Value', d.value?.text], ['Reference', d.reference]], sourcesMap: sources,
  }));
  const thingCards = (field.things || []).map(t => renderRuleCard(t, {
    tabId: 'field', kindLabel: 'Thing', tone: 'flat',
    kv: [['Kind', t.kind], ['Belongs', t.belongs], ['Copies', t.copies], ['Part of', formatRefValue(t.partOf)]],
    lists: [['Roles', t.roles]], sourcesMap: sources,
  }));
  const zoneCards = (field.zones || []).map(z => renderRuleCard(z, {
    tabId: 'field', kindLabel: 'Zone', tone: 'flat',
    kv: [['Form', z.form], ['Belongs', z.belongs], ['Copies', z.copies], ['Top', z.top], ['Tape', z.tape], ['Part of', formatRefValue(z.partOf)]], sourcesMap: sources,
  }));
  const storeCards = (field.stores || []).map(st => renderRuleCard(st, {
    tabId: 'field', kindLabel: 'Store', tone: 'flat',
    kv: [['Holder', formatRefValue(st.holder)], ['Most', st.most]],
    lists: [['Fills', (st.fills || []).map(formatRefValue).filter(Boolean)], ['Used by', (st.usedBy || []).map(formatRefValue).filter(Boolean)]], sourcesMap: sources,
  }));

  // Tab 6: Open Notes
  const notStatedCards = (openItems.notStated || []).map(n => renderRuleCard(n, {
    tabId: 'open', kindLabel: 'Not stated', tone: 'exploratory',
    kv: [['Role', n.role], ['Measure', n.measure], ['Stage', n.stage], ['Piece', formatRefValue(n.piece)]],
    lists: [['Reason', n.reason]], sourcesMap: sources,
  }));
  const gapCards = (openItems.gaps || []).map(g => renderRuleCard(g, {
    tabId: 'open', kindLabel: 'Gap', tone: 'exploratory',
    lists: [['Missing', g.missing], ['Touches', (g.touches || []).map(formatRefValue).filter(Boolean)]], sourcesMap: sources,
  }));
  const disputeCards = (openItems.disputes || []).map(d => renderRuleCard(d, {
    tabId: 'open', kindLabel: 'Dispute', tone: 'stale',
    kv: [['About', formatRefValue(d.about)], ['Field', d.fieldName], ['Followed', formatRefValue(d.followed)], ['Overruled', formatRefValue(d.overruled)], ['Treatment', d.treatment]],
    lists: [['Overruled says', d.overruledSays], ['Overruled value', d.overruledValue]], sourcesMap: sources,
  }));

  const tabCounts = {
    overview: clockCards.length,
    scoring: awardCards.length + achCards.length + capCards.length,
    limits: startCards.length,
    match: matchLimitCards.length + matchReqCards.length + penaltyCards.length,
    field: pieceCards.length + supplyCards.length + routeCards.length + dimCards.length + thingCards.length + zoneCards.length + storeCards.length,
    open: notStatedCards.length + gapCards.length + disputeCards.length,
  };
  const totalEntries = Object.values(tabCounts).reduce((a, b) => a + b, 0);

  const switcherHtml = renderPhaseSwitcherHtml({
    activePhase: 'rules',
    phases: [
      {id: 'rules', label: 'Game Rules', href: 'rules/index.html', version: game.year ? String(game.year) : null, status: 'effective', statusLabel: 'OFFICIAL'},
    ],
    basePath: '../',
  });
  const switcherScript = renderPhaseSwitcherScript({activePhase: 'rules', phasesUrl: '../phases.json'});

  const tabsHtml = TABS.map((t, idx) => `<button type="button" role="tab" class="rm-tab" id="rm-tab-${t.id}" aria-controls="rm-panel-${t.id}" aria-selected="${idx === 0 ? 'true' : 'false'}" tabindex="${idx === 0 ? '0' : '-1'}" data-tab-target="${t.id}"><span>${esc(t.label)}</span><span class="rm-tab-badge">${tabCounts[t.id]}</span></button>`).join('');

  const panelWrap = (id, body, idx) => `<section class="rm-panel" id="rm-panel-${id}" role="tabpanel" aria-labelledby="rm-tab-${id}" data-panel="${id}"${idx === 0 ? '' : ' hidden'}>
    ${body}
    <p class="rm-empty" hidden>No entries in ${esc(TABS[idx].label)} match your search.</p>
  </section>`;

  const panelsHtml = [
    panelWrap('overview', `<dl class="rm-overview-grid">${overviewKpis}</dl>${renderGroup('clock', 'Match Clock & Periods', clockCards) || '<p class="rm-empty">No clock periods recorded.</p>'}`, 0),
    panelWrap('scoring', [
      renderGroup('awards', 'Awards', awardCards),
      renderGroup('achievements', 'Achievements', achCards),
      renderGroup('caps', 'Caps, Exclusivity & Escalations', capCards),
    ].filter(Boolean).join('\n') || '<p class="rm-empty">No scoring entries recorded.</p>', 1),
    panelWrap('limits', renderGroup('inspection-start', 'Inspection & Match-Start Rules', startCards) || '<p class="rm-empty">No inspection or match-start rules recorded.</p>', 2),
    panelWrap('match', [
      renderGroup('penalties', 'Penalties', penaltyCards),
      renderGroup('match-limits', 'In-Match Limits', matchLimitCards),
      renderGroup('match-requirements', 'In-Match Requirements', matchReqCards),
    ].filter(Boolean).join('\n') || '<p class="rm-empty">No match rules or penalties recorded.</p>', 3),
    panelWrap('field', [
      renderGroup('pieces', 'Game Pieces', pieceCards),
      renderGroup('supplies', 'Supplies', supplyCards),
      renderGroup('routes', 'Routes', routeCards),
      renderGroup('dimensions', 'Dimensions', dimCards),
      renderGroup('things', 'Field Things', thingCards),
      renderGroup('zones', 'Zones', zoneCards),
      renderGroup('stores', 'Stores', storeCards),
    ].filter(Boolean).join('\n') || '<p class="rm-empty">No field or piece entries recorded.</p>', 4),
    panelWrap('open', [
      renderGroup('disputes', 'Disputes & Readings', disputeCards),
      renderGroup('gaps', 'Model Gaps', gapCards),
      renderGroup('not-stated', 'Not Stated in Source', notStatedCards),
    ].filter(Boolean).join('\n') || '<p class="rm-empty">No open notes recorded.</p>', 5),
  ].join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#0f2447">
  ${BRAND_ICON}
  <title>${esc(gameTitle)} · Agent FRC</title>
  <style>${inlineThemeFonts()}${PIT_BASE_CSS}${PIT_PILLS_CSS}${PIT_PHASE_SWITCHER_CSS}${RULES_CSS}</style>
</head>
<body>
  <header class="site-header">
    <div class="site-bar">
      <a class="site-brand" href="../index.html">${BRAND_MARK}Agent FRC</a>
      <div class="site-bar-right">
        <span class="site-context">Pit Control Deck · Game Rules Browser</span>
        <a class="site-top-link" href="${esc(modelJsonHref)}">rules-model.json</a>
      </div>
    </div>
    ${switcherHtml}
  </header>
  <main>
    <div class="rm-hero">
      <div>
        <p class="eyebrow">Model-Native Official Rules Reference</p>
        <h1>${esc(gameTitle)}</h1>
        <p class="lead" style="margin-bottom:0">Searchable structured rules exported directly from the native game model, with verbatim source quotes and outbound official PDF page links. No PDFs are embedded or redistributed here.</p>
      </div>
      <div class="rm-hero-meta">
        ${game.year ? `<span class="rm-stat-chip">Season <strong>${esc(game.year)}</strong></span>` : ''}
        <span class="rm-stat-chip">Entries <strong>${totalEntries}</strong></span>
        <span class="rm-stat-chip">Sources <strong>${Object.keys(sources).length}</strong></span>
      </div>
    </div>
    ${renderDocumentsStrip(docs)}
    <div class="rm-console" role="region" aria-label="Search and section navigation">
      <div class="rm-search-row">
        <div class="rm-search-wrap">
          <input id="rm-search" class="rm-search-input" type="search" placeholder="Search rules, IDs, dimensions, quotes…" aria-label="Search rules">
          <span id="rm-search-kbd" class="rm-search-kbd" aria-hidden="true">/</span>
          <button id="rm-search-clear" class="rm-search-clear" type="button" hidden>Clear</button>
        </div>
        <span id="rm-search-count" class="rm-search-count">${totalEntries} entries</span>
      </div>
      <div class="rm-tabs" role="tablist" aria-label="Rules sections">${tabsHtml}</div>
    </div>
    ${panelsHtml}
    <footer class="rm-footer">
      <span>Agent FRC · Model-Native Game Rules Browser (${RULES_MODEL_SCHEMA})</span>
      <a href="${esc(modelJsonHref)}">Download structured JSON (${esc(modelJsonHref)})</a>
    </footer>
  </main>
  ${switcherScript}
  ${renderRulesBrowserClientScript(sources)}
</body>
</html>
`;
}

export function buildRulesShowcase({
  modelFile = null,
  season = null,
  fromKickoff = null,
  snapshot = null,
  outDir = 'docs/rules',
  gameRuntime = null,
  title = null,
  python = null,
  env = process.env,
  cwd = process.cwd(),
  spawn = spawnSync,
  runtimeResolver = resolveGameRuntime,
  installer = installSeasonPacks,
} = {}) {
  const outAbs = path.resolve(cwd, outDir);
  mkdirSync(outAbs, {recursive: true});
  const modelOutPath = path.join(outAbs, 'rules-model.json');

  let model;
  if (modelFile) {
    const srcAbs = path.resolve(cwd, modelFile);
    model = JSON.parse(readFileSync(srcAbs, 'utf8').replace(/^\uFEFF/, ''));
    if (path.resolve(srcAbs) !== modelOutPath) {
      writeFileSync(modelOutPath, JSON.stringify(model, null, 2) + '\n', 'utf8');
    }
  } else {
    const pyArgs = [];
    if (snapshot) pyArgs.push('--snapshot', path.resolve(cwd, snapshot));
    else if (fromKickoff) pyArgs.push('--from-kickoff', path.resolve(cwd, fromKickoff));
    else if (season) pyArgs.push('--season', String(season));
    else throw Error('Supply --model FILE, --season ID, --from-kickoff FILE, or --snapshot FILE.');
    pyArgs.push('--out', modelOutPath);

    const exe = resolveKernelCliPython({python, gameRuntime, env, runtimeResolver});
    const res = withPythonImportHint(
      runKernelPythonWithAutoSeason({
        exe,
        scriptPath: PY_EXPORT,
        forwardedArgs: pyArgs,
        gameRuntime,
        env,
        cwd,
        spawn,
        runtimeResolver,
        installer,
        allowAutoInstall: !python && !snapshot,
      }),
      exe,
    );
    if (res.status !== 0 || res.error) {
      throw Error(`rules-model-export.py failed: ${String(res.stderr || res.error?.message || res.stdout || `exit ${res.status}`).trim()}`);
    }
    model = JSON.parse(readFileSync(modelOutPath, 'utf8').replace(/^\uFEFF/, ''));
  }

  if (model?.schema !== RULES_MODEL_SCHEMA) {
    throw Error(`Expected ${RULES_MODEL_SCHEMA}, got ${JSON.stringify(model?.schema ?? null)}.`);
  }

  const indexPath = path.join(outAbs, 'index.html');
  writeFileSync(indexPath, renderRulesShowcaseHtml(model, {title, modelJsonHref: './rules-model.json'}), 'utf8');
  return {
    outDir: outAbs,
    indexPath,
    modelPath: modelOutPath,
    season: model.season ?? model.game?.year ?? null,
    counts: model.counts ?? {},
  };
}

function parseArgs(argv) {
  const {gameRuntime, forwardedArgs} = extractGameRuntimeArg(argv);
  const opts = {gameRuntime: gameRuntime ?? null};
  for (let i = 0; i < forwardedArgs.length; i++) {
    const a = forwardedArgs[i];
    if (a === '--help' || a === '-h') return {help: true};
    if (a === '--model') opts.modelFile = forwardedArgs[++i];
    else if (a === '--season') opts.season = forwardedArgs[++i];
    else if (a === '--from-kickoff') opts.fromKickoff = forwardedArgs[++i];
    else if (a === '--snapshot') opts.snapshot = forwardedArgs[++i];
    else if (a === '--out') opts.outDir = forwardedArgs[++i];
    else if (a === '--title') opts.title = forwardedArgs[++i];
    else throw Error(`Unknown argument: ${a}`);
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const usage = 'Usage: node scripts/rules-showcase.mjs [--season ID | --from-kickoff FILE | --snapshot FILE | --model FILE] [--out docs/rules] [--game-runtime DIR] [--title TEXT]';
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(usage);
      process.exitCode = 0;
    } else {
      const res = buildRulesShowcase(opts);
      console.log(JSON.stringify(res, null, 2));
    }
  } catch (error) {
    console.error('rules-showcase: ' + error.message);
    process.exitCode = 2;
  }
}
