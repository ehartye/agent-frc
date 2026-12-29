// Deterministic diminishing-returns knee analyzer & motion narrative verifier for Kickoff CP2.

const round3 = n => Number(Number(n).toFixed(3));

function normalizePoint(pt) {
  const value = Number(pt?.value);
  const meanPts = Number(pt?.meanPts ?? pt?.meanMargin);
  const sePts = Number(pt?.sePts ?? pt?.pairedSE ?? pt?.se ?? 0);
  if (!Number.isFinite(value) || !Number.isFinite(meanPts)) {
    throw Error('Every curve point requires finite numeric value and meanPts.');
  }
  return {
    value: round3(value),
    meanPts: round3(meanPts),
    sePts: Number.isFinite(sePts) && sePts >= 0 ? round3(sePts) : 0,
    ...(pt?.dominantBucket !== undefined ? {dominantBucket: pt.dominantBucket} : {}),
    ...(Number.isFinite(pt?.dominantShare) ? {dominantShare: round3(pt.dominantShare)} : {}),
  };
}

/**
 * Analyze a 1D parameter sweep curve ordered worse -> better along `betterDirection`.
 * Computes deterministic diminishing-returns knee (earliest point where remaining gain
 * to best <= tau or marginal slope drops < 25% of initial slope).
 */
export function analyzeMotionCurve({id, pointer, label, unit = '', betterDirection = 'higher', points = []} = {}) {
  if (!id || typeof id !== 'string') throw Error('analyzeMotionCurve requires a non-empty string id.');
  if (!pointer || typeof pointer !== 'string') throw Error('analyzeMotionCurve requires a non-empty string pointer.');
  if (betterDirection !== 'higher' && betterDirection !== 'lower') {
    throw Error(`betterDirection must be "higher" or "lower", got "${betterDirection}".`);
  }
  if (!Array.isArray(points) || points.length === 0) {
    throw Error(`Curve "${id}" requires at least one point.`);
  }

  const normalized = points.map(normalizePoint);
  // Order worse -> better along betterDirection.
  const ordered = [...normalized].sort((a, b) =>
    betterDirection === 'higher' ? a.value - b.value : b.value - a.value,
  );

  const firstMean = ordered[0].meanPts;
  const bestMean = Math.max(...ordered.map(p => p.meanPts));
  const totalGain = bestMean - firstMean;
  const maxSe = Math.max(0, ...ordered.map(p => p.sePts));
  const tau = Math.max(1.5 * maxSe, 0.15 * Math.abs(totalGain), 1.5);

  const slopeBetween = (a, b) => {
    const dx = Math.abs(b.value - a.value);
    const dy = b.meanPts - a.meanPts;
    return dx > 1e-12 ? dy / dx : dy;
  };

  const initialSlope = ordered.length >= 2 ? slopeBetween(ordered[0], ordered[1]) : 0;

  let kneeIndex = ordered.length - 1;
  for (let i = 0; i < ordered.length; i++) {
    const remainingToBest = bestMean - ordered[i].meanPts;
    if (remainingToBest <= tau + 1e-9) {
      kneeIndex = i;
      break;
    }
    if (i >= 1 && i < ordered.length - 1 && initialSlope > 1e-9) {
      const nextSlope = slopeBetween(ordered[i], ordered[i + 1]);
      if (nextSlope < 0.25 * initialSlope) {
        kneeIndex = i;
        break;
      }
    }
  }

  const kneePt = ordered[kneeIndex];
  const gainToKneePts = round3(kneePt.meanPts - firstMean);
  const marginalGainBeyondKneePts = round3(bestMean - kneePt.meanPts);

  return {
    id,
    pointer,
    label: label ?? id,
    unit: String(unit ?? ''),
    betterDirection,
    points: ordered,
    kneeValue: kneePt.value,
    kneeIndex,
    gainToKneePts,
    marginalGainBeyondKneePts,
    dominantBottleneckAtKnee: kneePt.dominantBucket ?? null,
    dominantBottleneckShare: kneePt.dominantShare ?? null,
  };
}

function inferDirectionFromPointer(pointer) {
  const parts = String(pointer ?? '').split('/').filter(Boolean);
  const field = parts.at(-2) ?? parts.at(-1) ?? '';
  if (['secondsPerPiece', 'transferTime', 'climbTime', 'cycleTime', 'cycleS'].includes(field)) return 'lower';
  return 'higher';
}

function inferUnitFromPointer(pointer) {
  const parts = String(pointer ?? '').split('/').filter(Boolean);
  if (parts[0] === 'storage' && parts[1] === 'capacity') return 'pieces';
  const field = parts.at(-2) ?? parts.at(-1) ?? '';
  if (field === 'topSpeed') return 'm/s';
  if (field === 'accel') return 'm/s2';
  if (field === 'rotation') return 'deg/s';
  if (['secondsPerPiece', 'transferTime', 'climbTime'].includes(field)) return 's';
  if (/Fraction$/.test(field)) return '1';
  return '';
}

/**
 * Extract analyzed curves from either:
 * 1) an agent-frc/concept-results@1 sweep document, or
 * 2) a concept-rehearsal study JSON containing `curves` or `sweeps`.
 */
export function extractCurvesFromStudy(doc) {
  if (!doc || typeof doc !== 'object') throw Error('extractCurvesFromStudy expects a JSON object.');

  // Case 1: explicit curves or sweeps array (concept-rehearsal study format)
  if (Array.isArray(doc.curves) && doc.curves.length) {
    return doc.curves.map((c, idx) =>
      analyzeMotionCurve({
        id: c.id ?? `curve-${idx + 1}`,
        pointer: c.pointer ?? `/sweep/${idx}`,
        label: c.label ?? c.id ?? `Curve ${idx + 1}`,
        unit: c.unit ?? inferUnitFromPointer(c.pointer),
        betterDirection: c.betterDirection ?? inferDirectionFromPointer(c.pointer),
        points: c.points ?? [],
      }),
    );
  }
  if (Array.isArray(doc.sweeps) && doc.sweeps.length) {
    return doc.sweeps.map((s, idx) =>
      analyzeMotionCurve({
        id: s.id ?? `sweep-${idx + 1}`,
        pointer: s.pointer ?? `/sweep/${idx}`,
        label: s.label ?? s.id ?? `Sweep ${idx + 1}`,
        unit: s.unit ?? inferUnitFromPointer(s.pointer),
        betterDirection: s.betterDirection ?? inferDirectionFromPointer(s.pointer),
        points: s.points ?? [],
      }),
    );
  }

  // Case 2: agent-frc/concept-results@1 sweep output
  if (doc.schema === 'agent-frc/concept-results@1' && Array.isArray(doc.competitiveRanges)) {
    const curves = [];
    for (const cr of doc.competitiveRanges) {
      if (!Array.isArray(cr?.margins) || cr.margins.length < 2) continue;
      const role = cr.role ?? 'candidate';
      const pointer = cr.pointer;
      const id = `${role}:${pointer.replace(/^\/+/, '').replace(/\//g, '.')}`;
      curves.push(
        analyzeMotionCurve({
          id,
          pointer,
          label: `${role} ${pointer}`,
          unit: inferUnitFromPointer(pointer),
          betterDirection: cr.betterDirection ?? inferDirectionFromPointer(pointer),
          points: cr.margins.map(m => ({
            value: m.value,
            meanPts: m.meanMargin,
            sePts: m.sePts ?? m.pairedSE ?? 0,
            ...(m.dominantBucket !== undefined ? {dominantBucket: m.dominantBucket} : {}),
            ...(m.dominantShare !== undefined ? {dominantShare: m.dominantShare} : {}),
          })),
        }),
      );
    }
    return curves;
  }

  return [];
}

/**
 * Verify that every diminishingReturns[] claim in a motion study narrative references
 * an actual curveId & pointer in curves[] AND its thresholdValue lies within the
 * adjacent swept bracket containing kneeValue.
 */
export function verifyMotionNarrative(studyEntry) {
  const issues = [];
  if (!studyEntry || typeof studyEntry !== 'object') {
    return {ok: false, issues: ['Study entry must be an object.']};
  }
  const curves = Array.isArray(studyEntry.curves) ? studyEntry.curves : [];
  if (!curves.length) {
    issues.push(`Motion "${studyEntry.motionId ?? 'unknown'}" has no analyzed curves.`);
  }
  const narrative = studyEntry.narrative;
  if (!narrative || typeof narrative !== 'object') {
    issues.push(`Motion "${studyEntry.motionId ?? 'unknown'}" is missing narrative.`);
    return {ok: false, issues};
  }
  if (typeof narrative.summary !== 'string' || !narrative.summary.trim()) {
    issues.push(`Motion "${studyEntry.motionId ?? 'unknown'}" narrative.summary must be non-empty.`);
  }
  if (typeof narrative.archetypeImplications !== 'string' || !narrative.archetypeImplications.trim()) {
    issues.push(`Motion "${studyEntry.motionId ?? 'unknown'}" narrative.archetypeImplications must be non-empty.`);
  }
  if (!Array.isArray(narrative.diminishingReturns)) {
    issues.push(`Motion "${studyEntry.motionId ?? 'unknown'}" narrative.diminishingReturns must be an array.`);
    return {ok: false, issues};
  }

  const curveById = new Map(curves.map(c => [c.id, c]));
  for (let i = 0; i < narrative.diminishingReturns.length; i++) {
    const claim = narrative.diminishingReturns[i];
    const tag = `diminishingReturns[${i}]`;
    if (!claim || typeof claim !== 'object') {
      issues.push(`${tag} must be an object.`);
      continue;
    }
    const curve = curveById.get(claim.curveId);
    if (!curve) {
      issues.push(`${tag} references unknown curveId "${claim.curveId}".`);
      continue;
    }
    if (claim.pointer !== curve.pointer) {
      issues.push(`${tag} pointer "${claim.pointer}" does not match curve "${curve.id}" pointer "${curve.pointer}".`);
    }
    const threshold = Number(claim.thresholdValue);
    if (!Number.isFinite(threshold)) {
      issues.push(`${tag} thresholdValue must be a finite number.`);
      continue;
    }
    const pts = Array.isArray(curve.points) ? curve.points : [];
    const k = Number.isInteger(curve.kneeIndex) ? curve.kneeIndex : pts.findIndex(p => p.value === curve.kneeValue);
    if (k < 0 || k >= pts.length) {
      issues.push(`${tag} curve "${curve.id}" has invalid kneeIndex (${curve.kneeIndex}).`);
      continue;
    }
    const loIdx = Math.max(0, k - 1);
    const hiIdx = Math.min(pts.length - 1, k + 1);
    const bracketVals = [pts[loIdx].value, pts[k].value, pts[hiIdx].value];
    const minVal = Math.min(...bracketVals);
    const maxVal = Math.max(...bracketVals);
    if (threshold < minVal - 1e-9 || threshold > maxVal + 1e-9) {
      issues.push(
        `${tag} thresholdValue ${threshold} for curve "${curve.id}" lies outside the swept knee bracket [${minVal}, ${maxVal}] around kneeValue ${curve.kneeValue}.`,
      );
    }
  }

  return {ok: issues.length === 0, issues};
}
