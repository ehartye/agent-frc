// Pure helper for identifying statistically tied Pareto co-leaders in concept studies.
// Kept in a leaf module so concept-results-page.mjs never imports concept-select.mjs (which
// imports concept-tournament.mjs and would create a top-level-await ESM deadlock on --html).

export function computeCoLeaders(results) {
  if (results?.leaderSeparatedFromRunnerUp !== false) return [];
  const ranking = Array.isArray(results?.ranking) ? results.ranking : [];
  if (!ranking.length) return [];
  const top = ranking[0];
  const topCI = Array.isArray(top.marginCI95) && top.marginCI95.length === 2 && top.marginCI95.every(Number.isFinite) ? top.marginCI95 : null;
  const topSE = Number.isFinite(top.pairedSE) ? top.pairedSE : 0;
  const overlapsTop = r => {
    if (r.id === top.id) return true;
    const gap = Math.abs((top.meanMargin ?? 0) - (r.meanMargin ?? 0));
    const rCI = Array.isArray(r.marginCI95) && r.marginCI95.length === 2 && r.marginCI95.every(Number.isFinite) ? r.marginCI95 : null;
    if (topCI && rCI) return rCI[1] >= topCI[0] - 1e-9 && topCI[1] >= rCI[0] - 1e-9;
    const rSE = Number.isFinite(r.pairedSE) ? r.pairedSE : 0;
    const noise = Math.max(topSE, rSE) * 2.0;
    return noise > 0 ? gap <= noise + 1e-9 : gap <= 1e-9;
  };
  let list = ranking.filter(r => r.pareto === true && overlapsTop(r));
  if (list.length < 2) {
    const overlapping = ranking.filter(overlapsTop);
    list = overlapping.length >= 2 ? overlapping : ranking.slice(0, Math.min(2, ranking.length));
  }
  return list.map(r => ({
    id: r.id,
    concept: r.concept ?? null,
    rank: r.rank ?? null,
    meanMargin: r.meanMargin ?? null,
    worstMargin: r.worstMargin ?? null,
    meanRp: Number.isFinite(r.meanRp) ? r.meanRp : null,
    pairedSE: Number.isFinite(r.pairedSE) ? r.pairedSE : null,
    marginCI95: Array.isArray(r.marginCI95) ? r.marginCI95 : null,
    pareto: r.pareto ?? null,
    featureCount: r.featureCount ?? null,
    turret: r.costSignals?.turret ?? false,
    massLbMax: r.costSignals?.massLbMax ?? r.massLb?.max ?? null,
  }));
}
