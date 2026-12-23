import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { getMinMax, easeOutCubic, prefersReducedMotion } from './helpers';
import { RollingNumber } from './AnimatedNumber';

const MORPH_DURATION_MS = 320;
const PCT_FORMAT_OPTIONS = { minimumFractionDigits: 2, maximumFractionDigits: 2 };

const getVal = (item) => (typeof item === 'number' ? item : item?.v ?? 0);

export const TrendBadge = React.memo(({ values, invertColor = false }) => {
  if (!values || values.length < 2) return null;
  const first = getVal(values[0]);
  const last = getVal(values[values.length - 1]);
  if (first === 0) return null;
  const pct = ((last - first) / Math.abs(first)) * 100;
  const pos = Number(pct.toFixed(2)) >= 0;
  const isGood = invertColor ? !pos : pos;
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '3px',
        fontSize: '0.75rem',
        fontWeight: 600,
        color: isGood ? 'var(--dash-trend-positive)' : 'var(--dash-trend-negative)',
        lineHeight: 1.1,
        transition: 'color 220ms ease',
      }}
    >
      <span aria-hidden="true">{pos ? '▲' : '▼'}</span>
      <RollingNumber value={Math.abs(pct)} formatOptions={PCT_FORMAT_OPTIONS} suffix="%" duration={280} />
    </span>
  );
});

const computeSparklinePoints = (vals, w, h, padY, min, range) => {
  if (!vals || vals.length === 0) return [];
  const hasTimestamps =
    vals.length >= 2 &&
    vals.every((item) => typeof item === 'object' && item !== null && Number.isFinite(item.t));
  let tMin = 0;
  let tRange = 0;
  if (hasTimestamps) {
    tMin = vals[0].t;
    let tMax = vals[0].t;
    for (let i = 1; i < vals.length; i++) {
      if (vals[i].t < tMin) tMin = vals[i].t;
      if (vals[i].t > tMax) tMax = vals[i].t;
    }
    tRange = tMax - tMin;
  }

  return vals.map((item, i) => {
    const v = getVal(item);
    const t = hasTimestamps && tRange > 0
      ? (item.t - tMin) / tRange
      : (vals.length > 1 ? i / (vals.length - 1) : 0.5);
    const x = t * w;
    const y = range > 0
      ? h - padY - ((v - min) / range) * (h - padY * 2)
      : h / 2;
    return { x, y };
  });
};

const buildPolylinePath = (pts) => {
  if (!pts || pts.length === 0) return '';
  let path = `M${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)}`;
  for (let i = 1; i < pts.length; i++) {
    path += ` L${pts[i].x.toFixed(2)},${pts[i].y.toFixed(2)}`;
  }
  return path;
};

const interpolatePoints = (from, to, t) =>
  to.map((pt, i) => ({
    x: from[i].x + (pt.x - from[i].x) * t,
    y: from[i].y + (pt.y - from[i].y) * t,
  }));

const pointsEqual = (a, b) => {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i].x - b[i].x) > 0.05 || Math.abs(a[i].y - b[i].y) > 0.05) return false;
  }
  return true;
};

const clonePoints = (pts) => (pts ? pts.map((p) => ({ x: p.x, y: p.y })) : null);

const samplePolylineAtX = (pts, targetX) => {
  if (!pts || pts.length === 0) return 0;
  if (pts.length === 1 || targetX <= pts[0].x) return pts[0].y;
  if (targetX >= pts[pts.length - 1].x) return pts[pts.length - 1].y;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (targetX >= a.x && targetX <= b.x) {
      const span = b.x - a.x;
      const frac = span > 0 ? (targetX - a.x) / span : 0;
      return a.y + (b.y - a.y) * frac;
    }
  }
  return pts[pts.length - 1].y;
};

const resamplePointsToTarget = (prevPts, targetPts) => {
  if (!prevPts || prevPts.length === 0) return clonePoints(targetPts);
  if (prevPts.length === targetPts.length) return clonePoints(prevPts);
  return targetPts.map((pt) => ({ x: pt.x, y: samplePolylineAtX(prevPts, pt.x) }));
};

export const MetricSparkline = React.memo(({ values, compareValues, color, compareColor = 'var(--accent-secondary)', gradId, height = 58 }) => {
  const hasA = Boolean(values && values.length >= 2);
  const hasB = Boolean(compareValues && compareValues.length >= 2);

  const w = 120;
  const h = 60;
  const padY = 5;

  const { targetPtsA, targetPtsB } = useMemo(() => {
    if (!hasA && !hasB) return { targetPtsA: null, targetPtsB: null };
    const { min, range } = getMinMax(values, compareValues, hasA, hasB);
    return {
      targetPtsA: hasA ? computeSparklinePoints(values, w, h, padY, min, range) : null,
      targetPtsB: hasB ? computeSparklinePoints(compareValues, w, h, padY, min, range) : null,
    };
  }, [values, compareValues, hasA, hasB, w, h, padY]);

  const svgRef = useRef(null);
  const lineARef = useRef(null);
  const areaARef = useRef(null);
  const lineBRef = useRef(null);
  const dotsARef = useRef([]);
  const dotsBRef = useRef([]);
  const currentPtsRef = useRef({ a: null, b: null });
  const rafRef = useRef(null);

  useLayoutEffect(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    const resetDots = (nodes, pts) => {
      if (!pts) return;
      for (let i = 0; i < pts.length; i++) {
        const el = nodes[i];
        if (!el) continue;
        el.style.left = `${(pts[i].x / w) * 100}%`;
        el.style.top = `${(pts[i].y / h) * 100}%`;
        el.style.transform = 'translate(-50%, -50%)';
      }
    };

    const applyDotsTransform = (nodes, pts, basePts, pxPerX, pxPerY) => {
      if (!pts || !basePts) return;
      for (let i = 0; i < pts.length; i++) {
        const el = nodes[i];
        const bp = basePts[i];
        if (!el || !bp) continue;
        const dx = (pts[i].x - bp.x) * pxPerX;
        const dy = (pts[i].y - bp.y) * pxPerY;
        el.style.transform = `translate3d(${dx}px, ${dy}px, 0) translate(-50%, -50%)`;
      }
    };

    const applyPaths = (ptsA, ptsB) => {
      if (ptsA && lineARef.current) {
        const lineD = buildPolylinePath(ptsA);
        lineARef.current.setAttribute('d', lineD);
        if (areaARef.current) {
          areaARef.current.setAttribute('d', `${lineD} L${ptsA[ptsA.length - 1].x.toFixed(2)},${h} L${ptsA[0].x.toFixed(2)},${h} Z`);
        }
      }
      if (ptsB && lineBRef.current) {
        lineBRef.current.setAttribute('d', buildPolylinePath(ptsB));
      }
    };

    const prevA = currentPtsRef.current.a;
    const prevB = currentPtsRef.current.b;
    const canMorphA = Boolean(targetPtsA && prevA && prevA.length >= 2);
    const canMorphB = Boolean(targetPtsB && prevB && prevB.length >= 2);
    const startA = canMorphA ? resamplePointsToTarget(prevA, targetPtsA) : clonePoints(targetPtsA);
    const startB = canMorphB ? resamplePointsToTarget(prevB, targetPtsB) : clonePoints(targetPtsB);
    const needsMorphA = canMorphA && !pointsEqual(startA, targetPtsA);
    const needsMorphB = canMorphB && !pointsEqual(startB, targetPtsB);

    if (prefersReducedMotion() || (!needsMorphA && !needsMorphB)) {
      const nextA = clonePoints(targetPtsA);
      const nextB = clonePoints(targetPtsB);
      currentPtsRef.current = { a: nextA, b: nextB };
      applyPaths(nextA, nextB);
      resetDots(dotsARef.current, nextA);
      resetDots(dotsBRef.current, nextB);
      return;
    }

    const svgEl = svgRef.current;
    const svgW = svgEl ? svgEl.clientWidth : 0;
    const pxPerX = svgW > 0 ? svgW / w : 0;
    const pxPerY = svgW > 0 ? height / h : 0;

    currentPtsRef.current = { a: clonePoints(startA), b: clonePoints(startB) };
    applyPaths(startA, startB);
    if (pxPerX > 0) {
      applyDotsTransform(dotsARef.current, startA, targetPtsA, pxPerX, pxPerY);
      applyDotsTransform(dotsBRef.current, startB, targetPtsB, pxPerX, pxPerY);
    }

    const startTime = performance.now();
    const tick = (now) => {
      const rawT = Math.min(1, (now - startTime) / MORPH_DURATION_MS);
      const eased = easeOutCubic(rawT);
      const frameA = canMorphA && targetPtsA && startA
        ? interpolatePoints(startA, targetPtsA, eased)
        : clonePoints(targetPtsA);
      const frameB = canMorphB && targetPtsB && startB
        ? interpolatePoints(startB, targetPtsB, eased)
        : clonePoints(targetPtsB);
      currentPtsRef.current = { a: frameA, b: frameB };
      applyPaths(frameA, frameB);
      if (pxPerX > 0) {
        applyDotsTransform(dotsARef.current, frameA, targetPtsA, pxPerX, pxPerY);
        applyDotsTransform(dotsBRef.current, frameB, targetPtsB, pxPerX, pxPerY);
      }

      if (rawT < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
        currentPtsRef.current = { a: clonePoints(targetPtsA), b: clonePoints(targetPtsB) };
        resetDots(dotsARef.current, targetPtsA);
        resetDots(dotsBRef.current, targetPtsB);
      }
    };
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [targetPtsA, targetPtsB, w, h, height]);

  if (!hasA && !hasB) return null;

  const dotCountA = targetPtsA ? targetPtsA.length : 0;
  const dotCountB = targetPtsB ? targetPtsB.length : 0;
  const dotSizeA = dotCountA > 16 ? 4 : 6;
  const dotSizeB = dotCountB > 16 ? 3.5 : 5;

  return (
    <div style={{ position: 'relative', width: '100%', height: `${height}px`, marginTop: '4px', overflow: 'visible' }}>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        style={{ width: '100%', height: '100%', display: 'block', overflow: 'visible' }}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.26" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        {hasA && <path ref={areaARef} fill={`url(#${gradId})`} />}
        {hasB && (
          <path
            ref={lineBRef}
            fill="none"
            stroke={compareColor}
            strokeWidth="1.75"
            strokeDasharray="4 3"
            strokeLinecap="round"
            strokeLinejoin="miter"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {hasA && (
          <path
            ref={lineARef}
            fill="none"
            stroke={color}
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="miter"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      {hasB && dotCountB <= 24 && targetPtsB.map((pt, i) => (
        <span
          key={`b-${i}`}
          ref={(el) => { dotsBRef.current[i] = el; }}
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: `${(pt.x / w) * 100}%`,
            top: `${(pt.y / h) * 100}%`,
            width: `${dotSizeB}px`,
            height: `${dotSizeB}px`,
            borderRadius: '50%',
            background: compareColor,
            transform: 'translate(-50%, -50%)',
            pointerEvents: 'none',
          }}
        />
      ))}
      {hasA && dotCountA <= 24 && targetPtsA.map((pt, i) => (
        <span
          key={`a-${i}`}
          ref={(el) => { dotsARef.current[i] = el; }}
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: `${(pt.x / w) * 100}%`,
            top: `${(pt.y / h) * 100}%`,
            width: `${dotSizeA}px`,
            height: `${dotSizeA}px`,
            borderRadius: '50%',
            background: color,
            transform: 'translate(-50%, -50%)',
            pointerEvents: 'none',
          }}
        />
      ))}
    </div>
  );
});

const buildStepPath = (vals, w, h, padY, min, range) => {
  const n = vals.length;
  const barW = w / n;
  const getY = (item) => {
    const v = getVal(item);
    return range > 0 ? h - padY - ((v - min) / range) * (h - padY * 2) : h / 2;
  };
  const y0 = getY(vals[0]);
  let path = `M0,${y0.toFixed(1)} L${barW.toFixed(1)},${y0.toFixed(1)}`;
  for (let i = 1; i < n; i++) {
    const x0 = i * barW;
    const x1 = (i + 1) * barW;
    const y = getY(vals[i]);
    path += ` L${x0.toFixed(1)},${y.toFixed(1)} L${x1.toFixed(1)},${y.toFixed(1)}`;
  }
  return path;
};

export const MetricHistogramSparkline = React.memo(({
  values,
  compareValues,
  color,
  compareColor = 'var(--accent-secondary)',
  gradId,
  height = 58,
  activeIndex = null,
}) => {
  const hasA = values && values.length >= 2;
  const hasB = compareValues && compareValues.length >= 2;
  if (!hasA && !hasB) return null;

  const w = 120;
  const h = 60;
  const padY = 2;
  const { min, range } = getMinMax(values, compareValues, hasA, hasB);

  const linePathA = hasA ? buildStepPath(values, w, h, padY, min, range) : null;
  const areaPathA = linePathA ? `${linePathA} L${w},${h} L0,${h} Z` : null;
  const linePathB = hasB ? buildStepPath(compareValues, w, h, padY, min, range) : null;

  let activeRect = null;
  if (hasA && Number.isInteger(activeIndex) && activeIndex >= 0 && activeIndex < values.length) {
    const barW = w / values.length;
    const x = activeIndex * barW;
    const v = getVal(values[activeIndex]);
    const y = range > 0 ? h - padY - ((v - min) / range) * (h - padY * 2) : h / 2;
    activeRect = { x, y, w: barW, h: Math.max(0, h - y) };
  }

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      style={{ width: '100%', height: `${height}px`, display: 'block', marginTop: '4px', overflow: 'visible' }}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.26" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {areaPathA && <path d={areaPathA} fill={`url(#${gradId})`} />}
      {activeRect && (
        <rect
          x={activeRect.x.toFixed(2)}
          y={activeRect.y.toFixed(1)}
          width={activeRect.w.toFixed(2)}
          height={activeRect.h.toFixed(1)}
          fill={color}
          opacity="0.16"
        />
      )}
      {linePathB && (
        <path
          d={linePathB}
          fill="none"
          stroke={compareColor}
          strokeWidth="1.75"
          strokeDasharray="4 3"
          strokeLinejoin="miter"
          vectorEffect="non-scaling-stroke"
        />
      )}
      {linePathA && (
        <path
          d={linePathA}
          fill="none"
          stroke={color}
          strokeWidth="1.75"
          strokeLinejoin="miter"
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
});

export const MetricBarSparkline = React.memo(({
  values,
  compareValues,
  color,
  compareColor = 'var(--accent-secondary)',
  height = 58,
  activeIndex = null,
}) => {
  const hasB = compareValues && compareValues.length >= 1;
  const hasA = values && (hasB ? values.length >= 1 : values.length >= 2);
  const len = (hasA || hasB) ? Math.max(hasA ? values.length : 0, hasB ? compareValues.length : 0) : 0;
  if (!hasA && !hasB) return null;

  const { min: minVal, range } = getMinMax(values, compareValues, hasA, hasB);
  const maxBarH = Math.max(16, height - 18);
  const minBarH = Math.round(height * 0.24);

  const barScale = (v) => {
    if (v <= 0) return 0;
    const h = range <= 0 ? Math.round(height * 0.5) : minBarH + ((v - minVal) / range) * (maxBarH - minBarH);
    return Math.max(0, Math.min(1, h / maxBarH));
  };

  const hasActive = Number.isInteger(activeIndex);

  const bars = [];
  for (let i = 0; i < len; i++) {
    const vA = hasA && i < values.length ? getVal(values[i]) : 0;
    const vB = hasB && i < compareValues.length ? getVal(compareValues[i]) : 0;
    const scaleA = barScale(vA);
    const scaleB = barScale(vB);
    const isActive = hasActive && i === activeIndex;
    const opacityA = hasActive ? (isActive ? 1 : 0.35) : 0.85;
    const opacityB = hasActive ? (isActive ? 0.95 : 0.28) : 0.72;
    bars.push(
      <div key={i} style={{ flex: 1, height: '100%', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', gap: '2px' }}>
        {hasA && (
          <div
            style={{
              flex: 1,
              height: `${maxBarH}px`,
              background: color,
              borderRadius: '3px 3px 1px 1px',
              opacity: scaleA > 0 ? opacityA : 0,
              transform: `scaleY(${scaleA})`,
              transformOrigin: 'bottom center',
              transition: 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease',
            }}
          />
        )}
        {hasB && (
          <div
            style={{
              flex: 1,
              height: `${maxBarH}px`,
              background: compareColor,
              borderRadius: '3px 3px 1px 1px',
              opacity: scaleB > 0 ? opacityB : 0,
              transform: `scaleY(${scaleB})`,
              transformOrigin: 'bottom center',
              transition: 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease',
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: len > 10 ? '4px' : '5px', width: '100%', height: `${height}px`, marginTop: '4px' }}>
      {bars}
    </div>
  );
});
