import { useState, useRef, useEffect, useMemo, useCallback, useId } from 'react';

const BezierEditor = ({ value, onChange }) => {
  // value is { y0, x1, y1, x2, y2, y3 }
  const gradientId = useId();
  const svgRef = useRef(null);
  const activePointerIdRef = useRef(null);
  const [dragging, setDragging] = useState(null); // 'p0', 'p1', 'p2', 'p3'

  const paddingX = 20;
  const paddingY = 20;
  const innerWidth = 300 - paddingX * 2;
  const innerHeight = 200 - paddingY * 2;

  const toSvgX = useCallback((x) => paddingX + x * innerWidth, [paddingX, innerWidth]);
  const toSvgY = useCallback((y) => paddingY + innerHeight - (y * innerHeight), [paddingY, innerHeight]);

  const fromSvgX = useCallback((svgX) => Math.max(0, Math.min(1, (svgX - paddingX) / innerWidth)), [paddingX, innerWidth]);
  const fromSvgY = useCallback((svgY) => Math.max(0, Math.min(1, (paddingY + innerHeight - svgY) / innerHeight)), [paddingY, innerHeight]);

  const handleSvgPointerDown = (e) => {
    if (!svgRef.current || activePointerIdRef.current !== null) return;
    const rect = svgRef.current.getBoundingClientRect();
    const clientX = e.clientX;
    const clientY = e.clientY;
    if (clientX === undefined || clientY === undefined) return;
    const svgX = clientX - rect.left;
    const svgY = clientY - rect.top;

    const candidates = [
      { id: 'p0', x: toSvgX(p0.x), y: toSvgY(p0.y) },
      { id: 'p1', x: toSvgX(p1.x), y: toSvgY(p1.y) },
      { id: 'p2', x: toSvgX(p2.x), y: toSvgY(p2.y) },
      { id: 'p3', x: toSvgX(p3.x), y: toSvgY(p3.y) },
    ];

    let nearest = null;
    let minDistSq = 28 * 28;
    for (const c of candidates) {
      const dx = svgX - c.x;
      const dy = svgY - c.y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= minDistSq) {
        minDistSq = d2;
        nearest = c.id;
      }
    }

    if (nearest) {
      e.preventDefault();
      e.stopPropagation();
      activePointerIdRef.current = e.pointerId;
      setDragging(nearest);
    }
  };

  const valueRef = useRef(value);
  useEffect(() => { valueRef.current = value; }, [value]);

  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);

  useEffect(() => {
    if (!dragging) return;

    const handlePointerMove = (e) => {
      if (!svgRef.current) return;
      if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
      e.preventDefault();
      e.stopPropagation();

      const rect = svgRef.current.getBoundingClientRect();
      const x = e.clientX;
      const y = e.clientY;
      if (x === undefined || y === undefined) return;

      const svgX = x - rect.left;
      const svgY = y - rect.top;

      const newX = fromSvgX(svgX);
      const newY = fromSvgY(svgY);

      const currentVal = valueRef.current;
      const cp0 = { x: currentVal.x0 ?? 0, y: currentVal.y0 ?? 1 };
      const cp1 = { x: currentVal.x1 ?? 0.33, y: currentVal.y1 ?? 1 };
      const cp2 = { x: currentVal.x2 ?? 0.66, y: currentVal.y2 ?? 1 };
      const cp3 = { x: currentVal.x3 ?? 1, y: currentVal.y3 ?? 1 };

      const nextVal = { ...currentVal };

      const cp3X = Math.min(1, Math.max(0, cp3.x));
      const cp0X = Math.max(0, Math.min(cp3X, cp0.x));

      if (dragging === 'p0') {
        const gap = Math.min(0.01, Math.max(1e-6, cp3X / 6));
        nextVal.x0 = Math.max(0, Math.min(newX, cp3X - 3 * gap));
        nextVal.y0 = newY;
        nextVal.x1 = Math.min(cp3X - 2 * gap, Math.max(cp1.x, nextVal.x0 + gap));
        nextVal.x2 = Math.min(cp3X - gap, Math.max(cp2.x, nextVal.x1 + gap));
      } else if (dragging === 'p3') {
        const gap = Math.min(0.01, Math.max(1e-6, (1 - cp0X) / 6));
        nextVal.x3 = Math.min(1, Math.max(newX, cp0X + 3 * gap));
        nextVal.y3 = newY;
        nextVal.x2 = Math.max(cp0X + 2 * gap, Math.min(cp2.x, nextVal.x3 - gap));
        nextVal.x1 = Math.max(cp0X + gap, Math.min(cp1.x, nextVal.x2 - gap));
      } else if (dragging === 'p1') {
        const gap = Math.min(0.01, Math.max(1e-6, (cp2.x - cp0X) / 3));
        nextVal.x1 = Math.max(cp0X + gap, Math.min(newX, cp2.x - gap));
        nextVal.y1 = newY;
      } else if (dragging === 'p2') {
        const gap = Math.min(0.01, Math.max(1e-6, (cp3X - cp1.x) / 3));
        nextVal.x2 = Math.max(cp1.x + gap, Math.min(newX, cp3X - gap));
        nextVal.y2 = newY;
      }

      valueRef.current = nextVal;
      onChangeRef.current?.(nextVal);
    };

    const handlePointerEnd = (e) => {
      if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
      activePointerIdRef.current = null;
      setDragging(null);
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerEnd);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerEnd);
    };
  }, [dragging, fromSvgX, fromSvgY]);

  const { p0, p1, p2, p3 } = useMemo(() => ({
    p0: { x: value.x0 ?? 0, y: value.y0 ?? 1 },
    p1: { x: value.x1 ?? 0.33, y: value.y1 ?? 1 },
    p2: { x: value.x2 ?? 0.66, y: value.y2 ?? 1 },
    p3: { x: value.x3 ?? 1, y: value.y3 ?? 1 }
  }), [value.x0, value.y0, value.x1, value.y1, value.x2, value.y2, value.x3, value.y3]);

  const { pathD, normalizedPathD } = useMemo(() => {
    const rawPath = `M ${toSvgX(p0.x)} ${toSvgY(p0.y)} C ${toSvgX(p1.x)} ${toSvgY(p1.y)}, ${toSvgX(p2.x)} ${toSvgY(p2.y)}, ${toSvgX(p3.x)} ${toSvgY(p3.y)}`;

    const evalY = (t) => {
      const u = 1 - t;
      return u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y;
    };
    let maxY = Math.max(evalY(0), evalY(1));
    const cDeriv = p1.y - p0.y;
    const bDeriv = p2.y - 2 * p1.y + p0.y;
    const aDeriv = p3.y - 3 * p2.y + 3 * p1.y - p0.y;
    if (Math.abs(aDeriv) < 1e-12) {
      if (Math.abs(bDeriv) > 1e-12) {
        const tRoot = -cDeriv / (2 * bDeriv);
        if (tRoot > 0 && tRoot < 1) maxY = Math.max(maxY, evalY(tRoot));
      }
    } else {
      const disc = bDeriv * bDeriv - aDeriv * cDeriv;
      if (disc >= 0) {
        const sqrtDisc = Math.sqrt(disc);
        for (const tRoot of [(-bDeriv - sqrtDisc) / aDeriv, (-bDeriv + sqrtDisc) / aDeriv]) {
          if (tRoot > 0 && tRoot < 1) maxY = Math.max(maxY, evalY(tRoot));
        }
      }
    }
    const resolution = 50;

    let normPath = '';
    if (maxY > 0) {
      for (let i = 0; i <= resolution; i++) {
        const t = i / resolution;
        const x = Math.pow(1 - t, 3) * p0.x + 3 * Math.pow(1 - t, 2) * t * p1.x + 3 * (1 - t) * Math.pow(t, 2) * p2.x + Math.pow(t, 3) * p3.x;
        const y = Math.pow(1 - t, 3) * p0.y + 3 * Math.pow(1 - t, 2) * t * p1.y + 3 * (1 - t) * Math.pow(t, 2) * p2.y + Math.pow(t, 3) * p3.y;
        
        const nx = toSvgX(x);
        const ny = toSvgY(y / maxY);
        
        if (i === 0) {
          normPath += `M ${toSvgX(0)} ${toSvgY(0)} L ${nx} ${toSvgY(0)} L ${nx} ${ny} `;
        } else {
          normPath += `L ${nx} ${ny} `;
        }
        
        if (i === resolution) {
          normPath += `L ${nx} ${toSvgY(0)} L ${toSvgX(1)} ${toSvgY(0)}`;
        }
      }
    } else {
      normPath = `M ${toSvgX(0)} ${toSvgY(0)} L ${toSvgX(1)} ${toSvgY(0)}`;
    }
    
    return { pathD: rawPath, normalizedPathD: normPath };
  }, [p0, p1, p2, p3, toSvgX, toSvgY]);

  return (
    <div style={{ position: 'relative', width: '300px', height: '200px', background: 'var(--bg-primary)', borderRadius: 'var(--card-radius)', border: '1px solid var(--border-accent)', overflow: 'hidden', boxShadow: '0 4px 24px rgba(0,0,0,0.4)' }}>
      <svg 
        ref={svgRef} 
        width="300" 
        height="200" 
        style={{ cursor: dragging ? 'grabbing' : 'default', touchAction: 'none' }}
        onPointerDown={handleSvgPointerDown}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="300" y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--color-volume)" />
            <stop offset="100%" stopColor="var(--color-tonnage)" />
          </linearGradient>
        </defs>

        {/* Grid lines */}
        <line x1={paddingX} y1={paddingY} x2={paddingX + innerWidth} y2={paddingY} stroke="rgba(255,255,255,0.4)" strokeDasharray="4 4" />
        <text x={paddingX + 4} y={paddingY + 12} fill="rgba(255,255,255,0.4)" fontSize="9" fontWeight="bold">MAX</text>
        <line x1={paddingX} y1={paddingY + innerHeight / 2} x2={paddingX + innerWidth} y2={paddingY + innerHeight / 2} stroke="rgba(255,255,255,0.08)" strokeDasharray="4 4" />
        <line x1={paddingX + innerWidth / 2} y1={paddingY} x2={paddingX + innerWidth / 2} y2={paddingY + innerHeight} stroke="rgba(255,255,255,0.08)" strokeDasharray="4 4" />
        
        {/* Handle lines */}
        <line x1={toSvgX(p0.x)} y1={toSvgY(p0.y)} x2={toSvgX(p1.x)} y2={toSvgY(p1.y)} stroke="rgba(255,255,255,0.15)" strokeWidth="1.5" strokeDasharray="3 3" />
        <line x1={toSvgX(p3.x)} y1={toSvgY(p3.y)} x2={toSvgX(p2.x)} y2={toSvgY(p2.y)} stroke="rgba(255,255,255,0.15)" strokeWidth="1.5" strokeDasharray="3 3" />
        
        {/* Raw Curve */}
        <path d={pathD} fill="none" stroke="rgba(255,255,255,0.2)" strokeWidth="2" strokeDasharray="4 4" strokeLinecap="round" />
        
        {/* Normalized Curve */}
        <path d={normalizedPathD} fill="none" stroke={`url(#${gradientId})`} strokeWidth="4" strokeLinecap="round" style={{ filter: 'drop-shadow(0 0 6px rgba(99,102,241,0.3))' }} />
        
        {/* Control points (Maniglie blu) */}
        <g style={{ cursor: 'grab' }}>
          <circle cx={toSvgX(p1.x)} cy={toSvgY(p1.y)} r="22" fill="transparent" />
          <circle cx={toSvgX(p1.x)} cy={toSvgY(p1.y)} r="7" fill="var(--bg-primary)" stroke="var(--accent-secondary)" strokeWidth="2.5" />
        </g>
        <g style={{ cursor: 'grab' }}>
          <circle cx={toSvgX(p2.x)} cy={toSvgY(p2.y)} r="22" fill="transparent" />
          <circle cx={toSvgX(p2.x)} cy={toSvgY(p2.y)} r="7" fill="var(--bg-primary)" stroke="var(--accent-secondary)" strokeWidth="2.5" />
        </g>
        
        {/* End points */}
        <g style={{ cursor: 'pointer' }}>
          <circle cx={toSvgX(p0.x)} cy={toSvgY(p0.y)} r="22" fill="transparent" />
          <circle cx={toSvgX(p0.x)} cy={toSvgY(p0.y)} r="8" fill="var(--color-volume)" />
        </g>
        <g style={{ cursor: 'pointer' }}>
          <circle cx={toSvgX(p3.x)} cy={toSvgY(p3.y)} r="22" fill="transparent" />
          <circle cx={toSvgX(p3.x)} cy={toSvgY(p3.y)} r="8" fill="var(--color-tonnage)" />
        </g>
      </svg>
      {/* Labels */}
      <div style={{ position: 'absolute', bottom: '6px', left: '8px', fontSize: '11px', fontWeight: 600, color: 'rgba(255,255,255,0.4)', pointerEvents: 'none' }}>STRETCH</div>
      <div style={{ position: 'absolute', bottom: '6px', right: '8px', fontSize: '11px', fontWeight: 600, color: 'rgba(255,255,255,0.4)', pointerEvents: 'none' }}>CONTRACTED</div>
    </div>
  );
};

export default BezierEditor;
