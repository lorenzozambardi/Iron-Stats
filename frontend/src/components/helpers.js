// Helper to format rest times using ' for minutes and " for seconds, avoiding fractions
export const isWeekInRange = (weekNum, fromVal, toVal) => {
  if (fromVal !== 'all' && weekNum < parseInt(fromVal, 10)) return false;
  if (toVal !== 'all' && weekNum > parseInt(toVal, 10)) return false;
  return true;
};

export const formatWeekRangeLabel = (fromVal, toVal) => {
  if (fromVal !== 'all' && toVal !== 'all') {
    return fromVal === toVal ? `m${fromVal}` : `m${fromVal}–m${toVal}`;
  }
  if (fromVal !== 'all') return `m${fromVal}+`;
  if (toVal !== 'all') return `≤m${toVal}`;
  return null;
};

export const formatRestTime = (seconds) => {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m > 0 && s > 0) {
    return `${m}'${s}"`;
  } else if (m > 0) {
    return `${m}'`;
  } else {
    return `${s}"`;
  }
};

// 3-point Gauss-Legendre nodes and weights mapped to [0, 1] (exact up to degree 5).
const GL3_HALF_STEP = Math.sqrt(3.0 / 5.0) * 0.5;
const GL3_T = [0.5 - GL3_HALF_STEP, 0.5, 0.5 + GL3_HALF_STEP];
const GL3_W = [5.0 / 18.0, 8.0 / 18.0, 5.0 / 18.0];

export const validateBezierProfile = (x0, y0, x1, y1, x2, y2, x3, y3, magnitude = 0) => {
  if (![x0, y0, x1, y1, x2, y2, x3, y3, magnitude].every(Number.isFinite)) {
    throw new RangeError('Non-finite value in Bezier profile');
  }
  if (!(0.0 <= x0 && x0 < x1 && x1 < x2 && x2 < x3 && x3 <= 1.0)) {
    throw new RangeError(`Non-monotone or out-of-domain Bezier x profile: ${x0}, ${x1}, ${x2}, ${x3}`);
  }
  if (Math.min(y0, y1, y2, y3) < 0.0) {
    throw new RangeError(`Negative Bezier y control point: ${y0}, ${y1}, ${y2}, ${y3}`);
  }
  if (magnitude < 0.0) {
    throw new RangeError(`Negative Bezier magnitude: ${magnitude}`);
  }
};

export const bezierArea = (x0, y0, x1, y1, x2, y2, x3, y3) => {
  validateBezierProfile(x0, y0, x1, y1, x2, y2, x3, y3);
  const dx0 = x1 - x0;
  const dx1 = x2 - x1;
  const dx2 = x3 - x2;
  let area = 0.0;
  for (let k = 0; k < 3; k++) {
    const t = GL3_T[k];
    const u = 1.0 - t;
    const u2 = u * u;
    const t2 = t * t;
    const y = (u2 * u) * y0 + 3.0 * u2 * t * y1 + 3.0 * u * t2 * y2 + (t2 * t) * y3;
    const xp = 3.0 * u2 * dx0 + 6.0 * u * t * dx1 + 3.0 * t2 * dx2;
    area += GL3_W[k] * y * xp;
  }
  return area;
};

export const bezierPartialFraction = (x0, y0, x1, y1, x2, y2, x3, y3, xCut = 0.3333) => {
  const totalArea = bezierArea(x0, y0, x1, y1, x2, y2, x3, y3);
  if (totalArea <= 0.0 || xCut <= x0) return 0.0;
  if (xCut >= x3) return 1.0;

  let lower = 0.0;
  let upper = 1.0;
  let tCut = 0.5;
  for (let i = 0; i < 50; i++) {
    const u = 1.0 - tCut;
    const x = (u * u * u) * x0 + 3.0 * (u * u) * tCut * x1 + 3.0 * u * (tCut * tCut) * x2 + (tCut * tCut * tCut) * x3;
    if (x === xCut || (Math.abs(x - xCut) < 1e-12 && (upper - lower) < 1e-12)) break;
    if (x < xCut) lower = tCut;
    else upper = tCut;
    tCut = 0.5 * (lower + upper);
  }

  const dx0 = x1 - x0;
  const dx1 = x2 - x1;
  const dx2 = x3 - x2;
  let subArea = 0.0;
  for (let k = 0; k < 3; k++) {
    const t = tCut * GL3_T[k];
    const u = 1.0 - t;
    const u2 = u * u;
    const t2 = t * t;
    const y = (u2 * u) * y0 + 3.0 * u2 * t * y1 + 3.0 * u * t2 * y2 + (t2 * t) * y3;
    const xp = 3.0 * u2 * dx0 + 6.0 * u * t * dx1 + 3.0 * t2 * dx2;
    subArea += (tCut * GL3_W[k]) * y * xp;
  }
  return Math.min(1.0, Math.max(0.0, subArea / totalArea));
};

export const solveBezierY = (targetX, x0, y0, x1, y1, x2, y2, x3, y3) => {
  validateBezierProfile(x0, y0, x1, y1, x2, y2, x3, y3);
  if (targetX < x0) return 0.0;
  if (targetX > x3) return 0.0;
  if (targetX === x0) return y0;
  if (targetX === x3) return y3;

  let lower = 0;
  let upper = 1;
  let t = 0.5;
  for (let i = 0; i < 30; i++) {
    const u = 1 - t;
    const u2 = u * u;
    const u3 = u2 * u;
    const t2 = t * t;
    const t3 = t2 * t;
    const x = u3 * x0 + 3 * u2 * t * x1 + 3 * u * t2 * x2 + t3 * x3;
    if (x === targetX || (Math.abs(x - targetX) < 1e-6 && (upper - lower) < 1e-6)) break;
    if (x < targetX) lower = t;
    else upper = t;
    t = (lower + upper) * 0.5;
  }
  const u = 1 - t;
  const u2 = u * u;
  const u3 = u2 * u;
  const t2 = t * t;
  const t3 = t2 * t;
  return u3 * y0 + 3 * u2 * t * y1 + 3 * u * t2 * y2 + t3 * y3;
};

export const getBezierCurveData = (musclesDistrList, resolution = 50) => {
  const safeRes = Number.isFinite(resolution) && resolution >= 1 ? Math.floor(resolution) : 50;
  const data = [];
  for (let i = 0; i <= safeRes; i++) {
    data.push({ x: i / safeRes });
  }

  musclesDistrList.forEach((m) => {
    const x0 = m.x0 ?? 0.0;
    const y0 = m.y0 ?? 1.0;
    const x1 = m.x1 ?? 0.33;
    const y1 = m.y1 ?? 1.0;
    const x2 = m.x2 ?? 0.66;
    const y2 = m.y2 ?? 1.0;
    const x3 = m.x3 ?? 1.0;
    const y3 = m.y3 ?? 1.0;
    const parsedPct = parseFloat(m.percentage);
    const magnitude = Number.isFinite(parsedPct) ? Math.max(0, parsedPct) / 100.0 : 0.0;
    
    const rawY = [];
    let maxY = 0;
    for (let i = 0; i <= safeRes; i++) {
      const x = i / safeRes;
      const y = solveBezierY(x, x0, y0, x1, y1, x2, y2, x3, y3);
      rawY.push(y);
      if (y > maxY) maxY = y;
    }
    
    for (let i = 0; i <= safeRes; i++) {
      if (maxY > 0) {
        data[i][m.name] = (rawY[i] / maxY) * magnitude;
      } else {
        data[i][m.name] = 0.0;
      }
    }
  });
  
  return data;
};

// Helper to group consecutive sets sharing the same dropsetId
export const groupSets = (sets) => {
  if (!sets) return [];
  const groups = [];
  let currentGroup = null;

  for (const s of sets) {
    if (s.dropsetId) {
      if (currentGroup && currentGroup.isDropset && currentGroup.dropsetId === s.dropsetId) {
        currentGroup.sets.push(s);
      } else {
        currentGroup = {
          isDropset: true,
          dropsetId: s.dropsetId,
          sets: [s]
        };
        groups.push(currentGroup);
      }
    } else {
      currentGroup = {
        isDropset: false,
        set: s
      };
      groups.push(currentGroup);
    }
  }
  return groups;
};

// A beautiful custom rendered live preview of the parsed logbook contents

export const fuzzyScoreLower = (lowerNeedle, lowerHaystack) => {
  if (!lowerNeedle) return 1;
  let ni = 0, score = 0, lastMatch = -1;
  for (let hi = 0; hi < lowerHaystack.length && ni < lowerNeedle.length; hi++) {
    if (lowerHaystack[hi] === lowerNeedle[ni]) {
      score += 10 - Math.min(hi - lastMatch - 1, 9); // bonus for consecutive
      lastMatch = hi;
      ni++;
    }
  }
  if (ni < lowerNeedle.length) return -1; // not a match
  return score;
};

export const fuzzyScore = (needle, haystack) => {
  if (!needle) return 1;
  return fuzzyScoreLower(needle.toLowerCase(), haystack.toLowerCase());
};

const getNumericVal = (item) => (typeof item === 'number' ? item : item?.v ?? 0);

export const getMinMax = (values, compareValues, hasA, hasB) => {
  let min = Infinity;
  let max = -Infinity;
  if (hasA) {
    for (let i = 0; i < values.length; i++) {
      const v = getNumericVal(values[i]);
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (hasB) {
    for (let i = 0; i < compareValues.length; i++) {
      const v = getNumericVal(compareValues[i]);
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: 0, range: 0 };
  }
  return { min, max, range: max - min };
};

export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

export const prefersReducedMotion = () => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
};

export const sampleSparklineAtTime = (pts, targetT, linear = false) => {
  if (!pts || pts.length === 0) return 0;
  if (pts.length === 1 || targetT <= pts[0].t) return pts[0].v;
  if (targetT >= pts[pts.length - 1].t) return pts[pts.length - 1].v;

  let idx = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    if (targetT >= pts[i].t && targetT <= pts[i + 1].t) {
      idx = i;
      break;
    }
  }
  const p0 = pts[idx];
  const p1 = pts[idx + 1];
  const dt = p1.t - p0.t;
  if (dt <= 0) return p1.v;

  const targetFrac = (targetT - p0.t) / dt;
  if (linear) {
    return p0.v + (p1.v - p0.v) * targetFrac;
  }
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 18; k++) {
    const u = (lo + hi) * 0.5;
    const oneMinusU = 1 - u;
    const x = 3 * oneMinusU * oneMinusU * u * 0.5 + 3 * oneMinusU * u * u * 0.5 + u * u * u;
    if (x < targetFrac) lo = u;
    else hi = u;
  }
  const u = (lo + hi) * 0.5;
  const smoothY = 3 * u * u - 2 * u * u * u;
  return p0.v + (p1.v - p0.v) * smoothY;
};
