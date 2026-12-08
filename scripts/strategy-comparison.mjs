const label = value => typeof value === 'string' && value.trim().length > 0;

export function studyRows(rows, name, minimum = 1, maximum = 32) {
  if (!Array.isArray(rows) || rows.length < minimum || rows.length > maximum ||
      rows.some(row => !row || !label(row.id)) || new Set(rows.map(row => row.id)).size !== rows.length)
    throw Error('Expected '+minimum+'–'+maximum+' distinct '+name+' IDs.');
  return rows;
}

// Adds regret and the change from the first (baseline) role to each cell, then summarizes every role.
// cells holds one playRoleCell result for every role in every context, contexts outermost as compareRoles plays them.
export function summarizeComparison(prepared, cells) {
  const {profile,side,roles,contexts}=prepared;
  const best = new Map(contexts.map(c=>[c.id,Math.max(...cells.filter(r=>r.context===c.id).map(r=>r.margin))]));
  for (const cell of cells) cell.regret = best.get(cell.context)-cell.margin;
  for (const cell of cells) {
    const baseline=cells.find(peer=>peer.context===cell.context && peer.role===roles[0].id);
    cell.marginalAlliancePoints=cell.score[side]-baseline.score[side];
    cell.marginChange=cell.margin-baseline.margin;
  }
  const summaries = roles.map(role=>{
    const row = cells.filter(cell=>cell.role===role.id);
    return {id:role.id,basis:role.basis,worstMargin:Math.min(...row.map(s=>s.margin)),
      maximumRegret:Math.max(...row.map(s=>s.regret))};
  });
  const tippingPoints=[];
  for(let x=0;x<contexts.length;x++)for(let y=x+1;y<contexts.length;y++){
    const pair=[contexts[x].id,contexts[y].id];
    const payoff=(role,context)=>cells.find(c=>c.context===context&&c.role===role.id)?.margin;
    for(let a=0;a<roles.length;a++)for(let b=a+1;b<roles.length;b++){
      const gaps=pair.map(c=>{
        const pa=payoff(roles[a],c), pb=payoff(roles[b],c);
        return Number.isFinite(pa) && Number.isFinite(pb) ? pa-pb : null;
      });
      if(gaps[0]!==null && gaps[1]!==null && gaps[0]*gaps[1]<0)tippingPoints.push({contexts:pair,roles:[roles[a].id,roles[b].id],
        shareOfSecondContext:gaps[0]/(gaps[0]-gaps[1]),marginDifferences:gaps});
    }
  }
  const maximin = Math.max(...summaries.map(r=>r.worstMargin));
  const minimaxRegret = Math.min(...summaries.map(r=>r.maximumRegret));
  return {schema:'agent-frc/alliance-comparison@1', game:profile.game, edition:profile.edition, side,
    contexts, cells, tippingPoints, roles:summaries, maximin:summaries.filter(r=>r.worstMargin===maximin).map(r=>r.id),
    minimaxRegret:summaries.filter(r=>r.maximumRegret===minimaxRegret).map(r=>r.id),
    scope:'Prescribed field behavior and scoring criteria for the supplied match contexts. No opponent probability or physical scoring reliability is inferred.'};
}
