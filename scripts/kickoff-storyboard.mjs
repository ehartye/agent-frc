// Progressive Living Showcase Storyboard renderer for Agent FRC Kickoff Checkpoints (CP1 -> CP4).
// Reads kickoff/*.json artifacts, verifies SHA-256 upstream pointers directly on read, renders
// accessible inline SVG sensitivity curves with deterministic knee callouts, and stamps clean
// data-checkpoint / data-param attributes for future interactive controls.
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const num = (n, digits = 1) => Number.isFinite(Number(n)) ? String(Number(Number(n).toFixed(digits))) : '—';
const shortHash = h => (typeof h === 'string' && h.length >= 8 ? h.slice(0, 8) : '');

export const STORYBOARD_STYLE = `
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
.cp-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:3px;font:700 .71rem var(--mono);letter-spacing:.04em;text-transform:uppercase;border:1px solid transparent}
.cp-pill--approved{background:var(--good-bg);color:var(--good);border-color:#96ccb4}
.cp-pill--exploratory{background:#fae3ce;color:#8a4018;border-color:#d79b68}
.cp-pill--stale{background:#fbe1dc;color:#932917;border-color:#d98b7c}
.cp-pill--next{background:#fff0e0;color:#8a4018;border-color:#e8a870}
.cp-pill--upcoming{background:#edf2f5;color:var(--muted);border-color:#d0dce2}
.cp-pill--tweak{background:#eaf2fb;color:var(--blue);border-color:#9fc0e6}
.cp-pill--flat{background:#edf2f5;color:#3d5163;border-color:#c2d0da}
.cp-engine-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:3px;font:700 .68rem var(--mono);letter-spacing:.03em;white-space:nowrap;border:1px solid transparent;cursor:help}
.cp-engine-pill--kinematic{background:#eaf2fb;color:#14407a;border-color:#9fc0e6}
.cp-engine-pill--physics3d{background:#e7f6ee;color:#0f5132;border-color:#8bc7a8}
.cp-foul-badges{display:flex;flex-wrap:wrap;gap:4px;margin-top:3px}
.cp-foul-badge{display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border-radius:3px;font:700 .68rem var(--mono);white-space:nowrap;border:1px solid #d79b68;background:#fae3ce;color:#8a4018}
.cp-foul-badge--focal{border-color:#d98b7c;background:#fbe1dc;color:#932917}
.cp-foul-badge--off-focal{border-color:#d79b68;background:#fae3ce;color:#8a4018}
.cp-supply-box{background:#f3f7fa;border:1px solid #cddbe3;border-left:4px solid var(--blue);padding:11px 14px;border-radius:4px;margin:.7rem 0 1.2rem}
.cp-supply-box h3{font-size:1.02rem;margin:0 0 6px}
.cp-supply-list{margin:0;padding-left:1.15rem;display:grid;gap:4px;font-size:.88rem}
.cp-group-head{margin:1.35rem 0 .6rem;font-size:1.22rem;color:var(--navy);border-bottom:1px solid #dbe5ea;padding-bottom:4px}
.cp-route-bar{display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px;padding:4px 8px;border-radius:3px;background:#eef5fc;color:var(--navy);font:600 .78rem var(--mono);border:1px solid #c9ddf2}
.cp-design-q{margin:0;padding:7px 10px;background:#f7fafc;border-left:3px solid var(--blue);font-size:.85rem;color:var(--ink)}
.cp-anim-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:4px}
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
.cp-sketch-canvas{flex:1 1 auto;width:100%;min-height:0;display:block;cursor:grab;background:radial-gradient(circle at 50% 40%,#172a46 0%,#0c1728 100%)}
.cp-sketch-canvas:active{cursor:grabbing}
.cp-sketch-footer{flex:0 0 auto;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 16px;padding:10px 16px;background:#10223b;border-top:1px solid rgba(255,255,255,.14);color:#e5eef7;font-size:.86rem}
.cp-sketch-steps{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.cp-sketch-step{padding:3px 9px;border-radius:3px;font:600 .76rem var(--mono);background:rgba(255,255,255,.08);color:#a9bfd6;border:1px solid transparent}
.cp-sketch-step.active{background:var(--orange);color:var(--ink);border-color:var(--orange)}
.cp-sketch-scrub{display:flex;align-items:center;gap:10px;min-width:210px}
.cp-sketch-scrub input[type="range"]{width:160px;accent-color:var(--orange)}
.cp-sketch-tag{display:inline-block;padding:2px 7px;border-radius:3px;font:600 .7rem var(--mono);background:rgba(255,178,130,.18);color:var(--orange);border:1px solid rgba(255,178,130,.45);letter-spacing:.04em}
.cp-hash{font:500 .72rem var(--mono);color:var(--muted);background:#f0f5f8;padding:1px 5px;border-radius:3px}
.cp-section{margin:.5rem 0 2.4rem;padding-top:.5rem;border-top:0}
.cp-section-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:10px 16px;margin-bottom:.8rem}
.cp-section-head h2{margin:0}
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
.cp-rationale{background:#f1f6f9;border-left:4px solid var(--navy);padding:10px 14px;margin:.6rem 0 1rem;font-size:.94rem}
.cp-rationale strong{color:var(--navy)}
.cp-stale-alert{background:#fbe1dc;border-left:4px solid #b3261e;color:#7a1f12;padding:9px 13px;margin:.6rem 0 1rem;font-size:.9rem}
.cp-strip{display:flex;flex-wrap:wrap;gap:8px 16px;padding:9px 13px;background:var(--card);border:1px solid var(--line);border-radius:4px;margin:.6rem 0 1rem;font:500 .84rem var(--mono);color:var(--ink)}
.cp-strip span{display:inline-flex;gap:5px;align-items:baseline}
.cp-strip b{color:var(--navy);font-weight:700}
.cp-motion-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr));gap:14px}
.cp-motion-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--blue);padding:13px 15px;display:flex;flex-direction:column;gap:8px}
.cp-motion-card[data-disposition="analyze"]{border-top-color:var(--good)}
.cp-motion-card[data-disposition="defer"]{border-top-color:#c96d27}
.cp-motion-card[data-disposition="exclude"]{border-top-color:#8a99a8;opacity:.82}
.cp-card-top{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
.cp-tags{display:flex;flex-wrap:wrap;gap:5px}
.cp-tag{display:inline-block;padding:2px 6px;border-radius:3px;font:600 .71rem var(--mono);background:#edf3f7;color:var(--navy);border:1px solid #d0dde4}
.cp-kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:6px 10px;padding:7px 0;border-top:1px solid #e4ecef;border-bottom:1px solid #e4ecef;font-variant-numeric:tabular-nums}
.cp-kv div{display:flex;flex-direction:column}
.cp-kv dt{font:600 .66rem var(--mono);color:var(--muted);text-transform:uppercase}
.cp-kv dd{margin:2px 0 0;font:700 .92rem var(--mono);color:var(--ink)}
.cp-study-block{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--navy);padding:15px 16px;margin-bottom:16px}
.cp-curve-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr));gap:14px;margin:.8rem 0}
.cp-curve-card{background:#fbfdfd;border:1px solid #d5e2e7;border-radius:4px;padding:10px 12px;display:flex;flex-direction:column;gap:6px}
.cp-curve-svg{width:100%;height:auto;display:block;overflow:visible}
.cp-curve-caption{display:flex;flex-wrap:wrap;gap:6px 12px;font:500 .76rem var(--mono);color:var(--muted)}
.cp-curve-caption strong{color:var(--ink)}
.cp-dr-list{margin:.5rem 0 0;padding-left:1.2rem;display:flex;flex-direction:column;gap:4px;font-size:.92rem}
.cp-combo-block{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--orange);padding:15px 16px;margin:1.2rem 0 1.4rem}
.cp-combo-scroll{overflow-x:auto;margin-top:.65rem}
.cp-combo-table{width:100%;border-collapse:collapse;font-size:.88rem}
.cp-combo-table th,.cp-combo-table td{padding:9px 10px;border-bottom:1px solid #e4ecef;text-align:left;vertical-align:top}
.cp-combo-table th{background:#edf3f7;font:700 .72rem var(--mono);text-transform:uppercase;color:var(--navy)}
.cp-combo-table td.n,.cp-combo-table th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.cp-sched-list{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px}
.cp-sched-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:3px;font:500 .71rem var(--mono);background:#f3f7fa;border:1px solid #d0dde4;color:var(--ink)}
.cp-sched-chip b{color:var(--navy)}
.cp-tbar{display:flex;width:100%;min-width:150px;height:12px;border-radius:3px;overflow:hidden;background:#e4ecef;margin-bottom:4px}
.cp-tbar-seg{display:block;height:100%}
.cp-tbar-seg--travel{background:#194fb0}
.cp-tbar-seg--acquire{background:#0f766e}
.cp-tbar-seg--deliver{background:#d97706}
.cp-tbar-seg--wait{background:#b91c1c}
.cp-tbar-seg--endgame{background:#6d28d9}
.cp-tbar-seg--idle{background:#94a3b8}
.cp-tbar-legend{display:flex;flex-wrap:wrap;gap:6px 12px;margin-top:.45rem;font:500 .72rem var(--mono);color:var(--muted)}
.cp-tbar-legend span{display:inline-flex;align-items:center;gap:5px}
.cp-tbar-legend i{display:inline-block;width:9px;height:9px;border-radius:2px}
.cp-archetype-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr));gap:14px;margin-top:.8rem}
.cp-archetype-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--blue);padding:14px 15px;display:flex;flex-direction:column;gap:9px}
.cp-meta-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;margin:.8rem 0 1.2rem}
.cp-meta-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--navy);padding:13px 15px;min-width:0}
.cp-diag-chips{display:flex;flex-wrap:wrap;gap:4px;font-variant-numeric:tabular-nums}
.cp-diag-chips .cp-tag{font-size:.69rem;padding:1px 6px;white-space:nowrap}
.cp-meta-replays{margin-top:10px;padding-top:10px;border-top:1px solid #d5e0e6;display:grid;gap:8px}
.cp-meta-replay-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:9px 11px;border:1px solid #c9d8e2;border-radius:4px;background:#f4f8fb;font-variant-numeric:tabular-nums}
.cp-meta-replay-meta{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1 1 260px}
.cp-meta-replay-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}
.cp-meta-replay-note{font:600 .8rem var(--mono);color:var(--muted);font-variant-numeric:tabular-nums}
.cp-role-card{background:#eef7f2;border:1px solid #96ccb4;border-left:5px solid var(--good);padding:14px 16px;margin:1rem 0 1.3rem}
.cp-role-card.exploratory{background:#fdf3e9;border-color:#d79b68;border-left-color:#c96d27}
.cp-role-card.stale{background:#fff5f4;border-color:#d98b7c;border-left-color:#b3261e}
.cp-pool-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,310px),1fr));gap:14px;margin-top:.8rem}
.cp-pool-card{background:var(--card);border:1px solid var(--line);border-top:4px solid var(--navy);padding:14px 15px;display:flex;flex-direction:column;gap:9px}
.cp-tradeoffs{display:grid;grid-template-columns:1fr;gap:7px;margin-top:2px}
.cp-tradeoff{padding:7px 10px;border-radius:4px;font-size:.88rem;line-height:1.4}
.cp-tradeoff--bets{background:#eef7f2;border-left:3px solid var(--good)}
.cp-tradeoff--gives{background:#fdf3e9;border-left:3px solid #c96d27}
.cp-tradeoff b{display:block;font:700 .7rem var(--mono);text-transform:uppercase;letter-spacing:.06em;margin-bottom:2px}
.cp-tradeoff--bets b{color:var(--good)}
.cp-tradeoff--gives b{color:#8a4018}
`;

function readJsonWithHash(filePath) {
  if (!filePath) return null;
  const abs = path.resolve(filePath);
  if (!existsSync(abs)) return null;
  const raw = readFileSync(abs);
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const doc = JSON.parse(raw.toString('utf8'));
  return {file: abs, sha256, doc};
}

function discoverFile(explicitFile, kickoffDir, candidates) {
  if (explicitFile) return explicitFile;
  if (!kickoffDir) return null;
  const base = path.resolve(kickoffDir);
  for (const name of candidates) {
    const full = path.join(base, name);
    if (existsSync(full)) return full;
  }
  return null;
}

function extractActorWho(doc) {
  if (!doc || typeof doc !== 'object') return '';
  if (typeof doc.actor?.who === 'string' && doc.actor.who.trim()) return doc.actor.who.trim();
  if (typeof doc.recordedBy === 'string' && doc.recordedBy.trim()) return doc.recordedBy.trim();
  if (typeof doc.selectedBy === 'string' && doc.selectedBy.trim()) return doc.selectedBy.trim();
  return '';
}

function isExploratoryDoc(doc) {
  if (!doc || typeof doc !== 'object') return false;
  const st = String(doc.status || '').toLowerCase();
  if (st === 'exploratory' || st === 'provisional') return true;
  if (String(doc.actor?.kind || '').toLowerCase() === 'agent-exploratory') return true;
  if (String(doc.checkpointStatus || '').toLowerCase() === 'exploratory') return true;
  return false;
}

function checkUpstreamHash(refObj, actualEntry, label) {
  if (!refObj || typeof refObj !== 'object' || !refObj.sha256) return null;
  const expected = String(refObj.sha256).trim().toLowerCase();
  if (!expected) return null;
  if (!actualEntry) {
    return `${label} hash (${shortHash(expected)}) cannot be verified because ${label} file is missing`;
  }
  const actual = String(actualEntry.sha256 || '').trim().toLowerCase();
  if (actual !== expected) {
    return `${label} changed (${shortHash(expected)} -> ${shortHash(actual)})`;
  }
  return null;
}

const NON_APPROVED_DRAFT_STATES = new Set(['draft', 'pending', 'in-progress', 'in-review', 'unapproved', 'needs-review']);

function isDraftDoc(doc) {
  if (!doc || typeof doc !== 'object') return false;
  const raw = String(doc.status ?? doc.approvalStatus ?? doc.state ?? '').trim().toLowerCase();
  if (NON_APPROVED_DRAFT_STATES.has(raw)) return true;
  if (doc.approved === false) return true;
  return false;
}

const PHASE_GUIDE_COPY = {
  cp1: {
    objectives: [
      'Inventory every legal scoring, banking/ferrying, endgame, and midfield traversal motion from the rules and classify each as <strong>Analyze</strong> (sweep in CP2), <strong>Defer</strong> (keep as alliance context), or <strong>Exclude</strong>.',
    ],
    considerations: [
      'Closed-loop round-trip distance (pickup → route → release → return), low-ceiling vs. ramp envelope limits, active scoring windows, and finite field stock vs. human-player feed cadence.',
    ],
    explore: [
      'Watch each <strong>Rough-Cut Sketch</strong> to spot long deadhead legs or wall bottlenecks; compare short local circuits against full-court routes; check which motions can share one intake or release face.',
    ],
  },
  cp2: {
    objectives: [
      'Identify <strong>diminishing-returns knees</strong> across speed, capacity, intake cadence, and release rate; evaluate whole-match 1-robot routine combinations; and approve a diverse simulation archetype roster for 6-robot alliance play.',
    ],
    considerations: [
      'Noise bands (<code>±SE</code> — avoid over-building on flat-within-noise curves), active bottleneck shifts at each knee (travel vs. acquisition vs. window wait), Tier-1 kinematic screens vs. Tier-2 3D physics confirmation, and co-packaging realism.',
    ],
    explore: [
      'Drag the <strong>curve scrubbers</strong> below and past each knee to see marginal point gains; inspect <strong>Routine Combinations</strong> match-clock split bars for hidden wait time; test <code>Snap to Knee</code> and driver-tier tweaks on archetype cards.',
    ],
  },
  cp3: {
    objectives: [
      'Test 3-robot alliance ecosystems across driver pressures (<strong>CP3a</strong>) to commit to a primary <strong>Match Role</strong> (and fallback), then pre-screen 4–7 feasible whole-robot <strong>Candidate Concepts</strong> (<strong>CP3b</strong>) tailored to that role.',
    ],
    considerations: [
      '<strong>Settled</strong> vs. <strong>Unsettled</strong> alliance leaders (<code>±SE</code> across veteran, rookie, and defensive pressures), lane/stock de-confliction with partners, <code>concept:check</code> mass/envelope/power feasibility, and explicit <strong>Bets On / Gives Up</strong> tradeoffs.',
    ],
    explore: [
      'Compare leaderboard shifts between <strong>veteran</strong> and <strong>rookie</strong> pressures; watch <strong>CP3a replays</strong> to see how traffic or defense affects fragile roles; span distinct geometric/storage architectures across your CP3b candidate pool instead of cloning one design.',
    ],
  },
  cp4: {
    objectives: [
      'Evaluate pre-screened candidates head-to-head across matched 6-robot contexts, 3D solo baselines, and targeted opportunity studies, then record the <strong>Selected Concept</strong> and accepted premises for Preliminary Design CAD.',
    ],
    considerations: [
      '<strong>Mean margin</strong> vs. <strong>worst-context floor</strong> (partner/counter fragility), 3D solo expected-vs-actual physics audit (path smoothness, pitch stability, climb docking), Ranking Point reliability, and focal vs. off-focal match fouls.',
    ],
    explore: [
      'Watch <strong>consequential 3D replays</strong> for the leader and close runners-up on median and worst seeds; inspect <strong>Opportunity Studies</strong> and break-even ranges to see what assumption flip changes the winner; review accepted premises before starting 3D CAD blockout.',
    ],
  },
};

export function renderPhaseGuideDrawer(phaseId) {
  const key = String(phaseId || '').trim().toLowerCase();
  const copy = PHASE_GUIDE_COPY[key];
  if (!copy) return '';
  const listHtml = items => items.map(item => `<li>${item}</li>`).join('');
  return `<details class="cp-about-phase" data-about-phase="${esc(key)}">
      <summary class="cp-about-summary">
        <span class="cp-about-tag">PHASE GUIDE</span>
        <span class="cp-about-title">About this phase</span>
        <span class="cp-about-sub">Objectives, engineering considerations &amp; things to explore</span>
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

function computeCheckpointBadge(entry, staleReasons = []) {
  if (!entry) {
    return {
      present: false,
      status: 'next-up',
      label: 'NEXT UP',
      who: '',
      sha256: null,
      stale: false,
      staleReasons: [],
    };
  }
  const who = extractActorWho(entry.doc);
  if (staleReasons.length > 0) {
    return {
      present: true,
      status: 'stale',
      label: 'STALE — NEEDS RE-CONFIRM',
      who,
      sha256: entry.sha256,
      stale: true,
      staleReasons,
    };
  }
  if (isExploratoryDoc(entry.doc)) {
    return {
      present: true,
      status: 'exploratory',
      label: who ? `EXPLORATORY · ${who}` : 'EXPLORATORY',
      who,
      sha256: entry.sha256,
      stale: false,
      staleReasons: [],
    };
  }
  if (isDraftDoc(entry.doc)) {
    return {
      present: true,
      status: 'next-up',
      label: 'AWAITING APPROVAL',
      who,
      sha256: entry.sha256,
      stale: false,
      staleReasons: [],
    };
  }
  return {
    present: true,
    status: 'approved',
    label: who ? `APPROVED · ${who}` : 'APPROVED',
    who,
    sha256: entry.sha256,
    stale: false,
    staleReasons: [],
  };
}

export function loadKickoffCheckpoints({
  kickoffDir = null,
  motionCatalogFile = null,
  motionScopeFile = null,
  motionNarrativesFile = null,
  archetypesFile = null,
  metaReportFile = null,
  roleSelectionFile = null,
  candidatePoolFile = null,
  selectionFile = null,
} = {}) {
  const catalogEntry = readJsonWithHash(discoverFile(motionCatalogFile, kickoffDir, ['motions-catalog.json', 'motion-catalog.json']));
  const scopeEntry = readJsonWithHash(discoverFile(motionScopeFile, kickoffDir, ['motion-scope.json']));
  const narrativesEntry = readJsonWithHash(discoverFile(motionNarrativesFile, kickoffDir, ['motion-narratives.json']));
  const archetypesEntry = readJsonWithHash(discoverFile(archetypesFile, kickoffDir, ['archetype-approval.json', 'archetypes.json']));
  const metaEntry = readJsonWithHash(discoverFile(metaReportFile, kickoffDir, ['meta-matrix.json', 'meta-report.json', 'meta-discovery.json']));
  const roleEntry = readJsonWithHash(discoverFile(roleSelectionFile, kickoffDir, ['role-selection.json']));
  const poolEntry = readJsonWithHash(discoverFile(candidatePoolFile, kickoffDir, ['candidate-pool.json']));
  const selectionEntry = readJsonWithHash(discoverFile(selectionFile, kickoffDir, ['concept-selection.json']));

  // Verify SHA-256 upstream pointers directly on read.
  const cp1Stale = [];
  if (scopeEntry) {
    const m = checkUpstreamHash(scopeEntry.doc.catalog, catalogEntry, 'motions-catalog.json');
    if (m) cp1Stale.push(m);
  }
  const cp1 = computeCheckpointBadge(scopeEntry, cp1Stale);

  const narrativesStale = [];
  if (narrativesEntry) {
    const m = checkUpstreamHash(narrativesEntry.doc.upstreamMotionScope, scopeEntry, 'motion-scope.json');
    if (m) narrativesStale.push(m);
    if (cp1.stale) narrativesStale.push('CP1 motion-scope.json is stale');
  }

  const cp2Stale = [];
  if (archetypesEntry) {
    const m1 = checkUpstreamHash(archetypesEntry.doc.upstreamMotionScope, scopeEntry, 'motion-scope.json');
    if (m1) cp2Stale.push(m1);
    const m2 = checkUpstreamHash(archetypesEntry.doc.motionNarratives, narrativesEntry, 'motion-narratives.json');
    if (m2) cp2Stale.push(m2);
    if (cp1.stale) cp2Stale.push('CP1 motion-scope.json is stale');
    if (narrativesStale.length > 0 && !m2) cp2Stale.push(...narrativesStale);
  }
  const cp2 = computeCheckpointBadge(archetypesEntry, cp2Stale);

  const cp3aStale = [];
  if (roleEntry) {
    const m = checkUpstreamHash(roleEntry.doc.upstreamArchetypeApproval, archetypesEntry, 'archetype-approval.json');
    if (m) cp3aStale.push(m);
    if (Array.isArray(roleEntry.doc.evidence)) {
      const roleDir = path.dirname(roleEntry.file);
      const roleRoot = path.dirname(roleDir);
      for (const ev of roleEntry.doc.evidence) {
        if (ev && typeof ev === 'object' && typeof ev.file === 'string' && typeof ev.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(ev.sha256)) {
          const candidates = path.isAbsolute(ev.file)
            ? [ev.file]
            : [path.resolve(roleDir, ev.file), path.resolve(roleRoot, ev.file)];
          const found = candidates.find(f => existsSync(f)) ?? null;
          const actualEntry = found ? readJsonWithHash(found) : null;
          const evErr = checkUpstreamHash(ev, actualEntry, path.basename(ev.file));
          if (evErr) cp3aStale.push(evErr);
        }
      }
    }
    if (cp2.stale) cp3aStale.push('CP2 archetype-approval.json is stale');
  }
  const cp3a = computeCheckpointBadge(roleEntry, cp3aStale);

  const cp3bStale = [];
  if (poolEntry) {
    const m = checkUpstreamHash(poolEntry.doc.upstreamRoleSelection, roleEntry, 'role-selection.json');
    if (m) cp3bStale.push(m);
    if (cp3a.stale) cp3bStale.push('CP3a role-selection.json is stale');
  }
  const cp3b = computeCheckpointBadge(poolEntry, cp3bStale);

  const cp4Stale = [];
  if (selectionEntry) {
    const m = checkUpstreamHash(selectionEntry.doc.upstreamCandidatePool, poolEntry, 'candidate-pool.json');
    if (m) cp4Stale.push(m);
    const resultsRef = selectionEntry.doc?.results;
    if (resultsRef && typeof resultsRef === 'object' && resultsRef.file && resultsRef.sha256) {
      const rel = String(resultsRef.file);
      const baseDir = kickoffDir ? path.resolve(kickoffDir) : path.dirname(selectionEntry.file);
      const projectRoot = path.dirname(baseDir);
      const candidates = path.isAbsolute(rel)
        ? [rel]
        : [path.resolve(projectRoot, rel), path.resolve(baseDir, rel)];
      const found = candidates.find(f => existsSync(f)) ?? null;
      const actualEntry = found ? readJsonWithHash(found) : null;
      const rErr = checkUpstreamHash(resultsRef, actualEntry, path.basename(rel));
      if (rErr) cp4Stale.push(rErr);
    }
    if (cp3b.stale) cp4Stale.push('CP3b candidate-pool.json is stale');
    else if (cp3a.stale) cp4Stale.push('CP3a role-selection.json is stale');
    else if (cp2.stale) cp4Stale.push('CP2 archetype-approval.json is stale');
    else if (cp1.stale) cp4Stale.push('CP1 motion-scope.json is stale');
  }
  const cp4 = computeCheckpointBadge(selectionEntry, cp4Stale);

  // Combine CP3a + CP3b into Step 3 of the 4-checkpoint progress bar.
  const cp3StaleReasons = [...cp3a.staleReasons, ...cp3b.staleReasons];
  let cp3Step;
  if (cp3StaleReasons.length > 0) {
    cp3Step = {
      status: 'stale',
      label: 'STALE — NEEDS RE-CONFIRM',
      sha256: cp3b.sha256 || cp3a.sha256,
      stale: true,
      staleReasons: cp3StaleReasons,
    };
  } else if (cp3a.present && cp3b.present && cp3a.status === 'approved' && cp3b.status === 'approved') {
    const who = cp3b.who || cp3a.who;
    cp3Step = {status: 'approved', label: who ? `APPROVED · ${who}` : 'APPROVED', sha256: cp3b.sha256, stale: false, staleReasons: []};
  } else if (cp3a.status === 'approved' && cp3b.status === 'exploratory') {
    cp3Step = {status: 'exploratory', label: '3A APPROVED · 3B EXPLORATORY', sha256: cp3b.sha256, stale: false, staleReasons: []};
  } else if (cp3a.status === 'approved' && (!cp3b.present || cp3b.status === 'next-up')) {
    cp3Step = {status: 'next-up', label: '3A APPROVED · 3B NEXT UP', sha256: cp3b.sha256 || cp3a.sha256, stale: false, staleReasons: []};
  } else if (cp3a.status === 'exploratory' && (!cp3b.present || cp3b.status === 'next-up')) {
    cp3Step = {status: 'exploratory', label: '3A EXPLORATORY · 3B NEXT UP', sha256: cp3b.sha256 || cp3a.sha256, stale: false, staleReasons: []};
  } else if (cp3a.present && cp3b.present && (cp3a.status === 'exploratory' || cp3b.status === 'exploratory')) {
    const who = cp3b.who || cp3a.who;
    cp3Step = {status: 'exploratory', label: who ? `EXPLORATORY · ${who}` : 'EXPLORATORY', sha256: cp3b.sha256, stale: false, staleReasons: []};
  } else if (cp3a.present || cp3b.present) {
    const active = cp3b.present ? cp3b : cp3a;
    if (active.status === 'exploratory') {
      cp3Step = {status: 'exploratory', label: active.label, sha256: active.sha256, stale: false, staleReasons: []};
    } else {
      cp3Step = {status: 'next-up', label: 'NEXT UP', sha256: active.sha256, stale: false, staleReasons: []};
    }
  } else {
    cp3Step = {status: 'next-up', label: 'NEXT UP', sha256: null, stale: false, staleReasons: []};
  }

  const steps = [
    {
      id: 'cp1',
      number: 1,
      title: '1. Robot Motions & Scope',
      href: '#cp1-motions',
      ...cp1,
      hasInputs: Boolean(catalogEntry),
    },
    {
      id: 'cp2',
      number: 2,
      title: '2. Motion Curves & Archetypes',
      href: '#cp2-archetypes',
      ...cp2,
      hasInputs: Boolean(narrativesEntry),
    },
    {
      id: 'cp3',
      number: 3,
      title: '3. Meta, Role & Candidate Pool',
      href: '#cp3-role-candidates',
      ...cp3Step,
      hasInputs: Boolean(metaEntry || cp3a.present),
      subHashes: [cp3a.sha256 ? `3a:${shortHash(cp3a.sha256)}` : null, cp3b.sha256 ? `3b:${shortHash(cp3b.sha256)}` : null].filter(Boolean),
    },
    {
      id: 'cp4',
      number: 4,
      title: '4. Tournament & Selection',
      href: '#candidates',
      ...cp4,
      hasInputs: false,
    },
  ];

  // Only the first unapproved checkpoint is active ("NEXT UP" / "ACTIVE · IN REVIEW"); later ones are "UPCOMING".
  let foundActive = false;
  for (const step of steps) {
    if (step.status === 'next-up') {
      if (!foundActive) {
        foundActive = true;
        if (step.label === 'NEXT UP') {
          step.label = step.hasInputs ? 'ACTIVE · IN REVIEW' : 'NEXT UP';
        }
      } else {
        step.status = 'upcoming';
        step.label = 'UPCOMING';
      }
    }
  }

  const hasAnyCheckpoints = Boolean(
    catalogEntry || scopeEntry || narrativesEntry || archetypesEntry || metaEntry || roleEntry || poolEntry,
  );

  return {
    hasAnyCheckpoints,
    motionCatalog: catalogEntry?.doc ?? null,
    motionScope: scopeEntry?.doc ?? null,
    motionNarratives: narrativesEntry?.doc ?? null,
    archetypes: archetypesEntry?.doc ?? null,
    metaReport: metaEntry?.doc ?? null,
    roleSelection: roleEntry?.doc ?? null,
    candidatePool: poolEntry?.doc ?? null,
    selection: selectionEntry?.doc ?? null,
    narrativesStaleReasons: narrativesStale,
    files: {
      motionCatalog: catalogEntry?.file ?? null,
      motionScope: scopeEntry?.file ?? null,
      motionNarratives: narrativesEntry?.file ?? null,
      archetypes: archetypesEntry?.file ?? null,
      metaReport: metaEntry?.file ?? null,
      roleSelection: roleEntry?.file ?? null,
      candidatePool: poolEntry?.file ?? null,
      selection: selectionEntry?.file ?? null,
    },
    hashes: {
      motionCatalog: catalogEntry?.sha256 ?? null,
      motionScope: scopeEntry?.sha256 ?? null,
      motionNarratives: narrativesEntry?.sha256 ?? null,
      archetypes: archetypesEntry?.sha256 ?? null,
      metaReport: metaEntry?.sha256 ?? null,
      roleSelection: roleEntry?.sha256 ?? null,
      candidatePool: poolEntry?.sha256 ?? null,
      selection: selectionEntry?.sha256 ?? null,
    },
    checkpoints: {cp1, cp2, cp3a, cp3b, cp4},
    steps,
  };
}

function pillClass(status) {
  if (status === 'approved') return 'cp-pill cp-pill--approved';
  if (status === 'exploratory') return 'cp-pill cp-pill--exploratory';
  if (status === 'stale') return 'cp-pill cp-pill--stale';
  if (status === 'upcoming') return 'cp-pill cp-pill--upcoming';
  return 'cp-pill cp-pill--next';
}

const ENGINE_META = {
  kinematic: {
    label: 'Kinematic · Solid-OBB',
    cls: 'cp-engine-pill cp-engine-pill--kinematic',
    tooltip: 'Cycle-clock screen (10 Hz 2D solid-OBB + piece conservation + native Referee); omits wheel slip, inertia, ramp pitch, and pushing — confirm cliffs in 3D',
  },
  physics3d: {
    label: '3D Physics · MuJoCo',
    cls: 'cp-engine-pill cp-engine-pill--physics3d',
    tooltip: '250 Hz 3D rigid-body & contact dynamics; omits battery sag, thermal derating, and worn-carpet calibration unless coupled',
  },
};

function renderEnginePill(mode) {
  const key = String(mode ?? 'kinematic').toLowerCase() === 'physics3d' ? 'physics3d' : 'kinematic';
  const meta = ENGINE_META[key];
  return `<span class="${meta.cls}" data-engine="${key}" title="${esc(meta.tooltip)}">${esc(meta.label)}</span>`;
}

export function renderCurveSvg(curve) {
  if (!curve || typeof curve !== 'object') return '';
  const rawPts = Array.isArray(curve.points)
    ? curve.points.filter(p => p && Number.isFinite(Number(p.value)) && Number.isFinite(Number(p.meanPts)))
    : [];
  const label = curve.label || curve.pointer || curve.id || 'Sensitivity curve';
  const unit = curve.unit ? String(curve.unit) : '';
  const paramKey = curve.pointer || curve.id || '';
  const engineKey = String(curve.mode ?? 'kinematic').toLowerCase() === 'physics3d' ? 'physics3d' : 'kinematic';
  const enginePillHtml = renderEnginePill(engineKey);
  const isFlat = curve.kneeStatus === 'flat_within_noise';

  if (rawPts.length === 0) {
    return `<figure class="cp-curve-card" style="margin:0" data-checkpoint="cp2" data-param="${esc(paramKey)}" data-engine="${engineKey}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <strong>${esc(label)}</strong>
        ${enginePillHtml}
      </div>
      <p class="muted" style="margin:0">No swept curve points recorded.</p>
    </figure>`;
  }

  const pts = [...rawPts].sort((a, b) => Number(a.value) - Number(b.value));
  const W = 440;
  const H = 205;
  const padL = 48;
  const padR = 20;
  const padT = 30;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xs = pts.map(p => Number(p.value));
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const xSpan = xMax > xMin ? xMax - xMin : 1;

  const yLows = pts.map(p => Number(p.meanPts) - Math.max(0, Number(p.sePts || 0)));
  const yHighs = pts.map(p => Number(p.meanPts) + Math.max(0, Number(p.sePts || 0)));
  const rawYMin = Math.min(...yLows);
  const rawYMax = Math.max(...yHighs);
  const yPad = Math.max((rawYMax - rawYMin) * 0.14, 1);
  const yMin = rawYMin - yPad;
  const yMax = rawYMax + yPad;
  const ySpan = yMax > yMin ? yMax - yMin : 1;

  const sx = v => padL + (xMax === xMin ? plotW / 2 : ((v - xMin) / xSpan) * plotW);
  const sy = v => padT + plotH - ((v - yMin) / ySpan) * plotH;

  const upperPoly = pts.map(p => `${sx(Number(p.value)).toFixed(1)},${sy(Number(p.meanPts) + Math.max(0, Number(p.sePts || 0))).toFixed(1)}`);
  const lowerPoly = [...pts].reverse().map(p => `${sx(Number(p.value)).toFixed(1)},${sy(Number(p.meanPts) - Math.max(0, Number(p.sePts || 0))).toFixed(1)}`);
  const bandPoints = [...upperPoly, ...lowerPoly].join(' ');
  const linePoints = pts.map(p => `${sx(Number(p.value)).toFixed(1)},${sy(Number(p.meanPts)).toFixed(1)}`).join(' ');

  const kneeVal = Number.isFinite(Number(curve.kneeValue))
    ? Number(curve.kneeValue)
    : (Number.isInteger(curve.kneeIndex) && rawPts[curve.kneeIndex] ? Number(rawPts[curve.kneeIndex].value) : null);
  const kneePt = kneeVal != null
    ? pts.reduce((best, p) => (!best || Math.abs(Number(p.value) - kneeVal) < Math.abs(Number(best.value) - kneeVal) ? p : best), null)
    : null;

  let kneeSvg = '';
  if (isFlat) {
    const pillText = 'Flat within noise (±SE)';
    const pillW = 166;
    const pillX = padL + (plotW - pillW) / 2;
    const pillY = 5;
    kneeSvg = `
      <rect x="${pillX.toFixed(1)}" y="${pillY}" width="${pillW.toFixed(1)}" height="19" rx="3" fill="#edf2f5" stroke="#9eb1c0" stroke-width="1" />
      <text x="${(pillX + pillW / 2).toFixed(1)}" y="${pillY + 13}" text-anchor="middle" fill="#3d5163" font-size="10.5" font-weight="700" font-family="IBM Plex Mono,ui-monospace,Consolas,monospace">${esc(pillText)}</text>
    `;
  } else if (kneeVal != null && kneePt) {
    const kx = sx(kneeVal);
    const ky = sy(Number(kneePt.meanPts));
    const pillText = `Knee: ${num(kneeVal, 2)}${unit ? ' ' + unit : ''}`;
    const pillW = Math.min(180, Math.max(82, pillText.length * 6.8 + 16));
    const pillX = Math.max(padL, Math.min(W - padR - pillW, kx - pillW / 2));
    const pillY = 5;
    kneeSvg = `
      <line x1="${kx.toFixed(1)}" y1="${padT}" x2="${kx.toFixed(1)}" y2="${(padT + plotH).toFixed(1)}" stroke="#c96d27" stroke-width="1.8" stroke-dasharray="5 4" data-knee-line="true" />
      <circle cx="${kx.toFixed(1)}" cy="${ky.toFixed(1)}" r="5.5" fill="#ffb282" stroke="#142f63" stroke-width="2" />
      <rect x="${pillX.toFixed(1)}" y="${pillY}" width="${pillW.toFixed(1)}" height="19" rx="3" fill="#142f63" />
      <text x="${(pillX + pillW / 2).toFixed(1)}" y="${pillY + 13}" text-anchor="middle" fill="#ffffff" font-size="10.5" font-weight="700" font-family="IBM Plex Mono,ui-monospace,Consolas,monospace">${esc(pillText)}</text>
    `;
  }

  const gridYs = [0, 0.5, 1].map(t => {
    const val = yMin + t * ySpan;
    const py = sy(val);
    return `<line x1="${padL}" y1="${py.toFixed(1)}" x2="${W - padR}" y2="${py.toFixed(1)}" stroke="#dde7ec" stroke-width="1" />
      <text x="${padL - 6}" y="${(py + 3.5).toFixed(1)}" text-anchor="end" fill="#516677" font-size="10" font-family="IBM Plex Mono,ui-monospace,Consolas,monospace">${esc(num(val, 0))}</text>`;
  }).join('');

  const xTicks = (pts.length <= 5 ? pts : [pts[0], pts[Math.floor(pts.length / 2)], pts[pts.length - 1]]).map(p => {
    const px = sx(Number(p.value));
    return `<text x="${px.toFixed(1)}" y="${H - 15}" text-anchor="middle" fill="#516677" font-size="10" font-family="IBM Plex Mono,ui-monospace,Consolas,monospace">${esc(num(p.value, 2))}</text>`;
  }).join('');

  const dotsSvg = pts.map(p => {
    const cx = sx(Number(p.value)).toFixed(1);
    const cy = sy(Number(p.meanPts)).toFixed(1);
    const se = Number(p.sePts || 0);
    return `<circle cx="${cx}" cy="${cy}" r="3.4" fill="#194fb0" stroke="#ffffff" stroke-width="1.2"><title>${esc(`${num(p.value, 2)}${unit ? ' ' + unit : ''}: ${num(p.meanPts)} pts${se > 0 ? ` ± ${num(se)}` : ''}`)}</title></circle>`;
  }).join('');

  const gainToKnee = Number.isFinite(Number(curve.gainToKneePts)) ? `+${num(curve.gainToKneePts)} pts to knee` : '';
  const marginalBeyond = Number.isFinite(Number(curve.marginalGainBeyondKneePts))
    ? `+${num(curve.marginalGainBeyondKneePts)} pts beyond knee`
    : '';
  const bottleneck = curve.dominantBottleneckAtKnee
    ? `Bottleneck at knee: ${curve.dominantBottleneckAtKnee}${Number.isFinite(Number(curve.dominantBottleneckShare)) ? ` (${Math.round(Number(curve.dominantBottleneckShare) * 100)}%)` : ''}`
    : '';
  const descText = [label, kneeVal != null ? `Knee at ${num(kneeVal, 2)} ${unit}`.trim() : '', marginalBeyond, bottleneck].filter(Boolean).join('. ');
  const curvePayload = {
    id: curve.id || '',
    pointer: paramKey,
    label,
    unit,
    kneeValue: kneeVal,
    betterDirection: curve.betterDirection || 'higher',
    plot: {W, H, padL, padR, padT, padB, xMin, xMax, yMin, yMax},
    points: pts.map(p => ({
      value: Number(p.value),
      meanPts: Number(p.meanPts),
      sePts: Math.max(0, Number(p.sePts || 0)),
    })),
  };

  return `<figure class="cp-curve-card" style="margin:0" data-checkpoint="cp2" data-curve-id="${esc(curve.id || '')}" data-param="${esc(paramKey)}" data-engine="${engineKey}" data-knee-status="${isFlat ? 'flat_within_noise' : 'resolved'}" data-curve-points="${esc(JSON.stringify(curvePayload))}">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
      <strong style="font-size:.95rem;color:var(--navy)">${esc(label)}</strong>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
        ${enginePillHtml}
        <code class="cp-hash">${esc(paramKey || curve.id || '')}</code>
      </div>
    </div>
    <svg class="cp-curve-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(descText)}">
      <title>${esc(label)}</title>
      <desc>${esc(descText)}</desc>
      <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#ffffff" stroke="#d0dde4" stroke-width="1" />
      ${gridYs}
      <polygon points="${bandPoints}" fill="#194fb0" fill-opacity="0.16" />
      <polyline points="${linePoints}" fill="none" stroke="#194fb0" stroke-width="2.2" stroke-linejoin="round" />
      ${dotsSvg}
      ${kneeSvg}
      ${xTicks}
      <text x="${padL + plotW / 2}" y="${H - 2}" text-anchor="middle" fill="#182e49" font-size="10.5" font-weight="600" font-family="Source Sans 3,Segoe UI,sans-serif">${esc(unit ? `${label} (${unit})` : label)}</text>
      <text x="13" y="${padT + plotH / 2}" text-anchor="middle" fill="#182e49" font-size="10.5" font-weight="600" font-family="Source Sans 3,Segoe UI,sans-serif" transform="rotate(-90 13 ${padT + plotH / 2})">Mean pts (±SE)</text>
    </svg>
    <figcaption class="cp-curve-caption">
      ${isFlat ? '<span class="cp-pill cp-pill--flat">Flat within noise (±SE)</span>' : ''}
      ${!isFlat && gainToKnee ? `<span><strong>${esc(gainToKnee)}</strong></span>` : ''}
      ${!isFlat && marginalBeyond ? `<span>Marginal: <strong>${esc(marginalBeyond)}</strong></span>` : ''}
      ${bottleneck ? `<span><strong>${esc(bottleneck)}</strong></span>` : ''}
    </figcaption>
  </figure>`;
}

export function resolveDefaultActiveCheckpoint(state, {hasCp4Section = null} = {}) {
  if (!state || !Array.isArray(state.steps)) return null;
  const present = {
    cp1: Boolean(state.motionCatalog || state.motionScope),
    cp2: Boolean(state.motionNarratives || state.archetypes),
    cp3: Boolean(state.metaReport || state.roleSelection || state.candidatePool),
    cp4: hasCp4Section != null ? Boolean(hasCp4Section) : Boolean(state.selection),
  };
  const available = state.steps.filter(s => present[s.id]);
  if (!available.length) return null;
  const stale = available.find(s => s.stale);
  if (stale) return stale.id;
  const activeReview = available.find(s => s.status === 'next-up' && s.hasInputs);
  if (activeReview) return activeReview.id;
  return available[available.length - 1].id;
}

const CP_SHORT_TITLES = {
  cp1: '1. Motions & Scope',
  cp2: '2. Curves & Archetypes',
  cp3: '3. Meta & Pool',
  cp4: '4. Tournament',
};

const CP_PANEL_IDS = {
  cp1: 'cp1-motions',
  cp2: 'cp2-archetypes',
  cp3: 'cp3-role-candidates',
  cp4: 'cp4-tournament',
};

export function renderCheckpointStepperHtml(state, {hasCp4Section = null, activeCp = null} = {}) {
  if (!state || !Array.isArray(state.steps)) return '';
  const sectionPresent = {
    cp1: Boolean(state.motionCatalog || state.motionScope),
    cp2: Boolean(state.motionNarratives || state.archetypes),
    cp3: Boolean(state.metaReport || state.roleSelection || state.candidatePool),
    cp4: hasCp4Section != null ? Boolean(hasCp4Section) : Boolean(state.selection),
  };
  const resolvedActive = activeCp && sectionPresent[activeCp]
    ? activeCp
    : resolveDefaultActiveCheckpoint(state, {hasCp4Section});
  const items = state.steps.map(step => {
    const hashesInner = step.subHashes?.length
      ? step.subHashes.map(h => `<span class="cp-step-hash">${esc(h)}</span>`).join('')
      : (step.sha256 ? `<span class="cp-step-hash">${esc(shortHash(step.sha256))}</span>` : '');
    const hashes = hashesInner ? `<span class="cp-step-hashes">${hashesInner}</span>` : '';
    const staleHint = step.stale && step.staleReasons?.length
      ? `<span class="cp-step-stale-hint" title="${esc(step.staleReasons[0])}">${esc(step.staleReasons[0])}</span>`
      : '';
    const isActive = step.id === resolvedActive;
    const panelId = CP_PANEL_IDS[step.id] || step.href.replace(/^#/, '');
    const inner = `
      <div class="cp-step-head">
        <span class="cp-step-num"><i class="cp-step-dot" aria-hidden="true"></i>CP${esc(step.number)}</span>
        ${hashes}
      </div>
      <div class="cp-step-title" title="${esc(step.title)}">${esc(CP_SHORT_TITLES[step.id] || step.title)}</div>
      <div class="cp-step-meta">
        <span class="${pillClass(step.status)}">${esc(step.label)}</span>
      </div>
      ${staleHint}`;
    return sectionPresent[step.id]
      ? `<a class="cp-step${isActive ? ' is-active' : ''}" href="${esc(step.href)}" role="tab" id="cp-tab-${esc(step.id)}" aria-controls="${esc(panelId)}" aria-selected="${isActive ? 'true' : 'false'}" data-checkpoint="${esc(step.id)}" data-status="${esc(step.status)}">${inner}
    </a>`
      : `<div class="cp-step" data-checkpoint="${esc(step.id)}" data-status="${esc(step.status)}" aria-disabled="true">${inner}
    </div>`;
  }).join('\n');

  return `<nav class="cp-stepper" role="tablist" aria-label="Kickoff checkpoint progress" data-checkpoint-stepper="true">
    ${items}
  </nav>`;
}

function renderCp1Section(state, {hasReplays, replayHrefPrefix, allRuns = [], isHidden = false}) {
  const {motionCatalog, motionScope, checkpoints} = state;
  if (!motionCatalog && !motionScope) return '';
  const cp1 = checkpoints.cp1;
  const runIdSet = new Set((allRuns || []).map(r => r?.id).filter(Boolean));

  const decisionByMotion = new Map();
  for (const d of motionScope?.decisions || []) {
    if (d?.motionId) decisionByMotion.set(d.motionId, d);
  }

  const mergedMotions = [];
  const seenIds = new Set();
  for (const m of motionCatalog?.motions || []) {
    const dec = decisionByMotion.get(m.id) || null;
    mergedMotions.push({motion: m, decision: dec});
    seenIds.add(m.id);
  }
  for (const d of motionScope?.decisions || []) {
    if (!d?.motionId || seenIds.has(d.motionId)) continue;
    mergedMotions.push({
      motion: {id: d.motionId, title: d.motionId, kind: 'scoring', ruleCitations: []},
      decision: d,
    });
  }

  const orderRank = {analyze: 0, defer: 1, exclude: 2};
  mergedMotions.sort((a, b) => {
    const ra = orderRank[a.decision?.disposition] ?? 1;
    const rb = orderRank[b.decision?.disposition] ?? 1;
    if (ra !== rb) return ra - rb;
    return String(a.motion.id).localeCompare(String(b.motion.id));
  });

  const stripParts = [];
  if (motionCatalog?.clock) {
    const c = motionCatalog.clock;
    stripParts.push(`<span><b>Clock:</b> Auto ${esc(c.autoS ?? '—')}s · Teleop ${esc(c.teleopS ?? '—')}s · Endgame ${esc(c.endgameWindowS ?? '—')}s</span>`);
  }
  if (motionCatalog?.robotLimits) {
    const r = motionCatalog.robotLimits;
    if (r.maxMassKg != null) stripParts.push(`<span><b>Max mass:</b> ${esc(num(r.maxMassKg))} kg</span>`);
    if (r.maxPerimeterM != null) stripParts.push(`<span><b>Perimeter:</b> ${esc(num(r.maxPerimeterM, 2))} m</span>`);
    if (r.inPlayHeightM != null) stripParts.push(`<span><b>Max height:</b> ${esc(num(r.inPlayHeightM, 2))} m</span>`);
  }
  if (Array.isArray(motionCatalog?.pieces) && motionCatalog.pieces.length) {
    stripParts.push(`<span><b>Pieces:</b> ${motionCatalog.pieces.map(p => esc(p.term || p.id)).join(', ')}</span>`);
  }

  const supplyItems = Array.isArray(motionCatalog?.supplyContext) ? motionCatalog.supplyContext : [];
  const supplyHtml = supplyItems.length
    ? `<aside class="cp-supply-box" id="cp1-supply" data-cp-subnav="Field Supply (${supplyItems.length})">
        <h3>Field Supply &amp; Human Feed Context (Not Robot Mechanisms)</h3>
        <ul class="cp-supply-list">
          ${supplyItems.map(s => `<li><strong>${esc(s.title || `${s.fromLocation} -> ${s.toLocation}`)}:</strong> ${esc(s.summary || '')}</li>`).join('\n')}
        </ul>
      </aside>`
    : '';

  let hasAnyCardReplay = false;
  const renderCard = ({motion: m, decision: d}) => {
    const disp = d?.disposition || 'unscoped';
    const dispBadge = disp === 'analyze'
      ? '<span class="cp-pill cp-pill--approved">ANALYZE</span>'
      : disp === 'defer'
        ? '<span class="cp-pill cp-pill--exploratory">DEFER</span>'
        : disp === 'exclude'
          ? '<span class="cp-pill cp-pill--upcoming">EXCLUDE</span>'
          : '<span class="cp-pill cp-pill--next">NEEDS DECISION</span>';
    const cycleTxt = Array.isArray(m.estCycleRangeS) && m.estCycleRangeS.length === 2
      ? `${num(m.estCycleRangeS[0])}–${num(m.estCycleRangeS[1])} s`
      : '—';
    const cites = Array.isArray(m.ruleCitations) && m.ruleCitations.length
      ? `<div class="cp-tags">${m.ruleCitations.map(c => `<span class="cp-tag">${esc(c)}</span>`).join('')}</div>`
      : '';
    const tweaksHtml = d?.tweaks && typeof d.tweaks === 'object' && Object.keys(d.tweaks).length
      ? `<div class="cp-tags">${Object.entries(d.tweaks).map(([k, v]) => `<span class="cp-pill cp-pill--tweak" data-param="${esc(`${m.id}.${k}`)}">${esc(k)}=${esc(v)}</span>`).join('')}</div>`
      : '';
    const routeBar = (m.fromLocation || m.toLocation)
      ? (m.isCircuit
          ? `<div class="cp-route-bar"><span>${esc(m.fromLocation || 'Start')}</span><span>↔</span><span>${esc(m.toLocation || 'Target')}</span><span title="Closed-loop circuit">↻</span></div>`
          : `<div class="cp-route-bar"><span>${esc(m.fromLocation || 'Start')}</span><span>→</span><span>${esc(m.toLocation || 'Target')}</span></div>`)
      : '';
    const circuitKv = (m.circuitDistanceM != null && Number.isFinite(Number(m.circuitDistanceM)))
      ? `<div><dt>Circuit loop</dt><dd>${esc(num(m.circuitDistanceM, 1))} m</dd></div>`
      : '';
    const bodyText = m.plainDescription || m.summary || '';
    const designQ = m.designQuestion
      ? `<p class="cp-design-q"><strong>CP2 study question:</strong> ${esc(m.designQuestion)}</p>`
      : '';
    const resolvedRunId = m.replayRunId || (runIdSet.has(`cp1-${m.id}`) ? `cp1-${m.id}` : null);
    let animHtml = '';
    if (hasReplays && resolvedRunId) {
      const runHref = `${replayHrefPrefix}?run=${encodeURIComponent(resolvedRunId)}&bot=ROUGH-BOT&sketch=1`;
      animHtml = `<div class="cp-anim-actions">
        <a class="cta cp-watch-btn" href="${esc(runHref)}" data-motion-title="${esc(m.title || m.id)}">▶ Watch Rough-Cut 3D Motion</a>
      </div>`;
    } else if (m.roughCut && typeof m.roughCut === 'object') {
      animHtml = `<div class="cp-anim-actions">
        <button type="button" class="cta cp-sketch-btn" data-sketch-motion="${esc(m.id)}">▶ Watch Rough-Cut Sketch</button>
      </div>`;
    }

    return `<article class="cp-motion-card" data-checkpoint="cp1" data-param="${esc(m.id)}" data-disposition="${esc(disp)}">
      <div class="cp-card-top">
        <div>
          <h3>${esc(m.title || m.id)}</h3>
          <p class="muted" style="margin:2px 0 0"><code>${esc(m.id)}</code>${m.period ? ` · ${esc(m.period)}` : ''}</p>
        </div>
        ${dispBadge}
      </div>
      ${routeBar}
      ${bodyText ? `<p style="margin:0;font-size:.93rem;line-height:1.48">${esc(bodyText)}</p>` : ''}
      ${designQ}
      <dl class="cp-kv">
        <div><dt>Points</dt><dd>${esc(m.pointsSummary || (m.points != null ? m.points : '—'))}</dd></div>
        <div><dt>RP</dt><dd>${m.rpContribution ? esc(m.rpContribution) : '—'}</dd></div>
        <div><dt>Clearance</dt><dd>${m.clearanceHeightM != null ? `${esc(num(m.clearanceHeightM, 2))} m` : '—'}</dd></div>
        ${circuitKv}
        <div><dt>Est. cycle</dt><dd>${esc(cycleTxt)}</dd></div>
      </dl>
      ${m.windowNote ? `<p class="muted" style="margin:0;font-size:.82rem"><strong>Window / rule note:</strong> ${esc(m.windowNote)}</p>` : ''}
      ${animHtml}
      ${cites}
      ${d?.reason ? `<p style="margin:0;font-size:.86rem"><strong>Team decision:</strong> ${esc(d.reason)}</p>` : ''}
      ${tweaksHtml}
    </article>`;
  };

  const groups = [
    {slug: 'scoring', short: 'Scoring', label: 'Scoring & Piece-Handling Motions', items: mergedMotions.filter(x => x.motion.kind === 'scoring' || x.motion.kind === 'feed_route')},
    {slug: 'endgame', short: 'Endgame', label: 'Endgame & Climb Motions', items: mergedMotions.filter(x => x.motion.kind === 'endgame')},
    {slug: 'traversal', short: 'Traversal', label: 'Midfield Route & Envelope Regimes', items: mergedMotions.filter(x => x.motion.kind === 'traversal')},
    {slug: 'other', short: 'Other', label: 'Other Motions', items: mergedMotions.filter(x => !['scoring', 'feed_route', 'endgame', 'traversal'].includes(x.motion.kind))},
  ].filter(g => g.items.length > 0);

  const groupedHtml = groups.length > 1
    ? groups.map(g => `<div id="cp1-group-${esc(g.slug)}" data-cp-subnav="${esc(`${g.short} (${g.items.length})`)}"><h3 class="cp-group-head">${esc(g.label)} (${g.items.length})</h3><div class="cp-motion-grid">${g.items.map(renderCard).join('\n')}</div></div>`).join('\n')
    : `<div id="cp1-group-all" data-cp-subnav="Motions (${mergedMotions.length})"><div class="cp-motion-grid">${mergedMotions.map(renderCard).join('\n') || '<p class="muted">No candidate motions listed.</p>'}</div></div>`;

  const explorerLink = hasReplays
    ? `<a class="cta secondary" href="${esc(replayHrefPrefix)}">Open 3D Field Explorer</a>`
    : '';

  return `<section class="cp-section cp-panel" id="cp1-motions" data-checkpoint="cp1" data-cp-panel="cp1" role="tabpanel" aria-labelledby="cp-tab-cp1"${isHidden ? ' hidden' : ''}>
    <div class="cp-section-head">
      <div>
        <p class="eyebrow">Checkpoint 1 · Candidate Robot Motions &amp; Scope</p>
        <h2>1. Candidate Robot Motions &amp; Route Regimes (${mergedMotions.length})</h2>
      </div>
      <div class="cp-tags" style="align-items:center">
        <span class="${pillClass(cp1.status)}">${esc(cp1.label)}</span>
        ${cp1.sha256 ? `<span class="cp-hash">sha256:${esc(shortHash(cp1.sha256))}</span>` : ''}
        ${explorerLink}
      </div>
    </div>
    ${renderPhaseGuideDrawer('cp1')}
    ${!motionScope ? '<p class="muted" style="margin:.2rem 0 .8rem">Review each physical robot motion and midfield route regime below, then tell your coach/agent which ones to <strong>ANALYZE</strong> (run sensitivity sweeps in CP2), <strong>DEFER</strong> (keep as context), or <strong>EXCLUDE</strong>.</p>' : ''}
    ${cp1.stale ? `<div class="cp-stale-alert"><strong>Stale checkpoint:</strong> ${esc(cp1.staleReasons.join('; '))}</div>` : ''}
    ${motionScope?.rationale ? `<div class="cp-rationale"><strong>Team scope rationale:</strong> ${esc(motionScope.rationale)}</div>` : ''}
    ${stripParts.length ? `<div class="cp-strip">${stripParts.join('')}</div>` : ''}
    ${supplyHtml}
    ${groupedHtml}
  </section>`;
}

function renderRunFoulBadges(run) {
  const markers = Array.isArray(run?.foulMarkers) ? run.foulMarkers : [];
  if (!markers.length) return '';
  const deduped = new Map();
  for (const m of markers) {
    if (!m || typeof m !== 'object') continue;
    const robotId = String(m.robotId || m.robot || (m.side ? String(m.side).toUpperCase() : 'bot'));
    const isFocal = Boolean(m.isFocal);
    const rule = String(m.rule || 'foul');
    const key = `${robotId}|${isFocal ? 1 : 0}|${rule}`;
    const prev = deduped.get(key);
    if (!prev) deduped.set(key, {robotId, isFocal, rule, count: Number(m.count) || 1, points: Number(m.points) || 0});
    else { prev.count += Number(m.count) || 1; prev.points += Number(m.points) || 0; }
  }
  const items = [...deduped.values()].sort((a, b) => (a.isFocal === b.isFocal ? a.robotId.localeCompare(b.robotId) : (a.isFocal ? -1 : 1)));
  return `<div class="cp-foul-badges">${items.map(m => {
    const scope = m.isFocal ? 'focal' : 'off-focal';
    const cls = m.isFocal ? 'cp-foul-badge cp-foul-badge--focal' : 'cp-foul-badge cp-foul-badge--off-focal';
    const title = `${m.rule}${m.count > 1 ? ` ×${m.count}` : ''}${m.points ? ` (+${num(m.points, 1)} pts)` : ''}`;
    return `<span class="${cls}" data-foul-scope="${scope}" title="${esc(title)}">Foul · ${esc(m.robotId)} (${scope})</span>`;
  }).join('')}</div>`;
}

function renderCp2Section(state, {hasReplays, replayHrefPrefix, allRuns = [], isHidden = false}) {
  const runById = new Map((Array.isArray(allRuns) ? allRuns : []).filter(r => r?.id).map(r => [String(r.id), r]));
  const {motionNarratives, archetypes, checkpoints, narrativesStaleReasons} = state;
  if (!motionNarratives && !archetypes) return '';
  const cp2 = checkpoints.cp2;

  const studiesHtml = (motionNarratives?.studies || []).map(st => {
    const curvesHtml = (st.curves || []).map(c => renderCurveSvg(c)).join('\n');
    const drItems = (st.narrative?.diminishingReturns || []).map(dr => (
      `<li data-checkpoint="cp2" data-param="${esc(dr.pointer || dr.curveId || '')}"><strong>${esc(dr.pointer || dr.curveId)}</strong> (knee at <code>${esc(num(dr.thresholdValue, 2))}${dr.unit ? ` ${esc(dr.unit)}` : ''}</code>): ${esc(dr.takeaway)}</li>`
    )).join('\n');
    const replayLink = hasReplays && st.replayRunId
      ? `<a class="cta secondary" href="${esc(`${replayHrefPrefix}?run=${encodeURIComponent(st.replayRunId)}`)}">Watch Motion Replay</a>`
      : '';
    return `<article class="cp-study-block" data-checkpoint="cp2" data-param="${esc(st.motionId || '')}">
      <div class="cp-card-top">
        <div>
          <h3>${esc(st.title || st.motionId)}</h3>
          <p class="muted" style="margin:2px 0 0"><code>${esc(st.motionId)}</code></p>
        </div>
        ${replayLink}
      </div>
      ${st.narrative?.summary ? `<p style="margin:.5rem 0 .7rem">${esc(st.narrative.summary)}</p>` : ''}
      ${curvesHtml ? `<div class="cp-curve-grid">${curvesHtml}</div>` : ''}
      ${drItems ? `<h4 style="margin:.6rem 0 .3rem;font-size:.92rem;color:var(--navy)">Diminishing Returns</h4><ul class="cp-dr-list">${drItems}</ul>` : ''}
      ${st.narrative?.archetypeImplications ? `<p class="muted" style="margin:.6rem 0 0"><strong>Archetype implications:</strong> ${esc(st.narrative.archetypeImplications)}</p>` : ''}
    </article>`;
  }).join('\n');

  const archCardsHtml = (archetypes?.archetypes || []).map(arch => {
    const headlineEntries = arch.headline && typeof arch.headline === 'object' ? Object.entries(arch.headline) : [];
    const headlineHtml = headlineEntries.length
      ? `<dl class="cp-kv">${headlineEntries.map(([k, v]) => `<div data-param="${esc(`${arch.id}.${k}`)}"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`
      : '';
    const kneesHtml = Array.isArray(arch.kneeCitations) && arch.kneeCitations.length
      ? `<div class="cp-tags">${arch.kneeCitations.map(kc => {
          const text = typeof kc === 'string'
            ? kc
            : `${kc.motionId || kc.curveId || ''}: ${kc.pointer || ''} @ ${kc.value ?? ''}`;
          return `<span class="cp-tag">${esc(text)}</span>`;
        }).join('')}</div>`
      : '';
    const tweaksHtml = Array.isArray(arch.studentTweaks) && arch.studentTweaks.length
      ? `<div class="cp-tags">${arch.studentTweaks.map(t => `<span class="cp-pill cp-pill--tweak">Tweak: ${esc(t)}</span>`).join('')}</div>`
      : '';
    const archRun = arch.replayRunId ? runById.get(String(arch.replayRunId)) : null;
    const replayLink = hasReplays && arch.replayRunId
      ? `<a class="match-link" href="${esc(`${replayHrefPrefix}?run=${encodeURIComponent(arch.replayRunId)}`)}"><strong>Watch 3D Archetype Replay</strong><small>run=${esc(arch.replayRunId)}</small></a>${renderRunFoulBadges(archRun)}`
      : '';
    return `<article class="cp-archetype-card" data-checkpoint="cp2" data-param="${esc(arch.id)}">
      <div class="cp-card-top">
        <div>
          <h3>${esc(arch.name || arch.id)}</h3>
          <p class="muted" style="margin:2px 0 0"><code>${esc(arch.id)}</code>${arch.driverTier ? ` · driver: ${esc(arch.driverTier)}` : ''}</p>
        </div>
        ${Number.isFinite(Number(arch.soloScorePts)) ? `<span class="rank-badge">${esc(num(arch.soloScorePts))} solo pts</span>` : ''}
      </div>
      ${arch.roleSummary ? `<p style="margin:0;font-size:.9rem">${esc(arch.roleSummary)}</p>` : ''}
      ${headlineHtml}
      ${kneesHtml}
      ${tweaksHtml}
      ${replayLink}
    </article>`;
  }).join('\n');

  const combos = Array.isArray(motionNarratives?.routineCombinations) ? motionNarratives.routineCombinations : [];
  const combosHtml = combos.length
    ? (() => {
        const sortedCombos = [...combos].sort((a, b) => Number(b.totalSoloPts ?? 0) - Number(a.totalSoloPts ?? 0));
        const rowsHtml = sortedCombos.map(rc => {
          const sched = rc.routineSchedule && typeof rc.routineSchedule === 'object' ? rc.routineSchedule : null;
          const schedChips = sched
            ? [
                ['Auto', sched.auto],
                ['Open', sched.openWindow ?? sched.primary],
                ['Closed', sched.closedWindow ?? sched.fallback],
                ['End', sched.endgame],
              ].filter(([, v]) => v).map(([k, v]) => `<span class="cp-sched-chip"><b>${esc(k)}:</b> ${esc(v)}</span>`).join('')
            : '';
          const tb = rc.timeBuckets && typeof rc.timeBuckets === 'object' ? rc.timeBuckets : null;
          let clockHtml = '<span class="muted">—</span>';
          if (tb) {
            const travel = Math.max(0, Number(tb.travelEmptyS || 0) + Number(tb.travelLoadedS || 0));
            const acq = Math.max(0, Number(tb.acquireS || 0));
            const del = Math.max(0, Number(tb.deliverS || 0));
            const wait = Math.max(0, Number(tb.windowWaitS || 0));
            const end = Math.max(0, Number(tb.endgameS || 0));
            const idle = Math.max(0, Number(tb.idleOrDisabledS || 0));
            const sum = travel + acq + del + wait + end + idle || 1;
            const seg = (cls, val, label) => val > 0.01
              ? `<span class="cp-tbar-seg cp-tbar-seg--${cls}" style="width:${((val / sum) * 100).toFixed(1)}%" title="${esc(`${label}: ${num(val, 1)} s`)}"></span>`
              : '';
            const parts = [
              `Travel ${num(travel, 0)}s`,
              `Acq ${num(acq, 0)}s`,
              `Del ${num(del, 0)}s`,
              `Wait ${num(wait, 1)}s`,
              ...(end > 0.1 ? [`End ${num(end, 0)}s`] : []),
            ];
            clockHtml = `<div class="cp-tbar" aria-label="${esc(parts.join(', '))}">${seg('travel', travel, 'Travel')}${seg('acquire', acq, 'Acquire')}${seg('deliver', del, 'Deliver')}${seg('wait', wait, 'Window wait')}${seg('endgame', end, 'Endgame')}${seg('idle', idle, 'Idle')}</div><small class="muted">${esc(parts.join(' · '))}</small>`;
          }
          const scoreParts = [];
          if (Number.isFinite(Number(rc.cyclePts)) && Number.isFinite(Number(rc.endgamePts))) {
            scoreParts.push(`${num(rc.cyclePts, 0)} cycle + ${num(rc.endgamePts, 0)} end`);
          }
          if (Number(rc.bankedOrFerriedCount) > 0) {
            scoreParts.push(`${num(rc.bankedOrFerriedCount, 0)} banked/ferried`);
          }
          const rcRun = rc.replayRunId ? runById.get(String(rc.replayRunId)) : null;
          const replayHtml = hasReplays && rc.replayRunId
            ? `<a class="cta cp-watch-btn" href="${esc(`${replayHrefPrefix}?run=${encodeURIComponent(rc.replayRunId)}&bot=B1`)}" data-motion-title="${esc(rc.title || rc.id)}">▶ Watch 3D</a>${renderRunFoulBadges(rcRun)}`
            : '<span class="muted">—</span>';
          const rcEngine = rc.mode
            ? (String(rc.mode).toLowerCase() === 'physics3d' ? 'physics3d' : 'kinematic')
            : (/physics3d|mujoco/i.test(String(rc.replayRunId || '')) ? 'physics3d' : null);
          const rcEnginePill = rcEngine ? ` ${renderEnginePill(rcEngine)}` : '';
          return `<tr data-checkpoint="cp2" data-param="${esc(rc.id)}"${rcEngine ? ` data-engine="${rcEngine}"` : ''}>
            <td><strong>${esc(rc.title || rc.id)}</strong>${rcEnginePill}${schedChips ? `<div class="cp-sched-list">${schedChips}</div>` : ''}</td>
            <td class="n"><strong>${esc(num(rc.totalSoloPts))} pts</strong>${scoreParts.length ? `<br><small class="muted">${esc(scoreParts.join(' · '))}</small>` : ''}</td>
            <td style="min-width:190px">${clockHtml}</td>
            <td style="font-size:.82rem">${esc(rc.bottleneckHint || '—')}</td>
            <td style="white-space:nowrap">${replayHtml}</td>
          </tr>`;
        }).join('\n');
        return `<div class="cp-combo-block" data-checkpoint="cp2" id="cp2-routine-combinations" data-cp-subnav="Combinations (${combos.length})">
          <div class="cp-card-top">
            <div>
              <p class="eyebrow" style="margin-bottom:2px">Whole-Match 1-Robot Playbooks</p>
              <h3>Routine Combinations Comparison (${combos.length})</h3>
            </div>
          </div>
          <p class="muted" style="margin:.35rem 0 0;font-size:.88rem">How individual CP1 circuits combine on one robot across the match clock (Auto → Open/Primary → Closed/Fallback → Endgame) before 6-robot alliance meta.</p>
          <div class="cp-tbar-legend" aria-hidden="true">
            <span><i style="background:#194fb0"></i>Travel</span>
            <span><i style="background:#0f766e"></i>Acquire</span>
            <span><i style="background:#d97706"></i>Deliver</span>
            <span><i style="background:#b91c1c"></i>Window wait</span>
            <span><i style="background:#6d28d9"></i>Endgame</span>
            <span><i style="background:#94a3b8"></i>Idle</span>
          </div>
          <div class="cp-combo-scroll">
            <table class="opp-table cp-combo-table">
              <thead><tr><th>Combination &amp; Schedule</th><th class="n">Solo Score</th><th>Match Clock Split</th><th>Leading Bottleneck</th><th>Replay</th></tr></thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </div>`;
      })()
    : '';

  const staleMsgs = [...cp2.staleReasons, ...(cp2.present ? [] : narrativesStaleReasons || [])];
  const studyCount = (motionNarratives?.studies || []).length;
  const curvesBlockHtml = studiesHtml
    ? `<div id="cp2-curves" data-cp-subnav="Sensitivity Curves (${studyCount})">${studiesHtml}</div>`
    : '';
  const archRosterHtml = archCardsHtml
    ? `<div id="cp2-archetype-roster" data-cp-subnav="Archetypes (${archetypes.archetypes.length})"><h3 style="margin:1.2rem 0 .4rem">Approved Archetype Roster (${archetypes.archetypes.length})</h3><div class="cp-archetype-grid">${archCardsHtml}</div></div>`
    : '';

  return `<section class="cp-section cp-panel" id="cp2-archetypes" data-checkpoint="cp2" data-cp-panel="cp2" role="tabpanel" aria-labelledby="cp-tab-cp2"${isHidden ? ' hidden' : ''}>
    <div class="cp-section-head">
      <div>
        <p class="eyebrow">Checkpoint 2 · Motion Sensitivity &amp; Archetype Cards</p>
        <h2>2. Motion Curves &amp; Archetypes</h2>
      </div>
      <div class="cp-tags" style="align-items:center">
        <span class="${pillClass(cp2.status)}">${esc(cp2.label)}</span>
        ${cp2.sha256 ? `<span class="cp-hash">sha256:${esc(shortHash(cp2.sha256))}</span>` : ''}
      </div>
    </div>
    ${renderPhaseGuideDrawer('cp2')}
    ${staleMsgs.length ? `<div class="cp-stale-alert"><strong>Stale checkpoint:</strong> ${esc(staleMsgs.join('; '))}</div>` : ''}
    ${archetypes?.rationale ? `<div class="cp-rationale"><strong>Archetype approval rationale:</strong> ${esc(archetypes.rationale)}</div>` : ''}
    ${curvesBlockHtml}
    ${combosHtml}
    ${archRosterHtml}
  </section>`;
}

export function renderCp3Section(state, {hasReplays = false, replayHrefPrefix = 'replays/index.html', allRuns = [], isHidden = false} = {}) {
  const {metaReport, roleSelection, candidatePool, checkpoints} = state;
  if (!metaReport && !roleSelection && !candidatePool) return '';
  const {cp3a, cp3b} = checkpoints;
  const runById = new Map((Array.isArray(allRuns) ? allRuns : []).filter(r => r?.id).map(r => [String(r.id), r]));

  const metaCardsHtml = (metaReport?.pressures || []).map(pr => {
    const leaderboard = Array.isArray(pr.leaderboard) ? pr.leaderboard : [];
    const hasExtended = leaderboard.some(r => r.wins != null || r.nashWeight != null || r.bestCounter || r.diagnostics);
    const rowsHtml = leaderboard.map((row, idx) => {
      const meanVal = row.meanMargin ?? row.meanScore ?? row.score ?? row.margin;
      const seVal = row.meanSe ?? row.se ?? null;
      const seText = Number.isFinite(Number(seVal)) ? ` ± ${num(seVal)}` : '';
      const settledPill = row.settled === true
        ? '<span class="cp-pill cp-pill--approved">SETTLED</span>'
        : row.settled === false
          ? '<span class="cp-pill cp-pill--exploratory">UNSETTLED</span>'
          : '<span class="muted">—</span>';
      const roleClassHtml = row.roleClass ? `<span class="cp-tag">${esc(row.roleClass)}</span>` : '<span class="muted">—</span>';
      const allianceHtml = `<strong>${esc(row.name || row.role || row.id)}</strong>${row.name && row.id && row.name !== row.id ? `<br><small class="muted"><code>${esc(row.id)}</code></small>` : ''}`;
      if (!hasExtended) {
        return `<tr>
          <td>#${esc(row.rank ?? idx + 1)}</td>
          <td>${allianceHtml}</td>
          <td class="n">${esc(num(meanVal))}${esc(seText)}</td>
          <td>${settledPill}</td>
          <td>${roleClassHtml}</td>
        </tr>`;
      }
      const wltText = (row.wins != null || row.losses != null || row.ties != null)
        ? `${row.wins ?? 0}-${row.losses ?? 0}-${row.ties ?? 0}`
        : '—';
      const nashText = Number.isFinite(Number(row.nashWeight))
        ? `${Math.round(Number(row.nashWeight) * 100)}%`
        : '—';
      const ctr = row.bestCounter;
      const ctrHtml = ctr && ctr.id
        ? `<code>${esc(ctr.id)}</code>${Number.isFinite(Number(ctr.margin)) ? ` (${Number(ctr.margin) >= 0 ? '+' : ''}${esc(num(ctr.margin))})` : ''}`
        : '<span class="muted">—</span>';
      const d = row.diagnostics;
      let diagHtml = '<span class="muted">—</span>';
      if (d && typeof d === 'object') {
        const chips = [
          d.meanWindowWaitS != null ? `Wait ${num(d.meanWindowWaitS, 1)}s` : null,
          d.meanDefendS != null ? `Def ${num(d.meanDefendS, 1)}s` : null,
          d.meanDoubleCommits != null ? `Dbl ${num(d.meanDoubleCommits, 2)}` : null,
          d.meanCorridorBlocks != null ? `Blk ${num(d.meanCorridorBlocks, 2)}` : null,
        ].filter(Boolean);
        if (chips.length) {
          diagHtml = `<div class="cp-diag-chips">${chips.map(c => `<span class="cp-tag">${esc(c)}</span>`).join('')}</div>`;
        }
      }
      return `<tr>
        <td>#${esc(row.rank ?? idx + 1)}</td>
        <td>${allianceHtml}</td>
        <td class="n">${esc(wltText)}</td>
        <td class="n">${esc(num(meanVal))}${esc(seText)}</td>
        <td class="n">${esc(nashText)}</td>
        <td>${ctrHtml}</td>
        <td>${diagHtml}</td>
        <td>${settledPill}</td>
        <td>${roleClassHtml}</td>
      </tr>`;
    }).join('\n');
    const headHtml = hasExtended
      ? '<tr><th>Rank</th><th>Alliance</th><th class="n">W-L-T</th><th class="n">Mean (±SE)</th><th class="n">Nash%</th><th>Best Counter</th><th>Bottlenecks</th><th>Status</th><th>Class</th></tr>'
      : '<tr><th>Rank</th><th>Alliance</th><th class="n">Mean (±SE)</th><th>Status</th><th>Class</th></tr>';
    const emptyColspan = hasExtended ? 9 : 5;
    const featured = Array.isArray(pr.featuredReplays) ? pr.featuredReplays : [];
    const replaysHtml = featured.length
      ? `<div class="cp-meta-replays">${featured.map(fr => {
          const mRun = fr?.runId ? runById.get(String(fr.runId)) : null;
          const canWatch = Boolean(hasReplays && fr?.runId && (allRuns.length === 0 || mRun));
          const mode = mRun?.mode || fr?.mode || 'physics3d';
          const blueScore = mRun?.score?.blue ?? fr?.score?.blue;
          const redScore = mRun?.score?.red ?? fr?.score?.red;
          const scoreText = (blueScore != null && redScore != null)
            ? `Confirmation seed: BLUE ${num(blueScore, 1)} – RED ${num(redScore, 1)}`
            : `Confirmation seed ${fr?.seed ?? 1}`;
          const tierLabel = String(mode).toLowerCase() === 'physics3d' ? 'Tier-2 confirmation replay' : 'Kinematic confirmation replay';
          const titleText = fr?.title || `CP3a: ${fr?.blueAllianceId ?? 'BLUE'} vs ${fr?.redAllianceId ?? 'RED'}`;
          const watchBtn = canWatch
            ? `<a class="cta cp-watch-btn" href="${esc(`${replayHrefPrefix}?run=${encodeURIComponent(fr.runId)}`)}" data-motion-title="${esc(titleText)}">▶ Watch 3D Match</a>`
            : '';
          return `<div class="cp-meta-replay-row" data-replay-run="${esc(fr?.runId || '')}">
            <div class="cp-meta-replay-meta">
              <div class="cp-meta-replay-head">
                <strong>${esc(titleText)}</strong>
                ${renderEnginePill(mode)}
              </div>
              <span class="cp-meta-replay-note">${esc(scoreText)} · ${esc(tierLabel)} (distinct from Tier-1 Mean ±SE above)</span>
              ${renderRunFoulBadges(mRun)}
            </div>
            ${watchBtn}
          </div>`;
        }).join('\n')}</div>`
      : '';
    return `<article class="cp-meta-card" data-checkpoint="cp3a" data-param="${esc(pr.id || pr.name || pr.pressure || '')}">
      <h3 style="margin-bottom:6px">${esc(pr.title || pr.name || pr.id || pr.pressure || 'Pressure scenario')}</h3>
      <div style="overflow-x:auto">
        <table class="opp-table">
          <thead>${headHtml}</thead>
          <tbody>${rowsHtml || `<tr><td colspan="${emptyColspan}" class="muted">No leaderboard entries.</td></tr>`}</tbody>
        </table>
      </div>
      ${replaysHtml}
    </article>`;
  }).join('\n');

  const roleHtml = roleSelection
    ? `<article class="cp-role-card${cp3a.stale ? ' stale' : (cp3a.status === 'exploratory' ? ' exploratory' : '')}" id="cp3a-role" data-cp-subnav="Match Role (CP3a)" data-checkpoint="cp3a" data-param="${esc(roleSelection.role || '')}">
        <div class="cp-card-top">
          <div>
            <p class="eyebrow" style="margin-bottom:3px">CP3a · Match Role Selection</p>
            <h3>${esc(roleSelection.title || roleSelection.role)} <code class="cp-hash">${esc(roleSelection.role)}</code></h3>
          </div>
          <div class="cp-tags" style="align-items:center">
            <span class="${pillClass(cp3a.status)}">${esc(cp3a.label)}</span>
            ${cp3a.sha256 ? `<span class="cp-hash">sha256:${esc(shortHash(cp3a.sha256))}</span>` : ''}
          </div>
        </div>
        ${cp3a.stale ? `<p style="margin:.4rem 0 0;color:#932917;font-size:.88rem"><strong>Stale:</strong> ${esc(cp3a.staleReasons.join('; '))}</p>` : ''}
        ${roleSelection.fallbackRole ? `<p style="margin:.45rem 0 0"><strong>Fallback role:</strong> <code>${esc(roleSelection.fallbackRole)}</code></p>` : ''}
        ${roleSelection.patternNarrative ? `<p style="margin:.45rem 0 0"><strong>Meta pattern narrative:</strong> ${esc(roleSelection.patternNarrative)}</p>` : ''}
        ${roleSelection.rationale ? `<p style="margin:.45rem 0 0"><strong>Rationale:</strong> ${esc(roleSelection.rationale)}</p>` : ''}
      </article>`
    : '';

  const poolCardsHtml = (candidatePool?.candidates || []).map(cand => {
    const conceptRef = typeof cand.concept === 'string' ? cand.concept : (cand.concept?.file || '');
    const checkPill = cand.checkReceipt
      ? (cand.checkReceipt.feasible === false
          ? '<span class="cp-pill cp-pill--stale">concept:check FAIL</span>'
          : '<span class="cp-pill cp-pill--approved">concept:check PASS</span>')
      : '<span class="cp-pill cp-pill--next">UNCHECKED</span>';
    const knees = Array.isArray(cand.kneeCitations) && cand.kneeCitations.length
      ? `<div class="cp-tags">${cand.kneeCitations.map(k => `<span class="cp-tag">${esc(typeof k === 'string' ? k : (k.pointer || k.curveId || ''))}</span>`).join('')}</div>`
      : '';
    return `<article class="cp-pool-card" data-checkpoint="cp3b" data-param="${esc(cand.id)}">
      <div class="cp-card-top">
        <div>
          <h3>${esc(cand.name || cand.id)}</h3>
          <p class="muted" style="margin:2px 0 0"><code>${esc(cand.id)}</code>${conceptRef ? ` · ${esc(conceptRef)}` : ''}</p>
        </div>
        ${checkPill}
      </div>
      <div class="cp-tradeoffs">
        ${cand.betsOn ? `<div class="cp-tradeoff cp-tradeoff--bets"><b>Bets On</b>${esc(cand.betsOn)}</div>` : ''}
        ${cand.givesUp ? `<div class="cp-tradeoff cp-tradeoff--gives"><b>Gives Up</b>${esc(cand.givesUp)}</div>` : ''}
      </div>
      ${knees}
    </article>`;
  }).join('\n');

  const poolHtml = candidatePool
    ? `<div id="cp3b-pool" data-cp-subnav="Candidate Pool (${(candidatePool.candidates || []).length})" data-checkpoint="cp3b" style="margin-top:1.2rem">
        <div class="cp-section-head" style="margin-bottom:.4rem">
          <div>
            <p class="eyebrow">CP3b · Pre-Screened Candidate Concept Pool</p>
            <h3>Candidate Concept Pool (${(candidatePool.candidates || []).length})</h3>
          </div>
          <div class="cp-tags" style="align-items:center">
            <span class="${pillClass(cp3b.status)}">${esc(cp3b.label)}</span>
            ${cp3b.sha256 ? `<span class="cp-hash">sha256:${esc(shortHash(cp3b.sha256))}</span>` : ''}
          </div>
        </div>
        ${cp3b.stale ? `<div class="cp-stale-alert"><strong>Stale checkpoint:</strong> ${esc(cp3b.staleReasons.join('; '))}</div>` : ''}
        ${candidatePool.rationale ? `<div class="cp-rationale"><strong>Candidate pool rationale:</strong> ${esc(candidatePool.rationale)}</div>` : ''}
        <div class="cp-pool-grid">${poolCardsHtml || '<p class="muted">No candidates registered in pool.</p>'}</div>
      </div>`
    : (roleSelection || metaReport
        ? `<div id="cp3b-pool" data-cp-subnav="Candidate Pool (0)" data-checkpoint="cp3b" style="margin-top:1.2rem">
            <div class="cp-section-head" style="margin-bottom:.4rem">
              <div>
                <p class="eyebrow">CP3b · Pre-Screened Candidate Concept Pool</p>
                <h3>Candidate Concept Pool (0)</h3>
              </div>
              <div class="cp-tags" style="align-items:center">
                <span class="${pillClass('next-up')}">NEXT UP</span>
              </div>
            </div>
            <p class="muted" style="margin:.2rem 0 .4rem">Pre-screen 4–7 feasible whole-robot candidate concepts for the committed match role and record <code>kickoff/candidate-pool.json</code> to unlock CP3b approval before CP4 tournament play.</p>
          </div>`
        : '');

  const metaCount = (metaReport?.pressures || []).length;
  return `<section class="cp-section cp-panel" id="cp3-role-candidates" data-checkpoint="cp3" data-cp-panel="cp3" role="tabpanel" aria-labelledby="cp-tab-cp3"${isHidden ? ' hidden' : ''}>
    <div class="cp-section-head">
      <div>
        <p class="eyebrow">Checkpoint 3 · Meta Discovery, Match Role &amp; Candidate Pool</p>
        <h2>3. Meta, Role &amp; Candidate Pool</h2>
      </div>
    </div>
    ${renderPhaseGuideDrawer('cp3')}
    ${metaCardsHtml ? `<div class="cp-meta-grid" id="cp3-meta" data-cp-subnav="Meta Leaderboards (${metaCount})">${metaCardsHtml}</div>` : ''}
    ${roleHtml}
    ${poolHtml}
  </section>`;
}

export function renderCheckpointSectionsHtml(state, {hasReplays = false, replayHrefPrefix = 'replays/index.html', allRuns = [], activeCp = null, hasCp4Section = null} = {}) {
  if (!state || !state.hasAnyCheckpoints) return '';
  const resolvedActive = activeCp || resolveDefaultActiveCheckpoint(state, {hasCp4Section});
  const sketchMotions = {};
  for (const m of state.motionCatalog?.motions || []) {
    if (m?.id && m?.roughCut && typeof m.roughCut === 'object') {
      sketchMotions[m.id] = {id: m.id, title: m.title || m.id, roughCut: m.roughCut};
    }
  }
  const hasSketches = Object.keys(sketchMotions).length > 0;
  const sketchPayload = hasSketches
    ? JSON.stringify({
        fieldSketch: state.motionCatalog?.fieldSketch || {bounds: {xMin: -8.25, xMax: 8.25, yMin: -4.05, yMax: 4.05}, structures: []},
        motions: sketchMotions,
      }).replace(/</g, '\\u003c')
    : '';
  const sketchModalHtml = hasSketches
    ? `<dialog class="cp-replay-modal" id="cp-sketch-modal" aria-label="Rough-cut motion sketch">
        <div class="cp-replay-modal-shell">
          <div class="cp-replay-modal-bar">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <h3 class="cp-replay-modal-title" id="cp-sketch-title">Rough-Cut Motion Sketch</h3>
              <span class="cp-sketch-tag">ZERO-PHYSICS ROUGH SKETCH · NO PHASES</span>
            </div>
            <div class="cp-replay-modal-actions">
              <button type="button" class="cp-replay-modal-btn" id="cp-sketch-view">Top-Down 2D</button>
              <button type="button" class="cp-replay-modal-btn" id="cp-sketch-play">⏸ Pause</button>
              <button type="button" class="cp-replay-modal-btn close" id="cp-sketch-close">✕ Close (Esc)</button>
            </div>
          </div>
          <div class="cp-replay-modal-stage">
            <canvas class="cp-sketch-canvas" id="cp-sketch-canvas"></canvas>
            <div class="cp-sketch-footer">
              <div class="cp-sketch-steps" id="cp-sketch-steps"></div>
              <div class="cp-sketch-scrub">
                <span class="muted" style="color:#a9bfd6;font-size:.76rem">Drag to orbit · Scroll to zoom</span>
                <input type="range" id="cp-sketch-range" min="0" max="1000" value="0" aria-label="Animation progress">
              </div>
            </div>
          </div>
        </div>
      </dialog>
      <script type="application/json" id="cp-sketch-data">${sketchPayload}</script>
      <script>(function(){
        var dataEl,dlg,canvas,DATA,ctx,titleEl,stepsEl,rangeEl,viewBtn,playBtn,closeBtn;
        var active=null,playing=true,topDown=false,u=0,lastTs=0,raf=0;
        var cam={yaw:-0.55,pitch:0.62,zoom:1.0};
        var drag=null;
        function syncRefs(){
          dataEl=document.getElementById('cp-sketch-data');
          dlg=document.getElementById('cp-sketch-modal');
          canvas=document.getElementById('cp-sketch-canvas');
          if(!dataEl||!dlg||!canvas)return false;
          try{DATA=JSON.parse(dataEl.textContent||'{}');}catch(_e){DATA={};}
          ctx=canvas.getContext('2d');
          titleEl=document.getElementById('cp-sketch-title');
          stepsEl=document.getElementById('cp-sketch-steps');
          rangeEl=document.getElementById('cp-sketch-range');
          viewBtn=document.getElementById('cp-sketch-view');
          playBtn=document.getElementById('cp-sketch-play');
          closeBtn=document.getElementById('cp-sketch-close');
          return true;
        }
        if(!syncRefs())return;
        function lerp(a,b,t){return a+(b-a)*t;}
        function lerpAngle(a0,a1,t){var d=((a1-a0+Math.PI)%(2*Math.PI));if(d<0)d+=2*Math.PI;return a0+(d-Math.PI)*t;}
        function clamp01(t){return t<0?0:(t>1?1:t);}
        function smooth(t){t=clamp01(t);return t*t*(3-2*t);}
        function resize(){var r=canvas.getBoundingClientRect();var dpr=window.devicePixelRatio||1;canvas.width=Math.max(300,Math.floor(r.width*dpr));canvas.height=Math.max(200,Math.floor(r.height*dpr));ctx.setTransform(dpr,0,0,dpr,0,0);}
        function project(x,y,z,W,H,bounds){
          var cx=(bounds.xMin+bounds.xMax)/2, cy=(bounds.yMin+bounds.yMax)/2;
          var spanX=Math.max(6,bounds.xMax-bounds.xMin), spanY=Math.max(4,bounds.yMax-bounds.yMin);
          var px=x-cx, py=y-cy, pz=z;
          if(topDown){
            var s=Math.min(W/(spanX+2.4),H/(spanY+2.4))*cam.zoom;
            return [W/2+px*s, H/2-py*s, pz];
          }
          var cyaw=Math.cos(cam.yaw), syaw=Math.sin(cam.yaw);
          var rx=px*cyaw - py*syaw, ry=px*syaw + py*cyaw;
          var cp=Math.cos(cam.pitch), sp=Math.sin(cam.pitch);
          var ry2=ry*sp + pz*cp, camDepth=Math.max(2, Math.max(spanX,spanY)*1.45 + ry*cp - pz*sp);
          var dist=Math.max(spanX,spanY)*1.45;
          var persp=dist/camDepth;
          var scale=Math.min(W,H)*0.056*cam.zoom*persp;
          return [W/2+rx*scale, H/2-ry2*scale, camDepth];
        }
        function drawPoly(pts,fill,stroke,lw){
          if(pts.length<2)return;
          ctx.beginPath();ctx.moveTo(pts[0][0],pts[0][1]);
          for(var i=1;i<pts.length;i++)ctx.lineTo(pts[i][0],pts[i][1]);
          ctx.closePath();
          if(fill){ctx.fillStyle=fill;ctx.fill();}
          if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=lw||1;ctx.stroke();}
        }
        function drawPrism(plan,z0,z1,W,H,bounds,fillTop,fillSide,stroke){
          var bot=plan.map(function(p){return project(p[0],p[1],z0,W,H,bounds);});
          var top=plan.map(function(p){return project(p[0],p[1],z1,W,H,bounds);});
          if(!topDown && z1>z0+0.02){
            for(var i=0;i<plan.length;i++){
              var j=(i+1)%plan.length;
              drawPoly([bot[i],bot[j],top[j],top[i]],fillSide,stroke,1);
            }
          }
          drawPoly(top,fillTop,stroke,1.25);
        }
        function boxPlan(cx,cy,lx,ly,ang){
          var ca=Math.cos(ang), sa=Math.sin(ang), hx=lx/2, hy=ly/2;
          return [[-hx,-hy],[hx,-hy],[hx,hy],[-hx,hy]].map(function(c){return [cx+c[0]*ca-c[1]*sa, cy+c[0]*sa+c[1]*ca];});
        }
        function evalPath(pts,t){
          if(!pts||pts.length===0)return {x:0,y:0,z:0,ang:0};
          if(pts.length===1)return {x:pts[0][0],y:pts[0][1],z:pts[0][2]||0,ang:0};
          var segs=[],tot=0;
          for(var i=0;i<pts.length-1;i++){var d=Math.hypot(pts[i+1][0]-pts[i][0],pts[i+1][1]-pts[i][1]);segs.push(d);tot+=d;}
          if(tot<1e-4)return {x:pts[0][0],y:pts[0][1],z:pts[0][2]||0,ang:0};
          var target=clamp01(t)*tot, acc=0;
          for(var j=0;j<segs.length;j++){
            if(acc+segs[j]>=target||j===segs.length-1){
              var lt=segs[j]>1e-4?(target-acc)/segs[j]:0;
              var p0=pts[j], p1=pts[j+1];
              return {x:lerp(p0[0],p1[0],lt), y:lerp(p0[1],p1[1],lt), z:lerp(p0[2]||0,p1[2]||0,lt), ang:Math.atan2(p1[1]-p0[1],p1[0]-p0[0])};
            }
            acc+=segs[j];
          }
        }
        function renderFrame(){
          if(!active)return;
          var r=canvas.getBoundingClientRect(), W=r.width, H=r.height;
          var fs=DATA.fieldSketch||{bounds:{xMin:-8.25,xMax:8.25,yMin:-4.05,yMax:4.05},structures:[]};
          var b=fs.bounds;
          ctx.clearRect(0,0,W,H);
          // Carpet & grid
          var carpet=[[b.xMin,b.yMin],[b.xMax,b.yMin],[b.xMax,b.yMax],[b.xMin,b.yMax]].map(function(p){return project(p[0],p[1],0,W,H,b);});
          drawPoly(carpet,'#1b304d','#4e7094',1.8);
          ctx.strokeStyle='rgba(140,180,220,0.14)';ctx.lineWidth=1;
          for(var gx=Math.ceil(b.xMin);gx<=Math.floor(b.xMax);gx+=2){
            var a=project(gx,b.yMin,0,W,H,b), c=project(gx,b.yMax,0,W,H,b);
            ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(c[0],c[1]);ctx.stroke();
          }
          var m0=project(0,b.yMin,0,W,H,b), m1=project(0,b.yMax,0,W,H,b);
          ctx.strokeStyle='rgba(255,255,255,0.28)';ctx.lineWidth=1.5;ctx.setLineDash([6,6]);
          ctx.beginPath();ctx.moveTo(m0[0],m0[1]);ctx.lineTo(m1[0],m1[1]);ctx.stroke();ctx.setLineDash([]);
          // Structures depth-sorted
          var structs=(fs.structures||[]).map(function(s){
            var sx=0,sy=0;for(var i=0;i<s.plan.length;i++){sx+=s.plan[i][0];sy+=s.plan[i][1];}
            sx/=s.plan.length;sy/=s.plan.length;
            var pr=project(sx,sy,(s.z0+s.z1)/2,W,H,b);
            return {s:s,depth:pr[2],cx:sx,cy:sy};
          }).sort(function(a,b2){return b2.depth-a.depth;});
          for(var si=0;si<structs.length;si++){
            var st=structs[si].s;
            var colTop=st.alliance==='blue'?'rgba(62,135,235,0.34)':(st.alliance==='red'?'rgba(220,78,78,0.28)':'rgba(148,175,202,0.30)');
            var colSide=st.alliance==='blue'?'rgba(38,94,180,0.26)':(st.alliance==='red'?'rgba(165,54,54,0.22)':'rgba(98,125,152,0.24)');
            var colEdge=st.alliance==='blue'?'rgba(130,192,255,0.65)':(st.alliance==='red'?'rgba(245,142,142,0.5)':'rgba(195,214,232,0.55)');
            drawPrism(st.plan,st.z0,st.z1,W,H,b,colTop,colSide,colEdge);
          }
          // Motion sketch keyframes
          var rc=active.roughCut;
          var stepIdx=0;
          var botX=0,botY=0,botZ=0,botAng=0,botL=rc.botBoxM[0],botW=rc.botBoxM[1],botH=rc.botBoxM[2];
          var piecePos=null;
          if(rc.mode==='piece-cycle'){
            var pathPts=rc.path||[[rc.pickup.xyz[0],rc.pickup.xyz[1],0]];
            var retPts=Array.isArray(rc.returnPath)&&rc.returnPath.length>=2?rc.returnPath:null;
            // Dashed floor path (outbound + return loop if present)
            ctx.strokeStyle='rgba(255,178,130,0.75)';ctx.lineWidth=2.4;ctx.setLineDash([7,5]);
            ctx.beginPath();
            for(var pi=0;pi<pathPts.length;pi++){var pp=project(pathPts[pi][0],pathPts[pi][1],(pathPts[pi][2]||0)+0.04,W,H,b);if(pi===0)ctx.moveTo(pp[0],pp[1]);else ctx.lineTo(pp[0],pp[1]);}
            ctx.stroke();ctx.setLineDash([]);
            if(retPts){
              ctx.strokeStyle='rgba(125,211,252,0.65)';ctx.lineWidth=2.0;ctx.setLineDash([5,5]);
              ctx.beginPath();
              for(var ri=0;ri<retPts.length;ri++){var rp=project(retPts[ri][0],retPts[ri][1],(retPts[ri][2]||0)+0.04,W,H,b);if(ri===0)ctx.moveTo(rp[0],rp[1]);else ctx.lineTo(rp[0],rp[1]);}
              ctx.stroke();ctx.setLineDash([]);
            }
            // Pickup & Goal markers
            var pk=project(rc.pickup.xyz[0],rc.pickup.xyz[1],0.05,W,H,b);
            var gl=project(rc.goal.xyz[0],rc.goal.xyz[1],rc.goal.xyz[2],W,H,b);
            ctx.fillStyle='#57d9a3';ctx.beginPath();ctx.arc(pk[0],pk[1],7,0,Math.PI*2);ctx.fill();
            ctx.fillStyle='#ff8f40';ctx.beginPath();ctx.arc(gl[0],gl[1],8,0,Math.PI*2);ctx.fill();
            ctx.font='700 12px "IBM Plex Mono",monospace';ctx.fillStyle='#c4f5df';ctx.fillText('PICKUP',pk[0]+10,pk[1]+4);
            ctx.fillStyle='#ffd2b0';ctx.fillText('GOAL: '+rc.goal.label,gl[0]+11,gl[1]+4);
            var startPos=pathPts[0], endPos=pathPts[pathPts.length-1];
            if(retPts){
              var outStartYaw=pathPts.length>=2?Math.atan2(pathPts[1][1]-startPos[1],pathPts[1][0]-startPos[0]):0;
              var pkDx=rc.pickup.xyz[0]-startPos[0], pkDy=rc.pickup.xyz[1]-startPos[1];
              var pkYaw=Math.hypot(pkDx,pkDy)>1e-3?Math.atan2(pkDy,pkDx):outStartYaw;
              var outEndYaw=pathPts.length>=2?Math.atan2(endPos[1]-pathPts[pathPts.length-2][1],endPos[0]-pathPts[pathPts.length-2][0]):outStartYaw;
              var glYaw=Math.atan2(rc.goal.xyz[1]-endPos[1],rc.goal.xyz[0]-endPos[0]);
              var retEndYaw=Math.atan2(retPts[retPts.length-1][1]-retPts[retPts.length-2][1],retPts[retPts.length-1][0]-retPts[retPts.length-2][0]);
              if(u<0.14){
                stepIdx=0;
                var tc0=smooth(u/0.14);
                botX=startPos[0]; botY=startPos[1]; botZ=startPos[2]||0; botAng=lerpAngle(pkYaw,outStartYaw,tc0);
                piecePos=[lerp(rc.pickup.xyz[0],botX,tc0),lerp(rc.pickup.xyz[1],botY,tc0),lerp(rc.pickup.xyz[2],botZ+botH+rc.piece.radiusM,tc0)];
              }else if(u<0.48){
                stepIdx=1;
                var epOut=evalPath(pathPts,smooth((u-0.14)/0.34));
                botX=epOut.x; botY=epOut.y; botZ=epOut.z; botAng=epOut.ang;
                piecePos=[botX,botY,botZ+botH+rc.piece.radiusM];
              }else if(u<0.64){
                stepIdx=2;
                var tc2=smooth((u-0.48)/0.16);
                botX=endPos[0]; botY=endPos[1]; botZ=endPos[2]||0; botAng=lerpAngle(outEndYaw,glYaw,Math.min(1,tc2*3));
                var zS=botZ+botH+rc.piece.radiusM, zE=rc.goal.xyz[2], zP=rc.goal.arcZ||Math.max(zS,zE)+0.5;
                var zA=(1-tc2)*(1-tc2)*zS + 2*(1-tc2)*tc2*zP + tc2*tc2*zE;
                piecePos=[lerp(botX,rc.goal.xyz[0],tc2), lerp(botY,rc.goal.xyz[1],tc2), zA];
                ctx.strokeStyle='rgba(255,210,120,0.65)';ctx.lineWidth=1.8;ctx.setLineDash([4,4]);ctx.beginPath();
                for(var k=0;k<=14;k++){var tk=k/14;var zk=(1-tk)*(1-tk)*zS+2*(1-tk)*tk*zP+tk*tk*zE;var kp=project(lerp(botX,rc.goal.xyz[0],tk),lerp(botY,rc.goal.xyz[1],tk),zk,W,H,b);if(k===0)ctx.moveTo(kp[0],kp[1]);else ctx.lineTo(kp[0],kp[1]);}
                ctx.stroke();ctx.setLineDash([]);
              }else if(u<0.95){
                stepIdx=3;
                var epRet=evalPath(retPts,smooth((u-0.64)/0.31));
                botX=epRet.x; botY=epRet.y; botZ=epRet.z; botAng=epRet.ang;
                piecePos=[rc.pickup.xyz[0],rc.pickup.xyz[1],rc.pickup.xyz[2]];
              }else{
                stepIdx=3;
                var tc4=smooth((u-0.95)/0.05);
                botX=startPos[0]; botY=startPos[1]; botZ=startPos[2]||0; botAng=lerpAngle(retEndYaw,pkYaw,tc4);
                piecePos=[rc.pickup.xyz[0],rc.pickup.xyz[1],rc.pickup.xyz[2]];
              }
            }else if(u<0.18){
              stepIdx=0;
              var t0=smooth(u/0.18);
              botX=lerp(startPos[0]-0.75,startPos[0],t0); botY=startPos[1]; botAng=0;
              piecePos=[rc.pickup.xyz[0],rc.pickup.xyz[1],rc.pickup.xyz[2]];
            }else if(u<0.32){
              stepIdx=1;
              var t1=smooth((u-0.18)/0.14);
              botX=startPos[0]; botY=startPos[1]; botAng=Math.atan2(endPos[1]-startPos[1],endPos[0]-startPos[0]);
              piecePos=[lerp(rc.pickup.xyz[0],botX,t1),lerp(rc.pickup.xyz[1],botY,t1),lerp(rc.pickup.xyz[2],botH+rc.piece.radiusM,t1)];
            }else if(u<0.72){
              stepIdx=2;
              var ep=evalPath(pathPts,smooth((u-0.32)/0.40));
              botX=ep.x; botY=ep.y; botZ=ep.z; botAng=ep.ang;
              piecePos=[botX,botY,botZ+botH+rc.piece.radiusM];
            }else if(u<0.92){
              stepIdx=3;
              var t3=smooth((u-0.72)/0.20);
              botX=endPos[0]; botY=endPos[1]; botAng=Math.atan2(rc.goal.xyz[1]-botY,rc.goal.xyz[0]-botX);
              var zStart=botH+rc.piece.radiusM, zEnd=rc.goal.xyz[2], zPeak=rc.goal.arcZ||Math.max(zStart,zEnd)+0.5;
              var zArc=(1-t3)*(1-t3)*zStart + 2*(1-t3)*t3*zPeak + t3*t3*zEnd;
              piecePos=[lerp(botX,rc.goal.xyz[0],t3), lerp(botY,rc.goal.xyz[1],t3), zArc];
              // Dotted launch arc
              ctx.strokeStyle='rgba(255,210,120,0.65)';ctx.lineWidth=1.8;ctx.setLineDash([4,4]);ctx.beginPath();
              for(var k=0;k<=14;k++){var tk=k/14;var zk=(1-tk)*(1-tk)*zStart+2*(1-tk)*tk*zPeak+tk*tk*zEnd;var kp=project(lerp(botX,rc.goal.xyz[0],tk),lerp(botY,rc.goal.xyz[1],tk),zk,W,H,b);if(k===0)ctx.moveTo(kp[0],kp[1]);else ctx.lineTo(kp[0],kp[1]);}
              ctx.stroke();ctx.setLineDash([]);
            }else{
              stepIdx=3;
              botX=endPos[0]; botY=endPos[1]; botAng=Math.atan2(rc.goal.xyz[1]-botY,rc.goal.xyz[0]-botX);
              piecePos=[rc.goal.xyz[0],rc.goal.xyz[1],rc.goal.xyz[2]];
            }
          }else if(rc.mode==='climb'){
            var stP=rc.start.xyz, dkP=rc.dock.xyz;
            var pA=project(stP[0],stP[1],0.04,W,H,b), pD=project(dkP[0],dkP[1],0.04,W,H,b), pTop=project(dkP[0],dkP[1],rc.climbZ,W,H,b);
            ctx.strokeStyle='rgba(255,178,130,0.75)';ctx.lineWidth=2.4;ctx.setLineDash([7,5]);
            ctx.beginPath();ctx.moveTo(pA[0],pA[1]);ctx.lineTo(pD[0],pD[1]);ctx.lineTo(pTop[0],pTop[1]);ctx.stroke();ctx.setLineDash([]);
            ctx.fillStyle='#ff8f40';ctx.beginPath();ctx.arc(pTop[0],pTop[1],7,0,Math.PI*2);ctx.fill();
            ctx.font='700 12px "IBM Plex Mono",monospace';ctx.fillStyle='#ffd2b0';ctx.fillText('CLIMB: '+rc.climbZ.toFixed(2)+' m',pTop[0]+10,pTop[1]+4);
            if(u<0.45){
              stepIdx=0; var tc=smooth(u/0.45);
              botX=lerp(stP[0],dkP[0],tc); botY=lerp(stP[1],dkP[1],tc); botZ=0; botAng=Math.atan2(dkP[1]-stP[1],dkP[0]-stP[0]);
            }else if(u<0.58){
              stepIdx=1; botX=dkP[0]; botY=dkP[1]; botZ=0; botAng=Math.atan2(dkP[1]-stP[1],dkP[0]-stP[0]);
            }else{
              stepIdx=2; var tl=smooth((u-0.58)/0.32);
              botX=dkP[0]; botY=dkP[1]; botZ=lerp(0,rc.climbZ,tl); botAng=Math.atan2(dkP[1]-stP[1],dkP[0]-stP[0]);
            }
          }else if(rc.mode==='traversal'){
            var sT=rc.start.xyz, mT=rc.crossing.xyz, eT=rc.end.xyz;
            var p1=project(sT[0],sT[1],0.04,W,H,b), p2=project(mT[0],mT[1],mT[2]+0.04,W,H,b), p3=project(eT[0],eT[1],0.04,W,H,b);
            ctx.strokeStyle='rgba(255,178,130,0.8)';ctx.lineWidth=2.5;ctx.setLineDash([7,5]);
            ctx.beginPath();ctx.moveTo(p1[0],p1[1]);ctx.lineTo(p2[0],p2[1]);ctx.lineTo(p3[0],p3[1]);ctx.stroke();ctx.setLineDash([]);
            if(rc.crossing.ceilingZ){
              var bar=boxPlan(mT[0],mT[1],0.35,1.4,0);
              drawPrism(bar,rc.crossing.ceilingZ,rc.crossing.ceilingZ+0.12,W,H,b,'rgba(255,143,64,0.85)','rgba(210,100,30,0.75)','#ffd2b0');
              var lbl=project(mT[0],mT[1],rc.crossing.ceilingZ+0.22,W,H,b);
              ctx.font='700 12px "IBM Plex Mono",monospace';ctx.fillStyle='#ffd2b0';ctx.fillText('CEILING '+rc.crossing.ceilingZ+' m',lbl[0]+10,lbl[1]);
            }
            var tr=smooth(u<0.88?u/0.88:1);
            stepIdx=tr<0.32?0:(tr<0.68?1:2);
            botX=lerp(sT[0],eT[0],tr); botY=lerp(sT[1],eT[1],tr); botAng=Math.atan2(eT[1]-sT[1],eT[0]-sT[0]);
            var bumpLift=mT[2]>0.02?Math.max(0,1-Math.abs(tr-0.5)*4.2)*mT[2]:0;
            botZ=bumpLift;
          }
          // Draw Rough Robot Shape (translucent cyan/blue rough block)
          var bp=boxPlan(botX,botY,botL,botW,botAng);
          drawPrism(bp,botZ,botZ+botH,W,H,b,'rgba(56,189,248,0.78)','rgba(14,116,144,0.68)','#e0f7ff');
          var bl=project(botX,botY,botZ+botH+0.18,W,H,b);
          ctx.font='700 11px "IBM Plex Mono",monospace';ctx.fillStyle='#e0f7ff';ctx.fillText('ROUGH BOT ('+botH.toFixed(2)+' m)',bl[0]-52,bl[1]-6);
          // Draw Game Piece
          if(piecePos){
            var gp=project(piecePos[0],piecePos[1],piecePos[2],W,H,b);
            var gr=Math.max(6,rc.piece.radiusM*58*cam.zoom);
            ctx.fillStyle='#facc15';ctx.strokeStyle='#713f12';ctx.lineWidth=2;
            ctx.beginPath();ctx.arc(gp[0],gp[1],gr,0,Math.PI*2);ctx.fill();ctx.stroke();
          }
          // Highlight active step pill
          var pills=stepsEl.querySelectorAll('.cp-sketch-step');
          for(var idx=0;idx<pills.length;idx++)pills[idx].classList.toggle('active',idx===stepIdx);
        }
        function tick(ts){
          if(!dlg.open){raf=0;return;}
          if(!lastTs)lastTs=ts;
          var dt=(ts-lastTs)/1000;lastTs=ts;
          if(playing){u=(u+dt/6.4)%1;rangeEl.value=String(Math.round(u*1000));}
          renderFrame();
          raf=requestAnimationFrame(tick);
        }
        function openSketch(motionId){
          if(!syncRefs())return;
          active=DATA.motions&&DATA.motions[motionId];
          if(!active)return;
          titleEl.textContent=active.title;
          stepsEl.innerHTML=(active.roughCut.steps||[]).map(function(s){return '<span class="cp-sketch-step">'+s.replace(/</g,'&lt;')+'</span>';}).join('');
          u=0;playing=true;lastTs=0;playBtn.textContent='⏸ Pause';rangeEl.value='0';
          dlg.showModal();resize();renderFrame();
          if(!raf)raf=requestAnimationFrame(tick);
        }
        function bindSketchControls(){
          if(!syncRefs()||dlg.dataset.bound==='1')return;
          dlg.dataset.bound='1';
          dlg.addEventListener('close',function(){if(raf){cancelAnimationFrame(raf);raf=0;}active=null;});
          dlg.addEventListener('click',function(e){if(e.target===dlg)dlg.close();});
          closeBtn.addEventListener('click',function(){dlg.close();});
          playBtn.addEventListener('click',function(){playing=!playing;playBtn.textContent=playing?'⏸ Pause':'▶ Play';});
          viewBtn.addEventListener('click',function(){topDown=!topDown;viewBtn.textContent=topDown?'3D Iso View':'Top-Down 2D';renderFrame();});
          rangeEl.addEventListener('input',function(){playing=false;playBtn.textContent='▶ Play';u=Number(rangeEl.value)/1000;renderFrame();});
          canvas.addEventListener('pointerdown',function(e){drag={x:e.clientX,y:e.clientY,yaw:cam.yaw,pitch:cam.pitch};canvas.setPointerCapture(e.pointerId);});
          canvas.addEventListener('pointermove',function(e){if(!drag||topDown)return;cam.yaw=drag.yaw-(e.clientX-drag.x)*0.008;cam.pitch=Math.max(0.18,Math.min(1.35,drag.pitch+(e.clientY-drag.y)*0.007));renderFrame();});
          canvas.addEventListener('pointerup',function(){drag=null;});
          canvas.addEventListener('wheel',function(e){e.preventDefault();cam.zoom=Math.max(0.55,Math.min(2.2,cam.zoom*(e.deltaY>0?0.92:1.08)));renderFrame();},{passive:false});
        }
        bindSketchControls();
        if(!window.__agentFrcSketchDelegated){
          window.__agentFrcSketchDelegated=true;
          document.addEventListener('click',function(e){
            var btn=e.target&&e.target.closest?e.target.closest('button.cp-sketch-btn'):null;
            if(!btn)return;
            bindSketchControls();
            openSketch(btn.dataset.sketchMotion);
          });
          window.addEventListener('resize',function(){if(dlg&&dlg.open){resize();renderFrame();}});
        }
        window.__agentFrcBindSketchModal=bindSketchControls;
        window.__agentFrcBindModals=function(){bindSketchControls();if(typeof window.__agentFrcBindReplayModal==='function')window.__agentFrcBindReplayModal();};
      })();</script>`
    : '';
  const modalHtml = hasReplays
    ? `<dialog class="cp-replay-modal" id="cp-replay-modal" aria-label="3D motion preview">
        <div class="cp-replay-modal-shell">
          <div class="cp-replay-modal-bar">
            <h3 class="cp-replay-modal-title" id="cp-replay-modal-title">3D Motion Preview</h3>
            <div class="cp-replay-modal-actions">
              <a class="cp-replay-modal-btn" id="cp-replay-modal-open" href="${esc(replayHrefPrefix)}" target="_blank" rel="noopener">Open Full Tab ↗</a>
              <button type="button" class="cp-replay-modal-btn close" id="cp-replay-modal-close">✕ Close (Esc)</button>
            </div>
          </div>
          <div class="cp-replay-modal-stage" id="cp-replay-modal-stage"></div>
        </div>
      </dialog>
      <script>(function(){function bindReplayModal(){var dlg=document.getElementById('cp-replay-modal');if(!dlg||dlg.dataset.bound==='1')return;dlg.dataset.bound='1';var closeBtn=document.getElementById('cp-replay-modal-close');function clearStage(){var st=document.getElementById('cp-replay-modal-stage');if(st)st.innerHTML='';}dlg.addEventListener('close',clearStage);dlg.addEventListener('click',function(e){if(e.target===dlg)dlg.close();});if(closeBtn)closeBtn.addEventListener('click',function(){dlg.close();});}bindReplayModal();if(!window.__agentFrcReplayDelegated){window.__agentFrcReplayDelegated=true;document.addEventListener('click',function(e){var link=e.target&&e.target.closest?e.target.closest('a.cp-watch-btn'):null;if(!link||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button!==0)return;var dlg=document.getElementById('cp-replay-modal');if(!dlg||typeof dlg.showModal!=='function')return;bindReplayModal();e.preventDefault();var url=link.getAttribute('href')||'';var titleEl=document.getElementById('cp-replay-modal-title');var openEl=document.getElementById('cp-replay-modal-open');var stage=document.getElementById('cp-replay-modal-stage');if(titleEl)titleEl.textContent=link.dataset.motionTitle||'3D Motion Preview';if(openEl)openEl.setAttribute('href',url);if(stage){var f=document.createElement('iframe');f.className='cp-replay-modal-iframe';f.src=url;f.title=link.dataset.motionTitle||'3D motion preview';stage.innerHTML='';stage.appendChild(f);}dlg.showModal();});}window.__agentFrcBindReplayModal=bindReplayModal;window.__agentFrcBindModals=function(){if(typeof window.__agentFrcBindSketchModal==='function')window.__agentFrcBindSketchModal();bindReplayModal();};})();</script>`
    : '';
  return [
    renderCp1Section(state, {hasReplays, replayHrefPrefix, allRuns, isHidden: Boolean(resolvedActive && resolvedActive !== 'cp1')}),
    renderCp2Section(state, {hasReplays, replayHrefPrefix, allRuns, isHidden: Boolean(resolvedActive && resolvedActive !== 'cp2')}),
    renderCp3Section(state, {hasReplays, replayHrefPrefix, allRuns, isHidden: Boolean(resolvedActive && resolvedActive !== 'cp3')}),
    sketchModalHtml,
    modalHtml,
  ].filter(Boolean).join('\n');
}
