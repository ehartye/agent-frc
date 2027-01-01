// Pure helper for identifying statistically tied co-leaders in concept studies.
// Kept in a leaf module so concept-results-page.mjs never imports concept-select.mjs (which
// imports concept-tournament.mjs and would create a top-level-await ESM deadlock on --html).

export function computeCoLeaders(results) {
  if (results?.leaderSeparatedFromRunnerUp !== false) return [];
  const ranking = Array.isArray(results?.ranking) ? results.ranking : [];
  if (!ranking.length) return [];
  const top = ranking[0];
  const topSE = Number.isFinite(top.pairedSE) ? top.pairedSE : 0;
  const tiedWithTop = r => {
    if (r.id === top.id) return true;
    if (typeof r.statisticallyTiedWithLeader === 'boolean') {
      return r.statisticallyTiedWithLeader === true;
    }
    // Legacy fallback only when statisticallyTiedWithLeader is absent.
    // Never use unpaired marginal CI overlap (rCI[1] >= topCI[0]).
    const gap = Math.abs((top.meanMargin ?? 0) - (r.meanMargin ?? 0));
    const rSE = Number.isFinite(r.pairedSE) ? r.pairedSE : 0;
    return gap <= 1.96 * Math.max(topSE, rSE) + 1e-9;
  };
  return ranking.filter(tiedWithTop).map(r => ({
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
    ...(Number.isFinite(r.pairedGapFromLeader) ? {pairedGapFromLeader: r.pairedGapFromLeader} : {}),
    ...(Number.isFinite(r.pairedGapSE) ? {pairedGapSE: r.pairedGapSE} : {}),
  }));
}
